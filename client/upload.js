import { generatePortraitData } from '/ascii-generator.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MIN_EXPIRY_SEC = 5 * 60;
const MAX_EXPIRY_SEC = 7 * 24 * 60 * 60;

const UNIT_MULT = {
  minutes: 60,
  hours: 3600,
  days: 86400,
};

const createCard = document.getElementById('create-card');
const resultCard = document.getElementById('result-card');
const form = document.getElementById('portrait-form');

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('file-input');
const previewWrap = document.getElementById('preview-wrap');
const previewImg = document.getElementById('preview-img');
const previewName = document.getElementById('preview-name');
const previewSize = document.getElementById('preview-size');
const calibToggleBtn = document.getElementById('calib-toggle-btn');
const clearFileBtn = document.getElementById('clear-file-btn');

const calibWrap = document.getElementById('calib-wrap');
const calibPrompt = document.getElementById('calib-prompt');
const calibResetBtn = document.getElementById('calib-reset-btn');
const calibStage = document.getElementById('calib-stage');
const calibImg = document.getElementById('calib-img');

const titleInput = document.getElementById('title-input');
const expiryRadios = document.querySelectorAll('input[name="expiry"]');
const customExpiryWrap = document.getElementById('custom-expiry-wrap');
const customValueInput = document.getElementById('custom-value');
const customUnitSelect = document.getElementById('custom-unit');
const presetSelect = document.getElementById('preset-select');
const rampSelect = document.getElementById('ramp-select');
const windSelect = document.getElementById('wind-select');
const windDirWrap = document.getElementById('wind-dir-wrap');
const removeBgCheck = document.getElementById('remove-bg-check');
const enableEyesCheck = document.getElementById('enable-eyes-check');
const enableWindCheck = document.getElementById('enable-wind-check');
const enableZoomCheck = document.getElementById('enable-zoom-check');
const enableGlowCheck = document.getElementById('enable-glow-check');
const enableGrainCheck = document.getElementById('enable-grain-check');
const enableBackdropCheck = document.getElementById('enable-backdrop-check');
const passcodeInput = document.getElementById('passcode-input');
const burnAfterViewCheck = document.getElementById('burn-after-view-check');

const WIND_PRESETS = {
  right: { x: 1, y: -0.2 },
  left: { x: -1, y: -0.2 },
  calm: { x: 0.15, y: 0 },
};

const errorBox = document.getElementById('error-box');
const progressWrap = document.getElementById('progress-wrap');
const progressFill = document.getElementById('progress-fill');
const progressText = document.getElementById('progress-text');
const progressPct = document.getElementById('progress-pct');
const generateBtn = document.getElementById('generate-btn');

const resultCountdown = document.getElementById('result-countdown');
const noFaceNotice = document.getElementById('no-face-notice');
const shareUrlInput = document.getElementById('share-url');
const copyBtn = document.getElementById('copy-btn');
const qrBox = document.getElementById('qr-box');
const openLinkBtn = document.getElementById('open-link-btn');
const createAnotherBtn = document.getElementById('create-another-btn');

let selectedFile = null;
let previewObjectUrl = null;
let countdownTimer = null;
let calibClicks = [];
let manualPoints = null;

function getSelectedFeatures() {
  return {
    eyes: enableEyesCheck ? enableEyesCheck.checked : true,
    hairWind: enableWindCheck ? enableWindCheck.checked : true,
    zoom: enableZoomCheck ? enableZoomCheck.checked : true,
    glow: enableGlowCheck ? enableGlowCheck.checked : true,
    grain: enableGrainCheck ? enableGrainCheck.checked : true,
    backdrop: enableBackdropCheck ? enableBackdropCheck.checked : true,
  };
}

const CALIB_LABELS = [
  'Click 1/3: Left eye center',
  'Click 2/3: Right eye center',
  'Click 3/3: Bottom of chin',
];

function resetCalibration(hidePanel = false) {
  calibClicks = [];
  manualPoints = null;
  calibStage.querySelectorAll('.calib-dot').forEach((d) => d.remove());
  calibPrompt.textContent = CALIB_LABELS[0];
  calibToggleBtn.textContent = 'Calibrate Eyes';
  if (hidePanel) calibWrap.classList.add('hidden');
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSec / 86400);
  const hrs = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (days > 0) return `${days}d ${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.remove('hidden');
}

function clearError() {
  errorBox.textContent = '';
  errorBox.classList.add('hidden');
}

function setProgress(pct, label) {
  progressWrap.classList.remove('hidden');
  progressFill.style.width = `${pct}%`;
  progressText.textContent = label;
  progressPct.textContent = `${Math.round(pct)}%`;
}

function hideProgress() {
  progressWrap.classList.add('hidden');
  progressFill.style.width = '0%';
}

function clearSelectedFile() {
  selectedFile = null;
  fileInput.value = '';
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
  previewImg.removeAttribute('src');
  calibImg.removeAttribute('src');
  resetCalibration(true);
  previewWrap.classList.add('hidden');
  generateBtn.disabled = true;
}

async function hasValidImageMagicBytes(file) {
  try {
    const buf = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    if (buf.length < 4) return false;
    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
    // WEBP: RIFF....WEBP
    if (
      buf.length >= 12 &&
      buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function handleFile(file) {
  clearError();
  if (!file) return;

  if (file.size === 0) {
    clearSelectedFile();
    showError('The selected file is empty (0 bytes). Please choose a valid image.');
    return;
  }

  if (file.size > MAX_FILE_BYTES) {
    clearSelectedFile();
    showError(`File is too large (${formatBytes(file.size)}). Maximum allowed size is 10 MB.`);
    return;
  }

  if (!ALLOWED_TYPES.has(file.type) || !(await hasValidImageMagicBytes(file))) {
    clearSelectedFile();
    showError('Unsupported or corrupted file. Please choose a valid JPG, PNG, or WEBP image.');
    return;
  }

  selectedFile = file;
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = URL.createObjectURL(file);
  previewImg.onerror = () => {
    clearSelectedFile();
    showError('Could not decode image file. The file may be corrupted.');
  };
  previewImg.src = previewObjectUrl;
  calibImg.src = previewObjectUrl;
  resetCalibration(true);
  previewName.textContent = file.name;
  previewSize.textContent = formatBytes(file.size);
  previewWrap.classList.remove('hidden');
  generateBtn.disabled = false;
}

function getExpirySeconds() {
  const checked = document.querySelector('input[name="expiry"]:checked');
  if (!checked) return { error: 'Please select an expiry duration.' };

  if (checked.value !== 'custom') {
    return { seconds: parseInt(checked.value, 10) };
  }

  const val = Number(customValueInput.value);
  const unit = customUnitSelect.value;
  const mult = UNIT_MULT[unit];

  if (!Number.isFinite(val) || val <= 0 || !mult) {
    return { error: 'Please enter a valid custom expiry number.' };
  }

  const seconds = Math.round(val * mult);
  if (seconds < MIN_EXPIRY_SEC) {
    return { error: 'Custom expiry must be at least 5 minutes.' };
  }
  if (seconds > MAX_EXPIRY_SEC) {
    return { error: 'Custom expiry cannot exceed 7 days.' };
  }

  return { seconds };
}

function renderQrCode(url) {
  qrBox.innerHTML = '';
  if (typeof window.qrcode === 'function') {
    const qr = window.qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    qrBox.innerHTML = qr.createSvgTag({ scalable: true, margin: 0 });
  } else {
    qrBox.textContent = 'QR unavailable';
    qrBox.style.fontSize = '0.7rem';
    qrBox.style.color = '#111';
  }
}

function startCountdown(expiresAt, serverNow) {
  if (countdownTimer) clearInterval(countdownTimer);
  const serverOffset = typeof serverNow === 'number' && Number.isFinite(serverNow)
    ? serverNow - Date.now()
    : 0;

  const tick = () => {
    const remaining = expiresAt - (Date.now() + serverOffset);
    if (remaining <= 0) {
      resultCountdown.textContent = 'Expired';
      clearInterval(countdownTimer);
      countdownTimer = null;
      return;
    }
    resultCountdown.textContent = `Expires in ${formatDuration(remaining)}`;
  };

  tick();
  countdownTimer = setInterval(tick, 1000);
}

// Dropzone interactions
dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});

dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('drag-over');
});

dropzone.addEventListener('dragleave', () => {
  dropzone.classList.remove('drag-over');
});

dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag-over');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFile(file);
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) handleFile(file);
});

clearFileBtn.addEventListener('click', () => {
  clearSelectedFile();
  clearError();
});

calibToggleBtn.addEventListener('click', () => {
  calibWrap.classList.toggle('hidden');
});

calibResetBtn.addEventListener('click', () => {
  resetCalibration(false);
});

calibImg.addEventListener('click', (e) => {
  if (calibClicks.length >= 3) resetCalibration(false);
  const rect = calibImg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
  calibClicks.push([nx, ny]);

  const stageRect = calibStage.getBoundingClientRect();
  const dot = document.createElement('span');
  dot.className = 'calib-dot';
  dot.style.left = `${((e.clientX - stageRect.left) / Math.max(1, stageRect.width)) * 100}%`;
  dot.style.top = `${((e.clientY - stageRect.top) / Math.max(1, stageRect.height)) * 100}%`;
  calibStage.appendChild(dot);

  if (calibClicks.length < 3) {
    calibPrompt.textContent = CALIB_LABELS[calibClicks.length];
  } else {
    manualPoints = {
      leftEye: calibClicks[0],
      rightEye: calibClicks[1],
      chin: calibClicks[2],
    };
    calibPrompt.textContent = 'Calibrated! Eye blink & gaze enabled.';
    calibToggleBtn.textContent = 'Eyes Calibrated';
  }
});

if (enableWindCheck && windDirWrap) {
  const syncWindDirVisibility = () => {
    windDirWrap.classList.toggle('hidden', !enableWindCheck.checked);
  };
  syncWindDirVisibility();
  enableWindCheck.addEventListener('change', syncWindDirVisibility);
}

// Expiry radio toggle
expiryRadios.forEach((radio) => {
  radio.addEventListener('change', () => {
    clearError();
    if (radio.value === 'custom' && radio.checked) {
      customExpiryWrap.classList.remove('hidden');
    } else {
      customExpiryWrap.classList.add('hidden');
    }
  });
});

// Form submission
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearError();

  if (!selectedFile) {
    showError('Please upload a portrait photo first.');
    return;
  }

  const expiry = getExpirySeconds();
  if (expiry.error) {
    showError(expiry.error);
    return;
  }

  generateBtn.disabled = true;
  generateBtn.textContent = 'Generating...';

  try {
    const portraitData = await generatePortraitData(selectedFile, {
      preset: presetSelect.value,
      ramp: rampSelect.value,
      removeBg: removeBgCheck ? removeBgCheck.checked : true,
      enableEyes: enableEyesCheck ? enableEyesCheck.checked : true,
      enableHairWind: enableWindCheck ? enableWindCheck.checked : true,
      enableZoom: enableZoomCheck ? enableZoomCheck.checked : true,
      wind: WIND_PRESETS[windSelect?.value] || WIND_PRESETS.right,
      manualPoints,
      onProgress: (pct, label) => setProgress(pct * 0.85, label),
    });
    portraitData.preset = presetSelect.value;
    portraitData.wind = WIND_PRESETS[windSelect?.value] || WIND_PRESETS.right;
    portraitData.features = getSelectedFeatures();

    setProgress(90, 'Creating expiring share link...');

    const passcode = passcodeInput ? passcodeInput.value.trim() : '';
    const burnAfterView = burnAfterViewCheck ? burnAfterViewCheck.checked : false;

    const resp = await fetch('/api/portraits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: titleInput.value.trim(),
        expirySeconds: expiry.seconds,
        ...(passcode ? { passcode } : {}),
        ...(burnAfterView ? { burnAfterView: true } : {}),
        portraitData,
      }),
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `Server error (${resp.status})`);
    }

    setProgress(100, 'Done!');

    const fullUrl = `${window.location.origin}${data.url}`;
    shareUrlInput.value = fullUrl;
    openLinkBtn.href = data.url;
    renderQrCode(fullUrl);
    startCountdown(data.expiresAt, data.serverNow);

    if (!portraitData.hasFace) {
      noFaceNotice.classList.remove('hidden');
    } else {
      noFaceNotice.classList.add('hidden');
    }

    createCard.classList.add('hidden');
    resultCard.classList.remove('hidden');
  } catch (err) {
    showError(err.message || 'Could not generate portrait. Please check your connection and try again.');
    hideProgress();
  } finally {
    generateBtn.disabled = !selectedFile;
    generateBtn.textContent = 'Generate Living Portrait';
  }
});

// Copy link
copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(shareUrlInput.value);
    copyBtn.textContent = 'Copied!';
    setTimeout(() => {
      copyBtn.textContent = 'Copy Link';
    }, 1800);
  } catch {
    shareUrlInput.select();
    document.execCommand('copy');
    copyBtn.textContent = 'Copied!';
    setTimeout(() => {
      copyBtn.textContent = 'Copy Link';
    }, 1800);
  }
});

// Create another
createAnotherBtn.addEventListener('click', () => {
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  clearSelectedFile();
  clearError();
  hideProgress();
  titleInput.value = '';
  if (passcodeInput) passcodeInput.value = '';
  if (burnAfterViewCheck) burnAfterViewCheck.checked = false;
  resultCard.classList.add('hidden');
  createCard.classList.remove('hidden');
});

// Synthesized UI click sound for create-page checkboxes
let clickAudioCtx = null;

function playCheckboxSound(checked) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!clickAudioCtx) clickAudioCtx = new AudioCtx();
    if (clickAudioCtx.state === 'suspended') {
      clickAudioCtx.resume().catch(() => { });
    }

    const now = clickAudioCtx.currentTime;
    const osc = clickAudioCtx.createOscillator();
    const gain = clickAudioCtx.createGain();

    osc.type = 'triangle';
    const startFreq = checked ? 660 : 480;
    const endFreq = checked ? 920 : 320;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.045);

    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

    osc.connect(gain);
    gain.connect(clickAudioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  } catch {
    // Ignore audio errors if blocked by browser policy
  }
}

if (form) {
  form.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    checkbox.addEventListener('change', () => playCheckboxSound(checkbox.checked));
  });
}
