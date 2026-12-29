// The report builder: choose what goes in on the left, see the pages on the right,
// and save them as a PDF. Every choice is saved in the study as it is made.
// (Named ReportScreen because Windows would mix up Report.tsx and report.ts.)
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { ActionSyncDialog } from './ActionSyncDialog';
import { api, type Action } from './api';
import { DragHandle } from './DragHandle';
import { makeDocx } from './export-docx';
import { makeInteractiveHtmlReport, type InteractiveHtmlExtras } from './export-html';
import { makeWorkbook } from './export-xlsx';
import { Field } from './Field';
import { scientific } from './lopa';
import { buildIndex, type Entries } from './model';
import { auditStudy, qualitySummaryText } from './quality';
import { reportColumns } from './report-content';
import { fromPdf, fromWord, toBase64 } from './report-import';
import { sizeOf } from './report-pdf';
import { Preview } from './report-preview';
import type { Answer, Ask } from './report-worker';
import {
  DETAIL_FIELDS,
  detailsOf,
  nodeKey,
  pictureOf,
  reportOf,
  type Margins,
  type ReportEdit,
  type ReportOption,
  type ReportSetup,
  type Section,
  type Slot,
} from './report';
import { attachmentsOf, formatAttachmentsForReport, revalidationOf } from './revalidation';
import {
  buildAttendanceMatrix,
  formatAttendanceMatrixMarkdown,
  formatParkingLotAppendix,
  sessionsOf,
} from './session-log';
import { buildSceRegister } from './tags';
import { Button } from './ui';
import './report.scss';

type Props = {
  entries: Entries;
  title: string;
  send: (action: Action) => void;
  onExportStudy: () => void;
  onOpenQuality?: () => void;
};

type Made = { bytes: Uint8Array; pages: number };

const today = () => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

/** Asks the worker beside the screen to build the PDF. */
function useBuilder() {
  const worker = useRef<Worker>(null);
  const waiting = useRef(new Map<number, (answer: Answer) => void>());
  const next = useRef(0);

  useEffect(() => {
    const started = new Worker(new URL('./report-worker.ts', import.meta.url), { type: 'module' });
    started.onmessage = ({ data }: MessageEvent<Answer>) => {
      waiting.current.get(data.id)?.(data);
      waiting.current.delete(data.id);
    };
    worker.current = started;
    return () => started.terminate();
  }, []);

  return useMemo(
    () => (entries: Entries, title: string) =>
      new Promise<Made>((resolve, reject) => {
        const id = ++next.current;
        waiting.current.set(id, (answer) => ('error' in answer ? reject(answer.error) : resolve(answer)));
        worker.current!.postMessage({ id, entries, title, today: today() } satisfies Ask);
      }),
    [],
  );
}

/** A box for several lines. Like `Field`, it saves when the cursor leaves it. */
function Lines({ label, value, onCommit }: { label: string; value: string; onCommit: (text: string) => void }) {
  const [text, setText] = useState(value);
  const saved = useRef(value);
  useEffect(() => {
    if (saved.current !== value) {
      setText((current) => (current === saved.current ? value : current));
      saved.current = value;
    }
  }, [value]);
  return (
    <textarea
      aria-label={label}
      rows={4}
      value={text}
      data-dirty={text !== value || undefined}
      onChange={(event) => setText(event.target.value)}
      onBlur={(event) => {
        if (document.activeElement === event.currentTarget) return; // only the window lost focus
        if (text.trim() !== value) onCommit(text.trim());
      }}
      onKeyDown={(event) => event.key === 'Escape' && setText(value)}
    />
  );
}

/** The browser's colour box reports every shade passed over. Only the final one is saved. */
function Colour({ value, onCommit }: { value: string; onCommit: (colour: string) => void }) {
  const box = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    const input = box.current!;
    const done = () => commit.current(input.value);
    input.addEventListener('change', done);
    return () => input.removeEventListener('change', done);
  }, [value]);
  return <input ref={box} key={value} type="color" aria-label="Accent colour" defaultValue={value} />;
}

/** A button that opens the computer's file chooser. */
function Choose({ accept, onFile, children }: { accept: string; onFile: (file: File) => void; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const chosen = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = ''; // so the same file can be chosen again
    if (file) onFile(file);
  };
  return (
    <>
      <Button onClick={() => input.current!.click()}>{children}</Button>
      <input ref={input} className="sr-only" tabIndex={-1} type="file" accept={accept} onChange={chosen} />
    </>
  );
}

const MARGINS: { option: ReportOption; side: keyof Margins; label: string }[] = [
  { option: 'marginTop', side: 'top', label: 'Top' },
  { option: 'marginBottom', side: 'bottom', label: 'Bottom' },
  { option: 'marginLeft', side: 'left', label: 'Left' },
  { option: 'marginRight', side: 'right', label: 'Right' },
];

const safeBaseName = (name: string) => name.replace(/[<>:"/\\|?*]/g, ' ').trim() || 'study';

function inferImageMime(file: File): string {
  if (file.type === 'image/png' || file.type === 'image/jpeg') return file.type;
  if (/\.png$/i.test(file.name)) return 'image/png';
  if (/\.jpe?g$/i.test(file.name)) return 'image/jpeg';
  return file.type;
}

export function ReportScreen({ entries, title, send, onExportStudy, onOpenQuality }: Props) {
  const report = reportOf(entries);
  const details = detailsOf(entries);
  const edit = (change: ReportEdit) => send({ do: 'report', edit: change });
  const set = (option: ReportOption, value: string) => edit({ change: 'set', option, value });
  const build = useBuilder();

  const index = useMemo(() => buildIndex(entries), [entries]);
  const quality = useMemo(() => auditStudy(entries, index), [entries, index]);

  // The newest study, for work that finishes after the person has made more changes.
  const latest = useRef(entries);
  latest.current = entries;

  const [made, setMade] = useState<Made>();
  const [madeFor, setMadeFor] = useState<Entries>();
  const [drawing, setDrawing] = useState(true);
  const [said, setSaid] = useState('');
  const [problem, setProblem] = useState('');
  const [imported, setImported] = useState<string[]>([]);
  const [actionSyncOpen, setActionSyncOpen] = useState(false);

  // Builds the pages again a moment after the last change.
  useEffect(() => {
    let stale = false;
    setDrawing(true);
    const timer = setTimeout(() => {
      build(entries, title).then(
        (next) => {
          if (stale) return;
          setMade(next);
          setMadeFor(entries);
          setDrawing(false);
          setProblem('');
        },
        (reason) => {
          if (stale) return;
          setDrawing(false);
          setProblem(`The report could not be built: ${reason}`);
        },
      );
    }, 350);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [entries, title, build]);

  const attempt = async (work: () => Promise<void>) => {
    setProblem('');
    try {
      await work();
    } catch (reason) {
      setProblem(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const exportPdf = () =>
    attempt(async () => {
      setSaid('');
      const name = detailsOf(latest.current).title || title;
      const path = await api.pickReportFile(`${safeBaseName(name)} report.pdf`);
      if (!path) return;
      const current = latest.current;
      let built: Made;
      if (!drawing && made && madeFor === current) {
        built = made;
      } else {
        setSaid('Building the PDF…');
        built = await build(current, title);
      }
      await api.savePdf(path, built.bytes);
      setSaid(`Saved ${built.pages} ${built.pages === 1 ? 'page' : 'pages'} to ${path}.`);
    }).finally(() => setSaid((s) => (s.startsWith('Building') ? '' : s)));

  const exportXlsx = () =>
    attempt(async () => {
      setSaid('');
      const current = latest.current;
      const name = detailsOf(current).title || title;
      const path = await api.pickExportFile(`${safeBaseName(name)}.xlsx`, 'Excel workbook', 'xlsx');
      if (!path) return;
      setSaid('Building the workbook…');
      const bytes = makeWorkbook(current, title, today());
      await api.saveBytes(path, bytes);
      setSaid(`Saved Excel workbook to ${path}.`);
    }).finally(() => setSaid((s) => (s.startsWith('Building') ? '' : s)));

  const exportDocx = () =>
    attempt(async () => {
      setSaid('');
      const current = latest.current;
      const name = detailsOf(current).title || title;
      const path = await api.pickExportFile(`${safeBaseName(name)} report.docx`, 'Word document', 'docx');
      if (!path) return;
      setSaid('Building the Word document…');
      const bytes = makeDocx(current, title, today());
      await api.saveBytes(path, bytes);
      setSaid(`Saved Word document to ${path}.`);
    }).finally(() => setSaid((s) => (s.startsWith('Building') ? '' : s)));

  const exportHtml = () =>
    attempt(async () => {
      setSaid('');
      const current = latest.current;
      const name = detailsOf(current).title || title;
      const suggested = `${safeBaseName(name)} report.html`;
      setSaid('Building interactive HTML report…');

      const sessionData = sessionsOf(current);
      const attendanceMarkdown =
        sessionData.sessions.length > 0
          ? formatAttendanceMatrixMarkdown(buildAttendanceMatrix(sessionData, current))
          : undefined;
      const parkingLotMarkdown =
        sessionData.parkingLot.length > 0 ? formatParkingLotAppendix(sessionData, current) : undefined;
      const sceRows = buildSceRegister(current, buildIndex(current)).map((row) => ({
        Tag: row.tag,
        Category: row.category,
        'ISA Loop': row.loopFamily,
        Nodes: row.nodes.map((n) => `Node ${n.nodeNumber}: ${n.nodeName}`).join(', '),
        Safeguards: String(row.safeguardCount),
        'LOPA IPLs': String(row.lopaIplCount),
        'Lowest PFD': row.lowestPfd !== null ? scientific(row.lowestPfd) : '—',
        'Max RRF': row.maxRrf !== null ? `${row.maxRrf}×` : '—',
        Warnings: row.warningCount > 0 ? `${row.warningCount}` : 'OK',
        'Performance Standard': row.performanceStandard,
      }));
      const mocRows = revalidationOf(current).mocs.map((m) => ({
        'MOC #': m.mocNumber || '—',
        Title: m.title,
        Date: m.date || '—',
        Status: m.status,
        'Affected Nodes': m.affectedNodes || '—',
        Reviewer: m.reviewer || '—',
        Summary: m.summary || '—',
      }));
      const extraAppendices = formatAttachmentsForReport(attachmentsOf(current)).sections.map((sec) => {
        const parts: string[] = [];
        if (sec.description) parts.push(sec.description);
        if (sec.rawMarkdown) {
          parts.push(sec.rawMarkdown);
        } else if (sec.table) {
          const header = `| ${sec.table.headers.join(' | ')} |`;
          const sep = `| ${sec.table.headers.map(() => '---').join(' | ')} |`;
          const rows = sec.table.rows.map((r) => `| ${r.join(' | ')} |`);
          parts.push([header, sep, ...rows].join('\n'));
        } else if (sec.paragraphs?.length) {
          parts.push(sec.paragraphs.join('\n\n'));
        }
        return {
          title: `${sec.appendixLabel}: ${sec.title}`,
          content: parts.join('\n\n'),
        };
      });
      const extras: InteractiveHtmlExtras = {
        ...(attendanceMarkdown ? { attendanceMarkdown } : {}),
        ...(parkingLotMarkdown ? { parkingLotMarkdown } : {}),
        ...(sceRows.length > 0 ? { sceRows } : {}),
        ...(mocRows.length > 0 ? { mocRows } : {}),
        ...(extraAppendices.length > 0 ? { extraAppendices } : {}),
      };

      const html = makeInteractiveHtmlReport(current, title, today(), extras);
      const bytes = new TextEncoder().encode(html);

      const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
      if (isTauri) {
        const path = await api.pickExportFile(suggested, 'Interactive HTML report', 'html');
        if (!path) return;
        await api.saveBytes(path, bytes);
        setSaid(`Saved interactive HTML report to ${path}.`);
      } else {
        const blob = new Blob([bytes], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = suggested;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setSaid(`Downloaded ${suggested}.`);
      }
    }).finally(() => setSaid((s) => (s.startsWith('Building') ? '' : s)));

  const takeTemplate = (file: File) =>
    attempt(async () => {
      setImported([]);
      if (file.size > 25_000_000) throw new Error('That template is over 25 MB. Use a smaller file.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pdf = /\.pdf$/i.test(file.name);
      const current = reportOf(latest.current);
      const found = pdf ? await fromPdf(bytes, file.name, current) : fromWord(bytes, current);
      edit({ change: 'replace', setup: found.setup, pictures: found.pictures });
      setImported(found.notes);
    });

  const takeLogo = (file: File) =>
    attempt(async () => {
      if (file.size > 5_000_000) throw new Error('That picture is over 5 MB. Use a smaller one.');
      const mime = inferImageMime(file);
      if (mime !== 'image/png' && mime !== 'image/jpeg') {
        throw new Error('Only PNG and JPEG logos can be used.');
      }
      const data = toBase64(new Uint8Array(await file.arrayBuffer()));
      edit({ change: 'picture', slot: 'logo', picture: { name: file.name, mime, data } });
    });

  const size = sizeOf(report);
  const issueCount = quality.counts.error + quality.counts.warning;

  return (
    <div className="report">
      <aside className="report-choices" aria-label="Report choices">
        <div className="report-actions">
          <Button kind="primary" onClick={exportPdf}>
            Export PDF
          </Button>
          <Button onClick={exportXlsx}>Export Excel (.xlsx)</Button>
          <Button onClick={exportDocx}>Export Word (.docx)</Button>
          <Button onClick={exportHtml}>Export Interactive HTML</Button>
          <Button onClick={() => setActionSyncOpen(true)}>Sync Action Tracker (.xlsx)</Button>
          <Button onClick={onExportStudy} title="One file holding the whole study, to open in Hazwright on any PC">
            Export study file
          </Button>
          <p role="status">{said}</p>
          {problem && (
            <p role="alert" className="report-problem">
              {problem}
            </p>
          )}
          {issueCount > 0 && (
            <div className="report-notes" role="status">
              <p>
                <strong>Quality check:</strong> {qualitySummaryText(quality.counts)}
              </p>
              {onOpenQuality && (
                <Button kind="subtle" onClick={onOpenQuality}>
                  Review quality checks
                </Button>
              )}
            </div>
          )}
        </div>

        <section>
          <h2>Start from your own file</h2>
          <p className="hint">
            A Word file (.docx) brings its headings, words, logo, header and margins. A PDF is used as letterhead: your
            report prints on top of it.
          </p>
          <Choose accept=".docx,.dotx,.pdf" onFile={takeTemplate}>
            Import a Word or PDF template
          </Choose>
          {imported.length > 0 && (
            <ul className="report-notes">
              {imported.map((note) => (
                <li key={note}>{note}</li>
              ))}
              <li>Undo puts the old layout back.</li>
            </ul>
          )}
          <Attached entries={entries} report={report} slot="letterhead" label="Letterhead" edit={edit} />
          <Attached entries={entries} report={report} slot="logo" label="Logo" edit={edit}>
            <Choose accept="image/png,image/jpeg" onFile={takeLogo}>
              {report.logo ? 'Change logo' : 'Add a logo'}
            </Choose>
          </Attached>
        </section>

        <section>
          <h2>Sections</h2>
          <ul className="report-sections drag-list">
            {report.sections.map((section, i) => (
              <li key={section.id}>
                <DragHandle
                  name={section.title}
                  index={i}
                  count={report.sections.length}
                  onMove={(from, to) => edit({ change: 'moveSection', id: report.sections[from]!.id, to })}
                />
                <input
                  type="checkbox"
                  aria-label={`Include ${section.title}`}
                  checked={section.on}
                  onChange={(e) =>
                    edit({ change: 'setSection', id: section.id, field: 'on', value: String(e.target.checked) })
                  }
                />
                <SectionChoices entries={entries} report={report} section={section} edit={edit} />
              </li>
            ))}
          </ul>
          <Button onClick={() => edit({ change: 'addSection' })}>Add a section</Button>
        </section>

        <section>
          <h2>Cover of this study</h2>
          <div className="report-fields">
            {DETAIL_FIELDS.map(({ key, label, long }) => {
              const value = details[key] ?? '';
              const commit = (next: string) => edit({ change: 'detail', key, value: next });
              return (
                <label key={key} className={long ? 'wide' : undefined}>
                  {label}
                  {long ? (
                    <Lines label={label} value={value} onCommit={commit} />
                  ) : (
                    <Field
                      label={label}
                      value={value}
                      placeholder={key === 'title' ? title : key === 'date' ? today() : ''}
                      onCommit={commit}
                    />
                  )}
                </label>
              );
            })}
          </div>
        </section>

        <section>
          <h2>Page and style</h2>
          <div className="report-fields">
            <label>
              Paper
              <select value={report.paper} onChange={(e) => set('paper', e.target.value)}>
                <option value="letter">Letter</option>
                <option value="a4">A4</option>
              </select>
            </label>
            <label>
              Way up
              <select value={String(report.landscape)} onChange={(e) => set('landscape', e.target.value)}>
                <option value="true">Landscape</option>
                <option value="false">Portrait</option>
              </select>
            </label>
            {MARGINS.map(({ option, side, label }) => (
              <label key={side}>
                {label} margin, mm
                <Field
                  label={`${label} margin`}
                  value={String(report.margins[side])}
                  onCommit={(v) => set(option, v)}
                />
              </label>
            ))}
            <label>
              Accent colour
              <Colour value={report.accent} onCommit={(colour) => set('accent', colour)} />
            </label>
            <label className="tick">
              <input
                type="checkbox"
                checked={report.pageNumbers}
                onChange={(e) => set('pageNumbers', String(e.target.checked))}
              />
              Page numbers
            </label>
            <label className="wide">
              Header
              <Field label="Header" value={report.header} onCommit={(v) => set('header', v)} />
            </label>
            <label className="wide">
              Footer
              <Field label="Footer" value={report.footer} onCommit={(v) => set('footer', v)} />
            </label>
          </div>
          <p className="hint">
            In a header, footer or section, {'{{title}}'}, {'{{client}}'}, {'{{site}}'}, {'{{project}}'},{' '}
            {'{{revision}}'}, {'{{date}}'} and {'{{facilitator}}'} are filled in from the cover details.
          </p>
          <p className="hint">
            To use this layout in another study, save the setup in Study setup, under Save or load.
          </p>
        </section>
      </aside>

      <main className="report-preview">
        <p className="report-count" role="status">
          {drawing ? 'Building the pages…' : made ? `${made.pages} ${made.pages === 1 ? 'page' : 'pages'}` : ''}
        </p>
        <Preview bytes={made?.bytes} ratio={size.width / size.height} />
      </main>
      {actionSyncOpen && (
        <ActionSyncDialog
          entries={entries}
          studyTitle={details.title || title}
          onApply={(action) => send(action)}
          onClose={() => setActionSyncOpen(false)}
        />
      )}
    </div>
  );
}

type AttachedProps = {
  entries: Entries;
  report: ReportSetup;
  slot: Slot;
  label: string;
  edit: (change: ReportEdit) => void;
  children?: ReactNode;
};

/** The logo or letterhead in use, by its file name. */
function Attached({ entries, report, slot, label, edit, children }: AttachedProps) {
  const picture = pictureOf(entries, report[slot]);
  return (
    <div className="report-attached">
      <span>
        {label}: <strong>{picture ? picture.name : 'none'}</strong>
      </span>
      {children}
      {picture && (
        <Button kind="subtle" onClick={() => edit({ change: 'picture', slot, picture: null })}>
          Remove {label.toLowerCase()}
        </Button>
      )}
    </div>
  );
}

/** What can be changed about one section, behind its name. */
function SectionChoices(props: {
  entries: Entries;
  report: ReportSetup;
  section: Section;
  edit: (change: ReportEdit) => void;
}) {
  const { entries, report, section, edit } = props;
  const set = (field: 'title' | 'text' | 'newPage', value: string) =>
    edit({ change: 'setSection', id: section.id, field, value });
  return (
    <details>
      <summary>{section.title || 'No title'}</summary>
      <div className="report-section">
        <label>
          {section.kind === 'cover' ? 'Line above the title' : 'Heading'}
          <Field label="Section heading" value={section.title} onCommit={(v) => set('title', v)} />
        </label>
        {section.kind !== 'contents' && (
          <label>
            {section.kind === 'text' ? 'Words' : 'Words above'}
            <Lines label="Section words" value={section.text} onCommit={(v) => set('text', v)} />
          </label>
        )}
        {section.kind !== 'cover' && section.kind !== 'contents' && (
          <label className="tick">
            <input
              type="checkbox"
              checked={section.newPage}
              onChange={(e) => set('newPage', String(e.target.checked))}
            />
            Start on a new page
          </label>
        )}
        {section.kind === 'hazop' && <Worksheet entries={entries} report={report} edit={edit} />}
        {section.kind === 'text' && (
          <>
            <p className="hint">A section with no words is left out of the report.</p>
            <Button kind="danger" onClick={() => edit({ change: 'removeSection', id: section.id })}>
              Remove section
            </Button>
          </>
        )}
      </div>
    </details>
  );
}

/** Which columns and nodes of the HAZOP the report prints. */
function Worksheet({ entries, report, edit }: Omit<Parameters<typeof SectionChoices>[0], 'section'>) {
  const details = detailsOf(entries);
  const tick = (label: string, checked: boolean, onChange: (on: boolean) => void, key = label) => (
    <label key={key} className="tick">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
  return (
    <>
      <fieldset>
        <legend>Columns</legend>
        {reportColumns(entries).map((column) =>
          tick(
            column.name,
            !report.leftOutColumns.includes(column.id),
            (on) => edit({ change: 'column', id: column.id, on }),
            column.id,
          ),
        )}
      </fieldset>
      <fieldset>
        <legend>Nodes</legend>
        {buildIndex(entries).nodes.map((node) =>
          tick(
            node.text || 'Unnamed node',
            details[nodeKey(node.id)] !== 'out',
            (on) => edit({ change: 'detail', key: nodeKey(node.id), value: on ? '' : 'out' }),
            node.id,
          ),
        )}
      </fieldset>
      {tick('List deviations that have no causes', report.emptyDeviations, (on) =>
        edit({ change: 'set', option: 'emptyDeviations', value: String(on) }),
      )}
    </>
  );
}
