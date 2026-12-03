-- =====================================================================
-- 007：運営者画面（/ops）のための準備（作業9）
-- すでに schema.sql を流した Supabase に、002〜006 のあとで追加で流す（2回流しても大丈夫）。
-- 新しく作る場合は schema.sql に入っているので、流さなくてよい。
--
-- 1. 運営者の操作には、2段階認証（認証アプリのコード）を必須にする
--    パスワードだけで入った状態（aal1）では、運営者の権限を使えない
-- 2. 店舗一覧の関数：店舗名・店長のメール・業種・スタッフの人数・契約だけを返す
--    （スタッフの名前・時給・シフトは返さない。運営者でも各店の中身は読まない）
-- 3. 決済リンク・顧客ポータルの URL は、Stripe の URL だけを受け付ける
-- 4. Stripe の ID は形を確かめる（cus_… と sub_…）
-- =====================================================================

-- 運営者か（2段階認証を済ませたログインのときだけ true）
create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
     and exists (select 1 from public.platform_admins where user_id = auth.uid())
$$;

-- 店舗の一覧（運営者だけ）
create or replace function public.ops_store_list()
returns table (store_id uuid, name text, industry text, created_at timestamptz, owner_email text,
               staff_count integer, staff_limit integer, effective_plan text,
               plan text, status text, billing_cycle text, trial_ends_at date, current_period_end date,
               founding_member boolean, stripe_customer_id text, stripe_subscription_id text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_platform_admin() then
    raise exception 'not_allowed: 運営者だけが使えます（2段階認証が必要です）' using errcode = '42501';
  end if;
  return query
  select s.id, s.name, s.industry, s.created_at,
         (select u.email::text from public.store_members m join auth.users u on u.id = m.user_id
           where m.store_id = s.id and m.role = 'owner' order by m.created_at limit 1),
         (select count(*)::integer from public.staff t where t.store_id = s.id and t.active),
         public.staff_limit(coalesce(public.plan_now(s.id), 'free')),
         coalesce(public.plan_now(s.id), 'free'),
         b.plan, b.status, b.billing_cycle, b.trial_ends_at, b.current_period_end,
         b.founding_member, b.stripe_customer_id, b.stripe_subscription_id
    from public.stores s left join public.subscriptions b on b.store_id = s.id
   order by s.created_at desc;
end $$;
revoke execute on function public.ops_store_list() from public, anon;
grant execute on function public.ops_store_list() to authenticated;

-- 決済リンク・顧客ポータルは Stripe の URL だけ（空欄は「未設定」）
alter table public.app_config drop constraint if exists app_config_stripe_url;
alter table public.app_config add constraint app_config_stripe_url check (
  key not in ('payment_link_standard_month', 'payment_link_standard_year', 'payment_link_pro_month',
              'payment_link_pro_year', 'customer_portal_url')
  or value = ''
  or value ~ '^https://(buy|billing)\.stripe\.com/[A-Za-z0-9_/-]+$'
);

-- Stripe の ID の形
alter table public.subscriptions drop constraint if exists subscriptions_stripe_ids;
alter table public.subscriptions add constraint subscriptions_stripe_ids check (
  (stripe_customer_id is null or stripe_customer_id ~ '^cus_[A-Za-z0-9]+$')
  and (stripe_subscription_id is null or stripe_subscription_id ~ '^sub_[A-Za-z0-9]+$')
);
