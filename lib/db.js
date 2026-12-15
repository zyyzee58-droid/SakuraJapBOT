import { neon } from "@neondatabase/serverless";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL belum diatur.");

const sql = neon(databaseUrl);

export async function ensureSchema() {
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      telegram_id BIGINT PRIMARY KEY,
      username TEXT,
      first_name TEXT,
      has_lifetime_access BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS payments (
      id BIGSERIAL PRIMARY KEY,
      telegram_id BIGINT NOT NULL REFERENCES users(telegram_id),
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected')),
      amount INTEGER NOT NULL DEFAULT 40000,
      proof_file_id TEXT,
      proof_type TEXT,
      admin_message_id BIGINT,
      admin_chat_id BIGINT,
      reviewed_by BIGINT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE INDEX IF NOT EXISTS payments_user_status_idx
    ON payments (telegram_id, status)
  `;
}

export async function upsertUser(user) {
  await sql`
    INSERT INTO users (telegram_id, username, first_name)
    VALUES (${String(user.id)}, ${user.username ?? null}, ${user.first_name ?? null})
    ON CONFLICT (telegram_id) DO UPDATE SET
      username = EXCLUDED.username,
      first_name = EXCLUDED.first_name,
      updated_at = NOW()
  `;
}

export async function getAccess(telegramId) {
  const rows = await sql`
    SELECT has_lifetime_access FROM users WHERE telegram_id = ${String(telegramId)}
  `;
  return Boolean(rows[0]?.has_lifetime_access);
}

export async function createPayment(telegramId) {
  const rows = await sql`
    INSERT INTO payments (telegram_id, amount)
    VALUES (${String(telegramId)}, 40000)
    RETURNING id
  `;
  return rows[0].id;
}

export async function getPayment(paymentId) {
  const rows = await sql`
    SELECT p.*, u.username, u.first_name
    FROM payments p
    JOIN users u ON u.telegram_id = p.telegram_id
    WHERE p.id = ${paymentId}
    LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function attachProof(paymentId, fileId, proofType) {
  await sql`
    UPDATE payments
    SET proof_file_id = ${fileId}, proof_type = ${proofType}
    WHERE id = ${paymentId} AND status = 'pending'
  `;
}

export async function approvePayment(paymentId, adminId) {
  const rows = await sql`
    UPDATE payments
    SET status = 'approved', reviewed_by = ${String(adminId)}, reviewed_at = NOW()
    WHERE id = ${paymentId} AND status = 'pending'
    RETURNING telegram_id
  `;
  if (!rows.length) return null;
  await sql`
    UPDATE users SET has_lifetime_access = TRUE, updated_at = NOW()
    WHERE telegram_id = ${String(rows[0].telegram_id)}
  `;
  return String(rows[0].telegram_id);
}

export async function rejectPayment(paymentId, adminId) {
  const rows = await sql`
    UPDATE payments
    SET status = 'rejected', reviewed_by = ${String(adminId)}, reviewed_at = NOW()
    WHERE id = ${paymentId} AND status = 'pending'
    RETURNING telegram_id
  `;
  return rows[0] ? String(rows[0].telegram_id) : null;
}
