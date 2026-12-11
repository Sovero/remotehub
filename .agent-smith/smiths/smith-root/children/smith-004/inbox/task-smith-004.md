# 任务: Renderer RDP UI Tests

## 任务信息
- **任务ID**: smith-004
- **所属史密斯**: smith-004
- **父任务ID**: smith-root
- **创建时间**: 2026-08-24T18:00:00+03:00
- **层级**: 1

## 任务描述

Разработать тесты для renderer-компонентов, отображающих RDP-сессии.

### Тестовые сценарии

1. **RDP Pane Rendering**:
   - rdp-pane--embedded класс присутствует при встроенной сессии
   - rdp-pane--immersive класс при fullscreen mode
   - RDP-вкладка отображает заголовок сессии
   - Состояние подключения отображается корректно

2. **Certificate Banner**:
   - Баннер отображается при certificatePending=true
   - Кнопки "Подтвердить" и "Отклонить" работают
   - Баннер скрывается после подтверждения
   - Баннер скрывается после отклонения

3. **Session State Display**:
   - connecting → спиннер
   - connected → RDP-панель
   - error → оверлей с сообщением
   - closed → вкладка закрывается

4. **Tab Management**:
   - Новая вкладка создаётся при launch
   - Вкладка активируется при клике
   - Вкладка закрывается при stop
   - Иконка protocols отображается

5. **Status Bar Integration**:
   - RDP-адрес отображается в statusbar-live-hint
   - RDP-иконка отображается рядом с адресом
   - Подсказка скрывается при закрытии сессии

## 输入上下文

Ключевые файлы:
- `src/renderer/src/App.tsx` — основной компонент с RDP-вкладками
- `src/renderer/src/store.ts` — Zustand store с табами
- `src/shared/ipc-contract.ts` — UpdateStatus, SessionState типы

## 期望输出

Файл `tests/rdp-ui.test.ts` с тестами renderer-компонентов.

## 完成标准
- [ ] Все тесты проходят
- [ ] Компоненты рендерятся корректно
- [ ] State transitions проверены
- [ ] Typecheck проходит

## 状态
- [ ] 待处理
