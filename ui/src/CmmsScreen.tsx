// Two-pane CMMS & Action Tracking Connectors screen:
// Left: BYOK Connector Configuration (SAP PM, IBM Maximo, Jira, Generic Webhook) + Test & Payload Preview.
// Right: Recommendations Sync Table with multi-select, filter, live push status, and external ticket badges.

import { useMemo, useRef, useState } from 'react';
import type { Action } from './api';
import {
  CMMS_PROVIDERS,
  buildCmmsRequest,
  cmmsProviderMeta,
  cmmsStatusOf,
  cmmsSyncValues,
  fetchCmmsTransport,
  loadCmmsConfig,
  maskHeadersForPreview,
  pushRecommendationToCmms,
  resetCmmsConfig,
  saveCmmsConfig,
  testCmmsConnection,
  validateCmmsConfig,
  type CmmsAuthMode,
  type CmmsConfig,
  type CmmsHttpMethod,
  type CmmsProviderId,
  type CmmsTransport,
} from './cmms';
import type { Entries } from './model';
import { buildRegisters, type RecommendationRow } from './registers';
import { textOn } from './risk';
import type { JumpTarget } from './search';
import { Button } from './ui';
import './cmms.scss';

export type CmmsScreenProps = {
  entries: Entries;
  studyTitle?: string;
  /** Injectable HTTP transport (defaults to `fetch`; Wave 2 wires Tauri `api.aiRequest`). */
  transport?: CmmsTransport;
  /** Persist CMMS ticket metadata onto a recommendation entry via `Action::SetValues`. */
  onMarkSynced?: (itemId: string, values: Record<string, string>) => void | Promise<void>;
  /** Optional fallback action dispatcher if `onMarkSynced` is not supplied. */
  onSend?: (action: Action) => void;
  /** Optional navigation callback for linked HAZOP causes. */
  onJump?: (target: JumpTarget) => void;
};

type SyncFilter = 'all' | 'unsynced' | 'synced';

type RowPushState =
  | { state: 'idle' }
  | { state: 'pushing' }
  | { state: 'success'; ticketId: string; ticketUrl?: string }
  | { state: 'error'; message: string };

const AUTH_LABELS: Record<CmmsAuthMode, string> = {
  none: 'None (No Auth)',
  basic: 'Basic Auth (Username / Email + Token)',
  bearer: 'Bearer Token / PAT',
  apikey: 'Maximo API Key (apikey header)',
  maxauth: 'Maximo MAXAUTH (Base64 user:pass)',
  custom: 'Custom Header',
};

function formatSyncTime(iso: string): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso;
  }
}

export function CmmsScreen(props: CmmsScreenProps) {
  const [config, setConfig] = useState<CmmsConfig>(() => loadCmmsConfig());
  const [showSecret, setShowSecret] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [configNotice, setConfigNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const [filterMode, setFilterMode] = useState<SyncFilter>('all');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [pushing, setPushing] = useState(false);
  const [rowStates, setRowStates] = useState<Record<string, RowPushState>>({});

  const abortRef = useRef<AbortController | null>(null);

  const registers = useMemo(() => buildRegisters(props.entries), [props.entries]);
  const recommendations = registers.recommendations;
  const meta = cmmsProviderMeta(config.provider);
  const configError = validateCmmsConfig(config);
  const transport = props.transport ?? fetchCmmsTransport;
  const studyMeta = useMemo(() => ({ studyTitle: props.studyTitle }), [props.studyTitle]);

  const rowsWithStatus = useMemo(
    () =>
      recommendations.map((rec) => {
        const entry = props.entries.get(rec.itemId);
        const status = cmmsStatusOf(entry);
        return { rec, status };
      }),
    [recommendations, props.entries],
  );

  const syncedCount = useMemo(() => rowsWithStatus.filter((r) => r.status.synced).length, [rowsWithStatus]);
  const unsyncedCount = rowsWithStatus.length - syncedCount;

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rowsWithStatus.filter(({ rec, status }) => {
      if (filterMode === 'unsynced' && status.synced) return false;
      if (filterMode === 'synced' && !status.synced) return false;
      if (q) {
        const hay = [
          rec.ref,
          rec.text,
          status.ticketId,
          status.provider,
          ...rec.nodeNames,
          ...rec.causes.map((c) => `${c.ref} ${c.text}`),
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rowsWithStatus, filterMode, search]);

  const selectedRecs = useMemo(
    () => rowsWithStatus.filter(({ rec }) => selectedIds[rec.itemId]).map((r) => r.rec),
    [rowsWithStatus, selectedIds],
  );

  const previewRec: RecommendationRow | null = selectedRecs[0] ?? visibleRows[0]?.rec ?? recommendations[0] ?? null;

  const payloadPreview = useMemo(() => {
    if (!showPreview) return null;
    const sample: RecommendationRow = previewRec ?? {
      itemId: 'sample',
      ref: 'R1',
      text: 'Verify PSV-101 relief sizing for blocked outlet case',
      primaryLinkId: null,
      causes: [],
      nodeIds: [],
      nodeNames: ['Node 1: Feed Drum'],
      worstByStage: {},
      worstBefore: null,
      worstAfter: null,
      lopaGaps: [],
      hasLopaGap: false,
      customFields: {},
      shared: false,
      inReport: true,
    };
    const req = buildCmmsRequest(config, sample, studyMeta);
    let prettyBody = req.body;
    try {
      prettyBody = JSON.stringify(JSON.parse(req.body), null, 2);
    } catch {
      // Keep raw body
    }
    return {
      method: req.method,
      url: req.url,
      headers: maskHeadersForPreview(req.headers),
      body: prettyBody,
      ref: sample.ref,
    };
  }, [showPreview, config, previewRec, studyMeta]);

  const handleProviderChange = (provider: CmmsProviderId) => {
    const nextMeta = cmmsProviderMeta(provider);
    setConfig((prev) => ({
      ...prev,
      provider,
      endpoint: nextMeta.defaultEndpoint,
      authMode: nextMeta.defaultAuthMode,
    }));
    setConfigNotice(null);
  };

  const handleSaveConfig = () => {
    saveCmmsConfig(config);
    setConfigNotice({ kind: 'success', text: 'Connector settings saved locally on this device (not in .hazw).' });
  };

  const handleResetConfig = () => {
    const fresh = resetCmmsConfig();
    setConfig(fresh);
    setConfigNotice({ kind: 'success', text: 'CMMS credentials cleared from local storage.' });
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setConfigNotice(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      saveCmmsConfig(config);
      const res = await testCmmsConnection(config, studyMeta, transport, controller.signal);
      if (res.ok) {
        setConfigNotice({
          kind: 'success',
          text: `Connected (${meta.shortLabel}). External ref: ${res.ticketId ?? 'OK'} (HTTP ${res.status}).`,
        });
      } else {
        setConfigNotice({ kind: 'error', text: res.error ?? `Connection failed (HTTP ${res.status}).` });
      }
    } catch (err) {
      setConfigNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
      abortRef.current = null;
    }
  };

  const persistSynced = async (itemId: string, values: Record<string, string>) => {
    if (props.onMarkSynced) {
      await props.onMarkSynced(itemId, values);
    } else if (props.onSend) {
      props.onSend({ do: 'setValues', id: itemId, values });
    }
  };

  const handlePushSelected = async () => {
    if (!selectedRecs.length || configError) return;
    setPushing(true);
    saveCmmsConfig(config);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      for (const rec of selectedRecs) {
        if (controller.signal.aborted) break;
        setRowStates((prev) => ({ ...prev, [rec.itemId]: { state: 'pushing' } }));
        try {
          const res = await pushRecommendationToCmms(config, rec, studyMeta, transport, controller.signal);
          if (res.ok && res.ticketId) {
            const values = cmmsSyncValues({
              ticketId: res.ticketId,
              ticketUrl: res.ticketUrl,
              provider: config.provider,
            });
            await persistSynced(rec.itemId, values);
            setRowStates((prev) => ({
              ...prev,
              [rec.itemId]: { state: 'success', ticketId: res.ticketId!, ticketUrl: res.ticketUrl },
            }));
            setSelectedIds((prev) => {
              const next = { ...prev };
              delete next[rec.itemId];
              return next;
            });
          } else {
            setRowStates((prev) => ({
              ...prev,
              [rec.itemId]: { state: 'error', message: res.error ?? `HTTP ${res.status}` },
            }));
          }
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') break;
          setRowStates((prev) => ({
            ...prev,
            [rec.itemId]: { state: 'error', message: err instanceof Error ? err.message : String(err) },
          }));
        }
      }
    } finally {
      setPushing(false);
      abortRef.current = null;
    }
  };

  const toggleSelect = (itemId: string) => {
    setSelectedIds((prev) => ({ ...prev, [itemId]: !prev[itemId] }));
  };

  const allVisibleSelected =
    visibleRows.length > 0 && visibleRows.every(({ rec }) => Boolean(selectedIds[rec.itemId]));

  const toggleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => {
        const next = { ...prev };
        for (const { rec } of visibleRows) delete next[rec.itemId];
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = { ...prev };
        for (const { rec } of visibleRows) next[rec.itemId] = true;
        return next;
      });
    }
  };

  return (
    <div className="cmms-screen" data-testid="cmms-screen">
      <header className="cmms-header">
        <div className="cmms-header-left">
          <h1>CMMS &amp; Action Tracking Connectors</h1>
          <p>Push PHA recommendations to SAP PM, IBM Maximo, Jira, or a custom REST webhook using your own credentials.</p>
        </div>
        <div className="cmms-summary-pills">
          <span className="cmms-stat-pill">{rowsWithStatus.length} Recommendations</span>
          <span className="cmms-stat-pill is-pending">{unsyncedCount} Unsynced</span>
          <span className="cmms-stat-pill is-synced">{syncedCount} Synced</span>
        </div>
      </header>

      <div className="cmms-panes">
        {/* Left Pane: Connector Configuration */}
        <section className="cmms-config-pane" aria-label="Connector Configuration">
          <h2>Connector Configuration</h2>

          <div className="cmms-privacy-note">
            <strong>BYOK &amp; Local-Only Credentials.</strong> Tokens and passwords stay in this device&apos;s local
            storage (<code>hazwright.cmms.v1</code>) and are never saved into <code>.hazw</code> study files. Only
            external ticket IDs &amp; links are recorded on synced recommendations.
          </div>

          <div className="cmms-field">
            <label htmlFor="cmms-provider">Connector</label>
            <select
              id="cmms-provider"
              value={config.provider}
              onChange={(e) => handleProviderChange(e.target.value as CmmsProviderId)}
            >
              {CMMS_PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
            <span className="cmms-hint">{meta.description}</span>
          </div>

          <div className="cmms-field">
            <label htmlFor="cmms-endpoint">Endpoint URL</label>
            <input
              id="cmms-endpoint"
              value={config.endpoint}
              onChange={(e) => setConfig((prev) => ({ ...prev, endpoint: e.target.value }))}
              placeholder={meta.defaultEndpoint}
            />
          </div>

          {/* Provider-specific fields */}
          {config.provider === 'sap' && (
            <>
              <div className="cmms-field-row">
                <div className="cmms-field">
                  <label htmlFor="cmms-sap-type">Notification Type</label>
                  <input
                    id="cmms-sap-type"
                    value={config.sapNotificationType}
                    onChange={(e) => setConfig((prev) => ({ ...prev, sapNotificationType: e.target.value }))}
                    placeholder="M2"
                  />
                </div>
                <div className="cmms-field">
                  <label htmlFor="cmms-sap-planner">Planner Group</label>
                  <input
                    id="cmms-sap-planner"
                    value={config.sapPlannerGroup}
                    onChange={(e) => setConfig((prev) => ({ ...prev, sapPlannerGroup: e.target.value }))}
                    placeholder="P01"
                  />
                </div>
              </div>
              <div className="cmms-field-row">
                <div className="cmms-field">
                  <label htmlFor="cmms-sap-equip">Default Equipment</label>
                  <input
                    id="cmms-sap-equip"
                    value={config.sapEquipment}
                    onChange={(e) => setConfig((prev) => ({ ...prev, sapEquipment: e.target.value }))}
                    placeholder="Optional equipment ID"
                  />
                </div>
                <div className="cmms-field">
                  <label htmlFor="cmms-sap-csrf">x-csrf-token (Optional)</label>
                  <input
                    id="cmms-sap-csrf"
                    value={config.csrfToken}
                    onChange={(e) => setConfig((prev) => ({ ...prev, csrfToken: e.target.value }))}
                    placeholder="CSRF token if required"
                  />
                </div>
              </div>
            </>
          )}

          {config.provider === 'maximo' && (
            <>
              <div className="cmms-field-row">
                <div className="cmms-field">
                  <label htmlFor="cmms-max-site">Site ID (spi:siteid)</label>
                  <input
                    id="cmms-max-site"
                    value={config.maximoSiteId}
                    onChange={(e) => setConfig((prev) => ({ ...prev, maximoSiteId: e.target.value }))}
                    placeholder="BEDFORD"
                  />
                </div>
                <div className="cmms-field">
                  <label htmlFor="cmms-max-wt">Work Type (spi:worktype)</label>
                  <input
                    id="cmms-max-wt"
                    value={config.maximoWorkType}
                    onChange={(e) => setConfig((prev) => ({ ...prev, maximoWorkType: e.target.value }))}
                    placeholder="CM"
                  />
                </div>
              </div>
              <div className="cmms-field">
                <label htmlFor="cmms-max-asset">Default Asset Num (spi:assetnum)</label>
                <input
                  id="cmms-max-asset"
                  value={config.maximoAssetNum}
                  onChange={(e) => setConfig((prev) => ({ ...prev, maximoAssetNum: e.target.value }))}
                  placeholder="Optional default asset number"
                />
              </div>
            </>
          )}

          {config.provider === 'jira' && (
            <>
              <div className="cmms-field-row">
                <div className="cmms-field">
                  <label htmlFor="cmms-jira-project">Project Key</label>
                  <input
                    id="cmms-jira-project"
                    value={config.jiraProjectKey}
                    onChange={(e) => setConfig((prev) => ({ ...prev, jiraProjectKey: e.target.value }))}
                    placeholder="PHA"
                  />
                </div>
                <div className="cmms-field">
                  <label htmlFor="cmms-jira-type">Issue Type</label>
                  <input
                    id="cmms-jira-type"
                    value={config.jiraIssueType}
                    onChange={(e) => setConfig((prev) => ({ ...prev, jiraIssueType: e.target.value }))}
                    placeholder="Task"
                  />
                </div>
              </div>
              <div className="cmms-field">
                <label htmlFor="cmms-jira-labels">Labels (comma-separated)</label>
                <input
                  id="cmms-jira-labels"
                  value={config.jiraLabels}
                  onChange={(e) => setConfig((prev) => ({ ...prev, jiraLabels: e.target.value }))}
                  placeholder="hazwright,pha"
                />
              </div>
            </>
          )}

          {config.provider === 'webhook' && (
            <div className="cmms-field">
              <label htmlFor="cmms-wh-method">HTTP Method</label>
              <select
                id="cmms-wh-method"
                value={config.webhookMethod}
                onChange={(e) => setConfig((prev) => ({ ...prev, webhookMethod: e.target.value as CmmsHttpMethod }))}
              >
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
              </select>
            </div>
          )}

          {/* Authentication */}
          <div className="cmms-field">
            <label htmlFor="cmms-auth-mode">Authentication</label>
            <select
              id="cmms-auth-mode"
              value={config.authMode}
              onChange={(e) => setConfig((prev) => ({ ...prev, authMode: e.target.value as CmmsAuthMode }))}
            >
              {meta.supportedAuthModes.map((mode) => (
                <option key={mode} value={mode}>
                  {AUTH_LABELS[mode]}
                </option>
              ))}
            </select>
          </div>

          {(config.authMode === 'basic' || config.authMode === 'maxauth') && (
            <div className="cmms-field">
              <label htmlFor="cmms-username">{config.provider === 'jira' ? 'Atlassian Email' : 'Username'}</label>
              <input
                id="cmms-username"
                value={config.username}
                onChange={(e) => setConfig((prev) => ({ ...prev, username: e.target.value }))}
                placeholder={config.provider === 'jira' ? 'engineer@company.com' : 'service-user'}
                autoComplete="off"
              />
            </div>
          )}

          {(config.authMode === 'basic' ||
            config.authMode === 'bearer' ||
            config.authMode === 'apikey' ||
            config.authMode === 'maxauth') && (
            <div className="cmms-field">
              <label htmlFor="cmms-secret">
                {config.authMode === 'apikey'
                  ? 'API Key'
                  : config.authMode === 'bearer'
                    ? 'Bearer Token / PAT'
                    : config.provider === 'jira'
                      ? 'Jira API Token'
                      : 'Password'}
              </label>
              <div className="cmms-secret-row">
                <input
                  id="cmms-secret"
                  type={showSecret ? 'text' : 'password'}
                  value={config.secret}
                  onChange={(e) => setConfig((prev) => ({ ...prev, secret: e.target.value }))}
                  placeholder="Paste credential (stored locally only)…"
                  autoComplete="off"
                />
                <Button kind="subtle" onClick={() => setShowSecret((v) => !v)}>
                  {showSecret ? 'Hide' : 'Show'}
                </Button>
              </div>
            </div>
          )}

          {config.authMode === 'custom' && (
            <div className="cmms-field-row">
              <div className="cmms-field">
                <label htmlFor="cmms-custom-header-name">Header Name</label>
                <input
                  id="cmms-custom-header-name"
                  value={config.customHeaderName}
                  onChange={(e) => setConfig((prev) => ({ ...prev, customHeaderName: e.target.value }))}
                  placeholder="X-Api-Key"
                />
              </div>
              <div className="cmms-field">
                <label htmlFor="cmms-custom-header-val">Header Value</label>
                <input
                  id="cmms-custom-header-val"
                  type={showSecret ? 'text' : 'password'}
                  value={config.customHeaderValue}
                  onChange={(e) => setConfig((prev) => ({ ...prev, customHeaderValue: e.target.value }))}
                  placeholder="Secret value…"
                  autoComplete="off"
                />
              </div>
            </div>
          )}

          {configError && <div className="cmms-banner is-error">{configError}</div>}
          {configNotice && (
            <div className={`cmms-banner ${configNotice.kind === 'success' ? 'is-success' : 'is-error'}`}>
              {configNotice.text}
            </div>
          )}

          <div className="cmms-config-actions">
            <Button kind="danger" onClick={handleResetConfig}>
              Clear Keys
            </Button>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Button kind="subtle" onClick={() => setShowPreview((v) => !v)}>
                {showPreview ? 'Hide Payload' : 'Payload Preview'}
              </Button>
              <Button
                kind="secondary"
                disabled={testing || Boolean(configError)}
                onClick={() => void handleTestConnection()}
              >
                {testing ? 'Testing…' : 'Test Connection'}
              </Button>
              <Button kind="primary" onClick={handleSaveConfig}>
                Save
              </Button>
            </div>
          </div>

          {payloadPreview && (
            <div className="cmms-preview-box" data-testid="cmms-payload-preview">
              <span className="cmms-preview-label">
                {payloadPreview.method} {payloadPreview.url} ({payloadPreview.ref})
              </span>
              <pre>{JSON.stringify(payloadPreview.headers, null, 2)}</pre>
              <span className="cmms-preview-label">JSON Body</span>
              <pre>{payloadPreview.body}</pre>
            </div>
          )}
        </section>

        {/* Right Pane: Recommendations Sync Table */}
        <section className="cmms-table-pane" aria-label="Recommendations Sync Table">
          <div className="cmms-toolbar">
            <div className="cmms-filters">
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by ref, wording, node, or ticket ID…"
                aria-label="Filter recommendations"
              />
              <div className="cmms-filter-tabs" role="group" aria-label="Sync status filter">
                {(['all', 'unsynced', 'synced'] as SyncFilter[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    className={filterMode === mode ? 'active' : ''}
                    onClick={() => setFilterMode(mode)}
                  >
                    {mode === 'all'
                      ? `All (${rowsWithStatus.length})`
                      : mode === 'unsynced'
                        ? `Unsynced (${unsyncedCount})`
                        : `Synced (${syncedCount})`}
                  </button>
                ))}
              </div>
            </div>

            <div className="cmms-push-group">
              {pushing ? (
                <Button kind="danger" onClick={() => abortRef.current?.abort()}>
                  Stop Push
                </Button>
              ) : (
                <Button
                  kind="primary"
                  disabled={selectedRecs.length === 0 || Boolean(configError)}
                  onClick={() => void handlePushSelected()}
                >
                  Push Selected to CMMS ({selectedRecs.length})
                </Button>
              )}
            </div>
          </div>

          <div className="cmms-table-wrap">
            {visibleRows.length === 0 ? (
              <div className="cmms-empty">
                {rowsWithStatus.length === 0
                  ? 'No recommendations in this study yet. Add recommendations in the HAZOP worksheet first.'
                  : 'No recommendations match the current filter.'}
              </div>
            ) : (
              <table className="cmms-table">
                <thead>
                  <tr>
                    <th className="cmms-col-check">
                      <input
                        type="checkbox"
                        aria-label="Select all visible recommendations"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                      />
                    </th>
                    <th className="cmms-col-ref">Ref</th>
                    <th>Recommendation &amp; Context</th>
                    <th>Risk / LOPA</th>
                    <th className="cmms-status-cell">CMMS Status</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map(({ rec, status }) => {
                    const checked = Boolean(selectedIds[rec.itemId]);
                    const live = rowStates[rec.itemId];
                    const effectiveTicket =
                      live?.state === 'success' ? live.ticketId : status.ticketId;
                    const effectiveUrl =
                      live?.state === 'success' ? (live.ticketUrl ?? '') : status.ticketUrl;
                    const isSynced = Boolean(effectiveTicket);

                    return (
                      <tr key={rec.itemId} className={checked ? 'is-selected' : ''}>
                        <td className="cmms-col-check">
                          <input
                            type="checkbox"
                            aria-label={`Select ${rec.ref}`}
                            checked={checked}
                            disabled={pushing}
                            onChange={() => toggleSelect(rec.itemId)}
                          />
                        </td>
                        <td className="cmms-col-ref">{rec.ref}</td>
                        <td>
                          <div className="cmms-rec-text">{rec.text || '(no text)'}</div>
                          <div className="cmms-rec-meta">
                            {rec.nodeNames.length > 0 && <span>{rec.nodeNames.join(', ')}</span>}
                            {rec.causes.map((c) =>
                              props.onJump ? (
                                <button
                                  key={`${c.causeId}-${c.linkId ?? ''}`}
                                  type="button"
                                  className="cmms-cause-chip"
                                  title={`${c.nodeName} · ${c.deviationName}: ${c.text}`}
                                  onClick={() =>
                                    props.onJump?.({
                                      view: 'hazop',
                                      nodeId: c.nodeId,
                                      deviationId: c.deviationId,
                                      scenarioId: c.causeId,
                                      cell: `${c.causeId}:text`,
                                    })
                                  }
                                >
                                  {c.ref}
                                </button>
                              ) : (
                                <span key={`${c.causeId}-${c.linkId ?? ''}`} className="cmms-cause-chip">
                                  {c.ref}
                                </span>
                              ),
                            )}
                          </div>
                        </td>
                        <td>
                          {rec.worstBefore ? (
                            <span
                              className="cmms-risk-chip"
                              style={{
                                backgroundColor: rec.worstBefore.riskColor,
                                color: textOn(rec.worstBefore.riskColor),
                              }}
                            >
                              {rec.worstBefore.label}
                            </span>
                          ) : (
                            <span className="cmms-hint">—</span>
                          )}
                          {rec.hasLopaGap && <div className="cmms-lopa-tag">LOPA Gap</div>}
                        </td>
                        <td className="cmms-status-cell">
                          {live?.state === 'pushing' ? (
                            <span className="cmms-badge-pushing">Pushing…</span>
                          ) : isSynced ? (
                            <>
                              {effectiveUrl && /^https?:\/\//i.test(effectiveUrl.trim()) ? (
                                <a
                                  href={effectiveUrl.trim()}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="cmms-ticket-badge"
                                  title={`Open ${effectiveTicket}`}
                                >
                                  {effectiveTicket} ↗
                                </a>
                              ) : (
                                <span className="cmms-ticket-badge">{effectiveTicket}</span>
                              )}
                              {(status.provider || status.syncedAt) && (
                                <div className="cmms-synced-meta">
                                  {status.provider ? cmmsProviderMeta(status.provider as CmmsProviderId).shortLabel : ''}
                                  {status.provider && status.syncedAt ? ' · ' : ''}
                                  {formatSyncTime(status.syncedAt)}
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="cmms-badge-muted">Not synced</span>
                          )}
                          {live?.state === 'error' && (
                            <div className="cmms-row-error" title={live.message}>
                              {live.message}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
