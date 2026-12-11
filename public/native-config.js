// Адрес сервера и версия сборки для нативных приложений (iPhone/Android).
(() => {
  const cap = window.Capacitor;
  const native = window.location.protocol === 'capacitor:' || (cap && cap.isNativePlatform && cap.isNativePlatform());
  if (native) {
    window.NEXT_SERVER = 'https://nextchat-yz64.onrender.com';
    // Эта версия вшивается в APK. Перед каждой новой Android-сборкой увеличивайте её.
    window.NEXT_APP_VERSION = '1.0.2';
  }
})();
