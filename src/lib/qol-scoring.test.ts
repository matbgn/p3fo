import { describe, expect, it } from 'vitest';
import { computeQliAggregate } from './qol-scoring';

describe('computeQliAggregate', () => {
  it('computes the QLI from a single respondent like the pre-RBAC dashboard', () => {
    const result = computeQliAggregate({
      'user-1': {
        documentation: 'verySatisfied',
        deepWork: 'neutral',
        automation: 'verySatisfied',
        changeConfidence: 'satisfied',
        incidentResponses: 'neutral',
        localTools: 'verySatisfied',
        planning: 'satisfied',
        crossTeam: 'neutral',
        easeOfDelivery: 'satisfied',
        maintainability: 'satisfied',
      },
    });

    expect(result).toEqual({
      totalResponses: 1,
      favorableResponses: 7,
      validResponses: 10,
      rawScore: 70,
      score: 70,
    });
  });

  it('returns null when there is no valid answer', () => {
    expect(computeQliAggregate({})).toBeNull();
    expect(computeQliAggregate({ 'user-1': null, 'user-2': {} })).toBeNull();
    expect(computeQliAggregate({ 'user-1': { documentation: 'noAnswer' } })).toBeNull();
  });

  it('ignores invalid answers and counts empty rows in totalResponses', () => {
    expect(
      computeQliAggregate({
        'user-1': { documentation: 'satisfied', deepWork: 'noAnswer' },
        'user-2': {},
      }),
    ).toEqual({
      totalResponses: 2,
      favorableResponses: 1,
      validResponses: 1,
      rawScore: 100,
      score: 100,
    });
  });
});
