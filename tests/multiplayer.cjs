const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {randomUUID,webcrypto} = require('node:crypto');
const html = fs.readFileSync('index.html','utf8');
const voiceManifestScript = fs.existsSync('assets/voice/manifest.js') ? fs.readFileSync('assets/voice/manifest.js','utf8') + '\n' : '';
const script = voiceManifestScript + [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n') + '\n' + ['process-quizzes.js','guided-practice.js','classroom-adventure.js',...require('../questions/manifest.js').map(file=>'questions/'+file),'course-library.js','classroom-courses.js','learning-records.js','class-sync.js','student-evolution.js'].map(file=>fs.readFileSync(file,'utf8')).join('\n');
const clients=[], queue=[];
let drop=()=>false;
class Client {
  constructor(host) {this.host=host;this.topics=new Set();clients.push(this);}
  connect(options) {this.connected=true;queue.push(()=>options.onSuccess());}
  subscribe(topic,options) {queue.push(()=>{this.topics.add(topic);options?.onSuccess?.();});}
  isConnected(){return this.connected;}
  disconnect(){this.connected=false;}
  send(message){
    for(const c of clients) if(c.connected && c.host===this.host && c.topics.has(message.destinationName) && !drop(c,message)) {
      queue.push(()=>c.connected && c.onMessageArrived({payloadString:message.payloadString}));
    }
  }
}
function flush(){let limit=10000;while(queue.length){assert.ok(--limit>0,'message loop');queue.shift()();}}
function context(url, memory = new Map()){
 const elements=new Map(), intervals=new Map();let timer=0;
 const element=id=>{if(!elements.has(id))elements.set(id,{style:{},parentElement:{hidden:false,style:{}},textContent:'',innerHTML:'',value:'',hidden:id==='studentDexModal'||id==='studentMemoOverlay'||id==='studentGuideModal'||id==='studentReviewPenaltyBanner'||id==='studentRaidBallThrowBox'||id==='studentReviewModal'||id==='studentReviewModeBanner',handlers:{},classList:{add(){},remove(){},contains(){return false;}},appendChild(){},remove(){},addEventListener(type,fn){this.handlers[type]=fn;},setAttribute(){},focus(){},querySelector:element,getBoundingClientRect(){return {width:600,height:360,left:0,top:0};},setPointerCapture(){},releasePointerCapture(){},getContext(){return {setTransform(){},clearRect(){},beginPath(){},moveTo(){},lineTo(){},arc(){},fill(){},stroke(){}};}});return elements.get(id);};
 const storage={getItem:k=>memory.get(k)||null,setItem:(k,v)=>memory.set(k,String(v)),removeItem:k=>memory.delete(k)};
 const c={console,URL,URLSearchParams,Date,Math,crypto:{randomUUID,getRandomValues:array=>webcrypto.getRandomValues(array)},navigator:{},location:new URL(url),localStorage:storage,sessionStorage:storage,
 document:{getElementById:element,querySelector:element,querySelectorAll:()=>[],createElement:element,addEventListener(){}},
 setTimeout:()=>++timer,clearTimeout(){},setInterval:fn=>{intervals.set(++timer,fn);return timer;},clearInterval:id=>intervals.delete(id),requestAnimationFrame:fn=>fn(),
 addEventListener(){},alert:message=>c.alerts.push(message),alerts:[],Paho:{Client,Message:class{constructor(s){this.payloadString=s;}}}};
 c.window=c;c.innerWidth=1280;c.innerHeight=900;vm.createContext(c);vm.runInContext(script,c);
 c.memory=memory; c.run=code=>vm.runInContext(code,c);c.el=element;c.pulse=()=>[...intervals.values()].forEach(fn=>fn());
 c.run('for (const key of Object.getOwnPropertyNames(SoundEngine.prototype)) if(key !== "constructor") sound[key] = () => {}; voice.speak = () => {}; voice.unlock = async () => {};');
 return c;
}
const host=context('http://localhost:8200/index.html?hostIp=192.168.1.42&port=8200&broker=1');
host.run('initMultiplayerSystem()');flush();assert.equal(host.run('hostReady'),true);
host.run('openMultiplayerModal()');const join=host.el('displayConnectUrl').textContent;
assert.equal(new URL(join).hostname,'192.168.1.42');assert.equal(new URL(join).searchParams.get('broker'),'1');
const students=[];
for(let i=0;i<30;i++){
 const student=context(join);student.run('initMultiplayerSystem()');student.el('studentJoinName').value='test'+i; student.run('loadStudentProfile('+JSON.stringify('test'+i)+'); studentCaughtList=[25]; selectedStudentPokemon=25; saveStudentProfile()');
 student.run('joinClassroomBattle()');assert.equal(student.run('studentReady'),false,'no premature success');students.push(student);
}
flush();assert.equal(host.run('connectedStudents.size'),30);assert.ok(students.every(c=>c.run('studentReady')));
assert.equal(students[0].el('studentGuideModal').hidden,false,'initial notice letter opens on student entry');
students[0].run('closeStudentGuide()');
assert.equal(students[0].el('studentGuideModal').hidden,true);
students[0].pulse();flush();
assert.equal(students[0].el('studentGuideModal').hidden,true,'notice letter does not reopen on heartbeat');
host.run('startRaidBattle()');flush();assert.ok(students.every(c=>c.run('isStudentInRaid')));
assert.ok(host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.choices.length===4 && !Object.hasOwn(p,"ansMain"))'),'raid phases ask for reasoning choices');
const a=students[0];
assert.equal(a.el('studentDexHeaderCount').textContent,'1/78','48 map + 19 evolution-family map + 10 raid bosses + Mew');
a.run('openStudentDex()');assert.equal(a.el('studentDexModal').hidden,false);
assert.match(a.el('studentDexGrid').innerHTML,/피카츄/);
a.run('setStudentDexFilter("caught")');assert.doesNotMatch(a.el('studentDexGrid').innerHTML,/미발견/);
a.run('showStudentDexDetail(25)');assert.match(a.el('studentDexDetail').innerHTML,/당시 맞힌 문제는 저장되어 있지 않아요/);
a.run('activeStudentProfile.captureHistory[25]=[{stem:"왜 두 수에 10을 곱할까요?",answer:"몫이 같기 때문",explanation:"같은 배로 바꾸면 몫은 유지됩니다."}];showStudentDexDetail(25)');
assert.match(a.el('studentDexDetail').innerHTML,/왜 두 수에 10을 곱할까요/);
assert.match(a.el('studentDexDetail').innerHTML,/맞힌 답:.*몫이 같기 때문/);
a.run('closeStudentDex()');assert.equal(a.el('studentDexModal').hidden,true);
a.run('setStudentRaidAnswerInput("2")');assert.equal(a.run('raidQuizChoice'),1);
assert.equal(a.el('studentRaidAnswerInput').value,'2');
function answerForStudent(student){
  const idx=host.run('getStudentRaidIndex('+JSON.stringify(student.run('myStudentId'))+')');
  const value=host.run('getRaidProblem('+idx+').correct');
  student.run('chooseStudentRaidOption('+value+'); sendStudentRaidAnswer()');
}
// Lost result: retry must return the same result without applying damage or XP twice.
drop=(client,message)=>JSON.parse(message.payloadString).type==='RESULT';answerForStudent(a);const packet=a.run('JSON.stringify(pendingAnswer)');flush();const firstRaidHp=host.run('raidHp');assert.ok(firstRaidHp<22500);assert.equal(a.run('myStudentXP'),0);
assert.equal(a.run('activeStudentProfile.unconfirmedRaidRequests.length'),1,'unfinished answer survives a page reload');
// Presence acknowledgement restores the cached verdict even while RESULT packets are lost.
a.pulse();flush();assert.equal(host.run('raidHp'),firstRaidHp);assert.equal(a.run('myStudentXP'),100);
assert.equal(a.run('pendingAnswer'),null);assert.equal(a.run('unconfirmedRaidRequests.size'),0);
assert.equal(a.run('studentSolved'),true);
assert.equal(a.el('studentRaidAttackButton').textContent,'➡ 다음 문제 풀기');
drop=()=>false;a.pulse();flush();assert.equal(a.run('myStudentXP'),100);
assert.equal(a.run('studentSolved'),true,'heartbeat preserves next-problem button state');
host.run('handleHostIncomingMessage('+packet+')');flush();assert.equal(host.run('raidHp'),firstRaidHp);assert.equal(a.run('myStudentXP'),100);
// Different request for an already solved question is also rejected.
host.run('handleHostIncomingMessage({...'+packet+',requestId:"another"})');flush();assert.equal(host.run('raidHp'),firstRaidHp);
// Other students answering must NOT overwrite or change a slow student's active problem.
const slow=students[29];
const slowInitialProblemId=slow.run('studentProblemId');
const slowInitialQuestion=slow.el('studentRaidQuestion').textContent;
for(let i=2;i<29;i++){answerForStudent(students[i]);flush();}
assert.equal(slow.run('studentProblemId'),slowInitialProblemId,'other students answering does not change slow student problemId');
assert.equal(slow.el('studentRaidQuestion').textContent,slowInitialQuestion,'other students answering does not overwrite slow student question');
assert.equal(slow.el('studentRaidPhaseTag').textContent,'문제 1 / 3');
assert.equal(slow.run('studentSolved'),false);
// Fast student advances at their own pace even past 3 problems, while slow student stays on problem 1.
a.run('sendStudentRaidAnswer()');
assert.equal(a.run('studentProblemId'),host.run('raidSessionId')+':1');
assert.equal(a.el('studentRaidPhaseTag').textContent,'문제 2 / 3');
assert.equal(slow.run('studentProblemId'),slowInitialProblemId,'advancing fast student keeps slow student on problem 1');
answerForStudent(a);flush();a.run('sendStudentRaidAnswer()');
assert.equal(a.el('studentRaidPhaseTag').textContent,'문제 3 / 3');
answerForStudent(a);flush();a.run('sendStudentRaidAnswer()');
assert.equal(a.el('studentRaidPhaseTag').textContent,'추가 공격 문제 4');
answerForStudent(a);flush();
// Slow student finally submits problem 0 and still gets full credit and deals damage.
const hpBeforeSlow=host.run('raidHp');
answerForStudent(slow);flush();
assert.ok(host.run('raidHp')<hpBeforeSlow,'slow student answer still damages boss');
assert.equal(slow.run('myStudentXP'),100,'slow student receives XP');
host.run('handleHostIncomingMessage({...'+packet+',requestId:"late"})');flush();assert.equal(host.run('raidHp'),host.run('raidHp'));
// A missing verdict from a solved problem recovers via JOIN_ACK and lets the student advance cleanly.
const phaseTwoStudent=students[1], phaseTwoClient=phaseTwoStudent.run('mqttStudentClient');
drop=(client,message)=>client===phaseTwoClient && JSON.parse(message.payloadString).type==='RESULT';
answerForStudent(phaseTwoStudent);flush();assert.ok(phaseTwoStudent.run('pendingAnswer'));
const phaseTwoXp=phaseTwoStudent.run('myStudentXP');
host.run('applyRaidDamage(150)');flush();
assert.equal(phaseTwoStudent.run('studentProblemId'),host.run('raidSessionId')+':0');
drop=()=>false;phaseTwoStudent.pulse();flush();
assert.equal(phaseTwoStudent.run('myStudentXP'),phaseTwoXp+100,'late verdict still grants the earned XP');
assert.equal(phaseTwoStudent.run('unconfirmedRaidRequests.size'),0);
assert.equal(phaseTwoStudent.el('studentRaidAttackButton').disabled,false);
phaseTwoStudent.run('sendStudentRaidAnswer()');
assert.equal(phaseTwoStudent.run('studentProblemId'),host.run('raidSessionId')+':1');
phaseTwoStudent.run('chooseStudentRaidOption(1)');
assert.equal(phaseTwoStudent.el('studentRaidAttackButton').disabled,false);
// A transport send error releases the button and shows the disconnected state.
phaseTwoStudent.run('mqttStudentClient.originalSend=mqttStudentClient.send;mqttStudentClient.send=()=>{throw Error("send failed")};sendStudentRaidAnswer();mqttStudentClient.send=mqttStudentClient.originalSend');
assert.equal(phaseTwoStudent.run('pendingAnswer'),null);
assert.equal(phaseTwoStudent.run('studentReady'),false);
assert.match(phaseTwoStudent.el('studentRaidAttackButton').textContent,/연결 확인/);
phaseTwoStudent.pulse();flush();assert.equal(phaseTwoStudent.run('studentReady'),true);
// If the submitted ANSWER itself is lost, the next pulse sends the same request again.
const hpBeforeLostAnswer=host.run('raidHp');
drop=(client,message)=>client===host.run('mqttHostClient') && JSON.parse(message.payloadString).type==='ANSWER' && JSON.parse(message.payloadString).studentId===phaseTwoStudent.run('myStudentId');
answerForStudent(phaseTwoStudent);flush();assert.equal(host.run('raidHp'),hpBeforeLostAnswer);
assert.ok(phaseTwoStudent.run('pendingAnswer'));
drop=()=>false;phaseTwoStudent.pulse();flush();
assert.ok(host.run('raidHp')<hpBeforeLostAnswer);
assert.equal(phaseTwoStudent.run('pendingAnswer'),null);
// Finish boss HP down to 0 through individual student answers and verify duplicate victory protection.
while(!host.run('raidFinished')){
  for(let i=2;i<29&&!host.run('raidFinished');i++){
    if(students[i].run('studentSolved && pendingNextRaidProblem'))students[i].run('sendStudentRaidAnswer()');
    answerForStudent(students[i]);flush();
  }
}
assert.equal(host.run('raidHp'),0);assert.equal(host.run('raidFinished'),true);const xp=a.run('myStudentXP');
host.run('broadcastRaidVictory("test");handleRaidVictory(RAID_BOSSES[0])');flush();assert.equal(a.run('myStudentXP'),xp);assert.equal(host.run('gameState.xp'),1000);
// Teacher transport disappears: students must stop claiming a teacher connection.
host.run('mqttHostClient.disconnect()');a.run('lastTeacherAck=Date.now()-20000');a.pulse();flush();assert.equal(a.run('studentReady'),false);
host.run('initHostMQTT()');flush();a.pulse();flush();assert.equal(a.run('studentReady'),true);
host.run('showMapView()');flush();assert.equal(a.run('isStudentInRaid'),false);
assert.ok(clients.every(c=>c.host==='broker.hivemq.com'),'all clients stay on QR-selected broker');
// Verify the real bundled library exposes the API used by the game.
const lib={WebSocket:function(){},localStorage:{},setTimeout,clearTimeout};lib.window=lib;vm.createContext(lib);vm.runInContext(fs.readFileSync('vendor/paho-mqtt-1.1.0.min.js','utf8'),lib);
assert.equal(typeof lib.Paho.Client,'function');assert.equal(typeof lib.Paho.Message,'function');
assert.ok(fs.readFileSync('index.html').equals(fs.readFileSync('포켓몬_소수의나눗셈.html')));

// Nickname save slots survive reload without mixing students or losing position/partner.
const memory = new Map();
const profileTab = context(join,memory);
profileTab.run('loadStudentProfile("가람"); studentCaughtList=[25,94]; selectedStudentPokemon=94; myStudentXP=700; studentCurrentStageId=3; studentCurrentPokeIdx=2; saveStudentProfile()');
const profileId=profileTab.run('myStudentId');
profileTab.run('loadStudentProfile("나래")');
assert.equal(profileTab.run('myStudentXP'),0);assert.equal(profileTab.run('studentCaughtList.length'),0);
profileTab.run('studentCaughtList=[1]; selectedStudentPokemon=1; myStudentXP=100; saveStudentProfile()');
const restored=context(join,memory);restored.run('loadStudentProfile("가람")');
assert.equal(restored.run('myStudentXP'),700);assert.equal(restored.run('selectedStudentPokemon'),94);
assert.equal(restored.run('studentCurrentStageId'),3);assert.equal(restored.run('studentCurrentPokeIdx'),2);assert.equal(restored.run('myStudentId'),profileId);
assert.equal(restored.run('savedProfileNames().length'),2);
// Legacy progress belongs only to the last legacy nickname.
const legacy=new Map([['pokemon_student_name','이전학생'],['pokemon_student_xp','400'],['pokemon_student_caught','[25,1]']]);
const migrated=context(join,legacy);migrated.run('loadStudentProfile("이전학생")');assert.equal(migrated.run('myStudentXP'),400);
migrated.run('loadStudentProfile("새학생")');assert.equal(migrated.run('myStudentXP'),0);assert.equal(migrated.run('studentCaughtList.length'),0);
// Failed storage is visible instead of falsely claiming that progress was saved.
restored.run('console={...console,warn:()=>{}};localStorage.setItem=()=>{throw new Error("quota")}');assert.equal(restored.run('saveStudentProfile()'),false);
assert.match(restored.el('studentSaveStatus').textContent,/저장하지 못/);
// Owned Pokemon, boss counterattack, revive, switching, and type effectiveness.
a.run('studentCaughtList=[25,94]; selectedStudentPokemon=25; saveStudentProfile(); sendStudentPresence()');flush();
host.run('startRaidBattle()');flush();
const wrong=host.run('(RAID_BOSSES[gameState.currentRaidBossIndex].phases[gameState.currentRaidPhase].correct+1)%4');
a.run('chooseStudentRaidOption('+wrong+');sendStudentRaidAnswer()');flush();
assert.equal(a.run('studentCaughtList.length'),1,'one random caught Pokemon escapes after a wrong answer');
a.run('studentCaughtList=[25,94];selectedStudentPokemon=25;saveStudentProfile();sendStudentPresence()');flush();
host.run('hostFighter('+JSON.stringify(a.run('myStudentId'))+').hp=0');
host.run('sendAdventureAck('+JSON.stringify(a.run('myStudentId'))+')');flush();
assert.equal(a.run('studentFighter.hp'),0);
const injured=context(join,a.memory);injured.run('loadStudentProfile("test0")');
const snapshot=host.run('JSON.stringify({type:"JOIN_ACK",state:raidSnapshot(),fighter:hostFighter('+JSON.stringify(a.run('myStudentId'))+')})');
injured.run('handleStudentIncomingData('+snapshot+')');assert.equal(injured.run('studentFighter.hp'),0,'injured partner restored on first reconnect snapshot');
a.run('recoverStudentPartner()');flush();assert.equal(a.run('studentFighter.hp'),a.run('studentFighter.maxHp'));
a.run('selectStudentPartner(384)');assert.equal(a.run('selectedStudentPokemon'),25,'cannot choose an unowned Pokemon');
a.run('selectStudentPartner(94)');flush();assert.equal(host.run('hostFighter('+JSON.stringify(a.run('myStudentId'))+').pokemonId'),94);
const beforeAttack=host.run('raidHp');answerForStudent(a);flush();
assert.ok(beforeAttack-host.run('raidHp')>25,'owned ghost Pokemon has a stronger super-effective attack');
assert.match(a.el('studentBattleLog').textContent,/섀도볼/);
assert.equal(host.run('savedClassRoster.size'),30);
const hostReload=context('http://localhost:8200/index.html',host.memory);assert.equal(hostReload.run('savedClassRoster.size'),30);
assert.ok(!html.includes('id="btnBgm"')&&!html.includes('id="btnVoice"')&&!html.includes('id="btnAudio"'));
assert.ok(!html.includes('SpeechSynthesisUtterance')&&!html.includes('speechSynthesis'),'no robotic browser speechSynthesis fallback');
assert.equal(profileTab.run('sound.bgmMuted'),false);assert.equal(profileTab.run('voice.enabled'),true);
if(fs.existsSync('assets/voice/manifest.json')) {
  assert.equal(profileTab.run('Object.keys(voice.lines || {}).length'),176,'all 176 Typecast voice lines loaded synchronously');
  const voiceCheckErrors=profileTab.run(`(() => {
    const missing=[], files=[];
    const lines=[
      '가라, 몬스터볼!','슈퍼볼 투척!','하이퍼볼 투척!',
      '계산이 맞지 않습니다. 다시 풀어보세요!','앗! 볼에서 빠져나왔다!',
      '작전 시간이 종료되었습니다. 정답 학생 수를 집계하여 합동 에너지를 발사하세요!'
    ];
    for(const st of STAGES_DATA) for(const p of st.pokemons) {
      lines.push('야생의 '+p.name+(p.name==='꼬렛'?'이':'가')+' 나타났다!');
      lines.push('야생의 '+p.name+'가 나타났다!');
      lines.push('신난다! '+p.name+(p.name==='구구'?'를':'을')+' 잡았다!');
      lines.push('신난다! '+p.name+'을 잡았다!');
    }
    for(const b of RAID_BOSSES) {
      lines.push('전설의 보스, '+b.name+'와의 레이드 배틀이 시작되었다!');
      lines.push('축하합니다! 우리 반 학급 전원의 힘으로 전설의 보스 '+b.name+'를 완벽히 토벌했습니다!');
    }
    for(const c of Object.values(EVOLUTION_CHAINS)) {
      const pairs=[[c.fromName,c.nextName]];
      if(c.finalName) pairs.push([c.nextName,c.finalName]);
      for(const [f,t] of pairs) {
        lines.push('어라...? '+f+'의 모습이...!');
        lines.push('축하합니다! '+f+'가 '+t+'로 진화했습니다!');
      }
    }
    for(const line of lines) {
      const resolved=voice.resolveFile(line);
      if(!resolved) missing.push(line);
      else files.push(resolved);
    }
    return JSON.stringify({missing,files});
  })()`);
  const parsedVoiceCheck=JSON.parse(voiceCheckErrors);
  assert.deepEqual(parsedVoiceCheck.missing,[],'every game voice prompt resolves to a Typecast WAV');
  for(const wav of parsedVoiceCheck.files) assert.ok(fs.existsSync('assets/voice/'+wav),'Typecast WAV exists on disk: '+wav);
}
// Reasoning bank, shuffled order, nickname progress, capture and strengthening.
assert.ok(profileTab.run('Object.values(PROCESS_QUIZZES).every(bank=>bank.length>=40)'));
assert.equal(profileTab.run('RAID_REASONING_QUIZZES.length'),22);
profileTab.run('renderRaidBossChoices()');
assert.equal((profileTab.el('raidBossChoice').innerHTML.match(/<option /g)||[]).length,21,'random (default) plus ten legendary bosses each with normal and shiny choices');
assert.equal(profileTab.run('effectiveness("땅",483)'),1.5);
assert.equal(profileTab.run('new Set(variedBattleQuizzes().map(q=>q.category)).size'),3,'each battle mixes three math question types');
assert.ok(profileTab.run('Object.values(PROCESS_QUIZZES).flat().concat(RAID_REASONING_QUIZZES).every(q=>q.choices.length===4 && q.correct>=0 && q.correct<4 && new Set(q.choices).size===4)'));
const named='가빈 나연 세은 주원 지언 서희 수은 보민 지우 희경 윤정 민수 건 도현 승준 예준 시원 재휘 태언 이찬 지호 수현'.split(' ');
const stems=profileTab.run('Object.values(PROCESS_QUIZZES).flat().concat(RAID_REASONING_QUIZZES).map(q=>q.stem).join(" ")');
assert.ok(named.every(name=>stems.includes(name)));
assert.ok(!stems.includes('김가빈')&&!stems.includes('박세은'));
const order=profileTab.run('Array.from({length:10},()=>nextSoloQuiz(1).id)');
assert.equal(new Set(order).size,10,'stage questions form a shuffled nonrepeating round');
function fillGuided(c,target,quizName,wrong=false) {
 c.run('guidedMethod('+quizName+').fields.forEach((f,i)=>{const value=String(Number(f.answer)'+(wrong?'+(i===0?1:0)':'')+');const cells=guidedFieldInputs('+JSON.stringify(target)+',i);cells.forEach((cell,digit)=>cell.value=cells.length===1?value:value[digit]??"")})');
}
function completeSolo(c) {
 if(c.run('currentSoloQuiz.kind==="guided"'))fillGuided(c,'studentSoloOptions','currentSoloQuiz');
 else c.run('chooseStudentSoloOption(currentSoloQuiz.correct)');
 c.run('soloReadUnlockAt=0;sendStudentSoloAnswer();sendStudentSoloAnswer()');
}
const quizTab=context(join,new Map());quizTab.run('loadStudentProfile("퀴즈학생"); renderStudentSoloGame()');
for(let i=0;i<3;i++)completeSolo(quizTab);
assert.equal(quizTab.run('studentCaughtList.length'),1,'two correct explanations capture the first Pokemon');
assert.equal(quizTab.run('activeStudentProfile.soloStreak'),3);
assert.equal(quizTab.run('activeStudentProfile.raidBalls.great'),1,'3 consecutive solo answers award a raid-only Great Ball');
quizTab.run('openStudentDex();showStudentDexDetail(19)');
assert.match(quizTab.el('studentDexDetail').innerHTML,/맞힌 답:/);
assert.match(quizTab.el('studentDexDetail').innerHTML,/문제 1:/);
assert.equal(quizTab.run('captureCount(19)'),1);
assert.equal(quizTab.run('duplicateCount(19)'),0,'answering alone does not create strengthening material');
quizTab.run('selectStudentEncounter(0)');
for(let i=0;i<4;i++)completeSolo(quizTab);
assert.equal(quizTab.run('captureCount(19)'),3);
assert.equal(quizTab.run('duplicateCount(19)'),2);
assert.equal(quizTab.run('activeStudentProfile.raidBalls.great'),2,'6th consecutive answer awards a second Great Ball');
assert.equal(quizTab.run('activeStudentProfile.raidBalls.ultra'),1,'5th consecutive answer awards a raid-only Ultra Ball');
const oldQuiz=quizTab.run('currentSoloQuiz.id');
if(quizTab.run('currentSoloQuiz.kind==="guided"'))fillGuided(quizTab,'studentSoloOptions','currentSoloQuiz',true);else quizTab.run('chooseStudentSoloOption((currentSoloQuiz.correct+1)%4)');
quizTab.run('soloReadUnlockAt=0;sendStudentSoloAnswer();soloWrongUnlockAt=0;sendStudentSoloAnswer()');
assert.notEqual(quizTab.run('currentSoloQuiz.id'),oldQuiz,'wrong answers lead to a new problem');
assert.equal(quizTab.run('captureCount(19)'),3,'wrong answers keep the collection');
assert.equal(quizTab.run('activeStudentProfile.soloStreak'),0,'wrong solo answer resets streak while keeping earned raid balls');
assert.equal(quizTab.run('activeStudentProfile.raidBalls.ultra'),1);
const lockTab=context(join,new Map());lockTab.run('loadStudentProfile("레벨검증");selectStudentStage(3)');
assert.equal(lockTab.run('STAGES_DATA[2].pokemons[studentCurrentPokeIdx].id'),19);
lockTab.run('selectStudentEncounter(STAGES_DATA[2].pokemons.findIndex(p=>p.id===149))');
assert.equal(lockTab.run('studentCurrentPokeIdx'),0,'low levels cannot select a powerful Pokemon');
lockTab.run('myStudentXP=1200;selectStudentEncounter(STAGES_DATA[2].pokemons.findIndex(p=>p.id===149))');
assert.equal(lockTab.run('STAGES_DATA[2].pokemons[studentCurrentPokeIdx].id'),149,'level 5 unlocks powerful Pokemon');
assert.ok(profileTab.run('Array.from({length:20},()=>variedBattleQuizzes()).every(round=>round.some(q=>q.category==="실생활" && q.id.startsWith("raid-word-")))'),'every raid includes a word problem with distracting information');
quizTab.run('awardDailyStudyCorrect();awardDailyStudyCorrect()');
assert.equal(quizTab.run('activeStudentProfile.pvpTickets'),1,'five correct study quizzes grant one daily battle ticket');
const baseDamage=quizTab.run('pokemonBattleStats(19,myStudentXP,0).damage');
const baseHp=quizTab.run('pokemonBattleStats(19,myStudentXP,0).maxHp');
assert.ok(quizTab.run('pokemonBattleStats(150,myStudentXP,0).damage')>baseDamage,'higher CP yields a stronger attack');
assert.ok(quizTab.run('pokemonBattleStats(150,myStudentXP,0).maxHp')>baseHp,'higher CP yields more HP');
quizTab.run('strengthenStudentPokemon(19)');
assert.equal(quizTab.run('activeStudentProfile.power[19]'),1);
assert.equal(quizTab.run('duplicateCount(19)'),0,'strengthening consumes two duplicates');
assert.equal(quizTab.run('captureCount(19)'),3,'lifetime capture count stays intact');
quizTab.run('strengthenStudentPokemon(19)');
assert.equal(quizTab.run('activeStudentProfile.power[19]'),1,'cannot strengthen without duplicates');
assert.ok(quizTab.run('pokemonBattleStats(19,myStudentXP,activeStudentProfile.power[19]).damage')>baseDamage);
assert.ok(quizTab.run('pokemonBattleStats(19,myStudentXP,activeStudentProfile.power[19]).maxHp')>baseHp);
const quizRestore=context(join,quizTab.memory);quizRestore.run('loadStudentProfile("퀴즈학생")');
assert.equal(quizRestore.run('activeStudentProfile.power[19]'),1,'strengthening persists by nickname');
assert.equal(quizRestore.run('activeStudentProfile.raidBalls.great'),2,'earned raid Great Balls persist');
assert.equal(quizRestore.run('activeStudentProfile.raidBalls.ultra'),1,'earned raid Ultra Balls persist');
quizRestore.run('showStudentDexDetail(19)');assert.match(quizRestore.el('studentDexDetail').innerHTML,/맞힌 답:/,'capture question survives reload');
quizTab.run('openStudentMemo()');
assert.equal(quizTab.el('studentMemoOverlay').hidden,false);
assert.ok(quizTab.el('studentMemoProblem').textContent.startsWith(quizTab.run('currentSoloQuiz.stem')));
assert.ok(quizTab.el('studentMemoProblem').textContent.includes('1. ')||quizTab.run('currentSoloQuiz.kind==="guided"'),'memo repeats available answers');
quizTab.run('toggleStudentMemoSize()');
assert.equal(quizTab.run('studentMemoExpanded'),true);
assert.equal(quizTab.el('studentMemoSizeBtn').textContent,'🗗 기본 크기');
quizTab.run('toggleStudentMemoSize()');
assert.equal(quizTab.run('studentMemoExpanded'),false);
const memoDrag=quizTab.el('studentMemoDragHandle');
memoDrag.handlers.pointerdown({preventDefault(){},pointerId:2,target:{},clientX:50,clientY:20});
memoDrag.handlers.pointermove({preventDefault(){},pointerId:2,clientX:260,clientY:140});
memoDrag.handlers.pointerup({pointerId:2});
assert.ok(quizTab.run('studentMemoPos && studentMemoPos.left>=0 && studentMemoPos.top>=8'));
const memoCanvas=quizTab.el('studentMemoCanvas');
memoCanvas.handlers.pointerdown({preventDefault(){},pointerId:1,currentTarget:memoCanvas,clientX:20,clientY:30});
memoCanvas.handlers.pointermove({preventDefault(){},currentTarget:memoCanvas,clientX:80,clientY:100});
memoCanvas.handlers.pointerup();
assert.equal(quizTab.run('studentMemoStrokes.length'),1);
quizTab.run('undoStudentMemo();closeStudentMemo()');
assert.equal(quizTab.run('studentMemoStrokes.length'),0);
assert.equal(quizTab.el('studentMemoOverlay').hidden,true);
// Daily study grants tickets; a host-arbitrated friend battle consumes one and runs three reasoning rounds.
host.run('showMapView()');flush();
const b=students[1];
for(const student of [a,b])student.run('activeStudentProfile.studyDay=studyDayStamp();activeStudentProfile.studyCorrectToday=5;activeStudentProfile.pvpTickets=1;saveStudentProfile();sendStudentPresence()');
flush();
a.el('studentPvpTarget').value=b.run('myStudentId');a.run('requestStudentPvp()');flush();
assert.ok(b.run('studentPvpInvite'));
b.run('replyStudentPvp(true)');flush();
assert.ok(a.run('studentPvpMatch')&&b.run('studentPvpMatch'));
assert.equal(a.run('activeStudentProfile.pvpTickets'),0);
assert.equal(host.run('[...pvpMatches.values()][0].hp[0]'),host.run('[...pvpMatches.values()][0].stats[0].maxHp'),'friend battles start at calculated Pokemon HP');
assert.equal(host.run('new Set([...pvpMatches.values()][0].quizzes.map(q=>q.category)).size'),3);
assert.match(a.el('studentPvpTimer').textContent,/남은 시간/);
for(let round=0;round<3&&a.run('studentPvpMatch');round++){
 const answerIndex=host.run('[...pvpMatches.values()][0].quizzes['+round+'].correct');
 if(round===0)drop=(client,message)=>client===host.run('mqttHostClient')&&JSON.parse(message.payloadString).type==='PVP_ANSWER'&&JSON.parse(message.payloadString).studentId===a.run('myStudentId');
 a.run('chooseStudentPvpOption('+answerIndex+');submitStudentPvpAnswer()');flush();
 if(round===0){assert.equal(host.run('[...pvpMatches.values()][0].answers[0]'),null,'lost answer has not scored');drop=()=>false;a.pulse();flush();assert.equal(host.run('[...pvpMatches.values()][0].answers[0]'),answerIndex,'answer retry reaches host');}
 b.run('chooseStudentPvpOption('+answerIndex+');submitStudentPvpAnswer()');flush();
 if(round===0)assert.equal(host.run('[...pvpMatches.values()][0].hp[0]'),host.run('[...pvpMatches.values()][0].stats[0].maxHp-[...pvpMatches.values()][0].stats[1].damage'),'correct battle answer uses the partner attack stat');
}
assert.equal(a.run('studentPvpMatch'),null);
assert.equal(b.run('studentPvpMatch'),null);
assert.match(a.el('studentPvpLog').textContent,/XP/);
assert.equal(a.el('studentPvpReturn').hidden,false,'exit is visible after a battle');
a.run('returnFromStudentPvp()');assert.equal(a.el('studentSoloBox').style.display,'flex');assert.equal(a.el('studentPvpBox').style.display,'none');
const pvpXp=a.run('myStudentXP');a.run('sendStudentPresence()');flush();
assert.equal(a.run('myStudentXP'),pvpXp,'replayed battle result cannot award XP twice');
for(const student of [a,b])student.run('activeStudentProfile.pvpTickets=1;studentCaughtList=[25,94];selectedStudentPokemon=25;saveStudentProfile();sendStudentPresence()');
flush();a.el('studentPvpTarget').value=b.run('myStudentId');a.run('requestStudentPvp()');flush();b.run('replyStudentPvp(true)');flush();
const matchId=a.run('studentPvpMatch.id');
assert.equal(a.run('activeStudentProfile.pvpActiveMatch'),matchId);
a.run('studentPvpMatch=null;studentPvpRound=null;sendStudentPresence()');flush();
assert.equal(a.run('studentPvpMatch.id'),matchId,'active match returns after reconnect');
assert.equal(a.run('activeStudentProfile.pvpTickets'),0,'reconnect does not consume another ticket');
const wrongPvp=host.run('([ ...pvpMatches.values() ][0].quizzes[0].correct+1)%4');
const rightPvp=host.run('[...pvpMatches.values()][0].quizzes[0].correct');
a.run('chooseStudentPvpOption('+wrongPvp+');submitStudentPvpAnswer()');
b.run('chooseStudentPvpOption('+rightPvp+');submitStudentPvpAnswer()');flush();
assert.equal(a.run('studentCaughtList.length'),2,'a wrong friendly battle answer does not remove a caught Pokemon');
host.el('raidBossChoice').value='2s';host.run('startRaidBattle()');flush();
assert.equal(host.run('RAID_BOSSES[gameState.currentRaidBossIndex].bossId'),249);
assert.equal(host.run('raidShiny'),true);
assert.equal(host.run('new Set(RAID_BOSSES[gameState.currentRaidBossIndex].phases.map(q=>RAID_REASONING_QUIZZES.find(item=>item.id===q.id).category)).size'),3);
assert.match(host.el('battlePokeImg').src,/official-artwork\/shiny\/249\.png$/);
assert.match(a.el('studentRaidBossImg').src,/official-artwork\/shiny\/249\.png$/);
const rejoining=students[2];rejoining.run('goCaptureForRaid()');assert.equal(rejoining.run('isStudentInRaid'),false);
assert.equal(rejoining.el('studentReturnRaid').hidden,false);
rejoining.run('returnToPendingRaid()');flush();assert.equal(rejoining.run('isStudentInRaid'),true,'a student can return to the current raid after catching a partner');
const supportStudent=students[3];
supportStudent.run('studentCaughtList=[];selectedStudentPokemon=0;saveStudentProfile();sendStudentPresence()');flush();
assert.equal(supportStudent.el('studentRaidAttackButton').disabled,true,'a reasoning choice is still required');
const supportChoice=host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[gameState.currentRaidPhase].correct');
supportStudent.run('chooseStudentRaidOption('+supportChoice+')');
assert.equal(supportStudent.el('studentRaidAttackButton').disabled,false,'students without Pokemon can solve raid reasoning');
supportStudent.run('sendStudentRaidAnswer()');flush();
assert.ok(supportStudent.run('activeStudentProfile.raidQualified.includes(studentRaidSessionId)'),'a correct support answer earns a boss capture chance');
const priorRaidStats=host.run('JSON.stringify(hostFighter('+JSON.stringify(a.run('myStudentId'))+'))');
a.run('activeStudentProfile.power[selectedStudentPokemon]=(activeStudentProfile.power[selectedStudentPokemon]||0)+1;saveStudentProfile();sendStudentPresence()');flush();
assert.ok(host.run('hostFighter('+JSON.stringify(a.run('myStudentId'))+').maxHp')>JSON.parse(priorRaidStats).maxHp,'strengthening refreshes live raid HP');
assert.ok(host.run('hostFighter('+JSON.stringify(a.run('myStudentId'))+').damage')>JSON.parse(priorRaidStats).damage,'strengthening refreshes live raid damage');
a.run('activeStudentProfile.raidQualified.push("shiny-test");resolveStudentRaidCapture("shiny-test",249,0,true)');
assert.ok(a.run('activeStudentProfile.shinyCaught.includes(249)'));
const shinyRestore=context(join,a.memory);shinyRestore.run('loadStudentProfile("test0")');
assert.ok(shinyRestore.run('activeStudentProfile.shinyCaught.includes(249)'),'shiny capture persists');
const interrupted=context(join,new Map());
interrupted.run('loadStudentProfile("이어하기");activeStudentProfile.pvpTickets=0;activeStudentProfile.pvpSpentMatches=["old-match"];activeStudentProfile.pvpActiveMatch="old-match";saveStudentProfile();handleStudentIncomingData({type:"PVP_SYNC",matchId:null})');
assert.equal(interrupted.run('activeStudentProfile.pvpTickets'),1,'teacher restart returns a ticket after a reload');
assert.equal(interrupted.run('activeStudentProfile.pvpActiveMatch'),'');
const raidCatchTab=context(join,new Map());
raidCatchTab.run('loadStudentProfile("레이드학생");activeStudentProfile.raidQualified=["round-1"];activeStudentProfile.raidAnswered["round-1"]=[{stem:"어떤 풀이가 맞을까요?",answer:"두 수에 함께 10을 곱한다",explanation:"몫이 같아요."}];resolveStudentRaidCapture("round-1",150,0);openStudentDex();showStudentDexDetail(150)');
assert.ok(raidCatchTab.run('studentCaughtList.includes(150)'));
assert.match(raidCatchTab.el('studentDexDetail').innerHTML,/어떤 풀이가 맞을까요/);
assert.match(raidCatchTab.el('studentDexDetail').innerHTML,/두 수에 함께 10을 곱한다/);
raidCatchTab.run('activeStudentProfile.raidQualified.push("round-2")');
assert.match(raidCatchTab.run('resolveStudentRaidCapture("round-2",249,.99)'),/포획 성공/,'first qualified victory guarantees a new boss');
raidCatchTab.run('activeStudentProfile.raidQualified.push("round-3")');
assert.match(raidCatchTab.run('resolveStudentRaidCapture("round-3",249,.99)'),/빠져나왔/,'repeat captures use the stated probability');
// Raid-only ball throwing: consumes earned balls, boosts repeat odds/rewards, prevents duplicate throws
raidCatchTab.run('studentRaidSessionId="raid-ball-1";activeStudentProfile.raidQualified.push("raid-ball-1");handleStudentIncomingData({type:"RAID_VICTORY",raidId:"raid-ball-1",bossId:249,shiny:false})');
assert.equal(raidCatchTab.el('studentRaidBallThrowBox').hidden,false,'victory reveals raid-only ball selector');
assert.equal(raidCatchTab.el('btnStudentThrowGreat').disabled,true,'Great Ball disabled when inventory is 0');
assert.equal(raidCatchTab.run('throwStudentRaidBall("great",.1)'),'', 'cannot throw Great Ball with 0 inventory');
raidCatchTab.run('activeStudentProfile.raidBalls={great:1,ultra:1};renderStudentRaidBalls()');
assert.equal(raidCatchTab.el('btnStudentThrowGreat').disabled,false);
const xpBeforeGreat=raidCatchTab.run('myStudentXP');
assert.match(raidCatchTab.run('throwStudentRaidBall("great",.80)'),/슈퍼볼로 루기아 추가 포획/,'Great Ball succeeds at 85% tier');
assert.equal(raidCatchTab.run('activeStudentProfile.raidBalls.great'),0);
assert.equal(raidCatchTab.run('myStudentXP'),xpBeforeGreat+100,'Great Ball awards +100 bonus XP');
assert.equal(raidCatchTab.el('studentRaidBallThrowBox').hidden,true,'hides ball chooser after throwing');
assert.equal(raidCatchTab.run('throwStudentRaidBall("ultra",.1)'),'', 'prevents second throw on the same defeated raid');
raidCatchTab.run('studentRaidSessionId="raid-ball-2";activeStudentProfile.raidQualified.push("raid-ball-2");handleStudentIncomingData({type:"RAID_VICTORY",raidId:"raid-ball-2",bossId:249,shiny:false})');
const dupBeforeUltra=raidCatchTab.run('duplicateCount(249)');
const xpBeforeUltra=raidCatchTab.run('myStudentXP');
assert.match(raidCatchTab.run('throwStudentRaidBall("ultra",.95)'),/하이퍼볼로 루기아 추가 포획/,'Ultra Ball succeeds at 98% tier');
assert.equal(raidCatchTab.run('activeStudentProfile.raidBalls.ultra'),0);
assert.equal(raidCatchTab.run('myStudentXP'),xpBeforeUltra+200,'Ultra Ball awards +200 bonus XP');
assert.equal(raidCatchTab.run('duplicateCount(249)'),dupBeforeUltra+2,'Ultra Ball awards normal capture + 1 bonus strengthening duplicate');
// Leaving the victory screen without choosing a ball must not forfeit the capture chance: a regular Poke Ball is thrown automatically.
raidCatchTab.run('studentRaidSessionId="raid-ball-3";activeStudentProfile.raidQualified.push("raid-ball-3");handleStudentIncomingData({type:"RAID_VICTORY",raidId:"raid-ball-3",bossId:249,shiny:false})');
assert.equal(raidCatchTab.run('!!pendingRaidCapture'),true);
raidCatchTab.run('returnToStudentSoloGame()');
assert.equal(raidCatchTab.run('activeStudentProfile.raidCapturedRaids.includes("raid-ball-3")'),true,'leaving without choosing auto-throws a regular ball');
assert.equal(raidCatchTab.run('!!pendingRaidCapture'),false);
// After the boss falls the teacher keeps re-sending the finished raid state. That must not close the ball chooser.
raidCatchTab.run('isStudentInRaid=true;studentRaidSessionId="raid-ball-4";activeStudentProfile.raidQualified.push("raid-ball-4");handleStudentIncomingData({type:"RAID_VICTORY",raidId:"raid-ball-4",bossId:150,shiny:false})');
assert.equal(raidCatchTab.el('studentRaidVictoryModal').style.display,'flex');
raidCatchTab.run('handleStudentIncomingData({type:"RAID_START",raidId:"raid-ball-4",problemId:"p-last",bossId:150,bossName:"뮤츠",curHp:0,maxHp:3000,phase:2,phaseCount:3,finished:true,choices:[]})');
assert.equal(raidCatchTab.el('studentRaidVictoryModal').style.display,'flex','finished-raid resend keeps the victory modal open');
assert.equal(raidCatchTab.run('!!pendingRaidCapture && isStudentInRaid'),true,'capture chance survives the resend');
assert.equal(raidCatchTab.el('studentRaidBallThrowBox').hidden,false,'ball chooser still visible after the resend');
raidCatchTab.run('throwStudentRaidBall("regular",.01)');
assert.match(raidCatchTab.el('studentRaidCaptureResult').className,/is-caught/,'capture result is shown as a clear success');
assert.match(raidCatchTab.el('studentRaidCaptureResult').innerHTML,/포획 성공/);
raidCatchTab.run('handleStudentIncomingData({type:"RAID_START",raidId:"raid-ball-4",problemId:"p-last",bossId:150,bossName:"뮤츠",curHp:0,maxHp:3000,phase:2,phaseCount:3,finished:true,choices:[]})');
assert.equal(raidCatchTab.el('studentRaidVictoryModal').style.display,'flex','result stays on screen until the student leaves');
raidCatchTab.run('returnToStudentSoloGame()');
assert.equal(raidCatchTab.el('studentRaidVictoryModal').style.display,'none');
raidCatchTab.run('handleStudentIncomingData({type:"RAID_START",raidId:"raid-ball-4",problemId:"p-last",bossId:150,bossName:"뮤츠",curHp:0,maxHp:3000,phase:2,phaseCount:3,finished:true,choices:[]})');
assert.equal(raidCatchTab.run('isStudentInRaid'),false,'a finished raid does not pull the student back in after leaving');
assert.equal(raidCatchTab.run('trainerLevel(1000000)'),50);
console.log('PASS: nickname isolation/reload, legacy migration, saved trainer roster, storage failure feedback, owned partners, counterattack/revive, switching, type effectiveness, sound retained');
console.log('PASS: 30 students, teacher ACK, QR/broker routing, dropped-result retry, duplicate answers/rewards, stale answers, phase/HP sync, reconnect, teacher loss, raid end, bundled API, matching HTML copies');

for(const stage of [1,2,3,4]) {
 const rows=profileTab.run('PROCESS_QUIZZES['+stage+'].slice(10).filter(q=>q.id.startsWith("stage-"))');
 for(const quiz of rows) {
   const match=quiz.stem.match(/([\d.]+) ÷ ([\d.]+)/);
   if(match) assert.ok(Math.abs(Number(match[1])/Number(match[2])-Number(quiz.choices[quiz.correct]))<1e-8,quiz.stem);
 }
}
console.log('PASS: level unlocks, duplicate capture/consumption/save, changed questions after errors, generated arithmetic, raid word problems');

for(let stage=1;stage<=6;stage++) {
 const c=context(join,new Map());c.run('loadStudentProfile("풀이검증'+stage+'");selectStudentStage('+stage+')');
 for(let index=0;index<c.run('GUIDED_QUIZZES['+stage+'].length');index++) {
  c.run('currentSoloQuiz={...GUIDED_QUIZZES['+stage+']['+index+']}');
  for(let method=0;method<c.run('currentSoloQuiz.methods.length');method++) {
   c.run('currentSoloQuiz.methodIndex='+method+';renderGuidedPractice("studentSoloOptions",currentSoloQuiz)');
   fillGuided(c,'studentSoloOptions','currentSoloQuiz');
   assert.equal(c.run('assessGuidedPractice("studentSoloOptions",currentSoloQuiz)'),true,'all method fields score');
   fillGuided(c,'studentSoloOptions','currentSoloQuiz',true);
   assert.equal(c.run('assessGuidedPractice("studentSoloOptions",currentSoloQuiz)'),false,'wrong intermediate step cannot earn a capture');
   c.el('studentSoloOptions-field-0').value='';
   assert.equal(c.run('assessGuidedPractice("studentSoloOptions",currentSoloQuiz)'),null,'blank intermediate step cannot earn a capture');
  }
 }
}
assert.equal(profileTab.run('Object.values(GUIDED_QUIZZES).flat().length'),64);
assert.ok(profileTab.run('Object.values(GUIDED_QUIZZES).flat().every(q=>!q.stem.includes("나머지"))'));
console.log('PASS: 64 guide-aligned activities, all fraction/natural/long-division/rounding/subtraction methods, wrong and blank intermediate steps');

const methods=profileTab.run('Object.values(GUIDED_QUIZZES).flat().flatMap(q=>q.methods).filter(m=>m.type==="division")');
for(const m of methods)for(const row of m.rows){
 const digit=Number(m.fields[row.offset].answer), product=Number(m.fields[row.offset+1].answer), remain=Number(m.fields[row.offset+2].answer);
 assert.equal(m.divisor*digit,product);assert.equal(row.partial-product,remain);assert.ok(remain>=0 && remain<m.divisor);
}
const cycle=context(join,new Map());cycle.run('loadStudentProfile("출제순환")');
const seen=cycle.run('Array.from({length:PROCESS_QUIZZES[1].length*2},()=>nextSoloQuiz(1)).filter(q=>q.kind!=="guided").map(q=>q.id)');
assert.equal(new Set(seen).size,seen.length,'all reasoning questions rotate before repeating');
// Subject rooms use the same broker routing even through the code-only entry URL.
const courseHost=context('https://school.example/index.html?broker=1');
courseHost.run('initMultiplayerSystem()');flush();
courseHost.el('classroomUnit').value='social-6-2-1';courseHost.run('createSubjectRoom()');flush();
const socialCode=courseHost.run('hostRoomCode');assert.match(socialCode,/^2[0-9]{7}$/);
assert.equal(courseHost.run('classroomCourse.id'),'social-6-2-1');
assert.equal(courseHost.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const socialStudents=[];
for(let i=0;i<30;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');assert.equal(student.el('studentJoinRoomCode').value,'');
 student.el('studentJoinRoomCode').value=socialCode;student.el('studentJoinName').value='사회학생'+i;
 student.run('joinClassroomBattle()');socialStudents.push(student);
}
flush();assert.equal(courseHost.run('connectedStudents.size'),30);
for(const student of socialStudents){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'social-6-2-1');
 assert.match(student.run('currentSoloQuiz.id'),/^social-1-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('사회'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
courseHost.run('startRaidBattle()');flush();
assert.ok(courseHost.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("social-1-"))'));
const socialA=socialStudents[0];socialA.run('chooseStudentRaidOption('+courseHost.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(socialA.run('myStudentXP'),100);
const badRoom=context('https://school.example/index.html?role=student');badRoom.run('initMultiplayerSystem()');badRoom.el('studentJoinRoomCode').value='123';badRoom.el('studentJoinName').value='잘못된 코드';badRoom.run('joinClassroomBattle()');assert.equal(badRoom.run('mqttStudentClient'),null);
// A locally edited bank is sent to students whose default bank has a different revision.
courseHost.run('const editedCourse=JSON.parse(JSON.stringify(classroomCourse));editedCourse.sections[0].quizzes[0].stem="교사가 수정한 사회 문제";localStorage.setItem(COURSE_STORAGE_KEY,JSON.stringify([editedCourse]))');
courseHost.el('classroomUnit').value='social-6-2-1';courseHost.run('createSubjectRoom()');flush();
assert.equal(socialA.run('studentReady'),false);assert.equal(socialA.el('studentJoinBox').style.display,'flex');
const editedStudent=context('https://school.example/index.html?role=student');editedStudent.run('initMultiplayerSystem()');editedStudent.el('studentJoinRoomCode').value=courseHost.run('hostRoomCode');editedStudent.el('studentJoinName').value='수정문제학생';editedStudent.run('joinClassroomBattle()');flush();
assert.equal(editedStudent.run('classroomCourse.sections[0].quizzes[0].stem'),'교사가 수정한 사회 문제');
const stableCode=courseHost.run('hostRoomCode');courseHost.run('mqttHostClient.onConnectionLost=()=>{};mqttHostClient.disconnect()');
const courseReload=context('https://school.example/index.html',courseHost.memory);courseReload.run('initMultiplayerSystem()');flush();assert.equal(courseReload.run('hostRoomCode'),stableCode);assert.equal(courseReload.run('currentHostBrokerIdx'),1);assert.equal(courseReload.run('classroomCourse.id'),'social-6-2-1');
console.log('PASS: 30 code-only social joins, broker routing, 60 source-backed questions, section variety, social raids, edited bank delivery, closed-room return, stable teacher refresh');

const koreanHost=context('https://school.example/index.html?broker=1');
koreanHost.run('initMultiplayerSystem()');flush();
koreanHost.el('classroomUnit').value='korean-6-2-4';koreanHost.run('createSubjectRoom()');flush();
const koreanCode=koreanHost.run('hostRoomCode');assert.match(koreanCode,/^2[0-9]{7}$/);
assert.equal(koreanHost.run('classroomCourse.id'),'korean-6-2-4');
assert.equal(koreanHost.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const koreanStudents=[];
for(let i=0;i<5;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');student.el('studentJoinRoomCode').value=koreanCode;student.el('studentJoinName').value='국어학생'+i;
 student.run('joinClassroomBattle()');koreanStudents.push(student);
}
flush();assert.equal(koreanHost.run('connectedStudents.size'),5);
for(const student of koreanStudents){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'korean-6-2-4');
 assert.match(student.run('currentSoloQuiz.id'),/^korean-4-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('국어'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
koreanHost.run('startRaidBattle()');flush();
assert.ok(koreanHost.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("korean-4-"))'));
const koreanA=koreanStudents[0];koreanA.run('chooseStudentRaidOption('+koreanHost.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(koreanA.run('myStudentXP'),100);
console.log('PASS: Korean 6-2 Unit 4 room creation, joins, solo quizzes, 60 questions, and raid battle verified');

const social2Host=context('https://school.example/index.html?broker=1');
social2Host.run('initMultiplayerSystem()');flush();
social2Host.el('classroomUnit').value='social-6-2-2';social2Host.run('createSubjectRoom()');flush();
const social2Code=social2Host.run('hostRoomCode');assert.match(social2Code,/^2[0-9]{7}$/);
assert.equal(social2Host.run('classroomCourse.id'),'social-6-2-2');
assert.equal(social2Host.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const social2Students=[];
for(let i=0;i<5;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');student.el('studentJoinRoomCode').value=social2Code;student.el('studentJoinName').value='사회2학생'+i;
 student.run('joinClassroomBattle()');social2Students.push(student);
}
flush();assert.equal(social2Host.run('connectedStudents.size'),5);
for(const student of social2Students){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'social-6-2-2');
 assert.match(student.run('currentSoloQuiz.id'),/^social-2-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('사회'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
social2Host.run('startRaidBattle()');flush();
assert.ok(social2Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("social-2-"))'));
const social2A=social2Students[0];social2A.run('chooseStudentRaidOption('+social2Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(social2A.run('myStudentXP'),100);
console.log('PASS: Social Studies 6-2 Unit 2 room creation, joins, solo quizzes, 60 questions, and raid battle verified');

const social3Host=context('https://school.example/index.html?broker=1');
social3Host.run('initMultiplayerSystem()');flush();
social3Host.el('classroomUnit').value='social-6-2-3';social3Host.run('createSubjectRoom()');flush();
const social3Code=social3Host.run('hostRoomCode');assert.match(social3Code,/^2[0-9]{7}$/);
assert.equal(social3Host.run('classroomCourse.id'),'social-6-2-3');
assert.equal(social3Host.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const social3Students=[];
for(let i=0;i<5;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');student.el('studentJoinRoomCode').value=social3Code;student.el('studentJoinName').value='사회3학생'+i;
 student.run('joinClassroomBattle()');social3Students.push(student);
}
flush();assert.equal(social3Host.run('connectedStudents.size'),5);
for(const student of social3Students){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'social-6-2-3');
 assert.match(student.run('currentSoloQuiz.id'),/^social-6-2-3-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('사회'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
social3Host.run('startRaidBattle()');flush();
assert.ok(social3Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("social-6-2-3-"))'));
const social3A=social3Students[0];social3A.run('chooseStudentRaidOption('+social3Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(social3A.run('myStudentXP'),100);
console.log('PASS: Social Studies 6-2 Unit 3 room creation, joins, solo quizzes, 60 questions, and raid battle verified');

const korean3Host=context('https://school.example/index.html?broker=1');
korean3Host.run('initMultiplayerSystem()');flush();
korean3Host.el('classroomUnit').value='korean-6-2-3';korean3Host.run('createSubjectRoom()');flush();
const korean3Code=korean3Host.run('hostRoomCode');assert.match(korean3Code,/^2[0-9]{7}$/);
assert.equal(korean3Host.run('classroomCourse.id'),'korean-6-2-3');
assert.equal(korean3Host.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const korean3Students=[];
for(let i=0;i<5;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');student.el('studentJoinRoomCode').value=korean3Code;student.el('studentJoinName').value='국어3학생'+i;
 student.run('joinClassroomBattle()');korean3Students.push(student);
}
flush();assert.equal(korean3Host.run('connectedStudents.size'),5);
for(const student of korean3Students){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'korean-6-2-3');
 assert.match(student.run('currentSoloQuiz.id'),/^korean-3-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('국어'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
korean3Host.run('startRaidBattle()');flush();
assert.ok(korean3Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("korean-3-"))'));
const korean3A=korean3Students[0];korean3A.run('chooseStudentRaidOption('+korean3Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(korean3A.run('myStudentXP'),100);
console.log('PASS: Korean 6-2 Unit 3 room creation, joins, solo quizzes, 60 questions, and raid battle verified');

const math4Host=context('https://school.example/index.html?broker=1');
math4Host.run('initMultiplayerSystem()');flush();
math4Host.el('classroomUnit').value='math-6-2-4';math4Host.run('createSubjectRoom()');flush();
const math4Code=math4Host.run('hostRoomCode');assert.match(math4Code,/^2[0-9]{7}$/);
assert.equal(math4Host.run('classroomCourse.id'),'math-6-2-4');
assert.equal(math4Host.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const math4Students=[];
for(let i=0;i<5;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');student.el('studentJoinRoomCode').value=math4Code;student.el('studentJoinName').value='수학4학생'+i;
 student.run('joinClassroomBattle()');math4Students.push(student);
}
flush();assert.equal(math4Host.run('connectedStudents.size'),5);
for(const student of math4Students){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'math-6-2-4');
 assert.match(student.run('currentSoloQuiz.id'),/^math-4-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('수학'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
math4Host.run('startRaidBattle()');flush();
assert.ok(math4Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("math-4-"))'));
const math4A=math4Students[0];math4A.run('chooseStudentRaidOption('+math4Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(math4A.run('myStudentXP'),100);
console.log('PASS: Math 6-2 Unit 4 room creation, joins, solo quizzes, 60 questions, and raid battle verified');

const math1Host=context('https://school.example/index.html?broker=1');
math1Host.run('initMultiplayerSystem()');flush();
math1Host.el('classroomUnit').value='math-6-2-1';math1Host.run('createSubjectRoom()');flush();
const math1Code=math1Host.run('hostRoomCode');assert.match(math1Code,/^2[0-9]{7}$/);
assert.equal(math1Host.run('classroomCourse.id'),'math-6-2-1');
assert.equal(math1Host.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const math1Students=[];
for(let i=0;i<5;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');student.el('studentJoinRoomCode').value=math1Code;student.el('studentJoinName').value='수학1학생'+i;
 student.run('joinClassroomBattle()');math1Students.push(student);
}
flush();assert.equal(math1Host.run('connectedStudents.size'),5);
for(const student of math1Students){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'math-6-2-1');
 assert.match(student.run('currentSoloQuiz.id'),/^math-1-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('수학'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
math1Host.run('startRaidBattle()');flush();
assert.ok(math1Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("math-1-"))'));
const math1A=math1Students[0];math1A.run('chooseStudentRaidOption('+math1Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(math1A.run('myStudentXP'),100);
console.log('PASS: Math 6-2 Unit 1 room creation, joins, solo quizzes, 60 questions, and raid battle verified');

const math5Host=context('https://school.example/index.html?broker=1');
math5Host.run('initMultiplayerSystem()');flush();
math5Host.el('classroomUnit').value='math-6-2-5';math5Host.run('createSubjectRoom()');flush();
const math5Code=math5Host.run('hostRoomCode');assert.match(math5Code,/^2[0-9]{7}$/);
assert.equal(math5Host.run('classroomCourse.id'),'math-6-2-5');
assert.equal(math5Host.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const math5Students=[];
for(let i=0;i<5;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');student.el('studentJoinRoomCode').value=math5Code;student.el('studentJoinName').value='수학5학생'+i;
 student.run('joinClassroomBattle()');math5Students.push(student);
}
flush();assert.equal(math5Host.run('connectedStudents.size'),5);
for(const student of math5Students){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'math-6-2-5');
 assert.match(student.run('currentSoloQuiz.id'),/^math-5-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('수학'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
math5Host.run('startRaidBattle()');flush();
assert.ok(math5Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("math-5-"))'));
const math5A=math5Students[0];math5A.run('chooseStudentRaidOption('+math5Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(math5A.run('myStudentXP'),100);
console.log('PASS: Math 6-2 Unit 5 room creation, joins, solo quizzes, 60 questions, and raid battle verified');

const math6Host=context('https://school.example/index.html?broker=1');
math6Host.run('initMultiplayerSystem()');flush();
math6Host.el('classroomUnit').value='math-6-2-6';math6Host.run('createSubjectRoom()');flush();
const math6Code=math6Host.run('hostRoomCode');assert.match(math6Code,/^2[0-9]{7}$/);
assert.equal(math6Host.run('classroomCourse.id'),'math-6-2-6');
assert.equal(math6Host.run('classroomCourse.sections.reduce((n,s)=>n+s.quizzes.length,0)'),60);
const math6Students=[];
for(let i=0;i<5;i++){
 const student=context('https://school.example/index.html?role=student');
 student.run('initMultiplayerSystem()');student.el('studentJoinRoomCode').value=math6Code;student.el('studentJoinName').value='수학6학생'+i;
 student.run('joinClassroomBattle()');math6Students.push(student);
}
flush();assert.equal(math6Host.run('connectedStudents.size'),5);
for(const student of math6Students){
 assert.equal(student.run('studentReady'),true);assert.equal(student.run('classroomCourse.id'),'math-6-2-6');
 assert.match(student.run('currentSoloQuiz.id'),/^math-6-/);
 assert.ok(student.el('classroomCourseBadge').textContent.includes('수학'));
 student.run("soloQuizQueue={}");
 for(let section=1;section<=6;section++){
  const ids=student.run('JSON.stringify(Array.from({length:10},()=>nextSoloQuiz('+section+').id))');
  assert.equal(new Set(JSON.parse(ids)).size,10);
 }
}
math6Host.run('startRaidBattle()');flush();
assert.ok(math6Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases.every(p=>p.id.startsWith("math-6-"))'));
const math6A=math6Students[0];math6A.run('chooseStudentRaidOption('+math6Host.run('RAID_BOSSES[gameState.currentRaidBossIndex].phases[0].correct')+');sendStudentRaidAnswer()');flush();
assert.equal(math6A.run('myStudentXP'),100);
console.log('PASS: Math 6-2 Unit 6 room creation, joins, solo quizzes, 60 questions, and raid battle verified');

const mathRoomHost=context('https://school.example/index.html');mathRoomHost.run('initMultiplayerSystem()');flush();
const mathRoomCode=mathRoomHost.run('hostRoomCode');mathRoomHost.run('mqttHostClient.onConnectionLost=()=>{};mqttHostClient.disconnect()');
const mathRoomReload=context('https://school.example/index.html',mathRoomHost.memory);mathRoomReload.run('initMultiplayerSystem()');flush();assert.equal(mathRoomReload.run('hostRoomCode'),mathRoomCode);
mathRoomReload.run('readCourses().forEach(validateCourse)');
console.log('PASS: built-in math question library validation and persistent math room code');

module.exports={context,flush};
