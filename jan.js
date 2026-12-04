// jan.js — JANコードの検証・正規化（カメラ読取・Excel取込・訂正で共通利用）

// チェックデジット計算（12桁 → 13桁目）
export function calcCheckDigit(first12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

export function isValidJan13(code) {
  return /^\d{13}$/.test(code) && calcCheckDigit(code.slice(0, 12)) === code[12];
}

// 日本の書籍の2段目バーコード（192/191で始まる価格コード）は商品JANではない
export function isBookPriceCode(code) {
  return /^19[12]\d{10}$/.test(code);
}

// 全角数字→半角、ハイフン・空白・カンマ・末尾の「.0」を除去
export function cleanDigits(v) {
  return String(v ?? '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\.0+$/, '')
    .replace(/[\s\-‐－ー,，'"]/g, '');
}

// 任意の値を13桁JANに正規化。結果 { ok, jan, reason }
//   12桁で先頭0が落ちたもの（UPC由来・Excelの数値化）は0を補って再検証
export function normalizeJan(v) {
  const raw = String(v ?? '').trim();
  if (/^\d(\.\d+)?e\+?\d+$/i.test(raw)) return { ok: false, reason: '指数表記（桁が欠落）' };
  const d = cleanDigits(raw);
  if (!/^\d+$/.test(d)) return { ok: false, reason: '数字以外を含む' };
  let code = d;
  if (code.length === 12) code = '0' + code;
  if (code.length === 8) return { ok: false, reason: 'JAN-8（短縮）' };
  if (code.length !== 13) return { ok: false, reason: `${d.length}桁` };
  if (!isValidJan13(code)) return { ok: false, reason: 'チェックデジット不一致' };
  if (isBookPriceCode(code)) return { ok: false, reason: '書籍の価格コード' };
  return { ok: true, jan: code };
}
