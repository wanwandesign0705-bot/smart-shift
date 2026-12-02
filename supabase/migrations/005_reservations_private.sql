-- =====================================================================
-- 005：予約は店長だけが読めるようにする（作業7）
-- すでに schema.sql を流した Supabase に、002〜004 のあとで追加で流す（2回流しても大丈夫）。
-- 新しく作る場合は schema.sql に入っているので、流さなくてよい。
--
-- 予約にはお客様の名前が入っている。スタッフの画面では予約を使わないので、スタッフには返さない。
-- （店長は reservations_write（読み書き）で、今までどおり読める）
-- =====================================================================
drop policy if exists reservations_read on public.reservations;

-- スタッフ本人の有給の日（全日・半日）を返す。公開前の月の分も含む。
-- スタッフ画面の「有給の残り」を、店長の画面と同じにするために使う。ほかの日のシフトは返さない。
create or replace function public.my_leave_days(p_store uuid)
returns table (work_date date, leave text)
language sql stable security definer set search_path = '' as $$
  select a.work_date, a.leave from public.shift_assignments a
  where a.store_id = p_store and a.staff_id = public.my_staff_id(p_store) and a.leave is not null
$$;
revoke execute on function public.my_leave_days(uuid) from public, anon;
grant execute on function public.my_leave_days(uuid) to authenticated;
