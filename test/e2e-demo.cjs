// 通し動作テスト（デモモード）：node test/e2e-demo.cjs
// ・https の偽オリジン https://pirocchi2001.github.io/souko-tanaoroshi/ をこのフォルダのファイルで応答
// ・母艦デモ：期限切れリストの配信、端末の初期設定QR（合言葉違い・60秒で消去）、端末の状況
// ・端末デモ：初期設定QRをカメラで読む（Chromeの模擬カメラに QR の映像を流す）、
//   リストの自動受信、「直前の商品をもう一度数える」、要確認 → 再送、時計ずれの表示
// 必要なもの：playwright（Chromium）、ffmpeg。画面写真は test/out/ に保存（リポジトリには入れない）
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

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
  return ctx;
}
function watch(page, name) {
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${name} console: ${m.text()}`); });
}
const jan = (b) => { let s = 0; for (let i = 0; i < 12; i++) s += +b[i] * (i % 2 ? 3 : 1); return b + ((10 - (s % 10)) % 10); };

(async () => {
  // テスト用の期限切れリスト（CSV、2列目がJAN。見出し・不正行入り）
  const jans = Array.from({ length: 250 }, (_, i) => jan(String(456000000000 + i * 13)));
  const csv = ['商品名,JAN', ...jans.map((j, i) => `商品${i},${j}`), 'ダメ,123'].join('\r\n');
  const csvPath = path.join(OUT, 'expired-test.csv');
  fs.writeFileSync(csvPath, csv);

  // ---------- 1. 母艦デモで初期設定QRを出し、画像を保存（模擬カメラ用） ----------
  const b1 = await chromium.launch({ executablePath: CHROME });
  const c1 = await newContext(b1);
  const m1 = await c1.newPage(); watch(m1, '母艦1');
  await m1.goto(BASE + 'mother.html?demo');
  await m1.waitForSelector('#list tr[data-id]');
  await m1.click('#setupBtn');
  await m1.fill('#suEmail', 'terminal@example.com');
  await m1.fill('#suPass', 'secret-pass');
  await m1.fill('#suKey', 'wrong-pass-123');
  await m1.click('#suShow');
  await m1.waitForFunction(() => /違う合言葉/.test(document.getElementById('suErr').textContent));
  check(await m1.locator('#suView').isHidden(), '母艦：合言葉が違うとQRを出さない');
  await m1.fill('#suKey', 'demo1234');
  await m1.fill('#suName', '7');
  await m1.click('#suShow');
  await m1.waitForSelector('#suView', { state: 'visible' });
  check(await m1.locator('.nophoto').innerText() === '撮影しない・画面共有しない', '母艦：QRに「撮影しない」を表示');
  check(await m1.inputValue('#suPass') === '' && await m1.inputValue('#suKey') === '', '母艦：QRを出したらパスワード・合言葉の入力欄を消す');
  check(await m1.inputValue('#suName') === '8', '母艦：端末の番号を次の番号（8）に進める');
  await m1.screenshot({ path: path.join(OUT, '01-mother-setup-qr.png') });
  const qrPng = path.join(OUT, 'setup-qr.png');
  await m1.locator('#suQr').screenshot({ path: qrPng });
  const y4m = path.join(OUT, 'setup-qr.y4m');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', qrPng, '-vf', 'scale=420:420,pad=640:480:110:30:white,format=yuv420p', '-t', '3', '-r', '10', y4m]);
  // 60秒で消えることの確認は後で（並行して時間を待つ）
  const wipeCheck = (async () => {
    await m1.waitForFunction(() => !document.getElementById('suQr').getAttribute('src'), null, { timeout: 70000 });
    const msg = await m1.locator('#suErr').innerText();
    check(/60秒/.test(msg) && await m1.locator('#suView').isHidden(), '母艦：QRは60秒で自動的に消える');
    await m1.keyboard.press('Escape');
  })();

  // ---------- 2. 模擬カメラ付きブラウザで、母艦デモ → 端末デモ ----------
  const b2 = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + y4m] });
  const c2 = await newContext(b2);
  const m = await c2.newPage(); watch(m, '母艦');
  await m.goto(BASE + 'mother.html?demo');
  await m.waitForSelector('#list tr[data-id]');

  // 期限切れリストの配信
  await m.click('#masterBtn');
  await m.waitForFunction(() => /配信中のリスト：なし/.test(document.getElementById('mstNow').textContent));
  await m.setInputFiles('#mstFile', csvPath);
  await m.waitForFunction(() => !document.getElementById('mstSend').disabled);
  const colLabel = await m.locator('#mstCol option:checked').innerText();
  check(/^B列/.test(colLabel), `母艦：JANの列を自動で選ぶ（${colLabel}）`);
  check(/有効なJAN 250件/.test(await m.locator('#mstMsg').innerText()), '母艦：有効JAN 250件（不正行は除外）');
  await m.screenshot({ path: path.join(OUT, '02-mother-master-dialog.png') });
  await m.click('#mstSend');
  await m.waitForSelector('#dlgMaster', { state: 'hidden' });
  const stored = await m.evaluate(() => JSON.parse(localStorage.getItem('tanaoroshi-demo-masters')));
  check(stored.expired && stored['expired-1'] && !JSON.stringify(stored).includes('expired-test') && !JSON.stringify(stored).includes(jans[3]), '母艦：配信データはファイル名・JANとも暗号のまま保存');
  await m.click('#masterBtn');
  await m.waitForFunction(() => /expired-test\.csv/.test(document.getElementById('mstNow').textContent));
  ok('母艦：配信中のリスト（ファイル名・件数）を復号して表示');
  await m.click('#mstClose');

  // 端末デモ：初期設定QRを読む
  const t = await c2.newPage(); watch(t, '端末');
  await t.setViewportSize({ width: 390, height: 844 });
  await t.goto(BASE + 'index.html?demo');
  await t.waitForSelector('#s-start.on');
  check(/QR/.test(await t.locator('#masterInfo').innerText()), '端末：リスト未読込時はQR初期設定を案内');
  await t.click('#startQrBtn');
  await t.waitForSelector('#m-confirm.on', { timeout: 30000 });
  const body = await t.locator('#cBody').innerText();
  check(/端末の番号：7/.test(body), '端末：模擬カメラで初期設定QRを読み取り、確認を表示');
  await t.click('#cYes');
  await t.waitForSelector('#setupWarn', { state: 'detached', timeout: 15000 });
  check(await t.locator('#s-start.on').count() === 1, '端末：作業開始画面から直接QRで初期設定できる');
  await t.click('#toSettings');
  await t.waitForFunction(() => /識別子/.test(document.getElementById('keyState').textContent), null, { timeout: 15000 });
  await t.waitForFunction(() => /母艦から受信/.test(document.getElementById('mCloud').textContent), null, { timeout: 15000 });
  check(await t.inputValue('#devName') === '7', '端末：暗号キーと端末の番号を設定（パスワードは保存しない）');
  const saved = await t.evaluate(() => new Promise((res) => { const r = indexedDB.open('tanaoroshi'); r.onsuccess = () => { const q = r.result.transaction('meta').objectStore('meta').getAll(); q.onsuccess = () => res(JSON.stringify(q.result.map((x) => [x.key, typeof x.value === 'object' && x.value && x.value.key ? '(CryptoKey)' : x.value]))); }; }));
  check(!/secret-pass|demo1234/.test(saved), '端末：端末内にパスワード・合言葉が残っていない');
  await t.screenshot({ path: path.join(OUT, '03-terminal-settings.png'), fullPage: true });
  await t.click('#setBack');
  await t.waitForFunction(() => /250件/.test(document.getElementById('masterInfo').textContent), null, { timeout: 5000 }).catch(() => {});
  check(/250件/.test(await t.locator('#masterInfo').innerText()) && /母艦から受信/.test(await t.locator('#masterInfo').innerText()), '端末：母艦が配信したリスト（250件）を自動で受信');

  // 作業：期限切れ商品の判定・直前の商品をもう一度・要確認→再送
  await t.waitForSelector('#s-start.on');
  await t.waitForSelector('#s-start.on');
  check(await t.locator('input[type=password]').count() === 0, '端末：作業開始画面にパスワード欄が無い');
  await t.fill('#fGondola', '１２-a'); await t.fill('#fShelf', '０３');
  check(await t.inputValue('#fGondola') === '12' && await t.inputValue('#fShelf') === '03', '端末：数字の欄は全角を半角にし、数字以外を入れない');
  await t.fill('#fStaff', 'someone@example.com');
  check(await t.inputValue('#fStaff') === '', '端末：自動入力されたメールアドレスは担当者番号に残さない');
  for (const id of ['fStaff', 'fDpt', 'fGondola', 'fShelf', 'xGondola', 'xShelf']) check(await t.getAttribute('#' + id, 'inputmode') === 'numeric', '端末：テンキー指定 ' + id);
  await t.fill('#fStaff', '1001'); await t.fill('#fDpt', '05'); await t.fill('#fGondola', '12'); await t.fill('#fShelf', '999');
  await t.click('#startBtn');
  await t.waitForSelector('#s-work.on');
  check(await t.locator('#againBtn').isDisabled(), '端末：最初は「直前の商品をもう一度数える」は押せない');
  await t.click('#manualBtn'); await t.fill('#manJan', jans[10]); await t.click('#manOk');
  await t.waitForSelector('#m-qty.on');
  check(await t.locator('#qAlert').isVisible(), '端末：配信されたリストで期限切れを判定');
  await t.click('#m-qty [data-q="6"]'); await t.click('#qConfirm');
  await t.waitForSelector('#m-qty', { state: 'hidden' });
  check(/…/.test(await t.locator('#againJan').innerText()) && await t.locator('#againBtn').isEnabled(), '端末：直前の商品のJAN下6桁を表示');
  await t.screenshot({ path: path.join(OUT, '04-terminal-work.png') });
  await t.click('#againBtn');
  await t.waitForSelector('#m-qty.on');
  check(await t.locator('#qJan').innerText() === jans[10] && /登録済み 6/.test(await t.locator('#qMerge').innerText()), '端末：「直前の商品をもう一度数える」で同じ商品の数量入力が開く');
  await t.click('#m-qty [data-k="3"]'); await t.click('#qConfirm');
  await t.waitForSelector('#m-qty', { state: 'hidden' });
  check(await t.locator('#items .qty').first().innerText() === '9', '端末：6＋3＝9 に合算');
  await t.click('#completeBtn'); await t.click('#cYes');
  await t.waitForSelector('#s-done.on');
  await t.waitForFunction(() => document.getElementById('doneState').textContent === '要確認', null, { timeout: 10000 });
  ok('端末：棚999（デモで1回だけ拒否）が「要確認」になる');
  await t.click('#nextBtn');
  await t.click('#toOutbox');
  await t.waitForSelector('[data-retry]');
  await t.screenshot({ path: path.join(OUT, '05-terminal-outbox-rejected.png') });
  await t.click('[data-retry]'); await t.click('#cYes');
  await t.waitForFunction(() => document.querySelector('#obList .badge')?.textContent === '送信済み', null, { timeout: 10000 });
  ok('端末：「再送」で送信待ちに戻り、送信済みになる');

  // 母艦：端末の状況（端末デモからの報告が載る）
  await m.click('#progBtn');
  await m.waitForFunction(() => /<b>7<\/b>/.test(document.getElementById('devList').innerHTML), null, { timeout: 15000 });
  const devText = await m.locator('#devList').innerText();
  check(/要確認 2件/.test(devText) && /時計が約6日進んで/.test(devText) && /しばらく連絡なし/.test(devText), '母艦：要確認・時計ずれ・連絡途絶の端末を表示（見本）');
  check(/v1\.7\.0/.test(devText), '母艦：端末デモ（番号7）の報告を表示');
  await m.screenshot({ path: path.join(OUT, '06-mother-progress-devices.png') });

  // 時計ずれ（端末の時計が7日進んでいる）
  const t2 = await c2.newPage(); watch(t2, '端末(時計ずれ)');
  await t2.setViewportSize({ width: 390, height: 844 });
  await t2.goto(BASE + 'index.html?demo&clock=7');
  await t2.waitForSelector('#clockWarn');
  check(/端末の日時設定を確認してください/.test(await t2.locator('#clockWarn').innerText()), '端末：時計ずれを開始画面に表示');
  await t2.fill('#fStaff', '1002'); await t2.fill('#fShelf', '3');
  await t2.click('#startBtn'); await t2.waitForSelector('#s-work.on');
  await t2.click('#manualBtn'); await t2.fill('#manJan', jan('490000000001')); await t2.click('#manOk');
  await t2.click('#m-qty [data-q="1"]'); await t2.click('#qConfirm');
  await t2.waitForSelector('#m-qty', { state: 'hidden' });
  await t2.click('#completeBtn'); await t2.click('#cYes');
  await t2.waitForFunction(() => /日時設定/.test(document.getElementById('doneMsg').textContent), null, { timeout: 10000 });
  check(await t2.locator('#doneState').innerText() === '送信待ち', '端末：時計ずれで拒否されても「要確認」にせず送信待ちのまま');
  await t2.click('#nextBtn'); await t2.click('#toOutbox');
  await t2.waitForSelector('#obWarn .clockErr');
  check(/約7日進んでいます/.test(await t2.locator('#obWarn').innerText()), '端末：送信状況に「端末の日時設定を確認してください（約7日進んでいます）」');
  await t2.screenshot({ path: path.join(OUT, '07-terminal-clock.png') });

  await wipeCheck;
  await b1.close(); await b2.close();
  const real = errors.filter((e) => !/favicon/.test(e));
  if (real.length) { console.log('\nページのエラー：\n' + real.join('\n')); process.exit(1); }
  console.log(`\nすべて成功（${pass}項目）。画面写真：test/out/`);
})().catch((e) => { console.error(e); if (errors.length) console.log(errors.join('\n')); process.exit(1); });
