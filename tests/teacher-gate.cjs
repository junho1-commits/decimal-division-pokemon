const {listenSafe}=require('./listen-safe.cjs');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {chromium}=require(path.join(process.env.CODEX_NODE_MODULES||path.join(os.homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules'),'playwright'));
const {createServer}=require('../server.cjs');
const {pbkdf2Sync}=require('node:crypto');
(async()=>{
  // Temporary password so the test does not need the real one.
  const gate=path.join(__dirname,'..','teacher-gate.js'),original=fs.readFileSync(gate,'utf8');
  const salt=/var SALT = '([^']+)'/.exec(original)[1],iter=Number(/var ITER = (\d+)/.exec(original)[1]);
  fs.writeFileSync(gate,original.replace(/var HASH = '[^']*';/,"var HASH = '"+pbkdf2Sync('test-pass-1',salt,iter,32,'sha256').toString('hex')+"';"));
  const server=createServer();await listenSafe(server);const base='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,channel:'msedge'});
  try{
    const context=await browser.newContext();
    // Real (non-automation) browser behavior: webdriver flag off.
    await context.addInitScript(()=>Object.defineProperty(navigator,'webdriver',{get:()=>false}));
    const page=await context.newPage();
    await page.route('**/vendor/paho-mqtt-1.1.0.min.js',r=>r.fulfill({contentType:'text/javascript',body:'window.Paho={Client:class{connect(o){o.onFailure&&o.onFailure({})}subscribe(){}send(){}disconnect(){}},Message:class{}};'}));
    // 1) Student address is never locked.
    await page.goto(base+'/student.html',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#studentJoinBox');
    // 2) Removing the query (the trick students found) shows only the lock screen and no app code runs.
    for(const url of ['/index.html','/','/question-manager.html','/index.html?role=teacher']){
      await page.goto(base+url,{waitUntil:'commit'});
      await page.waitForSelector('#gatePw');
      assert.equal(await page.evaluate(()=>typeof openLearningRecords),'undefined','app code must not run while locked: '+url);
      assert.equal(await page.locator('.learning-home-header').count(),0);
    }
    // 3) Wrong password stays locked; five failures impose a wait.
    await page.goto(base+'/index.html',{waitUntil:'commit'});
    for(let i=0;i<5;i++){await page.fill('#gatePw','wrong'+i);await page.click('#gateBtn');await page.waitForFunction(n=>document.getElementById('msg').textContent.length>0&&!document.getElementById('gateBtn').disabled||/뒤에 다시/.test(document.getElementById('msg').textContent),i);}
    assert.match(await page.locator('#msg').innerText(),/뒤에 다시/);
    assert.equal(await page.locator('#gateBtn').isDisabled(),true);
    // 4) Correct password (after clearing the wait) opens the teacher page, and the tab stays unlocked.
    await page.evaluate(()=>localStorage.clear());
    await page.goto(base+'/index.html',{waitUntil:'commit'});
    await page.fill('#gatePw','test-pass-1');await page.click('#gateBtn');
    await page.waitForSelector('.learning-home-header',{timeout:15000});
    await page.goto(base+'/question-manager.html',{waitUntil:'domcontentloaded'});
    await page.waitForSelector('#managerCourse');
    console.log('PASS: student address open, teacher addresses locked (no app code), lockout after 5 failures, correct password unlocks the tab');
  } finally {await browser.close();server.close();fs.writeFileSync(gate,original);}
})().catch(e=>{console.error(e);process.exitCode=1;});
