import { describe, expect, test, vi } from 'vitest';
import {
  AI_SECRET_KEY,
  AI_STORAGE_KEY,
  buildAiRequest,
  buildContextFromEntries,
  buildTaskPrompts,
  defaultAiConfig,
  extractSuggestions,
  loadAiConfig,
  loadAiConfigWithSecret,
  parseAiResponse,
  resetAiConfigWithSecret,
  runAiTask,
  saveAiConfigWithSecret,
  testAiConnection,
  validateAiConfig,
  validateAiEndpointUrl,
  type AiHttpRequest,
  type AiTransport,
  type SecretStoreLike,
  type StorageLike,
} from './ai';
import { buildIndex, toEntries, type Entry } from '../study/model';
import { subrowStudy } from '../study/walk-fixture';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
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

function memorySecretStore(): SecretStoreLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    secretGet: async (k) => map.get(k) ?? null,
    secretSet: async (k, v) => { map.set(k, v); },
    secretDelete: async (k) => { map.delete(k); },
  };
}

function makeEntry(overrides: Partial<Entry> & Pick<Entry, 'id' | 'kind'>): Entry {
  return {
    parent: null,
    item: null,
    position: 0,
    text: '',
    detail: '',
    values: {},
    ...overrides,
  };
}

describe('ai: privacy-first config, secret storage & HTTPS validation (R3)', () => {
  test('defaults to offline Ollama config, strips apiKey from localStorage, and persists secrets via secret store', async () => {
    const store = memoryStorage();
    const secrets = memorySecretStore();
    const initial = loadAiConfig(store);
    expect(initial.provider).toBe('ollama');
    expect(initial.enabled).toBe(false);
    expect(validateAiConfig(initial)).toBeNull();

    const apiCfg = { ...defaultAiConfig('anthropic'), apiKey: '' };
    expect(validateAiConfig(apiCfg)).toContain('requires an API key');

    await saveAiConfigWithSecret({ ...apiCfg, apiKey: 'sk-ant-test', enabled: true }, store, secrets);
    // R3: localStorage MUST NEVER contain the API key in plain text
    expect(store.data[AI_STORAGE_KEY]).toBeDefined();
    expect(store.data[AI_STORAGE_KEY]).not.toContain('sk-ant-test');
    expect(secrets.map.get(AI_SECRET_KEY)).toBe('sk-ant-test');
    expect(loadAiConfig(store).apiKey).toBe('');

    const hydrated = await loadAiConfigWithSecret(store, secrets);
    expect(hydrated).toMatchObject({
      provider: 'anthropic',
      apiKey: 'sk-ant-test',
      enabled: true,
    });

    const reset = await resetAiConfigWithSecret(store, secrets);
    expect(reset.enabled).toBe(false);
    expect(store.data[AI_STORAGE_KEY]).toBeUndefined();
    expect(secrets.map.has(AI_SECRET_KEY)).toBe(false);
  });

  test('migrates and scrubs legacy plain-text apiKey from localStorage on load', async () => {
    const store = memoryStorage({
      [AI_STORAGE_KEY]: JSON.stringify({ provider: 'openai', apiKey: 'sk-legacy-plain', enabled: true }),
    });
    const secrets = memorySecretStore();
    const loaded = await loadAiConfigWithSecret(store, secrets);
    expect(loaded.apiKey).toBe('sk-legacy-plain');
    expect(secrets.map.get(AI_SECRET_KEY)).toBe('sk-legacy-plain');
    expect(store.data[AI_STORAGE_KEY]).not.toContain('sk-legacy-plain');
  });

  test('enforces https:// for remote endpoints while allowing http:// on localhost/loopback', () => {
    expect(validateAiEndpointUrl('https://api.anthropic.com/v1/messages')).toBeNull();
    expect(validateAiEndpointUrl('http://localhost:11434/api/chat')).toBeNull();
    expect(validateAiEndpointUrl('http://127.0.0.1:8000/v1/chat/completions')).toBeNull();
    expect(validateAiEndpointUrl('http://[::1]:1234/v1/chat/completions')).toBeNull();
    expect(validateAiEndpointUrl('http://api.openai.com/v1/chat/completions')).toContain('https://');
    expect(validateAiEndpointUrl('http://10.0.0.5:8000/v1/chat/completions')).toContain('https://');
    expect(validateAiEndpointUrl('ftp://bad.example.com/api')).toContain('https://');

    const insecureCfg = { ...defaultAiConfig('openai'), endpoint: 'http://api.openai.com/v1/chat/completions', apiKey: 'sk-1' };
    expect(validateAiConfig(insecureCfg)).toContain('https://');
  });

  test('recovers safely from corrupted storage', () => {
    const store = memoryStorage({ [AI_STORAGE_KEY]: '{broken' });
    expect(loadAiConfig(store).provider).toBe('ollama');
  });
});

describe('ai: request builders & response parsers (Ollama, OpenAI, Anthropic, Gemini)', () => {
  test('provider defaults use current non-retired models (B7, N8)', () => {
    expect(defaultAiConfig('anthropic').model).toBe('claude-sonnet-5-6');
    expect(defaultAiConfig('openai').model).toBe('gpt-4.1');
    expect(defaultAiConfig('gemini').model).toBe('gemini-2.5-flash');
    expect(defaultAiConfig('openrouter').model).toBe('anthropic/claude-sonnet-4.6');
  });

  test('auto-upgrades retired saved AI models when loading from localStorage (N8)', () => {
    const anthropicStore = memoryStorage({
      [AI_STORAGE_KEY]: JSON.stringify({ provider: 'anthropic', model: 'claude-sonnet-4-20250514', enabled: true }),
    });
    expect(loadAiConfig(anthropicStore).model).toBe('claude-sonnet-5-6');

    const openRouterDashStore = memoryStorage({
      [AI_STORAGE_KEY]: JSON.stringify({ provider: 'openrouter', model: 'anthropic/claude-sonnet-5-6', enabled: true }),
    });
    expect(loadAiConfig(openRouterDashStore).model).toBe('anthropic/claude-sonnet-4.6');

    const openRouterRetiredStore = memoryStorage({
      [AI_STORAGE_KEY]: JSON.stringify({ provider: 'openrouter', model: 'anthropic/claude-sonnet-4-20250514', enabled: true }),
    });
    expect(loadAiConfig(openRouterRetiredStore).model).toBe('anthropic/claude-sonnet-4.6');

    // Non-retired custom models are preserved
    const customStore = memoryStorage({
      [AI_STORAGE_KEY]: JSON.stringify({ provider: 'anthropic', model: 'claude-opus-4-6', enabled: true }),
    });
    expect(loadAiConfig(customStore).model).toBe('claude-opus-4-6');
  });

  test('Ollama request builder and response parser', () => {
    const cfg = defaultAiConfig('ollama');
    const req = buildAiRequest(cfg, 'System rules', 'Analyze high pressure');
    expect(req.url).toBe('http://localhost:11434/api/chat');
    expect(req.method).toBe('POST');
    const body = JSON.parse(req.body);
    expect(body.model).toBe('llama3.1');
    expect(body.stream).toBe(false);
    expect(body.messages).toEqual([
      { role: 'system', content: 'System rules' },
      { role: 'user', content: 'Analyze high pressure' },
    ]);

    const parsed = parseAiResponse('ollama', {
      model: 'llama3.1',
      message: { role: 'assistant', content: '[{"cause":"Blocked outlet"}]' },
      prompt_eval_count: 120,
      eval_count: 45,
    });
    expect(parsed.text).toBe('[{"cause":"Blocked outlet"}]');
    expect(parsed.usage).toEqual({ inputTokens: 120, outputTokens: 45 });
  });

  test('OpenAI / LM Studio / OpenRouter request builder and response parser', () => {
    const cfg = { ...defaultAiConfig('openai'), apiKey: 'sk-test-123', model: 'gpt-4.1' };
    const req = buildAiRequest(cfg, 'Sys', 'User');
    expect(req.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(req.headers.authorization).toBe('Bearer sk-test-123');
    const body = JSON.parse(req.body);
    expect(body.model).toBe('gpt-4.1');
    expect(body.messages).toHaveLength(2);

    const parsed = parseAiResponse('openai', {
      model: 'gpt-4.1',
      choices: [{ message: { role: 'assistant', content: 'OK' } }],
      usage: { prompt_tokens: 15, completion_tokens: 2 },
    });
    expect(parsed.text).toBe('OK');
    expect(parsed.usage).toEqual({ inputTokens: 15, outputTokens: 2 });

    // OpenRouter includes x-title header
    const orReq = buildAiRequest({ ...defaultAiConfig('openrouter'), apiKey: 'or-key' }, 'Sys', 'User');
    expect(orReq.headers['x-title']).toBe('Hazwright PHA');
  });

  test('Anthropic request builder omits temperature and uses claude-sonnet-5-6 (B7)', () => {
    const cfg = { ...defaultAiConfig('anthropic'), apiKey: 'sk-ant-xyz', temperature: 0.4 };
    const req = buildAiRequest(cfg, 'Safety engineer', 'Audit node 1');
    expect(req.url).toBe('https://api.anthropic.com/v1/messages');
    expect(req.headers['x-api-key']).toBe('sk-ant-xyz');
    expect(req.headers['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(req.body);
    expect(body.model).toBe('claude-sonnet-5-6');
    expect('temperature' in body).toBe(false);
    expect(body.system).toBe('Safety engineer');
    expect(body.messages).toEqual([{ role: 'user', content: 'Audit node 1' }]);

    const parsed = parseAiResponse('anthropic', {
      model: 'claude-sonnet-5-6',
      content: [{ type: 'text', text: 'Finding 1' }],
      usage: { input_tokens: 90, output_tokens: 30 },
    });
    expect(parsed.text).toBe('Finding 1');
    expect(parsed.usage).toEqual({ inputTokens: 90, outputTokens: 30 });
  });

  test('Gemini request builder and response parser', () => {
    const cfg = { ...defaultAiConfig('gemini'), apiKey: 'AIza-test', model: 'gemini-2.5-flash' };
    const req = buildAiRequest(cfg, 'System prompt', 'Suggest LOPA layers');
    expect(req.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(req.headers['x-goog-api-key']).toBe('AIza-test');
    const body = JSON.parse(req.body);
    expect(body.systemInstruction.parts[0].text).toBe('System prompt');
    expect(body.contents[0].parts[0].text).toBe('Suggest LOPA layers');

    const parsed = parseAiResponse('gemini', {
      modelVersion: 'gemini-2.5-flash',
      candidates: [{ content: { parts: [{ text: '[{"role":"ipl","name":"PSV-101","value":"0.01"}]' }] } }],
      usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 25 },
    });
    expect(parsed.text).toContain('PSV-101');
    expect(parsed.usage).toEqual({ inputTokens: 80, outputTokens: 25 });
  });

  test('parseAiResponse throws descriptive errors on provider errors or empty responses', () => {
    expect(() => parseAiResponse('openai', { error: { message: 'Invalid API key' } })).toThrow('Invalid API key');
    expect(() => parseAiResponse('anthropic', { content: [] })).toThrow('empty answer');
    expect(() => parseAiResponse('ollama', {})).toThrow('empty answer');
  });
});

describe('ai: structured PHA tasks, context extraction & mocked transport', () => {
  test('extractSuggestions parses raw JSON, fenced JSON, wrapped objects, and falls back gracefully', () => {
    const hazop = extractSuggestions(
      'suggest-hazop',
      '```json\n[{"cause":"FV-101 fails closed","consequence":"Loss of cooling","safeguards":["FAL-101","TSH-102"],"recommendations":"Add redundant pump"}]\n```',
    );
    expect(hazop).toHaveLength(1);
    expect(hazop[0]).toMatchObject({
      kind: 'hazop-scenario',
      title: 'FV-101 fails closed',
      fields: {
        cause: 'FV-101 fails closed',
        consequence: 'Loss of cooling',
        safeguards: 'FAL-101; TSH-102',
        recommendations: 'Add redundant pump',
      },
    });

    const lopa = extractSuggestions(
      'suggest-lopa',
      JSON.stringify({
        layers: [
          { role: 'initiating_event', name: 'BPCS loop failure', value: '0.1', rationale: 'CCPS generic' },
          { role: 'ipl', name: 'PSV-201', value: '0.01', rationale: 'Mechanical relief' },
        ],
      }),
    );
    expect(lopa).toHaveLength(2);
    expect(lopa[0].title).toContain('Initiating Event');
    expect(lopa[1].fields.value).toBe('0.01');

    const audit = extractSuggestions(
      'audit-node',
      JSON.stringify([{ severity: 'high', category: 'Independence', finding: 'BPCS credited twice', recommendation: 'Use independent SIS' }]),
    );
    expect(audit[0].kind).toBe('audit-finding');
    expect(audit[0].title).toBe('[HIGH] Independence');

    const bowtie = extractSuggestions(
      'suggest-bowtie',
      JSON.stringify([{ side: 'preventive_barrier', title: 'High level trip', detail: 'LSHH-101 closes XV-101' }]),
    );
    expect(bowtie[0].kind).toBe('bowtie-element');

    const checklist = extractSuggestions(
      'suggest-checklist',
      JSON.stringify([{ question: 'Are PSV discharge lines sloped?', category: 'Relief', reference: 'API 520' }]),
    );
    expect(checklist[0].kind).toBe('checklist-item');
    expect(checklist[0].title).toBe('Are PSV discharge lines sloped?');

    // Prose fallback never crashes
    const fallback = extractSuggestions('suggest-hazop', 'Consider thermal expansion on blocked-in lines.');
    expect(fallback).toHaveLength(1);
    expect(fallback[0].kind).toBe('custom-note');
    expect(fallback[0].body).toContain('thermal expansion');
  });

  test('buildContextFromEntries extracts node, deviation, cause, and linked safeguards/recommendations', () => {
    const entries = toEntries([
      makeEntry({ id: 'n1', kind: 'node', text: 'Node 1: Feed Drum', detail: 'Feed surge at 10 barg' }),
      makeEntry({ id: 'd1', kind: 'deviation', parent: 'n1', text: 'High pressure' }),
      makeEntry({ id: 'c1', kind: 'scenario', parent: 'd1', text: 'Outlet valve closed', detail: 'Vessel rupture' }),
      makeEntry({ id: 'sg1', kind: 'safeguard', text: 'PSV-101 set at 15 barg' }),
      makeEntry({ id: 'rec1', kind: 'recommendation', text: 'Verify PSV-101 sizing' }),
      makeEntry({ id: 'l1', kind: 'link', parent: 'c1', item: 'sg1' }),
      makeEntry({ id: 'l2', kind: 'link', parent: 'c1', item: 'rec1' }),
    ]);
    const index = buildIndex(entries);
    const ctx = buildContextFromEntries(entries, index, { studyTitle: 'Unit 100', causeId: 'c1' });
    expect(ctx).toMatchObject({
      studyTitle: 'Unit 100',
      nodeName: 'Node 1: Feed Drum',
      nodeIntent: 'Feed surge at 10 barg',
      deviationName: 'High pressure',
      causeText: 'Outlet valve closed',
      consequenceText: 'Vessel rupture',
      existingSafeguards: ['PSV-101 set at 15 barg'],
      existingRecommendations: ['Verify PSV-101 sizing'],
    });

    const prompts = buildTaskPrompts('suggest-hazop', ctx);
    expect(prompts.userPrompt).toContain('Node 1: Feed Drum');
    expect(prompts.userPrompt).toContain('High pressure');
  });

  test('buildContextFromEntries handles node > deviation > cause > scenario sub-rows and legacy fallback', () => {
    const entries = subrowStudy();
    const index = buildIndex(entries);

    // Focusing a sub-row scenario (s1b) resolves cause wording from c1, consequence from s1b, and counts '(2 causes, 4 consequences)' on d1.
    const ctx = buildContextFromEntries(entries, index, { studyTitle: 'Feed Unit', causeId: 's1b' });
    expect(ctx.nodeName).toBe('Feed drum');
    expect(ctx.deviationName).toBe('High level');
    expect(ctx.causeText).toBe('Level transmitter reads low');
    expect(ctx.consequenceText).toBe('Relief valve lifts to flare');
    expect(ctx.existingSafeguards).toEqual(['High-high level trip']);
    expect(ctx.nodeSummary).toContain('- High level (2 causes, 4 consequences)');
    expect(ctx.nodeSummary).toContain('- Low level (1 cause, 1 consequence)');

    // Focusing a cause record directly (c1) gathers its wording and consequences/safeguards.
    const causeCtx = buildContextFromEntries(entries, index, { causeId: 'c1' });
    expect(causeCtx.deviationName).toBe('High level');
    expect(causeCtx.causeText).toBe('Level transmitter reads low');
    expect(causeCtx.consequenceText).toContain('Drum overfills');
    expect(causeCtx.existingSafeguards).toEqual(['High level alarm', 'High-high level trip']);
    expect(causeCtx.existingRecommendations).toEqual(['Add independent level transmitter']);

    // Legacy scenario l1 under d2 falls back cleanly.
    const legacyCtx = buildContextFromEntries(entries, index, { causeId: 'l1' });
    expect(legacyCtx.deviationName).toBe('Low level');
    expect(legacyCtx.causeText).toBe('Legacy cause wording');
    expect(legacyCtx.consequenceText).toBe('Legacy consequence');
  });

  test('runAiTask & testAiConnection execute via mocked injectable AiTransport', async () => {
    const seen: AiHttpRequest[] = [];
    const mockTransport: AiTransport = vi.fn(async (req) => {
      seen.push(req);
      if (req.url.includes('localhost:11434')) {
        return {
          status: 200,
          ok: true,
          body: JSON.stringify({
            model: 'llama3.1',
            message: {
              role: 'assistant',
              content: JSON.stringify([
                {
                  cause: 'Control valve fails open',
                  consequence: 'Downstream overpressure',
                  safeguards: ['PAH-101', 'PSV-101'],
                  recommendations: ['Verify PSV capacity for full-open CV'],
                },
              ]),
            },
          }),
        };
      }
      return {
        status: 200,
        ok: true,
        body: JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          content: [{ type: 'text', text: 'OK' }],
        }),
      };
    });

    // Run HAZOP task against local Ollama
    const res = await runAiTask(
      defaultAiConfig('ollama'),
      'suggest-hazop',
      { nodeName: 'Reactor Feed', deviationName: 'More flow' },
      mockTransport,
    );
    expect(seen).toHaveLength(1);
    expect(res.suggestions).toHaveLength(1);
    expect(res.suggestions[0].title).toBe('Control valve fails open');

    // Test connection against Anthropic
    const ping = await testAiConnection(
      { ...defaultAiConfig('anthropic'), apiKey: 'sk-ant-test' },
      mockTransport,
    );
    expect(ping).toEqual({ ok: true, reply: 'OK', model: 'claude-sonnet-4-20250514' });
  });

  test('runAiTask surfaces HTTP error status and provider error details', async () => {
    const failingTransport: AiTransport = async () => ({
      status: 401,
      ok: false,
      body: JSON.stringify({ error: { message: 'Unauthorized key' } }),
    });

    await expect(
      runAiTask(
        { ...defaultAiConfig('openai'), apiKey: 'bad-key' },
        'draft-summary',
        { nodeName: 'Node 1' },
        failingTransport,
      ),
    ).rejects.toThrow('HTTP 401: The AI service reported a problem: Unauthorized key');
  });

  test('pha-prep builds P&ID prompts, extracts node drawing/tag values, and parses categorized prep cards', async () => {
    const entries = toEntries([
      makeEntry({
        id: 'n1',
        kind: 'node',
        text: 'Node 2: Reactor Feed Pump',
        detail: 'Pump hydrocarbon feed at 25 barg',
        values: { drawing: 'PID-200-01 Rev 2', equipment_tags: 'P-201A/B, FV-201, PSV-201' },
      }),
    ]);
    const index = buildIndex(entries);
    const ctx = buildContextFromEntries(entries, index, { studyTitle: 'Unit 200', nodeId: 'n1' });
    expect(ctx.drawings).toBe('PID-200-01 Rev 2');
    expect(ctx.pidTags).toBe('P-201A/B, FV-201, PSV-201');

    const prompts = buildTaskPrompts('pha-prep', ctx);
    expect(prompts.userPrompt).toContain('PID-200-01 Rev 2');
    expect(prompts.userPrompt).toContain('P-201A/B, FV-201, PSV-201');
    expect(prompts.systemPrompt).toContain('parking_lot_question');

    const mockTransport: AiTransport = async () => ({
      status: 200,
      ok: true,
      body: JSON.stringify({
        model: 'llama3.1',
        message: {
          role: 'assistant',
          content: JSON.stringify([
            {
              category: 'deviation',
              title: 'Reverse flow through standby pump P-201B',
              detail: 'Check valve failure allows backflow from 25 barg header.',
              rationale: 'Parallel centrifugal pumps require reverse-flow check.',
            },
            {
              category: 'parking_lot_question',
              title: 'Confirm PSV-201 set pressure vs pump shutoff head',
              detail: 'Verify mechanical design pressure of suction/discharge piping.',
              rationale: 'Needed before crediting relief on blocked discharge.',
            },
            {
              category: 'equipment_hazard',
              title: 'Deadheading / mechanical seal overheating on P-201A',
              detail: 'Low-flow operation can flash hydrocarbon at seal faces.',
              rationale: 'Hydrocarbon service requires minimum-flow protection.',
            },
          ]),
        },
      }),
    });

    const res = await runAiTask(defaultAiConfig('ollama'), 'pha-prep', ctx, mockTransport);
    expect(res.suggestions).toHaveLength(3);
    expect(res.suggestions[0]).toMatchObject({
      kind: 'pha-prep-item',
      title: '[Deviation] Reverse flow through standby pump P-201B',
      fields: { category: 'deviation' },
    });
    expect(res.suggestions[1]).toMatchObject({
      kind: 'pha-prep-item',
      title: '[Parking Lot] Confirm PSV-201 set pressure vs pump shutoff head',
      fields: { category: 'parking_lot_question' },
    });
    expect(res.suggestions[2]).toMatchObject({
      kind: 'pha-prep-item',
      title: '[Equipment Hazard] Deadheading / mechanical seal overheating on P-201A',
      fields: { category: 'equipment_hazard' },
    });
  });

  test('scribe-assist cleans rough workshop shorthand into 1-click-apply hazop-scenario cards', async () => {
    const prompts = buildTaskPrompts('scribe-assist', {
      nodeName: 'Node 1: Feed Drum',
      deviationName: 'No flow',
      scribeNotes: 'FV-101 sticks closed -> P-101A deadheads -> seal leak/fire; FAL-101, PSV-101; rec: check min flow bypass',
    });
    expect(prompts.userPrompt).toContain('FV-101 sticks closed');
    expect(prompts.systemPrompt).toContain('1-click Apply');

    const mockTransport: AiTransport = async () => ({
      status: 200,
      ok: true,
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify([
                {
                  deviation: 'No flow',
                  cause: 'Flow control valve FV-101 fails closed during normal operation',
                  consequence: 'Feed pump P-101A deadheads, causing mechanical seal overheating, hydrocarbon release, and potential pool fire',
                  safeguards: ['Low flow alarm FAL-101 with operator intervention', 'Discharge pressure relief valve PSV-101'],
                  recommendations: ['Verify minimum-flow recirculation bypass sizing for P-101A'],
                },
              ]),
            },
          },
        ],
      }),
    });

    const res = await runAiTask(
      { ...defaultAiConfig('openai'), apiKey: 'sk-test' },
      'scribe-assist',
      {
        nodeName: 'Node 1: Feed Drum',
        scribeNotes: 'FV-101 sticks closed -> P-101A deadheads -> seal leak/fire',
      },
      mockTransport,
    );
    expect(res.suggestions).toHaveLength(1);
    expect(res.suggestions[0]).toMatchObject({
      kind: 'hazop-scenario',
      title: 'Flow control valve FV-101 fails closed during normal operation',
      fields: {
        deviation: 'No flow',
        cause: 'Flow control valve FV-101 fails closed during normal operation',
        consequence:
          'Feed pump P-101A deadheads, causing mechanical seal overheating, hydrocarbon release, and potential pool fire',
        safeguards: 'Low flow alarm FAL-101 with operator intervention; Discharge pressure relief valve PSV-101',
        recommendations: 'Verify minimum-flow recirculation bypass sizing for P-101A',
      },
    });
  });
});

