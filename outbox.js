// outbox.js — 端末PWAの「未送信キュー」と母艦への送信処理
// 端末 → Firestore(sheets/{sheetId}) → 母艦
//
// ポイント
// - 棚ごとに sheetId(UUID) を発行し、setDoc(固定ID) で書く → 何回送っても1件にしかならない
// - 送信成功（サーバー受領）を確認してから「送信済み」にする
// - 送信先は SENDER を差し替えればクラウド以外の方式にも変更可能

// Firebase SDK は lib/firebase.js に同梱（CDNから読まない。作り方は tools/build-lib.mjs）
import {
  initializeApp, initializeFirestore, memoryLocalCache, doc, setDoc, getDoc, serverTimestamp, Timestamp,
  getAuth, signInWithEmailAndPassword, signOut, setPersistence, indexedDBLocalPersistence,
} from './lib/firebase.js';

// ---- 設定は firebase-config.js（母艦と共通）を書き換える ----
import { FIREBASE_CONFIG, LOGIN_EMAIL } from './firebase-config.js';
import { measureClockSkew, describeSkew, CLOCK_BLOCK_MS, CLOCK_MSG } from './clock.js';
import { MASTER_COLLECTION, MASTER_DOC, partId } from './master-sync.js';
const SCHEMA_VERSION = 1;
const SEND_TIMEOUT_MS = 15000;
// 送信済みの棚は端末に1日だけ残す（再確認・PDF用）。私物スマホにも長く残さない（合意案5、v1.8.0で7日→1日）
export const KEEP_SENT_DAYS = 1;
// クラウド上の棚データは受信から25日で自動削除（Firestore の TTL ポリシーが expireAt を見て消す）
export const CLOUD_KEEP_DAYS = 25;

const app = initializeApp(FIREBASE_CONFIG);
// SDK側の永続キューは使わず、自前の outbox で管理（二重管理を避ける）
const db = initializeFirestore(app, { localCache: memoryLocalCache() });
const auth = getAuth(app);

// ---- 端末内DB（共通部品 db.js を使用） ----
import { put as dbPut, getAll as dbGetAll, del as dbDel, getMeta, setMeta } from './db.js';
const put = (rec) => dbPut('outbox', rec);
const getAll = () => dbGetAll('outbox');
const del = (id) => dbDel('outbox', id);

// ---- 端末の識別ID（起動時に loadDeviceId() を1回呼ぶ） ----
let deviceId = null;
export async function loadDeviceId() {
  deviceId = await getMeta('deviceId', null);
  if (!deviceId) { deviceId = crypto.randomUUID(); await setMeta('deviceId', deviceId); }
  return deviceId;
}
export function getDeviceId() {
  if (!deviceId) throw new Error('loadDeviceId() を先に呼んでください');
  return deviceId;
}

// ---- 棚データ（送信する JSON）を作る ----
// header: { staffNo, dpt, gondola, shelf }
// items : [{ jan:'4901234567894', qty:12, expired:false }, ...]
export function makeSheet(header, items, sheetId = crypto.randomUUID()) {
  return {
    schemaVersion: SCHEMA_VERSION,
    sheetId,
    staffNo: String(header.staffNo).trim(),
    dpt: String(header.dpt ?? '').trim(),
    gondola: String(header.gondola ?? '').trim(),
    shelf: String(header.shelf ?? '').trim(),
    items: items.map((it) => ({ jan: it.jan, qty: Number(it.qty), expired: !!it.expired })),
    itemCount: items.length,
    expiredCount: items.filter((it) => it.expired).length,
    deviceId: getDeviceId(),
    createdAtDevice: new Date().toISOString(),
  };
}

// ---- キューに積む（オフラインでも必ず成功） ----
export async function enqueue(sheet) {
  await put({ sheetId: sheet.sheetId, sheet, state: 'pending', attempts: 0, lastError: '', queuedAt: Date.now() });
  flush(); // オンラインならそのまま送信を試みる
}

export async function listOutbox() {
  return (await getAll()).sort((a, b) => a.queuedAt - b.queuedAt);
}

// ---- 送信方式（差し替え可能） ----
// クラウドに置く形（schemaVersion 3。v1.8.0 から暗号化なし＝案A）：
//   棚ID・端末ID・担当・場所・明細・件数・端末での作成時刻・状態・受信日時・削除予定日時
// 読めるのは母艦用アカウントだけ（firestore.rules。端末用アカウントは書込のみ）
// expireAt は送信のたびに「今から25日後」で作り直す（再送すれば期限も延びる）。
// サーバー側（firestore.rules）で「受信時刻の20〜30日後」に収まっているかを検査する
export const SHEET_SCHEMA = 3;
export async function buildPayload(sheet) {
  return {
    schemaVersion: SHEET_SCHEMA,
    sheetId: sheet.sheetId,
    deviceId: sheet.deviceId,
    staffNo: String(sheet.staffNo ?? ''),
    dpt: String(sheet.dpt ?? ''),
    gondola: String(sheet.gondola ?? ''),
    shelf: String(sheet.shelf ?? ''),
    items: sheet.items.map((it) => ({ jan: String(it.jan), qty: Number(it.qty), expired: !!it.expired })),
    itemCount: sheet.items.length,
    expiredCount: sheet.items.filter((it) => it.expired).length,
    createdAtDevice: String(sheet.createdAtDevice || ''),
    status: 'unprinted',
    expireAt: Timestamp.fromMillis(Date.now() + CLOUD_KEEP_DAYS * 86400000),
  };
}

const FirestoreSender = {
  async ensureLogin() {
    if (auth.currentUser) return;
    await auth.authStateReady();
    if (auth.currentUser) return;
    throw Object.assign(new Error('端末ログインが必要です（設定画面でログイン）'), { code: 'need-login' });
  },
  async send(sheet) {
    await this.ensureLogin();
    const payload = await buildPayload(sheet);
    const ref = doc(db, 'sheets', sheet.sheetId);
    await setDoc(ref, { ...payload, receivedAt: serverTimestamp() });
  },
};

let SENDER = FirestoreSender;
export function setSender(s) { SENDER = s; }

// ログイン中の端末アカウント（未ログインなら null）
export async function loginState() {
  await auth.authStateReady();
  return auth.currentUser ? auth.currentUser.email : null;
}
export async function terminalLogout() {
  await signOut(auth);
}

// 初回セットアップ時（Wi-Fi圏内）に1回だけ実行。以後はログイン状態が端末に残る
export async function terminalLogin(password) {
  await setPersistence(auth, indexedDBLocalPersistence);
  await signInWithEmailAndPassword(auth, LOGIN_EMAIL, password);
}

function withTimeout(p, ms) {
  return Promise.race([p, new Promise((_, rej) =>
    setTimeout(() => rej(Object.assign(new Error('タイムアウト'), { code: 'timeout' })), ms))]);
}

// ---- 未送信分をまとめて送る ----
let flushing = false;
export const isFlushing = () => flushing;
let wiped = false; // 全消去の後は、再起動するまで送信・報告をしない
export async function flush() {
  if (wiped || flushing || !navigator.onLine) return { skipped: true };
  flushing = true;
  const summary = { sent: 0, failed: 0, rejected: 0 };
  try {
    const all = await getAll();
    for (const rec of all.filter((r) => r.state === 'pending')) {
      try {
        // タイムアウト後にSDKが遅れて書き込んでも、同じIDへの上書きなので重複しない
        await withTimeout(SENDER.send(rec.sheet), SEND_TIMEOUT_MS);
        await put({ ...rec, state: 'sent', sentAt: Date.now(), lastError: '', errCode: '' });
        summary.sent++;
      } catch (e) {
        if (e.code === 'permission-denied') {
          // 拒否の理由で多いのは ①端末の時計ずれ（expireAt の範囲外）②母艦で印刷済み ③版が古い・設定ミス
          // ①は時計を直せば送れるので「送信待ち」のまま残し、分かる言葉で知らせる
          const skew = await measureClockSkew();
          if (skew != null && Math.abs(skew) >= CLOCK_BLOCK_MS) {
            await put({ ...rec, attempts: rec.attempts + 1, errCode: 'clock', lastError: `${CLOCK_MSG}（端末の時計が${describeSkew(skew)}）` });
            summary.failed++; summary.clock = skew;
            break;
          }
          await put({ ...rec, state: 'rejected', errCode: 'rejected', rejectedAt: Date.now(), lastError: '母艦で受付不可（印刷済み・アプリの版が古い等）。母艦で確認してから「再送」を押してください' });
          summary.rejected++;
        } else {
          await put({ ...rec, attempts: rec.attempts + 1, errCode: e.code || '', lastError: e.message || String(e) });
          summary.failed++;
          if (e.code === 'need-login') break;
        }
      }
    }
    // 送信済みは一定期間だけ残して削除
    const limit = Date.now() - KEEP_SENT_DAYS * 86400000;
    for (const r of all) if (r.state === 'sent' && r.sentAt < limit) await del(r.sheetId);
  } finally {
    flushing = false;
    window.dispatchEvent(new CustomEvent('outbox-changed', { detail: summary }));
  }
  heartbeat().catch(() => {});
  return summary;
}

// ---- 「要確認」を「送信待ち」に戻して送り直す（sheetId を省略すると要確認すべて） ----
// 母艦で「未印刷に戻す」・ルールの設定直し・アプリの更新などの後に使う
export async function retryRejected(sheetId) {
  const all = await getAll();
  let n = 0;
  for (const r of all) {
    if (r.state !== 'rejected' || (sheetId && r.sheetId !== sheetId)) continue;
    await put({ ...r, state: 'pending', attempts: 0, lastError: '', errCode: '', retriedAt: Date.now() });
    n++;
  }
  window.dispatchEvent(new CustomEvent('outbox-changed'));
  if (n) flush();
  return n;
}

// ---- クラウドとのやり取り（送信以外）：端末の状況報告・期限切れリストの取得 ----
// デモでは setCloudIO() でブラウザ内の模擬に差し替える
const FirestoreIO = {
  async putDevice(id, data) {
    await setDoc(doc(db, 'devices', id), { ...data, lastSeen: serverTimestamp() });
  },
  async getMaster(id) {
    const snap = await getDoc(doc(db, MASTER_COLLECTION, id));
    return snap.exists() ? snap.data() : null;
  },
};
let IO = FirestoreIO;
export function setCloudIO(io) { IO = io; }
async function canUseCloud() {
  if (IO !== FirestoreIO) return true; // デモ
  await auth.authStateReady();
  return !!auth.currentUser;
}

// 端末の状況（未送信・要確認の件数、端末の時刻）を母艦へ知らせる。在庫の中身は送らない
// 母艦の「棚の進捗」→「端末の状況」で、届いていない端末・要確認が残る端末・時計がずれた端末が分かる
let hbLast = { at: 0, key: '' };
let deviceInfo = { name: '', appVersion: '' };
export function setDeviceInfo(info) { deviceInfo = { ...deviceInfo, ...info }; hbLast.key = ''; }
export async function heartbeat(force = false) {
  if (wiped || !navigator.onLine || !deviceId) return false;
  const all = await getAll();
  const pending = all.filter((r) => r.state === 'pending').length;
  const rejected = all.filter((r) => r.state === 'rejected').length;
  const key = [pending, rejected, deviceInfo.name, deviceInfo.appVersion].join('|');
  // 件数が変わった時はすぐ、変わらなければ5分に1回まで
  if (!force && key === hbLast.key && Date.now() - hbLast.at < 5 * 60000) return false;
  if (!(await canUseCloud())) return false;
  await withTimeout(IO.putDevice(deviceId, {
    schemaVersion: 1, deviceId,
    name: String(deviceInfo.name || '').slice(0, 20),
    appVersion: String(deviceInfo.appVersion || '').slice(0, 20),
    pending, rejected,
    deviceTime: Timestamp.fromMillis(Date.now()), // 母艦で「受信時刻との差＝時計ずれ」を出すため
  }), SEND_TIMEOUT_MS);
  hbLast = { at: Date.now(), key };
  return true;
}

// 期限切れリスト（母艦が配信したもの）の文書を取る。見出しが無ければ null
export async function fetchMasterDocs() {
  if (!navigator.onLine || !(await canUseCloud())) return { skipped: true };
  const meta = await withTimeout(IO.getMaster(MASTER_DOC), SEND_TIMEOUT_MS);
  return { meta, getPart: (i) => withTimeout(IO.getMaster(partId(i)), SEND_TIMEOUT_MS) };
}

// ---- この端末の棚卸しデータを全消去（本番後、私物スマホなどで使う） ----
// 消すもの：端末内DB（作業中の棚・未送信／送信済み・期限切れリスト・設定・端末ID）、ログイン状態、デモ用の保存値。
// 消さないもの：アプリ本体（オフライン起動用のキャッシュ）。
// 戻り値：{ ok, left } left は消去後に確認して残っていたもの（空なら完了）
export async function wipeDevice({ closeDB, demo = false } = {}) {
  wiped = true;
  const left = [];
  if (!demo) {
    try { await signOut(auth); } catch (e) { left.push('ログイン状態（' + (e.code || e.message) + '）'); }
  }
  if (closeDB) await closeDB();
  const delDb = (name) => new Promise((res) => {
    let r;
    try { r = indexedDB.deleteDatabase(name); } catch (e) { res(false); return; }
    const t = setTimeout(() => res(false), 8000); // 他のタブが開いたままだと止まるため
    r.onsuccess = () => { clearTimeout(t); res(true); };
    r.onerror = () => { clearTimeout(t); res(false); };
    r.onblocked = () => {}; // 他のタブが閉じるのを待つ（8秒まで）
  });
  if (!(await delDb('tanaoroshi'))) left.push('端末内の棚卸しデータ（ほかのタブで開いていれば閉じてください）');
  if (!demo) await delDb('firebaseLocalStorageDb'); // ログイン状態の保存先（signOut 済みなら空）
  // 同じ github.io の他のアプリの値は消さない（tanaoroshi で始まるものだけ）
  try { for (const k of Object.keys(localStorage)) if (k.startsWith('tanaoroshi')) localStorage.removeItem(k); } catch (e) {}
  try { sessionStorage.clear(); } catch (e) {}
  // 確認：DBが本当に空になったか
  if (indexedDB.databases) {
    try { const names = (await indexedDB.databases()).map((d) => d.name); if (names.includes('tanaoroshi') && !left.length) left.push('端末内の棚卸しデータ'); } catch (e) {}
  }
  if (!demo && auth.currentUser) left.push('ログイン状態');
  return { ok: !left.length, left };
}

// 送信のきっかけ：起動時・回線復帰時・アプリが前面に戻った時（iOSはBackground Sync非対応のため）
export function startAutoFlush() {
  flush();
  window.addEventListener('online', () => flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') flush();
  });
}
