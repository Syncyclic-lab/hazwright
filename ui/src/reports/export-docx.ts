// Pure offline OOXML (.docx) Word report generator using report-content blocks and fflate.
import { strToU8, zipSync } from 'fflate';
import type { Entries } from '../study/model';
import { cleanXmlText, corePropsXml, CT_NS, DOC_REL, escXml, normHex, REL_NS, rootRelsXml, XML_DECL } from '../study/ooxml';
import { fill, pictureOf, type Paper, type Picture } from '../study/report';
import { blocksOf, read, type Block, type Cell, type Run } from './report-content';
import { textOn } from '../study/risk';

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
const tcXml = (w: number, body: string, o: { fill?: string; span?: number; vAlign?: 'top' | 'center' | 'bottom'; vMerge?: 'restart' | 'continue' } = {}) =>
  `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${o.span && o.span > 1 ? `<w:gridSpan w:val="${o.span}"/>` : ''}${o.vMerge === 'restart' ? '<w:vMerge w:val="restart"/>' : o.vMerge === 'continue' ? '<w:vMerge/>' : ''}${o.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${normHex(o.fill, BAND).toUpperCase()}"/>` : ''}<w:vAlign w:val="${o.vAlign ?? 'top'}"/></w:tcPr>${body || EMPTY_P}</w:tc>`;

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
    else {
      out.push(trH);
      cols.forEach((w, i) => {
        const c: Cell = row.cells[i] ?? { runs: [] };
        const vMerge = c.cont ? 'continue' : c.span && c.span > 1 ? 'restart' : undefined;
        out.push(tcXml(w, c.cont ? EMPTY_P : cellRuns(c.runs, 16), { fill: c.fill, vAlign, vMerge }));
      });
      out.push('</w:tr>');
    }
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

export type DocxImage = { png: Uint8Array; width: number; height: number };

function drawingXml(relId: string, docPrId: number, name: string, cx: number, cy: number): string {
  const nm = escXml(name);
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${docPrId}" name="${nm}" descr="${nm}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="${PIC_NS}"><pic:pic><pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${nm}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

export function makeDocx(
  entries: Entries,
  studyTitle: string,
  today: string,
  images: Record<string, DocxImage> = {},
): Uint8Array {
  const { report, words } = read(entries, studyTitle, today), accent = normHex(report.accent, '0f6cbd');
  const blocks: Block[] = blocksOf(entries, studyTitle, today);
  const [bw, bh] = PAPER[report.paper];
  const mg = { top: mmToTwips(report.margins.top), bottom: mmToTwips(report.margins.bottom), left: mmToTwips(report.margins.left), right: mmToTwips(report.margins.right) };
  const dimsOf = (orient: 'portrait' | 'landscape') => {
    const w = orient === 'landscape' ? bh : bw;
    const h = orient === 'landscape' ? bw : bh;
    return { w, h, cw: Math.max(2000, w - mg.left - mg.right), ch: Math.max(2000, h - mg.top - mg.bottom) };
  };
  const hdrTxt = fill(report.header, words).trim(), ftrTxt = fill(report.footer, words).trim();
  const hasHdr = hdrTxt.length > 0, hasFtr = ftrTxt.length > 0 || report.pageNumbers;
  let nextRel = 3;
  let nextDocPr = 2;
  const hdrRel = hasHdr ? `rId${nextRel++}` : '', ftrRel = hasFtr ? `rId${nextRel++}` : '';
  const logo = blocks.some((b) => b.type === 'cover') && report.logo ? prepareLogo(pictureOf(entries, report.logo), `rId${nextRel++}`) : null;
  const embeddedMedia: { relId: string; file: string; bytes: Uint8Array }[] = [];

  const buildSectPr = (orient: 'portrait' | 'landscape', firstSection: boolean) => {
    const { w, h } = dimsOf(orient);
    return `<w:sectPr>${hasHdr ? `<w:headerReference w:type="default" r:id="${hdrRel}"/>` : ''}${hasFtr ? `<w:footerReference w:type="default" r:id="${ftrRel}"/>` : ''}<w:pgSz w:w="${w}" w:h="${h}" w:orient="${orient}"/><w:pgMar w:top="${mg.top}" w:right="${mg.right}" w:bottom="${mg.bottom}" w:left="${mg.left}" w:header="360" w:footer="360" w:gutter="0"/>${firstSection && blocks[0]?.type === 'cover' ? '<w:titlePg/>' : ''}</w:sectPr>`;
  };

  let lastNonPage = blocks.length - 1;
  while (lastNonPage >= 0 && blocks[lastNonPage]!.type === 'page') lastNonPage--;
  const body: string[] = [];
  let curOrient: 'portrait' | 'landscape' = report.landscape ? 'landscape' : 'portrait';
  let sectionIndex = 0;
  let hasContentInSection = false;
  let wasPage = true;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.type === 'page') {
      if (b.orientation && b.orientation !== curOrient) {
        if (hasContentInSection) {
          body.push(`<w:p><w:pPr>${buildSectPr(curOrient, sectionIndex === 0)}</w:pPr></w:p>`);
          sectionIndex++;
          hasContentInSection = false;
          wasPage = true;
        }
        curOrient = b.orientation;
      } else if (!wasPage && i < lastNonPage) {
        body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
        wasPage = true;
      }
      continue;
    }
    wasPage = false;
    hasContentInSection = true;
    const { cw, ch } = dimsOf(curOrient);
    if (b.type === 'cover') body.push(renderCover(b, cw, accent, logo));
    else if (b.type === 'contents') {
      const hs = blocks.filter((x): x is Extract<Block, { type: 'heading' }> => x.type === 'heading' && x.level < 3);
      const s0 = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o &quot;1-2&quot; \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>', s1 = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
      body.push(wP(wRun(b.title, { bold: true, color: accent, sizeHalfPt: 32 }), { style: 'Heading1', keepNext: true, spaceBefore: 120, spaceAfter: 160 }));
      if (!hs.length) body.push(wP(`${s0}${wRun('No sections included.', { italic: true, color: MUTED, sizeHalfPt: 18 })}${s1}`));
      else hs.forEach((h, idx) => body.push(wP(`${idx === 0 ? s0 : ''}${wRun(h.level === 2 ? `    ${h.text}` : h.text, { bold: h.level === 1, color: h.level === 1 ? INK : MUTED, sizeHalfPt: h.level === 1 ? 19 : 17 })}${idx === hs.length - 1 ? s1 : ''}`, { spaceAfter: h.level === 1 ? 70 : 40 })));
    } else if (b.type === 'heading') body.push(b.level === 1 ? wP(wRun(b.text, { bold: true, color: accent, sizeHalfPt: 32 }), { style: 'Heading1', keepNext: true, outlineLvl: 0, align: b.align }) : b.level === 2 ? wP(wRun(b.text, { bold: true, color: INK, sizeHalfPt: 23 }), { style: 'Heading2', keepNext: true, outlineLvl: 1, align: b.align })
      : wP(wRun(b.text, { bold: true, color: INK, sizeHalfPt: 19 }), { keepNext: true, spaceBefore: 100, spaceAfter: 60, align: b.align }));
    else if (b.type === 'text') for (const l of cleanXmlText(b.text).split('\n')) body.push(wP(l ? wRun(l, { bold: b.bold, color: b.muted ? MUTED : INK, sizeHalfPt: 19 }) : '', { spaceAfter: 80, align: b.align }));
    else if (b.type === 'table') body.push(renderTable(b, cw, accent));
    else if (b.type === 'image') {
      const img = images[b.key];
      if (img?.png?.length) {
        const relId = `rId${nextRel++}`;
        const file = `pid_${embeddedMedia.length + 1}.png`;
        embeddedMedia.push({ relId, file, bytes: img.png });
        const maxW = Math.round(cw * 635);
        const maxH = Math.round(ch * 635 * 0.78);
        const iw = Math.max(1, img.width || 1200);
        const ih = Math.max(1, img.height || 800);
        const sc = Math.min(maxW / iw, maxH / ih);
        const cx = Math.max(1, Math.round(iw * sc));
        const cy = Math.max(1, Math.round(ih * sc));
        body.push(wP(drawingXml(relId, nextDocPr++, b.docName || file, cx, cy), { align: 'center', spaceBefore: 100, spaceAfter: 80 }));
        if (b.caption) body.push(wP(wRun(b.caption, { italic: true, color: MUTED, sizeHalfPt: 17 }), { align: 'center', spaceAfter: 160 }));
      } else {
        body.push(wP(wRun(b.caption ? `${b.caption} (drawing preview unavailable)` : 'P&ID drawing preview unavailable.', { italic: true, color: MUTED, sizeHalfPt: 18 }), { spaceAfter: 120 }));
      }
    }
  }
  if (!body.length) body.push(wP(''));

  const accUp = accent.toUpperCase(), ov = (p: string, t: string) => `<Override PartName="${p}" ContentType="${t}"/>`, rel = (id: string, t: string, tg: string) => `<Relationship Id="${id}" Type="${DOC_REL}/${t}" Target="${tg}"/>`;
  const pSt = (id: string, nm: string, bodyXml: string) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${nm}"/><w:basedOn w:val="Normal"/>${bodyXml}</w:style>`;
  const sectPr = buildSectPr(curOrient, sectionIndex === 0);
  const stylesXml = `${XML_DECL}<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:color w:val="18212D"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="100" w:line="252" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${pSt('Title', 'Title', `<w:pPr><w:spacing w:after="160"/></w:pPr><w:rPr><w:b/><w:color w:val="${accUp}"/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr>`)}${pSt('Subtitle', 'Subtitle', `<w:rPr><w:color w:val="5B6678"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>`)}${pSt('Heading1', 'heading 1', `<w:next w:val="Normal"/><w:pPr><w:keepNext/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="4" w:color="${accUp}"/></w:pBdr><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="${accUp}"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>`)}${pSt('Heading2', 'heading 2', `<w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="18212D"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr>`)}</w:styles>`;

  const hasPng = logo?.ext === 'png' || embeddedMedia.length > 0;
  const hasJpg = logo?.ext === 'jpg';
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`${XML_DECL}<Types xmlns="${CT_NS}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${hasPng ? '<Default Extension="png" ContentType="image/png"/>' : ''}${hasJpg ? '<Default Extension="jpg" ContentType="image/jpeg"/>' : ''}${ov('/word/document.xml', `${CT_W}document.main+xml`)}${ov('/word/styles.xml', `${CT_W}styles+xml`)}${ov('/word/settings.xml', `${CT_W}settings+xml`)}${hasHdr ? ov('/word/header1.xml', `${CT_W}header+xml`) : ''}${hasFtr ? ov('/word/footer1.xml', `${CT_W}footer+xml`) : ''}${ov('/docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml')}${ov('/docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml')}</Types>`),
    '_rels/.rels': strToU8(rootRelsXml('word/document.xml', true)),
    'docProps/core.xml': strToU8(corePropsXml(words.title || studyTitle)),
    'docProps/app.xml': strToU8(`${XML_DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Hazwright</Application></Properties>`),
    'word/_rels/document.xml.rels': strToU8(`${XML_DECL}<Relationships xmlns="${REL_NS}">${rel('rId1', 'styles', 'styles.xml')}${rel('rId2', 'settings', 'settings.xml')}${hdrRel ? rel(hdrRel, 'header', 'header1.xml') : ''}${ftrRel ? rel(ftrRel, 'footer', 'footer1.xml') : ''}${logo ? rel(logo.relId, 'image', `media/logo.${logo.ext}`) : ''}${embeddedMedia.map((m) => rel(m.relId, 'image', `media/${m.file}`)).join('')}</Relationships>`),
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
  for (const m of embeddedMedia) files[`word/media/${m.file}`] = m.bytes;
  return zipSync(files, { level: 6 });
}
