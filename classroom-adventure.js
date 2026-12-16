/* Nickname save slots and captured-Pokemon classroom raids. Plain script, no build step. */
const adventureBase = {
  init: initMultiplayerSystem, join: joinClassroomBattle, incoming: handleStudentIncomingData,
  hostIncoming: handleHostIncomingMessage, stats: updateStudentHeaderStats,
  stage: selectStudentStage, soloRender: renderStudentSoloGame, presence: sendStudentPresence,
  answer: sendStudentRaidAnswer, applyDamage: applyRaidDamage, returnSolo: returnToStudentSoloGame,
  roster: updateConnectedStudentsUI, modal: openMultiplayerModal,
  raidLoad: loadCurrentRaidBattle, raidSnapshot: raidSnapshot, soloLoad: loadCurrentBattle, map: showMapView
};
const PROFILE_PREFIX = 'pokemon_student_profile_v2:';
const PROFILE_INDEX = 'pokemon_student_names_v2';
const CLASS_ROSTER_KEY = 'pokemon_class_roster_v1';
const PVP_STUDY_PER_TICKET = 5;
const RAID_CAPTURE_CHANCE = 0.7;
const RAID_BALL_CONFIG = {
  regular: { name: '몬스터볼', chance: 0.65, bonusXP: 0, bonusDuplicate: 0, voice: '가라, 몬스터볼!' },
  great: { name: '슈퍼볼', chance: 0.85, bonusXP: 100, bonusDuplicate: 0, voice: '슈퍼볼 투척!' },
  ultra: { name: '하이퍼볼', chance: 0.98, bonusXP: 200, bonusDuplicate: 1, voice: '하이퍼볼 투척!' }
};
let activeStudentProfile = null;
let pendingRaidCapture = null;
function studentArtworkUrl(id){return getPokemonArtworkUrl(id,!!activeStudentProfile?.shinyCaught?.includes(id));}
let selectedStudentPokemon = 0;
let studentFighter = null;
let studentTrainingRaidId = '';
let studentClosedRaidId = '';
let soloCaptureTimer = null;
let soloCaptureBusy = false;
const SOLO_READ_LOCK_SHORT_MS = 2000;
const SOLO_READ_LOCK_LONG_MS = 3000;
const SOLO_WRONG_COOLDOWN_MS = 5000;
const SOLO_WRONG_STREAK_COOLDOWN_MS = 8000;
const SOLO_DAILY_REPEAT_CAP = 2;
let soloReadUnlockAt = 0;
let soloWrongUnlockAt = 0;
let soloWrongStreak = 0;
let soloLockTimer = null;
let soloLockedQuizRef = null;
let soloLastReadLockMs = SOLO_READ_LOCK_SHORT_MS;
let currentSoloQuiz = null;
let soloQuizChoice = -1;
let soloQuizQueue = {};
let lastSoloQuizId = {};
let lastStudentEncounter = '';
let currentRaidQuiz = null;
let raidQuizChoice = -1;
let pendingNextRaidProblem = null;
let studentGuideShownFor = '';
const unconfirmedRaidRequests = new Set();
let teacherSoloQuiz = null;
let teacherSoloChoice = -1;
let adventureBattleLog = [];
const raidFighters = new Map();
let raidProblemDeck = [];
const studentRaidProgress = new Map();
// Every lesson starts with common encounters, independent of its math difficulty.
for (const stage of STAGES_DATA) {
  for (const poke of [{id:19,name:'꼬렛',type:'노말',typeBg:'#a78bfa',cp:180},{id:16,name:'구구',type:'노말/비행',typeBg:'#a16207',cp:240}]) {
    if (!stage.pokemons.some(p=>p.id===poke.id)) stage.pokemons.push({...poke,question:'차시에 맞는 문제를 풀어 포획하세요.',formula:'',ansMain:''});
  }
  stage.pokemons.sort((a,b)=>a.cp-b.cp);
}
function encounterLevel(poke) {
  if ([1,4,7,25,37,39].includes(poke.id)) return 2;
  if (poke.id===133) return 3;
  return poke.cp<800?1:poke.cp<1500?2:poke.cp<2400?3:poke.cp<2900?4:5;
}
function captureCount(id) { return Math.max(studentCaughtList.includes(id)?1:0,safeXP(activeStudentProfile?.captureCounts?.[id])); }
function duplicateCount(id) { return safeXP(activeStudentProfile?.duplicates?.[id]); }
function recordPokemonCapture(id) {
  activeStudentProfile.captureCounts[id]=captureCount(id)+1;
  if(studentCaughtList.includes(id)) activeStudentProfile.duplicates[id]=duplicateCount(id)+1;
  else studentCaughtList.push(id);
}
function selectStudentEncounter(index) {
  if(soloCaptureBusy) return;
  const stage=STAGES_DATA.find(s=>s.stageId===studentCurrentStageId), poke=stage?.pokemons[index];
  if(!poke || encounterLevel(poke)>trainerLevel(myStudentXP))return;
  studentCurrentPokeIdx=index; currentSoloQuiz=null; renderStudentSoloGame(); saveStudentProfile();
}
const adventureCatalog = new Map(STAGES_DATA.flatMap(stage => stage.pokemons).map(poke => [poke.id, poke]));
for (const boss of RAID_BOSSES) adventureCatalog.set(boss.bossId, {id:boss.bossId,name:boss.name.split(' ')[0],type:boss.type,typeBg:boss.typeBg,cp:3000});
// 선생님 보상 전용 포켓몬: 지도·레이드에는 나오지 않고 '학생 관리 → 보상 보내기'로만 받는다.
const TEACHER_REWARD_POKEMON = [{id:151,name:'뮤',type:'에스퍼',typeBg:'#f472b6',cp:3000}];
for (const poke of TEACHER_REWARD_POKEMON) adventureCatalog.set(poke.id, {...poke});
const studentDexEntries = [...new Map(STAGES_DATA.flatMap(stage => stage.pokemons.map(poke => ({...poke,stageId:stage.stageId,stageTitle:stage.title})))
  .concat(RAID_BOSSES.map(boss => ({id:boss.bossId,name:boss.name.split(' ')[0],type:boss.type,stageId:'RAID',stageTitle:'전설 레이드'})))
  .concat(TEACHER_REWARD_POKEMON.map(poke => ({...poke,stageId:'TEACHER',stageTitle:'선생님 특별 보상'}))).map(p=>[p.id,p])).values()];
let studentDexFilter = 'all';
const savedClassRoster = new Map();
try {
  const saved = JSON.parse(localStorage.getItem(CLASS_ROSTER_KEY) || '[]');
  if (Array.isArray(saved)) for (const row of saved) if (row && typeof row.name === 'string') savedClassRoster.set(row.name, row);
} catch (error) { console.warn('Class roster could not be restored', error); }
// Legacy saves are imported only into the matching legacy nickname on first use.
myStudentXP = 0;
studentCaughtList = [];

function normalizeStudentName(name) { return String(name || '').normalize('NFKC').trim().replace(/\s+/g, ' ').slice(0, 30); }
function profileStorageKey(name) { return PROFILE_PREFIX + encodeURIComponent(normalizeStudentName(name)); }
function validCaught(ids) { return Array.isArray(ids) ? [...new Set(ids.filter(id => Number.isInteger(id) && adventureCatalog.has(id)))] : []; }
function safeXP(value) { return Number.isFinite(Number(value)) ? Math.max(0, Math.min(1000000, Math.floor(Number(value)))) : 0; }
// 포켓몬 강화 상한 (2026-12: 20 → 30)
const MAX_POKEMON_POWER = 30;
function trainerLevel(xp) { return Math.min(50, 1 + Math.floor(safeXP(xp) / 300)); }
function studyDayStamp() { return new Date(Date.now()+9*60*60*1000).toISOString().slice(0,10); }
function refreshDailyStudy(profile=activeStudentProfile) {
  if (!profile) return;
  if (profile.studyDay !== studyDayStamp()) {
    profile.studyDay=studyDayStamp(); profile.studyCorrectToday=0; profile.pvpTickets=0; profile.dailyQuestionCorrect={};
  }
  profile.studyCorrectToday=safeXP(profile.studyCorrectToday);
  profile.pvpTickets=Math.min(100,safeXP(profile.pvpTickets));
  if (!profile.dailyQuestionCorrect || typeof profile.dailyQuestionCorrect !== 'object') profile.dailyQuestionCorrect = {};
}
function soloRepeatRewardKey(quiz) {
  const courseId = (typeof classroomCourse !== 'undefined' && classroomCourse?.id) ? classroomCourse.id : 'default';
  const qid = String(quiz?.id || quiz?.stem || '').slice(0, 120);
  return courseId + ':' + qid;
}
function computeSoloReadLockMs(quiz) {
  if (!quiz) return 0;
  if (quiz.kind === 'guided') return SOLO_READ_LOCK_SHORT_MS;
  const len = String(quiz.stem || '').length + (Array.isArray(quiz.choices) ? quiz.choices.join('').length : 0);
  return len >= 85 ? SOLO_READ_LOCK_LONG_MS : SOLO_READ_LOCK_SHORT_MS;
}
function clearSoloLockState() {
  clearInterval(soloLockTimer);
  soloLockTimer = null;
  soloReadUnlockAt = 0;
  soloWrongUnlockAt = 0;
  soloLockedQuizRef = null;
}
function updateSoloSubmitLockUI() {
  const btn = document.getElementById('studentSoloSubmit');
  if (!btn || !currentSoloQuiz) return;
  const now = Date.now();
  const target = soloCaptureBusy ? soloWrongUnlockAt : soloReadUnlockAt;
  const remain = Math.max(0, target - now);
  if (remain > 0) {
    const sec = Math.ceil(remain / 1000);
    btn.disabled = true;
    btn.classList?.add('is-locked');
    btn.textContent = soloCaptureBusy ? ('📖 해설을 천천히 읽어 보세요 (' + sec + '초)') : ('📖 문제를 먼저 읽어 보세요 (' + sec + '초)');
  } else {
    if (soloLockTimer) { clearInterval(soloLockTimer); soloLockTimer = null; }
    btn.disabled = false;
    btn.classList?.remove('is-locked');
    btn.textContent = soloCaptureBusy ? '다음 생각 문제 →' : (currentSoloQuiz.kind === 'guided' ? '풀이 과정 확인하기' : '선택한 생각 확인하기');
  }
}
function startSoloLockTicker() {
  clearInterval(soloLockTimer);
  soloLockTimer = null;
  updateSoloSubmitLockUI();
  const target = soloCaptureBusy ? soloWrongUnlockAt : soloReadUnlockAt;
  if (target > Date.now()) soloLockTimer = setInterval(updateSoloSubmitLockUI, 200);
}
function awardDailyStudyCorrect() {
  if (!activeStudentProfile) return '';
  refreshDailyStudy();
  const before=activeStudentProfile.studyCorrectToday++;
  const earned=Math.floor(activeStudentProfile.studyCorrectToday/PVP_STUDY_PER_TICKET)-Math.floor(before/PVP_STUDY_PER_TICKET);
  if (earned) activeStudentProfile.pvpTickets=Math.min(100,activeStudentProfile.pvpTickets+earned);
  saveStudentProfile();
  if (typeof renderStudentPvpStatus === 'function') renderStudentPvpStatus();
  return earned ? ' 🎟️ 오늘의 공부로 대전권 1장을 얻었어요!' : '';
}
function savedProfileNames() {
  try { const names = JSON.parse(localStorage.getItem(PROFILE_INDEX) || '[]'); return Array.isArray(names) ? [...new Set(names.filter(n => typeof n === 'string').map(normalizeStudentName))] : []; }
  catch { return []; }
}
function saveStudentProfile() {
  if (!activeStudentProfile) return false;
  Object.assign(activeStudentProfile, {xp:myStudentXP,caught:validCaught(studentCaughtList),activePokemon:selectedStudentPokemon,
    stageId:studentCurrentStageId,pokeIdx:studentCurrentPokeIdx,updatedAt:Date.now(),
    rewardedRaids:[...rewardedRaids].slice(-100),receivedResults:[...receivedResults].slice(-500),
    unconfirmedRaidRequests:[...unconfirmedRaidRequests].slice(-10)});
  activeStudentProfile.stageProgress[studentCurrentStageId] = studentCurrentPokeIdx;
  const status = document.getElementById('studentSaveStatus');
  try {
    localStorage.setItem(profileStorageKey(activeStudentProfile.name), JSON.stringify(activeStudentProfile));
    const names = savedProfileNames();
    if (!names.includes(activeStudentProfile.name)) localStorage.setItem(PROFILE_INDEX, JSON.stringify([...names,activeStudentProfile.name]));
    localStorage.setItem('pokemon_student_name', activeStudentProfile.name);
    if (status) status.textContent = '✓ ' + activeStudentProfile.name + ' · 이 기기에 저장됨';
    return true;
  } catch (error) {
    if (status) status.textContent = '⚠ 저장하지 못했어요. 브라우저 저장 공간·설정을 확인하세요.';
    console.warn('Student profile save failed', error);
    return false;
  }
}
function loadStudentProfile(name) {
  name = normalizeStudentName(name);
  if (!name) return;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(profileStorageKey(name)) || 'null'); } catch (e) {}
  if (!saved || saved.version !== 2) {
    saved = {version:2,name,id:'stu_' + Math.random().toString(36).slice(2),xp:0,caught:[],activePokemon:0,stageId:1,pokeIdx:0,stageProgress:{},raidWins:0};
    try {
      if (normalizeStudentName(localStorage.getItem('pokemon_student_name')) === name) {
        saved.xp = safeXP(localStorage.getItem('pokemon_student_xp'));
        saved.caught = validCaught(JSON.parse(localStorage.getItem('pokemon_student_caught') || '[]'));
      }
    } catch (e) {}
  }
  saved.name = name;
  if (!/^stu_[a-z0-9_]+$/i.test(saved.id)) saved.id = 'stu_' + Math.random().toString(36).slice(2);
  saved.stageProgress = saved.stageProgress && typeof saved.stageProgress === 'object' ? saved.stageProgress : {};
  saved.raidWins = safeXP(saved.raidWins);
  saved.captureCounts = saved.captureCounts && typeof saved.captureCounts === 'object' ? saved.captureCounts : Object.fromEntries(validCaught(saved.caught).map(id=>[id,1]));
  saved.duplicates = saved.duplicates && typeof saved.duplicates === 'object' ? saved.duplicates : {};
  saved.training = saved.training && typeof saved.training === 'object' ? saved.training : {};
  saved.power = saved.power && typeof saved.power === 'object' ? saved.power : {};
  saved.captureSteps = saved.captureSteps && typeof saved.captureSteps === 'object' ? saved.captureSteps : {};
  saved.captureEvidence = saved.captureEvidence && typeof saved.captureEvidence === 'object' ? saved.captureEvidence : {};
  saved.captureHistory = saved.captureHistory && typeof saved.captureHistory === 'object' ? saved.captureHistory : {};
  saved.shinyCaught = Array.isArray(saved.shinyCaught) ? [...new Set(saved.shinyCaught.filter(id=>adventureCatalog.has(id)))] : [];
  saved.raidAnswered = saved.raidAnswered && typeof saved.raidAnswered === 'object' ? saved.raidAnswered : {};
  saved.raidQualified = Array.isArray(saved.raidQualified) ? saved.raidQualified.filter(id=>typeof id==='string').slice(-100) : [];
  saved.pvpSpentMatches = Array.isArray(saved.pvpSpentMatches) ? saved.pvpSpentMatches.filter(id=>typeof id==='string').slice(-100) : [];
  saved.pvpRewardedMatches = Array.isArray(saved.pvpRewardedMatches) ? saved.pvpRewardedMatches.filter(id=>typeof id==='string').slice(-100) : [];
  saved.pvpActiveMatch = typeof saved.pvpActiveMatch==='string' ? saved.pvpActiveMatch : '';
  saved.soloStreak = safeXP(saved.soloStreak);
  saved.raidBalls = {
    great: Math.min(99, safeXP(saved.raidBalls?.great)),
    ultra: Math.min(99, safeXP(saved.raidBalls?.ultra))
  };
  saved.raidCapturedRaids = Array.isArray(saved.raidCapturedRaids) ? saved.raidCapturedRaids.filter(id=>typeof id==='string').slice(-100) : [];
  saved.evolutions = Array.isArray(saved.evolutions) ? saved.evolutions.slice(-100) : [];
  refreshDailyStudy(saved);
  activeStudentProfile = saved;
  myStudentName = name;
  myStudentId = saved.id;
  myStudentXP = safeXP(saved.xp);
  studentCaughtList = validCaught(saved.caught);
  selectedStudentPokemon = studentCaughtList.includes(saved.activePokemon) ? saved.activePokemon : studentCaughtList[0] || 0;
  const stage = STAGES_DATA.find(stage => stage.stageId === saved.stageId) || STAGES_DATA[0];
  studentCurrentStageId = stage.stageId;
  studentCurrentPokeIdx = Math.max(0, Math.min(stage.pokemons.length - 1, Number.isInteger(saved.pokeIdx) ? saved.pokeIdx : 0));
  receivedResults.clear(); rewardedRaids.clear(); unconfirmedRaidRequests.clear();
  for (const id of Array.isArray(saved.receivedResults) ? saved.receivedResults : []) receivedResults.add(id);
  for (const id of Array.isArray(saved.rewardedRaids) ? saved.rewardedRaids : []) rewardedRaids.add(id);
  for (const id of Array.isArray(saved.unconfirmedRaidRequests) ? saved.unconfirmedRaidRequests : [])
    if (typeof id==='string' && id.length<=100 && !receivedResults.has(id)) unconfirmedRaidRequests.add(id);
  pendingAnswer = null; studentFighter = null; pendingNextRaidProblem = null; pendingRaidCapture = null;
  currentSoloQuiz = null; soloQuizChoice = -1; soloQuizQueue = {}; lastSoloQuizId = {}; lastStudentEncounter='';
  saveStudentProfile();
}
function loseRandomStudentPokemon() {
  if (!activeStudentProfile || !studentCaughtList.length) return '';
  const index=Math.floor(Math.random()*studentCaughtList.length);
  const id=studentCaughtList.splice(index,1)[0];
  const name=adventureCatalog.get(id)?.name || '포켓몬';
  delete activeStudentProfile.power[id];
  delete activeStudentProfile.training[id];
  delete activeStudentProfile.captureSteps[id];
  delete activeStudentProfile.captureEvidence[id];
  delete activeStudentProfile.captureHistory[id];
  if (selectedStudentPokemon===id) { selectedStudentPokemon=studentCaughtList[0]||0; studentFighter=null; }
  saveStudentProfile(); updateStudentHeaderStats(); sendStudentPresence();
  return ' ⚠ '+name+'이(가) 달아났어요!';
}
function resolveStudentRaidCapture(raidId,bossId,roll=Math.random(),shiny=false,ballType='regular') {
  if (!activeStudentProfile?.raidQualified?.includes(raidId)) return '정답 공격에 참여하지 않아 이번에는 포획 기회가 없어요.';
  if (!RAID_BOSSES.some(boss=>boss.bossId===bossId)) return '보스 정보를 확인할 수 없어 포획할 수 없었어요.';
  const ball = RAID_BALL_CONFIG[ballType] || RAID_BALL_CONFIG.regular;
  const name=adventureCatalog.get(bossId).name;
  if (studentCaughtList.includes(bossId)) {
    if (roll>=ball.chance) return name+'이(가) '+ball.name+'에서 빠져나왔어요.';
    if(shiny && !activeStudentProfile.shinyCaught.includes(bossId)) activeStudentProfile.shinyCaught.push(bossId);
    recordPokemonCapture(bossId);
    if (ball.bonusXP) myStudentXP += ball.bonusXP;
    if (ball.bonusDuplicate) activeStudentProfile.duplicates[bossId] = duplicateCount(bossId) + ball.bonusDuplicate;
    saveStudentProfile(); updateStudentHeaderStats(); sendStudentPresence();
    const bonusText = (ball.bonusXP ? ' · +' + ball.bonusXP + ' XP' : '') + (ball.bonusDuplicate ? ' · 중복 +' + ball.bonusDuplicate + '마리' : '');
    return ball.name+'로 '+name+' 추가 포획! 누적 '+captureCount(bossId)+'마리 · 강화용 중복 '+duplicateCount(bossId)+'마리'+bonusText;
  }
  // A student's first qualified victory against this boss earns the boss.
  recordPokemonCapture(bossId);
  if(shiny && !activeStudentProfile.shinyCaught.includes(bossId))activeStudentProfile.shinyCaught.push(bossId);
  if (!selectedStudentPokemon) selectedStudentPokemon=bossId;
  activeStudentProfile.captureHistory[bossId]=[...(activeStudentProfile.raidAnswered[raidId]||[])];
  if (ball.bonusXP) myStudentXP += ball.bonusXP;
  if (ball.bonusDuplicate) activeStudentProfile.duplicates[bossId] = duplicateCount(bossId) + ball.bonusDuplicate;
  saveStudentProfile(); updateStudentHeaderStats(); sendStudentPresence();
  const bonusText = (ball.bonusXP ? ' (+' + ball.bonusXP + ' XP' + (ball.bonusDuplicate ? ' · 중복 +' + ball.bonusDuplicate + '마리' : '') + ')' : '');
  return '🎉 '+(shiny?'✨ 이로치 ':'')+ball.name+'로 '+name+' 포획 성공! 이제 레이드 파트너로 출전할 수 있어요.'+bonusText;
}
function awardSoloStreakBall() {
  if (!activeStudentProfile) return '';
  if (!activeStudentProfile.raidBalls || typeof activeStudentProfile.raidBalls !== 'object') {
    activeStudentProfile.raidBalls = { great: 0, ultra: 0 };
  }
  const streak = activeStudentProfile.soloStreak = safeXP(activeStudentProfile.soloStreak) + 1;
  const messages = [];
  if (streak % 3 === 0) {
    activeStudentProfile.raidBalls.great = Math.min(99, safeXP(activeStudentProfile.raidBalls.great) + 1);
    messages.push('🔵 3연속 정답! 레이드 전용 슈퍼볼 +1');
  }
  if (streak % 5 === 0) {
    activeStudentProfile.raidBalls.ultra = Math.min(99, safeXP(activeStudentProfile.raidBalls.ultra) + 1);
    messages.push('🟡 5연속 정답! 레이드 전용 하이퍼볼 +1');
  }
  return messages.length ? (' ' + messages.join(' · ') + '!') : '';
}
function renderStudentRaidBalls() {
  const streak = safeXP(activeStudentProfile?.soloStreak);
  const great = safeXP(activeStudentProfile?.raidBalls?.great);
  const ultra = safeXP(activeStudentProfile?.raidBalls?.ultra);
  const soloBar = document.getElementById('studentSoloBallBar');
  if (soloBar) {
    soloBar.textContent = '🔥 연속 ' + streak + '정답 · 레이드 전용 볼: 🔵 슈퍼볼 ' + great + '개 · 🟡 하이퍼볼 ' + ultra + '개 (3연속 슈퍼볼 / 5연속 하이퍼볼)';
  }
  const raidBag = document.getElementById('studentRaidBallBag');
  if (raidBag) {
    raidBag.textContent = '🎒 레이드 전용 볼: 🔴 몬스터볼(기본) · 🔵 슈퍼볼 ' + great + '개 · 🟡 하이퍼볼 ' + ultra + '개 · 보스 토벌 시 사용';
  }
  const throwBox = document.getElementById('studentRaidBallThrowBox');
  if (throwBox) {
    throwBox.hidden = !pendingRaidCapture;
    const greatCountEl = document.getElementById('studentGreatBallCount');
    const ultraCountEl = document.getElementById('studentUltraBallCount');
    if (greatCountEl) greatCountEl.textContent = String(great);
    if (ultraCountEl) ultraCountEl.textContent = String(ultra);
    const btnGreat = document.getElementById('btnStudentThrowGreat');
    const btnUltra = document.getElementById('btnStudentThrowUltra');
    if (btnGreat) btnGreat.disabled = great < 1;
    if (btnUltra) btnUltra.disabled = ultra < 1;
  }
}
function throwStudentRaidBall(ballType = 'regular', roll = Math.random()) {
  if (!activeStudentProfile || !pendingRaidCapture) return '';
  const type = RAID_BALL_CONFIG[ballType] ? ballType : 'regular';
  if (!activeStudentProfile.raidBalls || typeof activeStudentProfile.raidBalls !== 'object') {
    activeStudentProfile.raidBalls = { great: 0, ultra: 0 };
  }
  if (type !== 'regular' && safeXP(activeStudentProfile.raidBalls[type]) < 1) return '';
  if (!Array.isArray(activeStudentProfile.raidCapturedRaids)) activeStudentProfile.raidCapturedRaids = [];
  if (activeStudentProfile.raidCapturedRaids.includes(pendingRaidCapture.raidId)) {
    pendingRaidCapture = null;
    renderStudentRaidBalls();
    return '';
  }
  if (type !== 'regular') {
    activeStudentProfile.raidBalls[type] = Math.max(0, safeXP(activeStudentProfile.raidBalls[type]) - 1);
  }
  activeStudentProfile.raidCapturedRaids.push(pendingRaidCapture.raidId);
  activeStudentProfile.raidCapturedRaids = activeStudentProfile.raidCapturedRaids.slice(-100);
  sound.playThrow();
  playStudentPokemonVoice(RAID_BALL_CONFIG[type].voice);
  const capture = pendingRaidCapture;
  pendingRaidCapture = null;
  const msg = resolveStudentRaidCapture(capture.raidId, capture.bossId, roll, capture.shiny, type);
  const caught = /포획 성공|추가 포획/.test(msg);
  showStudentRaidCaptureResult(capture, caught, msg);
  if (msg.includes('빠져나왔어요')) {
    sound.playBreakout();
    playStudentPokemonVoice('앗! 볼에서 빠져나왔다!');
  } else {
    sound.playCatchSuccess();
  }
  saveStudentProfile(); updateStudentHeaderStats(); renderStudentRaidBalls();
  return msg;
}
// 포획 결과를 한눈에: 보스 그림 + 큰 글씨(성공/놓침) + 자세한 설명, 화면 아래 알림도 함께 띄운다.
function showStudentRaidCaptureResult(capture, caught, msg) {
  const resultEl = document.getElementById('studentRaidCaptureResult');
  const name = adventureCatalog.get(capture.bossId)?.name || '전설의 포켓몬';
  if (resultEl) {
    resultEl.className = 'raid-capture-result ' + (caught ? 'is-caught' : 'is-missed');
    resultEl.innerHTML = '<img class="raid-capture-img" alt="" src="' + getPokemonArtworkUrl(capture.bossId, !!capture.shiny) + '">' +
      '<strong class="raid-capture-headline">' + (caught ? '🎉 ' + escapeClassroomText(name) + ' 포획 성공!' : '💨 앗, ' + escapeClassroomText(name) + '을(를) 놓쳤어요!') + '</strong>' +
      '<span>' + escapeClassroomText(msg) + (caught ? ' 📖 내 도감에서 확인할 수 있어요.' : ' 다음 레이드에서 다시 도전해요!') + '</span>';
  }
  if (typeof classToast === 'function') classToast((caught ? '🎉 ' + name + ' 포획 성공!' : '💨 ' + name + '을(를) 놓쳤어요.'));
}
function renderSavedStudentProfiles() {
  const names = savedProfileNames();
  document.getElementById('savedStudentNames').innerHTML = names.map(name => '<option value="' + escapeClassroomText(name) + '"></option>').join('');
  const container = document.getElementById('savedStudentProfiles');
  container.innerHTML = '';
  for (const name of names) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = '🎒 ' + name;
    button.addEventListener('click', () => { document.getElementById('studentJoinName').value = name; });
    container.appendChild(button);
  }
}
function switchStudentProfile() {
  if(studentPvpMatch||activeStudentProfile?.pvpActiveMatch){pvpNotice('대전이 끝난 뒤 닉네임을 바꿀 수 있어요.');return;}
  studentMemoStrokes=[];studentMemoCurrent=null;
  document.getElementById('studentMemoOverlay').hidden=true;
  closeStudentDex();
  closeStudentGuide();
  studentGuideShownFor='';
  saveStudentProfile();
  clearInterval(classroomPulseTimer); clearTimeout(studentRetryTimer); clearTimeout(soloCaptureTimer);
  clearSoloLockState(); soloWrongStreak = 0;
  if (mqttStudentClient) { mqttStudentClient.onConnectionLost = () => {}; if (mqttStudentClient.isConnected()) mqttStudentClient.disconnect(); }
  mqttStudentClient = null; studentReady = false; pendingAnswer = null; pendingNextRaidProblem = null; pendingRaidCapture = null; soloCaptureBusy = false;
  isStudentInRaid = false; studentTrainingRaidId = ''; studentClosedRaidId = ''; activeStudentProfile = null;
  document.getElementById('studentSoloBox').style.display = 'none';
  document.getElementById('studentRaidBox').style.display = 'none';
  document.getElementById('studentRaidVictoryModal').style.display = 'none';
  document.getElementById('studentJoinBox').style.display = 'flex';
  document.getElementById('studentJoinName').value = '';
  setStudentConnection('닉네임을 선택하거나 새로 입력하세요', false);
  renderSavedStudentProfiles();
}
initMultiplayerSystem = function () { adventureBase.init(); renderSavedStudentProfiles(); renderSavedClassRoster(); };
joinClassroomBattle = function () {
  const input = document.getElementById('studentJoinName');
  input.value = normalizeStudentName(input.value);
  if (!input.value) { alert('닉네임을 입력해주세요!'); return; }
  if (activeStudentProfile && activeStudentProfile.name !== input.value) saveStudentProfile();
  loadStudentProfile(input.value);
  voice.unlock();
  adventureBase.join();
};
initStudentSoloGame = function () { renderStudentStageTabs(); renderStudentSoloGame(); updateStudentHeaderStats(); };
selectStudentStage = function (stageId) {
  const stage = STAGES_DATA.find(stage => stage.stageId === stageId);
  if (!stage) return;
  if (soloCaptureBusy && Date.now() < soloWrongUnlockAt) { updateSoloSubmitLockUI(); return; }
  clearTimeout(soloCaptureTimer); soloCaptureBusy = false; clearSoloLockState();
  studentCurrentStageId = stageId;
  currentSoloQuiz = null; soloQuizChoice = -1;
  studentCurrentPokeIdx = Math.max(0, Math.min(stage.pokemons.length - 1, Number(activeStudentProfile?.stageProgress[stageId]) || 0));
  renderStudentStageTabs(); renderStudentSoloGame(); saveStudentProfile();
};

function nextSoloQuiz(stageId) {
  const guidedKey='guided-'+stageId, reasonKey='reason-'+stageId, turnKey='turn-'+stageId;
  const guided=(soloQuizQueue[turnKey]||0)%2===0;
  const key=guided?guidedKey:reasonKey, bank=guided?GUIDED_QUIZZES[stageId]:PROCESS_QUIZZES[stageId];
  if(!soloQuizQueue[key]?.length)soloQuizQueue[key]=shuffledQuizIndices(bank.length);
  const source=bank[soloQuizQueue[key].shift()];
  soloQuizQueue[turnKey]=(soloQuizQueue[turnKey]||0)+1;
  const methodKey='methods-'+stageId;
  if(guided && !soloQuizQueue[methodKey]?.length){
    const bag=source.methods.map((_,i)=>i);
    for(let i=bag.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[bag[i],bag[j]]=[bag[j],bag[i]];}
    soloQuizQueue[methodKey]=bag;
  }
  const quiz=guided?{...source,methodIndex:soloQuizQueue[methodKey].shift()}:shuffledQuiz(source);
  lastSoloQuizId[stageId]=quiz.id;
  return quiz;
}
function renderReasonOptions(target,quiz,choice,selectFunction,locked=false) {
  if(quiz.kind==='guided'){renderGuidedPractice(target,quiz,locked);return;}
  const el=document.getElementById(target);
  el.innerHTML=quiz.choices.map((label,index)=>'<button type="button" class="reason-option" aria-pressed="'+(choice===index)+'" onclick="'+selectFunction+'('+index+')" '+(locked?'disabled':'')+'><b>'+(index+1)+'.</b> '+escapeClassroomText(label)+'</button>').join('');
}
renderStudentSoloGame = function () {
  const stage=STAGES_DATA.find(s=>s.stageId===studentCurrentStageId);
  if(!stage)return;
  if(!stage.pokemons[studentCurrentPokeIdx] || encounterLevel(stage.pokemons[studentCurrentPokeIdx])>trainerLevel(myStudentXP)) studentCurrentPokeIdx=0;
  adventureBase.soloRender();
  document.getElementById('studentEncounterChoices').innerHTML=stage.pokemons.map((p,index)=>'<button type="button" class="adventure-button" onclick="selectStudentEncounter('+index+')" '+(encounterLevel(p)>trainerLevel(myStudentXP)?'disabled':'')+' aria-pressed="'+(index===studentCurrentPokeIdx)+'">'+escapeClassroomText(p.name)+' · Lv.'+encounterLevel(p)+' · 누적 '+captureCount(p.id)+'마리'+(encounterLevel(p)>trainerLevel(myStudentXP)?' 🔒':'')+'</button>').join('');
  const poke=stage.pokemons[studentCurrentPokeIdx];
  if(!currentSoloQuiz) currentSoloQuiz=nextSoloQuiz(stage.stageId);
  if(soloLockedQuizRef!==currentSoloQuiz){
    soloLockedQuizRef=currentSoloQuiz;
    soloWrongUnlockAt=0;
    const lockMs=computeSoloReadLockMs(currentSoloQuiz);
    soloLastReadLockMs=lockMs;
    currentSoloQuiz._readLockMs=lockMs;
    soloReadUnlockAt=Date.now()+lockMs;
  }
  soloQuizChoice=-1; soloCaptureBusy=false;
  document.getElementById('studentSoloFormula').textContent=currentSoloQuiz.kind==='guided'?currentSoloQuiz.formula:'어떤 생각이 맞을까요?';
  document.getElementById('studentSoloQuestion').textContent=currentSoloQuiz.stem;
  refreshDailyStudy();
  const todaySolved=safeXP(activeStudentProfile?.dailyQuestionCorrect?.[soloRepeatRewardKey(currentSoloQuiz)]);
  const isReviewMode=typeof learningReviewMode!=='undefined' && learningReviewMode;
  const repeatHint=!isReviewMode && todaySolved>=SOLO_DAILY_REPEAT_CAP ? (' · 🔁 오늘 이미 '+todaySolved+'번 맞힌 문제 (포획·볼 보상은 새 문제에서 올라가요)') : '';
  document.getElementById('studentTrainingProgress').textContent='🔴 '+poke.name+' 포획: '+(activeStudentProfile?.captureSteps[poke.id]||0)+'/2 연속 정답 · 누적 '+captureCount(poke.id)+'마리 · 트레이너 Lv.'+trainerLevel(myStudentXP)+repeatHint;
  document.getElementById('studentReturnRaid').hidden=!studentTrainingRaidId||!studentCaughtList.length;
  renderReasonOptions('studentSoloOptions',currentSoloQuiz,-1,'chooseStudentSoloOption');
  startSoloLockTicker();
  const encounter=stage.stageId+':'+poke.id;
  if((studentReady || (typeof freeStudyMode!=='undefined' && freeStudyMode)) && lastStudentEncounter!==encounter){lastStudentEncounter=encounter;playStudentPokemonVoice('야생의 '+poke.name+(poke.name==='꼬렛'?'이':'가')+' 나타났다!');}
  renderStudentRaidBalls();
};
function playStudentPokemonVoice(text) {
  // Play only recorded character voices, preserving the existing Typecast actor.
  Promise.resolve(voice.ready).then(()=>{if(voice.resolveFile?voice.resolveFile(text):voice.lines?.[text])voice.speak(text);});
}
function chooseStudentSoloOption(index) {
  if(soloCaptureBusy || !currentSoloQuiz || currentSoloQuiz.kind==='guided' || index<0 || index>=currentSoloQuiz.choices.length)return;
  soloQuizChoice=index;
  renderReasonOptions('studentSoloOptions',currentSoloQuiz,index,'chooseStudentSoloOption');
}

function pokemonBattleStats(id, xp, power = 0) {
  const pokemon = adventureCatalog.get(id);
  if (!pokemon) return null;
  const type = pokemon.type.split('/')[0], level = trainerLevel(xp);
  const moves = {전기:'10만볼트',불꽃:'화염방사',물:'물대포',풀:'덩굴채찍',얼음:'냉동빔',드래곤:'용의파동',에스퍼:'사이코키네시스',고스트:'섀도볼',격투:'파동탄',벌레:'시저크로스',비행:'에어슬래시',땅:'대지의힘',바위:'스톤에지',독:'독침',강철:'아이언헤드',악:'악의파동',페어리:'문포스',노말:'몸통박치기'};
  power = Math.max(0,Math.min(MAX_POKEMON_POWER,Math.floor(Number(power)||0)));
  const cp=Math.round((pokemon.cp || 500) * (0.55 + level * 0.03) * (1 + power * 0.05));
  return {pokemonId:id,name:pokemon.name,type,move:moves[type] || '몸통박치기',level,power,cp,
    damage:Math.round(14 + cp / 75 + level * .7 + power * 3),maxHp:Math.round(70 + cp / 15 + level * 2 + power * 7)};
}
function effectiveness(type, bossId) {
  if (bossId === 150 && ['고스트','악','벌레'].includes(type)) return 1.5;
  if (bossId === 384 && ['얼음','드래곤','페어리','바위'].includes(type)) return 1.5;
  if (bossId === 249 && ['전기','얼음','바위','고스트','악'].includes(type)) return 1.5;
  if (bossId === 250 && ['바위','물','전기'].includes(type)) return 1.5;
  if (bossId === 483 && ['격투','땅'].includes(type)) return 1.5;
  if (bossId === 484 && ['드래곤','페어리'].includes(type)) return 1.5;
  if (bossId === 487 && ['고스트','드래곤','악','얼음','페어리'].includes(type)) return 1.5;
  if (bossId === 383 && ['물','풀','얼음'].includes(type)) return 1.5;
  if (bossId === 382 && ['풀','전기'].includes(type)) return 1.5;
  if (bossId === 493 && type === '격투') return 1.5;
  return 1;
}
function renderStudentCollection() {
  const cards = studentCaughtList.map(id => {
    const power = Math.max(0,Math.floor(Number(activeStudentProfile?.power[id])||0));
    const energy = duplicateCount(id);
    const poke = pokemonBattleStats(id,myStudentXP,power), selected = id === selectedStudentPokemon;
    return '<div class="partner-choice" aria-pressed="' + selected + '"><button type="button" class="partner-select" onclick="selectStudentPartner(' + id + ')">' +
      '<img src="' + studentArtworkUrl(id) + '" alt="' + escapeClassroomText(poke.name) + '" loading="lazy"><strong>' + (activeStudentProfile?.shinyCaught?.includes(id)?'✨ ':'')+escapeClassroomText(poke.name) +
      '</strong><small>CP ' + poke.cp + ' · 공격 ' + poke.damage + ' · HP ' + poke.maxHp + ' · 강화 +' + power + ' · 누적 '+captureCount(id)+'마리 · ' + escapeClassroomText(poke.type) + '</small><span class="selected-label">' + (selected ? '✓ 출전 파트너' : '출전 선택') + '</span></button>' +
      '<button type="button" class="strengthen-button" onclick="strengthenStudentPokemon(' + id + ')" ' + (energy < 2 || power >= MAX_POKEMON_POWER ? 'disabled' : '') + '>⚡ 중복 ' + energy + '마리 / 2마리로 강화</button>' +
      (typeof studentEvolutionControlsHtml === 'function' ? studentEvolutionControlsHtml(id) : '') + '</div>';
  }).join('');
  for (const id of ['studentCollection','studentRaidTeam']) {
    const el = document.getElementById(id);
    const scrollTop=el.scrollTop;
    const choices=id==='studentRaidTeam' ? studentCaughtList.map(pokemonId=>{
      const poke=pokemonBattleStats(pokemonId,myStudentXP,activeStudentProfile?.power[pokemonId]);
      const selected=pokemonId===selectedStudentPokemon;
      return '<button type="button" class="partner-choice raid-partner-select" aria-pressed="'+selected+'" onclick="selectStudentPartner('+pokemonId+')">'+
        '<img src="'+studentArtworkUrl(pokemonId)+'" alt="" loading="lazy"><strong>'+(activeStudentProfile?.shinyCaught?.includes(pokemonId)?'✨ ':'')+escapeClassroomText(poke.name)+'</strong>'+
        '<small>CP '+poke.cp+' · '+escapeClassroomText(poke.type)+'</small><span class="selected-label">'+(selected?'✓ 출전 중':'터치하여 출전')+'</span></button>';
    }).join('') : cards;
    el.innerHTML = choices || '<p class="adventure-note">아직 잡은 포켓몬이 없어요. 차시 문제를 풀어 첫 파트너를 만나세요!</p>';
    el.scrollTop=scrollTop;
  }
  renderStudentPartner();
}
function renderStudentPartner() {
  const stats = studentFighter?.pokemonId === selectedStudentPokemon ? studentFighter : pokemonBattleStats(selectedStudentPokemon,myStudentXP,activeStudentProfile?.power[selectedStudentPokemon]);
  const img = document.getElementById('studentPartnerImg');
  img.hidden = !stats;
  if (stats) { img.src = studentArtworkUrl(stats.pokemonId); img.alt = stats.name; }
  document.getElementById('studentPartnerName').textContent = stats ? (activeStudentProfile?.shinyCaught?.includes(stats.pokemonId)?'✨ 이로치 ':'')+stats.name : '포켓몬이 없어도 풀이로 팀 응원!';
  document.getElementById('studentPartnerLevel').textContent = stats ? 'Lv.' + stats.level + ' · CP ' + stats.cp + ' · 강화 +' + (stats.power||0) : '';
  const fighter = studentFighter?.pokemonId === selectedStudentPokemon ? studentFighter : null;
  const hp = fighter ? fighter.hp : stats?.maxHp || 0, maxHp = fighter?.maxHp || stats?.maxHp || 1;
  document.getElementById('studentPartnerHpBar').style.width = hp / maxHp * 100 + '%';
  document.getElementById('studentPartnerHpText').textContent = stats ? 'HP ' + hp + ' / ' + maxHp : '';
  document.getElementById('studentPartnerMove').textContent = stats ? stats.move + ' · 기본 위력 ' + stats.damage + ' · 유리한 상성 ×1.5' : '정답을 고르면 팀 응원으로 10 대미지를 보낼 수 있어요.';
  document.getElementById('studentPartnerRecover').hidden = !stats || !fighter || hp > 0;
  document.getElementById('studentGoCapture').hidden = !!stats;
  const attack = document.getElementById('studentRaidAttackButton');
  const canAdvance = !!(studentSolved && pendingNextRaidProblem);
  attack.disabled = !canAdvance && (!!stats && hp <= 0 || studentSolved || !!pendingAnswer || !studentReady || raidQuizChoice<0);
  attack.textContent = canAdvance ? '➡ 다음 문제 풀기' : !studentReady ? '🟡 선생님 연결 확인 중…' : studentSolved ? '✓ 풀이 완료 · 다음 문제 대기' : pendingAnswer ? '풀이 확인 중…' : raidQuizChoice<0 ? '✏️ 답을 고르거나 입력하세요' : stats ? '⚡ ' + stats.move + ' 사용!' : '🤝 풀이 제출 · 팀 응원!';
}
const baseSetStudentConnection=setStudentConnection;
setStudentConnection=function (text,ready) {
  baseSetStudentConnection(text,ready);
  if (isStudentInRaid && activeStudentProfile) renderStudentPartner();
};
function selectStudentPartner(id) {
  if (!studentCaughtList.includes(id) || pendingAnswer) return;
  selectedStudentPokemon = id;
  studentFighter = null;
  saveStudentProfile(); renderStudentCollection(); sendStudentPresence();
}
function strengthenStudentPokemon(id) {
  if (!activeStudentProfile || !studentCaughtList.includes(id)) return;
  const energy = duplicateCount(id);
  const power = Math.max(0,Math.floor(Number(activeStudentProfile.power[id])||0));
  if (energy < 2 || power >= MAX_POKEMON_POWER) return;
  activeStudentProfile.duplicates[id] = energy - 2;
  activeStudentProfile.power[id] = power + 1;
  if (studentFighter?.pokemonId === id) studentFighter = null;
  saveStudentProfile(); renderStudentCollection(); sendStudentPresence();
}
function goCaptureForRaid() {
  studentTrainingRaidId = studentRaidSessionId;
  adventureBase.returnSolo();
  renderStudentSoloGame();
}
function returnToPendingRaid(){
  if(!studentTrainingRaidId||!studentCaughtList.length)return;
  if(!studentReady||!mqttStudentClient?.isConnected()){alert('선생님 연결을 확인한 뒤 다시 눌러주세요.');return;}
  studentTrainingRaidId='';
  document.getElementById('studentReturnRaid').hidden=true;
  sendStudentPresence();
}
function recoverStudentPartner() {
  if (!studentReady || !studentFighter || studentFighter.hp > 0) return;
  sendClassroomMessage(mqttStudentClient,'to_host',{type:'RECOVER',studentId:myStudentId,raidId:studentRaidSessionId,pokemonId:selectedStudentPokemon});
}
updateStudentHeaderStats = function () {
  adventureBase.stats(); renderStudentCollection();
  const level='⭐ Lv.'+trainerLevel(myStudentXP)+'/50 · '+myStudentXP+' XP';
  document.getElementById('studentMyXP').textContent=level;
  document.getElementById('studentRaidMyXP').textContent=level;
  document.getElementById('studentMyCaught').textContent = '🔴 도감 ' + studentCaughtList.length + '/' + studentDexEntries.length;
  renderStudentDex();
  renderStudentRaidBalls();
};
function openStudentDex() {
  const modal=document.getElementById('studentDexModal');
  modal.hidden=false;
  renderStudentDex();
  modal.querySelector('.student-dex-heading button').focus();
}
function closeStudentDex() {
  const modal=document.getElementById('studentDexModal');
  if (!modal || modal.hidden) return;
  modal.hidden=true;
  document.querySelector('.student-dex-open')?.focus();
}
function setStudentDexFilter(filter) {
  studentDexFilter=filter==='caught'?'caught':'all';
  renderStudentDex();
}
function renderStudentDex() {
  const count=studentCaughtList.filter(id=>studentDexEntries.some(p=>p.id===id)).length;
  document.getElementById('studentDexHeaderCount').textContent=count+'/'+studentDexEntries.length;
  if(document.getElementById('studentDexModal').hidden)return;
  document.getElementById('studentDexProgress').textContent=count+' / '+studentDexEntries.length+'마리 발견 · '+(activeStudentProfile?.name||'닉네임을 입력하면 기록을 볼 수 있어요');
  document.getElementById('studentDexAllButton').setAttribute('aria-pressed',String(studentDexFilter==='all'));
  document.getElementById('studentDexCaughtButton').setAttribute('aria-pressed',String(studentDexFilter==='caught'));
  const entries=studentDexEntries.filter(p=>studentDexFilter==='all'||studentCaughtList.includes(p.id));
  document.getElementById('studentDexGrid').innerHTML=entries.map(p=>{
    const caught=studentCaughtList.includes(p.id);
    return '<button type="button" class="student-dex-card'+(caught?' caught':' locked')+'" onclick="showStudentDexDetail('+p.id+')" aria-label="No. '+String(p.id).padStart(3,'0')+' '+(caught?escapeClassroomText(p.name):'미발견 포켓몬')+'">'+
      '<span class="dex-number">No. '+String(p.id).padStart(3,'0')+'</span><img src="'+studentArtworkUrl(p.id)+'" alt="" loading="lazy"><strong>'+(caught?(activeStudentProfile?.shinyCaught?.includes(p.id)?'✨ ':'')+escapeClassroomText(p.name):'???')+'</strong><small>'+(p.stageId==='TEACHER'?'🎁 선생님 특별 보상 · ':'')+(caught?'✓ 포획':'미발견')+(caught&&typeof studentEvolutionReady==='function'&&studentEvolutionReady(p.id)?' · ✨ 진화 가능':'')+'</small></button>';
  }).join('')||'<p class="student-dex-empty">아직 잡은 포켓몬이 없어요. 퀴즈를 풀어 첫 포켓몬을 만나 보세요!</p>';
}
function showStudentDexDetail(id) {
  const p=studentDexEntries.find(p=>p.id===id);
  if(!p)return;
  const caught=studentCaughtList.includes(id), detail=document.getElementById('studentDexDetail');
  if(!caught){ detail.innerHTML='<strong>No. '+String(id).padStart(3,'0')+' · 미발견</strong><span>'+(p.stageId==='RAID'?'전설 레이드에 참여하면 만날 수 있어요.':p.stageId==='TEACHER'?'🎁 선생님 특별 보상으로만 받을 수 있는 포켓몬이에요.':p.stageId+'차시 '+escapeClassroomText(p.stageTitle)+'에서 만날 수 있어요. 퀴즈를 풀어 포획해 보세요.')+'</span>'; return; }
  const power=Math.max(0,Math.floor(Number(activeStudentProfile?.power[id])||0));
  const energy=duplicateCount(id);
  const stats=pokemonBattleStats(id,myStudentXP,power);
  const history=Array.isArray(activeStudentProfile?.captureHistory[id])?activeStudentProfile.captureHistory[id]:[];
  const questions=history.length ? history.map((item,index)=>'<li><strong>문제 '+(index+1)+':</strong> '+escapeClassroomText(item.stem)+(item.answer?'<br><b>맞힌 답:</b> '+escapeClassroomText(item.answer):'')+'<br><small>'+escapeClassroomText(item.explanation||'')+'</small></li>').join('') : '<li>기록 기능을 추가하기 전에 포획한 포켓몬이라 당시 맞힌 문제는 저장되어 있지 않아요.</li>';
  detail.innerHTML='<img src="'+studentArtworkUrl(id)+'" alt="'+escapeClassroomText(p.name)+'"><div><strong>No. '+String(id).padStart(3,'0')+' · '+(activeStudentProfile?.shinyCaught?.includes(id)?'✨ 이로치 ':'')+escapeClassroomText(p.name)+'</strong><span>'+escapeClassroomText(p.type)+' · '+(p.stageId==='RAID'?'전설 레이드':p.stageId==='TEACHER'?'🎁 선생님 특별 보상':p.stageId+'차시')+' · Lv.'+stats.level+' · CP '+stats.cp+'</span><span>강화 +'+power+' · 누적 '+captureCount(id)+'마리 · 강화용 중복 '+energy+'마리 / 2 · '+(selectedStudentPokemon===id?'현재 출전 파트너':'보유 중')+'</span><button type="button" class="adventure-button" onclick="selectStudentPartner('+id+');showStudentDexDetail('+id+')">'+(selectedStudentPokemon===id?'✓ 출전 중':'레이드 파트너로 선택')+'</button>'+(typeof studentEvolutionControlsHtml==='function'?studentEvolutionControlsHtml(id,'dex'):'')+'<section class="student-dex-questions"><b>📘 포획할 때 맞힌 문제</b><ol>'+questions+'</ol></section></div>';
}
function openStudentGuide() {
  const modal = document.getElementById('studentGuideModal');
  if (!modal) return;
  modal.hidden = false;
  modal.querySelector?.('.student-guide-confirm')?.focus?.();
}
function closeStudentGuide() {
  const modal = document.getElementById('studentGuideModal');
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  document.querySelector?.('.student-guide-button')?.focus?.();
}
function maybeShowStudentGuide() {
  if (!activeStudentProfile || isStudentInRaid) return;
  if (document.getElementById('studentSoloBox')?.style.display === 'none') return;
  if (studentGuideShownFor === activeStudentProfile.name) return;
  studentGuideShownFor = activeStudentProfile.name;
  openStudentGuide();
}
window.addEventListener('keydown',event=>{if(event.key==='Escape'){if(document.getElementById('studentEvolutionDialog')?.open||event.target?.closest?.('#studentEvolutionDialog'))return;if(document.getElementById('studentGuideModal')?.hidden===false)closeStudentGuide();else if(document.getElementById('studentDexModal')?.hidden===false)closeStudentDex();}});
sendStudentPresence = function () {
  refreshDailyStudy();
  sendClassroomMessage(mqttStudentClient,'to_host',{type:'JOIN',studentId:myStudentId,name:myStudentName,
    caught:studentCaughtList,selectedPokemon:selectedStudentPokemon,xp:myStudentXP,power:activeStudentProfile?.power[selectedStudentPokemon]||0,
    shinySelected:!!activeStudentProfile?.shinyCaught?.includes(selectedStudentPokemon),
    pendingRequestIds:[...unconfirmedRaidRequests].slice(-10),
    studyDay:activeStudentProfile?.studyDay,studyCorrectToday:activeStudentProfile?.studyCorrectToday||0,pvpTickets:activeStudentProfile?.pvpTickets||0});
};
function renderSavedClassRoster() {
  const target = document.getElementById('savedClassRoster');
  target.innerHTML = [...savedClassRoster.values()].sort((a,b) => b.lastSeen - a.lastSeen).map(row =>
    '<span class="roster-entry">' + escapeClassroomText(row.name) + ' · 도감 ' + (Number(row.caughtCount) || 0) + '마리 · ' + safeXP(row.xp) + ' XP</span>').join('') || '아직 저장된 닉네임이 없습니다.';
}
function rememberClassStudent(student) {
  const old = savedClassRoster.get(student.name);
  if (old && old.xp === student.xp && old.caughtCount === student.caught.length && Date.now()-old.lastSeen < 60000) return;
  savedClassRoster.set(student.name,{name:student.name,xp:student.xp,caughtCount:student.caught.length,lastSeen:Date.now()});
  try { localStorage.setItem(CLASS_ROSTER_KEY,JSON.stringify([...savedClassRoster.values()])); } catch (e) { console.warn('Roster save failed',e); }
  renderSavedClassRoster();
}
function hostFighter(studentId) {
  const student = connectedStudents.get(studentId);
  if (!student || !student.caught?.includes(student.selectedPokemon)) return null;
  const key = studentId + ':' + student.selectedPokemon;
  const stats = pokemonBattleStats(student.selectedPokemon,student.xp,student.power);
  if (!stats) return null;
  const previous=raidFighters.get(key);
  if(!previous)raidFighters.set(key,{...stats,hp:stats.maxHp});
  else if(previous.power!==stats.power||previous.level!==stats.level){
    raidFighters.set(key,{...stats,hp:previous.hp===0?0:Math.min(stats.maxHp,previous.hp+stats.maxHp-previous.maxHp)});
  }
  return raidFighters.get(key);
}
function normalizeRaidQuiz(quiz) {
  return {id:quiz.id,question:quiz.stem,formula:'풀이 과정을 고르세요',choices:quiz.choices,correct:quiz.correct,explanation:quiz.explanation};
}
function getRaidProblem(index) {
  const safeIndex = Math.max(0, Math.floor(Number(index) || 0));
  while (raidProblemDeck.length <= safeIndex) {
    const batch = variedBattleQuizzes().map(normalizeRaidQuiz);
    if (!batch.length) break;
    raidProblemDeck.push(...batch);
  }
  return raidProblemDeck[safeIndex];
}
function getStudentRaidIndex(studentId) {
  return studentRaidProgress.get(studentId) || 0;
}
function studentRaidProblemId(index) {
  return raidSessionId + ':' + index;
}
function buildRaidProblemPayload(index) {
  const boss = RAID_BOSSES[gameState.currentRaidBossIndex];
  const problem = getRaidProblem(index);
  return {
    problemId: studentRaidProblemId(index),
    phase: index,
    phaseCount: boss.phases.length,
    questionId: problem.id,
    formula: problem.formula,
    question: problem.question,
    choices: [...problem.choices]
  };
}
function formatStudentRaidPhaseLabel(phase, phaseCount) {
  const num = (Number(phase) || 0) + 1;
  const total = Number(phaseCount) || 3;
  return num <= total ? ('문제 ' + num + ' / ' + total) : ('추가 공격 문제 ' + num);
}
function sendAdventureAck(studentId) {
  const requestIds=connectedStudents.get(studentId)?.pendingRequestIds||[];
  const problemId=gameState.isRaidMode ? studentRaidProblemId(getStudentRaidIndex(studentId)) : currentProblemId();
  sendClassroomMessage(mqttHostClient,'to_student/' + studentId,{type:'JOIN_ACK',state:raidSnapshot(studentId),
    solved:acceptedAnswers.has(studentId + ':' + problemId),fighter:gameState.isRaidMode ? hostFighter(studentId) : null,
    answerResults:requestIds.map(id=>answerResults.get(studentId + ':' + id)).filter(Boolean)});
}
handleHostIncomingMessage = function (data) {
  if (!data || typeof data.studentId !== 'string' || !/^stu_[a-z0-9_]+$/i.test(data.studentId)) return;
  if (data.type === 'JOIN') {
    const previous = connectedStudents.get(data.studentId), caught = validCaught(data.caught);
    const student = {name:normalizeStudentName(data.name)||'학생',score:previous?.score||0,lastSeen:Date.now(),caught,
      selectedPokemon:caught.includes(data.selectedPokemon) ? data.selectedPokemon : caught[0] || 0,xp:safeXP(data.xp),power:Math.max(0,Math.min(MAX_POKEMON_POWER,Math.floor(Number(data.power)||0))),
      pendingRequestIds:Array.isArray(data.pendingRequestIds) ? data.pendingRequestIds.filter(id=>typeof id==='string' && id.length<=100).slice(-10) : [],
      courseRevision:typeof data.courseRevision==='string'?data.courseRevision:'',
      shinySelected:!!data.shinySelected && caught.includes(data.selectedPokemon) && adventureCatalog.has(data.selectedPokemon)};
    connectedStudents.set(data.studentId,student); updateConnectedStudentsUI(); rememberClassStudent(student);
    if (!previous) showAttackToast('👋 <b>' + escapeClassroomText(student.name) + '</b> · ' + (adventureCatalog.get(student.selectedPokemon)?.name || '첫 포켓몬 준비 중'),'#38bdf8');
    sendAdventureAck(data.studentId);
  } else if (data.type === 'RECOVER' && data.raidId === raidSessionId && !raidFinished) {
    const fighter = hostFighter(data.studentId);
    if (fighter && fighter.pokemonId === data.pokemonId && fighter.hp === 0) fighter.hp = fighter.maxHp;
    sendAdventureAck(data.studentId);
  } else adventureBase.hostIncoming(data);
};
updateConnectedStudentsUI = function () {
  adventureBase.roster();
  const el = document.getElementById('connectedStudentChips');
  if (connectedStudents.size) el.innerHTML = [...connectedStudents.values()].map(s => '<div class="student-chip">🟢 ' + escapeClassroomText(s.name) + ' · ' + escapeClassroomText(adventureCatalog.get(s.selectedPokemon)?.name || '포획 준비') + '</div>').join('');
};
openMultiplayerModal = function () { adventureBase.modal(); renderSavedClassRoster(); };

startRaidBattle = function () {
  sound.init(); sound.startBGM();
  gameState.isRaidMode = true;
  let bossChoice=String(document.getElementById('raidBossChoice')?.value||'random');
  // 기본값은 랜덤: 교사가 고르지 않으면 보스를 무작위로 정한다.
  // 최종 보스(아르세우스)는 랜덤에서 빠진다.
  if(bossChoice==='random') bossChoice=String(randomRaidBossIndex());
  const bossIndex=Number.parseInt(bossChoice,10);
  gameState.currentRaidBossIndex=Number.isInteger(bossIndex)&&bossIndex>=0&&bossIndex<RAID_BOSSES.length?bossIndex:0;
  raidShiny=bossChoice.endsWith('s');
  gameState.currentRaidPhase = 0;
  beginRaidSession(); loadCurrentRaidBattle(); showBattleView(); renderStagePreviews(); broadcastRaidStart();
  for (const id of connectedStudents.keys()) sendAdventureAck(id);
};
beginRaidSession = function () {
  raidSessionId = globalThis.crypto?.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
  const participants = [...connectedStudents.values()].filter(s => s.caught?.length).length;
  const boss = RAID_BOSSES[gameState.currentRaidBossIndex];
  boss.phases = variedBattleQuizzes().map(normalizeRaidQuiz);
  raidProblemDeck = [...boss.phases];
  boss.maxHp = Math.max(1000,participants * 250) * boss.phases.length;
  raidHp = boss.maxHp; raidFinished = false;
  acceptedAnswers.clear(); answerResults.clear(); raidFighters.clear(); studentRaidProgress.clear();
};
raidSnapshot = function (studentId = '') {
  const state=adventureBase.raidSnapshot();
  if(state.type==='RAID_START'){
    const index=studentId ? getStudentRaidIndex(studentId) : 0;
    Object.assign(state, buildRaidProblemPayload(index));
  }
  return state;
};
loadCurrentRaidBattle = function () {
  adventureBase.raidLoad();
  const phase=RAID_BOSSES[gameState.currentRaidBossIndex].phases[gameState.currentRaidPhase];
  document.getElementById('battleStageName').textContent='전설의 레이드 배틀 · 개별 풀이 진행 중';
  document.getElementById('quizDifficultyTag').textContent='🧠 개별 도전 보스 레이드 · 각자 풀고 합동 공격';
  document.getElementById('quizQuestionText').textContent=phase.question;
  document.getElementById('quizFormulaBox').innerHTML=phase.choices.map((choice,index)=>'<div class="teacher-reason-choice">'+(index+1)+'. '+escapeClassroomText(choice)+'</div>').join('');
  document.getElementById('answerInputsContainer').style.display='none';
  document.querySelector('.touch-keypad').style.display='none';
};
loadCurrentBattle = function () {
  document.getElementById('answerInputsContainer').style.display='';
  document.querySelector('.touch-keypad').style.display='';
  adventureBase.soloLoad();
  const stage=STAGES_DATA.find(s=>s.stageId===gameState.currentStageIndex);
  teacherSoloQuiz=nextSoloQuiz(stage.stageId); teacherSoloChoice=-1;
  document.getElementById('quizDifficultyTag').textContent='🧠 '+stage.concept+(teacherSoloQuiz.kind==='guided'?' · 풀이 실습':' · 생각 퀴즈');
  document.getElementById('quizQuestionText').textContent=teacherSoloQuiz.stem;
  renderTeacherSoloChoices();
  document.getElementById('answerInputsContainer').style.display='none';
  document.querySelector('.touch-keypad').style.display='none';
};
function renderTeacherSoloChoices() {
  if(teacherSoloQuiz.kind==='guided'){renderGuidedPractice('quizFormulaBox',teacherSoloQuiz);document.getElementById('quizFormulaBox').innerHTML+='<button class="teacher-check-choice" onclick="checkTeacherSoloOption()">풀이 과정 확인하기</button>';return;}
  document.getElementById('quizFormulaBox').innerHTML=teacherSoloQuiz.choices.map((choice,index)=>
    '<button type="button" class="teacher-reason-choice" aria-pressed="'+(teacherSoloChoice===index)+'" onclick="chooseTeacherSoloOption('+index+')">'+(index+1)+'. '+escapeClassroomText(choice)+'</button>').join('')+
    '<button type="button" class="teacher-check-choice" onclick="checkTeacherSoloOption()">선택한 생각 확인하기</button>';
}
function chooseTeacherSoloOption(index) { teacherSoloChoice=index; renderTeacherSoloChoices(); }
function checkTeacherSoloOption() {
  const guidedResult=teacherSoloQuiz.kind==='guided'?assessGuidedPractice('quizFormulaBox',teacherSoloQuiz):undefined;
  if(guidedResult===null)return;
  if(teacherSoloQuiz.kind!=='guided' && teacherSoloChoice<0){showNoticeBanner('💡','풀이 방법을 하나 골라주세요.');return;}
  if(guidedResult===false || (teacherSoloQuiz.kind!=='guided' && teacherSoloChoice!==teacherSoloQuiz.correct)){sound.playError();showNoticeBanner('💡',escapeClassroomText(teacherSoloQuiz.explanation),5500);teacherSoloQuiz=nextSoloQuiz(gameState.currentStageIndex);teacherSoloChoice=-1;document.getElementById('quizQuestionText').textContent=teacherSoloQuiz.stem;renderTeacherSoloChoices();return;}
  const stage=STAGES_DATA.find(s=>s.stageId===gameState.currentStageIndex);
  const poke=stage.pokemons[gameState.currentPokeIndex];
  handleCaptureSuccess(poke.id,poke.name,teacherSoloQuiz.explanation);
  document.getElementById('catchSuccessDesc').innerHTML='풀이 원리를 설명했습니다! 도감 등록 완료!';
}
showMapView = function () {
  document.getElementById('answerInputsContainer').style.display='';
  document.querySelector('.touch-keypad').style.display='';
  adventureBase.map();
};
handleStudentAnswerSubmit = function (data) {
  if (typeof data.requestId !== 'string' || data.requestId.length > 100) return;
  const cacheKey = data.studentId + ':' + data.requestId;
  if (answerResults.has(cacheKey)) { sendClassroomMessage(mqttHostClient,'to_student/' + data.studentId,answerResults.get(cacheKey)); return; }
  const studentIndex = getStudentRaidIndex(data.studentId);
  const expectedProblemId = studentRaidProblemId(studentIndex);
  const key = data.studentId + ':' + expectedProblemId;
  const active = gameState.isRaidMode && !raidFinished && data.problemId === expectedProblemId;
  const duplicate = acceptedAnswers.has(key);
  const student = connectedStudents.get(data.studentId), fighter = hostFighter(data.studentId);
  const support = student && !student.caught?.length && data.pokemonId === 0;
  const eligible = support || fighter && fighter.pokemonId === data.pokemonId && fighter.hp > 0;
  const boss = RAID_BOSSES[gameState.currentRaidBossIndex];
  const phase = getRaidProblem(studentIndex);
  const value = String(data.answer ?? '').trim();
  const correct = !!(active && !duplicate && eligible && value === String(phase.correct));
  const multiplier = fighter ? effectiveness(fighter.type,boss.bossId) : 1;
  const damage = correct ? support ? 10 : Math.round(fighter.damage * multiplier) : 0;
  const counter = active && !duplicate && eligible && !support && !correct ? Math.min(12,fighter.hp) : 0;
  if (counter) fighter.hp -= counter;
  let nextProblem = null;
  if (correct) {
    acceptedAnswers.add(key);
    const nextIndex = studentIndex + 1;
    studentRaidProgress.set(data.studentId, nextIndex);
    nextProblem = buildRaidProblemPayload(nextIndex);
  }
  const result = {type:'RESULT',requestId:data.requestId,problemId:data.problemId,isCorrect:correct,isWrongAnswer:!!(active&&!duplicate&&eligible&&!correct),earnedXP:correct ? 100 : 0,
    raidId:raidSessionId,question:active ? phase.question : '',answerText:active ? phase.choices[phase.correct] : '',
    pokemonId:data.pokemonId,damage,move:support?'팀 응원':fighter?.move,multiplier,fighter:fighter ? {...fighter} : null,nextProblem,
    message:!active ? '문제가 바뀌었거나 레이드가 끝났습니다.' : duplicate ? '이미 풀이를 제출했어요. 다음 문제를 풀어 주세요.' : !eligible ? '출전 포켓몬의 체력을 확인해주세요.' : counter ? '보스의 반격! HP −' + counter + (fighter.hp === 0 ? ' · 응원받고 회복하거나 포켓몬을 교체하세요.' : ' · 풀이 이유를 다시 살펴보세요.') : '',
    explanation:active ? phase.explanation : '',correctChoice:active ? phase.correct : -1};
  if((correct||result.isWrongAnswer)&&typeof recordHostLearning==='function')recordHostLearning(data.studentId,phase,Number(value),correct,'raid',data.requestId,data.elapsedMs);
  answerResults.set(cacheKey,result);
  if (answerResults.size > 3000) answerResults.delete(answerResults.keys().next().value);
  sendClassroomMessage(mqttHostClient,'to_student/' + data.studentId,result);
  if (correct) {
    const attack = {type:'RAID_ATTACK',raidId:raidSessionId,studentId:data.studentId,name:student.name,pokemonId:support?0:fighter.pokemonId,shiny:student.shinySelected,move:support?'팀 응원':fighter.move,damage,multiplier};
    sendClassroomMessage(mqttHostClient,'broadcast',attack);
    showAttackToast((support?'🤝':'<img src="' + getPokemonArtworkUrl(fighter.pokemonId,student.shinySelected) + '" alt="" style="width:40px;height:40px;vertical-align:middle">')+' <b>' + escapeClassroomText(student.name) + '</b>의 ' + (support?'팀 응원':escapeClassroomText(fighter.name)+' · '+fighter.move) + '! −' + damage + ' HP','#67e8f9');
    sound.playCatchSuccess();
    applyRaidDamage(damage);
  }
};
function addStudentBattleLog(message) {
  adventureBattleLog.unshift(message); adventureBattleLog = adventureBattleLog.slice(0,3);
  document.getElementById('studentBattleLog').textContent = adventureBattleLog.join(' / ');
}
function animateBattleSprite(id, kind) {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const el = document.getElementById(id);
  const frames = kind === 'attack' ? [{transform:'translateX(0)'},{transform:'translateX(26px) scale(1.12)'},{transform:'translateX(0)'}] : [{filter:'brightness(1)',transform:'translateX(0)'},{filter:'brightness(2)',transform:'translateX(-9px)'},{transform:'translateX(9px)'},{filter:'brightness(1)',transform:'translateX(0)'}];
  el?.animate?.(frames,{duration:500,easing:'ease-out'});
}
function playStudentRaidHit(){
  const flash=document.getElementById('studentRaidHitFlash');
  if(!flash)return;
  flash.classList.remove('active');void flash.offsetWidth;flash.classList.add('active');
  setTimeout(()=>flash.classList.remove('active'),550);
}
function applyStudentRaidProblem(problem) {
  if (!problem) return;
  studentProblemId = problem.problemId;
  studentSolved = false;
  pendingNextRaidProblem = null;
  currentRaidQuiz = {choices: Array.isArray(problem.choices) ? problem.choices : []};
  raidQuizChoice = -1;
  const answerInput = document.getElementById('studentRaidAnswerInput');
  if (answerInput) { answerInput.value = ''; answerInput.disabled = false; }
  document.getElementById('studentRaidFormula').textContent = problem.formula && problem.formula !== '풀이 과정을 고르세요' ? (problem.formula + ' = ?') : '어떤 풀이가 맞을까요?';
  document.getElementById('studentRaidQuestion').textContent = problem.question;
  document.getElementById('studentRaidPhaseTag').textContent = formatStudentRaidPhaseLabel(problem.phase, problem.phaseCount);
  const fb = document.getElementById('studentRaidFeedback');
  if (fb) { fb.style.display = 'none'; fb.textContent = ''; }
  renderReasonOptions('studentRaidOptions', currentRaidQuiz, -1, 'chooseStudentRaidOption');
  if (typeof learningTimer === 'function') learningTimer('raid', studentProblemId);
  renderStudentPartner();
}
function advanceStudentRaidProblem() {
  if (!pendingNextRaidProblem) return;
  applyStudentRaidProblem(pendingNextRaidProblem);
}
handleStudentIncomingData = function (data) {
  if (!data) return;
  if (data.type === 'RAID_TEAM_BONUS' && data.raidId === studentRaidSessionId) return;
  if (data.type === 'RAID_ATTACK') {
    if (data.raidId !== studentRaidSessionId || !isStudentInRaid) return;
    const name = adventureCatalog.get(data.pokemonId)?.name || '팀 응원';
    addStudentBattleLog(data.name + '의 ' + (data.shiny?'✨ 이로치 ':'') + name + '! ' + data.move + ' −' + data.damage + ' HP' + (data.multiplier > 1 ? ' · 효과가 굉장했다!' : ''));
    animateBattleSprite('studentRaidBossImg','hit');
    playStudentRaidHit();
    if (data.studentId === myStudentId) animateBattleSprite('studentPartnerImg','attack');
    return;
  }
  if (data.type === 'JOIN_ACK') {
    for (const result of Array.isArray(data.answerResults) ? data.answerResults : []) handleStudentIncomingData(result);
    const holdingNext = !!(isStudentInRaid && data.state?.type === 'RAID_START' && data.state.raidId === studentRaidSessionId && studentSolved && pendingNextRaidProblem && pendingNextRaidProblem.problemId === data.state.problemId && !data.state.finished);
    adventureBase.incoming(data);
    if (holdingNext) studentSolved = true;
    studentFighter = data.fighter || null;
    if (data.solved && pendingAnswer?.problemId===studentProblemId) pendingAnswer=null;
    renderStudentPartner();
    maybeShowStudentGuide();
    return;
  }
  if (data.type === 'RAID_START') {
    if (data.finished && rewardedRaids.has(data.raidId)) {
      pendingNextRaidProblem = null;
      // 토벌 후에도 교사 화면은 '끝난 레이드' 상태를 계속 다시 보낸다.
      // 볼 선택창이 열려 있거나 아직 볼을 던지지 않았으면 화면을 닫지 않는다. (학생이 '돌아가기'를 누르거나 교사가 레이드를 끝낼 때 닫힘)
      const victoryModal = document.getElementById('studentRaidVictoryModal');
      if (isStudentInRaid && data.raidId === studentRaidSessionId && (pendingRaidCapture || victoryModal?.style.display === 'flex')) {
        if (victoryModal && victoryModal.style.display !== 'flex') victoryModal.style.display = 'flex';
        renderStudentRaidBalls();
        return;
      }
      studentClosedRaidId = data.raidId;
      if (isStudentInRaid) adventureBase.returnSolo();
      return;
    }
    if (data.raidId === studentTrainingRaidId || data.raidId === studentClosedRaidId) return;
    if (isStudentInRaid && studentRaidSessionId === data.raidId && !data.finished) {
      document.getElementById('studentRaidHpText').textContent = data.curHp + ' / ' + data.maxHp + ' HP';
      document.getElementById('studentRaidHpBar').style.width = (data.curHp / data.maxHp * 100) + '%';
      if (studentSolved && pendingNextRaidProblem?.problemId === data.problemId) {
        pendingNextRaidProblem = {problemId:data.problemId,phase:data.phase,phaseCount:data.phaseCount,questionId:data.questionId,formula:data.formula,question:data.question,choices:Array.isArray(data.choices)?data.choices:[]};
      }
      renderStudentCollection();
      return;
    }
    const wasInRaid = isStudentInRaid;
    if (studentRaidSessionId !== data.raidId) { studentFighter = null; pendingRaidCapture = null; adventureBattleLog = []; addStudentBattleLog('내 파트너와 함께 출전!'); }
    const firstRaid=studentRaidSessionId!==data.raidId;
    const previous=studentProblemId;
    if (previous!==data.problemId && pendingAnswer?.problemId!==data.problemId) pendingAnswer=null;
    pendingNextRaidProblem = null;
    // '내 포켓몬' 같은 창이 열린 채 레이드로 넘어가면, 숨겨진 창이 레이드 화면의 클릭을 모두 막는다. 먼저 닫는다.
    if (!wasInRaid) closeStudentOverlaysForRaid();
    adventureBase.incoming(data);
    if (!data.finished) {
      document.getElementById('studentRaidPhaseTag').textContent = formatStudentRaidPhaseLabel(data.phase, data.phaseCount);
    }
    if(!wasInRaid || previous!==data.problemId || !currentRaidQuiz){
      currentRaidQuiz={choices:Array.isArray(data.choices)?data.choices:[]}; raidQuizChoice=-1;
      const answerInput=document.getElementById('studentRaidAnswerInput');
      answerInput.value=''; answerInput.disabled=false;
      renderReasonOptions('studentRaidOptions',currentRaidQuiz,-1,'chooseStudentRaidOption');
      document.getElementById('studentRaidFormula').textContent='어떤 풀이가 맞을까요?';
      if(firstRaid){const boss=RAID_BOSSES.find(b=>b.bossId===data.bossId);if(boss)playStudentPokemonVoice('전설의 보스, '+boss.name+'와의 레이드 배틀이 시작되었다!');}
    }
    renderStudentCollection(); renderStudentRaidBalls(); return;
  }
  if (data.type === 'RESULT') {
    const wasUnconfirmed=unconfirmedRaidRequests.delete(data.requestId);
    const duplicate = receivedResults.has(data.requestId);
    adventureBase.incoming(data);
    if (duplicate && wasUnconfirmed) saveStudentProfile();
    if (!duplicate) {
      if (data.isCorrect && data.raidId && activeStudentProfile) {
        const evidence=activeStudentProfile.raidAnswered[data.raidId]||[];
        evidence.push({stem:data.question||document.getElementById('studentRaidQuestion').textContent,
          answer:data.answerText||currentRaidQuiz?.choices?.[Number(data.correctChoice)]||'',explanation:data.explanation||''});
        activeStudentProfile.raidAnswered[data.raidId]=evidence.slice(-3);
        if(!activeStudentProfile.raidQualified.includes(data.raidId)) activeStudentProfile.raidQualified.push(data.raidId);
        activeStudentProfile.raidQualified=activeStudentProfile.raidQualified.slice(-100);
      }
      if (data.problemId === studentProblemId && data.fighter?.pokemonId === selectedStudentPokemon) studentFighter = data.fighter;
      if (data.problemId === studentProblemId) {
        const feedback = document.getElementById('studentRaidFeedback');
        if (data.isCorrect) {
          pendingNextRaidProblem = data.nextProblem || null;
          feedback.textContent = '✨ ' + (data.move || '공격') + '! 보스에게 ' + data.damage + ' 대미지 · +100 XP' + (data.explanation ? ' ' + data.explanation : '');
          document.getElementById('studentRaidAnswerInput').disabled = true;
          renderReasonOptions('studentRaidOptions', currentRaidQuiz, Number(data.correctChoice), 'chooseStudentRaidOption', true);
          document.getElementById('studentRaidOptions').children?.[Number(data.correctChoice)]?.classList.add('correct');
        } else {
          if (data.fighter) animateBattleSprite('studentPartnerImg','hit');
          if (data.explanation) feedback.textContent += ' ' + data.explanation;
          raidQuizChoice = -1;
          document.getElementById('studentRaidAnswerInput').value = '';
          renderReasonOptions('studentRaidOptions', currentRaidQuiz, -1, 'chooseStudentRaidOption');
          if (data.isWrongAnswer) feedback.textContent += loseRandomStudentPokemon();
        }
      }
      saveStudentProfile(); renderStudentCollection();
    }
    return;
  }
  if (data.type === 'RAID_VICTORY') {
    const first = data.raidId === studentRaidSessionId && !rewardedRaids.has(data.raidId);
    pendingNextRaidProblem = null;
    adventureBase.incoming(data);
    if (first && activeStudentProfile) {
      activeStudentProfile.raidWins++;
      const boss=RAID_BOSSES.find(b=>b.bossId===data.bossId);
      if(boss)playStudentPokemonVoice('축하합니다! 우리 반 학급 전원의 힘으로 전설의 보스 '+boss.name+'를 완벽히 토벌했습니다!');
      document.getElementById('studentRaidCaptureResult').className = 'raid-capture-result';
      if (activeStudentProfile.raidQualified.includes(data.raidId) && !activeStudentProfile.raidCapturedRaids.includes(data.raidId)) {
        pendingRaidCapture = { raidId: data.raidId, bossId: data.bossId, shiny: !!data.shiny };
        document.getElementById('studentRaidCaptureResult').textContent = '전설의 보스를 물리쳤어요! 아래에서 볼을 선택해 던져 포획하세요!';
      } else if (!activeStudentProfile.raidQualified.includes(data.raidId)) {
        pendingRaidCapture = null;
        document.getElementById('studentRaidCaptureResult').textContent = '정답 공격에 참여하지 않아 이번에는 포획 기회가 없어요.';
      }
      saveStudentProfile(); renderStudentCollection(); renderStudentRaidBalls();
    }
    return;
  }
  if (data.type === 'RAID_END') {
    pendingNextRaidProblem = null;
    pendingRaidCapture = null;
    renderStudentRaidBalls();
  }
  adventureBase.incoming(data);
};
function closeStudentOverlaysForRaid() {
  if (typeof closeStudentEvolution === 'function') closeStudentEvolution();
  document.querySelectorAll('#viewStudentController dialog[open]').forEach(dialog => { try { dialog.close(); } catch (error) { dialog.removeAttribute('open'); } });
  document.querySelectorAll('#viewStudentController details[open]').forEach(menu => menu.removeAttribute('open'));
  if (typeof closeStudentDex === 'function') closeStudentDex();
  if (typeof closeStudentGuide === 'function') closeStudentGuide();
  if (typeof closeStudentReviewModal === 'function') { try { closeStudentReviewModal(); } catch (error) {} }
}
sendStudentRaidAnswer = function () {
  if (studentSolved && pendingNextRaidProblem) { advanceStudentRaidProblem(); return; }
  if (studentCaughtList.length && !studentCaughtList.includes(selectedStudentPokemon)) { alert('잡은 포켓몬을 선택해주세요!'); return; }
  if (studentFighter?.pokemonId === selectedStudentPokemon && studentFighter.hp <= 0) { alert('응원을 받고 회복하거나 다른 포켓몬으로 교체해주세요.'); return; }
  if (!studentReady || Date.now()-lastTeacherAck>15000 || !mqttStudentClient?.isConnected()) { alert('선생님 연결을 확인해주세요.'); return; }
  if (!isStudentInRaid || studentSolved || pendingAnswer) return;
  if (raidQuizChoice<0) { alert('풀이 생각을 하나 골라주세요!'); return; }
  // Update the host before sending the attack on the same ordered MQTT connection.
  sendStudentPresence();
  pendingAnswer={type:'ANSWER',studentId:myStudentId,name:myStudentName,answer:String(raidQuizChoice),problemId:studentProblemId,
    pokemonId:selectedStudentPokemon,elapsedMs:typeof learningElapsed==='function'?learningElapsed('raid'):0,requestId:Date.now().toString(36)+Math.random().toString(36).slice(2)};
  if (!sendClassroomMessage(mqttStudentClient,'to_host',pendingAnswer)) {
    pendingAnswer=null;
    setStudentConnection('🟡 답안을 보내지 못했어요 · 연결을 확인한 뒤 다시 눌러주세요',false);
  } else {
    unconfirmedRaidRequests.add(pendingAnswer.requestId);
    while (unconfirmedRaidRequests.size>10) unconfirmedRaidRequests.delete(unconfirmedRaidRequests.values().next().value);
    saveStudentProfile();
  }
  renderStudentPartner();
};
function chooseStudentRaidOption(index) {
  if(!currentRaidQuiz || studentSolved || pendingAnswer || index<0 || index>=currentRaidQuiz.choices.length)return;
  raidQuizChoice=index;
  document.getElementById('studentRaidAnswerInput').value=String(index+1);
  renderReasonOptions('studentRaidOptions',currentRaidQuiz,index,'chooseStudentRaidOption');
  renderStudentPartner();
}
function setStudentRaidAnswerInput(value) {
  const input=document.getElementById('studentRaidAnswerInput');
  const digit=String(value).replace(/[^1-4]/g,'').slice(0,1);
  input.value=digit;
  if(digit) chooseStudentRaidOption(Number(digit)-1);
  else { raidQuizChoice=-1; if(currentRaidQuiz) renderReasonOptions('studentRaidOptions',currentRaidQuiz,-1,'chooseStudentRaidOption'); renderStudentPartner(); }
}
returnToStudentSoloGame = function () {
  if (rewardedRaids.has(studentRaidSessionId)) studentClosedRaidId = studentRaidSessionId;
  pendingNextRaidProblem = null;
  // 볼을 고르지 않고 나가도 포획 기회가 사라지지 않도록 기본 몬스터볼을 자동으로 던진다.
  if (pendingRaidCapture) throwStudentRaidBall('regular');
  pendingRaidCapture = null;
  adventureBase.returnSolo(); saveStudentProfile();
  renderStudentRaidBalls();
  maybeShowStudentGuide();
};

sendStudentSoloAnswer = function () {
  if (!activeStudentProfile || !currentSoloQuiz) return;
  if (soloCaptureBusy) {
    if (Date.now() < soloWrongUnlockAt) { updateSoloSubmitLockUI(); return; }
    clearSoloLockState(); currentSoloQuiz=null; renderStudentSoloGame(); return;
  }
  if (Date.now() < soloReadUnlockAt) { updateSoloSubmitLockUI(); return; }
  if (currentSoloQuiz.kind!=='guided' && soloQuizChoice<0) { alert('풀이 생각을 하나 골라주세요!'); return; }
  const stage=STAGES_DATA.find(s=>s.stageId===studentCurrentStageId);
  const poke=stage.pokemons[studentCurrentPokeIdx];
  if(encounterLevel(poke)>trainerLevel(myStudentXP)){clearSoloLockState();currentSoloQuiz=null;renderStudentSoloGame();return;}
  const correct=currentSoloQuiz.kind==='guided'?assessGuidedPractice('studentSoloOptions',currentSoloQuiz):soloQuizChoice===currentSoloQuiz.correct;
  if(correct===null)return;
  if(typeof recordSoloLearning==='function')recordSoloLearning(currentSoloQuiz,correct,soloQuizChoice);
  const fb=document.getElementById('studentSoloFeedback'); fb.style.display='block';
  fb.style.background=correct?'#143c2b':'#451d29'; fb.style.color=correct?'#86efac':'#fecaca';
  let reward='', repeatCapped=false;
  if(correct){
    soloWrongStreak=0; soloWrongUnlockAt=0;
    refreshDailyStudy();
    const repeatKey=soloRepeatRewardKey(currentSoloQuiz);
    const prevCorrectToday=safeXP(activeStudentProfile.dailyQuestionCorrect[repeatKey]);
    const isReviewMode=typeof learningReviewMode!=='undefined' && learningReviewMode;
    repeatCapped=!isReviewMode && prevCorrectToday>=SOLO_DAILY_REPEAT_CAP;
    activeStudentProfile.dailyQuestionCorrect[repeatKey]=prevCorrectToday+1;
    const repeatKeys=Object.keys(activeStudentProfile.dailyQuestionCorrect);
    if(repeatKeys.length>400){for(const oldKey of repeatKeys.slice(0,repeatKeys.length-400))delete activeStudentProfile.dailyQuestionCorrect[oldKey];}
    if(repeatCapped){
      sound.playCatchSuccess(); myStudentXP+=5;
      reward=' 🔁 오늘 이미 '+SOLO_DAILY_REPEAT_CAP+'번 맞힌 복습 문제예요 (+5 XP). 포획·볼 보상은 다른 문제나 다른 차시에서 올라가요!';
      saveStudentProfile(); updateStudentHeaderStats(); sendStudentPresence();
    }else{
      sound.playCatchSuccess(); myStudentXP+=30;
      const steps=(Number(activeStudentProfile.captureSteps[poke.id])||0)+1;
      const evidence=Array.isArray(activeStudentProfile.captureEvidence[poke.id])?activeStudentProfile.captureEvidence[poke.id]:[];
      evidence.push({stem:currentSoloQuiz.stem,answer:currentSoloQuiz.completedAnswer||currentSoloQuiz.choices[currentSoloQuiz.correct],explanation:currentSoloQuiz.explanation});
      activeStudentProfile.captureEvidence[poke.id]=evidence.slice(-2);
      if(steps>=2){
        activeStudentProfile.captureSteps[poke.id]=0;
        const first=!studentCaughtList.includes(poke.id);
        recordPokemonCapture(poke.id); myStudentXP+=100;
        activeStudentProfile.captureHistory[poke.id]=[...activeStudentProfile.captureEvidence[poke.id]];
        activeStudentProfile.captureEvidence[poke.id]=[];
        if(!selectedStudentPokemon) selectedStudentPokemon=poke.id;
        playStudentPokemonVoice('신난다! '+poke.name+(poke.name==='구구'?'를':'을')+' 잡았다!');
        reward=' 🎉 '+poke.name+' 포획! +100 XP · 누적 '+captureCount(poke.id)+'마리 · 강화용 중복 '+duplicateCount(poke.id)+'마리';
        const next=studentCurrentPokeIdx+1;
        if(first && stage.pokemons[next] && encounterLevel(stage.pokemons[next])<=trainerLevel(myStudentXP)) studentCurrentPokeIdx=next;
        if(first)sendClassroomMessage(mqttStudentClient,'to_host',{type:'POKE_CAUGHT',studentId:myStudentId,name:myStudentName,pokeName:poke.name,stageId:stage.stageId});
      }else activeStudentProfile.captureSteps[poke.id]=steps;
      reward+=awardDailyStudyCorrect();
      reward+=awardSoloStreakBall();
      saveStudentProfile(); updateStudentHeaderStats(); sendStudentPresence();
      if(steps>=2&&studentTrainingRaidId&&studentReady){reward+=' 레이드 문제로 돌아갑니다.';returnToPendingRaid();}
    }
  }else {
    sound.playError();
    activeStudentProfile.soloStreak=0;
    const prevSteps=Number(activeStudentProfile.captureSteps[poke.id])||0;
    activeStudentProfile.captureSteps[poke.id]=0;
    activeStudentProfile.captureEvidence[poke.id]=[];
    if(prevSteps>0) reward=' 💔 연속 포획 기록('+prevSteps+'/2)이 0/2로 초기화되었어요. 다시 2연속 정답에 도전해 보세요!';
    soloWrongStreak++;
    soloWrongUnlockAt=Date.now()+(soloWrongStreak>=2?SOLO_WRONG_STREAK_COOLDOWN_MS:SOLO_WRONG_COOLDOWN_MS);
    saveStudentProfile(); renderStudentRaidBalls();
  }
  const wrongPenaltyNotice = correct ? '' : (typeof learningReviewMode !== 'undefined' && learningReviewMode ? ' 다시 도전해서 오답 복습을 완료해 보세요!' : ' ⏰ 1시간 안에 상단 [📓 오답노트]에서 다시 맞히지 않으면 포켓몬이 사라져요!');
  const lead = correct ? (repeatCapped ? '✓ 잘 기억하고 있어요!' : '✓ 이해했어요! +30 XP.') : '다시 생각해 봐요.';
  fb.textContent=lead+' '+currentSoloQuiz.explanation+reward+wrongPenaltyNotice;
  soloCaptureBusy=true; soloReadUnlockAt=0;
  renderReasonOptions('studentSoloOptions',currentSoloQuiz,soloQuizChoice,'chooseStudentSoloOption',true);
  if(currentSoloQuiz.kind!=='guided') [...(document.getElementById('studentSoloOptions').children||[])].forEach((button,index)=>{const cls=correct?(index===currentSoloQuiz.correct?'correct':''):(index===soloQuizChoice?'incorrect':'');if(cls)button.classList.add(cls);});
  startSoloLockTicker();
  document.getElementById('studentTrainingProgress').textContent='연속 정답 2개로 포획 (틀리면 0/2 초기화) · 같은 문제는 하루 2회까지 포획 인정 · 틀린 문제는 [📓 오답노트]에서 1시간 안에 복습';
};
// Keep audio and the keyboard shortcut working after removing the toolbar buttons.
toggleAudio = function () { sound.sfxMuted = !sound.sfxMuted; };
toggleBGM = function () { sound.init(); sound.setBgmMute(!sound.bgmMuted); };
toggleVoice = function () { voice.enabled = !voice.enabled; };
// Intercept student shortcuts before the legacy numeric keypad handler.
window.addEventListener('keydown',event=>{
  if(event.target?.classList?.contains('practice-input')){if(event.key==='Enter'){event.preventDefault();event.stopImmediatePropagation();if(new URLSearchParams(location.search).get('role')==='student')sendStudentSoloAnswer();else checkTeacherSoloOption();}return;}
  if(new URLSearchParams(location.search).get('role')!=='student' || (!studentReady && !(typeof freeStudyMode!=='undefined' && freeStudyMode)) || event.target?.closest?.('input, textarea, [contenteditable=true]'))return;
  const evoOpen=!!document.getElementById('studentEvolutionDialog')?.open;
  if(document.getElementById('studentGuideModal')?.hidden===false){if(event.key==='Escape'||event.key==='Enter'){event.preventDefault();event.stopImmediatePropagation();closeStudentGuide();}return;}
  if(document.getElementById('studentMemoOverlay')?.hidden===false){if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();closeStudentMemo();}return;}
  if(!evoOpen && event.key.toLowerCase()==='n'){event.preventDefault();event.stopImmediatePropagation();openStudentMemo();return;}
  if(/^[1-4]$/.test(event.key)){
    event.preventDefault();event.stopImmediatePropagation();
    if(studentPvpMatch)chooseStudentPvpOption(Number(event.key)-1);else if(isStudentInRaid)chooseStudentRaidOption(Number(event.key)-1);else chooseStudentSoloOption(Number(event.key)-1);
  }else if(event.key==='Enter'){
    if(evoOpen && (event.target?.closest?.('#studentEvolutionDialog button:not(.reason-option)') || (typeof studentEvolutionSession!=='undefined' && studentEvolutionSession && (!studentEvolutionSession.toId || studentEvolutionSession.done)))) return;
    event.preventDefault();event.stopImmediatePropagation();
    if(studentPvpMatch)submitStudentPvpAnswer();else if(isStudentInRaid)sendStudentRaidAnswer();else sendStudentSoloAnswer();
  }
},true);

// The teacher's existing MQTT room arbitrates friend battles.
const pvpInvites = new Map();
const pvpMatches = new Map();
const pvpBusy = new Map();
const pvpRecentEnds = new Map();
let pvpRoster = [];
let studentPvpMatch = null;
let studentPvpInvite = null;
let studentPvpChoice = -1;
let studentPvpRound = null;
let studentPvpSettledRounds = new Set();
let studentPvpRetryTimer = null;
let studentPvpCountdownTimer = null;
let studentPvpPendingAnswer = null;
function pvpSend(studentId, payload) { sendClassroomMessage(mqttHostClient,'to_student/'+studentId,payload); }
function pvpValidStudent(id) {
  const s=connectedStudents.get(id);
  return s && Date.now()-s.lastSeen<20000 && s.studyDay===studyDayStamp() && s.pvpTickets>0 && s.caught?.includes(s.selectedPokemon) && !pvpBusy.has(id);
}
let lastPvpRosterSignature='';
function pvpBroadcastRoster(joiningId='') {
  const roster=[...connectedStudents.entries()].filter(([,s])=>Date.now()-s.lastSeen<20000).map(([id,s])=>({id,name:s.name,eligible:!!pvpValidStudent(id)}));
  const packet={type:'PVP_ROSTER',roster}, signature=JSON.stringify(roster);
  if(joiningId)pvpSend(joiningId,packet);
  if(signature!==lastPvpRosterSignature){lastPvpRosterSignature=signature;sendClassroomMessage(mqttHostClient,'broadcast',packet);}
}
function pvpCloseInvite(inviteId, reason) {
  const invite=pvpInvites.get(inviteId); if(!invite)return;
  pvpInvites.delete(inviteId);
  pvpSend(invite.from,{type:'PVP_NOTICE',message:reason});
  pvpSend(invite.to,{type:'PVP_NOTICE',message:reason});
}
function pvpRoundPacket(match) {
  const quiz=match.quizzes[match.round];
  match.deadline=Date.now()+60000;
  for(const id of match.ids) pvpSendRound(match,id);
  match.timer=setTimeout(()=>pvpResolveRound(match),60000);
}
function pvpSendRound(match,id){
  const quiz=match.quizzes[match.round],seat=match.ids.indexOf(id);
  pvpSend(id,{type:'PVP_ROUND',matchId:match.id,round:match.round+1,total:match.quizzes.length,questionId:quiz.id,stem:quiz.stem,choices:quiz.choices,
    hp:match.hp,players:match.players,answered:match.answers[seat]!==null,remainingMs:Math.max(0,match.deadline-Date.now())});
}
function pvpFinish(match, reason='', refund=false) {
  if(!pvpMatches.has(match.id))return;
  clearTimeout(match.timer); pvpMatches.delete(match.id);
  for(const id of match.ids) pvpBusy.delete(id);
  const winner=match.hp[0]===match.hp[1] ? -1 : match.hp[0]>match.hp[1]?0:1;
  for(let i=0;i<2;i++) {
    if(refund && connectedStudents.has(match.ids[i])) connectedStudents.get(match.ids[i]).pvpTickets++;
    const packet={type:'PVP_END',matchId:match.id,winner,seat:i,players:match.players,refund,reason,
      xp:refund?0:winner===i?120:winner<0?60:40,hp:match.hp};
    pvpRecentEnds.set(match.ids[i],{packet,time:Date.now()});pvpSend(match.ids[i],packet);
  }
  pvpBroadcastRoster();
}
function pvpResolveRound(match) {
  if(!pvpMatches.has(match.id))return;
  clearTimeout(match.timer);
  const quiz=match.quizzes[match.round], hit=match.answers.map(answer=>answer===quiz.correct), damage=hit.map((correct,index)=>correct?match.stats[index].damage:0);
  match.hp[0]=Math.max(0,match.hp[0]-damage[1]);match.hp[1]=Math.max(0,match.hp[1]-damage[0]);
  for(let i=0;i<2;i++) pvpSend(match.ids[i],{type:'PVP_RESULT',matchId:match.id,round:match.round+1,correct:hit[i],
    answered:match.answers[i]!==null,correctChoice:quiz.correct,correctAnswer:quiz.choices[quiz.correct],explanation:quiz.explanation,ownDamage:damage[i],opponentDamage:damage[1-i],hp:match.hp});
  if(match.hp.some(h=>h===0)||match.round===match.quizzes.length-1){pvpFinish(match);return;}
  match.round++;match.answers=[null,null];pvpRoundPacket(match);
}
function pvpHostMessage(data) {
  const sender=connectedStudents.get(data.studentId);
  if(!sender || Date.now()-sender.lastSeen>20000)return;
  if(data.type==='PVP_REQUEST') {
    const target=data.targetId;
    if(gameState.isRaidMode || target===data.studentId || !pvpValidStudent(data.studentId) || !pvpValidStudent(target)) {
      pvpSend(data.studentId,{type:'PVP_NOTICE',message:'두 학생 모두 오늘 공부로 대전권을 얻고 포켓몬을 선택해야 해요.'});return;
    }
    if([...pvpInvites.values()].some(x=>x.from===data.studentId||x.to===data.studentId||x.from===target||x.to===target)) {
      pvpSend(data.studentId,{type:'PVP_NOTICE',message:'이미 대전 신청을 기다리는 친구가 있어요.'});return;
    }
    const id=crypto.randomUUID(),invite={id,from:data.studentId,to:target};pvpInvites.set(id,invite);
    pvpSend(target,{type:'PVP_INVITE',inviteId:id,fromId:data.studentId,fromName:sender.name});
    pvpSend(data.studentId,{type:'PVP_NOTICE',message:connectedStudents.get(target).name+'에게 대전을 신청했어요.'});
    setTimeout(()=>pvpCloseInvite(id,'대전 신청 시간이 지나 취소됐어요.'),45000);
    return;
  }
  if(data.type==='PVP_REPLY') {
    const invite=pvpInvites.get(data.inviteId);
    if(!invite||invite.to!==data.studentId)return;
    pvpInvites.delete(invite.id);
    if(!data.accept){pvpSend(invite.from,{type:'PVP_NOTICE',message:sender.name+'이(가) 대전을 거절했어요.'});return;}
    if(gameState.isRaidMode||!pvpValidStudent(invite.from)||!pvpValidStudent(invite.to)){
      pvpSend(invite.from,{type:'PVP_NOTICE',message:'대전 조건이 바뀌어 시작하지 못했어요.'});
      pvpSend(invite.to,{type:'PVP_NOTICE',message:'대전 조건이 바뀌어 시작하지 못했어요.'});return;
    }
    const ids=[invite.from,invite.to], students=ids.map(id=>connectedStudents.get(id));
    const stats=students.map(s=>pokemonBattleStats(s.selectedPokemon,s.xp,s.power));
    const match={id:crypto.randomUUID(),ids,players:students.map((s,i)=>({name:s.name,pokemonId:s.selectedPokemon,cp:stats[i].cp,maxHp:stats[i].maxHp,damage:stats[i].damage,shiny:s.shinySelected})),
      stats,hp:stats.map(s=>s.maxHp),round:0,answers:[null,null],quizzes:variedBattleQuizzes()};
    ids.forEach(id=>pvpRecentEnds.delete(id));
    pvpMatches.set(match.id,match);
    ids.forEach((id,i)=>{pvpBusy.set(id,match.id);students[i].pvpTickets--;pvpSend(id,{type:'PVP_START',matchId:match.id,players:match.players,seat:i,hp:match.hp});});
    pvpBroadcastRoster();pvpRoundPacket(match);return;
  }
  if(data.type==='PVP_ANSWER') {
    const match=pvpMatches.get(data.matchId),seat=match?.ids.indexOf(data.studentId);
    if(!match||seat<0||data.round!==match.round+1||!Number.isInteger(data.choice)||data.choice<0||data.choice>3)return;
    if(match.answers[seat]!==null){pvpSend(data.studentId,{type:'PVP_ANSWER_ACK',matchId:match.id,round:data.round});return;}
    match.answers[seat]=data.choice;
    if(typeof recordHostLearning==='function')recordHostLearning(data.studentId,match.quizzes[match.round],data.choice,data.choice===match.quizzes[match.round].correct,'pvp',match.id+':'+data.round+':'+seat,data.elapsedMs);
    pvpSend(data.studentId,{type:'PVP_ANSWER_ACK',matchId:match.id,round:data.round});
    if(match.answers.every(answer=>answer!==null))pvpResolveRound(match);
  }
}
const adventureHostPvp=handleHostIncomingMessage;
handleHostIncomingMessage=function(data){
  if(!data)return;
  if(data.type==='JOIN'){
    adventureHostPvp(data);
    const student=connectedStudents.get(data.studentId);
    if(student){
      student.studyDay=data.studyDay===studyDayStamp()?data.studyDay:'';
      if(!pvpBusy.has(data.studentId))student.pvpTickets=student.studyDay?safeXP(data.pvpTickets):0;
      pvpBroadcastRoster(data.studentId);
      const match=pvpMatches.get(pvpBusy.get(data.studentId));
      if(match){
        pvpSend(data.studentId,{type:'PVP_START',matchId:match.id,players:match.players,seat:match.ids.indexOf(data.studentId),hp:match.hp,resumed:true});
        pvpSendRound(match,data.studentId);
      }else{
        const recent=pvpRecentEnds.get(data.studentId);
        if(recent&&Date.now()-recent.time<120000)pvpSend(data.studentId,recent.packet);
        else pvpSend(data.studentId,{type:'PVP_SYNC',matchId:null});
      }
    }
    return;
  }
  if(data.type?.startsWith('PVP_')){pvpHostMessage(data);return;}
  adventureHostPvp(data);
};
function renderStudentPvpStatus(){
  if(!activeStudentProfile)return;
  refreshDailyStudy();
  document.getElementById('studentPvpProgress').textContent='오늘 생각 퀴즈 '+activeStudentProfile.studyCorrectToday+'개 정답 · 대전권 '+activeStudentProfile.pvpTickets+'장 (정답 5개마다 1장)';
  const select=document.getElementById('studentPvpTarget'),current=select.value;
  select.innerHTML='<option value="">친구 선택</option>'+pvpRoster.filter(p=>p.id!==myStudentId).map(p=>'<option value="'+escapeClassroomText(p.id)+'"'+(p.id===current?' selected':'')+(p.eligible?'':' disabled')+'>'+escapeClassroomText(p.name)+(p.eligible?' · 대전 가능':' · 준비 중')+'</option>').join('');
}
function pvpNotice(message){document.getElementById('studentPvpNotice').textContent=message;document.getElementById('studentPvpLog').textContent=message;}
function pvpClearPending(){clearInterval(studentPvpRetryTimer);studentPvpRetryTimer=null;studentPvpPendingAnswer=null;}
function pvpStopClock(){clearInterval(studentPvpCountdownTimer);studentPvpCountdownTimer=null;}
function pvpStartClock(remainingMs){
  pvpStopClock();
  const end=Date.now()+remainingMs,display=document.getElementById('studentPvpTimer');
  const render=()=>{display.textContent='⏱️ 남은 시간 '+Math.max(0,Math.ceil((end-Date.now())/1000))+'초';};
  render();studentPvpCountdownTimer=setInterval(render,1000);
}
function pvpRenderScore(players,hp,seat){
  document.getElementById('studentPvpScore').innerHTML=players.map((player,index)=>
    '<div class="pvp-fighter"><img src="'+getPokemonArtworkUrl(player.pokemonId,player.shiny)+'" alt=""><div><strong>'+
    escapeClassroomText(player.name)+' · '+(player.shiny?'✨ 이로치 ':'')+escapeClassroomText(adventureCatalog.get(player.pokemonId)?.name||'포켓몬')+'</strong><small>CP '+player.cp+' · 공격 '+player.damage+' · HP '+hp[index]+' / '+player.maxHp+'</small><div class="pvp-hp-track"><span style="width:'+Math.max(0,Math.min(100,Math.round(hp[index]/player.maxHp*100)))+'%"></span></div></div></div>'
  ).join('<span class="pvp-versus">VS</span>');
}
function pvpMarkTicketSpent(matchId){
  if(!activeStudentProfile||activeStudentProfile.pvpSpentMatches.includes(matchId))return;
  activeStudentProfile.pvpSpentMatches.push(matchId);activeStudentProfile.pvpSpentMatches=activeStudentProfile.pvpSpentMatches.slice(-100);
  activeStudentProfile.pvpTickets=Math.max(0,activeStudentProfile.pvpTickets-1);saveStudentProfile();sendStudentPresence();renderStudentPvpStatus();
}
function requestStudentPvp(){
  refreshDailyStudy();
  if(!studentReady||isStudentInRaid||studentPvpMatch){pvpNotice('지금은 대전을 신청할 수 없어요.');return;}
  if(!activeStudentProfile.pvpTickets||!studentCaughtList.includes(selectedStudentPokemon)){pvpNotice('오늘 생각 퀴즈 5개를 맞히고 포켓몬을 선택해 주세요.');return;}
  const targetId=document.getElementById('studentPvpTarget').value;
  if(!targetId){pvpNotice('접속한 친구를 선택해 주세요.');return;}
  sendStudentPresence();sendClassroomMessage(mqttStudentClient,'to_host',{type:'PVP_REQUEST',studentId:myStudentId,targetId});
}
function replyStudentPvp(accept){
  if(!studentPvpInvite)return;
  const inviteId=studentPvpInvite;studentPvpInvite=null;document.getElementById('studentPvpInvite').hidden=true;
  sendStudentPresence();sendClassroomMessage(mqttStudentClient,'to_host',{type:'PVP_REPLY',studentId:myStudentId,inviteId,accept});
}
function chooseStudentPvpOption(index){
  if(!studentPvpRound||studentPvpRound.sent)return;
  studentPvpChoice=index;renderReasonOptions('studentPvpOptions',studentPvpRound,index,'chooseStudentPvpOption');
}
function submitStudentPvpAnswer(){
  if(!studentPvpMatch||!studentPvpRound||studentPvpRound.sent)return;
  if(studentPvpChoice<0){pvpNotice('풀이 생각을 하나 골라주세요.');return;}
  studentPvpRound.sent=true;document.getElementById('studentPvpSubmit').disabled=true;
  pvpNotice('친구의 답을 기다리는 중이에요.');
  studentPvpPendingAnswer={type:'PVP_ANSWER',studentId:myStudentId,matchId:studentPvpMatch.id,round:studentPvpRound.round,choice:studentPvpChoice,elapsedMs:typeof learningElapsed==='function'?learningElapsed('pvp'):0};
  sendClassroomMessage(mqttStudentClient,'to_host',studentPvpPendingAnswer);
  clearInterval(studentPvpRetryTimer);
  studentPvpRetryTimer=setInterval(()=>{if(studentReady&&studentPvpPendingAnswer)sendClassroomMessage(mqttStudentClient,'to_host',studentPvpPendingAnswer);},3000);
}
function returnFromStudentPvp(){
  if(studentPvpMatch)return;
  document.getElementById('studentPvpBox').style.display='none';document.getElementById('studentSoloBox').style.display='flex';
  document.getElementById('studentPvpReturn').hidden=true;renderStudentPvpStatus();
  document.getElementById('studentSoloBox').scrollIntoView?.({block:'start'});
}
function studentPvpIncoming(data){
  if(data.type==='PVP_ROSTER'){pvpRoster=Array.isArray(data.roster)?data.roster:[];renderStudentPvpStatus();return;}
  if(data.type==='PVP_SYNC'){
    const oldId=studentPvpMatch?.id||activeStudentProfile?.pvpActiveMatch;
    if(oldId&&!data.matchId){
      pvpClearPending();pvpStopClock();studentPvpMatch=null;studentPvpRound=null;activeStudentProfile.pvpActiveMatch='';
      if(!activeStudentProfile.pvpRewardedMatches.includes(oldId)){
        activeStudentProfile.pvpRewardedMatches.push(oldId);activeStudentProfile.pvpTickets++;
        saveStudentProfile();sendStudentPresence();
      }
      document.getElementById('studentPvpReturn').hidden=false;pvpNotice('교사 화면이 다시 연결되어 대전이 종료됐어요. 대전권을 돌려드렸어요.');
    }
    return;
  }
  if(data.type==='PVP_NOTICE'){pvpNotice(data.message);studentPvpInvite=null;document.getElementById('studentPvpInvite').hidden=true;return;}
  if(data.type==='PVP_INVITE'){
    studentPvpInvite=data.inviteId;
    document.getElementById('studentPvpMenu').open=true;
    const box=document.getElementById('studentPvpInvite');box.hidden=false;
    box.innerHTML='<strong>'+escapeClassroomText(data.fromName)+'의 대전 신청</strong><button type="button" onclick="replyStudentPvp(true)">수락</button><button type="button" onclick="replyStudentPvp(false)">거절</button>';
    return;
  }
  if(data.type==='PVP_START'){
    if(activeStudentProfile?.pvpRewardedMatches.includes(data.matchId))return;
    if(studentPvpMatch?.id===data.matchId)return;
    studentPvpMatch={id:data.matchId,seat:data.seat,players:data.players};studentPvpSettledRounds.clear();studentPvpInvite=null;
    document.getElementById('studentPvpInvite').hidden=true;
    refreshDailyStudy();pvpMarkTicketSpent(data.matchId);activeStudentProfile.pvpActiveMatch=data.matchId;saveStudentProfile();
    closeStudentOverlaysForRaid();
    document.getElementById('studentSoloBox').style.display='none';document.getElementById('studentPvpBox').style.display='flex';
    document.getElementById('studentPvpReturn').hidden=true;pvpNotice('대전 시작! 세 문제를 풀어요. CP와 강화에 따라 공격력과 HP가 달라집니다.');return;
  }
  if(data.type==='PVP_ROUND'){
    if(!studentPvpMatch||studentPvpMatch.id!==data.matchId)return;
    if(studentPvpSettledRounds.has(data.round)||studentPvpRound&&data.round<studentPvpRound.round)return;
    if(studentPvpRound?.round===data.round){
      if(data.answered){studentPvpRound.sent=true;pvpClearPending();document.getElementById('studentPvpSubmit').disabled=true;}
      pvpStartClock(data.remainingMs);return;
    }
    pvpClearPending();studentPvpRound={round:data.round,stem:data.stem,choices:data.choices,sent:!!data.answered};studentPvpChoice=-1;
    const seat=studentPvpMatch.seat;
    pvpRenderScore(data.players,data.hp,seat);pvpStartClock(data.remainingMs);
    document.getElementById('studentPvpQuestion').textContent='문제 '+data.round+'/'+data.total+' · '+data.stem;
    renderReasonOptions('studentPvpOptions',studentPvpRound,-1,'chooseStudentPvpOption');
    document.getElementById('studentPvpSubmit').disabled=!!data.answered;return;
  }
  if(data.type==='PVP_ANSWER_ACK'){
    if(studentPvpMatch?.id===data.matchId&&studentPvpRound?.round===data.round)pvpClearPending();
    return;
  }
  if(data.type==='PVP_RESULT'){
    if(!studentPvpMatch||studentPvpMatch.id!==data.matchId||studentPvpSettledRounds.has(data.round))return;
    studentPvpSettledRounds.add(data.round);pvpClearPending();pvpStopClock();
    const seat=studentPvpMatch.seat;
    pvpRenderScore(studentPvpMatch.players,data.hp,seat);
    document.getElementById('studentPvpTimer').textContent='이번 문제 종료';
    pvpNotice((data.correct?'정답! 상대에게 '+data.ownDamage+' 대미지.':data.answered?'아쉬워요. 정답은 '+data.correctAnswer+'입니다.':'시간 안에 답하지 못했어요.')+' '+data.explanation);
    return;
  }
  if(data.type==='PVP_END'){
    if(!activeStudentProfile||activeStudentProfile.pvpRewardedMatches.includes(data.matchId))return;
    pvpMarkTicketSpent(data.matchId);
    activeStudentProfile.pvpRewardedMatches.push(data.matchId);activeStudentProfile.pvpRewardedMatches=activeStudentProfile.pvpRewardedMatches.slice(-100);
    if(activeStudentProfile.pvpActiveMatch===data.matchId)activeStudentProfile.pvpActiveMatch='';
    if(data.refund){activeStudentProfile.pvpTickets++;pvpNotice('레이드가 시작되어 대전이 중단됐어요. 대전권을 돌려드렸어요.');}
    else{myStudentXP+=data.xp;pvpNotice((data.winner<0?'무승부':data.winner===data.seat?'승리!':'패배!')+' +'+data.xp+' XP. '+(data.reason||''));}
    saveStudentProfile();sendStudentPresence();updateStudentHeaderStats();renderStudentPvpStatus();
    if(studentPvpMatch?.id===data.matchId){
      studentPvpMatch=null;studentPvpRound=null;pvpClearPending();pvpStopClock();
      document.getElementById('studentPvpTimer').textContent='대전 종료';
      document.getElementById('studentPvpSubmit').disabled=true;document.getElementById('studentPvpReturn').hidden=false;
      document.getElementById('studentPvpBox').scrollIntoView?.({block:'start'});
    }
    return;
  }
}
const adventureStudentPvp=handleStudentIncomingData;
handleStudentIncomingData=function(data){
  if(!data)return;
  if(data.type?.startsWith('PVP_')){studentPvpIncoming(data);return;}
  adventureStudentPvp(data);
  if(data.type==='RAID_START'&&isStudentInRaid)document.getElementById('studentPvpBox').style.display='none';
  if(data.type==='RAID_END'){
    studentTrainingRaidId='';
    document.getElementById('studentReturnRaid').hidden=true;
  }
  if(data.type==='JOIN_ACK')renderStudentPvpStatus();
};
const adventureStartRaidPvp=startRaidBattle;
startRaidBattle=function(){
  for(const invite of [...pvpInvites.keys()])pvpCloseInvite(invite,'레이드가 시작되어 대전 신청이 취소됐어요.');
  for(const match of [...pvpMatches.values()])pvpFinish(match,'',true);
  adventureStartRaidPvp();
};

// A separate student canvas keeps handwritten work on the student's device.
let studentMemoStrokes=[];
let studentMemoCurrent=null;
let studentMemoTool='pen';
let studentMemoInitialized=false;
let studentMemoPos=null;
let studentMemoDrag=null;
let studentMemoExpanded=false;
function clampStudentMemoPosition(left,top){
  const dialog=document.getElementById('studentMemoDialog');
  const rect=dialog?.getBoundingClientRect?.()||{width:560,height:480};
  const width=rect.width||560;
  const minVisible=Math.min(180,Math.max(80,width*0.35));
  return {
    left:Math.round(Math.max(minVisible-width,Math.min(window.innerWidth-minVisible,left))),
    top:Math.round(Math.max(8,Math.min(Math.max(8,window.innerHeight-64),top)))
  };
}
function applyStudentMemoPosition(left,top){
  const dialog=document.getElementById('studentMemoDialog');
  if(!dialog)return;
  const clamped=clampStudentMemoPosition(left,top);
  studentMemoPos=clamped;
  dialog.style.left=clamped.left+'px';
  dialog.style.top=clamped.top+'px';
  dialog.style.bottom='auto';
}
function resetStudentMemoPosition(){
  const dialog=document.getElementById('studentMemoDialog');
  studentMemoPos=null;
  if(!dialog)return;
  dialog.style.left='';
  dialog.style.top='';
  dialog.style.bottom='';
}
function toggleStudentMemoSize(){
  const dialog=document.getElementById('studentMemoDialog');
  const btn=document.getElementById('studentMemoSizeBtn');
  studentMemoExpanded=!studentMemoExpanded;
  if(dialog){
    if(studentMemoExpanded)dialog.classList.add('expanded');
    else dialog.classList.remove('expanded');
  }
  if(btn){
    btn.setAttribute('aria-pressed',String(studentMemoExpanded));
    btn.textContent=studentMemoExpanded?'🗗 기본 크기':'⛶ 더 크게';
  }
  if(studentMemoPos)applyStudentMemoPosition(studentMemoPos.left,studentMemoPos.top);
  requestAnimationFrame(studentMemoResize);
}
function studentMemoResize(){
  const canvas=document.getElementById('studentMemoCanvas');
  const rect=canvas.getBoundingClientRect();
  if(!rect.width||!rect.height)return;
  const scale=Math.min(window.devicePixelRatio||1,2);
  canvas.width=Math.round(rect.width*scale);canvas.height=Math.round(rect.height*scale);
  const ctx=canvas.getContext('2d');ctx.setTransform(scale,0,0,scale,0,0);
  studentMemoDraw();
}
function studentMemoDraw(){
  const canvas=document.getElementById('studentMemoCanvas'),ctx=canvas.getContext('2d');
  const rect=canvas.getBoundingClientRect();
  if(!rect.width||!rect.height)return;
  ctx.clearRect(0,0,rect.width,rect.height);
  for(const stroke of studentMemoStrokes.concat(studentMemoCurrent?[studentMemoCurrent]:[])){
    if(!stroke.points.length)continue;
    ctx.globalCompositeOperation=stroke.tool==='eraser'?'destination-out':'source-over';
    ctx.strokeStyle=stroke.tool==='eraser'?'#000':'#facc15';
    ctx.fillStyle=ctx.strokeStyle;ctx.lineWidth=stroke.tool==='eraser'?25:4;
    ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();
    const first=stroke.points[0];ctx.moveTo(first.x*rect.width,first.y*rect.height);
    for(const point of stroke.points.slice(1))ctx.lineTo(point.x*rect.width,point.y*rect.height);
    if(stroke.points.length===1){ctx.beginPath();ctx.arc(first.x*rect.width,first.y*rect.height,ctx.lineWidth/2,0,Math.PI*2);ctx.fill();}
    else ctx.stroke();
  }
  ctx.globalCompositeOperation='source-over';
}
function studentMemoPoint(event){
  const rect=event.currentTarget.getBoundingClientRect();
  return {x:Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width)),y:Math.max(0,Math.min(1,(event.clientY-rect.top)/rect.height))};
}
function initStudentMemo(){
  if(studentMemoInitialized)return;
  studentMemoInitialized=true;
  const canvas=document.getElementById('studentMemoCanvas');
  canvas.addEventListener('pointerdown',event=>{event.preventDefault();canvas.setPointerCapture?.(event.pointerId);studentMemoCurrent={tool:studentMemoTool,points:[studentMemoPoint(event)]};studentMemoDraw();});
  canvas.addEventListener('pointermove',event=>{if(!studentMemoCurrent)return;event.preventDefault();studentMemoCurrent.points.push(studentMemoPoint(event));studentMemoDraw();});
  const finish=()=>{if(studentMemoCurrent){studentMemoStrokes.push(studentMemoCurrent);studentMemoCurrent=null;}};
  canvas.addEventListener('pointerup',finish);canvas.addEventListener('pointercancel',finish);
  const handle=document.getElementById('studentMemoDragHandle');
  const dialog=document.getElementById('studentMemoDialog');
  if(handle&&dialog){
    handle.addEventListener('pointerdown',event=>{
      if(event.target?.closest?.('button'))return;
      event.preventDefault();
      const rect=dialog.getBoundingClientRect();
      studentMemoDrag={pointerId:event.pointerId,offsetX:event.clientX-rect.left,offsetY:event.clientY-rect.top};
      dialog.classList.add('dragging');
      handle.setPointerCapture?.(event.pointerId);
    });
    handle.addEventListener('pointermove',event=>{
      if(!studentMemoDrag||event.pointerId!==studentMemoDrag.pointerId)return;
      event.preventDefault();
      applyStudentMemoPosition(event.clientX-studentMemoDrag.offsetX,event.clientY-studentMemoDrag.offsetY);
    });
    const finishDrag=event=>{
      if(!studentMemoDrag||(event.pointerId!==undefined&&event.pointerId!==studentMemoDrag.pointerId))return;
      studentMemoDrag=null;
      dialog.classList.remove('dragging');
      try{handle.releasePointerCapture?.(event.pointerId);}catch(_){}
    };
    handle.addEventListener('pointerup',finishDrag);
    handle.addEventListener('pointercancel',finishDrag);
    handle.addEventListener('dblclick',event=>{
      if(event.target?.closest?.('button'))return;
      resetStudentMemoPosition();
      requestAnimationFrame(studentMemoResize);
    });
  }
  window.addEventListener('resize',()=>{if(document.getElementById('studentMemoOverlay')?.hidden===false){if(studentMemoPos)applyStudentMemoPosition(studentMemoPos.left,studentMemoPos.top);studentMemoResize();}});
}
function openStudentMemo(){
  const quiz=studentPvpMatch&&studentPvpRound?.stem?studentPvpRound:isStudentInRaid?currentRaidQuiz:currentSoloQuiz;
  const stem=studentPvpMatch&&studentPvpRound?.stem?studentPvpRound.stem:isStudentInRaid?document.getElementById('studentRaidQuestion').textContent:currentSoloQuiz?.stem;
  const choices=quiz?.kind!=='guided'&&Array.isArray(quiz?.choices)?quiz.choices.map((choice,index)=>(index+1)+'. '+choice).join('\n'):'';
  document.getElementById('studentMemoProblem').textContent=[stem,choices].filter(Boolean).join('\n')||'모눈에 세로셈과 소수점 위치를 적어 보세요.';
  document.getElementById('studentMemoOverlay').hidden=false;
  initStudentMemo();
  if(studentMemoPos)applyStudentMemoPosition(studentMemoPos.left,studentMemoPos.top);
  requestAnimationFrame(studentMemoResize);
}
function closeStudentMemo(){document.getElementById('studentMemoOverlay').hidden=true;}
function setStudentMemoTool(tool){
  studentMemoTool=tool==='eraser'?'eraser':'pen';
  document.getElementById('studentMemoPen').setAttribute('aria-pressed',String(studentMemoTool==='pen'));
  document.getElementById('studentMemoEraser').setAttribute('aria-pressed',String(studentMemoTool==='eraser'));
}
function undoStudentMemo(){studentMemoStrokes.pop();studentMemoDraw();}
function clearStudentMemo(){studentMemoStrokes=[];studentMemoCurrent=null;studentMemoDraw();}

window.addEventListener('pointerdown',()=>{
  if(new URLSearchParams(location.search).get('role')==='student')sound.init();
},{passive:true});
