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
      broadcast_opt_in BOOLEAN NOT NULL DEFAULT TRUE,
      is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
      last_interaction_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS start_count INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS broadcast_opt_in BOOLEAN NOT NULL DEFAULT TRUE`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_blocked BOOLEAN NOT NULL DEFAULT FALSE`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_interaction_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`;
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
  await sql`
    CREATE TABLE IF NOT EXISTS admin_broadcast_drafts (
      admin_telegram_id BIGINT PRIMARY KEY,
      source_chat_id BIGINT NOT NULL,
      source_message_id BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS broadcast_jobs (
      id BIGSERIAL PRIMARY KEY,
      admin_telegram_id BIGINT NOT NULL,
      source_chat_id BIGINT NOT NULL,
      source_message_id BIGINT NOT NULL,
      last_user_id BIGINT NOT NULL DEFAULT 0,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'running'
        CHECK (status IN ('running', 'completed', 'cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    )
  `;
}

export async function upsertUser(user) {
  await sql`
    INSERT INTO users (
      telegram_id, username, first_name, start_count,
      broadcast_opt_in, is_blocked, last_interaction_at
    )
    VALUES (${String(user.id)}, ${user.username ?? null}, ${user.first_name ?? null}, 1, TRUE, FALSE, NOW())
    ON CONFLICT (telegram_id) DO UPDATE SET
      username = EXCLUDED.username,
      first_name = EXCLUDED.first_name,
      start_count = users.start_count + 1,
      broadcast_opt_in = TRUE,
      is_blocked = FALSE,
      last_interaction_at = NOW(),
      updated_at = NOW()
  `;
}

export async function touchUser(user) {
  await sql`
    INSERT INTO users (telegram_id, username, first_name, start_count, last_interaction_at)
    VALUES (${String(user.id)}, ${user.username ?? null}, ${user.first_name ?? null}, 0, NOW())
    ON CONFLICT (telegram_id) DO UPDATE SET
      username = EXCLUDED.username,
      first_name = EXCLUDED.first_name,
      last_interaction_at = NOW(),
      updated_at = NOW()
  `;
}

export async function setBroadcastOptIn(telegramId, enabled) {
  await sql`
    UPDATE users
    SET broadcast_opt_in = ${Boolean(enabled)},
        is_blocked = FALSE,
        updated_at = NOW(),
        last_interaction_at = NOW()
    WHERE telegram_id = ${String(telegramId)}
  `;
}

export async function createBroadcastDraft(adminId, sourceChatId, sourceMessageId) {
  await sql`
    INSERT INTO admin_broadcast_drafts (admin_telegram_id, source_chat_id, source_message_id)
    VALUES (${String(adminId)}, ${String(sourceChatId)}, ${String(sourceMessageId)})
    ON CONFLICT (admin_telegram_id) DO UPDATE SET
      source_chat_id = EXCLUDED.source_chat_id,
      source_message_id = EXCLUDED.source_message_id,
      created_at = NOW()
  `;
}

export async function getBroadcastDraft(adminId) {
  const rows = await sql`
    SELECT * FROM admin_broadcast_drafts
    WHERE admin_telegram_id = ${String(adminId)} LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function clearBroadcastDraft(adminId) {
  await sql`DELETE FROM admin_broadcast_drafts WHERE admin_telegram_id = ${String(adminId)}`;
}

export async function createBroadcastJob(adminId, draft) {
  const rows = await sql`
    INSERT INTO broadcast_jobs (admin_telegram_id, source_chat_id, source_message_id)
    VALUES (${String(adminId)}, ${String(draft.source_chat_id)}, ${String(draft.source_message_id)})
    RETURNING id
  `;
  return Number(rows[0].id);
}

export async function getBroadcastJob(jobId) {
  const rows = await sql`
    SELECT * FROM broadcast_jobs WHERE id = ${Number(jobId)} LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function getNextBroadcastUsers(lastUserId, limit = 20) {
  return sql`
    SELECT telegram_id
    FROM users
    WHERE broadcast_opt_in = TRUE AND is_blocked = FALSE
      AND telegram_id > ${String(lastUserId)}
    ORDER BY telegram_id ASC
    LIMIT ${Number(limit)}
  `;
}

export async function advanceBroadcastJob(jobId, lastUserId, sentCount, failedCount, completed = false) {
  await sql`
    UPDATE broadcast_jobs
    SET last_user_id = ${String(lastUserId)},
        sent_count = sent_count + ${Number(sentCount)},
        failed_count = failed_count + ${Number(failedCount)},
        status = ${completed ? "completed" : "running"},
        completed_at = CASE WHEN ${completed} THEN NOW() ELSE completed_at END
    WHERE id = ${Number(jobId)} AND status = 'running'
  `;
}

export async function markUserBlocked(telegramId) {
  await sql`
    UPDATE users SET is_blocked = TRUE, broadcast_opt_in = FALSE, updated_at = NOW()
    WHERE telegram_id = ${String(telegramId)}
  `;
}

export async function cancelBroadcastJob(jobId) {
  await sql`
    UPDATE broadcast_jobs SET status = 'cancelled', completed_at = NOW()
    WHERE id = ${Number(jobId)} AND status = 'running'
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
      (SELECT COUNT(*)::int FROM users WHERE broadcast_opt_in = TRUE AND is_blocked = FALSE) AS reachable_users,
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


export async function getManagedUsers(page = 0, pageSize = 8) {
  const safePage = Math.max(0, Number(page) || 0);
  const safeSize = Math.min(20, Math.max(1, Number(pageSize) || 8));
  const offset = safePage * safeSize;
  const rows = await sql`
    SELECT telegram_id, username, first_name, start_count, broadcast_opt_in, is_blocked, last_interaction_at, created_at
    FROM users ORDER BY last_interaction_at DESC NULLS LAST, created_at DESC
    LIMIT ${safeSize} OFFSET ${offset}
  `;
  const countRows = await sql`SELECT COUNT(*)::int AS total FROM users`;
  return { rows, total: Number(countRows[0]?.total || 0), page: safePage, pageSize: safeSize };
}

export async function searchManagedUsers(term, limit = 10) {
  const needle = `%${String(term || '').trim()}%`;
  return sql`
    SELECT telegram_id, username, first_name, start_count, broadcast_opt_in, is_blocked, last_interaction_at, created_at
    FROM users WHERE telegram_id::text ILIKE ${needle}
      OR COALESCE(username, '') ILIKE ${needle}
      OR COALESCE(first_name, '') ILIKE ${needle}
    ORDER BY last_interaction_at DESC NULLS LAST
    LIMIT ${Math.min(20, Math.max(1, Number(limit) || 10))}
  `;
}

export async function getManagedUser(telegramId) {
  const rows = await sql`
    SELECT telegram_id, username, first_name, start_count, broadcast_opt_in, is_blocked, last_interaction_at, created_at, has_lifetime_access
    FROM users WHERE telegram_id = ${String(telegramId)} LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function getAllManagedUsersForExport() {
  return sql`SELECT telegram_id, username, first_name, start_count, broadcast_opt_in, is_blocked, last_interaction_at, created_at FROM users ORDER BY created_at DESC`;
}
