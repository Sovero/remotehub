/**
 * Генератор sequence-диаграммы Remote Hub: жизненный цикл SSH-сессии (.excalidraw).
 * Запуск: node diagrams/generate-remote-hub-sequence.cjs
 * Пишет: diagrams/remote-hub-session-sequence.excalidraw
 *
 * Каналы IPC взяты из src/shared/ipc-contract.ts (session:open/input/close/state/data).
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

function rect(x, y, w, h, text, { bg = '#a5d8ff', fs = 15, round = 3 } = {}) {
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
    return [el, text(Math.min(x1, x2) + 10, y1 - 26, label, 14, '#495057')];
  }
  return [el];
}

function line(x, y, h) {
  const el = base('line', x, y, 0, h);
  el.strokeStyle = 'dashed';
  el.points = [
    [0, 0],
    [0, h]
  ];
  el.startBinding = null;
  el.endBinding = null;
  return el;
}

// --- участники: [подпись, x, ширина, цвет] ---
const parts = [
  ['Пользователь', 60, 140, '#e7f5ff'],
  ['Рендерер (React)', 300, 160, '#b2f2bb'],
  ['Мост (preload)', 540, 130, '#ffd43b'],
  ['Main (SessionManager)', 770, 170, '#a5d8ff'],
  ['SSH-сервер', 1030, 170, '#ffc9c9']
];
const cx = parts.map((p) => p[1] + p[2] / 2); // центры линий жизни

const OBJECT_Y = 130;
const OBJECT_H = 50;
const LIFE_Y = 180;
const LIFE_H = 650; // до y=830

const elements = [];

// --- заголовок ---
elements.push(text(60, 24, 'Remote Hub — жизненный цикл SSH-сессии', 28, '#1e1e1e'));
elements.push(text(60, 70, 'от двойного клика в дереве профилей до потока данных в терминале', 15, '#6c6c74'));
elements.push(text(60, 96, 'сплошная стрелка — вызов, пунктирная — событие/ответ', 13, '#adb5bd'));

// --- участники + линии жизни ---
parts.forEach((p, i) => {
  elements.push(rect(p[1], OBJECT_Y, p[2], OBJECT_H, p[0], { bg: p[3], fs: 16 }));
  elements.push(line(cx[i], LIFE_Y, LIFE_H));
});

// --- сообщения: [from, to, y, label, dashed] ---
const messages = [
  { from: 0, to: 1, y: 220, label: '1 · двойной клик по хосту', dashed: false },
  { from: 1, to: 2, y: 270, label: '2 · session:open {sessionId, host}', dashed: false },
  { from: 2, to: 3, y: 320, label: '3 · ipcRenderer.invoke', dashed: false },
  { from: 3, to: 4, y: 370, label: '4 · Client.connect() — TCP + хендшейк', dashed: false },
  { from: 3, to: 1, y: 420, label: '5 · session:state {connecting}', dashed: true },
  { from: 4, to: 3, y: 470, label: '6 · ready', dashed: true },
  { from: 3, to: 1, y: 520, label: '7 · session:state {connected}', dashed: true },
  { from: 3, to: 1, y: 570, label: '8 · session:data {base64}', dashed: true },
  { from: 1, to: 3, y: 620, label: '9 · session:input (клавиши)', dashed: false },
  { from: 3, to: 4, y: 670, label: '10 · stdin', dashed: false },
  { from: 1, to: 3, y: 720, label: '11 · session:close', dashed: false },
  { from: 3, to: 4, y: 770, label: '12 · end() / dispose', dashed: false }
];

messages.forEach((m) => {
  elements.push(...arrow(cx[m.from], m.y, cx[m.to], m.y, { label: m.label, dashed: m.dashed }));
});

// --- активация на Main (сессия живёт с 4 по 10) ---
elements.push(rect(cx[3] - 5, 370, 10, 300, null, { bg: '#ffd43b', round: 2 }));

// --- примечание ---
elements.push(
  text(
    60,
    856,
    'Пароль и SSH-ключи берутся из CredentialSet (DPAPI) — секреты не покидают main.\n' +
      'Если пароль не сохранён: session:state {auth-required} → диалог → session:auth {password}.',
    13,
    '#6c6c74'
  )
);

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

const out = path.join(__dirname, 'remote-hub-session-sequence.excalidraw');
fs.writeFileSync(out, JSON.stringify(file, null, 2));
console.log(`OK: ${out} — ${elements.length} elements`);
