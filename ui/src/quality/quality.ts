import {deviationStatusOf,isDeviationResolved,type DeviationStatus} from '../study/deviation-status';
import { isOpenAction, readTrackingField } from '../study/tracking';
import {cellName,layout,ownText,setupOf as hazopOf} from '../study/hazop';
import {asChance,causeOf,count,formatNumber,KEY,notCounted,rowsOf,setupOf as lopaOf,shortAnswer,summarize,unlisted} from '../study/lopa';
import {consequenceLetter,sameWording,type Entries,type Entry,type Index} from '../study/model';
import {evaluateSimpleRule,parseAndEvalFormula,qualityConfigOf,type ScenarioRuleContext} from './quality-rules';
import {statesNoCause} from '../study/no-cause';
import {deviationState,type DeviationState} from '../study/progress';
import {matrixOf,rankRequiresLopa,rankRequiresOwnerDueDate,rankRequiresRecommendation,ratingOf,type Level,type Rating} from '../study/risk';
import {filledCauseGroups,isBlankCauseGroup,locate,type CauseGroup} from '../study/study-walk';
import {isPlaced,placeOf} from '../study/recommendations';
import {unresolvedIndependenceWarnings} from '../study/tags';
export type FindingSeverity='error'|'warning'|'info';
export type FindingCategory='hazop'|'risk'|'lopa'|'revalidation';
export const SEVERITY_ORDER:FindingSeverity[]=['error','warning','info'];
export const CATEGORY_ORDER:FindingCategory[]=['hazop','risk','lopa','revalidation'];
export const SEVERITY_LABELS:Record<FindingSeverity,string>={error:'Error',warning:'Warning',info:'Info'};
export const CATEGORY_LABELS:Record<FindingCategory,string>={hazop:'HAZOP',risk:'Risk',lopa:'LOPA',revalidation:'Revalidation'};
import type {JumpTarget} from '../worksheets/search';
export type {JumpTarget};
export type FindingRule='empty-deviation'|'missing-consequence'|'missing-safeguard'|'orphan-recommendation'|'missing-risk'|'risk-increased'|'high-risk-unmitigated'|'matrix-requires-lopa'|'missing-owner-due'|'unreviewed-row'|'repeated-cause'|'lopa-unlisted-safeguard'|'lopa-unchecked-ipl'|'lopa-severity-mismatch'|'lopa-no-recommendation'|'lopa-bpcs-double-count'|'lopa-open-independence'|'lopa-aggressive-alarm-pfd'|'custom-rule';
export type Finding={id:string;rule:FindingRule;customRuleId?:string;severity:FindingSeverity;category:FindingCategory;title:string;detail:string;location:string;target:JumpTarget};
export type QualityCounts={total:number;error:number;warning:number;info:number;byCategory:Record<FindingCategory,number>};
/**
 * `causes` counts each cause once however many consequences it has; `consequences`
 * counts its sub-rows (scenarios). A cause has a consequence when every sub-row has
 * wording, and is fully rated when every sub-row is.
 */
export type HealthBreakdown={nodes:number;deviations:number;deviationsWithCauses:number;deviationsResolved:number;/** These three add up to `deviations`, and are counted as progress counts them. */deviationsDone:number;deviationsStarted:number;deviationsEmpty:number;causes:number;causesWithConsequence:number;causesFullyRated:number;consequences:number;consequencesWithText:number;consequencesFullyRated:number;/** Something is rated, but a severity, a frequency or a whole stage is missing. */consequencesPartlyRated:number;lopaSheets:number;lopaMet:number;lopaCheck:number;lopaShort:number;lopaIncomplete:number;score:number;
/** Rows that say no cause was found. They are not causes, so nothing above counts them. */
statedNoCause:number};
export type QualityAudit={findings:Finding[];counts:QualityCounts;health:HealthBreakdown};
export type QualityFilter={severity?:FindingSeverity|'all';category?:FindingCategory|'all';rule?:FindingRule|'all';query?:string;hideBulkNoise?:boolean};
export type RuleCount={rule:FindingRule;severity:FindingSeverity;count:number;label:string};
export type DeviationOverview={nodeId:string;nodeName:string;deviationId:string;deviationName:string;causeCount:number;consequenceCount:number;status:DeviationStatus;state:DeviationState};
const RANK:Record<FindingSeverity,number>={error:0,warning:1,info:2};
const BPCS_RE=/\b(bpcs|basic process control|control (?:loop|system|valve)|dcs|pid|auto(?:matic)? control|fic|lic|pic|tic|fcv|lcv|pcv|tcv)\b/i;
const PLC_RE=/\bplc\b/i,SIS_RE=/\b(sis|sif|safety instrumented|safety plc)\b/i;
const ALARM_RE=/\b(operator|alarm|human|manual (?:response|action|intervention|shutdown|isolation|trip)|alert|annunciat(?:or|ion)|high[- ]?(?:level|pressure|temp(?:erature)?|flow) alarm|low[- ]?(?:level|pressure|temp(?:erature)?|flow) alarm|lah|lal|pah|pal|tah|tal|fah|fal)\b/i;
const un=(s:string)=>`(unnamed ${s})`,UN_N=un('node'),UN_D=un('deviation'),UN_C='(no cause written)',RECS='Recommendations',qt=(s:string)=>`“${s}”`;
export const mentionsBpcs=(t:string):boolean=>Boolean(t.trim())&&(BPCS_RE.test(t)||(PLC_RE.test(t)&&!SIS_RE.test(t)));
export const isOperatorOrAlarmLayer=(t:string):boolean=>ALARM_RE.test(t);
/**
 * Returns true for an untouched blank cause: a cause record with no wording, no cause-side
 * values and only blank consequences, or a blank scenario row (no consequence, links or values).
 */
export function isBlankCause(index:Index,sc:Entry,entries?:Entries):boolean{
return isBlankCauseGroup(index,sc,entries);
}
const lbl=(e:Entry|undefined,fb:string)=>e?.text.trim()||fb;
const hz=(nodeId?:string,deviationId?:string,scenarioId?:string,cell?:string,sheetId?:string):JumpTarget=>({view:'hazop',...(nodeId&&{nodeId}),...(deviationId&&{deviationId}),...(scenarioId&&{scenarioId}),...(sheetId&&{sheetId}),...(cell&&{cell})});
export const healthLabel=(s:number,c:QualityCounts):string=>(c.error>0?'Action required':c.warning>0||s<95?'Needs attention':'Healthy');
/** Nobody has written anything the checks look at. Untouched deviations are then no news. */
export const nothingToCheck=({health:h,counts:c}:Pick<QualityAudit,'health'|'counts'>):boolean=>!(h.causes||h.statedNoCause||h.deviationsResolved||h.lopaSheets||c.error||c.warning);
/** Green only when there was something to check and nothing was found. */
export const qualityTone=(a:Pick<QualityAudit,'health'|'counts'>):'error'|'warn'|'ok'|'none'=>a.counts.error?'error':a.counts.warning?'warn':a.counts.info||nothingToCheck(a)?'none':'ok';
/** A count with what it is made of: "18 deviations: 2 done, 16 not started". The parts always add up. */
export type QualitySentence={total:string;parts:string;complete:boolean};
const sentence=(n:number,one:string,many:string,parts:[number,string][]):QualitySentence=>{
const some=parts.filter(([k])=>k>0);
return {total:`${n} ${n===1?one:many}`,parts:some.map(([k,w])=>`${k} ${w}`).join(', ')||'none yet',complete:n>0&&parts[0]![0]===n};
};
export const qualitySentences=(h:HealthBreakdown):QualitySentence[]=>[
sentence(h.deviations,'deviation','deviations',[[h.deviationsDone,'done'],[h.deviationsStarted,'started'],[h.deviationsEmpty,'not started']]),
sentence(h.consequences,'consequence','consequences',[[h.consequencesFullyRated,'rated'],[h.consequencesPartlyRated,'partly rated'],[h.consequences-h.consequencesFullyRated-h.consequencesPartlyRated,'not rated']]),
sentence(h.lopaSheets,'LOPA sheet','LOPA sheets',[[h.lopaMet,'met'],[h.lopaShort,'short'],[h.lopaCheck,'to check'],[h.lopaIncomplete,'incomplete']]),
];
export function qualitySummaryText(a:Pick<QualityAudit,'health'|'counts'>):string{
const c=a.counts;
if(nothingToCheck(a))return 'Nothing to check yet';
if(!c.total)return 'Quality: clean';
const p:string[]=[];
if(c.error)p.push(`${c.error} ${c.error===1?'error':'errors'}`);
if(c.warning)p.push(`${c.warning} ${c.warning===1?'warning':'warnings'}`);
if(c.info)p.push(`${c.info} info`);
return `Quality: ${p.join(', ')}`;
}
const RULE_LABELS:Record<FindingRule,[string,string]>={
'empty-deviation':['untouched deviation','untouched deviations'],
'missing-consequence':['rated row with no consequence','rated rows with no consequence'],
'missing-safeguard':['missing safeguard','missing safeguards'],
'orphan-recommendation':['recommendation with no cause or no words','recommendations with no cause or no words'],
'missing-risk':['incomplete risk rating','incomplete risk ratings'],
'risk-increased':['risk increase after safeguards','risk increases after safeguards'],
'high-risk-unmitigated':['high-risk consequence needing action','high-risk consequences needing action'],
'matrix-requires-lopa':['matrix rank requiring LOPA','matrix ranks requiring LOPA'],
'missing-owner-due':['recommendation missing owner/due date','recommendations missing owner/due date'],
'unreviewed-row':['unreviewed revalidation row','unreviewed revalidation rows'],
'repeated-cause':['cause typed twice','causes typed twice'],
'lopa-unlisted-safeguard':['LOPA sheet missing safeguards','LOPA sheets missing safeguards'],
'lopa-unchecked-ipl':['excluded LOPA layer','excluded LOPA layers'],
'lopa-severity-mismatch':['HAZOP/LOPA severity mismatch','HAZOP/LOPA severity mismatches'],
'lopa-no-recommendation':['LOPA gap without recommendation','LOPA gaps without recommendation'],
'lopa-bpcs-double-count':['BPCS independence issue','BPCS independence issues'],
'lopa-open-independence':['LOPA sheet with an open independence warning','LOPA sheets with an open independence warning'],
'lopa-aggressive-alarm-pfd':['aggressive alarm PFD','aggressive alarm PFDs'],
'custom-rule':['custom check finding','custom check findings'],
};
export type BuiltinRuleMeta={rule:Exclude<FindingRule,'custom-rule'>;label:string;category:FindingCategory;description:string};
export const BUILTIN_RULES:readonly BuiltinRuleMeta[]=[
{rule:'high-risk-unmitigated',label:'Matrix rank requires recommendation',category:'risk',description:'Flags scenarios whose Risk Matrix rank has “Needs recommendation” ticked without a recommendation or LOPA.'},
{rule:'matrix-requires-lopa',label:'Matrix rank requires LOPA',category:'risk',description:'Flags scenarios whose Risk Matrix rank has “Needs LOPA” ticked without a linked LOPA sheet.'},
{rule:'missing-owner-due',label:'Recommendation without owner or due date',category:'risk',description:'Flags every open recommendation that has no owner or no due date, and says when its Risk Matrix rank requires them.'},
{rule:'missing-risk',label:'Incomplete risk rating',category:'risk',description:'Flags a rating that has a severity without a frequency, or a frequency without a severity. A rating that is wholly blank is not flagged.'},
{rule:'risk-increased',label:'Risk increased after safeguards',category:'risk',description:'Flags scenarios whose risk rank increases between Before and After safeguards.'},
{rule:'missing-consequence',label:'Rated row with no consequence',category:'hazop',description:'Flags a row that has a risk rating while its consequence is blank or only a placeholder such as TBD. A row with no rating is not flagged.'},
{rule:'missing-safeguard',label:'Missing safeguards',category:'hazop',description:'Flags rated scenarios that have no safeguards listed. A row with no rating is not flagged.'},
{rule:'empty-deviation',label:'Untouched empty deviation',category:'hazop',description:'Flags deviations with no causes and no Reviewed / N/A status.'},
{rule:'repeated-cause',label:'Duplicate cause wording',category:'hazop',description:'Flags two separate causes with identical wording under the same deviation.'},
{rule:'orphan-recommendation',label:'Recommendation with no cause or no words',category:'hazop',description:'Flags recommendations that are not linked to a cause, whose cause was deleted, or that have no words.'},
{rule:'unreviewed-row',label:'Unreviewed revalidation row',category:'revalidation',description:'Flags rows missing a value in the Revalidation review column.'},
{rule:'lopa-unlisted-safeguard',label:'LOPA missing HAZOP safeguards',category:'lopa',description:'Flags LOPA sheets that omit safeguards linked to the source HAZOP scenario.'},
{rule:'lopa-unchecked-ipl',label:'Excluded LOPA protection layer',category:'lopa',description:'Flags LOPA layers excluded from credit due to missing PFD or unchecked IPL criteria.'},
{rule:'lopa-severity-mismatch',label:'HAZOP/LOPA severity mismatch',category:'lopa',description:'Flags LOPA sheets whose severity disagrees with the linked HAZOP scenario.'},
{rule:'lopa-no-recommendation',label:'Short/incomplete LOPA without recommendation',category:'lopa',description:'Flags short or incomplete LOPA sheets whose source HAZOP scenario has no recommendation.'},
{rule:'lopa-bpcs-double-count',label:'BPCS independence rule',category:'lopa',description:'Flags BPCS credited both as initiating event and IPL, or multiple BPCS IPLs.'},
{rule:'lopa-open-independence',label:'Open LOPA independence warning',category:'lopa',description:'Flags LOPA sheets that credit the same tag, loop or layer name twice, or share one with the initiating event, with no justification written.'},
{rule:'lopa-aggressive-alarm-pfd',label:'Aggressive operator/alarm PFD',category:'lopa',description:'Flags operator/alarm layers claiming PFD below 0.1 (RRF > 10).'},
];
export function ruleSummaryCounts(findings:Finding[]):RuleCount[]{
const map=new Map<FindingRule,{severity:FindingSeverity;count:number}>();
for(const f of findings){
const cur=map.get(f.rule);
if(cur){cur.count++;if(RANK[f.severity]<RANK[cur.severity])cur.severity=f.severity;}
else map.set(f.rule,{severity:f.severity,count:1});
}
return [...map.entries()].map(([rule,{severity,count:n}])=>{
const [sing,plur]=RULE_LABELS[rule];
return {rule,severity,count:n,label:`${n} ${n===1?sing:plur}`};
}).sort((a,b)=>RANK[a.severity]-RANK[b.severity]||b.count-a.count);
}
/** Findings of one check, and under it those of each node. */
export type FindingGroup={key:string;label:string;severity:FindingSeverity;count:number;nodes:{key:string;name:string;findings:Finding[]}[]};
/** A group with more findings than this starts closed. */
export const GROUP_OPEN_LIMIT=10;
/** One group for each check, worst first, then by size. Nodes stay in study order. */
export function groupFindings(findings:Finding[],nodes:readonly Entry[]):FindingGroup[]{
const order=new Map(nodes.map((n,i)=>[n.id,i])),byKey=new Map<string,Finding[]>();
for(const f of findings){
const key=f.customRuleId?`custom:${f.customRuleId}`:f.rule,l=byKey.get(key);
if(l)l.push(f);else byKey.set(key,[f]);
}
const groups=[...byKey].map(([key,fs]):FindingGroup=>{
const first=fs[0]!,words=RULE_LABELS[first.rule][fs.length===1?0:1],byNode=new Map<string,Finding[]>();
for(const f of fs){
const id=f.target.nodeId&&order.has(f.target.nodeId)?f.target.nodeId:'',l=byNode.get(id);
if(l)l.push(f);else byNode.set(id,[f]);
}
return {
key,label:first.customRuleId?first.title:words[0]!.toUpperCase()+words.slice(1),count:fs.length,
severity:fs.reduce<FindingSeverity>((a,f)=>RANK[f.severity]<RANK[a]?f.severity:a,first.severity),
nodes:[...byNode].sort(([a],[b])=>(order.get(a)??nodes.length)-(order.get(b)??nodes.length)).map(([id,list])=>({key:id,name:id?lbl(nodes[order.get(id)!],UN_N):'Whole study',findings:list})),
};
});
return groups.sort((a,b)=>RANK[a.severity]-RANK[b.severity]||b.count-a.count);
}
export function deviationOverviews(index:Index,entries?:Entries):DeviationOverview[]{
const out:DeviationOverview[]=[];
for(const n of index.nodes){
const nodeName=lbl(n,UN_N);
for(const d of index.childrenOf(n.id)){
if(d.kind!=='deviation')continue;
const groups=filledCauseGroups(index,d.id,entries);
let consequenceCount=0;
for(const g of groups)consequenceCount+=g.scenarios.length;
out.push({nodeId:n.id,nodeName,deviationId:d.id,deviationName:lbl(d,UN_D),causeCount:groups.length,consequenceCount,status:deviationStatusOf(d),state:deviationState(index,d)});
}
}
return out;
}
/** A cause box that says nothing was found, with nothing recorded against it either. */
const PLACEHOLDER_RE=/^(tbd|tba|tbc|to be (determined|confirmed|completed|added)|todo|to do|pending|xxx*)$/i;
/** False for a consequence that is blank, has no letters or digits, or is only a placeholder such as "TBD". */
export const consequenceSaysEnough=(text:string):boolean=>{
const t=text.trim().replace(/[.\s]+$/,'');
return /[\p{L}\p{N}]/u.test(t)&&!PLACEHOLDER_RE.test(t);
};
function foundNothing(index:Index,g:CauseGroup,phrases?:readonly string[]):boolean{
return statesNoCause(g.text,phrases)&&g.scenarios.every((sc)=>(!sc.detail.trim()||statesNoCause(sc.detail,phrases))&&!Object.keys(sc.values).some((k)=>k.startsWith('risk.'))&&!index.childrenOf(sc.id).some((lk)=>lk.item));
}
const worstSev=(sRank:Map<string,number>,r?:Rating):Level|undefined=>{
if(!r)return undefined;
if(r.worst)return r.worst.severity;
const ls=Object.values(r.severities);
return ls.length?ls.reduce((a,b)=>((sRank.get(b.id)??-1)>(sRank.get(a.id)??-1)?b:a)):undefined;
};
const aCache=new WeakMap<Entries,{size:number;byI:WeakMap<Index,Map<boolean,QualityAudit>>}>();
export function auditStudy(entries:Entries,index:Index,allowFormulas=true):QualityAudit{
let slot=aCache.get(entries);
if(slot&&slot.size===entries.size){const hit=slot.byI.get(index)?.get(allowFormulas);if(hit)return hit;}
else slot=undefined;
const fs:Finding[]=[],m=matrixOf(entries),hzSetup=hazopOf(entries),rc=hzSetup.columns.find((c)=>c.id==='review'),lp=lopaOf(entries);
const qCfg=qualityConfigOf(entries);
const disabled=new Set<string>(qCfg.disabledBuiltins);
const enabledCustomRules=qCfg.rules.filter((r)=>r.enabled&&(r.mode==='simple'||allowFormulas));
const allCols=enabledCustomRules.length?layout(hzSetup,m.stages):[];
const rRank=new Map(m.risks.map((r,i)=>[r.id,i])),sRank=new Map(m.severities.map((s,i)=>[s.id,i]));
const bSt=m.stages.find((s)=>s.id==='before')??m.stages[0];
const rawA=m.stages.find((s)=>s.id==='after')??(m.stages.length>1?m.stages[m.stages.length-1]:undefined);
const aSt=rawA&&rawA.id!==bSt?.id?rawA:undefined;
const add=(severity:FindingSeverity,category:FindingCategory,rule:FindingRule,sfx:string,title:string,detail:string,location:string,target:JumpTarget,customRuleId?:string)=>{
if(rule!=='custom-rule'&&disabled.has(rule))return;
fs.push({id:`${rule}:${sfx}`,rule,...(customRuleId?{customRuleId}:{}),severity,category,title,detail,location,target});
};
const wn=(c:FindingCategory,r:FindingRule,s:string,t:string,d:string,l:string,g:JumpTarget)=>add('warning',c,r,s,t,d,l,g);
const er=(c:FindingCategory,r:FindingRule,s:string,t:string,d:string,l:string,g:JumpTarget)=>add('error',c,r,s,t,d,l,g);
const ls=summarize(entries,index),lc=new Set<string>();
for(const {sheet} of ls)if(sheet.values[KEY.from])lc.add(sheet.values[KEY.from]!);
const rIds=index.items.recommendation.length?new Set(index.items.recommendation.map((r)=>r.id)):null,rL=new Map<string,Entry[]>();
if(rIds)for(const e of entries.values())if(e.kind==='link'&&e.item&&rIds.has(e.item)){const l=rL.get(e.item);if(l)l.push(e);else rL.set(e.item,[e]);}
const hasRecOn=(id:string)=>index.childrenOf(id).some((lk)=>Boolean(lk.item&&(rIds?rIds.has(lk.item):entries.get(lk.item)?.kind==='recommendation')));
const rankNeedsOwner=new Map<string,string>();
let noCause=0;
let devs=0,devsC=0,devsR=0,devsDone=0,devsStarted=0,devsE=0,causes=0,cCons=0,cRated=0,cons=0,consText=0,consRated=0,consPartly=0;
for(const n of index.nodes){
const nName=lbl(n,UN_N);
for(const d of index.childrenOf(n.id)){
if(d.kind!=='deviation')continue;
devs++;
const state=deviationState(index,d);
if(state==='done')devsDone++;else if(state==='started')devsStarted++;
const dName=lbl(d,UN_D),loc=`${nName} · ${dName}`,groups=filledCauseGroups(index,d.id,entries);
if(!groups.length){
if(isDeviationResolved(d))devsR++;
else{devsE++;add('info','hazop','empty-deviation',d.id,'Untouched empty deviation',`${qt(dName)} has no causes and is not marked as reviewed or not applicable.`,loc,hz(n.id,d.id));}
continue;
}
devsC++;
// A cause with several consequences is ONE cause. Only two separate cause records
// with the same wording are reported, so they can be merged.
const firstByWording:{text:string;id:string}[]=[];
for(const g of groups){
if(foundNothing(index,g,qCfg.noCausePhrases)){noCause++;continue;}
causes++;
const ct=g.text.trim()||UN_C,nSub=g.scenarios.length,first=g.scenarios[0];
if(g.text.trim()){
const prior=firstByWording.find((p)=>sameWording(p.text,g.text));
if(prior)add('info','hazop','repeated-cause',g.cause.id,'Same cause typed twice',`${qt(ct)} is entered as two separate causes. Use “Merge rows with the same cause” to keep it once with its consequences as sub-rows.`,loc,hz(n.id,d.id,first?.id,`${g.cause.id}:text`));
else firstByWording.push({text:g.text,id:g.cause.id});
}
let gCons=true,gRated=true;
g.scenarios.forEach((sc,k)=>{
cons++;
const letter=consequenceLetter(k,nSub),cq=sc.detail.trim(),hasCons=cq.length>0;
// "Cause" alone when it has one consequence; otherwise name the sub-row too.
const qCt=nSub>1?`${qt(ct)} (consequence ${letter}${hasCons?`: ${qt(cq)}`:''})`:qt(ct);
if(hasCons)consText++;else gCons=false;
const linkedSgs:Entry[]=[],linkedRecs:Entry[]=[];
for(const lk of index.childrenOf(sc.id))if(lk.item){const it=entries.get(lk.item);if(it?.kind==='recommendation')linkedRecs.push(it);else if(it?.kind==='safeguard')linkedSgs.push(it);}
const hasSg=linkedSgs.length>0,hasRec=linkedRecs.length>0;
let hasAny=false,allR=m.stages.length>0,bR:Rating|undefined,aR:Rating|undefined;
for(const st of m.stages){
const r=ratingOf(m,sc,st.id),hs=Object.keys(r.severities).length>0,hl=Boolean(r.likelihood);
if(r.worst||hl||hs)hasAny=true;
if(st.id===bSt?.id)bR=r;
if(st.id===aSt?.id)aR=r;
if(!r.worst){
allR=false;
// A rating nobody started is not a finding: only a half-entered one is.
if(hs||hl){
const why=hs&&!hl?`is missing likelihood for ${st.name}.`:!hs&&hl?`is missing severity for ${st.name}.`:`has an incomplete ${st.name} risk rating.`;
wn('risk','missing-risk',`${sc.id}:${st.id}`,`Incomplete ${st.name} risk rating`,`${qCt} ${why}`,loc,hz(n.id,d.id,sc.id,`${sc.id}:col:risk:${st.id}`));
}
}
}
// The owner's default: a row is checked once it carries a risk rating. Until then it raises nothing, whatever its consequence says.
if(hasAny&&!consequenceSaysEnough(cq))wn('hazop','missing-consequence',sc.id,hasCons?'Rated consequence is incomplete':nSub>1?'Rated consequence row is empty':'Rated cause missing consequence',hasCons?`${qCt} has a risk rating, but its consequence is only a placeholder.`:`${qCt} has a risk rating but no consequence recorded.`,loc,hz(n.id,d.id,sc.id,`${sc.id}:detail`));
if(allR)consRated++;else{gRated=false;if(hasAny)consPartly++;}
if(hasAny&&!hasSg)wn('hazop','missing-safeguard',sc.id,nSub>1?'Consequence has no safeguards':'Cause has no safeguards',`${qCt} has no safeguards recorded.`,loc,hz(n.id,d.id,sc.id,`add:safeguard:${sc.id}`));
if(bSt&&aSt&&bR?.worst&&aR?.worst&&(rRank.get(aR.worst.risk.id)??-1)>(rRank.get(bR.worst.risk.id)??-1)){
er('risk','risk-increased',sc.id,'Risk increased after safeguards',`${qCt} moves from ${bR.worst.severity.code}${bR.likelihood?.code??''} ${bR.worst.risk.name} (${bSt.name}) to ${aR.worst.severity.code}${aR.likelihood?.code??''} ${aR.worst.risk.name} (${aSt.name}).`,loc,hz(n.id,d.id,sc.id,`${sc.id}:col:risk:${aSt.id}`));
}
const effW=aR?.worst??bR?.worst,effS=aR?.worst?aSt:bSt;
// A25: Recommendation, LOPA, and Owner/Due Date requirements come directly from the Risk Matrix rank configuration.
if(effW&&effS){
if(rankRequiresRecommendation(m,effW.risk)&&!hasRec&&!lc.has(sc.id)){
er('risk','high-risk-unmitigated',sc.id,nSub>1?'High-risk consequence needs recommendation or LOPA':'High-risk cause needs recommendation or LOPA',`${qCt} is rated ${effW.risk.name} (${effS.name}), which requires a recommendation or linked LOPA sheet per the Risk Matrix.`,loc,hz(n.id,d.id,sc.id,`add:recommendation:${sc.id}`));
}
if(rankRequiresLopa(effW.risk)&&!lc.has(sc.id)){
er('risk','matrix-requires-lopa',sc.id,`Risk rank ${effW.risk.name} requires LOPA`,`${qCt} is rated ${effW.risk.name} (${effS.name}), which requires a linked LOPA sheet per the Risk Matrix.`,loc,hz(n.id,d.id,sc.id,`${sc.id}:detail`));
}
if(hasRec&&rankRequiresOwnerDueDate(m,effW.risk)){
for(const r of linkedRecs)if(!rankNeedsOwner.has(r.id))rankNeedsOwner.set(r.id,effW.risk.name);
}
}
if(rc&&!ownText(rc,sc).trim()&&!(g.cause!==sc&&ownText(rc,g.cause).trim()))wn('revalidation','unreviewed-row',sc.id,'Unreviewed revalidation row',`${qCt} has no value in the ${rc.name} column.`,loc,hz(n.id,d.id,sc.id,cellName(rc,sc.id)));
// A26: Evaluate user-defined Simple & Formula custom rules.
if(enabledCustomRules.length){
const wSev=worstSev(sRank,aR)??worstSev(sRank,bR);
const effL=(aR?.worst?aR.likelihood:bR?.likelihood)??aR?.likelihood??bR?.likelihood;
const colsMap:Record<string,string>={};
for(const c of allCols){
if(c.type==='risk'||c.builtin)continue;
const v=ownText(c,sc).trim()||(g.cause!==sc?ownText(c,g.cause).trim():'');
colsMap[c.id]=v;
colsMap[c.name]=v;
}
const ctx:ScenarioRuleContext={
node:nName,deviation:dName,cause:g.text.trim(),consequence:cq,
severityCode:wSev?.code??'',severityName:wSev?.name??'',severityRank:wSev?(sRank.get(wSev.id)??-1):-1,
likelihoodCode:effL?.code??'',likelihoodName:effL?.name??'',
beforeRisk:bR?.worst?.risk.name??'',afterRisk:aR?.worst?.risk.name??'',effectiveRisk:effW?.risk.name??'',
safeguardCount:linkedSgs.length,recommendationCount:linkedRecs.length,hasLopa:lc.has(sc.id),
hasOwner:linkedRecs.some((r)=>Boolean(readTrackingField(r.values,'owner'))),
hasDueDate:linkedRecs.some((r)=>Boolean(readTrackingField(r.values,'dueDate'))),
safeguards:linkedSgs.map((s)=>s.text).join('; '),recommendations:linkedRecs.map((r)=>r.text).join('; '),
columns:colsMap,
};
for(const rule of enabledCustomRules){
let flagged=false;
try{
flagged=rule.mode==='simple'?evaluateSimpleRule(rule,ctx):parseAndEvalFormula(rule.expression??'',ctx);
}catch{flagged=false;}
if(flagged){
add(rule.severity,rule.category,'custom-rule',`${rule.id}:${sc.id}`,rule.name,rule.message.trim()?`${qCt}: ${rule.message.trim()}`:`${qCt} matched custom check ${qt(rule.name)}.`,loc,hz(n.id,d.id,sc.id,`${sc.id}:detail`),rule.id);
}
}
}
});
if(gCons)cCons++;
if(gRated&&m.stages.length>0)cRated++;
}
}
}
for(const rec of index.items.recommendation){
const rt=rec.text.trim();
const placed=isPlaced(rec);
if(!placed&&!(index.usage.get(rec.id)??0)){
wn('hazop','orphan-recommendation',rec.id,!rt?'Recommendation with no words or cause':'Recommendation with no cause',!rt?'A recommendation has no words and is not linked to any cause.':`${qt(rt)} is not linked to any cause.`,RECS,hz());
continue;
}
let live:Entry|undefined,dang=0;
for(const lk of rL.get(rec.id)??[]){const p=lk.parent?entries.get(lk.parent):undefined;if(p?.kind==='scenario')live??=p;else dang++;}
if(dang>0&&!placed){
const rl=qt(rt||'(empty recommendation)');
wn('hazop','orphan-recommendation',`dangling:${rec.id}`,!live?'The cause of this recommendation was deleted':'Recommendation is linked to a deleted cause',!live?`${rl} is linked only to a deleted cause.`:`${rl} has ${dang} ${dang===1?'link':'links'} to a deleted cause.`,RECS,hz());
}
const at=live?locate(entries,live.id):undefined,dev=at?.deviation,n=at?.node;
const place=n&&dev?`${lbl(n,UN_N)} · ${lbl(dev,UN_D)}`:placed?placeOf(entries,index,rec).label:RECS,go=n&&dev&&live?hz(n.id,dev.id,live.id,`add:recommendation:${live.id}`):hz();
if(rt&&(live||placed)&&isOpenAction(rec.values)){
const noOwner=!readTrackingField(rec.values,'owner').trim(),lacks=[noOwner&&'owner',!readTrackingField(rec.values,'dueDate').trim()&&'due date'].filter(Boolean);
if(lacks.length){
const rank=rankNeedsOwner.get(rec.id);
wn('risk','missing-owner-due',rec.id,`Recommendation has no ${lacks.join(' or ')}`,`${qt(rt)} is open with no ${lacks.join(' or ')}.${rank?` Its risk rank, ${rank}, requires both.`:''}`,place,{view:'registers',nodeId:n?.id??(placeOf(entries,index,rec).nodeId||undefined),itemId:rec.id,field:noOwner?'owner':'dueDate'});
}
}
if(!rt&&live){
const lt=at?(at.cause.kind==='cause'?at.cause.text:at.scenario.text):'';
wn('hazop','orphan-recommendation',`empty:${rec.id}`,'Recommendation has no words',`A recommendation linked to ${qt(lt.trim()||UN_C)} has no words.`,place,go);
}
}
let lMet=0,lCheck=0,lShort=0,lInc=0;
for(const {sheet,input,verdict,independenceWarnings} of ls){
if(verdict.state==='met')lMet++;else if(verdict.state==='check')lCheck++;else if(verdict.state==='short')lShort++;else if(verdict.state==='incomplete')lInc++;
const from=causeOf(entries,sheet),st=lbl(sheet,un('LOPA sheet')),qSt=qt(st);
const loc=from?`LOPA · ${lbl(from.node,UN_N)} · ${lbl(from.deviation,UN_D)}`:`LOPA · ${st}`;
const baseT:JumpTarget=from?{view:'lopa',sheetId:sheet.id,nodeId:from.node.id,deviationId:from.deviation.id,scenarioId:from.cause.id}:{view:'lopa',sheetId:sheet.id};
const open=unresolvedIndependenceWarnings(independenceWarnings);
if(open.length){
const at=open[0]!.layerIds.find((id)=>!entries.get(id)?.values[KEY.independentNote]?.trim());
wn('lopa','lopa-open-independence',sheet.id,`LOPA sheet has ${open.length} open independence ${open.length===1?'warning':'warnings'}`,`${qSt}: ${open.map((w)=>w.message).join(' ')} Stop crediting the layer or record why it is independent.`,loc,at?{...baseT,cell:`${at}:${KEY.independentNote}`}:baseT);
}
const miss=unlisted(entries,index,sheet);
if(miss.length)wn('lopa','lopa-unlisted-safeguard',sheet.id,`LOPA missing ${miss.length} linked ${miss.length===1?'safeguard':'safeguards'}`,`Safeguards on the HAZOP cause not listed on ${qSt}: ${miss.map((s)=>lbl(s,un('safeguard'))).join(', ')}.`,loc,baseT);
if(from){
const lSev=m.severities[sRank.get(sheet.values[KEY.severity]??'')??-1];
if(lSev){
const bS=bSt?worstSev(sRank,ratingOf(m,from.cause,bSt.id)):undefined;
const hSev=bS??(aSt?worstSev(sRank,ratingOf(m,from.cause,aSt.id)):undefined),hSt=bS?bSt:aSt;
if(hSev&&hSt&&hSev.id!==lSev.id)er('lopa','lopa-severity-mismatch',sheet.id,'HAZOP and LOPA severity mismatch',`HAZOP rates ${hSev.code} ${hSev.name} (${hSt.name}), but ${qSt} uses ${lSev.code} ${lSev.name}.`,loc,baseT);
}
if((verdict.state==='short'||verdict.state==='incomplete')&&!hasRecOn(from.cause.id)){
const sh=verdict.state==='short',why=verdict.state==='short'?verdict.needs:verdict.reason;
add(sh?'error':'warning','lopa','lopa-no-recommendation',sheet.id,`${sh?'Short':'Incomplete'} LOPA sheet has no recommendation`,`${qSt} is ${shortAnswer(verdict).toLowerCase()} (${why}), and linked cause ${qt(from.text.trim()||UN_C)}${from.consequence.trim()&&from.cause!==from.causeEntry?` → ${qt(from.consequence.trim())}`:''} has no recommendation.`,loc,hz(from.node.id,from.deviation.id,from.cause.id,`add:recommendation:${from.cause.id}`,sheet.id));
}
}
const layers=rowsOf(index,sheet.id,'layer'),counted:Entry[]=[],bpcs:Entry[]=[];
for(let i=0;i<layers.length;i++){
const l=layers[i]!,why=notCounted(input.layers[i]!,lp);
if(why!==null)wn('lopa','lopa-unchecked-ipl',`${sheet.id}:${l.id}`,'LOPA layer excluded from credit',`Layer ${qt(lbl(l,un('layer')))} on ${qSt} is not counted (${why}).`,loc,{...baseT,cell:`${l.id}:${KEY.pfd}`});
else{counted.push(l);if(mentionsBpcs(l.text))bpcs.push(l);}
}
const ev=sheet.values[KEY.event]??'';
if(bpcs.length){
const names=bpcs.map((l)=>qt(l.text.trim())).join(', ');
if(mentionsBpcs(ev))er('lopa','lopa-bpcs-double-count',`ie:${sheet.id}`,'BPCS double-counted as initiator and layer',`Initiating event ${qt(ev.trim())} involves BPCS, and counted layer ${names} also relies on BPCS (CCPS / IEC 61511 independence rule).`,loc,baseT);
if(bpcs.length>1)er('lopa','lopa-bpcs-double-count',`multi:${sheet.id}`,`Multiple BPCS layers counted (${bpcs.length})`,`${qSt} takes credit for ${bpcs.length} BPCS layers (${names}). Confirm independence per CCPS / IEC 61511.`,loc,baseT);
}
for(const l of counted){
if(!isOperatorOrAlarmLayer(l.text))continue;
const pfd=asChance(l.values[KEY.pfd]??'');
if(pfd!==null&&pfd<0.1-1e-12)wn('lopa','lopa-aggressive-alarm-pfd',`${sheet.id}:${l.id}`,`Aggressive operator/alarm PFD (${formatNumber(pfd,lp.looks)})`,`Layer ${qt(l.text.trim())} claims PFD ${formatNumber(pfd,lp.looks)} (RRF ${count(1/pfd)}), stronger than the typical 0.1 limit (RRF 10) for operator/alarm response.`,loc,{...baseT,cell:`${l.id}:${KEY.pfd}`});
}
}
fs.sort((a,b)=>RANK[a.severity]-RANK[b.severity]);
const cs:QualityCounts={total:fs.length,error:0,warning:0,info:0,byCategory:{hazop:0,risk:0,lopa:0,revalidation:0}};
for(const f of fs){cs[f.severity]++;cs.byCategory[f.category]++;}
const res:QualityAudit={findings:fs,counts:cs,health:{nodes:index.nodes.length,deviations:devs,deviationsWithCauses:devsC,deviationsResolved:devsR,deviationsDone:devsDone,deviationsStarted:devsStarted,deviationsEmpty:devsE,causes,causesWithConsequence:cCons,causesFullyRated:cRated,consequences:cons,consequencesWithText:consText,consequencesFullyRated:consRated,consequencesPartlyRated:consPartly,lopaSheets:ls.length,lopaMet:lMet,lopaCheck:lCheck,lopaShort:lShort,lopaIncomplete:lInc,statedNoCause:noCause,score:Math.max(0,Math.min(100,100-(cs.error*12+cs.warning*5+cs.info)))}};
if(!slot){slot={size:entries.size,byI:new WeakMap()};aCache.set(entries,slot);}
let byAllow=slot.byI.get(index);
if(!byAllow){byAllow=new Map();slot.byI.set(index,byAllow);}
byAllow.set(allowFormulas,res);
return res;
}
export const BULK_NOISE_RULES: ReadonlySet<FindingRule> = new Set<FindingRule>([
  'empty-deviation',
  'unreviewed-row',
]);
export function filterFindings(fs:Finding[],f:QualityFilter):Finding[]{
const sev=f.severity??'all',cat=f.category??'all',rule=f.rule??'all',q=(f.query??'').trim().toLowerCase(),hideNoise=Boolean(f.hideBulkNoise);
return fs.filter((x)=>(!hideNoise||rule!=='all'||!BULK_NOISE_RULES.has(x.rule))&&(sev==='all'||x.severity===sev)&&(cat==='all'||x.category===cat)&&(rule==='all'||x.rule===rule)&&(!q||[x.title,x.detail,x.location,x.rule,CATEGORY_LABELS[x.category]].some((s)=>s.toLowerCase().includes(q))));
}
