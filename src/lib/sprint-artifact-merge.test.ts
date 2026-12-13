import { describe, expect, it } from 'vitest';
import {
  applyStoredSprintArtifacts,
  collectSprintArtifacts,
  mergeServerOwnedSprintArtifacts,
} from '../../server/db/sprint-artifact-merge';
import type { SprintEntity, SprintStateEntity } from './sprint-types';

const metrics = (overrides: Partial<SprintEntity['drivingMetrics']> = {}) =>
  ({
    capturedAt: '2026-01-01T00:00:00.000Z',
    speed: 3.2,
    speedGoal: 2,
    quality: 5,
    qualityGoal: 10,
    effectiveness: 72,
    effectivenessGoal: 70,
    impact: 61,
    impactGoal: 60,
    who5: 55,
    who5Count: 4,
    source: 'close',
    ...overrides,
  }) as SprintEntity['drivingMetrics'];

const sprint = (overrides: Partial<SprintEntity>): SprintEntity =>
  ({
    id: 's1',
    status: 'closed',
    ...overrides,
  }) as SprintEntity;

const state = (sprints: SprintEntity[]): SprintStateEntity =>
  ({ sprints, updatedAt: '2026-01-01T00:00:00.000Z' }) as SprintStateEntity;

describe('mergeServerOwnedSprintArtifacts', () => {
  it('keeps stored driving metrics and snapshot when the incoming copy omits them', () => {
    const stored = state([sprint({ drivingMetrics: metrics(), snapshot: { marker: 'stored' } as never })]);
    const incoming = state([sprint({})]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, stored);
    expect(merged.sprints[0].drivingMetrics).toEqual(metrics());
    expect(merged.sprints[0].snapshot).toEqual({ marker: 'stored' });
  });

  it('does not let a redacted effectiveness overwrite the stored value', () => {
    const stored = state([sprint({ drivingMetrics: metrics({ effectiveness: 72 }) })]);
    const incoming = state([sprint({ drivingMetrics: metrics({ effectiveness: null }) })]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, stored);
    expect(merged.sprints[0].drivingMetrics?.effectiveness).toBe(72);
  });

  it('never adopts a client-supplied WHO-5 (the recorded value is server-owned)', () => {
    const stored = state([sprint({ drivingMetrics: metrics({ who5: 55, who5Count: 4 }) })]);
    const incoming = state([sprint({ drivingMetrics: metrics({ who5: 61.5, who5Count: 6 }) })]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, stored);
    expect(merged.sprints[0].drivingMetrics?.who5).toBe(55);
    expect(merged.sprints[0].drivingMetrics?.who5Count).toBe(4);
    // Other server-computed fields stay authoritative.
    expect(merged.sprints[0].drivingMetrics?.speed).toBe(3.2);
  });

  it('ignores a non-numeric WHO-5 a client tries to inject', () => {
    const stored = state([sprint({ drivingMetrics: metrics({ who5: 55, who5Count: 4 }) })]);
    const incoming = state([
      sprint({ drivingMetrics: metrics({ who5: '61.5' as never, who5Count: 6 }) }),
    ]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, stored);
    expect(merged.sprints[0].drivingMetrics?.who5).toBe(55);
  });

  it('never creates an artifact from an incoming copy the server has not captured', () => {
    // A sprint manager could otherwise forge a close-time effectiveness value
    // and source for a sprint (legacy or draft) that has no stored artifact.
    const stored = state([sprint({})]);
    const incoming = state([sprint({ drivingMetrics: metrics(), snapshot: { marker: 'forged' } as never })]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, stored);
    expect(merged.sprints[0].drivingMetrics).toBeUndefined();
    expect(merged.sprints[0].snapshot).toBeUndefined();
  });

  it('does not clear an existing WHO-5 value with an empty incoming record', () => {
    const stored = state([sprint({ drivingMetrics: metrics({ who5: 55, who5Count: 4 }) })]);
    const incoming = state([sprint({ drivingMetrics: metrics({ who5: null, who5Count: 0 }) })]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, stored);
    expect(merged.sprints[0].drivingMetrics?.who5).toBe(55);
    expect(merged.sprints[0].drivingMetrics?.who5Count).toBe(4);
  });

  it('strips incoming artifacts when nothing is stored', () => {
    const incoming = state([sprint({ drivingMetrics: metrics(), snapshot: { marker: 'forged' } as never })]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, null);
    expect(merged.sprints[0].drivingMetrics).toBeUndefined();
    expect(merged.sprints[0].snapshot).toBeUndefined();
  });
});

describe('retro well-being sanitization', () => {
  const retro = (wellbeing: unknown) => ({
    gladSadMad: '',
    deviations: '',
    improvements: '',
    appreciated: '',
    todos: '',
    checklist: {},
    wellbeing: wellbeing as never,
  });

  it('drops a non-numeric WHO-5 aggregate and keeps a valid stored one', () => {
    const stored = state([
      sprint({
        retro: retro({ count: 6, meanRaw: 17.5, score: 70, updatedAt: '2026-01-01T00:00:00.000Z' }),
      }),
    ]);
    const incoming = state([
      sprint({ retro: retro({ count: 6, meanRaw: 17.5, score: '70', updatedAt: '2026-01-01T00:00:00.000Z' }) }),
    ]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, stored);
    expect(merged.sprints[0].retro?.wellbeing?.score).toBe(70);
  });

  it('keeps a single-respondent WHO-5 aggregate', () => {
    const incoming = state([
      sprint({ retro: retro({ count: 1, meanRaw: 25, score: 100, updatedAt: '2026-01-01T00:00:00.000Z' }) }),
    ]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, null);
    expect(merged.sprints[0].retro?.wellbeing?.score).toBe(100);
    expect(merged.sprints[0].retro?.wellbeing?.count).toBe(1);
  });

  it('rejects a zero-response WHO-5 aggregate', () => {
    const incoming = state([
      sprint({ retro: retro({ count: 0, meanRaw: 0, score: 0, updatedAt: '2026-01-01T00:00:00.000Z' }) }),
    ]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, null);
    expect(merged.sprints[0].retro?.wellbeing).toBeUndefined();
  });

  it('keeps a well-formed incoming aggregate', () => {
    const incoming = state([
      sprint({ retro: retro({ count: 4, meanRaw: 15.5, score: 62, updatedAt: '2026-01-01T00:00:00.000Z' }) }),
    ]);
    const merged = mergeServerOwnedSprintArtifacts(incoming, null);
    expect(merged.sprints[0].retro?.wellbeing?.score).toBe(62);
    expect(merged.sprints[0].retro?.wellbeing?.count).toBe(4);
  });
});

describe('server artifact mirror', () => {
  it('round-trips artifacts through collect and apply', () => {
    const withArtifacts = state([
      sprint({ drivingMetrics: metrics(), snapshot: { marker: 'stored' } as never }),
      sprint({ id: 's2' }),
    ]);
    const collected = collectSprintArtifacts(withArtifacts);
    expect(Object.keys(collected)).toEqual(['s1']);

    // Simulate a downgraded replica erasing the document copies.
    const erased = state([sprint({}), sprint({ id: 's2' })]);
    const restored = applyStoredSprintArtifacts(erased, collected);
    expect(restored.sprints[0].drivingMetrics).toEqual(metrics());
    expect(restored.sprints[0].snapshot).toEqual({ marker: 'stored' });
  });

  it('treats the mirror as authoritative over a forged document copy', () => {
    const stored = collectSprintArtifacts(state([sprint({ drivingMetrics: metrics({ effectiveness: 72 }) })]));
    const forged = state([sprint({ drivingMetrics: metrics({ effectiveness: 99 }) })]);
    const restored = applyStoredSprintArtifacts(forged, stored);
    expect(restored.sprints[0].drivingMetrics?.effectiveness).toBe(72);
  });

  it('falls back to the document for sprints the mirror does not cover', () => {
    const document = state([sprint({ drivingMetrics: metrics() })]);
    const restored = applyStoredSprintArtifacts(document, {});
    expect(restored).toBe(document);
  });
});
