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
      start_count INTEGER NOT NULL DEFAULT 0,
      has_lifetime_access BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS start_count INTEGER NOT NULL DEFAULT 0`;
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
  await sql`
    CREATE TABLE IF NOT EXISTS support_sessions (
      telegram_id BIGINT PRIMARY KEY REFERENCES users(telegram_id) ON DELETE CASCADE,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS support_messages (
      admin_message_id BIGINT PRIMARY KEY,
      user_telegram_id BIGINT NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS admin_reply_sessions (
      admin_telegram_id BIGINT PRIMARY KEY,
      user_telegram_id BIGINT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS admin_promo_sessions (
      admin_telegram_id BIGINT PRIMARY KEY,
      mode TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
}

export async function upsertUser(user) {
  await sql`
    INSERT INTO users (telegram_id, username, first_name, start_count)
    VALUES (${String(user.id)}, ${user.username ?? null}, ${user.first_name ?? null}, 1)
    ON CONFLICT (telegram_id) DO UPDATE SET
      username = EXCLUDED.username,
      first_name = EXCLUDED.first_name,
      start_count = users.start_count + 1,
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


export async function setSupportMode(telegramId, active = true) {
  if (active) {
    await sql`
      INSERT INTO support_sessions (telegram_id, active, updated_at)
      VALUES (${String(telegramId)}, TRUE, NOW())
      ON CONFLICT (telegram_id) DO UPDATE
      SET active = TRUE, updated_at = NOW()
    `;
  } else {
    await sql`
      DELETE FROM support_sessions
      WHERE telegram_id = ${String(telegramId)}
    `;
  }
}

export async function isSupportMode(telegramId) {
  const rows = await sql`
    SELECT active
    FROM support_sessions
    WHERE telegram_id = ${String(telegramId)}
    LIMIT 1
  `;
  return Boolean(rows[0]?.active);
}

export async function saveSupportMessage(adminMessageId, userTelegramId) {
  await sql`
    INSERT INTO support_messages (admin_message_id, user_telegram_id)
    VALUES (${String(adminMessageId)}, ${String(userTelegramId)})
    ON CONFLICT (admin_message_id) DO UPDATE
    SET user_telegram_id = EXCLUDED.user_telegram_id
  `;
}

export async function getSupportUserByAdminMessage(adminMessageId) {
  const rows = await sql`
    SELECT user_telegram_id
    FROM support_messages
    WHERE admin_message_id = ${String(adminMessageId)}
    LIMIT 1
  `;
  return rows[0] ? String(rows[0].user_telegram_id) : null;
}


export async function setAdminReplyTarget(adminTelegramId, userTelegramId) {
  await sql`
    INSERT INTO admin_reply_sessions (admin_telegram_id, user_telegram_id, updated_at)
    VALUES (${String(adminTelegramId)}, ${String(userTelegramId)}, NOW())
    ON CONFLICT (admin_telegram_id) DO UPDATE
    SET user_telegram_id = EXCLUDED.user_telegram_id, updated_at = NOW()
  `;
}

export async function getAdminReplyTarget(adminTelegramId) {
  const rows = await sql`
    SELECT user_telegram_id FROM admin_reply_sessions
    WHERE admin_telegram_id = ${String(adminTelegramId)}
    LIMIT 1
  `;
  return rows[0] ? String(rows[0].user_telegram_id) : null;
}

export async function clearAdminReplyTarget(adminTelegramId) {
  await sql`
    DELETE FROM admin_reply_sessions WHERE admin_telegram_id = ${String(adminTelegramId)}
  `;
}


export async function getAdminStats() {
  const rows = await sql`
    SELECT
      (SELECT COUNT(*)::int FROM users) AS unique_users,
      (SELECT COALESCE(SUM(start_count), 0)::int FROM users) AS total_starts,
      (SELECT COUNT(DISTINCT telegram_id)::int FROM payments WHERE status = 'approved') AS unique_buyers,
      (SELECT COUNT(*)::int FROM payments WHERE status = 'approved') AS approved_transactions,
      (SELECT COALESCE(SUM(amount), 0)::bigint FROM payments WHERE status = 'approved') AS total_revenue,
      (SELECT COUNT(*)::int FROM payments WHERE status = 'pending') AS pending_transactions,
      (SELECT COUNT(*)::int FROM payments WHERE status = 'rejected') AS rejected_transactions
  `;
  return rows[0];
}

export async function setAdminPromoMode(adminTelegramId, mode) {
  await sql`
    INSERT INTO admin_promo_sessions (admin_telegram_id, mode, updated_at)
    VALUES (${String(adminTelegramId)}, ${String(mode)}, NOW())
    ON CONFLICT (admin_telegram_id) DO UPDATE
    SET mode = EXCLUDED.mode, updated_at = NOW()
  `;
}

export async function getAdminPromoMode(adminTelegramId) {
  const rows = await sql`
    SELECT mode FROM admin_promo_sessions
    WHERE admin_telegram_id = ${String(adminTelegramId)}
    LIMIT 1
  `;
  return rows[0]?.mode ?? null;
}

export async function clearAdminPromoMode(adminTelegramId) {
  await sql`
    DELETE FROM admin_promo_sessions
    WHERE admin_telegram_id = ${String(adminTelegramId)}
  `;
}
