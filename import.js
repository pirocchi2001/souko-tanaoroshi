// import.js — 期限切れ商品リスト（Excel / CSV）の取込
// ブラウザ内で SheetJS が解析するだけで、ファイルは外部に送信しない。
//
// 使い方（画面側）
//   const book = await readBook(file);              // ファイル選択時
//   const cols = scanColumns(book);                 // 列ごとの有効件数 → ドロップダウンに表示
//   const res  = extractJans(book, colIndex);       // 選んだ列から抽出
//   await replaceMaster(res.jans, file.name);       // master.js で保存

import { normalizeJan } from './jan.js';

const MAX_COLS = 10; // A〜J列まで候補にする

// Excel(.xlsx/.xls) と CSV（UTF-8 / Shift_JIS 自動判別）を読む
export async function readBook(file) {
  const XLSX = window.XLSX;
  if (!XLSX) throw new Error('Excel解析部品が読み込まれていません');
  const buf = await file.arrayBuffer();
  if (/\.csv$/i.test(file.name)) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch (e) { text = new TextDecoder('shift_jis').decode(buf); }
    // raw:true → 「0123…」や長い数字を勝手に数値化させない
    return XLSX.read(text.replace(/^﻿/, ''), { type: 'string', raw: true });
  }
  return XLSX.read(buf, { type: 'array' });
}

export function sheetNames(book) { return book.SheetNames; }

function rowsOf(book, sheetName) {
  const ws = book.Sheets[sheetName || book.SheetNames[0]];
  // raw:true → 数値セルは数値のまま（13桁は誤差なく扱える）。文字列セルは文字列のまま
  return window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
}

// 列ごとの有効JAN件数（どの列にJANがあるか画面で選びやすくする）
export function scanColumns(book, sheetName) {
  const rows = rowsOf(book, sheetName);
  const counts = Array(MAX_COLS).fill(0);
  for (const r of rows) for (let c = 0; c < MAX_COLS; c++) if (normalizeJan(r[c]).ok) counts[c]++;
  const best = counts.indexOf(Math.max(...counts));
  return {
    columns: counts.map((n, i) => ({ index: i, label: String.fromCharCode(65 + i) + '列', count: n })),
    suggested: counts[best] > 0 ? best : 0,
  };
}

// 指定列からJANを抽出。1行目の見出しや不正行はスキップして理由を集計
export function extractJans(book, colIndex = 0, sheetName) {
  const rows = rowsOf(book, sheetName);
  const seen = new Set();
  const skipped = [];
  let dup = 0, blank = 0;
  rows.forEach((r, i) => {
    const v = r[colIndex];
    if (v === '' || v == null) { blank++; return; }
    const n = normalizeJan(v);
    if (!n.ok) { skipped.push({ row: i + 1, value: String(v), reason: n.reason }); return; }
    if (seen.has(n.jan)) { dup++; return; }
    seen.add(n.jan);
  });
  return {
    jans: [...seen],
    stats: { total: rows.length, ok: seen.size, duplicate: dup, blank, skipped: skipped.length },
    skipped: skipped.slice(0, 50), // 画面に「◯行目：チェックデジット不一致」などを表示
  };
}
