const { listenSafe } = require('./listen-safe.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require(path.join(
  process.env.CODEX_NODE_MODULES || path.join(os.homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules'),
  'playwright'
));
const { createServer } = require('../server.cjs');

const subs = [];
const matches = (filter, topic) => filter.endsWith('/#') ? topic.startsWith(filter.slice(0, -1)) : filter === topic;
function deliver(entry, topic, payload) {
  entry.page.evaluate(([id, t, p]) => window.__deliver && window.__deliver(id, t, p), [entry.id, topic, payload]).catch(() => {});
}

async function attachLiveRoomStub(page) {
  await page.exposeFunction('__mq', (op, id, ...args) => {
    if (op === 'sub') {
      subs.push({ page, id, filter: args[0] });
    } else if (op === 'drop') {
      for (let i = subs.length - 1; i >= 0; i--) if (subs[i].id === id) subs.splice(i, 1);
    } else if (op === 'pub') {
      const [topic, payload] = args;
      for (const entry of subs) {
        if (matches(entry.filter, topic)) setTimeout(() => deliver(entry, topic, payload), 5);
      }
    }
  });
  await page.route('**/*', route => route.request().url().startsWith('http://127.0.0.1') ? route.continue() : route.abort());
  await page.route('**/vendor/paho-mqtt-1.1.0.min.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      window.__clients={};
      window.Paho={
        Client:class{
          constructor(host,port,path,id){this.id=id;this.connected=false;window.__clients[id]=this;}
          connect(o){this.connected=true;setTimeout(()=>o.onSuccess&&o.onSuccess(),0);}
          subscribe(topic,o){window.__mq('sub',this.id,topic);setTimeout(()=>o&&o.onSuccess&&o.onSuccess(),0);}
          isConnected(){return this.connected;}
          disconnect(){this.connected=false;window.__mq('drop',this.id);}
          send(m){window.__mq('pub',this.id,m.destinationName,m.payloadString,!!m.retained);}
        },
        Message:class{constructor(text){this.payloadString=text;}}
      };
      window.__deliver=(id,topic,payload)=>{const c=window.__clients[id];if(c&&c.connected&&c.onMessageArrived)c.onMessageArrived({destinationName:topic,payloadString:payload});};
    `
  }));
}

async function maybeShot(page, name) {
  const dir = process.env.SAVE_ANTIGUESS_SHOTS;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, name) });
}

(async () => {
  const server = createServer();
  await listenSafe(server);
  const base = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  const errors = [];
  const track = page => {
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.accept());
  };

  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });

    // 1) 교사 방 개설
    const teacher = await context.newPage();
    track(teacher);
    await attachLiveRoomStub(teacher);
    await teacher.goto(base + '/index.html?hostIp=127.0.0.1', { waitUntil: 'domcontentloaded' });
    await teacher.click('#teacherHome .home-course-card button');
    await teacher.waitForFunction(() => document.getElementById('modalMultiplayer').style.display === 'flex' && hostReady);
    const roomCode = await teacher.evaluate(() => hostRoomCode);

    const joinStudent = async (name, seedFn = () => {}) => {
      const p = await context.newPage();
      track(p);
      await attachLiveRoomStub(p);
      await p.goto(base + '/index.html?role=student', { waitUntil: 'domcontentloaded' });
      await p.evaluate(seedFn);
      await p.fill('#studentJoinName', name);
      await p.fill('#studentJoinRoomCode', roomCode);
      await p.click('.join-path-room .btn-student-primary');
      await p.waitForFunction(() => document.getElementById('studentSoloBox').style.display === 'flex' && studentReady);
      if (await p.evaluate(() => !document.getElementById('studentGuideModal').hidden)) {
        await p.click('#studentGuideModal .student-guide-confirm');
      }
      return p;
    };

    // 2) 찍기 방지 ①: 읽기 잠금(2~3초) 동작 및 조기 클릭·Enter 차단
    const s1 = await joinStudent('1번 테스트');
    await s1.evaluate(() => {
      currentSoloQuiz = {
        id: 'ag-read-lock-1',
        stem: '짧은 읽기 잠금 테스트 문제입니다.',
        choices: ['첫 번째 생각', '두 번째 생각', '세 번째 생각', '네 번째 생각'],
        correct: 0,
        explanation: '첫 번째 생각이 맞아요.'
      };
      soloLockedQuizRef = null;
      renderStudentSoloGame();
    });
    assert.equal(await s1.locator('#studentSoloSubmit').isDisabled(), true, 'reading lock disables submit initially');
    assert.match(await s1.locator('#studentSoloSubmit').textContent(), /읽어 보세요/);
    await maybeShot(s1, 'student-read-lock.png');

    await s1.click('#studentSoloOptions .reason-option >> nth=0');
    await s1.locator('#studentSoloSubmit').click({ force: true });
    await s1.keyboard.press('Enter');
    assert.equal(await s1.evaluate(() => soloCaptureBusy), false, 'early click and Enter cannot submit during reading lock');
    assert.equal(await s1.evaluate(() => myStudentXP), 0);

    await s1.waitForFunction(() => !document.getElementById('studentSoloSubmit').disabled, null, { timeout: 5000 });
    assert.match(await s1.locator('#studentSoloSubmit').textContent(), /선택한 생각 확인하기/);
    await s1.click('#studentSoloSubmit');
    assert.equal(await s1.evaluate(() => myStudentXP), 30, 'correct answer after read lock grants +30 XP');
    assert.equal(await s1.evaluate(() => activeStudentProfile.captureSteps[STAGES_DATA[0].pokemons[studentCurrentPokeIdx].id]), 1, '1/2 capture step recorded');

    // 3) 찍기 방지 ①②: 오답 시 초록 정답 표시 숨김 + 포획 진행(1/2→0/2) 초기화 + 5초/8초 해설 쿨다운
    await s1.click('#studentSoloSubmit');
    await s1.evaluate(() => {
      currentSoloQuiz = {
        id: 'ag-wrong-cooldown-1',
        stem: '오답 쿨다운과 정답 숨김을 확인하는 문제입니다.',
        choices: ['정답 보기', '오답 보기', '세 번째 보기', '네 번째 보기'],
        correct: 0,
        explanation: '해설을 천천히 읽고 다시 생각해 보아요.'
      };
      soloLockedQuizRef = null;
      renderStudentSoloGame();
      soloReadUnlockAt = 0;
    });
    await s1.click('#studentSoloOptions .reason-option >> nth=1');
    await s1.evaluate(() => { updateSoloSubmitLockUI(); sendStudentSoloAnswer(); });

    const wrongState = await s1.evaluate(() => ({
      steps: activeStudentProfile.captureSteps[STAGES_DATA[0].pokemons[studentCurrentPokeIdx].id] || 0,
      feedback: document.getElementById('studentSoloFeedback').textContent,
      correctHighlighted: document.querySelectorAll('#studentSoloOptions .reason-option.correct').length,
      incorrectHighlighted: document.querySelectorAll('#studentSoloOptions .reason-option.incorrect').length,
      btnDisabled: document.getElementById('studentSoloSubmit').disabled,
      btnText: document.getElementById('studentSoloSubmit').textContent
    }));
    assert.equal(wrongState.steps, 0, 'wrong solo answer resets capture progress from 1/2 to 0/2');
    assert.match(wrongState.feedback, /0\/2로 초기화/);
    assert.equal(wrongState.correctHighlighted, 0, 'wrong answer does NOT highlight the green correct option');
    assert.equal(wrongState.incorrectHighlighted, 1, 'wrong answer highlights only chosen wrong option in red');
    assert.equal(wrongState.btnDisabled, true, 'wrong answer enforces explanation cooldown');
    assert.match(wrongState.btnText, /해설을 천천히 읽어 보세요 \([45]초\)/);
    await maybeShot(s1, 'student-wrong-cooldown.png');

    // 쿨다운 중 차시 탭 전환·Enter 차단 확인
    await s1.evaluate(() => selectStudentStage(2));
    assert.equal(await s1.evaluate(() => studentCurrentStageId), 1, 'stage switch blocked during wrong cooldown');
    await s1.keyboard.press('Enter');
    assert.equal(await s1.evaluate(() => soloCaptureBusy), true, 'Enter blocked during wrong cooldown');

    // 5초 쿨다운 해제 대기 -> 연속 2회 오답 시 8초 쿨다운 확인
    await s1.waitForFunction(() => !document.getElementById('studentSoloSubmit').disabled, null, { timeout: 8000 });
    await s1.click('#studentSoloSubmit');
    await s1.evaluate(() => {
      currentSoloQuiz = {
        id: 'ag-wrong-cooldown-2',
        stem: '연속 두 번째 오답 문제입니다.',
        choices: ['A', 'B', 'C', 'D'],
        correct: 0,
        explanation: '두 번째 해설입니다.'
      };
      soloLockedQuizRef = null;
      renderStudentSoloGame();
      soloReadUnlockAt = 0;
      chooseStudentSoloOption(2);
      updateSoloSubmitLockUI();
      sendStudentSoloAnswer();
    });
    assert.match(await s1.locator('#studentSoloSubmit').textContent(), /\([78]초\)/, 'consecutive wrong answers escalate cooldown to 8s');

    // 4) 찍기 방지 ③: 하루 같은 문제 2회 이상 맞히면 3번째부터 포획/연속볼 보상 제한
    await s1.evaluate(() => {
      clearSoloLockState();
      soloWrongStreak = 0;
      soloCaptureBusy = false;
      activeStudentProfile.soloStreak = 0;
      activeStudentProfile.captureSteps[19] = 0;
      studentCurrentStageId = 1;
      studentCurrentPokeIdx = 0;
    });
    const solveSameRepeatQuiz = async () => {
      await s1.evaluate(() => {
        currentSoloQuiz = {
          id: 'repeat-cap-q1',
          stem: '반복 풀이 보상 제한 검증 문제입니다.',
          choices: ['맞는 생각', '틀린 생각 1', '틀린 생각 2', '틀린 생각 3'],
          correct: 0,
          explanation: '맞는 생각의 이유입니다.'
        };
        soloLockedQuizRef = null;
        renderStudentSoloGame();
        soloReadUnlockAt = 0;
        chooseStudentSoloOption(0);
        updateSoloSubmitLockUI();
        sendStudentSoloAnswer();
      });
    };
    await solveSameRepeatQuiz();
    const xpAfter1 = await s1.evaluate(() => myStudentXP);
    assert.equal(await s1.evaluate(() => activeStudentProfile.captureSteps[19]), 1);
    assert.equal(await s1.evaluate(() => activeStudentProfile.soloStreak), 1);

    await solveSameRepeatQuiz();
    assert.equal(await s1.evaluate(() => captureCount(19)), 1, '2nd daily solve captures Pokemon');
    assert.equal(await s1.evaluate(() => activeStudentProfile.soloStreak), 2);
    const xpAfter2 = await s1.evaluate(() => myStudentXP);
    assert.equal(xpAfter2 - xpAfter1, 130, '2nd daily solve grants +30 + 100 capture XP');

    await solveSameRepeatQuiz();
    const after3 = await s1.evaluate(() => ({
      xp: myStudentXP,
      steps: activeStudentProfile.captureSteps[19] || 0,
      count: captureCount(19),
      streak: activeStudentProfile.soloStreak,
      feedback: document.getElementById('studentSoloFeedback').textContent
    }));
    assert.equal(after3.xp - xpAfter2, 5, '3rd+ same-day solve awards only +5 XP');
    assert.equal(after3.steps, 0, '3rd+ same-day solve does not increment captureSteps');
    assert.equal(after3.count, 1, '3rd+ same-day solve does not increment captureCount');
    assert.equal(after3.streak, 2, '3rd+ same-day solve does not inflate soloStreak');
    assert.match(after3.feedback, /이미 2번 맞힌 복습 문제/);

    // 5) 찍기 방지 ④ + 교사 화면 큰 찍기 의심 알림 + 오탐 방지 (빠른 우등 / 느린 오답)
    const sFastGood = await joinStudent('1번 빠른우등');
    for (let i = 0; i < 5; i++) {
      await sFastGood.evaluate(idx => {
        clearSoloLockState();
        soloCaptureBusy = false;
        currentSoloQuiz = { id: 'fg-' + idx, stem: '빠른 우등 문제 ' + idx, choices: ['1', '2', '3', '4'], correct: 0, explanation: '해설' };
        soloLockedQuizRef = null;
        renderStudentSoloGame();
        soloReadUnlockAt = 0;
        learningTimers.solo.at = Date.now() - 2200;
        chooseStudentSoloOption(0);
        updateSoloSubmitLockUI();
        sendStudentSoloAnswer();
      }, i);
    }

    const sSlowMiss = await joinStudent('2번 꼼꼼오답');
    for (let i = 0; i < 3; i++) {
      await sSlowMiss.evaluate(idx => {
        clearSoloLockState();
        soloCaptureBusy = false;
        currentSoloQuiz = { id: 'sm-' + idx, stem: '천천히 고민 오답 ' + idx, choices: ['1', '2', '3', '4'], correct: 0, explanation: '해설' };
        soloLockedQuizRef = null;
        renderStudentSoloGame();
        soloReadUnlockAt = 0;
        learningTimers.solo.at = Date.now() - 15000;
        chooseStudentSoloOption(1);
        updateSoloSubmitLockUI();
        sendStudentSoloAnswer();
      }, i);
    }

    await teacher.waitForFunction(() => connectedStudents.size >= 3 && [...connectedStudents.values()].filter(s => s.health?.total > 0).length >= 2, null, { timeout: 10000 });
    assert.equal(await teacher.evaluate(() => {
      const el = document.getElementById('teacherGuessingAlert');
      return !el || el.hidden;
    }), true, 'fast-accurate and slow-wrong students do NOT trigger false guessing alert');

    const sGuesser = await joinStudent('3번 찍기학생', () => {
      loadStudentProfile('3번 찍기학생');
      for (const id of [1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12, 16, 19, 25, 26, 37, 38, 39, 40, 60, 61, 62, 133, 134, 135]) recordPokemonCapture(id);
      selectedStudentPokemon = 25;
      saveStudentProfile();
    });
    for (let i = 0; i < 3; i++) {
      await sGuesser.evaluate(idx => {
        clearSoloLockState();
        soloCaptureBusy = false;
        currentSoloQuiz = { id: 'gu-' + idx, stem: '찍기 문제 ' + idx, choices: ['1', '2', '3', '4'], correct: 0, explanation: '해설' };
        soloLockedQuizRef = null;
        renderStudentSoloGame();
        soloReadUnlockAt = 0;
        learningTimers.solo.at = Date.now() - 2100;
        chooseStudentSoloOption(2);
        updateSoloSubmitLockUI();
        sendStudentSoloAnswer();
      }, i);
    }

    await teacher.waitForFunction(() => {
      const el = document.getElementById('teacherGuessingAlert');
      return el && !el.hidden && el.textContent.includes('3번 찍기학생');
    }, null, { timeout: 10000 });
    const alertBox = await teacher.locator('#teacherGuessingAlert').boundingBox();
    assert.ok(alertBox && alertBox.width >= 300 && alertBox.height >= 100, 'guessing alert renders prominently on teacher screen');
    assert.match(await teacher.locator('#teacherGuessingAlert').textContent(), /찍기 의심/);
    assert.match(await teacher.locator('#teacherGuessingAlert').textContent(), /빠른 오답 3회 연속/);
    assert.match(await teacher.locator('#connectedStudentChips .room-student-chip.is-suspect').textContent(), /3번 찍기학생/);
    assert.equal(await sGuesser.locator('#teacherGuessingAlert').count(), 0, 'teacher alert never renders on student pages');
    await maybeShot(teacher, 'teacher-guessing-alert-1280x800.png');

    // 알림에서 [학생 관리 열기] 클릭 -> 해당 학생 상세로 바로 이동 & 알림 닫힘
    await teacher.locator('#teacherGuessingAlert .tga-manage').click();
    await teacher.waitForFunction(() => !document.getElementById('classManagerPanel').hidden && teacherClass.mode === 'room' && document.getElementById('teacherGuessingAlert').hidden);
    const detailHealth = await teacher.locator('#classManagerBody').textContent();
    assert.match(detailHealth, /3번 찍기학생/);
    assert.match(detailHealth, /찍기 의심/);
    assert.match(detailHealth, /평균 .*초/);

    // 6) 선물 모달 배치 순서 (보상 보내기가 내 포켓몬 위) + 배경 클릭/스크롤 시 닫히지 않음 + 인터랙션 중 DOM 보호 + 포켓몬 검색
    const giftBeforeOwned = await teacher.evaluate(() => {
      const gift = document.querySelector('#classRewardPokemon').getBoundingClientRect();
      const grid = document.querySelector('.class-pokemon-grid').getBoundingClientRect();
      return gift.top < grid.top;
    });
    assert.equal(giftBeforeOwned, true, 'reward section sits above owned Pokemon grid so teachers need minimal scrolling');

    // 어두운 배경 클릭 및 박스 내부 -> 바깥 드래그가 창을 닫지 않음
    await teacher.mouse.click(5, 5);
    assert.equal(await teacher.evaluate(() => document.getElementById('classManagerPanel').hidden), false, 'clicking overlay backdrop does not accidentally close gift modal');
    const boxRect = await teacher.locator('.class-manager-box').boundingBox();
    await teacher.mouse.move(boxRect.x + 20, boxRect.y + 80);
    await teacher.mouse.down();
    await teacher.mouse.move(5, 5);
    await teacher.mouse.up();
    assert.equal(await teacher.evaluate(() => document.getElementById('classManagerPanel').hidden), false, 'dragging from inside modal to backdrop does not close modal');

    // 스크롤 & 포켓몬 <select> 조작 중 백그라운드 학생 업데이트가 와도 scrollTop 및 DOM 노드가 깨지지 않음
    await teacher.evaluate(() => {
      const body = document.getElementById('classManagerBody');
      body.scrollTop = 120;
      window.__savedSelectEl = document.getElementById('classRewardPokemon');
    });
    await teacher.focus('#classRewardPokemon');
    await sFastGood.evaluate(() => {
      clearSoloLockState();
      soloCaptureBusy = false;
      currentSoloQuiz = { id: 'fg-live-bg', stem: '실시간 백그라운드 문제', choices: ['1', '2', '3', '4'], correct: 0, explanation: '해설' };
      soloLockedQuizRef = null;
      renderStudentSoloGame();
      soloReadUnlockAt = 0;
      learningTimers.solo.at = Date.now() - 3200;
      chooseStudentSoloOption(0);
      updateSoloSubmitLockUI();
      sendStudentSoloAnswer();
      sendStudentPresence();
    });
    await teacher.waitForTimeout(500);
    const guardState = await teacher.evaluate(() => ({
      open: !document.getElementById('classManagerPanel').hidden,
      sameSelectDom: document.getElementById('classRewardPokemon') === window.__savedSelectEl,
      scrollTop: document.getElementById('classManagerBody').scrollTop,
      deferred: classManagerInteraction.deferred
    }));
    assert.equal(guardState.open, true);
    assert.equal(guardState.sameSelectDom, true, 'background student updates do not destroy active <select> while choosing a gift');
    assert.ok(guardState.scrollTop >= 100, 'scrollTop preserved while teacher is selecting a Pokemon: ' + guardState.scrollTop);
    assert.equal(guardState.deferred, true, 'background render was safely deferred until interaction finishes');

    // 포커스를 검색 입력창이 아닌 밖으로 빼면 지연된 갱신 반영
    await teacher.evaluate(() => document.getElementById('classRewardPokemon').blur());
    await teacher.waitForFunction(() => !classManagerInteraction.deferred, null, { timeout: 4000 });
    assert.equal(await teacher.evaluate(() => document.getElementById('classManagerPanel').hidden), false);

    // 포켓몬 이름 검색 + 미리보기 + 선물 지급
    await teacher.fill('#classRewardPokemonSearch', '리자몽');
    const searched = await teacher.evaluate(() => ({
      value: document.getElementById('classRewardPokemon').value,
      optCount: document.querySelectorAll('#classRewardPokemon option').length,
      previewText: document.getElementById('classRewardPokemonPreview').textContent
    }));
    assert.equal(searched.value, '6');
    assert.equal(searched.optCount, 1);
    assert.match(searched.previewText, /리자몽/);
    await maybeShot(teacher, 'teacher-gift-search-1280x800.png');

    await teacher.click('.class-give[data-give="pokemon"]');
    await sGuesser.waitForFunction(() => studentCaughtList.includes(6), null, { timeout: 10000 });

    await teacher.fill('#classRewardPokemonSearch', '');
    assert.equal(await teacher.evaluate(() => document.querySelector('#classRewardPokemon option')?.value), '151', 'clearing search restores Mew as top option');

    // 목록으로 돌아가 방 학생 관리 테이블의 평균·정답률·⚠ 찍기 의심 배지 확인
    await teacher.click('#classBack');
    const tableText = await teacher.locator('.class-table').textContent();
    assert.match(tableText, /3번 찍기학생.*찍기 의심/);
    assert.match(tableText, /평균 .*초 · 0%/);
    await maybeShot(teacher, 'teacher-room-manager-suspect-1280x800.png');

    // 7) 반응형 확인 (1280x800, 1024x768, 390x844) + 모바일 경고 배너 overflow 없음
    await teacher.evaluate(() => {
      const entry = teacherGuessingAlerts.values().next().value;
      if (entry) { entry.active = true; renderTeacherGuessingAlert(false); }
    });
    for (const [width, height] of [[1280, 800], [1024, 768], [390, 844]]) {
      await teacher.setViewportSize({ width, height });
      const overflow = await teacher.evaluate(() => {
        const box = document.querySelector('.class-manager-box');
        const body = document.getElementById('classManagerBody');
        const alertEl = document.getElementById('teacherGuessingAlert');
        return {
          box: box.scrollWidth > box.clientWidth + 1,
          body: body.scrollWidth > body.clientWidth + 1,
          alert: alertEl.scrollWidth > alertEl.clientWidth + 1 || alertEl.getBoundingClientRect().right > window.innerWidth + 1
        };
      });
      assert.deepEqual(overflow, { box: false, body: false, alert: false }, 'no horizontal overflow at ' + width + 'x' + height);
    }
    await maybeShot(teacher, 'teacher-room-mobile-390x844.png');

    // [확인] 버튼 동작
    await teacher.click('#teacherGuessingAlert .tga-ack');
    assert.equal(await teacher.evaluate(() => document.getElementById('teacherGuessingAlert').hidden), true);

    assert.deepEqual(errors, [], 'no page errors');
    console.log('PASS: anti-guessing lock/cooldown/hide-answer/reset/repeat-cap, false-positive checks, prominent teacher alert, backdrop & scroll-safe gift modal, Pokemon search, responsive layout');
  } finally {
    subs.length = 0;
    for (const ctx of browser.contexts()) for (const p of ctx.pages()) await p.close().catch(() => {});
    server.closeAllConnections?.();
    server.close();
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
