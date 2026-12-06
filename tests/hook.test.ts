import { describe, expect, it } from 'vitest';
import {
  compactSession,
  decisionLog,
  decisionLogLines,
  register,
  resolveHookConfig,
  summarize,
  toSessionMessages,
} from '../hooks/fast-jev.ts';
import { applyDecisions, collectToolCalls, decideCall, type Message } from '../src/index.js';

type SessionMessage = Message & { handle?: string };

function message(role: Message['role'], text: string, extra: Partial<SessionMessage> = {}): SessionMessage {
  return { role, text, toolUses: [], ...extra };
}

function call(id: string, tool: string, input: Record<string, unknown>, text: string): SessionMessage {
  return message('assistant', '', {
    toolUses: [{ tool_use_id: id, tool, input, text }],
    handle: `h-${id}`,
  });
}

function result(id: string, text: string, isError = false): SessionMessage {
  return message('user', '', { toolResults: [{ tool_use_id: id, text, isError }], handle: `r-${id}` });
}

const fileA = 'export const a = 1;\n'.repeat(50);

function transcript(): SessionMessage[] {
  return [
    message('user', 'Fix the failing test.', { handle: 'h-0' }),
    call('tool-1', 'Read', { file_path: 'src/a.ts' }, fileA),
    result('tool-1', fileA),
    call('tool-2', 'Bash', { command: 'npm test' }, 'FAIL'),
    result('tool-2', 'FAIL b.test.ts: expected 2 to be 3', true),
    message('assistant', 'Fixing now.', { handle: 'h-5' }),
    message('user', 'go ahead', { handle: 'h-6' }),
  ];
}

function jevFetch(answer: (name: string) => number, bodies: string[] = []) {
  return async (_url: string, init?: { body?: string }) => {
    bodies.push(init?.body ?? '');
    const { questions } = JSON.parse(init?.body ?? '{}') as { questions: Record<string, unknown> };
    const answers = Object.fromEntries(
      Object.keys(questions).map((key) => [key, { type: 'noul', noul: answer(key) }]),
    );
    return { status: 200, ok: true, text: JSON.stringify({ answers }) };
  };
}

describe('hook config', () => {
  it('reads raw provider userConfig values and leaves the model unset by default', () => {
    expect(resolveHookConfig({})).toEqual({ compactAtPercent: 60, minReductionRatio: 0.25 });
    expect(
      resolveHookConfig({
        provider: ' Azure ',
        apiKey: 'typesafe-key',
        azureEndpoint: 'https://contoso.services.ai.azure.com/api/projects/my-project',
        azureApiKey: 'azure-key',
        keepThreshold: 0.3,
        maxStateTokens: 1000,
        model: 'my-decision',
        goal: 'g',
        compactAtPercent: 'no',
      }),
    ).toEqual({
      provider: ' Azure ',
      apiKey: 'typesafe-key',
      azureEndpoint: 'https://contoso.services.ai.azure.com/api/projects/my-project',
      azureApiKey: 'azure-key',
      keepThreshold: 0.3,
      maxStateTokens: 1000,
      model: 'my-decision',
      goal: 'g',
      compactAtPercent: 60,
      minReductionRatio: 0.25,
    });
  });

  it('does not throw or fail to register hooks for an unknown provider', () => {
    expect(() => resolveHookConfig({ provider: 'foundry' })).not.toThrow();
    const events: string[] = [];
    const on = (event: string) => events.push(event);
    register(on as never, { provider: 'foundry' });
    expect(events).toEqual(['session.compact', 'turn.complete']);
  });
});

describe('session message mapping', () => {
  it('returns the engine objects for untouched messages and handle-less copies for rebuilt ones', () => {
    const messages = transcript();
    const calls = collectToolCalls(messages, 0);
    const decisions = [
      decideCall(calls[0]!, { keepCall: 0.9, keepResult: 0.1 }, { keepThreshold: 0.5 }),
      decideCall(calls[1]!, { keepCall: 0.9, keepResult: 0.9 }, { keepThreshold: 0.5 }),
    ];
    messages[1]!.toolUses[0]!.text = 'x'.repeat(2000);
    messages[2]!.toolResults![0]!.text = 'x'.repeat(2000);
    const out = toSessionMessages(messages, applyDecisions(messages, decisions, calls, 300));
    expect(out).toHaveLength(messages.length);
    expect(out[0]).toBe(messages[0]);
    expect(out[1]?.handle).toBeUndefined();
    expect(out[1]?.toolUses[0]?.text).toMatch(
      new RegExp(`^${'x'.repeat(300)}\\n\\[fast-jev-compaction truncated 1700 chars`),
    );
    expect(out[2]?.handle).toBeUndefined();
    expect(out[2]?.toolResults?.[0]?.text).toMatch(
      new RegExp(`^${'x'.repeat(300)}\\n\\[fast-jev-compaction truncated 1700 chars`),
    );
    expect(out[2]?.toolResults?.[0]).toMatchObject({ tool_use_id: 'tool-1', isError: false });
    expect(out[3]).toBe(messages[3]);
    expect(out[4]).toBe(messages[4]);
  });

  it('preserves short dropped-result messages and their handles', () => {
    const messages = transcript();
    messages[1]!.toolUses[0]!.text = 'y'.repeat(100);
    messages[2]!.toolResults![0]!.text = 'y'.repeat(100);
    const calls = collectToolCalls(messages, 0);
    const decisions = [
      decideCall(calls[0]!, { keepCall: 0.9, keepResult: 0.1 }, { keepThreshold: 0.5 }),
      decideCall(calls[1]!, { keepCall: 0.9, keepResult: 0.9 }, { keepThreshold: 0.5 }),
    ];
    const out = toSessionMessages(messages, applyDecisions(messages, decisions, calls, 300));
    expect(out[1]).toBe(messages[1]);
    expect(out[2]).toBe(messages[2]);
  });
});

describe('compactSession', () => {
  it('runs the library over the engine fetch and reports the outcome', async () => {
    const bodies: string[] = [];
    const config = { ...resolveHookConfig({ preserveRecentMessages: 1 }), apiKey: 'k', model: 'jev-x' };
    const { result: output, messages } = await compactSession(
      transcript(),
      config,
      jevFetch((name) => (name === 'call_t2' || name === 'result_t2' ? 0.9 : 0.1), bodies),
    );
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0]!).model).toBe('jev-x');
    expect(output.decisions.map((d) => d.action)).toEqual(['drop_call', 'keep']);
    expect(messages.map((m) => m.handle)).toEqual(['h-0', 'h-tool-2', 'r-tool-2', 'h-5', 'h-6']);
    expect(summarize(output)).toMatch(/^\d+% reduction; 1 kept, 1 call_dropped; state ~\d+ tokens \(full\) in 1 request\(s\)$/);
    expect(decisionLog(output)).toBe('t1:Read:drop_call/call=0.10/result=0.10 t2:Bash:keep/call=0.90/result=0.90');
    expect(decisionLogLines(output)).toEqual([`decisions: ${decisionLog(output)}`]);
  });

  it('splits a long decision log into ui.log lines under the host limit', async () => {
    const config = { ...resolveHookConfig({ preserveRecentMessages: 1 }), apiKey: 'k' };
    const { result: output } = await compactSession(transcript(), config, jevFetch(() => 0.1));
    const lines = decisionLogLines(output, 60);
    expect(lines).toEqual([
      'decisions (1/2): t1:Read:drop_call/call=0.10/result=0.10',
      'decisions (2/2): t2:Bash:drop_call/call=0.10/result=0.10',
    ]);
    expect(lines.every((line) => line.length <= 60)).toBe(true);
    expect(decisionLogLines({ ...output, decisions: [] })).toEqual(['decisions: (none)']);
  });

  it('throws on a missing key and on failed requests so the hook falls back', async () => {
    const config = resolveHookConfig({ preserveRecentMessages: 1 });
    await expect(compactSession(transcript(), config, jevFetch(() => 0))).rejects.toThrow(/TYPESAFE_API_KEY/);
    await expect(
      compactSession(transcript(), { ...config, apiKey: 'k' }, async () => ({ status: 500, ok: false, text: 'x' })),
    ).rejects.toThrow(/500/);
  });

  it('sends Azure sessions with api-key to the derived project endpoint URL', async () => {
    const requests: { url: string; init?: { headers?: Record<string, string>; body?: string } }[] = [];
    const fetcher = jevFetch(() => 0.1);
    const config = resolveHookConfig({
      provider: 'azure',
      azureEndpoint: 'https://contoso.services.ai.azure.com/api/projects/my-project',
      azureApiKey: 'azure-key',
      model: 'my-decision',
      preserveRecentMessages: 1,
    });
    await compactSession(transcript(), config, async (url, init) => {
      requests.push({ url, init });
      return fetcher(url, init);
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      'https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone',
    );
    expect(requests[0]?.init?.headers).toEqual({
      'api-key': 'azure-key',
      'content-type': 'application/json',
    });
    expect(JSON.parse(requests[0]?.init?.body ?? '{}').model).toBe('my-decision');
  });

  it.each([
    [
      { provider: 'azure', azureApiKey: 'azure-key', model: 'my-decision' },
      'Foundry endpoint is not configured',
    ],
    [
      {
        provider: 'azure',
        apiKey: 'saved-typesafe-key',
        azureEndpoint: 'https://contoso.services.ai.azure.com',
        model: 'my-decision',
      },
      'AZURE_API_KEY is not configured',
    ],
    [
      {
        provider: 'azure',
        azureEndpoint: 'https://contoso.services.ai.azure.com',
        azureApiKey: 'azure-key',
      },
      'Foundry deployment name is not configured',
    ],
    [
      {
        provider: 'azure',
        azureEndpoint: 'https://contoso.services.ai.azure.com',
        azureApiKey: 'azure-key',
        model: 'jev-latest',
      },
      'Foundry deployment name is not configured',
    ],
  ])('rejects invalid Azure config before any fetch', async (options: Record<string, string>, message: string) => {
    let fetchCalls = 0;
    const config = resolveHookConfig({ ...options, preserveRecentMessages: 1 });
    await expect(
      compactSession(transcript(), config, async () => {
        fetchCalls += 1;
        return { status: 200, ok: true, text: '{"answers":{}}' };
      }),
    ).rejects.toThrow(message);
    expect(fetchCalls).toBe(0);
  });

  it('keeps TypeSafe on its fixed URL and default model when azureEndpoint is set', async () => {
    const requests: { url: string; init?: { headers?: Record<string, string>; body?: string } }[] = [];
    const fetcher = jevFetch(() => 0.1);
    const config = resolveHookConfig({
      provider: 'typesafe',
      apiKey: 'typesafe-key',
      azureEndpoint: 'https://contoso.services.ai.azure.com/api/projects/my-project',
      preserveRecentMessages: 1,
    });
    await compactSession(transcript(), config, async (url, init) => {
      requests.push({ url, init });
      return fetcher(url, init);
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(requests[0]?.init?.headers).toEqual({
      authorization: 'Bearer typesafe-key',
      'content-type': 'application/json',
    });
    expect(JSON.parse(requests[0]?.init?.body ?? '{}').model).toBe('jev-latest');
  });
});

type HookEngine = {
  env: { get: (name: string) => Promise<string | undefined> };
  settings: { read: () => Promise<Readonly<Record<string, unknown>>> };
  http: {
    fetch: (
      url: string,
      init?: { headers?: Record<string, string>; body?: string },
    ) => Promise<{ status: number; ok: boolean; text: string }>;
  };
  ui: {
    log: (text: string) => void;
    toast: (text: string, options?: { timeoutMs?: number }) => void;
  };
};
type SessionEvent = { messages: SessionMessage[] };
type RegisteredSessionHandler = (
  $: HookEngine,
  event: SessionEvent,
  next: (event: SessionEvent) => unknown,
) => Promise<unknown>;

function sessionHandler(options: Record<string, string | number>): RegisteredSessionHandler {
  let handler: RegisteredSessionHandler | undefined;
  const on = (event: string, callback: RegisteredSessionHandler) => {
    if (event === 'session.compact') handler = callback;
  };
  register(on as never, options as never);
  if (!handler) throw new Error('session.compact hook was not registered');
  return handler;
}

function hookEngine(settingsEnv: Record<string, string> = {}, processEnv: Record<string, string> = {}) {
  const toasts: string[] = [];
  const requests: { url: string; init?: { headers?: Record<string, string>; body?: string } }[] = [];
  const fetcher = jevFetch(() => 0.1);
  const $: HookEngine = {
    env: { get: async (name) => processEnv[name] },
    settings: { read: async () => ({ env: settingsEnv }) },
    http: {
      fetch: async (url, init) => {
        requests.push({ url, init });
        return fetcher(url, init);
      },
    },
    ui: { log: () => {}, toast: (text) => toasts.push(text) },
  };
  return { $, toasts, requests };
}

describe('registered provider fallback and credentials', () => {
  it('never uses a saved TypeSafe key or environment variable for Azure', async () => {
    const handler = sessionHandler({
      provider: 'azure',
      apiKey: 'saved-typesafe-key',
      azureEndpoint: 'https://contoso.services.ai.azure.com',
      model: 'my-decision',
    });
    const { $, toasts, requests } = hookEngine(
      { TYPESAFE_API_KEY: 'settings-typesafe-key' },
      { TYPESAFE_API_KEY: 'process-typesafe-key' },
    );
    const event = { messages: transcript() };
    let nextCalled = false;
    await handler($, event, (nextEvent) => {
      nextCalled = true;
      return nextEvent;
    });

    expect(nextCalled).toBe(true);
    expect(toasts.join('\n')).toContain('AZURE_API_KEY is not configured');
    expect(requests).toHaveLength(0);
  });

  it('finds AZURE_API_KEY in the settings env block', async () => {
    const handler = sessionHandler({
      provider: 'azure',
      azureEndpoint: 'https://contoso.services.ai.azure.com',
      model: 'my-decision',
      preserveRecentMessages: 1,
    });
    const { $, requests } = hookEngine({ AZURE_API_KEY: 'settings-azure-key' });
    await handler($, { messages: transcript() }, (event) => event);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.init?.headers).toMatchObject({ 'api-key': 'settings-azure-key' });
  });

  it.each([
    [
      { provider: 'azure', azureApiKey: 'azure-key', model: 'my-decision' },
      'Foundry endpoint is not configured',
    ],
    [{ provider: 'foundry' }, 'unsupported provider "foundry" (use typesafe or azure)'],
  ])('falls back to the built-in summary with the configuration reason', async (options: Record<string, string>, message: string) => {
    const handler = sessionHandler(options);
    const { $, toasts, requests } = hookEngine();
    const event = { messages: transcript() };
    let nextEvent: SessionEvent | undefined;
    const returned = await handler($, event, (next) => {
      nextEvent = next;
      return 'built-in summary';
    });

    expect(returned).toBe('built-in summary');
    expect(nextEvent).toBe(event);
    expect(toasts.join('\n')).toContain(message);
    expect(requests).toHaveLength(0);
  });
});
