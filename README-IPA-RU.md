# NEXT CHAT — подготовка IPA для iPhone/iPad (Windows + Codemagic)

Этот архив основан на последней версии NEXT CHAT с исправлением порядка сообщений, контекстным меню сообщений, отправкой файлов и поддержкой конфигурации TURN. Дополнительно добавлены Capacitor и заготовка cloud-сборки iOS. Сам IPA здесь ещё не собран: для iOS-сборки нужен удалённый macOS/Xcode, а для Ad Hoc-подписи — Apple Developer Program и UDID устройств друзей.

## 1. Указать адрес Render

Откройте `public/native-config.js` и замените:

```js
window.NEXT_SERVER = 'https://REPLACE-WITH-YOUR-RENDER-URL';
```

на точный публичный адрес сервиса NEXT CHAT в Render, например `https://имя-сервиса.onrender.com` (без `/` в конце). Нужен URL сайта, не адрес панели управления Render.

## 2. Установить Node.js 22 на Windows

Установите Node.js 22 LTS, откройте PowerShell в папке `chat-main` и выполните:

```powershell
node --version
npm install
npm start
```

`npm install` должен создать `package-lock.json`. Если локальный сервер запустился, остановите его Ctrl+C. Добавьте `package-lock.json` в GitHub вместе с остальными файлами.

## 3. Обновить GitHub и Render

Загрузите файлы проекта в тот же GitHub-репозиторий, откуда Render разворачивает NEXT CHAT. Включите новые файлы `capacitor.config.ts`, `codemagic.yaml`, `public/native-config.js`, `.gitignore`, `README-IPA-RU.md`, изменения `public/index.html`, `server/index.js`, `package.json` и `render.yaml`. Не загружайте `node_modules`, `data` и папку `ios`.

Изменение `server/index.js` добавляет CORS для локальной оболочки Capacitor. Оно нужно, чтобы установленное приложение могло обращаться к REST API Render; WebSocket для звонков также подключается к указанному адресу. `render.yaml` и `package.json` переключены на Node.js 22. Если у Render настройки сервиса заданы вручную, убедитесь, что там тоже выбрана Node 22. После загрузки дождитесь успешного Deploy и проверьте, что сайт открывается.

## 4. Подготовить Apple Developer Ad Hoc

Для официальной раздачи `.ipa` конкретным друзьям нужен активный Apple Developer Program. Ad Hoc-профиль допускает запуск только на зарегистрированных устройствах. Каждый друг должен передать UDID своего iPhone/iPad. На Windows его можно посмотреть в приложении Apple Devices: подключить устройство кабелем, нажать «Доверять», открыть устройство и щёлкать по строке с информацией, пока не появится UDID.

В Apple Developer Account:

1. Создайте App ID с Bundle ID `com.nextchat.app`.
2. В разделе Devices зарегистрируйте UDID всех iPhone/iPad друзей.
3. Создайте Ad Hoc provisioning profile для `com.nextchat.app`, выберите distribution certificate и зарегистрированные устройства, затем скачайте профиль.

В Codemagic добавьте Apple Developer API key, Apple Distribution certificate и Ad Hoc provisioning profile в Team settings → Code signing identities. Не публикуйте `.p8`, `.p12`, пароли или provisioning profile в открытом GitHub.

## 5. Собрать IPA в Codemagic

1. Создайте аккаунт на Codemagic и подключите GitHub.
2. Добавьте приложение из репозитория NEXT CHAT.
3. Убедитесь, что в корне репозитория лежит `codemagic.yaml`.
4. Выберите workflow `nextchat_ios_adhoc` и запустите сборку.
5. После успешной сборки скачайте артефакт `build/ios/ipa/*.ipa`.

В сборке iOS-проект создаётся в облачной macOS-среде. На Windows Xcode устанавливать не нужно. Capacitor 8 требует Node.js 22+ и Xcode 26+ на стороне сборщика.

## 6. Установить друзьям

Передайте IPA только тем устройствам, чьи UDID добавлены в Ad Hoc profile. Сам файл не отменяет проверку подписи iOS. Для удобной установки удалённо обычно готовят HTTPS-раздачу `.ipa` и `manifest.plist` (OTA install link); альтернативно Apple указывает установку через Xcode или Apple Configurator на Mac. Если нужно раздавать приложение большому/меняющемуся кругу людей без сбора UDID, проще TestFlight, но это уже не передача `.ipa` напрямую.

## Важно

- Приложение использует встроенную HTML-страницу, но аккаунты, чаты, файлы и звонки зависят от работающего Render-сервера и интернета. Это не офлайн-мессенджер.
- В `codemagic.yaml` выбран Ad Hoc. Без Apple Developer Program, корректного сертификата и профиля этот workflow не создаст устанавливаемый подписанный IPA.


## Новый вход по номеру телефона (версия 1.0.1)

Клиент теперь показывает только телефонную авторизацию: номер в международном формате `+...` → SMS-код → имя при первой регистрации. SMS-коды отправляются сервером через Twilio Verify. Перед развёртыванием задайте в Render переменные `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID`; подробная инструкция находится в `README.md`. Без них endpoint безопасно отвечает сообщением, что SMS-подтверждение не настроено.

### Сборка для i4Tools / Sideloadly

В Codemagic выбирайте workflow `nextchat_ios_unsigned`. Он создаёт `NEXT-CHAT-unsigned.ipa`, который нужно подписать через i4Tools или Sideloadly на Windows. Для установки обновления поверх текущего приложения сохраняйте Bundle ID `com.nextchat.app` и подписывайте тем же Apple ID, которым подписана установленная версия. Не удаляйте старое приложение перед установкой обновления.

### Важно для старых аккаунтов

Если у вас уже есть аккаунт из старой версии, обновитесь, оставаясь в активной сессии. В приложении откройте **Настройки → Номер телефона → Привязать**, подтвердите SMS. Это привяжет номер к прежнему профилю и сохранит его друзей и чаты. Не нажимайте «Выйти» до привязки номера. Если старой активной сессии больше нет, вход по телефону не может сам доказать, какой из прежних логинов принадлежит владельцу номера; сервер сохраняет старую запись, но потребуется отдельное восстановление.
