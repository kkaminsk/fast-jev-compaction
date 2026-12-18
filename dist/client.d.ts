import type { JevAsker, JevQuestions, JevResponse, JevState } from './types.js';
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
export declare class JevClient implements JevAsker {
    private readonly provider;
    private readonly apiKey;
    private readonly model;
    private readonly baseUrl;
    private readonly fetcher;
    constructor(options?: JevClientOptions);
    ask(state: JevState, questions: JevQuestions): Promise<JevResponse>;
}
//# sourceMappingURL=client.d.ts.map