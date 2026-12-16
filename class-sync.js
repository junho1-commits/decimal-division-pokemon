/* 방 없이 혼자 학습 · 학급 코드 동기화 · 교사 학생 관리.
   - 학생: 방 코드 없이 과목·단원을 골라 혼자 학습한다. 학급 코드를 넣으면 내 모험 기록이 암호화되어
     공용 MQTT 서버(보관 메시지)에 올라가고, 선생님의 보상·삭제 명령을 받는다.
   - 교사: 같은 학급 코드로 학생 목록과 포켓몬을 보고 삭제·보상 명령을 보낸다. */
const CLASS_SYNC_ROOT = 'modeuk63/pokemon-class-v1';
const CLASS_SYNC_STORE = 'pokemon_class_sync_v1';
const TEACHER_CLASS_STORE = 'pokemon_teacher_class_v1';
const CLASS_BROKER_ORDER = [1, 0];
const CLASS_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
let freeStudyMode = false;
let classSyncCode = '';

/* ---------- 암호·인코딩 도구 ---------- */
const classEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const classDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
function classHex(buffer) { return [...new Uint8Array(buffer)].map(b => b.toString(16).padStart(2, '0')).join(''); }
function classB64(buffer) { let text = ''; for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte); return btoa(text); }
function classUnb64(text) { return Uint8Array.from(atob(text), c => c.charCodeAt(0)); }
function normalizeClassCode(value) { return String(value || '').normalize('NFKC').trim().toUpperCase().replace(/[\s-]/g, ''); }
function validClassCode(code) { return /^[A-Z0-9가-힣]{4,24}$/.test(code); }
function newClassCode() {
  const values = new Uint8Array(8); crypto.getRandomValues(values);
  return [...values].map(v => CLASS_CODE_ALPHABET[v % CLASS_CODE_ALPHABET.length]).join('');
}
function classCryptoReady() { return !!(globalThis.crypto && crypto.subtle); }
const classSecretCache = new Map();
async function classSecrets(code) {
  if (classSecretCache.has(code)) return classSecretCache.get(code);
  const base = await crypto.subtle.importKey('raw', classEncoder.encode(code), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: classEncoder.encode('pokemon-class-v1'), iterations: 100000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const topic = classHex(await crypto.subtle.digest('SHA-256', classEncoder.encode('topic:' + code))).slice(0, 32);
  const secrets = { code, key, topic };
  classSecretCache.set(code, secrets);
  return secrets;
}
async function classStudentKey(secrets, name) {
  return classHex(await crypto.subtle.digest('SHA-256', classEncoder.encode('student:' + secrets.code + ':' + normalizeStudentName(name)))).slice(0, 20);
}
async function classSeal(secrets, object) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, secrets.key, classEncoder.encode(JSON.stringify(object)));
  return classB64(iv) + '.' + classB64(cipher);
}
async function classOpen(secrets, text) {
  try {
    const [iv, cipher] = String(text).split('.');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: classUnb64(iv) }, secrets.key, classUnb64(cipher));
    return JSON.parse(classDecoder.decode(plain));
  } catch (error) { return null; }
}

/* ---------- 서버 연결 (두 공용 서버에 동시에 연결해 한쪽이 막혀도 동작) ---------- */
function openClassLink(brokerIndex, topics, onMessage, onState) {
  const link = { brokerIndex, client: null, ok: false, stopped: false, timer: 0, fails: 0 };
  const retry = () => {
    if (link.stopped) return;
    clearTimeout(link.timer);
    link.timer = setTimeout(connect, Math.min(60000, 6000 * (1 + link.fails++)));
  };
  function connect() {
    if (link.stopped) return;
    const broker = MQTT_BROKERS[brokerIndex];
    if (!broker || typeof Paho === 'undefined') return;
    const client = link.client = new Paho.Client(broker.host, broker.port, broker.path, 'cls_' + Math.random().toString(36).slice(2));
    client.onConnectionLost = () => { if (link.client !== client) return; link.ok = false; onState(); retry(); };
    client.onMessageArrived = message => { try { onMessage(message.destinationName, message.payloadString); } catch (error) { console.warn(error); } };
    try {
      client.connect({ useSSL: true, timeout: 8, keepAliveInterval: 30, cleanSession: true, reconnect: false,
        onSuccess: () => { link.ok = true; link.fails = 0; for (const topic of topics) client.subscribe(topic, { qos: 1 }); onState(); },
        onFailure: () => { link.ok = false; onState(); retry(); } });
    } catch (error) { retry(); }
  }
  link.publish = (topic, text, retained) => {
    if (!link.ok) return false;
    try {
      const message = new Paho.Message(text);
      message.destinationName = topic; message.qos = 1; message.retained = !!retained;
      link.client.send(message); return true;
    } catch (error) { return false; }
  };
  link.stop = () => {
    link.stopped = true; clearTimeout(link.timer);
    const client = link.client;
    if (client) { client.onConnectionLost = () => {}; try { if (link.ok) client.disconnect(); } catch (error) {} }
    link.ok = false;
  };
  connect();
  return link;
}
function openClassLinks(topics, onMessage, onState) {
  return CLASS_BROKER_ORDER.map(index => openClassLink(index, topics, onMessage, onState));
}
function publishClassMessage(links, topic, text, retained = true) {
  let sent = 0;
  for (const link of links) if (link.publish(topic, text, retained)) sent++;
  return sent;
}

/* ---------- 학생: 포켓몬 삭제·명령 적용 ---------- */
function removeStudentPokemon(id) {
  const profile = activeStudentProfile;
  if (!profile || !studentCaughtList.includes(id)) return false;
  if (typeof studentEvolutionSession !== 'undefined' && studentEvolutionSession?.fromId === id && typeof closeStudentEvolution === 'function') closeStudentEvolution();
  studentCaughtList.splice(studentCaughtList.indexOf(id), 1);
  for (const field of ['captureCounts', 'duplicates', 'power', 'training', 'captureSteps', 'captureEvidence', 'captureHistory']) if (profile[field]) delete profile[field][id];
  profile.shinyCaught = (profile.shinyCaught || []).filter(value => value !== id);
  if (selectedStudentPokemon === id) selectedStudentPokemon = studentCaughtList[0] || 0;
  if (studentFighter?.pokemonId === id) studentFighter = null;
  return true;
}
function clampClassAmount(value, max) { const n = Math.floor(Number(value)); return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : 0; }
function pokemonLabel(id) { return adventureCatalog.get(id)?.name || '포켓몬'; }
function applyOneClassCommand(cmd) {
  const profile = activeStudentProfile;
  if (cmd.type === 'giveXp') {
    const amount = clampClassAmount(cmd.amount, 100000); if (!amount) return '';
    myStudentXP = safeXP(myStudentXP + amount); return '⭐ XP ' + amount + '을 받았어요';
  }
  if (cmd.type === 'addPokemon') {
    if (!Number.isInteger(cmd.pokemonId) || !adventureCatalog.has(cmd.pokemonId)) return '';
    recordPokemonCapture(cmd.pokemonId);
    if (cmd.shiny) {
      if (!Array.isArray(profile.shinyCaught)) profile.shinyCaught = [];
      if (!profile.shinyCaught.includes(cmd.pokemonId)) profile.shinyCaught.push(cmd.pokemonId);
    }
    if (!selectedStudentPokemon) selectedStudentPokemon = cmd.pokemonId;
    return '🎁 ' + (cmd.shiny ? '✨ 이로치 ' : '') + pokemonLabel(cmd.pokemonId) + '을(를) 받았어요';
  }
  if (cmd.type === 'removePokemon') {
    return removeStudentPokemon(cmd.pokemonId) ? '📤 ' + pokemonLabel(cmd.pokemonId) + '이(가) 도감에서 빠졌어요' : '';
  }
  if (cmd.type === 'giveBall' && (cmd.ball === 'great' || cmd.ball === 'ultra')) {
    const amount = clampClassAmount(cmd.amount, 20); if (!amount) return '';
    if (!profile.raidBalls || typeof profile.raidBalls !== 'object') profile.raidBalls = { great: 0, ultra: 0 };
    profile.raidBalls[cmd.ball] = Math.min(99, safeXP(profile.raidBalls[cmd.ball]) + amount);
    return (cmd.ball === 'great' ? '🔵 슈퍼볼 ' : '🟡 하이퍼볼 ') + amount + '개를 받았어요';
  }
  if (cmd.type === 'giveTickets') {
    const amount = clampClassAmount(cmd.amount, 20); if (!amount) return '';
    profile.pvpTickets = Math.min(100, safeXP(profile.pvpTickets) + amount); return '🎟️ 대전권 ' + amount + '장을 받았어요';
  }
  return '';
}
function classToast(text) {
  try {
    const box = document.createElement('div');
    box.className = 'class-sync-toast'; box.setAttribute('role', 'status'); box.textContent = text;
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 7000);
  } catch (error) { console.warn(text); }
}
function applyClassCommands(list) {
  const profile = activeStudentProfile;
  if (!profile || !Array.isArray(list)) return 0;
  if (!Array.isArray(profile.appliedCmds)) profile.appliedCmds = [];
  const messages = []; let fresh = 0;
  for (const cmd of list.slice(0, 100)) {
    if (!cmd || typeof cmd.id !== 'string' || cmd.id.length > 60 || profile.appliedCmds.includes(cmd.id)) continue;
    let message = '';
    try { message = applyOneClassCommand(cmd); } catch (error) { console.warn('class command failed', error); }
    profile.appliedCmds.push(cmd.id); fresh++;
    if (message) messages.push(message);
  }
  if (!fresh) return 0;
  profile.appliedCmds = profile.appliedCmds.slice(-200);
  saveStudentProfile(); updateStudentHeaderStats();
  if (typeof renderStudentCollection === 'function') renderStudentCollection();
  if (typeof renderStudentRaidBalls === 'function') renderStudentRaidBalls();
  if (messages.length) classToast('👩‍🏫 선생님이 보냈어요! ' + messages.join(' · '));
  return fresh;
}

/* ---------- 학생: 내 기록 올리기 / 명령 받기 ---------- */
const studentSync = { links: [], secrets: null, key: "", timer: 0, due: 0, token: 0, status: "" };
function setStudentSyncStatus(text) {
  studentSync.status = text;
  const el = document.getElementById('studentSyncStatus');
  if (el) el.textContent = text;
}
function studentSnapshot() {
  const p = activeStudentProfile;
  return { v: 1, name: p.name, xp: myStudentXP, caught: [...studentCaughtList], counts: p.captureCounts || {}, dup: p.duplicates || {}, power: p.power || {},
    shiny: p.shinyCaught || [], balls: p.raidBalls || { great: 0, ultra: 0 }, tickets: safeXP(p.pvpTickets), wins: safeXP(p.raidWins), stats: p.freeStats || null,
    course: classroomCourse.subject + ' · ' + classroomCourse.title, applied: (p.appliedCmds || []).slice(-100), at: Date.now() };
}
async function publishStudentSnapshot(token) {
  if (token !== studentSync.token || !activeStudentProfile || !studentSync.secrets) return;
  if (!studentSync.links.some(link => link.ok)) return;
  const text = await classSeal(studentSync.secrets, studentSnapshot());
  if (token !== studentSync.token) return;
  publishClassMessage(studentSync.links, CLASS_SYNC_ROOT + '/' + studentSync.secrets.topic + '/p/' + studentSync.key, text, true);
}
function scheduleStudentSnapshot(delay = 2500) {
  if (!studentSync.secrets) return;
  // 이미 예약된 업로드가 더 빠르면 그대로 둔다(연속 저장 때문에 업로드가 계속 밀리지 않게).
  const due = Date.now() + delay;
  if (studentSync.timer && studentSync.due <= due) return;
  clearTimeout(studentSync.timer);
  const token = studentSync.token;
  studentSync.due = due;
  studentSync.timer = setTimeout(() => { studentSync.timer = 0; publishStudentSnapshot(token).catch(error => console.warn(error)); }, delay);
}
function stopStudentSync() {
  studentSync.token++; clearTimeout(studentSync.timer); studentSync.timer = 0;
  for (const link of studentSync.links) link.stop();
  studentSync.links = []; studentSync.secrets = null; studentSync.key = '';
}
async function startStudentSync() {
  stopStudentSync();
  const token = studentSync.token;
  if (!classSyncCode || !activeStudentProfile) { setStudentSyncStatus(''); return; }
  if (!classCryptoReady()) { setStudentSyncStatus('이 주소에서는 학급 동기화를 쓸 수 없어요 (https 주소로 들어오세요).'); return; }
  setStudentSyncStatus('학급 코드 ' + classSyncCode + ' · 선생님과 연결 중…');
  const secrets = await classSecrets(classSyncCode);
  const key = await classStudentKey(secrets, activeStudentProfile.name);
  if (token !== studentSync.token) return;
  studentSync.secrets = secrets; studentSync.key = key;
  const refresh = () => {
    if (token !== studentSync.token) return;
    const online = studentSync.links.some(link => link.ok);
    setStudentSyncStatus('학급 코드 ' + classSyncCode + (online ? ' · 선생님과 연결됨 ✓' : ' · 연결 중… (혼자 학습은 계속 할 수 있어요)'));
    if (online) scheduleStudentSnapshot(400);
  };
  const onMessage = async (topic, payload) => {
    if (token !== studentSync.token || !payload) return;
    const data = await classOpen(secrets, payload);
    if (token === studentSync.token && data && Array.isArray(data.cmds)) applyClassCommands(data.cmds);
  };
  studentSync.links = openClassLinks([CLASS_SYNC_ROOT + '/' + secrets.topic + '/c/' + key], onMessage, refresh);
}
const syncOriginalSave = saveStudentProfile;
saveStudentProfile = function () {
  const result = syncOriginalSave.apply(this, arguments);
  scheduleStudentSnapshot();
  return result;
};
const syncOriginalLoad = loadStudentProfile;
loadStudentProfile = function (name) {
  syncOriginalLoad.apply(this, arguments);
  if (classSyncCode && activeStudentProfile) startStudentSync().catch(error => console.warn(error));
};
const syncOriginalRecordSolo = typeof recordSoloLearning === 'function' ? recordSoloLearning : null;
if (syncOriginalRecordSolo) {
  recordSoloLearning = function (quiz, correct) {
    const result = syncOriginalRecordSolo.apply(this, arguments);
    const p = activeStudentProfile;
    if (p) {
      const stats = p.freeStats = p.freeStats && typeof p.freeStats === 'object' ? p.freeStats : { total: 0, correct: 0, courses: {} };
      stats.total = safeXP(stats.total) + 1; if (correct) stats.correct = safeXP(stats.correct) + 1;
      const course = stats.courses[classroomCourse.id] = stats.courses[classroomCourse.id] || { t: 0, c: 0 };
      course.t++; if (correct) course.c++;
      // 방 없이 학습할 때는 전송할 선생님 방이 없으므로 대기열이 쌓이지 않게 비운다.
      if (freeStudyMode && Array.isArray(p.learningPending)) p.learningPending = p.learningPending.filter(event => event.room !== hostRoomCode);
      saveStudentProfile();
    }
    return result;
  };
}

/* ---------- 학생: 방 없이 혼자 학습 ---------- */
function readClassSyncStore() {
  try { const saved = JSON.parse(localStorage.getItem(CLASS_SYNC_STORE) || 'null'); return saved && typeof saved === 'object' ? saved : {}; } catch (error) { return {}; }
}
function writeClassSyncStore(patch) {
  try { localStorage.setItem(CLASS_SYNC_STORE, JSON.stringify({ ...readClassSyncStore(), ...patch })); } catch (error) {}
}
function freeCourseOptions(subject, selectedId) {
  const units = readCourses().filter(course => course.subject === subject);
  return units.map(course => '<option value="' + escapeClassroomText(course.id) + '"' + (course.id === selectedId ? ' selected' : '') + '>' + escapeClassroomText(course.title) + '</option>').join('');
}
function freeSubjectOptions(selected) {
  return [...new Set(readCourses().map(course => course.subject))].map(subject => '<option' + (subject === selected ? ' selected' : '') + '>' + escapeClassroomText(subject) + '</option>').join('');
}
function renderFreeStudyJoin() {
  const joinBox = document.getElementById('studentJoinBox');
  if (!joinBox || document.getElementById('freeStudySection')) return;
  const store = readClassSyncStore();
  const params = new URLSearchParams(location.search);
  const urlCode = normalizeClassCode(params.get('class'));
  const courses = readCourses();
  const saved = courses.find(course => course.id === store.courseId) || courses[0];
  const section = document.createElement('section');
  section.id = 'freeStudySection'; section.className = 'free-study-section';
  section.className += ' student-join-path';
  section.innerHTML = '<h3>🌱 혼자 학습하기</h3>' +
    '<p>방 코드가 없어도 돼요. 과목과 단원을 고르세요.</p>' +
    '<label>과목 <select id="freeStudySubject">' + freeSubjectOptions(saved?.subject) + '</select></label>' +
    '<label>단원 <select id="freeStudyUnit">' + freeCourseOptions(saved?.subject, saved?.id) + '</select></label>' +
    '<label>학급 코드 <small>(선생님이 알려 준 경우만 · 선생님이 내 포켓몬을 보고 보상을 줄 수 있어요)</small>' +
    '<input type="text" id="freeStudyClassCode" class="student-input" maxlength="24" autocomplete="off" placeholder="예: K7M2QX9A" value="' + escapeClassroomText(urlCode || store.code || '') + '"></label>' +
    '<button type="button" class="btn-student-primary free-study-start" id="freeStudyStart">🌱 혼자 학습 시작하기</button>';
  const paths = joinBox.querySelector('.student-join-paths');
  if (paths) paths.appendChild(section);
  else { const primary = [...joinBox.querySelectorAll('button.btn-student-primary')].pop(); joinBox.insertBefore(section, primary || null); }
  document.getElementById('freeStudySubject').addEventListener('change', event => {
    document.getElementById('freeStudyUnit').innerHTML = freeCourseOptions(event.target.value, '');
  });
  document.getElementById('freeStudyStart').addEventListener('click', startFreeStudy);
}
function startFreeStudy() {
  const errorEl = document.getElementById('studentJoinError');
  const nameInput = document.getElementById('studentJoinName');
  const name = normalizeStudentName(nameInput.value);
  if (!name) { errorEl.textContent = '내 번호와 이름을 입력하세요.'; nameInput.focus(); return; }
  const course = readCourses().find(item => item.id === document.getElementById('freeStudyUnit').value);
  if (!course) { errorEl.textContent = '과목과 단원을 선택하세요.'; return; }
  const code = normalizeClassCode(document.getElementById('freeStudyClassCode').value);
  if (code && !validClassCode(code)) { errorEl.textContent = '학급 코드는 글자·숫자 4~24자로 입력하세요.'; return; }
  errorEl.textContent = '';
  classSyncCode = code; writeClassSyncStore({ code, courseId: course.id });
  if (!code) { stopStudentSync(); setStudentSyncStatus(''); }
  nameInput.value = name;
  if (activeStudentProfile && activeStudentProfile.name !== name) saveStudentProfile();
  loadStudentProfile(name);
  voice.unlock();
  freeStudyMode = true;
  try { applyClassroomCourse(course); } catch (error) { errorEl.textContent = '문제 정보를 불러오지 못했어요.'; freeStudyMode = false; return; }
  enterFreeStudyScreen();
}
function enterFreeStudyScreen() {
  document.getElementById('studentJoinBox').style.display = 'none';
  document.getElementById('studentSoloBox').style.display = 'flex';
  document.getElementById('studentWelcomeName').textContent = '🎒 ' + myStudentName;
  const raidName = document.getElementById('studentRaidPlayerName'); if (raidName) raidName.textContent = '🎒 ' + myStudentName;
  document.getElementById('classroomCourseBadge').textContent = '🌱 혼자 학습 · ' + classroomCourse.subject + ' · ' + classroomCourse.title;
  setStudentConnection('🌱 혼자 학습 중 · 선생님 방과 연결되지 않았어요', false);
  initStudentSoloGame();
  renderFreeStudyBar();
  if (typeof renderStudentCollection === 'function') renderStudentCollection();
  if (typeof renderStudentRaidBalls === 'function') renderStudentRaidBalls();
  if (typeof updateLearningReviewStatus === 'function') updateLearningReviewStatus();
  if (typeof maybeShowStudentGuide === 'function') maybeShowStudentGuide();
}
function renderFreeStudyBar() {
  const solo = document.getElementById('studentSoloBox');
  if (!solo) return;
  let bar = document.getElementById('freeStudyBar');
  if (!bar) { bar = document.createElement('div'); bar.id = 'freeStudyBar'; bar.className = 'free-study-bar'; solo.insertBefore(bar, solo.firstChild); }
  bar.hidden = !freeStudyMode;
  if (!freeStudyMode) return;
  bar.innerHTML = '<label>과목 <select id="freeBarSubject">' + freeSubjectOptions(classroomCourse.subject) + '</select></label>' +
    '<label>단원 <select id="freeBarUnit">' + freeCourseOptions(classroomCourse.subject, classroomCourse.id) + '</select></label>' +
    '<span id="studentSyncStatus" role="status">' + escapeClassroomText(studentSync.status) + '</span>';
  document.getElementById('freeBarSubject').addEventListener('change', event => {
    const first = readCourses().find(course => course.subject === event.target.value);
    if (first) changeFreeStudyCourse(first.id);
  });
  document.getElementById('freeBarUnit').addEventListener('change', event => changeFreeStudyCourse(event.target.value));
}
function changeFreeStudyCourse(courseId) {
  const course = readCourses().find(item => item.id === courseId);
  if (!course) return;
  try { applyClassroomCourse(course); } catch (error) { return; }
  writeClassSyncStore({ courseId });
  studentCurrentStageId = 1; studentCurrentPokeIdx = 0; currentSoloQuiz = null; soloCaptureBusy = false;
  document.getElementById('classroomCourseBadge').textContent = '🌱 혼자 학습 · ' + classroomCourse.subject + ' · ' + classroomCourse.title;
  renderStudentStageTabs(); renderStudentSoloGame(); renderFreeStudyBar(); saveStudentProfile();
}
const syncOriginalSwitchProfile = switchStudentProfile;
switchStudentProfile = function () {
  const wasFree = freeStudyMode;
  syncOriginalSwitchProfile.apply(this, arguments);
  if (document.getElementById('studentJoinBox')?.style.display !== 'none') {
    freeStudyMode = false; stopStudentSync(); setStudentSyncStatus('');
    const bar = document.getElementById('freeStudyBar'); if (bar) bar.hidden = true;
    if (wasFree) setStudentConnection('닉네임을 선택하거나 새로 입력하세요', false);
  }
};
const syncOriginalJoin = joinClassroomBattle;
joinClassroomBattle = function () {
  freeStudyMode = false;
  const bar = document.getElementById('freeStudyBar'); if (bar) bar.hidden = true;
  syncOriginalJoin.apply(this, arguments);
};

/* ---------- 교사: 학생 관리 (실시간 방 학생 + 학급 코드) ---------- */
const teacherClass = { mode: 'code', code: '', secrets: null, links: [], students: new Map(), cmds: {}, selected: '', token: 0, ready: false, notice: '' };
const roomManager = { roomCode: '', cmds: {}, selected: '', bulkOpen: false, lastSignature: '' };
function syncRoomManagerCode() {
  const code = typeof hostRoomCode === 'string' ? hostRoomCode : '';
  if (roomManager.roomCode !== code) {
    roomManager.roomCode = code;
    roomManager.cmds = {};
    roomManager.selected = '';
    roomManager.bulkOpen = false;
    roomManager.lastSignature = '';
  }
}
function updateRoomManagerBadge() {
  const badge = document.getElementById('roomManagerCount');
  if (badge) badge.textContent = String(typeof connectedStudents !== 'undefined' ? connectedStudents.size : 0);
}
function roomStudentRecord(s) {
  const selectedName = s.selectedPokemon ? pokemonLabel(s.selectedPokemon) : '준비 중';
  return {
    name: s.name,
    xp: safeXP(s.xp),
    caught: Array.isArray(s.caught) ? s.caught : [],
    counts: s.counts || {},
    power: s.powers || {},
    shiny: Array.isArray(s.shiny) ? s.shiny : (s.shinySelected && s.selectedPokemon ? [s.selectedPokemon] : []),
    balls: s.balls || { great: 0, ultra: 0 },
    tickets: safeXP(s.pvpTickets),
    selectedName,
    course: (typeof classroomCourse !== 'undefined' ? classroomCourse.subject + ' · ' + classroomCourse.title : ''),
    at: s.lastSeen || Date.now()
  };
}
function roomRenderSignature() {
  const rows = typeof connectedStudents !== 'undefined'
    ? [...connectedStudents.entries()].map(([id, s]) => [id, s.name, s.xp, s.selectedPokemon, s.caught, s.counts, s.powers, s.shiny, s.balls, s.pvpTickets, roomManager.cmds[id]?.length || 0])
    : [];
  return JSON.stringify({ code: roomManager.roomCode, selected: roomManager.selected, notice: teacherClass.notice, rows });
}
function sendRoomCommand(studentId, command, silent = false) {
  syncRoomManagerCode();
  if (typeof connectedStudents === 'undefined' || !connectedStudents.has(studentId)) return false;
  const cmd = { ...command, id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), at: Date.now() };
  roomManager.cmds[studentId] = [...(roomManager.cmds[studentId] || []), cmd].slice(-50);
  const sent = typeof sendClassroomMessage === 'function' && sendClassroomMessage(mqttHostClient, 'to_student/' + studentId, { type: 'ROOM_COMMANDS', cmds: roomManager.cmds[studentId] });
  if (!sent) {
    roomManager.cmds[studentId] = roomManager.cmds[studentId].filter(item => item.id !== cmd.id);
    if (!silent) teacherClass.notice = '서버에 연결되지 않아 보내지 못했어요. 연결 상태를 확인한 뒤 다시 눌러 주세요.';
  } else if (!silent) {
    teacherClass.notice = '명령을 보냈어요. 학생 화면에 바로 적용돼요.';
  }
  if (!silent) renderClassManager();
  return !!sent;
}
function sendRoomCommandToAll(command) {
  syncRoomManagerCode();
  const ids = typeof connectedStudents !== 'undefined' ? [...connectedStudents.keys()] : [];
  let sentCount = 0;
  for (const id of ids) if (sendRoomCommand(id, command, true)) sentCount++;
  teacherClass.notice = sentCount
    ? '방에 있는 학생 ' + sentCount + '명에게 선물을 보냈어요.'
    : '선물을 보낼 수 있는 학생이 없거나 서버에 연결되지 않았어요.';
  renderClassManager();
  return sentCount;
}
function openRoomStudentManager(studentId = '') {
  syncRoomManagerCode();
  teacherClass.mode = 'room';
  teacherClass.notice = '';
  roomManager.selected = studentId && typeof connectedStudents !== 'undefined' && connectedStudents.has(studentId) ? studentId : '';
  const panel = ensureClassManagerPanel();
  panel.hidden = false;
  renderClassManager();
}
function readTeacherClassStore() {
  try { const saved = JSON.parse(localStorage.getItem(TEACHER_CLASS_STORE) || 'null'); return saved && typeof saved === 'object' ? saved : {}; } catch (error) { return {}; }
}
function writeTeacherClassStore(patch) {
  try { localStorage.setItem(TEACHER_CLASS_STORE, JSON.stringify({ ...readTeacherClassStore(), ...patch })); } catch (error) {}
}
function teacherCacheKey() { return 'pokemon_teacher_class_cache_' + teacherClass.secrets.topic; }
function saveTeacherClassCache() {
  try { localStorage.setItem(teacherCacheKey(), JSON.stringify({ students: [...teacherClass.students.entries()], cmds: teacherClass.cmds })); } catch (error) {}
}
function loadTeacherClassCache() {
  try {
    const saved = JSON.parse(localStorage.getItem(teacherCacheKey()) || 'null');
    if (saved && Array.isArray(saved.students)) for (const [key, value] of saved.students) teacherClass.students.set(key, value);
    if (saved && saved.cmds && typeof saved.cmds === 'object') teacherClass.cmds = saved.cmds;
  } catch (error) {}
}
function classStudentLevel(xp) { return trainerLevel(xp); }
function formatClassAge(at) {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 1) return '방금'; if (minutes < 60) return minutes + '분 전';
  const hours = Math.round(minutes / 60); if (hours < 24) return hours + '시간 전';
  return Math.round(hours / 24) + '일 전';
}
function ensureClassManagerPanel() {
  let panel = document.getElementById('classManagerPanel');
  if (panel) return panel;
  panel = document.createElement('div');
  panel.id = 'classManagerPanel'; panel.className = 'class-manager-overlay'; panel.hidden = true;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', '학생 관리');
  panel.innerHTML = '<div class="class-manager-box"><div class="class-manager-head"><h2>👩‍🎓 학생 관리</h2><button type="button" id="classManagerClose" class="adventure-button">닫기 ✕</button></div><div id="classManagerBody"></div></div>';
  document.body.appendChild(panel);
  document.getElementById('classManagerClose').addEventListener('click', closeClassManager);
  panel.addEventListener('click', event => { if (event.target === panel) closeClassManager(); });
  return panel;
}
function openClassManager() {
  teacherClass.mode = 'code';
  teacherClass.notice = '';
  const panel = ensureClassManagerPanel();
  panel.hidden = false;
  const saved = readTeacherClassStore();
  if (saved.code && !teacherClass.secrets) connectClassManager(saved.code);
  else renderClassManager();
}
function closeClassManager() { const panel = document.getElementById('classManagerPanel'); if (panel) panel.hidden = true; }
async function connectClassManager(rawCode) {
  const code = normalizeClassCode(rawCode);
  if (!validClassCode(code)) { teacherClass.notice = '학급 코드는 글자·숫자 4~24자로 입력하세요.'; renderClassManager(); return; }
  if (!classCryptoReady()) { teacherClass.notice = '이 주소(http)에서는 사용할 수 없어요. https 주소로 열어 주세요.'; renderClassManager(); return; }
  disconnectClassManager();
  const token = ++teacherClass.token;
  teacherClass.code = code; teacherClass.notice = '';
  writeTeacherClassStore({ code });
  teacherClass.secrets = await classSecrets(code);
  if (token !== teacherClass.token) return;
  teacherClass.students = new Map(); teacherClass.cmds = {};
  loadTeacherClassCache();
  const root = CLASS_SYNC_ROOT + '/' + teacherClass.secrets.topic;
  teacherClass.links = openClassLinks([root + '/p/#'], async (topic, payload) => {
    if (token !== teacherClass.token || !payload) return;
    const key = topic.split('/').pop();
    const data = await classOpen(teacherClass.secrets, payload);
    if (token !== teacherClass.token || !data || data.v !== 1 || typeof data.name !== 'string') return;
    const previous = teacherClass.students.get(key);
    if (previous && previous.at > data.at) return;
    teacherClass.students.set(key, data);
    pruneAppliedClassCommands(key, data);
    saveTeacherClassCache();
    if (teacherClass.mode === 'code') renderClassManager();
  }, () => { if (token === teacherClass.token && teacherClass.mode === 'code') renderClassManager(); });
  renderClassManager();
}
function disconnectClassManager() {
  teacherClass.token++;
  for (const link of teacherClass.links) link.stop();
  teacherClass.links = []; teacherClass.secrets = null;
}
function pruneAppliedClassCommands(key, snapshot) {
  const list = teacherClass.cmds[key];
  if (!Array.isArray(list) || !list.length) return;
  const applied = new Set(snapshot.applied || []);
  const remain = list.filter(cmd => !applied.has(cmd.id));
  if (remain.length === list.length) return;
  teacherClass.cmds[key] = remain;
  publishClassCommands(key).catch(error => console.warn(error));
}
async function publishClassCommands(key) {
  if (!teacherClass.secrets) return 0;
  const text = await classSeal(teacherClass.secrets, { cmds: teacherClass.cmds[key] || [] });
  return publishClassMessage(teacherClass.links, CLASS_SYNC_ROOT + '/' + teacherClass.secrets.topic + '/c/' + key, text, true);
}
async function sendClassCommand(key, command) {
  if (!teacherClass.secrets || !teacherClass.students.has(key)) return false;
  const cmd = { ...command, id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), at: Date.now() };
  teacherClass.cmds[key] = [...(teacherClass.cmds[key] || []), cmd].slice(-50);
  saveTeacherClassCache();
  const sent = await publishClassCommands(key);
  teacherClass.notice = sent ? '명령을 보냈어요. 학생이 앱을 열면 적용돼요.' : '서버에 연결되지 않아 아직 보내지 못했어요. 연결 후 다시 눌러 주세요.';
  if (!sent) teacherClass.cmds[key] = teacherClass.cmds[key].filter(item => item.id !== cmd.id);
  saveTeacherClassCache(); renderClassManager();
  return !!sent;
}
function classPokemonRows(student) {
  return (student.caught || []).map(id => ({ id, name: pokemonLabel(id), count: Math.max(1, Number(student.counts?.[id]) || 1), shiny: (student.shiny || []).includes(id), power: Number(student.power?.[id]) || 0 }));
}
function classRewardPokemonOptionsHtml() {
  // 선생님 보상 전용 포켓몬(뮤)을 목록 맨 위에 보여 준다.
  const teacherOnly = new Set((typeof TEACHER_REWARD_POKEMON !== 'undefined' ? TEACHER_REWARD_POKEMON : []).map(p => p.id));
  const rewardList = [...adventureCatalog.values()].sort((a, b) => Number(teacherOnly.has(b.id)) - Number(teacherOnly.has(a.id)));
  return rewardList.map(p => '<option value="' + p.id + '">' + (teacherOnly.has(p.id) ? '✨ ' + escapeClassroomText(p.name) + ' (선생님 특별 보상)' : escapeClassroomText(p.name)) + '</option>').join('');
}
function renderClassManager() {
  const body = document.getElementById('classManagerBody');
  if (!body || document.getElementById('classManagerPanel')?.hidden !== false) return;
  syncRoomManagerCode();
  const roomCount = typeof connectedStudents !== 'undefined' ? connectedStudents.size : 0;
  let html = '<div class="class-mode-tabs" role="tablist" aria-label="학생 관리 방식">' +
    '<button type="button" id="classTabRoom" role="tab" aria-selected="' + (teacherClass.mode === 'room') + '">🏫 현재 방 학생 (' + roomCount + '명)</button>' +
    '<button type="button" id="classTabCode" role="tab" aria-selected="' + (teacherClass.mode === 'code') + '">🔑 학급 코드 (혼자 학습)</button></div>';
  if (teacherClass.mode === 'room') {
    const online = typeof hostReady !== 'undefined' && hostReady;
    html += '<section class="class-code-row"><span class="class-link-state">방 코드 <b>' + escapeClassroomText(roomManager.roomCode || '-') + '</b> · ' +
      (online ? '🟢 실시간 연결됨' : '🟡 서버 연결 중…') + ' · 접속 ' + roomCount + '명</span>' +
      '<button type="button" class="adventure-button" id="roomShowQr">📡 방 코드·QR 보기</button></section>';
    if (teacherClass.notice) html += '<p class="class-notice" role="status">' + escapeClassroomText(teacherClass.notice) + '</p>';
    const rawSelected = roomManager.selected && typeof connectedStudents !== 'undefined' ? connectedStudents.get(roomManager.selected) : null;
    html += rawSelected ? renderClassStudentDetail(roomManager.selected, roomStudentRecord(rawSelected), 'room') : renderRoomStudentTable();
    roomManager.lastSignature = roomRenderSignature();
  } else {
    const saved = readTeacherClassStore();
    const online = teacherClass.links.some(link => link.ok);
    html += '<section class="class-code-row"><label>학급 코드 <input id="classManagerCode" type="text" maxlength="24" autocomplete="off" value="' + escapeClassroomText(teacherClass.code || saved.code || '') + '" placeholder="4~24자 글자·숫자"></label>' +
      '<button type="button" class="adventure-button" id="classManagerConnect">연결</button><button type="button" class="adventure-button" id="classManagerNewCode">새 코드 만들기</button>' +
      '<span class="class-link-state">' + (teacherClass.secrets ? (online ? '🟢 서버 연결됨' : '🟡 서버 연결 중…') : '코드를 입력하고 연결하세요') + '</span></section>';
    if (teacherClass.notice) html += '<p class="class-notice" role="status">' + escapeClassroomText(teacherClass.notice) + '</p>';
    if (teacherClass.secrets) {
      const shareUrl = new URL('student.html', location.href); shareUrl.search = ''; shareUrl.hash = ''; shareUrl.searchParams.set('class', teacherClass.code);
      html += '<p class="class-share">학생에게 알려 줄 주소: <input id="classShareUrl" readonly value="' + escapeClassroomText(shareUrl.href) + '"><button type="button" class="adventure-button" id="classShareCopy">복사</button></p>' +
        '<p class="class-help">이 주소로 들어오면 학급 코드가 자동으로 들어가요. 학생이 이름을 적고 학습을 시작하면 아래에 나타납니다. 코드를 아는 사람만 볼 수 있도록 암호화되어 있어요.</p>';
      const selected = teacherClass.students.get(teacherClass.selected);
      html += selected ? renderClassStudentDetail(teacherClass.selected, selected, 'code') : renderClassStudentTable();
    }
  }
  // 새 학생 기록이 도착해 화면을 다시 그려도, 선생님이 입력 중이던 값과 커서는 그대로 둔다.
  const focusedId = body.contains(document.activeElement) ? document.activeElement.id : '';
  body.innerHTML = html;
  for (const [id, value] of Object.entries(classManagerDrafts)) {
    const field = body.querySelector('#' + id);
    if (!field) continue;
    if (field.type === 'checkbox') field.checked = !!value;
    else field.value = value;
  }
  body.querySelectorAll('input[id]:not([readonly]), select[id]').forEach(field => {
    const saveDraft = () => { classManagerDrafts[field.id] = field.type === 'checkbox' ? field.checked : field.value; };
    field.addEventListener('input', saveDraft);
    field.addEventListener('change', saveDraft);
  });
  const bulkEl = body.querySelector('.room-bulk-gift');
  if (bulkEl) bulkEl.addEventListener('toggle', () => { roomManager.bulkOpen = bulkEl.open; });
  if (focusedId) body.querySelector('#' + focusedId)?.focus();
  bindClassManagerEvents(body);
}
const classManagerDrafts = {};
function renderRoomStudentTable() {
  const entries = typeof connectedStudents !== 'undefined' ? [...connectedStudents.entries()] : [];
  const rows = entries.sort((a, b) => a[1].name.localeCompare(b[1].name, 'ko', { numeric: true }));
  if (!rows.length) return '<p class="class-empty">아직 방에 들어온 학생이 없어요. 학생이 방 코드(' + escapeClassroomText(roomManager.roomCode || '-') + ')로 입장하면 여기에서 캐릭터를 삭제하거나 선물할 수 있어요.</p>';
  const options = classRewardPokemonOptionsHtml();
  return '<table class="class-table"><thead><tr><th>번호·이름</th><th>레벨</th><th>보유 포켓몬</th><th class="class-col-opt">출전 포켓몬</th><th class="class-col-opt">대기 명령</th><th></th></tr></thead><tbody>' +
    rows.map(([key, s]) => {
      const partner = s.selectedPokemon ? pokemonLabel(s.selectedPokemon) : '준비 중';
      const pending = (roomManager.cmds[key] || []).length;
      return '<tr><td>' + escapeClassroomText(s.name) + '</td><td>Lv.' + classStudentLevel(s.xp) + '</td><td>' + (s.caught || []).length + '마리</td><td class="class-col-opt">' + escapeClassroomText(partner) + '</td><td class="class-col-opt">' + (pending ? pending + '건' : '-') +
        '</td><td><button type="button" class="adventure-button room-open" data-key="' + escapeClassroomText(key) + '">삭제·선물</button></td></tr>';
    }).join('') + '</tbody></table>' +
    '<details class="room-bulk-gift"' + (roomManager.bulkOpen ? ' open' : '') + '><summary>🎉 방에 있는 학생 ' + rows.length + '명 모두에게 한 번에 선물하기</summary>' +
    '<div class="class-reward-grid">' +
    '<label>XP <input type="number" id="roomBulkXp" min="1" max="100000" value="300"></label><button type="button" class="adventure-button room-bulk-give" data-give="xp">모두에게 XP 주기</button>' +
    '<label>포켓몬 <select id="roomBulkPokemon">' + options + '</select><span class="class-shiny-wrap"><input type="checkbox" id="roomBulkShiny"> ✨ 이로치로 선물</span></label><button type="button" class="adventure-button room-bulk-give" data-give="pokemon">모두에게 포켓몬 주기</button>' +
    '<label>볼 <select id="roomBulkBall"><option value="great">🔵 슈퍼볼</option><option value="ultra">🟡 하이퍼볼</option></select> <input type="number" id="roomBulkBallCount" min="1" max="20" value="1"></label><button type="button" class="adventure-button room-bulk-give" data-give="ball">모두에게 볼 주기</button>' +
    '<label>대전권 <input type="number" id="roomBulkTickets" min="1" max="20" value="1"></label><button type="button" class="adventure-button room-bulk-give" data-give="tickets">모두에게 대전권 주기</button></div></details>';
}
function renderClassStudentTable() {
  const rows = [...teacherClass.students.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name, 'ko', { numeric: true }));
  if (!rows.length) return '<p class="class-empty">아직 올라온 학생 기록이 없어요. 학생이 위 주소로 들어와 혼자 학습을 시작하면 나타납니다.</p>';
  return '<table class="class-table"><thead><tr><th>번호·이름</th><th>레벨</th><th>포켓몬</th><th class="class-col-opt">정답률</th><th>최근 접속</th><th class="class-col-opt">대기 명령</th><th></th></tr></thead><tbody>' +
    rows.map(([key, s]) => {
      const rate = s.stats?.total ? Math.round(100 * s.stats.correct / s.stats.total) + '% (' + s.stats.total + '문제)' : '-';
      const pending = (teacherClass.cmds[key] || []).length;
      return '<tr><td>' + escapeClassroomText(s.name) + '</td><td>Lv.' + classStudentLevel(s.xp) + '</td><td>' + (s.caught || []).length + '마리</td><td class="class-col-opt">' + rate + '</td><td>' + formatClassAge(s.at) + '</td><td class="class-col-opt">' + (pending ? pending + '건' : '-') +
        '</td><td><button type="button" class="adventure-button class-open" data-key="' + key + '">관리</button></td></tr>';
    }).join('') + '</tbody></table>';
}
function renderClassStudentDetail(key, s, mode = 'code') {
  const pokemon = classPokemonRows(s);
  const pending = mode === 'room' ? (roomManager.cmds[key] || []) : (teacherClass.cmds[key] || []);
  const options = classRewardPokemonOptionsHtml();
  const statusLine = mode === 'room'
    ? '실시간 방 접속 중 · ' + escapeClassroomText(s.course || '') + ' · 출전: ' + escapeClassroomText(s.selectedName || '준비 중') + ' · 슈퍼볼 ' + (s.balls?.great || 0) + ' · 하이퍼볼 ' + (s.balls?.ultra || 0) + ' · 대전권 ' + (s.tickets || 0) + '장'
    : '마지막 기록 ' + formatClassAge(s.at) + ' · ' + escapeClassroomText(s.course || '') + ' · 슈퍼볼 ' + (s.balls?.great || 0) + ' · 하이퍼볼 ' + (s.balls?.ultra || 0) + ' · 대전권 ' + (s.tickets || 0) + '장';
  return '<section class="class-detail"><div class="class-detail-head"><button type="button" class="adventure-button" id="classBack">← 목록</button><h3>' + escapeClassroomText(s.name) + ' · Lv.' + classStudentLevel(s.xp) + ' · ' + s.xp + ' XP</h3></div>' +
    '<p class="class-help">' + statusLine + '</p>' +
    '<h4>내 포켓몬 ' + pokemon.length + '마리</h4>' +
    (pokemon.length ? '<div class="class-pokemon-grid">' + pokemon.map(p => '<div class="class-pokemon"><img src="' + getPokemonArtworkUrl(p.id, p.shiny) + '" alt="" loading="lazy"><strong>' + escapeClassroomText(p.name) + (p.shiny ? ' ✨' : '') + '</strong><small>보유 ' + p.count + '마리' + (p.power ? ' · 강화 +' + p.power : '') + '</small>' +
      '<button type="button" class="class-remove" data-id="' + p.id + '">삭제</button></div>').join('') + '</div>' : '<p class="class-empty">잡은 포켓몬이 없어요.</p>') +
    '<h4>보상 보내기</h4><div class="class-reward-grid">' +
    '<label>XP <input type="number" id="classRewardXp" min="1" max="100000" value="300"></label><button type="button" class="adventure-button class-give" data-give="xp">XP 주기</button>' +
    '<label>포켓몬 <select id="classRewardPokemon">' + options + '</select><span class="class-shiny-wrap"><input type="checkbox" id="classRewardShiny"> ✨ 이로치로 선물</span></label><button type="button" class="adventure-button class-give" data-give="pokemon">포켓몬 주기</button>' +
    '<label>볼 <select id="classRewardBall"><option value="great">🔵 슈퍼볼</option><option value="ultra">🟡 하이퍼볼</option></select> <input type="number" id="classRewardBallCount" min="1" max="20" value="1"></label><button type="button" class="adventure-button class-give" data-give="ball">볼 주기</button>' +
    '<label>대전권 <input type="number" id="classRewardTickets" min="1" max="20" value="1"></label><button type="button" class="adventure-button class-give" data-give="tickets">대전권 주기</button></div>' +
    (pending.length ? '<h4>아직 적용되지 않은 명령 ' + pending.length + '건</h4><ul class="class-pending">' + pending.map(cmd => '<li>' + escapeClassroomText(describeClassCommand(cmd)) + '</li>').join('') + '</ul>' : '') + '</section>';
}
function describeClassCommand(cmd) {
  if (cmd.type === 'giveXp') return 'XP ' + cmd.amount + ' 주기';
  if (cmd.type === 'addPokemon') return (cmd.shiny ? '✨ 이로치 ' : '') + pokemonLabel(cmd.pokemonId) + ' 선물';
  if (cmd.type === 'removePokemon') return pokemonLabel(cmd.pokemonId) + ' 삭제';
  if (cmd.type === 'giveBall') return (cmd.ball === 'great' ? '슈퍼볼 ' : '하이퍼볼 ') + cmd.amount + '개 주기';
  if (cmd.type === 'giveTickets') return '대전권 ' + cmd.amount + '장 주기';
  return '명령';
}
function buildRewardCommand(body, kind, prefix) {
  const num = id => Math.max(1, Math.floor(Number(body.querySelector('#' + id).value) || 0));
  if (kind === 'xp') return { type: 'giveXp', amount: Math.min(100000, num(prefix + 'Xp')) };
  if (kind === 'pokemon') return { type: 'addPokemon', pokemonId: Number(body.querySelector('#' + prefix + 'Pokemon').value), shiny: !!body.querySelector('#' + prefix + 'Shiny')?.checked };
  if (kind === 'ball') return { type: 'giveBall', ball: body.querySelector('#' + prefix + 'Ball').value, amount: Math.min(20, num(prefix + 'BallCount')) };
  if (kind === 'tickets') return { type: 'giveTickets', amount: Math.min(20, num(prefix + 'Tickets')) };
  return null;
}
function bindClassManagerEvents(body) {
  const on = (id, fn) => { const el = body.querySelector('#' + id); if (el) el.addEventListener('click', fn); };
  on('classTabRoom', () => { teacherClass.mode = 'room'; teacherClass.notice = ''; renderClassManager(); });
  on('classTabCode', () => {
    teacherClass.mode = 'code'; teacherClass.notice = '';
    const saved = readTeacherClassStore();
    if (saved.code && !teacherClass.secrets) connectClassManager(saved.code);
    else renderClassManager();
  });
  on('roomShowQr', () => { closeClassManager(); if (typeof openMultiplayerModal === 'function') openMultiplayerModal(); });
  on('classManagerConnect', () => { const value = body.querySelector('#classManagerCode').value; delete classManagerDrafts.classManagerCode; connectClassManager(value); });
  on('classManagerNewCode', () => { const field = body.querySelector('#classManagerCode'); field.value = classManagerDrafts.classManagerCode = newClassCode(); });
  on('classShareCopy', async () => { const field = body.querySelector('#classShareUrl'); try { await navigator.clipboard.writeText(field.value); teacherClass.notice = '주소를 복사했어요.'; } catch (error) { field.select(); teacherClass.notice = '주소를 선택했어요. Ctrl+C로 복사하세요.'; } renderClassManager(); });
  on('classBack', () => {
    if (teacherClass.mode === 'room') roomManager.selected = '';
    else teacherClass.selected = '';
    teacherClass.notice = '';
    renderClassManager();
  });
  body.querySelectorAll('.room-open').forEach(button => button.addEventListener('click', () => { roomManager.selected = button.dataset.key; teacherClass.notice = ''; renderClassManager(); }));
  body.querySelectorAll('.class-open').forEach(button => button.addEventListener('click', () => { teacherClass.selected = button.dataset.key; teacherClass.notice = ''; renderClassManager(); }));
  body.querySelectorAll('.class-remove').forEach(button => button.addEventListener('click', () => {
    const id = Number(button.dataset.id);
    if (teacherClass.mode === 'room') {
      const student = typeof connectedStudents !== 'undefined' ? connectedStudents.get(roomManager.selected) : null;
      if (!student || !confirm(student.name + ' 학생의 ' + pokemonLabel(id) + '을(를) 삭제할까요?\n보유 수와 강화 기록도 함께 사라져요.')) return;
      sendRoomCommand(roomManager.selected, { type: 'removePokemon', pokemonId: id });
    } else {
      const student = teacherClass.students.get(teacherClass.selected);
      if (!student || !confirm(student.name + ' 학생의 ' + pokemonLabel(id) + '을(를) 삭제할까요?\n보유 수와 강화 기록도 함께 사라져요.')) return;
      sendClassCommand(teacherClass.selected, { type: 'removePokemon', pokemonId: id });
    }
  }));
  body.querySelectorAll('.class-give').forEach(button => button.addEventListener('click', () => {
    const cmd = buildRewardCommand(body, button.dataset.give, 'classReward');
    if (!cmd) return;
    if (teacherClass.mode === 'room') sendRoomCommand(roomManager.selected, cmd);
    else sendClassCommand(teacherClass.selected, cmd);
  }));
  body.querySelectorAll('.room-bulk-give').forEach(button => button.addEventListener('click', () => {
    const cmd = buildRewardCommand(body, button.dataset.give, 'roomBulk');
    if (cmd) sendRoomCommandToAll(cmd);
  }));
}
/* ---------- 실시간 방 학생·교사 통신 연결 ---------- */
if (typeof sendClassroomMessage === 'function') {
  const roomOriginalSend = sendClassroomMessage;
  sendClassroomMessage = function (client, suffix, payload) {
    if (payload?.type === 'JOIN' && activeStudentProfile) {
      const counts = {}, powers = {};
      for (const id of studentCaughtList) {
        counts[id] = captureCount(id);
        const power = Math.max(0, Math.min(MAX_POKEMON_POWER, Math.floor(Number(activeStudentProfile.power?.[id]) || 0)));
        if (power > 0) powers[id] = power;
      }
      payload = {
        ...payload,
        counts,
        powers,
        shiny: (activeStudentProfile.shinyCaught || []).filter(id => studentCaughtList.includes(id)),
        balls: { great: safeXP(activeStudentProfile.raidBalls?.great), ultra: safeXP(activeStudentProfile.raidBalls?.ultra) },
        appliedCmds: Array.isArray(activeStudentProfile.appliedCmds) ? activeStudentProfile.appliedCmds.slice(-50) : []
      };
    }
    return roomOriginalSend(client, suffix, payload);
  };
}
if (typeof handleHostIncomingMessage === 'function') {
  const roomOriginalHostIncoming = handleHostIncomingMessage;
  handleHostIncomingMessage = function (data) {
    roomOriginalHostIncoming(data);
    if (data?.type !== 'JOIN' || typeof connectedStudents === 'undefined') return;
    const student = connectedStudents.get(data.studentId);
    if (!student) return;
    syncRoomManagerCode();
    const caughtSet = new Set(student.caught || []);
    const counts = {}, powers = {};
    for (const id of caughtSet) {
      counts[id] = Math.max(1, safeXP(data.counts?.[id]));
      const power = Math.max(0, Math.min(MAX_POKEMON_POWER, Math.floor(Number(data.powers?.[id]) || 0)));
      if (power > 0) powers[id] = power;
    }
    const shiny = Array.isArray(data.shiny) ? [...new Set(data.shiny.filter(id => caughtSet.has(id)))] : [];
    if (student.shinySelected && student.selectedPokemon && !shiny.includes(student.selectedPokemon)) shiny.push(student.selectedPokemon);
    const appliedCmds = Array.isArray(data.appliedCmds) ? data.appliedCmds.filter(id => typeof id === 'string' && id.length <= 60).slice(-100) : [];
    student.counts = counts;
    student.powers = powers;
    student.shiny = shiny;
    student.balls = { great: Math.min(99, safeXP(data.balls?.great)), ultra: Math.min(99, safeXP(data.balls?.ultra)) };
    student.appliedCmds = appliedCmds;
    const pending = roomManager.cmds[data.studentId];
    if (Array.isArray(pending) && pending.length) {
      const applied = new Set(appliedCmds);
      const remain = pending.filter(cmd => !applied.has(cmd.id));
      roomManager.cmds[data.studentId] = remain;
      if (remain.length && typeof mqttHostClient !== 'undefined' && mqttHostClient?.isConnected()) {
        sendClassroomMessage(mqttHostClient, 'to_student/' + data.studentId, { type: 'ROOM_COMMANDS', cmds: remain });
      }
    }
    updateRoomManagerBadge();
    if (document.getElementById('classManagerPanel')?.hidden === false && teacherClass.mode === 'room') {
      const sig = roomRenderSignature();
      if (sig !== roomManager.lastSignature) renderClassManager();
    }
  };
}
if (typeof handleStudentIncomingData === 'function') {
  const roomOriginalStudentIncoming = handleStudentIncomingData;
  handleStudentIncomingData = function (data) {
    if (data?.type === 'ROOM_COMMANDS' && Array.isArray(data.cmds)) {
      applyClassCommands(data.cmds);
      if (data.cmds.length && typeof sendStudentPresence === 'function' && mqttStudentClient?.isConnected()) sendStudentPresence();
      return;
    }
    roomOriginalStudentIncoming(data);
  };
}
if (typeof updateConnectedStudentsUI === 'function') {
  const roomOriginalUpdateConnectedUI = updateConnectedStudentsUI;
  updateConnectedStudentsUI = function () {
    roomOriginalUpdateConnectedUI();
    updateRoomManagerBadge();
    const el = document.getElementById('connectedStudentChips');
    if (el && typeof connectedStudents !== 'undefined' && connectedStudents.size) {
      el.innerHTML = [...connectedStudents.entries()].map(([id, s]) => {
        const partner = adventureCatalog.get(s.selectedPokemon)?.name || '포획 준비';
        const count = Array.isArray(s.caught) ? s.caught.length : 0;
        return '<button type="button" class="student-chip room-student-chip" onclick="openRoomStudentManager(' + JSON.stringify(id).replace(/"/g, '&quot;') + ')">🟢 ' +
          escapeClassroomText(s.name) + ' · ' + escapeClassroomText(partner) + ' (' + count + '마리) <span>관리</span></button>';
      }).join('');
    }
    if (document.getElementById('classManagerPanel')?.hidden === false && teacherClass.mode === 'room') {
      if (roomManager.selected && !connectedStudents.has(roomManager.selected)) {
        roomManager.selected = '';
        teacherClass.notice = '선택한 학생의 연결이 잠시 끊어져 목록으로 돌아왔어요.';
      }
      const sig = roomRenderSignature();
      if (sig !== roomManager.lastSignature) renderClassManager();
    }
  };
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && document.getElementById('classManagerPanel')?.hidden === false) closeClassManager();
  });
}
function installClassSync() {
  const params = new URLSearchParams(location.search);
  if (params.get('role') === 'student') {
    const urlCode = normalizeClassCode(params.get('class'));
    classSyncCode = validClassCode(urlCode) ? urlCode : normalizeClassCode(readClassSyncStore().code);
    renderFreeStudyJoin();
  } else {
    const nav = document.querySelector('.learning-home-header nav');
    if (nav && !document.getElementById('classManagerOpen')) {
      const button = document.createElement('button');
      button.type = 'button'; button.id = 'classManagerOpen'; button.textContent = '학생 관리';
      button.addEventListener('click', openClassManager);
      nav.insertBefore(button, nav.firstChild);
    }
    updateRoomManagerBadge();
  }
}
try { installClassSync(); } catch (error) { console.warn('class sync install failed', error); }
