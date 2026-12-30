import {useEffect,useMemo,useState,type ReactNode} from 'react';
import {readTrackingField,TRACKING_KEYS} from './action-sync';
import type {Action} from './api';
import {BufferedInput} from './BufferedInput';
import {buildIndex,type Entries,type Index} from './model';
import type {PidStudioData} from './pid-studio';
import {buildRegisters,filterRecommendations,filterSafeguards,filterScenarios,sortRecommendations,sortSafeguards,sortScenarios,type CauseRefInfo,type LopaGapSummary,type RecommendationRow,type RecommendationSortKey,type RegisterTab,type RiskSummary,type SafeguardRow,type SafeguardSortKey,type ScenarioSortKey,type SortDirection} from './registers';
import {textOn} from './risk';
import {SceScreen} from './SceScreen';
import type {JumpTarget} from './search';
import {buildSceRegister} from './tags';
import {Button} from './ui';
import './registers.scss';
export type RegistersScreenProps={
entries:Entries;
index?:Index;
pidState?:PidStudioData;
studyTitle?:string;
initialTab?:RegisterTab;
onJump:(target:JumpTarget)=>void;
onEditItem?:(linkId:string,text:string,everywhere:boolean)=>void;
onUpdateTracking?:(itemId:string,key:string,value:string)=>void;
onSend?:(action:Action)=>void;
onOpenBowtieFromScenario?:(causeId:string)=>void;
undo?:string|null;
onUndo?:()=>void;
};
type Editing={id:string;link:string;text:string;all:boolean;n:number};
const TABS:[RegisterTab,string,string][]=[
['recommendations','Recommendations','Every recommendation once, with owner, due date, status, linked causes, risk ranks, and LOPA gaps.'],
['safeguards','Safeguards / IPLs','Every safeguard once, showing credited LOPA sheets and common-cause reuse warnings.'],
['scenarios','High-Risk Scenarios','All HAZOP causes ranked by severity and likelihood, with missing-rec and missing-LOPA filters.'],
['sce','Safety-Critical Equipment (SCE)','Deduplicated equipment & instrument tags credited in HAZOP safeguards or LOPA IPLs, with ISA-5.1 loop independence checks.'],
];
const STATUS_OPTIONS=['Open','In Progress','Closed','Deferred'] as const;
const TRACKING_HIDDEN_KEYS=new Set(['owner','rec.owner','col.owner','status','rec.status','col.status','dueDate','due_date','due','rec.due','rec.dueDate','col.dueDate']);
const DASH=<span className="reg-muted">—</span>,NONE=<span className="reg-muted">None</span>;
const cT=(nodeId:string,deviationId:string,scenarioId:string):JumpTarget=>({view:'hazop',nodeId,deviationId,scenarioId,cell:`${scenarioId}:text`});
const Sel=(p:{l:string;v:string;opts:[string,string][];set:(v:string)=>void})=><select aria-label={p.l} value={p.v} onChange={(e)=>p.set(e.target.value)}>{p.opts.map(([k,t])=><option key={k} value={k}>{t}</option>)}</select>;
const RiskBadge=({r}:{r:RiskSummary|null})=>r?<span className="reg-risk-chip" style={{backgroundColor:r.riskColor,color:textOn(r.riskColor)}} title={`${r.stageName}: ${r.severityCode} ${r.severityName} / ${r.likelihoodCode} ${r.likelihoodName}`}>{r.label}</span>:DASH;
const LopaPill=({g,onJump}:{g:LopaGapSummary;onJump:(t:JumpTarget)=>void})=><button type="button" className={`reg-pill ${g.state==='short'?'danger':g.state==='met'?'success':'muted'}`} title={g.reason??g.title} onClick={()=>onJump({view:'lopa',sheetId:g.sheetId})}>LOPA {g.sheetNumber}: {g.shortAnswer}{g.sil?` (${g.sil})`:''}</button>;
function RegTable<K extends string,R>(p:{c:[K,string,SortDirection?][];s:[K,SortDirection];fn:(k:K,d?:SortDirection)=>void;ex?:{key:string;label:string}[];em:string;rs:R[];rd:(r:R)=>ReactNode}){
return (
<table className="reg-table">
<thead><tr>{p.c.map(([k,l,d])=>{const on=p.s[0]===k;return <th key={k} aria-sort={on?(p.s[1]==='asc'?'ascending':'descending'):'none'}><button type="button" className="reg-sort-btn" onClick={()=>p.fn(k,d)}>{l}<span className="reg-sort-arrow" aria-hidden="true">{on?(p.s[1]==='asc'?' ▲':' ▼'):''}</span></button></th>;})}{p.ex?.map((c)=><th key={c.key}>{c.label}</th>)}</tr></thead>
<tbody>{!p.rs.length?<tr><td colSpan={p.c.length+(p.ex?.length??0)} className="reg-empty">{p.em}</td></tr>:p.rs.map(p.rd)}</tbody>
</table>
);
}
export function RegistersScreen({entries,index:idxProp,pidState,studyTitle,initialTab='recommendations',onJump,onEditItem,onUpdateTracking,onSend,onOpenBowtieFromScenario:onBt}:RegistersScreenProps){
const [tab,setTab]=useState<RegisterTab>(initialTab);
useEffect(()=>{setTab(initialTab);},[initialTab]);
const [flt,setFlt]=useState({q:'',node:'',risk:'',stage:'',gap:false,shared:false,warn:false,counted:false,noRec:false,noLopa:false});
const patch=(p:Partial<typeof flt>)=>setFlt((f)=>({...f,...p}));
const [srt,setSrt]=useState<{r:[RecommendationSortKey,SortDirection];g:[SafeguardSortKey,SortDirection];c:[ScenarioSortKey,SortDirection]}>({r:['ref','asc'],g:['ref','asc'],c:['rank','desc']});
const [ed,setEd]=useState<Editing|null>(null);
const index=useMemo(()=>idxProp??buildIndex(entries),[idxProp,entries]);
const reg=useMemo(()=>buildRegisters(entries),[entries]);
const sceCount=useMemo(()=>buildSceRegister(entries,index,pidState).length,[entries,index,pidState]);
const stId=flt.stage||reg.stages[0]?.id||'',canEdit=Boolean(onEditItem||onSend),canTrack=Boolean(onUpdateTracking||onSend),multi=reg.stages.length>1;
const updateTracking=(itemId:string,key:string,value:string)=>{
if(onUpdateTracking)onUpdateTracking(itemId,key,value);
else onSend?.({do:'setValues',id:itemId,values:{[key]:value}});
};
const goL=(sheetId:string)=>onJump({view:'lopa',sheetId});
const flip=<T extends 'r'|'g'|'c'>(t:T,k:(typeof srt)[T][0],def:SortDirection='asc')=>setSrt((s)=>({...s,[t]:[k,s[t][0]===k?(s[t][1]==='asc'?'desc':'asc'):def]}));
const baseF={search:flt.q,nodeId:flt.node||undefined};
const recRows=useMemo(()=>tab==='recommendations'?sortRecommendations(filterRecommendations(reg.recommendations,{...baseF,riskId:flt.risk||undefined,lopaGapOnly:flt.gap,sharedOnly:flt.shared}),srt.r[0],srt.r[1]):[],[tab,reg.recommendations,flt,srt.r]);
const sgRows=useMemo(()=>tab==='safeguards'?sortSafeguards(filterSafeguards(reg.safeguards,{...baseF,warningsOnly:flt.warn,lopaCountedOnly:flt.counted}),srt.g[0],srt.g[1]):[],[tab,reg.safeguards,flt,srt.g]);
const scRows=useMemo(()=>tab==='scenarios'?sortScenarios(filterScenarios(reg.scenarios,{...baseF,stageId:stId||undefined,riskId:flt.risk||undefined,missingRec:flt.noRec,missingLopa:flt.noLopa,hasLopaGap:flt.gap}),srt.c[0],srt.c[1],stId||undefined):[],[tab,reg.scenarios,flt,stId,srt.c]);
const saveEdit=()=>{
const t=ed?.text.trim();
if(!ed||!t)return;
if(onEditItem)onEditItem(ed.link,t,ed.all);else onSend?.({do:'editItem',link:ed.link,text:t,everywhere:ed.all});
setEd(null);
};
const lead=(r:RecommendationRow|SafeguardRow)=>(
<>
<td className="reg-ref-cell"><strong>{r.ref}</strong></td>
<td className="reg-wide">
{ed?.id===r.itemId?(
<div className="reg-edit-box">
<textarea autoFocus rows={2} aria-label={`Reword ${r.ref}`} value={ed.text} onChange={(e)=>setEd({...ed,text:e.target.value})} onKeyDown={(e)=>{if(e.key==='Escape'){e.preventDefault();setEd(null);}else if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();saveEdit();}}}/>
<div className="reg-edit-controls">
{ed.n>1&&<label className="reg-check"><input type="checkbox" checked={ed.all} onChange={(e)=>setEd({...ed,all:e.target.checked})}/>Update all {ed.n} causes</label>}
<Button kind="subtle" onClick={()=>setEd(null)}>Cancel</Button>
<Button kind="primary" disabled={!ed.text.trim()} onClick={saveEdit}>Save</Button>
</div>
</div>
):(
<div className="reg-wording"><span>{r.text}</span>{canEdit&&r.primaryLinkId&&<Button kind="subtle" className="reg-reword-btn" aria-label={`Reword ${r.ref}`} onClick={()=>setEd({id:r.itemId,link:r.primaryLinkId!,text:r.text,all:true,n:r.causes.length})}>Reword</Button>}</div>
)}
</td>
<td><div className="reg-link-list">{(r.causes as CauseRefInfo[]).map((c)=><button key={`${c.causeId}-${c.linkId??''}`} type="button" className="reg-ref-btn" title={`${c.nodeName} · ${c.deviationName}: ${c.text||'(no cause text)'}`} onClick={()=>onJump(cT(c.nodeId,c.deviationId,c.causeId))}>{c.ref}</button>)}</div><div className="reg-sub">{r.nodeNames.join(', ')}</div></td>
</>
);
const counts:Record<RegisterTab,number>={recommendations:reg.recommendations.length,safeguards:reg.safeguards.length,scenarios:reg.scenarios.length,sce:sceCount};
const warns=reg.safeguards.filter((s)=>s.commonCauseWarning).length;
const checks:[string,'gap'|'shared'|'warn'|'counted'|'noRec'|'noLopa'][] =tab==='recommendations'?[['LOPA gaps only','gap'],['Shared only','shared']]:tab==='safeguards'?[['Reuse warnings only','warn'],['Credited in LOPA','counted']]:[['Missing rec','noRec'],['Missing LOPA','noLopa'],['LOPA gap','gap']];
const recCols:[RecommendationSortKey,string,SortDirection?][]=[['ref','Ref'],['text','Recommendation'],['causeCount','Linked causes','desc'],['worstBefore',reg.stages[0]?.name??'Before risk','desc'],...(multi?([['worstAfter',reg.stages[reg.stages.length-1]!.name,'desc']] as [RecommendationSortKey,string,SortDirection][]):[]),['lopaGap','LOPA status','desc']];
const extraRecCols=reg.recommendationCustomColumns.filter((c)=>!TRACKING_HIDDEN_KEYS.has(c.key));
const recExtraHeaders=[{key:'__owner',label:'Owner'},{key:'__due',label:'Due Date'},{key:'__status',label:'Status'},...extraRecCols];
return (
<div className="registers-screen">
<header className="reg-header"><div><h1>Registers</h1><p>{TABS.find((t)=>t[0]===tab)![2]}</p></div></header>
<div className="reg-tabs" role="tablist" aria-label="Registers">{TABS.map(([id,lbl])=><button key={id} type="button" role="tab" aria-selected={tab===id} className={`reg-tab${tab===id?' active':''}`} onClick={()=>setTab(id)}><span>{lbl}</span><span className="reg-tab-count">{counts[id]}</span>{id==='safeguards'&&warns>0&&<span className="reg-tab-warn" title={`${warns} reuse warnings`}>{warns} !</span>}</button>)}</div>
{tab==='sce'?(
<SceScreen entries={entries} index={index} pidState={pidState} studyTitle={studyTitle} onJump={onJump} embedded />
):(
<>
<div className="reg-toolbar">
<input type="search" className="reg-search" aria-label="Filter register rows" placeholder="Search ref, wording, node, cause, or LOPA…" value={flt.q} onChange={(e)=>patch({q:e.target.value})}/>
<Sel l="Filter by node" v={flt.node} opts={[['','All nodes'],...reg.nodes.map((n):[string,string]=>[n.id,`Node ${n.number}: ${n.name}`])]} set={(v)=>patch({node:v})}/>
{tab==='scenarios'&&multi&&<Sel l="Risk rating stage" v={stId} opts={reg.stages.map((s)=>[s.id,`Stage: ${s.name}`])} set={(v)=>patch({stage:v})}/>}
{(tab==='recommendations'||tab==='scenarios')&&<Sel l="Filter by risk rank" v={flt.risk} opts={[['','All risk ranks'],...[...reg.risks].reverse().map((r):[string,string]=>[r.id,r.name]),...(tab==='scenarios'?([['unrated','Not rated']] as [string,string][]):[])]} set={(v)=>patch({risk:v})}/>}
{checks.map(([l,k])=><label key={k} className="reg-check"><input type="checkbox" checked={flt[k]} onChange={(e)=>patch({[k]:e.target.checked})}/>{l}</label>)}
</div>
<div className="reg-table-wrap">
{tab==='recommendations'&&<RegTable c={recCols} s={srt.r} fn={(k,d)=>flip('r',k,d)} ex={recExtraHeaders} em="No recommendations match the current filters." rs={recRows} rd={(r)=>{
const vals=entries.get(r.itemId)?.values??r.customFields;
const owner=readTrackingField(vals,'owner');
const dueDate=readTrackingField(vals,'dueDate');
const status=readTrackingField(vals,'status');
const statusChoices=status&&!(STATUS_OPTIONS as readonly string[]).includes(status)?[...STATUS_OPTIONS,status]:STATUS_OPTIONS;
return (
<tr key={r.itemId}>
{lead(r)}
<td><RiskBadge r={r.worstBefore}/></td>
{multi&&<td><RiskBadge r={r.worstAfter}/></td>}
<td>{r.lopaGaps.length?<div className="reg-link-list">{r.lopaGaps.map((g)=><LopaPill key={g.sheetId} g={g} onJump={onJump}/>)}</div>:DASH}</td>
<td>{canTrack?<BufferedInput type="text" aria-label={`Owner for ${r.ref}`} placeholder="Owner" value={owner} resetKey={r.itemId} trimOnBlur onCommit={(v)=>updateTracking(r.itemId,TRACKING_KEYS.owner,v)}/>:(owner||DASH)}</td>
<td>{canTrack?<BufferedInput type="date" aria-label={`Due date for ${r.ref}`} value={dueDate} resetKey={r.itemId} onCommit={(v)=>updateTracking(r.itemId,TRACKING_KEYS.dueDate,v)}/>:(dueDate||DASH)}</td>
<td>{canTrack?<select aria-label={`Status for ${r.ref}`} value={status} onChange={(e)=>updateTracking(r.itemId,TRACKING_KEYS.status,e.target.value)}><option value="">—</option>{statusChoices.map((opt)=><option key={opt} value={opt}>{opt}</option>)}</select>:(status||DASH)}</td>
{extraRecCols.map((c)=><td key={c.key}>{r.customFields[c.key]||DASH}</td>)}
</tr>
);
}}/>}
{tab==='safeguards'&&<RegTable c={[['ref','Ref'],['text','Safeguard / IPL'],['causeCount','HAZOP causes','desc'],['countedLopa','LOPA sheets','desc'],['warning','Reuse check','desc']]} s={srt.g} fn={(k,d)=>flip('g',k,d)} em="No safeguards match the current filters." rs={sgRows} rd={(r)=><tr key={r.itemId} className={r.reuseScope==='lopa'||r.reuseScope==='both'?'reg-warn-row':undefined}>{lead(r)}<td>{r.lopaSheets.length?<div className="reg-link-list">{r.lopaSheets.map((u)=><button key={u.layerId} type="button" className={`reg-pill ${u.counted?'success':'muted'}`} title={u.reason??`Counted on ${u.title}${u.pfd?` (PFD ${u.pfd})`:''}`} onClick={()=>goL(u.sheetId)}>LOPA {u.sheetNumber}: {u.counted?'Counted':'Not counted'}</button>)}</div>:DASH}{r.unlistedOnLopa.length>0&&<div className="reg-sub">Unlisted on {r.unlistedOnLopa.map((u,i)=><span key={u.sheetId}>{i>0&&', '}<button type="button" className="reg-inline-link" onClick={()=>goL(u.sheetId)}>LOPA {u.sheetNumber}</button></span>)}</div>}</td><td>{r.commonCauseWarning?<span className={`reg-warn-badge ${r.reuseScope==='causes'?'soft':'strong'}`} title={r.commonCauseWarning}>{r.reuseScope==='both'?`⚠ ${r.countedSheetCount} LOPA · ${r.causes.length} causes`:r.reuseScope==='lopa'?`⚠ ${r.countedSheetCount} LOPA sheets`:`Shared · ${r.causes.length} causes`}</span>:DASH}</td></tr>}/>}
{tab==='scenarios'&&<RegTable c={[['ref','Ref'],['node','Node / Deviation'],['cause','Cause & consequence'],['rank',reg.stages.find((s)=>s.id===stId)?.name??'Risk rank','desc'],['safeguards','Safeguards','desc'],['recommendations','Recommendations','desc'],['lopa','LOPA','desc']]} s={srt.c} fn={(k,d)=>flip('c',k,d)} em="No scenarios match the current filters." rs={scRows} rd={(r)=><tr key={r.causeId}><td className="reg-ref-cell"><button type="button" className="reg-ref-btn" onClick={()=>onJump(cT(r.nodeId,r.deviationId,r.causeId))}>{r.ref}</button></td><td><div className="reg-strong">Node {r.nodeNumber}: {r.nodeName}</div><div className="reg-sub">{r.deviationName}</div></td><td className="reg-wide"><div>{r.cause||<span className="reg-muted">(no cause written)</span>}</div>{r.consequence&&<div className="reg-sub">{r.consequence}</div>}</td><td><RiskBadge r={stId?(r.ratings[stId]??null):r.before}/></td><td>{r.safeguardRefs.length?r.safeguardRefs.join(', '):NONE}</td><td>{r.recommendationRefs.length?r.recommendationRefs.join(', '):<span className="reg-pill warn">Missing</span>}</td><td><div className="reg-link-list">{r.lopaSheets.length?r.lopaSheets.map((g)=><LopaPill key={g.sheetId} g={g} onJump={onJump}/>):NONE}{onBt&&<button type="button" className="reg-pill muted" title="Open or generate BowTie diagram for this scenario" onClick={()=>onBt(r.causeId)}>BowTie</button>}</div></td></tr>}/>}
</div>
</>
)}
</div>
);
}
