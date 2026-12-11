# 任务: Автоматизированное тестирование всех сценариев RDP-встраивания

## 任务信息
- **任务ID**: smith-root
- **所属史密斯**: smith-root
- **父任务ID**: none
- **创建时间**: 2026-08-24T18:00:00+03:00
- **层级**: 0

## 任务描述

Разработать полный набор автоматизированных тестов для функционала RDP-встраивания в приложении Remote Hub. Тесты должны покрывать все критические сценарии:

1. **Win32 Engine** — нативные FFI-вызовы (koffi → user32.dll)
2. **RdpManager** — жизненный цикл сессий (launch → embed → activate → stop)
3. **Сертификаты** — auto-accept и manual modes
4. **Сторож (watchdog)** — перевстраивание при пересоздании окна
5. **UI-компоненты** — отображение RDP-вкладки в renderer
6. **Smoke-тесты** — интеграция с реальным mstsc.exe

## 输入上下文

Проект: Remote Hub — Electron-приложение для удалённых подключений (SSH, RDP, VNC, SFTP).
Текущее покрытие: `tests/rdp-embed.test.ts` (13 тестов, фейковый движок), `tests/rdp.test.ts` (7 тестов, генератор .rdp).
Smoke-тесты в `src/main/index.ts` (RH_SMOKE_RDP_EMBED).

Ключевые файлы:
- `src/main/rdp/manager.ts` — RdpManager
- `src/main/rdp/embed.ts` — RdpEmbedEngine interface
- `src/main/rdp/win32-engine.ts` — Win32 FFI implementation
- `src/main/rdp/generator.ts` — .rdp file generation
- `src/main/rdp/launcher.ts` — mstsc spawn
- `src/renderer/src/App.tsx` — RDP pane rendering

## 期望输出

Набор тестов, покрывающий все 6 категорий. Каждая категория — отдельный подпроект с явными входами/выходами.

## 完成标准
- [ ] Все тесты проходят (`npm test`)
- [ ] Каждая категория покрывает happy path + error paths
- [ ] Smoke-тесты работают на Windows с реальным RDP
- [ ] Typecheck проходит без ошибок

## 状态
- [x] 处理中
