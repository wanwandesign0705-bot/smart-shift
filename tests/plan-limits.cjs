// 作業8のテスト：プランを Supabase の契約から読み、機能の出し分け・スタッフの上限・プラン画面・申し込みボタンが正しいか。
// 契約は運営者が変える（ここでは偽の Supabase の表を直接書き換えて真似する）。DB の守りは tests/schema-test.sql で確かめる。
// 使い方：npm run test:plan
const { chromium } = require('playwright');
const { execSync, spawn } = require('child_process');
const path = require('path');
const { createFake } = require('./fake-supabase.cjs');

const root = path.resolve(__dirname, '..');
const PORT = 4183;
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
    const ctx = await browser.newContext({ viewport, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(name + ': ' + e.message));
    // セキュリティのヘッダー（作業10）で止められた読み込みも、エラーとして数える
    page.on('console', m => { if (/Content Security Policy|Refused to/.test(m.text()) && !/fonts\.g/.test(m.text())) errors.push(name + '（CSP）: ' + m.text()); });
    await page.route(/test-project\.supabase\.co/, fake.handle);
    await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
    await page.addInitScript(() => { window.turnstile = { render: (el, o) => { el.textContent = '（テスト用の確認 ✓）'; setTimeout(() => o.callback('t'), 20); } }; });
    return page;
  }
  const wait = (p, ms = 400) => p.waitForTimeout(ms);
  const saved = async p => { for (let i = 0; i < 40; i++) { if ((await p.textContent('#hd')).includes('保存済み')) return true; await wait(p, 150); } return false; };
  const app = p => p.textContent('#app');
  const owner = await device('店長');
  const reopen = async () => { await owner.reload(); await wait(owner, 1500); await owner.click('text=管理者メニュー'); await wait(owner, 1500); };
  const planTab = async () => { await owner.evaluate(() => go(6)); await wait(owner, 300); return app(owner); };
  const setSub = o => Object.assign(db.subscriptions[0], o);
  const shot = (p, n) => p.screenshot({ path: path.join(root, 'compare-output', 'plan-' + n + '.png'), fullPage: true });

  try {
    console.log('\n== トライアル中（作ったばかりのお店） ==');
    await owner.goto(`http://localhost:${PORT}/`); await wait(owner, 800);
    await owner.click('text=管理者メニュー'); await wait(owner, 500);
    await owner.fill('#f_ae', 'tencho@example.com'); await owner.fill('#f_ap', fake.password); await wait(owner, 100);
    await owner.click('button.lk-b'); await wait(owner, 1200);
    await owner.check('#f_ag1'); await owner.check('#f_ag2'); await owner.click('button.lk-b'); await wait(owner, 1200);
    await owner.fill('#f_sn', '居酒屋テスト'); await owner.click('button.lk-b'); await wait(owner, 1500);
    await saved(owner);
    const storeId = db.stores[0].id;
    // 業種テンプレートは8名。フリーの上限（10名）を超えるように、3名足しておく
    for (let i = 1; i <= 3; i++) db.staff.push({ ...db.staff[0], id: require('crypto').randomUUID(), name: '追加 ' + i, user_id: null, sort_order: 100 + i });
    await reopen();
    const nStaff = db.staff.length;
    ok('お店を作ると、1ヶ月のトライアルの契約ができる', db.subscriptions.length === 1 && db.subscriptions[0].status === 'trialing'
      && db.subscriptions[0].trial_ends_at === (() => { const d = new Date(Date.now() + 9 * 3600e3); d.setUTCMonth(d.getUTCMonth() + 1); return d.toISOString().slice(0, 10); })());
    ok('トライアル中はプロの機能が使える（Supabase の effective_plan から）', await owner.evaluate(() => S.plan.cloud && tier() === 'pro' && can('res')));
    ok('上の帯に、トライアルの残り日数が出る', /無料トライアル 残り\d+日/.test(await app(owner)));
    let t = await planTab();
    ok('プラン画面に、残り日数とトライアルの終了日が出る', /無料トライアル中（残り\d+日・\d{4}\/\d+\/\d+まで）/.test(t), t.slice(0, 200));
    ok('決済リンクが未設定のあいだは「準備中」', t.includes('準備中') && t.includes('お申し込みの受付を準備しています'));
    ok('店長の画面に、運営者向けの設定（決済リンクの入力・プランの手動切り替え）は出ない', !t.includes('運営者設定') && !t.includes('プランを手動で切り替え'));
    ok('料金は 900円・1,500円（年払いは10%お得）、上限は25名・50名と表示する', t.includes('¥900') && t.includes('¥1,500') && t.includes('スタッフ25名まで') && t.includes('スタッフ50名まで') && t.includes('10%お得') && !t.includes('人数無制限'));
    ok('スタッフの人数と上限が出る', t.includes(`スタッフ ${nStaff} / 50名`));
    ok('この端末に、プランの情報を保存しない', await owner.evaluate(id => !('plan' in JSON.parse(localStorage.getItem('ssm7_cloud_extra_' + id) || '{}')), storeId));

    console.log('\n== 申し込みボタン（運営者が決済リンクを登録したあと） ==');
    const L = { payment_link_standard_month: 'https://buy.stripe.com/test_std_m', payment_link_standard_year: 'https://buy.stripe.com/test_std_y', payment_link_pro_month: 'https://buy.stripe.com/test_pro_m', payment_link_pro_year: 'https://buy.stripe.com/test_pro_y', customer_portal_url: 'https://billing.stripe.com/p/login/test' };
    db.app_config.forEach(c => { if (L[c.key]) c.value = L[c.key]; });
    await reopen(); t = await planTab();
    ok('トライアルの残りが14日より多いときは、すぐには決済ページを開かない', !(await owner.$('.plans a[href*="buy.stripe.com"]')) && t.includes('今すぐスタンダードに申し込む'));
    ok('トライアル中は、請求書・解約のボタンを出さない（まだ Stripe の契約がない）', !(await owner.$('a[href="' + L.customer_portal_url + '"]')));
    await shot(owner, '01-trial');
    await owner.click('button:has-text("今すぐスタンダードに申し込む")'); await wait(owner, 200);
    await shot(owner, '02-early-confirm');
    const md = await owner.textContent('#md');
    ok('先に申し込むときは、残りのトライアルがなくなることを伝える', md.includes('残りの無料トライアル') && md.includes('なくなります'));
    const early = new URL(await owner.getAttribute('#md a', 'href'));
    ok('決済リンクに、お店の ID と店長のメールが付く', early.origin + early.pathname === L.payment_link_standard_month && early.searchParams.get('client_reference_id') === storeId && early.searchParams.get('prefilled_email') === 'tencho@example.com', early.href);
    await owner.click('#md button:has-text("やめる")');

    setSub({ trial_ends_at: jst(10) });
    await reopen(); t = await planTab();
    const direct = await owner.$$eval('.plans a[href*="buy.stripe.com"]', as => as.map(a => a.href));
    ok('トライアル終了の14日前からは、申し込みボタンがそのまま決済ページを開く', direct.length === 2 && direct.every(h => h.includes('client_reference_id=' + storeId) && h.includes('prefilled_email=tencho%40example.com')), direct.join(' '));
    await owner.click('.seg button:has-text("年払い")'); await wait(owner, 200);
    ok('年払いを選ぶと、年払いのリンクになる', (await owner.$$eval('.plans a[href*="buy.stripe.com"]', as => as.map(a => a.href))).every(h => /_y\?/.test(h)));
    await owner.click('.seg button:has-text("月払い")');
    setSub({ trial_ends_at: jst(0) });
    await reopen();
    ok('トライアルの終了日の当日までは、プロのまま（日本時間で判定）', await owner.evaluate(() => tier() === 'pro' && trialLeft() === 1));

    console.log('\n== トライアルが終わったあと（フリー） ==');
    setSub({ trial_ends_at: jst(-1) });
    await reopen();
    ok('トライアルの終了日を過ぎると、何もしなくてもフリーになる', await owner.evaluate(() => tier() === 'free' && !can('pl') && !can('res')));
    ok('上の帯が「フリープラン」になる', (await app(owner)).includes('フリープラン'));
    await owner.evaluate(() => go(2)); await wait(owner, 300);
    ok('有給管理は、プロの鍵の案内になる', (await app(owner)).includes('プロプランから使えます'));
    await owner.evaluate(() => go(0)); await wait(owner, 300);
    ok('スタッフがフリーの上限（10名）を超えていると、案内が出る', (await app(owner)).includes('上限（10名）を超えています') && (await app(owner)).includes('自動作成と公開を止めています'));
    const gridBefore = await owner.evaluate(() => JSON.stringify(S.grid));
    await owner.click('button:has-text("自動生成")'); await wait(owner, 200);
    ok('上限を超えている間は、自動作成を止めて理由を出す', (await owner.textContent('#md')).includes('自動作成を止めています') && (await owner.evaluate(() => JSON.stringify(S.grid))) === gridBefore);
    await owner.click('#md button.b2');
    const pubBefore = db.shift_publications.length;
    await owner.evaluate(() => publish()); await wait(owner, 1000);
    ok('上限を超えている間は、公開も止める', (await owner.textContent('#md')).includes('公開を止めています') && db.shift_publications.length === pubBefore);
    await owner.click('#md button.b2');
    await owner.evaluate(() => addStaff()); await wait(owner, 300);
    ok('スタッフを足そうとすると、上限の案内が出る（足されない）', (await owner.textContent('#md')).includes('上限は10名') && db.staff.length === nStaff);
    await owner.click('#md button.b2');
    ok('上限を超えても、名簿のデータは消えない', db.staff.length === nStaff && (await owner.evaluate(() => S.staff.length)) === nStaff);
    t = await planTab();
    await shot(owner, '03-free-over');
    ok('プラン画面：トライアルが終わったことと、上限超えが出る', t.includes('無料トライアルは') && t.includes('終了しました') && t.includes('上限を超えています'));

    console.log('\n== スタッフのスマホ（フリーのお店） ==');
    await owner.evaluate(() => go(5)); await wait(owner, 800);
    const yamada = db.staff[0];
    await owner.evaluate(id => issueInvite(id), yamada.id); await wait(owner, 1200);
    const url = await owner.inputValue('#inv-url'); await owner.click('#md button:has-text("閉じる")');
    const phone = await device('スタッフのスマホ', { width: 390, height: 844 });
    await phone.goto(url); await wait(phone, 1000); await phone.click('button.lk-b'); await wait(phone, 2500);
    ok('スタッフの画面もフリーの出し分けになる', await phone.evaluate(() => tier() === 'free'));
    ok('スタッフには契約の中身（状態・終了日）が届かない', await phone.evaluate(() => S.plan.status === null && S.plan.trialEnd === null && !S.plan.links.standard_m));
    await phone.click('button:has-text("申請")'); await wait(phone);
    ok('フリーでも、希望休は申請できる（交代・有給は出ない）', JSON.stringify(await phone.$$eval('#f_qt option', o => o.map(x => x.value))) === '["off"]');

    console.log('\n== 運営者が有効にしたあと（スタンダード・契約中） ==');
    setSub({ plan: 'standard', status: 'active', billing_cycle: 'month', current_period_end: null });
    await owner.evaluate(() => refreshCloudRequests()); await wait(owner, 800);
    ok('1分ごとの読み直しで、有効になったプランが反映される（開き直さなくてよい）', await owner.evaluate(() => tier() === 'standard' && can('swap') && can('excel') && !can('pl') && !can('cost') && !can('res')));
    t = await planTab();
    await shot(owner, '04-standard');
    ok('プラン画面：ご利用中のプランと支払い方法が出る', t.includes('スタンダードプラン（月払い）をご利用中'));
    ok('契約中は、請求書・領収書・解約（顧客ポータル）のボタンが出る', !!(await owner.$('a[href="' + L.customer_portal_url + '"]')));
    ok('契約中は、別のプランの決済リンクを出さない（二重請求を防ぐ）', !(await owner.$('.plans a[href*="buy.stripe.com"]')) && t.includes('プランの変更はお問い合わせください'));
    ok('上限（25名）以内なので、上限超えの案内は消える', !t.includes('上限を超えています') && t.includes(`スタッフ ${nStaff} / 25名`));
    await owner.evaluate(() => go(0)); await wait(owner, 300);
    await owner.click('button:has-text("スタッフに公開")'); await saved(owner);
    ok('上限以内に戻れば、公開できる', db.shift_publications.length === pubBefore + 1);
    await phone.reload(); await wait(phone, 2500); await phone.click('button:has-text("申請")'); await wait(phone);
    ok('スタンダードでは、スタッフが交代も募集できる（有給はプロから）', JSON.stringify(await phone.$$eval('#f_qt option', o => o.map(x => x.value))) === '["off","swap"]');

    console.log('\n== 解約予定・支払いの失敗・期間の終わり ==');
    setSub({ status: 'canceling', current_period_end: jst(20) });
    await reopen();
    ok('解約予定：期間の終わりまではそのプランで、帯に終了日が出る', (await owner.evaluate(() => tier())) === 'standard' && (await app(owner)).includes('解約予定') && (await app(owner)).includes('まで'));
    setSub({ status: 'past_due', current_period_end: null });
    await reopen();
    ok('支払いの失敗：帯でカード情報の更新を案内する', (await app(owner)).includes('お支払いを確認できていません') && !!(await owner.$('.banner a[href="' + L.customer_portal_url + '"]')));
    setSub({ status: 'canceling', current_period_end: jst(-1) });
    await reopen();
    ok('期間の終わりを過ぎると、フリーになる', (await owner.evaluate(() => tier())) === 'free' && (await planTab()).includes('フリープランをご利用中'));

    console.log('\n== 決済のあとに戻るページ ==');
    const buyer = await device('決済した人');
    await buyer.goto(`http://localhost:${PORT}/billing/thanks`); await wait(buyer, 1200);
    await shot(buyer, '05-thanks');
    ok('/billing/thanks で、お礼と「1営業日以内に有効」の案内が出る', (await app(buyer)).includes('お申し込みありがとうございます') && (await app(buyer)).includes('1営業日以内'));
    await buyer.click('button:has-text("アプリに戻る")'); await wait(buyer, 500);
    ok('「アプリに戻る」で、ふつうの画面に戻る', new URL(buyer.url()).pathname === '/' && !(await app(buyer)).includes('お申し込みありがとうございます'));

    ok('どの端末でも画面のエラーは0件', errors.length === 0, errors.join(' / '));
    console.log(`\nすべてのテストに合格しました（${passed}項目）`);
  } catch (e) {
    if (!process.exitCode) { console.log('FAIL: ' + e.message); process.exitCode = 1; }
  } finally { await browser.close(); server.kill(); }
})();
