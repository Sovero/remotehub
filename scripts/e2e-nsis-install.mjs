/**
 * E2E установщика NSIS: тихая установка → запуск и проверка версии → установка
 * новой версии поверх с сохранением профиля → тихое удаление без остатков.
 *
 * Зачем: smoke-packaged.mjs проверяет только release/win-unpacked, а обещание
 * продукта — установщик. Ни tsc, ни юнит-тесты, ни electron-builder не видят,
 * что установка кладёт файлы не туда, обновление поверх затирает профиль, а
 * удаление оставляет ярлыки или запись в «Установка и удаление программ».
 *
 * Что делает по шагам:
 *   1. Проверяет, что Remote Hub не запущен и не установлен: тест ставит и
 *      удаляет приложение по-настоящему.
 *   2. Временно убирает существующий профиль (%APPDATA%\Remote Hub) в бэкап,
 *      чтобы проверка «профиль пережил обновление» была честной.
 *   3. Тихо ставит старую версию (/S), ждёт запись в реестре и проверяет
 *      FileVersion установленного exe.
 *   4. Кладёт в профиль маркер (settings.json с clipboardPolicy: deny) и
 *      запускает приложение: версия в интерфейсе должна совпасть с установленной.
 *   5. Тихо ставит новую версию поверх, снова проверяет версию exe и запуск,
 *      а также что маркер профиля на месте и запись в реестре одна.
 *   6. Тихо удаляет через UninstallString /S и проверяет, что не осталось
 *      каталога установки, ярлыков (рабочий стол и «Пуск», пользовательские и
 *      общие) и записи в реестре. Профиль после удаления остаётся (так устроен
 *      electron-builder) — это данные пользователя, а не мусор установщика:
 *      тестовый профиль удаляется, прежний возвращается из бэкапа.
 *
 * Режим установки задан явно — MODE (по умолчанию allusers), и флаг режима
 * передаётся и установщику, и деинсталлятору. Без флага NSIS выбирает режим
 * сам: по правам процесса и уже стоящим копиям он ставит то per-machine
 * (C:\Program Files\Remote Hub, HKLM), то per-user (%LOCALAPPDATA%\Programs,
 * HKCU). Тогда и проверка остатков, и требование прав зависели бы от того, из
 * какого терминала запущен тест. В режиме allusers нужен терминал
 * администратора: без прав удаление оставит файлы в Program Files и ключ в HKLM.
 *
 * Запуск (из терминала администратора):
 *   node scripts/e2e-nsis-install.mjs
 *   node scripts/e2e-nsis-install.mjs --old "release/Remote Hub Setup 0.1.38.exe" \
 *                                    --new "release/Remote Hub Setup 0.1.39.exe"
 *
 * По умолчанию берутся два новейших инсталлятора из release/.
 * RH_E2E_TIMEOUT_MS — таймаут каждого ожидания (по умолчанию 180000).
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import WebSocket from 'ws';

const TIMEOUT_MS = Number(process.env.RH_E2E_TIMEOUT_MS || 180_000);
const APP_NAME = 'Remote Hub';
const APPDATA = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
const PROGRAMDATA = process.env.ProgramData ?? 'C:\\ProgramData';
const PUBLIC_DIR = process.env.PUBLIC ?? 'C:\\Users\\Public';
const USERPROFILE = process.env.USERPROFILE ?? homedir();
const PROFILE_DIR = join(APPDATA, APP_NAME);
const SETTINGS_FILE = join(PROFILE_DIR, 'settings.json');
const MACHINE_PROGRAMS = process.env.ProgramW6432 ?? process.env.ProgramFiles ?? 'C:\\Program Files';
const USER_PROGRAMS = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs');

// Один режим на весь тест. NSIS-инсталлятор electron-builder понимает
// /allusers и /currentuser (initMultiUser в его шаблонах), и без флага решает
// сам — поэтому режим задаётся константой и передаётся явно установщику и
// деинсталлятору: результат не зависит от того, откуда запущен терминал.
const MODE = 'allusers';
const MODE_FLAG = `/${MODE}`;
const IS_ALL_USERS = MODE === 'allusers';
// Две области установки: общая (Program Files / ProgramData) и пользовательская
// (%LOCALAPPDATA%\Programs / %APPDATA%). Режим выбирает одну, остатки ищутся в
// обеих — так тест поймает и утечку в чужую область, а не только забытый
// ярлык в ожидаемой.
const SCOPES = {
  all: {
    hive: 'HKLM',
    programsRoot: MACHINE_PROGRAMS,
    startMenu: join(PROGRAMDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    desktop: join(PUBLIC_DIR, 'Desktop')
  },
  current: {
    hive: 'HKCU',
    programsRoot: USER_PROGRAMS,
    startMenu: join(APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    desktop: join(USERPROFILE, 'Desktop')
  }
};
const MODE_SCOPE = SCOPES[IS_ALL_USERS ? 'all' : 'current'];

// Ярлыки обеих областей: файл на рабочем столе и в «Пуске», плюс папка
// «Пуск» из menuCategory.
const SHORTCUTS = Object.values(SCOPES).flatMap((scope) => [
  join(scope.desktop, `${APP_NAME}.lnk`),
  join(scope.startMenu, `${APP_NAME}.lnk`),
  join(scope.startMenu, APP_NAME)
]);
// Запись установки ищем во всех ульях (значит, заметим и чужой режим), но
// после установки требуем её именно в улье MODE_SCOPE.
const UNINSTALL_ROOTS = [
  { hive: 'HKCU', path: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
  { hive: 'HKLM', path: 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
  { hive: 'HKLM', path: 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall' }
];

// Бросаем, а не process.exit: иначе finally не вернёт прежний профиль и не
// попробует снять частично поставленное приложение.
class TestFailure extends Error {}
const fail = (message) => {
  throw new TestFailure(message);
};

const log = (message) => console.log(`[e2e:nsis] ${message}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.platform !== 'win32') fail('скрипт только для Windows: ставит и удаляет настоящий NSIS-инсталлятор');

// ---- PowerShell: реестр, версии, права ----

function ps(script) {
  const res = spawnSync(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`],
    { encoding: 'utf8' }
  );
  if (res.status !== 0) throw new Error(`powershell: ${res.stderr?.trim() || res.status}`);
  return res.stdout.trim();
}

/** Записи «Установка и удаление программ» по всем ульям: [{ hive, ... }]. */
function uninstallEntries() {
  const roots = UNINSTALL_ROOTS.map((root) => `@{ Hive = '${root.hive}'; Path = '${root.path}' }`).join(', ');
  // Строки через табуляцию, а не ConvertTo-Json: одиночный элемент PowerShell
  // любит развернуть в объект, а не в массив.
  const out = ps(`
    $roots = @(${roots})
    $found = @()
    foreach ($root in $roots) {
      $found += @(Get-ChildItem $root.Path -ErrorAction SilentlyContinue | ForEach-Object {
        $p = Get-ItemProperty $_.PSPath
        # DisplayName включает версию («Remote Hub 0.1.38»), поэтому -like, а не -eq.
        if ($p.DisplayName -like '${APP_NAME}*') {
          [pscustomobject]@{ Hive = $root.Hive; DisplayName = $p.DisplayName; DisplayVersion = $p.DisplayVersion;
                             InstallLocation = $p.InstallLocation; UninstallString = $p.UninstallString }
        }
      })
    }
    $found | ForEach-Object {
      $_.Hive + [char]9 + $_.DisplayName + [char]9 + $_.DisplayVersion + [char]9 + $_.InstallLocation + [char]9 + $_.UninstallString
    }
  `);
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hive, displayName, displayVersion, installLocation, uninstallString] = line.split('\t');
      return { hive, displayName, displayVersion, installLocation, uninstallString };
    });
}

/** Запись установки из любого из трёх ульев реестра или null. */
const findInstall = () => uninstallEntries()[0] ?? null;

/** Аргументы с явным режимом: чужой флаг режима убираем, свой ставим. */
function withMode(argv) {
  return [...argv.filter((arg) => !/^\/(allusers|currentuser)$/i.test(arg)), MODE_FLAG];
}

/** «"C:\...\Uninstall Remote Hub.exe" /allusers» → { exe, args }. */
function splitCommand(command) {
  const quoted = /^"([^"]+)"\s*(.*)$/s.exec(command);
  const match = quoted ?? /^(\S+)\s*(.*)$/s.exec(command);
  return { exe: match[1], args: match[2] ? match[2].split(/\s+/).filter(Boolean) : [] };
}

/** Каталог установки: InstallLocation в этой сборке пуст, путь берём из деинсталлятора. */
function installDirOf(entry) {
  return entry.installLocation || dirname(splitCommand(entry.uninstallString).exe);
}

/** path лежит внутри root (без учёта регистра и без совпадения по префиксу имени). */
function isUnder(path, root) {
  return `${path.toLowerCase()}\\`.startsWith(`${root.toLowerCase()}\\`);
}

/** FileVersion exe (то, что пользователь видит в свойствах файла). */
function fileVersion(exe) {
  return ps(`(Get-Item '${exe}').VersionInfo.FileVersion`).trim();
}

async function waitFor(check, what, timeoutMs = TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      // Предикат может быть async (ждать порт приложения) — ждём и его.
      const value = await check();
      if (value) return value;
    } catch (err) {
      // Состояние ещё не наступило — это нормально, но провал теста не глотаем.
      if (err instanceof TestFailure) throw err;
    }
    await sleep(500);
  }
  fail(`не дождались: ${what}`);
}

/** Запустить инсталлятор/деинсталлятор тихо и дождаться его выхода. */
function runInstaller(exe, args, label) {
  log(`${label}: ${exe} ${args.join(' ')}`);
  const res = spawnSync(exe, args, { stdio: 'inherit' });
  if (res.status !== 0) fail(`${label} завершился с кодом ${res.status ?? res.signal}`);
}

// ---- подготовка ----

const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};

function installers() {
  const files = readdirSync('release')
    .map((name) => /^Remote Hub Setup (\d+\.\d+\.\d+)\.exe$/.exec(name))
    .filter(Boolean)
    .map((m) => ({ version: m[1], path: resolve('release', m[0]) }));
  const cmp = (a, b) => {
    const A = a.version.split('.').map(Number);
    const B = b.version.split('.').map(Number);
    return A[0] - B[0] || A[1] - B[1] || A[2] - B[2];
  };
  return files.sort(cmp);
}

log(`режим установки: ${MODE} (${MODE_SCOPE.programsRoot}, ${MODE_SCOPE.hive})`);

if (IS_ALL_USERS) {
  const isAdmin =
    ps(`([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)`) ===
    'True';
  if (!isAdmin) {
    fail(`режим ${MODE}: нужны права администратора, иначе установка в Program Files не пройдёт, а удаление оставит файлы и ключ в HKLM`);
  }
}

const all = installers();
const newExe = resolve(argOf('--new') ?? all.at(-1)?.path ?? '');
const oldExe = resolve(argOf('--old') ?? all.at(-2)?.path ?? '');
if (!existsSync(oldExe)) fail(`нет старого инсталлятора: ${oldExe} (соберите две версии)`);
if (!existsSync(newExe)) fail(`нет нового инсталлятора: ${newExe}`);
const oldVersion = /(\d+\.\d+\.\d+)\.exe$/.exec(oldExe)?.[1];
const newVersion = /(\d+\.\d+\.\d+)\.exe$/.exec(newExe)?.[1];
if (oldVersion === newVersion) fail('--old и --new — одна и та же версия');
log(`старая версия: ${oldVersion} (${oldExe})`);
log(`новая версия: ${newVersion} (${newExe})`);

const running = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${APP_NAME}.exe`, '/NH'], {
  encoding: 'utf8'
}).stdout;
if (running.includes(`${APP_NAME}.exe`)) {
  fail(`${APP_NAME} запущен — закройте приложение и повторите`);
}
if (findInstall()) {
  fail(`${APP_NAME} уже установлен — тест ставит и удаляет его молча; удалите установку и повторите`);
}
log('чистая машина: приложение не установлено и не запущено');

// Профиль: проверка «пережил обновление» имеет смысл только если в нём лежит
// наш маркер, поэтому чужой профиль временно уводим в сторону.
const profileBackup = existsSync(PROFILE_DIR) ? `${PROFILE_DIR}.e2e-backup-${Date.now()}` : null;
if (profileBackup) {
  renameSync(PROFILE_DIR, profileBackup);
  log(`профиль убран в бэкап: ${profileBackup}`);
}

process.on('exit', () => {
  // Приложение, оставшееся запущенным, сломает следующий шаг.
  spawnSync('taskkill', ['/IM', `${APP_NAME}.exe`, '/T', '/F'], { stdio: 'ignore' });
});

/** Подключиться к отладочной странице: evaluate(expression) и close(). */
async function connectCdp(url) {
  const ws = new WebSocket(url, { perMessageDeflate: false });
  await new Promise((open, error) => {
    ws.once('open', open);
    ws.once('error', error);
  });

  const pending = new Map();
  let seq = 0;
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    const handler = pending.get(msg.id);
    if (!handler) return;
    pending.delete(msg.id);
    handler.ok(msg.result?.result?.value ?? '');
  });

  return {
    evaluate: (expression) =>
      new Promise((ok, no) => {
        const id = ++seq;
        pending.set(id, { ok, no });
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
      }),
    close: () => ws.close()
  };
}

/** Запустить установленный exe с CDP и проверить, что интерфейс показывает версию. */
async function runningVersion(exe, expected, label) {
  const port = 9000 + Math.floor(Math.random() * 900);
  const child = spawn(exe, [`--remote-debugging-port=${port}`], { stdio: 'ignore' });
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });

  try {
    const page = await waitFor(async () => {
      if (exited) fail(`${label}: приложение завершилось само`);
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        return list.find((t) => t.type === 'page')?.webSocketDebuggerUrl ?? null;
      } catch {
        return null;
      }
    }, `${label}: отладочный порт приложения`);

    const cdp = await connectCdp(page);
    try {
      // Один evaluate успевает до монтирования React — ждём версию в body, как
      // smoke-packaged.mjs ждёт __RH_READY__.
      await waitFor(async () => {
        if (exited) fail(`${label}: приложение закрылось до отрисовки интерфейса`);
        const body = await cdp.evaluate('document.body ? document.body.innerText : ""');
        return String(body).includes(expected);
      }, `${label}: версия ${expected} в интерфейсе`, 60_000);
    } finally {
      cdp.close();
    }
  } finally {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  }

  log(`${label}: интерфейс показывает ${expected}`);
}

/** Остатки после удаления: каталог установки, ярлыки и запись в реестре. */
function leftovers(installDir) {
  const found = [];
  if (existsSync(installDir)) found.push(`каталог установки ${installDir}`);
  for (const path of SHORTCUTS) if (existsSync(path)) found.push(`ярлык или папка «Пуск»: ${path}`);
  for (const entry of uninstallEntries()) found.push(`запись в «Установка и удаление программ» (${entry.hive})`);
  return found;
}

/** Снять установку, если она осталась после упавшего теста. */
function uninstallIfPresent() {
  const entry = findInstall();
  if (!entry) return;
  try {
    const { exe, args: uninstallArgs } = splitCommand(entry.uninstallString);
    log(`аварийное удаление: ${entry.displayName}`);
    spawnSync(exe, withMode([...uninstallArgs, '/S']), { stdio: 'ignore' });
  } catch (err) {
    console.error(`[e2e:nsis] не удалось снять установку автоматически: ${err.message}`);
  }
}

/** В профиле всё ещё лежит наш маркер (settings.json с clipboardPolicy: deny). */
const profileKept = () => readFileSync(SETTINGS_FILE, 'utf8').includes('deny');

// ---- сценарий ----

try {
  // 1. Тихая установка старой версии в заданном режиме.
  runInstaller(oldExe, withMode(['/S']), `установка ${oldVersion}`);
  const installedOld = await waitFor(findInstall, `запись установки ${oldVersion}`);
  if (installedOld.displayVersion !== oldVersion) {
    fail(`реестр показывает ${installedOld.displayVersion}, ожидали ${oldVersion}`);
  }
  if (installedOld.hive !== MODE_SCOPE.hive) {
    fail(`режим ${MODE}, а запись установки в ${installedOld.hive} — инсталлятор проигнорировал ${MODE_FLAG}`);
  }
  const installedDir = installDirOf(installedOld);
  if (!isUnder(installedDir, MODE_SCOPE.programsRoot)) {
    fail(`режим ${MODE}, а установка в ${installedDir} — вне ${MODE_SCOPE.programsRoot}`);
  }
  log(`установлено: ${installedOld.displayName} в ${installedDir}`);

  const installedExe = join(installedDir, `${APP_NAME}.exe`);
  const exeVersion = fileVersion(installedExe);
  if (exeVersion !== oldVersion) fail(`FileVersion установленного exe ${exeVersion}, ожидали ${oldVersion}`);
  log(`FileVersion установленного exe: ${exeVersion}`);

  const ownLinks = [join(MODE_SCOPE.desktop, `${APP_NAME}.lnk`), join(MODE_SCOPE.startMenu, APP_NAME)];
  if (!ownLinks.some((p) => existsSync(p))) {
    fail(`режим ${MODE}, а установщик не создал ярлыков в своей области: ${ownLinks.join(', ')}`);
  }
  const createdShortcuts = SHORTCUTS.filter((path) => path.endsWith('.lnk') && existsSync(path));
  log(`ярлыки: ${createdShortcuts.map((p) => p.replace(USERPROFILE, '%USERPROFILE%')).join(', ')}`);

  // 2. Маркер профиля + запуск: версия в интерфейсе.
  mkdirSync(PROFILE_DIR, { recursive: true });
  writeFileSync(SETTINGS_FILE, JSON.stringify({ settings: { clipboardPolicy: 'deny' } }, null, 2));
  await runningVersion(installedExe, oldVersion, `запуск ${oldVersion}`);

  if (!profileKept()) {
    fail('профиль не пережил запуск старой версии');
  }

  // 3. Новая версия поверх — тем же режимом.
  runInstaller(newExe, withMode(['/S']), `обновление до ${newVersion}`);
  const installedNew = await waitFor(async () => {
    const entry = findInstall();
    return entry?.displayVersion === newVersion ? entry : null;
  }, `запись установки ${newVersion}`);
  if (installedNew.hive !== MODE_SCOPE.hive) {
    fail(`после обновления запись в ${installedNew.hive}, ожидали ${MODE_SCOPE.hive}`);
  }
  const updatedExe = join(installDirOf(installedNew), `${APP_NAME}.exe`);
  const updatedVersion = fileVersion(updatedExe);
  if (updatedVersion !== newVersion) fail(`FileVersion после обновления ${updatedVersion}, ожидали ${newVersion}`);
  log(`обновление: FileVersion ${updatedVersion}, реестр ${installedNew.displayVersion}`);

  // 4. Профиль пережил обновление и приложение запускается на новой версии.
  if (!profileKept()) {
    fail('обновление затёрло профиль (маркер settings.json пропал)');
  }
  log('профиль пережил обновление');
  await runningVersion(updatedExe, newVersion, `запуск ${newVersion}`);

  // 5. Установка поверх не должна была создать вторую запись (ни в своём улье,
  //    ни в чужом — иначе на машине остался бы второй режим).
  const entries = uninstallEntries();
  if (entries.length !== 1) {
    fail(`записей об установке ${entries.length}, ожидали одну: ${entries.map((e) => `${e.hive} ${e.displayName}`).join('; ')}`);
  }
  log('в «Установка и удаление программ» ровно одна запись');

  // 6. Тихая установка новой версии не должна трогать профиль: он остаётся, но
  //    это данные пользователя, а не остаток установщика.
  const uninstaller = splitCommand(installedNew.uninstallString);
  if (!existsSync(uninstaller.exe)) fail(`деинсталлятор не найден: ${uninstaller.exe}`);
  runInstaller(uninstaller.exe, withMode([...uninstaller.args, '/S']), 'удаление');

  const finalDir = installDirOf(installedNew);
  await waitFor(() => !findInstall(), 'удаление записи из реестра');
  await waitFor(() => !existsSync(finalDir), `удаление каталога ${finalDir}`);

  const rest = leftovers(finalDir);
  if (rest.length > 0) fail(`после удаления остались остатки: ${rest.join('; ')}`);
  log('после удаления не осталось каталога, ярлыков и записи в реестре');

  // Профиль — ожидаемый остаток (данные пользователя), а не мусор установщика.
  if (existsSync(PROFILE_DIR)) log(`профиль после удаления оставлен (ожидаемо): ${PROFILE_DIR}`);
} catch (err) {
  if (err instanceof TestFailure) {
    console.error(`[e2e:nsis] FAIL: ${err.message}`);
    process.exitCode = 1;
  } else {
    throw err;
  }
} finally {
  uninstallIfPresent();
  // Возвращаем прежний профиль и убираем тестовый, чем бы ни закончился тест.
  if (existsSync(PROFILE_DIR)) rmSync(PROFILE_DIR, { recursive: true, force: true });
  if (profileBackup) {
    renameSync(profileBackup, PROFILE_DIR);
    log('прежний профиль возвращён');
  }
}

if (process.exitCode !== 1) {
  console.log('\n[e2e:nsis] OK: установка, запуск, обновление поверх и удаление прошли');
}
