// server/telemetry.ts
// Must be imported BEFORE any other modules in server/index.ts
//
// Sends errors and traces to the Sentry-compatible envelope endpoint of the
// configured DSN (self-hosted Rustrak in P3FO deployments). When SENTRY_DSN is
// unset the SDK stays disabled and every helper is a no-op.

import * as Sentry from '@sentry/node';
import type { Express } from 'express';
import { APP_VERSION } from './version.js';
import { parseSampleRate, sentryDataCollection } from '../src/lib/telemetry-config.js';

const dsn = process.env.SENTRY_DSN?.trim();

if (dsn) {
  Sentry.init({
    dsn,
    release: process.env.SENTRY_RELEASE || `p3fo@${APP_VERSION}`,
    environment:
      process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    tracesSampleRate: parseSampleRate(process.env.SENTRY_TRACES_SAMPLE_RATE, 1),
    dataCollection: sentryDataCollection(),
  });
  console.log('[Telemetry] Sentry SDK initialized');
} else {
  console.log('[Telemetry] SENTRY_DSN not set; telemetry disabled');
}

export function setupTelemetryErrorHandler(app: Express): void {
  if (!dsn) return;
  Sentry.setupExpressErrorHandler(app);
}

export function flushTelemetry(timeoutMs = 2000): Promise<boolean> {
  if (!dsn) return Promise.resolve(true);
  return Sentry.flush(timeoutMs);
}
