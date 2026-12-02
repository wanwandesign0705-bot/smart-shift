// このファイルの関数・定数は main.js で window に登録され、
// 画面の onclick と他のファイルから名前だけで呼べます（v2.3 の1ファイル版と同じ動き）。
/* ===================== プラン ===================== */
/* Supabase を使う版（S.plan.cloud）では、契約は Supabase から読む（data.js の loadCloudPlan）。
   トライアルは終了日（trialEnd）の当日まで。プランは effective_plan 関数が決めた値（eff）を使う */
export function trialLeft(){if(S.plan.cloud)return S.plan.trialEnd?Math.round((pd(S.plan.trialEnd)-todayD())/864e5)+1:0;const a=pd(S.plan.trialStart||iso(new Date())),e=new Date(a.getFullYear(),a.getMonth()+2,a.getDate());return Math.ceil((e-todayD())/864e5)}
export function tier(){if(S.plan.cloud)return PLANS[S.plan.eff]?S.plan.eff:'free';const p=S.plan.tier;return p==='trial'?(trialLeft()>0?'pro':'free'):(PLANS[p]?p:'free')}
export const can=f=>RANK[tier()]>=RANK[FEAT[f][0]];
export const staffLimit=()=>S.plan.cloud?CLOUD_STAFF[tier()]:PLANS[tier()].staff;
// スタッフがプランの上限を超えているか（Supabase を使う版では、超えている間は自動作成と公開を止める）
export const overLimit=()=>S.staff.length>staffLimit();
export const planFeat=k=>PLANS[k].feat.map(f=>S.plan.cloud&&f==='スタッフ人数無制限'?`スタッフ${CLOUD_STAFF.pro}名まで`:f);
export const limitNote=()=>`スタンダードは${CLOUD_STAFF.standard}名まで、プロは${S.plan.cloud?CLOUD_STAFF.pro+'名まで':'人数無制限'}です。`;
export function lockedCard(f,inline){const p=PLANS[FEAT[f][0]];
 return`<div class="card"><div class="lockc"><div class="ic">${icon('lock')}</div><div style="flex:1 1 240px;min-width:0"><h3>${FEAT[f][1]}は${p.name}プランから使えます</h3><p class="muted small">月額 ${yen(p.m)}（税込）。年払いなら2ヶ月分お得です。</p></div>${adminOK?`<button class="b" onclick="go(6)">プランを見る</button>`:'<span class="chip">管理者にお問い合わせください</span>'}</div></div>`}
export function icon(n){const P={lock:'<rect x="4" y="11" width="16" height="10" rx="3"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',cal:'<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>'};return`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="color:var(--accent-strong)">${P[n]}</svg>`}
