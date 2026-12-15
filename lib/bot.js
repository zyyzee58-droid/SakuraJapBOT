import {
  ensureSchema, upsertUser, getAccess, createPayment, getPayment,
  attachProof, approvePayment, rejectPayment,
  setSupportMode, isSupportMode, saveSupportMessage, getSupportUserByAdminMessage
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
  ], [
    { text: "🆘 PUSAT BANTUAN", callback_data: "help" }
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


function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function getRuleBasedSupportAnswer(userText) {
  const text = userText.toLocaleLowerCase('id-ID');
  const has = (...words) => words.some((word) => text.includes(word));

  if (has('sudah bayar', 'sudah transfer', 'habis bayar', 'setelah bayar', 'pembayaran', 'qris', 'bukti bayar', 'bukti pembayaran', 'belum aktif', 'akses belum')) {
    return {
      category: 'Pembayaran dan aktivasi akses',
      answer: 'Terima kasih sudah menghubungi Sakurajapan. Pembayaran QRIS diperiksa secara manual oleh admin. Pastikan kamu sudah mengirim foto bukti pembayaran melalui tombol SAYA SUDAH BAYAR. Jika bukti sudah dikirim, mohon tunggu pemeriksaan admin. Bot tidak dapat mengaktifkan akses secara otomatis.'
    };
  }
  if (has('login', 'masuk akun', 'tidak bisa masuk', 'gagal masuk', 'akun saya', 'akses aplikasi', 'link aplikasi')) {
    return {
      category: 'Login dan akses aplikasi',
      answer: 'Coba buka aplikasi melalui https://sakurazen-bice.vercel.app/ menggunakan browser terbaru, lalu periksa koneksi internet. Jika akses pembelianmu sudah disetujui tetapi aplikasi tetap tidak bisa dibuka, tuliskan pesan kesalahan yang muncul agar admin dapat memeriksanya.'
    };
  }
  if (has('tidak bisa buka', 'tidak terbuka', 'aplikasi error', 'blank', 'layar putih', 'loading', 'lemot', 'crash', 'browser')) {
    return {
      category: 'Masalah aplikasi',
      answer: 'Coba muat ulang halaman, periksa koneksi internet, dan buka kembali menggunakan Chrome di Android atau Safari di iPhone. Jika masalah tetap terjadi, kirim tangkapan layar serta jelaskan perangkat dan browser yang digunakan.'
    };
  }
  if (has('hiragana', 'katakana', 'kotoba', 'bunpou', 'kanji', 'kaiwa', 'dokkai', 'henkan', 'materi', 'pelajaran', 'belajar')) {
    return {
      category: 'Materi pembelajaran',
      answer: 'Sakurajapan menyediakan materi Hiragana, Katakana, Kotoba, Bunpou, Kanji, Kaiwa, Dokkai, Henkan, serta latihan dan kuis. Buka aplikasi, pilih bagian pembelajaran yang ingin dipelajari, lalu ikuti materi secara bertahap. Jika ada materi tertentu yang tidak bisa dibuka, sebutkan nama materinya.'
    };
  }
  if (has('kuis', 'quiz', 'nilai', 'skor', 'jawaban', 'soal', 'latihan')) {
    return {
      category: 'Kuis dan latihan',
      answer: 'Jika kuis atau latihan bermasalah, coba muat ulang aplikasi dan buka kembali kuis tersebut. Catat nama kuis atau materi serta pesan kesalahan yang muncul. Admin akan membantu memeriksa jika kendalanya masih terjadi.'
    };
  }
  if (has('harga', 'berapa', 'beli', 'buy now', 'akses seumur hidup', 'sekali bayar', 'rp40', '40.000')) {
    return {
      category: 'Harga dan pembelian',
      answer: 'Harga akses Sakurajapan adalah Rp40.000 untuk akses seumur hidup dengan satu kali pembayaran. Pembayaran dilakukan melalui QRIS pada menu BUY NOW dan bukti pembayaran diperiksa secara manual oleh admin.'
    };
  }
  if (has('tutorial', 'pasang', 'instal', 'install', 'layar utama', 'home screen')) {
    return {
      category: 'Tutorial pemasangan',
      answer: 'Tekan tombol TUTORIAL pada menu utama bot untuk melihat panduan bergambar. Android menggunakan Chrome, sedangkan iPhone menggunakan Safari untuk menambahkan Sakurajapan ke layar utama.'
    };
  }

  return {
    category: 'Perlu pemeriksaan admin',
    answer: 'Terima kasih sudah menjelaskan masalahnya. Saya belum menemukan panduan otomatis yang sesuai. Laporanmu juga sudah diteruskan kepada admin Sakurajapan. Admin akan meninjau dan membalas melalui bot ini.'
  };
}

async function handleSupportMessage(message) {
  const chatId = message.chat.id;
  const user = message.from;
  const userText = (message.text || message.caption || "").trim();

  if (userText === "/done") {
    await setSupportMode(user.id, false);
    await sendMessage(chatId, "✅ Sesi bantuan ditutup. Jika membutuhkan bantuan lagi, tekan PUSAT BANTUAN.");
    return;
  }

  if (!userText) {
    await sendMessage(chatId, "Mohon jelaskan masalahmu dalam bentuk teks. Kamu juga boleh menyertakan foto dengan keterangan.");
    return;
  }

  const supportResult = getRuleBasedSupportAnswer(userText);
  const answer = supportResult.answer;

  await sendMessage(
    chatId,
    `🤖 <b>Asisten Sakurajapan</b>\n\n${escapeHtml(answer)}\n\n<i>Ketik /done untuk mengakhiri sesi bantuan.</i>`
  );

  const displayName = [user.first_name, user.last_name].filter(Boolean).join(" ") || "Pengguna";
  const ticketText =
    `🆘 <b>Laporan Bantuan Sakurajapan</b>\n\n` +
    `Nama: ${escapeHtml(displayName)}\n` +
    `Username: ${user.username ? "@" + escapeHtml(user.username) : "-"}\n` +
    `Telegram ID: <code>${user.id}</code>\n\n` +
    `<b>Kategori:</b> ${escapeHtml(supportResult.category)}\n` +
    `<b>Keluhan:</b>\n${escapeHtml(userText)}\n\n` +
    `<i>Balas pesan ini dengan fitur Reply untuk mengirim jawaban kepada pengguna.</i>`;

  const adminMessage = await sendMessage(ADMIN_ID, ticketText);
  await saveSupportMessage(adminMessage.message_id, user.id);
}

async function handleAdminReply(message) {
  if (String(message.from?.id) !== ADMIN_ID) return false;
  const repliedMessageId = message.reply_to_message?.message_id;
  const replyText = (message.text || message.caption || "").trim();
  if (!repliedMessageId || !replyText) return false;

  const targetUser = await getSupportUserByAdminMessage(repliedMessageId);
  if (!targetUser) return false;

  await sendMessage(
    targetUser,
    `💬 <b>Balasan Admin Sakurajapan</b>\n\n${escapeHtml(replyText)}`
  );
  await sendMessage(message.chat.id, "✅ Balasan berhasil dikirim kepada pengguna.");
  return true;
}

async function handleMessage(message) {
  if (!message?.chat || !message.from) return;
  const chatId = message.chat.id;
  const user = message.from;

  if (await handleAdminReply(message)) return;

  if (message.text?.startsWith("/start")) {
    await upsertUser(user);
    await welcome(chatId, user);
    return;
  }

  if (message.text?.startsWith("/help")) {
    await setSupportMode(user.id, true);
    await sendMessage(chatId, "🆘 <b>Pusat Bantuan Sakurajapan</b>\n\nSilakan ceritakan masalah atau pertanyaanmu. Asisten akan mencoba membantu dan laporanmu juga diteruskan kepada admin.\n\nKetik /done jika sudah selesai.");
    return;
  }

  if (await isSupportMode(user.id)) {
    await handleSupportMessage(message);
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
  } else if (data === "help") {
    await setSupportMode(userId, true);
    await sendMessage(chatId, "🆘 <b>Pusat Bantuan Sakurajapan</b>\n\nSilakan ceritakan masalah atau pertanyaanmu. Asisten akan mencoba membantu dan laporanmu juga diteruskan kepada admin.\n\nKetik /done jika sudah selesai.");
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
