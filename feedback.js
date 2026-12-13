// feedback.js — スキャン時の音・振動・画面フラッシュ
//
// iPhoneの注意点
//  - 振動（navigator.vibrate）は使えない → 画面フラッシュを必ず併用
//  - 音は「最初の画面タップ」で有効化しないと鳴らない → unlockAudio() を作業開始ボタンで呼ぶ
//  - マナーモードでは音が鳴らない場合がある

let ctx = null;

export function unlockAudio() {
  try {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    // iOS 17以降：マナースイッチの影響を受けにくい再生モードを指定（対応端末のみ）
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    tone(1, 0, 0.01, 0); // 無音を1回鳴らして有効化
  } catch (e) { /* 音が使えなくても動作は継続 */ }
}

function tone(freq, start, dur, vol = 0.25) {
  if (!ctx) return;
  const t = ctx.currentTime + start;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = 'square';
  o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

export const vibrate = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };

// 全画面フラッシュ（CSS: #flash { position:fixed; inset:0; pointer-events:none; opacity:0; transition:opacity .25s; z-index:999 }）
function flash(color, ms) {
  let el = document.getElementById('flash');
  if (!el) {
    el = document.createElement('div');
    el.id = 'flash';
    Object.assign(el.style, { position: 'fixed', inset: '0', pointerEvents: 'none', opacity: '0', transition: 'opacity .25s', zIndex: '999' });
    document.body.appendChild(el);
  }
  el.style.background = color;
  el.style.opacity = '0.55';
  setTimeout(() => { el.style.opacity = '0'; }, ms);
}

// 通常の読取成功：高音1回・短い振動・緑フラッシュ
export function scanOk() {
  tone(2400, 0, 0.08);
  vibrate(60);
  flash('#00c853', 180);
}

// 期限切れ：低音2回・長い振動2回・赤フラッシュ（画面側でも赤アラートを出す）
export function scanExpired() {
  tone(880, 0, 0.18, 0.35);
  tone(880, 0.28, 0.18, 0.35);
  vibrate([200, 100, 200]);
  flash('#ff1744', 900);
}

// 読めたがJANとして不正（チェックデジット不一致など）：ブザー音・灰色フラッシュ
export function scanError() {
  tone(220, 0, 0.3, 0.3);
  vibrate([50, 50, 50]);
  flash('#757575', 300);
}
