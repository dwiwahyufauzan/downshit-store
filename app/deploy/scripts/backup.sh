#!/usr/bin/env bash
# Backup MySQL (dump logis konsisten walau aplikasi sedang menulis) + folder uploads. Retensi default 14 hari.
#   bash deploy/scripts/backup.sh
# Variabel (opsional): DOWNSHIT_BASE, ENV_FILE, DATABASE_URL (default: dari ENV_FILE), UPLOAD_DIR, BACKUP_DIR, KEEP_DAYS,
#   MYSQL_BIN_DIR (folder mysql/mysqldump bila tidak ada di PATH),
#   OFFSITE_RCLONE_REMOTE (salin juga ke luar server via rclone, lihat offsite.sh),
#   BACKUP_HEARTBEAT_URL (ping healthchecks.io HANYA bila backup + offsite sukses)
#
# Database = mysqldump --single-transaction (snapshot InnoDB konsisten tanpa mengunci tabel) --routines --triggers
# --default-character-set=utf8mb4 --set-gtid-purged=OFF, di-gzip. Kredensial lewat berkas opsi sementara (chmod 600),
# TIDAK pernah di argumen proses. Akun MySQL cukup: SELECT, SHOW VIEW, TRIGGER, LOCK TABLES pada database aplikasi.
# Arsip: db-<stempel>.sql.gz (+ uploads-<stempel>.tar.gz). Pulihkan dengan restore.sh.
set -euo pipefail
umask 077
# shellcheck source=_common.sh
. "$(dirname "$0")/_common.sh"

DATABASE_URL="${DATABASE_URL:-$(env_get DATABASE_URL)}"
UPLOAD_DIR="${UPLOAD_DIR:-$(env_get UPLOAD_DIR)}"
UPLOAD_DIR="${UPLOAD_DIR:-$BASE/shared/uploads}"
BACKUP_DIR="${BACKUP_DIR:-$DEFAULT_BACKUP_DIR}"
KEEP_DAYS="${KEEP_DAYS:-14}"

need gzip gzip
need tar tar
db_init
mkdir -p "$BACKUP_DIR"

STAMP=$(date +%Y%m%d-%H%M%S)
DB_OUT="$BACKUP_DIR/db-$STAMP.sql.gz"
UP_OUT="$BACKUP_DIR/uploads-$STAMP.tar.gz"
TMP="$BACKUP_DIR/.db-$STAMP.sql.gz.tmp"

cleanup() {
  rc=$?
  rm -f "$TMP"; db_cleanup
  if [ $rc -ne 0 ]; then rm -f "$DB_OUT" "$UP_OUT"; echo "[$(date '+%F %T')] BACKUP GAGAL (kode $rc)" >&2; fi
  exit $rc
}
trap cleanup EXIT

# 1) database: dump konsisten (gagal terhubung/izin kurang = berhenti di sini, tanpa arsip setengah jadi)
db_exists "$DB_NAME" || die "database '$DB_NAME' tidak ditemukan/tidak dapat diakses di $DB_HOST:$DB_PORT"
dbdump_gz "$DB_NAME" "$TMP"
check_dump_archive "$TMP"
[ "$(fsize "$TMP")" -gt 512 ] || die "arsip database terlalu kecil"
mv "$TMP" "$DB_OUT"

# 2) gambar produk & bukti bayar
if [ -d "$UPLOAD_DIR" ]; then
  tar -czf "$UP_OUT" -C "$(dirname "$UPLOAD_DIR")" "$(basename "$UPLOAD_DIR")"
  tar -tzf "$UP_OUT" > /dev/null
  chmod 600 "$UP_OUT"
else
  log "peringatan: folder uploads tidak ada ($UPLOAD_DIR); arsip uploads dilewati"
  UP_OUT=""
fi
chmod 600 "$DB_OUT"

# 3) retensi
find "$BACKUP_DIR" -type f \( -name 'db-*.sql.gz' -o -name 'uploads-*.tar.gz' -o -name 'pre-restore-*.sql.gz' \) -mtime +"$KEEP_DAYS" -delete

trap - EXIT
db_cleanup

# 4) salinan di luar server (disk server rusak/hilang = semua backup lokal ikut hilang)
OFFSITE="${OFFSITE_RCLONE_REMOTE:-$(env_get OFFSITE_RCLONE_REMOTE)}"
if [ -n "$OFFSITE" ]; then
  # gagal di sini = skrip keluar non-nol (cron mencatat & heartbeat TIDAK terkirim); backup lokal tetap tersimpan
  bash "$(dirname "$0")/offsite.sh" "$DB_OUT" ${UP_OUT:+"$UP_OUT"}
else
  log "peringatan: OFFSITE_RCLONE_REMOTE kosong; backup HANYA ada di server ini"
fi

BEAT="${BACKUP_HEARTBEAT_URL:-$(env_get BACKUP_HEARTBEAT_URL)}"
if [ -n "$BEAT" ]; then
  curl -fsS -m 10 --retry 3 -o /dev/null "$BEAT" || log "peringatan: heartbeat backup gagal dikirim"
fi

echo "[$(date '+%F %T')] OK  $(basename "$DB_OUT") ($(du -h "$DB_OUT" | cut -f1))  ${UP_OUT:+$(basename "$UP_OUT") ($(du -h "$UP_OUT" | cut -f1))}"
