import express from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import helmet from "helmet";
import bcrypt from "bcryptjs";
import webpush from "web-push";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { pool, initDb } from "./db.js";
import { AiError, CHEAP_MODEL, aiConfigured, aiModelName, aiProviderName, aiSelfTest, chat, chatJson } from "./ai.js";
import { sendVerificationEmail, smtpConfigured } from "./mail.js";
import { OffError, lookupBarcode, offSelfTest, searchProducts } from "./food.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PgStore = connectPgSimple(session);
const port = Number(process.env.PORT || 3000);
const username = process.env.ADMIN_USERNAME || "skryskry";
const isProduction = process.env.NODE_ENV === "production";
const DEFAULT_TZ = process.env.APP_TIMEZONE || "Europe/Warsaw";
const AI_TIMEOUT = 30000;

// SESSION_SECRET from env wins. Without it we no longer crash: a random secret is generated once
// and kept in the database, so sessions survive restarts and redeploys.
async function resolveSessionSecret() {
  const fromEnv = String(process.env.SESSION_SECRET || "").trim();
  if (fromEnv) return fromEnv;
  if (!isProduction) return "development-only-change-this-secret";
  await pool.query("CREATE TABLE IF NOT EXISTS app_config (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  await pool.query("INSERT INTO app_config (key, value) VALUES ('session_secret', $1) ON CONFLICT (key) DO NOTHING", [crypto.randomBytes(48).toString("hex")]);
  const { rows } = await pool.query("SELECT value FROM app_config WHERE key = 'session_secret'");
  console.warn("[UWAGA] Brak SESSION_SECRET w zmiennych środowiskowych — używam losowego sekretu zapisanego w bazie. Możesz ustawić własny SESSION_SECRET w Coolify.");
  return rows[0].value;
}
const sessionSecret = await resolveSessionSecret();

// Wraps async route handlers so rejected promises reach the error middleware instead of crashing Node.
const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Validates :id route params (positive integer) and stores it on req.entryId.
const validId = (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: "Nieprawidłowe ID" });
  req.entryId = id;
  next();
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ENTRY_KINDS = ["weight", "waist", "water", "food", "workout", "note"];
const EDITABLE_KINDS = ["workout", "weight", "waist", "water", "food", "note"];

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "200kb" }));
app.use(session({
  store: new PgStore({ pool, tableName: "session", createTableIfMissing: true }),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: "auto", maxAge: 1000 * 60 * 60 * 24 * 14 }
}));

const auth = (req, res, next) => req.session.userId ? next() : res.status(401).json({ error: "Zaloguj się ponownie." });
// Role is read from the DB on every admin request (a role change takes effect immediately).
const adminOnly = h(async (req, res, next) => {
  if (!req.session.userId) return res.status(401).json({ error: "Zaloguj się ponownie." });
  const r = await pool.query("SELECT role FROM users WHERE id=$1", [req.session.userId]);
  if (r.rows[0]?.role !== "admin") return res.status(403).json({ error: "Brak uprawnień administratora." });
  next();
});

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Zbyt wiele prób logowania. Odczekaj 15 minut i spróbuj ponownie." }
});

function dateInTz(timezone, date = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { timeZone: DEFAULT_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  }
}
function shiftDate(iso, days) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
// Themes — keep in sync with src/lib/themes.js (blue/pink free, rest premium).
const THEME_IDS = ["blue", "pink", "green", "red", "purple", "orange", "teal", "gold", "graphite"];
const FREE_THEMES = new Set(["blue", "pink"]);
async function themeAccess(userId) {
  const r = await pool.query("SELECT role, premium_themes FROM users WHERE id=$1", [userId]);
  return r.rows[0]?.role === "admin" || Boolean(r.rows[0]?.premium_themes);
}

async function getSettings(userId) {
  const result = await pool.query("SELECT settings FROM user_settings WHERE user_id=$1", [userId]);
  return result.rows[0]?.settings || {};
}

app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.get("/api/me", h(async (req, res) => {
  if (!req.session.userId) return res.json({ authenticated: false, username: null, registration: true });
  const r = await pool.query("SELECT username, role, email, email_verified, pending_email, avatar, display_name, premium_themes, premium_food_share FROM users WHERE id=$1", [req.session.userId]);
  if (!r.rowCount) return res.json({ authenticated: false, username: null, registration: true });
  const u = r.rows[0];
  res.json({ authenticated: true, username: u.username, role: u.role || "user", email: u.email || null, email_verified: !!u.email_verified, pending_email: u.pending_email || null, avatar: u.avatar || null, display_name: u.display_name || null, premium_themes: !!u.premium_themes, premium_food_share: u.role === "admin" || !!u.premium_food_share });
}));

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false,
  message: { error: "Zbyt wiele prób rejestracji. Spróbuj ponownie za godzinę." }
});

const startSession = async (req, user) => {
  await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
  req.session.userId = user.id;
  req.session.username = user.username;
  await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
};

const publicUrl = req => (process.env.PUBLIC_URL || "").trim().replace(/\/$/, "") || `${req.protocol}://${req.get("host")}`;

app.post("/api/auth/register", registerLimiter, h(async (req, res) => {
  const parsed = z.object({
    username: z.string().trim().regex(/^[a-zA-Z0-9_.-]{3,30}$/),
    email: z.string().trim().toLowerCase().email().max(200),
    password: z.string().min(8).max(200)
  }).safeParse(req.body);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    const msg = field === "username" ? "Login: 3–30 znaków (litery, cyfry, _ . -)."
      : field === "email" ? "Podaj prawidłowy adres e-mail." : "Hasło musi mieć co najmniej 8 znaków.";
    return res.status(400).json({ error: msg });
  }
  const { username: login, email, password } = parsed.data;
  const taken = await pool.query("SELECT username, LOWER(email) AS email FROM users WHERE LOWER(username)=LOWER($1) OR LOWER(email)=$2", [login, email]);
  if (taken.rowCount) {
    return res.status(409).json({ error: taken.rows.some(r => r.email === email) ? "Ten e-mail jest już zarejestrowany." : "Ten login jest już zajęty." });
  }
  const withMail = smtpConfigured();
  const token = crypto.randomBytes(32).toString("hex");
  const { rows } = await pool.query(
    "INSERT INTO users(username,password_hash,email,email_verified,verification_token,role) VALUES($1,$2,$3,$4,$5,'user') RETURNING id, username",
    [login, await bcrypt.hash(password, 12), email, !withMail, withMail ? token : null]
  );
  const link = `${publicUrl(req)}/api/auth/verify?token=${token}`;
  if (!withMail) {
    console.log(`[REJESTRACJA] ${login}: brak SMTP — konto zweryfikowane od razu (link byłby: ${link})`);
    await startSession(req, rows[0]);
    return res.status(201).json({ ok: true, verified: true, loggedIn: true, message: "Konto utworzone — jesteś zalogowany." });
  }
  try {
    await sendVerificationEmail({ to: email, username: login, link });
  } catch (error) {
    console.error(`[SMTP] nie wysłano maila do ${login}: ${error.message}`);
    await pool.query("DELETE FROM users WHERE id=$1", [rows[0].id]);
    return res.status(502).json({ error: "Nie udało się wysłać maila weryfikacyjnego. Spróbuj ponownie później." });
  }
  res.status(201).json({ ok: true, verified: false, message: "Konto utworzone. Sprawdź e-mail i kliknij link aktywacyjny." });
}));

app.get("/api/auth/verify", h(async (req, res) => {
  const token = String(req.query.token || "");
  const wantsJson = req.query.format === "json" || (req.get("accept") || "").includes("application/json");
  let ok = false;
  if (/^[a-f0-9]{64}$/.test(token)) {
    try {
      // Registration confirms the current e-mail; an e-mail change moves pending_email into email.
      ok = (await pool.query(
        "UPDATE users SET email=COALESCE(pending_email, email), pending_email=NULL, email_verified=TRUE, verification_token=NULL WHERE verification_token=$1 RETURNING id", [token])).rowCount > 0;
    } catch (error) {
      if (error.code !== "23505") throw error; // address taken by someone else in the meantime
      await pool.query("UPDATE users SET pending_email=NULL, verification_token=NULL WHERE verification_token=$1", [token]);
    }
  }
  if (wantsJson) return res.status(ok ? 200 : 400).json(ok ? { ok: true } : { error: "Link jest nieprawidłowy lub został już użyty." });
  res.redirect(ok ? "/?verified=1" : "/?verified=0");
}));

// ---------- admin ----------
app.get("/api/admin/users", adminOnly, h(async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT u.id, u.username, u.email, u.email_verified, u.pending_email, u.role, u.created_at, u.premium_themes, u.premium_food_share,
      (SELECT s.settings->>'theme' FROM user_settings s WHERE s.user_id=u.id) AS theme,
      COUNT(e.id) FILTER (WHERE e.kind='workout')::int AS workouts,
      COUNT(e.id)::int AS entries,
      MAX(e.entry_date) AS last_entry
    FROM users u LEFT JOIN entries e ON e.user_id=u.id
    GROUP BY u.id ORDER BY u.id`);
  res.json(rows);
}));

app.patch("/api/admin/users/:id", adminOnly, validId, h(async (req, res) => {
  const parsed = z.object({ role: z.enum(["user", "admin"]).optional(), email_verified: z.boolean().optional() }).safeParse(req.body);
  if (!parsed.success || (parsed.data.role == null && parsed.data.email_verified == null)) return res.status(400).json({ error: "Nieprawidłowe dane (role: user/admin)." });
  if (req.entryId === req.session.userId && parsed.data.role === "user") return res.status(400).json({ error: "Nie możesz odebrać sobie roli administratora." });
  const r = await pool.query(
    "UPDATE users SET role=COALESCE($1,role), email_verified=COALESCE($2,email_verified) WHERE id=$3 RETURNING id, username, email, email_verified, role",
    [parsed.data.role ?? null, parsed.data.email_verified ?? null, req.entryId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono użytkownika." });
  res.json(r.rows[0]);
}));

app.post("/api/admin/users/:id/resend-verification", adminOnly, validId, h(async (req, res) => {
  const r = await pool.query("SELECT username, email, pending_email FROM users WHERE id=$1", [req.entryId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono użytkownika." });
  const u = r.rows[0];
  const to = u.pending_email || u.email;
  if (!to) return res.status(400).json({ error: "Użytkownik nie ma adresu e-mail." });
  if (!smtpConfigured()) return res.json({ ok: true, noSmtp: true });
  const token = crypto.randomBytes(32).toString("hex"); // /api/auth/verify expects 64 hex chars
  await pool.query("UPDATE users SET verification_token=$1 WHERE id=$2", [token, req.entryId]);
  try {
    await sendVerificationEmail({ to, username: u.username, link: `${publicUrl(req)}/api/auth/verify?token=${token}` });
  } catch (error) {
    console.error(`[SMTP] admin: nie wysłano linku (user ${req.entryId}): ${error.message}`);
    return res.status(502).json({ error: "Nie udało się wysłać maila weryfikacyjnego." });
  }
  res.json({ ok: true });
}));

app.delete("/api/admin/users/:id", adminOnly, validId, h(async (req, res) => {
  if (req.entryId === req.session.userId) return res.status(400).json({ error: "Nie możesz usunąć własnego konta." });
  const r = await pool.query("DELETE FROM users WHERE id=$1", [req.entryId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono użytkownika." });
  res.json({ ok: true });
}));

// ---------- user workout plans ----------
const planSchema = z.object({
  name: z.string().trim().min(1).max(20),
  short: z.string().trim().regex(/^[\p{L}\p{N}]{1,3}$/u),
  items: z.array(z.object({
    exId: z.string().max(60).optional().nullable(),
    name: z.string().trim().min(1).max(120),
    muscle: z.string().max(40).optional().nullable(),
    scheme: z.string().trim().min(1).max(30)
  })).min(1).max(30)
});

app.get("/api/plans", auth, h(async (req, res) => {
  const { rows } = await pool.query("SELECT id, data, created_at FROM user_plans WHERE user_id=$1 ORDER BY id", [req.session.userId]);
  res.json(rows.map(r => ({ id: r.id, ...r.data, createdAt: r.created_at })));
}));

app.post("/api/plans", auth, h(async (req, res) => {
  const parsed = planSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Podaj nazwę planu (max 20 znaków) i wybierz co najmniej jedno ćwiczenie." });
  const count = await pool.query("SELECT COUNT(*)::int AS n FROM user_plans WHERE user_id=$1", [req.session.userId]);
  if (count.rows[0].n >= 10) return res.status(400).json({ error: "Możesz mieć maksymalnie 10 własnych planów." });
  const { rows } = await pool.query("INSERT INTO user_plans(user_id,data) VALUES($1,$2) RETURNING id, data, created_at", [req.session.userId, JSON.stringify(parsed.data)]);
  res.status(201).json({ id: rows[0].id, ...rows[0].data, createdAt: rows[0].created_at });
}));

app.delete("/api/plans/:id", auth, validId, h(async (req, res) => {
  const r = await pool.query("DELETE FROM user_plans WHERE id=$1 AND user_id=$2", [req.entryId, req.session.userId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono planu." });
  res.json({ ok: true });
}));

// ---------- admin: themes of a given user ----------
app.patch("/api/admin/users/:id/theme", adminOnly, validId, h(async (req, res) => {
  const parsed = z.object({ premium_themes: z.boolean().optional(), premium_food_share: z.boolean().optional(), theme: z.enum(THEME_IDS).optional() }).safeParse(req.body);
  if (!parsed.success || (parsed.data.premium_themes == null && parsed.data.premium_food_share == null && !parsed.data.theme)) return res.status(400).json({ error: "Nieprawidłowe dane." });
  const u = await pool.query(
    "UPDATE users SET premium_themes=COALESCE($1, premium_themes), premium_food_share=COALESCE($3, premium_food_share) WHERE id=$2 RETURNING id, premium_themes, premium_food_share",
    [parsed.data.premium_themes ?? null, req.entryId, parsed.data.premium_food_share ?? null]);
  if (!u.rowCount) return res.status(404).json({ error: "Nie znaleziono użytkownika." });
  if (parsed.data.theme) {
    await pool.query(
      `INSERT INTO user_settings(user_id,settings) VALUES($1, jsonb_build_object('theme', $2::text))
       ON CONFLICT(user_id) DO UPDATE SET settings = user_settings.settings || jsonb_build_object('theme', $2::text), updated_at=NOW()`,
      [req.entryId, parsed.data.theme]);
  }
  const s = await pool.query("SELECT settings->>'theme' AS theme FROM user_settings WHERE user_id=$1", [req.entryId]);
  res.json({ id: req.entryId, premium_themes: u.rows[0].premium_themes, premium_food_share: u.rows[0].premium_food_share, theme: s.rows[0]?.theme || null });
}));

// ---------- admin: plans of a given user ----------
const planOut = r => ({ id: r.id, ...r.data, createdAt: r.created_at });
const PLAN_INVALID = "Podaj nazwę planu (max 20 znaków), skrót 1–3 znaki i co najmniej jedno ćwiczenie.";
const adminPlanUser = async (req, res) => {
  const u = await pool.query("SELECT 1 FROM users WHERE id=$1", [req.entryId]);
  if (!u.rowCount) { res.status(404).json({ error: "Nie znaleziono użytkownika." }); return false; }
  return true;
};
const planIdParam = req => { const n = Number(req.params.planId); return Number.isSafeInteger(n) && n > 0 ? n : null; };

app.get("/api/admin/users/:id/plans", adminOnly, validId, h(async (req, res) => {
  if (!(await adminPlanUser(req, res))) return;
  const { rows } = await pool.query("SELECT id, data, created_at FROM user_plans WHERE user_id=$1 ORDER BY id", [req.entryId]);
  res.json(rows.map(planOut));
}));

app.post("/api/admin/users/:id/plans", adminOnly, validId, h(async (req, res) => {
  const parsed = planSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: PLAN_INVALID });
  if (!(await adminPlanUser(req, res))) return;
  const count = await pool.query("SELECT COUNT(*)::int AS n FROM user_plans WHERE user_id=$1", [req.entryId]);
  if (count.rows[0].n >= 10) return res.status(400).json({ error: "Ten użytkownik ma już 10 planów (maksimum)." });
  const { rows } = await pool.query("INSERT INTO user_plans(user_id,data) VALUES($1,$2) RETURNING id, data, created_at", [req.entryId, JSON.stringify(parsed.data)]);
  res.status(201).json(planOut(rows[0]));
}));

app.put("/api/admin/users/:id/plans/:planId", adminOnly, validId, h(async (req, res) => {
  const planId = planIdParam(req);
  if (!planId) return res.status(400).json({ error: "Nieprawidłowy identyfikator planu." });
  const parsed = planSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: PLAN_INVALID });
  const { rows } = await pool.query("UPDATE user_plans SET data=$1 WHERE id=$2 AND user_id=$3 RETURNING id, data, created_at", [JSON.stringify(parsed.data), planId, req.entryId]);
  if (!rows.length) return res.status(404).json({ error: "Nie znaleziono planu tego użytkownika." });
  res.json(planOut(rows[0]));
}));

app.delete("/api/admin/users/:id/plans/:planId", adminOnly, validId, h(async (req, res) => {
  const planId = planIdParam(req);
  if (!planId) return res.status(400).json({ error: "Nieprawidłowy identyfikator planu." });
  const r = await pool.query("DELETE FROM user_plans WHERE id=$1 AND user_id=$2", [planId, req.entryId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono planu tego użytkownika." });
  res.json({ ok: true });
}));

// ---------- share codes ----------
const SHARE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I to avoid confusion
const newShareCode = () => Array.from(crypto.randomBytes(6), b => SHARE_ALPHABET[b % SHARE_ALPHABET.length]).join("");
const shareLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: "draft-7", legacyHeaders: false,
  message: { error: "Zbyt wiele prób. Spróbuj ponownie za kilka minut." }
});
const shareCodeParam = req => String(req.params.code || "").trim().toUpperCase();

const mealNum = z.coerce.number().min(0).max(100000);
const mealShareSchema = z.object({
  name: z.string().trim().min(1).max(100),
  items: z.array(z.object({ name: z.string().trim().min(1).max(160), grams: mealNum.optional().default(0), kcal: mealNum, protein: mealNum.optional().default(0), carbs: mealNum.optional().default(0), fat: mealNum.optional().default(0) })).min(1).max(50)
});
app.post("/api/share", auth, h(async (req, res) => {
  const parsed = z.object({
    type: z.enum(["workout", "plan", "meal"]),
    payload: z.record(z.any()),
    uses_left: z.coerce.number().int().min(1).max(999).optional().nullable(),
    label: z.string().trim().max(100).optional().nullable()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Nieprawidłowe dane do udostępnienia." });
  const { type, payload, label } = parsed.data;
  if (type === "plan" && !planSchema.safeParse(payload).success) return res.status(400).json({ error: "Nieprawidłowy plan." });
  if (type === "workout" && !Array.isArray(payload.exercises)) return res.status(400).json({ error: "Trening nie zawiera ćwiczeń." });
  if (type === "meal") {
    const access = await pool.query("SELECT role, premium_food_share FROM users WHERE id=$1", [req.session.userId]);
    if (!(access.rows[0]?.role === "admin" || access.rows[0]?.premium_food_share)) return res.status(403).json({ error: "Udostępnianie posiłków to funkcja Premium — poproś admina." });
    if (!mealShareSchema.safeParse(payload).success) return res.status(400).json({ error: "Nieprawidłowy posiłek (1–50 pozycji)." });
  }
  if (JSON.stringify(payload).length > 60000) return res.status(413).json({ error: "Za dużo danych do udostępnienia." });
  const usesLeft = parsed.data.uses_left ?? 1;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const { rows } = await pool.query(
        "INSERT INTO share_codes(code,creator_id,type,payload,uses_left,label) VALUES($1,$2,$3,$4,$5,$6) RETURNING id, code",
        [newShareCode(), req.session.userId, type, JSON.stringify(payload), usesLeft, label || null]);
      return res.status(201).json(rows[0]);
    } catch (error) {
      if (error.code !== "23505") throw error; // code collision → try again
    }
  }
  res.status(500).json({ error: "Nie udało się wygenerować kodu. Spróbuj ponownie." });
}));

app.get("/api/share", auth, h(async (req, res) => {
  const { rows } = await pool.query(
    "SELECT id, code, type, label, uses_left, uses_total, created_at FROM share_codes WHERE creator_id=$1 ORDER BY id DESC", [req.session.userId]);
  res.json(rows);
}));

app.get("/api/share/:code", shareLimiter, h(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.type, s.payload, s.label, s.uses_left, COALESCE(u.display_name, u.username) AS creator
     FROM share_codes s LEFT JOIN users u ON u.id=s.creator_id WHERE s.code=$1`, [shareCodeParam(req)]);
  if (!rows.length) return res.status(404).json({ error: "Nie znaleziono takiego kodu." });
  if (rows[0].uses_left === 0) return res.status(410).json({ error: "Kod już wyczerpany." });
  res.json(rows[0]);
}));

app.post("/api/share/:code/redeem", auth, shareLimiter, h(async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query("SELECT id, type, payload, uses_left FROM share_codes WHERE code=$1 FOR UPDATE", [shareCodeParam(req)]);
    if (!rows.length) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Nie znaleziono takiego kodu." }); }
    const s = rows[0];
    if (s.uses_left !== null && s.uses_left <= 0) { await client.query("ROLLBACK"); return res.status(410).json({ error: "Kod już wyczerpany." }); }
    const upd = await client.query(
      "UPDATE share_codes SET uses_left = CASE WHEN uses_left IS NULL THEN NULL ELSE uses_left - 1 END, uses_total = uses_total + 1 WHERE id=$1 RETURNING uses_left",
      [s.id]);
    await client.query("COMMIT");
    res.json({ type: s.type, payload: s.payload, uses_left: upd.rows[0].uses_left });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}));

app.delete("/api/share/:id", auth, validId, h(async (req, res) => {
  const r = await pool.query("DELETE FROM share_codes WHERE id=$1 AND creator_id=$2", [req.entryId, req.session.userId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono kodu." });
  res.json({ ok: true });
}));

// ---------- profile ----------
app.patch("/api/profile", auth, h(async (req, res) => {
  const parsed = z.object({
    display_name: z.string().trim().max(50).optional().nullable(),
    avatar: z.string().max(120000).refine(v => v === "" || v.startsWith("data:image/"), "avatar").optional().nullable()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Nazwa może mieć maks. 50 znaków, a zdjęcie musi być obrazem." });
  const sets = [], vals = [];
  if (parsed.data.display_name !== undefined) { vals.push(parsed.data.display_name || null); sets.push(`display_name=$${vals.length}`); }
  if (parsed.data.avatar !== undefined) { vals.push(parsed.data.avatar || null); sets.push(`avatar=$${vals.length}`); }
  if (!sets.length) return res.status(400).json({ error: "Brak zmian." });
  vals.push(req.session.userId);
  const { rows } = await pool.query(`UPDATE users SET ${sets.join(", ")} WHERE id=$${vals.length} RETURNING avatar, display_name`, vals);
  if (!rows.length) return res.status(401).json({ error: "Zaloguj się ponownie." });
  res.json(rows[0]);
}));

app.post("/api/login", loginLimiter, h(async (req, res) => {
  const parsed = z.object({ username: z.string().trim().min(1).max(80), password: z.string().min(1).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Podaj login i hasło." });
  const result = await pool.query("SELECT id, username, password_hash, email, email_verified FROM users WHERE username=$1", [parsed.data.username]);
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) return res.status(401).json({ error: "Nieprawidłowy login lub hasło." });
  // Accounts created by registration must confirm the e-mail first (legacy accounts have no e-mail).
  if (user.email && !user.email_verified) return res.status(403).json({ error: "Najpierw potwierdź adres e-mail — kliknij link z wiadomości aktywacyjnej." });
  // New session id after login prevents session fixation.
  await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
  req.session.userId = user.id;
  req.session.username = user.username;
  // Persist the session before replying, so the browser receives a usable session cookie.
  await new Promise((resolve, reject) => req.session.save(err => err ? reject(err) : resolve()));
  console.log(`Successful login for user: ${user.username}`);
  res.json({ ok: true, username: user.username });
}));

app.post("/api/logout", h(async (req, res) => {
  const endpoint = z.string().url().safeParse(req.body?.endpoint);
  if (req.session.userId && endpoint.success) {
    await pool.query("DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2", [req.session.userId, endpoint.data]);
  }
  await new Promise(resolve => req.session.destroy(() => resolve()));
  res.clearCookie("connect.sid", { path: "/" });
  res.json({ ok: true });
}));

app.post("/api/change-email", auth, h(async (req, res) => {
  const parsed = z.object({ email: z.string().trim().toLowerCase().email().max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Podaj prawidłowy adres e-mail." });
  const { email } = parsed.data;
  const uid = req.session.userId;
  const taken = await pool.query("SELECT 1 FROM users WHERE id<>$1 AND (LOWER(email)=$2 OR LOWER(pending_email)=$2)", [uid, email]);
  if (taken.rowCount) return res.status(409).json({ error: "Ten e-mail jest już zarejestrowany." });
  const cur = await pool.query("SELECT username, LOWER(email) AS email, email_verified FROM users WHERE id=$1", [uid]);
  if (!cur.rowCount) return res.status(401).json({ error: "Zaloguj się ponownie." });
  const me = cur.rows[0];
  if (me.email === email && me.email_verified) {
    await pool.query("UPDATE users SET pending_email=NULL WHERE id=$1", [uid]);
    return res.json({ ok: true, verified: true, email, message: "To już Twój potwierdzony e-mail." });
  }
  if (!smtpConfigured()) {
    try {
      await pool.query("UPDATE users SET email=$1, email_verified=TRUE, pending_email=NULL, verification_token=NULL WHERE id=$2", [email, uid]);
    } catch (error) {
      if (error.code === "23505") return res.status(409).json({ error: "Ten e-mail jest już zarejestrowany." });
      throw error;
    }
    return res.json({ ok: true, verified: true, email, message: "E-mail zapisany." });
  }
  // With SMTP: keep the current e-mail/verification state until the new address is confirmed.
  const token = crypto.randomBytes(32).toString("hex");
  await pool.query("UPDATE users SET pending_email=$1, verification_token=$2 WHERE id=$3", [email, token, uid]);
  try {
    await sendVerificationEmail({ to: email, username: me.username, link: `${publicUrl(req)}/api/auth/verify?token=${token}` });
  } catch (error) {
    console.error(`[SMTP] nie wysłano maila zmiany e-mail (user ${uid}): ${error.message}`);
    await pool.query("UPDATE users SET pending_email=NULL WHERE id=$1", [uid]);
    return res.status(502).json({ error: "Nie udało się wysłać maila potwierdzającego. Spróbuj ponownie później." });
  }
  res.json({ ok: true, verified: false, pending_email: email, message: `Wysłaliśmy link potwierdzający na ${email}.` });
}));

app.post("/api/change-password", auth, h(async (req, res) => {
  const parsed = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(12).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Nowe hasło musi mieć co najmniej 12 znaków." });
  const u = await pool.query("SELECT password_hash FROM users WHERE id=$1", [req.session.userId]);
  if (!u.rowCount) return res.status(401).json({ error: "Zaloguj się ponownie." });
  if (!(await bcrypt.compare(parsed.data.currentPassword, u.rows[0].password_hash))) return res.status(400).json({ error: "Obecne hasło jest nieprawidłowe." });
  await pool.query("UPDATE users SET password_hash=$1 WHERE id=$2", [await bcrypt.hash(parsed.data.newPassword, 12), req.session.userId]);
  res.json({ ok: true });
}));

const optNum = (min, max) => z.coerce.number().finite().min(min).max(max).optional().nullable();
const settingsSchema = z.object({
  targetWeight: optNum(20, 400),
  startWeight: optNum(20, 400),
  kcalTarget: optNum(500, 10000),
  proteinTarget: optNum(0, 1000),
  carbsTarget: optNum(0, 2000),
  fatTarget: optNum(0, 1000),
  waterTargetMl: optNum(0, 20000),
  theme: z.enum(THEME_IDS).optional().nullable(),
  timezone: z.string().max(64).optional().nullable(),
  remindersEnabled: z.boolean().optional(),
  meals: z.array(z.object({
    id: z.string().max(60),
    label: z.string().max(80),
    time: z.string().regex(/^\d{2}:\d{2}$/),
    enabled: z.boolean().optional()
  }).passthrough()).max(20).optional(),
  // Strength / fitness goals (progress is computed on the client from workouts).
  goals: z.array(z.object({
    id: z.string().max(40),
    exId: z.string().max(60),
    metric: z.enum(["kg", "reps", "seconds"]),
    target: z.number().positive().max(2000),
    title: z.string().max(80),
    createdAt: z.string().max(20).optional()
  })).max(40).optional()
}).passthrough();

app.get("/api/settings", auth, h(async (req, res) => {
  res.json({ settings: await getSettings(req.session.userId) });
}));

app.put("/api/settings", auth, h(async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Nieprawidłowe ustawienia." });
  const settings = parsed.data;
  if (settings.timezone) {
    try { new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone }); }
    catch { return res.status(400).json({ error: "Nieznana strefa czasowa." }); }
  }
  // Premium theme without access → fall back to blue (unless it is the theme already saved, e.g. assigned by admin).
  if (settings.theme && !FREE_THEMES.has(settings.theme) && !(await themeAccess(req.session.userId))) {
    const current = (await getSettings(req.session.userId)).theme;
    if (settings.theme !== current) settings.theme = "blue";
  }
  await pool.query(
    "INSERT INTO user_settings(user_id,settings) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET settings=EXCLUDED.settings, updated_at=NOW()",
    [req.session.userId, JSON.stringify(settings)]
  );
  res.json({ ok: true, settings });
}));

app.get("/api/push/public-key", auth, (_req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY || null });
});

app.get("/api/push/status", auth, h(async (req, res) => {
  const result = await pool.query("SELECT EXISTS(SELECT 1 FROM push_subscriptions WHERE user_id=$1) AS enabled", [req.session.userId]);
  res.json({ enabled: Boolean(result.rows[0]?.enabled) });
}));

app.post("/api/push/subscribe", auth, h(async (req, res) => {
  const parsed = z.object({
    endpoint: z.string().url(),
    keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) })
  }).passthrough().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Nieprawidłowa subskrypcja powiadomień." });
  await pool.query(
    "INSERT INTO push_subscriptions(user_id,endpoint,subscription) VALUES($1,$2,$3) ON CONFLICT(endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,subscription=EXCLUDED.subscription",
    [req.session.userId, parsed.data.endpoint, JSON.stringify(parsed.data)]
  );
  res.json({ ok: true });
}));

app.delete("/api/push/subscribe", auth, h(async (req, res) => {
  const endpoint = z.string().url().safeParse(req.body?.endpoint);
  if (!endpoint.success) return res.status(400).json({ error: "Brak adresu subskrypcji." });
  await pool.query("DELETE FROM push_subscriptions WHERE user_id=$1 AND endpoint=$2", [req.session.userId, endpoint.data]);
  res.json({ ok: true });
}));

// GET /api/entries?from=YYYY-MM-DD&to=YYYY-MM-DD&kind=food
// No filters at all -> last 90 days. With `kind` but no `from` -> full history of that kind.
app.get("/api/entries", auth, h(async (req, res) => {
  const parsed = z.object({
    from: z.string().regex(DATE_RE).optional(),
    to: z.string().regex(DATE_RE).optional(),
    kind: z.enum(ENTRY_KINDS).optional()
  }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Nieprawidłowe filtry (from/to: RRRR-MM-DD, kind: " + ENTRY_KINDS.join(", ") + ")." });
  let { from, to, kind } = parsed.data;
  if (!from && !to && !kind) {
    const settings = await getSettings(req.session.userId);
    from = shiftDate(dateInTz(settings.timezone || DEFAULT_TZ), -90);
  }
  const params = [req.session.userId];
  let sql = "SELECT id, entry_date, kind, data, created_at FROM entries WHERE user_id=$1";
  if (from) { params.push(from); sql += ` AND entry_date >= $${params.length}::date`; }
  if (to) { params.push(to); sql += ` AND entry_date <= $${params.length}::date`; }
  if (kind) { params.push(kind); sql += ` AND kind = $${params.length}`; }
  sql += " ORDER BY entry_date DESC, created_at DESC LIMIT 5000";
  const result = await pool.query(sql, params);
  res.json(result.rows);
}));

// Lightweight lifetime counters used for achievements (independent of the 90-day window).
app.get("/api/stats", auth, h(async (req, res) => {
  const result = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE kind='workout')::int AS workouts,
       COUNT(*) FILTER (WHERE kind='food')::int AS food_entries,
       COUNT(DISTINCT entry_date) FILTER (WHERE kind='food')::int AS food_days,
       COUNT(DISTINCT entry_date) FILTER (WHERE kind='water')::int AS water_days,
       MIN(entry_date) AS first_entry
     FROM entries WHERE user_id=$1`,
    [req.session.userId]
  );
  const r = result.rows[0] || {};
  res.json({ workouts: r.workouts || 0, foodEntries: r.food_entries || 0, foodDays: r.food_days || 0, waterDays: r.water_days || 0, firstEntry: r.first_entry || null });
}));

app.post("/api/entries", auth, h(async (req, res) => {
  const parsed = z.object({
    date: z.string().regex(DATE_RE).optional(),
    kind: z.enum(ENTRY_KINDS),
    data: z.record(z.any())
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Nieprawidłowe dane wpisu." });
  const result = await pool.query(
    "INSERT INTO entries(user_id,entry_date,kind,data) VALUES($1,COALESCE($2::date,CURRENT_DATE),$3,$4) RETURNING id,entry_date,kind,data,created_at",
    [req.session.userId, parsed.data.date || null, parsed.data.kind, JSON.stringify(parsed.data.data)]
  );
  res.status(201).json(result.rows[0]);
}));

app.put("/api/entries/:id", auth, validId, h(async (req, res) => {
  const parsed = z.object({
    date: z.string().regex(DATE_RE).optional(),
    data: z.record(z.any())
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Nieprawidłowe dane wpisu." });
  const result = await pool.query(
    "UPDATE entries SET entry_date=COALESCE($1::date,entry_date), data=$2 WHERE id=$3 AND user_id=$4 AND kind = ANY($5::text[]) RETURNING id,entry_date,kind,data,created_at",
    [parsed.data.date || null, JSON.stringify(parsed.data.data), req.entryId, req.session.userId, EDITABLE_KINDS]
  );
  if (!result.rowCount) return res.status(404).json({ error: "Nie znaleziono wpisu do edycji." });
  res.json(result.rows[0]);
}));

app.delete("/api/entries/:id", auth, validId, h(async (req, res) => {
  const result = await pool.query("DELETE FROM entries WHERE id=$1 AND user_id=$2", [req.entryId, req.session.userId]);
  if (!result.rowCount) return res.status(404).json({ error: "Nie znaleziono wpisu." });
  res.json({ ok: true });
}));

app.get("/api/export", auth, h(async (req, res) => {
  const [result, settings] = await Promise.all([
    pool.query("SELECT entry_date,kind,data,created_at FROM entries WHERE user_id=$1 ORDER BY entry_date", [req.session.userId]),
    getSettings(req.session.userId)
  ]);
  res.setHeader("Content-Disposition", "attachment; filename=skryskry-fitness-backup.json");
  res.json({ exportedAt: new Date().toISOString(), username: req.session.username, settings, entries: result.rows });
}));

const foodLimiter = rateLimit({
  windowMs: 60 * 1000, limit: 40, standardHeaders: "draft-7", legacyHeaders: false,
  keyGenerator: (req, res) => req.session.userId ? "u" + req.session.userId : ipKeyGenerator(req.ip),
  message: { error: "Za dużo wyszukiwań w krótkim czasie. Odczekaj chwilę." }
});
const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, limit: 60, standardHeaders: "draft-7", legacyHeaders: false,
  keyGenerator: (req, res) => req.session.userId ? "u" + req.session.userId : ipKeyGenerator(req.ip),
  message: { error: "Wykorzystano limit zapytań AI na tę godzinę. Spróbuj później." }
});

app.get("/api/food/barcode/:code", auth, foodLimiter, h(async (req, res) => {
  try {
    const result = await lookupBarcode(req.params.code);
    if (!result.product) {
      return res.json({ product: null, code: result.code, message: `Produktu o kodzie ${result.code} nie ma w bazach Open Food Facts ani USDA. Wpisz nazwę i oszacuj wartości przez AI albo dodaj je ręcznie z etykiety.` });
    }
    res.json({ ...result, source: result.product.source || "Open Food Facts" });
  } catch (error) {
    if (error instanceof OffError && error.status === 400) return res.status(400).json({ error: error.message });
    console.error(`[OFF] skan ${req.params.code} nieudany: ${error.message}`);
    res.status(502).json({ code: String(req.params.code).replace(/\D/g, ""), offline: true, error: "Nie udało się połączyć z bazą produktów Open Food Facts (to problem po ich stronie lub z połączeniem serwera). Możesz wpisać nazwę produktu i oszacować wartości przez AI albo przepisać je z etykiety." });
  }
}));

app.get("/api/food/search", auth, foodLimiter, h(async (req, res) => {
  const parsed = z.string().trim().min(2).max(100).safeParse(String(req.query.q || ""));
  if (!parsed.success) return res.status(400).json({ error: "Wpisz co najmniej 2 znaki." });
  res.json(await searchProducts(parsed.data));
}));

// AI status; ?test=1 also sends a tiny test prompt. Never exposes the key.
app.get("/api/ai/status", auth, aiLimiter, h(async (req, res) => {
  if (req.query.test) return res.json(await aiSelfTest());
  res.json({ enabled: aiConfigured(), provider: aiProviderName(), model: aiModelName() });
}));

// One-click diagnostics for the Food page: AI + product database.
app.get("/api/diagnostics", auth, aiLimiter, h(async (_req, res) => {
  const [ai, food] = await Promise.all([aiSelfTest(), offSelfTest()]);
  console.log(`[DIAG] AI: ${ai.ok ? "OK" : ai.reason + " – " + ai.message} | OFF: ${food.ok ? "OK" : food.message}`);
  res.json({ ai, food, checkedAt: new Date().toISOString() });
}));

const FOOD_AI_PROMPT = `Jesteś dietetykiem. Szacujesz wartości odżywcze jedzenia opisanego po polsku, według typowych polskich produktów i przepisów (dane typu tabele IŻŻ/USDA).
Zwróć WYŁĄCZNIE obiekt JSON:
{"name": "krótka nazwa po polsku", "grams": liczba (masa całej porcji w g/ml), "kcal": liczba, "protein": liczba, "carbs": liczba, "fat": liczba,
 "per100": {"kcal": liczba, "protein": liczba, "carbs": liczba, "fat": liczba},
 "items": [{"name": "składnik", "grams": liczba, "kcal": liczba}],
 "confidence": "wysoka" | "średnia" | "niska", "note": "1 zdanie po polsku"}
Zasady: kcal/protein/carbs/fat dotyczą CAŁEJ porcji. Jeśli podano gramaturę – użyj jej. Jeśli opis zawiera sztuki (np. "2 jajka", "kromka chleba") – przelicz na typowe gramy. Jeśli brak ilości – przyjmij typową porcję.
Makro muszą być spójne z kaloriami (4/4/9 kcal na g). Liczby z max. 1 miejscem po przecinku.`;

const aiFoodSchema = z.object({
  name: z.string().min(1).max(160).catch("Danie"),
  grams: z.coerce.number().finite().min(1).max(5000),
  kcal: z.coerce.number().finite().min(0).max(10000),
  protein: z.coerce.number().finite().min(0).max(1000),
  carbs: z.coerce.number().finite().min(0).max(2000),
  fat: z.coerce.number().finite().min(0).max(1000),
  items: z.array(z.object({ name: z.string().max(120), grams: z.coerce.number().catch(0), kcal: z.coerce.number().catch(0) })).max(20).catch([]),
  confidence: z.string().max(20).catch("średnia"),
  note: z.string().max(300).catch("")
}).passthrough();

app.post("/api/ai/food-estimate", auth, aiLimiter, h(async (req, res) => {
  const parsed = z.object({
    name: z.string().trim().min(2).max(300),
    grams: z.coerce.number().finite().min(1).max(5000).optional().nullable()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Opisz, co jesz (min. 2 znaki), np. „2 jajka sadzone i kromka chleba”." });
  const { name, grams } = parsed.data;
  try {
    const raw = await chatJson({
      temperature: 0.2,
      messages: [
        { role: "system", content: FOOD_AI_PROMPT },
        { role: "user", content: `Opis: ${name}${grams ? `\nMasa całej porcji: ${grams} g` : "\nGramatura: nie podano (oszacuj typową porcję lub przelicz sztuki)."}` }
      ]
    });
    const est = aiFoodSchema.safeParse(raw);
    if (!est.success) return res.status(502).json({ error: "AI zwróciło nieprawidłowe wartości. Spróbuj opisać danie dokładniej." });
    const e = est.data;
    const g = grams || e.grams;
    // If the user gave grams but the model scaled differently, rescale to the requested mass.
    const f = grams && e.grams ? grams / e.grams : 1;
    const r = v => Math.round(v * f * 10) / 10;
    res.json({
      name: e.name, grams: Math.round(g), kcal: Math.round(e.kcal * f), protein: r(e.protein), carbs: r(e.carbs), fat: r(e.fat),
      items: e.items, confidence: e.confidence,
      note: (e.note || "Wartości są szacunkiem AI.") + " (Abacus.AI)",
      provider: aiProviderName()
    });
  } catch (error) {
    if (error instanceof AiError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
}));

const MEAL_IDEA_PROMPT = `Jesteś praktycznym dietetykiem i kucharzem. Układasz realistyczne posiłki z produktów, które użytkownik ma w domu.
Zasady: używaj TYLKO podanych składników (wolno dodać sól, pieprz, przyprawy i wodę). Podawaj dokładne ilości w gramach/ml, zaokrąglone do pełnych 5 g (bez ułamków poniżej 10 g) i realistyczne sztuki (np. "2 jajka (120 g)", nigdy "0,3 jajka").
Trzymaj się celu kalorycznego z tolerancją ±10%. Makro musi być spójne z kaloriami (4/4/9 kcal na g). Odpowiadaj po polsku.
Zwróć WYŁĄCZNIE obiekt JSON:
{"meals": [{"name": "nazwa posiłku", "description": "1–2 zdania: jak przygotować", "ingredients": [{"name": "składnik", "amount": "np. 2 szt. (120 g)", "grams": liczba, "kcal": liczba}],
 "kcal": liczba, "protein": liczba, "carbs": liczba, "fat": liczba}]}
Zaproponuj 1 lub 2 posiłki (każdy osobno spełnia cel kaloryczny).`;

const mealIdeaSchema = z.object({
  meals: z.array(z.object({
    name: z.string().min(1).max(120).catch("Posiłek"),
    description: z.string().max(500).catch(""),
    ingredients: z.array(z.object({
      name: z.string().max(120).catch("składnik"),
      amount: z.string().max(60).catch(""),
      grams: z.coerce.number().finite().min(0).max(3000).catch(0),
      kcal: z.coerce.number().finite().min(0).max(5000).catch(0)
    })).max(20).catch([]),
    kcal: z.coerce.number().finite().min(0).max(10000),
    protein: z.coerce.number().finite().min(0).max(1000).catch(0),
    carbs: z.coerce.number().finite().min(0).max(2000).catch(0),
    fat: z.coerce.number().finite().min(0).max(1000).catch(0)
  })).min(1).max(3)
});

app.post("/api/food/meal-idea", auth, aiLimiter, h(async (req, res) => {
  const parsed = z.object({
    kcal: z.coerce.number().int().min(100).max(3000),
    ingredients: z.array(z.string().trim().min(1).max(80)).min(1).max(100)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Wybierz co najmniej jeden produkt i podaj cel kcal (100–3000)." });
  const { kcal, ingredients } = parsed.data;
  try {
    const raw = await chatJson({
      temperature: 0.6,
      messages: [
        { role: "system", content: MEAL_IDEA_PROMPT },
        { role: "user", content: `Składniki, które mam: ${ingredients.join(", ")}.\nCel kaloryczny: ${kcal} kcal.` }
      ]
    }, { model: CHEAP_MODEL, timeout: 40000 });
    const out = mealIdeaSchema.safeParse(raw);
    if (!out.success) return res.status(502).json({ error: "AI zwróciło nieprawidłową propozycję. Spróbuj ponownie." });
    const r1 = v => Math.round(v * 10) / 10;
    res.json({
      meals: out.data.meals.map(m => ({ ...m, kcal: Math.round(m.kcal), protein: r1(m.protein), carbs: r1(m.carbs), fat: r1(m.fat),
        grams: Math.round(m.ingredients.reduce((s, i) => s + (i.grams || 0), 0)) })),
      model: CHEAP_MODEL
    });
  } catch (error) {
    if (error instanceof AiError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
}));

// Builds the 7-day coaching report from the database (the client cannot inject arbitrary prompt text).
async function buildCoachReport(userId) {
  const settings = await getSettings(userId);
  const today = dateInTz(settings.timezone || DEFAULT_TZ);
  const from = shiftDate(today, -6);
  const { rows } = await pool.query(
    "SELECT entry_date, kind, data FROM entries WHERE user_id=$1 AND entry_date BETWEEN $2::date AND $3::date ORDER BY entry_date",
    [userId, from, today]
  );
  const lastWeight = await pool.query(
    "SELECT entry_date, data FROM entries WHERE user_id=$1 AND kind='weight' ORDER BY entry_date DESC, created_at DESC LIMIT 1", [userId]
  );
  const days = {};
  for (let i = 0; i < 7; i++) days[shiftDate(from, i)] = { kcal: 0, protein: 0, carbs: 0, fat: 0, water: 0, meals: 0, workouts: [], weight: null };
  for (const row of rows) {
    const d = days[row.entry_date]; if (!d) continue;
    const data = row.data || {};
    if (row.kind === "food") { d.kcal += Number(data.kcal) || 0; d.protein += Number(data.protein) || 0; d.carbs += Number(data.carbs) || 0; d.fat += Number(data.fat) || 0; d.meals++; }
    if (row.kind === "water") d.water += Number(data.ml) || 0;
    if (row.kind === "weight" && data.kg) d.weight = Number(data.kg);
    if (row.kind === "workout") {
      const done = (data.exercises || []).reduce((s, e) => s + (e.sets || []).filter(x => x.done).length, 0);
      d.workouts.push(`${data.name || data.plan || "Trening"} (${done} serii)`);
    }
  }
  const lines = [
    `Raport tygodniowy (${from} – ${today}).`,
    `Cele: kalorie ${settings.kcalTarget || "brak"} kcal, białko ${settings.proteinTarget || "brak"} g, woda ${settings.waterTargetMl || "brak"} ml, waga docelowa ${settings.targetWeight || "brak"} kg, waga startowa ${settings.startWeight || "brak"} kg.`,
    `Ostatnia waga: ${lastWeight.rows[0] ? lastWeight.rows[0].data?.kg + " kg (" + lastWeight.rows[0].entry_date + ")" : "brak pomiaru"}.`
  ];
  for (const [date, d] of Object.entries(days)) {
    lines.push(`${date}: ${Math.round(d.kcal)} kcal, B ${Math.round(d.protein)} g, W ${Math.round(d.carbs)} g, T ${Math.round(d.fat)} g, wpisów jedzenia ${d.meals}, woda ${d.water} ml` +
      (d.weight ? `, waga ${d.weight} kg` : "") + (d.workouts.length ? `, trening: ${d.workouts.join("; ")}` : ", brak treningu"));
  }
  return lines.join("\n");
}

app.post("/api/ai/coach", auth, aiLimiter, h(async (req, res) => {
  const report = await buildCoachReport(req.session.userId);
  try {
    const analysis = await chat({
      temperature: 0.5,
      messages: [
        { role: "system", content: "Jesteś rozsądnym trenerem i edukatorem żywieniowym. Odpowiadaj po polsku, bez zawstydzania, bez skrajnych diet. Uwzględnij regenerację, ból i bezpieczeństwo. Podaj mocne strony, obszary do poprawy i trzy konkretne kroki. Pisz zwięźle, używaj krótkich akapitów i list." },
        { role: "user", content: report }
      ]
    }, { timeout: 45000 });
    res.json({ analysis, report });
  } catch (error) {
    if (error instanceof AiError) return res.status(error.status).json({ error: error.message });
    throw error;
  }
}));

// ---- Suplementy, własne produkty, przepisy ----
const timeStr = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Godzina w formacie HH:MM");
const supplementSchema = z.object({
  name: z.string().trim().min(1, "Podaj nazwę suplementu").max(120),
  dose: z.string().trim().max(60).optional().nullable(),
  unit: z.string().trim().max(20).optional().nullable(),
  reminder_times: z.array(timeStr).max(12).optional().default([]),
  notes: z.string().trim().max(1000).optional().nullable(),
  active: z.boolean().optional().default(true)
});
const zErr = parsed => parsed.error.issues[0]?.message || "Niepoprawne dane.";
const uniqTimes = list => [...new Set(list || [])].sort();

// "Today" follows the user's timezone; dose without a time is stored as '' (NULL would break UNIQUE dedupe).
const userToday = async userId => dateInTz((await getSettings(userId)).timezone || DEFAULT_TZ);
app.get("/api/supplements", auth, h(async (req, res) => {
  const r = await pool.query(
    `SELECT s.*, COALESCE((SELECT array_agg(COALESCE(t.taken_time,'')) FROM supplement_taken_log t
       WHERE t.supplement_id=s.id AND t.user_id=s.user_id AND t.taken_date=$2::date), ARRAY[]::text[]) AS taken_today
     FROM supplements s WHERE s.user_id=$1 ORDER BY s.created_at`,
    [req.session.userId, await userToday(req.session.userId)]
  );
  res.json({ supplements: r.rows });
}));
const takeTime = body => { const t = body?.time; return typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : ""; };
app.post("/api/supplements/:id/take", auth, validId, h(async (req, res) => {
  const r = await pool.query(
    "INSERT INTO supplement_taken_log(user_id,supplement_id,taken_date,taken_time) SELECT $1,id,$3::date,$4 FROM supplements WHERE id=$2 AND user_id=$1 ON CONFLICT DO NOTHING",
    [req.session.userId, req.entryId, await userToday(req.session.userId), takeTime(req.body)]
  );
  res.json({ ok: true, inserted: r.rowCount });
}));
app.delete("/api/supplements/:id/take", auth, validId, h(async (req, res) => {
  await pool.query(
    "DELETE FROM supplement_taken_log WHERE user_id=$1 AND supplement_id=$2 AND taken_date=$3::date AND COALESCE(taken_time,'')=$4",
    [req.session.userId, req.entryId, await userToday(req.session.userId), takeTime(req.body)]
  );
  res.json({ ok: true });
}));
app.post("/api/supplements", auth, h(async (req, res) => {
  const p = supplementSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: zErr(p) });
  const d = p.data;
  const r = await pool.query(
    "INSERT INTO supplements(user_id,name,dose,unit,reminder_times,notes,active) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
    [req.session.userId, d.name, d.dose || null, d.unit || "g", uniqTimes(d.reminder_times), d.notes || null, d.active]
  );
  res.status(201).json({ supplement: r.rows[0] });
}));
app.put("/api/supplements/:id", auth, validId, h(async (req, res) => {
  const p = supplementSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: zErr(p) });
  const d = p.data;
  const r = await pool.query(
    "UPDATE supplements SET name=$3,dose=$4,unit=$5,reminder_times=$6,notes=$7,active=$8 WHERE id=$1 AND user_id=$2 RETURNING *",
    [req.entryId, req.session.userId, d.name, d.dose || null, d.unit || "g", uniqTimes(d.reminder_times), d.notes || null, d.active]
  );
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono suplementu." });
  res.json({ supplement: r.rows[0] });
}));
app.delete("/api/supplements/:id", auth, validId, h(async (req, res) => {
  const r = await pool.query("DELETE FROM supplements WHERE id=$1 AND user_id=$2", [req.entryId, req.session.userId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono suplementu." });
  res.json({ ok: true });
}));

const macro = z.coerce.number().min(0).max(100000).optional().nullable();
const userFoodSchema = z.object({
  name: z.string().trim().min(1, "Podaj nazwę produktu").max(160),
  kcal_per_100g: z.coerce.number().min(0, "Kalorie nie mogą być ujemne").max(1000),
  protein_per_100g: macro, carbs_per_100g: macro, fat_per_100g: macro,
  default_portion: z.coerce.number().int().min(1).max(5000).optional().default(100),
  ean: z.string().regex(/^\d{8,14}$/).optional().nullable()
});
app.get("/api/user-foods", auth, h(async (req, res) => {
  const r = await pool.query("SELECT * FROM user_foods WHERE user_id=$1 ORDER BY name", [req.session.userId]);
  res.json({ foods: r.rows });
}));
app.post("/api/user-foods", auth, h(async (req, res) => {
  const p = userFoodSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: zErr(p) });
  const d = p.data;
  const r = await pool.query(
    "INSERT INTO user_foods(user_id,name,kcal_per_100g,protein_per_100g,carbs_per_100g,fat_per_100g,default_portion,ean) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
    [req.session.userId, d.name, d.kcal_per_100g, d.protein_per_100g ?? 0, d.carbs_per_100g ?? 0, d.fat_per_100g ?? 0, d.default_portion, d.ean || null]
  );
  res.status(201).json({ food: r.rows[0] });
}));
app.delete("/api/user-foods/:id", auth, validId, h(async (req, res) => {
  const r = await pool.query("DELETE FROM user_foods WHERE id=$1 AND user_id=$2", [req.entryId, req.session.userId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono produktu." });
  res.json({ ok: true });
}));

const recipeSchema = z.object({
  name: z.string().trim().min(1, "Podaj nazwę przepisu").max(160),
  description: z.string().trim().max(2000).optional().nullable(),
  servings: z.coerce.number().int().min(1).max(100).optional().default(1),
  kcal_per_serving: z.coerce.number().min(0).max(20000),
  protein_per_serving: macro, carbs_per_serving: macro, fat_per_serving: macro,
  ingredients: z.array(z.object({ name: z.string().trim().min(1).max(160), amount: z.string().trim().max(40).optional().default(""), unit: z.string().trim().max(20).optional().default("") })).max(60).optional().default([])
});
const recipeRow = r => { let ingredients = []; try { ingredients = JSON.parse(r.ingredients || "[]"); } catch { /* legacy text */ } return { ...r, ingredients }; };
const recipeParams = (d) => [d.name, d.description || null, d.servings, d.kcal_per_serving, d.protein_per_serving ?? 0, d.carbs_per_serving ?? 0, d.fat_per_serving ?? 0, JSON.stringify(d.ingredients)];
app.get("/api/recipes", auth, h(async (req, res) => {
  const r = await pool.query("SELECT * FROM recipes WHERE user_id=$1 ORDER BY created_at DESC", [req.session.userId]);
  res.json({ recipes: r.rows.map(recipeRow) });
}));
app.post("/api/recipes", auth, h(async (req, res) => {
  const p = recipeSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: zErr(p) });
  const r = await pool.query(
    "INSERT INTO recipes(user_id,name,description,servings,kcal_per_serving,protein_per_serving,carbs_per_serving,fat_per_serving,ingredients) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",
    [req.session.userId, ...recipeParams(p.data)]
  );
  res.status(201).json({ recipe: recipeRow(r.rows[0]) });
}));
app.put("/api/recipes/:id", auth, validId, h(async (req, res) => {
  const p = recipeSchema.safeParse(req.body);
  if (!p.success) return res.status(400).json({ error: zErr(p) });
  const r = await pool.query(
    "UPDATE recipes SET name=$3,description=$4,servings=$5,kcal_per_serving=$6,protein_per_serving=$7,carbs_per_serving=$8,fat_per_serving=$9,ingredients=$10 WHERE id=$1 AND user_id=$2 RETURNING *",
    [req.entryId, req.session.userId, ...recipeParams(p.data)]
  );
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono przepisu." });
  res.json({ recipe: recipeRow(r.rows[0]) });
}));
app.delete("/api/recipes/:id", auth, validId, h(async (req, res) => {
  const r = await pool.query("DELETE FROM recipes WHERE id=$1 AND user_id=$2", [req.entryId, req.session.userId]);
  if (!r.rowCount) return res.status(404).json({ error: "Nie znaleziono przepisu." });
  res.json({ ok: true });
}));

// Unknown API routes return JSON 404 (instead of the SPA's index.html).
app.use("/api", (_req, res) => res.status(404).json({ error: "Nie znaleziono zasobu API." }));

app.use(express.static(path.join(__dirname, "../dist")));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "../dist/index.html")));

// Global error handler – must be registered after all routes.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Nieprawidłowy format danych (JSON)." });
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "Przesłane dane są zbyt duże." });
  console.error("[ERROR]", req.method, req.originalUrl, err?.stack || err?.message || err);
  if (res.headersSent) return;
  res.status(500).json({ error: "Błąd serwera. Spróbuj ponownie." });
});

await initDb();
const adminPassword = process.env.ADMIN_PASSWORD;
if (!adminPassword || adminPassword.length < 12 || adminPassword === "USTAW_TUTAJ_SILNE_HASLO") {
  console.warn("UWAGA: ustaw ADMIN_PASSWORD (min. 12 znaków) w .env. Konto nie zostanie utworzone bez bezpiecznego hasła.");
} else {
  const existing = await pool.query("SELECT id FROM users WHERE username=$1", [username]);
  if (!existing.rowCount) await pool.query("INSERT INTO users(username,password_hash) VALUES($1,$2)", [username, await bcrypt.hash(adminPassword, 12)]);
}
// The main account (ADMIN_USERNAME, default skryskry) is always an administrator.
await pool.query("UPDATE users SET role='admin' WHERE username=$1 AND role <> 'admin'", [username]);

const girlfriendPassword = process.env.KIELTYCZKA_PASSWORD;
if (!girlfriendPassword || girlfriendPassword.length < 12) {
  console.warn("UWAGA: ustaw KIELTYCZKA_PASSWORD (min. 12 znaków), aby utworzyć konto kieltyczka.");
} else {
  const existingGirlfriend = await pool.query("SELECT id FROM users WHERE username=$1", ["kieltyczka"]);
  if (!existingGirlfriend.rowCount) {
    await pool.query("INSERT INTO users(username,password_hash) VALUES($1,$2)", ["kieltyczka", await bcrypt.hash(girlfriendPassword, 12)]);
    console.log("Created separate fitness profile: kieltyczka");
  } else {
    console.log("Fitness profile kieltyczka already exists; password was not changed.");
  }
}

const vapidPublicKey = process.env.VAPID_PUBLIC_KEY;
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY;
const vapidSubject = process.env.VAPID_SUBJECT || "mailto:admin@skryskry.pl";
const pushConfigured = Boolean(vapidPublicKey && vapidPrivateKey);
if (pushConfigured) webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

const REMINDER_WINDOW_MIN = 10;
function nowParts(timezone) {
  let tz = timezone || DEFAULT_TZ;
  try { new Intl.DateTimeFormat("en-GB", { timeZone: tz }); } catch { tz = DEFAULT_TZ; }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date()).reduce((acc, p) => (acc[p.type] = p.value, acc), {});
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
const toMinutes = t => { const [hh, mm] = String(t || "").split(":").map(Number); return Number.isFinite(hh) && Number.isFinite(mm) ? hh * 60 + mm : NaN; };

let reminderTickRunning = false;
async function sendScheduledMealReminders() {
  if (!pushConfigured || reminderTickRunning) return;
  reminderTickRunning = true;
  try {
    const result = await pool.query(
      "SELECT s.user_id,s.settings,array_agg(p.subscription) AS subscriptions FROM user_settings s JOIN push_subscriptions p ON p.user_id=s.user_id GROUP BY s.user_id,s.settings"
    );
    for (const row of result.rows) {
      const settings = row.settings || {};
      if (settings.remindersEnabled === false) continue;
      const { date, minutes } = nowParts(settings.timezone);
      // A 10-minute window tolerates missed ticks (restarts, slow DB) – the claim table prevents duplicates.
      const meal = (settings.meals || []).find(m => {
        if (m.enabled === false) return false;
        const diff = minutes - toMinutes(m.time);
        return diff >= 0 && diff < REMINDER_WINDOW_MIN;
      });
      if (!meal) continue;
      const claimed = await pool.query(
        "INSERT INTO push_reminders_sent(user_id,reminder_date,reminder_time) VALUES($1,$2::date,$3) ON CONFLICT DO NOTHING RETURNING user_id",
        [row.user_id, date, meal.time]
      );
      if (!claimed.rowCount) continue;
      const payload = JSON.stringify({
        title: "Czas na posiłek 🍽️",
        body: "Możesz już zjeść: " + String(meal.label || "zaplanowany posiłek") + ". Bez presji — potraktuj to jako przypomnienie.",
        url: "/?page=food"
      });
      for (const subscription of row.subscriptions || []) {
        try { await webpush.sendNotification(subscription, payload); }
        catch (error) {
          if (error.statusCode === 404 || error.statusCode === 410) {
            await pool.query("DELETE FROM push_subscriptions WHERE endpoint=$1", [subscription.endpoint]);
          } else console.error("Meal push error", error.message);
        }
      }
    }
  } catch (error) { console.error("Meal reminder scheduler error", error); }
  finally { reminderTickRunning = false; }
}

async function cleanupReminderLog() {
  try {
    const r = await pool.query("DELETE FROM push_reminders_sent WHERE reminder_date < CURRENT_DATE - INTERVAL '7 days'");
    if (r.rowCount) console.log(`Usunięto ${r.rowCount} starych wpisów przypomnień.`);
  } catch (error) { console.error("Reminder cleanup error", error.message); }
}

setInterval(sendScheduledMealReminders, 60 * 1000);
setTimeout(sendScheduledMealReminders, 5000);
setInterval(cleanupReminderLog, 24 * 60 * 60 * 1000);

// Supplement reminders: every minute, match HH:MM in the user's timezone; claim table prevents duplicates.
let supplementTickRunning = false;
async function sendSupplementReminders() {
  if (!pushConfigured || supplementTickRunning) return;
  supplementTickRunning = true;
  try {
    const result = await pool.query(
      `SELECT sp.id,sp.user_id,sp.name,sp.dose,sp.unit,sp.reminder_times,st.settings,
              (SELECT array_agg(p.subscription) FROM push_subscriptions p WHERE p.user_id=sp.user_id) AS subscriptions
       FROM supplements sp LEFT JOIN user_settings st ON st.user_id=sp.user_id
       WHERE sp.active IS TRUE AND cardinality(sp.reminder_times) > 0
         AND EXISTS(SELECT 1 FROM push_subscriptions p WHERE p.user_id=sp.user_id)`
    );
    for (const row of result.rows) {
      const { date, minutes } = nowParts(row.settings?.timezone);
      // 3-minute tolerance covers a skipped tick; claim table keeps it to one push per time per day.
      const time = (row.reminder_times || []).find(t => { const diff = minutes - toMinutes(t); return diff >= 0 && diff < 3; });
      if (!time) continue;
      const taken = await pool.query(
        "SELECT 1 FROM supplement_taken_log WHERE supplement_id=$1 AND taken_date=$2::date AND taken_time=$3 LIMIT 1", [row.id, date, time]
      );
      if (taken.rowCount) continue;
      const claimed = await pool.query(
        "INSERT INTO supplement_reminders_sent(supplement_id,reminder_date,reminder_time) VALUES($1,$2::date,$3) ON CONFLICT DO NOTHING RETURNING supplement_id",
        [row.id, date, time]
      );
      if (!claimed.rowCount) continue;
      const doseText = row.dose ? `${row.dose}${row.unit ? " " + row.unit : ""}` : "";
      const payload = JSON.stringify({
        type: "supplement_reminder",
        title: `💊 Czas na: ${row.name}`,
        body: doseText ? `${row.name} — ${doseText}` : row.name,
        url: "/?page=supplements"
      });
      for (const subscription of row.subscriptions || []) {
        try { await webpush.sendNotification(subscription, payload); }
        catch (error) {
          if (error.statusCode === 404 || error.statusCode === 410) {
            await pool.query("DELETE FROM push_subscriptions WHERE endpoint=$1", [subscription.endpoint]);
          } else console.error("Supplement push error", error.message);
        }
      }
    }
    if (new Date().getMinutes() === 0) await pool.query("DELETE FROM supplement_reminders_sent WHERE reminder_date < CURRENT_DATE - INTERVAL '3 days'");
  } catch (error) { console.error("Supplement reminder scheduler error", error); }
  finally { supplementTickRunning = false; }
}
setInterval(sendSupplementReminders, 60 * 1000);
setTimeout(sendSupplementReminders, 8000);
setTimeout(cleanupReminderLog, 15000);

process.on("unhandledRejection", reason => console.error("[UNHANDLED REJECTION]", reason));

app.listen(port, "0.0.0.0", () => {
  console.log(`SkrySkry Fitness działa na porcie ${port}`);
  console.log(aiConfigured() ? `[AI] włączone: ${aiProviderName()}, model ${aiModelName()}` : "[AI] WYŁĄCZONE – brak zmiennej ABACUS_API_KEY (funkcje AI na stronie Jedzenie nie zadziałają)");
});
