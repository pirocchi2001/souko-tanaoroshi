// setup-qr.js — 端末の初期設定QR（母艦で表示 → 端末の設定画面で読む）
//
// 中身：端末用アカウントのメール・パスワード、合言葉、端末の番号（任意）、表示した時刻。
// QRそのものは暗号化していない（合言葉を入れる以上、QRを撮られたら同じこと）。そのため母艦側で
//   ・合言葉を入れ直した時だけ表示 ・60秒で自動消去 ・「撮影しない」を表示 ・1回に1台
// とし、端末側は表示から10分を過ぎたQRを受け付けない。
// 端末はパスワードを保存しない（ログインに1回使うだけ）。合言葉からは鍵だけを作って保存する。
// URLの形にしない（スマホの標準カメラで読まれても、ブラウザの履歴などに残らないように）。

export const SETUP_PREFIX = 'TANAOROSHI-SETUP1:';
export const SETUP_SHOW_SEC = 60;
export const SETUP_MAX_AGE_MS = 10 * 60000;

const b64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function encodeSetup({ email, password, passphrase, name = '' }, now = Date.now()) {
  const json = JSON.stringify({ v: 1, t: now, e: String(email), p: String(password), k: String(passphrase), n: String(name || '').slice(0, 20) });
  return SETUP_PREFIX + b64u(new TextEncoder().encode(json));
}

export const isSetupText = (text) => typeof text === 'string' && text.startsWith(SETUP_PREFIX);

// 読めなければ例外。期限切れは code:'expired'（端末の時計ずれでも起きる）
export function decodeSetup(text, now = Date.now()) {
  if (!isSetupText(text)) throw Object.assign(new Error('初期設定用のQRではありません'), { code: 'bad-format' });
  let o;
  try { o = JSON.parse(new TextDecoder().decode(unb64u(text.slice(SETUP_PREFIX.length)))); }
  catch (e) { throw Object.assign(new Error('QRを読み取れませんでした'), { code: 'bad-format' }); }
  if (!o || o.v !== 1 || !o.e || !o.p || !o.k || !Number.isFinite(o.t)) throw Object.assign(new Error('QRの内容が足りません'), { code: 'bad-format' });
  if (Math.abs(now - o.t) > SETUP_MAX_AGE_MS) {
    throw Object.assign(new Error('このQRは期限切れです。母艦でQRを出し直してください（何度も出る場合は、端末の日時設定を確認してください）'), { code: 'expired' });
  }
  return { email: o.e, password: o.p, passphrase: o.k, name: o.n || '' };
}
