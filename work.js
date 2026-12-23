// work.js — 作業中の棚データ（1操作ごとに自動保存）
//
// iPhone/Android はアプリを裏に回すと予告なく終了させることがある。
// スキャン・数量確定・訂正・削除のたびに IndexedDB へ書き込み、
// 再起動しても「作業中の棚」をそのまま再開できるようにする。

import { get, run, getMeta, setMeta } from './db.js';
import { makeSheet, flush, loadDeviceId, isFlushing } from './outbox.js';
import { isExpired, isMasterLoaded, loadMaster } from './master.js';

export const QTY_MAX = 9999;
export const QTY_CONFIRM = 999; // これ以上は画面で確認ダイアログを出す

function checkQty(qty) {
  if (!Number.isInteger(qty) || qty < 1 || qty > QTY_MAX) throw new Error(`数量は1〜${QTY_MAX}の整数で入力してください`);
}

let current = null; // メモリ上の作業中データ（保存済みの内容と常に一致させる）

async function save() {
  current.updatedAt = Date.now();
  await run('work', 'readwrite', (s) => { s.work.put({ id: 'current', ...current }); });
  window.dispatchEvent(new CustomEvent('work-saved', { detail: current }));
}

// 起動時：作業中の棚があれば復元（なければ null）
export async function resumeWork() {
  if (!isMasterLoaded()) await loadMaster();
  const rec = await get('work', 'current');
  if (!rec) return null;
  const { id, ...rest } = rec;
  current = rest;
  return current;
}

export const getWork = () => current;

// 前回値（担当者番号・DPT・ゴンドラNo）
export async function getLastHeader() {
  return getMeta('lastHeader', { staffNo: '', dpt: '', gondola: '', shelf: '' });
}

// 作業開始（sheetId はこの時点で確定 → 以後の再送はすべて同じIDで上書き）
export async function startShelf(header) {
  if (!String(header.staffNo || '').trim()) throw new Error('担当者番号は必須です');
  for (const k of ['staffNo', 'dpt', 'gondola', 'shelf']) {
    if (String(header[k] ?? '').trim().length > 20) throw new Error('入力は20文字以内にしてください');
  }
  if (current && current.items.length) throw new Error('作業中の棚があります。完了するか破棄してから開始してください');
  if (!isMasterLoaded()) await loadMaster();
  const info = await getMeta('masterInfo', null);
  if (!info || !info.count) throw new Error('期限切れリストが未読込です。Wi-Fi圏内で読み込んでください');
  current = { sheetId: crypto.randomUUID(), header: { ...header }, items: [], startedAt: Date.now() };
  await save();
  await setMeta('lastHeader', { ...header, shelf: '' });
  return current;
}

export async function updateHeader(patch) {
  Object.assign(current.header, patch);
  await save();
}

// スキャン＋数量確定。同一JANは合算。戻り値で合算前後の数量を返す（画面表示用）
export async function addScan(jan, qty) {
  checkQty(qty);
  const expired = isExpired(jan);
  const row = current.items.find((it) => it.jan === jan);
  let before = 0;
  if (row) {
    before = row.qty;
    if (before + qty > QTY_MAX) throw new Error(`合計が${QTY_MAX}を超えます`);
    row.qty += qty; row.expired = expired; row.updatedAt = Date.now();
  }
  else current.items.push({ jan, qty, expired, scannedAt: Date.now() });
  await save();
  return { jan, before, after: before + qty, expired, merged: !!row };
}

// 訂正（JAN変更時は期限切れを再照合。変更先JANが既存行と重なれば合算）
export async function editItem(index, { jan, qty }) {
  const row = current.items[index];
  if (!row) return;
  if (jan && jan !== row.jan) {
    const dup = current.items.findIndex((it, i) => i !== index && it.jan === jan);
    if (dup >= 0) {
      if (qty != null) checkQty(qty);
      current.items[dup].qty = Math.min(QTY_MAX, current.items[dup].qty + (qty ?? row.qty));
      current.items.splice(index, 1);
      await save();
      return;
    }
    row.jan = jan;
    row.expired = isExpired(jan);
  }
  if (qty != null) { checkQty(qty); row.qty = qty; }
  row.updatedAt = Date.now();
  await save();
}

export async function deleteItem(index) {
  current.items.splice(index, 1);
  await save();
}

// 棚完了：「キューに積む」と「作業中を消す」を1回の書き込みで行う
// （途中で落ちても、データが消える／二重になることがない）
export async function completeShelf() {
  if (!current || current.items.length === 0) throw new Error('スキャン済みの商品がありません');
  await loadDeviceId();
  // 途中でマスタを入れ替えた場合に備え、完了時点のマスタで期限切れを判定し直す
  const items = current.items.map((it) => ({ ...it, expired: isExpired(it.jan) }));
  const sheet = makeSheet(current.header, items, current.sheetId);
  await run(['outbox', 'work'], 'readwrite', (s) => {
    s.outbox.put({ sheetId: sheet.sheetId, sheet, state: 'pending', attempts: 0, lastError: '', queuedAt: Date.now() });
    s.work.delete('current');
  });
  const nextHeader = { ...current.header, shelf: '' };
  current = null;
  window.dispatchEvent(new CustomEvent('outbox-changed'));
  flush();
  return { sheet, nextHeader };
}

// 送信した（または送信待ち・要確認の）棚を作業中に戻して直す。sheetId は変えないので、送り直すと母艦の同じ棚が上書きされる
// 元の記録は original に持っておき、破棄した時は送信状況の一覧へ戻す
export async function reopenShelf(sheetId) {
  if (current && current.items.length) throw new Error('作業中の棚があります。完了するか破棄してから修正してください');
  if (isFlushing()) throw new Error('送信中です。少し待ってからもう一度押してください');
  if (!isMasterLoaded()) await loadMaster();
  const rec = await get('outbox', sheetId);
  if (!rec) throw new Error('この棚は端末に残っていません。母艦で修正してください');
  const { staffNo, dpt, gondola, shelf, items } = rec.sheet;
  const next = { sheetId, header: { staffNo, dpt, gondola, shelf }, items: items.map((it) => ({ ...it })), startedAt: Date.now(), original: rec };
  await run(['outbox', 'work'], 'readwrite', (s) => {
    s.work.put({ id: 'current', ...next });
    s.outbox.delete(sheetId);
  });
  current = next;
  window.dispatchEvent(new CustomEvent('outbox-changed'));
  return current;
}

// 作業の破棄（確認ダイアログを経てから呼ぶ）。修正中の棚は、直す前の状態で送信状況に戻す
export async function discardShelf() {
  const original = current && current.original;
  await run(['outbox', 'work'], 'readwrite', (s) => {
    if (original) s.outbox.put(original);
    s.work.delete('current');
  });
  current = null;
  if (original) { window.dispatchEvent(new CustomEvent('outbox-changed')); flush(); }
}
