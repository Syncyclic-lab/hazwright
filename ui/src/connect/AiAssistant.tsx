import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AI_PROVIDERS, AI_TASKS, buildContextFromEntries, buildTaskPrompts, defaultAiConfig, fetchAiTransport,
  loadAiConfig, loadAiConfigWithSecret, providerMeta, resetAiConfigWithSecret, runAiTask, saveAiConfigWithSecret,
  testAiConnection, validateAiConfig,
  type AiConfig, type AiProviderId, type AiProviderKind, type AiSuggestion, type AiTaskContext, type AiTaskId, type AiTaskResult, type AiTransport,
} from './ai';
import type { Entries, Index } from '../study/model';
import { Button } from '../shared/ui';
import './ai.scss';

export type AiAssistantProps = {
  open: boolean; onClose: () => void; context?: AiTaskContext; entries?: Entries; index?: Index;
  focus?: { studyTitle?: string; nodeId?: string; deviationId?: string; causeId?: string };
  transport?: AiTransport; onApplySuggestion?: (suggestion: AiSuggestion, taskId: AiTaskId) => void | Promise<void>; initialTask?: AiTaskId;
};

const PREP: Record<string, [string, string]> = { parking_lot_question: ['park', 'Parking Lot'], equipment_hazard: ['haz', 'Equipment Hazard'] };
const KINDS: [AiProviderKind, string, string][] = [['local', 'Local (On-Device)', 'Ollama, LM Studio, local'], ['api', 'Cloud API (BYO Key)', 'Anthropic, OpenAI, Gemini']];

const F = (p: { id: string; label: string; hint?: string; children: ReactNode }) => (
  <div className="ai-f ai-col"><label htmlFor={p.id}>{p.label}</label>{p.children}{p.hint && <small>{p.hint}</small>}</div>
);
const Inp = (p: { id: string; label: string; v: string | number; set: (v: string) => void; ph?: string; type?: string; min?: number; max?: number; step?: number }) => (
  <F id={p.id} label={p.label}><input id={p.id} type={p.type} min={p.min} max={p.max} step={p.step} value={p.v} placeholder={p.ph} onChange={(e) => p.set(e.target.value)} /></F>
);
const Sel = (p: { id: string; label: string; v: string; opts: { id: string; label: string }[]; set: (v: string) => void; hint?: string }) => (
  <F id={p.id} label={p.label} hint={p.hint}><select id={p.id} value={p.v} onChange={(e) => p.set(e.target.value)}>{p.opts.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></F>
);

export function AiAssistant(props: AiAssistantProps) {
  const [cfg, setCfg] = useState<AiConfig>(loadAiConfig);
  const [tab, setTab] = useState<'tasks' | 'setup'>(() => (validateAiConfig(loadAiConfig()) ? 'setup' : 'tasks'));
  const [taskId, setTaskId] = useState<AiTaskId>(props.initialTask ?? 'suggest-hazop');
  const [inp, setInp] = useState({ topic: '', drawings: '', pidTags: '', scribeNotes: '', customPrompt: '' });
  const [prev, setPrev] = useState(false);
  const [busy, setBusy] = useState<'run' | 'test' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<AiTaskResult | null>(null);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void loadAiConfigWithSecret().then((loaded) => {
      if (!active) return;
      setCfg(loaded);
      if (!validateAiConfig(loaded)) setTab('tasks');
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!props.open) { abort.current?.abort(); abort.current = null; return; }
    const fn = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); props.onClose(); } };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [props.open, props.onClose]);

  const base = useMemo(() => props.context ?? (props.entries && props.index ? buildContextFromEntries(props.entries, props.index, props.focus) : {}), [props.context, props.entries, props.index, props.focus]);
  const ctx = useMemo(() => {
    const out = { ...base };
    for (const k of ['drawings', 'pidTags', 'scribeNotes', 'topic', 'customPrompt'] as const) if (inp[k].trim()) out[k] = inp[k].trim();
    return out;
  }, [base, inp]);
  const prompts = useMemo(() => buildTaskPrompts(taskId, ctx), [taskId, ctx]);
  if (!props.open) return null;

  const meta = providerMeta(cfg.provider), task = AI_TASKS.find((t) => t.id === taskId) ?? AI_TASKS[0];
  const cfgErr = validateAiConfig(cfg), tr = props.transport ?? fetchAiTransport;
  const ready = Boolean(cfg.enabled && !cfgErr);
  const [pCls, pLbl] = !ready ? ['off', 'Offline'] : meta.kind === 'local' ? ['loc', `Local · ${meta.label.replace(' (Local)', '')}`] : ['api', `API · ${meta.label}`];
  const put = (k: keyof typeof inp) => (v: string) => setInp((p) => ({ ...p, [k]: v }));
  const patch = <K extends keyof AiConfig>(k: K, v: AiConfig[K]) => setCfg((p) => ({ ...p, [k]: v }));
  const saveOn = () => { const n = { ...cfg, enabled: true }; void saveAiConfigWithSecret(n); setCfg(n); return n; };

  const exec = async (m: 'run' | 'test', fn: (sig: AbortSignal) => Promise<void>) => {
    setBusy(m); const c = new AbortController(); abort.current = c;
    try { await fn(c.signal); } finally { setBusy(null); abort.current = null; }
  };

  const tasksView = <>
    <div className="ai-box note">
      {ready ? (
        <><strong>Offline by default.</strong> Sent only on <strong>Run</strong>; applied only on <strong>Apply to Study</strong>.</>
      ) : (
        <><strong>No AI provider configured.</strong> Install <strong>Ollama</strong> or <strong>LM Studio</strong> for local models, or add an API key in <strong>Provider Setup</strong>.</>
      )}
    </div>
    <div className="ai-box ai-col">
      <span className="cap">Study Context</span>
      {([['Node', base.nodeName || '(none)'], ['Deviation', base.deviationName], ['Cause', base.causeText], ['Consequence', base.consequenceText]] as const).map(([k, v]) => v && <div key={k} className="cut"><strong>{k}:</strong> {v}</div>)}
    </div>
    <Sel id="ai-task-select" label="PHA Task" v={taskId} opts={AI_TASKS} hint={task.description} set={(v) => { setTaskId(v as AiTaskId); setErr(null); }} />
    {task.needsPidInput && <><Inp id="ai-drawings-input" label="P&ID Drawings" v={inp.drawings} set={put('drawings')} ph={base.drawings || 'PID-100-01'} /><Inp id="ai-pid-tags-input" label="P&ID Tags" v={inp.pidTags} set={put('pidTags')} ph={base.pidTags || 'V-101, P-101A, PSV-101'} /></>}
    {task.needsScribeNotes && <F id="ai-scribe-notes" label="Workshop Shorthand"><textarea id="ai-scribe-notes" className="mono" value={inp.scribeNotes} onChange={(e) => put('scribeNotes')(e.target.value)} placeholder="FV-101 closed -> P-101 deadheads; FAL-101, PSV-101" /></F>}
    {task.needsTopic && <Inp id="ai-topic-input" label="Topic / Equipment Focus" v={inp.topic} set={put('topic')} ph="Pump seal failure, API 521..." />}
    {task.isCustom && <F id="ai-custom-prompt" label="Prompt"><textarea id="ai-custom-prompt" value={inp.customPrompt} onChange={(e) => put('customPrompt')(e.target.value)} placeholder="Ask about this node or LOPA..." /></F>}
    <div className="ai-bar">
      <Button kind="subtle" onClick={() => setPrev((v) => !v)}>{prev ? 'Hide Prompt Preview' : 'Preview Exact Prompt'}</Button>
      {busy === 'run' ? <Button kind="danger" onClick={() => { abort.current?.abort(); setBusy(null); }}>Cancel</Button> : !ready ? (
        <Button kind="primary" onClick={() => setTab('setup')}>Configure AI provider</Button>
      ) : (
        <Button kind="primary" disabled={Boolean(cfgErr)} onClick={() => void exec('run', async (sig) => {
          setErr(null); setDone({});
          try { setRes(await runAiTask(saveOn(), taskId, ctx, tr, sig)); }
          catch (e) { if ((e as Error)?.name !== 'AbortError') setErr(e instanceof Error ? e.message : String(e)); }
        })}>Run {meta.kind === 'local' ? 'Locally' : 'via API'}</Button>
      )}
    </div>
    {cfgErr && <div className="ai-msg">{cfgErr} <button type="button" className="btn btn-subtle lnk" onClick={() => setTab('setup')}>Open Provider Setup</button></div>}
    {prev && <div className="ai-box ai-col" data-testid="ai-prompt-preview"><span className="cap">System ({cfg.endpoint})</span><pre>{prompts.systemPrompt}</pre><span className="cap">User</span><pre>{prompts.userPrompt}</pre></div>}
    {err && <div className="ai-msg">{err}</div>}
    {res && (
      <div className="ai-list ai-col" data-testid="ai-suggestions">
        <div className="ai-bar">
          <h3>Suggestions ({res.suggestions.length})</h3>
          {res.usage && (res.usage.inputTokens || res.usage.outputTokens) && <small>{res.usage.inputTokens ?? 0} in / {res.usage.outputTokens ?? 0} out</small>}
        </div>
        {res.suggestions.map((s) => {
          const ok = Boolean(done[s.id]), [bc, bl] = PREP[s.fields.category] ?? ['dev', 'Deviation'];
          return (
            <article key={s.id} className={`ai-card ai-col${ok ? ' ok' : ''}`}>
              <div className="ttl">{s.kind === 'pha-prep-item' ? <><span className={`ai-pill prep ${bc}`}>{bl}</span>{s.fields.title || s.title}</> : s.title}</div>
              <div className="kv ai-col">
                {Object.entries(s.fields).filter(([k, v]) => Boolean(v) && !(s.kind === 'pha-prep-item' && (k === 'category' || k === 'title'))).map(([k, v]) => <div key={k}><strong>{k.replace(/_/g, ' ')}:</strong>{v}</div>)}
              </div>
              <div className="ft">
                <Button kind="subtle" onClick={async () => { try { await navigator.clipboard?.writeText([s.title, s.body].filter(Boolean).join('\n')); setCopied(s.id); setTimeout(() => setCopied((c) => (c === s.id ? null : c)), 1500); } catch { /* noop */ } }}>{copied === s.id ? 'Copied' : 'Copy'}</Button>
                {props.onApplySuggestion && <Button kind={ok ? 'secondary' : 'primary'} disabled={ok} onClick={async () => { await props.onApplySuggestion!(s, taskId); setDone((p) => ({ ...p, [s.id]: true })); }}>{ok ? 'Applied ✓' : 'Apply to Study'}</Button>}
              </div>
            </article>
          );
        })}
      </div>
    )}
  </>;

  const setupView = <>
    <div className="ai-box note"><strong>Bring Your Own AI.</strong> API keys are stored in your OS credential store (never in <code>localStorage</code> or <code>.hazw</code>). Remote endpoints require <code>https://</code>.</div>
    <div className="ai-g2" role="radiogroup" aria-label="Provider mode">
      {KINDS.map(([k, t, sub]) => (
        <button key={k} type="button" role="radio" aria-checked={meta.kind === k} className={`ai-kind ai-col${meta.kind === k ? ' on' : ''}`}
          onClick={() => { const f = meta.kind !== k && AI_PROVIDERS.find((p) => p.kind === k); if (f) { setCfg({ ...defaultAiConfig(f.id), enabled: cfg.enabled }); setNote(null); } }}><b>{t}</b><small>{sub}</small></button>
      ))}
    </div>
    <Sel id="ai-provider-select" label="Provider" v={cfg.provider} opts={AI_PROVIDERS.filter((p) => p.kind === meta.kind)} hint={meta.description} set={(v) => {
      const id = v as AiProviderId, m = providerMeta(id);
      setCfg((p) => ({ ...p, provider: id, endpoint: m.defaultEndpoint, model: m.defaultModel, apiKey: m.requiresApiKey ? p.apiKey : '' })); setNote(null);
    }} />
    <Inp id="ai-endpoint-input" label="Endpoint URL" v={cfg.endpoint} set={(v) => patch('endpoint', v)} ph={meta.defaultEndpoint} />
    <Inp id="ai-model-input" label="Model Name" v={cfg.model} set={(v) => patch('model', v)} ph={meta.defaultModel} />
    <F id="ai-key-input" label={`API Key ${meta.requiresApiKey ? '(Required)' : '(Optional)'}`}>
      <div className="ai-sec">
        <input id="ai-key-input" type={showKey ? 'text' : 'password'} value={cfg.apiKey} onChange={(e) => patch('apiKey', e.target.value)} placeholder={meta.requiresApiKey ? 'Paste API key…' : 'Optional'} autoComplete="off" />
        <Button kind="subtle" onClick={() => setShowKey((v) => !v)}>{showKey ? 'Hide' : 'Show'}</Button>
      </div>
    </F>
    <div className="ai-g2">
      <Inp id="ai-temp-input" label={cfg.provider === 'anthropic' ? 'Temperature (not sent to Claude)' : 'Temperature (0–2)'} type="number" min={0} max={2} step={0.1} v={cfg.temperature} set={(v) => patch('temperature', Number(v) || 0)} />
      <Inp id="ai-tokens-input" label="Max Tokens" type="number" min={128} max={8192} step={128} v={cfg.maxTokens} set={(v) => patch('maxTokens', Number(v) || 1600)} />
    </div>
    {cfgErr && <div className="ai-msg">{cfgErr}</div>}
    {note && <div className={`ai-msg${note.ok ? ' ok' : ''}`}>{note.text}</div>}
    <div className="ai-bar">
      <Button kind="danger" onClick={() => { void resetAiConfigWithSecret().then((c) => { setCfg(c); setRes(null); setErr(null); setNote({ ok: true, text: 'AI settings cleared.' }); }); }}>Reset / Go Offline</Button>
      <div className="ai-row">
        <Button kind="secondary" disabled={busy === 'test' || Boolean(cfgErr)} onClick={() => void exec('test', async (sig) => {
          setNote(null);
          try { const r = await testAiConnection(cfg, tr, sig); saveOn(); setNote({ ok: true, text: `Connected (${r.model || cfg.model}): "${r.reply.slice(0, 60)}"` }); }
          catch (e) { setNote({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
        })}>{busy === 'test' ? 'Testing…' : 'Test Connection'}</Button>
        <Button kind="primary" disabled={Boolean(cfgErr)} onClick={() => { saveOn(); setNote({ ok: true, text: 'Saved securely.' }); }}>Save Settings</Button>
      </div>
    </div>
  </>;

  return (
    <div className="ai-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <aside className="ai-drawer" role="dialog" aria-label="AI Assistant" data-testid="ai-assistant">
        <header className="ai-bar ai-head">
          <div className="ai-row"><h2>AI Assistant</h2><span className={`ai-pill ${pCls}`}>{pLbl}</span></div>
          <Button kind="subtle" aria-label="Close AI Assistant" onClick={props.onClose}>✕</Button>
        </header>
        <nav className="ai-tabs" role="tablist" aria-label="AI Assistant sections">
          {([['tasks', 'PHA Tasks'], ['setup', 'Provider Setup']] as const).map(([id, l]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{l}</button>
          ))}
        </nav>
        <div className="ai-body ai-col">{tab === 'tasks' ? tasksView : setupView}</div>
      </aside>
    </div>
  );
}
