/**
 * Копирование и вставка терминала, не зависящие от того, дожило ли выделение
 * до нужного события.
 *
 * В режиме мыши на сервере (tmux, vim, mc, htop) xterm отправляет правый клик
 * в pty, а любая отправка данных сбрасывает выделение — к contextmenu его уже
 * нет, и правый клик вместо копирования вставлял буфер. Поэтому выделение
 * снимается заранее, на mousedown, а копирование по отпусканию левой кнопки
 * ни от каких последующих событий не зависит.
 */

/** Терминал в объёме, нужном для копирования. */
export interface TermSelection {
  getSelection(): string;
  clearSelection(): void;
}

/** Буфер обмена и ввод терминала. */
export interface TermClipboardIo {
  /** Записать текст в буфер обмена. */
  copy(text: string): void;
  /** Прочитать буфер обмена. */
  read(): Promise<string>;
  /** Отдать текст в терминал. */
  paste(text: string): void;
}

export interface TermCopyPaste {
  /** Нажатие кнопки мыши внутри терминала. */
  mouseDown(button: number): void;
  /** Отпускание кнопки мыши — может прийти из-за пределов терминала. */
  mouseUp(): void;
  /** Контекстное меню: есть выделение — копируем, нет — вставляем буфер. */
  contextMenu(): void;
}

export function createTermCopyPaste(term: TermSelection, io: TermClipboardIo): TermCopyPaste {
  /** Выделение на момент правого клика: xterm сбросит его раньше contextmenu. */
  let rightClickSelection = '';
  /** Левая кнопка нажата внутри терминала — значит, идёт выделение мышью. */
  let selecting = false;

  return {
    mouseDown(button) {
      selecting = button === 0;
      if (button === 2) rightClickSelection = term.getSelection();
    },

    mouseUp() {
      if (!selecting) return;
      selecting = false;
      const text = term.getSelection();
      if (text) io.copy(text);
    },

    contextMenu() {
      const text = rightClickSelection;
      rightClickSelection = '';
      if (text) {
        io.copy(text);
        term.clearSelection();
        return;
      }
      void io.read().then(io.paste);
    }
  };
}
