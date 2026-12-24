import { describe, expect, it } from 'vitest';
import { lastClosableDate, previousBusinessDate } from '../src/domain/business-date.js';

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

describe('lastClosableDate', () => {
  it.each([
    ['at 05:59:59 in winter', '2026-11-20T04:59:59.999Z', '2026-11-18'],
    ['at exactly 06:00 in winter', '2026-11-20T05:00:00Z', '2026-11-19'],
    ['at 23:59 in winter', '2026-11-20T22:59:00Z', '2026-11-19'],
    ['at 00:30 in winter, the day before in UTC', '2026-11-19T23:30:00Z', '2026-11-18'],
    ['at 05:59:59 in summer', '2026-07-01T03:59:59.999Z', '2026-06-29'],
    ['at exactly 06:00 in summer', '2026-07-01T04:00:00Z', '2026-06-30'],
    ['at 00:30 in summer, the day before in UTC', '2026-06-30T22:30:00Z', '2026-06-29'],
    ['at 05:59:59 when the clocks go forward', '2026-03-29T03:59:59.999Z', '2026-03-27'],
    ['at exactly 06:00 when the clocks go forward', '2026-03-29T04:00:00Z', '2026-03-28'],
    ['at 05:59:59 when the clocks go back', '2026-10-25T04:59:59.999Z', '2026-10-23'],
    ['at exactly 06:00 when the clocks go back', '2026-10-25T05:00:00Z', '2026-10-24'],
    ['before 06:00 on New Year', '2027-01-01T04:00:00Z', '2026-12-30'],
    ['after 06:00 on New Year', '2027-01-01T05:00:00Z', '2026-12-31'],
  ])('%s (%s) is %s', (_name, now, expected) => {
    expect(lastClosableDate(new Date(now))).toBe(expected);
  });
});
