// master.js — 期限切れJANマスタ（IndexedDBに保存、起動時にメモリへ展開）

import { run, getAll, getMeta, setMeta } from './db.js';

let expiredSet = new Set();
let loaded = false;
const STALE_DAYS = 7; // これより古いマスタは警告

// 起動時に1回呼ぶ
export async function loadMaster() {
  const rows = await getAll('master');
  expiredSet = new Set(rows.map((r) => r.jan));
  loaded = true;
  return getMasterInfo();
}

export const isMasterLoaded = () => loaded;
export const isExpired = (jan) => expiredSet.has(jan);

// 取込（全件入れ替え。途中で失敗したら旧マスタのまま残る）
// jans: クレンジング済み13桁の配列（取込処理はステップ4で作成）
export async function replaceMaster(jans, fileName) {
  const unique = [...new Set(jans)];
  await run(['master', 'meta'], 'readwrite', (s) => {
    s.master.clear();
    for (const jan of unique) s.master.put({ jan });
    s.meta.put({ key: 'masterInfo', value: { fileName, count: unique.length, loadedAt: Date.now() } });
  });
  expiredSet = new Set(unique);
  loaded = true;
  return getMasterInfo();
}

// 画面表示用：{ fileName, count, loadedAt, ageDays, stale, empty }
export async function getMasterInfo() {
  const info = await getMeta('masterInfo', null);
  if (!info) return { empty: true, count: 0, stale: true };
  const ageDays = Math.floor((Date.now() - info.loadedAt) / 86400000);
  return { ...info, ageDays, stale: ageDays >= STALE_DAYS, empty: info.count === 0 };
}
