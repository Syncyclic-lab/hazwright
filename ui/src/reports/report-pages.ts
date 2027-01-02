// Lays the pieces of a report out on pages. It only decides where things go: it is
// given a way to measure words, and returns what to draw on each page, so it can be
// tested without a PDF. All sizes are in points (72 to the inch), from the top left.
import type { Block, Cell, PageOrientation, Row, Run } from './report-content';
import type { TextAlign } from '../study/report';

export type Style = 'regular' | 'bold' | 'italic';
export type Measure = (text: string, size: number, style: Style) => number;

export type Item =
  | { kind: 'text'; x: number; y: number; text: string; size: number; style: Style; color: string }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fill?: string; stroke?: string }
  | { kind: 'logo'; x: number; y: number; w: number; h: number }
  | { kind: 'image'; key: string; x: number; y: number; w: number; h: number };
export type Page = { width: number; height: number; items: Item[]; cover: boolean };

export type Sheet = {
  width: number;
  height: number;
  margins: { top: number; bottom: number; left: number; right: number };
  accent: string;
  header: string;
  footer: string;
  pageNumbers: boolean;
  /** The logo's own width and height, when there is one. */
  logo?: { width: number; height: number };
};

const INK = '#18212d';
const MUTED = '#5b6678';
const LINE = '#c9d3df';
const BAND = '#eef2f7';
const CELL = 8;
const CELL_LINE = CELL * 1.3;
const PAD = 3;
const BODY = 9.5;
const BODY_LINE = BODY * 1.4;

/** Breaks text into lines no wider than `width`, keeping its own line breaks. */
export function wrap(text: string, width: number, size: number, style: Style, measure: Measure): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (let word of paragraph.split(' ').filter(Boolean)) {
      const longer = line ? `${line} ${word}` : word;
      if (measure(longer, size, style) <= width) {
        line = longer;
        continue;
      }
      if (line) lines.push(line);
      // A word wider than the whole line, such as a long tag, is cut on code-point boundaries.
      if (measure(word, size, style) > width) {
        let chars = Array.from(word);
        while (chars.length > 1 && measure(chars.join(''), size, style) > width) {
          let lo = 1;
          let hi = chars.length - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (measure(chars.slice(0, mid).join(''), size, style) <= width) lo = mid;
            else hi = mid - 1;
          }
          lines.push(chars.slice(0, lo).join(''));
          chars = chars.slice(lo);
        }
        word = chars.join('');
      }
      line = word;
    }
    lines.push(line);
  }
  return lines;
}

type Line = { text: string; style: Style; color: string };

const styleOf = (run: Run): Style => (run.bold ? 'bold' : 'regular');

/** Fits an image inside a box without stretching it. */
export function fitInside(image: { width: number; height: number }, width: number, height: number) {
  const scale = Math.min(width / image.width, height / image.height);
  return { w: image.width * scale, h: image.height * scale };
}

class Pages {
  readonly pages: Page[] = [];
  /** The next free line down the current page. */
  y = 0;
  private fresh = true;
  private wanted = true;
  private readonly shortSide: number;
  private readonly longSide: number;
  private nextOrientation: PageOrientation;
  private currentWidth: number;
  private currentHeight: number;

  constructor(
    readonly sheet: Sheet,
    readonly measure: Measure,
  ) {
    this.shortSide = Math.min(sheet.width, sheet.height);
    this.longSide = Math.max(sheet.width, sheet.height);
    this.nextOrientation = sheet.width >= sheet.height ? 'landscape' : 'portrait';
    this.currentWidth = sheet.width;
    this.currentHeight = sheet.height;
  }

  private dimsFor(orientation: PageOrientation) {
    return orientation === 'landscape'
      ? { width: this.longSide, height: this.shortSide }
      : { width: this.shortSide, height: this.longSide };
  }

  get pageWidth() {
    return this.wanted ? this.dimsFor(this.nextOrientation).width : this.currentWidth;
  }
  get pageHeight() {
    return this.wanted ? this.dimsFor(this.nextOrientation).height : this.currentHeight;
  }
  get width() {
    return this.pageWidth - this.sheet.margins.left - this.sheet.margins.right;
  }
  get left() {
    return this.sheet.margins.left;
  }
  get bottom() {
    return this.pageHeight - this.sheet.margins.bottom;
  }
  get room() {
    return this.bottom - this.y;
  }
  get atTop() {
    return this.fresh;
  }

  /** Ask for a fresh page. It is only made once there is something to put on it. */
  turn(orientation?: PageOrientation) {
    if (orientation) this.nextOrientation = orientation;
    this.wanted = true;
  }

  /** The page to draw on, starting a new one if one was asked for. */
  page(): Page {
    if (this.wanted) {
      const { width, height } = this.dimsFor(this.nextOrientation);
      this.currentWidth = width;
      this.currentHeight = height;
      this.pages.push({ width, height, items: [], cover: false });
      this.y = this.sheet.margins.top;
      this.fresh = true;
      this.wanted = false;
    }
    return this.pages[this.pages.length - 1]!;
  }

  /** Makes sure `height` is free, on this page or the next. */
  need(height: number) {
    this.page();
    if (height > this.room && !this.fresh) {
      this.turn();
      this.page();
    }
  }

  add(item: Item) {
    this.page().items.push(item);
    this.fresh = false;
  }

  words(x: number, y: number, text: string, size: number, style: Style, color: string) {
    if (text) this.add({ kind: 'text', x, y, text, size, style, color });
  }

  /** Lines of text down the page, turning over when it is full. */
  paragraph(
    text: string,
    size: number,
    style: Style,
    color: string,
    width = this.width,
    x = this.left,
    align?: TextAlign,
  ) {
    const step = size * 1.4;
    for (const line of wrap(text, width, size, style, this.measure)) {
      this.need(step);
      let lx = x;
      if (align === 'center') lx = x + Math.max(0, (width - this.measure(line, size, style)) / 2);
      else if (align === 'right') lx = x + Math.max(0, width - this.measure(line, size, style));
      this.words(lx, this.y + size, line, size, style, color);
      this.y += step;
      this.fresh = false;
    }
  }
}

function cellLines(cell: Cell, width: number, measure: Measure): Line[] {
  return cell.runs.flatMap((run) =>
    wrap(run.text, width - 2 * PAD, CELL, styleOf(run), measure).map((text) => ({
      text,
      style: styleOf(run),
      color: run.color ?? (run.muted ? MUTED : INK),
    })),
  );
}

const heightOf = (lines: number) => Math.max(1, lines) * CELL_LINE + 2 * PAD;

type Laid = { cells: Line[][]; widths: number[]; fills: (string | undefined)[]; lines: number };

function lay(row: Row, widths: number[], total: number, measure: Measure): Laid {
  const own = row.band ? [total] : widths;
  const cells = row.cells.map((cell, i) => cellLines(cell, own[i] ?? total, measure));
  const fills = row.cells.map((cell) => (row.band ? BAND : cell.fill));
  return { cells, widths: own, fills, lines: Math.max(row.minLines ?? 1, ...cells.map((c) => c.length)) };
}

/** Draws `count` lines of a row, starting at line `from`, and moves down past it. */
function drawRow(pages: Pages, row: Laid, from: number, count: number) {
  const height = heightOf(count);
  let x = pages.left;
  row.widths.forEach((width, i) => {
    pages.add({ kind: 'rect', x, y: pages.y, w: width, h: height, fill: row.fills[i], stroke: LINE });
    row.cells[i]?.slice(from, from + count).forEach((line, n) => {
      pages.words(x + PAD, pages.y + PAD + CELL + n * CELL_LINE - 0.5, line.text, CELL, line.style, line.color);
    });
    x += width;
  });
  pages.y += height;
}

/** Draws one page-chunk of a multi-consequence cause: merged columns once, sub-rows stacked beside them. */
function drawGroupChunk(
  pages: Pages,
  widths: number[],
  first: Laid,
  chunk: Laid[],
  rowHeights: number[],
  mergedCols: Set<number>,
) {
  const y0 = pages.y;
  const totalH = rowHeights.reduce((sum, h) => sum + h, 0);
  let x = pages.left;
  widths.forEach((width, col) => {
    if (mergedCols.has(col)) {
      pages.add({ kind: 'rect', x, y: y0, w: width, h: totalH, fill: first.fills[col], stroke: LINE });
      first.cells[col]?.forEach((line, n) => {
        pages.words(x + PAD, y0 + PAD + CELL + n * CELL_LINE - 0.5, line.text, CELL, line.style, line.color);
      });
    } else {
      let ry = y0;
      chunk.forEach((laid, j) => {
        const rh = rowHeights[j]!;
        pages.add({ kind: 'rect', x, y: ry, w: width, h: rh, fill: laid.fills[col], stroke: LINE });
        laid.cells[col]?.forEach((line, n) => {
          pages.words(x + PAD, ry + PAD + CELL + n * CELL_LINE - 0.5, line.text, CELL, line.style, line.color);
        });
        ry += rh;
      });
    }
    x += width;
  });
  pages.y = y0 + totalH;
}

/**
 * The room a table needs before it starts: its column titles and as much of its first row as is
 * drawn in one piece. With less, the titles would be left alone at the foot of the page.
 */
function leadOf(pages: Pages, block: Extract<Block, { type: 'table' }>): number {
  const widths = block.widths.map((share) => share * pages.width), total = widths.reduce((sum, w) => sum + w, 0);
  const linesOf = (row: Row) => lay(row, widths, total, pages.measure).lines;
  const head = block.head ? heightOf(linesOf({ cells: block.head.map((text) => ({ runs: [{ text, bold: true }] })) })) : 0;
  const [first, second] = block.rows;
  if (!first) return 0;
  const row = heightOf(linesOf(first)) + (first.band && second ? heightOf(Math.min(3, linesOf(second))) : 0);
  // A row taller than a page is cut between lines, so it can start anywhere.
  return head + (row <= pages.bottom - pages.sheet.margins.top - head ? row : heightOf(4));
}

function table(pages: Pages, block: Extract<Block, { type: 'table' }>) {
  const widths = block.widths.map((share) => share * pages.width);
  const total = widths.reduce((sum, w) => sum + w, 0);
  const head: Laid | undefined = block.head && {
    ...lay(
      { cells: block.head.map((text) => ({ runs: [{ text, bold: true, color: '#ffffff' }] })) },
      widths,
      total,
      pages.measure,
    ),
    fills: block.head.map(() => pages.sheet.accent),
  };
  const headHeight = head ? heightOf(head.lines) : 0;
  const rows = block.rows.map((row) => ({ row, band: row.band, laid: lay(row, widths, total, pages.measure) }));
  let headed = -1; // the page the column titles were last drawn on
  const start = () => {
    pages.page();
    if (head && headed !== pages.pages.length) {
      drawRow(pages, head, 0, head.lines);
      headed = pages.pages.length;
    }
  };
  const nextPage = () => {
    pages.turn();
    start();
  };
  /** The most a row can have on an empty page under the column titles. */
  const whole = pages.bottom - pages.sheet.margins.top - headHeight;

  const drawSingle = (laid: Laid, after: number) => {
    const height = heightOf(laid.lines);
    if (height + after <= pages.room) return drawRow(pages, laid, 0, laid.lines);
    if (height + after <= whole) {
      nextPage();
      return drawRow(pages, laid, 0, laid.lines);
    }
    // Taller than a page: cut it between lines and carry on overleaf.
    let done = 0;
    while (done < laid.lines) {
      let fits = Math.floor((pages.room - 2 * PAD) / CELL_LINE);
      if (fits < Math.min(3, laid.lines - done)) {
        nextPage();
        fits = Math.max(1, Math.floor((pages.room - 2 * PAD) / CELL_LINE));
      }
      const count = Math.min(fits, laid.lines - done);
      drawRow(pages, laid, done, count);
      done += count;
    }
  };

  pages.need(leadOf(pages, block));
  for (let i = 0; i < rows.length; ) {
    const { row, band, laid } = rows[i]!;
    if (row.group && row.group > 1 && i + row.group <= rows.length) {
      const groupLen = row.group;
      const mergedCols = new Set<number>();
      row.cells.forEach((c, ci) => {
        if (c.span && c.span > 1) mergedCols.add(ci);
      });
      if (mergedCols.size > 0) {
        const groupLaids = rows.slice(i, i + groupLen).map((r) => r.laid);
        const firstLaid = groupLaids[0]!;
        let mergedMaxLines = 1;
        for (const col of mergedCols) {
          const n = firstLaid.cells[col]?.length ?? 0;
          if (n > mergedMaxLines) mergedMaxLines = n;
        }
        const mergedHeight = heightOf(mergedMaxLines);
        const subHeights = groupLaids.map((g) => {
          let maxL = 1;
          g.cells.forEach((lines, ci) => {
            if (!mergedCols.has(ci) && lines.length > maxL) maxL = lines.length;
          });
          return heightOf(maxL);
        });
        let idx = 0;
        while (idx < groupLen) {
          start();
          const firstSubH = subHeights[idx]!;
          if (firstSubH > whole) {
            drawSingle(groupLaids[idx]!, 0);
            idx++;
            continue;
          }
          const needFirst = Math.max(firstSubH, Math.min(mergedHeight, whole));
          if (needFirst > pages.room) nextPage();
          let count = 0;
          let sumH = 0;
          while (idx + count < groupLen && sumH + subHeights[idx + count]! <= pages.room) {
            sumH += subHeights[idx + count]!;
            count++;
          }
          if (count === 0) count = 1;
          const chunk = groupLaids.slice(idx, idx + count);
          const chunkH = subHeights.slice(idx, idx + count);
          const totalChunkH = chunkH.reduce((a, b) => a + b, 0);
          if (totalChunkH < mergedHeight) {
            chunkH[chunkH.length - 1] = chunkH[chunkH.length - 1]! + (mergedHeight - totalChunkH);
          }
          drawGroupChunk(pages, widths, firstLaid, chunk, chunkH, mergedCols);
          idx += count;
        }
        i += groupLen;
        continue;
      }
    }

    // A band stays with the first lines of what it names.
    const after = band && rows[i + 1] ? heightOf(Math.min(3, rows[i + 1]!.laid.lines)) : 0;
    start();
    drawSingle(laid, after);
    i++;
  }
  pages.y += 8;
}

function cover(pages: Pages, block: Extract<Block, { type: 'cover' }>) {
  pages.turn();
  pages.page().cover = true;
  const { sheet, measure } = pages;
  if (sheet.logo) {
    const size = fitInside(sheet.logo, 220, 64);
    pages.add({ kind: 'logo', x: pages.left, y: pages.y, ...size });
  }
  pages.y = Math.max(pages.y + 80, pages.pageHeight * 0.24);
  if (block.kicker) pages.paragraph(block.kicker, 13, 'regular', sheet.accent);
  pages.y += 4;
  pages.paragraph(block.title, 26, 'bold', INK);
  if (block.subtitle) pages.paragraph(block.subtitle, 13, 'regular', MUTED);
  pages.y += 10;
  pages.add({ kind: 'rect', x: pages.left, y: pages.y, w: 72, h: 3, fill: sheet.accent });
  pages.y += 18;
  const label = 110;
  for (const [name, value] of block.facts) {
    const lines = wrap(value, pages.width - label, 10, 'regular', measure);
    pages.need(15);
    pages.words(pages.left, pages.y + 10, name, 10, 'regular', MUTED);
    lines.forEach((line, i) => {
      if (i) pages.need(14);
      pages.words(pages.left + label, pages.y + 10, line, 10, 'regular', INK);
      pages.y += 14;
    });
    pages.y += 1;
  }
  if (block.text) {
    pages.y += 12;
    pages.paragraph(block.text, BODY, 'regular', INK);
  }
}

type Entry = { text: string; level: 1 | 2; page: number };
const TOC_LINE = 16;

/** Keeps room for the list of headings; the page numbers are filled in at the end. */
function reserveContents(pages: Pages, count: number): number[] {
  const perPage = Math.max(1, Math.floor((pages.bottom - pages.sheet.margins.top) / TOC_LINE));
  const needed = Math.ceil((count + 2) / perPage);
  return Array.from({ length: needed }, () => {
    pages.turn();
    pages.page();
    return pages.pages.length - 1;
  });
}

function writeContents(pages: Pages, at: number[], title: string, entries: Entry[]) {
  if (!at.length) return;
  const { sheet, measure } = pages;
  let page = 0;
  let y = sheet.margins.top;
  const targetPage = () => pages.pages[at[page]!];
  const firstPage = targetPage();
  if (!firstPage) return;
  firstPage.items.push({ kind: 'text', x: pages.left, y: y + 15, text: title, size: 15, style: 'bold', color: sheet.accent });
  y += TOC_LINE * 2;
  for (const entry of entries) {
    let cur = targetPage();
    if (!cur) break;
    const bottom = cur.height - sheet.margins.bottom;
    if (y + TOC_LINE > bottom) {
      if (page + 1 >= at.length) break;
      page++;
      y = sheet.margins.top;
      cur = targetPage();
      if (!cur) break;
    }
    const right = cur.width - sheet.margins.right;
    const target = cur.items;
    const x = pages.left + (entry.level === 2 ? 16 : 0);
    const style: Style = entry.level === 1 ? 'bold' : 'regular';
    const number = String(entry.page);
    const [text = ''] = wrap(entry.text, right - x - 40, 10, style, measure);
    target.push({ kind: 'text', x, y: y + 10, text, size: 10, style, color: INK });
    target.push({
      kind: 'text',
      x: right - measure(number, 10, 'regular'),
      y: y + 10,
      text: number,
      size: 10,
      style: 'regular',
      color: INK,
    });
    target.push({ kind: 'rect', x, y: y + TOC_LINE - 2.5, w: right - x, h: 0.5, fill: BAND });
    y += TOC_LINE;
  }
}

/** The header, footer and page number of every page but the cover. */
function frame(pages: Pages) {
  const { sheet, measure } = pages;
  const showHeader = sheet.margins.top >= 18;
  const showFooter = sheet.margins.bottom >= 18;
  const headerY = Math.max(9, sheet.margins.top - 9);
  const one = (text: string, width: number) => wrap(text, width, 8, 'regular', measure)[0] ?? '';
  pages.pages.forEach((page, i) => {
    if (page.cover) return;
    const right = page.width - sheet.margins.right;
    const contentW = Math.max(40, page.width - sheet.margins.left - sheet.margins.right);
    const footerY = Math.min(page.height - 6, page.height - sheet.margins.bottom + 16);
    const put = (x: number, y: number, text: string) =>
      text && page.items.push({ kind: 'text', x, y, text, size: 8, style: 'regular', color: MUTED });
    if (showHeader) put(pages.left, headerY, one(sheet.header, contentW - 100));
    if (showFooter) {
      put(pages.left, footerY, one(sheet.footer, contentW - 100));
      if (sheet.pageNumbers) {
        const number = `Page ${i + 1} of ${pages.pages.length}`;
        put(right - measure(number, 8, 'regular'), footerY, number);
      }
    }
    if (sheet.logo && showHeader) {
      const maxH = Math.min(22, Math.max(0, sheet.margins.top - 8));
      if (maxH >= 8) {
        const size = fitInside(sheet.logo, 90, maxH);
        page.items.push({ kind: 'logo', x: right - size.w, y: Math.max(4, headerY - size.h + 3), ...size });
      }
    }
  });
}

function imageBlock(
  pages: Pages,
  block: Extract<Block, { type: 'image' }>,
  images: Record<string, { width: number; height: number }>,
) {
  const dims = images[block.key];
  const captionLines = block.caption ? wrap(block.caption, pages.width, 8.5, 'italic', pages.measure) : [];
  const captionH = captionLines.length ? captionLines.length * (8.5 * 1.4) + 6 : 0;
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    pages.paragraph(
      block.caption ? `${block.caption} (drawing preview unavailable)` : 'P&ID drawing preview unavailable.',
      BODY,
      'italic',
      MUTED,
    );
    pages.y += 6;
    return;
  }
  pages.page();
  const minImgH = 140;
  if (pages.room < minImgH + captionH && !pages.atTop) {
    pages.turn();
    pages.page();
  }
  const availW = pages.width;
  const availH = Math.max(80, pages.room - captionH - 8);
  const fitted = fitInside(dims, availW, availH);
  const x = pages.left + Math.max(0, (availW - fitted.w) / 2);
  const y = pages.y;
  pages.add({ kind: 'rect', x, y, w: fitted.w, h: fitted.h, stroke: LINE });
  pages.add({ kind: 'image', key: block.key, x, y, w: fitted.w, h: fitted.h });
  pages.y = y + fitted.h + 4;
  if (block.caption) {
    pages.paragraph(block.caption, 8.5, 'italic', MUTED, pages.width, pages.left, 'center');
  }
  pages.y += 8;
}

export function paginate(
  blocks: Block[],
  sheet: Sheet,
  measure: Measure,
  images: Record<string, { width: number; height: number }> = {},
): Page[] {
  const pages = new Pages(sheet, measure);
  const entries: Entry[] = [];
  const headings = blocks.filter((b) => b.type === 'heading' && b.level < 3).length;
  let contents: { at: number[]; title: string } | undefined;
  for (const [at, block] of blocks.entries()) {
    if (block.type === 'page') pages.turn(block.orientation);
    else if (block.type === 'cover') cover(pages, block);
    else if (block.type === 'table') table(pages, block);
    else if (block.type === 'image') imageBlock(pages, block, images);
    else if (block.type === 'contents') {
      contents = { at: reserveContents(pages, headings), title: block.title };
      pages.turn();
    } else if (block.type === 'heading') {
      const size = block.level === 1 ? 15 : block.level === 2 ? 11.5 : BODY;
      // A heading is never left alone at the foot of a page: the headings under it and the
      // start of a table go with it.
      pages.page();
      let under = at + 1, more = 0;
      for (let b = blocks[under]; b?.type === 'heading'; b = blocks[++under]) more += 32;
      const next = blocks[under];
      if (next?.type === 'table') more += leadOf(pages, next) + 12;
      const wanted = size * 1.4 + Math.max(70, more);
      pages.need(wanted <= pages.bottom - sheet.margins.top ? wanted : size * 1.4 + 70);
      if (!pages.atTop) pages.y += block.level === 1 ? 10 : 6;
      if (block.level < 3) entries.push({ text: block.text, level: block.level === 1 ? 1 : 2, page: pages.pages.length });
      pages.paragraph(block.text, size, 'bold', block.level === 1 ? sheet.accent : INK, pages.width, pages.left, block.align);
      pages.y += 4;
    } else {
      pages.paragraph(block.text, BODY, block.bold ? 'bold' : 'regular', block.muted ? MUTED : INK, pages.width, pages.left, block.align);
      pages.y += BODY_LINE / 2;
    }
  }
  if (!pages.pages.length) pages.page(); // every section is switched off
  if (contents) writeContents(pages, contents.at, contents.title, entries);
  frame(pages);
  return pages.pages;
}
