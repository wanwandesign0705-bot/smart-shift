-- schema.sql のテスト。設計書の「確かめたこと」と、データの守りに関わる点を1つずつ確かめる。
-- 1つでも失敗すると、その場で止まって「FAIL」と理由を表示する。
\set ON_ERROR_STOP 1
\set QUIET 1
\o /dev/null
set client_min_messages = notice;

create schema test;
grant usage on schema test to anon, authenticated;

-- 「この人としてログインした」状態にする
-- p_aal：'aal2' は2段階認証（認証アプリのコード）まで済ませたログイン。運営者の操作に必要（007）
create function test.login(p_uid uuid, p_aal text default 'aal1') returns void language plpgsql security definer as $$
declare v_anon boolean;
begin
  select is_anonymous into v_anon from auth.users where id = p_uid;
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated', 'is_anonymous', coalesce(v_anon, false), 'aal', p_aal)::text, false);
end $$;
-- 結果の確認
create function test.ok(p_name text, p_cond boolean) returns void language plpgsql as $$
begin
  if p_cond is not true then raise exception 'FAIL: %', p_name; end if;
  raise notice 'PASS: %', p_name;
end $$;
-- 失敗するはずの操作が、期待どおりのエラーで失敗するか
create function test.fails(p_name text, p_sql text, p_expect text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm ilike '%' || p_expect || '%' then raise notice 'PASS: %（%）', p_name, sqlerrm; return; end if;
    raise exception 'FAIL: % — 想定と違うエラー: %', p_name, sqlerrm;
  end;
  raise exception 'FAIL: % — 失敗するはずが成功した', p_name;
end $$;
-- 行数を数える（呼んだ人の権限で）
create function test.n(p_sql text) returns bigint language plpgsql as $$
declare v bigint; begin execute 'select count(*) from (' || p_sql || ') q' into v; return v; end $$;
grant execute on all functions in schema test to anon, authenticated;

-- 登場人物
insert into auth.users (id, email, is_anonymous) values
  ('a0000000-0000-0000-0000-000000000001', 'owner-a@example.com', false),   -- 店A の店長
  ('b0000000-0000-0000-0000-000000000001', 'owner-b@example.com', false),   -- 店B の店長
  ('c0000000-0000-0000-0000-000000000001', null, true),                    -- 店A のスタッフ（招待リンク）
  ('c0000000-0000-0000-0000-000000000002', null, true),                    -- 店A のスタッフ（招待リンク）
  ('c0000000-0000-0000-0000-000000000009', null, true),                    -- 招待されていない匿名の人
  ('d0000000-0000-0000-0000-000000000001', 'ops@example.com', false);      -- 運営者
insert into public.platform_admins (user_id) values ('d0000000-0000-0000-0000-000000000001');
insert into public.app_updates (kind, title, published) values ('release', '公開済みのお知らせ', true), ('roadmap', '下書き', false);

\echo
\echo '== 0. テーブルと RLS =='
select test.ok('テーブルが20個ある', (select count(*) from pg_tables where schemaname = 'public') = 20);
select test.ok('すべてのテーブルで RLS が有効', not exists (select 1 from pg_tables where schemaname = 'public' and not rowsecurity));

\echo
\echo '== 1. 店舗の作成と規約への同意 =='
set role authenticated;
select test.login('a0000000-0000-0000-0000-000000000001');
select test.fails('同意の前は店舗を作れない', $$select public.create_store('店A')$$, 'consent_required');
insert into public.consents (user_id, document, version) values
  ('a0000000-0000-0000-0000-000000000001', 'terms', '2026-11-17'),
  ('a0000000-0000-0000-0000-000000000001', 'privacy', '2026-11-17');
select test.fails('他人の名前で同意を記録できない',
  $$insert into public.consents (user_id, document, version) values ('b0000000-0000-0000-0000-000000000001', 'terms', 'x')$$, 'row-level security');
select set_config('test.store_a', public.create_store('店A', '飲食店', 'small')::text, false);
select test.ok('同意のあとは店舗を作れる', current_setting('test.store_a') <> '');
select test.ok('作った直後はトライアルで、実効プランはプロ', public.effective_plan(current_setting('test.store_a')::uuid) = 'pro');
select test.ok('トライアル終了日は2ヶ月後',
  (select trial_ends_at from public.subscriptions where store_id = current_setting('test.store_a')::uuid) = ((now() at time zone 'Asia/Tokyo')::date + interval '2 months')::date);
select test.ok('トライアル終了日は日本時間の日付で決める（006）',
  (select trial_ends_at from public.subscriptions where store_id = current_setting('test.store_a')::uuid) = ((now() at time zone 'Asia/Tokyo')::date + interval '2 months')::date);
select test.fails('店長は表に直接お店を足せない', $$insert into public.stores (name) values ('勝手な店')$$, 'permission denied');

select test.login('b0000000-0000-0000-0000-000000000001');
insert into public.consents (user_id, document, version) values
  ('b0000000-0000-0000-0000-000000000001', 'terms', '2026-11-17'), ('b0000000-0000-0000-0000-000000000001', 'privacy', '2026-11-17');
select set_config('test.store_b', public.create_store('店B')::text, false);

select test.login('c0000000-0000-0000-0000-000000000009');
select test.fails('匿名ログインの人は同意を記録できない',
  $$insert into public.consents (user_id, document, version) values ('c0000000-0000-0000-0000-000000000009', 'terms', 'x')$$, 'row-level security');
select test.fails('匿名ログインの人は店舗を作れない', $$select public.create_store('匿名の店')$$, 'not_allowed');

\echo
\echo '== 2. 契約を変えられるのは運営者だけ =='
select test.login('a0000000-0000-0000-0000-000000000001');
select test.fails('店長は契約を直接書き換えられない',
  $$update public.subscriptions set plan = 'pro', status = 'active' where store_id = current_setting('test.store_a')::uuid$$, 'permission denied');
select test.fails('店長は ops_set_plan を使えない',
  $$select public.ops_set_plan(current_setting('test.store_a')::uuid, 'pro', 'active', '自分で')$$, 'not_allowed');
select test.ok('店長は自店の契約を読める', test.n('select * from public.subscriptions') = 1);
select test.ok('店長は変更履歴を読めない', test.n('select * from public.plan_events') = 0);

select test.login('d0000000-0000-0000-0000-000000000001');
select test.fails('運営者でも、2段階認証の前（パスワードだけ）は契約を変えられない（007）',
  $$select public.ops_set_plan(current_setting('test.store_b')::uuid, 'free', 'canceled', '2段階認証なし')$$, 'not_allowed');
select test.ok('運営者でも、2段階認証の前は全店の契約を読めない', test.n('select * from public.subscriptions') = 0);
select test.login('d0000000-0000-0000-0000-000000000001', 'aal2');
select set_config('test.ev_before', (select count(*) from public.plan_events where store_id = current_setting('test.store_b')::uuid)::text, false);
select test.fails('運営者でも理由なしでは変えられない',
  $$select public.ops_set_plan(current_setting('test.store_b')::uuid, 'free', 'canceled', '  ')$$, 'reason_required');
select public.ops_set_plan(current_setting('test.store_b')::uuid, 'free', 'canceled', 'テスト：フリーに戻す');
select test.ok('運営者が変えると、履歴が1件残る',
  (select count(*) from public.plan_events where store_id = current_setting('test.store_b')::uuid) = current_setting('test.ev_before')::int + 1);
select test.ok('履歴に変更前と変更後が残る',
  (select before ->> 'status' = 'trialing' and after ->> 'status' = 'canceled' from public.plan_events
    where store_id = current_setting('test.store_b')::uuid order by id desc limit 1));
select test.ok('フリーに戻した店の実効プランはフリー', public.effective_plan(current_setting('test.store_b')::uuid) = 'free');

\echo
\echo '== 3. スタッフの上限（フリーは5名） =='
select test.login('b0000000-0000-0000-0000-000000000001');
insert into public.staff (store_id, name) select current_setting('test.store_b')::uuid, 'B' || g from generate_series(1, 5) g;
select test.ok('フリーで5人までは登録できる', test.n('select * from public.staff') = 5);
select test.fails('フリーで6人目を登録すると止まる',
  $$insert into public.staff (store_id, name) values (current_setting('test.store_b')::uuid, 'B6')$$, 'staff_limit_exceeded');
update public.staff set active = false where name = 'B5';
insert into public.staff (store_id, name) values (current_setting('test.store_b')::uuid, 'B6');
select test.fails('休止中のスタッフを戻して上限を超えるのも止まる',
  $$update public.staff set active = true where name = 'B5'$$, 'staff_limit_exceeded');

\echo
\echo '== 4. 店長が店Aを準備する =='
select test.login('a0000000-0000-0000-0000-000000000001');
insert into public.shift_types (store_id, name, time_range) values (current_setting('test.store_a')::uuid, '日勤', '09:00-18:00');
insert into public.shift_types (store_id, name, is_off) values (current_setting('test.store_a')::uuid, '休み', true);
insert into public.staff (store_id, name, role) values
  (current_setting('test.store_a')::uuid, '田中', '店長'), (current_setting('test.store_a')::uuid, '山田', 'パート'),
  (current_setting('test.store_a')::uuid, '伊藤', 'パート');
insert into public.staff_private (staff_id, store_id, wage) select id, store_id, case name when '山田' then 1180 else 1100 end from public.staff;
insert into public.paid_leave_grants (store_id, staff_id, grant_date, days) select store_id, id, '2026-10-01', 10 from public.staff;
insert into public.shift_assignments (store_id, staff_id, work_date, shift_type_id)
  select s.store_id, s.id, d::date, (select id from public.shift_types where name = '日勤')
  from public.staff s, generate_series('2026-11-01'::date, '2026-12-31', '1 day') d;
insert into public.shift_publications (store_id, start_date, end_date) values (current_setting('test.store_a')::uuid, '2026-11-01', '2026-11-30');
insert into public.announcements (store_id, title) values (current_setting('test.store_a')::uuid, '12月の希望休について');
insert into public.reservations (store_id, res_date, guest_name, party_size) values (current_setting('test.store_a')::uuid, '2026-12-24', '佐藤様', 6);
select test.ok('店長は予約を読める', test.n('select * from public.reservations') = 1);
select test.ok('店長は時給を読める', test.n('select * from public.staff_private') = 3);
select test.ok('店長は他店のスタッフを読めない', test.n($$select * from public.staff where store_id = current_setting('test.store_b')::uuid$$) = 0);
select test.ok('店長は他店の時給を読めない', test.n($$select * from public.staff_private where store_id = current_setting('test.store_b')::uuid$$) = 0);
select test.ok('店長は他店の実効プランを知れない', public.effective_plan(current_setting('test.store_b')::uuid) is null);
select test.ok('店長は他店の全体のシフトを関数で読めない', (select count(*) from public.shift_roster(current_setting('test.store_b')::uuid)) = 0);

\echo
\echo '== 5. 招待リンク =='
select set_config('test.tok1', public.create_invite((select id from public.staff where name = '山田')), false);
select set_config('test.tok2', public.create_invite((select id from public.staff where name = '伊藤')), false);
select test.ok('DB にはトークンそのものを保存しない',
  not exists (select 1 from public.staff_invites where token_hash = current_setting('test.tok1')));
reset role;
select set_config('test.yamada', (select id::text from public.staff where name = '山田'), false);
set role authenticated;
select test.login('b0000000-0000-0000-0000-000000000001');
select test.fails('他店の店長は、店Aのスタッフの招待リンクを作れない',
  $$select public.create_invite(current_setting('test.yamada')::uuid)$$, 'not_allowed');

select test.login('c0000000-0000-0000-0000-000000000001');
select test.ok('招待前の匿名の人は店Aの名簿を読めない', test.n('select * from public.staff') = 0);
select public.redeem_invite(current_setting('test.tok1'));
select test.ok('招待リンクを開くとスタッフに結びつき、名簿は自分の1行だけ読める', test.n('select * from public.staff') = 1
  and (select name from public.staff) = '山田');
select test.login('c0000000-0000-0000-0000-000000000009');
select test.fails('同じリンクは2回使えない', $$select public.redeem_invite(current_setting('test.tok1'))$$, 'invalid_invite');
select test.fails('でたらめなトークンは使えない', $$select public.redeem_invite('0000')$$, 'invalid_invite');
select test.login('c0000000-0000-0000-0000-000000000002');
select public.redeem_invite(current_setting('test.tok2'));

\echo
\echo '== 6. スタッフから見えないもの =='
select test.login('c0000000-0000-0000-0000-000000000001');
select test.ok('スタッフは時給を読めない', test.n('select * from public.staff_private') = 0);
select test.ok('スタッフは契約を読めない', test.n('select * from public.subscriptions') = 0);
select test.ok('スタッフは店の設定（予算）を読めない', test.n('select * from public.store_settings') = 0);
select test.ok('スタッフは招待リンクを読めない', test.n('select * from public.staff_invites') = 0);
select test.ok('スタッフは、自分の公開済みの11月のシフトだけ読める（30日分）',
  test.n($$select * from public.shift_assignments where work_date between '2026-11-01' and '2026-11-30'$$) = 30
  and test.n($$select * from public.shift_assignments where staff_id <> public.my_staff_id(store_id)$$) = 0);
select test.ok('スタッフは、ほかの人の名簿（入社日・扶養・学生など）を読めない', test.n($$select * from public.staff where name <> '山田'$$) = 0);
select test.ok('スタッフは未公開の12月のシフトを読めない', test.n($$select * from public.shift_assignments where work_date >= '2026-12-01'$$) = 0);
select test.ok('スタッフは自分の有給付与だけ読める', test.n('select * from public.paid_leave_grants') = 1);
select test.ok('スタッフは他店の店舗を読めない', test.n('select * from public.stores') = 1);
select test.ok('スタッフは自店の実効プランを知れる（機能の出し分け用）', public.effective_plan(current_setting('test.store_a')::uuid) = 'pro');
select test.ok('スタッフは決済リンクを読めない', test.n('select * from public.app_config') = 0);
select test.ok('スタッフは予約（お客様の名前）を読めない', test.n('select * from public.reservations') = 0);
reset role;
update public.shift_assignments set leave = 'half' where staff_id = (select id from public.staff where name = '山田') and work_date = '2026-12-05';
update public.shift_assignments set leave = 'full' where staff_id = (select id from public.staff where name = '田中') and work_date = '2026-12-06';
set role authenticated;
select test.ok('スタッフは、自分の有給の日を、公開前の月の分も関数で知れる（ほかの人の分は出ない）',
  (select count(*) = 1 and bool_and(work_date = '2026-12-05' and leave = 'half') from public.my_leave_days(current_setting('test.store_a')::uuid)));
select test.ok('有給以外の未公開のシフトは、今までどおり見えない', test.n($$select * from public.shift_assignments where work_date >= '2026-12-01'$$) = 0);
select test.fails('スタッフは予約を足せない',
  $$insert into public.reservations (store_id, res_date, guest_name) values (current_setting('test.store_a')::uuid, '2026-12-25', 'x')$$, 'row-level security');
-- 書き換えようとしても0件で終わる（エラーにはならない）
update public.paid_leave_grants set days = 99;
reset role;
select test.ok('スタッフは有給の付与を書き換えられない（付与日数はそのまま）', not exists (select 1 from public.paid_leave_grants where days = 99));
set role authenticated;
-- 全体のシフト（008）：同じお店の全員の、公開済みのシフトの区分だけ
reset role;
select set_config('test.ito_day', (select min(work_date)::text from public.shift_assignments a join public.staff s on s.id = a.staff_id
  where s.name = '伊藤' and a.work_date between '2026-11-01' and '2026-11-30' and a.shift_type_id is not null), false);
update public.shift_assignments set leave = 'full', memo = '通院'
  where staff_id = (select id from public.staff where name = '伊藤') and work_date = current_setting('test.ito_day')::date;
set role authenticated;
select test.ok('スタッフは、同じお店の全員の名前を全体のシフトで見られる',
  (select count(distinct staff_id) from public.shift_roster(current_setting('test.store_a')::uuid)) = 3);
select test.ok('スタッフは、ほかの人の公開済み（11月）のシフトを見られる',
  (select count(*) from public.shift_roster(current_setting('test.store_a')::uuid) where name <> '山田' and work_date between '2026-11-01' and '2026-11-30') > 0);
select test.ok('全体のシフトに、未公開（12月）の日は出ない',
  (select count(*) from public.shift_roster(current_setting('test.store_a')::uuid) where work_date >= '2026-12-01') = 0);
select test.ok('全体のシフトに、ほかの人の有給の日は出ない（休みと同じ）',
  (select count(*) from public.shift_roster(current_setting('test.store_a')::uuid) where name = '伊藤' and work_date = current_setting('test.ito_day')::date) = 0);
select test.ok('全体のシフトの関数は、時給・メモ・希望休・入社日・扶養・学生の列を返さない',
  pg_get_function_result('public.shift_roster(uuid)'::regprocedure) !~ '(wage|memo|wish|hire|fuyo|student|leave)');
select test.ok('スタッフは他店の全体のシフトを見られない', (select count(*) from public.shift_roster(current_setting('test.store_b')::uuid)) = 0);
select test.ok('スタッフの時給を返す関数（my_wage）はもうない', to_regprocedure('public.my_wage(uuid)') is null);
update public.shift_assignments set memo = 'x' where work_date = '2026-11-10';
delete from public.shift_assignments where work_date = '2026-11-11';
reset role;
select test.ok('スタッフはシフトを書き換えも削除もできない（0行で終わる）',
  (select count(*) from public.shift_assignments where memo = 'x') = 0
  and (select count(*) from public.shift_assignments where work_date = '2026-11-11') = 3);
set role authenticated;
select test.fails('スタッフは社内連絡を出せない',
  $$insert into public.announcements (store_id, title) values (current_setting('test.store_a')::uuid, 'x')$$, 'row-level security');
insert into public.announcement_reads (announcement_id, staff_id, store_id)
  select a.id, public.my_staff_id(a.store_id), a.store_id from public.announcements a;
select test.ok('スタッフは社内連絡を既読にできる', test.n('select * from public.announcement_reads') = 1);
select test.fails('スタッフは、ほかの人の既読を付けられない',
  $$insert into public.announcement_reads (announcement_id, staff_id, store_id) select a.id, (select id from public.staff where name = '田中'), a.store_id from public.announcements a$$, 'row-level security');

\echo
\echo '== 7. 申請：出せるが、自分で承認にはできない =='
insert into public.requests (store_id, staff_id, kind, work_date, status)
  values (current_setting('test.store_a')::uuid, public.my_staff_id(current_setting('test.store_a')::uuid), 'pl', '2026-12-10', 'pending');
select test.ok('スタッフは有給を申請できる', test.n($$select * from public.requests where kind = 'pl'$$) = 1);
select test.fails('スタッフは承認済みの申請を出せない',
  $$insert into public.requests (store_id, staff_id, kind, work_date, status) values (current_setting('test.store_a')::uuid, public.my_staff_id(current_setting('test.store_a')::uuid), 'off', '2026-12-11', 'approved')$$, 'not_allowed');
select test.fails('スタッフは自分の申請を「承認」にできない',
  $$update public.requests set status = 'approved' where kind = 'pl'$$, 'not_allowed');
select test.fails('スタッフは申請の日付を書き換えられない',
  $$update public.requests set work_date = '2026-12-12' where kind = 'pl'$$, 'not_allowed');
select test.fails('スタッフは他人の名前で申請できない',
  $$insert into public.requests (store_id, staff_id, kind, work_date, status) values (current_setting('test.store_a')::uuid, (select id from public.staff where name = '田中'), 'pl', '2026-12-13', 'pending')$$, 'not_allowed');
update public.requests set status = 'canceled' where kind = 'pl';
select test.ok('スタッフは自分の申請を取り消せる', (select status from public.requests where kind = 'pl') = 'canceled');

\echo
\echo '== 8. シフト交代 =='
insert into public.requests (store_id, staff_id, kind, work_date, status, shift_type_id)
  values (current_setting('test.store_a')::uuid, public.my_staff_id(current_setting('test.store_a')::uuid), 'swap', '2026-11-20', 'open',
          (select id from public.shift_types where name = '日勤'));
select set_config('test.swap', (select id::text from public.requests where kind = 'swap'), false);
-- 来月の交代募集も出す（掲示板には、今日以降の募集だけが出る）
insert into public.requests (store_id, staff_id, kind, work_date, status, shift_type_id, reason)
  values (current_setting('test.store_a')::uuid, public.my_staff_id(current_setting('test.store_a')::uuid), 'swap', current_date + 20, 'open',
          (select id from public.shift_types where name = '日勤'), '家族の用事');
select test.fails('自分の交代募集は引き受けられない', $$select public.take_swap(current_setting('test.swap')::uuid)$$, 'not_allowed');
select test.login('c0000000-0000-0000-0000-000000000002');
select test.ok('ほかのスタッフは、申請の表から交代募集を読めない（理由を見せない）', test.n($$select * from public.requests where kind = 'swap'$$) = 0);
select test.ok('掲示板（swap_board）には、募集中の交代が「日付・時間帯・募集した人の名前」で出る',
  (select count(*) = 1 and bool_and(relation = 'open' and other_name = '山田' and shift_name = '日勤' and shift_time = '09:00-18:00')
     from public.swap_board(current_setting('test.store_a')::uuid)));
select test.ok('掲示板は、申請の理由を返さない',
  not exists (select 1 from pg_proc where proname = 'swap_board' and 'reason' = any (proargnames)));
select test.fails('その日に出勤予定の人は引き受けられない', $$select public.take_swap(current_setting('test.swap')::uuid)$$, 'busy');
reset role;
update public.shift_assignments set shift_type_id = (select id from public.shift_types where name = '休み')
  where staff_id = (select id from public.staff where name = '伊藤') and work_date = '2026-11-20';
set role authenticated;
select public.take_swap(current_setting('test.swap')::uuid);
select test.ok('別のスタッフが引き受けると、掲示板に「自分が引き受けた交代（承認待ち）」として出る',
  (select count(*) = 1 from public.swap_board(current_setting('test.store_a')::uuid)
    where relation = 'taken' and request_id = current_setting('test.swap')::uuid and status = 'pending' and other_name = '山田'));
select test.login('c0000000-0000-0000-0000-000000000001');
select test.ok('募集した本人には、引き受けた人の名前が出る',
  (select count(*) = 1 from public.swap_board(current_setting('test.store_a')::uuid)
    where relation = 'mine' and request_id = current_setting('test.swap')::uuid and other_name = '伊藤')
  and (select status = 'pending' from public.requests where id = current_setting('test.swap')::uuid));
select test.login('c0000000-0000-0000-0000-000000000002');
-- 引き受けた人には相手の申請の行が見えないので、書き換えようとしても0件で終わる（エラーにはならない）
update public.requests set status = 'approved' where id = current_setting('test.swap')::uuid;
reset role;
select test.ok('引き受けた人も、自分で承認にはできない（承認待ちのまま）',
  (select status = 'pending' from public.requests where id = current_setting('test.swap')::uuid));
set role authenticated;
select test.login('b0000000-0000-0000-0000-000000000001');
select test.ok('他店の店長は店Aの申請を読めない', test.n('select * from public.requests') = 0);
select test.login('a0000000-0000-0000-0000-000000000001');
update public.requests set status = 'approved' where id = current_setting('test.swap')::uuid;
select test.ok('店長は承認でき、承認した人と日時が残る',
  (select status = 'approved' and decided_by = 'a0000000-0000-0000-0000-000000000001' and decided_at is not null
   from public.requests where id = current_setting('test.swap')::uuid));

reset role;
select set_config('request.jwt.claims', '', false);
insert into public.requests (store_id, staff_id, kind, work_date, status, reason)
  select store_id, id, 'off', '2026-12-24', 'pending', '通院のため' from public.staff where name = '田中';
set role authenticated;
select test.login('c0000000-0000-0000-0000-000000000002');
select test.ok('スタッフは、ほかの人の申請（理由を含む）を読めない',
  test.n($$select * from public.requests where reason = '通院のため'$$) = 0);
select test.ok('引き受けた人も、申請の表からは相手の申請（理由）を読めない', test.n($$select * from public.requests where kind = 'swap'$$) = 0);
select test.ok('ほかのお店の人やログイン前の人には、掲示板は空', (select count(*) = 0 from public.swap_board(current_setting('test.store_b')::uuid)));

\echo
\echo '== 9. 実効プランは日付で決まる =='
select test.login('d0000000-0000-0000-0000-000000000001', 'aal2');
select public.ops_set_plan(current_setting('test.store_a')::uuid, 'free', 'trialing', 'テスト：トライアル終了日を過去に',
  p_trial_ends_at => current_date - 1);
select test.ok('トライアル終了日を過ぎると、何もしなくてもフリーになる', public.effective_plan(current_setting('test.store_a')::uuid) = 'free');
select public.ops_set_plan(current_setting('test.store_a')::uuid, 'standard', 'active', '入金確認', p_billing_cycle => 'month');
select test.ok('契約中（期間の終わりが空欄）はそのプラン', public.effective_plan(current_setting('test.store_a')::uuid) = 'standard');
select public.ops_set_plan(current_setting('test.store_a')::uuid, 'standard', 'canceling', '解約の連絡', p_current_period_end => current_date + 10);
select test.ok('解約予定でも期間の終わりまではそのプラン', public.effective_plan(current_setting('test.store_a')::uuid) = 'standard');
select public.ops_set_plan(current_setting('test.store_a')::uuid, 'standard', 'canceling', 'テスト：期間の終わりを過去に', p_current_period_end => current_date - 1);
select test.ok('期間の終わりを過ぎるとフリーになる', public.effective_plan(current_setting('test.store_a')::uuid) = 'free');
select test.ok('運営者は全店の契約を読める', test.n('select * from public.subscriptions') = 2);
select test.ok('運営者は変更履歴を読める', test.n('select * from public.plan_events') >= 6);
select test.ok('運営者でも各店のスタッフや時給は読めない（必要になるまで開かない）',
  test.n('select * from public.staff') = 0 and test.n('select * from public.staff_private') = 0);


\echo
\echo '== 9b. プランの制限をデータベースでも守る（作業8・006） =='
-- 店A は今フリー（9 の最後で期間の終わりを過ぎた）。スタッフは3人
select test.ok('今日のプランの判定は、店長やスタッフからは直接呼べない',
  not has_function_privilege('authenticated', 'public.plan_now(uuid)', 'execute'));
select test.login('a0000000-0000-0000-0000-000000000001');
select test.fails('フリーでは予約を入れられない',
  $$insert into public.reservations (store_id, res_date, guest_name) values (current_setting('test.store_a')::uuid, '2026-12-26', 'テスト様')$$, 'row-level security');
select test.fails('フリーでは予約を直せない',
  $$update public.reservations set party_size = 9 where guest_name = '佐藤様'$$, 'row-level security');
select test.ok('フリーでも、前に入れた予約は読める', test.n('select * from public.reservations') = 1);
select test.login('c0000000-0000-0000-0000-000000000001');
select test.fails('フリーではスタッフが申請を出せない',
  $$insert into public.requests (store_id, staff_id, kind, work_date, status) values (current_setting('test.store_a')::uuid, public.my_staff_id(current_setting('test.store_a')::uuid), 'off', '2027-01-10', 'pending')$$, 'row-level security');
select test.ok('フリーでも、前に出した申請は読める', test.n('select * from public.requests') >= 1);

select test.login('d0000000-0000-0000-0000-000000000001', 'aal2');
select public.ops_set_plan(current_setting('test.store_a')::uuid, 'standard', 'active', 'テスト：スタンダード');
select test.login('c0000000-0000-0000-0000-000000000001');
insert into public.requests (store_id, staff_id, kind, work_date, status)
  values (current_setting('test.store_a')::uuid, public.my_staff_id(current_setting('test.store_a')::uuid), 'off', '2027-01-10', 'pending');
select test.ok('スタンダードならスタッフが申請を出せる', test.n($$select * from public.requests where work_date = '2027-01-10'$$) = 1);
select test.login('a0000000-0000-0000-0000-000000000001');
select test.fails('スタンダードでは予約を入れられない（プランから）',
  $$insert into public.reservations (store_id, res_date, guest_name) values (current_setting('test.store_a')::uuid, '2026-12-26', 'テスト様')$$, 'row-level security');
select test.login('d0000000-0000-0000-0000-000000000001', 'aal2');
select public.ops_set_plan(current_setting('test.store_a')::uuid, 'pro', 'active', 'テスト：プロ');
select test.login('a0000000-0000-0000-0000-000000000001');
insert into public.reservations (store_id, res_date, guest_name) values (current_setting('test.store_a')::uuid, '2026-12-26', 'テスト様');
select test.ok('プロなら予約を入れられる', test.n('select * from public.reservations') = 2);

-- スタッフを6人にしてからフリーに戻すと、上限を超える
insert into public.staff (store_id, name) values (current_setting('test.store_a')::uuid, '追加1'), (current_setting('test.store_a')::uuid, '追加2'), (current_setting('test.store_a')::uuid, '追加3');
select test.ok('上限以内なら公開できる（within_staff_limit）', public.within_staff_limit(current_setting('test.store_a')::uuid));
select test.login('d0000000-0000-0000-0000-000000000001', 'aal2');
select public.ops_set_plan(current_setting('test.store_a')::uuid, 'free', 'canceled', 'テスト：フリーに戻す');
select test.login('a0000000-0000-0000-0000-000000000001');
select test.ok('上限を超えても、スタッフのデータは消えない', test.n('select * from public.staff') = 6);
select test.fails('フリーの上限（5名）を超えている間は、シフトを公開できない',
  $$insert into public.shift_publications (store_id, start_date, end_date) values (current_setting('test.store_a')::uuid, '2000-01-01', '2026-12-31')$$, 'row-level security');
delete from public.shift_publications where store_id = current_setting('test.store_a')::uuid;
select test.ok('上限を超えていても、公開の取り消しはできる', test.n('select * from public.shift_publications') = 0);
delete from public.staff where name = '追加3';
insert into public.shift_publications (store_id, start_date, end_date) values (current_setting('test.store_a')::uuid, '2000-01-01', '2026-11-30');
select test.ok('スタッフを減らして上限以内に戻れば、また公開できる', test.n('select * from public.shift_publications') = 1);
select test.login('b0000000-0000-0000-0000-000000000001');
select test.ok('ほかのお店の上限の判定は返さない', public.within_staff_limit(current_setting('test.store_a')::uuid) is false);

\echo
\echo '== 10. ログイン前の人 =='
reset role;
select set_config('request.jwt.claims', '', false);
set role anon;
select test.fails('ログイン前は店舗を読めない', $$select * from public.stores$$, 'permission denied');
select test.fails('ログイン前は関数を呼べない', $$select public.effective_plan(gen_random_uuid())$$, 'permission denied');
select test.fails('ログイン前は全体のシフトを読めない', $$select * from public.shift_roster(gen_random_uuid())$$, 'permission denied');
select test.ok('ログイン前でも、公開済みのお知らせは読める（下書きは見えない）', test.n('select * from public.app_updates') = 1);
reset role;

\echo
\echo '== 11. 運営者画面（作業9・007） =='
set role authenticated;
select test.login('a0000000-0000-0000-0000-000000000001');
select test.fails('店長は店舗の一覧を読めない', $$select * from public.ops_store_list()$$, 'not_allowed');
update public.app_config set value = 'https://buy.stripe.com/x' where key = 'payment_link_pro_month';
select test.ok('店長は決済リンクを書き換えられない（書き換えようとしても、変わらない）', (select value = '' from public.app_config where key = 'payment_link_pro_month'));
select test.login('d0000000-0000-0000-0000-000000000001');
select test.fails('運営者でも、2段階認証の前は店舗の一覧を読めない', $$select * from public.ops_store_list()$$, 'not_allowed');
select test.login('d0000000-0000-0000-0000-000000000001', 'aal2');
select test.ok('運営者は店舗の一覧を読める（2店）', test.n('select * from public.ops_store_list()') = 2);
select test.ok('一覧に店長のメール・スタッフの人数・上限・実効プランが入る',
  (select owner_email = 'owner-a@example.com' and staff_count = 5 and staff_limit = 5 and effective_plan = 'free'
     from public.ops_store_list() where store_id = current_setting('test.store_a')::uuid));
select test.ok('一覧にはスタッフの名前や時給の列がない',
  not exists (select 1 from information_schema.routines r join information_schema.parameters p on p.specific_name = r.specific_name
              where r.routine_name = 'ops_store_list' and p.parameter_name in ('wage', 'staff_name', 'name_list')));
update public.app_config set value = 'https://buy.stripe.com/test_abc123' where key = 'payment_link_standard_month';
select test.ok('運営者は Stripe の決済リンクを登録できる', (select value from public.app_config where key = 'payment_link_standard_month') = 'https://buy.stripe.com/test_abc123');
select test.fails('Stripe 以外の URL は登録できない',
  $$update public.app_config set value = 'https://evil.example.com/pay' where key = 'payment_link_pro_month'$$, 'app_config_stripe_url');
select test.fails('javascript: などは登録できない',
  $$update public.app_config set value = 'javascript:alert(1)' where key = 'customer_portal_url'$$, 'app_config_stripe_url');
update public.app_config set value = '' where key = 'payment_link_standard_month';
select test.ok('空欄に戻せる（未設定）', (select value from public.app_config where key = 'payment_link_standard_month') = '');
select test.fails('顧客 ID の形が違うと保存できない',
  $$select public.ops_set_plan(current_setting('test.store_a')::uuid, 'standard', 'active', '入金確認', p_stripe_customer_id => 'xyz')$$, 'subscriptions_stripe_ids');
select public.ops_set_plan(current_setting('test.store_a')::uuid, 'standard', 'active', '入金確認',
  p_billing_cycle => 'year', p_stripe_customer_id => 'cus_Test123', p_stripe_subscription_id => 'sub_Test456');
select test.ok('有効にすると一覧に反映される（年払い・ID）',
  (select effective_plan = 'standard' and billing_cycle = 'year' and stripe_customer_id = 'cus_Test123' and staff_limit = 30
     from public.ops_store_list() where store_id = current_setting('test.store_a')::uuid));
insert into public.app_updates (kind, title, body, starts_at, ends_at, published)
  values ('maintenance', 'サーバーの点検', '全機能が使えません', now() + interval '3 days', now() + interval '3 days 2 hours', false);
select test.ok('運営者は下書きのお知らせを作れる・読める', test.n($$select * from public.app_updates where title = 'サーバーの点検'$$) = 1);
select test.login('a0000000-0000-0000-0000-000000000001');
select test.ok('下書きは店長には見えない', test.n($$select * from public.app_updates where title = 'サーバーの点検'$$) = 0);
select test.fails('店長はお知らせを作れない',
  $$insert into public.app_updates (kind, title, published) values ('release', '勝手なお知らせ', true)$$, 'row-level security');
select test.login('d0000000-0000-0000-0000-000000000001', 'aal2');
update public.app_updates set published = true where title = 'サーバーの点検';
select test.login('a0000000-0000-0000-0000-000000000001');
select test.ok('公開すると店長にも見える', test.n($$select * from public.app_updates where title = 'サーバーの点検'$$) = 1);
reset role;

\echo
\echo '== 12. ホーム画面のアプリへの引き継ぎ（009） =='
reset role;
insert into auth.users (id, email, is_anonymous) values
  ('c0000000-0000-0000-0000-00000000000a', null, true),   -- ホーム画面のアプリ（引き継ぎ先）
  ('c0000000-0000-0000-0000-00000000000b', null, true);   -- 関係のない匿名の人
select set_config('test.mover', (select user_id::text from public.staff
  where user_id is not null and store_id = current_setting('test.store_a')::uuid order by name limit 1), false);
select set_config('test.mstaff', (select id::text from public.staff where user_id = current_setting('test.mover')::uuid), false);
set role authenticated;
select test.login('a0000000-0000-0000-0000-000000000001');
select set_config('test.owner_inv', public.create_invite(current_setting('test.mstaff')::uuid), false);
select test.login(current_setting('test.mover')::uuid);
select set_config('test.mv1', public.create_device_move(), false);
select set_config('test.mv2', public.create_device_move(), false);
select test.ok('参加済みのスタッフは、引き継ぎの合言葉（48文字）を作れる', current_setting('test.mv2') ~ '^[0-9a-f]{48}$');
reset role;
select test.ok('合言葉は30分で切れる', (select bool_and(expires_at between now() + interval '29 minutes' and now() + interval '31 minutes')
  from public.staff_invites where created_by = current_setting('test.mover')::uuid and used_at is null));
select test.ok('合言葉を作っても、店長の招待リンクは消えない', exists (select 1 from public.staff_invites
  where token_hash = encode(extensions.digest(current_setting('test.owner_inv'), 'sha256'), 'hex') and used_at is null));
set role authenticated;
select test.login('c0000000-0000-0000-0000-00000000000a');
select test.fails('作り直す前の合言葉は使えない', $$select public.redeem_invite(current_setting('test.mv1'))$$, 'invalid_invite');
select public.redeem_invite(current_setting('test.mv2'));
reset role;
select test.ok('引き継ぐと、同じスタッフが新しい端末に結びつき、前の端末は外れる',
  (select user_id from public.staff where id = current_setting('test.mstaff')::uuid) = 'c0000000-0000-0000-0000-00000000000a'
  and not exists (select 1 from public.staff where user_id = current_setting('test.mover')::uuid));
set role authenticated;
select test.login(current_setting('test.mover')::uuid);
select test.fails('引き継いだあとの前の端末は、合言葉を作れない', $$select public.create_device_move()$$, 'not_allowed');
select test.login('c0000000-0000-0000-0000-00000000000b');
select test.fails('同じ合言葉は2回使えない', $$select public.redeem_invite(current_setting('test.mv2'))$$, 'invalid_invite');
select test.fails('参加していない人は合言葉を作れない', $$select public.create_device_move()$$, 'not_allowed');
select test.login('a0000000-0000-0000-0000-000000000001');
select test.fails('店長は合言葉を作れない', $$select public.create_device_move()$$, 'not_allowed');
select test.login('c0000000-0000-0000-0000-00000000000a');
select set_config('test.mv3', public.create_device_move(), false);
reset role;
update public.staff_invites set expires_at = now() - interval '1 minute' where created_by = 'c0000000-0000-0000-0000-00000000000a' and used_at is null;
set role authenticated;
select test.login('c0000000-0000-0000-0000-00000000000b');
select test.fails('30分を過ぎた合言葉は使えない', $$select public.redeem_invite(current_setting('test.mv3'))$$, 'invalid_invite');
select test.login('c0000000-0000-0000-0000-00000000000a');
select test.fails('1時間に作れる数には上限がある',
  $q$do $x$ begin for i in 1..31 loop perform public.create_device_move(); end loop; end $x$$q$, 'too_many');
reset role;
set role anon;
select set_config('request.jwt.claims', '', false);
select test.fails('ログイン前は合言葉を作れない', $$select public.create_device_move()$$, 'permission denied');
reset role;

\echo
\echo 'すべてのテストに合格しました'
