# Fungsi bersama untuk skrip deploy/*.sh  (di-source, bukan dijalankan langsung)

BASE="${DOWNSHIT_BASE:-/srv/downshit}"
# ENV_FILE: bila tidak diisi, pakai $BASE/shared/.env (produksi); bila itu tidak ada tetapi ./.env ada
# (menjalankan `npm run ops:*` dari folder app/ saat pengembangan), pakai ./.env dan backup ke ./backups.
if [ -z "${ENV_FILE:-}" ]; then
  if [ ! -f "$BASE/shared/.env" ] && [ -f ./.env ]; then
    ENV_FILE=./.env; DEFAULT_BACKUP_DIR=./backups
  else
    ENV_FILE="$BASE/shared/.env"
  fi
fi
DEFAULT_BACKUP_DIR="${DEFAULT_BACKUP_DIR:-$BASE/shared/backups}"

log() { printf '[%s] %s\n' "$(date '+%F %T')" "$*"; }
die() { printf '[%s] GALAT: %s\n' "$(date '+%F %T')" "$*" >&2; exit 1; }

# Baca KEY dari berkas .env tanpa meng-source-nya (tidak mengeksekusi isi berkas)
env_get() {
  [ -f "$ENV_FILE" ] || return 0
  grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//" || true
}

# ukuran berkas (byte), portabel Linux/macOS
fsize() { stat -c%s "$1" 2>/dev/null || stat -f%z "$1"; }

need() { command -v "$1" >/dev/null 2>&1 || die "perintah '$1' tidak ditemukan (apt install $2)"; }

# Hitung baris tabel inti (dipakai backup/restore/uji restore)
CORE_TABLES="users products bundles bundle_items orders order_items order_item_components payments shipments stock_movements activity_logs settings"

# Collation WAJIB database & tabel aplikasi (kode voucher, email, slug dibandingkan peka huruf besar-kecil & aksen)
DB_COLLATION="utf8mb4_0900_as_cs"

# ---------------------------------------------------------------------------------------------------------------
# MySQL. Kredensial TIDAK PERNAH dipasang di argumen proses (terlihat lewat `ps`): DATABASE_URL diurai lalu ditulis ke
# berkas opsi sementara (chmod 600, dihapus oleh db_cleanup di trap skrip pemanggil) dan diberikan lewat
# --defaults-extra-file.
#   DATABASE_URL=mysql://user:password@host:3306/downshit   (user/password boleh ter-encode persen: %40 = @)
#   MYSQL_BIN_DIR   folder berisi mysql & mysqldump bila tidak ada di PATH (opsional; juga dibaca dari .env)
# ---------------------------------------------------------------------------------------------------------------

# decode %XX → karakter aslinya (hasil di variabel $2)
urldecode() {
  local s="$1"
  s="${s//\\/\\\\}"
  # shellcheck disable=SC2059
  printf -v "$2" '%b' "${s//%/\\x}"
}

# Urai URL mysql:// → DB_USER DB_PASS DB_HOST DB_PORT DB_NAME
parse_db_url() {
  local url="$1" rest userinfo="" hp hostport path
  case "$url" in
    mysql://*) ;;
    *) die "DATABASE_URL kosong atau bukan mysql://user:password@host:3306/nama_db (cek $ENV_FILE)" ;;
  esac
  rest="${url#mysql://}"
  hp="$rest"
  if [[ "$rest" == *@* ]]; then userinfo="${rest%@*}"; hp="${rest##*@}"; fi
  urldecode "${userinfo%%:*}" DB_USER
  DB_PASS=""
  if [[ "$userinfo" == *:* ]]; then urldecode "${userinfo#*:}" DB_PASS; fi
  hostport="${hp%%/*}"
  path=""; [[ "$hp" == */* ]] && path="${hp#*/}"
  DB_NAME="${path%%\?*}"
  if [[ "$hostport" == \[*\]* ]]; then           # IPv6: [::1]:3306
    DB_HOST="${hostport%%]*}"; DB_HOST="${DB_HOST#[}"
    DB_PORT="${hostport##*]}"; DB_PORT="${DB_PORT#:}"
  else
    DB_HOST="${hostport%%:*}"
    DB_PORT=""; [[ "$hostport" == *:* ]] && DB_PORT="${hostport#*:}"
  fi
  DB_HOST="${DB_HOST:-127.0.0.1}"; DB_PORT="${DB_PORT:-3306}"
  [ -n "$DB_USER" ] || die "DATABASE_URL tidak memuat nama pengguna"
  [[ "$DB_NAME" =~ ^[A-Za-z0-9_-]+$ ]] || die "nama database di DATABASE_URL kosong/tidak valid (hanya huruf, angka, _ dan -)"
}

# Siapkan klien MySQL: urai DATABASE_URL (di variabel DATABASE_URL), cari binary, tulis berkas opsi sementara.
db_init() {
  parse_db_url "${DATABASE_URL:-}"
  local bindir="${MYSQL_BIN_DIR:-$(env_get MYSQL_BIN_DIR)}"
  MYSQL="${bindir:+${bindir%/}/}mysql"
  MYSQLDUMP="${bindir:+${bindir%/}/}mysqldump"
  need "$MYSQL" mysql-client
  need "$MYSQLDUMP" mysql-client
  local pw="${DB_PASS//\\/\\\\}"; pw="${pw//\"/\\\"}"
  DB_CNF="$(mktemp "${TMPDIR:-/tmp}/downshit-my.XXXXXX")"
  chmod 600 "$DB_CNF"
  {
    printf '[client]\nprotocol=tcp\nhost="%s"\nport=%s\nuser="%s"\npassword="%s"\n' "$DB_HOST" "$DB_PORT" "$DB_USER" "$pw"
  } > "$DB_CNF"
}

db_cleanup() { rm -f "${DB_CNF:-}"; }

# Jalankan SQL: dbq <database|""> "<sql>"  → keluaran tanpa header, dipisah tab
dbq() {
  local db="${1:-}"; shift
  "$MYSQL" --defaults-extra-file="$DB_CNF" --default-character-set=utf8mb4 --batch --skip-column-names \
    ${db:+"$db"} -e "$1"
}

# Baca SQL dari stdin ke database: dbload <database>
dbload() {
  "$MYSQL" --defaults-extra-file="$DB_CNF" --default-character-set=utf8mb4 "$1"
}

# Dump logis (gz) database $1 ke berkas $2: konsisten tanpa mengunci tabel (InnoDB snapshot)
dbdump_gz() {
  "$MYSQLDUMP" --defaults-extra-file="$DB_CNF" \
    --single-transaction --routines --triggers --no-tablespaces \
    --default-character-set=utf8mb4 --set-gtid-purged=OFF "$1" | gzip -9 > "$2"
}

db_exists() { [ "$(dbq "" "select count(*) from information_schema.schemata where schema_name='$1'")" = "1" ]; }
db_table_count() { dbq "" "select count(*) from information_schema.tables where table_schema='$1' and table_type='BASE TABLE'"; }
# jumlah tabel di database $1 yang collation-nya BUKAN $DB_COLLATION (harus 0)
db_bad_collation() {
  dbq "" "select count(*) from information_schema.tables where table_schema='$1' and table_type='BASE TABLE' and table_collation <> '$DB_COLLATION'"
}

# Validasi arsip dump (.sql.gz): utuh, selesai, dan memuat tabel inti. Mengembalikan galat lewat die.
check_dump_archive() {
  local f="$1" n
  gzip -t "$f" || die "arsip rusak (gzip -t gagal): $f"
  # grep -c membaca seluruh masukan (tanpa SIGPIPE ke gzip yang membuat pipefail salah menilai)
  n=$(gzip -dc "$f" | grep -c '^CREATE TABLE `\(users\|orders\|products\)` ' || true)
  [ "$n" = "3" ] || die "arsip bukan dump database Downshit (tabel users/orders/products tidak lengkap): $f"
  [ "$(gzip -dc "$f" | tail -n 5 | grep -c '^-- Dump completed' || true)" = "1" ] \
    || die "arsip terpotong (tidak ada penutup '-- Dump completed'): $f"
}

# Hapus SEMUA tabel di database $1 (tanpa DROP DATABASE: cukup hak tabel). Aman terhadap kunci asing.
db_drop_all_tables() {
  local list
  list=$(dbq "" "set session group_concat_max_len=1000000; select group_concat(concat('\`',table_name,'\`')) from information_schema.tables where table_schema='$1' and table_type='BASE TABLE'")
  if [ -n "$list" ] && [ "$list" != "NULL" ]; then
    dbq "$1" "set foreign_key_checks=0; drop table if exists $list; set foreign_key_checks=1"
  fi
}
