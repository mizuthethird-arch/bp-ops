import { describe, expect, it } from 'vitest';
import { toCsv } from '../src/domain/csv.js';

describe('toCsv', () => {
  it('joins cells with commas and rows with CRLF', () => {
    expect(
      toCsv([
        ['id', 'total'],
        ['1', '12.50'],
      ]),
    ).toBe('id,total\r\n1,12.50\r\n');
  });

  it('quotes cells with a comma, a quote or a line break and doubles the quotes', () => {
    expect(toCsv([['a,b', 'say "hi"', 'x\ny']])).toBe('"a,b","say ""hi""","x\ny"\r\n');
  });

  it.each(['=SUM(A1)', '+1', '@cmd', '-cmd', '\tx'])('stops %s from running as a formula', (cell) => {
    expect(toCsv([[cell]])).toBe(`'${cell}\r\n`);
  });

  it('keeps negative numbers as they are', () => {
    expect(toCsv([['-5.00']])).toBe('-5.00\r\n');
  });

  it('gives an empty file for no rows', () => {
    expect(toCsv([])).toBe('');
  });
});
