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
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, login TEXT UNIQUE, pw TEXT, name TEXT, status TEXT DEFAULT '', about TEXT DEFAULT '', avatar TEXT DEFAULT '', friends TEXT DEFAULT '[]', last_seen INTEGER DEFAULT 0, privacy_last_seen TEXT DEFAULT 'everyone');
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, user TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, device TEXT NOT NULL DEFAULT 'Устройство', user_agent TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user);
CREATE TABLE IF NOT EXISTS qr_logins(id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL, expires INTEGER NOT NULL, approved_user TEXT, consumed INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, meta TEXT);
CREATE TABLE IF NOT EXISTS members(chat TEXT, user TEXT, PRIMARY KEY(chat,user));
CREATE INDEX IF NOT EXISTS ix_mem_user ON members(user);
CREATE TABLE IF NOT EXISTS msgs(chat TEXT, id TEXT, t INTEGER, json TEXT, PRIMARY KEY(chat,id));
CREATE INDEX IF NOT EXISTS ix_msgs ON msgs(chat,t);`);

// Миграции методов входа. Старые профили, их user.id, друзья, чаты и сообщения
// остаются на месте; email добавляется как отдельный подтверждённый контакт.
{
  const cols = new Set(db.prepare("PRAGMA table_info(users)").all().map(c => c.name));
  if (!cols.has("phone")) db.exec("ALTER TABLE users ADD COLUMN phone TEXT"); // совместимость со старыми версиями
  if (!cols.has("phone_verified_at")) db.exec("ALTER TABLE users ADD COLUMN phone_verified_at INTEGER");
  if (!cols.has("email")) db.exec("ALTER TABLE users ADD COLUMN email TEXT");
  if (!cols.has("email_verified_at")) db.exec("ALTER TABLE users ADD COLUMN email_verified_at INTEGER");
  if (!cols.has("last_seen")) db.exec("ALTER TABLE users ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0");
  if (!cols.has("privacy_last_seen")) db.exec("ALTER TABLE users ADD COLUMN privacy_last_seen TEXT NOT NULL DEFAULT 'everyone'");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_phone_unique ON users(phone) WHERE phone IS NOT NULL AND phone <> ''");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS ix_users_email_unique ON users(email) WHERE email IS NOT NULL AND email <> ''");
  db.exec("CREATE TABLE IF NOT EXISTS email_auth_codes(email TEXT PRIMARY KEY, digest TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)");
}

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
// WebSocket connections are tracked per account; presence is true only while a
// connected client is visible in the foreground.
const clients = new Map();
const onlineState = new Map();
const isOnline = uid => { const set = clients.get(uid); return !!(set && [...set].some(w => w.vis && w.readyState === 1)); };
const canSeePresence = (u, viewer) => {
  if (!viewer || viewer === u.id) return true;
  const rule = ["everyone", "contacts", "nobody"].includes(u.privacy_last_seen) ? u.privacy_last_seen : "everyone";
  if (rule === "everyone") return true;
  if (rule === "nobody") return false;
  try { return JSON.parse(u.friends || "[]").includes(viewer); } catch (_) { return false; }
};
const pub = (u, viewer = null) => {
  const allowed = canSeePresence(u, viewer), online = isOnline(u.id);
  return { id: u.id, login: u.login, name: u.name, status: u.status, about: u.about, avatar: u.avatar,
    online: allowed ? online : null, lastSeen: allowed ? (online ? null : Number(u.last_seen || 0)) : null,
    presenceHidden: !allowed };
};
// Контактные данные и параметры приватности показываем только владельцу аккаунта.
const selfU = u => ({ ...pub(u, u.id), phone: u.phone || "", email: u.email || "", friends: JSON.parse(u.friends || "[]"), privacyLastSeen: u.privacy_last_seen || "everyone" });

// ---- пароли, device sessions и токены ----
const hash = p => { const s = crypto.randomBytes(16).toString("hex"); return s + ":" + crypto.scryptSync(p, s, 32).toString("hex"); };
const check = (p, h) => { const [s, k] = h.split(":"), a = Buffer.from(k, "hex"), b = crypto.scryptSync(p, s, 32); return a.length === b.length && crypto.timingSafeEqual(a, b); };
function deviceLabel(req) {
  const ua = S(req && req.headers && req.headers["user-agent"], 500);
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Android";
  if (/Windows/i.test(ua)) return "Windows · ПК";
  if (/Macintosh|Mac OS/i.test(ua)) return "Mac · ПК";
  if (/Linux/i.test(ua)) return "Linux · ПК";
  return "Устройство";
}
const tokenData = t => { try { return JSON.parse(Buffer.from(String(t).split(".")[0], "base64url").toString("utf8")); } catch (_) { return null; } };
const sessionIdFromToken = t => (tokenData(t) || {}).s || null;
const sign = (u, req) => {
  const sid = crypto.randomBytes(18).toString("hex"), now = Date.now(), ua = S(req && req.headers && req.headers["user-agent"], 500);
  db.prepare("INSERT INTO sessions(id,user,created_at,last_seen,device,user_agent) VALUES(?,?,?,?,?,?)").run(sid, u, now, now, deviceLabel(req), ua);
  const p = Buffer.from(JSON.stringify({ u, s: sid, e: now + 30 * 864e5 })).toString("base64url");
  return p + "." + crypto.createHmac("sha256", SECRET).update(p).digest("base64url");
};
const verify = t => {
  try {
    const [p, sig] = String(t).split("."), x = crypto.createHmac("sha256", SECRET).update(p).digest("base64url");
    if (sig.length !== x.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(x))) return null;
    const o = JSON.parse(Buffer.from(p, "base64url"));
    if (!(o.e > Date.now() && getU(o.u))) return null;
    if (o.s && !db.prepare("SELECT 1 FROM sessions WHERE id=? AND user=?").get(o.s, o.u)) return null;
    return o.u;
  } catch (e) { return null; }
};
const fails = new Map(); setInterval(() => fails.clear(), 15 * 60 * 1000);

// ---- Подтверждение номера телефона через Twilio Verify ----
const phoneRate = new Map();
function limited(key, max, windowMs) {
  const now = Date.now(), old = phoneRate.get(key);
  if (!old || old.until <= now) { phoneRate.set(key, { n: 1, until: now + windowMs }); return false; }
  old.n += 1;
  return old.n > max;
}
function normalizePhone(value) {
  const phone = S(value, 40).replace(/[\s().-]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(phone) ? phone : "";
}
function twilioConfig() {
  const accountSid = S(process.env.TWILIO_ACCOUNT_SID, 80).trim();
  const authToken = S(process.env.TWILIO_AUTH_TOKEN, 120).trim();
  const serviceSid = S(process.env.TWILIO_VERIFY_SERVICE_SID, 80).trim();
  return accountSid && authToken && /^VA[0-9a-fA-F]{32}$/.test(serviceSid) ? { accountSid, authToken, serviceSid } : null;
}
async function twilioVerifyRequest(kind, params) {
  const cfg = twilioConfig();
  if (!cfg) { const e = new Error("SMS-подтверждение ещё не настроено на сервере."); e.status = 503; throw e; }
  const endpoint = kind === "start" ? "Verifications" : "VerificationCheck";
  const response = await fetch(`https://verify.twilio.com/v2/Services/${cfg.serviceSid}/${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(cfg.accountSid + ":" + cfg.authToken).toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams(params)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const e = new Error(kind === "start" ? "Не удалось отправить SMS. Проверьте номер и настройки SMS." : "Код неверный или срок его действия истёк.");
    e.status = response.status === 429 ? 429 : (response.status >= 500 ? 502 : 400);
    e.twilioCode = data.code || null;
    throw e;
  }
  return data;
}
async function sendPhoneCode(phone, ip) {
  if (!phone) { const e = new Error("Введите номер в международном формате, например +31612345678."); e.status = 400; throw e; }
  if (!twilioConfig()) { const e = new Error("SMS-подтверждение ещё не настроено на сервере."); e.status = 503; throw e; }
  if (limited("send-ip:" + ip, 8, 10 * 60 * 1000) || limited("send-phone:" + phone, 3, 10 * 60 * 1000)) {
    const e = new Error("Слишком много запросов. Попробуйте позже."); e.status = 429; throw e;
  }
  await twilioVerifyRequest("start", { To: phone, Channel: "sms" });
}
async function checkPhoneCode(phone, code, ip) {
  if (!phone || !/^\d{4,10}$/.test(code)) { const e = new Error("Введите номер телефона и код из SMS."); e.status = 400; throw e; }
  if (!twilioConfig()) { const e = new Error("SMS-подтверждение ещё не настроено на сервере."); e.status = 503; throw e; }
  if (limited("check-ip:" + ip, 12, 10 * 60 * 1000) || limited("check-phone:" + phone, 8, 10 * 60 * 1000)) {
    const e = new Error("Слишком много попыток. Попробуйте позже."); e.status = 429; throw e;
  }
  const result = await twilioVerifyRequest("check", { To: phone, Code: code });
  return result.status === "approved";
}
function signPhoneRegistration(phone) {
  const payload = Buffer.from(JSON.stringify({ phone, exp: Date.now() + 10 * 60 * 1000, purpose: "phone-register" })).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
  return payload + "." + sig;
}
function verifyPhoneRegistration(token) {
  try {
    const [payload, signature] = String(token || "").split(".");
    if (!payload || !signature) return null;
    const expected = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
    const a = Buffer.from(signature), b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.purpose === "phone-register" && data.exp > Date.now() && normalizePhone(data.phone) ? data.phone : null;
  } catch (_) { return null; }
}
setInterval(() => { const now = Date.now(); for (const [k,v] of phoneRate) if (v.until <= now) phoneRate.delete(k); }, 5 * 60 * 1000);

// ---- Подтверждение email через Resend API (HTTPS, без SMTP-порта) ----
// Для теста можно использовать onboarding@resend.dev и адрес владельца аккаунта Resend.
// Для публичной отправки на любые адреса настройте собственный подтверждённый домен в Resend.
function normalizeEmail(value) {
  const email = S(value, 254).trim().toLowerCase();
  if (!/^[^\s@<>(),;:\\]+@[^\s@<>(),;:\\]+\.[a-z0-9-]{2,}$/i.test(email)) return "";
  return email;
}
function resendConfig() {
  const apiKey = S(process.env.RESEND_API_KEY, 200).trim();
  const from = S(process.env.EMAIL_FROM || "NEXT CHAT <onboarding@resend.dev>", 200).trim();
  return apiKey && from ? { apiKey, from } : null;
}
function emailCodeDigest(email, code) {
  return crypto.createHmac("sha256", SECRET).update(email + ":" + code).digest("hex");
}
async function sendEmailCode(email, ip) {
  if (!email) { const e = new Error("Введите корректный адрес электронной почты."); e.status = 400; throw e; }
  const cfg = resendConfig();
  if (!cfg) { const e = new Error("Отправка писем ещё не настроена на сервере."); e.status = 503; throw e; }
  if (limited("email-send-ip:" + ip, 8, 10 * 60 * 1000) || limited("email-send:" + email, 3, 10 * 60 * 1000)) {
    const e = new Error("Слишком много запросов. Попробуйте позже."); e.status = 429; throw e;
  }
  const code = String(crypto.randomInt(100000, 1000000));
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + cfg.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: cfg.from,
      to: [email],
      subject: "Код входа в NEXT CHAT",
      text: `Ваш код подтверждения NEXT CHAT: ${code}. Код действует 10 минут. Если вы не запрашивали его, просто проигнорируйте письмо.`,
      html: `<div style="font-family:Arial,sans-serif;max-width:480px;margin:auto;padding:28px;color:#17212b"><h2>NEXT CHAT</h2><p>Ваш код подтверждения:</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;padding:18px 0">${code}</div><p>Код действует 10 минут. Никому не сообщайте его.</p><p style="color:#718096;font-size:12px">Если вы не запрашивали код, проигнорируйте это письмо.</p></div>`
    })
  });
  if (!response.ok) {
    const providerError = await response.text().catch(() => "");
    console.warn("Resend email delivery failed", response.status, providerError.slice(0, 500));
    const e = new Error("Не удалось отправить письмо. Проверьте настройки почты и попробуйте ещё раз.");
    e.status = response.status === 429 ? 429 : 502;
    throw e;
  }
  db.prepare("INSERT OR REPLACE INTO email_auth_codes(email,digest,expires,attempts) VALUES(?,?,?,0)")
    .run(email, emailCodeDigest(email, code), Date.now() + 10 * 60 * 1000);
}
function checkEmailCode(email, code, ip) {
  if (!email || !/^\d{6}$/.test(code)) { const e = new Error("Введите адрес почты и шестизначный код из письма."); e.status = 400; throw e; }
  if (limited("email-check-ip:" + ip, 15, 10 * 60 * 1000) || limited("email-check:" + email, 8, 10 * 60 * 1000)) {
    const e = new Error("Слишком много попыток. Попробуйте позже."); e.status = 429; throw e;
  }
  const entry = db.prepare("SELECT digest,expires,attempts FROM email_auth_codes WHERE email=?").get(email);
  if (!entry || entry.expires <= Date.now() || entry.attempts >= 5) {
    db.prepare("DELETE FROM email_auth_codes WHERE email=?").run(email);
    const e = new Error("Код истёк. Запросите новый код из письма."); e.status = 400; throw e;
  }
  const expected = Buffer.from(entry.digest, "hex"), actual = Buffer.from(emailCodeDigest(email, code), "hex");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    db.prepare("UPDATE email_auth_codes SET attempts=attempts+1 WHERE email=?").run(email);
    if (entry.attempts + 1 >= 5) db.prepare("DELETE FROM email_auth_codes WHERE email=?").run(email);
    return false;
  }
  db.prepare("DELETE FROM email_auth_codes WHERE email=?").run(email);
  return true;
}
function signEmailRegistration(email) {
  const payload = Buffer.from(JSON.stringify({ email, exp: Date.now() + 10 * 60 * 1000, purpose: "email-register" })).toString("base64url");
  const sig = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
  return payload + "." + sig;
}
function verifyEmailRegistration(token) {
  try {
    const [payload, signature] = String(token || "").split(".");
    if (!payload || !signature) return null;
    const expected = crypto.createHmac("sha256", SECRET).update(payload).digest("base64url");
    const a = Buffer.from(signature), b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return data.purpose === "email-register" && data.exp > Date.now() && normalizeEmail(data.email) ? data.email : null;
  } catch (_) { return null; }
}
setInterval(() => { db.prepare("DELETE FROM email_auth_codes WHERE expires<=?").run(Date.now()); }, 5 * 60 * 1000);

// ---- WebSocket-клиенты ----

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
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Filename, X-Client");
    res.setHeader("Access-Control-Expose-Headers", "X-Next-Session");
    res.setHeader("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(express.json({ limit: "2mb" }));
const auth = (req, res, next) => {
  const token = (req.headers.authorization || "").replace("Bearer ", ""), uid = verify(token);
  if (!uid) return res.status(401).json({ error: "Требуется вход" });
  req.uid = uid; req.sid = sessionIdFromToken(token);
  if (req.sid) db.prepare("UPDATE sessions SET last_seen=? WHERE id=? AND user=?").run(Date.now(), req.sid, uid);
  else {
    // Upgrade previously issued 1.0.8 and older tokens without forcing the user to log out.
    const refreshed = sign(uid, req); req.sid = sessionIdFromToken(refreshed); res.setHeader("X-Next-Session", refreshed);
  }
  next();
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

// Параметры видимости времени последнего посещения.
app.post("/api/account/privacy", auth, (req, res) => {
  const choice = S(req.body && req.body.lastSeen, 20);
  if (!["everyone", "contacts", "nobody"].includes(choice)) return res.status(400).json({ error: "Неизвестный параметр приватности" });
  db.prepare("UPDATE users SET privacy_last_seen=? WHERE id=?").run(choice, req.uid);
  const own = selfU(getU(req.uid));
  for (const viewer of clients.keys()) emit(viewer, { t: "user", user: viewer === req.uid ? own : pub(getU(req.uid), viewer) });
  res.json({ me: own });
});

// Активные устройства. Новые сессии можно отозвать отдельно, не меняя пароль.
app.get("/api/sessions", auth, (req, res) => {
  const rows = db.prepare("SELECT id,device,created_at,last_seen FROM sessions WHERE user=? ORDER BY last_seen DESC").all(req.uid);
  res.json({ sessions: rows.map(x => ({ ...x, current: x.id === req.sid })) });
});
app.delete("/api/sessions/current", auth, (req, res) => {
  if (req.sid) db.prepare("DELETE FROM sessions WHERE id=? AND user=?").run(req.sid, req.uid);
  const set = clients.get(req.uid); if (set) for (const w of [...set]) if (w.sid === req.sid) w.close(4001, "Signed out");
  res.json({ ok: true });
});
app.delete("/api/sessions/:id", auth, (req, res) => {
  const sid = S(req.params.id, 80);
  if (!sid || sid === req.sid) return res.status(400).json({ error: "Текущую сессию удалите кнопкой выхода" });
  const deleted = db.prepare("DELETE FROM sessions WHERE id=? AND user=?").run(sid, req.uid).changes;
  if (!deleted) return res.status(404).json({ error: "Устройство не найдено" });
  const set = clients.get(req.uid); if (set) for (const w of [...set]) if (w.sid === sid) w.close(4001, "Session revoked");
  res.json({ ok: true });
});

// Одноразовое подтверждение входа на компьютере через уже авторизованный телефон.
const qrHash = secret => crypto.createHash("sha256").update(String(secret)).digest("hex");
app.post("/api/auth/qr/start", (req, res) => {
  if (limited("qr-start-ip:" + req.ip, 10, 10 * 60 * 1000)) return res.status(429).json({ error: "Слишком много QR-запросов. Попробуйте позже." });
  const id = crypto.randomBytes(9).toString("hex"), secret = crypto.randomBytes(32).toString("base64url"), expires = Date.now() + 120000;
  db.prepare("INSERT INTO qr_logins(id,secret_hash,expires,approved_user,consumed) VALUES(?,?,?,NULL,0)").run(id, qrHash(secret), expires);
  res.set("Cache-Control", "no-store").json({ id, secret, expires });
});
app.post("/api/auth/qr/approve", auth, (req, res) => {
  if (limited("qr-approve-user:" + req.uid, 20, 10 * 60 * 1000)) return res.status(429).json({ error: "Слишком много попыток подтверждения QR. Попробуйте позже." });
  const id = S(req.body && req.body.id, 40), secret = S(req.body && req.body.secret, 100);
  const row = db.prepare("SELECT * FROM qr_logins WHERE id=?").get(id);
  if (!row || row.expires <= Date.now() || row.consumed || row.secret_hash !== qrHash(secret)) return res.status(400).json({ error: "QR-код недействителен или истёк. Создайте новый на компьютере." });
  const approved = db.prepare("UPDATE qr_logins SET approved_user=? WHERE id=? AND consumed=0 AND approved_user IS NULL AND expires>?").run(req.uid, id, Date.now());
  if (!approved.changes) return res.status(409).json({ error: "Этот QR-код уже подтверждён на другом устройстве" });
  res.json({ ok: true });
});
app.get("/api/auth/qr/status", (req, res) => {
  if (limited("qr-status-ip:" + req.ip, 180, 3 * 60 * 1000)) return res.status(429).json({ error: "Слишком частая проверка QR-кода" });
  const id = S(req.query.id, 40), secret = S(req.query.secret, 100), row = db.prepare("SELECT * FROM qr_logins WHERE id=?").get(id);
  res.set("Cache-Control", "no-store");
  if (!row || row.secret_hash !== qrHash(secret) || row.consumed || row.expires <= Date.now()) return res.status(410).json({ error: "QR-код истёк" });
  if (!row.approved_user) return res.json({ status: "pending" });
  const user = getU(row.approved_user);
  if (!user) return res.status(410).json({ error: "Аккаунт не найден" });
  const used = db.prepare("UPDATE qr_logins SET consumed=1 WHERE id=? AND consumed=0 AND approved_user=? AND expires>?").run(id, row.approved_user, Date.now());
  if (!used.changes) return res.status(410).json({ error: "QR-код уже использован" });
  res.json({ status: "approved", token: sign(user.id, req), me: selfU(user) });
});
app.delete("/api/auth/qr/:id", (req, res) => {
  const id = S(req.params.id, 40), secret = S(req.query.secret, 100);
  db.prepare("DELETE FROM qr_logins WHERE id=? AND secret_hash=? AND consumed=0").run(id, qrHash(secret));
  res.json({ ok: true });
});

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

// Новая авторизация NEXT CHAT: только одноразовый код на номер телефона.
app.post("/api/auth/phone/start", async (req, res) => {
  try {
    const phone = normalizePhone(req.body && req.body.phone);
    await sendPhoneCode(phone, req.ip);
    res.json({ ok: true, message: "Код отправлен" });
  } catch (e) {
    if (e.twilioCode) console.warn("Twilio Verify start error", e.twilioCode);
    res.status(e.status || 502).json({ error: e.message || "Не удалось отправить SMS" });
  }
});

app.post("/api/auth/phone/check", async (req, res) => {
  try {
    const phone = normalizePhone(req.body && req.body.phone), code = S(req.body && req.body.code, 10).trim();
    if (!await checkPhoneCode(phone, code, req.ip)) return res.status(400).json({ error: "Неверный код. Проверьте SMS и попробуйте ещё раз." });
    const existing = db.prepare("SELECT * FROM users WHERE phone=?").get(phone);
    if (existing) return res.json({ token: sign(existing.id, req), me: selfU(existing) });
    res.json({ needsName: true, registrationToken: signPhoneRegistration(phone) });
  } catch (e) {
    if (e.twilioCode) console.warn("Twilio Verify check error", e.twilioCode);
    res.status(e.status || 502).json({ error: e.message || "Не удалось проверить код" });
  }
});

app.post("/api/auth/phone/register", (req, res) => {
  const phone = verifyPhoneRegistration(req.body && req.body.registrationToken);
  const name = S(req.body && req.body.name, 40).trim();
  if (!phone) return res.status(400).json({ error: "Сессия подтверждения истекла. Запросите новый SMS-код." });
  if (name.length < 2) return res.status(400).json({ error: "Введите имя (не менее 2 символов)." });
  const existing = db.prepare("SELECT * FROM users WHERE phone=?").get(phone);
  if (existing) return res.json({ token: sign(existing.id, req), me: selfU(existing) });
  const id = "u" + crypto.randomBytes(6).toString("hex");
  const login = "phone_" + crypto.randomBytes(8).toString("hex");
  const randomPassword = crypto.randomBytes(32).toString("hex");
  try {
    db.prepare("INSERT INTO users(id,login,pw,name,status,about,phone,phone_verified_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(id, login, hash(randomPassword), name, "В сети", "Я в NEXT CHAT", phone, Date.now());
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ error: "Этот номер уже привязан к аккаунту. Войдите по SMS." });
    throw e;
  }
  const created = getU(id);
  res.json({ token: sign(id, req), me: selfU(created) });
});

// Перенос старого аккаунта без потери профиля и истории: доступен только из активной старой сессии.
app.post("/api/auth/phone/link", auth, async (req, res) => {
  try {
    const phone = normalizePhone(req.body && req.body.phone), code = S(req.body && req.body.code, 10).trim();
    if (!await checkPhoneCode(phone, code, req.ip)) return res.status(400).json({ error: "Неверный код. Попробуйте ещё раз." });
    const occupied = db.prepare("SELECT id FROM users WHERE phone=? AND id<>?").get(phone, req.uid);
    if (occupied) return res.status(409).json({ error: "Этот номер уже привязан к другому аккаунту." });
    db.prepare("UPDATE users SET phone=?, phone_verified_at=? WHERE id=?").run(phone, Date.now(), req.uid);
    res.json({ me: selfU(getU(req.uid)) });
  } catch (e) {
    if (e.twilioCode) console.warn("Twilio Verify link error", e.twilioCode);
    res.status(e.status || 502).json({ error: e.message || "Не удалось привязать номер" });
  }
});

// Новая авторизация NEXT CHAT: одноразовый код на электронную почту.
app.post("/api/auth/email/start", async (req, res) => {
  try {
    const email = normalizeEmail(req.body && req.body.email);
    await sendEmailCode(email, req.ip);
    res.json({ ok: true, message: "Код отправлен на почту" });
  } catch (e) {
    res.status(e.status || 502).json({ error: e.message || "Не удалось отправить письмо" });
  }
});

app.post("/api/auth/email/check", (req, res) => {
  try {
    const email = normalizeEmail(req.body && req.body.email), code = S(req.body && req.body.code, 10).trim();
    if (!checkEmailCode(email, code, req.ip)) return res.status(400).json({ error: "Неверный код. Проверьте письмо и попробуйте ещё раз." });
    const existing = db.prepare("SELECT * FROM users WHERE email=?").get(email);
    if (existing) return res.json({ token: sign(existing.id, req), me: selfU(existing) });
    res.json({ needsName: true, registrationToken: signEmailRegistration(email) });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message || "Не удалось проверить код" });
  }
});

app.post("/api/auth/email/register", (req, res) => {
  const email = verifyEmailRegistration(req.body && req.body.registrationToken);
  const name = S(req.body && req.body.name, 40).trim();
  if (!email) return res.status(400).json({ error: "Сессия подтверждения истекла. Запросите новый код из письма." });
  if (name.length < 2) return res.status(400).json({ error: "Введите имя (не менее 2 символов)." });
  const existing = db.prepare("SELECT * FROM users WHERE email=?").get(email);
  if (existing) return res.json({ token: sign(existing.id, req), me: selfU(existing) });
  const id = "u" + crypto.randomBytes(6).toString("hex");
  const login = "email_" + crypto.randomBytes(8).toString("hex");
  const randomPassword = crypto.randomBytes(32).toString("hex");
  try {
    db.prepare("INSERT INTO users(id,login,pw,name,status,about,email,email_verified_at) VALUES(?,?,?,?,?,?,?,?)")
      .run(id, login, hash(randomPassword), name, "В сети", "Я в NEXT CHAT", email, Date.now());
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(409).json({ error: "Этот адрес уже связан с аккаунтом. Войдите по коду из письма." });
    throw e;
  }
  res.json({ token: sign(id, req), me: selfU(getU(id)) });
});

// Связывание email с уже активным аккаунтом сохраняет прежний user.id, профиль и историю чатов.
app.post("/api/auth/email/link", auth, (req, res) => {
  try {
    const email = normalizeEmail(req.body && req.body.email), code = S(req.body && req.body.code, 10).trim();
    if (!checkEmailCode(email, code, req.ip)) return res.status(400).json({ error: "Неверный код. Проверьте письмо." });
    const occupied = db.prepare("SELECT id FROM users WHERE email=? AND id<>?").get(email, req.uid);
    if (occupied) return res.status(409).json({ error: "Этот адрес уже привязан к другому аккаунту." });
    db.prepare("UPDATE users SET email=?, email_verified_at=? WHERE id=?").run(email, Date.now(), req.uid);
    res.json({ me: selfU(getU(req.uid)) });
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message || "Не удалось привязать почту" });
  }
});

// Старые phone/login endpoints оставлены для совместимости со старыми установленными версиями.
app.post("/api/register", (req, res) => {
  const b = req.body || {}, login = S(b.login, 24).trim().toLowerCase(), name = S(b.name, 40).trim(), pw = String(b.pw || "");
  if (!name || !/^[a-z0-9_]{3,24}$/.test(login) || pw.length < 6) return res.status(400).json({ error: "Имя, логин (3–24: латиница, цифры, _) и пароль (от 6 символов) обязательны" });
  if (db.prepare("SELECT 1 FROM users WHERE login=?").get(login)) return res.status(400).json({ error: "Этот логин уже занят" });
  const id = "u" + crypto.randomBytes(6).toString("hex");
  db.prepare("INSERT INTO users(id,login,pw,name,status,about) VALUES(?,?,?,?,?,?)").run(id, login, hash(pw), name, "В сети", "Я в NEXT CHAT");
  res.json({ token: sign(id, req), me: selfU(getU(id)) });
});

app.post("/api/login", (req, res) => {
  const ip = req.ip, b = req.body || {};
  if ((fails.get(ip) || 0) >= 10) return res.status(429).json({ error: "Слишком много попыток, попробуйте позже" });
  const u = db.prepare("SELECT * FROM users WHERE login=?").get(S(b.login, 24).trim().toLowerCase());
  if (!u || !check(String(b.pw || ""), u.pw)) { fails.set(ip, (fails.get(ip) || 0) + 1); return res.status(400).json({ error: "Неверный логин или пароль" }); }
  res.json({ token: sign(u.id, req), me: selfU(u) });
});

// Пользователь с действующей сессией может задать классические учётные данные.
// Это позволяет сохранить доступ к аккаунтам, ранее созданным через email/SMS-код.
app.post("/api/account/credentials", auth, (req, res) => {
  const b = req.body || {};
  const login = S(b.login, 24).trim().toLowerCase();
  const pw = String(b.pw || "");
  if (!/^[a-z0-9_]{3,24}$/.test(login)) {
    return res.status(400).json({ error: "Логин: 3–24 символа, только латиница, цифры и _" });
  }
  if (pw.length < 6 || pw.length > 128) {
    return res.status(400).json({ error: "Пароль должен содержать от 6 до 128 символов." });
  }
  const occupied = db.prepare("SELECT id FROM users WHERE login=? AND id<>?").get(login, req.uid);
  if (occupied) return res.status(409).json({ error: "Этот логин уже занят. Выберите другой." });
  db.prepare("UPDATE users SET login=?, pw=? WHERE id=?").run(login, hash(pw), req.uid);
  res.json({ me: selfU(getU(req.uid)) });
});

app.get("/api/users", auth, (req, res) => {
  const q = "%" + S(req.query.q, 40).trim().toLowerCase() + "%";
  res.json(db.prepare("SELECT * FROM users WHERE id!=? AND (lower(login) LIKE ? OR lower(name) LIKE ?) LIMIT 20").all(req.uid, q, q).map(x => pub(x, req.uid)));
});

app.get("/api/sync", auth, (req, res) => {
  const uid = req.uid, u = getU(uid), ids = new Set([uid, ...JSON.parse(u.friends || "[]")]), chats = [];
  for (const { chat } of db.prepare("SELECT chat FROM members WHERE user=?").all(uid)) {
    const c = fullChat(chat); if (!c) continue;
    chats.push(c); c.meta.members.forEach(m => ids.add(m));
  }
  res.json({ users: [...ids].map(getU).filter(Boolean).map(x => x.id === uid ? selfU(x) : pub(x, uid)), chats });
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
  if (prof) for (const t of clients.keys()) emit(t, { t: "user", user: t === uid ? selfU(getU(uid)) : pub(getU(uid), t) }, t === uid ? cli : undefined);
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
function publishPresence(uid) {
  const online = isOnline(uid), previous = onlineState.get(uid);
  if (previous === online) return;
  onlineState.set(uid, online);
  if (!online) db.prepare("UPDATE users SET last_seen=? WHERE id=?").run(Date.now(), uid);
  const u = getU(uid); if (!u) return;
  for (const viewer of clients.keys()) {
    emit(viewer, { t: "presence", user: viewer === uid ? selfU(u) : pub(u, viewer) });
  }
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 256 * 1024 });
wss.on("connection", (w, req) => {
  const q = new URL(req.url, "http://x").searchParams, uid = verify(q.get("token"));
  if (!uid) return w.close(4001);
  w.cid = q.get("c") || ""; w.sid = sessionIdFromToken(q.get("token")); w.alive = true;
  (clients.get(uid) || clients.set(uid, new Set()).get(uid)).add(w);
  w.on("pong", () => { w.alive = true; if (w.sid) db.prepare("UPDATE sessions SET last_seen=? WHERE id=?").run(Date.now(), w.sid); });
  w.vis = false;
  const pc = pendingCalls.get(uid); // звонок, пришедший пока приложение было закрыто
  if (pc) { pendingCalls.delete(uid); if (pc.exp > Date.now()) for (const m of pc.msgs) w.send(JSON.stringify(m)); }
  w.on("message", d => {
    let m; try { m = JSON.parse(d); } catch (e) { return; }
    if (m.t === "vis") { const before = isOnline(uid); w.vis = !!m.v; if (before !== isOnline(uid)) publishPresence(uid); return; }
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
  w.on("close", () => { const s = clients.get(uid); if (s) { s.delete(w); if (!s.size) clients.delete(uid); } publishPresence(uid); });
});
setInterval(() => { for (const s of clients.values()) for (const w of s) { if (!w.alive) { w.terminate(); continue; } w.alive = false; w.ping(); } }, 30000);
setInterval(() => { const now = Date.now(); db.prepare("DELETE FROM qr_logins WHERE expires<? OR consumed=1").run(now); db.prepare("DELETE FROM sessions WHERE last_seen<?").run(now - 30 * 864e5); }, 5 * 60 * 1000);

server.listen(PORT, () => console.log("NEXT CHAT: http://localhost:" + PORT));
