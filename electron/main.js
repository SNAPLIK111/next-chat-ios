// Оболочка для Windows/Mac: открывает ваш сервер в окне приложения
const { app, BrowserWindow } = require("electron");
const URL_ = process.env.NEXT_URL || "https://ВАШ-САЙТ.onrender.com"; // ← замените на адрес с Render
app.whenReady().then(() => {
  const w = new BrowserWindow({ width: 1280, height: 800, backgroundColor: "#02040d", title: "NEXT CHAT", autoHideMenuBar: true });
  w.loadURL(URL_);
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
