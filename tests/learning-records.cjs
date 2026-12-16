const assert=require('node:assert/strict'),{context,flush}=require('./multiplayer.cjs');
const teacher=context('https://records.example/index.html');teacher.run('initMultiplayerSystem()');flush();teacher.run('applyClassroomCourse(readCourses().find(c=>c.id==="social-6-2-1"));openMultiplayerModal()');flush();
const url='https://records.example/index.html?role=student',students=['1 홍길동','2 김학생'].map(name=>{const c=context(url);c.run('initMultiplayerSystem();loadStudentProfile('+JSON.stringify(name)+')');c.el('studentJoinName').value=name;c.el('studentJoinRoomCode').value=teacher.run('hostRoomCode');c.run('joinClassroomBattle()');return c;});flush();
const quiz=teacher.run('JSON.stringify(classroomCourse.sections[0].quizzes[0])');
students[0].run('recordSoloLearning('+quiz+',false,1)');students[1].run('recordSoloLearning('+quiz+',true,0)');flush();
assert.equal(teacher.run('learningRecords.length'),2);assert.equal(teacher.run('learningAggregate(learningRecords,r=>r.courseId)[0].rate'),50);assert.equal(teacher.run('learningRecords[0].number'),'1');assert.equal(teacher.run('learningRecords[0].name'),'홍길동');assert.equal(teacher.run('"studentId" in learningRecords[0]'),false);
const csv=teacher.run('learningCsv(learningRecords)');assert.equal(csv.charCodeAt(0),0xFEFF);assert.ok(csv.includes('홍길동'));assert.ok(csv.includes('\r\n'));assert.ok(csv.includes('"오답"'));assert.ok(teacher.run('learningCsv([{...learningRecords[0],name:"=1+1"}])').includes("'=1+1"));
assert.equal(students[0].run('activeStudentProfile.learningPending.length'),0);assert.equal(students[0].run('activeStudentProfile.learningWrong.length'),1);
const wrong=students[0].run('JSON.stringify(activeStudentProfile.learningWrong[0].quiz)');students[0].run('toggleLearningReview()');assert.equal(students[0].run('learningReviewMode'),true);assert.equal(students[0].run('currentSoloQuiz.id'),JSON.parse(quiz).id);
const xp=students[0].run('myStudentXP');students[0].run('soloQuizChoice=currentSoloQuiz.correct;soloReadUnlockAt=0;sendStudentSoloAnswer()');flush();assert.ok(students[0].run('myStudentXP')>=xp+30);assert.equal(students[0].run('activeStudentProfile.learningWrong.length'),0);
const count=teacher.run('learningRecords.length');teacher.run('handleHostIncomingMessage({type:"LEARNING_EVENT",studentId:'+JSON.stringify(students[0].run('myStudentId'))+',record:learningRecords[0]})');flush();assert.equal(teacher.run('learningRecords.length'),count);
const reloaded=context('http://localhost/index.html',teacher.memory);assert.equal(reloaded.run('learningRecords.length'),count);
const pvpStudent=students[1].run('myStudentId');teacher.run('recordHostLearning('+JSON.stringify(pvpStudent)+','+quiz+',1,false,"pvp","test-pvp",2000)');flush();assert.equal(students[1].run('activeStudentProfile.learningWrong.length'),1);teacher.run('recordHostLearning('+JSON.stringify(pvpStudent)+','+quiz+',0,true,"raid","test-raid",1000)');flush();assert.equal(students[1].run('activeStudentProfile.learningWrong.length'),0);
const offline=students[0];offline.run('studentReady=false;recordSoloLearning('+wrong+',false,1)');assert.equal(offline.run('activeStudentProfile.learningPending.length'),1);offline.run('studentReady=true;flushLearningPending()');flush();assert.equal(offline.run('activeStudentProfile.learningPending.length'),0);
const before=teacher.run('learningRecords.length');teacher.run('handleHostIncomingMessage({type:"LEARNING_EVENT",studentId:"unknown",record:learningRecords[0]})');assert.equal(teacher.run('learningRecords.length'),before);
// 1-hour solo wrong-review deadline, guided quiz review, and single penalty enforcement
const penaltyStudent=students[0];
penaltyStudent.run('activeStudentProfile.learningWrong=[];learningReviewMode=false;studentCaughtList=[25,19];selectedStudentPokemon=25;saveStudentProfile();updateStudentHeaderStats()');
const guidedQuiz=penaltyStudent.run('JSON.stringify({...GUIDED_QUIZZES[1][0],methodIndex:0})');
penaltyStudent.run('recordSoloLearning('+guidedQuiz+',false,"")');
assert.equal(penaltyStudent.run('activeStudentProfile.learningWrong.length'),1,'guided solo miss enters wrong review');
const deadlineAt=penaltyStudent.run('activeStudentProfile.learningWrong[0].deadlineAt');
assert.ok(deadlineAt>Date.now()+50*60*1000,'solo wrong answer sets 1-hour review deadline');
assert.match(penaltyStudent.el('studentReviewButton').textContent,/남음/);
// Solving before deadline removes the wrong item without losing any Pokemon
penaltyStudent.run('toggleLearningReview();if(currentSoloQuiz.id===GUIDED_QUIZZES[1][0].id)recordSoloLearning(currentSoloQuiz,true,"ok")');
assert.equal(penaltyStudent.run('activeStudentProfile.learningWrong.length'),0);
assert.equal(penaltyStudent.run('studentCaughtList.length'),2,'completing wrong review in time keeps all Pokemon');
// Failing to complete wrong review within 1 hour removes exactly 1 Pokemon and does not repeat
penaltyStudent.run('learningReviewMode=false;recordSoloLearning('+quiz+',false,1)');
const expiredAt=penaltyStudent.run('activeStudentProfile.learningWrong[0].deadlineAt');
penaltyStudent.run('checkExpiredWrongReviews('+(expiredAt-1000)+')');
assert.equal(penaltyStudent.run('studentCaughtList.length'),2,'before 1 hour elapses no Pokemon is lost');
penaltyStudent.run('checkExpiredWrongReviews('+(expiredAt+1000)+')');
assert.equal(penaltyStudent.run('studentCaughtList.length'),1,'missing 1-hour review deadline removes 1 Pokemon');
assert.equal(penaltyStudent.el('studentReviewPenaltyBanner').hidden,false);
assert.match(penaltyStudent.el('studentReviewPenaltyText').textContent,/1시간/);
penaltyStudent.run('checkExpiredWrongReviews('+(expiredAt+5000)+')');
assert.equal(penaltyStudent.run('studentCaughtList.length'),1,'expired wrong item does not penalize twice');
// Raid/PvP misses remain reviewable without adding a solo 1-hour timeout penalty
teacher.run('recordHostLearning('+JSON.stringify(pvpStudent)+','+quiz+',1,false,"raid","test-raid-miss",1000)');flush();
assert.equal(students[1].run('activeStudentProfile.learningWrong.length'),1);
assert.equal(students[1].run('activeStudentProfile.learningWrong[0].deadlineAt'),null,'raid miss does not trigger solo 1-hour removal');
console.log('PASS: two students, 50% summary, duplicate protection, local reload, offline retry, CSV BOM/escaping, wrong review and identical XP rewards, raid/PVP outcomes, 1-hour wrong review penalty');
