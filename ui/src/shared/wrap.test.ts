import { describe, expect, it } from 'vitest';
import { breakAtSlashes, withoutBreaks } from './wrap';

describe('breaking a line at a slash', () => {
  it('allows it in a long run only', () => {
    expect(breakAtSlashes('Instrumentation/electrical failure')).toBe('Instrumentation/\u200belectrical failure');
    expect(breakAtSlashes('Pump P-101A/B trips')).toBe('Pump P-101A/B trips');
    expect(breakAtSlashes('No slash in instrumentation')).toBe('No slash in instrumentation');
  });

  it('changes nothing that can be seen', () => {
    const text = 'PSV-200/PSV-201/PSV-202 lift\nand http://example.test/page';
    expect(withoutBreaks(breakAtSlashes(text))).toBe(text);
  });
});
