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

## D. iPhone — собрать IPA и установить через i4Tools (без Google Play)

Для текущего сценария используйте workflow **`nextchat_ios_unsigned`**. Он собирает `NEXT-CHAT-unsigned.ipa` без Ad Hoc provisioning profile, поэтому больше не возникает прежняя ошибка Codemagic `No matching profiles found ... ad_hoc`. IPA затем нужно подписать на Windows через i4Tools (подпись Apple ID).

1. Загрузите проект в GitHub, подключённый к Codemagic.
2. В Codemagic откройте приложение NEXT CHAT и выберите workflow `nextchat_ios_unsigned`.
3. Запустите сборку. В **Artifacts** скачайте `NEXT-CHAT-unsigned.ipa`.
4. Подключите iPhone к Windows по кабелю, разблокируйте его и нажмите «Доверять».
5. В i4Tools откройте модуль **подписи IPA / Apple ID signing** (в зависимости от версии он может находиться в i4Tools Box mini), добавьте IPA, выполните подпись Apple ID и установку на подключённое устройство.
6. При первом запуске iPhone может попросить доверять профилю: **Настройки → Основные → VPN и управление устройством** → профиль разработчика → «Доверять».

Бесплатная персональная подпись Apple ID обычно действует 7 дней; после окончания срока приложение нужно подписать и установить заново. Не отправляйте пароль Apple ID в чат или GitHub — вводите его только в выбранном приложении подписи, которому доверяете.

**Важно:** unsigned IPA нельзя установить напрямую — iOS требует Apple-подпись. Если нужен IPA, который сразу устанавливается на заранее зарегистрированные устройства, используйте отдельный workflow `nextchat_ios_adhoc`: для него нужна платная Apple Developer Program, Apple Distribution certificate, Ad Hoc provisioning profile и UDID каждого iPhone. Ссылки: [Apple — Ad Hoc profile](https://developer.apple.com/help/account/provisioning-profiles/create-an-ad-hoc-provisioning-profile/), [i4Tools — подпись IPA Apple ID](https://www.i4.cn/news_detail_48364.html).

В проекте уже настроены Bundle ID `com.nextchat.app`, сервер `https://nextchat-yz64.onrender.com`, микрофон для голосовых сообщений/аудиозвонков и иконка NEXT CHAT для iPhone.

## E. Авто-предложение обновления Android
В `public/native-config.js` указана версия, вшиваемая в APK (`NEXT_APP_VERSION`). В `public/app-update.json` укажите новую версию в `android.latestVersion`, прямую HTTPS-ссылку на APK в `downloadUrl` (без Google Play) и, при необходимости, минимальную обязательную версию в `minimumVersion`.

Для каждого релиза увеличивайте `NEXT_APP_VERSION` в `public/native-config.js` и `version_code` в `scripts/configure_android_build.py`, затем собирайте APK и выкладывайте его по `downloadUrl`. Скрипт сам выставляет Android `versionName` из `NEXT_APP_VERSION`. У всех релизов должен оставаться один и тот же applicationId `com.nextchat.app` и один и тот же ключ подписи. Android не сможет установить обновление поверх старого APK с другой подписью. В Codemagic → Team settings → Code signing identities → Android keystores загрузите keystore с reference `nextchat_release_keystore`; именно этот ключ должен использоваться во всех следующих release-сборках. Запускайте workflow `nextchat_android_release`. Сохраните резервную копию keystore в надёжном месте — потеря ключа не позволит обновить уже установленные APK. `nextchat_android_apk` оставлен только для тестов.


## F. Свайпы на мобильных устройствах
В `public/index.html` добавлены два сенсорных жеста:
- Свайп вправо от левого края экрана на открытом экране чата возвращает к списку с анимацией перехода.
- Свайп сообщения вправо открывает ответ на это сообщение.

Вертикальная прокрутка чата не перехватывается. Жесты и анимации учитывают переключатель «Анимации» в настройках и системную настройку уменьшения движения. Проверяйте на реальном Android/iPhone, а не только мышью в браузере.
