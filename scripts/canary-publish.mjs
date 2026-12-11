#!/usr/bin/env node
/**
 * Публикация canary-релиза после пилотной проверки (docs/canary-process.md).
 *
 * Что делает:
 *  1. Находит draft-релиз тега (--tag v0.1.31 или текущая версия package.json).
 *  2. **До публикации** проверяет черновик обязательным шагом релиза —
 *     scripts/verify-update-feed.mjs: ассеты, version/size/url в latest.yml,
 *     sha512 скачанного exe, невидимость черновика для апдейтера.
 *  3. Если передан --notes <файл> — заменяет тело релиза на него (иначе
 *     остаются автосгенерированные notes из CI).
 *  4. Публикует draft.
 *  5. **После публикации** проверяет раздачу тем же чекером в стадии published:
 *     /releases/latest отдаёт именно этот тег, latest.yml и exe доступны
 *     анонимно, размер совпадает. Без этого релиз считается невыпущенным.
 *
 * До шага публикации скрипт ничего не меняет — его можно запускать повторно
 * как read-only проверку (без --publish он только верифицирует и печатает план).
 *
 * Требует: gh CLI, авторизованный (`gh auth login`), репозиторий — origin.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { verifyFeed } from './verify-update-feed.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ---------- CLI ----------
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const hasFlag = (name) => args.includes(name);

const tag = flag('--tag') ?? `v${JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version}`;
const notesFile = flag('--notes');
const doPublish = hasFlag('--publish');

// ---------- gh helpers (execFileSync: без shell, без инъекций) ----------
const gh = (args_, opts = {}) =>
  execFileSync('gh', args_, { cwd: root, encoding: 'utf8', stdio: opts.stdio ?? ['ignore', 'pipe', 'pipe'] });

const die = (msg) => {
  console.error(`canary-publish: ${msg}`);
  process.exit(1);
};

// 1. Draft-релиз тега.
let release;
try {
  release = JSON.parse(gh(['release', 'view', tag, '--json', 'isDraft,name,tagName,assets,body,url']));
} catch {
  die(`релиз ${tag} не найден (gh release view). Тег запушен? CI отработал?`);
}
if (!release.isDraft) {
  die(`релиз ${tag} уже опубликован — canary-этап пройден ранее, публиковать нечего.`);
}
console.log(`canary-publish: draft-релиз ${tag} найден (${release.url})`);

// 2. Ассеты.
const assets = release.assets ?? [];
const ymlAsset = assets.find((a) => a.name === 'latest.yml');
const exeAsset = assets.find((a) => a.name !== 'latest.yml' && a.name.endsWith('.exe'));
if (!ymlAsset || !exeAsset) {
  die(
    `у draft-релиза нет нужных ассетов (нужны installer .exe и latest.yml, есть: ${assets.map((a) => a.name).join(', ') || 'никаких'}) — CI не дошёл до release-шага?`
  );
}
console.log(`canary-publish: ассеты на месте: ${exeAsset.name}, latest.yml (${exeAsset.size} байт exe)`);

// 3. Обязательная проверка черновика (до публикации): ассеты, latest.yml,
//    version/размер/имя ассета, sha512 скачанного exe, canary-невидимость.
try {
  await verifyFeed({ tag, expect: 'draft', deep: true, log: (m) => console.log(`canary-publish:${m}`) });
} catch (e) {
  die(`проверка черновика не пройдена — публиковать нельзя.\n${e?.message ?? e}`);
}

// 4. Notes.
if (notesFile) {
  if (!existsSync(notesFile)) die(`--notes: файл ${notesFile} не найден`);
  gh(['release', 'edit', tag, '--notes-file', resolve(root, notesFile)]);
  console.log(`canary-publish: notes заменены из ${notesFile}`);
}

// 5. Публикация — единственный шаг с побочными эффектами.
if (!doPublish) {
  console.log(`\ncanary-publish: проверка пройдена. Публикация НЕ выполнена (нет --publish).`);
  console.log(`После вердикта пилотов: node scripts/canary-publish.mjs --tag ${tag} --publish${notesFile ? ` --notes ${notesFile}` : ''}`);
  process.exit(0);
}

gh(['release', 'edit', tag, '--draft=false']);
console.log(`canary-publish: ${tag} опубликован.`);

// 6. Обязательная проверка раздачи после публикации: именно тем путём, которым
//    ходит electron-updater. Релиз без неё считается невыпущенным.
//    sha512 здесь повторно не считаем (112 МБ): ассеты неизменяемы, а их
//    дайджест уже сверен на черновике; при сомнениях — `npm run verify:feed
//    -- --tag ${tag} --deep`.
try {
  await verifyFeed({ tag, expect: 'published', log: (m) => console.log(`canary-publish:${m}`) });
} catch (e) {
  die(
    `${tag} опубликован, но раздача не подтвердилась — проверьте latest.yml и откат по docs/release-playbook.md §5.\n${e?.message ?? e}`
  );
}
console.log(`canary-publish: раздача ${tag} подтверждена — electron-updater раздаёт обновление.`);
