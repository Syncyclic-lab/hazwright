import { describe, expect, test } from 'vitest';
import { choosePaste } from './clipboard';

describe('choosePaste: the newest copy wins', () => {
  test('each kind of app copy is used while the system clipboard still holds its text', () => {
    for (const copied of ['cell', 'cause', 'proceeding', 'consequence'] as const) {
      expect(choosePaste({ system: 'Pump trips', written: 'Pump trips', copied })).toEqual({ use: copied });
    }
  });

  test('line endings and a trailing newline do not make the text look newer', () => {
    expect(choosePaste({ system: 'a\r\nb\r\n', written: 'a\nb', copied: 'cell' })).toEqual({ use: 'cell' });
    expect(choosePaste({ system: 'a\nb', written: 'a\r\nb\n', copied: 'cell' })).toEqual({ use: 'cell' });
  });

  test('text copied elsewhere after the app copy is used instead', () => {
    expect(choosePaste({ system: 'Valve fails\r\n', written: 'Pump trips', copied: 'cell' })).toEqual({
      use: 'text',
      text: 'Valve fails',
    });
    expect(choosePaste({ system: 'Valve fails', written: '\n', copied: 'cell' })).toEqual({ use: 'text', text: 'Valve fails' });
  });

  test('a spreadsheet block copied after the app copy opens the grid paste', () => {
    const system = 'Pump trips\tNo flow\r\nValve fails\tHigh level\r\n';
    expect(choosePaste({ system, written: 'Pump trips', copied: 'cause' })).toEqual({ use: 'grid', text: system });
    expect(choosePaste({ system, written: null, copied: null })).toEqual({ use: 'grid', text: system });
  });

  test('one value with a comma, or one quoted cell with line breaks, stays a single value', () => {
    expect(choosePaste({ system: 'Pump trips, no flow\r\n', written: null, copied: null })).toEqual({
      use: 'text',
      text: 'Pump trips, no flow',
    });
    expect(choosePaste({ system: '"PSV-101\nLSHH-103"\r\n', written: null, copied: null })).toEqual({
      use: 'text',
      text: 'PSV-101\nLSHH-103',
    });
  });

  test('without a readable or a written system text the app copy is used', () => {
    expect(choosePaste({ system: '', written: 'Pump trips', copied: 'cell' })).toEqual({ use: 'cell' });
    expect(choosePaste({ system: 'older text', written: null, copied: 'cell' })).toEqual({ use: 'cell' });
  });

  test('nothing to paste', () => {
    expect(choosePaste({ system: '', written: null, copied: null })).toBeNull();
    expect(choosePaste({ system: '\r\n', written: 'Pump trips', copied: 'cell' })).toBeNull();
  });
});
