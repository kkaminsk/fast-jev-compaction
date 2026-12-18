import { buildJevRequest, parseJevResponse, resolveProvider, validateProviderConfig, } from './request.js';
/** Asks Jev over HTTP with the global `fetch` (or an injected one). */
export class JevClient {
    provider;
    apiKey;
    model;
    baseUrl;
    fetcher;
    constructor(options = {}) {
        this.provider = resolveProvider(options.provider);
        this.apiKey =
            options.apiKey ??
                (this.provider === 'azure' ? process.env.AZURE_API_KEY : process.env.TYPESAFE_API_KEY) ??
                '';
        this.model = options.model;
        this.baseUrl = options.baseUrl;
        this.fetcher = options.fetch ?? fetch;
    }
    async ask(state, questions) {
        validateProviderConfig({
            provider: this.provider,
            apiKey: this.apiKey,
            endpoint: this.baseUrl,
            model: this.model,
        });
        const request = buildJevRequest({
            provider: this.provider,
            apiKey: this.apiKey,
            model: this.model,
            baseUrl: this.baseUrl,
        }, state, questions);
        const response = await this.fetcher(request.url, {
            method: request.method,
            headers: request.headers,
            body: request.body,
        });
        return parseJevResponse(response.status, response.ok, await response.text(), this.provider);
    }
}
//# sourceMappingURL=client.js.map