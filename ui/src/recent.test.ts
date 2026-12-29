import { expect, test } from 'vitest';
import { fileName, folderOf, hasWords, health, parseList, size, sortDropped, withFirst, without } from './recent';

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

test('the badge puts a gap first, and says all met only when every sheet does', () => {
  const study = { nodes: 3, sheets: 0, met: 0, short: 0 };
  expect(health(study).label).toBe('Draft');
  expect(health({ ...study, sheets: 2, met: 1, short: 1 }).label).toBe('1 LOPA gap');
  expect(health({ ...study, sheets: 4, met: 2, short: 2 }).label).toBe('2 LOPA gaps');
  expect(health({ ...study, sheets: 2, met: 2 }).label).toBe('All met');
  expect(health({ ...study, sheets: 2, met: 1 }).label).toBe('Draft'); // one is not finished
  expect(size(study)).toBe('3 nodes');
  expect(size({ ...study, nodes: 1, sheets: 4 })).toBe('1 node, 4 LOPA');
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
