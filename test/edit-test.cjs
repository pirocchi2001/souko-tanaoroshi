// 修正機能の確認（デモ画面）。実行：node test/edit-test.cjs（playwright が必要）
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..');
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png' };
let failed = 0;
const ok = (c, m) => { console.log((c ? '  ✓ ' : '  ✗ ') + m); if (!c) failed++; };
(async () => {
  const srv = http.createServer((q, r) => {
    const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
    if (!f.startsWith(root) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f));
  });
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  const errors = [];

  const m = await browser.newPage({ viewport: { width: 1366, height: 800 } });
  m.on('pageerror', (e) => errors.push(e.message));
  await m.goto(base + '/mother.html?demo');
  await m.locator('#list tr[data-id]').first().click();
  const id = await m.locator('#list tr.sel').getAttribute('data-id');
  await m.click('#editBtn');
  const rows = m.locator('#edRows tr');
  const n = await rows.count();
  await rows.first().locator('.edQty').fill('0');
  await m.click('#edSave');
  ok((await m.textContent('#edErr')).includes('数量'), '母艦：数量0は保存できない');
  await rows.first().locator('.edQty').fill('77');
  await rows.first().locator('.edJan').fill('4901234567890');
  await m.click('#edSave');
  ok((await m.textContent('#edErr')).includes('JAN'), '母艦：チェックデジット違いは保存できない');
  await rows.first().locator('.edJan').fill('4901234567894');
  await rows.nth(1).locator('.edDel').click();
  await m.fill('#edShelf', '9');
  await m.click('#edSave');
  await m.waitForSelector('#dlgEdit', { state: 'hidden' });
  const row = m.locator(`#list tr[data-id="${id}"]`);
  ok((await row.locator('td').nth(5).textContent()) === '9', '母艦：棚番号の修正が一覧に出る');
  ok(Number(await row.locator('td.num').textContent()) === n - 1, '母艦：行の削除で品目数が減る');
  await row.click(); await m.click('#editBtn');
  ok((await rows.first().locator('.edQty').inputValue()) === '77', '母艦：直した数量が残っている');
  await m.click('#edCancel');
  await m.click('#toggleBtn'); await m.selectOption('#fStatus', 'printed'); await row.click();
  ok(await m.locator('#editBtn').isDisabled(), '母艦：印刷済みは修正できない');

  // QRの下のパスワード（ダミーの値で確認）
  await m.click('#logoutBtn');
  await m.fill('#pass', 'dummy-pass'); await m.press('#pass', 'Enter');
  await m.click('#qrBtn');
  ok((await m.textContent('#qrPass')) === 'パスワード：dummy-pass', '母艦：ログイン中はQRの下にパスワードを表示');
  await m.click('#qrClose'); await m.click('#logoutBtn');
  ok((await m.evaluate(() => localStorage.getItem('tanaoroshi-mother-pass'))) === null, '母艦：ログアウトで覚えた値を消す');

  const t = await browser.newPage({ viewport: { width: 390, height: 800 } });
  t.on('pageerror', (e) => errors.push(e.message));
  await t.goto(base + '/index.html?demo');
  await t.waitForTimeout(1500);
  // 送信済みの棚を端末内に1件作る
  await t.evaluate(async () => {
    const M = await import('./master.js');
    await M.replaceMaster(['4900000000009'], 'test.csv');
    const W = await import('./work.js');
    await W.startShelf({ staffNo: '1023', dpt: '05', gondola: '1', shelf: '1' });
    await W.addScan('4901234567894', 3);
    await W.completeShelf();
  });
  await t.waitForTimeout(800);
  await t.reload(); await t.waitForTimeout(1500);
  const fix = async () => { await t.click('#toOutbox'); await t.locator('[data-fix]').first().click(); await t.getByRole('button', { name: '修正する' }).click(); await t.waitForSelector('#items [data-edit]'); };
  const state = () => t.evaluate(async () => (await (await import('./outbox.js')).listOutbox()).map((r) => [r.sheetId, r.state, r.sheet.items[0].qty]));
  const before = await state();
  await fix();
  ok((await state()).length === 0, '端末：修正中は送信状況の一覧から外れる');
  await t.click('#hEdit'); await t.click('#xDiscard'); await t.getByRole('button', { name: '破棄する', exact: true }).click();
  await t.waitForTimeout(500);
  ok(JSON.stringify(await state()) === JSON.stringify(before), '端末：破棄すると直す前の記録が戻る');
  await fix();
  await t.locator('[data-edit]').first().click(); await t.fill('#eQty', '8'); await t.click('#eSave');
  await t.click('#completeBtn'); await t.getByRole('button', { name: '完了して送信', exact: true }).click();
  await t.waitForTimeout(1000);
  const after = await state();
  ok(after.length === 1 && after[0][0] === before[0][0] && after[0][2] === 8, '端末：同じ棚IDで直した内容を送り直す');
  ok(!errors.length, 'ページのエラーなし ' + errors.join(' / '));
  await browser.close(); srv.close();
  console.log(failed ? `失敗 ${failed}` : 'すべて成功');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
