#!/usr/bin/env bash
# データベースのバックアップを取る（作業10）。GitHub Actions が毎日これを動かし、暗号化してから保存する。
# 使い方：DB_URL='postgresql://…' bash scripts/backup.sh 出力先フォルダ
#
# 取るもの（どれも「データだけ」。表や守りの定義は supabase/schema.sql にあるので、戻すときはそちらを先に流す）
#   public.sql … アプリの全データ（お店・名簿・時給・シフト・申請・契約・決済リンク など）
#   auth.sql   … ログインのアカウント（メール・パスワードの暗号化した値・2段階認証の登録）
#   schema.sql … その時点の表の定義（確認用）
set -euo pipefail
out="${1:?出力先のフォルダを指定してください}"
: "${DB_URL:?DB_URL（データベースの接続文字列）がありません}"
mkdir -p "$out"
pg_dump "$DB_URL" --data-only --schema=public --no-owner --no-privileges -f "$out/public.sql"
pg_dump "$DB_URL" --data-only --no-owner --no-privileges \
  --table=auth.users --table=auth.identities --table=auth.mfa_factors -f "$out/auth.sql"
pg_dump "$DB_URL" --schema-only --schema=public --no-owner --no-privileges -f "$out/schema.sql"
# 中身が空でないか（接続先の間違いで空のバックアップを毎日作り続けることを防ぐ）
grep -q "COPY public.stores" "$out/public.sql" || { echo "public.sql にお店の表がありません" >&2; exit 1; }
date -u +%Y-%m-%dT%H:%M:%SZ > "$out/taken_at.txt"
echo "バックアップを取りました：$(du -sh "$out" | cut -f1)"
