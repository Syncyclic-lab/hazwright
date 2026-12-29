// Pure offline OOXML (.docx) Word report generator. Reuses the report blocks
// from report-content.ts and packages them with fflate — zero extra dependencies.
import { strToU8, zipSync } from 'fflate';
import type { Entries } from './model';
import { blocksOf, read, type Block, type Cell, type Row, type Run } from './report-content';
import { fill, type Paper, type ReportSetup } from './report';
import { textOn } from './risk';

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

// XML 1.0 forbids C0 controls except TAB (0x09), LF (0x0A), and CR (0x0D), plus FFFE/FFFF.
const ILLEGAL_XML_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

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

function tcXml(
  width: number,
  bodyXml: string,
  opts: { fill?: string; span?: number; vAlign?: 'top' | 'center' } = {},
): string {
  const tcPr: string[] = [`<w:tcW w:w="${width}" w:type="dxa"/>`];
  if (opts.span && opts.span > 1) tcPr.push(`<w:gridSpan w:val="${opts.span}"/>`);
  if (opts.fill) tcPr.push(`<w:shd w:val="clear" w:color="auto" w:fill="${normalizeHex(opts.fill, BAND).toUpperCase()}"/>`);
  tcPr.push(`<w:vAlign w:val="${opts.vAlign ?? 'top'}"/>`);
  // ECMA-376 requires at least one <w:p> inside every <w:tc>.
  return `<w:tc><w:tcPr>${tcPr.join('')}</w:tcPr>${bodyXml || wParagraph('', { spaceAfter: 0 })}</w:tc>`;
}

function renderTable(block: Extract<Block, { type: 'table' }>, contentWidth: number, accent: string): string {
  const colWidths = gridWidths(block.widths, contentWidth);
  const totalWidth = colWidths.reduce((a, b) => a + b, 0);
  const gridXml = `<w:tblGrid>${colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;
  const accentInk = textOn(`#${accent}`).slice(1);
  const rowsXml: string[] = [];

  if (block.head && block.head.length) {
    const cells = colWidths
      .map((w, i) =>
        tcXml(
          w,
          wParagraph(wRun(block.head![i] ?? '', { bold: true, color: accentInk, sizeHalfPt: 16 }), { spaceAfter: 0 }),
          { fill: accent, vAlign: 'center' },
        ),
      )
      .join('');
    rowsXml.push(`<w:tr><w:trPr><w:cantSplit/><w:tblHeader/></w:trPr>${cells}</w:tr>`);
  }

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
        return tcXml(w, cellRunsXml(cell.runs, 16), { fill: cell.fill });
      })
      .join('');
    rowsXml.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells}</w:tr>`);
  }

  if (!rowsXml.length) {
    const empty = colWidths.map((w) => tcXml(w, wParagraph('', { spaceAfter: 0 }))).join('');
    rowsXml.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${empty}</w:tr>`);
  }

  return `<w:tbl>${tablePrXml(totalWidth)}${gridXml}${rowsXml.join('')}</w:tbl>${wParagraph('', { spaceAfter: 100 })}`;
}

function renderCover(block: Extract<Block, { type: 'cover' }>, contentWidth: number, accent: string): string {
  const parts: string[] = [];
  if (block.kicker) {
    parts.push(
      wParagraph(wRun(block.kicker.toUpperCase(), { bold: true, color: accent, sizeHalfPt: 20 }), {
        spaceBefore: 1200,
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

function buildContentTypesXml(hasHeader: boolean, hasFooter: boolean): string {
  return (
    `${XML_DECLARATION}` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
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

function buildDocumentRelsXml(hasHeader: boolean, hasFooter: boolean): string {
  const rels = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
  ];
  if (hasHeader) {
    rels.push(
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>`,
    );
  }
  if (hasFooter) {
    const id = hasHeader ? 'rId3' : 'rId2';
    rels.push(
      `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`,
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
  const blocks = blocksOf(entries, studyTitle, today);
  const metrics = pageMetrics(report);

  const headerText = fill(report.header, words).trim();
  const footerText = fill(report.footer, words).trim();
  const hasHeader = headerText.length > 0;
  const hasFooter = footerText.length > 0 || report.pageNumbers;
  const footerRelId = hasHeader ? 'rId3' : 'rId2';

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
        bodyParts.push(renderCover(block, metrics.contentWidth, accent));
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
    (hasHeader ? `<w:headerReference w:type="default" r:id="rId2"/>` : '') +
    (hasFooter ? `<w:footerReference w:type="default" r:id="${footerRelId}"/>` : '') +
    `<w:pgSz w:w="${metrics.width}" w:h="${metrics.height}" w:orient="${orient}"/>` +
    `<w:pgMar w:top="${metrics.margins.top}" w:right="${metrics.margins.right}" w:bottom="${metrics.margins.bottom}" w:left="${metrics.margins.left}" w:header="360" w:footer="360" w:gutter="0"/>` +
    (startsWithCover ? '<w:titlePg/>' : '') +
    `</w:sectPr>`;

  const documentXml =
    `${XML_DECLARATION}` +
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}">` +
    `<w:body>${bodyParts.join('')}${sectPr}</w:body>` +
    `</w:document>`;

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(buildContentTypesXml(hasHeader, hasFooter)),
    '_rels/.rels': strToU8(buildRootRelsXml()),
    'docProps/core.xml': strToU8(buildCorePropsXml(words.title || studyTitle)),
    'docProps/app.xml': strToU8(buildAppPropsXml()),
    'word/_rels/document.xml.rels': strToU8(buildDocumentRelsXml(hasHeader, hasFooter)),
    'word/styles.xml': strToU8(buildStylesXml(accent)),
    'word/document.xml': strToU8(documentXml),
  };

  if (hasHeader) files['word/header1.xml'] = strToU8(buildHeaderXml(headerText));
  if (hasFooter) files['word/footer1.xml'] = strToU8(buildFooterXml(footerText, report.pageNumbers));

  return zipSync(files, { level: 6 });
}
