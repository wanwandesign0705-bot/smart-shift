-- 008：スタッフの「全体のシフト」（作業11で変更）
-- スタッフが、同じお店の全員の「公開済みのシフト」を見られるようにする。
-- 表（staff・shift_assignments）の守りは広げず、この関数が決まった項目だけを返す。
--   返すもの：名前、役職、並び順、日付、シフト区分
--   返さないもの：時給、入社日、扶養、学生か、メモ、希望休、ほかの人の有給（「休み」と同じに見せる）
--   公開していない期間のシフトは返さない
--   そのお店のスタッフ本人か店長でなければ、何も返さない
--
-- あわせて、スタッフの画面から給与見込をなくしたので、スタッフが自分の時給を読む関数 my_wage を消す（使わない権限は残さない）。
-- ※ 新しいアプリが公開されてから流してください（古いアプリは my_wage を呼ぶため）。
-- 2回流しても大丈夫です。

create or replace function public.shift_roster(p_store uuid)
returns table (staff_id uuid, name text, role text, sort_order smallint, work_date date, shift_type_id uuid)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.role, s.sort_order, a.work_date,
         case when a.leave is null then a.shift_type_id end
  from public.staff s
  left join public.shift_assignments a
         on a.staff_id = s.id and a.store_id = p_store
        and a.shift_type_id is not null and a.leave is null
        and public.is_published(p_store, a.work_date)
  where s.store_id = p_store and s.active
    and public.is_store_user(p_store)
  order by s.sort_order, s.id, a.work_date
$$;

revoke execute on function public.shift_roster(uuid) from public, anon;
grant execute on function public.shift_roster(uuid) to authenticated;

drop function if exists public.my_wage(uuid);
