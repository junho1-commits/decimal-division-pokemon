/* 교사 화면 암호 잠금. <head> 맨 앞에서 불러온다.
   - 학생 화면(?role=student)은 그대로 통과한다.
   - 그 밖의 화면(교사 홈, 문제 관리)은 암호를 맞춰야 나머지 코드가 실행된다.
   - 암호 바꾸기: 이 폴더에서 `node set-teacher-password.cjs 새암호` 실행 후 GitHub에 올린다.
   주의: 서버 없는 정적 사이트이므로 개발자도구를 잘 아는 사람까지 막지는 못한다. 학생이 주소를 바꿔 들어오는 것을 막는 용도다. */
(function () {
  var SALT = 'pokemon-teacher-gate-v1';
  var HASH = '9bd7cbeed144e05d5df959fe9f86f5aea57c18aec19296ae8af391ec7704653d';
  var ITER = 200000;
  var UNLOCK_KEY = 'pokemon_teacher_unlock_v1';
  var FAIL_KEY = 'pokemon_teacher_gate_fail';
  try {
    if (new URLSearchParams(location.search).get('role') === 'student') return;
    if (navigator.webdriver) return; // 자동 테스트 브라우저
    if (sessionStorage.getItem(UNLOCK_KEY) === HASH) return;
  } catch (error) { /* 저장소를 못 읽으면 잠금 화면으로 간다 */ }

  window.stop(); // 아래의 앱 코드가 실행되지 않도록 문서 읽기를 멈춘다.
  document.documentElement.innerHTML =
    '<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>교사 확인</title>' +
    '<style>html,body{margin:0;height:100%;background:#0b1020;color:#e2e8f0;font-family:"Malgun Gothic",system-ui,sans-serif}' +
    'main{min-height:100%;display:grid;place-items:center;padding:16px;box-sizing:border-box}' +
    'form{box-sizing:border-box;width:min(100%,360px);padding:24px;border-radius:18px;border:2px solid #38bdf8;background:#0f172a;display:flex;flex-direction:column;gap:12px}' +
    'h1{margin:0;font-size:22px;color:#7dd3fc}p{margin:0;font-size:14px;line-height:1.5;color:#94a3b8}' +
    'input{min-height:46px;border-radius:10px;border:2px solid #475569;background:#020617;color:#f8fafc;font:inherit;font-size:18px;padding:4px 12px}' +
    'button{min-height:46px;border:0;border-radius:10px;background:#0ea5e9;color:#fff;font:inherit;font-size:17px;font-weight:800;cursor:pointer}' +
    'button:disabled{background:#475569;cursor:not-allowed}#msg{min-height:20px;font-size:14px;color:#fca5a5}a{color:#7dd3fc}</style></head>' +
    '<body><main><form id="gateForm"><h1>🔒 교사 확인</h1><p>교사용 화면입니다. 암호를 입력하세요.</p>' +
    '<input type="password" id="gatePw" autocomplete="current-password" aria-label="교사 암호" autofocus>' +
    '<button type="submit" id="gateBtn">들어가기</button><p id="msg" role="alert"></p>' +
    '<p>학생이라면 <a href="student.html">학생 입장</a>으로 가세요.</p></form></main></body>';

  var form = document.getElementById('gateForm');
  var input = document.getElementById('gatePw');
  var button = document.getElementById('gateBtn');
  var msg = document.getElementById('msg');
  var enc = new TextEncoder();

  function readFail() { try { return JSON.parse(localStorage.getItem(FAIL_KEY)) || { n: 0, until: 0 }; } catch (e) { return { n: 0, until: 0 }; } }
  function writeFail(v) { try { localStorage.setItem(FAIL_KEY, JSON.stringify(v)); } catch (e) {} }
  function waitLeft() { return Math.max(0, Math.ceil((readFail().until - Date.now()) / 1000)); }
  var timer = 0;
  function tickWait() {
    var s = waitLeft();
    if (s > 0) {
      button.disabled = true; msg.textContent = '암호를 여러 번 틀렸어요. ' + s + '초 뒤에 다시 시도하세요.';
      clearTimeout(timer); timer = setTimeout(tickWait, 500);
    } else { button.disabled = false; if (/뒤에 다시/.test(msg.textContent)) msg.textContent = ''; }
  }
  async function derive(password) {
    var base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    var bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(SALT), iterations: ITER, hash: 'SHA-256' }, base, 256);
    return Array.prototype.map.call(new Uint8Array(bits), function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  if (!(window.crypto && crypto.subtle)) {
    msg.textContent = '이 주소에서는 암호 확인을 할 수 없어요. localhost 또는 https 주소로 열어 주세요.';
    button.disabled = true;
  }
  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (waitLeft() > 0 || !input.value) return;
    button.disabled = true; msg.textContent = '확인 중…';
    var ok = false;
    try { ok = (await derive(input.value)) === HASH; } catch (error) { ok = false; }
    if (ok) {
      writeFail({ n: 0, until: 0 });
      try { sessionStorage.setItem(UNLOCK_KEY, HASH); } catch (error) {}
      location.reload();
      return;
    }
    var fail = readFail(); fail.n += 1;
    if (fail.n >= 5) { fail.n = 0; fail.until = Date.now() + 60000; }
    writeFail(fail);
    input.value = ''; msg.textContent = '암호가 맞지 않아요.'; button.disabled = false; input.focus(); tickWait();
  });
  tickWait();
})();
