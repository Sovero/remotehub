/**
 * E2E: буфер обмена VNC через настоящее приложение Electron.
 *
 * Проверяет единственный стык, который не покрывал браузерный стенд:
 * renderer → IPC → нативный буфер Windows. Здесь нет подмены `window.api`:
 * приложение запускается как есть (по умолчанию — собранная сборка из
 * release/win-unpacked), подключается к настоящему x11vnc в контейнере, текст
 * копируется на удалённой стороне через xclip, а результат читается из реального
 * буфера Windows и через IPC `clipboard:read-text`.
 *
 * Требуется:
 *   - контейнер с x11vnc и xclip на порту 5900 (см. .autopilot/clipboard-policy/verify-live.md);
 *   - интересующие пакеты: playwright-core (`_electron`), ws не нужен.
 *
 * Запуск: node scripts/e2e-vnc-clipboard.mjs
 *   RH_E2E_EXE        путь к приложению (по умолчанию release/win-unpacked/Remote Hub.exe)
 *   RH_E2E_CONTAINER  имя контейнера (по умолчанию rh-vnc-e2e)
 *   RH_E2E_MARKER     текст для копирования (по умолчанию уникальный)
 *   RH_E2E_TIMEOUT_MS сколько ждать буфер (по умолчанию 120000: x11vnc отдаёт
 *                     изменение выделения с задержкой до минуты)
 *
 * Профиль одноразовый (RH_USER_DATA): настройки пользователя не читаются и не
 * меняются. Политика буфера в профиле — `allow`, чтобы проверять запись, а не диалог.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// playwright-core нужен только ради `_electron`; браузеры не скачиваются.
const { _electron: electron } = await import('playwright-core').catch(() => {
  console.error('[e2e:vnc] нет playwright-core: npm i --no-save playwright-core');
  process.exit(2);
});

const EXE = resolve(process.env.RH_E2E_EXE || 'release/win-unpacked/Remote Hub.exe');
const CONTAINER = process.env.RH_E2E_CONTAINER || 'rh-vnc-e2e';
const MARKER = process.env.RH_E2E_MARKER || `E2E-VNC-${Date.now()}`;
const SENTINEL = `E2E-LOCAL-${Date.now()}`;
const TIMEOUT_MS = Number(process.env.RH_E2E_TIMEOUT_MS || 120_000);
const HOST_NAME = 'VNC e2e';
const VERSION = JSON.parse(readFileSync('package.json', 'utf8')).version;

const failures = [];
const log = (m) => console.log(`[e2e:vnc] ${m}`);
const fail = (m) => {
  failures.push(m);
  console.error(`[e2e:vnc] FAIL: ${m}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Реальный буфер Windows, как его увидит любое другое приложение. */
const readNativeClipboard = () =>
  execFileSync('powershell', ['-NoProfile', '-Command', '(Get-Clipboard -Raw)'], {
    encoding: 'utf8'
  }).trim();

const writeNativeClipboard = (text) =>
  execFileSync('powershell', ['-NoProfile', '-Command', `Set-Clipboard -Value '${text}'`], {
    encoding: 'utf8'
  });

/** Профиль с одним VNC-хостом и политикой «разрешить»: диалог в этом тесте не нужен. */
function seedProfile(dir) {
  const host = {
    id: 'vnc-e2e-host',
    kind: 'host',
    name: HOST_NAME,
    protocol: 'vnc',
    host: '127.0.0.1',
    port: 5900,
    username: '',
    credentialId: null,
    tags: [],
    notes: '',
    ssh: { keepalive: 30, agent: false, timeout: 10 },
    rdp: { domain: '', screenMode: 'window', width: 1280, height: 800, multiMonitor: false, promptForCreds: false },
    vnc: { scale: 'scale', quality: 6 },
    lastConnectedAt: null
  };
  writeFileSync(join(dir, 'profiles.json'), JSON.stringify({ schemaVersion: 1, tree: [host] }, null, 2));
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        settings: {
          clipboardPolicy: 'allow',
          clipboardMaxBytes: 100000,
          restoreTabs: false,
          // Первый запуск показывает тур и «Что нового»: их оверлеи перехватывают
          // клики, а проверяем мы буфер, а не онбординг.
          onboardingDone: true,
          lastSeenVersion: VERSION
        }
      },
      null,
      2
    )
  );
}

const userData = mkdtempSync(join(tmpdir(), 'remotehub-e2e-vnc-'));
seedProfile(userData);
log(`профиль: ${userData}`);
log(`приложение: ${EXE}`);
log(`маркер с удалённой стороны: ${MARKER}`);

// Исходное состояние: буфер Windows заведомо не равен маркеру.
writeNativeClipboard(SENTINEL);
log(`буфер Windows до начала: ${SENTINEL}`);

let app = null;
try {
  app = await electron.launch({
    executablePath: EXE,
    env: { ...process.env, RH_USER_DATA: userData },
    timeout: 60_000
  });
  const win = await app.firstWindow({ timeout: 60_000 });

  const consoleErrors = [];
  win.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  win.on('pageerror', (err) => consoleErrors.push(String(err)));

  await win.waitForFunction(() => window.__RH_READY__ === true, null, { timeout: 60_000 });
  log('окно отрисовалось');

  // Страховка на случай нового оверлея: закрываем его, иначе клики не доходят до дерева.
  for (let i = 0; i < 3; i += 1) {
    const closed = await win.evaluate(() => {
      const overlay = document.querySelector('.modal-overlay, .tour-overlay');
      if (!overlay) return 'нет';
      const button = [...overlay.querySelectorAll('button')].find((b) =>
        /Понятно|Дальше|Готово|Закрыть|Пропустить/i.test(b.textContent ?? '')
      );
      if (button) {
        button.click();
        return `закрыл «${button.textContent.trim()}»`;
      }
      return 'не нашёл кнопку закрытия';
    });
    if (closed === 'нет') break;
    log(`оверлей: ${closed}`);
    await sleep(500);
  }

  // Дерево грузится асинхронно (getProfiles через IPC) — ждём именно его.
  const treeReady = await win
    .waitForFunction((name) => document.body.innerText.includes(name), HOST_NAME, { timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  if (!treeReady) fail(`в дереве профилей нет хоста «${HOST_NAME}»`);
  else log('дерево профилей загрузилось');

  // Стык IPC → нативный буфер: читаем буфер Windows через window.api.
  const viaIpc = await win.evaluate(() => window.api.clipboardRead());
  if (viaIpc?.text?.trim() !== SENTINEL) {
    fail(`IPC прочитал не то, что в буфере Windows: ${JSON.stringify(viaIpc?.text ?? null)}`);
  } else {
    log('IPC → нативный буфер работает (прочитали тот же текст)');
  }

  // Открываем VNC-сессию двойным кликом по хосту, как пользователь.
  await win.getByText(HOST_NAME, { exact: true }).first().dblclick();
  await win.waitForSelector('canvas', { timeout: 60_000 });
  log('VNC-вкладка открылась, canvas на месте');

  const connected = await win
    .waitForFunction(
      () => {
        const tabs = window.__RH_STORE__?.getState?.().tabs ?? [];
        return tabs.some((t) => t.protocol === 'vnc' && t.state?.phase === 'connected');
      },
      null,
      { timeout: 60_000 }
    )
    .then(() => true)
    .catch(() => false);
  if (!connected) fail('VNC-сессия не перешла в состояние connected');
  else log('VNC-сессия подключена');

  /**
   * «Скопировать на удалённой стороне».
   *
   * Основной путь — `x11vnc -remote setclip`: сервер сам кладёт текст в свой буфер и
   * рассылает клиентам ServerCutText, как при копировании в удалённом приложении.
   * Запасной — настоящий владелец выделения X (xclip): x11vnc и xclip спорят за
   * selection, и доставка через xclip иногда теряется, поэтому нужен повтор.
   */
  const copyOnRemote = (how) => {
    const command =
      how === 'setclip'
        ? `x11vnc -display :1 -remote 'setclip:${MARKER}'`
        : `printf '%s' '${MARKER}' | DISPLAY=:1 xclip -selection clipboard`;
    try {
      execFileSync('docker', ['exec', CONTAINER, 'sh', '-c', command], { stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  };
  log(`копирую на удалённой стороне: ${copyOnRemote('setclip') ? 'setclip' : 'setclip не сработал'}`);

  // Доставка буфера у x11vnc может занять до минуты и иногда теряется — повторяем.
  const deadline = Date.now() + TIMEOUT_MS;
  let nativeText = '';
  let attempt = 0;
  while (Date.now() < deadline) {
    nativeText = readNativeClipboard();
    if (nativeText.includes(MARKER)) break;
    attempt += 1;
    const how = attempt % 2 === 0 ? 'xclip' : 'setclip';
    log(`буфер пока не обновился, повтор копирования (${how})`);
    copyOnRemote(how);
    await sleep(3000);
  }

  if (!nativeText.includes(MARKER)) {
    fail(`текст с удалённой стороны не дошёл до буфера Windows за ${TIMEOUT_MS} мс`);
  } else {
    log(`буфер Windows обновлён: ${nativeText}`);
    // При политике «разрешить» диалог появляться не должен.
    const pending = await win.evaluate(() => window.__RH_STORE__?.getState?.().clipboardRequests?.length ?? 0);
    if (pending > 0) fail(`при политике allow появился диалог подтверждения (${pending} в очереди)`);

    // И тот же текст виден через IPC — значит запись шла именно нативным путём.
    const ipcAfter = await win.evaluate(() => window.api.clipboardRead());
    if (ipcAfter?.text?.trim() !== MARKER) {
      fail(`IPC не видит маркер после копирования: ${JSON.stringify(ipcAfter?.text ?? null)}`);
    } else {
      log('IPC видит тот же текст: renderer → IPC → нативный буфер сработал');
    }

    // Защита от эха: наш собственный текст не должен вернуться на сервер.
    await sleep(5000);
    const pushedBack = execFileSync('docker', [
      'exec',
      CONTAINER,
      'sh',
      '-c',
      'DISPLAY=:1 timeout 3 xclip -o -selection clipboard'
    ]).toString();
    if (pushedBack.includes(SENTINEL)) fail('локальный буфер-сентинел ушёл на сервер: эхо не подавлено');
    else log(`эха нет: сентинела на сервере не появилось (там: ${pushedBack.trim().slice(0, 40) || 'пусто'})`);
  }

  if (consoleErrors.length > 0) for (const m of consoleErrors) fail(`ошибка в консоли renderer: ${m}`);
  else log('ошибок в консоли renderer нет');
} catch (err) {
  fail(`сбой сценария: ${err?.message ?? String(err)}`);
} finally {
  try {
    await app?.close();
  } catch {
    // Приложение могло уже закрыться само.
  }
  try {
    rmSync(userData, { recursive: true, force: true });
  } catch {
    // Профиль во временной папке, файл мог остаться занятым на мгновение.
  }
}

if (failures.length > 0) {
  console.error(`[e2e:vnc] провал, замечаний: ${failures.length}`);
  process.exit(1);
}
console.log('[e2e:vnc] OK — renderer → IPC → нативный буфер проверен в настоящем Electron');
