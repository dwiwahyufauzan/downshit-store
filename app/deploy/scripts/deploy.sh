#!/usr/bin/env bash
# Rilis aplikasi tanpa downtime lama: build di folder rilis baru -> backup -> migrasi -> ganti symlink -> restart
# -> health check (gagal = rollback otomatis). Dijalankan sebagai user `downshit`.
#
#   REPO=git@github.com:USERNAME/downshit-store.git bash deploy.sh      # dari Git (source ada di folder app/)
#   SRC_DIR=/path/ke/app bash deploy.sh                                  # dari folder lokal (rsync)
#   SKIP_PRUNE=1 REPO=... bash deploy.sh                                 # rilis pertama: pertahankan devDependencies
#
# Struktur: $BASE/releases/<stempel>/  (satu build)   $BASE/current -> rilis aktif
#           $BASE/shared/{.env, uploads/, backups/}  (tidak ikut berganti)
# Database = server MySQL 8.4 terpisah (DATABASE_URL di .env). Database `downshit` (utf8mb4, utf8mb4_0900_as_cs) dan
# penggunanya HARUS sudah dibuat (lihat README app/ "Menyiapkan MySQL"); skema dibuat/diperbarui oleh db:migrate.
# Butuh klien mysql/mysqldump di server ini (apt install mysql-client; atau MYSQL_BIN_DIR) untuk cek & backup.
#
# Variabel (opsional): DOWNSHIT_BASE (/srv/downshit), BRANCH (main), KEEP_RELEASES (5), NPM_INSTALL_CMD ("npm ci"),
#   BUILD_CMD ("npm run build"), RESTART_CMD ("sudo systemctl restart downshit"), PORT (dari .env), MYSQL_BIN_DIR,
#   AFTER_FRESH_MIGRATE_CMD (dijalankan HANYA pada instal pertama, setelah skema dibuat dan sebelum aplikasi hidup)
set -euo pipefail
# shellcheck source=_common.sh
. "$(dirname "$0")/_common.sh"

REPO="${REPO:-}"; SRC_DIR="${SRC_DIR:-}"; BRANCH="${BRANCH:-main}"
SKIP_PRUNE="${SKIP_PRUNE:-0}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
NPM_INSTALL_CMD="${NPM_INSTALL_CMD:-npm ci}"
BUILD_CMD="${BUILD_CMD:-npm run build}"
RESTART_CMD="${RESTART_CMD:-sudo systemctl restart downshit}"
AFTER_FRESH_MIGRATE_CMD="${AFTER_FRESH_MIGRATE_CMD:-}"
[ -n "$REPO" ] || [ -n "$SRC_DIR" ] || die "isi REPO=<url git> atau SRC_DIR=<folder app/>"
[ -f "$ENV_FILE" ] || die "$ENV_FILE tidak ada (salin dari deploy/env.production.example, chmod 600)"

TS=$(date +%Y%m%d-%H%M%S)
REL="$BASE/releases/$TS"
mkdir -p "$BASE/releases" "$BASE/shared/uploads" "$BASE/shared/backups"
trap 'rc=$?; [ $rc -ne 0 ] && log "rilis $TS gagal (kode $rc); folder $REL dibiarkan untuk diagnosa"; exit $rc' EXIT

# 1) ambil source
if [ -n "$SRC_DIR" ]; then
  need rsync rsync
  mkdir -p "$REL"
  rsync -a --exclude node_modules --exclude .env --exclude build --exclude .svelte-kit \
        --exclude '*.db' --exclude '*.db-wal' --exclude '*.db-shm' --exclude 'tests/.tmp*' \
        --exclude uploads --exclude cloudflared "$SRC_DIR"/ "$REL"/
else
  need git git
  git clone --depth 1 -b "$BRANCH" "$REPO" "$REL.src"
  mv "$REL.src/app" "$REL" && rm -rf "$REL.src"
fi
cd "$REL"

# 2) .env bersama + dependensi + build
ln -s "$ENV_FILE" .env                    # dibaca scripts/*.ts (dotenv) & node --env-file
log "install dependensi: $NPM_INSTALL_CMD"; eval "$NPM_INSTALL_CMD"
log "build: $BUILD_CMD";                    eval "$BUILD_CMD"

# 3) database: instal pertama (skema dari migrasi) ATAU backup + migrasi idempoten
DATABASE_URL="$(env_get DATABASE_URL)"
db_init
trap 'rc=$?; db_cleanup; [ $rc -ne 0 ] && log "rilis $TS gagal (kode $rc); folder $REL dibiarkan untuk diagnosa"; exit $rc' EXIT
dbq "" "select 1" >/dev/null || die "tidak bisa terhubung ke MySQL $DB_HOST:$DB_PORT sebagai '$DB_USER' (cek DATABASE_URL, server hidup, user/password)"
db_exists "$DB_NAME" || die "database '$DB_NAME' belum dibuat: CREATE DATABASE \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE $DB_COLLATION; lalu beri hak ke user aplikasi (lihat README)"
# "sudah terpasang" = ada tabel users (database kosong yang baru dibuat belum punya tabel apa pun)
if [ "$(dbq "$DB_NAME" "select count(*) from information_schema.tables where table_schema=database() and table_name='users'")" = "1" ]; then
  log "backup sebelum migrasi"
  DOWNSHIT_BASE="$BASE" ENV_FILE="$ENV_FILE" bash "$REL/deploy/scripts/backup.sh"
  log "migrasi (db:migrate, berversi & idempoten)"
  npm run db:migrate
else
  log "database '$DB_NAME' masih kosong -> membuat skema lewat migrasi"
  npm run db:migrate
  if [ -n "$AFTER_FRESH_MIGRATE_CMD" ]; then
    # mis. impor data SQLite lama SEBELUM aplikasi dibuka: ... db:copy-sqlite -- --sqlite=/path/ke/downshit.db
    log "menjalankan: $AFTER_FRESH_MIGRATE_CMD"; eval "$AFTER_FRESH_MIGRATE_CMD"
  else
    log "LANGKAH BERIKUTNYA (sekali, toko baru): seed akun owner/admin: SEED_OWNER_EMAIL, SEED_ADMIN_EMAIL, SEED_DEFAULT_PASSWORD (>= 12 karakter), NODE_ENV=production, SEED_ALLOW_PROD=true npm run db:seed (lihat deploy/env.production.example). Memindahkan data SQLite lama (hanya ke database yang masih kosong): deploy dengan AFTER_FRESH_MIGRATE_CMD='npm run db:copy-sqlite -- --sqlite=/path/ke/downshit.db' sebagai ganti seed"
  fi
fi

# 4) buang devDependencies (modul native tetap). tsx, drizzle-orm & mysql2 (runner migrasi) tetap ada; drizzle-kit hilang.
[ "$SKIP_PRUNE" = "1" ] || npm prune --omit=dev

# 5) aktifkan rilis
PREV=""; [ -L "$BASE/current" ] && PREV=$(readlink -f "$BASE/current")
ln -sfn "$REL" "$BASE/current"
log "restart: $RESTART_CMD"; eval "$RESTART_CMD"

# 6) health check; gagal -> rollback ke rilis sebelumnya
if ! DOWNSHIT_BASE="$BASE" ENV_FILE="$ENV_FILE" bash "$REL/deploy/scripts/healthcheck.sh"; then
  log "GAGAL -> rollback"
  if [ -n "$PREV" ]; then ln -sfn "$PREV" "$BASE/current"; eval "$RESTART_CMD" || true; log "kembali ke $PREV"; fi
  exit 1
fi

# 7) simpan N rilis terakhir
ls -1dt "$BASE"/releases/*/ | tail -n +$((KEEP_RELEASES + 1)) | while read -r d; do rm -rf "$d"; done
db_cleanup
trap - EXIT
log "Rilis $TS aktif"
