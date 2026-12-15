import {
  ensureSchema, upsertUser, getAccess, createPayment, getPayment,
  attachProof, approvePayment, rejectPayment
} from "./db.js";
import { tg, sendMessage } from "./telegram.js";

const ADMIN_ID = String(process.env.ADMIN_TELEGRAM_ID || "1517168249");
const APP_URL = process.env.APP_URL || "https://sakurazen-bice.vercel.app/";
const PUBLIC_BASE_URL = (process.env.APP_BASE_URL || "https://sakurajapbot-delta.vercel.app").replace(/\/+$/, "");
const WELCOME_BANNER_URL = process.env.WELCOME_BANNER_URL || `${PUBLIC_BASE_URL}/welcome-banner.png`;
const TUTORIAL_IMAGE_URL = process.env.TUTORIAL_IMAGE_URL || `${PUBLIC_BASE_URL}/tutorial-install.png`;
const QRIS_IMAGE_URL = process.env.QRIS_IMAGE_URL || `${PUBLIC_BASE_URL}/qris.png`;
const PRICE = 40000;

const homeKeyboard = {
  inline_keyboard: [[
    { text: "📖 TUTORIAL", callback_data: "tutorial" },
    { text: "🛒 BUY NOW", callback_data: "buy" }
  ]]
};

function money(value) {
  return new Intl.NumberFormat("id-ID").format(value);
}

async function welcome(chatId, user) {
  const caption =
    "🌸 <b>Selamat datang di Sakurajapan!</b>\n\n" +
    "Mulai perjalanan belajar bahasa Jepang dari nol hingga siap menghadapi dunia kerja di Jepang.\n\n" +
    "📚 Belajar kapan saja.\n" +
    "📱 Bisa diakses melalui HP.\n" +
    "🎯 Materi lengkap, kuis, dan simulasi ujian.\n\n" +
    "<b>Satu langkah kecil hari ini, satu langkah lebih dekat menuju Jepang!</b>";

  if (WELCOME_BANNER_URL) {
    await tg("sendPhoto", {
      chat_id: chatId,
      photo: WELCOME_BANNER_URL,
      caption,
      parse_mode: "HTML",
      reply_markup: homeKeyboard
    });
  } else {
    await sendMessage(chatId, caption, { reply_markup: homeKeyboard });
  }
}

async function showTutorial(chatId) {
  const tutorialImage = TUTORIAL_IMAGE_URL;

  if (!tutorialImage) {
    await sendMessage(
      chatId,
      "Maaf, gambar tutorial belum tersedia."
    );
    return;
  }

  await tg("sendPhoto", {
    chat_id: chatId,
    photo: tutorialImage,
    reply_markup: {
      inline_keyboard: [[
        {
          text: "⬅️ KEMBALI",
          callback_data: "home"
        }
      ]]
    }
  });
}

async function startPurchase(chatId, telegramId) {
  const hasAccess = await getAccess(telegramId);
  if (hasAccess) {
    await sendMessage(chatId, `✅ Akses seumur hidup kamu sudah aktif.\n\n🌸 <a href="${APP_URL}">Buka Sakurajapan</a>`);
    return;
  }

  const paymentId = await createPayment(telegramId);
  const text =
    `🌸 <b>Pembelian Sakurajapan</b>\n\n` +
    `Harga: <b>Rp${money(PRICE)}</b>\n` +
    `Masa akses: <b>Seumur hidup</b>\n` +
    `Pembayaran: <b>Satu kali</b>\n\n` +
    `Silakan scan QRIS berikut. Setelah membayar, kirim screenshot bukti pembayaran ke chat ini.\n\n` +
    `ID transaksi: <code>${paymentId}</code>`;

  const keyboard = {
    inline_keyboard: [[{ text: "📤 SAYA SUDAH BAYAR", callback_data: `paid:${paymentId}` }]]
  };

  if (QRIS_IMAGE_URL) {
    await tg("sendPhoto", {
      chat_id: chatId,
      photo: QRIS_IMAGE_URL,
      caption: text,
      parse_mode: "HTML",
      reply_markup: keyboard
    });
  } else {
    await sendMessage(chatId, text + "\n\nAdmin belum mengatur QRIS_IMAGE_URL.", { reply_markup: keyboard });
  }
}

async function sendProofToAdmin(paymentId, user, fileId, proofType) {
  const payment = await getPayment(paymentId);
  if (!payment || payment.status !== "pending") return;

  const rawWho = user.username ? `@${user.username}` : (user.first_name || "Pengguna");
  const who = rawWho.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const caption =
    `🧾 <b>Bukti pembayaran Sakurajapan</b>\n` +
    `ID transaksi: <code>${paymentId}</code>\n` +
    `Nama: ${who}\n` +
    `Telegram ID: <code>${user.id}</code>\n` +
    `Nominal: <b>Rp${money(PRICE)}</b>`;

  const keyboard = {
    inline_keyboard: [[
      { text: "✅ SETUJUI", callback_data: `approve:${paymentId}` },
      { text: "❌ TOLAK", callback_data: `reject:${paymentId}` }
    ]]
  };

  let sent;
  if (proofType === "photo") {
    sent = await tg("sendPhoto", {
      chat_id: ADMIN_ID, photo: fileId, caption, parse_mode: "HTML", reply_markup: keyboard
    });
  } else {
    sent = await tg("sendDocument", {
      chat_id: ADMIN_ID, document: fileId, caption, parse_mode: "HTML", reply_markup: keyboard
    });
  }
  await attachProof(paymentId, fileId, proofType);
  // Save admin message metadata for future audit/debug.
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(process.env.DATABASE_URL);
  await sql`UPDATE payments SET admin_message_id = ${sent.message_id}, admin_chat_id = ${ADMIN_ID} WHERE id = ${paymentId}`;
}

async function handleMessage(message) {
  if (!message?.chat || !message.from) return;
  const chatId = message.chat.id;
  const user = message.from;

  if (message.text?.startsWith("/start")) {
    await upsertUser(user);
    await welcome(chatId, user);
    return;
  }

  if (message.text?.startsWith("/help")) {
    await sendMessage(chatId, "Gunakan tombol TUTORIAL untuk panduan atau BUY NOW untuk membeli akses.");
    return;
  }

  const photo = message.photo?.at(-1);
  const document = message.document;
  if (photo || document) {
    const pendingRows = await (await import("@neondatabase/serverless")).neon(process.env.DATABASE_URL)`
      SELECT id FROM payments
      WHERE telegram_id = ${String(user.id)} AND status = 'pending'
      ORDER BY created_at DESC LIMIT 1
    `;
    if (!pendingRows.length) {
      await sendMessage(chatId, "Belum ada transaksi menunggu bukti. Tekan BUY NOW terlebih dahulu.");
      return;
    }
    const fileId = photo?.file_id || document.file_id;
    const type = photo ? "photo" : "document";
    await sendProofToAdmin(pendingRows[0].id, user, fileId, type);
    await sendMessage(chatId, "✅ Bukti pembayaran sudah dikirim ke admin untuk diperiksa. Mohon tunggu konfirmasi.");
  }
}

async function handleCallback(query) {
  const data = query.data || "";
  const chatId = query.message?.chat?.id;
  const userId = String(query.from.id);

  if (data === "home") {
    await welcome(chatId, query.from);
  } else if (data === "tutorial") {
    await showTutorial(chatId);
  } else if (data === "buy") {
    await startPurchase(chatId, userId);
  } else if (data.startsWith("paid:")) {
    await sendMessage(chatId, "Silakan kirim screenshot atau foto bukti pembayaran di chat ini. Admin akan memeriksanya secara manual.");
  } else if (data.startsWith("approve:") || data.startsWith("reject:")) {
    if (userId !== ADMIN_ID) {
      await tg("answerCallbackQuery", { callback_query_id: query.id, text: "Akses ditolak." });
      return;
    }
    const [action, idText] = data.split(":");
    const paymentId = Number(idText);
    if (!Number.isSafeInteger(paymentId) || paymentId <= 0) {
      await tg("answerCallbackQuery", { callback_query_id: query.id, text: "ID transaksi tidak valid." });
      return;
    }

    let targetUser;
    if (action === "approve") {
      targetUser = await approvePayment(paymentId, userId);
      if (targetUser) {
        await sendMessage(targetUser,
          `🎉 <b>Pembayaran berhasil disetujui!</b>\n\n` +
          `Akses seumur hidup Sakurajapan sudah aktif.\n\n` +
          `🌸 <a href="${APP_URL}">BUKA APLIKASI SAKURAJAPAN</a>`
        );
      }
    } else {
      targetUser = await rejectPayment(paymentId, userId);
      if (targetUser) {
        await sendMessage(targetUser, "❌ Bukti pembayaran belum dapat disetujui. Silakan hubungi admin untuk pemeriksaan lebih lanjut.");
      }
    }

    await tg("answerCallbackQuery", {
      callback_query_id: query.id,
      text: targetUser ? (action === "approve" ? "Pembayaran disetujui." : "Pembayaran ditolak.") : "Transaksi sudah diproses atau tidak ditemukan."
    });
    if (targetUser && query.message?.message_id) {
      await tg("editMessageReplyMarkup", {
        chat_id: query.message.chat.id,
        message_id: query.message.message_id,
        reply_markup: { inline_keyboard: [] }
      });
    }
  }

  await tg("answerCallbackQuery", { callback_query_id: query.id }).catch(() => {});
}

export async function handleTelegramUpdate(update) {
  await ensureSchema();
  if (update?.message) await handleMessage(update.message);
  if (update?.callback_query) await handleCallback(update.callback_query);
}
