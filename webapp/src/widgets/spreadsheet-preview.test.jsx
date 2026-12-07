import { describe, expect, it } from 'vitest';
import {
  parseCsv,
  SPREADSHEET_PREVIEW_MAX_COLUMNS,
} from './spreadsheet-preview';

describe('parseCsv', () => {
  it('strips stray carriage returns outside quotes while preserving them inside quotes', () => {
    const parsed = parseCsv('a\rb,c\r\n"d\re",f\r');
    expect(parsed.rows).toEqual([
      ['ab', 'c'],
      ['d\re', 'f'],
    ]);
    expect(parsed.totalRows).toBe(2);
    expect(parsed.totalColumns).toBe(2);
  });

  it('ignores rows whose only non-empty cells lie past the preview column cap', () => {
    const pastCapRow = `${','.repeat(SPREADSHEET_PREVIEW_MAX_COLUMNS)}overflow`;
    const parsed = parseCsv(`h1,h2\n${pastCapRow}\nv1,v2`);
    expect(parsed.rows).toEqual([
      ['h1', 'h2'],
      ['v1', 'v2'],
    ]);
    expect(parsed.totalRows).toBe(2);
    expect(parsed.totalColumns).toBe(SPREADSHEET_PREVIEW_MAX_COLUMNS + 1);
    expect(parsed.truncatedColumns).toBe(true);
  });
});
