// 作業7のテスト：Supabase に保存したデータで、人件費・労務チェック・有給の計算が変わらないか。予約と有給の調整の保存。
// 保存 → 開き直す、の前と後で、計算の結果をすべて比べる。スタッフのスマホの有給の残りが店長の画面と同じかも確かめる。
// 使い方：npm run test:calc
const { chromium } = require('playwright');
const { execSync, spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const { createFake } = require('./fake-supabase.cjs');

const root = path.resolve(__dirname, '..');
const PORT = 4182;
let passed = 0;
function ok(name, cond, detail = '') {
  if (!cond) { console.log('FAIL: ' + name + (detail ? ' — ' + String(detail).slice(0, 600) : '')); process.exitCode = 1; throw new Error(name); }
  passed++; console.log('PASS: ' + name);
}

// 画面の中で、今の S から計算できる結果をすべて集める（月を固定して計算する）
const CALC = months => {
  const out = {};
  for (const m of months) {
    curStart = m; norm();
    out[m] = {
      stats: stats().map(x => ({ name: x.st.name, h: +x.h.toFixed(2), night: +x.night.toFixed(2), wend: x.wend, days: x.days, pl: x.pl, cost: Math.round(x.cost) })),
      issues: laborIssues().map(x => x.st.name + '|' + x.k + '|' + x.t).sort(),
      dayCost: Array.from({ length: dim() }, (_, i) => Math.round(dayCost(i + 1))),
      budget: Math.round(pbudget()),
    };
  }
  out.pl = S.staff.map(st => { const p = plInfo(st); return { name: st.name, grant: p.grant, used: p.used, remain: p.remain, base: p.base, end: p.end, obl: p.obl, need5: p.need5 }; });
  out.res = (S.res || []).map(r => r.date + ' ' + r.time + ' ' + r.name + ' ' + r.n + ' ' + r.note).sort();
  return JSON.stringify(out);
};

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
    const ctx = await browser.newContext({ viewport, locale: 'ja-JP', acceptDownloads: true });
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
  const owner = await device('店長');

  try {
    console.log('\n== 準備：お店を作り、2ヶ月分のシフトと、有給・希望休・調整・予約・扶養を入れる ==');
    await owner.goto(`http://localhost:${PORT}/`); await wait(owner, 800);
    await owner.click('text=管理者メニュー'); await wait(owner, 500);
    await owner.fill('#f_ae', 'tencho@example.com'); await owner.fill('#f_ap', fake.password); await wait(owner, 100);
    await owner.click('button.lk-b'); await wait(owner, 1200);
    await owner.check('#f_ag1'); await owner.check('#f_ag2'); await owner.click('button.lk-b'); await wait(owner, 1200);
    await owner.fill('#f_sn', '居酒屋テスト'); await owner.selectOption('#f_ss', 'large'); await owner.click('button.lk-b'); await wait(owner, 1500);
    await saved(owner);
    const months = await owner.evaluate(() => { const a = pstart(); return [iso(a), iso(new Date(a.getFullYear(), a.getMonth() + 1, 1))]; });
    await owner.evaluate(m => {
      curStart = m[1]; norm(); gen();
      const y = S.staff.find(s => s.name === '山田 花子'), t = S.staff.find(s => s.name === '田中 健一');
      S.grid[y.id][m[0].slice(0, 8) + '10'] = 'PL'; S.grid[y.id][m[1].slice(0, 8) + '05'] = 'PLH';
      (S.wish[t.id] ??= {})[m[1].slice(0, 8) + '12'] = true;
      y.plAdj = 2; t.plAdj = 1.5; y.fuyo = 1300000; t.wage = 1600;
      S.res.push({ id: 'r' + Date.now(), date: m[0].slice(0, 8) + '20', time: '19:00', name: '佐藤様', n: 8, note: '忘年会' });
      S.res.push({ id: 'r' + (Date.now() + 1), date: m[1].slice(0, 8) + '24', time: '18:30', name: '鈴木様', n: 4, note: '' });
      save(); render();
    }, months);
    ok('保存できた', await saved(owner));
    ok('予約が Supabase に入る（お客様の名前・人数・時間）', db.reservations.length === 2 && db.reservations.some(r => r.guest_name === '佐藤様' && r.party_size === 8 && r.res_time === '19:00'));
    ok('サンプルの予約は、お店には入らない', !db.reservations.some(r => /山本様|木村様/.test(r.guest_name)));
    const y = db.staff.find(s => s.name === '山田 花子');
    ok('有給の付与が、基準日・付与日数・繰越つきで入る', db.paid_leave_grants.some(g => g.staff_id === y.id && g.carryover === 2) && db.paid_leave_grants.length >= 6, JSON.stringify(db.paid_leave_grants.slice(0, 2)));

    console.log('\n== 開き直して、計算が同じか ==');
    const before = await owner.evaluate(CALC, months);
    ok('計算の結果がある（人件費・労務チェック・有給）', JSON.parse(before)[months[0]].stats.length === 8 && JSON.parse(before).pl.length === 8);
    await owner.reload(); await wait(owner, 1500); await owner.click('text=管理者メニュー'); await wait(owner, 1500);
    const after = await owner.evaluate(CALC, months);
    const diff = (a, b) => { const A = JSON.parse(a), B = JSON.parse(b); for (const k of Object.keys(A)) if (JSON.stringify(A[k]) !== JSON.stringify(B[k])) return k + ': ' + JSON.stringify(A[k]).slice(0, 200) + ' ≠ ' + JSON.stringify(B[k]).slice(0, 200); return ''; };
    ok('人件費・深夜・出勤日数・土日休み・有給・日別人件費・予算が、開き直しても同じ', before === after, diff(before, after));
    ok('労務チェック（扶養・社会保険など）も同じ', JSON.parse(before)[months[0]].issues.join() === JSON.parse(after)[months[0]].issues.join());
    ok('有給の付与・取得・残り・年5日も同じ（繰越・調整を含む）', JSON.stringify(JSON.parse(before).pl) === JSON.stringify(JSON.parse(after).pl));
    ok('予約も同じ', JSON.stringify(JSON.parse(before).res) === JSON.stringify(JSON.parse(after).res));

    console.log('\n== 画面と Excel ==');
    for (const [t, label] of [[2, '有給管理'], [3, '人件費・労務']]) { await owner.evaluate(i => go(i), t); await wait(owner, 300); }
    ok('有給管理・人件費の画面がエラーなく出る', (await owner.textContent('#app')).includes('労務チェック'));
    for (const [fn, name] of [['expXlsx()', 'シフト表'], ['expPL()', '有給管理簿']]) {
      const [d] = await Promise.all([owner.waitForEvent('download', { timeout: 20000 }), owner.evaluate(fn)]);
      const f = path.join(root, 'compare-output', 'calc-' + name + '.xlsx'); await d.saveAs(f);
      ok(name + 'の Excel が Supabase のデータで出せる', fs.statSync(f).size > 5000);
    }

    console.log('\n== スタッフのスマホの有給の残り ==');
    await owner.evaluate(() => { go(0); }); await wait(owner, 300);
    await owner.evaluate(m => { curStart = m[0]; norm(); render(); }, months); await wait(owner, 300);
    await owner.click('button:has-text("スタッフに公開")'); await saved(owner);      // 今月だけ公開（来月は未公開）
    await owner.evaluate(() => go(5)); await wait(owner, 800);
    await owner.evaluate(id => issueInvite(id), y.id); await wait(owner, 1200);
    const url = await owner.inputValue('#inv-url'); await owner.click('#md button:has-text("閉じる")');
    const phone = await device('山田のスマホ', { width: 390, height: 844 });
    await phone.goto(url); await wait(phone, 1000); await phone.click('button.lk-b'); await wait(phone, 2500);
    // 来月（未公開）に有給を申請して、店長が承認する
    const plDay = months[1].slice(0, 8) + '18';
    await phone.click('button:has-text("申請")'); await wait(phone);
    await phone.selectOption('#f_qt', 'pl'); await wait(phone, 200); await phone.fill('#f_qd', plDay); await phone.click('button:has-text("申請する")'); await wait(phone, 1000);
    await owner.evaluate(() => { go(1); refreshCloudRequests(); }); await wait(owner, 800);
    const req = db.requests.find(q => q.work_date === plDay);
    await owner.evaluate(id => approve(id), req.id); await saved(owner); await wait(owner, 500);
    const ownerRemain = await owner.evaluate(id => plInfo(S.staff.find(s => s.id === id)).remain, y.id);
    await phone.reload(); await wait(phone, 2500);
    const phoneRemain = await phone.evaluate(() => plInfo(S.staff[0]).remain);
    ok('スマホの有給の残りが、店長の画面と同じ（繰越・調整と、未公開の月に承認された有給を含む）', phoneRemain === ownerRemain, phone + ' ' + phoneRemain + ' / ' + ownerRemain);
    ok('スマホのマイシフトに、その残りが出る', (await phone.textContent('#app')).includes(`${ownerRemain}日`));
    ok('スマホには予約が届かない', await phone.evaluate(() => (S.res || []).length === 0));

    ok('どの端末でも画面のエラーは0件', errors.length === 0, errors.join(' / '));
    console.log(`\nすべてのテストに合格しました（${passed}項目）`);
  } catch (e) {
    if (!process.exitCode) { console.log('FAIL: ' + e.message); process.exitCode = 1; }
  } finally { await browser.close(); server.kill(); }
})();
