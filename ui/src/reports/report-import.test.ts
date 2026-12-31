import { DOMParser } from '@xmldom/xmldom';
import { strToU8, zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, test } from 'vitest';
import { fromPdf, fromWord, type ReadXml } from './report-import';
import { EMPTY, type ReportSetup, type SectionKind } from '../study/report';

const readXml: ReadXml = (xml) => new DOMParser().parseFromString(xml, 'application/xml') as unknown as Document;

const current: ReportSetup = {
  ...EMPTY,
  sections: (['cover', 'contents', 'matrix', 'hazop', 'recommendations', 'signoff'] as SectionKind[]).map((kind) => ({
    id: kind,
    kind,
    title: kind,
    text: '',
    on: kind !== 'signoff',
    newPage: false,
  })),
};

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const p = (text: string, style = '') =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const field = (code: string, result: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${code}</w:instrText></w:r>` +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${result}</w:t></w:r>` +
  `<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

function word(body: string) {
  return zipSync({
    'word/document.xml': strToU8(
      `<w:document ${W} ${R}><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="h1"/>` +
        `<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="720" w:right="720"/>` +
        `</w:sectPr></w:body></w:document>`,
    ),
    'word/styles.xml': strToU8(
      `<w:styles ${W}><w:style w:styleId="H1"><w:name w:val="heading 1"/><w:rPr><w:color w:val="AA2200"/></w:rPr></w:style>` +
        `<w:style w:styleId="H2"><w:name w:val="heading 2"/></w:style>` +
        `<w:style w:styleId="T"><w:name w:val="Title"/></w:style></w:styles>`,
    ),
    'word/_rels/document.xml.rels': strToU8(
      '<Relationships><Relationship Id="h1" Target="header1.xml"/></Relationships>',
    ),
    'word/header1.xml': strToU8(
      `<w:hdr ${W} ${A} ${R}><w:p><w:r><w:t>Acme Gas Page </w:t></w:r>${field('PAGE', '7')}</w:p>` +
        `<w:p><w:r><a:blip r:embed="i1"/></w:r></w:p></w:hdr>`,
    ),
    'word/_rels/header1.xml.rels': strToU8(
      '<Relationships><Relationship Id="i1" Target="media/logo.png"/></Relationships>',
    ),
    'word/media/logo.png': new Uint8Array([137, 80, 78, 71]),
  });
}

describe('a Word template', () => {
  const made = fromWord(
    word(
      p('Hazard Study Report', 'T') +
        p('Prepared for {{client}}') +
        p('1. Introduction', 'H1') +
        p('Why the study was done.') +
        p('Scope', 'H2') +
        p('The amine unit.') +
        p('2. HAZOP worksheets', 'H1') +
        p('Notes before the tables.') +
        p('Appendix', 'H1') +
        p('{{matrix}}'),
    ),
    current,
    readXml,
  );
  const { setup } = made;
  const named = (kind: SectionKind) => setup.sections.find((s) => s.kind === kind)!;

  test('headings become sections, and known ones hold the study’s tables', () => {
    expect(setup.sections.map((s) => s.kind)).toEqual([
      'cover',
      'contents',
      'text',
      'hazop',
      'matrix',
      'recommendations',
      'signoff',
    ]);
    expect(setup.sections[2]).toMatchObject({
      title: 'Introduction',
      text: 'Why the study was done.\nScope\nThe amine unit.',
    });
    expect(named('hazop')).toMatchObject({ title: 'HAZOP worksheets', text: 'Notes before the tables.' });
    expect(named('matrix').title).toBe('Appendix');
    expect(named('signoff').on).toBe(false);
  });

  test('the cover, page, colour, header and logo come across', () => {
    expect(named('cover')).toMatchObject({ title: 'Hazard Study Report', text: 'Prepared for {{client}}' });
    expect(setup).toMatchObject({ paper: 'a4', landscape: false, accent: '#aa2200', header: 'Acme Gas', footer: '' });
    expect(setup.margins).toEqual({ top: 25, bottom: 25, left: 13, right: 13 });
    expect(made.pictures.logo).toMatchObject({ mime: 'image/png', name: 'logo.png' });
    expect(setup.logo).toBe('logo');
    expect(setup.pageNumbers).toBe(true);
  });

  test('a file that is not Word is refused in plain words', () => {
    expect(() => fromWord(strToU8('hello'), current, readXml)).toThrow('not a Word document');
  });
});

describe('a PDF letterhead', () => {
  test('sets the paper and keeps the file', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const made = await fromPdf(await pdf.save(), 'paper.pdf', current);
    expect(made.setup).toMatchObject({ paper: 'letter', landscape: false, letterhead: 'letterhead' });
    expect(made.setup.margins.top).toBe(32);
    expect(made.pictures.letterhead?.mime).toBe('application/pdf');
  });

  test('a file that is not a PDF is refused', async () => {
    await expect(fromPdf(strToU8('hello'), 'x.pdf', current)).rejects.toThrow('could not be read');
  });
});
