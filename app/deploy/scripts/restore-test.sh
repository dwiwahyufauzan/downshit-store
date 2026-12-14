#!/usr/bin/env bash
# Uji restore (WAJIB sekali sebelum go-live, lalu tiap bulan): pulihkan backup TERBARU ke database SEMENTARA
# dan bandingkan dengan database sumber. TIDAK menyentuh database produksi; database sementara dihapus lagi di akhir.
#   bash deploy/scripts/restore-test.sh [db-*.sql.gz]
# Hasil: tabel perbandingan jumlah baris, collation tabel, sampel UTF-8, waktu restore (RTO).
# Keluar dengan kode != 0 bila ada ketidakcocokan. Bila aplikasi sedang aktif dan ada transaksi baru sejak
# backup, jumlah baris boleh berbeda: jalankan dengan ALLOW_DIFF=1 dan catat selisihnya.
# Variabel: DOWNSHIT_BASE, ENV_FILE, DATABASE_URL, BACKUP_DIR, MYSQL_BIN_DIR, ALLOW_DIFF,
#   RESTORE_TEST_DB (nama database sementara; default <nama_db>_t_restore_<pid>)
# Akun MySQL harus boleh CREATE/DROP database sementara itu (mis. GRANT ALL ON `downshit\_t\_%`.* TO 'downshit'@...).
set -euo pipefail
# shellcheck source=_common.sh
. "$(dirname "$0")/_common.sh"

DATABASE_URL="${DATABASE_URL:-$(env_get DATABASE_URL)}"
BACKUP_DIR="${BACKUP_DIR:-$DEFAULT_BACKUP_DIR}"
need gzip gzip
db_init

LATEST="${1:-$(ls -1t "$BACKUP_DIR"/db-*.sql.gz 2>/dev/null | head -1 || true)}"
[ -n "$LATEST" ] && [ -f "$LATEST" ] || die "tidak ada arsip db-*.sql.gz di $BACKUP_DIR"
TMPDB="${RESTORE_TEST_DB:-${DB_NAME}_t_restore_$$}"
[ "$TMPDB" != "$DB_NAME" ] || die "RESTORE_TEST_DB tidak boleh sama dengan database aplikasi ($DB_NAME)"
[[ "$TMPDB" =~ ^[A-Za-z0-9_-]+$ ]] || die "nama RESTORE_TEST_DB tidak valid: $TMPDB"
db_exists "$TMPDB" && die "database sementara '$TMPDB' sudah ada; hapus manual atau pilih RESTORE_TEST_DB lain"
trap 'dbq "" "drop database if exists \`$TMPDB\`" >/dev/null 2>&1 || true; db_cleanup' EXIT

log "arsip uji: $LATEST  ->  database sementara $TMPDB"
check_dump_archive "$LATEST"
T0=$(date +%s)
dbq "" "create database \`$TMPDB\` character set utf8mb4 collate $DB_COLLATION" \
  || die "tidak bisa membuat database sementara '$TMPDB' (hak CREATE kurang? set RESTORE_TEST_DB ke nama yang diizinkan)"
gzip -dc "$LATEST" | dbload "$TMPDB"
SECS=$(( $(date +%s) - T0 ))

FAIL=0
echo "jumlah tabel         : $(db_table_count "$TMPDB") (sumber: $(db_table_count "$DB_NAME"))"
BAD=$(db_bad_collation "$TMPDB")
echo "tabel bukan $DB_COLLATION: $BAD"; [ "$BAD" = "0" ] || FAIL=1

printf '\n%-24s %12s %12s  %s\n' tabel sumber restore hasil
for t in $CORE_TABLES; do
  a=$(dbq "$DB_NAME" "select count(*) from \`$t\`" 2>/dev/null || echo "?")
  b=$(dbq "$TMPDB" "select count(*) from \`$t\`" 2>/dev/null || echo "?")
  if [ "$a" = "$b" ] && [ "$b" != "?" ]; then r=OK; else r=BEDA; [ "${ALLOW_DIFF:-0}" = 1 ] && [ "$b" != "?" ] || FAIL=1; fi
  printf '%-24s %12s %12s  %s\n' "$t" "$a" "$b" "$r"
done

echo; echo "sampel produk (periksa UTF-8):"; dbq "$TMPDB" "select name from products order by id limit 3" || FAIL=1
UP=$(ls -1t "$BACKUP_DIR"/uploads-*.tar.gz 2>/dev/null | head -1 || true)
if [ -n "$UP" ]; then tar -tzf "$UP" > /dev/null && echo "arsip uploads terbuka   : $(basename "$UP") ($(tar -tzf "$UP" | wc -l | tr -d ' ') entri)"; fi
echo; echo "waktu restore (RTO)  : ${SECS} detik   (target PRD < 2 jam)"
if [ $FAIL = 0 ]; then log "UJI RESTORE LULUS"; else log "UJI RESTORE GAGAL"; exit 1; fi
