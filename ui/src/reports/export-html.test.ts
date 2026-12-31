import { describe, expect, test } from 'vitest';
import { escapeHtml, makeInteractiveHtmlReport } from './export-html';
import { toEntries, type Entry } from '../study/model';
import { EMPTY } from '../study/report';

let next = 0;
const entry = (kind: Entry['kind'], more: Partial<Entry> = {}): Entry => ({
  id: `${kind}${next++}`,
  kind,
  parent: null,
  item: null,
  position: next,
  text: '',
  detail: '',
  values: {},
  ...more,
});

function buildRealisticStudy() {
  next = 0;
  const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });

  const matrix = {
    severities: [
      { id: 's1', code: '1', name: 'Minor', description: 'First aid', byCategory: {}, perYear: null },
      { id: 's4', code: '4', name: 'Major', description: 'Severe harm', byCategory: {}, perYear: null },
    ],
    likelihoods: [
      { id: 'l1', code: 'A', name: 'Rare', description: '', byCategory: {}, perYear: 0.001 },
      { id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 },
    ],
    risks: [
      { id: 'low', name: 'Low', color: '#dcfce7', action: 'Accept' },
      { id: 'med', name: 'Medium', color: '#fef08a', action: 'Manage' },
      { id: 'high', name: 'High', color: '#dc2626', action: 'Immediate action required' },
    ],
    categories: [{ id: 'people', name: 'People' }],
    stages: [
      { id: 'before', name: 'Before safeguards' },
      { id: 'after', name: 'After safeguards' },
    ],
    cells: [
      ['low', 'med'],
      ['med', 'high'],
    ],
    severityOnRows: false,
    locked: false,
  };

  const columns = [
    { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    { id: 'risk:before', name: 'Before safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
    { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
    { id: 'risk:after', name: 'After safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
    { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
  ];

  const node1 = entry('node', { text: 'Separator V-101', detail: 'Separate gas/liquid' });
  const node2 = entry('node', { text: 'Pump P-202', detail: 'Boost feed pressure' });

  const dev1 = entry('deviation', { parent: node1.id, text: 'High level' });
  const dev2 = entry('deviation', { parent: node2.id, text: 'No flow' });

  const sg1 = entry('safeguard', { text: 'LSHH-103 independent high-level trip' });
  const rec1 = entry('recommendation', {
    text: 'Verify LSHH-103 proof test interval',
    values: { owner: 'M. Rivera', status: 'Open', dueDate: '2026-09-01', priority: 'High' },
  });
  const rec2 = entry('recommendation', {
    text: 'Install low-flow trip on P-202',
    values: { owner: 'A. Chen', status: 'Closed', dueDate: '2026-06-01', closureDate: '2026-05-20', closureNotes: 'Completed via MOC-14' },
  });

  const cause1 = entry('scenario', {
    parent: dev1.id,
    text: 'LV-101 fails closed',
    detail: 'Liquid carryover to flare',
    values: {
      'risk.before.l': 'l3',
      'risk.before.s.people': 's4',
      'risk.after.l': 'l1',
      'risk.after.s.people': 's4',
    },
  });
  const cause2 = entry('scenario', {
    parent: dev2.id,
    text: 'Suction strainer plugged',
    detail: 'Pump seal damage',
    values: {
      'risk.before.l': 'l1',
      'risk.before.s.people': 's1',
      'risk.after.l': 'l1',
      'risk.after.s.people': 's1',
    },
  });

  const link1 = entry('link', { parent: cause1.id, item: sg1.id });
  const link2 = entry('link', { parent: cause1.id, item: rec1.id });
  const link3 = entry('link', { parent: cause2.id, item: rec2.id });

  const lopaSetup = {
    events: [],
    layers: [],
    modifiers: [],
    checks: [{ id: 'ind', name: 'Independent' }],
    requireChecks: true,
    showModifiers: false,
    numbers: 'probability',
    names: { modifiers: 'Modifiers', layers: 'IPLs' },
    targets: { s4: 1e-4 },
    columns: [],
  };

  const lopa1 = entry('lopa', {
    text: 'V-101 Overfill',
    detail: 'Liquid carryover to flare',
    values: {
      'lopa.from': cause1.id,
      'lopa.event': 'LV-101 fails closed',
      'lopa.frequency': '0.1',
      'lopa.severity': 's4',
    },
  });
  const layer1 = entry('layer', {
    parent: lopa1.id,
    text: 'LSHH-103 trip',
    values: { 'lopa.pfd': '0.01', 'lopa.check.ind': 'true' },
  });

  return toEntries([
    setting('setup:matrix', matrix),
    setting('setup:hazop', { columns, nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] }),
    setting('setup:lopa', lopaSetup),
    setting('setup:report', { ...EMPTY, accent: '#0f6cbd' }),
    setting('setup:report-details', {
      title: 'Unit 100 HAZOP Revalidation',
      client: 'Acme Petrochem',
      site: 'Houston Plant',
      revision: 'Rev 1',
      facilitator: 'Dr. K. Patel',
    }),
    node1,
    node2,
    dev1,
    dev2,
    sg1,
    rec1,
    rec2,
    cause1,
    cause2,
    link1,
    link2,
    link3,
    lopa1,
    layer1,
  ]);
}

describe('makeInteractiveHtmlReport', () => {
  test('generates a self-contained offline HTML document with KPIs, risk heatmap, tabs, print CSS, and footer', () => {
    const entries = buildRealisticStudy();
    const html = makeInteractiveHtmlReport(entries, 'Fallback Title', '2026-12-29');

    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('Unit 100 HAZOP Revalidation');
    expect(html).toContain('Acme Petrochem');
    expect(html).toContain('Generated with Hazwright');

    // Zero external CDN / script / stylesheet / font requests
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/@import\s+url/i);
    expect(html).not.toMatch(/https?:\/\//i);

    // Tabs
    expect(html).toContain('data-tab="summary"');
    expect(html).toContain('data-tab="hazop"');
    expect(html).toContain('data-tab="actions"');
    expect(html).toContain('data-tab="lopa"');
    // No appendices passed -> no appendices tab
    expect(html).not.toContain('data-tab="appendices"');

    // Interactive Pre vs Post vs Side-by-Side matrix controls
    expect(html).toContain('data-mx-mode="pre"');
    expect(html).toContain('data-mx-mode="post"');
    expect(html).toContain('data-mx-mode="both"');
    expect(html).toContain('data-mx-cell="4|C"');
    expect(html).toContain('data-mx-cell="4|A"');

    // Filter controls
    expect(html).toContain('id="hw-search"');
    expect(html).toContain('id="hw-filter-node"');
    expect(html).toContain('id="hw-filter-risk"');
    expect(html).toContain('id="hw-filter-owner"');
    expect(html).toContain('id="hw-filter-status"');

    // KPI counts: 2 nodes, 2 scenarios, 1 high-risk pre, 1 open rec (rec2 is Closed), 1 LOPA gap (0.1*0.01 = 1e-3 > 1e-4)
    expect(html).toContain('1 remaining post-mitigation'.replace('1', '0'));
    expect(html).toContain('of 2 total actions');
    expect(html).toContain('Short by 10×');

    // Print CSS
    expect(html).toContain('@media print');
  });

  test('renders optional Appendices tab with attendance, parking lot, SCE, MOC, and extra appendices', () => {
    const entries = buildRealisticStudy();
    const html = makeInteractiveHtmlReport(entries, 'Unit 100', '2026-12-29', {
      attendanceMarkdown: '## Day 1\n| Name | Role |\n|---|---|\n| K. Patel | Facilitator |',
      parkingLotMarkdown: '- Confirm PSV-101 set pressure\n- Obtain P&ID Rev C',
      sceRows: [
        { tag: 'LSHH-103', name: 'High Level Trip', criticality: 'SIL 2', performanceStandard: 'PS-04' },
      ],
      mocRows: [
        { mocNumber: 'MOC-2026-14', title: 'Add low-flow trip on P-202', status: 'Closed', owner: 'A. Chen' },
      ],
      extraAppendices: [
        { title: 'Process Description', content: 'Feed enters **V-101** at `15 barg`.' },
      ],
    });

    expect(html).toContain('data-tab="appendices"');
    expect(html).toContain('Attendance &amp; Team Sign-In');
    expect(html).toContain('PSI &amp; Parking Lot');
    expect(html).toContain('Safety-Critical Elements (SCE)');
    expect(html).toContain('Management of Change (MOC)');
    expect(html).toContain('Process Description');
    expect(html).toContain('LSHH-103');
    expect(html).toContain('MOC-2026-14');
    expect(html).toContain('<strong>V-101</strong>');
    expect(html).toContain('<code>15 barg</code>');
  });

  test('strictly escapes all dynamic text to prevent XSS across HTML and embedded script', () => {
    const payload = '</script><script>alert("xss")</script><img src=x onerror="evil()">';
    const entries = buildRealisticStudy();
    for (const e of entries.values()) {
      if (e.kind === 'scenario') e.text = `Cause ${payload}`;
      if (e.kind === 'recommendation') {
        e.text = `Rec ${payload}`;
        e.values = { ...e.values, owner: payload };
      }
    }

    const html = makeInteractiveHtmlReport(entries, `Study ${payload}`, '2026-12-29', {
      attendanceMarkdown: `## Team ${payload}`,
      sceRows: [{ tag: payload, name: 'Valve' }],
      extraAppendices: [{ title: payload, content: payload }],
    });

    // The injected raw script/img tags must NEVER appear unescaped
    expect(html).not.toContain('<script>alert("xss")</script>');
    expect(html).not.toContain('<img src=x onerror="evil()">');
    expect(html).toContain(escapeHtml(payload));
  });

  test('handles an empty study gracefully', () => {
    const html = makeInteractiveHtmlReport(new Map(), 'Empty Study', '2026-12-29');
    expect(html).toContain('Empty Study');
    expect(html).toContain('No HAZOP scenarios recorded.');
    expect(html).toContain('No recommendations recorded.');
    expect(html).toContain('No LOPA sheets recorded in this study.');
    expect(html).toContain('Generated with Hazwright');
  });

  test('renders Checklists, Bowties, and What-If/DHA Methodologies tabs when present (B3)', async () => {
    const { BOWTIES_ID } = await import('../worksheets/bowtie');
    const { CHECKLISTS_ID } = await import('../checklists/checklists');
    const { METHODOLOGIES_ID, standardMethodology } = await import('../worksheets/methodologies');

    const entries = buildRealisticStudy();
    entries.set(CHECKLISTS_ID, entry('setup', {
      id: CHECKLISTS_ID,
      detail: JSON.stringify({
        checklists: [{
          id: 'chk-1',
          title: 'Facility Siting Checklist',
          standard: 'API RP 752',
          description: 'Control building review',
          sections: ['Siting'],
          questions: [{
            id: 'q1', section: 'Siting', prompt: 'Are blast walls rated?',
            type: 'yes-no-na', answer: 'yes', status: 'compliant', evidence: 'Report 2026', notes: '', priority: 'low',
          }],
        }],
      }),
    }));
    entries.set(BOWTIES_ID, entry('setup', {
      id: BOWTIES_ID,
      detail: JSON.stringify({
        diagrams: [{
          id: 'bt-1',
          name: 'Separator Overfill Bowtie',
          hazard: { title: 'Hydrocarbon Liquid Inventory', description: 'V-101' },
          topEvent: { title: 'Carryover to Flare', description: 'High level' },
          threats: [{
            id: 't1', title: 'LV-101 fails closed', frequency: '0.1 /yr',
            barriers: [{ id: 'b1', title: 'LSHH-103 Trip', barrierType: 'sis', effectiveness: 'effective', owner: 'I&E', degradationFactors: [] }],
          }],
          consequences: [{
            id: 'c1', title: 'Flare flame-out', severity: '4 Major', riskColor: '#dc2626',
            barriers: [{ id: 'b2', title: 'Flare KO Drum', barrierType: 'passive', effectiveness: 'effective', owner: 'Ops', degradationFactors: [] }],
          }],
        }],
      }),
    }));
    entries.set(METHODOLOGIES_ID, entry('setup', {
      id: METHODOLOGIES_ID,
      detail: JSON.stringify({
        studyMode: 'what-if',
        assessments: [{
          id: 'asmt-wi',
          title: 'Tank Farm What-If Study',
          schema: standardMethodology('what-if'),
          createdAt: '2026-12-29',
          updatedAt: '2026-12-29',
          groups: [{
            id: 'g1',
            name: 'Tank TK-101',
            description: 'Storage',
            rows: [{
              id: 'r1',
              cells: { question: 'What if breather valve freezes?', consequence: 'Tank vacuum collapse', controls: 'Heat tracing', action: 'Add low-temp alarm' },
              riskValues: {},
            }],
          }],
        }],
      }),
    }));

    const html = makeInteractiveHtmlReport(entries, 'Unit 100', '2026-12-29');
    expect(html).toContain('data-tab="checklists"');
    expect(html).toContain('data-tab="bowties"');
    expect(html).toContain('data-tab="methodologies"');
    expect(html).toContain('Facility Siting Checklist (API RP 752)');
    expect(html).toContain('Separator Overfill Bowtie');
    expect(html).toContain('LSHH-103 Trip');
    expect(html).toContain('Tank Farm What-If Study');
    expect(html).toContain('What if breather valve freezes?');
  });

  test('renders multi-consequence causes with rowspan, cause-side columns, page-break print repeat, lettered numbering, and cause/consequence counts', () => {
    const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });
    const matrix = {
      severities: [{ id: 's4', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
      likelihoods: [{ id: 'l3', code: 'C', name: 'Likely', description: '', byCategory: {}, perYear: 0.1 }],
      risks: [{ id: 'high', name: 'High', color: '#dc2626', action: 'Act' }],
      categories: [{ id: 'people', name: 'People' }],
      stages: [{ id: 'before', name: 'Before safeguards' }],
      cells: [['high']],
      severityOnRows: false,
      locked: false,
    };
    const columns = [
      { id: 'cause', name: 'Cause', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'tag', name: 'Equipment Tag', type: 'text', choices: [], width: 'narrow', hidden: false, builtin: false },
      { id: 'consequence', name: 'Consequence', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'risk:before', name: 'Before safeguards', type: 'risk', choices: [], width: 'narrow', hidden: false, builtin: false },
      { id: 'safeguards', name: 'Safeguards', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'recommendations', name: 'Recommendations', type: 'text', choices: [], width: 'normal', hidden: false, builtin: true },
      { id: 'notes', name: 'Notes', type: 'text', choices: [], width: 'normal', hidden: false, builtin: false },
    ];
    const node = entry('node', { text: 'Feed Drum V-101', position: 0 });
    const dev = entry('deviation', { parent: node.id, text: 'High level', position: 0 });
    const c1 = entry('cause', { parent: dev.id, text: 'Level transmitter reads low', position: 0, values: { 'col.tag': 'LT-101' } });
    const s1a = entry('scenario', { parent: c1.id, detail: 'Drum overfills', position: 0, values: { 'risk.before.s.people': 's4', 'risk.before.l': 'l3', 'col.notes': 'High risk' } });
    const s1b = entry('scenario', { parent: c1.id, detail: 'Relief valve lifts to flare', position: 1, values: { 'col.notes': 'Flare load' } });
    const s1c = entry('scenario', { parent: c1.id, detail: 'Carryover to compressor', position: 2 });
    const c2 = entry('cause', { parent: dev.id, text: 'Outlet valve fails closed', position: 1, values: { 'col.tag': 'LV-102' } });
    const s2 = entry('scenario', { parent: c2.id, detail: 'Pipe overpressure', position: 0 });
    const cBlank = entry('cause', { parent: dev.id, text: ' ', position: 2 });
    const sBlank = entry('scenario', { parent: cBlank.id, detail: '', position: 0 });
    const entries = toEntries([
      setting('setup:matrix', matrix),
      setting('setup:hazop', { columns, nodeFields: [], nodeTypes: [], guidewords: [], parameters: [] }),
      setting('setup:report', { ...EMPTY }),
      node, dev, c1, s1a, s1b, s1c, c2, s2, cBlank, sBlank,
    ]);

    const html = makeInteractiveHtmlReport(entries, 'HTML Subrows Study', '2026-12-29');

    // Summary count label: blank cause skipped -> 2 causes, 4 consequences
    expect(html).toContain('2 causes, 4 consequences');

    // Rowspan on No., Node, Deviation, Cause, and cause-side Equipment Tag (5 merged cells for Cause 1 with 3 sub-rows)
    expect(html.match(/rowspan="3"/g)).toHaveLength(5);
    expect(html).toContain('<td rowspan="3" class="mono nowrap cause-span">1.1.1</td>');
    expect(html).toContain('<td rowspan="3" class="cause-span">Level transmitter reads low</td>');
    expect(html).toContain('<td rowspan="3" class="cause-span">LT-101</td>');

    // Numbering rule: a./b./c. only on multi-consequence cause, plain on single-consequence cause
    expect(html).toContain('a. Drum overfills');
    expect(html).toContain('b. Relief valve lifts to flare');
    expect(html).toContain('c. Carryover to compressor');
    expect(html).toContain('data-ref="1.1.1a"');
    expect(html).toContain('data-ref="1.1.1b"');
    expect(html).toContain('data-ref="1.1.1c"');
    expect(html).toContain('data-ref="1.1.2"');
    expect(html).toContain('Pipe overpressure');
    expect(html).not.toContain('a. Pipe overpressure');

    // Page-break repeat markup and @media print CSS rule
    expect(html).toContain('class="cause-repeat" data-repeat-cause="1">1.1.1 — Level transmitter reads low</div>');
    expect(html).toContain('@media print');
    expect(html).toContain('tr.sub-row .cause-repeat{display:block}');
  });

  test('LOPA HTML export blocks Target met while an independence warning is open, keeps math untouched, and restores Target met once justified', () => {
    const setting = (id: string, detail: unknown) => entry('setup', { id, detail: JSON.stringify(detail) });
    const matrix = {
      severities: [{ id: 's1', code: '4', name: 'Major', description: '', byCategory: {}, perYear: null }],
      likelihoods: [{ id: 'l1', code: 'C', name: 'Possible', description: '', byCategory: {}, perYear: 0.01 }],
      risks: [{ id: 'high', name: 'High', color: '#fed7aa', action: '' }],
      categories: [{ id: 'people', name: 'People' }],
      stages: [{ id: 'before', name: 'Before safeguards' }],
      cells: [['high']],
      severityOnRows: false,
      locked: false,
    };
    const lopaSetup = {
      events: [],
      layers: [],
      modifiers: [],
      checks: [{ id: 'ind', name: 'Independent' }],
      requireChecks: true,
      showModifiers: false,
      numbers: 'probability',
      names: { modifiers: 'Modifiers', layers: 'Protection layers' },
      targets: { s1: 0.0001 },
      columns: [],
    };
    const sheet = entry('lopa', {
      text: 'Overpressure Check',
      values: { 'lopa.event': 'Control valve fails open', 'lopa.frequency': '0.1', 'lopa.severity': 's1' },
    });
    const lay1 = entry('layer', {
      parent: sheet.id,
      text: 'Primary credit for PSV-101',
      values: { 'lopa.pfd': '0.01', 'lopa.check.ind': 'true' },
    });
    const lay2 = entry('layer', {
      parent: sheet.id,
      text: 'Backup relief PSV-101',
      values: { 'lopa.pfd': '0.01', 'lopa.check.ind': 'true' },
    });
    const entries = toEntries([
      setting('setup:matrix', matrix),
      setting('setup:lopa', lopaSetup),
      setting('setup:report', { ...EMPTY }),
      sheet,
      lay1,
      lay2,
    ]);

    const openHtml = makeInteractiveHtmlReport(entries, 'Independence HTML Study', '2026-12-30');
    expect(openHtml).not.toContain('Target met');
    expect(openHtml).toContain('Check independence');
    expect(openHtml).toContain('1.00E-05 /yr');
    expect(openHtml).toContain('PSV-101');
    expect(openHtml).toContain('double-counted');

    entries.set(lay2.id, {
      ...lay2,
      values: { ...lay2.values, 'lopa.independentNote': 'Dedicated independent relief nozzle PSV-101B' },
    });
    const justifiedHtml = makeInteractiveHtmlReport(entries, 'Independence HTML Study', '2026-12-30');
    expect(justifiedHtml).toContain('Target met');
    expect(justifiedHtml).toContain('1.00E-05 /yr');
    expect(justifiedHtml).toContain('Dedicated independent relief nozzle PSV-101B');
  });
});

