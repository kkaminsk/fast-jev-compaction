import { JevClient } from './client.js';
import { compact } from './compact.js';
import { providerLimits, resolveProvider } from './request.js';
/** `compact` with a `JevClient` built from the provider-specific options. */
export async function compactMessages(messages, options = {}) {
    const provider = resolveProvider(options.provider);
    return compact(messages, new JevClient({ ...options, provider }), providerLimits(provider, options));
}
//# sourceMappingURL=messages.js.map