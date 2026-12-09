import {
  buildJevRequest,
  parseJevResponse,
  resolveProvider,
  validateProviderConfig,
} from './request.js';
import type { JevAsker, JevQuestions, JevResponse, JevState, Provider } from './types.js';

export interface JevClientOptions {
  /** `typesafe` by default; values are trimmed and case-insensitive. */
  provider?: string;
  /** Defaults to `AZURE_API_KEY` or `TYPESAFE_API_KEY`, according to the provider. */
  apiKey?: string;
  /** TypeSafe model name, or required Foundry deployment name for Azure. */
  model?: string;
  /** TypeSafe System One endpoint, or a Foundry resource, project or decision endpoint. */
  baseUrl?: string;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/** Asks Jev over HTTP with the global `fetch` (or an injected one). */
export class JevClient implements JevAsker {
  private readonly provider: Provider;
  private readonly apiKey: string;
  private readonly model: string | undefined;
  private readonly baseUrl: string | undefined;
  private readonly fetcher: typeof fetch;

  constructor(options: JevClientOptions = {}) {
    this.provider = resolveProvider(options.provider);
    this.apiKey =
      options.apiKey ??
      (this.provider === 'azure' ? process.env.AZURE_API_KEY : process.env.TYPESAFE_API_KEY) ??
      '';
    this.model = options.model;
    this.baseUrl = options.baseUrl;
    this.fetcher = options.fetch ?? fetch;
  }

  async ask(state: JevState, questions: JevQuestions): Promise<JevResponse> {
    validateProviderConfig({
      provider: this.provider,
      apiKey: this.apiKey,
      endpoint: this.baseUrl,
      model: this.model,
    });
    const request = buildJevRequest(
      {
        provider: this.provider,
        apiKey: this.apiKey,
        model: this.model,
        baseUrl: this.baseUrl,
      },
      state,
      questions,
    );
    const response = await this.fetcher(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
    });
    return parseJevResponse(response.status, response.ok, await response.text(), this.provider);
  }
}
