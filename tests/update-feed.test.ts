import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import {
  assetDownloadUrl,
  auditFeed,
  buildLatestYml,
  parseLatestYml,
  tagForVersion,
  verifyFeed
} from '../scripts/verify-update-feed.mjs';

/** Дайджест в том же виде, в каком его пишет electron-builder (base64). */
const sha512 = (buf: Buffer | string): string => createHash('sha512').update(buf).digest('base64');

const EXE = 'Remote.Hub.Setup.0.1.37.exe';
const EXE_BYTES = Buffer.from('fake installer bytes for the feed check');
const YML = buildLatestYml({
  version: '0.1.37',
  name: EXE,
  sha512: sha512(EXE_BYTES),
  size: EXE_BYTES.length
});

const release = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  tag_name: 'v0.1.37',
  draft: true,
  prerelease: false,
  assets: [
    { name: 'latest.yml', size: Buffer.byteLength(YML) },
    { name: EXE, size: EXE_BYTES.length }
  ],
  ...over
});

describe('parseLatestYml', () => {
  it('читает файл, сгенерированный CI', () => {
    const yml = parseLatestYml(YML);
    expect(yml).toMatchObject({
      version: '0.1.37',
      url: EXE,
      path: EXE,
      size: EXE_BYTES.length
    });
    expect(yml.sha512).toBe(sha512(EXE_BYTES));
    expect(yml.fileSha512).toBe(yml.sha512);
  });

  it('разбирает вывод electron-builder (url с дефисами, CRLF)', () => {
    const eb =
      'version: 0.1.37\r\n' +
      'files:\r\n' +
      '  - url: Remote-Hub-Setup-0.1.37.exe\r\n' +
      '    sha512: ' +
      sha512(EXE_BYTES) +
      '\r\n' +
      '    size: ' +
      EXE_BYTES.length +
      '\r\n' +
      'path: Remote-Hub-Setup-0.1.37.exe\r\n' +
      'sha512: ' +
      sha512(EXE_BYTES) +
      '\r\n' +
      "releaseDate: '2026-10-05T15:49:18.714Z'\r\n";
    const yml = parseLatestYml(eb);
    expect(yml.version).toBe('0.1.37');
    expect(yml.url).toBe('Remote-Hub-Setup-0.1.37.exe');
    expect(yml.size).toBe(EXE_BYTES.length);
  });

  it('не путает files[0].sha512 с верхнеуровневым', () => {
    const yml = parseLatestYml(YML.replace(`    sha512: ${sha512(EXE_BYTES)}`, '    sha512: AAAA'));
    expect(yml.fileSha512).toBe('AAAA');
    expect(yml.sha512).toBe(sha512(EXE_BYTES));
  });

  it('возвращает null-поля на мусоре, а не бросает', () => {
    expect(parseLatestYml('')).toMatchObject({ version: null, url: null, size: null });
  });
});

describe('assetDownloadUrl / tagForVersion', () => {
  it('кодирует пробелы и сохраняет точки', () => {
    expect(
      assetDownloadUrl({ owner: 'Sovero', repo: 'remotehub', tag: 'v0.1.37', name: 'Remote Hub Setup 0.1.37.exe' })
    ).toBe('https://github.com/Sovero/remotehub/releases/download/v0.1.37/Remote%20Hub%20Setup%200.1.37.exe');
  });

  it('принимает версию с префиксом и без', () => {
    expect(tagForVersion('0.1.37')).toBe('v0.1.37');
    expect(tagForVersion('v0.1.37')).toBe('v0.1.37');
  });
});

describe('auditFeed', () => {
  const audit = (over: Record<string, unknown> = {}, ymlText = YML, expectStage: 'draft' | 'published' | null = null) =>
    auditFeed({ tag: 'v0.1.37', release: release(over), yml: parseLatestYml(ymlText), expect: expectStage });

  it('здоровая раздача не даёт проблем', () => {
    expect(audit()).toEqual([]);
  });

  it('ловит рассинхрон версии latest.yml и тега', () => {
    expect(audit({}, YML.replace('version: 0.1.37', 'version: 0.1.36')).join()).toContain('описывает версию 0.1.36');
  });

  it('ловит имя ассета, нормализованное GitHub (пробелы → точки)', () => {
    const problems = audit({ assets: [{ name: 'latest.yml', size: 1 }, { name: 'Dummy.0.1.37.exe', size: EXE_BYTES.length }] });
    expect(problems.join()).toContain('апдейтер получит 404');
  });

  it('ловит расхождение размера и битый sha512', () => {
    expect(audit({}, YML.replace(`size: ${EXE_BYTES.length}`, 'size: 1')).join()).toContain('не совпадает с размером ассета');
    expect(audit({}, YML.replace('sha512', 'sha384').replace('sha384', 'sha512').replace(/sha512: .*/g, 'sha512: short')).join()).toContain(
      'base64-дайджест'
    );
  });

  it('ловит отсутствие latest.yml, лишние exe и prerelease', () => {
    expect(audit({ assets: [{ name: EXE, size: EXE_BYTES.length }] }).join()).toContain('нет ассета latest.yml');
    expect(
      audit({
        assets: [
          { name: 'latest.yml', size: 1 },
          { name: EXE, size: EXE_BYTES.length },
          { name: 'Other.exe', size: 1 }
        ]
      }).join()
    ).toContain('2 .exe-ассета');
    expect(audit({ prerelease: true }).join()).toContain('prerelease');
  });

  it('сверяет стадию с ожиданием', () => {
    expect(audit({ draft: true }, YML, 'published').join()).toContain('всё ещё черновик');
    expect(audit({ draft: false }, YML, 'draft').join()).toContain('уже опубликован');
    expect(audit({ draft: false }, YML, 'published')).toEqual([]);
  });
});

describe('verifyFeed — стадия черновика', () => {
  /** Фейковый gh: отдаёт релиз из памяти и «скачивает» ассеты из фикстур. */
  const makeGh = (opts: { draft: boolean; latestTag: string; ymlText?: string; exeBytes?: Buffer; exeName?: string }) => {
    const fixtures = mkdtempSync(resolve(tmpdir(), 'rh-test-feed-'));
    const exeName = opts.exeName ?? EXE;
    writeFileSync(resolve(fixtures, 'latest.yml'), opts.ymlText ?? YML);
    writeFileSync(resolve(fixtures, exeName), opts.exeBytes ?? EXE_BYTES);
    const runGh = vi.fn((args: string[]) => {
      if (args[0] === 'api' && args[1].endsWith('/releases/latest')) {
        return JSON.stringify({ tag_name: opts.latestTag });
      }
      // gh release view — единственный способ достать черновик по тегу:
      // REST-эндпоинт releases/tags/<tag> на черновиках отдаёт 404.
      if (args[0] === 'release' && args[1] === 'view') {
        return JSON.stringify({
          tagName: 'v0.1.37',
          isDraft: opts.draft,
          isPrerelease: false,
          assets: [
            { name: 'latest.yml', size: Buffer.byteLength(opts.ymlText ?? YML) },
            { name: exeName, size: (opts.exeBytes ?? EXE_BYTES).length }
          ]
        });
      }
      if (args[0] === 'release' && args[1] === 'download') {
        const pattern = args[args.indexOf('--pattern') + 1];
        const dir = args[args.indexOf('--dir') + 1];
        writeFileSync(resolve(dir, pattern), readFileSync(resolve(fixtures, pattern)));
        return '';
      }
      throw new Error(`неожиданный вызов gh: ${args.join(' ')}`);
    });
    return { runGh, cleanup: () => rmSync(fixtures, { recursive: true, force: true }) };
  };

  it('подтверждает здоровый черновик, включая sha512 (--deep)', async () => {
    const { runGh, cleanup } = makeGh({ draft: true, latestTag: 'v0.1.34' });
    try {
      const report = await verifyFeed({ tag: 'v0.1.37', expect: 'draft', deep: true, repo: 'o/r', runGh, log: () => {} });
      expect(report.stage).toBe('draft');
      expect(report.checks.every((c: { ok: boolean }) => c.ok)).toBe(true);
      expect(report.checks.map((c: { text: string }) => c.text).join()).toContain('sha512 скачанного exe');
    } finally {
      cleanup();
    }
  });

  it('падает, если черновик виден апдейтеру (canary-ворота сломаны)', async () => {
    const { runGh, cleanup } = makeGh({ draft: true, latestTag: 'v0.1.37' });
    try {
      await expect(verifyFeed({ tag: 'v0.1.37', expect: 'draft', repo: 'o/r', runGh, log: () => {} })).rejects.toThrow(
        /canary-этап|нездорова/
      );
    } finally {
      cleanup();
    }
  });

  it('падает, если latest.yml ссылается не на тот ассет', async () => {
    const brokenYml = YML.replaceAll(EXE, 'Remote-Hub-Setup-0.1.37.exe');
    const { runGh, cleanup } = makeGh({ draft: true, latestTag: 'v0.1.34', ymlText: brokenYml, exeName: EXE });
    try {
      await expect(verifyFeed({ tag: 'v0.1.37', expect: 'draft', repo: 'o/r', runGh, log: () => {} })).rejects.toThrow(
        /апдейтер получит 404/
      );
    } finally {
      cleanup();
    }
  });

  it('падает, если sha512 не совпадает с ассетом', async () => {
    // Тот же размер, но другое содержимое — иначе сработает проверка размера.
    const tampered = Buffer.alloc(EXE_BYTES.length, 0x21);
    const { runGh, cleanup } = makeGh({ draft: true, latestTag: 'v0.1.34', exeBytes: tampered });
    try {
      await expect(
        verifyFeed({ tag: 'v0.1.37', expect: 'draft', deep: true, repo: 'o/r', runGh, log: () => {} })
      ).rejects.toThrow(/sha512 скачанного exe/);
    } finally {
      cleanup();
    }
  });
});

describe('verifyFeed — стадия публикации', () => {
  const response = (over: Record<string, unknown> = {}) => ({
    ok: true,
    status: 200,
    text: async () => YML,
    body: { cancel: async () => {} },
    headers: { get: () => null },
    ...over
  });

  const makeGh = (latestTag: string) =>
    vi.fn((args: string[]) => {
      if (args[0] === 'api' && args[1].endsWith('/releases/latest')) return JSON.stringify({ tag_name: latestTag });
      if (args[0] === 'release' && args[1] === 'view') {
        return JSON.stringify({ tagName: 'v0.1.37', isDraft: false, isPrerelease: false, assets: release().assets });
      }
      throw new Error(`неожиданный вызов gh: ${args.join(' ')}`);
    });

  it('подтверждает опубликованную раздачу: latest, latest.yml и exe', async () => {
    const doFetch = vi.fn(async () =>
      response({ status: 206, headers: { get: () => `bytes 0-0/${EXE_BYTES.length}` } })
    );
    const report = await verifyFeed({
      tag: 'v0.1.37',
      expect: 'published',
      repo: 'o/r',
      runGh: makeGh('v0.1.37'),
      fetch: doFetch,
      log: () => {}
    });
    expect(report.stage).toBe('published');
    expect(doFetch).toHaveBeenCalledTimes(2);
    expect(report.checks.map((c: { text: string }) => c.text).join()).toContain('/releases/latest отдаёт v0.1.37');
  });

  it('падает, если /releases/latest указывает на другую версию', async () => {
    await expect(
      verifyFeed({
        tag: 'v0.1.37',
        expect: 'published',
        repo: 'o/r',
        runGh: makeGh('v0.1.34'),
        fetch: vi.fn(async () => response()),
        latestAttempts: 1,
        log: () => {}
      })
    ).rejects.toThrow(/latest = v0.1.34/);
  });

  it('падает, если сервер отдаёт exe другого размера', async () => {
    const doFetch = vi.fn(async () => response({ status: 206, headers: { get: () => 'bytes 0-0/999' } }));
    await expect(
      verifyFeed({ tag: 'v0.1.37', expect: 'published', repo: 'o/r', runGh: makeGh('v0.1.37'), fetch: doFetch, log: () => {} })
    ).rejects.toThrow(/сервер заявляет 999 байт/);
  });

  it('дожидается перестановки флага latest после публикации', async () => {
    let calls = 0;
    const runGh = vi.fn((args: string[]) => {
      if (args[0] === 'api' && args[1].endsWith('/releases/latest')) {
        calls += 1;
        return JSON.stringify({ tag_name: calls >= 2 ? 'v0.1.37' : 'v0.1.34' });
      }
      if (args[0] === 'release' && args[1] === 'view') {
        return JSON.stringify({ tagName: 'v0.1.37', isDraft: false, isPrerelease: false, assets: release().assets });
      }
      throw new Error(`неожиданный вызов gh: ${args.join(' ')}`);
    });
    const doFetch = vi.fn(async () => response({ status: 206, headers: { get: () => `bytes 0-0/${EXE_BYTES.length}` } }));
    const report = await verifyFeed({
      tag: 'v0.1.37',
      expect: 'published',
      repo: 'o/r',
      runGh,
      fetch: doFetch,
      log: () => {}
    });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(report.stage).toBe('published');
  }, 15000);
});
