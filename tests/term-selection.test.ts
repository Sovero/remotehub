import { describe, expect, it, vi } from 'vitest';
import { createTermCopyPaste, type TermClipboardIo } from '../src/renderer/src/lib/term-selection';

/**
 * Терминал-заглушка: getSelection() отдаёт то, что сейчас выделено, а
 * clearSelection() — сбрасывает, как это делает xterm.
 */
function fakeTerm(initial = '') {
  let selection = initial;
  return {
    getSelection: () => selection,
    clearSelection: () => {
      selection = '';
    },
    setSelection: (text: string) => {
      selection = text;
    }
  };
}

function io(clipboard = '') {
  const copy = vi.fn();
  const paste = vi.fn();
  const read = vi.fn(async () => clipboard);
  const effects: TermClipboardIo = { copy, read, paste };
  return { effects, copy, paste, read };
}

describe('createTermCopyPaste: правый клик по выделению', () => {
  it('копирует выделение, даже если xterm сбросил его до contextmenu', () => {
    const term = fakeTerm('ls -la');
    const { effects, copy, paste } = io();
    const ctl = createTermCopyPaste(term, effects);

    ctl.mouseDown(2);
    // Режим мыши на сервере: правый клик ушёл в pty, xterm сбросил выделение.
    term.setSelection('');
    ctl.contextMenu();

    expect(copy).toHaveBeenCalledWith('ls -la');
    expect(paste).not.toHaveBeenCalled();
  });

  it('без выделения правый клик вставляет буфер', async () => {
    const term = fakeTerm('');
    const { effects, copy, paste } = io('whoami');
    const ctl = createTermCopyPaste(term, effects);

    ctl.mouseDown(2);
    ctl.contextMenu();
    await Promise.resolve();

    expect(copy).not.toHaveBeenCalled();
    expect(paste).toHaveBeenCalledWith('whoami');
  });

  it('снимок правого клика не залипает: следующий клик без выделения вставляет', async () => {
    const term = fakeTerm('secret');
    const { effects, copy, paste } = io('whoami');
    const ctl = createTermCopyPaste(term, effects);

    ctl.mouseDown(2);
    ctl.contextMenu();
    term.setSelection('');
    ctl.mouseDown(2);
    ctl.contextMenu();
    await Promise.resolve();

    expect(copy).toHaveBeenCalledTimes(1);
    expect(paste).toHaveBeenCalledWith('whoami');
  });

  it('после копирования выделение снимается', () => {
    const term = fakeTerm('ls -la');
    const { effects } = io();
    const ctl = createTermCopyPaste(term, effects);

    ctl.mouseDown(2);
    ctl.contextMenu();

    expect(term.getSelection()).toBe('');
  });
});

describe('createTermCopyPaste: копирование по выделению мышью', () => {
  it('отпускание левой кнопки копирует выделенный текст', () => {
    const term = fakeTerm('tail -f app.log');
    const { effects, copy } = io();
    const ctl = createTermCopyPaste(term, effects);

    ctl.mouseDown(0);
    ctl.mouseUp();

    expect(copy).toHaveBeenCalledWith('tail -f app.log');
  });

  it('выделение остаётся на экране: его можно скопировать ещё и правым кликом', () => {
    const term = fakeTerm('tail -f app.log');
    const { effects, copy } = io();
    const ctl = createTermCopyPaste(term, effects);

    ctl.mouseDown(0);
    ctl.mouseUp();
    ctl.mouseDown(2);
    ctl.contextMenu();

    expect(copy).toHaveBeenCalledTimes(2);
    expect(term.getSelection()).toBe('');
  });

  it('клик без выделения ничего не копирует', () => {
    const term = fakeTerm('');
    const { effects, copy } = io();
    const ctl = createTermCopyPaste(term, effects);

    ctl.mouseDown(0);
    ctl.mouseUp();

    expect(copy).not.toHaveBeenCalled();
  });

  it('отпускание правой кнопки буфер не трогает', () => {
    const term = fakeTerm('ls -la');
    const { effects, copy } = io();
    const ctl = createTermCopyPaste(term, effects);

    ctl.mouseDown(2);
    ctl.mouseUp();

    expect(copy).not.toHaveBeenCalled();
  });
});
