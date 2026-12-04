// app.js — 端末PWAの画面と操作
import { startupCheck } from './guard.js';
import { loadMaster, getMasterInfo, replaceMaster, isExpired } from './master.js';
import { readBook, sheetNames, scanColumns, extractJans } from './import.js';
import * as W from './work.js';
import { startAutoFlush, flush, listOutbox, terminalLogin, terminalLogout, loginState, setSender, loadDeviceId, getDeviceId, buildPayload } from './outbox.js';
import { loadSavedKey, saveKeyFromPassphrase } from './crypto.js';
import * as S from './scanner.js';
import { unlockAudio, scanOk, scanExpired, scanError } from './feedback.js';
import { normalizeJan } from './jan.js';
import { buildSheetPdf, sheetTitle } from './pdf-layout.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const DEMO = new URLSearchParams(location.search).has('demo');
const LIBS = {
  jspdf: 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js',
  xlsx: 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js',
};

// ---------- 共通部品 ----------
function show(name) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('on', s.id === 's-' + name));
  if (name !== 'work') S.stopScanner();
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

// ---------- 作業開始画面 ----------
async function renderStart() {
  const info = await getMasterInfo();
  if (info.empty) {
    $('masterInfo').innerHTML = '<b style="color:var(--red)">未読込です。</b>「設定」からWi-Fi圏内で読み込んでください。';
  } else {
    $('masterInfo').innerHTML = `${info.count.toLocaleString()}件（${esc(info.fileName)}）<br>読込：${fmtDate(info.loadedAt)}` +
      (info.stale ? `<br><b style="color:#b06000">${info.ageDays}日前のリストです。最新か確認してください。</b>` : '');
  }
  const last = await W.getLastHeader();
  for (const [id, k] of [['fStaff', 'staffNo'], ['fDpt', 'dpt'], ['fGondola', 'gondola'], ['fShelf', 'shelf']]) {
    if (!$(id).value) $(id).value = last[k] || '';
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
}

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
$('againBtn').onclick = () => { S.allowSameAgain(); S.resume(); toast('同じ商品をもう一度読めます'); };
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
  $('xStaff').value = h.staffNo; $('xDpt').value = h.dpt; $('xGondola').value = h.gondola; $('xShelf').value = h.shelf; $('xErr').textContent = '';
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
  $('obList').innerHTML = list.map((r) => `<tr>
    <td><span class="badge ${r.state}">${label[r.state]}</span></td>
    <td>${fmtDate(r.queuedAt)}<br><span class="muted">G${esc(r.sheet.gondola || '-')} 棚${esc(r.sheet.shelf || '-')}・${r.sheet.itemCount}品目</span>${r.lastError && r.state !== 'sent' ? `<br><span style="color:var(--red);font-size:12px">${esc(r.lastError)}</span>` : ''}</td>
    <td style="text-align:right"><button data-pdf="${esc(r.sheetId)}" style="padding:6px 10px;font-size:12px">PDF</button></td></tr>`).join('') ||
    '<tr><td class="muted">まだありません</td></tr>';
  $('obNet').textContent = navigator.onLine ? 'オンライン' : 'オフライン（電波が戻ったら自動で送ります）';
}
$('obList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-pdf]'); if (!b) return;
  const rec = (await listOutbox()).find((r) => r.sheetId === b.dataset.pdf);
  if (rec) openPdf(rec.sheet);
});
$('toOutbox').onclick = () => { show('outbox'); renderOutbox(); };
$('obBack').onclick = () => renderStart();
$('obSend').onclick = async () => {
  if (!navigator.onLine) { toast('オフラインです。Wi-Fi圏内で送信してください'); return; }
  const r = await flush();
  toast(r.skipped ? '送信中です' : `送信 ${r.sent}件` + (r.failed ? `／失敗 ${r.failed}件` : '') + (r.rejected ? `／要確認 ${r.rejected}件` : ''));
  renderOutbox();
};

window.addEventListener('outbox-changed', () => { updateObCount(); if (current === 'outbox') renderOutbox(); refreshDone(); });
window.addEventListener('online', () => { if (current === 'outbox') renderOutbox(); });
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
}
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
  await replaceMaster(res.jans, bookName);
  const st = res.stats;
  let msg = `取り込みました：${st.ok.toLocaleString()}件\n（全${st.total}行／重複 ${st.duplicate}／空欄 ${st.blank}／除外 ${st.skipped}）`;
  if (res.skipped.length) msg += '\n\n除外した行：\n' + res.skipped.slice(0, 20).map((s) => `${s.row}行目：${s.value}（${s.reason}）`).join('\n') + (res.skipped.length > 20 ? '\n…' : '');
  $('mResult').textContent = msg;
  $('mPick').style.display = 'none'; $('mFile').value = '';
  toast('期限切れリストを更新しました');
};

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
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'VERSION') appVersion = e.data.version; });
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
  // デモ：暗号化まで実際に行い、送信だけ模擬する
  if (DEMO) setSender({ send: async (sheet) => { await buildPayload(sheet); await new Promise((r) => setTimeout(r, 600)); } });
  await loadDeviceId();
  await loadMaster();
  setupSW();
  startAutoFlush();
  if (!DEMO && !(await loginState().catch(() => null))) {
    $('startWarn').insertAdjacentHTML('beforeend', '<div class="warn">端末ログインがまだです。「設定」からWi-Fi圏内でログインしてください（作業はできます。送信はログイン後）。</div>');
  }
  if (!(await loadSavedKey())) {
    $('startWarn').insertAdjacentHTML('beforeend', '<div class="warn">暗号キーが未設定です。「設定」で合言葉を入れてください（作業はできます。送信は設定後）。</div>');
  }
  const w = await W.resumeWork();
  if (w) { toast('作業中の棚を再開しました', 2500); enterWork(); }
  else renderStart();
})();
