/* ═══════════════════════════════════════════════════════════════════════════
   Attendance Kiosk — Professional Frontend
   ═══════════════════════════════════════════════════════════════════════════ */

'use strict';

const api = window.kioskApi;

// ─── Constants ──────────────────────────────────────────────────────────────
const MODE = { CODE: 'code', FP: 'fingerprint', CAM: 'camera' };
const RESULT_AUTO_RESET_MS = 7000;
const LOOKUP_DEBOUNCE_MS = 280;
const DIR_RENDER_LIMIT = 80;
const AUTO_GOOD_FRAMES_NEEDED = 3;
const AUTO_LOOP_MS = 700;
const AUTO_PUNCH_COOLDOWN_MS = 8000;
// After a punch (or "already recorded") the same employee is not recognised again for a minute; matches the kiosk's
// 60-second minimum between punches.
const FACE_COOLDOWN_MS = 60 * 1000;
// Standard checkout list (default). The server side of the kiosk sends the active list in state.outReasons:
// with the company option "three exit buttons" it is Duty Off / Personal Out / Office Work only.
const CHECKOUT_REASONS = [
  'End of Shift', 'Lunch Break', 'Tea Break', 'Official Duty', 'Client Meeting', 'Site Visit',
  'Personal Work', 'Medical Appointment', 'Emergency Leave', 'Half-Day Leave', 'Sick Leave', 'Prayer',
];
const activeCheckoutReasons = () => (Array.isArray(kioskState?.outReasons) && kioskState.outReasons.length ? kioskState.outReasons : CHECKOUT_REASONS);
const CHECKOUT_REASON_HINTS = {
  'Duty Off': 'Finished for the day',
  'Personal Out': 'Personal exit, back later (counts against your allowance)',
  'Office Work': 'Out on company work, no effect on attendance',
};

// ─── Application State ──────────────────────────────────────────────────────
let kioskState = null;

// The readable theme is the default; "Classic dark theme" (kiosk settings) restores the original palette.
function applyKioskTheme() {
  const classic = !!kioskState?.terminal?.classicTheme;
  if (classic) document.documentElement.setAttribute('data-theme', 'classic');
  else document.documentElement.removeAttribute('data-theme');
}
let activeMode = MODE.FP;
let preview = null;          // from kiosk:lookup-employee
let cameraStream = null;
let lookupTimer = null;
let resetTimer = null;
let countdownRaf = null;
let countdownStart = null;
let fpBusy = false;
let cameraPunchBusy = false;
let autoCaptureTimer = null;
let autoCaptureGoodFrames = 0;
let autoCaptureIsPunching = false;
let autoCaptureHoldUntil = 0;
let autoCaptureAwaitingFaceExit = false;
// 1-on-1 live face check by default; Multi-Face walk-through only when an administrator allowed it (low assurance).
let kioskCamMode = 'single';
let multiFaceTimer = null;
const employeeSessions = new Map();
let nextTrackId = 1;
let messageResolver = null;
let messagePreviousFocus = null;
let maintenanceConfirmResolver = null;
let maintenanceConfirmStep = 1;
let maintenancePreviousFocus = null;

// ─── DOM Cache ───────────────────────────────────────────────────────────────
const el = {
  // header
  terminalLine:   id('terminalLine'),
  clockTime:      id('clockTime'),
  clockDate:      id('clockDate'),
  pillBridge:     id('pillBridge'),
  pillOnline:     id('pillOnline'),
  pillSync:       id('pillSync'),
  settingsBtn:    id('settingsBtn'),
  regBanner:      id('regBanner'),
  regBannerBtn:   id('regBannerBtn'),
  exitBtn:        id('exitBtn'),
  pinOverlay:     id('pinOverlay'),
  pinTitle:       id('pinTitle'),
  pinText:        id('pinText'),
  pinLabel:       id('pinLabel'),
  pinInput:       id('pinInput'),
  pinConfirmField:id('pinConfirmField'),
  pinConfirmInput:id('pinConfirmInput'),
  pinError:       id('pinError'),
  pinHint:        id('pinHint'),
  pinShow:        id('pinShow'),
  pinCancel:      id('pinCancel'),
  pinClose:       id('pinClose'),
  pinConfirm:     id('pinConfirm'),
  modeNav:        id('modeNav'),
  codeModeBtn:    id('codeModeBtn'),
  // stats
  statIn:         id('statIn'),
  statOut:        id('statOut'),
  statTotal:      id('statTotal'),
  statPending:    id('statPending'),
  syncStatus:     id('syncStatus'),
  syncBtn:        id('syncBtn'),
  // input panel
  empPreview:     id('empPreview'),
  empAvatar:      id('empAvatar'),
  avatarInitial:  id('avatarInitial'),
  empName:        id('empName'),
  empMeta:        id('empMeta'),
  empPunchState:  id('empPunchState'),
  codeInput:      id('codeInput'),
  codeClearBtn:   id('codeClearBtn'),
  codeInputWrap:  id('codeInputWrap'),
  keypad:         id('keypad'),
  punchBtn:       id('punchBtn'),
  punchLabel:     id('punchLabel'),
  punchSub:       id('punchSub'),
  fpArea:         id('fpArea'),
  fpOrb:          id('fpOrb'),
  fpInstruction:  id('fpInstruction'),
  fpQualityFill:  id('fpQualityFill'),
  fpPreviewCard:  id('fpPreviewCard'),
  fpPreviewCanvas:id('fpPreviewCanvas'),
  fpPreviewStatus:id('fpPreviewStatus'),
  fpPreviewMeta:  id('fpPreviewMeta'),
  fpScanBtn:      id('fpScanBtn'),
  fpTestBtn:      id('fpTestBtn'),
  camCaptureBtn:  id('camCaptureBtn'),
  // center
  centerPanel:    id('centerPanel'),
  cameraStack:    id('cameraStack'),
  cameraView:     id('cameraView'),
  kioskCamModeBar:id('kioskCamModeBar'),
  btnModeMultiFace:id('btnModeMultiFace'),
  btnModeSingleFace:id('btnModeSingleFace'),
  multiFaceCanvas:id('multiFaceCanvas'),
  webcamEl:       id('webcamEl'),
  ipcamEl:        id('ipcamEl'),
  snapCanvas:     id('snapCanvas'),
  capturedPhotoCard:id('capturedPhotoCard'),
  capturedPhotoImg:id('capturedPhotoImg'),
  camSourceBadge: id('camSourceBadge'),
  camAutoStatus:  id('camAutoStatus'),
  camAutoLabel:   id('camAutoLabel'),
  livenessRail:   id('livenessRail'),
  livenessAction: id('livenessAction'),
  resultCard:     id('resultCard'),
  resultIcon:     id('resultIcon'),
  resultState:    id('resultState'),
  resultEmployee: id('resultEmployee'),
  resultAvatar:   id('resultAvatar'),
  resultEmpName:  id('resultEmpName'),
  resultEmpMeta:  id('resultEmpMeta'),
  resultName:     id('resultName'),
  resultDetail:   id('resultDetail'),
  resultTime:     id('resultTime'),
  resultMeta:     id('resultMeta'),
  resultCountdown:id('resultCountdown'),
  countdownBar:   id('countdownBar'),
  todayFeed:      id('todayFeed'),
  todayDateLabel: id('todayDateLabel'),
  // activity panel
  dirCount:       id('dirCount'),
  dirSearch:      id('dirSearch'),
  dirList:        id('dirList'),
  eventLog:       id('eventLog'),
  checkoutReasonOverlay:id('checkoutReasonOverlay'),
  checkoutReasonCancel: id('checkoutReasonCancel'),
  checkoutReasonEmployee:id('checkoutReasonEmployee'),
  checkoutReasonList:   id('checkoutReasonList'),
  messageOverlay: id('messageOverlay'),
  messageDialog: id('messageDialog'),
  messageClose: id('messageClose'),
  messageEyebrow: id('messageEyebrow'),
  messageTitle: id('messageTitle'),
  messageText: id('messageText'),
  messageDetail: id('messageDetail'),
  messageCancel: id('messageCancel'),
  messageConfirm: id('messageConfirm'),
  maintenanceConfirmOverlay: id('maintenanceConfirmOverlay'),
  maintenanceConfirmDialog: id('maintenanceConfirmDialog'),
  maintenanceConfirmClose: id('maintenanceConfirmClose'),
  maintenanceConfirmStep: id('maintenanceConfirmStep'),
  maintenanceConfirmMessage: id('maintenanceConfirmMessage'),
  maintenanceConfirmCancel: id('maintenanceConfirmCancel'),
  maintenanceConfirmContinue: id('maintenanceConfirmContinue'),
  // settings
  settingsOverlay:id('settingsOverlay'),
  settingsClose:  id('settingsClose'),
  stRegStatus:    id('stRegStatus'),
  stRegForm:      id('stRegForm'),
  stRegServer:    id('stRegServer'),
  stRegMethodCode:    id('stRegMethodCode'),
  stRegMethodAccount: id('stRegMethodAccount'),
  stRegCodeFields:    id('stRegCodeFields'),
  stRegAccountFields: id('stRegAccountFields'),
  stRegSetupCode:     id('stRegSetupCode'),
  stRegCodePreview:   id('stRegCodePreview'),
  stRegServerUrl: id('stRegServerUrl'),
  stRegEmail:     id('stRegEmail'),
  stRegPassword:  id('stRegPassword'),
  stRegister:     id('stRegister'),
  stUnregister:   id('stUnregister'),
  stTerminalId:   id('stTerminalId'),
  stLocation:     id('stLocation'),
  stBranchId:     id('stBranchId'),
  stCameraSource: id('stCameraSource'),
  stIpCameraFields: id('stIpCameraFields'),
  stOutCameraReason: id('stOutCameraReason'),
  appVersion:     id('appVersion'),
  cameraView2:    id('cameraView2'),
  ipcamEl2:       id('ipcamEl2'),
  multiFaceCanvas2: id('multiFaceCanvas2'),
  camSourceBadge2: id('camSourceBadge2'),
  camDirectionTag: id('camDirectionTag'),
  camDirectionTag2: id('camDirectionTag2'),
  camSelectBar:   id('camSelectBar'),
  stAllowCodeOnlyPunch: id('stAllowCodeOnlyPunch'),
  stAllowMultiFace: id('stAllowMultiFace'),
  stAllowUnverifiedBridge: id('stAllowUnverifiedBridge'),
  stChangePin:    id('stChangePin'),
  stReqCodeFp:    id('stReqCodeFp'),
  stReqCodeCam:   id('stReqCodeCam'),
  stAutoCaptureCamera: id('stAutoCaptureCamera'),
  stAutoFullscreen:id('stAutoFullscreen'),
  stClassicTheme: id('stClassicTheme'),
  stSyncInfo:     id('stSyncInfo'),
  stEventsLog:    id('stEventsLog'),
  stStartBridge:  id('stStartBridge'),
  stTestScanner:  id('stTestScanner'),
  stClearAttendanceCache: id('stClearAttendanceCache'),
  stSave:         id('stSave'),
};

function id(name) { return document.getElementById(name); }

// ─── Clock ───────────────────────────────────────────────────────────────────
function startClock() {
  function tick() {
    const now = new Date();
    el.clockTime.textContent = now.toLocaleTimeString('en-GB', { hour12: false });
    el.clockDate.textContent = now.toLocaleDateString('en-GB', {
      weekday: 'long', day: '2-digit', month: 'short', year: 'numeric'
    });
  }
  tick();
  setInterval(tick, 1000);
}

// ─── Mode Switching ──────────────────────────────────────────────────────────
function setMode(mode) {
  if (mode === MODE.CODE && !kioskState?.terminal?.allowCodeOnlyPunch) mode = MODE.FP;
  activeMode = mode;

  // Update tab active state
  document.querySelectorAll('.mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });

  // Show/hide panels
  const isCode = mode === MODE.CODE;
  const isFp   = mode === MODE.FP;
  const isCam  = mode === MODE.CAM;

  const autoCapture = isCam && isAutoCaptureEnabled();
  el.codeInputWrap.classList.toggle('hidden', false); // always show code field
  el.keypad.classList.toggle('hidden', isFp);
  el.punchBtn.classList.toggle('hidden', isFp || isCam);
  el.fpArea.classList.toggle('hidden', !isFp);
  el.fpScanBtn.classList.toggle('hidden', !isFp);
  el.fpTestBtn.classList.toggle('hidden', !isFp);
  el.camCaptureBtn.classList.toggle('hidden', !isCam);
  el.cameraStack.classList.toggle('hidden', !isCam);
  el.centerPanel?.classList.toggle('camera-active', isCam);

  if (isCam) {
    startCamera();
    setKioskCamMode(kioskCamMode || 'single');
  } else {
    stopCamera();
    stopAutoCapture();
    stopMultiFaceLoop();
  }

  if (!isFp) {
    setFpOrb('idle');
  }

  // Mode-specific hints
  if (isCode) {
    el.punchSub.textContent = preview
      ? (preview.action === 'OUT' ? 'Tap to record punch OUT' : 'Tap to record punch IN')
      : 'Enter code above then tap to punch';
    el.codeInput.focus();
  }
  if (isFp) {
    el.fpInstruction.textContent = kioskState?.terminal?.requireCodeWithFingerprint
      ? 'Enter code above, then scan fingerprint'
      : 'Place finger on reader or enter code to narrow search';
    setFpOrb('idle');
  }
  if (isCam) {
    resetResultToIdle();
  } else if (el.resultCard.classList.contains('idle')) {
    resetResultToIdle();
  }
}

function applyModeSecurity() {
  const allowMulti = multiFaceAllowed();
  el.btnModeMultiFace?.classList.toggle('hidden', !allowMulti);
  el.btnModeSingleFace?.classList.toggle('hidden', !allowMulti);
  if (!allowMulti && kioskCamMode === 'multi') {
    if (activeMode === MODE.CAM) setKioskCamMode('single');
    else kioskCamMode = 'single';
  }
  const allowCodeOnlyPunch = !!kioskState?.terminal?.allowCodeOnlyPunch;
  el.codeModeBtn.classList.toggle('hidden', !allowCodeOnlyPunch);
  el.codeModeBtn.setAttribute('aria-hidden', String(!allowCodeOnlyPunch));
  if (!allowCodeOnlyPunch && activeMode === MODE.CODE) {
    el.codeInput.value = '';
    clearPreview();
    setMode(MODE.FP);
  }
}

// ─── Employee Lookup (real-time preview) ─────────────────────────────────────
function scheduleEmployeeLookup() {
  clearTimeout(lookupTimer);
  const code = el.codeInput.value.trim();
  if (!code) {
    clearPreview();
    return;
  }
  lookupTimer = setTimeout(() => performLookup(code), LOOKUP_DEBOUNCE_MS);
}

async function performLookup(code) {
  try {
    const result = await api.lookupEmployee(code);
    if (result.found) {
      preview = result;
      renderPreview(result);
    } else {
      preview = null;
      renderPreviewNotFound(code);
    }
    updatePunchBtn();
  } catch {}
}

function renderPreview(result) {
  const { employee, action, todayLog, fingerprintCount } = result;
  el.empPreview.className = `emp-preview found ${action === 'OUT' ? 'action-out' : ''}`;

  // Avatar: photo or initials
  const initials = (employee.fullName || '?').split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const pictureUrl = safeImageUrl(employee.pictureUrl);
  if (pictureUrl) {
    el.empAvatar.innerHTML = `<img src="${esc(pictureUrl)}" alt="" />`;
  } else {
    const color = action === 'OUT' ? 'var(--blue)' : 'var(--em)';
    el.avatarInitial.innerHTML = '';
    el.avatarInitial.style.color = color;
    el.avatarInitial.textContent = initials;
    el.empAvatar.innerHTML = '';
    el.empAvatar.appendChild(el.avatarInitial);
  }

  el.empName.textContent = employee.fullName || '—';

  const parts = [employee.employeeCode, employee.designationName, employee.branchName].filter(Boolean);
  el.empMeta.textContent = parts.join(' · ') || '—';

  // Punch state badge
  el.empPunchState.className = '';
  if (todayLog?.punchIn && !todayLog?.punchOut) {
    const lastReturnAt = Array.isArray(todayLog.breaks) ? todayLog.breaks.at(-1)?.returnAt : '';
    el.empPunchState.className = 'emp-punch-state in-state';
    el.empPunchState.textContent = `● IN since ${(lastReturnAt || todayLog.punchIn)?.slice(0,5)}`;
  } else if (todayLog?.punchOut && todayLog?.canReturn) {
    el.empPunchState.className = 'emp-punch-state out-state';
    el.empPunchState.textContent = `● ${todayLog.outReason?.toUpperCase()} since ${todayLog.punchOut?.slice(0,5)} — verify to return`;
  } else if (todayLog?.punchOut) {
    el.empPunchState.className = 'emp-punch-state out-state';
    el.empPunchState.textContent = `● OUT at ${todayLog.punchOut?.slice(0,5)}`;
  } else {
    el.empPunchState.textContent = '';
  }
}

function renderPreviewNotFound(code) {
  el.empPreview.className = 'emp-preview';
  el.empAvatar.innerHTML = `<div class="avatar-initial" id="avatarInitial" style="color:var(--t4)">
    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.4">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>
    </svg></div>`;
  el.empName.textContent = '—';
  el.empMeta.textContent = `No match found for "${code}"`;
  el.empPunchState.className = '';
  el.empPunchState.textContent = '';
}

function clearPreview() {
  preview = null;
  el.empPreview.className = 'emp-preview';
  el.empAvatar.innerHTML = `<div class="avatar-initial" id="avatarInitial">
    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.5">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>
    </svg></div>`;
  el.empName.textContent = '—';
  el.empMeta.textContent = 'Enter code to identify employee';
  el.empPunchState.className = '';
  el.empPunchState.textContent = '';
  el.punchLabel.textContent = 'PUNCH IN / OUT';
  el.punchSub.textContent = 'Enter employee code above';
}

function updatePunchBtn() {
  if (!preview) {
    el.punchLabel.textContent = 'PUNCH IN / OUT';
    el.punchSub.textContent = 'Enter employee code above';
    el.punchBtn.style.background = '';
    return;
  }
  if (preview.action === 'OUT') {
    el.punchLabel.textContent = `PUNCH OUT  ·  ${preview.employee.fullName.split(' ')[0]}`;
    el.punchSub.textContent = `Currently punched in · Tap to record departure`;
    el.punchBtn.style.background = 'linear-gradient(135deg, var(--blue-dark), var(--blue))';
    el.punchBtn.style.boxShadow = '0 4px 20px rgba(59,130,246,0.3)';
  } else {
    el.punchLabel.textContent = `PUNCH IN  ·  ${preview.employee.fullName.split(' ')[0]}`;
    el.punchSub.textContent = `Not yet punched today · Tap to record arrival`;
    el.punchBtn.style.background = '';
    el.punchBtn.style.boxShadow = '';
  }
}

// ─── Fingerprint Orb States ──────────────────────────────────────────────────
function setFpOrb(state, instruction) {
  el.fpOrb.className = `fp-orb ${state}`;
  if (instruction) el.fpInstruction.textContent = instruction;
  if (state === 'idle') {
    el.fpQualityFill.style.width = '0%';
  }
}

function resetFingerprintPreview(message = 'Run Test Fingerprint Scanner.') {
  const canvas = el.fpPreviewCanvas;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
  gradient.addColorStop(0, '#020617');
  gradient.addColorStop(1, '#0f172a');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
  ctx.lineWidth = 1;
  for (let x = 12; x < canvas.width; x += 18) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x - 18, canvas.height);
    ctx.stroke();
  }
  el.fpPreviewCard.className = 'fp-preview-card';
  el.fpPreviewStatus.textContent = 'No scan yet';
  el.fpPreviewMeta.textContent = message;
}

function renderFingerprintPreview(result, statusText = 'Captured') {
  const canvas = el.fpPreviewCanvas;
  const ctx = canvas.getContext('2d');
  const quality = Number(result?.quality || 0);
  const provider = result?.provider || result?.device?.provider || 'reader';

  if (result?.imageBase64 && result?.imageWidth > 0 && result?.imageHeight > 0) {
    drawRawFingerprintImage(ctx, canvas, result.imageBase64, result.imageWidth, result.imageHeight);
    el.fpPreviewMeta.textContent = `${provider} image ${result.imageWidth}x${result.imageHeight} · ${quality || '--'}% quality`;
  } else {
    drawTemplateFingerprintPreview(ctx, canvas, result?.templateSeed || '', quality);
    el.fpPreviewMeta.textContent = `${provider} template captured · ${result?.templateLength || 0} chars · ${quality || '--'}% quality`;
  }

  el.fpPreviewCard.className = 'fp-preview-card ok';
  el.fpPreviewStatus.textContent = statusText;
}

function hasFingerprintPreview(result) {
  return !!(
    result?.imageBase64 ||
    result?.templateSeed ||
    result?.templateLength ||
    result?.quality
  );
}

function renderFingerprintPreviewError(message) {
  resetFingerprintPreview(message || 'Capture failed.');
  el.fpPreviewCard.className = 'fp-preview-card err';
  el.fpPreviewStatus.textContent = 'Failed';
}

function drawRawFingerprintImage(ctx, canvas, imageBase64, width, height) {
  const raw = atob(imageBase64);
  const source = ctx.createImageData(width, height);
  for (let i = 0; i < width * height; i++) {
    const value = raw.charCodeAt(i) || 0;
    source.data[i * 4] = value;
    source.data[i * 4 + 1] = value;
    source.data[i * 4 + 2] = value;
    source.data[i * 4 + 3] = 255;
  }

  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  offscreen.getContext('2d').putImageData(source, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = '#020617';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const scale = Math.min(canvas.width / width, canvas.height / height);
  const drawW = Math.max(1, Math.round(width * scale));
  const drawH = Math.max(1, Math.round(height * scale));
  const dx = Math.round((canvas.width - drawW) / 2);
  const dy = Math.round((canvas.height - drawH) / 2);
  ctx.drawImage(offscreen, dx, dy, drawW, drawH);
}

function drawTemplateFingerprintPreview(ctx, canvas, templateSeed, quality) {
  ctx.fillStyle = '#020617';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const bytes = templateSeed
    ? Array.from(templateSeed).map(ch => ch.charCodeAt(0))
    : Array.from({ length: 96 }, (_, i) => (i * 37 + 91) % 255);

  ctx.lineWidth = 1.5;
  for (let i = 0; i < 18; i++) {
    const seed = bytes[i % bytes.length] || 1;
    const cx = canvas.width / 2 + ((bytes[(i + 7) % bytes.length] || 0) % 15) - 7;
    const cy = canvas.height / 2 + ((bytes[(i + 13) % bytes.length] || 0) % 11) - 5;
    const rx = 12 + ((seed + i * 3) % 36);
    const ry = 8 + ((seed + i * 5) % 27);
    ctx.strokeStyle = `rgba(${90 + (seed % 80)}, ${145 + (seed % 80)}, ${130 + (seed % 70)}, ${0.18 + Math.min(quality || 60, 100) / 180})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, (seed % 90) * Math.PI / 180, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.fillStyle = quality >= 60 ? 'rgba(52, 211, 153, 0.9)' : 'rgba(245, 158, 11, 0.9)';
  ctx.fillRect(8, canvas.height - 10, Math.max(8, Math.min(canvas.width - 16, (quality || 50) / 100 * (canvas.width - 16))), 3);
}

// ─── Camera ──────────────────────────────────────────────────────────────────
// An rtsp:// camera is real video (FFmpeg decodes it at ~12 fps), so face detection, the liveness head-turn challenge
// and recognition run on it like on a webcam. JPEG/MJPEG http URLs stay evidence-only: a still image or a picture
// refreshed now and then cannot show the head turning, so it cannot prove the person is live.
const isLiveIpCameraUrl = url => /^rtsps?:\/\//i.test(String(url || '').trim());
const DIRECTION_TAGS = { both: 'IN · OUT', in: 'IN', out: 'OUT' };
// Settings → Camera: source "webcam" or "ip" with up to two IP cameras, each In & Out / In only / Out only.
let selectedCameraIndex = 0;            // camera used by the 1-on-1 challenge when two are configured
const tileTrackers = [new Map(), new Map()];
const tileBusy = [false, false];
// The visible <img> changes ~12 times a second and is blank while each new frame decodes, so face detection, the
// identity embedding and the evidence photo read a canvas that only ever holds a fully decoded frame.
const ipFrameCanvases = [1, 2].map(n => Object.assign(document.createElement('canvas'), { id: `ipcamFrame${n}`, width: 0, height: 0 }));
const pendingFrames = [null, null];
const decodingFrames = [false, false];
function resetIpFrames() {
  ipFrameCanvases.forEach((canvas, index) => { canvas.width = 0; canvas.height = 0; pendingFrames[index] = null; });
}
async function decodeIpFrame(index, dataUrl) {
  pendingFrames[index] = dataUrl;
  if (decodingFrames[index]) return;
  decodingFrames[index] = true;
  try {
    while (pendingFrames[index]) {
      const url = pendingFrames[index];
      pendingFrames[index] = null;
      const image = new Image();
      image.src = url;
      try { await image.decode(); } catch { continue; }
      const canvas = ipFrameCanvases[index];
      if (canvas.width !== image.naturalWidth || canvas.height !== image.naturalHeight) {
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
      }
      canvas.getContext('2d').drawImage(image, 0, 0);
    }
  } finally {
    decodingFrames[index] = false;
  }
}
function activeIpCameras() {
  const terminal = kioskState?.terminal;
  return terminal?.cameraSource === 'ip' ? (terminal.ipCameras || []).filter(camera => camera.url) : [];
}
function tileElements(index) {
  return index === 0
    ? { index: 0, view: el.cameraView, img: el.ipcamEl, frame: ipFrameCanvases[0], canvas: el.multiFaceCanvas, badge: el.camSourceBadge, tag: el.camDirectionTag, trackers: tileTrackers[0] }
    : { index: 1, view: el.cameraView2, img: el.ipcamEl2, frame: ipFrameCanvases[1], canvas: el.multiFaceCanvas2, badge: el.camSourceBadge2, tag: el.camDirectionTag2, trackers: tileTrackers[1] };
}
/** Tiles on screen: the webcam; both IP cameras in Multi-Face mode; or the selected IP camera in the 1-on-1 challenge. */
function cameraTiles() {
  const cameras = activeIpCameras();
  if (!cameras.length) return [{ camera: null, ...tileElements(0), source: el.webcamEl }];
  if (kioskCamMode !== 'multi' || cameras.length === 1) {
    return [{ camera: cameras[Math.min(selectedCameraIndex, cameras.length - 1)], ...tileElements(0), source: ipFrameCanvases[0] }];
  }
  return cameras.slice(0, 2).map((camera, index) => ({ camera, ...tileElements(index), source: ipFrameCanvases[index] }));
}
const selectedTile = () => cameraTiles()[0];
// rtsp:// cameras and the webcam are live video; snapshot / MJPEG URLs only attach a photo.
const tileFaceAllowed = tile => !tile.camera || isLiveIpCameraUrl(tile.camera.url);
function ipCameraFaceAllowed() { return tileFaceAllowed(selectedTile()); }
/** The element face detection reads from: the selected IP camera picture, or the local webcam. */
function faceSource() { return selectedTile().source; }
const sourceLabel = source => source === el.webcamEl ? 'webcam' : 'ip-camera';
const cameraMeta = tile => ({ camera: tile.camera ? 'ip-camera' : 'webcam', ...(tile.camera ? { cameraId: tile.camera.id } : {}) });

function renderCameraLayout(tiles = cameraTiles()) {
  const dual = tiles.length > 1;
  el.cameraView2?.classList.toggle('hidden', !dual);
  el.cameraStack?.classList.toggle('dual-cams', dual);
  [0, 1].forEach(index => {
    const { tag } = tileElements(index);
    const camera = tiles[index]?.camera;
    if (!tag) return;
    tag.classList.toggle('hidden', !camera);
    if (camera) {
      tag.dataset.direction = camera.direction;
      tag.textContent = DIRECTION_TAGS[camera.direction] || '';
    }
  });
  const cameras = activeIpCameras();
  const showSelect = cameras.length > 1 && kioskCamMode !== 'multi';
  if (!el.camSelectBar) return;
  el.camSelectBar.classList.toggle('hidden', !showSelect);
  const current = Math.min(selectedCameraIndex, cameras.length - 1);
  el.camSelectBar.innerHTML = showSelect
    ? cameras.map((camera, index) => `<button type="button" class="kiosk-cam-mode-btn${index === current ? ' active' : ''}" data-cam-index="${index}">${esc(camera.name)} · ${DIRECTION_TAGS[camera.direction] || ''}</button>`).join('')
    : '';
}

function renderAppVersion() {
  if (el.appVersion) el.appVersion.textContent = kioskState?.appVersion ? `v${kioskState.appVersion}` : '';
}
const sourceSize = source => source instanceof HTMLVideoElement ? [source.videoWidth, source.videoHeight]
  : source instanceof HTMLCanvasElement ? [source.width, source.height] : [source.naturalWidth, source.naturalHeight];
// IP camera frames are pushed by the main process, which holds the camera connection (HTTP Digest/Basic login, MJPEG
// stream or back-to-back snapshots) and sends same-origin data URLs, so the preview, the evidence canvas and the face
// embedding work without CORS or mixed-content exceptions.
function onIpCameraFrame(frame) {
  if (activeMode !== MODE.CAM) return;
  const tile = cameraTiles().find(item => item.camera && item.camera.id === frame?.cameraId);
  if (!tile) return;
  if (frame.ok && frame.dataUrl) {
    tile.img.src = frame.dataUrl;
    decodeIpFrame(tile.index, frame.dataUrl);
    tile.badge.textContent = `${tile.camera.name} · live`;
  } else if (frame.message) {
    tile.badge.textContent = `${tile.camera.name}: ${frame.message}`;
  }
}

async function startCamera() {
  el.webcamEl.classList.remove('active');
  el.ipcamEl.classList.remove('active');
  el.ipcamEl2?.classList.remove('active');
  resetIpFrames();
  const tiles = cameraTiles();
  renderCameraLayout(tiles);
  // Smaller oval on IP cameras: the face is expected to fill less of the picture.
  el.cameraView?.classList.toggle('ip-camera', !!tiles[0].camera);

  if (tiles[0].camera) {
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
      cameraStream = null;
    }
    tiles.forEach(tile => {
      tile.img.classList.add('active');
      tile.badge.textContent = `${tile.camera.name} · connecting…`;
    });
    api.startIpCameraStream(tiles.map(tile => tile.camera.id))
      .then(result => { if (result && !result.ok) tiles[0].badge.textContent = `IP Camera: ${result.message}`; })
      .catch(error => { tiles[0].badge.textContent = `IP Camera: ${error.message}`; });
    return;
  }

  const liveTrack = cameraStream?.getVideoTracks().find(track => track.readyState === 'live');
  if (liveTrack) {
    el.webcamEl.srcObject = cameraStream;
    el.webcamEl.classList.add('active');
    el.camSourceBadge.textContent = liveTrack.label || 'Webcam';
    return;
  }

  if (cameraStream) {
    cameraStream.getTracks().forEach(track => track.stop());
    cameraStream = null;
  }

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false,
    });
    el.webcamEl.srcObject = cameraStream;
    el.webcamEl.classList.add('active');
    el.camSourceBadge.textContent = 'Webcam';
  } catch (err) {
    const errorName = String(err?.name || '');
    const errorMessage = errorName === 'NotReadableError'
      ? 'Camera is already in use. Stop the HR enrollment camera and close Camera, Teams, Zoom, or browser tabs using the webcam, then retry.'
      : errorName === 'NotAllowedError' || errorName === 'SecurityError'
        ? 'Camera permission was denied. Allow desktop camera access in Windows Privacy settings, then restart the kiosk.'
        : errorName === 'NotFoundError' || errorName === 'DevicesNotFoundError'
          ? 'No webcam was detected. Connect or enable the camera, then retry.'
          : `Could not open the webcam${err?.message ? `: ${err.message}` : '.'}`;
    showResult('err', errorName === 'NotReadableError' ? 'Camera Is Busy' : 'Camera Unavailable', errorMessage);
  }
}

function stopCamera() {
  api.stopIpCameraStream().catch(() => {});
  stopMultiFaceLoop();
  if (cameraStream) {
    cameraStream.getTracks().forEach(t => t.stop());
    cameraStream = null;
  }
  el.webcamEl.srcObject = null;
  el.webcamEl.classList.remove('active');
  for (const img of [el.ipcamEl, el.ipcamEl2]) {
    img?.removeAttribute('src');
    img?.classList.remove('active');
  }
  clearCapturedPhoto();
  resetLivenessUI();
}

async function captureEvidence(source = faceSource()) {
  const canvas = el.snapCanvas;
  const ctx = canvas.getContext('2d');
  const readiness = getCameraSourceReadiness(source);
  if (!readiness.ok) throw new Error(readiness.message);
  const [sourceWidth, sourceHeight] = sourceSize(source);
  const scale = Math.min(1, 1280 / sourceWidth, 720 / sourceHeight);
  canvas.width = Math.max(1, Math.round(sourceWidth * scale));
  canvas.height = Math.max(1, Math.round(sourceHeight * scale));
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
  showCapturedPhoto(dataUrl);
  return api.saveEvidence({
    dataUrl,
    type: 'camera',
    source: sourceLabel(source),
  });
}

function showCapturedPhoto(dataUrl) {
  if (!el.capturedPhotoCard || !el.capturedPhotoImg) return;
  el.capturedPhotoImg.src = dataUrl;
  el.capturedPhotoCard.classList.remove('hidden');
}

function clearCapturedPhoto() {
  if (!el.capturedPhotoCard || !el.capturedPhotoImg) return;
  el.capturedPhotoCard.classList.add('hidden');
  el.capturedPhotoImg.removeAttribute('src');
}

function getCameraSourceReadiness(source) {
  if (!source) return { ok: false, message: 'Camera source is not ready. Start camera mode and try again.' };
  if (source instanceof HTMLVideoElement) {
    if (!source.srcObject || source.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || source.videoWidth <= 0 || source.videoHeight <= 0) {
      return { ok: false, message: 'Camera is not showing a live frame yet. Wait for the preview, then try again.' };
    }
  } else if (source instanceof HTMLCanvasElement) {
    if (source.width <= 0 || source.height <= 0) {
      return { ok: false, message: 'IP camera picture is not ready yet. Wait for the live preview, then try again.' };
    }
  } else if (source instanceof HTMLImageElement) {
    if (!source.complete || source.naturalWidth <= 0 || source.naturalHeight <= 0) {
      return { ok: false, message: 'IP camera image is not loaded yet. Wait for the preview, then try again.' };
    }
  }
  return { ok: true, message: '' };
}

// Identity embedding (face-api, 128 numbers) for the face inside cropBox, or the most prominent face.
async function captureCameraDescriptor(cropBox = null, source = faceSource()) {
  const readiness = getCameraSourceReadiness(source);
  if (!readiness.ok) throw new Error(readiness.message);
  if (!window.computeFaceEmbedding) await window.faceEmbeddingReady;
  const { vector } = await window.computeFaceEmbedding(source, cropBox);
  return {
    version: 4,
    vector,
    capturedAt: new Date().toISOString(),
    source: sourceLabel(source),
  };
}

function descriptorDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
}

// Two embeddings a moment apart, averaged. If they disagree the person moved or a different face slid into
// the box, so nothing is matched.
async function captureStableDescriptor(getBox, source = faceSource()) {
  const first = await captureCameraDescriptor(getBox(), source);
  await new Promise(resolve => setTimeout(resolve, 120));
  const second = await captureCameraDescriptor(getBox(), source);
  if (descriptorDistance(first.vector, second.vector) > 0.32) throw new Error('Hold still and look at the camera.');
  return { ...second, vector: first.vector.map((value, i) => Math.round(((value + second.vector[i]) / 2) * 1e6) / 1e6) };
}

async function primaryFaceBox(source) {
  if (!window.detectFaceGeometry) return null;
  const faces = await window.detectFaceGeometry(source).catch(() => []);
  return (faces || []).reduce((best, face) => (!best || face.box.width * face.box.height > best.box.width * best.box.height ? face : best), null)?.box || null;
}

async function detectFaceInsideGuide(source) {
  // An IP camera is mounted metres away (often high), so a face fills far less of its frame than of a webcam's at arm's
  // length. 7% of a 960 px frame is still ~70 px across, enough for detection, liveness and the identity model.
  const distantCamera = source !== el.webcamEl;
  const [width, height] = sourceSize(source);
  if (!width || !height) return { ok: false, message: 'Camera is not showing a live frame yet. Wait for the preview, then try again.' };

  try {
    if (!window.detectFaceGeometry) await window.faceLandmarkerReady;
    const faces = await window.detectFaceGeometry(source);
    if (!Array.isArray(faces) || faces.length === 0) {
      return { ok: false, message: 'No face detected. Put your full face inside the oval marker.' };
    }
    if (faces.length > 1) {
      return { ok: false, message: 'More than one face detected. Only one employee should be inside the camera frame.' };
    }

    const { centerX: faceCenterX, centerY: faceCenterY, width: faceWidth, height: faceHeight } = faces[0];

    const centerIsInGuide =
      faceCenterX >= 0.32 &&
      faceCenterX <= 0.68 &&
      faceCenterY >= (distantCamera ? 0.16 : 0.22) &&
      faceCenterY <= (distantCamera ? 0.84 : 0.78);
    const sizeIsValid =
      faceWidth >= (distantCamera ? 0.07 : 0.18) &&
      faceWidth <= 0.64 &&
      faceHeight >= (distantCamera ? 0.10 : 0.24) &&
      faceHeight <= 0.82;

    if (!centerIsInGuide) {
      return { ok: false, message: 'Face is not inside the oval marker. Center your full face, then try again.' };
    }
    if (!sizeIsValid) {
      return { ok: false, message: distantCamera
        ? 'Face is too far from the camera. Step towards it and look straight at it.'
        : 'Face is not fully visible. Move closer and keep the full face inside the oval.' };
    }

    return { ok: true, message: 'Face is centered inside the oval.' };
  } catch (error) {
    if (String(error?.message || '').toLowerCase().includes('not implemented')) return null;
    return { ok: false, message: `Camera face detection failed. ${error?.message || ''}`.trim() };
  }
}

async function assessCameraFrame() {
  const brightnessCanvas = document.createElement('canvas');
  brightnessCanvas.width = 48;
  brightnessCanvas.height = 60;
  const source = faceSource();
  const readiness = getCameraSourceReadiness(source);
  if (!readiness.ok) return { ok: false, descriptor: null, message: readiness.message };
  const guideFace = await detectFaceInsideGuide(source);
  if (guideFace && !guideFace.ok) return { ok: false, descriptor: null, message: guideFace.message };
  const landmarkFaceIsReady = guideFace?.ok === true;
  const descriptor = null;
  const ctx = brightnessCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, 48, 60);
  const data = ctx.getImageData(0, 0, 48, 60).data;
  const values = [];
  let skinPixels = 0;
  let ovalPixels = 0;
  let leftEyeDarkPixels = 0;
  let rightEyeDarkPixels = 0;
  let mouthDarkPixels = 0;
  let leftEyeCoreDarkPixels = 0;
  let rightEyeCoreDarkPixels = 0;
  let mouthCoreDarkPixels = 0;
  let centerSkinPixels = 0;
  let leftCoreSkinPixels = 0;
  let rightCoreSkinPixels = 0;
  let noseMouthCoreSkinPixels = 0;
  let leftSkinPixels = 0;
  let rightSkinPixels = 0;
  let skinMinX = 48;
  let skinMaxX = -1;
  let skinMinY = 60;
  let skinMaxY = -1;
  let skinSumX = 0;
  let skinSumY = 0;
  let totalSkinPixels = 0;
  let totalSkinMinX = 48;
  let totalSkinMaxX = -1;
  let totalSkinSumX = 0;
  let totalSkinSumY = 0;
  let outsideSkinPixels = 0;
  let outsideSideSkinPixels = 0;
  let outsideLeftSkinPixels = 0;
  let outsideRightSkinPixels = 0;
  let symmetryDiff = 0;
  let symmetryPairs = 0;
  const lumaAt = (x, y) => {
    const i = (y * 48 + x) * 4;
    return (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
  };

  for (let y = 0; y < 60; y++) {
    for (let x = 0; x < 48; x++) {
      const i = (y * 48 + x) * 4;
      const r = data[i] / 255;
      const g = data[i + 1] / 255;
      const b = data[i + 2] / 255;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      values.push(lum);

      const nx = (x - 24) / (48 * 0.34);
      const ny = (y - 30) / (60 * 0.43);
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const skinLike = r > 0.22 && g > 0.16 && b > 0.10 && r > b * 1.06 && max - min > 0.045;
      const inOval = nx * nx + ny * ny <= 1;

      if (skinLike && y >= 10 && y <= 52) {
        totalSkinPixels += 1;
        totalSkinMinX = Math.min(totalSkinMinX, x);
        totalSkinMaxX = Math.max(totalSkinMaxX, x);
        totalSkinSumX += x;
        totalSkinSumY += y;
      }

      if (!inOval) {
        if (skinLike && y >= 10 && y <= 52) {
          outsideSkinPixels += 1;
          if (x < 18) {
            outsideSideSkinPixels += 1;
            outsideLeftSkinPixels += 1;
          } else if (x > 30) {
            outsideSideSkinPixels += 1;
            outsideRightSkinPixels += 1;
          }
        }
        continue;
      }

      ovalPixels += 1;
      if (skinLike) {
        skinPixels += 1;
        skinMinX = Math.min(skinMinX, x);
        skinMaxX = Math.max(skinMaxX, x);
        skinMinY = Math.min(skinMinY, y);
        skinMaxY = Math.max(skinMaxY, y);
        skinSumX += x;
        skinSumY += y;
        if (x >= 17 && x <= 31 && y >= 18 && y <= 42) centerSkinPixels += 1;
        if (x >= 13 && x <= 22 && y >= 17 && y <= 44) leftCoreSkinPixels += 1;
        if (x >= 26 && x <= 35 && y >= 17 && y <= 44) rightCoreSkinPixels += 1;
        if (x >= 19 && x <= 29 && y >= 22 && y <= 48) noseMouthCoreSkinPixels += 1;
        if (x < 24) leftSkinPixels += 1;
        else rightSkinPixels += 1;
      }
      const yNorm = y / 60;
      if (yNorm > 0.33 && yNorm < 0.49 && lum < 0.34) {
        if (x < 24) leftEyeDarkPixels += 1;
        else rightEyeDarkPixels += 1;
      }
      if (yNorm > 0.62 && yNorm < 0.80 && lum < 0.38) mouthDarkPixels += 1;
      if (x >= 14 && x <= 23 && y >= 20 && y <= 32 && lum < 0.42) leftEyeCoreDarkPixels += 1;
      if (x >= 25 && x <= 34 && y >= 20 && y <= 32 && lum < 0.42) rightEyeCoreDarkPixels += 1;
      if (x >= 19 && x <= 29 && y >= 36 && y <= 48 && lum < 0.42) mouthCoreDarkPixels += 1;
    }
  }

  for (let y = 8; y < 52; y += 2) {
    for (let x = 8; x < 22; x += 2) {
      symmetryDiff += Math.abs(lumaAt(x, y) - lumaAt(47 - x, y));
      symmetryPairs += 1;
    }
  }
  const brightness = values.reduce((sum, value) => sum + value, 0) / values.length;
  const contrast = Math.sqrt(values.reduce((sum, value) => sum + Math.pow(value - brightness, 2), 0) / values.length);
  const skinRatio = ovalPixels ? skinPixels / ovalPixels : 0;
  const leftEyeRatio = ovalPixels ? leftEyeDarkPixels / ovalPixels : 0;
  const rightEyeRatio = ovalPixels ? rightEyeDarkPixels / ovalPixels : 0;
  const mouthRatio = ovalPixels ? mouthDarkPixels / ovalPixels : 0;
  const symmetry = symmetryPairs ? symmetryDiff / symmetryPairs : 1;
  const skinCenterX = skinPixels ? (skinSumX / skinPixels) / 48 : 0;
  const skinCenterY = skinPixels ? (skinSumY / skinPixels) / 60 : 0;
  const skinWidthRatio = skinPixels ? (skinMaxX - skinMinX + 1) / 48 : 0;
  const skinHeightRatio = skinPixels ? (skinMaxY - skinMinY + 1) / 60 : 0;
  const centerSkinRatio = centerSkinPixels / (15 * 25);
  const coreSkinPixels = leftCoreSkinPixels + rightCoreSkinPixels;
  const coreSkinBalance = Math.min(leftCoreSkinPixels, rightCoreSkinPixels) / Math.max(1, Math.max(leftCoreSkinPixels, rightCoreSkinPixels));
  const skinBalance = Math.min(leftSkinPixels, rightSkinPixels) / Math.max(1, Math.max(leftSkinPixels, rightSkinPixels));
  const strongestOutsideSide = Math.max(outsideLeftSkinPixels, outsideRightSkinPixels);
  const outsideSideRatio = strongestOutsideSide / Math.max(1, skinPixels);
  const outsideSideDominance = strongestOutsideSide / Math.max(1, outsideSideSkinPixels);
  const faceTouchesOvalSide = skinMinX <= 8 || skinMaxX >= 39;
  const totalSkinCenterX = totalSkinPixels ? (totalSkinSumX / totalSkinPixels) / 48 : 0;
  const totalSkinCenterY = totalSkinPixels ? (totalSkinSumY / totalSkinPixels) / 60 : 0;
  const faceInsideShare = skinPixels / Math.max(1, totalSkinPixels);
  const outsideSkinShare = outsideSkinPixels / Math.max(1, totalSkinPixels);
  const faceTouchesFrameSide = totalSkinMinX <= 2 || totalSkinMaxX >= 45;
  const wholeFaceOffCenter = totalSkinCenterX < 0.38 || totalSkinCenterX > 0.62 || totalSkinCenterY < 0.28 || totalSkinCenterY > 0.72;
  const faceIsOneSided = skinBalance < 0.42 || skinCenterX < 0.38 || skinCenterX > 0.62;

  if (brightness < 0.18) return { ok: false, descriptor, message: 'Face area is too dark. Add light and try again.' };
  if (brightness > 0.88) return { ok: false, descriptor, message: 'Face area is overexposed. Reduce glare and try again.' };
  // MediaPipe has already verified one complete, centered face using facial
  // landmarks. Do not reject that result with the color/dark-pixel fallback:
  // glasses, facial hair, skin tone, and exposure make those thresholds prone
  // to false negatives. Retain the fallback for platforms where landmark
  // detection is unavailable.
  if (!landmarkFaceIsReady && (
    coreSkinPixels < 26 ||
    leftCoreSkinPixels < 9 ||
    rightCoreSkinPixels < 9 ||
    noseMouthCoreSkinPixels < 12 ||
    coreSkinBalance < 0.46 ||
    leftEyeCoreDarkPixels < 3 ||
    rightEyeCoreDarkPixels < 3 ||
    mouthCoreDarkPixels < 3
  )) {
    return { ok: false, descriptor, message: 'Bring your full face inside the oval before punching.' };
  }
  if (contrast < 0.03) return { ok: false, descriptor, message: 'No face detected in camera. Move closer and keep your face inside the oval.' };
  if (!landmarkFaceIsReady && (skinRatio < 0.14 || skinRatio > 0.76)) return { ok: false, descriptor, message: 'No face detected in camera. Put a full face inside the oval marker.' };
  if (!landmarkFaceIsReady && (skinCenterX < 0.40 || skinCenterX > 0.60 || skinCenterY < 0.34 || skinCenterY > 0.66)) return { ok: false, descriptor, message: 'Face is not inside the oval marker. Center your full face, then try again.' };
  if (!landmarkFaceIsReady && (skinWidthRatio < 0.16 || skinWidthRatio > 0.88 || skinHeightRatio < 0.22 || skinHeightRatio > 0.92)) return { ok: false, descriptor, message: 'Face is not fully visible. Move closer and keep the full face inside the oval.' };
  if (!landmarkFaceIsReady && (centerSkinRatio < 0.18 || skinBalance < 0.35)) return { ok: false, descriptor, message: 'No centered full face detected. Keep your face straight inside the oval.' };
  // Dark-pixel eye/mouth thresholds vary heavily with glasses, facial hair,
  // skin tone, camera exposure, and compression. Enrollment and descriptor
  // matching provide identity verification; readiness should only reject an
  // uncentered or incomplete face instead of guessing individual features.
  // Pixel symmetry is not a reliable pose check: directional light, glasses,
  // facial hair, and off-axis laptop cameras produce large differences even
  // for a correctly centered employee. Descriptor matching remains mandatory.
  return { ok: true, descriptor, message: 'Face frame looks ready.' };
}

// ─── Multi-Face Continuous HUD & Recognition ───────────────────────────────
function drawKioskMultiFaceHUD(canvas, faces) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);
  if (!faces || faces.length === 0) return;

  const fontSizeSmall = Math.max(10, Math.round(11 * (width / 640)));
  const fontSizeLarge = Math.max(12, Math.round(13 * (width / 640)));

  for (const face of faces) {
    const { box, status, employeeName, employeeCode, statusText } = face;
    const rx = box.x * width;
    const ry = box.y * height;
    const rw = box.width * width;
    const rh = box.height * height;

    let primaryColor = '#3b82f6';
    let glowColor = 'rgba(59, 130, 246, 0.4)';
    let bgPillColor = 'rgba(15, 23, 42, 0.85)';

    if (status === 'matched') {
      primaryColor = '#10b981';
      glowColor = 'rgba(16, 185, 129, 0.5)';
      bgPillColor = 'rgba(6, 78, 59, 0.9)';
    } else if (status === 'cooldown') {
      primaryColor = '#06b6d4';
      glowColor = 'rgba(6, 182, 212, 0.35)';
      bgPillColor = 'rgba(8, 51, 68, 0.9)';
    } else if (status === 'unknown') {
      primaryColor = '#94a3b8';
      glowColor = 'rgba(148, 163, 184, 0.25)';
      bgPillColor = 'rgba(30, 41, 59, 0.85)';
    } else if (status === 'verifying') {
      primaryColor = '#f59e0b';
      glowColor = 'rgba(245, 158, 11, 0.4)';
      bgPillColor = 'rgba(120, 53, 15, 0.9)';
    }

    ctx.save();
    // Glowing outer box
    ctx.strokeStyle = glowColor;
    ctx.lineWidth = 4;
    ctx.strokeRect(rx, ry, rw, rh);

    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 2;
    ctx.strokeRect(rx, ry, rw, rh);

    // High-tech corner brackets
    const cornerLen = Math.min(22, Math.min(rw, rh) * 0.25);
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = primaryColor;

    ctx.beginPath();
    ctx.moveTo(rx, ry + cornerLen);
    ctx.lineTo(rx, ry);
    ctx.lineTo(rx + cornerLen, ry);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(rx + rw - cornerLen, ry);
    ctx.lineTo(rx + rw, ry);
    ctx.lineTo(rx + rw, ry + cornerLen);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(rx, ry + rh - cornerLen);
    ctx.lineTo(rx, ry + rh);
    ctx.lineTo(rx + cornerLen, ry + rh);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(rx + rw - cornerLen, ry + rh);
    ctx.lineTo(rx + rw, ry + rh);
    ctx.lineTo(rx + rw, ry + rh - cornerLen);
    ctx.stroke();

    // Top Label
    const topTitle = employeeName || (status === 'unknown' ? 'Unknown' : 'Scanning');
    ctx.font = `bold ${fontSizeLarge}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    const titleWidth = ctx.measureText(topTitle).width;
    const topPillW = titleWidth + 20;
    const topPillH = fontSizeLarge + 10;
    const topPillX = rx + (rw - topPillW) / 2;
    const topPillY = Math.max(8, ry - topPillH - 6);

    ctx.fillStyle = bgPillColor;
    ctx.beginPath();
    ctx.roundRect(topPillX, topPillY, topPillW, topPillH, 6);
    ctx.fill();
    ctx.strokeStyle = primaryColor;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = primaryColor;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(topTitle, topPillX + topPillW / 2, topPillY + topPillH / 2);

    // Bottom Pill
    const bottomLabel = statusText || (employeeCode ? `ID: ${employeeCode}` : '');
    if (bottomLabel) {
      ctx.font = `600 ${fontSizeSmall}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
      const bottomW = ctx.measureText(bottomLabel).width;
      const bottomPillW = bottomW + 16;
      const bottomPillH = fontSizeSmall + 8;
      const bottomPillX = rx + (rw - bottomPillW) / 2;
      const bottomPillY = Math.min(height - bottomPillH - 8, ry + rh + 6);

      ctx.fillStyle = bgPillColor;
      ctx.beginPath();
      ctx.roundRect(bottomPillX, bottomPillY, bottomPillW, bottomPillH, 6);
      ctx.fill();
      ctx.strokeStyle = primaryColor;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(bottomLabel, bottomPillX + bottomPillW / 2, bottomPillY + bottomPillH / 2);
    }

    ctx.restore();
  }
}

function multiFaceAllowed() {
  return kioskState?.terminal?.allowMultiFaceMode === true;
}

function setKioskCamMode(requested) {
  // The main process refuses multi-face punches unless the terminal allows them; the screen follows the same setting.
  const mode = requested === 'multi' && multiFaceAllowed() ? 'multi' : 'single';
  kioskCamMode = mode;
  const isMulti = mode === 'multi';
  el.cameraView?.classList.toggle('mode-multi-face', isMulti);
  el.btnModeMultiFace?.classList.toggle('active', isMulti);
  el.btnModeSingleFace?.classList.toggle('active', !isMulti);
  // Two IP cameras: Multi-Face shows both, the challenge shows the selected one.
  if (activeMode === MODE.CAM && activeIpCameras().length) startCamera();

  if (isMulti) {
    stopAutoCapture();
    resetLivenessUI();
    startMultiFaceLoop();
  } else {
    stopMultiFaceLoop();
    if (isAutoCaptureEnabled()) {
      startAutoCapture();
    }
  }
  resetResultToIdle();
}

// Short on-face label for why a face was not matched (the full message is too long for the overlay).
function shortFaceFailure(result) {
  const message = String(result?.message || '');
  if (result?.ambiguous) return 'Ambiguous · Enter Code';
  if (result?.duplicate) return 'Not recognized';
  if (/not registered/i.test(message)) return 'Kiosk not registered · Settings';
  if (/re-enroll|no face profile|no enrolled faces/i.test(message)) return 'Face not enrolled · See HR';
  if (/not recognized/i.test(message)) return 'Not recognized';
  if (/hold still|no clear face|too small/i.test(message)) return 'Look at camera · Hold still';
  if (/sync/i.test(message)) return 'Sync kiosk in Settings';
  return message.slice(0, 30) || 'Unknown Person';
}

// One identification at a time, so two faces can never be matched in parallel against the same employee.
let multiFaceQueue = Promise.resolve();
function identifyInQueue(task) {
  const run = multiFaceQueue.then(task, task);
  multiFaceQueue = run.catch(() => undefined);
  return run;
}

// Every camera tile on screen (two with an entrance and an exit camera) runs its own detection and face trackers.
function startMultiFaceLoop() {
  stopMultiFaceLoop();
  window.prepareFaceScene?.();
  multiFaceTimer = setInterval(() => {
    cameraTiles().forEach((tile, index) => {
      if (tileBusy[index]) return;
      tileBusy[index] = true;
      runMultiFaceStep(tile).catch(() => undefined).finally(() => { tileBusy[index] = false; });
    });
  }, 100);
}

function stopMultiFaceLoop() {
  if (multiFaceTimer) {
    clearInterval(multiFaceTimer);
    multiFaceTimer = null;
  }
  for (const index of [0, 1]) {
    const { trackers, canvas } = tileElements(index);
    trackers.clear();
    const ctx = canvas?.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

// ─── Multi-Face passive live check (blink) ──────────────────────────────────
// Blink scores (0 open .. 1 closed) of each tracked face over the last 4 s. The same open -> closed -> open rule is
// checked again by the main process (windows-kiosk/passive-liveness.cjs) before a punch is saved.
const MULTI_FACE_MIN_PX = 56;
const BLINK_RISE = 0.25, BLINK_CLOSED = 0.45, BLINK_MAX_MS = 1500, BLINK_KEEP_MS = 4000;
function recordBlink(tracker, score, now) {
  if (!Number.isFinite(score)) return;
  tracker.blinks = [...(tracker.blinks || []).filter(item => now - item.t <= BLINK_KEEP_MS), { t: now, s: score }].slice(-60);
}
function blinkSeen(tracker) {
  // A rise of the score and a fall back (a smiling or squinting face already scores ~0.3 with open eyes).
  const list = tracker.blinks || [];
  for (let j = 1; j < list.length - 1; j += 1) {
    const peak = list[j];
    if (peak.s < BLINK_CLOSED) continue;
    const before = list.slice(0, j).some(item => peak.t - item.t <= BLINK_MAX_MS && peak.s - item.s >= BLINK_RISE);
    const after = list.slice(j + 1).some(item => item.t - peak.t <= BLINK_MAX_MS && peak.s - item.s >= BLINK_RISE);
    if (before && after) return true;
  }
  return false;
}

async function runMultiFaceStep(tile) {
  if (activeMode !== MODE.CAM || kioskCamMode !== 'multi') return;
  if (!tileFaceAllowed(tile)) return;
  const video = tile.source;
  const multiFaceTrackers = tile.trackers;
  if (!video || !getCameraSourceReadiness(video).ok) return;

  const [vw, vh] = sourceSize(video).map((size, index) => size || (index ? 480 : 640));
  if (tile.canvas.width !== vw || tile.canvas.height !== vh) {
    tile.canvas.width = vw;
    tile.canvas.height = vh;
  }

  let detectedFaces = [];
  try {
    if (!window.detectFaceGeometry) await window.faceLandmarkerReady;
    if (window.detectFaceGeometry) {
      detectedFaces = await window.detectFaceGeometry(video);
    }
  } catch {
    return;
  }

  const now = Date.now();
  // Face size in pixels of the analysed frame, not a share of it: a wide IP camera (or one with digital zoom) shows a
  // usable face at a smaller share of the picture than a close webcam. Below ~56 px the face is too small to recognise.
  const validFaces = (detectedFaces || []).filter(f => f && f.box && f.box.width * vw >= MULTI_FACE_MIN_PX && f.box.height * vh >= MULTI_FACE_MIN_PX);

  // Clean stale trackers (faces not seen for 800ms)
  for (const [id, tracker] of multiFaceTrackers.entries()) {
    if (now - tracker.lastSeen > 800) {
      multiFaceTrackers.delete(id);
    }
  }

  const renderList = [];

  for (const face of validFaces) {
    const box = face.box;
    const centerX = box.x + box.width / 2;
    const centerY = box.y + box.height / 2;

    let matchedId = null;
    let minDist = 0.14; // Tight continuity threshold between adjacent frames
    for (const [id, tracker] of multiFaceTrackers.entries()) {
      const tcX = tracker.box.x + tracker.box.width / 2;
      const tcY = tracker.box.y + tracker.box.height / 2;
      const dist = Math.hypot(centerX - tcX, centerY - tcY);
      if (dist < minDist) {
        minDist = dist;
        matchedId = id;
      }
    }

    let tracker;
    if (matchedId !== null) {
      tracker = multiFaceTrackers.get(matchedId);
      tracker.box = box;
      tracker.lastSeen = now;
      tracker.stableFrames = (tracker.stableFrames || 0) + 1;
      recordBlink(tracker, face.blink, now);
    } else {
      const id = nextTrackId++;
      tracker = {
        id,
        box,
        stableFrames: 1,
        lastSeen: now,
        status: 'verifying',
        statusText: 'Aligning face…',
        matchedEmployeeCode: null,
        employeeName: '',
        employeeCode: '',
        isPunching: false,
        blinks: [],
      };
      recordBlink(tracker, face.blink, now);
      multiFaceTrackers.set(id, tracker);
    }

    // Check if THIS tracker's recognized employee has an active cooldown
    const session = tracker.matchedEmployeeCode ? employeeSessions.get(tracker.matchedEmployeeCode) : null;
    const isCoolingDown = session && now < session.cooldownUntil;

    if (isCoolingDown) {
      tracker.status = 'cooldown';
      tracker.employeeName = session.fullName || tracker.employeeName;
      // Live countdown until this employee can be recognised again.
      const secondsLeft = Math.max(1, Math.ceil((session.cooldownUntil - now) / 1000));
      tracker.statusText = `${session.statusText || 'Already Recorded'} · ${secondsLeft}s`;
    } else if (!tracker.isPunching) {
      // If previous cooldown expired, reset matchedEmployeeCode so they can punch anew
      if (tracker.matchedEmployeeCode && session && now >= session.cooldownUntil) {
        tracker.matchedEmployeeCode = null;
        tracker.status = 'verifying';
      }

      if (tracker.status !== 'matched' && tracker.status !== 'cooldown') {
        if (tracker.stableFrames >= 3 && now >= (tracker.retryAfter || 0) && !blinkSeen(tracker)) {
          // Passive live check: a printed photo or a still picture cannot blink.
          tracker.status = 'verifying';
          tracker.statusText = 'Blink to confirm';
        } else if (tracker.stableFrames >= 3 && now >= (tracker.retryAfter || 0)) {
          tracker.isPunching = true;
          tracker.status = 'verifying';
          tracker.statusText = 'Verifying…';

          (async () => {
            try {
              const result = await identifyInQueue(async () => {
                const descriptor = await captureStableDescriptor(() => tracker.box, video);
                const evidence = await captureEvidence(video).catch(() => null);
                // Scene around the face (phone / screen / print, head and shoulders), measured on this frame.
                const scene = window.measureFaceScene ? await window.measureFaceScene(video, tracker.box).catch(() => null) : null;
                const startedAt = tracker.blinks[0]?.t || Date.now();
                const passiveProof = scene && { v: 1, blink: tracker.blinks.map(item => ({ t: item.t - startedAt, s: item.s })), scene };
                const code = el.codeInput?.value?.trim() || '';
                // Employees already shown on another face in view cannot be matched again.
                const excludeEmployeeIds = [...multiFaceTrackers.values()]
                  .filter(other => other !== tracker && other.matchedEmployeeId && Date.now() - other.lastSeen < 1500)
                  .map(other => other.matchedEmployeeId);
                const payload = { mode: 'multi-face', code, descriptor, evidence, excludeEmployeeIds, passiveProof, meta: cameraMeta(tile) };
                const response = await api.punchCamera(payload);
                // Claim the employee before the next face is identified (a checkout-reason prompt may follow).
                if (response?.employee) tracker.matchedEmployeeId = response.employee.id || response.employee.employeeCode;
                return { payload, response };
              });
              const punchPayload = result.payload;
              const finalResult = await resolveCheckoutReasonAndRetry(
                result.response,
                outReason => api.punchCamera({ ...punchPayload, cameraAuthorization: result.response.cameraAuthorization, meta: { ...punchPayload.meta, outReason } })
              );

              if (finalResult?.needBlink || finalResult?.refused) {
                // Blink not seen by the main process, or a photo / screen / missing body: never punched. The text
                // does not say which check failed.
                tracker.status = finalResult.needBlink ? 'verifying' : 'unknown';
                tracker.statusText = finalResult.needBlink ? 'Blink to confirm' : 'Face the camera';
                if (finalResult.needBlink) tracker.blinks = [];
                tracker.matchedEmployeeCode = null;
                tracker.matchedEmployeeId = null;
                tracker.retryAfter = Date.now() + (finalResult.refused ? 4000 : 600);
              } else if (finalResult?.employee) {
                const emp = finalResult.employee;
                const empCode = emp.employeeCode || emp.id;
                tracker.matchedEmployeeCode = empCode;
                tracker.matchedEmployeeId = emp.id || empCode;
                tracker.employeeName = emp.fullName || '';
                tracker.employeeCode = emp.employeeCode || '';

                const existingSession = employeeSessions.get(empCode);
                const isAlreadyCooling = existingSession && Date.now() < existingSession.cooldownUntil;

                if (finalResult.ok) {
                  const timeStr = (finalResult.eventTime || '').slice(0, 5) || new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
                  employeeSessions.set(empCode, {
                    cooldownUntil: Date.now() + FACE_COOLDOWN_MS, // for THIS employee only
                    statusText: `${finalResult.action === 'OUT' ? 'Punched Out' : 'Punched In'} · ${timeStr}`,
                    fullName: emp.fullName,
                  });
                  tracker.status = 'matched';
                  tracker.statusText = `${finalResult.action === 'OUT' ? 'PUNCHED OUT' : 'PUNCHED IN'} · ${timeStr}`;
                  handlePunchResult(finalResult);
                } else if (finalResult.directionMismatch) {
                  // Entrance / exit camera: e.g. someone already inside walking past the In camera. Shown on the face only,
                  // no popup and no employee-wide cooldown, so the right camera still works straight away.
                  tracker.status = 'cooldown';
                  tracker.statusText = tile.camera?.direction === 'in' ? 'Already In' : 'Not punched In';
                  tracker.matchedEmployeeCode = null;
                } else if (finalResult.alreadyRecorded || finalResult.cooldownSeconds || String(finalResult.message || '').toLowerCase().includes('before punching again') || String(finalResult.message || '').toLowerCase().includes('already completed') || isAlreadyCooling) {
                  // This specific employee already punched today or is in their 1-minute guard. Use the kiosk's own
                  // remaining seconds when it sent them, so the countdown on the face matches the punch rule.
                  const waitMs = finalResult.cooldownSeconds ? Number(finalResult.cooldownSeconds) * 1000 : FACE_COOLDOWN_MS;
                  employeeSessions.set(empCode, {
                    cooldownUntil: Date.now() + waitMs, // Cooldown ONLY for this employee
                    statusText: 'Already Recorded',
                    fullName: emp.fullName,
                  });
                  tracker.status = 'cooldown';
                  tracker.statusText = `Already Recorded · ${Math.ceil(waitMs / 1000)}s`;
                } else {
                  tracker.status = 'unknown';
                  tracker.statusText = finalResult?.message?.slice(0, 30) || 'Unknown Person';
                  tracker.matchedEmployeeCode = null;
                }
              } else {
                tracker.status = 'unknown';
                tracker.statusText = shortFaceFailure(finalResult);
                tracker.matchedEmployeeCode = null;
                tracker.matchedEmployeeId = null;
                tracker.retryAfter = Date.now() + 2500;
              }
            } catch (error) {
              tracker.status = 'unknown';
              tracker.statusText = shortFaceFailure({ message: error?.message || 'Scan retry' });
              tracker.matchedEmployeeCode = null;
              tracker.matchedEmployeeId = null;
              tracker.retryAfter = Date.now() + 1500;
            } finally {
              tracker.isPunching = false;
            }
          })();
        } else if (!(tracker.status === 'unknown' && now < (tracker.retryAfter || 0))) {
          // Keep the last failure reason on screen until the retry; otherwise show progress up to 3.
          tracker.status = 'verifying';
          tracker.statusText = `Verifying ${Math.min(tracker.stableFrames, 3)}/3…`;
        }
      }
    }

    renderList.push({
      id: String(tracker.id),
      box: tracker.box,
      status: tracker.status,
      statusText: tracker.statusText,
      employeeName: tracker.employeeName,
      employeeCode: tracker.employeeCode,
    });
  }

  drawKioskMultiFaceHUD(tile.canvas, renderList);
}

// ─── Auto-Capture (Face Recognition without Employee Code) ───────────────────
function isAutoCaptureEnabled() {
  return activeMode === MODE.CAM &&
    ipCameraFaceAllowed() &&
    kioskState?.terminal?.autoCaptureCamera !== false;
}

function setAutoCaptureStatus(state, text) {
  if (!el.camAutoStatus) return;
  el.camAutoStatus.classList.remove('hidden');
  el.camAutoStatus.dataset.state = state;
  if (el.camAutoLabel) el.camAutoLabel.textContent = text;
}

function startAutoCapture() {
  stopAutoCapture();
  if (kioskCamMode === 'multi') return;
  autoCaptureGoodFrames = 0;
  autoCaptureIsPunching = false;
  autoCaptureHoldUntil = 0;
  autoCaptureAwaitingFaceExit = false;
  setAutoCaptureStatus('scanning', 'Scanning for face…');
  autoCaptureTimer = setInterval(runAutoCaptureStep, AUTO_LOOP_MS);
}

function stopAutoCapture() {
  clearInterval(autoCaptureTimer);
  autoCaptureTimer = null;
  autoCaptureGoodFrames = 0;
  autoCaptureIsPunching = false;
  autoCaptureAwaitingFaceExit = false;
  if (el.camAutoStatus) el.camAutoStatus.classList.add('hidden');
}

async function runAutoCaptureStep() {
  if (activeMode !== MODE.CAM || kioskCamMode === 'multi' || autoCaptureIsPunching) return;

  if (autoCaptureAwaitingFaceExit) {
    try {
      const frame = await assessCameraFrame();
      if (!frame.ok) {
        autoCaptureAwaitingFaceExit = false;
        autoCaptureHoldUntil = Date.now() + 1000;
        setAutoCaptureStatus('scanning', 'Ready for the next employee…');
      } else {
        setAutoCaptureStatus('hold', 'Attendance recorded — move away before the next scan.');
      }
    } catch {
      autoCaptureAwaitingFaceExit = false;
    }
    return;
  }

  const now = Date.now();
  if (now < autoCaptureHoldUntil) {
    const secs = Math.ceil((autoCaptureHoldUntil - now) / 1000);
    setAutoCaptureStatus('hold', `Next scan in ${secs}s…`);
    return;
  }

  let frame;
  try {
    frame = await assessCameraFrame();
  } catch {
    autoCaptureGoodFrames = 0;
    setAutoCaptureStatus('scanning', 'Camera not ready…');
    return;
  }

  if (!frame.ok) {
    autoCaptureGoodFrames = 0;
    setAutoCaptureStatus('scanning', frame.message);
    return;
  }

  autoCaptureGoodFrames++;
  if (autoCaptureGoodFrames < AUTO_GOOD_FRAMES_NEEDED) {
    setAutoCaptureStatus('detected', `Face locked ${autoCaptureGoodFrames}/${AUTO_GOOD_FRAMES_NEEDED}…`);
    return;
  }

  autoCaptureGoodFrames = 0;
  autoCaptureIsPunching = true;
  setAutoCaptureStatus('punching', 'Identifying…');
  try {
    const result = await punchCamera();
    if (result?.ok) autoCaptureAwaitingFaceExit = true;
  } finally {
    autoCaptureIsPunching = false;
    autoCaptureHoldUntil = Date.now() + AUTO_PUNCH_COOLDOWN_MS;
    setAutoCaptureStatus('hold', 'Hold on…');
  }
}

// ─── Punch Handlers ──────────────────────────────────────────────────────────
function closeCheckoutReasonDialog() {
  el.checkoutReasonOverlay.classList.add('hidden');
  el.checkoutReasonList.innerHTML = '';
}

function askCheckoutReason(employeeName) {
  return new Promise(resolve => {
    const reasons = activeCheckoutReasons();
    let settled = false;
    let keyBuffer = '';
    let keyBufferTimer = null;

    const settle = reason => {
      if (settled) return;
      settled = true;
      clearTimeout(keyBufferTimer);
      cleanup();
      closeCheckoutReasonDialog();
      resolve(reason || '');
    };

    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        settle('');
        return;
      }

      if (!/^[0-9]$/.test(event.key)) return;
      event.preventDefault();
      event.stopPropagation();

      keyBuffer += event.key;
      clearTimeout(keyBufferTimer);

      const selectedIndex = Number(keyBuffer) - 1;
      if (selectedIndex >= 0 && selectedIndex < reasons.length) {
        if (keyBuffer === '1' && reasons.length > 9) {
          keyBufferTimer = setTimeout(() => settle(reasons[0]), 500);
          return;
        }
        settle(reasons[selectedIndex]);
        return;
      }

      keyBuffer = event.key === '1' ? '1' : '';
      if (keyBuffer) keyBufferTimer = setTimeout(() => settle(reasons[0]), 500);
    };

    const onCancel = () => settle('');
    const onOverlayClick = event => {
      if (event.target === el.checkoutReasonOverlay) settle('');
    };
    const cleanup = () => {
      document.removeEventListener('keydown', onKeyDown, true);
      el.checkoutReasonCancel.removeEventListener('click', onCancel);
      el.checkoutReasonOverlay.removeEventListener('click', onOverlayClick);
    };

    el.checkoutReasonEmployee.textContent = employeeName
      ? `Punch out for ${employeeName}`
      : 'Punch out requires a reason';
    el.checkoutReasonList.classList.toggle('reason-grid-simple', reasons.length <= 3);
    el.checkoutReasonList.innerHTML = reasons.map((reason, index) => `
      <button type="button" class="reason-option reason-${reason.toLowerCase().replace(/\s+/g, '-')}" data-reason="${esc(reason)}">
        <span class="reason-hotkey">${index + 1}</span>
        ${CHECKOUT_REASON_HINTS[reason] ? `<span class="reason-text"><strong>${esc(reason)}</strong><small>${esc(CHECKOUT_REASON_HINTS[reason])}</small></span>` : `<span>${esc(reason)}</span>`}
      </button>
    `).join('');
    el.checkoutReasonList.querySelectorAll('.reason-option').forEach(button => {
      button.addEventListener('click', () => settle(button.dataset.reason || ''));
    });

    document.addEventListener('keydown', onKeyDown, true);
    el.checkoutReasonCancel.addEventListener('click', onCancel);
    el.checkoutReasonOverlay.addEventListener('click', onOverlayClick);
    el.checkoutReasonOverlay.classList.remove('hidden');
    el.checkoutReasonList.querySelector('.reason-option')?.focus();
  });
}

async function resolveCheckoutReasonAndRetry(result, retry) {
  if (!result?.needsOutReason) return result;
  const reason = await askCheckoutReason(result.employee?.fullName || preview?.employee?.fullName || '');
  if (!reason) return { ok: false, message: 'Checkout reason is required before punching out.' };
  return retry(reason);
}

async function runPunchAction(action) {
  try {
    const result = await action();
    handlePunchResult(result);
    return result;
  } catch (err) {
    showResult('err', 'Attendance Failed', 'Could not mark attendance. Please try again or contact HR.');
    scheduleReset();
    return { ok: false, message: 'Could not mark attendance. Please try again or contact HR.' };
  }
}

async function punchByCode() {
  const code = el.codeInput.value.trim();
  if (!code) {
    showResult('err', 'No Code Entered', 'Type or use the keypad to enter your employee code, then tap Punch.');
    return;
  }
  showResult('busy', 'Processing…', 'Verifying employee record and saving attendance…');
  await runPunchAction(async () => resolveCheckoutReasonAndRetry(
    await api.punchByCode({ code, method: 'RFID' }),
    outReason => api.punchByCode({ code, method: 'RFID', meta: { outReason } })
  ));
}

function resetLivenessUI() {
  if (!el.livenessRail) return;
  el.livenessRail.classList.remove('failed');
  if (el.livenessAction) el.livenessAction.textContent = 'Look at the camera, then start the live face check';
  const steps = el.livenessRail.querySelectorAll('.liveness-steps span');
  if (steps.length >= 5) {
    steps[0].textContent = 'Center';
    steps[1].textContent = 'Left';
    steps[2].textContent = 'Center';
    steps[3].textContent = 'Right';
    steps[4].textContent = 'Verified';
    steps.forEach(s => {
      s.classList.remove('done', 'current');
    });
  }
}

function setLivenessProgress(phase, message, failed = false, order = null) {
  if (!el.livenessRail) return;
  el.livenessRail.classList.toggle('failed', failed);
  el.livenessAction.textContent = message;
  // Also on the picture itself, where the person is looking ("Turn LEFT", "Return to center").
  if (phase >= 0 && phase < 5 && !failed) setAutoCaptureStatus('scanning', message);
  const steps = el.livenessRail.querySelectorAll('.liveness-steps span');
  if (order && steps.length >= 5) {
    steps[1].textContent = order[0] === 'left' ? 'Left' : 'Right';
    steps[3].textContent = order[1] === 'left' ? 'Left' : 'Right';
  }
  steps.forEach((step, index) => {
    step.classList.toggle('done', phase > index);
    step.classList.toggle('current', phase === index && !failed);
  });
}

async function captureLivenessObservation() {
  const video = faceSource();
  const faces = await window.detectFaceGeometry(video);
  if (!faces || faces.length === 0) throw new Error('Keep your face inside the oval.');
  const plausible = faces.filter(f => f.width >= 0.12);
  const pool = plausible.length > 0 ? plausible : faces;
  const face = pool.length === 1 ? pool[0] : [...pool].sort((a, b) => {
    return Math.hypot(a.centerX - 0.5, a.centerY - 0.48) - Math.hypot(b.centerX - 0.5, b.centerY - 0.48);
  })[0];
  return { at: Date.now(), yaw: face.yaw, centerX: face.centerX, centerY: face.centerY, scale: face.width };
}

async function runCameraLivenessChallenge() {
  if (!window.detectFaceGeometry) await window.faceLandmarkerReady;
  if (!window.detectFaceGeometry) throw new Error('The bundled face landmark model could not start.');
  const issued = await api.beginCameraLiveness(selectedTile().camera?.id);
  if (!issued?.ok) throw new Error(issued?.message || 'Could not start privileged liveness challenge.');
  const targets = ['center', issued.order[0], 'center', issued.order[1], 'center'];
  const labels = ['Center your face', `Turn ${issued.order[0].toUpperCase()}`, 'Return to center', `Turn ${issued.order[1].toUpperCase()}`, 'Return to center'];
  const observations = [];
  let phase = 0;
  let consecutive = 0;
  // Turns count from the person's own resting pose, so an off-centre webcam still passes (same rule as the main process).
  let base = null;
  let resting = [];
  const stepMatches = (target, yaw) => base === null
    ? Math.abs(yaw) <= 0.35
    : target === 'center' ? Math.abs(yaw - base) <= 0.20 : target === 'left' ? yaw - base >= 0.27 : yaw - base <= -0.27;
  try {
    while (Date.now() <= issued.expiresAt) {
      setLivenessProgress(phase, labels[phase], false, issued.order);
      let observation = null;
      try {
        observation = await captureLivenessObservation();
      } catch {
        consecutive = 0;
        await new Promise(resolve => setTimeout(resolve, 110));
        continue;
      }
      observations.push(observation);
      if (stepMatches(targets[phase], observation.yaw)) {
        consecutive += 1;
        if (base === null) resting.push(observation.yaw);
      } else {
        consecutive = 0;
        if (base === null) resting = [];
      }
      if (consecutive >= 3) {
        if (base === null) base = resting.slice(-3).reduce((sum, value) => sum + value, 0) / 3;
        if (phase === 4) { setLivenessProgress(5, 'Live person verified', false, issued.order); return { challengeId: issued.id, observations, expiresAt: issued.expiresAt }; }
        phase += 1;
        consecutive = 0;
      }
      await new Promise(resolve => setTimeout(resolve, 110));
    }
    throw new Error('Active liveness challenge expired. Start again.');
  } catch (error) {
    await api.cancelCameraLiveness(issued.id).catch(() => {});
    throw error;
  }
}

async function punchCamera() {
  if (cameraPunchBusy) return { ok: false, message: 'Face verification is already in progress.' };
  cameraPunchBusy = true;
  el.camCaptureBtn.disabled = true;
  try {
    return await performCameraPunch();
  } finally {
    cameraPunchBusy = false;
    el.camCaptureBtn.disabled = false;
  }
}

async function performCameraPunch() {
  const code = el.codeInput.value.trim();
  if (!ipCameraFaceAllowed()) {
    showResult('err', 'IP Camera Blocked', 'A snapshot / MJPEG camera URL cannot prove liveness. Use an rtsp:// camera URL, the local webcam or the fingerprint reader.');
    return { ok: false, message: 'Face punches need live video (rtsp:// or webcam).' };
  }
  clearCapturedPhoto();
  showResult('busy', 'Capturing Evidence…', 'Saving camera snapshot as attendance proof…');
  let evidence = null;
  let descriptor = null;
  let livenessProof = null;

  if (kioskCamMode === 'multi' && multiFaceAllowed()) {
    try {
      const source = faceSource();
      let targetBox = null;
      if (window.detectFaceGeometry) {
        const faces = await window.detectFaceGeometry(source).catch(() => []);
        if (faces && faces.length > 0) {
          targetBox = faces[0].box;
        }
      }
      descriptor = await captureStableDescriptor(() => targetBox, source);
      evidence = await captureEvidence(source);
    } catch (err) {
      const message = err?.message || 'Could not detect face in camera.';
      showResult('err', 'Face Scan Failed', message);
      return { ok: false, message };
    }
    const cameraPayload = {
      mode: 'multi-face',
      code,
      descriptor,
      evidence,
      meta: cameraMeta(selectedTile()),
    };
    return runPunchAction(async () => {
      const firstResult = await api.punchCamera(cameraPayload);
      return resolveCheckoutReasonAndRetry(
        firstResult,
        outReason => api.punchCamera({ ...cameraPayload, cameraAuthorization: firstResult.cameraAuthorization, meta: { ...cameraPayload.meta, outReason } })
      );
    });
  }

  try {
    livenessProof = await runCameraLivenessChallenge();
    // Identity capture right after the turns. One frame from a distant or high IP camera is often not clear enough for
    // the identity model (head tilted, motion blur), so keep trying fresh frames for a few seconds, while the passed
    // challenge is still valid, instead of failing on the first one. Multi-Face mode retries the same way.
    const deadline = Math.min(Date.now() + 5000, (livenessProof.expiresAt || Infinity) - 1500);
    for (;;) {
      try {
        const frame = await assessCameraFrame();
        if (!frame.ok) throw new Error(frame.message);
        const source = faceSource();
        const box = await primaryFaceBox(source);
        descriptor = await captureStableDescriptor(() => box, source);
        evidence = await captureEvidence(source);
        break;
      } catch (attemptError) {
        if (Date.now() >= deadline) throw attemptError;
        setAutoCaptureStatus('scanning', 'Hold still and look at the camera…');
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
  } catch (err) {
    const message = err?.message || 'Could not complete active liveness.';
    setLivenessProgress(-1, message, true);
    showResult('err', 'Liveness Failed', message);
    return { ok: false, message };
  }
  const cameraPayload = {
    code,
    descriptor,
    evidence,
    livenessProof,
    meta: cameraMeta(selectedTile()),
  };
  return runPunchAction(async () => {
    const firstResult = await api.punchCamera(cameraPayload);
    return resolveCheckoutReasonAndRetry(
      firstResult,
      outReason => api.punchCamera({ ...cameraPayload, livenessProof: null, cameraAuthorization: firstResult.cameraAuthorization, meta: { ...cameraPayload.meta, outReason } })
    );
  });
}

async function punchFingerprint() {
  if (fpBusy) return;
  fpBusy = true;
  const code = el.codeInput.value.trim();

  setFpOrb('scanning', 'Scanning… keep finger flat on reader');
  resetFingerprintPreview('Attendance scan started. If this fails before capture, run Test Fingerprint Scanner.');
  showResult('busy', 'Fingerprint Scan', 'Place your finger flat on the fingerprint reader and hold still.');

  const fpPayload = { code };
  const result = await (async () => {
    try {
      return await resolveCheckoutReasonAndRetry(
        await api.punchFingerprint(fpPayload),
        outReason => api.punchFingerprint({ ...fpPayload, meta: { outReason } })
      );
    } catch (err) {
      return { ok: false, message: 'Could not mark attendance. Please try again or contact HR.' };
    } finally {
      fpBusy = false;
    }
  })();

  if (result.ok) {
    setFpOrb('success', 'Fingerprint matched!');
    el.fpQualityFill.style.width = `${Math.max(5, Math.min(100, Number(result.quality || 95)))}%`;
    renderFingerprintPreview(result, 'Matched');
  } else {
    setFpOrb('error', result.message || 'Scan failed. Please try again.');
    if (hasFingerprintPreview(result)) {
      el.fpQualityFill.style.width = `${Math.max(5, Math.min(100, Number(result.quality || 60)))}%`;
      renderFingerprintPreview(result, 'Not matched');
    } else {
      renderFingerprintPreviewError(result.message || 'Attendance scan did not reach scanner capture.');
    }
  }
  handlePunchResult(result);
}

// Tries the camera with the values typed in Settings (unsaved password allowed) so a wrong user or password is caught
// before the preview loop starts; on Hikvision cameras repeated failures trigger the illegal-login lock.
const cameraFields = n => ({
  name: id(`stCam${n}Name`), direction: id(`stCam${n}Direction`), zoom: id(`stCam${n}Zoom`), url: id(`stCam${n}Url`),
  user: id(`stCam${n}User`), password: id(`stCam${n}Password`), test: id(`stCam${n}Test`), result: id(`stCam${n}TestResult`),
});
async function testIpCamera(n) {
  const fields = cameraFields(n);
  if (!fields.result) return;
  if (!fields.url.value.trim()) { fields.result.textContent = 'Enter the camera URL first.'; return; }
  fields.result.textContent = 'Testing…';
  fields.test.disabled = true;
  try {
    const result = await api.testIpCamera({
      cameraId: `cam${n}`,
      zoom: Number(fields.zoom?.value) || 1,
      url: fields.url.value.trim(),
      user: fields.user.value.trim(),
      password: fields.password.value || '',
    });
    fields.result.textContent = result?.ok
      ? `Camera OK: image received (${Math.max(1, Math.round((result.bytes || 0) / 1024))} KB). Save settings to use it.`
      : `Failed: ${result?.message || 'no image'}`;
  } catch (error) {
    fields.result.textContent = `Failed: ${error.message}`;
  } finally {
    fields.test.disabled = false;
  }
}
function updateCameraSourceFields() {
  el.stIpCameraFields?.classList.toggle('hidden', el.stCameraSource?.value !== 'ip');
}

async function testFingerprintScanner() {
  if (fpBusy) return;
  fpBusy = true;
  setFpOrb('scanning', 'Testing scanner... place any finger on the reader');
  resetFingerprintPreview('Waiting for scanner capture...');
  showResult('busy', 'Scanner Test', 'Place any finger on the fingerprint reader. This will not mark attendance.');

  const result = await api.testFingerprintScanner();
  fpBusy = false;

  if (result.ok) {
    const deviceName = result.device?.name || result.device?.type || result.provider || 'Fingerprint reader';
    const quality = Number(result.quality || 0);
    setFpOrb('success', `Scanner OK (${quality}% quality)`);
    el.fpQualityFill.style.width = `${Math.max(5, Math.min(100, quality || 80))}%`;
    renderFingerprintPreview(result);
    showResult('ok', 'Scanner Working', deviceName, `${quality || '--'}%`, [
      result.provider || '',
      result.templateLength ? `${result.templateLength} chars captured` : '',
    ].filter(Boolean));
  } else {
    setFpOrb('error', result.message || 'Scanner test failed.');
    renderFingerprintPreviewError(result.message || 'Could not capture from fingerprint reader.');
    showResult('err', 'Scanner Test Failed', result.message || 'Could not capture from fingerprint reader.');
  }
  scheduleReset();
}

function handlePunchResult(result) {
  if (result.ok) {
    const { employee, action } = result;
    const attendance = result.attendance || result.log || {};
    const timeStr = (result.eventTime || (action === 'OUT' ? attendance.punchOut : attendance.punchIn) || '').slice(0, 5);
    const orgLine = [
      employee.departmentName,
      employee.designationName,
      employee.branchName,
    ].filter(Boolean).join(' · ');
    const reasonLine = result.returnedFromBreak
      ? `Returned from ${result.breakReason || 'break'}`
      : action === 'OUT'
        ? `Out reason: ${result.outReason || 'Shift exit'}`
        : 'Entry recorded';

    showResult('ok',
      result.returnedFromBreak ? 'Return from Break Recorded' : `${action === 'OUT' ? 'Punch Out' : 'Punch In'} Recorded`,
      employee.fullName,
      timeStr,
      [
        employee.employeeCode,
        employee.designationName,
        employee.departmentName,
        result.returnedFromBreak
          ? `Returned from ${result.breakReason || 'break'}`
          : action === 'OUT' ? (result.outReason || 'Shift exit') : attendance.status,
        attendance.method,
        attendance.terminalLocation || kioskState?.terminal?.location || '',
      ].filter(Boolean)
    );
    renderResultEmployee(employee, orgLine || reasonLine);

    el.codeInput.value = '';
    preview = null;
    clearPreview();
    api.getState().then(state => {
      kioskState = state;
      renderBrand();
      refreshTodayFeed();
      renderDirectory(el.dirSearch.value);
    }).catch(() => refreshTodayFeed());
    refreshStats();
    scheduleReset();
  } else {
    showResult('err', 'Attendance Failed', result.message || 'Could not mark attendance. Please try again or contact HR.');
    scheduleReset();
  }
}

// ─── Result Card ──────────────────────────────────────────────────────────────
function showResult(state, status, name, timeStr, metaItems) {
  // Clear any pending reset
  clearTimeout(resetTimer);
  cancelAnimationFrame(countdownRaf);
  el.resultCountdown.classList.add('hidden');
  el.countdownBar.style.transform = '';
  clearResultEmployee();

  el.resultCard.className = `result-card ${state}`;
  el.resultState.textContent = state === 'ok' ? 'ACCEPTED' : state === 'err' ? 'REJECTED' : 'PROCESSING';
  el.resultName.textContent = name || '';
  el.resultDetail.textContent = state === 'busy' ? name : (state === 'ok' ? '' : name);
  el.resultTime.textContent = timeStr || '';

  // For ok state, name goes into resultName and detail is empty; for errors, name IS the detail
  if (state === 'ok') {
    el.resultName.textContent = name;
    el.resultDetail.textContent = '';
  } else if (state === 'err') {
    el.resultName.textContent = '';
    el.resultDetail.textContent = name;
  } else {
    el.resultName.textContent = status;
    el.resultDetail.textContent = name;
    el.resultState.textContent = 'PROCESSING';
  }

  if (state !== 'busy') el.resultState.textContent = status;

  // Meta tags
  el.resultMeta.innerHTML = '';
  if (metaItems?.length) {
    el.resultMeta.innerHTML = metaItems.map(m => `<span>${esc(m)}</span>`).join('');
  }

  // Icon SVGs
  if (state === 'ok') {
    el.resultIcon.innerHTML = `
      <svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
        <polyline points="20 6 9 17 4 12"/>
      </svg>`;
  } else if (state === 'err') {
    el.resultIcon.innerHTML = `
      <svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
        <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
      </svg>`;
  } else {
    el.resultIcon.innerHTML = `
      <svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" opacity="0.7">
        <circle cx="12" cy="12" r="10" stroke-dasharray="4 3"/>
      </svg>`;
  }
}

function renderResultEmployee(employee, metaLine) {
  if (!employee) return;
  const name = employee.fullName || 'Employee';
  const initials = name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
  el.resultEmpName.textContent = name;
  el.resultEmpMeta.textContent = metaLine || [employee.departmentName, employee.designationName].filter(Boolean).join(' · ');
  const pictureUrl = safeImageUrl(employee.pictureUrl);
  if (pictureUrl) {
    el.resultAvatar.innerHTML = `<img src="${esc(pictureUrl)}" alt="" />`;
  } else {
    el.resultAvatar.textContent = initials || '?';
  }
  el.resultEmployee.classList.remove('hidden');
}

function clearResultEmployee() {
  el.resultEmployee.classList.add('hidden');
  el.resultAvatar.innerHTML = '';
  el.resultEmpName.textContent = '';
  el.resultEmpMeta.textContent = '';
}

function resetResultToIdle() {
  el.resultCard.className = 'result-card idle';
  clearCapturedPhoto();
  clearResultEmployee();
  resetLivenessUI();
  el.resultState.textContent = 'TERMINAL READY';
  el.resultName.textContent = 'Attendance Kiosk Online';
  if (activeMode === MODE.CAM) {
    if (kioskCamMode === 'multi') {
      el.resultDetail.innerHTML = [
        '<span class="guide-line"><b>1.</b> Look directly towards the camera.</span>',
        '<span class="guide-line"><b>2.</b> AI recognizes faces and marks attendance instantly.</span>',
        '<span class="guide-line"><b>3.</b> Continuous multi-person detection is active.</span>',
      ].join('');
    } else {
      const auto = isAutoCaptureEnabled();
      el.resultDetail.innerHTML = [
        '<span class="guide-line"><b>1.</b> Keep face inside the oval marker.</span>',
        '<span class="guide-line"><b>2.</b> Look straight and hold still.</span>',
        auto
          ? '<span class="guide-line"><b>3.</b> Auto-capture will punch automatically.</span>'
          : '<span class="guide-line"><b>3.</b> Tap Capture &amp; Punch.</span>',
        kioskState?.terminal?.branchId
          ? '<span class="guide-line"><b>4.</b> Visiting from another branch? Enter your complete employee ID first.</span>'
          : '',
      ].filter(Boolean).join('');
    }
  } else {
    el.resultDetail.textContent = 'Select a punch method, then enter employee code or scan fingerprint.';
  }
  el.resultTime.textContent = '';
  el.resultMeta.innerHTML = '';
  el.resultCountdown.classList.add('hidden');
  el.resultIcon.innerHTML = `
    <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.4">
      <circle cx="12" cy="12" r="10"/>
      <line x1="12" y1="8" x2="12" y2="12"/>
      <line x1="12" y1="16" x2="12.01" y2="16"/>
    </svg>`;
  setFpOrb('idle');
  if (activeMode === MODE.CODE) el.codeInput.focus();
}

function scheduleReset() {
  clearTimeout(resetTimer);
  cancelAnimationFrame(countdownRaf);
  el.resultCountdown.classList.remove('hidden');
  el.countdownBar.style.transform = 'scaleX(1)';
  countdownStart = performance.now();

  function animateBar(now) {
    const elapsed = now - countdownStart;
    const progress = Math.min(1, elapsed / RESULT_AUTO_RESET_MS);
    el.countdownBar.style.transform = `scaleX(${1 - progress})`;
    if (progress < 1) {
      countdownRaf = requestAnimationFrame(animateBar);
    }
  }
  countdownRaf = requestAnimationFrame(animateBar);
  resetTimer = setTimeout(resetResultToIdle, RESULT_AUTO_RESET_MS);
}

// ─── Stats & Feed ────────────────────────────────────────────────────────────
async function refreshStats() {
  try {
    const stats = await api.getStats();
    el.statIn.textContent = stats.inCount;
    el.statOut.textContent = stats.outCount;
    el.statTotal.textContent = stats.totalActive;
    el.statPending.textContent = stats.pendingSync;

    setPill(el.pillBridge, stats.bridgeRunning ? 'online' : 'offline');
    setPill(el.pillSync, stats.pendingSync > 0 ? 'warning' : 'online');

    if (stats.lastSync) {
      const t = new Date(stats.lastSync);
      el.syncStatus.textContent = `Last sync: ${t.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit' })}${serverReachable === false ? ' · offline, punches queued' : ''}`;
    } else {
      el.syncStatus.textContent = 'Not yet synced';
    }
  } catch {}
}

function refreshTodayOnlyFeedLegacy() {
  if (!kioskState) return;
  const today = todayStr();
  el.todayDateLabel.textContent = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });

  const logs = (kioskState.attendances || [])
    .filter(l => l.date === today)
    .sort((a, b) => {
      const ta = b.punchOut || b.punchIn || '';
      const tb = a.punchOut || a.punchIn || '';
      return ta.localeCompare(tb);
    });

  if (!logs.length) {
    el.todayFeed.innerHTML = '<div class="feed-empty">No punches recorded today.</div>';
    return;
  }

  const employees = kioskState.employees || [];
  el.todayFeed.innerHTML = logs.map(log => {
    const emp = employees.find(e => (e.id && e.id === log.employeeId) || (e.employeeCode && e.employeeCode === log.employeeId) || (e.employeeCode && log.employeeCode && e.employeeCode === log.employeeCode));
    const name = emp?.fullName || log.employeeName || log.employeeCode || log.employeeId;
    const initials = name.split(' ').filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'E';
    const isOut = log.punchOut;
    const isLate = log.status === 'Late';
    const rowClass = isOut ? 'row-out' : isLate ? 'row-late' : 'row-ok';
    const badge = isOut ? `<span class="feed-badge badge-out">OUT</span>`
      : isLate ? `<span class="feed-badge badge-late">LATE</span>`
      : `<span class="feed-badge badge-in">IN</span>`;
    return `<div class="feed-row ${rowClass}">
      <div class="feed-avatar-sm">${esc(initials)}</div>
      <div class="feed-info">
        <div class="feed-name">${esc(name)}</div>
        <div class="feed-sub">${esc(log.method || 'Code')} · ${esc(log.status || '')}</div>
      </div>
      <div class="feed-times">
        <div class="feed-in">${esc(log.punchIn?.slice(0,5) || '--')}</div>
        ${log.punchOut ? `<div class="feed-out">${esc(log.punchOut.slice(0,5))}</div>` : ''}
      </div>
      ${badge}
    </div>`;
  }).join('');
}

// Every employee of every branch is synced so anyone can punch here, but the screen shows only attendance marked at
// this kiosk (atThisKiosk is decided in the main process) and the employees who marked it.
function isLocalLog(log) { return !!log.atThisKiosk; }
function localEmployees() {
  const ids = new Set((kioskState?.attendances || []).filter(isLocalLog).map(l => l.employeeId));
  return (kioskState?.employees || []).filter(e => ids.has(e.id) || ids.has(e.employeeCode));
}

function refreshTodayFeed() {
  if (!kioskState) return;
  el.todayDateLabel.textContent = 'Last 10 at this kiosk';

  const employees = kioskState.employees || [];
  const transactions = (kioskState.attendances || []).filter(isLocalLog).flatMap(log => {
    const items = [];
    if (log.punchIn) items.push({ log, action: 'IN', at: `${log.date || ''}T${log.punchIn}` });
    for (const attendanceBreak of Array.isArray(log.breaks) ? log.breaks : []) {
      if (attendanceBreak.outAt) {
        items.push({
          log,
          action: 'OUT',
          at: `${log.date || ''}T${attendanceBreak.outAt}`,
          eventTime: attendanceBreak.outAt,
          reason: attendanceBreak.reason,
        });
      }
      if (attendanceBreak.returnAt) {
        items.push({
          log,
          action: 'IN',
          at: `${log.date || ''}T${attendanceBreak.returnAt}`,
          eventTime: attendanceBreak.returnAt,
          reason: `Returned from ${attendanceBreak.reason || 'break'}`,
        });
      }
    }
    if (log.punchOut) items.push({ log, action: 'OUT', at: `${log.date || ''}T${log.punchOut}` });
    return items;
  }).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 10);

  if (!transactions.length) {
    el.todayFeed.innerHTML = '<div class="feed-empty">No attendance marked at this kiosk yet.</div>';
    return;
  }

  el.todayFeed.innerHTML = transactions.map(item => {
    const { log, action } = item;
    const emp = employees.find(e => (e.id && e.id === log.employeeId) || (e.employeeCode && e.employeeCode === log.employeeId) || (e.employeeCode && log.employeeCode && e.employeeCode === log.employeeCode));
    const name = emp?.fullName || log.employeeName || log.employeeCode || log.employeeId;
    const initials = name.split(' ').filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || 'E';
    const pictureUrl = safeImageUrl(emp?.pictureUrl || emp?.photoUrl || emp?.profileImage || emp?.imageUrl || '');
    const isOut = action === 'OUT';
    const isLate = action === 'IN' && log.status === 'Late';
    const rowClass = isOut ? 'row-out' : isLate ? 'row-late' : 'row-ok';
    const badge = isOut ? `<span class="feed-badge badge-out">OUT</span>`
      : isLate ? `<span class="feed-badge badge-late">LATE</span>`
      : `<span class="feed-badge badge-in">IN</span>`;
    const time = item.eventTime || (action === 'OUT' ? log.punchOut : log.punchIn);
    const dateLabel = log.date ? new Date(`${log.date}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : '';
    const avatar = pictureUrl ? `<img src="${esc(pictureUrl)}" alt="" />` : esc(initials);

    return `<div class="feed-row ${rowClass}">
      <div class="feed-avatar-sm">${avatar}</div>
      <div class="feed-info">
        <div class="feed-name">${esc(name)}</div>
        <div class="feed-sub">${esc([dateLabel, item.reason || log.method || 'Code', log.status || ''].filter(Boolean).join(' · '))}</div>
      </div>
      <div class="feed-times">
        <div class="${isOut ? 'feed-out' : 'feed-in'}">${esc(time?.slice(0,5) || '--')}</div>
      </div>
      ${badge}
    </div>`;
  }).join('');
}

function renderDirectory(filter) {
  if (!kioskState) return;
  const q = (filter || '').toLowerCase();
  const today = todayStr();
  const todayLogs = (kioskState.attendances || []).filter(l => l.date === today);

  // The list shows this kiosk's people; a search covers every synced employee (all branches) so staff can check that
  // someone is on the terminal before their first punch here.
  const employees = localEmployees();
  const synced = (kioskState.employees || []).filter(e => e.status !== 'Terminated');
  const list = (q ? synced : employees.filter(e => e.status !== 'Terminated'))
    .filter(e => !q || `${e.fullName} ${e.employeeCode}`.toLowerCase().includes(q))
    .slice(0, DIR_RENDER_LIMIT);

  el.dirCount.textContent = String(employees.filter(e => e.status === 'Active').length);

  if (!list.length) {
    el.dirList.innerHTML = q
      ? '<div class="feed-empty">No employees found.</div>'
      : `<div class="feed-empty">${synced.length} employees synced from all branches. They are listed here after they mark attendance at this kiosk. Search to find anyone.</div>`;
    return;
  }

  el.dirList.innerHTML = list.map(emp => {
    const templates = getFingerprintTemplates(emp);
    const hasFp = templates.length > 0;
    const log = todayLogs.find(l => (l.employeeId && (l.employeeId === emp.id || l.employeeId === emp.employeeCode)));
    const punchedIn = log?.punchIn && !log?.punchOut;
    const classes = [hasFp ? 'has-fp' : '', punchedIn ? 'punched-in' : ''].filter(Boolean).join(' ');
    const lastReturnAt = Array.isArray(log?.breaks) ? log.breaks.at(-1)?.returnAt : '';
    const status = punchedIn
      ? `In since ${(lastReturnAt || log.punchIn)?.slice(0,5)}`
      : log?.punchOut
        ? `${log.outReason || 'Out'} ${log.punchOut?.slice(0,5)}`
        : hasFp ? `${templates.length} FP template${templates.length > 1 ? 's' : ''}` : 'No fingerprint';
    return `<div class="dir-row ${classes}" data-code="${esc(emp.employeeCode)}">
      <div class="dir-dot"></div>
      <div class="dir-info">
        <div class="dir-name">${esc(emp.fullName)}</div>
        <div class="dir-code">${esc(emp.employeeCode)} · ${esc(status)}</div>
      </div>
    </div>`;
  }).join('');

  document.querySelectorAll('.dir-row').forEach(row => {
    row.addEventListener('click', () => {
      el.codeInput.value = row.dataset.code;
      el.codeInput.focus();
      scheduleEmployeeLookup();
      // On small screens, scroll input into view
      el.codeInput.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });
}

function normalizeFingerprintTemplate(template) {
  if (!template) return '';
  if (typeof template === 'string') return template.trim();
  if (typeof template !== 'object') return '';
  return String(template.template || template.sample || template.data || template.fmd || template.value || template.base64 || '').trim();
}

function getFingerprintTemplates(employee) {
  const source =
    employee?.fingerprintTemplates ||
    employee?.fingerprints ||
    employee?.biometricTemplates ||
    employee?.biometrics?.fingerprintTemplates ||
    employee?.biometric?.fingerprintTemplates ||
    [];
  const list = Array.isArray(source) ? source : [source];
  return list.map(normalizeFingerprintTemplate).filter(Boolean);
}

async function renderEventLog() {
  try {
    const events = await api.getEvents();
    el.eventLog.innerHTML = events.slice(0, 20).map(ev => {
      const t = new Date(ev.at);
      const timeStr = t.toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit' });
      return `<div class="event-row">
        <div class="event-type-dot ${ev.type || 'system'}"></div>
        <span class="event-msg">${esc(ev.message || '')}</span>
        <span class="event-time">${timeStr}</span>
      </div>`;
    }).join('') || '<div class="feed-empty">No recent events.</div>';
  } catch {}
}

// ─── Sync ────────────────────────────────────────────────────────────────────
// null until the first sync; false when the last sync never reached the server (Wi-Fi/LAN off, server down).
let serverReachable = null;
function onlinePillState(report) {
  if (report?.reachable === false || report?.notRegistered) return 'offline';
  return (report?.errors?.length || 0) > 0 ? 'warning' : 'online';
}

async function performSync() {
  el.syncBtn.classList.add('spinning');
  el.syncStatus.textContent = 'Syncing…';
  try {
    const { report } = await api.sync();
    kioskState = await api.getState();
    renderBrand();
    updateRegistrationBanner();
    applyModeSecurity();
    const errs = report.errors?.length || 0;
    serverReachable = report.reachable !== false;
    el.syncStatus.textContent = !serverReachable
      ? 'Server unreachable — offline mode, punches are queued'
      : report.notRegistered
        ? 'Not registered — open Settings to register this kiosk'
        : errs
          ? `${errs} sync warning(s)`
          : `Synced: ${report.employees} emp, ${report.biometricTemplates || 0} bio, ${report.departments || 0} dept, ${report.pushed} pushed`;
    setPill(el.pillOnline, onlinePillState(report));
    renderDirectory(el.dirSearch.value);
    refreshTodayFeed();
    refreshStats();
    renderEventLog();
  } catch (err) {
    el.syncStatus.textContent = kioskState?.deviceRegistration?.registered === false
      ? 'Not registered — open Settings to register this kiosk'
      : 'Sync failed — offline mode';
    setPill(el.pillOnline, 'offline');
  } finally {
    el.syncBtn.classList.remove('spinning');
  }
}

// ─── Status Pills ─────────────────────────────────────────────────────────────
function setPill(pill, state) {
  pill.className = `status-pill ${state}`;
}

// ─── Admin PIN ────────────────────────────────────────────────────────────────
// Settings, Exit, clearing the cache and removing the device key need the admin PIN. The main process checks it and
// refuses those actions without an open admin session; this dialog only collects it.
let pinResolver = null;
function closePinDialog(value) {
  if (!pinResolver) return;
  const resolve = pinResolver;
  pinResolver = null;
  el.pinOverlay.classList.add('hidden');
  el.pinOverlay.setAttribute('aria-hidden', 'true');
  el.pinInput.value = '';
  el.pinConfirmInput.value = '';
  resolve(value);
}

// PIN typing help. Urdu/Arabic keyboards type ۱۲۳ instead of 123 and a number pad with Num Lock off types
// nothing; behind password dots both looked like "must be 6 to 12 digits". Digits of those scripts become 0-9,
// anything else is dropped, and the dialog says how many digits it has.
let pinSetupMode = false;
function toAsciiDigits(value) {
  return String(value || '').replace(/[\u0660-\u0669\u06F0-\u06F9\uFF10-\uFF19]/g, ch => {
    const code = ch.charCodeAt(0);
    return String(code - (code >= 0xFF10 ? 0xFF10 : code >= 0x06F0 ? 0x06F0 : 0x0660));
  });
}
function cleanPinField(input) {
  const clean = toAsciiDigits(input.value).replace(/\D/g, '').slice(0, 12);
  if (input.value !== clean) input.value = clean;
}
function updatePinHint(numLockOff = false) {
  const count = el.pinInput.value.length;
  if (numLockOff) { el.pinHint.textContent = 'Num Lock is off: press Num Lock, then type the PIN.'; el.pinHint.style.color = '#fbbf24'; return; }
  el.pinHint.style.color = '#9fb3cf';
  if (!count) { el.pinHint.textContent = pinSetupMode ? 'Digits only, 6 to 12.' : 'Digits only.'; return; }
  el.pinHint.textContent = `${count} digit${count === 1 ? '' : 's'}${pinSetupMode && count < 6 ? ` \u2013 ${6 - count} more needed` : ''}`;
}

function askPin({ title, text, setup = false, error = '' }) {
  if (pinResolver) return Promise.resolve(null);
  pinSetupMode = setup;
  el.pinShow.checked = false;
  el.pinInput.type = 'password';
  el.pinConfirmInput.type = 'password';
  el.pinTitle.textContent = title;
  el.pinText.textContent = text;
  el.pinLabel.textContent = setup ? 'New admin PIN (6 to 12 digits)' : 'Admin PIN';
  el.pinConfirmField.classList.toggle('hidden', !setup);
  el.pinError.textContent = error;
  el.pinError.classList.toggle('hidden', !error);
  el.pinInput.value = '';
  el.pinConfirmInput.value = '';
  updatePinHint();
  el.pinOverlay.classList.remove('hidden');
  el.pinOverlay.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => el.pinInput.focus());
  return new Promise(resolve => {
    pinResolver = resolve;
    el.pinConfirm.onclick = () => {
      cleanPinField(el.pinInput);
      cleanPinField(el.pinConfirmInput);
      const pin = el.pinInput.value;
      if (setup && (pin.length < 6 || pin.length > 12)) {
        el.pinError.textContent = pin.length ? `The PIN needs 6 to 12 digits; you typed ${pin.length}.` : 'No digits were typed. On a number pad, switch Num Lock on.';
        el.pinError.classList.remove('hidden');
        el.pinInput.focus();
        return;
      }
      if (setup && pin !== el.pinConfirmInput.value) {
        el.pinError.textContent = 'The two PINs do not match.';
        el.pinError.classList.remove('hidden');
        el.pinConfirmInput.focus();
        return;
      }
      closePinDialog(pin);
    };
  });
}

// Resolves true once the main process has an open admin session (setting the first PIN when none exists yet).
async function ensureAdmin(purpose) {
  const status = await api.adminStatus().catch(() => null);
  if (!status) return false;
  if (status.unlocked) return true;
  if (!status.pinSet) {
    // First open after install, or after upgrading from a build without a PIN: registration and data are kept.
    let error = '';
    for (;;) {
      const pin = await askPin({ title: 'Set the admin PIN', text: 'This kiosk has no admin PIN yet. Choose one now; it will be needed for Settings, Exit, clearing the local cache and removing the device key. Keep it away from employees.', setup: true, error });
      if (pin === null) return false;
      const result = await api.adminSetPin(pin);
      if (result?.ok) return true;
      error = result?.message || 'The PIN could not be saved.';
    }
  }
  let error = status.lockedUntil ? `Locked after wrong PINs. Try again at ${new Date(status.lockedUntil).toLocaleTimeString('en-GB')}.` : '';
  for (;;) {
    const pin = await askPin({ title: 'Enter admin PIN', text: `The admin PIN is required to ${purpose}.`, error });
    if (pin === null) return false;
    const result = await api.adminUnlock(pin);
    if (result?.ok) return true;
    error = result?.message || 'Wrong PIN.';
  }
}

async function changeAdminPin() {
  if (!(await ensureAdmin('change the admin PIN'))) return;
  let error = '';
  for (;;) {
    const pin = await askPin({ title: 'Change the admin PIN', text: 'Enter the new admin PIN twice.', setup: true, error });
    if (pin === null) return;
    const result = await api.adminSetPin(pin);
    if (result?.ok) { await showMessageDialog({ tone: 'success', eyebrow: 'Admin PIN', title: 'Admin PIN changed', message: 'Use the new PIN from now on.' }); return; }
    error = result?.message || 'The PIN could not be saved.';
  }
}

// A protected action answered "admin PIN required" (the admin session timed out): close Settings and say so.
function adminSessionExpired(result) {
  if (!result?.adminRequired) return false;
  closeSettings();
  showResult('err', 'ADMIN PIN REQUIRED', 'The admin session ended. Open Settings again and enter the admin PIN.');
  scheduleReset();
  return true;
}

// ─── Settings Dialog ──────────────────────────────────────────────────────────
async function openSettings() {
  if (!kioskState) return false;
  if (!(await ensureAdmin('open Settings'))) return false;
  const t = kioskState.terminal;
  el.stTerminalId.value     = t.id || '';
  el.stLocation.value       = t.location || '';
  el.stBranchId.innerHTML = [
    '<option value="">Select a branch…</option>',
    ...(kioskState.branches || []).map(branch => {
      const label = [branch.code, branch.name, branch.city].filter(Boolean).join(' · ');
      return `<option value="${esc(branch.id)}">${esc(label)}</option>`;
    }),
  ].join('');
  el.stBranchId.value = t.branchId || '';
  if (el.stCameraSource) el.stCameraSource.value = t.cameraSource === 'ip' ? 'ip' : 'webcam';
  [1, 2].forEach(n => {
    const camera = (t.ipCameras || [])[n - 1] || {};
    const fields = cameraFields(n);
    if (!fields.url) return;
    fields.name.value = camera.name || `Camera ${n}`;
    fields.direction.value = camera.direction || 'both';
    if (fields.zoom) fields.zoom.value = String(camera.zoom || 1);
    fields.url.value = camera.url || '';
    fields.user.value = camera.user || '';
    fields.password.value = '';
    fields.password.placeholder = camera.passwordSet ? '•••••••• saved; leave blank to keep' : 'camera password';
    fields.result.textContent = '';
  });
  if (el.stOutCameraReason) {
    const reasons = activeCheckoutReasons();
    const saved = t.outCameraReason || '';
    el.stOutCameraReason.innerHTML = ['<option value="">Ask on screen</option>',
      ...[...new Set([...reasons, ...(saved ? [saved] : [])])].map(reason => `<option value="${esc(reason)}">${esc(reason)}</option>`)].join('');
    el.stOutCameraReason.value = saved;
  }
  updateCameraSourceFields();
  el.stAllowCodeOnlyPunch.checked = !!t.allowCodeOnlyPunch;
  if (el.stAllowMultiFace) el.stAllowMultiFace.checked = t.allowMultiFaceMode === true;
  if (el.stAllowUnverifiedBridge) el.stAllowUnverifiedBridge.checked = t.allowUnverifiedBridge === true;
  el.stReqCodeFp.checked    = !!t.requireCodeWithFingerprint;
  el.stReqCodeCam.checked   = false;
  el.stAutoCaptureCamera.checked = t.autoCaptureCamera !== false;
  el.stAutoFullscreen.checked = !!t.autoFullscreen;
  if (el.stClassicTheme) el.stClassicTheme.checked = !!t.classicTheme;

  const st = kioskState.syncTarget;
  if (st) {
    el.stSyncInfo.textContent = [
      `Kiosk version: ${kioskState.appVersion || 'unknown'}`,
      kioskState.deviceRegistration?.clientName ? `Client: ${kioskState.deviceRegistration.clientName}` : null,
      // Before registration the kiosk has no client server of its own; the built-in default is only a placeholder and
      // is replaced by the address from the setup code (or typed server address) when the kiosk is registered.
      kioskState.deviceRegistration?.registered
        ?`Portal: ${kioskState.deviceRegistration.portalUrl}${kioskState.deviceRegistration.usingFallback ? ' (fallback address)' : ''}`
        : 'Portal: not registered yet. Register this kiosk below (setup code or server address) to connect it to the client\'s server.',
      (st.portalUrls || []).length > 1 ? `Server addresses: ${st.portalUrls.join(', ')}` : null,
      `Collections: ${(st.collections || []).join(', ')}`,
      `Store: ${kioskState.storePath || '—'}`,
    ].filter(Boolean).join('\n');
  }

  renderSettingsEvents();
  renderRegistration(kioskState.deviceRegistration);
  // The server address in use can change after a fallback; show the current one.
  api.deviceStatus().then(registration => {
    if (!registration || !kioskState) return;
    const changed = registration.registered !== kioskState.deviceRegistration?.registered
      || registration.portalUrl !== kioskState.deviceRegistration?.portalUrl;
    kioskState.deviceRegistration = registration;
    if (changed) renderRegistration(registration);
  }).catch(() => { /* keep what is shown */ });
  el.settingsOverlay.classList.remove('hidden');
  return true;
}

function updateRegistrationBanner() {
  el.regBanner?.classList.toggle('hidden', kioskState?.deviceRegistration?.registered !== false);
}

// "Server: <url> (primary|fallback)" line under the registration status.
function serverInUseText(registration) {
  if (!registration?.portalUrl) return '';
  const urls = registration.portalUrls || [];
  const role = urls.length > 1 ? (registration.usingFallback ? ' (fallback address)' : ' (primary address)') : '';
  return `Server in use: ${registration.portalUrl}${role}`;
}

// Heading: the registered client's name, so one installer serves every company.
function renderBrand() {
  const node = document.getElementById('brandName');
  if (!node) return;
  const client = kioskState?.deviceRegistration?.registered ? String(kioskState.deviceRegistration.clientName || '').trim() : '';
  node.textContent = client ? `${client} Attendance` : 'Attendance Kiosk';
  document.title = node.textContent;
}

function renderRegistration(registration) {
  renderBrand();
  const registered = !!registration?.registered;
  updateRegistrationBanner();
  const client = registration?.clientName ? ` for ${registration.clientName}` : '';
  el.stRegStatus.textContent = registered
    ? `Registered${client} as "${registration.name}" on ${new Date(registration.registeredAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}.`
    : `Not registered. This kiosk cannot download employees or upload punches until it is registered. Use the setup code from the web portal.`;
  el.stRegStatus.style.color = registered ? 'var(--em)' : 'var(--red)';
  if (el.stRegServer) {
    el.stRegServer.textContent = registered ? serverInUseText(registration) : '';
    el.stRegServer.classList.toggle('hidden', !registered);
  }
  el.stRegForm.classList.toggle('hidden', registered);
  el.stRegister.classList.toggle('hidden', registered);
  el.stUnregister.classList.toggle('hidden', !registered);
  el.stRegPassword.value = '';
  if (registered && el.stRegSetupCode) el.stRegSetupCode.value = '';
  // Start from the address the kiosk uses now, so a new client only has to overwrite it.
  if (el.stRegServerUrl && !registered && !el.stRegServerUrl.value) el.stRegServerUrl.value = registration?.portalUrl || '';
  updateRegistrationMethod();
}

function registrationMethod() {
  return el.stRegMethodAccount?.checked ? 'account' : 'code';
}

function updateRegistrationMethod() {
  const method = registrationMethod();
  el.stRegCodeFields?.classList.toggle('hidden', method !== 'code');
  el.stRegAccountFields?.classList.toggle('hidden', method !== 'account');
  if (method === 'code') previewSetupCode();
}

// Shows who the pasted code belongs to before Register is pressed; parse errors appear inline.
let setupCodePreviewSeq = 0;
async function previewSetupCode() {
  const preview = el.stRegCodePreview;
  if (!preview || !el.stRegSetupCode) return null;
  const text = el.stRegSetupCode.value.trim();
  const seq = ++setupCodePreviewSeq;
  if (!text) {
    preview.textContent = '';
    preview.className = 'form-help full';
    return null;
  }
  const parsed = await api.parseSetupCode(text);
  if (seq !== setupCodePreviewSeq) return parsed;
  if (parsed.ok) {
    const fallback = parsed.urls.length > 1 ? ` (fallback: ${parsed.urls[1]})` : '';
    preview.textContent = `Client: ${parsed.clientName || '—'} · Server: ${parsed.urls[0]}${fallback}`;
    preview.className = 'form-help full reg-code-preview-ok';
  } else {
    preview.textContent = parsed.error || 'This is not a kiosk setup code';
    preview.className = 'form-help full reg-code-preview-error';
  }
  return parsed;
}

async function registerKiosk() {
  const useCode = registrationMethod() === 'code';
  if (useCode) {
    const parsed = await previewSetupCode();
    if (!parsed?.ok) {
      if (!parsed) {
        el.stRegCodePreview.textContent = 'Paste the setup code';
        el.stRegCodePreview.className = 'form-help full reg-code-preview-error';
      }
      el.stRegSetupCode.focus();
      return;
    }
  } else {
    // Point at the empty box instead of sending an incomplete request.
    const missing = [
      [el.stRegServerUrl, 'Enter the server address.'],
      [el.stRegEmail, 'Enter the kiosk account email or username.'],
      [el.stRegPassword, 'Enter the kiosk account password.'],
    ].find(([input]) => input && !input.value.trim());
    if (missing) {
      el.stRegStatus.textContent = missing[1];
      el.stRegStatus.style.color = 'var(--red)';
      missing[0].focus();
      return;
    }
  }
  el.stRegister.disabled = true;
  el.stRegStatus.textContent = 'Registering…';
  el.stRegStatus.style.color = '';
  try {
    const result = await api.registerDevice(useCode
      ? { setupCode: el.stRegSetupCode.value }
      : { email: el.stRegEmail.value, password: el.stRegPassword.value, serverUrl: el.stRegServerUrl?.value || '' });
    el.stRegPassword.value = '';
    if (!result.ok) {
      el.stRegStatus.textContent = result.error || 'Registration failed.';
      el.stRegStatus.style.color = 'var(--red)';
      el.stRegStatus.style.whiteSpace = 'pre-line'; // one line per server address tried
      return;
    }
    if (kioskState) kioskState.deviceRegistration = result;
    renderRegistration(result);
    renderSettingsEvents();
    performSync();
  } finally {
    el.stRegister.disabled = false;
  }
}

async function unregisterKiosk() {
  const confirmed = await showMessageDialog({
    tone: 'danger',
    eyebrow: 'Server Registration',
    title: 'Remove this kiosk\'s device key?',
    message: 'The kiosk will stop syncing until it is registered again. Punches stay queued on this PC.',
    detail: 'To block a lost or stolen kiosk, also revoke it from the web portal.',
    confirmLabel: 'Remove Key',
    cancelLabel: 'Keep',
    showCancel: true,
  });
  if (!confirmed) return;
  const registration = await api.unregisterDevice();
  if (adminSessionExpired(registration)) return;
  if (kioskState) kioskState.deviceRegistration = registration;
  renderRegistration(registration);
}

async function renderSettingsEvents() {
  try {
    const events = await api.getEvents();
    el.stEventsLog.innerHTML = events.slice(0, 50).map(ev => {
      const t = new Date(ev.at);
      const timeStr = t.toLocaleTimeString('en-GB', { hour12: false });
      return `<div class="ev-row">
        <div class="ev-dot ${ev.type || 'system'}"></div>
        <span class="ev-msg">${esc(ev.message || '')}</span>
        <span class="ev-time">${timeStr}</span>
      </div>`;
    }).join('') || '<div style="color:var(--t3);font-size:12px;padding:8px">No events logged yet.</div>';
  } catch {}
}

function closeSettings() {
  el.settingsOverlay.classList.add('hidden');
  api.adminLock().catch(() => {});
}

async function saveSettings() {
  if (!el.stBranchId.value) {
    el.stBranchId.focus();
    el.stBranchId.style.borderColor = 'var(--red)';
    el.stSyncInfo.textContent = 'Assign this kiosk to a branch before saving. This limits the local employee and biometric cache.';
    return;
  }
  el.stBranchId.style.borderColor = '';
  const enablingMultiFace = !!el.stAllowMultiFace?.checked && kioskState?.terminal?.allowMultiFaceMode !== true;
  if (enablingMultiFace) {
    const confirmed = await showMessageDialog({
      tone: 'danger',
      eyebrow: 'Security Exception',
      title: 'Allow Multi-Face walk-through?',
      message: 'Multi-Face mode punches people as they walk past. Each face must blink, must not be shown on a phone, screen or printed photo, and must have its own head and shoulders in view.',
      detail: 'A face shown on a phone or screen is refused and HR is alerted. A video of a person blinking can still pass: for the strictest check use the 1-on-1 live face check, which stays available.',
      confirmLabel: 'Allow Multi-Face',
      cancelLabel: 'Keep Off',
      showCancel: true,
    });
    if (!confirmed) {
      el.stAllowMultiFace.checked = false;
      return;
    }
  }
  const enablingCodeOnly = el.stAllowCodeOnlyPunch.checked && !kioskState?.terminal?.allowCodeOnlyPunch;
  if (enablingCodeOnly) {
    const confirmed = await showMessageDialog({
      tone: 'danger',
      eyebrow: 'Security Exception',
      title: 'Enable code-only attendance?',
      message: 'This removes biometric proof from the Employee Code tab and can allow one person to punch for another employee.',
      detail: 'Enable it only as a controlled temporary fallback. Fingerprint or Camera verification is strongly recommended.',
      confirmLabel: 'Enable High-Risk Mode',
      cancelLabel: 'Keep Disabled',
      showCancel: true,
    });
    if (!confirmed) {
      el.stAllowCodeOnlyPunch.checked = false;
      return;
    }
  }
  const terminal = await api.saveSettings({
    id: el.stTerminalId.value.trim() || 'KIOSK-WIN-01',
    location: el.stLocation.value.trim() || 'Main Entrance Gate-1',
    branchId: el.stBranchId.value,
    cameraSource: el.stCameraSource?.value === 'ip' ? 'ip' : 'webcam',
    ipCameras: [1, 2].map(n => {
      const fields = cameraFields(n);
      return { name: fields.name.value.trim(), direction: fields.direction.value, zoom: Number(fields.zoom?.value) || 1, url: fields.url.value.trim(), user: fields.user.value.trim(), password: fields.password.value || '' };
    }),
    outCameraReason: el.stOutCameraReason?.value || '',
    allowCodeOnlyPunch: el.stAllowCodeOnlyPunch.checked,
    allowMultiFaceMode: !!el.stAllowMultiFace?.checked,
    allowUnverifiedBridge: !!el.stAllowUnverifiedBridge?.checked,
    requireCodeWithFingerprint: el.stReqCodeFp.checked,
    requireCodeWithCamera: false,
    autoCaptureCamera: el.stAutoCaptureCamera.checked,
    autoFullscreen: el.stAutoFullscreen.checked,
    classicTheme: !!el.stClassicTheme?.checked,
  });
  if (adminSessionExpired(terminal)) return;
  if (kioskState) kioskState.terminal = terminal;
  [1, 2].forEach(n => { const fields = cameraFields(n); if (fields.password) fields.password.value = ''; });
  selectedCameraIndex = 0;
  applyKioskTheme();
  applyModeSecurity();
  if (activeMode === MODE.CAM) startCamera();
  closeSettings();
  await performSync();
  const branchName = kioskState?.assignedBranch?.name || 'Branch not assigned';
  el.terminalLine.textContent = `${branchName} · ${terminal.location} · ${terminal.id}`;
  renderAppVersion();
  if (activeMode === MODE.CAM) {
    const autoCapture = !!terminal.autoCaptureCamera;
    el.camCaptureBtn.classList.remove('hidden');
    if (autoCapture) startAutoCapture();
    else stopAutoCapture();
    resetResultToIdle();
  }
  showResult('ok', 'SETTINGS SAVED', 'Kiosk configuration updated successfully.');
  scheduleReset();
}

// ─── Local Maintenance Confirmation ──────────────────────────────────────────
function closeMessageDialog(confirmed = false) {
  if (!messageResolver) return;
  const resolve = messageResolver;
  messageResolver = null;
  el.messageOverlay.classList.add('hidden');
  el.messageOverlay.setAttribute('aria-hidden', 'true');
  resolve(confirmed);
  const focusTarget = messagePreviousFocus;
  messagePreviousFocus = null;
  if (focusTarget?.isConnected) focusTarget.focus();
}

function showMessageDialog({ tone = 'info', eyebrow = 'Kiosk Notice', title = 'Confirm action', message = '', detail = '', confirmLabel = 'OK', cancelLabel = 'Cancel', showCancel = false } = {}) {
  if (messageResolver) return Promise.resolve(false);
  el.messageDialog.dataset.tone = ['info', 'warning', 'danger', 'success'].includes(tone) ? tone : 'info';
  el.messageEyebrow.textContent = eyebrow;
  el.messageTitle.textContent = title;
  el.messageText.textContent = message;
  el.messageDetail.textContent = detail;
  el.messageDetail.classList.toggle('hidden', !detail);
  el.messageConfirm.textContent = confirmLabel;
  el.messageCancel.textContent = cancelLabel;
  el.messageCancel.classList.toggle('hidden', !showCancel);
  messagePreviousFocus = document.activeElement;
  el.messageOverlay.classList.remove('hidden');
  el.messageOverlay.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => (showCancel ? el.messageCancel : el.messageConfirm).focus());
  return new Promise(resolve => { messageResolver = resolve; });
}

function messageDialogFocusableButtons() {
  return [...el.messageDialog.querySelectorAll('button:not([disabled])')].filter(button => !button.classList.contains('hidden'));
}

const MAINTENANCE_CONFIRM_MESSAGES = [
  'This clears attendance records stored locally on this kiosk only. It does not delete attendance already stored in Firestore.',
  'Pending offline attendance uploads will also be permanently discarded. Employees, settings, evidence, and Firestore remain protected.',
  'Final irreversible warning: unsynced attendance cannot be recovered after the local cache and queued uploads are cleared.',
];

function renderMaintenanceConfirmStep() {
  const step = maintenanceConfirmStep;
  el.maintenanceConfirmDialog.dataset.step = String(step);
  el.maintenanceConfirmStep.textContent = `Step ${step} of 3`;
  el.maintenanceConfirmMessage.textContent = MAINTENANCE_CONFIRM_MESSAGES[step - 1];
  el.maintenanceConfirmContinue.textContent = step === 3 ? 'Clear Local Attendance' : 'Continue';
  [...el.maintenanceConfirmDialog.querySelectorAll('[data-maintenance-step]')].forEach((node, index) => {
    const nodeStep = index + 1;
    node.classList.toggle('is-complete', nodeStep < step);
    node.classList.toggle('is-current', nodeStep === step);
  });
  [...el.maintenanceConfirmDialog.querySelectorAll('.maintenance-rail')]
    .forEach((rail, index) => rail.classList.toggle('is-complete', index + 1 < step));
}

function closeMaintenanceConfirm(confirmed = false) {
  if (!maintenanceConfirmResolver) return;
  const resolve = maintenanceConfirmResolver;
  maintenanceConfirmResolver = null;
  el.maintenanceConfirmOverlay.classList.add('hidden');
  el.maintenanceConfirmOverlay.setAttribute('aria-hidden', 'true');
  resolve(confirmed);
  const focusTarget = maintenancePreviousFocus;
  maintenancePreviousFocus = null;
  if (focusTarget?.isConnected) focusTarget.focus();
}

function openMaintenanceConfirm() {
  if (maintenanceConfirmResolver) return Promise.resolve(false);
  maintenanceConfirmStep = 1;
  maintenancePreviousFocus = document.activeElement;
  renderMaintenanceConfirmStep();
  el.maintenanceConfirmOverlay.classList.remove('hidden');
  el.maintenanceConfirmOverlay.setAttribute('aria-hidden', 'false');
  requestAnimationFrame(() => el.maintenanceConfirmContinue.focus());
  return new Promise(resolve => { maintenanceConfirmResolver = resolve; });
}

async function clearLocalAttendanceCache() {
  const confirmed = await openMaintenanceConfirm();
  if (!confirmed) return;

  el.stClearAttendanceCache.disabled = true;
  el.stClearAttendanceCache.textContent = 'Clearing...';
  try {
    const result = await api.clearLocalAttendanceCache();
    if (adminSessionExpired(result)) return;
    await performSync();
    closeSettings();
    showResult(
      'ok',
      'LOCAL CACHE CLEARED',
      `${result.clearedCount} cached record${result.clearedCount === 1 ? '' : 's'} and ${result.discardedPendingCount} queued upload${result.discardedPendingCount === 1 ? '' : 's'} removed. Firestore sync completed.`
    );
    scheduleReset();
  } catch {
    closeSettings();
    showResult('err', 'LOCAL CACHE NOT CLEARED', 'The local attendance cache could not be cleared. No Firestore records were deleted.');
    scheduleReset();
  } finally {
    el.stClearAttendanceCache.disabled = false;
    el.stClearAttendanceCache.textContent = 'Clear Local Cache';
  }
}

// ─── Keypad ───────────────────────────────────────────────────────────────────
function buildKeypad() {
  const keys = ['1','2','3','4','5','6','7','8','9','CLR','0','BSP'];
  keys.forEach(k => {
    const btn = el.keypad.querySelector(`[data-val="${k}"]`);
    if (!btn) return;
    btn.addEventListener('click', () => {
      if (k === 'CLR') {
        el.codeInput.value = '';
      } else if (k === 'BSP') {
        el.codeInput.value = el.codeInput.value.slice(0, -1);
      } else {
        el.codeInput.value += k;
      }
      el.codeInput.focus();
      scheduleEmployeeLookup();
    });
  });
}

// ─── Event Binding ─────────────────────────────────────────────────────────
function bindEvents() {
  // Mode tabs
  el.modeNav.querySelectorAll('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  // Code input
  el.codeInput.addEventListener('input', () => {
    if (el.codeInput.value.trim()) {
      autoCaptureAwaitingFaceExit = false;
      autoCaptureHoldUntil = 0;
    }
    scheduleEmployeeLookup();
  });
  el.codeInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (activeMode === MODE.CODE) punchByCode();
      else if (activeMode === MODE.CAM) punchCamera();
    }
    if (e.key === 'Escape') {
      el.codeInput.value = '';
      clearPreview();
    }
  });

  // Clear button
  el.codeClearBtn.addEventListener('click', () => {
    el.codeInput.value = '';
    clearPreview();
    el.codeInput.focus();
  });

  // Action buttons
  el.punchBtn.addEventListener('click', punchByCode);
  el.fpScanBtn.addEventListener('click', punchFingerprint);
  el.fpTestBtn.addEventListener('click', testFingerprintScanner);
  [1, 2].forEach(n => cameraFields(n).test?.addEventListener('click', () => testIpCamera(n)));
  el.stCameraSource?.addEventListener('change', updateCameraSourceFields);
  el.camSelectBar?.addEventListener('click', event => {
    const button = event.target.closest('[data-cam-index]');
    if (!button) return;
    selectedCameraIndex = Number(button.dataset.camIndex) || 0;
    setKioskCamMode(kioskCamMode);
  });
  el.camCaptureBtn.addEventListener('click', punchCamera);

  // Camera Mode Toggle (Multi-Face Stream vs 1-on-1 Challenge)
  el.btnModeMultiFace?.addEventListener('click', () => setKioskCamMode('multi'));
  el.btnModeSingleFace?.addEventListener('click', () => setKioskCamMode('single'));

  // Sync
  el.syncBtn.addEventListener('click', performSync);

  // Settings
  el.settingsBtn.addEventListener('click', openSettings);
  el.regBannerBtn?.addEventListener('click', async () => {
    if (!(await openSettings())) return;
    (registrationMethod() === 'code' ? el.stRegSetupCode : (el.stRegServerUrl || el.stRegEmail))?.focus();
  });
  el.settingsClose.addEventListener('click', closeSettings);
  el.stSave.addEventListener('click', saveSettings);
  el.stClearAttendanceCache.addEventListener('click', clearLocalAttendanceCache);
  el.stChangePin?.addEventListener('click', changeAdminPin);
  el.pinCancel.addEventListener('click', () => closePinDialog(null));
  el.pinClose.addEventListener('click', () => closePinDialog(null));
  for (const input of [el.pinInput, el.pinConfirmInput]) {
    input.addEventListener('input', () => { cleanPinField(input); updatePinHint(); });
  }
  el.pinShow.addEventListener('change', () => {
    const type = el.pinShow.checked ? 'text' : 'password';
    el.pinInput.type = type;
    el.pinConfirmInput.type = type;
  });
  el.pinOverlay.addEventListener('keydown', e => {
    // Number pad with Num Lock off sends arrows/Home/End instead of digits.
    if (/^Numpad\d$/.test(e.code) && e.getModifierState && !e.getModifierState('NumLock')) updatePinHint(true);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePinDialog(null); }
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); el.pinConfirm.click(); }
  });
  el.messageCancel.addEventListener('click', () => closeMessageDialog(false));
  el.messageClose.addEventListener('click', () => closeMessageDialog(false));
  el.messageConfirm.addEventListener('click', () => closeMessageDialog(true));
  el.messageOverlay.addEventListener('click', e => {
    if (e.target === el.messageOverlay) closeMessageDialog(false);
  });
  el.messageOverlay.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMessageDialog(false);
      return;
    }
    if (e.key !== 'Tab') return;
    const focusable = messageDialogFocusableButtons();
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  el.maintenanceConfirmCancel.addEventListener('click', () => closeMaintenanceConfirm(false));
  el.maintenanceConfirmClose.addEventListener('click', () => closeMaintenanceConfirm(false));
  el.maintenanceConfirmContinue.addEventListener('click', () => {
    if (maintenanceConfirmStep < 3) {
      maintenanceConfirmStep += 1;
      renderMaintenanceConfirmStep();
      el.maintenanceConfirmContinue.focus();
      return;
    }
    closeMaintenanceConfirm(true);
  });
  el.maintenanceConfirmOverlay.addEventListener('click', e => {
    if (e.target === el.maintenanceConfirmOverlay) closeMaintenanceConfirm(false);
  });
  el.maintenanceConfirmOverlay.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeMaintenanceConfirm(false);
      return;
    }
    if (e.key !== 'Tab') return;
    const focusable = [...el.maintenanceConfirmDialog.querySelectorAll('button:not([disabled])')];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
  el.stRegister.addEventListener('click', registerKiosk);
  el.stRegPassword.addEventListener('keydown', e => { if (e.key === 'Enter') registerKiosk(); });
  el.stRegMethodCode?.addEventListener('change', updateRegistrationMethod);
  el.stRegMethodAccount?.addEventListener('change', updateRegistrationMethod);
  el.stRegSetupCode?.addEventListener('input', previewSetupCode);
  el.stUnregister.addEventListener('click', unregisterKiosk);
  el.stStartBridge.addEventListener('click', async () => {
    const result = await api.startBridge();
    await refreshStats();
    renderSettingsEvents();
    // Brief feedback
    el.stStartBridge.textContent = result.ok ? 'Driver Host Ready' : `Driver Host Error: ${result.message.slice(0, 32)}`;
    setTimeout(() => { el.stStartBridge.textContent = 'Check Biometric Driver Host'; }, 3000);
  });
  el.stTestScanner.addEventListener('click', async () => {
    el.stTestScanner.textContent = 'Place Finger...';
    resetFingerprintPreview('Waiting for scanner capture...');
    const result = await api.testFingerprintScanner();
    await refreshStats();
    renderSettingsEvents();
    el.stTestScanner.textContent = result.ok ? 'Scanner OK' : 'Scanner Failed';
    if (result.ok) renderFingerprintPreview(result);
    else renderFingerprintPreviewError(result.message || 'Could not capture from fingerprint reader.');
    showResult(
      result.ok ? 'ok' : 'err',
      result.ok ? 'Scanner Working' : 'Scanner Test Failed',
      result.ok ? (result.device?.name || result.device?.type || 'Fingerprint reader captured successfully.') : result.message,
      result.ok ? `${result.quality || '--'}%` : '',
      result.ok ? [result.provider || '', result.templateLength ? `${result.templateLength} chars captured` : ''].filter(Boolean) : []
    );
    scheduleReset();
    setTimeout(() => { el.stTestScanner.textContent = 'Test Scanner'; }, 3000);
  });

  // Exit
  el.exitBtn.addEventListener('click', async () => {
    if (!(await ensureAdmin('exit the kiosk'))) return;
    const confirmed = await showMessageDialog({
      tone: 'danger',
      eyebrow: 'Secure Session',
      title: 'Exit attendance kiosk?',
      message: 'Attendance capture will stop on this terminal until the kiosk is started again.',
      detail: 'Employees will not be able to record fingerprint, camera, or authorized code punches on this device.',
      confirmLabel: 'Exit Kiosk',
      cancelLabel: 'Cancel',
      showCancel: true,
    });
    if (!confirmed) { api.adminLock().catch(() => {}); return; }
    const result = await api.exit();
    if (result?.adminRequired) showResult('err', 'ADMIN PIN REQUIRED', 'The admin session ended. Press Exit again and enter the admin PIN.');
  });

  // Directory search
  el.dirSearch.addEventListener('input', () => renderDirectory(el.dirSearch.value));

  // Keyboard shortcuts
  document.addEventListener('keydown', e => {
    if (el.settingsOverlay.classList.contains('hidden')) {
      if (e.key === 'F1' && kioskState?.terminal?.allowCodeOnlyPunch) { e.preventDefault(); setMode(MODE.CODE); }
      if (e.key === 'F2') { e.preventDefault(); setMode(MODE.FP); }
      if (e.key === 'F3') { e.preventDefault(); setMode(MODE.CAM); }
      if (e.key === 'F5') { e.preventDefault(); performSync(); }
    }
    if (e.key === 'Escape' && !el.settingsOverlay.classList.contains('hidden')) {
      closeSettings();
    }
  });

  // Settings overlay click-outside to close
  el.settingsOverlay.addEventListener('click', e => {
    if (e.target === el.settingsOverlay) closeSettings();
  });

  // Auto-sync complete notification from main process
  api.onIpCameraFrame(onIpCameraFrame);

  api.onSyncComplete(data => {
    const errs = data?.report?.errors?.length || 0;
    serverReachable = data?.report?.reachable !== false;
    el.syncStatus.textContent = !serverReachable
      ? 'Server unreachable — offline mode, punches are queued'
      : errs
        ? `Auto-sync: ${errs} warning(s)`
        : `Auto-synced at ${new Date(data.timestamp).toLocaleTimeString('en-GB', { hour12: false, hour: '2-digit', minute: '2-digit' })}`;
    setPill(el.pillSync, errs > 0 ? 'warning' : 'online');
    setPill(el.pillOnline, onlinePillState(data?.report));
    // Refresh state after auto-sync
    api.getState().then(s => {
      kioskState = s;
      renderBrand();
      applyModeSecurity();
      refreshTodayFeed();
      renderDirectory(el.dirSearch.value);
    }).catch(() => {});
  });

  api.onDriverStatus(data => {
    setPill(el.pillBridge, data?.running ? 'online' : 'offline');
  });

  // Driver host check every minute
  setInterval(async () => {
    const { running } = await api.checkBridge().catch(() => ({ running: false }));
    setPill(el.pillBridge, running ? 'online' : 'offline');
  }, 60000);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;',
  }[c]));
}

function safeImageUrl(value) {
  const url = String(value || '');
  return /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(url) && url.length <= 700000 ? url : '';
}

// Local calendar date: toISOString() is UTC and would give yesterday in Pakistan until 5 AM.
function todayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}


// ─── Boot ──────────────────────────────────────────────────────────────────
async function boot() {
  startClock();
  buildKeypad();
  bindEvents();

  try {
    kioskState = await api.getState();
    renderBrand();
    updateRegistrationBanner();

    // Terminal info
    const branchName = kioskState.assignedBranch?.name || 'Branch not assigned';
    el.terminalLine.textContent = `${branchName} · ${kioskState.terminal.location} · ${kioskState.terminal.id}`;
    renderAppVersion();

    // Initial UI
    setPill(el.pillBridge, kioskState.bridgeRunning ? 'online' : 'offline');
    setPill(el.pillOnline, 'warning');
    // The OS knows first when the cable or Wi-Fi goes: flip the pill at once, and re-sync as soon as it is back.
    window.addEventListener('offline', () => { serverReachable = false; setPill(el.pillOnline, 'offline'); });
    window.addEventListener('online', () => { performSync().catch(() => {}); });
    setPill(el.pillSync, (kioskState.pendingSync || []).length > 0 ? 'warning' : 'online');

    refreshTodayFeed();
    renderDirectory('');
    renderEventLog();
    resetFingerprintPreview();
    applyModeSecurity();
    setMode(MODE.FP);

    // Kick off initial sync
    performSync().catch(() => {});

    // Stats refresh every 30s
    setInterval(refreshStats, 30000);

  } catch (err) {
    showResult('err', 'Startup Error', 'Failed to load kiosk state. Restart the terminal.');
  }
}

boot();
