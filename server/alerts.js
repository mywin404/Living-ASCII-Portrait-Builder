'use strict';

const DEFAULT_COOLDOWN_MS = 60_000;
const MAX_ALERT_KEYS = 500;
const lastAlertByKey = new Map();
const listeners = new Set();

let totalErrors = 0;
let lastErrorInfo = null;
let processHandlersInstalled = false;

function getCooldownMs() {
  const parsed = parseInt(process.env.ALERT_COOLDOWN_MS || String(DEFAULT_COOLDOWN_MS), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_COOLDOWN_MS;
}

function registerAlertListener(fn) {
  if (typeof fn !== 'function') return () => {};
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function getAlertMetrics() {
  return {
    totalErrors,
    lastError: lastErrorInfo,
  };
}

function resetAlertState() {
  lastAlertByKey.clear();
  totalErrors = 0;
  lastErrorInfo = null;
}

async function sendAlert({ severity = 'critical', source = 'server', message, error, meta } = {}) {
  const timestamp = new Date().toISOString();
  const errorMessage = error instanceof Error ? error.message : (error ? String(error) : undefined);
  const stack = error instanceof Error ? error.stack : undefined;

  totalErrors += 1;
  lastErrorInfo = {
    timestamp,
    severity,
    source,
    message: message || errorMessage || 'Unknown error',
  };

  const payload = {
    timestamp,
    severity,
    source,
    message: lastErrorInfo.message,
    ...(errorMessage && errorMessage !== lastErrorInfo.message ? { error: errorMessage } : {}),
    ...(meta ? { meta } : {}),
    ...(stack ? { stack } : {}),
  };

  // Emit to in-process listeners immediately (useful for tests & custom hooks)
  for (const fn of listeners) {
    try {
      fn(payload);
    } catch {
      // Never let a listener throw
    }
  }

  const dedupeKey = `${source}:${lastErrorInfo.message}`;
  const now = Date.now();
  const cooldownMs = getCooldownMs();
  const lastSent = lastAlertByKey.get(dedupeKey) || 0;
  if (cooldownMs > 0 && now - lastSent < cooldownMs) {
    return { sent: false, throttled: true, payload };
  }
  if (lastAlertByKey.has(dedupeKey)) {
    lastAlertByKey.delete(dedupeKey);
  } else if (lastAlertByKey.size >= MAX_ALERT_KEYS) {
    for (const [key, ts] of lastAlertByKey.entries()) {
      if (cooldownMs <= 0 || now - ts >= cooldownMs) {
        lastAlertByKey.delete(key);
      }
    }
    while (lastAlertByKey.size >= MAX_ALERT_KEYS) {
      const oldestKey = lastAlertByKey.keys().next().value;
      if (oldestKey === undefined) break;
      lastAlertByKey.delete(oldestKey);
    }
  }
  lastAlertByKey.set(dedupeKey, now);

  // Structured stderr log for log-based monitors (Render, Railway, CloudWatch, etc.)
  console.error('[ALERT]', JSON.stringify(payload));

  const webhookUrl = process.env.ALERT_WEBHOOK_URL;
  if (webhookUrl) {
    try {
      const body = {
        text: `[${severity.toUpperCase()}] ${source}: ${lastErrorInfo.message}`,
        content: `[${severity.toUpperCase()}] ${source}: ${lastErrorInfo.message}`,
        ...payload,
      };
      await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
      });
    } catch (webhookErr) {
      console.error('[ALERT] Failed to deliver webhook:', webhookErr.message);
    }
  }

  return { sent: true, throttled: false, payload };
}

function installProcessAlertHandlers() {
  if (processHandlersInstalled) return;
  processHandlersInstalled = true;

  process.on('uncaughtException', (err) => {
    void sendAlert({
      severity: 'critical',
      source: 'process.uncaughtException',
      message: err?.message || 'Uncaught exception',
      error: err,
    });
  });

  process.on('unhandledRejection', (reason) => {
    void sendAlert({
      severity: 'critical',
      source: 'process.unhandledRejection',
      message: reason instanceof Error ? reason.message : String(reason),
      error: reason instanceof Error ? reason : undefined,
    });
  });
}

module.exports = {
  sendAlert,
  registerAlertListener,
  getAlertMetrics,
  resetAlertState,
  installProcessAlertHandlers,
};
