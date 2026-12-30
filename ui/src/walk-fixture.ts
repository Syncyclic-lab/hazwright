// Test fixtures for reader screens: a study shaped node > deviation > cause > scenario,
// with one cause carrying three consequences, a single-consequence cause, a blank cause
// (stray Ctrl+Enter) and a legacy scenario sitting straight under a deviation.
// Only imported by *.test.ts files.
import { toEntries, type Entries, type Entry } from './model';

export const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id,
  kind,
  parent: null,
  item: null,
  position: 0,
  text: '',
  detail: '',
  values: {},
  ...more,
});

export const link = (id: string, scenario: string, item: string, position = 0): Entry =>
  entry(id, 'link', { parent: scenario, item, position });

/** Records of the sub-rows fixture; spread and add to them in a test. */
export function subrowRecords(): Entry[] {
  return [
    entry('n1', 'node', { text: 'Feed drum', detail: 'Hold feed', position: 0 }),
    entry('d1', 'deviation', { parent: 'n1', text: 'High level', position: 0 }),
    // One cause, three consequences.
    entry('c1', 'cause', { parent: 'd1', text: 'Level transmitter reads low', position: 0 }),
    entry('s1a', 'scenario', { parent: 'c1', detail: 'Drum overfills', position: 0 }),
    entry('s1b', 'scenario', { parent: 'c1', detail: 'Relief valve lifts to flare', position: 1 }),
    entry('s1c', 'scenario', { parent: 'c1', detail: 'Liquid carry-over to compressor', position: 2 }),
    // A cause with one consequence.
    entry('c2', 'cause', { parent: 'd1', text: 'Outlet valve fails closed', position: 1 }),
    entry('s2', 'scenario', { parent: 'c2', detail: 'Drum overfills', position: 0 }),
    // A blank cause left by Ctrl+Enter: never counted.
    entry('c3', 'cause', { parent: 'd1', text: '', position: 2 }),
    entry('s3', 'scenario', { parent: 'c3', position: 0 }),
    // Legacy row: a scenario straight under a deviation holds its own cause wording.
    entry('d2', 'deviation', { parent: 'n1', text: 'Low level', position: 1 }),
    entry('l1', 'scenario', { parent: 'd2', text: 'Legacy cause wording', detail: 'Legacy consequence', position: 0 }),
    // Items and links: a safeguard shared by two consequences of the same cause.
    entry('g1', 'safeguard', { text: 'High level alarm' }),
    entry('g2', 'safeguard', { text: 'High-high level trip' }),
    entry('r1', 'recommendation', { text: 'Add independent level transmitter' }),
    link('k1', 's1a', 'g1', 0),
    link('k2', 's1a', 'g2', 1),
    link('k3', 's1b', 'g2', 0),
    link('k4', 's1c', 'r1', 0),
    link('k5', 's2', 'g1', 0),
    link('k6', 'l1', 'g1', 0),
  ];
}

export const subrowStudy = (extra: Entry[] = []): Entries => toEntries([...subrowRecords(), ...extra]);
