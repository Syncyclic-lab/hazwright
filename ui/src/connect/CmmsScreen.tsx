import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Action } from '../study/api';
import {
  CMMS_PROVIDERS, buildCmmsRequest, cmmsProviderMeta, cmmsStatusOf, cmmsSyncValues, fetchCmmsTransport,
  loadCmmsConfig, loadCmmsConfigWithSecrets, maskHeadersForPreview, pushRecommendationToCmms,
  resetCmmsConfigWithSecrets, saveCmmsConfigWithSecrets, testCmmsConnection, validateCmmsConfig,
  type CmmsAuthMode, type CmmsConfig, type CmmsHttpMethod, type CmmsProviderId, type CmmsTransport,
} from './cmms';
import type { Entries } from '../study/model';
import { buildRegisters, HAZOP_SOURCE, type RecommendationRow } from '../worksheets/registers';
import { textOn } from '../study/risk';
import type { JumpTarget } from '../worksheets/search';
import { Button, Dialog } from '../shared/ui';
import './cmms.scss';

export type CmmsScreenProps = {
  entries: Entries; studyTitle?: string; transport?: CmmsTransport;
  onMarkSynced?: (itemId: string, values: Record<string, string>) => void | Promise<void>;
  onSend?: (action: Action) => void; onJump?: (target: JumpTarget) => void;
};

type RowState = { s: 'run' } | { s: 'ok'; id: string; url?: string } | { s: 'err'; msg: string };
type StrKey = { [K in keyof CmmsConfig]: CmmsConfig[K] extends string ? K : never }[keyof CmmsConfig];

const AUTH: Record<CmmsAuthMode, string> = { none: 'None', basic: 'Basic Auth', bearer: 'Bearer Token / PAT', apikey: 'Maximo API Key', maxauth: 'Maximo MAXAUTH', custom: 'Custom Header' };
const FIELDS: Partial<Record<CmmsProviderId, [string, string, StrKey, string][][]>> = {
  sap: [[['cmms-sap-type', 'Notification Type', 'sapNotificationType', 'M2'], ['cmms-sap-planner', 'Planner Group', 'sapPlannerGroup', 'P01']], [['cmms-sap-equip', 'Equipment', 'sapEquipment', 'Optional'], ['cmms-sap-csrf', 'x-csrf-token', 'csrfToken', 'Optional']]],
  maximo: [[['cmms-max-site', 'Site ID', 'maximoSiteId', 'BEDFORD'], ['cmms-max-wt', 'Work Type', 'maximoWorkType', 'CM']], [['cmms-max-asset', 'Asset Num', 'maximoAssetNum', 'Optional']]],
  jira: [[['cmms-jira-project', 'Project Key', 'jiraProjectKey', 'PHA'], ['cmms-jira-type', 'Issue Type', 'jiraIssueType', 'Task']], [['cmms-jira-labels', 'Labels', 'jiraLabels', 'hazwright,pha']]],
};
const SAMPLE: RecommendationRow = { itemId: 'sample', ref: 'R1', text: 'Verify PSV-101 sizing', primaryLinkId: null, causes: [], nodeIds: [], nodeNames: ['Node 1'], worstByStage: {}, worstBefore: null, worstAfter: null, lopaGaps: [], hasLopaGap: false, customFields: {}, shared: false, inReport: true, suggestedDueDays: null, effectiveStatus: 'Open', source: HAZOP_SOURCE, sourceTarget: null, place: '', values: {} };
const fmt = (s: string) => { const d = s ? new Date(s) : null; return !d || Number.isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };

const F = (p: { id: string; label: string; hint?: string; children: ReactNode }) => <div className="cmms-f cmms-col"><label htmlFor={p.id}>{p.label}</label>{p.children}{p.hint && <small>{p.hint}</small>}</div>;
const Inp = (p: { id: string; label: string; v: string; set: (v: string) => void; ph?: string; type?: string }) => <F id={p.id} label={p.label}><input id={p.id} type={p.type} value={p.v} onChange={(e) => p.set(e.target.value)} placeholder={p.ph} autoComplete="off" /></F>;
const Sel = (p: { id: string; label: string; v: string; opts: [string, string][]; set: (v: string) => void; hint?: string }) => <F id={p.id} label={p.label} hint={p.hint}><select id={p.id} value={p.v} onChange={(e) => p.set(e.target.value)}>{p.opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></F>;

export function CmmsScreen(props: CmmsScreenProps) {
  const [cfg, setCfg] = useState<CmmsConfig>(loadCmmsConfig);
  const [showSec, setShowSec] = useState(false);
  const [showPrev, setShowPrev] = useState(false);
  const [touched, setTouched] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<'test' | 'push' | null>(null);
  const [flt, setFlt] = useState<'all' | 'unsynced' | 'synced'>('all');
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [live, setLive] = useState<Record<string, RowState>>({});
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void loadCmmsConfigWithSecrets().then((loaded) => {
      if (active) setCfg(loaded);
    });
    return () => { active = false; };
  }, []);

  const recs = useMemo(() => buildRegisters(props.entries).recommendations, [props.entries]);
  const meta = cmmsProviderMeta(cfg.provider), cfgErr = validateCmmsConfig(cfg), tr = props.transport ?? fetchCmmsTransport;
  const studyMeta = useMemo(() => ({ studyTitle: props.studyTitle }), [props.studyTitle]);
  const put = <K extends keyof CmmsConfig>(k: K, v: CmmsConfig[K]) => { setTouched(true); setCfg((p) => ({ ...p, [k]: v })); };

  const rows = useMemo(() => recs.map((rec) => ({ rec, st: cmmsStatusOf(rec) })), [recs]);
  const nSync = useMemo(() => rows.filter((r) => r.st.synced).length, [rows]), nPend = rows.length - nSync;
  const vis = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter(({ rec, st }) => !((flt === 'unsynced' && st.synced) || (flt === 'synced' && !st.synced)) && (!s || [rec.ref, rec.text, rec.source, rec.place, st.ticketId, st.provider, ...rec.nodeNames, ...rec.causes.map((c) => `${c.ref} ${c.text} ${c.consequence}`)].join(' ').toLowerCase().includes(s)));
  }, [rows, flt, q]);

  const selRecs = useMemo(() => rows.filter(({ rec }) => sel[rec.itemId]).map((r) => r.rec), [rows, sel]);
  const prev = useMemo(() => {
    if (!showPrev) return null;
    const sm = selRecs[0] ?? vis[0]?.rec ?? recs[0] ?? SAMPLE, req = buildCmmsRequest(cfg, sm, studyMeta);
    let body = req.body;
    try { body = JSON.stringify(JSON.parse(req.body), null, 2); } catch { /* raw */ }
    return { method: req.method, url: req.url, headers: maskHeadersForPreview(req.headers), body, ref: sm.ref };
  }, [showPrev, cfg, selRecs, vis, recs, studyMeta]);

  const exec = async (m: 'test' | 'push', fn: (sig: AbortSignal) => Promise<void>) => {
    setBusy(m); void saveCmmsConfigWithSecrets(cfg);
    const c = new AbortController(); abort.current = c;
    try { await fn(c.signal); } finally { setBusy(null); abort.current = null; }
  };

  const allSel = vis.length > 0 && vis.every(({ rec }) => Boolean(sel[rec.itemId]));
  const secLbl = cfg.authMode === 'apikey' ? 'API Key' : cfg.authMode === 'bearer' ? 'Bearer Token' : cfg.provider === 'jira' ? 'Jira API Token' : 'Password';

  const savedCredentialsSummary = [
    `${meta.label} connector settings${cfg.endpoint.trim() ? ` (${cfg.endpoint.trim()})` : ''}`,
    cfg.username.trim() ? `${cfg.provider === 'jira' ? 'Atlassian Email' : 'Username'}: ${cfg.username.trim()}` : '',
    cfg.secret.trim() ? `${secLbl} (stored in OS credential store)` : '',
    cfg.csrfToken.trim() ? 'SAP x-csrf-token (stored in OS credential store)' : '',
    cfg.customHeaderValue.trim() ? `Custom header ${cfg.customHeaderName || 'X-Api-Key'} value (stored in OS credential store)` : '',
  ].filter(Boolean);

  const onTest = () => {
    setTouched(true);
    if (cfgErr) return;
    void exec('test', async (sig) => {
      setNote(null);
      try {
        const r = await testCmmsConnection(cfg, studyMeta, tr, sig);
        setNote(r.ok ? { ok: true, text: `Connected (${meta.shortLabel}): ${r.ticketId ?? 'OK'} (HTTP ${r.status}).` } : { ok: false, text: r.error ?? `HTTP ${r.status}` });
      } catch (e) { setNote({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
    });
  };

  const onPush = () => {
    setTouched(true);
    if (cfgErr) return;
    void exec('push', async (sig) => {
      for (const rec of selRecs) {
        if (sig.aborted) break;
        setLive((p) => ({ ...p, [rec.itemId]: { s: 'run' } }));
        try {
          const r = await pushRecommendationToCmms(cfg, rec, studyMeta, tr, sig);
          if (r.ok && r.ticketId) {
            const values = cmmsSyncValues({ ticketId: r.ticketId, ticketUrl: r.ticketUrl, provider: cfg.provider });
            if (props.onMarkSynced) await props.onMarkSynced(rec.itemId, values); else props.onSend?.({ do: 'setValues', id: rec.itemId, values });
            setLive((p) => ({ ...p, [rec.itemId]: { s: 'ok', id: r.ticketId!, url: r.ticketUrl } }));
            setSel((p) => { const n = { ...p }; delete n[rec.itemId]; return n; });
          } else setLive((p) => ({ ...p, [rec.itemId]: { s: 'err', msg: r.error ?? `HTTP ${r.status}` } }));
        } catch (e) {
          if ((e as Error)?.name === 'AbortError') break;
          setLive((p) => ({ ...p, [rec.itemId]: { s: 'err', msg: e instanceof Error ? e.message : String(e) } }));
        }
      }
    });
  };

  const cfgPane = <>
    <h2>Connector Configuration</h2>
    <div className="cmms-box note"><strong>BYOK &amp; Local-Only.</strong> Passwords and API tokens are stored in your OS credential store (never in <code>localStorage</code> or <code>.hazw</code>). Remote endpoints require <code>https://</code>.</div>
    <Sel id="cmms-provider" label="Connector" v={cfg.provider} opts={CMMS_PROVIDERS.map((p) => [p.id, p.label])} hint={meta.description} set={(v) => {
      const p = v as CmmsProviderId, m = cmmsProviderMeta(p);
      setTouched(true);
      setCfg((c) => ({ ...c, provider: p, endpoint: m.defaultEndpoint, authMode: m.defaultAuthMode })); setNote(null);
    }} />
    <Inp id="cmms-endpoint" label="Endpoint URL" v={cfg.endpoint} set={(v) => put('endpoint', v)} ph={meta.defaultEndpoint} />
    {FIELDS[cfg.provider]?.map((r, i) => {
      const cells = r.map(([id, l, k, ph]) => <Inp key={id} id={id} label={l} v={cfg[k]} set={(v) => put(k, v)} ph={ph} />);
      return r.length > 1 ? <div key={i} className="cmms-g2">{cells}</div> : cells[0];
    })}
    {cfg.provider === 'webhook' && <Sel id="cmms-wh-method" label="HTTP Method" v={cfg.webhookMethod} opts={[['POST', 'POST'], ['PUT', 'PUT'], ['PATCH', 'PATCH']]} set={(v) => put('webhookMethod', v as CmmsHttpMethod)} />}
    <Sel id="cmms-auth-mode" label="Authentication" v={cfg.authMode} opts={meta.supportedAuthModes.map((m) => [m, AUTH[m]])} set={(v) => put('authMode', v as CmmsAuthMode)} />
    {(cfg.authMode === 'basic' || cfg.authMode === 'maxauth') && <Inp id="cmms-username" label={cfg.provider === 'jira' ? 'Atlassian Email' : 'Username'} v={cfg.username} set={(v) => put('username', v)} ph={cfg.provider === 'jira' ? 'engineer@company.com' : 'service-user'} />}
    {(cfg.authMode === 'basic' || cfg.authMode === 'bearer' || cfg.authMode === 'apikey' || cfg.authMode === 'maxauth') && (
      <F id="cmms-secret" label={secLbl}><div className="cmms-sec"><input id="cmms-secret" type={showSec ? 'text' : 'password'} value={cfg.secret} onChange={(e) => put('secret', e.target.value)} placeholder="OS credential store…" autoComplete="off" /><Button kind="subtle" onClick={() => setShowSec((v) => !v)}>{showSec ? 'Hide' : 'Show'}</Button></div></F>
    )}
    {cfg.authMode === 'custom' && <div className="cmms-g2"><Inp id="cmms-custom-header-name" label="Header Name" v={cfg.customHeaderName} set={(v) => put('customHeaderName', v)} ph="X-Api-Key" /><Inp id="cmms-custom-header-val" label="Header Value" type={showSec ? 'text' : 'password'} v={cfg.customHeaderValue} set={(v) => put('customHeaderValue', v)} ph="Secret…" /></div>}
    {touched && cfgErr && <div className="cmms-msg">{cfgErr}</div>}
    {note && <div className={`cmms-msg${note.ok ? ' ok' : ''}`}>{note.text}</div>}
    <div className="cmms-bar">
      <Button kind="danger" onClick={() => setConfirmClear(true)}>Clear Keys</Button>
      <div className="cmms-row">
        <Button kind="subtle" onClick={() => setShowPrev((v) => !v)}>{showPrev ? 'Hide Payload' : 'Payload Preview'}</Button>
        <Button kind="secondary" disabled={busy === 'test'} onClick={onTest}>{busy === 'test' ? 'Testing…' : 'Test Connection'}</Button>
        <Button kind="primary" onClick={() => { setTouched(true); if (cfgErr) return; void saveCmmsConfigWithSecrets(cfg).then(() => setNote({ ok: true, text: 'Saved securely.' })); }}>Save</Button>
      </div>
    </div>
    {prev && <div className="cmms-box cmms-col" data-testid="cmms-payload-preview"><span className="cap">{prev.method} {prev.url} ({prev.ref})</span><pre>{JSON.stringify(prev.headers, null, 2)}</pre><span className="cap">JSON Body</span><pre>{prev.body}</pre></div>}
  </>;

  const renderRow = ({ rec, st }: (typeof vis)[number]) => {
    const ck = Boolean(sel[rec.itemId]), lv = live[rec.itemId];
    const effectiveTicket = lv?.s === 'ok' ? lv.id : st.ticketId;
    const effectiveUrl = (lv?.s === 'ok' ? (lv.url ?? '') : st.ticketUrl).trim();
    return (
      <tr key={rec.itemId} className={ck ? 'sel' : ''}>
        <td className="ck"><input type="checkbox" aria-label={`Select ${rec.ref}`} checked={ck} disabled={busy === 'push'} onChange={() => setSel((p) => ({ ...p, [rec.itemId]: !p[rec.itemId] }))} /></td>
        <td className="rf">{rec.ref}</td>
        <td>
          <div>{rec.text || '(no text)'}</div>
          <div className="cmms-meta">
            {rec.source !== HAZOP_SOURCE && <span>{rec.source}</span>}
            {rec.place ? <span>{rec.place}</span> : rec.nodeNames.length > 0 && <span>{rec.nodeNames.join(', ')}</span>}
            {rec.causes.map((c) => props.onJump ? <button key={`${c.causeId}-${c.linkId ?? ''}`} type="button" className="cmms-chip" title={`${c.nodeName} · ${c.deviationName}: ${c.text}${c.consequence ? ` → ${c.consequence}` : ''}`} onClick={() => props.onJump?.({ view: 'hazop', nodeId: c.nodeId, deviationId: c.deviationId, scenarioId: c.causeId, cell: `${c.causeId}:detail` })}>{c.ref}</button> : <span key={`${c.causeId}-${c.linkId ?? ''}`} className="cmms-chip">{c.ref}</span>)}
          </div>
        </td>
        <td>{rec.worstBefore ? <span className="cmms-tag" style={{ backgroundColor: rec.worstBefore.riskColor, color: textOn(rec.worstBefore.riskColor) }}>{rec.worstBefore.label}</span> : '—'}{rec.hasLopaGap && <div className="cmms-tag gap">LOPA Gap</div>}</td>
        <td className="st">
          {lv?.s === 'run' ? <span className="cmms-pill run">Pushing…</span> : effectiveTicket ? <>
            {effectiveUrl && /^https?:\/\//i.test(effectiveUrl) ? <a href={effectiveUrl} target="_blank" rel="noreferrer" className="cmms-pill ok" title={`Open ${effectiveTicket}`}>{effectiveTicket} ↗</a> : <span className="cmms-pill ok">{effectiveTicket}</span>}
            {(st.provider || st.syncedAt) && <div className="cmms-sub">{[st.provider && cmmsProviderMeta(st.provider as CmmsProviderId).shortLabel, fmt(st.syncedAt)].filter(Boolean).join(' · ')}</div>}
          </> : <span className="cmms-pill">Not synced</span>}
          {lv?.s === 'err' && <div className="cmms-err" title={lv.msg}>{lv.msg}</div>}
        </td>
      </tr>
    );
  };

  return (
    <div className="cmms-screen" data-testid="cmms-screen">
      <header className="cmms-bar cmms-head">
        <div><h1>CMMS &amp; Action Tracking Connectors</h1><p>Push PHA recommendations to SAP PM, IBM Maximo, Jira, or a REST webhook.</p></div>
        <div className="cmms-row">
          <span className="cmms-pill st">{rows.length} Recommendations</span>
          <span className="cmms-pill st warn">{nPend} Unsynced</span>
          <span className="cmms-pill st ok">{nSync} Synced</span>
        </div>
      </header>
      <div className="cmms-panes">
        <section className="cmms-cfg cmms-col" aria-label="Connector Configuration">{cfgPane}</section>
        <section className="cmms-main cmms-col" aria-label="Recommendations Sync Table">
          <div className="cmms-bar cmms-tools">
            <div className="cmms-row flt">
              <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…" aria-label="Filter recommendations" />
              <div className="seg" role="group" aria-label="Sync status filter">
                {([['all', `All (${rows.length})`], ['unsynced', `Unsynced (${nPend})`], ['synced', `Synced (${nSync})`]] as const).map(([m, l]) => <button key={m} type="button" className={flt === m ? 'on' : ''} onClick={() => setFlt(m)}>{l}</button>)}
              </div>
            </div>
            {busy === 'push' ? <Button kind="danger" onClick={() => abort.current?.abort()}>Stop Push</Button> : <Button kind="primary" disabled={!selRecs.length} onClick={onPush}>Push Selected to CMMS ({selRecs.length})</Button>}
          </div>
          <div className="cmms-wrap">
            {!vis.length ? <div className="cmms-empty">{!rows.length ? 'No recommendations yet.' : 'No matching recommendations.'}</div> : (
              <table className="cmms-tbl">
                <thead><tr><th className="ck"><input type="checkbox" aria-label="Select all visible recommendations" checked={allSel} onChange={() => setSel((p) => { const n = { ...p }; for (const { rec } of vis) { if (allSel) delete n[rec.itemId]; else n[rec.itemId] = true; } return n; })} /></th><th className="rf">Ref</th><th>Recommendation &amp; Context</th><th>Risk / LOPA</th><th className="st">CMMS Status</th></tr></thead>
                <tbody>{vis.map(renderRow)}</tbody>
              </table>
            )}
          </div>
        </section>
      </div>
      {confirmClear && (
        <Dialog
          title="Clear saved CMMS credentials?"
          primaryText="Clear Keys"
          secondaryText="Cancel"
          onPrimary={() => {
            setConfirmClear(false);
            setTouched(false);
            void resetCmmsConfigWithSecrets().then((c) => {
              setCfg(c);
              setNote({ ok: true, text: 'CMMS credentials cleared.' });
            });
          }}
          onSecondary={() => setConfirmClear(false)}
          onClose={() => setConfirmClear(false)}
        >
          <div className="cmms-col" style={{ gap: 8 }}>
            <p>This will permanently remove the following saved CMMS configuration and OS credential store entries:</p>
            <ul style={{ margin: 0, paddingLeft: 20 }}>
              {savedCredentialsSummary.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
            <p style={{ fontSize: 12, color: 'var(--hw-ink-2)' }}>
              Already synced ticket numbers in your study file will not be changed.
            </p>
          </div>
        </Dialog>
      )}
    </div>
  );
}
