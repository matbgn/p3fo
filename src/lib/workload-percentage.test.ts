import { describe, it, expect } from 'vitest';
import {
  formatWorkloadPercentage,
  parseWorkloadPercentage,
  roundWorkloadPercentage,
} from './workload-percentage';

describe('workload percentage formatting', () => {
  it('displays whole percentages as round numbers', () => {
    expect(formatWorkloadPercentage(60)).toBe('60');
    expect(formatWorkloadPercentage(100)).toBe('100');
    expect(formatWorkloadPercentage(0)).toBe('0');
  });

  it('keeps up to two decimal places for fractional percentages', () => {
    expect(formatWorkloadPercentage(11.75)).toBe('11.75');
    expect(formatWorkloadPercentage(11.7)).toBe('11.7');
    expect(formatWorkloadPercentage(11.756)).toBe('11.76');
  });

  it('parses and rounds workload inputs', () => {
    expect(parseWorkloadPercentage('60')).toBe(60);
    expect(parseWorkloadPercentage('11.75')).toBe(11.75);
    expect(parseWorkloadPercentage('11.756')).toBe(11.76);
  });

  it('rejects invalid or out-of-range workload inputs', () => {
    expect(parseWorkloadPercentage('')).toBeNull();
    expect(parseWorkloadPercentage('abc')).toBeNull();
    expect(parseWorkloadPercentage('-1')).toBeNull();
    expect(parseWorkloadPercentage('100.01')).toBeNull();
  });

  it('rounds to two decimals', () => {
    expect(roundWorkloadPercentage(11.756)).toBe(11.76);
    expect(roundWorkloadPercentage(60)).toBe(60);
  });
});
