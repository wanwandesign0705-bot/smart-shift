#!/usr/bin/env bash
# バックアップを、新しい（空の）データベースに戻す（作業10）。手順は docs/backup.md。
# 先に、戻し先に supabase/schema.sql を流しておくこと。
# 使い方：DB_URL='postgresql://…（戻し先）' bash scripts/restore.sh バックアップを展開したフォルダ
set -euo pipefail
dir="${1:?バックアップを展開したフォルダを指定してください}"
: "${DB_URL:?DB_URL（戻し先の接続文字列）がありません}"
tables=$(psql "$DB_URL" -X -tA -c "select string_agg(format('public.%I', tablename), ', ') from pg_tables where schemaname = 'public'")
# 1つの処理として流す（途中で失敗したら、何も変わらない）。
# replica にすると、データを入れる間だけトリガー（スタッフの上限など）と外部キーの確かめを止められる
psql "$DB_URL" -X -v ON_ERROR_STOP=1 --single-transaction \
  -c "set session_replication_role = replica" \
  -c "truncate $tables" \
  -f "$dir/auth.sql" -f "$dir/public.sql"
echo "戻し終わりました"
