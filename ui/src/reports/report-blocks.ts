// The pieces a report is made of, and short ways to write them. Every section builds these;
// report-pages.ts lays them out for the PDF and export-docx.ts for Word.
import type { TextAlign } from '../study/report';
import { textOn } from '../study/risk';

export type Run = { text: string; bold?: boolean; muted?: boolean; color?: string };
/**
 * One table cell. A cell merged down over a cause's sub-rows has `span` (the number of
 * rows it covers) on the first sub-row; the covered cells below carry `cont` and the same
 * runs, so a page that starts part-way through the cause can print the cause again.
 */
export type Cell = { runs: Run[]; fill?: string; span?: number; cont?: boolean };
/**
 * One table row. `group` is set on the first row of a cause with more than one
 * consequence (the number of rows the cause covers); `sub` marks its later sub-rows.
 */
export type Row = { cells: Cell[]; band?: boolean; group?: number; sub?: boolean; /** Room for at least this many lines in the PDF, to sign in. */ minLines?: number };
export type PageOrientation = 'portrait' | 'landscape';
export type Block =
  | { type: 'cover'; kicker: string; title: string; subtitle: string; facts: [string, string][]; text: string }
  | { type: 'contents'; title: string }
  /** Level 3 names one table. It stays with its table and out of the contents. */
  | { type: 'heading'; text: string; level: 1 | 2 | 3; align?: TextAlign }
  | { type: 'text'; text: string; muted?: boolean; bold?: boolean; align?: TextAlign }
  | { type: 'table'; widths: number[]; head?: string[]; rows: Row[] }
  | { type: 'image'; key: string; caption?: string; docName?: string; pageNum?: number }
  | { type: 'page'; orientation?: PageOrientation };

export const cell = (text: string, more: Omit<Run, 'text'> = {}): Cell => ({ runs: text ? [{ text, ...more }] : [] });
export const filled = (color: string, text: string, bold = false): Cell => ({ fill: color, runs: [{ text, color: textOn(color), bold }] });
export const pill = (bg: string, ink: string, text: string): Cell => ({ fill: bg, runs: [{ text, color: ink, bold: true }] });
export const tbl = (widths: number[], head: string[] | undefined, rows: Row[]): Block => ({ type: 'table', widths, ...(head ? { head } : {}), rows });
export const txt = (text: string, o: { muted?: boolean; bold?: boolean; align?: TextAlign } = {}): Block => ({ type: 'text', text, ...o });
export const hdg = (level: 1 | 2 | 3, text: string, align?: TextAlign): Block => ({ type: 'heading', level, text, ...(align && align !== 'left' ? { align } : {}) });
