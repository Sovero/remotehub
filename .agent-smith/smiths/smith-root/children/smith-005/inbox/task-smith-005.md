# 任务: Smoke Test Scenarios

## 任务信息
- **任务ID**: smith-005
- **所属史密斯**: smith-005
- **父任务ID**: smith-root
- **创建时间**: 2026-08-24T18:00:00+03:00
- **层级**: 1

## 任务描述

Разработать интеграционные smoke-тесты для RDP-встраивания, работающие с реальным mstsc.exe на Windows.

### Тестовые сценарии

1. **Basic Embed Flow**:
   - Запуск mstsc на localhost:3389
   - Окно находится и встраивается в Electron
   - rdp.isEmbedded() возвращает true
   - Завершение с кодом 0

2. **Certificate Auto-Accept**:
   - RDP-сессия с RH_RDP_AUTO_ACCEPT=1
   - Предупреждение сертификата автоматически подтверждается
   - Нет видимых warning dialog через 8 секунд

3. **Certificate Manual Mode**:
   - RDP-сессия с RH_RDP_AUTO_ACCEPT=0
   - Предупреждение сертификата остаётся видимым
   - Пользователь может принять/отклонить

4. **Window Recreation**:
   - mstsc пересоздаёт HWND при переходе "подключение → сессия"
   - Watchdog перевстраивает окно автоматически
   - Сессия остаётся встроенной

5. **Tab Switching**:
   - Две RDP-сессии
   - Переключение вкладок показывает/скрывает окна
   - Активная вкладка видна, остальные скрыты

6. **Resize**:
   - Изменение размера вкладки
   - setRect применяется к встроенному окну
   - Разрешение сессии адаптируется

### Запуск smoke-тестов

```bash
# Базовый embed
RH_SMOKE=1 RH_SMOKE_RDP_EMBED=1 npm run dev

# С реальным RDP-сервером
RH_SMOKE=1 RH_SMOKE_RDP_EMBED=1 RH_RDP_PORT=3389 npm run dev

# Без авто-подтверждения
RH_SMOKE=1 RH_SMOKE_RDP_EMBED=1 RH_RDP_AUTO_ACCEPT=0 npm run dev
```

## 输入上下文

Ключевые файлы:
- `src/main/index.ts` — smoke test логика (RH_SMOKE_RDP_EMBED)
- `src/main/rdp/manager.ts` — RdpManager
- `src/main/rdp/win32-engine.ts` — Win32 FFI

## 期望输出

Файл `tests/smoke-rdp.test.ts` с интеграционными тестами.

## 完成标准
- [ ] Smoke-тесты работают на Windows
- [ ] Все сценарии покрыты
- [ ] Тесты изолированы (cleanup после каждого)
- [ ] Typecheck проходит

## 状态
- [ ] 待处理
