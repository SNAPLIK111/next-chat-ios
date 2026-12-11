# NEXT CHAT — что делать дальше (Windows)

## A. Выложить обновление сайта
Папка: та, где лежит этот проект (где `package.json`).
```powershell
git add .
git commit -m "Voice player, file upload UI"
git push
```
Результат: на GitHub появился новый коммит, Render сам запустит Deploy. Если `git push` просит вход — войдите в GitHub в открывшемся окне.

## B. Постоянное хранение данных на Render (важно!)
Без постоянного диска Render очищает локальные файлы сервиса при redeploy/restart — это удаляет SQLite-базу с аккаунтами и загруженные файлы.

В этом архиве `render.yaml` уже настроен на платный план **Starter**, диск `next-chat-data` с точкой монтирования `/var/data` и `DATA_DIR=/var/data`.

1. Откройте Render → Blueprint → синхронизируйте изменения `render.yaml`.
2. Проверьте в сервисе Settings → Disks, что диск подключён и смонтирован в `/var/data`.
3. Убедитесь в Environment, что `DATA_DIR=/var/data`, `REQUIRE_PERSISTENT_DATA=true` и `SECRET` задан.
4. Не удаляйте диск и не генерируйте новый `SECRET` — это может сделать входящие токены недействительными.
5. После перехода проверьте регистрацию, переподключение и тестовый Deploy.

**Важно:** если Render уже стёр старую SQLite-базу, новый диск не восстановит потерянные аккаунты. Код автоматически перенесёт старую базу и папку `uploads`, только если они ещё доступны по прежнему пути во время первого запуска с новым диском. Если аккаунты уже исчезли, понадобится резервная копия базы.

## C. Звонки через мобильный интернет (TURN)
STUN сам по себе не пробивает строгие мобильные сети — нужен TURN-сервер.
1. Зарегистрируйтесь у TURN-провайдера со статичными логином/паролем (например, Metered). Условия и бесплатный лимит смотрите на их сайте.
2. В Render → Environment добавьте:
   - `TURN_URL` — адреса из кабинета провайдера через запятую (например `turn:ХОСТ:80,turn:ХОСТ:443?transport=tcp,turns:ХОСТ:443?transport=tcp`)
   - `TURN_USERNAME`, `TURN_CREDENTIAL` — из кабинета.
3. Deploy. Проверка: откройте `https://nextchat-yz64.onrender.com/api/ice-config` — в ответе должны быть `turn:`-адреса (пароль там виден участникам звонка — это нормально для TURN, поэтому используйте отдельный аккаунт только под NEXT CHAT).
4. Тест: звонок Wi-Fi ↔ мобильный интернет, затем два разных оператора. Пока этот тест не пройден, считать проблему решённой нельзя.

## D. Подпись iOS (Ad Hoc IPA)
Ошибка `No matching profiles found ... ad_hoc` значит: в Codemagic нет Ad Hoc-профиля для `com.nextchat.app`. Без **платной Apple Developer Program (99 $/год)** подписанный IPA для друзей получить нельзя. Все приватные файлы (.p8, .p12, пароли) вводите только в сайтах Apple и Codemagic, не в чат и не в GitHub.

1. developer.apple.com → Account → убедитесь, что программа активна.
2. Certificates, IDs & Profiles → **Identifiers** → «+» → App IDs → App → Bundle ID (Explicit) `com.nextchat.app`. Capabilities по умолчанию достаточно.
3. UDID друзей: на Windows — приложение **Apple Devices** (Microsoft Store), подключить iPhone кабелем, «Доверять», открыть устройство и нажимать на строку с серийным номером, пока не появится UDID. **Devices** → «+» → iOS → имя и UDID.
4. App Store Connect → Users and Access → Integrations → App Store Connect API → создайте ключ (доступ Admin или App Manager). Скачайте `.p8` (скачивается один раз!), запишите Key ID и Issuer ID.
5. Codemagic → Teams → Personal Account (или ваша команда) → Team integrations → **Developer Portal** → Manage keys → добавьте ключ из шага 4.
6. Codemagic → Team settings → Code signing identities → **iOS certificates** → Generate certificate (тип Apple Distribution, выберите ключ из шага 5).
7. developer.apple.com → Profiles → «+» → **Ad Hoc** → App ID `com.nextchat.app` → ваш Distribution certificate → отметьте устройства друзей → создать.
8. Codemagic → Code signing identities → **iOS provisioning profiles** → Fetch from Apple Developer Portal → выберите профиль Ad Hoc.
9. Запустите workflow `nextchat_ios_adhoc` заново. Успех: в Artifacts появился файл `.ipa` (и нет красной ошибки подписи).
10. Установка: IPA ставится только на устройства из профиля. Новый друг = новый UDID → обновить профиль (шаги 3, 7, 8) и пересобрать. Если друзей много/меняются — проще TestFlight (без UDID), это отдельная настройка.

Подробности Capacitor: микрофон разрешён строкой в Info.plist (уже в workflow). Запись голосового и звонки на iPhone нужно проверить на реальном устройстве.


## E. Авто-предложение обновления Android
В `public/native-config.js` указана версия, вшиваемая в APK (`NEXT_APP_VERSION`). В `public/app-update.json` укажите новую версию в `android.latestVersion`, прямую HTTPS-ссылку на APK в `downloadUrl` (без Google Play) и, при необходимости, минимальную обязательную версию в `minimumVersion`.

Для каждого релиза увеличивайте `NEXT_APP_VERSION` в `public/native-config.js` и `version_code` в `scripts/configure_android_build.py`, затем собирайте APK и выкладывайте его по `downloadUrl`. Скрипт сам выставляет Android `versionName` из `NEXT_APP_VERSION`. У всех релизов должен оставаться один и тот же applicationId `com.nextchat.app` и один и тот же ключ подписи. Android не сможет установить обновление поверх старого APK с другой подписью. В Codemagic → Team settings → Code signing identities → Android keystores загрузите keystore с reference `nextchat_release_keystore`; именно этот ключ должен использоваться во всех следующих release-сборках. Запускайте workflow `nextchat_android_release`. Сохраните резервную копию keystore в надёжном месте — потеря ключа не позволит обновить уже установленные APK. `nextchat_android_apk` оставлен только для тестов.


## F. Свайпы на мобильных устройствах
В `public/index.html` добавлены два сенсорных жеста:
- Свайп вправо от левого края экрана на открытом экране чата возвращает к списку с анимацией перехода.
- Свайп сообщения вправо открывает ответ на это сообщение.

Вертикальная прокрутка чата не перехватывается. Жесты и анимации учитывают переключатель «Анимации» в настройках и системную настройку уменьшения движения. Проверяйте на реальном Android/iPhone, а не только мышью в браузере.


## Вход и регистрация по электронной почте (версия 1.0.2)

Клиент предлагает вход только по email: адрес почты → шестизначный код из письма → имя при первой регистрации. Письма отправляются через Resend API. Перед Deploy задайте `RESEND_API_KEY` и `EMAIL_FROM` в Render по инструкции `EMAIL-SETUP-RU.md`.

### Сохранение старых аккаунтов

Если пользователь уже вошёл в старый аккаунт (в том числе созданный через SMS), обновитесь, не выходя из этой сессии. После установки нового клиента откройте **Настройки → Электронная почта → Привязать**, укажите email и подтвердите кодом. Это привяжет почту к прежнему `user.id`, поэтому профиль, друзья и переписки останутся. Не выходите из старой сессии до привязки почты.

Если старая сессия уже потеряна, новый email не доказывает автоматически право на прежний аккаунт. Старая база и переписки не удаляются, но перенос потребуется подтверждать отдельно.

### Сборка для i4Tools / Sideloadly

В Codemagic запускайте workflow `nextchat_ios_unsigned`. Он создаёт `NEXT-CHAT-unsigned.ipa`, который нужно подписать через i4Tools или Sideloadly на Windows. Для установки поверх текущего приложения сохраняйте Bundle ID `com.nextchat.app` и подписывайте тем же Apple ID/способом, как и предыдущую версию. Не удаляйте старое приложение перед обновлением.
