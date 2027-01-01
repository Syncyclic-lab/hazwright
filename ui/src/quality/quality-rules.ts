// User-configurable Quality Checks: toggle built-ins, Simple Rule Builder, and safe zero-eval Formula Rules (A26).
import { newId } from '../study/columns';
import type { Entries, Entry } from '../study/model';

export const QUALITY_CONFIG_ID = 'setup:quality';
export const QUALITY_SECTION = 'quality' as const;

export type SimpleWhenField =
  | 'severityCode'
  | 'severityName'
  | 'beforeRisk'
  | 'afterRisk'
  | 'effectiveRisk'
  | 'cause'
  | 'consequence'
  | 'deviation'
  | 'node'
  | 'safeguardCount'
  | 'recommendationCount'
  | 'hasLopa'
  | `col:${string}`;

export type SimpleWhenOp = 'equals' | 'notEquals' | 'contains' | 'notContains' | 'empty' | 'notEmpty' | 'gte' | 'lte';

export type SimpleRequireTarget =
  | 'recommendation'
  | 'safeguard'
  | 'lopa'
  | 'consequence'
  | 'cause'
  | 'owner'
  | 'dueDate'
  | `col:${string}`;

export type CustomQualityRule = {
  id: string;
  name: string;
  enabled: boolean;
  severity: 'error' | 'warning' | 'info';
  category: 'hazop' | 'risk' | 'lopa' | 'revalidation';
  mode: 'simple' | 'formula';
  /** Message shown when the rule flags a scenario. */
  message: string;
  /** Simple rule builder fields (mode === 'simple'). */
  whenField?: SimpleWhenField;
  whenOp?: SimpleWhenOp;
  whenValue?: string;
  requireTarget?: SimpleRequireTarget;
  requireMinCount?: number;
  /** Advanced formula expression (mode === 'formula'). Flags a scenario when expression evaluates truthy. */
  expression?: string;
};

export type QualityConfig = {
  disabledBuiltins: string[];
  rules: CustomQualityRule[];
  /** The team's own list of `NO_CAUSE_PHRASES`. Absent: the list below. */
  noCausePhrases?: string[];
};

/**
 * How a team writes in the Cause box that it looked and found nothing. Such a row has
 * nothing to rate or protect against, so the checks pass over it. Shown, and changed,
 * under Customize checks.
 */
export const NO_CAUSE_PHRASES: readonly string[] = [
  'No causes',
  'No new causes',
  'No credible causes',
  'No significant causes',
  'No additional causes',
  'No further causes',
  'No other causes',
  'No new significant consequences',
  'No incidents',
  'No near misses',
  'There were no causes',
  'There were no incidents',
  'There were no MOCs',
  'There were no previous recommendations',
  'None identified',
  'None',
  'Not applicable',
  'N/A',
];

const plainWords = (text: string) =>
  text.toLowerCase().replace(/['’]/g, '').replace(/\s+/g, ' ').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');

/**
 * Whether a Cause box says that no cause was found: it starts with one of the phrases.
 * A phrase of one word must be the whole box, so "None of the pumps start" is a cause.
 */
export function statesNoCause(text: string, phrases: readonly string[] = NO_CAUSE_PHRASES): boolean {
  const said = plainWords(text);
  return phrases.some((phrase) => {
    const start = plainWords(phrase);
    if (!start) return false;
    if (said === start) return true;
    return start.includes(' ') && said.startsWith(start) && !/[a-z0-9]/.test(said[start.length]!);
  });
}

export const EMPTY_QUALITY_CONFIG: QualityConfig = {
  disabledBuiltins: [],
  rules: [],
};

const cache = new WeakMap<Entry, QualityConfig>();

export function parseQualityConfig(raw: string | undefined): QualityConfig {
  if (!raw) return EMPTY_QUALITY_CONFIG;
  try {
    const p = JSON.parse(raw) as Partial<QualityConfig>;
    if (!p || typeof p !== 'object') return EMPTY_QUALITY_CONFIG;
    const disabledBuiltins = Array.isArray(p.disabledBuiltins)
      ? [...new Set(p.disabledBuiltins.filter((s): s is string => typeof s === 'string' && s.length > 0))]
      : [];
    const rules: CustomQualityRule[] = Array.isArray(p.rules)
      ? p.rules
          .filter((r): r is CustomQualityRule => Boolean(r && typeof r === 'object' && typeof r.name === 'string'))
          .map((r): CustomQualityRule => ({
            id: typeof r.id === 'string' && r.id ? r.id : newId(),
            name: r.name.trim() || 'Custom check',
            enabled: r.enabled !== false,
            severity: r.severity === 'error' || r.severity === 'info' ? r.severity : 'warning',
            category:
              r.category === 'risk' || r.category === 'lopa' || r.category === 'revalidation' ? r.category : 'hazop',
            mode: r.mode === 'formula' ? 'formula' : 'simple',
            message: typeof r.message === 'string' ? r.message : '',
            ...(r.whenField ? { whenField: r.whenField } : {}),
            ...(r.whenOp ? { whenOp: r.whenOp } : {}),
            ...(r.whenValue !== undefined ? { whenValue: String(r.whenValue) } : {}),
            ...(r.requireTarget ? { requireTarget: r.requireTarget } : {}),
            ...(typeof r.requireMinCount === 'number' && Number.isFinite(r.requireMinCount)
              ? { requireMinCount: Math.max(1, Math.floor(r.requireMinCount)) }
              : {}),
            ...(typeof r.expression === 'string' ? { expression: r.expression } : {}),
          }))
      : [];
    const noCausePhrases = Array.isArray(p.noCausePhrases)
      ? p.noCausePhrases.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : undefined;
    return { disabledBuiltins, rules, ...(noCausePhrases ? { noCausePhrases } : {}) };
  } catch {
    return EMPTY_QUALITY_CONFIG;
  }
}

export function qualityConfigOf(entries: Entries): QualityConfig {
  const entry = entries.get(QUALITY_CONFIG_ID);
  if (!entry) return EMPTY_QUALITY_CONFIG;
  let cfg = cache.get(entry);
  if (!cfg) {
    cfg = parseQualityConfig(entry.detail);
    cache.set(entry, cfg);
  }
  return cfg;
}

export const setQualityConfigAction = (config: QualityConfig) => ({
  do: 'setSection' as const,
  section: QUALITY_SECTION,
  json: JSON.stringify(config),
});

export const APPROVED_FORMULAS_STORAGE_KEY = 'hazwright:approved-formulas';

/**
 * Deterministic fingerprint over all enabled custom formula expressions (Audit-3 Task 14 / M5).
 * Identical formula sets yield the same string; any changed or added expression yields a new one.
 * Returns `''` when there are no enabled formula rules.
 */
export function formulaFingerprint(config: QualityConfig): string {
  const exprs = config.rules
    .filter((r) => r.enabled && r.mode === 'formula')
    .map((r) => (r.expression ?? '').trim())
    .sort();
  if (!exprs.length) return '';
  const canonical = JSON.stringify(exprs);
  // Deterministic 64-bit FNV-1a (two 32-bit halves) + length for compact, collision-resistant storage.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i++) {
    const c = canonical.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `f1:${canonical.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function readApprovedSet(storage?: Pick<Storage, 'getItem'>): Set<string> {
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    const raw = s?.getItem(APPROVED_FORMULAS_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((x): x is string => typeof x === 'string' && x.length > 0)) : new Set();
  } catch {
    return new Set();
  }
}

export function isFormulaApproved(config: QualityConfig, storage?: Pick<Storage, 'getItem'>): boolean {
  const fp = formulaFingerprint(config);
  if (!fp) return true;
  return readApprovedSet(storage).has(fp);
}

export function rememberApprovedFormulas(config: QualityConfig, storage?: Pick<Storage, 'getItem' | 'setItem'>): void {
  const fp = formulaFingerprint(config);
  if (!fp) return;
  try {
    const s = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!s) return;
    const set = readApprovedSet(s);
    set.add(fp);
    // Keep most recent 64 approved formula fingerprints.
    const list = [...set].slice(-64);
    s.setItem(APPROVED_FORMULAS_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // storage may be unavailable
  }
}

export type ScenarioRuleContext = {
  node: string;
  deviation: string;
  cause: string;
  consequence: string;
  severityCode: string;
  severityName: string;
  severityRank: number;
  likelihoodCode: string;
  likelihoodName: string;
  beforeRisk: string;
  afterRisk: string;
  effectiveRisk: string;
  safeguardCount: number;
  recommendationCount: number;
  hasLopa: boolean;
  hasOwner: boolean;
  hasDueDate: boolean;
  safeguards: string;
  recommendations: string;
  columns: Record<string, string>;
};

function readSimpleField(ctx: ScenarioRuleContext, field: SimpleWhenField | undefined): string | number | boolean {
  if (!field) return '';
  if (field.startsWith('col:')) return ctx.columns[field.slice(4)] ?? '';
  switch (field) {
    case 'severityCode':
      return ctx.severityCode;
    case 'severityName':
      return ctx.severityName;
    case 'beforeRisk':
      return ctx.beforeRisk;
    case 'afterRisk':
      return ctx.afterRisk;
    case 'effectiveRisk':
      return ctx.effectiveRisk;
    case 'cause':
      return ctx.cause;
    case 'consequence':
      return ctx.consequence;
    case 'deviation':
      return ctx.deviation;
    case 'node':
      return ctx.node;
    case 'safeguardCount':
      return ctx.safeguardCount;
    case 'recommendationCount':
      return ctx.recommendationCount;
    case 'hasLopa':
      return ctx.hasLopa;
    default:
      return '';
  }
}

function matchCondition(actual: string | number | boolean, op: SimpleWhenOp, expected: string): boolean {
  const sActual = String(actual ?? '').trim();
  const sExp = expected.trim();
  const lActual = sActual.toLowerCase();
  const lExp = sExp.toLowerCase();
  const nActual = Number(sActual);
  const nExp = Number(sExp);
  const bothNum = sActual !== '' && sExp !== '' && Number.isFinite(nActual) && Number.isFinite(nExp);

  switch (op) {
    case 'equals':
      return bothNum ? nActual === nExp : lActual === lExp;
    case 'notEquals':
      return bothNum ? nActual !== nExp : lActual !== lExp;
    case 'contains':
      return lExp.length > 0 && lActual.includes(lExp);
    case 'notContains':
      return lExp.length > 0 && !lActual.includes(lExp);
    case 'empty':
      return sActual.length === 0 || actual === false;
    case 'notEmpty':
      return sActual.length > 0 && actual !== false;
    case 'gte':
      return bothNum ? nActual >= nExp : lActual >= lExp;
    case 'lte':
      return bothNum ? nActual <= nExp : lActual <= lExp;
  }
}

function meetsRequirement(ctx: ScenarioRuleContext, target: SimpleRequireTarget | undefined, minCount = 1): boolean {
  if (!target) return true;
  if (target.startsWith('col:')) return (ctx.columns[target.slice(4)] ?? '').trim().length > 0;
  switch (target) {
    case 'recommendation':
      return ctx.recommendationCount >= minCount;
    case 'safeguard':
      return ctx.safeguardCount >= minCount;
    case 'lopa':
      return ctx.hasLopa;
    case 'consequence':
      return ctx.consequence.trim().length > 0;
    case 'cause':
      return ctx.cause.trim().length > 0;
    case 'owner':
      return ctx.recommendationCount === 0 || ctx.hasOwner;
    case 'dueDate':
      return ctx.recommendationCount === 0 || ctx.hasDueDate;
    default:
      return true;
  }
}

/** Returns true if a simple rule FLAGS (finds an issue on) this scenario context. */
export function evaluateSimpleRule(rule: CustomQualityRule, ctx: ScenarioRuleContext): boolean {
  if (!rule.whenField || !rule.whenOp) return false;
  const actual = readSimpleField(ctx, rule.whenField);
  if (!matchCondition(actual, rule.whenOp, rule.whenValue ?? '')) return false;
  return !meetsRequirement(ctx, rule.requireTarget, rule.requireMinCount ?? 1);
}

// ---------------------------------------------------------------------------
// Safe zero-eval expression parser & evaluator for Advanced Formula Checks
// Supports: &&, ||, !, ==, !=, >=, <=, >, <, (, ), string/number/bool literals,
// identifiers, col("id"), .includes("x"), .startsWith("x"), .toLowerCase(), .length
// ---------------------------------------------------------------------------
type Tok =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'id'; v: string }
  | { k: 'op'; v: string }
  | { k: 'punc'; v: '(' | ')' | '.' | ',' };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const q = ch;
      let s = '';
      i++;
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\' && i + 1 < src.length) {
          i++;
          s += src[i]!;
        } else {
          s += src[i]!;
        }
        i++;
      }
      if (i >= src.length) throw new Error('Unterminated string literal');
      i++;
      out.push({ k: 'str', v: s });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '==' || two === '!=' || two === '>=' || two === '<=') {
      out.push({ k: 'op', v: two });
      i += 2;
      continue;
    }
    if (ch === '!' || ch === '>' || ch === '<') {
      out.push({ k: 'op', v: ch });
      i++;
      continue;
    }
    if (ch === '(' || ch === ')' || ch === '.' || ch === ',') {
      out.push({ k: 'punc', v: ch });
      i++;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < src.length && /[0-9.]/.test(src[j]!)) j++;
      const num = Number(src.slice(i, j));
      if (!Number.isFinite(num)) throw new Error(`Invalid number "${src.slice(i, j)}"`);
      out.push({ k: 'num', v: num });
      i = j;
      continue;
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      let j = i;
      while (j < src.length && /[a-zA-Z0-9_$-]/.test(src[j]!)) j++;
      out.push({ k: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    throw new Error(`Unexpected character "${ch}"`);
  }
  return out;
}

type Val = string | number | boolean;

export function parseAndEvalFormula(expr: string, ctx: ScenarioRuleContext): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return false;
  const tokens = tokenize(trimmed);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];

  const lookup = (name: string): Val => {
    switch (name) {
      case 'true':
        return true;
      case 'false':
        return false;
      case 'node':
        return ctx.node;
      case 'deviation':
        return ctx.deviation;
      case 'cause':
        return ctx.cause;
      case 'consequence':
        return ctx.consequence;
      case 'severityCode':
      case 'severity':
        return Number.isFinite(Number(ctx.severityCode)) && ctx.severityCode !== '' ? Number(ctx.severityCode) : ctx.severityCode;
      case 'severityName':
        return ctx.severityName;
      case 'severityRank':
        return ctx.severityRank;
      case 'likelihoodCode':
      case 'likelihood':
        return ctx.likelihoodCode;
      case 'likelihoodName':
        return ctx.likelihoodName;
      case 'beforeRisk':
        return ctx.beforeRisk;
      case 'afterRisk':
        return ctx.afterRisk;
      case 'effectiveRisk':
      case 'risk':
        return ctx.effectiveRisk;
      case 'safeguardCount':
        return ctx.safeguardCount;
      case 'recommendationCount':
        return ctx.recommendationCount;
      case 'hasLopa':
        return ctx.hasLopa;
      case 'hasOwner':
        return ctx.hasOwner;
      case 'hasDueDate':
        return ctx.hasDueDate;
      case 'safeguards':
        return ctx.safeguards;
      case 'recommendations':
        return ctx.recommendations;
      default:
        return ctx.columns[name] ?? '';
    }
  };

  function parseOr(): Val {
    let left = parseAnd();
    while (peek()?.k === 'op' && peek()!.v === '||') {
      take();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  }

  function parseAnd(): Val {
    let left = parseCompare();
    while (peek()?.k === 'op' && peek()!.v === '&&') {
      take();
      const right = parseCompare();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  }

  function parseCompare(): Val {
    let left = parseUnary();
    while (peek()?.k === 'op' && ['==', '!=', '>=', '<=', '>', '<'].includes(String(peek()!.v))) {
      const op = String(take()!.v);
      const right = parseUnary();
      const ln = Number(left);
      const rn = Number(right);
      const bothNum =
        typeof left !== 'boolean' &&
        typeof right !== 'boolean' &&
        String(left).trim() !== '' &&
        String(right).trim() !== '' &&
        Number.isFinite(ln) &&
        Number.isFinite(rn);
      if (op === '==') left = bothNum ? ln === rn : String(left).toLowerCase() === String(right).toLowerCase();
      else if (op === '!=') left = bothNum ? ln !== rn : String(left).toLowerCase() !== String(right).toLowerCase();
      else if (op === '>=') left = bothNum ? ln >= rn : String(left) >= String(right);
      else if (op === '<=') left = bothNum ? ln <= rn : String(left) <= String(right);
      else if (op === '>') left = bothNum ? ln > rn : String(left) > String(right);
      else if (op === '<') left = bothNum ? ln < rn : String(left) < String(right);
    }
    return left;
  }

  function parseUnary(): Val {
    if (peek()?.k === 'op' && peek()!.v === '!') {
      take();
      return !Boolean(parseUnary());
    }
    return parsePostfix();
  }

  function parsePostfix(): Val {
    let val = parsePrimary();
    while (peek()?.k === 'punc' && peek()!.v === '.') {
      take();
      const prop = take();
      if (!prop || prop.k !== 'id') throw new Error('Expected property or method name after "."');
      if (prop.v === 'length') {
        val = String(val).length;
        continue;
      }
      if (peek()?.k === 'punc' && peek()!.v === '(') {
        take();
        const args: Val[] = [];
        if (!(peek()?.k === 'punc' && peek()!.v === ')')) {
          args.push(parseOr());
          while (peek()?.k === 'punc' && peek()!.v === ',') {
            take();
            args.push(parseOr());
          }
        }
        const close = take();
        if (!close || close.k !== 'punc' || close.v !== ')') throw new Error('Expected ")"');
        const s = String(val);
        if (prop.v === 'includes') val = s.toLowerCase().includes(String(args[0] ?? '').toLowerCase());
        else if (prop.v === 'startsWith') val = s.toLowerCase().startsWith(String(args[0] ?? '').toLowerCase());
        else if (prop.v === 'endsWith') val = s.toLowerCase().endsWith(String(args[0] ?? '').toLowerCase());
        else if (prop.v === 'toLowerCase') val = s.toLowerCase();
        else if (prop.v === 'trim') val = s.trim();
        else throw new Error(`Unsupported method "${prop.v}"`);
      } else {
        throw new Error(`Unsupported property "${prop.v}"`);
      }
    }
    return val;
  }

  function parsePrimary(): Val {
    const t = take();
    if (!t) throw new Error('Unexpected end of expression');
    if (t.k === 'num' || t.k === 'str') return t.v;
    if (t.k === 'punc' && t.v === '(') {
      const inner = parseOr();
      const close = take();
      if (!close || close.k !== 'punc' || close.v !== ')') throw new Error('Missing closing ")"');
      return inner;
    }
    if (t.k === 'id') {
      if (t.v === 'col' && peek()?.k === 'punc' && peek()!.v === '(') {
        take();
        const arg = parseOr();
        const close = take();
        if (!close || close.k !== 'punc' || close.v !== ')') throw new Error('Expected ")" after col(...)');
        return ctx.columns[String(arg)] ?? '';
      }
      return lookup(t.v);
    }
    throw new Error('Unexpected token in expression');
  }

  const res = parseOr();
  if (pos < tokens.length) throw new Error('Unexpected trailing tokens in expression');
  return Boolean(res);
}

/** Validates a formula expression without needing real study rows. Returns error message or null if valid. */
export function validateFormula(expr: string): string | null {
  if (!expr.trim()) return 'Enter a formula expression.';
  const sample: ScenarioRuleContext = {
    node: '',
    deviation: '',
    cause: '',
    consequence: '',
    severityCode: '4',
    severityName: 'Major',
    severityRank: 3,
    likelihoodCode: 'C',
    likelihoodName: 'Possible',
    beforeRisk: 'High',
    afterRisk: 'Medium',
    effectiveRisk: 'Medium',
    safeguardCount: 1,
    recommendationCount: 0,
    hasLopa: false,
    hasOwner: false,
    hasDueDate: false,
    safeguards: '',
    recommendations: '',
    columns: {},
  };
  try {
    parseAndEvalFormula(expr, sample);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
