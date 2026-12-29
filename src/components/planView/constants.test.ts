import { describe, expect, it } from 'vitest';
import { resolveBoardVotingPhase } from './constants';

describe('resolveBoardVotingPhase', () => {
    it('falls back to the board phase when there are no columns', () => {
        expect(resolveBoardVotingPhase([], 'VOTING')).toBe('VOTING');
    });

    it('uses the board phase for columns without a per-column phase', () => {
        expect(resolveBoardVotingPhase([{}, {}], 'REVEALED')).toBe('REVEALED');
    });

    it('reports voting open when any column is voting', () => {
        expect(resolveBoardVotingPhase(
            [{ votingPhase: 'IDLE' }, { votingPhase: 'VOTING' }, { votingPhase: 'REVEALED' }],
            'IDLE',
        )).toBe('VOTING');
    });

    it('reports revealed when no column is voting but one is revealed', () => {
        expect(resolveBoardVotingPhase(
            [{ votingPhase: 'IDLE' }, { votingPhase: 'REVEALED' }],
            'IDLE',
        )).toBe('REVEALED');
    });

    it('reports idle when every column is closed', () => {
        expect(resolveBoardVotingPhase(
            [{ votingPhase: 'IDLE' }, { votingPhase: 'IDLE' }],
            'VOTING',
        )).toBe('IDLE');
    });
});
