/**
 * Генератор иконки приложения: SVG → PNG (canvas в скрытом окне Electron)
 * → ICO (BMP DIB для размеров < 256, PNG для 256).
 *
 * Запуск: npm run gen-icon  (или: npx electron scripts/gen-icon.cjs)
 * Пишет: build/icon.ico и build/icon-256.png.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SVG_PATH = path.join(ROOT, 'build', 'icon.svg');
const ICO_PATH = path.join(ROOT, 'build', 'icon.ico');
const PNG_PATH = path.join(ROOT, 'build', 'icon-256.png');

// 256 обязателен для electron-builder; мелкие размеры — для чёткости в трее/заголовках.
const SIZES = [16, 24, 32, 48, 64, 128, 256];

/** BMP-энтири в ICO: 32bpp BGRA, bottom-up, + AND-маска (прозрачность — в альфе). */
function bmpFromRgba(rgba, size) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); // biSize
  header.writeInt32LE(size, 4); // biWidth
  header.writeInt32LE(size * 2, 8); // biHeight = XOR + AND
  header.writeUInt16LE(1, 12); // biPlanes
  header.writeUInt16LE(32, 14); // biBitCount
  header.writeUInt32LE(0, 16); // biCompression (BI_RGB)
  header.writeUInt32LE(size * size * 4, 20); // biSizeImage (XOR-часть)
  const rowBytes = size * 4;
  const xor = Buffer.alloc(rowBytes * size);
  for (let y = 0; y < size; y++) {
    const src = y * rowBytes; // из getImageData — сверху вниз
    const dst = (size - 1 - y) * rowBytes; // в ICO — снизу вверх
    for (let x = 0; x < size; x++) {
      const si = src + x * 4;
      const di = dst + x * 4;
      xor[di] = rgba[si + 2]; // B
      xor[di + 1] = rgba[si + 1]; // G
      xor[di + 2] = rgba[si]; // R
      xor[di + 3] = rgba[si + 3]; // A
    }
  }
  // AND-маска: 1bpp, строка по 32 бита; нули — прозрачность несёт альфа-канал.
  const maskRow = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(maskRow * size);
  return Buffer.concat([header, xor, mask]);
}

/** ICO-контейнер: заголовок + каталог + данные. */
function icoFromEntries(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  const dirs = [];
  const blobs = [];
  let offset = 6 + 16 * entries.length;
  for (const e of entries) {
    const dir = Buffer.alloc(16);
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, 0); // width (0 = 256)
    dir.writeUInt8(e.size >= 256 ? 0 : e.size, 1); // height
    dir.writeUInt8(0, 2); // colors
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(e.data.length, 8);
    dir.writeUInt32LE(offset, 12);
    offset += e.data.length;
    dirs.push(dir);
    blobs.push(e.data);
  }
  return Buffer.concat([header, ...dirs, ...blobs]);
}

async function rasterize(win, svgB64, size) {
  return win.webContents.executeJavaScript(`(async () => {
    const svgB64 = ${JSON.stringify(svgB64)};
    const size = ${size};
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,' + svgB64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, size, size);
    const png = c.toDataURL('image/png').split(',')[1];
    const raw = ctx.getImageData(0, 0, size, size).data;
    let bin = '';
    const bytes = new Uint8Array(raw);
    for (let i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return { png, raw: btoa(bin) };
  })()`);
}

app.whenReady().then(async () => {
  const svg = fs.readFileSync(SVG_PATH, 'utf8');
  const svgB64 = Buffer.from(svg, 'utf8').toString('base64');
  const win = new BrowserWindow({
    width: 256,
    height: 256,
    show: false,
    frame: false,
    webPreferences: { offscreen: true, backgroundThrottling: false }
  });
  await win.loadURL('about:blank');

  const entries = [];
  let png256 = null;
  for (const size of SIZES) {
    const { png, raw } = await rasterize(win, svgB64, size);
    const pngBuf = Buffer.from(png, 'base64');
    if (size === 256) png256 = pngBuf;
    // Мелкие размеры — классический BMP (совместимость со всеми вьюерами),
    // 256 — PNG (единственный допустимый формат для 256 в ICO).
    entries.push({
      size,
      data: size === 256 ? pngBuf : bmpFromRgba(Buffer.from(raw, 'base64'), size)
    });
  }

  fs.writeFileSync(ICO_PATH, icoFromEntries(entries));
  if (png256) fs.writeFileSync(PNG_PATH, png256);
  console.log(`icon.ico: ${entries.length} размеров (${SIZES.join(', ')}) → ${ICO_PATH}`);
  if (png256) console.log(`icon-256.png → ${PNG_PATH}`);
  app.exit(0);
});
