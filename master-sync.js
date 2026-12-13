// master-sync.js — 期限切れリストの配信（母艦 → Firestore masters → 端末）
//
// ・母艦が Excel/CSV を読み、JANの一覧を masters コレクションに置く（v1.8.0 から暗号化なし。案A）
// ・端末は起動時・電波が戻った時に取りに行き、master.js に取り込む
// ・読み書きできるのはログインした端末用・母艦用アカウントだけ（firestore.rules：端末は読取のみ、書込は母艦のみ）
//
// 文書の形（Firestore）
//   masters/expired    : { schemaVersion:2, rev, parts, fileName, count, publishedAt, updatedAt }
//   masters/expired-1… : { schemaVersion:2, rev, part, jans: '13桁を区切りなしで連結' }
// 見出し（expired）は分割をすべて書いた後に書く。端末は版（rev）と分割番号・件数を照合し、
// 書き込み途中に読んでも食い違いを検知して古いリストのまま使い続ける
// v1.7 までの暗号化した配信（schemaVersion 1・enc）は「旧形式」として扱い、母艦で配信し直してもらう

export const MASTER_COLLECTION = 'masters';
export const MASTER_DOC = 'expired';
export const SCHEMA = 2;
export const PART_SIZE = 40000;   // 1文書あたりのJAN件数（40000件×13桁 → 約52万文字。Firestore の1文書上限 1MiB 未満）
export const MAX_PARTS = 20;      // 最大 80万件
export const partId = (i) => `${MASTER_DOC}-${i}`;

const err = (msg, code) => Object.assign(new Error(msg), { code });
export const OLD_FORMAT_MSG = '母艦のリストが旧形式（暗号化）です。母艦で配信し直してください';

function newRev() {
  const r = crypto.getRandomValues(new Uint8Array(4));
  return Date.now().toString(36) + '-' + [...r].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 母艦：JAN（クレンジング済み13桁）の配列 → 書き込む文書
export function packMaster(jans, fileName) {
  const sorted = [...new Set(jans)].filter((j) => /^\d{13}$/.test(j)).sort();
  if (!sorted.length) throw new Error('有効なJANがありません');
  const chunks = [];
  for (let i = 0; i < sorted.length; i += PART_SIZE) chunks.push(sorted.slice(i, i + PART_SIZE).join(''));
  if (chunks.length > MAX_PARTS) throw new Error(`件数が多すぎます（${(PART_SIZE * MAX_PARTS).toLocaleString()}件まで）`);
  const rev = newRev();
  const publishedAt = Date.now();
  const meta = { schemaVersion: SCHEMA, rev, parts: chunks.length, fileName: String(fileName || '').slice(0, 200), count: sorted.length, publishedAt };
  const parts = chunks.map((s, i) => ({ id: partId(i + 1), data: { schemaVersion: SCHEMA, rev, part: i + 1, jans: s } }));
  return { rev, count: sorted.length, publishedAt, meta, parts };
}

export const isOldMaster = (meta) => !!meta && (meta.schemaVersion === 1 || !!meta.enc);

// 母艦・端末：見出し文書 → { rev, parts, fileName, count, publishedAt }
export function readMasterMeta(meta) {
  if (isOldMaster(meta)) throw err(OLD_FORMAT_MSG, 'old-format');
  if (!meta || meta.schemaVersion !== SCHEMA || !meta.rev || !Number.isInteger(meta.parts)) throw err('配信データの形式が不明です', 'bad-format');
  return { rev: meta.rev, parts: meta.parts, fileName: meta.fileName || '', count: meta.count, publishedAt: meta.publishedAt };
}

// 端末：見出し＋分割文書 → JANの配列（件数・版の食い違いがあれば失敗＝旧マスタのまま）
// getPart(i) は partId(i) の文書（無ければ null）を返す関数
export async function unpackMaster(meta, getPart) {
  const info = readMasterMeta(meta);
  const jans = [];
  for (let i = 1; i <= info.parts; i++) {
    const p = await getPart(i);
    if (!p || p.rev !== info.rev || p.part !== i) throw err('配信データが更新中です。しばらくして再度お試しください', 'incomplete');
    const s = p.jans;
    if (typeof s !== 'string' || s.length % 13 !== 0 || !/^\d*$/.test(s)) throw err('配信データが壊れています', 'bad-format');
    for (let j = 0; j < s.length; j += 13) jans.push(s.slice(j, j + 13));
  }
  if (jans.length !== info.count) throw err('配信データの件数が合いません', 'bad-format');
  return { ...info, jans };
}
