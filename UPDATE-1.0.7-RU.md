# NEXT CHAT 1.0.7 — анимации по всему интерфейсу

## Что изменено
- Плавные направленные переходы между вкладками «Чаты», «Друзья», «Группы», «Профиль» и «Настройки».
- Открытие переписки анимируется вперёд, возврат к списку — обратным переходом. Работает и при нажатии на кнопку, не только свайпом.
- Добавлено более плавное появление формы входа/регистрации, профиля, настроек, модальных окон, меню и уведомлений.
- Анимация появления строк списка, сообщений и элементов страниц остаётся включённой.
- Учитываются переключатель «Анимации» в настройках и системная настройка уменьшения движения.

## Установка
Распакуйте архив поверх исходников проекта. Если устанавливаете патч вручную, замените `public/index.html`, `package.json`, `package-lock.json`, `NEXT-STEPS-RU.md` и этот файл.

```powershell
node --check .\server\index.js
node -e "const fs=require('fs');const s=fs.readFileSync('public/index.html','utf8');const m=s.match(/<script>\s*([\s\S]*?)<\/script>/);if(!m)throw Error('script not found');fs.writeFileSync('.\client-check.js',m[1]);"
node --check .\client-check.js
Remove-Item .\client-check.js

git add public/index.html package.json package-lock.json NEXT-STEPS-RU.md UPDATE-1.0.7-RU.md
git commit -m "Add smooth animations across NEXT CHAT"
git push origin main
```

Дождитесь Render `Live`. Для обновления IPA потребуется отдельная новая сборка; само обновление исходников не создаёт IPA/APK автоматически.

## Что не менялось
Сервер, SQLite, Render persistent disk, аккаунты, чаты и сообщения не менялись. В этом обновлении нет сброса базы или миграции.

## Проверка
Проверен синтаксис клиентского JavaScript, серверного JavaScript и совпадение версии `package.json` с `package-lock.json`. Полный ручной тест в браузере и на физическом iPhone не выполнялся.
