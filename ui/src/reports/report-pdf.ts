// Writes the finished report as a PDF. Everything happens on this computer: the
// fonts travel inside the program, and nothing is sent anywhere.
import fontkit from '@pdf-lib/fontkit';
import { degrees, drawImage, PDFDocument, rgb, type PDFEmbeddedPage, type PDFFont, type PDFImage, type PDFPage, type PDFRef } from 'pdf-lib';
import type { Entries } from '../study/model';
import { blocksOf, read } from './report-content';
import { plainPng } from './report-png';
import { paginate, type Page, type Sheet, type Style } from './report-pages';
import { fill, pictureOf, type Paper, type ReportSetup } from '../study/report';

export const PAPER: Record<Paper, { name: string; width: number; height: number }> = {
  letter: { name: 'Letter', width: 612, height: 792 },
  a4: { name: 'A4', width: 595.28, height: 841.89 },
};
const points = (mm: number) => (mm * 72) / 25.4;

export type Fonts = Record<Style, ArrayBuffer | Uint8Array>;
export type ReportImage = { png: Uint8Array; width: number; height: number };

export function sizeOf(report: Pick<ReportSetup, 'paper' | 'landscape'>) {
  const { width, height } = PAPER[report.paper];
  return report.landscape ? { width: height, height: width } : { width, height };
}

const colour = (hex: string) => {
  const part = (at: number) => parseInt(hex.slice(at, at + 2), 16) / 255;
  return rgb(part(1), part(3), part(5));
};

/** Letters the font cannot draw become `?`, rather than stopping the report. */
function drawable(font: PDFFont): (text: string) => string {
  const known = new Set(font.getCharacterSet());
  return (text) =>
    // The font has raised digits but no raised minus.
    Array.from(text.replace(/\t/g, ' ').replace(/\r/g, '').replace(/⁻/g, '-'), (c) =>
      c === '\n' || known.has(c.codePointAt(0)!) ? c : '?',
    ).join('');
}

export async function makeReport(
  entries: Entries,
  studyTitle: string,
  today: string,
  files: Fonts,
  images: Record<string, ReportImage> = {},
): Promise<{ bytes: Uint8Array; pages: number }> {
  const { report, words } = read(entries, studyTitle, today);
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const embed = async (style: Style) => pdf.embedFont(files[style], { subset: true });
  const fonts = { regular: await embed('regular'), bold: await embed('bold'), italic: await embed('italic') };
  const drawables: Record<Style, (text: string) => string> = {
    regular: drawable(fonts.regular),
    bold: drawable(fonts.bold),
    italic: drawable(fonts.italic),
  };
  // A line is measured word by word, and each word only once: the layout asks about
  // the same words over and over, and measuring is the slowest thing it does.
  const widths = new Map<string, number>();
  const wordWidth = (word: string, style: Style) => {
    const key = `${style} ${word}`;
    let width = widths.get(key);
    if (width === undefined) widths.set(key, (width = fonts[style].widthOfTextAtSize(drawables[style](word), 1)));
    return width;
  };
  const measure = (text: string, size: number, style: Style) => {
    const parts = text.split(' ');
    const space = wordWidth(' ', style) * (parts.length - 1);
    return parts.reduce((sum, word) => sum + (word ? wordWidth(word, style) : 0), space) * size;
  };

  const stored = pictureOf(entries, report.logo);
  let logo: PDFImage | undefined;
  if (stored) logo = stored.mime === 'image/png' ? await pdf.embedPng(stored.data) : await pdf.embedJpg(stored.data);
  // The letterhead's first page goes under the cover, and its second, if it has one,
  // under every other page.
  const paper = pictureOf(entries, report.letterhead);
  let under: PDFEmbeddedPage[] = [];
  if (paper) {
    const source = await PDFDocument.load(paper.data);
    under = await pdf.embedPdf(source, source.getPageCount() > 1 ? [0, 1] : [0]);
  }

  const pictures = new Map<string, (out: PDFPage, x: number, y: number, width: number, height: number) => void>();
  const imageDims: Record<string, { width: number; height: number }> = {};
  for (const [key, img] of Object.entries(images)) {
    if (!img?.png?.length) continue;
    try {
      const plain = plainPng(img.png);
      if (plain) {
        const { width, height, data } = plain;
        const ref: PDFRef = pdf.context.register(pdf.context.stream(data, {
          Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
          Filter: 'FlateDecode', DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: width },
        }));
        pictures.set(key, (out, x, y, width, height) =>
          out.pushOperators(...drawImage(out.node.newXObject('Image', ref), { x, y, width, height, rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) })));
        imageDims[key] = { width, height };
      } else {
        const embedded = await pdf.embedPng(img.png);
        await embedded.embed(); // lets go of the unpacked pixels before the next picture
        pictures.set(key, (out, x, y, width, height) => out.drawImage(embedded, { x, y, width, height }));
        imageDims[key] = { width: embedded.width || img.width, height: embedded.height || img.height };
      }
    } catch {
      // Ignore corrupt/unreadable rasterized image rather than failing the whole report.
    }
  }

  const { width, height } = sizeOf(report);
  const margins = report.margins;
  const sheet: Sheet = {
    width,
    height,
    margins: {
      top: points(margins.top),
      bottom: points(margins.bottom),
      left: points(margins.left),
      right: points(margins.right),
    },
    accent: report.accent,
    header: fill(report.header, words),
    footer: fill(report.footer, words),
    pageNumbers: report.pageNumbers,
    logo: logo && { width: logo.width, height: logo.height },
  };
  const pages = paginate(blocksOf(entries, studyTitle, today), sheet, measure, imageDims);

  const draw = (page: Page) => {
    const pw = page.width;
    const ph = page.height;
    const out = pdf.addPage([pw, ph]);
    const back = page.cover ? under[0] : (under[1] ?? under[0]);
    if (back) out.drawPage(back, { x: 0, y: 0, width: pw, height: ph });
    for (const item of page.items) {
      if (item.kind === 'text') {
        const { x, size } = item;
        out.drawText(drawables[item.style](item.text), {
          x,
          y: ph - item.y,
          size,
          font: fonts[item.style],
          color: colour(item.color),
        });
      } else if (item.kind === 'rect') {
        out.drawRectangle({
          x: item.x,
          y: ph - item.y - item.h,
          width: item.w,
          height: item.h,
          ...(item.fill ? { color: colour(item.fill) } : {}),
          ...(item.stroke ? { borderColor: colour(item.stroke), borderWidth: 0.5 } : {}),
        });
      } else if (item.kind === 'image') {
        pictures.get(item.key)?.(out, item.x, ph - item.y - item.h, item.w, item.h);
      } else if (logo) {
        out.drawImage(logo, { x: item.x, y: ph - item.y - item.h, width: item.w, height: item.h });
      }
    }
  };
  pages.forEach(draw);
  pdf.setTitle(words.title!);
  pdf.setCreator('Hazwright');
  pdf.setProducer('Hazwright');
  return { bytes: await pdf.save(), pages: pages.length };
}
