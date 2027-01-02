import { describe, expect, it } from 'vitest';
import { buildIndex, toEntries, type Entry } from '../study/model';
import type { Section, SectionKind } from '../study/report';
import { sectionState } from './section-state';

const entry = (kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id: kind, kind, parent: null, item: null, position: 1, text: '', detail: '', values: {}, ...more,
});
const section = (kind: SectionKind, more: Partial<Section> = {}): Section => ({
  id: kind, kind, title: kind, text: '', on: true, newPage: false, ...more,
});
const stateOf = (s: Section, ...list: Entry[]) => {
  const entries = toEntries(list);
  return sectionState(s, entries, buildIndex(entries));
};
const node = entry('node', { text: 'Feed drum' });

describe('which report sections are ticked', () => {
  it('leaves a section with nothing in it unticked, and ticks it once it has something', () => {
    expect(stateOf(section('hazop', { auto: true }))).toEqual({ on: false, empty: true, badge: 'Empty' });
    expect(stateOf(section('hazop', { auto: true }), node)).toEqual({ on: true, empty: false, badge: '1 node' });
    expect(stateOf(section('text', { auto: true })).on).toBe(false);
    expect(stateOf(section('text', { auto: true, text: 'Purpose' })).on).toBe(true);
  });

  it('keeps what was ticked or unticked by hand', () => {
    expect(stateOf(section('hazop', { auto: false }))).toEqual({ on: true, empty: true, badge: 'Empty' });
    expect(stateOf(section('hazop', { auto: false, on: false }), node).on).toBe(false);
  });

  it('keeps an older layout as it was, apart from sections that print nothing when empty', () => {
    expect(stateOf(section('hazop')).on).toBe(true);
    expect(stateOf(section('recommendations')).on).toBe(true);
    expect(stateOf(section('text')).on).toBe(true);
    expect(stateOf(section('lopa')).on).toBe(false);
    expect(stateOf(section('hazop', { on: false }), node).on).toBe(false);
  });

  it('never marks a section that is always there, such as the contents, as empty', () => {
    expect(stateOf(section('contents', { auto: true }))).toEqual({ on: true, empty: false, badge: '' });
  });
});
