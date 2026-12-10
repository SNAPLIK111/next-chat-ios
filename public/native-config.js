// Адрес сервера для приложений (iPhone/Android). В браузере используется текущий сайт.
(() => {
  const cap = window.Capacitor;
  const native = window.location.protocol === 'capacitor:' || (cap && cap.isNativePlatform && cap.isNativePlatform());
  if (native) window.NEXT_SERVER = 'https://nextchat-yz64.onrender.com';
})();
