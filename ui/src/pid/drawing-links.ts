// Ties together the places that say which P&ID shows a node: the PDF pages with their highlights
// and pins, the drawing register, and each node's own P&ID box.
//
// The link is the drawing number. Every page has one: the number read from it or typed for it,
// else the name the register gives the whole file. An edit on the drawing and everything that
// follows from it go to Rust as one action, so that one Undo takes it all back.
//
// What a user typed is never changed here. Only a number that Hazwright itself wrote into a
// node's box (`Drawing.filled`) follows the drawing when its number changes.
import type { Action } from '../study/api';
import { setupOf, type HazopSetup } from '../study/hazop';
import type { Entries, Entry } from '../study/model';
import { drawingBox, PREP_NODE_PID_KEY, readPrepNodeValue } from '../study/node-fields';
import { drawingsByNode, legacyDrawings, type Drawing } from './pid-drawings';
import { applyPidEdit, pidStudioOf, sanitizePidStudioForSave, type PidDocument, type PidEdit, type PidStudioData } from './pid-studio';

type Mark = { docId: string; page: number; nodeId?: string };

const key = (number: string) => number.trim().toLowerCase();
const same = (a: string, b: string) => key(a) === key(b);
const pagesOf = (doc: PidDocument) => Array.from({ length: doc.pageCount }, (_, i) => i + 1);

/** What the register calls a PDF whose pages have no number of their own: its file name, until the user renames it. */
const fileNumber = (doc: PidDocument): string => doc.number || doc.name.replace(/\.pdf$/i, '').trim() || doc.name;
export const numberOfPage = (doc: PidDocument, page: number): string => doc.drawingNumbers?.[page]?.trim() || fileNumber(doc);

/** The drawings a PDF adds to the register: one for each number found in it, else one for the file. */
function numbersIn(doc: PidDocument): string[] {
  const found = pagesOf(doc).filter((p) => doc.drawingNumbers?.[p]?.trim()).map((p) => numberOfPage(doc, p));
  return found.length ? found : [fileNumber(doc)];
}

const marksOf = (pid: Pick<PidStudioData, 'markups' | 'pins'>): Mark[] => [...pid.markups, ...pid.pins];
const isNode = (entries: Entries, id: string | undefined): id is string => Boolean(id) && entries.get(id!)?.kind === 'node';

/** The register with this number in it, covering this node when one is given. */
function cover(list: Drawing[], number: string, nodeId?: string): Drawing[] {
  const there = list.find((d) => same(d.number, number));
  if (there) {
    if (!nodeId || there.nodeIds.includes(nodeId)) return list;
    return list.map((d) => (d === there ? { ...d, nodeIds: [...d.nodeIds, nodeId] } : d));
  }
  // Made from the number, so that a row shown before it is saved keeps its id when it is saved.
  let id = `pdf:${key(number)}`;
  while (list.some((d) => d.id === id)) id += '+';
  return [...list, { id, number: number.trim(), title: '', revision: '', date: '', nodeIds: nodeId ? [nodeId] : [] }];
}

/** The register, with the drawings of any PDF added before PDFs were listed in it. */
export function drawingRegister(entries: Entries, pid: PidStudioData): Drawing[] {
  let list = pid.drawings ?? legacyDrawings(entries);
  const unlisted = new Map(pid.documents.filter((d) => !d.listed).map((d) => [d.id, d]));
  if (!unlisted.size) return list;
  for (const doc of unlisted.values()) for (const number of numbersIn(doc)) list = cover(list, number);
  for (const mark of marksOf(pid)) {
    const doc = unlisted.get(mark.docId);
    if (doc && isNode(entries, mark.nodeId)) list = cover(list, numberOfPage(doc, mark.page), mark.nodeId);
  }
  return list;
}

/** Nodes that have a P&ID by any of the ways to say so: the register, a mark on a drawing, or words in the node's box. */
export function nodesWithDrawing(entries: Entries, nodes: readonly Entry[], pid: PidStudioData | undefined, hazop: HazopSetup | undefined): Set<string> {
  const linked = new Set(pid ? [...drawingsByNode(drawingRegister(entries, pid)).keys(), ...marksOf(pid).map((m) => m.nodeId)] : []);
  const hasWords = (n: Entry) =>
    Boolean(hazop && readPrepNodeValue(n, hazop, 'drawing').trim()) ||
    Object.entries(n.values).some(([k, v]) => /pid|drawing|dwg/i.test(k) && v.trim().length > 0);
  return new Set(nodes.filter((n) => linked.has(n.id) || hasWords(n)).map((n) => n.id));
}

const numberPattern = (number: string) =>
  `(?<![A-Z0-9_]|[A-Z0-9_]-)${number.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Z0-9_]|[-.](?!pdf\\b)[A-Z0-9])`;
const numberIn = (number: string) => new RegExp(numberPattern(number), 'i');

/** Whether a node's box already names this drawing. PID-10 is not in "PID-101" or "PID-10-A". */
export const boxHas = (text: string, number: string): boolean => numberIn(number).test(text);
export const addToBox = (text: string, number: string): string =>
  boxHas(text, number) ? text : text.trim() ? `${text.trimEnd()}, ${number.trim()}` : number.trim();

/** The register, the page numbers and the nodes' boxes while one edit is worked out. */
class Links {
  readonly texts = new Map<string, string>();
  private readonly box;

  constructor(readonly entries: Entries, readonly hazop: HazopSetup, public list: Drawing[]) {
    this.box = drawingBox(hazop);
  }

  private textOf(nodeId: string): string {
    return this.texts.get(nodeId) ?? readPrepNodeValue(this.entries.get(nodeId)!, this.hazop, 'drawing');
  }

  private setFilled(number: string, nodeId: string, on: boolean) {
    this.list = this.list.map((d) => {
      if (!same(d.number, number)) return d;
      const { filled = [], ...rest } = d, next = filled.filter((id) => id !== nodeId);
      if (on) next.push(nodeId);
      return next.length ? { ...rest, filled: next } : rest;
    });
  }

  /** Puts the number in the node's box, unless it is there. A pick list takes only its own choices. */
  write(number: string, nodeId: string) {
    if (!isNode(this.entries, nodeId) || this.box.field.type !== 'text') return;
    const text = this.textOf(nodeId);
    if (boxHas(text, number)) return;
    this.texts.set(nodeId, addToBox(text, number));
    this.setFilled(number, nodeId, true);
  }

  /** Changes a number Hazwright wrote in the node's box to the drawing's new one. */
  rewrite(old: string, next: string, nodeId: string) {
    if (!isNode(this.entries, nodeId)) return;
    const text = this.textOf(nodeId), pattern = numberPattern(old);
    this.texts.set(nodeId, !same(old, next) && boxHas(text, next)
      ? text.replace(new RegExp(`, ${pattern}|${pattern}, |${pattern}`, 'i'), '')
      : text.replace(numberIn(old), () => next.trim()));
  }

  mark(number: string, nodeId: string) {
    this.list = cover(this.list, number, nodeId);
    this.write(number, nodeId);
  }

  rename(row: Drawing, next: string) {
    for (const nodeId of row.filled ?? []) this.rewrite(row.number, next, nodeId);
    this.list = this.list.map((d) => (d.id === row.id ? { ...d, number: next } : d));
  }

  /** One page got another number. `pid` has the new one. */
  renumberPage(pid: PidStudioData, docId: string, page: number, old: string, next: string) {
    const row = this.list.find((d) => same(d.number, old)), target = this.list.find((d) => same(d.number, next));
    const docs = new Map(pid.documents.map((d) => [d.id, d]));
    const stillUsed = pid.documents.some((d) => pagesOf(d).some((p) => same(numberOfPage(d, p), old)));
    if (row && (row === target || (!stillUsed && !target))) return this.rename(row, next);

    // The page leaves one drawing for another, and takes the nodes marked on it along.
    this.list = cover(this.list, next);
    const marks = marksOf(pid).filter((m) => isNode(this.entries, m.nodeId));
    const onPage = new Set(marks.filter((m) => m.docId === docId && m.page === page).map((m) => m.nodeId!));
    const stays = new Set(marks.filter((m) => docs.has(m.docId) && same(numberOfPage(docs.get(m.docId)!, m.page), old)).map((m) => m.nodeId!));
    const move = (nodeId: string) => {
      if (row?.filled?.includes(nodeId)) {
        this.setFilled(old, nodeId, false);
        this.rewrite(old, next, nodeId);
        this.setFilled(next, nodeId, true);
      }
      this.list = this.list.map((d) => (d.id === row?.id ? { ...d, nodeIds: d.nodeIds.filter((id) => id !== nodeId) } : d));
      this.mark(next, nodeId);
    };
    for (const nodeId of onPage) if (stays.has(nodeId)) this.mark(next, nodeId); else move(nodeId);

    // Nothing is left of the old drawing but its number. Words the user gave it keep it in the register.
    if (!row || stillUsed || row.title || row.revision || row.date) return;
    for (const nodeId of this.list.find((d) => d.id === row.id)!.nodeIds) move(nodeId);
    this.list = this.list.filter((d) => d.id !== row.id);
  }

  actions(pid: PidStudioData): Action[] {
    const { field, isNew } = this.box, out: Action[] = [];
    for (const [id, text] of this.texts) {
      const values = this.entries.get(id)!.values;
      out.push({ do: 'setValues', id, values: { [`col.${field.id}`]: text, ...(values[PREP_NODE_PID_KEY] ? { [PREP_NODE_PID_KEY]: '' } : {}) } });
    }
    if (out.length && isNew) out.unshift({ do: 'hazop', edit: { change: 'nodeFields', fields: [...this.hazop.nodeFields, field] } });
    return [...out, savePid({ ...pid, drawings: this.list })];
  }
}

const savePid = (pid: PidStudioData): Action => ({ do: 'setSection', section: 'pid', json: JSON.stringify(sanitizePidStudioForSave(pid)) });

/** The new number of a register row goes to the pages that carried the old one. */
function renumberDocuments(docs: PidDocument[], old: string, number: string): PidDocument[] {
  return docs.map((doc) => {
    const pages = pagesOf(doc).filter((p) => same(numberOfPage(doc, p), old));
    if (!pages.length) return doc;
    const own = doc.pageCount === 1 ? pages : pages.filter((p) => doc.drawingNumbers?.[p]?.trim());
    return {
      ...doc,
      ...(own.length ? { drawingNumbers: { ...doc.drawingNumbers, ...Object.fromEntries(own.map((p) => [p, number])) } } : {}),
      ...(own.length < pages.length ? { number } : {}),
    };
  });
}

const LABELS: Partial<Record<PidEdit['change'], string>> = { addDocument: 'add P&ID', removeDocument: 'remove P&ID', addMarkup: 'mark P&ID', addPin: 'add pin' };

/** An edit on the P&ID screen with all that follows from it, as one undo step. */
export function pidEditAction(entries: Entries, edit: PidEdit): Action {
  const before = pidStudioOf(entries);
  switch (edit.change) {
    case 'addDocument': case 'removeDocument': case 'addMarkup': case 'removeMarkup': case 'addPin': case 'removePin':
    case 'setDrawingNumber': case 'fillDrawingNumbers': case 'drawing':
      break;
    case 'updateDocument':
      if (edit.patch.drawingNumbers) break;
      return savePid(applyPidEdit(before, edit));
    default:
      return savePid(applyPidEdit(before, edit));
  }

  const links = new Links(entries, setupOf(entries), drawingRegister(entries, before));
  const listed: PidStudioData = { ...before, drawings: links.list, documents: before.documents.map((d) => (d.listed ? d : { ...d, listed: true })) };
  let pid = applyPidEdit(listed, edit);
  const docOf = (id: string) => pid.documents.find((d) => d.id === id);

  if (edit.change === 'addDocument') {
    pid = { ...pid, documents: pid.documents.map((d) => (d.id === edit.document.id ? { ...d, listed: true } : d)) };
    for (const number of numbersIn(edit.document)) links.list = cover(links.list, number);
  } else if (edit.change === 'addMarkup' || edit.change === 'addPin') {
    const mark: Mark = edit.change === 'addPin' ? edit.pin : edit.markup, doc = docOf(mark.docId);
    if (doc && isNode(entries, mark.nodeId)) links.mark(numberOfPage(doc, mark.page), mark.nodeId);
  } else if (edit.change === 'drawing') {
    links.list = pid.drawings!;
    const e = edit.edit;
    if (e.change === 'setDrawingNode' && e.linked) {
      const row = links.list.find((d) => d.id === e.drawingId);
      if (row?.number.trim()) links.write(row.number, e.nodeId);
    } else if (e.change === 'updateDrawing' && e.patch.number?.trim()) {
      const was = listed.drawings!.find((d) => d.id === e.id), number = e.patch.number.trim();
      if (was?.number.trim() && was.number !== number) {
        links.rename({ ...was }, number);
        if (!links.list.some((d) => d.id !== was.id && same(d.number, was.number))) pid = { ...pid, documents: renumberDocuments(pid.documents, was.number, number) };
      }
    }
  } else if (edit.change === 'setDrawingNumber' || edit.change === 'fillDrawingNumbers' || edit.change === 'updateDocument') {
    const was = listed.documents.find((d) => d.id === edit.id), now = docOf(edit.id);
    if (was && now) {
      // Page by page: a file name stays in use until its last page has a number of its own.
      let numbers = was.drawingNumbers;
      for (const page of pagesOf(now)) {
        const old = numberOfPage({ ...now, drawingNumbers: numbers }, page), next = numberOfPage(now, page);
        numbers = { ...numbers, [page]: now.drawingNumbers?.[page] ?? '' };
        if (old === next) continue;
        const step = { ...now, drawingNumbers: numbers };
        links.renumberPage({ ...pid, documents: pid.documents.map((d) => (d.id === now.id ? step : d)) }, now.id, page, old, next);
      }
    }
  }

  const actions = links.actions(pid);
  return actions.length === 1 ? actions[0]! : { do: 'batch', label: LABELS[edit.change] ?? 'edit P&ID', actions };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What to ask before something comes off the P&ID screen, saying what goes and what stays. Null when there is nothing to ask. */
export function removalQuestion(entries: Entries, pid: PidStudioData, edit: PidEdit): { title: string; goes: string; stays: string } | null {
  if (edit.change === 'removeDocument') {
    const doc = pid.documents.find((d) => d.id === edit.id);
    if (!doc) return null;
    const on = (xs: readonly { docId: string }[]) => xs.filter((x) => x.docId === doc.id).length;
    const gone = ([[pid.markups, 'mark'], [pid.pins, 'pin'], [pid.bookmarks, 'bookmark'], [pid.quickLinks, 'quick link']] as const)
      .filter(([xs]) => on(xs)).map(([xs, one]) => count(on(xs), one));
    return {
      title: `Remove ${doc.name}?`,
      goes: `The PDF${gone.length ? ` and what was drawn on it (${gone.join(', ')})` : ''} will be removed from the study.`,
      stays: 'Its drawing stays in the register with the nodes it covers. The P&ID boxes of the nodes and the causes and consequences on the worksheet stay too.',
    };
  }
  if (edit.change !== 'removeMarkup' && edit.change !== 'removePin') return null;
  const marks: (Mark & { id: string })[] = edit.change === 'removePin' ? pid.pins : pid.markups;
  const mark = marks.find((m) => m.id === edit.id), doc = pid.documents.find((d) => d.id === mark?.docId);
  if (!mark || !doc || !isNode(entries, mark.nodeId)) return null;
  const number = numberOfPage(doc, mark.page);
  const more = marksOf(pid).some((m) => m !== mark && m.nodeId === mark.nodeId && pid.documents.some((d) => d.id === m.docId && same(numberOfPage(d, m.page), number)));
  if (more) return null;
  const node = entries.get(mark.nodeId)!.text.trim() || 'this node';
  return {
    title: edit.change === 'removePin' ? 'Delete this pin?' : 'Delete this mark?',
    goes: `It is the last mark for ${node} on ${number}.`,
    stays: `${number} stays in the register as a drawing of ${node}, and the node's P&ID box keeps its words. You can change both by hand.`,
  };
}
