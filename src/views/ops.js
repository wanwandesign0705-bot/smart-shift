// このファイルの関数・定数は main.js で window に登録され、画面の onclick と他のファイルから名前だけで呼べます。
/* ===================== 運営者画面（/ops、作業9） =====================
   開けるのは platform_admins に登録したアカウントだけ。さらに2段階認証（認証アプリの6桁のコード）を毎回求める。
   できること：店舗の一覧と検索・絞り込み、契約の変更（理由は必須・履歴が残る）、有効化のお知らせメールの文面、
              決済リンクと顧客ポータルの URL の登録、運営からのお知らせ（メンテナンス・今後の予定・更新）の下書きと公開
   できないこと：各店のスタッフの名前・時給・シフトを見ること（データベースが返さない）
*/
export const OPS_STATUS = { trialing: 'トライアル', active: '契約中', canceling: '解約予定', past_due: '支払いの失敗', canceled: '解約済み' };
export const OPS_PLAN = { free: 'フリー', standard: 'スタンダード', pro: 'プロ' };
export const OPS_KEYS = [
  ['payment_link_standard_month', 'スタンダード・月払いの決済リンク', 'https://buy.stripe.com/...'],
  ['payment_link_standard_year', 'スタンダード・年払いの決済リンク', 'https://buy.stripe.com/...'],
  ['payment_link_pro_month', 'プロ・月払いの決済リンク', 'https://buy.stripe.com/...'],
  ['payment_link_pro_year', 'プロ・年払いの決済リンク', 'https://buy.stripe.com/...'],
  ['customer_portal_url', '顧客ポータル（請求書・領収書・解約）のリンク', 'https://billing.stripe.com/p/login/...'],
];
export const OPS_KIND = { maintenance: 'メンテナンス', roadmap: '今後の予定', release: '更新のお知らせ' };
const STRIPE_URL = /^https:\/\/(buy|billing)\.stripe\.com\/[A-Za-z0-9_/-]+$/;
const daysTo = d => d ? Math.round((pd(d) - todayD()) / 864e5) : null;
const v = id => (($(id) || {}).value || '').trim();

/** /ops を開いたとき（main.js から） */
export function startOps() {
  opsMode = true;
  ops = { step: 'loading', view: 'stores', q: '', filter: 'all', sel: null, stores: [], events: [], cfg: [], updates: [], msg: '', busy: false, mfa: null, editUpd: null, running: false };
  render();
}

/** ログインの状態に合わせて、次の画面を決める（ログインし直したときにも呼ばれる） */
export async function opsRefresh() {
  if (!ops || ops.running) return;
  if (!acct.user || acct.user.is_anonymous) { ops.step = 'login'; render(); return; }
  ops.running = true;
  try {
    if (!(await opsRegistered())) ops.step = 'notops';
    else {
      const m = await mfaState();
      if (m.state === 'ok') { ops.step = 'ready'; await opsLoad(); }
      else if (m.state === 'needs') { ops.mfa = { factorId: m.factorId }; ops.step = 'code'; }
      else if (ops.step !== 'enroll' || !ops.mfa) { ops.mfa = await mfaEnroll(); ops.step = 'enroll'; }
    }
  } catch (e) { ops.msg = accountError(e); }
  finally { ops.running = false; }
  render();
}

async function opsLoad() {
  const [stores, cfg, updates] = await Promise.all([opsStores(), opsConfig(), opsUpdates()]);
  ops.stores = stores; ops.cfg = cfg; ops.updates = updates;
  if (ops.sel) { ops.sel = stores.find(s => s.store_id === ops.sel.store_id) || null; if (ops.sel) ops.events = await opsEvents(ops.sel.store_id); }
}

// fresh：保存できたら、入力欄を今の値で描き直す（理由の欄などを空に戻す）
async function opsBusy(fn, done, fresh) {
  if (ops.busy) return;
  ops.busy = true; ops.msg = ''; render();
  try { await fn(); if (done) toast(done); }
  catch (e) { ops.msg = accountError(e); }
  finally { ops.busy = false; render(!!fresh && !ops.msg); }
}

/* ---------- 2段階認証 ---------- */
export function opsVerify() {
  const code = v('f_mfa').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) { ops.msg = '認証アプリに出ている6桁の数字を入れてください。'; render(); return; }
  opsBusy(async () => {
    await mfaVerify(ops.mfa.factorId, code);
    ops.step = 'ready'; await opsLoad();
  });
}

/* ---------- 店舗の一覧 ---------- */
export function opsFilterOf(s) {
  const left = daysTo(s.trial_ends_at);
  return {
    trial7: s.status === 'trialing' && left !== null && left >= 0 && left < 7,
    canceling: s.status === 'canceling',
    past_due: s.status === 'past_due',
    over: s.staff_count > s.staff_limit,
  };
}
export function opsList() {
  const q = ops.q.toLowerCase();
  return ops.stores.filter(s => (ops.filter === 'all' || opsFilterOf(s)[ops.filter])
    && (!q || [s.store_id, s.owner_email, s.name].some(x => String(x || '').toLowerCase().includes(q))));
}
export function opsOpen(i) {
  const s = opsList()[i]; if (!s) return;
  ops.sel = s; ops.events = []; ops.msg = ''; render(true);
  opsEvents(s.store_id).then(ev => { ops.events = ev; render(); }).catch(e => { ops.msg = accountError(e); render(); });
}
export function opsBack() { ops.sel = null; ops.msg = ''; render(true); }

const planChip = s => `<span class="chip ${s.effective_plan === 'free' ? '' : 'a'}">${OPS_PLAN[s.effective_plan] || '―'}</span>`;
const statusChip = s => `<span class="chip ${s.status === 'past_due' ? 'bad' : s.status === 'canceling' ? 'warn' : s.status === 'active' ? 'ok' : ''}">${OPS_STATUS[s.status] || '―'}</span>`;

function opsStoresView() {
  const F = [['all', 'すべて'], ['trial7', 'トライアル残り7日以内'], ['canceling', '解約予定'], ['past_due', '支払いの失敗'], ['over', '上限超え']];
  const list = opsList();
  return `<div class="card"><div class="row between" style="margin-bottom:10px"><h2 style="margin:0">店舗の一覧（${ops.stores.length}店）</h2><button class="b2" onclick="opsReload()">読み直す</button></div>
  <input id="f_oq" class="au-i" placeholder="店舗ID・店長のメール・店舗名で検索" value="${esc(ops.q)}" oninput="ops.q=this.value;render()" style="width:100%;margin-bottom:10px">
  <div class="row" style="margin-bottom:12px">${F.map(([k, l]) => `<button class="${ops.filter === k ? 'b' : 'b2'}" onclick="ops.filter='${k}';render()">${l}${k === 'all' ? '' : `（${ops.stores.filter(s => opsFilterOf(s)[k]).length}）`}</button>`).join('')}</div>
  ${list.length ? `<div class="tw"><table class="t"><thead><tr><th>店舗名</th><th>店長のメール</th><th>業種</th><th class="num">スタッフ</th><th>実効プラン</th><th>状態</th><th>トライアル終了</th><th>期間の終わり</th><th></th></tr></thead><tbody>
  ${list.map((s, i) => `<tr><td><b>${esc(s.name)}</b></td><td class="small">${esc(s.owner_email || '')}</td><td class="small">${esc(s.industry || '')}</td>
   <td class="num">${s.staff_count} / ${s.staff_limit}${s.staff_count > s.staff_limit ? ' <span class="chip bad">超え</span>' : ''}</td><td>${planChip(s)}</td><td>${statusChip(s)}</td>
   <td class="small">${s.trial_ends_at ? fmtY(s.trial_ends_at) : ''}</td><td class="small">${s.current_period_end ? fmtY(s.current_period_end) : ''}</td>
   <td><button class="b2" onclick="opsOpen(${i})">開く</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">当てはまる店舗はありません</div>'}</div>`;
}
export function opsReload() { opsBusy(opsLoad, '読み直しました'); }

/* ---------- 店舗の詳細と契約の変更 ---------- */
export function opsPreset(k) {
  const set = (id, val) => { const e = $(id); if (e) { if (e.type === 'checkbox') e.checked = val; else e.value = val; } };
  if (k === 'activate') { set('f_os', 'active'); set('f_ope', ''); set('f_or', '入金確認'); if (v('f_op') === 'free') set('f_op', 'standard'); if (!v('f_oc')) set('f_oc', 'month'); }
  if (k === 'cancel') { set('f_os', 'canceling'); set('f_or', '解約の連絡（顧客ポータル）'); $('f_ope') && $('f_ope').focus(); }
  if (k === 'extend') { const d = ops.sel.trial_ends_at ? pd(ops.sel.trial_ends_at) : todayD(); d.setDate(d.getDate() + 14); set('f_ote', iso(d)); set('f_or', 'トライアル延長'); }
}
export function opsSave() {
  const s = ops.sel, p = {
    plan: v('f_op'), status: v('f_os'), billingCycle: v('f_oc'), periodEnd: v('f_ope'), trialEnd: v('f_ote'),
    customerId: v('f_ocu'), subscriptionId: v('f_osu'), founding: !!($('f_of') || {}).checked, reason: v('f_or'),
  };
  const bad = !p.reason ? '変更の理由を入れてください（履歴に残ります）。'
    : p.status === 'canceling' && !p.periodEnd ? '解約予定のときは、期間の終わり（Stripe の解約日）を入れてください。'
    : ['active', 'canceling', 'past_due'].includes(p.status) && p.plan === 'free' ? '契約中・解約予定・支払いの失敗のときは、スタンダードかプロを選んでください。'
    : p.customerId && !/^cus_[A-Za-z0-9]+$/.test(p.customerId) ? '顧客ID は cus_ で始まります。'
    : p.subscriptionId && !/^sub_[A-Za-z0-9]+$/.test(p.subscriptionId) ? 'サブスクリプションID は sub_ で始まります。' : '';
  if (bad) { ops.msg = bad; render(); return; }
  opsBusy(async () => { await opsSetPlan(s.store_id, p); await opsLoad(); }, '保存しました（履歴に残りました）', true);
}
export function opsMail(s) {
  const nm = OPS_PLAN[s.effective_plan] || '', cy = s.billing_cycle === 'year' ? '年払い' : '月払い';
  return `件名：【Smart Shift】${nm}プランが有効になりました

${s.name} ご担当者様

このたびは Smart Shift をお申し込みいただき、ありがとうございます。
お支払いを確認し、${nm}プラン（${cy}）を有効にしました。
アプリを開き直すと、${nm}プランの機能をお使いいただけます。

・請求書・領収書の確認、カード情報の変更、解約は、アプリの「プラン・お支払い」→「請求書・領収書・解約」からできます。
・ご不明な点は、このメールにご返信ください。

Smart Shift 運営
${location.origin}/`;
}
export function opsCopy(id) {
  const e = $(id); if (!e) return;
  const t = e.value !== undefined && e.tagName !== 'DIV' ? e.value : e.textContent;
  (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('コピーしました'), () => { e.select && e.select(); toast('選んだ状態にしました。⌘C（Ctrl+C）でコピーしてください'); });
}
const evSummary = o => o ? [OPS_PLAN[o.plan] || o.plan, OPS_STATUS[o.status] || o.status, o.billing_cycle === 'year' ? '年払い' : o.billing_cycle === 'month' ? '月払い' : '',
  o.trial_ends_at ? 'トライアル〜' + fmtY(o.trial_ends_at) : '', o.current_period_end ? '期間の終わり ' + fmtY(o.current_period_end) : ''].filter(Boolean).join('・') : '（なし）';

function opsDetailView() {
  const s = ops.sel, sel = (id, cur, opts) => `<select id="${id}" class="au-i">${opts.map(([k, l]) => `<option value="${k}" ${k === (cur || '') ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const fld = (id, label, inner) => `<label class="f">${label}${inner}</label>`;
  return `<div class="row" style="margin-bottom:12px"><button class="b2" onclick="opsBack()">← 一覧に戻る</button></div>
  <div class="card"><div class="row between"><div><h2 style="margin:0">${esc(s.name)}</h2><div class="small muted">${esc(s.owner_email || '')}・${esc(s.industry || '')}・登録 ${fmtY(String(s.created_at).slice(0, 10))}</div></div>
   <div class="row">${planChip(s)}${statusChip(s)}${s.founding_member ? '<span class="chip a">創業メンバー</span>' : ''}</div></div>
   <div class="row small" style="margin-top:10px"><span>店舗ID <code id="f_oid">${esc(s.store_id)}</code></span><button class="b3" onclick="opsCopy('f_oid')">コピー</button><span>スタッフ ${s.staff_count} / ${s.staff_limit}名</span></div></div>
  <div class="card"><h2>契約を変える</h2>
   <div class="row" style="margin-bottom:10px"><button class="b2" onclick="opsPreset('activate')">入金確認で有効にする</button><button class="b2" onclick="opsPreset('cancel')">解約の連絡が来た</button><button class="b2" onclick="opsPreset('extend')">トライアルを14日延ばす</button></div>
   <div class="row">
    ${fld('f_op', 'プラン', sel('f_op', s.plan, [['free', 'フリー'], ['standard', 'スタンダード'], ['pro', 'プロ']]))}
    ${fld('f_os', '状態', sel('f_os', s.status, Object.entries(OPS_STATUS)))}
    ${fld('f_oc', '支払い周期', sel('f_oc', s.billing_cycle, [['', '（なし）'], ['month', '月払い'], ['year', '年払い']]))}
   </div><div class="row">
    ${fld('f_ope', '期間の終わり（契約中は空欄。解約予定のときだけ Stripe の解約日）', `<input id="f_ope" class="au-i" type="date" value="${esc(s.current_period_end || '')}">`)}
    ${fld('f_ote', 'トライアル終了日', `<input id="f_ote" class="au-i" type="date" value="${esc(s.trial_ends_at || '')}">`)}
   </div><div class="row">
    ${fld('f_ocu', '顧客ID（cus_…）', `<input id="f_ocu" class="au-i" value="${esc(s.stripe_customer_id || '')}" placeholder="cus_...">`)}
    ${fld('f_osu', 'サブスクリプションID（sub_…）', `<input id="f_osu" class="au-i" value="${esc(s.stripe_subscription_id || '')}" placeholder="sub_...">`)}
   </div>
   <label class="row" style="margin:8px 0"><input type="checkbox" id="f_of" ${s.founding_member ? 'checked' : ''}><span class="small">創業メンバー</span></label>
   ${fld('f_or', '変更の理由（必須・履歴に残ります）', `<input id="f_or" class="au-i" maxlength="200" placeholder="例：入金確認">`)}
   <div class="row" style="margin-top:10px"><button class="b" onclick="opsSave()" ${ops.busy ? 'disabled' : ''}>${ops.busy ? '保存中…' : '保存する'}</button></div>
   <p class="xs muted" style="margin-top:8px">支払い周期・トライアル終了日・Stripe の ID は、空欄にすると前の値のままです。期間の終わりは、空欄にすると「契約中（期限なし）」になります。</p></div>
  <div class="card"><div class="row between"><h2 style="margin:0">有効化のお知らせメール（文面）</h2><button class="b2" onclick="opsCopy('f_omail')">コピー</button></div>
   <textarea id="f_omail" class="au-i" rows="12" readonly style="width:100%;height:auto;min-height:280px;margin-top:10px;font-size:13px;line-height:1.6">${esc(opsMail(s))}</textarea>
   <p class="xs muted">宛先：${esc(s.owner_email || '')}。プランを有効にして保存したあとに送ってください。</p></div>
  <div class="card"><h2>変更の履歴</h2>${ops.events.length ? `<div class="tw"><table class="t"><thead><tr><th>日時</th><th>理由</th><th>変更前</th><th>変更後</th></tr></thead><tbody>
   ${ops.events.map(e => `<tr><td class="small">${fmtDT(e.created_at)}</td><td>${esc(e.reason)}</td><td class="small">${esc(evSummary(e.before))}</td><td class="small">${esc(evSummary(e.after))}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">履歴を読み込んでいます…</div>'}</div>`;
}

/* ---------- 決済リンク ---------- */
function opsLinksView() {
  const val = k => ((ops.cfg.find(c => c.key === k) || {}).value || '');
  return `<div class="card"><h2>決済リンクと顧客ポータル</h2>
  <p class="small muted" style="margin-bottom:10px">Stripe の管理画面で作ったリンクを貼ります。店長のプラン画面の「申し込む」ボタンは、ここのリンクに店舗IDと店長のメールを付けて開きます。空欄のプランは「準備中」と出ます。</p>
  <div class="stack">${OPS_KEYS.map(([k, l, ph]) => `<label class="f">${l}${val(k).includes('/test_') ? ' <span class="chip warn">テストモード</span>' : ''}<input id="f_ol_${k}" class="au-i" placeholder="${ph}" value="${esc(val(k))}"></label>`).join('')}</div>
  <div class="row" style="margin-top:12px"><button class="b" onclick="opsSaveLinks()" ${ops.busy ? 'disabled' : ''}>保存する</button></div>
  <p class="xs muted" style="margin-top:8px">決済リンクの「支払い後の移動先」には <code>${esc(location.origin)}/billing/thanks</code> を設定してください。</p></div>`;
}
export function opsSaveLinks() {
  const changed = {};
  for (const [k, l] of OPS_KEYS) {
    const now = v('f_ol_' + k), was = ((ops.cfg.find(c => c.key === k) || {}).value || '');
    if (now && !STRIPE_URL.test(now)) { ops.msg = `「${l}」は、https://buy.stripe.com/ か https://billing.stripe.com/ で始まる URL を入れてください。`; render(); return; }
    if (now !== was) changed[k] = now;
  }
  if (!Object.keys(changed).length) { toast('変更はありません'); return; }
  opsBusy(async () => { await opsSaveConfig(changed); ops.cfg = await opsConfig(); }, '保存しました', true);
}

/* ---------- 運営からのお知らせ ---------- */
const toLocal = s => { if (!s) return ''; const d = new Date(s); return isNaN(d) ? '' : `${iso(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fromLocal = s => s ? new Date(s).toISOString() : null;
export function opsEditUpd(i) { ops.editUpd = i === -1 ? { kind: 'maintenance', title: '', body: '', version: '', starts_at: null, ends_at: null, published: false } : { ...ops.updates[i] }; ops.msg = ''; render(true); }
export function opsSaveUpd(publish) {
  const u = ops.editUpd, row = { kind: v('f_uk'), title: v('f_ut'), body: v('f_ub'), version: v('f_uv') || null, starts_at: fromLocal(v('f_us')), ends_at: fromLocal(v('f_ue')), published: !!publish };
  if (!row.title) { ops.msg = '題名を入れてください。'; render(); return; }
  if (row.kind === 'maintenance' && !row.starts_at) { ops.msg = 'メンテナンスは開始の日時を入れてください。'; render(); return; }
  if (row.starts_at && row.ends_at && row.ends_at < row.starts_at) { ops.msg = '終了は開始より後にしてください。'; render(); return; }
  if (u.id) row.id = u.id;
  opsBusy(async () => { await opsSaveUpdate(row); ops.updates = await opsUpdates(); ops.editUpd = null; }, publish ? '公開しました' : '下書きを保存しました', true);
}
export function opsTogglePub(i) { const u = ops.updates[i]; opsBusy(async () => { await opsSaveUpdate({ id: u.id, published: !u.published }); ops.updates = await opsUpdates(); }, u.published ? '非公開に戻しました' : '公開しました'); }
export function opsDelUpd(i) { const u = ops.updates[i]; if (!confirm(`「${u.title}」を削除します。よろしいですか？`)) return; opsBusy(async () => { await opsDeleteUpdate(u.id); ops.updates = await opsUpdates(); }, '削除しました'); }
function opsNewsView() {
  const u = ops.editUpd;
  if (u) return `<div class="card"><h2>${u.id ? 'お知らせを直す' : 'お知らせを作る'}</h2><div class="stack">
   <label class="f">種類<select id="f_uk" class="au-i">${Object.entries(OPS_KIND).map(([k, l]) => `<option value="${k}" ${u.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
   <label class="f">題名<input id="f_ut" class="au-i" maxlength="100" value="${esc(u.title)}"></label>
   <label class="f">本文<textarea id="f_ub" class="au-i" rows="4" maxlength="1000" style="height:auto;min-height:110px">${esc(u.body || '')}</textarea></label>
   <div class="row"><label class="f">開始（メンテナンス）／予定の時期（今後の予定）<input id="f_us" class="au-i" type="datetime-local" value="${toLocal(u.starts_at)}"></label>
   <label class="f">終了（メンテナンス）<input id="f_ue" class="au-i" type="datetime-local" value="${toLocal(u.ends_at)}"></label>
   <label class="f">バージョン（更新のお知らせ）<input id="f_uv" class="au-i" maxlength="20" value="${esc(u.version || '')}" placeholder="例：2.4"></label></div></div>
   <p class="xs muted" style="margin-top:8px">公開すると、すべてのお店のアプリの「アップデート情報」に出ます。メンテナンスは開始の7日前から、画面の上に帯でも出ます。</p>
   <div class="row" style="margin-top:12px"><button class="b2" onclick="ops.editUpd=null;ops.msg='';render(true)">やめる</button><button class="b2" onclick="opsSaveUpd(false)" ${ops.busy ? 'disabled' : ''}>下書きとして保存</button><button class="b" onclick="opsSaveUpd(true)" ${ops.busy ? 'disabled' : ''}>保存して公開</button></div></div>`;
  return `<div class="card"><div class="row between" style="margin-bottom:10px"><h2 style="margin:0">運営からのお知らせ</h2><button class="b" onclick="opsEditUpd(-1)">新しく作る</button></div>
  ${ops.updates.length ? `<div class="list">${ops.updates.map((x, i) => `<div class="li"><div class="body"><div class="row"><span class="chip ${x.kind === 'maintenance' ? 'warn' : 'a'}">${OPS_KIND[x.kind] || x.kind}</span><b>${esc(x.title)}</b>${x.published ? '<span class="chip ok">公開中</span>' : '<span class="chip">下書き</span>'}</div>
   <p class="small muted" style="margin-top:4px">${x.starts_at ? fmtDT(x.starts_at) + (x.ends_at ? ' 〜 ' + fmtDT(x.ends_at) : '') + '　' : ''}${esc(x.body || '')}</p></div>
   <div class="row"><button class="b2" onclick="opsEditUpd(${i})">直す</button><button class="b2" onclick="opsTogglePub(${i})">${x.published ? '非公開に戻す' : '公開する'}</button><button class="b2" onclick="opsDelUpd(${i})">削除</button></div></div>`).join('')}</div>` : '<div class="empty">まだお知らせはありません</div>'}</div>`;
}

/* ---------- 画面 ---------- */
const box = (title, body) => `<div class="card" style="max-width:480px;margin:24px auto"><h2>${title}</h2>${body}</div>`;
const msgLine = t => `<p class="small" role="alert" style="color:var(--bad);min-height:1.4em;margin-top:8px">${esc(t || '')}</p>`;
export function opsHeader() {
  return `<div class="brand"><div class="brand-mark"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M8 15h3"/></svg></div><b>Smart Shift</b><span class="chip warn">運営者画面</span></div>
  <div class="row">${acct.user && !acct.user.is_anonymous ? `<span class="chip">${esc(acct.user.email || '')}</span><button class="b2" onclick="logout()">ログアウト</button>` : ''}</div>`;
}
export function opsView() {
  const st = ops.step;
  if (st === 'loading') return box('読み込んでいます…', '');
  if (st === 'login') return box('運営者のログイン', `<form onsubmit="event.preventDefault()" class="au-f">
    <label class="au-l" for="f_ae">メールアドレス</label><input id="f_ae" class="au-i" type="email" autocomplete="email">
    <label class="au-l" for="f_ap">パスワード</label><input id="f_ap" class="au-i" type="password" autocomplete="current-password" onkeydown="if(event.key==='Enter')doLogin()">
    <div id="ts" class="au-ts"></div><button class="lk-b" onclick="doLogin()" ${authBusy ? 'disabled' : ''}>${authBusy ? '送信中…' : 'ログインする'}</button>${msgLine(authMsg)}</form>
    <p class="xs muted">このページは運営者専用です。店長の方は <a href="/">アプリのトップ</a> からログインしてください。</p>`);
  if (st === 'notops') return box('このアカウントは運営者として登録されていません', `<p class="small" style="margin-bottom:12px">運営者の登録は、Supabase の SQL Editor から行います（手順は docs/ops.md）。</p>${msgLine(ops.msg)}<button class="b2" onclick="logout()">ログアウト</button>`);
  if (st === 'enroll') return box('2段階認証を設定する（最初の1回だけ）', `<p class="small" style="margin-bottom:10px">スマホの認証アプリ（Google Authenticator など）で、下の QR コードを読み取ってください。読み取れないときは、下の文字列を手で入れてください。</p>
    ${ops.mfa && ops.mfa.qr ? `<img src="${esc(ops.mfa.qr)}" alt="2段階認証の QR コード" width="200" height="200" style="display:block;margin:0 auto 8px;background:#fff;padding:8px;border-radius:8px">` : ''}
    <p class="xs" style="text-align:center;word-break:break-all;margin-bottom:12px"><code>${esc(ops.mfa && ops.mfa.secret || '')}</code></p>
    <label class="au-l" for="f_mfa">認証アプリに出ている6桁の数字</label><input id="f_mfa" class="au-i" inputmode="numeric" autocomplete="one-time-code" maxlength="6" onkeydown="if(event.key==='Enter')opsVerify()">
    <button class="lk-b" style="margin-top:10px" onclick="opsVerify()" ${ops.busy ? 'disabled' : ''}>${ops.busy ? '確かめています…' : '登録する'}</button>${msgLine(ops.msg)}`);
  if (st === 'code') return box('2段階認証', `<p class="small" style="margin-bottom:10px">認証アプリに出ている6桁の数字を入れてください。</p>
    <label class="au-l" for="f_mfa">6桁の数字</label><input id="f_mfa" class="au-i" inputmode="numeric" autocomplete="one-time-code" maxlength="6" onkeydown="if(event.key==='Enter')opsVerify()">
    <button class="lk-b" style="margin-top:10px" onclick="opsVerify()" ${ops.busy ? 'disabled' : ''}>${ops.busy ? '確かめています…' : '確かめる'}</button>${msgLine(ops.msg)}`);
  const V = [['stores', '店舗'], ['links', '決済リンク'], ['news', 'お知らせ']];
  return `<div class="row" style="margin-bottom:14px">${V.map(([k, l]) => `<button class="${ops.view === k ? 'b' : 'b2'}" onclick="ops.view='${k}';ops.sel=null;ops.editUpd=null;ops.msg='';render(true)">${l}</button>`).join('')}</div>
  ${ops.msg ? `<div class="banner warn"><span class="small">${esc(ops.msg)}</span></div>` : ''}
  ${ops.view === 'links' ? opsLinksView() : ops.view === 'news' ? opsNewsView() : ops.sel ? opsDetailView() : opsStoresView()}`;
}
