// Pure offline OOXML (.docx) Word report generator using report-content blocks and fflate.
import { strToU8, zipSync } from 'fflate';
import { BARRIER_TYPE_LABELS, EFFECTIVENESS_COLORS, EFFECTIVENESS_LABELS, bowtiesOf, type BowtieBarrier } from './bowtie';
import { CHECKLISTS_ID, QUESTION_PRIORITY_LABELS, QUESTION_STATUS_LABELS, checklistsOf, type ChecklistQuestion } from './checklists';
import { METHOD_CODE_LABELS, cellDisplayText, computeRpn, methodologiesOf, resolveRiskStage, rpnBand, type MethodColumn, type RiskAssessment } from './methodologies';
import type { Entries } from './model';
import { cleanXmlText, corePropsXml, CT_NS, DOC_REL, escXml, normHex, REL_NS, rootRelsXml, XML_DECL } from './ooxml';
import { fill, pictureOf, type Paper, type Picture } from './report';
import { blocksOf, read, type Block, type Cell, type Row, type Run } from './report-content';
import { matrixOf, rankAt, ratingOf, textOn } from './risk';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const CT_W = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';

const MAX_W_EMU = Math.round(2.2 * 914400), MAX_H_EMU = Math.round(0.9 * 914400);
const INK = '18212d', MUTED = '5b6678', LINE = 'c9d3df', BAND = 'eef2f7';
const PAPER: Record<Paper, [number, number]> = { letter: [12240, 15840], a4: [11906, 16838] };
const mmToTwips = (mm: number) => Math.round((Math.max(5, Math.min(80, mm)) / 25.4) * 1440);

function wText(raw: string): string {
  const t = cleanXmlText(raw);
  return `<w:t${t.length > 0 && (/^\s|\s$|\t/.test(t) || t.includes('  ')) ? ' xml:space="preserve"' : ''}>${escXml(t)}</w:t>`;
}
function wRun(text: string, o: { bold?: boolean; italic?: boolean; color?: string; sizeHalfPt?: number } = {}): string {
  const rPr = (o.bold ? '<w:b/>' : '') + (o.italic ? '<w:i/>' : '') + (o.color ? `<w:color w:val="${normHex(o.color, INK).toUpperCase()}"/>` : '') + (o.sizeHalfPt ? `<w:sz w:val="${o.sizeHalfPt}"/><w:szCs w:val="${o.sizeHalfPt}"/>` : '');
  return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${cleanXmlText(text).split('\n').map((l, i) => `${i > 0 ? '<w:br/>' : ''}${wText(l)}`).join('')}</w:r>`;
}
function wP(runs: string, o: { style?: string; keepNext?: boolean; spaceBefore?: number; spaceAfter?: number; bottomBorderColor?: string; align?: 'left' | 'center' | 'right'; outlineLvl?: number } = {}): string {
  const pPr =
    (o.style ? `<w:pStyle w:val="${o.style}"/>` : '') + (o.keepNext ? '<w:keepNext/>' : '') +
    (o.bottomBorderColor ? `<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="${normHex(o.bottomBorderColor, LINE).toUpperCase()}"/></w:pBdr>` : '') +
    (o.spaceBefore !== undefined || o.spaceAfter !== undefined ? `<w:spacing${o.spaceBefore !== undefined ? ` w:before="${o.spaceBefore}"` : ''}${o.spaceAfter !== undefined ? ` w:after="${o.spaceAfter}"` : ''}/>` : '') +
    (o.align ? `<w:jc w:val="${o.align}"/>` : '') + (o.outlineLvl !== undefined ? `<w:outlineLvl w:val="${o.outlineLvl}"/>` : '');
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${runs}</w:p>`;
}

const TBL_BDR = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((e) => `<w:${e} w:val="single" w:sz="4" w:space="0" w:color="C9D3DF"/>`).join('');
const tblPr = (w: number) => `<w:tblPr><w:tblW w:w="${w}" w:type="dxa"/><w:tblBorders>${TBL_BDR}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="55" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="55" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
const EMPTY_P = wP('', { spaceAfter: 0 });
const cellRuns = (runs: Run[], sz: number) => (runs.length ? runs.map((r) => wP(wRun(r.text, { bold: r.bold, color: r.color ? normHex(r.color, INK) : r.muted ? MUTED : INK, sizeHalfPt: sz }), { spaceAfter: 0 })).join('') : EMPTY_P);
const tcXml = (w: number, body: string, o: { fill?: string; span?: number; vAlign?: 'top' | 'center' | 'bottom' } = {}) =>
  `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${o.span && o.span > 1 ? `<w:gridSpan w:val="${o.span}"/>` : ''}${o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${normHex(o.fill, BAND).toUpperCase()}"/>` : ''}<w:vAlign w:val="${o.vAlign ?? 'top'}"/></w:tcPr>${body || EMPTY_P}</w:tc>`;

type Logo = { bytes: Uint8Array; ext: 'png' | 'jpg'; mime: 'image/png' | 'image/jpeg'; name: string; cx: number; cy: number; relId: string };

function prepareLogo(pic: Picture | undefined, relId: string): Logo | null {
  const s = (pic?.data ?? '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!pic || !s) return null;
  let bytes: Uint8Array;
  try { const b = atob(s); bytes = Uint8Array.from(b, (c) => c.charCodeAt(0)); } catch { return null; }
  if (!bytes.length) return null;
  const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50, isJpg = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
  const ext = isPng || (!isJpg && /png/i.test(pic.mime)) ? 'png' : isJpg || /jpe?g/i.test(pic.mime) ? 'jpg' : null;
  if (!ext) return null;
  let w = 0, h = 0;
  if (ext === 'png' && bytes.length >= 24 && isPng) {
    w = ((bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!) >>> 0;
    h = ((bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!) >>> 0;
  } else if (ext === 'jpg' && isJpg) {
    for (let o = 2; o + 1 < bytes.length; ) {
      if (bytes[o] !== 0xff) { o++; continue; }
      while (o < bytes.length && bytes[o] === 0xff) o++;
      const m = bytes[o++] ?? 0xd9;
      if (m === 0xd9 || m === 0xda) break;
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue;
      const len = ((bytes[o] ?? 0) << 8) | (bytes[o + 1] ?? 0);
      if (len < 2 || o + len > bytes.length) break;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && len >= 7) { h = (bytes[o + 3]! << 8) | bytes[o + 4]!; w = (bytes[o + 5]! << 8) | bytes[o + 6]!; break; }
      o += len;
    }
  }
  if (w <= 0 || h <= 0) { w = 220; h = 90; }
  const sc = Math.min(MAX_W_EMU / w, MAX_H_EMU / h);
  return { bytes, ext, mime: ext === 'png' ? 'image/png' : 'image/jpeg', name: cleanXmlText(pic.name || `logo.${ext}`).trim() || `logo.${ext}`, cx: Math.max(1, Math.round(w * sc)), cy: Math.max(1, Math.round(h * sc)), relId };
}

function renderTable(block: Extract<Block, { type: 'table' }>, cw: number, accent: string): string {
  const signoff = block.head?.length === 4 && block.head[0] === 'Name' && block.head[1] === 'Role' && block.head[2] === 'Signature' && block.head[3] === 'Date';
  const head = signoff ? ['Name', 'Role / Discipline', 'Signature', 'Date'] : block.head;
  const sum = block.widths.reduce((a, s) => a + Math.max(0.01, s), 0);
  const cols = block.widths.length ? block.widths.map((s) => Math.max(360, Math.round((Math.max(0.01, s) / sum) * (sum < 0.99 ? Math.round(cw * Math.max(0.25, sum)) : cw)))) : [cw];
  const total = cols.reduce((a, b) => a + b, 0), ink = textOn(`#${accent}`).slice(1);
  const out: string[] = [`<w:tbl>${tblPr(total)}<w:tblGrid>${cols.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`];
  let n = 0;
  if (head?.length) {
    out.push('<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>', ...cols.map((w, i) => tcXml(w, wP(wRun(head[i] ?? '', { bold: true, color: ink, sizeHalfPt: 16 }), { spaceAfter: 0 }), { fill: accent, vAlign: 'center' })), '</w:tr>');
    n++;
  }
  const trH = `<w:tr><w:trPr><w:cantSplit/>${signoff ? '<w:trHeight w:val="640" w:hRule="atLeast"/>' : ''}</w:trPr>`, vAlign = signoff ? 'center' : 'top';
  for (const row of block.rows) {
    n++;
    if (row.band) { const f = row.cells[0] ?? { runs: [] }; out.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${tcXml(total, cellRuns(f.runs, 16), { fill: f.fill ?? BAND, span: cols.length, vAlign: 'center' })}</w:tr>`); }
    else { out.push(trH); cols.forEach((w, i) => { const c: Cell = row.cells[i] ?? { runs: [] }; out.push(tcXml(w, cellRuns(c.runs, 16), { fill: c.fill, vAlign })); }); out.push('</w:tr>'); }
  }
  if (!n) out.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${cols.map((w) => tcXml(w, EMPTY_P)).join('')}</w:tr>`);
  out.push('</w:tbl>', wP('', { spaceAfter: 100 }));
  return out.join('');
}

function renderCover(block: Extract<Block, { type: 'cover' }>, cw: number, accent: string, logo: Logo | null): string {
  const p: string[] = [];
  if (logo) {
    const nm = escXml(logo.name);
    p.push(wP(`<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${logo.cx}" cy="${logo.cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="1" name="Company Logo" descr="${nm}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="${PIC_NS}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="${nm}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${logo.relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${logo.cx}" cy="${logo.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`, { spaceBefore: 240, spaceAfter: 360 }));
  }
  if (block.kicker) p.push(wP(wRun(block.kicker.toUpperCase(), { bold: true, color: accent, sizeHalfPt: 20 }), { spaceBefore: logo ? 240 : 1200, spaceAfter: 160 }));
  p.push(wP(wRun(block.title, { bold: true, color: accent, sizeHalfPt: 52 }), { style: 'Title', spaceAfter: 160 }));
  if (block.subtitle) p.push(wP(wRun(block.subtitle, { color: MUTED, sizeHalfPt: 26 }), { style: 'Subtitle', spaceAfter: 280 }));
  p.push(wP('', { bottomBorderColor: accent, spaceAfter: 360 }));
  if (block.facts.length) {
    const lw = Math.round(cw * 0.28), vw = Math.min(Math.round(cw * 0.56), cw - lw);
    p.push(`<w:tbl>${tblPr(lw + vw)}<w:tblGrid><w:gridCol w:w="${lw}"/><w:gridCol w:w="${vw}"/></w:tblGrid>${block.facts.map(([k, v]) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${tcXml(lw, wP(wRun(k, { bold: true, color: MUTED, sizeHalfPt: 19 }), { spaceAfter: 0 }), { fill: BAND })}${tcXml(vw, wP(wRun(v, { color: INK, sizeHalfPt: 19 }), { spaceAfter: 0 }))}</w:tr>`).join('')}</w:tbl>`);
  }
  if (block.text) { p.push(wP('', { spaceAfter: 200 })); for (const l of cleanXmlText(block.text).split('\n')) p.push(wP(l ? wRun(l, { color: INK, sizeHalfPt: 20 }) : '', { spaceAfter: 100 })); }
  return p.join('');
}

const plain = (text: string, more: Omit<Run, 'text'> = {}): Cell => ({ runs: text ? [{ text, ...more }] : [] });

function checklistBlocks(entries: Entries): Block[] {
  if (!entries.has(CHECKLISTS_ID)) return [];
  const { checklists } = checklistsOf(entries);
  if (!checklists.length) return [];
  const out: Block[] = [{ type: 'page' }, { type: 'heading', level: 1, text: 'Compliance Checklists' }];
  const fmtAns = (q: ChecklistQuestion) => {
    const r = q.answer.trim(), l = r.toLowerCase();
    if (q.type === 'yes-no-na' && (l === 'yes' || l === 'no' || l === 'na' || l === 'n/a')) return l === 'yes' ? 'Yes' : l === 'no' ? 'No' : 'N/A';
    if (q.type === 'pass-fail' && (l === 'pass' || l === 'fail' || l === 'na' || l === 'n/a')) return l === 'pass' ? 'Pass' : l === 'fail' ? 'Fail' : 'N/A';
    return r;
  };
  for (const cl of checklists) {
    out.push({ type: 'heading', level: 2, text: cl.standard ? `${cl.title} (${cl.standard})` : cl.title });
    if (cl.description.trim()) out.push({ type: 'text', text: cl.description.trim() });
    const c = { compliant: 0, gap: 0, na: 0, unanswered: 0 };
    for (const q of cl.questions) c[q.status]++;
    out.push({ type: 'text', muted: true, text: `Total: ${cl.questions.length}  |  Compliant: ${c.compliant}  |  Gaps: ${c.gap}  |  N/A: ${c.na}  |  Unanswered: ${c.unanswered}` });
    if (!cl.questions.length) { out.push({ type: 'text', text: 'No questions recorded in this checklist.', muted: true }); continue; }
    out.push({
      type: 'table', widths: [0.14, 0.3, 0.1, 0.11, 0.25, 0.1], head: ['Section', 'Question', 'Answer', 'Status', 'Evidence / Notes', 'Priority'],
      rows: cl.questions.map((q) => {
        const sl = QUESTION_STATUS_LABELS[q.status];
        const st: Cell = q.status === 'gap' ? { fill: '#fee2e2', runs: [{ text: sl, color: '#991b1b', bold: true }] } : q.status === 'compliant' ? { fill: '#dcfce7', runs: [{ text: sl, color: '#166534', bold: true }] } : q.status === 'na' ? { fill: '#f1f5f9', runs: [{ text: sl, color: '#475569' }] } : plain(sl, { muted: true });
        const ev: Run[] = [];
        if (q.evidence.trim()) ev.push({ text: `Evidence: ${q.evidence.trim()}` });
        if (q.notes.trim()) ev.push({ text: q.evidence.trim() ? `Notes: ${q.notes.trim()}` : q.notes.trim() });
        if (q.recommendationText?.trim()) ev.push({ text: `Rec: ${q.recommendationText.trim()}`, muted: true });
        const pl = q.priority ? QUESTION_PRIORITY_LABELS[q.priority] : '';
        const pr: Cell = !q.priority ? { runs: [] } : q.priority === 'high' ? plain(pl, { color: '#b91c1c', bold: true }) : q.priority === 'medium' ? plain(pl, { color: '#b45309', bold: true }) : plain(pl, { muted: true });
        return { cells: [plain(q.section, { bold: true }), plain(q.prompt), plain(fmtAns(q)), st, { runs: ev }, pr] };
      }),
    });
  }
  return out;
}

function bowtieBlocks(entries: Entries): Block[] {
  const { diagrams } = bowtiesOf(entries);
  if (!diagrams.length) return [];
  const out: Block[] = [{ type: 'page' }, { type: 'heading', level: 1, text: 'Bowtie Analyses' }];
  const bCells = (b: BowtieBarrier): [Cell, Cell, Cell, Cell] => {
    const runs: Run[] = [{ text: b.title || 'Barrier', bold: true }], meta = [b.owner.trim() && `Owner: ${b.owner.trim()}`, b.pfd?.trim() && `PFD: ${b.pfd.trim()}`].filter(Boolean);
    if (meta.length) runs.push({ text: meta.join(' · '), muted: true });
    const c = EFFECTIVENESS_COLORS[b.effectiveness], deg: Run[] = [];
    for (const df of b.degradationFactors) { deg.push({ text: `• ${df.factor}` }); if (df.controls.length) deg.push({ text: `  Controls: ${df.controls.join('; ')}`, muted: true }); }
    return [{ runs }, plain(BARRIER_TYPE_LABELS[b.barrierType]), { fill: c.tint, runs: [{ text: EFFECTIVENESS_LABELS[b.effectiveness], color: c.ink, bold: true }] }, { runs: deg }];
  };
  const sideTable = <T extends { title: string; barriers: BowtieBarrier[] }>(items: T[], emptyTxt: string, noBarTxt: string, head: string[], c2Fn: (it: T) => Cell): Block => {
    if (!items.length) return { type: 'text', text: emptyTxt, muted: true };
    const rows: Row[] = [];
    for (const it of items) {
      const c2 = c2Fn(it);
      if (!it.barriers.length) rows.push({ cells: [plain(it.title, { bold: true }), c2, plain(noBarTxt, { muted: true }), { runs: [] }, { runs: [] }, { runs: [] }] });
      else it.barriers.forEach((b, bi) => rows.push({ cells: [plain(it.title, bi === 0 ? { bold: true } : { muted: true }), bi === 0 ? c2 : { runs: [] }, ...bCells(b)] }));
    }
    return { type: 'table', widths: [0.2, 0.1, 0.22, 0.11, 0.12, 0.25], head, rows };
  };
  for (const d of diagrams) {
    const def = (el: { title: string; description: string }, fb: string): Run[] => [{ text: el.title || fb, bold: true }, ...(el.description.trim() ? [{ text: el.description.trim(), muted: true }] : [])];
    out.push(
      { type: 'heading', level: 2, text: d.name || 'Untitled Bowtie' },
      { type: 'table', widths: [0.22, 0.78], head: ['Bowtie Element', 'Definition'], rows: [{ cells: [{ fill: '#fef3c7', runs: [{ text: 'Hazard', color: '#92400e', bold: true }] }, { runs: def(d.hazard, 'Process Hazard') }] }, { cells: [{ fill: '#fee2e2', runs: [{ text: 'Top Event', color: '#991b1b', bold: true }] }, { runs: def(d.topEvent, 'Top Event') }] }] },
      sideTable(d.threats, 'No threats recorded for this Bowtie diagram.', 'No preventive barriers', ['Threat', 'Frequency', 'Preventive Barrier', 'Type', 'Effectiveness', 'Degradation Factors & Controls'], (t) => plain(t.frequency ?? '')),
      sideTable(d.consequences, 'No consequences recorded for this Bowtie diagram.', 'No mitigative barriers', ['Consequence', 'Severity', 'Mitigative Barrier', 'Type', 'Effectiveness', 'Degradation Factors & Controls'], (c) => (c.severity && c.riskColor ? { fill: c.riskColor, runs: [{ text: c.severity, color: textOn(c.riskColor), bold: true }] } : plain(c.severity ?? ''))),
    );
  }
  return out;
}

const RPN_PAL = { critical: { fill: '#fee2e2', color: '#991b1b' }, high: { fill: '#ffedd5', color: '#9a3412' }, medium: { fill: '#fef3c7', color: '#92400e' }, low: { fill: '#dcfce7', color: '#166534' } } as const;

function methodologyBlocks(entries: Entries): Block[] {
  const { assessments } = methodologiesOf(entries);
  if (!assessments.length) return [];
  const matrix = matrixOf(entries), out: Block[] = [{ type: 'page' }, { type: 'heading', level: 1, text: 'Risk Assessments' }];
  const riskCell = (col: MethodColumn, rv: Record<string, string>): Cell => {
    const r = ratingOf(matrix, { values: rv }, resolveRiskStage(matrix, col).id), { worst, likelihood } = r;
    if (!worst || !likelihood) return { runs: [] };
    const t = matrix.categories.length < 2 ? `${worst.severity.code}${likelihood.code} ${worst.risk.name}` : matrix.categories.flatMap((c) => { const s = r.severities[c.id], rk = s && rankAt(matrix, likelihood.id, s.id); return rk ? [`${c.name}: ${s.code}${likelihood.code} ${rk.name}`] : []; }).join('\n');
    return { fill: worst.risk.color, runs: [{ text: t, color: textOn(worst.risk.color), bold: true }] };
  };
  for (const a of assessments as RiskAssessment[]) {
    out.push({ type: 'heading', level: 2, text: `${a.title} (${METHOD_CODE_LABELS[a.schema.code] ?? a.schema.code})` });
    if (a.schema.description.trim()) out.push({ type: 'text', text: a.schema.description.trim(), muted: true });
    const cols = a.schema.columns;
    if (!cols.length) { out.push({ type: 'text', text: 'No columns defined for this assessment.', muted: true }); continue; }
    const rows: Row[] = [];
    for (const g of a.groups) {
      rows.push({ band: true, cells: [plain(g.description.trim() ? `${g.name} — ${g.description.trim()}` : g.name, { bold: true })] });
      if (!g.rows.length) { rows.push({ band: true, cells: [plain('No items recorded.', { muted: true })] }); continue; }
      for (const row of g.rows) {
        rows.push({
          cells: cols.map((col): Cell => {
            if (col.type === 'risk') return riskCell(col, row.riskValues);
            if (col.type === 'rpn') {
              const rpn = computeRpn(a.schema, row);
              if (rpn === null) return { runs: [] };
              const b = rpnBand(rpn), s = b === 'none' ? null : RPN_PAL[b];
              return s ? { fill: s.fill, runs: [{ text: String(rpn), color: s.color, bold: true }] } : plain(String(rpn), { bold: true });
            }
            const t = cellDisplayText(a.schema, col, row, matrix);
            return (col.type === 'controls' || col.type === 'actions') && t.includes('\n') ? { runs: t.split('\n').map((s) => s.trim()).filter(Boolean).map((x) => ({ text: `• ${x}` })) } : plain(t);
          }),
        });
      }
    }
    const ws = cols.map((c) => (c.width === 'wide' ? 3 : c.width === 'narrow' ? 1 : 2)), wSum = ws.reduce((x, y) => x + y, 0) || 1;
    out.push({ type: 'table', widths: ws.map((w) => w / wSum), head: cols.map((c) => c.name), rows });
  }
  return out;
}

export function makeDocx(entries: Entries, studyTitle: string, today: string): Uint8Array {
  const { report, words } = read(entries, studyTitle, today), accent = normHex(report.accent, '0f6cbd');
  const blocks: Block[] = [...blocksOf(entries, studyTitle, today), ...checklistBlocks(entries), ...bowtieBlocks(entries), ...methodologyBlocks(entries)];
  const [bw, bh] = PAPER[report.paper], width = report.landscape ? bh : bw, height = report.landscape ? bw : bh;
  const mg = { top: mmToTwips(report.margins.top), bottom: mmToTwips(report.margins.bottom), left: mmToTwips(report.margins.left), right: mmToTwips(report.margins.right) };
  const cw = Math.max(2000, width - mg.left - mg.right);
  const hdrTxt = fill(report.header, words).trim(), ftrTxt = fill(report.footer, words).trim();
  const hasHdr = hdrTxt.length > 0, hasFtr = ftrTxt.length > 0 || report.pageNumbers;
  let nextRel = 3;
  const hdrRel = hasHdr ? `rId${nextRel++}` : '', ftrRel = hasFtr ? `rId${nextRel++}` : '';
  const logo = blocks.some((b) => b.type === 'cover') && report.logo ? prepareLogo(pictureOf(entries, report.logo), `rId${nextRel++}`) : null;

  let lastNonPage = blocks.length - 1;
  while (lastNonPage >= 0 && blocks[lastNonPage]!.type === 'page') lastNonPage--;
  const body: string[] = [];
  let wasPage = true;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.type === 'page') { if (!wasPage && i < lastNonPage) { body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'); wasPage = true; } continue; }
    wasPage = false;
    if (b.type === 'cover') body.push(renderCover(b, cw, accent, logo));
    else if (b.type === 'contents') {
      const hs = blocks.filter((x): x is Extract<Block, { type: 'heading' }> => x.type === 'heading');
      const s0 = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o &quot;1-2&quot; \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>', s1 = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
      body.push(wP(wRun(b.title, { bold: true, color: accent, sizeHalfPt: 32 }), { style: 'Heading1', keepNext: true, spaceBefore: 120, spaceAfter: 160 }));
      if (!hs.length) body.push(wP(`${s0}${wRun('No sections included.', { italic: true, color: MUTED, sizeHalfPt: 18 })}${s1}`));
      else hs.forEach((h, idx) => body.push(wP(`${idx === 0 ? s0 : ''}${wRun(h.level === 2 ? `    ${h.text}` : h.text, { bold: h.level === 1, color: h.level === 1 ? INK : MUTED, sizeHalfPt: h.level === 1 ? 19 : 17 })}${idx === hs.length - 1 ? s1 : ''}`, { spaceAfter: h.level === 1 ? 70 : 40 })));
    } else if (b.type === 'heading') body.push(b.level === 1 ? wP(wRun(b.text, { bold: true, color: accent, sizeHalfPt: 32 }), { style: 'Heading1', keepNext: true, outlineLvl: 0 }) : wP(wRun(b.text, { bold: true, color: INK, sizeHalfPt: 23 }), { style: 'Heading2', keepNext: true, outlineLvl: 1 }));
    else if (b.type === 'text') for (const l of cleanXmlText(b.text).split('\n')) body.push(wP(l ? wRun(l, { bold: b.bold, color: b.muted ? MUTED : INK, sizeHalfPt: 19 }) : '', { spaceAfter: 80 }));
    else if (b.type === 'table') body.push(renderTable(b, cw, accent));
  }
  if (!body.length) body.push(wP(''));

  const accUp = accent.toUpperCase(), ov = (p: string, t: string) => `<Override PartName="${p}" ContentType="${t}"/>`, rel = (id: string, t: string, tg: string) => `<Relationship Id="${id}" Type="${DOC_REL}/${t}" Target="${tg}"/>`;
  const pSt = (id: string, nm: string, bodyXml: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${nm}"/><w:basedOn w:val="Normal"/>${bodyXml}</w:style>`;
  const sectPr = `<w:sectPr>${hasHdr ? `<w:headerReference w:type="default" r:id="${hdrRel}"/>` : ''}${hasFtr ? `<w:footerReference w:type="default" r:id="${ftrRel}"/>` : ''}<w:pgSz w:w="${width}" w:h="${height}" w:orient="${report.landscape ? 'landscape' : 'portrait'}"/><w:pgMar w:top="${mg.top}" w:right="${mg.right}" w:bottom="${mg.bottom}" w:left="${mg.left}" w:header="360" w:footer="360" w:gutter="0"/>${blocks[0]?.type === 'cover' ? '<w:titlePg/>' : ''}</w:sectPr>`;
  const stylesXml = `${XML_DECL}<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:color w:val="18212D"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="252" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${pSt('Title', 'Title', `<w:pPr><w:spacing w:after="160"/></w:pPr><w:rPr><w:b/><w:color w:val="${accUp}"/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr>`)}${pSt('Subtitle', 'Subtitle', `<w:rPr><w:color w:val="5B6678"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>`)}${pSt('Heading1', 'heading 1', `<w:next w:val="Normal"/><w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="${accUp}"/></w:pBdr><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="${accUp}"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>`)}${pSt('Heading2', 'heading 2', `<w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="18212D"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr>`)}</w:styles>`;

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`${XML_DECL}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${logo ? `<Default Extension="${logo.ext}" ContentType="${logo.mime}"/>` : ''}${ov('/word/document.xml', `${CT_W}document.main+xml`)}${ov('/word/styles.xml', `${CT_W}styles+xml`)}${ov('/word/settings.xml', `${CT_W}settings+xml`)}${hasHdr ? ov('/word/header1.xml', `${CT_W}header+xml`) : ''}${hasFtr ? ov('/word/footer1.xml', `${CT_W}footer+xml`) : ''}${ov('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml')}${ov('/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml')}</Types>`),
    '_rels/.rels': strToU8(rootRelsXml('word/document.xml', true)),
    'docProps/core.xml': strToU8(corePropsXml(words.title || studyTitle)),
    'docProps/app.xml': strToU8(`${XML_DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Hazwright</Application></Properties>`),
    'word/_rels/document.xml.rels': strToU8(`${XML_DECL}<Relationships xmlns="${REL_NS}">${rel('rId1', 'styles', 'styles.xml')}${rel('rId2', 'settings', 'settings.xml')}${hdrRel ? rel(hdrRel, 'header', 'header1.xml') : ''}${ftrRel ? rel(ftrRel, 'footer', 'footer1.xml') : ''}${logo ? rel(logo.relId, 'image', `media/logo.${logo.ext}`) : ''}</Relationships>`),
    'word/styles.xml': strToU8(stylesXml),
    'word/settings.xml': strToU8(`${XML_DECL}<w:settings xmlns:w="${W_NS}"><w:updateFields w:val="true"/></w:settings>`),
    'word/document.xml': strToU8(`${XML_DECL}<w:document xmlns:w="${W_NS}" xmlns:r="${DOC_REL}" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}"><w:body>${body.join('')}${sectPr}</w:body></w:document>`),
  };
  if (hasHdr) files['word/header1.xml'] = strToU8(`${XML_DECL}<w:hdr xmlns:w="${W_NS}">${wP(wRun(hdrTxt, { color: MUTED, sizeHalfPt: 16 }), { bottomBorderColor: LINE, spaceAfter: 60, align: 'right' })}</w:hdr>`);
  if (hasFtr) {
    const rPr = '<w:rPr><w:color w:val="5B6678"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr>';
    const fld = (n: string) => `<w:r>${rPr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rPr}<w:instrText xml:space="preserve"> ${n} </w:instrText></w:r><w:r>${rPr}<w:fldChar w:fldCharType="separate"/></w:r><w:r>${rPr}<w:t>1</w:t></w:r><w:r>${rPr}<w:fldChar w:fldCharType="end"/></w:r>`;
    const runs = (ftrTxt ? wRun(ftrTxt, { color: MUTED, sizeHalfPt: 16 }) : '') + (ftrTxt && report.pageNumbers ? wRun('   |   ', { color: MUTED, sizeHalfPt: 16 }) : '') + (report.pageNumbers ? `${wRun('Page ', { color: MUTED, sizeHalfPt: 16 })}${fld('PAGE')}${wRun(' of ', { color: MUTED, sizeHalfPt: 16 })}${fld('NUMPAGES')}` : '');
    files['word/footer1.xml'] = strToU8(`${XML_DECL}<w:ftr xmlns:w="${W_NS}">${wP(runs, { spaceAfter: 0, align: 'right' })}</w:ftr>`);
  }
  if (logo) files[`word/media/logo.${logo.ext}`] = logo.bytes;
  return zipSync(files, { level: 6 });
}
