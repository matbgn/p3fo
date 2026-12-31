// src/telemetry.ts
// Public API for frontend telemetry (Sentry SDK → self-hosted Rustrak).
//
// IMPORTANT: This module must stay LIGHTWEIGHT — it is imported synchronously
// by main.tsx, App.tsx, TaskBoard.tsx, and (transitively) collaboration.ts
// before React's first paint. The heavy @sentry/react SDK is loaded lazily
// ONLY when VITE_SENTRY_DSN is set, and even then deferred until after first
// paint via requestIdleCallback.
//
// When telemetry is disabled (the production default), every export here is a
// zero-cost no-op so the critical render path is unaffected.

/** Whether the Sentry SDK should be loaded at all. */
export const isTelemetryEnabled: boolean =
  typeof import.meta.env.VITE_SENTRY_DSN === 'string' &&
  import.meta.env.VITE_SENTRY_DSN.trim().length > 0 &&
  !(
    typeof window !== 'undefined' &&
    (window as unknown as { __P3FO_DISABLE_TELEMETRY__?: boolean })
      .__P3FO_DISABLE_TELEMETRY__ === true
  );

export const SPAN_STATUS_ERROR = 2 as const;

export interface TelemetrySpan {
  end: (timestamp?: Date | number) => void;
  setStatus: (status: { code: 0 | 1 | 2; message?: string }) => void;
  recordException: (exception: unknown) => void;
  addEvent: (name: string, attributes?: Record<string, unknown>) => void;
  setAttributes: (attrs: Record<string, unknown>) => void;
}

export interface TelemetryTracer {
  startSpan: (
    name: string,
    options?: {
      attributes?: Record<string, unknown>;
      startTime?: Date;
    },
  ) => TelemetrySpan;
}

// ── No-op stubs (used when disabled, or before the real SDK loads) ──────────

const noopSpan: TelemetrySpan = {
  end: () => {},
  setStatus: () => {},
  recordException: () => {},
  addEvent: () => {},
  setAttributes: () => {},
};

const noopTracer: TelemetryTracer = {
  startSpan: () => noopSpan,
};

// ── Live exports ────────────────────────────────────────────────────────────
// `export let` gives us live ES-module bindings so consumers (yjs-telemetry.ts)
// pick up the real tracer once the SDK finishes loading.

export let tracer: TelemetryTracer = noopTracer;
export let provider: unknown = null;

// The real profiler callback, swapped in once the SDK loads.
let realProfilerCallback:
  | ((
      id: string,
      phase: 'mount' | 'update',
      actualDuration: number,
      baseDuration: number,
      startTime: number,
      commitTime: number,
    ) => void)
  | null = null;

/**
 * React Profiler callback — no-op when telemetry is disabled or before the
 * SDK has finished loading. Usage:
 *   <Profiler id="MyComponent" onRender={telemetryProfilerCallback}>
 */
export function telemetryProfilerCallback(
  id: string,
  phase: 'mount' | 'update',
  actualDuration: number,
  baseDuration: number,
  startTime: number,
  commitTime: number,
): void {
  if (actualDuration < 16) return; // skip renders faster than 1 frame at 60fps
  if (realProfilerCallback) {
    realProfilerCallback(id, phase, actualDuration, baseDuration, startTime, commitTime);
  }
}

// ── Lazy SDK initialisation ─────────────────────────────────────────────────

if (isTelemetryEnabled && typeof window !== 'undefined') {
  const loadTelemetry = () => {
    import('./sentry-init')
      .then((mod) => {
        tracer = mod.tracer;
        provider = mod.provider;
        realProfilerCallback = mod.telemetryProfilerCallback;
      })
      .catch((err) => {
        console.warn('[Telemetry] Failed to load Sentry SDK:', err);
      });
  };

  // Defer until the browser is idle so first paint is never blocked.
  if ('requestIdleCallback' in window) {
    (window as unknown as { requestIdleCallback: (cb: () => void) => void }).requestIdleCallback(loadTelemetry);
  } else {
    setTimeout(loadTelemetry, 2000);
  }
}
