// crypto.js — 在庫データの暗号化（端末で暗号化 → クラウドは暗号のまま → 母艦で復号）
//
// ・方式：AES-256-GCM（改ざんも検知できる暗号）。鍵は合言葉から PBKDF2-SHA256（31万回）で作る
// ・端末と母艦に同じ合言葉を1回入力する。合言葉そのものは保存せず、作った鍵だけを
//   取り出し不可の形でその端末のIndexedDBに保存する
// ・暗号文は棚ID（sheetId）と結び付ける → 別の棚のデータと入れ替えられても検知できる
// ・合言葉を忘れると、クラウド上のデータは誰にも読めなくなる（運用で管理すること）

import { getMeta, setMeta } from './db.js';
import { CRYPTO_SALT } from './firebase-config.js';

const ITERATIONS = 310000;
const te = new TextEncoder();
const td = new TextDecoder();

function toB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// 合言葉 → { key: 暗号用の鍵（取り出し不可）, kid: 鍵の識別子（合言葉が同じか照合する用） }
export async function deriveKey(passphrase, salt = CRYPTO_SALT) {
  if (String(passphrase).length < 8) throw new Error('暗号キーは8文字以上にしてください');
  const base = await crypto.subtle.importKey('raw', te.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: te.encode(salt), iterations: ITERATIONS }, base, 512);
  const all = new Uint8Array(bits);
  // 前半32バイト＝暗号鍵、後半32バイト＝識別子の元（識別子から鍵は推測できない）
  const key = await crypto.subtle.importKey('raw', all.slice(0, 32), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const kid = toB64(await crypto.subtle.digest('SHA-256', all.slice(32))).slice(0, 12);
  all.fill(0);
  return { key, kid };
}

export async function encryptJSON(k, obj, aad) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(aad) }, k.key, te.encode(JSON.stringify(obj)));
  return { v: 1, alg: 'A256GCM', kid: k.kid, iv: toB64(iv), ct: toB64(ct) };
}

export async function decryptJSON(k, enc, aad) {
  if (!enc || enc.v !== 1) throw Object.assign(new Error('暗号形式が不明です'), { code: 'bad-format' });
  if (enc.kid !== k.kid) throw Object.assign(new Error('暗号キーが違います'), { code: 'wrong-key' });
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(enc.iv), additionalData: te.encode(aad) }, k.key, fromB64(enc.ct));
  return JSON.parse(td.decode(pt));
}

// ---- この端末に保存した鍵 ----
let cached = null;
export async function loadSavedKey() {
  if (cached) return cached;
  const v = await getMeta('cryptoKey', null);
  cached = v && v.key && v.kid ? v : null;
  return cached;
}
export async function saveKeyFromPassphrase(passphrase) {
  const k = await deriveKey(passphrase);
  await setMeta('cryptoKey', k); // CryptoKey はそのままIndexedDBに保存できる（中身は取り出せない）
  cached = k;
  return k.kid;
}
export async function clearSavedKey() {
  await setMeta('cryptoKey', null);
  cached = null;
}
