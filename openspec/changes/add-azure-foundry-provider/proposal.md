## Why

The compactor can only call TypeSafe's hosted Jev endpoint, so it cannot be used by teams that want to run it on their own Azure subscription and billing, or that have an Azure agreement but no TypeSafe account. Microsoft Foundry now offers a decision model (`Microsoft-Decision-1.1`) whose API takes the same `{ model, state, questions }` request and returns the same `answers.<name>.noul` response the compactor already uses, so supporting it needs a different endpoint, auth header, configuration and request-size limit, not new compaction logic.

This change uses Foundry API keys only. Organisations that turn off key authentication on their Foundry resources cannot use it until Microsoft Entra ID support is added in a later change. Requests go to the user's Foundry resource; where they are processed depends on its deployment type (`GlobalStandard` can process in any Azure region, `DataZoneStandard` stays in one data zone).

## What Changes

- Add a `provider` setting, `typesafe` (default, today's behavior) or `azure` (Microsoft Foundry), to the library and the Claude Code plugin. The value is read without regard to case or surrounding spaces. An invalid value never stops the plugin from loading; it makes compaction fall back to Claude Code's built-in summary with a message.
- With `azure`, send the key in an `api-key` header and send requests to the Foundry decision endpoint, `<resource endpoint>/providers/microsoft/v1/systemone`. The endpoint may be given as the resource endpoint, the project endpoint the Foundry portal shows (its `/api/projects/<name>` part is removed), or the full decision URL. Anything else, and anything not `https`, is a configuration error.
- Keep the two providers' credentials apart in the plugin: a new sensitive `azureApiKey` option and a new `azureEndpoint` option are used only by `azure`; the existing `apiKey` option stays TypeSafe-only. The library takes the key from `apiKey`, then from `AZURE_API_KEY` or `TYPESAFE_API_KEY` depending on the provider, with no fallback from one to the other. The plugin's TypeSafe endpoint stays fixed, as it is today.
- With `azure`, `model` is the Foundry deployment name and must be set. `jev-latest` — the TypeSafe default, possibly saved by an earlier install — is treated as not set. The `model` default moves out of `plugin.json` into code, for `typesafe` only.
- With `azure`, cap the request budget at 24,000 estimated tokens and the state budget at 20,000, so requests fit a 32,768-token context window with margin for estimation error, whatever larger values are configured.
- Name the provider in Azure error messages, and point to key authentication on `401`/`403`.
- Before any code is written, confirm the API with one live request to a real deployment, and revise this change if it disagrees with the documentation.
- Document Foundry setup, including deployment capacity, in the README and `hooks/README.md`; bump the version to `0.4.0` in every file that declares it, including `.claude-plugin/marketplace.json`.

No breaking changes: with no `provider` set, requests, defaults and error messages are identical to `0.3.1`.

Out of scope: Microsoft Entra ID authentication, image inputs (`assets`), `Microsoft-Decision-1` (the evaluation-judge model), Jev served through Azure Databricks, and retrying on `429`.

## Capabilities

### New Capabilities
- `decision-provider`: Which decision-model service the compactor calls, and how it addresses, authenticates to and sizes requests for that service — provider selection, endpoint, auth header, credentials, model name, request limits, errors and plugin fallback.

### Modified Capabilities
<!-- None. plugin-hook-loading exists only in the unarchived fix-plugin-hook-load change, not in openspec/specs/. That change now owns the marketplace.json version check (its task 4.3); this change depends on it. -->

## Impact

- **Code:** `src/request.ts` (provider, URL, headers, error text), `src/client.ts` (provider, key lookup, validation), `src/messages.ts` (request limits), `src/types.ts` (provider type), `src/index.ts` (exports), `hooks/fast-jev.ts` (options, key lookup, validation moved into the compaction handler).
- **Plugin manifest:** `.claude-plugin/plugin.json` gains `provider`, `azureEndpoint` and `azureApiKey`, and loses the `model` default; both it and `.claude-plugin/marketplace.json` move to `0.4.0`.
- **Depends on:** `fix-plugin-hook-load` task 4.3 (version check covering `marketplace.json`), which should land first.
- **Build output:** the committed `dist/` must be rebuilt, or `check:dist` fails.
- **Public API:** additive only — a new optional `provider` field and new exported helpers and types.
- **Tests:** new cases in both test files; the `resolveHookConfig` default expectation changes because `model` is no longer filled in by the hook.
- **Data flow:** with `provider: azure`, the conversation state goes to the user's own Foundry resource instead of `api.typesafe.ai`.
- **Dependencies:** none added.
