const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const os = require('os');
const { spawn } = require('child_process');

const DEVICE_IP   = process.env.DEVICE_IP   || process.env.TIMY_IP || 'localhost';
const DEVICE_PORT = parseInt(process.env.DEVICE_PORT || process.env.TIMY_PORT || '7788');
const PORT        = parseInt(process.env.PORT || '3000');

// localhost 연결 시 mock-timy.js 자동 실행
if (DEVICE_IP === 'localhost' || DEVICE_IP === '127.0.0.1') {
  const mock = spawn('node', [path.join(__dirname, 'mock-timy.js')], { stdio: 'inherit' });
  mock.on('error', (err) => console.error('[Mock] 실행 실패:', err.message));
  process.on('exit', () => mock.kill());
  console.log('[Mock] MyTown FacePass 시뮬레이터 자동 시작...\n');
}

// ── HTTP server ───────────────────────────────────────────────────────────────
const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url, `http://localhost`);

  // 정적 파일
  if (req.method === 'GET' && (urlObj.pathname === '/' || urlObj.pathname === '/index.html')) {
    fs.readFile(path.join(__dirname, 'public', 'index.html'), (err, data) => {
      if (err) { res.writeHead(500); res.end('Error'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
    return;
  }

  res.writeHead(404); res.end();
});

// ── WebSocket server (브라우저 ↔ 중계 서버) ──────────────────────────────────
const wss = new WebSocket.Server({ server });

let deviceWs        = null;
let deviceConnected = false;
let deviceSN        = '';

const DEVICE_MODE = process.env.DEVICE_MODE || 'client'; // 'client'|'server'

function broadcast(msg) {
  const data = JSON.stringify(msg);
  wss.clients.forEach(c => { if (c.readyState === WebSocket.OPEN) c.send(data); });
}

// 단말기 메시지 공통 처리
function handleDeviceMessage(ws, msg) {
  const logSafe = { ...msg };
  if (logSafe.record) logSafe.record = `[base64 ${logSafe.record.length}chars]`;
  if (logSafe.image)  logSafe.image  = `[base64 ${logSafe.image.length}chars]`;
  console.log('[단말기 ←]', JSON.stringify(logSafe));

  if (msg.cmd === 'reg') {
    deviceSN        = msg.sn || '';
    deviceConnected = true;
    ws.send(JSON.stringify({
      ret: 'reg', result: true,
      cloudtime: new Date().toISOString().replace('T', ' ').slice(0, 19),
      nosenduser: false,
    }));
    broadcast({ type: 'status', connected: true, sn: deviceSN });
    console.log(`[FacePass] 단말기 등록 완료 — SN: ${deviceSN}`);
    return;
  }
  if (msg.cmd === 'sendlog') {
    ws.send(JSON.stringify({ ret: 'sendlog', result: true }));
    broadcast({ type: 'event', data: msg });
    return;
  }
  broadcast({ type: 'response', data: msg });
}

// ── MODE A: 서버가 단말기에 접속 (로컬/Mock 환경) ───────────────────────────
function connectToDevice() {
  console.log(`[FacePass] 단말기 연결 중 → ws://${DEVICE_IP}:${DEVICE_PORT}`);
  const ws = new WebSocket(`ws://${DEVICE_IP}:${DEVICE_PORT}`);
  deviceWs = ws;

  ws.on('open', () => console.log('[FacePass] 소켓 연결됨 — reg 대기 중…'));
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    handleDeviceMessage(ws, msg);
  });
  ws.on('close', () => {
    deviceConnected = false; deviceWs = null;
    console.log('[FacePass] 단말기 연결 끊김 — 5초 후 재연결…');
    broadcast({ type: 'status', connected: false });
    setTimeout(connectToDevice, 5000);
  });
  ws.on('error', (err) => console.error('[FacePass] 오류:', err.message));
}

// ── MODE B: 단말기가 서버로 접속 (LTE/클라우드 환경) ────────────────────────
function listenForDevice() {
  const deviceServer = new WebSocket.Server({ port: DEVICE_PORT });
  console.log(`[FacePass] 단말기 접속 대기 중 → ws://0.0.0.0:${DEVICE_PORT}`);

  deviceServer.on('connection', (ws, req) => {
    console.log(`[FacePass] 단말기 접속 — ${req.socket.remoteAddress}`);
    deviceWs = ws;

    ws.on('message', (raw) => {
      let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
      handleDeviceMessage(ws, msg);
    });
    ws.on('close', () => {
      deviceConnected = false; deviceWs = null;
      console.log('[FacePass] 단말기 연결 끊김 — 재접속 대기 중…');
      broadcast({ type: 'status', connected: false });
    });
    ws.on('error', (err) => console.error('[FacePass] 오류:', err.message));
  });
}

// ── 브라우저 WebSocket 연결 처리 ─────────────────────────────────────────────
wss.on('connection', (ws, req) => {
  const ip = req.socket.remoteAddress;
  console.log(`[브라우저] 접속: ${ip}`);
  ws.send(JSON.stringify({ type: 'status', connected: deviceConnected, sn: deviceSN }));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    const logSafe = { ...msg };
    if (logSafe.record) logSafe.record = `[base64 ${logSafe.record.length}chars]`;
    console.log('[브라우저 →]', JSON.stringify(logSafe));

    if (!deviceConnected || !deviceWs) {
      ws.send(JSON.stringify({ type: 'error', message: 'MyTown FacePass 단말기가 연결되지 않았습니다.' }));
      return;
    }
    deviceWs.send(JSON.stringify(msg));
  });

  ws.on('close', () => console.log(`[브라우저] 연결 종료: ${ip}`));
});

// ── 시작 ─────────────────────────────────────────────────────────────────────
server.listen(PORT, '0.0.0.0', () => {
  const nets = os.networkInterfaces();
  let localIP = 'localhost';
  for (const ifaces of Object.values(nets)) {
    for (const iface of ifaces) {
      if (iface.family === 'IPv4' && !iface.internal) { localIP = iface.address; break; }
    }
    if (localIP !== 'localhost') break;
  }

  if (DEVICE_MODE === 'server') {
    listenForDevice();  // 단말기가 접속해 오는 모드 (LTE/클라우드)
  } else {
    connectToDevice();  // 서버가 단말기에 접속하는 모드 (로컬/Mock)
  }

  const modeLabel = DEVICE_MODE === 'server'
    ? `단말기 수신 포트: ws://0.0.0.0:${DEVICE_PORT}`
    : `단말기 접속 대상: ws://${DEVICE_IP}:${DEVICE_PORT}`;

  console.log(`
╔══════════════════════════════════════════════╗
║     MyTown FacePass 데모 서버 시작           ║
╠══════════════════════════════════════════════╣
║  브라우저:  http://localhost:${PORT}             ║
║  모바일:    http://${localIP}:${PORT}        ║
║  ${modeLabel.padEnd(44)}║
╚══════════════════════════════════════════════╝
`);
});
