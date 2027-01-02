import { describe, expect, test, vi } from 'vitest';
import {
  CMMS_SECRET_KEYS,
  CMMS_STORAGE_KEY,
  CMMS_VALUE_KEYS,
  buildCmmsRequest,
  cmmsStatusOf,
  cmmsSyncValues,
  defaultCmmsConfig,
  encodeBase64,
  loadCmmsConfig,
  loadCmmsConfigWithSecrets,
  maskHeadersForPreview,
  parseCmmsResponse,
  pushRecommendationToCmms,
  resetCmmsConfigWithSecrets,
  saveCmmsConfigWithSecrets,
  testCmmsConnection,
  validateCmmsConfig,
  validateCmmsEndpointUrl,
  type CmmsHttpRequest,
  type CmmsSecretStoreLike,
  type CmmsStorageLike,
  type CmmsTransport,
} from './cmms';
import { buildRegisters, type RecommendationRow } from '../worksheets/registers';
import { subrowStudy } from '../study/walk-fixture';

function memoryStorage(initial: Record<string, string> = {}): CmmsStorageLike & { data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

function memorySecretStore(): CmmsSecretStoreLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    secretGet: async (k) => map.get(k) ?? null,
    secretSet: async (k, v) => { map.set(k, v); },
    secretDelete: async (k) => { map.delete(k); },
  };
}

function sampleRec(overrides: Partial<RecommendationRow> = {}): RecommendationRow {
  return {
    itemId: 'rec_1',
    ref: 'R1',
    text: 'Verify PSV-101 relief capacity for full-open FV-101 failure',
    primaryLinkId: 'lnk_1',
    causes: [
      {
        causeId: 'c1',
        ref: '1.1.1',
        text: 'FV-101 fails open',
        consequence: 'Separator V-101 overpressure and rupture',
        nodeId: 'n1',
        nodeNumber: 1,
        nodeName: 'Node 1: Feed Separator',
        deviationId: 'd1',
        deviationName: 'High pressure',
        linkId: 'lnk_1',
        inReport: true,
      },
    ],
    source: 'HAZOP',
    sourceTarget: null,
    place: '',
    values: {},
    nodeIds: ['n1'],
    nodeNames: ['Node 1: Feed Separator'],
    worstByStage: {},
    worstBefore: {
      stageId: 'before',
      stageName: 'Before',
      riskId: 'high',
      riskName: 'High',
      riskColor: '#dc2626',
      riskIndex: 3,
      severityCode: '4',
      severityName: 'Major',
      severityIndex: 3,
      likelihoodCode: 'C',
      likelihoodName: 'Possible',
      likelihoodIndex: 2,
      label: '4C · High',
    },
    worstAfter: {
      stageId: 'after',
      stageName: 'After',
      riskId: 'low',
      riskName: 'Low',
      riskColor: '#16a34a',
      riskIndex: 0,
      severityCode: '4',
      severityName: 'Major',
      severityIndex: 3,
      likelihoodCode: 'A',
      likelihoodName: 'Remote',
      likelihoodIndex: 0,
      label: '4A · Low',
    },
    lopaGaps: [
      {
        sheetId: 'lopa_1',
        sheetNumber: 1,
        title: 'V-101 Overpressure',
        state: 'short',
        shortAnswer: 'Short by 10x',
        gapFactor: 10,
        sil: 'SIL 1',
        reason: null,
      },
    ],
    hasLopaGap: true,
    customFields: { owner: 'J. Patel', equipment: 'PSV-101' },
    shared: false,
    inReport: true,
    suggestedDueDays: 90,
    effectiveStatus: 'Open',
    ...overrides,
  };
}

describe('cmms: secure storage & HTTPS validation (R3)', () => {
  test('never writes passwords/tokens to localStorage and round-trips secrets via secret store', async () => {
    const store = memoryStorage();
    const secrets = memorySecretStore();
    const initial = loadCmmsConfig(store);
    expect(initial.provider).toBe('jira');

    const sapCfg = {
      ...defaultCmmsConfig('sap'),
      endpoint: 'https://erp.plant.local/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification',
      authMode: 'basic' as const,
      username: 'hazop_bot',
      secret: 's3cr3t',
      csrfToken: 'csrf-xyz',
      customHeaderValue: 'hdr-secret',
      sapNotificationType: 'M1',
      sapPlannerGroup: 'P02',
    };
    await saveCmmsConfigWithSecrets(sapCfg, store, secrets);

    // R3: plain-text secrets MUST NEVER be persisted in localStorage
    expect(store.data[CMMS_STORAGE_KEY]).toBeDefined();
    expect(store.data[CMMS_STORAGE_KEY]).not.toContain('s3cr3t');
    expect(store.data[CMMS_STORAGE_KEY]).not.toContain('csrf-xyz');
    expect(store.data[CMMS_STORAGE_KEY]).not.toContain('hdr-secret');
    expect(loadCmmsConfig(store)).toMatchObject({
      provider: 'sap',
      username: 'hazop_bot',
      secret: '',
      csrfToken: '',
      customHeaderValue: '',
      sapNotificationType: 'M1',
    });

    const hydrated = await loadCmmsConfigWithSecrets(store, secrets);
    expect(hydrated).toMatchObject({
      provider: 'sap',
      username: 'hazop_bot',
      secret: 's3cr3t',
      csrfToken: 'csrf-xyz',
      customHeaderValue: 'hdr-secret',
      sapNotificationType: 'M1',
    });

    await resetCmmsConfigWithSecrets(store, secrets);
    expect(store.data[CMMS_STORAGE_KEY]).toBeUndefined();
    expect(secrets.map.size).toBe(0);

    const broken = memoryStorage({ [CMMS_STORAGE_KEY]: '{not-valid-json' });
    expect(loadCmmsConfig(broken).provider).toBe('jira');
  });

  test('migrates and scrubs legacy plain-text secrets out of localStorage', async () => {
    const store = memoryStorage({
      [CMMS_STORAGE_KEY]: JSON.stringify({
        provider: 'sap',
        username: 'legacy_user',
        secret: 'legacy_pw',
        csrfToken: 'legacy_csrf',
      }),
    });
    const secrets = memorySecretStore();
    const loaded = await loadCmmsConfigWithSecrets(store, secrets);
    expect(loaded.secret).toBe('legacy_pw');
    expect(loaded.csrfToken).toBe('legacy_csrf');
    expect(secrets.map.get(CMMS_SECRET_KEYS.secret)).toBe('legacy_pw');
    expect(secrets.map.get(CMMS_SECRET_KEYS.csrfToken)).toBe('legacy_csrf');
    expect(store.data[CMMS_STORAGE_KEY]).not.toContain('legacy_pw');
    expect(store.data[CMMS_STORAGE_KEY]).not.toContain('legacy_csrf');
  });

  test('validates required endpoint, HTTPS-only for remote hosts, provider fields, and auth credentials', () => {
    expect(validateCmmsConfig({ ...defaultCmmsConfig('jira'), endpoint: '' })).toContain('endpoint URL');
    expect(validateCmmsConfig({ ...defaultCmmsConfig('jira'), endpoint: 'ftp://bad' })).toContain('https://');
    expect(validateCmmsEndpointUrl('http://sap.example.com/odata')).toContain('https://');
    expect(validateCmmsEndpointUrl('http://192.168.1.10/api')).toContain('https://');
    expect(validateCmmsEndpointUrl('http://localhost:8080/webhook')).toBeNull();
    expect(validateCmmsEndpointUrl('http://127.0.0.1:9000/webhook')).toBeNull();
    expect(validateCmmsEndpointUrl('http://[::1]:9000/webhook')).toBeNull();
    expect(validateCmmsEndpointUrl('https://sap.example.com/odata')).toBeNull();
    expect(validateCmmsConfig({ ...defaultCmmsConfig('jira'), jiraProjectKey: '' })).toContain('Project Key');
    expect(validateCmmsConfig({ ...defaultCmmsConfig('jira'), username: 'a@b.com', secret: '' })).toContain('email and API token');
    expect(validateCmmsConfig({ ...defaultCmmsConfig('maximo'), authMode: 'apikey', secret: '' })).toContain('API key');
    expect(
      validateCmmsConfig({
        ...defaultCmmsConfig('webhook'),
        authMode: 'none',
      }),
    ).toBeNull();
  });
});

describe('cmms: SAP PM / EAM (OData REST)', () => {
  test('builds SAP maintenance notification payload with Basic auth + optional x-csrf-token', () => {
    const cfg = {
      ...defaultCmmsConfig('sap'),
      endpoint: 'https://sap.acme.com/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification',
      authMode: 'basic' as const,
      username: 'sapuser',
      secret: 'sappass',
      csrfToken: 'tok-999',
      sapNotificationType: 'M2',
      sapPlannerGroup: 'P04',
    };
    const req = buildCmmsRequest(cfg, sampleRec(), { studyTitle: 'Unit 100 HAZOP' });
    expect(req.method).toBe('POST');
    expect(req.headers.authorization).toBe(`Basic ${encodeBase64('sapuser:sappass')}`);
    expect(req.headers['x-csrf-token']).toBe('tok-999');

    const body = JSON.parse(req.body);
    expect(body.NotificationType).toBe('M2');
    expect(body.MaintenancePlannerGroup).toBe('P04');
    expect(body.Equipment).toBe('PSV-101');
    expect(body.Priority).toBe('1');
    expect(body.NotificationText.length).toBeLessThanOrEqual(40);
    expect(body.LongText).toContain('Unit 100 HAZOP');
    expect(body.LongText).toContain('SIL 1');
  });

  test('supports SAP Bearer auth and extracts OData v2/v4 notification ID and errors', () => {
    const cfg = { ...defaultCmmsConfig('sap'), authMode: 'bearer' as const, secret: 'jwt-sap' };
    const req = buildCmmsRequest(cfg, sampleRec());
    expect(req.headers.authorization).toBe('Bearer jwt-sap');
    expect(req.headers['x-csrf-token']).toBeUndefined();

    const v2 = parseCmmsResponse(
      'sap',
      201,
      JSON.stringify({
        d: {
          MaintenanceNotification: '10004567',
          __metadata: { uri: 'https://sap.acme.com/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification(\'10004567\')' },
        },
      }),
    );
    expect(v2).toEqual({
      ok: true,
      status: 201,
      ticketId: '10004567',
      ticketUrl: "https://sap.acme.com/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification('10004567')",
    });

    const err = parseCmmsResponse(
      'sap',
      403,
      JSON.stringify({ error: { message: { lang: 'en', value: 'CSRF token validation failed' } } }),
    );
    expect(err.ok).toBe(false);
    expect(err.error).toContain('CSRF token validation failed');
  });
});

describe('cmms: IBM Maximo (OSLC REST)', () => {
  test('builds Maximo OSLC payload with apikey, MAXAUTH, and Basic auth', () => {
    const rec = sampleRec();
    const apiKeyReq = buildCmmsRequest(
      {
        ...defaultCmmsConfig('maximo'),
        authMode: 'apikey',
        secret: 'max-key-123',
        maximoSiteId: 'PLANT1',
        maximoWorkType: 'EM',
      },
      rec,
      { studyTitle: 'Unit 100' },
    );
    expect(apiKeyReq.headers.apikey).toBe('max-key-123');
    const body = JSON.parse(apiKeyReq.body);
    expect(body['spi:siteid']).toBe('PLANT1');
    expect(body['spi:assetnum']).toBe('PSV-101');
    expect(body['spi:wopriority']).toBe(1);
    expect(body['spi:worktype']).toBe('EM');
    expect(body['spi:description']).toContain('[R1]');
    expect(body['spi:description_longdescription']).toContain('FV-101 fails open');

    const maxAuthReq = buildCmmsRequest(
      { ...defaultCmmsConfig('maximo'), authMode: 'maxauth', username: 'maxadmin', secret: 'pw' },
      rec,
    );
    expect(maxAuthReq.headers.maxauth).toBe(encodeBase64('maxadmin:pw'));
  });

  test('extracts Maximo wonum/href and parses OSLC errors', () => {
    const ok = parseCmmsResponse(
      'maximo',
      201,
      JSON.stringify({
        wonum: 'WO-8821',
        href: 'https://maximo.example.com/maximo/oslc/os/mxwo/_WO8821',
      }),
    );
    expect(ok).toEqual({
      ok: true,
      status: 201,
      ticketId: 'WO-8821',
      ticketUrl: 'https://maximo.example.com/maximo/oslc/os/mxwo/_WO8821',
    });

    const err = parseCmmsResponse(
      'maximo',
      400,
      JSON.stringify({ Error: { message: 'BMXAA4195E - Site BEDFORD is invalid' } }),
    );
    expect(err.ok).toBe(false);
    expect(err.error).toContain('BMXAA4195E');
  });
});

describe('cmms: Jira (REST v3 + ADF)', () => {
  test('builds Jira REST v3 payload with ADF description, auto-resolved endpoint, and Basic/Bearer auth', () => {
    const cfg = {
      ...defaultCmmsConfig('jira'),
      endpoint: 'https://acme.atlassian.net',
      authMode: 'basic' as const,
      username: 'eng@acme.com',
      secret: 'ATATT-token',
      jiraProjectKey: 'SAFE',
      jiraIssueType: 'Action Item',
      jiraLabels: 'pha,unit100',
    };
    const req = buildCmmsRequest(cfg, sampleRec(), { studyTitle: 'Unit 100 HAZOP' });
    expect(req.url).toBe('https://acme.atlassian.net/rest/api/3/issue');
    expect(req.headers.authorization).toBe(`Basic ${encodeBase64('eng@acme.com:ATATT-token')}`);

    const body = JSON.parse(req.body);
    expect(body.fields.project).toEqual({ key: 'SAFE' });
    expect(body.fields.issuetype).toEqual({ name: 'Action Item' });
    expect(body.fields.priority).toEqual({ name: 'High' });
    expect(body.fields.labels).toEqual(['hazwright', 'pha', 'unit100']);
    expect(body.fields.description.type).toBe('doc');
    expect(body.fields.description.version).toBe(1);
    expect(Array.isArray(body.fields.description.content)).toBe(true);
    expect(body.fields.description.content[0].type).toBe('paragraph');

    const patReq = buildCmmsRequest(
      { ...cfg, authMode: 'bearer', secret: 'jira-pat-xyz' },
      sampleRec(),
    );
    expect(patReq.headers.authorization).toBe('Bearer jira-pat-xyz');
  });

  test('extracts Jira issue key + browse URL and surfaces Jira errors', () => {
    const ok = parseCmmsResponse(
      'jira',
      201,
      JSON.stringify({
        id: '10042',
        key: 'SAFE-128',
        self: 'https://acme.atlassian.net/rest/api/3/issue/10042',
      }),
    );
    expect(ok).toEqual({
      ok: true,
      status: 201,
      ticketId: 'SAFE-128',
      ticketUrl: 'https://acme.atlassian.net/browse/SAFE-128',
    });

    const err = parseCmmsResponse(
      'jira',
      400,
      JSON.stringify({ errorMessages: [], errors: { project: 'project is required' } }),
    );
    expect(err.ok).toBe(false);
    expect(err.error).toContain('project: project is required');
  });
});

describe('cmms: Generic Webhook, status metadata, masking & transport', () => {
  test('builds structured webhook payload with configurable HTTP method and custom header', () => {
    const cfg = {
      ...defaultCmmsConfig('webhook'),
      endpoint: 'https://hooks.acme.com/pha',
      webhookMethod: 'PATCH' as const,
      authMode: 'custom' as const,
      customHeaderName: 'X-Webhook-Secret',
      customHeaderValue: 'wh-secret-42',
    };
    const req = buildCmmsRequest(cfg, sampleRec(), { studyTitle: 'Unit 100 HAZOP' });
    expect(req.method).toBe('PATCH');
    expect(req.headers['X-Webhook-Secret']).toBe('wh-secret-42');

    const body = JSON.parse(req.body);
    expect(body).toMatchObject({
      source: 'hazwright',
      studyTitle: 'Unit 100 HAZOP',
      recommendation: {
        ref: 'R1',
        nodes: ['Node 1: Feed Separator'],
        worstBeforeRisk: '4C · High',
        worstAfterRisk: '4A · Low',
        owner: 'J. Patel',
        priority: 'high',
      },
    });
    expect(body.recommendation.lopaGap).toContain('SIL 1');
    expect(body.recommendation.causes).toHaveLength(1);

    // Masking hides secret headers
    const masked = maskHeadersForPreview(req.headers);
    expect(masked['X-Webhook-Secret']).toBe('••••••••');
    expect(masked['content-type']).toBe('application/json');

    // Empty 204 webhook response still succeeds with fallback ticket ID
    expect(parseCmmsResponse('webhook', 204, '')).toEqual({
      ok: true,
      status: 204,
      ticketId: 'WH-204',
      ticketUrl: undefined,
    });
  });

  test('cmmsStatusOf and cmmsSyncValues round-trip Action::SetValues fields cleanly', () => {
    const empty = cmmsStatusOf({ values: {} });
    expect(empty.synced).toBe(false);

    const patch = cmmsSyncValues({
      ticketId: 'SAFE-128',
      ticketUrl: 'https://acme.atlassian.net/browse/SAFE-128',
      provider: 'jira',
      syncedAt: '2026-12-29T06:30:00.000Z',
    });
    expect(patch).toEqual({
      [CMMS_VALUE_KEYS.ticket]: 'SAFE-128',
      [CMMS_VALUE_KEYS.url]: 'https://acme.atlassian.net/browse/SAFE-128',
      [CMMS_VALUE_KEYS.provider]: 'jira',
      [CMMS_VALUE_KEYS.syncedAt]: '2026-12-29T06:30:00.000Z',
    });

    const status = cmmsStatusOf({ values: patch });
    expect(status).toEqual({
      synced: true,
      ticketId: 'SAFE-128',
      ticketUrl: 'https://acme.atlassian.net/browse/SAFE-128',
      provider: 'jira',
      syncedAt: '2026-12-29T06:30:00.000Z',
    });
  });

  test('pushRecommendationToCmms and testCmmsConnection work through injectable CmmsTransport', async () => {
    const seen: CmmsHttpRequest[] = [];
    const transport: CmmsTransport = vi.fn(async (req) => {
      seen.push(req);
      return {
        status: 201,
        ok: true,
        body: JSON.stringify({ key: 'PHA-99', self: 'https://acme.atlassian.net/rest/api/3/issue/99' }),
      };
    });

    const cfg = {
      ...defaultCmmsConfig('jira'),
      endpoint: 'https://acme.atlassian.net/rest/api/3/issue',
      username: 'eng@acme.com',
      secret: 'tok',
      jiraProjectKey: 'PHA',
    };

    const res = await pushRecommendationToCmms(cfg, sampleRec(), { studyTitle: 'Unit 100' }, transport);
    expect(res).toEqual({
      ok: true,
      status: 201,
      ticketId: 'PHA-99',
      ticketUrl: 'https://acme.atlassian.net/browse/PHA-99',
    });

    const ping = await testCmmsConnection(cfg, { studyTitle: 'Unit 100' }, transport);
    expect(ping.ok).toBe(true);
    expect(seen).toHaveLength(2);
  });

  test('includes cause wording, consequence, and 1.1.1c ref for sub-row recommendations in CMMS payloads', () => {
    const recs = buildRegisters(subrowStudy()).recommendations;
    expect(recs).toHaveLength(1);
    const req = buildCmmsRequest(
      { ...defaultCmmsConfig('sap'), endpoint: 'https://sap.example.com/api' },
      recs[0]!,
      { studyTitle: 'Feed Drum HAZOP' },
    );
    const body = JSON.parse(req.body) as { LongText: string };
    expect(body.LongText).toContain('[1.1.1c] Feed drum/High level: Level transmitter reads low -> Liquid carry-over to compressor');
  });
});
