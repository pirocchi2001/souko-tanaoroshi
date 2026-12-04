// guard.js — 起動時の環境チェック（データ消失対策）
//
// iPhone(Safari) の注意点
//  - Safariのタブで使うと、7日間使わなかったサイトのデータが自動削除される
//  - ホーム画面に追加したアプリはこの削除の対象外
//  - Safari とホーム画面アプリは保存領域が別（Safariで読んだマスタはアプリに入らない）
// → iPhone はホーム画面アプリからの利用のみ許可する

export function getEnv() {
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return { isIOS, isAndroid, standalone };
}

// 端末に「このデータは消さないで」と依頼する
export async function requestPersistence() {
  if (!navigator.storage?.persist) return { supported: false };
  const already = await navigator.storage.persisted();
  const granted = already || (await navigator.storage.persist());
  const est = navigator.storage.estimate ? await navigator.storage.estimate() : null;
  return {
    supported: true,
    granted,
    usageMB: est ? +(est.usage / 1048576).toFixed(1) : null,
    quotaMB: est ? Math.round(est.quota / 1048576) : null,
  };
}

// 起動時チェック。block=true なら作業画面に進ませない
export async function startupCheck() {
  const env = getEnv();
  const persist = await requestPersistence();
  const issues = [];

  if (env.isIOS && !env.standalone) {
    issues.push({
      level: 'block',
      msg: 'iPhoneでは「ホーム画面に追加」したアプリから使ってください。\n' +
           'Safari下部の共有ボタン →「ホーム画面に追加」→ 追加したアイコンから起動。\n' +
           '（Safariのままだと、データが自動削除されることがあります）',
    });
  } else if (env.isAndroid && !env.standalone) {
    issues.push({ level: 'warn', msg: 'Chromeのメニューから「アプリをインストール」して使うと、データが消えにくくなります。' });
  }

  if (persist.supported && !persist.granted && !(env.isIOS && !env.standalone)) {
    issues.push({ level: 'warn', msg: '端末の保存領域が「消去されにくい設定」になっていません。未送信データはこまめに送信してください。' });
  }
  if (persist.quotaMB != null && persist.quotaMB - persist.usageMB < 50) {
    issues.push({ level: 'warn', msg: `端末の空き容量が少なくなっています（残り約${Math.round(persist.quotaMB - persist.usageMB)}MB）` });
  }

  return { env, persist, issues, block: issues.some((i) => i.level === 'block') };
}
