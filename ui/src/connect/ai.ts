import { api } from '../study/api';
import { causeCountLabel, consequencesOf, linkedItems, type Entries, type Index } from '../study/model';
import { causeWording, deviationCounts, locate } from '../study/study-walk';

const V1 = '/v1/chat/completions', LH = 'http://localhost:', HS = 'https://';
const P_DATA = [
  ['ollama', 'Ollama (Local)', 'local', `${LH}11434/api/chat`, 'llama3.1', false, 'Local Ollama models.'],
  ['lmstudio', 'LM Studio (Local)', 'local', `${LH}1234${V1}`, 'local-model', false, 'Local LM Studio.'],
  ['local-openai', 'Custom Local Server', 'local', `${LH}8000${V1}`, 'default', false, 'Any server on this computer that works like OpenAI.'],
  ['anthropic', 'Anthropic Claude', 'api', `${HS}api.anthropic.com/v1/messages`, 'claude-sonnet-5-6', true, 'Needs an Anthropic API key.'],
  ['openai', 'OpenAI', 'api', `${HS}api.openai.com${V1}`, 'gpt-4.1', true, 'Needs an OpenAI API key.'],
  ['gemini', 'Google Gemini', 'api', `${HS}generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`, 'gemini-2.5-flash', true, 'Needs a Gemini API key.'],
  ['openrouter', 'OpenRouter', 'api', `${HS}openrouter.ai/api${V1}`, 'anthropic/claude-sonnet-4.6', true, 'Needs an OpenRouter API key.'],
  ['custom-openai', 'Another service (works like OpenAI)', 'api', `${HS}api.example.com${V1}`, 'gpt-4.1', false, 'Any online service that works like OpenAI.'],
] as const;

const RETIRED_MODELS: Record<string, string> = {
  'claude-sonnet-4-20250514': 'claude-sonnet-5-6',
  'claude-3-5-sonnet-20241022': 'claude-sonnet-5-6',
  'claude-3-5-sonnet-20240620': 'claude-sonnet-5-6',
  'anthropic/claude-sonnet-5-6': 'anthropic/claude-sonnet-4.6',
  'anthropic/claude-sonnet-4-20250514': 'anthropic/claude-sonnet-4.6',
  'anthropic/claude-3.5-sonnet': 'anthropic/claude-sonnet-4.6',
};

export const AI_STORAGE_KEY = 'hazwright.ai.v1';
export const AI_SECRET_KEY = 'ai.apiKey';
export type AiProviderId = (typeof P_DATA)[number][0];
export type AiProviderKind = 'local' | 'api';
export type AiProviderMeta = { id: AiProviderId; label: string; kind: AiProviderKind; defaultEndpoint: string; defaultModel: string; requiresApiKey: boolean; description: string };
export type AiConfig = { provider: AiProviderId; endpoint: string; model: string; apiKey: string; temperature: number; maxTokens: number; enabled: boolean };
export type StorageLike = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem?: (k: string) => void };
export type SecretStoreLike = {
  secretGet?: (key: string) => Promise<string | null>;
  secretSet?: (key: string, value: string) => Promise<void>;
  secretDelete?: (key: string) => Promise<void>;
};
export type AiHttpRequest = { url: string; method: 'POST'; headers: Record<string, string>; body: string };
export type AiHttpResponse = { status: number; ok: boolean; body: string };
export type AiTransport = (req: AiHttpRequest, sig?: AbortSignal) => Promise<AiHttpResponse>;
export type ParsedAiResponse = { text: string; model?: string; usage?: { inputTokens?: number; outputTokens?: number } };
export type AiTaskId = 'suggest-hazop' | 'suggest-lopa' | 'audit-node' | 'pha-prep' | 'scribe-assist' | 'suggest-bowtie' | 'suggest-checklist' | 'draft-summary' | 'custom';
export type AiTaskMeta = { id: AiTaskId; label: string; description: string; needsTopic?: boolean; needsPidInput?: boolean; needsScribeNotes?: boolean; isCustom?: boolean };
export type AiTaskContext = {
  studyTitle?: string; nodeName?: string; nodeIntent?: string; deviationName?: string;
  causeText?: string; consequenceText?: string; existingSafeguards?: string[]; existingRecommendations?: string[];
  nodeSummary?: string; drawings?: string; pidTags?: string; scribeNotes?: string; topic?: string; customPrompt?: string;
};
export type AiSuggestionKind = 'hazop-scenario' | 'pha-prep-item' | 'lopa-layer' | 'audit-finding' | 'bowtie-element' | 'checklist-item' | 'summary-draft' | 'custom-note';
export type AiSuggestion = { id: string; kind: AiSuggestionKind; title: string; body: string; fields: Record<string, string> };
export type AiTaskResult = { rawText: string; suggestions: AiSuggestion[]; model?: string; usage?: ParsedAiResponse['usage'] };

export const AI_PROVIDERS: AiProviderMeta[] = P_DATA.map(([id, label, kind, defaultEndpoint, defaultModel, requiresApiKey, description]) =>
  ({ id, label, kind, defaultEndpoint, defaultModel, requiresApiKey, description }));

export const AI_TASKS: AiTaskMeta[] = [
  { id: 'suggest-hazop', label: 'Suggest HAZOP Scenarios', description: 'Causes, consequences, safeguards, actions.' },
  { id: 'pha-prep', label: 'Prep: deviations and P&ID check', description: 'Deviations, Parking Lot questions, hazards.', needsPidInput: true },
  { id: 'scribe-assist', label: 'Clean up workshop notes', description: 'Turns shorthand into rows you can add with one click.', needsScribeNotes: true },
  { id: 'suggest-lopa', label: 'Suggest LOPA Initiating Event & IPLs', description: 'Initiating event frequency and IPLs.' },
  { id: 'audit-node', label: 'Check this node', description: 'Missed deviations or weak safeguards.' },
  { id: 'suggest-bowtie', label: 'Suggest Bowtie Barriers', description: 'Threats, barriers, degradation factors.', needsTopic: true },
  { id: 'suggest-checklist', label: 'Suggest Checklist Items', description: 'Safety checklist questions.', needsTopic: true },
  { id: 'draft-summary', label: 'Draft Executive / Node Summary', description: 'Engineering summary for report.' },
  { id: 'custom', label: 'Ask your own question', description: 'Ask anything about process safety.', isCustom: true },
];

type Obj = Record<string, unknown>;
const s = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const o = (v: unknown): Obj | undefined => (v && typeof v === 'object' ? (v as Obj) : undefined);
const VALID = new Set<AiProviderId>(AI_PROVIDERS.map((p) => p.id));
const memorySecrets = new Map<string, string>();

const defaultSecrets = (): SecretStoreLike => api as unknown as SecretStoreLike;

export const providerMeta = (id: AiProviderId): AiProviderMeta => AI_PROVIDERS.find((p) => p.id === id) ?? AI_PROVIDERS[0];
export const defaultAiConfig = (p: AiProviderId = 'ollama'): AiConfig => {
  const m = providerMeta(p);
  return { provider: m.id, endpoint: m.defaultEndpoint, model: m.defaultModel, apiKey: '', temperature: 0.2, maxTokens: 1600, enabled: false };
};

export function upgradeRetiredAiModel(provider: AiProviderId, model: string): string {
  const trimmed = model.trim();
  if (!trimmed) return providerMeta(provider).defaultModel;
  return RETIRED_MODELS[trimmed.toLowerCase()] ?? trimmed;
}

const storeOf = (st?: StorageLike): StorageLike | null => {
  if (st) return st;
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
};

export function validateAiEndpointUrl(raw: string): string | null {
  const ep = raw.trim();
  if (!ep) return 'Enter a web address.';
  let parsed: URL;
  try {
    parsed = new URL(ep.replace(/\{model\}/g, 'model'));
  } catch {
    return 'Enter a full web address, such as https://… (or http://localhost for AI on this computer).';
  }
  if (parsed.protocol === 'https:') return null;
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') return null;
    return 'An online address must start with https://. Only an address on this computer, such as http://localhost, may use http://.';
  }
  return 'The address must start with https:// (or http://localhost for AI on this computer).';
}

export function loadAiConfig(st?: StorageLike): AiConfig {
  const raw = storeOf(st)?.getItem(AI_STORAGE_KEY);
  if (!raw) return defaultAiConfig();
  try {
    const p = JSON.parse(raw) as Partial<AiConfig>, id = VALID.has(p.provider as AiProviderId) ? (p.provider as AiProviderId) : 'ollama';
    const b = defaultAiConfig(id), t = n(p.temperature), k = n(p.maxTokens);
    const savedModel = s(p.model).trim();
    const model = savedModel ? upgradeRetiredAiModel(id, savedModel) : b.model;
    return {
      provider: id, endpoint: s(p.endpoint).trim() ? s(p.endpoint) : b.endpoint, model,
      // Secrets are never persisted in localStorage; hydrated via loadAiConfigWithSecret.
      apiKey: '', temperature: t !== undefined ? Math.max(0, Math.min(2, t)) : b.temperature,
      maxTokens: k !== undefined && k > 0 ? Math.round(k) : b.maxTokens, enabled: p.enabled === true,
    };
  } catch { return defaultAiConfig(); }
}

/** Saves non-secret AI settings to localStorage (apiKey is intentionally stripped). */
export const saveAiConfig = (c: AiConfig, st?: StorageLike): AiConfig => {
  try {
    const { apiKey: _stripped, ...nonSecret } = c;
    void _stripped;
    storeOf(st)?.setItem(AI_STORAGE_KEY, JSON.stringify(nonSecret));
  } catch { /* noop */ }
  return c;
};

export const resetAiConfig = (st?: StorageLike): AiConfig => {
  const x = storeOf(st);
  try { x?.removeItem ? x.removeItem(AI_STORAGE_KEY) : x?.setItem(AI_STORAGE_KEY, ''); } catch { /* noop */ }
  memorySecrets.delete(AI_SECRET_KEY);
  return defaultAiConfig();
};

export async function loadAiConfigWithSecret(st?: StorageLike, secrets: SecretStoreLike = defaultSecrets()): Promise<AiConfig> {
  const base = loadAiConfig(st);
  let apiKey = '';
  try {
    if (secrets.secretGet) {
      apiKey = (await secrets.secretGet(AI_SECRET_KEY)) ?? '';
    } else {
      apiKey = memorySecrets.get(AI_SECRET_KEY) ?? '';
    }
  } catch {
    apiKey = memorySecrets.get(AI_SECRET_KEY) ?? '';
  }
  // One-time scrub if a legacy plain-text key was still sitting in localStorage.
  const raw = storeOf(st)?.getItem(AI_STORAGE_KEY);
  if (raw) {
    try {
      const legacy = JSON.parse(raw) as Partial<AiConfig>;
      if (typeof legacy.apiKey === 'string' && legacy.apiKey.trim()) {
        if (!apiKey) {
          apiKey = legacy.apiKey.trim();
          await saveAiSecret(apiKey, secrets);
        }
        saveAiConfig({ ...base, apiKey: '' }, st);
      }
    } catch { /* ignore */ }
  }
  return { ...base, apiKey };
}

export async function saveAiSecret(apiKey: string, secrets: SecretStoreLike = defaultSecrets()): Promise<void> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    memorySecrets.delete(AI_SECRET_KEY);
    try { await secrets.secretDelete?.(AI_SECRET_KEY); } catch { /* noop */ }
    return;
  }
  memorySecrets.set(AI_SECRET_KEY, trimmed);
  try { await secrets.secretSet?.(AI_SECRET_KEY, trimmed); } catch { /* noop */ }
}

export async function saveAiConfigWithSecret(c: AiConfig, st?: StorageLike, secrets: SecretStoreLike = defaultSecrets()): Promise<AiConfig> {
  saveAiConfig(c, st);
  await saveAiSecret(c.apiKey, secrets);
  return c;
}

export async function resetAiConfigWithSecret(st?: StorageLike, secrets: SecretStoreLike = defaultSecrets()): Promise<AiConfig> {
  const cfg = resetAiConfig(st);
  try { await secrets.secretDelete?.(AI_SECRET_KEY); } catch { /* noop */ }
  return cfg;
}

export const validateAiConfig = (c: AiConfig): string | null => {
  const epErr = validateAiEndpointUrl(c.endpoint);
  if (epErr) return epErr;
  if (!c.model.trim()) return 'Enter a model name.';
  if (providerMeta(c.provider).requiresApiKey && !c.apiKey.trim()) return `${providerMeta(c.provider).label} requires an API key.`;
  return null;
};

export const fetchAiTransport: AiTransport = async (req, signal) => {
  const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal });
  return { status: r.status, ok: r.ok, body: await r.text() };
};

export function buildAiRequest(c: AiConfig, sys: string, usr: string): AiHttpRequest {
  const ep = c.endpoint.trim(), model = c.model.trim(), key = c.apiKey.trim(), { temperature, maxTokens: max_tokens, provider: pr } = c;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const messages = [{ role: 'system', content: sys }, { role: 'user', content: usr }];
  const post = (url: string, body: unknown): AiHttpRequest => ({ url, method: 'POST', headers, body: JSON.stringify(body) });

  if (pr === 'ollama') return post(ep, { model, stream: false, options: { temperature, num_predict: max_tokens }, messages });
  if (pr === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (key) headers['x-api-key'] = key;
    // Anthropic Claude 5.x models reject `temperature`; omit it from Anthropic requests.
    return post(ep, { model, max_tokens, system: sys, messages: [messages[1]] });
  }
  if (pr === 'gemini') {
    if (key) headers['x-goog-api-key'] = key;
    return post(ep.includes('{model}') ? ep.replace('{model}', encodeURIComponent(model)) : ep, {
      systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts: [{ text: usr }] }],
      generationConfig: { temperature, maxOutputTokens: max_tokens },
    });
  }
  if (key) headers.authorization = `Bearer ${key}`;
  if (pr === 'openrouter') headers['x-title'] = 'Hazwright PHA';
  return post(ep, { model, temperature, max_tokens, messages });
}

export function parseAiResponse(p: AiProviderId, json: unknown): ParsedAiResponse {
  const obj = o(json);
  if (!obj) throw new Error('The AI service sent an answer Hazwright could not read.');
  if (obj.error) throw new Error(`The AI service reported a problem: ${typeof obj.error === 'string' ? obj.error : s(o(obj.error)?.message) || JSON.stringify(obj.error)}`);
  const joinT = (a: unknown) => (Array.isArray(a) ? a : []).map((x) => s(o(x)?.text)).filter(Boolean).join('\n');
  const c0 = (k: string) => (Array.isArray(obj[k]) ? o((obj[k] as unknown[])[0]) : undefined);
  const [text, model, u, ik, ok, err] =
    p === 'ollama' ? [s(o(obj.message)?.content) || s(obj.response), obj.model, obj, 'prompt_eval_count', 'eval_count', 'Ollama sent an empty answer.']
    : p === 'anthropic' ? [joinT(obj.content), obj.model, o(obj.usage), 'input_tokens', 'output_tokens', 'Claude sent an empty answer.']
    : p === 'gemini' ? [joinT(o(c0('candidates')?.content)?.parts), obj.modelVersion, o(obj.usageMetadata), 'promptTokenCount', 'candidatesTokenCount', 'Gemini sent an empty answer.']
    : [s(o(c0('choices')?.message)?.content) || s(c0('choices')?.text), obj.model, o(obj.usage), 'prompt_tokens', 'completion_tokens', 'The AI service sent an empty answer.'];
  if (!text.trim()) throw new Error(err);
  return { text, model: s(model) || undefined, usage: u ? { inputTokens: n(u[ik]), outputTokens: n(u[ok]) } : undefined };
}

const SYS = 'Process safety engineer (IEC 61882/61511/CCPS). Be concise; never invent tags.';
const J = 'Return ONLY a JSON array of objects with keys: ';
const SPECS: Record<Exclude<AiTaskId, 'scribe-assist' | 'custom'>, [string, string]> = {
  'suggest-hazop': ['"cause","consequence","safeguards","recommendations".', 'HAZOP scenarios:'],
  'pha-prep': ['"category" ("deviation"|"parking_lot_question"|"equipment_hazard"),"title","detail","rationale".', 'PHA Prep items:'],
  'suggest-lopa': ['"role" ("initiating_event"|"ipl"|"modifier"),"name","value","rationale".', 'LOPA layers:'],
  'audit-node': ['"severity" ("high"|"medium"|"low"),"category","finding","recommendation".', 'Audit node:'],
  'suggest-bowtie': ['"side" ("threat"|"preventive_barrier"|"mitigative_barrier"|"consequence"|"degradation_factor"),"title","detail".', 'Bowtie elements:'],
  'suggest-checklist': ['"question","category","reference".', 'Checklist items:'],
  'draft-summary': ['Write a concise PHA summary.', 'Summary:'],
};

export function buildTaskPrompts(id: AiTaskId, c: AiTaskContext): { systemPrompt: string; userPrompt: string } {
  const b = ([
    ['Study', c.studyTitle], ['Node', c.nodeName], ['Intent', c.nodeIntent], ['Deviation', c.deviationName],
    ['Cause', c.causeText], ['Consequence', c.consequenceText], ['Safeguards', c.existingSafeguards?.join('; ')],
    ['Recommendations', c.existingRecommendations?.join('; ')], ['Summary', c.nodeSummary],
    ['Drawings', c.drawings], ['Tags', c.pidTags], ['Topic', c.topic],
  ] as const).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n') || '(No context)';
  if (id === 'scribe-assist') return {
    systemPrompt: `${SYS}\nClean shorthand for 1-click Apply. ${J}"cause","consequence","safeguards","recommendations",optional "deviation".`,
    userPrompt: `Notes:\n${c.scribeNotes?.trim() || '(none)'}\n\nContext:\n${b}`,
  };
  if (id === 'custom') return { systemPrompt: SYS, userPrompt: `${c.customPrompt?.trim() || 'Safety insights.'}\n\nContext:\n${b}` };
  const [sp, up] = SPECS[id];
  return { systemPrompt: `${SYS}\n${id === 'draft-summary' ? sp : J + sp}`, userPrompt: `${up}\n\n${b}` };
}

const asStr = (v: unknown): string => typeof v === 'string' ? v.trim() : typeof v === 'number' || typeof v === 'boolean' ? String(v) : Array.isArray(v) ? v.map(asStr).filter(Boolean).join('; ') : '';
const WRAPS = ['suggestions', 'items', 'scenarios', 'findings', 'layers', 'elements', 'cards', 'prep', 'deviations', 'questions', 'hazards'];

function parseArr(raw: string): Obj[] | null {
  const i = raw.indexOf('['), j = raw.lastIndexOf(']');
  const cands = [raw.trim(), ...Array.from(raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi), (m) => m[1]?.trim()).filter(Boolean), ...(i >= 0 && j > i ? [raw.slice(i, j + 1)] : [])];
  const objs = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is Obj => Boolean(x && typeof x === 'object')) : []);
  for (const c of cands) {
    try {
      const p: unknown = JSON.parse(c), top = objs(p);
      if (top.length) return top;
      const po = o(p);
      if (po) for (const k of WRAPS) { const sub = objs(po[k]); if (sub.length) return sub; }
    } catch { /* next */ }
  }
  return null;
}

export function extractSuggestions(id: AiTaskId, rawText: string): AiSuggestion[] {
  const t = rawText.trim();
  if (!t) return [];
  const note = (sid: string, kind: AiSuggestionKind, title: string): AiSuggestion[] => [{ id: sid, kind, title, body: t, fields: { text: t } }];
  if (id === 'draft-summary') return note(`${id}_1`, 'summary-draft', 'Draft Summary');
  if (id === 'custom') return note(`${id}_1`, 'custom-note', 'AI Response');
  const rows = parseArr(t);
  if (!rows) return note(`${id}_fallback_1`, 'custom-note', 'AI Response (Unstructured)');

  return rows.map((r, i): AiSuggestion => {
    const sid = `${id}_${i + 1}`, n1 = i + 1;
    const g = (...ks: string[]) => { for (const k of ks) { const v = asStr(r[k]); if (v) return v; } return ''; };
    const mk = (kind: AiSuggestionKind, title: string, ls: (string | false | '')[], fields: Record<string, string>, sep = '\n'): AiSuggestion =>
      ({ id: sid, kind, title, body: ls.filter(Boolean).join(sep), fields });

    if (id === 'suggest-hazop' || id === 'scribe-assist') {
      const c = g('cause'), cq = g('consequence'), dv = g('deviation'), sg = g('safeguards', 'safeguard'), rc = g('recommendations', 'recommendation');
      return mk('hazop-scenario', c || `${id === 'scribe-assist' ? 'Cleaned' : 'HAZOP'} Scenario ${n1}`,
        [dv && `Deviation: ${dv}`, cq && `Consequence: ${cq}`, sg && `Safeguards: ${sg}`, rc && `Recommendations: ${rc}`],
        { cause: c, consequence: cq, safeguards: sg, recommendations: rc, ...(dv ? { deviation: dv } : {}) });
    }
    if (id === 'pha-prep') {
      const rc = g('category', 'type').toLowerCase();
      const [cat, b] = /park|question/.test(rc) ? ['parking_lot_question', 'Parking Lot'] : /hazard|equip/.test(rc) ? ['equipment_hazard', 'Equipment Hazard'] : ['deviation', 'Deviation'];
      const ttl = g('title', 'name', 'deviation', 'question') || `Prep Item ${n1}`, det = g('detail', 'description', 'hazard'), rat = g('rationale', 'notes', 'reference');
      return mk('pha-prep-item', `[${b}] ${ttl}`, [det, rat && `Rationale: ${rat}`], { category: cat, title: ttl, detail: det, rationale: rat });
    }
    if (id === 'suggest-lopa') {
      const rl = g('role') || 'ipl', nm = g('name') || `Layer ${n1}`, vl = g('value', 'pfd', 'frequency'), rat = g('rationale', 'notes');
      return mk('lopa-layer', `${rl === 'initiating_event' ? 'Initiating Event' : rl === 'modifier' ? 'Modifier' : 'IPL'}: ${nm}`, [vl && `Value: ${vl}`, rat], { role: rl, name: nm, value: vl, rationale: rat }, ' — ');
    }
    if (id === 'audit-node') {
      const sv = g('severity') || 'medium', cat = g('category') || 'Quality Gap', fn = g('finding'), rc = g('recommendation');
      return mk('audit-finding', `[${sv.toUpperCase()}] ${cat}`, [fn, rc && `Recommendation: ${rc}`], { severity: sv, category: cat, finding: fn, recommendation: rc });
    }
    if (id === 'suggest-bowtie') {
      const sd = g('side') || 'preventive_barrier', ttl = g('title', 'name') || `Bowtie Element ${n1}`, det = g('detail', 'description');
      return mk('bowtie-element', `${sd.replace(/_/g, ' ')}: ${ttl}`, [det], { side: sd, title: ttl, detail: det });
    }
    const q = g('question', 'text') || `Checklist Item ${n1}`, cat = g('category') || 'General', rf = g('reference', 'rationale');
    return mk('checklist-item', q, [cat && `Category: ${cat}`, rf && `Ref: ${rf}`], { question: q, category: cat, reference: rf }, ' · ');
  });
}

export function buildContextFromEntries(entries: Entries, index: Index, focus?: { studyTitle?: string; nodeId?: string; deviationId?: string; causeId?: string }): AiTaskContext {
  const ctx: AiTaskContext = focus?.studyTitle ? { studyTitle: focus.studyTitle } : {};
  const get = (id?: string | null) => (id ? entries.get(id) : undefined);
  const focused = get(focus?.causeId);
  const loc = focus?.causeId ? locate(entries, focus.causeId) : null;
  const dev = get(focus?.deviationId) ?? loc?.deviation ?? get(focused?.parent);
  const node = get(focus?.nodeId) ?? loc?.node ?? get(dev?.parent) ?? index.nodes[0];
  if (node) {
    ctx.nodeName = node.text;
    if (node.detail) ctx.nodeIntent = node.detail;
    const dwg: string[] = [], tags: string[] = [];
    for (const [k, v] of Object.entries(node.values)) if (v.trim()) (/drawing|dwg|p&?id/i.test(k) ? dwg : /tag|equip|asset|line/i.test(k) ? tags : null)?.push(v.trim());
    if (dwg.length) ctx.drawings = dwg.join(', ');
    if (tags.length) ctx.pidTags = tags.join(', ');
    const devs = index.childrenOf(node.id).filter((e) => e.kind === 'deviation');
    if (devs.length) {
      ctx.nodeSummary = devs.slice(0, 12).map((d) => {
        const { causes, consequences } = deviationCounts(index, d.id, entries);
        return `- ${d.text} (${causeCountLabel(causes, consequences)})`;
      }).join('\n');
    }
  }
  if (dev) ctx.deviationName = dev.text;
  if (focused) {
    ctx.causeText = causeWording(entries, focused);
    if (focused.kind === 'cause') {
      const subs = consequencesOf(index, focused.id);
      const cqs = subs.map((sc) => sc.detail.trim()).filter(Boolean);
      if (cqs.length) ctx.consequenceText = cqs.join('; ');
      ctx.existingSafeguards = [...new Set(subs.flatMap((sc) => linkedItems(entries, index, sc.id, 'safeguard').map((x) => x.item.text)))];
      ctx.existingRecommendations = [...new Set(subs.flatMap((sc) => linkedItems(entries, index, sc.id, 'recommendation').map((x) => x.item.text)))];
    } else {
      if (focused.detail) ctx.consequenceText = focused.detail;
      ctx.existingSafeguards = linkedItems(entries, index, focused.id, 'safeguard').map((x) => x.item.text);
      ctx.existingRecommendations = linkedItems(entries, index, focused.id, 'recommendation').map((x) => x.item.text);
    }
  }
  return ctx;
}

async function callAi(c: AiConfig, sys: string, usr: string, tr: AiTransport, sig?: AbortSignal): Promise<ParsedAiResponse> {
  const err = validateAiConfig(c);
  if (err) throw new Error(err);
  const r = await tr(buildAiRequest(c, sys, usr), sig);
  let json: unknown;
  try { json = JSON.parse(r.body); } catch { throw new Error(r.ok ? 'The AI service sent an answer Hazwright could not read.' : `HTTP ${r.status}: ${r.body.slice(0, 200) || 'Failed'}`); }
  if (!r.ok) {
    try { parseAiResponse(c.provider, json); } catch (e) { throw new Error(`HTTP ${r.status}: ${e instanceof Error ? e.message : String(e)}`); }
    throw new Error(`HTTP ${r.status}: Failed.`);
  }
  return parseAiResponse(c.provider, json);
}

export const runAiTask = async (c: AiConfig, id: AiTaskId, ctx: AiTaskContext, tr: AiTransport = fetchAiTransport, sig?: AbortSignal): Promise<AiTaskResult> => {
  const { systemPrompt, userPrompt } = buildTaskPrompts(id, ctx), p = await callAi(c, systemPrompt, userPrompt, tr, sig);
  return { rawText: p.text, suggestions: extractSuggestions(id, p.text), model: p.model, usage: p.usage };
};

export const testAiConnection = async (c: AiConfig, tr: AiTransport = fetchAiTransport, sig?: AbortSignal): Promise<{ ok: true; reply: string; model?: string }> => {
  const p = await callAi({ ...c, maxTokens: Math.min(c.maxTokens, 64) }, 'Ping.', 'Reply with exactly: OK', tr, sig);
  return { ok: true, reply: p.text.trim(), model: p.model };
};
