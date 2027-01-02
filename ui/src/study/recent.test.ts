import { expect, test } from 'vitest';
import { fileName, folderOf, hasWords, health, howFar, parseList, sortDropped, withFirst, without, type Tally } from './recent';

test('a path splits into a file name and a folder', () => {
  expect(fileName('C:\\Studies\\Unit400\\Reactor.hazw')).toBe('Reactor.hazw');
  expect(folderOf('C:\\Studies\\Unit400\\Reactor.hazw')).toBe('C:\\Studies\\Unit400');
  expect(folderOf('/home/sam/a.hazw')).toBe('/home/sam');
  expect(folderOf('/a.hazw')).toBe('/');
});

test('a study opened again moves to the top, and is listed once', () => {
  const list = [{ path: 'C:\\a.hazw' }, { path: 'C:\\b.hazw' }];
  expect(withFirst(list, { path: 'c:/B.hazw' })).toEqual([{ path: 'c:/B.hazw' }, { path: 'C:\\a.hazw' }]);
  expect(withFirst(list, { path: 'C:\\c.hazw' }, 2).map((r) => r.path)).toEqual(['C:\\c.hazw', 'C:\\a.hazw']);
  expect(without(list, 'C:\\A.hazw')).toEqual([{ path: 'C:\\b.hazw' }]);
  // Elsewhere, capitals do make a different file.
  expect(withFirst([{ path: '/a.hazw' }], { path: '/A.hazw' })).toHaveLength(2);
});

test('the badge puts a gap first, and says all done only when everything is', () => {
  const study = { nodes: 3, sheets: 0, met: 0, short: 0, progress: { done: 2, total: 18, unit: 'deviations done' } };
  const all = { ...study, progress: { ...study.progress, done: 18 } };
  const label = (tally: Tally) => health(tally)?.label;
  expect(label(study)).toBe('In progress');
  expect(label({ ...study, sheets: 2, met: 1, short: 1 })).toBe('1 LOPA gap');
  expect(label({ ...study, sheets: 4, met: 2, short: 2 })).toBe('2 LOPA gaps');
  expect(label({ ...study, sheets: 2, met: 2 })).toBe('In progress'); // the deviations are not done
  expect(label({ ...all, sheets: 2, met: 1 })).toBe('In progress'); // one sheet is not met
  expect(health({ ...all, sheets: 2, met: 2 })).toEqual({ label: 'All done', tone: 'success' });
  expect(label(all)).toBe('All done');
  expect(label({ ...study, nodes: 0, sheets: 1, met: 1, progress: { done: 0, total: 0, unit: 'deviations done' } })).toBe('All done'); // LOPA only
  expect(health({ nodes: 0, sheets: 0, met: 0, short: 0 })).toBeNull();
});

test('a study says how far it has got, and its LOPA after that', () => {
  const study = { nodes: 3, sheets: 1, met: 1, short: 0, progress: { done: 2, total: 18, unit: 'deviations done' } };
  expect(howFar(study)).toBe('2 of 18 deviations done · LOPA 1 of 1 met');
  expect(howFar({ ...study, sheets: 0, met: 0 })).toBe('2 of 18 deviations done');
  expect(howFar({ ...study, progress: { ...study.progress, unit: '' } })).toBe('3 nodes · LOPA 1 of 1 met'); // progress is hidden
  expect(howFar({ nodes: 0, sheets: 0, met: 0, short: 0 })).toBe('');
});

test('a study listed by an older version claims nothing about its progress', () => {
  const old = { nodes: 1, sheets: 4, met: 4, short: 0 };
  expect(howFar(old)).toBe('1 node · LOPA 4 of 4 met');
  expect(health(old)).toBeNull();
  expect(health({ ...old, met: 3, short: 1 })?.label).toBe('1 LOPA gap');
});

test('dropped files are sorted into one study and any setups', () => {
  expect(sortDropped(['a.docx', 'B.HAZW', 'c.hazw', 'site.hazsetup'])).toEqual({
    file: 'B.HAZW',
    setups: ['site.hazsetup'],
  });
  expect(sortDropped(['a.docx'])).toEqual({ file: undefined, setups: [] });
});

test('damaged storage gives an empty list, not an error', () => {
  expect(parseList(null)).toEqual([]);
  expect(parseList('{not json')).toEqual([]);
  expect(parseList('{"path":"a"}')).toEqual([]);
  expect(parseList('[null,{"path":"a.hazw"},7]')).toEqual([{ path: 'a.hazw' }]);
});

test('a safety copy counts only when it holds words', () => {
  expect(hasWords(null)).toBe(false);
  expect(hasWords('{"text":""}')).toBe(false);
  expect(hasWords('{"text":"Half"}')).toBe(true);
  expect(hasWords('broken')).toBe(false);
});
