import { describe, expect, it } from 'vitest';
import { readDrawingNumber, type PageWords } from './drawing-number';
import { applyPidEdit, emptyPidStudio, pageLabel, type PidDocument } from './pid-studio';

const PAGE = { width: 1200, height: 800 };
const at = (text: string, x: number, y: number, h = 6): PageWords => ({ text, x, y, w: text.length * h * 0.6, h });
const read = (...words: PageWords[]) => readDrawingNumber(words, PAGE);

describe('readDrawingNumber', () => {
  it('reads the number under, beside or after its label', () => {
    expect(read(at('DWG NO.', 950, 740), at('D-100-PID-001', 950, 755, 10))).toBe('D-100-PID-001');
    expect(read(at('Drawing Number:', 950, 740), at('D-100-PID-001', 1010, 740))).toBe('D-100-PID-001');
    expect(read(at('DRAWING NO: PID100A', 950, 740))).toBe('PID100A');
  });
  it('joins a number written in pieces', () => {
    expect(read(at('DWG', 950, 740), at('NO.', 963, 740), at('D-100', 950, 755, 10), at('-PID-001', 980, 755, 10))).toBe('D-100-PID-001');
  });
  it('is not misled by the other boxes of the title block', () => {
    expect(read(at('PROJECT NO.', 850, 740), at('J-4000-1', 850, 755, 10), at('DWG NO.', 950, 740), at('D-100-PID-001', 950, 755, 10), at('REV', 1100, 740), at('3', 1100, 755, 10))).toBe('D-100-PID-001');
    expect(read(at('DWG NO.', 950, 740), at('PROJECT NO.', 950, 750), at('J-4000-1', 950, 760, 8))).toBeNull();
  });
  it('gives nothing when it is not sure', () => {
    expect(read(at('D-100-PID-001', 950, 755, 10))).toBeNull(); // no label
    expect(read(at('DWG NO.', 950, 740), at('12/31/2026', 950, 755))).toBeNull(); // a date
    expect(read(at('DWG NO.', 100, 100), at('D-100-PID-009', 100, 112))).toBeNull(); // a list of other drawings
    expect(read(at('DWG NO. D-100-PID-001', 950, 700), at('DWG NO. D-100-PID-002', 950, 760))).toBeNull(); // two
    expect(read(at('DWG NO.', 950, 740), at('LT-296', 960, 748), at('D-100-PID-001', 950, 755, 10))).toBeNull(); // a tag from the drawing is in the way
  });
});

describe('drawing numbers of pages', () => {
  const doc: PidDocument = { id: 'd', name: 'Unit.pdf', pageCount: 3, drawingNumbers: { 1: 'TYPED-1' } };
  const studio = { ...emptyPidStudio(), documents: [doc] };
  const numbers = (s: typeof studio) => s.documents[0]!.drawingNumbers;

  it('what was read fills blanks and never replaces what was typed', () => {
    expect(numbers(applyPidEdit(studio, { change: 'fillDrawingNumbers', id: 'd', numbers: { 1: 'READ-1', 2: 'READ-2' } }))).toEqual({ 1: 'TYPED-1', 2: 'READ-2' });
  });
  it('typing sets a number, and clearing it removes it', () => {
    const typed = applyPidEdit(studio, { change: 'setDrawingNumber', id: 'd', page: 3, number: ' D-3 ' });
    expect(numbers(typed)).toEqual({ 1: 'TYPED-1', 3: 'D-3' });
    expect(numbers(applyPidEdit(typed, { change: 'setDrawingNumber', id: 'd', page: 1, number: '' }))).toEqual({ 3: 'D-3' });
  });
  it('a page is called by its number, or p.2 without one', () => {
    expect([pageLabel(doc, 1), pageLabel(doc, 2), pageLabel(undefined, 2)]).toEqual(['TYPED-1', 'p.2', 'p.2']);
  });
});
