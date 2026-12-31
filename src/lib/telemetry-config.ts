// Shared Sentry configuration helpers for the browser and server runtimes.
// Keeping these in one place prevents the privacy opt-outs and sample-rate
// parsing from drifting between `src/sentry-init.ts` and `server/telemetry.ts`.

export function parseSampleRate(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const rate = Number(value);
  return Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : fallback;
}

/**
 * Privacy-preserving data collection defaults: collect only structural error
 * and trace metadata, never user info, cookies, headers, bodies or prompts.
 */
export function sentryDataCollection() {
  return {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    frameContextLines: 0,
  };
}
