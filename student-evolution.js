/* 학생 진화 시스템 (2026-12).
   - 게임에 들어 있는 포켓몬끼리만 진화가 이어진다. 빠진 단계는 건너뛴다(예: 파이리 → 리자몽).
   - 조건: 강화 +10 이상(두 번째 진화, 즉 중간 단계 → 최종 단계는 +20 이상) + 지금 단원 문제 3개 연속 정답.
   - 결과: 진화한 포켓몬을 새로 얻고, 원래 포켓몬은 그대로 남는다. 강화 단계는 진화한 포켓몬이 이어받고
     원래 포켓몬의 강화는 0이 된다. 이로치는 이로치로 진화한다.
   - 전설 포켓몬(레이드 보스)과 선생님 보상 포켓몬(뮤)은 진화하지 않는다. */
const STUDENT_EVOLUTION_STREAK = 3;
const STUDENT_EVOLUTION_POWER = 10;
const STUDENT_EVOLUTION_FINAL_POWER = 20;
const STUDENT_EVOLUTION_LINKS = (() => {
  const raw = {
    1: [3], 4: [6], 7: [9], 16: [18], 25: [26], 58: [59], 81: [82],
    92: [93], 93: [94], 133: [134, 135, 136, 196, 197, 470, 471, 700],
    147: [148], 148: [149], 246: [247], 247: [248], 280: [281], 281: [282, 475],
    349: [350], 371: [372], 372: [373], 443: [444], 444: [445], 656: [657], 657: [658]
  };
  const blocked = new Set(RAID_BOSSES.map(boss => boss.bossId).concat((typeof TEACHER_REWARD_POKEMON !== 'undefined' ? TEACHER_REWARD_POKEMON : []).map(p => p.id)));
  const links = {};
  for (const [from, targets] of Object.entries(raw)) {
    const id = Number(from);
    if (!adventureCatalog.has(id) || blocked.has(id)) continue;
    const valid = targets.filter(to => adventureCatalog.has(to) && !blocked.has(to));
    if (valid.length) links[id] = valid;
  }
  return links;
})();
const STUDENT_EVOLUTION_PREVIOUS = new Map(Object.entries(STUDENT_EVOLUTION_LINKS).flatMap(([from, targets]) => targets.map(to => [to, Number(from)])));
let studentEvolutionSession = null;
let studentEvolutionTimer = 0;

function studentEvolutionTargets(id) { return STUDENT_EVOLUTION_LINKS[id] || []; }
// 중간 단계(앞 단계가 게임에 있는 포켓몬)에서 최종 단계로 가는 진화는 +20이 필요하다.
function studentEvolutionRequiredPower(id) { return STUDENT_EVOLUTION_PREVIOUS.has(id) ? STUDENT_EVOLUTION_FINAL_POWER : STUDENT_EVOLUTION_POWER; }
function studentPokemonPower(id) { return Math.max(0, Math.min(MAX_POKEMON_POWER, Math.floor(Number(activeStudentProfile?.power?.[id]) || 0))); }
function studentEvolutionReady(id) {
  return !!(activeStudentProfile && studentCaughtList.includes(id) && studentEvolutionTargets(id).length && studentPokemonPower(id) >= studentEvolutionRequiredPower(id));
}
function koreanLastSyllable(word) { const code = String(word || '').trim().slice(-1).charCodeAt(0); return code >= 0xac00 && code <= 0xd7a3 ? code - 0xac00 : -1; }
function koreanSubject(word) { const s = koreanLastSyllable(word); return word + (s >= 0 && s % 28 ? '이' : '가'); }
function koreanToward(word) { const s = koreanLastSyllable(word); return word + (s >= 0 && s % 28 && s % 28 !== 8 ? '으로' : '로'); }
function studentPokemonName(id) { return adventureCatalog.get(id)?.name || '포켓몬'; }
function studentEvolutionControlsHtml(id, place = 'collection') {
  const targets = studentEvolutionTargets(id);
  if (!targets.length || !studentCaughtList.includes(id)) return '';
  const need = studentEvolutionRequiredPower(id), power = studentPokemonPower(id), ready = power >= need;
  const names = targets.length > 1 ? targets.length + '갈래 중 선택' : studentPokemonName(targets[0]);
  return '<div class="student-evolution-controls' + (place === 'dex' ? ' in-dex' : '') + '">' +
    (ready ? '<span class="evolution-ready-badge">✨ 진화 가능</span>' : '') +
    '<button type="button" class="evolution-button" onclick="openStudentEvolution(' + id + ')"' + (ready ? '' : ' disabled') + '>🧬 진화하기 → ' + escapeClassroomText(names) +
    '</button><small class="evolution-need">' + (ready ? '단원 문제 ' + STUDENT_EVOLUTION_STREAK + '개 연속 정답이면 진화해요' : '강화 +' + need + ' 필요 · 지금 +' + power) + '</small></div>';
}

function studentEvolutionDialog() { return document.getElementById('studentEvolutionDialog'); }
function showStudentEvolutionDialog() {
  const dialog = studentEvolutionDialog();
  if (!dialog) return;
  if (!dialog.dataset?.evolutionBound && typeof dialog.addEventListener === 'function') {
    dialog.addEventListener('close', () => { if (dialog.open) return; finishStudentEvolutionCutscene(); studentEvolutionSession = null; });
    if (dialog.dataset) dialog.dataset.evolutionBound = '1';
  }
  if (typeof dialog.showModal === 'function') { if (!dialog.open) dialog.showModal(); }
  else dialog.open = true;
}
function closeStudentEvolution() {
  finishStudentEvolutionCutscene();
  studentEvolutionSession = null;
  const dialog = studentEvolutionDialog();
  if (!dialog) return;
  if (typeof dialog.close === 'function') { if (dialog.open) dialog.close(); }
  else dialog.open = false;
}
function openStudentEvolution(id) {
  if (!studentEvolutionReady(id)) return false;
  if (isStudentInRaid || (typeof studentPvpMatch !== 'undefined' && studentPvpMatch)) { alert('레이드나 친구 대전이 끝난 뒤 진화할 수 있어요.'); return false; }
  const targets = studentEvolutionTargets(id);
  studentEvolutionSession = {fromId: id, toId: targets.length === 1 ? targets[0] : 0, streak: 0, quiz: null, choice: -1, locked: false, evidence: [], done: false};
  if (studentEvolutionSession.toId) nextStudentEvolutionQuiz();
  showStudentEvolutionDialog();
  renderStudentEvolution();
  playStudentPokemonVoice('어라...? ' + studentPokemonName(id) + '의 모습이...!');
  return true;
}
function chooseStudentEvolutionTarget(toId) {
  const session = studentEvolutionSession;
  if (!session || session.done || !studentEvolutionTargets(session.fromId).includes(toId)) return;
  session.toId = toId; session.streak = 0; session.evidence = [];
  nextStudentEvolutionQuiz(); renderStudentEvolution();
}
function nextStudentEvolutionQuiz() {
  const session = studentEvolutionSession;
  if (!session) return;
  // 오답 복습 중이어도 진화 퀴즈는 지금 단원의 문제에서 낸다.
  const reviewing = typeof learningReviewMode !== 'undefined' && learningReviewMode;
  if (reviewing) learningReviewMode = false;
  try { session.quiz = nextSoloQuiz(studentCurrentStageId); }
  finally { if (reviewing) learningReviewMode = true; }
  session.choice = -1; session.locked = false;
}
function renderStudentEvolution() {
  const session = studentEvolutionSession;
  if (!session) return;
  const fromName = studentPokemonName(session.fromId), shiny = !!activeStudentProfile?.shinyCaught?.includes(session.fromId);
  document.getElementById('studentEvolutionTitle').textContent = '✨ ' + (shiny ? '이로치 ' : '') + fromName + ' 진화 도전';
  const img = document.getElementById('studentEvolutionImg');
  if (!session.done) { img.src = studentArtworkUrl(session.fromId); img.alt = fromName; img.className = 'student-evolution-img'; }
  const targetBox = document.getElementById('studentEvolutionTargets'), quizBox = document.getElementById('studentEvolutionQuiz');
  if (session.done) { targetBox.innerHTML = ''; quizBox.hidden = true; return; }
  const targets = studentEvolutionTargets(session.fromId);
  if (!session.toId) {
    document.getElementById('studentEvolutionStatus').textContent = fromName + '은(는) 여러 모습으로 진화할 수 있어요. 진화할 모습을 골라 주세요.';
    targetBox.innerHTML = targets.map(to => '<button type="button" class="evolution-target" onclick="chooseStudentEvolutionTarget(' + to + ')"><img src="' + getPokemonArtworkUrl(to, shiny) + '" alt="" loading="lazy"><strong>' + escapeClassroomText(studentPokemonName(to)) + '</strong><small>' + escapeClassroomText(adventureCatalog.get(to)?.type || '') + '</small></button>').join('');
    quizBox.hidden = true;
    return;
  }
  targetBox.innerHTML = targets.length > 1 ? '<button type="button" class="adventure-button evolution-change-target" onclick="studentEvolutionSession.toId=0;renderStudentEvolution()">↩ 다른 모습 고르기</button>' : '';
  document.getElementById('studentEvolutionStatus').textContent = fromName + ' → ' + studentPokemonName(session.toId) + ' · 지금 단원 문제 ' + STUDENT_EVOLUTION_STREAK + '개를 연속으로 맞히면 진화해요!';
  quizBox.hidden = false;
  document.getElementById('studentEvolutionStreak').textContent = '🔥 연속 정답 ' + session.streak + ' / ' + STUDENT_EVOLUTION_STREAK + ' · 틀리면 처음부터 다시 도전';
  const quiz = session.quiz;
  document.getElementById('studentEvolutionQuestion').textContent = (quiz?.kind === 'guided' && quiz.formula ? quiz.formula + ' · ' : '') + (quiz?.stem || '');
  if (quiz && !(session.locked && quiz.kind === 'guided')) renderReasonOptions('studentEvolutionOptions', quiz, session.choice, 'chooseStudentEvolutionOption', session.locked);
  if (session.locked && quiz?.kind !== 'guided') [...(document.getElementById('studentEvolutionOptions').children || [])].forEach((button, index) => {
    const cls = index === quiz.correct ? 'correct' : index === session.choice ? 'incorrect' : '';
    if (cls) button.classList.add(cls);
  });
  if (!session.locked) document.getElementById('studentEvolutionFeedback').textContent = '';
  document.getElementById('studentEvolutionSubmit').textContent = session.locked ? (session.streak ? '다음 문제 →' : '다시 도전 →') : '정답 확인';
}
function chooseStudentEvolutionOption(index) {
  const session = studentEvolutionSession;
  if (!session?.quiz || session.locked || session.done || session.quiz.kind === 'guided' || index < 0 || index >= session.quiz.choices.length) return;
  session.choice = index;
  renderReasonOptions('studentEvolutionOptions', session.quiz, index, 'chooseStudentEvolutionOption');
}
function submitStudentEvolutionAnswer() {
  const session = studentEvolutionSession;
  if (!session || session.done || !session.toId || !session.quiz) return;
  if (session.locked) { nextStudentEvolutionQuiz(); renderStudentEvolution(); return; }
  const quiz = session.quiz, feedback = document.getElementById('studentEvolutionFeedback');
  let correct;
  if (quiz.kind === 'guided') { correct = assessGuidedPractice('studentEvolutionOptions', quiz); if (correct === null) return; }
  else {
    if (session.choice < 0) { feedback.textContent = '답을 하나 골라 주세요!'; return; }
    correct = session.choice === quiz.correct;
  }
  session.locked = true;
  if (correct) {
    sound.playCatchSuccess?.();
    session.streak++;
    session.evidence.push({stem: quiz.stem, answer: quiz.completedAnswer || quiz.choices?.[quiz.correct] || '', explanation: quiz.explanation || ''});
    if (session.streak >= STUDENT_EVOLUTION_STREAK) { performStudentEvolution(session.fromId, session.toId, session.evidence); return; }
    feedback.textContent = '✓ 정답! 연속 ' + session.streak + ' / ' + STUDENT_EVOLUTION_STREAK + '. ' + (quiz.explanation || '');
  } else {
    sound.playError?.();
    session.streak = 0; session.evidence = [];
    feedback.textContent = '아쉬워요! 연속 정답이 0부터 다시 시작해요. ' + (quiz.explanation || '');
  }
  renderStudentEvolution();
}
// 진화를 실제로 적용한다. 조건을 다시 확인하고, 성공하면 결과를 돌려준다.
function performStudentEvolution(fromId, toId, evidence = []) {
  const profile = activeStudentProfile;
  if (!profile || !studentEvolutionReady(fromId) || !studentEvolutionTargets(fromId).includes(toId)) return null;
  const shiny = Array.isArray(profile.shinyCaught) && profile.shinyCaught.includes(fromId);
  const firstTime = !studentCaughtList.includes(toId);
  const fromPower = studentPokemonPower(fromId), toPower = studentPokemonPower(toId);
  recordPokemonCapture(toId);
  if (shiny) { if (!Array.isArray(profile.shinyCaught)) profile.shinyCaught = []; if (!profile.shinyCaught.includes(toId)) profile.shinyCaught.push(toId); }
  profile.power[toId] = Math.min(MAX_POKEMON_POWER, Math.max(fromPower, toPower));
  profile.power[fromId] = 0;
  if (firstTime || !Array.isArray(profile.captureHistory[toId]) || !profile.captureHistory[toId].length) profile.captureHistory[toId] = evidence.slice(-STUDENT_EVOLUTION_STREAK);
  if (selectedStudentPokemon === fromId) selectedStudentPokemon = toId;
  if (studentFighter && [fromId, toId].includes(studentFighter.pokemonId)) studentFighter = null;
  profile.evolutions = (Array.isArray(profile.evolutions) ? profile.evolutions : []).concat({from: fromId, to: toId, shiny, at: Date.now()}).slice(-100);
  saveStudentProfile(); updateStudentHeaderStats(); sendStudentPresence();
  const result = {fromId, toId, shiny, power: profile.power[toId], firstTime,
    message: '🎉 ' + koreanSubject(studentPokemonName(fromId)) + ' ' + koreanToward((shiny ? '✨ 이로치 ' : '') + studentPokemonName(toId)) + ' 진화했다!'};
  if (studentEvolutionSession && studentEvolutionSession.fromId === fromId) { studentEvolutionSession.done = true; studentEvolutionSession.result = result; }
  playStudentEvolutionCutscene(result);
  if (document.getElementById('studentDexModal')?.hidden === false && typeof showStudentDexDetail === 'function') showStudentDexDetail(toId);
  return result;
}
function playStudentEvolutionCutscene(result) {
  if (!studentEvolutionSession) studentEvolutionSession = {fromId: result.fromId, toId: result.toId, streak: STUDENT_EVOLUTION_STREAK, done: true, result};
  showStudentEvolutionDialog();
  renderStudentEvolution();
  const img = document.getElementById('studentEvolutionImg');
  img.src = getPokemonArtworkUrl(result.fromId, result.shiny);
  document.getElementById('studentEvolutionStatus').textContent = '어라...? ' + studentPokemonName(result.fromId) + '의 모습이...!';
  sound.playEvolutionStart?.();
  const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  clearTimeout(studentEvolutionTimer);
  studentEvolutionSession.pendingResult = result;
  if (reduced) { finishStudentEvolutionCutscene(); return; }
  img.className = 'student-evolution-img evolving';
  studentEvolutionTimer = setTimeout(finishStudentEvolutionCutscene, 2600);
}
function finishStudentEvolutionCutscene() {
  const result = studentEvolutionSession?.pendingResult;
  if (!result) return;
  clearTimeout(studentEvolutionTimer);
  studentEvolutionSession.pendingResult = null;
  const img = document.getElementById('studentEvolutionImg');
  img.src = getPokemonArtworkUrl(result.toId, result.shiny);
  img.alt = studentPokemonName(result.toId);
  img.className = 'student-evolution-img evolved';
  document.getElementById('studentEvolutionStatus').textContent = result.message + ' 강화 +' + result.power + '을(를) 이어받았어요. 원래 포켓몬도 그대로 남아 있어요.';
  document.getElementById('studentEvolutionFeedback').textContent = '';
  sound.playEvolutionFanfare?.();
  playStudentPokemonVoice('축하합니다! ' + studentPokemonName(result.fromId) + '가 ' + studentPokemonName(result.toId) + '로 진화했습니다!');
  if (typeof classToast === 'function') classToast(result.message);
}
// 진화 창이 열려 있으면 숫자 키·Enter가 진화 퀴즈로 가게 한다.
const evolutionBaseChooseSolo = chooseStudentSoloOption;
chooseStudentSoloOption = function (index) {
  if (studentEvolutionSession && !studentEvolutionSession.done) { chooseStudentEvolutionOption(index); return; }
  evolutionBaseChooseSolo(index);
};
const evolutionBaseSendSolo = sendStudentSoloAnswer;
sendStudentSoloAnswer = function () {
  if (studentEvolutionSession) { if (!studentEvolutionSession.done) submitStudentEvolutionAnswer(); return; }
  evolutionBaseSendSolo();
};
const evolutionBaseSwitchProfile = switchStudentProfile;
switchStudentProfile = function () { closeStudentEvolution(); evolutionBaseSwitchProfile(); };
