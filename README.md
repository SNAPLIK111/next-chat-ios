# NEXT CHAT

Сервер (Node.js + Express + WebSocket + SQLite) и веб-клиент в папке `public/`.

## Запуск на компьютере
```
npm install
npm start
```
Откройте http://localhost:3000, зарегистрируйте два аккаунта в двух браузерах — сообщения, фото, голосовые, файлы и аудиозвонки работают между ними.

## Выкладка на Render
1. Загрузите папку на GitHub (без `node_modules` и `data` — это уже в `.gitignore`).
2. render.com → New → Web Service → выберите репозиторий.
3. Build Command: `npm install`, Start Command: `npm start`. (Или New → Blueprint — подхватится `render.yaml`.)
4. Environment: добавьте `SECRET` — длинная случайная строка (для подписи входа).
5. Готово: адрес вида `https://next-chat-xxxx.onrender.com` (HTTPS нужен для микрофона и звонков).

**Важно про сохранность аккаунтов:** файловая система Render без постоянного диска временная — SQLite-база и загруженные файлы удаляются при redeploy/restart. В `render.yaml` теперь настроен платный план Starter и постоянный диск 1 ГБ в `/var/data`; сервер использует его через `DATA_DIR=/var/data`. При синхронизации Blueprint проверьте, что диск действительно подключён к сервису. Не удаляйте диск и не меняйте `SECRET` без необходимости: `SECRET` подписывает токены входа.

## Обновления Android
Приложение Android проверяет `/api/app-update` при запуске. Настройки лежат в `public/app-update.json`. Для каждого нового APK:
1. Увеличьте `window.NEXT_APP_VERSION` в `public/native-config.js`.
2. В `public/app-update.json` укажите новый `latestVersion`, при необходимости `minimumVersion`, и HTTPS-ссылку на APK или страницу Google Play в `downloadUrl`.
3. Соберите APK и разместите его по этой ссылке. Старое приложение покажет окно обновления; при обязательном обновлении кнопку «Позже» не покажет.
4. APK должен иметь тот же Android applicationId (`com.nextchat.app`) и быть подписан тем же постоянным ключом, что и предыдущая версия. `versionCode` Android-сборки также должен увеличиваться на каждом релизе (число находится в `scripts/configure_android_build.py`). Для тестов оставлен workflow `nextchat_android_apk` (debug); для обновляемых APK используйте `nextchat_android_release` с постоянным keystore. Без одинаковой подписи Android не установит APK поверх предыдущей версии.

## Приложения
- **Windows / Mac:** папка `electron/` — впишите адрес в `main.js`, затем `npm install && npm run build` (Windows .exe собирается на Windows, Mac .dmg — на Mac).
- **Android / iPhone:** Capacitor: `npm i @capacitor/core @capacitor/cli`, `npx cap init`, в `capacitor.config.json` укажите `"server": {"url": "https://ваш-адрес"}`, затем `npx cap add android` / `npx cap add ios`. Для iPhone нужны Mac с Xcode и аккаунт Apple Developer; для магазинов — Google Play / App Store.

## Что ещё нужно перед настоящим запуском
- Звонки: STUN уже включён, но для мобильных сетей и строгого NAT нужен TURN-сервер. В Render → Environment задайте `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`. В `TURN_URL` можно указать несколько адресов через запятую. Используйте учётные данные своего TURN-провайдера; без TURN гарантировать звонки между разными сетями нельзя.
- Контекстное меню сообщений: на телефоне удерживайте сообщение около половины секунды; на компьютере нажмите правой кнопкой мыши.
- Вложения: кнопка скрепки → «Файл» открывает выбор любых типов файлов. Максимальный размер сейчас 25 МБ.
- Push-уведомления при закрытом приложении (Firebase / APNs).
- Защита от спама, жалобы, резервные копии, политика конфиденциальности.
