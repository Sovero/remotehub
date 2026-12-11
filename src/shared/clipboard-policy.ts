/**
 * Политика буфера обмена для текста, приходящего из удалённых сессий:
 * SSH (OSC 52), RDP (канал cliprdr) и VNC (extended clipboard).
 *
 * Раньше такой текст молча попадал в буфер Windows — любой сервер мог подменить
 * его, в том числе мегабайтами мусора. Настройка общая для всех протоколов:
 * разрешить, спрашивать или запретить, плюс предел размера.
 */

/** 'allow' — копировать сразу, 'ask' — спросить, 'deny' — игнорировать. */
export type ClipboardPolicy = 'allow' | 'ask' | 'deny';

/** Предел размера текста из сессии по умолчанию: 100 КиБ. */
export const DEFAULT_CLIPBOARD_MAX_BYTES = 100_000;

/** Что делать с текстом из удалённой сессии. */
export type ClipboardDecision = 'copy' | 'ask' | 'ignore' | 'too-large';

/** Размер текста в байтах UTF-8 — по нему считается предел. */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Что делать с текстом из удалённой сессии.
 *
 * maxBytes <= 0 — без ограничения. Превышение предела блокирует запись даже в
 * режиме 'ask': защита от заливки буфера работает до вопроса, а не после.
 */
export function clipboardDecision(policy: ClipboardPolicy, maxBytes: number, text: string): ClipboardDecision {
  if (!text || policy === 'deny') return 'ignore';
  if (maxBytes > 0 && utf8Length(text) > maxBytes) return 'too-large';
  return policy === 'allow' ? 'copy' : 'ask';
}

/** Сколько строк и символов в строке показываем в подтверждении. */
const PREVIEW_LINES = 4;
const PREVIEW_LINE_CHARS = 120;

/**
 * Первые строки текста для подтверждения. Каждая строка режется отдельно: одна
 * длинная строка (лог, JSON) иначе раздула бы диалог и DOM.
 */
export function clipboardPreview(text: string): string {
  const all = text.split('\n');
  const head = all.slice(0, PREVIEW_LINES).map(clipPreviewLine).join('\n');
  return all.length > PREVIEW_LINES ? `${head}\n…` : head;
}

/** Строка предпросмотра: длинную режем, многоточие показывает обрыв. */
function clipPreviewLine(line: string): string {
  return line.length > PREVIEW_LINE_CHARS ? `${line.slice(0, PREVIEW_LINE_CHARS)}…` : line;
}

/** Данные подтверждения записи в буфер обмена. */
export interface ClipboardAskRequest {
  /** Полный текст: им и запишется буфер, если пользователь согласится. */
  text: string;
  /** Размер в байтах UTF-8 — показывается в диалоге. */
  bytes: number;
  /** Обрезанные первые строки для предпросмотра. */
  preview: string;
  /** Откуда пришёл текст: «SSH · web-01», «RDP · 10.0.0.5», «VNC · сервер». */
  source: string;
}

/**
 * Сколько подтверждений держим одновременно. Каждое хранит полный текст (до предела
 * размера), поэтому потолок — это ещё и ограничение памяти: 20 × 100 КБ ≈ 2 МБ
 * худшего случая.
 */
export const CLIPBOARD_QUEUE_LIMIT = 20;

/** Не больше стольких подтверждений с одного источника за окно. */
export const CLIPBOARD_RATE_MAX = 10;

/** Окно лимита частоты: сервер, копирующий в цикле, не должен заваливать диалогами. */
export const CLIPBOARD_RATE_WINDOW_MS = 10_000;

/** Состояние очереди подтверждений: сами запросы и часы лимита частоты. */
export interface ClipboardQueueState {
  queue: ClipboardAskRequest[];
  /** Моменты принятых запросов по источникам — только для лимита частоты. */
  recent: Record<string, number[]>;
}

/** Что стало с очередью после события и сколько запросов пришлось отбросить. */
export interface ClipboardQueueUpdate {
  state: ClipboardQueueState;
  /** Отброшено этим событием: переполнен потолок или превышен лимит частоты. */
  dropped: number;
}

/**
 * Поставить запрос в очередь подтверждений.
 *
 * Новый запрос встаёт в конец; повтор того же текста из того же источника подряд
 * не дублируется и не расходует лимит частоты. Сверх потолка отбрасывается самый
 * старый запрос — и это возвращается числом `dropped`, чтобы вызывающий сказал об
 * этом вслух: молча потерять чужой текст нельзя.
 *
 * Последствия флуда: сервер может копировать в цикле, поэтому очередь ограничена и
 * по длине, и по частоте на источник.
 */
export function offerClipboardRequest(
  state: ClipboardQueueState,
  request: ClipboardAskRequest,
  now: number,
  options: { limit?: number; rateMax?: number; windowMs?: number } = {}
): ClipboardQueueUpdate {
  const limit = options.limit ?? CLIPBOARD_QUEUE_LIMIT;
  const rateMax = options.rateMax ?? CLIPBOARD_RATE_MAX;
  const windowMs = options.windowMs ?? CLIPBOARD_RATE_WINDOW_MS;

  const last = state.queue[state.queue.length - 1];
  if (last && last.text === request.text && last.source === request.source) return { state, dropped: 0 };

  const recent = (state.recent[request.source] ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= rateMax) {
    // Источник сыплет копированиями: диалогов не показываем, событие отброшено.
    return { state: { ...state, recent: { ...state.recent, [request.source]: recent } }, dropped: 1 };
  }

  let queue = [...state.queue, request];
  let dropped = 0;
  if (queue.length > limit) {
    dropped = queue.length - limit;
    queue = queue.slice(dropped);
  }

  return {
    state: { queue, recent: { ...state.recent, [request.source]: [...recent, now] } },
    dropped
  };
}

/** Что сделать по решению политики. */
export interface ClipboardEffects {
  /** Записать текст в буфер обмена. */
  copy(text: string): void;
  /** Показать подтверждение — в буфер пока ничего не пишется. */
  ask(request: ClipboardAskRequest): void;
  /** Текст больше предела: не пишем и сообщаем предел. */
  tooLarge(maxBytes: number): void;
}

/**
 * Применить политику буфера: единственное место, где решение превращается в
 * действие. Вынесено из компонентов, чтобы путь «спрашивать» проверялся тестом
 * без React: `ask` обязан заполнить данные диалога и не трогать буфер.
 * @returns принятое решение — для журнала и тестов.
 */
export function dispatchRemoteCopy(
  policy: ClipboardPolicy,
  maxBytes: number,
  text: string,
  source: string,
  effects: ClipboardEffects
): ClipboardDecision {
  const decision = clipboardDecision(policy, maxBytes, text);
  if (decision === 'copy') effects.copy(text);
  else if (decision === 'ask')
    effects.ask({ text, bytes: utf8Length(text), preview: clipboardPreview(text), source });
  else if (decision === 'too-large') effects.tooLarge(maxBytes);
  // 'ignore' — запись запрещена настройками, ничего не показываем и не пишем
  return decision;
}

/** Размер для подписей: «512 Б», «1.5 КБ», «2.0 МБ». */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}
