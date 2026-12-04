// 作業9のテスト：運営者画面（/ops）。ログイン → 運営者の確認 → 2段階認証 → 店舗の一覧・契約の変更・決済リンク・お知らせ。
// 守り（2段階認証なしでは運営者の権限を使えない、Stripe 以外の URL を入れられない など）は tests/schema-test.sql で本物と同じ DB で確かめる。
// 使い方：npm run test:ops
const { chromium } = require('playwright');
const { execSync, spawn } = require('child_process');
const path = require('path');
const { createFake } = require('./fake-supabase.cjs');

const root = path.resolve(__dirname, '..');
const PORT = 4184;
let passed = 0;
function ok(name, cond, detail = '') {
  if (!cond) { console.log('FAIL: ' + name + (detail ? ' — ' + String(detail).slice(0, 600) : '')); process.exitCode = 1; throw new Error(name); }
  passed++; console.log('PASS: ' + name);
}
const jst = (d = 0) => new Date(Date.now() + 9 * 3600e3 + d * 864e5).toISOString().slice(0, 10);

(async () => {
  console.log('テスト用のビルドを作っています…');
  execSync('npx vite build --outDir dist-test --emptyOutDir', {
    cwd: root, stdio: 'ignore',
    env: { ...process.env, VITE_SUPABASE_URL: 'https://test-project.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', VITE_TURNSTILE_SITE_KEY: 'test-site-key' },
  });
  const server = spawn('npx', ['vite', 'preview', '--outDir', 'dist-test', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore' });
  await new Promise(r => setTimeout(r, 2500));

  const fake = createFake(), db = fake.db, errors = [];
  const browser = await chromium.launch();
  async function device(name, viewport = { width: 1280, height: 1000 }) {
    const ctx = await browser.newContext({ viewport, locale: 'ja-JP' });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(name + ': ' + e.message));
    // セキュリティのヘッダー（作業10）で止められた読み込みも、エラーとして数える
    page.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text()) && !/fonts\.g/.test(m.text())) errors.push(name + '（CSP）: ' + m.text()); });
    page.on('dialog', d => d.accept());
    await page.route(/test-project\.supabase\.co/, fake.handle);
    await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await page.addInitScript(() => { window.turnstile = { render: (el, o) => { el.textContent = '（テスト用の確認 ✓）'; setTimeout(() => o.callback('t'), 20); } }; });
    return page;
  }
  const wait = (p, ms = 400) => p.waitForTimeout(ms);
  const app = p => p.textContent('#app');
  const shot = (p, n) => p.screenshot({ path: path.join(root, 'compare-output', 'ops-' + n + '.png'), fullPage: true });
  const owner = await device('店長');

  try {
    console.log('\n== 準備：店長がお店を作る（もう1店は別の店長） ==');
    await owner.goto(`http://localhost:${PORT}/`); await wait(owner, 800);
    await owner.click('text=管理者メニュー'); await wait(owner, 500);
    await owner.fill('#f_ae', 'tencho@example.com'); await owner.fill('#f_ap', fake.password); await wait(owner, 100);
    await owner.click('button.lk-b'); await wait(owner, 1200);
    await owner.check('#f_ag1'); await owner.check('#f_ag2'); await owner.click('button.lk-b'); await wait(owner, 1200);
    await owner.fill('#f_sn', '居酒屋テスト'); await owner.click('button.lk-b'); await wait(owner, 2000);
    const s1 = db.stores[0].id, s2 = '22222222-2222-4222-8222-999999999999', u2 = '66666666-6666-4666-8666-666666666666';
    fake.users[u2] = { id: u2, email: 'cafe@example.com', is_anonymous: false };
    db.stores.push({ id: s2, name: 'カフェ<img src=x onerror="window.__xss=1">', industry: '飲食店（カフェ）', request_deadline: 20, created_at: new Date().toISOString() });
    db.store_members.push({ store_id: s2, user_id: u2, role: 'owner' });
    db.subscriptions.push({ store_id: s2, plan: 'free', status: 'trialing', billing_cycle: null, trial_ends_at: jst(3), current_period_end: null, founding_member: false });
    ok('準備ができた（2店）', db.stores.length === 2);
    const hdr = (await owner.request.get(`http://localhost:${PORT}/`)).headers(), opsHdr = (await owner.request.get(`http://localhost:${PORT}/ops`)).headers();
    ok('セキュリティのヘッダーが付く（読み込んでよい場所の制限・埋め込みの禁止 など。作業10）',
      /connect-src 'self' https:\/\/test-project\.supabase\.co/.test(hdr['content-security-policy'] || '') && /frame-ancestors 'none'/.test(hdr['content-security-policy']) && hdr['x-frame-options'] === 'DENY' && hdr['x-content-type-options'] === 'nosniff', JSON.stringify(hdr));
    ok('運営者画面は検索エンジンに載せない', /noindex/.test(opsHdr['x-robots-tag'] || '') && !/noindex/.test(hdr['x-robots-tag'] || ''));

    console.log('\n== ログインと運営者の確認 ==');
    const ops = await device('運営者');
    await ops.goto(`http://localhost:${PORT}/ops`); await wait(ops, 1200);
    ok('/ops を開くと、運営者のログイン画面になる（店長やスタッフの画面は出ない）', (await app(ops)).includes('運営者のログイン') && !(await app(ops)).includes('マイシフト'));
    await ops.fill('#f_ae', 'tencho@example.com'); await ops.fill('#f_ap', fake.password); await wait(ops, 100);
    await ops.click('button.lk-b'); await wait(ops, 1500);
    ok('運営者として登録されていないアカウントは、入れない', (await app(ops)).includes('運営者として登録されていません'));

    db.platform_admins.push({ user_id: fake.user.id });
    await ops.reload(); await wait(ops, 1500);
    ok('登録すると、最初に2段階認証の設定（QR コード）が出る', (await app(ops)).includes('2段階認証を設定する') && !!(await ops.$('img[alt="2段階認証の QR コード"]')) && (await app(ops)).includes('TESTSECRET234567'));
    ok('2段階認証の前は、店舗の一覧を読みにいかない', !fake.log.some(l => l.path.endsWith('/rpc/ops_store_list')));
    await shot(ops, '01-enroll');
    await ops.fill('#f_mfa', '000000'); await ops.click('button:has-text("登録する")'); await wait(ops, 800);
    ok('違うコードでは入れない', (await app(ops)).includes('2段階認証を設定する') && !(await app(ops)).includes('店舗の一覧'));
    await ops.fill('#f_mfa', fake.totpCode); await ops.click('button:has-text("登録する")'); await wait(ops, 1500);
    ok('正しいコードで、運営者画面に入れる', (await app(ops)).includes('店舗の一覧（2店）'));

    console.log('\n== 店舗の一覧 ==');
    let t = await app(ops);
    ok('一覧に、店舗名・店長のメール・スタッフの人数・実効プラン・状態・トライアル終了日が出る', t.includes('居酒屋テスト') && t.includes('tencho@example.com') && t.includes('cafe@example.com') && /8 \/ 100/.test(t) && t.includes('プロ') && t.includes('トライアル'));
    ok('店舗名に入った HTML は、文字として出る（ほかの店の入力で運営者画面が乗っ取られない）', t.includes('<img src=x') && (await ops.evaluate(() => window.__xss)) === undefined);
    await shot(ops, '02-stores');
    await ops.click('button:has-text("トライアル残り7日以内")'); await wait(ops, 200);
    ok('「トライアル残り7日以内」で絞り込める', (await ops.$$('tbody tr')).length === 1 && (await app(ops)).includes('cafe@example.com'));
    await ops.click('button:has-text("すべて")'); await wait(ops, 200);
    await ops.fill('#f_oq', s1); await wait(ops, 200);
    ok('店舗ID で検索できる（Stripe の参照ID を貼る使い方）', (await ops.$$('tbody tr')).length === 1 && (await app(ops)).includes('居酒屋テスト'), (await ops.evaluate(() => JSON.stringify({ q: ops.q, f: ops.filter, n: opsList().length }))) + ' ' + (await ops.$$('tbody tr')).length);
    await ops.fill('#f_oq', 'cafe@'); await wait(ops, 200);
    ok('店長のメールで検索できる', (await ops.$$('tbody tr')).length === 1 && !(await app(ops)).includes('tencho@example.com'));
    await ops.fill('#f_oq', ''); await wait(ops, 200);
    ok('スタッフの名前や時給は、運営者画面に届かない', !fake.log.some(l => l.headers.authorization && /\/rest\/v1\/(staff|staff_private|shift_assignments)/.test(l.path) && JSON.stringify(l).includes('aal2')) && !(await app(ops)).includes('山田'));

    console.log('\n== 契約を変える（入金確認で有効にする） ==');
    await ops.click('tbody tr:has-text("居酒屋テスト") button:has-text("開く")'); await wait(ops, 800);
    ok('店舗の詳細に、店舗ID とコピーのボタン、変更の履歴が出る', (await app(ops)).includes(s1) && (await app(ops)).includes('変更の履歴'));
    await ops.click('button:has-text("入金確認で有効にする")'); await wait(ops, 100);
    await ops.fill('#f_ocu', 'xyz'); await ops.click('button:has-text("保存する")'); await wait(ops, 400);
    ok('顧客ID の形が違うと、保存しない', (await app(ops)).includes('cus_ で始まります') && db.subscriptions[0].status === 'trialing');
    await ops.fill('#f_ocu', 'cus_Test123'); await ops.fill('#f_osu', 'sub_Test456');
    await ops.click('button:has-text("保存する")'); await wait(ops, 1000);
    const sub1 = db.subscriptions[0];
    ok('保存すると、契約が「スタンダード・契約中・月払い」になり、Stripe の ID が入る', sub1.plan === 'standard' && sub1.status === 'active' && sub1.billing_cycle === 'month' && sub1.stripe_customer_id === 'cus_Test123' && !sub1.current_period_end, JSON.stringify(sub1));
    ok('理由つきで履歴が残り、画面の履歴にも出る', db.plan_events.some(e => e.reason === '入金確認') && (await app(ops)).includes('入金確認'));
    ok('保存のあと、理由の欄は空に戻る（同じ理由で二重に保存しない）', (await ops.inputValue('#f_or')) === '');
    ok('有効化のお知らせメールの文面が、店名・プラン・ポータルの案内つきで出る', (await ops.inputValue('#f_omail')).includes('居酒屋テスト ご担当者様') && (await ops.inputValue('#f_omail')).includes('スタンダードプラン（月払い）') && (await ops.inputValue('#f_omail')).includes('請求書・領収書・解約'));
    await shot(ops, '03-detail');
    await owner.evaluate(() => refreshCloudRequests()); await wait(owner, 800);
    ok('店長の画面にも反映される（開き直さなくてよい）', (await owner.evaluate(() => tier())) === 'standard');

    await ops.click('button:has-text("解約の連絡が来た")'); await wait(ops, 100);
    await ops.click('button:has-text("保存する")'); await wait(ops, 400);
    ok('解約予定は、期間の終わりがないと保存しない', (await app(ops)).includes('期間の終わり（Stripe の解約日）を入れてください') && db.subscriptions[0].status === 'active');
    await ops.fill('#f_ope', jst(20)); await ops.click('button:has-text("保存する")'); await wait(ops, 1000);
    ok('期間の終わりを入れると、解約予定になる', db.subscriptions[0].status === 'canceling' && db.subscriptions[0].current_period_end === jst(20));
    await ops.click('button:has-text("トライアルを14日延ばす")'); await wait(ops, 100);
    ok('「トライアルを14日延ばす」で、終了日と理由が入る', (await ops.inputValue('#f_or')) === 'トライアル延長' && (await ops.inputValue('#f_ote')) > (db.subscriptions[0].trial_ends_at));
    await ops.click('button:has-text("← 一覧に戻る")'); await wait(ops, 300);
    ok('一覧に戻ると、変更が反映されている', (await app(ops)).includes('解約予定'));

    console.log('\n== 決済リンク ==');
    await ops.click('button:has-text("決済リンク")'); await wait(ops, 300);
    ok('「支払い後の移動先」の URL を案内する', (await app(ops)).includes('/billing/thanks'));
    await ops.fill('#f_ol_payment_link_standard_month', 'https://evil.example.com/pay'); await ops.click('button:has-text("保存する")'); await wait(ops, 400);
    ok('Stripe 以外の URL は保存しない', (await app(ops)).includes('https://buy.stripe.com/') && db.app_config.find(c => c.key === 'payment_link_standard_month').value === '');
    await ops.fill('#f_ol_payment_link_standard_month', 'https://buy.stripe.com/test_std_m');
    await ops.fill('#f_ol_customer_portal_url', 'https://billing.stripe.com/p/login/test_portal');
    await ops.click('button:has-text("保存する")'); await wait(ops, 800);
    ok('Stripe の URL は保存できる（変えた分だけ）', db.app_config.find(c => c.key === 'payment_link_standard_month').value === 'https://buy.stripe.com/test_std_m' && db.app_config.find(c => c.key === 'customer_portal_url').value.includes('test_portal'));
    ok('テストモードのリンクには印が付く', (await app(ops)).includes('テストモード'));

    console.log('\n== 運営からのお知らせ ==');
    await ops.click('.row > button:has-text("お知らせ")'); await wait(ops, 300);
    const local = d => { const x = new Date(Date.now() + d * 864e5); const p = n => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T02:00`; };
    const add = async (kind, title, body, start, end, publish) => {
      await ops.click('button:has-text("新しく作る")'); await wait(ops, 200);
      await ops.selectOption('#f_uk', kind); await ops.fill('#f_ut', title); await ops.fill('#f_ub', body);
      if (start) await ops.fill('#f_us', start); if (end) await ops.fill('#f_ue', end);
      await ops.click(publish ? 'button:has-text("保存して公開")' : 'button:has-text("下書きとして保存")'); await wait(ops, 800);
    };
    await ops.click('button:has-text("新しく作る")'); await ops.selectOption('#f_uk', 'maintenance'); await ops.fill('#f_ut', '開始なし'); await ops.click('button:has-text("保存して公開")'); await wait(ops, 300);
    ok('メンテナンスは開始の日時がないと保存しない', (await app(ops)).includes('開始の日時を入れてください') && db.app_updates.length === 0);
    await ops.click('button:has-text("やめる")'); await wait(ops, 200);
    await add('maintenance', 'サーバーの点検', '2時間ほど使えません', local(2), local(2).replace('T02', 'T04'), true);
    await add('roadmap', 'LINE 通知に対応', '承認の結果を LINE で受け取れます', local(40), '', true);
    await add('release', '有給の画面を見やすくしました', '1行目\n2行目', '', '', true);
    await add('release', 'まだ出さない下書き', '', '', '', false);
    ok('お知らせを作って公開できる（下書きも残せる）', db.app_updates.length === 4 && db.app_updates.filter(u => u.published).length === 3);
    await shot(ops, '04-news');

    await owner.reload(); await wait(owner, 2000);
    ok('公開したメンテナンスが、お店の画面の上に帯で出る', (await app(owner)).includes('メンテナンス予定') && (await app(owner)).includes('サーバーの点検'));
    await owner.evaluate(() => openUpd()); await wait(owner, 300);
    t = await app(owner);
    ok('アップデート情報に、今後の予定と運営からのお知らせが出る', t.includes('LINE 通知に対応') && t.includes('運営からのお知らせ') && t.includes('有給の画面を見やすくしました'));
    ok('下書きは、お店の画面には出ない', !t.includes('まだ出さない下書き'));
    const anonPage = await device('ログイン前');
    await anonPage.goto(`http://localhost:${PORT}/`); await wait(anonPage, 1500);
    ok('ログイン前のスタッフの画面にも、メンテナンスの帯が出る', (await app(anonPage)).includes('サーバーの点検'));

    const idx = await ops.evaluate(() => ops.updates.findIndex(u => u.title === 'サーバーの点検'));
    await ops.evaluate(i => opsTogglePub(i), idx); await wait(ops, 800);
    ok('非公開に戻せる', db.app_updates.find(u => u.title === 'サーバーの点検').published === false);
    const idx2 = await ops.evaluate(() => ops.updates.findIndex(u => u.title === 'まだ出さない下書き'));
    await ops.evaluate(i => opsDelUpd(i), idx2); await wait(ops, 800);
    ok('削除できる（確かめてから）', !db.app_updates.some(u => u.title === 'まだ出さない下書き'));

    console.log('\n== ログアウトと、2回目からのログイン ==');
    await ops.click('#hd button:has-text("ログアウト")'); await wait(ops, 1000);
    ok('ログアウトすると、ログイン画面に戻り、一覧は消える', (await app(ops)).includes('運営者のログイン') && (await ops.evaluate(() => ops.stores.length)) === 0);
    await ops.fill('#f_ae', 'tencho@example.com'); await ops.fill('#f_ap', fake.password); await wait(ops, 100);
    await ops.click('button.lk-b'); await wait(ops, 1500);
    ok('2回目からは、QR コードではなく6桁のコードだけを聞く', (await app(ops)).includes('認証アプリに出ている6桁の数字') && !(await ops.$('img[alt="2段階認証の QR コード"]')));
    await ops.fill('#f_mfa', fake.totpCode); await ops.click('button:has-text("確かめる")'); await wait(ops, 1500);
    ok('コードを入れると、また運営者画面に入れる', (await app(ops)).includes('店舗の一覧（2店）'), (await app(ops)).slice(0, 300) + ' ' + JSON.stringify(await ops.evaluate(() => ({ step: ops.step, msg: ops.msg, mfa: ops.mfa }))));

    await ops.click('.row > button:has-text("お知らせ")'); await wait(ops, 400);
    ok('ログインし直したあとも、お知らせの一覧が出る', (await app(ops)).includes('有給の画面を見やすくしました'), (await app(ops)).slice(0, 300));
    const phone = await device('スマホの運営者', { width: 390, height: 844 });
    await phone.goto(`http://localhost:${PORT}/ops`); await wait(phone, 1000);
    ok('スマホの幅でも、横にはみ出さない', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

    ok('どの端末でも画面のエラーは0件', errors.length === 0, errors.join(' / '));
    console.log(`\nすべてのテストに合格しました（${passed}項目）`);
  } catch (e) {
    if (!process.exitCode) { console.log('FAIL: ' + e.message); process.exitCode = 1; }
  } finally { await browser.close(); server.kill(); }
})();
