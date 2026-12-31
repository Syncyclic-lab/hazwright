// The report builder: choose what goes in on the left, see the pages on the right, and save as PDF/Word/Excel/HTML.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { api, type Action } from './api';
import { appearanceOf } from './appearance';
import { DragHandle } from './DragHandle';
import type { InteractiveHtmlExtras } from './export-html';
import { Field } from './Field';
import { layout, setupOf as hazopOf } from './hazop';
import { useSyncedText } from './hooks/useSyncedText';
import { scientific } from './lopa';
import { buildIndex, type Entries } from './model';
import { renderReportPidImages, type RenderedReportImage } from './pid-render';
import { pidStudioOf } from './pid-studio';
import { auditStudy, qualitySummaryText } from './quality';
import type { Answer, Ask } from './report-worker';
import {
  DETAIL_FIELDS, detailsOf, isRepeatableSection, nodeKey, pictureOf, reportOf,
  type Margins, type Orientation, type Paper, type ReportEdit, type ReportOption, type ReportSetup, type Section, type SectionField, type SectionKind, type Slot, type TextAlign,
} from './report';
import { matrixOf } from './risk';
import { buildAttendanceMatrix, formatAttendanceMatrixMarkdown, formatParkingLotAppendix, sessionsOf } from './session-log';
import { buildSceRegister } from './tags';
import { Button } from './ui';
import './report.scss';

const LazyPreview = lazy(() => import('./report-preview').then((m) => ({ default: m.Preview })));
const LazyActionSyncDialog = lazy(() => import('./ActionSyncDialog').then((m) => ({ default: m.ActionSyncDialog })));

const PAPER_POINTS: Record<Paper, { width: number; height: number }> = {
  letter: { width: 612, height: 792 },
  a4: { width: 595.28, height: 841.89 },
};
const pageSizeOf = (r: Pick<ReportSetup, 'paper' | 'landscape'>) => {
  const { width, height } = PAPER_POINTS[r.paper];
  return r.landscape ? { width: height, height: width } : { width, height };
};

type Props = {
  entries: Entries;
  title: string;
  send: (action: Action) => void;
  onExportStudy: () => void;
  onOpenQuality?: () => void;
};
type Made = { bytes: Uint8Array; pages: number };

const today = () => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
const safeBaseName = (name: string) => name.replace(/[<>:"/\\|?*]/g, ' ').trim() || 'study';

function inferImageMime(file: File): string {
  if (file.type === 'image/png' || file.type === 'image/jpeg') return file.type;
  if (/\.png$/i.test(file.name)) return 'image/png';
  if (/\.jpe?g$/i.test(file.name)) return 'image/jpeg';
  return file.type;
}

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
    () => (entries: Entries, title: string, images?: Record<string, RenderedReportImage>) =>
      new Promise<Made>((resolve, reject) => {
        const id = ++next.current;
        waiting.current.set(id, (a) => ('error' in a ? reject(a.error) : resolve(a)));
        worker.current!.postMessage({ id, entries, title, today: today(), images } satisfies Ask);
      }),
    [],
  );
}

function Lines({ label, value, onCommit, placeholder }: { label: string; value: string; onCommit: (text: string) => void; placeholder?: string }) {
  const [text, setText] = useSyncedText(value);
  return (
    <textarea
      aria-label={label}
      rows={4}
      value={text}
      placeholder={placeholder}
      data-dirty={text !== value || undefined}
      onChange={(e) => setText(e.target.value)}
      onBlur={(e) => {
        if (document.activeElement !== e.currentTarget && text.trim() !== value) onCommit(text.trim());
      }}
      onKeyDown={(e) => e.key === 'Escape' && setText(value)}
    />
  );
}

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

function Choose({ accept, onFile, children }: { accept: string; onFile: (file: File) => void; children: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button onClick={() => input.current!.click()}>{children}</Button>
      <input
        ref={input}
        className="sr-only"
        tabIndex={-1}
        type="file"
        accept={accept}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onFile(file);
        }}
      />
    </>
  );
}

const MARGINS: { option: ReportOption; side: keyof Margins; label: string }[] = [
  { option: 'marginTop', side: 'top', label: 'Top' },
  { option: 'marginBottom', side: 'bottom', label: 'Bottom' },
  { option: 'marginLeft', side: 'left', label: 'Left' },
  { option: 'marginRight', side: 'right', label: 'Right' },
];

export function ReportScreen({ entries, title, send, onExportStudy, onOpenQuality }: Props) {
  const report = reportOf(entries);
  const details = detailsOf(entries);
  const edit = (change: ReportEdit) => send({ do: 'report', edit: change });
  const set = (option: ReportOption, value: string) => edit({ change: 'set', option, value });
  const build = useBuilder();

  const index = useMemo(() => buildIndex(entries), [entries]);
  const quality = useMemo(() => auditStudy(entries, index), [entries, index]);
  const studyAppearance = useMemo(() => appearanceOf(entries), [entries]);

  const latest = useRef(entries);
  latest.current = entries;

  const [made, setMade] = useState<Made>();
  const [madeFor, setMadeFor] = useState<Entries>();
  const [drawing, setDrawing] = useState(true);
  const [said, setSaid] = useState('');
  const [problem, setProblem] = useState('');
  const [imported, setImported] = useState<string[]>([]);
  const [actionSyncOpen, setActionSyncOpen] = useState(false);
  const [openSectionId, setOpenSectionId] = useState<string | null>(null);
  const prevSectionIdsRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    const prev = prevSectionIdsRef.current;
    if (!prev) return;
    const added = report.sections.find((s) => !prev.has(s.id));
    if (!added) return;
    prevSectionIdsRef.current = null;
    setOpenSectionId(added.id);
    requestAnimationFrame(() => {
      const li = document.querySelector<HTMLElement>(`li[data-section-id="${CSS.escape(added.id)}"]`);
      li?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, [report.sections]);

  const insertBlock = (kind: SectionKind, blockTitle: string, orientation?: Orientation) => {
    prevSectionIdsRef.current = new Set(report.sections.map((s) => s.id));
    edit({
      change: 'addBlock',
      kind,
      title: blockTitle,
      ...(orientation ? { orientation } : {}),
      ...(openSectionId ? { after: openSectionId } : {}),
    });
  };

  useEffect(() => {
    let stale = false;
    setDrawing(true);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const images = await renderReportPidImages(entries);
          if (stale) return;
          const next = await build(entries, title, images);
          if (stale) return;
          setMade(next);
          setMadeFor(entries);
          setDrawing(false);
          setProblem('');
        } catch (reason) {
          if (stale) return;
          setDrawing(false);
          setProblem(`The report could not be built: ${reason}`);
        }
      })();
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

  const runExport = (work: () => Promise<void>) =>
    attempt(work).finally(() => setSaid((s) => (s.startsWith('Building') ? '' : s)));

  const currentBase = () => safeBaseName(detailsOf(latest.current).title || title);

  const exportPdf = () =>
    runExport(async () => {
      setSaid('');
      const path = await api.pickReportFile(`${currentBase()} report.pdf`);
      if (!path) return;
      const cur = latest.current;
      let built: Made;
      if (!drawing && made && madeFor === cur) built = made;
      else {
        setSaid('Building the PDF…');
        const images = await renderReportPidImages(cur);
        built = await build(cur, title, images);
      }
      await api.savePdf(path, built.bytes);
      setSaid(`Saved ${built.pages} ${built.pages === 1 ? 'page' : 'pages'} to ${path}.`);
    });

  const exportOoxml = (suffix: string, label: string, ext: string, building: string, make: (cur: Entries) => Promise<Uint8Array>) =>
    runExport(async () => {
      setSaid('');
      const cur = latest.current;
      const path = await api.pickExportFile(`${safeBaseName(detailsOf(cur).title || title)}${suffix}`, label, ext);
      if (!path) return;
      setSaid(building);
      await api.saveBytes(path, await make(cur));
      setSaid(`Saved ${label} to ${path}.`);
    });

  const exportXlsx = () =>
    exportOoxml('.xlsx', 'Excel workbook', 'xlsx', 'Building the workbook…', async (cur) => {
      const { makeWorkbook } = await import('./export-xlsx');
      return makeWorkbook(cur, title, today());
    });

  const exportDocx = () =>
    exportOoxml(' report.docx', 'Word document', 'docx', 'Building the Word document…', async (cur) => {
      const [{ makeDocx }, images] = await Promise.all([import('./export-docx'), renderReportPidImages(cur)]);
      return makeDocx(cur, title, today(), images);
    });

  const exportHtml = () =>
    runExport(async () => {
      setSaid('');
      const cur = latest.current;
      const suggested = `${safeBaseName(detailsOf(cur).title || title)} report.html`;
      setSaid('Building interactive HTML report…');
      const [{ makeInteractiveHtmlReport }, { attachmentsOf, formatAttachmentsForReport, revalidationOf }] =
        await Promise.all([import('./export-html'), import('./revalidation')]);

      const sessionData = sessionsOf(cur);
      const attendanceMarkdown = sessionData.sessions.length ? formatAttendanceMatrixMarkdown(buildAttendanceMatrix(sessionData, cur)) : undefined;
      const parkingLotMarkdown = sessionData.parkingLot.length ? formatParkingLotAppendix(sessionData, cur) : undefined;
      const sceRows = buildSceRegister(cur, buildIndex(cur)).map((row) => ({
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
      const mocRows = revalidationOf(cur).mocs.map((m) => ({
        'MOC #': m.mocNumber || '—',
        Title: m.title,
        Date: m.date || '—',
        Status: m.status,
        'Affected Nodes': m.affectedNodes || '—',
        Reviewer: m.reviewer || '—',
        Summary: m.summary || '—',
      }));
      const extraAppendices = formatAttachmentsForReport(attachmentsOf(cur)).sections.map((sec) => {
        const parts: string[] = [];
        if (sec.description) parts.push(sec.description);
        if (sec.rawMarkdown) parts.push(sec.rawMarkdown);
        else if (sec.table) {
          parts.push(
            [
              `| ${sec.table.headers.join(' | ')} |`,
              `| ${sec.table.headers.map(() => '---').join(' | ')} |`,
              ...sec.table.rows.map((r) => `| ${r.join(' | ')} |`),
            ].join('\n'),
          );
        } else if (sec.paragraphs?.length) parts.push(sec.paragraphs.join('\n\n'));
        return { title: `${sec.appendixLabel}: ${sec.title}`, content: parts.join('\n\n') };
      });
      const extras: InteractiveHtmlExtras = {
        ...(attendanceMarkdown ? { attendanceMarkdown } : {}),
        ...(parkingLotMarkdown ? { parkingLotMarkdown } : {}),
        ...(sceRows.length ? { sceRows } : {}),
        ...(mocRows.length ? { mocRows } : {}),
        ...(extraAppendices.length ? { extraAppendices } : {}),
      };

      const bytes = new TextEncoder().encode(makeInteractiveHtmlReport(cur, title, today(), extras));
      if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
        const path = await api.pickExportFile(suggested, 'Interactive HTML report', 'html');
        if (!path) return;
        await api.saveBytes(path, bytes);
        setSaid(`Saved interactive HTML report to ${path}.`);
      } else {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'text/html;charset=utf-8' }));
        const a = Object.assign(document.createElement('a'), { href: url, download: suggested });
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setSaid(`Downloaded ${suggested}.`);
      }
    });

  const takeTemplate = (file: File) =>
    attempt(async () => {
      setImported([]);
      if (file.size > 25_000_000) throw new Error('That template is over 25 MB. Use a smaller file.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { fromPdf, fromWord } = await import('./report-import');
      const cur = reportOf(latest.current);
      const found = /\.pdf$/i.test(file.name) ? await fromPdf(bytes, file.name, cur) : fromWord(bytes, cur);
      edit({ change: 'replace', setup: found.setup, pictures: found.pictures });
      setImported(found.notes);
    });

  const takeLogo = (file: File) =>
    attempt(async () => {
      if (file.size > 5_000_000) throw new Error('That picture is over 5 MB. Use a smaller one.');
      const mime = inferImageMime(file);
      if (mime !== 'image/png' && mime !== 'image/jpeg') throw new Error('Only PNG and JPEG logos can be used.');
      const { toBase64 } = await import('./report-import');
      edit({ change: 'picture', slot: 'logo', picture: { name: file.name, mime, data: toBase64(new Uint8Array(await file.arrayBuffer())) } });
    });

  const size = pageSizeOf(report);
  const issueCount = quality.counts.error + quality.counts.warning;

  return (
    <div className="report">
      <aside className="report-choices" aria-label="Report choices">
        <div className="report-actions">
          <Button kind="primary" onClick={exportPdf}>Export PDF</Button>
          <Button onClick={exportXlsx}>Export Excel (.xlsx)</Button>
          <Button onClick={exportDocx}>Export Word (.docx)</Button>
          <Button onClick={exportHtml}>Export Interactive HTML</Button>
          <Button onClick={() => setActionSyncOpen(true)}>Sync Action Tracker (.xlsx)</Button>
          <Button onClick={onExportStudy} title="One file holding the whole study, to open in Hazwright on any PC">Export study file</Button>
          <p className="hint">Excel is for sharing (re-import omits LOPA, custom ranks/colours &amp; rec owner/due/status). Use “Export study file” (.hazw) for a full backup.</p>
          <p role="status">{said}</p>
          {problem && <p role="alert" className="report-problem">{problem}</p>}
          {issueCount > 0 && (
            <div className="report-notes" role="status">
              <p><strong>Quality check:</strong> {qualitySummaryText(quality.counts).replace(/^Quality:\s*/i, '')}</p>
              {onOpenQuality && <Button kind="subtle" onClick={onOpenQuality}>Review quality checks</Button>}
            </div>
          )}
        </div>

        <section>
          <h2>Start from your own file</h2>
          <p className="hint">
            A Word file (.docx) brings its headings, words, logo, header and margins. A PDF is used as letterhead: your report prints on top of it.
          </p>
          <Choose accept=".docx,.dotx,.pdf" onFile={takeTemplate}>Import a Word or PDF template</Choose>
          {imported.length > 0 && (
            <ul className="report-notes">
              {imported.map((n) => <li key={n}>{n}</li>)}
              <li>Undo puts the old layout back.</li>
            </ul>
          )}
          <Attached entries={entries} report={report} slot="letterhead" label="Letterhead" edit={edit} />
          <Attached entries={entries} report={report} slot="logo" label="Logo" edit={edit}>
            <Choose accept="image/png,image/jpeg" onFile={takeLogo}>{report.logo ? 'Change logo' : 'Add a logo'}</Choose>
          </Attached>
        </section>

        <section>
          <h2>Sections</h2>
          <div className="report-insert-bar" role="toolbar" aria-label="Insert report block">
            <Button kind="subtle" onClick={() => insertBlock('text', 'New text block')}>+ Text</Button>
            <Button kind="subtle" onClick={() => insertBlock('table', 'Custom table')}>+ Table</Button>
            <Button kind="subtle" onClick={() => insertBlock('pid', 'Highlighted P&ID', 'landscape')}>+ Highlighted P&ID</Button>
            <Button kind="subtle" onClick={() => insertBlock('pagebreak', 'Page break')}>+ Page break</Button>
          </div>
          <ul className="report-sections drag-list">
            {report.sections.map((section, i) => {
              const orientBadge =
                section.orientation === 'portrait'
                  ? 'Portrait'
                  : section.orientation === 'landscape'
                    ? 'Landscape'
                    : '';
              const kindBadge =
                section.kind === 'pid'
                  ? 'P&ID'
                  : section.kind === 'table'
                    ? 'Table'
                    : section.kind === 'pagebreak'
                      ? 'Break'
                      : '';
              return (
                <li key={section.id} data-section-id={section.id} data-section-kind={section.kind}>
                  <DragHandle name={section.title} index={i} count={report.sections.length} onMove={(from, to) => edit({ change: 'moveSection', id: report.sections[from]!.id, to })} />
                  <input
                    type="checkbox"
                    aria-label={`Include ${section.title}`}
                    checked={section.on}
                    onChange={(e) => edit({ change: 'setSection', id: section.id, field: 'on', value: String(e.target.checked) })}
                  />
                  <SectionChoices
                    entries={entries}
                    report={report}
                    section={section}
                    index={i}
                    count={report.sections.length}
                    isOpen={openSectionId === section.id}
                    onToggleOpen={(open) => setOpenSectionId((prev) => (open ? section.id : prev === section.id ? null : prev))}
                    edit={edit}
                  />
                  {(kindBadge || orientBadge) && (
                    <span className="report-sec-badges" aria-hidden="true">
                      {kindBadge && <span className={`report-sec-badge${section.kind === 'pid' ? ' is-pid' : ''}`}>{kindBadge}</span>}
                      {orientBadge && <span className="report-sec-badge">{orientBadge}</span>}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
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
                    <Field label={label} value={value} placeholder={key === 'title' ? title : key === 'date' ? today() : ''} onCommit={commit} />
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
              Default orientation
              <select value={String(report.landscape)} onChange={(e) => set('landscape', e.target.value)}>
                <option value="true">Landscape</option>
                <option value="false">Portrait</option>
              </select>
            </label>
            {MARGINS.map(({ option, side, label }) => (
              <label key={side}>
                {label} margin, mm
                <Field label={`${label} margin`} value={String(report.margins[side])} onCommit={(v) => set(option, v)} />
              </label>
            ))}
            <label>
              Accent colour
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Colour value={report.accent} onCommit={(c) => set('accent', c)} />
                {report.accent.toLowerCase() !== studyAppearance.accentColor.toLowerCase() && (
                  <Button kind="subtle" onClick={() => set('accent', studyAppearance.accentColor)}>
                    Match Study Setup
                  </Button>
                )}
              </span>
            </label>
            <label className="tick">
              <input type="checkbox" checked={report.pageNumbers} onChange={(e) => set('pageNumbers', String(e.target.checked))} />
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
            In a header, footer or section, {'{{title}}'}, {'{{client}}'}, {'{{site}}'}, {'{{project}}'}, {'{{revision}}'}, {'{{date}}'} and {'{{facilitator}}'} are filled in from the cover details.
          </p>
          <p className="hint">To use this layout in another study, save the setup in Study setup, under Save or load.</p>
        </section>
      </aside>

      <main className="report-preview">
        <p className="report-count" role="status">
          {drawing ? 'Building the pages…' : made ? `${made.pages} ${made.pages === 1 ? 'page' : 'pages'}` : ''}
        </p>
        {made && (
          <Suspense fallback={null}>
            <LazyPreview bytes={made.bytes} ratio={size.width / size.height} />
          </Suspense>
        )}
      </main>
      {actionSyncOpen && (
        <Suspense fallback={null}>
          <LazyActionSyncDialog entries={entries} studyTitle={details.title || title} onApply={(a) => send(a)} onClose={() => setActionSyncOpen(false)} />
        </Suspense>
      )}
    </div>
  );
}

function Attached({ entries, report, slot, label, edit, children }: { entries: Entries; report: ReportSetup; slot: Slot; label: string; edit: (c: ReportEdit) => void; children?: ReactNode }) {
  const picture = pictureOf(entries, report[slot]);
  return (
    <div className="report-attached">
      <span>{label}: <strong>{picture ? picture.name : 'none'}</strong></span>
      {children}
      {picture && <Button kind="subtle" onClick={() => edit({ change: 'picture', slot, picture: null })}>Remove {label.toLowerCase()}</Button>}
    </div>
  );
}

function SectionChoices({
  entries,
  report,
  section,
  index,
  count,
  isOpen,
  onToggleOpen,
  edit,
}: {
  entries: Entries;
  report: ReportSetup;
  section: Section;
  index: number;
  count: number;
  isOpen: boolean;
  onToggleOpen: (open: boolean) => void;
  edit: (c: ReportEdit) => void;
}) {
  const set = (field: SectionField, value: string) => edit({ change: 'setSection', id: section.id, field, value });
  const orientation: Orientation = section.orientation ?? 'inherit';
  const align: TextAlign = section.align ?? 'left';
  const studio = section.kind === 'pid' ? pidStudioOf(entries) : null;
  const selectedDoc = studio?.documents.find((d) => d.id === section.pidDocId);
  const selectedPageCount = selectedDoc ? Math.max(1, selectedDoc.pageCount || 1) : 0;

  return (
    <details
      open={isOpen}
      onToggle={(e) => {
        const nowOpen = e.currentTarget.open;
        if (nowOpen !== isOpen) onToggleOpen(nowOpen);
      }}
    >
      <summary>{section.title || 'No title'}</summary>
      <div className="report-section">
        <div className="report-section-row">
          <label>
            Page orientation
            <select
              aria-label={`Page orientation for ${section.title || 'section'}`}
              value={orientation}
              onChange={(e) => set('orientation', e.target.value)}
            >
              <option value="inherit">Default ({report.landscape ? 'Landscape' : 'Portrait'})</option>
              <option value="portrait">Portrait</option>
              <option value="landscape">Landscape</option>
            </select>
          </label>
          {section.kind !== 'cover' && section.kind !== 'contents' && section.kind !== 'pagebreak' && (
            <label>
              Alignment
              <select
                aria-label={`Alignment for ${section.title || 'section'}`}
                value={align}
                onChange={(e) => set('align', e.target.value)}
              >
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </label>
          )}
          <div className="report-section-move">
            <Button
              kind="subtle"
              disabled={index <= 0}
              title="Move section up"
              aria-label={`Move ${section.title || 'section'} up`}
              onClick={() => edit({ change: 'moveSection', id: section.id, to: Math.max(0, index - 1) })}
            >
              ↑
            </Button>
            <Button
              kind="subtle"
              disabled={index >= count - 1}
              title="Move section down"
              aria-label={`Move ${section.title || 'section'} down`}
              onClick={() => edit({ change: 'moveSection', id: section.id, to: Math.min(count - 1, index + 1) })}
            >
              ↓
            </Button>
          </div>
        </div>

        {section.kind !== 'pagebreak' && (
          <label>
            {section.kind === 'cover' ? 'Line above the title' : 'Heading'}
            <Field label="Section heading" value={section.title} onCommit={(v) => set('title', v)} />
          </label>
        )}

        {section.kind === 'pid' && studio && (
          <>
            <label>
              P&amp;ID drawing
              <select
                aria-label="P&ID drawing"
                value={section.pidDocId ?? ''}
                onChange={(e) => {
                  set('pidDocId', e.target.value);
                  set('pidPage', '0');
                }}
              >
                <option value="">All uploaded P&amp;IDs ({studio.documents.length})</option>
                {studio.documents.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.name} ({doc.pageCount || 1} {(doc.pageCount || 1) === 1 ? 'page' : 'pages'})
                  </option>
                ))}
              </select>
            </label>
            {selectedDoc && selectedPageCount > 1 && (
              <label>
                P&amp;ID page
                <select
                  aria-label="P&ID page"
                  value={String(section.pidPage ?? 0)}
                  onChange={(e) => set('pidPage', e.target.value)}
                >
                  <option value="0">All pages (1–{selectedPageCount})</option>
                  {Array.from({ length: selectedPageCount }, (_, idx) => (
                    <option key={idx + 1} value={String(idx + 1)}>
                      Page {idx + 1}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="hint">
              {studio.documents.length
                ? `Embeds highlighted P&IDs with visible node highlights, clouds, tags, and pins from P&ID Studio (${studio.markups.length} markups).`
                : 'No P&ID PDFs attached yet. Upload and highlight P&IDs in P&ID Studio to embed them here.'}
            </p>
          </>
        )}

        {section.kind !== 'contents' && section.kind !== 'pagebreak' && (
          <label>
            {section.kind === 'text'
              ? 'Words'
              : section.kind === 'table'
                ? 'Table rows (separate columns with |)'
                : section.kind === 'pid'
                  ? 'Intro note / caption above drawing'
                  : 'Words above'}
            <Lines
              label="Section words"
              value={section.text}
              placeholder={section.kind === 'table' ? 'Column 1 | Column 2\nItem A | Value A' : undefined}
              onCommit={(v) => set('text', v)}
            />
          </label>
        )}

        {section.kind !== 'cover' && section.kind !== 'contents' && section.kind !== 'pagebreak' && (
          <label className="tick">
            <input type="checkbox" checked={section.newPage} onChange={(e) => set('newPage', String(e.target.checked))} />
            Start on a new page
          </label>
        )}

        {section.kind === 'hazop' && <Worksheet entries={entries} report={report} edit={edit} />}

        {section.kind === 'text' && <p className="hint">A section with no words is left out of the report.</p>}
        {section.kind === 'table' && <p className="hint">Separate columns with | or Tab. The first line becomes the header row.</p>}
        {section.kind === 'pagebreak' && <p className="hint">Forces a page break and optionally switches the orientation of following pages.</p>}

        {isRepeatableSection(section.kind) && (
          <Button kind="danger" onClick={() => edit({ change: 'removeSection', id: section.id })}>Remove section</Button>
        )}
      </div>
    </details>
  );
}

function Worksheet({ entries, report, edit }: { entries: Entries; report: ReportSetup; edit: (c: ReportEdit) => void }) {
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
        {layout(hazopOf(entries), matrixOf(entries).stages)
          .filter((c) => !c.hidden)
          .map((col) => tick(col.name, !report.leftOutColumns.includes(col.id), (on) => edit({ change: 'column', id: col.id, on }), col.id))}
      </fieldset>
      <fieldset>
        <legend>Nodes</legend>
        {buildIndex(entries).nodes.map((node) =>
          tick(node.text || 'Unnamed node', details[nodeKey(node.id)] !== 'out', (on) => edit({ change: 'detail', key: nodeKey(node.id), value: on ? '' : 'out' }), node.id),
        )}
      </fieldset>
      {tick('List deviations that have no causes', report.emptyDeviations, (on) => edit({ change: 'set', option: 'emptyDeviations', value: String(on) }))}
    </>
  );
}
