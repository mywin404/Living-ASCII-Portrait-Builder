// Client-side Living ASCII Portrait Generator
// Ports build_portrait_data.py to browser Canvas/ImageData + MediaPipe Face Landmarker.
// Original photos never leave the user's device.

const COLS = 250;
const ROWS = 112;
const W = 1024;
const H = 576;
const CW = W / COLS;
const CH = H / ROWS;

const DEFAULT_RAMP = ' .,:;-~=+*!?#%@08&$';

const REGION = {
  HAIR: 1,
  FACE: 2,
  EYE_L: 3,
  EYE_R: 4,
  BODY: 7,
};

// MediaPipe FaceMesh 468-landmark indices
const FACE_OVAL_INDICES = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

// Subject's right eye (viewer's left) & subject's left eye (viewer's right)
const EYE_SUBJ_RIGHT = { outer: 33, inner: 133, top: 159, bottom: 145 };
const EYE_SUBJ_LEFT = { outer: 263, inner: 362, top: 386, bottom: 374 };

let cachedLandmarker = null;
let landmarkerPromise = null;

async function getFaceLandmarker() {
  if (cachedLandmarker) return cachedLandmarker;
  if (landmarkerPromise) return landmarkerPromise;

  landmarkerPromise = (async () => {
    try {
      const vision = await import(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/vision_bundle.mjs'
      );
      const { FaceLandmarker, FilesetResolver } = vision;
      const filesetResolver = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm'
      );
      const modelAssetPath =
        'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

      try {
        cachedLandmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: { modelAssetPath, delegate: 'GPU' },
          outputFaceBlendshapes: false,
          runningMode: 'IMAGE',
          numFaces: 1,
        });
      } catch {
        cachedLandmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: { modelAssetPath, delegate: 'CPU' },
          outputFaceBlendshapes: false,
          runningMode: 'IMAGE',
          numFaces: 1,
        });
      }
      return cachedLandmarker;
    } catch (err) {
      console.warn('[ascii-generator] FaceLandmarker unavailable, falling back to generic ASCII:', err);
      return null;
    } finally {
      landmarkerPromise = null;
    }
  })();

  return landmarkerPromise;
}

async function loadOrientedBitmap(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Fallback for older browsers that reject the options object
      return await createImageBitmap(file);
    }
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode image file.'));
    };
    img.src = url;
  });
}

function pointInPoly(x, y, poly) {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function distToPolyEdges(x, y, poly) {
  let minD = 1e9;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    let d;
    if (l2 < 1e-9) {
      d = Math.hypot(x - x1, y - y1);
    } else {
      const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / l2));
      d = Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
    }
    if (d < minD) minD = d;
  }
  return minD;
}

function eyeLocalCoords(x, y, eye) {
  const dx = x - eye.cx;
  const dy = y - eye.cy;
  const ct = Math.cos(eye.tilt);
  const st = Math.sin(eye.tilt);
  const rxP = dx * ct + dy * st;
  const ryP = -dx * st + dy * ct;
  const u = rxP / eye.rx;
  const v = ryP / eye.ry;
  if (Math.abs(u) >= 1.0) return null;
  const maxV = Math.pow(1.0 - u * u, 0.70);
  if (Math.abs(v) <= maxV) {
    return { u, v: v / (maxV + 1e-6), maxV };
  }
  return null;
}

function computeEyeFromLandmarks(landmarks, indices, mapX, mapY) {
  const pOuter = landmarks[indices.outer];
  const pInner = landmarks[indices.inner];
  const pTop = landmarks[indices.top];
  const pBot = landmarks[indices.bottom];

  const ox = mapX(pOuter.x);
  const oy = mapY(pOuter.y);
  const ix = mapX(pInner.x);
  const iy = mapY(pInner.y);
  const tx = mapX(pTop.x);
  const ty = mapY(pTop.y);
  const bx = mapX(pBot.x);
  const by = mapY(pBot.y);

  const cx = (ox + ix) * 0.5;
  const cy = (oy + iy + ty + by) * 0.25;
  const span = Math.hypot(ix - ox, iy - oy);
  const openH = Math.hypot(bx - tx, by - ty);

  // Ensure left-to-right orientation for tilt so u=-1 is left corner, u=+1 is right corner
  const leftPt = ox <= ix ? { x: ox, y: oy } : { x: ix, y: iy };
  const rightPt = ox <= ix ? { x: ix, y: iy } : { x: ox, y: oy };
  const tilt = Math.atan2(rightPt.y - leftPt.y, rightPt.x - leftPt.x);

  return {
    cx,
    cy,
    rx: Math.max(12, span * 0.58),
    ry: Math.max(7, Math.max(span * 0.25, openH * 0.78)),
    tilt,
  };
}

function blurGrayscale(src, width, height) {
  // Fast 2-pass separable box-like blur (approximates Gaussian radius ~1.6)
  const tmp = new Float32Array(width * height);
  const dst = new Float32Array(width * height);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let cnt = 0;
      for (let k = -2; k <= 2; k++) {
        const nx = x + k;
        if (nx >= 0 && nx < width) {
          const w = 3 - Math.abs(k);
          sum += src[row + nx] * w;
          cnt += w;
        }
      }
      tmp[row + x] = sum / cnt;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let cnt = 0;
      for (let k = -2; k <= 2; k++) {
        const ny = y + k;
        if (ny >= 0 && ny < height) {
          const w = 3 - Math.abs(k);
          sum += tmp[ny * width + x] * w;
          cnt += w;
        }
      }
      dst[y * width + x] = sum / cnt;
    }
  }

  return dst;
}

function normalizeContrast(gray, length) {
  // Build luminance histogram ignoring pure black background padding
  const hist = new Uint32Array(256);
  let validCount = 0;
  for (let i = 0; i < length; i++) {
    const v = Math.round(gray[i]);
    if (v > 6) {
      hist[v]++;
      validCount++;
    }
  }

  if (validCount < 100) return;

  const lowTarget = validCount * 0.02;
  const highTarget = validCount * 0.985;
  let acc = 0;
  let pLow = 8;
  let pHigh = 248;

  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= lowTarget) {
      pLow = i;
      break;
    }
  }
  acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= highTarget) {
      pHigh = i;
      break;
    }
  }

  const span = Math.max(36, pHigh - pLow);
  for (let i = 0; i < length; i++) {
    if (gray[i] <= 4) {
      gray[i] = 0;
      continue;
    }
    const norm = Math.max(0, Math.min(1, (gray[i] - pLow) / span));
    // Gentle S-curve / gamma for crisp ASCII tonal separation
    gray[i] = Math.pow(norm, 0.92) * 255;
  }
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Generates Living ASCII Portrait JSON data from an uploaded image File.
 * @param {File} file
 * @param {{ ramp?: string, preset?: string, removeBg?: boolean, wind?: { x: number, y: number }, onProgress?: (pct: number, label: string) => void }} options
 */
export async function generatePortraitData(file, options = {}) {
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => { };
  const ramp = typeof options.ramp === 'string' && options.ramp.length >= 4 ? options.ramp : DEFAULT_RAMP;
  const preset = options.preset || 'silver';
  const removeBg = options.removeBg !== false;
  const enableEyes = options.enableEyes !== false;
  const enableHairWind = options.enableHairWind !== false;
  const enableZoom = options.enableZoom !== false;
  const wind = options.wind && typeof options.wind.x === 'number' && typeof options.wind.y === 'number'
    ? { x: Math.max(-2, Math.min(2, options.wind.x)), y: Math.max(-2, Math.min(2, options.wind.y)) }
    : { x: 1, y: -0.2 };

  onProgress(10, 'Decoding image & EXIF orientation...');
  const bitmap = await loadOrientedBitmap(file);
  let workCtx;
  let drawX = 0;
  let drawY = 0;
  let drawW = W;
  let drawH = H;
  let hasFace = false;
  let facePoly = null;
  let eyeL = null;
  let eyeR = null;
  let faceCx = W * 0.5;
  let faceCy = H * 0.42;
  let faceWidth = W * 0.22;
  let chinY = H * 0.62;
  let crownY = H * 0.14;

  try {
    const srcW = bitmap.width;
    const srcH = bitmap.height;

    // Step 1: Detect face landmarks on a downscaled copy for speed
    onProgress(28, 'Detecting face & eye landmarks...');
    const detScale = Math.min(1, 640 / Math.max(srcW, srcH));
    const detW = Math.max(1, Math.round(srcW * detScale));
    const detH = Math.max(1, Math.round(srcH * detScale));
    const detCanvas = document.createElement('canvas');
    detCanvas.width = detW;
    detCanvas.height = detH;
    const detCtx = detCanvas.getContext('2d');
    if (!detCtx) {
      throw new Error('Could not acquire 2D canvas context for face detection.');
    }
    detCtx.drawImage(bitmap, 0, 0, detW, detH);

    let landmarks = null;
    const manualPoints = options.manualPoints &&
      Array.isArray(options.manualPoints.leftEye) &&
      Array.isArray(options.manualPoints.rightEye) &&
      Array.isArray(options.manualPoints.chin)
      ? options.manualPoints
      : null;

    if (!manualPoints) {
      const landmarker = await getFaceLandmarker();
      if (landmarker) {
        try {
          const result = landmarker.detect(detCanvas);
          if (result && result.faceLandmarks && result.faceLandmarks.length > 0) {
            landmarks = result.faceLandmarks[0];
          }
        } catch (err) {
          console.warn('[ascii-generator] Face detection failed, using fallback:', err);
        }
      }
    }

    // Step 2: Frame & auto-crop onto 1024x576 portrait canvas
    onProgress(52, 'Framing & normalizing contrast...');
    const workCanvas = document.createElement('canvas');
    workCanvas.width = W;
    workCanvas.height = H;
    workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
    if (!workCtx) {
      throw new Error('Could not acquire 2D canvas context for portrait processing.');
    }
    workCtx.clearRect(0, 0, W, H);

    if (landmarks) {
      hasFace = true;
      // Compute face bounding box in normalized [0..1] source coords
      let minX = 1, maxX = 0, minY = 1, maxY = 0;
      for (const idx of FACE_OVAL_INDICES) {
        const pt = landmarks[idx];
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
      }

      const faceNormH = Math.max(0.12, maxY - minY);
      const faceCenterNormX = (minX + maxX) * 0.5;
      const faceCenterNormY = (minY + maxY) * 0.5;

      // Target face height = ~46% of 576px so hair crown & shoulders fit naturally
      const desiredFacePxH = H * 0.46;
      const scale = desiredFacePxH / (faceNormH * srcH);

      // Ensure the image isn't scaled down smaller than fitting height if portrait is tall
      const minFitScale = Math.min(W / srcW, H / srcH) * 0.92;
      const finalScale = Math.max(minFitScale, Math.min(scale, (H * 2.4) / (faceNormH * srcH)));

      drawW = srcW * finalScale;
      drawH = srcH * finalScale;
      drawX = W * 0.5 - faceCenterNormX * drawW;
      drawY = H * 0.41 - faceCenterNormY * drawH;

      // Keep top/bottom edges from leaving huge empty gaps when possible
      if (drawH >= H) {
        drawY = Math.min(0, Math.max(H - drawH, drawY));
      }

      const mapX = (nx) => drawX + nx * drawW;
      const mapY = (ny) => drawY + ny * drawH;

      facePoly = FACE_OVAL_INDICES.map((idx) => [mapX(landmarks[idx].x), mapY(landmarks[idx].y)]);
      faceCx = mapX(faceCenterNormX);
      faceCy = mapY(faceCenterNormY);
      faceWidth = (maxX - minX) * drawW;
      crownY = mapY(minY);
      chinY = mapY(maxY);

      const eA = computeEyeFromLandmarks(landmarks, EYE_SUBJ_RIGHT, mapX, mapY);
      const eB = computeEyeFromLandmarks(landmarks, EYE_SUBJ_LEFT, mapX, mapY);
      if (eA.cx <= eB.cx) {
        eyeL = eA;
        eyeR = eB;
      } else {
        eyeL = eB;
        eyeR = eA;
      }
    } else if (manualPoints) {
      hasFace = true;
      const [lx, ly] = manualPoints.leftEye;
      const [rx, ry] = manualPoints.rightEye;
      const [, cy] = manualPoints.chin;
      const eyeY = (ly + ry) * 0.5;
      const eyeDistPx = Math.hypot((rx - lx) * srcW, (ry - ly) * srcH);
      const faceHNorm = Math.max(0.14, (cy - eyeY) * 1.65);
      const faceCenterNormX = (lx + rx) * 0.5;
      const faceCenterNormY = eyeY + (cy - eyeY) * 0.24;

      const desiredFacePxH = H * 0.46;
      const scale = desiredFacePxH / (faceHNorm * srcH);
      const minFitScale = Math.min(W / srcW, H / srcH) * 0.92;
      const finalScale = Math.max(minFitScale, Math.min(scale, (H * 2.4) / (faceHNorm * srcH)));

      drawW = srcW * finalScale;
      drawH = srcH * finalScale;
      drawX = W * 0.5 - faceCenterNormX * drawW;
      drawY = H * 0.41 - faceCenterNormY * drawH;
      if (drawH >= H) {
        drawY = Math.min(0, Math.max(H - drawH, drawY));
      }

      const mapX = (nx) => drawX + nx * drawW;
      const mapY = (ny) => drawY + ny * drawH;

      faceCx = mapX(faceCenterNormX);
      faceCy = mapY(faceCenterNormY);
      const faceRx = Math.max(48, eyeDistPx * finalScale * 1.15);
      const faceRy = Math.max(64, (cy - eyeY) * drawH * 0.85);
      faceWidth = faceRx * 2;
      crownY = faceCy - faceRy;
      chinY = faceCy + faceRy;

      facePoly = Array.from({ length: 16 }, (_, k) => {
        const a = (k / 16) * Math.PI * 2;
        return [faceCx + Math.cos(a) * faceRx, faceCy + Math.sin(a) * faceRy];
      });

      const eyeSpan = Math.max(24, eyeDistPx * finalScale);
      const tilt = Math.atan2((ry - ly) * drawH, (rx - lx) * drawW);
      const e1 = { cx: mapX(lx), cy: mapY(ly), rx: eyeSpan * 0.25, ry: eyeSpan * 0.11, tilt };
      const e2 = { cx: mapX(rx), cy: mapY(ry), rx: eyeSpan * 0.25, ry: eyeSpan * 0.11, tilt };
      if (e1.cx <= e2.cx) {
        eyeL = e1;
        eyeR = e2;
      } else {
        eyeL = e2;
        eyeR = e1;
      }
    } else {
      // Generic centered fit-with-padding for non-face or undetected images
      const fitScale = Math.min((W * 0.88) / srcW, (H * 0.94) / srcH);
      drawW = srcW * fitScale;
      drawH = srcH * fitScale;
      drawX = (W - drawW) * 0.5;
      drawY = (H - drawH) * 0.5;
    }

    workCtx.drawImage(bitmap, drawX, drawY, drawW, drawH);
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      bitmap.close();
    }
  }

  // Step 3: Extract grayscale luminance + RGB, normalize contrast, and blur
  const imgData = workCtx.getImageData(0, 0, W, H).data;
  const rawArr = new Float32Array(W * H);
  const rgbR = new Uint8Array(W * H);
  const rgbG = new Uint8Array(W * H);
  const rgbB = new Uint8Array(W * H);
  const rgbA = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const p = i * 4;
    const r = imgData[p];
    const g = imgData[p + 1];
    const b = imgData[p + 2];
    const a = imgData[p + 3];
    rgbR[i] = r;
    rgbG[i] = g;
    rgbB[i] = b;
    rgbA[i] = a;
    rawArr[i] = a < 128 ? 0 : (0.299 * r + 0.587 * g + 0.114 * b);
  }

  // Step 3b: Flood-fill background mask (transparent borders + near-white studio backdrops)
  const bgMask = new Uint8Array(COLS * ROWS);
  const cellRawLum = new Float32Array(COLS * ROWS);
  const cellSat = new Float32Array(COLS * ROWS);
  const cellAlpha = new Float32Array(COLS * ROWS);

  for (let r = 0; r < ROWS; r++) {
    const y0 = Math.floor(r * CH);
    const y1 = Math.min(H, Math.max(y0 + 1, Math.floor((r + 1) * CH)));
    for (let c = 0; c < COLS; c++) {
      const x0 = Math.floor(c * CW);
      const x1 = Math.min(W, Math.max(x0 + 1, Math.floor((c + 1) * CW)));
      let sLum = 0, sR = 0, sG = 0, sB = 0, sA = 0, cnt = 0;
      for (let py = y0; py < y1; py++) {
        const rowOff = py * W;
        for (let px = x0; px < x1; px++) {
          const idx = rowOff + px;
          sR += rgbR[idx];
          sG += rgbG[idx];
          sB += rgbB[idx];
          sA += rgbA[idx];
          sLum += 0.299 * rgbR[idx] + 0.587 * rgbG[idx] + 0.114 * rgbB[idx];
          cnt++;
        }
      }
      const n = cnt || 1;
      const gi = r * COLS + c;
      const avgR = sR / n;
      const avgG = sG / n;
      const avgB = sB / n;
      cellRawLum[gi] = sLum / n;
      cellSat[gi] = Math.max(avgR, avgG, avgB) - Math.min(avgR, avgG, avgB);
      cellAlpha[gi] = sA / n;
    }
  }

  const isBackdropCell = (c, r) => {
    const gi = r * COLS + c;
    if (cellAlpha[gi] < 200) return true;
    if (!removeBg) return false;
    return cellRawLum[gi] > 204 && cellSat[gi] < 32;
  };

  {
    const stack = [];
    for (let c = 0; c < COLS; c++) {
      stack.push(c, 0, c, ROWS - 1);
    }
    for (let r = 0; r < ROWS; r++) {
      stack.push(0, r, COLS - 1, r);
    }
    while (stack.length > 0) {
      const r = stack.pop();
      const c = stack.pop();
      if (c < 0 || r < 0 || c >= COLS || r >= ROWS) continue;
      const gi = r * COLS + c;
      if (bgMask[gi] || !isBackdropCell(c, r)) continue;
      bgMask[gi] = 1;
      stack.push(c + 1, r, c - 1, r, c, r + 1, c, r - 1);
    }
  }

  const bgAt = (c, r) => (c < 0 || r < 0 || c >= COLS || r >= ROWS ? r < ROWS : bgMask[r * COLS + c] === 1);

  // Compute BFS distance from background / photo borders for soft edge feathering
  const FEATHER = 8;
  const featherDist = new Float32Array(COLS * ROWS).fill(FEATHER);
  {
    const queue = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const gi = r * COLS + c;
        if (bgMask[gi]) {
          featherDist[gi] = 0;
          queue.push(gi);
        } else {
          const edge = Math.min(c + 1, COLS - c, r + 1, ROWS - r);
          if (edge < FEATHER) {
            featherDist[gi] = edge;
            queue.push(gi);
          }
        }
      }
    }
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q];
      const c = i % COLS;
      const r = (i / COLS) | 0;
      const d = featherDist[i] + 1;
      if (d >= FEATHER) continue;
      const neighbors = [
        c > 0 ? i - 1 : -1,
        c < COLS - 1 ? i + 1 : -1,
        r > 0 ? i - COLS : -1,
        r < ROWS - 1 ? i + COLS : -1,
      ];
      for (const j of neighbors) {
        if (j >= 0 && featherDist[j] > d) {
          featherDist[j] = d;
          queue.push(j);
        }
      }
    }
  }

  normalizeContrast(rawArr, W * H);
  const smArr = blurGrayscale(rawArr, W, H);

  // Step 4: Sample 220x92 grid & classify regions
  onProgress(78, 'Generating ASCII character matrix...');
  const cells = [];
  const colors = [];
  const fades = [];
  const cellGrid = new Uint8Array(COLS * ROWS);

  // Precompute grid cell base luminance for local contrast detail boost
  const gridBaseLum = new Float32Array(COLS * ROWS);
  for (let r = 0; r < ROWS; r++) {
    const y0 = Math.floor(r * CH);
    const y1 = Math.min(H, Math.max(y0 + 1, Math.floor((r + 1) * CH)));
    for (let c = 0; c < COLS; c++) {
      const x0 = Math.floor(c * CW);
      const x1 = Math.min(W, Math.max(x0 + 1, Math.floor((c + 1) * CW)));
      let sum = 0, cnt = 0;
      for (let py = y0; py < y1; py++) {
        const rowOff = py * W;
        for (let px = x0; px < x1; px++) {
          sum += rawArr[rowOff + px];
          cnt++;
        }
      }
      gridBaseLum[r * COLS + c] = cnt ? sum / cnt : 0;
    }
  }

  const localMeanAt = (c, r) => {
    let sum = 0, cnt = 0;
    for (let y = r - 2; y <= r + 2; y++) {
      if (y < 0 || y >= ROWS) continue;
      for (let x = c - 4; x <= c + 4; x++) {
        if (x < 0 || x >= COLS) continue;
        const gi = y * COLS + x;
        if (bgMask[gi]) continue;
        sum += gridBaseLum[gi];
        cnt++;
      }
    }
    return cnt ? sum / cnt : gridBaseLum[r * COLS + c];
  };

  for (let r = 0; r < ROWS; r++) {
    const y0 = Math.floor(r * CH);
    const y1 = Math.min(H, Math.max(y0 + 1, Math.floor((r + 1) * CH)));
    const cy = (r + 0.5) * CH;

    for (let c = 0; c < COLS; c++) {
      // Skip masked background and trim 1-cell halo border
      if (removeBg && (bgAt(c, r) || bgAt(c - 1, r) || bgAt(c + 1, r) || bgAt(c, r - 1) || bgAt(c, r + 1))) {
        continue;
      }
      if (!removeBg && bgAt(c, r)) {
        continue;
      }

      const x0 = Math.floor(c * CW);
      const x1 = Math.min(W, Math.max(x0 + 1, Math.floor((c + 1) * CW)));
      const cx = (c + 0.5) * CW;

      let sumSm = 0;
      let sumRaw = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      const samples = [];
      for (let py = y0; py < y1; py++) {
        const rowOff = py * W;
        for (let px = x0; px < x1; px++) {
          const idx = rowOff + px;
          sumSm += smArr[idx];
          const rv = rawArr[idx];
          sumRaw += rv;
          sumR += rgbR[idx];
          sumG += rgbG[idx];
          sumB += rgbB[idx];
          samples.push(rv);
        }
      }

      const count = samples.length || 1;
      const valSm = sumSm / count;
      const valRaw = sumRaw / count;
      samples.sort((a, b) => a - b);
      const valP90 = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.9))];
      const detail = gridBaseLum[r * COLS + c] - localMeanAt(c, r);
      const rawV = Math.max(0, Math.min(255, 0.50 * valSm + 0.35 * valRaw + 0.15 * valP90 + detail * 1.6));

      let region = REGION.BODY;
      let uInt = 0;
      let vInt = 0;
      let hw = 0;
      let hs = 0;
      let hz = 0;

      if (hasFace) {
        const el = eyeLocalCoords(cx, cy, eyeL);
        const er = eyeLocalCoords(cx, cy, eyeR);

        if (el) {
          region = REGION.EYE_L;
          uInt = Math.round(el.u * 100);
          vInt = Math.round(el.v * 100);
        } else if (er) {
          region = REGION.EYE_R;
          uInt = Math.round(er.u * 100);
          vInt = Math.round(er.v * 100);
        } else if (pointInPoly(cx, cy, facePoly)) {
          region = REGION.FACE;
        } else if (
          cy > chinY + 6 &&
          Math.abs(cx - faceCx) < faceWidth * (0.78 + 1.35 * ((cy - chinY) / Math.max(40, H - chinY)))
        ) {
          region = REGION.BODY;
        } else {
          region = REGION.HAIR;
        }
      }

      // Region-specific tone shaping (matching build_portrait_data.py)
      let v;
      let threshold;
      if (region === REGION.HAIR) {
        v = Math.max(0, (rawV - 4.0) * 1.48);
        v = v > 0 ? Math.min(255, Math.pow(v / 255, 0.84) * 255) : 0;
        threshold = 10.5;
      } else if (region === REGION.EYE_L || region === REGION.EYE_R) {
        v = Math.min(255, Math.max(0, (rawV - 6.0) * 1.34));
        threshold = -1.0; // Keep all eye cells for seamless blinking/gaze
      } else {
        v = Math.min(255, Math.max(0, (rawV - 6.0) * 1.32));
        threshold = 12.0;
      }

      if (v < threshold) continue;

      if (region === REGION.HAIR && facePoly) {
        const dFace = distToPolyEdges(cx, cy, facePoly);
        const wDist = Math.min(1.0, dFace / 85.0);
        const wVert = Math.min(1.0, Math.max(0.0, (cy - crownY) / 240.0));
        hw = Math.max(0.08, Math.min(1.0, 0.25 * wDist + 0.75 * Math.pow(wDist, 0.65) * (0.38 + 0.62 * wVert)));
        if (cy > chinY) hw = Math.min(1.0, hw * 1.15);

        if (cy < crownY + 35 && Math.abs(cx - faceCx) < faceWidth * 0.9) {
          hz = 0;
          hs = Math.floor((cx - (faceCx - faceWidth)) / 32) & 7;
        } else if (cx <= faceCx) {
          hz = cy > chinY ? 3 : 1;
          const waveShift = Math.sin(cy * 0.014) * 28.0;
          hs = Math.abs(Math.floor((cx + waveShift) / 34.0)) % 10;
        } else {
          hz = cy > chinY - 20 ? 4 : 2;
          const waveShift = Math.sin(cy * 0.016 + 1.2) * 20.0;
          hs = 10 + (Math.abs(Math.floor((cx - faceCx + waveShift) / 28.0)) % 16);
        }

        // Outer edge check for stray drifting hair particles
        const outerC = cx < faceCx ? Math.max(0, c - 2) : Math.min(COLS - 1, c + 2);
        const ox0 = Math.floor(outerC * CW);
        const ox1 = Math.min(W, Math.max(ox0 + 1, Math.floor((outerC + 1) * CW)));
        let outerSum = 0;
        let outerCnt = 0;
        for (let py = y0; py < y1; py++) {
          for (let px = ox0; px < ox1; px++) {
            outerSum += smArr[py * W + px];
            outerCnt++;
          }
        }
        uInt = outerCnt > 0 && outerSum / outerCnt < 8.0 && cy > crownY * 0.6 ? 1 : 0;
      }

      const idx =
        v < 10
          ? 0
          : Math.min(ramp.length - 1, Math.max(1, Math.floor(Math.pow(v / 255, 0.9) * (ramp.length - 1))));
      const lum = Math.min(255, Math.floor(v < 10 ? 0 : 50 + v * 0.82));

      cells.push([c, r, idx, lum, region, Math.round(hw * 100), hs, hz, uInt, vInt]);
      const avgR = Math.min(255, Math.round(sumR / count));
      const avgG = Math.min(255, Math.round(sumG / count));
      const avgB = Math.min(255, Math.round(sumB / count));
      colors.push((avgR << 16) | (avgG << 8) | avgB);
      const fadeVal = smoothstep(0, FEATHER, featherDist[r * COLS + c]);
      fades.push(Math.round(fadeVal * 255));
      cellGrid[r * COLS + c] = 1;
    }
  }

  // Stretch tones across 3rd..97th percentile once cleanly (no double-compression)
  if (cells.length > 10) {
    const sortedLum = cells.map((c) => c[3]).sort((a, b) => a - b);
    const lo = sortedLum[Math.floor(sortedLum.length * 0.03)] || 0;
    const hi = sortedLum[Math.floor(sortedLum.length * 0.97)] || 255;
    const span = Math.max(1, hi - lo);
    for (let i = 0; i < cells.length; i++) {
      const n = Math.max(0, Math.min(1, (cells[i][3] - lo) / span));
      const lum = Math.round(32 + Math.pow(n, 0.85) * 223);
      cells[i][3] = lum;
      cells[i][2] = Math.max(1, Math.min(ramp.length - 1, Math.round(n * (ramp.length - 1))));
    }
  }

  // Step 4b: Flyaway hair strand detection (4x4 sub-sampling around hair silhouette)
  const wisps = [];
  if (hasFace && removeBg) {
    const SUB = 4;
    const subW = COLS * SUB;
    const subH = ROWS * SUB;
    const dark = new Uint8Array(subW * subH);
    for (let sy = 0; sy < subH; sy++) {
      const py = Math.min(H - 1, Math.floor((sy + 0.5) * (H / subH)));
      const rowOff = py * W;
      for (let sx = 0; sx < subW; sx++) {
        const px = Math.min(W - 1, Math.floor((sx + 0.5) * (W / subW)));
        const idx = rowOff + px;
        if (rgbA[idx] < 128) continue;
        const lum = 0.299 * rgbR[idx] + 0.587 * rgbG[idx] + 0.114 * rgbB[idx];
        if (lum < 204) dark[sy * subW + sx] = 1;
      }
    }

    const charAspect = CW / CH;
    for (let r = 1; r < ROWS - 1; r++) {
      for (let c = 1; c < COLS - 1; c++) {
        if (cellGrid[r * COLS + c]) continue;
        let touching = false;
        for (let y = r - 1; y <= r + 1 && !touching; y++) {
          for (let x = c - 1; x <= c + 1; x++) {
            if (cellGrid[y * COLS + x]) {
              touching = true;
              break;
            }
          }
        }
        if (touching) continue;

        let n = 0;
        for (let y = r * SUB; y < (r + 1) * SUB; y++) {
          for (let x = c * SUB; x < (c + 1) * SUB; x++) {
            if (dark[y * subW + x]) n++;
          }
        }
        const cover = n / (SUB * SUB);
        if (cover < 0.06 || cover > 0.55) continue;

        let m = 0, sxSum = 0, sySum = 0, sxx = 0, syy = 0, sxy = 0;
        for (let y = (r - 1) * SUB; y < (r + 2) * SUB; y++) {
          for (let x = (c - 1) * SUB; x < (c + 2) * SUB; x++) {
            if (x < 0 || y < 0 || x >= subW || y >= subH || !dark[y * subW + x]) continue;
            const X = x * charAspect;
            const Y = y;
            m++;
            sxSum += X;
            sySum += Y;
            sxx += X * X;
            syy += Y * Y;
            sxy += X * Y;
          }
        }
        if (m < 2) continue;
        const mx = sxSum / m;
        const my = sySum / m;
        const cxx = sxx / m - mx * mx;
        const cyy = syy / m - my * my;
        const cxy = sxy / m - mx * my;
        const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
        const spread = Math.sqrt((cxx - cyy) ** 2 + 4 * cxy * cxy) / (cxx + cyy + 1e-6);

        let ch = '~';
        if (spread > 0.35) {
          const a = ((angle % Math.PI) + Math.PI) % Math.PI;
          ch = a < Math.PI / 8 || a > (7 * Math.PI) / 8
            ? '-'
            : a < (3 * Math.PI) / 8
              ? '\\'
              : a < (5 * Math.PI) / 8
                ? '|'
                : '/';
        }

        const fadeByte = Math.round(Math.max(0.25, Math.min(0.85, cover * 2.2)) * 255);
        wisps.push([c, r, ch.charCodeAt(0), 115, fadeByte]);
        if (wisps.length >= 5000) break;
      }
      if (wisps.length >= 5000) break;
    }
  }

  onProgress(95, 'Finalizing portrait data...');

  return {
    cols: COLS,
    rows: ROWS,
    srcW: W,
    srcH: H,
    ramp,
    hasFace,
    centered: true,
    preset,
    wind,
    enableEyes,
    enableHairWind,
    enableZoom,
    faceCenter: [faceCx / W, faceCy / H],
    eyes: hasFace
      ? {
        left: { cx: eyeL.cx / W, cy: eyeL.cy / H, rx: eyeL.rx / W, ry: eyeL.ry / H },
        right: { cx: eyeR.cx / W, cy: eyeR.cy / H, rx: eyeR.rx / W, ry: eyeR.ry / H },
      }
      : null,
    cells,
    colors,
    fades,
    ...(wisps.length > 0 ? { wisps } : {}),
  };
}
