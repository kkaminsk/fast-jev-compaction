## Context

See `proposal.md` for motivation and `specs/decision-provider/spec.md` for the required behavior. The relevant current state:

- `buildJevRequest` (`src/request.ts`) builds every request: URL `params.baseUrl ?? SYSTEM_ONE_URL`, header `authorization: Bearer <key>`, body `{ model, state, questions }`. `parseJevResponse` turns a failed status into `Jev request failed (<status>): <first 200 chars of body>`.
- Two callers use it: `JevClient.ask` (`src/client.ts`, global `fetch`) and `jevAsker` in the hook (`hooks/fast-jev.ts`, `$.http.fetch`). The hook passes no `baseUrl`, so the plugin can only reach TypeSafe.
- `compact()` depends only on the `JevAsker` interface. Request sizing comes from `maxStateTokens` and `maxRequestTokens`; `estimateTokens` (`src/state.ts`) is a character-class heuristic, not a tokenizer. Batches are sent concurrently (`Promise.all`).
- `register` calls `resolveHookConfig(options)` **outside** any `try` (`hooks/fast-jev.ts:260`); anything that throws there stops the plugin from loading. The `session.compact` handler already wraps its work in `try` and falls back with `next(event)`.
- The hook fills in `model: 'jev-latest'` itself, and `plugin.json` also declares it as the default, so "unset" and "set to `jev-latest`" look the same.
- `dist/` is committed and `check:dist` fails when it differs from a fresh build. `check:version` compares only `package.json` and `plugin.json`, and `marketplace.json` still says `0.3.0` against `0.3.1`; `fix-plugin-hook-load` task 4.3 fixes both.

Microsoft Foundry, per Microsoft Learn:

- Decision API: `POST <resource endpoint>/providers/microsoft/v1/systemone`; body `{ model, state, questions }` where `model` is the deployment name; response `{ model, answers, usage }` with `answers.<name>.noul`; auth `api-key: <key>` or `Authorization: Bearer <Entra ID token>`.
- The portal's Home page shows the **project** endpoint, `https://<resource>.services.ai.azure.com/api/projects/<project>`. Microsoft's own quickstarts tell readers to remove `/api/projects/<project>` to get the resource endpoint.
- `Microsoft-Decision-1` has a 32,768-token context window. No figure is published for `1.1`.
- `Microsoft-Decision-1.1` subscription quota starts at 2.16M TPM (Tier 1), but a deployment's own limit depends on the capacity it is given. The example deploy command uses `--sku-capacity 1`.

## Goals / Non-Goals

**Goals:**
- One place decides URL, headers, limits and error text per provider, shared by the library client and the hook.
- Zero behavior change when `provider` is unset.
- No setting can stop the plugin from loading, and no key can reach the other provider's endpoint.
- Configuration mistakes fail before any network call, with a message that names what is wrong.
- The documented API is confirmed with a live request before code is written.
- No new runtime dependencies.

**Non-Goals:**
- Entra ID token acquisition or refresh.
- A general provider registry; two fixed providers are enough.
- Changing question wording, thresholds or batching for the Foundry model.
- Retry, backoff or a concurrency limit on `429`.
- A configurable TypeSafe URL in the plugin (the library keeps its existing `baseUrl`).

## Decisions

### Decision 1 — A `provider` field on the request builder, not a second builder
Add `provider` to `buildJevRequest`'s params and branch inside it for URL and headers; body and response parsing stay shared. Export `Provider`, `resolveProvider`, `resolveAzureUrl`, `validateProviderConfig` and `providerLimits` from `src/request.ts`.
- *Why:* both callers already go through `buildJevRequest`, so one branch covers the library and the hook.
- *Alternative — a separate `AzureDecisionClient` class.* Rejected: the hook does not use `JevClient`, so it would duplicate the logic.
- *Alternative — let callers pass arbitrary headers.* Rejected: it pushes the `api-key` detail onto every user and makes it easy to send both headers.

### Decision 2 — Provider values are checked when compaction runs, never at load
`resolveProvider(value)` trims and lowercases; `undefined` or empty gives `typesafe`; anything other than `typesafe`/`azure` throws `unsupported provider "<value>" (use typesafe or azure)`. In the hook, `resolveHookConfig` only copies the raw option strings and never throws; `resolveProvider` and `validateProviderConfig` run inside the `session.compact` handler's existing `try`, so every configuration error takes the existing fallback path.
- *Why:* `resolveHookConfig` runs in `register`, outside any `try`; throwing there makes the plugin fail to load, which breaks the `plugin-hook-loading` behavior this repository just fixed.
- *Alternative — wrap `register`'s body in `try`.* Rejected: a plugin that loads but has no working configuration should still register its hooks so that it can fall back and explain the problem on every compaction.

### Decision 3 — Azure URL rules: three accepted forms, everything else rejected
`resolveAzureUrl(endpoint)`:
1. Parse with `URL`; throw if it fails to parse, is not `https`, or has a query or fragment.
2. Reject the TypeSafe host, including case and trailing-dot variants, regardless of path.
3. Remove trailing slashes from the path.
4. If the path is exactly `/providers/microsoft/v1/systemone`, use it.
5. Otherwise, if the path is `/api/projects/<one segment>`, drop it.
6. If the path is now empty, append `/providers/microsoft/v1/systemone`; otherwise throw an error listing the three accepted forms.

The TypeSafe host is rejected explicitly; other hosts are not checked, so custom subdomains and private endpoints work.
- *Why:* the portal shows the project endpoint, so that is what most people will paste. The explicit host check prevents root, project and Azure-path URLs from routing an Azure key to TypeSafe, while matching the **full** decision path rejects unrelated services' paths.
- *Alternative — append the decision path to whatever is given.* Rejected: a project endpoint would produce an undocumented URL and a confusing 404.
- *Alternative — allow-list Azure host names.* Rejected: custom subdomains and private endpoints would break; the targeted TypeSafe denial and path check prevent the cross-provider case without that restriction.

### Decision 4 — Separate plugin options per provider; no cross-provider key fallback
Plugin options: `provider`, `azureEndpoint` and `azureApiKey` (sensitive) are new; `apiKey` keeps its current title and stays TypeSafe-only. The hook's key lookup is per provider: Azure reads `azureApiKey`, then `$.env.get('AZURE_API_KEY')`, then the settings `env` block; TypeSafe keeps its current order with `apiKey` and `TYPESAFE_API_KEY`. For TypeSafe the plugin always uses the fixed System One URL, as it does today. In the library, `apiKey` and `baseUrl` stay generic because the caller passes them together with `provider` in the same call; only the environment fallback is per provider.
- *Why:* a single shared `apiKey` option holds whatever key the user saved first. Switching `provider` would then send a TypeSafe key to Azure. Separate options make that impossible, and a plugin-level `baseUrl` for TypeSafe would add a new way to send the TypeSafe key to an arbitrary or plain-`http` host.
- `AZURE_API_KEY` is the variable name the Microsoft guide uses.
- *Alternative — one `apiKey` and one `baseUrl` option for both.* Rejected for the reasons above.

### Decision 5 — Model defaults in code; `jev-latest` means "not set" for Azure
Remove `"default": "jev-latest"` from the `model` option in `plugin.json`, and stop the hook filling it in. `buildJevRequest` already applies `DEFAULT_MODEL` for TypeSafe. `validateProviderConfig` treats a missing `model`, or `model === 'jev-latest'`, as "Foundry deployment name is not configured" for `azure`.
- *Why:* earlier installs may have `jev-latest` saved in their plugin options. Without this rule, switching to Azure would send `jev-latest` as a deployment name and get an unexplained `422`.
- *Trade-off:* a Foundry deployment actually named `jev-latest` cannot be used. That is unlikely, and the error says what to do.

### Decision 6 — Validation order and messages
`validateProviderConfig({ provider, apiKey, endpoint, model })` checks in this order and throws on the first failure: key (`AZURE_API_KEY is not configured` or `TYPESAFE_API_KEY is not configured` — the TypeSafe text is unchanged); then, for `azure`, endpoint missing, endpoint form (Decision 3), model (Decision 5). It runs before every request batch in `JevClient.ask` and once per compaction in the hook's `compactSession`, before any fetch.

### Decision 7 — Azure request size limit by clamping
`providerLimits(provider, options)` returns options with `maxRequestTokens = min(value, 24_000)` and `maxStateTokens = min(value, 20_000)` for `azure` (using the library defaults when unset), and the options unchanged for `typesafe`. `compactMessages` and the hook's `compactSession` apply it before calling `compact`. Callers who use `compact()` directly with their own asker apply it themselves; the README says so.
- *Why:* the only published context window for a Microsoft decision model is 32,768 tokens, and `estimateTokens` is a heuristic. 24,000 leaves about 27 % for estimation error. Clamping, rather than changing defaults, also covers values saved by earlier installs (`30000`/`25000` in `plugin.json`), which the hook cannot tell apart from deliberate settings.
- *Alternative — provider-specific defaults only.* Rejected: saved values from earlier installs would still overflow.
- *Trade-off:* if `1.1`'s window is larger, users cannot exceed the clamp until it is raised. Task 1 checks the actual window and token counts before this number is relied on.

### Decision 8 — Provider-named error text
`parseJevResponse` takes an optional provider. For `azure`, a failed status gives `Azure decision request failed (<status>): <first 200 chars of body>`; for `401` and `403` it adds `check the Foundry key; key authentication may be disabled on this resource`. TypeSafe text is unchanged. Neither ever includes the request headers, so the key cannot appear.

### Decision 9 — Keep the `Jev*` names
`JevClient`, `JevAsker` and `buildJevRequest` stay. Renaming would break the public API for a cosmetic gain.

### Decision 10 — Confirm the API live before writing code
The first task group sends one real request using our question names and wording and a state near the 20,000-token cap, to both the resource and project endpoint forms, and records the status, the `noul` response shape, `usage.input_tokens` against our estimate, and the deployment's TPM limit. If the results contradict the documentation or the 24,000 clamp, this change is revised before implementation continues.
- *Why:* everything above rests on one Microsoft Learn page. A single request is the cheapest way to find out if it is wrong, and doing it last would put all the work at risk.

### Decision 11 — Version `0.4.0`
Bump `package.json`, `package-lock.json`, `plugin.json` and `marketplace.json`, and rebuild the committed `dist/`. The check that keeps `marketplace.json` in step belongs to `fix-plugin-hook-load` (task 4.3), where the requirement it enforces lives; this change relies on it rather than adding it a second time.

## Risks / Trade-offs

- **[Deployment rate limits]** A deployment's tokens-per-minute limit depends on the capacity it is given, and a compaction sends several requests of up to 24,000 tokens at once. At low capacity, compactions would fail with `429` and fall back every time. → The README tells users to give the deployment a limit well above `maxRequestTokens` × the request count shown in the toast, and task 1 records the actual limit. A concurrency limit or retry is left to a later change.
- **[Decision quality]** The Foundry model may score the same questions differently from Jev, so the `0.5` threshold could over- or under-prune. → README says to compare a few real compactions; `keepThreshold` and `minReductionRatio` are configurable, and the per-call `decisions:` log shows both probabilities.
- **[Key authentication disabled]** Many organisations turn off API keys on Azure AI resources; they cannot use this until Entra ID support exists. → Stated in the proposal and README, and the `401`/`403` error says so.
- **[Smaller requests cost more requests]** The clamp means a long history needs more batches than with TypeSafe, and the full state is repeated in each. → Accepted; it is the price of fitting the window.
- **[Undocumented API details]** Limits on question names, question counts or request size beyond the window are not documented. → Task 1 uses our real names and a full-size request; anything found is fixed in this change before implementation.

## Migration Plan

No migration for existing users: with `provider` unset nothing changes. Azure users set `provider`, `azureEndpoint`, `model` and `azureApiKey` (or `AZURE_API_KEY`). Rollback is reverting the change and rebuilding `dist/`; no stored state is involved.

## Live check

2026-12-06 — **Not run; maintainer Azure resource unavailable.** No Microsoft-Decision-1.1 deployment details were supplied, and `AZURE_API_KEY`, `AZURE_ENDPOINT`, `AZURE_DEPLOYMENT` and `AZURE_MODEL` are not set in this environment. Deployment type, capacity and TPM limit; resource- and project-endpoint status and `noul` response shapes; and `usage.input_tokens` versus the estimate therefore remain unverified. There are no live results to compare with the specification, so the documented API and the 24,000/20,000 clamps remain unchanged with their risks open.
