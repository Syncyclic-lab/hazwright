// Pure offline OOXML (.docx) Word report generator. Reuses the report blocks
// from report-content.ts and packages them with fflate — zero extra dependencies.
import { strToU8, zipSync } from 'fflate';
import {
  BARRIER_TYPE_LABELS,
  EFFECTIVENESS_COLORS,
  EFFECTIVENESS_LABELS,
  bowtiesOf,
  type BowtieBarrier,
  type BowtieDiagram,
} from './bowtie';
import {
  CHECKLISTS_ID,
  QUESTION_PRIORITY_LABELS,
  QUESTION_STATUS_LABELS,
  checklistsOf,
  type ChecklistQuestion,
  type CustomChecklist,
} from './checklists';
import {
  METHOD_CODE_LABELS,
  cellDisplayText,
  computeRpn,
  methodologiesOf,
  resolveRiskStage,
  rpnBand,
  type MethodColumn,
  type RiskAssessment,
} from './methodologies';
import type { Entries } from './model';
import { fill, pictureOf, type Paper, type Picture, type ReportSetup } from './report';
import { blocksOf, read, type Block, type Cell, type Row, type Run } from './report-content';
import { matrixOf, rankAt, ratingOf, textOn, type Matrix } from './risk';

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

// XML 1.0 forbids C0 controls except TAB (0x09), LF (0x0A), and CR (0x0D), plus FFFE/FFFF.
const ILLEGAL_XML_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

const EMU_PER_INCH = 914400;
const MAX_LOGO_W_EMU = Math.round(2.2 * EMU_PER_INCH);
const MAX_LOGO_H_EMU = Math.round(0.9 * EMU_PER_INCH);
const SIGNOFF_ROW_HEIGHT_TWIPS = 640; // ~0.44 in for ink/digital sign-off

const INK = '18212d';
const MUTED = '5b6678';
const LINE = 'c9d3df';
const BAND = 'eef2f7';

const PAPER_TWIPS: Record<Paper, { w: number; h: number }> = {
  letter: { w: 12240, h: 15840 }, // 8.5 × 11 in
  a4: { w: 11906, h: 16838 }, // 210 × 297 mm
};

function mmToTwips(mm: number): number {
  const clamped = Math.max(5, Math.min(80, mm));
  return Math.round((clamped / 25.4) * 1440);
}

function cleanText(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').replace(ILLEGAL_XML_RE, '');
}

function escapeXml(raw: string): string {
  return cleanText(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeHex(raw: string | undefined, fallback = '0f6cbd'): string {
  const trimmed = (raw ?? '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^[0-9a-f]{3}$/i.test(trimmed)) {
    return trimmed
      .toLowerCase()
      .split('')
      .map((c) => c + c)
      .join('');
  }
  return fallback;
}

/** Formats `<w:t>` with `xml:space="preserve"` when needed for whitespace fidelity. */
function wText(raw: string): string {
  const text = cleanText(raw);
  const preserve = text.length > 0 && (/^\s|\s$|\t/.test(text) || text.includes('  '));
  return `<w:t${preserve ? ' xml:space="preserve"' : ''}>${escapeXml(text)}</w:t>`;
}

/** Builds a run element, turning embedded `\n` into `<w:br/>` line breaks. */
function wRun(
  text: string,
  opts: { bold?: boolean; italic?: boolean; color?: string; sizeHalfPt?: number } = {},
): string {
  const rPrParts: string[] = [];
  if (opts.bold) rPrParts.push('<w:b/>');
  if (opts.italic) rPrParts.push('<w:i/>');
  if (opts.color) rPrParts.push(`<w:color w:val="${normalizeHex(opts.color, INK).toUpperCase()}"/>`);
  if (opts.sizeHalfPt) {
    rPrParts.push(`<w:sz w:val="${opts.sizeHalfPt}"/>`, `<w:szCs w:val="${opts.sizeHalfPt}"/>`);
  }
  const rPr = rPrParts.length ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';

  const lines = cleanText(text).split('\n');
  const inner = lines.map((line, i) => `${i > 0 ? '<w:br/>' : ''}${wText(line)}`).join('');
  return `<w:r>${rPr}${inner}</w:r>`;
}

function wParagraph(
  runsXml: string,
  opts: {
    style?: string;
    keepNext?: boolean;
    spaceBefore?: number;
    spaceAfter?: number;
    bottomBorderColor?: string;
    align?: 'left' | 'center' | 'right';
    outlineLvl?: number;
  } = {},
): string {
  const pPr: string[] = [];
  if (opts.style) pPr.push(`<w:pStyle w:val="${opts.style}"/>`);
  if (opts.keepNext) pPr.push('<w:keepNext/>');
  if (opts.bottomBorderColor) {
    const color = normalizeHex(opts.bottomBorderColor, LINE).toUpperCase();
    pPr.push(`<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="${color}"/></w:pBdr>`);
  }
  if (opts.spaceBefore !== undefined || opts.spaceAfter !== undefined) {
    const attrs =
      (opts.spaceBefore !== undefined ? ` w:before="${opts.spaceBefore}"` : '') +
      (opts.spaceAfter !== undefined ? ` w:after="${opts.spaceAfter}"` : '');
    pPr.push(`<w:spacing${attrs}/>`);
  }
  if (opts.align) pPr.push(`<w:jc w:val="${opts.align}"/>`);
  if (opts.outlineLvl !== undefined) pPr.push(`<w:outlineLvl w:val="${opts.outlineLvl}"/>`);
  return `<w:p>${pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}${runsXml}</w:p>`;
}

function pageMetrics(report: ReportSetup) {
  const base = PAPER_TWIPS[report.paper];
  const width = report.landscape ? base.h : base.w;
  const height = report.landscape ? base.w : base.h;
  const margins = {
    top: mmToTwips(report.margins.top),
    bottom: mmToTwips(report.margins.bottom),
    left: mmToTwips(report.margins.left),
    right: mmToTwips(report.margins.right),
  };
  return {
    width,
    height,
    margins,
    contentWidth: Math.max(2000, width - margins.left - margins.right),
  };
}

function gridWidths(shares: number[], contentWidth: number): number[] {
  if (!shares.length) return [contentWidth];
  const sum = shares.reduce((acc, s) => acc + Math.max(0.01, s), 0);
  // Keep tables whose shares add up to < 1 proportional rather than forcing 100% stretch.
  const targetWidth = sum < 0.99 ? Math.round(contentWidth * Math.max(0.25, sum)) : contentWidth;
  return shares.map((s) => Math.max(360, Math.round((Math.max(0.01, s) / sum) * targetWidth)));
}

function tablePrXml(totalWidth: number): string {
  return (
    `<w:tblPr>` +
    `<w:tblW w:w="${totalWidth}" w:type="dxa"/>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="4" w:space="0" w:color="${LINE.toUpperCase()}"/>` +
    `<w:left w:val="single" w:sz="4" w:space="0" w:color="${LINE.toUpperCase()}"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="${LINE.toUpperCase()}"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="${LINE.toUpperCase()}"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="${LINE.toUpperCase()}"/>` +
    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="${LINE.toUpperCase()}"/>` +
    `</w:tblBorders>` +
    `<w:tblLayout w:type="fixed"/>` +
    `<w:tblCellMar>` +
    `<w:top w:w="55" w:type="dxa"/>` +
    `<w:left w:w="80" w:type="dxa"/>` +
    `<w:bottom w:w="55" w:type="dxa"/>` +
    `<w:right w:w="80" w:type="dxa"/>` +
    `</w:tblCellMar>` +
    `</w:tblPr>`
  );
}

function cellRunsXml(runs: Run[], sizeHalfPt: number): string {
  if (!runs.length) return wParagraph('', { spaceAfter: 0 });
  return runs
    .map((run) => {
      const color = run.color ? normalizeHex(run.color, INK) : run.muted ? MUTED : INK;
      return wParagraph(
        wRun(run.text, { bold: run.bold, color, sizeHalfPt }),
        { spaceAfter: 0 },
      );
    })
    .join('');
}

type EmbeddedLogo = {
  bytes: Uint8Array;
  ext: 'png' | 'jpg';
  mime: 'image/png' | 'image/jpeg';
  name: string;
  cx: number;
  cy: number;
  relId: string;
};

function decodeBase64(raw: string): Uint8Array | null {
  const cleaned = raw.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!cleaned) return null;
  try {
    const binary = atob(cleaned);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return null;
  }
  const width = ((bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!) >>> 0;
  const height = ((bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!) >>> 0;
  return width > 0 && height > 0 ? { width, height } : null;
}

function readJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++]!;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // standalone markers
    if (offset + 1 >= bytes.length) break;
    const segLen = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (segLen < 2 || offset + segLen > bytes.length) break;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof && segLen >= 7) {
      const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
      const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += segLen;
  }
  return null;
}

function prepareLogo(picture: Picture | undefined, relId: string): EmbeddedLogo | null {
  if (!picture || !picture.data) return null;
  const bytes = decodeBase64(picture.data);
  if (!bytes) return null;

  const isPngBytes = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isJpegBytes = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8;

  let ext: 'png' | 'jpg';
  let mime: 'image/png' | 'image/jpeg';
  if (isPngBytes || (!isJpegBytes && /png/i.test(picture.mime))) {
    ext = 'png';
    mime = 'image/png';
  } else if (isJpegBytes || /jpe?g/i.test(picture.mime)) {
    ext = 'jpg';
    mime = 'image/jpeg';
  } else {
    return null;
  }

  const dims = (ext === 'png' ? readPngDimensions(bytes) : readJpegDimensions(bytes)) ?? { width: 220, height: 90 };
  const scale = Math.min(MAX_LOGO_W_EMU / dims.width, MAX_LOGO_H_EMU / dims.height);
  const cx = Math.max(1, Math.round(dims.width * scale));
  const cy = Math.max(1, Math.round(dims.height * scale));
  const name = cleanText(picture.name || `logo.${ext}`).trim() || `logo.${ext}`;
  return { bytes, ext, mime, name, cx, cy, relId };
}

function logoDrawingXml(logo: EmbeddedLogo): string {
  const safeName = escapeXml(logo.name);
  return (
    `<w:r>` +
    `<w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${logo.cx}" cy="${logo.cy}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="1" name="Company Logo" descr="${safeName}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic>` +
    `<a:graphicData uri="${PIC_NS}">` +
    `<pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="1" name="${safeName}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${logo.relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${logo.cx}" cy="${logo.cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic>` +
    `</a:graphicData>` +
    `</a:graphic>` +
    `</wp:inline>` +
    `</w:drawing>` +
    `</w:r>`
  );
}

function tcXml(
  width: number,
  bodyXml: string,
  opts: { fill?: string; span?: number; vAlign?: 'top' | 'center' | 'bottom' } = {},
): string {
  const tcPr: string[] = [`<w:tcW w:w="${width}" w:type="dxa"/>`];
  if (opts.span && opts.span > 1) tcPr.push(`<w:gridSpan w:val="${opts.span}"/>`);
  if (opts.fill) tcPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${normalizeHex(opts.fill, BAND).toUpperCase()}"/>`);
  tcPr.push(`<w:vAlign w:val="${opts.vAlign ?? 'top'}"/>`);
  // ECMA-376 requires at least one <w:p> inside every <w:tc>.
  return `<w:tc><w:tcPr>${tcPr.join('')}</w:tcPr>${bodyXml || wParagraph('', { spaceAfter: 0 })}</w:tc>`;
}

function isSignoffTable(block: Extract<Block, { type: 'table' }>): boolean {
  return (
    block.head?.length === 4 &&
    block.head[0] === 'Name' &&
    block.head[1] === 'Role' &&
    block.head[2] === 'Signature' &&
    block.head[3] === 'Date'
  );
}

function renderTable(block: Extract<Block, { type: 'table' }>, contentWidth: number, accent: string): string {
  const signoff = isSignoffTable(block);
  const head = signoff ? ['Name', 'Role / Discipline', 'Signature', 'Date'] : block.head;
  const colWidths = gridWidths(block.widths, contentWidth);
  const totalWidth = colWidths.reduce((a, b) => a + b, 0);
  const gridXml = `<w:tblGrid>${colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  const accentInk = textOn(`#${accent}`).slice(1);
  const rowsXml: string[] = [];

  if (head && head.length) {
    const cells = colWidths
      .map((w, i) =>
        tcXml(
          w,
          wParagraph(wRun(head[i] ?? '', { bold: true, color: accentInk, sizeHalfPt: 16 }), { spaceAfter: 0 }),
          { fill: accent, vAlign: 'center' },
        ),
      )
      .join('');
    rowsXml.push(`<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${cells}</w:tr>`);
  }

  const rowHeightXml = signoff ? `<w:trHeight w:val="${SIGNOFF_ROW_HEIGHT_TWIPS}" w:hRule="atLeast"/>` : '';

  for (const row of block.rows as Row[]) {
    if (row.band) {
      const first = row.cells[0] ?? { runs: [] };
      const body = cellRunsXml(first.runs, 16);
      rowsXml.push(
        `<w:tr><w:trPr><w:cantSplit/></w:trPr>${tcXml(totalWidth, body, {
          fill: first.fill ?? BAND,
          span: colWidths.length,
          vAlign: 'center',
        })}</w:tr>`,
      );
      continue;
    }
    const cells = colWidths
      .map((w, i) => {
        const cell: Cell = row.cells[i] ?? { runs: [] };
        return tcXml(w, cellRunsXml(cell.runs, 16), {
          fill: cell.fill,
          vAlign: signoff ? 'center' : 'top',
        });
      })
      .join('');
    rowsXml.push(`<w:tr><w:trPr><w:cantSplit/>${rowHeightXml}</w:trPr>${cells}</w:tr>`);
  }

  if (!rowsXml.length) {
    const empty = colWidths.map((w) => tcXml(w, wParagraph('', { spaceAfter: 0 }))).join('');
    rowsXml.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${empty}</w:tr>`);
  }

  return `<w:tbl>${tablePrXml(totalWidth)}${gridXml}${rowsXml.join('')}</w:tbl>${wParagraph('', { spaceAfter: 100 })}`;
}

function renderCover(
  block: Extract<Block, { type: 'cover' }>,
  contentWidth: number,
  accent: string,
  logo: EmbeddedLogo | null,
): string {
  const parts: string[] = [];
  if (logo) {
    parts.push(wParagraph(logoDrawingXml(logo), { spaceBefore: 240, spaceAfter: 360 }));
  }
  if (block.kicker) {
    parts.push(
      wParagraph(wRun(block.kicker.toUpperCase(), { bold: true, color: accent, sizeHalfPt: 20 }), {
        spaceBefore: logo ? 240 : 1200,
        spaceAfter: 160,
      }),
    );
  }
  parts.push(
    wParagraph(wRun(block.title, { bold: true, color: accent, sizeHalfPt: 52 }), {
      style: 'Title',
      spaceAfter: 160,
    }),
  );
  if (block.subtitle) {
    parts.push(
      wParagraph(wRun(block.subtitle, { color: MUTED, sizeHalfPt: 26 }), {
        style: 'Subtitle',
        spaceAfter: 280,
      }),
    );
  }
  parts.push(wParagraph('', { bottomBorderColor: accent, spaceAfter: 360 }));

  if (block.facts.length) {
    const labelW = Math.round(contentWidth * 0.28);
    const valW = Math.min(Math.round(contentWidth * 0.56), contentWidth - labelW);
    const totalW = labelW + valW;
    const rowsXml = block.facts
      .map(([label, value]) => {
        const c1 = tcXml(
          labelW,
          wParagraph(wRun(label, { bold: true, color: MUTED, sizeHalfPt: 19 }), { spaceAfter: 0 }),
          { fill: BAND },
        );
        const c2 = tcXml(valW, wParagraph(wRun(value, { color: INK, sizeHalfPt: 19 }), { spaceAfter: 0 }));
        return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${c1}${c2}</w:tr>`;
      })
      .join('');
    parts.push(
      `<w:tbl>${tablePrXml(totalW)}<w:tblGrid><w:gridCol w:w="${labelW}"/><w:gridCol w:w="${valW}"/></w:tblGrid>${rowsXml}</w:tbl>`,
    );
  }

  if (block.text) {
    parts.push(wParagraph('', { spaceAfter: 200 }));
    for (const line of cleanText(block.text).split('\n')) {
      parts.push(wParagraph(line ? wRun(line, { color: INK, sizeHalfPt: 20 }) : '', { spaceAfter: 100 }));
    }
  }
  return parts.join('');
}

function renderContents(title: string, blocks: Block[], accent: string): string {
  const parts: string[] = [
    wParagraph(wRun(title, { bold: true, color: accent, sizeHalfPt: 32 }), {
      style: 'Heading1',
      keepNext: true,
      spaceBefore: 120,
      spaceAfter: 160,
    }),
  ];
  const headings = blocks.filter((b): b is Extract<Block, { type: 'heading' }> => b.type === 'heading');
  // Emit a live Word TOC field wrapping a static snapshot of headings so non-updating viewers still display it.
  const tocStart =
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r><w:instrText xml:space="preserve"> TOC \\o &quot;1-2&quot; \\h \\z \\u </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r>`;
  const tocEnd = `<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

  if (!headings.length) {
    parts.push(wParagraph(`${tocStart}${wRun('No sections included.', { italic: true, color: MUTED, sizeHalfPt: 18 })}${tocEnd}`));
    return parts.join('');
  }

  headings.forEach((h, i) => {
    const prefix = i === 0 ? tocStart : '';
    const suffix = i === headings.length - 1 ? tocEnd : '';
    const label = h.level === 2 ? `    ${h.text}` : h.text;
    parts.push(
      wParagraph(
        `${prefix}${wRun(label, {
          bold: h.level === 1,
          color: h.level === 1 ? INK : MUTED,
          sizeHalfPt: h.level === 1 ? 19 : 17,
        })}${suffix}`,
        { spaceAfter: h.level === 1 ? 70 : 40 },
      ),
    );
  });
  return parts.join('');
}

function buildStylesXml(accent: string): string {
  const accentUp = accent.toUpperCase();
  const inkUp = INK.toUpperCase();
  const mutedUp = MUTED.toUpperCase();
  return (
    `${XML_DECLARATION}` +
    `<w:styles xmlns:w="${W_NS}">` +
    `<w:docDefaults>` +
    `<w:rPrDefault><w:rPr>` +
    `<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>` +
    `<w:color w:val="${inkUp}"/>` +
    `<w:sz w:val="19"/><w:szCs w:val="19"/>` +
    `</w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="252" w:lineRule="auto"/></w:pPr></w:pPrDefault>` +
    `</w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal">` +
    `<w:name w:val="Normal"/>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Title">` +
    `<w:name w:val="Title"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:pPr><w:spacing w:after="160"/></w:pPr>` +
    `<w:rPr><w:b/><w:color w:val="${accentUp}"/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Subtitle">` +
    `<w:name w:val="Subtitle"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:rPr><w:color w:val="${mutedUp}"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading1">` +
    `<w:name w:val="heading 1"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="${accentUp}"/></w:pBdr><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>` +
    `<w:rPr><w:b/><w:color w:val="${accentUp}"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>` +
    `</w:style>` +
    `<w:style w:type="paragraph" w:styleId="Heading2">` +
    `<w:name w:val="heading 2"/>` +
    `<w:basedOn w:val="Normal"/>` +
    `<w:next w:val="Normal"/>` +
    `<w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr>` +
    `<w:rPr><w:b/><w:color w:val="${inkUp}"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr>` +
    `</w:style>` +
    `</w:styles>`
  );
}

function fieldRuns(name: 'PAGE' | 'NUMPAGES'): string {
  return (
    `<w:r><w:rPr><w:color w:val="${MUTED.toUpperCase()}"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r><w:rPr><w:color w:val="${MUTED.toUpperCase()}"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:instrText xml:space="preserve"> ${name} </w:instrText></w:r>` +
    `<w:r><w:rPr><w:color w:val="${MUTED.toUpperCase()}"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:r><w:rPr><w:color w:val="${MUTED.toUpperCase()}"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:t>1</w:t></w:r>` +
    `<w:r><w:rPr><w:color w:val="${MUTED.toUpperCase()}"/><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
  );
}

function buildHeaderXml(text: string): string {
  return (
    `${XML_DECLARATION}` +
    `<w:hdr xmlns:w="${W_NS}">` +
    wParagraph(wRun(text, { color: MUTED, sizeHalfPt: 16 }), {
      bottomBorderColor: LINE,
      spaceAfter: 60,
      align: 'right',
    }) +
    `</w:hdr>`
  );
}

function buildFooterXml(text: string, pageNumbers: boolean): string {
  const runs: string[] = [];
  if (text) runs.push(wRun(text, { color: MUTED, sizeHalfPt: 16 }));
  if (text && pageNumbers) runs.push(wRun('   |   ', { color: MUTED, sizeHalfPt: 16 }));
  if (pageNumbers) {
    runs.push(wRun('Page ', { color: MUTED, sizeHalfPt: 16 }));
    runs.push(fieldRuns('PAGE'));
    runs.push(wRun(' of ', { color: MUTED, sizeHalfPt: 16 }));
    runs.push(fieldRuns('NUMPAGES'));
  }
  return (
    `${XML_DECLARATION}` +
    `<w:ftr xmlns:w="${W_NS}">` +
    wParagraph(runs.join(''), { spaceAfter: 0, align: 'right' }) +
    `</w:ftr>`
  );
}

// ---- v2 PHA Platform Appendices ----

const plainCell = (text: string, more: Omit<Run, 'text'> = {}): Cell => ({
  runs: text ? [{ text, ...more }] : [],
});

function formatChecklistAnswer(q: ChecklistQuestion): string {
  const raw = q.answer.trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (q.type === 'yes-no-na') {
    if (lower === 'yes') return 'Yes';
    if (lower === 'no') return 'No';
    if (lower === 'na' || lower === 'n/a') return 'N/A';
  }
  if (q.type === 'pass-fail') {
    if (lower === 'pass') return 'Pass';
    if (lower === 'fail') return 'Fail';
    if (lower === 'na' || lower === 'n/a') return 'N/A';
  }
  return raw;
}

function checklistStatusCell(status: ChecklistQuestion['status']): Cell {
  const label = QUESTION_STATUS_LABELS[status];
  if (status === 'gap') {
    return { fill: '#fee2e2', runs: [{ text: label, color: '#991b1b', bold: true }] };
  }
  if (status === 'compliant') {
    return { fill: '#dcfce7', runs: [{ text: label, color: '#166534', bold: true }] };
  }
  if (status === 'na') {
    return { fill: '#f1f5f9', runs: [{ text: label, color: '#475569' }] };
  }
  return plainCell(label, { muted: true });
}

function checklistPriorityCell(priority: ChecklistQuestion['priority']): Cell {
  if (!priority) return { runs: [] };
  const label = QUESTION_PRIORITY_LABELS[priority];
  if (priority === 'high') return plainCell(label, { color: '#b91c1c', bold: true });
  if (priority === 'medium') return plainCell(label, { color: '#b45309', bold: true });
  return plainCell(label, { muted: true });
}

function checklistEvidenceCell(q: ChecklistQuestion): Cell {
  const runs: Run[] = [];
  if (q.evidence.trim()) runs.push({ text: `Evidence: ${q.evidence.trim()}` });
  if (q.notes.trim()) runs.push({ text: q.evidence.trim() ? `Notes: ${q.notes.trim()}` : q.notes.trim() });
  if (q.recommendationText?.trim()) {
    runs.push({ text: `Rec: ${q.recommendationText.trim()}`, muted: true });
  }
  return { runs };
}

function checklistBlocks(entries: Entries): Block[] {
  if (!entries.has(CHECKLISTS_ID)) return [];
  const checklists: CustomChecklist[] = checklistsOf(entries).checklists;
  if (!checklists.length) return [];

  const blocks: Block[] = [{ type: 'page' }, { type: 'heading', level: 1, text: 'Compliance Checklists' }];

  for (const checklist of checklists) {
    const heading = checklist.standard ? `${checklist.title} (${checklist.standard})` : checklist.title;
    blocks.push({ type: 'heading', level: 2, text: heading });
    if (checklist.description.trim()) {
      blocks.push({ type: 'text', text: checklist.description.trim() });
    }
    const counts = { compliant: 0, gap: 0, na: 0, unanswered: 0 };
    for (const q of checklist.questions) counts[q.status]++;
    blocks.push({
      type: 'text',
      muted: true,
      text: `Total: ${checklist.questions.length}  |  Compliant: ${counts.compliant}  |  Gaps: ${counts.gap}  |  N/A: ${counts.na}  |  Unanswered: ${counts.unanswered}`,
    });

    if (!checklist.questions.length) {
      blocks.push({ type: 'text', text: 'No questions recorded in this checklist.', muted: true });
      continue;
    }

    blocks.push({
      type: 'table',
      widths: [0.14, 0.3, 0.1, 0.11, 0.25, 0.1],
      head: ['Section', 'Question', 'Answer', 'Status', 'Evidence / Notes', 'Priority'],
      rows: checklist.questions.map((q) => ({
        cells: [
          plainCell(q.section, { bold: true }),
          plainCell(q.prompt),
          plainCell(formatChecklistAnswer(q)),
          checklistStatusCell(q.status),
          checklistEvidenceCell(q),
          checklistPriorityCell(q.priority),
        ],
      })),
    });
  }

  return blocks;
}

function barrierTitleCell(barrier: BowtieBarrier): Cell {
  const runs: Run[] = [{ text: barrier.title || 'Barrier', bold: true }];
  const meta: string[] = [];
  if (barrier.owner.trim()) meta.push(`Owner: ${barrier.owner.trim()}`);
  if (barrier.pfd?.trim()) meta.push(`PFD: ${barrier.pfd.trim()}`);
  if (meta.length) runs.push({ text: meta.join(' · '), muted: true });
  return { runs };
}

function barrierEffectivenessCell(barrier: BowtieBarrier): Cell {
  const colors = EFFECTIVENESS_COLORS[barrier.effectiveness];
  return {
    fill: colors.tint,
    runs: [{ text: EFFECTIVENESS_LABELS[barrier.effectiveness], color: colors.ink, bold: true }],
  };
}

function degradationCell(barrier: BowtieBarrier): Cell {
  if (!barrier.degradationFactors.length) return { runs: [] };
  const runs: Run[] = [];
  for (const df of barrier.degradationFactors) {
    runs.push({ text: `• ${df.factor}` });
    if (df.controls.length) {
      runs.push({ text: `  Controls: ${df.controls.join('; ')}`, muted: true });
    }
  }
  return { runs };
}

function bowtieBlocks(entries: Entries): Block[] {
  const diagrams: BowtieDiagram[] = bowtiesOf(entries).diagrams;
  if (!diagrams.length) return [];

  const blocks: Block[] = [{ type: 'page' }, { type: 'heading', level: 1, text: 'Bowtie Analyses' }];

  for (const diagram of diagrams) {
    blocks.push({ type: 'heading', level: 2, text: diagram.name || 'Untitled Bowtie' });

    const hazardRuns: Run[] = [{ text: diagram.hazard.title || 'Process Hazard', bold: true }];
    if (diagram.hazard.description.trim()) hazardRuns.push({ text: diagram.hazard.description.trim(), muted: true });
    const topEventRuns: Run[] = [{ text: diagram.topEvent.title || 'Top Event', bold: true }];
    if (diagram.topEvent.description.trim()) topEventRuns.push({ text: diagram.topEvent.description.trim(), muted: true });

    blocks.push({
      type: 'table',
      widths: [0.22, 0.78],
      head: ['Bowtie Element', 'Definition'],
      rows: [
        { cells: [{ fill: '#fef3c7', runs: [{ text: 'Hazard', color: '#92400e', bold: true }] }, { runs: hazardRuns }] },
        {
          cells: [
            { fill: '#fee2e2', runs: [{ text: 'Top Event', color: '#991b1b', bold: true }] },
            { runs: topEventRuns },
          ],
        },
      ],
    });

    if (diagram.threats.length) {
      const threatRows: Row[] = [];
      for (const threat of diagram.threats) {
        if (!threat.barriers.length) {
          threatRows.push({
            cells: [
              plainCell(threat.title, { bold: true }),
              plainCell(threat.frequency ?? ''),
              plainCell('No preventive barriers', { muted: true }),
              { runs: [] },
              { runs: [] },
              { runs: [] },
            ],
          });
          continue;
        }
        threat.barriers.forEach((barrier, bi) => {
          threatRows.push({
            cells: [
              bi === 0 ? plainCell(threat.title, { bold: true }) : plainCell(threat.title, { muted: true }),
              plainCell(bi === 0 ? (threat.frequency ?? '') : ''),
              barrierTitleCell(barrier),
              plainCell(BARRIER_TYPE_LABELS[barrier.barrierType]),
              barrierEffectivenessCell(barrier),
              degradationCell(barrier),
            ],
          });
        });
      }
      blocks.push({
        type: 'table',
        widths: [0.2, 0.1, 0.22, 0.11, 0.12, 0.25],
        head: ['Threat', 'Frequency', 'Preventive Barrier', 'Type', 'Effectiveness', 'Degradation Factors & Controls'],
        rows: threatRows,
      });
    } else {
      blocks.push({ type: 'text', text: 'No threats recorded for this Bowtie diagram.', muted: true });
    }

    if (diagram.consequences.length) {
      const consRows: Row[] = [];
      for (const cons of diagram.consequences) {
        const severityCell: Cell =
          cons.severity && cons.riskColor
            ? { fill: cons.riskColor, runs: [{ text: cons.severity, color: textOn(cons.riskColor), bold: true }] }
            : plainCell(cons.severity ?? '');
        if (!cons.barriers.length) {
          consRows.push({
            cells: [
              plainCell(cons.title, { bold: true }),
              severityCell,
              plainCell('No mitigative barriers', { muted: true }),
              { runs: [] },
              { runs: [] },
              { runs: [] },
            ],
          });
          continue;
        }
        cons.barriers.forEach((barrier, bi) => {
          consRows.push({
            cells: [
              bi === 0 ? plainCell(cons.title, { bold: true }) : plainCell(cons.title, { muted: true }),
              bi === 0 ? severityCell : { runs: [] },
              barrierTitleCell(barrier),
              plainCell(BARRIER_TYPE_LABELS[barrier.barrierType]),
              barrierEffectivenessCell(barrier),
              degradationCell(barrier),
            ],
          });
        });
      }
      blocks.push({
        type: 'table',
        widths: [0.2, 0.1, 0.22, 0.11, 0.12, 0.25],
        head: ['Consequence', 'Severity', 'Mitigative Barrier', 'Type', 'Effectiveness', 'Degradation Factors & Controls'],
        rows: consRows,
      });
    } else {
      blocks.push({ type: 'text', text: 'No consequences recorded for this Bowtie diagram.', muted: true });
    }
  }

  return blocks;
}

function methodColumnWidths(columns: MethodColumn[]): number[] {
  const weights = columns.map((c) => (c.width === 'wide' ? 3 : c.width === 'narrow' ? 1 : 2));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => w / total);
}

function methodRiskCell(matrix: Matrix, col: MethodColumn, riskValues: Record<string, string>): Cell {
  const stage = resolveRiskStage(matrix, col);
  const rating = ratingOf(matrix, { values: riskValues }, stage.id);
  const { worst, likelihood } = rating;
  if (!worst || !likelihood) return { runs: [] };
  if (matrix.categories.length < 2) {
    return {
      fill: worst.risk.color,
      runs: [
        {
          text: `${worst.severity.code}${likelihood.code} ${worst.risk.name}`,
          color: textOn(worst.risk.color),
          bold: true,
        },
      ],
    };
  }
  const lines = matrix.categories.flatMap((category) => {
    const severity = rating.severities[category.id];
    const rank = severity && rankAt(matrix, likelihood.id, severity.id);
    return rank ? [`${category.name}: ${severity.code}${likelihood.code} ${rank.name}`] : [];
  });
  return {
    fill: worst.risk.color,
    runs: [{ text: lines.join('\n'), color: textOn(worst.risk.color), bold: true }],
  };
}

function methodRpnCell(assessment: RiskAssessment, row: RiskAssessment['groups'][number]['rows'][number]): Cell {
  const rpn = computeRpn(assessment.schema, row);
  if (rpn === null) return { runs: [] };
  const band = rpnBand(rpn);
  const palette: Record<Exclude<ReturnType<typeof rpnBand>, 'none'>, { fill: string; color: string }> = {
    critical: { fill: '#fee2e2', color: '#991b1b' },
    high: { fill: '#ffedd5', color: '#9a3412' },
    medium: { fill: '#fef3c7', color: '#92400e' },
    low: { fill: '#dcfce7', color: '#166534' },
  };
  const style = band === 'none' ? null : palette[band];
  return style
    ? { fill: style.fill, runs: [{ text: String(rpn), color: style.color, bold: true }] }
    : plainCell(String(rpn), { bold: true });
}

function methodologyBlocks(entries: Entries): Block[] {
  const assessments = methodologiesOf(entries).assessments;
  if (!assessments.length) return [];

  const matrix = matrixOf(entries);
  const blocks: Block[] = [{ type: 'page' }, { type: 'heading', level: 1, text: 'Risk Assessments' }];

  for (const assessment of assessments) {
    const codeLabel = METHOD_CODE_LABELS[assessment.schema.code] ?? assessment.schema.code;
    blocks.push({ type: 'heading', level: 2, text: `${assessment.title} (${codeLabel})` });
    if (assessment.schema.description.trim()) {
      blocks.push({ type: 'text', text: assessment.schema.description.trim(), muted: true });
    }
    const cols = assessment.schema.columns;
    if (!cols.length) {
      blocks.push({ type: 'text', text: 'No columns defined for this assessment.', muted: true });
      continue;
    }

    const rows: Row[] = [];
    for (const group of assessment.groups) {
      const bandLabel = group.description.trim() ? `${group.name} — ${group.description.trim()}` : group.name;
      rows.push({ band: true, cells: [plainCell(bandLabel, { bold: true })] });
      if (!group.rows.length) {
        rows.push({ band: true, cells: [plainCell('No items recorded.', { muted: true })] });
        continue;
      }
      for (const row of group.rows) {
        rows.push({
          cells: cols.map((col) => {
            if (col.type === 'risk') return methodRiskCell(matrix, col, row.riskValues);
            if (col.type === 'rpn') return methodRpnCell(assessment, row);
            const text = cellDisplayText(assessment.schema, col, row, matrix);
            if ((col.type === 'controls' || col.type === 'actions') && text.includes('\n')) {
              const items = text
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean);
              return { runs: items.map((item) => ({ text: `• ${item}` })) };
            }
            return plainCell(text);
          }),
        });
      }
    }

    blocks.push({
      type: 'table',
      widths: methodColumnWidths(cols),
      head: cols.map((c) => c.name),
      rows,
    });
  }

  return blocks;
}

function buildSettingsXml(): string {
  return (
    `${XML_DECLARATION}` +
    `<w:settings xmlns:w="${W_NS}">` +
    `<w:updateFields w:val="true"/>` +
    `</w:settings>`
  );
}

function buildContentTypesXml(hasHeader: boolean, hasFooter: boolean, logo: EmbeddedLogo | null): string {
  return (
    `${XML_DECLARATION}` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    (logo ? `<Default Extension="${logo.ext}" ContentType="${logo.mime}"/>` : '') +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
    (hasHeader
      ? `<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`
      : '') +
    (hasFooter
      ? `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`
      : '') +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
    `</Types>`
  );
}

function buildRootRelsXml(): string {
  return (
    `${XML_DECLARATION}` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
    `</Relationships>`
  );
}

function buildDocumentRelsXml(
  headerRelId: string,
  footerRelId: string,
  logo: EmbeddedLogo | null,
): string {
  const rels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>`,
  ];
  if (headerRelId) {
    rels.push(
      `<Relationship Id="${headerRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>`,
    );
  }
  if (footerRelId) {
    rels.push(
      `<Relationship Id="${footerRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`,
    );
  }
  if (logo) {
    rels.push(
      `<Relationship Id="${logo.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.${logo.ext}"/>`,
    );
  }
  return (
    `${XML_DECLARATION}` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    rels.join('') +
    `</Relationships>`
  );
}

function buildCorePropsXml(title: string): string {
  const now = new Date().toISOString();
  return (
    `${XML_DECLARATION}` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"` +
    ` xmlns:dc="http://purl.org/dc/elements/1.1/"` +
    ` xmlns:dcterms="http://purl.org/dc/terms/"` +
    ` xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${escapeXml(title)}</dc:title>` +
    `<dc:creator>Hazwright</dc:creator>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>` +
    `</cp:coreProperties>`
  );
}

function buildAppPropsXml(): string {
  return (
    `${XML_DECLARATION}` +
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
    `<Application>Hazwright</Application>` +
    `</Properties>`
  );
}

/** Builds a Word (.docx) report from the study using the same layout and blocks as the PDF report. */
export function makeDocx(entries: Entries, studyTitle: string, today: string): Uint8Array {
  const study = read(entries, studyTitle, today);
  const { report, words } = study;
  const accent = normalizeHex(report.accent, '0f6cbd');
  const blocks: Block[] = [
    ...blocksOf(entries, studyTitle, today),
    ...checklistBlocks(entries),
    ...bowtieBlocks(entries),
    ...methodologyBlocks(entries),
  ];
  const metrics = pageMetrics(report);

  const headerText = fill(report.header, words).trim();
  const footerText = fill(report.footer, words).trim();
  const hasHeader = headerText.length > 0;
  const hasFooter = footerText.length > 0 || report.pageNumbers;
  let nextRel = 3;
  const headerRelId = hasHeader ? `rId${nextRel++}` : '';
  const footerRelId = hasFooter ? `rId${nextRel++}` : '';
  const hasCover = blocks.some((b) => b.type === 'cover');
  const logo =
    hasCover && report.logo ? prepareLogo(pictureOf(entries, report.logo), `rId${nextRel++}`) : null;

  const bodyParts: string[] = [];
  let lastWasPage = true;
  const startsWithCover = blocks[0]?.type === 'cover';

  blocks.forEach((block, i) => {
    if (block.type === 'page') {
      const hasMore = blocks.slice(i + 1).some((b) => b.type !== 'page');
      if (!lastWasPage && hasMore) {
        bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
        lastWasPage = true;
      }
      return;
    }
    lastWasPage = false;

    switch (block.type) {
      case 'cover':
        bodyParts.push(renderCover(block, metrics.contentWidth, accent, logo));
        break;
      case 'contents':
        bodyParts.push(renderContents(block.title, blocks, accent));
        break;
      case 'heading':
        if (block.level === 1) {
          bodyParts.push(
            wParagraph(wRun(block.text, { bold: true, color: accent, sizeHalfPt: 32 }), {
              style: 'Heading1',
              keepNext: true,
              outlineLvl: 0,
            }),
          );
        } else {
          bodyParts.push(
            wParagraph(wRun(block.text, { bold: true, color: INK, sizeHalfPt: 23 }), {
              style: 'Heading2',
              keepNext: true,
              outlineLvl: 1,
            }),
          );
        }
        break;
      case 'text':
        for (const line of cleanText(block.text).split('\n')) {
          bodyParts.push(
            wParagraph(
              line
                ? wRun(line, { bold: block.bold, color: block.muted ? MUTED : INK, sizeHalfPt: 19 })
                : '',
              { spaceAfter: 80 },
            ),
          );
        }
        break;
      case 'table':
        bodyParts.push(renderTable(block, metrics.contentWidth, accent));
        break;
    }
  });

  if (!bodyParts.length) {
    bodyParts.push(wParagraph(''));
  }

  const orient = report.landscape ? 'landscape' : 'portrait';
  const sectPr =
    `<w:sectPr>` +
    (hasHeader ? `<w:headerReference w:type="default" r:id="${headerRelId}"/>` : '') +
    (hasFooter ? `<w:footerReference w:type="default" r:id="${footerRelId}"/>` : '') +
    `<w:pgSz w:w="${metrics.width}" w:h="${metrics.height}" w:orient="${orient}"/>` +
    `<w:pgMar w:top="${metrics.margins.top}" w:right="${metrics.margins.right}" w:bottom="${metrics.margins.bottom}" w:left="${metrics.margins.left}" w:header="360" w:footer="360" w:gutter="0"/>` +
    (startsWithCover ? '<w:titlePg/>' : '') +
    `</w:sectPr>`;

  const documentXml =
    `${XML_DECLARATION}` +
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="${WP_NS}" xmlns:a="${A_NS}" xmlns:pic="${PIC_NS}">` +
    `<w:body>${bodyParts.join('')}${sectPr}</w:body>` +
    `</w:document>`;

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(buildContentTypesXml(hasHeader, hasFooter, logo)),
    '_rels/.rels': strToU8(buildRootRelsXml()),
    'docProps/core.xml': strToU8(buildCorePropsXml(words.title || studyTitle)),
    'docProps/app.xml': strToU8(buildAppPropsXml()),
    'word/_rels/document.xml.rels': strToU8(buildDocumentRelsXml(headerRelId, footerRelId, logo)),
    'word/styles.xml': strToU8(buildStylesXml(accent)),
    'word/settings.xml': strToU8(buildSettingsXml()),
    'word/document.xml': strToU8(documentXml),
  };

  if (hasHeader) files['word/header1.xml'] = strToU8(buildHeaderXml(headerText));
  if (hasFooter) files['word/footer1.xml'] = strToU8(buildFooterXml(footerText, report.pageNumbers));
  if (logo) files[`word/media/logo.${logo.ext}`] = logo.bytes;

  return zipSync(files, { level: 6 });
}
