// master-sync.js — 期限切れリストの暗号化配信（母艦 → Firestore masters → 端末）
//
// ・母艦が Excel/CSV を読み、JANの一覧を暗号化して masters コレクションに置く
// ・端末は起動時・電波が戻った時に取りに行き、復号して master.js に取り込む
// ・暗号は在庫データと同じ鍵・方式（crypto.js：AES-256-GCM、合言葉から作った鍵）
// ・クラウドに平文で置くのは、版（rev）・分割数・更新日時だけ。ファイル名・件数・JANはすべて暗号の中
//
// 文書の形（Firestore）
//   masters/expired    : { schemaVersion:1, rev, parts, enc, updatedAt }  enc の中身 = { fileName, count, publishedAt }
//   masters/expired-1… : { schemaVersion:1, rev, part, enc }             enc の中身 = { jans: '13桁を区切りなしで連結' }
// AAD（暗号と結び付ける識別子）は 'masters/expired#<rev>#meta' / '…#<part番号>'
//   → 別の版・別の分割の暗号文と入れ替えられても、復号の時点で検知できる

import { encryptJSON, decryptJSON } from './crypto.js';

export const MASTER_COLLECTION = 'masters';
export const MASTER_DOC = 'expired';
export const PART_SIZE = 40000;   // 1文書あたりのJAN件数（40000件×13桁 → 暗号文 約70万文字。Firestore の1文書上限 1MiB 未満）
export const MAX_PARTS = 20;      // 最大 80万件
export const partId = (i) => `${MASTER_DOC}-${i}`;
const aad = (rev, what) => `${MASTER_COLLECTION}/${MASTER_DOC}#${rev}#${what}`;

function newRev() {
  const r = crypto.getRandomValues(new Uint8Array(4));
  return Date.now().toString(36) + '-' + [...r].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 母艦：JAN（クレンジング済み13桁）の配列 → 書き込む文書
export async function packMaster(k, jans, fileName) {
  const sorted = [...new Set(jans)].filter((j) => /^\d{13}$/.test(j)).sort();
  if (!sorted.length) throw new Error('有効なJANがありません');
  const chunks = [];
  for (let i = 0; i < sorted.length; i += PART_SIZE) chunks.push(sorted.slice(i, i + PART_SIZE).join(''));
  if (chunks.length > MAX_PARTS) throw new Error(`件数が多すぎます（${(PART_SIZE * MAX_PARTS).toLocaleString()}件まで）`);
  const rev = newRev();
  const publishedAt = Date.now();
  const meta = {
    schemaVersion: 1, rev, parts: chunks.length,
    enc: await encryptJSON(k, { fileName: String(fileName || ''), count: sorted.length, publishedAt }, aad(rev, 'meta')),
  };
  const parts = [];
  for (let i = 0; i < chunks.length; i++) {
    parts.push({ id: partId(i + 1), data: { schemaVersion: 1, rev, part: i + 1, enc: await encryptJSON(k, { jans: chunks[i] }, aad(rev, i + 1)) } });
  }
  return { rev, count: sorted.length, publishedAt, meta, parts };
}

// 母艦・端末：見出し文書を復号 → { rev, parts, fileName, count, publishedAt }
export async function readMasterMeta(k, meta) {
  if (!meta || meta.schemaVersion !== 1 || !meta.rev) throw Object.assign(new Error('配信データの形式が不明です'), { code: 'bad-format' });
  const info = await decryptJSON(k, meta.enc, aad(meta.rev, 'meta'));
  return { rev: meta.rev, parts: meta.parts, ...info };
}

// 端末：見出し＋分割文書を復号 → JANの配列（件数・版の食い違いがあれば失敗＝旧マスタのまま）
// getPart(i) は partId(i) の文書（無ければ null）を返す関数
export async function unpackMaster(k, meta, getPart) {
  const info = await readMasterMeta(k, meta);
  const jans = [];
  for (let i = 1; i <= info.parts; i++) {
    const p = await getPart(i);
    if (!p || p.rev !== info.rev || p.part !== i) throw Object.assign(new Error('配信データが更新中です。しばらくして再度お試しください'), { code: 'incomplete' });
    const { jans: s } = await decryptJSON(k, p.enc, aad(info.rev, i));
    if (typeof s !== 'string' || s.length % 13 !== 0 || !/^\d*$/.test(s)) throw Object.assign(new Error('配信データが壊れています'), { code: 'bad-format' });
    for (let j = 0; j < s.length; j += 13) jans.push(s.slice(j, j + 13));
  }
  if (jans.length !== info.count) throw Object.assign(new Error('配信データの件数が合いません'), { code: 'bad-format' });
  return { ...info, jans };
}
