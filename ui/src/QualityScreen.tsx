import {useMemo,useState} from 'react';
import {causeCountLabel,type Entries,type Index} from './model';
import {
auditStudy,CATEGORY_LABELS,CATEGORY_ORDER,DEVIATION_STATUS_LABELS,DEVIATION_STATUS_OPTIONS,
deviationOverviews,deviationStatusOf,filterFindings,ruleSummaryCounts,SEVERITY_LABELS,SEVERITY_ORDER,
type DeviationStatus,type FindingCategory,type FindingRule,type FindingSeverity,type JumpTarget,type QualityAudit,
} from './quality';
import {Button} from './ui';
import './quality.scss';
export type QualityScreenProps={
entries:Entries;index:Index;audit?:QualityAudit;
onJump:(target:JumpTarget)=>void;
onSetDeviationStatus:(deviationId:string,status:DeviationStatus)=>void;
};
const SEVS:[FindingSeverity,string,string,string][]=[
['error','Errors','Must resolve','is-error'],
['warning','Warnings','Review recommended','is-warning'],
['info','Info','Open items','is-info'],
];
const StatusSel=(p:{id?:string;label:string;v:DeviationStatus;set:(s:DeviationStatus)=>void})=>(
<select id={p.id} aria-label={p.label} value={p.v} onChange={(e)=>p.set(e.target.value as DeviationStatus)}>
{DEVIATION_STATUS_OPTIONS.map((o)=><option key={o||'open'} value={o}>{DEVIATION_STATUS_LABELS[o]}</option>)}
</select>
);
const card=(l:string,v:string|number,m:string)=><><span className="label">{l}</span><span className="value">{v}</span><span className="meta">{m}</span></>;
export function QualityScreen({entries,index,audit:auditProp,onJump,onSetDeviationStatus:setDev}:QualityScreenProps){
const [flt,setFlt]=useState<{sev:FindingSeverity|'all';cat:FindingCategory|'all';rule:FindingRule|'all';q:string}>({sev:'all',cat:'all',rule:'all',q:''});
const audit=useMemo(()=>auditProp??auditStudy(entries,index),[auditProp,entries,index]);
const devs=useMemo(()=>deviationOverviews(index,entries),[index,entries]);
const ruleCounts=useMemo(()=>ruleSummaryCounts(audit.findings),[audit.findings]);
const vis=useMemo(()=>filterFindings(audit.findings,{severity:flt.sev,category:flt.cat,rule:flt.rule,query:flt.q}),[audit.findings,flt]);
const hasF=flt.sev!=='all'||flt.cat!=='all'||flt.rule!=='all'||flt.q.trim().length>0;
const reset=()=>setFlt({sev:'all',cat:'all',rule:'all',q:''});
const {counts:c,health:h}=audit;
const tone=c.error>0?'is-error':c.warning>0?'is-warn':'is-healthy';
const done=h.deviationsWithCauses+h.deviationsResolved,empty=devs.filter((d)=>!d.causeCount);
const stats:[string,string,string,boolean][]=[
['Deviations',`${done}/${h.deviations}`,h.deviationsResolved>0?`${h.deviationsResolved} marked`:`${h.deviationsEmpty} empty`,h.deviations>0&&!h.deviationsEmpty],
['Consequences rated',`${h.consequencesFullyRated}/${h.consequences}`,causeCountLabel(h.causes,h.consequences),h.consequences>0&&h.consequencesFullyRated===h.consequences],
['LOPA met',`${h.lopaMet}/${h.lopaSheets}`,`${h.lopaShort} short · ${h.lopaIncomplete} incomplete`,h.lopaSheets>0&&h.lopaMet===h.lopaSheets],
];
return (
<main className="quality-screen" aria-label="Study quality checker">
<div className="quality-inner">
<header className="quality-head">
<div><h1>Study quality</h1><p>Checks unrated causes, missing safeguards, orphan recommendations, revalidation review status, and HAZOP↔LOPA / IPL rules.</p></div>
<div className={`quality-health ${tone}`} role="status" aria-live="polite"><span>{c.total===0?'No issues found':`${c.total} open ${c.total===1?'check':'checks'}`}</span></div>
</header>
{ruleCounts.length>0&&(
<section className="quality-filters" aria-label="Counts by rule">
<div className="quality-filter-group" role="group" aria-label="Filter by rule">
{ruleCounts.map((rc)=>(
<button key={rc.rule} type="button" className="quality-filter-pill" aria-pressed={flt.rule===rc.rule} onClick={()=>setFlt((p)=>({...p,rule:p.rule===rc.rule?'all':rc.rule}))}>
<span className={`quality-badge sev-${rc.severity}`}>{SEVERITY_LABELS[rc.severity]}</span>{' '}{rc.label}
</button>
))}
</div>
</section>
)}
<section className="quality-summary" aria-label="Quality summary">
{SEVS.map(([s,l,m,cls])=><button key={s} type="button" className={`quality-stat${c[s]>0?` ${cls}`:''}`} aria-pressed={flt.sev===s} onClick={()=>setFlt((p)=>({...p,sev:p.sev===s?'all':s}))}>{card(l,c[s],m)}</button>)}
{stats.map(([l,v,m,ok])=><div key={l} className={`quality-stat${ok?' is-healthy':''}`}>{card(l,v,m)}</div>)}
</section>
<section className="quality-filters" aria-label="Filter findings">
<div className="quality-filter-group" role="group" aria-label="Filter by severity">
{(['all',...SEVERITY_ORDER] as const).map((s)=><button key={s} type="button" className="quality-filter-pill" aria-pressed={flt.sev===s} onClick={()=>setFlt((p)=>({...p,sev:s}))}>{s==='all'?`All (${c.total})`:`${SEVERITY_LABELS[s]} (${c[s]})`}</button>)}
</div>
<select className="quality-category-select" aria-label="Filter by category" value={flt.cat} onChange={(e)=>setFlt((p)=>({...p,cat:e.target.value as FindingCategory|'all'}))}>
<option value="all">All categories ({c.total})</option>
{CATEGORY_ORDER.map((k)=><option key={k} value={k}>{CATEGORY_LABELS[k]} ({c.byCategory[k]})</option>)}
</select>
<input type="search" className="quality-search" aria-label="Search findings" placeholder="Search findings, nodes, deviations, safeguards, recommendations, layers…" value={flt.q} onChange={(e)=>setFlt((p)=>({...p,q:e.target.value}))}/>
{hasF&&<Button kind="subtle" onClick={reset}>Reset filters</Button>}
</section>
<section aria-labelledby="quality-findings-title">
<div className="quality-findings-head"><h2 id="quality-findings-title">Findings</h2><span>Showing {vis.length} of {c.total}</span></div>
{!vis.length?(
<div className="quality-empty" role="status">
<h3>{!c.total?'No quality issues found':'No findings match these filters'}</h3>
<p>{!c.total?(!h.deviations&&!h.lopaSheets?'Add nodes, deviations, causes, or LOPA sheets to run completeness and consistency checks.':'Every deviation, cause, safeguard, recommendation, risk rating, and LOPA/IPL check passed.'):'Try clearing your search or widening the severity and category filters.'}</p>
{hasF&&<Button onClick={reset}>Clear filters</Button>}
</div>
):(
<ul className="quality-findings">
{vis.map((f)=>{
const dId=f.rule==='empty-deviation'?f.target.deviationId:undefined,dev=dId?entries.get(dId):undefined;
return (
<li key={f.id} className={`quality-finding sev-${f.severity}`}>
<button type="button" className="quality-finding-main" onClick={()=>onJump(f.target)}>
<div className="quality-finding-top">
<span className={`quality-badge sev-${f.severity}`}>{SEVERITY_LABELS[f.severity]}</span>
<span className="quality-badge cat">{CATEGORY_LABELS[f.category]}</span>
<span className="quality-finding-location">{f.location}</span>
<span className="quality-finding-jump">{f.target.view==='lopa'?'Open LOPA →':'Open HAZOP →'}</span>
</div>
<span className="quality-finding-title">{f.title}</span>
<span className="quality-finding-detail">{f.detail}</span>
</button>
{dId&&<div className="quality-finding-actions"><label htmlFor={`status-${f.id}`}>Status</label><StatusSel id={`status-${f.id}`} label={`Status for ${f.location}`} v={dev?deviationStatusOf(dev):''} set={(s)=>setDev(dId,s)}/></div>}
</li>
);
})}
</ul>
)}
</section>
{devs.length>0&&(
<details className="quality-deviations" open={empty.length>0&&c.total===empty.length}>
<summary><strong>Deviation status</strong><span>{done}/{devs.length} addressed ({empty.length} empty)</span></summary>
<div className="quality-deviations-body">
<table className="quality-deviations-table">
<thead><tr>{['Node','Deviation','Causes & consequences','Status'].map((x)=><th key={x} scope="col">{x}</th>)}</tr></thead>
<tbody>
{devs.map((d)=>(
<tr key={d.deviationId}>
<td>{d.nodeName}</td>
<td><button type="button" className="quality-dev-link" onClick={()=>onJump({view:'hazop',nodeId:d.nodeId,deviationId:d.deviationId})}>{d.deviationName}</button></td>
<td className="quality-dev-count">{d.causeCount>0?causeCountLabel(d.causeCount,d.consequenceCount):'0'}</td>
<td>{d.causeCount>0?<span className="quality-badge cat">Has causes</span>:<StatusSel label={`Status for ${d.nodeName} · ${d.deviationName}`} v={d.status} set={(s)=>setDev(d.deviationId,s)}/>}</td>
</tr>
))}
</tbody>
</table>
</div>
</details>
)}
</div>
</main>
);
}
