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

const retained = new Map();
const subs = [];
const matches = (filter, topic) => filter.endsWith('/#') ? topic.startsWith(filter.slice(0, -1)) : filter === topic;

function deliver(entry, topic, payload) {
  entry.page.evaluate(([id, t, p]) => window.__deliver && window.__deliver(id, t, p), [entry.id, topic, payload]).catch(() => {});
}

async function attachStub(page) {
  await page.exposeFunction('__mq', (op, id, ...args) => {
    if (op === 'sub') {
      const entry = { page, id, filter: args[0] };
      subs.push(entry);
      for (const [topic, payload] of retained) {
        if (matches(entry.filter, topic)) setTimeout(() => deliver(entry, topic, payload), 5);
      }
    } else if (op === 'drop') {
      for (let i = subs.length - 1; i >= 0; i--) if (subs[i].id === id) subs.splice(i, 1);
    } else if (op === 'pub') {
      const [topic, payload, keep] = args;
      if (keep) retained.set(topic, payload);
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

async function solveOneEvolutionQuiz(page, wrong = false) {
  const kind = await page.evaluate(() => studentEvolutionSession?.quiz?.kind || '');
  if (kind === 'guided') {
    await page.evaluate((makeWrong) => {
      const quiz = studentEvolutionSession.quiz;
      guidedMethod(quiz).fields.forEach((f, i) => {
        const value = String(makeWrong && i === 0 ? Number(f.answer) + 1 : f.answer);
        const cells = guidedFieldInputs('studentEvolutionOptions', i);
        cells.forEach((cell, digit) => { cell.value = cells.length === 1 ? value : (value[digit] ?? ''); });
      });
    }, wrong);
  } else {
    const idx = await page.evaluate((makeWrong) => {
      const q = studentEvolutionSession.quiz;
      return makeWrong ? (q.correct + 1) % q.choices.length : q.correct;
    }, wrong);
    await page.locator('#studentEvolutionOptions .reason-option').nth(idx).click();
  }
  await page.click('#studentEvolutionSubmit');
}

async function maybeShot(page, name) {
  const dir = process.env.SAVE_EVO_SCREENSHOTS;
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
    // 1) Teacher checks: 19 map Pokemon, 4 raid bosses, Arceus excluded from random, Mew first in teacher rewards
    const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 }, reducedMotion: 'reduce' });
    const teacher = await ctx.newPage();
    track(teacher);
    await attachStub(teacher);
    await teacher.goto(base + '/index.html', { waitUntil: 'domcontentloaded' });
    await teacher.waitForFunction(() => typeof STAGES_DATA !== 'undefined' && typeof RAID_BOSSES !== 'undefined');

    const catalogAudit = await teacher.evaluate(() => {
      const requiredMap = [148, 93, 281, 82, 26, 246, 247, 371, 372, 443, 444, 656, 657, 349, 196, 197, 470, 471, 700];
      const mapIds = new Set(STAGES_DATA.flatMap(s => s.pokemons.map(p => p.id)));
      const bossIds = RAID_BOSSES.map(b => b.bossId);
      const arceusIndex = RAID_BOSSES.findIndex(b => b.bossId === 493);
      const randomIndices = new Set(Array.from({ length: 1000 }, (_, i) => randomRaidBossIndex(i / 1000)));
      const invalidCpLinks = [];
      for (const [fromStr, targets] of Object.entries(STUDENT_EVOLUTION_LINKS)) {
        const from = Number(fromStr);
        for (const to of targets) {
          if (!(adventureCatalog.get(from).cp < adventureCatalog.get(to).cp)) invalidCpLinks.push([from, to]);
        }
      }
      return {
        missingMap: requiredMap.filter(id => !mapIds.has(id)),
        mewInMap: mapIds.has(151),
        mewInRaid: bossIds.includes(151),
        mewInCatalog: adventureCatalog.get(151)?.name || '',
        mewInDex: studentDexEntries.find(p => p.id === 151) || null,
        bossCount: RAID_BOSSES.length,
        missingBosses: [487, 383, 382, 493].filter(id => !bossIds.includes(id)),
        arceusIndex,
        arceusInRandom: randomIndices.has(arceusIndex),
        randomPoolSize: randomIndices.size,
        invalidCpLinks,
        mewCanEvolve: studentEvolutionTargets(151).length > 0,
        bossCanEvolve: bossIds.some(id => studentEvolutionTargets(id).length > 0)
      };
    });

    assert.deepEqual(catalogAudit.missingMap, [], 'all 19 evolution-family Pokemon added to stages');
    assert.equal(catalogAudit.mewInMap, false, 'Mew never spawns in stage maps');
    assert.equal(catalogAudit.mewInRaid, false, 'Mew never spawns as raid boss');
    assert.equal(catalogAudit.mewInCatalog, '뮤');
    assert.equal(catalogAudit.mewInDex?.stageId, 'TEACHER');
    assert.equal(catalogAudit.mewInDex?.stageTitle, '선생님 특별 보상');
    assert.equal(catalogAudit.bossCount, 10);
    assert.deepEqual(catalogAudit.missingBosses, [], 'all 4 legendary raid bosses added');
    assert.ok(catalogAudit.arceusIndex >= 0);
    assert.equal(catalogAudit.arceusInRandom, false, 'Arceus excluded from random raid selection');
    assert.equal(catalogAudit.randomPoolSize, 9, 'all 9 non-final bosses reachable via random selection');
    assert.deepEqual(catalogAudit.invalidCpLinks, [], 'every evolution increases CP');
    assert.equal(catalogAudit.mewCanEvolve, false, 'Mew does not evolve');
    assert.equal(catalogAudit.bossCanEvolve, false, 'Raid bosses do not evolve');

    // Teacher map view: verify boss dropdown (21 options) and direct Arceus selection
    await teacher.click('#teacherHome .home-course-card button');
    await teacher.waitForFunction(() => document.getElementById('viewMap').classList.contains('active'));
    await teacher.evaluate(() => closeMultiplayerModal());
    const bossChoiceOptions = await teacher.locator('#raidBossChoice option').count();
    assert.equal(bossChoiceOptions, 21, '1 random + 10 bosses (normal & shiny)');
    await teacher.selectOption('#raidBossChoice', String(catalogAudit.arceusIndex));
    await teacher.click('.raid-card');
    assert.equal(await teacher.evaluate(() => RAID_BOSSES[gameState.currentRaidBossIndex].bossId), 493, 'teacher can manually start Arceus raid');
    await teacher.click('#viewBattle button[onclick="showMapView()"]');
    await maybeShot(teacher, 'teacher-map-1024x768.png');

    // Teacher student manager: verify Mew is first in reward Pokemon dropdown
    await teacher.evaluate(() => {
      showTeacherHome();
      openClassManager();
      teacherClass.secrets = { code: 'EVOTEST', key: null, topic: 'evotest' };
      teacherClass.students.set('s1', { name: '1번 김진화', xp: 300, caught: [25], counts: { 25: 1 }, power: { 25: 5 }, shiny: [], at: Date.now() });
      teacherClass.selected = 's1';
      renderClassManager();
    });
    const firstRewardOption = await teacher.evaluate(() => {
      const opt = document.querySelector('#classRewardPokemon option');
      return { value: opt?.value, text: opt?.textContent };
    });
    assert.equal(firstRewardOption.value, '151');
    assert.match(firstRewardOption.text, /뮤.*선생님 특별 보상/);

    // 2) Student flow: Mew silhouette, teacher reward, disabled below threshold, quiz evolution, shiny, power transfer, branching
    const student = await ctx.newPage();
    track(student);
    await attachStub(student);
    await student.goto(base + '/index.html?role=student', { waitUntil: 'domcontentloaded' });
    await student.fill('#studentJoinName', '1번 김진화');
    await student.selectOption('#freeStudySubject', '사회');
    await student.click('#freeStudyStart');
    await student.waitForFunction(() => document.getElementById('studentSoloBox').style.display === 'flex');
    await student.click('#studentGuideModal .student-guide-confirm');
    await student.waitForFunction(() => document.getElementById('studentGuideModal').hidden);

    // Dex: Mew is silhouette ("선생님 특별 보상")
    await student.click('.student-dex-open');
    await student.waitForFunction(() => !document.getElementById('studentDexModal').hidden);
    const mewBefore = await student.evaluate(() => {
      const card = document.querySelector('#studentDexGrid button[onclick="showStudentDexDetail(151)"]');
      card.click();
      return {
        locked: card.classList.contains('locked'),
        cardText: card.textContent,
        detailText: document.getElementById('studentDexDetail').textContent
      };
    });
    assert.equal(mewBefore.locked, true, 'uncaught Mew renders as silhouette');
    assert.match(mewBefore.cardText, /선생님 특별 보상/);
    assert.match(mewBefore.cardText, /\?\?\?/);
    assert.match(mewBefore.detailText, /선생님 특별 보상으로만/);

    // Give Mew via teacher reward command -> appears caught, no evolution button
    await student.evaluate(() => {
      applyClassCommands([{ id: 'give-mew-1', type: 'addPokemon', pokemonId: 151 }]);
      showStudentDexDetail(151);
    });
    const mewAfter = await student.evaluate(() => {
      const card = document.querySelector('#studentDexGrid button[onclick="showStudentDexDetail(151)"]');
      const gridRect = document.getElementById('studentDexGrid').getBoundingClientRect();
      const detailRect = document.getElementById('studentDexDetail').getBoundingClientRect();
      return {
        caught: studentCaughtList.includes(151),
        locked: card.classList.contains('locked'),
        detailHasEvo: !!document.querySelector('#studentDexDetail .student-evolution-controls'),
        noOverlap: detailRect.top >= gridRect.bottom - 1
      };
    });
    assert.equal(mewAfter.caught, true);
    assert.equal(mewAfter.locked, false);
    assert.equal(mewAfter.detailHasEvo, false);
    assert.equal(mewAfter.noOverlap, true, 'dex detail panel does not overlap dex grid');
    await maybeShot(student, 'student-dex-mew-1024x768.png');
    await student.click('#studentDexModal .student-dex-heading button');

    // Below-threshold disabled: Pikachu(25) at +9, Haunter(93) at +19
    await student.evaluate(() => {
      recordPokemonCapture(25);
      recordPokemonCapture(93);
      activeStudentProfile.power[25] = 9;
      activeStudentProfile.power[93] = 19;
      selectedStudentPokemon = 25;
      saveStudentProfile();
      updateStudentHeaderStats();
    });
    const disabledCheck = await student.evaluate(() => {
      const evoBtns = [...document.querySelectorAll('#studentCollection .evolution-button')];
      const badges = document.querySelectorAll('#studentCollection .evolution-ready-badge');
      const opened = openStudentEvolution(25);
      showStudentDexDetail(25);
      const dexBtn = document.querySelector('#studentDexDetail .evolution-button');
      return {
        collectionCount: evoBtns.length,
        allDisabled: evoBtns.every(b => b.disabled),
        badgeCount: badges.length,
        opened,
        collectionText: document.getElementById('studentCollection').textContent,
        dexDisabled: !!dexBtn?.disabled
      };
    });
    assert.equal(disabledCheck.collectionCount, 2);
    assert.equal(disabledCheck.allDisabled, true, 'evolution buttons disabled below threshold');
    assert.equal(disabledCheck.badgeCount, 0);
    assert.equal(disabledCheck.opened, false);
    assert.match(disabledCheck.collectionText, /강화 \+10 필요 · 지금 \+9/);
    assert.match(disabledCheck.collectionText, /강화 \+20 필요 · 지금 \+19/);
    assert.equal(disabledCheck.dexDisabled, true);

    // Threshold met (+10) + shiny + wrong reset + 3-streak evolution (Pikachu 25 -> Raichu 26)
    await student.evaluate(() => {
      activeStudentProfile.power[25] = 10;
      activeStudentProfile.shinyCaught = [25];
      selectedStudentPokemon = 25;
      saveStudentProfile();
      updateStudentHeaderStats();
      document.getElementById('studentPokemonDialog').showModal();
    });
    await maybeShot(student, 'student-collection-ready-1024x768.png');

    await student.click('#studentCollection .evolution-button');
    await student.waitForFunction(() => document.getElementById('studentEvolutionDialog').open);

    // 2 correct, then 1 wrong -> resets streak
    await solveOneEvolutionQuiz(student, false);
    await student.click('#studentEvolutionSubmit');
    await solveOneEvolutionQuiz(student, false);
    await student.click('#studentEvolutionSubmit');
    assert.equal(await student.evaluate(() => studentEvolutionSession.streak), 2);
    await solveOneEvolutionQuiz(student, true);
    assert.equal(await student.evaluate(() => studentEvolutionSession.streak), 0, 'wrong quiz resets evolution streak to 0');
    assert.equal(await student.evaluate(() => studentCaughtList.includes(26)), false);
    await student.click('#studentEvolutionSubmit'); // 다시 도전 ->

    // 3 correct in a row -> evolves!
    await solveOneEvolutionQuiz(student, false);
    await student.click('#studentEvolutionSubmit');
    await solveOneEvolutionQuiz(student, false);
    await student.click('#studentEvolutionSubmit');
    await solveOneEvolutionQuiz(student, false);

    const pikaEvolved = await student.evaluate(() => ({
      done: studentEvolutionSession?.done,
      status: document.getElementById('studentEvolutionStatus').textContent,
      imgSrc: document.getElementById('studentEvolutionImg').src,
      has25: studentCaughtList.includes(25),
      has26: studentCaughtList.includes(26),
      power25: activeStudentProfile.power[25],
      power26: activeStudentProfile.power[26],
      shiny26: activeStudentProfile.shinyCaught.includes(26),
      selected: selectedStudentPokemon,
      raidTeamHtml: document.getElementById('studentRaidTeam').innerHTML,
      evoLog: activeStudentProfile.evolutions,
      quizHiddenDisplay: getComputedStyle(document.getElementById('studentEvolutionQuiz')).display
    }));
    assert.equal(pikaEvolved.done, true);
    assert.equal(pikaEvolved.quizHiddenDisplay, 'none', 'evolution quiz hides after evolution completes');
    assert.match(pikaEvolved.status, /피카츄.*라이츄.*진화했다/);
    assert.match(pikaEvolved.status, /강화 \+10/);
    assert.match(pikaEvolved.imgSrc, /shiny\/26\.png/);
    assert.equal(pikaEvolved.has25, true, 'original Pokemon remains in collection');
    assert.equal(pikaEvolved.has26, true, 'evolved Pokemon captured');
    assert.equal(pikaEvolved.power25, 0, 'original power reset to 0');
    assert.equal(pikaEvolved.power26, 10, 'power transferred to evolved Pokemon');
    assert.equal(pikaEvolved.shiny26, true, 'shiny status preserved on evolution');
    assert.equal(pikaEvolved.selected, 26, 'active partner updated to evolved Pokemon');
    assert.match(pikaEvolved.raidTeamHtml, /✨ 라이츄/);
    assert.ok(pikaEvolved.evoLog.some(e => e.from === 25 && e.to === 26 && e.shiny === true));

    await maybeShot(student, 'student-evolved-1024x768.png');
    await student.click('#studentEvolutionDialog .student-evolution-head button');
    await student.click('#studentPokemonDialog form button');

    // Reload persistence check (and old profile compatibility without evolutions field)
    await student.reload({ waitUntil: 'domcontentloaded' });
    await student.fill('#studentJoinName', '1번 김진화');
    await student.click('#freeStudyStart');
    await student.waitForFunction(() => document.getElementById('studentSoloBox').style.display === 'flex');
    if (await student.evaluate(() => !document.getElementById('studentGuideModal').hidden)) {
      await student.click('#studentGuideModal .student-guide-confirm');
    }
    const restored = await student.evaluate(() => ({
      has25: studentCaughtList.includes(25),
      has26: studentCaughtList.includes(26),
      power25: activeStudentProfile.power[25],
      power26: activeStudentProfile.power[26],
      shiny26: activeStudentProfile.shinyCaught.includes(26),
      evoCount: activeStudentProfile.evolutions?.length || 0
    }));
    assert.deepEqual(restored, { has25: true, has26: true, power25: 0, power26: 10, shiny26: true, evoCount: 1 });

    // Intermediate -> final (+20 required) using nativeMath (guided + choice)
    await student.evaluate(() => {
      changeFreeStudyCourse('math-6-2-2');
      activeStudentProfile.power[93] = 22;
      saveStudentProfile();
      updateStudentHeaderStats();
      openStudentEvolution(93);
    });
    await student.waitForFunction(() => document.getElementById('studentEvolutionDialog').open);
    await maybeShot(student, 'student-evo-guided-1024x768.png');
    await solveOneEvolutionQuiz(student, false);
    await student.click('#studentEvolutionSubmit');
    await solveOneEvolutionQuiz(student, false);
    await student.click('#studentEvolutionSubmit');
    await solveOneEvolutionQuiz(student, false);
    const haunterEvolved = await student.evaluate(() => ({
      has93: studentCaughtList.includes(93),
      has94: studentCaughtList.includes(94),
      power93: activeStudentProfile.power[93],
      power94: activeStudentProfile.power[94]
    }));
    assert.deepEqual(haunterEvolved, { has93: true, has94: true, power93: 0, power94: 22 }, 'intermediate-to-final evolution transfers +22 power');
    await student.click('#studentEvolutionDialog .student-evolution-head button');

    // Branching evolution: Eevee(133) 8 targets -> choose Sylveon(700), plus Kirlia(281) 2 targets
    await student.evaluate(() => {
      recordPokemonCapture(133);
      recordPokemonCapture(281);
      activeStudentProfile.power[133] = 10;
      activeStudentProfile.power[281] = 20;
      saveStudentProfile();
      updateStudentHeaderStats();
      openStudentEvolution(133);
    });
    const eeveeCount = await student.locator('#studentEvolutionTargets .evolution-target').count();
    assert.equal(eeveeCount, 8, 'Eevee offers all 8 evolution branches');
    assert.equal(await student.evaluate(() => getComputedStyle(document.getElementById('studentEvolutionQuiz')).display), 'none', 'evolution quiz hidden while selecting target branch');
    await maybeShot(student, 'student-evo-eevee-1024x768.png');
    await student.click('#studentEvolutionTargets button[onclick="chooseStudentEvolutionTarget(700)"]');
    await solveOneEvolutionQuiz(student, false);
    await student.click('#studentEvolutionSubmit');
    await solveOneEvolutionQuiz(student, false);
    await student.click('#studentEvolutionSubmit');
    await solveOneEvolutionQuiz(student, false);
    assert.equal(await student.evaluate(() => studentCaughtList.includes(700) && activeStudentProfile.power[700] === 10 && activeStudentProfile.power[133] === 0), true, 'Eevee evolves into chosen Sylveon');
    await student.click('#studentEvolutionDialog .student-evolution-head button');

    // Kirlia 2 branches + Escape from Dex does not close Dex underneath
    await student.click('.student-dex-open');
    await student.evaluate(() => showStudentDexDetail(281));
    await student.click('#studentDexDetail .evolution-button');
    assert.equal(await student.locator('#studentEvolutionTargets .evolution-target').count(), 2, 'Kirlia offers Gardevoir and Gallade');
    await student.keyboard.press('Escape');
    const afterEsc = await student.evaluate(() => ({
      evoOpen: document.getElementById('studentEvolutionDialog').open,
      dexHidden: document.getElementById('studentDexModal').hidden
    }));
    assert.deepEqual(afterEsc, { evoOpen: false, dexHidden: false }, 'Escape closes evolution dialog without closing Dex underneath');
    await student.click('#studentDexModal .student-dex-heading button');

    // Raid and PvP teardown closes evolution dialog cleanly
    await student.evaluate(() => openStudentEvolution(281));
    assert.equal(await student.evaluate(() => document.getElementById('studentEvolutionDialog').open), true);
    await student.evaluate(() => closeStudentOverlaysForRaid());
    assert.equal(await student.evaluate(() => !document.getElementById('studentEvolutionDialog').open && studentEvolutionSession === null), true, 'raid transition closes evolution dialog');

    await student.evaluate(() => {
      openStudentEvolution(281);
      studentPvpIncoming({
        type: 'PVP_START', matchId: 'evo-pvp-1', seat: 0,
        players: [
          { name: '1번 김진화', pokemonId: 26, shiny: true, cp: 1450, damage: 40, maxHp: 200 },
          { name: '2번 친구', pokemonId: 4, shiny: false, cp: 540, damage: 20, maxHp: 110 }
        ]
      });
    });
    assert.equal(await student.evaluate(() => !document.getElementById('studentEvolutionDialog').open && studentEvolutionSession === null), true, 'PvP start closes evolution dialog');
    await student.evaluate(() => { studentPvpMatch = null; activeStudentProfile.pvpActiveMatch = ''; returnFromStudentPvp(); });

    // 3) Responsive layout check at 1024x768 and 390x844 across all 6 stages and all evolution dialogs
    for (const [width, height] of [[1024, 768], [390, 844]]) {
      await student.setViewportSize({ width, height });
      for (const stageId of [1, 2, 3, 4, 5, 6]) {
        await student.evaluate((sid) => {
          selectStudentStage(sid);
          const menu = document.querySelector('.encounter-menu');
          if (menu) menu.open = true;
        }, stageId);
        const overflow = await student.evaluate(() => ({
          doc: document.documentElement.scrollWidth > window.innerWidth,
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth
        }));
        assert.equal(overflow.doc, false, `no horizontal overflow on stage ${stageId} at ${width}x${height} (${overflow.scrollW}>${overflow.innerW})`);
        if (width === 390 && stageId === 1) await maybeShot(student, 'student-stages-390x844.png');
      }
      await student.evaluate(() => { const menu = document.querySelector('.encounter-menu'); if (menu) menu.open = false; });

      await student.click('.student-dex-open');
      await student.evaluate(() => showStudentDexDetail(26));
      const dexCheck = await student.evaluate(() => {
        const g = document.getElementById('studentDexGrid').getBoundingClientRect();
        const d = document.getElementById('studentDexDetail').getBoundingClientRect();
        const modal = document.querySelector('#studentDexModal .student-dex-dialog');
        return {
          noOverlap: d.top >= g.bottom - 1,
          overflow: modal.scrollWidth > modal.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth
        };
      });
      assert.equal(dexCheck.noOverlap, true, `dex detail does not overlap grid at ${width}x${height}`);
      assert.equal(dexCheck.overflow, false, `no horizontal overflow in dex at ${width}x${height}`);
      await student.click('#studentDexModal .student-dex-heading button');

      await student.evaluate(() => document.getElementById('studentPokemonDialog').showModal());
      const colOverflow = await student.evaluate(() => {
        const d = document.getElementById('studentPokemonDialog');
        return d.scrollWidth > d.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth;
      });
      assert.equal(colOverflow, false, `no horizontal overflow in collection dialog at ${width}x${height}`);
      if (width === 390) await maybeShot(student, 'student-collection-390x844.png');
      await student.click('#studentPokemonDialog form button');

      await student.evaluate(() => openStudentEvolution(281));
      const branchOverflow = await student.evaluate(() => {
        const d = document.getElementById('studentEvolutionDialog');
        return d.scrollWidth > d.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth;
      });
      assert.equal(branchOverflow, false, `no overflow in evolution branch picker at ${width}x${height}`);
      await student.click('#studentEvolutionTargets button[onclick="chooseStudentEvolutionTarget(282)"]');
      const quizOverflow = await student.evaluate(() => {
        const d = document.getElementById('studentEvolutionDialog');
        return d.scrollWidth > d.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth;
      });
      assert.equal(quizOverflow, false, `no overflow in evolution quiz at ${width}x${height}`);
      if (width === 390) await maybeShot(student, 'student-evo-quiz-390x844.png');
      await student.click('#studentEvolutionDialog .student-evolution-head button');
    }

    assert.deepEqual(errors, [], 'no page errors');
    console.log('PASS: Mew teacher reward, 19 map Pokemon, 4 raid bosses (Arceus excluded from random), student evolution rules, branching, shiny/power transfer, and 1024x768 & 390x844 layouts verified');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
