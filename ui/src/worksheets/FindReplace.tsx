import {useEffect,useMemo,useRef,useState} from 'react';
import type {Action} from '../study/api';
import type {Entries,Entry} from '../study/model';
import {planReplace,SEARCH_KIND_LABELS,searchStudy,type JumpTarget,type ReplacePlan,type SearchArea,type SearchKind,type SearchMatch} from './search';
import {Button,Dialog} from '../shared/ui';
import './search.scss';
export type FindReplaceProps={
entries:Entries;initialMode?:'find'|'replace';initialQuery?:string;
onJump:(target:JumpTarget)=>void;onSend:(action:Action)=>void;
onSendAll?:(actions:Action[],plan:ReplacePlan)=>void;onClose:()=>void;
};
const KINDS=Object.keys(SEARCH_KIND_LABELS) as SearchKind[];
const Sel=(p:{lbl:string;aria:string;v:string;opts:[string,string][];set:(v:string)=>void})=>(
<label className="fr-select-inline"><span>{p.lbl}</span><select aria-label={p.aria} value={p.v} onChange={(e)=>p.set(e.target.value)}>{p.opts.map(([k,t])=><option key={k} value={k}>{t}</option>)}</select></label>
);
export function FindReplace({entries,initialMode='find',initialQuery='',onJump,onSend,onSendAll,onClose}:FindReplaceProps){
const [mode,setMode]=useState<'find'|'replace'>(initialMode);
const [q,setQ]=useState(initialQuery);
const [rep,setRep]=useState('');
const [opt,setOpt]=useState({mc:false,ww:false,area:'all' as 'all'|SearchArea,kinds:[] as SearchKind[],node:''});
const [idx,setIdx]=useState(0);
const [confirm,setConfirm]=useState(false);
const [msg,setMsg]=useState('');
const rowRef=useRef<HTMLDivElement>(null);
const nodes=useMemo(()=>{
const l:Entry[]=[];
for(const e of entries.values())if(e.kind==='node')l.push(e);
return l.sort((a,b)=>a.position-b.position);
},[entries]);
const ms=useMemo(()=>searchStudy(entries,q,{matchCase:opt.mc,wholeWord:opt.ww,areas:opt.area==='all'?undefined:[opt.area],kinds:opt.kinds.length?opt.kinds:undefined,nodeId:opt.node||undefined}),[entries,q,opt]);
const cur=ms.length?Math.min(idx,ms.length-1):0,active=ms[cur];
useEffect(()=>{setConfirm(false);setMsg('');},[q,rep,opt,mode]);
useEffect(()=>{rowRef.current?.scrollIntoView({block:'nearest'});},[cur,ms.length]);
const plan=useMemo(()=>(mode==='replace'&&q?planReplace(ms,rep,entries):null),[mode,q,ms,rep,entries]);
const move=(d:number)=>{if(ms.length)setIdx((p)=>(p+d+ms.length)%ms.length);};
const step=(d:number)=>{if(!ms.length)return;const n=(cur+d+ms.length)%ms.length;setIdx(n);onJump(ms[n]!.target);};
const repOne=(m:SearchMatch)=>{
const p=planReplace([m],rep,entries);
if(!p.actions.length)return setMsg(p.skipped[0]?.reason??'Nothing to replace for this match.');
for(const a of p.actions)onSend(a);
setMsg(p.affectedSharedCount?`Replaced ${m.ref??m.fieldLabel} across ${m.affectedCauses} causes.`:'Replaced 1 match.');
};
const repAll=()=>{
if(!plan?.actions.length)return;
if(plan.warnings.length>0&&!confirm)return setConfirm(true);
if(onSendAll)onSendAll(plan.actions,plan);else for(const a of plan.actions)onSend(a);
setConfirm(false);
setMsg(`Replaced ${plan.totalReplacements} ${plan.totalReplacements===1?'match':'matches'}${plan.skipped.length?` (${plan.skipped.length} skipped)`:''}.`);
};
return (
<Dialog
title={mode==='replace'?'Find and replace':'Find in study'}
primaryText={mode==='replace'?(confirm?'Confirm replace all':`Replace all${plan?.totalReplacements?` (${plan.totalReplacements})`:''}`):'Jump to match'}
secondaryText="Close" primaryDisabled={mode==='replace'?!plan?.actions.length:!ms.length}
onPrimary={()=>(mode==='replace'?repAll():active&&onJump(active.target))}
onSecondary={onClose} onClose={onClose}
>
<div className="find-replace">
<div className="fr-mode-row" role="tablist" aria-label="Search mode">
{(['find','replace'] as const).map((m)=><button key={m} type="button" role="tab" aria-selected={mode===m} className={`fr-tab${mode===m?' active':''}`} onClick={()=>setMode(m)}>{m==='find'?'Find':'Replace'}</button>)}
<span className="fr-count" aria-live="polite">{!q?'Type to search nodes, causes, items & LOPA':ms.length?`${cur+1} of ${ms.length} ${ms.length===1?'match':'matches'}`:'No matches'}</span>
</div>
<div className="fr-inputs">
<label className="fr-field"><span>Find</span>
<input
type="search" data-autofocus aria-label="Find text" placeholder="Search wording, tag number, or note…" value={q}
onChange={(e)=>{setQ(e.target.value);setIdx(0);}}
onKeyDown={(e)=>{
if(e.nativeEvent.isComposing)return;
if(e.key==='Enter'){e.preventDefault();if(ms.length){if(e.shiftKey)step(-1);else{onJump(ms[cur]!.target);setIdx((cur+1)%ms.length);}}}
else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();move(e.key==='ArrowDown'?1:-1);}
}}
/>
</label>
{mode==='replace'&&(
<label className="fr-field"><span>Replace</span>
<input type="text" aria-label="Replacement text" placeholder="Replacement wording" value={rep} onChange={(e)=>setRep(e.target.value)} onKeyDown={(e)=>{if(!e.nativeEvent.isComposing&&e.key==='Enter'&&active){e.preventDefault();if(e.shiftKey)move(-1);else repOne(active);}}}/>
</label>
)}
</div>
<div className="fr-options">
{([['Match case','mc'],['Whole word','ww']] as const).map(([l,k])=><label key={k} className="fr-check"><input type="checkbox" checked={opt[k]} onChange={(e)=>setOpt((p)=>({...p,[k]:e.target.checked}))}/>{l}</label>)}
<Sel lbl="Area" aria="Filter by area" v={opt.area} opts={[['all','All'],['hazop','HAZOP'],['lopa','LOPA']]} set={(v)=>{setOpt((p)=>({...p,area:v as 'all'|SearchArea}));setIdx(0);}}/>
<Sel lbl="Node" aria="Filter by node" v={opt.node} opts={[['','All nodes'],...nodes.map((n,i):[string,string]=>[n.id,`Node ${i+1}: ${n.text||'(unnamed)'}`])]} set={(v)=>{setOpt((p)=>({...p,node:v}));setIdx(0);}}/>
<div className="fr-nav-btns">
{([[-1,'Previous match','↑ Prev'],[1,'Next match','↓ Next']] as const).map(([d,a,t])=><Button key={t} kind="subtle" aria-label={a} disabled={!ms.length} onClick={()=>step(d)}>{t}</Button>)}
</div>
</div>
<div className="fr-kinds" role="group" aria-label="Filter by field type">
{KINDS.map((k)=>{
const on=opt.kinds.includes(k);
return <button key={k} type="button" aria-pressed={on} className={`fr-chip${on?' active':''}`} onClick={()=>{setOpt((p)=>({...p,kinds:on?p.kinds.filter((x)=>x!==k):[...p.kinds,k]}));setIdx(0);}}>{SEARCH_KIND_LABELS[k]}</button>;
})}
{opt.kinds.length>0&&<button type="button" className="fr-chip clear" onClick={()=>setOpt((p)=>({...p,kinds:[]}))}>Clear filters</button>}
</div>
{msg&&<p className="fr-status" role="status">{msg}</p>}
{mode==='replace'&&plan&&plan.warnings.length>0&&(
<div className={`fr-warnings${confirm?' confirm':''}`} role="alert">
<strong>{confirm?'Review before replacing all:':'Notes for replace all:'}</strong>
<ul>{plan.warnings.map((w,i)=><li key={i}>{w}</li>)}</ul>
{confirm&&<p className="fr-confirm-hint">Click <strong>Confirm replace all</strong> below to apply these changes.</p>}
</div>
)}
<div className="fr-results" role="listbox" aria-label="Search matches">
{(!q||!ms.length)&&<p className="fr-empty">{!q?'Enter text to search across nodes, deviations, causes, consequences, shared items, custom columns, and LOPA sheets.':`No matches found for “${q}”.`}</p>}
{ms.map((m,i)=>{
const on=i===cur,{text,start,end}=m.snippet;
const after=mode==='replace'&&on&&m.replaceable?m.fullText.slice(0,m.matchStart)+rep+m.fullText.slice(m.matchEnd):null;
return (
<div key={m.id} ref={on?rowRef:undefined} role="option" aria-selected={on} className={`fr-row${on?' active':''}`} onClick={()=>setIdx(i)} onDoubleClick={()=>onJump(m.target)}>
<div className="fr-row-head">
<span className="fr-kind">{m.fieldLabel}</span><span className="fr-context">{m.context}</span>
{m.shared&&<span className="fr-badge warn" title={`Affects ${m.affectedCauses} causes`}>Shared · {m.affectedCauses} causes</span>}
{!m.replaceable&&<span className="fr-badge muted" title={m.readOnlyReason}>Find only</span>}
<span className="fr-row-actions" onClick={(e)=>e.stopPropagation()}>
<Button kind="subtle" onClick={()=>onJump(m.target)}>Jump</Button>
{mode==='replace'&&<Button kind="subtle" disabled={!m.replaceable} onClick={()=>repOne(m)}>Replace</Button>}
</span>
</div>
<p className="fr-snippet">{text.slice(0,start)}<mark>{text.slice(start,end)}</mark>{text.slice(end)}</p>
{after!==null&&<p className="fr-preview"><span>After: </span>{after||<em>(empty)</em>}</p>}
</div>
);
})}
</div>
<p className="fr-hint">Enter to jump next · Shift+Enter previous · ↑ ↓ to browse · Esc to close</p>
</div>
</Dialog>
);
}
