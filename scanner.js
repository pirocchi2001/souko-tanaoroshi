// scanner.js — カメラでJAN-13を読み取る
//
// ・Android Chrome は端末内蔵の読取機能、iPhone は同梱の読取部品（zxing-wasm）を使用
// ・画面中央の横帯だけを読む → 隣の商品のバーコードを拾いにくい
// ・同じコードを2回連続で読めたら確定 → 一瞬の誤読を防ぐ
// ・確定したら自動で一時停止（数量入力後に resume() で再開）
//
// HTML側： <video id="cam" playsinline muted></video> と、中央の読取枠の表示

import { normalizeJan } from './jan.js';

const SCAN_INTERVAL_MS = 120;
const CONFIRM_FRAMES = 2;
const GONE_FRAMES = 4;   // 直前に確定したコードが、この回数続けて見えなくなるまで再確定しない
const ROI = { x: 0.08, y: 0.35, w: 0.84, h: 0.30 }; // 読取範囲（映像に対する割合）

let detector = null;
let video = null;
let stream = null;
let timer = null;
let paused = false;
let onDetect = null;
let lastCode = '';
let sameCount = 0;
let lastConfirmed = '';  // 直前に確定したコード（数量入力後もカメラに映ったままの二重カウント防止）
let goneCount = 0;
const canvas = document.createElement('canvas');
const c2d = canvas.getContext('2d', { willReadFrequently: true });

let zxingReady = false;
async function createDetector(formats = ['ean_13', 'upc_a']) {
  if ('BarcodeDetector' in window) {
    try {
      const supported = await window.BarcodeDetector.getSupportedFormats();
      if (supported.includes(formats[0])) return new window.BarcodeDetector({ formats });
    } catch (e) { /* 内蔵が使えなければ同梱部品へ */ }
  }
  // 同梱部品（lib/barcode-detector.js を <script> で先に読み込んでおく）
  const api = window.BarcodeDetectionAPI;
  if (!api) throw new Error('バーコード読取部品が読み込まれていません');
  if (!zxingReady) {
    api.prepareZXingModule({
      overrides: { locateFile: (path, prefix) => (path.endsWith('.wasm') ? new URL('./lib/zxing_reader.wasm', location.href).href : prefix + path) },
      fireImmediately: true,
    });
    zxingReady = true;
  }
  return new api.BarcodeDetector({ formats });
}

// ---- 初期設定用のQRコードを読む（設定画面から。棚卸しの読取とは別のカメラ・別の読取部品） ----
// accept(text) が true を返したコードで確定。戻り値 { result: Promise<string>, stop() }
export function scanQr(videoEl, accept) {
  let qrStream = null, qrTimer = null, stopped = false, rejectFn = null;
  const stop = () => {
    stopped = true; clearTimeout(qrTimer);
    if (qrStream) qrStream.getTracks().forEach((t) => t.stop());
    qrStream = null; videoEl.srcObject = null;
    if (rejectFn) rejectFn(Object.assign(new Error('中止しました'), { code: 'aborted' }));
  };
  const result = new Promise(async (resolve, reject) => {
    rejectFn = reject;
    try {
      const det = await createDetector(['qr_code']);
      qrStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      if (stopped) { qrStream.getTracks().forEach((t) => t.stop()); return; }
      videoEl.srcObject = qrStream; videoEl.setAttribute('playsinline', ''); videoEl.muted = true;
      await videoEl.play();
      const cv = document.createElement('canvas'); const cx = cv.getContext('2d', { willReadFrequently: true });
      const tick = async () => {
        if (stopped) return;
        try {
          if (videoEl.readyState >= 2 && videoEl.videoWidth) {
            cv.width = videoEl.videoWidth; cv.height = videoEl.videoHeight;
            cx.drawImage(videoEl, 0, 0);
            const codes = await det.detect(cv);
            cx.clearRect(0, 0, cv.width, cv.height); // 読んだ画像を残さない
            const hit = codes.map((c) => c.rawValue).find((v) => accept(v));
            if (hit && !stopped) { rejectFn = null; stop(); resolve(hit); return; }
          }
        } catch (e) { /* 1フレームの失敗は無視 */ }
        qrTimer = setTimeout(tick, 200);
      };
      tick();
    } catch (e) { rejectFn = null; stop(); reject(e); }
  });
  return { result, stop };
}

// 開始。handler(result) は { ok:true, jan } または { ok:false, raw, reason } を受け取る
export async function startScanner(videoEl, handler) {
  video = videoEl;
  onDetect = handler;
  detector = detector || (await createDetector());
  await openCamera();
  document.addEventListener('visibilitychange', onVisibility);
  paused = false;
  loop();
}

async function openCamera() {
  if (stream) return;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  video.muted = true;
  await video.play();
  // 連続オートフォーカス（対応端末のみ）
  const track = stream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  if (caps.focusMode && caps.focusMode.includes('continuous')) {
    track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
  }
}

function closeCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}

// アプリが裏に回ったらカメラを止め、戻ったら再開（iPhoneはカメラが止まったままになることがあるため）
async function onVisibility() {
  if (document.visibilityState === 'hidden') { clearTimeout(timer); closeCamera(); }
  else if (video) { try { await openCamera(); loop(); } catch (e) { console.warn(e); } }
}

export function pause() { paused = true; sameCount = 0; lastCode = ''; }
export function resume() { paused = false; sameCount = 0; lastCode = ''; }
// 同じ商品をわざと続けて数える場合用（画面の「同じ商品をもう一度」ボタンなど）
export function allowSameAgain() { lastConfirmed = ''; }
export function stopScanner() {
  clearTimeout(timer);
  closeCamera();
  document.removeEventListener('visibilitychange', onVisibility);
}

// ライト（対応端末のみ。iPhoneのブラウザは非対応）
export async function setTorch(on) {
  const track = stream && stream.getVideoTracks()[0];
  if (!track || !track.getCapabilities || !track.getCapabilities().torch) return false;
  await track.applyConstraints({ advanced: [{ torch: on }] });
  return true;
}

function loop() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (!paused && video && video.readyState >= 2) {
      try { await scanFrame(); } catch (e) { /* 1フレームの失敗は無視 */ }
    }
    if (stream) loop();
  }, SCAN_INTERVAL_MS);
}

async function scanFrame() {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;
  const sx = Math.round(vw * ROI.x), sy = Math.round(vh * ROI.y);
  const sw = Math.round(vw * ROI.w), sh = Math.round(vh * ROI.h);
  canvas.width = sw; canvas.height = sh;
  c2d.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
  const codes = await detector.detect(canvas);
  if (paused) return;
  if (!codes.length) {
    sameCount = 0; lastCode = '';
    if (lastConfirmed && ++goneCount >= GONE_FRAMES) lastConfirmed = '';
    return;
  }

  // 読取枠の中に複数写っていたら確定しない（どれか判別できないため）
  const values = [...new Set(codes.map((c) => c.rawValue))];
  if (values.length > 1) { sameCount = 0; lastCode = ''; return; }

  const raw = values[0];
  // 数量入力後もカメラに映ったままの同じコードは無視（一度枠から外すと再び読める）
  if (raw === lastConfirmed) { goneCount = 0; return; }
  if (lastConfirmed) lastConfirmed = ''; // 別のコードが映った＝前の商品から離れた
  if (raw === lastCode) sameCount++; else { lastCode = raw; sameCount = 1; }
  if (sameCount < CONFIRM_FRAMES) return;

  pause(); // 二重読取防止：確定したら止める
  lastConfirmed = raw; goneCount = 0;
  const n = normalizeJan(raw);
  onDetect(n.ok ? { ok: true, jan: n.jan } : { ok: false, raw, reason: n.reason });
}
