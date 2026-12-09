// Только iOS-оболочка использует удалённый API. В обычном браузере сайт продолжает
// работать с текущего домена. Замени адрес ниже на реальный адрес NEXT CHAT в Render.
(() => {
  if (window.location.protocol === 'capacitor:') {
    window.NEXT_SERVER = 'https://nextchat-yz64.onrender.com';
  }
})();
