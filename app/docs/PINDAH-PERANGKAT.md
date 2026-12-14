# Membuka Downshit Store di Perangkat Lain

Ada dua kebutuhan yang berbeda. Pilih yang sesuai:

- **Bagian A — hanya ingin MEMBUKA** sistem yang sedang jalan di komputer ini dari HP/laptop lain (cukup browser).
- **Bagian B — ingin MEMINDAHKAN / menjalankan** sistem di komputer lain (pasang ulang lengkap dengan data).

---

## Apa yang TIDAK ikut Git (penting dipahami dulu)

`git clone` hanya membawa kode. Empat hal berikut **tidak ikut** dan harus dipindahkan sendiri:

| Yang tertinggal        | Berisi                                              | Cara membawanya                               |
| ---------------------- | --------------------------------------------------- | --------------------------------------------- |
| `.env`                 | Password database, `CRON_SECRET`, kunci API         | Salin manual lewat jalur aman (Bagian B, 2.3) |
| **Isi database MySQL** | Pengguna, produk, pesanan, dst.                     | `npm run ops:backup` lalu `restore.sh`        |
| Folder `uploads/`      | Gambar produk, bukti bayar                          | Ikut di arsip backup                          |
| `downshit.db` (SQLite) | Data lama sebelum migrasi (sumber `db:copy-sqlite`) | Tidak perlu dibawa bila data sudah di MySQL   |

> **Data pelanggan bersifat pribadi.** Jangan pernah meng-commit `.env`, arsip backup, atau `uploads/` ke GitHub.

---

## Bagian A — Membuka dari perangkat lain di jaringan yang sama (Wi-Fi/LAN)

Komputer ini tetap menjadi server; perangkat lain hanya memakai browser.

1. Pastikan MySQL menyala: `~/mysql-downshit/start.sh`
2. Cari alamat IP komputer ini (macOS): `ipconfig getifaddr en0` — misalnya `192.168.1.20`.
3. Di `app/.env` tambahkan (ganti IP-nya):
   ```
   ORIGIN="http://192.168.1.20:5173"
   CSRF_TRUSTED_ORIGINS="http://192.168.1.20:5173"
   ```
   Tanpa ini, **semua form (login, checkout) ditolak** karena asal permintaannya berbeda.
4. Jalankan server agar menerima koneksi dari jaringan:
   ```sh
   cd app
   npm run dev -- --host
   ```
5. Di perangkat lain buka `http://192.168.1.20:5173`.

Catatan:

- Komputer ini harus tetap menyala, dan MySQL tetap hanya mendengar di `127.0.0.1` (jangan dibuka ke jaringan).
- Firewall macOS bisa menanyakan izin untuk `node`; pilih **Allow**.
- Untuk akses dari luar jaringan (internet) pakai tunnel, mis. Cloudflare Tunnel (folder `cloudflared/` dan `deploy/` sudah menyiapkannya). Jangan membuka port router langsung.

---

## Bagian B — Memindahkan sistem ke komputer lain

### 1. Di komputer LAMA (sumber)

**1.1 Rapikan dan simpan kode** (setelah tes migrasi selesai dan Anda puas):

```sh
cd /Users/pzn/downshit-store
git status                      # pastikan tidak ada yang tertinggal
git add -A && git commit -m "feat: migrasi database ke MySQL"
git push -u origin fitur/migrasi-mysql
```

> Perubahan migrasi MySQL saat ini masih **belum di-commit**. Tanpa langkah ini, komputer baru hanya mendapat kode SQLite lama.

**1.2 Buat backup database + uploads** (satu arsip untuk keduanya):

```sh
cd app
MYSQL_BIN_DIR="$HOME/mysql-downshit/server/bin" npm run ops:backup
ls backups/        # hasil: db-YYYYMMDD-HHMMSS.sql.gz dan uploads-YYYYMMDD-HHMMSS.tar.gz
```

(`MYSQL_BIN_DIR` hanya perlu bila `mysqldump` tidak ada di PATH, seperti pada instalasi di `~/mysql-downshit`.)

**1.3 Kumpulkan tiga berkas** untuk dibawa: `db-*.sql.gz`, `uploads-*.tar.gz`, dan `.env`.
Pindahkan lewat flashdisk, AirDrop, atau `scp` — **bukan** lewat Git atau chat publik.

### 2. Di komputer BARU

**2.1 Pasang prasyarat**

| Perangkat lunak | Versi                        | Catatan                                                      |
| --------------- | ---------------------------- | ------------------------------------------------------------ |
| Node.js         | 24.x (dikembangkan di 24.19) | <https://nodejs.org> atau `nvm install 24`                   |
| Git             | terbaru                      |                                                              |
| MySQL           | **8.4 LTS** (8.0+ juga bisa) | lihat 2.2                                                    |
| bash            | —                            | macOS/Linux sudah ada. **Windows: pakai WSL2** (skrip `.sh`) |

**2.2 Pasang MySQL 8.4** (pilih satu)

- **macOS + Homebrew:** `brew install mysql@8.4 && brew services start mysql@8.4`
- **macOS tanpa Homebrew:** unduh arsip `.tar.gz` dari <https://dev.mysql.com/downloads/mysql/> (pilih _macOS_ sesuai chip: `arm64` untuk Apple Silicon, `x86_64` untuk Intel), ekstrak, lalu `mysqld --initialize-insecure` dan jalankan `mysqld`.
- **Ubuntu/Debian:** `sudo apt install mysql-server`
- **Docker:** `docker run -d --name mysql -p 127.0.0.1:3306:3306 -e MYSQL_ALLOW_EMPTY_PASSWORD=yes mysql:8.4`

**2.3 Buat database dan akun** (jalankan sebagai root MySQL; ganti `GANTI_PASSWORD`):

```sql
CREATE DATABASE downshit CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_cs;
CREATE USER 'downshit'@'127.0.0.1' IDENTIFIED BY 'GANTI_PASSWORD';
CREATE USER 'downshit'@'localhost'  IDENTIFIED BY 'GANTI_PASSWORD';
GRANT ALL ON downshit.*          TO 'downshit'@'127.0.0.1', 'downshit'@'localhost';
-- hanya bila ingin menjalankan tes (tes membuat/menghapus database sementara):
GRANT ALL ON `downshit\_t\_%`.*  TO 'downshit'@'127.0.0.1', 'downshit'@'localhost';
```

> Collation **`utf8mb4_0900_as_cs`** wajib (peka huruf besar-kecil, untuk kode voucher, email, slug). `restore.sh` dan migrasi akan menolak/memperbaiki bila berbeda.

**2.4 Ambil kode**

```sh
git clone https://github.com/dwiwahyufauzan/downshit-store.git
cd downshit-store
git checkout fitur/migrasi-mysql      # atau main bila sudah di-merge
cd app
npm ci
```

**2.5 Pasang `.env`**

Salin `.env` dari komputer lama ke folder `app/`, lalu **sesuaikan**:

- `DATABASE_URL="mysql://downshit:GANTI_PASSWORD@127.0.0.1:3306/downshit"` (password sama dengan langkah 2.3; karakter khusus ditulis persen, mis. `@` menjadi `%40`)
- `ORIGIN="http://localhost:5173"` (atau alamat sebenarnya di perangkat ini)
- `UPLOAD_DIR="./uploads"`

Tanpa `.env` lama: `cp .env.example .env`, isi `DATABASE_URL` dan `CRON_SECRET` (`openssl rand -hex 32`).

**2.6 Pulihkan data**

Letakkan `db-*.sql.gz` dan `uploads-*.tar.gz` di folder `app/backups/`, lalu:

```sh
# MYSQL_BIN_DIR hanya bila mysql/mysqldump tidak ada di PATH
bash deploy/scripts/restore.sh backups/db-XXXX.sql.gz backups/uploads-XXXX.tar.gz --yes
npm run db:migrate        # menyusulkan skema bila arsip dari versi lebih lama
```

Alternatif tanpa skrip (hanya database):

```sh
gunzip -c backups/db-XXXX.sql.gz | mysql -udownshit -p downshit
```

Memulai dari database **kosong** (toko baru, tanpa data lama):

```sh
npm run db:migrate
npm run db:seed    # akun owner/admin awal (lihat SEED_* di .env; mode produksi: tambahkan SEED_ALLOW_PROD=true)
```

**2.7 Jalankan dan periksa**

```sh
npm run dev                         # pengembangan: http://localhost:5173
# atau produksi:
npm run build && npm start          # membaca .env lewat node --env-file
```

Cek cepat:

- Buka `http://localhost:5173/api/health` — harus `ok`.
- Login sebagai owner/admin, buka daftar produk dan pesanan; jumlahnya harus sama dengan komputer lama.
- Gambar produk tampil (bukti `uploads/` ikut terpulihkan).
- (Opsional) `npm run test:all` untuk memastikan semuanya lulus di perangkat baru.

---

## Masalah umum

| Gejala                                                   | Penyebab / solusi                                                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `ECONNREFUSED 127.0.0.1:3306`                            | MySQL belum menyala. Jalankan servernya (`brew services start ...`, `start.sh`, atau `docker start mysql`). |
| `Access denied for user 'downshit'`                      | Password di `.env` tidak sama dengan yang dibuat di 2.3, atau `@` belum ditulis `%40`.                      |
| Form/login ditolak ("Cross-site POST form submissions…") | `ORIGIN` / `CSRF_TRUSTED_ORIGINS` tidak sama persis dengan alamat di browser (Bagian A, langkah 3).         |
| `restore.sh`: `bukan utf8mb4_0900_as_cs`                 | Database dibuat dengan collation lain. `DROP DATABASE` lalu buat ulang seperti 2.3.                         |
| Gambar produk 404                                        | `uploads/` belum dipulihkan atau `UPLOAD_DIR` salah.                                                        |
| `mysqldump`/`mysql` tidak ditemukan                      | Set `MYSQL_BIN_DIR` ke folder `bin` MySQL, atau tambahkan ke `PATH`.                                        |
| Tes gagal membuat database                               | Akun belum diberi hak atas `downshit\_t\_%` (baris terakhir di 2.3).                                        |

Panduan produksi/server lengkap: `deploy/` dan `../plan/12-deployment.md`.
