import { describe, expect, it } from 'vitest';
import { buildTaskLink } from './task-link';

const base = import.meta.env.BASE_URL.replace(/\/$/, '');

describe('buildTaskLink', () => {
  it('builds an absolute ?task= URL that static hosting can serve', () => {
    expect(buildTaskLink('task-1')).toBe(`${window.location.origin}${base}/?task=task-1`);
  });

  it('encodes occurrence ids inside the query parameter', () => {
    expect(buildTaskLink('series-1:2026-01-05')).toBe(
      `${window.location.origin}${base}/?task=series-1%3A2026-01-05`,
    );
  });
});
