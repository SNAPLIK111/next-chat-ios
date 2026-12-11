# Следующие шаги — NEXT CHAT 1.0.8

1. Распакуйте `NEXT-CHAT-1.0.8-animations-design-patch.zip` поверх своей рабочей папки проекта с заменой файлов.
2. Выполните команды Git из PowerShell.
3. После деплоя Render со статусом `Live` откройте сайт заново и проверьте его на компьютере и телефоне.
4. Когда убедитесь, что всё работает, создайте новую сборку IPA/APK отдельно. ZIP с исходным кодом сам по себе не является IPA или APK.

```powershell
git add public/index.html package.json package-lock.json DESIGN-UPDATE-RU.md UPDATE-1.0.8-RU.md NEXT-STEPS-RU.md
git commit -m "Redesign NEXT CHAT Telegram-inspired interface"
git push origin main
```
