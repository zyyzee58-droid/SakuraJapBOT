# Sakurajapan Telegram Bot — Vercel Webhook

Bot Telegram untuk Sakurajapan dengan:
- Webhook Telegram pada Vercel Functions.
- Sambutan dan tombol Tutorial / BUY NOW.
- Harga Rp40.000, akses seumur hidup, pembayaran satu kali.
- QRIS melalui gambar URL HTTPS.
- Bukti pembayaran dikirim ke admin untuk pemeriksaan manual dan diarsipkan ke channel Telegram khusus jika `PAYMENT_PROOF_CHANNEL_ID` diisi.
- Tombol SETUJUI / TOLAK khusus admin.
- Database Neon PostgreSQL untuk menyimpan pengguna dan transaksi.

## Penting

Project ini adalah fondasi baru dan belum terhubung ke Telegram, Neon, atau Vercel sampai environment variables diisi dan webhook dipasang. Pembayaran tidak diverifikasi otomatis oleh bank/QRIS; admin wajib memeriksa bukti dan mutasi pembayaran secara manual sebelum menyetujui.

## 1. Siapkan database Neon

1. Buat project PostgreSQL di Neon.
2. Salin connection string pooled atau non-pooled.
3. Masukkan sebagai `DATABASE_URL` di Vercel.
4. Tabel akan dibuat otomatis saat update Telegram pertama diterima. SQL tersedia di `db/schema.sql` bila ingin menjalankannya manual.

## 2. Deploy ke Vercel

1. Push isi folder ini ke repository GitHub `KhShortDrama/Sakurajapanbot`.
2. Import repository tersebut ke Vercel.
3. Framework preset: Other.
4. Root directory: `./`.
5. Tambahkan seluruh environment variables dari `.env.example`.
6. `APP_BASE_URL` harus URL deployment bot, bukan URL website belajar. Contoh: `https://sakurajapanbot.vercel.app`.
7. `APP_URL` adalah URL aplikasi belajar Sakurajapan.

Gunakan Node.js 20 atau lebih baru.

## 3. Environment variables

- `TELEGRAM_BOT_TOKEN`: token dari BotFather. Rahasiakan.
- `TELEGRAM_WEBHOOK_SECRET`: string acak 32–64 karakter, huruf/angka/underscore/hyphen.
- `ADMIN_TELEGRAM_ID`: default `1517168249`.
- `PAYMENT_PROOF_CHANNEL_ID`: ID channel Telegram privat untuk arsip semua bukti pembayaran, contoh format `-1001234567890`. Tambahkan bot sebagai admin channel dengan izin mengirim pesan.
- `DATABASE_URL`: Neon PostgreSQL connection string.
- `APP_BASE_URL`: URL deployment bot di Vercel.
- `APP_URL`: URL aplikasi belajar.
- `QRIS_IMAGE_URL`: URL HTTPS publik untuk gambar QRIS; jika kosong, bot memakai `/qris.png` dari folder `public`.
- `WELCOME_BANNER_URL`: URL HTTPS publik banner sambutan; jika kosong, bot memakai `/welcome-banner.png`.
- `TUTORIAL_IMAGE_URL`: URL HTTPS publik gambar tutorial; jika kosong, bot memakai `/tutorial-install.png`.

Jangan pernah commit `.env` atau mengirim token bot ke chat.

## 4. Pasang Telegram webhook

Setelah deploy sukses dan semua environment variables tersedia, jalankan dari terminal lokal:

```bash
npm install
npx vercel login
npx vercel link
npx vercel env pull .env.local
npm run set-webhook
```

Pastikan `.env.local` berisi `APP_BASE_URL` dan `TELEGRAM_WEBHOOK_SECRET`. Jika `VERCEL_URL` tersedia, script akan menggunakannya; jika tidak, script memakai `APP_BASE_URL`.

Atau pasang webhook langsung dengan Telegram Bot API `setWebhook`:
- URL: `https://DOMAIN-BOT-VERCEL/api/telegram`
- `secret_token`: nilai yang sama dengan `TELEGRAM_WEBHOOK_SECRET`
- `allowed_updates`: `message`, `callback_query`

## 5. Tes bot

1. Buka bot Telegram dan kirim `/start`.
2. Klik TUTORIAL.
3. Klik BUY NOW.
4. Pastikan QRIS muncul.
5. Kirim bukti pembayaran percobaan.
6. Pastikan admin menerima foto/dokumen dan tombol SETUJUI / TOLAK.
7. Uji persetujuan hanya dengan transaksi tes yang benar-benar sudah diverifikasi.
8. Pastikan pengguna menerima tautan aplikasi setelah disetujui.

Admin harus pernah membuka bot dan mengirim `/start` agar Telegram mengizinkan bot mengirim pesan pribadi kepadanya.

## 6. Catatan operasional dan keamanan

- Vercel Webhook bersifat event-driven; tidak memakai long polling.
- Jangan menjalankan polling bot lama bersamaan dengan webhook.
- Endpoint memvalidasi header `X-Telegram-Bot-Api-Secret-Token`.
- Bot hanya mengizinkan admin dengan ID yang dikonfigurasi untuk menyetujui/menolak.
- Approval mengubah status transaksi secara atomik dari `pending` sehingga callback berulang tidak mengaktifkan akses dua kali.
- Bukti pembayaran disimpan sebagai Telegram `file_id`, bukan di filesystem Vercel.
- Simpan backup database dan batasi akses dashboard Neon.
- Untuk produksi, lakukan uji end-to-end dan pertimbangkan rate limiting, log terstruktur, serta kebijakan privasi.
- `ensureSchema()` dijalankan pada setiap update; untuk skala besar, pindahkan migrasi schema ke proses deploy satu kali.

## Struktur

```text
.
├── api/
│   └── telegram.js
├── db/
│   └── schema.sql
├── lib/
│   ├── bot.js
│   ├── db.js
│   └── telegram.js
├── scripts/
│   └── set-webhook.js
├── .env.example
├── .gitignore
├── package.json
├── vercel.json
└── README.md
```


## Pusat Bantuan

- Tombol **PUSAT BANTUAN** mengaktifkan sesi bantuan pengguna.
- Bot memberikan jawaban otomatis berdasarkan kata kunci untuk topik pembayaran, aktivasi, login, masalah aplikasi, materi, kuis, harga, dan tutorial.
- Jika keluhan tidak cocok dengan panduan yang tersedia, bot menyampaikan bahwa laporan perlu diperiksa admin.
- Setiap keluhan teks diteruskan ke admin Telegram. Admin dapat membalas dengan fitur **Reply** pada pesan laporan; balasan akan diteruskan oleh bot kepada pengguna.
- Pengguna dapat mengetik `/done` untuk mengakhiri sesi bantuan.
- Sistem ini tidak menggunakan OpenAI, API AI, atau biaya penggunaan AI. Jawaban otomatis berbasis aturan/kata kunci dan bukan pemahaman bahasa bebas.


## Pusat Bantuan tanpa OpenAI

Fitur Pusat Bantuan menggunakan pencocokan kata kunci lokal dan tidak memerlukan
`OPENAI_API_KEY` maupun `OPENAI_SUPPORT_MODEL`. Pengguna dapat mengirim keluhan,
bot memberi panduan umum, dan laporan diteruskan ke admin. Admin membalas dengan
fitur Reply pada pesan laporan di chat admin dengan bot.


## Arsip bukti pembayaran ke channel khusus

1. Buat channel Telegram privat khusus, misalnya **Arsip Pembayaran Sakurajapan**.
2. Tambahkan bot Sakurajapan sebagai administrator channel dan izinkan bot mengirim pesan.
3. Ambil ID channel (biasanya berformat `-100...`) menggunakan bot/alat pemeriksa ID Telegram yang tepercaya, atau dari update channel setelah bot menjadi admin.
4. Masukkan ID tersebut ke Environment Variables Vercel dengan nama `PAYMENT_PROOF_CHANNEL_ID`.
5. Redeploy project.

Setiap foto atau dokumen bukti pembayaran yang dikirim pengguna akan diposting ke channel arsip beserta ID transaksi, nama/username, Telegram ID, dan nominal. Pesan di channel hanya untuk arsip; tombol SETUJUI/TOLAK tetap dikirim ke chat pribadi admin. Pastikan channel privat dan hanya admin tepercaya yang menjadi anggota.


## Statistik admin dan promosi channel publik

### Statistik
Admin dapat mengirim `/stats` ke bot untuk melihat:
- jumlah pengguna unik yang pernah menekan `/start`;
- total pemanggilan `/start`;
- jumlah pembeli unik dengan pembayaran disetujui;
- jumlah transaksi disetujui, menunggu, dan ditolak;
- total nominal pembayaran yang disetujui.

`start_count` akan bertambah setiap kali pengguna mengirim `/start`. Statistik tidak menghitung kunjungan website Sakurajapan; untuk itu perlu analytics pada website aplikasi.

### Promosi channel publik
1. Buat channel Telegram publik.
2. Tambahkan bot Sakurajapan sebagai administrator dengan izin mengirim pesan.
3. Atur `PUBLIC_PROMO_CHANNEL_ID` dengan ID channel (format umumnya `-100...`).
4. Atur `BOT_PUBLIC_USERNAME` dengan username bot tanpa tanda `@`.
5. Redeploy Vercel.
6. Kirim `/promo` kepada bot dari akun admin untuk memposting banner promosi bawaan. Untuk teks sendiri, kirim `/promo teks promosi kamu`. Teks khusus dikirim sebagai teks biasa; tombol CTA menuju bot.


### Mengirim promosi foto/video + teks
Admin dapat membuat postingan promosi dengan mengirim media langsung ke chat bot:
- Foto: pilih foto, isi caption yang diawali `/promo`, lalu kirim.
- Video: pilih video, isi caption yang diawali `/promo`, lalu kirim.
- Format caption: baris pertama `/promo`, baris berikutnya isi teks promosi.
- File video dikirim sebagai video Telegram, foto sebagai foto; teks menjadi caption. Tombol **MULAI BELAJAR** otomatis ditambahkan.
- Untuk postingan teks saja, kirim `/promo teks promosi kamu`.
- Untuk promosi bawaan dengan banner sambutan, kirim `/promo`.

Contoh caption media:
`/promo`
`🌸 Belajar bahasa Jepang dari nol bersama Sakurajapan!`
`Akses seumur hidup hanya Rp40.000.`


## Panel admin promosi dengan tombol
Kirim `/admin` ke bot dari akun admin untuk membuka panel. Pilih:
- **PROMOSI FOTO**: bot meminta satu foto beserta caption; kirim foto dengan teks pada caption.
- **PROMOSI VIDEO**: bot meminta satu video beserta caption; kirim video dengan teks pada caption.
- **PROMOSI TEKS**: bot meminta teks promosi.
- **KIRIM BANNER**: menerbitkan banner sambutan yang sudah dikonfigurasi.
- **STATISTIK**: menampilkan ringkasan pengguna dan pembayaran.
Setiap posting promosi otomatis mendapat tombol **MULAI BELAJAR**. Tekan **BATALKAN** untuk membatalkan pembuatan promosi. Mode promosi disimpan di database agar tetap berfungsi pada Vercel serverless.


## Pusat bantuan: teks, foto, dan video
- Pengguna membuka **PUSAT BANTUAN**, lalu dapat mengirim teks, foto, video, atau dokumen.
- Bot memberi jawaban panduan otomatis untuk laporan berbentuk teks berdasarkan aturan sederhana (tanpa OpenAI).
- Laporan dan lampiran pengguna diteruskan ke admin. Admin dapat menekan **BALAS PENGGUNA**.
- Saat mode balas aktif, admin dapat mengirim teks, foto, video, atau dokumen. Bot meneruskan pesan tersebut ke pengguna.
- Alternatif: admin dapat membalas langsung dengan fitur Reply Telegram pada pesan laporan admin; pesan media maupun teks akan diteruskan.
- Untuk menjaga konteks, gunakan tombol **BALAS PENGGUNA** pada laporan terbaru sebelum mengirim balasan.


## Tombol JOIN GRUP
Atur `GROUP_INVITE_URL` di Vercel Environment Variables dengan link undangan grup Telegram Sakurajapan, misalnya `https://t.me/+kodeundangan` atau link grup publik `https://t.me/nama_grup`. Setelah redeploy, tombol **👥 JOIN GRUP SAKURAJAPAN** muncul pada menu utama dan membuka tautan grup.


## Balasan bot di grup
Bot dapat membalas pertanyaan di grup/supergroup jika:
- Pesan menyebut `@username_bot` (atur `BOT_PUBLIC_USERNAME` tanpa `@`), atau
- Pengguna membalas salah satu pesan bot, atau
- Pengguna mengirim `/start` atau `/help`.

Bot tidak membalas semua pesan secara otomatis agar grup tidak dipenuhi spam. Jawaban grup memakai panduan kata kunci lokal. Pembelian, pengiriman bukti pembayaran, dan Pusat Bantuan pribadi tetap dilakukan melalui chat pribadi bot. Tambahkan bot ke grup dan pastikan izin mengirim pesan aktif. Jika BotFather privacy mode aktif, perintah dan mention tetap dapat diterima; untuk membaca semua pesan biasa, privacy mode harus dimatikan, tetapi konfigurasi ini tidak diperlukan untuk pola mention/reply di atas.


## Mode grup sederhana
Bot hanya membalas jika pengguna:
- Menyebut `@username_bot` dalam pesan; atau
- Menekan Reply pada pesan bot lalu menulis pertanyaan.

Bot mengabaikan pesan grup lainnya. Tidak ada balasan otomatis untuk `/start` atau `/help` di grup, sehingga alur pembelian dan bantuan pribadi tetap berjalan di chat pribadi. Atur `BOT_PUBLIC_USERNAME` dengan username bot tanpa karakter `@`.


## Asisten grup tanpa API eksternal
Jawaban grup memakai pencocokan kata kunci dan panduan lokal di `getRuleBasedSupportAnswer()` pada `lib/bot.js`. Tidak memerlukan API AI atau biaya token. Bot merespons jika disebut dengan @username atau pengguna membalas pesan bot. Jika pertanyaan tidak cocok dengan basis pengetahuan, bot meminta pengguna memperjelas atau menghubungi admin. Tambahkan contoh jawaban baru pada fungsi tersebut untuk memperluas pengetahuan.


## Asisten ramah dan humor ringan
Basis pengetahuan lokal diperluas dengan sapaan, ungkapan sehari-hari, kosakata, angka, waktu, kata kerja, partikel dasar, JLPT, anime/manga, materi aplikasi, pembayaran, dan troubleshooting. Jawaban belajar tertentu diberi humor ringan secara acak; jawaban pembayaran dan kendala tetap lugas. Semua berjalan lokal tanpa API AI eksternal. Untuk menambah jawaban, edit `getRuleBasedSupportAnswer()` di `lib/bot.js`.


### Pembaruan basis pengetahuan offline

Basis pengetahuan bot diperluas dengan jawaban ringkas untuk bahasa Jepang dan bahasa lain, sains, astronomi, fisika, kimia, biologi, geografi, sejarah, matematika dasar, pemrograman, teknologi web, internet, AI, keamanan digital, produktivitas, komunikasi, karier, literasi keuangan, lingkungan, hewan, memasak, serta kesehatan umum. Semua jawaban ini memakai pencocokan kata kunci lokal dan tidak membutuhkan API eksternal atau biaya token.

**Batasan:** bot ini bukan AI serbaguna dan tidak memahami semua variasi kalimat atau pertanyaan yang belum ada aturannya. Jawaban hanya muncul jika kata kunci cocok. Untuk menambah topik atau memperbaiki jawaban, edit fungsi `getRuleBasedSupportAnswer()` di `lib/bot.js`. Informasi kesehatan, keuangan, dan keselamatan bersifat umum; jangan gunakan bot sebagai pengganti tenaga profesional atau sumber resmi.


## Asisten pengetahuan offline yang diperluas

Versi ini menambahkan kumpulan materi lintas topik dan pencarian berdasarkan kemiripan istilah, sehingga variasi susunan pertanyaan tidak harus sama persis dengan kata kunci. Materi meliputi sains, biologi, fisika, kimia, astronomi, geografi, sejarah, matematika, teknologi, pemrograman, keamanan digital, literasi informasi, kesehatan umum, lingkungan, ekonomi dasar, karier, komunikasi, kreativitas, budaya Jepang, dan materi bahasa Jepang.

**Batasan:** fitur ini bukan model AI generatif. Bot tidak memiliki akses internet, tidak otomatis mempelajari fakta baru, dan tidak dapat menjamin jawaban untuk semua pertanyaan. Jawaban berasal dari aturan dan materi lokal yang disertakan di `lib/bot.js`. Jika tidak menemukan kecocokan, bot meminta pertanyaan diperjelas daripada mengarang jawaban. Tidak membutuhkan API key atau biaya per pertanyaan.


## Asisten Pengetahuan Offline Plus

Bot memiliki kumpulan pengetahuan lokal lintas topik, pencocokan istilah berbasis token, jawaban berkategori, humor ringan pada topik santai, dan kalkulator aritmetika sederhana. Tidak ada AI API yang dipanggil dan tidak ada biaya token.

**Batasan:** ini bukan model AI generatif. Bot tidak dapat menjawab semua pertanyaan, mengetahui berita/perubahan terbaru, membaca internet secara otomatis, atau mempelajari fakta baru sendiri. Kualitas jawaban bergantung pada materi lokal dan kata kunci yang cocok. Untuk informasi medis, hukum, keuangan, keselamatan, dan informasi terkini, gunakan sumber atau tenaga profesional yang berwenang.

## V9: peningkatan ketepatan pencarian pengetahuan

- Pencarian pengetahuan memakai pencocokan frasa dan cakupan token yang lebih ketat.
- Pertanyaan dengan kecocokan rendah tidak dipaksakan ke topik yang salah.
- Jika dua topik memperoleh skor yang terlalu berdekatan, pencarian mengembalikan tidak ada kecocokan agar alur jawaban dapat meminta klarifikasi.
- Materi yang berubah cepat (kurs, jadwal, jumlah penduduk, aturan visa) tetap harus diverifikasi melalui sumber resmi; basis data offline tidak menyediakan data real-time.

Catatan: V9 ini memperbaiki mekanisme pencarian, bukan mengklaim sudah memiliki 20.000 entri terverifikasi. Penambahan 20.000 materi harus dilakukan bertahap dengan sumber dan pemeriksaan kualitas agar tidak menghasilkan jawaban duplikat atau keliru.


## V10 — Knowledge base modular

- Basis pengetahuan offline dipindahkan ke `lib/knowledge.js` agar mudah dirawat tanpa mencampur data dengan alur bot.
- V10 menambahkan topik bahasa Jepang, tata bahasa, etika, kehidupan sehari-hari, pendidikan, pekerjaan, biaya hidup, dan keselamatan.
- Fakta dinamis seperti kurs, upah minimum, visa, jadwal ujian, dan jadwal transportasi tidak diklaim real-time; bot diarahkan untuk memeriksa sumber resmi.
- Pencocokan V9 dipertahankan agar bot lebih memilih tidak menjawab daripada memberikan jawaban yang tidak relevan.

Jumlah entri: 807 entri dari V9 + 48 entri kurasi awal V10 = 855 entri. Target 20.000 entri belum tercapai dan perlu penambahan bertahap dengan pemeriksaan kualitas.


## V11 — Akurasi intent dan pencarian
- Memperbaiki pencocokan kata pendek agar token `AI` tidak terbaca di dalam kata seperti `bagaimana`.
- Menambahkan jawaban khusus untuk pola ～てください, arubaito, dan ojigi.
- Mempersempit fallback anime agar pertanyaan umum tentang Jepang tidak otomatis dijawab dengan topik anime.
- Pertanyaan tentang pembangunan kota di Mars kini mendapat jawaban terbatas yang mengakui tantangan dan keterbatasan pengetahuan.


## V12 — Regression fix untuk pertanyaan sampah di Jepang
- Memulihkan jawaban khusus tentang pemilahan dan jadwal pembuangan sampah di Jepang.
- Menambahkan variasi frasa untuk aturan, kategori, pemisahan, dan jadwal sampah.
- Menangani topik ini sebelum pemeringkatan umum agar entri serupa tidak menyebabkan jawaban "belum ada jawaban khusus".
- Menegaskan bahwa aturan berbeda menurut pemerintah kota/wilayah dan pengguna perlu memeriksa panduan resmi daerah tempat tinggal.


## V13 — Jawaban berdasarkan maksud pertanyaan sampah
- Memisahkan pertanyaan tentang cara membuang, kategori, dan jadwal pengambilan sampah.
- Pertanyaan jadwal tanpa nama kota/distrik meminta lokasi, bukan memberi jadwal tebakan.
- Pertanyaan kategori menjelaskan istilah Jepang dan contoh umum dengan catatan bahwa aturan berbeda per daerah.
- Pertanyaan cara membuang memberi langkah umum dan mengingatkan prosedur khusus untuk barang tertentu.


## V14 — Pertemanan dan hubungan lintas budaya
- Menambahkan intent khusus untuk pertanyaan mencari pasangan/orang Jepang, cara berteman, budaya kencan, dan kalimat pembuka percakapan.
- Jawaban menekankan bahwa tidak semua orang memiliki sifat atau preferensi yang sama.
- Menambahkan pengingat privasi dan keselamatan saat berkenalan online maupun mempertimbangkan pertemuan.
- Tetap offline dan tidak menambahkan API berbayar.


## V15 — User registry and private broadcast

### Data collection scope
- The bot records Telegram ID, username, first name, and last private interaction time for people who message the bot in a private chat.
- It does not collect a full historical list of group members. Telegram does not provide bots a complete list of everyone who has ever viewed or participated in a group.
- Group participants are not automatically included in private broadcasts. They must open the bot and send a private message first.
- `/stop` disables broadcast messages. `/start` re-enables them.
- Users who block the bot or cannot be reached are marked inactive for future broadcasts.

### Admin broadcast workflow
1. Open the bot's private chat as the configured admin and send `/admin`.
2. Choose **📣 SIARAN KE PENGGUNA**.
3. Send text, a photo with caption, or a video with caption.
4. Review the estimated recipient count and press **MULAI SIARAN**.
5. The bot sends up to 20 recipients per batch. Press **LANJUTKAN BATCH** to continue or **HENTIKAN SIARAN** to stop.
6. Admin statistics show registered users and users currently eligible for broadcasts.

Use broadcasts for relevant service updates and avoid unsolicited or excessive messaging.


## V16 — Admin user management

The `/admin` panel includes **MANAJEMEN PENGGUNA**: paginated list (8 per page), search by Telegram ID/username/first name, individual profile details, CSV export to the admin Telegram chat, and a shortcut to reply to a selected user. Access is restricted to `ADMIN_TELEGRAM_ID`. CSV contains personal account identifiers and must be kept private. The bot can only list users who have privately interacted with it; it cannot enumerate all historical group members.
