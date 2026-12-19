const {listenSafe}=require('./listen-safe.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {chromium}=require(path.join(process.env.CODEX_NODE_MODULES||path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules'),'playwright'));
const {createServer}=require('../server.cjs');

(async()=>{
  const server=createServer();
  await listenSafe(server);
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

      // Titled stage tabs (e.g. Math 6-2 Unit 6) wrap cleanly without clipping or overlapping
      const stageTabsCheck=await page.evaluate(()=>{
        const unit6=readCourses().find(c=>c.id==='math-6-2-6');
        applyClassroomCourse(unit6);
        renderStudentStageTabs();
        renderStudentSoloGame();
        const tabsEl=document.getElementById('studentStageTabs');
        const tabsBox=tabsEl.getBoundingClientRect();
        const btns=[...tabsEl.querySelectorAll('.student-stage-tab')];
        const boxes=btns.map(b=>{
          const r=b.getBoundingClientRect();
          return {
            text:b.textContent,
            scrollWidth:b.scrollWidth,
            clientWidth:b.clientWidth,
            x:r.x,y:r.y,right:r.right,bottom:r.bottom,width:r.width,height:r.height
          };
        });
        const isTitled=tabsEl.classList.contains('is-titled');
        const pageOverflow=document.documentElement.scrollWidth>innerWidth;
        applyClassroomCourse(readCourses()[0]);
        renderStudentStageTabs();
        renderStudentSoloGame();
        const restoredTitled=tabsEl.classList.contains('is-titled');
        return {isTitled,restoredTitled,pageOverflow,tabsBox:{x:tabsBox.x,right:tabsBox.right},boxes};
      });
      assert.equal(stageTabsCheck.isTitled,true,'titled course adds .is-titled to #studentStageTabs');
      assert.equal(stageTabsCheck.restoredTitled,false,'native math course removes .is-titled');
      assert.equal(stageTabsCheck.pageOverflow,false,'no horizontal page overflow on titled stage tabs');
      assert.equal(stageTabsCheck.boxes.length,6,'6 stage tab buttons rendered');
      for(const b of stageTabsCheck.boxes){
        assert.ok(b.scrollWidth<=b.clientWidth+1,'stage tab text does not overflow its button: '+JSON.stringify(b));
        assert.ok(b.x>=stageTabsCheck.tabsBox.x-1 && b.right<=stageTabsCheck.tabsBox.right+1,'stage tab fits inside #studentStageTabs: '+JSON.stringify({tab:b,container:stageTabsCheck.tabsBox}));
      }
      for(let i=0;i<stageTabsCheck.boxes.length;i++){
        for(let j=i+1;j<stageTabsCheck.boxes.length;j++){
          const a=stageTabsCheck.boxes[i], b=stageTabsCheck.boxes[j];
          const overlap=a.x<b.right-1 && a.right>b.x+1 && a.y<b.bottom-1 && a.bottom>b.y+1;
          assert.equal(overlap,false,'stage tabs do not overlap: '+JSON.stringify({a,b}));
        }
      }

      // Wrong-answer notebook tab sits in header left of memo button & opens separate review modal
      const headerAudit=await page.evaluate(()=>{
        const header=document.querySelector('.student-app-header');
        const solo=document.getElementById('studentSoloBox');
        const reviewBtn=document.getElementById('studentReviewButton');
        const memoBtn=document.querySelector('.student-memo-button');
        return {
          inHeader:!!(header&&header.contains(reviewBtn)),
          inSolo:!!(solo&&solo.contains(reviewBtn)),
          adjacentBeforeMemo:!!(reviewBtn&&reviewBtn.nextElementSibling===memoBtn),
          reviewBox:reviewBtn.getBoundingClientRect(),
          memoBox:memoBtn.getBoundingClientRect()
        };
      });
      assert.equal(headerAudit.inHeader,true,'#studentReviewButton sits inside .student-app-header');
      assert.equal(headerAudit.inSolo,false,'#studentReviewButton removed from #studentSoloBox');
      assert.equal(headerAudit.adjacentBeforeMemo,true,'#studentReviewButton sits directly to the left of .student-memo-button');
      if(width>=1280) assert.ok(headerAudit.reviewBox.x+headerAudit.reviewBox.width<=headerAudit.memoBox.x+1,'desktop review tab positioned left of memo button');

      // Solo wrong answer -> 1-hour countdown in header tab + separate notebook modal -> expiration removes 1 Pokemon
      await page.evaluate(()=>{
        currentSoloQuiz={id:'ui-penalty-q1',stem:'테스트 오답 문제',choices:['가','나','다','라'],correct:0,explanation:'테스트 해설'};
        renderStudentSoloGame();
        chooseStudentSoloOption(1);
        soloReadUnlockAt=0;
        sendStudentSoloAnswer();
      });
      assert.match(await page.locator('#studentSoloFeedback').textContent(),/1시간/);
      assert.match(await page.locator('#studentReviewButton').textContent(),/남음/);
      assert.match(await page.locator('#studentReviewStatus').textContent(),/사라져요/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no horizontal overflow with header countdown tab');

      await page.locator('#studentReviewButton').click();
      assert.equal(await page.locator('#studentReviewModal').isVisible(),true,'separate wrong-answer notebook modal opens from header tab');
      if(width<=390){
        const closeBox=await page.locator('#studentReviewModal [aria-label="오답노트 닫기"]').boundingBox();
        assert.ok(closeBox && closeBox.height<=48,'mobile review modal close button stays single-line: '+JSON.stringify(closeBox));
        const hdrBoxes=await page.evaluate(()=>['.student-guide-button','#studentReviewButton','.student-memo-button','.student-dex-open'].map(s=>document.querySelector(s).getBoundingClientRect()));
        assert.ok(Math.abs(hdrBoxes[0].y-hdrBoxes[1].y)<4 && Math.abs(hdrBoxes[2].y-hdrBoxes[3].y)<4,'mobile header buttons form 2x2 grid: '+JSON.stringify(hdrBoxes.map(b=>b.y)));
      }
      const modalText=await page.locator('#studentReviewList').textContent();
      assert.match(modalText,/테스트 오답 문제/);
      assert.match(modalText,/남음/);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no horizontal overflow with notebook modal open');

      await page.locator('#studentReviewList .student-review-solve-btn').first().click();
      assert.equal(await page.locator('#studentReviewModal').isVisible(),false,'notebook modal closes when starting review');
      assert.equal(await page.evaluate(()=>learningReviewMode),true,'learningReviewMode enabled from notebook modal');
      assert.equal(await page.locator('#studentReviewModeBanner').isVisible(),true,'review mode banner shown in answer panel');

      await page.locator('#studentReviewModeBanner button').click();
      assert.equal(await page.evaluate(()=>learningReviewMode),false,'returns to normal study mode');
      assert.equal(await page.locator('#studentReviewModeBanner').isVisible(),false,'review mode banner hidden after exiting');

      await page.evaluate(()=>{
        activeStudentProfile.learningWrong[0].deadlineAt=Date.now()-1000;
        checkExpiredWrongReviews();
      });
      assert.equal(await page.evaluate(()=>studentCaughtList.length),1,'1 Pokemon removed after 1-hour deadline');
      assert.equal(await page.locator('#studentReviewPenaltyBanner').isVisible(),true);
      assert.match(await page.locator('#studentReviewPenaltyText').textContent(),/사라졌어요/);

      // Enlarged & draggable student memo
      assert.equal(await page.locator('#studentSoloBallBar').isVisible(),true);
      assert.match(await page.locator('#studentSoloBallBar').textContent(),/슈퍼볼 0개/);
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
      assert.equal(await page.locator('#studentSoloBox').textContent().then(t=>/단축키:|Enter로 확인|키보드 1~4번/.test(t)),false,'no shortcut guide text in student solo box');
      assert.equal(await page.locator('#studentRaidBox').textContent().then(t=>/단축키:|Enter로 확인|키보드 1~4번/.test(t)),false,'no shortcut guide text in student raid box');
      if(width===390){
        await page.evaluate(()=>{
          closeStudentMemo();
          activeStudentProfile.raidBalls={great:1,ultra:1};
          activeStudentProfile.raidQualified.push('ui-raid-1');
          studentRaidSessionId='ui-raid-1';
          handleStudentIncomingData({type:'RAID_VICTORY',raidId:'ui-raid-1',bossId:150,shiny:false});
        });
        assert.equal(await page.locator('#studentRaidBallThrowBox').isVisible(),true);
        assert.equal(await page.locator('#btnStudentThrowGreat').isDisabled(),false);
        assert.equal(await page.locator('#btnStudentThrowUltra').isDisabled(),false);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no overflow on 390px raid victory ball chooser');
        await page.locator('#btnStudentThrowUltra').click();
        assert.match(await page.locator('#studentRaidCaptureResult').textContent(),/하이퍼볼로 뮤츠 포획 성공/);
        assert.equal(await page.evaluate(()=>activeStudentProfile.raidBalls.ultra),0);
      }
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
      applyClassroomCourse(readCourses().find(c=>c.id==='math-6-2-6'));
      showTeacherWorkspace();
      enterStage(1);
    });
    const teacherLayout=await teacher.evaluate(()=>{
      const vp=document.getElementById('viewport').getBoundingClientRect();
      const hdr=document.querySelector('#viewport > header');
      const ftr=document.querySelector('#viewport > footer');
      const actions=[...document.querySelectorAll('#viewport > header .top-actions .btn-action')].map(b=>({text:b.textContent.trim(),right:b.getBoundingClientRect().right}));
      const roomBtn=document.getElementById('roomManagerOpen').getBoundingClientRect();
      return {
        vpRight:vp.right,
        hdrOverflow:hdr.scrollWidth-hdr.clientWidth,
        ftrOverflow:ftr.scrollWidth-ftr.clientWidth,
        actions,
        roomRight:roomBtn.right,
        titleText:document.getElementById('teacherCourseTitle').textContent
      };
    });
    assert.ok(teacherLayout.hdrOverflow<=2,'teacher header fits without horizontal clipping: '+JSON.stringify(teacherLayout));
    assert.ok(teacherLayout.ftrOverflow<=2,'teacher footer fits without horizontal clipping: '+JSON.stringify(teacherLayout));
    assert.ok(teacherLayout.roomRight<=teacherLayout.vpRight+1,'room manager button stays inside viewport: '+JSON.stringify(teacherLayout));
    for(const a of teacherLayout.actions) assert.ok(a.right<=teacherLayout.vpRight+1,'header action fits inside viewport: '+JSON.stringify(a)+' vpRight='+teacherLayout.vpRight);
    assert.match(teacherLayout.titleText,/원기둥/);
    assert.equal(await teacher.locator('#ballSelectorWrap').isVisible(),false,'legacy normal-stage ball selector stays hidden');
    assert.equal(await teacher.locator('.shortcut-badge').count(),0,'shortcut badge removed from teacher footer');
    assert.equal(await teacher.locator('#viewport').textContent().then(t=>/단축키:|키보드 1~4번|Enter로 확인/.test(t)),false,'no shortcut guide text in teacher viewport');
    await teacher.evaluate(()=>{
      showNoticeBanner('💡','정면에서 본 직사각형의 가로는 밑면의 지름, 세로는 높이입니다. 정사각형이므로 높이는 지름인 14 × 2 = 28 cm입니다.',5500);
    });
    await teacher.waitForTimeout(380);
    const fieldBox=await teacher.locator('#battleField').boundingBox();
    const hudBox=await teacher.locator('#battleField .poke-hud').boundingBox();
    const bannerBox=await teacher.locator('#battleNoticeBanner').boundingBox();
    assert.ok(bannerBox && fieldBox && hudBox,'battle field, hud, and notice banner boxes exist');
    assert.ok(bannerBox.x>=fieldBox.x && bannerBox.x+bannerBox.width<=fieldBox.x+fieldBox.width+1,'notice banner stays inside battleField: '+JSON.stringify({bannerBox,fieldBox}));
    assert.ok(bannerBox.y>=hudBox.y+hudBox.height-2,'notice banner clears poke-hud without overlapping: '+JSON.stringify({bannerY:bannerBox.y,hudBottom:hudBox.y+hudBox.height}));
    assert.ok(bannerBox.height>44,'long wrong-answer notice wraps onto multiple lines: '+bannerBox.height);
    await teacher.evaluate(()=>{
      hideNoticeBanner();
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
    assert.equal(voiceAudit.count,176,'Typecast voice manifest loaded synchronously in browser');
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
