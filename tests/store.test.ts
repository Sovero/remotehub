import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store, SchemaTooNewError } from '../src/main/store';
import { LEGACY_DEFAULT_FONT_FAMILY } from '../src/shared/fonts';
import { sealSecret, type Sealer } from '../src/main/store/crypto-format';
import {
  createGroup,
  createHost,
  DEFAULT_SETTINGS,
  SCHEMA_VERSION,
  type CredentialSet
} from '../src/shared/types';

const fakeSealer: Sealer = {
  available: () => true,
  seal: (plain) => Buffer.from(`SEALED:${plain}`, 'utf8'),
  unseal: (data) => data.toString('utf8').replace(/^SEALED:/, '')
};

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'remotehub-store-'));
  store = new Store(dir, fakeSealer);
});

afterEach(() => {
  // Папка во временной директории — чистить не обязательно, но чисто.
  void dir;
});

describe('profiles', () => {
  it('сохраняет и загружает дерево профилей', () => {
    const tree = [
      createGroup({ id: 'g1', name: 'Серверы' , children: [
        createHost({ id: 'h1', name: 'Prod', protocol: 'ssh', host: '10.0.0.1' })
      ]})
    ];
    store.saveProfiles(tree);
    const loaded = store.loadProfiles();
    expect(loaded.recovered).toBe(false);
    expect(loaded.data).toEqual(tree);
  });

  it('при отсутствии файла возвращает пустое дерево', () => {
    const loaded = store.loadProfiles();
    expect(loaded.data).toEqual([]);
  });

  it('пишет файл атомарно: временный файл не остаётся', () => {
    store.saveProfiles([createHost({ id: 'h1', name: 'X', protocol: 'ssh', host: 'h' })]);
    const files = readdirSync(dir);
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);
    expect(files).toContain('profiles.json');
  });

  it('повреждённый файл откладывается в .bak и возвращается пустое дерево', () => {
    writeFileSync(join(dir, 'profiles.json'), '{не json', 'utf8');
    const loaded = store.loadProfiles();
    expect(loaded.recovered).toBe(true);
    expect(loaded.data).toEqual([]);
    const backups = readdirSync(dir).filter((f) => f.startsWith('profiles.json.bak-'));
    expect(backups.length).toBe(1);
  });

  it('файл от более новой версии приложения даёт понятную ошибку', () => {
    writeFileSync(
      join(dir, 'profiles.json'),
      JSON.stringify({ schemaVersion: SCHEMA_VERSION + 5, tree: [] }),
      'utf8'
    );
    expect(() => store.loadProfiles()).toThrow(SchemaTooNewError);
  });

  it('файл без поля версии читается как схема 1', () => {
    writeFileSync(
      join(dir, 'profiles.json'),
      JSON.stringify({ tree: [createHost({ id: 'h1', name: 'Old', protocol: 'ssh', host: 'h' })] }),
      'utf8'
    );
    const loaded = store.loadProfiles();
    expect(loaded.recovered).toBe(false);
    expect(loaded.data).toHaveLength(1);
  });
});

describe('settings', () => {
  it('возвращает настройки по умолчанию при отсутствии файла', () => {
    const loaded = store.loadSettings();
    expect(loaded.data).toEqual(DEFAULT_SETTINGS);
  });

  it('дополняет частичные настройки значениями по умолчанию', () => {
    store.saveSettings({ ...DEFAULT_SETTINGS, fontSize: 16 });
    const loaded = store.loadSettings();
    expect(loaded.data.fontSize).toBe(16);
    expect(loaded.data.theme).toBe('dark');
  });

  it('добавляет iron для старого файла без выбора движка', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ schemaVersion: 1, settings: { theme: 'dark', fontSize: 15 } }),
      'utf8'
    );
    const loaded = store.loadSettings();
    expect(loaded.data.rdpEngine).toBe('iron');
    // Новое поле настроек у старого файла получает значение по умолчанию (R02).
    expect(loaded.data.rdpAutoFallbackToLegacy).toBe(false);
  });

  it('старый дефолт шрифта терминала заменяется стандартным', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ schemaVersion: 1, settings: { fontFamily: LEGACY_DEFAULT_FONT_FAMILY } }),
      'utf8'
    );
    expect(store.loadSettings().data.fontFamily).toBe(DEFAULT_SETTINGS.fontFamily);
  });

  it('осознанно выбранный шрифт терминала сохраняется', () => {
    store.saveSettings({ ...DEFAULT_SETTINGS, fontFamily: 'Fira Code, Consolas, monospace' });
    expect(store.loadSettings().data.fontFamily).toBe('Fira Code, Consolas, monospace');
  });

  it('сохраняет выбранный IronRDP-движок', () => {
    store.saveSettings({ ...DEFAULT_SETTINGS, rdpEngine: 'iron' });
    expect(store.loadSettings().data.rdpEngine).toBe('iron');
  });

  it('сохраняет включённый автопереход на системный RDP (R02)', () => {
    store.saveSettings({ ...DEFAULT_SETTINGS, rdpAutoFallbackToLegacy: true });
    expect(store.loadSettings().data.rdpAutoFallbackToLegacy).toBe(true);
  });

  it('повреждённый файл настроек откладывается в .bak', () => {
    writeFileSync(join(dir, 'settings.json'), '%%%', 'utf8');
    const loaded = store.loadSettings();
    expect(loaded.recovered).toBe(true);
    expect(loaded.data).toEqual(DEFAULT_SETTINGS);
  });
});

describe('миграция настроек OSC 52 → общая политика буфера', () => {
  /** Записать settings.json ровно так, как его оставила версия до общей политики. */
  const writeLegacy = (settings: Record<string, unknown>) =>
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ schemaVersion: 1, settings }), 'utf8');

  it('переносит старую политику в общую', () => {
    writeLegacy({ osc52Policy: 'deny' });

    expect(store.loadSettings().data.clipboardPolicy).toBe('deny');
  });

  it('переносит старый предел размера в общий', () => {
    writeLegacy({ osc52MaxBytes: 4096 });

    const settings = store.loadSettings().data;
    expect(settings.clipboardMaxBytes).toBe(4096);
    expect(settings.clipboardPolicy).toBe(DEFAULT_SETTINGS.clipboardPolicy);
  });

  it('новое поле приоритетнее старого', () => {
    writeLegacy({ osc52Policy: 'deny', clipboardPolicy: 'allow', osc52MaxBytes: 1, clipboardMaxBytes: 2 });

    const settings = store.loadSettings().data;
    expect(settings.clipboardPolicy).toBe('allow');
    expect(settings.clipboardMaxBytes).toBe(2);
  });

  it('старые ключи не возвращаются в settings.json', () => {
    writeLegacy({ osc52Policy: 'deny', osc52MaxBytes: 4096, theme: 'light' });

    const loaded = store.loadSettings();
    expect('osc52Policy' in loaded.data).toBe(false);
    expect('osc52MaxBytes' in loaded.data).toBe(false);

    store.saveSettings(loaded.data);
    const raw = readFileSync(join(dir, 'settings.json'), 'utf8');
    expect(raw).not.toContain('osc52');
    // Перенесённое значение при этом осталось.
    expect(JSON.parse(raw).settings.clipboardPolicy).toBe('deny');
  });

  it('ноль как предел переносится: «без ограничения» — осмысленное значение', () => {
    writeLegacy({ osc52MaxBytes: 0 });

    expect(store.loadSettings().data.clipboardMaxBytes).toBe(0);
  });

  it('без старых ключей остаются значения по умолчанию', () => {
    writeLegacy({ theme: 'light' });

    const settings = store.loadSettings().data;
    expect(settings.clipboardPolicy).toBe(DEFAULT_SETTINGS.clipboardPolicy);
    expect(settings.clipboardMaxBytes).toBe(DEFAULT_SETTINGS.clipboardMaxBytes);
  });
});

describe('credentials', () => {
  it('хранит шифротексты как есть и возвращает их же', () => {
    const sets: CredentialSet[] = [
      {
        id: 'c1',
        name: 'prod',
        username: 'root',
        passwordMode: 'stored',
        passwordCipher: sealSecret('p@ss', fakeSealer),
        keyFile: null,
        keyPassphraseCipher: null,
        useAgent: false
      }
    ];
    store.saveCredentials(sets);
    const loaded = store.loadCredentials();
    expect(loaded.data).toEqual(sets);
    expect(loaded.data[0].passwordCipher).toContain('enc:');
  });

  it('открытый текст пароля не попадает в файл', () => {
    store.saveCredentials([
      {
        id: 'c1',
        name: 'prod',
        username: 'root',
        passwordMode: 'stored',
        passwordCipher: sealSecret('p@ss', fakeSealer),
        keyFile: null,
        keyPassphraseCipher: null,
        useAgent: false
      }
    ]);
    const raw = readFileSync(join(dir, 'credentials.json'), 'utf8');
    expect(raw).not.toContain('p@ss');
  });
});

describe('paths', () => {
  it('возвращает пути в userData', () => {
    const p = store.paths();
    expect(p.dir).toBe(dir);
    expect(existsSync(p.dir)).toBe(true);
  });
});
