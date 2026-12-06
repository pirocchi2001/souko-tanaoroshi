// pdf-layout.js — A4バーコードシートの生成（端末・母艦の共通部品）
//
// 方針
// ・バーコードは画像ではなく「線の図形（ベクター）」で描く → 印刷でにじまない
// ・日本語の文字は canvas で画像にして貼る → 日本語フォント（数MB）を持たなくてよい
// ・白黒レーザー・上質紙前提。色（赤・ピンク）は網点になり読取を妨げるので使わない
// ・塗りつぶし位置はバーの上下の余白だけに黒い目印を付ける（バーの高さの範囲は空白のまま）
//   読み取った後、目印の間に黒ペンで縦線を引くと、クワイエットゾーンが潰れて読めなくなる
//
// 使い方（ブラウザ）
//   const doc = buildSheetPdf(sheet, { jsPDF: window.jspdf.jsPDF });
//   const blob = doc.output('blob');

import { ean13Modules } from './ean13.js';

// ===== 寸法（mm） =====
export const LAYOUT = {
  pageW: 210, pageH: 297,
  marginX: 10, marginTop: 9,
  headerH: 15,           // 上部ヘッダー帯
  rowsTop: 27,           // 明細の開始位置
  rowPitch: 13.0,        // 1行の高さ（20行 = 260mm）
  rows: 20, cols: 2,
  colW: 90,              // 1列の幅
  colGap: 10,            // 列の間
  zigzag: 36,            // 偶数行と奇数行の横ずらし量
  X: 7 / 600 * 25.4,     // 1モジュール幅 0.2963mm（600dpiレーザーのちょうど7ドット。標準0.33mmの約90%）→ バー部の幅 28.2mm
  barH: 7.0,             // バーの高さ
  bwr: 0.02,             // バー幅補正(mm)：トナーのにじみ分だけ黒バーを細く描く。試し刷りで 0 / 0.02 / 0.04 から決める
  quietL: 11,            // 左クワイエットゾーン（モジュール数）
  quietR: 7,             // 右クワイエットゾーン（モジュール数）
  fillBox: 'left',       // 塗りつぶし枠：'left' / 'both'
  fillBoxW: 1.6,         // 枠の幅（細くして、枠内のどこに線を引いても無効化できるようにする）
  fillBoxGap: 0.3,       // 枠とバーの隙間（1モジュール分）
  fillBoxOver: 1.0,      // 枠をバーより上下に延ばす量（塗り残し防止）
  markLen: 0.9,          // 目印（かぎ形）の縦の長さ。バーより上下の余白内に収める
  markW: 0.25,           // 目印の線の太さ
};

const perPage = LAYOUT.rows * LAYOUT.cols;

// 日本語テキストを画像にする（ブラウザは document の canvas、テスト時は差し替え可）
function textImage(text, { px = 40, color = '#000', bg = null, bold = false, createCanvas }) {
  const mk = createCanvas || ((w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h }));
  const font = `${bold ? 'bold ' : ''}${px}px "Hiragino Sans","Noto Sans CJK JP","Meiryo",sans-serif`;
  let c = mk(10, 10);
  let g = c.getContext('2d');
  g.font = font;
  const w = Math.ceil(g.measureText(text).width + px * 0.4);
  const h = Math.ceil(px * 1.35);
  c = mk(w, h);
  g = c.getContext('2d');
  if (bg) { g.fillStyle = bg; g.fillRect(0, 0, w, h); }
  g.font = font;
  g.fillStyle = color;
  g.textBaseline = 'middle';
  g.fillText(text, px * 0.2, h / 2);
  return { url: c.toDataURL('image/png'), ratio: w / h };
}

// 画像の高さ(mm)を指定して貼る。戻り値は幅(mm)
function putText(doc, img, x, y, hMm) {
  const wMm = hMm * img.ratio;
  doc.addImage(img.url, 'PNG', x, y, wMm, hMm);
  return wMm;
}

// 最大幅を超える場合は高さを縮めて収める（縦位置は中央揃え）
function putFit(doc, img, x, y, hMm, maxW) {
  const h = Math.min(hMm, maxW / img.ratio);
  return putText(doc, img, x, y + (hMm - h) / 2, h);
}

// バーコード1本を描く（x,y = バー部の左上）
function drawEan13(doc, code, x, y, L = LAYOUT) {
  const m = ean13Modules(code);
  doc.setFillColor(0, 0, 0);
  for (let i = 0; i < m.length;) {
    if (m[i] === '1') {
      let j = i;
      while (j < m.length && m[j] === '1') j++;
      doc.rect(x + i * L.X + L.bwr / 2, y, (j - i) * L.X - L.bwr, L.barH, 'F');
      i = j;
    } else i++;
  }
  // 数字（バーの下。クワイエットゾーンにはみ出さないよう中央寄せ）
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(0, 0, 0);
  doc.text(code, x + (95 * L.X) / 2, y + L.barH + 2.6, { align: 'center' });
}

// 塗りつぶし位置の目印（白黒レーザー用）
// バーの横（スキャナが読む高さ）には線を引かず、上下の余白にだけ黒いかぎ形を付ける。
//   ┌─┐   ← バーより上の余白
//           ← バーの高さの範囲は何も印刷しない（ここに上から下まで線を引く）
//   └─┘   ← バーより下の余白
function drawFillBox(doc, x, y, w, h, L = LAYOUT) {
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(L.markW);
  const k = L.markLen, b = y + h;
  doc.line(x, y, x + w, y); doc.line(x, y, x, y + k); doc.line(x + w, y, x + w, y + k); // 上：┌─┐
  doc.line(x, b, x + w, b); doc.line(x, b, x, b - k); doc.line(x + w, b, x + w, b - k); // 下：└─┘
}

// 矢印（グレーの線＋三角の矢じり）。列の左に「上から下へ」の向きで描く
// バーコードとクワイエットゾーンには掛けない位置（列の左端より3mm外側）に置く。
function drawArrow(doc, x1, y1, x2, y2, { gray = 110, w = 0.35, head = 1.6 } = {}) {
  doc.setDrawColor(gray); doc.setFillColor(gray); doc.setLineWidth(w);
  const a = Math.atan2(y2 - y1, x2 - x1);
  const bx = x2 - head * Math.cos(a), by = y2 - head * Math.sin(a);
  doc.line(x1, y1, bx, by);
  const s = head * 0.55;
  doc.triangle(x2, y2, bx + s * Math.sin(a), by - s * Math.cos(a), bx - s * Math.sin(a), by + s * Math.cos(a), 'F');
}

// 1品目の配置を計算（テスト・母艦プレビューでも使う）
export function itemGeometry(indexOnPage, L = LAYOUT) {
  const col = Math.floor(indexOnPage / L.rows);
  const row = indexOnPage % L.rows;
  const colX = L.marginX + col * (L.colW + L.colGap);
  const shift = row % 2 === 1 ? L.zigzag : 0;      // 千鳥配置
  const rowY = L.rowsTop + row * L.rowPitch;
  const barX = colX + 5 + L.quietL * L.X + shift;
  const barY = rowY + 1.2;
  const barW = 95 * L.X;
  return { col, row, colX, rowY, barX, barY, barW, shift };
}

// PDFの名前（例：棚卸し_担当1023_DPT05_G12_棚2）
export function sheetTitle(h) {
  const clean = (v) => String(v ?? '').replace(/[\\/:*?"<>|\s]/g, '').slice(0, 20) || '-';
  return `棚卸し_担当${clean(h.staffNo)}_DPT${clean(h.dpt)}_G${clean(h.gondola)}_棚${clean(h.shelf)}`;
}

// sheet: outbox.js の makeSheet と同じ形
export function buildSheetPdf(sheet, { jsPDF, createCanvas, printedAt = new Date() } = {}) {
  const L = LAYOUT;
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });
  // PDFビューアの表示名・保存時の名前
  doc.setProperties({ title: sheetTitle(sheet), creator: '倉庫棚卸しシステム' });
  const pages = Math.max(1, Math.ceil(sheet.items.length / perPage));
  const ti = (t, o = {}) => textImage(t, { createCanvas, ...o });
  const expImg = ti('期限切', { px: 44, color: '#fff', bg: '#000', bold: true }); // 白黒印刷向け：黒地白抜き
  const dt = printedAt.toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const h = sheet;

  for (let p = 0; p < pages; p++) {
    if (p > 0) doc.addPage();

    // ---- ヘッダー帯 ----
    const y0 = L.marginTop;
    doc.setDrawColor(0); doc.setLineWidth(0.4);
    doc.rect(L.marginX, y0, L.pageW - L.marginX * 2, L.headerH, 'S');
    // 4項目は固定の枠に置く（長い値は縮めて枠に収める → 隣や案内文と重ならない）
    const parts = [['担当', h.staffNo], ['DPT', h.dpt], ['ゴンドラ', h.gondola], ['棚・箱', h.shelf]];
    const slotW = 24;
    parts.forEach(([k, v], i) => {
      const x = L.marginX + 2 + i * slotW;
      putText(doc, ti(k, { px: 30, color: '#555' }), x, y0 + 1.6, 4.2);
      putFit(doc, ti(String(v || '-'), { px: 40, bold: true }), x, y0 + 6.2, 7.5, slotW - 2);
    });
    const rx = L.marginX + 2 + 4 * slotW + 2; // 右側の情報欄（x=110mm〜）
    putFit(doc, ti('番号順に読む（左の列→右の列）。読んだら左の目印に縦線', { px: 26, color: '#000', bold: true }), rx, y0 + 1.6, 3.6, L.pageW - L.marginX - rx - 2);
    const sum = `${h.itemCount}品目` + (h.expiredCount ? `／期限切 ${h.expiredCount}` : '');
    putText(doc, ti(sum, { px: 30 }), rx, y0 + 8.4, 4.5);
    // 日時・ページは枠の右端に揃える（文字幅から逆算して、はみ出さない）
    const dImg = ti(`${dt}　${p + 1}/${pages}頁`, { px: 30, color: '#555' });
    const dW = Math.min(4.5 * dImg.ratio, 60);
    putFit(doc, dImg, L.pageW - L.marginX - 2 - dW, y0 + 8.4, 4.5, dW);

    // ---- 明細 ----
    const items = sheet.items.slice(p * perPage, (p + 1) * perPage);
    items.forEach((it, i) => {
      const g = itemGeometry(i, L);
      const no = p * perPage + i + 1;

      // 読む順番の番号：黒の太字。右端をクワイエットゾーンの0.7mm手前に揃える（3桁でも食い込まない）
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(0);
      doc.text(String(no), g.colX + g.shift + 4.3, g.barY + L.barH / 2 + 1.4, { align: 'right' });

      // 塗りつぶし枠：バーのすぐ左（クワイエットゾーン内）に縦長。上下はバーより1mmずつ長い
      const boxH = L.barH + L.fillBoxOver * 2;
      const boxY = g.barY - L.fillBoxOver;
      drawFillBox(doc, g.barX - L.fillBoxGap - L.fillBoxW, boxY, L.fillBoxW, boxH);
      if (L.fillBox === 'both') drawFillBox(doc, g.barX + g.barW + L.fillBoxGap, boxY, Math.min(L.fillBoxW, L.quietR * L.X - L.fillBoxGap), boxH);

      // バーコード
      drawEan13(doc, it.jan, g.barX, g.barY);

      // 数量（右クワイエットゾーン＋余白の外側）
      const qx = g.barX + g.barW + L.quietR * L.X + 2.5;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(0);
      doc.text(String(it.qty), qx, g.barY + 6.2);
      // 数量の下：期限切れなら黒地白抜きラベル、通常は小さく「QTY」
      if (it.expired) putText(doc, expImg, qx - 0.3, g.barY + 7.4, 3.2);
      else { doc.setFont('helvetica', 'normal'); doc.setFontSize(6); doc.setTextColor(90); doc.text('QTY', qx, g.barY + 9.6); }

    });

    // 列の終わり・ページの終わりの案内（最終行の下の余白）
    // 列の左に「上から下へ」の太い矢印（グレー）。品目がある行の範囲だけ
    for (let col = 0; col < L.cols; col++) {
      const n = Math.min(L.rows, items.length - col * L.rows);
      if (n <= 0) continue;
      const ax = L.marginX + col * (L.colW + L.colGap) - 3;
      drawArrow(doc, ax, L.rowsTop + 1, ax, L.rowsTop + n * L.rowPitch - 1, { gray: 120, w: 0.7, head: 3 });
    }

    const colEnd = (col) => {
      const last = Math.min(items.length, (col + 1) * L.rows) - 1;   // この列の最後の品目
      if (last < col * L.rows) return;
      const guideY = L.rowsTop + (last - col * L.rows + 1) * L.rowPitch + 0.8;   // 最後の品目のすぐ下（満杯なら287.8mm）
      const x = L.marginX + col * (L.colW + L.colGap);
      let t;
      if (last + 1 < items.length) t = '▲ 右の列の上（' + (p * perPage + last + 2) + '番）へ続く';
      else if (p + 1 < pages) t = '▶ 次の頁へ続く';
      else t = '■ おわり（' + sheet.items.length + '品目）';
      putText(doc, ti(t, { px: 30, color: '#444', bold: true }), x, guideY, 4.2);
    };
    colEnd(0); colEnd(1);

    // 行の区切り（薄いグレーの点線は読取に影響しにくいが、念のためバー範囲を避けて列の外側だけに引く）
    doc.setDrawColor(200); doc.setLineWidth(0.1);
    for (let r = 1; r < L.rows; r++) {
      const yy = L.rowsTop + r * L.rowPitch;
      doc.line(L.marginX, yy, L.marginX + 2, yy);
      doc.line(L.pageW - L.marginX - 2, yy, L.pageW - L.marginX, yy);
    }
  }
  return doc;
}
