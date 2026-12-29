// Bring-Your-Own Local & API AI Assistant (offline-by-default, privacy-first).
// Pure logic (no React, no Tauri) with an injectable `AiTransport` so tests can mock
// HTTP calls and Wave 2 can plug in Tauri `api.aiRequest` to bypass WebView CORS.

import { linkedItems, type Entries, type Index } from './model';

export const AI_STORAGE_KEY = 'hazwright.ai.v1';

export type AiProviderId =
  | 'ollama'
  | 'lmstudio'
  | 'local-openai'
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'openrouter'
  | 'custom-openai';

export type AiProviderKind = 'local' | 'api';

export type AiProviderMeta = {
  id: AiProviderId;
  label: string;
  kind: AiProviderKind;
  defaultEndpoint: string;
  defaultModel: string;
  requiresApiKey: boolean;
  description: string;
};

export const AI_PROVIDERS: AiProviderMeta[] = [
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    kind: 'local',
    defaultEndpoint: 'http://localhost:11434/api/chat',
    defaultModel: 'llama3.1',
    requiresApiKey: false,
    description: 'Run open-weight models 100% locally on your machine via Ollama. No data leaves your computer.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    kind: 'local',
    defaultEndpoint: 'http://localhost:1234/v1/chat/completions',
    defaultModel: 'local-model',
    requiresApiKey: false,
    description: 'Connect to LM Studio local OpenAI-compatible server. Completely offline.',
  },
  {
    id: 'local-openai',
    label: 'Custom Local Server',
    kind: 'local',
    defaultEndpoint: 'http://localhost:8000/v1/chat/completions',
    defaultModel: 'default',
    requiresApiKey: false,
    description: 'Connect to vLLM, llama.cpp server, LocalAI, or any OpenAI-compatible local endpoint.',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    kind: 'api',
    defaultEndpoint: 'https://api.anthropic.com/v1/messages',
    defaultModel: 'claude-sonnet-4-20250514',
    requiresApiKey: true,
    description: 'Direct connection to Anthropic Messages API using your own API key.',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    kind: 'api',
    defaultEndpoint: 'https://api.openai.com/v1/chat/completions',
    defaultModel: 'gpt-4o-mini',
    requiresApiKey: true,
    description: 'Direct connection to OpenAI Chat Completions API using your own API key.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    kind: 'api',
    defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
    defaultModel: 'gemini-2.5-flash',
    requiresApiKey: true,
    description: 'Direct connection to Google Gemini API using your own API key.',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'api',
    defaultEndpoint: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'anthropic/claude-sonnet-4',
    requiresApiKey: true,
    description: 'Route requests to hundreds of models through OpenRouter using your own API key.',
  },
  {
    id: 'custom-openai',
    label: 'Custom API (OpenAI-Compatible)',
    kind: 'api',
    defaultEndpoint: 'https://api.example.com/v1/chat/completions',
    defaultModel: 'gpt-4o-mini',
    requiresApiKey: false,
    description: 'Enterprise gateway, Azure OpenAI proxy, or self-hosted OpenAI-compatible API.',
  },
];

export type AiConfig = {
  provider: AiProviderId;
  endpoint: string;
  model: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
  enabled: boolean;
};

export type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem?: (key: string) => void;
};

export function providerMeta(id: AiProviderId): AiProviderMeta {
  return AI_PROVIDERS.find((p) => p.id === id) ?? AI_PROVIDERS[0];
}

export function defaultAiConfig(provider: AiProviderId = 'ollama'): AiConfig {
  const meta = providerMeta(provider);
  return {
    provider: meta.id,
    endpoint: meta.defaultEndpoint,
    model: meta.defaultModel,
    apiKey: '',
    temperature: 0.2,
    maxTokens: 1600,
    enabled: false, // Offline by default!
  };
}

const VALID_PROVIDERS = new Set<AiProviderId>(AI_PROVIDERS.map((p) => p.id));

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadAiConfig(storage?: StorageLike): AiConfig {
  const store = storage ?? defaultStorage();
  if (!store) return defaultAiConfig('ollama');
  try {
    const raw = store.getItem(AI_STORAGE_KEY);
    if (!raw) return defaultAiConfig('ollama');
    const parsed = JSON.parse(raw) as Partial<AiConfig>;
    const provider: AiProviderId =
      typeof parsed.provider === 'string' && VALID_PROVIDERS.has(parsed.provider as AiProviderId)
        ? (parsed.provider as AiProviderId)
        : 'ollama';
    const base = defaultAiConfig(provider);
    return {
      provider,
      endpoint: typeof parsed.endpoint === 'string' && parsed.endpoint.trim() ? parsed.endpoint : base.endpoint,
      model: typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model : base.model,
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      temperature:
        typeof parsed.temperature === 'number' && Number.isFinite(parsed.temperature)
          ? Math.max(0, Math.min(2, parsed.temperature))
          : base.temperature,
      maxTokens:
        typeof parsed.maxTokens === 'number' && Number.isFinite(parsed.maxTokens) && parsed.maxTokens > 0
          ? Math.round(parsed.maxTokens)
          : base.maxTokens,
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : false,
    };
  } catch {
    return defaultAiConfig('ollama');
  }
}

export function saveAiConfig(config: AiConfig, storage?: StorageLike): AiConfig {
  const store = storage ?? defaultStorage();
  if (store) {
    try {
      store.setItem(AI_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage quota errors
    }
  }
  return config;
}

export function resetAiConfig(storage?: StorageLike): AiConfig {
  const store = storage ?? defaultStorage();
  if (store) {
    try {
      if (store.removeItem) store.removeItem(AI_STORAGE_KEY);
      else store.setItem(AI_STORAGE_KEY, '');
    } catch {
      // Ignore
    }
  }
  return defaultAiConfig('ollama');
}

/** Validates whether the configuration is ready to send a user-initiated request. */
export function validateAiConfig(config: AiConfig): string | null {
  const meta = providerMeta(config.provider);
  if (!config.endpoint.trim()) return 'Enter an endpoint URL for the selected provider.';
  if (!config.model.trim()) return 'Enter a model name.';
  if (meta.requiresApiKey && !config.apiKey.trim()) {
    return `${meta.label} requires an API key. It is stored only on this device.`;
  }
  return null;
}

// ---- Transport & Pure Request/Response Builders ----

export type AiHttpRequest = {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
};

export type AiHttpResponse = {
  status: number;
  ok: boolean;
  body: string;
};

/**
 * Injectable HTTP transport. Defaults to `fetchAiTransport` (`fetch`).
 * Wave 2 can pass a Tauri command wrapper (`api.aiRequest`) to bypass WebView CORS
 * when talking to local Ollama or Anthropic APIs.
 */
export type AiTransport = (request: AiHttpRequest, signal?: AbortSignal) => Promise<AiHttpResponse>;

export const fetchAiTransport: AiTransport = async (request, signal) => {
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

/** Pure request builder supporting Ollama, Anthropic, Gemini, and OpenAI-compatible APIs. */
export function buildAiRequest(config: AiConfig, systemPrompt: string, userPrompt: string): AiHttpRequest {
  const endpoint = config.endpoint.trim();
  const model = config.model.trim();
  const apiKey = config.apiKey.trim();

  if (config.provider === 'ollama') {
    return {
      url: endpoint,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        stream: false,
        options: {
          temperature: config.temperature,
          num_predict: config.maxTokens,
        },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    };
  }

  if (config.provider === 'anthropic') {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (apiKey) headers['x-api-key'] = apiKey;
    return {
      url: endpoint,
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        max_tokens: config.maxTokens,
        temperature: config.temperature,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
    };
  }

  if (config.provider === 'gemini') {
    const url = endpoint.includes('{model}')
      ? endpoint.replace('{model}', encodeURIComponent(model))
      : endpoint;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (apiKey) headers['x-goog-api-key'] = apiKey;
    return {
      url,
      method: 'POST',
      headers,
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig: {
          temperature: config.temperature,
          maxOutputTokens: config.maxTokens,
        },
      }),
    };
  }

  // OpenAI-compatible: openai, lmstudio, local-openai, openrouter, custom-openai
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  if (config.provider === 'openrouter') {
    headers['x-title'] = 'Hazwright PHA';
  }
  return {
    url: endpoint,
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      temperature: config.temperature,
      max_tokens: config.maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  };
}

export type ParsedAiResponse = {
  text: string;
  model?: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
};

/** Pure response parser extracting assistant text and usage from provider JSON. */
export function parseAiResponse(provider: AiProviderId, json: unknown): ParsedAiResponse {
  if (!json || typeof json !== 'object') {
    throw new Error('AI provider returned an empty or non-object JSON response.');
  }
  const obj = json as Record<string, unknown>;

  if (obj.error) {
    const err = obj.error;
    const msg =
      typeof err === 'string'
        ? err
        : typeof (err as Record<string, unknown>).message === 'string'
          ? String((err as Record<string, unknown>).message)
          : JSON.stringify(err);
    throw new Error(`Provider error: ${msg}`);
  }

  if (provider === 'ollama') {
    const message = obj.message as Record<string, unknown> | undefined;
    const text =
      typeof message?.content === 'string'
        ? message.content
        : typeof obj.response === 'string'
          ? obj.response
          : '';
    if (!text.trim()) throw new Error('Ollama returned an empty response.');
    return {
      text,
      model: typeof obj.model === 'string' ? obj.model : undefined,
      usage: {
        inputTokens: typeof obj.prompt_eval_count === 'number' ? obj.prompt_eval_count : undefined,
        outputTokens: typeof obj.eval_count === 'number' ? obj.eval_count : undefined,
      },
    };
  }

  if (provider === 'anthropic') {
    const blocks = Array.isArray(obj.content) ? obj.content : [];
    const text = blocks
      .map((b) => (b && typeof b === 'object' && typeof (b as Record<string, unknown>).text === 'string' ? String((b as Record<string, unknown>).text) : ''))
      .filter(Boolean)
      .join('\n');
    if (!text.trim()) throw new Error('Anthropic returned no text content.');
    const usage = obj.usage as Record<string, unknown> | undefined;
    return {
      text,
      model: typeof obj.model === 'string' ? obj.model : undefined,
      usage: usage
        ? {
            inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : undefined,
            outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : undefined,
          }
        : undefined,
    };
  }

  if (provider === 'gemini') {
    const candidates = Array.isArray(obj.candidates) ? obj.candidates : [];
    const first = candidates[0] as Record<string, unknown> | undefined;
    const content = first?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const text = parts
      .map((p) => (p && typeof p === 'object' && typeof (p as Record<string, unknown>).text === 'string' ? String((p as Record<string, unknown>).text) : ''))
      .filter(Boolean)
      .join('\n');
    if (!text.trim()) throw new Error('Gemini returned no candidate text.');
    const usage = obj.usageMetadata as Record<string, unknown> | undefined;
    return {
      text,
      model: typeof obj.modelVersion === 'string' ? obj.modelVersion : undefined,
      usage: usage
        ? {
            inputTokens: typeof usage.promptTokenCount === 'number' ? usage.promptTokenCount : undefined,
            outputTokens: typeof usage.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : undefined,
          }
        : undefined,
    };
  }

  // OpenAI-compatible
  const choices = Array.isArray(obj.choices) ? obj.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = first?.message as Record<string, unknown> | undefined;
  const text =
    typeof message?.content === 'string'
      ? message.content
      : typeof first?.text === 'string'
        ? first.text
        : '';
  if (!text.trim()) throw new Error('OpenAI-compatible provider returned an empty response.');
  const usage = obj.usage as Record<string, unknown> | undefined;
  return {
    text,
    model: typeof obj.model === 'string' ? obj.model : undefined,
    usage: usage
      ? {
          inputTokens: typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : undefined,
          outputTokens: typeof usage.completion_tokens === 'number' ? usage.completion_tokens : undefined,
        }
      : undefined,
  };
}

// ---- Structured PHA AI Tasks & Suggestion Extraction ----

export type AiTaskId =
  | 'suggest-hazop'
  | 'suggest-lopa'
  | 'audit-node'
  | 'pha-prep'
  | 'scribe-assist'
  | 'suggest-bowtie'
  | 'suggest-checklist'
  | 'draft-summary'
  | 'custom';

export type AiTaskMeta = {
  id: AiTaskId;
  label: string;
  description: string;
  needsTopic?: boolean;
  needsPidInput?: boolean;
  needsScribeNotes?: boolean;
  isCustom?: boolean;
};

export const AI_TASKS: AiTaskMeta[] = [
  {
    id: 'suggest-hazop',
    label: 'Suggest HAZOP Scenarios',
    description: 'Propose credible causes, consequences, safeguards, and recommendations for the current node/deviation.',
  },
  {
    id: 'pha-prep',
    label: 'PHA Prep — Deviations & P&ID Check',
    description: 'Suggest tailored deviations, Parking Lot pre-study questions, and likely equipment hazards from node intent and P&ID tags.',
    needsPidInput: true,
  },
  {
    id: 'scribe-assist',
    label: 'Live Scribe Assist — Clean Up Notes',
    description: 'Turn rough rapid-fire workshop shorthand into standardized Cause / Consequence / Safeguard / Recommendation cards ready for 1-click Apply.',
    needsScribeNotes: true,
  },
  {
    id: 'suggest-lopa',
    label: 'Suggest LOPA Initiating Event & IPLs',
    description: 'Propose initiating event frequency and independent protection layers (PFD/RRF) for the active cause.',
  },
  {
    id: 'audit-node',
    label: 'Audit Current Node',
    description: 'Review the current node for missed deviations, weak/non-independent safeguards, or quality gaps.',
  },
  {
    id: 'suggest-bowtie',
    label: 'Suggest Bowtie Barriers',
    description: 'Propose threats, preventive/mitigative barriers, and degradation factors for a top event.',
    needsTopic: true,
  },
  {
    id: 'suggest-checklist',
    label: 'Suggest Checklist Items',
    description: 'Generate targeted safety checklist questions for a specific equipment type, hazard, or standard.',
    needsTopic: true,
  },
  {
    id: 'draft-summary',
    label: 'Draft Executive / Node Summary',
    description: 'Draft a clear, engineering-grade narrative summary for the study report.',
  },
  {
    id: 'custom',
    label: 'Custom PHA Prompt',
    description: 'Ask any free-form process safety question with full visibility into the study context sent.',
    isCustom: true,
  },
];

export type AiTaskContext = {
  studyTitle?: string;
  nodeName?: string;
  nodeIntent?: string;
  deviationName?: string;
  causeText?: string;
  consequenceText?: string;
  existingSafeguards?: string[];
  existingRecommendations?: string[];
  nodeSummary?: string;
  /** P&ID drawing numbers or sheet references for PHA Prep. */
  drawings?: string;
  /** Equipment or instrument tags (e.g. P-101A/B, PSV-101, FV-102) for PHA Prep. */
  pidTags?: string;
  /** Rough rapid-fire workshop shorthand notes for Live Scribe Assist. */
  scribeNotes?: string;
  topic?: string;
  customPrompt?: string;
};

export type AiSuggestionKind =
  | 'hazop-scenario'
  | 'pha-prep-item'
  | 'lopa-layer'
  | 'audit-finding'
  | 'bowtie-element'
  | 'checklist-item'
  | 'summary-draft'
  | 'custom-note';

export type AiSuggestion = {
  id: string;
  kind: AiSuggestionKind;
  title: string;
  body: string;
  fields: Record<string, string>;
};

const SYSTEM_BASE =
  'You are an experienced process safety engineer assisting a PHA/HAZOP/LOPA facilitator. ' +
  'Be concise, technically accurate (IEC 61882 / IEC 61511 / CCPS conventions), and conservative. ' +
  'Never invent plant-specific tag numbers unless given in the context.';

/** Builds the exact system and user prompts sent to the AI provider (also shown in the UI preview). */
export function buildTaskPrompts(
  taskId: AiTaskId,
  context: AiTaskContext,
): { systemPrompt: string; userPrompt: string } {
  const ctxLines: string[] = [];
  if (context.studyTitle) ctxLines.push(`Study: ${context.studyTitle}`);
  if (context.nodeName) ctxLines.push(`Node: ${context.nodeName}`);
  if (context.nodeIntent) ctxLines.push(`Design Intent: ${context.nodeIntent}`);
  if (context.deviationName) ctxLines.push(`Deviation: ${context.deviationName}`);
  if (context.causeText) ctxLines.push(`Cause: ${context.causeText}`);
  if (context.consequenceText) ctxLines.push(`Consequence: ${context.consequenceText}`);
  if (context.existingSafeguards?.length) {
    ctxLines.push(`Existing Safeguards: ${context.existingSafeguards.join('; ')}`);
  }
  if (context.existingRecommendations?.length) {
    ctxLines.push(`Existing Recommendations: ${context.existingRecommendations.join('; ')}`);
  }
  if (context.nodeSummary) ctxLines.push(`Node Summary:\n${context.nodeSummary}`);
  if (context.drawings) ctxLines.push(`P&ID Drawings: ${context.drawings}`);
  if (context.pidTags) ctxLines.push(`P&ID Equipment / Instrument Tags: ${context.pidTags}`);
  if (context.topic) ctxLines.push(`Topic / Focus: ${context.topic}`);

  const ctxBlock = ctxLines.length > 0 ? ctxLines.join('\n') : '(No study context selected)';

  switch (taskId) {
    case 'suggest-hazop':
      return {
        systemPrompt: `${SYSTEM_BASE}\nReturn ONLY a JSON array of 2 to 4 objects with keys: "cause", "consequence", "safeguards" (string or string[]), "recommendations" (string or string[]). No markdown prose outside the JSON.`,
        userPrompt: `Suggest credible HAZOP scenarios for the following context:\n\n${ctxBlock}`,
      };
    case 'pha-prep':
      return {
        systemPrompt: `${SYSTEM_BASE}\nYou are preparing a facilitator before a HAZOP/PHA workshop. Return ONLY a JSON array of 5 to 9 objects covering tailored deviations, pre-study questions for the Parking Lot, and likely equipment hazards. Each object must have keys: "category" ("deviation" | "parking_lot_question" | "equipment_hazard"), "title", "detail", "rationale". No markdown prose outside the JSON.`,
        userPrompt: `Prepare tailored deviations, Parking Lot pre-study questions, and likely equipment hazards for this node and P&ID scope:\n\n${ctxBlock}`,
      };
    case 'scribe-assist':
      return {
        systemPrompt: `${SYSTEM_BASE}\nYou are a live PHA scribe assistant. Turn rough rapid-fire workshop shorthand into clean, standardized IEC 61882 HAZOP scenario cards ready for 1-click Apply. Preserve every plant tag mentioned by the scribe and do not invent tags. Return ONLY a JSON array of 1 to 5 objects with keys: "cause", "consequence", "safeguards" (string or string[]), "recommendations" (string or string[]), and optional "deviation". No markdown prose outside the JSON.`,
        userPrompt: `Clean up and standardize the following rough workshop shorthand notes into HAZOP Cause / Consequence / Safeguard / Recommendation cards.\n\nRough Workshop Notes:\n${context.scribeNotes?.trim() || '(No shorthand notes pasted yet)'}\n\nStudy Context:\n${ctxBlock}`,
      };
    case 'suggest-lopa':
      return {
        systemPrompt: `${SYSTEM_BASE}\nReturn ONLY a JSON array of objects describing the initiating event and candidate IPLs. Each object must have keys: "role" ("initiating_event" | "ipl" | "modifier"), "name", "value" (frequency per year or PFD as string, e.g. "0.1" or "0.01"), "rationale".`,
        userPrompt: `Suggest initiating event frequency and independent protection layers (IPLs) for:\n\n${ctxBlock}`,
      };
    case 'audit-node':
      return {
        systemPrompt: `${SYSTEM_BASE}\nReturn ONLY a JSON array of audit findings. Each object must have keys: "severity" ("high" | "medium" | "low"), "category" (e.g. "Missed Deviation", "Weak Safeguard", "Independence"), "finding", "recommendation".`,
        userPrompt: `Audit this HAZOP node for missed deviations, weak safeguards, or quality gaps:\n\n${ctxBlock}`,
      };
    case 'suggest-bowtie':
      return {
        systemPrompt: `${SYSTEM_BASE}\nReturn ONLY a JSON array of bowtie elements. Each object must have keys: "side" ("threat" | "preventive_barrier" | "mitigative_barrier" | "consequence" | "degradation_factor"), "title", "detail".`,
        userPrompt: `Suggest bowtie threats, preventive/mitigative barriers, and degradation factors for:\n\n${ctxBlock}`,
      };
    case 'suggest-checklist':
      return {
        systemPrompt: `${SYSTEM_BASE}\nReturn ONLY a JSON array of 5 to 8 checklist items. Each object must have keys: "question", "category", "reference" (standard or rationale).`,
        userPrompt: `Suggest engineering safety checklist items for:\n\n${ctxBlock}`,
      };
    case 'draft-summary':
      return {
        systemPrompt: `${SYSTEM_BASE}\nWrite a clear, structured engineering summary suitable for a PHA report executive summary or node description.`,
        userPrompt: `Draft a concise summary based on the following study context:\n\n${ctxBlock}`,
      };
    case 'custom':
      return {
        systemPrompt: SYSTEM_BASE,
        userPrompt: `${context.customPrompt?.trim() || 'Review the study context below and provide process safety insights.'}\n\nContext:\n${ctxBlock}`,
      };
  }
}

function asString(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) return val.map(asString).filter(Boolean).join('; ');
  return '';
}

function tryParseJsonArray(rawText: string): Record<string, unknown>[] | null {
  const candidates: string[] = [rawText.trim()];

  // Extract fenced ```json ... ``` or ``` ... ``` blocks
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(rawText)) !== null) {
    if (match[1]?.trim()) candidates.push(match[1].trim());
  }

  // Extract first [...] span
  const firstBracket = rawText.indexOf('[');
  const lastBracket = rawText.lastIndexOf(']');
  if (firstBracket >= 0 && lastBracket > firstBracket) {
    candidates.push(rawText.slice(firstBracket, lastBracket + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (Array.isArray(parsed)) {
        const objs = parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
        if (objs.length > 0) return objs;
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        for (const key of ['suggestions', 'items', 'scenarios', 'findings', 'layers', 'elements', 'cards', 'prep', 'deviations', 'questions', 'hazards']) {
          if (Array.isArray(obj[key])) {
            const objs = (obj[key] as unknown[]).filter(
              (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'),
            );
            if (objs.length > 0) return objs;
          }
        }
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

/** Extracts structured, reviewable suggestions from raw model output. Never throws. */
export function extractSuggestions(taskId: AiTaskId, rawText: string): AiSuggestion[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  if (taskId === 'draft-summary' || taskId === 'custom') {
    return [
      {
        id: `${taskId}_1`,
        kind: taskId === 'draft-summary' ? 'summary-draft' : 'custom-note',
        title: taskId === 'draft-summary' ? 'Draft Summary' : 'AI Response',
        body: trimmed,
        fields: { text: trimmed },
      },
    ];
  }

  const rows = tryParseJsonArray(trimmed);
  if (!rows) {
    return [
      {
        id: `${taskId}_fallback_1`,
        kind: 'custom-note',
        title: 'AI Response (Unstructured)',
        body: trimmed,
        fields: { text: trimmed },
      },
    ];
  }

  return rows.map((row, idx): AiSuggestion => {
    const id = `${taskId}_${idx + 1}`;
    switch (taskId) {
      case 'suggest-hazop':
      case 'scribe-assist': {
        const cause = asString(row.cause);
        const consequence = asString(row.consequence);
        const safeguards = asString(row.safeguards ?? row.safeguard);
        const recommendations = asString(row.recommendations ?? row.recommendation);
        const deviation = asString(row.deviation);
        const fields: Record<string, string> = {
          cause,
          consequence,
          safeguards,
          recommendations,
        };
        if (deviation) fields.deviation = deviation;
        return {
          id,
          kind: 'hazop-scenario',
          title: cause || (taskId === 'scribe-assist' ? `Cleaned Scenario ${idx + 1}` : `HAZOP Scenario ${idx + 1}`),
          body: [
            deviation && `Deviation: ${deviation}`,
            consequence && `Consequence: ${consequence}`,
            safeguards && `Safeguards: ${safeguards}`,
            recommendations && `Recommendations: ${recommendations}`,
          ]
            .filter(Boolean)
            .join('\n'),
          fields,
        };
      }
      case 'pha-prep': {
        const rawCat = asString(row.category ?? row.type).toLowerCase();
        const category = rawCat.includes('park') || rawCat.includes('question')
          ? 'parking_lot_question'
          : rawCat.includes('hazard') || rawCat.includes('equip')
            ? 'equipment_hazard'
            : 'deviation';
        const badge =
          category === 'parking_lot_question'
            ? 'Parking Lot'
            : category === 'equipment_hazard'
              ? 'Equipment Hazard'
              : 'Deviation';
        const title = asString(row.title ?? row.name ?? row.deviation ?? row.question) || `Prep Item ${idx + 1}`;
        const detail = asString(row.detail ?? row.description ?? row.hazard);
        const rationale = asString(row.rationale ?? row.notes ?? row.reference);
        return {
          id,
          kind: 'pha-prep-item',
          title: `[${badge}] ${title}`,
          body: [detail, rationale && `Rationale: ${rationale}`].filter(Boolean).join('\n'),
          fields: { category, title, detail, rationale },
        };
      }
      case 'suggest-lopa': {
        const role = asString(row.role) || 'ipl';
        const name = asString(row.name) || `Layer ${idx + 1}`;
        const value = asString(row.value ?? row.pfd ?? row.frequency);
        const rationale = asString(row.rationale ?? row.notes);
        return {
          id,
          kind: 'lopa-layer',
          title: `${role === 'initiating_event' ? 'Initiating Event' : role === 'modifier' ? 'Modifier' : 'IPL'}: ${name}`,
          body: [value && `Value: ${value}`, rationale].filter(Boolean).join(' — '),
          fields: { role, name, value, rationale },
        };
      }
      case 'audit-node': {
        const severity = asString(row.severity) || 'medium';
        const category = asString(row.category) || 'Quality Gap';
        const finding = asString(row.finding);
        const recommendation = asString(row.recommendation);
        return {
          id,
          kind: 'audit-finding',
          title: `[${severity.toUpperCase()}] ${category}`,
          body: [finding, recommendation && `Recommendation: ${recommendation}`].filter(Boolean).join('\n'),
          fields: { severity, category, finding, recommendation },
        };
      }
      case 'suggest-bowtie': {
        const side = asString(row.side) || 'preventive_barrier';
        const title = asString(row.title ?? row.name) || `Bowtie Element ${idx + 1}`;
        const detail = asString(row.detail ?? row.description);
        return {
          id,
          kind: 'bowtie-element',
          title: `${side.replace(/_/g, ' ')}: ${title}`,
          body: detail,
          fields: { side, title, detail },
        };
      }
      case 'suggest-checklist': {
        const question = asString(row.question ?? row.text) || `Checklist Item ${idx + 1}`;
        const category = asString(row.category) || 'General';
        const reference = asString(row.reference ?? row.rationale);
        return {
          id,
          kind: 'checklist-item',
          title: question,
          body: [category && `Category: ${category}`, reference && `Ref: ${reference}`].filter(Boolean).join(' · '),
          fields: { question, category, reference },
        };
      }
    }
  });
}

/** Extracts an explicit, inspectable `AiTaskContext` from the current study entries. */
export function buildContextFromEntries(
  entries: Entries,
  index: Index,
  focus?: { studyTitle?: string; nodeId?: string; deviationId?: string; causeId?: string },
): AiTaskContext {
  const ctx: AiTaskContext = {};
  if (focus?.studyTitle) ctx.studyTitle = focus.studyTitle;

  const cause = focus?.causeId ? entries.get(focus.causeId) : undefined;
  const deviation =
    (focus?.deviationId ? entries.get(focus.deviationId) : undefined) ??
    (cause?.parent ? entries.get(cause.parent) : undefined);
  const node =
    (focus?.nodeId ? entries.get(focus.nodeId) : undefined) ??
    (deviation?.parent ? entries.get(deviation.parent) : undefined) ??
    index.nodes[0];

  if (node) {
    ctx.nodeName = node.text;
    if (node.detail) ctx.nodeIntent = node.detail;
    const drawingParts: string[] = [];
    const tagParts: string[] = [];
    for (const [k, v] of Object.entries(node.values)) {
      const val = v.trim();
      if (!val) continue;
      if (/drawing|dwg|p&?id/i.test(k)) drawingParts.push(val);
      else if (/tag|equip|asset|line/i.test(k)) tagParts.push(val);
    }
    if (drawingParts.length) ctx.drawings = drawingParts.join(', ');
    if (tagParts.length) ctx.pidTags = tagParts.join(', ');

    const devs = index.childrenOf(node.id).filter((e) => e.kind === 'deviation');
    if (devs.length > 0) {
      const summaryLines = devs.slice(0, 12).map((d) => {
        const causes = index.childrenOf(d.id).filter((c) => c.kind === 'scenario');
        return `- ${d.text} (${causes.length} ${causes.length === 1 ? 'cause' : 'causes'})`;
      });
      ctx.nodeSummary = summaryLines.join('\n');
    }
  }

  if (deviation) {
    ctx.deviationName = deviation.text;
  }

  if (cause) {
    ctx.causeText = cause.text;
    if (cause.detail) ctx.consequenceText = cause.detail;
    ctx.existingSafeguards = linkedItems(entries, index, cause.id, 'safeguard').map((x) => x.item.text);
    ctx.existingRecommendations = linkedItems(entries, index, cause.id, 'recommendation').map((x) => x.item.text);
  }

  return ctx;
}

export type AiTaskResult = {
  rawText: string;
  suggestions: AiSuggestion[];
  model?: string;
  usage?: ParsedAiResponse['usage'];
};

/** Executes a user-initiated AI task through the configured provider and transport. */
export async function runAiTask(
  config: AiConfig,
  taskId: AiTaskId,
  context: AiTaskContext,
  transport: AiTransport = fetchAiTransport,
  signal?: AbortSignal,
): Promise<AiTaskResult> {
  const validationError = validateAiConfig(config);
  if (validationError) throw new Error(validationError);

  const { systemPrompt, userPrompt } = buildTaskPrompts(taskId, context);
  const req = buildAiRequest(config, systemPrompt, userPrompt);
  const res = await transport(req, signal);

  let json: unknown;
  try {
    json = JSON.parse(res.body);
  } catch {
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.body.slice(0, 200) || 'Request failed'}`);
    }
    throw new Error('AI provider returned non-JSON response.');
  }

  if (!res.ok) {
    // Try parseAiResponse to surface structured provider error messages if present
    try {
      parseAiResponse(config.provider, json);
    } catch (err) {
      throw new Error(`HTTP ${res.status}: ${err instanceof Error ? err.message : String(err)}`);
    }
    throw new Error(`HTTP ${res.status}: Request failed.`);
  }

  const parsed = parseAiResponse(config.provider, json);
  const suggestions = extractSuggestions(taskId, parsed.text);
  return {
    rawText: parsed.text,
    suggestions,
    model: parsed.model,
    usage: parsed.usage,
  };
}

/** Sends a minimal ping prompt to verify endpoint connectivity and credentials. */
export async function testAiConnection(
  config: AiConfig,
  transport: AiTransport = fetchAiTransport,
  signal?: AbortSignal,
): Promise<{ ok: true; reply: string; model?: string }> {
  const validationError = validateAiConfig(config);
  if (validationError) throw new Error(validationError);

  const req = buildAiRequest(
    { ...config, maxTokens: Math.min(config.maxTokens, 64) },
    'You are a connectivity test endpoint.',
    'Reply with exactly: OK',
  );
  const res = await transport(req, signal);
  let json: unknown;
  try {
    json = JSON.parse(res.body);
  } catch {
    throw new Error(`HTTP ${res.status}: ${res.body.slice(0, 160) || 'Non-JSON response'}`);
  }
  if (!res.ok) {
    try {
      parseAiResponse(config.provider, json);
    } catch (err) {
      throw new Error(`HTTP ${res.status}: ${err instanceof Error ? err.message : String(err)}`);
    }
    throw new Error(`HTTP ${res.status}: Connection test failed.`);
  }
  const parsed = parseAiResponse(config.provider, json);
  return { ok: true, reply: parsed.text.trim(), model: parsed.model };
}
