import { describe, expect, it } from 'vitest';
import { previousBusinessDate } from '../src/domain/business-date.js';

describe('previousBusinessDate', () => {
  it.each([
    ['2026-11-20T05:00:00Z', '2026-11-19'],
    ['2026-03-29T04:00:00Z', '2026-03-28'],
    ['2026-10-25T05:00:00Z', '2026-10-24'],
    ['2026-01-01T05:00:00Z', '2025-12-31'],
    ['2026-06-30T23:30:00Z', '2026-06-30'],
  ])('at %s in Europe/Madrid closes %s', (now, expected) => {
    expect(previousBusinessDate(new Date(now))).toBe(expected);
  });
});
