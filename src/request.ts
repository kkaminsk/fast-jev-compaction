import type { CompactOptions, JevAnswer, JevQuestions, JevResponse, JevState, Provider } from './types.js';

export const SYSTEM_ONE_URL = 'https://api.typesafe.ai/v1/systemone';
export const DEFAULT_MODEL = 'jev-latest';

const SYSTEM_ONE_HOSTNAME = new URL(SYSTEM_ONE_URL).hostname;
const AZURE_DECISION_PATH = '/providers/microsoft/v1/systemone';
const AZURE_ENDPOINT_FORMS =
  'https://<resource>/, https://<resource>/api/projects/<project>, or https://<resource>/providers/microsoft/v1/systemone';

export interface JevRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

export function resolveProvider(value?: string): Provider {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return 'typesafe';
  if (normalized === 'typesafe' || normalized === 'azure') return normalized;
  throw new Error(`unsupported provider "${value}" (use typesafe or azure)`);
}

export function resolveAzureUrl(endpoint?: string): string {
  if (!endpoint) throw new Error('Foundry endpoint is not configured');
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error(`Invalid Foundry endpoint; expected ${AZURE_ENDPOINT_FORMS}`);
  }
  const isSystemOneHost = url.hostname.replace(/\.+$/, '') === SYSTEM_ONE_HOSTNAME;
  if (url.protocol !== 'https:' || url.search || url.hash || isSystemOneHost) {
    throw new Error(`Invalid Foundry endpoint; expected ${AZURE_ENDPOINT_FORMS}`);
  }

  const path = url.pathname.replace(/\/+$/, '');
  if (path === AZURE_DECISION_PATH) return `${url.origin}${AZURE_DECISION_PATH}`;
  if (/^\/api\/projects\/[^/]+$/.test(path) || path === '') {
    return `${url.origin}${AZURE_DECISION_PATH}`;
  }
  throw new Error(`Invalid Foundry endpoint; expected ${AZURE_ENDPOINT_FORMS}`);
}

export function validateProviderConfig(params: {
  provider: Provider;
  apiKey?: string;
  endpoint?: string;
  model?: string;
}): void {
  if (!params.apiKey) {
    throw new Error(
      params.provider === 'azure'
        ? 'AZURE_API_KEY is not configured'
        : 'TYPESAFE_API_KEY is not configured',
    );
  }
  if (params.provider === 'typesafe') return;
  if (!params.endpoint) throw new Error('Foundry endpoint is not configured');
  resolveAzureUrl(params.endpoint);
  if (!params.model || params.model === DEFAULT_MODEL) {
    throw new Error('Foundry deployment name is not configured');
  }
}

/** Live check 2026-12-09: on dense text `estimateTokens` runs ~31 % under the
 * Foundry count, and the deployment rejects anything over 32,767 tokens. */
const AZURE_MAX_REQUEST_TOKENS = 20_000;
const AZURE_MAX_STATE_TOKENS = 16_000;

export function providerLimits<T extends CompactOptions>(provider: Provider, options: T): T {
  if (provider === 'typesafe') return options;
  const maxRequestTokens = Number.isFinite(options.maxRequestTokens)
    ? options.maxRequestTokens!
    : 30_000;
  const maxStateTokens = Number.isFinite(options.maxStateTokens) ? options.maxStateTokens! : 25_000;
  return {
    ...options,
    maxRequestTokens: Math.min(maxRequestTokens, AZURE_MAX_REQUEST_TOKENS),
    maxStateTokens: Math.min(maxStateTokens, AZURE_MAX_STATE_TOKENS),
  };
}

/** The HTTP request for one Jev call, for any fetch-like transport. */
export function buildJevRequest(
  params: {
    apiKey: string;
    provider?: Provider;
    model?: string;
    baseUrl?: string;
  },
  state: JevState,
  questions: JevQuestions,
): JevRequest {
  const provider = params.provider ?? 'typesafe';
  return {
    url: provider === 'azure' ? resolveAzureUrl(params.baseUrl) : params.baseUrl ?? SYSTEM_ONE_URL,
    method: 'POST',
    headers:
      provider === 'azure'
        ? {
            'api-key': params.apiKey,
            'content-type': 'application/json',
          }
        : {
            authorization: `Bearer ${params.apiKey}`,
            'content-type': 'application/json',
          },
    body: JSON.stringify({
      model: params.model ?? (provider === 'typesafe' ? DEFAULT_MODEL : undefined),
      state,
      questions,
    }),
  };
}

/** Validates a Jev response body; throws on anything but an `answers` object. */
export function parseJevResponse(
  status: number,
  ok: boolean,
  text: string,
  provider: Provider = 'typesafe',
): JevResponse {
  if (!ok) {
    const hint =
      provider === 'azure' && (status === 401 || status === 403)
        ? '; check the Foundry key; key authentication may be disabled on this resource'
        : '';
    const request = provider === 'azure' ? 'Azure decision request' : 'Jev request';
    throw new Error(`${request} failed (${status}): ${text.slice(0, 200)}${hint}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Jev returned malformed JSON');
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    !('answers' in parsed) ||
    parsed.answers === null ||
    typeof parsed.answers !== 'object'
  ) {
    throw new Error('Jev response is missing answers');
  }
  return parsed as JevResponse;
}

/** The `noul` probability of one answer; throws when it is not there. */
export function noulAnswer(
  answers: Record<string, JevAnswer>,
  name: string,
): number {
  const answer = answers[name];
  if (
    !answer ||
    !('noul' in answer) ||
    typeof answer.noul !== 'number' ||
    !Number.isFinite(answer.noul)
  ) {
    throw new Error(`Invalid Jev answer for ${name}`);
  }
  return answer.noul;
}
