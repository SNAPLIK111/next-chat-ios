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
На бесплатном тарифе диск стирается при каждом Deploy/перезапуске — пользователи, чаты и файлы пропадут.
1. Render → ваш сервис → Settings → Instance Type → **Starter** (платный).
2. Settings → **Disks** → Add Disk: Name `data`, Mount Path `/var/data`, размер 1 ГБ.
3. Environment → добавьте `DATA_DIR` = `/var/data`.
4. Environment → `SECRET` = своя длинная случайная строка (не из чата и не из GitHub).
5. Deploy. Проверка: зарегистрируйтесь, сделайте Manual Deploy ещё раз — вход должен остаться рабочим.
(Диск привязывает сервис к одному экземпляру — для вашего масштаба это нормально.)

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
