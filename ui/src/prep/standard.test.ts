import { expect, test } from 'vitest';
import { HAZOP_METHODS, LOPA_METHODS, numbersIn, startFrom, studyFileName, withNumbers } from './standard';

test('a study cannot start until every choice is made', () => {
  expect(startFrom('', '', '', 'probability')).toBeNull();
  expect(startFrom('', 'equipment', '', 'probability')).toBeNull();
  expect(startFrom('', '', 'harm', 'probability')).toBeNull();
  expect(startFrom('', 'blank', 'blank', '')).toBeNull();
  expect(startFrom('', 'blank', 'blank', 'factor')).toEqual({ hazop: 'blank', lopa: 'blank', numbers: 'factor' });
  expect(startFrom('C:\\site.hazsetup', '', '', 'factor')).toEqual({ file: 'C:\\site.hazsetup', numbers: 'factor' });
});

test('the way of writing numbers is read from a setup file and put into it', () => {
  const setup = '{"hazwright":"setup","sections":{"lopa":{"requireChecks":false}}}';
  expect(numbersIn(setup)).toBe('probability');
  const changed = withNumbers(setup, 'factor');
  expect(numbersIn(changed)).toBe('factor');
  expect(JSON.parse(changed).sections.lopa.requireChecks).toBe(false);
  // A file with no LOPA part gets one, which the program fills with its usual settings.
  expect(numbersIn(withNumbers('{"hazwright":"setup","sections":{}}', 'factor'))).toBe('factor');
  // Text that is not a setup file is left for the program to refuse.
  expect(withNumbers('nonsense', 'factor')).toBe('nonsense');
  expect(withNumbers(setup)).toBe(setup);
});

test('each method offers a blank template, last', () => {
  expect(HAZOP_METHODS.at(-1)?.id).toBe('blank');
  expect(LOPA_METHODS.at(-1)?.id).toBe('blank');
});

test('includes What-If / Checklist and DHA (NFPA 652/660) templates', () => {
  const ids = HAZOP_METHODS.map((m) => m.id);
  expect(ids).toContain('whatif-checklist');
  expect(ids).toContain('dha');

  const whatIfChecklist = HAZOP_METHODS.find((m) => m.id === 'whatif-checklist');
  expect(whatIfChecklist?.name).toContain('What-If / Checklist');

  const dha = HAZOP_METHODS.find((m) => m.id === 'dha');
  expect(dha?.name).toContain('DHA');
  expect(dha?.name).toContain('NFPA 652/660');

  expect(startFrom('', 'whatif-checklist', 'harm', 'probability')).toEqual({
    hazop: 'whatif-checklist',
    lopa: 'harm',
    numbers: 'probability',
  });
  expect(startFrom('', 'dha', 'blank', 'factor')).toEqual({
    hazop: 'dha',
    lopa: 'blank',
    numbers: 'factor',
  });
});


test('a study name becomes a file name that Windows takes', () => {
  expect(studyFileName('Unit 400 HAZOP')).toBe('Unit 400 HAZOP.hazw');
  expect(studyFileName(' Tank 1/2: "feed"? ')).toBe('Tank 1 2 feed.hazw');
  expect(studyFileName('Rev. ')).toBe('Rev.hazw');
  expect(studyFileName('')).toBe('New study.hazw');
});
