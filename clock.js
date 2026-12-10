// clock.js — 端末の時計ずれの確認
//
// クラウドのルールは「削除予定日時（expireAt）が受信時刻の20〜30日後」かを検査する。
// 端末は「端末の時計で今から25日後」を入れて送るため、端末の時計が約5日以上ずれていると送信が拒否される。
// 拒否の理由が分かるよう、Webサーバー（GitHub Pages）の応答の Date ヘッダーと端末の時計を比べる。

export const DAY_MS = 86400000;
export const CLOCK_WARN_MS = 1 * DAY_MS;   // これ以上ずれていたら開始画面で注意
export const CLOCK_BLOCK_MS = 4 * DAY_MS;  // これ以上ずれていたら送信できない可能性が高い（ルールの許容は±5日）

let demoSkewMs = null; // デモ用（?demo&clock=+7 で「端末の時計が7日進んでいる」状態を模擬）
export function setDemoSkewDays(days) { demoSkewMs = Number.isFinite(days) ? days * DAY_MS : null; }

// 端末の時計 − 正しい時刻（ミリ秒）。進んでいれば正、遅れていれば負。調べられなければ null
export async function measureClockSkew() {
  if (demoSkewMs != null) return demoSkewMs;
  if (!navigator.onLine) return null;
  try {
    const t0 = Date.now();
    // HEAD は Service Worker のキャッシュを通らない（必ずサーバーに届く）
    const res = await fetch('./index.html?clock=' + t0, { method: 'HEAD', cache: 'no-store' });
    const t1 = Date.now();
    const d = res.headers.get('Date');
    if (!d) return null;
    const server = Date.parse(d);
    if (!Number.isFinite(server)) return null;
    return Math.round((t0 + t1) / 2 - server - 500); // Date ヘッダーは秒単位（切り捨て）なので0.5秒補正
  } catch (e) { return null; }
}

// 画面表示用の文：「約7日進んでいます」
export function describeSkew(ms) {
  const days = Math.abs(ms) / DAY_MS;
  const amount = days >= 1 ? `約${Math.round(days)}日` : `約${Math.max(1, Math.round(Math.abs(ms) / 3600000))}時間`;
  return amount + (ms > 0 ? '進んでいます' : '遅れています');
}

export const CLOCK_MSG = '端末の日時設定を確認してください';
