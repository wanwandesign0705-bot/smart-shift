-- 009：ホーム画面のアプリへの引き継ぎ（PWA）
-- iPhone では、Safari とホーム画面に追加したアプリで、保存の場所が分かれる（Safari のログインは引き継がれない）。
-- そこで、参加済みのスタッフが Safari で開いている間に「30分だけ使える引き継ぎの合言葉」を作り、
-- ホーム画面のアプリは、その合言葉で参加し直す（中身は招待リンクと同じ。redeem_invite で使う）。
--   作れるのは、参加済みのスタッフ本人が、自分の分だけ
--   30分で使えなくなる。1回使うと使えなくなる。作り直すと前の合言葉は使えなくなる
--   1時間に作れるのは30個まで（いたずらで表が増えないように）
--   店長が出した招待リンクは消さない
-- 2回流しても大丈夫です。

create or replace function public.create_device_move() returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_staff public.staff;
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
begin
  select * into v_staff from public.staff where user_id = auth.uid() and active limit 1;
  if v_staff.id is null or auth.uid() is null then
    raise exception 'not_allowed: 参加しているスタッフだけが使えます' using errcode = '42501';
  end if;
  if (select count(*) from public.staff_invites
       where created_by = auth.uid() and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'too_many: しばらくしてから、もう一度開いてください' using errcode = 'P0001';
  end if;
  update public.staff_invites set used_at = now()
   where staff_id = v_staff.id and created_by = auth.uid() and used_at is null;
  insert into public.staff_invites (store_id, staff_id, token_hash, created_by, expires_at)
    values (v_staff.store_id, v_staff.id, encode(extensions.digest(v_token, 'sha256'), 'hex'), auth.uid(), now() + interval '30 minutes');
  return v_token;
end $$;

revoke execute on function public.create_device_move() from public, anon;
grant execute on function public.create_device_move() to authenticated;
