import { describe, expect, it } from 'vitest';
import { buildBoardPrintHtml, escapeHtml } from './board-print';
import type { FertilizationCard, FertilizationColumn } from './persistence-types';

const columns: FertilizationColumn[] = [
  { id: 'facts', title: 'Facts', color: '#fff', isLocked: false },
  { id: 'priorities', title: 'Priorities', color: '#60A5FA', isLocked: false },
];

const cards: FertilizationCard[] = [
  {
    id: 'c1',
    columnId: 'facts',
    content: 'Visible <card>',
    authorId: 'u1',
    isAnonymous: false,
    votes: { u2: 1 },
    offlineVotes: {},
    isRevealed: true,
    comments: [
      { id: 'm1', content: 'named note', authorId: 'u2', createdAt: 1 },
      { id: 'm2', content: 'secret note', authorId: 'u3', isAnonymous: true, createdAt: 2 },
    ],
  },
  {
    id: 'c2',
    columnId: 'priorities',
    content: 'Anonymous idea',
    authorId: 'u2',
    isAnonymous: true,
    votes: {},
    offlineVotes: {},
    isRevealed: true,
  },
];

const base = {
  boardType: 'fertilization' as const,
  title: 'Board <1>',
  columns,
  cards,
  usersById: { u1: 'Alice', u2: 'Bob', u3: 'Carol' },
  generatedAt: new Date('2026-01-01T00:00:00Z'),
};

describe('board print html', () => {
  it('escapes HTML content and titles', () => {
    expect(escapeHtml('<b>&"')).toBe('&lt;b&gt;&amp;&quot;');
    const html = buildBoardPrintHtml({ ...base, includeComments: false, includeAuthors: false });
    expect(html).toContain('Visible &lt;card&gt;');
    expect(html).toContain('Board &lt;1&gt;');
    expect(html).not.toContain('<card>');
  });

  it('includes comments only when requested', () => {
    const without = buildBoardPrintHtml({ ...base, includeComments: false, includeAuthors: false });
    expect(without).not.toContain('named note');
    const withComments = buildBoardPrintHtml({ ...base, includeComments: true, includeAuthors: false });
    expect(withComments).toContain('named note');
    expect(withComments).toContain('secret note');
  });

  it('shows names only when requested and never reveals anonymous authors', () => {
    const hidden = buildBoardPrintHtml({ ...base, includeComments: true, includeAuthors: false });
    expect(hidden).not.toContain('Alice');
    expect(hidden).not.toContain('Bob');
    expect(hidden).not.toContain('Carol');

    const shown = buildBoardPrintHtml({ ...base, includeComments: true, includeAuthors: true });
    expect(shown).toContain('Alice');
    expect(shown).toContain('Bob');
    expect(shown).not.toContain('Carol');
    expect(shown).toContain('Anonymous');
  });
});
