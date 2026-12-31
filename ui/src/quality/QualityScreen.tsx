import { useMemo, useState } from 'react';
import { newId } from '../study/columns';
import { layout, setupOf as hazopOf } from '../study/hazop';
import { causeCountLabel, type Entries, type Index } from '../study/model';
import { auditStudy, BULK_NOISE_RULES, BUILTIN_RULES, CATEGORY_LABELS, CATEGORY_ORDER, deviationOverviews, filterFindings, ruleSummaryCounts, SEVERITY_LABELS, SEVERITY_ORDER, type FindingCategory, type FindingRule, type FindingSeverity, type JumpTarget, type QualityAudit } from './quality';
import { DEVIATION_STATUS_LABELS, DEVIATION_STATUS_OPTIONS, deviationStatusOf, type DeviationStatus } from '../study/deviation-status';
import {
  qualityConfigOf,
  validateFormula,
  type CustomQualityRule,
  type QualityConfig,
  type SimpleRequireTarget,
  type SimpleWhenField,
  type SimpleWhenOp,
} from './quality-rules';
import {
  matrixOf,
  rankRequiresLopa,
  rankRequiresOwnerDueDate,
  rankRequiresRecommendation,
  textOn,
  unsetRankRequirements,
} from '../study/risk';
import { Button } from '../shared/ui';
import './quality.scss';

export type QualityScreenProps = {
  entries: Entries;
  index: Index;
  audit?: QualityAudit;
  allowFormulas?: boolean;
  onApproveFormulas?: () => void;
  onChangeConfig?: (next: QualityConfig) => void;
  onSaveRankRequirements?: (updates: { id: string; requires: boolean }[]) => void;
  onJump: (target: JumpTarget) => void;
  onSetDeviationStatus: (deviationId: string, status: DeviationStatus) => void;
};

const SEVS: [FindingSeverity, string, string, string][] = [
  ['error', 'Errors', 'Must resolve', 'is-error'],
  ['warning', 'Warnings', 'Review recommended', 'is-warning'],
  ['info', 'Info', 'Open items', 'is-info'],
];

const WHEN_FIELD_OPTIONS: [SimpleWhenField, string][] = [
  ['severityCode', 'Severity code'],
  ['severityName', 'Severity name'],
  ['effectiveRisk', 'Effective risk rank'],
  ['beforeRisk', 'Before risk rank'],
  ['afterRisk', 'After risk rank'],
  ['cause', 'Cause text'],
  ['consequence', 'Consequence text'],
  ['deviation', 'Deviation name'],
  ['node', 'Node name'],
  ['safeguardCount', 'Safeguard count'],
  ['recommendationCount', 'Recommendation count'],
  ['hasLopa', 'Has linked LOPA'],
];

const WHEN_OP_OPTIONS: [SimpleWhenOp, string][] = [
  ['equals', 'equals'],
  ['notEquals', 'does not equal'],
  ['contains', 'contains'],
  ['notContains', 'does not contain'],
  ['gte', '>='],
  ['lte', '<='],
  ['empty', 'is empty'],
  ['notEmpty', 'is not empty'],
];

const REQUIRE_TARGET_OPTIONS: [SimpleRequireTarget, string][] = [
  ['recommendation', 'at least N recommendation(s)'],
  ['safeguard', 'at least N safeguard(s)'],
  ['lopa', 'a linked LOPA sheet'],
  ['consequence', 'a consequence description'],
  ['cause', 'a cause description'],
  ['owner', 'a recommendation owner'],
  ['dueDate', 'a recommendation due date'],
];

const StatusSel = (p: { id?: string; label: string; v: DeviationStatus; set: (s: DeviationStatus) => void }) => (
  <select id={p.id} aria-label={p.label} value={p.v} onChange={(e) => p.set(e.target.value as DeviationStatus)}>
    {DEVIATION_STATUS_OPTIONS.map((o) => (
      <option key={o || 'open'} value={o}>
        {DEVIATION_STATUS_LABELS[o]}
      </option>
    ))}
  </select>
);

const card = (l: string, v: string | number, m: string) => (
  <>
    <span className="label">{l}</span>
    <span className="value">{v}</span>
    <span className="meta">{m}</span>
  </>
);

export function QualityScreen({
  entries,
  index,
  audit: auditProp,
  allowFormulas = true,
  onApproveFormulas,
  onChangeConfig,
  onSaveRankRequirements,
  onJump,
  onSetDeviationStatus: setDev,
}: QualityScreenProps) {
  const [flt, setFlt] = useState<{ sev: FindingSeverity | 'all'; cat: FindingCategory | 'all'; rule: FindingRule | 'all'; q: string }>({
    sev: 'all',
    cat: 'all',
    rule: 'all',
    q: '',
  });
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioTab, setStudioTab] = useState<'builtins' | 'simple' | 'formula'>('builtins');
  const [rankDraft, setRankDraft] = useState<Record<string, boolean>>({});

  // Simple rule draft
  const [sName, setSName] = useState('');
  const [sSev, setSSev] = useState<FindingSeverity>('warning');
  const [sCat, setSCat] = useState<FindingCategory>('risk');
  const [sWhenField, setSWhenField] = useState<SimpleWhenField>('severityCode');
  const [sWhenOp, setSWhenOp] = useState<SimpleWhenOp>('gte');
  const [sWhenValue, setSWhenValue] = useState('4');
  const [sReqTarget, setSReqTarget] = useState<SimpleRequireTarget>('safeguard');
  const [sReqMin, setSReqMin] = useState(2);
  const [sMsg, setSMsg] = useState('');

  // Formula rule draft
  const [fName, setFName] = useState('');
  const [fSev, setFSev] = useState<FindingSeverity>('error');
  const [fCat, setFCat] = useState<FindingCategory>('risk');
  const [fExpr, setFExpr] = useState('severityCode >= 4 && !hasLopa && safeguardCount < 2');
  const [fMsg, setFMsg] = useState('');

  const config = useMemo(() => qualityConfigOf(entries), [entries]);
  const matrix = useMemo(() => matrixOf(entries), [entries]);
  const unsetRanks = useMemo(() => unsetRankRequirements(matrix), [matrix]);
  const rankChecked = (riskId: string): boolean => {
    if (typeof rankDraft[riskId] === 'boolean') return rankDraft[riskId];
    const r = matrix.risks.find((x) => x.id === riskId);
    return r ? rankRequiresRecommendation(matrix, r) : false;
  };
  const customCols = useMemo(() => {
    const hz = hazopOf(entries);
    return layout(hz, matrix.stages).filter((c) => !c.builtin && c.type !== 'risk');
  }, [entries, matrix.stages]);

  const audit = useMemo(() => auditProp ?? auditStudy(entries, index, allowFormulas), [auditProp, entries, index, allowFormulas]);
  const devs = useMemo(() => deviationOverviews(index, entries), [index, entries]);
  const ruleCounts = useMemo(() => ruleSummaryCounts(audit.findings), [audit.findings]);
  const bulkNoiseCount = useMemo(
    () => audit.findings.filter((f) => BULK_NOISE_RULES.has(f.rule)).length,
    [audit.findings],
  );
  const [hideNoisePref, setHideNoisePref] = useState<boolean | null>(null);
  const hideBulkNoise = hideNoisePref ?? bulkNoiseCount >= 25;
  const vis = useMemo(
    () =>
      filterFindings(audit.findings, {
        severity: flt.sev,
        category: flt.cat,
        rule: flt.rule,
        query: flt.q,
        hideBulkNoise,
      }),
    [audit.findings, flt, hideBulkNoise],
  );

  const hasF = flt.sev !== 'all' || flt.cat !== 'all' || flt.rule !== 'all' || flt.q.trim().length > 0 || hideBulkNoise;
  const reset = () => {
    setFlt({ sev: 'all', cat: 'all', rule: 'all', q: '' });
    setHideNoisePref(false);
  };
  const { counts: c, health: h } = audit;
  const tone = c.error > 0 ? 'is-error' : c.warning > 0 ? 'is-warn' : 'is-healthy';
  const done = h.deviationsWithCauses + h.deviationsResolved;
  const empty = devs.filter((d) => !d.causeCount);

  const formulaError = useMemo(() => validateFormula(fExpr), [fExpr]);
  const pendingFormulaCount = useMemo(
    () => config.rules.filter((r) => r.enabled && r.mode === 'formula').length,
    [config.rules],
  );

  const updateConfig = (next: QualityConfig) => onChangeConfig?.(next);
  const toggleBuiltin = (ruleId: string, enabled: boolean) => {
    const set = new Set(config.disabledBuiltins);
    if (enabled) set.delete(ruleId);
    else set.add(ruleId);
    updateConfig({ ...config, disabledBuiltins: [...set] });
  };
  const toggleCustom = (ruleId: string) => {
    updateConfig({
      ...config,
      rules: config.rules.map((r) => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r)),
    });
  };
  const deleteCustom = (ruleId: string) => {
    updateConfig({
      ...config,
      rules: config.rules.filter((r) => r.id !== ruleId),
    });
  };
  const addSimpleRule = () => {
    const name = sName.trim();
    if (!name) return;
    const rule: CustomQualityRule = {
      id: newId(),
      name,
      enabled: true,
      severity: sSev,
      category: sCat,
      mode: 'simple',
      whenField: sWhenField,
      whenOp: sWhenOp,
      whenValue: sWhenOp === 'empty' || sWhenOp === 'notEmpty' ? '' : sWhenValue.trim(),
      requireTarget: sReqTarget,
      requireMinCount: sReqTarget === 'recommendation' || sReqTarget === 'safeguard' ? Math.max(1, sReqMin) : 1,
      message: sMsg.trim() || `${name} requirement was not met.`,
    };
    updateConfig({ ...config, rules: [...config.rules, rule] });
    setSName('');
    setSMsg('');
  };
  const addFormulaRule = () => {
    const name = fName.trim();
    if (!name || formulaError) return;
    const rule: CustomQualityRule = {
      id: newId(),
      name,
      enabled: true,
      severity: fSev,
      category: fCat,
      mode: 'formula',
      expression: fExpr.trim(),
      message: fMsg.trim() || `${name} condition triggered.`,
    };
    onApproveFormulas?.();
    updateConfig({ ...config, rules: [...config.rules, rule] });
    setFName('');
    setFMsg('');
  };

  const matrixRecRanks = matrix.risks.filter((r) => rankRequiresRecommendation(matrix, r)).map((r) => r.name);
  const matrixLopaRanks = matrix.risks.filter((r) => rankRequiresLopa(r)).map((r) => r.name);
  const matrixOwnerRanks = matrix.risks.filter((r) => rankRequiresOwnerDueDate(matrix, r)).map((r) => r.name);

  const stats: [string, string, string, boolean][] = [
    ['Deviations', `${done}/${h.deviations}`, h.deviationsResolved > 0 ? `${h.deviationsResolved} marked` : `${h.deviationsEmpty} empty`, h.deviations > 0 && !h.deviationsEmpty],
    ['Consequences rated', `${h.consequencesFullyRated}/${h.consequences}`, causeCountLabel(h.causes, h.consequences), h.consequences > 0 && h.consequencesFullyRated === h.consequences],
    ['LOPA met', `${h.lopaMet}/${h.lopaSheets}`, `${h.lopaShort} short · ${h.lopaCheck} to check · ${h.lopaIncomplete} incomplete`, h.lopaSheets > 0 && h.lopaMet === h.lopaSheets],
  ];

  const simpleRules = config.rules.filter((r) => r.mode === 'simple');
  const formulaRules = config.rules.filter((r) => r.mode === 'formula');

  return (
    <main className="quality-screen" aria-label="Study quality checker">
      <div className="quality-inner">
        <header className="quality-head">
          <div>
            <h1>Study quality</h1>
            <p>Checks Risk Matrix rules, unrated causes, safeguards, recommendations, revalidation status, HAZOP↔LOPA / IPL rules, and custom checks.</p>
          </div>
          <div className="quality-head-right">
            {onChangeConfig && (
              <Button
                kind={studioOpen ? 'primary' : 'secondary'}
                aria-expanded={studioOpen}
                onClick={() => setStudioOpen((o) => !o)}
              >
                {studioOpen ? 'Hide check builder' : 'Customize checks'}
              </Button>
            )}
            <div className={`quality-health ${tone}`} role="status" aria-live="polite">
              <span>{c.total === 0 ? 'No issues found' : `${c.total} open ${c.total === 1 ? 'check' : 'checks'}`}</span>
            </div>
          </div>
        </header>

        {!allowFormulas && pendingFormulaCount > 0 && onApproveFormulas && (
          <div className="quality-trust-banner" role="alert">
            <span>
              This study contains <strong>{pendingFormulaCount}</strong> custom formula {pendingFormulaCount === 1 ? 'check' : 'checks'}. Formula evaluation is paused until approved.
            </span>
            <Button kind="primary" onClick={onApproveFormulas}>
              Approve formula checks
            </Button>
          </div>
        )}

        {unsetRanks.length > 0 && onSaveRankRequirements && (
          <section
            className="quality-rank-banner"
            data-testid="quality-rank-banner"
            aria-label="Tell Hazwright which ranks need a recommendation"
          >
            <div className="quality-rank-banner-head">
              <div>
                <strong>Tell Hazwright which ranks need a recommendation</strong>
                <p>
                  This matrix does not say which risk ranks require a recommendation yet. Until you save your choices,
                  Hazwright uses its default rule (the highest rank or ranks named High/Critical).
                </p>
              </div>
              <Button
                kind="primary"
                disabled={matrix.locked}
                title={matrix.locked ? 'Unlock the Risk Matrix in Study setup to change rank rules' : undefined}
                onClick={() => {
                  onSaveRankRequirements(matrix.risks.map((r) => ({ id: r.id, requires: rankChecked(r.id) })));
                  setRankDraft({});
                }}
              >
                Save rank requirements
              </Button>
            </div>
            <div className="quality-rank-banner-list">
              {matrix.risks.map((r) => (
                <label key={r.id} className="quality-rank-choice">
                  <input
                    type="checkbox"
                    aria-label={`Rank ${r.name} needs a recommendation`}
                    checked={rankChecked(r.id)}
                    disabled={matrix.locked}
                    onChange={(e) => setRankDraft((prev) => ({ ...prev, [r.id]: e.target.checked }))}
                  />
                  <span className="quality-rank-swatch" style={{ background: r.color, color: textOn(r.color) }}>
                    {r.name}
                  </span>
                  {r.action && <span className="quality-rank-action">{r.action}</span>}
                </label>
              ))}
            </div>
          </section>
        )}

        {studioOpen && onChangeConfig && (
          <section className="quality-studio" aria-label="Customize quality checks">
            <div className="quality-matrix-strip">
              <span>
                <strong>Risk Matrix rules:</strong>{' '}
                Needs rec: <em>{matrixRecRanks.length ? matrixRecRanks.join(', ') : 'None'}</em> ·{' '}
                Needs LOPA: <em>{matrixLopaRanks.length ? matrixLopaRanks.join(', ') : 'None'}</em> ·{' '}
                Owner/Due: <em>{matrixOwnerRanks.length ? matrixOwnerRanks.join(', ') : 'None'}</em>
              </span>
              <span className="quality-matrix-note">Configure per-rank requirements in Study Setup → Risk Matrix.</span>
            </div>

            <div className="quality-studio-tabs" role="tablist" aria-label="Check builder tabs">
              <button type="button" role="tab" aria-selected={studioTab === 'builtins'} className={studioTab === 'builtins' ? 'active' : ''} onClick={() => setStudioTab('builtins')}>
                Built-in checks ({BUILTIN_RULES.length - config.disabledBuiltins.length}/{BUILTIN_RULES.length})
              </button>
              <button type="button" role="tab" aria-selected={studioTab === 'simple'} className={studioTab === 'simple' ? 'active' : ''} onClick={() => setStudioTab('simple')}>
                Simple rules ({simpleRules.length})
              </button>
              <button type="button" role="tab" aria-selected={studioTab === 'formula'} className={studioTab === 'formula' ? 'active' : ''} onClick={() => setStudioTab('formula')}>
                Advanced formulas ({formulaRules.length})
              </button>
            </div>

            {studioTab === 'builtins' && (
              <div className="quality-builtin-grid">
                {BUILTIN_RULES.map((b) => {
                  const on = !config.disabledBuiltins.includes(b.rule);
                  return (
                    <label key={b.rule} className="quality-builtin-item">
                      <input type="checkbox" checked={on} onChange={(e) => toggleBuiltin(b.rule, e.target.checked)} />
                      <div>
                        <strong>{b.label}</strong>
                        <span className="quality-badge cat">{CATEGORY_LABELS[b.category]}</span>
                        <p>{b.description}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            {studioTab === 'simple' && (
              <div className="quality-custom-pane">
                <div className="quality-rule-form">
                  <div className="quality-rule-row">
                    <label>
                      <span>Rule name</span>
                      <input type="text" placeholder="e.g. Major scenarios need 2 safeguards" value={sName} onChange={(e) => setSName(e.target.value)} />
                    </label>
                    <label>
                      <span>Severity</span>
                      <select aria-label="Simple rule severity" value={sSev} onChange={(e) => setSSev(e.target.value as FindingSeverity)}>
                        {SEVERITY_ORDER.map((s) => (
                          <option key={s} value={s}>{SEVERITY_LABELS[s]}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Category</span>
                      <select aria-label="Simple rule category" value={sCat} onChange={(e) => setSCat(e.target.value as FindingCategory)}>
                        {CATEGORY_ORDER.map((k) => (
                          <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="quality-rule-row">
                    <label>
                      <span>When</span>
                      <select aria-label="When field" value={sWhenField} onChange={(e) => setSWhenField(e.target.value as SimpleWhenField)}>
                        {WHEN_FIELD_OPTIONS.map(([k, lbl]) => (
                          <option key={k} value={k}>{lbl}</option>
                        ))}
                        {customCols.map((col) => (
                          <option key={col.id} value={`col:${col.id}` as SimpleWhenField}>Column: {col.name}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Condition</span>
                      <select aria-label="When condition" value={sWhenOp} onChange={(e) => setSWhenOp(e.target.value as SimpleWhenOp)}>
                        {WHEN_OP_OPTIONS.map(([k, lbl]) => (
                          <option key={k} value={k}>{lbl}</option>
                        ))}
                      </select>
                    </label>
                    {sWhenOp !== 'empty' && sWhenOp !== 'notEmpty' && (
                      <label>
                        <span>Value</span>
                        <input type="text" aria-label="When value" placeholder="e.g. 4 or High" value={sWhenValue} onChange={(e) => setSWhenValue(e.target.value)} />
                      </label>
                    )}
                    <label>
                      <span>Require</span>
                      <select aria-label="Require target" value={sReqTarget} onChange={(e) => setSReqTarget(e.target.value as SimpleRequireTarget)}>
                        {REQUIRE_TARGET_OPTIONS.map(([k, lbl]) => (
                          <option key={k} value={k}>{lbl}</option>
                        ))}
                        {customCols.map((col) => (
                          <option key={col.id} value={`col:${col.id}` as SimpleRequireTarget}>Column filled: {col.name}</option>
                        ))}
                      </select>
                    </label>
                    {(sReqTarget === 'recommendation' || sReqTarget === 'safeguard') && (
                      <label className="quality-num-field">
                        <span>Min N</span>
                        <input type="number" min={1} max={10} aria-label="Minimum count" value={sReqMin} onChange={(e) => setSReqMin(Math.max(1, Number(e.target.value) || 1))} />
                      </label>
                    )}
                  </div>

                  <div className="quality-rule-row">
                    <label className="quality-grow">
                      <span>Finding message</span>
                      <input type="text" placeholder="Shown when a scenario violates this check" value={sMsg} onChange={(e) => setSMsg(e.target.value)} />
                    </label>
                    <Button kind="primary" disabled={!sName.trim()} onClick={addSimpleRule}>
                      Add simple rule
                    </Button>
                  </div>
                </div>

                {simpleRules.length > 0 && (
                  <ul className="quality-custom-list">
                    {simpleRules.map((r) => (
                      <li key={r.id} className="quality-rule-card">
                        <label className="quality-rule-toggle">
                          <input type="checkbox" checked={r.enabled} onChange={() => toggleCustom(r.id)} />
                          <strong>{r.name}</strong>
                        </label>
                        <span className={`quality-badge sev-${r.severity}`}>{SEVERITY_LABELS[r.severity]}</span>
                        <span className="quality-rule-meta">
                          When <code>{r.whenField}</code> {r.whenOp} {r.whenValue ? <code>{r.whenValue}</code> : ''} → require <code>{r.requireTarget}</code>
                          {(r.requireTarget === 'safeguard' || r.requireTarget === 'recommendation') && (r.requireMinCount ?? 1) > 1 ? ` ≥ ${r.requireMinCount}` : ''}
                        </span>
                        <Button kind="subtle" onClick={() => deleteCustom(r.id)}>Delete</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {studioTab === 'formula' && (
              <div className="quality-custom-pane">
                <div className="quality-rule-form">
                  <div className="quality-rule-row">
                    <label>
                      <span>Rule name</span>
                      <input type="text" placeholder="e.g. High severity needs LOPA or 2 safeguards" value={fName} onChange={(e) => setFName(e.target.value)} />
                    </label>
                    <label>
                      <span>Severity</span>
                      <select aria-label="Formula rule severity" value={fSev} onChange={(e) => setFSev(e.target.value as FindingSeverity)}>
                        {SEVERITY_ORDER.map((s) => (
                          <option key={s} value={s}>{SEVERITY_LABELS[s]}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Category</span>
                      <select aria-label="Formula rule category" value={fCat} onChange={(e) => setFCat(e.target.value as FindingCategory)}>
                        {CATEGORY_ORDER.map((k) => (
                          <option key={k} value={k}>{CATEGORY_LABELS[k]}</option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="quality-formula-field">
                    <span>Flag scenario when expression is true (safe sandboxed formula)</span>
                    <textarea
                      rows={2}
                      className="quality-formula-input"
                      aria-label="Formula expression"
                      value={fExpr}
                      onChange={(e) => setFExpr(e.target.value)}
                    />
                    <span className={formulaError ? 'quality-formula-status err' : 'quality-formula-status ok'}>
                      {formulaError ? `Syntax error: ${formulaError}` : 'Valid expression'}
                    </span>
                  </label>
                  <p className="quality-formula-help">
                    Variables: <code>severityCode</code>, <code>severityName</code>, <code>beforeRisk</code>, <code>afterRisk</code>, <code>effectiveRisk</code>, <code>safeguardCount</code>, <code>recommendationCount</code>, <code>hasLopa</code>, <code>hasOwner</code>, <code>hasDueDate</code>, <code>cause</code>, <code>consequence</code>, <code>col("column-id")</code> · Methods: <code>.includes("text")</code>, <code>.startsWith("text")</code>, <code>.length</code>
                  </p>

                  <div className="quality-rule-row">
                    <label className="quality-grow">
                      <span>Finding message</span>
                      <input type="text" placeholder="Shown when the formula evaluates to true" value={fMsg} onChange={(e) => setFMsg(e.target.value)} />
                    </label>
                    <Button kind="primary" disabled={!fName.trim() || Boolean(formulaError)} onClick={addFormulaRule}>
                      Add formula rule
                    </Button>
                  </div>
                </div>

                {formulaRules.length > 0 && (
                  <ul className="quality-custom-list">
                    {formulaRules.map((r) => (
                      <li key={r.id} className="quality-rule-card">
                        <label className="quality-rule-toggle">
                          <input type="checkbox" checked={r.enabled} onChange={() => toggleCustom(r.id)} />
                          <strong>{r.name}</strong>
                        </label>
                        <span className={`quality-badge sev-${r.severity}`}>{SEVERITY_LABELS[r.severity]}</span>
                        <code className="quality-rule-code">{r.expression}</code>
                        <Button kind="subtle" onClick={() => deleteCustom(r.id)}>Delete</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        )}

        {ruleCounts.length > 0 && (
          <section className="quality-filters" aria-label="Counts by rule">
            <div className="quality-filter-group" role="group" aria-label="Filter by rule">
              {ruleCounts.map((rc) => (
                <button
                  key={rc.rule}
                  type="button"
                  className="quality-filter-pill"
                  aria-pressed={flt.rule === rc.rule}
                  onClick={() => setFlt((p) => ({ ...p, rule: p.rule === rc.rule ? 'all' : rc.rule }))}
                >
                  <span className={`quality-badge sev-${rc.severity}`}>{SEVERITY_LABELS[rc.severity]}</span> {rc.label}
                </button>
              ))}
            </div>
          </section>
        )}
        <section className="quality-summary" aria-label="Quality summary">
          {SEVS.map(([s, l, m, cls]) => (
            <button
              key={s}
              type="button"
              className={`quality-stat${c[s] > 0 ? ` ${cls}` : ''}`}
              aria-pressed={flt.sev === s}
              onClick={() => setFlt((p) => ({ ...p, sev: p.sev === s ? 'all' : s }))}
            >
              {card(l, c[s], m)}
            </button>
          ))}
          {stats.map(([l, v, m, ok]) => (
            <div key={l} className={`quality-stat${ok ? ' is-healthy' : ''}`}>
              {card(l, v, m)}
            </div>
          ))}
        </section>
        <section className="quality-filters" aria-label="Filter findings">
          <div className="quality-filter-group" role="group" aria-label="Filter by severity">
            {(['all', ...SEVERITY_ORDER] as const).map((s) => (
              <button
                key={s}
                type="button"
                className="quality-filter-pill"
                aria-pressed={flt.sev === s}
                onClick={() => setFlt((p) => ({ ...p, sev: s }))}
              >
                {s === 'all' ? `All (${c.total})` : `${SEVERITY_LABELS[s]} (${c[s]})`}
              </button>
            ))}
          </div>
          <select
            className="quality-category-select"
            aria-label="Filter by category"
            value={flt.cat}
            onChange={(e) => setFlt((p) => ({ ...p, cat: e.target.value as FindingCategory | 'all' }))}
          >
            <option value="all">All categories ({c.total})</option>
            {CATEGORY_ORDER.map((k) => (
              <option key={k} value={k}>
                {CATEGORY_LABELS[k]} ({c.byCategory[k]})
              </option>
            ))}
          </select>
          {bulkNoiseCount > 0 && (
            <button
              type="button"
              className="quality-filter-pill"
              data-testid="quality-noise-toggle"
              aria-pressed={hideBulkNoise}
              onClick={() => setHideNoisePref(!hideBulkNoise)}
            >
              {hideBulkNoise ? `Hiding ${bulkNoiseCount} unrated/empty · Show all` : `Hide unrated/empty (${bulkNoiseCount})`}
            </button>
          )}
          <input
            type="search"
            className="quality-search"
            aria-label="Search findings"
            placeholder="Search findings, nodes, deviations, safeguards, recommendations, layers…"
            value={flt.q}
            onChange={(e) => setFlt((p) => ({ ...p, q: e.target.value }))}
          />
          {hasF && (
            <Button kind="subtle" onClick={reset}>
              Reset filters
            </Button>
          )}
        </section>
        <section aria-labelledby="quality-findings-title">
          <div className="quality-findings-head">
            <h2 id="quality-findings-title">Findings</h2>
            <span>
              Showing {vis.length} of {c.total}
            </span>
          </div>
          {!vis.length ? (
            <div className="quality-empty" role="status">
              <h3>{!c.total ? 'No quality issues found' : 'No findings match these filters'}</h3>
              <p>
                {!c.total
                  ? !h.deviations && !h.lopaSheets
                    ? 'Add nodes, deviations, causes, or LOPA sheets to run completeness and consistency checks.'
                    : 'Every deviation, cause, safeguard, recommendation, risk rating, and LOPA/IPL check passed.'
                  : 'Try clearing your search or widening the severity and category filters.'}
              </p>
              {hasF && <Button onClick={reset}>Clear filters</Button>}
            </div>
          ) : (
            <ul className="quality-findings">
              {vis.map((f) => {
                const dId = f.rule === 'empty-deviation' ? f.target.deviationId : undefined;
                const dev = dId ? entries.get(dId) : undefined;
                return (
                  <li key={f.id} className={`quality-finding sev-${f.severity}`}>
                    <button type="button" className="quality-finding-main" onClick={() => onJump(f.target)}>
                      <div className="quality-finding-top">
                        <span className={`quality-badge sev-${f.severity}`}>{SEVERITY_LABELS[f.severity]}</span>
                        <span className="quality-badge cat">{CATEGORY_LABELS[f.category]}</span>
                        <span className="quality-finding-location">{f.location}</span>
                        <span className="quality-finding-jump">{f.target.view === 'lopa' ? 'Open LOPA →' : 'Open HAZOP →'}</span>
                      </div>
                      <span className="quality-finding-title">{f.title}</span>
                      <span className="quality-finding-detail">{f.detail}</span>
                    </button>
                    {dId && (
                      <div className="quality-finding-actions">
                        <label htmlFor={`status-${f.id}`}>Status</label>
                        <StatusSel
                          id={`status-${f.id}`}
                          label={`Status for ${f.location}`}
                          v={dev ? deviationStatusOf(dev) : ''}
                          set={(s) => setDev(dId, s)}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        {devs.length > 0 && (
          <details className="quality-deviations" open={empty.length > 0 && c.total === empty.length}>
            <summary>
              <strong>Deviation status</strong>
              <span>
                {done}/{devs.length} addressed ({empty.length} empty)
              </span>
            </summary>
            <div className="quality-deviations-body">
              <table className="quality-deviations-table">
                <thead>
                  <tr>
                    {['Node', 'Deviation', 'Causes & consequences', 'Status'].map((x) => (
                      <th key={x} scope="col">
                        {x}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {devs.map((d) => (
                    <tr key={d.deviationId}>
                      <td>{d.nodeName}</td>
                      <td>
                        <button
                          type="button"
                          className="quality-dev-link"
                          onClick={() => onJump({ view: 'hazop', nodeId: d.nodeId, deviationId: d.deviationId })}
                        >
                          {d.deviationName}
                        </button>
                      </td>
                      <td className="quality-dev-count">{d.causeCount > 0 ? causeCountLabel(d.causeCount, d.consequenceCount) : '0'}</td>
                      <td>
                        {d.causeCount > 0 ? (
                          <span className="quality-badge cat">Has causes</span>
                        ) : (
                          <StatusSel
                            label={`Status for ${d.nodeName} · ${d.deviationName}`}
                            v={d.status}
                            set={(s) => setDev(d.deviationId, s)}
                          />
                        )}
                      </td>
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
