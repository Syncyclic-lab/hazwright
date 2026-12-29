// Bring-Your-Own-Key (BYOK) CMMS & Action Tracking Connectors.
// Supports SAP PM/EAM (OData), IBM Maximo (OSLC), Jira (REST v3 + ADF), and Generic Webhooks.
// Pure logic (no React, no Tauri) with an injectable `CmmsTransport` so tests can mock HTTP
// and desktop builds can route through Tauri's HTTP bridge for zero-CORS requests.
// Credentials live ONLY in localStorage (`hazwright.cmms.v1`) — never persisted in `.hazw` study files.

import type { Entry } from './model';
import type { RecommendationRow } from './registers';

export const CMMS_STORAGE_KEY = 'hazwright.cmms.v1';

export const CMMS_VALUE_KEYS = {
  ticket: 'cmms.ticket',
  url: 'cmms.url',
  provider: 'cmms.provider',
  syncedAt: 'cmms.syncedAt',
} as const;

export type CmmsProviderId = 'sap' | 'maximo' | 'jira' | 'webhook';

export type CmmsAuthMode = 'none' | 'basic' | 'bearer' | 'apikey' | 'maxauth' | 'custom';

export type CmmsHttpMethod = 'POST' | 'PUT' | 'PATCH';

export type CmmsProviderMeta = {
  id: CmmsProviderId;
  label: string;
  shortLabel: string;
  defaultEndpoint: string;
  defaultAuthMode: CmmsAuthMode;
  supportedAuthModes: CmmsAuthMode[];
  description: string;
};

export const CMMS_PROVIDERS: CmmsProviderMeta[] = [
  {
    id: 'sap',
    label: 'SAP PM / EAM (OData REST)',
    shortLabel: 'SAP PM',
    defaultEndpoint: 'https://sap.example.com/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification',
    defaultAuthMode: 'basic',
    supportedAuthModes: ['basic', 'bearer'],
    description: 'Create SAP Plant Maintenance notifications via OData v2/v4 REST with Basic or Bearer auth and optional CSRF token.',
  },
  {
    id: 'maximo',
    label: 'IBM Maximo (OSLC REST)',
    shortLabel: 'Maximo',
    defaultEndpoint: 'https://maximo.example.com/maximo/oslc/os/mxwo?lean=1',
    defaultAuthMode: 'apikey',
    supportedAuthModes: ['apikey', 'maxauth', 'basic'],
    description: 'Create IBM Maximo work orders or service requests via OSLC REST with API key, MAXAUTH, or Basic auth.',
  },
  {
    id: 'jira',
    label: 'Jira (Cloud / Data Center REST v3)',
    shortLabel: 'Jira',
    defaultEndpoint: 'https://your-domain.atlassian.net/rest/api/3/issue',
    defaultAuthMode: 'basic',
    supportedAuthModes: ['basic', 'bearer'],
    description: 'Create Jira issues with Atlassian Document Format (ADF) descriptions using Email + API token or Personal Access Token.',
  },
  {
    id: 'webhook',
    label: 'Generic Webhook (REST)',
    shortLabel: 'Webhook',
    defaultEndpoint: 'https://hooks.example.com/hazwright/recommendations',
    defaultAuthMode: 'bearer',
    supportedAuthModes: ['none', 'bearer', 'basic', 'custom'],
    description: 'Send clean structured JSON recommendation payloads via POST, PUT, or PATCH to any custom integration or middleware.',
  },
];

export type CmmsConfig = {
  provider: CmmsProviderId;
  endpoint: string;
  authMode: CmmsAuthMode;
  /** Username (SAP/Maximo/Webhook Basic) or account email (Jira Basic). */
  username: string;
  /** Password, API token, Bearer token, or Maximo API key. Stored ONLY in localStorage. */
  secret: string;
  /** Optional SAP CSRF token header (`x-csrf-token`). */
  csrfToken: string;
  // SAP PM fields
  sapNotificationType: string;
  sapPlannerGroup: string;
  sapEquipment: string;
  // IBM Maximo fields
  maximoSiteId: string;
  maximoAssetNum: string;
  maximoWorkType: string;
  // Jira fields
  jiraProjectKey: string;
  jiraIssueType: string;
  jiraLabels: string;
  // Generic Webhook fields
  webhookMethod: CmmsHttpMethod;
  customHeaderName: string;
  customHeaderValue: string;
};

export type CmmsStorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
};

export type CmmsHttpRequest = {
  url: string;
  method: CmmsHttpMethod;
  headers: Record<string, string>;
  body: string;
};

export type CmmsHttpResponse = {
  status: number;
  ok: boolean;
  body: string;
};

/**
 * Injectable HTTP transport. Defaults to `fetchCmmsTransport` (`fetch`).
 * Wave 2 can pass Tauri's `api.aiRequest` (or equivalent bridge) to bypass WebView CORS.
 */
export type CmmsTransport = (request: CmmsHttpRequest, signal?: AbortSignal) => Promise<CmmsHttpResponse>;

export type CmmsStudyMeta = {
  studyTitle?: string;
  site?: string;
  unit?: string;
};

export type CmmsParsedResponse = {
  ok: boolean;
  status: number;
  ticketId?: string;
  ticketUrl?: string;
  error?: string;
};

export type CmmsSyncStatus = {
  synced: boolean;
  ticketId: string;
  ticketUrl: string;
  provider: string;
  syncedAt: string;
};

export const fetchCmmsTransport: CmmsTransport = async (request, signal) => {
  const response = await fetch(request.url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    signal,
  });
  const body = await response.text();
  return {
    status: response.status,
    ok: response.ok,
    body,
  };
};

export function cmmsProviderMeta(id: CmmsProviderId): CmmsProviderMeta {
  return CMMS_PROVIDERS.find((p) => p.id === id) ?? CMMS_PROVIDERS[0];
}

export function defaultCmmsConfig(provider: CmmsProviderId = 'jira'): CmmsConfig {
  const meta = cmmsProviderMeta(provider);
  return {
    provider: meta.id,
    endpoint: meta.defaultEndpoint,
    authMode: meta.defaultAuthMode,
    username: '',
    secret: '',
    csrfToken: '',
    sapNotificationType: 'M2',
    sapPlannerGroup: 'P01',
    sapEquipment: '',
    maximoSiteId: 'BEDFORD',
    maximoAssetNum: '',
    maximoWorkType: 'CM',
    jiraProjectKey: 'PHA',
    jiraIssueType: 'Task',
    jiraLabels: 'hazwright,pha',
    webhookMethod: 'POST',
    customHeaderName: 'X-Api-Key',
    customHeaderValue: '',
  };
}

const VALID_PROVIDERS = new Set<CmmsProviderId>(CMMS_PROVIDERS.map((p) => p.id));
const VALID_METHODS = new Set<CmmsHttpMethod>(['POST', 'PUT', 'PATCH']);

function defaultStorage(): CmmsStorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadCmmsConfig(storage?: CmmsStorageLike): CmmsConfig {
  const store = storage ?? defaultStorage();
  if (!store) return defaultCmmsConfig('jira');
  try {
    const raw = store.getItem(CMMS_STORAGE_KEY);
    if (!raw) return defaultCmmsConfig('jira');
    const parsed = JSON.parse(raw) as Partial<CmmsConfig>;
    const provider: CmmsProviderId =
      typeof parsed.provider === 'string' && VALID_PROVIDERS.has(parsed.provider as CmmsProviderId)
        ? (parsed.provider as CmmsProviderId)
        : 'jira';
    const base = defaultCmmsConfig(provider);
    const meta = cmmsProviderMeta(provider);
    const authMode: CmmsAuthMode =
      typeof parsed.authMode === 'string' && meta.supportedAuthModes.includes(parsed.authMode as CmmsAuthMode)
        ? (parsed.authMode as CmmsAuthMode)
        : base.authMode;
    const webhookMethod: CmmsHttpMethod =
      typeof parsed.webhookMethod === 'string' && VALID_METHODS.has(parsed.webhookMethod as CmmsHttpMethod)
        ? (parsed.webhookMethod as CmmsHttpMethod)
        : 'POST';

    const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);

    return {
      provider,
      endpoint: str(parsed.endpoint, base.endpoint).trim() || base.endpoint,
      authMode,
      username: str(parsed.username, ''),
      secret: str(parsed.secret, ''),
      csrfToken: str(parsed.csrfToken, ''),
      sapNotificationType: str(parsed.sapNotificationType, base.sapNotificationType),
      sapPlannerGroup: str(parsed.sapPlannerGroup, base.sapPlannerGroup),
      sapEquipment: str(parsed.sapEquipment, ''),
      maximoSiteId: str(parsed.maximoSiteId, base.maximoSiteId),
      maximoAssetNum: str(parsed.maximoAssetNum, ''),
      maximoWorkType: str(parsed.maximoWorkType, base.maximoWorkType),
      jiraProjectKey: str(parsed.jiraProjectKey, base.jiraProjectKey),
      jiraIssueType: str(parsed.jiraIssueType, base.jiraIssueType),
      jiraLabels: str(parsed.jiraLabels, base.jiraLabels),
      webhookMethod,
      customHeaderName: str(parsed.customHeaderName, base.customHeaderName),
      customHeaderValue: str(parsed.customHeaderValue, ''),
    };
  } catch {
    return defaultCmmsConfig('jira');
  }
}

export function saveCmmsConfig(config: CmmsConfig, storage?: CmmsStorageLike): CmmsConfig {
  const store = storage ?? defaultStorage();
  if (store) {
    try {
      store.setItem(CMMS_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage quota errors
    }
  }
  return config;
}

export function resetCmmsConfig(storage?: CmmsStorageLike): CmmsConfig {
  const store = storage ?? defaultStorage();
  if (store) {
    try {
      if (store.removeItem) store.removeItem(CMMS_STORAGE_KEY);
      else store.setItem(CMMS_STORAGE_KEY, '');
    } catch {
      // Ignore
    }
  }
  return defaultCmmsConfig('jira');
}

export function validateCmmsConfig(config: CmmsConfig): string | null {
  if (!config.endpoint.trim()) return 'Enter a connector endpoint URL.';
  if (!/^https?:\/\//i.test(config.endpoint.trim())) {
    return 'Endpoint URL must start with http:// or https://.';
  }
  if (config.provider === 'jira' && !config.jiraProjectKey.trim()) {
    return 'Enter a Jira Project Key (e.g. PHA).';
  }
  if (config.provider === 'sap' && !config.sapNotificationType.trim()) {
    return 'Enter an SAP Notification Type (e.g. M2).';
  }
  if (config.provider === 'maximo' && !config.maximoSiteId.trim()) {
    return 'Enter an IBM Maximo Site ID (e.g. BEDFORD).';
  }

  if (config.authMode === 'basic' || config.authMode === 'maxauth') {
    if (!config.username.trim() || !config.secret.trim()) {
      return config.provider === 'jira'
        ? 'Enter your Jira email and API token for Basic auth.'
        : 'Enter both username and password for Basic/MAXAUTH authentication.';
    }
  } else if (config.authMode === 'bearer') {
    if (!config.secret.trim()) return 'Enter a Bearer token.';
  } else if (config.authMode === 'apikey') {
    if (!config.secret.trim()) return 'Enter an IBM Maximo API key.';
  } else if (config.authMode === 'custom') {
    if (!config.customHeaderName.trim()) return 'Enter a custom header name.';
    if (!config.customHeaderValue.trim()) return 'Enter a custom header value.';
  }

  return null;
}

// ---- Encoding & Priority/Field Helpers ----

/** UTF-8 safe base64 encoder working in both browser WebView and Node/Vitest. */
export function encodeBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function readCustomField(customFields: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const direct = customFields[key];
    if (direct && direct.trim()) return direct.trim();
  }
  const lowerEntries = Object.entries(customFields).map(([k, v]) => [k.toLowerCase(), v] as const);
  for (const key of keys) {
    const lk = key.toLowerCase();
    const found = lowerEntries.find(([k]) => k === lk || k.endsWith(`.${lk}`));
    if (found && found[1].trim()) return found[1].trim();
  }
  return '';
}

function derivePriorityTier(rec: RecommendationRow): 'high' | 'medium' | 'low' {
  const explicit = readCustomField(rec.customFields, ['priority', 'rec.priority', 'col.priority']).toLowerCase();
  if (explicit) {
    if (/^(1|crit|high|urgent|p1|imm)/.test(explicit)) return 'high';
    if (/^(3|4|low|minor|p3|p4)/.test(explicit)) return 'low';
    if (/^(2|med|norm|p2)/.test(explicit)) return 'medium';
  }
  if (rec.hasLopaGap) return 'high';
  const riskName = (rec.worstBefore?.riskName ?? '').toLowerCase();
  if (/crit|extreme|high|intolerable|unacceptable|catastrophic/.test(riskName)) return 'high';
  if (/med|mod|alarp|tolerable/.test(riskName)) return 'medium';
  if (riskName) return 'low';
  return 'medium';
}

function formatLopaGap(rec: RecommendationRow): string {
  const short = rec.lopaGaps.filter((g) => g.state === 'short');
  if (!short.length) return '';
  return short
    .map((g) => `LOPA ${g.sheetNumber} (${g.title}): ${g.shortAnswer}${g.sil ? ` [${g.sil}]` : ''}`)
    .join('; ');
}

function buildLongDescriptionLines(rec: RecommendationRow, studyMeta?: CmmsStudyMeta): string[] {
  const lines: string[] = [];
  if (studyMeta?.studyTitle) lines.push(`Study: ${studyMeta.studyTitle}`);
  lines.push(`Recommendation Ref: ${rec.ref}`);
  lines.push(`Action: ${rec.text || '(no text)'}`);
  const owner = readCustomField(rec.customFields, ['owner', 'responsible', 'assignee', 'action_owner']);
  if (owner) lines.push(`Owner: ${owner}`);
  if (rec.nodeNames.length) lines.push(`Nodes: ${rec.nodeNames.join(', ')}`);
  if (rec.worstBefore) lines.push(`Worst Before Risk: ${rec.worstBefore.label} (${rec.worstBefore.riskName})`);
  if (rec.worstAfter) lines.push(`Worst After Risk: ${rec.worstAfter.label} (${rec.worstAfter.riskName})`);
  const lopaGap = formatLopaGap(rec);
  if (lopaGap) lines.push(`LOPA Gap: ${lopaGap}`);
  if (rec.causes.length) {
    lines.push('');
    lines.push('Linked Scenarios:');
    for (const c of rec.causes) {
      const consequence = c.consequence ? ` -> ${c.consequence}` : '';
      lines.push(`- [${c.ref}] ${c.nodeName} / ${c.deviationName}: ${c.text}${consequence}`);
    }
  }
  return lines;
}

function buildJiraAdf(lines: string[]) {
  const content = lines
    .filter((line) => line.length > 0)
    .map((line) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: line }],
    }));
  return {
    type: 'doc',
    version: 1,
    content: content.length ? content : [{ type: 'paragraph', content: [{ type: 'text', text: 'PHA Recommendation' }] }],
  };
}

function resolveJiraEndpoint(rawEndpoint: string): string {
  const trimmed = rawEndpoint.trim().replace(/\/+$/, '');
  if (/\/rest\/api\/\d+\/issue$/i.test(trimmed)) return trimmed;
  if (/\/rest\/api\/\d+$/i.test(trimmed)) return `${trimmed}/issue`;
  return `${trimmed}/rest/api/3/issue`;
}

function buildAuthHeaders(config: CmmsConfig): Record<string, string> {
  const headers: Record<string, string> = {};
  const user = config.username.trim();
  const secret = config.secret.trim();

  if (config.authMode === 'basic' && (user || secret)) {
    headers.authorization = `Basic ${encodeBase64(`${user}:${secret}`)}`;
  } else if (config.authMode === 'bearer' && secret) {
    headers.authorization = `Bearer ${secret}`;
  } else if (config.authMode === 'apikey' && secret) {
    headers.apikey = secret;
  } else if (config.authMode === 'maxauth' && (user || secret)) {
    headers.maxauth = encodeBase64(`${user}:${secret}`);
  } else if (config.authMode === 'custom' && config.customHeaderName.trim() && config.customHeaderValue.trim()) {
    headers[config.customHeaderName.trim()] = config.customHeaderValue.trim();
  }

  if (config.provider === 'sap' && config.csrfToken.trim()) {
    headers['x-csrf-token'] = config.csrfToken.trim();
  }

  return headers;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Pure request builder for SAP PM, IBM Maximo, Jira (ADF), and Generic Webhook connectors. */
export function buildCmmsRequest(
  config: CmmsConfig,
  rec: RecommendationRow,
  studyMeta?: CmmsStudyMeta,
): CmmsHttpRequest {
  const priorityTier = derivePriorityTier(rec);
  const owner = readCustomField(rec.customFields, ['owner', 'responsible', 'assignee', 'action_owner']);
  const explicitPriority = readCustomField(rec.customFields, ['priority', 'rec.priority', 'col.priority']);
  const equipmentFromRec = readCustomField(rec.customFields, ['equipment', 'tag', 'asset', 'assetnum']);
  const descLines = buildLongDescriptionLines(rec, studyMeta);
  const longText = descLines.join('\n');
  const summaryTitle = `[${rec.ref}] ${rec.text || 'PHA Recommendation'}`;
  const authHeaders = buildAuthHeaders(config);

  if (config.provider === 'sap') {
    const sapPriority = priorityTier === 'high' ? '1' : priorityTier === 'medium' ? '2' : '3';
    const payload = {
      NotificationType: config.sapNotificationType.trim() || 'M2',
      NotificationText: truncate(summaryTitle, 40),
      MaintenancePlannerGroup: config.sapPlannerGroup.trim(),
      Equipment: equipmentFromRec || config.sapEquipment.trim(),
      Priority: sapPriority,
      LongText: longText,
    };
    return {
      url: config.endpoint.trim(),
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify(payload),
    };
  }

  if (config.provider === 'maximo') {
    const woPriority = priorityTier === 'high' ? 1 : priorityTier === 'medium' ? 2 : 3;
    const payload = {
      'spi:description': truncate(summaryTitle, 100),
      'spi:description_longdescription': longText,
      'spi:siteid': config.maximoSiteId.trim() || 'BEDFORD',
      'spi:assetnum': equipmentFromRec || config.maximoAssetNum.trim(),
      'spi:wopriority': woPriority,
      'spi:worktype': config.maximoWorkType.trim() || 'CM',
    };
    return {
      url: config.endpoint.trim(),
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify(payload),
    };
  }

  if (config.provider === 'jira') {
    const jiraPriority = priorityTier === 'high' ? 'High' : priorityTier === 'medium' ? 'Medium' : 'Low';
    const labels = config.jiraLabels
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!labels.includes('hazwright')) labels.unshift('hazwright');

    const payload = {
      fields: {
        project: { key: config.jiraProjectKey.trim() || 'PHA' },
        issuetype: { name: config.jiraIssueType.trim() || 'Task' },
        summary: truncate(summaryTitle, 255),
        description: buildJiraAdf(descLines),
        priority: { name: jiraPriority },
        labels,
      },
    };
    return {
      url: resolveJiraEndpoint(config.endpoint),
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify(payload),
    };
  }

  // Generic Webhook
  const payload = {
    source: 'hazwright',
    studyTitle: studyMeta?.studyTitle ?? '',
    recommendation: {
      ref: rec.ref,
      text: rec.text,
      causes: rec.causes.map((c) => ({
        ref: c.ref,
        node: c.nodeName,
        deviation: c.deviationName,
        cause: c.text,
        consequence: c.consequence,
      })),
      nodes: rec.nodeNames,
      worstBeforeRisk: rec.worstBefore?.label ?? null,
      worstAfterRisk: rec.worstAfter?.label ?? null,
      lopaGap: formatLopaGap(rec) || null,
      owner: owner || null,
      priority: explicitPriority || priorityTier,
    },
  };
  return {
    url: config.endpoint.trim(),
    method: config.webhookMethod,
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify(payload),
  };
}

function asNonEmptyString(val: unknown): string | undefined {
  if (typeof val === 'string' && val.trim()) return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return undefined;
}

function extractErrorMessage(provider: CmmsProviderId, parsed: unknown, rawBody: string): string {
  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (provider === 'jira') {
      const msgs = Array.isArray(obj.errorMessages)
        ? obj.errorMessages.map(asNonEmptyString).filter((s): s is string => Boolean(s))
        : [];
      const fieldErrors =
        obj.errors && typeof obj.errors === 'object'
          ? Object.entries(obj.errors as Record<string, unknown>)
              .map(([k, v]) => `${k}: ${String(v)}`)
              .filter(Boolean)
          : [];
      const combined = [...msgs, ...fieldErrors].join('; ');
      if (combined) return combined;
    }
    if (provider === 'sap') {
      const err = obj.error as Record<string, unknown> | undefined;
      const msgObj = err?.message as Record<string, unknown> | string | undefined;
      if (typeof msgObj === 'string' && msgObj.trim()) return msgObj.trim();
      if (msgObj && typeof msgObj === 'object' && typeof msgObj.value === 'string' && msgObj.value.trim()) {
        return msgObj.value.trim();
      }
    }
    if (provider === 'maximo') {
      const err = (obj.Error ?? obj['oslc:Error'] ?? obj.error) as Record<string, unknown> | undefined;
      const msg = asNonEmptyString(err?.message ?? err?.['oslc:message']);
      if (msg) return msg;
    }
    const generic = asNonEmptyString(obj.message ?? obj.error ?? obj.detail);
    if (generic) return generic;
  }
  const snippet = rawBody.trim().slice(0, 200);
  return snippet || 'Request failed';
}

function jiraBrowseUrl(key: string, selfUrl?: string, endpointUrl?: string): string | undefined {
  const source = selfUrl || endpointUrl;
  if (!source) return undefined;
  try {
    const u = new URL(source);
    return `${u.origin}/browse/${encodeURIComponent(key)}`;
  } catch {
    return undefined;
  }
}

/** Pure response parser extracting external ticket ID & optional ticket URL across all connectors. */
export function parseCmmsResponse(
  provider: CmmsProviderId,
  status: number,
  body: string,
  endpointUrl?: string,
): CmmsParsedResponse {
  const isOk = status >= 200 && status < 300;
  let parsed: unknown = null;
  if (body.trim()) {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
  }

  if (!isOk) {
    const detail = extractErrorMessage(provider, parsed, body);
    return {
      ok: false,
      status,
      error: `HTTP ${status}: ${detail}`,
    };
  }

  const obj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;

  if (provider === 'sap') {
    const d = (obj?.d && typeof obj.d === 'object' ? obj.d : obj) as Record<string, unknown> | null;
    const ticketId =
      asNonEmptyString(d?.MaintenanceNotification) ??
      asNonEmptyString(d?.Notification) ??
      asNonEmptyString(d?.NotifNo) ??
      asNonEmptyString(d?.id);
    const meta = d?.__metadata as Record<string, unknown> | undefined;
    const ticketUrl = asNonEmptyString(meta?.uri) ?? asNonEmptyString(d?.url);
    if (!ticketId) {
      return {
        ok: false,
        status,
        error: 'SAP returned HTTP 2xx but no MaintenanceNotification ID was found in the response.',
      };
    }
    return { ok: true, status, ticketId, ticketUrl };
  }

  if (provider === 'maximo') {
    const ticketId =
      asNonEmptyString(obj?.wonum) ??
      asNonEmptyString(obj?.['spi:wonum']) ??
      asNonEmptyString(obj?.ticketid) ??
      asNonEmptyString(obj?.['spi:ticketid']) ??
      asNonEmptyString(obj?.workorderid) ??
      asNonEmptyString(obj?.['spi:workorderid']) ??
      asNonEmptyString(obj?.id);
    const ticketUrl =
      asNonEmptyString(obj?.href) ??
      asNonEmptyString(obj?.['rdf:about']) ??
      asNonEmptyString(obj?.url);
    if (!ticketId) {
      return {
        ok: false,
        status,
        error: 'Maximo returned HTTP 2xx but no wonum/ticketid was found in the response.',
      };
    }
    return { ok: true, status, ticketId, ticketUrl };
  }

  if (provider === 'jira') {
    const key = asNonEmptyString(obj?.key);
    const id = asNonEmptyString(obj?.id);
    const ticketId = key ?? id;
    const selfUrl = asNonEmptyString(obj?.self);
    const ticketUrl = key ? jiraBrowseUrl(key, selfUrl, endpointUrl) : selfUrl;
    if (!ticketId) {
      return {
        ok: false,
        status,
        error: 'Jira returned HTTP 2xx but no issue key or id was found in the response.',
      };
    }
    return { ok: true, status, ticketId, ticketUrl };
  }

  // Generic Webhook
  const nested = obj?.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  const ticketId =
    asNonEmptyString(obj?.ticketId) ??
    asNonEmptyString(obj?.ticket_id) ??
    asNonEmptyString(obj?.key) ??
    asNonEmptyString(obj?.id) ??
    asNonEmptyString(obj?.number) ??
    asNonEmptyString(obj?.ref) ??
    asNonEmptyString(nested?.ticketId) ??
    asNonEmptyString(nested?.key) ??
    asNonEmptyString(nested?.id) ??
    `WH-${status}`;
  const ticketUrl =
    asNonEmptyString(obj?.ticketUrl) ??
    asNonEmptyString(obj?.ticket_url) ??
    asNonEmptyString(obj?.url) ??
    asNonEmptyString(obj?.href) ??
    asNonEmptyString(obj?.link) ??
    asNonEmptyString(nested?.url);
  return { ok: true, status, ticketId, ticketUrl };
}

/** Reads CMMS sync metadata stored on a recommendation Entry's `values` map. */
export function cmmsStatusOf(
  item: Pick<Entry, 'values'> | { values?: Record<string, string> } | undefined,
): CmmsSyncStatus {
  const values = item?.values ?? {};
  const ticketId = (values[CMMS_VALUE_KEYS.ticket] ?? '').trim();
  const ticketUrl = (values[CMMS_VALUE_KEYS.url] ?? '').trim();
  const provider = (values[CMMS_VALUE_KEYS.provider] ?? '').trim();
  const syncedAt = (values[CMMS_VALUE_KEYS.syncedAt] ?? '').trim();
  return {
    synced: Boolean(ticketId),
    ticketId,
    ticketUrl,
    provider,
    syncedAt,
  };
}

/** Builds the `values` patch to persist via `Action::SetValues` on a synced recommendation entry. */
export function cmmsSyncValues(input: {
  ticketId: string;
  ticketUrl?: string;
  provider: CmmsProviderId;
  syncedAt?: string;
}): Record<string, string> {
  return {
    [CMMS_VALUE_KEYS.ticket]: input.ticketId,
    [CMMS_VALUE_KEYS.url]: input.ticketUrl ?? '',
    [CMMS_VALUE_KEYS.provider]: input.provider,
    [CMMS_VALUE_KEYS.syncedAt]: input.syncedAt ?? new Date().toISOString(),
  };
}

/** Redacts sensitive auth headers for safe on-screen payload preview. */
export function maskHeadersForPreview(headers: Record<string, string>): Record<string, string> {
  const masked: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (
      lk === 'authorization' ||
      lk === 'apikey' ||
      lk === 'maxauth' ||
      lk === 'x-api-key' ||
      lk === 'x-csrf-token' ||
      lk.includes('token') ||
      lk.includes('secret') ||
      lk.includes('key')
    ) {
      const prefix = lk === 'authorization' && v.includes(' ') ? `${v.split(' ')[0]} ` : '';
      masked[k] = `${prefix}••••••••`;
    } else {
      masked[k] = v;
    }
  }
  return masked;
}

/** Pushes a single recommendation to the configured CMMS connector using the injectable transport. */
export async function pushRecommendationToCmms(
  config: CmmsConfig,
  rec: RecommendationRow,
  studyMeta?: CmmsStudyMeta,
  transport: CmmsTransport = fetchCmmsTransport,
  signal?: AbortSignal,
): Promise<CmmsParsedResponse> {
  const validationError = validateCmmsConfig(config);
  if (validationError) {
    return { ok: false, status: 0, error: validationError };
  }
  const req = buildCmmsRequest(config, rec, studyMeta);
  const res = await transport(req, signal);
  return parseCmmsResponse(config.provider, res.status, res.body, req.url);
}

/** Sends a lightweight synthetic test recommendation to verify connector endpoint & credentials. */
export async function testCmmsConnection(
  config: CmmsConfig,
  studyMeta?: CmmsStudyMeta,
  transport: CmmsTransport = fetchCmmsTransport,
  signal?: AbortSignal,
): Promise<CmmsParsedResponse> {
  const sampleRec: RecommendationRow = {
    itemId: 'cmms_test',
    ref: 'R0',
    text: 'Hazwright CMMS connectivity test (safe to close/delete)',
    primaryLinkId: null,
    causes: [],
    nodeIds: [],
    nodeNames: ['Test Node'],
    worstByStage: {},
    worstBefore: null,
    worstAfter: null,
    lopaGaps: [],
    hasLopaGap: false,
    customFields: { priority: 'Low' },
    shared: false,
    inReport: false,
  };
  return pushRecommendationToCmms(config, sampleRec, studyMeta, transport, signal);
}
