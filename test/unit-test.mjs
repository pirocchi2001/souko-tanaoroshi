// 単体テスト（ブラウザ不要）：node test/unit-test.mjs
// ・期限切れリスト配信の暗号化 → 復号の往復（分割・版の入れ替え・鍵違い・改ざんの検知）
// ・初期設定QRの文字列の往復（期限切れ・形式違いの検知）
// ・時計ずれの表示文
import assert from 'node:assert/strict';
import { deriveKey, encryptJSON, decryptJSON } from '../crypto.js';
import { packMaster, unpackMaster, readMasterMeta, partId, PART_SIZE } from '../master-sync.js';
import { encodeSetup, decodeSetup, isSetupText, SETUP_MAX_AGE_MS } from '../setup-qr.js';
import { describeSkew, DAY_MS } from '../clock.js';

let n = 0;
const ok = (name) => { n++; console.log('  ✓ ' + name); };

const jan = (b) => { let s = 0; for (let i = 0; i < 12; i++) s += +b[i] * (i % 2 ? 3 : 1); return b + ((10 - (s % 10)) % 10); };
const makeJans = (count) => Array.from({ length: count }, (_, i) => jan(String(490000000000 + i * 7)));

const k = await deriveKey('demo1234');
const k2 = await deriveKey('other-pass-9');

// --- 在庫データの暗号化（既存）も念のため往復 ---
{
  const enc = await encryptJSON(k, { a: 1 }, 'sheet-1');
  assert.deepEqual(await decryptJSON(k, enc, 'sheet-1'), { a: 1 });
  await assert.rejects(decryptJSON(k, enc, 'sheet-2'));
  ok('既存の棚データ暗号：往復と棚IDの入れ替え検知');
}

// --- 期限切れリスト：小さいリスト ---
const store = (pkg) => { const m = new Map(pkg.parts.map((p) => [p.id, p.data])); return (i) => m.get(partId(i)) || null; };
{
  const jans = makeJans(1234);
  const pkg = await packMaster(k, [...jans, jans[0], 'abc'], '期限切れ_12月.xlsx');
  assert.equal(pkg.count, 1234);
  assert.equal(pkg.parts.length, 1);
  // クラウドに平文で出るのは rev・parts・schemaVersion と暗号だけ
  assert.deepEqual(Object.keys(pkg.meta).sort(), ['enc', 'parts', 'rev', 'schemaVersion']);
  assert.ok(!JSON.stringify(pkg).includes('期限切れ_12月') && !JSON.stringify(pkg).includes(jans[5]));
  const m = await unpackMaster(k, pkg.meta, store(pkg));
  assert.deepEqual(m.jans.slice().sort(), jans.slice().sort());
  assert.equal(m.fileName, '期限切れ_12月.xlsx');
  const info = await readMasterMeta(k, pkg.meta);
  assert.equal(info.count, 1234);
  ok('配信：1,234件の往復（重複・不正値を除外、ファイル名とJANは暗号の中）');
}

// --- 期限切れリスト：分割（PART_SIZE を超える件数） ---
{
  const jans = makeJans(PART_SIZE * 2 + 17);
  const pkg = await packMaster(k, jans, 'big.csv');
  assert.equal(pkg.parts.length, 3);
  for (const p of pkg.parts) assert.ok(p.data.enc.ct.length <= 900000, '1文書の暗号文がルールの上限以内');
  const m = await unpackMaster(k, pkg.meta, store(pkg));
  assert.equal(m.jans.length, jans.length);
  ok(`配信：${jans.length.toLocaleString()}件を3分割して往復（各分割の暗号文 ${Math.max(...pkg.parts.map((p) => p.data.enc.ct.length)).toLocaleString()}文字 ≦ 90万）`);

  // 別の版の分割が混ざる（書き込み途中に読んだ） → incomplete
  const pkgB = await packMaster(k, jans.slice(0, PART_SIZE * 2 + 5), 'big2.csv');
  const mixed = (i) => (i === 2 ? pkgB.parts[1].data : store(pkg)(i));
  await assert.rejects(unpackMaster(k, pkg.meta, mixed), (e) => e.code === 'incomplete');
  // rev を書き換えて混ぜても、AAD に版が入っているので復号で失敗する
  const forged = (i) => (i === 2 ? { ...pkgB.parts[1].data, rev: pkg.rev } : store(pkg)(i));
  await assert.rejects(unpackMaster(k, pkg.meta, forged));
  // 分割の番号を入れ替えても失敗
  const swapped = (i) => (i === 1 ? { ...store(pkg)(2), part: 1 } : store(pkg)(i));
  await assert.rejects(unpackMaster(k, pkg.meta, swapped));
  // 分割が欠けている
  await assert.rejects(unpackMaster(k, pkg.meta, (i) => (i === 3 ? null : store(pkg)(i))), (e) => e.code === 'incomplete');
  ok('配信：版の混在・分割の入れ替え・欠けを検知');
}

// --- 鍵違い・改ざん ---
{
  const pkg = await packMaster(k, makeJans(10), 'a.xlsx');
  await assert.rejects(unpackMaster(k2, pkg.meta, store(pkg)), (e) => e.code === 'wrong-key');
  const bad = structuredClone(pkg);
  const ct = bad.parts[0].data.enc.ct;
  bad.parts[0].data.enc.ct = (ct[0] === 'A' ? 'B' : 'A') + ct.slice(1);
  await assert.rejects(unpackMaster(k, bad.meta, store(bad)));
  await assert.rejects(packMaster(k, ['123'], 'x'), /有効なJAN/);
  ok('配信：合言葉違い（wrong-key）・暗号文の改ざん・空リストを検知');
}

// --- 初期設定QR ---
{
  const now = Date.now();
  const text = encodeSetup({ email: 'terminal@example.com', password: 'p@ss:word/日本', passphrase: '合言葉テスト1234', name: '3' }, now);
  assert.ok(isSetupText(text));
  assert.ok(!/^https?:/.test(text), 'URLの形にしない');
  const c = decodeSetup(text, now + 30000);
  assert.deepEqual(c, { email: 'terminal@example.com', password: 'p@ss:word/日本', passphrase: '合言葉テスト1234', name: '3' });
  await assert.equal((await deriveKey(c.passphrase)).kid, (await deriveKey('合言葉テスト1234')).kid);
  assert.throws(() => decodeSetup(text, now + SETUP_MAX_AGE_MS + 1000), (e) => e.code === 'expired');
  assert.throws(() => decodeSetup(text, now - SETUP_MAX_AGE_MS - 1000), (e) => e.code === 'expired');
  assert.throws(() => decodeSetup('https://example.com'), (e) => e.code === 'bad-format');
  assert.throws(() => decodeSetup('TANAOROSHI-SETUP1:@@@'), (e) => e.code === 'bad-format');
  ok(`初期設定QR：往復（${text.length}文字）・10分の期限・形式違いを検知`);
}

// --- 時計ずれの表示 ---
assert.equal(describeSkew(7 * DAY_MS), '約7日進んでいます');
assert.equal(describeSkew(-6 * DAY_MS), '約6日遅れています');
assert.equal(describeSkew(-3 * 3600000), '約3時間遅れています');
ok('時計ずれの表示文');

console.log(`\nすべて成功（${n}項目）`);
