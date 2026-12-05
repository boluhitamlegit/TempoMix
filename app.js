/* ==========================================
   TempoMix v2.1 — Multi-Device, Slot Accordion & Voice Alert
   ========================================== */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getDatabase,
  ref,
  onValue,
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
let statusRef = null;
let slotsRef = null;
let historyRef = null;
let commandsRef = null;
let activeUnsubscribers = [];

// ==========================================
// 2. STATE APLIKASI & PENYIMPANAN LOKAL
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

function loadCachedJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

let devicesMap = loadCachedJson(STORAGE_DEVICES_KEY, {
  esp32_1: { id: 'esp32_1', name: 'TempoMix-01', online: false, state: 'IDLE', ip: '--' }
});

// Menyimpan memori slot untuk SETIAP perangkat agar tetap tersimpan di website
let slotsByDevice = loadCachedJson(STORAGE_SLOTS_KEY, {
  esp32_1: createDefaultSlots()
});

function saveLocalCache() {
  try {
    localStorage.setItem(STORAGE_DEVICES_KEY, JSON.stringify(devicesMap));
    localStorage.setItem(STORAGE_SLOTS_KEY, JSON.stringify(slotsByDevice));
  } catch (e) {
    console.warn('Gagal simpan cache lokal:', e);
  }
}

function getDeviceSlots(devId) {
  if (!slotsByDevice[devId] || slotsByDevice[devId].length !== 10) {
    slotsByDevice[devId] = createDefaultSlots();
  }
  return slotsByDevice[devId];
}

let activeDeviceId = localStorage.getItem('tempomix_active_device') || Object.keys(devicesMap)[0] || 'esp32_1';
if (!devicesMap[activeDeviceId]) activeDeviceId = Object.keys(devicesMap)[0] || 'esp32_1';

// State dropdown accordion mana saja yang sedang terbuka di Tab Slot Memori
let openAccordions = new Set([activeDeviceId]);
let editingTargetDeviceId = activeDeviceId;

let historyLogs = [];
let webSoundEnabled = true;
let audioCtx = null;

let prevDeviceState = 'IDLE';
let lastHeartbeatAt = 0;

function createEmptyDeviceState() {
  return {
    online: false,
    state: 'IDLE',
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

let deviceState = createEmptyDeviceState();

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
  stateBadge: document.getElementById('stateBadge'),
  espClock: document.getElementById('espClock'),
  timerDisplay: document.getElementById('timerDisplay'),
  activeMeta: document.getElementById('activeMeta'),
  stageLabel: document.getElementById('stageLabel'),
  progressPct: document.getElementById('progressPct'),
  progressFill: document.getElementById('progressFill'),

  stageBoxes: [
    document.getElementById('stageBox1'),
    document.getElementById('stageBox2'),
    document.getElementById('stageBox3')
  ],
  stageVals: [
    document.getElementById('stageVal1'),
    document.getElementById('stageVal2'),
    document.getElementById('stageVal3')
  ],

  btnStart: document.getElementById('btnStart'),
  btnPause: document.getElementById('btnPause'),
  btnEmergencyStop: document.getElementById('btnEmergencyStop'),
  btnMuteWeb: document.getElementById('btnMuteWeb'),

  estFinish: document.getElementById('estFinish'),
  slotTotalHero: document.getElementById('slotTotalHero'),
  pixelMatrix: document.getElementById('pixelMatrix'),

  relayStatus: document.getElementById('relayStatus'),
  batchCount: document.getElementById('batchCount'),
  wifiRssi: document.getElementById('wifiRssi'),
  lastSync: document.getElementById('lastSync'),

  miniHistoryBody: document.getElementById('miniHistoryBody'),
  quickSlotsList: document.getElementById('quickSlotsList'),
  miniDevTitle: document.getElementById('miniDevTitle'),
  miniDevIp: document.getElementById('miniDevIp'),
  miniDevUptime: document.getElementById('miniDevUptime'),

  slotsDeviceLabel: document.getElementById('slotsDeviceLabel'),
  btnAddSlot: document.getElementById('btnAddSlot'),
  btnSyncSlots: document.getElementById('btnSyncSlots'),
  slotsGrid: document.getElementById('slotsGrid'),

  historyDeviceLabel: document.getElementById('historyDeviceLabel'),
  historyTableBody: document.getElementById('historyTableBody'),
  btnExportCsv: document.getElementById('btnExportCsv'),

  devName: document.getElementById('devName'),
  devIdText: document.getElementById('devIdText'),
  devIp: document.getElementById('devIp'),
  devUptime: document.getElementById('devUptime'),
  btnSyncTime: document.getElementById('btnSyncTime'),
  btnOpenAddDevice: document.getElementById('btnOpenAddDevice'),
  fleetGrid: document.getElementById('fleetGrid'),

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

  dialogModal: document.getElementById('customDialogModal'),
  dialogTitle: document.getElementById('dialogTitle'),
  dialogMessage: document.getElementById('dialogMessage'),
  btnDialogCancel: document.getElementById('btnDialogCancel'),
  btnDialogOk: document.getElementById('btnDialogOk')
};

// ==========================================
// 4. HELPER FORMAT WAKTU & DIALOG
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

function getActiveDeviceName() {
  return devicesMap[activeDeviceId]?.name || activeDeviceId;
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
// 5. SUARA WEBSITE: MELODI MUSIK + GOOGLE TTS (id-ID)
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

// Melodi Auto-Pause (tet-tet...) + Suara Google
function alertAutoPause() {
  playNote(587.33, 0.00, 0.16); // D5
  playNote(783.99, 0.18, 0.25); // G5
  setTimeout(() => {
    const stageDone = deviceState.currentStage || 1;
    speakIndonesian(`Perhatian, siklus ${stageDone} selesai. Silakan lanjutkan ke siklus berikutnya.`);
  }, 480);
}

// Melodi Selesai (tet-tet-tet-teet!) + Suara Google
function alertDone() {
  playNote(523.25, 0.00, 0.14); // C5
  playNote(659.25, 0.15, 0.14); // E5
  playNote(783.99, 0.30, 0.14); // G5
  playNote(1046.5, 0.46, 0.38); // C6
  setTimeout(() => {
    speakIndonesian(`Mixing selesai. Proses pada ${getActiveDeviceName()} telah selesai.`);
  }, 900);
}

// ==========================================
// 6. NAVIGASI TAB, SWITCHER & PIXEL MATRIX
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
  if (!dom.deviceSwitcher.contains(e.target)) {
    toggleSwitcher(false);
  }
});

function initPixelMatrix() {
  if (!dom.pixelMatrix) return;
  const pattern = [
    '000010010111',
    '011110111010',
    '101001100100',
    '000001110010',
    '001011011110',
    '011101101111',
    '000010011010',
    '001011110110',
    '010101101011'
  ];

  dom.pixelMatrix.innerHTML = '';
  const cells = [];

  for (let r = 0; r < pattern.length; r++) {
    for (let c = 0; c < pattern[r].length; c++) {
      const div = document.createElement('div');
      div.className = 'px-cell';
      if (pattern[r][c] === '1') {
        div.textContent = (r + c) % 3 === 0 ? 'T' : 'M';
        cells.push(div);
      }
      dom.pixelMatrix.appendChild(div);
    }
  }

  setInterval(() => {
    if (!cells.length) return;
    const cell = cells[Math.floor(Math.random() * cells.length)];
    cell.style.opacity = cell.style.opacity === '0.2' ? '0.9' : '0.2';
  }, 600);
}

// ==========================================
// 7. RENDER UI (SWITCHER, FLEET, MONITOR, SLOTS ACCORDION, HISTORY)
// ==========================================
function renderDeviceSwitcherAndFleet() {
  const devList = Object.values(devicesMap);
  const activeDev = devicesMap[activeDeviceId] || devList[0];
  const devName = activeDev?.name || activeDeviceId;

  dom.switcherLabel.textContent = devName;
  dom.switcherDot.className = `status-dot ${deviceState.online ? 'online' : 'offline'}`;
  dom.slotsDeviceLabel.textContent = 'Semua Perangkat';
  dom.historyDeviceLabel.textContent = devName;
  dom.devName.textContent = devName;
  dom.devIdText.textContent = activeDeviceId;
  if (dom.miniDevTitle) dom.miniDevTitle.textContent = devName;

  dom.switcherList.innerHTML = devList.map(d => {
    const isAct = d.id === activeDeviceId;
    const isOn = isAct ? deviceState.online : d.online;
    return `
      <button type="button" class="switcher-item ${isAct ? 'active' : ''}" data-select-dev="${escapeHtml(d.id)}">
        <span class="switcher-item-left">
          <span class="status-dot ${isOn ? 'online' : 'offline'}"></span>
          <span class="switcher-item-name">${escapeHtml(d.name)}</span>
        </span>
        <span class="switcher-item-id">${escapeHtml(d.id)}</span>
      </button>
    `;
  }).join('');

  dom.switcherList.querySelectorAll('[data-select-dev]').forEach(btn => {
    btn.addEventListener('click', () => {
      selectDevice(btn.dataset.selectDev);
      toggleSwitcher(false);
    });
  });

  dom.fleetGrid.innerHTML = devList.map(d => {
    const isAct = d.id === activeDeviceId;
    const isOn = isAct ? deviceState.online : d.online;
    const st = isAct ? deviceState.state : (d.state || 'IDLE');
    return `
      <div class="fleet-card ${isAct ? 'active' : ''}" data-fleet-select="${escapeHtml(d.id)}">
        <div class="fleet-card-head">
          <div class="fleet-title">
            <span class="status-dot ${isOn ? 'online' : 'offline'}"></span>
            <span>${escapeHtml(d.name)}</span>
          </div>
          ${isAct ? '<span class="fleet-badge-active">AKTIF</span>' : ''}
        </div>
        <div class="fleet-meta">
          <span>ID: ${escapeHtml(d.id)}</span>
          <span>${isOn ? escapeHtml(st) : 'OFFLINE'}</span>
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
      selectDevice(card.dataset.fleetSelect);
    });
  });

  dom.fleetGrid.querySelectorAll('[data-fleet-del]').forEach(btn => {
    btn.addEventListener('click', () => deleteDevice(btn.dataset.fleetDel));
  });
}

function renderMonitor() {
  const s = deviceState;
  const activeSlots = getDeviceSlots(activeDeviceId);
  const fallbackSlot = KEYPAD_ORDER.map(i => activeSlots[i]).find(sl => sl && sl.enabled) || activeSlots[1];
  const slot = (activeSlots[s.activeSlot] && activeSlots[s.activeSlot].enabled) ? activeSlots[s.activeSlot] : fallbackSlot;
  const totalSlotSec = slot.s1 + slot.s2 + slot.s3;

  dom.connDot.className = `status-dot ${s.online ? 'online' : 'offline'}`;
  dom.connText.textContent = s.online ? 'ONLINE' : 'OFFLINE';
  dom.switcherDot.className = `status-dot ${s.online ? 'online' : 'offline'}`;

  dom.stateBadge.className = 'state-badge';
  if (s.state === 'RUNNING') {
    dom.stateBadge.classList.add('running');
    dom.stateBadge.textContent = `MIXING (SIKLUS ${s.currentStage + 1})`;
  } else if (s.state === 'AUTO_PAUSE') {
    dom.stateBadge.classList.add('autopause');
    dom.stateBadge.textContent = `AUTO-PAUSE (SIKLUS ${s.currentStage} SELESAI)`;
  } else if (s.state === 'PAUSED') {
    dom.stateBadge.classList.add('autopause');
    dom.stateBadge.textContent = 'DIJEDA MANUAL';
  } else if (s.state === 'DONE') {
    dom.stateBadge.classList.add('done');
    dom.stateBadge.textContent = 'MIXING SELESAI!';
  } else {
    dom.stateBadge.textContent = 'SIAP (IDLE)';
  }

  dom.espClock.textContent = s.clockText;
  const displaySec = s.state === 'IDLE' ? totalSlotSec : s.stageRemaining;
  dom.timerDisplay.textContent = formatMMSS(displaySec);

  dom.activeMeta.textContent = `Slot ${slot.id} (${slot.name}) • S1 ${formatMMSS(slot.s1)} → S2 ${formatMMSS(slot.s2)} → S3 ${formatMMSS(slot.s3)}`;

  dom.slotTotalHero.textContent = formatMMSS(totalSlotSec);
  dom.estFinish.textContent = s.state === 'RUNNING' ? calcEstimatedFinish(s.totalRemaining) : '--:--';

  const pct = (s.state === 'IDLE' || s.totalDuration === 0)
    ? 0
    : Math.min(100, Math.round(((s.totalDuration - s.totalRemaining) / s.totalDuration) * 100));

  dom.progressPct.textContent = `${pct}%`;
  dom.progressFill.style.width = `${pct}%`;

  if (s.state === 'IDLE') {
    dom.stageLabel.textContent = 'Menunggu mulai dari keypad atau web';
  } else if (s.state === 'AUTO_PAUSE') {
    dom.stageLabel.textContent = `Tekan LANJUT / [#] untuk Siklus ${s.currentStage + 1}`;
  } else if (s.state === 'DONE') {
    dom.stageLabel.textContent = 'Proses selesai, matikan alarm';
  } else {
    dom.stageLabel.textContent = `Sisa total seluruh siklus: ${formatMMSS(s.totalRemaining)}`;
  }

  const stageValues = [slot.s1, slot.s2, slot.s3];
  dom.stageBoxes.forEach((box, idx) => {
    dom.stageVals[idx].textContent = formatMMSS(stageValues[idx]);
    box.classList.remove('active', 'done');
    if (s.state === 'RUNNING' || s.state === 'PAUSED' || s.state === 'AUTO_PAUSE') {
      if (idx === s.currentStage) box.classList.add('active');
      else if (idx < s.currentStage) box.classList.add('done');
    }
  });

  const canStart = s.online && (s.state === 'IDLE' || s.state === 'PAUSED' || s.state === 'AUTO_PAUSE' || s.state === 'DONE');
  const canPause = s.online && s.state === 'RUNNING';
  const canStop  = s.online && (s.state === 'RUNNING' || s.state === 'PAUSED' || s.state === 'AUTO_PAUSE');

  dom.btnStart.disabled = !canStart;
  dom.btnPause.disabled = !canPause;
  dom.btnEmergencyStop.disabled = !canStop;

  if (s.state === 'PAUSED' || s.state === 'AUTO_PAUSE') {
    dom.btnStart.textContent = 'LANJUT';
  } else if (s.state === 'DONE') {
    dom.btnStart.textContent = 'MATIKAN ALARM';
  } else {
    dom.btnStart.textContent = 'START';
  }

  dom.relayStatus.textContent = s.relayOn ? 'ON' : 'OFF';
  dom.relayStatus.classList.toggle('on', s.relayOn);
  dom.batchCount.textContent = String(s.batchCount).padStart(2, '0');
  dom.wifiRssi.textContent = s.online ? `${s.rssi} dBm` : '-- dBm';
  dom.lastSync.textContent = s.lastSync;

  const ipText = s.online ? s.ip : 'Terputus';
  const upText = formatUptime(s.uptimeSec);
  dom.devIp.textContent = ipText;
  dom.devUptime.textContent = upText;
  if (dom.miniDevIp) dom.miniDevIp.textContent = ipText;
  if (dom.miniDevUptime) dom.miniDevUptime.textContent = upText;
}

function renderSlots() {
  const devList = Object.values(devicesMap);
  dom.slotsGrid.classList.add('accordion-mode');
  dom.slotsGrid.innerHTML = '';

  devList.forEach(dev => {
    const devSlots = getDeviceSlots(dev.id);
    const orderedActive = KEYPAD_ORDER.map(i => devSlots[i]).filter(sl => sl && sl.enabled);
    const canDelete = orderedActive.length > 1;
    const isOpen = openAccordions.has(dev.id);
    const isOn = dev.id === activeDeviceId ? deviceState.online : dev.online;

    const acc = document.createElement('div');
    acc.className = `slot-acc ${isOpen ? 'open' : ''}`;
    acc.innerHTML = `
      <button type="button" class="slot-acc-head" data-acc-toggle="${escapeHtml(dev.id)}">
        <span class="slot-acc-left">
          <span class="status-dot ${isOn ? 'online' : 'offline'}"></span>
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
        </div>
        <div class="slot-acc-cards">
          ${orderedActive.map(slot => {
            const total = slot.s1 + slot.s2 + slot.s3;
            return `
              <div class="slot-card">
                <div>
                  <div class="slot-card-head">
                    <span class="slot-badge">SLOT ${slot.id}</span>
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

  // Event Accordion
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
      await showAlert('BERHASIL', `Slot memori ${devicesMap[id]?.name || id} berhasil disinkronkan ke ESP32.`);
    });
  });

  dom.slotsGrid.querySelectorAll('[data-edit-slot]').forEach(btn => {
    btn.addEventListener('click', () => openEditModal(btn.dataset.editDev, Number(btn.dataset.editSlot)));
  });

  dom.slotsGrid.querySelectorAll('[data-del-slot]').forEach(btn => {
    btn.addEventListener('click', () => deleteSlot(btn.dataset.delDev, Number(btn.dataset.delSlot)));
  });

  // Render Referensi Cepat (4 Slot Aktif Pertama dari Perangkat Aktif) di Dashboard Bawah
  if (dom.quickSlotsList) {
    const activeSlots = getDeviceSlots(activeDeviceId);
    const orderedActive = KEYPAD_ORDER.map(i => activeSlots[i]).filter(sl => sl && sl.enabled);
    dom.quickSlotsList.innerHTML = orderedActive.slice(0, 4).map(slot => {
      const total = slot.s1 + slot.s2 + slot.s3;
      return `
        <div class="qslot-row">
          <div class="qslot-left">
            <span class="qslot-tag">S${slot.id}</span>
            <span>${escapeHtml(slot.name)}</span>
          </div>
          <span class="qslot-time">${formatMMSS(total)}</span>
        </div>
      `;
    }).join('');
  }
}

function renderHistory() {
  if (!historyLogs.length) {
    dom.historyTableBody.innerHTML = `<tr><td colspan="5" class="empty-cell">Belum ada riwayat produksi hari ini.</td></tr>`;
  } else {
    dom.historyTableBody.innerHTML = historyLogs.map(item => `
      <tr>
        <td>${escapeHtml(item.time || '-')}</td>
        <td>Slot ${item.slot ?? '-'}</td>
        <td>${formatMMSS(item.s1)} / ${formatMMSS(item.s2)} / ${formatMMSS(item.s3)}</td>
        <td>${formatMMSS((item.s1 || 0) + (item.s2 || 0) + (item.s3 || 0))}</td>
        <td>${escapeHtml(item.status || 'SELESAI')}</td>
      </tr>
    `).join('');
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
// 8. MANAJEMEN SLOT (TAMBAH, EDIT, HAPUS)
// ==========================================
async function pushSlotsToFirebase(devId) {
  saveLocalCache();
  if (!db) return;
  try {
    const devSlots = getDeviceSlots(devId);
    await set(ref(db, `tempomix/devices/${devId}/slots`), devSlots);
    await update(ref(db, `tempomix/devices/${devId}/commands`), { slotsUpdated: Date.now() });
  } catch (err) {
    console.error('Gagal menyimpan slot ke RTDB:', err);
    await showAlert('GAGAL', 'Gagal menyinkronkan slot ke Firebase.');
  }
}

async function addSlotForDevice(devId) {
  const devSlots = getDeviceSlots(devId);
  const nextIdx = KEYPAD_ORDER.find(i => !devSlots[i].enabled);
  if (nextIdx === undefined) {
    await showAlert('SLOT PENUH', 'Maksimal 10 slot memori (sesuai tombol 0-9 pada keypad).');
    return;
  }
  devSlots[nextIdx].enabled = true;
  openAccordions.add(devId);
  saveLocalCache();
  renderSlots();
  renderMonitor();
  await pushSlotsToFirebase(devId);
  openEditModal(devId, nextIdx);
}

async function deleteSlot(devId, slotId) {
  const devSlots = getDeviceSlots(devId);
  const activeCount = devSlots.filter(sl => sl.enabled).length;
  if (activeCount <= 1) {
    await showAlert('TIDAK BISA HAPUS', 'Minimal harus ada 1 slot memori yang aktif.');
    return;
  }
  const ok = await showConfirm(
    `HAPUS SLOT ${slotId}?`,
    `Slot ${slotId} (${devSlots[slotId].name}) pada ${devicesMap[devId]?.name || devId} akan dinonaktifkan.`,
    'YA, HAPUS',
    true
  );
  if (!ok) return;

  devSlots[slotId].enabled = false;
  saveLocalCache();
  renderSlots();
  renderMonitor();
  await pushSlotsToFirebase(devId);
}

function openEditModal(devId, slotId) {
  const devSlots = getDeviceSlots(devId);
  const slot = devSlots[slotId];
  if (!slot) return;
  editingTargetDeviceId = devId;
  dom.editSlotIdx.value = slot.id;
  dom.modalTitle.textContent = `Edit Slot ${slot.id} (${devicesMap[devId]?.name || devId})`;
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
  renderMonitor();
  closeEditModal();
  await pushSlotsToFirebase(editingTargetDeviceId);
});

// ==========================================
// 9. MANAJEMEN PERANGKAT (TAMBAH, PILIH, HAPUS)
// ==========================================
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
  devicesMap[devId] = { id: devId, name: devName, online: false, state: 'IDLE', ip: '--' };
  slotsByDevice[devId] = newSlots;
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

  selectDevice(devId);
});

async function deleteDevice(devId) {
  if (Object.keys(devicesMap).length <= 1) {
    await showAlert('TIDAK BISA HAPUS', 'Minimal harus ada 1 perangkat terdaftar.');
    return;
  }
  const devName = devicesMap[devId]?.name || devId;
  const ok = await showConfirm(
    `HAPUS ${devName}?`,
    `Data konfigurasi dan riwayat untuk "${devId}" akan dihapus dari Firebase.`,
    'YA, HAPUS',
    true
  );
  if (!ok) return;

  delete devicesMap[devId];
  delete slotsByDevice[devId];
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
    selectDevice(Object.keys(devicesMap)[0]);
  } else {
    renderDeviceSwitcherAndFleet();
    renderSlots();
  }
}

function selectDevice(devId) {
  if (!devicesMap[devId]) return;
  activeDeviceId = devId;
  localStorage.setItem('tempomix_active_device', activeDeviceId);
  openAccordions.add(devId);

  deviceState = createEmptyDeviceState();
  historyLogs = [];
  prevDeviceState = 'IDLE';
  lastHeartbeatAt = 0;

  renderDeviceSwitcherAndFleet();
  renderSlots();
  renderHistory();
  renderMonitor();

  if (db) bindActiveDeviceListeners(activeDeviceId);
}

// ==========================================
// 10. FIREBASE RTDB LISTENERS (MULTI-DEVICE)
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

function bindActiveDeviceListeners(devId) {
  activeUnsubscribers.forEach(unsub => unsub());
  activeUnsubscribers = [];

  const basePath = `tempomix/devices/${devId}`;
  statusRef   = ref(db, `${basePath}/status`);
  slotsRef    = ref(db, `${basePath}/slots`);
  historyRef  = ref(db, `${basePath}/history`);
  commandsRef = ref(db, `${basePath}/commands`);

  const unsubStatus = onValue(statusRef, (snapshot) => {
    const data = snapshot.val();
    if (!data) return;

    lastHeartbeatAt = Date.now();
    deviceState = {
      ...deviceState,
      online: true,
      state: data.state ?? 'IDLE',
      activeSlot: data.activeSlot ?? 1,
      currentStage: data.currentStage ?? 0,
      stageRemaining: data.stageRemaining ?? 0,
      totalRemaining: data.totalRemaining ?? 0,
      totalDuration: data.totalDuration ?? 0,
      relayOn: Boolean(data.relayOn),
      batchCount: data.batchCount ?? 0,
      rssi: data.rssi ?? 0,
      ip: data.ip ?? '--',
      uptimeSec: data.uptimeSec ?? 0,
      clockText: data.clockText ?? '-- --:--',
      lastSync: new Date().toTimeString().slice(0, 8)
    };

    if (devicesMap[devId]) {
      devicesMap[devId].online = true;
      devicesMap[devId].state = deviceState.state;
      devicesMap[devId].ip = deviceState.ip;
    }

    if (deviceState.state !== prevDeviceState) {
      if (deviceState.state === 'AUTO_PAUSE') alertAutoPause();
      if (deviceState.state === 'DONE') alertDone();
      prevDeviceState = deviceState.state;
    }

    renderMonitor();
    renderDeviceSwitcherAndFleet();
  });

  const unsubHistory = onValue(historyRef, (snapshot) => {
    const data = snapshot.val();
    historyLogs = data ? Object.values(data).reverse() : [];
    renderHistory();
  });

  activeUnsubscribers.push(unsubStatus, unsubHistory);
}

function initFirebase() {
  try {
    const app = initializeApp(firebaseConfig);
    db = getDatabase(app);
  } catch (err) {
    console.error('Inisialisasi Firebase gagal:', err);
    return;
  }

  const devicesRootRef = ref(db, 'tempomix/devices');
  onValue(devicesRootRef, (snapshot) => {
    const data = snapshot.val();
    if (!data) {
      set(ref(db, 'tempomix/devices/esp32_1/meta'), { name: 'TempoMix-01', createdAt: Date.now() });
      set(ref(db, 'tempomix/devices/esp32_1/slots'), getDeviceSlots('esp32_1'));
      return;
    }

    const updatedMap = {};
    Object.keys(data).forEach(id => {
      const node = data[id] || {};
      const prev = devicesMap[id];
      updatedMap[id] = {
        id,
        name: node.meta?.name || id,
        online: prev ? prev.online : false,
        state: node.status?.state || 'IDLE',
        ip: node.status?.ip || '--'
      };
      if (node.slots) {
        const parsed = normalizeSlotsArray(node.slots);
        if (parsed) slotsByDevice[id] = parsed;
      }
    });

    devicesMap = updatedMap;
    saveLocalCache();

    if (!devicesMap[activeDeviceId]) {
      activeDeviceId = Object.keys(devicesMap)[0];
      localStorage.setItem('tempomix_active_device', activeDeviceId);
      bindActiveDeviceListeners(activeDeviceId);
    }
    renderDeviceSwitcherAndFleet();
    renderSlots();
    renderMonitor();
  });

  bindActiveDeviceListeners(activeDeviceId);

  setInterval(() => {
    if (deviceState.online && Date.now() - lastHeartbeatAt > 6000) {
      deviceState.online = false;
      if (devicesMap[activeDeviceId]) devicesMap[activeDeviceId].online = false;
      renderMonitor();
      renderDeviceSwitcherAndFleet();
    }
  }, 2000);
}

// ==========================================
// 11. AKSI TOMBOL KE FIREBASE RTDB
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

dom.btnStart.addEventListener('click', async () => {
  if (!db || !commandsRef) return;
  if (deviceState.state !== 'DONE') {
    const isIdle = deviceState.state === 'IDLE';
    const ok = await showConfirm(
      isIdle ? 'MULAI MIXING?' : 'LANJUTKAN MIXING?',
      isIdle
        ? `Pastikan area ${getActiveDeviceName()} aman. Mulai proses mixing sekarang?`
        : 'Lanjutkan proses mixing ke siklus berikutnya?',
      isIdle ? 'YA, MULAI' : 'YA, LANJUT'
    );
    if (!ok) return;
  }
  try {
    await update(commandsRef, { remoteStart: true, cmdAt: Date.now() });
  } catch (err) {
    console.error('Gagal kirim START:', err);
    await showAlert('GAGAL', 'Gagal mengirim perintah START ke Firebase.');
  }
});

dom.btnPause.addEventListener('click', async () => {
  if (!db || !commandsRef) return;
  try {
    await update(commandsRef, { remotePause: true, cmdAt: Date.now() });
  } catch (err) {
    console.error('Gagal kirim JEDA:', err);
    await showAlert('GAGAL', 'Gagal mengirim perintah JEDA ke Firebase.');
  }
});

dom.btnEmergencyStop.addEventListener('click', async () => {
  if (!db || !commandsRef) return;
  const ok = await showConfirm(
    'STOP DARURAT!',
    `Matikan kontaktor ${getActiveDeviceName()} sekarang juga?`,
    'MATIKAN SEKARANG',
    true
  );
  if (!ok) return;
  try {
    await update(commandsRef, { emergencyStop: true, stopAt: Date.now() });
  } catch (err) {
    console.error('Gagal kirim STOP DARURAT:', err);
    await showAlert('GAGAL', 'Gagal mengirim perintah STOP ke Firebase.');
  }
});



dom.btnSyncTime.addEventListener('click', async () => {
  if (!db || !commandsRef) return;
  try {
    await update(commandsRef, { syncTime: Date.now() });
    await showAlert('TERKIRIM', `Perintah sinkronisasi jam NTP dikirim ke ${getActiveDeviceName()}.`);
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

// ==========================================
// 12. INISIALISASI
// ==========================================
if ('speechSynthesis' in window) {
  window.speechSynthesis.getVoices();
}
initPixelMatrix();
renderDeviceSwitcherAndFleet();
renderSlots();
renderHistory();
renderMonitor();
initFirebase();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js'));
}
