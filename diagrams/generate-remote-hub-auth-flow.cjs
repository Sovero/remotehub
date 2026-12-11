/**
 * Генератор flowchart-диаграммы Remote Hub: ветвление аутентификации SSH (.excalidraw).
 * Запуск: node diagrams/generate-remote-hub-auth-flow.cjs
 * Пишет: diagrams/remote-hub-auth-flow.excalidraw
 *
 * Логика — по src/main/sessions/config.ts (resolveAuth) и ssh-session.ts
 * (ready / isAuthFailure / auth-required / диалог пароля / retryWithPassword).
 * Соглашения по шаблону навыка: шаги — зелёные прямоугольники, решения — ромбы,
 * старт/конец — эллипсы.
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

function rect(x, y, w, h, text, { bg = '#b2f2bb', fs = 14, round = 3 } = {}) {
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

function diamond(x, y, w, h, text, { bg = '#ffd43b', fs = 14 } = {}) {
  const el = base('diamond', x, y, w, h);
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

function ellipse(x, y, w, h, text, { bg = '#96f2d7', fs = 13 } = {}) {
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

function text(x, y, t, fs = 12, color = '#495057') {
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
  if (label) return [el, text(Math.min(x1, x2) + 4, y1 - 20, label)];
  return [el];
}

/** Многоточечная стрелка: старт (x,y), points — относительные смещения.
 *  x/y/width/height нормализуются по bounding box точек. */
function polyArrow(x, y, points, { label, labelX, labelY } = {}) {
  const minDx = Math.min(0, ...points.map((p) => p[0]));
  const maxDx = Math.max(0, ...points.map((p) => p[0]));
  const minDy = Math.min(0, ...points.map((p) => p[1]));
  const maxDy = Math.max(0, ...points.map((p) => p[1]));
  const el = base('arrow', x + minDx, y + minDy, maxDx - minDx, maxDy - minDy);
  el.roundness = { type: 2 };
  el.points = points;
  el.startBinding = null;
  el.endBinding = null;
  if (label) return [el, text(labelX ?? x + 4, labelY ?? y - 20, label)];
  return [el];
}

const elements = [];

// --- заголовок ---
elements.push(text(60, 24, 'Remote Hub — подключение SSH: ветвление аутентификации', 26, '#1e1e1e'));
elements.push(text(60, 66, 'логика resolveAuth() и SshSession · src/main/sessions/', 13, '#6c6c74'));

// --- средняя колонка: основной поток ---
elements.push(ellipse(680, 90, 140, 80, 'Двойной клик\nпо хосту (SSH)'));
elements.push(rect(650, 210, 200, 70, 'session:open →\nresolveAuth()'));
elements.push(diamond(640, 330, 220, 110, 'Набор учётных\ndанных есть?'));
elements.push(rect(650, 480, 200, 70, 'ssh2 Client.connect()\n+ state {connecting}'));
elements.push(diamond(640, 600, 220, 110, 'ready?'));
elements.push(diamond(640, 760, 220, 110, 'Ошибка\nаутентификации?'));
elements.push(diamond(640, 920, 220, 110, 'Пароль из диалога\nуже пробовали?'));
elements.push(rect(650, 1080, 200, 70, 'session:state\n{auth-required}'));
elements.push(rect(650, 1200, 200, 70, 'Диалог пароля\n(рендерер)'));
elements.push(rect(650, 1320, 200, 70, 'session:auth →\nretryWithPassword()'));

// --- успех (справа вверху) ---
elements.push(rect(900, 610, 230, 80, 'shell() → session:state\n{connected}'));
elements.push(ellipse(940, 750, 150, 80, 'Сессия активна:\nпоток данных'));

// --- ошибки (справа ниже) ---
elements.push(rect(900, 880, 280, 90, 'error: хост недоступен\n(ECONNREFUSED · timeout · DNS)', { bg: '#ffc9c9' }));
elements.push(ellipse(920, 1010, 140, 70, 'Ошибка', { bg: '#ffc9c9' }));
elements.push(rect(900, 1100, 230, 70, 'error: неверный пароль', { bg: '#ffc9c9' }));
elements.push(ellipse(940, 1200, 140, 70, 'Ошибка', { bg: '#ffc9c9' }));

// --- левая колонка: решения по набору учётных данных ---
elements.push(diamond(40, 450, 200, 100, 'passwordMode\n= stored?'));
elements.push(diamond(40, 620, 200, 100, 'keyFile\nзадан?'));
elements.push(diamond(40, 790, 200, 100, 'useAgent?'));
elements.push(diamond(40, 960, 200, 100, 'dialogPassword?'));
elements.push(rect(40, 1120, 200, 70, 'Пустая\nаутентификация'));

// --- листья аутентификации (голубые) ---
elements.push(rect(280, 450, 180, 70, 'Пароль (DPAPI)', { bg: '#a5d8ff' }));
elements.push(rect(280, 620, 180, 70, 'Ключ + фраза\n(DPAPI)', { bg: '#a5d8ff' }));
elements.push(rect(280, 790, 180, 70, 'Агент Windows\n(openssh-ssh-agent)', { bg: '#a5d8ff' }));
elements.push(rect(280, 960, 180, 70, 'Пароль из\nдиалога', { bg: '#a5d8ff' }));

// --- основной поток (вертикаль) ---
elements.push(...arrow(750, 170, 750, 210));
elements.push(...arrow(750, 280, 750, 330));
elements.push(...arrow(750, 440, 750, 480, { label: 'нет набора' }));
elements.push(...arrow(750, 550, 750, 600));
elements.push(...arrow(750, 710, 750, 760));
elements.push(...arrow(750, 870, 750, 920, { label: 'да' }));
elements.push(...arrow(750, 1030, 750, 1080, { label: 'нет' }));
elements.push(...arrow(750, 1150, 750, 1200));
elements.push(...arrow(750, 1270, 750, 1320));

// --- D1 «да» → левая колонка ---
elements.push(...arrow(640, 385, 240, 500, { label: 'да' }));
// --- D2 «да» → успех ---
elements.push(...arrow(860, 650, 900, 650, { label: 'да' }));
elements.push(...arrow(1015, 690, 1015, 750));
// --- D3 «нет» → хост недоступен (диагональ вниз-вправо) ---
elements.push(...arrow(860, 815, 900, 925, { label: 'нет' }));
elements.push(...arrow(990, 970, 990, 1010));
// --- D4 «да» → неверный пароль (диагональ вниз-вправо) ---
elements.push(...arrow(860, 975, 900, 1115, { label: 'да' }));
elements.push(...arrow(1015, 1170, 1015, 1200));

// --- левая колонка: «да» вправо к листьям, «нет» вниз ---
elements.push(...arrow(240, 500, 280, 485, { label: 'да' }));
elements.push(...arrow(140, 550, 140, 620, { label: 'нет' }));
elements.push(...arrow(240, 670, 280, 655, { label: 'да' }));
elements.push(...arrow(140, 720, 140, 790, { label: 'нет' }));
elements.push(...arrow(240, 840, 280, 825, { label: 'да' }));
elements.push(...arrow(140, 890, 140, 960, { label: 'нет' }));
elements.push(...arrow(240, 1010, 280, 995, { label: 'да' }));
elements.push(...arrow(140, 1060, 140, 1120, { label: 'нет' }));

// --- шина слияния: листья → connect ---
elements.push(...polyArrow(460, 485, [[0, 0], [100, 0], [100, 60], [190, 60]]));
elements.push(...polyArrow(460, 655, [[0, 0], [100, 0], [100, -110], [190, -110]]));
elements.push(...polyArrow(460, 825, [[0, 0], [100, 0], [100, -280], [190, -280]]));
elements.push(...polyArrow(460, 995, [[0, 0], [100, 0], [100, -450], [190, -450]]));
elements.push(...polyArrow(240, 1155, [[0, 0], [320, 0], [320, -610], [410, -610]]));

// --- цикл диалога: retryWithPassword → connect ---
elements.push(...polyArrow(650, 1355, [[0, 0], [-90, 0], [-90, -810], [90, -810]], { label: 'повтор с паролем', labelX: 566, labelY: 1340 }));

// --- примечание ---
elements.push(
  text(
    60,
    1415,
    'Без набора: пароль из запроса или пустая аутентификация → auth-ошибка → цикл диалога\n' +
      '(auth-required → session:auth → retryWithPassword); повторный провал после диалога → «error: неверный пароль».',
    12,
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

const out = path.join(__dirname, 'remote-hub-auth-flow.excalidraw');
fs.writeFileSync(out, JSON.stringify(file, null, 2));
console.log(`OK: ${out} — ${elements.length} elements`);
