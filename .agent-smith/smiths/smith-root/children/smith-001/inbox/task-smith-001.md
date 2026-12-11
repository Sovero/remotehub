# 任务: Win32 Engine Unit Tests

## 任务信息
- **任务ID**: smith-001
- **所属史密斯**: smith-001
- **父任务ID**: smith-root
- **创建时间**: 2026-08-24T18:00:00+03:00
- **层级**: 1

## 任务描述

Разработать unit-тесты для `src/main/rdp/win32-engine.ts` — нативного FFI-движка, работающего с user32.dll через koffi.

Движок предоставляет интерфейс `RdpEmbedEngine` (определён в `src/main/rdp/embed.ts`):
- `findWindowByPid(pid, timeout)` — поиск HWND по PID через EnumWindows
- `isWindow(hwnd)` — проверка существования окна
- `findSecurityWarning(pid)` — поиск диалога предупреждения сертификата
- `confirmSecurityWarning(pid)` — нажатие "Подключить"
- `rejectSecurityWarning(pid)` — нажатие "Отмена"
- `embed(hwnd, parentHwnd)` — SetParent + стили + верификация
- `setRect(hwnd, rect)` — позиционирование
- `show/hide/setForeground` — видимость
- `hideAuxiliaryWindows(pid)` — скрытие BBar/прогресса
- `close(hwnd)` — WM_CLOSE

### Тестовые сценарии

1. **findWindowByPid**:
   - Нахидит TscShellContainerClass (приоритет)
   - Фильтрует auxiliary классы (TSC_POPUP_PARENT, RDPSoundDVCWnd)
   - Фильтрует warning dialog
   - Возвращает null при таймауте
   - Предпочитает visible окно перед first

2. **embed**:
   - Устанавливает WS_CHILD, снимает WS_POPUP
   - Вызывает SetParent и верифицирует через GetAncestor
   - Бросает ошибку при неверном родителе
   - Снимает WS_EX_APPWINDOW, ставит WS_EX_TOOLWINDOW

3. **Certificate warning**:
   - Распознаёт #32770 dialog с текстом "security warning"
   - confirm нажимает кнопку "Connect"
   - reject нажимает "Cancel"

4. **hideAuxiliaryWindows**:
   - Скрывает BBarWindowClass
   - Скрывает TSC_POPUP_PARENT_WNDCLASS
   - Не трогает основное окно сессии

## 输入上下文

Ключевые файлы:
- `src/main/rdp/win32-engine.ts` — целевой код
- `src/main/rdp/embed.ts` — интерфейс RdpEmbedEngine
- `tests/rdp-embed.test.ts` — существующие тесты (фейковый движок)

Тестовый фреймворк: vitest. Конфиг: `vitest.config.ts`.

## 期望输出

Файл `tests/win32-engine.test.ts` с полным покрытием.

## 完成标准
- [ ] Все тесты проходят
- [ ] Покрыты happy path + error paths
- [ ] Typecheck проходит

## 状态
- [ ] 待处理
