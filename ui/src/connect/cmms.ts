import { api } from '../study/api';
import type { Entry } from '../study/model';
import { HAZOP_SOURCE, type RecommendationRow } from '../worksheets/registers';

export const CMMS_STORAGE_KEY = 'hazwright.cmms.v1';
export const CMMS_SECRET_KEYS = {
  secret: 'cmms.secret',
  csrfToken: 'cmms.csrfToken',
  customHeaderValue: 'cmms.customHeaderValue',
} as const;
export const CMMS_VALUE_KEYS = { ticket: 'cmms.ticket', url: 'cmms.url', provider: 'cmms.provider', syncedAt: 'cmms.syncedAt' } as const;
export type CmmsProviderId = 'sap' | 'maximo' | 'jira' | 'webhook';
export type CmmsAuthMode = 'none' | 'basic' | 'bearer' | 'apikey' | 'maxauth' | 'custom';
export type CmmsHttpMethod = 'POST' | 'PUT' | 'PATCH';
export type CmmsProviderMeta = { id: CmmsProviderId; label: string; shortLabel: string; defaultEndpoint: string; defaultAuthMode: CmmsAuthMode; supportedAuthModes: CmmsAuthMode[]; description: string };
export type CmmsConfig = {
  provider: CmmsProviderId; endpoint: string; authMode: CmmsAuthMode; username: string; secret: string; csrfToken: string;
  sapNotificationType: string; sapPlannerGroup: string; sapEquipment: string;
  maximoSiteId: string; maximoAssetNum: string; maximoWorkType: string;
  jiraProjectKey: string; jiraIssueType: string; jiraLabels: string;
  webhookMethod: CmmsHttpMethod; customHeaderName: string; customHeaderValue: string;
};
export type CmmsStorageLike = { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void; removeItem?: (k: string) => void };
export type CmmsSecretStoreLike = {
  secretGet?: (key: string) => Promise<string | null>;
  secretSet?: (key: string, value: string) => Promise<void>;
  secretDelete?: (key: string) => Promise<void>;
};
export type CmmsHttpRequest = { url: string; method: CmmsHttpMethod; headers: Record<string, string>; body: string };
export type CmmsHttpResponse = { status: number; ok: boolean; body: string };
export type CmmsTransport = (req: CmmsHttpRequest, sig?: AbortSignal) => Promise<CmmsHttpResponse>;
export type CmmsStudyMeta = { studyTitle?: string; site?: string; unit?: string };
export type CmmsParsedResponse = { ok: boolean; status: number; ticketId?: string; ticketUrl?: string; error?: string };
export type CmmsSyncStatus = { synced: boolean; ticketId: string; ticketUrl: string; provider: string; syncedAt: string };

export const CMMS_PROVIDERS: CmmsProviderMeta[] = ([
  ['sap', 'SAP PM / EAM', 'SAP PM', 'https://sap.example.com/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification', 'basic', ['basic', 'bearer'], 'Makes a maintenance notification in SAP PM.'],
  ['maximo', 'IBM Maximo', 'Maximo', 'https://maximo.example.com/maximo/oslc/os/mxwo?lean=1', 'apikey', ['apikey', 'maxauth', 'basic'], 'Makes a work order in Maximo.'],
  ['jira', 'Jira (Cloud or Data Center)', 'Jira', 'https://your-domain.atlassian.net/rest/api/3/issue', 'basic', ['basic', 'bearer'], 'Makes an issue in Jira.'],
  ['webhook', 'Web address (webhook)', 'Web address', 'https://hooks.example.com/hazwright/recommendations', 'bearer', ['none', 'bearer', 'basic', 'custom'], 'Sends each recommendation to a web address your IT team gives you.'],
] as const).map((a) => ({ id: a[0], label: a[1], shortLabel: a[2], defaultEndpoint: a[3], defaultAuthMode: a[4], supportedAuthModes: [...a[5]], description: a[6] }));

type Obj = Record<string, unknown>;
const s = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const o = (v: unknown): Obj | null => (v && typeof v === 'object' ? (v as Obj) : null);
const ne = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined);
const pick = (obj: Obj | null | undefined, ...ks: string[]) => { if (obj) for (const k of ks) { const v = ne(obj[k]); if (v) return v; } return undefined; };
const memoryCmmsSecrets = new Map<string, string>();
const defaultCmmsSecrets = (): CmmsSecretStoreLike => api as unknown as CmmsSecretStoreLike;

export const fetchCmmsTransport: CmmsTransport = async (req, signal) => {
  const r = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body, signal });
  return { status: r.status, ok: r.ok, body: await r.text() };
};

export const cmmsProviderMeta = (id: CmmsProviderId): CmmsProviderMeta => CMMS_PROVIDERS.find((p) => p.id === id) ?? CMMS_PROVIDERS[0];

const DEFAULTS = {
  username: '', secret: '', csrfToken: '', sapNotificationType: 'M2', sapPlannerGroup: 'P01', sapEquipment: '',
  maximoSiteId: 'BEDFORD', maximoAssetNum: '', maximoWorkType: 'CM', jiraProjectKey: 'PHA', jiraIssueType: 'Task',
  jiraLabels: 'hazwright,pha', customHeaderName: 'X-Api-Key', customHeaderValue: '',
};
const SECRET_FIELDS = new Set<keyof typeof DEFAULTS>(['secret', 'csrfToken', 'customHeaderValue']);
const VALID_P = new Set<CmmsProviderId>(CMMS_PROVIDERS.map((p) => p.id));
const VALID_M = new Set<CmmsHttpMethod>(['POST', 'PUT', 'PATCH']);

export const defaultCmmsConfig = (p: CmmsProviderId = 'jira'): CmmsConfig => {
  const m = cmmsProviderMeta(p);
  return { provider: m.id, endpoint: m.defaultEndpoint, authMode: m.defaultAuthMode, webhookMethod: 'POST', ...DEFAULTS };
};

const storeOf = (st?: CmmsStorageLike): CmmsStorageLike | null => {
  if (st) return st;
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
};

export function validateCmmsEndpointUrl(raw: string): string | null {
  const ep = raw.trim();
  if (!ep) return 'Enter a web address.';
  let parsed: URL;
  try {
    parsed = new URL(ep);
  } catch {
    return 'Enter a full web address, such as https://… (or http://localhost for a test on this computer).';
  }
  if (parsed.protocol === 'https:') return null;
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') return null;
    return 'An online address must start with https://. Only an address on this computer, such as http://localhost, may use http://.';
  }
  return 'The address must start with https:// (or http://localhost for a test on this computer).';
}

export function loadCmmsConfig(st?: CmmsStorageLike): CmmsConfig {
  const raw = storeOf(st)?.getItem(CMMS_STORAGE_KEY);
  if (!raw) return defaultCmmsConfig();
  try {
    const p = JSON.parse(raw) as Partial<CmmsConfig>, id = VALID_P.has(p.provider as CmmsProviderId) ? (p.provider as CmmsProviderId) : 'jira';
    const b = defaultCmmsConfig(id), m = cmmsProviderMeta(id);
    const out: CmmsConfig = {
      ...b, endpoint: s(p.endpoint, b.endpoint).trim() || b.endpoint,
      authMode: m.supportedAuthModes.includes(p.authMode as CmmsAuthMode) ? (p.authMode as CmmsAuthMode) : b.authMode,
      webhookMethod: VALID_M.has(p.webhookMethod as CmmsHttpMethod) ? (p.webhookMethod as CmmsHttpMethod) : 'POST',
    };
    for (const k of Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[]) {
      // Never load secrets from plain-text localStorage; hydrated via loadCmmsConfigWithSecrets.
      out[k] = SECRET_FIELDS.has(k) ? '' : s(p[k], b[k]);
    }
    return out;
  } catch { return defaultCmmsConfig(); }
}

/** Saves non-secret CMMS settings to localStorage (secret, csrfToken, customHeaderValue are stripped). */
export const saveCmmsConfig = (c: CmmsConfig, st?: CmmsStorageLike): CmmsConfig => {
  try {
    const { secret: _s, csrfToken: _c, customHeaderValue: _h, ...nonSecret } = c;
    void _s; void _c; void _h;
    storeOf(st)?.setItem(CMMS_STORAGE_KEY, JSON.stringify(nonSecret));
  } catch { /* noop */ }
  return c;
};

export const resetCmmsConfig = (st?: CmmsStorageLike): CmmsConfig => {
  const x = storeOf(st);
  try { x?.removeItem ? x.removeItem(CMMS_STORAGE_KEY) : x?.setItem(CMMS_STORAGE_KEY, ''); } catch { /* noop */ }
  for (const key of Object.values(CMMS_SECRET_KEYS)) memoryCmmsSecrets.delete(key);
  return defaultCmmsConfig();
};

async function readSecret(key: string, secrets: CmmsSecretStoreLike): Promise<string> {
  try {
    if (secrets.secretGet) return (await secrets.secretGet(key)) ?? '';
  } catch { /* fallback */ }
  return memoryCmmsSecrets.get(key) ?? '';
}

async function writeSecret(key: string, value: string, secrets: CmmsSecretStoreLike): Promise<void> {
  const trimmed = value.trim();
  if (!trimmed) {
    memoryCmmsSecrets.delete(key);
    try { await secrets.secretDelete?.(key); } catch { /* noop */ }
    return;
  }
  memoryCmmsSecrets.set(key, trimmed);
  try { await secrets.secretSet?.(key, trimmed); } catch { /* noop */ }
}

export async function loadCmmsConfigWithSecrets(st?: CmmsStorageLike, secrets: CmmsSecretStoreLike = defaultCmmsSecrets()): Promise<CmmsConfig> {
  const base = loadCmmsConfig(st);
  let secret = await readSecret(CMMS_SECRET_KEYS.secret, secrets);
  let csrfToken = await readSecret(CMMS_SECRET_KEYS.csrfToken, secrets);
  let customHeaderValue = await readSecret(CMMS_SECRET_KEYS.customHeaderValue, secrets);

  // One-time migration & scrub if legacy plain-text secrets exist in localStorage.
  const raw = storeOf(st)?.getItem(CMMS_STORAGE_KEY);
  if (raw) {
    try {
      const legacy = JSON.parse(raw) as Partial<CmmsConfig>;
      let dirty = false;
      if (typeof legacy.secret === 'string' && legacy.secret.trim()) {
        if (!secret) { secret = legacy.secret.trim(); await writeSecret(CMMS_SECRET_KEYS.secret, secret, secrets); }
        dirty = true;
      }
      if (typeof legacy.csrfToken === 'string' && legacy.csrfToken.trim()) {
        if (!csrfToken) { csrfToken = legacy.csrfToken.trim(); await writeSecret(CMMS_SECRET_KEYS.csrfToken, csrfToken, secrets); }
        dirty = true;
      }
      if (typeof legacy.customHeaderValue === 'string' && legacy.customHeaderValue.trim()) {
        if (!customHeaderValue) { customHeaderValue = legacy.customHeaderValue.trim(); await writeSecret(CMMS_SECRET_KEYS.customHeaderValue, customHeaderValue, secrets); }
        dirty = true;
      }
      if (dirty) saveCmmsConfig(base, st);
    } catch { /* ignore */ }
  }
  return { ...base, secret, csrfToken, customHeaderValue };
}

export async function saveCmmsConfigWithSecrets(c: CmmsConfig, st?: CmmsStorageLike, secrets: CmmsSecretStoreLike = defaultCmmsSecrets()): Promise<CmmsConfig> {
  saveCmmsConfig(c, st);
  await Promise.all([
    writeSecret(CMMS_SECRET_KEYS.secret, c.secret, secrets),
    writeSecret(CMMS_SECRET_KEYS.csrfToken, c.csrfToken, secrets),
    writeSecret(CMMS_SECRET_KEYS.customHeaderValue, c.customHeaderValue, secrets),
  ]);
  return c;
}

export async function resetCmmsConfigWithSecrets(st?: CmmsStorageLike, secrets: CmmsSecretStoreLike = defaultCmmsSecrets()): Promise<CmmsConfig> {
  const cfg = resetCmmsConfig(st);
  await Promise.all(Object.values(CMMS_SECRET_KEYS).map(async (key) => {
    try { await secrets.secretDelete?.(key); } catch { /* noop */ }
  }));
  return cfg;
}

export function validateCmmsConfig(c: CmmsConfig): string | null {
  const u = c.username.trim(), k = c.secret.trim();
  const epErr = validateCmmsEndpointUrl(c.endpoint);
  if (epErr) return epErr;
  if (c.provider === 'jira' && !c.jiraProjectKey.trim()) return 'Enter a Jira Project Key.';
  if (c.provider === 'sap' && !c.sapNotificationType.trim()) return 'Enter an SAP Notification Type.';
  if (c.provider === 'maximo' && !c.maximoSiteId.trim()) return 'Enter a Maximo Site ID.';
  if ((c.authMode === 'basic' || c.authMode === 'maxauth') && (!u || !k)) return c.provider === 'jira' ? 'Enter Jira email and API token.' : 'Enter the user name and password.';
  if (c.authMode === 'bearer' && !k) return 'Enter the access token.';
  if (c.authMode === 'apikey' && !k) return 'Enter a Maximo API key.';
  return c.authMode === 'custom' && (!c.customHeaderName.trim() || !c.customHeaderValue.trim()) ? 'Enter the header name and value.' : null;
}

export const encodeBase64 = (input: string): string => {
  let out = '';
  for (const b of new TextEncoder().encode(input)) out += String.fromCharCode(b);
  return btoa(out);
};

const OWNERS = ['owner', 'responsible', 'assignee', 'action_owner'], PRIOS = ['priority', 'rec.priority', 'col.priority'], EQUIPS = ['equipment', 'tag', 'asset', 'assetnum'];

function cf(map: Record<string, string>, keys: string[]): string {
  for (const k of keys) if (map[k]?.trim()) return map[k].trim();
  const lc = Object.entries(map).map(([k, v]) => [k.toLowerCase(), v] as const);
  for (const k of keys) { const lk = k.toLowerCase(), h = lc.find(([ek]) => ek === lk || ek.endsWith(`.${lk}`)); if (h?.[1].trim()) return h[1].trim(); }
  return '';
}

function tierOf(r: RecommendationRow): 'high' | 'medium' | 'low' {
  const e = cf(r.customFields, PRIOS).toLowerCase();
  if (e) return /^(1|crit|high|urgent|p1|imm)/.test(e) ? 'high' : /^(3|4|low|minor|p3|p4)/.test(e) ? 'low' : 'medium';
  if (r.hasLopaGap) return 'high';
  const rn = (r.worstBefore?.riskName ?? '').toLowerCase();
  return /crit|extreme|high|intolerable|unacceptable|catastrophic/.test(rn) ? 'high' : /med|mod|alarp|tolerable/.test(rn) ? 'medium' : rn ? 'low' : 'medium';
}

const gapOf = (r: RecommendationRow) => r.lopaGaps.filter((g) => g.state === 'short').map((g) => `LOPA ${g.sheetNumber} (${g.title}): ${g.shortAnswer}${g.sil ? ` [${g.sil}]` : ''}`).join('; ');
const trunc = (t: string, m: number) => (t.length <= m ? t : `${t.slice(0, Math.max(0, m - 1)).trimEnd()}…`);

export function buildCmmsRequest(c: CmmsConfig, rec: RecommendationRow, meta?: CmmsStudyMeta): CmmsHttpRequest {
  const tier = tierOf(rec), rank = tier === 'high' ? 1 : tier === 'medium' ? 2 : 3, { provider: pr, authMode: am } = c;
  const owner = cf(rec.customFields, OWNERS), expPrio = cf(rec.customFields, PRIOS), equip = cf(rec.customFields, EQUIPS), gap = gapOf(rec);
  const head = [
    meta?.studyTitle && `Study: ${meta.studyTitle}`, `Ref: ${rec.ref}`, `Action: ${rec.text || '(no text)'}`,
    owner && `Owner: ${owner}`, rec.nodeNames.length ? `Nodes: ${rec.nodeNames.join(', ')}` : '',
    rec.source !== HAZOP_SOURCE && `Source: ${rec.source}`, rec.place && `Belongs to: ${rec.place}`,
    rec.worstBefore && `Before Risk: ${rec.worstBefore.label} (${rec.worstBefore.riskName})`,
    rec.worstAfter && `After Risk: ${rec.worstAfter.label} (${rec.worstAfter.riskName})`, gap && `LOPA Gap: ${gap}`,
  ].filter((x): x is string => Boolean(x));
  const lines = rec.causes.length ? [...head, '', 'Linked Scenarios:', ...rec.causes.map((x) => `- [${x.ref}] ${x.nodeName}/${x.deviationName}: ${x.text}${x.consequence ? ` -> ${x.consequence}` : ''}`)] : head;

  const longText = lines.join('\n'), title = `[${rec.ref}] ${rec.text || 'PHA Recommendation'}`, ep = c.endpoint.trim();
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  const u = c.username.trim(), sec = c.secret.trim(), chn = c.customHeaderName.trim(), chv = c.customHeaderValue.trim();
  if (am === 'basic' && (u || sec)) headers.authorization = `Basic ${encodeBase64(`${u}:${sec}`)}`;
  else if (am === 'bearer' && sec) headers.authorization = `Bearer ${sec}`;
  else if (am === 'apikey' && sec) headers.apikey = sec;
  else if (am === 'maxauth' && (u || sec)) headers.maxauth = encodeBase64(`${u}:${sec}`);
  else if (am === 'custom' && chn && chv) headers[chn] = chv;
  if (pr === 'sap' && c.csrfToken.trim()) headers['x-csrf-token'] = c.csrfToken.trim();
  const send = (url: string, method: CmmsHttpMethod, body: unknown): CmmsHttpRequest => ({ url, method, headers, body: JSON.stringify(body) });

  if (pr === 'sap') return send(ep, 'POST', {
    NotificationType: c.sapNotificationType.trim() || 'M2', NotificationText: trunc(title, 40),
    MaintenancePlannerGroup: c.sapPlannerGroup.trim(), Equipment: equip || c.sapEquipment.trim(), Priority: String(rank), LongText: longText,
  });
  if (pr === 'maximo') return send(ep, 'POST', {
    'spi:description': trunc(title, 100), 'spi:description_longdescription': longText,
    'spi:siteid': c.maximoSiteId.trim() || 'BEDFORD', 'spi:assetnum': equip || c.maximoAssetNum.trim(), 'spi:wopriority': rank, 'spi:worktype': c.maximoWorkType.trim() || 'CM',
  });
  if (pr === 'jira') {
    const labels = Array.from(new Set(['hazwright', ...c.jiraLabels.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)]));
    const content = lines.filter(Boolean).map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
    const b = ep.replace(/\/+$/, ''), url = /\/rest\/api\/\d+\/issue$/i.test(b) ? b : /\/rest\/api\/\d+$/i.test(b) ? `${b}/issue` : `${b}/rest/api/3/issue`;
    return send(url, 'POST', {
      fields: {
        project: { key: c.jiraProjectKey.trim() || 'PHA' }, issuetype: { name: c.jiraIssueType.trim() || 'Task' }, summary: trunc(title, 255),
        description: { type: 'doc', version: 1, content: content.length ? content : [{ type: 'paragraph', content: [{ type: 'text', text: 'PHA Recommendation' }] }] },
        priority: { name: ['', 'High', 'Medium', 'Low'][rank] }, labels,
      },
    });
  }
  return send(ep, c.webhookMethod, {
    source: 'hazwright', studyTitle: meta?.studyTitle ?? '',
    recommendation: {
      ref: rec.ref, text: rec.text, source: rec.source, place: rec.place || null,
      causes: rec.causes.map((x) => ({ ref: x.ref, node: x.nodeName, deviation: x.deviationName, cause: x.text, consequence: x.consequence })),
      nodes: rec.nodeNames, worstBeforeRisk: rec.worstBefore?.label ?? null, worstAfterRisk: rec.worstAfter?.label ?? null,
      lopaGap: gap || null, owner: owner || null, priority: expPrio || tier,
    },
  });
}

export function parseCmmsResponse(p: CmmsProviderId, status: number, body: string, endpointUrl?: string): CmmsParsedResponse {
  let parsed: unknown = null;
  if (body.trim()) { try { parsed = JSON.parse(body); } catch { /* raw */ } }
  const obj = o(parsed);
  const bad = (error: string): CmmsParsedResponse => ({ ok: false, status, error });
  const ok = (ticketId: string, ticketUrl?: string): CmmsParsedResponse => ({ ok: true, status, ticketId, ticketUrl });
  if (status < 200 || status >= 300) {
    let m = '';
    if (obj) {
      if (p === 'jira') m = [...(Array.isArray(obj.errorMessages) ? obj.errorMessages.map(ne).filter(Boolean) : []), ...(o(obj.errors) ? Object.entries(obj.errors as Obj).map(([k, v]) => `${k}: ${String(v)}`) : [])].join('; ');
      else if (p === 'sap') { const em = o(obj.error)?.message; m = ne(em) ?? ne(o(em)?.value) ?? ''; }
      else if (p === 'maximo') m = pick(o(obj.Error ?? obj['oslc:Error'] ?? obj.error), 'message', 'oslc:message') ?? '';
      m ||= pick(obj, 'message', 'error', 'detail') ?? '';
    }
    return bad(`HTTP ${status}: ${m || body.trim().slice(0, 200) || 'Failed'}`);
  }
  if (p === 'sap') {
    const d = o(obj?.d) ?? obj, id = pick(d, 'MaintenanceNotification', 'Notification', 'NotifNo', 'id');
    return id ? ok(id, ne(o(d?.__metadata)?.uri) ?? ne(d?.url)) : bad('SAP did not send back a notification number.');
  }
  if (p === 'maximo') {
    const id = pick(obj, 'wonum', 'spi:wonum', 'ticketid', 'spi:ticketid', 'workorderid', 'spi:workorderid', 'id');
    return id ? ok(id, pick(obj, 'href', 'rdf:about', 'url')) : bad('Maximo did not send back a work order number.');
  }
  if (p === 'jira') {
    const key = ne(obj?.key), id = key ?? ne(obj?.id), self = ne(obj?.self);
    if (!id) return bad('Missing Jira key.');
    let url = self;
    if (key && (self || endpointUrl)) { try { url = `${new URL((self || endpointUrl)!).origin}/browse/${encodeURIComponent(key)}`; } catch { url = undefined; } }
    return ok(id, url);
  }
  const nd = o(obj?.data);
  return ok(pick(obj, 'ticketId', 'ticket_id', 'key', 'id', 'number', 'ref') ?? pick(nd, 'ticketId', 'key', 'id') ?? `WH-${status}`, pick(obj, 'ticketUrl', 'ticket_url', 'url', 'href', 'link') ?? ne(nd?.url));
}

const CACHE = new WeakMap<object, CmmsSyncStatus>();
export function cmmsStatusOf(item: Pick<Entry, 'values'> | { values?: Record<string, string> } | undefined): CmmsSyncStatus {
  const vals = item?.values, v = vals ?? {}, K = CMMS_VALUE_KEYS, ticketId = (v[K.ticket] ?? '').trim();
  if (vals) { const hit = CACHE.get(vals); if (hit && hit.ticketId === ticketId) return hit; }
  const res: CmmsSyncStatus = { synced: Boolean(ticketId), ticketId, ticketUrl: (v[K.url] ?? '').trim(), provider: (v[K.provider] ?? '').trim(), syncedAt: (v[K.syncedAt] ?? '').trim() };
  if (vals) CACHE.set(vals, res);
  return res;
}

export const cmmsSyncValues = (i: { ticketId: string; ticketUrl?: string; provider: CmmsProviderId; syncedAt?: string }): Record<string, string> => ({
  [CMMS_VALUE_KEYS.ticket]: i.ticketId, [CMMS_VALUE_KEYS.url]: i.ticketUrl ?? '', [CMMS_VALUE_KEYS.provider]: i.provider, [CMMS_VALUE_KEYS.syncedAt]: i.syncedAt ?? new Date().toISOString(),
});

export const maskHeadersForPreview = (h: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(h).map(([k, v]) => {
    const lk = k.toLowerCase();
    return [k, /^(authorization|apikey|maxauth|x-api-key|x-csrf-token)$|token|secret|key/.test(lk) ? `${lk === 'authorization' && v.includes(' ') ? `${v.split(' ')[0]} ` : ''}••••••••` : v];
  }));

export const pushRecommendationToCmms = async (c: CmmsConfig, rec: RecommendationRow, meta?: CmmsStudyMeta, tr: CmmsTransport = fetchCmmsTransport, sig?: AbortSignal): Promise<CmmsParsedResponse> => {
  const err = validateCmmsConfig(c);
  if (err) return { ok: false, status: 0, error: err };
  const req = buildCmmsRequest(c, rec, meta), res = await tr(req, sig);
  return parseCmmsResponse(c.provider, res.status, res.body, req.url);
};

const TEST_REC: RecommendationRow = {
  itemId: 'cmms_test', ref: 'R0', text: 'Hazwright CMMS test', primaryLinkId: null, causes: [], nodeIds: [], nodeNames: ['Test Node'],
  worstByStage: {}, worstBefore: null, worstAfter: null, lopaGaps: [], hasLopaGap: false, customFields: { priority: 'Low' }, shared: false, inReport: false, suggestedDueDays: null, effectiveStatus: 'Open',
  source: HAZOP_SOURCE, sourceTarget: null, place: '', values: {},
};

export const testCmmsConnection = (c: CmmsConfig, meta?: CmmsStudyMeta, tr: CmmsTransport = fetchCmmsTransport, sig?: AbortSignal): Promise<CmmsParsedResponse> =>
  pushRecommendationToCmms(c, TEST_REC, meta, tr, sig);
