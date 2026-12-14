# Downshit Store

Website e-commerce streetwear lokal (Subang) untuk skripsi. Tiga peran: **konsumen**, **admin**, **owner**.

## Fitur

**Pelanggan**

- Katalog produk & paket bundling (filter, urutan, stok per ukuran, rating, rekomendasi), favorit, dan pengingat
  "kabari saya saat stok tersedia kembali".
- Keranjang dengan **pilihan item yang di-checkout** (item tak dicentang tetap tersimpan).
- Checkout: **alamat terstruktur** (provinsi → kota/kab → kecamatan → desa dari data resmi + kode pos), alamat default
  di profil, **ongkir per tujuan & berat** (Biteship, cadangan ongkir flat), **voucher**, dan pembayaran transfer bank
  atau online (Midtrans / simulator).
- Pesanan: status bertahap, unggah bukti transfer, nomor resi + tautan pelacakan, ulasan produk **dengan foto**.
- Akun: daftar/login, **lupa password lewat email**, kelola sesi, notifikasi status pesanan (email + WhatsApp).
- **Banner promo** di beranda untuk voucher yang ditampilkan admin.

**Voucher** (dropdown di checkout, tanpa mengetik kode): dua kategori, **Gratis ongkir** (potongan/gratis ongkos kirim,
berlaku untuk seluruh isi keranjang) dan **Voucher event** (diskon barang). Voucher event bertanda "pasang otomatis" muncul
di dropdown dan yang paling hemat sudah terpilih; pelanggan bisa mengganti atau melepasnya. Satu pesanan memakai maksimal
satu voucher diskon + satu voucher ongkir (boleh digabung). Voucher diskon hanya untuk produk satuan: paket bundling,
produk **eksklusif** ("Boleh memakai voucher" mati), dan produk **promo** tidak ikut dipotong. Tiap voucher punya kuota
total, batas per pelanggan (bawaan 1: yang sudah memakainya tidak bisa memakainya lagi, kembali bila pesanan dibatalkan),
dan masa berlaku; bila ditandai "Tampilkan di banner beranda" ia **hilang otomatis dari banner** saat batasnya tercapai.

**Promo produk** (Admin > Promo produk): masukkan satu atau banyak produk sekaligus lewat kartu produk (potongan persen atau
nominal, periode opsional). Di katalog, detail, dan keranjang tampil harga promo dengan harga normal dicoret; harga promo
dikunci saat pesanan dibuat. Paket bundling dan produk isinya tidak bisa dipromo (dan sebaliknya).

**Voucher pribadi** (`/profil/voucher`, "Voucher saya"; tidak ada di dropdown dan tidak di banner: dipakai dengan **mengetik kodenya** di checkout; tidak bisa digabung dengan voucher event, voucher ongkir tetap bisa): voucher berkode unik yang hanya bisa dipakai pemiliknya, sekali
pakai dan punya masa berlaku. _Pengguna baru_ (belum pernah berbelanja) **mengklaim sendiri** voucher selamat datang
satu kali; _hadiah pencapaian_ diterbitkan otomatis ketika **total uang yang dibelanjakan** (nilai produk setelah diskon,
tanpa ongkir, pada pesanan **selesai**) melewati target (sekali, atau berulang dengan **target yang makin tinggi** tiap hadiah: target 500 rb → 1,5 jt → 3 jt → 5 jt). Halaman itu juga
menampilkan kemajuan menuju hadiah berikutnya. Aturan
diatur admin di **Admin > Voucher pribadi** (tombol "Pasang aturan bawaan" bila belum ada). Voucher umum punya kuota
total, batas per pelanggan, dan masa berlaku, dan bila ditandai "Tampilkan di banner beranda" akan **hilang otomatis
dari banner** saat kuota habis, masa berlaku berakhir, atau jatah pelanggan itu terpakai.

**Admin**: produk & kategori (ukuran, berat, galeri foto, status eksklusif/tanpa voucher), bundling, pembelian/restock, stok, pesanan (verifikasi
pembayaran, resi, pembatalan), pelanggan, ulasan (moderasi), **voucher & promo**, pengaturan toko.

**Owner**: laporan penjualan (diskon voucher terhitung, ekspor CSV), aktivitas, ringkasan stok.

## Teknologi

| Lapisan    | Pilihan                                                                              |
| ---------- | ------------------------------------------------------------------------------------ |
| Framework  | SvelteKit 3 + Svelte 5 (runes), `adapter-node`                                       |
| Bahasa     | TypeScript                                                                           |
| Database   | MySQL 8+ (`mysql2`, InnoDB, utf8mb4) lewat Drizzle ORM, **migrasi berversi**         |
| UI         | Tailwind CSS 4, ikon `@lucide/svelte`                                                |
| Auth       | Sesi cookie (token di-hash SHA-256), password Argon2, portal pelanggan/staf          |
| Gambar     | `sharp` → WebP + thumbnail, EXIF dibuang                                             |
| Validasi   | Zod                                                                                  |
| Integrasi  | Midtrans, Biteship, Resend/Brevo (email), Fonnte (WhatsApp), Sentry — semua opsional |
| Tes        | Vitest (unit, komponen happy-dom, integrasi DB sementara) + Playwright (E2E)         |
| CI/Operasi | GitHub Actions, Docker/systemd/PM2/Nginx, backup + rclone, `/api/health`             |

Dokumen perancangan (PRD, UML, wireframe, test case, traceability) ada di folder `../plan/`.

## Prasyarat

- Node.js 24 (lihat `engine-strict` di `.npmrc`)
- npm
- **MySQL 8.4 LTS** (8.0+ juga bisa) dengan akun yang berhak atas database aplikasi. Buat sekali:
  `CREATE DATABASE downshit CHARACTER SET utf8mb4;` lalu `CREATE USER` + `GRANT ALL ON downshit.*`. Untuk menjalankan tes,
  beri juga hak atas `downshit\_t\_%`. Panduan lengkap pasang ulang di perangkat lain: `docs/PINDAH-PERANGKAT.md`.

## Menjalankan (pengembangan)

```sh
npm install
cp .env.example .env          # lalu isi DATABASE_URL=mysql://user:password@127.0.0.1:3306/downshit dan nilai lain
npm run db:migrate            # buat/perbarui tabel lewat migrasi berversi (folder drizzle/); aman diulang
npm run db:seed               # akun owner & admin awal + kategori, produk, dan bundling contoh
npm run dev                   # http://localhost:5173
```

Akun hasil seed memakai `SEED_OWNER_EMAIL`, `SEED_ADMIN_EMAIL`, dan `SEED_DEFAULT_PASSWORD` di `.env`; di produksi akun
itu wajib ganti password saat login pertama. Lupa password staf: `npm run db:reset-password`. Pelanggan memakai
**Lupa password** di halaman login (butuh `MAIL_PROVIDER`; tanpa itu halamannya mengarahkan ke WhatsApp admin).

### Data contoh (opsional, hanya untuk pengembangan/demo)

| Perintah                  | Isi                                                                 |
| ------------------------- | ------------------------------------------------------------------- |
| `npm run db:seed-produk`  | Produk contoh bernama artikel                                       |
| `npm run db:seed-ukuran`  | Ukuran S–XL / 28–34 untuk produk pakaian                            |
| `npm run db:seed-riwayat` | Riwayat 5 bulan: pelanggan, bundling, ±280 pesanan, restock, ulasan |
| `npm run db:seed-demo`    | **Data demo terbaru & lengkap** (lihat di bawah)                    |

`db:seed-demo` menambah: 16 produk baru (ukuran, berat, galeri — memakai gambar yang sudah ada di toko), 2 bundling,
14 pelanggan, alamat terstruktur untuk semua pelanggan contoh, ±70 pesanan dengan seluruh siklusnya (stok & mutasi
disimulasikan kronologis), voucher berbagai status (beberapa tampil di banner beranda), ulasan berfoto, favorit,
keranjang, dan pengingat stok. Skrip ini **hanya menambah data** (sebaiknya `npm run ops:backup` lebih dulu), memeriksa
konsistensi (stok, mutasi, voucher, total pesanan; gagal = tidak ada yang berubah), dan aman diulang (ditandai di
tabel `settings`).

## Perintah penting

| Perintah                  | Fungsi                                                   |
| ------------------------- | -------------------------------------------------------- |
| `npm run dev`             | Server pengembangan                                      |
| `npm run build`           | Build produksi ke `build/` (`BUILD_OUT` mengubah folder) |
| `npm start`               | Jalankan build (`node --env-file=.env build`)            |
| `npm run check`           | Type-check (`svelte-check`)                              |
| `npm run lint`            | Prettier + ESLint                                        |
| `npm run format`          | Rapikan format kode                                      |
| `npm test`                | Seluruh tes (unit + komponen + integrasi)                |
| `npm run test:unit`       | Logika murni (+ tes skrip deploy)                        |
| `npm run test:component`  | Komponen Svelte di DOM tiruan (happy-dom)                |
| `npm run test:int`        | Tes yang memakai MySQL (`tests/integration/`)            |
| `cd e2e && npm test`      | Tes end-to-end Playwright (lihat bagian E2E)             |
| `npm run db:generate`     | Buat migrasi baru setelah mengubah `schema.ts`           |
| `npm run db:migrate`      | Terapkan migrasi ke database (`DATABASE_URL`)            |
| `npm run db:studio`       | Drizzle Studio                                           |
| `npm run db:schema-sql`   | Ekspor skema SQL untuk lampiran (`docs/lampiran/`)       |
| `npm run ops:backup`      | Backup database + uploads (+ salinan di luar server)     |
| `npm run ops:maintenance` | Kedaluwarsa pesanan, auto-selesai, bersihkan sesi lama   |

Tes integrasi butuh server MySQL yang bisa dijangkau lewat `DATABASE_URL` (akun harus boleh CREATE/DROP database
`downshit_t_%`). Tes tidak pernah menyentuh database aplikasi: `tests/setup/global-setup.ts` membuat database sementara
`downshit_t_<pid>_*` dan menghapusnya setelah tes selesai.

## Variabel lingkungan

Lihat `.env.example` (pengembangan) dan `deploy/env.production.example` (produksi). Yang paling penting:

- `DATABASE_URL`, `UPLOAD_DIR`, `MAX_UPLOAD_MB`
- `ORIGIN` — URL publik persis (menentukan cookie `Secure`, HSTS, dan CSRF)
- `CRON_SECRET` — minimal 32 karakter, melindungi `POST /internal/maintenance`
- `CATALOG_REQUIRES_LOGIN` — `true` agar katalog hanya untuk pengguna login

Integrasi opsional (semuanya mati bila kosong, aplikasi tetap berjalan penuh):

| Variabel                                       | Fungsi                                                                         |
| ---------------------------------------------- | ------------------------------------------------------------------------------ |
| `MAIL_PROVIDER` / `MAIL_API_KEY` / `MAIL_FROM` | Email: lupa password pelanggan + notifikasi pesanan (`resend`, `brevo`, `log`) |
| `WA_PROVIDER` / `WA_API_TOKEN`                 | WhatsApp otomatis (`fonnte`, `log`)                                            |
| `BITESHIP_API_KEY`                             | Ongkir per tujuan & berat (kode pos asal di Admin > Pengaturan)                |
| `MIDTRANS_SERVER_KEY`, `PAYMENT_SIMULATOR`     | Pembayaran online / simulator (lihat `docs/pembayaran-online.md`)              |
| `SENTRY_DSN`, `LOG_LEVEL`, `LOG_FORMAT`        | Pelaporan galat (Sentry/GlitchTip) & log terstruktur                           |
| `OFFSITE_RCLONE_REMOTE`, `HEARTBEAT_URL`       | Backup di luar server & pemantauan cron (lihat Catatan operasional)            |

## Struktur proyek

Proyek memakai **SvelteKit** (full-stack): kode tampilan dan server hidup dalam satu folder `app/`. Folder di
bawah `src/routes/` menentukan URL; logika bisnis ada di `src/lib/server/` (hanya bisa diimpor kode server).
Untuk uraian MVC dan alur satu halaman, lihat juga `docs/STRUKTUR-MVC.md`.

### Gambaran besar

```
downshit-store/
├─ .github/workflows/ci.yml   CI: cek tipe, lint, migrasi, tes (unit/komponen/integrasi), lalu tes E2E
├─ plan/                      dokumen perencanaan & perancangan (PRD, database, keamanan, deployment, dst.)
└─ app/                       aplikasi (semua yang dijelaskan di bawah)
   ├─ src/                    kode sumber aplikasi
   ├─ tests/                  SEMUA tes (unit, komponen, integrasi) + setup & pembantu tes
   ├─ e2e/                    tes end-to-end Playwright (paket npm sendiri)
   ├─ drizzle/                migrasi database berversi
   ├─ scripts/                skrip CLI: migrasi, seed, reset password, salin data SQLite lama
   ├─ deploy/                 konfigurasi & skrip produksi (Nginx, systemd, PM2, Docker, backup, deploy)
   ├─ static/                 aset statis publik (ikon & favicon)
   ├─ docs/                   dokumentasi tambahan
   └─ (berkas konfigurasi di akar app/, lihat tabel di bawah)
```

### Akar `app/` (konfigurasi dan folder pendukung)

| Berkas / folder               | Fungsi                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `package.json`                | Dependensi, skrip `npm run …`, dan alias impor `#lib/*` (→ `src/lib/*`)                                    |
| `package-lock.json`           | Versi persis dependensi (dipakai `npm ci`)                                                                 |
| `.npmrc`                      | `engine-strict=true`: menolak versi Node yang tidak sesuai                                                 |
| `vite.config.ts`              | Konfigurasi Vite + Vitest (tiga project tes: `unit`, `component`, `integration`)                           |
| `tsconfig.json`               | Konfigurasi TypeScript; `include` mencakup `src`, `tests`, `scripts`, dan berkas konfigurasi               |
| `eslint.config.js`            | Aturan ESLint (TypeScript + Svelte)                                                                        |
| `prettier.config.js`          | Gaya format kode (tab, tanda kutip tunggal, dst.); `.prettierignore` = berkas yang dilewati                |
| `drizzle.config.ts`           | Konfigurasi `drizzle-kit` (dialek **MySQL**, skema di `src/lib/server/db/schema.ts`, keluaran `drizzle/`)  |
| `.env`                        | Variabel lingkungan LOKAL (rahasia; tidak di-commit). `.env.example` = contoh isinya                       |
| `.gitignore`, `.dockerignore` | Berkas yang tidak ikut Git / tidak ikut image Docker                                                       |
| `.vscode/`                    | Rekomendasi ekstensi dan pengaturan editor VS Code                                                         |
| `README.md`                   | Dokumen ini                                                                                                |
| `uploads/`                    | Gambar produk, foto ulasan, dan bukti bayar yang diunggah (data hidup; di luar Git, ikut backup)           |
| `backups/`                    | Hasil `npm run ops:backup` dan cadangan manual (di luar Git)                                               |
| `build/`                      | Hasil `npm run build` (server Node siap jalan; dibuat ulang kapan saja)                                    |
| `.svelte-kit/`                | Berkas bentukan SvelteKit (tipe & cache); dibuat ulang otomatis                                            |
| `node_modules/`               | Dependensi terpasang                                                                                       |
| `cloudflared/`                | Biner Cloudflare Tunnel untuk membuka aplikasi lokal ke internet (pihak ketiga; di luar Git)               |
| `downshit.db`, `.db-shm/-wal` | Database **SQLite lama**, hanya dibutuhkan sebagai sumber `npm run db:copy-sqlite`; tidak dipakai aplikasi |

### `src/` — kode sumber

| Berkas            | Fungsi                                                                                                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| `hooks.server.ts` | Dijalankan di SETIAP permintaan: baca sesi, wajib login, cek role, header keamanan, penanganan galat, ID permintaan |
| `hooks.client.ts` | Galat di peramban dikirim ke `/api/client-error`                                                                    |
| `env.ts`          | Membaca dan memvalidasi variabel lingkungan                                                                         |
| `app.html`        | Kerangka HTML dasar semua halaman                                                                                   |
| `error.html`      | Halaman galat darurat (bila aplikasi gagal merender halaman galat biasa)                                            |
| `app.d.ts`        | Deklarasi tipe global (mis. `event.locals`)                                                                         |
| `routes/`         | Halaman, form, dan endpoint (lihat di bawah)                                                                        |
| `lib/`            | Kode bersama, diimpor lewat alias `#lib/…`                                                                          |

#### `src/lib/` — kode bersama

| Berkas / folder | Fungsi                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------- |
| `constants.ts`  | Konstanta & label bersama: status pesanan/pembayaran, label dan warna lencana             |
| `index.ts`      | Titik masuk alias `#lib` (bawaan SvelteKit, nyaris kosong)                                |
| `assets/`       | Aset yang diproses bundler (`favicon.svg`)                                                |
| `schemas/`      | Validasi isian form dengan Zod                                                            |
| `components/`   | Komponen tampilan Svelte yang dipakai ulang                                               |
| `actions/`      | Aksi Svelte (`use:`) — perilaku UI di peramban                                            |
| `stores/`       | State sisi peramban (toast, banner promo, navigasi lambat)                                |
| `utils/`        | Fungsi murni tanpa database                                                               |
| `server/`       | **Model**: aturan bisnis & akses database. Hanya server; tidak bisa diimpor kode peramban |

#### `src/lib/server/` — aturan bisnis & akses database

**Basis data (`server/db/`)**

| Berkas        | Fungsi                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `schema.ts`   | Definisi semua tabel (Drizzle ORM, MySQL) — sumber kebenaran skema                                              |
| `index.ts`    | Pool koneksi MySQL, `transact()` (transaksi atomik `READ COMMITTED` + retry deadlock), `afterCommit()`          |
| `retry.ts`    | `withRetry` & `dbErrno`: ulang otomatis bila deadlock (1213) / lock wait timeout (1205)                         |
| `migrator.ts` | Runner migrasi berversi; memastikan collation database `utf8mb4_0900_as_cs` (dipakai `db:migrate`, deploy, tes) |

**Akun, sesi, dan keamanan**

| Berkas              | Fungsi                                                                     |
| ------------------- | -------------------------------------------------------------------------- |
| `auth.ts`           | Sesi (token di-hash), cookie per portal, hash password Argon2              |
| `login.ts`          | Logika login untuk dua pintu: pelanggan `/login` dan staf `/staff/login`   |
| `guards.ts`         | `requireUser` / `requireRole`: penjaga akses halaman                       |
| `rate-limit.ts`     | Pembatasan percobaan (tabel `rate_hits` & `login_attempts`), tahan restart |
| `password-reset.ts` | Lupa password: token sekali pakai, kedaluwarsa, reset                      |
| `customer-admin.ts` | Aksi admin atas pelanggan: aktif/nonaktif, reset password sementara        |
| `redirect.ts`       | Validasi tujuan `?next=` setelah login (hanya path internal)               |
| `user-address.ts`   | Kolom alamat default pengguna (dipakai bersama profil & checkout)          |
| `activity.ts`       | `logActivity`: mencatat aksi staf ke log aktivitas                         |

**Katalog dan stok**

| Berkas               | Fungsi                                                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catalog.ts`         | Kueri katalog publik: daftar + filter, detail produk & paket                                                                                                                                                   |
| `admin-lists.ts`     | Kueri daftar admin (produk & pesanan): filter, urutan, paginasi                                                                                                                                                |
| `recommendations.ts` | Terlaris, rating tertinggi, statistik produk. Angka "terjual" dibaca dari tabel `product_sales` (disegarkan ≤ `SALES_CACHE_SECONDS`, bawaan 30 dtk) agar halaman publik tidak menghitung ulang seluruh pesanan |
| `sizes.ts`           | Baca ukuran produk, total stok dari ukuran                                                                                                                                                                     |
| `product-sizes.ts`   | Aturan menambah/mengubah ukuran saat produk dibuat/diedit                                                                                                                                                      |
| `product-usage.ts`   | Apakah produk sudah dipakai (pesanan/bundling) — menentukan boleh dihapus atau tidak                                                                                                                           |
| `bundle-validate.ts` | Validasi komponen paket bundling                                                                                                                                                                               |
| `stock.ts`           | Semua mutasi stok produk & bundling (dengan catatan `stock_movements` dan penguncian baris)                                                                                                                    |
| `stock-overview.ts`  | Ringkasan stok untuk halaman stok                                                                                                                                                                              |
| `stock-low.ts`       | Deteksi stok menipis                                                                                                                                                                                           |
| `stock-alerts.ts`    | Langganan "kabari saya saat stok kembali" + pengiriman email                                                                                                                                                   |
| `purchase.ts`        | Pembelian dari pemasok: catat, terima (stok naik), batalkan                                                                                                                                                    |
| `promos.ts`          | Promo produk (harga coret) dengan periode aktif                                                                                                                                                                |
| `wishlist.ts`        | Favorit pelanggan                                                                                                                                                                                              |
| `reviews.ts`         | Ulasan & foto ulasan, ringkasan rating                                                                                                                                                                         |
| `image-refs.ts`      | Mengecek apakah sebuah gambar masih dipakai sebelum dihapus dari disk                                                                                                                                          |
| `upload.ts`          | Simpan gambar: WebP + thumbnail, EXIF dibuang                                                                                                                                                                  |
| `slug.ts`            | Slug unik untuk produk/paket                                                                                                                                                                                   |

**Keranjang, pesanan, dan pembayaran**

| Berkas                     | Fungsi                                                                           |
| -------------------------- | -------------------------------------------------------------------------------- |
| `cart.ts`                  | Keranjang: tambah, ubah, centang, hitung stok tersedia & berat                   |
| `orders.ts`                | Membuat pesanan dari keranjang (atomik), membatalkan, kedaluwarsa otomatis       |
| `order-flow.ts`            | Alur pesanan: bukti bayar, konfirmasi/tolak pembayaran, pengiriman               |
| `order-status.ts`          | Mesin status pesanan: transisi yang sah & siapa boleh membatalkan                |
| `order-items.ts`           | Item pesanan beserta komponen paket                                              |
| `order-error.ts`           | Kelas galat aturan pesanan (dipisah agar tidak ada impor melingkar)              |
| `codes.ts`                 | Pembuat kode pesanan & kode pembelian                                            |
| `vouchers.ts`              | Voucher event: validasi, hitung diskon, penebusan                                |
| `personal-vouchers.ts`     | Voucher pribadi (selamat datang, dll.) dari aturan `voucher_rules`               |
| `voucher-rule-defaults.ts` | Aturan voucher pribadi bawaan (data murni; dipakai juga oleh skrip)              |
| `shipping.ts`              | Ongkos kirim (Biteship) dengan cadangan ongkir flat                              |
| `gateway-payments.ts`      | Pembayaran online: buat transaksi, terapkan status dari notifikasi, sinkronisasi |
| `midtrans.ts`              | Klien Midtrans (Snap + Status API) tanpa SDK                                     |
| `payment-simulator.ts`     | Payment gateway SIMULASI untuk demo/pengujian                                    |
| `settings.ts`              | Pengaturan toko (rekening bank, ongkir, dst.) di tabel `settings`                |
| `wilayah.ts`, `data/`      | Data wilayah Indonesia (`data/wilayah.json`, lisensi di `data/WILAYAH.md`)       |

**Notifikasi, laporan, dan infrastruktur**

| Berkas             | Fungsi                                                                                |
| ------------------ | ------------------------------------------------------------------------------------- |
| `notifications.ts` | Email/WhatsApp status pesanan (dikirim SETELAH transaksi commit)                      |
| `mail.ts`          | Pengirim email (Resend/Brevo/log)                                                     |
| `wa-gateway.ts`    | Pengirim WhatsApp otomatis (Fonnte/log)                                               |
| `wa-order.ts`      | Bentuk data pesanan/toko untuk pesan WhatsApp                                         |
| `reports.ts`       | Laporan penjualan untuk Owner (ringkasan, harian, item terjual, CSV)                  |
| `time.ts`          | Tanggal & rentang waktu WIB                                                           |
| `sql.ts`           | Pembantu SQL: pencarian `LIKE` aman & tak peka huruf/aksen, parameter halaman & harga |
| `config.ts`        | `envVar`: pembaca variabel lingkungan                                                 |
| `logger.ts`        | Log terstruktur (JSON di produksi), rahasia otomatis disamarkan                       |
| `error-report.ts`  | Pelaporan galat ke Sentry/GlitchTip tanpa SDK                                         |

#### `src/lib/schemas/`, `utils/`, `actions/`, `stores/`

| Folder     | Isi                                                                                                                                                                                                                                                                                                                                          |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemas/` | Zod per bidang: `address`, `auth`, `bundle`, `category`, `checkout`, `common`, `product`, `promo`, `purchase`, `settings`, `shipment`, `stock`, `voucher`, `voucher-rule`                                                                                                                                                                    |
| `utils/`   | `address` (format alamat), `bundle` (stok paket), `courier` (tautan lacak), `csv`, `format` (rupiah/tanggal), `image` (URL thumbnail), `promo` & `promo-price` (teks & harga promo), `relative-time`, `seo`, `sizes`, `slug`, `staff-nav` (menu staf), `voucher-options`, `wa-messages` (isi pesan WhatsApp), `whatsapp` (normalisasi nomor) |
| `actions/` | `form-enhance` (kirim form tanpa muat ulang), `hls` (video HLS), `reveal` (animasi muncul), `submit-guard` (cegah klik ganda)                                                                                                                                                                                                                |
| `stores/`  | `toast`, `promo-bar`, `navigation` (state `.svelte.ts` di peramban)                                                                                                                                                                                                                                                                          |

#### `src/lib/components/` — komponen tampilan

| Kelompok             | Komponen                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kerangka             | `Navbar`, `Footer`, `PageHeader`, `Breadcrumb`, `Seo`, `Toaster`, `PromoBar`, `StaffSidebar`, `StaffNavIcon`, `StaffProfile`                         |
| Katalog              | `ProductCard`, `ProductShelf`, `ProductGridSkeleton`, `ProductDetailSkeleton`, `SizePicker`, `StockBadge`, `Pagination`                              |
| Ulasan               | `ProductReviews`, `OrderReviewsSection`, `Stars`, `StarInput`                                                                                        |
| Form & input         | `AddressFields`, `FileInput`, `PasswordInput`, `Alert`, `EmptyState`, `TempPasswordCard`                                                             |
| Checkout & pesanan   | `ShippingPicker`, `PaymentMethodPicker`, `VoucherPicker`, `VoucherDropdown`, `OrderItemsSection`, `ShipmentPanel`, `StatusBadge`, `WhatsAppShortcut` |
| Admin                | `BundleForm`, `SizeEditor`, `PromoProductPicker`, `BarChart`                                                                                         |
| `home/`              | Bagian beranda: `HeroTrain`, `FeaturedAndCategories`, `LatestProducts`, `PromoShowcase`, `BundleShowcase`, `ModelAlbum`, `StoreContact`              |
| `logo-metal-path.ts` | Data path SVG logo                                                                                                                                   |

#### `src/routes/` — halaman dan endpoint (satu folder = satu URL)

Setiap folder umumnya berisi `+page.svelte` (tampilan) dan `+page.server.ts` (`load` = ambil data, `actions` = terima form).
`+server.ts` = endpoint tanpa tampilan; `+layout.*` = kerangka pembungkus; `[x]` = bagian URL dinamis.

| Rute                                                       | Fungsi                                                                                                 |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `+layout.svelte/.server.ts`, `layout.css`, `+error.svelte` | Kerangka semua halaman, data umum (jumlah keranjang, info toko), gaya global (Tailwind), halaman galat |
| `+page.*` (akar)                                           | Beranda                                                                                                |
| `produk/`, `produk/[slug]/`                                | Katalog dan detail produk (+ ulasan, favorit, "kabari stok")                                           |
| `bundling/`, `bundling/[slug]/`                            | Katalog dan detail paket bundling                                                                      |
| `keranjang/`, `checkout/`                                  | Keranjang dan checkout                                                                                 |
| `pesanan/`, `pesanan/[kode]/`                              | Riwayat dan detail pesanan pelanggan (bukti bayar, batal, ulasan)                                      |
| `favorit/`                                                 | Daftar favorit                                                                                         |
| `profil/`, `profil/sesi/`, `profil/voucher/`               | Profil & alamat, sesi login aktif, voucher milik pelanggan                                             |
| `login/`, `register/`, `logout/`                           | Masuk, daftar, keluar pelanggan                                                                        |
| `lupa-password/`, `reset-password/[token]/`                | Lupa dan reset password lewat email                                                                    |
| `staff/login/`, `staff/logout/`                            | Pintu masuk dan keluar terpisah untuk staf (Admin/Owner)                                               |
| `simulasi-bayar/[token]/`                                  | Halaman pembayaran simulasi (demo tanpa Midtrans)                                                      |
| `kebijakan-privasi/`                                       | Halaman statis kebijakan privasi                                                                       |
| `admin/` (+ `layout`)                                      | Portal Admin: dasbor                                                                                   |
| `admin/produk/` (`baru`, `[id]/edit`), `kategori/`         | Kelola produk (termasuk ukuran & gambar) dan kategori                                                  |
| `admin/bundling/` (`baru`, `[id]/edit`)                    | Kelola paket bundling                                                                                  |
| `admin/pesanan/` (`[kode]`, `[kode]/cetak`)                | Daftar pesanan, detail (konfirmasi bayar, kirim), cetak                                                |
| `admin/stok/`, `admin/pembelian/` (`baru`, `[id]`)         | Stok & penyesuaian, pembelian dari pemasok                                                             |
| `admin/promo/`, `admin/voucher/`, `admin/voucher-pribadi/` | Promo produk, voucher event, aturan voucher pribadi                                                    |
| `admin/ulasan/`, `admin/pelanggan/` (`[id]`)               | Moderasi ulasan, kelola pelanggan                                                                      |
| `admin/pengaturan/`, `admin/profil/`                       | Pengaturan toko (bank, ongkir, kontak), profil admin                                                   |
| `owner/` (+ `layout`)                                      | Portal Owner: dasbor                                                                                   |
| `owner/laporan/` (+ `export/`), `owner/aktivitas/`         | Laporan penjualan (+ ekspor CSV), log aktivitas staf                                                   |
| `owner/stok/`, `owner/profil/`                             | Ringkasan stok, profil owner                                                                           |
| `api/health/`                                              | Pemeriksaan kesehatan (untuk UptimeRobot dll.)                                                         |
| `api/client-error/`                                        | Menerima galat dari peramban                                                                           |
| `api/midtrans/notification/`                               | Webhook notifikasi pembayaran Midtrans                                                                 |
| `api/ongkir/`, `api/voucher/` (`pilihan/`), `api/wilayah/` | Ongkir, voucher di checkout, dropdown wilayah                                                          |
| `internal/maintenance/`                                    | Pemeliharaan berkala (dipanggil cron dengan `CRON_SECRET`)                                             |
| `uploads/[...path]/`                                       | Menyajikan berkas dari folder `uploads/`                                                               |
| `robots.txt/`, `sitemap.xml/`                              | Berkas untuk mesin pencari                                                                             |

### `tests/` — semua tes

Tes sengaja dipisahkan dari `src/` dan dikelompokkan menurut jenisnya. Isi `unit/` dan `integration/` mengikuti
struktur sumber (`server/`, `utils/`, `routes/…`) agar mudah dicari. Impor memakai alias `#lib/…`.

| Folder         | Isi                                                                                                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unit/`        | Logika murni tanpa database (`server/`, `utils/`, `schemas/`, `stores/`, `actions/`) + `deploy/backup.test.ts` (menguji skrip backup/restore; butuh server MySQL dan `MYSQL_BIN_DIR` bila `mysqldump` tidak ada di PATH, kalau tidak sebagian besar dilewati) |
| `component/`   | Tes komponen Svelte di DOM tiruan (`*.svelte.test.ts`, happy-dom)                                                                                                                                                                                             |
| `integration/` | Tes yang memakai **MySQL sungguhan** (`*.int.test.ts`): `server/` (domain) dan `routes/` (halaman & endpoint)                                                                                                                                                 |
| `setup/`       | `global-setup.ts` (membuat database sementara `downshit_t_<pid>_*` dari migrasi, menghapusnya di akhir), `setup.ts` (mock env agar tes tidak menyentuh database asli), `mysql.ts` (pembuat database terisolasi per berkas: `cloneTestDb()`)                   |
| `helpers/`     | `orders.fixture.ts` (data siap pakai untuk tes pesanan), `synthetic.ts` + `gen-synthetic.ts` (generator pesanan sintetis; CLI `npm run db:synthetic` hanya mau menulis ke database `downshit_t_*`)                                                            |

### `e2e/` — tes end-to-end

Paket npm sendiri. `playwright.config.ts` (konfigurasi), `global-setup.ts` (build, membuat database MySQL sementara,
migrasi, seed, menjalankan server) dan `global-teardown.ts` (mematikan server, menghapus database), `env.ts` (variabel
bersama), `seed-e2e.ts` (data awal tes), `tests/*.spec.ts` (skenario: akun, checkout transfer, checkout online,
voucher otomatis, voucher pribadi) dan `tests/helpers.ts`.

### `drizzle/` — migrasi database

| Berkas                   | Fungsi                                                                                       |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `0000_baseline.sql`      | Migrasi dasar MySQL (seluruh skema). Migrasi baru dibuat `npm run db:generate` dan di-commit |
| `0001_product_sales.sql` | Tabel `product_sales`: cache jumlah terjual per produk (lihat `recommendations.ts`)          |
| `meta/_journal.json`     | Daftar migrasi yang dikenal `drizzle-kit`                                                    |
| `meta/*_snapshot.json`   | Cuplikan skema per migrasi untuk membandingkan perubahan berikutnya                          |

### `scripts/` — skrip CLI (dijalankan dengan `tsx`)

| Berkas               | Perintah                    | Fungsi                                                                                                                                 |
| -------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `_db.ts`             | —                           | Koneksi MySQL bersama untuk semua skrip (`openDb`, SQL mentah, transaksi)                                                              |
| `migrate.ts`         | `npm run db:migrate`        | Menerapkan migrasi ke database `DATABASE_URL`                                                                                          |
| `seed.ts`            | `npm run db:seed`           | Pengaturan toko, akun awal (owner, admin, konsumen), aturan voucher pribadi, 4 kategori; di luar produksi juga 5 produk + paket contoh |
| `seed-produk.ts`     | `npm run db:seed-produk`    | Produk contoh                                                                                                                          |
| `seed-ukuran.ts`     | `npm run db:seed-ukuran`    | Memberi ukuran pada produk contoh                                                                                                      |
| `seed-demo.ts`       | `npm run db:seed-demo`      | Simulasi data demo besar (pelanggan, pesanan, ulasan, voucher)                                                                         |
| `seed-riwayat.ts`    | `npm run db:seed-riwayat`   | Riwayat penjualan panjang untuk uji laporan                                                                                            |
| `reset-password.ts`  | `npm run db:reset-password` | Reset password satu akun dari terminal                                                                                                 |
| `build-wilayah.ts`   | —                           | Membuat ulang `data/wilayah.json` dari paket `idn-area-data`                                                                           |
| `sqlite-to-mysql.ts` | `npm run db:copy-sqlite`    | Menyalin SELURUH data dari SQLite lama ke MySQL dan memverifikasinya                                                                   |

### `deploy/` — produksi

| Berkas / folder            | Fungsi                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `env.production.example`   | Contoh `.env` produksi                                                                      |
| `nginx/downshit.conf`      | Reverse proxy Nginx + HTTPS                                                                 |
| `systemd/downshit.service` | Menjalankan aplikasi sebagai layanan systemd                                                |
| `pm2/ecosystem.config.cjs` | Alternatif: menjalankan dengan PM2                                                          |
| `docker/`                  | `Dockerfile`, `docker-compose.prod.yml` (aplikasi + MySQL), `.dockerignore.example`         |
| `cron/downshit.cron`       | Jadwal: pemeliharaan 15 menit, backup harian, uji restore bulanan                           |
| `scripts/_common.sh`       | Fungsi bersama skrip (baca `.env`, koneksi MySQL, pemeriksaan collation)                    |
| `scripts/deploy.sh`        | Rilis: build → backup → migrasi → ganti symlink → restart → health check (gagal = rollback) |
| `scripts/backup.sh`        | Backup `mysqldump` + folder `uploads/`, retensi 14 hari                                     |
| `scripts/restore.sh`       | Memulihkan database (dan `uploads/`) dari arsip backup                                      |
| `scripts/restore-test.sh`  | Menguji bahwa backup benar-benar bisa dipulihkan (ke database sementara)                    |
| `scripts/offsite.sh`       | Menyalin backup ke penyimpanan di luar server (rclone)                                      |
| `scripts/maintenance.sh`   | Memanggil `/internal/maintenance` (dipasang di cron)                                        |
| `scripts/healthcheck.sh`   | Menunggu `/api/health` sehat setelah deploy                                                 |

### Lainnya

| Folder                          | Fungsi                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------- |
| `static/`                       | Ikon dan favicon publik (`favicon.*`, `apple-touch-icon.png`, `icon-192/512.png`) |
| `docs/STRUKTUR-MVC.md`          | Peta MVC dan alur satu halaman                                                    |
| `docs/PINDAH-PERANGKAT.md`      | Langkah membuka/memindahkan sistem ke perangkat lain                              |
| `docs/pembayaran-online.md`     | Panduan integrasi Midtrans                                                        |
| `docs/PENGEMBANGAN-NOV-2026.md` | Catatan pengembangan                                                              |
| `docs/lampiran/`                | Skema SQL untuk lampiran (dibuat `npm run db:schema-sql`)                         |

## Dokumentasi

| Berkas                          | Isi                                                                 |
| ------------------------------- | ------------------------------------------------------------------- |
| `docs/STRUKTUR-MVC.md`          | Peta folder dalam kerangka Model–View–Controller + alur satu fitur  |
| `docs/PENGEMBANGAN-NOV-2026.md` | Ringkasan pengembangan terbaru, pelajaran, dan kebutuhan akun/kunci |
| `docs/pembayaran-online.md`     | Midtrans & simulator pembayaran                                     |
| `docs/lampiran/`                | Skema SQL untuk lampiran skripsi                                    |
| `../plan/`                      | PRD, perancangan, test case, deployment (`12-deployment.md`)        |

## Catatan operasional

- **Rate limit** disimpan di tabel `rate_hits` (jendela geser, atomik) sehingga tahan restart dan dibagi antar
  proses yang memakai database yang sama; login memakai tabel `login_attempts`.
- **Migrasi database**: ubah `schema.ts` → `npm run db:generate` → commit folder `drizzle/`. `deploy.sh` dan image
  Docker menjalankan `db:migrate` otomatis (setelah backup). CI gagal bila skema berubah tanpa migrasi.
- **Pemantauan**: `GET /api/health` (200 ok/degraded, 503 down; `degraded` = cron pemeliharaan macet > 2 jam) untuk
  UptimeRobot/Better Stack; `HEARTBEAT_URL`/`BACKUP_HEARTBEAT_URL` (healthchecks.io) memberi alarm bila cron berhenti;
  galat server & peramban masuk ke Sentry bila `SENTRY_DSN` diisi; log JSON di produksi (`LOG_FORMAT=json`).
- **Backup di luar server**: isi `OFFSITE_RCLONE_REMOTE` (remote rclone, sebaiknya `crypt`); `backup.sh` mengunggah,
  memverifikasi ukuran berkas di tujuan, dan menerapkan retensi. Tanpa ini backup hanya ada di disk server.
- **Notifikasi**: email/WhatsApp dikirim SETELAH transaksi database commit (tidak pernah untuk transaksi yang
  di-rollback) dan kegagalan kirim tidak menggagalkan pesanan.
- **Di belakang proxy** (Nginx/Cloudflare) set `ADDRESS_HEADER` dan `XFF_DEPTH` agar IP klien benar.
- **Upload > 512 KB** butuh `BODY_SIZE_LIMIT=3M` di produksi (bawaan adapter-node 512 KB).
- Panduan deploy lengkap: `../plan/12-deployment.md` dan `deploy/`.

## Tes end-to-end (Playwright)

Folder `e2e/` berisi paket npm sendiri (agar `node_modules` aplikasi tidak tersentuh). Tes membangun aplikasi
produksi, membuat database MySQL sementara, menjalankan server dengan simulator pembayaran, lalu menguji
alur sungguhan di peramban: daftar → keranjang (centang sebagian) → alamat bertingkat → voucher → bayar → admin kirim
→ selesai → ulasan berfoto; transfer bank (bukti ditolak lalu dikonfirmasi); lupa password lewat email; banner promo.

```sh
cd e2e
npm install
npm run install:browser      # sekali: unduh Chromium (atau pakai Chrome terpasang: PW_CHANNEL=chrome npm test)
npm test                     # E2E_SKIP_BUILD=1 npm test  → pakai ulang build sebelumnya saat iterasi
```

CI (`.github/workflows/ci.yml`) menjalankan cek tipe, lint, seluruh tes, pemeriksaan migrasi, dan E2E pada tiap push/PR.
