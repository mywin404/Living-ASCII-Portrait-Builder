'use strict';

const express = require('express');
const path = require('path');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');

const { ensureStore, checkStoreHealth } = require('./db/store');
const { startCleanupJob } = require('./cleanup');
const { createPortraitsRouter } = require('./routes/portraits');
const { sendAlert, getAlertMetrics, installProcessAlertHandlers } = require('./alerts');

const parsedPort = parseInt(process.env.PORT || '3000', 10);
const PORT = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3000;
const CLEANUP_INTERVAL_MS = parseInt(process.env.CLEANUP_INTERVAL_MS || '60000', 10);
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const RATE_LIMIT_MAX = parseInt(process.env.RATE_LIMIT_MAX || '30', 10);
const RATE_LIMIT_BURST_MAX = parseInt(process.env.RATE_LIMIT_BURST_MAX || '5', 10);
const RATE_LIMIT_READ_MAX = parseInt(process.env.RATE_LIMIT_READ_MAX || '120', 10);
const RATE_LIMIT_UNLOCK_MAX = parseInt(process.env.RATE_LIMIT_UNLOCK_MAX || '10', 10);
const TRUST_PROXY = process.env.TRUST_PROXY !== undefined
  ? process.env.TRUST_PROXY
  : (process.env.RENDER || process.env.RAILWAY_ENVIRONMENT ? '1' : '0');

const CLIENT_DIR = path.resolve(__dirname, '..', 'client');

async function createApp() {
  await ensureStore();

  const app = express();
  app.disable('x-powered-by');
  const trustProxyRaw = String(TRUST_PROXY).trim().toLowerCase();
  const proxyHops = parseInt(trustProxyRaw, 10);
  const trustProxySetting = trustProxyRaw === 'true'
    ? 1
    : (Number.isFinite(proxyHops) && proxyHops > 0 ? proxyHops : false);
  app.set('trust proxy', trustProxySetting);

  // Security headers with CSP allowing MediaPipe Vision WASM/CDN & QR library
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: [
            "'self'",
            "'wasm-unsafe-eval'",
            'https://cdn.jsdelivr.net',
            'https://storage.googleapis.com',
          ],
          connectSrc: [
            "'self'",
            'https://cdn.jsdelivr.net',
            'https://storage.googleapis.com',
            'blob:',
          ],
          imgSrc: ["'self'", 'data:', 'blob:'],
          styleSrc: ["'self'", "'unsafe-inline'"],
          workerSrc: ["'self'", 'blob:'],
          ...(process.env.NODE_ENV === 'production' ? {} : { upgradeInsecureRequests: null }),
        },
      },
    })
  );

  app.use(
    cors({
      origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN.split(',').map((s) => s.trim()),
      methods: ['GET', 'POST'],
    })
  );

  // Portrait JSON is compact (~60-250 KB); 2 MB limit gives generous headroom
  app.use(express.json({ limit: '2mb' }));

  const uploadBurstLimiter = rateLimit({
    windowMs: 10 * 1000, // 10 seconds
    limit: Number.isFinite(RATE_LIMIT_BURST_MAX) && RATE_LIMIT_BURST_MAX > 0 ? RATE_LIMIT_BURST_MAX : 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'You are creating portraits too quickly. Please wait a few seconds.' },
  });

  const uploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: Number.isFinite(RATE_LIMIT_MAX) && RATE_LIMIT_MAX > 0 ? RATE_LIMIT_MAX : 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many portraits generated from this IP. Please try again in a few minutes.' },
  });

  const readLimiter = rateLimit({
    windowMs: 60 * 1000, // 1 minute
    limit: Number.isFinite(RATE_LIMIT_READ_MAX) && RATE_LIMIT_READ_MAX > 0 ? RATE_LIMIT_READ_MAX : 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down.' },
  });

  const unlockLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: Number.isFinite(RATE_LIMIT_UNLOCK_MAX) && RATE_LIMIT_UNLOCK_MAX > 0 ? RATE_LIMIT_UNLOCK_MAX : 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many unlock attempts. Please try again later.' },
  });

  // Healthcheck for Render / Railway & external uptime monitors
  app.get('/health', async (_req, res) => {
    try {
      await checkStoreHealth();
      const metrics = getAlertMetrics();
      return res.status(200).json({
        ok: true,
        time: Date.now(),
        uptimeSec: Math.round(process.uptime()),
        errors: metrics.totalErrors,
      });
    } catch (err) {
      await sendAlert({
        severity: 'critical',
        source: 'healthcheck',
        message: `Storage health check failed: ${err.message}`,
        error: err,
      });
      return res.status(503).json({ ok: false, error: 'Storage health check failed.' });
    }
  });

  // API & /p/:id viewer routes
  app.use(
    createPortraitsRouter({
      uploadLimiter: [uploadBurstLimiter, uploadLimiter],
      readLimiter,
      unlockLimiter,
      clientDir: CLIENT_DIR,
    })
  );

  // Serve static client assets
  app.use(express.static(CLIENT_DIR, { extensions: ['html'], dotfiles: 'deny' }));

  // Fallback for unknown routes
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'Not found.' });
    }
    return res.status(404).sendFile(path.join(CLIENT_DIR, 'viewer.html'));
  });

  // Global error handler
  app.use((err, req, res, next) => {
    if (res.headersSent) {
      return next(err);
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Generated portrait payload is too large.' });
    }
    if (err && (err.type === 'entity.parse.failed' || err.status === 400)) {
      return res.status(400).json({ error: 'Malformed JSON request body.' });
    }
    console.error('[server] Unhandled error:', err);
    void sendAlert({
      severity: 'critical',
      source: 'express.error',
      message: err?.message || 'Unhandled server error',
      error: err,
      meta: { method: req.method, path: req.originalUrl },
    });
    return res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

async function startServer() {
  installProcessAlertHandlers();
  const app = await createApp();
  startCleanupJob(CLEANUP_INTERVAL_MS);

  return app.listen(PORT, () => {
    console.log(`Portrait Builder server listening on http://localhost:${PORT}`);
  });
}

if (require.main === module) {
  startServer().catch(async (err) => {
    console.error('[server] Fatal startup error:', err);
    await sendAlert({
      severity: 'critical',
      source: 'server.startup',
      message: err?.message || 'Fatal startup error',
      error: err,
    });
    process.exit(1);
  });
}

module.exports = { createApp, startServer };
