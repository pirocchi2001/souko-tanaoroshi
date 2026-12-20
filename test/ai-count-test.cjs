// 写真で数える（ai_count.html）の自動テスト：node test/ai-count-test.cjs
// ・test/ai_count/ の写真を読み込み、自動カウント・見本指定・拡大・ピンチ・範囲枠・奥行き・CSVを確かめる
// ・写真は作った画像（正解の数が分かっているもの）。実際の写真を足すときは CASES に1行足す
//   例：{ file: 'real/hook01.jpg', expect: 24 }（実写真は公開リポジトリに入れず、test/ai_count/real/ に置いて .gitignore で外す）
// 必要なもの：playwright。画面写真は test/out/ に保存（リポジトリには入れない）
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(__dirname, 'ai_count');
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });
const PAGE = 'file://' + path.join(ROOT, 'ai_count.html');
const CHROME = fs.existsSync('/usr/bin/google-chrome') ? '/usr/bin/google-chrome' : undefined;

// 自動で数えたときの正解（color は色グループごとの数、多い順）
const CASES = [
  { file: 'dots.jpg', expect: 20, color: [12, 8] },        // 白地に赤12・青8の丸
  { file: 'erasers.jpg', expect: 28, color: [14, 8, 6] },  // 木目＋影、くっついたペア2組
  { file: 'coins.jpg', expect: 9 },                         // 下が暗い照明ムラ、暗い銅貨、くっついた硬貨
  { file: 'mixed.jpg', expect: 13 },                        // 同じ白・同じ大きさの四角8＋丸5
];
// 実写真（あれば）
const REAL = path.join(DIR, 'real', 'cases.json');
if (fs.existsSync(REAL)) for (const c of JSON.parse(fs.readFileSync(REAL, 'utf8'))) CASES.push({ ...c, file: 'real/' + c.file });

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log('  ✓ ' + m); };
const ng = (m) => { fail++; console.log('  ✗ ' + m); };
const check = (cond, m) => (cond ? ok(m) : ng(m));

async function open(browser, file) {
  const page = await browser.newPage({ viewport: { width: 412, height: 900 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(PAGE);
  await page.setInputFiles('#fileInput', path.join(DIR, file));
  await page.waitForTimeout(1500);
  return { page, errs };
}
const total = (p) => p.evaluate(() => +document.getElementById('totalCount').textContent);
const colorCounts = (p) => p.evaluate(() => ['red', 'blue', 'yellow'].map((k) => +document.getElementById('cnt-' + k).textContent).filter((n) => n > 0));
// 写真上の位置（元画像の画素）をタップ
async function tapImage(page, imgW, imgH, X, Y) {
  await page.locator('#mainCanvas').scrollIntoViewIfNeeded();
  const b = await page.locator('#mainCanvas').boundingBox();
  await page.mouse.click(b.x + (b.width * X) / imgW, b.y + (b.height * Y) / imgH);
  await page.waitForTimeout(600);
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

  console.log('■ 自動カウント');
  for (const c of CASES) {
    const { page, errs } = await open(browser, c.file);
    const n = await total(page);
    check(n === c.expect, `${c.file}：${n}個（正解 ${c.expect}）`);
    if (c.color) {
      const cc = await colorCounts(page);
      check(JSON.stringify(cc) === JSON.stringify(c.color), `${c.file}：色グループ ${cc.join('・')}（正解 ${c.color.join('・')}）`);
    }
    check(errs.length === 0, `${c.file}：画面のエラーなし` + (errs[0] ? '（' + errs[0] + '）' : ''));
    await page.screenshot({ path: path.join(OUT, 'ai_count_' + path.basename(c.file, '.jpg') + '.png') });
    await page.close();
  }

  console.log('■ 貼り付け（スクリーンショットのコピペ）');
  {
    const page = await browser.newPage({ viewport: { width: 412, height: 900 } });
    await page.goto(PAGE);
    const b64 = fs.readFileSync(path.join(DIR, 'dots.jpg')).toString('base64');
    await page.evaluate((b64) => {
      const bin = atob(b64), u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([u], 'shot.png', { type: 'image/png' }));
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, b64);
    await page.waitForTimeout(1500);
    check((await total(page)) === 20, 'Ctrl+V で画像を貼り付け → 20個');
    await page.close();
  }

  console.log('■ AIで数える（Workerは模擬：4回数えて中央値）');
  {
    const page = await browser.newPage({ viewport: { width: 412, height: 900 } });
    page.on('dialog', (d) => d.accept('test-token'));
    const sent = []; let k = 0;
    const COUNTS = [3, 9, 5, 4]; // 返す個数（回ごとにずれる）。中央値（小さいほう）は4
    await page.route('https://ai-count-worker.nengajo-sim.workers.dev/**', async (r) => {
      const req = r.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      const body = JSON.parse(req.postData());
      sent.push({ token: req.headers()['x-access-token'], target: body.target, img: body.image.length });
      const n = COUNTS[k++ % COUNTS.length];
      r.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'mock', points: Array.from({ length: n }, (_, i) => ({ x: 0.1 + i * 0.08, y: 0.5 })) }) });
    });
    await page.goto(PAGE);
    await page.setInputFiles('#fileInput', path.join(DIR, 'dots.jpg'));
    await page.waitForTimeout(1500);
    await page.fill('#aiTarget', '丸');
    await page.click('#aiBtn');
    await page.waitForTimeout(2500);
    check(sent.length === 4, '大きさを変えた4回がWorkerに送られる');
    check(new Set(sent.map((x) => x.img)).size >= 3, '送る画像の大きさ・画質が回ごとに違う');
    check(sent[0].token === 'test-token' && sent[0].target === '丸', '合言葉・名前が送られる');
    check((await total(page)) === 4, '4回の中央値（3・4・5・9 → 4個）の結果を使う');
    const srcs = await page.evaluate(() => pins.map((p) => p.source));
    check(srcs.length === 4 && srcs.every((x) => x === 'ai'), '印の source は ai');
    const line = await page.evaluate(() => document.getElementById('resultLine').textContent);
    check(/4回数えて4個/.test(line) && /3〜9個/.test(line) && /差が大きい/.test(line), '結果の文に回数・幅・注意が出る');
    await page.close();
  }

  console.log('■ 数える物の指定（見本タップ）');
  {
    const { page } = await open(browser, 'erasers.jpg');
    await page.click('#targetBtn');
    await tapImage(page, 1200, 900, 120 + 4 * 160 + 45, 270 + 25); // 青
    check((await total(page)) === 8, '消しゴム：青を指定 → 8個');
    await tapImage(page, 1200, 900, 120 + 45, 570 + 25);           // 黄を追加
    check((await total(page)) === 14, '消しゴム：黄を追加 → 青8＋黄6＝14個');
    await page.click('text=指定を全部解除');
    await page.waitForTimeout(500);
    check((await total(page)) === 28, '指定を全部解除 → 自動の28個に戻る');
    await page.close();
  }
  {
    const { page } = await open(browser, 'mixed.jpg');
    await page.click('#targetBtn');
    await tapImage(page, 1000, 1200, 180, 180);
    check((await total(page)) === 8, '同じ白：四角を見本 → 四角だけ8個（くっついた1組も2個）');
    await page.click('text=指定を全部解除');
    await page.waitForTimeout(400);
    await tapImage(page, 1000, 1200, 170, 760);
    check((await total(page)) === 5, '同じ白：丸を見本 → 丸だけ5個');
    await page.close();
  }

  console.log('■ 範囲枠・奥行き・手で付けた印');
  {
    const { page } = await open(browser, 'dots.jpg');
    await page.evaluate(() => setDepth(3));
    check((await total(page)) === 60, '×3 → 60個');
    await page.click('#roiBtn');
    await page.locator('#mainCanvas').scrollIntoViewIfNeeded();
    const b = await page.locator('#mainCanvas').boundingBox();
    await page.mouse.move(b.x + 3, b.y + 3);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 3, b.y + b.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(600);
    check((await total(page)) === 36, '範囲枠を上半分 → 赤12×3＝36個');
    const before = await page.evaluate(() => pins.length);
    await tapImage(page, 800, 600, 700, 250);
    const manual = await page.evaluate(() => pins.filter((p) => p.source === 'manual').length);
    check(manual === 1 && (await page.evaluate(() => pins.length)) === before + 1, '何もない所をタップ → 手の印が1つ増える');
    await page.click('button[onclick="runLocalDetect()"]');
    await page.waitForTimeout(600);
    check((await page.evaluate(() => pins.filter((p) => p.source === 'manual').length)) === 1, '数え直しても手の印は残る');
    const pin = await page.evaluate(() => pins[0]);
    check(pin && typeof pin.id === 'string' && pin.x >= 0 && pin.x <= 1 && pin.y >= 0 && pin.y <= 1 && pin.label && pin.source,
      'pins の形 { id, x, y, label, source }・0〜1');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportCsv())]);
    const csv = fs.readFileSync(await dl.path(), 'utf8').replace(/^\uFEFF/, '').split(/\r\n/);
    check(csv[0].startsWith('日時,メモ,合計(奥行き込)') && csv[1].split(',')[2] === String(await total(page)), 'CSV：合計が画面と一致');
    check(csv[3] === 'pin_id,x_norm,y_norm,label,source,in_roi', 'CSV：ピン一覧の見出し');
    await page.close();
  }

  console.log('■ 拡大・ピンチ');
  {
    const page = await (await browser.newContext({ viewport: { width: 412, height: 900 }, hasTouch: true, isMobile: true })).newPage();
    await page.goto(PAGE);
    await page.setInputFiles('#fileInput', path.join(DIR, 'erasers.jpg'));
    await page.waitForTimeout(1200);
    await page.locator('#mainCanvas').scrollIntoViewIfNeeded();
    let b = await page.locator('#mainCanvas').boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(40); }
    check((await page.evaluate(() => view.s)) > 2, 'ホイールで拡大');
    b = await page.locator('#mainCanvas').boundingBox();
    const n0 = await page.evaluate(() => pins.length);
    await page.mouse.click(b.x + b.width * 0.5, b.y + b.height * 0.42); // 拡大して見えている範囲の、消しゴムの列の間（何もない所）
    const last = await page.evaluate(() => pins[pins.length - 1]);
    check((await page.evaluate(() => pins.length)) === n0 + 1 && Math.abs(last.x - 0.5) < 0.01 && Math.abs(last.y - 0.42) < 0.01,
      '拡大したままタップ → 狙った位置に印');
    await page.click('button[onclick="resetView()"]');
    check((await page.evaluate(() => view.s)) === 1, '全体表示で元に戻る');
    const cdp = await page.context().newCDPSession(page);
    b = await page.locator('#mainCanvas').boundingBox();
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const n1 = await page.evaluate(() => pins.length);
    await touch('touchStart', [[cx - 30, cy], [cx + 30, cy]]);
    for (let k = 1; k <= 10; k++) { await touch('touchMove', [[cx - 30 - k * 8, cy], [cx + 30 + k * 8, cy]]); await page.waitForTimeout(16); }
    await touch('touchEnd', []);
    await page.waitForTimeout(200);
    check((await page.evaluate(() => view.s)) > 2.5 && (await page.evaluate(() => pins.length)) === n1, '2本指ピンチで拡大（印は増えない）');
    await page.close();
  }

  await browser.close();
  console.log(`\n結果：成功 ${pass}・失敗 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
