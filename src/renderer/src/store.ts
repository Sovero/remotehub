import { create } from 'zustand';
import { nanoid } from 'nanoid';
import type { Group, Host, HistoryEntry, RdpEngine, Runbook, Settings, Snippet, TreeNode } from '@shared/types';
import { createGroup, createHost } from '@shared/types';
import { DEFAULT_CLIPBOARD_MAX_BYTES, offerClipboardRequest } from '@shared/clipboard-policy';
import type { ClipboardAskRequest } from '@shared/clipboard-policy';
import { DEFAULT_FONT_FAMILY } from '@shared/fonts';
import type { PasswordSaveScope, SessionState, UpdateStatus } from '@shared/ipc-contract';
import { shouldAutoFallbackToLegacy } from '@shared/rdp-engine';
import {
  applyImport,
  credentialHostIds,
  duplicateHost,
  findNode,
  findParent,
  insertNode,
  moveNode as treeMove,
  removeNode,
  replaceNode,
  type ImportMode
} from '@shared/tree';

let toastSeq = 0;

/** Моменты принятых подтверждений по источникам — часы лимита частоты (см. offerClipboardRequest). */
let clipboardRecent: Record<string, number[]> = {};
/** Сколько запросов отброшено с прошлого тоста и таймер его отложенного показа. */
let clipboardDropped = 0;
let clipboardDropTimer: ReturnType<typeof setTimeout> | null = null;
/** Тост об отброшенных запросах ждёт паузы: иначе флуд заменяется флудом уведомлений. */
const CLIPBOARD_DROP_TOAST_MS = 2000;

/** Сказать вслух, сколько запросов потеряно: молча отбрасывать чужой текст нельзя. */
function noteClipboardDropped(count: number, toast: (message: string) => void): void {
  clipboardDropped += count;
  if (clipboardDropTimer) clearTimeout(clipboardDropTimer);
  clipboardDropTimer = setTimeout(() => {
    const dropped = clipboardDropped;
    clipboardDropped = 0;
    clipboardDropTimer = null;
    toast(`Буфер обмена: отброшено запросов — ${dropped}. Источник копирует слишком часто`);
  }, CLIPBOARD_DROP_TOAST_MS);
}

interface Toast {
  id: number;
  message: string;
}

/**
 * Запись в журнал событий из renderer (переходы состояний сессий, ошибки UI).
 * Потокобезопасна: уходит в main по IPC, оттуда — во все окна.
 */
export function appLog(
  level: 'info' | 'warn' | 'error',
  source: 'app' | 'rdp' | 'iron' | 'vnc' | 'ssh' | 'update' | 'sftp' | 'system',
  message: string
): void {
  try {
    window.api.addLog({ level, source, message });
  } catch {
    // preload может быть недоступен в тестах — не роняем приложение.
  }
}

export interface HostKeyPrompt {
  kind: 'new' | 'changed';
  host: string;
  port: string;
  algo: string;
  /** Без префикса "SHA256:" — его добавляет только отображение. */
  fingerprint: string;
  /** Только для kind: 'changed' — отпечаток, который был сохранён раньше. */
  oldFingerprint?: string;
}

/**
 * Распознаёт SessionState.detail вида "host-key:new:<host>:<port>:<algo>:<fingerprint>"
 * или "host-key:changed:<host>:<port>:<algo>:<fingerprint>:<oldFingerprint>" — формат,
 * которым main (SshSession.handleHostKey) сообщает об auth-required из-за проверки
 * host key. Возвращает null для обычного запроса пароля.
 */
export function parseHostKeyDetail(detail: string | undefined): HostKeyPrompt | null {
  if (!detail || !detail.startsWith('host-key:')) return null;
  const parts = detail.split(':');
  const [, kindRaw, host, port, algo, fingerprint, oldFingerprint] = parts;
  if ((kindRaw !== 'new' && kindRaw !== 'changed') || !host || !port || !algo || !fingerprint) return null;
  return { kind: kindRaw, host, port, algo, fingerprint, oldFingerprint };
}

export interface SessionTab {
  sessionId: string;
  hostId: string | null;
  title: string;
  protocol: string;
  kind: 'terminal' | 'vnc' | 'rdp' | 'sftp';
  state: SessionState;
  /** Движок, на котором создана эта вкладка; настройка не меняет уже живую сессию. */
  rdpEngine?: RdpEngine;
  /** Движок выбран автоматически при ошибке IronRDP (R02) — видно в статус-баре. */
  rdpEngineAuto?: boolean;
  adHocHost: Host | null;
  startedAt: number | null;
  /** Транзитная информация VNC-сессии (порт моста и пароль — только в памяти). */
  vnc?: { port: number; password: string | undefined } | null;
  /** Домашний каталог для SFTP (только в памяти). */
  sftpHome?: string | null;
}

export type DialogState =
  | { type: 'host'; host: Host | null; parentId: string | null }
  | { type: 'group'; group: Group | null; parentId: string | null }
  | { type: 'confirm'; title: string; message: string; confirmLabel?: string; danger?: boolean; onConfirm: () => void | Promise<void> }
  | { type: 'import' }
  | {
      type: 'password';
      sessionId: string;
      title: string;
      detail: string;
      /** Набор, чей сохранённый пароль не подошёл: предлагаем заменить пароль. */
      savedCredential?: { name: string; hostCount: number };
    }
  | { type: 'new-session' }
  | { type: 'credentials' }
  | { type: 'snippets' }
  | { type: 'hotkeys' }
  | { type: 'about' }
  | { type: 'whats-new' }
  | { type: 'help'; sectionId?: string }
  | { type: 'tunnels'; sessionId: string; title: string; host: Host }
  | { type: 'history' }
  | { type: 'logs' }
  | { type: 'runbooks' }
  | { type: 'runbook-edit'; runbook?: Runbook }
  | { type: 'settings' }
  | null;

interface AppState {
  tree: TreeNode[];
  settings: Settings;
  appInfo: { version: string; electron: string; arch: string } | null;
  ready: boolean;
  toasts: Toast[];
  dialog: DialogState;
  /** Запросы из сессий, ждущие подтверждения записи в буфер (политика «спрашивать»). */
  clipboardRequests: ClipboardAskRequest[];
  tabs: SessionTab[];
  activeTabId: string | null;
  /** Состояние автообновления (транслируется из главного процесса). */
  update: UpdateStatus;
  init: () => Promise<void>;
  applyUpdateState: (state: UpdateStatus) => void;
  /** «Что нового»: открыть один раз после обновления версии (сравнение lastSeenVersion). */
  maybeShowWhatsNew: () => Promise<void>;
  checkUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
  dismissUpdate: () => void;
  saveTree: (tree: TreeNode[]) => Promise<void>;
  setTree: (tree: TreeNode[]) => void;
  patchSettings: (patch: Partial<Settings>) => Promise<void>;
  /** Поставить текст из сессии в очередь подтверждения записи в буфер. */
  enqueueClipboardRequest: (request: ClipboardAskRequest) => void;
  /** Ответ на первый запрос: снять его с очереди. Запись в буфер делает диалог. */
  resolveClipboardRequest: () => void;
  pushToast: (message: string) => void;
  dismissToast: (id: number) => void;
  openDialog: (d: Exclude<DialogState, null>) => void;
  closeDialog: () => void;
  /** Онбординг-мастер: первый запуск или ручной вызов. */
  onboardingOpen: boolean;
  openOnboarding: () => void;
  closeOnboarding: () => void;
  finishOnboarding: () => Promise<void>;
  upsertHost: (host: Host, parentId: string | null) => Promise<void>;
  upsertGroup: (group: Group, parentId: string | null) => Promise<void>;
  deleteNode: (id: string) => Promise<void>;
  toggleGroup: (id: string) => Promise<void>;
  moveNode: (id: string, targetParentId: string | null, afterId?: string | null) => Promise<void>;
  duplicateNode: (id: string) => Promise<void>;
  exportTree: () => Promise<void>;
  importTree: (mode: ImportMode) => Promise<void>;
  // сессии
  openSession: (host: Host, opts?: { password?: string; adHoc?: boolean }) => Promise<void>;
  openAdHoc: (host: Host) => Promise<void>;
  openRdp: (host: Host) => Promise<void>;
  openVnc: (host: Host) => Promise<void>;
  openSftp: (host: Host) => Promise<void>;
  reconnectTab: (sessionId: string) => Promise<void>;
  /**
   * Переключает вкладку на запасной RDP-движок (MsRdpClient ActiveX, встроенный
   * HWND) — для серверов, чей сертификат несовместим с TLS-стеком IronRDP.
   */
  useLegacyRdpEngine: (sessionId: string) => Promise<void>;
  /**
   * R02: автопереход на системный RDP при ошибке IronRDP — по галочке
   * settings.rdpAutoFallbackToLegacy, без кнопки в оверлее.
   */
  autoFallbackToLegacyRdp: (sessionId: string, reason?: string) => Promise<void>;
  closeTab: (sessionId: string, force?: boolean) => Promise<void>;
  switchTab: (sessionId: string) => void;
  submitPassword: (sessionId: string, password: string, saveScope?: PasswordSaveScope) => Promise<void>;
  /** Ответ пользователя на диалог подтверждения host key сервера (см. parseHostKeyDetail). */
  submitHostKeyDecision: (sessionId: string, accept: boolean) => Promise<void>;
  applySessionState: (sessionId: string, state: SessionState) => void;
  saveAdHocAsProfile: (sessionId: string) => Promise<void>;
  persistTabs: () => void;
  saveSnippet: (snippet: Snippet) => Promise<void>;
  deleteSnippet: (id: string) => Promise<void>;
  // History
  history: HistoryEntry[];
  loadHistory: () => Promise<void>;
  addHistory: (entry: Omit<HistoryEntry, 'id'>) => Promise<void>;
  clearHistory: () => Promise<void>;
  // Runbooks
  runbooks: Runbook[];
  loadRunbooks: () => Promise<void>;
  saveRunbook: (runbook: Runbook) => Promise<void>;
  deleteRunbook: (id: string) => Promise<void>;
  runRunbook: (runbookId: string, hostId: string, password?: string) => Promise<void>;
  stopRunbook: (runbookId: string, hostId: string) => Promise<void>;
  // Monitor
  monitorCheckAll: () => Promise<void>;
}

export const useApp = create<AppState>((set, get) => ({
  tree: [],
  history: [],
  runbooks: [],
  settings: {
    theme: 'dark',
    fontSize: 14,
    fontFamily: DEFAULT_FONT_FAMILY,
    accent: '#2d95ec',
    confirmOnDelete: true,
    restoreTabs: true,
    rdpAutoAcceptCert: true,
    clipboardPolicy: 'ask',
    clipboardMaxBytes: DEFAULT_CLIPBOARD_MAX_BYTES,
    rdpEngine: 'iron',
    rdpAutoFallbackToLegacy: false,
    winBounds: null,
    openTabs: [],
    snippets: [],
    history: [],
    runbooks: [],
    monitorIntervalSec: 0,
    hostStatuses: [],
    onboardingDone: false,
    helpErrorShown: false,
    lastSeenVersion: null,
    logDialogSize: null,
    historyDialogSize: null,
    sidebarCollapsed: false
  },
  clipboardRequests: [],
  appInfo: null,
  ready: false,
  toasts: [],
  dialog: null,
  tabs: [],
  activeTabId: null,
  update: { status: 'idle' },

  applyUpdateState: (update) => set({ update }),

  maybeShowWhatsNew: async () => {
    const { appInfo, settings, dialog, onboardingOpen } = get();
    if (!appInfo) return;
    // Чистый первый запуск (онбординг ещё не пройден и версия не записана) —
    // ничего не показываем, просто запоминаем текущую версию.
    const freshInstall = settings.lastSeenVersion === null && !settings.onboardingDone;
    if (freshInstall) {
      await get().patchSettings({ lastSeenVersion: appInfo.version });
      return;
    }
    // Версия не менялась — «Что нового» для неё уже показывали.
    if (settings.lastSeenVersion === appInfo.version) return;
    // Поверх другого диалога/онбординга не открываем, но версию запоминаем,
    // чтобы не спрашивать на каждом следующем старте.
    if (dialog === null && !onboardingOpen) {
      get().openDialog({ type: 'whats-new' });
    }
    await get().patchSettings({ lastSeenVersion: appInfo.version });
  },

  checkUpdates: async () => {
    await window.api.checkForUpdates();
  },

  downloadUpdate: async () => {
    await window.api.downloadUpdate();
  },

  installUpdate: async () => {
    await window.api.quitAndInstall();
  },

  dismissUpdate: () => set({ update: { status: 'idle' } }),

  init: async () => {
    const [profiles, settings, info] = await Promise.all([
      window.api.getProfiles(),
      window.api.getSettings(),
      window.api.appInfo()
    ]);
    set({
      tree: profiles.tree,
      settings: settings.settings,
      appInfo: info,
      ready: true
    });
    // Восстановление вкладок (A05): только хосты, существующие в дереве.
    if (settings.settings.restoreTabs && settings.settings.openTabs.length > 0) {
      const restored: SessionTab[] = [];
      for (const meta of settings.settings.openTabs) {
        if (meta.kind !== 'terminal') continue;
        if (meta.hostId) {
          const node = findNode(profiles.tree, meta.hostId);
          if (!node || node.kind !== 'host') continue;
          restored.push({
            sessionId: meta.sessionId,
            hostId: meta.hostId,
            title: node.name,
            protocol: node.protocol,
            kind: 'terminal',
            state: { phase: 'closed', reason: 'Вкладка восстановлена после перезапуска' },
            adHocHost: null,
            startedAt: null
          });
        } else if (meta.adHocHost) {
          restored.push({
            sessionId: meta.sessionId,
            hostId: null,
            title: meta.title,
            protocol: meta.adHocHost.protocol,
            kind: 'terminal',
            state: { phase: 'closed', reason: 'Вкладка восстановлена после перезапуска' },
            adHocHost: meta.adHocHost,
            startedAt: null
          });
        }
      }
      if (restored.length > 0) {
        set({ tabs: restored, activeTabId: restored[0].sessionId });
      }
    }
    if (profiles.recovered) {
      get().pushToast('Файл профилей был повреждён — восстановлена пустая копия, повреждённый файл сохранён как .bak');
    }
    if (settings.recovered) {
      get().pushToast('Файл настроек был повреждён — применены настройки по умолчанию');
    }
    // Загрузка истории и runbook-ов
    const [historyRes, runbooksRes] = await Promise.all([
      window.api.getHistory(),
      window.api.getRunbooks()
    ]);
    set({ history: historyRes.entries, runbooks: runbooksRes.runbooks });
    // «Что нового» после обновления: сравнение сохранённой и текущей версии.
    await get().maybeShowWhatsNew();
  },

  saveTree: async (tree) => {
    await window.api.saveProfiles(tree);
    set({ tree });
  },

  setTree: (tree) => set({ tree }),

  enqueueClipboardRequest: (request) => {
    const update = offerClipboardRequest(
      { queue: get().clipboardRequests, recent: clipboardRecent },
      request,
      Date.now()
    );
    clipboardRecent = update.state.recent;
    if (update.dropped > 0) noteClipboardDropped(update.dropped, get().pushToast);
    set({ clipboardRequests: update.state.queue });
  },

  resolveClipboardRequest: () => set((s) => ({ clipboardRequests: s.clipboardRequests.slice(1) })),

  patchSettings: async (patch) => {
    const res = await window.api.setSettings(patch);
    set({ settings: res.settings });
  },

  pushToast: (message) => {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { id, message }] }));
    setTimeout(() => get().dismissToast(id), 6000);
  },

  dismissToast: (id) => {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  openDialog: (d) => {
    set({ dialog: d });
  },
  closeDialog: () => {
    set({ dialog: null });
  },
  onboardingOpen: false,
  openOnboarding: () => {
    set({ onboardingOpen: true, dialog: null });
  },
  closeOnboarding: () => {
    set({ onboardingOpen: false });
  },
  finishOnboarding: async () => {
    await get().patchSettings({ onboardingDone: true });
    set({ onboardingOpen: false });
  },

  upsertHost: async (host, parentId) => {
    const { tree } = get();
    const exists = findNode(tree, host.id) !== null;
    const next = exists ? replaceNode(tree, host.id, host) : insertNode(tree, host, parentId);
    await window.api.saveProfiles(next);
    set({ tree: next });
  },

  upsertGroup: async (group, parentId) => {
    const { tree } = get();
    const exists = findNode(tree, group.id) !== null;
    const next = exists ? replaceNode(tree, group.id, group) : insertNode(tree, group, parentId);
    await window.api.saveProfiles(next);
    set({ tree: next });
  },

  deleteNode: async (id) => {
    const { tree } = get();
    const next = removeNode(tree, id);
    await window.api.saveProfiles(next);
    set({ tree: next });
  },

  toggleGroup: async (id) => {
    const { tree } = get();
    const node = findNode(tree, id);
    if (!node || node.kind !== 'group') return;
    const next = replaceNode(tree, id, { ...node, collapsed: !node.collapsed });
    await window.api.saveProfiles(next);
    set({ tree: next });
  },

  moveNode: async (id, targetParentId, afterId) => {
    const { tree } = get();
    const next = treeMove(tree, id, targetParentId, afterId ?? null);
    if (next === tree) return;
    await window.api.saveProfiles(next);
    set({ tree: next });
  },

  duplicateNode: async (id) => {
    const { tree } = get();
    const node = findNode(tree, id);
    if (!node || node.kind !== 'host') return;
    const copy = duplicateHost(node);
    const parent = findParent(tree, id);
    const next = insertNode(tree, copy, parent?.id ?? null);
    await window.api.saveProfiles(next);
    set({ tree: next });
    get().pushToast(`Хост «${copy.name}» создан`);
  },

  exportTree: async () => {
    const res = await window.api.exportProfiles();
    if (res.ok) get().pushToast(`Профили экспортированы: ${res.path}`);
    else if (res.canceled) void 0;
    else get().pushToast(`Экспорт не удался: ${res.error ?? 'неизвестная ошибка'}`);
  },

  importTree: async (mode) => {
    const res = await window.api.importProfiles();
    if (!res.ok) {
      if (!res.canceled) get().pushToast(`Импорт не удался: ${res.error ?? 'неизвестная ошибка'}`);
      return;
    }
    const current = get().tree;
    const next = applyImport(current, res.tree ?? [], mode);
    await window.api.saveProfiles(next);
    set({ tree: next });
    get().pushToast(
      mode === 'replace'
        ? 'Дерево профилей заменено импортированным'
        : `Импортировано: добавлено ${(res.tree ?? []).length} узлов`
    );
  },

  // ---- сессии ----

  openSession: async (host, opts) => {
    if (host.protocol === 'rdp') {
      await get().openRdp(host);
      return;
    }
    if (host.protocol === 'vnc') {
      await get().openVnc(host);
      return;
    }
    const sessionId = nanoid(10);
    const tab: SessionTab = {
      sessionId,
      hostId: host.id,
      title: host.name,
      protocol: host.protocol,
      kind: 'terminal',
      state: { phase: 'connecting' },
      adHocHost: opts?.adHoc ? host : null,
      startedAt: null
    };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: sessionId }));
    // Record history entry
    void get().addHistory({
      hostId: host.id,
      hostName: host.name,
      protocol: host.protocol,
      address: `${host.host}:${host.port ?? 22}`,
      connectedAt: new Date().toISOString(),
      disconnectedAt: null,
      durationMs: null,
      ok: true,
      error: null
    });
    const res = await window.api.openSession({ sessionId, host, password: opts?.password });
    // sessionId из main может отличаться (для ad-hoc), синхронизируем
    if (res.sessionId && res.sessionId !== sessionId) {
      set((s) => ({
        tabs: s.tabs.map((t) => (t.sessionId === sessionId ? { ...t, sessionId: res.sessionId } : t)),
        activeTabId: res.sessionId
      }));
    }
    get().persistTabs();
  },

  openAdHoc: async (host) => {
    await get().openSession(host, { adHoc: true });
  },

  openRdp: async (host) => {
    const sessionId = nanoid(10);
    const rdpEngine = get().settings.rdpEngine;
    set((s) => ({
      tabs: [
        ...s.tabs,
        {
          sessionId,
          hostId: host.id,
          title: host.name,
          protocol: 'rdp',
          kind: 'rdp',
          rdpEngine,
          state: { phase: 'connecting' },
          adHocHost: null,
          startedAt: null
        }
      ],
      activeTabId: sessionId
    }));
    void get().addHistory({
      hostId: host.id,
      hostName: host.name,
      protocol: 'rdp',
      address: `${host.host}:${host.port ?? 3389}`,
      connectedAt: new Date().toISOString(),
      disconnectedAt: null,
      durationMs: null,
      ok: true,
      error: null
    });
    if (rdpEngine === 'iron') {
      // Движок iron: мост и соединение открывает IronRdpView внутри вкладки.
      get().persistTabs();
      return;
    }
    const res = await window.api.rdpjsLaunch({
      sessionId,
      host: host.host,
      port: host.port ?? 3389,
      username: host.username,
      password: '',
      credentialId: host.credentialId,
      width: host.rdp.width,
      height: host.rdp.height
    });
    if (res.ok) {
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.sessionId === sessionId ? { ...t, state: { phase: 'connected' }, startedAt: Date.now() } : t
        )
      }));
    } else {
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.sessionId === sessionId
            ? { ...t, state: { phase: 'error', message: res.error ?? 'Не удалось запустить RDP' } }
            : t
        )
      }));
    }
    get().persistTabs();
  },

  openVnc: async (host) => {
    const sessionId = nanoid(10);
    set((s) => ({
      tabs: [
        ...s.tabs,
        {
          sessionId,
          hostId: host.id,
          title: host.name,
          protocol: 'vnc',
          kind: 'vnc',
          state: { phase: 'connecting' },
          adHocHost: null,
          startedAt: null,
          vnc: null
        }
      ],
      activeTabId: sessionId
    }));
    void get().addHistory({
      hostId: host.id,
      hostName: host.name,
      protocol: 'vnc',
      address: `${host.host}:${host.port ?? 5900}`,
      connectedAt: new Date().toISOString(),
      disconnectedAt: null,
      durationMs: null,
      ok: true,
      error: null
    });
    const res = await window.api.vncOpen({ sessionId, host });
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.sessionId === sessionId
          ? res.ok
            ? {
                ...t,
                state: { phase: 'connected' },
                startedAt: Date.now(),
                vnc: { port: res.port ?? 0, password: res.password }
              }
            : { ...t, state: { phase: 'error', message: res.error ?? 'Не удалось открыть VNC' } }
          : t
      )
    }));
    get().persistTabs();
  },

  openSftp: async (host) => {
    const sessionId = nanoid(10);
    set((s) => ({
      tabs: [
        ...s.tabs,
        {
          sessionId,
          hostId: host.id,
          title: host.name,
          protocol: host.protocol,
          kind: 'sftp',
          state: { phase: 'connecting' },
          adHocHost: null,
          startedAt: null,
          sftpHome: null
        }
      ],
      activeTabId: sessionId
    }));
    void get().addHistory({
      hostId: host.id,
      hostName: host.name,
      protocol: host.protocol,
      address: `${host.host}:${host.port ?? 22}`,
      connectedAt: new Date().toISOString(),
      disconnectedAt: null,
      durationMs: null,
      ok: true,
      error: null
    });
    const res = await window.api.sftpOpen({ sessionId, host });
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.sessionId === sessionId
          ? res.ok
            ? {
                ...t,
                state: { phase: 'connected' },
                startedAt: Date.now(),
                sftpHome: res.home ?? null
              }
            : { ...t, state: { phase: 'error', message: res.error ?? 'Не удалось открыть SFTP' } }
          : t
      )
    }));
    get().persistTabs();
  },

  reconnectTab: async (sessionId) => {
    const { tabs } = get();
    const tab = tabs.find((t) => t.sessionId === sessionId);
    if (!tab) return;
    await window.api.sessionClose(sessionId);
    let host: Host | null = tab.adHocHost;
    if (!host && tab.hostId) {
      const node = findNode(get().tree, tab.hostId);
      if (node && node.kind === 'host') host = node;
    }
    if (!host) {
      get().pushToast('Профиль хоста не найден — удалите вкладку');
      return;
    }
    if (tab.kind === 'rdp') {
      // Ручной выбор движка (legacy) переживает переподключение — не откатываем
      // на глобальную настройку, если пользователь явно переключился на неё.
      const rdpEngine = tab.rdpEngine === 'legacy' ? 'legacy' : get().settings.rdpEngine;
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.sessionId === sessionId
            ? { ...t, rdpEngine, state: { phase: 'connecting' } }
            : t
        )
      }));
      if (rdpEngine === 'iron') {
        // Движок iron: перезапуск соединения выполняет IronRdpView по событию.
        window.dispatchEvent(new CustomEvent(`iron-reconnect-${sessionId}`));
        return;
      }
      if (rdpEngine === 'legacy') {
        // Движок legacy: перезапуск выполняет LegacyRdpView по событию.
        window.dispatchEvent(new CustomEvent(`legacy-reconnect-${sessionId}`));
        return;
      }
      const res = await window.api.rdpjsLaunch({
        sessionId,
        host: host.host,
        port: host.port ?? 3389,
        username: host.username,
        password: '',
        credentialId: host.credentialId,
        width: host.rdp.width,
        height: host.rdp.height
      });
      if (res.ok) {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.sessionId === sessionId ? { ...t, state: { phase: 'connected' }, startedAt: Date.now() } : t
          )
        }));
      } else {
        set((s) => ({
          tabs: s.tabs.map((t) =>
            t.sessionId === sessionId
              ? { ...t, state: { phase: 'error', message: res.error ?? 'Не удалось запустить RDP' } }
              : t
          )
        }));
      }
      return;
    }
    if (tab.kind === 'vnc') {
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.sessionId === sessionId ? { ...t, state: { phase: 'connecting' }, vnc: null } : t
        )
      }));
      const res = await window.api.vncOpen({ sessionId, host });
      set((s) => ({
        tabs: s.tabs.map((t) =>
          t.sessionId === sessionId
            ? res.ok
              ? {
                  ...t,
                  state: { phase: 'connected' },
                  startedAt: Date.now(),
                  vnc: { port: res.port ?? 0, password: res.password }
                }
              : { ...t, state: { phase: 'error', message: res.error ?? 'Не удалось открыть VNC' } }
            : t
        )
      }));
      return;
    }
    const newId = nanoid(10);
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.sessionId === sessionId
          ? { ...t, sessionId: newId, state: { phase: 'connecting' }, startedAt: null }
          : t
      ),
      activeTabId: newId
    }));
    const res = await window.api.openSession({ host });
    if (res.sessionId !== newId) {
      set((s) => ({
        tabs: s.tabs.map((t) => (t.sessionId === newId ? { ...t, sessionId: res.sessionId } : t)),
        activeTabId: res.sessionId
      }));
    }
    get().persistTabs();
  },

  useLegacyRdpEngine: async (sessionId) => {
    const { tabs } = get();
    const tab = tabs.find((t) => t.sessionId === sessionId);
    if (!tab || tab.kind !== 'rdp') return;
    // Останавливает текущую сессию движка (iron-мост и т.п.) перед переключением.
    await window.api.sessionClose(sessionId);
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.sessionId === sessionId ? { ...t, rdpEngine: 'legacy', state: { phase: 'connecting' } } : t
      )
    }));
  },

  /**
   * Автопереход на системный RDP вместо ожидания клика по кнопке в оверлее:
   * решает чистая политика shouldAutoFallbackToLegacy (RDP-вкладка на iron,
   * фаза error, включённая галочка, без повторной попытки). Дальше — тот же
   * путь, что у кнопки: остановить iron-сессию и создать legacy-панель.
   */
  autoFallbackToLegacyRdp: async (sessionId, reason) => {
    const tab = get().tabs.find((t) => t.sessionId === sessionId);
    if (!tab) return;
    if (
      !shouldAutoFallbackToLegacy({
        kind: tab.kind,
        engine: tab.rdpEngine ?? get().settings.rdpEngine,
        phase: tab.state.phase,
        enabled: get().settings.rdpAutoFallbackToLegacy,
        alreadyAttempted: tab.rdpEngineAuto === true
      })
    ) {
      return;
    }
    // Фаза и метка меняются синхронно: повторные события ошибки, пришедшие до
    // ответа sessionClose, второй переход не запустят.
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.sessionId === sessionId ? { ...t, rdpEngineAuto: true, state: { phase: 'connecting' } } : t
      )
    }));
    const trimmed = reason ? reason.slice(0, 140) : '';
    const detail = reason ? ': ' + trimmed + (reason.length === trimmed.length ? '' : '…') : '';
    get().pushToast('IronRDP не подключился' + detail + ' — подключаемся через системный RDP');
    appLog('warn', 'rdp', 'Автопереход на системный RDP, сессия ' + sessionId.slice(0, 8) + detail);
    await get().useLegacyRdpEngine(sessionId);
  },

  closeTab: async (sessionId, force) => {
    const { tabs, settings } = get();
    const tab = tabs.find((t) => t.sessionId === sessionId);
    if (!tab) return;
    const connected = tab.state.phase === 'connected' || tab.state.phase === 'connecting';
    if (connected && !force && settings.confirmOnDelete) {
      get().openDialog({
        type: 'confirm',
        title: 'Закрыть вкладку',
        message: `Закрыть подключение «${tab.title}»?`,
        confirmLabel: 'Закрыть',
        danger: true,
        onConfirm: () => get().closeTab(sessionId, true)
      });
      return;
    }
    await window.api.sessionClose(sessionId);
    set((s) => {
      const tabsAfter = s.tabs.filter((t) => t.sessionId !== sessionId);
      return {
        tabs: tabsAfter,
        activeTabId: s.activeTabId === sessionId ? (tabsAfter[0]?.sessionId ?? null) : s.activeTabId
      };
    });
    get().persistTabs();
  },

  switchTab: (sessionId) => {
    set({ activeTabId: sessionId });
  },

  submitPassword: async (sessionId, password, saveScope) => {
    await window.api.sessionAuth({ sessionId, password, saveScope });
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.sessionId === sessionId ? { ...t, state: { phase: 'connecting' } } : t
      )
    }));
  },

  submitHostKeyDecision: async (sessionId, accept) => {
    await window.api.sessionAuth({ sessionId, hostKeyDecision: accept ? 'accept' : 'reject' });
    if (accept) {
      // Отказ переводит сессию в error — это состояние придёт по IPC от SshSession.
      // Принятие продолжает тот же handshake, поэтому обновляем фазу оптимистично сами.
      set((s) => ({
        tabs: s.tabs.map((t) => (t.sessionId === sessionId ? { ...t, state: { phase: 'connecting' } } : t))
      }));
    }
  },

  applySessionState: (sessionId, state) => {
    const prev = get().tabs.find((t) => t.sessionId === sessionId)?.state.phase;
    set((s) => ({
      tabs: s.tabs.map((t) => {
        if (t.sessionId !== sessionId) return t;
        return {
          ...t,
          state,
          startedAt: state.phase === 'connected' ? (t.startedAt ?? Date.now()) : t.startedAt
        };
      })
    }));
    // Журнал: каждый переход состояния сессии (подключение/ошибка/разрыв).
    if (prev !== state.phase) {
      const tab = get().tabs.find((t) => t.sessionId === sessionId);
      const detail =
        state.phase === 'error' && 'message' in state
          ? (state as { message?: string }).message
          : state.phase === 'closed' && 'reason' in state
            ? (state as { reason?: string }).reason
            : undefined;
      appLog(
        state.phase === 'error' ? 'error' : state.phase === 'closed' ? 'warn' : 'info',
        (tab?.protocol as 'rdp' | 'vnc' | 'ssh' | 'app') ?? 'app',
        `Сессия ${sessionId.slice(0, 8)} (${tab?.title ?? 'без имени'}): ${state.phase}${detail ? ` — ${detail}` : ''}`
      );
    }
    // R02: ошибка сессии — при включённой галочке уходим на системный RDP сами,
    // не дожидаясь кнопки в оверлее (политику проверяет сам автопереход).
    if (state.phase === 'error') {
      void get().autoFallbackToLegacyRdp(
        sessionId,
        (state as { message?: string }).message
      );
    }
    if (state.phase === 'auth-required') {
      const tab = get().tabs.find((t) => t.sessionId === sessionId);
      if (tab) {
        const hostKey = parseHostKeyDetail(state.detail);
        const title = !hostKey
          ? `Пароль: ${tab.title}`
          : hostKey.kind === 'changed'
            ? `Внимание: ключ сервера изменился — ${tab.title}`
            : `Новый сервер: ${tab.title}`;
        // Сохранённый пароль набора не подошёл: диалог предложит его заменить —
        // для всех хостов набора или только для этого.
        const saved = state.savedCredential;
        get().openDialog({
          type: 'password',
          sessionId,
          title,
          detail: state.detail ?? 'Введите пароль',
          savedCredential: saved
            ? { name: saved.name, hostCount: credentialHostIds(get().tree, saved.id).length }
            : undefined
        });
      }
    }
  },

  saveAdHocAsProfile: async (sessionId) => {
    const tab = get().tabs.find((t) => t.sessionId === sessionId);
    if (!tab?.adHocHost) return;
    const host = tab.adHocHost;
    const node = findNode(get().tree, host.id);
    if (node) {
      get().pushToast('Такой профиль уже существует');
      return;
    }
    const saved = createHost({ ...host, id: nanoid(10) });
    const next = insertNode(get().tree, saved, null);
    await window.api.saveProfiles(next);
    set({ tree: next, tabs: get().tabs.map((t) => (t.sessionId === sessionId ? { ...t, hostId: saved.id, adHocHost: null } : t)) });
    get().persistTabs();
    get().pushToast(`Профиль «${saved.name}» сохранён`);
  },

  persistTabs: () => {
    const { tabs } = get();
    void get().patchSettings({
      openTabs: tabs.map((t) => ({
        sessionId: t.sessionId,
        hostId: t.hostId,
        title: t.title,
        protocol: t.protocol as 'ssh' | 'telnet' | 'rdp' | 'vnc',
        kind: t.kind,
        adHocHost: t.adHocHost
      }))
    });
  },

  saveSnippet: async (snippet) => {
    const { settings } = get();
    const exists = settings.snippets.some((s) => s.id === snippet.id);
    const snippets = exists
      ? settings.snippets.map((s) => (s.id === snippet.id ? snippet : s))
      : [...settings.snippets, snippet];
    await get().patchSettings({ snippets });
  },

  deleteSnippet: async (id) => {
    const { settings } = get();
    await get().patchSettings({ snippets: settings.snippets.filter((s) => s.id !== id) });
  },

  // ---- History ----
  loadHistory: async () => {
    const res = await window.api.getHistory();
    set({ history: res.entries });
  },
  addHistory: async (entry) => {
    await window.api.addHistory({ entry });
    await get().loadHistory();
  },
  clearHistory: async () => {
    await window.api.clearHistory();
    set({ history: [] });
  },

  // ---- Runbooks ----
  loadRunbooks: async () => {
    const res = await window.api.getRunbooks();
    set({ runbooks: res.runbooks });
  },
  saveRunbook: async (runbook) => {
    await window.api.saveRunbook(runbook);
    await get().loadRunbooks();
  },
  deleteRunbook: async (id) => {
    await window.api.deleteRunbook(id);
    await get().loadRunbooks();
  },
  runRunbook: async (runbookId, hostId, password) => {
    const res = await window.api.runRunbook({ runbookId, hostId, password });
    if (!res.ok) get().pushToast(res.error ?? 'Ошибка запуска runbook');
  },
  stopRunbook: async (runbookId, hostId) => {
    await window.api.stopRunbook({ runbookId, hostId });
  },

  // ---- Monitor ----
  monitorCheckAll: async () => {
    await window.api.monitorCheckAll();
  }
}));

export function makeHost(partial: Partial<Host> & { name: string; host: string }): Host {
  return createHost({ ...partial, id: partial.id ?? nanoid(10), protocol: partial.protocol ?? 'ssh' });
}

export function makeGroup(name: string): Group {
  return createGroup({ name, id: nanoid(10) });
}
