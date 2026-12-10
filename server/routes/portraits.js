'use strict';

const express = require('express');
const path = require('path');
const { createPortrait, getPortrait, burnPortrait, verifyPasscode } = require('../db/store');

const MIN_EXPIRY_SECONDS = 5 * 60;          // 5 minutes
const MAX_EXPIRY_SECONDS = 7 * 24 * 60 * 60; // 7 days
const MAX_CELLS = 30_000;
const MAX_WISPS = 5_000;
const MAX_PASSCODE_LEN = 64;
const ALLOWED_PRESETS = new Set(['silver', 'color', 'amber']);
const ALLOWED_FEATURE_KEYS = new Set(['eyes', 'hairWind', 'zoom', 'glow', 'grain', 'backdrop']);

const UNIT_MULTIPLIERS = {
  minutes: 60,
  minute: 60,
  hours: 3600,
  hour: 3600,
  days: 86400,
  day: 86400,
};

function sanitizeTitle(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, 80);
}

function parseExpirySeconds(body) {
  if (body && typeof body.expirySeconds === 'number' && Number.isFinite(body.expirySeconds)) {
    const secs = Math.round(body.expirySeconds);
    if (secs < MIN_EXPIRY_SECONDS || secs > MAX_EXPIRY_SECONDS) {
      return { error: `Expiry must be between 5 minutes and 7 days.` };
    }
    return { seconds: secs };
  }

  if (body && body.expiry && typeof body.expiry === 'object') {
    const val = Number(body.expiry.value);
    const unit = String(body.expiry.unit || '').toLowerCase();
    const mult = Object.hasOwn(UNIT_MULTIPLIERS, unit) ? UNIT_MULTIPLIERS[unit] : null;
    if (!Number.isFinite(val) || val <= 0 || !mult) {
      return { error: 'Invalid custom expiry value or unit.' };
    }
    const secs = Math.round(val * mult);
    if (secs < MIN_EXPIRY_SECONDS || secs > MAX_EXPIRY_SECONDS) {
      return { error: 'Expiry must be between 5 minutes and 7 days.' };
    }
    return { seconds: secs };
  }

  return { error: 'Expiry duration is required.' };
}

function validatePortraitData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return 'Missing or invalid portraitData object.';
  }
  const { cols, rows, srcW, srcH, ramp, cells } = data;

  if (!Number.isInteger(cols) || cols < 20 || cols > 300) {
    return 'Invalid cols dimension.';
  }
  if (!Number.isInteger(rows) || rows < 20 || rows > 200) {
    return 'Invalid rows dimension.';
  }
  if (typeof srcW !== 'number' || !Number.isFinite(srcW) || srcW < 100 || srcW > 2048) {
    return 'Invalid srcW dimension.';
  }
  if (typeof srcH !== 'number' || !Number.isFinite(srcH) || srcH < 100 || srcH > 2048) {
    return 'Invalid srcH dimension.';
  }
  if (typeof ramp !== 'string' || ramp.length < 2 || ramp.length > 128) {
    return 'Invalid ASCII ramp.';
  }
  if (!Array.isArray(cells) || cells.length === 0 || cells.length > MAX_CELLS) {
    return `Cells array must contain between 1 and ${MAX_CELLS} entries.`;
  }

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (!Array.isArray(cell) || cell.length !== 10) {
      return `Invalid cell format at index ${i}.`;
    }
    for (let j = 0; j < 10; j++) {
      if (typeof cell[j] !== 'number' || !Number.isFinite(cell[j])) {
        return `Non-numeric cell value at index ${i}.`;
      }
    }
    const [col, row, charIdx, lum, region] = cell;
    if (!Number.isInteger(col) || col < 0 || col >= cols) {
      return `Cell col out of bounds at index ${i}.`;
    }
    if (!Number.isInteger(row) || row < 0 || row >= rows) {
      return `Cell row out of bounds at index ${i}.`;
    }
    if (!Number.isInteger(charIdx) || charIdx < 0 || charIdx >= ramp.length) {
      return `Cell charIdx out of bounds at index ${i}.`;
    }
    if (lum < 0 || lum > 255) {
      return `Cell luminance out of bounds at index ${i}.`;
    }
    if (!Number.isInteger(region) || region < 1 || region > 7) {
      return `Cell region out of bounds at index ${i}.`;
    }
  }

  if (data.preset !== undefined && !ALLOWED_PRESETS.has(data.preset)) {
    return 'Invalid style preset.';
  }

  if (data.colors !== undefined) {
    if (!Array.isArray(data.colors) || data.colors.length !== cells.length) {
      return 'Colors array must match cells length.';
    }
    for (let i = 0; i < data.colors.length; i++) {
      const c = data.colors[i];
      if (!Number.isInteger(c) || c < 0 || c > 0xffffff) {
        return `Invalid color value at index ${i}.`;
      }
    }
  }

  if (data.fades !== undefined) {
    if (!Array.isArray(data.fades) || data.fades.length !== cells.length) {
      return 'Fades array must match cells length.';
    }
    for (let i = 0; i < data.fades.length; i++) {
      const f = data.fades[i];
      if (!Number.isInteger(f) || f < 0 || f > 255) {
        return `Invalid fade value at index ${i}.`;
      }
    }
  }

  if (data.wisps !== undefined) {
    if (!Array.isArray(data.wisps) || data.wisps.length > MAX_WISPS) {
      return `Wisps array must contain at most ${MAX_WISPS} entries.`;
    }
    for (let i = 0; i < data.wisps.length; i++) {
      const w = data.wisps[i];
      if (!Array.isArray(w) || w.length !== 5) {
        return `Invalid wisp format at index ${i}.`;
      }
      const [col, row, charCode, lum, fade] = w;
      if (!Number.isInteger(col) || col < 0 || col >= cols || !Number.isInteger(row) || row < 0 || row >= rows) {
        return `Wisp coordinates out of bounds at index ${i}.`;
      }
      if (!Number.isInteger(charCode) || charCode < 33 || charCode > 126) {
        return `Invalid wisp charCode at index ${i}.`;
      }
      if (typeof lum !== 'number' || !Number.isFinite(lum) || lum < 0 || lum > 255) {
        return `Invalid wisp luminance at index ${i}.`;
      }
      if (!Number.isInteger(fade) || fade < 0 || fade > 255) {
        return `Invalid wisp fade at index ${i}.`;
      }
    }
  }

  if (data.wind !== undefined) {
    if (
      !data.wind ||
      typeof data.wind !== 'object' ||
      Array.isArray(data.wind) ||
      typeof data.wind.x !== 'number' ||
      !Number.isFinite(data.wind.x) ||
      data.wind.x < -2 ||
      data.wind.x > 2 ||
      typeof data.wind.y !== 'number' ||
      !Number.isFinite(data.wind.y) ||
      data.wind.y < -2 ||
      data.wind.y > 2
    ) {
      return 'Invalid wind vector.';
    }
  }

  if (data.faceCenter !== undefined) {
    if (
      !Array.isArray(data.faceCenter) ||
      data.faceCenter.length !== 2 ||
      typeof data.faceCenter[0] !== 'number' ||
      !Number.isFinite(data.faceCenter[0]) ||
      data.faceCenter[0] < 0 ||
      data.faceCenter[0] > 1 ||
      typeof data.faceCenter[1] !== 'number' ||
      !Number.isFinite(data.faceCenter[1]) ||
      data.faceCenter[1] < 0 ||
      data.faceCenter[1] > 1
    ) {
      return 'Invalid faceCenter coordinates.';
    }
  }

  if (data.eyes !== undefined && data.eyes !== null) {
    if (typeof data.eyes !== 'object' || Array.isArray(data.eyes)) {
      return 'Invalid eyes object.';
    }
    for (const side of ['left', 'right']) {
      const eye = data.eyes[side];
      if (!eye || typeof eye !== 'object' || Array.isArray(eye)) {
        return `Invalid ${side} eye object.`;
      }
      for (const prop of ['cx', 'cy', 'rx', 'ry']) {
        const v = eye[prop];
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) {
          return `Invalid ${side} eye ${prop} value.`;
        }
      }
    }
  }

  if (data.features !== undefined) {
    if (!data.features || typeof data.features !== 'object' || Array.isArray(data.features)) {
      return 'Invalid features object.';
    }
    for (const [key, val] of Object.entries(data.features)) {
      if (!ALLOWED_FEATURE_KEYS.has(key) || typeof val !== 'boolean') {
        return `Invalid feature flag: ${key}.`;
      }
    }
  }

  return null;
}

function finiteOr(val, fallback) {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function createPortraitsRouter({ uploadLimiter, readLimiter, unlockLimiter, clientDir }) {
  const router = express.Router();
  const viewerHtmlPath = path.join(clientDir, 'viewer.html');
  const uploadMiddlewares = Array.isArray(uploadLimiter) ? uploadLimiter : [uploadLimiter];
  const readMiddlewares = readLimiter ? (Array.isArray(readLimiter) ? readLimiter : [readLimiter]) : [];
  const unlockMiddlewares = unlockLimiter ? (Array.isArray(unlockLimiter) ? unlockLimiter : [unlockLimiter]) : [];

  // POST /api/portraits - store generated ASCII portrait data (never original photo)
  router.post('/api/portraits', ...uploadMiddlewares, async (req, res, next) => {
    try {
      const expiryParsed = parseExpirySeconds(req.body);
      if (expiryParsed.error) {
        return res.status(400).json({ error: expiryParsed.error });
      }

      const validationError = validatePortraitData(req.body?.portraitData);
      if (validationError) {
        return res.status(400).json({ error: validationError });
      }

      let passcode = '';
      if (req.body?.passcode !== undefined && req.body.passcode !== null) {
        if (typeof req.body.passcode !== 'string') {
          return res.status(400).json({ error: 'Invalid passcode format.' });
        }
        passcode = req.body.passcode.trim();
        if (passcode.length > MAX_PASSCODE_LEN) {
          return res.status(400).json({ error: `Passcode must be at most ${MAX_PASSCODE_LEN} characters.` });
        }
      }

      if (req.body?.burnAfterView !== undefined && typeof req.body.burnAfterView !== 'boolean') {
        return res.status(400).json({ error: 'Invalid burnAfterView flag.' });
      }
      const burnAfterView = Boolean(req.body?.burnAfterView);

      const title = sanitizeTitle(req.body?.title);
      const expiresAt = Date.now() + expiryParsed.seconds * 1000;

      // Whitelist only expected portraitData fields to avoid storing arbitrary blobs
      const src = req.body.portraitData;
      const cleanPortraitData = {
        cols: src.cols,
        rows: src.rows,
        srcW: src.srcW,
        srcH: src.srcH,
        ramp: src.ramp,
        hasFace: Boolean(src.hasFace),
        centered: Boolean(src.centered),
        preset: ALLOWED_PRESETS.has(src.preset) ? src.preset : 'silver',
        faceCenter: Array.isArray(src.faceCenter) && src.faceCenter.length === 2
          ? [finiteOr(src.faceCenter[0], 0.5), finiteOr(src.faceCenter[1], 0.42)]
          : [0.5, 0.42],
        eyes: src.eyes && src.eyes.left && src.eyes.right
          ? {
            left: {
              cx: finiteOr(src.eyes.left.cx, 0.44),
              cy: finiteOr(src.eyes.left.cy, 0.38),
              rx: finiteOr(src.eyes.left.rx, 0.03),
              ry: finiteOr(src.eyes.left.ry, 0.02),
            },
            right: {
              cx: finiteOr(src.eyes.right.cx, 0.56),
              cy: finiteOr(src.eyes.right.cy, 0.38),
              rx: finiteOr(src.eyes.right.rx, 0.03),
              ry: finiteOr(src.eyes.right.ry, 0.02),
            },
          }
          : null,
        cells: src.cells,
        ...(Array.isArray(src.colors) ? { colors: src.colors } : {}),
        ...(Array.isArray(src.fades) ? { fades: src.fades } : {}),
        ...(Array.isArray(src.wisps) ? { wisps: src.wisps } : {}),
        ...(src.wind ? { wind: { x: src.wind.x, y: src.wind.y } } : {}),
        ...(typeof src.enableEyes === 'boolean' ? { enableEyes: src.enableEyes } : {}),
        ...(typeof src.enableHairWind === 'boolean' ? { enableHairWind: src.enableHairWind } : {}),
        ...(typeof src.enableZoom === 'boolean' ? { enableZoom: src.enableZoom } : {}),
        ...(src.features
          ? {
            features: Object.fromEntries(
              Object.entries(src.features).filter(([k, v]) => ALLOWED_FEATURE_KEYS.has(k) && typeof v === 'boolean')
            ),
          }
          : {}),
      };

      const { id, createdAt } = await createPortrait({
        portraitData: cleanPortraitData,
        expiresAt,
        title,
        passcode: passcode || undefined,
        burnAfterView,
      });

      const url = `/p/${id}`;
      return res.status(201).json({
        id,
        url,
        createdAt,
        expiresAt,
        serverNow: Date.now(),
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/portraits/:id - return portrait JSON or 410 / 404
  router.get('/api/portraits/:id', ...readMiddlewares, async (req, res, next) => {
    try {
      const result = await getPortrait(req.params.id);
      if (result.status === 'expired') {
        return res.status(410).json({
          error: 'This portrait has expired.',
          expired: true,
          expiresAt: result.expiresAt,
        });
      }
      if (result.status === 'not_found') {
        return res.status(404).json({
          error: 'Portrait not found.',
          expired: false,
        });
      }

      const { id, title, createdAt, expiresAt, portraitData, passcodeHash, burnAfterView } = result.record;
      res.set('Cache-Control', 'no-store');
      if (passcodeHash || burnAfterView) {
        return res.status(200).json({
          id,
          title,
          createdAt,
          expiresAt,
          serverNow: Date.now(),
          locked: Boolean(passcodeHash),
          burnAfterView: Boolean(burnAfterView),
          ...(burnAfterView && !passcodeHash ? { requiresReveal: true } : {}),
        });
      }
      return res.status(200).json({
        id,
        title,
        createdAt,
        expiresAt,
        serverNow: Date.now(),
        burnAfterView: false,
        portraitData,
      });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/portraits/:id/unlock - verify passcode and return portraitData
  router.post('/api/portraits/:id/unlock', ...unlockMiddlewares, async (req, res, next) => {
    try {
      const result = await getPortrait(req.params.id);
      if (result.status === 'expired') {
        return res.status(410).json({
          error: 'This portrait has expired.',
          expired: true,
          expiresAt: result.expiresAt,
        });
      }
      if (result.status === 'not_found') {
        return res.status(404).json({
          error: 'Portrait not found.',
          expired: false,
        });
      }

      const { id, title, createdAt, expiresAt, portraitData, passcodeHash, passcodeSalt, burnAfterView } = result.record;
      res.set('Cache-Control', 'no-store');
      if (passcodeHash) {
        const candidate = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
        const ok = candidate.length > 0 && (await verifyPasscode(candidate, passcodeSalt, passcodeHash));
        if (!ok) {
          return res.status(401).json({ error: 'Incorrect passcode.' });
        }
      }
      if (burnAfterView) {
        await burnPortrait(id, expiresAt);
      }
      return res.status(200).json({
        id,
        title,
        createdAt,
        expiresAt,
        serverNow: Date.now(),
        burnAfterView: Boolean(burnAfterView),
        portraitData,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /p/:id - serve viewer page with proper 200 / 410 / 404 HTTP status
  router.get('/p/:id', ...readMiddlewares, async (req, res, next) => {
    try {
      const result = await getPortrait(req.params.id);
      if (result.status === 'expired') {
        res.status(410);
      } else if (result.status === 'not_found') {
        res.status(404);
      } else {
        res.status(200);
      }
      return res.sendFile(viewerHtmlPath);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { createPortraitsRouter };
