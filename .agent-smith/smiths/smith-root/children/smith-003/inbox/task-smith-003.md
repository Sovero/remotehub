# 任务: Certificate Handling Tests

## 任务信息
- **任务ID**: smith-003
- **所属史密斯**: smith-003
- **父任务ID**: smith-root
- **创建时间**: 2026-08-24T18:00:00+03:00
- **层级**: 1

## 任务描述

Разработать тесты для сценариев обработки сертификатов RDP в `RdpManager`.

### Тестовые сценарии

1. **Auto-accept mode (autoAcceptCert=true)**:
   - При появлении warning dialog — автоматическое нажатие "Connect"
   - Warning скрывается через hide() перед confirm
   - certificatePending не устанавливается в true
   - RDP-сессия продолжает работу после подтверждения

2. **Manual mode (autoAcceptCert=false)**:
   - Warning dialog скрывается из native окна
   - certificatePending=true отправляется в renderer
   - Повторные тики не отправляют pending повторно
   - После accept — certificateAccepted=true, warning скрыт
   - После reject — сессия закрывается с ошибкой

3. **Warning dialog lifecycle**:
   - findSecurityWarning возвращает HWND диалога
   - isWarningDialog распознаёт #32770 класс
   - Текст "security warning" / "предупреждение системы безопасности"
   - Текст "certificate" / "сертификат"
   - Диалог с "Connect" и "Cancel" кнопками

4. **Certificate state transitions**:
   - certificatePending: false → true → false (accept)
   - certificatePending: false → true → false (reject)
   - certificateAccepted: false → true (после accept)
   - certificateAccepted: true → false (когда warning исчезает)

5. **Edge cases**:
   - Warning появляется после embedded (post-embed dialog)
   - Warning исчезает между тиками
   - Два warning dialog одновременно (мультимонитор?)
   - mstsc умирает во время certificate pending

## 输入上下文

Ключевые файлы:
- `src/main/rdp/manager.ts` — syncCertificateWarning(), acceptCertificate(), rejectCertificate()
- `src/main/rdp/win32-engine.ts` — findSecurityWarning(), confirmSecurityWarning(), isWarningDialog()
- `tests/rdp-embed.test.ts` — FakeEngine с warningByPid

## 期望输出

Файл `tests/certificate.test.ts` с полным покрытием сценариев сертификатов.

## 完成标准
- [ ] Все тесты проходят
- [ ] Auto и manual mode покрыты
- [ ] State transitions проверены
- [ ] Typecheck проходит

## 状态
- [ ] 待处理
