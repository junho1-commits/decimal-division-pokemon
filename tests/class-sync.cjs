const {listenSafe}=require('./listen-safe.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const {chromium}=require(path.join(process.env.CODEX_NODE_MODULES||path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules'),'playwright'));
const {createServer}=require('../server.cjs');

// In-memory MQTT broker with retained messages, shared by every page of the test.
const retained=new Map(), subs=[], published=[];
const matches=(filter,topic)=>filter.endsWith('/#')?topic.startsWith(filter.slice(0,-1)):filter===topic;
const clientsById=new Map();
function deliver(entry,topic,payload){entry.page.evaluate(([id,t,p])=>window.__deliver(id,t,p),[entry.id,topic,payload]).catch(()=>{});}
async function attach(page){
  await page.exposeFunction('__mq',(op,id,...args)=>{
    if(op==='sub'){const entry={page,id,filter:args[0]};subs.push(entry);for(const [topic,payload] of retained)if(matches(entry.filter,topic))setTimeout(()=>deliver(entry,topic,payload),5);}
    else if(op==='drop'){for(let i=subs.length-1;i>=0;i--)if(subs[i].id===id)subs.splice(i,1);}
    else if(op==='pub'){const [topic,payload,keep]=args;published.push(topic);if(keep)retained.set(topic,payload);for(const entry of subs)if(matches(entry.filter,topic))setTimeout(()=>deliver(entry,topic,payload),5);}
  });
  // The real Paho library is replaced by an in-memory stub, and every non-local request is blocked.
  await page.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1')?route.continue():route.abort());
  await page.route('**/vendor/paho-mqtt-1.1.0.min.js',route=>route.fulfill({contentType:'text/javascript',body:`
    window.__clients={};
    window.Paho={
      Client:class{constructor(host,port,path,id){this.id=id;this.connected=false;window.__clients[id]=this;}
        connect(o){this.connected=true;setTimeout(()=>o.onSuccess&&o.onSuccess(),0);}
        subscribe(topic,o){window.__mq('sub',this.id,topic);setTimeout(()=>o&&o.onSuccess&&o.onSuccess(),0);}
        isConnected(){return this.connected;}
        disconnect(){this.connected=false;window.__mq('drop',this.id);}
        send(m){window.__mq('pub',this.id,m.destinationName,m.payloadString,!!m.retained);}},
      Message:class{constructor(text){this.payloadString=text;}}
    };
    window.__deliver=(id,topic,payload)=>{const c=window.__clients[id];if(c&&c.connected&&c.onMessageArrived)c.onMessageArrived({destinationName:topic,payloadString:payload});};
  `}));
}

(async()=>{
  const server=createServer();await listenSafe(server);
  const base='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,channel:'msedge'});
  const context=await browser.newContext({viewport:{width:1100,height:900}});
  const errors=[];
  const track=page=>{page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());};
  try {
    const CODE='TESTCLASS7';
    // 1) Student studies without any room and the profile is uploaded encrypted.
    const student=await context.newPage();track(student);await attach(student);
    await student.goto(base+'/index.html?role=student&class='+CODE,{waitUntil:'domcontentloaded'});
    assert.equal(await student.locator('#freeStudyClassCode').inputValue(),CODE,'class code prefilled from the link');
    await student.fill('#studentJoinName','3번 한솔');
    await student.selectOption('#freeStudySubject','사회');
    await student.click('#freeStudyStart');
    await student.waitForFunction(()=>document.getElementById('studentSoloBox').style.display==='flex');
    assert.equal(await student.evaluate(()=>classroomCourse.subject),'사회');
    assert.equal(await student.evaluate(()=>freeStudyMode),true);
    assert.equal(await student.evaluate(()=>document.getElementById('studentJoinBox').style.display),'none');
    // Answer a question with no teacher room.
    await student.evaluate(()=>{chooseStudentSoloOption(0);soloReadUnlockAt=0;sendStudentSoloAnswer();});
    assert.equal(await student.evaluate(()=>activeStudentProfile.freeStats.total),1,'solo answers work and are counted without a room');
    // Switching unit inside the free study bar.
    const otherUnit=await student.evaluate(()=>{const c=readCourses().find(x=>x.id!==classroomCourse.id&&x.subject===classroomCourse.subject)||readCourses().find(x=>x.id!==classroomCourse.id);changeFreeStudyCourse(c.id);return c.id;});
    assert.equal(await student.evaluate(()=>classroomCourse.id),otherUnit);
    await student.evaluate(()=>{recordPokemonCapture(1);recordPokemonCapture(4);recordPokemonCapture(7);myStudentXP=1200;saveStudentProfile();});
    await student.waitForFunction(()=>studentSync.links.some(l=>l.ok));
    await student.waitForFunction(()=>true);
    for(let i=0;i<40&&![...retained.keys()].some(t=>t.includes('/p/'));i++)await student.waitForTimeout(250);
    const profileTopic=[...retained.keys()].find(t=>t.includes('/p/'));
    assert.ok(profileTopic,'student snapshot published (retained)');
    assert.ok(!retained.get(profileTopic).includes('한솔'),'snapshot payload is encrypted');
    assert.ok(profileTopic.startsWith('modeuk63/pokemon-class-v1/')&&!profileTopic.includes(CODE),'topic does not reveal the class code');

    // 2) Teacher sees the student and removes one Pokemon.
    const teacher=await context.newPage();track(teacher);await attach(teacher);
    await teacher.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
    await teacher.click('#classManagerOpen');
    await teacher.fill('#classManagerCode',CODE);
    await teacher.click('#classManagerConnect');
    await teacher.waitForSelector('.class-table tbody tr');
    assert.match(await teacher.locator('.class-table tbody tr').first().innerText(),/3번 한솔/);
    assert.match(await teacher.locator('.class-table tbody tr').first().innerText(),/3마리/);
    await teacher.click('.class-open');
    assert.equal(await teacher.locator('.class-pokemon').count(),3);
    await teacher.locator('.class-remove').first().click();
    await student.waitForFunction(()=>studentCaughtList.length===2,null,{timeout:10000});
    assert.equal(await student.evaluate(()=>Object.keys(activeStudentProfile.captureCounts).length),2,'deleted Pokemon also loses its counts');
    assert.ok(await student.locator('.class-sync-toast').count()>=1,'student is told what the teacher did');

    // 3) Rewards while the student is online.
    await teacher.fill('#classRewardXp','500');
    await teacher.locator('.class-give[data-give="xp"]').click();
    await student.waitForFunction(()=>myStudentXP>=1700,null,{timeout:10000});
    await teacher.selectOption('#classRewardBall','ultra');
    await teacher.fill('#classRewardBallCount','2');
    await teacher.locator('.class-give[data-give="ball"]').click();
    await student.waitForFunction(()=>activeStudentProfile.raidBalls.ultra>=2,null,{timeout:10000});
    await teacher.locator('.class-give[data-give="tickets"]').click();
    await student.waitForFunction(()=>activeStudentProfile.pvpTickets>=1,null,{timeout:10000});

    // 4) Reward sent while the student is away is applied when the app is opened again.
    await student.close();
    await teacher.selectOption('#classRewardPokemon','25');
    await teacher.locator('.class-give[data-give="pokemon"]').click();
    await teacher.waitForFunction(()=>document.querySelector('.class-pending'));
    const again=await context.newPage();track(again);await attach(again);
    await again.goto(base+'/index.html?role=student&class='+CODE,{waitUntil:'domcontentloaded'});
    await again.fill('#studentJoinName','3번 한솔');
    await again.click('#freeStudyStart');
    await again.waitForFunction(()=>studentCaughtList.includes(25),null,{timeout:10000});
    assert.equal(await again.evaluate(()=>studentCaughtList.length),3,'saved progress restored and offline reward applied once');
    // Teacher's pending list clears once the student reports it applied.
    await teacher.waitForFunction(()=>!document.querySelector('.class-pending'),null,{timeout:15000});
    // Applying the same retained command again must not double-award.
    const xpNow=await again.evaluate(()=>myStudentXP);
    await again.evaluate(()=>startStudentSync());
    await again.waitForTimeout(1500);
    assert.equal(await again.evaluate(()=>myStudentXP),xpNow,'commands are applied only once');

    // 5) Wrong class code sees nothing.
    const stranger=await context.newPage();track(stranger);await attach(stranger);
    await stranger.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
    await stranger.click('#classManagerOpen');
    await stranger.fill('#classManagerCode','WRONGCODE9');
    await stranger.click('#classManagerConnect');
    await stranger.waitForSelector('.class-empty');
    assert.equal(await stranger.locator('.class-table').count(),0,'another class code cannot see the students');

    // 6) Narrow phone width: the manager panel and the join box stay inside the screen.
    await teacher.setViewportSize({width:390,height:844});
    assert.equal(await teacher.evaluate(()=>document.querySelector('.class-manager-box').scrollWidth<=document.querySelector('.class-manager-box').clientWidth+1),true);
    assert.deepEqual(errors,[],'no page errors');
    console.log('PASS: room-less solo study, encrypted retained sync, teacher view, delete/reward commands (online and offline), idempotency, wrong-code isolation, phone width');
  } finally {await browser.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
