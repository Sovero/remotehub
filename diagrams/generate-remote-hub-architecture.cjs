/**
 * Генератор диаграммы архитектуры Remote Hub (.excalidraw).
 * Запуск: node diagrams/generate-remote-hub-architecture.cjs
 * Пишет: diagrams/remote-hub-architecture.excalidraw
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

function container(x, y, w, h, label, bg) {
  return [rect(x, y, w, h, null, { bg }), text(x + 16, y + 12, label, 18, '#1e1e1e')];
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
    return [el, text((x1 + x2) / 2 - label.length * 7, y1 - 28, label, 14, '#495057')];
  }
  return [el];
}

const elements = [];

// --- заголовок ---
elements.push(text(900, 36, 'Remote Hub — архитектура приложения', 28, '#1e1e1e'));
elements.push(text(900, 84, 'Electron · React · SSH · Telnet · RDP · VNC · SFTP', 15, '#6c6c74'));

// --- рендерер ---
elements.push(...container(60, 140, 580, 720, 'Рендерер (React + zustand)', '#b2f2bb'));
elements.push(rect(100, 225, 240, 72, 'useApp (zustand)\nхранилище состояния', { bg: '#ffd43b' }));
elements.push(rect(100, 315, 240, 72, 'Sidebar\nдерево профилей · диалоги', { bg: '#a5d8ff' }));
elements.push(rect(100, 405, 240, 72, 'TabBar\nвкладки · quick connect', { bg: '#a5d8ff' }));
elements.push(rect(100, 495, 240, 72, 'TerminalPane\nxterm.js', { bg: '#96f2d7' }));
elements.push(rect(100, 585, 240, 72, 'SftpPane · VncViewer ·\nRdpPane', { bg: '#96f2d7' }));

// --- мост IPC ---
elements.push(rect(700, 390, 240, 140, 'IPC-контракт\n(preload ↔ ipcMain)', { bg: '#ffd43b', fs: 16 }));

// --- main ---
elements.push(...container(1040, 140, 580, 720, 'Main (Electron)', '#a5d8ff'));
elements.push(rect(1080, 225, 240, 72, 'Store\nJSON + DPAPI (safeStorage)', { bg: '#ffd43b' }));
elements.push(rect(1080, 315, 240, 72, 'SessionManager\nSSH (ssh2) · Telnet', { bg: '#96f2d7' }));
elements.push(rect(1080, 405, 240, 72, 'SftpManager · TunnelManager', { bg: '#96f2d7' }));
elements.push(rect(1080, 495, 240, 72, 'VncManager\nлокальный WS-мост', { bg: '#96f2d7' }));
elements.push(rect(1080, 585, 240, 72, 'RdpManager\nmstsc.exe + cmdkey', { bg: '#ffc9c9' }));

// --- внешние системы ---
elements.push(...container(1700, 140, 500, 720, 'Внешние системы', '#ffc9c9'));
elements.push(rect(1740, 315, 260, 72, 'SSH / Telnet-серверы', { bg: '#ffc9c9' }));
elements.push(rect(1740, 495, 260, 72, 'VNC-сервер', { bg: '#ffc9c9' }));
elements.push(rect(1740, 585, 260, 72, 'mstsc.exe\nокно Remote Desktop', { bg: '#ffc9c9' }));

// --- стрелки ---
elements.push(...arrow(640, 460, 700, 460, { label: 'contextBridge (window.api)' }));
elements.push(...arrow(940, 460, 1040, 460, { label: 'ipcMain-каналы' }));
elements.push(...arrow(1320, 351, 1740, 351, { label: 'ssh2 / telnet-client' }));
elements.push(...arrow(1320, 531, 1740, 531, { label: 'TCP → WS-мост' }));
elements.push(...arrow(1320, 621, 1740, 621, { label: '.rdp + cmdkey' }));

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

const out = path.join(__dirname, 'remote-hub-architecture.excalidraw');
fs.writeFileSync(out, JSON.stringify(file, null, 2));
console.log(`OK: ${out} — ${elements.length} elements`);
