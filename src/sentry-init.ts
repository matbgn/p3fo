// src/sentry-init.ts
// Heavy Sentry SDK initialisation — loaded lazily from telemetry.ts
// ONLY when VITE_SENTRY_DSN is set and after first paint.
//
// Events are sent to the Sentry-compatible envelope endpoint of the
// configured DSN (self-hosted Rustrak in P3FO deployments).

import * as Sentry from '@sentry/react';
import type { TelemetrySpan, TelemetryTracer } from './telemetry';
import { parseSampleRate, sentryDataCollection } from './lib/telemetry-config';

declare const __APP_VERSION__: string;

Sentry.init({
  dsn: import.meta.env.VITE_SENTRY_DSN,
  release: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0',
  environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
  tracesSampleRate: parseSampleRate(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE, 1),
  dataCollection: sentryDataCollection(),
  integrations: [Sentry.browserTracingIntegration()],
  tracePropagationTargets: ['localhost', /^\//],
});

console.log('[Telemetry] Sentry SDK initialized (lazy)');

type SpanAttributes = NonNullable<
  Parameters<typeof Sentry.startSpanManual>[0]['attributes']
>;

function wrapSpan(span: Sentry.Span): TelemetrySpan {
  return {
    end: (timestamp) => span.end(timestamp),
    setStatus: (status) => span.setStatus(status),
    recordException: (exception) => span.recordException(exception),
    addEvent: (name, attributes) => {
      span.addEvent(name, attributes as SpanAttributes | undefined);
    },
    setAttributes: (attrs) => {
      span.setAttributes(attrs as SpanAttributes);
    },
  };
}

export const tracer: TelemetryTracer = {
  startSpan(name, options) {
    return Sentry.startSpanManual(
      {
        name,
        attributes: options?.attributes as SpanAttributes | undefined,
        startTime: options?.startTime,
      },
      (span) => wrapSpan(span),
    );
  },
};

export const provider = Sentry;

/** React Profiler callback — converts each component render into a span. */
export function telemetryProfilerCallback(
  id: string,
  phase: 'mount' | 'update',
  actualDuration: number,
  baseDuration: number,
  startTime: number,
  commitTime: number,
): void {
  if (actualDuration < 16) return; // skip renders faster than 1 frame at 60fps

  // React Profiler startTime / commitTime are DOMHighResTimeStamps
  // (ms since navigation start). Convert to real wall-clock timestamps.
  const timeOrigin =
    typeof performance !== 'undefined'
      ? performance.timeOrigin || Date.now() - performance.now()
      : Date.now();
  const wallStart = new Date(timeOrigin + startTime);
  const wallEnd = new Date(timeOrigin + commitTime);

  tracer
    .startSpan(`react.render: ${id}`, {
      attributes: {
        'react.phase': phase,
        'react.actual_duration_ms': actualDuration,
        'react.base_duration_ms': baseDuration,
        'react.start_time': startTime,
        'react.commit_time': commitTime,
        'react.render_overhead_ms': Math.max(0, baseDuration - actualDuration),
      },
      startTime: wallStart,
    })
    .end(wallEnd);
}

/** ── LongTask Observer ────────────────────────────────────────────────────── */
if (typeof window !== 'undefined' && 'PerformanceObserver' in window) {
  try {
    const ltOrigin =
      typeof performance !== 'undefined'
        ? performance.timeOrigin || Date.now() - performance.now()
        : Date.now();
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const wallMs = ltOrigin + entry.startTime;
        tracer
          .startSpan('browser.long_task', {
            attributes: {
              'longtask.duration': entry.duration,
              'longtask.start_time': entry.startTime,
            },
            startTime: new Date(wallMs),
          })
          .end(new Date(wallMs + entry.duration));
      }
    });
    // Fallback to first-available entryType
    const entryTypes = ['longtask'] as const;
    const supported = PerformanceObserver.supportedEntryTypes ?? [];
    const type = entryTypes.find((t) => supported.includes(t));
    if (type) {
      observer.observe({ entryTypes: [type], buffered: true });
      console.log('[Telemetry] LongTask observer attached');
    }
  } catch (e) {
    console.warn('[Telemetry] Failed to attach LongTask observer:', e);
  }
}
