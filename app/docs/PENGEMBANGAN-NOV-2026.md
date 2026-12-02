# Catatan Pengembangan — November 2026

Ringkasan penambahan setelah versi awal (SRS-F-001…014), dikelompokkan menurut tujuan. Semua fitur punya tes
otomatis; fitur yang bergantung layanan luar **mati secara bawaan** dan aplikasi tetap berjalan penuh tanpanya.

## 1. Keandalan & operasional

| Perubahan                                                                           | Lokasi utama                                                     | Catatan                                                                                     |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **CI** (cek tipe, lint, seluruh tes, pemeriksaan migrasi, E2E)                      | `.github/workflows/ci.yml`                                       | CI gagal bila `schema.ts` berubah tanpa file migrasi                                        |
| **Tes end-to-end** Playwright                                                       | `e2e/`                                                           | Build produksi + DB sementara + simulator pembayaran; paket npm sendiri                     |
| **Migrasi berversi** (menggantikan skrip `ALTER TABLE` manual)                      | `drizzle/`, `src/lib/server/db/migrator.ts`                      | DB lama disusul otomatis ke baseline (`legacy-catchup.ts`); dijalankan `deploy.sh` & Docker |
| **Pemantauan**: log JSON, Sentry/GlitchTip tanpa SDK, `/api/health`, heartbeat cron | `logger.ts`, `error-report.ts`, `api/health`, `api/client-error` | Rahasia otomatis disamarkan; dedupe 1×/menit & batas 30/menit                               |
| **Backup di luar server** (rclone) + verifikasi ukuran + retensi                    | `deploy/scripts/offsite.sh`, `backup.sh`                         | Heartbeat hanya bila backup & unggahan sukses                                               |
| **Rate limit dibagi antar-proses** (tabel `rate_hits`, atomik)                      | `rate-limit.ts`                                                  | Tahan restart                                                                               |

## 2. Pelanggan

| Fitur                                     | Ringkas                                                                                                                                                                                                                                                           |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pilih item untuk checkout**             | Kotak centang per item di keranjang; item tak dicentang tetap tersimpan (`cart_items.is_selected`)                                                                                                                                                                |
| **Alamat terstruktur**                    | Provinsi → kota/kab → kecamatan → desa (data resmi, 83 ribu desa, lokal) + kode pos + alamat detail; alamat default di profil, pilihan "pakai alamat profil / alamat baru" di checkout                                                                            |
| **Lupa password lewat email**             | Tautan sekali pakai 1 jam, hanya hash token disimpan, semua sesi lama dicabut, tidak membocorkan daftar akun                                                                                                                                                      |
| **Notifikasi pesanan** (email + WhatsApp) | Dikirim **setelah commit** (`afterCommit`), kegagalan kirim tidak menggagalkan pesanan                                                                                                                                                                            |
| **Ongkir per tujuan & berat**             | Biteship; harga selalu dihitung ulang di server; cadangan ongkir flat                                                                                                                                                                                             |
| **Voucher**                               | Persen/nominal, minimal belanja, batas potongan, kuota total & per pelanggan, periode; kuota atomik & kembali saat pesanan batal. Paket bundling & produk eksklusif (`products.voucher_eligible = 0`) tidak berhak; potongan dihitung dari subtotal produk berhak |
| **Banner promo di beranda**               | Voucher yang ditandai admin; tidak tampil bila jatah pelanggan itu habis                                                                                                                                                                                          |
| **Foto di ulasan**                        | Maks. 3 foto, di-encode ulang (EXIF dibuang), thumbnail, tampil publik                                                                                                                                                                                            |
| **"Kabari saya saat stok tersedia"**      | Dikirim job pemeliharaan (sekali per permintaan)                                                                                                                                                                                                                  |

## 3. Admin

Halaman **Voucher & promo** (status efektif, ringkasan, filter, pratinjau potongan, salin kode, tampil di beranda),
berat produk (untuk ongkir), kode pos asal & kurir di Pengaturan, moderasi ulasan berfoto, laporan dengan kolom
diskon (pendapatan = subtotal − diskon).

## 3b. Penyempurnaan UI/UX (Desember 2026)

Hasil telaah tampilan di peramban (desktop & HP): kartu stok dashboard admin kini menghitung produk dengan **ukuran**
habis/menipis; pintasan periode di laporan owner; bayangan tepi pada tabel yang bisa digeser; bayangan tipis di
bawah navbar beranda agar menu putih terbaca di atas foto terang; menu admin di HP menggulir ke menu aktif;
tamu melihat ukuran produk sebelum diminta masuk; tombol tampilkan/sembunyikan password
(`PasswordInput.svelte`); pemilih berkas berbahasa Indonesia (`FileInput.svelte`); penanda tahap & nomor bagian
di checkout; foto + nama barang di riwayat pesanan; tombol Hapus di daftar admin dibuat lebih tenang.

## 3c. Voucher pribadi (Desember 2026)

| Bagian         | Ringkas                                                                                                                                                                                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tabel          | `voucher_rules` (aturan) + kolom `owner_user_id`, `rule_id`, `milestone` di `vouchers`; indeks unik (aturan, pemilik, tahap) menjamin satu pencapaian tidak pernah menerbitkan dua voucher                                                                                                    |
| Selamat datang | Diklaim sendiri oleh pengguna baru (belum punya pesanan yang berjalan/selesai) lewat `/profil/voucher`; klaim kedua/bersamaan tidak menerbitkan voucher kedua                                                                                                                                 |
| Pencapaian     | Berdasarkan **total uang yang dibelanjakan** (subtotal − diskon, tanpa ongkir, pesanan selesai). Diterbitkan di dalam transaksi `completeOrder` bila pesanan **melewati** target (tidak berlaku surut, jadi pelanggan lama tidak dibanjiri); kegagalan tidak membatalkan penyelesaian pesanan |
| Kepemilikan    | `checkVoucher` menolak voucher milik orang lain dengan pesan umum; pembatalan pesanan mengembalikan voucher                                                                                                                                                                                   |
| Banner & batas | Banner **hanya** memuat voucher event (umum); voucher pribadi/diklaim tidak pernah tampil di banner. Voucher event yang kuota/masa berlakunya habis hilang dari banner (masa berlaku juga hilang tanpa memuat ulang)                                                                          |
| Perbaikan      | Formulir voucher admin kini punya kotak "Tampilkan di banner beranda" (sebelumnya tidak ada, dan menyimpan ulang voucher selalu mematikan penanda banner)                                                                                                                                     |

## 3d. Voucher otomatis, gratis ongkir & Promo produk (Desember 2026)

| Bagian                 | Ringkas                                                                                                                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jenis voucher          | `vouchers.kind` = `discount` (diskon barang) atau `shipping` (potongan/gratis ongkir); `auto_apply` = muncul di dropdown & dipilihkan otomatis (migrasi 0011 mempertahankan perilaku lama)                                                                        |
| Satu fungsi, dua pakai | `planVouchers` (vouchers.ts) dipakai SAMA oleh pratinjau keranjang/checkout dan pembuatan pesanan: angka yang dilihat pelanggan = angka yang ditagih                                                                                                              |
| Aturan gabung          | Maks. 1 diskon (event ATAU pribadi) + 1 ongkir. Pribadi hanya lewat kode, tidak di dropdown/otomatis; event vs pribadi ditolak di server (`PERSONAL_VS_EVENT`) dan dikunci di UI                                                                                  |
| Pesanan                | `orders.shipping_discount` / `shipping_voucher_code`; total = subtotal − diskon + ongkir − diskon ongkir; `voucher_redemptions` unik per (pesanan, voucher); pembatalan mengembalikan semuanya                                                                    |
| Midtrans & laporan     | `item_details` = item − diskon + ongkir yang ditagihkan (= gross_amount); laporan: ongkir ditagihkan + subsidi voucher ongkir terpisah, kolom baru di CSV                                                                                                         |
| Promo produk           | Tabel `product_promos` (satu per produk); harga promo dikunci di pesanan; produk promo tidak ikut voucher diskon; isi bundling tak bisa dipromo (dua arah). Urut/filter harga katalog memakai harga promo (`effectivePriceSql`, dites sama dengan `promoPriceOf`) |

## 4. Struktur kode

- Query katalog publik dan daftar admin dipindah dari controller ke `lib/server/catalog.ts` dan `admin-lists.ts`.
- Halaman besar dipecah: `pesanan/[kode]` (786→573 baris), `checkout` (545→368), `produk/[slug]` (542→460), dengan
  komponen `OrderItemsSection`, `OrderReviewsSection`, `ShipmentPanel`, `ShippingPicker`, `VoucherPicker`,
  `ProductReviews` yang masing-masing punya tes komponen.
- Peta MVC: `docs/STRUKTUR-MVC.md`.

## 5. Data demo

`npm run db:seed-demo` — produk baru berfoto, bundling, pelanggan beralamat terstruktur, ±70 pesanan dengan seluruh
siklusnya (stok & mutasi disimulasikan kronologis), voucher berbagai status, ulasan berfoto, favorit, keranjang,
pengingat stok. Aditif, bercadangan, dan diperiksa asersi konsistensi (stok, mutasi, voucher, total).

## 6. Pelajaran penting

- **E2E menemukan bug yang lolos semua tes lain**: `pattern="[0-9]{5}"` pada kode pos di template Svelte — `{5}`
  dibaca sebagai ekspresi sehingga pola menjadi `[0-9]5` dan peramban menolak setiap kode pos. Sudah diperbaiki dan
  dikunci tes regresi. Tes yang tidak menjalankan peramban sungguhan tidak akan menangkap kelas bug ini.
- Penggantian teks otomatis yang diam-diam gagal (format berubah oleh Prettier) hampir meloloskan fitur yang tidak
  terpasang: semua perubahan struktural diverifikasi tes, bukan hanya "tidak ada galat".

## 7. Yang memerlukan akun/kunci Anda untuk aktif di produksi

| Fitur                 | Yang dibutuhkan                                                                              |
| --------------------- | -------------------------------------------------------------------------------------------- |
| Email                 | `MAIL_PROVIDER` + `MAIL_API_KEY` + `MAIL_FROM` (Resend/Brevo, domain pengirim terverifikasi) |
| WhatsApp otomatis     | `WA_PROVIDER=fonnte` + `WA_API_TOKEN`                                                        |
| Ongkir kurir          | `BITESHIP_API_KEY` + kode pos asal di Admin > Pengaturan                                     |
| Pelaporan galat       | `SENTRY_DSN`                                                                                 |
| Backup di luar server | remote rclone + `OFFSITE_RCLONE_REMOTE`                                                      |
| Alarm cron/backup     | `HEARTBEAT_URL`, `BACKUP_HEARTBEAT_URL` (healthchecks.io)                                    |
