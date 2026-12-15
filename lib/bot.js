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
];

function findKnowledgeMatch(question) {
  const normalize = (value) => String(value || "").toLocaleLowerCase("id-ID")
    .normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const q = normalize(question);
  const stop = new Set(["apa","itu","yang","dan","atau","di","ke","dari","untuk","dengan","bagaimana","mengapa","kenapa","kapan","siapa","jelaskan","tolong","dong","sih","ya","saya","aku","kamu","adalah","cara","buat","apa","kah"]);
  const tokens = q.split(/\s+/).filter((x) => x.length > 1 && !stop.has(x));
  if (!tokens.length) return null;
  let best = null;
  for (const [terms, category, answer] of EXTRA_KNOWLEDGE) {
    const variants = terms.split(";").map(normalize);
    let score = 0;
    for (const term of variants) {
      if (q.includes(term)) score = Math.max(score, term.length > 12 ? 1 : 0.92);
      const termTokens = term.split(/\s+/).filter((x) => x.length > 1);
      if (!termTokens.length) continue;
      const overlap = termTokens.filter((t) => tokens.includes(t)).length;
      const coverage = overlap / termTokens.length;
      const queryCoverage = overlap / Math.max(tokens.length, 1);
      score = Math.max(score, coverage * 0.72 + queryCoverage * 0.28);
    }
    if (!best || score > best.score) best = { score, category, answer };
  }
  return best && best.score >= 0.60 ? best : null;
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
    return { category, answer: message + (playful ? "\n\n" + jokes[Math.floor(Math.random() * jokes.length)] : "") };
  };

  if (!text) return answer("Pertanyaan kosong",
    "Tulis pertanyaanmu, ya! Contoh: Apa arti arigatou? Bagaimana belajar Kanji? Atau kenapa kucing Jepang suka bilang nyan? 😺");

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
    const mentioned = Boolean(BOT_PUBLIC_USERNAME && entities.some((entity) => {
      if (entity.type !== "mention") return false;
      const value = text.slice(entity.offset, entity.offset + entity.length).replace(/^@/, "");
      return value.toLowerCase() === BOT_PUBLIC_USERNAME.toLowerCase();
    }));
    const repliedToBot = Boolean(message.reply_to_message?.from?.is_bot);

    if (!mentioned && !repliedToBot) return;

    const question = mentioned
      ? text.replace(new RegExp("@" + BOT_PUBLIC_USERNAME, "ig"), "").trim()
      : text;
    const answer = question
      ? getRuleBasedSupportAnswer(question).answer
      : "🌸 Ada yang bisa saya bantu? Tanyakan tentang harga, pembayaran, materi, atau akses Sakurajapan.";

    await sendMessage(chatId, "🌸 <b>Asisten Sakurajapan</b>\\n\\n" + escapeHtml(answer), {
      reply_to_message_id: message.message_id,
      allow_sending_without_reply: true
    });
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
