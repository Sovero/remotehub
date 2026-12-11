#!/usr/bin/env node
/**
 * Проверка раздачи автообновления — обязательный шаг релиза.
 *
 * Сверяет не рабочее дерево, а то, что реально увидит установленное приложение:
 *
 *   1. Релиз тега существует и не помечен prerelease.
 *   2. Ассеты: ровно один installer .exe + latest.yml (без latest.yml апдейтер
 *      не узнает о версии вовсе).
 *   3. latest.yml разбирается: version совпадает с тегом, url/path ссылаются на
 *      фактическое имя ассета (GitHub превращает пробелы в точки — классическая
 *      404 у апдейтера), size совпадает с размером ассета, sha512 похож на
 *      base64-дайджест.
 *   4. Стадия draft (до публикации): релиз НЕ виден через `/releases/latest` —
 *      canary-ворота действительно скрывают раздачу от пользователей.
 *   5. Стадия published (после публикации): `/repos/{owner}/{repo}/releases/latest`
 *      отдаёт именно этот тег — это тот самый эндпоинт, который опрашивает
 *      electron-updater (GitHubProvider), — latest.yml и exe скачиваются
 *      анонимно по публичным URL, а размер отданного exe совпадает с latest.yml.
 *   6. `--deep`: скачивает exe и сверяет sha512 (base64) с latest.yml — то, что
 *      получит пользователь, побитово совпадает с тем, что ждёт апдейтер.
 *      Черновик скачивается через `gh`, опубликованный ассет — анонимно.
 *
 * Запуск:
 *   node scripts/verify-update-feed.mjs --tag v0.1.37 --expect draft --deep
 *   node scripts/verify-update-feed.mjs --latest --expect published
 *   npm run verify:feed
 *
 * Коды возврата: 0 — раздача здорова, 1 — проблема (со списком причин).
 * Требуется `gh` (для черновиков — авторизованный) и доступ в сеть.
 *
 * Сеть и `gh` внедряются параметрами (`runGh`, `fetch`), поэтому обе стадии
 * проверяются юнит-тестами — tests/update-feed.test.ts.
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// Чистые помощники (покрыты tests/update-feed.test.ts)
// ---------------------------------------------------------------------------

/** Тег релиза для версии из package.json. */
export function tagForVersion(version) {
  return `v${String(version).replace(/^v/, '').trim()}`;
}

/**
 * Разбор latest.yml. Форма файла фиксирована генератором в release.yml и
 * electron-builder'ом: верхнеуровневые ключи без отступа, запись в `files:` —
 * с отступом. Полноценный YAML-парсер ради шести скаляров не нужен.
 */
export function parseLatestYml(text) {
  const out = { version: null, path: null, sha512: null, url: null, fileSha512: null, size: null };
  let inFiles = false;
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = raw.trim();
    if (!/^\s/.test(raw)) {
      inFiles = /^files:/.test(line);
      const kv = /^([A-Za-z][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
      if (!kv) continue;
      const [, key, value] = kv;
      if (key === 'version') out.version = unquote(value);
      else if (key === 'path') out.path = unquote(value);
      else if (key === 'sha512') out.sha512 = unquote(value);
      continue;
    }
    if (!inFiles) continue;
    const kv = /^(?:-\s*)?([A-Za-z][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const [, key, value] = kv;
    if (key === 'url' && out.url === null) out.url = unquote(value);
    else if (key === 'sha512' && out.fileSha512 === null) out.fileSha512 = unquote(value);
    else if (key === 'size' && out.size === null) out.size = Number(unquote(value));
  }
  return out;
}

function unquote(value) {
  return value.replace(/^['"]|['"]$/g, '').trim();
}

/**
 * Собирает latest.yml в том же виде, в каком его пишет CI — фикстура для
 * тестов и удобный способ показать, что ожидается от релиза.
 */
export function buildLatestYml({ version, name, sha512, size, releaseDate = new Date().toISOString() }) {
  return (
    `version: ${version}\n` +
    'files:\n' +
    `  - url: ${name}\n` +
    `    sha512: ${sha512}\n` +
    `    size: ${size}\n` +
    `path: ${name}\n` +
    `sha512: ${sha512}\n` +
    `releaseDate: '${releaseDate}'\n`
  );
}

/** Публичный URL ассета — ровно тот, который собирает electron-updater. */
export function assetDownloadUrl({ owner, repo, tag, name }) {
  return `https://github.com/${owner}/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`;
}

/** Проблемы раздачи. Пустой массив — всё сходится. Сеть не трогает. */
export function auditFeed({ tag, release, yml, expect }) {
  const problems = [];
  const version = tagForVersion(tag).slice(1);
  const assets = release?.assets ?? [];

  if (!release) return [`релиз ${tag} не найден`];
  if (expect && (release.draft === true) !== (expect === 'draft')) {
    problems.push(
      expect === 'draft'
        ? `ожидался черновик, а ${tag} уже опубликован — canary-этап пройден ранее?`
        : `${tag} всё ещё черновик: electron-updater черновики не видит, раздача не начнётся`
    );
  }
  if (release.prerelease === true) {
    problems.push(`${tag} помечен prerelease — апдейтер такие релизы игнорирует`);
  }

  const ymlAsset = assets.find((a) => a.name === 'latest.yml');
  const exeAssets = assets.filter((a) => /\.exe$/i.test(a.name));
  if (!ymlAsset) problems.push('в релизе нет ассета latest.yml — без него апдейтер не узнает о версии');
  if (exeAssets.length === 0) problems.push('в релизе нет установщика .exe');
  if (exeAssets.length > 1) {
    problems.push(
      `в релизе ${exeAssets.length} .exe-ассета (${exeAssets.map((a) => a.name).join(', ')}) — апдейтер возьмёт не тот`
    );
  }
  const exe = exeAssets[0];

  if (!yml) return problems.concat('latest.yml не прочитан');

  if (!yml.version) problems.push('latest.yml: нет поля version');
  else if (yml.version !== version) {
    problems.push(`latest.yml описывает версию ${yml.version}, а тег — ${version}`);
  }
  if (!yml.url) problems.push('latest.yml: нет поля files[0].url');
  if (!yml.path) problems.push('latest.yml: нет поля path');
  if (yml.url && yml.path && yml.url !== yml.path) {
    problems.push(`latest.yml: url (${yml.url}) и path (${yml.path}) различаются`);
  }
  const ref = yml.url ?? yml.path;
  if (exe && ref && ref !== exe.name) {
    problems.push(
      `latest.yml ссылается на «${ref}», а ассет называется «${exe.name}» — ` +
        'GitHub нормализует пробелы в точки, апдейтер получит 404'
    );
  }
  if (!yml.sha512) problems.push('latest.yml: нет поля sha512');
  else if (!/^[A-Za-z0-9+/]{86}==$/.test(yml.sha512)) {
    problems.push('latest.yml: sha512 не похож на base64-дайджест sha512 (86 символов + «==»)');
  }
  if (yml.fileSha512 && yml.sha512 && yml.fileSha512 !== yml.sha512) {
    problems.push('latest.yml: files[0].sha512 и верхнеуровневый sha512 различаются');
  }
  if (yml.size === null || yml.size === undefined) problems.push('latest.yml: нет поля files[0].size');
  else if (!Number.isFinite(yml.size)) problems.push('latest.yml: size не число');
  else if (exe && yml.size !== exe.size) {
    problems.push(`latest.yml: size ${yml.size} не совпадает с размером ассета ${exe.size}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// I/O (внедряется: runGh + fetch, см. шапку файла)
// ---------------------------------------------------------------------------

const defaultRunGh = (args) =>
  execFileSync('gh', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveRepo({ runGh }) {
  try {
    const name = runGh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim();
    if (/^[^/]+\/[^/]+$/.test(name)) return name;
  } catch {
    // Вне git-репозитория (например, в CI без checkout) — падаем на build.publish.
  }
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const publish = (pkg.build?.publish ?? [])[0];
  if (publish?.owner && publish?.repo) return `${publish.owner}/${publish.repo}`;
  throw new Error('не удалось определить репозиторий (gh repo view и build.publish не сработали)');
}

/** Сеть нестабильна, а после публикации CDN ещё разогревается — ретраим. */
async function fetchWithRetry(doFetch, url, init, { attempts = 5, label, log, check } = {}) {
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await doFetch(url, { redirect: 'follow', ...init });
      if (check && !check(res)) {
        last = new Error(`${label ?? url}: HTTP ${res.status}`);
        await res.body?.cancel?.();
      } else {
        return res;
      }
    } catch (e) {
      last = e;
    }
    if (attempt < attempts) {
      const waitMs = 1000 * 2 ** (attempt - 1);
      log?.(`  … ${label ?? url} не готова (${last?.message ?? last}), повтор через ${waitMs} мс`);
      await sleep(waitMs);
    }
  }
  throw last;
}

/**
 * Тег, который сейчас отдаёт /releases/latest — ровно его видит electron-updater.
 * Для только что опубликованного релиза ждём смену указателя с ретраями.
 */
async function readLatestTag({ runGh, repo, tag, stage, log, attempts = 6 }) {
  let latestTag = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    latestTag = JSON.parse(runGh(['api', `repos/${repo}/releases/latest`])).tag_name;
    if (stage === 'draft' || latestTag === tag || attempt === attempts) return latestTag;
    log(`  … GitHub ещё не переставил «latest» на ${tag} (сейчас ${latestTag}), повтор через ${attempt} с`);
    await sleep(1000 * attempt);
  }
  return latestTag;
}

/** Достаёт текст latest.yml из релиза: черновик — через gh, публичный — анонимно. */
async function readLatestYml({ runGh, doFetch, repo, tag, release, log }) {
  const asset = (release.assets ?? []).find((a) => a.name === 'latest.yml');
  if (!asset) return null;
  if (release.draft) {
    const dir = mkdtempSync(resolve(tmpdir(), 'rh-feed-'));
    try {
      runGh(['release', 'download', tag, '--pattern', 'latest.yml', '--dir', dir, '--clobber']);
      return readFileSync(resolve(dir, 'latest.yml'), 'utf8');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const [owner, name] = repo.split('/');
  const url = assetDownloadUrl({ owner, repo: name, tag, name: 'latest.yml' });
  const res = await fetchWithRetry(doFetch, url, { method: 'GET' }, {
    label: 'latest.yml по публичному URL',
    log,
    check: (r) => r.ok
  });
  return res.text();
}

/**
 * Скачивает exe и считает sha512 (base64) — так же, как electron-updater
 * проверяет целостность. Черновик отдаётся только с авторизацией (gh),
 * опубликованный ассет — анонимно, по тому же URL, что увидит приложение.
 */
async function hashRemoteExe({ runGh, doFetch, repo, tag, release, name, log }) {
  const owner = repo.split('/')[0];
  const repoName = repo.split('/')[1];
  if (release.draft) {
    const dir = mkdtempSync(resolve(tmpdir(), 'rh-feed-'));
    try {
      log?.(`  скачиваю ${name} из черновика (gh)…`);
      const out = resolve(dir, name);
      runGh(['release', 'download', tag, '--pattern', name, '--dir', dir, '--clobber']);
      const buf = readFileSync(out);
      return { sha512: createHash('sha512').update(buf).digest('base64'), bytes: buf.length };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const size = (release.assets ?? []).find((a) => a.name === name)?.size;
  const url = assetDownloadUrl({ owner, repo: repoName, tag, name });
  log?.(`  скачиваю ${name} по публичному URL (~${size ? Math.round(size / 1048576) : '?'} МБ)…`);
  const res = await fetchWithRetry(doFetch, url, { method: 'GET' }, { label: name, log, check: (r) => r.ok });
  const hash = createHash('sha512');
  let bytes = 0;
  for await (const chunk of res.body) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha512: hash.digest('base64'), bytes };
}

/** Отдаётся ли exe по URL из latest.yml: заголовки + заявленный полный размер. */
async function checkExeServed({ doFetch, repo, tag, name, log }) {
  const [owner, repoName] = repo.split('/');
  const url = assetDownloadUrl({ owner, repo: repoName, tag, name });
  const res = await fetchWithRetry(doFetch, url, { method: 'GET', headers: { Range: 'bytes=0-0' } }, {
    label: `${name} (range-запрос)`,
    log,
    check: (r) => r.ok || r.status === 206
  });
  const contentRange = res.headers.get('content-range');
  // Тело не читаем: нужны только заголовки, иначе 112 МБ впустую.
  await res.body?.cancel?.();
  const total = contentRange ? Number(contentRange.split('/')[1]) : null;
  return { url, status: res.status, total };
}

/**
 * Полная проверка раздачи тега. Возвращает отчёт; бросает Error с причинами,
 * если раздача нездорова.
 *
 * @param {{ tag?: string, latest?: boolean, expect?: 'draft'|'published'|null, deep?: boolean,
 *           repo?: string, log?: (msg: string) => void, latestAttempts?: number,
 *           runGh?: (args: string[]) => string, fetch?: typeof fetch }} options
 */
export async function verifyFeed(options = {}) {
  const log = options.log ?? ((msg) => console.log(msg));
  const runGh = options.runGh ?? defaultRunGh;
  const doFetch = options.fetch ?? fetch;
  const expect = options.expect ?? null;
  const repo = options.repo ?? resolveRepo({ runGh });
  const latestAttempts = options.latestAttempts ?? 6;
  const checks = [];
  const problems = [];
  // Каждая провалившаяся проверка обязана попасть в problems — иначе скрипт
  // вернёт успех, показав «✗» (ловилось тестом на видимом черновике).
  const record = (ok, text, detail) => {
    checks.push({ ok, text, detail });
    log(`  ${ok ? '✓' : '✗'} ${text}${detail ? ` — ${detail}` : ''}`);
    if (!ok) problems.push(detail ? `${text} — ${detail}` : text);
  };

  log(`verify-update-feed: репозиторий ${repo}`);

  let tag = options.tag;
  if (!tag) {
    if (options.latest) {
      tag = JSON.parse(runGh(['api', `repos/${repo}/releases/latest`])).tag_name;
      log(`  раздача сейчас указывает на ${tag} (/releases/latest)`);
    } else {
      const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
      tag = tagForVersion(pkg.version);
    }
  }

  // Именно `gh release view`, а не `repos/.../releases/tags/<tag>`: REST-эндпоинт
  // по тегу отдаёт 404 на черновиках (проверено на v0.1.33), а черновик —
  // основная проверяемая стадия. gh умеет добираться до черновиков по тегу.
  let release;
  try {
    const raws = JSON.parse(
      runGh(['release', 'view', tag, '--json', 'tagName,isDraft,isPrerelease,assets'])
    );
    release = {
      tag_name: raws.tagName,
      draft: raws.isDraft,
      prerelease: raws.isPrerelease,
      assets: (raws.assets ?? []).map((a) => ({ name: a.name, size: a.size }))
    };
  } catch {
    throw new Error(
      `релиз ${tag} не найден в ${repo} (gh release view) — тег запушен? CI дошёл до release-шага?`
    );
  }
  const stage = release.draft ? 'draft' : 'published';
  log(`verify-update-feed: ${tag}, стадия ${stage}`);

  const ymlText = await readLatestYml({ runGh, doFetch, repo, tag, release, log });
  const yml = ymlText ? parseLatestYml(ymlText) : null;
  problems.push(...auditFeed({ tag, release, yml, expect }));
  checks.push({
    ok: problems.length === 0,
    text: 'метаданные релиза и latest.yml',
    detail: problems.length ? problems.join('; ') : undefined
  });
  log(`  ${problems.length === 0 ? '✓' : '✗'} метаданные релиза и latest.yml${problems.length ? ` — ${problems.join('; ')}` : ''}`);

  // Стадия: черновик обязан быть невидим для апдейтера, публикация — видима.
  // Сразу после публикации GitHub переставляет флаг «latest» не мгновенно,
  // поэтому ожидание целевого тега — с ретраями (иначе ложное красное).
  const latestTag = await readLatestTag({ runGh, repo, tag, stage, log, attempts: latestAttempts });
  if (stage === 'draft') {
    record(
      latestTag !== tag,
      'черновик не виден через /releases/latest (canary-ворота держат раздачу)',
      latestTag === tag ? 'черновик виден апдейтеру — это сломало бы canary-этап' : `сейчас latest = ${latestTag}`
    );
  } else {
    record(
      latestTag === tag,
      `/releases/latest отдаёт ${tag} (входная точка electron-updater)`,
      latestTag === tag ? undefined : `latest = ${latestTag}`
    );
  }

  if (problems.length === 0 && yml) {
    const name = yml.url ?? yml.path;
    if (stage === 'published') {
      const served = await checkExeServed({ doFetch, repo, tag, name, log });
      const sizeOk = served.total === null || served.total === yml.size;
      record(
        sizeOk,
        `exe отдаётся по URL из latest.yml (HTTP ${served.status})`,
        served.total === null
          ? 'сервер не заявил полный размер — сверен только код ответа'
          : `сервер заявляет ${served.total} байт, latest.yml — ${yml.size}`
      );
      // Провал sizeOk уже добавлен в problems самим record.
    } else {
      log('  · публичный URL проверяется после публикации: ассеты черновика анонимно не раздаются');
    }

    if (options.deep) {
      const { sha512, bytes } = await hashRemoteExe({ runGh, doFetch, repo, tag, release, name, log });
      const digestOk = sha512 === yml.sha512;
      record(digestOk, 'sha512 скачанного exe совпадает с latest.yml', digestOk ? `${bytes} байт` : `фактический ${sha512}`);
    } else {
      log('  · sha512 не сверялся (без --deep)');
    }
  }

  if (problems.length > 0) {
    const err = new Error(`раздача ${tag} нездорова:\n  - ${problems.join('\n  - ')}`);
    err.checks = checks;
    throw err;
  }
  log(`verify-update-feed: раздача ${tag} здорова (${checks.length} проверок)`);
  return { repo, tag, stage, yml, checks };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = new URL(import.meta.url).href;
  const invoked = pathToFileURL(resolve(entry)).href;
  return process.platform === 'win32' ? self.toLowerCase() === invoked.toLowerCase() : self === invoked;
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const expect = flag('--expect');
  if (expect && expect !== 'draft' && expect !== 'published') {
    throw new Error(`--expect принимает draft или published, получено «${expect}»`);
  }
  await verifyFeed({
    tag: flag('--tag'),
    latest: args.includes('--latest'),
    expect,
    deep: args.includes('--deep')
  });
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(`verify-update-feed: ${err?.message ?? err}`);
    process.exit(1);
  });
}
