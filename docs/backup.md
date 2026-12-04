# 公開の準備・前半（作業10）：セキュリティのヘッダーと毎日のバックアップ

## 1. セキュリティのヘッダー

ビルドのときに `scripts/security-headers.js` が `dist/_headers` を作り、Cloudflare Pages がページを返すときにヘッダーを付けます（手で `_headers` を直さない）。

| ヘッダー | 守ること |
|---|---|
| Content-Security-Policy | ページが読み込んでよい場所を、自分のサイト・Supabase・Turnstile（ロボット対策）・Google Fonts だけに絞る。万一、悪いスクリプトが紛れ込んでも、外へデータを送れない |
| X-Frame-Options: DENY ／ frame-ancestors 'none' | 他のサイトの中に埋め込ませない（クリックのだまし取りを防ぐ） |
| X-Content-Type-Options: nosniff | ファイルの種類の取り違えを防ぐ |
| Referrer-Policy | 他のサイトへ移るとき、アドレスの細かい部分（招待のトークンなど）を渡さない |
| Permissions-Policy | カメラ・マイク・位置情報などを使わせない |
| Strict-Transport-Security | いつも https で開かせる |
| Cross-Origin-Opener-Policy | 他のサイトのウィンドウから、このアプリを操作させない |
| X-Robots-Tag（/ops と /billing/*） | 運営者画面と決済のあとのページを検索エンジンに載せない |

手元の確認用サーバー（`vite preview`）も同じヘッダーを付けるので、**すべての画面のテストは、この守りが効いた状態で動きます**。守りに止められたことがあれば、テストは失敗します。

独自ドメインを取ったら、作り直す必要はありません（ヘッダーはドメインに関係なく付きます）。

## 2. 毎日のバックアップ

GitHub の Actions が、**日本時間の毎朝3時半ごろ**に Supabase のデータを取り、合言葉で暗号化して **30日間** 保存します。お金はかかりません（GitHub の無料の範囲）。

- 取るもの：お店・スタッフ・シフト・申請などのデータ（`public.sql`）、ログインのアカウント（`auth.sql`）、表の定義（`schema.sql`）
- 暗号化：AES-256。**合言葉がないと、だれも開けません**（GitHub の人も、私たちも）
- Supabase の無料プランには自動のバックアップがないので、その代わりです。有料（Pro）にしてからも、二重の備えとして続けます

### はじめの準備（1回だけ・あなたの操作）

#### 手順1：Supabase のデータベースのパスワードを確かめる

1. https://supabase.com/dashboard を開いて、smart-shift のプロジェクトを開く
2. 左下の歯車「Project Settings」→「Database」を開く
3. 「Database password」の「Reset database password」を押す
4. 「Generate a password」を押すと、新しいパスワードが出ます。**英字と数字だけ**になっているか見てください（記号が入っていたら、もう一度 Generate を押す。記号は接続文字列の中で壊れやすいため）
5. パスワードを**パスワード管理アプリ（またはメモ）に控えてから**「Reset password」を押す

※ アプリの画面（Publishable key）はこのパスワードを使っていないので、変えてもアプリは止まりません。

#### 手順2：接続文字列を作る

1. プロジェクトの画面の上にある「Connect」ボタンを押す
2. 「Connection String」のタブで、「Method」を **Session pooler** にする
3. `postgresql://postgres.batiwuujvnorlfsrkdjx:[YOUR-PASSWORD]@aws-…pooler.supabase.com:5432/postgres` のような1行が出るので、コピーする
4. メモ帳などに貼り、`[YOUR-PASSWORD]` の部分（かっこも含めて）を、手順1のパスワードに置き換える

#### 手順3：合言葉を決める

- バックアップを暗号化する合言葉です。20文字以上の、ほかで使っていないものにしてください（パスワード管理アプリの「生成」が便利です）
- **パスワード管理アプリに控えてください。なくすと、バックアップは二度と開けません**

#### 手順4：GitHub に2つを入れる

1. GitHub で smart-shift のリポジトリを開く
2. 上の「Settings」→ 左の「Secrets and variables」→「Actions」を開く
3. 「New repository secret」を押す
   - Name：`SUPABASE_DB_URL`
   - Secret：手順2の1行
   - 「Add secret」を押す
4. もう一度「New repository secret」を押す
   - Name：`BACKUP_PASSPHRASE`
   - Secret：手順3の合言葉
   - 「Add secret」を押す

入れたあとは、GitHub の画面でも中身は見えません（上書きはできます）。

#### 手順5：1回、手で動かして確かめる

1. リポジトリの上の「Actions」を開く
2. 左の「毎日のバックアップ」を押す
3. 右の「Run workflow」→ 緑の「Run workflow」を押す
4. 1〜2分待つと、行の頭が緑のチェックになります
5. その行を開き、下の「Artifacts」に `smart-shift-backup-（日付）` があれば成功です

赤いバツになったときは、その行を開いて赤い部分の文字を送ってください。

### 失敗したときに気づくには

GitHub は、Actions が失敗するとリポジトリの持ち主にメールを送ります（初めから有効）。届いたら、上の「赤いバツになったとき」と同じです。

### データを戻すとき（もしもの時。基本は相談してから）

1. Actions の「毎日のバックアップ」から、戻したい日の行を開き、Artifacts の zip をダウンロードする
2. zip を開くと `smart-shift-backup-（日付）.tar.gz.gpg` が出てくる
3. 次のコマンドで開き（合言葉を聞かれます）、戻し先のデータベースに入れる
   ```bash
   gpg -d smart-shift-backup-20261205.tar.gz.gpg | tar -xz
   ```
   ```bash
   DB_URL='（戻し先の接続文字列）' bash scripts/restore.sh backup-out
   ```

`restore.sh` は、戻し先の表をいったん空にしてから、全部を1回の処理で入れます（途中で失敗したら何も変わりません）。**今の本番に向けて流すと、本番のデータがバックアップの時点に戻ります。** ふつうは新しい Supabase のプロジェクトを作り、`supabase/schema.sql` を流してから、そこに戻して中身を確かめます。

## 3. 部品の自動の更新のお知らせ（Dependabot）

`.github/dependabot.yml` により、月に1回、GitHub が「使っている部品（Vite など）に新しい版が出ました」というプルリクエストを作ります。セキュリティの問題が見つかった部品は、すぐに知らせが来ます。

- 来たら、私に「Dependabot のプルリクエストが来た」と伝えてください。テストを全部流してから取り込みます
- 自分でマージ（取り込み）はしないでください（テストを通してからにするため）

## テスト（2026-12-04）

| コマンド | 確かめること | 結果 |
|---|---|---|
| `npm run test:backup` | バックアップを取る → 暗号化 → 違う合言葉では開けない → 正しい合言葉で開ける → 空のデータベースに戻す → 21個の表とアカウントの中身がすべて一致、守り（RLS）とトリガーが効いている、番号が重ならない | すべて合格 |
| `npm run test:ops` | 本番と同じヘッダー（CSP・埋め込み禁止・/ops を検索に載せない）が付いているか | 44項目すべて合格 |
| 画面のテストすべて | CSP が効いた状態で、守りに止められる読み込みがないか | 34／31／29／30／16／41／44項目すべて合格 |
| `npm run compare` | Supabase を使わない版が v2.3 と同じか（ヘッダーが付いた状態で） | 66画面すべて HTML が一致 |
