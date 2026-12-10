'use strict';

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'));
const EXPIRED_INDEX_PATH = path.join(DATA_DIR, '_expired.json');
const ID_REGEX = /^[A-Za-z0-9_-]{8,12}$/;

// In-memory cache of expired IDs -> expiredAt timestamp so 410 Gone persists after file deletion
let expiredMap = new Map();
// In-memory index of active IDs -> expiresAt so cleanupExpired() avoids O(N) disk reads every interval
let activeExpiryMap = new Map();
let initialized = false;
let initPromise = null;
let persistQueue = Promise.resolve();

async function ensureStore() {
  if (initialized) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    try {
      const raw = await fs.readFile(EXPIRED_INDEX_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000; // retain 410 tombstones for 30 days
        for (const [id, ts] of Object.entries(parsed)) {
          if (typeof ts === 'number' && ts > cutoff) {
            expiredMap.set(id, ts);
          }
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.warn('[store] Could not read expired index, starting fresh:', err.message);
      }
    }

    // One-time startup scan to populate activeExpiryMap and purge any already-expired files
    const now = Date.now();
    let dirtyIndex = false;
    const entries = await fs.readdir(DATA_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('_')) {
        continue;
      }
      const id = entry.name.slice(0, -5);
      if (!isValidId(id)) continue;

      const fullPath = path.join(DATA_DIR, entry.name);
      try {
        const raw = await fs.readFile(fullPath, 'utf8');
        const record = JSON.parse(raw);
        if (!record || typeof record.expiresAt !== 'number' || now >= record.expiresAt) {
          expiredMap.set(id, record?.expiresAt || now);
          await fs.unlink(fullPath).catch(() => {});
          dirtyIndex = true;
        } else {
          activeExpiryMap.set(id, record.expiresAt);
        }
      } catch (err) {
        if (err.code !== 'ENOENT') {
          console.warn(`[store] Error indexing ${entry.name}:`, err.message);
        }
      }
    }
    if (dirtyIndex) {
      await persistExpiredIndex().catch((err) => {
        console.warn('[store] Failed to persist expired index during startup:', err.message);
      });
    }

    initialized = true;
  })();

  try {
    await initPromise;
  } catch (err) {
    initPromise = null;
    throw err;
  }
}

function persistExpiredIndex() {
  // Serialize index writes so concurrent expirations never race on the same temp file
  const next = persistQueue.catch(() => {}).then(async () => {
    const obj = Object.fromEntries(expiredMap.entries());
    const tmpPath = `${EXPIRED_INDEX_PATH}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmpPath, JSON.stringify(obj), 'utf8');
      await fs.rename(tmpPath, EXPIRED_INDEX_PATH);
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {});
      throw err;
    }
  });
  persistQueue = next;
  return next;
}

function generateShortId() {
  // 7 random bytes -> 9-10 URL-safe base64url chars (unguessable 56-bit ID)
  return crypto.randomBytes(7).toString('base64url');
}

function isValidId(id) {
  return typeof id === 'string' && id !== '_expired' && ID_REGEX.test(id);
}

function portraitFilePath(id) {
  return path.join(DATA_DIR, `${id}.json`);
}

function hashPasscode(passcode) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(passcode, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve({ passcodeSalt: salt, passcodeHash: derivedKey.toString('hex') });
    });
  });
}

function verifyPasscode(passcode, salt, expectedHashHex) {
  return new Promise((resolve, reject) => {
    if (typeof passcode !== 'string' || typeof salt !== 'string' || typeof expectedHashHex !== 'string') {
      return resolve(false);
    }
    crypto.scrypt(passcode, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      const expected = Buffer.from(expectedHashHex, 'hex');
      if (derivedKey.length !== expected.length) return resolve(false);
      resolve(crypto.timingSafeEqual(derivedKey, expected));
    });
  });
}

async function createPortrait({ portraitData, expiresAt, title, passcode, burnAfterView = false }) {
  await ensureStore();

  let id = generateShortId();
  // Guard against extremely rare collision
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.access(portraitFilePath(id));
      id = generateShortId();
    } catch {
      break;
    }
  }

  const createdAt = Date.now();
  const passcodeCreds = passcode ? await hashPasscode(passcode) : {};
  const record = {
    id,
    title: title || '',
    createdAt,
    expiresAt,
    burnAfterView: Boolean(burnAfterView),
    ...passcodeCreds,
    portraitData,
  };

  const targetPath = portraitFilePath(id);
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmpPath, JSON.stringify(record), 'utf8');
    await fs.rename(tmpPath, targetPath);
    activeExpiryMap.set(id, expiresAt);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }

  return { id, createdAt, expiresAt };
}

/**
 * Looks up a portrait by ID and enforces server-side expiry.
 * Returns:
 *  - { status: 'active', record }
 *  - { status: 'expired', expiresAt }
 *  - { status: 'not_found' }
 */
async function getPortrait(id) {
  await ensureStore();
  if (!isValidId(id)) {
    return { status: 'not_found' };
  }

  if (expiredMap.has(id)) {
    return { status: 'expired', expiresAt: expiredMap.get(id) };
  }

  const filePath = portraitFilePath(id);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const record = JSON.parse(raw);
    if (!record || typeof record.expiresAt !== 'number') {
      return { status: 'not_found' };
    }
    if (Date.now() >= record.expiresAt) {
      await markExpiredAndDelete(id, record.expiresAt);
      return { status: 'expired', expiresAt: record.expiresAt };
    }
    activeExpiryMap.set(id, record.expiresAt);
    return { status: 'active', record };
  } catch (err) {
    if (err.code === 'ENOENT') {
      if (expiredMap.has(id)) {
        return { status: 'expired', expiresAt: expiredMap.get(id) };
      }
      return { status: 'not_found' };
    }
    if (err instanceof SyntaxError) {
      console.warn(`[store] Corrupted portrait file ${id}:`, err.message);
      return { status: 'not_found' };
    }
    throw err;
  }
}

async function markExpiredAndDelete(id, expiresAt) {
  activeExpiryMap.delete(id);
  expiredMap.set(id, expiresAt);
  try {
    await fs.unlink(portraitFilePath(id));
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.warn(`[store] Failed to unlink expired file ${id}:`, err.message);
    }
  }
  await persistExpiredIndex().catch((err) => {
    console.warn('[store] Failed to persist expired index:', err.message);
  });
}

async function cleanupExpired() {
  await ensureStore();
  const now = Date.now();
  let deletedCount = 0;
  let dirtyIndex = false;

  for (const [id, expiresAt] of activeExpiryMap.entries()) {
    if (now >= expiresAt) {
      activeExpiryMap.delete(id);
      expiredMap.set(id, expiresAt);
      try {
        await fs.unlink(portraitFilePath(id));
        deletedCount++;
      } catch (err) {
        if (err.code !== 'ENOENT') {
          console.warn(`[cleanup] Error unlinking ${id}.json:`, err.message);
        }
      }
      dirtyIndex = true;
    }
  }

  // Prune expired tombstones older than 30 days
  const cutoff = now - 30 * 24 * 60 * 60 * 1000;
  for (const [id, ts] of expiredMap.entries()) {
    if (ts < cutoff) {
      expiredMap.delete(id);
      dirtyIndex = true;
    }
  }

  if (dirtyIndex) {
    await persistExpiredIndex().catch((err) => {
      console.warn('[cleanup] Failed to persist expired index:', err.message);
    });
  }

  return deletedCount;
}

async function checkStoreHealth() {
  await ensureStore();
  const probePath = path.join(DATA_DIR, `.health-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    await fs.writeFile(probePath, 'ok', 'utf8');
    await fs.unlink(probePath);
  } catch (err) {
    await fs.unlink(probePath).catch(() => {});
    throw err;
  }
  return { ok: true, dataDir: DATA_DIR };
}

module.exports = {
  ensureStore,
  createPortrait,
  getPortrait,
  burnPortrait: markExpiredAndDelete,
  verifyPasscode,
  cleanupExpired,
  checkStoreHealth,
};
