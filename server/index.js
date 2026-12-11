"use strict";
// NEXT CHAT — сервер: REST API + WebSocket (сообщения в реальном времени, сигналинг звонков) + SQLite + загрузка файлов
const express = require("express"), http = require("http"), path = require("path"), fs = require("fs"), crypto = require("crypto");
const { WebSocketServer } = require("ws"), Database = require("better-sqlite3");
const PORT = process.env.PORT || 3000;
const LEGACY_DATA = path.resolve(path.join(__dirname, "..", "data"));
const DATA = path.resolve(process.env.DATA_DIR || LEGACY_DATA);
const SECRET = process.env.SECRET || "dev-secret-change-me";

// На Render не разрешаем незаметно запускаться без DATA_DIR: иначе SQLite
// снова окажется на эфемерной файловой системе и исчезнет после Deploy.
if (process.env.REQUIRE_PERSISTENT_DATA === "true" && !process.env.DATA_DIR) {
  throw new Error("DATA_DIR не задан. Укажите постоянный диск, например /var/data.");
}

// При первом подключении постоянного диска переносим старую базу и вложения,
// если прежняя папка data ещё доступна. WAL копируется вместе с базой.
if (DATA !== LEGACY_DATA) {
  const oldDb = path.join(LEGACY_DATA, "nextchat.db");
  const newDb = path.join(DATA, "nextchat.db");
  if (!fs.existsSync(newDb) && fs.existsSync(oldDb)) {
    fs.mkdirSync(DATA, { recursive: true });
    fs.copyFileSync(oldDb, newDb);
    const oldWal = oldDb + "-wal";
    if (fs.existsSync(oldWal)) fs.copyFileSync(oldWal, newDb + "-wal");
    const oldUploads = path.join(LEGACY_DATA, "uploads");
    if (fs.existsSync(oldUploads)) {
      fs.cpSync(oldUploads, path.join(DATA, "uploads"), { recursive: true, force: true, errorOnExist: false });
    }
    console.log("Перенесены прежняя база NEXT CHAT и файлы в DATA_DIR.");
  }
}
fs.mkdirSync(path.join(DATA, "uploads"), { recursive: true });

const db = new Database(path.join(DATA, "nextchat.db"));
db.pragma("journal_mode = WAL");
db.pragma("synchronous = FULL");
db.pragma("busy_timeout = 5000");
db.exec(`
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, login TEXT UNIQUE, pw TEXT, name TEXT, status TEXT DEFAULT '', about TEXT DEFAULT '', avatar TEXT DEFAULT '', friends TEXT DEFAULT '[]');
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, meta TEXT);
CREATE TABLE IF NOT EXISTS members(chat TEXT, user TEXT, PRIMARY KEY(chat,user));
CREATE INDEX IF NOT EXISTS ix_mem_user ON members(user);
CREATE TABLE IF NOT EXISTS msgs(chat TEXT, id TEXT, t INTEGER, json TEXT, PRIMARY KEY(chat,id));
CREATE INDEX IF NOT EXISTS ix_msgs ON msgs(chat,t);`);

// Старые версии сохраняли время с часов телефона. Если часы участников
// расходились, ответ мог получить время раньше исходного сообщения.
// Восстанавливаем монотонный порядок по фактической очереди записи в SQLite.
{
  const rows = db.prepare("SELECT chat,id,t,json FROM msgs ORDER BY rowid ASC").all();
  const lastByChat = new Map();
  const fix = db.prepare("UPDATE msgs SET t=?, json=? WHERE chat=? AND id=?");
  for (const row of rows) {
    let t = Number(row.t) || Date.now();
    const prev = lastByChat.get(row.chat);
    if (prev != null && t <= prev) {
      t = prev + 1;
      try {
        const message = JSON.parse(row.json);
        message.t = t;
        fix.run(t, JSON.stringify(message), row.chat, row.id);
      } catch (e) {
        fix.run(t, row.json, row.chat, row.id);
      }
    }
    lastByChat.set(row.chat, t);
  }
}

const S = (v, n) => String(v == null ? "" : v).slice(0, n);
const getU = id => db.prepare("SELECT * FROM users WHERE id=?").get(id);
const pub = u => ({ id: u.id, login: u.login, name: u.name, status: u.status, about: u.about, avatar: u.avatar });
const selfU = u => ({ ...pub(u), friends: JSON.parse(u.friends || "[]") });

// ---- пароли и токены (без внешних библиотек) ----
const hash = p => { const s = crypto.randomBytes(16).toString("hex"); return s + ":" + crypto.scryptSync(p, s, 32).toString("hex"); };
const check = (p, h) => { const [s, k] = h.split(":"), a = Buffer.from(k, "hex"), b = crypto.scryptSync(p, s, 32); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const sign = u => { const p = Buffer.from(JSON.stringify({ u, e: Date.now() + 30 * 864e5 })).toString("base64url"); return p + "." + crypto.createHmac("sha256", SECRET).update(p).digest("base64url"); };
const verify = t => {
  try {
    const [p, s] = String(t).split("."), x = crypto.createHmac("sha256", SECRET).update(p).digest("base64url");
    if (s.length !== x.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(x))) return null;
    const o = JSON.parse(Buffer.from(p, "base64url"));
    return o.e > Date.now() && getU(o.u) ? o.u : null;
  } catch (e) { return null; }
};
const fails = new Map(); setInterval(() => fails.clear(), 15 * 60 * 1000);

// ---- WebSocket-клиенты ----
const clients = new Map();

// ---- Web Push: уведомления, когда приложение закрыто (iPhone «На экран Домой», Android, ПК) ----
db.exec(`CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, user TEXT, json TEXT);
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);`);
let webpush = null, vapidPub = "";
try {
  webpush = require("web-push");
  const kv = k => (db.prepare("SELECT v FROM kv WHERE k=?").get(k) || {}).v;
  let pub = process.env.VAPID_PUBLIC || kv("vapid_pub"), priv = process.env.VAPID_PRIVATE || kv("vapid_priv");
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys(); pub = k.publicKey; priv = k.privateKey;
    db.prepare("INSERT OR REPLACE INTO kv(k,v) VALUES('vapid_pub',?),('vapid_priv',?)").run(pub, priv);
  }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "https://nextchat-yz64.onrender.com", pub, priv);
  vapidPub = pub;
} catch (e) { console.warn("Web Push отключён:", e.message); webpush = null; }
const pendingCalls = new Map();
function notify(uid, payload, opt) {
  if (!webpush) return false;
  const live = clients.get(uid);
  if (live && [...live].some(w => w.vis)) return false; // приложение открыто и видно — уведомление не нужно
  const rows = db.prepare("SELECT endpoint,json FROM push_subs WHERE user=?").all(uid);
  for (const r of rows) webpush.sendNotification(JSON.parse(r.json), JSON.stringify(payload), opt || { TTL: 3600 })
    .catch(e => { if (e.statusCode === 404 || e.statusCode === 410) db.prepare("DELETE FROM push_subs WHERE endpoint=?").run(r.endpoint); });
  return rows.length > 0;
}
const preview = m => m.aud ? "🎤 Голосовое сообщение" : m.img ? "📷 Фото" : m.file ? "📄 " + S(m.file.name, 60) : m.poll ? "📊 " + S(m.poll.q, 80) : (S(m.text, 140) || "Сообщение");
const emit = (uid, obj, skipCid) => {
  const set = clients.get(uid); if (!set) return;
  const d = JSON.stringify(obj);
  for (const w of set) if (w.readyState === 1 && (!skipCid || w.cid !== skipCid)) w.send(d);
};

const app = express();
app.set("trust proxy", 1);

// Разрешаем запросы из локальной iOS/Android-оболочки Capacitor.
// Веб-версия, открытая на домене Render, как и прежде использует same-origin.
const nativeOrigins = new Set(["capacitor://localhost", "http://localhost", "https://localhost"]);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && nativeOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Filename, X-Client");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: "2mb" }));
const auth = (req, res, next) => {
  const uid = verify((req.headers.authorization || "").replace("Bearer ", ""));
  if (!uid) return res.status(401).json({ error: "Требуется вход" });
  req.uid = uid; next();
};
const fullChat = id => {
  const r = db.prepare("SELECT meta FROM chats WHERE id=?").get(id); if (!r) return null;
  // rowid отражает порядок, в котором сервер принял сообщения, а не часы клиентов.
  const msgs = db.prepare("SELECT json FROM (SELECT rowid,json FROM msgs WHERE chat=? ORDER BY rowid DESC LIMIT 500) ORDER BY rowid ASC").all(id).map(x => JSON.parse(x.json));
  return { id, meta: JSON.parse(r.meta), msgs };
};

app.get("/api/push/key", (q, r) => r.json({ key: vapidPub }));
app.post("/api/push/subscribe", auth, (req, res) => {
  const b = req.body || {};
  if (!webpush || !b.endpoint || !b.keys) return res.status(400).json({ error: "Push недоступен" });
  db.prepare("INSERT OR REPLACE INTO push_subs(endpoint,user,json) VALUES(?,?,?)").run(S(b.endpoint, 1000), req.uid, JSON.stringify({ endpoint: b.endpoint, keys: b.keys }));
  res.json({ ok: true });
});
app.get("/api/app-update", (req, res) => {
  res.set("Cache-Control", "no-store, no-cache, must-revalidate");
  res.sendFile(path.join(__dirname, "..", "public", "app-update.json"));
});
app.get("/healthz", (q, r) => r.send("ok"));
// ICE configuration for WebRTC. Configure TURN_URL, TURN_USERNAME and TURN_CREDENTIAL
// in the hosting environment to support restrictive mobile/carrier NATs.
app.get("/api/ice-config", (q, r) => {
  const iceServers = [{ urls: "stun:stun.l.google.com:19302" }];
  const urls = S(process.env.TURN_URL, 500);
  if (urls) iceServers.push({
    urls: urls.split(",").map(x => x.trim()).filter(Boolean),
    username: S(process.env.TURN_USERNAME, 200),
    credential: S(process.env.TURN_CREDENTIAL, 500)
  });
  r.set("Cache-Control", "no-store").json({ iceServers });
});

app.post("/api/register", (req, res) => {
  const b = req.body || {}, login = S(b.login, 24).trim().toLowerCase(), name = S(b.name, 40).trim(), pw = String(b.pw || "");
  if (!name || !/^[a-z0-9_]{3,24}$/.test(login) || pw.length < 6) return res.status(400).json({ error: "Имя, логин (3–24: латиница, цифры, _) и пароль (от 6 символов) обязательны" });
  if (db.prepare("SELECT 1 FROM users WHERE login=?").get(login)) return res.status(400).json({ error: "Этот логин уже занят" });
  const id = "u" + crypto.randomBytes(6).toString("hex");
  db.prepare("INSERT INTO users(id,login,pw,name,status,about) VALUES(?,?,?,?,?,?)").run(id, login, hash(pw), name, "В сети", "Я в NEXT CHAT");
  res.json({ token: sign(id), me: selfU(getU(id)) });
});

app.post("/api/login", (req, res) => {
  const ip = req.ip, b = req.body || {};
  if ((fails.get(ip) || 0) >= 10) return res.status(429).json({ error: "Слишком много попыток, попробуйте позже" });
  const u = db.prepare("SELECT * FROM users WHERE login=?").get(S(b.login, 24).trim().toLowerCase());
  if (!u || !check(String(b.pw || ""), u.pw)) { fails.set(ip, (fails.get(ip) || 0) + 1); return res.status(400).json({ error: "Неверный логин или пароль" }); }
  res.json({ token: sign(u.id), me: selfU(u) });
});

app.get("/api/users", auth, (req, res) => {
  const q = "%" + S(req.query.q, 40).trim().toLowerCase() + "%";
  res.json(db.prepare("SELECT * FROM users WHERE id!=? AND (lower(login) LIKE ? OR lower(name) LIKE ?) LIMIT 20").all(req.uid, q, q).map(pub));
});

app.get("/api/sync", auth, (req, res) => {
  const uid = req.uid, u = getU(uid), ids = new Set([uid, ...JSON.parse(u.friends || "[]")]), chats = [];
  for (const { chat } of db.prepare("SELECT chat FROM members WHERE user=?").all(uid)) {
    const c = fullChat(chat); if (!c) continue;
    chats.push(c); c.meta.members.forEach(m => ids.add(m));
  }
  res.json({ users: [...ids].map(getU).filter(Boolean).map(x => x.id === uid ? selfU(x) : pub(x)), chats });
});

app.post("/api/sync", auth, (req, res) => {
  const uid = req.uid, b = req.body || {}, cli = req.headers["x-client"], sends = [], notes = [];
  const times = {};
  let prof = null;
  try {
    db.transaction(() => {
      if (b.me) {
        const f = b.me, fr = Array.isArray(f.friends) ? f.friends.filter(x => typeof x === "string").slice(0, 2000) : [];
        db.prepare("UPDATE users SET name=?,status=?,about=?,avatar=?,friends=? WHERE id=?").run(S(f.name, 40) || "User", S(f.status, 80), S(f.about, 300), S(f.avatar, 500), JSON.stringify(fr), uid);
        prof = pub(getU(uid));
      }
      for (const ch of Array.isArray(b.chats) ? b.chats : []) {
        const id = S(ch.id, 80), row = db.prepare("SELECT meta FROM chats WHERE id=?").get(id), old = row ? JSON.parse(row.meta) : null;
        const prev = new Set(db.prepare("SELECT user FROM members WHERE chat=?").all(id).map(r => r.user));
        if (row && !prev.has(uid)) throw new Error("Нет доступа к чату");
        let meta = old, canMeta = false;
        if (ch.meta && !(old && old.ch && old.owner !== uid)) {
          const m = ch.meta;
          meta = { id, type: m.type === "dm" ? "dm" : "group", name: S(m.name, 60), members: [...new Set((Array.isArray(m.members) ? m.members : []).map(String))].filter(x => getU(x)).slice(0, 500) };
          if (m.ch) meta.ch = true; if (m.saved) meta.saved = true; if (m.owner) meta.owner = S(m.owner, 40); if (m.pin) meta.pin = S(m.pin, 40);
          if (!meta.members.includes(uid)) throw new Error("Вы не участник чата");
          if (meta.type === "dm" && meta.members.length !== 2) throw new Error("Неверный личный чат");
          db.prepare("INSERT OR REPLACE INTO chats(id,meta) VALUES(?,?)").run(id, JSON.stringify(meta));
          db.prepare("DELETE FROM members WHERE chat=?").run(id);
          for (const m2 of meta.members) db.prepare("INSERT INTO members(chat,user) VALUES(?,?)").run(id, m2);
          canMeta = true;
        }
        if (!meta) throw new Error("Нет данных чата");
        const changed = [], deleted = [], fresh = [];
        for (const m of Array.isArray(ch.msgs) ? ch.msgs : []) {
          if (!m || typeof m.id !== "string") continue;
          const ex = db.prepare("SELECT t FROM msgs WHERE chat=? AND id=?").get(id, m.id);
          if (!ex && (m.from !== uid || (meta.ch && meta.owner !== uid))) continue;
          // Время сообщения назначает сервер. При редактировании сохраняем
          // первоначальное время и не переносим старое сообщение в конец чата.
          const latest = db.prepare("SELECT MAX(t) AS t FROM msgs WHERE chat=?").get(id).t || 0;
          const serverTime = ex ? Number(ex.t) : Math.max(Date.now(), Number(latest) + 1);
          const saved = { ...m, t: serverTime };
          const j = JSON.stringify(saved); if (j.length > 200000) continue;
          if (ex) db.prepare("UPDATE msgs SET json=? WHERE chat=? AND id=?").run(j, id, m.id);
          else db.prepare("INSERT INTO msgs(chat,id,t,json) VALUES(?,?,?,?)").run(id, m.id, serverTime, j);
          (times[id] ||= {})[m.id] = serverTime;
          changed.push(saved); if (!ex) fresh.push(saved);
        }
        for (const k of Array.isArray(ch.del) ? ch.del : []) {
          const ex = db.prepare("SELECT json FROM msgs WHERE chat=? AND id=?").get(id, String(k));
          if (ex && (JSON.parse(ex.json).from === uid || meta.owner === uid)) { db.prepare("DELETE FROM msgs WHERE chat=? AND id=?").run(id, String(k)); deleted.push(String(k)); }
        }
        const members = db.prepare("SELECT user FROM members WHERE chat=?").all(id).map(r => r.user);
        for (const m of fresh) for (const t of members) if (t !== uid) notes.push([t, m, meta]);
        for (const t of new Set([...prev, ...members])) {
          let payload;
          if (members.includes(t) && !prev.has(t)) { const c = fullChat(id); payload = { ...c, users: c.meta.members.map(getU).filter(Boolean).map(pub) }; }
          else payload = { id, meta: canMeta || !members.includes(t) ? meta : undefined, msgs: changed, del: deleted };
          sends.push([t, { t: "chat", chat: payload }]);
        }
      }
      for (const idRaw of Array.isArray(b.delChats) ? b.delChats : []) {
        const id = S(idRaw, 80), row = db.prepare("SELECT meta FROM chats WHERE id=?").get(id); if (!row) continue;
        db.prepare("DELETE FROM members WHERE chat=? AND user=?").run(id, uid);
        const rest = db.prepare("SELECT user FROM members WHERE chat=?").all(id).map(r => r.user);
        if (!rest.length) { db.prepare("DELETE FROM chats WHERE id=?").run(id); db.prepare("DELETE FROM msgs WHERE chat=?").run(id); continue; }
        const meta = JSON.parse(row.meta); meta.members = rest;
        db.prepare("UPDATE chats SET meta=? WHERE id=?").run(JSON.stringify(meta), id);
        for (const t of rest) sends.push([t, { t: "chat", chat: { id, meta, msgs: [], del: [] } }]);
      }
    })();
  } catch (e) { return res.status(400).json({ error: e.message || "Ошибка" }); }
  for (const [t, o] of sends) emit(t, o, t === uid ? cli : undefined);
  for (const [t, m, meta] of notes) {
    const from = (getU(m.from) || {}).name || "NEXT CHAT";
    notify(t, { title: meta.type === "group" ? S(meta.name, 40) : from, body: (meta.type === "group" ? from + ": " : "") + preview(m), tag: "chat-" + meta.id, url: "/" });
  }
  if (prof) for (const t of clients.keys()) emit(t, { t: "user", user: prof }, t === uid ? cli : undefined);
  res.json({ ok: true, times });
});

// ---- загрузка файлов (фото, голосовые, документы) ----
app.post("/api/upload", auth, express.raw({ type: () => true, limit: "25mb" }), (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "Пустой файл" });
  let ext = ""; try { ext = path.extname(decodeURIComponent(String(req.headers["x-filename"] || ""))).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 8); } catch (e) {}
  const name = crypto.randomBytes(12).toString("hex") + ext;
  fs.writeFileSync(path.join(DATA, "uploads", name), req.body);
  res.json({ url: "/uploads/" + name });
});
const SAFE = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".mp3", ".ogg", ".webm", ".m4a", ".wav", ".mp4", ".pdf"]);
app.use("/uploads", (req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox");
  if (!SAFE.has(path.extname(req.path).toLowerCase())) res.setHeader("Content-Disposition", "attachment");
  next();
}, express.static(path.join(DATA, "uploads"), { maxAge: "7d" }));
app.use(express.static(path.join(__dirname, "..", "public")));

// ---- WebSocket: события чатов и сигналинг звонков (WebRTC) ----
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 256 * 1024 });
wss.on("connection", (w, req) => {
  const q = new URL(req.url, "http://x").searchParams, uid = verify(q.get("token"));
  if (!uid) return w.close(4001);
  w.cid = q.get("c") || ""; w.alive = true;
  (clients.get(uid) || clients.set(uid, new Set()).get(uid)).add(w);
  w.on("pong", () => { w.alive = true; });
  w.vis = false;
  const pc = pendingCalls.get(uid); // звонок, пришедший пока приложение было закрыто
  if (pc) { pendingCalls.delete(uid); if (pc.exp > Date.now()) for (const m of pc.msgs) w.send(JSON.stringify(m)); }
  w.on("message", d => {
    let m; try { m = JSON.parse(d); } catch (e) { return; }
    if (m.t === "vis") { w.vis = !!m.v; return; }
    if (m.t !== "sig") return;
    const to = String(m.to), live = clients.get(to), out = { ...m, t: "sig", from: uid }, has = !!(live && live.size);
    if (m.k === "offer") {
      if (has) emit(to, out);
      if (has && [...live].some(x => x.vis)) return;
      const caller = getU(uid) || {};
      const pushed = notify(to, { title: "📞 Входящий звонок", body: caller.name || "NEXT CHAT", tag: "call", url: "/", call: true }, { TTL: 45, urgency: "high" });
      if (pushed) pendingCalls.set(to, { from: uid, exp: Date.now() + 45000, msgs: [out] });
      else if (!has) w.send(JSON.stringify({ t: "sig", from: to, k: "end" }));
      return;
    }
    const p = pendingCalls.get(to), mine = !!(p && p.from === uid);
    if (mine) { if (m.k === "end") pendingCalls.delete(to); else if (p.msgs.length < 60) p.msgs.push(out); }
    if (m.k === "answer" || m.k === "end") pendingCalls.delete(uid);
    if (!has) { if (!mine) w.send(JSON.stringify({ t: "sig", from: to, k: "end" })); return; }
    emit(to, out);
  });
  w.on("close", () => { const s = clients.get(uid); if (s) { s.delete(w); if (!s.size) clients.delete(uid); } });
});
setInterval(() => { for (const s of clients.values()) for (const w of s) { if (!w.alive) { w.terminate(); continue; } w.alive = false; w.ping(); } }, 30000);

server.listen(PORT, () => console.log("NEXT CHAT: http://localhost:" + PORT));
