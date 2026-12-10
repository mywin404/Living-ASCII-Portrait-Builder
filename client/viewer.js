import { init } from '/portrait-engine.js';

const canvas = document.getElementById('wallpaper');
const hud = document.getElementById('viewer-hud');
const hudTitle = document.getElementById('hud-title');
const hudCountdown = document.getElementById('hud-countdown');
const hudPreset = document.getElementById('hud-preset');
const zoomOutBtn = document.getElementById('zoom-out-btn');
const zoomInBtn = document.getElementById('zoom-in-btn');
const replayBtn = document.getElementById('replay-btn');
const saveBtn = document.getElementById('save-btn');
const exportHtmlBtn = document.getElementById('export-html-btn');
const featuresBtn = document.getElementById('features-btn');
const fullscreenBtn = document.getElementById('fullscreen-btn');

const featuresDrawer = document.getElementById('features-drawer');
const featuresCloseBtn = document.getElementById('features-close-btn');
const featHairWind = document.getElementById('feat-hair-wind');
const featWindDirRow = document.getElementById('feat-wind-dir-row');
const featWindDir = document.getElementById('feat-wind-dir');

const stateScreen = document.getElementById('state-screen');
const stateTitle = document.getElementById('state-title');
const stateMessage = document.getElementById('state-message');
const stateCta = document.getElementById('state-cta');
const passcodeForm = document.getElementById('passcode-form');
const unlockPasscodeInput = document.getElementById('unlock-passcode-input');
const unlockBtn = document.getElementById('unlock-btn');
const unlockError = document.getElementById('unlock-error');

const PRESET_ORDER = ['silver', 'color', 'amber'];
const WIND_PRESETS = {
  right: { x: 1, y: -0.2 },
  left: { x: -1, y: -0.2 },
  calm: { x: 0.15, y: 0 },
};

let engine = null;
let currentPortraitData = null;
let currentTitle = '';
let countdownTimer = null;
let idleTimer = null;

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

function showStateScreen(title, message, showCta = true) {
  if (engine) {
    engine.destroy();
    engine = null;
  }
  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  window.removeEventListener('pointermove', resetHudIdle);
  window.removeEventListener('touchstart', resetHudIdle);
  hud.classList.add('hidden');
  stateScreen.classList.remove('hidden');
  stateScreen.setAttribute('role', 'alert');
  stateTitle.textContent = title;
  stateMessage.textContent = message;
  if (passcodeForm) passcodeForm.classList.add('hidden');
  if (unlockError) {
    unlockError.textContent = '';
    unlockError.classList.add('hidden');
  }
  if (showCta) {
    stateCta.classList.remove('hidden');
  } else {
    stateCta.classList.add('hidden');
  }
}

function resetHudIdle() {
  hud.classList.remove('idle');
  if (idleTimer) clearTimeout(idleTimer);
  if (featuresDrawer && !featuresDrawer.classList.contains('hidden')) return;
  idleTimer = setTimeout(() => {
    hud.classList.add('idle');
  }, 3200);
}

function toggleFeaturesDrawer(forceOpen) {
  if (!featuresDrawer || !featuresBtn) return;
  const open = typeof forceOpen === 'boolean'
    ? forceOpen
    : featuresDrawer.classList.contains('hidden');
  featuresDrawer.classList.toggle('hidden', !open);
  featuresBtn.classList.toggle('active', open);
  featuresBtn.setAttribute('aria-expanded', String(open));
  resetHudIdle();
}

async function loadPortrait() {
  const match = window.location.pathname.match(/^\/p\/([A-Za-z0-9_-]{8,12})\/?$/);
  if (!match) {
    showStateScreen(
      'Portrait Not Found',
      'This link is invalid or does not point to an active portrait.'
    );
    return;
  }

  const id = match[1];
  try {
    const resp = await fetch(`/api/portraits/${encodeURIComponent(id)}`, {
      cache: 'no-store',
    });

    if (resp.status === 410) {
      showStateScreen(
        'This portrait has expired',
        'Its scheduled lifetime ended and the ASCII data has been permanently deleted.'
      );
      return;
    }

    if (resp.status === 404) {
      showStateScreen(
        'Portrait Not Found',
        'This portrait may have expired or the link is incorrect.'
      );
      return;
    }

    if (!resp.ok) {
      throw new Error(`Unexpected response (${resp.status})`);
    }

    const data = await resp.json();

    // Sync remaining time using serverNow to avoid client clock skew
    const serverOffset = typeof data.serverNow === 'number' ? data.serverNow - Date.now() : 0;
    const expiresAt = data.expiresAt;
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) {
      throw new Error('Invalid portrait expiration timestamp.');
    }

    if (Date.now() + serverOffset >= expiresAt) {
      showStateScreen(
        'This portrait has expired',
        'Its scheduled lifetime ended and the ASCII data has been permanently deleted.'
      );
      return;
    }

    if (data.locked || data.requiresReveal) {
      showRevealOrPasscodePrompt(id, data);
      return;
    }

    renderLoadedPortrait(data, serverOffset, expiresAt);
  } catch (err) {
    console.error('[viewer] Error loading portrait:', err);
    showStateScreen(
      'Unable to load portrait',
      'A network or server error occurred while loading this portrait.'
    );
  }
}

function showRevealOrPasscodePrompt(id, meta) {
  const needsPasscode = Boolean(meta.locked);
  hud.classList.add('hidden');
  stateScreen.classList.remove('hidden');
  stateScreen.setAttribute('role', 'region');
  stateTitle.textContent = meta.title
    ? `${meta.title} — ${needsPasscode ? 'Protected' : 'One-Time View'}`
    : (needsPasscode ? 'Passcode Required' : 'One-Time Portrait');
  stateMessage.textContent = meta.burnAfterView
    ? (needsPasscode
      ? 'Enter the passcode to view this portrait once before it self-destructs.'
      : 'This portrait will permanently self-destruct immediately after you reveal it.')
    : 'Enter the passcode to unlock this living portrait.';
  if (stateCta) stateCta.classList.add('hidden');
  if (unlockError) {
    unlockError.textContent = '';
    unlockError.classList.add('hidden');
  }
  if (passcodeForm && unlockPasscodeInput && unlockBtn) {
    passcodeForm.classList.remove('hidden');
    unlockPasscodeInput.classList.toggle('hidden', !needsPasscode);
    unlockPasscodeInput.required = needsPasscode;
    unlockPasscodeInput.value = '';
    unlockBtn.textContent = needsPasscode ? 'Unlock' : 'Reveal Portrait';
    if (needsPasscode) unlockPasscodeInput.focus();

    passcodeForm.onsubmit = async (e) => {
      e.preventDefault();
      const passcode = needsPasscode ? unlockPasscodeInput.value.trim() : '';
      if (needsPasscode && !passcode) return;
      unlockBtn.disabled = true;
      unlockBtn.textContent = needsPasscode ? 'Unlocking...' : 'Revealing...';
      if (unlockError) unlockError.classList.add('hidden');

      try {
        const resp = await fetch(`/api/portraits/${encodeURIComponent(id)}/unlock`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(needsPasscode ? { passcode } : {}),
        });

        if (resp.status === 410) {
          showStateScreen(
            'This portrait has expired',
            'Its scheduled lifetime ended and the ASCII data has been permanently deleted.'
          );
          return;
        }
        if (resp.status === 404) {
          showStateScreen(
            'Portrait Not Found',
            'This portrait may have expired or the link is incorrect.'
          );
          return;
        }
        const body = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          if (unlockError) {
            unlockError.textContent = body.error || `Unlock failed (${resp.status})`;
            unlockError.classList.remove('hidden');
          }
          return;
        }

        const serverOffset = typeof body.serverNow === 'number' ? body.serverNow - Date.now() : 0;
        renderLoadedPortrait(body, serverOffset, body.expiresAt);
      } catch {
        if (unlockError) {
          unlockError.textContent = 'Network error while loading portrait.';
          unlockError.classList.remove('hidden');
        }
      } finally {
        unlockBtn.disabled = false;
        unlockBtn.textContent = needsPasscode ? 'Unlock' : 'Reveal Portrait';
      }
    };
  }
}

function renderLoadedPortrait(data, serverOffset, expiresAt) {
  try {
    currentPortraitData = data.portraitData;
    currentTitle = data.title || 'Living ASCII Portrait';

    if (data.title) {
      document.title = `${data.title} — Portrait Builder`;
      hudTitle.textContent = data.title;
      hudTitle.classList.remove('hidden');
    }

    const initialPreset = PRESET_ORDER.includes(data.portraitData?.preset)
      ? data.portraitData.preset
      : 'silver';
    hudPreset.value = initialPreset;

    stateScreen.classList.add('hidden');
    if (passcodeForm) passcodeForm.classList.add('hidden');
    hud.classList.remove('hidden');
    resetHudIdle();

    engine = init(canvas, data.portraitData, {
      features: data.portraitData?.features,
      wind: data.portraitData?.wind,
      maxMobileCells: 12000,
    });

    const syncFeatureUi = () => {
      if (!engine) return;
      const f = engine.getFeatures();
      if (featHairWind) featHairWind.checked = f.hairWind;
      if (featWindDirRow) featWindDirRow.classList.toggle('hidden', !f.hairWind);
    };

    syncFeatureUi();
    if (featWindDir) {
      const wx = data.portraitData?.wind?.x;
      featWindDir.value = typeof wx === 'number'
        ? (wx < -0.2 ? 'left' : wx < 0.4 ? 'calm' : 'right')
        : 'right';
    }

    if (data.burnAfterView) {
      hudCountdown.classList.add('hidden');
    } else {
      hudCountdown.classList.remove('hidden');
      const tick = () => {
        const remaining = expiresAt - (Date.now() + serverOffset);
        if (remaining <= 0) {
          showStateScreen(
            'This portrait has expired',
            'Its scheduled lifetime ended and the ASCII data has been permanently deleted.'
          );
          return;
        }
        hudCountdown.textContent = `Expires in ${formatDuration(remaining)}`;
      };
      tick();
      countdownTimer = setInterval(tick, 1000);
    }
  } catch (err) {
    console.error('[viewer] Failed to load portrait:', err);
    showStateScreen(
      'Unable to Load Portrait',
      'A network error occurred while fetching this portrait. Please try again.'
    );
  }
}

function saveSnapshot() {
  try {
    const link = document.createElement('a');
    link.download = 'portrait-builder.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  } catch {
    // Ignore if canvas export is blocked
  }
}

async function exportStandaloneHtml() {
  if (!currentPortraitData) return;
  try {
    const res = await fetch('/portrait-engine.js');
    if (!res.ok) throw new Error('Could not load engine script.');
    const engineCode = (await res.text()).replace(/\bexport\s+function\s+init\b/, 'function init');
    const safeTitle = currentTitle.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
    const safeData = JSON.stringify(currentPortraitData)
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
    const safeEngine = engineCode.replace(/<\/script/gi, '<\\/script');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { height: 100%; overflow: hidden; background: #000; touch-action: none; user-select: none; }
    #wallpaper { position: fixed; inset: 0; display: block; cursor: crosshair; }
  </style>
</head>
<body>
  <canvas id="wallpaper" aria-label="${safeTitle}"></canvas>
  <script>
${safeEngine}
    const PORTRAIT_DATA = ${safeData};
    const PRESETS = ${JSON.stringify(PRESET_ORDER)};
    const engine = init(document.getElementById('wallpaper'), PORTRAIT_DATA, {
      features: PORTRAIT_DATA.features,
      wind: PORTRAIT_DATA.wind,
    });
    let presetIdx = Math.max(0, PRESETS.indexOf(PORTRAIT_DATA.preset || 'silver'));
    window.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (k === 'r') engine.replay();
      if (k === 't') {
        presetIdx = (presetIdx + 1) % PRESETS.length;
        engine.setPreset(PRESETS[presetIdx]);
      }
      if (k === 's') {
        e.preventDefault();
        const a = document.createElement('a');
        a.download = 'portrait-builder.png';
        a.href = document.getElementById('wallpaper').toDataURL('image/png');
        a.click();
      }
    });
  </script>
</body>
</html>`;

    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = 'living-ascii-portrait.html';
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    console.error('[viewer] Failed to export standalone HTML:', err);
    if (exportHtmlBtn) {
      exportHtmlBtn.textContent = 'Export Failed';
      exportHtmlBtn.setAttribute('aria-label', 'Export standalone HTML failed');
      resetHudIdle();
      setTimeout(() => {
        exportHtmlBtn.textContent = 'Export HTML';
        exportHtmlBtn.setAttribute('aria-label', 'Export standalone offline HTML');
      }, 3000);
    }
  }
}

if (zoomInBtn) zoomInBtn.addEventListener('click', () => engine?.adjustZoom(0.18));
if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => engine?.adjustZoom(-0.18));
if (featHairWind) {
  featHairWind.addEventListener('change', () => {
    if (!engine) return;
    engine.setFeatures({ hairWind: featHairWind.checked });
    if (featWindDirRow) featWindDirRow.classList.toggle('hidden', !featHairWind.checked);
  });
}
hudPreset.addEventListener('change', () => {
  if (engine) {
    engine.setPreset(hudPreset.value);
    if (currentPortraitData) currentPortraitData.preset = hudPreset.value;
  }
});

replayBtn.addEventListener('click', () => {
  if (engine) engine.replay();
});

saveBtn.addEventListener('click', saveSnapshot);
if (exportHtmlBtn) exportHtmlBtn.addEventListener('click', exportStandaloneHtml);
if (featuresBtn) featuresBtn.addEventListener('click', () => toggleFeaturesDrawer());
if (featuresCloseBtn) featuresCloseBtn.addEventListener('click', () => toggleFeaturesDrawer(false));

if (featWindDir) {
  featWindDir.addEventListener('change', () => {
    const nextWind = WIND_PRESETS[featWindDir.value] || WIND_PRESETS.right;
    engine?.setWind(nextWind);
    if (currentPortraitData) currentPortraitData.wind = nextWind;
  });
}

window.addEventListener('keydown', (e) => {
  if (e.target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === 'r' && engine) engine.replay();
  if (k === 'f' && engine) toggleFeaturesDrawer();
  if (k === 'escape') toggleFeaturesDrawer(false);
  if ((e.key === '+' || e.key === '=') && engine) engine.adjustZoom(0.18);
  if (e.key === '-' && engine) engine.adjustZoom(-0.18);
  if (k === 't' && engine) {
    const idx = PRESET_ORDER.indexOf(hudPreset.value);
    const next = PRESET_ORDER[(idx + 1) % PRESET_ORDER.length];
    hudPreset.value = next;
    engine.setPreset(next);
    if (currentPortraitData) currentPortraitData.preset = next;
  }
  if (k === 's' && engine) {
    e.preventDefault();
    saveSnapshot();
  }
});

fullscreenBtn.addEventListener('click', async () => {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
      fullscreenBtn.textContent = 'Exit Fullscreen';
    } else {
      await document.exitFullscreen();
      fullscreenBtn.textContent = 'Fullscreen';
    }
  } catch {
    // Ignore if fullscreen is blocked by browser policy
  }
});

document.addEventListener('fullscreenchange', () => {
  fullscreenBtn.textContent = document.fullscreenElement ? 'Exit Fullscreen' : 'Fullscreen';
});

window.addEventListener('pointermove', resetHudIdle, { passive: true });
window.addEventListener('touchstart', resetHudIdle, { passive: true });

loadPortrait();
