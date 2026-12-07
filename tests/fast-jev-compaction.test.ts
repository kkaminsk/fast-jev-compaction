import { describe, expect, it } from 'vitest';
import {
  applyDecisions,
  batchCalls,
  buildJevRequest,
  collectToolCalls,
  compact,
  compactMessages,
  decideCall,
  estimateTokens,
  fitState,
  JevClient,
  parseJevResponse,
  providerLimits,
  reductionRatio,
  resolveAzureUrl,
  resolveOptions,
  resolveProvider,
  validateProviderConfig,
  type HistoryToolCall,
  type JevAsker,
  type JevQuestions,
  type Message,
  type ToolCall,
} from '../src/index.js';

function message(role: Message['role'], text: string, extra: Partial<Message> = {}): Message {
  return { role, text, toolUses: [], ...extra };
}

function call(id: string, tool: string, input: Record<string, unknown>, text: string): Message {
  return message('assistant', '', { toolUses: [{ tool_use_id: id, tool, input, text }] });
}

function result(id: string, text: string, isError = false): Message {
  return message('user', '', { toolResults: [{ tool_use_id: id, text, isError }] });
}

const fileA = 'export const a = 1;\n'.repeat(50);
const fileB = 'export const b = 2;\n'.repeat(50);

function transcript(): Message[] {
  return [
    message('user', 'Never edit anything under src/generated. Fix the failing test.'),
    call('tool-1', 'Read', { file_path: 'src/a.ts' }, fileA),
    result('tool-1', fileA),
    message('assistant', 'a.ts looks fine; checking b.ts'),
    call('tool-2', 'Read', { file_path: 'src/b.ts' }, fileB),
    result('tool-2', fileB),
    call('tool-3', 'Bash', { command: 'npm test' }, 'FAIL b.test.ts'),
    result('tool-3', 'FAIL b.test.ts: expected 2 to be 3', true),
    message('assistant', 'The failure is in b.test.ts; fixing now.'),
    message('user', 'go ahead'),
  ];
}

type Seen = { state: unknown; questions: string[] };

function fakeJev(answer: (name: string) => number, seen: Seen[] = []): JevAsker {
  return {
    async ask(state, questions: JevQuestions) {
      seen.push({ state, questions: Object.keys(questions) });
      return {
        answers: Object.fromEntries(
          Object.keys(questions).map((key) => [key, { type: 'noul' as const, noul: answer(key) }]),
        ),
      };
    },
  };
}

const fit = {
  maxStateTokens: 25_000,
  preserveRecentMessages: 0,
  goal: 'fix the test',
};

describe('options', () => {
  it('fills in defaults and ignores non-finite values', () => {
    expect(resolveOptions()).toMatchObject({
      keepThreshold: 0.5,
      preserveRecentMessages: 6,
      maxStateTokens: 25_000,
      maxRequestTokens: 30_000,
      truncateHeadChars: 300,
    });
    expect(resolveOptions({
      keepThreshold: Number.NaN,
      preserveRecentMessages: 2.7,
      truncateHeadChars: -1.2,
    })).toMatchObject({
      keepThreshold: 0.5,
      preserveRecentMessages: 2,
      truncateHeadChars: 0,
    });
  });
});

describe('token estimate', () => {
  it('charges words, digits and symbols separately and never undercounts JSON badly', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('hello world')).toBe(2);
    expect(estimateTokens('internationalization')).toBe(4);
    expect(estimateTokens('12345678')).toBe(4);
    const json = JSON.stringify({ file_path: '/Users/x/src/a.ts', old_string: 'a = 1;', n: 42 });
    expect(estimateTokens(json)).toBeGreaterThanOrEqual(Math.ceil(json.length / 3));
  });
});

describe('tool call collection', () => {
  it('pairs each tool call with its result and pins recent ones', () => {
    const calls = collectToolCalls(transcript(), 3);
    expect(calls.map((c) => [c.id, c.tool, c.callIndex, c.resultIndex, c.pinned])).toEqual([
      ['t1', 'Read', 1, 2, false],
      ['t2', 'Read', 4, 5, false],
      ['t3', 'Bash', 6, 7, true],
    ]);
    expect(calls[2]?.isError).toBe(true);
    expect(calls[0]?.resultChars).toBe(fileA.length);
  });

  it('ignores calls without a result', () => {
    expect(collectToolCalls([message('user', 'hi'), call('x', 'Read', {}, '')], 0)).toHaveLength(0);
  });
});

describe('state fitting', () => {
  it('sends the whole history with tool results replaced by a note', () => {
    const messages = transcript();
    const { state, stage } = fitState(messages, collectToolCalls(messages, 0), fit);
    expect(stage).toBe('full');
    const json = JSON.stringify(state);
    expect(json).not.toContain('export const a = 1;');
    expect(json).toContain('Never edit anything under src/generated');
    expect(json).toContain('go ahead');
    expect(state.history.map((entry) => entry.i)).toEqual([0, 1, 3, 4, 6, 8, 9]);
    expect(state.history[1]?.tool_calls?.[0]).toMatchObject({
      id: 't1',
      tool: 'Read',
      result: `ok, ${fileA.length} chars (omitted)`,
    });
    expect((state.history[4]?.tool_calls?.[0] as HistoryToolCall).result).toMatch(/^error, /);
  });

  it('defaults the goal to the latest user prompts', () => {
    const { state } = fitState(transcript(), [], { ...fit, goal: '' });
    expect(state.goal).toContain('Fix the failing test');
    expect(state.goal).toContain('go ahead');
  });

  it('truncates tool inputs before touching message text', () => {
    const messages = [
      message('user', 'start'),
      call('w', 'Write', { file_path: 'x.ts', content: 'x'.repeat(5000) }, 'ok'),
      result('w', 'ok'),
      message('assistant', 'written'),
    ];
    const { state, stage, tokens } = fitState(messages, collectToolCalls(messages, 0), {
      ...fit,
      maxStateTokens: 300,
    });
    expect(stage).toBe('inputs<=200');
    expect(tokens).toBeLessThanOrEqual(300);
    expect(state.history[0]?.text).toBe('start');
    expect((state.history[1]?.tool_calls?.[0] as HistoryToolCall).input.length).toBeLessThanOrEqual(200);
  });

  it('shrinks old tool calls to one line each when nothing else is left to cut', () => {
    const messages = [message('user', 'start')];
    for (let i = 0; i < 40; i += 1) {
      messages.push(call(`c${i}`, 'Read', { file_path: `/repo/src/module-${i}.ts` }, 'x'), result(`c${i}`, 'x'));
    }
    messages.push(message('assistant', 'done'));
    const calls = collectToolCalls(messages, 1);
    const full = fitState(messages, calls, { ...fit, preserveRecentMessages: 1 });
    const compacted = fitState(messages, calls, {
      ...fit,
      preserveRecentMessages: 1,
      maxStateTokens: Math.floor(full.tokens * 0.8),
    });
    expect(compacted.stage).toBe('old calls compacted');
    expect(compacted.tokens).toBeLessThanOrEqual(Math.floor(full.tokens * 0.8));
    expect(compacted.tokens).toBeGreaterThanOrEqual(estimateTokens(JSON.stringify(compacted.state)));
    expect(compacted.state.history[1]?.tool_calls?.[0]).toBe(
      't1 Read file_path=/repo/src/module-0.ts → ok 1ch',
    );
    expect(compacted.state.history.at(-1)?.text).toBe('done');

    const merged = fitState(messages, calls, {
      ...fit,
      preserveRecentMessages: 1,
      maxStateTokens: Math.floor(full.tokens * 0.45),
    });
    expect(merged.stage).toBe('old calls merged');
    expect(merged.tokens).toBeLessThanOrEqual(Math.floor(full.tokens * 0.45));
    expect(merged.state.history).toHaveLength(3);
    expect(merged.state.history[1]?.tool_calls).toHaveLength(40);
    expect(merged.state.history[1]?.tool_calls?.[39]).toMatch(/^t40 Read /);
    expect(merged.state.history[0]?.text).toBe('start');
    expect(merged.state.history[2]?.text).toBe('done');
  });

  it('abridges long texts oldest-first and collapses old messages last', () => {
    const long = (n: number) => `${n} ` + 'lorem ipsum '.repeat(300);
    const messages = [
      message('user', long(0)),
      message('assistant', long(1)),
      message('user', long(2)),
      message('assistant', long(3)),
      message('user', 'latest'),
    ];
    const abridged = fitState(messages, [], { ...fit, maxStateTokens: 1800, preserveRecentMessages: 1 });
    expect(abridged.stage).toBe('texts abridged');
    expect(abridged.tokens).toBeLessThanOrEqual(1800);
    expect(abridged.state.history[1]?.text).toContain('chars omitted');
    expect(abridged.state.history[0]?.text).toBe(long(0));
    expect(abridged.state.history[4]?.text).toBe('latest');

    const collapsed = fitState(messages, [], { ...fit, maxStateTokens: 420, preserveRecentMessages: 1 });
    expect(collapsed.stage).toBe('old messages collapsed');
    expect(collapsed.tokens).toBeLessThanOrEqual(420);
    expect(collapsed.state.history[1]?.text).toMatch(/^\[… \d+ chars omitted …\]$/);
    expect(collapsed.state.history[0]?.text).toContain('lorem');
    expect(collapsed.state.history[4]?.text).toBe('latest');
  });

  it('throws when the history cannot be fitted', () => {
    const messages = [message('user', 'a'.repeat(2000)), message('assistant', 'b')];
    expect(() => fitState(messages, [], { ...fit, maxStateTokens: 50 })).toThrow(/too large/);
  });
});

describe('question batching', () => {
  const calls: ToolCall[] = Array.from({ length: 10 }, (_, i) => ({
    id: `t${i + 1}`,
    tool_use_id: `tool-${i + 1}`,
    tool: 'Read',
    input: {},
    callIndex: i * 2 + 1,
    resultIndex: i * 2 + 2,
    resultChars: 100,
    isError: false,
    pinned: false,
  }));
  const options = { maxRequestTokens: 30_000 };

  it('puts everything in one request when it fits', () => {
    expect(batchCalls(calls, 1000, options)).toHaveLength(1);
  });

  it('splits questions across requests when the state leaves little room', () => {
    const batches = batchCalls(calls, 29_600, options);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat().map((c) => c.id)).toEqual(calls.map((c) => c.id));
  });

  it('throws when a single question does not fit', () => {
    expect(() => batchCalls(calls, 29_990, options)).toThrow(/no room/);
  });
});

describe('decisions', () => {
  const options = { keepThreshold: 0.5 };
  const unpinned = { id: 't1', tool: 'Read', pinned: false };

  it('keeps, drops the result, or drops the call based on the keep probabilities', () => {
    expect(decideCall(unpinned, { keepCall: 0.9, keepResult: 0.7 }, options).action).toBe('keep');
    expect(decideCall(unpinned, { keepCall: 0.9, keepResult: 0.2 }, options).action).toBe('drop_result');
    expect(decideCall(unpinned, { keepCall: 0.1, keepResult: 0.2 }, options).action).toBe('drop_call');
    expect(decideCall({ ...unpinned, pinned: true }, { keepCall: 0, keepResult: 0 }, options)).toMatchObject({
      action: 'keep',
      reason: 'pinned',
    });
  });

  it('removes dropped calls and truncates dropped results', () => {
    const messages = transcript();
    messages[4]!.toolUses[0]!.text = 'x'.repeat(2000);
    messages[5]!.toolResults![0]!.text = 'x'.repeat(2000);
    const calls = collectToolCalls(messages, 0);
    const decisions = [
      decideCall(calls[0]!, { keepCall: 0.1, keepResult: 0.1 }, options),
      decideCall(calls[1]!, { keepCall: 0.9, keepResult: 0.1 }, options),
      decideCall(calls[2]!, { keepCall: 0.9, keepResult: 0.9 }, options),
    ];
    const kept = applyDecisions(messages, decisions, calls, 300);

    expect(kept.map((m) => m.text || m.toolUses[0]?.tool_use_id || m.toolResults?.[0]?.tool_use_id)).toEqual([
      'Never edit anything under src/generated. Fix the failing test.',
      'a.ts looks fine; checking b.ts',
      'tool-2',
      'tool-2',
      'tool-3',
      'tool-3',
      'The failure is in b.test.ts; fixing now.',
      'go ahead',
    ]);
    expect(kept[0]).toBe(messages[0]);
    expect(kept[2]).not.toBe(messages[4]);
    expect(kept[2]?.toolUses[0]?.text).toMatch(
      new RegExp(`^${'x'.repeat(300)}\\n\\[fast-jev-compaction truncated 1700 chars`),
    );
    expect(kept[3]?.toolResults?.[0]?.text).toMatch(
      new RegExp(`^${'x'.repeat(300)}\\n\\[fast-jev-compaction truncated 1700 chars`),
    );
    expect(kept[2]).not.toBe(messages[4]);
    expect(kept[3]).not.toBe(messages[5]);
    expect(kept[4]).toBe(messages[6]);
    expect(kept[5]?.toolResults?.[0]?.text).toContain('expected 2 to be 3');

    const shortMessages = transcript();
    shortMessages[4]!.toolUses[0]!.text = 'y'.repeat(100);
    shortMessages[5]!.toolResults![0]!.text = 'y'.repeat(100);
    const shortKept = applyDecisions(shortMessages, decisions, calls, 300);
    expect(shortKept[2]).toBe(shortMessages[4]);
    expect(shortKept[3]).toBe(shortMessages[5]);
  });

  it('honours truncateHeadChars, including a zero head', () => {
    const messages = transcript();
    const calls = collectToolCalls(messages, 0);
    const decisions = [decideCall(calls[0]!, { keepCall: 0.9, keepResult: 0.1 }, { keepThreshold: 0.5 })];
    const original = messages[2]!.toolResults![0]!.text;
    const total = original.length;

    const kept = applyDecisions(messages, decisions, calls, 50);
    expect(kept[2]?.toolResults?.[0]?.text).toBe(
      `${original.slice(0, 50)}\n[fast-jev-compaction truncated ${total - 50} chars of this tool result; re-run the tool if needed]`,
    );
    expect(kept[1]?.toolUses[0]?.text).toBe(kept[2]?.toolResults?.[0]?.text);

    const noHead = applyDecisions(messages, decisions, calls, 0);
    expect(noHead[2]?.toolResults?.[0]?.text).toBe(
      `[fast-jev-compaction truncated ${total} chars of this tool result; re-run the tool if needed]`,
    );
  });
});

describe('compact', () => {
  it('resends the full state with every batch and merges the answers', async () => {
    const seen: Seen[] = [];
    const messages = transcript();
    const stateTokens = fitState(messages, collectToolCalls(messages, 1), {
      ...fit,
      goal: '',
      preserveRecentMessages: 1,
    }).tokens;
    const output = await compact(
      messages,
      fakeJev((name) => (name.startsWith('call_') ? 0.9 : 0.1), seen),
      { preserveRecentMessages: 1, maxRequestTokens: stateTokens + 150 },
    );

    expect(output.stats.requests).toBe(seen.length);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.flatMap((r) => r.questions).sort()).toEqual([
      'call_t1',
      'call_t2',
      'call_t3',
      'result_t1',
      'result_t2',
      'result_t3',
    ]);
    expect(new Set(seen.map((r) => JSON.stringify(r.state))).size).toBe(1);
    expect(output.decisions.map((d) => d.action)).toEqual(['drop_result', 'drop_result', 'drop_result']);
    expect(output.messages).toHaveLength(messages.length);
    expect(output.stats).toMatchObject({ resultsDropped: 3, kept: 0, callsDropped: 0, pinned: 0 });
    expect(reductionRatio(output)).toBeGreaterThan(0);
  });

  it('keeps everything without calling Jev when no tool call is a candidate', async () => {
    const seen: Seen[] = [];
    const messages = [message('user', 'hello'), message('assistant', 'hi')];
    const output = await compact(messages, fakeJev(() => 0, seen));
    expect(seen).toHaveLength(0);
    expect(output.stats).toMatchObject({ requests: 0, stateStage: '', calls: 0 });
    expect(output.messages).toEqual(messages);
  });

  it('reports a tiny reduction when Jev wants everything kept', async () => {
    const output = await compact(transcript(), fakeJev(() => 0.95), { preserveRecentMessages: 1 });
    expect(output.decisions.every((d) => d.action === 'keep')).toBe(true);
    expect(reductionRatio(output)).toBe(0);
  });

  it('rejects malformed answers', async () => {
    const broken: JevAsker = {
      ask: async () => ({ answers: { call_t1: { noul: 0.5 } } }),
    };
    await expect(compact(transcript(), broken, { preserveRecentMessages: 1 })).rejects.toThrow(
      /Invalid Jev answer/,
    );
  });
});

describe('provider request handling', () => {
  it('resolves provider values and rejects unsupported names', () => {
    expect(resolveProvider(undefined)).toBe('typesafe');
    expect(resolveProvider('')).toBe('typesafe');
    expect(resolveProvider(' Azure ')).toBe('azure');
    expect(resolveProvider('typesafe')).toBe('typesafe');
    expect(() => resolveProvider('foundry')).toThrow(
      'unsupported provider "foundry" (use typesafe or azure)',
    );
  });

  it('accepts a resource endpoint with a trailing slash', () => {
    expect(resolveAzureUrl('https://contoso.services.ai.azure.com/')).toBe(
      'https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone',
    );
  });

  it('accepts a project endpoint and removes its project path', () => {
    expect(resolveAzureUrl('https://contoso.services.ai.azure.com/api/projects/my-project')).toBe(
      'https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone',
    );
  });

  it('accepts a full decision URL with a trailing slash', () => {
    expect(
      resolveAzureUrl(
        'https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone/',
      ),
    ).toBe('https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone');
  });

  it.each([
    'https://api.typesafe.ai',
    'https://api.typesafe.ai/',
    'https://api.typesafe.ai./',
    'https://API.TYPESAFE.AI/',
    'https://api.typesafe.ai/api/projects/my-project',
    'https://api.typesafe.ai/providers/microsoft/v1/systemone',
    'https://api.typesafe.ai/v1/systemone',
  ])('rejects the TypeSafe host as an Azure endpoint: %s', (endpoint: string) => {
    expect(() => resolveAzureUrl(endpoint)).toThrow(
      /api\/projects\/<project>.*providers\/microsoft/,
    );
  });

  it('rejects an http Azure endpoint', () => {
    expect(() => resolveAzureUrl('http://contoso.services.ai.azure.com')).toThrow(/https/);
  });

  it('rejects an Azure endpoint with a query string or fragment', () => {
    expect(() =>
      resolveAzureUrl('https://contoso.services.ai.azure.com/?api-version=1'),
    ).toThrow(/Invalid Foundry endpoint/);
    expect(() =>
      resolveAzureUrl('https://contoso.services.ai.azure.com/#decision'),
    ).toThrow(/Invalid Foundry endpoint/);
  });

  it('rejects an unparseable Azure endpoint', () => {
    expect(() => resolveAzureUrl('not a URL')).toThrow(/Invalid Foundry endpoint/);
  });

  it('builds provider-specific URLs and headers without mixing credentials', () => {
    const azure = buildJevRequest(
      {
        provider: 'azure',
        apiKey: 'azure-key',
        baseUrl: 'https://contoso.services.ai.azure.com/api/projects/my-project',
        model: 'my-decision',
      },
      'state',
      {},
    );
    expect(azure.url).toBe(
      'https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone',
    );
    expect(azure.headers).toEqual({
      'api-key': 'azure-key',
      'content-type': 'application/json',
    });
    expect(azure.headers.authorization).toBeUndefined();
    expect(JSON.parse(azure.body).model).toBe('my-decision');

    const typesafe = buildJevRequest({ provider: 'typesafe', apiKey: 'typesafe-key' }, 'state', {});
    expect(typesafe.headers).toEqual({
      authorization: 'Bearer typesafe-key',
      'content-type': 'application/json',
    });
    expect(typesafe.headers['api-key']).toBeUndefined();
  });

  it('validates the provider key before other settings', () => {
    expect(() =>
      validateProviderConfig({ provider: 'azure', apiKey: '' }),
    ).toThrow('AZURE_API_KEY is not configured');
    expect(() =>
      validateProviderConfig({ provider: 'typesafe', apiKey: '' }),
    ).toThrow('TYPESAFE_API_KEY is not configured');
  });

  it('requires an Azure endpoint', () => {
    expect(() =>
      validateProviderConfig({ provider: 'azure', apiKey: 'k', model: 'deployment' }),
    ).toThrow('Foundry endpoint is not configured');
  });

  it('validates the Azure endpoint before the model', () => {
    expect(() =>
      validateProviderConfig({ provider: 'azure', apiKey: 'k', endpoint: 'not a URL' }),
    ).toThrow(/Invalid Foundry endpoint/);
  });

  it('requires an Azure deployment name', () => {
    expect(() =>
      validateProviderConfig({
        provider: 'azure',
        apiKey: 'k',
        endpoint: 'https://contoso.services.ai.azure.com',
      }),
    ).toThrow('Foundry deployment name is not configured');
  });

  it('treats jev-latest as an unset Azure deployment name', () => {
    expect(() =>
      validateProviderConfig({
        provider: 'azure',
        apiKey: 'k',
        endpoint: 'https://contoso.services.ai.azure.com',
        model: 'jev-latest',
      }),
    ).toThrow('Foundry deployment name is not configured');
  });

  it('accepts a TypeSafe config with only a key', () => {
    expect(() => validateProviderConfig({ provider: 'typesafe', apiKey: 'k' })).not.toThrow();
  });

  it('names Azure and the status in rate-limit errors', () => {
    expect(() => parseJevResponse(429, false, 'slow down', 'azure')).toThrow(
      'Azure decision request failed (429): slow down',
    );
  });

  it.each([401, 403])('adds the key-authentication hint for Azure %i errors', (status: number) => {
    let message = '';
    try {
      parseJevResponse(status, false, 'rejected', 'azure');
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain(`Azure decision request failed (${status})`);
    expect(message).toContain('check the Foundry key');
    expect(message).toContain('key authentication may be disabled');
    expect(message).not.toContain('azure-test-key');
  });

  it('clamps larger Azure request and state budgets', () => {
    expect(
      providerLimits('azure', { maxRequestTokens: 30_000, maxStateTokens: 25_000 }),
    ).toEqual({ maxRequestTokens: 24_000, maxStateTokens: 20_000 });
  });

  it('uses clamped library defaults for unset Azure budgets', () => {
    expect(providerLimits('azure', {})).toEqual({
      maxRequestTokens: 24_000,
      maxStateTokens: 20_000,
    });
  });

  it('keeps smaller configured Azure budgets', () => {
    expect(
      providerLimits('azure', { maxRequestTokens: 10_000, maxStateTokens: 8_000 }),
    ).toEqual({ maxRequestTokens: 10_000, maxStateTokens: 8_000 });
  });

  it('returns TypeSafe options unchanged', () => {
    const options = { maxRequestTokens: 30_000, maxStateTokens: 25_000 };
    expect(providerLimits('typesafe', options)).toBe(options);
  });
});

describe('HTTP client', () => {
  it('builds a System One request', () => {
    const request = buildJevRequest({ apiKey: 'k' }, { a: 1 }, {
      q: { type: 'noul', instructions: 'x' },
    });
    expect(request.url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(request.headers.authorization).toBe('Bearer k');
    expect(JSON.parse(request.body)).toEqual({
      model: 'jev-latest',
      state: { a: 1 },
      questions: { q: { type: 'noul', instructions: 'x' } },
    });
  });

  it('rejects failed and malformed responses', () => {
    expect(() => parseJevResponse(500, false, 'boom')).toThrow(/500/);
    expect(() => parseJevResponse(200, true, 'not json')).toThrow(/malformed/);
    expect(() => parseJevResponse(200, true, '{}')).toThrow(/missing answers/);
    expect(parseJevResponse(200, true, '{"answers":{}}')).toEqual({ answers: {} });
  });

  it('asks over fetch and refuses to run without a key', async () => {
    const bodies: string[] = [];
    const client = new JevClient({
      apiKey: 'k',
      model: 'jev-test',
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        bodies.push(String(init?.body));
        return new Response(JSON.stringify({ answers: { q: { noul: 0.4 } } }), { status: 200 });
      }) as typeof fetch,
    });
    const response = await client.ask('state', { q: { type: 'noul', instructions: 'x' } });
    expect(response.answers.q).toEqual({ noul: 0.4 });
    expect(JSON.parse(bodies[0]!).model).toBe('jev-test');

    const keyless = new JevClient({ apiKey: '' });
    await expect(keyless.ask('s', {})).rejects.toThrow(/TYPESAFE_API_KEY/);
    await expect(
      compactMessages(transcript(), { apiKey: '', preserveRecentMessages: 1 }),
    ).rejects.toThrow(/TYPESAFE_API_KEY/);
  });

  it('sends an Azure call to the derived URL with its deployment and api-key header', async () => {
    const calls: { url: string | URL | Request; init?: RequestInit }[] = [];
    const client = new JevClient({
      provider: ' Azure ',
      apiKey: 'azure-key',
      baseUrl: 'https://contoso.services.ai.azure.com/api/projects/my-project',
      model: 'my-decision',
      fetch: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify({ answers: { q: { noul: 0.7 } } }), { status: 200 });
      }) as typeof fetch,
    });

    const response = await client.ask('state', { q: { type: 'noul', instructions: 'x' } });
    expect(response.answers.q).toEqual({ noul: 0.7 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://contoso.services.ai.azure.com/providers/microsoft/v1/systemone',
    );
    expect(calls[0]?.init?.headers).toEqual({
      'api-key': 'azure-key',
      'content-type': 'application/json',
    });
    expect(JSON.parse(String(calls[0]?.init?.body)).model).toBe('my-decision');
  });

  it('uses only the configured provider’s environment key', async () => {
    const previousAzure = process.env.AZURE_API_KEY;
    const previousTypeSafe = process.env.TYPESAFE_API_KEY;
    const inits: (RequestInit | undefined)[] = [];
    let fetchCalls = 0;
    const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
      fetchCalls += 1;
      inits.push(init);
      return new Response(JSON.stringify({ answers: {} }), { status: 200 });
    }) as typeof fetch;

    try {
      delete process.env.AZURE_API_KEY;
      process.env.TYPESAFE_API_KEY = 'typesafe-only';
      const missing = new JevClient({
        provider: 'azure',
        baseUrl: 'https://contoso.services.ai.azure.com',
        model: 'my-decision',
        fetch: fetcher,
      });
      await expect(missing.ask('state', {})).rejects.toThrow(
        'AZURE_API_KEY is not configured',
      );
      expect(fetchCalls).toBe(0);

      process.env.AZURE_API_KEY = 'azure-env-key';
      const configured = new JevClient({
        provider: 'azure',
        baseUrl: 'https://contoso.services.ai.azure.com',
        model: 'my-decision',
        fetch: fetcher,
      });
      await configured.ask('state', {});
      expect(fetchCalls).toBe(1);
      expect(inits[0]?.headers).toMatchObject({ 'api-key': 'azure-env-key' });
    } finally {
      if (previousAzure === undefined) delete process.env.AZURE_API_KEY;
      else process.env.AZURE_API_KEY = previousAzure;
      if (previousTypeSafe === undefined) delete process.env.TYPESAFE_API_KEY;
      else process.env.TYPESAFE_API_KEY = previousTypeSafe;
    }
  });

  it('compacts through Azure within clamped request budgets using returned noul values', async () => {
    const messages: Message[] = [message('user', 'context '.repeat(8_000))];
    for (let i = 0; i < 250; i += 1) {
      messages.push(
        call(`tool-${i}`, 'Read', { file_path: `src/${i}.ts` }, 'x'.repeat(200)),
        result(`tool-${i}`, 'x'.repeat(200)),
      );
    }
    const bodies: string[] = [];
    const output = await compactMessages(messages, {
      provider: 'azure',
      apiKey: 'azure-key',
      baseUrl: 'https://contoso.services.ai.azure.com',
      model: 'my-decision',
      maxRequestTokens: 30_000,
      preserveRecentMessages: 0,
      fetch: (async (_url: string | URL | Request, init?: RequestInit) => {
        const body = String(init?.body);
        bodies.push(body);
        const { questions } = JSON.parse(body) as { questions: Record<string, unknown> };
        const answers = Object.fromEntries(
          Object.keys(questions).map((name) => [
            name,
            { noul: name === 'call_t1' || name === 'result_t1' ? 0.9 : 0.1 },
          ]),
        );
        return new Response(JSON.stringify({ answers }), { status: 200 });
      }) as typeof fetch,
    });

    expect(bodies.length).toBeGreaterThan(1);
    expect(bodies.every((body) => estimateTokens(body) <= 24_000)).toBe(true);
    expect(output.stats.stateTokens).toBeLessThanOrEqual(20_000);
    expect(output.decisions[0]).toMatchObject({ id: 't1', action: 'keep' });
    expect(output.decisions[1]).toMatchObject({ id: 't2', action: 'drop_call' });
  });
});
