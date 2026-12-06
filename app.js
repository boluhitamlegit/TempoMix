/* ==========================================
   TempoMix v2.2 — Multi-Monitor Carousel, Recovery Sync & Optimasi Performa
   ========================================== */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase,
  ref,
  query,
  limitToLast,
  onValue,
  onChildAdded,
  onChildRemoved,
  get,
  set,
  update,
  remove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

// ==========================================
// 1. KONFIGURASI FIREBASE RTDB
// ==========================================
const firebaseConfig = {
  apiKey: "AIzaSyCgot-cmGOQ_P_gOjN_HmwVRT3vIDtqB7I",
  authDomain: "hpp-bolu.firebaseapp.com",
  databaseURL: "https://hpp-bolu-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "hpp-bolu",
  storageBucket: "hpp-bolu.firebasestorage.app",
  messagingSenderId: "66021256539",
  appId: "1:66021256539:web:2d841d39970662495d3e7e"
};

let db = null;
const perDeviceUnsubs = new Map(); // devId -> array of unsubscribe fns
let historyUnsub = null;

// ==========================================
// 2. STATE APLIKASI & CACHE LOKAL
// ==========================================
const KEYPAD_ORDER = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];
const STORAGE_DEVICES_KEY = 'tempomix_devices_cache_v2';
const STORAGE_SLOTS_KEY   = 'tempomix_slots_cache_v2';

function createDefaultSlots() {
  return [
    { id: 0, name: 'Aduk Cepat',    s1: 180, s2: 0,    s3: 0,   enabled: false },
    { id: 1, name: 'Adonan Utama',  s1: 30,  s2: 600,  s3: 300, enabled: true  },
    { id: 2, name: 'Adonan Berat',  s1: 60,  s2: 900,  s3: 300, enabled: true  },
    { id: 3, name: 'Bolu Standar',  s1: 60,  s2: 300,  s3: 120, enabled: true  },
    { id: 4, name: 'Krim / Butter', s1: 60,  s2: 600,  s3: 180, enabled: false },
    { id: 5, name: 'Slot 5',        s1: 120, s2: 600,  s3: 300, enabled: false },
    { id: 6, name: 'Slot 6',        s1: 120, s2: 900,  s3: 300, enabled: false },
    { id: 7, name: 'Slot 7',        s1: 180, s2: 900,  s3: 300, enabled: false },
    { id: 8, name: 'Slot 8',        s1: 300, s2: 1200, s3: 300, enabled: false },
    { id: 9, name: 'Slot 9',        s1: 300, s2: 1800, s3: 600, enabled: false }
  ];
}

function createEmptyDeviceState() {
  return {
    online: false,
    state: 'IDLE',
    prevState: 'IDLE',
    lastHeartbeatAt: 0,
    activeSlot: 1,
    currentStage: 0,
    stageRemaining: 30,
    totalRemaining: 930,
    totalDuration: 930,
    relayOn: false,
    batchCount: 0,
    rssi: 0,
    ip: '--',
    uptimeSec: 0,
    clockText: '-- --:--',
    lastSync: '--:--:--'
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

let slotsByDevice = loadCachedJson(STORAGE_SLOTS_KEY, {
  esp32_1: createDefaultSlots()
});

// State live terpisah untuk setiap perangkat (mendukung multi-monitor carousel)
const deviceStates = {};
Object.keys(devicesMap).forEach(id => {
  deviceStates[id] = createEmptyDeviceState();
});

function getDevState(devId) {
  if (!deviceStates[devId]) deviceStates[devId] = createEmptyDeviceState();
  return deviceStates[devId];
}

function getDeviceSlots(devId) {
  if (!slotsByDevice[devId] || slotsByDevice[devId].length !== 10) {
    slotsByDevice[devId] = createDefaultSlots();
  }
  return slotsByDevice[devId];
}

function saveLocalCache() {
  try {
    const slimDevices = {};
    Object.keys(devicesMap).forEach(id => {
      slimDevices[id] = { id, name: devicesMap[id].name || id };
    });
    localStorage.setItem(STORAGE_DEVICES_KEY, JSON.stringify(slimDevices));
    localStorage.setItem(STORAGE_SLOTS_KEY, JSON.stringify(slotsByDevice));
  } catch (e) {
    console.warn('Gagal simpan cache lokal:', e);
  }
}

let activeDeviceId = localStorage.getItem('tempomix_active_device') || Object.keys(devicesMap)[0] || 'esp32_1';
if (!devicesMap[activeDeviceId]) activeDeviceId = Object.keys(devicesMap)[0] || 'esp32_1';

let openAccordions = new Set([activeDeviceId]);
let editingTargetDeviceId = activeDeviceId;
let historyLogs = [];
let historySelectMode = false;
let selectedHistoryKeys = new Set();
let webSoundEnabled = true;
let audioCtx = null;

// Cache referensi DOM untuk Live Patching kartu carousel
const cardRefs = new Map();

// ==========================================
// 3. ELEMEN DOM
// ==========================================
const dom = {
  navDesktop: document.querySelectorAll('.nav-btn'),
  navMobile: document.querySelectorAll('.nav-m-btn'),
  jumpTabBtns: document.querySelectorAll('[data-jump-tab]'),
  tabPanels: document.querySelectorAll('.tab-panel'),

  deviceSwitcher: document.getElementById('deviceSwitcher'),
  switcherTrigger: document.getElementById('switcherTrigger'),
  switcherDot: document.getElementById('switcherDot'),
  switcherLabel: document.getElementById('switcherLabel'),
  switcherMenu: document.getElementById('switcherMenu'),
  switcherList: document.getElementById('switcherList'),
  btnQuickAddDevice: document.getElementById('btnQuickAddDevice'),

  connDot: document.getElementById('connDot'),
  connText: document.getElementById('connText'),

  // Carousel Monitor
  carouselHint: document.getElementById('carouselHint'),
  btnMuteWeb: document.getElementById('btnMuteWeb'),
  btnCarouselPrev: document.getElementById('btnCarouselPrev'),
  btnCarouselNext: document.getElementById('btnCarouselNext'),
  monitorCarousel: document.getElementById('monitorCarousel'),
  carouselDots: document.getElementById('carouselDots'),

  // Summary Strip & Lower Panels (Perangkat Fokus)
  statDevName: document.getElementById('statDevName'),
  relayStatus: document.getElementById('relayStatus'),
  batchCount: document.getElementById('batchCount'),
  wifiRssi: document.getElementById('wifiRssi'),
  lastSync: document.getElementById('lastSync'),

  miniHistoryDev: document.getElementById('miniHistoryDev'),
  miniHistoryBody: document.getElementById('miniHistoryBody'),
  quickSlotsList: document.getElementById('quickSlotsList'),
  miniDevTitle: document.getElementById('miniDevTitle'),
  miniDevIp: document.getElementById('miniDevIp'),
  miniDevUptime: document.getElementById('miniDevUptime'),

  // Tab Slots
  slotsDeviceLabel: document.getElementById('slotsDeviceLabel'),
  slotsGrid: document.getElementById('slotsGrid'),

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

  // Tab Device & Fleet
  devName: document.getElementById('devName'),
  devIdText: document.getElementById('devIdText'),
  devIp: document.getElementById('devIp'),
  devUptime: document.getElementById('devUptime'),
  btnSyncTime: document.getElementById('btnSyncTime'),
  btnOpenAddDevice: document.getElementById('btnOpenAddDevice'),
  fleetGrid: document.getElementById('fleetGrid'),

  // Modal Edit Slot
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

  // Modal Add Device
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
// 4. HELPER FORMAT WAKTU & CUSTOM DIALOG
// ==========================================
function formatMMSS(totalSec) {
  const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function parseMMSS(str) {
  const parts = String(str).trim().split(':');
  if (parts.length !== 2) return 0;
  const m = parseInt(parts[0], 10) || 0;
  const s = parseInt(parts[1], 10) || 0;
  return (m * 60) + s;
}

function formatUptime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${String(h).padStart(2, '0')}j ${String(m).padStart(2, '0')}m`;
}

function calcEstimatedFinish(remainingSec) {
  if (remainingSec <= 0) return '--:--';
  const finish = new Date(Date.now() + remainingSec * 1000);
  return `${String(finish.getHours()).padStart(2, '0')}:${String(finish.getMinutes()).padStart(2, '0')}`;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function getDeviceName(devId) {
  return devicesMap[devId]?.name || devId;
}

function showDialog({ title = 'INFO', message = '', okText = 'OK', isConfirm = false, isDanger = false }) {
  return new Promise((resolve) => {
    dom.dialogTitle.textContent = title;
    dom.dialogMessage.textContent = message;
    dom.btnDialogOk.textContent = okText;
    dom.btnDialogCancel.style.display = isConfirm ? 'inline-flex' : 'none';
    dom.btnDialogOk.className = isDanger ? 'btn-black btn-stop' : 'btn-black';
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

const showConfirm = (title, message, okText = 'YA', isDanger = false) =>
  showDialog({ title, message, okText, isConfirm: true, isDanger });

const showAlert = (title, message) =>
  showDialog({ title, message, okText: 'MENGERTI', isConfirm: false, isDanger: false });

// ==========================================
// 5. SUARA WEBSITE: MELODI + GOOGLE TTS (id-ID)
// ==========================================
function playNote(freq, startOffsetSec, durSec, type = 'triangle', vol = 0.14) {
  if (!webSoundEnabled) return;
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    audioCtx = new AudioContextClass();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume();

  const now = audioCtx.currentTime + startOffsetSec;
  const osc = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(vol, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.001, now + durSec);

  osc.connect(gain);
  gain.connect(audioCtx.destination);
  osc.start(now);
  osc.stop(now + durSec + 0.02);
}

function speakIndonesian(text) {
  if (!webSoundEnabled || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'id-ID';
    utter.rate = 1.0;
    utter.pitch = 1.05;
    const voices = window.speechSynthesis.getVoices();
    const idVoice = voices.find(v => v.lang.toLowerCase().startsWith('id'));
    if (idVoice) utter.voice = idVoice;
    window.speechSynthesis.speak(utter);
  } catch (e) {
    console.warn('TTS tidak tersedia:', e);
  }
}

function alertAutoPause(devId) {
  playNote(587.33, 0.00, 0.16);
  playNote(783.99, 0.18, 0.25);
  const stg = getDevState(devId).currentStage || 1;
  setTimeout(() => {
    speakIndonesian(`Perhatian, siklus ${stg} pada ${getDeviceName(devId)} selesai. Silakan lanjutkan.`);
  }, 480);
}

function alertDone(devId) {
  playNote(523.25, 0.00, 0.14);
  playNote(659.25, 0.15, 0.14);
  playNote(783.99, 0.30, 0.14);
  playNote(1046.5, 0.46, 0.38);
  setTimeout(() => {
    speakIndonesian(`Mixing selesai pada ${getDeviceName(devId)}.`);
  }, 900);
}

function alertRecovery(devId) {
  playNote(440.00, 0.00, 0.18, 'square', 0.1);
  playNote(349.23, 0.20, 0.22, 'square', 0.1);
  setTimeout(() => {
    speakIndonesian(`Perhatian, ${getDeviceName(devId)} sempat mati listrik. Silakan lanjutkan atau batalkan.`);
  }, 480);
}

// ==========================================
// 6. NAVIGASI TAB, SWITCHER & CAROUSEL
// ==========================================
function switchTab(tabId) {
  dom.tabPanels.forEach(panel => panel.classList.toggle('active', panel.id === `tab-${tabId}`));
  dom.navDesktop.forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tabId));
  dom.navMobile.forEach(btn => btn.classList.toggle('active', btn.dataset.tab === tabId));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

dom.navDesktop.forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
dom.navMobile.forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
dom.jumpTabBtns.forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.jumpTab)));

function toggleSwitcher(forceOpen) {
  const isOpen = typeof forceOpen === 'boolean' ? forceOpen : dom.switcherMenu.hidden;
  dom.switcherMenu.hidden = !isOpen;
  dom.switcherTrigger.setAttribute('aria-expanded', String(isOpen));
}

dom.switcherTrigger.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleSwitcher();
});

document.addEventListener('click', (e) => {
  if (!dom.deviceSwitcher.contains(e.target)) toggleSwitcher(false);
});

// Navigasi Carousel
function updateCarouselControls() {
  const el = dom.monitorCarousel;
  const maxScroll = el.scrollWidth - el.clientWidth;
  dom.btnCarouselPrev.disabled = el.scrollLeft <= 4;
  dom.btnCarouselNext.disabled = maxScroll <= 4 || el.scrollLeft >= maxScroll - 4;

  const pageCount = Math.max(1, Math.ceil(el.scrollWidth / Math.max(1, el.clientWidth)));
  const currentPage = Math.min(pageCount - 1, Math.round(el.scrollLeft / Math.max(1, el.clientWidth)));
  dom.carouselDots.querySelectorAll('.carousel-dot').forEach((dot, idx) => {
    dot.classList.toggle('active', idx === currentPage);
  });
}

dom.btnCarouselPrev.addEventListener('click', () => {
  dom.monitorCarousel.scrollBy({ left: -dom.monitorCarousel.clientWidth, behavior: 'smooth' });
});

dom.btnCarouselNext.addEventListener('click', () => {
  dom.monitorCarousel.scrollBy({ left: dom.monitorCarousel.clientWidth, behavior: 'smooth' });
});

let scrollRaf = null;
dom.monitorCarousel.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    updateCarouselControls();
    scrollRaf = null;
  });
});

window.addEventListener('resize', () => {
  buildCarouselDots();
  updateCarouselControls();
});

function buildCarouselDots() {
  const el = dom.monitorCarousel;
  const pageCount = Math.max(1, Math.ceil(el.scrollWidth / Math.max(1, el.clientWidth)));
  if (pageCount <= 1) {
    dom.carouselDots.innerHTML = '';
    return;
  }
  dom.carouselDots.innerHTML = Array.from({ length: pageCount }, (_, i) =>
    `<button type="button" class="carousel-dot ${i === 0 ? 'active' : ''}" data-cpage="${i}" aria-label="Halaman ${i + 1}"></button>`
  ).join('');

  dom.carouselDots.querySelectorAll('.carousel-dot').forEach(dot => {
    dot.addEventListener('click', () => {
      const idx = Number(dot.dataset.cpage);
      el.scrollTo({ left: idx * el.clientWidth, behavior: 'smooth' });
    });
  });
}

// ==========================================
// 7. BUILD & LIVE PATCH MONITOR CAROUSEL (ANTI-KEDIP)
// ==========================================
function buildMonitorCarousel() {
  const devIds = Object.keys(devicesMap);
  const isSingle = devIds.length <= 1;
  cardRefs.clear();
  dom.monitorCarousel.innerHTML = '';

  devIds.forEach(devId => {
    const card = document.createElement('div');
    card.className = `monitor-card ${isSingle ? 'single-device' : ''} ${devId === activeDeviceId ? 'focused' : ''}`;
    card.dataset.cardDev = devId;

    card.innerHTML = `
      <div class="mcard-head">
        <div class="mcard-dev-info">
          <span class="status-dot offline" data-el="dot"></span>
          <span class="mcard-dev-name" data-el="name">${escapeHtml(getDeviceName(devId))}</span>
        </div>
        <span class="mcard-dev-id">${escapeHtml(devId)}</span>
      </div>

      <div class="mcard-status-row">
        <span class="state-badge" data-el="badge">SIAP (IDLE)</span>
        <span class="clock-chip" data-el="clock">-- --:--</span>
      </div>

      <div class="mcard-timer-row">
        <div class="timer-display" data-el="timer">00:00</div>
        <div class="mcard-est">
          <span>EST. SELESAI</span>
          <strong data-el="est">--:--</strong>
        </div>
      </div>

      <p class="active-meta" data-el="meta">Slot 1</p>

      <div class="progress-wrap">
        <div class="progress-header">
          <span data-el="stageLabel">Menunggu mulai</span>
          <span data-el="pct">0%</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" data-el="fill" style="width: 0%;"></div>
        </div>
      </div>

      <div class="stages-strip">
        <div class="stage-box" data-el="sb0">
          <span class="stage-num">SIKLUS 1</span>
          <strong data-el="sv0">00:00</strong>
        </div>
        <div class="stage-box" data-el="sb1">
          <span class="stage-num">SIKLUS 2</span>
          <strong data-el="sv1">00:00</strong>
        </div>
        <div class="stage-box" data-el="sb2">
          <span class="stage-num">SIKLUS 3</span>
          <strong data-el="sv2">00:00</strong>
        </div>
      </div>

      <div class="action-bar">
        <button type="button" class="btn-black btn-start" data-el="btnStart" disabled>START</button>
        <button type="button" class="btn-black btn-pause" data-el="btnPause" disabled>JEDA</button>
        <button type="button" class="btn-black btn-stop" data-el="btnStop" disabled>STOP</button>
      </div>
    `;

    // Klik kartu untuk fokus detail bawah
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      if (activeDeviceId !== devId) selectDevice(devId);
    });

    const refs = {
      card,
      dot: card.querySelector('[data-el="dot"]'),
      name: card.querySelector('[data-el="name"]'),
      badge: card.querySelector('[data-el="badge"]'),
      clock: card.querySelector('[data-el="clock"]'),
      timer: card.querySelector('[data-el="timer"]'),
      est: card.querySelector('[data-el="est"]'),
      meta: card.querySelector('[data-el="meta"]'),
      stageLabel: card.querySelector('[data-el="stageLabel"]'),
      pct: card.querySelector('[data-el="pct"]'),
      fill: card.querySelector('[data-el="fill"]'),
      sb: [
        card.querySelector('[data-el="sb0"]'),
        card.querySelector('[data-el="sb1"]'),
        card.querySelector('[data-el="sb2"]')
      ],
      sv: [
        card.querySelector('[data-el="sv0"]'),
        card.querySelector('[data-el="sv1"]'),
        card.querySelector('[data-el="sv2"]')
      ],
      btnStart: card.querySelector('[data-el="btnStart"]'),
      btnPause: card.querySelector('[data-el="btnPause"]'),
      btnStop: card.querySelector('[data-el="btnStop"]')
    };

    refs.btnStart.addEventListener('click', () => handleStartClick(devId));
    refs.btnPause.addEventListener('click', () => handlePauseClick(devId));
    refs.btnStop.addEventListener('click', () => handleStopClick(devId));

    cardRefs.set(devId, refs);
    dom.monitorCarousel.appendChild(card);
    patchMonitorCard(devId);
  });

  requestAnimationFrame(() => {
    buildCarouselDots();
    updateCarouselControls();
  });
}

// Live Patch 1 kartu saja (tanpa rebuild DOM)
function patchMonitorCard(devId) {
  const r = cardRefs.get(devId);
  if (!r) return;

  const s = getDevState(devId);
  const devSlots = getDeviceSlots(devId);
  const fallbackSlot = KEYPAD_ORDER.map(i => devSlots[i]).find(sl => sl && sl.enabled) || devSlots[1];
  const slot = (devSlots[s.activeSlot] && devSlots[s.activeSlot].enabled) ? devSlots[s.activeSlot] : fallbackSlot;
  const totalSlotSec = slot.s1 + slot.s2 + slot.s3;

  r.card.classList.toggle('focused', devId === activeDeviceId);
  r.dot.className = `status-dot ${s.online ? 'online' : 'offline'}`;
  r.name.textContent = getDeviceName(devId);

  r.badge.className = 'state-badge';
  if (s.state === 'RUNNING') {
    r.badge.classList.add('running');
    r.badge.textContent = `MIXING (SIKLUS ${s.currentStage + 1})`;
  } else if (s.state === 'AUTO_PAUSE') {
    r.badge.classList.add('autopause');
    r.badge.textContent = `AUTO-PAUSE (S${s.currentStage} SELESAI)`;
  } else if (s.state === 'PAUSED') {
    r.badge.classList.add('autopause');
    r.badge.textContent = 'DIJEDA MANUAL';
  } else if (s.state === 'RECOVERY') {
    r.badge.classList.add('recovery');
    r.badge.textContent = 'LISTRIK PADAM!';
  } else if (s.state === 'DONE') {
    r.badge.classList.add('done');
    r.badge.textContent = 'MIXING SELESAI!';
  } else {
    r.badge.textContent = s.online ? 'SIAP (IDLE)' : 'OFFLINE';
  }

  r.clock.textContent = s.clockText;
  const displaySec = s.state === 'IDLE' ? totalSlotSec : s.stageRemaining;
  r.timer.textContent = formatMMSS(displaySec);
  r.est.textContent = s.state === 'RUNNING' ? calcEstimatedFinish(s.totalRemaining) : '--:--';
  r.meta.textContent = `Slot ${slot.id} (${slot.name}) • Total ${formatMMSS(totalSlotSec)}`;

  const pct = (s.state === 'IDLE' || s.totalDuration === 0)
    ? 0
    : Math.min(100, Math.round(((s.totalDuration - s.totalRemaining) / s.totalDuration) * 100));
  r.pct.textContent = `${pct}%`;
  r.fill.style.width = `${pct}%`;

  if (s.state === 'IDLE') {
    r.stageLabel.textContent = 'Menunggu mulai dari keypad atau web';
  } else if (s.state === 'RECOVERY') {
    r.stageLabel.textContent = `Sempat padam di Siklus ${s.currentStage + 1}! Lanjutkan atau batalkan.`;
  } else if (s.state === 'AUTO_PAUSE') {
    r.stageLabel.textContent = `Tekan LANJUT / [#] untuk Siklus ${s.currentStage + 1}`;
  } else if (s.state === 'DONE') {
    r.stageLabel.textContent = 'Proses selesai, matikan alarm';
  } else {
    r.stageLabel.textContent = `Sisa total seluruh siklus: ${formatMMSS(s.totalRemaining)}`;
  }

  const stageValues = [slot.s1, slot.s2, slot.s3];
  for (let i = 0; i < 3; i++) {
    r.sv[i].textContent = formatMMSS(stageValues[i]);
    r.sb[i].classList.remove('active', 'done');
    if (s.state === 'RUNNING' || s.state === 'PAUSED' || s.state === 'AUTO_PAUSE' || s.state === 'RECOVERY') {
      if (i === s.currentStage) r.sb[i].classList.add('active');
      else if (i < s.currentStage) r.sb[i].classList.add('done');
    }
  }

  const canStart = s.online && (
    s.state === 'IDLE' || s.state === 'PAUSED' || s.state === 'AUTO_PAUSE' || s.state === 'RECOVERY' || s.state === 'DONE'
  );
  const canPause = s.online && s.state === 'RUNNING';
  const canStop  = s.online && (
    s.state === 'RUNNING' || s.state === 'PAUSED' || s.state === 'AUTO_PAUSE' || s.state === 'RECOVERY'
  );

  r.btnStart.disabled = !canStart;
  r.btnPause.disabled = !canPause;
  r.btnStop.disabled  = !canStop;

  if (s.state === 'RECOVERY') {
    r.btnStart.textContent = 'LANJUTKAN';
    r.btnStop.textContent  = 'BATALKAN';
  } else if (s.state === 'PAUSED' || s.state === 'AUTO_PAUSE') {
    r.btnStart.textContent = 'LANJUT';
    r.btnStop.textContent  = 'STOP';
  } else if (s.state === 'DONE') {
    r.btnStart.textContent = 'MATIKAN ALARM';
    r.btnStop.textContent  = 'STOP';
  } else {
    r.btnStart.textContent = 'START';
    r.btnStop.textContent  = 'STOP';
  }
}

// Live Patch untuk Summary Strip & Header (Perangkat Fokus)
function patchFocusedSummary() {
  const s = getDevState(activeDeviceId);
  const name = getDeviceName(activeDeviceId);

  dom.connDot.className = `status-dot ${s.online ? 'online' : 'offline'}`;
  dom.connText.textContent = s.online ? 'ONLINE' : 'OFFLINE';
  dom.switcherDot.className = `status-dot ${s.online ? 'online' : 'offline'}`;
  dom.switcherLabel.textContent = name;

  dom.statDevName.textContent = name;
  dom.relayStatus.textContent = s.relayOn ? 'ON' : 'OFF';
  dom.relayStatus.classList.toggle('on', s.relayOn);
  dom.batchCount.textContent = String(historyLogs.length).padStart(2, '0');
  dom.wifiRssi.textContent = s.online ? `${s.rssi} dBm` : '-- dBm';
  dom.lastSync.textContent = s.lastSync;

  const ipText = s.online ? s.ip : 'Terputus';
  const upText = formatUptime(s.uptimeSec);
  dom.devName.textContent = name;
  dom.devIdText.textContent = activeDeviceId;
  dom.devIp.textContent = ipText;
  dom.devUptime.textContent = upText;

  dom.miniDevTitle.textContent = name;
  dom.miniDevIp.textContent = ipText;
  dom.miniDevUptime.textContent = upText;
  dom.miniHistoryDev.textContent = name;
  dom.historyDeviceLabel.textContent = name;
}

// ==========================================
// 8. RENDER SWITCHER, FLEET, SLOTS & HISTORY
// ==========================================
function renderDeviceSwitcherAndFleet() {
  const devList = Object.values(devicesMap);

  dom.switcherList.innerHTML = devList.map(d => {
    const st = getDevState(d.id);
    const isAct = d.id === activeDeviceId;
    return `
      <button type="button" class="switcher-item ${isAct ? 'active' : ''}" data-select-dev="${escapeHtml(d.id)}">
        <span class="switcher-item-left">
          <span class="status-dot ${st.online ? 'online' : 'offline'}"></span>
          <span class="switcher-item-name">${escapeHtml(d.name)}</span>
        </span>
        <span class="switcher-item-id">${escapeHtml(d.id)}</span>
      </button>
    `;
  }).join('');

  dom.switcherList.querySelectorAll('[data-select-dev]').forEach(btn => {
    btn.addEventListener('click', () => {
      selectDevice(btn.dataset.selectDev, true);
      toggleSwitcher(false);
    });
  });

  dom.fleetGrid.innerHTML = devList.map(d => {
    const st = getDevState(d.id);
    const isAct = d.id === activeDeviceId;
    return `
      <div class="fleet-card ${isAct ? 'active' : ''}" data-fleet-select="${escapeHtml(d.id)}">
        <div class="fleet-card-head">
          <div class="fleet-title">
            <span class="status-dot ${st.online ? 'online' : 'offline'}"></span>
            <span>${escapeHtml(d.name)}</span>
          </div>
          ${isAct ? '<span class="fleet-badge-active">AKTIF</span>' : ''}
        </div>
        <div class="fleet-meta">
          <span>ID: ${escapeHtml(d.id)}</span>
          <span>${st.online ? escapeHtml(st.state) : 'OFFLINE'}</span>
        </div>
        <div class="fleet-actions">
          <button type="button" class="slot-del-btn" data-fleet-del="${escapeHtml(d.id)}" ${devList.length <= 1 ? 'disabled' : ''}>
            HAPUS
          </button>
        </div>
      </div>
    `;
  }).join('');

  dom.fleetGrid.querySelectorAll('[data-fleet-select]').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('[data-fleet-del]')) return;
      selectDevice(card.dataset.fleetSelect, true);
    });
  });

  dom.fleetGrid.querySelectorAll('[data-fleet-del]').forEach(btn => {
    btn.addEventListener('click', () => deleteDevice(btn.dataset.fleetDel));
  });
}

function renderSlots() {
  const devList = Object.values(devicesMap);
  dom.slotsGrid.classList.add('accordion-mode');
  dom.slotsGrid.innerHTML = '';

  devList.forEach(dev => {
    const devSlots = getDeviceSlots(dev.id);
    const devState = getDevState(dev.id);
    const orderedActive = KEYPAD_ORDER.map(i => devSlots[i]).filter(sl => sl && sl.enabled);
    const canDelete = orderedActive.length > 1;
    const isOpen = openAccordions.has(dev.id);

    const acc = document.createElement('div');
    acc.className = `slot-acc ${isOpen ? 'open' : ''}`;
    acc.innerHTML = `
      <button type="button" class="slot-acc-head" data-acc-toggle="${escapeHtml(dev.id)}">
        <span class="slot-acc-left">
          <span class="status-dot ${devState.online ? 'online' : 'offline'}"></span>
          <span>${escapeHtml(dev.name)}</span>
          <span class="slot-acc-meta">(${orderedActive.length}/10 Slot)</span>
        </span>
        <span>${isOpen ? '&#9652;' : '&#9662;'}</span>
      </button>
      <div class="slot-acc-body" ${isOpen ? '' : 'hidden'}>
        <div class="slot-acc-toolbar">
          <button type="button" class="btn-outline-dark" data-acc-add="${escapeHtml(dev.id)}" ${orderedActive.length >= 10 ? 'disabled' : ''}>
            + TAMBAH SLOT
          </button>
          <button type="button" class="btn-black" data-acc-sync="${escapeHtml(dev.id)}">
            SINKRON KE ESP32
          </button>
          <button type="button" class="btn-black btn-stop" data-acc-del-dev="${escapeHtml(dev.id)}" ${devList.length <= 1 ? 'disabled' : ''}>
            HAPUS PERANGKAT
          </button>
        </div>
        <div class="slot-acc-cards">
          ${orderedActive.map(slot => {
            const total = slot.s1 + slot.s2 + slot.s3;
            const isSelected = devState.activeSlot === slot.id;
            return `
              <div class="slot-card ${isSelected ? 'selected' : ''}">
                <div>
                  <div class="slot-card-head">
                    <span class="slot-badge">SLOT ${slot.id}</span>
                    ${isSelected ? '<span class="slot-active-pill">DIPAKAI</span>' : `<span class="slot-total">${formatMMSS(total)}</span>`}
                  </div>
                  <p class="slot-name" style="margin-top:8px;">${escapeHtml(slot.name)}</p>
                </div>
                <div class="slot-cycles">
                  <span>S1: ${formatMMSS(slot.s1)}</span>
                  <span>S2: ${formatMMSS(slot.s2)}</span>
                  <span>S3: ${formatMMSS(slot.s3)}</span>
                </div>
                <button type="button" class="slot-use-btn ${isSelected ? 'active' : ''}" data-use-dev="${escapeHtml(dev.id)}" data-use-slot="${slot.id}" ${isSelected ? 'disabled' : ''}>
                  ${isSelected ? 'SLOT AKTIF' : 'PAKAI SLOT INI'}
                </button>
                <div class="slot-actions">
                  <button type="button" class="slot-edit-btn" data-edit-dev="${escapeHtml(dev.id)}" data-edit-slot="${slot.id}">EDIT SLOT</button>
                  <button type="button" class="slot-del-btn" data-del-dev="${escapeHtml(dev.id)}" data-del-slot="${slot.id}" ${canDelete ? '' : 'disabled'}>HAPUS</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
    dom.slotsGrid.appendChild(acc);
  });

  dom.slotsGrid.querySelectorAll('[data-acc-toggle]').forEach(btn => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.accToggle;
      if (openAccordions.has(id)) openAccordions.delete(id);
      else openAccordions.add(id);
      renderSlots();
    });
  });

  dom.slotsGrid.querySelectorAll('[data-acc-add]').forEach(btn => {
    btn.addEventListener('click', () => addSlotForDevice(btn.dataset.accAdd));
  });

  dom.slotsGrid.querySelectorAll('[data-acc-sync]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.accSync;
      await pushSlotsToFirebase(id);
      await showAlert('BERHASIL', `Slot memori ${getDeviceName(id)} berhasil disinkronkan ke ESP32.`);
    });
  });
  dom.slotsGrid.querySelectorAll('[data-acc-del-dev]').forEach(btn => {
    btn.addEventListener('click', () => deleteDevice(btn.dataset.accDelDev));
  });

  dom.slotsGrid.querySelectorAll('[data-use-slot]').forEach(btn => {
    btn.addEventListener('click', () => selectSlotOnDevice(btn.dataset.useDev, Number(btn.dataset.useSlot)));
  });

  dom.slotsGrid.querySelectorAll('[data-edit-slot]').forEach(btn => {
    btn.addEventListener('click', () => openEditModal(btn.dataset.editDev, Number(btn.dataset.editSlot)));
  });

  dom.slotsGrid.querySelectorAll('[data-del-slot]').forEach(btn => {
    btn.addEventListener('click', () => deleteSlot(btn.dataset.delDev, Number(btn.dataset.delSlot)));
  });

  renderQuickSlots();
}

function renderQuickSlots() {
  if (!dom.quickSlotsList) return;
  const activeSlots = getDeviceSlots(activeDeviceId);
  const activeState = getDevState(activeDeviceId);
  const orderedActive = KEYPAD_ORDER.map(i => activeSlots[i]).filter(sl => sl && sl.enabled);

  dom.quickSlotsList.innerHTML = orderedActive.slice(0, 4).map(slot => {
    const total = slot.s1 + slot.s2 + slot.s3;
    const isSelected = activeState.activeSlot === slot.id;
    return `
      <div class="qslot-row">
        <div class="qslot-left">
          <span class="qslot-tag">S${slot.id}</span>
          <span>${escapeHtml(slot.name)}</span>
        </div>
        <div class="qslot-right">
          <span class="qslot-time">${formatMMSS(total)}</span>
          <button type="button" class="qslot-pick-btn" data-quick-slot="${slot.id}" ${isSelected ? 'disabled' : ''}>
            ${isSelected ? 'AKTIF' : 'PAKAI'}
          </button>
        </div>
      </div>
    `;
  }).join('');

  dom.quickSlotsList.querySelectorAll('[data-quick-slot]').forEach(btn => {
    btn.addEventListener('click', () => selectSlotOnDevice(activeDeviceId, Number(btn.dataset.quickSlot)));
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
  dom.batchCount.textContent = String(historyLogs.length).padStart(2, '0');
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

    if (historySelectMode) {
      dom.historyTableBody.querySelectorAll('[data-hist-chk]').forEach(chk => {
        chk.addEventListener('change', () => {
          const key = chk.dataset.histChk;
          if (chk.checked) selectedHistoryKeys.add(key);
          else selectedHistoryKeys.delete(key);
          chk.closest('tr')?.classList.toggle('row-selected', chk.checked);
          updateHistorySelectUI();
        });
      });
    }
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

// ==========================================
// 9. AKSI KONTROL PER PERANGKAT (START / PAUSE / STOP / SELECT SLOT)
// ==========================================
async function handleStartClick(devId) {
  if (!db) return;
  const s = getDevState(devId);
  const name = getDeviceName(devId);

  if (s.state !== 'DONE') {
    const isIdle = s.state === 'IDLE';
    const isRec  = s.state === 'RECOVERY';
    const title  = isRec ? 'LANJUTKAN PASCA PADAM?' : (isIdle ? 'MULAI MIXING?' : 'LANJUTKAN MIXING?');
    const msg    = isRec
      ? `Listrik pada ${name} sempat padam. Lanjutkan sisa waktu Siklus ${s.currentStage + 1}?`
      : (isIdle
        ? `Pastikan area ${name} aman. Mulai proses mixing sekarang?`
        : `Lanjutkan proses mixing pada ${name}?`);
    const ok = await showConfirm(title, msg, isIdle ? 'YA, MULAI' : 'YA, LANJUTKAN');
    if (!ok) return;
  }

  try {
    await update(ref(db, `tempomix/devices/${devId}/commands`), { remoteStart: true, cmdAt: Date.now() });
  } catch (err) {
    console.error('Gagal kirim START:', err);
    await showAlert('GAGAL', 'Gagal mengirim perintah START ke Firebase.');
  }
}

async function handlePauseClick(devId) {
  if (!db) return;
  try {
    await update(ref(db, `tempomix/devices/${devId}/commands`), { remotePause: true, cmdAt: Date.now() });
  } catch (err) {
    console.error('Gagal kirim JEDA:', err);
    await showAlert('GAGAL', 'Gagal mengirim perintah JEDA ke Firebase.');
  }
}

async function handleStopClick(devId) {
  if (!db) return;
  const s = getDevState(devId);
  const name = getDeviceName(devId);
  const isRec = s.state === 'RECOVERY';

  const ok = await showConfirm(
    isRec ? 'BATALKAN RECOVERY?' : 'STOP DARURAT!',
    isRec
      ? `Batalkan sisa waktu pasca listrik padam pada ${name} dan kembali ke mode SIAP?`
      : `Matikan kontaktor ${name} sekarang juga?`,
    isRec ? 'YA, BATALKAN' : 'MATIKAN SEKARANG',
    true
  );
  if (!ok) return;

  try {
    await update(ref(db, `tempomix/devices/${devId}/commands`), { emergencyStop: true, stopAt: Date.now() });
  } catch (err) {
    console.error('Gagal kirim STOP:', err);
    await showAlert('GAGAL', 'Gagal mengirim perintah STOP ke Firebase.');
  }
}

async function selectSlotOnDevice(devId, slotId) {
  const devSlots = getDeviceSlots(devId);
  const chosen = devSlots[slotId];
  if (!chosen || !chosen.enabled) return;

  const s = getDevState(devId);
  if (s.online && s.state !== 'IDLE') {
    await showAlert(
      'SEDANG BERJALAN',
      `Tidak bisa mengganti slot saat ${getDeviceName(devId)} sedang ${s.state}.`
    );
    return;
  }

  s.activeSlot = slotId;
  patchMonitorCard(devId);
  renderSlots();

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

// ==========================================
// 10. MANAJEMEN SLOT & PERANGKAT
// ==========================================
async function pushSlotsToFirebase(devId) {
  saveLocalCache();
  if (!db) return;
  try {
    await set(ref(db, `tempomix/devices/${devId}/slots`), getDeviceSlots(devId));
    await update(ref(db, `tempomix/devices/${devId}/commands`), { slotsUpdated: Date.now() });
  } catch (err) {
    console.error('Gagal simpan slot:', err);
    await showAlert('GAGAL', 'Gagal menyinkronkan slot ke Firebase.');
  }
}

async function addSlotForDevice(devId) {
  const devSlots = getDeviceSlots(devId);
  const nextIdx = KEYPAD_ORDER.find(i => !devSlots[i].enabled);
  if (nextIdx === undefined) {
    await showAlert('SLOT PENUH', 'Maksimal 10 slot memori (sesuai tombol 0-9 keypad).');
    return;
  }
  devSlots[nextIdx].enabled = true;
  openAccordions.add(devId);
  saveLocalCache();
  renderSlots();
  patchMonitorCard(devId);
  await pushSlotsToFirebase(devId);
  openEditModal(devId, nextIdx);
}

async function deleteSlot(devId, slotId) {
  const devSlots = getDeviceSlots(devId);
  if (devSlots.filter(sl => sl.enabled).length <= 1) {
    await showAlert('TIDAK BISA HAPUS', 'Minimal harus ada 1 slot memori aktif.');
    return;
  }
  const ok = await showConfirm(
    `HAPUS SLOT ${slotId}?`,
    `Slot ${slotId} (${devSlots[slotId].name}) pada ${getDeviceName(devId)} akan dinonaktifkan.`,
    'YA, HAPUS',
    true
  );
  if (!ok) return;

  devSlots[slotId].enabled = false;
  saveLocalCache();
  renderSlots();
  patchMonitorCard(devId);
  await pushSlotsToFirebase(devId);
}

function openEditModal(devId, slotId) {
  const slot = getDeviceSlots(devId)[slotId];
  if (!slot) return;
  editingTargetDeviceId = devId;
  dom.editSlotIdx.value = slot.id;
  dom.modalTitle.textContent = `Edit Slot ${slot.id} (${getDeviceName(devId)})`;
  dom.inputSlotName.value = slot.name;
  dom.inputS1.value = formatMMSS(slot.s1);
  dom.inputS2.value = formatMMSS(slot.s2);
  dom.inputS3.value = formatMMSS(slot.s3);
  dom.modal.hidden = false;
}

function closeEditModal() { dom.modal.hidden = true; }
dom.btnCloseModal.addEventListener('click', closeEditModal);
dom.btnCancelModal.addEventListener('click', closeEditModal);
dom.modal.addEventListener('click', (e) => { if (e.target === dom.modal) closeEditModal(); });

dom.editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = Number(dom.editSlotIdx.value);
  const devSlots = getDeviceSlots(editingTargetDeviceId);
  devSlots[id] = {
    id,
    name: dom.inputSlotName.value.trim() || `Slot ${id}`,
    s1: parseMMSS(dom.inputS1.value),
    s2: parseMMSS(dom.inputS2.value),
    s3: parseMMSS(dom.inputS3.value),
    enabled: true
  };
  saveLocalCache();
  renderSlots();
  patchMonitorCard(editingTargetDeviceId);
  closeEditModal();
  await pushSlotsToFirebase(editingTargetDeviceId);
});

function openAddDeviceModal() {
  toggleSwitcher(false);
  const nextNum = Object.keys(devicesMap).length + 1;
  dom.inputDevId.value = `esp32_${nextNum}`;
  dom.inputDevName.value = `TempoMix-0${nextNum}`;
  dom.addDevModal.hidden = false;
}

function closeAddDeviceModal() { dom.addDevModal.hidden = true; }
dom.btnQuickAddDevice.addEventListener('click', openAddDeviceModal);
dom.btnOpenAddDevice.addEventListener('click', openAddDeviceModal);
dom.btnCloseAddDev.addEventListener('click', closeAddDeviceModal);
dom.btnCancelAddDev.addEventListener('click', closeAddDeviceModal);
dom.addDevModal.addEventListener('click', (e) => { if (e.target === dom.addDevModal) closeAddDeviceModal(); });

dom.addDevForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const devId = dom.inputDevId.value.trim().toLowerCase();
  const devName = dom.inputDevName.value.trim();
  if (!devId || !devName) return;

  if (devicesMap[devId]) {
    await showAlert('ID SUDAH ADA', `Perangkat dengan ID "${devId}" sudah terdaftar.`);
    return;
  }

  const newSlots = createDefaultSlots();
  devicesMap[devId] = { id: devId, name: devName };
  slotsByDevice[devId] = newSlots;
  deviceStates[devId] = createEmptyDeviceState();
  openAccordions.add(devId);
  saveLocalCache();
  closeAddDeviceModal();

  if (db) {
    try {
      await set(ref(db, `tempomix/devices/${devId}/meta`), { name: devName, createdAt: Date.now() });
      await set(ref(db, `tempomix/devices/${devId}/slots`), newSlots);
    } catch (err) {
      console.error('Gagal tambah perangkat:', err);
      await showAlert('GAGAL', 'Gagal menyimpan perangkat baru ke Firebase.');
      return;
    }
  }

  buildMonitorCarousel();
  renderDeviceSwitcherAndFleet();
  renderSlots();
  selectDevice(devId, true);
});

async function deleteDevice(devId) {
  if (Object.keys(devicesMap).length <= 1) {
    await showAlert('TIDAK BISA HAPUS', 'Minimal harus ada 1 perangkat terdaftar.');
    return;
  }
  const ok = await showConfirm(
    `HAPUS ${getDeviceName(devId)}?`,
    `Data konfigurasi dan riwayat untuk "${devId}" akan dihapus dari Firebase.`,
    'YA, HAPUS',
    true
  );
  if (!ok) return;

  detachDeviceListeners(devId);
  delete devicesMap[devId];
  delete slotsByDevice[devId];
  delete deviceStates[devId];
  openAccordions.delete(devId);
  saveLocalCache();

  if (db) {
    try {
      await remove(ref(db, `tempomix/devices/${devId}`));
    } catch (err) {
      console.error('Gagal hapus perangkat:', err);
    }
  }

  if (activeDeviceId === devId) {
    activeDeviceId = Object.keys(devicesMap)[0];
    localStorage.setItem('tempomix_active_device', activeDeviceId);
    bindFocusedHistoryListener(activeDeviceId);
  }

  buildMonitorCarousel();
  renderDeviceSwitcherAndFleet();
  renderSlots();
  patchFocusedSummary();
}

function selectDevice(devId, scrollCardIntoView = false) {
  if (!devicesMap[devId]) return;
  const prevId = activeDeviceId;
  activeDeviceId = devId;
  localStorage.setItem('tempomix_active_device', activeDeviceId);
  openAccordions.add(devId);

  patchMonitorCard(prevId);
  patchMonitorCard(devId);
  patchFocusedSummary();
  renderDeviceSwitcherAndFleet();
  renderQuickSlots();

  if (scrollCardIntoView) {
    const r = cardRefs.get(devId);
    if (r) r.card.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
  }

  if (db) bindFocusedHistoryListener(activeDeviceId);
}

// ==========================================
// 11. FIREBASE LISTENERS (EFISIEN & HEMAT BANDWIDTH)
// ==========================================
function normalizeSlotsArray(data) {
  const list = Array.isArray(data) ? data : Object.values(data);
  if (list.length !== 10) return null;
  return list.map((item, idx) => ({
    id: idx,
    name: item?.name || `Slot ${idx}`,
    s1: Number(item?.s1) || 0,
    s2: Number(item?.s2) || 0,
    s3: Number(item?.s3) || 0,
    enabled: item?.enabled !== undefined ? Boolean(item.enabled) : (idx >= 1 && idx <= 3)
  }));
}

function detachDeviceListeners(devId) {
  const unsubs = perDeviceUnsubs.get(devId);
  if (unsubs) {
    unsubs.forEach(fn => fn());
    perDeviceUnsubs.delete(devId);
  }
}

function attachDeviceListeners(devId) {
  if (perDeviceUnsubs.has(devId)) return;
  const base = `tempomix/devices/${devId}`;

  const unsubMeta = onValue(ref(db, `${base}/meta`), (snap) => {
    const m = snap.val();
    if (m?.name && devicesMap[devId]) {
      devicesMap[devId].name = m.name;
      saveLocalCache();
      patchMonitorCard(devId);
      if (devId === activeDeviceId) patchFocusedSummary();
      renderDeviceSwitcherAndFleet();
    }
  });

  const unsubStatus = onValue(ref(db, `${base}/status`), (snap) => {
    const data = snap.val();
    if (!data) return;

    const s = getDevState(devId);
    const wasOnline = s.online;
    const prevSlot = s.activeSlot;

    s.online         = true;
    s.lastHeartbeatAt = Date.now();
    s.state          = data.state ?? 'IDLE';
    s.activeSlot     = data.activeSlot ?? 1;
    s.currentStage   = data.currentStage ?? 0;
    s.stageRemaining = data.stageRemaining ?? 0;
    s.totalRemaining = data.totalRemaining ?? 0;
    s.totalDuration  = data.totalDuration ?? 0;
    s.relayOn        = Boolean(data.relayOn);
    s.batchCount     = data.batchCount ?? 0;
    s.rssi           = data.rssi ?? 0;
    s.ip             = data.ip ?? '--';
    s.uptimeSec      = data.uptimeSec ?? 0;
    s.clockText      = data.clockText ?? '-- --:--';
    s.lastSync       = new Date().toTimeString().slice(0, 8);

    if (s.state !== s.prevState) {
      if (s.state === 'AUTO_PAUSE') alertAutoPause(devId);
      if (s.state === 'DONE')       alertDone(devId);
      if (s.state === 'RECOVERY')   alertRecovery(devId);
      s.prevState = s.state;
    }

    patchMonitorCard(devId);
    if (devId === activeDeviceId) patchFocusedSummary();
    if (!wasOnline || prevSlot !== s.activeSlot) {
      renderDeviceSwitcherAndFleet();
      if (devId === activeDeviceId) renderQuickSlots();
    }
  });

  const unsubSlots = onValue(ref(db, `${base}/slots`), (snap) => {
    const data = snap.val();
    if (!data) return;
    const parsed = normalizeSlotsArray(data);
    if (parsed) {
      slotsByDevice[devId] = parsed;
      saveLocalCache();
      patchMonitorCard(devId);
      renderSlots();
    }
  });

  perDeviceUnsubs.set(devId, [unsubMeta, unsubStatus, unsubSlots]);
}

function bindFocusedHistoryListener(devId) {
  if (historyUnsub) {
    historyUnsub();
    historyUnsub = null;
  }
  historyLogs = [];
  historySelectMode = false;
  selectedHistoryKeys.clear();
  renderHistory();

  const histQuery = query(ref(db, `tempomix/devices/${devId}/history`), limitToLast(50));
  historyUnsub = onValue(histQuery, (snap) => {
    const data = snap.val();
    historyLogs = data
      ? Object.entries(data).map(([key, val]) => ({ ...val, _key: key })).reverse()
      : [];
    // Bersihkan key yang sudah terhapus
    const validKeys = new Set(historyLogs.map(i => i._key));
    selectedHistoryKeys.forEach(k => { if (!validKeys.has(k)) selectedHistoryKeys.delete(k); });
    if (!historyLogs.length) historySelectMode = false;
    renderHistory();
  });
}

async function initFirebase() {
  try {
    const app = initializeApp(firebaseConfig);
    db = getDatabase(app);
  } catch (err) {
    console.error('Inisialisasi Firebase gagal:', err);
    return;
  }

  const devicesRoot = ref(db, 'tempomix/devices');

  // Cek awal: jika node devices masih kosong, buat default esp32_1
  try {
    const initSnap = await get(devicesRoot);
    if (!initSnap.exists()) {
      await set(ref(db, 'tempomix/devices/esp32_1/meta'), { name: 'TempoMix-01', createdAt: Date.now() });
      await set(ref(db, 'tempomix/devices/esp32_1/slots'), getDeviceSlots('esp32_1'));
    }
  } catch (e) {
    console.warn('Gagal cek initial devices:', e);
  }

  // Hanya terpicu saat perangkat BARU ditambahkan (tidak ikut terpicu tiap update status)
  onChildAdded(devicesRoot, (snap) => {
    const devId = snap.key;
    const val = snap.val() || {};
    const isNew = !devicesMap[devId];

    devicesMap[devId] = { id: devId, name: val.meta?.name || devicesMap[devId]?.name || devId };
    if (val.slots) {
      const parsed = normalizeSlotsArray(val.slots);
      if (parsed) slotsByDevice[devId] = parsed;
    }
    saveLocalCache();
    attachDeviceListeners(devId);

    if (isNew || !cardRefs.has(devId)) {
      buildMonitorCarousel();
      renderDeviceSwitcherAndFleet();
      renderSlots();
    }
  });

  onChildRemoved(devicesRoot, (snap) => {
    const devId = snap.key;
    detachDeviceListeners(devId);
    delete devicesMap[devId];
    delete slotsByDevice[devId];
    delete deviceStates[devId];
    saveLocalCache();

    if (activeDeviceId === devId) {
      activeDeviceId = Object.keys(devicesMap)[0] || 'esp32_1';
      localStorage.setItem('tempomix_active_device', activeDeviceId);
      bindFocusedHistoryListener(activeDeviceId);
    }
    buildMonitorCarousel();
    renderDeviceSwitcherAndFleet();
    renderSlots();
    patchFocusedSummary();
  });

  Object.keys(devicesMap).forEach(id => attachDeviceListeners(id));
  bindFocusedHistoryListener(activeDeviceId);

  // Deteksi timeout offline untuk semua perangkat (8 detik tanpa heartbeat)
  setInterval(() => {
    const now = Date.now();
    let changed = false;
    Object.keys(devicesMap).forEach(id => {
      const s = getDevState(id);
      if (s.online && now - s.lastHeartbeatAt > 8000) {
        s.online = false;
        patchMonitorCard(id);
        if (id === activeDeviceId) patchFocusedSummary();
        changed = true;
      }
    });
    if (changed) renderDeviceSwitcherAndFleet();
  }, 2500);
}

// ==========================================
// 12. AKSI TOMBOL GLOBAL
// ==========================================
dom.btnMuteWeb.addEventListener('click', () => {
  webSoundEnabled = !webSoundEnabled;
  dom.btnMuteWeb.textContent = `SUARA WEB: ${webSoundEnabled ? 'ON' : 'OFF'}`;
  if (webSoundEnabled) {
    playNote(659.25, 0.00, 0.12);
    playNote(880.00, 0.13, 0.18);
    setTimeout(() => speakIndonesian('Suara notifikasi aktif'), 320);
  } else if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
});

dom.btnSyncTime.addEventListener('click', async () => {
  if (!db) return;
  try {
    await update(ref(db, `tempomix/devices/${activeDeviceId}/commands`), { syncTime: Date.now() });
    await showAlert('TERKIRIM', `Perintah sinkronisasi jam NTP dikirim ke ${getDeviceName(activeDeviceId)}.`);
  } catch (err) {
    console.error('Gagal kirim syncTime:', err);
  }
});

dom.btnExportCsv.addEventListener('click', async () => {
  if (!historyLogs.length) {
    await showAlert('DATA KOSONG', 'Belum ada data riwayat produksi untuk diekspor.');
    return;
  }
  const header = 'Waktu Selesai,Slot,Siklus 1,Siklus 2,Siklus 3,Total,Status\n';
  const rows = historyLogs.map(item =>
    `"${item.time}",Slot ${item.slot},${formatMMSS(item.s1)},${formatMMSS(item.s2)},${formatMMSS(item.s3)},${formatMMSS((item.s1 || 0) + (item.s2 || 0) + (item.s3 || 0))},${item.status || 'SELESAI'}`
  ).join('\n');

  const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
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

// ==========================================
// 13. INISIALISASI
// ==========================================
if ('speechSynthesis' in window) {
  window.speechSynthesis.getVoices();
}
buildMonitorCarousel();
renderDeviceSwitcherAndFleet();
renderSlots();
renderHistory();
patchFocusedSummary();
initFirebase();

// ==========================================
// 14. AUTO-UPDATE SERVICE WORKER (PWA)
// ==========================================
if ('serviceWorker' in navigator) {
  let isRefreshing = false;

  // Reload otomatis begitu Service Worker baru mengambil alih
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

      // Jika update sudah terunduh sebelumnya dan sedang menunggu
      if (reg.waiting) {
        promptUpdate(reg.waiting);
      }

      // Deteksi saat ada sw.js versi baru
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
