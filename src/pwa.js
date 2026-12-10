// このファイルの関数・定数は main.js で window に登録され、
// 画面の onclick と他のファイルから名前だけで呼べます（v2.3 の1ファイル版と同じ動き）。
/* ===================== ホーム画面に追加（PWA） =====================
   なぜ必要か：iPhone の Safari は、7日ほど開かなかったサイトの保存データを消す。スタッフの参加（匿名ログイン）も消え、
   店長に招待リンクを再発行してもらうことになる。ホーム画面に追加したアプリには、この仕組みが働かない。
   困ること：iPhone では、Safari とホーム画面のアプリで保存の場所が分かれ、Safari のログインは引き継がれない。
     ただし、クッキーだけは追加したときに一度写される（iOS 17.2 以降）。
   そこで：参加済みのスタッフが Safari で開いている間、30分だけ使える「引き継ぎの合言葉」を作ってクッキーに置く
     （create_device_move）。ホーム画面のアプリは、最初に開いたときにそのクッキーを見つけたら、
     招待リンクと同じ流れ（redeem_invite）で参加し直す。Android の Chrome は保存の場所が同じなので、引き継ぎはいらない。
*/
const MOVE_COOKIE = 'ss_move';
const MOVE_EVERY = 15 * 60 * 1000;      // 合言葉は30分で切れるので、開いている間は15分ごとに作り直す
let moveTimer = null, installEvt = null;

export const isStandalone = () => { try { return matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch (e) { return false; } };
export const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isAndroid = () => /Android/.test(navigator.userAgent);

export function moveCookie() { const m = document.cookie.match(/(?:^|;\s*)ss_move=([0-9a-f]{48})(?:;|$)/); return m ? m[1] : null; }
function setMoveCookie(token) {
  document.cookie = `${MOVE_COOKIE}=${token}; Max-Age=1800; Path=/; SameSite=Strict${location.protocol === 'https:' ? '; Secure' : ''}`;
}
export function clearMoveCookie() { document.cookie = `${MOVE_COOKIE}=; Max-Age=0; Path=/; SameSite=Strict${location.protocol === 'https:' ? '; Secure' : ''}`; }

/** iPhone の Safari で、参加済みのスタッフが開いている間だけ、引き継ぎの合言葉をクッキーに置いておく */
export async function keepMoveReady() {
  clearInterval(moveTimer); moveTimer = null;
  if (!cloudEnabled || !staffMode() || isStandalone() || !isIOS()) return;
  const make = async () => { try { if (document.visibilityState === 'visible' && staffMode()) setMoveCookie(await createDeviceMove()); } catch (e) {} };
  await make();
  moveTimer = setInterval(make, MOVE_EVERY);
}

/** ホーム画面のアプリを初めて開いたとき：Safari から写された合言葉があれば、引き継ぎの画面にする */
export function moveTokenForStartup() { return cloudEnabled && isStandalone() ? moveCookie() : null; }

// Android の Chrome：「ホーム画面に追加」のボタンから、そのまま追加の確認を出せる
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (staffMode()) render(); });
window.addEventListener('appinstalled', () => { installEvt = null; hideInstallGuide(); });
export async function promptInstall() {
  if (!installEvt) return;
  installEvt.prompt();
  try { await installEvt.userChoice; } catch (e) {}
  installEvt = null; render();
}

const GUIDE_KEY = 'ssm_install_hide';
function guideHidden() { try { return +(localStorage.getItem(GUIDE_KEY) || 0) > Date.now(); } catch (e) { return false; } }
export function hideInstallGuide() { try { localStorage.setItem(GUIDE_KEY, String(Date.now() + 7 * 864e5)); } catch (e) {} render(); }

/** 参加したスタッフの画面の上に出す「ホーム画面に追加」の案内（ホーム画面から開いているとき・パソコンでは出さない） */
export function installGuide() {
  if (!cloudEnabled || !staffMode() || isStandalone() || guideHidden() || !(isIOS() || isAndroid())) return '';
  const steps = isIOS()
    ? `<ol class="small" style="margin:8px 0 0 1.2em;line-height:1.9">
        <li>画面の下（または上）の<b>共有ボタン</b>（四角から上向きの矢印が出ている形）を押す</li>
        <li>出てきた一覧を下にずらして、<b>「ホーム画面に追加」</b>を押す</li>
        <li>右上の<b>「追加」</b>を押す</li>
        <li>ホーム画面にできた <b>Smart Shift</b> から開き、「引き継ぐ」を押す</li></ol>
       <p class="xs muted" style="margin-top:6px">この画面を開いてから30分以内に追加してください。過ぎたときは、この画面を開き直してから追加してください。追加したあとは、ホーム画面のアプリで見てください（Safari では見られなくなります）。</p>`
    : installEvt
      ? `<p class="small" style="margin-top:8px">下のボタンを押し、「インストール」（または「追加」）を押してください。</p>
         <button class="b" style="margin-top:8px" onclick="promptInstall()">ホーム画面に追加する</button>`
      : `<ol class="small" style="margin:8px 0 0 1.2em;line-height:1.9"><li>右上の<b>︙（メニュー）</b>を押す</li><li><b>「ホーム画面に追加」</b>（または「アプリをインストール」）を押す</li></ol>`;
  return `<div class="card" id="install-guide"><div class="row between"><h2 style="margin:0">ホーム画面に追加してください</h2><button class="b3" onclick="hideInstallGuide()">あとで</button></div>
    <p class="small" style="margin-top:6px;line-height:1.8">追加すると、アプリのようにすぐ開けます。${isIOS() ? '<b>追加しないと、しばらく開かなかったときに参加が外れ、店長に招待リンクを出し直してもらうことになります。</b>' : ''}</p>${steps}</div>`;
}
