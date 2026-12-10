// 入口。各ファイルの関数・定数を window に登録してから起動する。
// v2.3 は1つの <script> にすべてが入っていたため、画面の onclick="go(1)" などは名前だけで関数を呼んでいた。
// その書き方を変えずに移すため、ここで全部を window に載せている（作業4以降で順に import へ置き換える）。
import './styles.css';
import * as constants from './config/constants.js';
import * as law from './config/law.js';
import * as updates from './config/updates.js';
import * as legal from './config/legal.js';
import * as utils from './utils.js';
import * as data from './data.js';
import * as state from './state.js';
import * as plan from './plan.js';
import * as period from './period.js';
import * as calc from './calc.js';
import * as exporter from './export.js';
import * as reservations from './views/reservations.js';
import * as grid from './views/grid.js';
import * as adminShift from './views/admin-shift.js';
import * as adminRequests from './views/admin-requests.js';
import * as adminLeave from './views/admin-leave.js';
import * as adminAnalysis from './views/admin-analysis.js';
import * as adminNotices from './views/admin-notices.js';
import * as adminSettings from './views/admin-settings.js';
import * as adminPlan from './views/admin-plan.js';
import * as staff from './views/staff.js';
import * as infoPages from './views/info-pages.js';
import * as shell from './views/shell.js';
import * as account from './views/account.js';
import * as staffInvite from './views/staff-invite.js';
import * as opsView from './views/ops.js';
import * as pwa from './pwa.js';

const modules = { constants, law, updates, legal, utils, data, state, plan, period, calc, exporter, reservations, grid,
  adminShift, adminRequests, adminLeave, adminAnalysis, adminNotices, adminSettings, adminPlan, staff, infoPages, shell, account, staffInvite, opsView, pwa };

const seen = {};
for (const [file, mod] of Object.entries(modules)) {
  for (const [name, value] of Object.entries(mod)) {
    if (seen[name]) throw new Error(`「${name}」が ${seen[name]} と ${file} の両方にあります`);
    // id 付きの要素（<div id="toast"> など）は window.toast として見えるが、v2.3 と同じく関数で上書きしてよい
    if (name in window && !(window[name] instanceof Element)) throw new Error(`「${name}」はブラウザの既存の名前と重なります（${file}）`);
    seen[name] = file;
    window[name] = value;
  }
}

/* ===================== 起動 ===================== */
// 読み込みは Supabase に替えると待ち時間が出るので、今から「読み終わってから描く」形にしておく
initState().then(() => {
  if (!Object.keys(S.grid).length) { gen(); msg = ''; }
  // Stripe の決済のあとに戻ってくるページ（決済リンクの「支払い後の移動先」に設定する）
  if (location.pathname.replace(/\/$/, '') === '/billing/thanks') page = 'thanks';
  render();
  if (returning && isNewUpd()) whatsNew();
  if (cloudEnabled) {
    // 運営者画面（作業9）。店長やスタッフの画面とは別のページとして動く
    if (location.pathname.replace(/\/$/, '') === '/ops') { startOps(); startAccount(); return; }
    // 運営からのお知らせ（メンテナンス・今後の予定・更新）を、アップデート情報と上の帯に出す
    loadAppUpdates().then(rows => { if (rows.length) { applyAppUpdates(rows); render(); } });
    // 申請と社内連絡は、1分ごとと、画面に戻ってきたときに読み直す（作業6）
    const poll = () => { if (document.visibilityState === 'visible' && (cloudStoreOpen() || staffMode())) refreshCloudRequests(); };
    setInterval(poll, 60000);
    document.addEventListener('visibilitychange', poll);
    // 招待リンク（#invite=…）を開いたときは、参加の画面を出す
    inviteToken = inviteTokenFromUrl();
    if (inviteToken) { page = 'invite'; render(); }
    // ホーム画面のアプリを初めて開いたとき：Safari から写された引き継ぎの合言葉があれば、引き継ぎの画面にする（PWA）
    else { const mt = moveTokenForStartup(); if (mt) { inviteToken = mt; moveMode = true; page = 'invite'; render(); } }
    // 開いているページのアドレスに、あとから招待リンクを貼ったとき（ページは読み込み直されない）
    window.addEventListener('hashchange', () => {
      const t = inviteTokenFromUrl();
      if (t) { inviteToken = t; page = 'invite'; authMsg = ''; showLock = false; render(); }
    });
    startAccount();
  }
});

// Supabase にまだ送っていない変更があるときは、ページを閉じる前に確かめる
window.addEventListener('beforeunload', e => { if (cloudUnsaved()) { e.preventDefault(); e.returnValue = ''; } });

// 店長のログイン状態を見張る（Supabase を使うときだけ）
function startAccount() {
  onAccountChange(event => {
    // この中で Supabase を直接呼ぶと止まることがあるため、ひと呼吸おいてから読み直す
    setTimeout(async () => {
      if (event === 'PASSWORD_RECOVERY') { authStep = 'newpass'; showLock = true; }
      if (event === 'INITIAL_SESSION') return;
      await refreshAccount();
      // メールの確認リンクから戻ってきたときは、続き（同意・お店の作成）の画面を開く
      if (event === 'SIGNED_IN' && acct.user && !acct.user.is_anonymous && !acctReady()) { showLock = true; render(); }
    }, 0);
  });
  refreshAccount();
}
