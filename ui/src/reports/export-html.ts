// Self-Contained Interactive HTML Client Report generator (100% offline inline CSS/JS, O(N) streaming builder).
import { readTrackingField } from '../study/tracking';
import { BARRIER_TYPE_LABELS, EFFECTIVENESS_COLORS, EFFECTIVENESS_LABELS, bowtiesOf, type BowtieDiagram } from '../worksheets/bowtie';
import { CHECKLISTS_ID, QUESTION_PRIORITY_LABELS, QUESTION_STATUS_LABELS, checklistsOf, type ChecklistQuestion, type ChecklistsData } from '../checklists/checklists';
import { asChance, causeOf, formatNumber, frequencyWords, KEY, layerInput, notCounted, rowsOf, setupOf as lopaOf, shortAnswer, silFor, sumOf, times, type LopaSetup } from '../study/lopa';
import { METHOD_CODE_LABELS, cellDisplayText, computeRpn, methodologiesOf, resolveRiskStage, rpnBand, type RiskAssessment } from '../worksheets/methodologies';
import { linkedItems, type Entries, type ItemKind } from '../study/model';
import { normHex } from '../study/ooxml';
import { columnText, lettered, priorBlocks, read, reportColumns, studyCountLabel } from './report-content';
import { rankAt, ratingOf, textOn, type Matrix, type RiskLevel } from '../study/risk';
import { formatIndependenceJustification } from '../study/tags';
import type { Block } from './report-blocks';
import { changesBlocks } from './report-changes';

export type SceAppendixRow = Record<string, string | undefined>;
export type MocAppendixRow = Record<string, string | undefined>;
export type ExtraAppendix = { title: string; content: string };
export type InteractiveHtmlExtras = { attendanceMarkdown?: string; parkingLotMarkdown?: string; sceRows?: SceAppendixRow[]; mocRows?: MocAppendixRow[]; extraAppendices?: ExtraAppendix[] };

const CLOSED = new Set(['closed', 'complete', 'completed', 'done', 'cancelled', 'canceled']);
const ESC_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (raw: string): string => (/[&<>"']/.test(raw) ? raw.replace(/[&<>"']/g, (c) => ESC_MAP[c]!) : raw);
const esc = escapeHtml;
const hex = (raw: string | undefined, fb = '0f6cbd') => `#${normHex(raw, fb)}`;
const safeJson = (v: unknown) => JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => (c === '<' ? '\\u003c' : c === '>' ? '\\u003e' : c === '&' ? '\\u0026' : c === '\u2028' ? '\\u2028' : '\\u2029'));
const ths = (cols: string[]) => cols.map((c) => `<th>${esc(c)}</th>`).join('');
const tds = (cols: string[]) => cols.map((c) => `<td>${esc(c)}</td>`).join('');

function renderMd(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n'), out: string[] = [];
  const fmt = (t: string) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  const split = (r: string) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  for (let i = 0; i < lines.length; ) {
    const t = lines[i]!.trim();
    if (!t) { i++; continue; }
    if (t.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]!)) {
      const hd = split(t), rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.trim().includes('|'); ) rows.push(split(lines[i++]!));
      out.push(`<div class="table-wrap"><table class="data-table"><thead><tr>${hd.map((h) => `<th>${fmt(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${hd.map((_, k) => `<td>${fmt(r[k] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const hm = /^(#{1,4})\s+(.*)$/.exec(t);
    if (hm) { const lv = Math.min(4, Math.max(2, hm[1]!.length + 1)); out.push(`<h${lv} class="md-heading">${fmt(hm[2]!)}</h${lv}>`); i++; continue; }
    if (/^[-*+]\s+/.test(t)) {
      const li: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i]!.trim())) li.push(`<li>${fmt(lines[i++]!.trim().replace(/^[-*+]\s+/, ''))}</li>`);
      out.push(`<ul class="md-list">${li.join('')}</ul>`);
      continue;
    }
    const p: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^#{1,4}\s+/.test(lines[i]!.trim()) && !/^[-*+]\s+/.test(lines[i]!.trim())) p.push(fmt(lines[i++]!.trim()));
    out.push(`<p class="md-para">${p.join('<br/>')}</p>`);
  }
  return out.join('\n');
}

function renderObjTable(rows: Record<string, string | undefined>[], pref: string[]): string {
  if (!rows.length) return '<p class="muted">No records included.</p>';
  const ks = new Set<string>();
  for (const k of pref) if (rows.some((r) => (r[k] ?? '').trim())) ks.add(k);
  for (const r of rows) for (const [k, v] of Object.entries(r)) if ((v ?? '').trim()) ks.add(k);
  const keys = [...ks];
  if (!keys.length) return '<p class="muted">No records included.</p>';
  const lbl = (k: string) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return `<div class="table-wrap"><table class="data-table"><thead><tr>${ths(keys.map(lbl))}</tr></thead><tbody>${rows.map((r) => `<tr>${tds(keys.map((k) => r[k] ?? ''))}</tr>`).join('')}</tbody></table></div>`;
}

/** Report blocks as HTML: headings, words and tables, which is all the sections shown this way use. */
function blocksHtml(blocks: Block[]): string {
  return blocks.map((b) => {
    if (b.type === 'heading') return b.level === 2 ? `<h2 class="card-title" style="margin:20px 0 8px">${esc(b.text)}</h2>` : `<h3 class="md-heading">${esc(b.text)}</h3>`;
    if (b.type === 'text') return `<p class="md-para pre-wrap${b.muted ? ' muted' : ''}">${esc(b.text)}</p>`;
    if (b.type !== 'table') return '';
    const body = b.rows.map((row) => `<tr>${row.cells.map((c) => {
      if (c.cont) return '';
      const runs = c.runs.map((r) => `<div${r.muted ? ' class="muted"' : ''}${r.color ? ` style="color:${hex(r.color)}"` : ''}>${r.bold ? `<strong>${esc(r.text)}</strong>` : esc(r.text)}</div>`).join('');
      return `<td${c.span && c.span > 1 ? ` rowspan="${c.span}"` : ''} class="pre-wrap"${c.fill ? ` style="background:${hex(c.fill)}"` : ''}>${runs}</td>`;
    }).join('')}</tr>`).join('');
    return `<div class="table-wrap"><table class="data-table">${b.head ? `<thead><tr>${ths(b.head)}</tr></thead>` : ''}<tbody>${body}</tbody></table></div>`;
  }).join('');
}

const fmtVal = (v: number | null, s: LopaSetup) => (v === null || !Number.isFinite(v) ? '—' : s.numbers === 'factor' ? frequencyWords(v, s) : `${formatNumber(v, s.looks)} /yr`);
const badge = (label: string, color: string) => { if (!label) return '<span class="muted">—</span>'; const h = hex(color, 'e2e8f0'); return `<span class="risk-badge" style="background:${h};color:${textOn(h)}">${esc(label)}</span>`; };

function worstRisk(matrix: Matrix, rankIdx: Map<string, number>, entries: Entries, causes: string[], stageId: string): RiskLevel | undefined {
  if (!stageId) return undefined;
  let best: RiskLevel | undefined, bestIdx = -1;
  for (const id of causes) {
    const c = entries.get(id), r = c ? ratingOf(matrix, c, stageId).worst?.risk : undefined;
    if (r && (rankIdx.get(r.id) ?? -1) > bestIdx) { bestIdx = rankIdx.get(r.id)!; best = r; }
  }
  return best;
}

function matrixHtml(matrix: Matrix, stageId: string, stageLabel: string, counts: Map<string, number>): string {
  if (!matrix.severities.length || !matrix.likelihoods.length) return '<p class="muted">No risk matrix configured for this study.</p>';
  const down = [...(matrix.severityOnRows ? matrix.severities : matrix.likelihoods)].reverse(), across = matrix.severityOnRows ? matrix.likelihoods : matrix.severities;
  const lvTh = (lv: { code: string; name: string }) => `<th><span class="mx-code">${esc(lv.code)}</span><span class="mx-name">${esc(lv.name)}</span></th>`;
  const out = [`<div class="mx-panel"><div class="mx-panel-title">${esc(stageLabel)}</div><div class="table-wrap"><table class="mx-table"><thead><tr><th class="mx-corner">${esc(matrix.severityOnRows ? 'Severity \\ Freq' : 'Freq \\ Severity')}</th>`, ...across.map(lvTh), '</tr></thead><tbody>'];
  for (const rLv of down) {
    out.push(`<tr>${lvTh(rLv)}`);
    for (const cLv of across) {
      const lLv = matrix.severityOnRows ? cLv : rLv, sLv = matrix.severityOnRows ? rLv : cLv;
      const rk = rankAt(matrix, lLv.id, sLv.id), h = hex(rk?.color, 'e2e8f0'), key = `${sLv.code}|${lLv.code}`, cnt = counts.get(key) ?? 0, rn = rk?.name ?? '';
      out.push(`<td><button type="button" class="mx-cell ${cnt === 0 ? 'is-zero' : 'has-count'}" data-mx-stage="${esc(stageId)}" data-mx-cell="${esc(key)}" data-mx-label="${esc(`${sLv.code}${lLv.code} ${rn} (${stageLabel})`)}" title="${esc(`${stageLabel}: Severity ${sLv.code} (${sLv.name}) × Frequency ${lLv.code} (${lLv.name}) — ${rn || 'Unranked'} (${cnt} consequence${cnt === 1 ? '' : 's'}). Click to filter.`)}" style="background:${h};color:${textOn(h)}"><span class="mx-count">${cnt}</span><span class="mx-rank">${esc(rn)}</span></button></td>`);
    }
    out.push('</tr>');
  }
  out.push('</tbody></table></div></div>');
  return out.join('');
}

const CSS = (acc: string, ink: string) => `:root{--a:${acc};--ai:${ink};--bg:#f4f6f9;--s:#fff;--s2:#f8fafc;--fg:#18212d;--m:#4a5567;--bd:#dde4ed}*,*::before,*::after{box-sizing:border-box}body{margin:0;font:13.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--fg);background:var(--bg);font-variant-numeric:tabular-nums}.report-header{background:var(--s);border-bottom:3px solid var(--a);padding:20px 28px 16px}.report-header-inner,.nav-inner,.main,.report-footer{max-width:1400px;margin:0 auto}.report-kicker{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--a);font-weight:700;margin-bottom:4px}.report-title{margin:0;font-size:24px;font-weight:700}.report-subtitle{margin:4px 0 0;font-size:14px;color:var(--m)}.meta-strip{display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:12px;padding-top:10px;border-top:1px solid var(--bd);font-size:12.5px}.meta-item strong{color:var(--m);font-weight:600;margin-right:4px}.nav-bar{background:var(--s);border-bottom:1px solid var(--bd);position:sticky;top:0;z-index:20}.nav-inner{padding:0 28px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px}.tabs{display:flex;gap:4px;overflow-x:auto}button{appearance:none;font:inherit;cursor:pointer}.tab-btn{border:none;background:0 0;padding:12px 14px;font-weight:600;color:var(--m);border-bottom:2px solid transparent;white-space:nowrap}.tab-btn:hover{color:var(--fg)}.tab-btn.is-active{color:var(--a);border-bottom-color:var(--a)}.tab-count{display:inline-block;margin-left:5px;padding:1px 6px;border-radius:99px;font-size:11px;background:var(--bg);color:var(--m)}.print-btn,.filter-clear{border:1px solid var(--bd);background:var(--s2);border-radius:6px;font-size:12.5px}.print-btn{color:var(--fg);padding:6px 12px;font-weight:600}.print-btn:hover{border-color:var(--a);color:var(--a)}.main{padding:20px 28px 40px}.filter-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:12px 14px;margin-bottom:16px;background:var(--s);border:1px solid var(--bd);border-radius:8px}.filter-bar input,.filter-bar select{height:32px;padding:0 10px;border:1px solid var(--bd);border-radius:6px;background:var(--s);color:var(--fg);font:12.5px inherit}.filter-bar input{flex:1 1 220px;min-width:180px}.filter-bar select{min-width:130px;max-width:220px}.filter-clear{height:32px;padding:0 12px;color:var(--m)}.filter-clear:hover{color:var(--fg);border-color:var(--m)}.active-matrix-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:99px;background:var(--a);color:var(--ai);font-size:12px;font-weight:600}.active-matrix-pill button{border:none;background:0 0;color:inherit;font-weight:700;padding:0 2px}.filter-count{margin-left:auto;font-size:12px;color:var(--m);font-weight:600}.tab-panel{display:none}.tab-panel.is-active{display:block}.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin-bottom:20px}.kpi-card,.card{background:var(--s);border:1px solid var(--bd);border-radius:8px}.kpi-card{padding:14px 16px;border-top:3px solid var(--a)}.kpi-card.is-warn{border-top-color:#d97706}.kpi-card.is-danger{border-top-color:#dc2626}.kpi-card.is-ok{border-top-color:#16a34a}.kpi-label{font-size:12px;color:var(--m);font-weight:600;text-transform:uppercase;letter-spacing:.04em}.kpi-value{font-size:28px;font-weight:700;margin-top:4px;line-height:1.15}.kpi-sub,.card-hint{font-size:12px;color:var(--m);margin-top:4px}.card{padding:16px 18px;margin-bottom:18px}.card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px}.card-title{margin:0;font-size:15px;font-weight:700}.seg-group{display:inline-flex;border:1px solid var(--bd);border-radius:6px;overflow:hidden;background:var(--s2)}.seg-btn{border:none;background:0 0;padding:6px 12px;font-size:12.5px;font-weight:600;color:var(--m)}.seg-btn.is-active{background:var(--a);color:var(--ai)}.mx-grid{display:grid;grid-template-columns:1fr;gap:16px}.mx-grid.is-side-by-side{grid-template-columns:repeat(auto-fit,minmax(360px,1fr))}.mx-panel-title{font-size:13px;font-weight:700;margin-bottom:8px}.mx-table{width:100%;border-collapse:collapse;table-layout:fixed}.mx-table th,.mx-table td{border:1px solid var(--bd);padding:4px;text-align:center;vertical-align:middle}.mx-table th{background:var(--s2);font-size:11.5px;font-weight:600;color:var(--m);padding:6px 4px}.mx-corner{width:112px}.mx-code{display:block;font-weight:700;color:var(--fg)}.mx-name{display:block;font-size:10.5px;font-weight:500}.mx-cell{width:100%;min-height:48px;border:2px solid transparent;border-radius:5px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:4px;transition:transform .1s,box-shadow .1s}.mx-cell:hover{transform:translateY(-1px);box-shadow:0 2px 6px rgba(0,0,0,.16)}.mx-cell.is-zero{opacity:.52}.mx-cell.is-selected{border-color:var(--fg);box-shadow:0 0 0 2px var(--s),0 0 0 4px var(--a);opacity:1}.mx-count{font-size:17px;font-weight:700;line-height:1.1}.mx-rank{font-size:10.5px;font-weight:600;opacity:.92}.table-wrap{overflow-x:auto}.data-table{width:100%;border-collapse:collapse;font-size:12.5px}.data-table th,.data-table td{border-bottom:1px solid var(--bd);padding:8px 10px;text-align:left;vertical-align:top}.data-table thead th{background:var(--s2);color:var(--m);font-weight:700;font-size:12px;white-space:nowrap}.data-table tbody tr:hover{background:#f8fbff}.data-table tbody.cause-group tr.cause-first td{border-top:2px solid #cbd5e1}.data-table tbody.cause-group tr.sub-row td{border-top:1px solid #edf2f7}.cause-repeat{display:none;font-size:11px;color:var(--m);margin-bottom:3px;font-weight:600}tr.show-cause-repeat .cause-repeat{display:block}.data-table .num{text-align:right}.mono{font:12px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}.nowrap{white-space:nowrap}.pre-wrap{white-space:pre-wrap}.muted{color:var(--m)}.risk-badge,.status-pill{display:inline-block;padding:2px 8px;font-size:11.5px;font-weight:700;white-space:nowrap}.risk-badge{border-radius:4px}.status-pill{border-radius:99px}.status-open{background:#fef3c7;color:#92400e}.status-closed{background:#dcfce7;color:#166534}.status-gap{background:#fee2e2;color:#991b1b}.empty-state{padding:28px 16px;text-align:center;color:var(--m)}.md-heading{margin:14px 0 6px;font-weight:700}.md-para{margin:0 0 8px}.md-list{margin:0 0 10px 18px;padding:0}.md-list li{margin-bottom:4px}.report-footer{padding:16px 28px 28px;border-top:1px solid var(--bd);display:flex;justify-content:space-between;font-size:12px;color:var(--m)}.is-hidden{display:none!important}@media print{body{background:#fff;font-size:10.5pt}.nav-bar,.filter-bar,.seg-group,.print-btn,.card-hint{display:none!important}.tab-panel{display:block!important;margin-bottom:18pt}.card{border:1px solid #cbd5e1;break-inside:avoid}.data-table thead{display:table-header-group}.data-table tr{break-inside:avoid}.data-table tbody.cause-group tr.sub-row .cause-repeat{display:block}.risk-badge,.status-pill,.mx-cell,.kpi-card{-webkit-print-color-adjust:exact;print-color-adjust:exact}.mx-grid{grid-template-columns:1fr 1fr!important}.mx-panel{display:block!important}}`;

const JS = (meta: string) => `(function(){var M=${meta},tab='summary',mf=null,qA=function(s){return[].slice.call(document.querySelectorAll(s))},id=function(s){return document.getElementById(s)},tabs=qA('.tab-btn'),panels=qA('.tab-panel'),sE=id('hw-search'),nE=id('hw-filter-node'),rE=id('hw-filter-risk'),oE=id('hw-filter-owner'),stE=id('hw-filter-status'),clr=id('hw-filter-clear'),cnt=id('hw-filter-count'),pill=id('hw-matrix-pill'),pTxt=id('hw-matrix-pill-text'),pClr=id('hw-matrix-pill-clear'),mxG=id('hw-mx-grid'),mx0=id('hw-mx-pre'),mx1=id('hw-mx-post'),segs=qA('[data-mx-mode]'),cells=qA('.mx-cell'),prn=id('hw-print-btn'),sG=qA('tbody.cause-group'),sR=qA('tr[data-row="scenario"]'),aR=qA('tr[data-row="action"]'),lR=qA('tr[data-row="lopa"]'),at=function(e,k){return e.getAttribute(k)||''},has=function(e,k,v){return at(e,k).split('|').indexOf(v)!==-1};function go(n){tab=n;tabs.forEach(function(b){var on=at(b,'data-tab')===n;b.classList.toggle('is-active',on);b.setAttribute('aria-selected',on?'true':'false')});panels.forEach(function(p){p.classList.toggle('is-active',at(p,'data-panel')===n)});run()}function sync(){cells.forEach(function(b){b.classList.toggle('is-selected',Boolean(mf&&at(b,'data-mx-stage')===mf.stage&&at(b,'data-mx-cell')===mf.cell))});if(mf){pTxt.textContent='Matrix: '+mf.label;pill.classList.remove('is-hidden')}else pill.classList.add('is-hidden')}function run(){var q=(sE.value||'').trim().toLowerCase(),nd=nE.value,rk=rE.value,ow=oE.value,st=stE.value,sN=0,cN=0,aN=0,lN=0,ca=mf&&mf.stage===M.postStageId&&M.postStageId!==M.preStageId?'data-post-cell':'data-pre-cell';sR.forEach(function(t){var ok=(!q||at(t,'data-search').indexOf(q)!==-1)&&(!nd||at(t,'data-node')===nd)&&(!rk||at(t,'data-pre-risk')===rk||at(t,'data-post-risk')===rk)&&(!ow||has(t,'data-owners',ow))&&(!st||has(t,'data-statuses',st))&&(!mf||at(t,ca)===mf.cell);t.classList.toggle('is-hidden',!ok);if(ok)sN++});sG.forEach(function(g){var rs=[].slice.call(g.querySelectorAll('tr[data-row="scenario"]')),vis=rs.filter(function(r){return!r.classList.contains('is-hidden')});if(vis.length)cN++;var firstVis=rs.length&&!rs[0].classList.contains('is-hidden');rs.forEach(function(r,idx){r.classList.toggle('show-cause-repeat',idx>0&&!firstVis)});if(rs.length&&firstVis){[].slice.call(rs[0].querySelectorAll('.cause-span')).forEach(function(td){td.rowSpan=Math.max(1,vis.length)})}});aR.forEach(function(t){var ok=(!q||at(t,'data-search').indexOf(q)!==-1)&&(!nd||has(t,'data-nodes',nd))&&(!rk||at(t,'data-risk')===rk)&&(!ow||at(t,'data-owner')===ow)&&(!st||at(t,'data-status')===st);t.classList.toggle('is-hidden',!ok);if(ok)aN++});lR.forEach(function(t){var ok=(!q||at(t,'data-search').indexOf(q)!==-1)&&(!nd||at(t,'data-node')===nd);t.classList.toggle('is-hidden',!ok);if(ok)lN++});cnt.textContent=tab==='hazop'?cN+' causes, '+sN+' consequences':tab==='actions'?aN+' / '+M.totalActions+' actions':tab==='lopa'?lN+' / '+M.totalLopa+' LOPA sheets':cN+' causes, '+sN+' consequences · '+aN+' actions'}tabs.forEach(function(b){b.addEventListener('click',function(){go(at(b,'data-tab'))})});segs.forEach(function(b){b.addEventListener('click',function(){var m=at(b,'data-mx-mode');segs.forEach(function(x){x.classList.toggle('is-active',x===b)});mxG.classList.toggle('is-side-by-side',m==='both');mx0.classList.toggle('is-hidden',m==='post');mx1.classList.toggle('is-hidden',m==='pre')})});cells.forEach(function(b){b.addEventListener('click',function(){var s=at(b,'data-mx-stage'),c=at(b,'data-mx-cell');if(mf&&mf.stage===s&&mf.cell===c)mf=null;else{mf={stage:s,cell:c,label:at(b,'data-mx-label')};go('hazop')}sync();run()})});pClr.addEventListener('click',function(){mf=null;sync();run()});[sE,nE,rE,oE,stE].forEach(function(e){e.addEventListener('input',run);e.addEventListener('change',run)});clr.addEventListener('click',function(){sE.value=nE.value=rE.value=oE.value=stE.value='';mf=null;sync();run()});if(prn)prn.addEventListener('click',function(){window.print()});run()})();`;

export function makeInteractiveHtmlReport(entries: Entries, studyTitle: string, today: string, extras: InteractiveHtmlExtras = {}): string {
  const study = read(entries, studyTitle, today);
  const { index, matrix, nodes, refs, items, words, report, sheets, causeSide } = study;
  const accent = hex(report.accent, '0f6cbd'), accentInk = textOn(accent);
  const preSt = matrix.stages[0], postSt = matrix.stages.length > 1 ? matrix.stages[matrix.stages.length - 1] : preSt;
  const preId = preSt?.id ?? 'before', postId = postSt?.id ?? preId, preLbl = preSt?.name ?? 'Pre-Mitigation', postLbl = postSt?.name ?? 'Post-Mitigation';
  const rankIdx = new Map(matrix.risks.map((r, i) => [r.id, i]));
  const hiMin = matrix.risks.length >= 4 ? matrix.risks.length - 2 : matrix.risks.length - 1;
  const isHi = (r?: RiskLevel) => Boolean(r && matrix.risks.length > 0 && (rankIdx.get(r.id) ?? -1) >= hiMin);

  const lopaByScenario = new Map<string, string[]>();
  sheets.forEach(({ sheet, verdict }, i) => { const f = sheet.values[KEY.from] ?? ''; if (!f) return; let l = lopaByScenario.get(f); if (!l) lopaByScenario.set(f, (l = [])); l.push(`LOPA ${i + 1}: ${shortAnswer(verdict)}`); });

  const allExtraCols = reportColumns(entries).filter((c) => !report.leftOutColumns.includes(c.id) && c.type !== 'risk' && c.id !== 'cause' && c.id !== 'consequence' && c.id !== 'safeguards' && c.id !== 'recommendations');
  const causeSideCols = allExtraCols.filter((c) => causeSide.has(c.id));
  const rightExtraCols = allExtraCols.filter((c) => !causeSide.has(c.id));
  const preMx = new Map<string, number>(), postMx = new Map<string, number>(), preBands = new Map<string, number>(), postBands = new Map<string, number>();
  const scenarioNode = new Map<string, { nodeId: string; nodeLabel: string }>(), scenBodies: string[] = [];
  let scenCount = 0, hiPre = 0, hiPost = 0, unPre = 0, unPost = 0;
  const itemLines = (sid: string, kind: ItemKind) => linkedItems(entries, index, sid, kind).map(({ item }) => `${items.get(item.id)?.ref ?? ''} ${item.text}`.trim()).join('\n');

  for (const { node, number, deviations } of nodes) {
    const nLbl = `${number}. ${node.text}`.trim();
    for (const { deviation, number: devNum, causes } of deviations) {
      const dLbl = `${number}.${devNum} ${deviation.text}`.trim();
      for (const causeRow of causes) {
        const n = causeRow.subs.length;
        const rs = n > 1 ? ` rowspan="${n}"` : '';
        const causeSideVals = causeSideCols.map((c) => columnText(c, causeRow.cause, causeRow.subs[0]!.scenario, causeSide));
        const groupRows: string[] = [];
        causeRow.subs.forEach((sub, k) => {
          const sc = sub.scenario;
          scenCount++;
          scenarioNode.set(sc.id, { nodeId: node.id, nodeLabel: nLbl });
          const pr = preSt ? ratingOf(matrix, sc, preSt.id) : { severities: {} }, po = postSt ? ratingOf(matrix, sc, postSt.id) : { severities: {} };
          const prW = pr.worst, prL = pr.likelihood, poW = po.worst, poL = po.likelihood;
          const prC = prW && prL ? `${prW.severity.code}|${prL.code}` : '', poC = poW && poL ? `${poW.severity.code}|${poL.code}` : '';
          if (prC) preMx.set(prC, (preMx.get(prC) ?? 0) + 1);
          if (poC) postMx.set(poC, (postMx.get(poC) ?? 0) + 1);
          if (isHi(prW?.risk)) hiPre++;
          if (isHi(poW?.risk)) hiPost++;
          const prN = prW?.risk.name ?? '', poN = poW?.risk.name ?? '';
          if (prN) preBands.set(prN, (preBands.get(prN) ?? 0) + 1); else unPre++;
          if (poN) postBands.set(poN, (postBands.get(poN) ?? 0) + 1); else unPost++;
          const prTxt = prW && prL ? `${prW.severity.code}${prL.code} ${prN}` : '', poTxt = poW && poL ? `${poW.severity.code}${poL.code} ${poN}` : '';
          const recs = linkedItems(entries, index, sc.id, 'recommendation');
          const owners = [...new Set(recs.map(({ item }) => readTrackingField(item.values, 'owner').trim()).filter(Boolean))];
          const statuses = [...new Set(recs.map(({ item }) => readTrackingField(item.values, 'status').trim() || 'Open'))];
          const sgT = itemLines(sc.id, 'safeguard'), recT = itemLines(sc.id, 'recommendation'), lopaT = (lopaByScenario.get(sc.id) ?? []).join('\n');
          const rightV = rightExtraCols.map((c) => columnText(c, causeRow.cause, sc, causeSide));
          const consTxt = lettered(sub.letter, sc.detail);
          const blob = `${sub.ref} ${causeRow.ref} ${nLbl} ${dLbl} ${causeRow.text} ${causeSideVals.join(' ')} ${consTxt} ${sgT} ${recT} ${lopaT} ${prTxt} ${poTxt} ${owners.join(' ')} ${rightV.join(' ')}`.toLowerCase();
          const mergedCells = k === 0
            ? `<td${rs} class="mono nowrap cause-span">${esc(causeRow.ref)}</td><td${rs} class="cause-span">${esc(nLbl)}</td><td${rs} class="cause-span">${esc(dLbl)}</td><td${rs} class="cause-span">${esc(causeRow.text)}</td>${causeSideVals.map((v) => `<td${rs} class="cause-span">${esc(v)}</td>`).join('')}`
            : '';
          const repeatBanner = k > 0 ? `<div class="cause-repeat" data-repeat-cause="1">${esc(`${causeRow.ref} — ${causeRow.text}`)}</div>` : '';
          groupRows.push(`<tr class="${k === 0 ? 'cause-first' : 'sub-row'}" data-row="scenario" data-cause="${esc(causeRow.cause.id)}" data-ref="${esc(sub.ref)}" data-node="${esc(node.id)}" data-pre-risk="${esc(prN.toLowerCase())}" data-post-risk="${esc(poN.toLowerCase())}" data-pre-cell="${esc(prC)}" data-post-cell="${esc(poC)}" data-owners="${esc(owners.map((o) => o.toLowerCase()).join('|'))}" data-statuses="${esc(statuses.map((s) => s.toLowerCase()).join('|'))}" data-search="${esc(blob)}">${mergedCells}<td>${repeatBanner}${esc(consTxt)}</td><td>${badge(prTxt, prW?.risk.color ?? '')}</td><td class="pre-wrap">${esc(sgT)}</td><td>${badge(poTxt, poW?.risk.color ?? '')}</td><td class="pre-wrap">${esc(recT)}</td><td class="pre-wrap">${esc(lopaT)}</td>${tds(rightV)}</tr>`);
        });
        scenBodies.push(`<tbody class="cause-group" data-cause="${esc(causeRow.cause.id)}">${groupRows.join('')}</tbody>`);
      }
    }
  }

  const actRows: string[] = [], priSet = new Set<string>(matrix.risks.map((r) => r.name)), ownSet = new Set<string>(), stSet = new Set<string>();
  let actCount = 0, openRecs = 0;
  for (const { ref, item, causes } of items.values()) {
    if (!ref.startsWith('R')) continue;
    actCount++;
    const owner = readTrackingField(item.values, 'owner').trim(), status = readTrackingField(item.values, 'status').trim() || 'Open';
    const due = readTrackingField(item.values, 'dueDate').trim(), cDate = readTrackingField(item.values, 'closureDate').trim(), cNotes = readTrackingField(item.values, 'closureNotes').trim();
    const wPre = worstRisk(matrix, rankIdx, entries, causes, preId), wPost = worstRisk(matrix, rankIdx, entries, causes, postId);
    const pri = (item.values.priority ?? item.values['rec.priority'] ?? item.values['col.priority'] ?? '').trim() || wPre?.name || '';
    if (pri) priSet.add(pri); if (owner) ownSet.add(owner); if (status) stSet.add(status);
    const cRefs: string[] = [], nIds = new Set<string>(), nNames = new Set<string>(), lSet = new Set<string>();
    for (const cid of causes) {
      const r = refs.get(cid); if (r) cRefs.push(r);
      const ni = scenarioNode.get(cid); if (ni) { nIds.add(ni.nodeId); if (ni.nodeLabel) nNames.add(ni.nodeLabel); }
      const ln = lopaByScenario.get(cid); if (ln) for (const x of ln) lSet.add(x);
    }
    const cStr = cRefs.join(', '), nStr = [...nNames].join('; '), lStr = [...lSet].join('\n'), isOpen = !CLOSED.has(status.toLowerCase());
    if (isOpen) openRecs++;
    actRows.push(`<tr data-row="action" data-nodes="${esc([...nIds].join('|'))}" data-risk="${esc([pri, wPre?.name ?? '', wPost?.name ?? ''].map((x) => x.toLowerCase()).join('|'))}" data-owner="${esc(owner.toLowerCase())}" data-status="${esc(status.toLowerCase())}" data-search="${esc(`${ref} ${item.text} ${pri} ${owner} ${status} ${due} ${cDate} ${cNotes} ${cStr} ${nStr} ${lStr}`.toLowerCase())}"><td class="mono nowrap"><strong>${esc(ref)}</strong></td><td>${esc(item.text)}</td><td>${wPre ? badge(pri || wPre.name, wPre.color) : esc(pri || '—')}</td><td>${esc(owner || '—')}</td><td><span class="status-pill ${isOpen ? 'status-open' : 'status-closed'}">${esc(status)}</span></td><td class="mono nowrap">${esc(due || '—')}</td><td class="mono nowrap">${esc(cDate || '—')}</td><td class="pre-wrap">${esc(cNotes)}</td><td class="mono">${esc(cStr)}</td><td>${esc(nStr)}</td><td class="pre-wrap">${esc(lStr)}</td></tr>`);
  }

  const lopaSetup = lopaOf(entries), sevMap = new Map(matrix.severities.map((s) => [s.id, s])), lopaRows: string[] = [];
  let lopaGaps = 0;
  sheets.forEach(({ sheet, input, verdict, independenceWarnings }, i) => {
    if (verdict.state === 'short') lopaGaps++;
    const from = causeOf(entries, sheet), lRef = from?.cause ? (refs.get(from.cause.id) ?? '') : '', ni = from?.cause ? scenarioNode.get(from.cause.id) : undefined;
    const sev = sevMap.get(sheet.values[KEY.severity] ?? ''), sum = sumOf(input, lopaSetup);
    const layers = rowsOf(index, sheet.id, 'layer').map((l) => { const g = layerInput(l, lopaSetup); if (notCounted(g, lopaSetup)) return ''; const pfd = asChance(g.pfd); return pfd === null ? l.text : `${l.text} (${lopaSetup.numbers === 'factor' ? `RRF ${times(1 / pfd)}` : `PFD ${formatNumber(pfd, lopaSetup.looks)}`})`; }).filter(Boolean).join('\n');
    const vt =
      verdict.state === 'met'
        ? 'Target met'
        : verdict.state === 'check'
          ? 'Check independence'
          : verdict.state === 'short'
            ? `Short by ${times(verdict.factor)}`
            : `Incomplete: ${verdict.reason}`;
    const sil = verdict.state === 'short' ? silFor(verdict.factor) : '—', vc = verdict.state === 'met' ? 'status-closed' : verdict.state === 'short' ? 'status-gap' : 'status-open', ev = sheet.values[KEY.event] ?? '';
    const notes = [
      ...(verdict.state === 'incomplete' ? [] : verdict.warnings),
      ...independenceWarnings.map((w) =>
        w.resolved ? `Independence justified (${w.tagOrFamily}): ${formatIndependenceJustification(w)}` : w.message,
      ),
    ].join('\n');
    lopaRows.push(`<tr data-row="lopa" data-node="${esc(ni?.nodeId ?? '')}" data-status="${esc(verdict.state)}" data-search="${esc(`LOPA ${i + 1} ${sheet.text} ${lRef} ${ni?.nodeLabel ?? ''} ${sheet.detail} ${ev} ${layers} ${vt} ${sil} ${notes}`.toLowerCase())}"><td class="mono nowrap">LOPA ${i + 1}</td><td><strong>${esc(sheet.text || `LOPA ${i + 1}`)}</strong></td><td class="mono nowrap">${esc(lRef || '—')}</td><td>${esc(sheet.detail)}</td><td class="nowrap">${esc(sev ? `${sev.code} ${sev.name}` : '—')}</td><td>${esc(ev)}</td><td class="mono nowrap">${esc(fmtVal(sum.frequency, lopaSetup))}</td><td class="mono nowrap">${esc(fmtVal(input.target, lopaSetup))}</td><td class="pre-wrap">${esc(layers)}</td><td class="mono nowrap">${esc(fmtVal(verdict.state === 'incomplete' ? null : verdict.mitigated, lopaSetup))}</td><td><span class="status-pill ${vc}">${esc(vt)}</span></td><td class="nowrap">${esc(sil)}</td><td class="pre-wrap">${esc(notes || '—')}</td></tr>`);
  });

  const fmtAns = (q: ChecklistQuestion) => {
    const r = q.answer.trim(), l = r.toLowerCase();
    if (q.type === 'yes-no-na' && (l === 'yes' || l === 'no' || l === 'na' || l === 'n/a')) return l === 'yes' ? 'Yes' : l === 'no' ? 'No' : 'N/A';
    if (q.type === 'pass-fail' && (l === 'pass' || l === 'fail' || l === 'na' || l === 'n/a')) return l === 'pass' ? 'Pass' : l === 'fail' ? 'Fail' : 'N/A';
    return r;
  };

  const checklists: ChecklistsData['checklists'] = entries.has(CHECKLISTS_ID) ? checklistsOf(entries).checklists : [];
  const checklistsHtml = checklists.map((cl) => {
    const c = { compliant: 0, gap: 0, na: 0, unanswered: 0 };
    for (const q of cl.questions) c[q.status]++;
    const rowsHtml = cl.questions.map((q) => {
      const sc = q.status === 'compliant' ? 'status-closed' : q.status === 'gap' ? 'status-gap' : 'status-open';
      const ev = [q.evidence.trim() && `Evidence: ${q.evidence.trim()}`, q.notes.trim() && (q.evidence.trim() ? `Notes: ${q.notes.trim()}` : q.notes.trim()), q.recommendationText?.trim() && `Rec: ${q.recommendationText.trim()}`].filter(Boolean).join('\n');
      return `<tr><td><strong>${esc(q.section)}</strong></td><td>${esc(q.prompt)}</td><td class="nowrap">${esc(fmtAns(q) || '—')}</td><td><span class="status-pill ${sc}">${esc(QUESTION_STATUS_LABELS[q.status])}</span></td><td class="pre-wrap">${esc(ev || '—')}</td><td class="nowrap">${esc(q.priority ? QUESTION_PRIORITY_LABELS[q.priority] : '—')}</td></tr>`;
    }).join('');
    return `<div class="card"><div class="card-head"><div><h2 class="card-title">${esc(cl.standard ? `${cl.title} (${cl.standard})` : cl.title)}</h2>${cl.description.trim() ? `<div class="card-hint">${esc(cl.description.trim())}</div>` : ''}<div class="card-hint">Total: ${cl.questions.length} · Compliant: ${c.compliant} · Gaps: ${c.gap} · N/A: ${c.na} · Unanswered: ${c.unanswered}</div></div></div>${cl.questions.length ? `<div class="table-wrap"><table class="data-table"><thead><tr>${ths(['Section', 'Question', 'Answer', 'Status', 'Evidence / Notes', 'Priority'])}</tr></thead><tbody>${rowsHtml}</tbody></table></div>` : '<div class="empty-state">No questions recorded in this checklist.</div>'}</div>`;
  }).join('');

  const diagrams: BowtieDiagram[] = bowtiesOf(entries).diagrams;
  const bowtiesHtml = diagrams.map((d) => {
    const sideHtml = (head: string[], itemsList: { title: string; meta: string; riskColor?: string; barriers: BowtieDiagram['threats'][number]['barriers'] }[], emptyMsg: string, noBarMsg: string) => {
      if (!itemsList.length) return `<p class="muted">${esc(emptyMsg)}</p>`;
      const rs: string[] = [];
      for (const it of itemsList) {
        const metaCell = it.riskColor && it.meta ? badge(it.meta, it.riskColor) : esc(it.meta || '—');
        if (!it.barriers.length) {
          rs.push(`<tr><td><strong>${esc(it.title)}</strong></td><td>${metaCell}</td><td class="muted">${esc(noBarMsg)}</td><td>—</td><td>—</td><td>—</td></tr>`);
        } else {
          it.barriers.forEach((b, bi) => {
            const ef = EFFECTIVENESS_COLORS[b.effectiveness];
            const bMeta = [b.owner.trim() && `Owner: ${b.owner.trim()}`, b.pfd?.trim() && `PFD: ${b.pfd.trim()}`].filter(Boolean).join(' · ');
            const deg = b.degradationFactors.map((df) => (df.controls.length ? `• ${df.factor}\n  Controls: ${df.controls.join('; ')}` : `• ${df.factor}`)).join('\n');
            rs.push(`<tr><td>${bi === 0 ? `<strong>${esc(it.title)}</strong>` : `<span class="muted">${esc(it.title)}</span>`}</td><td>${bi === 0 ? metaCell : ''}</td><td><strong>${esc(b.title || 'Barrier')}</strong>${bMeta ? `<div class="muted">${esc(bMeta)}</div>` : ''}</td><td>${esc(BARRIER_TYPE_LABELS[b.barrierType])}</td><td><span class="status-pill" style="background:${esc(ef.tint)};color:${esc(ef.ink)}">${esc(EFFECTIVENESS_LABELS[b.effectiveness])}</span></td><td class="pre-wrap">${esc(deg || '—')}</td></tr>`);
          });
        }
      }
      return `<div class="table-wrap"><table class="data-table"><thead><tr>${ths(head)}</tr></thead><tbody>${rs.join('')}</tbody></table></div>`;
    };
    return `<div class="card"><div class="card-head"><h2 class="card-title">${esc(d.name || 'Untitled Bowtie')}</h2></div><div class="table-wrap" style="margin-bottom:12px"><table class="data-table"><thead><tr>${ths(['Bowtie Element', 'Definition'])}</tr></thead><tbody><tr><td><span class="status-pill status-open">Hazard</span></td><td><strong>${esc(d.hazard.title || 'Process Hazard')}</strong>${d.hazard.description.trim() ? `<div class="muted">${esc(d.hazard.description.trim())}</div>` : ''}</td></tr><tr><td><span class="status-pill status-gap">Top Event</span></td><td><strong>${esc(d.topEvent.title || 'Top Event')}</strong>${d.topEvent.description.trim() ? `<div class="muted">${esc(d.topEvent.description.trim())}</div>` : ''}</td></tr></tbody></table></div><h3 class="md-heading">Threats &amp; Preventive Barriers</h3>${sideHtml(['Threat', 'Frequency', 'Preventive Barrier', 'Type', 'Effectiveness', 'Degradation Factors & Controls'], d.threats.map((t) => ({ title: t.title, meta: t.frequency ?? '', barriers: t.barriers })), 'No threats recorded for this Bowtie diagram.', 'No preventive barriers')}<h3 class="md-heading">Consequences &amp; Mitigative Barriers</h3>${sideHtml(['Consequence', 'Severity', 'Mitigative Barrier', 'Type', 'Effectiveness', 'Degradation Factors & Controls'], d.consequences.map((c) => ({ title: c.title, meta: c.severity ?? '', riskColor: c.riskColor, barriers: c.barriers })), 'No consequences recorded for this Bowtie diagram.', 'No mitigative barriers')}</div>`;
  }).join('');

  const assessments: RiskAssessment[] = methodologiesOf(entries).assessments;
  const methodologiesHtml = assessments.map((a) => {
    const cols = a.schema.columns;
    const mLbl = METHOD_CODE_LABELS[a.schema.code] ?? a.schema.code;
    if (!cols.length) return `<div class="card"><div class="card-head"><h2 class="card-title">${esc(`${a.title} (${mLbl})`)}</h2></div><div class="empty-state">No columns defined for this assessment.</div></div>`;
    const rs: string[] = [];
    for (const g of a.groups) {
      rs.push(`<tr><td colspan="${cols.length}" style="background:var(--s2);font-weight:700">${esc(g.description.trim() ? `${g.name} — ${g.description.trim()}` : g.name)}</td></tr>`);
      if (!g.rows.length) { rs.push(`<tr><td colspan="${cols.length}" class="muted">No items recorded.</td></tr>`); continue; }
      for (const row of g.rows) {
        const tdsHtml = cols.map((col) => {
          if (col.type === 'risk') {
            const r = ratingOf(matrix, { values: row.riskValues }, resolveRiskStage(matrix, col).id), { worst, likelihood } = r;
            if (!worst || !likelihood) return '<td><span class="muted">—</span></td>';
            const t = matrix.categories.length < 2 ? `${worst.severity.code}${likelihood.code} ${worst.risk.name}` : matrix.categories.flatMap((c) => { const s = r.severities[c.id], rk = s && rankAt(matrix, likelihood.id, s.id); return rk ? [`${c.name}: ${s.code}${likelihood.code} ${rk.name}`] : []; }).join('\n');
            return `<td>${badge(t, worst.risk.color)}</td>`;
          }
          if (col.type === 'rpn') {
            const rpn = computeRpn(a.schema, row);
            if (rpn === null) return '<td><span class="muted">—</span></td>';
            const b = rpnBand(rpn);
            const cls = b === 'critical' || b === 'high' ? 'status-gap' : b === 'medium' ? 'status-open' : 'status-closed';
            return `<td><span class="status-pill ${cls}">${esc(String(rpn))}</span></td>`;
          }
          return `<td class="pre-wrap">${esc(cellDisplayText(a.schema, col, row, matrix) || '—')}</td>`;
        }).join('');
        rs.push(`<tr>${tdsHtml}</tr>`);
      }
    }
    return `<div class="card"><div class="card-head"><div><h2 class="card-title">${esc(`${a.title} (${mLbl})`)}</h2>${a.schema.description.trim() ? `<div class="card-hint">${esc(a.schema.description.trim())}</div>` : ''}</div></div><div class="table-wrap"><table class="data-table"><thead><tr>${ths(cols.map((c) => c.name))}</tr></thead><tbody>${rs.join('')}</tbody></table></div></div>`;
  }).join('');

  const apps: { id: string; title: string; html: string }[] = [];
  if (extras.attendanceMarkdown?.trim()) apps.push({ id: 'appendix-attendance', title: 'Attendance & Team Sign-In', html: renderMd(extras.attendanceMarkdown) });
  if (extras.parkingLotMarkdown?.trim()) apps.push({ id: 'appendix-parking-lot', title: 'PSI & Parking Lot', html: renderMd(extras.parkingLotMarkdown) });
  if (extras.sceRows?.length) apps.push({ id: 'appendix-sce', title: 'Safety-Critical Elements (SCE)', html: renderObjTable(extras.sceRows, ['tag', 'name', 'criticality', 'performanceStandard', 'linkedSafeguard', 'notes']) });
  if (extras.mocRows?.length) apps.push({ id: 'appendix-moc', title: 'Management of Change (MOC)', html: renderObjTable(extras.mocRows, ['mocNumber', 'title', 'status', 'owner', 'linkedRef', 'notes']) });
  const prior = report.sections.find((s) => s.kind === 'prior'), priorHtml = prior?.on === false ? '' : blocksHtml(priorBlocks(study));
  if (priorHtml) apps.push({ id: 'appendix-prior', title: prior?.title || 'Prior Recommendations and Incidents', html: priorHtml });
  extras.extraAppendices?.forEach((ex, i) => apps.push({ id: `appendix-extra-${i + 1}`, title: ex.title || `Appendix ${i + 1}`, html: renderMd(ex.content) }));

  const changes = report.sections.find((s) => s.kind === 'changes'), changesHtml = changes?.on === false ? '' : blocksHtml(changesBlocks(study, changes?.depth ?? 'full'));

  const metaFacts = ([['Client', words.client ?? ''], ['Site / Unit', words.site ?? ''], ['Project No.', words.project ?? ''], ['Revision', words.revision ?? ''], ['Date', words.date ?? today], ['Facilitator', words.facilitator ?? ''], ['Scribe', words.scribe ?? '']] as [string, string][]).filter(([, v]) => v.trim());
  const title = words.title || studyTitle || 'HAZOP / LOPA Study Report';
  const tabBtn = (id: string, lbl: string, n?: number, on = false) => `<button type="button" class="tab-btn${on ? ' is-active' : ''}" role="tab" aria-selected="${on}" data-tab="${id}">${lbl}${n !== undefined ? `<span class="tab-count">${n}</span>` : ''}</button>`;
  const sel = (id: string, aria: string, all: string, opts: [string, string][]) => `<select id="${id}" aria-label="${aria}"><option value="">${all}</option>${opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`;
  const kpi = (lbl: string, v: number, sub: string, cls = '') => `<div class="kpi-card${cls}"><div class="kpi-label">${lbl}</div><div class="kpi-value">${v}</div><div class="kpi-sub">${sub}</div></div>`;
  const panelTbl = (panel: string, h2: string, tblId: string, cols: string[], rows: string[], empty: string, rawBodies = false) =>
    `<section class="tab-panel" data-panel="${panel}"><div class="card"><div class="card-head"><h2 class="card-title">${h2}</h2></div>${rows.length ? `<div class="table-wrap"><table class="data-table" id="${tblId}"><thead><tr>${ths(cols)}</tr></thead>${rawBodies ? rows.join('') : `<tbody>${rows.join('')}</tbody>`}</table></div>` : `<div class="empty-state">${empty}</div>`}</div></section>`;

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>${esc(title)} — Interactive Report</title><style>${CSS(accent, accentInk)}</style></head><body>` +
    `<header class="report-header"><div class="report-header-inner"><div class="report-kicker">Process Hazard Analysis — Interactive Client Report</div><h1 class="report-title">${esc(title)}</h1>${words.subtitle ? `<p class="report-subtitle">${esc(words.subtitle)}</p>` : ''}${metaFacts.length ? `<div class="meta-strip">${metaFacts.map(([k, v]) => `<span class="meta-item"><strong>${esc(k)}:</strong>${esc(v)}</span>`).join('')}</div>` : ''}</div></header>` +
    `<nav class="nav-bar" aria-label="Report sections"><div class="nav-inner"><div class="tabs" role="tablist">${tabBtn('summary', 'Executive Summary', undefined, true)}${tabBtn('hazop', 'HAZOP Scenarios', scenCount)}${tabBtn('actions', 'Action Register', actCount)}${tabBtn('lopa', 'LOPA Summary', sheets.length)}${changesHtml ? tabBtn('changes', 'Changes') : ''}${checklists.length ? tabBtn('checklists', 'Checklists', checklists.length) : ''}${diagrams.length ? tabBtn('bowties', 'Bowties', diagrams.length) : ''}${assessments.length ? tabBtn('methodologies', 'Methodologies', assessments.length) : ''}${apps.length ? tabBtn('appendices', 'Appendices', apps.length) : ''}</div><button type="button" class="print-btn" id="hw-print-btn">Print / Save PDF</button></div></nav>` +
    `<main class="main"><div class="filter-bar" id="hw-filter-bar"><input type="search" id="hw-search" placeholder="Search scenarios, causes, recommendations, LOPA..." aria-label="Search report"/>` +
    sel('hw-filter-node', 'Filter by node', 'All Nodes', nodes.map(({ node, number }) => [node.id, `${number}. ${node.text}`.trim()])) +
    sel('hw-filter-risk', 'Filter by priority or risk band', 'All Risk Bands / Priorities', [...priSet].map((r) => [r.toLowerCase(), r])) +
    sel('hw-filter-owner', 'Filter by owner', 'All Owners', [...ownSet].sort((a, b) => a.localeCompare(b)).map((o) => [o.toLowerCase(), o])) +
    sel('hw-filter-status', 'Filter by status', 'All Statuses', [...stSet].sort((a, b) => a.localeCompare(b)).map((s) => [s.toLowerCase(), s])) +
    `<span id="hw-matrix-pill" class="active-matrix-pill is-hidden"><span id="hw-matrix-pill-text"></span><button type="button" id="hw-matrix-pill-clear" aria-label="Clear matrix cell filter">✕</button></span><button type="button" class="filter-clear" id="hw-filter-clear">Reset Filters</button><span class="filter-count" id="hw-filter-count"></span></div>` +
    `<section class="tab-panel is-active" data-panel="summary"><div class="kpi-grid">${kpi('Nodes', nodes.length, 'Process nodes in scope')}${kpi('Causes / Consequences', study.causeCount, studyCountLabel(study))}${kpi('High-Risk Findings', hiPre, `${hiPost} remaining post-mitigation`, hiPost > 0 ? ' is-danger' : ' is-ok')}${kpi('Open Recommendations', openRecs, `of ${actCount} total actions`, openRecs > 0 ? ' is-warn' : ' is-ok')}${kpi('LOPA Gaps', lopaGaps, `of ${sheets.length} LOPA sheet${sheets.length === 1 ? '' : 's'}`, lopaGaps > 0 ? ' is-danger' : ' is-ok')}</div>` +
    `<div class="card"><div class="card-head"><div><h2 class="card-title">Risk Matrix Heatmap (Pre- vs. Post-Mitigation)</h2><div class="card-hint">Click any cell to filter the HAZOP Scenarios table by that severity &amp; frequency.</div></div><div class="seg-group" role="group" aria-label="Risk matrix display mode"><button type="button" class="seg-btn is-active" data-mx-mode="pre">Pre-Mitigation</button><button type="button" class="seg-btn" data-mx-mode="post">Post-Mitigation</button><button type="button" class="seg-btn" data-mx-mode="both">Side-by-Side</button></div></div><div class="mx-grid" id="hw-mx-grid"><div id="hw-mx-pre">${matrixHtml(matrix, preId, preLbl, preMx)}</div><div id="hw-mx-post" class="is-hidden">${matrixHtml(matrix, postId, postLbl, postMx)}</div></div></div>` +
    `<div class="card"><div class="card-head"><h2 class="card-title">Scenario Distribution by Risk Band</h2></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Risk Band</th><th class="num">${esc(preLbl)}</th><th class="num">${esc(postLbl)}</th><th>Required Action</th></tr></thead><tbody>${[...matrix.risks].reverse().map((r) => `<tr><td>${badge(r.name, r.color)}</td><td class="num">${preBands.get(r.name) ?? 0}</td><td class="num">${postBands.get(r.name) ?? 0}</td><td>${esc(r.action)}</td></tr>`).join('')}<tr><td class="muted">Not rated</td><td class="num">${unPre}</td><td class="num">${unPost}</td><td class="muted">—</td></tr></tbody></table></div></div></section>` +
    panelTbl('hazop', 'HAZOP Scenarios', 'hw-scenarios-table', ['No.', 'Node', 'Deviation', 'Cause', ...causeSideCols.map((c) => c.name), 'Consequence', preLbl, 'Safeguards', postLbl, 'Recommendations', 'LOPA Notes', ...rightExtraCols.map((c) => c.name)], scenBodies, 'No HAZOP scenarios recorded.', true) +
    panelTbl('actions', 'Action Register', 'hw-actions-table', ['Ref', 'Recommendation', 'Priority', 'Owner', 'Status', 'Due Date', 'Closure Date', 'Closure Notes', 'Linked Causes', 'Nodes', 'LOPA Status'], actRows, 'No recommendations recorded.') +
    panelTbl('lopa', 'LOPA Summary', 'hw-lopa-table', ['Sheet', 'Title', 'Cause Ref', 'Consequence', 'Severity', 'Initiating Event', 'Frequency', 'Target', 'Counted Layers', 'Mitigated', 'Verdict', 'SIL Band', 'Warnings / Notes'], lopaRows, 'No LOPA sheets recorded in this study.') +
    `${changesHtml ? `<section class="tab-panel" data-panel="changes"><div class="card"><div class="card-head"><h2 class="card-title">${esc(changes?.title || 'Changes since last study')}</h2></div>${changesHtml}</div></section>` : ''}` +
    `${checklists.length ? `<section class="tab-panel" data-panel="checklists">${checklistsHtml}</section>` : ''}` +
    `${diagrams.length ? `<section class="tab-panel" data-panel="bowties">${bowtiesHtml}</section>` : ''}` +
    `${assessments.length ? `<section class="tab-panel" data-panel="methodologies">${methodologiesHtml}</section>` : ''}` +
    `${apps.length ? `<section class="tab-panel" data-panel="appendices">${apps.map((s) => `<div class="card" id="${esc(s.id)}"><div class="card-head"><h2 class="card-title">${esc(s.title)}</h2></div>${s.html}</div>`).join('')}</section>` : ''}</main>` +
    `<footer class="report-footer"><span>Generated with Hazwright</span><span>${esc(words.date || today)}${words.revision ? ` · Rev ${esc(words.revision)}` : ''}</span></footer><script>${JS(safeJson({ preStageId: preId, postStageId: postId, totalCauses: study.causeCount, totalScenarios: scenCount, totalActions: actCount, totalLopa: sheets.length }))}</script></body></html>`;
}
