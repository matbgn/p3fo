import { describe, expect, it } from 'vitest';
import { moveColumn, orderColumns, resolveColumnOrder } from './column-order';

const defaults = [
  { id: 'a', title: 'A' },
  { id: 'b', title: 'B' },
  { id: 'c', title: 'C' },
];

describe('column order', () => {
  it('keeps saved column order and appends missing defaults', () => {
    const saved = [
      { id: 'c', title: 'Custom C' },
      { id: 'a', title: 'A' },
    ];
    expect(orderColumns(saved, defaults).map(c => c.id)).toEqual(['c', 'a', 'b']);
  });

  it('prefers an explicit columnOrder and ignores stale ids', () => {
    const saved = defaults;
    expect(orderColumns(saved, defaults, ['b', 'gone', 'a']).map(c => c.id)).toEqual(['b', 'a', 'c']);
  });

  it('moves a column before or after its target', () => {
    expect(moveColumn(defaults, 'c', 'a', 'before').map(c => c.id)).toEqual(['c', 'a', 'b']);
    expect(moveColumn(defaults, 'a', 'b', 'after').map(c => c.id)).toEqual(['b', 'a', 'c']);
  });

  it('leaves the order untouched for an unknown target', () => {
    expect(moveColumn(defaults, 'a', 'missing', 'before')).toBe(defaults);
  });

  it('resolves explicit order, falling back to the column array order', () => {
    expect(resolveColumnOrder(defaults, ['c', 'a'])).toEqual(['c', 'a']);
    expect(resolveColumnOrder(defaults, undefined)).toEqual(['a', 'b', 'c']);
    expect(resolveColumnOrder(undefined, undefined)).toEqual([]);
  });
});
