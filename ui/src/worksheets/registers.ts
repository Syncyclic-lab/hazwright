import {asChance,causeOf,KEY,notCounted,rowsOf,setupOf as lopaOf,shortAnswer,silFor,summarize} from '../study/lopa';
import {buildIndex,causeCountLabel,type Entries,type Entry,type ItemKind} from '../study/model';
import {detailsOf,nodeKey} from '../study/report';
import {highActionRiskIds,matrixOf,ratingOf,ratingText,type Matrix,type Named,type RiskLevel} from '../study/risk';
import {isPlaced,isPlaceKey,placedRecommendations,placeOf,REC_KEY} from '../study/recommendations';
import {compareRefs,walkDeviation} from '../study/study-walk';
import {methodActionsOf} from './method-actions';
import type {JumpTarget} from './search';
export type RegisterTab='recommendations'|'safeguards'|'scenarios'|'sce';
export type SortDirection='asc'|'desc';
export type RiskSummary={
stageId:string;stageName:string;riskId:string;riskName:string;riskColor:string;riskIndex:number;
severityCode:string;severityName:string;severityIndex:number;
likelihoodCode:string;likelihoodName:string;likelihoodIndex:number;label:string;
};
type NodeLoc={nodeId:string;nodeNumber:number;nodeName:string;deviationId:string;deviationName:string;inReport:boolean};
export type CauseRefInfo=NodeLoc&{causeId:string;causeRecordId?:string;ref:string;text:string;consequence:string;linkId?:string};
export type LopaGapSummary={
sheetId:string;sheetNumber:number;title:string;state:'met'|'check'|'short'|'incomplete';
shortAnswer:string;gapFactor:number|null;sil:string|null;reason:string|null;
};
export type CustomColumnDef={key:string;label:string};
type ItemBase={itemId:string;ref:string;text:string;
/** What to name in `editItem`: its first link, or the item itself when it has none. Null when it is reworded elsewhere. */
primaryLinkId:string|null;causes:CauseRefInfo[];nodeIds:string[];nodeNames:string[];inReport:boolean};
export type RecommendationRow=ItemBase&{
worstByStage:Record<string,RiskSummary|null>;worstBefore:RiskSummary|null;worstAfter:RiskSummary|null;
lopaGaps:LopaGapSummary[];hasLopaGap:boolean;customFields:Record<string,string>;shared:boolean;
/** Risk-based target closure window in days derived from the highest matrix risk rank, if configured. */
suggestedDueDays:number|null;
/** Effective recommendation status (defaults to 'Open' when unset). */
effectiveStatus:string;
/** "HAZOP", "Checklist: Human Factors", "TRA: Pump job". */
source:string;
/** Opens the sheet or checklist it came from. HAZOP ones open from their causes instead. */
sourceTarget:JumpTarget|null;
/** Shown where the cause numbers would be: "Study-level", a node, or the group on a Methods sheet. */
place:string;
/** Owner, due date, status and the rest, as stored. */
values:Record<string,string>;
};
export const HAZOP_SOURCE='HAZOP';
export type SafeguardLopaUse={
sheetId:string;sheetNumber:number;title:string;layerId:string;layerName:string;
pfd:string;counted:boolean;reason:string|null;causeRef:string|null;sameCause:boolean;
};
export type SafeguardRow=ItemBase&{
lopaSheets:SafeguardLopaUse[];countedSheetCount:number;totalLopaLinkCount:number;
unlistedOnLopa:{sheetId:string;sheetNumber:number;title:string}[];
reuseScope:'none'|'causes'|'lopa'|'both';commonCauseReasons:string[];commonCauseWarning:string|null;worstRisk:RiskSummary|null;
distinctCauseCount:number;
};
export type ScenarioRow=NodeLoc&{
causeId:string;causeRecordId:string;ref:string;cause:string;consequence:string;ratings:Record<string,RiskSummary|null>;
before:RiskSummary|null;after:RiskSummary|null;safeguardRefs:string[];safeguardCount:number;
recommendationRefs:string[];recommendationCount:number;lopaSheets:LopaGapSummary[];
hasRecommendation:boolean;hasLopa:boolean;hasLopaGap:boolean;
/** True when the scenario's highest/effective rating lands in a matrix rank requiring action (rec or LOPA). */
isHighRisk:boolean;
};
export type StudyRegisters={
recommendations:RecommendationRow[];recommendationCustomColumns:CustomColumnDef[];
safeguards:SafeguardRow[];scenarios:ScenarioRow[];
highRiskScenarioCount:number;
causeCount:number;consequenceCount:number;
matrix:Matrix;stages:Named[];risks:RiskLevel[];
nodes:{id:string;number:number;name:string;inReport:boolean}[];
};
const norm=(t:string)=>t.trim().replace(/\s+/g,' ').toLowerCase();
const cmpRisk=(a:RiskSummary|null,b:RiskSummary|null):number=>
!a||!b?(!a&&!b?0:!a?-1:1):a.riskIndex-b.riskIndex||a.severityIndex-b.severityIndex||a.likelihoodIndex-b.likelihoodIndex;
const cmpRef=compareRefs;
const rCache=new WeakMap<Entries,{size:number;res:StudyRegisters}>();
export function buildRegisters(entries:Entries):StudyRegisters{
const hit=rCache.get(entries);
if(hit&&hit.size===entries.size)return hit.res;
const index=buildIndex(entries),m=matrixOf(entries),details=detailsOf(entries),lopaSetup=lopaOf(entries);
const rIdx=new Map(m.risks.map((r,i)=>[r.id,i])),rMap=new Map(m.risks.map((r)=>[r.id,r])),sIdx=new Map(m.severities.map((s,i)=>[s.id,i])),lIdx=new Map(m.likelihoods.map((l,i)=>[l.id,i]));
const hiIds=highActionRiskIds(m);
const sLen=m.stages.length,firstSt=m.stages[0],lastSt=sLen>1?m.stages[sLen-1]:undefined;
const nodes=index.nodes.map((n,i)=>({id:n.id,number:i+1,name:n.text||`Node ${i+1}`,inReport:details[nodeKey(n.id)]!=='out'}));
const rate=(e:Entry,st:Named):RiskSummary|null=>{
const rt=ratingOf(m,e,st.id),{worst:w,likelihood:l}=rt;
return w&&l?{stageId:st.id,stageName:st.name,riskId:w.risk.id,riskName:w.risk.name,riskColor:w.risk.color,riskIndex:rIdx.get(w.risk.id)??-1,severityCode:w.severity.code,severityName:w.severity.name,severityIndex:sIdx.get(w.severity.id)??-1,likelihoodCode:l.code,likelihoodName:l.name,likelihoodIndex:lIdx.get(l.id)??-1,label:ratingText(rt)}:null;
};
type Pre={ord:number;sum:LopaGapSummary;fromId:string;layer:Entry;pfd:string;counted:boolean;reason:string|null};
const lopaByCause=new Map<string,LopaGapSummary[]>(),layerMap=new Map<string,Pre[]>();
const addPre=(k:string,p:Pre)=>{const l=layerMap.get(k);if(l)l.push(p);else layerMap.set(k,[p]);};
let ord=0;
summarize(entries,index).forEach(({sheet,input,verdict:v},i)=>{
const sum:LopaGapSummary={
sheetId:sheet.id,sheetNumber:i+1,title:sheet.text||`LOPA ${i+1}`,state:v.state,shortAnswer:shortAnswer(v),
gapFactor:v.state==='short'?v.factor:null,sil:v.state==='short'?silFor(v.factor):null,reason:v.state==='incomplete'||v.state==='check'?v.reason:null,
};
const fromId=sheet.values[KEY.from]??'';
if(fromId){const gs=lopaByCause.get(fromId);if(gs)gs.push(sum);else lopaByCause.set(fromId,[sum]);}
const layers=rowsOf(index,sheet.id,'layer');
for(let j=0;j<layers.length;j++){
const layer=layers[j]!,inp=input.layers[j]!,reason=notCounted(inp,lopaSetup);
const pre:Pre={ord:ord++,sum,fromId,layer,pfd:asChance(inp.pfd)!==null?inp.pfd:'',counted:reason===null,reason};
if(layer.values[KEY.from])addPre(`i:${layer.values[KEY.from]}`,pre);
addPre(`w:${norm(layer.text)}`,pre);
}
});
const causeRefs=new Map<string,string>(),seenCauses=new Set<string>();
type Acc={ref:string;kind:ItemKind;item:Entry;causes:CauseRefInfo[];inReport:boolean;nodeIds:string[];nodeNames:string[];worst:(RiskSummary|null)[]};
const items=new Map<string,Acc>(),cnt={safeguard:0,recommendation:0},scenarios:ScenarioRow[]=[];
const addNode=(nm:(typeof nodes)[number])=>{
const nodeEntry=entries.get(nm.id);
if(!nodeEntry)return;
index.childrenOf(nm.id).forEach((dev,d)=>{
if(dev.kind!=='deviation')return;
const loc:NodeLoc={nodeId:nm.id,nodeNumber:nm.number,nodeName:nm.name,deviationId:dev.id,deviationName:dev.text,inReport:nm.inReport};
walkDeviation(entries,index,nodeEntry,nm.number,dev,d+1).forEach((slot)=>{
const {scenario:sc,ref,causeText:ct,consequence:cq,cause:causeRec}=slot;
seenCauses.add(causeRec.id);
causeRefs.set(sc.id,ref);
const ratings:Record<string,RiskSummary|null>={},stArr=m.stages.map((st)=>(ratings[st.id]=rate(sc,st)));
const sRefs:string[]=[],rRefs:string[]=[],lks=index.childrenOf(sc.id);
for(const kind of ['safeguard','recommendation'] as const)for(const lk of lks){
const it=lk.item?entries.get(lk.item):undefined;
if(it?.kind!==kind)continue;
const ci:CauseRefInfo={...loc,causeId:sc.id,causeRecordId:causeRec.id,ref,text:ct,consequence:cq,linkId:lk.id};
let acc=items.get(it.id);
if(acc){
acc.causes.push(ci);
if(nm.inReport)acc.inReport=true;
if(!acc.nodeIds.includes(nm.id)){acc.nodeIds.push(nm.id);acc.nodeNames.push(nm.name);}
for(let s=0;s<sLen;s++)if(stArr[s]&&(!acc.worst[s]||cmpRisk(stArr[s]!,acc.worst[s]!)>0))acc.worst[s]=stArr[s]!;
}else{
acc={ref:`${kind==='safeguard'?'S':'R'}${++cnt[kind]}`,kind,item:it,causes:[ci],inReport:nm.inReport,nodeIds:[nm.id],nodeNames:[nm.name],worst:stArr.slice()};
items.set(it.id,acc);
}
(kind==='safeguard'?sRefs:rRefs).push(acc.ref);
}
const shs=lopaByCause.get(sc.id)??[];
const before=firstSt?stArr[0]!:null,after=lastSt?stArr[sLen-1]!:null;
const eff=after??before;
const isHighRisk=Boolean((eff&&hiIds.has(eff.riskId))||(before&&hiIds.has(before.riskId)));
scenarios.push({...loc,causeId:sc.id,causeRecordId:causeRec.id,ref,cause:ct,consequence:cq,ratings,before,after,safeguardRefs:sRefs,safeguardCount:sRefs.length,recommendationRefs:rRefs,recommendationCount:rRefs.length,lopaSheets:shs,hasRecommendation:rRefs.length>0,hasLopa:shs.length>0,hasLopaGap:shs.some((g)=>g.state==='short'),isHighRisk});
});
});
};
// The order the report numbers them in: nodes it prints, the study and its nodes, Methods sheets, then the nodes left out.
const inNodes=nodes.filter((n)=>n.inReport),outNodes=nodes.filter((n)=>!n.inReport),outIds=new Set(outNodes.map((n)=>n.id));
const addPlaced=(out:boolean)=>{
for(const it of placedRecommendations(index)){
const at=placeOf(entries,index,it);
if(items.has(it.id)||outIds.has(at.nodeId)!==out)continue;
items.set(it.id,{ref:`R${++cnt.recommendation}`,kind:'recommendation',item:it,causes:[],inReport:!out,nodeIds:at.nodeId?[at.nodeId]:[],nodeNames:at.nodeId?[at.nodeName]:[],worst:m.stages.map(()=>null)});
}
};
inNodes.forEach(addNode);
addPlaced(false);
const methodRows=new Map(methodActionsOf(entries).map((a)=>[a.item.id,a]));
for(const a of methodRows.values())items.set(a.item.id,{ref:`R${++cnt.recommendation}`,kind:'recommendation',item:a.item,causes:[],inReport:true,nodeIds:[],nodeNames:[],worst:m.stages.map((st)=>rate({...a.item,...a.rated},st))});
outNodes.forEach(addNode);
addPlaced(true);
const customKeys=new Set<string>(),recommendations:RecommendationRow[]=[],safeguards:SafeguardRow[]=[];
for(const acc of items.values()){
const base:ItemBase={itemId:acc.item.id,ref:acc.ref,text:acc.item.text,primaryLinkId:acc.causes[0]?.linkId??null,causes:acc.causes,nodeIds:acc.nodeIds,nodeNames:acc.nodeNames,inReport:acc.inReport};
if(acc.kind==='recommendation'){
const worstByStage:Record<string,RiskSummary|null>={};
m.stages.forEach((st,s)=>{worstByStage[st.id]=acc.worst[s]!;});
const gapMap=new Map<string,LopaGapSummary>();
for(const c of acc.causes)for(const g of lopaByCause.get(c.causeId)??[])gapMap.set(g.sheetId,g);
const lopaGaps=[...gapMap.values()],customFields:Record<string,string>={};
for(const [k,v] of Object.entries(acc.item.values))if(v&&!isPlaceKey(k)){customKeys.add(k);customFields[k]=v;}
const worstBefore=firstSt?acc.worst[0]!:null,worstAfter=lastSt?acc.worst[sLen-1]!:null;
const driveRank=worstAfter??worstBefore;
const riskDef=driveRank?rMap.get(driveRank.riskId):undefined;
const suggestedDueDays=typeof riskDef?.suggestedDueDays==='number'?riskDef.suggestedDueDays:null;
const rawStatus=(acc.item.values.status??acc.item.values['rec.status']??acc.item.values['col.status']??'').trim();
const method=methodRows.get(acc.item.id),{[REC_KEY.source]:source,[REC_KEY.sourceId]:sourceId}=acc.item.values;
recommendations.push({...base,primaryLinkId:method?null:base.primaryLinkId??acc.item.id,
source:source||HAZOP_SOURCE,
sourceTarget:method?{view:'methodologies',assessmentId:method.assessmentId,groupId:method.groupId}:sourceId?{view:'checklists',checklistId:sourceId}:null,
place:method?method.groupName:isPlaced(acc.item)?placeOf(entries,index,acc.item).label:'',values:acc.item.values,
worstByStage,worstBefore,worstAfter,lopaGaps,hasLopaGap:lopaGaps.some((g)=>g.state==='short'),customFields,shared:acc.causes.length>1,suggestedDueDays,effectiveStatus:rawStatus||'Open'});
}else{
const cIds=new Set(acc.causes.map((c)=>c.causeId));
const distinctCauses=new Set(acc.causes.map((c)=>c.causeRecordId??c.causeId)).size;
const fH=layerMap.get(`i:${acc.item.id}`),wH=layerMap.get(`w:${norm(acc.item.text)}`);
const matched=fH&&wH?[...fH,...wH.filter((h)=>!fH.some((f)=>f.ord===h.ord))].sort((a,b)=>a.ord-b.ord):(fH??wH??[]);
const seenSh=new Set<string>(),cntSh=new Set<string>();
const lopaSheets:SafeguardLopaUse[]=matched.map((p)=>{
seenSh.add(p.sum.sheetId);if(p.counted)cntSh.add(p.sum.sheetId);
return {sheetId:p.sum.sheetId,sheetNumber:p.sum.sheetNumber,title:p.sum.title,layerId:p.layer.id,layerName:p.layer.text,pfd:p.pfd,counted:p.counted,reason:p.reason,causeRef:p.fromId?(causeRefs.get(p.fromId)??null):null,sameCause:cIds.has(p.fromId)};
});
const unl:{sheetId:string;sheetNumber:number;title:string}[]=[];
for(const c of acc.causes)for(const g of lopaByCause.get(c.causeId)??[])if(!seenSh.has(g.sheetId)){seenSh.add(g.sheetId);unl.push({sheetId:g.sheetId,sheetNumber:g.sheetNumber,title:g.title});}
if(unl.length>1)unl.sort((a,b)=>a.sheetNumber-b.sheetNumber);
// A27: Sharing a safeguard across consequences of the SAME cause is normal and NOT a cross-cause reuse warning.
const csc=cntSh.size,mc=distinctCauses>1,ml=csc>1,reasons:string[]=[];
if(ml)reasons.push(`Credited on ${csc} LOPA sheets (check independence / common-cause failure)`);
if(mc)reasons.push(distinctCauses===acc.causes.length?`Shared across ${distinctCauses} HAZOP causes`:`Shared across ${causeCountLabel(distinctCauses,acc.causes.length)}`);
safeguards.push({...base,lopaSheets,countedSheetCount:csc,totalLopaLinkCount:lopaSheets.length,unlistedOnLopa:unl,reuseScope:ml&&mc?'both':ml?'lopa':mc?'causes':'none',commonCauseReasons:reasons,commonCauseWarning:reasons.length?reasons.join(' · '):null,worstRisk:firstSt?acc.worst[0]!:null,distinctCauseCount:distinctCauses});
}
}
const sortedScenarios=sortScenarios(scenarios,'rank','desc');
const res:StudyRegisters={
recommendations,
recommendationCustomColumns:[...customKeys].sort().map((key)=>{const w=key.replace(/^(col\.|rec\.|meta\.)/,'').replace(/[_.-]+/g,' ').trim();return {key,label:w?w[0]!.toUpperCase()+w.slice(1):key};}),
safeguards,scenarios:sortedScenarios,
highRiskScenarioCount:sortedScenarios.filter((s)=>s.isHighRisk).length,
causeCount:seenCauses.size,consequenceCount:scenarios.length,
matrix:m,stages:m.stages,risks:m.risks,nodes,
};
rCache.set(entries,{size:entries.size,res});
return res;
}
const hasQ=(q:string|undefined,parts:string[])=>{const n=q?.trim().toLowerCase();return !n||parts.join(' ').toLowerCase().includes(n);};
const cHay=(cs:CauseRefInfo[])=>cs.map((c)=>`${c.ref} ${c.text} ${c.nodeName}`);
const gHay=(gs:LopaGapSummary[])=>gs.map((g)=>`LOPA ${g.sheetNumber} ${g.title} ${g.shortAnswer}`);
const sortBy=<T extends {ref:string}>(rows:T[],dir:SortDirection,fn:(a:T,b:T)=>number)=>{
const f=dir==='asc'?1:-1;
return [...rows].sort((a,b)=>fn(a,b)*f||cmpRef(a.ref,b.ref));
};
const itemCmp=(k:string,a:ItemBase,b:ItemBase)=>k==='ref'?cmpRef(a.ref,b.ref):k==='text'?a.text.localeCompare(b.text):k==='causeCount'?a.causes.length-b.causes.length:null;
const okIt=(r:ItemBase,f:{inReportOnly?:boolean;nodeId?:string})=>(!f.inReportOnly||r.inReport)&&(!f.nodeId||r.nodeIds.includes(f.nodeId));
export type RecommendationFilter={search?:string;source?:string;nodeId?:string;riskId?:string;status?:string;lopaGapOnly?:boolean;sharedOnly?:boolean;inReportOnly?:boolean};
export type RecommendationSortKey='ref'|'text'|'source'|'causeCount'|'worstBefore'|'worstAfter'|'lopaGap';
export const filterRecommendations=(rows:RecommendationRow[],f:RecommendationFilter={})=>rows.filter((r)=>okIt(r,f)&&(!f.riskId||r.worstBefore?.riskId===f.riskId)&&(!f.status||r.effectiveStatus===f.status)&&(!f.source||r.source===f.source)&&(!f.lopaGapOnly||r.hasLopaGap)&&(!f.sharedOnly||r.shared)&&hasQ(f.search,[r.ref,r.text,r.effectiveStatus,r.source,r.place,...cHay(r.causes),...gHay(r.lopaGaps),...Object.values(r.customFields)]));
export const sortRecommendations=(rows:RecommendationRow[],k:RecommendationSortKey,dir:SortDirection='asc')=>sortBy(rows,dir,(a,b)=>itemCmp(k,a,b)??(k==='source'?a.source.localeCompare(b.source):k==='worstBefore'?cmpRisk(a.worstBefore,b.worstBefore):k==='worstAfter'?cmpRisk(a.worstAfter,b.worstAfter):Number(a.hasLopaGap)-Number(b.hasLopaGap)||Math.max(0,...a.lopaGaps.map((g)=>g.gapFactor??0))-Math.max(0,...b.lopaGaps.map((g)=>g.gapFactor??0))));
export type SafeguardFilter={search?:string;nodeId?:string;warningsOnly?:boolean;lopaCountedOnly?:boolean;inReportOnly?:boolean};
export type SafeguardSortKey='ref'|'text'|'causeCount'|'countedLopa'|'warning';
const REUSE_RANK:Record<SafeguardRow['reuseScope'],number>={none:0,causes:1,lopa:2,both:3};
export const filterSafeguards=(rows:SafeguardRow[],f:SafeguardFilter={})=>rows.filter((r)=>okIt(r,f)&&(!f.warningsOnly||Boolean(r.commonCauseWarning))&&(!f.lopaCountedOnly||r.countedSheetCount>0)&&hasQ(f.search,[r.ref,r.text,...cHay(r.causes),...r.lopaSheets.map((s)=>`LOPA ${s.sheetNumber} ${s.title}`)]));
export const sortSafeguards=(rows:SafeguardRow[],k:SafeguardSortKey,dir:SortDirection='asc')=>sortBy(rows,dir,(a,b)=>itemCmp(k,a,b)??(k==='countedLopa'?a.countedSheetCount-b.countedSheetCount:REUSE_RANK[a.reuseScope]-REUSE_RANK[b.reuseScope]));
export type ScenarioFilter={search?:string;stageId?:string;riskId?:string;nodeId?:string;highRiskOnly?:boolean;missingRec?:boolean;missingLopa?:boolean;hasLopaGap?:boolean;inReportOnly?:boolean};
export type ScenarioSortKey='rank'|'ref'|'node'|'cause'|'safeguards'|'recommendations'|'lopa';
export const filterScenarios=(rows:ScenarioRow[],f:ScenarioFilter={})=>
rows.filter((r)=>{
if((f.inReportOnly&&!r.inReport)||(f.nodeId&&r.nodeId!==f.nodeId))return false;
if(f.highRiskOnly&&!r.isHighRisk)return false;
if(f.riskId){const rt=f.stageId?(r.ratings[f.stageId]??null):r.before;if(f.riskId==='unrated'?rt!==null:rt?.riskId!==f.riskId)return false;}
return (!f.missingRec||!r.hasRecommendation)&&(!f.missingLopa||!r.hasLopa)&&(!f.hasLopaGap||r.hasLopaGap)&&hasQ(f.search,[r.ref,r.nodeName,r.deviationName,r.cause,r.consequence,...r.safeguardRefs,...r.recommendationRefs,...gHay(r.lopaSheets)]);
});
export function sortScenarios(rows:ScenarioRow[],k:ScenarioSortKey,dir:SortDirection='desc',stageId?:string):ScenarioRow[]{
if(k!=='rank')return sortBy(rows,dir,(a,b)=>k==='ref'?cmpRef(a.ref,b.ref):k==='node'?a.nodeNumber-b.nodeNumber||cmpRef(a.ref,b.ref):k==='cause'?a.cause.localeCompare(b.cause):k==='safeguards'?a.safeguardCount-b.safeguardCount:k==='recommendations'?a.recommendationCount-b.recommendationCount:Number(a.hasLopaGap)-Number(b.hasLopaGap)||a.lopaSheets.length-b.lopaSheets.length);
const f=dir==='asc'?1:-1;
return [...rows].sort((a,b)=>{
const ra=stageId?(a.ratings[stageId]??null):a.before,rb=stageId?(b.ratings[stageId]??null):b.before;
return !ra&&!rb?cmpRef(a.ref,b.ref):!ra||!rb?(!ra?1:-1):cmpRisk(ra,rb)*f||cmpRef(a.ref,b.ref);
});
}
export {causeOf};
