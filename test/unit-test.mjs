// 単体テスト（ブラウザ不要）：node test/unit-test.mjs
// ・期限切れリスト配信（v1.8.0 から暗号化なし）の往復：分割・版の混在・入れ替え・欠け・件数違いの検知
// ・v1.7 までの暗号化した配信（旧形式）の検知
// ・firestore.rules の上限（分割1件 52万文字）と合っているか
// ・時計ずれの表示文
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { packMaster, unpackMaster, readMasterMeta, isOldMaster, partId, PART_SIZE, SCHEMA } from '../master-sync.js';
import { describeSkew, DAY_MS } from '../clock.js';

let n = 0;
const ok = (name) => { n++; console.log('  ✓ ' + name); };

const jan = (b) => { let s = 0; for (let i = 0; i < 12; i++) s += +b[i] * (i % 2 ? 3 : 1); return b + ((10 - (s % 10)) % 10); };
const makeJans = (count) => Array.from({ length: count }, (_, i) => jan(String(490000000000 + i * 7)));
const store = (pkg) => { const m = new Map(pkg.parts.map((p) => [p.id, p.data])); return (i) => m.get(partId(i)) || null; };
const rules = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');

// --- 小さいリスト ---
{
  const jans = makeJans(1234);
  const pkg = packMaster([...jans, jans[0], 'abc'], '期限切れ_12月.xlsx');
  assert.equal(pkg.count, 1234);
  assert.equal(pkg.parts.length, 1);
  assert.equal(pkg.meta.schemaVersion, SCHEMA);
  // ルールの見出しの項目（updatedAt はサーバー時刻で母艦が足す）と一致
  assert.deepEqual(Object.keys(pkg.meta).sort(), ['count', 'fileName', 'parts', 'publishedAt', 'rev', 'schemaVersion']);
  assert.ok(/hasOnly\(\['schemaVersion', 'rev', 'parts', 'fileName', 'count', 'publishedAt', 'updatedAt'\]\)/.test(rules), 'ルールの見出しの項目');
  assert.deepEqual(Object.keys(pkg.parts[0].data).sort(), ['jans', 'part', 'rev', 'schemaVersion']);
  assert.ok(!('enc' in pkg.meta) && !('enc' in pkg.parts[0].data), '暗号の項目が無い');
  const m = await unpackMaster(pkg.meta, store(pkg));
  assert.deepEqual(m.jans.slice().sort(), jans.slice().sort());
  assert.equal(m.fileName, '期限切れ_12月.xlsx');
  assert.equal(readMasterMeta(pkg.meta).count, 1234);
  ok('配信：1,234件の往復（重複・不正値を除外。暗号化なし、項目はルールと一致）');
}

// --- 分割（PART_SIZE を超える件数） ---
{
  const jans = makeJans(PART_SIZE * 2 + 17);
  const pkg = packMaster(jans, 'big.csv');
  assert.equal(pkg.parts.length, 3);
  const maxLen = Math.max(...pkg.parts.map((p) => p.data.jans.length));
  assert.ok(maxLen <= 520000 && /d\.jans\.size\(\) <= 520000/.test(rules), '1文書の長さがルールの上限以内');
  const m = await unpackMaster(pkg.meta, store(pkg));
  assert.equal(m.jans.length, jans.length);
  ok(`配信：${jans.length.toLocaleString()}件を3分割して往復（各分割 ${maxLen.toLocaleString()}文字 ≦ 52万）`);

  // 別の版の分割が混ざる（書き込み途中に読んだ） → incomplete
  const pkgB = packMaster(jans.slice(0, PART_SIZE * 2 + 5), 'big2.csv');
  await assert.rejects(unpackMaster(pkg.meta, (i) => (i === 2 ? pkgB.parts[1].data : store(pkg)(i))), (e) => e.code === 'incomplete');
  // 分割の番号を入れ替え
  await assert.rejects(unpackMaster(pkg.meta, (i) => (i === 1 ? store(pkg)(2) : store(pkg)(i))), (e) => e.code === 'incomplete');
  // 分割が欠けている
  await assert.rejects(unpackMaster(pkg.meta, (i) => (i === 3 ? null : store(pkg)(i))), (e) => e.code === 'incomplete');
  // 件数が合わない（分割の中身が途中で切れている）
  await assert.rejects(unpackMaster(pkg.meta, (i) => (i === 3 ? { ...store(pkg)(3), jans: store(pkg)(3).jans.slice(13) } : store(pkg)(i))), (e) => e.code === 'bad-format');
  // 13桁の倍数でない・数字以外
  await assert.rejects(unpackMaster(pkg.meta, (i) => (i === 1 ? { ...store(pkg)(1), jans: '123' } : store(pkg)(i))), (e) => e.code === 'bad-format');
  ok('配信：版の混在・分割の入れ替え・欠け・件数違い・壊れたデータを検知');
}

// --- v1.7 までの暗号化した配信（旧形式） ---
{
  const old = { schemaVersion: 1, rev: 'x', parts: 1, enc: { v: 1, alg: 'A256GCM', kid: 'k', iv: 'AAAAAAAAAAAAAAAA', ct: 'zz' } };
  assert.ok(isOldMaster(old));
  assert.throws(() => readMasterMeta(old), (e) => e.code === 'old-format' && /配信し直して/.test(e.message));
  await assert.rejects(unpackMaster(old, () => null), (e) => e.code === 'old-format');
  assert.throws(() => packMaster(['123'], 'x'), /有効なJAN/);
  ok('配信：旧形式（暗号化）を検知して「母艦で配信し直して」と案内／空リストを拒否');
}

// --- ルール：暗号の名残が無く、棚データの項目がそろっている ---
{
  assert.ok(!/validEnc|A256GCM|'enc'/.test(rules), 'ルールに暗号の項目が残っていない');
  assert.ok(/d\.schemaVersion == 3/.test(rules) && /allow read, delete: if isSignedIn\(\);\s*\}\s*\n\s*\/\/ それ以外/.test(rules));
  ok('ルール：暗号の項目なし・棚データは schemaVersion 3・読取と削除はログイン者のみ');
  // ログイン必須：メール指定・未ログイン許可（if true 等）が無いこと
  assert.ok(!/isMother|isTerminal|@example\.com|token\.email/.test(rules), 'ルールにメール指定が残っていない');
  assert.ok(/function isSignedIn\(\) \{\s*return request\.auth != null;\s*\}/.test(rules), 'ログイン済みの判定');
  const allows = [...rules.matchAll(/allow [^:]+:\s*if ([^;]+);/g)].map((m) => m[1]);
  assert.ok(allows.length >= 8 && allows.every((c) => c === 'false' || /^isSignedIn\(\)|^\(isSignedIn\(\)/.test(c.trim())), '全ての許可がログイン必須（または全拒否）');
  ok('ルール：メール指定なし・全ての許可がログイン必須（未ログインは何もできない）');
}

// --- 時計ずれの表示 ---
assert.equal(describeSkew(7 * DAY_MS), '約7日進んでいます');
assert.equal(describeSkew(-6 * DAY_MS), '約6日遅れています');
assert.equal(describeSkew(-3 * 3600000), '約3時間遅れています');
ok('時計ずれの表示文');

console.log(`\nすべて成功（${n}項目）`);
