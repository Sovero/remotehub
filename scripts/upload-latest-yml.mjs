#!/usr/bin/env node
/**
 * Загружает latest.yml в GitHub Release текущей версии.
 * Вызывается из npm run dist после electron-builder.
 *
 * Требует: gh CLI (GitHub CLI), авторизованный через `gh auth login`.
 *
 * Поведение:
 *  - Если релиз для текущей версии существует — загружает/обновляет latest.yml.
 *  - Если релиза нет — пропускает (релиз будет создан позже вручную или через CI).
 *  - Если latest.yml нет в release/ — пропускает с предупреждением.
 *  - После загрузки обязательно прогоняет проверку раздачи
 *    (scripts/verify-update-feed.mjs) и падает, если она нездорова: локальный
 *    latest.yml от electron-builder ссылается на имя ассета с дефисами, а
 *    GitHub нормализует пробелы в точки — такой рассинхрон молча ломает
 *    автообновление (docs/release-playbook.md §4).
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, execSync } from 'node:child_process';
import { auditFeed, parseLatestYml, verifyFeed } from './verify-update-feed.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const version = pkg.version;
const tag = `v${version}`;
const latestYml = resolve(root, 'release', 'latest.yml');

// Грязное дерево: latest.yml описывает сборку не из коммита тега, и
// автообновление получит код, которого нет ни в одном теге. В CI так и должно
// быть (workflow правит версию в package.json) — там это просто строка в лог.
function warnIfTreeDirty() {
  let dirty;
  try {
    // replace, а не trim(): trim() съел бы ведущий пробел статуса первой
    // строки (" M file") и сдвинул бы имена файлов на символ.
    dirty = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).replace(/\s+$/, '');
  } catch {
    return; // не git-репозиторий — предупреждать не о чем
  }
  if (!dirty) return;

  const files = dirty.split(/\r?\n/).map((line) => line.slice(3));
  if (process.env.CI) {
    console.log(`upload-latest-yml: дерево изменено (${files.length}) — в CI это ожидаемо`);
    return;
  }
  console.warn(`upload-latest-yml: ВНИМАНИЕ — дерево изменено (${files.length}), latest.yml собран не из коммита тега:`);
  for (const file of files.slice(0, 5)) console.warn(`  - ${file}`);
  if (files.length > 5) console.warn(`  … и ещё ${files.length - 5}`);
}
warnIfTreeDirty();

if (!existsSync(latestYml)) {
  console.log(`upload-latest-yml: release/latest.yml не найден — пропускаем`);
  process.exit(0);
}

// Проверяем, существует ли релиз на GitHub
try {
  execSync(`gh release view "${tag}" --json tagName`, {
    stdio: 'pipe',
    cwd: root
  });
} catch {
  console.log(`upload-latest-yml: релиз ${tag} не найден на GitHub — пропускаем`);
  process.exit(0);
}

// Предполётная сверка (до загрузки): локальный latest.yml от electron-builder
// ссылается на имя ассета с дефисами, а GitHub нормализует пробелы в точки —
// залить такой файл значит молча сломать автообновление. Сверяем его с
// фактическими ассетами релиза и, если рассинхрон есть, ничего не заливаем.
const repoName = execSync('gh repo view --json nameWithOwner --jq .nameWithOwner', {
  cwd: root,
  encoding: 'utf8'
}).trim();
const releaseJson = JSON.parse(
  execSync(`gh api repos/${repoName}/releases/tags/${tag}`, { cwd: root, encoding: 'utf8' })
);
const preflight = auditFeed({
  tag,
  release: releaseJson,
  yml: parseLatestYml(readFileSync(latestYml, 'utf8')),
  expect: null
});
if (preflight.length > 0) {
  console.error(`upload-latest-yml: локальный latest.yml не соответствует релизу ${tag} — загрузка отменена:`);
  for (const problem of preflight) console.error(`  - ${problem}`);
  console.error(`  ассеты релиза: ${(releaseJson.assets ?? []).map((a) => a.name).join(', ') || 'нет'}`);
  process.exit(1);
}
console.log(`upload-latest-yml: предполётная сверка с релизом пройдена`);

// Загружаем latest.yml (--clobber перезаписывает если уже есть)
try {
  execSync(`gh release upload "${tag}" "${latestYml}" --clobber`, {
    stdio: 'inherit',
    cwd: root
  });
  console.log(`upload-latest-yml: latest.yml загружен в ${tag}`);
} catch (err) {
  console.error(`upload-latest-yml: ошибка загрузки — ${err.message}`);
  process.exit(1);
}

// Обязательная проверка раздачи обязательным шагом релиза: сверяем не файл на
// диске, а то, что реально лежит в релизе (version, имя ассета, size, sha512,
// видимость через /releases/latest и доступность exe).
try {
  await verifyFeed({ tag, log: (msg) => console.log(`upload-latest-yml:${msg}`) });
} catch (err) {
  console.error(`upload-latest-yml: раздача ${tag} не прошла проверку — ${err?.message ?? err}`);
  process.exit(1);
}
