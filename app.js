import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getDatabase,
  ref,
  onValue,
  onChildAdded,
  onChildRemoved,
  set,
  update,
  remove,
  query,
  limitToLast
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

// ==========================================
// 1. KONFIGURASI FIREBASE
// ==========================================
const firebaseConfig = {
  databaseURL: 'https://hpp-bolu-default-rtdb.asia-southeast1.firebasedatabase.app'
};

let db = null;

// ==========================================
// 2. STATE APLIKASI & CACHE LOKAL
// ==========================================
const KEYPAD_ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];
const STORAGE_DEVICES_KEY = 'tempomix_devices_cache_v2';
const STORAGE_SLOTS_KEY   = 'tempomix_global_slots_v3';
const STORAGE_ACTIVE_KEY  = 'tempomix_active_dev_v2';
const OFFLINE_TIMEOUT_MS  = 8000;

function createDefaultSlots() {
  return [
    { id: 0, name: 'Aduk Cepat',    s1: 180, s2: 0,    s3: 0,   enabled: false, pinned: false },
    { id: 1, name: 'Adonan Utama',  s1: 30,  s2: 600,  s3: 300, enabled: true,  pinned: true  },
    { id: 2, name: 'Adonan Berat',  s1: 60,  s2: 900,  s3: 300, enabled: true,  pinned: true  },
    { id: 3, name: 'Bolu Standar',  s1: 60,  s2: 300,  s3: 120, enabled: true,  pinned: true  },
    { id: 4, name: 'Krim / Butter', s1: 60,  s2: 600,  s3: 180, enabled: false, pinned: false },
    { id: 5, name: 'Slot 5',        s1: 120, s2: 600,  s3: 300, enabled: false, pinned: false },
    { id: 6, name: 'Slot 6',        s1: 120, s2: 900,  s3: 300, enabled: false, pinned: false },
    { id: 7, name: 'Slot 7',        s1: 180, s2: 900,  s3: 300, enabled: false, pinned: false },
    { id: 8, name: 'Slot 8',        s1: 300, s2: 1200, s3: 300, enabled: false, pinned: false },
    { id: 9, name: 'Slot 9',        s1: 300, s2: 1800, s3: 600, enabled: false, pinned: false }
  ];
}

function createEmptyState() {
  return {
    online: false,
    lastSeenMs: 0,
    lastSyncText: '--:--:--',
    state: 'IDLE',
    activeSlot: 1,
    currentStage: 0,
    stageRemaining: 0,
    totalRemaining: 0,
    totalDuration: 0,
    relayOn: false,
    batchCount: 0,
    rssi: null,
    ip: '--',
    uptimeSec: 0,
    clockText: '-- --:--'
  };
}

function loadCachedJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

let devicesMap = loadCachedJson(STORAGE_DEVICES_KEY, {
  esp32_1: { id: 'esp32_1', name: 'TempoMix-01' }
});
if (!devicesMap || typeof devicesMap !== 'object' || Object.keys(devicesMap).length === 0) {
  devicesMap = { esp32_1: { id: 'esp32_1', name: 'TempoMix-01' } };
}

let globalSlots = loadCachedJson(STORAGE_SLOTS_KEY, createDefaultSlots());
if (!Array.isArray(globalSlots) || globalSlots.length !== 10) {
  globalSlots = createDefaultSlots();
}

let activeDeviceId = localStorage.getItem(STORAGE_ACTIVE_KEY) || Object.keys(devicesMap)[0] || 'esp32_1';
if (!devicesMap[activeDeviceId]) {
  activeDeviceId = Object.keys(devicesMap)[0];
}

const deviceStates = {};
const prevStates = {};
const deviceUnsubs = new Map();
const cardRefs = new Map();

let historyLogs = [];
let historyUnsub = null;
let historySelectMode = false;
const selectedHistoryKeys = new Set();

let webSoundEnabled = true;
let audioCtx = null;
let needsUiResync = false;

function getDevState(devId) {
  if (!deviceStates[devId]) deviceStates[devId] = createEmptyState();
  return deviceStates[devId];
}

function getDeviceName(devId) {
  return devicesMap[devId]?.name || devId;
}

function getOrderedActiveSlots() {
  return KEYPAD_ORDER
    .map(i => globalSlots[i])
    .filter(sl => sl && sl.enabled)
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
}

function saveLocalCache() {
  try {
    const slimDevices = {};
    Object.keys(devicesMap).forEach(id => {
      slimDevices[id] = { id, name: devicesMap[id].name || id };
    });
    localStorage.setItem(STORAGE_DEVICES_KEY, JSON.stringify(slimDevices));
    localStorage.setItem(STORAGE_SLOTS_KEY, JSON.stringify(globalSlots));
    localStorage.setItem(STORAGE_ACTIVE_KEY, activeDeviceId);
  } catch (e) {
    console.warn('Gagal simpan cache lokal:', e);
  }
}

// ==========================================
// 3. REFERENSI DOM
// ==========================================
const dom = {
  // Header & Switcher
  deviceSwitcher: document.getElementById('deviceSwitcher'),
  switcherTrigger: document.getElementById('switcherTrigger'),
  switcherDot: document.getElementById('switcherDot'),
  switcherLabel: document.getElementById('switcherLabel'),
  switcherMenu: document.getElementById('switcherMenu'),
  switcherList: document.getElementById('switcherList'),
  btnQuickAddDevice: document.getElementById('btnQuickAddDevice'),
  connDot: document.getElementById('connDot'),
  connText: document.getElementById('connText'),

  // Monitor Carousel
  btnMuteWeb: document.getElementById('btnMuteWeb'),
  btnCarouselPrev: document.getElementById('btnCarouselPrev'),
  btnCarouselNext: document.getElementById('btnCarouselNext'),
  monitorCarousel: document.getElementById('monitorCarousel'),
  carouselDots: document.getElementById('carouselDots'),

  // Summary Strip & Lower Grid
  statDevName: document.getElementById('statDevName'),
  relayStatus: document.getElementById('relayStatus'),
  batchCount: document.getElementById('batchCount'),
  wifiRssi: document.getElementById('wifiRssi'),
  lastSync: document.getElementById('lastSync'),
  miniHistoryDev: document.getElementById('miniHistoryDev'),
  miniHistoryBody: document.getElementById('miniHistoryBody'),
  miniDevTitle: document.getElementById('miniDevTitle'),
  miniDevIp: document.getElementById('miniDevIp'),
  miniDevUptime: document.getElementById('miniDevUptime'),

  // Tab Slots
  slotsGrid: document.getElementById('slotsGrid'),
  btnAddGlobalSlot: document.getElementById('btnAddGlobalSlot'),
  btnSyncAllSlots: document.getElementById('btnSyncAllSlots'),

  // Tab History
  historyDeviceLabel: document.getElementById('historyDeviceLabel'),
  historyTableBody: document.getElementById('historyTableBody'),
  btnExportCsv: document.getElementById('btnExportCsv'),
  btnClearHistory: document.getElementById('btnClearHistory'),
  historyNormalActions: document.getElementById('historyNormalActions'),
  historySelectActions: document.getElementById('historySelectActions'),
  btnDeleteSelected: document.getElementById('btnDeleteSelected'),
  btnDeleteAll: document.getElementById('btnDeleteAll'),
  btnCancelSelect: document.getElementById('btnCancelSelect'),
  thHistoryChk: document.getElementById('thHistoryChk'),
  chkAllHistory: document.getElementById('chkAllHistory'),

  // Tab Device
  btnSyncTime: document.getElementById('btnSyncTime'),
  btnOpenAddDevice: document.getElementById('btnOpenAddDevice'),
  devName: document.getElementById('devName'),
  devIdText: document.getElementById('devIdText'),
  devIp: document.getElementById('devIp'),
  devUptime: document.getElementById('devUptime'),
  fleetGrid: document.getElementById('fleetGrid'),

  // Modals
  modal: document.getElementById('editSlotModal'),
  modalTitle: document.getElementById('modalTitle'),
  editForm: document.getElementById('editSlotForm'),
  editSlotIdx: document.getElementById('editSlotIdx'),
  inputSlotName: document.getElementById('inputSlotName'),
  inputS1: document.getElementById('inputS1'),
  inputS2: document.getElementById('inputS2'),
  inputS3: document.getElementById('inputS3'),
  btnCloseModal: document.getElementById('btnCloseModal'),
  btnCancelModal: document.getElementById('btnCancelModal'),

  addDevModal: document.getElementById('addDeviceModal'),
  addDevForm: document.getElementById('addDeviceForm'),
  inputDevId: document.getElementById('inputDevId'),
  inputDevName: document.getElementById('inputDevName'),
  btnCloseAddDev: document.getElementById('btnCloseAddDev'),
  btnCancelAddDev: document.getElementById('btnCancelAddDev'),

  // Custom Dialog
  dialogModal: document.getElementById('customDialogModal'),
  dialogTitle: document.getElementById('dialogTitle'),
  dialogMessage: document.getElementById('dialogMessage'),
  btnDialogCancel: document.getElementById('btnDialogCancel'),
  btnDialogOk: document.getElementById('btnDialogOk')
};

// ==========================================
// 4. HELPER FORMAT & ZERO-DOM ESCAPE
// ==========================================
const ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, ch => ESCAPE_MAP[ch]);
}

function setText(el, val) {
  if (!el) return;
  const s = String(val);
  if (el.textContent !== s) el.textContent = s;
}

function formatMMSS(sec) {
  const safe = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function parseMMSS(str) {
  const parts = String(str || '00:00').split(':');
  const m = Math.min(99, Math.max(0, parseInt(parts[0], 10) || 0));
  const s = Math.min(59, Math.max(0, parseInt(parts[1], 10) || 0));
  return m * 60 + s;
}

function formatUptime(sec) {
  const safe = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  return `${String(h).padStart(2, '0')}j ${String(m).padStart(2, '0')}m`;
}

function formatEta(remSec) {
  if (!remSec || remSec <= 0) return '--:--';
  const d = new Date(Date.now() + remSec * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function debounce(fn, waitMs) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

// ==========================================
// 5. CUSTOM DIALOG (ALERT & CONFIRM)
// ==========================================
function showDialog({ title, message, okText = 'OK', showCancel = false, danger = false }) {
  return new Promise((resolve) => {
    dom.dialogTitle.textContent = title;
    dom.dialogMessage.textContent = message;
    dom.btnDialogOk.textContent = okText;
    dom.btnDialogOk.classList.toggle('btn-stop', danger);
    dom.btnDialogCancel.hidden = !showCancel;
    dom.dialogModal.hidden = false;

    const cleanup = (result) => {
      dom.dialogModal.hidden = true;
      dom.btnDialogOk.removeEventListener('click', onOk);
      dom.btnDialogCancel.removeEventListener('click', onCancel);
      resolve(result);
    };

    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);

    dom.btnDialogOk.addEventListener('click', onOk);
    dom.btnDialogCancel.addEventListener('click', onCancel);
  });
}

function showAlert(title, message) {
  return showDialog({ title, message, okText: 'MENGERTI', showCancel: false });
}

function showConfirm(title, message, okText = 'YA, LANJUT', danger = false) {
  return showDialog({ title, message, okText, showCancel: true, danger });
}

// ==========================================
// 6. AUDIO & NOTIFIKASI SUARA (CLEANUP AMAN)
// ==========================================
function ensureAudioCtx() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
}

function playNote(freq, durSec, volume = 0.2) {
  if (!webSoundEnabled) return;
  ensureAudioCtx();
  if (!audioCtx) return;

  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = 'sine';
  osc.frequency.value = freq;

  const now = audioCtx.currentTime;
  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + durSec);

  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
  osc.start(now);
  osc.stop(now + durSec);
}

function speakIndonesian(text) {
  if (!webSoundEnabled || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'id-ID';
    u.rate = 1.0;
    window.speechSynthesis.speak(u);
  } catch {}
}

function notifyStageTransition(devId, newState, currentStage) {
  const devName = getDeviceName(devId);
  if (newState === 'AUTO_PAUSE') {
    playNote(660, 0.16, 0.2);
    setTimeout(() => playNote(880, 0.2, 0.2), 180);
    setTimeout(() => speakIndonesian(`${devName}, siklus ${currentStage} selesai. Siap lanjut ke siklus ${currentStage + 1}.`), 420);
  } else if (newState === 'DONE') {
    playNote(587.33, 0.14, 0.22);
    setTimeout(() => playNote(880, 0.14, 0.22), 160);
    setTimeout(() => playNote(1174.66, 0.26, 0.22), 320);
    setTimeout(() => speakIndonesian(`${devName}, proses mixing selesai.`), 620);
  } else if (newState === 'RECOVERY') {
    playNote(440, 0.22, 0.2);
    setTimeout(() => speakIndonesian(`Perhatian, ${devName} mendeteksi listrik padam.`), 280);
  }
}

// ==========================================
// 7. NAVIGASI TAB & SWITCHER
// ==========================================
function switchTab(tabName) {
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('active', p.id === `tab-${tabName}`);
  });
  document.querySelectorAll('.nav-btn, .nav-m-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
}

document.addEventListener('click', (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    switchTab(tabBtn.dataset.tab);
    return;
  }

  const jumpBtn = e.target.closest('[data-jump-tab]');
  if (jumpBtn) {
    switchTab(jumpBtn.dataset.jumpTab);
    return;
  }

  if (!dom.deviceSwitcher.contains(e.target)) {
    dom.switcherMenu.hidden = true;
    dom.switcherTrigger.setAttribute('aria-expanded', 'false');
  }
});

dom.switcherTrigger.addEventListener('click', () => {
  const open = dom.switcherMenu.hidden;
  dom.switcherMenu.hidden = !open;
  dom.switcherTrigger.setAttribute('aria-expanded', String(open));
});

// ==========================================
// 8. MONITOR CAROUSEL (DIRTY-CHECKING + QUICK SLOTS)
// ==========================================
function buildMonitorCarousel() {
  const ids = Object.keys(devicesMap);
  cardRefs.clear();

  dom.monitorCarousel.innerHTML = ids.map(id => {
    const name = escapeHtml(getDeviceName(id));
    return `
      <article class="monitor-card ${id === activeDeviceId ? 'focused' : ''}" data-card-dev="${escapeHtml(id)}">
        <div class="mcard-head">
          <div class="mcard-title">
            <span class="status-dot offline" data-el="dot"></span>
            <span data-el="name">${name}</span>
          </div>
          <span class="mcard-id">${escapeHtml(id)}</span>
        </div>

        <div class="mcard-status-row">
          <span class="state-badge" data-el="badge">OFFLINE</span>
          <span class="clock-pill" data-el="clock">-- --:--</span>
        </div>

        <div class="mcard-timer-row">
          <div class="timer-display" data-el="timer">00:00</div>
          <div class="eta-box">
            <span class="eta-label">EST. SELESAI</span>
            <strong class="eta-val" data-el="eta">--:--</strong>
          </div>
        </div>

        <div class="mcard-meta" data-el="meta">Slot 1 • Total 00:00</div>

        <div>
          <div class="mcard-prog-head">
            <span data-el="progText">Menunggu mulai dari keypad atau web</span>
            <strong data-el="progPct">0%</strong>
          </div>
          <div class="progress-track">
            <div class="progress-fill" data-el="progFill"></div>
          </div>
        </div>

        <div class="cycles-row">
          <div class="cycle-box" data-el="c0">
            <span class="cycle-label">SIKLUS 1</span>
            <strong class="cycle-time" data-el="ct0">00:00</strong>
          </div>
          <div class="cycle-box" data-el="c1">
            <span class="cycle-label">SIKLUS 2</span>
            <strong class="cycle-time" data-el="ct1">00:00</strong>
          </div>
          <div class="cycle-box" data-el="c2">
            <span class="cycle-label">SIKLUS 3</span>
            <strong class="cycle-time" data-el="ct2">00:00</strong>
          </div>
        </div>

        <div class="mcard-qslots-wrap">
          <div class="mcard-qslots-head">
            <span>PILIH CEPAT SLOT</span>
            <span>GESER &rarr;</span>
          </div>
          <div class="mcard-qslots" data-el="qslots"></div>
        </div>

        <div class="action-bar">
          <button type="button" class="btn-action btn-start" data-card-action="start" disabled>START</button>
          <button type="button" class="btn-action btn-pause" data-card-action="pause" disabled>JEDA</button>
          <button type="button" class="btn-action btn-stop" data-card-action="stop" disabled>STOP</button>
        </div>
      </article>
    `;
  }).join('');

  ids.forEach(id => {
    const card = dom.monitorCarousel.querySelector(`[data-card-dev="${CSS.escape(id)}"]`);
    if (!card) return;
    cardRefs.set(id, {
      card,
      dot: card.querySelector('[data-el="dot"]'),
      name: card.querySelector('[data-el="name"]'),
      badge: card.querySelector('[data-el="badge"]'),
      clock: card.querySelector('[data-el="clock"]'),
      timer: card.querySelector('[data-el="timer"]'),
      eta: card.querySelector('[data-el="eta"]'),
      meta: card.querySelector('[data-el="meta"]'),
      progText: card.querySelector('[data-el="progText"]'),
      progPct: card.querySelector('[data-el="progPct"]'),
      progFill: card.querySelector('[data-el="progFill"]'),
      cBoxes: [
        card.querySelector('[data-el="c0"]'),
        card.querySelector('[data-el="c1"]'),
        card.querySelector('[data-el="c2"]')
      ],
      cTimes: [
        card.querySelector('[data-el="ct0"]'),
        card.querySelector('[data-el="ct1"]'),
        card.querySelector('[data-el="ct2"]')
      ],
      qslots: card.querySelector('[data-el="qslots"]'),
      btnStart: card.querySelector('[data-card-action="start"]'),
      btnPause: card.querySelector('[data-card-action="pause"]'),
      btnStop: card.querySelector('[data-card-action="stop"]'),
      cache: {}
    });
  });

  renderAllCardQuickSlots();
  ids.forEach(id => patchMonitorCard(id));
  renderCarouselDots();
}

// Render DOM Quick Slots hanya saat daftar globalSlots berubah (bukan tiap 1.5 detik)
function renderAllCardQuickSlots() {
  const ordered = getOrderedActiveSlots();
  const html = ordered.map(slot => {
    const total = slot.s1 + slot.s2 + slot.s3;
    return `
      <button type="button" class="mqslot-btn" data-qslot="${slot.id}">
        <span class="mqslot-top">
          <span>S${slot.id}</span>
          ${slot.pinned ? '<span class="mqslot-pin">PIN</span>' : ''}
        </span>
        <span class="mqslot-name">${escapeHtml(slot.name)}</span>
        <span class="mqslot-time">${formatMMSS(total)}</span>
      </button>
    `;
  }).join('');

  cardRefs.forEach((r, devId) => {
    if (!r.qslots) return;
    r.qslots.innerHTML = html;
    r.cache.activeQSlot = null;
    syncCardQuickSlotActive(devId);
  });
}

// Cukup pindahkan class .active tanpa rebuild DOM
function syncCardQuickSlotActive(devId) {
  const r = cardRefs.get(devId);
  if (!r || !r.qslots) return;
  const s = getDevState(devId);
  if (r.cache.activeQSlot === s.activeSlot) return;
  r.cache.activeQSlot = s.activeSlot;

  r.qslots.querySelectorAll('.mqslot-btn').forEach(btn => {
    const isAct = Number(btn.dataset.qslot) === s.activeSlot;
    btn.classList.toggle('active', isAct);
    btn.disabled = isAct;
  });
}

function patchMonitorCard(devId) {
  if (document.hidden) {
    needsUiResync = true;
    return;
  }

  const r = cardRefs.get(devId);
  if (!r) return;

  const s = getDevState(devId);
  const c = r.cache;

  const activeList = getOrderedActiveSlots();
  const fallbackSlot = activeList[0] || globalSlots[1];
  const slot = (globalSlots[s.activeSlot] && globalSlots[s.activeSlot].enabled)
    ? globalSlots[s.activeSlot]
    : fallbackSlot;
  const totalSlotSec = slot.s1 + slot.s2 + slot.s3;

  // Dot online/offline
  const dotClass = `status-dot ${s.online ? 'online' : 'offline'}`;
  if (c.dotClass !== dotClass) {
    c.dotClass = dotClass;
    r.dot.className = dotClass;
  }

  // Badge status
  let badgeText = 'OFFLINE';
  let badgeClass = 'state-badge';
  if (s.online) {
    const labelMap = {
      IDLE: 'SIAP',
      RUNNING: `SIKLUS ${s.currentStage + 1}`,
      PAUSED: 'DIJEDA',
      AUTO_PAUSE: 'TUNGGU LANJUT',
      DONE: 'SELESAI',
      RECOVERY: 'LISTRIK PADAM!'
    };
    badgeText = labelMap[s.state] || s.state;
    badgeClass = `state-badge ${s.state.toLowerCase()}`;
  }
  if (c.badgeText !== badgeText) { c.badgeText = badgeText; r.badge.textContent = badgeText; }
  if (c.badgeClass !== badgeClass) { c.badgeClass = badgeClass; r.badge.className = badgeClass; }

  // Jam & Timer
  setText(r.clock, s.clockText || '-- --:--');
  const displaySec = s.state === 'IDLE' ? totalSlotSec : s.stageRemaining;
  setText(r.timer, formatMMSS(displaySec));
  setText(r.eta, s.state === 'RUNNING' ? formatEta(s.totalRemaining) : '--:--');

  // Meta slot
  const metaText = s.activeSlot >= 0
    ? `Slot ${slot.id} (${slot.name}) • Total ${formatMMSS(totalSlotSec)}`
    : `Custom • Total ${formatMMSS(s.totalDuration)}`;
  setText(r.meta, metaText);

  // Progress bar (GPU scaleX)
  const totDur = s.totalDuration || totalSlotSec;
  const pct = (s.state === 'IDLE' || totDur <= 0)
    ? 0
    : (s.state === 'DONE' ? 100 : Math.min(100, Math.max(0, Math.round(((totDur - s.totalRemaining) / totDur) * 100))));

  let progLabel = 'Menunggu mulai dari keypad atau web';
  if (s.state === 'RUNNING') progLabel = `Sedang berjalan (Siklus ${s.currentStage + 1})`;
  else if (s.state === 'PAUSED') progLabel = 'Mixing dijeda sementara';
  else if (s.state === 'AUTO_PAUSE') progLabel = `Siap lanjut ke Siklus ${s.currentStage + 1}`;
  else if (s.state === 'DONE') progLabel = 'Semua siklus telah selesai';
  else if (s.state === 'RECOVERY') progLabel = 'Terdeteksi listrik padam saat proses';

  setText(r.progText, progLabel);
  setText(r.progPct, `${pct}%`);
  if (c.pct !== pct) {
    c.pct = pct;
    r.progFill.style.transform = `scaleX(${pct / 100})`;
  }

  // 3 Kotak Siklus
  const durations = [slot.s1, slot.s2, slot.s3];
  for (let i = 0; i < 3; i++) {
    setText(r.cTimes[i], formatMMSS(durations[i]));
    let boxCls = 'cycle-box';
    if (s.state === 'DONE') boxCls += ' done';
    else if (s.state !== 'IDLE') {
      if (i < s.currentStage) boxCls += ' done';
      else if (i === s.currentStage) boxCls += ' active';
    }
    if (c[`cb${i}`] !== boxCls) {
      c[`cb${i}`] = boxCls;
      r.cBoxes[i].className = boxCls;
    }
  }

  // Tombol Aksi
  const canStart = s.online && (s.state === 'IDLE' || s.state === 'PAUSED' || s.state === 'AUTO_PAUSE' || s.state === 'RECOVERY' || s.state === 'DONE');
  const canPause = s.online && s.state === 'RUNNING';
  const canStop  = s.online && (s.state === 'RUNNING' || s.state === 'PAUSED' || s.state === 'AUTO_PAUSE' || s.state === 'RECOVERY');

  const startLabel = s.state === 'DONE' ? 'MATIKAN ALARM' : (s.state === 'IDLE' ? 'START' : 'LANJUT');
  setText(r.btnStart, startLabel);
  r.btnStart.disabled = !canStart;
  r.btnPause.disabled = !canPause;
  r.btnStop.disabled  = !canStop;

  syncCardQuickSlotActive(devId);
}

// Event Delegation tunggal untuk seluruh Carousel Monitor
dom.monitorCarousel.addEventListener('click', (e) => {
  const card = e.target.closest('[data-card-dev]');
  if (!card) return;
  const devId = card.dataset.cardDev;

  const qslotBtn = e.target.closest('[data-qslot]');
  if (qslotBtn) {
    e.stopPropagation();
    selectSlotOnDevice(devId, Number(qslotBtn.dataset.qslot));
    return;
  }

  const actionBtn = e.target.closest('[data-card-action]');
  if (actionBtn) {
    e.stopPropagation();
    handleDeviceAction(devId, actionBtn.dataset.cardAction);
    return;
  }

  if (devId !== activeDeviceId) {
    selectDevice(devId, false);
  }
});

// Navigasi & Indikator Carousel
function renderCarouselDots() {
  const count = Object.keys(devicesMap).length;
  if (count <= 1) {
    dom.carouselDots.innerHTML = '';
    return;
  }
  dom.carouselDots.innerHTML = Object.keys(devicesMap).map((id, i) => `
    <button type="button" class="carousel-dot ${id === activeDeviceId ? 'active' : ''}" data-dot-idx="${i}" aria-label="Perangkat ${i + 1}"></button>
  `).join('');
}

dom.carouselDots.addEventListener('click', (e) => {
  const dot = e.target.closest('[data-dot-idx]');
  if (!dot) return;
  const idx = Number(dot.dataset.dotIdx);
  const cards = dom.monitorCarousel.querySelectorAll('.monitor-card');
  if (cards[idx]) cards[idx].scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
});

dom.btnCarouselPrev.addEventListener('click', () => {
  dom.monitorCarousel.scrollBy({ left: -dom.monitorCarousel.clientWidth * 0.85, behavior: 'smooth' });
});

dom.btnCarouselNext.addEventListener('click', () => {
  dom.monitorCarousel.scrollBy({ left: dom.monitorCarousel.clientWidth * 0.85, behavior: 'smooth' });
});

dom.monitorCarousel.addEventListener('scroll', debounce(() => {
  const cards = dom.monitorCarousel.querySelectorAll('.monitor-card');
  const scrollLeft = dom.monitorCarousel.scrollLeft;
  let closestIdx = 0;
  let minDiff = Infinity;
  cards.forEach((card, i) => {
    const diff = Math.abs(card.offsetLeft - scrollLeft);
    if (diff < minDiff) { minDiff = diff; closestIdx = i; }
  });
  dom.carouselDots.querySelectorAll('.carousel-dot').forEach((dot, i) => {
    dot.classList.toggle('active', i === closestIdx);
  });
}, 120), { passive: true });

// ==========================================
// 9. SUMMARY STRIP, SWITCHER & FLEET
// ==========================================
function patchFocusedSummary() {
  if (document.hidden) {
    needsUiResync = true;
    return;
  }

  const s = getDevState(activeDeviceId);
  const name = getDeviceName(activeDeviceId);

  setText(dom.switcherLabel, name);
  dom.switcherDot.className = `status-dot ${s.online ? 'online' : 'offline'}`;
  dom.connDot.className = `status-dot ${s.online ? 'online' : 'offline'}`;
  setText(dom.connText, s.online ? 'ONLINE' : 'OFFLINE');

  setText(dom.statDevName, name);
  setText(dom.relayStatus, s.relayOn ? 'ON' : 'OFF');
  setText(dom.batchCount, String(historyLogs.length).padStart(2, '0'));
  setText(dom.wifiRssi, s.online && s.rssi !== null ? `${s.rssi} dBm` : '-- dBm');
  setText(dom.lastSync, s.lastSyncText);

  setText(dom.miniHistoryDev, name);
  setText(dom.miniDevTitle, name);
  setText(dom.miniDevIp, s.online ? s.ip : 'Terputus');
  setText(dom.miniDevUptime, formatUptime(s.uptimeSec));

  setText(dom.historyDeviceLabel, name);
  setText(dom.devName, name);
  setText(dom.devIdText, activeDeviceId);
  setText(dom.devIp, s.online ? s.ip : 'Terputus');
  setText(dom.devUptime, formatUptime(s.uptimeSec));
}

function renderDeviceSwitcherAndFleet() {
  const ids = Object.keys(devicesMap);
  const canDelete = ids.length > 1;

  dom.switcherList.innerHTML = ids.map(id => {
    const s = getDevState(id);
    const isAct = id === activeDeviceId;
    return `
      <button type="button" class="switcher-item ${isAct ? 'active' : ''}" data-pick-dev="${escapeHtml(id)}">
        <span class="switcher-item-left">
          <span class="status-dot ${s.online ? 'online' : 'offline'}"></span>
          <span>${escapeHtml(getDeviceName(id))}</span>
        </span>
        <span>${escapeHtml(id)}</span>
      </button>
    `;
  }).join('');

  dom.fleetGrid.innerHTML = ids.map(id => {
    const s = getDevState(id);
    const isAct = id === activeDeviceId;
    return `
      <div class="fleet-card ${isAct ? 'active' : ''}" data-fleet-dev="${escapeHtml(id)}">
        <div class="fleet-card-top">
          <div class="mcard-title">
            <span class="status-dot ${s.online ? 'online' : 'offline'}"></span>
            <span>${escapeHtml(getDeviceName(id))}</span>
          </div>
          ${isAct ? '<span class="fleet-badge-active">AKTIF</span>' : ''}
        </div>
        <div class="fleet-card-meta">
          ID: ${escapeHtml(id)} &bull; IP: ${escapeHtml(s.online ? s.ip : 'Offline')}
        </div>
        <div class="fleet-card-actions">
          <button type="button" class="slot-del-btn" data-del-dev="${escapeHtml(id)}" ${canDelete ? '' : 'disabled'}>HAPUS</button>
        </div>
      </div>
    `;
  }).join('');
}

// Event Delegation untuk Switcher & Fleet
dom.switcherList.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-pick-dev]');
  if (!btn) return;
  dom.switcherMenu.hidden = true;
  dom.switcherTrigger.setAttribute('aria-expanded', 'false');
  selectDevice(btn.dataset.pickDev, true);
});

dom.fleetGrid.addEventListener('click', (e) => {
  const delBtn = e.target.closest('[data-del-dev]');
  if (delBtn) {
    e.stopPropagation();
    deleteDevice(delBtn.dataset.delDev);
    return;
  }
  const card = e.target.closest('[data-fleet-dev]');
  if (card) selectDevice(card.dataset.fleetDev, true);
});

function selectDevice(devId, scrollCard = false) {
  if (!devicesMap[devId]) return;
  activeDeviceId = devId;
  saveLocalCache();

  cardRefs.forEach((r, id) => {
    r.card.classList.toggle('focused', id === activeDeviceId);
  });

  if (scrollCard) {
    const r = cardRefs.get(devId);
    if (r) r.card.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
  }

  renderDeviceSwitcherAndFleet();
  patchFocusedSummary();
  bindFocusedHistoryListener(devId);
}

// ==========================================
// 10. SLOT MEMORI UMUM + PIN + BROADCAST
// ==========================================
function renderSlots() {
  const orderedActive = KEYPAD_ORDER.map(i => globalSlots[i]).filter(sl => sl && sl.enabled);
  const canDelete = orderedActive.length > 1;

  if (dom.btnAddGlobalSlot) dom.btnAddGlobalSlot.disabled = orderedActive.length >= 10;

  dom.slotsGrid.innerHTML = orderedActive.map(slot => {
    const total = slot.s1 + slot.s2 + slot.s3;
    return `
      <div class="slot-card ${slot.pinned ? 'selected' : ''}">
        <div>
          <div class="slot-card-head">
            <span class="slot-badge">SLOT ${slot.id}</span>
            <button type="button" class="slot-pin-btn ${slot.pinned ? 'pinned' : ''}" data-pin-slot="${slot.id}">
              ${slot.pinned ? 'DIPIN' : 'PIN'}
            </button>
            <span class="slot-total">${formatMMSS(total)}</span>
          </div>
          <p class="slot-name" style="margin-top:8px;">${escapeHtml(slot.name)}</p>
        </div>
        <div class="slot-cycles">
          <span>S1: ${formatMMSS(slot.s1)}</span>
          <span>S2: ${formatMMSS(slot.s2)}</span>
          <span>S3: ${formatMMSS(slot.s3)}</span>
        </div>
        <div class="slot-actions">
          <button type="button" class="slot-edit-btn" data-edit-slot="${slot.id}">EDIT SLOT</button>
          <button type="button" class="slot-del-btn" data-del-slot="${slot.id}" ${canDelete ? '' : 'disabled'}>HAPUS</button>
        </div>
      </div>
    `;
  }).join('');
}

// Event Delegation untuk Grid Slot Memori
dom.slotsGrid.addEventListener('click', (e) => {
  const pinBtn = e.target.closest('[data-pin-slot]');
  if (pinBtn) { togglePinSlot(Number(pinBtn.dataset.pinSlot)); return; }

  const editBtn = e.target.closest('[data-edit-slot]');
  if (editBtn) { openEditModal(Number(editBtn.dataset.editSlot)); return; }

  const delBtn = e.target.closest('[data-del-slot]');
  if (delBtn) { deleteSlot(Number(delBtn.dataset.delSlot)); }
});

async function selectSlotOnDevice(devId, slotId) {
  const chosen = globalSlots[slotId];
  if (!chosen || !chosen.enabled) return;

  const s = getDevState(devId);
  if (s.online && s.state !== 'IDLE') {
    await showAlert('SEDANG BERJALAN', `Tidak bisa mengganti slot saat ${getDeviceName(devId)} sedang ${s.state}.`);
    return;
  }

  s.activeSlot = slotId;
  patchMonitorCard(devId);

  if (!db) return;
  try {
    await update(ref(db, `tempomix/devices/${devId}/commands`), {
      selectSlot: slotId,
      selectSlotAt: Date.now()
    });
  } catch (err) {
    console.error('Gagal kirim selectSlot:', err);
    await showAlert('GAGAL', 'Gagal mengirim pilihan slot ke Firebase.');
  }
}

async function pushGlobalSlotsToFirebase() {
  saveLocalCache();
  if (!db) return;
  try {
    const now = Date.now();
    const updates = { 'tempomix/globalSlots': globalSlots };
    Object.keys(devicesMap).forEach(devId => {
      updates[`tempomix/devices/${devId}/slots`] = globalSlots;
      updates[`tempomix/devices/${devId}/commands/slotsUpdated`] = now;
    });
    await update(ref(db), updates);
  } catch (err) {
    console.error('Gagal sinkron slot global:', err);
    await showAlert('GAGAL', 'Gagal menyinkronkan slot ke Firebase.');
  }
}

async function togglePinSlot(slotId) {
  if (!globalSlots[slotId]) return;
  globalSlots[slotId].pinned = !globalSlots[slotId].pinned;
  saveLocalCache();
  renderSlots();
  renderAllCardQuickSlots();
  await pushGlobalSlotsToFirebase();
}

async function addGlobalSlot() {
  const nextIdx = KEYPAD_ORDER.find(i => !globalSlots[i].enabled);
  if (nextIdx === undefined) {
    await showAlert('SLOT PENUH', 'Maksimal 10 slot memori (sesuai tombol 0-9 keypad).');
    return;
  }
  globalSlots[nextIdx].enabled = true;
  saveLocalCache();
  renderSlots();
  renderAllCardQuickSlots();
  await pushGlobalSlotsToFirebase();
  openEditModal(nextIdx);
}

async function deleteSlot(slotId) {
  if (globalSlots.filter(sl => sl.enabled).length <= 1) {
    await showAlert('TIDAK BISA HAPUS', 'Minimal harus ada 1 slot memori aktif.');
    return;
  }
  const ok = await showConfirm(
    `HAPUS SLOT ${slotId}?`,
    `Slot ${slotId} (${globalSlots[slotId].name}) akan dihapus dari semua perangkat.`,
    'YA, HAPUS',
    true
  );
  if (!ok) return;

  globalSlots[slotId].enabled = false;
  globalSlots[slotId].pinned = false;
  saveLocalCache();
  renderSlots();
  renderAllCardQuickSlots();
  Object.keys(devicesMap).forEach(id => patchMonitorCard(id));
  await pushGlobalSlotsToFirebase();
}

function openEditModal(slotId) {
  const slot = globalSlots[slotId];
  if (!slot) return;
  dom.editSlotIdx.value = slot.id;
  dom.modalTitle.textContent = `Edit Slot ${slot.id}`;
  dom.inputSlotName.value = slot.name;
  dom.inputS1.value = formatMMSS(slot.s1);
  dom.inputS2.value = formatMMSS(slot.s2);
  dom.inputS3.value = formatMMSS(slot.s3);
  dom.modal.hidden = false;
}

function closeEditModal() {
  dom.modal.hidden = true;
}

dom.btnCloseModal.addEventListener('click', closeEditModal);
dom.btnCancelModal.addEventListener('click', closeEditModal);

dom.editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = Number(dom.editSlotIdx.value);
  globalSlots[id] = {
    id,
    name: dom.inputSlotName.value.trim() || `Slot ${id}`,
    s1: parseMMSS(dom.inputS1.value),
    s2: parseMMSS(dom.inputS2.value),
    s3: parseMMSS(dom.inputS3.value),
    enabled: true,
    pinned: Boolean(globalSlots[id]?.pinned)
  };
  saveLocalCache();
  renderSlots();
  renderAllCardQuickSlots();
  Object.keys(devicesMap).forEach(devId => patchMonitorCard(devId));
  closeEditModal();
  await pushGlobalSlotsToFirebase();
});

dom.btnAddGlobalSlot.addEventListener('click', addGlobalSlot);
dom.btnSyncAllSlots.addEventListener('click', async () => {
  await pushGlobalSlotsToFirebase();
  await showAlert('BERHASIL', 'Slot memori berhasil disinkronkan ke semua perangkat ESP32.');
});

// ==========================================
// 11. KONTROL PERANGKAT (START / JEDA / STOP / TAMBAH / HAPUS)
// ==========================================
async function handleDeviceAction(devId, action) {
  if (!db) return;
  const s = getDevState(devId);
  const name = getDeviceName(devId);
  const cmdRef = ref(db, `tempomix/devices/${devId}/commands`);

  if (action === 'start') {
    if (s.state !== 'DONE') {
      const isIdle = s.state === 'IDLE';
      const ok = await showConfirm(
        isIdle ? 'MULAI MIXING?' : 'LANJUTKAN MIXING?',
        isIdle ? `Pastikan area ${name} aman. Mulai proses mixing sekarang?` : `Lanjutkan proses mixing pada ${name}?`,
        isIdle ? 'YA, MULAI' : 'YA, LANJUT'
      );
      if (!ok) return;
    }
    await update(cmdRef, { remoteStart: true, cmdAt: Date.now() });
  } else if (action === 'pause') {
    await update(cmdRef, { remotePause: true, cmdAt: Date.now() });
  } else if (action === 'stop') {
    const ok = await showConfirm(
      `STOP PAKSA ${name}?`,
      `Relay mixer pada ${name} akan langsung dimatikan dan proses dibatalkan.`,
      'YA, STOP PAKSA',
      true
    );
    if (!ok) return;
    await update(cmdRef, { emergencyStop: true, cmdAt: Date.now() });
  }
}

function openAddDeviceModal() {
  dom.inputDevId.value = '';
  dom.inputDevName.value = '';
  dom.addDevModal.hidden = false;
}

function closeAddDeviceModal() {
  dom.addDevModal.hidden = true;
}

dom.btnQuickAddDevice.addEventListener('click', () => {
  dom.switcherMenu.hidden = true;
  openAddDeviceModal();
});
dom.btnOpenAddDevice.addEventListener('click', openAddDeviceModal);
dom.btnCloseAddDev.addEventListener('click', closeAddDeviceModal);
dom.btnCancelAddDev.addEventListener('click', closeAddDeviceModal);

dom.addDevForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const devId = dom.inputDevId.value.trim().toLowerCase();
  const name = dom.inputDevName.value.trim() || devId;
  if (!devId) return;

  devicesMap[devId] = { id: devId, name };
  saveLocalCache();
  closeAddDeviceModal();

  if (db) {
    await set(ref(db, `tempomix/devices/${devId}/meta`), { id: devId, name });
    await set(ref(db, `tempomix/devices/${devId}/slots`), globalSlots);
    await update(ref(db, `tempomix/devices/${devId}/commands`), { slotsUpdated: Date.now() });
  }

  attachDeviceListener(devId);
  buildMonitorCarousel();
  renderDeviceSwitcherAndFleet();
  selectDevice(devId, true);
});

async function deleteDevice(devId) {
  if (Object.keys(devicesMap).length <= 1) {
    await showAlert('TIDAK BISA HAPUS', 'Minimal harus ada 1 perangkat terdaftar.');
    return;
  }
  const name = getDeviceName(devId);
  const ok = await showConfirm(
    `HAPUS ${name}?`,
    `Seluruh data ${name} (${devId}) termasuk riwayatnya akan dihapus dari Firebase.`,
    'YA, HAPUS',
    true
  );
  if (!ok) return;

  if (deviceUnsubs.has(devId)) {
    deviceUnsubs.get(devId)();
    deviceUnsubs.delete(devId);
  }
  delete devicesMap[devId];
  delete deviceStates[devId];
  delete prevStates[devId];

  if (activeDeviceId === devId) {
    activeDeviceId = Object.keys(devicesMap)[0];
  }
  saveLocalCache();

  if (db) {
    await remove(ref(db, `tempomix/devices/${devId}`));
  }

  buildMonitorCarousel();
  renderDeviceSwitcherAndFleet();
  selectDevice(activeDeviceId, false);
}

// ==========================================
// 12. RIWAYAT PRODUKSI + MODE CEKLIS + SINKRON BATCH
// ==========================================
function bindFocusedHistoryListener(devId) {
  if (historyUnsub) {
    historyUnsub();
    historyUnsub = null;
  }
  historyLogs = [];
  historySelectMode = false;
  selectedHistoryKeys.clear();
  renderHistory();

  if (!db) return;
  const histQuery = query(ref(db, `tempomix/devices/${devId}/history`), limitToLast(50));
  historyUnsub = onValue(histQuery, (snap) => {
    const data = snap.val();
    historyLogs = data
      ? Object.entries(data).map(([key, val]) => ({ ...val, _key: key })).reverse()
      : [];
    const validKeys = new Set(historyLogs.map(i => i._key));
    selectedHistoryKeys.forEach(k => { if (!validKeys.has(k)) selectedHistoryKeys.delete(k); });
    if (!historyLogs.length) historySelectMode = false;
    renderHistory();
  });
}

function updateHistorySelectUI() {
  const count = selectedHistoryKeys.size;
  dom.historyNormalActions.hidden = historySelectMode;
  dom.historySelectActions.hidden = !historySelectMode;
  dom.thHistoryChk.hidden = !historySelectMode;

  dom.btnDeleteSelected.textContent = `HAPUS TERPILIH (${count})`;
  dom.btnDeleteSelected.disabled = count === 0;
  dom.chkAllHistory.checked = historyLogs.length > 0 && count === historyLogs.length;
}

function renderHistory() {
  updateHistorySelectUI();
  setText(dom.batchCount, String(historyLogs.length).padStart(2, '0'));

  if (document.hidden) {
    needsUiResync = true;
    return;
  }

  const colSpan = historySelectMode ? 6 : 5;
  if (!historyLogs.length) {
    dom.historyTableBody.innerHTML = `<tr><td colspan="${colSpan}" class="empty-cell">Belum ada riwayat produksi hari ini.</td></tr>`;
  } else {
    dom.historyTableBody.innerHTML = historyLogs.map(item => {
      const checked = selectedHistoryKeys.has(item._key);
      return `
        <tr class="${historySelectMode && checked ? 'row-selected' : ''}" data-hist-row="${escapeHtml(item._key)}">
          ${historySelectMode ? `
            <td class="col-chk">
              <input type="checkbox" class="hist-chk" data-hist-chk="${escapeHtml(item._key)}" ${checked ? 'checked' : ''}>
            </td>
          ` : ''}
          <td>${escapeHtml(item.time || '-')}</td>
          <td>Slot ${item.slot ?? '-'}</td>
          <td>${formatMMSS(item.s1)} / ${formatMMSS(item.s2)} / ${formatMMSS(item.s3)}</td>
          <td>${formatMMSS((item.s1 || 0) + (item.s2 || 0) + (item.s3 || 0))}</td>
          <td>${escapeHtml(item.status || 'SELESAI')}</td>
        </tr>
      `;
    }).join('');
  }

  if (dom.miniHistoryBody) {
    const latestFive = historyLogs.slice(0, 5);
    if (!latestFive.length) {
      dom.miniHistoryBody.innerHTML = `<tr><td colspan="4" class="empty-cell">Belum ada riwayat produksi hari ini.</td></tr>`;
    } else {
      dom.miniHistoryBody.innerHTML = latestFive.map(item => `
        <tr>
          <td>${escapeHtml(item.time || '-')}</td>
          <td>Slot ${item.slot ?? '-'}</td>
          <td>${formatMMSS((item.s1 || 0) + (item.s2 || 0) + (item.s3 || 0))}</td>
          <td>${escapeHtml(item.status || 'SELESAI')}</td>
        </tr>
      `).join('');
    }
  }
}

// Event Delegation untuk Ceklis Riwayat
dom.historyTableBody.addEventListener('change', (e) => {
  const chk = e.target.closest('[data-hist-chk]');
  if (!chk) return;
  const key = chk.dataset.histChk;
  if (chk.checked) selectedHistoryKeys.add(key);
  else selectedHistoryKeys.delete(key);
  chk.closest('tr')?.classList.toggle('row-selected', chk.checked);
  updateHistorySelectUI();
});

dom.btnExportCsv.addEventListener('click', () => {
  if (!historyLogs.length) {
    showAlert('DATA KOSONG', 'Belum ada riwayat produksi untuk diexport.');
    return;
  }
  const rows = [['Waktu Selesai', 'Slot', 'S1', 'S2', 'S3', 'Total', 'Status']];
  historyLogs.forEach(item => {
    const total = (item.s1 || 0) + (item.s2 || 0) + (item.s3 || 0);
    rows.push([
      item.time || '-',
      `Slot ${item.slot ?? '-'}`,
      formatMMSS(item.s1),
      formatMMSS(item.s2),
      formatMMSS(item.s3),
      formatMMSS(total),
      item.status || 'SELESAI'
    ]);
  });
  const csv = rows.map(r => r.join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `TempoMix_${activeDeviceId}_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

dom.btnClearHistory.addEventListener('click', async () => {
  if (!historyLogs.length) {
    await showAlert('DATA KOSONG', 'Belum ada riwayat produksi untuk dihapus.');
    return;
  }
  historySelectMode = true;
  selectedHistoryKeys.clear();
  renderHistory();
});

dom.btnCancelSelect.addEventListener('click', () => {
  historySelectMode = false;
  selectedHistoryKeys.clear();
  renderHistory();
});

dom.chkAllHistory.addEventListener('change', () => {
  if (dom.chkAllHistory.checked) {
    historyLogs.forEach(item => selectedHistoryKeys.add(item._key));
  } else {
    selectedHistoryKeys.clear();
  }
  renderHistory();
});

dom.btnDeleteSelected.addEventListener('click', async () => {
  const count = selectedHistoryKeys.size;
  if (count === 0 || !db) return;

  const ok = await showConfirm(
    `HAPUS ${count} RIWAYAT?`,
    `${count} catatan riwayat yang dicentang pada ${getDeviceName(activeDeviceId)} akan dihapus permanen.`,
    'YA, HAPUS',
    true
  );
  if (!ok) return;

  try {
    const updates = {};
    selectedHistoryKeys.forEach(key => { updates[key] = null; });
    await update(ref(db, `tempomix/devices/${activeDeviceId}/history`), updates);

    const remainingBatch = Math.max(0, historyLogs.length - count);
    await update(ref(db, `tempomix/devices/${activeDeviceId}/commands`), {
      setBatch: remainingBatch,
      cmdAt: Date.now()
    });

    historySelectMode = false;
    selectedHistoryKeys.clear();
    renderHistory();
  } catch (err) {
    console.error('Gagal hapus riwayat terpilih:', err);
    await showAlert('GAGAL', 'Gagal menghapus riwayat terpilih dari Firebase.');
  }
});

dom.btnDeleteAll.addEventListener('click', async () => {
  if (!historyLogs.length || !db) return;
  const name = getDeviceName(activeDeviceId);
  const ok = await showConfirm(
    `HAPUS SEMUA RIWAYAT ${name}?`,
    `Seluruh catatan riwayat produksi pada ${name} akan dihapus permanen dari Firebase.`,
    'YA, HAPUS SEMUA',
    true
  );
  if (!ok) return;

  try {
    await remove(ref(db, `tempomix/devices/${activeDeviceId}/history`));
    await update(ref(db, `tempomix/devices/${activeDeviceId}/commands`), {
      setBatch: 0,
      cmdAt: Date.now()
    });

    historySelectMode = false;
    selectedHistoryKeys.clear();
    renderHistory();
    await showAlert('BERHASIL', `Seluruh riwayat produksi ${name} telah dikosongkan.`);
  } catch (err) {
    console.error('Gagal hapus semua riwayat:', err);
    await showAlert('GAGAL', 'Gagal menghapus riwayat dari Firebase.');
  }
});

// Tombol Global lainnya
dom.btnMuteWeb.addEventListener('click', () => {
  webSoundEnabled = !webSoundEnabled;
  dom.btnMuteWeb.textContent = webSoundEnabled ? 'SUARA WEB: ON' : 'SUARA WEB: OFF';
  if (webSoundEnabled) {
    playNote(880, 0.13, 0.18);
    setTimeout(() => speakIndonesian('Suara notifikasi aktif'), 280);
  } else if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
});

dom.btnSyncTime.addEventListener('click', async () => {
  if (!db) return;
  await update(ref(db, `tempomix/devices/${activeDeviceId}/commands`), { syncTime: Date.now() });
  await showAlert('PERINTAH TERKIRIM', `Permintaan sinkronisasi jam NTP telah dikirim ke ${getDeviceName(activeDeviceId)}.`);
});

// ==========================================
// 13. KONEKSI FIREBASE & WATCHDOG OFFLINE
// ==========================================
function normalizeSlotsArray(data) {
  const arr = Array.isArray(data) ? data : Object.values(data || {});
  if (arr.length !== 10) return null;
  const defaults = createDefaultSlots();
  return arr.map((item, idx) => ({
    id: idx,
    name: item?.name || defaults[idx].name,
    s1: Number(item?.s1) || 0,
    s2: Number(item?.s2) || 0,
    s3: Number(item?.s3) || 0,
    enabled: item?.enabled !== undefined ? Boolean(item.enabled) : (idx >= 1 && idx <= 3),
    pinned: item?.pinned !== undefined ? Boolean(item.pinned) : (idx >= 1 && idx <= 3)
  }));
}

function attachDeviceListener(devId) {
  if (!db || deviceUnsubs.has(devId)) return;

  const statusRef = ref(db, `tempomix/devices/${devId}/status`);
  const unsub = onValue(statusRef, (snap) => {
    const data = snap.val();
    if (!data) return;

    const s = getDevState(devId);
    const prev = prevStates[devId];

    s.online         = true;
    s.lastSeenMs     = Date.now();
    s.lastSyncText   = new Date().toLocaleTimeString('id-ID', { hour12: false });
    s.state          = data.state || 'IDLE';
    s.activeSlot     = data.activeSlot ?? 1;
    s.currentStage   = Number(data.currentStage) || 0;
    s.stageRemaining = Number(data.stageRemaining) || 0;
    s.totalRemaining = Number(data.totalRemaining) || 0;
    s.totalDuration  = Number(data.totalDuration) || 0;
    s.relayOn        = Boolean(data.relayOn);
    s.batchCount     = Number(data.batchCount) || 0;
    s.rssi           = data.rssi ?? null;
    s.ip             = data.ip || '--';
    s.uptimeSec      = Number(data.uptimeSec) || 0;
    s.clockText      = data.clockText || '-- --:--';

    if (prev && prev !== s.state) {
      notifyStageTransition(devId, s.state, s.currentStage);
    }
    prevStates[devId] = s.state;

    patchMonitorCard(devId);
    if (devId === activeDeviceId) patchFocusedSummary();
  });

  deviceUnsubs.set(devId, unsub);
}

function initFirebase() {
  try {
    const app = initializeApp(firebaseConfig);
    db = getDatabase(app);

    // 1. Listener Slot Memori Umum
    onValue(ref(db, 'tempomix/globalSlots'), (snap) => {
      const data = snap.val();
      if (!data) return;
      const parsed = normalizeSlotsArray(data);
      if (parsed) {
        globalSlots = parsed;
        saveLocalCache();
        renderSlots();
        renderAllCardQuickSlots();
        Object.keys(devicesMap).forEach(id => patchMonitorCard(id));
      }
    });

    // 2. Listener Perangkat Masuk / Keluar
    const devicesRoot = ref(db, 'tempomix/devices');
    onChildAdded(devicesRoot, (snap) => {
      const devId = snap.key;
      const val = snap.val();
      const name = val?.meta?.name || devicesMap[devId]?.name || devId;
      const isNew = !devicesMap[devId];
      devicesMap[devId] = { id: devId, name };
      saveLocalCache();

      attachDeviceListener(devId);
      if (isNew) {
        buildMonitorCarousel();
        renderDeviceSwitcherAndFleet();
      }
    });

    onChildRemoved(devicesRoot, (snap) => {
      const devId = snap.key;
      if (!devicesMap[devId]) return;
      if (deviceUnsubs.has(devId)) {
        deviceUnsubs.get(devId)();
        deviceUnsubs.delete(devId);
      }
      delete devicesMap[devId];
      delete deviceStates[devId];
      if (activeDeviceId === devId) {
        activeDeviceId = Object.keys(devicesMap)[0] || 'esp32_1';
      }
      saveLocalCache();
      buildMonitorCarousel();
      renderDeviceSwitcherAndFleet();
      patchFocusedSummary();
    });

    Object.keys(devicesMap).forEach(id => attachDeviceListener(id));
    bindFocusedHistoryListener(activeDeviceId);
  } catch (err) {
    console.error('Gagal inisialisasi Firebase:', err);
  }
}

// Cek perangkat offline setiap 3 detik (hemat CPU)
setInterval(() => {
  const now = Date.now();
  let fleetChanged = false;

  Object.keys(devicesMap).forEach(id => {
    const s = getDevState(id);
    if (s.online && (now - s.lastSeenMs > OFFLINE_TIMEOUT_MS)) {
      s.online = false;
      fleetChanged = true;
      patchMonitorCard(id);
      if (id === activeDeviceId) patchFocusedSummary();
    }
  });

  if (fleetChanged && !document.hidden) {
    renderDeviceSwitcherAndFleet();
  }
}, 3000);

// Page Visibility API: sinkronkan UI seketika saat tab kembali dibuka
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && needsUiResync) {
    needsUiResync = false;
    Object.keys(devicesMap).forEach(id => patchMonitorCard(id));
    patchFocusedSummary();
    renderDeviceSwitcherAndFleet();
    renderHistory();
  }
});

// ==========================================
// 14. INISIALISASI & AUTO-UPDATE PWA (SW)
// ==========================================
buildMonitorCarousel();
renderSlots();
renderDeviceSwitcherAndFleet();
patchFocusedSummary();
initFirebase();

if ('serviceWorker' in navigator) {
  let isRefreshing = false;

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (isRefreshing) return;
    isRefreshing = true;
    window.location.reload();
  });

  async function promptUpdate(worker) {
    const ok = await showConfirm(
      'UPDATE TERSEDIA',
      'Versi terbaru TempoMix sudah siap. Muat ulang sekarang untuk memasang pembaruan?',
      'UPDATE SEKARANG'
    );
    if (ok && worker) {
      worker.postMessage('SKIP_WAITING');
    }
  }

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js');
      if (reg.waiting) promptUpdate(reg.waiting);

      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            promptUpdate(newWorker);
          }
        });
      });
    } catch (err) {
      console.warn('Gagal mendaftarkan Service Worker:', err);
    }
  });
}
