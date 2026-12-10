// テスト用の「偽の Supabase」。Playwright の通信の横取り（page.route）で使う。
// ログイン（/auth/v1）と、データベースの窓口（/rest/v1、PostgREST）のうち、このアプリが使う分だけを真似する。
// 送られた行は表ごとに覚えておくので、ページを開き直すと、保存した内容がそのまま読み込まれる。
// 守り（RLS）はここでは真似しない。守りは tests/schema-test.sql と tests/cloud-rows-test.sql で、本物と同じ DB で確かめる。

const PK = {
  stores: ['id'], store_members: ['store_id', 'user_id'], store_settings: ['store_id'], shift_types: ['id'], staff: ['id'],
  staff_private: ['staff_id'], shift_assignments: ['staff_id', 'work_date'], shift_publications: ['id'], consents: ['id'],
  staff_invites: ['id'], requests: ['id'], announcements: ['id'], announcement_reads: ['announcement_id', 'staff_id'],
  reservations: ['id'], paid_leave_grants: ['staff_id', 'grant_date'], subscriptions: ['store_id'], app_config: ['key'],
  platform_admins: ['user_id'], plan_events: ['id'], app_updates: ['id'],
};
// 日本時間の今日（本物の effective_plan と同じく、日本時間の日付で判定する）
const jstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const addMonths = (d, n) => { const [y, m, dd] = d.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + n, dd)); return t.toISOString().slice(0, 10); };
const LIMIT = { free: 5, standard: 30, pro: 100 };

// aal：'aal2' は2段階認証まで済ませたログイン（本物の Supabase の JWT と同じ名前）
function fakeJwt(sub, anon = false, aal = 'aal1') {
  const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  return b({ alg: 'HS256', typ: 'JWT' }) + '.' + b({ sub, role: 'authenticated', aud: 'authenticated', is_anonymous: anon, aal, amr: [{ method: aal === 'aal2' ? 'totp' : 'password', timestamp: Math.floor(Date.now() / 1000) }], exp: Math.floor(Date.now() / 1000) + 3600 }) + '.sig';
}
function claimsOf(h) {
  const t = (h['authorization'] || '').replace(/^Bearer /, '');
  try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()); } catch (e) { return {}; }
}
// 通信の Authorization から、だれが呼んだかを読む（ログイン前は null）
function callerOf(h) {
  const t = (h['authorization'] || '').replace(/^Bearer /, '');
  try { return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).sub || null; } catch (e) { return null; }
}

function createFake({ password = 'Tencho2026' } = {}) {
  const user = { id: '11111111-1111-4111-8111-111111111111', email: 'tencho@example.com', aud: 'authenticated', role: 'authenticated', is_anonymous: false, app_metadata: {}, user_metadata: {}, factors: [], created_at: new Date().toISOString() };
  const db = Object.fromEntries(Object.keys(PK).map(t => [t, []]));
  db.app_config = ['payment_link_standard_month', 'payment_link_standard_year', 'payment_link_pro_month', 'payment_link_pro_year', 'customer_portal_url', 'legal_version'].map(key => ({ key, value: '' }));
  // 本物の effective_plan と同じ判定
  function planOf(storeId) {
    const s = db.subscriptions.find(x => x.store_id === storeId), today = jstToday();
    if (!s) return null;
    if (s.status === 'trialing') return s.trial_ends_at >= today ? 'pro' : 'free';
    if (['standard', 'pro'].includes(s.plan) && ['active', 'canceling', 'past_due'].includes(s.status) && (!s.current_period_end || s.current_period_end >= today)) return s.plan;
    return 'free';
  }
  const log = [];
  const users = { [user.id]: user };    // 招待リンクで参加したスタッフ（匿名ログイン）もここに増える
  const totpCode = '123456';           // テストで使う認証アプリのコード
  const session = (u, aal = 'aal1') => ({ access_token: fakeJwt(u.id, u.is_anonymous, aal), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'refresh-' + u.id, user: u });
  const isAnon = id => !!(users[id] && users[id].is_anonymous);
  // スタッフ（匿名ログイン）から見える範囲を、本物の RLS と同じように絞る（守りそのものは SQL のテストで確かめる）
  // 運営者か（本物の is_platform_admin と同じく、2段階認証まで済ませたログインのときだけ）
  const isOps = h => { const c = claimsOf(h); return c.aal === 'aal2' && db.platform_admins.some(a => a.user_id === c.sub); };
  function visible(t, rows, caller, h) {
    if (t === 'app_updates') return isOps(h) ? rows : rows.filter(r => r.published);
    if (t === 'platform_admins') return rows.filter(r => r.user_id === caller);
    if (t === 'plan_events') return isOps(h) ? rows : [];
    if (!isAnon(caller)) return rows;
    const me = db.staff.find(s => s.user_id === caller);
    if (!me) return [];
    const mine = rows.filter(r => (r.store_id || (t === 'stores' ? r.id : null)) === me.store_id);
    if (['staff_private', 'store_settings', 'staff_invites', 'store_members', 'reservations', 'subscriptions', 'app_config'].includes(t)) return [];   // 契約と決済リンクも店長だけ（作業8）   // 予約は店長だけ（005）
    if (t === 'paid_leave_grants') return mine.filter(g => g.staff_id === me.id);
    if (t === 'staff') return mine.filter(s => s.id === me.id);              // 名簿は自分の1行だけ（003）
    if (t === 'requests') return mine.filter(x => x.staff_id === me.id);     // 申請は自分の分だけ（004）
    if (t === 'announcement_reads') return mine.filter(x => x.staff_id === me.id);
    if (t === 'shift_assignments') {                                         // シフトは自分の公開済みの分だけ（003）
      const pubs = db.shift_publications.filter(p => p.store_id === me.store_id);
      return mine.filter(c => c.staff_id === me.id && pubs.some(p => c.work_date >= p.start_date && c.work_date <= p.end_date));
    }
    return mine;
  }
  const fail = {};                      // fail[table] = 'staff_limit_exceeded …' など。次の書き込みを1回だけ失敗させる
  let seq = 1;

  const key = (t, r) => PK[t].map(k => r[k]).join('|');
  function parseFilters(url) {
    const f = [];
    for (const [k, v] of url.searchParams) {
      if (['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'].includes(k)) continue;
      const m = v.match(/^(eq|in)\.(.*)$/);
      if (!m) continue;
      const vals = m[1] === 'in' ? m[2].replace(/^\(|\)$/g, '').split(',').map(s => s.replace(/^"|"$/g, '')) : [m[2]];
      f.push(r => vals.includes(String(r[k])));
    }
    return r => f.every(fn => fn(r));
  }
  function embed(t, rows) {
    if (t === 'store_members') return rows.map(r => ({ ...r, stores: db.stores.find(s => s.id === r.store_id) || null }));
    return rows;
  }

  async function handle(route) {
    const req = route.request(), url = new URL(req.url()), p = url.pathname, method = req.method(), h = req.headers();
    let body = null; try { body = req.postDataJSON(); } catch (e) { body = req.postData(); }
    log.push({ method, path: p, search: url.search, body, headers: h });
    const json = (status, data, extra = {}) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data), headers: extra });

    // ---- ログイン ----
    if (p === '/auth/v1/signup' && !body.email) {           // 匿名ログイン（招待リンクのスタッフ）
      const u = { id: '33333333-3333-4333-8333-' + String(seq++).padStart(12, '0'), aud: 'authenticated', role: 'authenticated', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
      users[u.id] = u;
      return json(200, session(u));
    }
    if (p === '/auth/v1/signup') return json(200, { ...user, email: body.email, email_confirmed_at: null, identities: [{}] });
    if (p === '/auth/v1/token') {
      if (body.password !== password) return json(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      return json(200, session(user));
    }
    // ---- 2段階認証（認証アプリ） ----
    const mfaUser = () => users[callerOf(h)];
    if (p === '/auth/v1/factors' && method === 'POST') {
      const u = mfaUser(), id = '44444444-4444-4444-8444-' + String(seq++).padStart(12, '0');
      u.factors = (u.factors || []).concat([{ id, factor_type: 'totp', status: 'unverified', friendly_name: body.friendly_name || '', created_at: new Date().toISOString(), updated_at: new Date().toISOString() }]);
      return json(200, { id, type: 'totp', friendly_name: body.friendly_name || '', totp: { qr_code: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>', secret: 'TESTSECRET234567', uri: 'otpauth://totp/test' } });
    }
    let fm;
    if ((fm = p.match(/^\/auth\/v1\/factors\/([^/]+)$/)) && method === 'DELETE') { const u = mfaUser(); u.factors = (u.factors || []).filter(f => f.id !== fm[1]); return json(200, { id: fm[1] }); }
    if ((fm = p.match(/^\/auth\/v1\/factors\/([^/]+)\/challenge$/))) return json(200, { id: 'ch-' + seq++, type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 });
    if ((fm = p.match(/^\/auth\/v1\/factors\/([^/]+)\/verify$/))) {
      const u = mfaUser(), f = (u.factors || []).find(x => x.id === fm[1]);
      if (!f || body.code !== totpCode) return json(422, { code: 422, error_code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' });
      f.status = 'verified';
      return json(200, session(u, 'aal2'));
    }
    if (p === '/auth/v1/user') { const u = users[callerOf(h)]; return u ? json(200, u) : json(401, { msg: 'invalid JWT' }); }
    if (p === '/auth/v1/logout') return route.fulfill({ status: 204, body: '' });
    if (p === '/auth/v1/recover') return json(200, {});

    // ---- 関数 ----
    if (p === '/rest/v1/rpc/create_store') {
      const id = '22222222-2222-4222-8222-' + String(seq++).padStart(12, '0');
      db.stores.push({ id, name: body.p_name, industry: body.p_industry, company_size: body.p_company_size, request_deadline: 20 });
      db.store_members.push({ store_id: id, user_id: user.id, role: 'owner' });
      db.subscriptions.push({ store_id: id, plan: 'free', status: 'trialing', billing_cycle: null, trial_ends_at: addMonths(jstToday(), 2), current_period_end: null, founding_member: false });
      db.store_settings.push({ store_id: id, span: 'm1', need: [3, 3, 3, 3, 3, 3, 3], bonus: { fri: 0, sat: 0, end: 0 }, patterns: [], budget: 0, rules: { maxRun: 6, interval: 11 } });
      return json(200, id);
    }

    const caller = callerOf(h);
    if (p === '/rest/v1/rpc/create_invite') {
      const st = db.staff.find(s => s.id === body.p_staff);
      if (!st || caller !== user.id) return json(400, { code: '42501', message: 'not_allowed: この店のスタッフではありません' });
      db.staff_invites.forEach(i => { if (i.staff_id === st.id && !i.used_at) i.used_at = new Date().toISOString(); });
      const token = 'tok' + String(seq++).padStart(45, '0');
      db.staff_invites.push({ id: 'inv' + seq, store_id: st.store_id, staff_id: st.id, token_hash: 'hash(' + token + ')', expires_at: new Date(Date.now() + 7 * 864e5).toISOString(), used_at: null });
      return json(200, token);
    }
    if (p === '/rest/v1/rpc/create_device_move') {   // 009：参加済みのスタッフ本人が、30分だけ使える引き継ぎの合言葉を作る
      const st = caller && db.staff.find(s => s.user_id === caller && s.active !== false);
      if (!st) return json(400, { code: '42501', message: 'not_allowed: 参加しているスタッフだけが使えます' });
      db.staff_invites.forEach(i => { if (i.staff_id === st.id && i.created_by === caller && !i.used_at) i.used_at = new Date().toISOString(); });
      const token = require('crypto').randomBytes(24).toString('hex');
      db.staff_invites.push({ id: 'inv' + seq++, store_id: st.store_id, staff_id: st.id, token_hash: 'hash(' + token + ')', created_by: caller, expires_at: new Date(Date.now() + 30 * 60000).toISOString(), used_at: null });
      return json(200, token);
    }
    if (p === '/rest/v1/rpc/redeem_invite') {
      const inv = db.staff_invites.find(i => i.token_hash === 'hash(' + body.p_token + ')' && !i.used_at && i.expires_at > new Date().toISOString());
      if (!caller) return json(401, { code: '42501', message: 'not_allowed: ログインが必要です' });
      if (!inv) return json(400, { code: 'P0001', message: 'invalid_invite: 招待リンクが無効か、期限切れです。店長に再発行を頼んでください' });
      db.staff.forEach(s => { if (s.user_id === caller) s.user_id = null; });
      db.staff.find(s => s.id === inv.staff_id).user_id = caller;
      inv.used_at = new Date().toISOString();
      return json(200, inv.staff_id);
    }
    if (p === '/rest/v1/rpc/take_swap') {
      const me = db.staff.find(x => x.user_id === caller), q = db.requests.find(x => x.id === body.p_request);
      if (!me || !q) return json(400, { code: '42501', message: 'not_allowed: この店のスタッフではありません' });
      if (q.kind !== 'swap' || q.status !== 'open') return json(400, { code: 'P0001', message: 'not_open: この交代はもう募集していません' });
      if (q.staff_id === me.id) return json(400, { code: 'P0001', message: 'not_allowed: 自分の交代募集は引き受けられません' });
      q.taker_staff_id = me.id; q.status = 'pending'; q.taken_at = new Date().toISOString();
      return json(200, null);
    }
    if (p === '/rest/v1/rpc/swap_board') {                    // 本物の swap_board と同じ形（理由は返さない）
      const me = db.staff.find(x => x.user_id === caller && x.store_id === body.p_store);
      if (!me) return json(200, []);
      const today = new Date().toISOString().slice(0, 10), nm = id => (db.staff.find(x => x.id === id) || {}).name || null;
      const rows = db.requests.filter(q => q.store_id === body.p_store && q.kind === 'swap' &&
        ((q.status === 'open' && q.staff_id !== me.id && q.work_date >= today) || q.taker_staff_id === me.id || q.staff_id === me.id));
      return json(200, rows.map(q => {
        const t = db.shift_types.find(x => x.id === q.shift_type_id) || {}, mineQ = q.staff_id === me.id;
        return { request_id: q.id, relation: mineQ ? 'mine' : q.taker_staff_id === me.id ? 'taken' : 'open', work_date: q.work_date,
          shift_name: t.name || null, shift_time: t.time_range || null, status: q.status,
          other_staff_id: mineQ ? q.taker_staff_id : q.staff_id, other_name: mineQ ? nm(q.taker_staff_id) : nm(q.staff_id), created_at: q.created_at };
      }));
    }
    if (p === '/rest/v1/rpc/my_leave_days') {
      const me = db.staff.find(x => x.user_id === caller && x.store_id === body.p_store);
      return json(200, me ? db.shift_assignments.filter(c => c.staff_id === me.id && c.leave).map(c => ({ work_date: c.work_date, leave: c.leave })) : []);
    }
    if (p === '/rest/v1/rpc/ops_store_list') {
      if (!isOps(h)) return json(400, { code: '42501', message: 'not_allowed: 運営者だけが使えます（2段階認証が必要です）' });
      return json(200, db.stores.map(st => {
        const s = db.subscriptions.find(x => x.store_id === st.id) || {}, m = db.store_members.find(x => x.store_id === st.id), plan = planOf(st.id) || 'free';
        return { store_id: st.id, name: st.name, industry: st.industry, created_at: st.created_at || new Date().toISOString(), owner_email: m && users[m.user_id] ? users[m.user_id].email : null,
          staff_count: db.staff.filter(x => x.store_id === st.id && x.active).length, staff_limit: LIMIT[plan], effective_plan: plan,
          plan: s.plan, status: s.status, billing_cycle: s.billing_cycle, trial_ends_at: s.trial_ends_at, current_period_end: s.current_period_end,
          founding_member: !!s.founding_member, stripe_customer_id: s.stripe_customer_id || null, stripe_subscription_id: s.stripe_subscription_id || null };
      }));
    }
    if (p === '/rest/v1/rpc/ops_set_plan') {
      if (!isOps(h)) return json(400, { code: '42501', message: 'not_allowed: プランを変えられるのは運営者だけです' });
      if (!String(body.p_reason || '').trim()) return json(400, { code: 'P0001', message: 'reason_required: 変更の理由を入れてください' });
      const s = db.subscriptions.find(x => x.store_id === body.p_store), before = { ...s };
      Object.assign(s, { plan: body.p_plan, status: body.p_status, current_period_end: body.p_current_period_end ?? null,
        billing_cycle: body.p_billing_cycle ?? s.billing_cycle, trial_ends_at: body.p_trial_ends_at ?? s.trial_ends_at,
        stripe_customer_id: body.p_stripe_customer_id ?? s.stripe_customer_id ?? null, stripe_subscription_id: body.p_stripe_subscription_id ?? s.stripe_subscription_id ?? null,
        founding_member: body.p_founding_member ?? s.founding_member });
      db.plan_events.push({ id: seq++, store_id: s.store_id, reason: body.p_reason, before, after: { ...s }, created_at: new Date(Date.now() + seq).toISOString() });
      return route.fulfill({ status: 204, body: '' });
    }
    if (p === '/rest/v1/rpc/effective_plan') {
      const st = db.stores.find(s => s.id === body.p_store);
      const mine = st && (db.store_members.some(m => m.store_id === st.id && m.user_id === caller) || db.staff.some(s => s.store_id === st.id && s.user_id === caller));
      return json(200, mine ? planOf(st.id) : null);
    }
    if (p === '/rest/v1/rpc/shift_roster') {   // 008：同じお店の全員の、公開済みのシフトの区分だけ（有給・希望休・メモ・時給は返さない）
      const sid = body.p_store;
      const mine = db.store_members.some(m => m.store_id === sid && m.user_id === caller) || db.staff.some(s => s.store_id === sid && s.user_id === caller && s.active !== false);
      if (!mine) return json(200, []);
      const pubs = db.shift_publications.filter(x => x.store_id === sid), isPub = d => pubs.some(x => d >= x.start_date && d <= x.end_date);
      const out = [];
      for (const s of db.staff.filter(x => x.store_id === sid && x.active !== false).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))) {
        const cells = db.shift_assignments.filter(a => a.staff_id === s.id && a.shift_type_id && !a.leave && isPub(a.work_date));
        if (!cells.length) out.push({ staff_id: s.id, name: s.name, role: s.role || '', sort_order: s.sort_order || 0, work_date: null, shift_type_id: null });
        for (const a of cells) out.push({ staff_id: s.id, name: s.name, role: s.role || '', sort_order: s.sort_order || 0, work_date: a.work_date, shift_type_id: a.shift_type_id });
      }
      return json(200, out);
    }

    // ---- 表 ----
    const t = p.replace('/rest/v1/', '');
    if (!PK[t]) return json(404, { message: 'テストで用意していない通信: ' + method + ' ' + p });
    const match = parseFilters(url);
    if ((method === 'POST' || method === 'PATCH' || method === 'DELETE') && fail[t]) {
      const m = fail[t]; delete fail[t];
      return json(400, { code: 'P0001', message: m, details: null, hint: null });
    }
    if (method === 'GET' || method === 'HEAD') {
      let rows = embed(t, visible(t, db[t], caller, h).filter(match));
      const order = url.searchParams.get('order');
      if (order) { const [col, dir] = order.split('.'); rows = [...rows].sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (dir === 'desc' ? -1 : 1)); }
      const range = (h['range'] || '').match(/(\d+)-(\d+)/);
      const off = +(url.searchParams.get('offset') || (range ? range[1] : 0)), lim = url.searchParams.get('limit') ? +url.searchParams.get('limit') : range ? +range[2] - +range[1] + 1 : 1000;
      rows = rows.slice(off, off + Math.min(lim, 1000));      // 本物の Supabase と同じく、1回に返すのは最大1000行
      if ((h['accept'] || '').includes('vnd.pgrst.object')) {
        if (rows.length !== 1 && !url.searchParams.has('limit')) {
          if (rows.length === 0 && (h['accept'] || '').includes('nulls=stripped')) return json(200, null);
          if (rows.length === 0) return json(406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' });
        }
        return json(200, rows[0] ?? null);
      }
      return json(200, rows, { 'content-range': `${off}-${off + rows.length - 1}/*` });
    }
    if (method === 'POST') {
      const list = Array.isArray(body) ? body : [body];
      const upsert = (h['prefer'] || '').includes('resolution=merge-duplicates'), ignore = (h['prefer'] || '').includes('resolution=ignore-duplicates');
      for (const r0 of list) {
        const r = { ...r0 };
        if (t === 'shift_publications' && !r.id) { r.id = 'pub' + seq++; r.published_at = r.published_at || new Date().toISOString(); }
        if (t === 'consents' && !r.id) r.id = seq++;
        if (t === 'app_updates') { r.id = r.id || '55555555-5555-4555-8555-' + String(seq++).padStart(12, '0'); r.created_at = r.created_at || new Date(Date.now() + seq).toISOString(); r.published = !!r.published; }
        if (t === 'staff' && r.active === undefined) r.active = true;   // 本物の DB の初期値（default true）と同じ
        if (t === 'staff' && r.active && !db.staff.some(x => x.id === r.id)) {   // 本物のトリガー（check_staff_limit）と同じく、上限を超える登録は止める
          const plan = planOf(r.store_id) || 'free', n = db.staff.filter(x => x.store_id === r.store_id && x.active).length;
          if (n >= LIMIT[plan]) return json(400, { code: 'P0001', message: `staff_limit_exceeded: ${plan} プランのスタッフ上限は ${LIMIT[plan]} 名です`, details: null, hint: null });
        }
        if ((t === 'requests' || t === 'announcements') && !r.created_at) r.created_at = new Date(Date.now() + seq++).toISOString();
        if (t === 'requests') { r.taker_staff_id = r.taker_staff_id ?? null; r.note = r.note ?? ''; }
        const i = db[t].findIndex(x => key(t, x) === key(t, r));
        if (i >= 0 && ignore) continue;
        if (i >= 0) { if (!upsert) return json(409, { code: '23505', message: 'duplicate key value violates unique constraint' }); db[t][i] = { ...db[t][i], ...r }; }
        else db[t].push(r);
      }
      return route.fulfill({ status: 201, body: '' });
    }
    if (method === 'PATCH') { db[t] = db[t].map(r => (match(r) ? { ...r, ...body } : r)); return route.fulfill({ status: 204, body: '' }); }
    if (method === 'DELETE') {
      if (t === 'staff') {                                   // 本物と同じく、名簿を消すと時給とシフトも消える
        const gone = new Set(db.staff.filter(match).map(r => r.id));
        db.staff_private = db.staff_private.filter(r => !gone.has(r.staff_id));
        db.shift_assignments = db.shift_assignments.filter(r => !gone.has(r.staff_id));
      }
      if (t === 'shift_types') {                             // シフト区分を消すと、その区分のシフトは「区分なし」になる
        const gone = new Set(db.shift_types.filter(match).map(r => r.id));
        db.shift_assignments.forEach(r => { if (gone.has(r.shift_type_id)) r.shift_type_id = null; });
      }
      db[t] = db[t].filter(r => !match(r));
      return route.fulfill({ status: 204, body: '' });
    }
    return json(405, { message: method });
  }

  const sent = (path, method) => log.filter(r => r.path === path && (!method || r.method === method));
  return { handle, db, log, sent, fail, user, users, password, planOf, totpCode };
}

module.exports = { createFake };
