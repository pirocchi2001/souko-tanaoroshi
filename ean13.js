// ean13.js — EAN-13(JAN-13) のバー並びを計算する（PDFでのベクター描画用）
// 戻り値の modules は '1'(黒)/'0'(白) が95個並んだ文字列。1モジュール幅 = X寸法

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

export function ean13Modules(code) {
  if (!/^\d{13}$/.test(code)) throw new Error('13桁の数字が必要です');
  const d = code.split('').map(Number);
  const par = PARITY[d[0]];
  let s = '101';
  for (let i = 1; i <= 6; i++) s += (par[i - 1] === 'L' ? L : G)[d[i]];
  s += '01010';
  for (let i = 7; i <= 12; i++) s += R[d[i]];
  s += '101';
  return s; // 95モジュール
}

// 黒バーを [開始モジュール, 幅モジュール, ガードバーか] の配列で返す
export function ean13Bars(code) {
  const m = ean13Modules(code);
  const bars = [];
  for (let i = 0; i < m.length;) {
    if (m[i] === '1') {
      let j = i;
      while (j < m.length && m[j] === '1') j++;
      const guard = i < 3 || (i >= 45 && i < 50) || i >= 92;
      bars.push([i, j - i, guard]);
      i = j;
    } else i++;
  }
  return bars;
}
