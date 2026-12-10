// Living ASCII Portrait Engine
// ES module API: setPreset, replay, setFeatures, getFeatures, setWind, getWind, setZoom, adjustZoom, getZoom, getStats, destroy
// Delivers scramble-settle reveal, camera pull-back, breathing, hair sway,
// eye blink/gaze, cursor waves, click ripples, drifting ASCII backdrop, bloom, vignette, and film grain.

const R_HAIR  = 1;
const R_FACE  = 2;
const R_EYE_L = 3;
const R_EYE_R = 4;

const BG_RAMP = ' .,:;~-';
const SCRAMBLE = '!<>-_\\/[]{}=+*^?#%@$&01';
const FONT = "'Courier New', 'SF Mono', ui-monospace, Menlo, monospace";
const REVEAL_SECONDS = 3.4;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const hash = (a, b, c = 0) => {
  const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
  return s - Math.floor(s);
};

function presetColor(preset, ink, R, G, B) {
  if (preset === 'color') {
    const grey = (R + G + B) / 3;
    const sat = 1.35;
    let r = grey + (R - grey) * sat;
    let g = grey + (G - grey) * sat;
    let b = grey + (B - grey) * sat;
    const m = Math.max(r, g, b, 1);
    const value = 120 + ink * 135;
    r = clamp((r / m) * value, 0, 255) | 0;
    g = clamp((g / m) * value, 0, 255) | 0;
    b = clamp((b / m) * value, 0, 255) | 0;
    return `rgb(${r},${g},${b})`;
  }
  const value = clamp(85 + ink * 170, 0, 255) | 0;
  if (preset === 'amber') {
    return `rgb(${Math.min(255, (value * 1.05) | 0)},${(value * 0.72) | 0},${(value * 0.16) | 0})`;
  }
  // Cool silver default
  const r = Math.min(255, (value * (0.97 + 0.03 * ink)) | 0);
  const g = Math.min(255, (value * (0.985 + 0.015 * ink)) | 0);
  const b = Math.min(255, (value + (ink > 0.65 ? (ink - 0.65) * 10 : 0)) | 0);
  return `rgb(${r},${g},${b})`;
}

/**
 * Initializes the Living ASCII Portrait engine on a canvas element.
 * @param {HTMLCanvasElement} canvas
 * @param {object} portraitData
 * @param {{ reducedMotion?: boolean, maxMobileCells?: number }} options
 */
export function init(canvas, portraitData, options = {}) {
  if (!canvas || !portraitData || !Array.isArray(portraitData.cells)) {
    throw new Error('Invalid canvas or portraitData.');
  }

  if (
    !Number.isFinite(portraitData.cols) || portraitData.cols <= 0 ||
    !Number.isFinite(portraitData.rows) || portraitData.rows <= 0 ||
    !Number.isFinite(portraitData.srcW) || portraitData.srcW <= 0 ||
    !Number.isFinite(portraitData.srcH) || portraitData.srcH <= 0 ||
    typeof portraitData.ramp !== 'string' || portraitData.ramp.length === 0
  ) {
    throw new Error('Invalid portraitData dimensions or ramp.');
  }

  const DATA = portraitData;
  const COLS = DATA.cols;
  const ROWS = DATA.rows;
  const SRC_W = DATA.srcW;
  const SRC_H = DATA.srcH;
  const RAMP = DATA.ramp;
  const hasEyes = Boolean(DATA.eyes && DATA.eyes.left && DATA.eyes.right && DATA.hasFace !== false);
  const face = {
    x: DATA.faceCenter ? DATA.faceCenter[0] : 0.5,
    y: DATA.faceCenter ? DATA.faceCenter[1] : 0.38,
    w: 0.16,
    h: 0.28,
  };

  let currentPreset = DATA.preset || 'silver';
  let windDir = DATA.wind && typeof DATA.wind.x === 'number' && typeof DATA.wind.y === 'number'
    ? { x: DATA.wind.x, y: DATA.wind.y }
    : { x: 1, y: -0.2 };
  const features = {
    eyes: DATA.enableEyes !== false,
    hairWind: DATA.enableHairWind !== false,
    zoom: DATA.enableZoom !== false,
    glow: true,
    grain: true,
    backdrop: true,
  };
  let manualZoom = 1.0;

  const motionQuery = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  let reducedMotion = options.reducedMotion !== undefined
    ? Boolean(options.reducedMotion)
    : Boolean(motionQuery && motionQuery.matches);

  const ctx = canvas.getContext('2d', { alpha: false });
  const bloom = document.createElement('canvas');
  const bctx = bloom.getContext('2d');
  const bloom2 = document.createElement('canvas');
  const bctx2 = bloom2.getContext('2d');

  // Film grain pattern (160x160, generated once)
  const grainCanvas = document.createElement('canvas');
  grainCanvas.width = 160;
  grainCanvas.height = 160;
  const gCtx = grainCanvas.getContext('2d');
  if (!ctx || !bctx || !bctx2 || !gCtx) {
    throw new Error('Could not acquire 2D canvas context.');
  }
  const gImg = gCtx.createImageData(160, 160);
  for (let i = 0; i < gImg.data.length; i += 4) {
    const v = Math.random() * 255;
    gImg.data[i] = v;
    gImg.data[i + 1] = v;
    gImg.data[i + 2] = v;
    gImg.data[i + 3] = 255;
  }
  gCtx.putImageData(gImg, 0, 0);
  const grainPattern = ctx.createPattern(grainCanvas, 'repeat');

  const dust = Array.from({ length: 90 }, () => ({
    x: Math.random(),
    y: Math.random(),
    s: 0.2 + Math.random() * 0.8,
    p: Math.random() * 6.28,
  }));

  // Build cell & grid structures from portraitData
  const rawCells = DATA.cells;
  const rawColors = Array.isArray(DATA.colors) && DATA.colors.length === rawCells.length ? DATA.colors : null;
  const rawFades = Array.isArray(DATA.fades) && DATA.fades.length === rawCells.length ? DATA.fades : null;

  const grid = Array.from({ length: ROWS }, () => new Array(COLS).fill(null));
  const cells = [];
  const fcx = face.x * COLS;
  const fcy = face.y * ROWS;

  for (let i = 0; i < rawCells.length; i++) {
    const raw = rawCells[i];
    const c = raw[0];
    const r = raw[1];
    const idx = clamp(raw[2], 0, RAMP.length - 1);
    const lum = raw[3] / 255;
    const reg = raw[4];
    const hw = raw[5] / 100;
    const fade = rawFades ? rawFades[i] / 255 : 1.0;

    let R = raw[3], G = raw[3], B = raw[3];
    if (rawColors) {
      const rgb = rawColors[i];
      R = (rgb >> 16) & 255;
      G = (rgb >> 8) & 255;
      B = rgb & 255;
    }

    const fd = Math.hypot((c - fcx) / (face.w * COLS), (r - fcy) / (face.h * ROWS));
    const isHair = reg === R_HAIR ? clamp(hw || (fd - 1) * 1.4, 0, 1) * smooth(fcy - face.h * ROWS, ROWS * 0.7, r) : 0;
    const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.5);
    const windSide = smooth(face.x - 0.05, face.x + 0.3, c / COLS);
    const loose = fade < 0.9;
    const active = hash(strand, 4) > 0.75 || (loose && hash(strand, 5) > 0.4);

    const cell = {
      c,
      r,
      R,
      G,
      B,
      lum,
      fade,
      ink: lum,
      ch: RAMP[idx],
      color: 'rgb(200,200,200)',
      hair: isHair,
      body: r / ROWS,
      delay: 0.4 + clamp(fd / 3.2, 0, 1) * (REVEAL_SECONDS - 1.2) + hash(c, r) * 0.6,
      seed: hash(r, c, 7),
      sPhase: hash(strand, 1) * 6.283,
      sSpeed: 0.6 + hash(strand, 2) * 0.8,
      sAmp: isHair ? (active ? (0.6 + hash(strand, 3) * 0.9) * (0.3 + 0.7 * windSide) : 0.08) : 0,
      eye: null,
    };

    if (reg === R_EYE_L || reg === R_EYE_R) {
      cell.eye = { u: raw[8] / 100, v: raw[9] / 100, lid: null };
    }

    cells.push(cell);
    if (r >= 0 && r < ROWS && c >= 0 && c < COLS) {
      grid[r][c] = cell;
    }
  }

  // Add flyaway wisps if present
  if (Array.isArray(DATA.wisps)) {
    for (let i = 0; i < DATA.wisps.length; i++) {
      const [c, r, charCode, wLum, wFade] = DATA.wisps[i];
      const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.5);
      const lum = wLum / 255;
      cells.push({
        c,
        r,
        R: wLum,
        G: wLum,
        B: wLum,
        lum,
        fade: wFade / 255,
        ink: lum,
        wisp: String.fromCharCode(charCode),
        ch: String.fromCharCode(charCode),
        color: 'rgb(160,160,160)',
        hair: 1,
        body: r / ROWS,
        sPhase: hash(strand, 1) * 6.283,
        sSpeed: 0.6 + hash(strand, 2) * 0.8,
        sAmp: (0.7 + hash(strand, 3) * 0.8) * (0.4 + 0.6 * smooth(face.x - 0.05, face.x + 0.3, c / COLS)),
        delay: 0.4 + (REVEAL_SECONDS - 1.2) + hash(c, r) * 0.6,
        seed: hash(r, c, 7),
        eye: null,
      });
    }
  }

  // Enforce mobile cell budget while preserving all eye cells for blinking & gaze
  const maxMobileCells = Number.isFinite(options.maxMobileCells) && options.maxMobileCells > 0
    ? options.maxMobileCells
    : 12000;
  const isMobileViewport = typeof window !== 'undefined' && window.innerWidth <= 768;
  if (isMobileViewport && cells.length > maxMobileCells) {
    let eyeCount = 0;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i].eye) eyeCount++;
    }
    const nonEyeTotal = cells.length - eyeCount;
    const nonEyeBudget = Math.max(0, maxMobileCells - eyeCount);
    const keepRatio = nonEyeTotal > 0 ? Math.min(1, nonEyeBudget / nonEyeTotal) : 1;

    const filtered = [];
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      if (cell.eye || hash(cell.c, cell.r, 11) < keepRatio) {
        filtered.push(cell);
      } else if (cell.r >= 0 && cell.r < ROWS && cell.c >= 0 && cell.c < COLS && grid[cell.r][cell.c] === cell) {
        grid[cell.r][cell.c] = null;
      }
    }
    cells.length = 0;
    cells.push(...filtered);
  }

  // Collect eye metadata for blinking & pupil tracking
  let eyes = [];
  if (hasEyes) {
    const buildEyeGroup = (e) => {
      const cx = e.cx * COLS;
      const cy = e.cy * ROWS;
      const rx = Math.max(1, e.rx * COLS);
      const ry = Math.max(1.5, e.ry * ROWS);
      const list = [];
      for (const cell of cells) {
        if (!cell.eye) continue;
        if (Math.abs(cell.c - cx) <= rx * 1.4 && Math.abs(cell.r - cy) <= ry * 1.6) {
          list.push(cell);
        }
      }
      const lid = grid[clamp(Math.round(cy - ry - 1.5), 0, ROWS - 1)]?.[clamp(Math.round(cx), 0, COLS - 1)] || list[0];
      for (const cell of list) {
        if (cell.eye) cell.eye.lid = lid;
      }
      return { cells: list, cx, cy, rx, ry };
    };
    eyes = [buildEyeGroup(DATA.eyes.left), buildEyeGroup(DATA.eyes.right)];
  }

  function applyTheme() {
    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.theme = 'dark';
    }
    for (const cell of cells) {
      const n = clamp(cell.lum, 0, 1);
      cell.ink = n;
      cell.ch = cell.wisp || RAMP[clamp(Math.round(n * (RAMP.length - 1)), 0, RAMP.length - 1)];
      cell.color = presetColor(currentPreset, n, cell.R, cell.G, cell.B);
    }
  }

  let vw = window.innerWidth;
  let vh = window.innerHeight;
  let cellW = 6;
  let cellH = 9;
  let offsetX = 0;
  let offsetY = 0;
  let mouseRadius = 180;
  const bg = { cols: 0, rows: 0, w: 0, h: 0, skip: null };

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    vw = window.innerWidth;
    vh = window.innerHeight;
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
    canvas.style.width = vw + 'px';
    canvas.style.height = vh + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const fitScale = Math.min((vw * 0.96) / SRC_W, (vh * 0.94) / SRC_H);
    const portraitW = SRC_W * fitScale;
    const portraitH = SRC_H * fitScale;
    cellH = portraitH / ROWS;
    cellW = portraitW / COLS;
    offsetX = (vw - portraitW) * 0.5;
    offsetY = (vh - portraitH) * 0.5;
    mouseRadius = Math.max(100, vh * 0.16);

    bg.h = Math.max(12, cellH * 2);
    bg.w = bg.h * 0.6;
    bg.cols = Math.ceil(vw / bg.w);
    bg.rows = Math.ceil(vh / bg.h);
    bg.skip = new Uint8Array(bg.cols * bg.rows);
    for (let r = 0; r < bg.rows; r++) {
      for (let c = 0; c < bg.cols; c++) {
        const gc = Math.floor(((c + 0.5) * bg.w - offsetX) / cellW);
        const gr = Math.floor(((r + 0.5) * bg.h - offsetY) / cellH);
        if (grid[gr] && grid[gr][gc]) bg.skip[r * bg.cols + c] = 1;
      }
    }
  }

  applyTheme();
  resize();

  const mouse = { x: 0, y: 0, sx: 0, sy: 0, active: false, presence: 0 };
  const gaze = { x: 0, y: 0 };
  const ripples = [];

  const setMouse = (x, y) => {
    if (!mouse.active && mouse.presence < 0.05) {
      mouse.sx = x;
      mouse.sy = y;
    }
    mouse.x = x;
    mouse.y = y;
    mouse.active = true;
  };

  let startTime = performance.now();
  let rafId = 0;
  let destroyed = false;

  const onPointerMove = (e) => setMouse(e.clientX, e.clientY);
  const onPointerLeave = () => { mouse.active = false; };
  const onBlur = () => { mouse.active = false; };
  const onPointerDown = (e) => {
    if (e.target && e.target.closest && e.target.closest('#viewer-hud, #features-drawer')) return;
    setMouse(e.clientX, e.clientY);
    ripples.push({ x: e.clientX, y: e.clientY, t: (performance.now() - startTime) / 1000 });
  };
  const onTouchStart = (e) => {
    if (e.target && e.target.closest && e.target.closest('#viewer-hud, #features-drawer')) return;
    if (e.touches && e.touches[0]) {
      setMouse(e.touches[0].clientX, e.touches[0].clientY);
      ripples.push({ x: e.touches[0].clientX, y: e.touches[0].clientY, t: (performance.now() - startTime) / 1000 });
    }
  };
  const onTouchMove = (e) => {
    if (e.touches && e.touches[0]) setMouse(e.touches[0].clientX, e.touches[0].clientY);
  };
  const onTouchEnd = () => { mouse.active = false; };
  let resizeTimer = 0;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resize, 120);
  };
  const onMotionChange = (e) => { reducedMotion = e.matches; };

  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerdown', onPointerDown, { passive: true });
  document.addEventListener('pointerleave', onPointerLeave, { passive: true });
  window.addEventListener('blur', onBlur, { passive: true });
  canvas.addEventListener('touchstart', onTouchStart, { passive: true });
  canvas.addEventListener('touchmove', onTouchMove, { passive: true });
  canvas.addEventListener('touchend', onTouchEnd, { passive: true });
  window.addEventListener('resize', onResize);
  if (motionQuery && motionQuery.addEventListener) {
    motionQuery.addEventListener('change', onMotionChange);
  }

  function blinkAmount(t) {
    const period = 4.2;
    const n = Math.floor(t / period);
    const local = t - n * period - hash(n, 3) * 1.5;
    const one = (x) => (x > 0 && x < 0.22 ? Math.sin((x / 0.22) * Math.PI) : 0);
    return Math.max(one(local), hash(n, 9) > 0.7 ? one(local - 0.3) : 0);
  }

  function drawBackdrop(t, motion, dark) {
    if (!features.backdrop) return;
    ctx.font = `${bg.h * 0.95}px ${FONT}`;
    ctx.textBaseline = 'top';
    ctx.fillStyle = dark ? 'rgb(200,200,200)' : 'rgb(90,90,90)';
    const tm = t * motion;
    const fade = smooth(0, 1.5, t);
    for (let r = 0; r < bg.rows; r++) {
      for (let c = 0; c < bg.cols; c++) {
        if (bg.skip[r * bg.cols + c]) continue;
        const n = Math.sin(c * 0.09 + tm * 0.35) + Math.sin(r * 0.15 - tm * 0.25 + c * 0.03) +
                  Math.sin((c + r) * 0.05 + tm * 0.2);
        const v = (n + 3) / 6;
        const u = c / bg.cols;
        const w = r / bg.rows;
        const beam = Math.exp(-Math.pow((u - 0.15 - w * 0.55) * 4.2, 2)) * (1 - w * 0.5);
        const level = v * (0.35 + beam * 0.9);
        if (level < 0.26) continue;
        ctx.globalAlpha = fade * clamp((level - 0.26) * (dark ? 0.9 : 0.6), 0, 0.45);
        ctx.fillText(BG_RAMP[clamp(Math.floor(level * BG_RAMP.length), 1, BG_RAMP.length - 1)], c * bg.w, r * bg.h);
      }
    }
    ctx.globalAlpha = 1;

    ctx.fillStyle = dark ? 'rgba(255,255,255,0.35)' : 'rgba(0,0,0,0.2)';
    for (const d of dust) {
      const x = ((d.x + t * 0.004 * d.s) % 1) * vw;
      const y = ((d.y - t * 0.006 * d.s + 1) % 1) * vh + Math.sin(t * 0.5 + d.p) * 8;
      ctx.fillRect(x, y, d.s * 1.8, d.s * 1.8);
    }
  }

  function drawBloom() {
    // Cross-browser 2-pass downsampled bloom (avoids ctx.filter which is unsupported/slow on Safari/iOS)
    const bw1 = Math.max(1, Math.ceil(vw / 4));
    const bh1 = Math.max(1, Math.ceil(vh / 4));
    if (bloom.width !== bw1 || bloom.height !== bh1) {
      bloom.width = bw1;
      bloom.height = bh1;
    }
    const bw2 = Math.max(1, Math.ceil(vw / 8));
    const bh2 = Math.max(1, Math.ceil(vh / 8));
    if (bloom2.width !== bw2 || bloom2.height !== bh2) {
      bloom2.width = bw2;
      bloom2.height = bh2;
    }

    bctx.imageSmoothingEnabled = true;
    bctx.clearRect(0, 0, bw1, bh1);
    bctx.drawImage(canvas, 0, 0, bw1, bh1);

    bctx2.imageSmoothingEnabled = true;
    bctx2.clearRect(0, 0, bw2, bh2);
    bctx2.drawImage(bloom, 0, 0, bw2, bh2);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.55;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bloom2, 0, 0, vw, vh);
    ctx.restore();
  }

  function drawLens(t, dark) {
    const cx = vw / 2;
    const cy = vh / 2;
    const vig = ctx.createRadialGradient(cx, cy, vh * 0.45, cx, cy, vw * 0.66);
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, dark ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.25)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, vw, vh);

    if (features.grain && grainPattern && !reducedMotion) {
      ctx.save();
      ctx.globalAlpha = dark ? 0.05 : 0.06;
      ctx.globalCompositeOperation = 'overlay';
      ctx.translate(Math.random() * 160, Math.random() * 160);
      ctx.fillStyle = grainPattern;
      ctx.fillRect(-160, -160, vw + 160, vh + 160);
      ctx.restore();
    }

    const fadeIn = 1 - smooth(0, 1.2, t);
    if (fadeIn > 0) {
      ctx.fillStyle = `rgba(0,0,0,${fadeIn})`;
      ctx.fillRect(0, 0, vw, vh);
    }
  }

  function frame(now) {
    if (destroyed) return;
    rafId = requestAnimationFrame(frame);

    const t = (now - startTime) / 1000 + (reducedMotion ? REVEAL_SECONDS + 2.0 : 0);
    const motion = reducedMotion ? 0.2 : 1;
    const dark = true;

    ctx.fillStyle = dark ? '#050505' : '#f2f2f2';
    ctx.fillRect(0, 0, vw, vh);
    if (!cells.length) return;

    mouse.sx += (mouse.x - mouse.sx) * 0.14;
    mouse.sy += (mouse.y - mouse.sy) * 0.14;
    mouse.presence += ((mouse.active ? 1 : 0) - mouse.presence) * 0.06;

    drawBackdrop(t, motion, dark);

    // Camera: starts close on the eyes and pulls back during the reveal, then drifts gently
    const eyeY = eyes.length ? eyes[0].cy / ROWS : face.y;
    const intro = easeOut(t / (REVEAL_SECONDS + 1.6));
    const fx = offsetX + face.x * COLS * cellW;
    const fy = offsetY + (eyeY + (face.y - eyeY) * intro) * ROWS * cellH;
    const autoZoom = features.zoom
      ? (1 + (1 - intro) * 0.9 * motion) *
        (1 + motion * 0.05 * smooth(REVEAL_SECONDS, REVEAL_SECONDS + 5, t) * (0.5 - 0.5 * Math.cos(t * 0.14)))
      : 1.0;
    const zoom = autoZoom * manualZoom;
    const driftX = Math.sin(t * 0.21) * 8 * motion;
    const driftY = Math.cos(t * 0.17) * 5 * motion;
    const breathe = Math.sin(t * 1.25) * motion;

    ctx.save();
    ctx.translate(fx + driftX, fy + driftY);
    ctx.scale(zoom, zoom);
    ctx.translate(-fx, -fy);

    const toWorld = (sx, sy) => [(sx - fx - driftX) / zoom + fx, (sy - fy - driftY) / zoom + fy];
    const [mx, my] = toWorld(mouse.sx, mouse.sy);
    const R = mouseRadius / zoom;
    const pres = mouse.presence;

    if (pres > 0.01) {
      const spot = ctx.createRadialGradient(mx, my, 0, mx, my, R * 1.3);
      spot.addColorStop(0, dark ? `rgba(255,255,255,${0.12 * pres})` : `rgba(255,255,255,${0.5 * pres})`);
      spot.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = spot;
      ctx.fillRect(mx - R * 1.3, my - R * 1.3, R * 2.6, R * 2.6);
    }

    const eyeMidX = offsetX + (eyes.length ? eyes.reduce((s, e) => s + e.cx, 0) / eyes.length : fcx) * cellW;
    const eyeMidY = offsetY + (eyes.length ? eyes[0].cy : fcy) * cellH;
    const wanderX = Math.sin(t * 0.4) * 0.4;
    const wanderY = Math.sin(t * 0.3) * 0.2;
    const targetX = wanderX + (clamp((mx - eyeMidX) / 300, -1, 1) - wanderX) * pres;
    const targetY = wanderY + (clamp((my - eyeMidY) / 300, -1, 1) - wanderY) * pres;
    gaze.x += (targetX - gaze.x) * 0.08;
    gaze.y += (targetY - gaze.y) * 0.08;
    const blink = features.eyes ? blinkAmount(t) : 0;
    const chestX = offsetX + COLS * cellW * 0.5;

    for (let i = ripples.length - 1; i >= 0; i--) {
      if (t - ripples[i].t > 2.5) ripples.splice(i, 1);
    }
    const rippleWorld = ripples.map((rp) => {
      const [rx, ry] = toWorld(rp.x, rp.y);
      return { x: rx, y: ry, age: t - rp.t };
    });

    ctx.font = `bold ${Math.max(5.5, cellH * 1.24).toFixed(1)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let lastColor = '';
    let lastAlpha = -1;
    const glowing = [];

    for (const cell of cells) {
      const p = (t - cell.delay) / 0.7;
      if (p <= 0) continue;

      let ch = cell.ch;
      let color = cell.color;
      let alpha = cell.fade;
      if (p < 1) {
        alpha *= p;
        ch = SCRAMBLE[Math.floor(t * 30 + cell.seed * 100) % SCRAMBLE.length];
      }

      let x = offsetX + (cell.c + 0.5) * cellW;
      let y = offsetY + (cell.r + 0.5) * cellH;
      let glow = 0;

      // Breathing lower body
      const lower = smooth(0.45, 1, cell.body);
      y -= breathe * 3.2 * lower;
      x += (x - chestX) * 0.006 * breathe * lower + Math.sin(t * 0.55) * 1.6 * lower * motion;

      // Hair wind sway
      if (cell.hair && features.hairWind) {
        const w = cell.hair * motion * cell.sAmp;
        const sp = cell.sSpeed;
        const ph = cell.sPhase;
        const gust = Math.pow(0.5 + 0.5 * Math.sin(t * sp + ph - cell.r * 0.09), 2);
        const flutter = Math.sin(t * sp * 3.1 + cell.r * 0.35 + ph * 2) * 0.25;
        x += (windDir.x * gust * 2.4 + flutter) * w * cellW;
        y += (windDir.y * gust * 2.4) * w * cellH * 0.6;
      }

      // Eyes: pupil tracking & blinking
      if (cell.eye && features.eyes && p >= 1) {
        const src = grid[cell.r - Math.round(gaze.y)]?.[cell.c - Math.round(gaze.x * 2)];
        if (src && src.eye && Math.abs(cell.eye.u) < 0.85) {
          ch = src.ch;
          color = src.color;
        }
        const lidLine = -1 + 2.2 * blink;
        if (cell.eye.v < lidLine - 0.35 && cell.eye.lid) {
          ch = cell.eye.lid.ch;
          color = cell.eye.lid.color;
        } else if (cell.eye.v < lidLine + 0.35 && blink > 0.05) {
          ch = '-';
          color = dark ? '#2a2a2a' : '#111';
        }
      }

      // Cursor water-wave displacement
      if (pres > 0.01) {
        const dx = x - mx;
        const dy = y - my;
        const d2 = dx * dx + dy * dy;
        if (d2 < R * R) {
          const d = Math.sqrt(d2) || 1;
          const f = Math.pow(1 - d2 / (R * R), 2) * pres;
          const wave = Math.sin(d * 0.09 - t * 6);
          const push = wave * f * 4.5 * motion;
          x += (dx / d) * push;
          y += (dy / d) * push;
          glow = Math.max(0, wave) * f * 0.6;
        }
      }

      // Click ripples
      for (const rp of rippleWorld) {
        const radius = rp.age * 420;
        const rdx = x - rp.x;
        const rdy = y - rp.y;
        const rd = Math.hypot(rdx, rdy);
        const band = 1 - Math.abs(rd - radius) / 50;
        if (band > 0) {
          const k = band * band * (1 - rp.age / 2.5);
          x += (rdx / (rd || 1)) * k * 10;
          y += (rdy / (rd || 1)) * k * 10;
          glow = Math.max(glow, k);
        }
      }

      // Random shimmer
      if (p >= 1 && hash(cell.c, cell.r, Math.floor(t * 4)) > 0.996) {
        glow = Math.max(glow, 0.6);
      }

      if (ch === ' ') continue;
      if (color !== lastColor) {
        ctx.fillStyle = color;
        lastColor = color;
      }
      if (alpha !== lastAlpha) {
        ctx.globalAlpha = alpha;
        lastAlpha = alpha;
      }
      ctx.fillText(ch, x, y);
      if (glow > 0.03) glowing.push(ch, x, y, glow * cell.fade);
    }

    // Glowing overlay
    ctx.fillStyle = dark ? '#ffffff' : '#000000';
    for (let i = 0; i < glowing.length; i += 4) {
      ctx.globalAlpha = Math.min(1, glowing[i + 3] * 0.8);
      ctx.fillText(glowing[i], glowing[i + 1], glowing[i + 2]);
    }
    ctx.globalAlpha = 1;

    ctx.restore();

    if (features.glow && dark) drawBloom();
    drawLens(t, dark);
  }

  rafId = requestAnimationFrame(frame);

  return {
    setPreset(preset) {
      currentPreset = preset || 'silver';
      applyTheme();
    },
    replay() {
      startTime = performance.now();
      ripples.length = 0;
    },
    setFeatures(patch) {
      if (!patch || typeof patch !== 'object') return { ...features };
      for (const key of Object.keys(features)) {
        if (typeof patch[key] === 'boolean') features[key] = patch[key];
      }
      return { ...features };
    },
    getFeatures() {
      return { ...features };
    },
    setWind(nextWind) {
      if (nextWind && typeof nextWind.x === 'number' && typeof nextWind.y === 'number') {
        windDir = { x: clamp(nextWind.x, -2, 2), y: clamp(nextWind.y, -2, 2) };
      }
      return { ...windDir };
    },
    getWind() {
      return { ...windDir };
    },
    setZoom(z) {
      if (typeof z === 'number' && Number.isFinite(z)) {
        manualZoom = clamp(z, 0.5, 2.5);
      }
      return manualZoom;
    },
    adjustZoom(delta) {
      manualZoom = clamp(manualZoom + delta, 0.5, 2.5);
      return manualZoom;
    },
    getZoom() {
      return manualZoom;
    },
    getStats() {
      return {
        cells: cells.length,
        hasEyes,
        scale: 1,
        zoomProgress: 1,
      };
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(rafId);
      clearTimeout(resizeTimer);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('blur', onBlur);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('resize', onResize);
      if (motionQuery && motionQuery.removeEventListener) {
        motionQuery.removeEventListener('change', onMotionChange);
      }
    },
  };
}
