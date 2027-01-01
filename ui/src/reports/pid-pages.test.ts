import { describe, expect, test, vi } from 'vitest';
import type { Entries, Entry } from '../study/model';
import { emptyPidStudio, PID_ID, type PidMarkup, type PidPhaPin, type PidStudioData } from '../pid/pid-studio';
import { REPORT_ID } from '../study/report';
import { notYetSent, pidImageKey, pidPageDrawer, pidPagesOf, type PageSource } from './pid-pages';

const PAGES = 51;
const setup = (id: string, detail: unknown) => [id, { id, kind: 'setup', text: '', detail: JSON.stringify(detail), values: {} } as unknown as Entry] as const;
const cloud = (page: number, x = 0.2): PidMarkup => ({ id: `m${page}`, docId: 'd', page, kind: 'cloud', color: '#e0201b', layer: 'notes', points: [{ x, y: 0.2 }, { x: 0.5, y: 0.5 }] });

function study({ text = '', markups = [] as PidMarkup[], pidPage = 0, asset = 'a', size = 10 } = {}): Entries {
  const studio: Partial<PidStudioData> = { documents: [{ id: 'd', name: 'Drawings.pdf', pageCount: PAGES, assetId: asset, sizeBytes: size }], markups };
  return new Map([setup(PID_ID, studio), setup(REPORT_ID, { sections: [{ id: 's', kind: 'pid', on: true, title: '', text, newPage: true, pidPage }] })]);
}

/** Stands in for the PDF reader, and counts the pages drawn. */
function fake(bytes = 100, onDraw: (page: number) => void = () => {}) {
  const pages: number[] = [], live = { open: 0, most: 0 };
  const open = vi.fn(async (): Promise<PageSource> => {
    live.most = Math.max(live.most, ++live.open);
    return {
      draw: async (page) => { await Promise.resolve(); pages.push(page); onDraw(page); return { png: new Uint8Array(bytes), width: 1, height: 1 }; },
      close: () => void live.open--,
    };
  });
  return { open, pages, live };
}

describe('drawing P&ID pages for the report', () => {
  test('12 quick edits to the words draw each page once', async () => {
    const pdf = fake(), draw = pidPageDrawer(pdf.open);
    const runs = Array.from({ length: 12 }, (_, i) => draw(study({ text: `edit ${i}` })));
    const all = await Promise.all(runs);
    expect(pdf.pages).toHaveLength(PAGES);
    expect(pdf.open).toHaveBeenCalledTimes(1);
    expect(Object.keys(all[11]!)).toHaveLength(PAGES);
    expect(all[11]![pidImageKey('d', 7)]).toBe(all[0]![pidImageKey('d', 7)]);
  });

  test('only the page whose marks changed is drawn again', async () => {
    const pdf = fake(), draw = pidPageDrawer(pdf.open);
    await draw(study({ markups: [cloud(3), cloud(9)] }));
    pdf.pages.length = 0;
    await draw(study({ markups: [cloud(3), cloud(9, 0.3)] }));
    expect(pdf.pages).toEqual([9]);
  });

  test('a relinked PDF is drawn again', async () => {
    const pdf = fake(), draw = pidPageDrawer(pdf.open);
    await draw(study({ pidPage: 1 }));
    await draw(study({ pidPage: 1, size: 11 }));
    expect(pdf.pages).toEqual([1, 1]);
  });

  test('a cancelled run stops before its next page, and the next run goes on from there', async () => {
    const stop = new AbortController();
    const pdf = fake(100, (page) => page === 5 && stop.abort());
    const draw = pidPageDrawer(pdf.open);
    const first = draw(study({ text: 'a' }), stop.signal), second = draw(study({ text: 'b' }));
    await expect(first).rejects.toThrow();
    expect(Object.keys(await second)).toHaveLength(PAGES);
    expect(pdf.pages).toEqual(Array.from({ length: PAGES }, (_, i) => i + 1));
    expect(pdf.live).toEqual({ open: 0, most: 1 });
  });

  test('a run cancelled while it waits never opens the PDF', async () => {
    const stop = new AbortController(), pdf = fake(), draw = pidPageDrawer(pdf.open);
    const first = draw(study({ pidPage: 1 })), second = draw(study({ pidPage: 2 }), stop.signal);
    stop.abort();
    await first;
    await expect(second).rejects.toThrow();
    expect(pdf.pages).toEqual([1]);
  });

  test('pages no longer shown are let go once they take too much room', async () => {
    const pdf = fake(100), draw = pidPageDrawer(pdf.open, 1000);
    await draw(study()); // all 51 are shown, so all are kept
    await draw(study());
    expect(pdf.pages).toHaveLength(PAGES);
    await draw(study({ pidPage: 1 })); // now 1 is shown and 10 fit
    pdf.pages.length = 0;
    await draw(study());
    expect(pdf.pages).toHaveLength(PAGES - 10);
  });

  test('one page that cannot be drawn does not lose the others', async () => {
    const pdf = fake(100, (page) => { if (page === 2) throw new Error('bad page'); }), draw = pidPageDrawer(pdf.open);
    expect(Object.keys(await draw(study()))).toHaveLength(PAGES - 1);
  });

  test('the PDF builder is sent only the pictures it does not hold', () => {
    const a = { png: new Uint8Array(1), width: 1, height: 1 }, b = { ...a }, c = { ...a };
    expect(notYetSent({ a, b }, {})).toEqual({ a, b });
    expect(Object.keys(notYetSent({ a, b: c }, { a, b }))).toEqual(['b']);
  });
});

describe('which P&ID pages a section shows', () => {
  const studio: PidStudioData = {
    ...emptyPidStudio(),
    documents: [{ id: 'd', name: 'A.pdf', pageCount: 6 }, { id: 'e', name: 'B.pdf', pageCount: 2 }],
    markups: [cloud(2), { ...cloud(3), visible: false }, { ...cloud(4), layer: 'tags' }],
    pins: [{ id: 'p', docId: 'e', page: 1, x: 0, y: 0 } as PidPhaPin],
    layers: { nodes: true, flow: true, tags: false, notes: true },
  };
  const shown = (section: Parameters<typeof pidPagesOf>[1]) => pidPagesOf(studio, section).map((p) => `${p.doc.id}${p.page}`);

  test('marked pages are those with a mark that prints, or a pin', () => {
    expect(shown({ pidMarkedOnly: true })).toEqual(['d2', 'e1']);
    expect(shown({ pidMarkedOnly: true, pidDocId: 'd' })).toEqual(['d2']);
  });
  test('one page, or all of them', () => {
    expect(shown({ pidDocId: 'd', pidPage: 9 })).toEqual(['d6']);
    expect(shown({})).toHaveLength(8);
  });
});
