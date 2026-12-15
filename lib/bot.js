import { EXTRA_KNOWLEDGE } from "./knowledge.js";
import {
  ensureSchema, upsertUser, getAccess, createPayment, getPayment,
  attachProof, approvePayment, rejectPayment,
  setSupportMode, isSupportMode, saveSupportMessage,
  getSupportUserByAdminMessage, setAdminReplyTarget,
  getAdminReplyTarget, clearAdminReplyTarget, getAdminStats,
  setAdminPromoMode, getAdminPromoMode, clearAdminPromoMode,
  touchUser, setBroadcastOptIn, createBroadcastDraft, getBroadcastDraft,
  clearBroadcastDraft, createBroadcastJob, getBroadcastJob,
  getNextBroadcastUsers, advanceBroadcastJob, markUserBlocked,
  cancelBroadcastJob, getManagedUsers, searchManagedUsers,
  getManagedUser, getAllManagedUsersForExport
} from "./db.js";
import { tg, sendMessage, sendDocumentBuffer } from "./telegram.js";

const ADMIN_ID = String(process.env.ADMIN_TELEGRAM_ID || "1517168249");
const PAYMENT_PROOF_CHANNEL_ID = String(process.env.PAYMENT_PROOF_CHANNEL_ID || "").trim();
const PUBLIC_PROMO_CHANNEL_ID = String(process.env.PUBLIC_PROMO_CHANNEL_ID || "").trim();
const BOT_PUBLIC_USERNAME = String(process.env.BOT_PUBLIC_USERNAME || "sakurajapannbot").replace(/^@/, "").trim();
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
    [{ text: "🆘 PUSAT BANTUAN", url: "https://t.me/cssakurajapanbot" }]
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
    [{ text: "👥 MANAJEMEN PENGGUNA", callback_data: "admin:users" }],
    [
      { text: "🖼️ PROMOSI FOTO", callback_data: "admin:promo_photo" },
      { text: "🎬 PROMOSI VIDEO", callback_data: "admin:promo_video" }
    ],
    [{ text: "✍️ PROMOSI TEKS", callback_data: "admin:promo_text" }],
    [{ text: "🌸 KIRIM BANNER", callback_data: "admin:promo_banner" }],
    [{ text: "📣 SIARAN KE PENGGUNA", callback_data: "admin:broadcast" }],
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

async function showManagedUsers(chatId, page = 0) {
  const result = await getManagedUsers(page, 8);
  const lines = result.rows.map((u,i) => { const name=[u.first_name,u.username?`@${u.username}`:null].filter(Boolean).join(" · ")||"Tanpa nama"; const status=u.is_blocked?"🚫 Tidak dapat dihubungi":u.broadcast_opt_in?"🔔 Siaran aktif":"🔕 Siaran nonaktif"; return `${i+1+page*8}. <b>${escapeHtml(name)}</b>\n   ID: <code>${u.telegram_id}</code> · ${status}`; });
  const pages=Math.max(1,Math.ceil(result.total/result.pageSize)); const nav=[];
  if(page>0) nav.push({text:"⬅️ Sebelumnya",callback_data:`admin:users_page:${page-1}`});
  if(page+1<pages) nav.push({text:"Berikutnya ➡️",callback_data:`admin:users_page:${page+1}`});
  const keyboard=[[{text:"🔎 CARI PENGGUNA",callback_data:"admin:users_search"}],nav,[{text:"📥 EKSPOR CSV",callback_data:"admin:users_export"}],[{text:"⬅️ KEMBALI KE PANEL",callback_data:"admin:panel"}]].filter(r=>r.length);
  await sendMessage(chatId,`👥 <b>DAFTAR PENGGUNA</b>\nTotal: <b>${result.total}</b>\nHalaman: ${page+1}/${pages}\n\n${lines.join("\n\n")||"Belum ada pengguna."}`,{reply_markup:{inline_keyboard:keyboard}});
}
async function showManagedUserDetail(chatId,id) {
  const u=await getManagedUser(id); if(!u) return sendMessage(chatId,"Pengguna tidak ditemukan.");
  const date=v=>v?new Date(v).toLocaleString("id-ID",{timeZone:"Asia/Jakarta"}):"Belum tersedia";
  await sendMessage(chatId,"👤 <b>DETAIL PENGGUNA</b>\n\n"+`Nama: ${escapeHtml(u.first_name||"-")}\nUsername: ${u.username?"@"+escapeHtml(u.username):"-"}\nTelegram ID: <code>${u.telegram_id}</code>\nJumlah /start: ${Number(u.start_count||0)}\nAkses lifetime: ${u.has_lifetime_access?"Ya":"Tidak"}\nIzin siaran: ${u.broadcast_opt_in?"Aktif":"Nonaktif"}\nStatus blokir: ${u.is_blocked?"Tidak dapat dihubungi":"Tidak terdeteksi"}\nInteraksi terakhir: ${date(u.last_interaction_at)}\nTerdaftar: ${date(u.created_at)}`,{reply_markup:{inline_keyboard:[[{text:"💬 BALAS PENGGUNA",callback_data:`admin:reply_user:${u.telegram_id}`}],[{text:"⬅️ KEMBALI KE DAFTAR",callback_data:"admin:users"}]]}});
}
function csvCell(v){const s=v==null?"":String(v);return '"'+s.replace(/"/g,'""')+'"';}
async function exportManagedUsers(chatId){const rows=await getAllManagedUsersForExport();const cols=["telegram_id","username","first_name","start_count","broadcast_opt_in","is_blocked","last_interaction_at","created_at"];const csv="\uFEFF"+[cols.join(","),...rows.map(r=>cols.map(c=>csvCell(r[c])).join(","))].join("\r\n");await sendDocumentBuffer(chatId,"sakurajapan-users.csv",csv,`Ekspor data pengguna: ${rows.length} baris.`);}
async function showManagedUserSearch(chatId,users,term){const lines=users.map((u,i)=>`${i+1}. <b>${escapeHtml([u.first_name,u.username?`@${u.username}`:null].filter(Boolean).join(" · ")||"Tanpa nama")}</b>\n   ID: <code>${u.telegram_id}</code>`);const keyboard=users.map(u=>[{text:String(u.first_name||u.username||u.telegram_id).slice(0,40),callback_data:`admin:user_view:${u.telegram_id}`}]);keyboard.push([{text:"⬅️ KEMBALI KE DAFTAR",callback_data:"admin:users"}]);await sendMessage(chatId,`🔎 <b>HASIL PENCARIAN</b>\nKata kunci: ${escapeHtml(term)}\n\n${lines.join("\n\n")||"Tidak ada hasil."}`,{reply_markup:{inline_keyboard:keyboard}});}

function formatAdminStats(stats) {
  const count = (value) => money(Number(value || 0));
  return (
    "📊 <b>STATISTIK SAKURAJAPAN</b>\n\n" +
    "👥 <b>Pengguna terdaftar:</b> " + count(stats.unique_users) + "\n" +
    "📣 <b>Dapat menerima siaran:</b> " + count(stats.reachable_users) + "\n" +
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
    inline_keyboard: [[{ text: "🌸 BUY APP", url: botUrl }]]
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

function normalizeKnowledgeText(value) {
  return String(value ?? "")
    .toLocaleLowerCase("id-ID")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function findKnowledgeMatch(question) {
  const q = normalizeKnowledgeText(question);
  if (!q) return null;

  const stopWords = new Set([
    "apa", "itu", "yang", "dan", "atau", "di", "ke", "dari", "untuk",
    "dengan", "bagaimana", "mengapa", "kenapa", "kapan", "siapa",
    "jelaskan", "tolong", "dong", "sih", "ya", "saya", "aku", "kamu",
    "adalah", "cara", "kah", "tentang", "jelasin", "maksud", "arti"
  ]);
  const queryTokens = [...new Set(q.split(/\s+/).filter(t => t.length > 1 && !stopWords.has(t)))];
  if (!queryTokens.length) return null;

  const rows = Array.isArray(EXTRA_KNOWLEDGE) ? EXTRA_KNOWLEDGE : [];
  const ranked = [];

  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 3) continue;
    const [rawTerms, category, answerText] = row;
    if (typeof rawTerms !== "string" || !rawTerms.trim() ||
        typeof category !== "string" || typeof answerText !== "string" || !answerText.trim()) continue;

    let bestTermScore = 0;
    let bestTermLength = 0;
    for (const rawTerm of rawTerms.split(";")) {
      const term = normalizeKnowledgeText(rawTerm);
      if (!term) continue;
      const termTokens = [...new Set(term.split(/\s+/).filter(t => t.length > 1 && !stopWords.has(t)))];
      if (!termTokens.length) continue;

      // Exact phrase is strongest. Partial matches must cover most of both query and topic.
      if (q === term || (` ${q} `).includes(` ${term} `)) {
        const exactScore = q === term ? 1 : Math.min(0.98, 0.88 + term.length / 500);
        if (exactScore > bestTermScore) {
          bestTermScore = exactScore;
          bestTermLength = termTokens.length;
        }
        continue;
      }

      const overlap = termTokens.filter(t => queryTokens.includes(t)).length;
      if (!overlap) continue;
      const termCoverage = overlap / termTokens.length;
      const queryCoverage = overlap / queryTokens.length;
      const precision = overlap / Math.max(termTokens.length, queryTokens.length);
      const score = 0.55 * termCoverage + 0.35 * queryCoverage + 0.10 * precision;
      if (score > bestTermScore) {
        bestTermScore = score;
        bestTermLength = termTokens.length;
      }
    }
    if (bestTermScore > 0) ranked.push({ score: bestTermScore, category, answer: answerText, termLength: bestTermLength });
  }

  ranked.sort((a, b) => b.score - a.score || b.termLength - a.termLength);
  if (!ranked.length) return null;

  const best = ranked[0];
  const second = ranked[1];
  // Require meaningful coverage and a clear lead over another possible topic.
  if (best.score < 0.76) return null;
  if (second && best.score < 0.97 && (best.score - second.score) < 0.12) return null;
  return { score: best.score, category: best.category, answer: best.answer };
}

function getRuleBasedSupportAnswer(userText) {
  const text = String(userText || "").toLocaleLowerCase("id-ID").trim();
  const has = (...words) => words.some((word) => {
    const needle = String(word).toLocaleLowerCase("id-ID").trim();
    if (!needle) return false;
    if (/^[\p{L}\p{N}]{1,3}$/u.test(needle)) {
      const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, "u").test(text);
    }
    return text.includes(needle);
  });
  const answer = (category, message, playful = false) => {
    const jokes = [
      "Semangat! Otak juga perlu pemanasan, bukan cuma HP. 😄",
      "Pelan-pelan saja. Bahkan sushi juga dibuat satu gulungan demi satu gulungan. 🍣",
      "Belajar sedikit setiap hari lebih baik daripada menghafal semuanya lalu lupa sebelum tidur. 😆",
      "Tidak harus langsung jago. Anime juga punya episode latihan. 🌸"
    ];
    const serious = /kesehatan|keselamatan|keuangan|keamanan|pembayaran|karier|hukum|darurat/i.test(category);
    const joke = playful && !serious && Math.random() < 0.55
      ? "\n\n😄 Catatan kecil: belajar itu seperti update aplikasi—sedikit demi sedikit, asal jangan di-skip terus."
      : "";
    return { category, answer: "📚 <b>" + escapeHtml(category) + "</b>\n\n" + message + joke };
  };

  if (!text) return answer("Pertanyaan kosong",
    "Tulis pertanyaanmu, ya! Contoh: Apa arti arigatou? Bagaimana belajar Kanji? Atau kenapa kucing Jepang suka bilang nyan? 😺");

  // Kalkulator aritmetika sederhana tanpa eval atau eksekusi kode.
  const mathMatch = text.match(/(?:berapa|hitung|hasil dari|\?)?\s*(-?\d+(?:[.,]\d+)?)\s*([+*/x×÷-])\s*(-?\d+(?:[.,]\d+)?)(?:\s*\??)?$/i);
  if (mathMatch) {
    const left = Number(mathMatch[1].replace(",", "."));
    const right = Number(mathMatch[3].replace(",", "."));
    const op = mathMatch[2];
    if (Number.isFinite(left) && Number.isFinite(right) && !((op === "/" || op === "÷") && right === 0)) {
      let value;
      if (op === "+") value = left + right;
      else if (op === "-") value = left - right;
      else if (op === "*" || op.toLowerCase() === "x" || op === "×") value = left * right;
      else value = left / right;
      if (Number.isFinite(value)) return answer("Matematika", `${left} ${op} ${right} = ${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 8 }).format(value)}.`, true);
    }
  }

  // Intent sampah Jepang: pisahkan cara, kategori, dan jadwal agar jawabannya tidak seragam.
  if (/sampah/.test(text) && /(jepang|japanese|aturan|memilah|pemisahan|buang|membuang|jadwal|kategori|dipisahkan|pengambilan)/.test(text)) {
    const asksSchedule = /(kapan|jadwal|hari apa|hari pengambilan|jam berapa|pukul berapa|hari dan jam)/.test(text);
    const asksCategory = /(kategori|jenis|dipisahkan menjadi|dipilah menjadi|macam|kelompok|apa saja)/.test(text);

    if (asksSchedule) {
      const cityMatch = text.match(/\b(tokyo|osaka|kyoto|nagoya|yokohama|sapporo|kobe|fukuoka|sendai|hiroshima)\b/i);
      if (!cityMatch) {
        return answer("Jadwal Sampah di Jepang",
          "Jadwal pengambilan sampah tidak sama di seluruh Jepang. Hari dan jamnya ditentukan oleh pemerintah kota, bahkan dapat berbeda menurut distrik atau lingkungan tempat tinggal.\n\nKamu tinggal di kota atau distrik mana? Sebutkan nama wilayahnya agar saya bisa membantu mengarahkan pencarian ke kalender resmi setempat. Saya tidak akan menebak jadwalnya.");
      }
      return answer("Jadwal Sampah di Jepang",
        `Kamu menyebut ${cityMatch[0]}. Jadwal pengambilan tetap perlu diperiksa berdasarkan distrik/alamat lingkungan dan jenis sampah. Kalender resmi pemerintah kota setempat adalah acuan yang tepat; saya tidak memiliki jadwal terkini yang terverifikasi untuk wilayah tersebut.`);
    }

    if (asksCategory) {
      return answer("Kategori Sampah di Jepang",
        "Pembagian yang umum dijumpai di sejumlah daerah Jepang meliputi:\n• 可燃ごみ (kanen gomi): sampah yang dapat dibakar.\n• 不燃ごみ (funen gomi): sampah yang tidak dapat dibakar.\n• 資源ごみ (shigen gomi): barang daur ulang, seperti botol, kaleng, atau kertas tertentu.\n• 粗大ごみ (sodai gomi): barang berukuran besar.\n\nContoh dan nama kategori tidak seragam di semua kota. Plastik, botol, dan kemasan bisa memiliki aturan terpisah. Ikuti panduan resmi pemerintah kota tempat tinggalmu.");
    }

    return answer("Cara Membuang Sampah di Jepang",
      "Secara umum, langkahnya adalah: 1) pilah sampah sesuai kategori daerah; 2) gunakan kantong atau wadah yang diwajibkan jika ada; 3) keluarkan pada hari dan jam yang ditentukan; dan 4) letakkan di titik pengumpulan yang ditetapkan.\n\nBarang besar, baterai, elektronik, dan bahan tertentu dapat memiliki prosedur khusus. Aturan, kantong, dan lokasi pengumpulan berbeda menurut pemerintah kota atau lingkungan, jadi periksa panduan resmi tempat tinggalmu.");
  }
  if (/てください|て下さい|te kudasai|bentuk te.*permintaan|meminta.*bahasa jepang/.test(text)) {
    return answer("Bunpou — ～てください",
      "Pola ～てください (te kudasai) digunakan untuk meminta seseorang melakukan sesuatu secara sopan. Bentuknya: kata kerja bentuk て + ください.\n\nContoh:\n• 見てください (mite kudasai) = Tolong lihat.\n• 書いてください (kaite kudasai) = Tolong tulis.\n• ゆっくり話してください (yukkuri hanashite kudasai) = Tolong bicara pelan-pelan.\n\nCara membuatnya: ubah kata kerja ke bentuk て, lalu tambahkan ください. Untuk situasi sangat formal, ada ungkapan yang lebih halus.");
  }
  if (/arubaito|アルバイト|バイト|kerja paruh waktu|pekerjaan paruh waktu/.test(text)) {
    return answer("Pekerjaan Jepang — Arubaito",
      "アルバイト (arubaito), sering disingkat バイト (baito), berarti pekerjaan paruh waktu. Istilah ini umum untuk pekerjaan dengan jam terbatas, misalnya di restoran, toko, atau konbini.\n\nPelajar internasional harus memeriksa izin kerja dan batas jam kerja sesuai status tinggal serta aturan resmi Jepang yang terbaru.");
  }
  if (/membungkuk|ojigi|お辞儀/.test(text)) {
    return answer("Budaya Jepang — Ojigi",
      "お辞儀 (ojigi) adalah gestur membungkuk untuk memberi salam, berterima kasih, meminta maaf, atau menunjukkan rasa hormat. Kedalaman dan lamanya membungkuk menyesuaikan situasi, hubungan sosial, dan tingkat formalitas.");
  }
  if (/membangun kota|kota di mars|koloni di mars|permukiman di mars|kota mars/.test(text)) {
    return answer("Pertanyaan terbuka — Kota di Mars",
      "Membangun kota di Mars masih merupakan gagasan masa depan, bukan sesuatu yang sudah dapat dilakukan saat ini. Tantangannya mencakup radiasi, suhu sangat rendah, atmosfer tipis, air, pangan, energi, transportasi, dan perlindungan manusia. Saya belum memiliki rancangan teknis terverifikasi untuk membangun kota di sana.");
  }

  // Pertemanan dan hubungan sosial lintas budaya: jawab secara realistis dan aman.
  if (/(cari|mencari|punya|mendapatkan|ingin|mau).{0,35}(pacar|pasangan|kekasih).{0,45}(jepang|orang jepang|warga jepang)/.test(text) ||
      /(pacar|pasangan|kekasih).{0,35}(jepang|orang jepang|warga jepang)/.test(text)) {
    return answer("Pertemanan dan Hubungan dengan Orang Jepang",
      "Kalau ingin mengenal orang Jepang, mulailah dari pertemanan yang tulus—bukan menganggap kewarganegaraan sebagai jaminan sifat atau kecocokan seseorang.\n\nBeberapa cara yang sehat untuk berkenalan:\n• Ikut komunitas bahasa, kelas, kegiatan budaya, atau grup hobi yang terbuka dan sesuai usiamu.\n• Mulai percakapan dari minat bersama, misalnya musik, anime, makanan, olahraga, atau belajar bahasa.\n• Gunakan bahasa yang sopan, dengarkan lawan bicara, dan jangan memaksa jika mereka tidak tertarik.\n• Bangun kepercayaan secara bertahap; hubungan yang baik membutuhkan ketertarikan dan rasa hormat dari kedua pihak.\n\nJaga privasi saat berkenalan online: jangan membagikan alamat, lokasi langsung, nomor pribadi, dokumen, atau foto sensitif. Jika ingin bertemu seseorang yang dikenal online, libatkan orang dewasa tepercaya dan pilih tempat umum yang aman. Tidak ada cara yang menjamin seseorang akan menjadi pasanganmu.");
  }
  if (/(cari|mencari|kenalan|berteman|membuat teman|punya teman).{0,45}(orang jepang|teman jepang|warga jepang|orang dari jepang)/.test(text) ||
      /(orang jepang|teman jepang).{0,40}(berteman|kenalan|cari teman)/.test(text)) {
    return answer("Cara Berkenalan dengan Orang Jepang",
      "Mulailah dari kegiatan yang punya minat bersama, seperti komunitas bahasa, klub hobi, acara budaya, atau kelas. Perkenalkan diri dengan singkat, ajukan pertanyaan ringan, dan beri kesempatan orang lain untuk ikut berbicara.\n\nContoh pembuka: 日本語を勉強しています。よかったら、少しお話ししませんか。 (Nihongo o benkyou shite imasu. Yokattara, sukoshi ohanashi shimasen ka.) = Saya sedang belajar bahasa Jepang. Kalau berkenan, mau berbincang sebentar?\n\nHormati batas pribadi dan jangan memaksa jika orang tersebut tidak ingin melanjutkan percakapan. Saat berkenalan online, lindungi informasi pribadi dan minta bantuan orang dewasa tepercaya jika ada ajakan bertemu atau permintaan yang membuat tidak nyaman.");
  }
  if (/(budaya|kebiasaan|cara).{0,35}(pacaran|kencan|dating|hubungan).{0,25}(jepang|orang jepang)/.test(text) ||
      /(pacaran|kencan).{0,30}(di jepang|orang jepang)/.test(text)) {
    return answer("Budaya Kencan di Jepang",
      "Tidak ada satu pola yang mewakili semua orang Jepang. Cara orang membangun hubungan berbeda menurut kepribadian, usia, lingkungan, dan nilai masing-masing. Sebagian orang memilih mengenal sebagai teman lebih dulu; sebagian lain menyampaikan ketertarikan secara langsung.\n\nYang paling penting adalah komunikasi yang jujur, persetujuan yang jelas, saling menghormati, dan tidak menekan seseorang untuk membalas perasaan. Jangan menganggap kebiasaan di film atau anime sebagai gambaran pasti kehidupan nyata.");
  }
  if (/(kalimat|kata-kata|ungkapan).{0,35}(kenalan|memulai percakapan|ajak ngobrol).{0,35}(jepang|bahasa jepang)/.test(text)) {
    return answer("Kalimat untuk Memulai Percakapan",
      "Berikut beberapa ungkapan sopan:\n• はじめまして (Hajimemashite) = Salam kenal.\n• 日本語を勉強しています (Nihongo o benkyou shite imasu) = Saya sedang belajar bahasa Jepang.\n• 趣味は何ですか (Shumi wa nan desu ka) = Apa hobimu?\n• よかったら、少しお話ししませんか (Yokattara, sukoshi ohanashi shimasen ka) = Kalau berkenan, mau berbincang sebentar?\n\nGunakan dengan santai dan sesuai situasi. Jika lawan bicara tidak tertarik, hargai jawabannya.");
  }

  // Pencarian pengetahuan berdasarkan kemiripan istilah untuk variasi pertanyaan.
  const knowledgeMatch = findKnowledgeMatch(text);
  if (knowledgeMatch) return answer(knowledgeMatch.category, knowledgeMatch.answer);

  if (has("siapa kamu", "kamu siapa", "nama kamu", "bot apa", "siapa ini")) {
    return answer("Perkenalan bot",
      "Saya Asisten Sakurajapan 🌸, teman belajar bahasa Jepang di grup ini. Saya bukan sensei sungguhan, tetapi punya kumpulan panduan belajar. Kalau saya belum tahu jawabannya, saya akan mengaku—daripada sok pintar seperti kamus yang kehabisan halaman. 😄");
  }
  if (has("joke", "jokes", "bercanda", "lelucon", "humor", "cerita lucu", "tebak-tebakan")) {
    const jokes = [
      "Kenapa orang belajar bahasa Jepang suka bawa pensil? Karena takut salah tulis, nanti kanji-nya ikut tersinggung. ✏️😆",
      "Apa makanan favorit programmer Jepang? Sushi... karena semuanya harus di-roll out. 🍣",
      "Kenapa hiragana tidak pernah kesepian? Karena selalu punya banyak teman satu baris. 😄",
      "Apa bedanya belajar Kanji dan jatuh cinta? Kalau Kanji harus sering diulang supaya ingat. 🌸"
    ];
    return answer("Humor Sakurajapan", jokes[Math.floor(Math.random() * jokes.length)]);
  }
  if (has("halo", "hai", "hello", "こんにちは", "おはよう", "selamat pagi", "selamat siang", "selamat malam")) {
    return answer("Sapaan",
      "Halo juga! 🌸 Kon'nichiwa! Mau belajar bahasa Jepang, tanya soal aplikasi, atau sekadar ngobrol? Saya siap membantu. Kalau ditanya resep rendang, mungkin saya perlu belajar dulu. 😄");
  }
  if (has("terima kasih", "arigatou", "arigato", "ありがとう")) {
    return answer("Ungkapan bahasa Jepang",
      "ありがとう (arigatou) berarti terima kasih. Bentuk lebih sopan: ありがとうございます (arigatou gozaimasu). Untuk membalasnya, kamu bisa mengatakan どういたしまして (dou itashimashite) = sama-sama.");
  }
  if (has("maaf", "sumimasen", "gomen", "すみません", "ごめんなさい")) {
    return answer("Ungkapan bahasa Jepang",
      "すみません (sumimasen) bisa berarti permisi atau maaf. ごめんなさい (gomen nasai) berarti maaf. Pilih ungkapan sesuai situasi—jangan sampai minta maaf ke mesin penjual otomatis karena snack-nya habis. 😄");
  }
  if (has("selamat pagi", "ohayou", "おはよう")) {
    return answer("Ungkapan bahasa Jepang", "おはようございます (ohayou gozaimasu) berarti selamat pagi dalam bentuk sopan. Bentuk santainya: おはよう (ohayou).");
  }
  if (has("selamat malam", "oyasumi", "おやすみ")) {
    return answer("Ungkapan bahasa Jepang", "こんばんは (konbanwa) berarti selamat malam sebagai sapaan. おやすみなさい (oyasuminasai) berarti selamat tidur.");
  }
  if (has("apa kabar", "genki", "元気")) {
    return answer("Ungkapan bahasa Jepang", "お元気ですか (おげんきですか / ogenki desu ka) berarti apa kabar? Jawaban sederhana: はい、元気です (hai, genki desu) = ya, saya baik.");
  }
  if (has("nama saya", "nama aku", "watashi wa", "perkenalan", "memperkenalkan diri", "jikoshoukai", "自己紹介")) {
    return answer("Perkenalan bahasa Jepang",
      "Contoh perkenalan sederhana:\n• はじめまして (Hajimemashite) = Salam kenal.\n• わたしは [nama] です (Watashi wa [nama] desu) = Saya [nama].\n• インドネシアから来ました (Indonesia kara kimashita) = Saya berasal dari Indonesia.\n• よろしくおねがいします (Yoroshiku onegaishimasu) = Senang berkenalan dengan Anda.", true);
  }
  if (has("hiragana", "ひらがな")) {
    return answer("Hiragana",
      "Hiragana adalah salah satu sistem tulisan Jepang yang digunakan untuk kata asli Jepang dan unsur tata bahasa. Lima vokal dasarnya:\nあ a · い i · う u · え e · お o\n\nTips: kuasai bentuk, bunyi, dan urutan goresan sedikit demi sedikit.", true);
  }
  if (has("katakana", "カタカナ")) {
    return answer("Katakana",
      "Katakana sering digunakan untuk kata serapan, nama asing, dan penekanan. Contoh:\n• コーヒー (koohii) = kopi\n• テレビ (terebi) = televisi\n• インドネシア (Indonesia) = Indonesia\n\nLatih membaca kata-kata yang sering kamu temui.", true);
  }
  if (has("beda hiragana", "perbedaan hiragana", "hiragana dan katakana", "katakana dan hiragana")) {
    return answer("Perbedaan tulisan",
      "Keduanya mewakili bunyi bahasa Jepang, tetapi penggunaannya berbeda:\n• Hiragana: kata asli Jepang dan unsur tata bahasa.\n• Katakana: kata serapan, nama asing, dan penekanan.\nContoh 'kopi': こーひー bukan bentuk standar; biasanya ditulis コーヒー (koohii).", true);
  }
  if (has("kanji", "漢字")) {
    return answer("Kanji",
      "Kanji adalah karakter yang digunakan untuk mewakili makna dalam bahasa Jepang. Satu kanji bisa memiliki beberapa cara baca.\nContoh:\n• 山 (やま / yama) = gunung\n• 水 (みず / mizu) = air\n• 日 (ひ / hi; にち / nichi) = matahari/hari\n\nBelajar kanji akan lebih mudah jika menghafal arti dan contoh katanya sekaligus.", true);
  }
  if (has("kotoba", "kosakata", "vocabulary", "tango")) {
    return answer("Kotoba",
      "Kotoba berarti kosakata. Contoh kosakata dasar:\n• ねこ (neko) = kucing\n• いぬ (inu) = anjing\n• みず (mizu) = air\n• ほん (hon) = buku\n• ともだち (tomodachi) = teman\n\nCoba buat satu kalimat dari kata yang kamu pelajari.", true);
  }
  if (has("bunpou", "bunpō", "tata bahasa", "grammar", "partikel", "wa dan ga", "は dan が")) {
    return answer("Bunpou",
      "Bunpou berarti tata bahasa. Pola dasar:\n• A は B です = A adalah B.\n• A の B = B milik/berhubungan dengan A.\n• A を たべます = makan A.\n\nは (wa) sering menandai topik, sedangkan が (ga) menandai subjek/fokus dalam konteks tertentu. Penggunaannya lebih luas daripada satu aturan singkat.", true);
  }
  if (has("kata kerja", "verb", "doushi", "動詞")) {
    return answer("Kata kerja",
      "Kata kerja Jepang disebut 動詞 (doushi). Contoh:\n• たべる (taberu) = makan\n• のむ (nomu) = minum\n• いく (iku) = pergi\n• みる (miru) = melihat\nBentuk sopan yang sering dipelajari pemula: たべます, のみます, いきます, みます.", true);
  }
  if (has("angka", "bilangan", "menghitung", "nomor dalam bahasa jepang")) {
    return answer("Angka Jepang",
      "Angka dasar Jepang:\n1 一 (いち / ichi)\n2 二 (に / ni)\n3 三 (さん / san)\n4 四 (よん / yon atau し / shi)\n5 五 (ご / go)\n6 六 (ろく / roku)\n7 七 (なな / nana atau しち / shichi)\n8 八 (はち / hachi)\n9 九 (きゅう / kyuu)\n10 十 (じゅう / juu)", true);
  }
  if (has("jam", "pukul berapa", "waktu dalam bahasa jepang", "menit")) {
    return answer("Waktu Jepang",
      "Untuk bertanya jam, gunakan 何時ですか (なんじですか / nanji desu ka) = pukul berapa? Contoh: 3時 (さんじ / sanji) = jam 3. Kata fun/pun dipakai untuk menit dan memiliki beberapa perubahan bunyi.");
  }
  if (has("makanan", "makan", "minum", "sushi", "ramen", "onigiri")) {
    return answer("Kosakata makanan",
      "Beberapa kosakata makanan:\n• ごはん (gohan) = nasi/makanan\n• すし (sushi) = sushi\n• ラーメン (raamen) = ramen\n• パン (pan) = roti\n• みず (mizu) = air\nJangan belajar saat lapar... nanti semua kosakata berubah jadi nama makanan. 😆", true);
  }
  if (has("anime", "manga", "otaku")) {
    return answer("Belajar dari budaya Jepang",
      "Anime dan manga bisa menjadi bahan belajar, terutama untuk mendengar ungkapan dan melihat konteks. Namun, bahasa santai atau slang dalam anime tidak selalu cocok dipakai dalam situasi formal. Tetap pelajari bentuk sopan juga.", true);
  }
  if (has("jlpt", "n5", "n4", "n3", "n2", "n1")) {
    return answer("JLPT",
      "JLPT adalah ujian kemampuan bahasa Jepang dengan level N5 sampai N1. N5 merupakan level dasar dan N1 paling tinggi. Persiapan umumnya mencakup kosakata, tata bahasa, membaca, dan menyimak. Sesuaikan target dengan kemampuanmu saat ini.", true);
  }
  if (has("kaiwa", "percakapan", "berbicara", "speaking")) {
    return answer("Kaiwa",
      "Kaiwa berarti percakapan. Contoh dialog:\nA: こんにちは！(Konnichiwa!) — Halo!\nB: こんにちは！お元気ですか。(Ogenki desu ka?) — Apa kabar?\nA: 元気です。ありがとう。(Genki desu. Arigatou.) — Baik, terima kasih.", true);
  }
  if (has("dokkai", "読解", "membaca teks", "pemahaman bacaan")) {
    return answer("Dokkai",
      "Dokkai adalah latihan membaca dan memahami teks. Strategi sederhana: baca keseluruhan teks, cari kata kunci, pahami gagasan utama, lalu periksa detail. Jangan berhenti di setiap kata yang belum dikenal.");
  }
  if (has("henkan", "konversi tulisan", "ubah tulisan")) {
    return answer("Henkan",
      "Henkan berarti konversi atau perubahan. Dalam belajar Jepang, istilah ini bisa merujuk pada mengubah bentuk tulisan atau input. Coba bagian Henkan di aplikasi untuk melihat latihan yang tersedia.");
  }
  if (has("materi", "pelajaran", "belajar", "kurikulum", "isi aplikasi")) {
    return answer("Materi Sakurajapan",
      "Sakurajapan menyediakan bagian Hiragana, Katakana, Kotoba, Bunpou, Kanji, Kaiwa, Dokkai, Henkan, serta kuis dan latihan. Kamu bisa mulai dari Hiragana dan Katakana, lalu lanjut ke kosakata dan tata bahasa.", true);
  }
  if (has("kuis", "quiz", "nilai", "skor", "jawaban", "soal", "latihan", "menulis", "susun kata")) {
    return answer("Kuis dan latihan",
      "Gunakan latihan untuk menguji pemahaman setelah mempelajari materi. Jika jawaban tidak tersimpan atau soal tidak tampil, muat ulang aplikasi dan coba lagi. Sebutkan nama latihan dan kendalanya jika masih bermasalah.");
  }
  if (has("sudah bayar", "sudah transfer", "habis bayar", "setelah bayar", "pembayaran", "qris", "bukti bayar", "bukti pembayaran", "belum aktif", "akses belum")) {
    return answer("Pembayaran dan aktivasi",
      "Pembayaran QRIS diperiksa secara manual oleh admin. Kirim bukti pembayaran melalui chat pribadi bot dan tunggu verifikasi. Untuk keamanan, jangan unggah bukti yang memuat data sensitif ke grup.");
  }
  if (has("login", "masuk akun", "tidak bisa masuk", "gagal masuk", "akun saya", "akses aplikasi", "link aplikasi")) {
    return answer("Login dan akses",
      "Buka https://sakurazen-bice.vercel.app/ menggunakan browser terbaru. Periksa koneksi internet dan pastikan pembayaran sudah disetujui. Jika masih gagal, kirim tangkapan layar pesan kesalahan kepada admin melalui chat pribadi.");
  }
  if (has("tidak bisa buka", "tidak terbuka", "aplikasi error", "blank", "layar putih", "loading", "lemot", "crash", "browser")) {
    return answer("Masalah aplikasi",
      "Coba muat ulang halaman, periksa koneksi internet, dan buka kembali menggunakan Chrome di Android atau Safari di iPhone. Jika masih bermasalah, kirim tangkapan layar dan sebutkan perangkat yang digunakan.");
  }
  if (has("harga", "berapa", "beli", "buy now", "akses seumur hidup", "sekali bayar", "rp40", "40.000")) {
    return answer("Harga dan pembelian",
      "Harga promo Sakurajapan Rp40.000 dari harga normal Rp200.000 (hemat 80%), untuk akses seumur hidup dengan satu kali pembayaran melalui QRIS. Bukti pembayaran diperiksa manual oleh admin.");
  }
  if (has("tutorial", "pasang", "instal", "install", "layar utama", "home screen")) {
    return answer("Tutorial pemasangan",
      "Tekan tombol TUTORIAL pada menu utama bot. Android menggunakan Chrome, sedangkan iPhone menggunakan Safari untuk menambahkan Sakurajapan ke layar utama.");
  }
  if (has("admin", "hubungi", "bantuan", "komplain", "kontak")) {
    return answer("Pusat bantuan",
      "Untuk masalah transaksi, bukti pembayaran, atau akses akun, buka chat pribadi dengan bot Sakurajapan lalu pilih PUSAT BANTUAN. Admin dapat membantu memeriksa kendalamu.");
  }

  // Pengetahuan umum offline: jawaban ringkas berbasis kata kunci, tanpa API eksternal.
  if (has("matahari", "planet", "tata surya", "bumi mengelilingi", "mars", "jupiter", "saturnus")) {
    return answer("Astronomi", "Tata Surya terdiri dari Matahari dan benda-benda langit yang terikat gravitasinya. Ada delapan planet. Bumi membutuhkan sekitar 365,25 hari untuk mengelilingi Matahari, sedangkan satu rotasi Bumi berlangsung sekitar 24 jam.", true);
  }
  if (has("bulan", "gerhana bulan", "fase bulan")) {
    return answer("Astronomi", "Bulan tidak menghasilkan cahaya sendiri; kita melihat cahaya Matahari yang dipantulkan permukaannya. Bentuk fase Bulan yang terlihat berubah karena posisi relatif Matahari, Bumi, dan Bulan.");
  }
  if (has("bintang", "galaksi", "bima sakti", "lubang hitam", "black hole")) {
    return answer("Astronomi", "Bintang adalah bola gas panas yang menghasilkan energi melalui proses fusi nuklir di intinya. Tata Surya berada di Galaksi Bima Sakti. Lubang hitam adalah wilayah ruang-waktu dengan gravitasi sangat kuat sehingga cahaya pun tidak dapat lolos setelah melewati batas tertentu.");
  }
  if (has("gravitasi", "gaya gravitasi", "berat dan massa")) {
    return answer("Fisika", "Gravitasi adalah interaksi tarik-menarik antara benda bermassa. Massa mengukur banyaknya materi dan biasanya tetap, sedangkan berat adalah gaya gravitasi pada benda sehingga dapat berubah menurut lokasi.");
  }
  if (has("listrik", "arus listrik", "tegangan", "ohm", "watt")) {
    return answer("Fisika", "Arus listrik adalah aliran muatan listrik. Tegangan menyatakan beda potensial, hambatan menghambat arus, dan daya menunjukkan laju penggunaan energi. Dalam rangkaian sederhana, Hukum Ohm ditulis V = I × R.");
  }
  if (has("atom", "molekul", "unsur kimia", "periodik")) {
    return answer("Kimia", "Atom adalah unit dasar suatu unsur. Atom tersusun dari proton, neutron, dan elektron. Molekul terbentuk ketika dua atau lebih atom terikat secara kimia, misalnya H₂O adalah molekul air.");
  }
  if (has("air mendidih", "titik didih", "menguap", "penguapan", "kondensasi")) {
    return answer("Sains sehari-hari", "Air murni mendidih sekitar 100°C pada tekanan udara 1 atmosfer. Di tempat yang lebih tinggi, tekanan udara lebih rendah sehingga titik didih air juga lebih rendah. Penguapan dapat terjadi bahkan sebelum air mencapai titik didih.");
  }
  if (has("fotosintesis", "tumbuhan membuat makanan", "klorofil")) {
    return answer("Biologi", "Fotosintesis adalah proses tumbuhan menggunakan energi cahaya untuk mengubah air dan karbon dioksida menjadi gula, sambil melepaskan oksigen. Klorofil membantu menangkap energi cahaya.");
  }
  if (has("dna", "gen", "kromosom", "keturunan")) {
    return answer("Biologi", "DNA menyimpan informasi genetik pada makhluk hidup. Bagian DNA yang membawa instruksi tertentu disebut gen, sedangkan kromosom adalah struktur DNA yang terorganisasi bersama protein.");
  }
  if (has("jantung", "darah", "peredaran darah")) {
    return answer("Biologi", "Jantung memompa darah melalui pembuluh darah. Darah membawa oksigen dan zat gizi ke jaringan serta membantu mengangkut zat sisa. Jika ada keluhan kesehatan pribadi, penjelasan bot tidak menggantikan pemeriksaan tenaga kesehatan.");
  }
  if (has("otak", "neuron", "saraf", "memori manusia")) {
    return answer("Biologi", "Otak adalah pusat pengolahan informasi dan pengendalian banyak fungsi tubuh. Neuron merupakan sel saraf yang berkomunikasi melalui sinyal listrik dan kimia.");
  }
  if (has("dinosaurus", "fosil", "zaman purba")) {
    return answer("Sejarah alam", "Fosil adalah sisa atau jejak organisme masa lampau yang terawetkan. Dinosaurus non-unggas punah sekitar 66 juta tahun lalu, sementara garis keturunan burung modern berasal dari dinosaurus theropoda.");
  }
  if (has("gempa", "tektonik", "lempeng bumi")) {
    return answer("Geografi dan bumi", "Gempa tektonik umumnya terjadi ketika tegangan di sepanjang patahan akibat pergerakan lempeng dilepaskan. Saat gempa terjadi, ikuti panduan keselamatan resmi setempat dan jauhi bangunan atau benda yang berpotensi jatuh.");
  }
  if (has("gunung berapi", "vulkanik", "erupsi", "magma", "lava")) {
    return answer("Geografi dan bumi", "Magma adalah batuan cair di bawah permukaan Bumi; ketika keluar ke permukaan disebut lava. Aktivitas gunung api dipengaruhi proses geologi. Saat ada erupsi, patuhi zona bahaya dan instruksi otoritas setempat.");
  }
  if (has("cuaca", "iklim", "pemanasan global", "perubahan iklim")) {
    return answer("Lingkungan", "Cuaca menggambarkan kondisi atmosfer dalam waktu singkat, sedangkan iklim adalah pola cuaca dalam jangka panjang. Pemanasan global terutama didorong peningkatan gas rumah kaca dari aktivitas manusia.");
  }
  if (has("samudra", "laut terdalam", "palung", "air laut")) {
    return answer("Geografi", "Bumi memiliki lima samudra: Pasifik, Atlantik, Hindia, Selatan, dan Arktik. Laut menutupi sebagian besar permukaan Bumi dan berperan penting dalam iklim serta ekosistem.");
  }
  if (has("negara terbesar", "negara terkecil", "benua", "ibukota", "ibu kota")) {
    return answer("Geografi umum", "Bumi memiliki tujuh benua dalam pembagian yang umum dipakai: Asia, Afrika, Amerika Utara, Amerika Selatan, Antarktika, Eropa, dan Australia. Jika kamu menyebutkan nama negara, saya bisa membantu menjelaskan ibu kota atau letaknya.");
  }
  if (has("indonesia merdeka", "proklamasi", "17 agustus 1945")) {
    return answer("Sejarah Indonesia", "Indonesia memproklamasikan kemerdekaan pada 17 Agustus 1945. Proklamasi dibacakan oleh Soekarno didampingi Mohammad Hatta di Jakarta.");
  }
  if (has("perang dunia pertama", "perang dunia kedua", "perang dunia 2")) {
    return answer("Sejarah dunia", "Perang Dunia I berlangsung pada 1914–1918 dan Perang Dunia II pada 1939–1945. Keduanya melibatkan banyak negara dan mengubah politik, masyarakat, serta tatanan internasional.");
  }
  if (has("matematika", "rumus luas", "luas persegi", "luas segitiga", "keliling")) {
    return answer("Matematika", "Rumus dasar: luas persegi = sisi × sisi; luas persegi panjang = panjang × lebar; luas segitiga = ½ × alas × tinggi; keliling persegi = 4 × sisi. Kirim angka soalnya agar saya bantu menghitung langkah demi langkah.");
  }
  if (has("persen", "persentase", "diskon", "potongan harga")) {
    return answer("Matematika sehari-hari", "Persentase berarti bagian dari 100. Cara menghitung diskon: nilai diskon = harga awal × persentase diskon ÷ 100; harga akhir = harga awal − nilai diskon. Kirim harga dan persentasenya jika ingin dihitung.");
  }
  if (has("pecahan", "desimal", "bilangan desimal")) {
    return answer("Matematika", "Pecahan menyatakan bagian dari keseluruhan. Untuk mengubah pecahan menjadi desimal, bagi pembilang dengan penyebut. Contoh: 1/4 = 1 ÷ 4 = 0,25.");
  }
  if (has("python", "javascript", "programming", "pemrograman", "coding", "kode program")) {
    return answer("Pemrograman", "Pemrograman adalah memberi instruksi kepada komputer melalui bahasa seperti Python atau JavaScript. Mulailah dari variabel, tipe data, kondisi, perulangan, fungsi, lalu latihan proyek kecil. Jika punya kode atau pesan error, kirim bagian yang tidak memuat kata sandi atau token rahasia.");
  }
  if (has("html", "css", "website", "web development", "buat website")) {
    return answer("Teknologi web", "HTML menyusun struktur halaman, CSS mengatur tampilan, dan JavaScript menambahkan interaksi. Website sederhana biasanya dimulai dari index.html, style.css, dan script.js.");
  }
  if (has("internet", "wifi", "wi-fi", "router", "jaringan")) {
    return answer("Teknologi", "Internet adalah jaringan global yang menghubungkan banyak jaringan komputer. Wi-Fi adalah teknologi jaringan lokal nirkabel; Wi-Fi bukan sinonim internet—perangkat bisa terhubung ke Wi-Fi meski koneksi internet sedang putus.");
  }
  if (has("ai", "artificial intelligence", "kecerdasan buatan", "machine learning", "chatbot")) {
    return answer("Teknologi AI", "AI adalah bidang teknologi yang membuat sistem melakukan tugas seperti mengenali pola, memahami bahasa, atau menghasilkan konten. Model AI dapat keliru, jadi periksa informasi penting dengan sumber tepercaya dan jangan masukkan data pribadi atau rahasia.");
  }
  if (has("password", "kata sandi", "akun diretas", "phishing", "penipuan online", "otp")) {
    return answer("Keamanan digital", "Jangan pernah membagikan OTP, PIN, atau kata sandi. Gunakan kata sandi unik, aktifkan autentikasi dua faktor, periksa alamat situs sebelum login, dan abaikan pesan yang mendesak meminta data rahasia. Admin resmi tidak perlu meminta OTP.");
  }
  if (has("komputer lambat", "laptop lambat", "pc lambat", "memori penuh", "penyimpanan penuh")) {
    return answer("Pemecahan masalah komputer", "Coba tutup aplikasi yang tidak digunakan, sisakan ruang penyimpanan, periksa aplikasi startup, dan mulai ulang perangkat. Hindari menghapus file sistem atau folder yang tidak kamu kenali.");
  }
  if (has("belajar efektif", "cara belajar", "susah menghafal", "mudah lupa", "fokus belajar")) {
    return answer("Tips belajar", "Coba belajar dalam sesi singkat, gunakan active recall dengan menguji diri tanpa melihat catatan, dan ulangi materi secara berkala. Tidur cukup dan jeda teratur membantu menjaga konsentrasi.", true);
  }
  if (has("manajemen waktu", "mengatur waktu", "prokrastinasi", "menunda pekerjaan")) {
    return answer("Produktivitas", "Pilih tiga tugas terpenting, pecah tugas besar menjadi langkah kecil, lalu tentukan waktu mulai yang jelas. Mulai selama lima menit sering membantu mengatasi rasa berat untuk memulai.");
  }
  if (has("komunikasi", "berbicara di depan umum", "public speaking", "presentasi")) {
    return answer("Komunikasi", "Untuk presentasi, susun pesan utama, beri tiga poin pendukung, gunakan contoh sederhana, dan akhiri dengan kesimpulan. Latihan dengan suara sendiri membantu menemukan bagian yang belum jelas.");
  }
  if (has("wawancara kerja", "interview kerja", "cv", "resume", "melamar kerja")) {
    return answer("Karier", "CV sebaiknya ringkas, jujur, dan disesuaikan dengan posisi yang dilamar. Saat wawancara, siapkan contoh pengalaman, jelaskan kontribusimu, dan ajukan pertanyaan yang relevan tentang pekerjaan.");
  }
  if (has("menabung", "tabungan", "anggaran", "budget", "mengatur uang")) {
    return answer("Keuangan dasar", "Mulailah dengan mencatat pemasukan dan pengeluaran, bedakan kebutuhan dan keinginan, lalu sisihkan tabungan sesuai kemampuan. Hindari keputusan keuangan hanya karena janji keuntungan besar atau tekanan orang lain.");
  }
  if (has("investasi", "saham", "reksa dana", "crypto", "kripto", "bitcoin")) {
    return answer("Literasi keuangan", "Investasi selalu memiliki risiko dan tidak ada keuntungan yang dijamin. Pelajari cara kerja produk, biaya, likuiditas, dan kemungkinan kehilangan uang. Waspadai skema yang menjanjikan profit pasti atau meminta transfer segera.");
  }
  if (has("demokrasi", "pemilu", "presiden", "pemerintah")) {
    return answer("Kewarganegaraan", "Demokrasi adalah sistem pemerintahan yang memberi warga peran dalam menentukan arah pemerintahan, biasanya melalui pemilihan dan partisipasi publik. Periksa informasi politik dari beberapa sumber tepercaya dan bedakan fakta dari opini.");
  }
  if (has("sampah plastik", "daur ulang", "recycle", "polusi", "lingkungan")) {
    return answer("Lingkungan", "Mengurangi sampah dari sumbernya biasanya lebih baik daripada hanya mengandalkan daur ulang. Gunakan ulang barang yang masih layak, pilah sampah sesuai fasilitas setempat, dan kurangi plastik sekali pakai.");
  }
  if (has("kucing", "anjing", "hewan peliharaan", "anjing menggonggong")) {
    return answer("Hewan", "Kucing dan anjing berkomunikasi lewat suara, postur tubuh, dan perilaku. Setiap hewan punya karakter berbeda. Sediakan air bersih, makanan sesuai kebutuhan, lingkungan aman, dan pemeriksaan dokter hewan secara berkala.", true);
  }
  if (has("memasak nasi", "cara masak nasi", "resep nasi")) {
    return answer("Memasak", "Untuk memasak nasi, cuci beras, tambahkan air sesuai jenis beras dan petunjuk alat, lalu masak sampai matang. Perbandingan air bisa berbeda untuk beras dan rice cooker yang berbeda.");
  }
  if (has("kopi", "kafein", "teh")) {
    return answer("Makanan dan minuman", "Kopi dan teh dapat mengandung kafein, zat stimulan yang membuat sebagian orang lebih waspada. Sensitivitas tiap orang berbeda; konsumsi berlebihan dapat mengganggu tidur atau membuat gelisah.");
  }
  if (has("tidur sehat", "susah tidur", "kurang tidur", "insomnia")) {
    return answer("Kesehatan umum", "Kebiasaan tidur yang membantu antara lain menjaga jadwal tidur teratur, mengurangi layar menjelang tidur, dan membuat kamar nyaman. Jika gangguan tidur berlangsung lama atau mengganggu aktivitas, bicarakan dengan tenaga kesehatan.");
  }
  if (has("olahraga", "manfaat olahraga", "aktivitas fisik")) {
    return answer("Kesehatan umum", "Aktivitas fisik teratur mendukung kesehatan jantung, otot, tulang, suasana hati, dan kualitas tidur. Pilih aktivitas yang aman dan sesuai kemampuan, mulai bertahap, serta beri tubuh waktu istirahat.");
  }
  if (has("vitamin", "gizi", "nutrisi", "makanan sehat")) {
    return answer("Gizi umum", "Pola makan seimbang mencakup beragam sayur dan buah, sumber protein, karbohidrat, serta cairan yang cukup. Kebutuhan tiap orang berbeda; bot tidak dapat mendiagnosis kondisi atau menentukan suplemen pribadi.");
  }
  if (has("bahasa inggris", "english", "grammar inggris", "translate")) {
    return answer("Bahasa Inggris", "Untuk belajar bahasa Inggris, latih empat keterampilan: listening, speaking, reading, dan writing. Pelajari kosakata dalam kalimat, bukan hanya daftar kata. Kirim kalimat tertentu jika ingin dibantu menjelaskan artinya.", true);
  }
  if (has("bahasa korea", "hangul", "korean")) {
    return answer("Bahasa Korea", "Hangul adalah sistem tulisan Korea. Contoh salam sopan: 안녕하세요 (annyeonghaseyo) = halo. Seperti bahasa Jepang, tingkat kesopanan penting diperhatikan saat berbicara.");
  }
  if (has("bahasa mandarin", "bahasa china", "pinyin", "hanzi")) {
    return answer("Bahasa Mandarin", "Mandarin menggunakan nada untuk membedakan makna kata. Pinyin adalah sistem romanisasi untuk membantu pelafalan, sedangkan Hanzi adalah karakter tulisan Tionghoa.");
  }
  if (has("terjemahkan", "arti kata", "artinya apa", "translate ke")) {
    return answer("Bantuan bahasa", "Kirim kata atau kalimat lengkap beserta bahasa tujuan. Konteks penting karena satu kata dapat memiliki beberapa arti tergantung situasi.");
  }

  return answer("Belum ada jawaban khusus",
    "Pertanyaanmu belum cocok dengan materi yang saya simpan. 🌸 Saya bekerja secara offline, jadi saya tidak bisa mencari seluruh internet atau mempelajari fakta baru secara otomatis.\n\nAgar saya bisa membantu lebih tepat, coba:\n• tulis satu pertanyaan yang lebih spesifik;\n• sebutkan topik atau istilah utamanya; atau\n• kirim konteks/contoh yang ingin dijelaskan.\n\nMateri saya mencakup bahasa Jepang, sains, matematika, teknologi, sejarah, geografi, kesehatan umum, keuangan dasar, karier, budaya, dan kehidupan sehari-hari. Saya akan mengakui jika belum tahu daripada mengarang jawaban.");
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

async function sendBroadcastBatch(chatId, jobId) {
  const job = await getBroadcastJob(jobId);
  if (!job || job.status !== "running") {
    await sendMessage(chatId, "ℹ️ Siaran ini sudah selesai atau dibatalkan.");
    return;
  }

  const recipients = await getNextBroadcastUsers(job.last_user_id, 20);
  if (!recipients.length) {
    await advanceBroadcastJob(jobId, job.last_user_id, 0, 0, true);
    await sendMessage(chatId,
      `✅ <b>Siaran selesai.</b>\\nTerkirim: ${money(Number(job.sent_count))}\\nGagal: ${money(Number(job.failed_count))}`
    );
    return;
  }

  let sent = 0;
  let failed = 0;
  let lastId = job.last_user_id;
  for (const recipient of recipients) {
    const targetId = String(recipient.telegram_id);
    lastId = targetId;
    try {
      await tg("copyMessage", {
        chat_id: targetId,
        from_chat_id: String(job.source_chat_id),
        message_id: Number(job.source_message_id)
      });
      sent += 1;
      await new Promise((resolve) => setTimeout(resolve, 60));
    } catch (error) {
      failed += 1;
      const message = String(error?.message || "");
      if (/bot was blocked|chat not found|user is deactivated|bot can't initiate/i.test(message)) {
        await markUserBlocked(targetId);
      }
      const retryMatch = message.match(/retry after (\\d+)/i);
      if (retryMatch) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(Number(retryMatch[1]), 20) * 1000));
      }
    }
  }

  const completed = recipients.length < 20;
  await advanceBroadcastJob(jobId, lastId, sent, failed, completed);
  const updated = await getBroadcastJob(jobId);
  if (completed) {
    await sendMessage(chatId,
      `✅ <b>Siaran selesai.</b>\\nTerkirim: ${money(Number(updated.sent_count))}\\nGagal: ${money(Number(updated.failed_count))}`
    );
  } else {
    await sendMessage(chatId,
      `📣 <b>Batch selesai.</b>\\nBatch ini: ${sent} terkirim, ${failed} gagal.\\nTotal sementara: ${money(Number(updated.sent_count))} terkirim.\\n\\nTekan LANJUTKAN untuk kelompok berikutnya.`,
      { reply_markup: { inline_keyboard: [
        [{ text: "➡️ LANJUTKAN BATCH", callback_data: `admin:broadcast_next:${jobId}` }],
        [{ text: "⏹️ HENTIKAN SIARAN", callback_data: `admin:broadcast_cancel:${jobId}` }]
      ] } }
    );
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
    await clearBroadcastDraft(ADMIN_ID);
    await sendMessage(message.chat.id, "❎ Proses admin dibatalkan.");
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

  if (mode === "user_search") {
    const term = rawText.trim();
    if (!term || term.startsWith("/")) { await sendMessage(message.chat.id,"Kirim Telegram ID, username, atau nama depan. Ketik /cancel untuk membatalkan."); return true; }
    await clearAdminPromoMode(ADMIN_ID);
    await showManagedUserSearch(message.chat.id,await searchManagedUsers(term,10),term);
    return true;
  }

  if (mode === "broadcast") {
    const hasContent = Boolean(message.text || message.photo?.length || message.video);
    if (!hasContent || message.text?.startsWith("/")) {
      await sendMessage(message.chat.id,
        "Kirim satu pesan siaran berupa teks, foto dengan caption, atau video dengan caption. Ketik /cancel untuk membatalkan."
      );
      return true;
    }
    await createBroadcastDraft(ADMIN_ID, message.chat.id, message.message_id);
    const stats = await getAdminStats();
    await sendMessage(message.chat.id,
      `🔎 <b>PRATINJAU SIARAN</b>\\n\\nPesan ini akan dikirim ke sekitar <b>${money(Number(stats.reachable_users || 0))}</b> pengguna yang pernah membuka chat pribadi bot dan belum berhenti berlangganan.\\n\\nLanjutkan?`,
      { reply_markup: { inline_keyboard: [
        [{ text: "✅ MULAI SIARAN", callback_data: "admin:broadcast_confirm" }],
        [{ text: "❌ BATALKAN", callback_data: "admin:broadcast_cancel_draft" }]
      ] } }
    );
    await clearAdminPromoMode(ADMIN_ID);
    return true;
  }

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
  const chatId = message.chat.id;
  const user = message.from;

  // Simple group mode: reply only when a user mentions the bot or
  // replies directly to a bot message. Ignore all other group traffic.
  if (message.chat.type === "group" || message.chat.type === "supergroup") {
    const text = (message.text || message.caption || "").trim();
    const entities = [...(message.entities || []), ...(message.caption_entities || [])];
    const configuredUsername = BOT_PUBLIC_USERNAME.toLowerCase();
    const mentionedByEntity = entities.some((entity) => {
      if (entity.type !== "mention") return false;
      const value = text.slice(entity.offset, entity.offset + entity.length).replace(/^@/, "");
      return value.toLowerCase() === configuredUsername;
    });
    // Fallback for clients/updates where Telegram mention entities are absent.
    const mentionedByText = new RegExp("(^|\\s)@" + configuredUsername + "(?=$|\\s|[.,!?])", "i").test(text);
    const mentioned = mentionedByEntity || mentionedByText;
    const repliedToBot = Boolean(message.reply_to_message?.from?.is_bot);

    if (!mentioned && !repliedToBot) return;

    const question = mentioned
      ? text.replace(new RegExp("@" + BOT_PUBLIC_USERNAME, "ig"), "").trim()
      : text;
    const answer = question
      ? getRuleBasedSupportAnswer(question).answer
      : "🌸 Ada yang bisa saya bantu? Silakan tanyakan tentang materi bahasa Jepang, penggunaan aplikasi, pembayaran, atau akses Sakurajapan.";

    // Rapikan baris baru dan pertahankan format HTML yang memang dibuat oleh jawaban.
    // Sebagian jawaban lama menyimpan "\\n" sebagai teks literal, jadi normalkan sebelum dikirim.
    const formattedAnswer = String(answer || "")
      .replace(/\\r\\n/g, "\n")
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

    await sendMessage(
      chatId,
      "🌸 <b>Asisten Sakurajapan</b>\n\n" + formattedAnswer,
      {
        reply_to_message_id: message.message_id,
        allow_sending_without_reply: true
      }
    );
    return;
  }

  if (await handleAdminCommand(message)) return;
  if (await handleAdminReply(message)) return;

  // Only private-chat users are eligible for direct broadcasts.
  await touchUser(user);

  if (message.text?.startsWith("/stop")) {
    await setBroadcastOptIn(user.id, false);
    await sendMessage(chatId,
      "🔕 Kamu sudah berhenti menerima pesan siaran Sakurajapan. Kamu tetap bisa menggunakan bot. Ketik /start jika ingin mengaktifkan siaran kembali."
    );
    return;
  }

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
      const parts = data.split(":");
      const action = parts[1];
      if (action === "broadcast_confirm") {
        const draft = await getBroadcastDraft(ADMIN_ID);
        if (!draft) {
          await sendMessage(chatId, "⚠️ Draf siaran tidak ditemukan. Mulai ulang dari panel admin.");
        } else {
          const jobId = await createBroadcastJob(ADMIN_ID, draft);
          await clearBroadcastDraft(ADMIN_ID);
          await sendMessage(chatId, "📣 Siaran dimulai. Pengiriman dilakukan per 20 pengguna agar proses tetap stabil.");
          await sendBroadcastBatch(chatId, jobId);
        }
      } else if (action === "broadcast_cancel_draft") {
        await clearBroadcastDraft(ADMIN_ID);
        await sendMessage(chatId, "❎ Draf siaran dibatalkan.");
        await showAdminPanel(chatId);
      } else if (action === "broadcast_next" && parts[2]) {
        await sendBroadcastBatch(chatId, Number(parts[2]));
      } else if (action === "broadcast_cancel" && parts[2]) {
        await cancelBroadcastJob(Number(parts[2]));
        await sendMessage(chatId, "⏹️ Siaran dihentikan. Pesan yang sudah terkirim tidak dapat ditarik kembali.");
      } else if (action === "users") {
        await showManagedUsers(chatId,0);
      } else if (action === "users_page" && parts[2]) {
        await showManagedUsers(chatId,Math.max(0,Number(parts[2])||0));
      } else if (action === "users_search") {
        await setAdminPromoMode(ADMIN_ID,"user_search");
        await sendMessage(chatId,`🔎 <b>CARI PENGGUNA</b>\n\nKirim Telegram ID, username, atau nama depan pengguna.`);
      } else if (action === "users_export") {
        await sendMessage(chatId,"⏳ Menyiapkan file CSV..."); await exportManagedUsers(chatId);
      } else if (action === "user_view" && parts[2]) {
        await showManagedUserDetail(chatId,parts[2]);
      } else if (action === "reply_user" && parts[2]) {
        const targetUser=String(parts[2]); await setAdminReplyTarget(ADMIN_ID,targetUser);
        await sendMessage(chatId,`💬 <b>MODE BALAS PENGGUNA AKTIF</b>

Kirim teks, foto, video, atau dokumen untuk pengguna Telegram ID <code>${targetUser}</code>. Ketik /cancel untuk membatalkan.`);
      } else if (action === "stats") {
        const stats = await getAdminStats();
        await sendMessage(chatId, formatAdminStats(stats), { reply_markup: { inline_keyboard: [[{ text: "⬅️ KEMBALI KE PANEL", callback_data: "admin:panel" }]] } });
      } else if (action === "panel") {
        await showAdminPanel(chatId);
      } else if (action === "broadcast") {
        await setAdminPromoMode(ADMIN_ID, "broadcast");
        await sendMessage(chatId,
          "📣 <b>SIARAN KE PENGGUNA</b>\\n\\nKirim satu pesan berupa teks, foto dengan caption, atau video dengan caption.\\n\\nPesan hanya dikirim ke pengguna yang pernah membuka chat pribadi bot dan belum mengetik /stop. Pengguna dapat berhenti kapan saja dengan /stop.\\n\\nKetik /cancel untuk membatalkan."
        );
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
