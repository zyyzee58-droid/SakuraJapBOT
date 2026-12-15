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


## Perbaikan keamanan chat
Versi ini memproses pesan hanya dari chat pribadi (`private`). Pesan dan peristiwa di grup/channel diabaikan agar bot tidak membalas di grup/channel.
