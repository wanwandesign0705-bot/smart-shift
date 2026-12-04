#!/usr/bin/env bash
# バックアップのテスト（作業10）：バックアップを取る → 暗号化 → 元に戻す → 空のデータベースに戻す → 中身が1行も違わないか。
# 「戻せることを確かめていないバックアップ」はバックアップではないので、取り方と戻し方を両方確かめる。
# 使い方：PGHOST などで接続先を指定して  bash tests/run-backup-test.sh（本番の Supabase には向けないこと）
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=smartshift_bk_src DST=smartshift_bk_dst
url() { echo "postgresql:///$1?host=${PGHOST}&port=${PGPORT:-5432}&user=${PGUSER:-postgres}"; }
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
# 1. データの入ったデータベースを作る（DB のテストで、2店・スタッフ・申請・契約・お知らせが入る）
psql -X -q -d postgres -c "drop database if exists $SRC" -c "drop database if exists $DST" -c "drop database if exists smartshift_test"
for r in anon authenticated service_role; do psql -X -q -d postgres -tAc "select 1 from pg_roles where rolname='$r'" | grep -q 1 && psql -X -q -d postgres -c "drop role $r"; done
psql -X -q -d postgres -c "create database $SRC"
psql -X -q -d $SRC -v ON_ERROR_STOP=1 -f tests/supabase-shim.sql -f supabase/schema.sql >/dev/null
psql -X -q -d $SRC -v ON_ERROR_STOP=1 -f tests/schema-test.sql >/dev/null 2>&1
echo "PASS: データの入ったデータベースを用意した（$(psql -X -tA -d $SRC -c 'select count(*) from public.staff') 人のスタッフ・$(psql -X -tA -d $SRC -c 'select count(*) from public.requests') 件の申請）"

# 2. バックアップを取り、GitHub Actions と同じ方法で暗号化して、元に戻す
DB_URL=$(url $SRC) bash scripts/backup.sh "$work/out" >/dev/null
tar -C "$work" -czf "$work/backup.tar.gz" out
printf '%s' 'test-passphrase' | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 --symmetric --cipher-algo AES256 -o "$work/backup.tar.gz.gpg" "$work/backup.tar.gz"
if tar -tzf "$work/backup.tar.gz.gpg" >/dev/null 2>&1 || grep -aq "COPY public" "$work/backup.tar.gz.gpg"; then echo "FAIL: 暗号化されていない"; exit 1; fi
echo "PASS: 暗号化したファイルは、合言葉なしでは読めない"
if printf '%s' 'wrong' | gpg --batch --pinentry-mode loopback --passphrase-fd 0 -d "$work/backup.tar.gz.gpg" >/dev/null 2>&1; then echo "FAIL: 違う合言葉で開けた"; exit 1; fi
echo "PASS: 違う合言葉では開けない"
mkdir "$work/restore"
printf '%s' 'test-passphrase' | gpg --batch --pinentry-mode loopback --passphrase-fd 0 -d -o "$work/restore.tar.gz" "$work/backup.tar.gz.gpg" 2>/dev/null
tar -C "$work/restore" -xzf "$work/restore.tar.gz"
echo "PASS: 正しい合言葉で開ける"

# 3. 空のデータベースに schema.sql を流してから戻す
psql -X -q -d postgres -c "create database $DST"
# Supabase に最初からある部分（auth など）の代わりを入れる。ロールは同じサーバーにもうあるので、作る行は除く
grep -v '^create role' tests/supabase-shim.sql | psql -X -q -d $DST -v ON_ERROR_STOP=1 >/dev/null
psql -X -q -d $DST -v ON_ERROR_STOP=1 -f supabase/schema.sql >/dev/null
DB_URL=$(url $DST) bash scripts/restore.sh "$work/restore/out" >/dev/null
echo "PASS: 空のデータベースに戻せた"

# 4. 表ごとに、全行の中身が同じか（並びをそろえて比べる）
sums() {
  psql -X -tA -d "$1" -c "select tablename from pg_tables where schemaname = 'public' order by 1" | while read -r t; do
    echo "$t $(psql -X -tA -d "$1" -c "select count(*) || ' ' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '-') from public.\"$t\" x")"
  done
  echo "auth.users $(psql -X -tA -d "$1" -c "select count(*) || ' ' || md5(string_agg(x::text, '|' order by x::text)) from auth.users x")"
}
a=$(sums $SRC); b=$(sums $DST)
if [ "$a" != "$b" ]; then echo "FAIL: 戻した中身が違う"; diff <(echo "$a") <(echo "$b"); exit 1; fi
echo "PASS: $(echo "$a" | wc -l) 個の表で、全行の中身が同じ（お店・名簿・時給・シフト・申請・契約・履歴・決済リンク・お知らせ・ログインのアカウント）"

# 5. 戻したあとも、守りとトリガーが効いているか
psql -X -q -d $DST -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
do $$ begin
  if current_setting('session_replication_role') <> 'origin' then raise exception 'replica のまま'; end if;
  if (select count(*) from pg_tables where schemaname = 'public' and not rowsecurity) > 0 then raise exception 'RLS が外れている'; end if;
  if not exists (select 1 from pg_trigger where tgname = 'staff_limit_check' and tgenabled = 'O') then raise exception 'スタッフの上限のトリガーが止まっている'; end if;
end $$;
SQL
echo "PASS: 戻したあとも、守り（RLS）とスタッフの上限のトリガーが効いている"
# 戻したあと、新しい行の番号（履歴など）が重ならないか
psql -X -q -d $DST -v ON_ERROR_STOP=1 -c "insert into public.plan_events (store_id, reason, after) select id, 'テスト', '{}' from public.stores limit 1" >/dev/null
echo "PASS: 戻したあとに履歴を足しても、番号が重ならない"
psql -X -q -d postgres -c "drop database $SRC" -c "drop database $DST"
echo "バックアップのテストに合格しました"
