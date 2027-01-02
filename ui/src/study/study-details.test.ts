import { describe, expect, it } from 'vitest';
import type { Action } from './api';
import type { Entries, Entry } from './model';
import {
  addToTeamAction, coverDetailsOf, editTeamAction, factOf, offeredAttendees, projectFactsOf, reportFact, revalidationFacilitator, saveProjectAction,
  setFactAction, setReportFactAction, setRevalidationFacilitatorAction, takeSharedOnReport, takeSharedOnRevalidation, teamOf,
} from './study-details';

type Parts = Record<string, unknown>;
const entry = (name: string, value: unknown): Entry =>
  ({ id: `setup:${name}`, kind: 'setup', parent: null, position: 0, text: name, detail: JSON.stringify(value), values: {} }) as unknown as Entry;
const study = (parts: Parts): Entries => new Map(Object.entries(parts).map(([name, value]) => [`setup:${name}`, entry(name, value)]));
const held = (entries: Entries, name: string) => JSON.parse(entries.get(`setup:${name}`)?.detail ?? '{}') as Record<string, never>;

/** What Rust does with the few actions used here. */
function after(entries: Entries, action: Action): Entries {
  const next = new Map(entries);
  for (const a of action.do === 'batch' ? action.actions : [action]) {
    if (a.do === 'setSection') next.set(`setup:${a.section}`, entry(a.section, JSON.parse(a.json)));
    else if (a.do === 'report' && a.edit.change === 'detail') {
      const details: Record<string, string> = { ...held(next, 'report-details') };
      if (a.edit.value) details[a.edit.key] = a.edit.value;
      else delete details[a.edit.key];
      next.set('setup:report-details', entry('report-details', details));
    } else throw new Error(`not expected: ${a.do}`);
  }
  return next;
}
const member = (name: string, more: object = {}) => ({ id: name, name, role: '', discipline: 'Engineering', company: '', confirmed: false, ...more });

describe('a new study', () => {
  it('shows on the cover what was typed in Project, and the other way round', () => {
    let s = after(new Map(), setFactAction(new Map(), 'client', 'Example Energy'));
    expect(reportFact(s, 'client')).toEqual({ value: 'Example Energy' });
    s = after(s, setReportFactAction(s, 'project', 'P-100'));
    expect(projectFactsOf(s)).toMatchObject({ client: 'Example Energy', projectCode: 'P-100' });
    expect(s.has('setup:report-details')).toBe(false);
  });

  it('has one facilitator and one team, typed on any screen', () => {
    let s: Entries = new Map();
    s = after(s, setReportFactAction(s, 'team', 'Ann Lee, Operator, Shore Ltd (12 years)\nBo Ray'));
    s = after(s, setRevalidationFacilitatorAction(s, 'Cy Dunn'));
    expect(teamOf(s).map((m) => [m.name, m.discipline])).toEqual([['Ann Lee', 'Operations'], ['Bo Ray', 'Other'], ['Cy Dunn', 'Facilitator']]);
    expect(coverDetailsOf(s)).toMatchObject({ facilitator: 'Cy Dunn', team: 'Ann Lee, Operator, Shore Ltd (12 years)\nBo Ray' });
    expect(revalidationFacilitator(s)).toEqual({ value: 'Cy Dunn' });
    s = after(s, setReportFactAction(s, 'facilitator', 'Cy Dunne'));
    expect(teamOf(s).filter((m) => m.discipline === 'Facilitator').map((m) => m.name)).toEqual(['Cy Dunne']);
    s = after(s, setReportFactAction(s, 'facilitator', ''));
    expect(teamOf(s)).toHaveLength(2);
  });

  it('keeps who a person is when the team box is edited', () => {
    let s = study({ prep: { scope: 'Unit 1', teamRoster: [member('Ann', { confirmed: true }), member('Bo', { role: 'Fitter', discipline: 'Maintenance' })] } });
    const people = () => teamOf(s).map((m) => [m.name, m.discipline, m.confirmed]);
    s = after(s, setReportFactAction(s, 'team', 'Anne\nBo, Fitter'));
    expect(people()).toEqual([['Anne', 'Engineering', true], ['Bo', 'Maintenance', false]]);
    s = after(s, setReportFactAction(s, 'team', 'Anne\nBo, Fitter\nCy, Scribe'));
    expect(people()).toEqual([['Anne', 'Engineering', true], ['Bo', 'Maintenance', false], ['Cy', 'Other', false]]);
    expect(held(s, 'prep').scope).toBe('Unit 1');
  });

  it('lets one person lead and write', () => {
    let s: Entries = new Map();
    s = after(s, setReportFactAction(s, 'facilitator', 'Ann'));
    s = after(s, setReportFactAction(s, 'scribe', 'Ann'));
    expect(coverDetailsOf(s)).toMatchObject({ facilitator: 'Ann', scribe: 'Ann', team: '' });
  });
});

describe('a study from before', () => {
  const cover = { client: 'Old Co', site: 'East', facilitator: 'Ann', scribe: 'Ann', team: 'Bo - Fitter\nCy, PE', revision: 'B', 'node:n1': 'out' };

  it('shows the cover’s facts everywhere, and prints them as they were', () => {
    const s = study({ 'report-details': cover });
    expect(projectFactsOf(s)).toMatchObject({ client: 'Old Co', site: 'East' });
    expect(factOf(s, 'facilitator')).toBe('Ann');
    expect(teamOf(s).map((m) => m.name)).toEqual(['Ann', 'Ann', 'Bo', 'Cy']);
    expect(coverDetailsOf(s)).toMatchObject(cover);
  });

  it('moves a fact to its home on the first edit, and leaves the rest of the cover alone', () => {
    let s = study({ 'report-details': cover });
    s = after(s, saveProjectAction(s, JSON.stringify({ client: 'New Co' }), { client: 'New Co' }));
    expect(reportFact(s, 'client')).toEqual({ value: 'New Co' });
    s = after(s, editTeamAction(s, (team) => team.filter((m) => m.name !== 'Cy')));
    expect(held(s, 'report-details')).toEqual({ site: 'East', revision: 'B', 'node:n1': 'out' });
    expect(coverDetailsOf(s)).toMatchObject({ site: 'East', facilitator: 'Ann', scribe: 'Ann', team: 'Bo, Fitter' });
  });

  it('keeps the report’s own words when Project says something else, until the user picks', () => {
    let s = study({ 'report-details': cover, project: { client: 'Other Co' } });
    expect(reportFact(s, 'client')).toEqual({ value: 'Old Co', shared: 'Other Co' });
    s = after(s, setFactAction(s, 'client', 'Third Co'));
    expect(reportFact(s, 'client')).toEqual({ value: 'Old Co', shared: 'Third Co' });
    const typed = after(s, setReportFactAction(s, 'client', 'Old Company'));
    expect(reportFact(typed, 'client')).toEqual({ value: 'Old Company', shared: 'Third Co' });
    expect(reportFact(after(s, takeSharedOnReport('client')), 'client')).toEqual({ value: 'Third Co' });
  });

  it('never loses a team or a facilitator that Prep’s list does not have', () => {
    let s = study({ 'report-details': { ...cover, facilitator: 'Bo' }, prep: { teamRoster: [member('Bo'), member('Di')] } });
    expect(reportFact(s, 'team')).toMatchObject({ value: cover.team, shared: 'Bo\nDi' });
    s = after(s, editTeamAction(s, (team) => [...team, member('Ed') as never]));
    expect(coverDetailsOf(s)).toMatchObject({ facilitator: 'Bo', team: cover.team });
    expect(teamOf(s).map((m) => m.name)).toEqual(['Bo', 'Di', 'Ann', 'Cy', 'Ed']);
  });

  it('reads Revalidation’s facilitator, which wins on its own screen only', () => {
    let s = study({ revalidation: { meta: { facilitator: 'Flo', notes: 'n' }, mocs: [] } });
    expect(reportFact(s, 'facilitator')).toEqual({ value: 'Flo' });
    s = study({ revalidation: { meta: { facilitator: 'Flo', notes: 'n' }, mocs: [] }, 'report-details': { facilitator: 'Ann' } });
    expect(reportFact(s, 'facilitator')).toEqual({ value: 'Ann' });
    expect(revalidationFacilitator(s)).toEqual({ value: 'Flo', shared: 'Ann' });
    s = after(s, takeSharedOnRevalidation(s));
    expect(revalidationFacilitator(s)).toEqual({ value: 'Ann' });
    expect(held(s, 'revalidation').meta).toEqual({ facilitator: '', notes: 'n' });
  });

  it('reads the people of the oldest studies, with their disciplines', () => {
    const s = study({
      study: { team: [{ name: 'Di', role: 'PSM Safety Lead', discipline: 'EHS/Safety', qualifications: 'CSP' }] },
      governance: { members: [{ name: 'Ed', role: 'Operator', discipline: 'Process', company: '' }] },
      'report-details': { team: 'Gus - Process Engineer (PE, 14 yrs)\nHal, Operator, Gulf Ltd' },
    });
    expect(teamOf(s).map((m) => [m.name, m.discipline, m.company, m.qualifications])).toEqual([
      ['Di', 'EHS/Safety', '', 'CSP'], ['Ed', 'Operations', '', undefined], ['Gus', 'Engineering', '', 'PE, 14 yrs'], ['Hal', 'Operations', 'Gulf Ltd', undefined],
    ]);
  });
});

describe('a session', () => {
  it('offers the team list, then the others who came last time', () => {
    const team = teamOf(study({ prep: { teamRoster: [member('Ann'), member('Bo')] } }));
    const last = [
      { id: '1', name: 'bo', role: '', discipline: 'Maintenance' as const, qualifications: 'PE' },
      { id: '2', name: 'Guest', role: '', discipline: 'Other' as const, qualifications: '' },
    ];
    expect(offeredAttendees(team, last).map((a) => [a.name, a.discipline, a.qualifications])).toEqual([['Ann', 'Engineering', ''], ['Bo', 'Maintenance', 'PE'], ['Guest', 'Other', '']]);
  });

  it('puts a late guest on the team list once', () => {
    const s = after(new Map(), addToTeamAction(new Map(), { name: 'Guest', role: '', discipline: 'Other', company: '' })!);
    expect(addToTeamAction(s, { name: 'guest', role: '', discipline: 'Other', company: '' })).toBeNull();
  });
});
