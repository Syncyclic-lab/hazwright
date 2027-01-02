import type {Action} from '../study/api';
import type {Column} from '../study/columns';
import {causeSideColumns,ownText,setupOf as hazopOf,valueKey} from '../study/hazop';
import {causeOf,KEY,setupOf as lopaOf,sheetsOf} from '../study/lopa';
import {buildIndex,consequenceLetter,type Entries,type Entry,type Index,type ItemKind} from '../study/model';
import {buildRegisters,type RecommendationRow} from './registers';
import {filledCauseGroups,walkScenarios} from '../study/study-walk';
export type SearchArea='hazop'|'lopa';
export type SearchKind='node'|'deviation'|'cause'|'consequence'|'safeguard'|'recommendation'|'column'|'lopa'|'layer'|'modifier';
export const SEARCH_KIND_LABELS:Record<SearchKind,string>={node:'Node',deviation:'Deviation',cause:'Cause',consequence:'Consequence',safeguard:'Safeguard',recommendation:'Recommendation',column:'Custom column',lopa:'LOPA sheet',layer:'Protection layer',modifier:'Modifier'};
export type JumpTarget={view:'hazop'|'lopa'|'registers'|'checklists'|'methodologies';nodeId?:string;deviationId?:string;scenarioId?:string;sheetId?:string;cell?:string;
/** In the register: the recommendation to show, and the box to put the cursor in. */
itemId?:string;field?:'owner'|'dueDate';
checklistId?:string;assessmentId?:string;groupId?:string};
export type TextSnippet={text:string;start:number;end:number};
export type SearchMatch={id:string;area:SearchArea;kind:SearchKind;entryId:string;slot:{type:'field';field:'text'|'detail'}|{type:'value';key:string}|{type:'item';linkId:string;allLinkIds:string[]};context:string;fieldLabel:string;ref?:string;nodeId?:string;fullText:string;matchStart:number;matchEnd:number;snippet:TextSnippet;target:JumpTarget;replaceable:boolean;readOnlyReason?:string;shared:boolean;affectedCauses:number;causeRefs:string[]};
export type SearchOptions={matchCase?:boolean;wholeWord?:boolean;areas?:SearchArea[];kinds?:SearchKind[];nodeId?:string;snippetContext?:number};
export type ReplaceOptions={everywhere?:boolean};
export type ReplacePlanItem={entryId:string;kind:SearchKind;fieldLabel:string;context:string;ref?:string;before:string;after:string;matchCount:number;shared:boolean;affectedCauses:number;causeRefs:string[];action:Action};
export type ReplacePlan={actions:Action[];items:ReplacePlanItem[];skipped:{match:SearchMatch;reason:string}[];affectedSharedCount:number;totalReplacements:number;warnings:string[]};
type Span={start:number;end:number};
const WORD_RE=/[\p{L}\p{N}_]/u,NO_SPANS:Span[]=[];
const F_T={type:'field',field:'text'} as const,F_D={type:'field',field:'detail'} as const,V_EV={type:'value',key:KEY.event} as const;
const RO_LIST='Pick-list column: change choices in Study setup';
const norm=(t:string)=>t.trim().replace(/\s+/g,' ').toLowerCase();
const slotKey=(s:SearchMatch['slot'])=>(s.type==='field'?s.field:s.type==='value'?s.key:'item');
const hzT=(nodeId:string,deviationId?:string,scenarioId?:string,cell?:string):JumpTarget=>({view:'hazop',nodeId,...(deviationId&&{deviationId}),...(scenarioId&&{scenarioId}),...(cell&&{cell})});
const lpT=(sheetId:string,nodeId:string|undefined,cell:string):JumpTarget=>({view:'lopa',sheetId,nodeId,cell});
const isW=(t:string,i:number)=>{
if(i<0||i>=t.length)return false;
const c=t.charCodeAt(i);
return c<128?(c>=48&&c<=57)||(c>=65&&c<=90)||(c>=97&&c<=122)||c===95:WORD_RE.test(t[i]!);
};
function spansOf(t:string,ndl:string,mc:boolean,ww:boolean):Span[]{
if(!t||!ndl||t.length<ndl.length)return NO_SPANS;
const hay=mc?t:t.toLowerCase(),lim=hay.length-ndl.length;
let from=0,out:Span[]|undefined;
while(from<=lim){
const at=hay.indexOf(ndl,from);
if(at<0)break;
const end=at+ndl.length;
if(!ww||(!isW(t,at-1)&&!isW(t,end))){(out??=[]).push({start:at,end});from=end;}
else from=at+1;
}
return out??NO_SPANS;
}
export function findOccurrences(text:string,query:string,matchCase=false,wholeWord=false):Span[]{
if(!query||!text)return [];
const sp=spansOf(text,matchCase?query:query.toLowerCase(),matchCase,wholeWord);
return sp===NO_SPANS?[]:sp;
}
export function makeSnippet(text:string,start:number,end:number,ctx=48):TextSnippet{
const flat=text.replace(/\s+/g,' '),src=flat.length===text.length?flat:text;
let l=Math.max(0,start-ctx),r=Math.min(src.length,end+ctx);
if(l>0){const s=src.indexOf(' ',l);if(s>l&&s<start)l=s+1;}
if(r<src.length){const s=src.lastIndexOf(' ',r);if(s>end&&s<r)r=s;}
const pre=l>0?'…':'',suf=r<src.length?'…':'';
return {text:`${pre}${src.slice(l,r)}${suf}`,start:pre.length+(start-l),end:pre.length+(end-l)};
}
type Cached={size:number;idx:Index;sheets:Entry[];scenRef:Map<string,string>;nBlobs:string[];sBlobs:string[];iBlobs:Record<ItemKind,string>;byW?:Map<string,Entry[]>};
const sCache=new WeakMap<Entries,Cached>();
const blobOf=(es:Entry[])=>es.map((e)=>`${e.text}\n${e.detail}\n${Object.values(e.values).join('\n')}`).join('\n').toLowerCase();
function cachedOf(entries:Entries):Cached{
let c=sCache.get(entries);
if(!c||c.size!==entries.size){
const idx=buildIndex(entries),sheets=sheetsOf(entries),hz=hazopOf(entries),lp=lopaOf(entries);
const lw=[...hz.nodeFields,...hz.columns,...lp.columns].flatMap((col)=>(col.type==='list'?col.choices.map((ch)=>ch.name):[])).join('\n').toLowerCase();
const nBlobs=idx.nodes.map((n)=>`${lw}\n${blobOf([n,...idx.childrenOf(n.id).flatMap((d)=>[d,...idx.childrenOf(d.id).flatMap((ch)=>(ch.kind==='cause'?[ch,...idx.childrenOf(ch.id)]:[ch]))])])}`);
const sBlobs=sheets.map((s)=>`${lw}\n${blobOf([s,...idx.childrenOf(s.id)])}`);
const scenRef=new Map<string,string>();
for(const slot of walkScenarios(entries,idx))scenRef.set(slot.scenario.id,slot.ref);
c={size:entries.size,idx,sheets,scenRef,nBlobs,sBlobs,iBlobs:{safeguard:blobOf(idx.items.safeguard),recommendation:blobOf(idx.items.recommendation)}};
sCache.set(entries,c);
}
return c;
}
export function searchStudy(entries:Entries,query:string,options:SearchOptions={}):SearchMatch[]{
if(!query)return [];
const {matchCase=false,wholeWord=false,areas,kinds,nodeId,snippetContext:sCtx=48}=options;
const ndlLow=query.toLowerCase(),ndl=matchCase?query:ndlLow,skip=!ndlLow.includes('\n');
const scan=(t:string)=>spansOf(t,ndl,matchCase,wholeWord);
const wantH=!areas?.length||areas.includes('hazop'),wantL=!areas?.length||areas.includes('lopa');
const kSet=kinds?.length?new Set(kinds):null,want=(k:SearchKind)=>!kSet||kSet.has(k);
const {idx,sheets,scenRef,nBlobs,sBlobs,iBlobs}=cachedOf(entries);
const hz=hazopOf(entries),nCols=hz.nodeFields,cCols=hz.columns.filter((c)=>!c.builtin&&c.type!=='risk'),lCols=lopaOf(entries).columns.filter((c)=>c.type!=='risk');
const causeSideIds=new Set(causeSideColumns(hz.columns).map((c)=>c.id));
const causeCols=cCols.filter((c)=>causeSideIds.has(c.id)),scenCols=cCols.filter((c)=>!causeSideIds.has(c.id));
const out:SearchMatch[]=[];
const push=(sp:Span[],area:SearchArea,kind:SearchKind,entryId:string,slot:SearchMatch['slot'],context:string,fieldLabel:string,fullText:string,target:JumpTarget,ref?:string,nId?:string,affectedCauses=0,causeRefs:string[]=[],replaceable=true,readOnlyReason?:string,shared=false)=>{
const sk=slotKey(slot);
for(let i=0;i<sp.length;i++){
const s=sp[i]!;
out.push({id:`${entryId}:${sk}:${s.start}-${s.end}:${i}`,area,kind,entryId,slot,context,fieldLabel,ref,nodeId:nId,fullText,matchStart:s.start,matchEnd:s.end,snippet:makeSnippet(fullText,s.start,s.end,sCtx),target,replaceable,readOnlyReason,shared,affectedCauses,causeRefs});
}
};
const scanCols=(cs:Column[],area:SearchArea,e:Entry,meta:(c:Column)=>[string,JumpTarget,string?,string?,number?,string[]?])=>{
for(const col of cs){
const isL=col.type==='list',vk=valueKey(col.id),t=isL?ownText(col,e):(e.values[vk]??''),sp=scan(t);
if(sp.length){const [ctx,target,ref,nId,aff=0,cr=[]]=meta(col);push(sp,area,'column',e.id,{type:'value',key:vk},ctx,col.name,t,target,ref,nId,aff,cr,!isL,isL?RO_LIST:undefined);}
}
};
if(wantH){
const wN=want('node'),wD=want('deviation'),wC=want('cause'),wX=want('consequence'),wCol=want('column');
if(wN||wD||wC||wX||wCol)idx.nodes.forEach((node,n)=>{
if((nodeId&&node.id!==nodeId)||(skip&&!nBlobs[n]!.includes(ndlLow)))return;
const num=n+1,nRef=String(num),nCtx=`Node ${num}: ${node.text||'(unnamed)'}`;
if(wN)for(const [sl,lb,tx] of [[F_T,'Node name',node.text],[F_D,'Design intent',node.detail]] as const){
const sp=scan(tx);if(sp.length)push(sp,'hazop','node',node.id,sl,nCtx,lb,tx,hzT(node.id),nRef,node.id);
}
if(wCol&&nCols.length)scanCols(nCols,'hazop',node,(c)=>[nCtx,hzT(node.id,undefined,undefined,`node:${node.id}:col:${c.id}`),nRef,node.id]);
if(!wD&&!wC&&!wX&&!(wCol&&cCols.length))return;
idx.childrenOf(node.id).forEach((dev,d)=>{
if(dev.kind!=='deviation')return;
const dRef=`${num}.${d+1}`;
if(wD){const sp=scan(dev.text);if(sp.length)push(sp,'hazop','deviation',dev.id,F_T,`${dRef} · ${node.text||`Node ${num}`}`,'Deviation',dev.text,hzT(node.id,dev.id),dRef,node.id);}
if(!wC&&!wX&&!(wCol&&cCols.length))return;
filledCauseGroups(idx,dev.id,entries).forEach((g,c)=>{
const causeRef=`${dRef}.${c+1}`,firstSc=g.scenarios[0]??g.cause;
const allRefs=g.scenarios.map((_,k)=>`${causeRef}${consequenceLetter(k,g.scenarios.length)}`);
const cRefs=allRefs.length?allRefs:[causeRef],cAff=cRefs.length;
if(wC){
const sp=scan(g.text);
if(sp.length)push(sp,'hazop','cause',g.cause.id,F_T,`${causeRef} · ${dev.text||'Deviation'}`,'Cause',g.text,hzT(node.id,dev.id,firstSc.id,`${g.cause.id}:text`),causeRef,node.id,cAff,cRefs);
}
if(wCol&&causeCols.length)scanCols(causeCols,'hazop',g.cause,(col)=>[`${causeRef} · ${dev.text||'Deviation'}`,hzT(node.id,dev.id,firstSc.id,`${g.cause.id}:col:${col.id}`),causeRef,node.id,cAff,cRefs]);
g.scenarios.forEach((sc,k)=>{
const r=`${causeRef}${consequenceLetter(k,g.scenarios.length)}`;
if(wX){
const sp=scan(sc.detail);
if(sp.length)push(sp,'hazop','consequence',sc.id,F_D,`${r} · ${dev.text||'Deviation'}`,'Consequence',sc.detail,hzT(node.id,dev.id,sc.id,`${sc.id}:detail`),r,node.id,1,[r]);
}
if(wCol&&scenCols.length)scanCols(scenCols,'hazop',sc,(col)=>[`${r} · ${dev.text||'Deviation'}`,hzT(node.id,dev.id,sc.id,`${sc.id}:col:${col.id}`),r,node.id,1,[r]]);
});
});
});
});
const hits=new Map<string,Span[]>();
for(const k of ['safeguard','recommendation'] as ItemKind[])if(want(k)&&(!skip||iBlobs[k].includes(ndlLow))){
for(const it of idx.items[k]){const sp=scan(it.text);if(sp.length)hits.set(it.id,sp);}
}
if(hits.size>0){
const reg=buildRegisters(entries);
for(const row of [...reg.safeguards,...reg.recommendations]){
const sp=hits.get(row.itemId);
if(!sp||(nodeId&&!row.nodeIds.includes(nodeId)))continue;
const f=row.causes[0],k:ItemKind=row.ref[0]==='S'?'safeguard':'recommendation',cr=row.causes.map((c)=>c.ref),sh=row.causes.length>1;
if(!f){
// On the study or a node: it has no link, so it is named by its own id and is opened in the register.
push(sp,'hazop',k,row.itemId,{type:'item',linkId:row.itemId,allLinkIds:[row.itemId]},`${row.ref} · ${(row as RecommendationRow).place}`,'Recommendation',row.text,{view:'registers',itemId:row.itemId},row.ref,row.nodeIds[0],0,[],true,undefined,false);
continue;
}
const ctx=sh?`${row.ref} · Used on ${row.causes.length} causes (${cr.slice(0,3).join(', ')}${cr.length>3?', …':''})`:`${row.ref} · Cause ${f.ref}`;
push(sp,'hazop',k,row.itemId,{type:'item',linkId:f.linkId!,allLinkIds:row.causes.map((c)=>c.linkId!)},ctx,k==='safeguard'?'Safeguard':'Recommendation',row.text,hzT(f.nodeId,f.deviationId,f.causeId,`add:${k}:${f.causeId}`),row.ref,f.nodeId,row.causes.length,cr,true,undefined,sh);
}
}
}
if(wantL&&sheets.length){
const wS=want('lopa'),wLay=want('layer'),wMod=want('modifier'),wCol=want('column')&&lCols.length>0;
if(wS||wLay||wMod||wCol)sheets.forEach((sh,s)=>{
if(skip&&!sBlobs[s]!.includes(ndlLow))return;
const from=causeOf(entries,sh),lNode=from?.node.id;
if(nodeId&&lNode!==nodeId)return;
let ctx='',cr:string[]=[],aff=0,sRef='';
const meta=()=>{
if(sRef)return;
sRef=`LOPA ${s+1}`;
const cRef=from?scenRef.get(from.cause.id):undefined,base=sh.text?`${sRef} · ${sh.text}`:sRef;
ctx=cRef?`${base} (Cause ${cRef})`:base;
if(cRef){cr=[cRef];aff=1;}
};
const lTry=(t:string,k:SearchKind,id:string,slot:SearchMatch['slot'],lbl:string,cell:string)=>{
const sp=scan(t);if(sp.length){meta();push(sp,'lopa',k,id,slot,ctx,lbl,t,lpT(sh.id,lNode,cell),sRef,lNode,aff,cr);}
};
if(wS)for(const [tx,sl,lb,cl] of [[sh.text,F_T,'LOPA title','text'],[sh.detail,F_D,'LOPA consequence','detail'],[sh.values[KEY.event]??'',V_EV,'Initiating event','event']] as const)lTry(tx,'lopa',sh.id,sl,lb,`lopa:${sh.id}:${cl}`);
if(wCol)scanCols(lCols,'lopa',sh,(c)=>{meta();return [ctx,lpT(sh.id,lNode,`lopa:${sh.id}:col:${c.id}`),sRef,lNode,aff,cr];});
if(wLay||wMod)for(const r of idx.childrenOf(sh.id)){
if(wLay&&r.kind==='layer')lTry(r.text,'layer',r.id,F_T,'Protection layer',`layer:${r.id}`);
else if(wMod&&r.kind==='modifier')lTry(r.text,'modifier',r.id,F_T,'Conditional modifier',`modifier:${r.id}`);
}
});
}
return out;
}
function applySpans(t:string,ms:SearchMatch[],rep:string):string{
if(ms.length===1)return t.slice(0,ms[0]!.matchStart)+rep+t.slice(ms[0]!.matchEnd);
let next=t,last=Infinity;
for(const m of [...ms].sort((a,b)=>b.matchStart-a.matchStart))if(m.matchEnd<=last){next=next.slice(0,m.matchStart)+rep+next.slice(m.matchEnd);last=m.matchStart;}
return next;
}
export function planReplace(matches:SearchMatch[],replacement:string,entries?:Entries,options:ReplaceOptions={}):ReplacePlan{
const {everywhere=true}=options;
const skipped:{match:SearchMatch;reason:string}[]=[],warnings:string[]=[],groups=new Map<string,SearchMatch[]>();
for(const m of matches){
if(!m.replaceable)skipped.push({match:m,reason:m.readOnlyReason??'This match cannot be replaced automatically'});
else{const k=`${m.slot.type}:${m.entryId}:${slotKey(m.slot)}`,l=groups.get(k);if(l)l.push(m);else groups.set(k,[m]);}
}
const items:ReplacePlanItem[]=[],actions:Action[]=[],vM=new Map<string,{vals:Record<string,string>;rows:[SearchMatch,string,number][]}>(),iP:[SearchMatch,SearchMatch[],string][]=[];
let shCnt=0,tot=0;
const mk=(f:SearchMatch,after:string,matchCount:number,action:Action,shared=false,affectedCauses=f.affectedCauses,causeRefs=f.causeRefs):ReplacePlanItem=>({entryId:f.entryId,kind:f.kind,fieldLabel:f.fieldLabel,context:f.context,ref:f.ref,before:f.fullText,after,matchCount,shared,affectedCauses,causeRefs,action});
for(const gm of groups.values()){
const f=gm[0]!,after=applySpans(f.fullText,gm,replacement);
if(after===f.fullText)continue;
if(f.slot.type==='field'){const act:Action={do:'setText',id:f.entryId,field:f.slot.field,value:after};actions.push(act);tot+=gm.length;items.push(mk(f,after,gm.length,act));}
else if(f.slot.type==='value'){let g=vM.get(f.entryId);if(!g){g={vals:{},rows:[]};vM.set(f.entryId,g);}g.vals[f.slot.key]=after;g.rows.push([f,after,gm.length]);tot+=gm.length;}
else iP.push([f,gm,after]);
}
for(const [id,{vals,rows}] of vM){const act:Action={do:'setValues',id,values:vals};actions.push(act);for(const [f,after,cnt] of rows)items.push(mk(f,after,cnt,act));}
if(iP.length){
let byW:Map<string,Entry[]>|undefined;
if(entries){
const c=cachedOf(entries);
if(!c.byW){
c.byW=new Map();
for(const k of ['safeguard','recommendation'] as ItemKind[])for(const e of c.idx.items[k]){const wk=`${k}:${norm(e.text)}`,l=c.byW.get(wk);if(l)l.push(e);else c.byW.set(wk,[e]);}
}
byW=c.byW;
}
for(const [f,gm,after] of iP){
if(f.slot.type!=='item')continue;
if(!after.trim()){
for(const m of gm)skipped.push({match:m,reason:`Cannot replace ${m.ref??m.fieldLabel} with empty text (would unlink it instead of rewording)`});
warnings.push(`Skipped ${f.ref??f.fieldLabel}: empty wording would unlink it from its cause.`);
continue;
}
const col=byW?.get(`${f.kind}:${norm(after)}`)?.find((e)=>e.id!==f.entryId);
if(col)warnings.push(`${f.ref??f.fieldLabel} will merge with existing ${f.kind} “${col.text}”.`);
const act:Action={do:'editItem',link:f.slot.linkId,text:after,everywhere};
actions.push(act);tot+=gm.length;
if(f.shared&&everywhere)shCnt++;
items.push(mk(f,after,gm.length,act,f.shared,everywhere?f.affectedCauses:1,everywhere?f.causeRefs:f.causeRefs.slice(0,1)));
}
}
if(shCnt>0)warnings.unshift(`${shCnt} shared ${shCnt===1?'item':'items'} will update across multiple causes.`);
return {actions,items,skipped,affectedSharedCount:shCnt,totalReplacements:tot,warnings};
}
