// ホーム画面に追加（PWA）のテスト。
// iPhone では Safari とホーム画面のアプリで保存の場所が分かれ、クッキーだけが追加のときに写される。
// テストでは「Safari」と「ホーム画面のアプリ」を別々のブラウザ（別の保存場所）として動かし、クッキーだけを写して確かめる。
// 使い方：npm run test:pwa
const { chromium } = require('playwright');
const { execSync, spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const { createFake } = require('./fake-supabase.cjs');

const root = path.resolve(__dirname, '..');
const shotDir = path.join(root, 'compare-output', 'pwa');
fs.mkdirSync(shotDir, { recursive: true });
const PORT = 4186, BASE = `http://localhost:${PORT}`;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
let passed = 0;
function ok(name, cond, detail = '') {
  if (!cond) { console.log('FAIL: ' + name + (detail ? ' — ' + String(detail).slice(0, 400) : '')); process.exitCode = 1; throw new Error(name); }
  passed++; console.log('PASS: ' + name);
}

(async () => {
  console.log('テスト用のビルドを作っています…');
  execSync('npx vite build --outDir dist-test-pwa --emptyOutDir', {
    cwd: root, stdio: 'ignore',
    env: { ...process.env, VITE_SUPABASE_URL: 'https://test-project.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', VITE_TURNSTILE_SITE_KEY: 'test-site-key' },
  });
  const server = spawn('npx', ['vite', 'preview', '--outDir', 'dist-test-pwa', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 2500));

  const fake = createFake(), db = fake.db, errors = [];
  const browser = await chromium.launch();
  // standalone：ホーム画面から開いたとき（display-mode: standalone）のふりをする
  async function device(name, { ua, standalone = false, viewport = { width: 390, height: 844 }, cookies = [] } = {}) {
    const ctx = await browser.newContext({ viewport, locale: 'ja-JP', ...(ua ? { userAgent: ua } : {}) });
    if (cookies.length) await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(name + ': ' + e.message));
    page.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text()) && !/fonts\.g/.test(m.text())) errors.push(name + '（CSP）: ' + m.text()); });
    await page.route(/test-project\.supabase\.co/, fake.handle);
    await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await page.addInitScript(sa => {
      window.turnstile = { render: (el, o) => { el.textContent = '（テスト用の確認 ✓）'; setTimeout(() => o.callback('t'), 20); } };
      if (sa) {
        const mm = window.matchMedia.bind(window);
        window.matchMedia = q => /display-mode:\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : mm(q);
        Object.defineProperty(navigator, 'standalone', { get: () => true });
      }
    }, standalone);
    return { page, ctx };
  }
  const wait = (p, ms = 400) => p.waitForTimeout(ms);
  const text = p => p.textContent('#app');
  const saved = async p => { for (let i = 0; i < 40; i++) { if ((await p.textContent('#hd')).includes('保存済み')) return true; await wait(p, 150); } return false; };
  const anonIds = () => Object.values(fake.users).filter(u => u.is_anonymous).map(u => u.id);

  const { page: owner } = await device('店長', { viewport: { width: 1280, height: 1000 } });
  try {
    console.log('\n== アプリとして追加できる形になっているか ==');
    await owner.goto(BASE + '/'); await wait(owner, 800);
    const head = await owner.evaluate(() => ({
      manifest: document.querySelector('link[rel=manifest]')?.getAttribute('href'),
      apple: document.querySelector('link[rel=apple-touch-icon]')?.getAttribute('href'),
      theme: document.querySelector('meta[name=theme-color]')?.content,
    }));
    ok('マニフェスト・iPhone 用のアイコン・テーマの色がページに入っている', head.manifest === '/manifest.webmanifest' && head.apple === '/icons/icon-180.png' && !!head.theme, JSON.stringify(head));
    const mf = await owner.evaluate(async () => { const r = await fetch('/manifest.webmanifest'); return { ok: r.ok, j: await r.json() }; });
    ok('マニフェストが読める（名前・単独の画面で開く・最初のページ）', mf.ok && mf.j.name === 'Smart Shift' && mf.j.display === 'standalone' && mf.j.start_url === '/', JSON.stringify(mf.j).slice(0, 200));
    const icons = await owner.evaluate(async list => Promise.all(list.map(async s => { const r = await fetch(s); return r.ok && (r.headers.get('content-type') || '').includes('image'); })),
      ['/icons/icon-180.png', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon.svg']);
    ok('アイコンの画像（180・192・512・SVG）が読める', icons.every(Boolean), JSON.stringify(icons));

    console.log('\n== 店長：お店を作って公開し、招待リンクを出す ==');
    await owner.click('text=管理者メニュー'); await wait(owner, 500);
    await owner.fill('#f_ae', 'tencho@example.com'); await owner.fill('#f_ap', fake.password); await wait(owner, 100);
    await owner.click('button.lk-b'); await wait(owner, 1200);
    await owner.check('#f_ag1'); await owner.check('#f_ag2'); await owner.click('button.lk-b'); await wait(owner, 1200);
    await owner.fill('#f_sn', '居酒屋テスト'); await owner.click('button.lk-b'); await wait(owner, 1500);
    await saved(owner);
    await owner.click('button:has-text("スタッフに公開")'); await saved(owner);
    ok('今月を公開した', db.shift_publications.length === 1);
    ok('店長の画面には「ホーム画面に追加」の案内を出さない', !(await text(owner)).includes('ホーム画面に追加してください'));
    const invite = async staffName => {
      await owner.evaluate(() => go(5)); await wait(owner, 800);
      const id = await owner.evaluate(n => S.staff.find(s => s.name === n).id, staffName);
      await owner.evaluate(id => issueInvite(id), id); await wait(owner, 1200);
      const url = await owner.inputValue('#inv-url');
      await owner.click('#md button:has-text("閉じる")'); await wait(owner, 600);
      return { id, url };
    };
    const yamada = await invite('山田 花子');

    console.log('\n== iPhone の Safari：参加すると、追加の案内と引き継ぎの合言葉が出る ==');
    const { page: safari, ctx: safariCtx } = await device('iPhone の Safari', { ua: IPHONE });
    await safari.goto(yamada.url); await wait(safari, 1200);
    await safari.click('button.lk-b'); await wait(safari, 2500);
    ok('Safari で参加できる', (await safari.textContent('#hd')).includes('スタッフとして参加中'));
    const safariUser = db.staff.find(s => s.id === yamada.id).user_id;
    const guide = await text(safari);
    ok('「ホーム画面に追加してください」の案内が、iPhone の手順で出る', guide.includes('ホーム画面に追加してください') && guide.includes('共有ボタン') && guide.includes('「ホーム画面に追加」'));
    ok('追加しないと参加が外れることも書いてある', guide.includes('参加が外れ'));
    await safari.screenshot({ path: path.join(shotDir, '01-ios-guide.png'), fullPage: true });
    const jar = await safariCtx.cookies();
    const mv = jar.find(c => c.name === 'ss_move');
    ok('引き継ぎの合言葉がクッキーに置かれる（48文字・30分）', !!mv && /^[0-9a-f]{48}$/.test(mv.value) && mv.expires > Date.now() / 1000 + 25 * 60 && mv.expires < Date.now() / 1000 + 31 * 60, JSON.stringify(mv));
    ok('合言葉は、この人（山田さん）の30分だけ使えるもの', (() => { const i = db.staff_invites.find(x => x.token_hash === 'hash(' + mv.value + ')'); return i && i.staff_id === yamada.id && i.created_by === safariUser && !i.used_at; })());
    ok('合言葉はクッキーだけに置き、この端末の保存（localStorage）には書かない', await safari.evaluate(v => Object.keys(localStorage).every(k => !(localStorage.getItem(k) || '').includes(v)), mv.value));

    console.log('\n== ホーム画面のアプリ：初めて開くと、引き継ぎの画面になる ==');
    // ホーム画面に追加したとき、iPhone はクッキーだけを写す（Safari の保存データ＝ログインは写さない）
    const { page: app, ctx: appCtx } = await device('ホーム画面のアプリ', { ua: IPHONE, standalone: true, cookies: jar });
    await app.goto(BASE + '/'); await wait(app, 1500);
    ok('「ホーム画面のアプリに引き継ぐ」の画面になる', (await text(app)).includes('ホーム画面のアプリに引き継ぐ') && (await text(app)).includes('引き継ぐ'));
    await app.screenshot({ path: path.join(shotDir, '02-app-move.png'), fullPage: true });
    await app.click('button.lk-b'); await wait(app, 2500);
    ok('引き継ぐと、アプリでスタッフとして参加中になる', (await app.textContent('#hd')).includes('居酒屋テスト・スタッフとして参加中'));
    const appUser = db.staff.find(s => s.id === yamada.id).user_id;
    ok('山田さんは、アプリの端末に結びつき直す（Safari とは別のログイン）', appUser && appUser !== safariUser && anonIds().includes(appUser));
    ok('アプリでは、自分のシフトが見える', (await text(app)).includes('出勤日数'));
    ok('アプリ（ホーム画面から開いたとき）には、追加の案内を出さない', !(await text(app)).includes('ホーム画面に追加してください'));
    ok('使い終わった合言葉のクッキーは消える', !(await appCtx.cookies()).some(c => c.name === 'ss_move' && c.value));
    ok('使った合言葉は、もう使えない', !!db.staff_invites.find(x => x.token_hash === 'hash(' + mv.value + ')').used_at);
    await app.screenshot({ path: path.join(shotDir, '03-app-joined.png'), fullPage: true });
    await app.reload(); await wait(app, 2500);
    ok('アプリを開き直しても、参加したまま（引き継ぎの画面は出ない）', (await app.textContent('#hd')).includes('スタッフとして参加中') && !(await text(app)).includes('ホーム画面のアプリに引き継ぐ'));
    ok('アプリでは、合言葉を作らない（引き継ぎはいらない）', !(await appCtx.cookies()).some(c => c.name === 'ss_move' && c.value));

    console.log('\n== 引き継いだあとの Safari ==');
    await safari.reload(); await wait(safari, 2500);
    const after = await text(safari);
    ok('Safari では見られなくなり、ホーム画面のアプリで開くよう案内する', after.includes('この端末の参加は解除されています') && after.includes('ホーム画面の Smart Shift から開いて'));

    console.log('\n== 合言葉の期限が切れていたとき ==');
    const ito = await invite('伊藤 翔');
    const { page: safari2, ctx: safari2Ctx } = await device('iPhone の Safari（2人目）', { ua: IPHONE });
    await safari2.goto(ito.url); await wait(safari2, 1200);
    await safari2.click('button.lk-b'); await wait(safari2, 2500);
    const jar2 = await safari2Ctx.cookies();
    ok('2人目も、Safari で合言葉が用意される', jar2.some(c => c.name === 'ss_move'));
    db.staff_invites.forEach(i => { if (i.staff_id === ito.id && !i.used_at) i.expires_at = new Date(Date.now() - 60000).toISOString(); });
    const { page: app2 } = await device('ホーム画面のアプリ（2人目）', { ua: IPHONE, standalone: true, cookies: jar2 });
    await app2.goto(BASE + '/'); await wait(app2, 1500);
    await app2.click('button.lk-b'); await wait(app2, 2500);
    ok('期限切れなら、Safari で開き直してから追加し直すよう案内する', (await text(app2)).includes('引き継ぎの期限（30分）が切れています'));
    ok('期限切れの合言葉では、結びつかない（Safari のまま）', db.staff.find(s => s.id === ito.id).user_id !== null && !(await app2.textContent('#hd')).includes('参加中'));

    console.log('\n== クッキーがないままアプリを開いたとき（古い iPhone など） ==');
    const { page: app3 } = await device('合言葉のないアプリ', { ua: IPHONE, standalone: true });
    await app3.goto(BASE + '/'); await wait(app3, 1500);
    ok('先に Safari で参加してから追加するよう案内する', (await text(app3)).includes('先に Safari（Android は Chrome）で招待リンクを開いて参加し'));

    console.log('\n== Android の Chrome ==');
    const sato = await invite('佐藤 美咲');
    const { page: android, ctx: androidCtx } = await device('Android の Chrome', { ua: ANDROID });
    await android.goto(sato.url); await wait(android, 1200);
    await android.click('button.lk-b'); await wait(android, 2500);
    const ag = await text(android);
    ok('Android の手順（︙メニュー →「ホーム画面に追加」）で案内する', ag.includes('ホーム画面に追加してください') && ag.includes('︙（メニュー）') && !ag.includes('共有ボタン'));
    ok('Android では合言葉を作らない（Chrome とアプリで保存の場所が同じため）', !(await androidCtx.cookies()).some(c => c.name === 'ss_move'));
    // Chrome が「追加できます」と知らせてきたときは、ボタン1つで追加の確認を出す
    await android.evaluate(() => { const e = new Event('beforeinstallprompt'); e.prompt = () => { window.__prompted = true; }; e.userChoice = Promise.resolve({ outcome: 'accepted' }); window.dispatchEvent(e); });
    await wait(android, 300);
    ok('Chrome が知らせてきたら「ホーム画面に追加する」ボタンが出る', !!(await android.$('#install-guide button:has-text("ホーム画面に追加する")')));
    await android.click('#install-guide button:has-text("ホーム画面に追加する")'); await wait(android, 300);
    ok('ボタンを押すと、追加の確認が出る', await android.evaluate(() => window.__prompted === true));
    await android.click('#install-guide button:has-text("あとで")'); await wait(android, 300);
    ok('「あとで」で案内が消える', !(await text(android)).includes('ホーム画面に追加してください'));
    await android.reload(); await wait(android, 2500);
    ok('開き直しても、しばらく（7日）は出さない', (await android.textContent('#hd')).includes('参加中') && !(await text(android)).includes('ホーム画面に追加してください'));

    ok('どの端末でも画面のエラーは0件', errors.length === 0, errors.join(' / '));
    console.log(`\nすべてのテストに合格しました（${passed}項目）`);
  } catch (e) {
    if (!/^FAIL/.test(e.message)) console.log('エラー: ' + e.stack);
    process.exitCode = 1;
  } finally {
    await browser.close(); server.kill();
    fs.rmSync(path.join(root, 'dist-test-pwa'), { recursive: true, force: true });
  }
})();
