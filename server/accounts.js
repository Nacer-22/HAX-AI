import "dotenv/config";
import pg from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";

const { Pool } = pg;
const connectionString = process.env.DATABASE_URL || "";
const jwtSecret = process.env.JWT_SECRET || "";
let pool = null;

export function accountsEnabled() { return Boolean(pool && jwtSecret); }

export async function initAccountStore() {
  if (!connectionString) {
    console.warn("HAX accounts are disabled: DATABASE_URL is not configured.");
    return;
  }
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error("Set JWT_SECRET to a random value of at least 32 characters when DATABASE_URL is configured.");
  }
  pool = new Pool({
    connectionString,
    ssl: /localhost|127\.0\.0\.1/.test(connectionString) ? false : { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
  });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS hax_users (
      id UUID PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS hax_conversations (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES hax_users(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT 'محادثة جديدة',
      messages JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS hax_conversations_user_updated
      ON hax_conversations(user_id, updated_at DESC);
  `);
  console.log("HAX account database initialized.");
}

function issueToken(user) {
  return jwt.sign({ sub: user.id, email: user.email }, jwtSecret, { expiresIn: "30d", issuer: "hax.ai", audience: "hax-android" });
}

function publicUser(user) {
  return { id: user.id, email: user.email, name: user.display_name };
}

function requireStore() {
  if (!accountsEnabled()) {
    const error = new Error("Account service is not configured. Add DATABASE_URL and JWT_SECRET to the server.");
    error.status = 503;
    throw error;
  }
}

export async function registerAccount({ email, password, name }) {
  requireStore();
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const displayName = String(name || "").trim().slice(0, 60);
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) {
    const error = new Error("أدخل بريداً إلكترونياً صحيحاً."); error.status = 400; throw error;
  }
  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    const error = new Error("يجب أن تتكون كلمة المرور من 8 أحرف على الأقل."); error.status = 400; throw error;
  }
  if (displayName.length < 2) {
    const error = new Error("أدخل اسماً لا يقل عن حرفين."); error.status = 400; throw error;
  }
  const hash = await bcrypt.hash(password, 12);
  const user = { id: randomUUID(), email: normalizedEmail, display_name: displayName };
  try {
    await pool.query("INSERT INTO hax_users(id,email,display_name,password_hash) VALUES($1,$2,$3,$4)", [user.id, user.email, user.display_name, hash]);
  } catch (error) {
    if (error.code === "23505") { const duplicate = new Error("هذا البريد مسجل بالفعل."); duplicate.status = 409; throw duplicate; }
    throw error;
  }
  return { token: issueToken(user), user: publicUser(user) };
}

export async function loginAccount({ email, password }) {
  requireStore();
  const normalizedEmail = String(email || "").trim().toLowerCase();
  const result = await pool.query("SELECT id,email,display_name,password_hash FROM hax_users WHERE email=$1", [normalizedEmail]);
  const user = result.rows[0];
  const valid = user && typeof password === "string" && await bcrypt.compare(password, user.password_hash);
  if (!valid) { const error = new Error("البريد الإلكتروني أو كلمة المرور غير صحيحة."); error.status = 401; throw error; }
  return { token: issueToken(user), user: publicUser(user) };
}

export function verifyAccountToken(token) {
  if (!accountsEnabled() || !token) return null;
  try {
    const claims = jwt.verify(token, jwtSecret, { issuer: "hax.ai", audience: "hax-android" });
    return { id: claims.sub, email: claims.email };
  } catch { return null; }
}

export async function findAccount(userId) {
  requireStore();
  const result = await pool.query("SELECT id,email,display_name FROM hax_users WHERE id=$1", [userId]);
  return result.rows[0] ? publicUser(result.rows[0]) : null;
}

export async function listUserConversations(userId) {
  requireStore();
  const result = await pool.query(
    "SELECT id,title,messages,updated_at FROM hax_conversations WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 100",
    [userId]
  );
  return result.rows;
}

export async function saveUserConversation(userId, { id, title, messages }) {
  requireStore();
  const conversationId = id || randomUUID();
  if (!Array.isArray(messages) || messages.length > 200 || messages.some((m) =>
    !m || !["user","assistant"].includes(m.role) || typeof m.content !== "string" || m.content.length > 20000
  )) {
    const error = new Error("صيغة المحادثة غير صالحة."); error.status = 400; throw error;
  }
  const safeTitle = String(title || messages.find((m) => m.role === "user")?.content || "محادثة جديدة").slice(0, 100);
  const result = await pool.query(
    `INSERT INTO hax_conversations(id,user_id,title,messages,updated_at)
     VALUES($1,$2,$3,$4::jsonb,NOW())
     ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,messages=EXCLUDED.messages,updated_at=NOW()
     WHERE hax_conversations.user_id=EXCLUDED.user_id
     RETURNING id,title,messages,updated_at`,
    [conversationId, userId, safeTitle, JSON.stringify(messages)]
  );
  if (!result.rows[0]) { const error = new Error("لا يمكن تعديل هذه المحادثة."); error.status = 404; throw error; }
  return result.rows[0];
}

export async function deleteUserConversation(userId, id) {
  requireStore();
  const result = await pool.query("DELETE FROM hax_conversations WHERE id=$1 AND user_id=$2", [id, userId]);
  return result.rowCount > 0;
}


export function isAdminEmail(email) {
  const allowed = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return Boolean(email && allowed.includes(String(email).trim().toLowerCase()));
}

export async function getAdminOverview() {
  requireStore();
  const [summary, users] = await Promise.all([
    pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM hax_users) AS users_total,
        (SELECT COUNT(*)::int FROM hax_conversations) AS conversations_total,
        (SELECT COUNT(*)::int FROM hax_users WHERE created_at >= NOW() - INTERVAL '7 days') AS users_last_7_days
    `),
    pool.query(`
      SELECT u.id, u.email, u.display_name, u.created_at,
        COUNT(c.id)::int AS conversation_count,
        MAX(c.updated_at) AS last_activity
      FROM hax_users u
      LEFT JOIN hax_conversations c ON c.user_id = u.id
      GROUP BY u.id
      ORDER BY u.created_at DESC
      LIMIT 500
    `)
  ]);
  return {
    stats: summary.rows[0],
    users: users.rows.map((user) => ({
      id: user.id,
      email: user.email,
      name: user.display_name,
      createdAt: user.created_at,
      conversationCount: user.conversation_count,
      lastActivity: user.last_activity
    }))
  };
}
