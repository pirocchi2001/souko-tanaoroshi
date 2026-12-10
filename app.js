// app.js — 端末PWAの画面と操作
import { startupCheck } from './guard.js';
import { loadMaster, getMasterInfo, replaceMaster, isExpired } from './master.js';
import { readBook, sheetNames, scanColumns, extractJans } from './import.js';
import * as W from './work.js';
import { startAutoFlush, flush, listOutbox, terminalLogin, terminalLogout, loginState, setSender, loadDeviceId, getDeviceId, buildPayload,
  retryRejected, heartbeat, setDeviceInfo, setCloudIO, fetchMasterDocs } from './outbox.js';
import { loadSavedKey, saveKeyFromPassphrase, deriveKey } from './crypto.js';
import { unpackMaster } from './master-sync.js';
import { measureClockSkew, describeSkew, setDemoSkewDays, CLOCK_WARN_MS, CLOCK_MSG } from './clock.js';
import { decodeSetup, isSetupText } from './setup-qr.js';
import { getMeta, setMeta } from './db.js';
import * as S from './scanner.js';
import { unlockAudio, scanOk, scanExpired, scanError } from './feedback.js';
import { normalizeJan } from './jan.js';
import { buildSheetPdf, sheetTitle } from './pdf-layout.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DEMO = new URLSearchParams(location.search).has('demo');
const LIBS = {
  // 同梱版（lib/）。CDNは使わない
  jspdf: './lib/jspdf.umd.min.js',
  xlsx: './lib/xlsx.full.min.js',
};

// ---------- 共通部品 ----------
function show(name) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === 's-' + name));
  if (name !== 'work') S.stopScanner();
  // パスワード欄があると、他の画面の入力中にもブラウザがログイン欄と勘違いして保存パスワードを出すため、
  // 設定画面を開いている間だけ password にする（離れたら入力値も消す）
  document.querySelectorAll('input[data-secret]').forEach((el) => {
    if (name !== 'settings') el.value = '';
    el.type = name === 'settings' ? 'password' : 'text';
  });
  current = name;
}
let current = '';

function toast(msg, ms = 2200) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), ms);
}
const openModal = (id) => $(id).classList.add('on');
const closeModal = (id) => $(id).classList.remove('on');

function confirmBox(title, body, okLabel = 'OK') {
  return new Promise((resolve) => {
    $('cTitle').textContent = title; $('cBody').textContent = body || ''; $('cYes').textContent = okLabel;
    openModal('m-confirm');
    const done = (v) => { closeModal('m-confirm'); $('cYes').onclick = $('cNo').onclick = null; resolve(v); };
    $('cYes').onclick = () => done(true); $('cNo').onclick = () => done(false);
  });
}

const scriptCache = {};
function loadScript(url) {
  return scriptCache[url] ||= new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = url; s.onload = resolve;
    s.onerror = () => { delete scriptCache[url]; reject(new Error('部品を読み込めません（初回はWi-Fi圏内で開いてください）')); };
    document.head.appendChild(s);
  });
}

function fmtDate(ts) { return ts ? new Date(ts).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; }

// ---------- 数字の欄：全角は半角にし、数字以外は入れない ----------
// 変換中（IME）は触らず、確定した時にそろえる。メールアドレスの自動入力は空にする
const toDigits = (v) => { const s = String(v ?? '').normalize('NFKC'); return s.includes('@') ? '' : s.replace(/[^0-9]/g, ''); };
function fixDigits(e) {
  const el = e.target;
  if (!el.matches?.('input[data-num]') || e.isComposing) return;
  const v = toDigits(el.value);
  if (v !== el.value) el.value = v;
}
document.addEventListener('input', fixDigits, true);
document.addEventListener('compositionend', fixDigits, true);

// ---------- 作業開始画面 ----------
async function renderStart() {
  const info = await getMasterInfo();
  if (info.empty) {
    $('masterInfo').innerHTML = '<b style="color:var(--red)">未読込です。</b>Wi-Fi圏内で母艦の初期設定QRを読み取ると、自動で受け取ります。';
  } else {
    $('masterInfo').innerHTML = `${info.count.toLocaleString()}件（${esc(info.fileName)}）<br>${info.source === 'cloud' ? `母艦から受信：${fmtDate(info.loadedAt)}（配信 ${fmtDate(info.publishedAt)}）` : `ファイルから読込：${fmtDate(info.loadedAt)}`}` +
      (info.stale ? `<br><b style="color:#b06000">${info.ageDays}日前のリストです。最新か確認してください。</b>` : '');
  }
  const last = await W.getLastHeader();
  for (const [id, k] of [['fStaff', 'staffNo'], ['fDpt', 'dpt'], ['fGondola', 'gondola'], ['fShelf', 'shelf']]) {
    if (!$(id).value) $(id).value = toDigits(last[k]);
  }
  masterReady = !info.empty;
  updateStartBtn();
  updateObCount();
  show('start');
  if ($('fStaff').value && !$('fShelf').value) setTimeout(() => $('fShelf').focus(), 50);
}
let masterReady = false;

function updateStartBtn() {
  const okStaff = !!$('fStaff').value.trim();
  $('startBtn').disabled = !(okStaff && masterReady);
  $('startHint').textContent = !masterReady ? '期限切れリストを読み込むと開始できます' : !okStaff ? '担当者番号を入力してください' : '';
}
['fStaff', 'fDpt', 'fGondola', 'fShelf'].forEach((id) => $(id).addEventListener('input', updateStartBtn));

$('startBtn').onclick = async () => {
  unlockAudio(); // iPhoneは最初のタップで音を有効化
  try {
    await W.startShelf({ staffNo: $('fStaff').value.trim(), dpt: $('fDpt').value.trim(), gondola: $('fGondola').value.trim(), shelf: $('fShelf').value.trim() });
    lastJan = '';
    enterWork();
  } catch (e) { toast(e.message, 3500); }
};

async function updateObCount() {
  const list = await listOutbox();
  const n = list.filter((r) => r.state !== 'sent').length;
  $('obCount').textContent = n ? `(${n})` : '';
}

// ---------- 作業画面 ----------
function renderWork() {
  const w = W.getWork(); if (!w) return;
  const h = w.header;
  $('hStaff').textContent = h.staffNo; $('hDpt').textContent = h.dpt || '-'; $('hGondola').textContent = h.gondola || '-'; $('hShelf').textContent = h.shelf || '-';
  const items = w.items;
  const exp = items.filter((i) => i.expired).length;
  $('sumItems').textContent = `${items.length}品目`;
  $('sumQty').textContent = `合計 ${items.reduce((a, i) => a + i.qty, 0).toLocaleString()}点`;
  $('sumExp').innerHTML = exp ? `<span class="badge exp">期限切 ${exp}</span>` : '';
  // 新しいものが上
  $('items').innerHTML = items.map((it, i) => ({ it, i })).reverse().map(({ it, i }) =>
    `<div class="it ${it.expired ? 'exp' : ''}"><div class="jan">${esc(it.jan)} ${it.expired ? '<span class="badge exp">期限切</span>' : ''}</div><div class="qty">${it.qty}</div><button data-edit="${i}">訂正</button></div>`).join('') ||
    '<div class="muted" style="padding:24px;text-align:center">バーコードを緑の枠に合わせてください</div>';
  $('completeBtn').disabled = items.length === 0;
  // 「直前の商品をもう一度数える」：最後に数量を確定した商品
  if (!lastJan || !items.some((i) => i.jan === lastJan)) {
    const latest = items.slice().sort((a, b) => (b.updatedAt || b.scannedAt || 0) - (a.updatedAt || a.scannedAt || 0))[0];
    lastJan = latest ? latest.jan : '';
  }
  $('againBtn').disabled = !lastJan;
  $('againJan').textContent = lastJan ? `JAN …${lastJan.slice(-6)}` : 'まだ読んでいません';
}
let lastJan = '';

async function enterWork() {
  show('work');
  renderWork();
  $('camMsg').style.display = 'none';
  try {
    await S.startScanner($('cam'), onDetect);
  } catch (e) {
    $('camMsg').style.display = 'flex';
    $('camMsg').textContent = 'カメラを使えません（' + (e.name === 'NotAllowedError' ? 'カメラの使用が許可されていません。端末の設定で許可してください' : e.message) + '）。「JAN手入力」で続けられます。';
  }
}

function onDetect(r) {
  if (!r.ok) {
    scanError();
    toast(`JANとして読めません（${r.reason}）`);
    setTimeout(() => S.resume(), 1200);
    return;
  }
  if (isExpired(r.jan)) scanExpired(); else scanOk();
  openQty(r.jan);
}

$('items').addEventListener('click', (e) => { const b = e.target.closest('[data-edit]'); if (b) openEdit(+b.dataset.edit); });
// 同じ商品が続けて並んでいる時：読み直さずに数量入力を開く（同じバーコードをもう一度読むこともできる）
$('againBtn').onclick = () => {
  if (!lastJan) return;
  S.pause(); S.allowSameAgain();
  if (isExpired(lastJan)) scanExpired();
  openQty(lastJan);
};
$('manualBtn').onclick = () => { S.pause(); $('manJan').value = ''; $('manErr').textContent = ''; openModal('m-manual'); setTimeout(() => $('manJan').focus(), 50); };
$('manCancel').onclick = () => { closeModal('m-manual'); S.resume(); };
$('manOk').onclick = () => {
  const n = normalizeJan($('manJan').value);
  if (!n.ok) { $('manErr').textContent = 'JANとして正しくありません：' + n.reason; return; }
  closeModal('m-manual');
  if (isExpired(n.jan)) scanExpired(); else scanOk();
  openQty(n.jan);
};

// ---------- 数量入力 ----------
let qJan = '', qVal = '';
function openQty(jan) {
  qJan = jan; qVal = '';
  const row = W.getWork().items.find((i) => i.jan === jan);
  $('qJan').textContent = jan;
  $('qAlert').style.display = isExpired(jan) ? 'block' : 'none';
  $('qMerge').textContent = row ? `登録済み ${row.qty} に加算します` : '';
  drawQty();
  openModal('m-qty');
}
function drawQty() {
  const row = W.getWork().items.find((i) => i.jan === qJan);
  $('qDisp').textContent = qVal || '0';
  if (row) $('qMerge').textContent = `登録済み ${row.qty} ＋ ${qVal || 0} ＝ ${row.qty + (+qVal || 0)}`;
  $('qConfirm').disabled = !(+qVal > 0);
}
document.querySelectorAll('#m-qty [data-k]').forEach((b) => b.onclick = () => {
  const k = b.dataset.k;
  if (k === 'C') qVal = ''; else if (k === 'B') qVal = qVal.slice(0, -1);
  else if (qVal.length < 4) qVal = (qVal + k).replace(/^0+/, '');
  drawQty();
});
document.querySelectorAll('#m-qty [data-q]').forEach((b) => b.onclick = () => { qVal = b.dataset.q; drawQty(); });
$('qCancel').onclick = () => { closeModal('m-qty'); S.resume(); };
$('qConfirm').onclick = async () => {
  const qty = +qVal;
  if (qty >= W.QTY_CONFIRM && !(await confirmBox('数量の確認', `${qty.toLocaleString()} で登録しますか？`, '登録する'))) return;
  try {
    const r = await W.addScan(qJan, qty);
    lastJan = qJan;
    closeModal('m-qty');
    renderWork();
    toast(r.merged ? `${r.before} ＋ ${qty} ＝ ${r.after}` : `＋${qty} 登録しました`, 1500);
    S.resume();
  } catch (e) { toast(e.message, 3000); }
};

// ---------- 訂正 ----------
let eIndex = -1;
function openEdit(i) {
  const it = W.getWork().items[i]; if (!it) return;
  eIndex = i; S.pause();
  $('eJan').value = it.jan; $('eQty').value = it.qty; $('eErr').textContent = '';
  openModal('m-edit');
}
$('eCancel').onclick = () => { closeModal('m-edit'); S.resume(); };
$('eSave').onclick = async () => {
  const n = normalizeJan($('eJan').value);
  if (!n.ok) { $('eErr').textContent = 'JANが正しくありません：' + n.reason; return; }
  const qty = +$('eQty').value;
  try {
    if (qty >= W.QTY_CONFIRM && !(await confirmBox('数量の確認', `${qty.toLocaleString()} で保存しますか？`, '保存する'))) return;
    await W.editItem(eIndex, { jan: n.jan, qty });
    closeModal('m-edit'); renderWork(); S.resume();
    toast(isExpired(n.jan) ? '保存しました（期限切れ商品です）' : '保存しました');
  } catch (e) { $('eErr').textContent = e.message; }
};
$('eDel').onclick = async () => {
  if (!(await confirmBox('この行を削除しますか？', $('eJan').value, '削除する'))) return;
  await W.deleteItem(eIndex); closeModal('m-edit'); renderWork(); S.resume();
};

// ---------- ヘッダー修正・破棄 ----------
$('hEdit').onclick = () => {
  const h = W.getWork().header; S.pause();
  $('xStaff').value = toDigits(h.staffNo); $('xDpt').value = toDigits(h.dpt); $('xGondola').value = toDigits(h.gondola); $('xShelf').value = toDigits(h.shelf); $('xErr').textContent = '';
  openModal('m-header');
};
$('xCancel').onclick = () => { closeModal('m-header'); S.resume(); };
$('xSave').onclick = async () => {
  const patch = { staffNo: $('xStaff').value.trim(), dpt: $('xDpt').value.trim(), gondola: $('xGondola').value.trim(), shelf: $('xShelf').value.trim() };
  if (!patch.staffNo) { $('xErr').textContent = '担当者番号は必須です'; return; }
  await W.updateHeader(patch); closeModal('m-header'); renderWork(); S.resume();
};
$('xDiscard').onclick = async () => {
  const n = W.getWork().items.length;
  if (!(await confirmBox('この棚の作業を破棄しますか？', `スキャン済みの${n}品目が消えます。元に戻せません。`, '破棄する'))) return;
  await W.discardShelf(); closeModal('m-header'); renderStart();
};

// ---------- 完了 ----------
let lastSheet = null, nextHeader = null;
$('completeBtn').onclick = async () => {
  const w = W.getWork();
  const exp = w.items.filter((i) => isExpired(i.jan)).length;
  S.pause();
  const ok = await confirmBox('この棚を完了しますか？',
    `棚 ${w.header.shelf || '-'}（ゴンドラ ${w.header.gondola || '-'}）\n${w.items.length}品目${exp ? `・期限切れ ${exp}件` : ''}\n完了すると送信待ちに入ります。`, '完了して送信');
  if (!ok) { S.resume(); return; }
  try {
    const r = await W.completeShelf();
    lastSheet = r.sheet; nextHeader = r.nextHeader;
    S.stopScanner();
    $('doneTitle').textContent = `棚 ${lastSheet.shelf || '-'} を完了しました`;
    $('doneInfo').textContent = `担当 ${lastSheet.staffNo}／DPT ${lastSheet.dpt || '-'}／ゴンドラ ${lastSheet.gondola || '-'}　${lastSheet.itemCount}品目` + (lastSheet.expiredCount ? `・期限切れ ${lastSheet.expiredCount}` : '');
    setDoneState('pending', navigator.onLine ? '送信しています…' : '電波が戻ったら自動で送ります');
    show('done');
  } catch (e) { toast(e.message, 3500); S.resume(); }
};

async function refreshDone() {
  if (!lastSheet || current !== 'done') return;
  const rec = (await listOutbox()).find((r) => r.sheetId === lastSheet.sheetId);
  if (!rec) return;
  if (rec.state === 'sent') setDoneState('sent', '母艦へ送信しました');
  else if (rec.state === 'rejected') setDoneState('rejected', rec.lastError);
  else setDoneState('pending', rec.lastError ? `未送信（${rec.lastError}）` : (navigator.onLine ? '送信しています…' : '電波が戻ったら自動で送ります'));
}
function setDoneState(st, msg) {
  const b = $('doneState'); b.className = 'badge ' + st;
  b.textContent = { pending: '送信待ち', sent: '送信済み', rejected: '要確認' }[st];
  $('doneMsg').textContent = msg || '';
}
$('nextBtn').onclick = () => {
  if (nextHeader) { $('fStaff').value = nextHeader.staffNo; $('fDpt').value = nextHeader.dpt; $('fGondola').value = nextHeader.gondola; $('fShelf').value = ''; }
  renderStart();
};
$('doneSend').onclick = async () => { await flush(); refreshDone(); };
$('donePdf').onclick = () => lastSheet && openPdf(lastSheet);

async function openPdf(sheet) {
  try {
    await loadScript(LIBS.jspdf);
    const doc = buildSheetPdf(sheet, { jsPDF: window.jspdf.jsPDF });
    const blob = doc.output('blob');
    const file = new File([blob], sheetTitle(sheet) + '.pdf', { type: 'application/pdf' });
    const url = URL.createObjectURL(file);
    const win = window.open(url, '_blank');
    if (!win) { const a = document.createElement('a'); a.href = url; a.download = file.name; a.click(); }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) { toast(e.message, 3500); }
}

// ---------- 送信状況 ----------
async function renderOutbox() {
  const list = (await listOutbox()).reverse();
  const label = { pending: '送信待ち', sent: '送信済み', rejected: '要確認' };
  const sb = 'padding:6px 10px;font-size:12px';
  $('obList').innerHTML = list.map((r) => `<tr>
    <td><span class="badge ${r.state}">${label[r.state]}</span></td>
    <td>${fmtDate(r.queuedAt)}<br><span class="muted">G${esc(r.sheet.gondola || '-')} 棚${esc(r.sheet.shelf || '-')}・${r.sheet.itemCount}品目</span>${r.lastError && r.state !== 'sent' ? `<br><span style="color:var(--red);font-size:12px">${esc(r.lastError)}</span>` : ''}</td>
    <td style="text-align:right;white-space:nowrap">${r.state === 'rejected' ? `<button data-retry="${esc(r.sheetId)}" class="primary" style="${sb};margin-bottom:4px">再送</button><br>` : ''}<button data-pdf="${esc(r.sheetId)}" style="${sb}">PDF</button></td></tr>`).join('') ||
    '<tr><td class="muted">まだありません</td></tr>';
  $('obNet').textContent = navigator.onLine ? 'オンライン' : 'オフライン（電波が戻ったら自動で送ります）';
  const nRej = list.filter((r) => r.state === 'rejected').length;
  $('obRetryAll').style.display = nRej > 1 ? 'block' : 'none';
  $('obRetryAll').textContent = `「要確認」${nRej}件をすべて送信待ちに戻して再送`;
  const clock = list.find((r) => r.state === 'pending' && r.errCode === 'clock');
  $('obWarn').innerHTML = clock ? `<div class="warn clockErr">${esc(clock.lastError)}<br><span style="font-weight:400">端末の「設定」→「日付と時刻」で「自動設定」をオンにしてから、「未送信を今すぐ送信」を押してください。</span></div>` : '';
}
$('obList').addEventListener('click', async (e) => {
  const rb = e.target.closest('[data-retry]');
  if (rb) {
    const ok = await confirmBox('この棚を送り直しますか？', '「送信待ち」に戻して、もう一度送信します。\n母艦で印刷済みの棚は、母艦で「未印刷に戻す」を押してからでないと再び「要確認」になります。', '送信待ちに戻す');
    if (!ok) return;
    await retryRejected(rb.dataset.retry);
    toast(navigator.onLine ? '送信待ちに戻して送信しています' : '送信待ちに戻しました（電波が戻ったら送ります）');
    renderOutbox();
    return;
  }
  const b = e.target.closest('[data-pdf]'); if (!b) return;
  const rec = (await listOutbox()).find((r) => r.sheetId === b.dataset.pdf);
  if (rec) openPdf(rec.sheet);
});
$('obRetryAll').onclick = async () => {
  if (!(await confirmBox('「要確認」をすべて送り直しますか？', 'すべて「送信待ち」に戻して、もう一度送信します。', '送信待ちに戻す'))) return;
  const n = await retryRejected();
  toast(`${n}件を送信待ちに戻しました`);
  renderOutbox();
};
$('toOutbox').onclick = () => { show('outbox'); renderOutbox(); };
$('obBack').onclick = () => renderStart();
$('obSend').onclick = async () => {
  if (!navigator.onLine) { toast('オフラインです。Wi-Fi圏内で送信してください'); return; }
  const r = await flush();
  if (r.clock != null) toast(`${CLOCK_MSG}（端末の時計が${describeSkew(r.clock)}）`, 5000);
  else toast(r.skipped ? '送信中です' : `送信 ${r.sent}件` + (r.failed ? `／失敗 ${r.failed}件` : '') + (r.rejected ? `／要確認 ${r.rejected}件` : ''));
  renderOutbox();
};

window.addEventListener('outbox-changed', () => { updateObCount(); if (current === 'outbox') renderOutbox(); refreshDone(); });
window.addEventListener('online', () => { if (current === 'outbox') renderOutbox(); syncMaster(); checkClock(); });
window.addEventListener('offline', () => { if (current === 'outbox') renderOutbox(); });

// ---------- 設定 ----------
$('toSettings').onclick = async () => { show('settings'); renderSettings(); };
$('setBack').onclick = () => renderStart();

async function renderSettings() {
  const who = DEMO ? 'デモモード（送信は模擬）' : await loginState();
  $('loginState').textContent = who ? `ログイン中：${who}` : '未ログイン（Wi-Fi圏内で1回ログインしてください）';
  $('loginForm').style.display = who ? 'none' : 'block';
  $('logoutBtn').style.display = who && !DEMO ? 'block' : 'none';
  const info = await getMasterInfo();
  if (!$('mResult').dataset.keep) $('mResult').textContent = info.empty ? '未読込' : `現在：${info.count.toLocaleString()}件（${info.fileName}・${fmtDate(info.loadedAt)}）`;
  const k = await loadSavedKey();
  $('keyState').innerHTML = k ? `設定済み（照合用の識別子：<b>${esc(k.kid.slice(0, 6))}</b>。母艦と同じなら一致）` : '<b style="color:var(--red)">未設定です。設定するまで送信できません。</b>';
  $('devInfo').textContent = `端末ID：${getDeviceId().slice(0, 8)}…　画面の版：${appVersion}`;
  $('devName').value = deviceName;
  const st = await getMeta('masterSync', null);
  $('mCloud').innerHTML = (info.source === 'cloud' ? `使用中：<b>母艦から受信したリスト</b>（${fmtDate(info.loadedAt)}）` : info.empty ? '使用中：なし' : '使用中：<b>ファイルから読み込んだリスト</b>') +
    (st ? `<br>最後の確認：${fmtDate(st.at)}　${esc(st.msg)}` : '');
  // 初期設定が済んでいれば、QRの案内は小さく
  $('qrSetupBtn').classList.toggle('primary', !(who && k));
}
let deviceName = '';
$('devName').onchange = async () => {
  deviceName = $('devName').value.trim().slice(0, 20);
  await setMeta('deviceName', deviceName);
  setDeviceInfo({ name: deviceName });
  heartbeat(true).catch(() => {});
  toast('端末の番号を保存しました');
};
$('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  try { await terminalLogin($('lEmail').value.trim(), $('lPass').value); toast('ログインしました'); $('lPass').value = ''; renderSettings(); flush(); }
  catch (err) { toast('ログインできませんでした（' + (err.code || err.message) + '）', 4000); }
};
$('logoutBtn').onclick = async () => {
  if (!(await confirmBox('ログアウトしますか？', 'ログアウトすると、再ログインするまで送信できません。', 'ログアウト'))) return;
  await terminalLogout(); renderSettings();
};

$('kSave').onclick = async () => {
  const a = $('kPass').value, b = $('kPass2').value;
  if (a !== b) { toast('2回の入力が一致しません'); return; }
  const had = await loadSavedKey();
  if (had && !(await confirmBox('暗号キーを変更しますか？', '未送信のデータは新しいキーで送られます。母艦のキーも同じものに変えてください。', '変更する'))) return;
  $('kSave').disabled = true; $('kSave').textContent = '設定中…';
  try { await saveKeyFromPassphrase(a); $('kPass').value = $('kPass2').value = ''; toast('暗号キーを設定しました'); flush(); }
  catch (e) { toast(e.message, 3500); }
  finally { $('kSave').disabled = false; $('kSave').textContent = 'この合言葉を設定'; renderSettings(); }
};

let book = null, bookName = '';
$('mFile').onchange = async () => {
  const f = $('mFile').files[0]; if (!f) return;
  $('mResult').dataset.keep = '1';
  $('mResult').textContent = '読み込み中…';
  try {
    await loadScript(LIBS.xlsx);
    book = await readBook(f); bookName = f.name;
    const names = sheetNames(book);
    $('mSheet').innerHTML = names.map((n) => `<option>${esc(n)}</option>`).join('');
    $('mSheetWrap').style.display = names.length > 1 ? 'block' : 'none';
    fillColumns();
    $('mPick').style.display = 'block';
    $('mResult').textContent = 'JANが入っている列を確認して「取り込む」を押してください';
  } catch (e) { $('mResult').textContent = '読めませんでした：' + e.message; }
};
$('mSheet').onchange = fillColumns;
function fillColumns() {
  const { columns, suggested } = scanColumns(book, $('mSheet').value);
  $('mCol').innerHTML = columns.map((c) => `<option value="${c.index}" ${c.index === suggested ? 'selected' : ''}>${c.label}（有効JAN ${c.count.toLocaleString()}件）</option>`).join('');
}
$('mImport').onclick = async () => {
  const res = extractJans(book, +$('mCol').value, $('mSheet').value);
  if (!res.jans.length) { $('mResult').textContent = 'この列には有効なJANがありません。列を選び直してください。'; return; }
  const ok = await confirmBox('期限切れリストを入れ替えますか？', `${res.jans.length.toLocaleString()}件で、今のリストを置き換えます。`, '入れ替える');
  if (!ok) return;
  await replaceMaster(res.jans, bookName, { source: 'file' });
  const st = res.stats;
  let msg = `取り込みました：${st.ok.toLocaleString()}件\n（全${st.total}行／重複 ${st.duplicate}／空欄 ${st.blank}／除外 ${st.skipped}）`;
  if (res.skipped.length) msg += '\n\n除外した行：\n' + res.skipped.slice(0, 20).map((s) => `${s.row}行目：${s.value}（${s.reason}）`).join('\n') + (res.skipped.length > 20 ? '\n…' : '');
  $('mResult').textContent = msg;
  $('mPick').style.display = 'none'; $('mFile').value = '';
  toast('期限切れリストを更新しました');
};

// ---------- 期限切れリストの受け取り（母艦が暗号化して配信したもの） ----------
// 起動時・電波が戻った時・設定画面のボタンで実行。版（rev）が前回と同じなら何もしない
let syncing = false;
async function syncMaster({ manual = false } = {}) {
  if (syncing) return;
  syncing = true;
  const note = async (msg, ok) => { await setMeta('masterSync', { at: Date.now(), msg, ok }); if (current === 'settings') renderSettings(); };
  try {
    const k = await loadSavedKey();
    if (!k) { if (manual) toast('先に暗号キー（合言葉）を設定してください'); return; }
    const r = await fetchMasterDocs();
    if (r.skipped) { if (manual) toast(navigator.onLine ? '端末ログインがまだです' : 'オフラインです'); return; }
    if (!r.meta) { await note('母艦からの配信はまだありません', true); if (manual) toast('母艦からの配信はまだありません'); return; }
    const info = await getMasterInfo();
    if (info.source === 'cloud' && info.rev === r.meta.rev) { await note('最新です', true); if (manual) toast('最新のリストです'); return; }
    const m = await unpackMaster(k, r.meta, r.getPart);
    await replaceMaster(m.jans, m.fileName || '母艦から配信', { source: 'cloud', rev: m.rev, publishedAt: m.publishedAt });
    await note(`受け取りました（${m.count.toLocaleString()}件）`, true);
    toast(`期限切れリストを母艦から受け取りました（${m.count.toLocaleString()}件）`, 3000);
    if (current === 'start') renderStart();
    else if (current === 'work') renderWork();
  } catch (e) {
    const msg = e.code === 'wrong-key' ? '母艦の合言葉と違うため読めません（暗号キーを確認）' : e.code === 'incomplete' ? e.message : '受け取れませんでした（' + (e.code || e.message) + '）';
    await note(msg, false);
    if (manual || e.code === 'wrong-key') toast(msg, 4000);
  } finally { syncing = false; }
}
$('mSync').onclick = () => syncMaster({ manual: true });

// ---------- 端末の時計ずれ ----------
async function checkClock() {
  const skew = await measureClockSkew();
  const el = $('clockWarn');
  if (skew == null || Math.abs(skew) < CLOCK_WARN_MS) { if (el) el.remove(); return skew; }
  const html = `${CLOCK_MSG}。端末の時計が${describeSkew(skew)}。\n「設定」→「日付と時刻」で自動設定をオンにしてください（5日以上ずれると送信できません）。`;
  if (el) el.textContent = html;
  else $('startWarn').insertAdjacentHTML('afterbegin', `<div class="warn clockErr" id="clockWarn">${esc(html)}</div>`);
  return skew;
}

// ---------- QRで初期設定（母艦の「端末の初期設定」に出るQR） ----------
// 未設定の端末は、作業開始画面から直接QRを読めるようにする（設定画面に入らなくてよい）
async function showSetupPrompt() {
  const needLogin = !DEMO && !(await loginState().catch(() => null));
  const needKey = !(await loadSavedKey());
  $('setupWarn')?.remove();
  if (!needLogin && !needKey) return;
  $('startWarn').insertAdjacentHTML('beforeend', '<div class="warn" id="setupWarn">この端末は初期設定がまだです（作業はできます。送信は設定後）。Wi-Fi圏内で、母艦の「端末の初期設定」に出るQRを読み取ってください。<button class="primary" id="startQrBtn" style="width:100%;margin-top:8px">母艦のQRを読み取る</button></div>');
  $('startQrBtn').onclick = () => $('qrSetupBtn').click();
}
let qrScan = null;
$('qrSetupBtn').onclick = async () => {
  if (!navigator.onLine && !DEMO) { toast('Wi-Fi圏内で行ってください（ログインに通信が必要です）', 3500); return; }
  $('qrMsg').textContent = 'QRコードを枠いっぱいに映してください';
  openModal('m-qrscan');
  qrScan = S.scanQr($('qrVideo'), isSetupText);
  let text;
  try { text = await qrScan.result; }
  catch (e) {
    if (e.code !== 'aborted') $('qrMsg').textContent = 'カメラを使えません（' + (e.name === 'NotAllowedError' ? 'カメラの使用が許可されていません' : e.message) + '）';
    return;
  } finally { qrScan = null; }
  closeModal('m-qrscan');
  let cfg;
  try { cfg = decodeSetup(text); } catch (e) { text = null; toast(e.message, 5000); return; }
  text = null;
  await applySetup(cfg);
};
$('qrCancel').onclick = () => { if (qrScan) qrScan.stop(); closeModal('m-qrscan'); };

async function applySetup(cfg) {
  try {
    const had = await loadSavedKey();
    const nk = had ? await deriveKey(cfg.passphrase) : null;
    const change = had && nk.kid !== had.kid;
    const ok = await confirmBox('この端末を設定しますか？',
      `端末ログイン：${DEMO ? '（デモ：省略）' : cfg.email}\n暗号キー：${change ? '今の合言葉から変更します' : had ? '今と同じ合言葉です' : '設定します'}` + (cfg.name ? `\n端末の番号：${cfg.name}` : ''), '設定する');
    if (!ok) return;
    toast('設定しています…', 8000);
    if (!DEMO) {
      if (await loginState()) await terminalLogout();
      await terminalLogin(cfg.email, cfg.password); // パスワードはここで使うだけ。保存しない
    }
    await saveKeyFromPassphrase(cfg.passphrase);   // 合言葉からは鍵だけを作って保存（合言葉自体は保存しない）
    if (cfg.name) { deviceName = cfg.name; await setMeta('deviceName', deviceName); setDeviceInfo({ name: deviceName }); }
    await showSetupPrompt();
    toast('初期設定が完了しました', 3000);
    flush();
    await syncMaster();
    heartbeat(true).catch(() => {});
  } catch (e) {
    toast('設定できませんでした（' + (e.code || e.message) + '）。母艦でQRを出し直してください', 5000);
  } finally {
    cfg.password = cfg.passphrase = cfg.email = '';
    if (current === 'settings') renderSettings();
  }
}

// ---------- 新しい版の適用（作業中は出さない） ----------
let appVersion = '-';
let waitingWorker = null;
function maybeShowUpdate() { $('updateBar').classList.toggle('on', !!waitingWorker && !W.getWork()); }
$('updateBtn').onclick = () => { if (waitingWorker) waitingWorker.postMessage('SKIP_WAITING'); };
async function setupSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js');
    const watch = (wk) => wk && wk.addEventListener('statechange', () => {
      if (wk.state === 'installed' && navigator.serviceWorker.controller) { waitingWorker = wk; maybeShowUpdate(); }
    });
    if (reg.waiting && navigator.serviceWorker.controller) waitingWorker = reg.waiting;
    reg.addEventListener('updatefound', () => watch(reg.installing));
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading) { reloading = true; location.reload(); } });
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'VERSION') { appVersion = e.data.version; setDeviceInfo({ appVersion }); heartbeat().catch(() => {}); } });
    navigator.serviceWorker.controller?.postMessage('GET_VERSION');
    maybeShowUpdate();
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
  } catch (e) { console.warn('SW登録失敗', e); }
}
// 開始画面に戻るたびに更新の有無を確認
const _renderStart = renderStart;
renderStart = async () => { await _renderStart(); maybeShowUpdate(); };

// ---------- 起動 ----------
(async () => {
  const chk = await startupCheck();
  if (chk.block) {
    $('blockedMsg').textContent = chk.issues.find((i) => i.level === 'block').msg;
    show('blocked');
    return;
  }
  $('startWarn').innerHTML = chk.issues.filter((i) => i.level === 'warn').map((i) => `<div class="warn">${esc(i.msg)}</div>`).join('');
  if (DEMO) setupDemo();
  await loadDeviceId();
  deviceName = await getMeta('deviceName', '');
  setDeviceInfo({ name: deviceName });
  await loadMaster();
  setupSW();
  startAutoFlush();
  await showSetupPrompt();
  checkClock();
  syncMaster();
  const w = await W.resumeWork();
  if (w) { toast('作業中の棚を再開しました', 2500); enterWork(); }
  else renderStart();
})();


// ---------- デモ（?demo）：クラウドの代わりにこのブラウザ内で模擬する ----------
// ・送信：暗号化まで実際に行い、送るだけ模擬。棚No「999」は1回目だけ「要確認」になる（再送ボタンの確認用）
// ・期限切れリスト：母艦デモ（mother.html?demo、同じブラウザ）が配信したものを受け取る
// ・端末の状況：母艦デモの「棚の進捗」→「端末の状況」に表示される
// ・?demo&clock=7 で「端末の時計が7日進んでいる」状態を模擬（送信が時計ずれのエラーになる）
function setupDemo() {
  const p = new URLSearchParams(location.search);
  const skewDays = p.has('clock') ? parseFloat(p.get('clock')) : NaN;
  setDemoSkewDays(Number.isFinite(skewDays) ? skewDays : null);
  const rejectedOnce = new Set();
  setSender({ send: async (sheet) => {
    await buildPayload(sheet);
    await new Promise((r) => setTimeout(r, 600));
    if (Number.isFinite(skewDays) && Math.abs(skewDays) >= 5) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
    if (sheet.shelf === '999' && !rejectedOnce.has(sheet.sheetId)) { rejectedOnce.add(sheet.sheetId); throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); }
  } });
  const load = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) { return {}; } };
  setCloudIO({
    async putDevice(id, data) {
      const all = load('tanaoroshi-demo-devices');
      all[id] = { ...data, deviceTime: data.deviceTime.toMillis() + (Number.isFinite(skewDays) ? skewDays * 86400000 : 0), lastSeen: Date.now() };
      localStorage.setItem('tanaoroshi-demo-devices', JSON.stringify(all));
    },
    async getMaster(id) { return load('tanaoroshi-demo-masters')[id] || null; },
  });
  // 同じブラウザの母艦デモが配信したら、すぐ受け取る
  window.addEventListener('storage', (e) => { if (e.key === 'tanaoroshi-demo-masters') syncMaster(); });
}
