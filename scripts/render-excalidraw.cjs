/**
 * Рендер .excalidraw (JSON) в HTML со встроенным SVG — для превью без внешних зависимостей.
 * Запуск: node scripts/render-excalidraw.cjs <out.html> <diagram.excalidraw> [diagram2.excalidraw ...]
 */
const fs = require('fs');
const path = require('path');

const FONTS = { 1: '"Segoe Print", "Comic Sans MS", cursive', 2: 'Helvetica, Arial, sans-serif', 3: '"Cascadia Mono", Consolas, monospace' };

// оценка ширины текста (без canvas): 0.6em/символ — как в генераторах диаграмм
function measure(text, fs) {
  return String(text).length * fs * 0.6;
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function wrap(text, fs, maxWidth) {
  const lines = [];
  for (const raw of String(text).split('\n')) {
    if (!maxWidth || measure(raw, fs) <= maxWidth) {
      lines.push(raw);
      continue;
    }
    let cur = '';
    for (const ch of raw) {
      if (cur && measure(cur + ch, fs) > maxWidth) {
        lines.push(cur);
        cur = ch;
      } else cur += ch;
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

function textSvg(el, fs, family) {
  const t = el.text || '';
  const maxW = el.width || 400;
  const lines = wrap(t, fs, maxW);
  const lineH = fs * 1.25;
  const textAlign = el.textAlign || 'left';
  const vAlign = el.verticalAlign || 'top';
  let y0;
  if (vAlign === 'middle') y0 = (el.y || 0) + ((el.height || fs) - lines.length * lineH) / 2 + fs * 0.85;
  else if (vAlign === 'bottom') y0 = (el.y || 0) + (el.height || fs) - lines.length * lineH + fs * 0.85;
  else y0 = (el.y || 0) + fs * 0.85;
  const xBase = el.x || 0;
  const spans = lines
    .map((ln, i) => {
      let x = xBase;
      if (textAlign === 'center') x = xBase + (el.width || 0) / 2;
      else if (textAlign === 'right') x = xBase + (el.width || 0);
      const anchor = textAlign === 'center' ? 'middle' : textAlign === 'right' ? 'end' : 'start';
      return `<text x="${x}" y="${(y0 + i * lineH).toFixed(1)}" text-anchor="${anchor}" font-family="${family}" font-size="${fs}" fill="${el.strokeColor || '#1e1e1e'}" opacity="${(el.opacity ?? 100) / 100}">${esc(ln)}</text>`;
    })
    .join('');
  return spans;
}

function arrowhead(pFrom, pTo, size) {
  const dx = pTo[0] - pFrom[0];
  const dy = pTo[1] - pFrom[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const tip = [pTo[0] - ux * size * 0.9, pTo[1] - uy * size * 0.9];
  return [tip[0] + px * size * 0.45, tip[1] + py * size * 0.45, tip[0] - px * size * 0.45, tip[1] - py * size * 0.45];
}

function renderElement(el) {
  const sw = el.strokeWidth || 2;
  const dash = el.strokeStyle === 'dashed' ? ' stroke-dasharray="8 6"' : el.strokeStyle === 'dotted' ? ' stroke-dasharray="2 5"' : '';
  const stroke = `stroke="${el.strokeColor || '#1e1e1e'}" stroke-width="${sw}"${dash}`;
  const fill = el.backgroundColor && el.backgroundColor !== 'transparent' ? ` fill="${el.backgroundColor}"` : ' fill="none"';
  const opacity = el.opacity ?? 100;
  const family = FONTS[el.fontFamily] || FONTS[1];
  const fs = el.fontSize || 16;
  let svg = '';

  if (el.type === 'rectangle') {
    const rx = el.roundness ? Math.min(el.width, el.height) * 0.22 : 0;
    svg += `<rect x="${el.x}" y="${el.y}" width="${el.width}" height="${el.height}" rx="${rx}"${stroke}${fill} opacity="${opacity / 100}"/>`;
    if (el.text) svg += textSvg(el, fs, family);
  } else if (el.type === 'ellipse') {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    svg += `<ellipse cx="${cx}" cy="${cy}" rx="${el.width / 2}" ry="${el.height / 2}"${stroke}${fill} opacity="${opacity / 100}"/>`;
    if (el.text) svg += textSvg(el, fs, family);
  } else if (el.type === 'diamond') {
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    svg += `<polygon points="${cx},${el.y} ${el.x + el.width},${cy} ${cx},${el.y + el.height} ${el.x},${cy}"${stroke}${fill} opacity="${opacity / 100}"/>`;
    if (el.text) svg += textSvg(el, fs, family);
  } else if (el.type === 'text') {
    svg += textSvg(el, fs, family);
  } else if (el.type === 'line' || el.type === 'arrow') {
    const pts = (el.points || []).map((p) => [el.x + p[0], el.y + p[1]]);
    if (!pts.length) return '';
    const lineStr = pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ');
    svg += `<polyline points="${lineStr}"${stroke} fill="none" opacity="${opacity / 100}"/>`;
    if (el.type === 'arrow' && pts.length > 1) {
      const [ax, ay, bx, by] = arrowhead(pts[pts.length - 2], pts[pts.length - 1], 13);
      svg += `<polygon points="${pts[pts.length - 1][0].toFixed(1)},${pts[pts.length - 1][1].toFixed(1)} ${ax.toFixed(1)},${ay.toFixed(1)} ${bx.toFixed(1)},${by.toFixed(1)}" fill="${el.strokeColor || '#1e1e1e'}" stroke="none" opacity="${opacity / 100}"/>`;
    }
  }
  return svg;
}

function bbox(elements) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const el of elements) {
    if (el.isDeleted) continue;
    const pts = el.type === 'line' || el.type === 'arrow' ? (el.points || []).map((p) => [el.x + p[0], el.y + p[1]]) : [[el.x, el.y], [el.x + el.width, el.y + el.height]];
    for (const [x, y] of pts) {
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, maxX, maxY };
}

function diagramToSvg(file) {
  const els = file.elements.filter((e) => !e.isDeleted);
  const b = bbox(els);
  const pad = 24;
  const vb = `${(b.minX - pad).toFixed(0)} ${(b.minY - pad).toFixed(0)} ${(b.maxX - b.minX + pad * 2).toFixed(0)} ${(b.maxY - b.minY + pad * 2).toFixed(0)}`;
  const body = els.map(renderElement).join('\n');
  return `<svg viewBox="${vb}" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
}

function buildViewerHtml(diagramPaths) {
  const sections = diagramPaths
    .map((d) => {
      const file = JSON.parse(fs.readFileSync(d, 'utf8'));
      const base = path.basename(d, '.excalidraw');
      return `<section class="diagram" id="${esc(base)}"><h2>${esc(base)}</h2>${diagramToSvg(file)}</section>`;
    })
    .join('\n');
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8">
<title>Excalidraw preview</title>
<style>
  body { background:#f5f5f4; font-family: sans-serif; margin:0; padding:20px; }
  h2 { font-size:15px; color:#333; margin:0 0 10px; font-weight:600; }
  .diagram { background:#fff; border:1px solid #ddd; border-radius:10px; padding:16px; margin:0 0 24px; box-shadow:0 1px 3px rgba(0,0,0,.06); }
  svg { width:100%; height:auto; display:block; }
</style></head>
<body>
${sections}
</body></html>`;
}

if (require.main === module) {
  const [out, ...diagrams] = process.argv.slice(2);
  const html = buildViewerHtml(diagrams);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  console.log(`OK: ${out} (${diagrams.length} diagram(s))`);
}

module.exports = { diagramToSvg, buildViewerHtml };
