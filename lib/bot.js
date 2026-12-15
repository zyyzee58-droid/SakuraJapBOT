import {
  ensureSchema, upsertUser, getAccess, createPayment, getPayment,
  attachProof, approvePayment, rejectPayment,
  setSupportMode, isSupportMode, saveSupportMessage,
  getSupportUserByAdminMessage, setAdminReplyTarget,
  getAdminReplyTarget, clearAdminReplyTarget, getAdminStats,
  setAdminPromoMode, getAdminPromoMode, clearAdminPromoMode
} from "./db.js";
import { tg, sendMessage } from "./telegram.js";

const ADMIN_ID = String(process.env.ADMIN_TELEGRAM_ID || "1517168249");
const PAYMENT_PROOF_CHANNEL_ID = String(process.env.PAYMENT_PROOF_CHANNEL_ID || "").trim();
const PUBLIC_PROMO_CHANNEL_ID = String(process.env.PUBLIC_PROMO_CHANNEL_ID || "").trim();
const BOT_PUBLIC_USERNAME = String(process.env.BOT_PUBLIC_USERNAME || "").replace(/^@/, "").trim();
const APP_URL = process.env.APP_URL || "https://sakurazen-bice.vercel.app/";
const PUBLIC_BASE_URL = (process.env.APP_BASE_URL || "https://sakurajapbot-delta.vercel.app").replace(/\/+$/, "");
const WELCOME_BANNER_URL = process.env.WELCOME_BANNER_URL || `${PUBLIC_BASE_URL}/welcome-banner.png`;
const TUTORIAL_IMAGE_URL = process.env.TUTORIAL_IMAGE_URL || `${PUBLIC_BASE_URL}/tutorial-install.png`;
const QRIS_IMAGE_URL = process.env.QRIS_IMAGE_URL || `${PUBLIC_BASE_URL}/qris.png`;
const GROUP_INVITE_URL = process.env.GROUP_INVITE_URL || "";
const PRICE = 40000;

const homeKeyboard = {
  inline_keyboard: [
    [
      { text: "📖 TUTORIAL", callback_data: "tutorial" },
      { text: "🛒 BUY NOW", callback_data: "buy" }
    ],
    ...(GROUP_INVITE_URL
      ? [[{ text: "👥 JOIN GRUP SAKURAJAPAN", url: GROUP_INVITE_URL }]]
      : []),
    [{ text: "🆘 PUSAT BANTUAN", callback_data: "help" }]
  ]
};

const backHomeKeyboard = {
  inline_keyboard: [[{ text: "⬅️ KEMBALI", callback_data: "home" }]]
};

const supportKeyboard = {
  inline_keyboard: [[{ text: "✖️ BATALKAN", callback_data: "home" }]]
};

function money(value) {
  return new Intl.NumberFormat("id-ID").format(value);
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Change the current bot screen instead of stacking a new message.
 * If Telegram cannot edit the existing photo, send the new screen and
 * remove the old message as a graceful fallback.
 */
async function editPhotoScreen(queryMessage, photoUrl, caption, keyboard) {
  const chatId = queryMessage.chat.id;
  const messageId = queryMessage.message_id;

  if (queryMessage.photo?.length) {
    try {
      return await tg("editMessageMedia", {
        chat_id: chatId,
        message_id: messageId,
        media: {
          type: "photo",
          media: photoUrl,
          caption,
          parse_mode: "HTML"
        },
        reply_markup: keyboard
      });
    } catch (error) {
      console.error("editMessageMedia failed; replacing screen:", error.message);
    }
  }

  const sent = await tg("sendPhoto", {
    chat_id: chatId,
    photo: photoUrl,
    caption,
    parse_mode: "HTML",
    reply_markup: keyboard
  });

  if (queryMessage.message_id) {
    await tg("deleteMessage", {
      chat_id: chatId,
      message_id: messageId
    }).catch(() => {});
  }
  return sent;
}

async function editCurrentCaption(queryMessage, caption, keyboard) {
  if (queryMessage.photo?.length) {
    return tg("editMessageCaption", {
      chat_id: queryMessage.chat.id,
      message_id: queryMessage.message_id,
      caption,
      parse_mode: "HTML",
      reply_markup: keyboard
    });
  }
  return tg("editMessageText", {
    chat_id: queryMessage.chat.id,
    message_id: queryMessage.message_id,
    text: caption,
    parse_mode: "HTML",
    reply_markup: keyboard
  });
}


const adminPanelKeyboard = {
  inline_keyboard: [
    [{ text: "📊 STATISTIK", callback_data: "admin:stats" }],
    [
      { text: "🖼️ PROMOSI FOTO", callback_data: "admin:promo_photo" },
      { text: "🎬 PROMOSI VIDEO", callback_data: "admin:promo_video" }
    ],
    [{ text: "✍️ PROMOSI TEKS", callback_data: "admin:promo_text" }],
    [{ text: "🌸 KIRIM BANNER", callback_data: "admin:promo_banner" }],
    [{ text: "❌ TUTUP PANEL", callback_data: "admin:close" }]
  ]
};

const adminCancelKeyboard = {
  inline_keyboard: [[{ text: "❌ BATALKAN", callback_data: "admin:cancel_promo" }]]
};

async function showAdminPanel(chatId) {
  await sendMessage(chatId,
    "🛠️ <b>PANEL ADMIN SAKURAJAPAN</b>\n\nPilih tindakan yang ingin dilakukan:",
    { reply_markup: adminPanelKeyboard }
  );
}

function formatAdminStats(stats) {
  const count = (value) => money(Number(value || 0));
  return (
    "📊 <b>STATISTIK SAKURAJAPAN</b>\n\n" +
    "👥 <b>Pengguna terdaftar:</b> " + count(stats.unique_users) + "\n" +
    "🚪 <b>Total perintah /start:</b> " + count(stats.total_starts) + "\n\n" +
    "🛍️ <b>Pembeli unik:</b> " + count(stats.unique_buyers) + "\n" +
    "✅ <b>Transaksi berhasil:</b> " + count(stats.approved_transactions) + "\n" +
    "💰 <b>Total pendapatan:</b> Rp" + count(stats.total_revenue) + "\n" +
    "⏳ <b>Menunggu verifikasi:</b> " + count(stats.pending_transactions) + "\n" +
    "❌ <b>Transaksi ditolak:</b> " + count(stats.rejected_transactions) + "\n\n" +
    "<i>Catatan: total /start adalah jumlah perintah yang diterima bot, bukan jumlah pengunjung website.</i>"
  );
}

async function publishPromotion(chatId, customText = "", media = null) {
  if (!PUBLIC_PROMO_CHANNEL_ID) {
    await sendMessage(chatId, "⚠️ PUBLIC_PROMO_CHANNEL_ID belum diatur di Vercel.");
    return;
  }
  const botUrl = BOT_PUBLIC_USERNAME
    ? `https://t.me/${BOT_PUBLIC_USERNAME}?start=promo`
    : APP_URL;
  const caption = customText.trim() ? escapeHtml(customText.trim()) : (
    "🌸 <b>SAKURAJAPAN — BELAJAR BAHASA JEPANG DARI NOL!</b>\n\n" +
    "Persiapkan dirimu untuk belajar bahasa Jepang dengan materi Hiragana, Katakana, Kotoba, Bunpou, Kanji, Kaiwa, Dokkai, latihan, dan kuis.\n\n" +
    "🎓 Akses seumur hidup\n" +
    "💳 Sekali bayar Rp40.000\n" +
    "📱 Belajar melalui HP\n\n" +
    "Mulai perjalanan belajarmu bersama Sakurajapan!"
  );
  const keyboard = {
    inline_keyboard: [[{ text: "🌸 MULAI BELAJAR", url: botUrl }]]
  };

  if (media?.type === "photo") {
    await tg("sendPhoto", {
      chat_id: PUBLIC_PROMO_CHANNEL_ID,
      photo: media.fileId,
      caption,
      parse_mode: "HTML",
      reply_markup: keyboard
    });
  } else if (media?.type === "video") {
    await tg("sendVideo", {
      chat_id: PUBLIC_PROMO_CHANNEL_ID,
      video: media.fileId,
      caption,
      parse_mode: "HTML",
      supports_streaming: true,
      reply_markup: keyboard
    });
  } else if (media?.type === "document") {
    await tg("sendDocument", {
      chat_id: PUBLIC_PROMO_CHANNEL_ID,
      document: media.fileId,
      caption,
      parse_mode: "HTML",
      reply_markup: keyboard
    });
  } else {
    await sendMessage(PUBLIC_PROMO_CHANNEL_ID, caption, {
      parse_mode: "HTML",
      reply_markup: keyboard
    });
  }
  await sendMessage(chatId, "✅ Promosi berhasil dikirim ke channel publik.");
}

function welcomeCaption() {
  return (
    "🌸 <b>Selamat datang di Sakurajapan!</b>\n\n" +
    "Mulai perjalanan belajar bahasa Jepang dari nol hingga siap menghadapi dunia kerja di Jepang.\n\n" +
    "📚 Belajar kapan saja.\n" +
    "📱 Bisa diakses melalui HP.\n" +
    "🎯 Materi lengkap, kuis, dan simulasi ujian.\n\n" +
    "<b>Satu langkah kecil hari ini, satu langkah lebih dekat menuju Jepang!</b>"
  );
}

async function welcome(chatId, user) {
  const caption = welcomeCaption();
  if (WELCOME_BANNER_URL) {
    return tg("sendPhoto", {
      chat_id: chatId,
      photo: WELCOME_BANNER_URL,
      caption,
      parse_mode: "HTML",
      reply_markup: homeKeyboard
    });
  }
  return sendMessage(chatId, caption, { reply_markup: homeKeyboard });
}

async function showTutorial(queryMessage) {
  const caption = "📖 <b>Tutorial memasang Sakurajapan</b>\n\nIkuti panduan pada gambar untuk Android dan iPhone.";
  return editPhotoScreen(queryMessage, TUTORIAL_IMAGE_URL, caption, backHomeKeyboard);
}

async function startPurchase(queryMessage, telegramId) {
  const chatId = queryMessage.chat.id;
  const hasAccess = await getAccess(telegramId);

  if (hasAccess) {
    const caption = `✅ <b>Akses kamu sudah aktif!</b>\n\nAkses seumur hidup Sakurajapan sudah tersedia untuk akunmu.\n\n🌸 <a href="${APP_URL}">BUKA APLIKASI SAKURAJAPAN</a>`;
    if (queryMessage.photo?.length) {
      return editPhotoScreen(queryMessage, WELCOME_BANNER_URL, caption, backHomeKeyboard);
    }
    return editCurrentCaption(queryMessage, caption, backHomeKeyboard);
  }

  const paymentId = await createPayment(telegramId);
  const caption =
    `🌸 <b>Pembelian Sakurajapan</b>\n\n` +
    `Harga: <b>Rp${money(PRICE)}</b>\n` +
    `Masa akses: <b>Seumur hidup</b>\n` +
    `Pembayaran: <b>Satu kali</b>\n\n` +
    `Silakan scan QRIS pada gambar ini. Setelah membayar, tekan tombol <b>SAYA SUDAH BAYAR</b>, lalu kirim screenshot bukti pembayaran ke chat ini.\n\n` +
    `ID transaksi: <code>${paymentId}</code>`;

  const keyboard = {
    inline_keyboard: [
      [{ text: "📤 SAYA SUDAH BAYAR", callback_data: `paid:${paymentId}` }],
      [{ text: "⬅️ KEMBALI", callback_data: "home" }]
    ]
  };

  return editPhotoScreen(queryMessage, QRIS_IMAGE_URL, caption, keyboard);
}

async function showPaidInstructions(queryMessage) {
  const caption =
    "📤 <b>Kirim bukti pembayaran</b>\n\n" +
    "Silakan kirim screenshot atau foto bukti pembayaran sebagai pesan berikutnya di chat ini. " +
    "Admin akan memeriksa pembayaran secara manual.\n\n" +
    "Jika ingin membatalkan, tekan KEMBALI.";
  return editCurrentCaption(queryMessage, caption, backHomeKeyboard);
}

async function sendProofToAdmin(paymentId, user, fileId, proofType) {
  const payment = await getPayment(paymentId);
  if (!payment || payment.status !== "pending") return;

  const rawWho = user.username ? `@${user.username}` : (user.first_name || "Pengguna");
  const who = escapeHtml(rawWho);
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

  // Archive a copy in the private payment-proof channel before notifying the admin.
  // The channel receives the proof and transaction details, while approval controls
  // remain in the admin's private chat.
  if (PAYMENT_PROOF_CHANNEL_ID) {
    if (proofType === "photo") {
      await tg("sendPhoto", {
        chat_id: PAYMENT_PROOF_CHANNEL_ID,
        photo: fileId,
        caption: `📥 <b>ARSIP BUKTI PEMBAYARAN SAKURAJAPAN</b>\\n\\n${caption}`,
        parse_mode: "HTML"
      });
    } else {
      await tg("sendDocument", {
        chat_id: PAYMENT_PROOF_CHANNEL_ID,
        document: fileId,
        caption: `📥 <b>ARSIP BUKTI PEMBAYARAN SAKURAJAPAN</b>\\n\\n${caption}`,
        parse_mode: "HTML"
      });
    }
  }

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
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(process.env.DATABASE_URL);
  await sql`UPDATE payments SET admin_message_id = ${sent.message_id}, admin_chat_id = ${ADMIN_ID} WHERE id = ${paymentId}`;
}

function getRuleBasedSupportAnswer(userText) {
  const text = userText.toLocaleLowerCase("id-ID");
  const has = (...words) => words.some((word) => text.includes(word));

  if (has("sudah bayar", "sudah transfer", "habis bayar", "setelah bayar", "pembayaran", "qris", "bukti bayar", "bukti pembayaran", "belum aktif", "akses belum")) {
    return {
      category: "Pembayaran dan aktivasi akses",
      answer: "Pembayaran QRIS diperiksa secara manual oleh admin. Pastikan kamu sudah mengirim foto bukti pembayaran melalui bot. Jika bukti sudah dikirim, mohon tunggu pemeriksaan admin. Bot tidak dapat mengaktifkan akses secara otomatis."
    };
  }
  if (has("login", "masuk akun", "tidak bisa masuk", "gagal masuk", "akun saya", "akses aplikasi", "link aplikasi")) {
    return {
      category: "Login dan akses aplikasi",
      answer: "Coba buka aplikasi melalui https://sakurazen-bice.vercel.app/ menggunakan browser terbaru, lalu periksa koneksi internet. Jika akses sudah disetujui tetapi aplikasi tetap tidak bisa dibuka, kirim pesan kesalahan yang muncul agar admin dapat memeriksanya."
    };
  }
  if (has("tidak bisa buka", "tidak terbuka", "aplikasi error", "blank", "layar putih", "loading", "lemot", "crash", "browser")) {
    return {
      category: "Masalah aplikasi",
      answer: "Coba muat ulang halaman, periksa koneksi internet, dan buka kembali menggunakan Chrome di Android atau Safari di iPhone. Jika masalah tetap terjadi, kirim tangkapan layar serta jelaskan perangkat dan browser yang digunakan."
    };
  }
  if (has("hiragana", "katakana", "kotoba", "bunpou", "kanji", "kaiwa", "dokkai", "henkan", "materi", "pelajaran", "belajar")) {
    return {
      category: "Materi pembelajaran",
      answer: "Sakurajapan menyediakan materi Hiragana, Katakana, Kotoba, Bunpou, Kanji, Kaiwa, Dokkai, Henkan, serta latihan dan kuis. Buka aplikasi, pilih bagian pembelajaran yang ingin dipelajari, lalu ikuti materi secara bertahap."
    };
  }
  if (has("kuis", "quiz", "nilai", "skor", "jawaban", "soal", "latihan")) {
    return {
      category: "Kuis dan latihan",
      answer: "Jika kuis atau latihan bermasalah, coba muat ulang aplikasi dan buka kembali kuis tersebut. Catat nama kuis atau materi serta pesan kesalahan yang muncul."
    };
  }
  if (has("harga", "berapa", "beli", "buy now", "akses seumur hidup", "sekali bayar", "rp40", "40.000")) {
    return {
      category: "Harga dan pembelian",
      answer: "Harga akses Sakurajapan adalah Rp40.000 untuk akses seumur hidup dengan satu kali pembayaran melalui QRIS. Bukti pembayaran diperiksa manual oleh admin."
    };
  }
  if (has("tutorial", "pasang", "instal", "install", "layar utama", "home screen")) {
    return {
      category: "Tutorial pemasangan",
      answer: "Tekan tombol TUTORIAL pada menu utama bot. Android menggunakan Chrome, sedangkan iPhone menggunakan Safari untuk menambahkan Sakurajapan ke layar utama."
    };
  }
  return {
    category: "Perlu pemeriksaan admin",
    answer: "Terima kasih sudah menjelaskan masalahnya. Saya belum menemukan panduan otomatis yang sesuai. Laporanmu sudah diteruskan kepada admin Sakurajapan."
  };
}

async function showSupportScreen(queryMessage, userId) {
  await setSupportMode(userId, true);
  const caption =
    "🆘 <b>Pusat Bantuan Sakurajapan</b>\n\n" +
    "Silakan tuliskan masalah atau pertanyaanmu dalam chat ini. Bot akan memberikan panduan otomatis dan meneruskan laporan kepada admin jika perlu.\n\n" +
    "Tekan BATALKAN untuk kembali ke menu utama.";
  return editPhotoScreen(queryMessage, WELCOME_BANNER_URL, caption, supportKeyboard);
}

async function handleSupportMessage(message) {
  const chatId = message.chat.id;
  const user = message.from;
  const userText = (message.text || message.caption || "").trim();

  if (userText === "/done" || userText === "/cancel") {
    await setSupportMode(user.id, false);
    await sendMessage(chatId, "✅ <b>Sesi bantuan selesai.</b>\n\nKamu bisa kembali ke menu utama.", {
      reply_markup: backHomeKeyboard
    });
    return;
  }

  const photo = message.photo?.at(-1);
  const video = message.video;
  const document = message.document;
  const hasMedia = Boolean(photo || video || document);
  if (!userText && !hasMedia) {
    await sendMessage(chatId,
      "🆘 <b>PUSAT BANTUAN</b>\n\nKirim pertanyaan atau jelaskan masalahmu. Kamu juga bisa melampirkan foto, video, atau dokumen.\n\nKetik /cancel jika ingin keluar.",
      { reply_markup: supportKeyboard }
    );
    return;
  }

  const displayName = [user.first_name, user.last_name].filter(Boolean).join(" ") || "Pengguna";
  const categoryText = userText ? getRuleBasedSupportAnswer(userText) : {
    category: "Lampiran dari pengguna",
    answer: "Terima kasih, lampiranmu sudah diterima. Admin akan memeriksanya dan membalas jika diperlukan."
  };

  if (userText) {
    await sendMessage(chatId,
      `🤖 <b>Asisten Sakurajapan</b>\n\n${escapeHtml(categoryText.answer)}\n\n<i>Kamu dapat mengirim pesan, foto, atau video tambahan. Tekan BATALKAN jika sudah selesai.</i>`,
      { reply_markup: supportKeyboard }
    );
  } else {
    await sendMessage(chatId,
      "✅ <b>Lampiran diterima.</b>\n\nLaporanmu sudah diteruskan kepada admin Sakurajapan.",
      { reply_markup: supportKeyboard }
    );
  }

  const ticketText =
    "🆘 <b>LAPORAN PUSAT BANTUAN</b>\n\n" +
    `👤 <b>Nama:</b> ${escapeHtml(displayName)}\n` +
    `🔖 <b>Username:</b> ${user.username ? "@" + escapeHtml(user.username) : "-"}\n` +
    `🆔 <b>Telegram ID:</b> <code>${user.id}</code>\n\n` +
    `📂 <b>Kategori:</b> ${escapeHtml(categoryText.category)}\n` +
    `💬 <b>Pesan:</b>\n${escapeHtml(userText || (photo ? "Foto terlampir." : video ? "Video terlampir." : "Dokumen terlampir."))}`;

  const adminKeyboard = {
    inline_keyboard: [[{ text: "💬 BALAS PENGGUNA", callback_data: `admin_reply:${user.id}` }]]
  };
  const adminMessage = await sendMessage(ADMIN_ID, ticketText, { reply_markup: adminKeyboard });
  await saveSupportMessage(adminMessage.message_id, user.id);

  if (hasMedia) {
    await tg("copyMessage", {
      chat_id: ADMIN_ID,
      from_chat_id: chatId,
      message_id: message.message_id
    });
  }
}

async function handleAdminCommand(message) {
  if (String(message.from?.id) !== ADMIN_ID) return false;
  const rawText = (message.text || message.caption || "").trim();

  if (rawText === "/admin") {
    await clearAdminPromoMode(ADMIN_ID);
    await showAdminPanel(message.chat.id);
    return true;
  }

  if (rawText === "/cancel" || rawText === "/done") {
    await clearAdminPromoMode(ADMIN_ID);
    await sendMessage(message.chat.id, "❎ Pembuatan promosi dibatalkan.");
    await showAdminPanel(message.chat.id);
    return true;
  }

  if (rawText === "/stats") {
    const stats = await getAdminStats();
    await sendMessage(message.chat.id, formatAdminStats(stats));
    return true;
  }

  // Backward-compatible command workflow.
  if (rawText.startsWith("/promo")) {
    const customText = rawText.replace(/^\/promo(?:@\w+)?\s*/i, "").trim();
    const photo = message.photo?.at(-1);
    const video = message.video;
    const document = message.document;
    let media = null;
    if (photo) media = { type: "photo", fileId: photo.file_id };
    else if (video) media = { type: "video", fileId: video.file_id };
    else if (document) media = { type: "document", fileId: document.file_id };
    await publishPromotion(message.chat.id, customText, media);
    return true;
  }

  const mode = await getAdminPromoMode(ADMIN_ID);
  if (!mode) return false;

  if (mode === "photo" || mode === "video") {
    const photo = message.photo?.at(-1);
    const video = message.video;
    if (mode === "photo" && !photo) {
      await sendMessage(message.chat.id, "Kirim foto dengan caption promosi. Atau tekan BATALKAN.", { reply_markup: adminCancelKeyboard });
      return true;
    }
    if (mode === "video" && !video) {
      await sendMessage(message.chat.id, "Kirim video dengan caption promosi. Atau tekan BATALKAN.", { reply_markup: adminCancelKeyboard });
      return true;
    }
    const caption = (message.caption || "").trim();
    if (!caption) {
      await sendMessage(message.chat.id, "⚠️ Tambahkan teks promosi pada caption foto/video, lalu kirim ulang.", { reply_markup: adminCancelKeyboard });
      return true;
    }
    await publishPromotion(message.chat.id, caption, photo
      ? { type: "photo", fileId: photo.file_id }
      : { type: "video", fileId: video.file_id });
    await clearAdminPromoMode(ADMIN_ID);
    await showAdminPanel(message.chat.id);
    return true;
  }

  if (mode === "text") {
    if (!message.text || message.text.startsWith("/")) {
      await sendMessage(message.chat.id, "Kirim teks promosi biasa, tanpa perintah. Atau tekan BATALKAN.", { reply_markup: adminCancelKeyboard });
      return true;
    }
    await publishPromotion(message.chat.id, message.text, null);
    await clearAdminPromoMode(ADMIN_ID);
    await showAdminPanel(message.chat.id);
    return true;
  }

  return false;
}
async function handleAdminReply(message) {
  if (String(message.from?.id) !== ADMIN_ID) return false;

  const repliedMessageId = message.reply_to_message?.message_id;
  const replyText = (message.text || message.caption || "").trim();
  if (repliedMessageId) {
    const targetUser = await getSupportUserByAdminMessage(repliedMessageId);
    if (targetUser) {
      await tg("copyMessage", {
        chat_id: targetUser,
        from_chat_id: message.chat.id,
        message_id: message.message_id
      });
      await sendMessage(message.chat.id, "✅ Pesan berhasil diteruskan kepada pengguna.");
      return true;
    }
  }

  const targetUser = await getAdminReplyTarget(ADMIN_ID);
  if (!targetUser) return false;

  if (message.text === "/cancel" || message.text === "/done") {
    await clearAdminReplyTarget(ADMIN_ID);
    await sendMessage(message.chat.id, "❎ Mode balas dibatalkan.");
    return true;
  }

  const hasContent = Boolean(
    message.text || message.photo || message.video || message.document ||
    message.audio || message.voice || message.animation || message.sticker
  );
  if (!hasContent) {
    await sendMessage(message.chat.id,
      "Kirim teks, foto, video, atau dokumen untuk pengguna tersebut. Ketik /cancel untuk membatalkan."
    );
    return true;
  }

  await tg("copyMessage", {
    chat_id: targetUser,
    from_chat_id: message.chat.id,
    message_id: message.message_id
  });
  await clearAdminReplyTarget(ADMIN_ID);
  await sendMessage(message.chat.id, "✅ Pesan berhasil dikirim kepada pengguna.");
  return true;
}

async function handleMessage(message) {
  if (!message?.chat || !message.from) return;

  // This bot is intended for private chats only. Ignore all group/channel
  // updates so users' uploads or service events cannot trigger replies there.
  if (message.chat.type !== "private") return;

  const chatId = message.chat.id;
  const user = message.from;

  if (await handleAdminCommand(message)) return;
  if (await handleAdminReply(message)) return;

  if (message.text?.startsWith("/start")) {
    await upsertUser(user);
    await setSupportMode(user.id, false);
    await welcome(chatId, user);
    return;
  }

  if (message.text?.startsWith("/help")) {
    await setSupportMode(user.id, true);
    await sendMessage(chatId, "🆘 <b>PUSAT BANTUAN SAKURAJAPAN</b>\n\nKirim pertanyaan atau jelaskan masalahmu melalui teks. Kamu juga bisa melampirkan foto, video, atau dokumen agar admin lebih mudah memahami masalahnya.\n\nKetik /cancel untuk mengakhiri sesi.", {
      reply_markup: supportKeyboard
    });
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
    await sendMessage(chatId, "✅ Bukti pembayaran sudah dikirim ke admin untuk diperiksa. Mohon tunggu konfirmasi.", {
      reply_markup: backHomeKeyboard
    });
  }
}

async function handleCallback(query) {
  const data = query.data || "";
  const queryMessage = query.message;
  const chatId = queryMessage?.chat?.id;
  const userId = String(query.from.id);

  try {
    if (data.startsWith("admin:")) {
      if (userId !== ADMIN_ID) {
        await tg("answerCallbackQuery", { callback_query_id: query.id, text: "Akses ditolak." });
        return;
      }
      const action = data.split(":")[1];
      if (action === "stats") {
        const stats = await getAdminStats();
        await sendMessage(chatId, formatAdminStats(stats), { reply_markup: { inline_keyboard: [[{ text: "⬅️ KEMBALI KE PANEL", callback_data: "admin:panel" }]] } });
      } else if (action === "panel") {
        await showAdminPanel(chatId);
      } else if (action === "promo_photo" || action === "promo_video" || action === "promo_text") {
        const mode = action.replace("promo_", "");
        await setAdminPromoMode(ADMIN_ID, mode);
        const prompt = mode === "photo"
          ? "🖼️ <b>Promosi foto</b>\n\nSekarang kirim foto dengan teks promosi pada bagian caption."
          : mode === "video"
            ? "🎬 <b>Promosi video</b>\n\nSekarang kirim video dengan teks promosi pada bagian caption."
            : "✍️ <b>Promosi teks</b>\n\nSekarang kirim teks promosi yang ingin dipublikasikan.";
        await sendMessage(chatId, prompt, { reply_markup: adminCancelKeyboard });
      } else if (action === "promo_banner") {
        await publishPromotion(chatId, "", null);
        await showAdminPanel(chatId);
      } else if (action === "cancel_promo") {
        await clearAdminPromoMode(ADMIN_ID);
        await sendMessage(chatId, "❎ Promosi dibatalkan.");
        await showAdminPanel(chatId);
      } else if (action === "close") {
        await clearAdminPromoMode(ADMIN_ID);
        await sendMessage(chatId, "Panel admin ditutup.");
      }
      await tg("answerCallbackQuery", { callback_query_id: query.id });
      return;
    }

    if (data === "home") {
      await setSupportMode(userId, false);
      await editPhotoScreen(queryMessage, WELCOME_BANNER_URL, welcomeCaption(), homeKeyboard);
    } else if (data === "tutorial") {
      await showTutorial(queryMessage);
    } else if (data === "buy") {
      await startPurchase(queryMessage, userId);
    } else if (data === "help") {
      await showSupportScreen(queryMessage, userId);
    } else if (data === "paid:" || data.startsWith("paid:")) {
      await showPaidInstructions(queryMessage);
    } else if (data.startsWith("admin_reply:")) {
      if (userId !== ADMIN_ID) {
        await tg("answerCallbackQuery", { callback_query_id: query.id, text: "Akses ditolak." });
        return;
      }
      const targetUser = data.split(":")[1];
      if (!/^\d+$/.test(targetUser)) {
        await tg("answerCallbackQuery", { callback_query_id: query.id, text: "ID pengguna tidak valid." });
        return;
      }
      await setAdminReplyTarget(ADMIN_ID, targetUser);
      await sendMessage(chatId, `💬 <b>MODE BALAS PENGGUNA AKTIF</b>\n\nKirim teks, foto, video, atau dokumen untuk pengguna Telegram ID <code>${targetUser}</code>.\n\nPesan berikutnya akan diteruskan kepada pengguna. Ketik /cancel untuk membatalkan.`);
      await tg("answerCallbackQuery", { callback_query_id: query.id, text: "Mode balas aktif." });
      return;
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
            `🌸 <a href="${APP_URL}">BUKA APLIKASI SAKURAJAPAN</a>`,
            { reply_markup: backHomeKeyboard }
          );
        }
      } else {
        targetUser = await rejectPayment(paymentId, userId);
        if (targetUser) {
          await sendMessage(targetUser, "❌ Bukti pembayaran belum dapat disetujui. Silakan hubungi admin untuk pemeriksaan lebih lanjut.", {
            reply_markup: backHomeKeyboard
          });
        }
      }

      await tg("answerCallbackQuery", {
        callback_query_id: query.id,
        text: targetUser ? (action === "approve" ? "Pembayaran disetujui." : "Pembayaran ditolak.") : "Transaksi sudah diproses atau tidak ditemukan."
      });
      if (targetUser && queryMessage?.message_id) {
        await tg("editMessageReplyMarkup", {
          chat_id: queryMessage.chat.id,
          message_id: queryMessage.message_id,
          reply_markup: { inline_keyboard: [] }
        });
      }
      return;
    }
    await tg("answerCallbackQuery", { callback_query_id: query.id });
  } catch (error) {
    console.error("Telegram callback failed:", error);
    await tg("answerCallbackQuery", {
      callback_query_id: query.id,
      text: "Maaf, terjadi kesalahan. Silakan coba lagi."
    }).catch(() => {});
  }
}

export async function handleTelegramUpdate(update) {
  await ensureSchema();
  if (update?.message) await handleMessage(update.message);
  if (update?.callback_query) await handleCallback(update.callback_query);
}
