import { JevClient, type JevClientOptions } from './client.js';
import { compact } from './compact.js';
import { providerLimits, resolveProvider } from './request.js';
import type { CompactOptions, CompactResult, Message } from './types.js';

export type CompactMessagesOptions = CompactOptions & JevClientOptions;

/** `compact` with a `JevClient` built from the provider-specific options. */
export async function compactMessages(
  messages: readonly Message[],
  options: CompactMessagesOptions = {},
): Promise<CompactResult> {
  const provider = resolveProvider(options.provider);
  return compact(
    messages,
    new JevClient({ ...options, provider }),
    providerLimits(provider, options),
  );
}
