/**
 * Дымовой тест собранного приложения: release/win-unpacked/Remote Hub.exe.
 *
 * Что проверяет и зачем:
 *  - окно реально отрисовалось (React смонтировался, версия из package.json в UI);
 *  - настройки открываются и в них есть политика буфера обмена с пределом размера;
 *  - в консоли renderer-а нет ошибок и исключений.
 *
 * Ловит то, что не ловят ни tsc, ни юнит-тесты: битый app.asar, несовместимый ABI
 * нативных модулей после install-app-deps, отсутствующий rdp-com-host.exe. Такая
 * поломка иначе обнаруживается только у пользователя после публикации.
 *
 * Запуск: node scripts/smoke-packaged.mjs
 *   RH_APP_EXE   путь к exe (по умолчанию release/win-unpacked/Remote Hub.exe)
 *   RH_SMOKE_TIMEOUT_MS  сколько ждать готовности окна (по умолчанию 90000)
 *
 * Приложение поднимается с одноразовым профилем (RH_USER_DATA), поэтому настройки
 * пользователя и настройки CI-машины не читаются и не меняются.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';

const EXE = resolve(process.env.RH_APP_EXE || 'release/win-unpacked/Remote Hub.exe');
const TIMEOUT_MS = Number(process.env.RH_SMOKE_TIMEOUT_MS || 90_000);
const PORT = 9000 + Math.floor(Math.random() * 900);
const APPDATA = mkdtempSync(join(tmpdir(), 'remotehub-packaged-smoke-'));

/** Ошибки, из-за которых шаг должен упасть: именно они означают «приложение не работает». */
const failures = [];
const appLog = [];

const log = (message) => console.log(`[smoke:packaged] ${message}`);
const fail = (message) => {
  failures.push(message);
  console.error(`[smoke:packaged] FAIL: ${message}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!existsSync(EXE)) {
  console.error(`[smoke:packaged] нет собранного приложения: ${EXE}`);
  process.exit(1);
}

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
log(`exe: ${EXE}`);
log(`ожидаемая версия: ${version}`);

const child = spawn(EXE, [`--remote-debugging-port=${PORT}`], {
  cwd: process.cwd(),
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, RH_USER_DATA: APPDATA }
});

const remember = (chunk) => {
  for (const line of chunk.toString().split(/\r?\n/)) {
    if (line.trim()) appLog.push(line);
  }
};
child.stdout.on('data', remember);
child.stderr.on('data', remember);

let exited = null;
child.on('exit', (code, signal) => {
  exited = { code, signal };
});

/** Убить приложение вместе с дочерними процессами (renderer, GPU, utility). */
const stopApp = () => {
  if (exited) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // Процесс уже мог завершиться сам.
  }
};

const dumpAppLog = () => {
  if (appLog.length === 0) return;
  console.error('[smoke:packaged] последние строки процесса приложения:');
  for (const line of appLog.slice(-40)) console.error(`  ${line}`);
};

// ---- CDP ----

const targetsUrl = `http://127.0.0.1:${PORT}/json/list`;

/** Дождаться, пока Electron откроет отладочный порт и отдаст страницу приложения. */
async function waitForPageTarget() {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exited) return null;
    try {
      const list = await (await fetch(targetsUrl)).json();
      const page = list.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page;
    } catch {
      // Порт ещё не открыт — это нормально первые секунды.
    }
    await sleep(250);
  }
  return null;
}

function connect(url) {
  return new Promise((resolveConn, rejectConn) => {
    const ws = new WebSocket(url, { perMessageDeflate: false });
    let seq = 0;
    const pending = new Map();
    const consoleErrors = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw);
      if (msg.id && pending.has(msg.id)) {
        const { resolve: done, reject: drop } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? drop(new Error(JSON.stringify(msg.error))) : done(msg.result);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        const d = msg.params.exceptionDetails;
        consoleErrors.push(`${d.text} ${d.exception?.description ?? ''}`.trim());
      }
      if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
        consoleErrors.push(msg.params.entry.text);
      }
    });

    const send = (method, params = {}) =>
      new Promise((done, drop) => {
        const id = ++seq;
        pending.set(id, { resolve: done, reject: drop });
        ws.send(JSON.stringify({ id, method, params }));
      });

    const evaluate = async (expression) => {
      const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? 'исключение в renderer');
      return res.result.value;
    };

    ws.on('open', async () => {
      try {
        await send('Runtime.enable');
        await send('Log.enable');
        await send('Page.enable');
        resolveConn({ evaluate, consoleErrors, close: () => ws.close() });
      } catch (err) {
        rejectConn(err);
      }
    });
    ws.on('error', rejectConn);
  });
}

/** Ждать выполнения предиката внутри страницы. */
async function waitFor(page, expression, what, timeoutMs = TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await page.evaluate(`(() => { try { return Boolean(${expression}); } catch { return false; } })()`)) {
        return true;
      }
    } catch {
      // Страница могла ещё не загрузиться — пробуем снова.
    }
    await sleep(250);
  }
  fail(`не дождались: ${what}`);
  return false;
}

// ---- сценарий ----

let page;
try {
  const target = await waitForPageTarget();
  if (!target) {
    fail(exited ? `приложение завершилось само (code=${exited.code})` : 'отладочный порт не поднялся');
  } else {
    page = await connect(target.webSocketDebuggerUrl);

    // 1. React смонтировался: маркер выставляется в main.tsx сразу после createRoot.
    if (await waitFor(page, 'window.__RH_READY__ === true', 'рендер приложения (__RH_READY__)')) {
      log('окно отрисовалось');
    }

    // 2. Глобальные ошибки renderer-а приложение складывает в __RH_ERROR__.
    const runtimeError = await page.evaluate('window.__RH_ERROR__ ?? null');
    if (runtimeError) fail(`ошибка в renderer: ${String(runtimeError)}`);

    // 3. Версия в интерфейсе: подтверждает, что asar собран из этого дерева.
    const bodyText = await page.evaluate('document.body.innerText');
    if (!bodyText.includes(version)) fail(`в интерфейсе нет версии ${version}`);
    else log(`версия ${version} видна в интерфейсе`);

    // 4. Настройки: клик по кнопке, затем проверка раздела буфера обмена.
    const opened = await page.evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Настройки');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    if (!opened) fail('кнопка «Настройки» не найдена');

    const settings = await waitFor(page, 'document.querySelectorAll("select").length > 0', 'открытие настроек');
    if (settings) {
      const form = await page.evaluate(`(() => {
        const selects = [...document.querySelectorAll('select')].map((s) => ({
          value: s.value,
          options: [...s.options].map((o) => o.value)
        }));
        const policy = selects.find((s) => s.options.includes('ask') && s.options.includes('deny')) ?? null;
        const numbers = [...document.querySelectorAll('input[type=number], input[inputmode=numeric]')].map((i) => i.value);
        const mentionsClipboard = /буфер обмена/i.test(document.body.innerText);
        return { policy, numbers, mentionsClipboard };
      })()`);

      if (!form.mentionsClipboard) fail('в настройках нет раздела про буфер обмена');
      if (!form.policy) fail('нет выбора политики буфера обмена (ask/allow/deny)');
      else if (!['allow', 'ask', 'deny'].includes(form.policy.value)) {
        fail(`неожиданное значение политики: ${String(form.policy.value)}`);
      } else log(`политика буфера обмена: ${form.policy.value} (${form.policy.options.join('/')})`);

      const maxBytes = Number(form.numbers[form.numbers.length - 1]);
      if (!form.numbers.length) fail('нет поля «Предел размера»');
      else if (!Number.isFinite(maxBytes) || maxBytes < 0) fail(`некорректный предел размера: ${form.numbers.join(',')}`);
      else log(`предел размера: ${maxBytes} Б`);
    }

    // 5. Консоль: ошибки и исключения за время сценария.
    await sleep(1000);
    if (page.consoleErrors.length > 0) {
      for (const message of page.consoleErrors) fail(`ошибка в консоли: ${message}`);
    } else {
      log('ошибок в консоли нет');
    }
    page.close();
  }
} catch (err) {
  fail(`сбой сценария: ${err?.message ?? String(err)}`);
} finally {
  stopApp();
  await sleep(500);
  dumpAppLog();
  try {
    rmSync(APPDATA, { recursive: true, force: true });
  } catch {
    // Профиль во временной папке: если файл ещё занят, это не влияет на результат.
  }
}

if (failures.length > 0) {
  console.error(`[smoke:packaged] провал, замечаний: ${failures.length}`);
  process.exit(1);
}
log('OK — приложение запускается, настройки буфера обмена на месте, ошибок нет');
