## Purpose

Defines which decision-model service the compactor calls and how it addresses, authenticates to and sizes requests for that service, so the same compaction can run against TypeSafe Jev or a Microsoft Foundry decision model deployment.

## ADDED Requirements

### Requirement: Provider selection
The system SHALL accept a `provider` setting with the values `typesafe` and `azure`, in the library and in the Claude Code plugin, ignoring case and surrounding spaces. It SHALL use `typesafe` when the setting is absent or empty.

#### Scenario: No provider configured
- **WHEN** compaction runs with no `provider` set
- **THEN** requests go to the TypeSafe System One endpoint with the same URL, headers and body as in version 0.3.1

#### Scenario: Azure provider configured
- **WHEN** compaction runs with `provider` set to `azure`
- **THEN** every decision request goes to the configured Microsoft Foundry endpoint and none goes to TypeSafe

#### Scenario: Value differs only in case or spacing
- **WHEN** `provider` is set to ` Azure `
- **THEN** the `azure` provider is used

#### Scenario: Unknown provider
- **WHEN** `provider` is set to `foundry`
- **THEN** compaction fails with an error naming `foundry` and the accepted values, and no request is sent

### Requirement: Invalid provider settings do not stop the plugin loading
The plugin SHALL load and register its hooks whatever values its provider, endpoint, key and model options hold. Those values SHALL be checked only when a compaction runs.

#### Scenario: Plugin with an unknown provider
- **WHEN** the plugin is loaded with `provider` set to `foundry`
- **THEN** the plugin loads without error and its hooks are registered

### Requirement: Azure endpoint address
With the `azure` provider the system SHALL require an `https` Foundry endpoint and send requests to `<resource endpoint>/providers/microsoft/v1/systemone`. It SHALL accept the resource endpoint, a project endpoint (dropping `/api/projects/<name>`) or the full decision URL, ignoring trailing slashes, and SHALL reject any other path. It SHALL reject the TypeSafe host in every form, including case and trailing-dot hostname variants.

#### Scenario: Resource endpoint
- **WHEN** the endpoint is `https://contoso.services.ai.azure.com/`
- **THEN** the request URL is `https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone`

#### Scenario: Project endpoint
- **WHEN** the endpoint is `https://contoso.services.ai.azure.com/api/projects/my-project`
- **THEN** the request URL is `https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone`

#### Scenario: Full decision URL
- **WHEN** the endpoint is `https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone/`
- **THEN** the request URL is `https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone`

#### Scenario: Another service's URL
- **WHEN** the endpoint is `https://api.typesafe.ai/v1/systemone`
- **THEN** compaction fails with an error showing the expected endpoint forms, and the key is not sent

#### Scenario: TypeSafe host with an accepted Azure path form
- **WHEN** the endpoint is `https://api.typesafe.ai`, `https://api.typesafe.ai/api/projects/my-project`, or `https://api.typesafe.ai/providers/microsoft/v1/systemone`
- **THEN** compaction fails with a configuration error and the Azure key is not sent

#### Scenario: Endpoint missing
- **WHEN** the provider is `azure` and no endpoint is configured
- **THEN** compaction fails with an error saying the Foundry endpoint is not configured, and no request is sent

#### Scenario: Endpoint is not https
- **WHEN** the endpoint is `http://contoso.services.ai.azure.com`
- **THEN** compaction fails with a configuration error, and the key is not sent

### Requirement: Azure authentication header
With the `azure` provider, the system SHALL send the key in an `api-key` request header and SHALL NOT send an `Authorization` header. With the `typesafe` provider, the system SHALL keep sending `Authorization: Bearer <key>` and SHALL NOT send an `api-key` header.

#### Scenario: Azure request headers
- **WHEN** a request is built for the `azure` provider with key `K`
- **THEN** the headers are `api-key: K` and `content-type: application/json`, with no `authorization` header

#### Scenario: TypeSafe request headers
- **WHEN** a request is built for the `typesafe` provider with key `K`
- **THEN** the headers contain `authorization: Bearer K` and no `api-key` header

### Requirement: Library key lookup per provider
The library SHALL use the key passed in its `apiKey` option. Without it, it SHALL read `AZURE_API_KEY` for the `azure` provider and `TYPESAFE_API_KEY` for the `typesafe` provider, and SHALL NOT fall back from one variable to the other.

#### Scenario: Azure key from the environment
- **WHEN** the provider is `azure`, no `apiKey` is passed and `AZURE_API_KEY` is set
- **THEN** the value of `AZURE_API_KEY` is sent as the key

#### Scenario: Only the TypeSafe variable is set
- **WHEN** the provider is `azure`, no `apiKey` is passed, `AZURE_API_KEY` is unset and `TYPESAFE_API_KEY` is set
- **THEN** compaction fails with an error saying `AZURE_API_KEY` is not configured, and no request is sent

### Requirement: Plugin credentials and endpoint per provider
The plugin SHALL read the Azure key only from its `azureApiKey` option or `AZURE_API_KEY`, the Azure endpoint only from `azureEndpoint`, and the TypeSafe key only from `apiKey` or `TYPESAFE_API_KEY`. With `typesafe`, the endpoint SHALL be the fixed TypeSafe URL.

#### Scenario: Switching to Azure with a saved TypeSafe key
- **WHEN** the plugin's `apiKey` holds a TypeSafe key, `provider` is `azure`, and neither `azureApiKey` nor `AZURE_API_KEY` is set
- **THEN** compaction fails with an error saying the Azure key is not configured, and the TypeSafe key is not sent anywhere

#### Scenario: Azure key from the settings env block
- **WHEN** the provider is `azure` and `AZURE_API_KEY` is set only in the Claude Code settings `env` block
- **THEN** that value is used as the key

#### Scenario: TypeSafe ignores the Azure endpoint
- **WHEN** the provider is `typesafe` and `azureEndpoint` is set
- **THEN** requests go to the TypeSafe System One URL with the TypeSafe key

### Requirement: Model name per provider
The system SHALL send the configured `model` in the request body. With `typesafe` the default SHALL be `jev-latest`. With `azure` the `model` is the Foundry deployment name, has no default, and SHALL be required; the value `jev-latest` SHALL be treated as not set.

#### Scenario: Azure deployment name
- **WHEN** the provider is `azure` and `model` is `my-decision`
- **THEN** the request body's `model` is `my-decision`

#### Scenario: Azure model missing
- **WHEN** the provider is `azure` and `model` is unset or `jev-latest`
- **THEN** compaction fails with an error saying the Foundry deployment name is not configured, and no request is sent

#### Scenario: TypeSafe default model
- **WHEN** the provider is `typesafe` and no `model` is configured, in the library or in the plugin
- **THEN** the request body's `model` is `jev-latest`

### Requirement: Azure request size limit
With the `azure` provider, the system SHALL use at most 20,000 estimated tokens per request and at most 16,000 for the state, lowering larger configured or default values. Smaller configured values SHALL be kept. The `typesafe` provider's limits SHALL be unchanged.

#### Scenario: Larger budget configured
- **WHEN** the provider is `azure` and `maxRequestTokens` is 30,000
- **THEN** no request's estimated size exceeds 20,000 tokens and no state's exceeds 16,000

#### Scenario: Smaller budget configured
- **WHEN** the provider is `azure` and `maxRequestTokens` is 10,000
- **THEN** no request's estimated size exceeds 10,000 tokens

#### Scenario: TypeSafe unchanged
- **WHEN** the provider is `typesafe` and no budgets are configured
- **THEN** the request and state budgets are 30,000 and 25,000 estimated tokens

### Requirement: Same decisions from either provider
The system SHALL send the same `state` and `questions` format to either provider and SHALL read each `noul` answer the same way, so keep and drop decisions depend only on the probabilities returned.

#### Scenario: Azure response drives decisions
- **WHEN** the `azure` provider returns `answers` with a `noul` value for every question asked
- **THEN** compaction completes and each call is kept, truncated or dropped by comparing those values with `keepThreshold`

### Requirement: Azure error messages
When an Azure request fails, the error SHALL name the Azure provider and the HTTP status. For `401` and `403` it SHALL also say to check the key and that key authentication may be disabled on the resource. No error SHALL contain the key.

#### Scenario: Rate limited
- **WHEN** the Foundry endpoint answers `429`
- **THEN** the error names the Azure provider and status `429`

#### Scenario: Key rejected
- **WHEN** the Foundry endpoint answers `401` or `403`
- **THEN** the error names the status and says the key may be wrong or key authentication may be disabled, and does not contain the key

#### Scenario: TypeSafe failure text unchanged
- **WHEN** the TypeSafe endpoint answers `500`
- **THEN** the error text is the same as in version 0.3.1

### Requirement: Plugin falls back on provider errors
When the plugin cannot use the configured provider — an invalid setting, a missing key, endpoint or model, or a failed request — it SHALL fall back to Claude Code's built-in compaction and show the reason.

#### Scenario: Misconfigured Azure provider in a session
- **WHEN** a session is compacted with the `azure` provider and no `azureEndpoint`
- **THEN** the built-in summary is used and the notification says the Foundry endpoint is not configured

#### Scenario: Unknown provider in a session
- **WHEN** a session is compacted with `provider` set to `foundry`
- **THEN** the built-in summary is used and the notification names `foundry` as unsupported
