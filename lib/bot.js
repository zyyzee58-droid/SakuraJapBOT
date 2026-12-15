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

const EXTRA_KNOWLEDGE = [
  ["fotosintesis; tumbuhan membuat makanan; klorofil", "Biologi", "Fotosintesis adalah proses tumbuhan menggunakan energi cahaya untuk mengubah air dan karbon dioksida menjadi gula, sambil melepaskan oksigen. Klorofil membantu menangkap energi cahaya."],
  ["gravitasi; gaya tarik bumi; benda jatuh", "Fisika", "Gravitasi adalah gaya tarik antara benda yang memiliki massa. Di dekat permukaan Bumi, gravitasi membuat benda jatuh ke arah tanah dan memberi benda berat."],
  ["atom; proton neutron elektron", "Kimia", "Atom adalah unit dasar penyusun unsur. Inti atom berisi proton dan neutron, sedangkan elektron berada di sekitar inti. Jumlah proton menentukan jenis unsur."],
  ["molekul; ikatan kimia", "Kimia", "Molekul terbentuk ketika dua atau lebih atom terikat secara kimia. Contohnya air (H₂O), yang tersusun dari dua atom hidrogen dan satu atom oksigen."],
  ["planet tata surya; urutan planet", "Astronomi", "Urutan delapan planet dari Matahari adalah Merkurius, Venus, Bumi, Mars, Jupiter, Saturnus, Uranus, dan Neptunus."],
  ["black hole; lubang hitam", "Astronomi", "Lubang hitam adalah wilayah ruang-waktu dengan gravitasi sangat kuat sehingga cahaya pun tidak dapat lolos setelah melewati batas yang disebut horizon peristiwa."],
  ["bulan; fase bulan; bulan purnama", "Astronomi", "Fase Bulan terjadi karena kita melihat bagian Bulan yang terkena cahaya Matahari dari sudut berbeda saat Bulan mengorbit Bumi. Fase utamanya meliputi bulan baru, sabit, perbani, dan purnama."],
  ["pelangi; warna pelangi", "Fisika", "Pelangi terbentuk ketika cahaya Matahari dibiaskan, dipantulkan di dalam, lalu diuraikan menjadi berbagai warna oleh tetesan air."],
  ["listrik; arus listrik; tegangan", "Fisika", "Arus listrik adalah aliran muatan listrik. Tegangan mendorong aliran muatan, sedangkan hambatan menghambatnya. Dalam rangkaian sederhana, Hukum Ohm menyatakan V = I × R."],
  ["energi; energi tidak dapat diciptakan", "Fisika", "Energi adalah kemampuan untuk melakukan usaha atau menyebabkan perubahan. Hukum kekekalan energi menyatakan energi tidak diciptakan atau dimusnahkan, tetapi dapat berubah bentuk."],
  ["kecepatan; menghitung kecepatan", "Matematika dan Fisika", "Kecepatan rata-rata = jarak dibagi waktu. Pastikan satuannya konsisten, misalnya kilometer per jam atau meter per detik."],
  ["tekanan udara; atmosfer", "Bumi dan sains", "Atmosfer adalah lapisan gas yang menyelimuti Bumi. Tekanan udara berasal dari berat udara di atas suatu tempat dan umumnya berkurang ketika ketinggian bertambah."],
  ["air mendidih; titik didih", "Kimia sehari-hari", "Air murni mendidih sekitar 100°C pada tekanan atmosfer standar. Titik didih berubah mengikuti tekanan, sehingga di dataran tinggi air dapat mendidih pada suhu lebih rendah."],
  ["karat; besi berkarat; oksidasi", "Kimia", "Karat terbentuk ketika besi bereaksi dengan oksigen dan air. Proses ini merupakan korosi. Cat atau pelapis dapat membantu mengurangi kontak besi dengan air dan udara."],
  ["bakteri; virus; perbedaan bakteri virus", "Biologi", "Bakteri adalah organisme bersel tunggal, sedangkan virus bukan sel dan hanya dapat memperbanyak diri dengan memanfaatkan sel inang. Antibiotik bekerja terhadap bakteri tertentu, bukan virus."],
  ["dna; gen; genetika", "Biologi", "DNA menyimpan informasi genetik. Gen adalah bagian DNA yang berperan dalam menentukan produk fungsional, dan variasi gen dapat berkontribusi pada perbedaan sifat."],
  ["ekosistem; rantai makanan", "Ekologi", "Ekosistem mencakup makhluk hidup dan lingkungan fisiknya yang saling berinteraksi. Rantai makanan menggambarkan perpindahan energi melalui hubungan makan dan dimakan."],
  ["evolusi; seleksi alam", "Biologi", "Evolusi adalah perubahan sifat yang diwariskan dalam populasi dari generasi ke generasi. Seleksi alam terjadi ketika variasi tertentu membantu organisme bertahan hidup dan bereproduksi lebih baik dalam lingkungan tertentu."],
  ["gempa tsunami; tsunami", "Geografi dan keselamatan", "Tsunami adalah rangkaian gelombang laut yang dapat dipicu perpindahan besar massa air, misalnya akibat gempa bawah laut. Jika berada di pesisir dan merasakan gempa kuat atau lama, segera menuju tempat tinggi dan ikuti arahan resmi."],
  ["musim; empat musim", "Geografi", "Empat musim yang umum dikenal di wilayah beriklim sedang adalah musim semi, panas, gugur, dan dingin. Indonesia beriklim tropis dan umumnya mengenal musim hujan serta kemarau."],
  ["zona waktu; utc; gmt", "Geografi", "Zona waktu membagi wilayah Bumi berdasarkan waktu setempat. Indonesia memiliki tiga zona: WIB (UTC+7), WITA (UTC+8), dan WIT (UTC+9)."],
  ["demam; suhu tubuh", "Kesehatan umum", "Demam adalah peningkatan suhu tubuh yang sering menjadi respons terhadap infeksi atau kondisi lain. Istirahat dan cairan dapat membantu; cari bantuan medis jika gejala berat, memburuk, atau membuat khawatir."],
  ["flu; pilek; batuk", "Kesehatan umum", "Pilek dan flu adalah infeksi saluran pernapasan yang berbeda. Istirahat, cairan, dan kebersihan tangan membantu mengurangi penularan. Gejala berat atau kesulitan bernapas perlu dinilai tenaga kesehatan."],
  ["dehidrasi; kurang cairan", "Kesehatan umum", "Dehidrasi terjadi ketika tubuh kehilangan lebih banyak cairan daripada yang masuk. Rasa haus, mulut kering, dan urine lebih gelap dapat menjadi tanda. Minum secara teratur dan cari pertolongan jika gejalanya berat."],
  ["kalori; metabolisme", "Gizi umum", "Kalori adalah satuan energi yang digunakan tubuh. Metabolisme mencakup proses kimia yang menjaga tubuh tetap berfungsi. Kebutuhan energi berbeda menurut usia, aktivitas, dan kondisi masing-masing."],
  ["protein; karbohidrat; lemak", "Gizi umum", "Protein membantu membangun dan memperbaiki jaringan, karbohidrat merupakan sumber energi, dan lemak memiliki fungsi energi serta membantu penyerapan vitamin tertentu. Pola makan seimbang memerlukan variasi."],
  ["vitamin c; vitamin d", "Gizi umum", "Vitamin C berperan antara lain dalam pembentukan kolagen dan fungsi antioksidan. Vitamin D membantu pengaturan kalsium dan kesehatan tulang. Kebutuhan dan sumbernya berbeda; jangan mengonsumsi suplemen berlebihan."],
  ["stres; mengelola stres", "Kesejahteraan", "Stres adalah respons terhadap tuntutan atau tekanan. Membagi tugas, istirahat, aktivitas menyenangkan, dan berbicara dengan orang tepercaya dapat membantu. Jika terasa berat atau menetap, pertimbangkan dukungan profesional."],
  ["tidur; siklus tidur; rem", "Kesehatan umum", "Tidur mendukung ingatan, suasana hati, dan pemulihan tubuh. Jadwal yang konsisten, lingkungan nyaman, dan mengurangi kafein menjelang tidur dapat membantu kualitas tidur."],
  ["olahraga pemanasan; stretching", "Kebugaran", "Pemanasan ringan membantu menyiapkan tubuh sebelum aktivitas. Peregangan sebaiknya dilakukan dengan nyaman tanpa memaksakan gerakan atau menimbulkan rasa sakit."],
  ["gempa bumi keselamatan; berlindung", "Keselamatan", "Saat gempa, merunduk, berlindung di bawah meja kokoh, dan berpegangan. Jauhi kaca dan benda yang mudah jatuh. Setelah guncangan berhenti, keluar dengan hati-hati jika bangunan tidak aman."],
  ["kebakaran; api di rumah", "Keselamatan", "Jika terjadi kebakaran, segera beri tahu orang sekitar, keluar melalui jalur aman, dan hubungi layanan darurat setempat. Jangan kembali masuk untuk mengambil barang."],
  ["daur ulang; organik anorganik", "Lingkungan", "Sampah organik dapat terurai secara biologis, sedangkan banyak sampah anorganik seperti plastik membutuhkan waktu lama. Memilah sampah membantu pengolahan, tetapi mengurangi dan menggunakan ulang tetap penting."],
  ["air bersih; siklus air", "Lingkungan", "Siklus air meliputi penguapan, kondensasi, presipitasi, dan aliran kembali ke sungai atau laut. Air bersih penting untuk kesehatan dan ekosistem."],
  ["pemanasan global; gas rumah kaca", "Lingkungan", "Gas rumah kaca seperti karbon dioksida dan metana menahan sebagian panas di atmosfer. Peningkatan konsentrasinya akibat aktivitas manusia mendorong pemanasan global."],
  ["uang; inflasi; harga naik", "Ekonomi dasar", "Inflasi adalah kenaikan tingkat harga barang dan jasa secara umum dalam suatu periode. Akibatnya, daya beli uang dapat menurun jika pendapatan tidak ikut meningkat."],
  ["pajak; fungsi pajak", "Ekonomi dan kewarganegaraan", "Pajak adalah kontribusi wajib berdasarkan aturan hukum yang digunakan untuk membiayai kebutuhan publik seperti layanan, infrastruktur, dan administrasi negara."],
  ["bank; bunga tabungan", "Keuangan dasar", "Bank menyediakan layanan seperti penyimpanan dana, transfer, dan pinjaman. Perhatikan biaya administrasi, ketentuan saldo, bunga, serta keamanan akun sebelum menggunakan produk."],
  ["internet browser; peramban", "Teknologi", "Browser adalah aplikasi untuk membuka situs web, misalnya Chrome, Firefox, Safari, atau Edge. Browser berbeda dari mesin pencari; mesin pencari membantu menemukan halaman di internet."],
  ["cloud; komputasi awan", "Teknologi", "Komputasi awan menyediakan sumber daya seperti penyimpanan dan server melalui internet. Pengguna dapat mengakses layanan tanpa mengelola seluruh perangkat keras sendiri."],
  ["database; basis data", "Teknologi", "Database adalah kumpulan data terorganisasi yang dapat disimpan, dicari, dan diperbarui. SQL adalah bahasa yang umum digunakan untuk mengelola basis data relasional."],
  ["api; application programming interface", "Teknologi", "API adalah antarmuka yang memungkinkan satu aplikasi berkomunikasi dengan aplikasi atau layanan lain melalui aturan dan format yang disepakati."],
  ["github; git; version control", "Pemrograman", "Git adalah sistem version control untuk mencatat perubahan kode. GitHub adalah layanan untuk menyimpan repositori Git dan berkolaborasi dalam pengembangan perangkat lunak."],
  ["html; css; javascript perbedaan", "Teknologi web", "HTML membentuk struktur halaman, CSS mengatur desain, dan JavaScript menambahkan perilaku interaktif. Ketiganya sering digunakan bersama untuk membuat website."],
  ["bug; debugging; error program", "Pemrograman", "Debugging adalah proses menemukan dan memperbaiki kesalahan program. Baca pesan error, cari baris yang disebutkan, buat contoh masalah sekecil mungkin, lalu uji satu perubahan setiap kali."],
  ["algoritma; flowchart", "Informatika", "Algoritma adalah urutan langkah logis untuk menyelesaikan masalah. Flowchart menggambarkan alur langkah dan keputusan secara visual."],
  ["kecerdasan buatan; ai generatif", "Teknologi AI", "AI generatif membuat teks, gambar, audio, atau kode berdasarkan pola yang dipelajari dari data. Hasilnya dapat keliru atau mengarang, sehingga fakta penting perlu diverifikasi."],
  ["robot; robotika", "Teknologi", "Robot adalah mesin yang dapat melakukan tugas secara otomatis atau semiotomatis. Sistem robot biasanya menggabungkan sensor, pengendali, aktuator, dan perangkat lunak."],
  ["fotografi; aperture shutter iso", "Fotografi", "Tiga pengaturan dasar kamera adalah aperture, shutter speed, dan ISO. Aperture memengaruhi cahaya dan kedalaman bidang, shutter mengatur lama sensor menerima cahaya, sedangkan ISO mengatur sensitivitas dan dapat menambah noise."],
  ["komposisi foto; rule of thirds", "Fotografi", "Rule of thirds membagi bingkai menjadi sembilan bagian untuk membantu penempatan subjek. Ini panduan komposisi, bukan aturan wajib; keseimbangan dan cerita foto lebih penting."],
  ["musik; nada; ritme", "Seni", "Nada berkaitan dengan tinggi-rendah bunyi, sedangkan ritme mengatur pola durasi dan tekanan. Melodi adalah rangkaian nada yang terasa sebagai satu gagasan musik."],
  ["warna primer; teori warna", "Desain", "Dalam model warna cahaya RGB, warna primer adalah merah, hijau, dan biru. Dalam pencetakan modern sering digunakan CMYK: cyan, magenta, yellow, dan key/black."],
  ["komunikasi efektif; mendengarkan aktif", "Komunikasi", "Komunikasi efektif dimulai dengan pesan yang jelas, mendengarkan tanpa memotong, mengajukan pertanyaan untuk memastikan pemahaman, dan menyesuaikan bahasa dengan lawan bicara."],
  ["berpikir kritis; hoaks; cek fakta", "Literasi informasi", "Untuk memeriksa informasi, telusuri sumber asli, tanggal, bukti pendukung, dan apakah media tepercaya lain melaporkannya. Bedakan fakta, opini, iklan, dan dugaan."],
  ["belajar bahasa; menghafal kosakata", "Strategi belajar", "Untuk mengingat kosakata, gunakan pengulangan berjeda, kartu soal, contoh kalimat, dan latihan mengingat tanpa melihat jawaban. Belajar singkat tetapi rutin biasanya lebih efektif daripada menumpuk semuanya sekaligus."],
  ["bahasa jepang partikel ni de e", "Bunpou", "Partikel に (ni) dapat menandai tujuan, waktu, atau lokasi keberadaan; で (de) sering menandai tempat berlangsungnya aktivitas atau alat; へ (e) menandai arah. Makna tepat bergantung pada kalimat."],
  ["bahasa jepang bentuk masu", "Bunpou", "Bentuk ます (masu) adalah bentuk sopan kata kerja. Contoh: たべる (taberu) menjadi たべます (tabemasu), dan のむ (nomu) menjadi のみます (nomimasu)."],
  ["bahasa jepang bentuk te", "Bunpou", "Bentuk て (te-form) digunakan untuk menghubungkan tindakan, meminta sesuatu, atau membentuk pola tata bahasa lain. Perubahannya bergantung pada kelompok kata kerja, jadi pelajari pola tiap kelompok."],
  ["bahasa jepang kata sifat i na", "Bunpou", "Bahasa Jepang memiliki kata sifat い (i-adjective) dan な (na-adjective). Contoh: あつい (atsui) = panas; しずか (shizuka) = tenang. Perubahan bentuknya berbeda."],
  ["bahasa jepang tanggal hari bulan", "Bahasa Jepang", "Hari: 月曜日 (getsuyoubi) Senin, 火曜日 (kayoubi) Selasa, 水曜日 (suiyoubi) Rabu, 木曜日 (mokuyoubi) Kamis, 金曜日 (kinyoubi) Jumat, 土曜日 (doyoubi) Sabtu, 日曜日 (nichiyoubi) Minggu."],
  ["bahasa jepang keluarga kazoku", "Kotoba", "Kosakata keluarga: 母 (haha) = ibu sendiri saat berbicara kepada orang lain; お母さん (okaasan) = ibu orang lain atau sapaan kepada ibu. Pola serupa berlaku untuk ayah dan anggota keluarga lain."],
  ["bahasa jepang arah kanan kiri", "Kotoba", "右 (みぎ / migi) = kanan, 左 (ひだり / hidari) = kiri, 前 (まえ / mae) = depan, 後ろ (うしろ / ushiro) = belakang, 上 (うえ / ue) = atas, 下 (した / shita) = bawah."],
  ["bahasa jepang transportasi densha", "Kotoba", "電車 (でんしゃ / densha) = kereta listrik, 駅 (えき / eki) = stasiun, バス (basu) = bus, 飛行機 (ひこうき / hikouki) = pesawat, 切符 (きっぷ / kippu) = tiket."],
  ["bahasa jepang belanja harga ikura", "Kaiwa", "Untuk bertanya harga, gunakan いくらですか (ikura desu ka) = berapa harganya? これをください (kore o kudasai) = saya minta yang ini. レシートをください (reshiito o kudasai) = minta struk."],
  ["bahasa jepang restoran pesan makanan", "Kaiwa", "Di restoran: メニューをください (menyuu o kudasai) = minta menu; これをお願いします (kore o onegaishimasu) = saya pesan ini; お会計お願いします (okaikei onegaishimasu) = minta tagihannya."],
  ["jlpt n5 kosakata pemula", "JLPT", "Untuk JLPT N5, mulai dari hiragana, katakana, kosakata dan kanji dasar, partikel, bentuk ます, kata sifat sederhana, serta kalimat sehari-hari. Latihan membaca dan menyimak juga penting."],
  ["jlpt n4 n3 n2 n1 level", "JLPT", "JLPT memiliki lima tingkat: N5 paling dasar hingga N1 paling tinggi. Naik tingkat berarti materi kosakata, kanji, tata bahasa, membaca, dan menyimak semakin kompleks."],
  ["menulis hiragana urutan goresan", "Hiragana", "Saat menulis hiragana, perhatikan urutan dan arah goresan sesuai standar. Latih satu karakter berulang kali dengan ukuran konsisten, lalu baca kembali agar bentuk dan bunyinya melekat."],
  ["katakana nama asing", "Katakana", "Nama asing biasanya ditulis dengan katakana berdasarkan bunyi yang mendekati pelafalan. Contoh: アンナ (Anna), マリア (Maria), dan インドネシア (Indoneshia)."],
  ["kanji onyomi kunyomi", "Kanji", "On'yomi adalah cara baca kanji yang berasal dari pengaruh bahasa Tionghoa, sedangkan kun'yomi adalah cara baca asli Jepang. Satu kanji dapat memiliki beberapa bacaan tergantung kata dan konteks."],
  ["perbedaan wa ga partikel", "Bunpou", "は (wa) menandai topik pembicaraan, sedangkan が (ga) sering menandai subjek atau informasi yang difokuskan. Perbedaannya bergantung konteks; keduanya tidak selalu bisa saling menggantikan."],
  ["perbedaan desu masu", "Bunpou", "です (desu) adalah kopula sopan yang sering muncul setelah kata benda atau kata sifat-na. ます (masu) adalah akhiran sopan untuk kata kerja. Keduanya sama-sama sopan tetapi fungsi tata bahasanya berbeda."],
  ["perbedaan arigatou gozaimasu", "Ungkapan Jepang", "ありがとう (arigatou) adalah terima kasih dalam bentuk santai. ありがとうございます (arigatou gozaimasu) lebih sopan. Untuk situasi formal, gunakan bentuk sopan."],
  ["cara membuat cv", "Karier", "CV yang baik memuat identitas kontak, ringkasan singkat, pengalaman, pendidikan, keterampilan, dan pencapaian yang relevan. Gunakan format mudah dibaca dan jangan mencantumkan informasi yang tidak benar."],
  ["kerja tim; teamwork", "Karier", "Kerja tim yang baik membutuhkan tujuan bersama, pembagian peran jelas, komunikasi terbuka, saling menghargai, dan kesediaan menyelesaikan konflik secara profesional."],
  ["usaha kecil; bisnis mulai usaha", "Bisnis dasar", "Mulai usaha dengan mengenali masalah pelanggan, menguji apakah ada yang bersedia membayar solusi, menghitung biaya dan harga, lalu mencoba dalam skala kecil sebelum memperbesar usaha."],
  ["marketing; pemasaran; promosi", "Bisnis dasar", "Pemasaran adalah proses memahami kebutuhan pelanggan dan menawarkan nilai produk. Kenali target, jelaskan manfaat secara jujur, pilih kanal yang sesuai, dan ukur hasil promosi."],
  ["pelanggan komplain; layanan pelanggan", "Layanan pelanggan", "Saat menerima komplain, dengarkan sampai selesai, ulangi inti masalah untuk memastikan pemahaman, minta maaf bila memang ada kesalahan, lalu jelaskan solusi dan waktu tindak lanjut."],
  ["perjalanan; packing; koper", "Kehidupan sehari-hari", "Sebelum bepergian, periksa dokumen, tiket, cuaca, aturan bagasi, obat pribadi yang diperlukan, dan kontak darurat. Simpan salinan dokumen penting secara aman."],
  ["memasak telur rebus", "Memasak", "Untuk telur rebus, masukkan telur ke air, panaskan hingga mendidih, lalu atur waktu sesuai tingkat kematangan yang diinginkan. Dinginkan dengan air setelah matang agar lebih mudah dikupas."],
  ["membersihkan kamar; merapikan", "Kehidupan sehari-hari", "Bagi pekerjaan menjadi area kecil: kumpulkan sampah, kembalikan barang ke tempatnya, bersihkan permukaan, lalu sapu atau pel lantai. Kerjakan satu area sampai selesai sebelum pindah."],
  ["anjing kucing merawat hewan", "Hewan", "Perawatan hewan memerlukan makanan sesuai spesies dan usia, air bersih, lingkungan aman, aktivitas, vaksinasi, serta pemeriksaan dokter hewan. Jangan memberi obat manusia tanpa arahan dokter hewan."],
  ["planet bumi berputar siang malam", "Astronomi", "Siang dan malam terjadi karena Bumi berotasi pada porosnya. Bagian Bumi yang menghadap Matahari mengalami siang, sedangkan bagian yang membelakangi Matahari mengalami malam."],
  ["mengapa langit biru", "Sains", "Langit tampak biru karena molekul udara lebih kuat menghamburkan cahaya biru dari Matahari dibandingkan cahaya merah. Fenomena ini disebut hamburan Rayleigh."],
  ["mengapa laut asin", "Sains", "Air laut asin karena mengandung garam dan mineral terlarut. Sebagian ion berasal dari pelapukan batuan di darat dan aktivitas geologi di dasar laut."],
  ["mengapa es mengapung", "Sains", "Es umumnya mengapung di air karena massa jenis es lebih rendah daripada air cair. Struktur ikatan hidrogen membuat air mengembang ketika membeku."],
  ["mengapa manusia menguap", "Biologi", "Menguap adalah refleks umum yang berkaitan dengan keadaan tubuh dan otak, tetapi penyebab pastinya masih diteliti. Menguap tidak selalu berarti seseorang bosan."],
  ["mengapa kucing mendengkur", "Hewan", "Kucing sering mendengkur saat merasa nyaman, tetapi juga dapat mendengkur ketika stres atau tidak sehat. Perhatikan perilaku dan kondisi keseluruhan, bukan suara saja."],
  ["perbedaan cuaca iklim", "Geografi", "Cuaca adalah kondisi atmosfer dalam jangka pendek, seperti hujan hari ini. Iklim adalah pola rata-rata dan variasi cuaca dalam jangka panjang di suatu wilayah."],
  ["perbedaan laut samudra", "Geografi", "Samudra adalah hamparan air asin yang sangat luas dan menjadi bagian utama sistem laut Bumi. Laut biasanya lebih kecil dan sering sebagian dibatasi daratan."],
  ["perbedaan negara provinsi kota", "Geografi", "Negara adalah entitas politik berdaulat. Provinsi merupakan pembagian administratif di dalam negara, sedangkan kota adalah wilayah perkotaan atau unit pemerintahan lokal sesuai sistem tiap negara."],
  ["apa itu demokrasi", "Kewarganegaraan", "Demokrasi adalah sistem politik yang memberi warga kesempatan berpartisipasi dalam pengambilan keputusan publik, secara langsung atau melalui wakil yang dipilih."],
  ["hak kewajiban warga negara", "Kewarganegaraan", "Hak adalah hal yang dilindungi atau diberikan kepada warga menurut hukum, sedangkan kewajiban adalah tanggung jawab yang harus dijalankan. Rincian hak dan kewajiban mengikuti konstitusi serta hukum negara."],
  ["privasi data pribadi", "Keamanan digital", "Data pribadi dapat mencakup nama, alamat, nomor telepon, identitas, dan informasi akun. Bagikan seperlunya, periksa izin aplikasi, dan jangan mengirim kata sandi atau kode OTP."],
  ["backup data; cadangan file", "Teknologi", "Backup adalah salinan data untuk pemulihan jika perangkat rusak atau file terhapus. Simpan salinan di lokasi berbeda dan uji secara berkala apakah file cadangan dapat dibuka."],
  ["kompresi file; zip", "Teknologi", "Kompresi mengurangi ukuran file atau menggabungkan banyak file dalam satu arsip. ZIP adalah format arsip yang umum. Kompresi tidak selalu mengurangi ukuran semua jenis file secara signifikan."],
  ["video resolusi fps bitrate", "Teknologi media", "Resolusi menunjukkan jumlah piksel, frame rate menunjukkan jumlah bingkai per detik, dan bitrate memengaruhi banyaknya data video per detik. Kualitas akhir juga dipengaruhi codec dan sumber video."],
  ["wifi lambat internet lambat", "Teknologi", "Jika Wi-Fi lambat, dekatkan perangkat ke router, kurangi penghalang, hentikan unduhan besar, dan mulai ulang router bila perlu. Bandingkan kecepatan di beberapa perangkat untuk mengetahui sumber masalah."],
  ["hp baterai boros", "Teknologi", "Untuk menghemat baterai, kurangi kecerahan, periksa aplikasi yang berjalan di latar belakang, gunakan jaringan yang stabil, dan aktifkan mode hemat daya bila diperlukan."],
  ["laptop panas; overheating", "Teknologi", "Laptop dapat panas saat menjalankan tugas berat atau ventilasi tertutup. Letakkan di permukaan keras dan rata, bersihkan ventilasi dengan aman, dan hentikan penggunaan jika suhu atau perilakunya tidak normal."],
  ["cara presentasi bagus", "Komunikasi", "Presentasi yang jelas memiliki pembukaan, pesan utama, contoh, dan penutup. Gunakan slide ringkas, huruf mudah dibaca, serta latihan agar penyampaian tidak hanya bergantung pada teks."],
  ["cara membuat tujuan; target", "Produktivitas", "Buat target yang spesifik, terukur, realistis, relevan, dan memiliki batas waktu. Pecah menjadi langkah mingguan atau harian, lalu tinjau kemajuan dan sesuaikan bila perlu."],
  ["menyelesaikan konflik; bertengkar", "Komunikasi", "Saat konflik, tenangkan situasi, jelaskan kebutuhan tanpa menyerang pribadi, dengarkan sudut pandang lain, dan cari kesepakatan konkret. Jika tidak aman, prioritaskan keselamatan dan minta bantuan."],
  ["cara menulis cerita", "Kreativitas", "Cerita biasanya memiliki tokoh, tujuan, konflik, perubahan, dan akhir. Mulailah dari satu masalah menarik, tentukan apa yang diinginkan tokoh, lalu tunjukkan bagaimana ia menghadapi hambatan."],
  ["ide konten; membuat konten", "Kreativitas", "Ide konten dapat berasal dari pertanyaan yang sering muncul, tutorial singkat, kesalahan umum, cerita pengalaman, atau perbandingan. Buat satu pesan utama dan sesuaikan format dengan audiens."],
  ["terjemahan bahasa; transliterasi", "Bahasa", "Terjemahan memindahkan makna ke bahasa lain, sedangkan transliterasi mengubah tulisan dari satu sistem aksara ke sistem lain. Konteks menentukan pilihan kata yang paling tepat."],
  ["belajar bahasa asing cepat", "Strategi belajar", "Belajar bahasa asing secara konsisten: dengarkan materi yang dapat dipahami, tirukan pelafalan, pelajari kosakata dalam konteks, tulis kalimat sendiri, dan lakukan percakapan sederhana."],
  ["perbedaan formal informal bahasa", "Bahasa", "Bahasa formal digunakan dalam situasi resmi dan cenderung mengikuti aturan baku. Bahasa informal lebih santai dan akrab. Pilih ragam berdasarkan lawan bicara dan situasi."],
  ["apa itu budaya", "Pengetahuan umum", "Budaya mencakup nilai, kebiasaan, bahasa, seni, pengetahuan, dan cara hidup yang dipelajari serta dibagikan oleh suatu kelompok masyarakat. Budaya dapat berubah dari waktu ke waktu."],
  ["sejarah kerajaan majapahit", "Sejarah Indonesia", "Majapahit adalah kerajaan besar yang berkembang di Nusantara pada abad ke-13 hingga ke-16. Pengaruh politik dan budayanya penting dalam sejarah kawasan, meskipun batas kekuasaannya diperdebatkan oleh sejarawan."],
  ["sejarah jepang samurai", "Sejarah Jepang", "Samurai adalah golongan prajurit dalam sejarah Jepang yang memiliki peran militer dan sosial. Peran serta kedudukannya berubah sepanjang zaman, terutama selama periode feodal hingga modernisasi Meiji."],
  ["sejarah restorasi meiji", "Sejarah Jepang", "Restorasi Meiji dimulai pada 1868 dan membawa perubahan besar dalam pemerintahan, ekonomi, militer, dan masyarakat Jepang, termasuk modernisasi negara dan berakhirnya pemerintahan shogun."],
  ["anime sejarah manga", "Budaya Jepang", "Manga adalah komik Jepang, sedangkan anime adalah animasi. Keduanya memiliki banyak genre dan gaya. Karya fiksi dapat menjadi pintu mengenal budaya, tetapi tidak selalu menggambarkan kehidupan Jepang secara akurat."],
  ["etika sopan santun jepang", "Budaya Jepang", "Dalam budaya Jepang, ungkapan sopan, membungkuk, ketepatan waktu, dan memperhatikan aturan tempat umum sering dianggap penting. Praktik dapat berbeda menurut daerah, generasi, dan situasi."],
  ["cara menggunakan konnichiwa", "Ungkapan Jepang", "こんにちは (konnichiwa) adalah sapaan yang umum digunakan pada siang hari. Untuk pagi hari gunakan おはようございます (ohayou gozaimasu), dan malam hari sebagai sapaan gunakan こんばんは (konbanwa)."],
  ["cara minta tolong bahasa jepang", "Kaiwa", "Ungkapan sopan untuk meminta bantuan adalah てつだってください (tetsudatte kudasai) = tolong bantu saya. すみません (sumimasen) dapat digunakan untuk menarik perhatian sebelum bertanya."],
  ["cara mengatakan tidak bahasa jepang", "Kaiwa", "いいえ (iie) berarti tidak, tetapi dalam percakapan sopan penolakan sering disampaikan lebih halus, misalnya ちょっとむずかしいです (chotto muzukashii desu) = agak sulit."],
  ["cara meminta maaf bahasa jepang", "Kaiwa", "すみません (sumimasen) dapat berarti maaf atau permisi. 申し訳ありません (moushiwake arimasen) lebih formal. ごめん (gomen) lebih santai dan cocok untuk orang dekat."],
  ["cara bertanya arah bahasa jepang", "Kaiwa", "駅はどこですか (えきはどこですか / eki wa doko desu ka) berarti stasiun ada di mana? まっすぐ行ってください (massugu itte kudasai) berarti silakan jalan lurus."],
  ["cara membaca kanji gabungan", "Kanji", "Banyak kanji dibaca berbeda ketika berdiri sendiri dan ketika menjadi gabungan kata. Pelajari kanji bersama kosakata dan contoh kalimat, bukan menghafal satu bacaan untuk semua keadaan."],
  ["hiragana dakuten handakuten", "Hiragana", "Dakuten (゛) mengubah bunyi baris tertentu, misalnya か menjadi が. Handakuten (゜) mengubah baris H menjadi bunyi P, misalnya は menjadi ぱ."],
  ["hiragana youon kombinasi kecil ya yu yo", "Hiragana", "Youon terbentuk dari karakter berakhiran bunyi i yang diikuti ゃ, ゅ, atau ょ kecil. Contoh: きゃ (kya), しゅ (shu), dan ちょ (cho)."],
  ["katakana panjang chouonpu", "Katakana", "Tanda ー dalam katakana disebut chouonpu dan menunjukkan bunyi vokal panjang. Contoh: コーヒー (koohii) = kopi dan ケーキ (keeki) = kue."],
  ["partikel o wo bahasa jepang", "Bunpou", "Partikel を (o/wo) biasanya menandai objek langsung dari kata kerja. Contoh: りんごをたべます (ringo o tabemasu) = makan apel."],
  ["partikel no bahasa jepang", "Bunpou", "Partikel の (no) menghubungkan kata benda, sering menunjukkan kepemilikan atau hubungan. Contoh: わたしのほん (watashi no hon) = buku saya."],
  ["partikel kara made bahasa jepang", "Bunpou", "から (kara) berarti dari atau sejak, sedangkan まで (made) berarti sampai atau hingga. Contoh: 9時から5時まで = dari jam 9 sampai jam 5."],
  ["kata tanya nani dare doko itsu", "Kotoba", "何 (なに / nani) = apa, 誰 (だれ / dare) = siapa, どこ (doko) = di mana, いつ (itsu) = kapan, なぜ (naze) = mengapa, どう (dou) = bagaimana."],
  ["angka jepang counter hitotsu futatsu", "Kotoba", "Untuk menghitung benda secara umum, salah satu pola dasar adalah ひとつ (hitotsu), ふたつ (futatsu), みっつ (mittsu), よっつ (yottsu), いつつ (itsutsu). Penghitung khusus digunakan untuk jenis benda tertentu."],
  ["kata kerja bentuk nai negatif", "Bunpou", "Bentuk ない (nai-form) menyatakan negatif biasa pada kata kerja. Contoh: たべる (taberu) menjadi たべない (tabenai). Perubahan kata kerja kelompok lain mengikuti pola berbeda."],
  ["kata kerja bentuk ta lampau", "Bunpou", "Bentuk た (ta-form) digunakan untuk menyatakan tindakan lampau dalam gaya biasa dan membentuk pola lain. Contoh: たべる menjadi たべた (tabeta) = sudah makan."],
  ["perbedaan iku kuru kaeru", "Kotoba", "行く (いく / iku) = pergi, 来る (くる / kuru) = datang, 帰る (かえる / kaeru) = pulang. Pilih kata berdasarkan arah gerak relatif terhadap pembicara atau tempat tujuan."],
  ["membaca dokkai memahami teks jepang", "Dokkai", "Saat mengerjakan dokkai, identifikasi topik, kata penghubung, siapa melakukan apa, dan kalimat yang mendukung jawaban. Jangan hanya menebak dari satu kata yang mirip di pilihan jawaban."],
  ["menulis sakubun bahasa jepang", "Menulis", "Sakubun berarti karangan atau tulisan. Untuk pemula, tulis 3–5 kalimat tentang diri sendiri, keluarga, hobi, atau kegiatan harian. Gunakan pola tata bahasa yang sudah dipelajari dan periksa partikel."],

  , ["sistem tata surya; matahari; planet", "Astronomi", "Tata surya terdiri dari Matahari, delapan planet, satelit alami, planet kerdil, asteroid, komet, dan debu antariksa. Matahari adalah bintang yang menjadi sumber energi utama bagi Bumi."]
  , ["bintang; rasi bintang; galaksi", "Astronomi", "Bintang adalah bola gas panas yang menghasilkan energi melalui reaksi fusi di intinya. Galaksi adalah kumpulan besar bintang, gas, debu, dan materi gelap yang terikat gravitasi. Tata surya kita berada di Galaksi Bima Sakti."]
  , ["gerhana matahari; gerhana bulan", "Astronomi", "Gerhana Matahari terjadi ketika Bulan berada di antara Bumi dan Matahari sehingga sebagian cahaya Matahari tertutup. Gerhana Bulan terjadi ketika Bumi berada di antara Matahari dan Bulan. Jangan melihat Matahari langsung tanpa pelindung gerhana bersertifikat."]
  , ["siang malam; rotasi bumi", "Astronomi", "Pergantian siang dan malam terutama terjadi karena Bumi berotasi pada porosnya. Satu putaran relatif terhadap Matahari berlangsung sekitar 24 jam."]
  , ["revolusi bumi; tahun; orbit bumi", "Astronomi", "Bumi mengorbit Matahari dalam waktu sekitar 365,24 hari. Sisa sekitar seperempat hari itulah alasan kalender menggunakan tahun kabisat secara berkala."]
  , ["fotosintesis persamaan; karbon dioksida oksigen", "Biologi", "Secara sederhana, fotosintesis menggunakan karbon dioksida dan air dengan bantuan energi cahaya untuk menghasilkan gula dan oksigen. Proses ini menjadi dasar banyak rantai makanan di Bumi."]
  , ["sel; membran sel; inti sel", "Biologi", "Sel adalah unit struktural dan fungsional dasar makhluk hidup. Membran sel mengatur pertukaran zat, sitoplasma menjadi tempat banyak proses berlangsung, dan pada sel eukariotik inti menyimpan sebagian besar DNA."]
  , ["mitokondria; energi sel; atp", "Biologi", "Mitokondria berperan penting dalam menghasilkan ATP melalui respirasi sel. ATP merupakan molekul yang digunakan sel untuk memasok energi bagi banyak aktivitasnya."]
  , ["pencernaan; sistem pencernaan manusia", "Biologi", "Sistem pencernaan memecah makanan menjadi zat yang dapat diserap tubuh. Proses melibatkan mulut, kerongkongan, lambung, usus halus, usus besar, serta organ pendukung seperti hati dan pankreas."]
  , ["jantung; fungsi jantung; peredaran darah", "Biologi", "Jantung memompa darah melalui pembuluh darah. Sirkulasi membawa oksigen dan nutrisi ke jaringan serta membantu mengangkut karbon dioksida dan zat sisa."]
  , ["paru paru; fungsi paru-paru; bernapas", "Biologi", "Paru-paru menjadi tempat pertukaran gas. Oksigen berpindah dari udara di alveolus ke darah, sedangkan karbon dioksida berpindah dari darah ke alveolus untuk dikeluarkan."]
  , ["otak; neuron; sistem saraf", "Biologi", "Otak dan sistem saraf menerima informasi, memprosesnya, lalu mengoordinasikan respons tubuh. Neuron adalah sel khusus yang mengirim sinyal listrik dan kimia."]
  , ["pancaindra; lima indra", "Biologi", "Lima indra yang umum diajarkan adalah penglihatan, pendengaran, penciuman, pengecapan, dan peraba. Masing-masing menggunakan reseptor khusus untuk mendeteksi rangsangan."]
  , ["rantai makanan; produsen konsumen pengurai", "Ekologi", "Dalam rantai makanan, produsen seperti tumbuhan menangkap energi, konsumen memperoleh energi dengan memakan organisme lain, dan pengurai membantu mengembalikan unsur hara ke lingkungan."]
  , ["habitat; adaptasi hewan", "Biologi", "Habitat adalah tempat organisme hidup. Adaptasi merupakan ciri atau perilaku yang membantu organisme bertahan dan bereproduksi dalam lingkungan tertentu; adaptasi berkembang melalui banyak generasi."]
  , ["perubahan iklim; cuaca dan iklim", "Lingkungan", "Cuaca menggambarkan kondisi atmosfer dalam waktu singkat, sedangkan iklim adalah pola rata-rata dalam jangka panjang. Perubahan iklim merujuk pada perubahan pola iklim jangka panjang, termasuk pemanasan global."]
  , ["lapisan atmosfer; troposfer stratosfer", "Geografi", "Lapisan atmosfer utama dari bawah ke atas adalah troposfer, stratosfer, mesosfer, termosfer, dan eksosfer. Sebagian besar fenomena cuaca berlangsung di troposfer."]
  , ["gunung berapi; vulkanik; magma lava", "Geografi", "Gunung berapi adalah tempat magma, gas, dan material dari dalam Bumi dapat mencapai permukaan. Magma yang keluar ke permukaan disebut lava. Aktivitas gunung api perlu dipantau oleh lembaga resmi."]
  , ["lempeng tektonik; tektonik; gempa", "Geologi", "Litosfer Bumi terbagi menjadi lempeng-lempeng yang bergerak perlahan. Interaksi lempeng dapat membentuk pegunungan, memicu gempa, dan berkaitan dengan aktivitas gunung api."]
  , ["batuan; batuan beku sedimen metamorf", "Geologi", "Tiga kelompok utama batuan adalah beku, sedimen, dan metamorf. Batuan beku terbentuk dari magma atau lava yang membeku; sedimen dari endapan; metamorf dari perubahan batuan akibat tekanan dan suhu."]
  , ["siklus batuan; batuan", "Geologi", "Siklus batuan menjelaskan bagaimana batuan dapat berubah dari satu jenis ke jenis lain melalui pembekuan, pelapukan, pengendapan, pemadatan, panas, dan tekanan."]
  , ["samudra; benua; tujuh benua", "Geografi", "Pembagian tujuh benua yang umum digunakan adalah Asia, Afrika, Amerika Utara, Amerika Selatan, Antarktika, Eropa, dan Australia. Pembagian dapat berbeda menurut sistem pendidikan."]
  , ["ibu kota indonesia; jakarta; nusantara", "Geografi Indonesia", "Jakarta merupakan pusat pemerintahan dan ekonomi Indonesia saat ini dalam masa transisi pemindahan ibu kota ke Nusantara. Untuk status administratif paling mutakhir, periksa pengumuman resmi pemerintah."]
  , ["pancasila; lima sila", "Kewarganegaraan", "Pancasila memiliki lima sila: Ketuhanan Yang Maha Esa; Kemanusiaan yang adil dan beradab; Persatuan Indonesia; Kerakyatan yang dipimpin oleh hikmat kebijaksanaan dalam permusyawaratan/perwakilan; serta Keadilan sosial bagi seluruh rakyat Indonesia."]
  , ["sumpah pemuda; 28 oktober 1928", "Sejarah Indonesia", "Sumpah Pemuda diikrarkan pada 28 Oktober 1928. Ikrar tersebut menegaskan satu tanah air, satu bangsa, dan menjunjung bahasa persatuan, Bahasa Indonesia."]
  , ["reformasi indonesia; 1998", "Sejarah Indonesia", "Reformasi Indonesia pada 1998 menandai perubahan besar dalam kehidupan politik nasional, termasuk berakhirnya pemerintahan Presiden Soeharto dan dimulainya era reformasi."]
  , ["revolusi industri; industri 4.0", "Sejarah dan teknologi", "Revolusi Industri merujuk pada perubahan besar dalam produksi dan masyarakat. Tahap-tahap berikutnya melibatkan listrik dan produksi massal, komputerisasi, lalu sistem digital dan konektivitas."]
  , ["demokrasi; trias politika; pemisahan kekuasaan", "Kewarganegaraan", "Pemisahan kekuasaan biasanya membagi fungsi pemerintahan menjadi legislatif, eksekutif, dan yudikatif. Bentuk dan penerapannya berbeda antarnegara."]
  , ["hak asasi manusia; ham", "Kewarganegaraan", "Hak asasi manusia adalah hak dasar yang melekat pada setiap orang. Prinsipnya mencakup martabat, kesetaraan, kebebasan, dan perlindungan dari perlakuan sewenang-wenang."]
  , ["uang; fungsi uang; alat tukar", "Ekonomi dasar", "Uang umumnya memiliki fungsi sebagai alat tukar, satuan hitung, dan penyimpan nilai. Kepercayaan masyarakat dan kestabilan sistem keuangan penting bagi penggunaannya."]
  , ["permintaan penawaran; hukum permintaan", "Ekonomi dasar", "Permintaan menggambarkan jumlah barang yang ingin dan mampu dibeli pada berbagai tingkat harga. Penawaran menggambarkan jumlah yang ingin dan mampu dijual produsen. Harga pasar dipengaruhi interaksi keduanya."]
  , ["pdb; produk domestik bruto", "Ekonomi dasar", "Produk Domestik Bruto (PDB) mengukur nilai barang dan jasa akhir yang diproduksi di suatu negara dalam periode tertentu. PDB berguna untuk melihat ukuran aktivitas ekonomi, tetapi bukan ukuran lengkap kesejahteraan."]
  , ["kurs; nilai tukar mata uang", "Ekonomi dasar", "Nilai tukar menunjukkan harga satu mata uang dibanding mata uang lain. Kurs dapat berubah karena permintaan dan penawaran, suku bunga, inflasi, perdagangan, dan sentimen pasar."]
  , ["bunga majemuk; bunga sederhana", "Matematika keuangan", "Bunga sederhana dihitung dari pokok awal. Bunga majemuk dihitung dari pokok ditambah bunga yang telah terkumpul. Rumus umum bunga majemuk: nilai akhir = pokok × (1 + tingkat bunga per periode) pangkat jumlah periode."]
  , ["statistik; rata rata median modus", "Matematika", "Mean atau rata-rata adalah jumlah semua nilai dibagi banyak data. Median adalah nilai tengah setelah data diurutkan. Modus adalah nilai yang paling sering muncul."]
  , ["probabilitas; peluang; kemungkinan", "Matematika", "Peluang menyatakan kemungkinan suatu kejadian. Untuk hasil yang sama mungkin, peluang = jumlah hasil yang diinginkan dibagi jumlah seluruh hasil yang mungkin."]
  , ["aljabar; variabel; persamaan", "Matematika", "Aljabar menggunakan simbol seperti x untuk mewakili nilai. Untuk menyelesaikan persamaan, lakukan operasi yang sama pada kedua sisi agar nilai variabel dapat ditemukan."]
  , ["pi; keliling lingkaran; luas lingkaran", "Matematika", "Nilai π kira-kira 3,14159. Keliling lingkaran = 2 × π × jari-jari. Luas lingkaran = π × jari-jari²."]
  , ["teorema pythagoras; segitiga siku siku", "Matematika", "Pada segitiga siku-siku, kuadrat sisi miring sama dengan jumlah kuadrat dua sisi lainnya: a² + b² = c², dengan c sebagai sisi miring."]
  , ["satuan panjang; kilometer meter centimeter", "Matematika", "Satuan panjang metrik: 1 kilometer = 1.000 meter; 1 meter = 100 sentimeter; 1 sentimeter = 10 milimeter."]
  , ["satuan massa; kilogram gram", "Matematika", "Dalam sistem metrik, 1 kilogram = 1.000 gram dan 1 gram = 1.000 miligram."]
  , ["suhu celcius fahrenheit kelvin", "Sains", "Konversi Celsius ke Fahrenheit: °F = (°C × 9/5) + 32. Kelvin = Celsius + 273,15. Skala Kelvin dimulai dari nol mutlak."]
  , ["kecepatan cahaya; cahaya", "Fisika", "Kecepatan cahaya di ruang hampa sekitar 299.792 kilometer per detik. Menurut relativitas khusus, kecepatan ini merupakan batas kecepatan rambat informasi lokal."]
  , ["bunyi; gelombang suara", "Fisika", "Bunyi adalah gelombang mekanik yang memerlukan medium seperti udara, air, atau benda padat. Karena itu, bunyi tidak merambat melalui ruang hampa."]
  , ["magnet; medan magnet", "Fisika", "Magnet menghasilkan medan magnet dan memiliki kutub utara serta selatan. Kutub berbeda saling tarik-menarik, sedangkan kutub sejenis saling tolak-menolak."]
  , ["hukum newton; gerak", "Fisika", "Tiga hukum Newton menjelaskan hubungan gaya dan gerak: benda mempertahankan keadaan geraknya tanpa resultan gaya; resultan gaya = massa × percepatan; dan setiap aksi memiliki reaksi yang sama besar dan berlawanan arah."]
  , ["massa dan berat; beda massa berat", "Fisika", "Massa mengukur banyaknya materi dan biasanya dinyatakan dalam kilogram. Berat adalah gaya gravitasi pada benda dan dinyatakan dalam newton; berat dapat berubah jika gravitasi berubah."]
  , ["ph; asam basa", "Kimia", "pH adalah skala untuk menyatakan tingkat keasaman larutan. Pada kondisi umum, pH di bawah 7 bersifat asam, 7 netral, dan di atas 7 basa; suhu dan kondisi larutan dapat memengaruhi interpretasinya."]
  , ["tabel periodik; unsur kimia", "Kimia", "Tabel periodik menyusun unsur berdasarkan nomor atom dan pola sifat kimia. Baris disebut periode dan kolom disebut golongan; unsur dalam golongan yang sama sering memiliki sifat mirip."]
  , ["campuran larutan; zat murni", "Kimia", "Zat murni memiliki komposisi tetap, sedangkan campuran terdiri dari beberapa zat. Larutan adalah campuran homogen, misalnya garam yang larut merata dalam air."]
  , ["karbon; oksigen; hidrogen; unsur", "Kimia", "Karbon, hidrogen, oksigen, nitrogen, fosfor, dan sulfur merupakan unsur penting dalam kimia kehidupan. Unsur adalah zat yang tidak dapat diuraikan menjadi zat lebih sederhana melalui reaksi kimia biasa."]
  , ["kecerdasan buatan; generative ai; llm", "Teknologi AI", "Model bahasa besar mempelajari pola dari data untuk memprediksi dan menghasilkan teks. Model dapat membantu merangkum, menjelaskan, dan menulis, tetapi dapat membuat kesalahan atau jawaban yang terdengar yakin. Periksa fakta penting."]
  , ["algoritma; pengertian algoritma", "Informatika", "Algoritma adalah urutan langkah yang jelas untuk menyelesaikan masalah. Contoh sederhana: masukkan dua angka, jumlahkan, lalu tampilkan hasilnya."]
  , ["database; basis data; sql", "Informatika", "Database adalah sistem untuk menyimpan dan mengelola data. SQL merupakan bahasa yang umum dipakai untuk membaca, menambah, memperbarui, dan menghapus data dalam database relasional."]
  , ["api; application programming interface", "Informatika", "API adalah antarmuka yang memungkinkan dua aplikasi bertukar data atau meminta layanan dengan aturan tertentu. API bukan selalu gratis; biaya dan batas pemakaian bergantung penyedia."]
  , ["cloud computing; komputasi awan", "Teknologi", "Cloud computing menyediakan sumber daya komputasi seperti server, penyimpanan, dan database melalui jaringan. Pengguna dapat meningkatkan atau mengurangi kapasitas sesuai kebutuhan dan biasanya membayar berdasarkan pemakaian."]
  , ["github; git; version control", "Teknologi", "Git adalah sistem kontrol versi untuk melacak perubahan kode. GitHub adalah layanan untuk menyimpan repositori Git, berkolaborasi, meninjau perubahan, dan mengelola proyek."]
  , ["vercel; deploy; deployment", "Teknologi web", "Deployment adalah proses menerbitkan aplikasi agar dapat diakses pengguna. Vercel dapat membangun dan menerbitkan proyek web dari repositori Git, dengan konfigurasi dan batas layanan sesuai paket yang digunakan."]
  , ["javascript; nodejs; node js", "Pemrograman", "JavaScript adalah bahasa pemrograman yang digunakan di browser dan server. Node.js adalah runtime yang memungkinkan JavaScript dijalankan di luar browser, misalnya untuk membuat API dan bot."]
  , ["python; bahasa python", "Pemrograman", "Python adalah bahasa pemrograman yang dikenal dengan sintaks relatif mudah dibaca. Python sering digunakan untuk otomasi, analisis data, web, dan pembelajaran mesin."]
  , ["html; elemen html; tag html", "Teknologi web", "HTML menggunakan elemen dan tag untuk menyusun konten halaman web, seperti judul, paragraf, tautan, gambar, dan formulir. HTML mengatur struktur, bukan desain visual utama."]
  , ["css; cascade style sheets", "Teknologi web", "CSS mengatur tampilan halaman web, termasuk warna, jarak, ukuran, tata letak, dan responsivitas. CSS bekerja bersama HTML dan sering dipadukan dengan JavaScript."]
  , ["http https; ssl tls", "Keamanan digital", "HTTP adalah protokol komunikasi web. HTTPS melindungi koneksi HTTP menggunakan TLS sehingga data dienkripsi selama transmisi dan identitas server dapat diverifikasi melalui sertifikat."]
  , ["cookie browser; cache", "Teknologi web", "Cookie menyimpan data kecil yang dikirim situs ke browser, misalnya status sesi. Cache menyimpan salinan sumber daya agar halaman dapat dimuat lebih cepat. Menghapus keduanya dapat membuat pengguna perlu login ulang."]
  , ["malware; virus komputer; ransomware", "Keamanan digital", "Malware adalah perangkat lunak berbahaya, termasuk ransomware yang dapat mengunci atau mengenkripsi data. Hindari lampiran mencurigakan, perbarui sistem, gunakan cadangan terpisah, dan jangan membayar atau mengikuti instruksi pelaku tanpa bantuan ahli."]
  , ["backup; cadangan data", "Teknologi", "Backup adalah salinan data untuk pemulihan jika data utama hilang atau rusak. Simpan beberapa salinan, gunakan media atau akun terpisah, dan uji pemulihan secara berkala."]
  , ["email; cc bcc", "Teknologi", "Email adalah pesan elektronik. CC mengirim salinan yang terlihat oleh penerima lain, sedangkan BCC menyembunyikan alamat penerima BCC dari penerima lainnya."]
  , ["mesin pencari; search engine", "Teknologi", "Mesin pencari mengindeks dan menampilkan halaman yang relevan dengan kata kunci. Hasil teratas tidak selalu paling akurat; periksa tanggal, penulis, bukti, dan sumber aslinya."]
  , ["plagiarisme; hak cipta", "Literasi", "Plagiarisme adalah menggunakan karya atau gagasan orang lain tanpa pengakuan yang semestinya. Hak cipta melindungi ekspresi karya. Cantumkan sumber dan periksa izin sebelum menggunakan materi orang lain."]
  , ["komunikasi verbal nonverbal", "Komunikasi", "Komunikasi verbal menggunakan kata-kata, sedangkan komunikasi nonverbal mencakup ekspresi wajah, gestur, postur, dan intonasi. Makna pesan dipengaruhi konteks dan budaya."]
  , ["negosiasi; cara negosiasi", "Keterampilan", "Negosiasi yang baik dimulai dengan memahami kebutuhan kedua pihak, menyiapkan batas dan alternatif, mendengarkan aktif, lalu mencari kesepakatan yang jelas. Catat hasil penting secara tertulis."]
  , ["berpikir kritis; cek fakta", "Literasi", "Berpikir kritis berarti menilai klaim berdasarkan alasan dan bukti. Tanyakan siapa sumbernya, bukti apa yang diberikan, apakah ada konflik kepentingan, dan apakah sumber independen lain mengonfirmasi."]
  , ["berita hoaks; informasi palsu", "Literasi digital", "Sebelum membagikan berita, periksa sumber asli, tanggal, konteks gambar, dan konfirmasi dari beberapa media tepercaya. Judul sensasional bukan bukti bahwa isi berita benar."]
  , ["bahasa tubuh; ekspresi", "Komunikasi", "Bahasa tubuh dapat memberi petunjuk tentang emosi atau perhatian, tetapi tidak bisa dibaca secara pasti. Hindari menyimpulkan niat seseorang hanya dari satu gestur."]
  , ["budaya jepang; etika jepang", "Budaya Jepang", "Dalam banyak situasi di Jepang, ketepatan waktu, berbicara sopan, melepas sepatu di tempat tertentu, dan menghormati antrean dianggap penting. Kebiasaan berbeda menurut tempat dan konteks."]
  , ["membungkuk jepang; ojigi", "Budaya Jepang", "お辞儀 (ojigi) adalah gerakan membungkuk yang digunakan untuk salam, terima kasih, atau meminta maaf. Kedalaman dan lamanya membungkuk bergantung pada situasi serta hubungan sosial."]
  , ["kereta jepang; transportasi jepang", "Budaya Jepang", "Kereta merupakan transportasi penting di banyak kota Jepang. Perhatikan jalur dan tujuan, simpan tiket atau kartu perjalanan, antre di tanda peron, dan jaga suara tetap rendah di dalam gerbong."]
  , ["musim sakura; bunga sakura", "Budaya Jepang", "Sakura adalah bunga dari berbagai jenis pohon ceri. Waktu mekarnya berbeda menurut wilayah dan cuaca. Hanami adalah tradisi menikmati bunga, biasanya dengan berkumpul di taman."]
  , ["jlpt n5; level n5", "Bahasa Jepang", "JLPT N5 adalah tingkat dasar dalam Japanese-Language Proficiency Test. Materi umumnya mencakup ungkapan dan tata bahasa dasar, kosakata, kanji dasar, membaca, dan menyimak."]
  , ["jlpt n4; level n4", "Bahasa Jepang", "JLPT N4 mengukur pemahaman bahasa Jepang dasar yang lebih luas daripada N5, termasuk tata bahasa dan kosakata sehari-hari serta kemampuan membaca dan menyimak."]
  , ["jlpt n3; level n3", "Bahasa Jepang", "JLPT N3 merupakan tingkat menengah penghubung antara kemampuan dasar dan menengah-atas. Peserta perlu memahami bahasa Jepang yang digunakan dalam situasi sehari-hari dengan tingkat kesulitan tertentu."]
  , ["jlpt n2; level n2", "Bahasa Jepang", "JLPT N2 mengukur kemampuan memahami bahasa Jepang dalam berbagai situasi sehari-hari dan konteks yang lebih luas, termasuk teks dan percakapan dengan tingkat kesulitan lebih tinggi."]
  , ["jlpt n1; level n1", "Bahasa Jepang", "JLPT N1 adalah tingkat tertinggi JLPT. Ujian mengukur pemahaman bahasa Jepang yang luas dan kompleks, termasuk teks serta percakapan dengan nuansa dan konteks yang beragam."]
  , ["partikel ni de e kara made", "Bahasa Jepang", "Partikel に (ni) dapat menandai waktu, tujuan, atau lokasi keberadaan; で (de) menandai tempat berlangsungnya tindakan atau alat; へ (e) menunjukkan arah; から (kara) berarti dari; まで (made) berarti sampai. Fungsi tepat bergantung kalimat."]
  , ["bentuk te; te form; て形", "Bahasa Jepang", "Bentuk て (te-form) dipakai untuk menghubungkan tindakan, membuat permintaan dengan てください, dan beberapa pola tata bahasa lain. Perubahan bentuknya bergantung pada kelompok kata kerja."]
  , ["bentuk nai; nai form; ない形", "Bahasa Jepang", "Bentuk ない (nai-form) menyatakan negatif kasual untuk kata kerja. Contoh: たべる menjadi たべない (tidak makan). Perubahan kata kerja bergantung pada kelompoknya."]
  , ["keigo; bahasa sopan jepang", "Bahasa Jepang", "敬語 (keigo) adalah ragam bahasa hormat dalam bahasa Jepang. Secara umum dipelajari sebagai sonkeigo untuk meninggikan lawan bicara, kenjougo untuk merendahkan tindakan diri sendiri, dan teineigo untuk bentuk sopan seperti です/ます."]
  , ["hiragana dakuten; handakuten", "Bahasa Jepang", "Dakuten (゛) mengubah bunyi beberapa baris, misalnya か menjadi が. Handakuten (゜) mengubah baris H menjadi P, misalnya は menjadi ぱ."]
  , ["kanji onyomi kunyomi", "Bahasa Jepang", "On'yomi adalah cara baca kanji yang berasal dari pembacaan Tionghoa, sedangkan kun'yomi adalah cara baca asli Jepang. Satu kanji dapat memiliki beberapa bacaan yang dipilih berdasarkan kata dan konteks."]
  , ["romaji; romanisasi jepang", "Bahasa Jepang", "Romaji menuliskan bunyi bahasa Jepang menggunakan huruf Latin. Romaji membantu pemula, tetapi sebaiknya bertahap beralih membaca hiragana, katakana, dan kanji."]
  , ["terima kasih bahasa inggris; thank you", "Bahasa Inggris", "Thank you berarti terima kasih. Bentuk lebih formal: Thank you very much. Balasan umum: You're welcome atau No problem, sesuai konteks."]
  , ["simple present tense; present tense", "Bahasa Inggris", "Simple present digunakan untuk kebiasaan, fakta umum, atau keadaan. Contoh: I study every day. Untuk he/she/it, kata kerja umumnya mendapat akhiran -s atau -es."]
  , ["past tense; simple past", "Bahasa Inggris", "Simple past digunakan untuk tindakan yang selesai di masa lalu. Contoh: I visited Japan last year. Kata kerja beraturan biasanya ditambah -ed, sedangkan kata kerja tak beraturan memiliki bentuk khusus."]
  , ["artikel a an the", "Bahasa Inggris", "A dan an digunakan untuk kata benda tunggal yang belum spesifik; a sebelum bunyi konsonan dan an sebelum bunyi vokal. The digunakan ketika hal yang dimaksud sudah spesifik atau diketahui."]
  , ["hangul vokal konsonan korea", "Bahasa Korea", "Hangul menyusun suku kata dari blok konsonan dan vokal. Belajar bentuk huruf, bunyi dasar, batchim (konsonan akhir), lalu latihan membaca suku kata sederhana."]
  , ["nada mandarin; tones", "Bahasa Mandarin", "Mandarin standar memiliki empat nada utama dan satu nada netral. Nada mengubah makna suku kata, sehingga latihan mendengar dan menirukan sangat penting."]
  , ["cara membuat cv; curriculum vitae", "Karier", "CV yang baik memuat kontak profesional, ringkasan singkat, pendidikan, pengalaman, keterampilan, dan pencapaian relevan. Gunakan format mudah dibaca, data jujur, dan sesuaikan dengan posisi."]
  , ["kerja tim; teamwork", "Keterampilan", "Kerja tim membutuhkan tujuan bersama, pembagian peran yang jelas, komunikasi terbuka, tanggung jawab, dan penyelesaian konflik secara hormat."]
  , ["kepemimpinan; leadership", "Keterampilan", "Kepemimpinan adalah kemampuan membantu kelompok bergerak menuju tujuan. Pemimpin yang baik memberi arah, mendengarkan, mengambil tanggung jawab, dan memberi ruang bagi anggota tim."]
  , ["entrepreneur; wirausaha; bisnis", "Bisnis", "Memulai usaha dapat diawali dengan mengenali masalah pelanggan, menguji kebutuhan pasar, menghitung biaya dan harga, lalu mencoba produk dalam skala kecil sebelum memperbesar usaha."]
  , ["pemasaran digital; digital marketing", "Bisnis", "Pemasaran digital menggunakan kanal seperti situs, mesin pencari, email, dan media sosial untuk menjangkau pelanggan. Tentukan audiens, tujuan, pesan, anggaran, dan ukur hasilnya."]
  , ["layanan pelanggan; customer service", "Bisnis", "Layanan pelanggan yang baik mendengarkan masalah, mengonfirmasi pemahaman, menjelaskan langkah berikutnya, dan memberi pembaruan yang jujur. Jangan menjanjikan sesuatu yang belum pasti."]
  , ["menulis email formal; surat elektronik", "Komunikasi", "Email formal sebaiknya memiliki subjek jelas, sapaan sopan, tujuan di awal, informasi ringkas, permintaan atau tindak lanjut yang spesifik, dan penutup profesional."]
  , ["presentasi efektif; slide presentasi", "Komunikasi", "Slide efektif menampilkan satu gagasan utama per bagian, teks ringkas, visual relevan, dan sumber data. Penjelasan utama tetap disampaikan pembicara, bukan memenuhi slide dengan paragraf panjang."]
  , ["stres ujian; gugup ujian", "Kesejahteraan", "Saat gugup menghadapi ujian, pecah persiapan menjadi sesi kecil, latihan dengan soal, siapkan perlengkapan lebih awal, dan gunakan napas pelan untuk menenangkan diri. Jika kecemasan sangat mengganggu, cari dukungan orang tepercaya."]
  , ["kebersihan tangan; cuci tangan", "Kesehatan umum", "Cuci tangan dengan sabun dan air mengalir, gosok seluruh permukaan tangan, sela jari, dan kuku, lalu bilas dan keringkan. Kebersihan tangan membantu mengurangi penyebaran kuman."]
  , ["pertolongan pertama luka ringan", "Keselamatan", "Untuk luka kecil, bersihkan tangan, bilas luka dengan air bersih, tutup dengan balutan bersih, dan pantau tanda infeksi. Luka dalam, perdarahan yang sulit berhenti, atau luka serius perlu pertolongan medis."]
  , ["alergi; reaksi alergi", "Kesehatan umum", "Alergi adalah respons sistem kekebalan terhadap zat tertentu. Gejalanya bervariasi. Reaksi berat seperti kesulitan bernapas atau pembengkakan tenggorokan merupakan keadaan darurat dan membutuhkan bantuan segera."]
  , ["vaksin; imunisasi", "Kesehatan umum", "Vaksin melatih sistem kekebalan mengenali patogen tertentu sehingga dapat mengurangi risiko penyakit berat. Jadwal dan rekomendasi vaksin berbeda menurut usia, kondisi, dan wilayah; rujuk tenaga kesehatan atau otoritas kesehatan."]
  , ["polusi udara; kualitas udara", "Lingkungan", "Polusi udara berasal dari partikel dan gas yang dapat membahayakan kesehatan. Sumbernya termasuk transportasi, industri, pembakaran, dan kebakaran. Pantau informasi kualitas udara resmi saat kondisi buruk."]
  , ["energi terbarukan; surya angin", "Lingkungan", "Energi terbarukan berasal dari sumber yang pulih secara alami, seperti matahari, angin, air, panas bumi, dan biomassa. Setiap teknologi memiliki manfaat, biaya, dan dampak lingkungan yang perlu dinilai."]
  , ["air bersih; hemat air", "Lingkungan", "Menghemat air dapat dilakukan dengan memperbaiki kebocoran, mematikan keran saat tidak digunakan, menggunakan air secara efisien, dan menjaga sumber air dari pencemaran."]
  , ["gempa apa yang harus dilakukan; drop cover hold", "Keselamatan", "Saat guncangan terjadi di dalam ruangan, merunduk, berlindung di bawah meja kokoh, dan berpegangan. Lindungi kepala dan leher, jauhi jendela, lalu ikuti informasi resmi setelah guncangan berhenti."]
  , ["banjir keselamatan; banjir", "Keselamatan", "Saat banjir, jauhi arus dan kabel listrik, pindah ke tempat lebih tinggi bila aman, jangan berjalan atau berkendara menerobos air banjir, dan ikuti arahan petugas setempat."]
  , ["petir; badai petir", "Keselamatan", "Saat badai petir, masuk ke bangunan tertutup atau kendaraan beratap logam, jauhi lapangan terbuka, pohon tunggal, air, dan benda logam. Tunggu hingga petir berlalu sebelum beraktivitas di luar."]
  , ["daur ulang plastik; jenis plastik", "Lingkungan", "Tidak semua plastik dapat didaur ulang di setiap daerah. Periksa simbol dan aturan fasilitas setempat, bersihkan kemasan bila diminta, dan utamakan mengurangi serta menggunakan ulang."]
  , ["hewan mamalia; burung reptil", "Biologi", "Mamalia umumnya memiliki rambut dan menyusui anaknya; burung memiliki bulu dan paruh; reptil umumnya bersisik dan berdarah dingin. Ada variasi biologis, jadi ciri ini merupakan gambaran umum."]
  , ["lebah; penyerbukan", "Biologi", "Penyerbukan adalah perpindahan serbuk sari ke bagian penerima pada bunga. Lebah dan penyerbuk lain membantu proses ini, yang penting bagi reproduksi banyak tumbuhan dan produksi pangan."]
  , ["kupu kupu; metamorfosis", "Biologi", "Kupu-kupu mengalami metamorfosis sempurna: telur, larva atau ulat, pupa atau kepompong, lalu dewasa. Setiap tahap memiliki bentuk dan fungsi berbeda."]
  , ["dinosaurus; kepunahan dinosaurus", "Paleontologi", "Dinosaurus non-unggas punah sekitar 66 juta tahun lalu pada akhir periode Kapur. Bukti kuat mengaitkan kepunahan massal itu dengan tumbukan asteroid besar, disertai perubahan lingkungan luas."]
  , ["sejarah mesir kuno; piramida", "Sejarah dunia", "Peradaban Mesir Kuno berkembang di sepanjang Sungai Nil. Piramida merupakan bagian dari kompleks pemakaman kerajaan dan menunjukkan kemampuan organisasi, teknik, serta kepercayaan masyarakatnya."]
  , ["romawi kuno; kekaisaran romawi", "Sejarah dunia", "Romawi berkembang dari kota di Semenanjung Italia menjadi republik lalu kekaisaran yang berpengaruh besar pada hukum, bahasa, arsitektur, dan politik Eropa serta kawasan Mediterania."]
  , ["jalur sutra; silk road", "Sejarah dunia", "Jalur Sutra adalah jaringan rute perdagangan darat dan laut yang menghubungkan Asia, Timur Tengah, Afrika, dan Eropa. Selain barang, jalur ini memfasilitasi pertukaran ide, agama, teknologi, dan budaya."]
  , ["internet ditemukan; sejarah internet", "Sejarah teknologi", "Internet berkembang dari jaringan riset komputer seperti ARPANET pada akhir abad ke-20. Protokol TCP/IP membantu menghubungkan jaringan berbeda dan menjadi fondasi internet modern."]
  , ["smartphone; ponsel pintar", "Teknologi", "Smartphone menggabungkan fungsi telepon, komputer, kamera, sensor, dan akses internet. Kinerjanya dipengaruhi prosesor, RAM, penyimpanan, baterai, perangkat lunak, dan kualitas jaringan."]
  , ["ram rom; perbedaan ram rom", "Teknologi", "RAM adalah memori kerja sementara yang umumnya kehilangan data saat listrik mati. ROM secara tradisional merujuk pada memori nonvolatil untuk penyimpanan instruksi; istilah pada perangkat modern dapat digunakan lebih luas."]
  , ["ssd hdd; perbedaan ssd hdd", "Teknologi", "SSD menggunakan memori flash dan umumnya lebih cepat serta tahan guncangan dibanding HDD mekanis. HDD biasanya menawarkan kapasitas besar dengan biaya per gigabyte lebih rendah."]
  , ["gpu cpu; perbedaan cpu gpu", "Teknologi", "CPU dirancang untuk menangani beragam tugas umum secara fleksibel. GPU memiliki banyak unit pemrosesan yang cocok untuk pekerjaan paralel seperti grafis dan komputasi tertentu."]
  , ["resolusi video; 1080p 4k", "Teknologi media", "Resolusi menunjukkan jumlah piksel gambar. 1080p biasanya 1920×1080, sedangkan UHD 4K biasanya 3840×2160. Kualitas video juga dipengaruhi bitrate, codec, pencahayaan, dan sumber rekaman."]
  , ["mp4 mkv; format video", "Teknologi media", "MP4 dan MKV adalah kontainer media yang dapat menampung video, audio, dan subtitle. Kompatibilitas bergantung codec di dalamnya, bukan hanya ekstensi file."]
  , ["kompresi video; bitrate; codec", "Teknologi media", "Kompresi video mengurangi ukuran file dengan mengodekan data lebih efisien. Ukuran dan kualitas dipengaruhi codec, resolusi, frame rate, bitrate, dan pengaturan encoder. Kompresi lebih kuat dapat menurunkan detail."]
  , ["fotografi aperture iso shutter speed", "Fotografi", "Segitiga eksposur terdiri dari aperture, shutter speed, dan ISO. Aperture mengatur bukaan lensa, shutter speed mengatur lama sensor menerima cahaya, dan ISO memengaruhi sensitivitas serta noise."]
  , ["komposisi foto rule of thirds", "Fotografi", "Rule of thirds membagi bingkai menjadi sembilan bagian dengan dua garis horizontal dan vertikal. Menempatkan subjek di dekat garis atau titik perpotongan dapat menghasilkan komposisi seimbang, tetapi bukan aturan wajib."]
  , ["musik tempo ritme melodi", "Seni", "Tempo adalah cepat-lambatnya musik, ritme adalah pola durasi bunyi, dan melodi adalah rangkaian nada yang membentuk garis musikal. Ketiganya bekerja bersama membangun karakter lagu."]
  , ["warna primer sekunder", "Seni", "Dalam model warna cat tradisional, warna primer sering diajarkan sebagai merah, kuning, dan biru; campurannya menghasilkan warna sekunder. Pada cahaya digital, model RGB menggunakan merah, hijau, dan biru."]
  , ["desain grafis tipografi", "Desain", "Tipografi adalah seni mengatur huruf agar mudah dibaca dan menyampaikan karakter. Perhatikan keterbacaan, hierarki ukuran, jarak baris, kontras, dan konsistensi jenis huruf."]
  , ["manajemen proyek; project management", "Produktivitas", "Manajemen proyek mencakup penetapan tujuan dan ruang lingkup, pembagian tugas, jadwal, risiko, komunikasi, serta pemantauan kemajuan. Catat keputusan dan penanggung jawab agar pekerjaan tidak mengandalkan ingatan saja."]
  , ["prioritas tugas; eisenhower matrix", "Produktivitas", "Matriks Eisenhower membagi tugas berdasarkan penting dan mendesak: lakukan segera, jadwalkan, delegasikan bila sesuai, atau kurangi. Matriks ini membantu menentukan fokus, bukan menggantikan penilaian situasi."]
  , ["kebiasaan; membangun kebiasaan", "Pengembangan diri", "Kebiasaan lebih mudah dibangun jika perilaku dibuat kecil, jelas, dan dikaitkan dengan pemicu rutin. Pantau konsistensi, siapkan lingkungan pendukung, dan mulai kembali tanpa menyalahkan diri jika terlewat."]
  , ["empati; memahami orang lain", "Pengembangan diri", "Empati berarti berusaha memahami perasaan dan sudut pandang orang lain. Dengarkan tanpa buru-buru menghakimi, tanyakan apa yang mereka butuhkan, dan ingat bahwa kita tidak selalu mengetahui seluruh cerita."]
  , ["konflik; menyelesaikan konflik", "Komunikasi", "Saat konflik, fokus pada masalah dan dampaknya, bukan menyerang pribadi. Gunakan kalimat yang menjelaskan pengalaman sendiri, dengarkan pihak lain, dan sepakati langkah konkret yang dapat dilakukan."]
  , ["perbedaan fakta opini", "Literasi", "Fakta adalah klaim yang dapat diperiksa dengan bukti, sedangkan opini adalah penilaian atau pandangan. Sebuah opini dapat didukung fakta, tetapi keduanya tetap perlu dibedakan."]
  , ["sumber primer sekunder", "Literasi", "Sumber primer berasal langsung dari peristiwa atau penelitian, seperti dokumen asli atau data eksperimen. Sumber sekunder menganalisis atau merangkum sumber primer. Keduanya berguna untuk tujuan berbeda."]
  , ["privasi digital; data pribadi", "Keamanan digital", "Lindungi data pribadi dengan membatasi informasi yang dibagikan, mengatur privasi akun, memakai autentikasi dua faktor, dan memeriksa izin aplikasi. Jangan kirim kata sandi, OTP, atau nomor identitas ke pihak yang tidak jelas."]
  , ["dua faktor; autentikasi dua langkah; 2fa", "Keamanan digital", "Autentikasi dua faktor menambahkan langkah verifikasi selain kata sandi. Gunakan aplikasi autentikator atau kunci keamanan bila tersedia, dan simpan kode pemulihan di tempat aman."]
  , ["phishing email; tautan palsu", "Keamanan digital", "Phishing adalah upaya menipu orang agar memberikan data atau membuka tautan berbahaya. Periksa alamat pengirim dan domain, jangan terburu-buru, dan buka situs resmi melalui alamat yang diketik sendiri."]
  , ["uang palsu; cek uang", "Keuangan", "Untuk mengenali uang rupiah, ikuti metode 3D: dilihat, diraba, diterawang, dan pelajari ciri resmi dari Bank Indonesia. Jika ragu, minta pemeriksaan pihak berwenang atau bank; jangan menyebarkan uang yang dicurigai palsu."]
  , ["rekening bank; transfer aman", "Keuangan", "Sebelum transfer, periksa nama penerima, nomor tujuan, nominal, dan bukti transaksi. Jangan membagikan PIN atau OTP. Jika salah transfer atau tertipu, segera hubungi bank melalui kanal resmi."]
  , ["qris; pembayaran qris", "Keuangan digital", "QRIS adalah standar kode QR pembayaran di Indonesia. Sebelum membayar, periksa nama merchant dan nominal yang muncul di aplikasi pembayaran, lalu simpan bukti transaksi."]
  , ["konsumen; hak konsumen", "Kehidupan sehari-hari", "Konsumen berhak memperoleh informasi yang benar, jelas, dan jujur serta perlakuan yang layak. Simpan bukti pembelian dan gunakan kanal pengaduan resmi jika terjadi masalah."]
  , ["perjalanan; persiapan bepergian", "Kehidupan sehari-hari", "Sebelum bepergian, periksa dokumen, tiket, cuaca, aturan tujuan, obat pribadi yang diresepkan, kontak darurat, dan rencana transportasi. Simpan salinan dokumen secara aman."]
  , ["belajar bahasa; menghafal kosakata", "Belajar", "Untuk mengingat kosakata, gunakan pengulangan berjeda, kartu soal, contoh kalimat, dan latihan mengingat tanpa melihat jawaban. Belajar sedikit tetapi konsisten biasanya lebih efektif daripada menumpuk semuanya dalam satu malam."]
  , ["membaca cepat; skimming scanning", "Belajar", "Skimming adalah membaca cepat untuk menangkap gagasan utama. Scanning adalah mencari informasi spesifik seperti nama, angka, atau tanggal. Pilih teknik sesuai tujuan membaca."]
  , ["menulis paragraf; kalimat utama", "Bahasa", "Paragraf yang jelas biasanya memiliki satu gagasan utama, kalimat penjelas, dan contoh atau bukti. Gunakan transisi antarkalimat dan hapus pengulangan yang tidak menambah makna."]
  , ["tanda baca; koma titik", "Bahasa", "Tanda titik mengakhiri kalimat pernyataan. Koma memisahkan unsur dalam perincian atau bagian kalimat tertentu. Penggunaan tanda baca yang tepat membantu pembaca memahami struktur dan maksud tulisan."]
  , ["sinonim antonim; persamaan lawan kata", "Bahasa", "Sinonim adalah kata yang maknanya mirip, sedangkan antonim adalah kata yang maknanya berlawanan. Kesamaan makna tidak selalu mutlak; konteks dan nuansa pemakaian tetap penting."]
  , ["metafora simile personifikasi", "Sastra", "Metafora membandingkan dua hal secara langsung, simile menggunakan kata pembanding seperti 'bagai' atau 'seperti', sedangkan personifikasi memberi sifat manusia kepada benda atau konsep."]
  , ["cerita fiksi nonfiksi", "Literasi", "Fiksi adalah karya yang dibangun melalui imajinasi, sedangkan nonfiksi berupaya menyajikan fakta atau kejadian nyata. Keduanya dapat memakai teknik bercerita, tetapi klaim faktual nonfiksi perlu diperiksa."]
  , ["planet terbesar; jupiter", "Astronomi", "Jupiter adalah planet terbesar di tata surya. Planet ini merupakan raksasa gas dan memiliki banyak satelit alami yang telah diketahui."]
  , ["planet terdekat matahari; merkurius", "Astronomi", "Merkurius adalah planet terdekat dari Matahari dan merupakan planet terkecil di tata surya. Karena hampir tidak memiliki atmosfer tebal, suhu permukaannya berubah sangat ekstrem."]
  , ["planet merah; mars", "Astronomi", "Mars disebut Planet Merah karena debu kaya oksida besi di permukaannya. Mars memiliki gunung berapi raksasa, lembah, dan bukti geologi adanya air pada masa lampau."]
  , ["saturnus cincin; planet bercincin", "Astronomi", "Saturnus terkenal dengan sistem cincinnya yang luas, tersusun terutama dari partikel es dan batu. Planet lain juga memiliki cincin, tetapi tidak sejelas Saturnus."]
  , ["air laut asin; garam laut", "Sains", "Air laut asin karena mengandung ion terlarut, terutama natrium dan klorida. Garam berasal dari pelapukan batuan di darat dan proses geologi lainnya yang membawa mineral ke laut."]
  , ["mengapa langit biru; langit berwarna biru", "Fisika", "Langit tampak biru karena molekul udara lebih kuat menghamburkan cahaya Matahari dengan panjang gelombang pendek seperti biru dibandingkan merah. Fenomena ini disebut hamburan Rayleigh."]
  , ["mengapa matahari terbenam merah; senja merah", "Fisika", "Saat Matahari rendah di cakrawala, cahaya melewati jalur atmosfer lebih panjang. Banyak cahaya biru tersebar keluar dari garis pandang sehingga warna merah dan jingga lebih dominan."]
  , ["mengapa es mengapung; massa jenis air", "Fisika", "Es umumnya mengapung karena massa jenisnya lebih rendah daripada air cair. Struktur ikatan hidrogen membuat air mengembang ketika membeku, sehingga es menjadi kurang rapat."]
  , ["mengapa menguap; evaporasi", "Kimia", "Penguapan terjadi ketika molekul di permukaan cairan memperoleh energi cukup untuk lepas menjadi gas. Penguapan dapat berlangsung di bawah titik didih dan dipengaruhi suhu, aliran udara, serta luas permukaan."]
  , ["mengapa daun hijau; klorofil", "Biologi", "Daun banyak tumbuhan tampak hijau karena klorofil menyerap terutama cahaya merah dan biru untuk fotosintesis, sementara lebih banyak cahaya hijau dipantulkan atau diteruskan."]
  , ["mengapa kita bermimpi; mimpi", "Biologi", "Mimpi dapat muncul dalam beberapa tahap tidur, terutama saat tidur REM. Ilmuwan masih meneliti fungsi mimpi; mimpi mungkin berkaitan dengan emosi, ingatan, dan pemrosesan pengalaman."]
  , ["mengapa menguap menular; menguap", "Biologi", "Menguap yang menular mungkin berkaitan dengan perhatian sosial dan mekanisme saraf, tetapi penyebab pastinya masih diteliti. Tidak semua orang merespons dengan cara yang sama."]
  , ["kenapa kucing mendengkur; purring", "Hewan", "Kucing mendengkur dalam berbagai situasi, termasuk saat nyaman, mencari perhatian, atau kadang ketika stres dan tidak sehat. Perhatikan bahasa tubuh dan perubahan perilaku, bukan suara saja."]
  , ["kenapa anjing mengibaskan ekor", "Hewan", "Ekor yang bergerak menunjukkan keadaan emosional atau komunikasi, tetapi tidak selalu berarti anjing senang. Perhatikan posisi tubuh, telinga, ekspresi, dan konteks; beri ruang jika terlihat tegang."]
  , ["lebah menghasilkan madu; madu", "Biologi", "Lebah madu mengumpulkan nektar, mengolahnya dengan enzim, lalu menyimpan dan mengurangi kadar airnya di sarang hingga menjadi madu. Madu menjadi cadangan makanan koloni."]
  , ["kopi berasal dari mana; sejarah kopi", "Sejarah makanan", "Kopi berasal dari biji buah tanaman kopi. Sejarah penyebarannya terkait kawasan Ethiopia dan Yaman sebelum berkembang ke berbagai wilayah dunia melalui perdagangan."]
  , ["cokelat berasal dari; kakao", "Makanan", "Cokelat dibuat dari biji kakao yang difermentasi, dikeringkan, dipanggang, dan diolah. Kakao telah digunakan masyarakat Mesoamerika jauh sebelum menyebar ke Eropa."]
  , ["roti mengembang; ragi", "Sains makanan", "Ragi memfermentasi gula dan menghasilkan karbon dioksida. Gas terperangkap dalam jaringan adonan sehingga roti mengembang saat proses fermentasi dan pemanggangan."]
  , ["telur matang; protein denaturasi", "Sains makanan", "Saat telur dipanaskan, protein mengalami denaturasi dan membentuk jaringan yang membuat putih serta kuning telur mengeras. Waktu dan suhu menentukan tekstur dan keamanan pangan."]
  , ["kenapa bawang membuat menangis", "Sains makanan", "Saat bawang dipotong, selnya rusak dan melepaskan senyawa yang dapat membentuk gas iritan bagi mata. Pisau tajam, ventilasi baik, atau mendinginkan bawang sebentar dapat membantu mengurangi iritasi."]
  , ["fermentasi; yoghurt; tempe", "Sains makanan", "Fermentasi menggunakan mikroorganisme untuk mengubah bahan pangan. Tempe dibuat dengan kapang Rhizopus, sedangkan yoghurt menggunakan bakteri asam laktat untuk mengubah laktosa menjadi asam laktat."]
  , ["perbedaan vegan vegetarian", "Makanan", "Vegetarian umumnya tidak memakan daging, tetapi sebagian masih mengonsumsi telur atau susu. Vegan menghindari bahan dan produk hewani sejauh memungkinkan, termasuk dalam makanan."]
  , ["bahasa tubuh kucing; kucing ekor", "Hewan", "Kucing menggunakan ekor, telinga, mata, suara, dan postur untuk berkomunikasi. Ekor tegak sering menunjukkan sikap ramah, tetapi arti gestur perlu dilihat bersama konteks lainnya."]
  , ["perbedaan laut samudra", "Geografi", "Laut biasanya merupakan bagian dari samudra yang lebih kecil atau lebih dekat dengan daratan, sedangkan samudra adalah hamparan air asin yang sangat luas. Batas istilah dapat berbeda dalam penggunaan geografis."]
  , ["negara terbesar; rusia", "Geografi", "Rusia adalah negara terluas di dunia berdasarkan luas wilayah. Negara ini membentang di Eropa Timur dan Asia Utara."]
  , ["negara terkecil; vatikan", "Geografi", "Kota Vatikan merupakan negara berdaulat terkecil di dunia berdasarkan luas wilayah dan jumlah penduduk."]
  , ["gunung tertinggi dunia; everest", "Geografi", "Gunung Everest adalah puncak tertinggi di atas permukaan laut. Ketinggian resminya sekitar 8.848,86 meter berdasarkan pengukuran bersama Nepal dan Tiongkok."]
  , ["sungai terpanjang dunia; nil amazon", "Geografi", "Sungai Nil dan Amazon sering disebut dalam perdebatan sungai terpanjang, karena hasil bergantung pada cara menentukan sumber dan mengukur aliran. Amazon umumnya memiliki debit air terbesar."]
  , ["bahasa paling banyak penutur", "Bahasa", "Jumlah penutur bergantung apakah yang dihitung penutur asli atau total. Bahasa Inggris memiliki jumlah penutur total sangat besar, sedangkan Mandarin termasuk yang terbesar berdasarkan penutur asli."]
  , ["kalender masehi; tahun kabisat", "Pengetahuan umum", "Tahun kabisat Gregorian memiliki 366 hari dengan 29 Februari. Tahun yang habis dibagi 4 biasanya kabisat, kecuali tahun abad yang tidak habis dibagi 400."]
  , ["kompas; arah mata angin", "Geografi", "Empat arah mata angin utama adalah utara, timur, selatan, dan barat. Kompas magnetik menunjuk mendekati utara magnetik, yang tidak persis sama dengan utara geografis."]
  , ["peta; skala peta", "Geografi", "Skala peta menunjukkan perbandingan jarak pada peta dengan jarak sebenarnya. Skala 1:100.000 berarti 1 cm pada peta mewakili 100.000 cm atau 1 km di lapangan."]
  , ["demam berdarah dengue; dbd", "Kesehatan umum", "Demam berdarah dengue ditularkan melalui nyamuk Aedes. Gejalanya dapat berupa demam, nyeri, mual, atau tanda perdarahan. Waspadai tanda bahaya dan segera cari layanan kesehatan; jangan mengandalkan diagnosis bot."]
  , ["antibiotik; penggunaan antibiotik", "Kesehatan umum", "Antibiotik digunakan untuk mengobati infeksi bakteri tertentu, bukan infeksi virus seperti flu biasa. Gunakan hanya sesuai resep tenaga kesehatan dan jangan berbagi atau menyimpan sisa antibiotik untuk penggunaan sendiri."]
  , ["tekanan darah; hipertensi", "Kesehatan umum", "Tekanan darah adalah tekanan aliran darah pada dinding arteri. Hipertensi sering tidak menimbulkan gejala, sehingga pengukuran yang benar dan konsultasi tenaga kesehatan penting untuk penilaian."]
  , ["kesehatan gigi; sikat gigi", "Kesehatan umum", "Menjaga gigi termasuk menyikat gigi dua kali sehari dengan pasta gigi berfluorida, membersihkan sela gigi, membatasi konsumsi gula berlebih, dan melakukan pemeriksaan gigi berkala."]
  , ["postur duduk; ergonomi", "Kesehatan umum", "Ergonomi membantu menyesuaikan lingkungan kerja dengan tubuh. Atur layar setinggi mata, dukung punggung, letakkan kaki stabil, dan ubah posisi secara berkala agar tidak terlalu lama diam."]
  , ["meditasi; mindfulness", "Kesejahteraan", "Mindfulness adalah latihan memperhatikan pengalaman saat ini dengan sikap terbuka. Contoh sederhana adalah memperhatikan napas selama beberapa menit tanpa memaksa pikiran berhenti muncul."]
  , ["motivasi; tujuan hidup", "Pengembangan diri", "Tujuan yang jelas biasanya lebih mudah dijalankan jika dipecah menjadi langkah kecil, punya batas waktu realistis, dan ditinjau secara berkala. Motivasi bisa naik turun; sistem dan kebiasaan membantu menjaga kemajuan."]
  , ["cara meminta maaf; minta maaf", "Komunikasi", "Permintaan maaf yang tulus menyebut tindakan yang dilakukan, mengakui dampaknya, tidak menyalahkan korban, dan menjelaskan perubahan konkret agar kesalahan tidak terulang."]
  , ["cara menerima kritik; kritik", "Pengembangan diri", "Saat menerima kritik, dengarkan sampai selesai, minta contoh spesifik, pisahkan masukan yang berguna dari cara penyampaiannya, lalu tentukan tindakan yang realistis."]
  , ["cara mengambil keputusan; decision making", "Pengembangan diri", "Untuk mengambil keputusan, tentukan tujuan, kumpulkan fakta, buat beberapa pilihan, bandingkan manfaat dan risikonya, lalu pilih dan evaluasi hasil. Untuk keputusan besar, jangan terburu-buru."]
  , ["uang darurat; dana darurat", "Keuangan dasar", "Dana darurat adalah simpanan yang mudah diakses untuk kebutuhan tak terduga. Besarnya disesuaikan dengan pengeluaran, tanggungan, kestabilan pendapatan, dan kondisi pribadi."]
  , ["utang; pinjaman; bunga pinjaman", "Keuangan dasar", "Sebelum meminjam, pahami total pembayaran, bunga, biaya, denda, tenor, dan kemampuan membayar. Hindari pinjaman yang tidak jelas legalitasnya atau menekan untuk mengambil keputusan cepat."]
  , ["asuransi; fungsi asuransi", "Keuangan dasar", "Asuransi membantu mengalihkan sebagian risiko keuangan sesuai polis dan ketentuannya. Periksa manfaat, pengecualian, premi, masa tunggu, dan prosedur klaim sebelum membeli."]
  , ["pajak pengertian; fungsi pajak", "Ekonomi", "Pajak adalah kontribusi wajib berdasarkan undang-undang yang digunakan untuk membiayai kebutuhan publik dan layanan pemerintah. Jenis, tarif, serta kewajiban pajak bergantung aturan yang berlaku."]
  , ["supply chain; rantai pasok", "Bisnis", "Rantai pasok mencakup aliran bahan, informasi, dan produk dari pemasok hingga konsumen. Pengelolaan yang baik memperhatikan persediaan, transportasi, kualitas, biaya, dan risiko gangguan."]
  , ["model bisnis; business model", "Bisnis", "Model bisnis menjelaskan siapa pelanggan, masalah yang diselesaikan, nilai yang ditawarkan, cara memperoleh pendapatan, biaya utama, dan sumber daya yang diperlukan."]
  , ["produk minimum; mvp", "Bisnis dan teknologi", "Minimum Viable Product adalah versi awal produk dengan fitur inti yang cukup untuk menguji asumsi dan memperoleh masukan pengguna. Tujuannya belajar cepat, bukan merilis produk yang tidak aman atau tidak layak."]
  , ["ux ui; user experience", "Desain digital", "UI adalah antarmuka yang dilihat dan digunakan, sedangkan UX mencakup keseluruhan pengalaman pengguna. Desain yang baik jelas, konsisten, mudah diakses, dan membantu pengguna menyelesaikan tugas."]
  , ["aksesibilitas website; accessibility", "Teknologi web", "Aksesibilitas web membantu orang dengan beragam kemampuan menggunakan situs. Praktik penting termasuk kontras cukup, teks alternatif gambar, navigasi keyboard, label formulir, dan struktur heading yang jelas."]
  , ["responsive design; website mobile", "Teknologi web", "Responsive design membuat tata letak menyesuaikan ukuran layar. Gunakan layout fleksibel, gambar adaptif, breakpoint seperlunya, dan uji pada ponsel, tablet, serta desktop."]
  , ["seo; search engine optimization", "Teknologi web", "SEO membantu mesin pencari memahami halaman. Dasarnya meliputi konten bermanfaat, judul deskriptif, struktur yang jelas, kecepatan baik, tautan relevan, dan pengalaman pengguna yang baik."]
  , ["domain hosting; perbedaan domain hosting", "Teknologi web", "Domain adalah alamat yang digunakan untuk menemukan situs, sedangkan hosting menyediakan tempat menjalankan atau menyimpan situs. Keduanya saling melengkapi tetapi merupakan layanan berbeda."]
  , ["telegram bot; bot telegram", "Teknologi", "Telegram Bot adalah akun otomatis yang berinteraksi melalui Bot API. Bot dapat menerima pesan, menampilkan tombol, mengirim media, dan terhubung ke server atau database sesuai programnya."]
  , ["webhook polling; telegram", "Teknologi", "Webhook mengirim pembaruan ke server melalui HTTP ketika peristiwa terjadi. Long polling membuat aplikasi meminta pembaruan secara berkala. Pilihan bergantung pada hosting, kebutuhan latensi, dan arsitektur."]
  , ["neon database; postgres; postgresql", "Teknologi", "PostgreSQL adalah sistem database relasional open-source. Neon menyediakan PostgreSQL terkelola dengan fitur cloud. Jaga kredensial koneksi, gunakan query parameter, dan siapkan backup sesuai kebutuhan."]
  , ["json; format json", "Informatika", "JSON adalah format teks untuk pertukaran data dengan struktur objek, array, string, angka, boolean, dan null. JSON umum digunakan oleh API karena mudah dibaca manusia dan diproses mesin."]
  , ["debugging; mencari bug", "Pemrograman", "Debugging adalah proses menemukan dan memperbaiki kesalahan program. Baca pesan error lengkap, ulangi masalah, isolasi bagian terkait, periksa input, lalu uji perubahan dengan kasus yang relevan."]
  , ["testing; unit test", "Pemrograman", "Testing memeriksa apakah perangkat lunak bekerja sesuai harapan. Unit test menguji bagian kecil, integration test memeriksa interaksi komponen, dan end-to-end test memeriksa alur pengguna."]
  , ["open source; perangkat lunak sumber terbuka", "Teknologi", "Open source berarti lisensi perangkat lunak memberi hak tertentu untuk melihat, menggunakan, mengubah, dan membagikan kode. Tetap periksa lisensi karena kewajiban tiap lisensi berbeda."]
  , ["lisensi mit apache gpl", "Teknologi", "MIT, Apache 2.0, dan GPL adalah contoh lisensi perangkat lunak open source dengan ketentuan berbeda. Sebelum memakai atau mendistribusikan kode, baca lisensi dan kewajiban atribusi atau distribusinya."]
  , ["cloudflare; dns; cdn", "Teknologi", "DNS menerjemahkan nama domain menjadi alamat jaringan. CDN menyimpan salinan konten di lokasi yang lebih dekat dengan pengguna untuk mempercepat akses. Cloudflare menyediakan layanan DNS, CDN, keamanan, dan jaringan."]
  , ["backup database; migrasi database", "Teknologi", "Sebelum migrasi database, buat cadangan, uji migrasi pada lingkungan terpisah, rencanakan rollback, dan verifikasi jumlah serta konsistensi data setelah proses selesai."]
  , ["kompres gambar; format jpeg png webp", "Teknologi media", "JPEG cocok untuk foto dengan kompresi lossy, PNG cocok untuk grafik atau transparansi tanpa kehilangan data, dan WebP mendukung kompresi lossy maupun lossless dengan dukungan transparansi."]
  , ["frame rate fps; video", "Teknologi media", "Frame rate adalah jumlah bingkai per detik. 24 fps sering digunakan untuk tampilan sinematik, 30 fps umum untuk video sehari-hari, dan 60 fps memberi gerakan lebih halus tetapi ukuran file dapat meningkat."]
  , ["subtitle srt; caption video", "Teknologi media", "File SRT menyimpan teks subtitle beserta waktu mulai dan berakhir. Pastikan encoding UTF-8, urutan waktu benar, dan sinkronisasi sesuai ucapan."]
  , ["hak cipta musik; copyright lagu", "Literasi digital", "Musik dan rekaman umumnya dilindungi hak cipta. Gunakan musik yang kamu buat, berlisensi sesuai kebutuhan, atau berada di domain publik setelah memeriksa status haknya."]
  , ["kebudayaan; budaya", "Pengetahuan umum", "Budaya mencakup nilai, bahasa, kebiasaan, seni, pengetahuan, dan praktik yang dipelajari serta dibagikan dalam kelompok masyarakat. Budaya bersifat dinamis dan beragam di dalam satu negara sekalipun."]
  , ["bahasa daerah indonesia; bahasa", "Pengetahuan umum", "Indonesia memiliki ratusan bahasa daerah. Bahasa Indonesia menjadi bahasa nasional dan bahasa persatuan, sementara bahasa daerah tetap penting sebagai warisan budaya dan identitas komunitas."]
  , ["ASEAN; negara asean", "Geografi dan sejarah", "ASEAN adalah organisasi kerja sama negara-negara Asia Tenggara. Kerja samanya mencakup bidang ekonomi, sosial budaya, pendidikan, dan keamanan regional."]
  , ["pbb; perserikatan bangsa bangsa", "Pengetahuan umum", "Perserikatan Bangsa-Bangsa didirikan pada 1945 untuk mendorong kerja sama internasional, perdamaian, keamanan, hak asasi manusia, dan pembangunan."]
  , ["olimpiade; sejarah olimpiade", "Olahraga", "Olimpiade modern pertama berlangsung di Athena pada 1896. Gerakan Olimpiade menyelenggarakan ajang olahraga musim panas dan musim dingin dengan cabang yang dapat berubah dari waktu ke waktu."]
  , ["sepak bola; aturan sepak bola", "Olahraga", "Sepak bola dimainkan dua tim yang masing-masing menurunkan hingga sebelas pemain di lapangan. Tujuannya mencetak gol ke gawang lawan dengan mengikuti aturan permainan, termasuk offside dan pelanggaran."]
  , ["basket; bola basket", "Olahraga", "Bola basket dimainkan dua tim yang berusaha memasukkan bola ke ring lawan. Poin bergantung lokasi tembakan dan lemparan bebas; aturan rinci dapat berbeda antara kompetisi."]
  , ["bulutangkis; badminton", "Olahraga", "Bulutangkis dimainkan tunggal atau ganda menggunakan raket dan shuttlecock. Pertandingan umumnya memakai sistem best of three game hingga 21 poin per gim dengan aturan selisih dan batas poin."]
  , ["catur; aturan catur", "Olahraga dan permainan", "Catur dimainkan dua pihak di papan 8×8. Tujuan utama adalah melakukan skakmat terhadap raja lawan, yaitu posisi raja diserang dan tidak memiliki langkah legal untuk menghindar."]
  , ["pola tidur remaja; tidur", "Kesehatan umum", "Kebutuhan tidur bergantung usia. Remaja umumnya membutuhkan sekitar 8–10 jam per malam. Jadwal konsisten dan lingkungan tidur yang nyaman dapat membantu."]
  , ["dehidrasi tanda; minum air", "Kesehatan umum", "Tanda dehidrasi dapat mencakup haus, mulut kering, urine lebih pekat, dan pusing. Kebutuhan cairan bervariasi menurut cuaca, aktivitas, dan kondisi tubuh."]
  , ["sinar matahari vitamin d", "Kesehatan umum", "Tubuh dapat membentuk vitamin D saat kulit terpapar sinar UVB. Paparan aman bergantung lokasi, waktu, warna kulit, dan kondisi individu; hindari sengatan matahari dan ikuti panduan kesehatan setempat."]
  , ["gizi seimbang; isi piringku", "Gizi umum", "Pola makan seimbang mengutamakan variasi makanan, sayur dan buah, sumber protein, serta makanan pokok. Pedoman porsi dapat berbeda menurut kebutuhan dan panduan kesehatan setempat."]
  , ["keracunan makanan; makanan basi", "Kesehatan umum", "Keracunan makanan dapat menyebabkan mual, muntah, diare, atau demam. Jaga kebersihan, pisahkan bahan mentah dan matang, masak hingga aman, dan simpan makanan pada suhu yang tepat. Gejala berat memerlukan bantuan medis."]
  , ["cuci buah sayur; keamanan pangan", "Kesehatan umum", "Cuci buah dan sayur dengan air mengalir sebelum dimakan atau diolah. Jangan gunakan sabun rumah tangga pada bahan pangan. Simpan dan tangani makanan secara higienis."]
  , ["sampah elektronik; e waste", "Lingkungan", "Sampah elektronik dapat mengandung bahan yang perlu ditangani khusus. Jangan membuang baterai dan perangkat elektronik sembarangan; manfaatkan titik pengumpulan atau program daur ulang resmi."]
  , ["kompos; sampah organik", "Lingkungan", "Kompos dibuat melalui penguraian bahan organik seperti sisa sayur dan daun. Campurkan bahan kaya karbon dan nitrogen, jaga kelembapan serta aerasi, dan hindari bahan yang menarik hama."]
  , ["hemat listrik; energi rumah", "Kehidupan sehari-hari", "Menghemat listrik dapat dilakukan dengan mematikan perangkat yang tidak digunakan, memakai lampu efisien, mengatur pendingin ruangan secara wajar, dan memilih peralatan berlabel efisiensi energi."]
  , ["gempa indonesia; cincin api", "Geografi", "Indonesia berada di kawasan pertemuan beberapa lempeng tektonik dan bagian dari Cincin Api Pasifik. Kondisi ini membuat sejumlah wilayah memiliki risiko gempa dan aktivitas gunung api."]
  , ["bahasa indonesia ejaan; eyd", "Bahasa", "Ejaan bahasa Indonesia mengatur penulisan huruf, kata, unsur serapan, dan tanda baca. Untuk aturan resmi dan contoh terbaru, rujuk Ejaan Bahasa Indonesia yang Disempurnakan (EYD) dari lembaga bahasa pemerintah."]
  , ["kalimat efektif; menulis efektif", "Bahasa", "Kalimat efektif menyampaikan gagasan secara jelas, hemat, logis, dan sesuai kaidah. Hindari kata mubazir, susunan ambigu, dan pengulangan yang tidak diperlukan."]
  , ["paragraf deduktif induktif", "Bahasa", "Paragraf deduktif menempatkan gagasan utama di awal lalu diikuti penjelasan. Paragraf induktif menyajikan rincian terlebih dahulu dan menyimpulkan gagasan utama di akhir."]
  , ["apa itu filosofi; filsafat", "Filsafat", "Filsafat adalah kajian kritis tentang pertanyaan mendasar mengenai pengetahuan, kenyataan, nilai, pikiran, dan kehidupan. Cabangnya antara lain etika, logika, metafisika, dan epistemologi."]
  , ["etika; moral; perbedaan etika moral", "Filsafat", "Etika adalah kajian tentang apa yang seharusnya dilakukan dan alasan di baliknya. Moral merujuk pada norma atau keyakinan tentang baik dan buruk yang dianut individu atau masyarakat."]
  , ["logika; berpikir logis", "Filsafat", "Logika mempelajari aturan penalaran yang baik. Argumen terdiri dari premis dan kesimpulan; argumen valid jika kesimpulan mengikuti premis menurut bentuk penalarannya."]
  , ["paradoks; contoh paradoks", "Pengetahuan umum", "Paradoks adalah pernyataan atau situasi yang tampak bertentangan atau sulit diterima secara intuitif. Paradoks dapat membantu menguji asumsi dan memperjelas definisi suatu konsep."]
  , ["mengapa waktu terasa cepat", "Psikologi umum", "Persepsi waktu dipengaruhi perhatian, emosi, kebaruan pengalaman, dan ingatan. Rutinitas dapat terasa berlalu cepat, sementara pengalaman baru sering meninggalkan lebih banyak penanda dalam ingatan."]
  , ["memori; cara kerja ingatan", "Psikologi umum", "Ingatan melibatkan proses pengodean, penyimpanan, dan pengambilan informasi. Perhatian, tidur, pengulangan bermakna, serta latihan mengingat dapat memengaruhi seberapa baik informasi dipelajari."]
  , ["bias konfirmasi; confirmation bias", "Psikologi umum", "Bias konfirmasi adalah kecenderungan mencari atau menafsirkan informasi yang mendukung keyakinan sendiri. Untuk menguranginya, cari bukti yang berlawanan dan tetapkan standar bukti sebelum menilai."]
  , ["efek dunning kruger", "Psikologi umum", "Efek Dunning–Kruger merujuk pada temuan bahwa keterampilan rendah dalam suatu bidang dapat membuat seseorang sulit menilai keterbatasan dirinya. Efek ini tidak berarti semua orang yang percaya diri pasti tidak kompeten."]
  , ["kecerdasan emosional; emotional intelligence", "Psikologi umum", "Kecerdasan emosional mencakup kemampuan mengenali, memahami, dan mengelola emosi diri serta merespons emosi orang lain dengan tepat. Istilah ini memiliki beberapa model dan cara pengukuran."]
  , ["persahabatan; hubungan sehat", "Kehidupan sehari-hari", "Persahabatan yang sehat dibangun dengan rasa hormat, kepercayaan, komunikasi, batas pribadi, dan dukungan timbal balik. Tidak harus selalu sepakat untuk tetap saling menghargai."]
  , ["bullying; perundungan", "Kehidupan sehari-hari", "Perundungan adalah perilaku agresif yang berulang dan melibatkan ketimpangan kekuatan. Jika mengalaminya, simpan bukti bila aman, cari dukungan orang dewasa tepercaya, dan laporkan melalui saluran sekolah atau lembaga terkait."]
  , ["literasi media; media sosial", "Literasi digital", "Gunakan media sosial dengan sadar: periksa sumber, atur privasi, pikirkan sebelum membagikan, dan ingat bahwa algoritma dapat menampilkan konten yang memperkuat minat atau pandangan tertentu."]
  , ["algoritma rekomendasi; feed media sosial", "Teknologi", "Algoritma rekomendasi memilih konten berdasarkan sinyal seperti interaksi, topik, dan preferensi. Hasilnya dapat membantu menemukan konten, tetapi juga dapat membatasi variasi informasi yang terlihat."]
  , ["e commerce; belanja online aman", "Kehidupan sehari-hari", "Saat belanja online, periksa reputasi penjual, deskripsi, ulasan yang masuk akal, kebijakan pengembalian, dan metode pembayaran aman. Waspadai harga tidak wajar serta permintaan transaksi di luar platform."]
  , ["kontrak; membaca kontrak", "Kehidupan sehari-hari", "Sebelum menyetujui kontrak, baca ruang lingkup, biaya, durasi, kewajiban, pembatalan, penalti, dan penyelesaian sengketa. Untuk perjanjian penting atau rumit, mintalah bantuan profesional yang kompeten."]
  , ["hak cipta; merek dagang; paten", "Pengetahuan umum", "Hak cipta melindungi karya ekspresif, merek dagang melindungi tanda pembeda barang atau jasa, dan paten melindungi invensi sesuai syarat hukum. Perlindungan dan masa berlaku berbeda menurut yurisdiksi."]
  , ["perbedaan negara bangsa", "Pengetahuan umum", "Negara adalah entitas politik dengan wilayah, penduduk, pemerintahan, dan kedaulatan. Bangsa merujuk pada komunitas yang memiliki identitas atau ikatan bersama; keduanya tidak selalu memiliki batas yang sama."]
  , ["urbanisasi; kota desa", "Geografi", "Urbanisasi adalah meningkatnya proporsi penduduk yang tinggal di wilayah perkotaan, sering disertai perpindahan penduduk. Dampaknya dapat mencakup peluang ekonomi sekaligus tekanan pada perumahan, transportasi, dan layanan publik."]
  , ["demografi; piramida penduduk", "Geografi", "Demografi mempelajari struktur dan perubahan penduduk, termasuk kelahiran, kematian, dan migrasi. Piramida penduduk menggambarkan komposisi umur dan jenis kelamin suatu populasi."]
  , ["migrasi; imigrasi emigrasi", "Geografi", "Migrasi adalah perpindahan penduduk. Imigrasi berarti masuk ke suatu negara atau wilayah, sedangkan emigrasi berarti keluar dari negara atau wilayah asal."]
  , ["pariwisata berkelanjutan", "Pariwisata", "Pariwisata berkelanjutan berupaya mengurangi dampak lingkungan, menghormati budaya lokal, dan memberi manfaat ekonomi bagi masyarakat setempat. Pengunjung dapat mendukungnya dengan mengikuti aturan lokal dan mengurangi sampah."]
  , ["mata uang; rupiah; yen", "Keuangan", "Rupiah adalah mata uang Indonesia dengan kode IDR, sedangkan yen adalah mata uang Jepang dengan kode JPY. Nilai tukar berubah-ubah, sehingga gunakan kurs terkini dari sumber keuangan tepercaya untuk perhitungan transaksi."]
  , ["perbedaan gross net; gaji kotor bersih", "Keuangan", "Gaji bruto atau kotor adalah jumlah sebelum potongan. Gaji neto atau bersih adalah jumlah yang diterima setelah potongan seperti pajak dan iuran sesuai aturan."]
  , ["pengeluaran tetap variabel", "Keuangan", "Pengeluaran tetap cenderung berulang dengan jumlah relatif stabil, seperti sewa. Pengeluaran variabel berubah menurut pemakaian atau kebutuhan, seperti belanja harian dan transportasi."]
  , ["margin keuntungan; laba rugi", "Bisnis", "Laba adalah pendapatan dikurangi biaya. Margin laba menunjukkan bagian pendapatan yang menjadi laba, biasanya dihitung sebagai laba dibagi pendapatan lalu dikali 100 persen."]
  , ["break even point; titik impas", "Bisnis", "Titik impas adalah keadaan ketika total pendapatan sama dengan total biaya sehingga belum ada laba atau rugi. Untuk unit produk, BEP unit = biaya tetap dibagi selisih harga jual per unit dan biaya variabel per unit."]
  , ["stok; inventory; persediaan", "Bisnis", "Manajemen persediaan menjaga jumlah stok agar cukup memenuhi permintaan tanpa menimbun terlalu banyak. Pantau perputaran, waktu pasok, barang rusak, dan titik pemesanan ulang."]
  , ["customer persona; target pasar", "Bisnis", "Target pasar adalah kelompok pelanggan yang ingin dilayani. Persona pelanggan merangkum kebutuhan, perilaku, dan masalah segmen tersebut berdasarkan riset, bukan sekadar tebakan."]
  , ["analisis swot; kekuatan kelemahan", "Bisnis", "SWOT memetakan Strengths atau kekuatan, Weaknesses atau kelemahan, Opportunities atau peluang, dan Threats atau ancaman. Gunakan temuan konkret untuk menyusun tindakan, bukan hanya daftar kata."]
  , ["komunikasi krisis; menangani komplain", "Bisnis", "Saat menghadapi komplain, tanggapi dengan cepat dan tenang, akui dampak yang nyata, jelaskan fakta yang sudah diketahui, sampaikan langkah berikutnya, dan perbarui informasi jika ada perkembangan."]
  , ["sumber energi; energi fosil", "Sains", "Bahan bakar fosil seperti batu bara, minyak, dan gas terbentuk dari sisa organisme purba selama waktu geologi yang sangat panjang. Pembakarannya menghasilkan energi sekaligus emisi gas rumah kaca dan polutan."]
  , ["panel surya; cara kerja solar cell", "Teknologi energi", "Panel surya mengubah cahaya menjadi listrik melalui efek fotovoltaik pada sel semikonduktor. Produksi listrik dipengaruhi intensitas cahaya, orientasi, suhu, bayangan, dan kapasitas sistem."]
  , ["baterai; cara kerja baterai", "Teknologi", "Baterai menyimpan energi kimia dan mengubahnya menjadi energi listrik melalui reaksi elektrokimia. Kapasitas, tegangan, usia pakai, dan keamanan bergantung pada jenis kimia serta cara penggunaan."]
  , ["kendaraan listrik; electric vehicle", "Teknologi", "Kendaraan listrik menggunakan motor listrik dan baterai traksi. Dampak lingkungannya bergantung pada sumber listrik, proses pembuatan baterai, umur kendaraan, dan sistem daur ulang."]
  , ["robot; robotika", "Teknologi", "Robot adalah mesin yang dapat melakukan tugas secara otomatis atau semiotomatis. Sistem robotik dapat mencakup sensor, aktuator, pengendali, perangkat lunak, dan sumber daya."]
  , ["internet of things; iot", "Teknologi", "Internet of Things menghubungkan perangkat fisik yang memiliki sensor atau aktuator ke jaringan agar dapat mengirim data atau menerima perintah. Keamanan dan privasi perangkat IoT perlu diperhatikan."]
  , ["virtual reality; augmented reality", "Teknologi", "Virtual Reality menciptakan lingkungan digital imersif, sedangkan Augmented Reality menambahkan elemen digital ke pandangan dunia nyata. Keduanya digunakan dalam pendidikan, desain, hiburan, dan pelatihan."]
  , ["blockchain; cryptocurrency", "Teknologi", "Blockchain adalah jenis buku besar digital terdistribusi yang menyimpan catatan dalam blok yang saling terhubung. Cryptocurrency menggunakan teknologi ini atau sistem serupa, tetapi nilainya dapat sangat fluktuatif dan risikonya tinggi."]
  , ["machine learning; pembelajaran mesin", "Teknologi AI", "Machine learning adalah cabang AI yang membuat sistem mempelajari pola dari data untuk melakukan prediksi atau keputusan. Kualitas hasil bergantung pada data, tujuan, evaluasi, dan pengawasan manusia."]
  , ["data science; ilmu data", "Teknologi", "Data science menggabungkan statistik, pemrograman, dan pengetahuan bidang untuk mengolah data menjadi wawasan. Alur umum meliputi pengumpulan, pembersihan, eksplorasi, pemodelan, dan komunikasi hasil."]
  , ["big data; data besar", "Teknologi", "Big data merujuk pada kumpulan data yang besar, cepat berubah, atau beragam sehingga memerlukan metode khusus untuk penyimpanan dan analisis. Volume besar tidak otomatis berarti data berkualitas."]
  , ["komputasi kuantum; quantum computing", "Teknologi", "Komputasi kuantum menggunakan qubit dan prinsip mekanika kuantum. Komputer kuantum berpotensi unggul pada jenis masalah tertentu, tetapi bukan pengganti komputer biasa untuk semua tugas."]
  , ["vaksin mRNA; mrna", "Biologi", "Vaksin mRNA memberi instruksi sementara kepada sel untuk membuat bagian protein target sehingga sistem kekebalan dapat belajar mengenalinya. mRNA tidak mengubah DNA manusia."]
  , ["evolusi manusia; asal usul manusia", "Biologi", "Manusia modern, Homo sapiens, berevolusi di Afrika dan kemudian menyebar ke berbagai wilayah. Evolusi manusia merupakan proses bercabang dengan bukti fosil dan genetik yang terus diteliti."]
  , ["fosil; paleontologi", "Sains", "Fosil adalah sisa atau jejak organisme masa lampau yang terawetkan secara alami. Fosil membantu ilmuwan mempelajari sejarah kehidupan, lingkungan purba, dan perubahan evolusi."]
  , ["mikroskop; teleskop", "Sains", "Mikroskop membantu mengamati objek sangat kecil, sedangkan teleskop mengumpulkan cahaya atau sinyal dari objek jauh di alam semesta. Keduanya memperluas kemampuan pengamatan manusia."]
  , ["metode ilmiah; eksperimen", "Sains", "Metode ilmiah melibatkan pertanyaan, hipotesis, pengumpulan bukti, analisis, dan komunikasi hasil. Eksperimen yang baik mengendalikan variabel sejauh mungkin dan dapat diuji ulang."]
  , ["korelasi kausalitas; sebab akibat", "Sains", "Korelasi menunjukkan dua hal berubah bersama, tetapi tidak membuktikan bahwa satu menyebabkan yang lain. Untuk menilai sebab-akibat, perlu mempertimbangkan mekanisme, urutan waktu, faktor pengganggu, dan desain penelitian."]
  , ["teori ilmiah; hipotesis", "Sains", "Hipotesis adalah dugaan yang dapat diuji. Teori ilmiah adalah penjelasan luas yang didukung banyak bukti dan pengujian. Dalam sains, teori bukan sekadar tebakan."]
  , ["apa itu demokrasi langsung tidak langsung", "Kewarganegaraan", "Demokrasi langsung memungkinkan warga mengambil keputusan secara langsung, sedangkan demokrasi perwakilan memilih wakil untuk membuat keputusan atas nama warga. Banyak negara menggabungkan unsur keduanya."]
  , ["konstitusi; uud 1945", "Kewarganegaraan", "Konstitusi adalah aturan dasar penyelenggaraan negara. Di Indonesia, Undang-Undang Dasar Negara Republik Indonesia Tahun 1945 menjadi konstitusi tertulis utama."]
  , ["otonomi daerah; pemerintah daerah", "Kewarganegaraan", "Otonomi daerah memberi kewenangan kepada daerah untuk mengatur dan mengurus urusan pemerintahan tertentu sesuai undang-undang, dengan tetap berada dalam kerangka Negara Kesatuan Republik Indonesia."]
  , ["pemilu; asas luber jurdil", "Kewarganegaraan", "Pemilu Indonesia berasaskan langsung, umum, bebas, rahasia, jujur, dan adil. Ketentuan teknis dan jadwal pemilu harus merujuk pada peraturan serta informasi resmi yang berlaku."]
  , ["kerja di jepang; budaya kerja jepang", "Karier dan budaya", "Sebelum bekerja di Jepang, pelajari bahasa, kontrak, hak pekerja, aturan visa, keselamatan kerja, dan budaya komunikasi. Verifikasi informasi melalui lembaga resmi dan jangan membayar biaya perekrutan yang tidak jelas."]
  , ["visa jepang; izin tinggal jepang", "Informasi perjalanan", "Jenis visa dan izin tinggal Jepang bergantung pada tujuan perjalanan, kewarganegaraan, dan kondisi pemohon. Persyaratan dapat berubah; periksa Kedutaan Besar Jepang atau Immigration Services Agency Jepang."]
  , ["mata uang jepang; yen jepang", "Pengetahuan umum", "Mata uang Jepang adalah yen dengan simbol ¥ dan kode JPY. Pecahan uang kertas dan koin digunakan dalam transaksi sehari-hari."]
  , ["prefektur jepang; jumlah prefektur", "Geografi Jepang", "Jepang memiliki 47 prefektur. Prefektur-prefektur tersebut dikelompokkan ke dalam wilayah geografis seperti Hokkaido, Tohoku, Kanto, Chubu, Kansai, Chugoku, Shikoku, dan Kyushu-Okinawa."]
  , ["tokyo; ibu kota jepang", "Geografi Jepang", "Tokyo adalah pusat pemerintahan, ekonomi, dan budaya Jepang. Wilayah metropolitan Tokyo termasuk salah satu kawasan perkotaan terbesar di dunia."]
  , ["makanan khas jepang; washoku", "Budaya Jepang", "Washoku merujuk pada tradisi kuliner Jepang yang menekankan keseimbangan, bahan musiman, penyajian, dan cita rasa alami. Contoh hidangan Jepang termasuk sushi, soba, miso shiru, dan tempura."]
  , ["tatami; genkan; rumah jepang", "Budaya Jepang", "Genkan adalah area masuk rumah untuk melepas sepatu. Tatami adalah alas lantai tradisional dari bahan tanaman yang dianyam. Kebiasaan rumah dapat berbeda antar keluarga dan bangunan."]
  , ["perbedaan arigatou gozaimasu", "Bahasa Jepang", "ありがとう (arigatou) adalah ungkapan terima kasih yang lebih santai. ありがとうございます (arigatou gozaimasu) lebih sopan dan umum digunakan dalam situasi formal atau kepada orang yang belum akrab."]
  , ["ohayou konnichiwa konbanwa", "Bahasa Jepang", "おはようございます (ohayou gozaimasu) berarti selamat pagi; こんにちは (konnichiwa) digunakan sebagai sapaan siang atau umum; こんばんは (konbanwa) berarti selamat malam sebagai sapaan."]
  , ["itadakimasu gochisousama", "Bahasa Jepang", "いただきます (itadakimasu) diucapkan sebelum makan sebagai ungkapan rasa syukur. ごちそうさまでした (gochisousama deshita) diucapkan setelah makan untuk berterima kasih atas hidangan."]
  , ["desu masu; bentuk sopan", "Bahasa Jepang", "です (desu) dan ます (masu) digunakan dalam ragam sopan. Desu sering mengikuti kata benda atau kata sifat-na, sedangkan masu menjadi akhiran sopan kata kerja."]
  , ["kata sifat i na; keiyoushi", "Bahasa Jepang", "Bahasa Jepang memiliki kata sifat-i dan kata sifat-na. Kata sifat-i seperti あつい (atsui) dapat berubah bentuk, sedangkan kata sifat-na seperti しずか (shizuka) biasanya memakai な sebelum kata benda dan です dalam kalimat sopan."]
  , ["kalimat tanya ka; partikel ka", "Bahasa Jepang", "Partikel か (ka) di akhir kalimat sopan dapat membentuk pertanyaan. Contoh: これは何ですか (kore wa nan desu ka) = ini apa?"]
  , ["kata tunjuk kore sore are", "Bahasa Jepang", "これ (kore) berarti ini dekat pembicara; それ (sore) berarti itu dekat lawan bicara; あれ (are) berarti itu jauh dari keduanya. Bentuk sebelum kata benda adalah この, その, dan あの."]
  , ["kata tanya dare nani doko itsu", "Bahasa Jepang", "何 (nani/nan) berarti apa, 誰 (dare) siapa, どこ (doko) di mana, いつ (itsu) kapan, dan どう (dou) bagaimana. Bentuk sopan dapat memakai ですか."]
  , ["bahasa jepang angka tanggal", "Bahasa Jepang", "Tanggal Jepang memiliki bacaan khusus untuk beberapa hari, misalnya ついたち (tsuitachi) untuk tanggal 1, ふつか (futsuka) tanggal 2, みっか (mikka) tanggal 3. Pelajari daftar khusus karena tidak semua tanggal mengikuti pola biasa."]
  , ["counter jepang; josuushi", "Bahasa Jepang", "助数詞 (josuushi) adalah kata bantu bilangan untuk menghitung benda atau orang. Contoh: 人 (nin) untuk orang, 本 (hon) untuk benda panjang, 枚 (mai) untuk benda tipis, dan 冊 (satsu) untuk buku."]
  , ["kalimat pasif jepang; ukemi", "Bahasa Jepang", "Bentuk pasif Jepang disebut 受身 (ukemi). Secara umum, kata kerja diubah ke bentuk pasif untuk menyatakan subjek menerima tindakan. Konjugasi bergantung kelompok kata kerja."]
  , ["kalimat kausatif jepang; shieki", "Bahasa Jepang", "Bentuk kausatif Jepang disebut 使役 (shieki), digunakan untuk menyatakan membuat atau membiarkan seseorang melakukan sesuatu. Nuansanya bergantung konteks dan hubungan sosial."]
  , ["kalimat bersyarat jepang tara ba to", "Bahasa Jepang", "Bahasa Jepang memiliki beberapa pola syarat seperti と, ば, たら, dan なら. Pemilihannya bergantung hubungan sebab-akibat, urutan kejadian, saran, dan konteks pembicaraan."]
  , ["perbedaan wa ga jepang", "Bahasa Jepang", "は (wa) menandai topik pembicaraan, sedangkan が (ga) sering menandai subjek atau informasi yang difokuskan. Perbedaannya bergantung konteks; keduanya tidak dapat selalu saling menggantikan."]
  , ["perbedaan ni de jepang", "Bahasa Jepang", "に (ni) dapat menandai waktu, tujuan, penerima, atau lokasi keberadaan. で (de) sering menandai tempat berlangsungnya tindakan atau alat yang digunakan. Contoh: 学校にいます (ada di sekolah), 学校で勉強します (belajar di sekolah)."]
  , ["kalimat perkenalan kerja jepang", "Bahasa Jepang", "Contoh perkenalan sopan: はじめまして。私は [nama] と申します。インドネシア出身です。どうぞよろしくお願いいたします。 Artinya: Salam kenal, nama saya [nama], berasal dari Indonesia. Mohon kerja samanya."]
  , ["cara belajar kanji; menghafal kanji", "Bahasa Jepang", "Pelajari kanji bersama makna, komponen, cara baca, dan contoh kosakata. Gunakan pengulangan berjeda dan latihan menulis bila membantu, tetapi utamakan kemampuan mengenali kanji dalam kata dan kalimat."]
  , ["cara belajar hiragana cepat", "Bahasa Jepang", "Pelajari hiragana per baris, ucapkan bunyinya, tulis sambil mengingat bentuk, lalu uji diri dengan kartu acak. Setelah mengenali huruf, baca kata pendek agar tidak hanya hafal urutan tabel."]
  , ["cara belajar katakana", "Bahasa Jepang", "Mulai dari tabel katakana, bedakan bentuk yang mirip seperti シ/ツ dan ソ/ン, lalu latihan membaca nama, makanan, dan kata serapan. Tulis contoh kata untuk memperkuat ingatan."]
  , ["cara belajar listening jepang", "Bahasa Jepang", "Untuk melatih listening, dengarkan audio pendek sesuai level, tebak makna umum, dengarkan ulang sambil membaca transkrip, lalu tirukan pelafalan. Catat ungkapan yang sering muncul."]
  , ["shadowing bahasa jepang", "Bahasa Jepang", "Shadowing adalah latihan mengikuti audio penutur dengan jeda sangat singkat. Pilih materi yang mudah dipahami, dengarkan beberapa kali, lalu tirukan ritme, intonasi, dan pelafalan tanpa memaksakan kecepatan."]
  , ["dokkai strategi membaca jepang", "Bahasa Jepang", "Saat mengerjakan dokkai, baca pertanyaan terlebih dahulu bila membantu, temukan kata kunci, pahami hubungan antar kalimat, dan cari bukti jawaban di teks. Jangan memilih jawaban hanya karena ada kata yang sama."]
  , ["sakubun menulis bahasa jepang", "Bahasa Jepang", "Sakubun adalah karangan atau tulisan dalam bahasa Jepang. Mulailah dengan topik sederhana, susun kalimat pendek yang benar, gunakan penghubung, lalu periksa partikel, bentuk kata kerja, dan tanda baca."]
  , ["keigo kerja jepang; bahasa bisnis", "Bahasa Jepang", "Dalam komunikasi kerja Jepang, gunakan bentuk sopan dan ungkapan sesuai hubungan. Contoh pembuka email: お世話になっております (osewa ni natte orimasu). Nuansa keigo perlu dipelajari berdasarkan situasi."]
  , ["bahasa jepang angka uang yen", "Bahasa Jepang", "円 (えん / en) berarti yen. Contoh: 100円 (ひゃくえん / hyaku-en) = 100 yen; 1,000円 (せんえん / sen-en) = 1.000 yen."]
  , ["arah jalan bahasa jepang", "Bahasa Jepang", "右 (みぎ / migi) berarti kanan, 左 (ひだり / hidari) kiri, まっすぐ (massugu) lurus, 駅 (えき / eki) stasiun, dan 近く (ちかく / chikaku) dekat."]
  , ["darurat bahasa jepang; tasukete", "Bahasa Jepang", "助けてください (たすけてください / tasukete kudasai) berarti tolong bantu saya. 救急車を呼んでください (kyuukyuusha o yonde kudasai) berarti tolong panggil ambulans."]
  , ["belanja bahasa jepang; ikura", "Bahasa Jepang", "いくらですか (ikura desu ka) berarti berapa harganya? これをください (kore o kudasai) berarti saya mau yang ini. 安い (yasui) berarti murah dan 高い (takai) berarti mahal atau tinggi."]
  , ["restoran bahasa jepang; pesan makanan", "Bahasa Jepang", "メニューをお願いします (menyuu o onegaishimasu) berarti minta menu. これをお願いします (kore o onegaishimasu) berarti saya pesan yang ini. お会計お願いします (okaikei onegaishimasu) berarti minta tagihan."]
  , ["waktu musim jepang; haru natsu", "Bahasa Jepang", "四季 (shiki) berarti empat musim: 春 (haru) musim semi, 夏 (natsu) musim panas, 秋 (aki) musim gugur, dan 冬 (fuyu) musim dingin."]
  , ["hari dalam bahasa jepang", "Bahasa Jepang", "Hari dalam bahasa Jepang: 月曜日 (getsuyoubi) Senin, 火曜日 (kayoubi) Selasa, 水曜日 (suiyoubi) Rabu, 木曜日 (mokuyoubi) Kamis, 金曜日 (kinyoubi) Jumat, 土曜日 (doyoubi) Sabtu, 日曜日 (nichiyoubi) Minggu."]
  , ["bulan dalam bahasa jepang", "Bahasa Jepang", "Nama bulan dalam bahasa Jepang dibentuk dengan angka + 月 (がつ / gatsu): 1月 ichigatsu, 2月 nigatsu, 3月 sangatsu, dan seterusnya. Perhatikan bacaan khusus seperti 4月 shigatsu, 7月 shichigatsu, dan 9月 kugatsu."]
  , ["tanggal hari ini bahasa jepang", "Bahasa Jepang", "Untuk menyebut tanggal, gunakan angka dan 日 (にち / nichi), tetapi beberapa tanggal memiliki bacaan khusus seperti tsuitachi, futsuka, mikka, yokka, itsuka, muika, nanoka, youka, kokonoka, dan tooka."]
  , ["ungkapan meminta izin bahasa jepang", "Bahasa Jepang", "～てもいいですか (temo ii desu ka) berarti bolehkah saya...? Contoh: ここに座ってもいいですか (koko ni suwatte mo ii desu ka) = bolehkah saya duduk di sini?"]
  , ["ungkapan larangan bahasa jepang", "Bahasa Jepang", "～てはいけません (te wa ikemasen) berarti tidak boleh melakukan sesuatu. Contoh: ここで写真を撮ってはいけません = tidak boleh mengambil foto di sini."]
  , ["ungkapan keinginan bahasa jepang tai", "Bahasa Jepang", "Akhiran ～たい (tai) pada kata kerja menyatakan keinginan melakukan sesuatu. Contoh: 日本へ行きたいです (nihon e ikitai desu) = saya ingin pergi ke Jepang."]
  , ["ungkapan sedang melakukan bahasa jepang te iru", "Bahasa Jepang", "Pola ～ています (te imasu) dapat menyatakan tindakan yang sedang berlangsung atau keadaan hasil, bergantung kata kerja dan konteks. Contoh: 今勉強しています = sekarang sedang belajar."]
  , ["ungkapan pengalaman bahasa jepang koto ga aru", "Bahasa Jepang", "Pola ～たことがあります (ta koto ga arimasu) menyatakan pengalaman pernah melakukan sesuatu. Contoh: 日本へ行ったことがあります = saya pernah pergi ke Jepang."]
  , ["ungkapan harus bahasa jepang nakereba", "Bahasa Jepang", "～なければなりません (nakereba narimasen) menyatakan keharusan. Bentuk lain yang lebih kasual adalah ～なければならない atau ～ないといけない."]
  , ["ungkapan karena bahasa jepang kara node", "Bahasa Jepang", "から (kara) dan ので (node) dapat menyatakan alasan. ので sering terdengar lebih halus atau objektif, tetapi pemilihan bergantung konteks dan hubungan sosial."]
  , ["perbedaan minna no nihongo genki", "Belajar bahasa Jepang", "Minna no Nihongo dan Genki adalah dua seri buku populer untuk belajar bahasa Jepang. Pilih berdasarkan bahasa penjelasan, struktur pelajaran, latihan, dan dukungan audio yang sesuai kebutuhan."]
  , ["belajar bahasa jepang dari nol", "Belajar bahasa Jepang", "Urutan yang masuk akal untuk pemula: hiragana dan katakana, pelafalan, kosakata dasar, pola kalimat sederhana, partikel, kata kerja, kanji dasar, lalu latihan mendengar, membaca, dan percakapan secara rutin."]
  , ["apa itu jlpt; ujian bahasa jepang", "Bahasa Jepang", "JLPT adalah Japanese-Language Proficiency Test, ujian untuk mengukur kemampuan bahasa Jepang bagi penutur non-native. Terdiri dari lima level N5 sampai N1 dan menguji pengetahuan bahasa, membaca, serta menyimak."]
  , ["perbedaan jlpt nat jtest", "Bahasa Jepang", "JLPT, NAT-TEST, dan J.TEST adalah ujian kemampuan bahasa Jepang yang berbeda penyelenggara, format, jadwal, dan pengakuannya. Pastikan lembaga atau tujuan yang dituju menerima jenis sertifikat yang akan diambil."]
  , ["belajar untuk wawancara jepang", "Karier dan bahasa Jepang", "Persiapan wawancara Jepang dapat mencakup jikoshoukai, alasan melamar, pengalaman, kekuatan dan area pengembangan, serta pertanyaan tentang pekerjaan. Latih jawaban jujur dalam bahasa sopan dan jangan menghafal tanpa memahami makna."]
  , ["resume bahasa jepang rirekisho", "Karier dan bahasa Jepang", "履歴書 (rirekisho) adalah format riwayat hidup yang umum digunakan dalam proses lamaran kerja di Jepang. Format dan dokumen yang diminta dapat berbeda menurut perusahaan dan jenis pekerjaan."]
,

  // Pengetahuan tambahan: bahasa, masyarakat, ekonomi, budaya, kehidupan, dan hubungan sosial.
  ["hiragana; apa itu hiragana; huruf hiragana", "Bahasa Jepang", "ひらがな (hiragana) adalah salah satu sistem tulisan Jepang. Bentuknya melambangkan bunyi mora dan digunakan untuk kata asli Jepang, akhiran gramatikal, serta furigana. Contoh: あ (a), か (ka), さ (sa)."],
  ["katakana; apa itu katakana; huruf katakana", "Bahasa Jepang", "カタカナ (katakana) adalah sistem tulisan Jepang yang terutama dipakai untuk kata serapan, nama asing, onomatope tertentu, dan penekanan. Contoh: コーヒー (koohii, kopi) dan テレビ (terebi, televisi)."],
  ["kanji; apa itu kanji; huruf kanji", "Bahasa Jepang", "漢字 (kanji) adalah karakter yang berasal dari aksara Tionghoa dan digunakan bersama hiragana serta katakana. Satu kanji dapat memiliki beberapa cara baca. Pelajari kanji lewat kosakata dan kalimat, bukan hanya menghafal bentuknya."],
  ["romaji; romaji bahasa jepang", "Bahasa Jepang", "ローマ字 (roomaji) adalah penulisan bunyi bahasa Jepang memakai huruf Latin. Romaji membantu pemula di tahap awal, tetapi sebaiknya perlahan beralih membaca hiragana, katakana, dan kanji."],
  ["partikel wa; partikel は", "Bahasa Jepang", "Partikel は dibaca wa ketika berfungsi sebagai penanda topik. Contoh: 私は学生です (watashi wa gakusei desu) = saya adalah pelajar. は tidak selalu sama dengan penanda subjek が."],
  ["partikel ga; partikel が", "Bahasa Jepang", "Partikel が sering menandai subjek atau informasi yang menjadi fokus, misalnya 誰が来ますか (dare ga kimasu ka) = siapa yang datang? Pemakaiannya bergantung konteks dan tidak selalu dapat ditukar dengan は."],
  ["partikel o wo; partikel を", "Bahasa Jepang", "Partikel を (dibaca o) biasanya menandai objek langsung suatu tindakan. Contoh: 水を飲みます (mizu o nomimasu) = minum air."],
  ["partikel ni; partikel に", "Bahasa Jepang", "Partikel に memiliki beberapa fungsi, seperti penanda waktu tertentu, tujuan, penerima, atau lokasi keberadaan. Contoh: 7時に起きます = bangun pukul tujuh; 学校にいます = berada di sekolah."],
  ["partikel de; partikel で", "Bahasa Jepang", "Partikel で sering menandai tempat berlangsungnya kegiatan atau alat/cara. Contoh: 図書館で勉強します (toshokan de benkyou shimasu) = belajar di perpustakaan."],
  ["perbedaan desu masu; bentuk sopan desu masu", "Bahasa Jepang", "です (desu) dan ます (masu) digunakan dalam ragam sopan. Desu mengikuti predikat nominal atau kata sifat tertentu, sedangkan masu menjadi akhiran bentuk sopan kata kerja."],
  ["keigo; bahasa hormat jepang; sonkeigo kenjougo", "Bahasa Jepang", "敬語 (keigo) adalah ragam bahasa hormat. Tiga kelompok yang sering dipelajari ialah sonkeigo untuk meninggikan lawan bicara/orang yang dibicarakan, kenjougo untuk merendahkan tindakan diri sendiri, dan teineigo untuk kesopanan umum."],
  ["aisatsu; salam bahasa jepang", "Bahasa Jepang", "あいさつ (aisatsu) adalah ungkapan salam. Contoh: おはようございます (ohayou gozaimasu) selamat pagi, こんにちは (konnichiwa) halo/selamat siang, こんばんは (konbanwa) selamat malam, dan おやすみなさい (oyasuminasai) selamat tidur."],
  ["arigatou; terima kasih bahasa jepang", "Bahasa Jepang", "ありがとう (arigatou) berarti terima kasih dalam situasi santai. ありがとうございます (arigatou gozaimasu) lebih sopan. Untuk membalas, seseorang dapat mengatakan どういたしまして (dou itashimashite), meski ungkapan lain juga umum."],
  ["sumimasen; gomen nasai; meminta maaf jepang", "Bahasa Jepang", "すみません (sumimasen) dapat berarti permisi, maaf, atau menarik perhatian. ごめんなさい (gomen nasai) berarti maaf. Pilih ungkapan berdasarkan situasi dan tingkat formalitas."],
  ["aisatsu kerja; salam kantor jepang", "Bahasa Jepang", "Di tempat kerja Jepang, ungkapan seperti おはようございます, お先に失礼します (osaki ni shitsurei shimasu), dan お疲れ様です (otsukaresama desu) sering digunakan. Maknanya bergantung situasi dan hubungan kerja."],
  ["dialek kansai; kansai-ben", "Bahasa Jepang", "関西弁 (Kansai-ben) adalah kelompok dialek yang digunakan di wilayah Kansai, termasuk Osaka dan Kyoto. Intonasi dan beberapa kosakatanya berbeda dari bahasa Jepang standar, tetapi variasinya juga ada di dalam wilayah Kansai."],
  ["dialek jepang; hougen", "Bahasa Jepang", "方言 (hougen) berarti dialek. Jepang memiliki beragam dialek daerah dalam pelafalan, kosakata, dan tata bahasa. Bahasa Jepang standar banyak didasarkan pada ragam Tokyo, tetapi dialek lokal tetap menjadi bagian penting identitas daerah."],
  ["onaji; kata mirip bahasa jepang", "Bahasa Jepang", "Kosakata yang bunyinya mirip dapat memiliki kanji dan arti berbeda. Perhatikan konteks, kanji, dan contoh kalimat. Jangan hanya mengandalkan romaji ketika membedakan kata."],
  ["kanji onyomi kunyomi; cara baca kanji", "Bahasa Jepang", "音読み (onyomi) adalah bacaan kanji yang berasal dari tradisi pembacaan Tionghoa, sedangkan 訓読み (kunyomi) adalah bacaan berdasarkan kata asli Jepang. Satu kanji bisa memiliki lebih dari satu bacaan."],
  ["jlpt n5; level jlpt n5", "Ujian Bahasa Jepang", "JLPT N5 adalah level paling dasar dalam JLPT. Materinya mencakup ungkapan, kosakata, tata bahasa, membaca, dan menyimak tingkat pemula. Persiapan sebaiknya memakai latihan soal dan audio yang sesuai level."],
  ["jlpt n4; level jlpt n4", "Ujian Bahasa Jepang", "JLPT N4 menguji pemahaman bahasa Jepang dasar yang lebih luas dibanding N5, termasuk tata bahasa, kosakata, membaca, dan menyimak. Gunakan silabus dan contoh soal resmi untuk memahami formatnya."],
  ["jlpt n3; level jlpt n3", "Ujian Bahasa Jepang", "JLPT N3 merupakan tingkat menengah penghubung antara kemampuan dasar dan tingkat lanjut. Peserta perlu memahami teks dan percakapan sehari-hari dengan cakupan yang lebih beragam."],
  ["jlpt n2; level jlpt n2", "Ujian Bahasa Jepang", "JLPT N2 mengukur kemampuan memahami bahasa Jepang dalam situasi sehari-hari dan berbagai konteks yang lebih luas. Sertifikat yang dibutuhkan untuk pekerjaan atau studi tetap bergantung pada persyaratan institusi."],
  ["jlpt n1; level jlpt n1", "Ujian Bahasa Jepang", "JLPT N1 adalah level tertinggi JLPT. Ujiannya menuntut pemahaman bacaan dan audio yang kompleks. Lulus N1 tidak otomatis berarti fasih dalam semua bidang atau situasi komunikasi."],
  ["kaiwa; percakapan bahasa jepang", "Belajar bahasa Jepang", "会話 (kaiwa) berarti percakapan. Latih kaiwa dengan dialog singkat tentang perkenalan, belanja, arah, sekolah, dan pekerjaan. Fokus pada respons alami, mendengarkan, serta keberanian memperbaiki kesalahan."],
  ["bunpou; tata bahasa jepang", "Belajar bahasa Jepang", "文法 (bunpou) berarti tata bahasa. Pelajari pola kalimat dengan memahami fungsi, bentuk, contoh, dan situasi pemakaiannya. Buat beberapa kalimat sendiri agar pola tidak hanya dihafal."],
  ["kotoba; kosakata bahasa jepang", "Belajar bahasa Jepang", "言葉 (kotoba) berarti kata atau bahasa/ungkapan. Pelajari kosakata bersama kanji, cara baca, arti, kolokasi, dan contoh kalimat. Pengulangan berjeda membantu mengingat lebih lama."],
  ["dokkai; membaca bahasa jepang", "Belajar bahasa Jepang", "読解 (dokkai) berarti pemahaman bacaan. Latih dengan membaca teks sesuai level, mencari gagasan utama, memahami kata penghubung, dan menemukan bukti jawaban di dalam teks."],
  ["choukai; listening bahasa jepang", "Belajar bahasa Jepang", "聴解 (choukai) berarti pemahaman menyimak. Dengarkan materi pendek beberapa kali: pahami situasi, tangkap kata kunci, lalu periksa transkrip. Ulangi audio untuk mengenali intonasi dan ungkapan."],
  ["sakubun; menulis bahasa jepang", "Belajar bahasa Jepang", "作文 (sakubun) berarti karangan. Mulailah dari paragraf pendek tentang diri, keluarga, hobi, atau kegiatan harian. Periksa partikel, urutan kata, bentuk kata kerja, dan keterhubungan ide."],
  ["shodou; kaligrafi jepang", "Budaya Jepang", "書道 (shodou) adalah seni kaligrafi Jepang yang menggunakan kuas dan tinta. Latihan menekankan bentuk goresan, keseimbangan, ritme, dan konsentrasi. Ada berbagai gaya kaligrafi."],
  ["bahasa jepang sopan santai; teineigo", "Bahasa Jepang", "Bahasa Jepang memiliki ragam santai dan sopan. Pilih bentuk berdasarkan hubungan, usia, situasi, dan konteks. Dalam situasi formal atau dengan orang yang belum akrab, bentuk sopan sering menjadi pilihan aman."],
  ["populasi jepang; jumlah penduduk jepang; penduduk jepang", "Penduduk dan masyarakat Jepang", "Jepang memiliki penduduk lebih dari 120 juta jiwa dan jumlahnya sedang menurun dalam beberapa tahun terakhir. Angka pastinya berubah setiap tahun. Untuk statistik terbaru, periksa data resmi Statistics Bureau of Japan."],
  ["populasi menua jepang; lansia jepang; aging society", "Penduduk dan masyarakat Jepang", "Jepang menghadapi penuaan penduduk: proporsi warga lanjut usia besar sementara angka kelahiran rendah. Dampaknya terlihat pada kebutuhan layanan kesehatan, pensiun, tenaga kerja, transportasi, dan kebijakan keluarga."],
  ["angka kelahiran jepang; kelahiran rendah jepang", "Penduduk dan masyarakat Jepang", "Angka kelahiran Jepang telah lama berada pada tingkat rendah. Penyebabnya beragam dan saling berkaitan, seperti biaya membesarkan anak, pekerjaan, pernikahan yang tertunda, kondisi ekonomi, dan pembagian tanggung jawab keluarga."],
  ["orang asing di jepang; imigran jepang", "Penduduk dan masyarakat Jepang", "Jepang memiliki komunitas warga asing yang berasal dari berbagai negara. Jumlah dan komposisinya berubah dari waktu ke waktu. Pengalaman tinggal dapat berbeda menurut kota, pekerjaan, bahasa, dan status izin tinggal."],
  ["prefektur jepang; ken jepang; wilayah jepang", "Geografi Jepang", "Jepang dibagi menjadi 47 prefektur. Prefektur adalah unit administratif tingkat daerah. Tokyo memiliki status metropolitan, Hokkaido adalah prefektur yang luas, dan Osaka serta Kyoto berada di wilayah Kansai."],
  ["pulau utama jepang; honshu hokkaido kyushu shikoku", "Geografi Jepang", "Empat pulau utama Jepang adalah Honshu, Hokkaido, Kyushu, dan Shikoku. Selain itu terdapat banyak pulau kecil. Negara ini membentang dari wilayah utara yang dingin hingga kepulauan subtropis di selatan."],
  ["kota besar jepang; tokyo osaka nagoya", "Geografi Jepang", "Kota besar Jepang memiliki karakter berbeda. Tokyo adalah pusat pemerintahan dan bisnis, Osaka dikenal sebagai pusat perdagangan dan kuliner, Nagoya memiliki industri manufaktur kuat, sedangkan Sapporo merupakan pusat utama Hokkaido."],
  ["ibu kota jepang; tokyo", "Geografi Jepang", "Tokyo adalah pusat pemerintahan, ekonomi, dan budaya Jepang. Kawasan metropolitan Tokyo sangat luas dan terdiri dari banyak kota serta distrik, sehingga kehidupan di pusat kota bisa berbeda dari pinggiran."],
  ["gempa jepang; tsunami; bencana alam jepang", "Geografi dan keselamatan Jepang", "Jepang berada di kawasan aktif tektonik sehingga gempa bumi dapat terjadi. Negara ini memiliki sistem peringatan, standar bangunan, latihan evakuasi, dan panduan kesiapsiagaan. Ikuti instruksi otoritas setempat saat keadaan darurat."],
  ["gunung fuji; fujisan", "Geografi Jepang", "富士山 (Fujisan) adalah gunung tertinggi di Jepang dan simbol alam yang terkenal. Gunung ini merupakan gunung berapi yang saat ini tidak sedang meletus. Pendakian hanya boleh dilakukan dengan memperhatikan musim, jalur resmi, dan informasi keselamatan."],
  ["musim sakura; bunga sakura", "Budaya dan alam Jepang", "桜 (sakura) adalah bunga yang sangat dikenal di Jepang. Waktu mekarnya berbeda menurut wilayah dan kondisi cuaca, biasanya bergerak dari selatan ke utara. Hanami adalah tradisi menikmati bunga sakura bersama keluarga atau teman."],
  ["hanami; tradisi melihat sakura", "Budaya Jepang", "花見 (hanami) berarti menikmati bunga, terutama sakura. Orang berkumpul di taman untuk melihat bunga dan menghabiskan waktu bersama. Ikuti aturan taman, jaga kebersihan, dan hormati pengunjung lain."],
  ["matsuri; festival jepang", "Budaya Jepang", "祭り (matsuri) adalah festival atau perayaan lokal. Banyak matsuri terkait kuil, musim, sejarah, atau komunitas. Bentuknya berbeda-beda, misalnya parade, musik, tarian, dan stan makanan."],
  ["shinto; agama shinto", "Agama dan masyarakat Jepang", "神道 (Shinto) adalah tradisi keagamaan asli Jepang yang berkaitan dengan kami, tempat suci, dan ritual pemurnian. Praktik keagamaan masyarakat Jepang beragam; tidak semua orang menjalankan agama dengan cara yang sama."],
  ["buddha jepang; agama buddha jepang", "Agama dan masyarakat Jepang", "Buddhisme telah berpengaruh besar dalam sejarah, seni, dan tradisi Jepang. Berbagai aliran berkembang di Jepang. Sebagian orang mengikuti ritual Shinto dan Buddha dalam konteks kehidupan yang berbeda."],
  ["agama di jepang; kepercayaan jepang", "Agama dan masyarakat Jepang", "Kehidupan beragama di Jepang beragam. Shinto dan Buddhisme memiliki pengaruh sejarah dan budaya yang besar, sementara ada pula komunitas Kristen, agama lain, serta orang yang tidak mengidentifikasi diri sebagai penganut agama tertentu."],
  ["makanan jepang; washoku", "Kuliner Jepang", "和食 (washoku) merujuk pada tradisi kuliner Jepang. Hidangan sering menonjolkan nasi, sup, lauk, bahan musiman, dan penyajian seimbang. Pola makan modern Jepang juga mencakup banyak pengaruh internasional."],
  ["sushi; makanan sushi", "Kuliner Jepang", "寿司 (sushi) umumnya menggabungkan nasi berbumbu cuka dengan bahan seperti ikan, makanan laut, telur, atau sayuran. Tidak semua sushi memakai ikan mentah; ada banyak variasi regional dan modern."],
  ["ramen; makanan ramen", "Kuliner Jepang", "ラーメン (raamen) adalah mi dalam kuah yang memiliki banyak variasi, seperti shoyu, miso, shio, dan tonkotsu. Rasa, topping, dan gaya penyajian berbeda menurut toko dan daerah."],
  ["onigiri; nasi kepal jepang", "Kuliner Jepang", "おにぎり (onigiri) adalah nasi kepal yang sering dibentuk segitiga atau bulat dan dapat berisi umeboshi, salmon, atau bahan lain. Biasanya dibungkus nori, tetapi variasinya banyak."],
  ["tempura; makanan tempura", "Kuliner Jepang", "天ぷら (tempura) adalah bahan seperti sayuran atau makanan laut yang dilapisi adonan ringan lalu digoreng. Tekstur renyah dan saus pendamping menjadi bagian dari penyajiannya."],
  ["bento; bekal jepang", "Kuliner Jepang", "弁当 (bentou) adalah makanan bekal dalam kotak. Isinya dapat berupa nasi, lauk, sayuran, dan acar. Bento tersedia di rumah, sekolah, toko serba ada, stasiun, dan restoran."],
  ["etiket makan jepang; tata krama makan", "Budaya Jepang", "Saat makan di Jepang, beberapa kebiasaan umum ialah mengucapkan いただきます (itadakimasu) sebelum makan dan ごちそうさまでした (gochisousama deshita) setelahnya. Jangan menancapkan sumpit tegak di nasi atau mengoper makanan sumpit ke sumpit."],
  ["sumpit jepang; hashi", "Budaya Jepang", "箸 (hashi) berarti sumpit. Etiketnya mencakup tidak menunjuk orang dengan sumpit, tidak menggosok sumpit sekali pakai secara mencolok, dan tidak menancapkannya tegak di nasi karena mengingatkan pada ritual pemakaman."],
  ["ekonomi jepang; perekonomian jepang", "Ekonomi Jepang", "Jepang merupakan salah satu ekonomi besar dunia dengan sektor manufaktur, jasa, perdagangan, teknologi, dan keuangan. Kinerja ekonomi dipengaruhi konsumsi, ekspor, nilai yen, energi, demografi, dan kondisi ekonomi global."],
  ["industri jepang; manufaktur jepang", "Ekonomi Jepang", "Industri manufaktur Jepang dikenal dalam otomotif, mesin, elektronik, robotika, bahan kimia, dan peralatan presisi. Perusahaan besar dan pemasok kecil-menengah sama-sama berperan dalam rantai produksi."],
  ["mobil jepang; otomotif jepang", "Ekonomi Jepang", "Industri otomotif merupakan salah satu sektor penting Jepang. Produsen Jepang dikenal dalam mobil, sepeda motor, teknologi hibrida, dan komponen. Industri ini kini menghadapi persaingan global serta peralihan menuju kendaraan listrik."],
  ["teknologi jepang; robot jepang", "Ekonomi dan teknologi Jepang", "Jepang memiliki kekuatan dalam robot industri, otomasi, sensor, material, mesin presisi, dan riset. Teknologi digital dan perangkat lunak juga berkembang, meski kemajuan berbeda antarindustri."],
  ["yen; mata uang jepang; kurs yen", "Ekonomi Jepang", "円 (en) adalah mata uang Jepang dengan simbol ¥. Nilai tukarnya terhadap rupiah atau dolar berubah setiap saat karena kondisi pasar. Periksa kurs terbaru sebelum menukar uang atau membuat anggaran."],
  ["gaji di jepang; upah jepang", "Ekonomi dan pekerjaan Jepang", "Gaji di Jepang berbeda menurut prefektur, industri, pengalaman, jenis kontrak, dan jam kerja. Upah minimum ditetapkan berdasarkan prefektur dan direvisi berkala. Periksa informasi resmi terbaru serta hitung pajak, asuransi, dan biaya hidup."],
  ["biaya hidup jepang; hidup di jepang mahal", "Ekonomi dan kehidupan Jepang", "Biaya hidup di Jepang sangat berbeda menurut lokasi. Tokyo dan pusat kota besar cenderung lebih mahal daripada banyak daerah lain. Komponen utama biasanya tempat tinggal, transportasi, makanan, utilitas, dan asuransi."],
  ["pajak jepang; pajak penduduk", "Ekonomi Jepang", "Sistem pajak Jepang mencakup pajak nasional dan daerah. Pekerja dapat membayar pajak penghasilan serta pajak penduduk sesuai ketentuan. Kewajiban berbeda menurut status tinggal dan situasi pribadi; cek panduan resmi atau ahli pajak."],
  ["asuransi kesehatan jepang; kesehatan jepang", "Kehidupan di Jepang", "Banyak penduduk yang memenuhi syarat di Jepang terdaftar dalam sistem asuransi kesehatan publik. Rincian iuran dan biaya yang ditanggung bergantung pada jenis kepesertaan dan kondisi. Pendatang perlu memahami aturan pendaftaran setempat."],
  ["kerja di jepang; mencari pekerjaan jepang", "Karier di Jepang", "Untuk bekerja di Jepang, periksa jenis pekerjaan, persyaratan bahasa, kualifikasi, kontrak, status izin tinggal, upah, jam kerja, dan potongan gaji. Gunakan sumber resmi dan jangan membayar biaya perekrutan yang tidak jelas."],
  ["budaya kerja jepang; kerja kantoran jepang", "Karier dan budaya Jepang", "Budaya kerja Jepang tidak seragam. Sebagian tempat kerja menekankan ketepatan waktu, koordinasi tim, komunikasi sopan, dan pelaporan. Perusahaan modern juga memiliki variasi dalam jam kerja, fleksibilitas, dan gaya manajemen."],
  ["karoshi; kerja berlebihan jepang", "Karier dan masyarakat Jepang", "過労死 (karoushi) berarti kematian akibat kerja berlebihan. Istilah ini berkaitan dengan masalah jam kerja panjang dan tekanan kerja. Jepang memiliki aturan serta kebijakan untuk membatasi lembur, tetapi penerapan dan kondisi tiap tempat kerja berbeda."],
  ["shukatsu; mencari kerja lulusan jepang", "Karier di Jepang", "就活 (shukatsu) adalah proses pencarian kerja, khususnya bagi mahasiswa menjelang lulus. Proses tradisional dapat mencakup seminar perusahaan, tes, wawancara, dan dokumen lamaran. Jadwal serta praktiknya berubah antarperusahaan."],
  ["rirekisho; cv jepang", "Karier di Jepang", "履歴書 (rirekisho) adalah dokumen riwayat hidup dengan format yang umum di Jepang. 職務経歴書 (shokumu-keirekisho) merinci pengalaman kerja. Ikuti format dan instruksi yang diminta perusahaan."],
  ["sekolah jepang; pendidikan jepang", "Pendidikan Jepang", "Sistem pendidikan Jepang umumnya mencakup enam tahun sekolah dasar, tiga tahun sekolah menengah pertama, tiga tahun sekolah menengah atas, lalu pendidikan tinggi yang bervariasi. Rincian jalur dan sekolah dapat berbeda."],
  ["universitas jepang; kuliah di jepang", "Pendidikan Jepang", "Universitas Jepang menawarkan program dalam bahasa Jepang maupun sebagian program berbahasa Inggris. Calon mahasiswa perlu memeriksa syarat akademik, kemampuan bahasa, biaya, beasiswa, dan jadwal penerimaan di masing-masing kampus."],
  ["beasiswa mext; beasiswa monbukagakusho", "Pendidikan Jepang", "Beasiswa MEXT adalah program beasiswa pemerintah Jepang untuk pelajar internasional dalam beberapa kategori. Persyaratan, jadwal, dan jalur pendaftaran dapat berubah. Periksa pengumuman Kedutaan Besar Jepang atau universitas tujuan."],
  ["seragam sekolah jepang; seifuku", "Pendidikan dan budaya Jepang", "制服 (seifuku) berarti seragam. Banyak sekolah Jepang memiliki seragam, tetapi aturan berbeda menurut sekolah. Ada sekolah yang menggunakan blazer, sailor-style, atau pakaian sekolah lain."],
  ["klub sekolah jepang; bukatsu", "Pendidikan Jepang", "部活動 (bukatsu) adalah kegiatan klub sekolah, seperti olahraga, musik, seni, atau budaya. Kegiatan ini dapat membantu siswa mengembangkan keterampilan dan kebersamaan, tetapi intensitas serta aturan berbeda antar sekolah."],
  ["kereta jepang; densha", "Transportasi Jepang", "電車 (densha) berarti kereta listrik. Jepang memiliki jaringan kereta perkotaan, antarkota, dan shinkansen. Periksa jadwal, tarif, jalur, dan aturan operator karena layanan berbeda menurut wilayah."],
  ["shinkansen; kereta cepat jepang", "Transportasi Jepang", "新幹線 (shinkansen) adalah jaringan kereta cepat antarkota. Tiap layanan memiliki rute dan pola berhenti berbeda. Tiket dan reservasi bergantung pada rute, tanggal, serta jenis kereta."],
  ["suica pasmo; kartu transportasi jepang", "Transportasi Jepang", "Suica dan PASMO adalah contoh kartu IC untuk pembayaran transportasi dan sejumlah toko. Ketersediaan, fungsi, serta cara membeli atau mengisi ulang dapat berubah menurut wilayah dan kebijakan operator."],
  ["aturan antre jepang; budaya antre", "Budaya Jepang", "Di banyak tempat umum Jepang, orang biasanya mengikuti tanda antre dan menunggu giliran. Aturan bisa berbeda menurut stasiun, toko, atau acara. Perhatikan petunjuk lokal dan jangan memotong antrean."],
  ["sampah di jepang; memilah sampah", "Kehidupan di Jepang", "Aturan sampah di Jepang ditetapkan oleh pemerintah kota atau wilayah. Kategori, hari pengambilan, dan cara membuang barang besar berbeda-beda. Ikuti panduan resmi tempat tinggal, termasuk jadwal dan aturan daur ulang."],
  ["rumah jepang; apartemen jepang", "Kehidupan di Jepang", "Hunian Jepang bervariasi dari apartemen kecil di kota hingga rumah keluarga di pinggiran. Saat menyewa, periksa uang deposit, biaya kunci, biaya agen, biaya pemeliharaan, aturan kontrak, dan akses transportasi."],
  ["tatami; kamar tatami", "Budaya Jepang", "畳 (tatami) adalah alas lantai tradisional yang dibuat dari bahan serat tanaman. Ruang tatami biasanya digunakan dengan melepas alas kaki. Ukuran dan penggunaan ruang berbeda menurut rumah dan daerah."],
  ["genkan; pintu masuk rumah jepang", "Budaya Jepang", "玄関 (genkan) adalah area masuk rumah atau bangunan tempat orang melepas sepatu. Ikuti kebiasaan melepas sepatu dan gunakan sandal dalam ruangan jika disediakan."],
  ["onsen; pemandian air panas jepang", "Budaya Jepang", "温泉 (onsen) adalah pemandian air panas alami. Aturan umum di banyak tempat mencakup mandi dan membilas tubuh sebelum masuk kolam serta tidak memasukkan handuk ke air. Kebijakan tato dan pakaian renang berbeda antar fasilitas."],
  ["ryokan; penginapan tradisional jepang", "Budaya dan wisata Jepang", "旅館 (ryokan) adalah penginapan bergaya Jepang. Beberapa menawarkan kamar tatami, futon, makanan, dan pemandian. Fasilitas serta tata cara menginap berbeda, jadi periksa aturan saat reservasi."],
  ["kimono; pakaian tradisional jepang", "Budaya Jepang", "着物 (kimono) adalah pakaian tradisional Jepang. Cara memakai dan jenis kimono berbeda menurut acara, musim, usia, dan status formal. Yukata adalah pakaian lebih ringan yang sering dipakai pada musim panas atau di penginapan."],
  ["anime; budaya anime jepang", "Budaya populer Jepang", "Anime adalah animasi yang diproduksi di Jepang atau menggunakan gaya dan tradisi animasi Jepang. Genre dan target penontonnya beragam; tidak semua anime ditujukan untuk anak-anak."],
  ["manga; komik jepang", "Budaya populer Jepang", "漫画 (manga) adalah komik Jepang. Manga hadir dalam berbagai genre, format, dan kelompok pembaca. Arah baca edisi Jepang umumnya dari kanan ke kiri."],
  ["jpop; musik jepang", "Budaya populer Jepang", "J-pop adalah istilah luas untuk musik populer Jepang. Musik Jepang juga mencakup rock, hip-hop, jazz, idol, folk, dan banyak genre lain."],
  ["idol jepang; grup idol", "Budaya populer Jepang", "Idol Jepang adalah penyanyi atau entertainer yang sering tampil dalam grup atau sebagai individu. Sistem promosi, kegiatan penggemar, dan gaya pertunjukan berbeda antaragensi dan artis."],
  ["manga anime perbedaan", "Budaya populer Jepang", "Manga adalah komik, sedangkan anime adalah animasi. Banyak anime diadaptasi dari manga, novel, gim, atau karya asli. Cerita dan detail adaptasi dapat berbeda dari sumbernya."],
  ["sejarah jepang; sejarah singkat jepang", "Sejarah Jepang", "Sejarah Jepang mencakup periode Jomon, Yayoi, Nara, Heian, Kamakura, Muromachi, Edo, Meiji, hingga era modern. Setiap periode memiliki perubahan politik, sosial, ekonomi, dan budaya yang kompleks."],
  ["zaman edo; periode edo", "Sejarah Jepang", "Periode Edo berlangsung dari awal abad ke-17 hingga pertengahan abad ke-19 di bawah pemerintahan Tokugawa. Periode ini dikenal dengan pemerintahan shogun, pertumbuhan kota, perdagangan domestik, dan perkembangan seni."],
  ["restorasi meiji; zaman meiji", "Sejarah Jepang", "Restorasi Meiji dimulai pada 1868 dan membawa perubahan besar dalam pemerintahan, industri, pendidikan, militer, serta hubungan internasional Jepang. Modernisasi berlangsung cepat tetapi juga disertai konflik dan dampak sosial."],
  ["hiroshima nagasaki; sejarah perang dunia", "Sejarah Jepang", "Pada akhir Perang Dunia II, Hiroshima dan Nagasaki mengalami serangan bom atom. Peristiwa ini menyebabkan penderitaan besar bagi warga sipil dan menjadi bagian penting dari sejarah, ingatan, serta gerakan perdamaian."],
  ["pacaran dengan orang jepang; berpacaran dengan cewek jepang; berpacaran dengan cowok jepang; pasangan orang jepang", "Hubungan dan kehidupan sosial", "Berpacaran dengan orang Jepang tidak memiliki satu pola yang berlaku untuk semua orang. Kepribadian, pengalaman, nilai keluarga, dan kebiasaan tiap individu berbeda. Bangun hubungan lewat komunikasi jujur, rasa hormat, dan ketertarikan yang tulus, bukan asumsi tentang kebangsaan."],
  ["cara mendekati orang jepang; kenalan dengan cewek jepang; kenalan dengan cowok jepang", "Hubungan dan kehidupan sosial", "Mulailah dengan percakapan yang sopan dan wajar, misalnya tentang hobi, musik, makanan, sekolah, atau kegiatan. Dengarkan jawabannya, jangan memaksa meminta kontak pribadi, dan hormati jika orang tersebut tidak tertarik."],
  ["cara mengajak kencan orang jepang; ajak date jepang", "Hubungan dan kehidupan sosial", "Jika sudah saling mengenal dan nyaman, ajak dengan jelas tetapi santai, misalnya: 今度、一緒にカフェに行きませんか (kondo, issho ni kafe ni ikimasen ka) = maukah kita pergi ke kafe lain kali? Terima jawaban dengan dewasa, termasuk jika ditolak."],
  ["ungkapan suka bahasa jepang; daisuki; suki desu", "Bahasa Jepang dan hubungan", "好きです (suki desu) berarti saya suka kamu/menyukai sesuatu, bergantung konteks. 大好きです (daisuki desu) menyatakan suka yang lebih kuat. Ungkapan ini sebaiknya disampaikan dengan tulus dan sesuai kedekatan hubungan."],
  ["kokuhaku; menyatakan cinta jepang", "Hubungan dan budaya Jepang", "告白 (kokuhaku) berarti menyatakan perasaan romantis secara jelas. Sebagian orang menggunakan istilah ini untuk membicarakan awal hubungan, tetapi tidak semua orang Jepang mengikuti pola yang sama. Komunikasi langsung dan saling menghormati tetap penting."],
  ["bahasa jepang mengajak jalan; date invitation", "Bahasa Jepang dan hubungan", "Contoh ajakan sopan: よかったら、今度一緒に映画を見ませんか (yokattara, kondo issho ni eiga o mimasen ka) = kalau kamu mau, maukah menonton film bersama lain kali? Beri ruang untuk menjawab tanpa tekanan."],
  ["hubungan jarak jauh jepang; ldr jepang", "Hubungan dan kehidupan sosial", "Hubungan jarak jauh membutuhkan komunikasi yang disepakati bersama, kepercayaan, jadwal yang realistis, dan rencana bertemu yang aman. Jangan menuntut balasan setiap saat; bicarakan kebutuhan dan batasan masing-masing."],
  ["budaya komunikasi pasangan jepang; pasangan jepang", "Hubungan dan kehidupan sosial", "Cara berkomunikasi pasangan di Jepang sangat beragam. Ada yang sering berkirim pesan, ada yang lebih suka komunikasi seperlunya. Jangan menganggap sikap seseorang mewakili semua orang Jepang; tanyakan preferensi pasangan secara terbuka."],
  ["hadiah untuk orang jepang; memberi hadiah jepang", "Hubungan dan budaya Jepang", "Hadiah kecil dapat menjadi bentuk perhatian, tetapi tidak harus mahal. Pilih sesuatu yang sesuai minat penerima dan situasi. Dalam konteks formal, kemasan dan cara menyerahkan hadiah bisa diperhatikan; hindari memberi sesuatu yang membuat penerima merasa berutang."],
  ["bertemu orang tua pasangan jepang; keluarga pasangan jepang", "Hubungan dan budaya Jepang", "Jika bertemu keluarga pasangan, bersikap sopan, tepat waktu, dan ikuti arahan pasangan tentang sapaan atau kebiasaan keluarga. Setiap keluarga memiliki aturan sendiri, jadi tanyakan terlebih dahulu apa yang sebaiknya dilakukan."],
  ["batasan hubungan; consent; persetujuan dalam hubungan", "Hubungan sehat", "Hubungan yang sehat dibangun dengan persetujuan, rasa aman, dan penghormatan terhadap batasan. Setiap orang berhak mengatakan tidak, mengubah pikiran, menjaga privasi, dan mengambil waktu. Jangan menekan pasangan untuk melakukan sesuatu yang tidak diinginkan."],
  ["red flag hubungan; tanda hubungan tidak sehat", "Hubungan sehat", "Tanda hubungan tidak sehat dapat berupa kontrol berlebihan, ancaman, penghinaan, pemaksaan, isolasi dari teman atau keluarga, serta pelanggaran privasi. Bicarakan dengan orang dewasa tepercaya jika merasa tidak aman atau tertekan."],
  ["cemburu dalam hubungan; komunikasi pasangan", "Hubungan sehat", "Rasa cemburu sebaiknya dibicarakan tanpa mengontrol atau mengintimidasi pasangan. Jelaskan perasaan dengan tenang, dengarkan sudut pandang masing-masing, dan sepakati batasan yang adil bagi kedua pihak."],
  ["perbedaan budaya indonesia jepang; budaya indonesia dan jepang", "Budaya lintas negara", "Indonesia dan Jepang memiliki keragaman budaya internal. Perbedaan dapat terlihat pada bahasa, kebiasaan sosial, makanan, agama, dan aturan sehari-hari. Hindari menganggap satu kebiasaan berlaku untuk semua orang; tanyakan dengan sopan jika tidak yakin."],
  ["sopan santun jepang; etika di jepang", "Budaya Jepang", "Etika umum di Jepang antara lain menjaga ketertiban di ruang publik, berbicara dengan volume wajar di transportasi, mengikuti antrean, dan memperhatikan aturan tempat. Kebiasaan dapat berbeda menurut situasi dan wilayah."],
  ["memberi tip jepang; tipping japan", "Budaya dan wisata Jepang", "Memberi tip bukan kebiasaan umum di banyak layanan di Jepang dan terkadang dapat membingungkan staf. Periksa kebijakan tempat; pelayanan biasanya sudah termasuk dalam harga atau biaya layanan jika disebutkan."],
  ["merokok di jepang; aturan rokok jepang", "Kehidupan di Jepang", "Aturan merokok berbeda menurut kota dan fasilitas. Banyak area memiliki tempat merokok khusus dan larangan merokok di jalan atau ruang publik tertentu. Ikuti tanda dan peraturan setempat."],
  ["jam malam transportasi jepang; kereta terakhir", "Transportasi Jepang", "Sebagian jaringan kereta di Jepang berhenti beroperasi pada malam hari dan jadwal kereta terakhir berbeda menurut jalur serta hari. Periksa aplikasi atau situs operator sebelum bepergian malam."],
  ["musim panas jepang; cuaca panas jepang", "Iklim Jepang", "Musim panas Jepang dapat sangat panas dan lembap, terutama di kota besar. Perhatikan peringatan panas, minum cukup air, beristirahat di tempat sejuk, dan ikuti anjuran kesehatan setempat."],
  ["musim dingin jepang; salju jepang", "Iklim Jepang", "Musim dingin sangat berbeda menurut wilayah. Hokkaido dan sebagian Jepang utara mengalami salju lebat, sedangkan beberapa daerah selatan lebih hangat. Periksa prakiraan cuaca dan kondisi transportasi sebelum bepergian."],
  ["aturan turis jepang; wisatawan di jepang", "Wisata Jepang", "Wisatawan sebaiknya mematuhi aturan tempat, menjaga kebersihan, tidak memasuki area pribadi tanpa izin, dan menghormati larangan foto. Ketentuan transportasi, kuil, restoran, dan penginapan dapat berbeda."],
  ["visa jepang; visa turis jepang", "Perjalanan dan imigrasi", "Persyaratan visa Jepang bergantung pada kewarganegaraan, tujuan, lama tinggal, dan jenis kegiatan. Periksa situs resmi Kedutaan Besar Jepang atau otoritas imigrasi sebelum membeli tiket atau mengajukan perjalanan."],
  ["tinggal di jepang; pindah ke jepang", "Perjalanan dan imigrasi", "Sebelum tinggal di Jepang, pahami status izin tinggal, registrasi alamat, asuransi, pajak, tempat tinggal, dan aturan kerja. Hak dan kewajiban berbeda menurut jenis status tinggal."],
  ["bahasa jepang untuk minta tolong; tasukete kudasai", "Bahasa Jepang", "助けてください (tasukete kudasai) berarti tolong bantu saya. すみません、手伝っていただけますか (sumimasen, tetsudatte itadakemasu ka) berarti maaf, bisakah Anda membantu saya?"],
  ["bahasa jepang untuk tidak mengerti; wakarimasen", "Bahasa Jepang", "わかりません (wakarimasen) berarti saya tidak mengerti. もう一度お願いします (mou ichido onegaishimasu) berarti tolong ulangi sekali lagi. Ungkapan ini berguna saat belajar atau bepergian."],
  ["bahasa jepang pelan pelan; yukkuri", "Bahasa Jepang", "ゆっくり話してください (yukkuri hanashite kudasai) berarti tolong bicara pelan-pelan. もう少しゆっくりお願いします (mou sukoshi yukkuri onegaishimasu) berarti tolong sedikit lebih pelan."],
  ["bahasa jepang senang bertemu; yoroshiku", "Bahasa Jepang", "はじめまして (hajimemashite) digunakan saat pertama kali berkenalan. どうぞよろしくお願いします (douzo yoroshiku onegaishimasu) adalah ungkapan sopan untuk mengawali hubungan atau kerja sama."],
  ["bahasa jepang nama saya; jikoshoukai", "Bahasa Jepang", "Contoh perkenalan: はじめまして。アニと申します。インドネシアから来ました。よろしくお願いします。 Artinya: Salam kenal. Nama saya Ani. Saya berasal dari Indonesia. Senang berkenalan dengan Anda. Ganti nama sesuai kebutuhan."],
  ["ekspor jepang; perdagangan jepang", "Ekonomi Jepang", "Ekspor Jepang mencakup kendaraan, mesin, komponen elektronik, bahan kimia, dan produk industri lainnya. Komposisi perdagangan berubah mengikuti permintaan dunia, nilai tukar, dan rantai pasok."],
  ["pariwisata jepang; turis jepang", "Ekonomi dan wisata Jepang", "Pariwisata merupakan sektor penting bagi banyak daerah di Jepang. Wisatawan datang untuk alam, kota, budaya, kuliner, belanja, dan acara. Dampak wisata dapat mencakup peluang ekonomi sekaligus tantangan kepadatan di lokasi populer."],
  ["pertanian jepang; pertanian padi", "Ekonomi Jepang", "Pertanian Jepang mencakup padi, sayuran, buah, peternakan, dan perikanan. Lahan pertanian terbatas di banyak wilayah dan petani menghadapi tantangan penuaan tenaga kerja serta perubahan iklim."],
  ["perikanan jepang; makanan laut", "Ekonomi dan kuliner Jepang", "Perikanan dan budidaya laut memiliki peran dalam pangan serta ekonomi Jepang. Pengelolaan sumber daya, keberlanjutan, kondisi laut, dan permintaan pasar memengaruhi industri ini."],
  ["perusahaan jepang; perusahaan besar jepang", "Ekonomi Jepang", "Jepang memiliki perusahaan besar dan jaringan usaha kecil-menengah. Sektor yang menonjol meliputi otomotif, elektronik, perdagangan, transportasi, keuangan, farmasi, dan hiburan. Kondisi perusahaan berbeda-beda."],
  ["resesi jepang; ekonomi stagnan jepang", "Ekonomi Jepang", "Ekonomi Jepang pernah mengalami periode pertumbuhan lambat dan deflasi setelah gelembung aset pecah pada awal 1990-an. Perkembangan ekonomi sejak itu dipengaruhi kebijakan moneter, demografi, produktivitas, dan kondisi global."],
  ["populasi tokyo; penduduk tokyo", "Penduduk dan masyarakat Jepang", "Tokyo memiliki populasi besar dan menjadi pusat migrasi domestik serta aktivitas ekonomi. Jumlah penduduk berbeda tergantung apakah yang dimaksud prefektur Tokyo atau kawasan metropolitan yang lebih luas."],
  ["keluarga jepang; kehidupan keluarga jepang", "Penduduk dan masyarakat Jepang", "Struktur keluarga Jepang beragam dan berubah dari waktu ke waktu. Ada keluarga dengan anak, pasangan tanpa anak, keluarga multigenerasi, orang yang tinggal sendiri, dan bentuk rumah tangga lainnya."],
  ["pernikahan jepang; menikah di jepang", "Masyarakat Jepang", "Pernikahan di Jepang memiliki prosedur hukum dan beragam bentuk perayaan. Kebiasaan keluarga dan upacara berbeda menurut pasangan, agama, wilayah, dan preferensi pribadi. Informasi hukum perlu diperiksa dari pemerintah setempat."],
  ["nama jepang; nama keluarga jepang", "Budaya Jepang", "Nama Jepang umumnya ditulis dengan nama keluarga diikuti nama pemberian dalam urutan Jepang. Kanji yang sama dapat memiliki beberapa cara baca. Dalam konteks internasional, urutan nama dapat disesuaikan."],
  ["tahun baru jepang; oshogatsu", "Budaya Jepang", "お正月 (oshougatsu) adalah perayaan Tahun Baru di Jepang. Tradisi dapat mencakup kunjungan ke kuil atau shrine, makanan osechi, kartu ucapan, dan waktu bersama keluarga."],
  ["obon; festival arwah jepang", "Budaya Jepang", "お盆 (Obon) adalah periode tradisi untuk mengenang leluhur. Kegiatan dan tanggalnya berbeda menurut wilayah, tetapi dapat mencakup kunjungan keluarga, ritual di kuil, dan tarian Bon Odori."],
  ["setsubun; tradisi setsubun", "Budaya Jepang", "節分 (Setsubun) adalah perayaan musiman yang sering dikaitkan dengan pergantian musim. Salah satu tradisinya adalah mamemaki, melempar kacang sambil mengucapkan ungkapan untuk mengusir kesialan."],
  ["tanabata; festival bintang jepang", "Budaya Jepang", "七夕 (Tanabata) adalah festival yang terinspirasi legenda Orihime dan Hikoboshi. Orang menulis harapan pada kertas kecil bernama tanzaku dan menggantungnya pada ranting bambu."],
  ["shichi go san; festival anak jepang", "Budaya Jepang", "七五三 (Shichi-Go-San) adalah tradisi merayakan pertumbuhan anak usia tiga, lima, dan tujuh tahun. Keluarga dapat mengunjungi shrine dan mengenakan pakaian khusus, dengan praktik yang bervariasi."],
  ["seijin no hi; hari kedewasaan jepang", "Budaya Jepang", "成人の日 (Seijin no Hi) adalah hari libur nasional untuk merayakan dan mengakui kedewasaan generasi muda. Usia dewasa hukum Jepang berubah menjadi 18 tahun pada 2022, sementara upacara lokal dapat memiliki ketentuan usia masing-masing."],
  // Pengetahuan tambahan V8: tata bahasa, kosakata, kehidupan, budaya, kerja, pendidikan, dan hubungan.
  ["kata kerja jepang doushi; doushi", "Tata Bahasa", "動詞 (doushi) adalah kata kerja. Kata kerja Jepang dikelompokkan menjadi godan, ichidan, dan tidak beraturan. Kelompok ini menentukan perubahan ke bentuk -ます, -て, dan bentuk lainnya."],
  ["kata sifat i; i keiyoushi", "Tata Bahasa", "い形容詞 adalah kata sifat yang umumnya berakhiran い, misalnya 高い (takai, mahal/tinggi). Bentuknya berubah untuk negatif dan lampau: 高くない dan 高かった."],
  ["kata sifat na; na keiyoushi", "Tata Bahasa", "な形容詞 memakai な sebelum kata benda, misalnya 静かな町 (shizuka na machi, kota yang tenang). Sebelum です, bentuk な tidak dipakai."],
  ["te form; bentuk te", "Tata Bahasa", "Bentuk て (te-form) digunakan untuk menghubungkan tindakan, meminta sesuatu, menyatakan keadaan, dan membentuk pola lain. Perubahannya bergantung pada kelompok kata kerja."],
  ["nai form; bentuk nai", "Tata Bahasa", "ない形 (nai-form) adalah bentuk negatif biasa kata kerja. Contoh: 食べる menjadi 食べない (tabenai, tidak makan). Bentuk ini juga menjadi dasar pola ～ないでください."],
  ["ta form; bentuk ta", "Tata Bahasa", "た形 (ta-form) adalah bentuk lampau biasa dan digunakan dalam pola seperti ～たことがある (pernah melakukan). Perubahannya mengikuti kelompok kata kerja."],
  ["bentuk potensial kanoukei; bisa melakukan bahasa jepang", "Tata Bahasa", "可能形 (kanoukei) menyatakan kemampuan atau kemungkinan. Contoh: 食べる menjadi 食べられる (taberareru, bisa makan)."],
  ["bentuk pasif ukemi; kalimat pasif jepang", "Tata Bahasa", "受身形 (ukemi) adalah bentuk pasif. Contoh: 先生にほめられました berarti saya dipuji guru. Nuansanya bergantung konteks."],
  ["bentuk kausatif shieki; menyuruh bahasa jepang", "Tata Bahasa", "使役形 (shiekikei) menyatakan membuat atau membiarkan seseorang melakukan sesuatu. Makna tepatnya bergantung konteks dan hubungan antarorang."],
  ["pola tsumori desu; niat bahasa jepang", "Tata Bahasa", "～つもりです menyatakan niat atau rencana pribadi. Contoh: 来年日本へ行くつもりです = saya berniat pergi ke Jepang tahun depan."],
  ["pola yotei desu; rencana bahasa jepang", "Tata Bahasa", "～予定です menyatakan jadwal atau rencana yang telah ditetapkan. Contoh: 明日会議をする予定です = besok dijadwalkan ada rapat."],
  ["pola hou ga ii; memberi saran jepang", "Tata Bahasa", "～たほうがいいです berarti sebaiknya melakukan sesuatu. Bentuk negatif ～ないほうがいいです berarti sebaiknya tidak melakukannya."],
  ["pola nakereba narimasen; kewajiban jepang", "Tata Bahasa", "～なければなりません menyatakan kewajiban. Bentuk percakapan yang lebih ringkas antara lain ～なきゃ, tetapi bentuk ringkas bersifat santai."],
  ["pola temo ii; meminta izin jepang", "Tata Bahasa", "～てもいいですか digunakan untuk meminta izin. Contoh: ここに座ってもいいですか = bolehkah saya duduk di sini?"],
  ["pola te wa ikemasen; larangan jepang", "Tata Bahasa", "～てはいけません menyatakan larangan. Contoh: ここで写真を撮ってはいけません = tidak boleh mengambil foto di sini."],
  ["pola nagara; sambil bahasa jepang", "Tata Bahasa", "～ながら berarti melakukan dua kegiatan bersamaan. Contoh: 音楽を聞きながら勉強します = belajar sambil mendengarkan musik."],
  ["pola tari tari; menyebut kegiatan", "Tata Bahasa", "～たり～たりします menyebut beberapa contoh kegiatan, bukan daftar lengkap. Contoh: 本を読んだり映画を見たりします."],
  ["pola kamoshiremasen; mungkin bahasa jepang", "Tata Bahasa", "～かもしれません berarti mungkin. Pola ini menyampaikan kemungkinan tanpa memastikan. Contoh: 明日は雨かもしれません = besok mungkin hujan."],
  ["pola node; karena bahasa jepang", "Tata Bahasa", "ので (node) menyatakan alasan dengan nuansa penjelasan yang sering lebih halus daripada から. Bentuk sebelumnya menyesuaikan jenis kata."],
  ["pola noni; padahal bahasa jepang", "Tata Bahasa", "のに (noni) menyatakan pertentangan atau hasil yang tidak sesuai harapan. Contoh: 勉強したのに忘れました = padahal sudah belajar, tetapi lupa."],
  ["kata hitung orang nin hitori futari", "Kosakata", "Orang dihitung dengan 人 (nin), tetapi satu orang disebut 一人 (hitori) dan dua orang 二人 (futari). Setelah itu: 三人 (sannin), 四人 (yonin), dan seterusnya."],
  ["kata hitung benda tsu; hitotsu futatsu", "Kosakata", "つ adalah penghitung umum untuk banyak benda: hitotsu, futatsu, mittsu, yottsu, itsutsu, muttsu, nanatsu, yattsu, kokonotsu, too."],
  ["kata hitung usia sai; umur bahasa jepang", "Kosakata", "Usia biasanya dihitung dengan 歳 (sai). Contoh: 18歳 (juuhassai). Usia 20 tahun memiliki bacaan khusus: 二十歳 (hatachi)."],
  ["hari dalam bahasa jepang youbi", "Kosakata", "月曜日 getsuyoubi (Senin), 火曜日 kayoubi (Selasa), 水曜日 suiyoubi (Rabu), 木曜日 mokuyoubi (Kamis), 金曜日 kinyoubi (Jumat), 土曜日 doyoubi (Sabtu), 日曜日 nichiyoubi (Minggu)."],
  ["bulan dalam bahasa jepang gatsu", "Kosakata", "Nama bulan umumnya memakai angka ditambah 月 (gatsu): 一月 ichigatsu (Januari), 二月 nigatsu (Februari), hingga 十二月 juunigatsu (Desember)."],
  ["tanggal dalam bahasa jepang hi ka", "Kosakata", "Tanggal memiliki bacaan khusus: 1日 tsuitachi, 2日 futsuka, 3日 mikka, 4日 yokka, 5日 itsuka, dan 20日 hatsuka. Tanggal lain sering memakai angka+nichi."],
  ["musim dalam bahasa jepang kisetsu", "Kosakata", "四季 (shiki) berarti empat musim: 春 haru (semi), 夏 natsu (panas), 秋 aki (gugur), dan 冬 fuyu (dingin)."],
  ["warna bahasa jepang iro", "Kosakata", "赤 aka merah, 青 ao biru, 白 shiro putih, 黒 kuro hitam, 黄色 kiiro kuning, 緑 midori hijau, dan 紫 murasaki ungu."],
  ["kata ganti watashi boku ore", "Bahasa dan Budaya", "私 (watashi), 僕 (boku), dan 俺 (ore) dapat berarti saya, tetapi nuansanya berbeda. Watashi relatif netral/sopan, boku sering santai-sopan, sedangkan ore sangat kasual."],
  ["kata tanya jepang dare nani doko", "Kosakata", "何 nani (apa), 誰 dare (siapa), どこ doko (di mana), いつ itsu (kapan), なぜ naze (mengapa), どう dou (bagaimana), いくら ikura (berapa harga)."],
  ["ungkapan restoran jepang; pesan makanan", "Percakapan", "メニューをお願いします (menuu o onegaishimasu) minta menu; これをください (kore o kudasai) saya pesan ini; お会計お願いします (okaikei onegaishimasu) minta tagihan."],
  ["ungkapan toko jepang; berapa harga", "Percakapan", "これはいくらですか (kore wa ikura desu ka) berarti berapa harga ini? 袋はいりません (fukuro wa irimasen) berarti tidak perlu kantong."],
  ["ungkapan stasiun jepang; jalur kereta", "Percakapan", "何番線ですか (nanbansen desu ka) berarti jalur nomor berapa? この電車は東京に行きますか berarti apakah kereta ini menuju Tokyo?"],
  ["ungkapan darurat jepang; tasukete", "Percakapan", "助けてください (tasukete kudasai) berarti tolong bantu. 救急車を呼んでください berarti tolong panggil ambulans. 警察を呼んでください berarti tolong panggil polisi."],
  ["email bisnis jepang; surat formal", "Bahasa Bisnis", "Email bisnis Jepang biasanya memakai salam pembuka, menyebut penerima dengan 様 (sama), menjelaskan tujuan secara ringkas, dan menutup dengan よろしくお願いいたします."],
  ["meishi kartu nama jepang", "Budaya Kerja", "名刺 (meishi) adalah kartu nama. Dalam pertemuan bisnis, kartu nama biasanya diberikan dan diterima dengan sopan menggunakan kedua tangan. Baca nama dan jabatan sebelum menyimpannya."],
  ["hou-ren-sou horenso kerja jepang", "Budaya Kerja", "報連相 (hourensou) adalah singkatan houkoku (melapor), renraku (memberi informasi), dan soudan (berkonsultasi). Konsep ini menekankan komunikasi dalam tim."],
  ["nemawashi budaya kerja jepang", "Budaya Kerja", "根回し (nemawashi) adalah konsultasi informal sebelum keputusan resmi dibuat. Praktiknya berbeda antarorganisasi dan tidak berarti semua keputusan Jepang selalu lambat."],
  ["kaizen perbaikan berkelanjutan", "Bisnis Jepang", "改善 (kaizen) berarti perbaikan. Dalam manajemen, kaizen merujuk pada upaya perbaikan berkelanjutan melalui perubahan kecil, evaluasi proses, dan keterlibatan pekerja."],
  ["metode 5s jepang seiri seiton", "Bisnis Jepang", "Metode 5S: seiri (ringkas), seiton (rapi), seiso (resik), seiketsu (rawat), dan shitsuke (rajin/disiplin). Metode ini membantu menjaga tempat kerja teratur."],
  ["monozukuri jepang", "Bisnis Jepang", "ものづくり (monozukuri) merujuk pada semangat dan keahlian membuat produk. Istilah ini sering dikaitkan dengan kualitas, keterampilan produksi, inovasi, dan perbaikan proses."],
  ["bank of japan bank sentral", "Ekonomi Jepang", "Bank of Japan (日本銀行) adalah bank sentral Jepang. Tugasnya mencakup kebijakan moneter dan stabilitas sistem keuangan. Keputusan suku bunga dapat memengaruhi yen dan ekonomi."],
  ["inflasi jepang; harga naik", "Ekonomi Jepang", "Inflasi adalah kenaikan umum harga barang dan jasa. Di Jepang, inflasi dipengaruhi harga energi dan pangan impor, nilai tukar, upah, permintaan domestik, serta kebijakan moneter."],
  ["pdb jepang gdp", "Ekonomi Jepang", "Produk Domestik Bruto (PDB/GDP) mengukur nilai barang dan jasa akhir yang diproduksi dalam ekonomi. Peringkat ekonomi dapat berubah karena pertumbuhan, inflasi, dan nilai tukar."],
  ["upah minimum jepang; minimum wage", "Pekerjaan Jepang", "Upah minimum ditetapkan berdasarkan prefektur dan direvisi berkala. Nilai terbaru perlu diperiksa dari pengumuman resmi pemerintah Jepang karena dapat berubah setiap tahun."],
  ["gaji bruto netto jepang", "Pekerjaan Jepang", "Gaji bruto adalah jumlah sebelum potongan, sedangkan gaji netto adalah uang yang diterima setelah pajak, asuransi, dan potongan lain. Minta rincian slip gaji saat membandingkan tawaran kerja."],
  ["kontrak kerja jepang; roudo keiyaku", "Pekerjaan Jepang", "Periksa jabatan, lokasi, gaji, jam kerja, lembur, hari libur, masa kontrak, asuransi, dan ketentuan pengunduran diri sebelum menandatangani kontrak. Minta penjelasan tertulis bila ada bagian yang tidak dipahami."],
  ["lembur jepang zangyou", "Pekerjaan Jepang", "残業 (zangyou) berarti lembur. Aturan jam lembur dan pembayaran diatur hukum serta kesepakatan kerja. Catat jam kerja dan simpan kontrak serta slip gaji."],
  ["cuti berbayar jepang yuukyuu", "Pekerjaan Jepang", "年次有給休暇 (nenji yuukyuu kyuuka) adalah cuti tahunan berbayar. Hak dan jumlah hari bergantung masa kerja serta kehadiran sesuai ketentuan hukum."],
  ["pensiun jepang nenkin", "Kehidupan Jepang", "年金 (nenkin) adalah sistem pensiun. Jepang memiliki skema publik termasuk National Pension dan Employees' Pension Insurance bagi kelompok yang memenuhi syarat."],
  ["kartu zairyu residence card", "Imigrasi Jepang", "在留カード (zairyuu kaado) adalah kartu izin tinggal bagi banyak warga asing yang tinggal menengah atau panjang di Jepang. Pemegangnya harus mengikuti aturan pelaporan alamat dan perubahan status."],
  ["my number jepang", "Kehidupan Jepang", "マイナンバー (My Number) adalah nomor identifikasi untuk administrasi pajak, jaminan sosial, dan layanan pemerintah tertentu. Jaga kerahasiaannya dan gunakan melalui prosedur resmi."],
  ["konbini minimarket jepang", "Kehidupan Jepang", "コンビニ (konbini) adalah minimarket yang menyediakan makanan, minuman, pembayaran tagihan, ATM, dan layanan pengiriman. Layanan berbeda menurut jaringan dan cabang."],
  ["sentou pemandian umum jepang", "Budaya Jepang", "銭湯 (sentou) adalah pemandian umum, biasanya memakai air yang dipanaskan. Berbeda dari onsen yang memakai sumber air panas alami. Bersihkan tubuh sebelum masuk bak."],
  ["shrine temple jinja tera perbedaan", "Budaya Jepang", "神社 (jinja) adalah shrine Shinto, sedangkan 寺 (tera/ji) adalah kuil Buddha. Keduanya memiliki arsitektur, ritual, dan tata cara kunjungan berbeda."],
  ["omamori jimat jepang", "Budaya Jepang", "お守り (omamori) adalah benda keberuntungan atau perlindungan yang dijual di shrine dan kuil. Jenisnya dapat dikaitkan dengan keselamatan, kesehatan, pendidikan, atau perjalanan."],
  ["furoshiki kain bungkus jepang", "Budaya Jepang", "風呂敷 (furoshiki) adalah kain serbaguna untuk membungkus barang atau hadiah. Teknik ikatannya beragam dan kain dapat digunakan berulang kali."],
  ["ikebana seni bunga jepang", "Seni Jepang", "生け花 (ikebana) adalah seni merangkai bunga yang memperhatikan garis, ruang, keseimbangan, dan hubungan antarunsur. Terdapat berbagai aliran dan gaya."],
  ["bonsai seni jepang", "Seni Jepang", "盆栽 (bonsai) adalah seni membentuk pohon mini dalam wadah melalui pemangkasan, pengawatan, dan perawatan jangka panjang."],
  ["teater noh kabuki bunraku", "Seni Jepang", "Noh, Kabuki, dan Bunraku adalah teater tradisional Jepang. Noh memakai gerak dan topeng simbolis, Kabuki memiliki gaya panggung ekspresif, dan Bunraku menggunakan boneka."],
  ["haiku puisi jepang", "Sastra Jepang", "俳句 (haiku) adalah puisi pendek yang secara tradisional memakai pola mora 5-7-5 dan sering memuat kata musim (kigo). Haiku modern memiliki variasi."],
  ["wabi sabi estetika jepang", "Seni dan Filsafat", "侘び寂び (wabi-sabi) adalah gagasan estetika yang sering dikaitkan dengan kesederhanaan, ketidaksempurnaan, kefanaan, dan keindahan yang tidak mencolok."],
  ["ikigai arti tujuan hidup", "Budaya Jepang", "生きがい (ikigai) dapat berarti hal yang memberi makna, alasan, atau semangat untuk hidup. Istilah ini tidak harus berupa pekerjaan atau tujuan besar."],
  ["omotenashi keramahan jepang", "Budaya Jepang", "おもてなし (omotenashi) merujuk pada keramahan dan perhatian terhadap kebutuhan tamu. Praktiknya tidak selalu sama di setiap tempat."],
  ["mottainai arti", "Budaya Jepang", "もったいない (mottainai) mengungkapkan rasa sayang ketika sesuatu yang masih bernilai terbuang. Istilah ini sering dikaitkan dengan hemat sumber daya dan mengurangi sampah."],
  ["ganbatte ganbaru arti", "Bahasa Jepang", "頑張って (ganbatte) adalah ungkapan untuk menyemangati seseorang, seperti 'semangat'. 頑張る (ganbaru) berarti berusaha keras atau bertahan."],
  ["otsukaresama arti", "Bahasa dan Budaya", "お疲れ様です (otsukaresama desu) sering dipakai di lingkungan kerja atau kegiatan bersama untuk mengakui usaha seseorang. Tidak selalu memiliki terjemahan langsung."],
  ["tatemae honne arti", "Masyarakat Jepang", "建前 (tatemae) merujuk pada sikap yang ditampilkan secara sosial, sedangkan 本音 (honne) adalah perasaan atau pendapat pribadi. Jangan gunakan konsep ini untuk menggeneralisasi semua orang Jepang."],
  ["kuuki yomu arti", "Masyarakat Jepang", "空気を読む (kuuki o yomu) berarti membaca suasana atau memahami isyarat sosial. Harapan sosial tetap berbeda menurut kelompok dan individu."],
  ["uchi soto budaya jepang", "Masyarakat Jepang", "内 (uchi) dan 外 (soto) dapat menggambarkan kelompok dalam dan luar. Pembedaan ini memengaruhi pilihan bahasa hormat dan cara menyebut anggota keluarga atau organisasi."],
  ["fukubukuro lucky bag jepang", "Belanja Jepang", "福袋 (fukubukuro) adalah tas berisi produk kejutan yang dijual terutama sekitar Tahun Baru. Isi dan nilainya bervariasi; baca ketentuan toko sebelum membeli."],
  ["depachika food hall jepang", "Kuliner Jepang", "デパ地下 (depachika) adalah area makanan di lantai bawah tanah department store. Tempat ini sering menawarkan bento, wagashi, roti, dan makanan siap saji."],
  ["100 yen shop jepang", "Belanja Jepang", "Toko 100 yen menjual banyak barang kebutuhan dengan harga dasar sekitar 100 yen sebelum pajak atau sesuai label. Harga dan kualitas produk bervariasi."],
  ["golden week jepang", "Budaya Jepang", "Golden Week adalah rangkaian hari libur nasional pada akhir April hingga awal Mei. Perjalanan domestik dapat ramai, sehingga reservasi lebih awal sering membantu."],
  ["tanabata festival bintang", "Budaya Jepang", "七夕 (Tanabata) terinspirasi legenda Orihime dan Hikoboshi. Orang menulis harapan pada kertas kecil bernama tanzaku dan menggantungnya pada bambu."],
  ["shichi go san tradisi anak", "Budaya Jepang", "七五三 (Shichi-Go-San) merayakan pertumbuhan anak usia tiga, lima, dan tujuh tahun. Keluarga dapat mengunjungi shrine dan mengenakan pakaian khusus."],
  ["undoukai olahraga sekolah", "Pendidikan Jepang", "運動会 (undoukai) adalah acara olahraga sekolah yang dapat mencakup lomba lari, estafet, dan permainan tim. Bentuk pelaksanaan berbeda menurut sekolah."],
  ["bunkasai festival sekolah", "Pendidikan Jepang", "文化祭 (bunkasai) adalah festival budaya sekolah atau universitas. Kegiatannya dapat mencakup stan makanan, pertunjukan, pameran, dan kelas tematik."],
  ["juku bimbingan belajar jepang", "Pendidikan Jepang", "塾 (juku) adalah lembaga bimbingan belajar di luar sekolah. Siswa dapat mengikutinya untuk memperkuat pelajaran atau mempersiapkan ujian; tidak semua siswa ikut juku."],
  ["eju ujian masuk universitas", "Pendidikan Jepang", "EJU digunakan sejumlah universitas untuk menilai kesiapan akademik pelamar internasional. Mata ujian dan syarat penerimaan berbeda antaruniversitas."],
  ["jft basic ujian bahasa jepang", "Ujian Jepang", "JFT-Basic mengukur kemampuan komunikasi bahasa Jepang yang diperlukan dalam kehidupan sehari-hari, terutama bagi orang yang akan tinggal dan bekerja di Jepang. Periksa situs resmi untuk format dan jadwal."],
  ["ssw tokutei ginou arti", "Kerja dan Imigrasi", "特定技能 (Tokutei Ginou/Specified Skilled Worker) adalah status izin tinggal untuk pekerjaan di sektor tertentu. Persyaratan dapat mencakup tes bahasa dan keterampilan serta kontrak kerja."],
  ["ginou jisshu pemagangan jepang", "Kerja dan Imigrasi", "技能実習 (Ginou Jisshu) adalah program pemagangan teknis dengan aturan tertentu. Sistem dan kebijakannya mengalami perubahan, sehingga calon peserta harus memeriksa informasi resmi."],
  ["perbedaan ssw ginou jisshu", "Kerja dan Imigrasi", "SSW dan Ginou Jisshu memiliki tujuan, persyaratan, hak, dan jalur izin tinggal berbeda. Periksa sektor, dukungan, biaya, perpindahan kerja, dan ketentuan hukum terbaru."],
  ["agen kerja jepang penipuan", "Kerja Aman", "Waspadai tawaran gaji tidak masuk akal, biaya tanpa rincian, penahanan paspor, atau tidak adanya kontrak tertulis. Verifikasi lembaga melalui kanal pemerintah resmi."],
  ["hak pekerja asing jepang", "Kerja Aman", "Pekerja asing memiliki hak ketenagakerjaan sesuai hukum yang berlaku, termasuk ketentuan upah, jam kerja, keselamatan, dan pembayaran. Cari bantuan dari lembaga konsultasi resmi bila ada masalah."],
  ["interview kerja jepang mensetsu", "Pekerjaan Jepang", "面接 (mensetsu) berarti wawancara. Persiapkan perkenalan diri, alasan melamar, pengalaman, kemampuan, dan pertanyaan untuk perusahaan. Jawaban sebaiknya jujur dan spesifik."],
  ["jiko shoukai perkenalan wawancara", "Pekerjaan Jepang", "自己紹介 (jiko shoukai) adalah perkenalan diri. Dalam wawancara, sampaikan nama, latar belakang relevan, pengalaman, kekuatan, dan alasan melamar secara ringkas."],
  ["shiboudouki alasan melamar", "Pekerjaan Jepang", "志望動機 (shibou douki) adalah alasan melamar pekerjaan atau sekolah. Hubungkan minat pada organisasi dengan pengalaman dan kemampuan nyata."],
  ["rirekisho cv jepang", "Pekerjaan Jepang", "履歴書 (rirekisho) adalah dokumen riwayat hidup dengan format umum di Jepang. 職務経歴書 merinci pengalaman kerja. Ikuti format dan instruksi perusahaan."],
  ["kerja part time baito jepang", "Pekerjaan Jepang", "アルバイト (arubaito) berarti pekerjaan paruh waktu. Pelajar internasional harus memeriksa izin kegiatan di luar status tinggal dan batas jam kerja sebelum bekerja."],
  ["visa pelajar boleh kerja jepang", "Imigrasi Jepang", "Pemegang status pelajar tidak otomatis bebas bekerja. Izin kegiatan di luar status tinggal dan batas jam berlaku. Periksa aturan imigrasi resmi dan kampus sebelum menerima pekerjaan."],
  ["visa turis boleh kerja jepang", "Imigrasi Jepang", "Status kunjungan sementara pada umumnya tidak mengizinkan pekerjaan berbayar di Jepang. Periksa aktivitas yang diperbolehkan pada status tinggal dan jangan bekerja tanpa izin."],
  ["certificate eligibility coe jepang", "Imigrasi Jepang", "Certificate of Eligibility (COE) mendukung pengajuan visa pada banyak kategori tinggal. COE bukan visa dan tidak menjamin semua keputusan akhir."],
  ["perpanjang visa jepang zairyu", "Imigrasi Jepang", "Perpanjangan masa tinggal harus diajukan sebelum izin berakhir sesuai prosedur imigrasi. Siapkan dokumen yang diminta dan gunakan informasi otoritas resmi."],
  ["overstay jepang izin tinggal habis", "Imigrasi Jepang", "Tinggal melebihi masa izin dapat menimbulkan konsekuensi hukum serius. Jika menghadapi masalah, hubungi otoritas imigrasi atau penasihat hukum resmi."],
  ["jlpt sertifikat kedaluwarsa", "Ujian Jepang", "Sertifikat JLPT umumnya tidak memiliki tanggal kedaluwarsa resmi, tetapi perusahaan atau institusi dapat meminta hasil yang masih baru. Periksa persyaratan penerima sertifikat."],
  ["nilai lulus jlpt", "Ujian Jepang", "JLPT memiliki nilai total dan batas minimum per bagian. Syarat kelulusan berbeda menurut level. Periksa panduan resmi JLPT untuk aturan penilaian terbaru."],
  ["ujian bahasa jepang selain jlpt", "Ujian Jepang", "Selain JLPT, terdapat JFT-Basic, BJT, J.TEST, dan Kanji Kentei. Pilih ujian berdasarkan tujuan: studi, pekerjaan, komunikasi sehari-hari, atau kemampuan kanji."],
  ["kanji jouyou arti", "Sistem Tulisan", "常用漢字 (jouyou kanji) adalah daftar kanji untuk penggunaan umum dalam kehidupan modern. Nama orang dapat memakai karakter dengan aturan tersendiri."],
  ["kanji nama jepang jinmeiyou", "Sistem Tulisan", "Kanji untuk nama orang dapat mencakup karakter yang diizinkan dalam daftar nama khusus. Cara baca nama Jepang tidak selalu dapat ditebak dari kanji, jadi tanyakan kepada pemilik nama."],
  ["akhiran nama san sama kun chan", "Bahasa dan Budaya", "さん (san) adalah sapaan sopan umum, 様 (sama) lebih hormat, くん (kun) sering digunakan untuk anak laki-laki atau junior dalam konteks tertentu, dan ちゃん (chan) bernuansa akrab."],
  ["anime bahasa jepang nyata", "Bahasa Jepang", "Bahasa anime sering dibuat dramatis untuk karakter. Beberapa ungkapan terdengar tidak alami atau terlalu kasar dalam kehidupan sehari-hari. Pelajari juga bahasa dari percakapan nyata."],
  ["wasei eigo arti", "Bahasa Jepang", "和製英語 (wasei-eigo) adalah ungkapan yang dibuat di Jepang dari unsur bahasa Inggris, tetapi makna atau penggunaannya dapat berbeda dari bahasa Inggris asli."],
  ["dialek hakata ben kyushu", "Dialek Jepang", "Hakata-ben berasal dari kawasan Fukuoka dan memiliki kosakata serta akhiran khas. Dialek Kyushu sangat beragam antarprefektur."],
  ["bahasa ryukyuan okinawa", "Bahasa Jepang Daerah", "Bahasa Ryukyuan mencakup beberapa bahasa yang digunakan secara historis di Kepulauan Ryukyu. Bahasa-bahasa ini berbeda dari bahasa Jepang standar dan memiliki keragaman internal."],
  ["suku ainu jepang", "Sejarah Jepang", "Ainu adalah masyarakat adat dengan sejarah dan budaya khas, terutama terkait Hokkaido dan wilayah sekitarnya. Pelestarian bahasa dan budaya menjadi isu penting."],
  ["budaya ryukyu okinawa", "Sejarah Jepang", "Kerajaan Ryukyu memiliki sejarah hubungan perdagangan dan budaya dengan Asia Timur dan Asia Tenggara. Wilayah ini kemudian menjadi Prefektur Okinawa."],
  ["jepang sistem pemerintahan parlementer", "Pemerintahan Jepang", "Jepang adalah monarki konstitusional dengan demokrasi parlementer. Kaisar berperan sebagai simbol negara, sedangkan pemerintahan dijalankan melalui lembaga politik sesuai konstitusi."],
  ["diet parlemen jepang kokkai", "Pemerintahan Jepang", "国会 (Kokkai) adalah parlemen nasional Jepang yang terdiri dari House of Representatives dan House of Councillors. Parlemen membahas undang-undang dan anggaran."],
  ["prefektur gubernur jepang", "Pemerintahan Jepang", "Setiap prefektur dipimpin gubernur yang dipilih melalui pemilihan. Pemerintah prefektur menangani urusan daerah bersama pemerintah kota, desa, dan pemerintah pusat."],
  ["bendera jepang hinomaru", "Identitas Jepang", "Bendera Jepang dikenal sebagai 日の丸 (Hinomaru), berupa lingkaran merah di tengah latar putih. Lingkaran tersebut melambangkan matahari."],
  ["lagu kebangsaan jepang kimigayo", "Identitas Jepang", "君が代 (Kimigayo) adalah lagu kebangsaan Jepang. Liriknya berasal dari puisi klasik dan digunakan dalam acara resmi serta upacara tertentu."],
  ["nippon dan nihon perbedaan", "Bahasa Jepang", "Nippon dan Nihon sama-sama berarti Jepang. Nippon sering muncul dalam konteks resmi, olahraga, atau nama lembaga, sedangkan Nihon sangat umum dalam percakapan."],
  ["zona waktu jepang; japan standard time", "Geografi Jepang", "Jepang menggunakan Japan Standard Time (JST), yaitu UTC+9, dan tidak menerapkan daylight saving time."],
  ["sumber daya alam jepang", "Ekonomi Jepang", "Jepang memiliki sumber daya mineral dan energi domestik yang relatif terbatas dibanding kebutuhan industrinya. Negara ini mengimpor banyak bahan baku dan energi."],
  ["energi jepang listrik; energi terbarukan", "Ekonomi Jepang", "Jepang menggunakan kombinasi LNG, batu bara, minyak, energi terbarukan, dan tenaga nuklir. Kebijakan energi dipengaruhi keamanan pasokan, biaya, dan target emisi."],
  ["industri semikonduktor jepang", "Teknologi Jepang", "Jepang berperan dalam rantai pasok semikonduktor melalui bahan, peralatan produksi, dan komponen presisi. Posisi industri berubah mengikuti investasi dan persaingan global."],
  ["startup jepang perusahaan rintisan", "Ekonomi Jepang", "Ekosistem startup Jepang berkembang di bidang teknologi, kesehatan, keuangan, robotika, dan iklim. Akses modal dan hubungan dengan korporasi besar memengaruhi pertumbuhan."],
  ["demografi jepang populasi menurun", "Penduduk Jepang", "Perubahan demografi Jepang mencakup populasi menua, angka kelahiran rendah, dan konsentrasi penduduk di kota besar. Dampaknya berbeda antar-prefektur."],
  ["akiya rumah kosong jepang", "Penduduk Jepang", "空き家 (akiya) adalah rumah kosong. Isu ini berkaitan dengan penuaan penduduk, migrasi ke kota, dan perubahan struktur keluarga. Rumah murah belum tentu layak huni atau bebas biaya renovasi."],
  ["masyarakat ainu dan ryukyuan", "Masyarakat Jepang", "Masyarakat Jepang memiliki keragaman sejarah dan budaya, termasuk komunitas Ainu dan Ryukyuan serta warga keturunan dan pendatang dari berbagai negara."],
  ["aksesibilitas disabilitas jepang", "Masyarakat Jepang", "Jepang mengembangkan aksesibilitas melalui lift stasiun, jalur pemandu, dan fasilitas publik. Ketersediaan fasilitas masih berbeda menurut lokasi dan usia bangunan."],
  ["sumo olahraga jepang", "Olahraga Jepang", "相撲 (sumou) adalah olahraga gulat tradisional Jepang dengan aturan, peringkat, dan turnamen resmi. Pegulat profesional mengikuti latihan yang terstruktur."],
  ["baseball jepang yakyuu", "Olahraga Jepang", "野球 (yakyuu) berarti baseball. Liga profesional Jepang dikenal sebagai Nippon Professional Baseball dan turnamen sekolah menengah juga memiliki banyak penggemar."],
  ["j league sepak bola jepang", "Olahraga Jepang", "J.League adalah liga sepak bola profesional Jepang. Sistem liga, klub, dan kompetisi usia muda terus berkembang."],
  ["perbedaan judo karate aikido", "Olahraga Jepang", "Judo menekankan lemparan dan kontrol, karate memiliki teknik pukulan dan tendangan, sedangkan aikido berfokus pada gerakan mengalihkan tenaga dan pengendalian."],
  ["etika transportasi umum jepang", "Etika Jepang", "Di transportasi umum, gunakan suara pelan, jangan menghalangi pintu, dahulukan penumpang turun, dan ikuti tanda prioritas tempat duduk."],
  ["etika foto orang di jepang", "Etika Jepang", "Saat memotret orang, terutama anak-anak atau di tempat pribadi, minta izin dan hormati penolakan. Beberapa lokasi melarang fotografi atau tripod."],
  ["aturan onsen tato jepang", "Budaya Jepang", "Kebijakan tato di onsen berbeda antar-fasilitas. Ada tempat yang membatasi tato, menerima tato kecil yang ditutup, atau tidak membatasi. Periksa aturan sebelum datang."],
  ["kebijakan tip jepang", "Budaya Jepang", "Memberi tip bukan kebiasaan umum di banyak layanan Jepang dan terkadang membingungkan staf. Periksa kebijakan tempat; biaya layanan dapat sudah termasuk."],
  ["sampah jepang aturan memilah", "Kehidupan Jepang", "Aturan sampah ditetapkan pemerintah kota. Kategori, hari pengambilan, dan cara membuang barang besar berbeda-beda. Ikuti panduan resmi tempat tinggal."],
  ["rumah jepang genkan tatami", "Kehidupan Jepang", "玄関 (genkan) adalah area masuk untuk melepas sepatu. 畳 (tatami) adalah alas lantai tradisional; ruang tatami biasanya digunakan tanpa sepatu luar."],
  ["ryokan penginapan tradisional", "Wisata Jepang", "旅館 (ryokan) adalah penginapan bergaya Jepang. Beberapa menawarkan kamar tatami, futon, makanan, dan pemandian. Fasilitas serta tata cara menginap berbeda."],
  ["kapsul hotel jepang", "Wisata Jepang", "Capsule hotel menyediakan ruang tidur ringkas dengan fasilitas bersama. Periksa aturan gender, check-in, bagasi, kamar mandi, dan kebijakan usia sebelum memesan."],
  ["share house jepang", "Kehidupan Jepang", "Share house adalah hunian bersama dengan kamar pribadi dan area umum. Periksa biaya awal, aturan kebersihan, privasi, tamu, kontrak, dan pengelola."],
  ["biaya sewa apartemen jepang shikikin reikin", "Kehidupan Jepang", "Biaya awal sewa dapat mencakup shikikin (deposit), reikin (uang terima kasih), biaya agen, asuransi, dan perusahaan penjamin. Tidak semua properti mengenakan komponen yang sama."],
  ["pindah rumah jepang hikkoshi", "Kehidupan Jepang", "引っ越し (hikkoshi) berarti pindah rumah. Prosesnya dapat meliputi pemberitahuan ke pemerintah kota, perubahan alamat, pemindahan utilitas, dan pengangkutan barang."],
  ["konbini layanan jepang", "Kehidupan Jepang", "Minimarket Jepang dapat menyediakan makanan, ATM, pembayaran tagihan, fotokopi, dan pengiriman paket. Layanan berbeda menurut jaringan dan cabang."],
  ["atm jepang kartu asing", "Kehidupan Jepang", "ATM di Jepang tersedia di bank dan minimarket. Kartu asing mungkin dikenai biaya atau memiliki batas transaksi. Periksa biaya bank penerbit dan operator ATM."],
  ["sim card jepang internet", "Kehidupan Jepang", "Pilihan internet bagi pendatang meliputi SIM, eSIM, pocket Wi-Fi, dan paket operator. Periksa kompatibilitas perangkat, kuota, cakupan, masa kontrak, dan syarat identitas."],
  ["bencana gempa persiapan jepang", "Keselamatan Jepang", "Ketahui jalur evakuasi, titik kumpul, perlengkapan darurat, dan cara menerima peringatan resmi. Saat gempa, lindungi kepala dan ikuti arahan otoritas."],
  ["taifun jepang typhoon", "Iklim Jepang", "Taifun dapat membawa angin kencang dan hujan lebat. Pantau peringatan cuaca resmi, hindari sungai dan pesisir saat berbahaya, serta periksa gangguan transportasi."],
  ["tsunami jepang peringatan", "Keselamatan Jepang", "Jika ada peringatan tsunami, segera bergerak ke tempat tinggi atau lokasi evakuasi sesuai petunjuk resmi. Jangan mendekati pantai dan jangan kembali sebelum peringatan dicabut."],
  ["musim hujan jepang tsuyu", "Iklim Jepang", "梅雨 (tsuyu) adalah musim hujan yang biasanya terjadi pada awal musim panas di banyak wilayah Jepang. Waktu dan intensitasnya berbeda menurut daerah."],
  ["momiji daun musim gugur", "Alam Jepang", "紅葉 (momiji/kouyou) merujuk pada perubahan warna daun di musim gugur. Waktu terbaik berbeda menurut ketinggian, lintang, dan cuaca setiap tahun."],
  ["wilayah tohoku jepang", "Geografi Jepang", "Tohoku berada di timur laut Honshu dan terdiri dari enam prefektur. Daerah ini dikenal dengan alam, pertanian, festival lokal, sumber air panas, dan sejarah regional."],
  ["wilayah kanto jepang", "Geografi Jepang", "Kanto berada di timur Honshu dan mencakup Tokyo serta prefektur sekitarnya. Wilayah ini menjadi pusat populasi dan aktivitas ekonomi yang besar."],
  ["wilayah chubu jepang", "Geografi Jepang", "Chubu berada di bagian tengah Honshu dan mencakup wilayah pegunungan serta pesisir. Nagoya dan kawasan Pegunungan Alpen Jepang berada di wilayah ini."],
  ["wilayah chugoku jepang", "Geografi Jepang", "Chugoku berada di barat Honshu dan mencakup Hiroshima, Okayama, Shimane, Tottori, serta Yamaguchi."],
  ["wilayah shikoku jepang", "Geografi Jepang", "Shikoku adalah pulau utama terkecil dari empat pulau utama Jepang dan terdiri dari empat prefektur. Wilayah ini dikenal dengan ziarah 88 kuil dan alam."],
  ["wilayah kyushu jepang", "Geografi Jepang", "Kyushu berada di barat daya Jepang dan memiliki kota seperti Fukuoka, Kumamoto, dan Kagoshima. Wilayah ini dikenal dengan gunung berapi dan sumber air panas."],
  ["okinawa budaya ryukyu", "Geografi Jepang", "Okinawa berada di selatan Jepang dan memiliki sejarah serta budaya Ryukyu yang khas. Musik, bahasa lokal, kuliner, dan iklimnya berbeda dari banyak wilayah Jepang."],
  ["sejarah periode heian jepang", "Sejarah Jepang", "Periode Heian berlangsung dari 794 hingga akhir abad ke-12 dan dikenal dengan perkembangan sastra istana, seni, dan budaya aristokrat. Genji Monogatari berasal dari periode ini."],
  ["sejarah periode kamakura", "Sejarah Jepang", "Periode Kamakura menandai pemerintahan shogun yang berpusat di Kamakura. Masa ini penting bagi perkembangan kelas samurai dan beberapa aliran Buddhisme Jepang."],
  ["sejarah zaman edo", "Sejarah Jepang", "Periode Edo berlangsung dari awal abad ke-17 hingga pertengahan abad ke-19 di bawah pemerintahan Tokugawa. Periode ini dikenal dengan pemerintahan shogun, pertumbuhan kota, dan perkembangan seni."],
  ["jepang pascaperang sejarah", "Sejarah Jepang", "Setelah 1945, Jepang mengalami pendudukan Sekutu, reformasi politik dan ekonomi, konstitusi baru, serta pertumbuhan ekonomi pesat pada periode berikutnya."],
  ["gelembung ekonomi jepang bubble", "Ekonomi dan Sejarah", "Gelembung aset Jepang berkembang pada akhir 1980-an dan pecah pada awal 1990-an. Penurunan harga aset dan masalah sektor keuangan berkontribusi pada periode pertumbuhan lambat."],
  ["lost decades jepang", "Ekonomi dan Sejarah", "Istilah Lost Decades merujuk pada periode panjang pertumbuhan ekonomi lemah setelah gelembung aset pecah. Penyebab dan batas waktunya dibahas dengan variasi oleh para ekonom."],
  ["budaya kencan jepang", "Hubungan Sosial", "Kebiasaan berkencan di Jepang beragam. Ada yang bertemu melalui teman, sekolah, pekerjaan, kegiatan, atau aplikasi. Tidak ada aturan tunggal tentang siapa yang membayar atau seberapa sering bertemu."],
  ["siapa bayar saat kencan jepang", "Hubungan Sosial", "Tidak ada aturan universal tentang pembayaran saat kencan di Jepang. Ada pasangan yang membagi tagihan, bergantian, atau salah satu mentraktir. Cara terbaik adalah membicarakannya dengan nyaman."],
  ["perbedaan budaya pacaran indonesia jepang", "Hubungan Lintas Budaya", "Kebiasaan berkencan di Indonesia dan Jepang sangat beragam menurut keluarga, daerah, agama, usia, dan individu. Jangan menganggap satu negara lebih romantis atau lebih serius."],
  ["hubungan beda bahasa jepang indonesia", "Hubungan Lintas Budaya", "Pasangan yang berbeda bahasa dapat menyepakati bahasa utama, memperjelas istilah yang mudah disalahpahami, dan belajar bahasa satu sama lain. Komunikasi langsung lebih penting daripada aksen sempurna."],
  ["menolak ajakan kencan bahasa jepang", "Bahasa dan Hubungan", "すみません、今回はちょっと難しいです berarti maaf, kali ini agak sulit. Penolakan harus dihormati tanpa mendesak atau meminta alasan pribadi."],
  ["mengajak kencan bahasa jepang", "Bahasa dan Hubungan", "よかったら、今度一緒に映画を見ませんか berarti kalau kamu mau, maukah menonton film bersama lain kali? Sampaikan ajakan dengan santai dan beri ruang untuk menolak."],
  ["perbedaan suki daisuki aishiteru", "Bahasa dan Hubungan", "好き (suki) berarti suka/menyukai, 大好き (daisuki) lebih kuat, sedangkan 愛している (aishite iru) berarti mencintai dan terdengar sangat serius atau tidak selalu dipakai sehari-hari."],
  ["bahasa jepang rindu aitai", "Bahasa dan Hubungan", "会いたい (aitai) berarti ingin bertemu. Ungkapan ini dapat digunakan kepada teman atau orang terdekat sesuai konteks."],
  ["hubungan jarak jauh jepang ldr", "Hubungan Sosial", "Hubungan jarak jauh membutuhkan komunikasi yang disepakati, kepercayaan, jadwal realistis, dan rencana bertemu yang aman. Hormati waktu dan batasan masing-masing."],
  ["privasi berteman online jepang", "Keamanan Digital", "Jangan membagikan alamat, lokasi langsung, dokumen identitas, kata sandi, atau data keuangan kepada orang yang baru dikenal. Waspadai permintaan uang atau kode verifikasi."],
  ["penipuan asmara online jepang", "Keamanan Digital", "Waspadai orang yang baru dikenal online lalu meminta uang, hadiah, biaya perjalanan, kode verifikasi, atau investasi. Verifikasi identitas secara aman dan jangan mengirim uang karena tekanan emosional."],
  ["batasan hubungan sehat", "Hubungan Sehat", "Hubungan sehat dibangun dengan persetujuan, rasa aman, dan penghormatan terhadap batasan. Setiap orang berhak mengatakan tidak, menjaga privasi, dan mengambil waktu."],
  ["konflik pasangan beda budaya", "Hubungan Lintas Budaya", "Saat konflik lintas budaya, jelaskan kejadian dan perasaan tanpa menyalahkan kelompok budaya. Tanyakan maksud pasangan, periksa asumsi, lalu sepakati solusi yang adil."],
  ["keluarga pasangan jepang sopan santun", "Hubungan Sosial", "Tanyakan kepada pasangan bagaimana menyapa keluarga dan kebiasaan yang perlu diperhatikan. Gunakan bahasa sopan, datang tepat waktu, dan ikuti arahan tuan rumah."],
  ["statistik penduduk jepang terbaru", "Informasi Dinamis", "Jumlah penduduk Jepang berubah setiap tahun dan berbeda menurut definisi statistik. Bot offline tidak memiliki data real-time; periksa Statistics Bureau of Japan untuk angka terbaru."],
  ["kurs yen terbaru", "Informasi Dinamis", "Nilai yen terhadap rupiah berubah setiap saat. Bot offline tidak dapat memastikan kurs real-time; periksa bank atau penyedia valuta asing sebelum transaksi."],
  ["harga barang jepang terbaru", "Informasi Dinamis", "Harga barang di Jepang berubah menurut toko, wilayah, musim, dan inflasi. Bot offline tidak memiliki harga real-time; periksa situs toko atau sumber lokal."],
  ["aturan visa jepang terbaru", "Informasi Dinamis", "Aturan visa dan izin tinggal dapat berubah. Untuk keputusan perjalanan atau pekerjaan, gunakan situs resmi Kementerian Luar Negeri dan Immigration Services Agency of Japan."],
  ["jadwal jlpt terbaru", "Informasi Dinamis", "Jadwal JLPT, tempat ujian, biaya, dan pendaftaran dapat berubah setiap sesi. Periksa situs resmi JLPT dan penyelenggara lokal."],
  ["jadwal sakura tahun ini", "Informasi Dinamis", "Perkiraan sakura berubah menurut cuaca dan wilayah. Bot offline tidak memiliki prakiraan tahun berjalan; cek prakiraan terbaru dari lembaga meteorologi atau otoritas wisata."],
  ["jadwal kereta jepang terbaru", "Informasi Dinamis", "Jadwal kereta dapat berubah karena hari, musim, dan gangguan layanan. Gunakan situs atau aplikasi resmi operator untuk jadwal real-time."],
  ["peringatan bencana jepang terbaru", "Informasi Dinamis", "Informasi gempa, taifun, tsunami, dan evakuasi harus diperiksa melalui Japan Meteorological Agency dan otoritas setempat. Bot offline tidak dapat memberi peringatan real-time."]
];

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
  const has = (...words) => words.some((word) => text.includes(word));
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
  if (has("anime", "manga", "otaku", "jepang")) {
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
