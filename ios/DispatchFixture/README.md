# DispatchFixture

Локальный iOS fixture-клиент для `genericUiDriver` из `runtime-config.json`. Приложение не использует сеть и не обращается к сторонним сервисам.

## Установка

На macOS с Xcode и XcodeGen:

```bash
brew install xcodegen
cd ios/DispatchFixture
xcodegen generate
open DispatchFixture.xcodeproj
```

Выберите свой Signing Team, подключите тестовый iPhone и выполните Run. Bundle ID должен совпадать с `genericUiDriver.bundleId`: `com.himaksim.DispatchFixture`.

Доступные accessibility identifiers:

- `fixture-input`
- `fixture-action-trigger-a`
- `fixture-action-state` (`value`: `idle` / `triggered`)
- `fixture-confirm-action-b`
- `fixture-confirm-state` (`value`: `idle` / `confirmed` / `rejected`)
- `fixture-reset`
