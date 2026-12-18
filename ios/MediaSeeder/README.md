# MediaSeeder

Вспомогательное подписанное iOS-приложение для real-device media E2E:

1. Automation Engine создаёт одноразовый локальный transfer lease и запускает MediaSeeder с адресом и случайным bearer-токеном.
2. MediaSeeder получает точный запрос и видео по локальной сети, сверяет SHA-256 и только затем импортирует файл в Photo Library.
3. MediaSeeder возвращает request ID, имя файла, SHA-256 и Photos `localIdentifier` тем же одноразовым каналом.
4. Engine сверяет результат с исходником и повторно инвентаризирует библиотеку до выбора asset в Instagram.

Transfer lease обслуживает только один запрос/ролик/результат, принимает подключения с частной IPv4-сети устройства и закрывается по окончании операции. Appium `pushFile` не используется для больших видео.

## Сборка на macOS

Установите XcodeGen и создайте проект:

```bash
brew install xcodegen
cd ios/MediaSeeder
xcodegen generate
open MediaSeeder.xcodeproj
```

В Xcode выберите свой Team для target `MediaSeeder`, подключите iPhone и выполните Run. При первом импорте подтвердите разрешение на добавление в Photo Library.

Если bundle ID был изменён, укажите тот же ID в поле `Bundle ID MediaSeeder` десктопного пульта.

