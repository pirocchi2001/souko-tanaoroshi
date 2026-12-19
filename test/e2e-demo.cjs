// 通し動作テスト（デモモード）：node test/e2e-demo.cjs
// ・https の偽オリジン https://pirocchi2001.github.io/souko-tanaoroshi/ をこのフォルダのファイルで応答
// ・v1.8.0（案A：暗号化・合言葉・QR初期設定を廃止）の確認
//   母艦：合言葉・QR初期設定の画面が無い、旧形式（暗号化）データの表示と削除、期限切れリストの配信（平文）、
//         端末の状況、30分無操作で自動ログアウト（テストでは ?idle=秒 で短縮）、PC幅でのレイアウト
//   端末：合言葉・QRの画面が無い、リストの自動受信、期限切れの全画面警告（確認するまで閉じない・振動）、
//         「直前の商品をもう一度数える」、要確認 → 再送、送る形が firestore.rules と一致、
//         送信済みは1日で削除、全消去（確認2回・完了表示）、時計ずれの表示
// 必要なもの：playwright。画面写真は test/out/ に保存（リポジトリには入れない）
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const ORIGIN = 'https://pirocchi2001.github.io';
const BASE = ORIGIN + '/souko-tanaoroshi/';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.webp': 'image/webp', '.css': 'text/css' };
const CHROME = fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;

const errors = [];
let pass = 0;
const ok = (m) => { pass++; console.log('  ✓ ' + m); };
function check(cond, m) { if (!cond) throw new Error('失敗：' + m); ok(m); }

async function newContext(browser) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 860 }, locale: 'ja-JP', permissions: ['camera'] });
  await ctx.route(ORIGIN + '/**', async (route) => {
    const u = new URL(route.request().url());
    let p = decodeURIComponent(u.pathname.replace(/^\/souko-tanaoroshi\//, '/'));
    if (p.endsWith('/')) p += 'index.html';
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) return route.fulfill({ status: 404, body: 'not found' });
    route.fulfill({ status: 200, body: fs.readFileSync(f), headers: { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', date: new Date().toUTCString() } });
  });
  // 振動の記録（Android の振動を確かめる。iPhone は振動の仕組みが無い）
  await ctx.addInitScript(() => { window.__vib = []; navigator.vibrate = (p) => { window.__vib.push(p); return true; }; });
  return ctx;
}
function watch(page, name) {
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name} console: ${m.text()}`); });
}
const jan = (b) => { let s = 0; for (let i = 0; i < 12; i++) s += +b[i] * (i % 2 ? 3 : 1); return b + ((10 - (s % 10)) % 10); };
// 画面の文字（隠れている画面・ダイアログも含む）に合言葉・QR初期設定・暗号の記述が無いか
const forbiddenText = (page) => page.evaluate(() => {
  const t = document.body.cloneNode(true);
  t.querySelectorAll('script,style').forEach((e) => e.remove());
  const text = t.textContent + ' ' + [...document.querySelectorAll('[title],[placeholder],[alt]')].map((e) => (e.title || '') + (e.placeholder || '') + (e.alt || '')).join(' ');
  return ['合言葉', '暗号キー', '初期設定QR', 'QRを読み取る', 'QRで初期設定', '端末の初期設定', '撮影しない'].filter((w) => text.includes(w));
});
const idb = (page, fn) => page.evaluate(fn);

(async () => {
  const jans = Array.from({ length: 250 }, (_, i) => jan(String(456000000000 + i * 13)));
  const csv = ['商品名,JAN', ...jans.map((j, i) => `商品${i},${j}`), 'ダメ,123'].join('\r\n');
  const csvPath = path.join(OUT, 'expired-test.csv');
  fs.writeFileSync(csvPath, csv);
  const rulesText = fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8');

  const browser = await chromium.launch({ executablePath: CHROME });
  const ctx = await newContext(browser);

  // ---------- 1. 母艦デモ ----------
  const m = await ctx.newPage(); watch(m, '母艦');
  await m.goto(BASE + 'mother.html?demo');
  await m.waitForSelector('#list tr[data-id]');
  check(await m.locator('#setupBtn, #keyBtn, #dlgSetup, #dlgKey, #suQr').count() === 0, '母艦：「端末の初期設定（QR）」「暗号キー」のボタン・画面が無い');
  const mBad = await forbiddenText(m);
  check(mBad.length === 0, '母艦：画面・説明文に合言葉・QR初期設定・暗号キーの記述が無い' + (mBad.length ? `（${mBad}）` : ''));

  // 使い方（説明書）：母艦の中にあり、ボタンで開閉できる
  check(await m.locator('#helpBtn').isVisible(), '母艦：ヘッダーに「使い方」ボタンがある');
  await m.click('#helpBtn');
  const helpOk = await m.evaluate(() => { const d = document.getElementById('dlgHelp'); const h = [...d.querySelectorAll('h4')].map((x) => x.textContent); return { open: d.open, n: h.length, t: d.textContent }; });
  check(helpOk.open && helpOk.n >= 10, `母艦：使い方が開き、見出しが ${helpOk.n} 項目ある`);
  check(['このPDFを即プリント', '印刷済にする', '期限切れリスト配信', 'ログアウト', '100%', '困ったとき'].every((w) => helpOk.t.includes(w)), '母艦：使い方に、印刷・ログアウト・期限切れ配信・倍率・困ったときの説明がある');
  // 説明書の中のボタン名が、実際の画面のボタン名と一致している（画面を変えたら説明も直す）
  const btnNames = await m.evaluate(() => [...document.querySelectorAll('#dlgHelp .btnname')].map((x) => x.textContent.trim()));
  const realText = await m.evaluate(() => [...document.querySelectorAll('body *:not(#dlgHelp):not(#dlgHelp *)')].map((e) => (e.children.length === 0 ? e.textContent : '') + ' ' + (e.title || '') + ' ' + (e.placeholder || '')).join('|'));
  const missingBtn = [...new Set(btnNames)].filter((n) => !realText.includes(n));
  check(missingBtn.length === 0, '母艦：使い方のボタン名が実際の画面と一致している' + (missingBtn.length ? `（${missingBtn}）` : ''));
  await m.click('#helpClose');
  check(await m.locator('#dlgHelp').evaluate((d) => !d.open), '母艦：使い方を閉じられる');

  // 旧形式（暗号化）のデータ
  await m.selectOption('#fStatus', 'all');
  const legacyRow = m.locator('#list tr', { hasText: '旧形式（暗号化）のデータ' });
  check(await legacyRow.count() === 1, '母艦：v1.7 までの暗号化データを「旧形式（暗号化）のデータ」と表示（画面は止まらない）');
  await legacyRow.click();
  check(await m.locator('#printBtn').isDisabled() && await m.locator('#delBtn').isEnabled() && /この版では読めません/.test(await m.locator('#selInfo').innerText()), '母艦：旧形式は印刷できず、削除はできる');
  check(await m.locator('#legacyBtn').isVisible(), '母艦：「旧形式（暗号化）のデータを削除」ボタンを表示');
  await m.screenshot({ path: path.join(OUT, '01-mother-legacy.png') });
  // 普通のデータは読める（PDFも出る）
  const nRows = await m.locator('#list tr[data-id]').count();
  await m.locator('#list tr[data-id]').first().click();
  check(await m.locator('#printBtn').isEnabled() && /担当 \d+/.test(await m.locator('#selInfo').innerText()), '母艦：新しい形（暗号化なし）の棚データを表示・印刷できる');
  m.once('dialog', (d) => d.accept());
  await m.click('#legacyBtn');
  await m.waitForFunction(() => !/旧形式/.test(document.getElementById('list').textContent));
  check(await m.locator('#list tr[data-id]').count() === nRows - 1 && await m.locator('#legacyBtn').isHidden(), '母艦：旧形式のデータをまとめて削除できる');
  await m.selectOption('#fStatus', 'unprinted');

  // 期限切れリストの配信：まず v1.7 の暗号化した配信が残っている状態
  await m.evaluate(() => localStorage.setItem('tanaoroshi-demo-masters', JSON.stringify({ expired: { schemaVersion: 1, rev: 'old', parts: 1, enc: { v: 1, alg: 'A256GCM', kid: 'x', iv: 'AAAAAAAAAAAAAAAA', ct: 'zz' } } })));
  await m.click('#masterBtn');
  await m.waitForFunction(() => /旧形式（暗号化）/.test(document.getElementById('mstNow').textContent));
  ok('母艦：配信中のリストが旧形式なら「配信し直して」と表示');
  await m.click('#mstClose');

  // ---------- 2. 端末デモ（同じブラウザ） ----------
  const t = await ctx.newPage(); watch(t, '端末');
  await t.setViewportSize({ width: 390, height: 844 });
  await t.goto(BASE + 'index.html?demo');
  await t.waitForSelector('#s-start.on');
  check(await t.locator('#qrSetupBtn, #startQrBtn, #m-qrscan, #kPass, #kSave').count() === 0, '端末：QR読取・合言葉の入力欄が無い');
  const tBad = await forbiddenText(t);
  check(tBad.length === 0, '端末：画面・説明文に合言葉・QR・暗号キーの記述が無い' + (tBad.length ? `（${tBad}）` : ''));
  check(await t.locator('input[type=password]').count() === 0, '端末：作業開始画面にパスワード欄が無い');
  await t.click('#toSettings');
  await t.waitForFunction(() => /旧形式（暗号化）/.test(document.getElementById('mCloud').textContent), null, { timeout: 10000 });
  ok('端末：旧形式の配信は読まずに「母艦で配信し直して」と表示（止まらない）');
  check(await t.locator('#lPass').getAttribute('type') === 'password' && await t.locator('#lEmail').count() === 0 && await t.locator('#loginForm input').count() === 1, '端末：設定画面ではログインのパスワード欄だけがある（メール欄なし）');
  await t.fill('#devName', '7'); await t.dispatchEvent('#devName', 'change');
  await t.click('#setBack');

  // 母艦で配信（暗号化なし） → 端末が自動で受信
  await m.click('#masterBtn');
  await m.setInputFiles('#mstFile', csvPath);
  await m.waitForFunction(() => !document.getElementById('mstSend').disabled);
  check(/^B列/.test(await m.locator('#mstCol option:checked').innerText()) && /有効なJAN 250件/.test(await m.locator('#mstMsg').innerText()), '母艦：JANの列を自動で選び、有効JAN 250件');
  check(await m.locator('#mstSend').innerText() === '配信する', '母艦：ボタンは「配信する」（暗号化の表記なし）');
  await m.screenshot({ path: path.join(OUT, '02-mother-master-dialog.png') });
  await m.click('#mstSend');
  await m.waitForSelector('#dlgMaster', { state: 'hidden' });
  const stored = await m.evaluate(() => JSON.parse(localStorage.getItem('tanaoroshi-demo-masters')));
  check(stored.expired.schemaVersion === 2 && stored.expired.fileName === 'expired-test.csv' && stored['expired-1'].jans.includes(jans[3]) && !JSON.stringify(stored).includes('"enc"'), '母艦：配信データは平文（ファイル名・JAN）で、暗号の項目が無い');
  await t.waitForFunction(() => /250件/.test(document.getElementById('masterInfo').textContent) && /母艦から受信/.test(document.getElementById('masterInfo').textContent), null, { timeout: 15000 });
  ok('端末：母艦が配信したリスト（250件）を自動で受信');

  // 作業：期限切れの全画面警告
  await t.fill('#fStaff', '1001'); await t.fill('#fDpt', '05'); await t.fill('#fGondola', '12'); await t.fill('#fShelf', '999');
  await t.click('#startBtn');
  await t.waitForSelector('#s-work.on');
  check(await t.locator('#againBtn').isDisabled(), '端末：最初は「直前の商品をもう一度数える」は押せない');
  // 期限切れでない商品：警告なしで数量入力
  await t.click('#manualBtn'); await t.fill('#manJan', jan('490000000001')); await t.click('#manOk');
  await t.waitForSelector('#m-qty.on');
  check(await t.locator('#m-expired').isHidden(), '端末：期限切れでない商品は警告なしで数量入力');
  await t.click('#m-qty [data-q="1"]'); await t.click('#qConfirm');
  await t.waitForSelector('#m-qty', { state: 'hidden' });
  // 期限切れ商品
  await t.evaluate(() => { window.__vib = []; });
  await t.click('#manualBtn'); await t.fill('#manJan', jans[10]); await t.click('#manOk');
  await t.waitForSelector('#m-expired.on');
  check(await t.locator('#m-qty').isHidden(), '端末：期限切れは赤い全画面の警告を先に出し、数量入力はまだ開かない');
  const box = await t.locator('#m-expired').boundingBox();
  check(box.width >= 389 && box.height >= 843 && await t.locator('#xpJan').innerText() === jans[10], '端末：警告は全画面でJANを表示');
  await t.screenshot({ path: path.join(OUT, '03-terminal-expired-warning.png') });
  await t.keyboard.press('Escape');
  await t.mouse.click(20, 20);
  await t.waitForTimeout(2300);
  check(await t.locator('#m-expired').isVisible(), '端末：Escや画面の端を押しても警告は閉じない');
  const vib = await t.evaluate(() => window.__vib);
  check(vib.length >= 2, `端末：Android向けに振動（読取時＋確認するまで繰り返し、${vib.length}回）`);
  await t.click('#xpOk');
  await t.waitForSelector('#m-qty.on');
  check(await t.locator('#m-expired').isHidden() && await t.locator('#qAlert').isVisible() && await t.locator('#qJan').innerText() === jans[10], '端末：「確認しました」の後に数量入力が開く（期限切れ表示つき）');
  await t.click('#m-qty [data-q="6"]'); await t.click('#qConfirm');
  await t.waitForSelector('#m-qty', { state: 'hidden' });
  check(/…/.test(await t.locator('#againJan').innerText()), '端末：直前の商品のJAN下6桁を表示');
  await t.click('#againBtn');
  await t.waitForSelector('#m-expired.on');
  await t.click('#xpOk');
  await t.waitForSelector('#m-qty.on');
  check(await t.locator('#qJan').innerText() === jans[10] && /登録済み 6/.test(await t.locator('#qMerge').innerText()), '端末：「直前の商品をもう一度数える」も期限切れなら警告 → 同じ商品の数量入力');
  await t.click('#m-qty [data-k="3"]'); await t.click('#qConfirm');
  await t.waitForSelector('#m-qty', { state: 'hidden' });
  check(await t.locator('#items .qty').first().innerText() === '9', '端末：6＋3＝9 に合算');
  await t.screenshot({ path: path.join(OUT, '04-terminal-work.png') });

  // 完了 → 要確認 → 再送
  await t.click('#completeBtn'); await t.click('#cYes');
  await t.waitForSelector('#s-done.on');
  await t.waitForFunction(() => document.getElementById('doneState').textContent === '要確認', null, { timeout: 10000 });
  ok('端末：棚999（デモで1回だけ拒否）が「要確認」になる');
  const payload = await t.evaluate(() => JSON.parse(sessionStorage.getItem('tanaoroshi-demo-last-payload')));
  const ruleKeys = rulesText.match(/validSheet\(d, sheetId\) \{\s*return d\.keys\(\)\.hasOnly\(\[([^\]]+)\]\)/)[1].replace(/\s/g, '').split(',').map((s) => s.replace(/'/g, '')).sort();
  const sentKeys = Object.keys(payload).concat('receivedAt').filter((k, i, a) => a.indexOf(k) === i).sort();
  check(JSON.stringify(ruleKeys) === JSON.stringify(sentKeys), '端末：送る棚データの項目が firestore.rules（schemaVersion 3）と一致');
  check(payload.schemaVersion === 3 && !('enc' in payload) && payload.staffNo === '1001' && payload.items.length === 2 && payload.itemCount === 2 && payload.expiredCount === 1 && payload.items.some((i) => i.jan === jans[10] && i.qty === 9 && i.expired), '端末：棚データは暗号化せず、担当・明細・期限切れの件数をそのまま送る');
  const days = (payload.expireAt - Date.now()) / 86400000;
  check(days > 24.9 && days < 25.1, '端末：削除予定日時は送信の25日後');
  await t.click('#nextBtn');
  await t.click('#toOutbox');
  await t.waitForSelector('[data-retry]');
  await t.click('[data-retry]'); await t.click('#cYes');
  await t.waitForFunction(() => document.querySelector('#obList .badge')?.textContent === '送信済み', null, { timeout: 10000 });
  ok('端末：「再送」で送信待ちに戻り、送信済みになる');

  // 送信済みは端末に1日だけ残す
  await idb(t, () => new Promise((res) => {
    const r = indexedDB.open('tanaoroshi');
    r.onsuccess = () => {
      const tx = r.result.transaction('outbox', 'readwrite'); const st = tx.objectStore('outbox');
      const base = { sheet: { sheetId: '', staffNo: '1', dpt: '', gondola: '', shelf: '1', items: [], itemCount: 0 }, state: 'sent', attempts: 0, lastError: '', queuedAt: Date.now() - 30 * 3600000 };
      st.put({ ...base, sheetId: 'old-25h', sheet: { ...base.sheet, sheetId: 'old-25h' }, sentAt: Date.now() - 25 * 3600000 });
      st.put({ ...base, sheetId: 'new-23h', sheet: { ...base.sheet, sheetId: 'new-23h' }, sentAt: Date.now() - 23 * 3600000 });
      tx.oncomplete = () => { r.result.close(); res(); };
    };
  }));
  await t.click('#obSend');
  await t.waitForTimeout(800);
  const ids = await idb(t, () => new Promise((res) => { const r = indexedDB.open('tanaoroshi'); r.onsuccess = () => { const q = r.result.transaction('outbox').objectStore('outbox').getAllKeys(); q.onsuccess = () => { r.result.close(); res(q.result); }; }; }));
  check(!ids.includes('old-25h') && ids.includes('new-23h'), '端末：送信済みは1日（24時間）を過ぎたら端末から削除（23時間前のものは残る）');

  // 母艦：端末の状況（端末デモからの報告が載る）
  await m.click('#progBtn');
  await m.waitForFunction(() => /<b>7<\/b>/.test(document.getElementById('devList').innerHTML), null, { timeout: 15000 });
  const devText = await m.locator('#devList').innerText();
  check(/要確認 2件/.test(devText) && /時計が約6日進んで/.test(devText) && /しばらく連絡なし/.test(devText), '母艦：要確認・時計ずれ・連絡途絶の端末を表示（見本）');
  check(/v1\.8\.0|v1\.7|-/.test(devText), '母艦：端末デモ（番号7）の報告を表示');
  await m.screenshot({ path: path.join(OUT, '05-mother-progress-devices.png') });

  // 時計ずれ（端末の時計が7日進んでいる）
  const t2 = await ctx.newPage(); watch(t2, '端末(時計ずれ)');
  await t2.setViewportSize({ width: 390, height: 844 });
  await t2.goto(BASE + 'index.html?demo&clock=7');
  await t2.waitForSelector('#clockWarn');
  check(/端末の日時設定を確認してください/.test(await t2.locator('#clockWarn').innerText()), '端末：時計ずれを開始画面に表示');
  await t2.fill('#fStaff', '1002'); await t2.fill('#fShelf', '3');
  await t2.click('#startBtn'); await t2.waitForSelector('#s-work.on');
  await t2.click('#manualBtn'); await t2.fill('#manJan', jan('490000000002')); await t2.click('#manOk');
  await t2.click('#m-qty [data-q="1"]'); await t2.click('#qConfirm');
  await t2.waitForSelector('#m-qty', { state: 'hidden' });
  await t2.click('#completeBtn'); await t2.click('#cYes');
  await t2.waitForFunction(() => /日時設定/.test(document.getElementById('doneMsg').textContent), null, { timeout: 10000 });
  check(await t2.locator('#doneState').innerText() === '送信待ち', '端末：時計ずれで拒否されても「要確認」にせず送信待ちのまま');
  await t2.click('#nextBtn'); await t2.click('#toOutbox');
  await t2.waitForSelector('#obWarn .clockErr');
  check(/約7日進んでいます/.test(await t2.locator('#obWarn').innerText()), '端末：送信状況に「端末の日時設定を確認してください（約7日進んでいます）」');
  await t2.close();

  // ---------- 3. 母艦：30分無操作で自動ログアウト（?idle=6 で6秒に短縮） ----------
  const mi = await ctx.newPage(); watch(mi, '母艦(自動ログアウト)');
  await mi.goto(BASE + 'mother.html?demo&idle=6');
  await mi.waitForSelector('#list tr[data-id]');
  // 操作していれば続けられる
  for (let i = 0; i < 9; i++) { await mi.mouse.move(100 + i * 10, 300); await mi.waitForTimeout(1000); }
  check(await mi.locator('#appView').isVisible(), '母艦：操作していればログアウトしない（9秒・上限6秒）');
  await mi.waitForSelector('#idleBar.on', { timeout: 8000 });
  check(/自動ログアウト/.test(await mi.locator('#idleBar').innerText()), '母艦：ログアウトの前に予告を表示');
  await mi.waitForSelector('#loginView', { state: 'visible', timeout: 8000 });
  check(await mi.locator('#appView').isHidden() && /操作がなかったため、自動でログアウトしました/.test(await mi.locator('#loginInfo').innerText()), '母艦：一定時間操作がないと自動でログアウトしてログイン画面に戻る');
  check(await mi.locator('#list tr[data-id]').count() === 0, '母艦：ログアウト後は画面に棚データを残さない');
  await mi.screenshot({ path: path.join(OUT, '06-mother-auto-logout.png') });
  check(await mi.locator('#email').count() === 0 && await mi.locator('#login input:visible').count() === 1, '母艦：ログイン画面はパスワード欄だけ（メール欄なし）');
  await mi.fill('#pass', 'x');
  await mi.click('#login button');
  await mi.waitForSelector('#list tr[data-id]');
  check(await mi.locator('#loginInfo').isHidden(), '母艦：ログインし直すと元の画面に戻る');
  await mi.close();

  // ---------- 4. 母艦：PC の画面幅（#nye739） ----------
  for (const [w, h] of [[1920, 1080], [1366, 768], [1024, 768]]) {
    await m.setViewportSize({ width: w, height: h });
    await m.click('#listBtn');
    await m.waitForTimeout(200);
    const over = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const headOk = await m.evaluate(() => { const r = document.getElementById('masterBtn').getBoundingClientRect(); return r.right <= window.innerWidth && r.width > 0; });
    check(over <= 0 && headOk, `母艦：PC幅 ${w}×${h} で横にはみ出さない`);
    await m.screenshot({ path: path.join(OUT, `07-mother-${w}.png`) });
  }

  // 狭い画面（スマホ・小さいウィンドウ）でも端末用QRが見える・押せる・はみ出さない
  for (const [w, h] of [[600, 800], [390, 800]]) {
    await m.setViewportSize({ width: w, height: h });
    await m.waitForTimeout(200);
    const q = await m.evaluate(() => { const r = document.getElementById('qrBtn').getBoundingClientRect(); return { vis: r.width > 0 && r.height > 0, right: r.right, over: document.documentElement.scrollWidth - window.innerWidth }; });
    check(q.vis && q.right <= w && q.over <= 0, `母艦：幅 ${w}px でも端末用QRが表示され、はみ出さない`);
    await m.screenshot({ path: path.join(OUT, `07-mother-${w}.png`) });
  }
  await m.click('#qrBtn');
  check(await m.locator('#dlgQr').evaluate((d) => d.open), '母艦：狭い画面でもQRを押すと大きなQRが開く');
  await m.click('#qrClose');
  await m.setViewportSize({ width: 1366, height: 768 });

  // ---------- 5. 端末：全消去 ----------
  await t.click('#obBack');
  await t.click('#toSettings');
  await t.locator('#wipeBtn').scrollIntoViewIfNeeded();
  await t.screenshot({ path: path.join(OUT, '08-terminal-settings.png'), fullPage: true });
  // やめる → 何も消えない
  await t.click('#wipeBtn');
  await t.waitForSelector('#m-confirm.on');
  await t.click('#cNo');
  const still = await idb(t, () => new Promise((res) => { const r = indexedDB.open('tanaoroshi'); r.onsuccess = () => { const q = r.result.transaction('master').objectStore('master').count(); q.onsuccess = () => { r.result.close(); res(q.result); }; }; }));
  check(still === 250, '端末：全消去の確認で「やめる」なら何も消えない');
  await t.click('#wipeBtn');
  await t.waitForSelector('#m-confirm.on');
  check(/元に戻せません/.test(await t.locator('#cBody').innerText()), '端末：全消去は1回目の確認で消すものを表示');
  await t.click('#cYes');
  await t.waitForFunction(() => document.getElementById('cTitle').textContent === '本当に全消去しますか？');
  check(/全消去する/.test(await t.locator('#cYes').innerText()), '端末：2回目の確認（誤操作防止）');
  await t.click('#cYes');
  await t.waitForSelector('#s-wiped.on', { timeout: 15000 });
  check(await t.locator('#wipedState').innerText() === '消去が完了しました', '端末：「消去が完了しました」を画面に表示');
  await t.screenshot({ path: path.join(OUT, '09-terminal-wiped.png') });
  const left = await t.evaluate(async () => ({ dbs: (await indexedDB.databases()).map((d) => d.name), ls: Object.keys(localStorage).filter((k) => k.startsWith('tanaoroshi')) }));
  check(!left.dbs.includes('tanaoroshi') && left.ls.length === 0, '端末：端末内DB（作業・送信状況・リスト・設定）とデモの保存値が消えている');
  await t.click('#wipedReload');
  await t.waitForSelector('#s-start.on');
  check(/未読込/.test(await t.locator('#masterInfo').innerText()), '端末：開き直すと、期限切れリストも未読込の初期状態');

  await browser.close();
  const real = errors.filter((e) => !/favicon/.test(e));
  if (real.length) { console.log('\nページのエラー：\n' + real.join('\n')); process.exit(1); }
  console.log(`\nすべて成功（${pass}項目）。画面写真：test/out/`);
})().catch((e) => { console.error(e); if (errors.length) console.log(errors.join('\n')); process.exit(1); });
