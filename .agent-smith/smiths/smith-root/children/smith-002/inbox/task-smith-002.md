# 任务: RdpManager Lifecycle Tests

## 任务信息
- **任务ID**: smith-002
- **所属史密斯**: smith-002
- **父任务ID**: smith-root
- **创建时间**: 2026-08-24T18:00:00+03:00
- **层级**: 1

## 任务描述

Расширить `tests/rdp-embed.test.ts` — тесты жизненного цикла RdpManager, покрывающие сценарии, которых ещё нет.

### Новые тестовые сценарии

1. **Параллельные сессии**:
   - Две RDP-сессии в одном менеджере
   - activate переключает между ними
   - Закрытие одной не влияет на другую

2. **setRect applied correctly**:
   - rect применяется после embed
   - rect обновляется при переключении вкладок
   - rect не применяется до embed (hidden window)

3. **Overlay с paralyzed window**:
   - overlay=true скрывает все окна
   - overlay=false возвращает активное
   - overlay во время certificate pending

4. **launch failure propagation**:
   - spawn возвращает ошибку → rdp:exited с error
   - spawn возвращает null child → rdp:exited

5. **Timer cleanup**:
   - stop очищает killTimer
   - closeAll очищает watchdog timers
   - child exit очищает killTimer

6. **isEmbedded state transitions**:
   - false → true после embed
   - true → false при窗 recreation
   - false при close

## 输入上下文

Ключевые файлы:
- `src/main/rdp/manager.ts` — целевой код
- `tests/rdp-embed.test.ts` — существующие тесты (расширить)
- `src/main/rdp/embed.ts` — FakeEngine из тестов

## 期望输出

Расширенный файл `tests/rdp-embed.test.ts` с новыми тестами.

## 完成标准
- [ ] Все новые тесты проходят
- [ ] Существующие тесты не сломаны
- [ ] Typecheck проходит

## 状态
- [ ] 待处理
