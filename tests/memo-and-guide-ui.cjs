const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {chromium}=require(path.join(process.env.CODEX_NODE_MODULES||path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules'),'playwright'));
const {createServer}=require('../server.cjs');

(async()=>{
  const server=createServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,channel:'msedge'});
  try {
    for(const [width,height] of [[1280,800],[800,1280],[390,844]]) {
      const page=await browser.newPage({viewport:{width,height},hasTouch:true});
      const errors=[];
      page.on('pageerror',err=>errors.push(err.message));
      await page.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
      await page.goto(base+'/index.html?role=student',{waitUntil:'domcontentloaded'});

      // Notice on join screen
      assert.equal(await page.locator('.student-join-notice').isVisible(),true);
      assert.match(await page.locator('.student-join-notice').textContent(),/1시간/);

      // Simulate student joining via JOIN_ACK into solo mode -> initial guide letter opens
      await page.evaluate(()=>{
        loadStudentProfile('안내장학생');
        studentCaughtList=[25,19];
        selectedStudentPokemon=25;
        saveStudentProfile();
        handleStudentIncomingData({type:'JOIN_ACK',state:{type:'RAID_END'},solved:false});
      });

      assert.equal(await page.locator('#studentGuideModal').isVisible(),true,'initial notice letter opens automatically');
      const guideText=await page.locator('#studentGuideModal').textContent();
      assert.match(guideText,/1시간/);
      assert.match(guideText,/오답 복습/);
      assert.match(guideText,/보스 레이드/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no horizontal overflow with guide');

      await page.getByRole('button',{name:/알겠어요! 모험 출발/}).click();
      assert.equal(await page.locator('#studentGuideModal').isVisible(),false);

      await page.getByRole('button',{name:/안내장/}).click();
      assert.equal(await page.locator('#studentGuideModal').isVisible(),true,'guide can be reopened from header');
      await page.getByRole('button',{name:'안내장 닫기'}).click();
      assert.equal(await page.locator('#studentGuideModal').isVisible(),false);

      // Solo wrong answer -> 1-hour countdown + expiration removes 1 Pokemon
      await page.evaluate(()=>{
        currentSoloQuiz={id:'ui-penalty-q1',stem:'테스트 오답 문제',choices:['가','나','다','라'],correct:0,explanation:'테스트 해설'};
        renderStudentSoloGame();
        chooseStudentSoloOption(1);
        sendStudentSoloAnswer();
      });
      assert.match(await page.locator('#studentSoloFeedback').textContent(),/1시간/);
      assert.match(await page.locator('#studentReviewButton').textContent(),/남음/);
      assert.match(await page.locator('#studentReviewStatus').textContent(),/사라져요/);

      await page.evaluate(()=>{
        activeStudentProfile.learningWrong[0].deadlineAt=Date.now()-1000;
        checkExpiredWrongReviews();
      });
      assert.equal(await page.evaluate(()=>studentCaughtList.length),1,'1 Pokemon removed after 1-hour deadline');
      assert.equal(await page.locator('#studentReviewPenaltyBanner').isVisible(),true);
      assert.match(await page.locator('#studentReviewPenaltyText').textContent(),/사라졌어요/);

      // Enlarged & draggable student memo
      await page.getByRole('button',{name:/학습 메모장/}).click();
      assert.equal(await page.locator('#studentMemoOverlay').isVisible(),true);
      const initialBox=await page.locator('#studentMemoDialog').boundingBox();
      if(width>=1280) assert.ok(initialBox.width>=600,'student memo width enlarged on desktop: '+initialBox.width);
      if(width<=390) assert.ok(initialBox.height>=480,'student memo height enlarged on mobile: '+initialBox.height);

      await page.locator('#studentMemoSizeBtn').click();
      const expandedBox=await page.locator('#studentMemoDialog').boundingBox();
      if(width>=1280) assert.ok(expandedBox.width>initialBox.width,'size toggle widens memo on desktop');
      else if(width<=390) assert.ok(expandedBox.height>initialBox.height,'size toggle heightens memo on mobile');
      await page.locator('#studentMemoSizeBtn').click();

      const beforeDrag=await page.locator('#studentMemoDialog').boundingBox();
      const handleBox=await page.locator('#studentMemoDragHandle').boundingBox();
      const sx=handleBox.x+handleBox.width/2, sy=handleBox.y+handleBox.height/2;
      const dx=width<=390?0:180, dy=width<=390?-120:70;
      await page.mouse.move(sx,sy);
      await page.mouse.down();
      await page.mouse.move(sx+dx,sy+dy,{steps:5});
      await page.mouse.up();
      const afterDrag=await page.locator('#studentMemoDialog').boundingBox();
      if(dx!==0) assert.ok(Math.abs(afterDrag.x-beforeDrag.x)>80,'student memo moved horizontally');
      if(dy!==0) assert.ok(Math.abs(afterDrag.y-beforeDrag.y)>40,'student memo moved vertically');

      // Drawing works after dragging memo
      const canvasBox=await page.locator('#studentMemoCanvas').boundingBox();
      await page.mouse.move(canvasBox.x+40,canvasBox.y+40);
      await page.mouse.down();
      await page.mouse.move(canvasBox.x+110,canvasBox.y+90,{steps:3});
      await page.mouse.up();
      assert.ok(await page.evaluate(()=>studentMemoStrokes.length>=1),'can draw on memo after dragging');

      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no horizontal overflow after memo');
      assert.deepEqual(errors,[],'no page errors on student viewport '+width+'x'+height);
      await page.close();
      console.log(`PASS ${width}x${height}: guide letter, 1-hour wrong review penalty, larger draggable memo`);
    }

    // Teacher scratchpad enlarged & draggable
    const teacher=await browser.newPage({viewport:{width:1280,height:800}});
    const teacherErrors=[];
    teacher.on('pageerror',err=>teacherErrors.push(err.message));
    await teacher.route('**/*',route=>route.request().url().startsWith(base)?route.continue():route.abort());
    await teacher.goto(base+'/index.html?hostIp=127.0.0.1',{waitUntil:'domcontentloaded'});
    await teacher.evaluate(()=>{
      showTeacherWorkspace();
      enterStage(1);
      openScratchpad();
    });
    assert.equal(await teacher.locator('#modalScratchpad').isVisible(),true);
    const padBefore=await teacher.locator('#scratchpadWindow').boundingBox();
    assert.ok(padBefore.width>=1000 && padBefore.height>=640,'teacher scratchpad enlarged: '+JSON.stringify(padBefore));
    const padHandle=await teacher.locator('#scratchpadDragHandle').boundingBox();
    const psx=padHandle.x+200, psy=padHandle.y+padHandle.height/2;
    await teacher.mouse.move(psx,psy);
    await teacher.mouse.down();
    await teacher.mouse.move(psx+140,psy+50,{steps:5});
    await teacher.mouse.up();
    const padAfter=await teacher.locator('#scratchpadWindow').boundingBox();
    assert.ok(Math.abs(padAfter.x-padBefore.x)>80,'teacher scratchpad moved horizontally');
    assert.ok(Math.abs(padAfter.y-padBefore.y)>20,'teacher scratchpad moved vertically');
    const voiceAudit=await teacher.evaluate(()=>({
      count:Object.keys(voice.lines||{}).length,
      kko:voice.resolveFile('야생의 꼬렛가 나타났다!'),
      gugu:voice.resolveFile('신난다! 구구을 잡았다!'),
      creditVisible:!document.getElementById('typecastCredit').hidden,
      hasSpeechFallback:VoiceEngine.prototype.speak.toString().includes('SpeechSynthesis')
    }));
    assert.equal(voiceAudit.count,130,'Typecast voice manifest loaded synchronously in browser');
    assert.equal(voiceAudit.kko,'fb80bda32cd84770.wav');
    assert.equal(voiceAudit.gugu,'49dc05a47a40a286.wav');
    assert.equal(voiceAudit.creditVisible,true);
    assert.equal(voiceAudit.hasSpeechFallback,false);
    assert.deepEqual(teacherErrors,[]);
    await teacher.close();
    console.log('PASS 1280x800: teacher scratchpad enlarged & draggable');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
