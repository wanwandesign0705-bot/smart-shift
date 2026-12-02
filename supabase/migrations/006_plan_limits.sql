-- =====================================================================
-- 006：プランの制限をデータベースでも守る（作業8）
-- すでに schema.sql を流した Supabase に、002〜005 のあとで追加で流す（2回流しても大丈夫）。
-- 新しく作る場合は schema.sql に入っているので、流さなくてよい。
--
-- 1. 日付は日本時間で判定する（Supabase の時計は世界標準時なので、そのままだと
--    トライアルの終わりが日本時間の朝9時までずれる）
-- 2. 画面で鍵がかかっている機能を、画面を通さずに使えないようにする
--      申請（有給・希望休・交代）を出す  … スタンダードから
--      予約を入れる・直す               … プロから
--      シフトを公開する                 … スタッフの人数がプランの上限以内のときだけ
--    すでにあるデータは消さず、読むこと・消すことはプランに関係なくできる
-- =====================================================================

-- 今日のプラン（だれが呼んだかは見ない。ほかの関数とトリガーの中だけで使う）
create or replace function public.plan_now(p_store uuid) returns text
language sql stable set search_path = '' as $$
  select case
    when s.status = 'trialing' then
      case when s.trial_ends_at >= (now() at time zone 'Asia/Tokyo')::date then 'pro' else 'free' end
    when s.plan in ('standard', 'pro')
         and s.status in ('active', 'canceling', 'past_due')
         and (s.current_period_end is null or s.current_period_end >= (now() at time zone 'Asia/Tokyo')::date) then s.plan
    else 'free'
  end
  from public.subscriptions s where s.store_id = p_store
$$;
revoke execute on function public.plan_now(uuid) from public, anon, authenticated;

-- 実効プラン：トライアル中はプロ。トライアル終了日・有料期間の終わりを過ぎたらフリー
create or replace function public.effective_plan(p_store uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    -- 他店の人には答えない（auth.uid() が空なのは SQL エディタやサーバーからの呼び出し）
    when auth.uid() is not null and not (public.is_store_user(p_store) or public.is_platform_admin()) then null
    else public.plan_now(p_store)
  end
$$;

-- スタッフの登録・再有効化で上限を超えたら止める
create or replace function public.check_staff_limit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_plan  text;
  v_count integer;
begin
  if not new.active then return new; end if;
  if tg_op = 'UPDATE' and old.active then return new; end if;
  v_plan := coalesce(public.plan_now(new.store_id), 'free');
  select count(*) into v_count from public.staff
   where store_id = new.store_id and active and id <> new.id;
  if v_count >= public.staff_limit(v_plan) then
    raise exception 'staff_limit_exceeded: % プランのスタッフ上限は % 名です', v_plan, public.staff_limit(v_plan)
      using errcode = 'P0001', hint = 'プランを変更するか、スタッフを減らしてください';
  end if;
  return new;
end $$;

-- スタッフの人数がプランの上限以内か（シフトを公開できるか）。自店の人にだけ答える
create or replace function public.within_staff_limit(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when not public.is_store_user(p_store) then false else
    (select count(*) from public.staff where store_id = p_store and active)
      <= public.staff_limit(coalesce(public.plan_now(p_store), 'free')) end
$$;
revoke execute on function public.within_staff_limit(uuid) from public, anon;
grant execute on function public.within_staff_limit(uuid) to authenticated;

-- 店舗の作成：トライアルの終わりも日本時間の日付で決める
create or replace function public.create_store(p_name text, p_industry text default '', p_company_size text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
  v_uid   uuid := auth.uid();
  v_end   date := ((now() at time zone 'Asia/Tokyo')::date + interval '2 months')::date;
begin
  if v_uid is null or public.is_anonymous_user() then
    raise exception 'not_allowed: 店舗を作れるのは、メールで登録した店長だけです' using errcode = '42501';
  end if;
  if not exists (select 1 from public.consents where user_id = v_uid and document = 'terms')
     or not exists (select 1 from public.consents where user_id = v_uid and document = 'privacy') then
    raise exception 'consent_required: 利用規約とプライバシーポリシーへの同意が必要です' using errcode = 'P0001';
  end if;

  insert into public.stores (name, industry, company_size) values (p_name, coalesce(p_industry, ''), p_company_size)
    returning id into v_store;
  insert into public.store_members (store_id, user_id, role) values (v_store, v_uid, 'owner');
  insert into public.store_settings (store_id) values (v_store);
  insert into public.subscriptions (store_id, plan, status, trial_ends_at)
    values (v_store, 'free', 'trialing', v_end);
  insert into public.plan_events (store_id, actor, reason, before, after)
    values (v_store, v_uid, '店舗作成（トライアル開始）', null,
            jsonb_build_object('plan', 'free', 'status', 'trialing', 'trial_ends_at', v_end));
  return v_store;
end $$;

-- 機能ごとの制限（restrictive：今ある「だれが書けるか」の決まりに、さらに条件を足す）
drop policy if exists requests_plan on public.requests;
create policy requests_plan on public.requests as restrictive for insert to authenticated
  with check (public.effective_plan(store_id) in ('standard', 'pro'));

drop policy if exists reservations_plan_insert on public.reservations;
create policy reservations_plan_insert on public.reservations as restrictive for insert to authenticated
  with check (public.effective_plan(store_id) = 'pro');
drop policy if exists reservations_plan_update on public.reservations;
create policy reservations_plan_update on public.reservations as restrictive for update to authenticated
  using (true) with check (public.effective_plan(store_id) = 'pro');

drop policy if exists publications_limit on public.shift_publications;
create policy publications_limit on public.shift_publications as restrictive for insert to authenticated
  with check (public.within_staff_limit(store_id));
