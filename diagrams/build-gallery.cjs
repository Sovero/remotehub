/**
 * Галерея диаграмм Remote Hub → diagrams/index.html
 * Запуск: node diagrams/build-gallery.cjs
 * Использует scripts/render-excalidraw.cjs для рендера .excalidraw во встроенный SVG.
 */
const fs = require('fs');
const path = require('path');
const { diagramToSvg } = require('../scripts/render-excalidraw.cjs');

const DIR = __dirname;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CARDS = [
  {
    file: 'remote-hub-architecture.excalidraw',
    title: 'Архитектура приложения',
    desc: 'Рендерер (React) · IPC-мост · Main (Electron) · внешние системы',
    kind: 'excalidraw',
    gen: 'node diagrams/generate-remote-hub-architecture.cjs',
    link: 'https://excalidraw.com',
  },
  {
    file: 'remote-hub-session-sequence.excalidraw',
    title: 'Жизненный цикл SSH-сессии',
    desc: '12 шагов: от двойного клика в дереве до потока данных в терминале',
    kind: 'excalidraw',
    gen: 'node diagrams/generate-remote-hub-sequence.cjs',
    link: 'https://excalidraw.com',
  },
  {
    file: 'remote-hub-dfd.excalidraw',
    title: 'Data-flow',
    desc: '18 потоков данных между пользователем, рендерером, менеджерами и серверами',
    kind: 'excalidraw',
    gen: 'node diagrams/generate-remote-hub-dfd.cjs',
    link: 'https://excalidraw.com',
  },
  {
    file: 'remote-hub-auth-flow.excalidraw',
    title: 'Ветвление аутентификации',
    desc: 'Пароль · ключ · агент Windows · диалог — и путь ошибки при недоступном хосте',
    kind: 'excalidraw',
    gen: 'node diagrams/generate-remote-hub-auth-flow.cjs',
    link: 'https://excalidraw.com',
  },
  {
    file: 'remote-hub-architecture-dark.html',
    title: 'Архитектура · тёмная',
    desc: 'HTML+SVG по дизайн-системе architecture-diagram, экспорт PNG/PDF из тулбара',
    kind: 'html',
    gen: null,
    link: 'remote-hub-architecture-dark.html',
  },
  {
    file: 'remote-hub-sftp-tunnel-dark.html',
    title: 'SFTP + туннели · тёмная',
    desc: 'Поток чанков (download/upload) и SSH port-forwarding по коду менеджеров',
    kind: 'html',
    gen: null,
    link: 'remote-hub-sftp-tunnel-dark.html',
  },
];

function elementCount(file) {
  try {
    const f = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
    return f.elements.filter((e) => !e.isDeleted).length;
  } catch {
    return null;
  }
}

// извлечь все <svg>...</svg> из тёмного HTML-файла диаграммы
function extractSvgs(file) {
  const html = fs.readFileSync(path.join(DIR, file), 'utf8');
  const out = [];
  const re = /<svg[\s\S]*?<\/svg>/g;
  let m;
  while ((m = re.exec(html))) out.push(m[0]);
  return out;
}

function buildCard(c, i) {
  const isEx = c.kind === 'excalidraw';
  let thumb;
  if (isEx) {
    const f = JSON.parse(fs.readFileSync(path.join(DIR, c.file), 'utf8'));
    thumb = diagramToSvg(f);
  } else {
    thumb = `<div class="thumb-svgs">${extractSvgs(c.file).join('\n')}</div>`;
  }
  const badge = isEx ? `<span class="badge ex">EXCALIDRAW · ${elementCount(c.file)} эл.</span>` : '<span class="badge html">HTML+SVG</span>';
  const actions = isEx
    ? `<a class="act" href="${c.link}" target="_blank" rel="noopener">Открыть в Excalidraw ↗</a>
       <a class="act" href="${c.file}" download>Скачать .excalidraw</a>`
    : `<a class="act" href="${c.link}" target="_blank">Открыть HTML ↗</a>`;
  const gen = c.gen ? `<code class="gen">${esc(c.gen)}</code>` : '';
  const kind = isEx ? 'ex' : 'html';
  return `<article class="card" data-kind="${kind}" data-title="${esc(c.title)}" data-file="${c.file}">
    <div class="thumb">${thumb}</div>
    <div class="meta">
      <div class="badges">${badge}</div>
      <h3>${esc(c.title)}</h3>
      <p>${esc(c.desc)}</p>
      <div class="actions">${actions}</div>
      ${gen}
    </div>
  </article>`;
}

function buildHtml() {
  const cards = CARDS.map(buildCard).join('\n');
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Remote Hub — диаграммы</title>
<style>
  :root {
    --bg: #0a0b0e; --panel: #131519; --border: #23262b; --border-hi: #2d95ec;
    --text: #e8eaed; --muted: #9aa0a8; --dim: #6c737c;
    --accent: #2d95ec; --accent2: #39c5cf;
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    background:
      radial-gradient(1200px 500px at 80% -10%, rgba(45,149,236,.08), transparent 60%),
      radial-gradient(900px 400px at 0% 110%, rgba(57,197,207,.06), transparent 60%),
      var(--bg);
    color: var(--text);
    font: 14px/1.5 "JetBrains Mono", "Cascadia Mono", Consolas, "Courier New", monospace;
    min-height: 100vh;
  }
  .wrap { max-width: 1200px; margin: 0 auto; padding: 40px 24px 80px; }
  header { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; margin-bottom: 8px; }
  .dot { width: 10px; height: 10px; border-radius: 50%; background: var(--accent2);
    box-shadow: 0 0 10px var(--accent2); animation: pulse 2s ease-in-out infinite; }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: .35; } }
  h1 { font-size: 24px; margin: 0; letter-spacing: .5px; }
  h1 span { background: linear-gradient(90deg, var(--accent), var(--accent2)); -webkit-background-clip: text; background-clip: text; color: transparent; }
  .sub { color: var(--muted); margin: 6px 0 0; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 22px; margin-top: 32px; }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 14px;
    overflow: hidden; display: flex; flex-direction: column; transition: border-color .18s, transform .18s, box-shadow .18s; }
  .card:hover { border-color: var(--border-hi); transform: translateY(-2px); box-shadow: 0 8px 30px rgba(45,149,236,.12); }
  .thumb { height: 280px; background: #0d0f13; border-bottom: 1px solid var(--border); cursor: zoom-in; }
  .thumb svg { width: 100%; height: 100%; display: block; }
  .thumb-svgs { display: flex; height: 100%; gap: 10px; padding: 12px; }
  .thumb-svgs svg { flex: 1 1 0; min-width: 0; height: 100%; width: 100%; }
  .lb-svgs { background: #020617; border-radius: 10px; padding: 20px; display: flex; flex-direction: column; gap: 24px; }
  .lb-svgs svg { width: 100%; height: auto; display: block; }
  .meta { padding: 16px 18px 18px; display: flex; flex-direction: column; gap: 8px; }
  .badges { display: flex; gap: 8px; }
  .badge { font-size: 10px; letter-spacing: 1px; padding: 3px 8px; border-radius: 20px; text-transform: uppercase; }
  .badge.ex { color: #a5d8ff; background: rgba(45,149,236,.14); border: 1px solid rgba(45,149,236,.35); }
  .badge.html { color: #99e9f2; background: rgba(57,197,207,.12); border: 1px solid rgba(57,197,207,.35); }
  h3 { margin: 0; font-size: 15px; font-weight: 600; }
  p { margin: 0; color: var(--muted); font-size: 12.5px; }
  .actions { display: flex; gap: 16px; margin-top: 4px; flex-wrap: wrap; }
  .act { color: var(--accent); text-decoration: none; font-size: 12px; }
  .act:hover { color: var(--accent2); text-decoration: underline; }
  .gen { color: var(--dim); font-size: 10.5px; }
  footer { margin-top: 40px; color: var(--dim); font-size: 11px; display: flex; gap: 18px; flex-wrap: wrap; }
  footer code { color: var(--muted); }
  /* lightbox */
  #lightbox { position: fixed; inset: 0; z-index: 50; display: none; }
  #lightbox.open { display: block; }
  .lb-backdrop { position: absolute; inset: 0; background: rgba(4,6,10,.88); backdrop-filter: blur(4px); }
  .lb-body { position: relative; z-index: 2; max-width: 1400px; height: 92vh; margin: 3vh auto 0;
    background: #0d0f13; border: 1px solid var(--border-hi); border-radius: 14px; overflow: hidden; display: flex; flex-direction: column; }
  .lb-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 16px;
    border-bottom: 1px solid var(--border); }
  .lb-head span { font-size: 13px; color: var(--text); }
  .lb-close { background: none; border: 1px solid var(--border); color: var(--muted); border-radius: 8px;
    width: 28px; height: 28px; cursor: pointer; font-size: 13px; line-height: 1; }
  .lb-close:hover { border-color: var(--accent); color: var(--text); }
  .lb-content { flex: 1; overflow: auto; padding: 20px; }
  .lb-content svg { width: 100%; height: auto; display: block; background: #0d0f13; }
  .lb-content iframe { width: 100%; height: 100%; border: 0; }
  .lb-footer { padding: 8px 16px; border-top: 1px solid var(--border); color: var(--dim); font-size: 11px; display: flex; gap: 16px; }
  .lb-footer a { color: var(--accent); text-decoration: none; }
  @media (max-width: 860px) { .grid { grid-template-columns: 1fr; } .thumb { height: 220px; } }
  @media (prefers-reduced-motion: reduce) { .dot { animation: none; } }
</style></head>
<body>
<div class="wrap">
  <header>
    <span class="dot"></span>
    <h1>Remote Hub — <span>диаграммы</span></h1>
  </header>
  <p class="sub">6 диаграмм: 4 редактируемых Excalidraw + 2 тёмных HTML+SVG. Клик по миниатюре — просмотр, ссылки — открытие/скачивание.</p>
  <div class="grid">${cards}</div>
  <footer>
    <span>Регенерация: <code>node diagrams/build-gallery.cjs</code></span>
    <span>Excalidraw: <code>https://excalidraw.com</code> → drag &amp; drop файла</span>
  </footer>
</div>
<div id="lightbox">
  <div class="lb-backdrop" onclick="closeLb()"></div>
  <div class="lb-body">
    <div class="lb-head"><span id="lb-title"></span><button class="lb-close" onclick="closeLb()" aria-label="Закрыть">✕</button></div>
    <div class="lb-content" id="lb-content"></div>
    <div class="lb-footer" id="lb-footer"></div>
  </div>
</div>
<script>
  function closeLb() { document.getElementById('lightbox').classList.remove('open'); document.body.style.overflow = ''; }
  document.getElementById('lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') closeLb(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeLb(); });
  document.querySelectorAll('.card').forEach((card) => {
    card.querySelector('.thumb').addEventListener('click', () => {
      const title = card.dataset.title;
      const file = card.dataset.file;
      const kind = card.dataset.kind;
      const host = document.getElementById('lb-content');
      host.innerHTML = '';
      if (kind === 'ex') {
        host.appendChild(card.querySelector('.thumb svg').cloneNode(true));
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'lb-svgs';
        card.querySelectorAll('.thumb-svgs svg').forEach((s) => wrap.appendChild(s.cloneNode(true)));
        host.appendChild(wrap);
      }
      document.getElementById('lb-title').textContent = title;
      document.getElementById('lb-footer').innerHTML = kind === 'ex'
        ? '<a href="https://excalidraw.com" target="_blank" rel="noopener">Открыть в Excalidraw ↗</a><a href="' + file + '" download>Скачать .excalidraw</a>'
        : '<a href="' + file + '" target="_blank">Открыть HTML ↗</a>';
      document.getElementById('lightbox').classList.add('open');
      document.body.style.overflow = 'hidden';
    });
  });
</script>
</body></html>`;
}

const out = path.join(DIR, 'index.html');
fs.writeFileSync(out, buildHtml());
console.log(`OK: ${out} (${CARDS.length} cards)`);
