'use strict';

const { cleanupExpired } = require('./db/store');
const { sendAlert } = require('./alerts');

function startCleanupJob(intervalMs) {
  const ms = Number.isFinite(intervalMs) && intervalMs >= 5000 ? intervalMs : 60_000;

  // Run an initial sweep on startup
  cleanupExpired()
    .then((count) => {
      if (count > 0) {
        console.log(`[cleanup] Startup sweep removed ${count} expired portrait(s).`);
      }
    })
    .catch((err) => {
      console.error('[cleanup] Startup sweep error:', err);
      void sendAlert({ severity: 'error', source: 'cleanup.startup', message: err.message, error: err });
    });

  let inFlight = false;
  const timer = setInterval(async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const count = await cleanupExpired();
      if (count > 0) {
        console.log(`[cleanup] Removed ${count} expired portrait(s).`);
      }
    } catch (err) {
      console.error('[cleanup] Interval sweep error:', err);
      void sendAlert({ severity: 'error', source: 'cleanup.interval', message: err.message, error: err });
    } finally {
      inFlight = false;
    }
  }, ms);

  // Do not keep Node process alive solely for cleanup timer
  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return timer;
}

module.exports = { startCleanupJob };
