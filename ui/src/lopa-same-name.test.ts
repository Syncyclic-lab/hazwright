import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { makeInteractiveHtmlReport } from './export-html';
import { makeWorkbook } from './export-xlsx';
import { EMPTY_SETUP, KEY, summarize } from './lopa';
import { buildIndex, toEntries, type Entry, type RoomLopaScreen } from './model';
import { projectProgressRollup } from './projects';
import { discussing } from './projector';
import { auditStudy } from './quality';
import { blocksOf } from './report-content';
import clientHtml from '../../src-tauri/src/lan_room_client.html?raw';

const entry = (id: string, kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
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

type Layer = { name: string; note?: string; pfd?: string };

/** One sheet at 0.1 a year with a target of 1e-4. Every layer has a PFD of 0.01 unless it says otherwise. */
function study(layers: Layer[]) {
  const entries = toEntries([
    entry('setup:matrix', 'setup', { detail: JSON.stringify({ severities: [{ id: 's1', code: '1', name: 'Major' }] }) }),
    entry('setup:lopa', 'setup', { detail: JSON.stringify({ ...EMPTY_SETUP, targets: { s1: 1e-4 } }) }),
    entry('sheet', 'lopa', {
      text: 'Tank overpressure',
      values: { [KEY.event]: 'Pump stops', [KEY.frequency]: '0.1', [KEY.severity]: 's1' },
    }),
    ...layers.map(({ name, note, pfd = '0.01' }, i) =>
      entry(`lay${i + 1}`, 'layer', {
        parent: 'sheet',
        position: i,
        text: name,
        values: { [KEY.pfd]: pfd, ...(note === undefined ? {} : { [KEY.independentNote]: note }) },
      }),
    ),
  ]);
  return { entries, index: buildIndex(entries) };
}
const first = (layers: Layer[]) => {
  const { entries, index } = study(layers);
  return summarize(entries, index)[0]!;
};
const messages = ({ verdict, independenceWarnings }: ReturnType<typeof first>) => [
  ...(verdict.state === 'incomplete' ? [] : verdict.warnings),
  ...independenceWarnings.map((w) => w.message),
];

describe('two layers with the same name on one sheet', () => {
  it('need a justification before the target counts as met, and the maths does not change', () => {
    const open = first([{ name: 'Relief valve' }, { name: ' relief VALVE ' }]);
    expect(open.verdict).toMatchObject({ state: 'check', mitigated: 1e-5 });
    expect(open.independenceWarnings).toMatchObject([
      { kind: 'duplicate-name', layerIds: ['lay1', 'lay2'], resolved: false },
    ]);

    expect(first([{ name: 'Relief valve' }, { name: 'Relief valve', note: '  ' }]).verdict.state).toBe('check');
    const justified = first([{ name: 'Relief valve' }, { name: 'relief valve', note: 'Own nozzle' }]);
    expect(justified.verdict).toMatchObject({ state: 'met', mitigated: 1e-5 });
    expect(messages(justified)).toHaveLength(1);
  });

  it('leaves different names, unnamed layers and layers without credit alone', () => {
    expect(first([{ name: 'Relief valve' }, { name: 'Dike or bund' }]).verdict.state).toBe('met');
    expect(first([{ name: '' }, { name: ' ' }]).verdict.state).toBe('met');
    expect(first([{ name: 'Alarm', pfd: '0.001' }, { name: 'Alarm', pfd: '' }]).verdict.state).toBe('met');
  });

  it('shows one message for a pair, whether or not they share a tag or fall short', () => {
    expect(messages(first([{ name: 'Alarm' }, { name: 'alarm' }]))).toHaveLength(1);
    expect(messages(first([{ name: 'Alarm', pfd: '1' }, { name: 'alarm', pfd: '1' }]))).toHaveLength(1);
    const tagged = first([{ name: 'Relief PSV-101' }, { name: 'relief psv-101' }]);
    expect(messages(tagged)).toHaveLength(1);
    expect(tagged.independenceWarnings[0]!.kind).toBe('duplicate-tag');
  });

  it('asks for a reason on all but one of three', () => {
    const three = (...notes: string[]) =>
      first(['', ...notes].map((note) => ({ name: 'Alarm', note }))).verdict.state;
    expect(three('a', '')).toBe('check');
    expect(three('a', 'b')).toBe('met');
  });

  it('gives the LOPA screen a box for the reason', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { Lopa } = await import('./LopaScreen');
    const render = (layers: Layer[]) =>
      renderToStaticMarkup(
        createElement(Lopa, {
          ...study(layers),
          sheetId: 'sheet',
          restored: null,
          send: () => {},
          onSheet: () => {},
          onDraft: () => {},
          focus: () => {},
          onCause: () => {},
          onSetup: () => {},
        }),
      );
    const open = render([{ name: 'Alarm' }, { name: 'alarm' }]);
    expect(open.match(/aria-label="Why is this independent\?"/g)).toHaveLength(2);
    expect(open).toContain('Same layer counted more than once');
    expect(open).not.toContain('Common-cause with');
    expect(open).not.toContain('Target met');
    const justified = render([{ name: 'Alarm' }, { name: 'alarm', note: 'Own sensor' }]);
    expect(justified).toContain('Target met');
    expect(justified).toContain('Independence justified');
  });

  it('reaches the Word and PDF report, the workbook and the HTML export', () => {
    const open = study([{ name: 'Alarm' }, { name: 'alarm' }]);
    open.entries.set(
      'setup:report',
      entry('setup:report', 'setup', {
        detail: JSON.stringify({ sections: [{ id: 'l', kind: 'lopa', on: true, title: '', text: '' }] }),
      }),
    );
    const report = JSON.stringify(blocksOf(open.entries, 'Study', 'today'));
    const html = makeInteractiveHtmlReport(open.entries, 'Study', '2026-12-31');
    expect(report).toContain('Check independence');
    expect(report).toContain('Independence warning: “Alarm” is counted twice');
    expect(report).not.toContain('Target met');
    const files = unzipSync(makeWorkbook(open.entries, 'Study', '2026-12-31'));
    const workbook = Object.values(files).map((file) => strFromU8(file)).join('');
    expect(workbook).toContain('Check independence');
    expect(workbook).toContain('“Alarm” is counted twice');
    expect(workbook).not.toContain('Target met');
    expect(html).toContain('<span class="status-pill status-open">Check independence</span>');
    expect(html).not.toContain('>Target met<');
  });
});

describe('open independence warnings are counted', () => {
  it('raises one quality warning for a sheet, and the LOPA counts add up', () => {
    const { entries, index } = study([{ name: 'Alarm' }, { name: 'alarm' }]);
    const { findings, health } = auditStudy(entries, index);
    expect(findings.filter((f) => f.rule === 'lopa-open-independence')).toMatchObject([
      { severity: 'warning', category: 'lopa', target: { view: 'lopa', sheetId: 'sheet', cell: `lay1:${KEY.independentNote}` } },
    ]);
    expect(health).toMatchObject({ lopaSheets: 1, lopaMet: 0, lopaCheck: 1, lopaShort: 0, lopaIncomplete: 0 });

    const done = study([{ name: 'Alarm' }, { name: 'alarm', note: 'Own sensor' }]);
    const after = auditStudy(done.entries, done.index);
    expect(after.findings.some((f) => f.rule === 'lopa-open-independence')).toBe(false);
    expect(after.health).toMatchObject({ lopaMet: 1, lopaCheck: 0 });
  });

  it('warns about a sheet that is short as well', () => {
    const { entries, index } = study([{ name: 'Alarm', pfd: '1' }, { name: 'alarm', pfd: '1' }]);
    const { findings, health } = auditStudy(entries, index);
    expect(findings.filter((f) => f.rule === 'lopa-open-independence')).toHaveLength(1);
    expect(health).toMatchObject({ lopaShort: 1, lopaCheck: 0 });
  });

  it('adds up across the studies of a project', () => {
    const ref = { path: '/a', title: 'A', studyMode: 'lopa-only' as const, updatedAt: '', nodes: 0, sheets: 5, met: 1, short: 1 };
    expect(projectProgressRollup({ studies: [{ ...ref, check: 2 }], linkedFiles: [] })).toMatchObject({
      totalMet: 1,
      totalCheck: 2,
      totalShort: 1,
      totalIncomplete: 1,
    });
  });
});

describe('the guest page', () => {
  /** Runs the page's own renderLopaCard with the least DOM it needs, and gives back the markup it wrote. */
  const render = (screen: Partial<RoomLopaScreen>) => {
    const cut = (from: string, to: string) => clientHtml.slice(clientHtml.indexOf(from), clientHtml.indexOf(to));
    const code = `${cut('const esc =', 'async function apiPost')}${cut('function renderLopaCard', 'function renderChecklistCard')}return renderLopaCard(screen);`;
    type Node = { style: object; innerHTML: string; textContent: string; kids: Node[]; appendChild: (kid: Node) => void };
    const createElement = (): Node => {
      const kids: Node[] = [];
      return { style: {}, innerHTML: '', textContent: '', kids, appendChild: (kid) => void kids.push(kid) };
    };
    const markup = (node: Node): string => node.innerHTML + node.kids.map(markup).join('');
    return markup(new Function('document', 'screen', code)({ createElement }, screen) as Node);
  };

  it('shows the verdict note and each warning, escaped', () => {
    const html = render({ verdictText: 'Check independence', verdictNote: 'Note <b>', independenceWarnings: ['One <img>', 'Two'] });
    expect(html).toContain('Note &lt;b&gt;');
    expect(html).toContain('One &lt;img&gt;');
    expect(html).toContain('Two');
    expect(html).toContain('role="status"');
    expect(render({ verdictText: 'Meets target' })).not.toContain('role="status"');
  });

  it('is sent both for a sheet with two layers of the same name', () => {
    const { entries } = study([{ name: 'Alarm' }, { name: 'alarm' }]);
    entries.set('n', entry('n', 'node', { text: 'Tank' })).set('d', entry('d', 'deviation', { parent: 'n', text: 'High level' }));
    const room = discussing(entries, buildIndex(entries), 'Study', entries.get('n')!, entries.get('d')!, '', {
      activeView: 'lopa',
      activeSheetId: 'sheet',
    });
    expect(room.lopaScreen?.verdictNote).toBeTruthy();
    expect(room.lopaScreen?.independenceWarnings).toHaveLength(1);
    expect(render(room.lopaScreen!)).toContain('Alarm');
  });
});
