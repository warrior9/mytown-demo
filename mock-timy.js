/**
 * MyTown FacePass 안면인식 단말기 가상 시뮬레이터
 * - ws://localhost:7788 에서 실행
 * - server.js(중계 서버)가 연결되면 자동으로 reg 전송
 * - setuserinfo / opendoor 명령 응답
 * - 5~15초마다 랜덤 안면인증 이벤트(sendlog) 자동 발생
 */

const WebSocket = require('ws');

const PORT = parseInt(process.env.MOCK_PORT || '7788');
const SN   = 'DEMO-MYTOWN-001';

const wss = new WebSocket.Server({ port: PORT });

// 등록된 사용자 목록 (메모리)
const users = {};

// 데모용 랜덤 이름
const DEMO_NAMES = ['김민준', '이서연', '박지훈', '최예린', '정도윤', '강하은', '윤시우', '임수아'];

function timestamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

function log(dir, msg) {
  const icon = dir === '→' ? '\x1b[36m→\x1b[0m' : '\x1b[33m←\x1b[0m';
  console.log(`[${timestamp()}] ${icon}  ${msg}`);
}

wss.on('connection', (ws) => {
  console.log('\n\x1b[32m[MOCK] 중계 서버 연결됨\x1b[0m');

  // ── 1. 단말기 등록 메시지 전송 ───────────────────────────────────────────
  const regMsg = {
    cmd: 'reg',
    sn: SN,
    cpusn: 'CPU-MOCK-9999',
    devinfo: {
      modelname: 'MyTown-FacePass-V1',
      usersize: 5000,
      facesize: 5000,
      logsize: 100000,
      useduser: Object.keys(users).length,
      usedface: Object.keys(users).length,
      usedlog: 0,
      firmware: 'mock v1.0',
      time: timestamp(),
      mac: '00-11-22-33-44-55',
    },
  };
  ws.send(JSON.stringify(regMsg));
  log('→', `reg 전송 (SN: ${SN})`);

  // ── 2. 명령 수신 처리 ────────────────────────────────────────────────────
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    const cmd = msg.cmd;
    const safeLog = { ...msg };
    if (safeLog.record) safeLog.record = `[base64 ${safeLog.record.length}chars]`;
    log('←', `수신: ${JSON.stringify(safeLog)}`);

    // 서버의 reg 응답 → 무시
    if (msg.ret === 'reg') return;

    // sendlog ack → 무시
    if (msg.ret === 'sendlog') return;

    // setuserinfo : 사용자 등록
    if (cmd === 'setuserinfo') {
      const { enrollid, name, backupnum } = msg;
      users[enrollid] = { name, backupnum, registeredAt: timestamp() };

      setTimeout(() => {
        const res = { ret: 'setuserinfo', enrollid, sn: SN, result: true };
        ws.send(JSON.stringify(res));
        log('→', `setuserinfo 응답: 등록 성공 (ID:${enrollid}, ${name})`);
        console.log(`\x1b[32m  ✅ 등록된 사용자 목록:\x1b[0m`, users);
      }, 600);
      return;
    }

    // opendoor : 문 열기
    if (cmd === 'opendoor') {
      setTimeout(() => {
        const res = { ret: 'opendoor', sn: SN, result: true };
        ws.send(JSON.stringify(res));
        log('→', '문 열기 성공');
        console.log('\x1b[33m  🚪 [MOCK] 출입문 OPEN 신호 출력\x1b[0m');
      }, 300);
      return;
    }

    // getuserinfo
    if (cmd === 'getuserinfo') {
      const user = users[msg.enrollid];
      const res = user
        ? { ret: 'getuserinfo', sn: SN, result: true, enrollid: msg.enrollid, name: user.name, backupnum: msg.backupnum, admin: 0 }
        : { ret: 'getuserinfo', sn: SN, result: false, reason: 1 };
      ws.send(JSON.stringify(res));
      return;
    }

    // deleteuser
    if (cmd === 'deleteuser') {
      delete users[msg.enrollid];
      ws.send(JSON.stringify({ ret: 'deleteuser', sn: SN, result: true }));
      log('→', `사용자 삭제 (ID:${msg.enrollid})`);
      return;
    }

    // 나머지 명령 → 기본 성공 응답
    ws.send(JSON.stringify({ ret: cmd, sn: SN, result: true }));
  });

  // ── 3. 랜덤 안면인증 이벤트 (sendlog) ───────────────────────────────────
  let authTimer;

  function scheduleAuthEvent() {
    const delay = (5 + Math.random() * 10) * 1000; // 5~15초
    authTimer = setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) return;

      const registeredIds = Object.keys(users);
      let enrollid, name, access;

      if (registeredIds.length > 0 && Math.random() > 0.25) {
        // 등록된 사용자 인증 성공 (75%)
        enrollid = parseInt(registeredIds[Math.floor(Math.random() * registeredIds.length)]);
        name     = users[enrollid].name;
        access   = 1;
      } else {
        // 미등록자 인증 실패 (25%) 또는 등록자 없을 때
        enrollid = 0;
        name     = DEMO_NAMES[Math.floor(Math.random() * DEMO_NAMES.length)];
        access   = 0;
      }

      const event = {
        cmd: 'sendlog',
        sn: SN,
        enrollid,
        name,
        time: timestamp(),
        verifymode: 8,   // 안면인식
        access,
        temperature: (36.0 + Math.random() * 1.2).toFixed(1),
      };

      ws.send(JSON.stringify(event));
      log('→', `sendlog: ${name} | 안면인식 | ${access === 1 ? '✅ 인증성공 → 문열림' : '❌ 인증실패'}`);

      scheduleAuthEvent();
    }, delay);
  }

  scheduleAuthEvent();

  ws.on('close', () => {
    clearTimeout(authTimer);
    console.log('\x1b[31m[MOCK] 중계 서버 연결 끊김\x1b[0m\n');
  });
});

console.log(`
╔══════════════════════════════════════════════╗
║     MyTown FacePass 단말기 시뮬레이터 (Mock Server)     ║
╠══════════════════════════════════════════════╣
║  WebSocket:  ws://localhost:${PORT}              ║
║  SN:         ${SN}       ║
║                                              ║
║  동작:                                       ║
║  - 연결 시 reg 자동 전송                     ║
║  - setuserinfo / opendoor 응답               ║
║  - 5~15초마다 랜덤 안면인증 이벤트 발생      ║
╚══════════════════════════════════════════════╝
`);
