-- 010：料金とプランの見直し（2026-12-11）
--   スタッフの上限：フリー10名・スタンダード25名・プロ50名（前は 5・30・100）
--   無料トライアル：1ヶ月（前は2ヶ月）。これから作るお店から。今あるお店のトライアル終了日は変えない
--   申請：希望休は全プラン、シフト交代はスタンダード以上、有給はプロ（前は、どれもスタンダード以上）
-- 画面の src/config/constants.js（PLANS・CLOUD_STAFF・FEAT）と同じ値にしてある。変えるときは両方を変える。
-- ※ 009 は使わなかった番号です（ホーム画面に追加の仕組みを取り消したため）。
-- 2回流しても大丈夫です。

create or replace function public.staff_limit(p_plan text) returns integer
language sql immutable set search_path = '' as $$
  select case p_plan when 'standard' then 25 when 'pro' then 50 else 10 end
$$;

create or replace function public.create_store(p_name text, p_industry text default '', p_company_size text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_store uuid;
  v_uid   uuid := auth.uid();
  v_end   date := ((now() at time zone 'Asia/Tokyo')::date + interval '1 month')::date;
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

drop policy if exists requests_plan on public.requests;
create policy requests_plan on public.requests as restrictive for insert to authenticated
  with check (kind = 'off'
              or (kind = 'swap' and public.effective_plan(store_id) in ('standard', 'pro'))
              or (kind = 'pl' and public.effective_plan(store_id) = 'pro'));
