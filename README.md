# iOS RPA / E2E Test Stand

Локальный десктопный стенд для управления UI-тестами на физическом iPhone:

```text
Electron + React -> Node.js automation engine -> Appium -> WDA -> XCUITest
```

Существующий WDA на iPhone не переустанавливается. Приложение подключается к нему через локальный relay `http://127.0.0.1:8100`.

## Реализовано

- мониторинг iPhone, WDA и Appium с кнопкой «Проверить связь» и понятными подсказками;
- безопасный IPC через preload/contextBridge;
- локальный запуск Appium;
- Connection smoke без жестов;
- автоматическая проверка активного приложения и запуск `com.burbn.instagram` из SpringBoard
  или стороннего приложения;
- единый Master Pipeline: связь → активация Instagram → один проход по тестовой
  матрице аккаунтов → опциональная проверка одного медиафайла;
- Instagram Reels E2E с явным переходом через `reels-tab`, воспроизводимыми жестами
  и random seed;
- очистка Reels Share Sheet/Comment Overlay через реальный селектор кнопки
  «Закрыть» с ожиданием исчезновения модального дерева;
- полноэкранный Reels-жест `85% → 15%` за `250–400 ms`, проверка fingerprint
  текущего ролика и один retry с амплитудой `77%`;
- Visual QA-артефакты `before_swipe_*`, `after_swipe_*` и
  `action_interaction_*` в `test-results/screenshots/`;
- allowlist UI-селекторов с лимитом не более одного клика за прогон;
- Instagram Account Switcher с проверкой имени активного профиля;
- Instagram Media Publish через подписанный `MediaSeeder.app`;
- локальная история запусков, логи и failure artifacts;
- остановка сценария через AbortController.

## Подготовка

```powershell
npm install
npm run appium:install-xcuitest
```

WDA и USB relay должны отвечать на порту 8100. Для установленного на этом устройстве `tidevice 0.12.11` используйте два процесса:

```powershell
tidevice -u 28524b0cfd99874281c1f9cc998870c9f4137c2c xctest -B com.himaksim.WebDriverAgentRunner.xctrunner
```

```powershell
tidevice -u 28524b0cfd99874281c1f9cc998870c9f4137c2c relay 8100 8100
```

Проверка WDA:

```powershell
Invoke-RestMethod http://127.0.0.1:8100/status
```

## Запуск

```powershell
npm run dev
```

Ежедневный порядок работы, логика свайпов, переключения профилей и передачи видео описаны в [`docs/DAILY_WORKFLOW_RU.md`](docs/DAILY_WORKFLOW_RU.md).

Каталог локальной видеоочереди:

```text
C:\Users\hi Maxim\Desktop\traficAutomationSoftware\video-queue
```

Установленная NSIS-версия использует:

```text
C:\Users\hi Maxim\Videos\Instagram Flow\video-queue
```

Windows-инсталлятор:

```powershell
npm run dist
```

Результат создаётся в `release/`; установщик добавляет ярлык «Instagram Flow» на Рабочий стол.

Перед первым тестом нажмите «Проверить связь». Кнопка отдельно проверяет iPhone/WDA
на порту 8100 и Appium на порту 4723; при недоступном WDA интерфейс предлагает
проверить USB и экран Automation Running, не выводя пользователю низкоуровневый
`fetch failed`.

Главная кнопка «ЗАПУСК» выполняет `Master Pipeline`. Для безопасности QA-прогон
обходит список аккаунтов ровно один раз, контекстные ключевые слова используются
только для паузы и записи совпадения в лог, а медиаэтап выполняется один раз после
матрицы аккаунтов. Финальный Share остаётся разовым явным подтверждением и после
запуска автоматически возвращается в выключенное состояние.

Instagram-пресет использует Bundle ID `com.burbn.instagram`. Случайные клики выполняются только по явно добавленным allowlist-селекторам, а значение `Максимум allowlist-кликов` ограничено диапазоном 0–1.

`Media Publish E2E` по умолчанию является dry-run: импортирует видео, доходит до видимой кнопки Share и останавливается. Реальный финальный тап выполняется только при включённом подтверждении в UI.

Исходник helper-приложения для импорта видео в Photo Library находится в `ios/MediaSeeder/`. Его необходимо один раз собрать и подписать на macOS/Xcode.

## Instagram-селекторы

Сняты с подключённого iPhone, iOS 15.8.5, русская локализация:

```text
~mainfeed-tab
~profile-tab
~user-switch-title-button
~reels-tab
-ios predicate string:type == "XCUIElementTypeCell" AND name == "sundial-viewer-video-cell" AND visible == 1
-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "like-button" AND visible == 1`]
-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "repost-button" AND visible == 1`]
-ios class chain:**/XCUIElementTypeCell[`name == "sundial-viewer-video-cell"`]/**/XCUIElementTypeButton[`name == "send-button" AND visible == 1`]
-ios predicate string:type == "XCUIElementTypeButton" AND label == "Закрыть" AND visible == 1
-ios predicate string:type == "XCUIElementTypeCell" AND name == "supershare-v3-cell" AND visible == 1
~create
-ios class chain:**/XCUIElementTypeCell[`name BEGINSWITH "gallery-video-cell-" AND visible == 1`][1]
~next-button
~share-button
```

После обновления Instagram accessibility tree можно повторно снять командой:

```powershell
npm run inspect:instagram
```

## Проверки проекта

```powershell
npm run typecheck
npm test
npm run build
npm run smoke:production
npm run smoke:reels-swipe
npm run smoke:longevity-readonly
npm run dist
```

## Legacy Python prototype

Старый Python-прототип оставлен в корне (`main.py`, `core/`, `db/`, `utils/`) для истории. Новый стенд не зависит от его глобального Python-окружения.
