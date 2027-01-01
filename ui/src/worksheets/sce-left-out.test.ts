import { expect, test } from 'vitest';
import { buildIndex, type Entry } from '../study/model';
import { DETAILS_ID, includeEdits, sceTagKey } from '../study/report';
import { buildSceRegister } from './tag-catalog';

const record = (id: string, kind: string, parent: string | null, text: string, item?: string, position = 0) =>
  [id, { id, kind, parent, item: item ?? null, position, text, detail: '', values: {} } as unknown as Entry] as const;

const study = (details: Record<string, string> = {}) =>
  new Map<string, Entry>([
    record('n', 'node', null, 'Feed drum'),
    record('d', 'deviation', 'n', 'High pressure'),
    record('c', 'cause', 'd', 'Outlet blocked'),
    record('s', 'scenario', 'c', ''),
    record('g1', 'safeguard', null, 'Relief valve PSV-200'),
    record('g2', 'safeguard', null, 'High level trip LT-101'),
    record('l1', 'link', 's', '', 'g1'),
    record('l2', 'link', 's', '', 'g2', 1),
    [DETAILS_ID, { ...record(DETAILS_ID, 'setup', null, '')[1], detail: JSON.stringify(details) }],
  ]);
const tags = (details?: Record<string, string>, all?: boolean) => {
  const entries = study(details);
  return buildSceRegister(entries, buildIndex(entries), undefined, all).map((r) => r.tag).sort();
};

test('a tag left out is not in the register, and can still be listed to put it back', () => {
  expect(tags()).toEqual(['LT-101', 'PSV-200']);
  const [edit] = includeEdits([sceTagKey('PSV-200')], false);
  const { key, value } = edit as { key: string; value: string };
  expect(tags({ [key]: value })).toEqual(['LT-101']);
  expect(tags({ [key]: value }, true)).toEqual(['LT-101', 'PSV-200']);
});

test('ticking again clears the choice', () => {
  expect(includeEdits(['node:a', 'node:b'], true)).toEqual([
    { change: 'detail', key: 'node:a', value: '' },
    { change: 'detail', key: 'node:b', value: '' },
  ]);
});
