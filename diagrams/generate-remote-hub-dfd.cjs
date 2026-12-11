/**
 * Генератор DFD-диаграммы Remote Hub: потоки данных (.excalidraw).
 * Запуск: node diagrams/generate-remote-hub-dfd.cjs
 * Пишет: diagrams/remote-hub-dfd.excalidraw
 *
 * Каналы IPC — из src/shared/ipc-contract.ts. Нотации DFD по шаблону навыка:
 * внешняя сущность — красный прямоугольник, процесс — голубой эллипс,
 * хранилище — зелёный прямоугольник с линией, поток — стрелка с подписью.
 */
const fs = require('fs');
const path = require('path');

let counter = 0;
const now = Date.now();

function base(type, x, y, w, h) {
  counter += 1;
  return {
    id: `el-${counter}`,
    type,
    x,
    y,
    width: w,
    height: h,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: 'a' + counter,
    roundness: null,
    seed: (counter * 7919 + 12345) % 2147483647,
    version: 1,
    versionNonce: (counter * 104729 + 54321) % 2147483647,
    isDeleted: false,
    boundElements: null,
    updated: now,
    link: null,
    locked: false
  };
}

function rect(x, y, w, h, text, { bg = '#ffc9c9', fs = 15, round = 3 } = {}) {
  const el = base('rectangle', x, y, w, h);
  el.backgroundColor = bg;
  el.roundness = { type: round };
  if (text) {
    el.text = text;
    el.fontSize = fs;
    el.fontFamily = 1;
    el.textAlign = 'center';
    el.verticalAlign = 'middle';
  }
  return el;
}

function ellipse(x, y, w, h, text, { bg = '#a5d8ff', fs = 15 } = {}) {
  const el = base('ellipse', x, y, w, h);
  el.backgroundColor = bg;
  if (text) {
    el.text = text;
    el.fontSize = fs;
    el.fontFamily = 1;
    el.textAlign = 'center';
    el.verticalAlign = 'middle';
  }
  return el;
}

function text(x, y, t, fs = 16, color = '#1e1e1e') {
  const lines = String(t).split('\n');
  const widest = Math.max(...lines.map((l) => l.length)) * fs * 0.6;
  const el = base('text', x, y, widest, fs * 1.2 * lines.length);
  el.text = t;
  el.fontSize = fs;
  el.fontFamily = 1;
  el.textAlign = 'left';
  el.verticalAlign = 'top';
  el.strokeColor = color;
  return el;
}

function arrow(x1, y1, x2, y2, { label, dashed = false } = {}) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const el = base('arrow', x1, y1, dx, dy);
  el.roundness = { type: 2 };
  el.points = [
    [0, 0],
    [dx, dy]
  ];
  el.startBinding = null;
  el.endBinding = null;
  if (dashed) el.strokeStyle = 'dashed';
  if (label) {
    return [el, text(Math.min(x1, x2) + 8, y1 - 26, label, 11, '#495057')];
  }
  return [el];
}

function line(x, y, w) {
  const el = base('line', x, y, w, 0);
  el.points = [
    [0, 0],
    [w, 0]
  ];
  el.startBinding = null;
  el.endBinding = null;
  return el;
}

const elements = [];

// --- заголовок ---
elements.push(text(60, 24, 'Remote Hub — потоки данных (DFD)', 28, '#1e1e1e'));
elements.push(text(60, 66, 'сплошная — запрос/команда · пунктирная — событие/ответ/поток', 13, '#6c6c74'));

// --- внешние сущности (красные) ---
elements.push(rect(40, 105, 150, 80, 'Пользователь', { bg: '#ffc9c9' }));
elements.push(rect(40, 360, 150, 70, 'Локальная\nфайловая система', { bg: '#ffc9c9' }));
elements.push(rect(1300, 100, 190, 370, 'SSH-сервер\n(ssh2: сессии, SFTP,\nтуннели)', { bg: '#ffc9c9' }));
elements.push(rect(1300, 550, 190, 70, 'VNC-сервер', { bg: '#ffc9c9' }));
elements.push(rect(1300, 700, 190, 70, 'RDP-сервер', { bg: '#ffc9c9' }));

// --- процессы (эллипсы) ---
elements.push(ellipse(280, 105, 220, 80, 'Рендерер (React)\nтерминал · SFTP · VNC · туннели', { fs: 14 }));
elements.push(ellipse(620, 105, 200, 80, 'IPC-мост\npreload ↔ ipcMain', { fs: 14 }));
elements.push(ellipse(940, 100, 210, 70, 'SessionManager\nssh2 · telnet-client', { fs: 14 }));
elements.push(ellipse(940, 250, 210, 70, 'SftpManager', { fs: 14 }));
elements.push(ellipse(940, 400, 210, 70, 'TunnelManager', { fs: 14 }));
elements.push(ellipse(940, 550, 210, 70, 'VncManager\nWS-мост :порт', { fs: 14 }));
elements.push(ellipse(940, 700, 210, 70, 'RdpManager\nmstsc + cmdkey', { fs: 14 }));

// --- хранилище данных (зелёное + линия) ---
elements.push(rect(620, 680, 200, 80, 'профили · настройки\nучётные (DPAPI)', { bg: '#96f2d7', fs: 13 }));
elements.push(line(620, 720, 200));

// --- потоки данных ---
elements.push(...arrow(190, 145, 280, 145, { label: '1 · ввод' }));
elements.push(...arrow(280, 172, 190, 172, { label: '2 · вывод', dashed: true }));
elements.push(...arrow(500, 145, 620, 145, { label: '3 · window.api' }));
elements.push(...arrow(620, 172, 500, 172, { label: '4 · события', dashed: true }));
elements.push(...arrow(820, 145, 940, 145, { label: '5 · session: open/close' }));
elements.push(...arrow(940, 172, 820, 172, { label: '6 · state/data', dashed: true }));
elements.push(...arrow(1150, 135, 1300, 135, { label: '7 · ssh2: stdin/stdout' }));
elements.push(...arrow(820, 285, 940, 285, { label: '8 · sftp: list/up/down/mkdir' }));
elements.push(...arrow(1150, 285, 1300, 285, { label: '9 · SFTP: read/write' }));
elements.push(...arrow(820, 435, 940, 435, { label: '10 · tunnels: add/stop/list' }));
elements.push(...arrow(1150, 435, 1300, 435, { label: '11 · forwardOut (TCP)' }));
elements.push(...arrow(820, 585, 940, 585, { label: '12 · vnc: open/close' }));
elements.push(...arrow(1150, 585, 1300, 585, { label: '13 · RFB: кадры' }));
elements.push(...arrow(820, 735, 940, 735, { label: '15 · rdp: launch/exited' }));
elements.push(...arrow(1150, 735, 1300, 735, { label: '16 · .rdp + cmdkey' }));
elements.push(...arrow(720, 185, 720, 680, { label: '17 · профили · настройки\nучётные (DPAPI)' }));
elements.push(...arrow(660, 185, 190, 395, { label: '18 · fs: mkdir/rename/delete' }));

// --- WebSocket-поток noVNC: ортогональный маршрут в обход IPC ---
{
  // вниз мимо левого края хранилища, вправо под ним, вверх к VncManager
  const ws = base('arrow', 450, 185, 490, 585);
  ws.strokeStyle = 'dashed';
  ws.roundness = { type: 2 };
  ws.points = [
    [0, 0],
    [0, 585],
    [490, 585],
    [490, -185]
  ];
  ws.startBinding = null;
  ws.endBinding = null;
  elements.push(ws, text(456, 782, '14 · WS: noVNC ↔ мост', 11, '#495057'));
}

const file = {
  type: 'excalidraw',
  version: 2,
  source: 'https://excalidraw.com',
  elements,
  appState: {
    viewBackgroundColor: '#ffffff',
    gridSize: 20
  },
  files: {}
};

const out = path.join(__dirname, 'remote-hub-dfd.excalidraw');
fs.writeFileSync(out, JSON.stringify(file, null, 2));
console.log(`OK: ${out} — ${elements.length} elements`);
