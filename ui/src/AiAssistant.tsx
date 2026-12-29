// Bring-Your-Own Local & API AI Assistant slide-over panel.
// Offline-by-default: never sends any network request unless the user explicitly
// configures a provider and clicks Run or Test Connection.
// Review-before-apply: never mutates the study automatically.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AI_PROVIDERS,
  AI_TASKS,
  buildContextFromEntries,
  buildTaskPrompts,
  defaultAiConfig,
  fetchAiTransport,
  loadAiConfig,
  providerMeta,
  resetAiConfig,
  runAiTask,
  saveAiConfig,
  testAiConnection,
  validateAiConfig,
  type AiConfig,
  type AiProviderId,
  type AiProviderKind,
  type AiSuggestion,
  type AiTaskContext,
  type AiTaskId,
  type AiTaskResult,
  type AiTransport,
} from './ai';
import type { Entries, Index } from './model';
import { Button } from './ui';
import './ai.scss';

export type AiAssistantProps = {
  open: boolean;
  onClose: () => void;
  /** Direct context object, or leave undefined and pass `entries`/`index`/`focus`. */
  context?: AiTaskContext;
  entries?: Entries;
  index?: Index;
  focus?: { studyTitle?: string; nodeId?: string; deviationId?: string; causeId?: string };
  /** Injectable HTTP transport (defaults to `fetch`; Wave 2 can pass Tauri `api.aiRequest`). */
  transport?: AiTransport;
  /** Called ONLY when the user clicks "Apply to Study" on an individual suggestion card. */
  onApplySuggestion?: (suggestion: AiSuggestion, taskId: AiTaskId) => void | Promise<void>;
  /** Optional initial task selection. */
  initialTask?: AiTaskId;
};

type TabId = 'tasks' | 'setup';

export function AiAssistant(props: AiAssistantProps) {
  const [config, setConfig] = useState<AiConfig>(() => loadAiConfig());
  const [tab, setTab] = useState<TabId>(() => (validateAiConfig(loadAiConfig()) ? 'setup' : 'tasks'));

  // Tasks tab state
  const [taskId, setTaskId] = useState<AiTaskId>(props.initialTask ?? 'suggest-hazop');
  const [topic, setTopic] = useState('');
  const [drawings, setDrawings] = useState('');
  const [pidTags, setPidTags] = useState('');
  const [scribeNotes, setScribeNotes] = useState('');
  const [customPrompt, setCustomPrompt] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiTaskResult | null>(null);
  const [appliedIds, setAppliedIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Setup tab state
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testNotice, setTestNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!props.open) {
      abortRef.current?.abort();
      abortRef.current = null;
    }
  }, [props.open]);

  useEffect(() => {
    if (!props.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [props.open, props.onClose]);

  const baseContext = useMemo<AiTaskContext>(() => {
    if (props.context) return props.context;
    if (props.entries && props.index) {
      return buildContextFromEntries(props.entries, props.index, props.focus);
    }
    return {};
  }, [props.context, props.entries, props.index, props.focus]);

  const effectiveContext = useMemo<AiTaskContext>(
    () => ({
      ...baseContext,
      ...(drawings.trim() ? { drawings: drawings.trim() } : {}),
      ...(pidTags.trim() ? { pidTags: pidTags.trim() } : {}),
      ...(scribeNotes.trim() ? { scribeNotes: scribeNotes.trim() } : {}),
      ...(topic.trim() ? { topic: topic.trim() } : {}),
      ...(customPrompt.trim() ? { customPrompt: customPrompt.trim() } : {}),
    }),
    [baseContext, drawings, pidTags, scribeNotes, topic, customPrompt],
  );

  const preview = useMemo(() => buildTaskPrompts(taskId, effectiveContext), [taskId, effectiveContext]);
  const meta = providerMeta(config.provider);
  const activeTask = AI_TASKS.find((t) => t.id === taskId) ?? AI_TASKS[0];
  const configError = validateAiConfig(config);
  const transport = props.transport ?? fetchAiTransport;

  if (!props.open) return null;

  const statusPill = () => {
    if (!config.enabled || configError) return { label: 'Offline', cls: 'is-offline' };
    if (meta.kind === 'local') return { label: `Local · ${meta.label.replace(' (Local)', '')}`, cls: 'is-local' };
    return { label: `API · ${meta.label}`, cls: 'is-api' };
  };

  const pill = statusPill();

  const handleKindSwitch = (kind: AiProviderKind) => {
    if (meta.kind === kind) return;
    const first = AI_PROVIDERS.find((p) => p.kind === kind);
    if (!first) return;
    const next = { ...defaultAiConfig(first.id), enabled: config.enabled };
    setConfig(next);
    setTestNotice(null);
  };

  const handleProviderChange = (providerId: AiProviderId) => {
    const nextMeta = providerMeta(providerId);
    setConfig((prev) => ({
      ...prev,
      provider: providerId,
      endpoint: nextMeta.defaultEndpoint,
      model: nextMeta.defaultModel,
      apiKey: nextMeta.requiresApiKey ? prev.apiKey : '',
    }));
    setTestNotice(null);
  };

  const handleSaveConfig = () => {
    const next = { ...config, enabled: true };
    saveAiConfig(next);
    setConfig(next);
    setTestNotice({ kind: 'success', text: 'Settings saved locally on this device.' });
  };

  const handleResetConfig = () => {
    const fresh = resetAiConfig();
    setConfig(fresh);
    setResult(null);
    setError(null);
    setTestNotice({ kind: 'success', text: 'AI settings cleared. Assistant is offline.' });
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestNotice(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await testAiConnection(config, transport, controller.signal);
      const next = { ...config, enabled: true };
      saveAiConfig(next);
      setConfig(next);
      setTestNotice({
        kind: 'success',
        text: `Connected (${res.model || config.model}). Reply: "${res.reply.slice(0, 60)}"`,
      });
    } catch (err) {
      setTestNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
      abortRef.current = null;
    }
  };

  const handleRunTask = async () => {
    setError(null);
    setRunning(true);
    setAppliedIds({});
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const nextConfig = { ...config, enabled: true };
      saveAiConfig(nextConfig);
      setConfig(nextConfig);
      const res = await runAiTask(nextConfig, taskId, effectiveContext, transport, controller.signal);
      setResult(res);
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleApply = async (suggestion: AiSuggestion) => {
    if (!props.onApplySuggestion) return;
    await props.onApplySuggestion(suggestion, taskId);
    setAppliedIds((prev) => ({ ...prev, [suggestion.id]: true }));
  };

  const handleCopy = async (suggestion: AiSuggestion) => {
    const text = [suggestion.title, suggestion.body].filter(Boolean).join('\n');
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedId(suggestion.id);
      setTimeout(() => setCopiedId((cur) => (cur === suggestion.id ? null : cur)), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  const providersForKind = AI_PROVIDERS.filter((p) => p.kind === meta.kind);

  return (
    <div
      className="ai-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <aside className="ai-drawer" role="dialog" aria-label="AI Assistant" data-testid="ai-assistant">
        <header className="ai-header">
          <div className="ai-header-title">
            <h2>AI Assistant</h2>
            <span className={`ai-status-pill ${pill.cls}`}>{pill.label}</span>
          </div>
          <Button kind="subtle" aria-label="Close AI Assistant" onClick={props.onClose}>
            ✕
          </Button>
        </header>

        <nav className="ai-tabs" role="tablist" aria-label="AI Assistant sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'tasks'}
            className={`ai-tab${tab === 'tasks' ? ' active' : ''}`}
            onClick={() => setTab('tasks')}
          >
            PHA Tasks
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'setup'}
            className={`ai-tab${tab === 'setup' ? ' active' : ''}`}
            onClick={() => setTab('setup')}
          >
            Provider Setup
          </button>
        </nav>

        <div className="ai-body">
          {tab === 'tasks' ? (
            <>
              <div className="ai-privacy-banner">
                <strong>Offline by default &amp; review-before-apply.</strong> Nothing is sent until you click{' '}
                <strong>Run</strong>, and suggestions never modify your study unless you click{' '}
                <strong>Apply to Study</strong>.
              </div>

              {/* Active Study Context Strip */}
              <div className="ai-context-box">
                <span className="ai-context-label">Study Context</span>
                <div className="ai-context-row">
                  <strong>Node:</strong> {baseContext.nodeName || '(none selected)'}
                </div>
                {baseContext.deviationName && (
                  <div className="ai-context-row">
                    <strong>Deviation:</strong> {baseContext.deviationName}
                  </div>
                )}
                {baseContext.causeText && (
                  <div className="ai-context-row">
                    <strong>Cause:</strong> {baseContext.causeText}
                  </div>
                )}
              </div>

              {/* Task Picker */}
              <div className="ai-field">
                <label htmlFor="ai-task-select">PHA Task</label>
                <select
                  id="ai-task-select"
                  value={taskId}
                  onChange={(e) => {
                    setTaskId(e.target.value as AiTaskId);
                    setError(null);
                  }}
                >
                  {AI_TASKS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <span className="ai-field-hint">{activeTask.description}</span>
              </div>

              {activeTask.needsPidInput && (
                <>
                  <div className="ai-field">
                    <label htmlFor="ai-drawings-input">P&amp;ID Drawings (Optional override)</label>
                    <input
                      id="ai-drawings-input"
                      value={drawings}
                      onChange={(e) => setDrawings(e.target.value)}
                      placeholder={baseContext.drawings || 'e.g. PID-100-01 Rev 3, PID-100-02'}
                    />
                  </div>
                  <div className="ai-field">
                    <label htmlFor="ai-pid-tags-input">P&amp;ID Equipment &amp; Instrument Tags</label>
                    <input
                      id="ai-pid-tags-input"
                      value={pidTags}
                      onChange={(e) => setPidTags(e.target.value)}
                      placeholder={baseContext.pidTags || 'e.g. V-101, P-101A/B, FV-102, PSV-101, LSHH-103'}
                    />
                    <span className="ai-field-hint">
                      Suggests tailored deviations, Parking Lot pre-study questions, and likely equipment hazards.
                    </span>
                  </div>
                </>
              )}

              {activeTask.needsScribeNotes && (
                <div className="ai-field">
                  <label htmlFor="ai-scribe-notes">Rough Workshop Shorthand Notes</label>
                  <textarea
                    id="ai-scribe-notes"
                    className="ai-scribe-textarea"
                    value={scribeNotes}
                    onChange={(e) => setScribeNotes(e.target.value)}
                    placeholder={
                      'Paste rapid-fire notes, e.g.:\nFV-101 sticks closed -> P-101A deadheads -> seal leak/fire; ops sees FAL-101, PSV-101 on disch; rec: verify min-flow bypass sizing'
                    }
                  />
                  <span className="ai-field-hint">
                    Standardizes shorthand into Cause / Consequence / Safeguard / Recommendation cards ready for 1-click Apply.
                  </span>
                </div>
              )}

              {activeTask.needsTopic && (
                <div className="ai-field">
                  <label htmlFor="ai-topic-input">Topic / Equipment / Hazard Focus</label>
                  <input
                    id="ai-topic-input"
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="e.g. Centrifugal pump seal failure, API 521 relief valves, hydrogen compressor..."
                  />
                </div>
              )}

              {activeTask.isCustom && (
                <div className="ai-field">
                  <label htmlFor="ai-custom-prompt">Prompt</label>
                  <textarea
                    id="ai-custom-prompt"
                    value={customPrompt}
                    onChange={(e) => setCustomPrompt(e.target.value)}
                    placeholder="Ask anything about the selected node, deviation, safeguards, or LOPA layers..."
                  />
                </div>
              )}

              {/* Actions & Prompt Preview Toggle */}
              <div className="ai-actions-bar">
                <Button kind="subtle" onClick={() => setShowPreview((v) => !v)}>
                  {showPreview ? 'Hide Prompt Preview' : 'Preview Exact Prompt'}
                </Button>
                <div style={{ display: 'flex', gap: 6 }}>
                  {running ? (
                    <Button
                      kind="danger"
                      onClick={() => {
                        abortRef.current?.abort();
                        setRunning(false);
                      }}
                    >
                      Cancel
                    </Button>
                  ) : (
                    <Button
                      kind="primary"
                      disabled={Boolean(configError)}
                      onClick={() => void handleRunTask()}
                    >
                      Run {meta.kind === 'local' ? 'Locally' : 'via API'}
                    </Button>
                  )}
                </div>
              </div>

              {configError && (
                <div className="ai-banner-error">
                  {configError}{' '}
                  <button
                    type="button"
                    className="btn btn-subtle"
                    style={{ textDecoration: 'underline', padding: '0 4px', minHeight: 'auto' }}
                    onClick={() => setTab('setup')}
                  >
                    Open Provider Setup
                  </button>
                </div>
              )}

              {showPreview && (
                <div className="ai-prompt-preview" data-testid="ai-prompt-preview">
                  <span className="preview-section-label">Exact text that will be sent to {config.endpoint}:</span>
                  <span className="preview-section-label">System Prompt</span>
                  <pre>{preview.systemPrompt}</pre>
                  <span className="preview-section-label">User Prompt</span>
                  <pre>{preview.userPrompt}</pre>
                </div>
              )}

              {error && <div className="ai-banner-error">{error}</div>}

              {/* Structured Suggestions (Review-Before-Apply) */}
              {result && (
                <div className="ai-suggestions" data-testid="ai-suggestions">
                  <div className="ai-suggestions-head">
                    <h3>
                      Suggestions ({result.suggestions.length}) — Review Before Applying
                    </h3>
                    {result.usage && (result.usage.inputTokens || result.usage.outputTokens) && (
                      <span className="ai-usage">
                        {result.usage.inputTokens ?? 0} in / {result.usage.outputTokens ?? 0} out tokens
                      </span>
                    )}
                  </div>

                  {result.suggestions.map((sug) => {
                    const isApplied = Boolean(appliedIds[sug.id]);
                    const prepCat = sug.kind === 'pha-prep-item' ? sug.fields.category : '';
                    const prepBadgeCls =
                      prepCat === 'parking_lot_question'
                        ? 'is-parking'
                        : prepCat === 'equipment_hazard'
                          ? 'is-hazard'
                          : 'is-deviation';
                    const prepBadgeLabel =
                      prepCat === 'parking_lot_question'
                        ? 'Parking Lot'
                        : prepCat === 'equipment_hazard'
                          ? 'Equipment Hazard'
                          : 'Deviation';
                    return (
                      <article
                        key={sug.id}
                        className={`ai-suggestion-card${isApplied ? ' is-applied' : ''}`}
                      >
                        <div className="card-title">
                          {sug.kind === 'pha-prep-item' ? (
                            <>
                              <span className={`ai-prep-badge ${prepBadgeCls}`}>{prepBadgeLabel}</span>
                              {sug.fields.title || sug.title}
                            </>
                          ) : (
                            sug.title
                          )}
                        </div>
                        <div className="card-fields">
                          {Object.entries(sug.fields)
                            .filter(([key, value]) => Boolean(value) && !(sug.kind === 'pha-prep-item' && (key === 'category' || key === 'title')))
                            .map(([key, value]) => (
                              <div key={key} className="card-field-row">
                                <strong>{key.replace(/_/g, ' ')}:</strong>
                                {value}
                              </div>
                            ))}
                        </div>
                        <div className="card-actions">
                          <Button kind="subtle" onClick={() => void handleCopy(sug)}>
                            {copiedId === sug.id ? 'Copied' : 'Copy'}
                          </Button>
                          {props.onApplySuggestion && (
                            <Button
                              kind={isApplied ? 'secondary' : 'primary'}
                              disabled={isApplied}
                              onClick={() => void handleApply(sug)}
                            >
                              {isApplied ? 'Applied ✓' : 'Apply to Study'}
                            </Button>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            /* Provider Setup Tab */
            <>
              <div className="ai-privacy-banner">
                <strong>Bring Your Own AI.</strong> Use a 100% local model (Ollama, LM Studio) so no study data ever
                leaves your machine, or connect directly to your own API key (Anthropic, OpenAI, Gemini, OpenRouter).
                API keys are stored only in local browser storage and are never written to `.hazw` files.
              </div>

              <div className="ai-provider-kind-switch" role="radiogroup" aria-label="Provider mode">
                <button
                  type="button"
                  role="radio"
                  aria-checked={meta.kind === 'local'}
                  className={`ai-kind-btn${meta.kind === 'local' ? ' active' : ''}`}
                  onClick={() => handleKindSwitch('local')}
                >
                  <span>Local (On-Device)</span>
                  <span>Ollama, LM Studio, local OpenAI</span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={meta.kind === 'api'}
                  className={`ai-kind-btn${meta.kind === 'api' ? ' active' : ''}`}
                  onClick={() => handleKindSwitch('api')}
                >
                  <span>Cloud API (BYO Key)</span>
                  <span>Anthropic, OpenAI, Gemini, OpenRouter</span>
                </button>
              </div>

              <div className="ai-field">
                <label htmlFor="ai-provider-select">Provider</label>
                <select
                  id="ai-provider-select"
                  value={config.provider}
                  onChange={(e) => handleProviderChange(e.target.value as AiProviderId)}
                >
                  {providersForKind.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <span className="ai-field-hint">{meta.description}</span>
              </div>

              <div className="ai-field">
                <label htmlFor="ai-endpoint-input">Endpoint URL</label>
                <input
                  id="ai-endpoint-input"
                  value={config.endpoint}
                  onChange={(e) => setConfig((prev) => ({ ...prev, endpoint: e.target.value }))}
                  placeholder={meta.defaultEndpoint}
                />
              </div>

              <div className="ai-field">
                <label htmlFor="ai-model-input">Model Name</label>
                <input
                  id="ai-model-input"
                  value={config.model}
                  onChange={(e) => setConfig((prev) => ({ ...prev, model: e.target.value }))}
                  placeholder={meta.defaultModel}
                />
              </div>

              <div className="ai-field">
                <label htmlFor="ai-key-input">
                  API Key {meta.requiresApiKey ? '(Required)' : '(Optional for local endpoints)'}
                </label>
                <div className="ai-secret-row">
                  <input
                    id="ai-key-input"
                    type={showKey ? 'text' : 'password'}
                    value={config.apiKey}
                    onChange={(e) => setConfig((prev) => ({ ...prev, apiKey: e.target.value }))}
                    placeholder={meta.requiresApiKey ? 'Paste your API key…' : 'Leave blank if not required'}
                    autoComplete="off"
                  />
                  <Button kind="subtle" onClick={() => setShowKey((v) => !v)}>
                    {showKey ? 'Hide' : 'Show'}
                  </Button>
                </div>
              </div>

              <div className="ai-field-row">
                <div className="ai-field">
                  <label htmlFor="ai-temp-input">Temperature (0–2)</label>
                  <input
                    id="ai-temp-input"
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    value={config.temperature}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, temperature: Number(e.target.value) || 0 }))
                    }
                  />
                </div>
                <div className="ai-field">
                  <label htmlFor="ai-tokens-input">Max Tokens</label>
                  <input
                    id="ai-tokens-input"
                    type="number"
                    min={128}
                    max={8192}
                    step={128}
                    value={config.maxTokens}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, maxTokens: Number(e.target.value) || 1600 }))
                    }
                  />
                </div>
              </div>

              {testNotice && (
                <div className={testNotice.kind === 'success' ? 'ai-banner-success' : 'ai-banner-error'}>
                  {testNotice.text}
                </div>
              )}

              <div className="ai-actions-bar">
                <Button kind="danger" onClick={handleResetConfig}>
                  Reset / Go Offline
                </Button>
                <div style={{ display: 'flex', gap: 8 }}>
                  <Button
                    kind="secondary"
                    disabled={testing || Boolean(configError)}
                    onClick={() => void handleTestConnection()}
                  >
                    {testing ? 'Testing…' : 'Test Connection'}
                  </Button>
                  <Button kind="primary" onClick={handleSaveConfig}>
                    Save Settings
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
