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
  const dir = process.env.SAVE_ROOM_SHOTS;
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

    // 1) Teacher creates a live room
    const teacher = await context.newPage();
    track(teacher);
    await attachLiveRoomStub(teacher);
    await teacher.goto(base + '/index.html?hostIp=127.0.0.1', { waitUntil: 'domcontentloaded' });
    await teacher.click('#teacherHome .home-course-card button');
    await teacher.waitForFunction(() => document.getElementById('modalMultiplayer').style.display === 'flex' && hostReady);
    const roomCode = await teacher.evaluate(() => hostRoomCode);
    assert.match(roomCode, /^[12][0-9]{7}$/);

    // 2) Two students join the live room via room code (normal classroom mode, not class-code mode)
    const joinStudent = async (name, seedFn) => {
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

    const s1 = await joinStudent('1번 김민수', () => {
      loadStudentProfile('1번 김민수');
      recordPokemonCapture(25);
      recordPokemonCapture(4);
      activeStudentProfile.power[25] = 10;
      activeStudentProfile.power[4] = 5;
      selectedStudentPokemon = 25;
      saveStudentProfile();
    });
    const s2 = await joinStudent('2번 박서연', () => {
      loadStudentProfile('2번 박서연');
      recordPokemonCapture(7);
      selectedStudentPokemon = 7;
      saveStudentProfile();
    });

    await teacher.waitForFunction(() => connectedStudents.size === 2 && document.querySelectorAll('#connectedStudentChips .room-student-chip').length === 2);
    assert.equal(await teacher.locator('#roomManagerCount').textContent(), '2');
    const modalBox = await teacher.locator('#modalMultiplayer .modal-box').boundingBox();
    assert.ok(modalBox.y >= 0 && modalBox.y + modalBox.height <= 800, 'multiplayer modal still fits 800px height: ' + modalBox.height);
    await maybeShot(teacher, 'room-modal-1280x800.png');

    // 3) Click student 1 chip -> opens unified manager in room mode on student 1's detail
    await teacher.locator('#connectedStudentChips .room-student-chip', { hasText: '1번 김민수' }).click();
    await teacher.waitForFunction(() => !document.getElementById('classManagerPanel').hidden && teacherClass.mode === 'room');
    const detailText = await teacher.locator('#classManagerBody').textContent();
    assert.match(detailText, /1번 김민수/);
    assert.match(detailText, /피카츄.*강화 \+10/);
    assert.match(detailText, /파이리.*강화 \+5/);
    const firstOpt = await teacher.evaluate(() => {
      const opt = document.querySelector('#classRewardPokemon option');
      return { value: opt?.value, text: opt?.textContent };
    });
    assert.equal(firstOpt.value, '151');
    assert.match(firstOpt.text, /뮤.*선생님 특별 보상/);

    // 4) Gift Shiny Mew (151) to student 1 -> student receives immediately & teacher UI refreshes
    await teacher.check('#classRewardShiny');
    await teacher.click('.class-give[data-give="pokemon"]');
    await s1.waitForFunction(() => studentCaughtList.includes(151) && activeStudentProfile.shinyCaught.includes(151), null, { timeout: 10000 });
    assert.ok(await s1.locator('.class-sync-toast').count() >= 1);
    await teacher.waitForFunction(() => document.querySelector('#classManagerBody').textContent.includes('뮤 ✨'));
    await maybeShot(teacher, 'room-detail-1280x800.png');

    // 5) Delete Pikachu (25) while student 1 has its evolution dialog open -> deletes & closes dialog cleanly
    await s1.evaluate(() => openStudentEvolution(25));
    assert.equal(await s1.evaluate(() => document.getElementById('studentEvolutionDialog').open), true);
    await teacher.locator('.class-remove[data-id="25"]').click();
    await s1.waitForFunction(() => !studentCaughtList.includes(25) && !document.getElementById('studentEvolutionDialog').open, null, { timeout: 10000 });
    await teacher.waitForFunction(() => !document.querySelector('.class-remove[data-id="25"]'));
    assert.notEqual(await s1.evaluate(() => selectedStudentPokemon), 25, 'active partner switches away from deleted Pokemon');

    // 6) Idempotency & automatic retry on JOIN
    const beforeDupMew = await s1.evaluate(() => captureCount(151));
    await s1.evaluate(() => {
      const lastCmd = activeStudentProfile.appliedCmds.at(-1);
      handleStudentIncomingData({ type: 'ROOM_COMMANDS', cmds: [{ id: lastCmd, type: 'addPokemon', pokemonId: 151, shiny: true }] });
    });
    assert.equal(await s1.evaluate(() => captureCount(151)), beforeDupMew, 'replayed room command is idempotent');

    await teacher.evaluate(() => {
      const id = roomManager.selected;
      roomManager.cmds[id].push({ id: 'r-retry-ball', type: 'giveBall', ball: 'ultra', amount: 1, at: Date.now() });
    });
    await s1.evaluate(() => sendStudentPresence());
    await s1.waitForFunction(() => activeStudentProfile.raidBalls.ultra >= 1, null, { timeout: 10000 });
    await teacher.waitForFunction(() => (roomManager.cmds[roomManager.selected] || []).length === 0, null, { timeout: 10000 });

    // 7) Whole-room bulk gift -> both students receive Pokemon and XP
    await teacher.click('#classBack');
    await teacher.locator('.room-bulk-gift summary').click();
    await maybeShot(teacher, 'room-table-bulk-1280x800.png');
    await teacher.selectOption('#roomBulkPokemon', '25');
    await teacher.click('.room-bulk-give[data-give="pokemon"]');
    await s1.waitForFunction(() => studentCaughtList.includes(25), null, { timeout: 10000 });
    await s2.waitForFunction(() => studentCaughtList.includes(25), null, { timeout: 10000 });
    await teacher.fill('#roomBulkXp', '200');
    await teacher.click('.room-bulk-give[data-give="xp"]');
    await s1.waitForFunction(() => myStudentXP >= 200, null, { timeout: 10000 });
    await s2.waitForFunction(() => myStudentXP >= 200, null, { timeout: 10000 });

    // 8) Footer button access & responsive widths (1280x800, 1024x768, 390x844)
    await teacher.click('#classManagerClose');
    await teacher.evaluate(() => closeMultiplayerModal());
    await teacher.waitForFunction(() => document.getElementById('modalMultiplayer').style.display === 'none');
    await maybeShot(teacher, 'teacher-footer-1280x800.png');
    await teacher.click('#roomManagerOpen');
    await teacher.waitForFunction(() => !document.getElementById('classManagerPanel').hidden && teacherClass.mode === 'room');

    for (const [width, height] of [[1280, 800], [1024, 768], [390, 844]]) {
      await teacher.setViewportSize({ width, height });
      const overflow = await teacher.evaluate(() => {
        const box = document.querySelector('.class-manager-box');
        return box.scrollWidth > box.clientWidth + 1;
      });
      assert.equal(overflow, false, 'no horizontal overflow in room manager at ' + width + 'x' + height);
      if (width === 390) {
        await teacher.locator('.room-open').first().click();
        const detailOverflow = await teacher.evaluate(() => {
          const box = document.querySelector('.class-manager-box');
          return box.scrollWidth > box.clientWidth + 1;
        });
        assert.equal(detailOverflow, false, 'no horizontal overflow in room detail at 390x844');
        await maybeShot(teacher, 'room-detail-390x844.png');
        await teacher.click('#classBack');
      }
    }

    assert.deepEqual(errors, [], 'no page errors');
    console.log('PASS: live room student list, clickable chips, footer access, shiny Mew gift, live deletion with evolution teardown, idempotency/retry, whole-room bulk gift, and responsive widths verified');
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
