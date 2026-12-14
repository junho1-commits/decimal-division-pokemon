// 사용법: node set-teacher-password.cjs 새암호
// teacher-gate.js 안의 암호 해시를 새 암호의 해시로 바꾼다. (암호 자체는 저장되지 않는다.)
const fs = require('node:fs');
const path = require('node:path');
const { pbkdf2Sync } = require('node:crypto');
const password = process.argv[2];
if (!password || password.length < 6) {
  console.error('사용법: node set-teacher-password.cjs 새암호   (6자 이상, 추측하기 어려운 암호를 쓰세요)');
  process.exit(1);
}
const file = path.join(__dirname, 'teacher-gate.js');
let source = fs.readFileSync(file, 'utf8');
const salt = /var SALT = '([^']+)'/.exec(source)[1];
const iter = Number(/var ITER = (\d+)/.exec(source)[1]);
const hash = pbkdf2Sync(password, salt, iter, 32, 'sha256').toString('hex');
source = source.replace(/var HASH = '[^']*';/, "var HASH = '" + hash + "';");
fs.writeFileSync(file, source);
console.log('암호를 바꿨습니다. 변경된 teacher-gate.js를 GitHub에 올려야 학생·교사 화면에 적용됩니다.');
