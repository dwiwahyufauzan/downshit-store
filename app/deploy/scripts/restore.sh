#!/usr/bin/env bash
# Pulihkan database (dan opsional uploads) dari arsip backup.sh ke database di DATABASE_URL.
#   bash deploy/scripts/restore.sh <db-YYYYMMDD-HHMMSS.sql.gz> [uploads-YYYYMMDD-HHMMSS.tar.gz] [--yes]
#
# HENTIKAN aplikasi dulu (sudo systemctl stop downshit). Skrip menolak jalan tanpa --yes.
# Seluruh tabel di database tujuan DIHAPUS lalu dimuat ulang dari dump (database & penggunanya tidak disentuh;
# cukup hak tabel, tanpa DROP DATABASE). Kondisi sebelumnya disimpan dulu sebagai pre-restore-<stempel>.sql.gz.
# Variabel: DOWNSHIT_BASE, ENV_FILE, DATABASE_URL (default: dari ENV_FILE), UPLOAD_DIR, BACKUP_DIR, MYSQL_BIN_DIR
# Akun MySQL butuh hak penuh atas database tujuan (CREATE, DROP, INSERT, ...). Bila database belum ada, skrip mencoba
# membuatnya (utf8mb4, utf8mb4_0900_as_cs); bila akun tidak berhak, buat dulu secara manual (lihat README).
# Setelah restore dari backup lama, jalankan `npm run db:migrate` agar skema menyusul versi aplikasi terbaru.
set -euo pipefail
umask 077
# shellcheck source=_common.sh
. "$(dirname "$0")/_common.sh"

YES=0; ARGS=()
for a in "$@"; do if [ "$a" = "--yes" ]; then YES=1; else ARGS+=("$a"); fi; done
DB_ARCHIVE="${ARGS[0]:-}"; UP_ARCHIVE="${ARGS[1]:-}"
[ -n "$DB_ARCHIVE" ] || die "pemakaian: restore.sh <db-*.sql.gz> [uploads-*.tar.gz] --yes"
[ -f "$DB_ARCHIVE" ] || die "arsip tidak ditemukan: $DB_ARCHIVE"
[ -z "$UP_ARCHIVE" ] || [ -f "$UP_ARCHIVE" ] || die "arsip uploads tidak ditemukan: $UP_ARCHIVE"

DATABASE_URL="${DATABASE_URL:-$(env_get DATABASE_URL)}"
UPLOAD_DIR="${UPLOAD_DIR:-$(env_get UPLOAD_DIR)}"
UPLOAD_DIR="${UPLOAD_DIR:-$BASE/shared/uploads}"
BACKUP_DIR="${BACKUP_DIR:-$DEFAULT_BACKUP_DIR}"
need gzip gzip
db_init
trap db_cleanup EXIT

[ "$YES" = 1 ] || die "ini MENIMPA seluruh isi database '$DB_NAME' di $DB_HOST:$DB_PORT. Pastikan aplikasi sudah dihentikan, lalu ulangi dengan --yes"

mkdir -p "$BACKUP_DIR"
STAMP=$(date +%Y%m%d-%H%M%S)
START=$(date +%s)

# 1) validasi arsip SEBELUM menyentuh database yang berjalan
check_dump_archive "$DB_ARCHIVE"

# 2) pastikan database ada; amankan kondisi sekarang (jaga-jaga)
if ! db_exists "$DB_NAME"; then
  log "database '$DB_NAME' belum ada -> membuat (utf8mb4, $DB_COLLATION)"
  dbq "" "create database \`$DB_NAME\` character set utf8mb4 collate $DB_COLLATION" \
    || die "tidak bisa membuat database '$DB_NAME'; buat manual lalu ulangi (lihat README)"
elif [ "$(db_table_count "$DB_NAME")" != "0" ]; then
  SAFE="$BACKUP_DIR/pre-restore-$STAMP.sql.gz"
  dbdump_gz "$DB_NAME" "$SAFE" || { rm -f "$SAFE"; die "gagal menyimpan kondisi sekarang; database tidak diubah"; }
  chmod 600 "$SAFE"
  log "kondisi sebelum restore disimpan: $SAFE"
fi

# 3) kosongkan tabel lama lalu muat dump (dump memakai DROP TABLE IF EXISTS + CREATE TABLE per tabel)
db_drop_all_tables "$DB_NAME"
gzip -dc "$DB_ARCHIVE" | dbload "$DB_NAME"

# 4) uploads (opsional)
if [ -n "$UP_ARCHIVE" ]; then
  tar -xzf "$UP_ARCHIVE" -C "$(dirname "$UPLOAD_DIR")"
  log "uploads dipulihkan ke $UPLOAD_DIR"
fi

# 5) verifikasi
BAD=$(db_bad_collation "$DB_NAME")
[ "$BAD" = "0" ] || die "$BAD tabel BUKAN $DB_COLLATION setelah restore (arsip dari database ber-collation lain?)"
for t in $CORE_TABLES; do printf '%-24s %s\n' "$t" "$(dbq "$DB_NAME" "select count(*) from \`$t\`")"; done
log "RESTORE SELESAI dalam $(( $(date +%s) - START )) detik. Bila arsip lebih lama dari rilis aplikasi: npm run db:migrate. Cek kepemilikan berkas (chown -R downshit:downshit), lalu: sudo systemctl start downshit"
