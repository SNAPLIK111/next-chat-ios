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

**Важно про бесплатный тариф:** сервис «засыпает» без активности, а база и загруженные файлы хранятся на диске, который при каждом обновлении очищается. Для постоянных данных подключите Render Disk (платно), смонтируйте его в `/var/data` и задайте `DATA_DIR=/var/data`. Позже базу можно перенести на PostgreSQL.

## Приложения
- **Windows / Mac:** папка `electron/` — впишите адрес в `main.js`, затем `npm install && npm run build` (Windows .exe собирается на Windows, Mac .dmg — на Mac).
- **Android / iPhone:** Capacitor: `npm i @capacitor/core @capacitor/cli`, `npx cap init`, в `capacitor.config.json` укажите `"server": {"url": "https://ваш-адрес"}`, затем `npx cap add android` / `npx cap add ios`. Для iPhone нужны Mac с Xcode и аккаунт Apple Developer; для магазинов — Google Play / App Store.

## Что ещё нужно перед настоящим запуском
- Звонки: STUN уже включён, но для мобильных сетей и строгого NAT нужен TURN-сервер. В Render → Environment задайте `TURN_URL`, `TURN_USERNAME`, `TURN_CREDENTIAL`. В `TURN_URL` можно указать несколько адресов через запятую. Используйте учётные данные своего TURN-провайдера; без TURN гарантировать звонки между разными сетями нельзя.
- Контекстное меню сообщений: на телефоне удерживайте сообщение около половины секунды; на компьютере нажмите правой кнопкой мыши.
- Вложения: кнопка скрепки → «Файл» открывает выбор любых типов файлов. Максимальный размер сейчас 25 МБ.
- Push-уведомления при закрытом приложении (Firebase / APNs).
- Защита от спама, жалобы, резервные копии, политика конфиденциальности.
