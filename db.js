// db.js — 端末内データベース（IndexedDB）の共通部品
// すべての保存データをここに集約する（localStorage は使わない）
//
// ストア一覧
//   outbox : 未送信キュー（sheetId がキー）
//   work   : 作業中の棚（id='current' の1件だけ）
//   master : 期限切れJAN一覧（jan がキー）
//   meta   : 設定・前回値・マスタ情報など（key がキー）

const DB_NAME = 'tanaoroshi';
const DB_VERSION = 1; // 形を変えるときは +1 して onupgradeneeded に追記する

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      const old = ev.oldVersion;
      if (old < 1) {
        db.createObjectStore('outbox', { keyPath: 'sheetId' }).createIndex('state', 'state');
        db.createObjectStore('work', { keyPath: 'id' });
        db.createObjectStore('master', { keyPath: 'jan' });
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      // if (old < 2) { ...将来の変更はここに追加... }
    };
    req.onsuccess = () => {
      const db = req.result;
      // 別タブで新しい版が開かれたら閉じて譲る
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
    req.onblocked = () => console.warn('DB更新待ち：古いタブを閉じてください');
  });
  return dbPromise;
}

// 全消去の前に接続を閉じる（開いたままだと削除が止まる）
export async function closeDB() {
  if (!dbPromise) return;
  try { (await dbPromise).close(); } catch (e) {}
  dbPromise = null;
}

// 1つ以上のストアにまたがる処理を1トランザクションで実行（全部成功か全部失敗）
export async function run(storeNames, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeNames, mode);
    let out;
    const stores = Object.fromEntries([].concat(storeNames).map((n) => [n, t.objectStore(n)]));
    Promise.resolve(fn(stores, t)).then((v) => { out = v; }, (e) => { t.abort(); reject(e); });
    t.oncomplete = () => resolve(out && out instanceof IDBRequest ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('保存が中断されました'));
  });
}

const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const get = (store, key) => run(store, 'readonly', (s) => req2p(s[store].get(key)));
export const getAll = (store) => run(store, 'readonly', (s) => req2p(s[store].getAll()));
export const count = (store) => run(store, 'readonly', (s) => req2p(s[store].count()));
export const put = (store, val) => run(store, 'readwrite', (s) => { s[store].put(val); });
export const del = (store, key) => run(store, 'readwrite', (s) => { s[store].delete(key); });

export async function getMeta(key, fallback = null) {
  const r = await get('meta', key);
  return r ? r.value : fallback;
}
export const setMeta = (key, value) => put('meta', { key, value });
