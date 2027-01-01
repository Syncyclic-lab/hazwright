// Takes a Word or PDF file a company already uses and makes it the start of the
// report. A Word file gives words and structure; a PDF gives paper to print on.
// Both are read here, on this computer.
import { Unzip, UnzipInflate, strFromU8 } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import type { Picture, ReportSetup, Section, SectionKind } from '../study/report';

export type Imported = {
  setup: ReportSetup;
  pictures: Record<string, Picture>;
  /** What was taken, and what could not be, in plain words. */
  notes: string[];
};

/** Reads XML text into a document. In the program this is the browser's own reader. */
export type ReadXml = (xml: string) => Document;
const browserXml: ReadXml = (xml) => new DOMParser().parseFromString(xml, 'application/xml');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';

export const toBase64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

const all = (node: Document | Element, ns: string, name: string) => Array.from(node.getElementsByTagNameNS(ns, name));
const first = (node: Document | Element, ns: string, name: string) => all(node, ns, name)[0];
const attr = (element: Element | undefined, name: string) => element?.getAttributeNS(W, name) || '';
const children = (element: Element) => Array.from(element.childNodes).filter((n): n is Element => n.nodeType === 1);

type Style = { level: number | null; name: string; color: string; basedOn: string };

function stylesOf(doc: Document | null): Map<string, Style> {
  const styles = new Map<string, Style>();
  for (const style of doc ? all(doc, W, 'style') : []) {
    const level = attr(first(style, W, 'outlineLvl'), 'val');
    styles.set(attr(style, 'styleId'), {
      level: level === '' ? null : Number(level),
      name: attr(first(style, W, 'name'), 'val').toLowerCase(),
      color: attr(first(style, W, 'color'), 'val'),
      basedOn: attr(first(style, W, 'basedOn'), 'val'),
    });
  }
  return styles;
}

/** 0 for Heading 1, 1 for Heading 2 and so on. Ordinary text has no level. */
function levelOf(paragraph: Element, styles: Map<string, Style>): number | null {
  const own = attr(first(paragraph, W, 'outlineLvl'), 'val');
  if (own !== '') return Number(own) < 9 ? Number(own) : null;
  let id = attr(first(paragraph, W, 'pStyle'), 'val');
  for (let step = 0; id && step < 10; step++) {
    const style = styles.get(id);
    const named = /^heading ([1-9])$/.exec(style?.name ?? '');
    if (named) return Number(named[1]) - 1;
    if (style?.level !== null && style?.level !== undefined) return style.level < 9 ? style.level : null;
    id = style?.basedOn ?? '';
  }
  return null;
}

/**
 * The words of a paragraph. Page numbers and tables of contents are "fields" that
 * Word works out for itself, so their last results are not copied.
 */
function textOf(paragraph: Element, seen: { pageNumbers: boolean }): string {
  let text = '';
  const fields: { code: string; skip: boolean }[] = [];
  const walk = (element: Element) => {
    const name = element.localName;
    // A text box is written twice, once for old readers. Take it once.
    if (name === 'Fallback' || name === 'del' || (name === 'p' && element !== paragraph)) return;
    const skipping = fields.some((f) => f.skip);
    if (name === 'fldChar') {
      const type = attr(element, 'fldCharType');
      if (type === 'begin') fields.push({ code: '', skip: false });
      else if (type === 'end') fields.pop();
      else if (type === 'separate' && fields.length) {
        const field = fields[fields.length - 1]!;
        field.skip = /\b(PAGE|NUMPAGES|SECTIONPAGES|TOC)\b/.test(field.code);
        if (/\b(PAGE|NUMPAGES)\b/.test(field.code)) seen.pageNumbers = true;
      }
    } else if (name === 'instrText') {
      const field = fields[fields.length - 1];
      if (field) field.code += element.textContent;
    } else if (name === 'fldSimple' && /\b(PAGE|NUMPAGES|SECTIONPAGES)\b/.test(attr(element, 'instr'))) {
      seen.pageNumbers = true;
      return;
    } else if (!skipping && name === 't') text += element.textContent;
    else if (!skipping && name === 'tab' && element.parentNode && (element.parentNode as Element).localName === 'r')
      text += ' ';
    else if (!skipping && name === 'br' && attr(element, 'type') !== 'page') text += '\n';
    else if (!skipping && name === 'noBreakHyphen') text += '-';
    children(element).forEach(walk);
  };
  walk(paragraph);
  return text.replace(/[ \t]+/g, ' ').trim();
}

/** Words to the section they ask for, either as `{{hazop}}` or as a heading. */
const PLACES: [SectionKind, RegExp][] = [
  ['contents', /^(table of )?contents$/i],
  ['matrix', /risk (ranking )?matri(x|ces)/i],
  ['lopa', /\blopa\b|layers? of protection/i],
  ['hazop', /\bhazop\b|worksheets?/i],
  ['prior', /(prior|previous|past) (pha )?(recommendations?|actions?|incidents?)/i],
  ['recommendations', /recommendations|action items/i],
  ['safeguards', /^safeguards?( register)?$/i],
  ['signoff', /sign[- ]?off|signatures|approvals?$/i],
  ['summary', /summary/i],
  ['changes', /changes? since|change log|revalidation changes/i],
  ['attendance', /attendance|qualifications/i],
  ['parkinglot', /parking lot|psi gaps/i],
  ['moc', /management of change|\bmoc\b/i],
  ['sce', /safety[- ]?critical equipment|\bsce\b/i],
  ['attachments', /attachments?|appendices/i],
  ['checklists', /checklists?/i],
  ['bowties', /bow[- ]?ties?/i],
  ['methodologies', /risk assessments?|fmea|what[- ]?if/i],
];
const PLACEHOLDER =
  /^\{\{\s*(contents|matrix|summary|hazop|lopa|recommendations|safeguards|signoff|changes|attendance|parkinglot|moc|prior|sce|attachments|checklists|bowties|methodologies)\s*\}\}$/i;

type Found = { title: string; lines: string[]; kind: SectionKind };

type Parts = { read: (name: string) => Document | null; bytes: (name: string) => Uint8Array | undefined };

const MAX_DOCX_INPUT_BYTES = 25_000_000;
const MAX_DOCX_PART_BYTES = 20_000_000;
const MAX_DOCX_TOTAL_BYTES = 25_000_000;
const MAX_DOCX_ENTRIES = 500;

function open(file: Uint8Array, readXml: ReadXml): Parts {
  const wrong = 'That file is not a Word document. Save an older .doc file as .docx first.';
  const tooLarge = 'That Word document is too large to read safely.';
  if (file.byteLength > MAX_DOCX_INPUT_BYTES) throw new Error(tooLarge);

  const files: Record<string, Uint8Array> = {};
  let totalBytes = 0;
  let seenEntries = 0;
  let overflow = false;
  let failed = false;

  try {
    const unzipper = new Unzip((entry) => {
      if (overflow || failed) return;
      if (!/^word\/(.*\.xml|.*\.rels|media\/.*)$/.test(entry.name)) return;
      if (++seenEntries > MAX_DOCX_ENTRIES) {
        overflow = true;
        return;
      }
      if ((entry.originalSize ?? 0) > MAX_DOCX_PART_BYTES) {
        overflow = true;
        return;
      }
      const chunks: Uint8Array[] = [];
      let entryBytes = 0;
      entry.ondata = (err, chunk, final) => {
        if (overflow || failed) return;
        if (err) {
          failed = true;
          return;
        }
        entryBytes += chunk.byteLength;
        totalBytes += chunk.byteLength;
        if (entryBytes > MAX_DOCX_PART_BYTES || totalBytes > MAX_DOCX_TOTAL_BYTES) {
          overflow = true;
          chunks.length = 0;
          return;
        }
        if (chunk.byteLength) chunks.push(chunk);
        if (final) {
          const merged = new Uint8Array(entryBytes);
          let offset = 0;
          for (const part of chunks) {
            merged.set(part, offset);
            offset += part.byteLength;
          }
          files[entry.name] = merged;
        }
      };
      entry.start();
    });
    unzipper.register(UnzipInflate);
    unzipper.push(file, true);
  } catch {
    throw new Error(wrong);
  }
  if (overflow) throw new Error(tooLarge);
  if (failed || !files['word/document.xml']) throw new Error(wrong);
  return {
    read: (name) => (files[name] ? readXml(strFromU8(files[name])) : null),
    bytes: (name) => files[name],
  };
}

/** Where a part's links lead, by their id. */
function linksOf(parts: Parts, part: string): Map<string, string> {
  const rels = parts.read(part.replace(/^word\/(.*)$/, 'word/_rels/$1.rels'));
  const links = new Map<string, string>();
  for (const link of rels ? Array.from(rels.getElementsByTagName('Relationship')) : []) {
    const target = link.getAttribute('Target') ?? '';
    links.set(link.getAttribute('Id') ?? '', target.startsWith('/') ? target.slice(1) : `word/${target}`);
  }
  return links;
}

/** The first picture shown in a part that the report can print, if there is one. */
function pictureIn(parts: Parts, part: string, nodes: Element[], notes: Set<string>): Picture | undefined {
  const links = linksOf(parts, part);
  for (const blip of nodes.flatMap((node) => all(node, A, 'blip'))) {
    const name = links.get(blip.getAttributeNS(R, 'embed') ?? '') ?? '';
    const bytes = parts.bytes(name);
    const mime = /\.png$/i.test(name) ? 'image/png' : /\.jpe?g$/i.test(name) ? 'image/jpeg' : '';
    if (bytes && mime && bytes.length < 5_000_000) {
      return { name: name.split('/').pop()!, mime, data: toBase64(bytes) };
    }
    notes.add('A picture was left out: only PNG and JPEG logos under 5 MB can be used.');
  }
  return undefined;
}

const millimetres = (twips: string, fallback: number) => {
  if (!twips) return fallback;
  const parsed = Math.abs(Number(twips));
  if (!Number.isFinite(parsed)) return fallback;
  return Math.round(Math.min(80, Math.max(5, (parsed / 1440) * 25.4)));
};

export function fromWord(file: Uint8Array, current: ReportSetup, readXml: ReadXml = browserXml): Imported {
  const parts = open(file, readXml);
  const doc = parts.read('word/document.xml')!;
  const styles = stylesOf(parts.read('word/styles.xml'));
  const notes = new Set<string>();
  const seen = { pageNumbers: false };
  const body = first(doc, W, 'body');
  if (!body) throw new Error('That Word document is empty.');

  // The body in order: paragraphs, and tables as one line for each row.
  type Line = { text: string; level: number | null; style: string };
  const lines: Line[] = [];
  const opening: Element[] = []; // what comes before the first heading, for its logo
  const walk = (element: Element) => {
    if (element.localName === 'p') {
      const style = styles.get(attr(first(element, W, 'pStyle'), 'val'))?.name ?? '';
      if (style.startsWith('toc')) return; // Word's own list of headings
      const text = textOf(element, seen);
      const level = levelOf(element, styles);
      const bullet = level === null && all(element, W, 'numPr').length > 0 ? '• ' : '';
      if (text) lines.push({ text: bullet + text, level, style });
      if (!lines.some((l) => l.level !== null)) opening.push(element);
    } else if (element.localName === 'tbl') {
      notes.add('Tables came in as lines of text, one for each row.');
      for (const row of children(element).filter((e) => e.localName === 'tr')) {
        const cells = children(row)
          .filter((e) => e.localName === 'tc')
          .map((cell) =>
            all(cell, W, 'p')
              .map((p) => textOf(p, seen))
              .join(' ')
              .trim(),
          );
        const text = cells.filter(Boolean).join('  |  ');
        if (text) lines.push({ text, level: null, style: '' });
      }
    } else children(element).forEach(walk); // content controls and the like
  };
  children(body).forEach(walk);

  // The highest level of heading in the file starts a new section.
  const top = Math.min(...lines.flatMap((l) => (l.level === null ? [] : [l.level])), 9);
  const intro: string[] = [];
  let kicker = '';
  const found: Found[] = [];
  const used = new Set<SectionKind>();
  const add = (title: string, kind: SectionKind) => {
    const free = kind !== 'text' && !used.has(kind);
    used.add(kind);
    found.push({ title, lines: [], kind: free ? kind : 'text' });
  };
  for (const line of lines) {
    const place = PLACEHOLDER.exec(line.text)?.[1]?.toLowerCase() as SectionKind | undefined;
    if (place) {
      const open_ = found[found.length - 1];
      // Under a heading of its own, the heading names the section.
      if (open_ && open_.kind === 'text' && !used.has(place) && !PLACES.some(([, m]) => m.test(open_.title))) {
        open_.kind = place;
        used.add(place);
      } else if (!used.has(place)) add('', place);
    } else if (line.level === top) {
      const name = line.text.replace(/^[\d.]+\s+/, '');
      add(name, PLACES.find(([, match]) => match.test(name))?.[0] ?? 'text');
    } else if (found.length) found[found.length - 1]!.lines.push(line.text);
    else if (line.style === 'title' && !kicker) kicker = line.text;
    else intro.push(line.text);
  }

  // Sections the file does not mention keep their old place in line, after its own.
  const before = new Map(current.sections.map((s) => [s.kind, s]));
  const section = (kind: SectionKind, title: string, text: string): Section => {
    const old = before.get(kind);
    return {
      id: kind === 'text' || kind === 'table' || kind === 'pid' || kind === 'pagebreak' ? crypto.randomUUID().slice(0, 8) : (old?.id ?? kind),
      kind,
      title: title || old?.title || kind,
      text,
      on: true,
      newPage: old?.newPage ?? false,
    };
  };
  const cover = section('cover', kicker, intro.join('\n'));
  const contents = found.find((f) => f.kind === 'contents');
  const sections: Section[] = [
    cover,
    ...(contents ? [] : [before.get('contents')].filter((s): s is Section => !!s)),
    ...found.map((f) => section(f.kind, f.title, f.kind === 'contents' ? '' : f.lines.join('\n'))),
    ...current.sections.filter(
      (s) =>
        s.kind !== 'text' &&
        s.kind !== 'table' &&
        s.kind !== 'pid' &&
        s.kind !== 'pagebreak' &&
        !['cover', 'contents'].includes(s.kind) &&
        !used.has(s.kind),
    ),
  ];

  const setup: ReportSetup = { ...current, sections };
  const sect = all(body, W, 'sectPr').pop();
  const size = sect && first(sect, W, 'pgSz');
  if (size) {
    const [width, height] = [Number(attr(size, 'w')), Number(attr(size, 'h'))];
    setup.landscape = width > height;
    setup.paper = Math.abs(Math.min(width, height) - 11906) < 100 ? 'a4' : 'letter';
  }
  const edges = sect && first(sect, W, 'pgMar');
  if (edges) {
    const old = current.margins;
    setup.margins = {
      top: millimetres(attr(edges, 'top'), old.top),
      bottom: millimetres(attr(edges, 'bottom'), old.bottom),
      left: millimetres(attr(edges, 'left'), old.left),
      right: millimetres(attr(edges, 'right'), old.right),
    };
  }
  const color = [...styles.values()].find((s) => s.name === 'heading 1')?.color ?? '';
  if (/^[0-9a-f]{6}$/i.test(color)) setup.accent = `#${color.toLowerCase()}`;

  // The header and footer used on most pages, and a logo from the header.
  const links = linksOf(parts, 'word/document.xml');
  let logo: Picture | undefined;
  for (const where of ['header', 'footer'] as const) {
    const references = sect ? all(sect, W, `${where}Reference`) : [];
    const chosen = references.find((r) => attr(r, 'type') === 'default') ?? references[0];
    const part = links.get(chosen?.getAttributeNS(R, 'id') ?? '');
    const xml = part ? parts.read(part) : null;
    if (!xml || !part) {
      setup[where] = '';
      continue;
    }
    const counted = { pageNumbers: false };
    let text = all(xml, W, 'p')
      .map((p) => textOf(p, counted))
      .filter(Boolean)
      .join('  ')
      .replace(/\n/g, ' ');
    // Without its numbers, "Page 2 of 9" is only two stray words.
    if (counted.pageNumbers) text = text.replace(/\bpage\b(\s+of\b)?/i, '').trim();
    seen.pageNumbers ||= counted.pageNumbers;
    setup[where] = text;
    logo ??= pictureIn(parts, part, [xml.documentElement], notes);
  }
  logo ??= pictureIn(parts, 'word/document.xml', opening, notes);
  setup.pageNumbers = seen.pageNumbers || current.pageNumbers;
  const pictures: Record<string, Picture> = {};
  if (logo) {
    pictures.logo = logo;
    setup.logo = 'logo';
  }
  notes.add('Hazwright uses its own font and table style, so the pages will not look exactly like the Word file.');
  const headings = found.length;
  return {
    setup,
    pictures,
    notes: [
      `Read ${headings} ${headings === 1 ? 'section' : 'sections'}${logo ? ', a logo' : ''} and the page setup.`,
      ...notes,
    ],
  };
}

export async function fromPdf(file: Uint8Array, name: string, current: ReportSetup): Promise<Imported> {
  if (file.length > 5_000_000) throw new Error('That PDF is over 5 MB. Use a smaller one as the letterhead.');
  let pdf: PDFDocument;
  let width: number;
  let height: number;
  let count: number;
  try {
    pdf = await PDFDocument.load(file);
    count = pdf.getPageCount();
    if (count === 0) throw new Error('empty');
    ({ width, height } = pdf.getPage(0).getSize());
  } catch {
    throw new Error('That PDF could not be read. If it has a password, save a copy without one.');
  }
  const setup: ReportSetup = {
    ...current,
    letterhead: 'letterhead',
    landscape: width > height,
    paper: Math.abs(Math.min(width, height) - 595) < 5 ? 'a4' : 'letter',
    // Room for the letterhead's own heading and foot.
    margins: {
      ...current.margins,
      top: Math.max(current.margins.top, 32),
      bottom: Math.max(current.margins.bottom, 25),
    },
  };
  return {
    setup,
    pictures: { letterhead: { name, mime: 'application/pdf', data: toBase64(file) } },
    notes: [
      count > 1
        ? 'Page 1 of the PDF goes under the cover and page 2 under the other pages.'
        : 'The PDF’s page goes under every page.',
      'Its words cannot be edited here. If text prints over your letterhead, make the margins deeper.',
    ],
  };
}
