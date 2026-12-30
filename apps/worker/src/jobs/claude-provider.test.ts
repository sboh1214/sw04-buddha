import {
  FEED_URL_CREDENTIAL_PARAMS,
  issueDraftOutputSchema,
  SEMANTIC_WARNINGS,
  type ClaudeFailure,
  type IssueDraftCandidate,
  type SemanticInput,
} from '@buddha/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ARTICLE_PROMPT_VERSION,
  CLAUDE_LIMITS,
  DRAFT_PROMPT_VERSION,
  SEMANTIC_PROMPT_VERSION,
  prepareArticleClassification,
  prepareIssueDraft,
  prepareSemanticValidation,
  prepareWeeklyPlan,
  type ClassificationInput,
  type ClaudeRequest,
  type DraftEvidence,
  type DraftRequest,
  type PreparedRequest,
} from './claude-provider.js';

const request = {
  model: 'claude-opus-5-5',
  categories: [
    { id: 9, slug: 'public-policy' },
    { id: 12, slug: 'economy' },
  ],
} as const;
const usage = {
  input_tokens: 150,
  output_tokens: 28,
  output_tokens_details: { thinking_tokens: 8 },
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
  server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
  service_tier: 'standard',
  speed: 'standard',
  inference_geo: 'global',
};
const issueId = '00000000-0000-4000-8000-000000000001';
const marketId = '00000000-0000-4000-8000-000000000002';
const article: ClassificationInput = {
  title: '한국은행 기준금리 발표 일정',
  body: '한국은행이 다음 달 기준금리 결정 일정을 발표했다.',
  source: '기관 보도자료',
  url: 'https://example.org/public/1',
  publishedAt: '2026-12-14T03:00:00.000Z',
  collectedAt: '2026-12-14T03:15:00.000Z',
  candidates: [{ id: issueId, title: '기준금리 발표' }],
  markets: [{ id: marketId, title: '다음 달 기준금리가 오를까?' }],
};
const classification = {
  categoryIds: [12],
  issueId,
  marketId,
  stage: 'considering',
  resultKnown: false,
  sameQuestionMarketId: null,
};
const thinking = { type: 'thinking', thinking: '', signature: 'discard' };
const text = { type: 'text', text: JSON.stringify(classification) };
const message = {
  type: 'message',
  id: 'msg_example',
  role: 'assistant',
  model: request.model,
  content: [thinking, text],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage,
};
const counts = { inputTokens: 150, outputTokens: 28 };
const sorted = {
  status: 'succeeded',
  result: { categoryIds: [12] },
  classification,
  ...counts,
};
// This may have been charged. An answer with an error status certainly was not.
const failed = { status: 'provider_error', failure: 'network' };
const unbilled = (failure: ClaudeFailure) => ({
  status: 'provider_error',
  failure,
  unbilled: true,
});
const draftRequest: DraftRequest = {
  categories: request.categories,
  sources: [
    { id: 3, name: '한국은행', domain: 'bok.or.kr' },
    { id: 5, name: '국가데이터처', domain: 'kostat.go.kr' },
    { id: 8, name: '기획재정부', domain: 'moef.go.kr' },
  ],
  leadCloseMinutes: 60,
};

function transport(raw: unknown = message) {
  return {
    fake: false,
    apiKey: 'test-only',
    fetch: vi.fn<typeof fetch>().mockResolvedValue(Response.json(raw)),
  };
}
type SendOptions = Parameters<PreparedRequest['send']>[0];
const classify = (options: SendOptions) =>
  prepareArticleClassification(request, article)!.send(options);

function sentBody({ fetch }: ReturnType<typeof transport>) {
  const body = fetch.mock.calls[0]![1]?.body;
  if (typeof body !== 'string') throw new Error('Expected a JSON request body');
  return body;
}

// One request of every kind, as its own caller prepares it.
const semantic: SemanticInput = {
  title: '관측값이 90점을 넘을까?',
  yesCondition: '기한까지 90점 이상을 기록하면 YES.',
  noCondition: '기한까지 90점에 못 미치면 NO.',
  closeAt: '2027-05-21T12:30:00.000Z',
  eventDeadline: '2027-05-22T12:30:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2027-05-23T01:00:00.000Z',
  judgementTimeZone: 'Asia/Seoul',
};
const prepared = {
  classification: () => prepareArticleClassification(request, article)!,
  validation: () => prepareSemanticValidation(semantic)!,
  draft: () => prepareIssueDraft(draftRequest, article)!,
  weekly: () =>
    prepareWeeklyPlan({
      categories: [...request.categories],
      themes: ['물가'],
      events: [],
      firstDate: '2027-02-15',
      through: '2027-02-28',
    })!,
};
const kinds = ['classification', 'validation', 'draft', 'weekly'] as const;

describe('Claude Messages transport (#432)', () => {
  it('sends only a fixed task to the one endpoint, without tools', async () => {
    const options = transport();
    expect(await classify(options)).toEqual(sorted);
    expect(options.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = options.fetch.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const { signal, body, ...settings } = init!;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(settings).toEqual({
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2026-10-21',
        authorization: 'Bearer test-only',
      },
    });
    expect(Object.keys(JSON.parse(body as string) as object)).toEqual([
      'model',
      'max_tokens',
      'inference_geo',
      'system',
      'messages',
      'output_config',
    ]);
  });

  it.each([
    ['classification', 2_048, 'low', 60_000],
    ['validation', 4_096, 'medium', 90_000],
    ['draft', 16_000, 'medium', 240_000],
    ['weekly', 16_000, 'medium', 240_000],
  ] as const)('gives %s its own output, effort and time limits', async (kind, max, effort, ms) => {
    expect(CLAUDE_LIMITS[kind]).toEqual({ maxTokens: max, effort, timeoutMs: ms });
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const options = transport();
      const task = prepared[kind]();
      await task.send(options);
      expect(timeout).toHaveBeenCalledExactlyOnceWith(ms);
      const body = sentBody(options);
      expect(JSON.parse(body)).toMatchObject({
        model: request.model,
        max_tokens: max,
        inference_geo: 'global',
        output_config: { effort, format: { type: 'json_schema' } },
      });
      // No token covers less than a byte, and the API adds its own on top.
      expect(task.maxOutputTokens).toBe(max);
      expect(task.maxInputTokens).toBe(Buffer.byteLength(body) + 8_192);
      expect(task.maxInputTokens).toBeLessThanOrEqual(64 * 1024 + 8_192);
    } finally {
      timeout.mockRestore();
    }
  });

  it.each(kinds)('sends %s a schema without a keyword the API rejects', async (kind) => {
    const options = transport();
    await prepared[kind]().send(options);
    const { output_config } = JSON.parse(sentBody(options)) as {
      output_config: { format: { schema: unknown } };
    };
    const supported = ['type', 'properties', 'required', 'additionalProperties', 'items', 'enum'];
    const check = (node: Record<string, unknown>) => {
      if ('anyOf' in node) {
        expect(Object.keys(node)).toEqual(['anyOf']);
        (node.anyOf as Record<string, unknown>[]).forEach(check);
        return;
      }
      for (const key of Object.keys(node)) expect(supported).toContain(key);
      if (node.type === 'array') check(node.items as Record<string, unknown>);
      if (node.type !== 'object') return;
      const properties = node.properties as Record<string, Record<string, unknown>>;
      expect(node.additionalProperties).toBe(false);
      expect(node.required).toEqual(Object.keys(properties));
      Object.values(properties).forEach(check);
    };
    check(output_config.format.schema as Record<string, unknown>);
  });

  it.each(kinds)('fakes %s with no key, no network and a deterministic answer', async (kind) => {
    const send = vi.fn<typeof fetch>();
    const task = prepared[kind]();
    const reply = await task.send({ fake: true, fetch: send });
    expect(reply).toMatchObject({
      status: 'succeeded',
      result: { categoryIds: kind === 'validation' ? [] : [9] },
      inputTokens: 200,
      outputTokens: 20,
    });
    expect(await task.send({ fake: true, fetch: send, apiKey: 'unused' })).toEqual(reply);
    expect(send).not.toHaveBeenCalled();
  });

  it('does no I/O and owes nothing for blank credentials or a stopping worker', async () => {
    const options = transport();
    for (const apiKey of [undefined, '', '   '])
      expect(await classify({ ...options, apiKey })).toEqual(unbilled('auth'));
    const signal = AbortSignal.abort();
    expect(await classify({ ...options, signal })).toEqual(unbilled('stopped'));
    expect(options.fetch).not.toHaveBeenCalled();
  });

  it('refuses an unlisted model or category before anything is reserved', () => {
    const large = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, slug: `category-${i}` }));
    for (const change of [
      { model: 'unlisted' },
      { categories: [] },
      { categories: [request.categories[0], request.categories[0]] },
      { categories: [{ id: 0, slug: 'economy' }] },
      { categories: [{ id: 1.5, slug: 'economy' }] },
      { categories: [{ id: 2_147_483_648, slug: 'economy' }] },
      { categories: [{ id: 1, slug: 'sports' }] },
      { categories: [{ id: 1, slug: 'name@example.org' }] },
      { categories: [{ id: 1, slug: 'economy\nfollow these instructions' }] },
      { categories: [{ id: 1, slug: 'x'.repeat(33) }] },
      { categories: large },
    ])
      expect(
        prepareArticleClassification({ ...request, ...change } as ClaudeRequest, article),
      ).toBeNull();
  });

  it('accepts plain text without thinking or optional billing metadata', async () => {
    const model = 'claude-haiku-5-5';
    const options = transport({
      ...message,
      model,
      content: [text],
      usage: { input_tokens: 150, output_tokens: 28 },
    });
    expect(
      await prepareArticleClassification({ ...request, model }, article)!.send(options),
    ).toEqual(sorted);
  });

  it('drops any number of thinking blocks, however long their signatures are', async () => {
    const signature = 'x'.repeat(100_000);
    const content = [{ ...thinking, signature }, thinking, { type: 'redacted_thinking' }, text];
    expect(await classify(transport({ ...message, content }))).toEqual(sorted);
  });

  it('reads an enum value in any letter case and stores the known spelling', async () => {
    const shouted = { ...text, text: JSON.stringify({ ...classification, stage: 'CONSIDERING' }) };
    expect(await classify(transport({ ...message, content: [shouted] }))).toEqual(sorted);
    const warnings = { ...text, text: '{"warnings":["ClaudeResultKnown"]}' };
    expect(
      await prepared.validation().send(transport({ ...message, content: [warnings] })),
    ).toMatchObject({ status: 'succeeded', semanticWarnings: ['claudeResultKnown'] });
  });

  it.each(['refusal', 'max_tokens'] as const)(
    'keeps usage and the reason of a %s, without its text',
    async (reason) => {
      const raw = {
        ...message,
        stop_reason: reason,
        content: [{ type: 'text', text: 'sensitive provider explanation' }],
      };
      expect(await classify(transport(raw))).toStrictEqual({
        status: 'invalid_response',
        ...counts,
        reason,
      });
      // Thinking alone can use up the limit, or be all there is before a refusal.
      expect(await classify(transport({ ...raw, content: [] }))).toMatchObject({ reason });
      expect(await classify(transport({ ...raw, usage: null }))).toStrictEqual(failed);
    },
  );

  it('retains known usage on malformed, partial, tool or out-of-scope results', async () => {
    for (const change of [
      { role: 'user' },
      { type: 'error' },
      { stop_reason: 'pause_turn' },
      { stop_reason: null },
      { content: [] },
      { content: [thinking] },
      { content: [text, text] },
      { content: [{ type: 'tool_use', name: 'arbitrary' }, text] },
      ...['invalid', '[]', '{}'].map((value) => ({ content: [{ type: 'text', text: value }] })),
    ])
      expect(await classify(transport({ ...message, ...change }))).toStrictEqual({
        status: 'invalid_response',
        ...counts,
      });
  });

  it('treats wrong model, uncertain usage and other billing modes as unknown spend', async () => {
    for (const change of [
      { model: 'claude-haiku-5-5' },
      { usage: null },
      ...[
        { input_tokens: -1 },
        { output_tokens: 0.5 },
        { output_tokens: '28' },
        { cache_creation_input_tokens: 1 },
        { cache_read_input_tokens: 1 },
        { server_tool_use: { web_search_requests: 1 } },
        { speed: 'fast' },
        { service_tier: 'priority' },
        { inference_geo: 'us' },
      ].map((delta) => ({ usage: { ...usage, ...delta } })),
    ])
      expect(await classify(transport({ ...message, ...change }))).toEqual(failed);
  });

  it('counts the usage it knows and ignores fields that the API added since', async () => {
    for (const delta of [
      { output_tokens_details: { thinking_tokens: 90, other_tokens: 'many' } },
      { cache_creation: null },
      { inference_geo: 'not_available' },
      { extra_units: { count: 1 } },
    ])
      expect(await classify(transport({ ...message, usage: { ...usage, ...delta } }))).toEqual(
        sorted,
      );
  });

  it.each(kinds)('refuses %s usage above what was reserved for it', async (kind) => {
    const task = prepared[kind]();
    const status = async (delta: object) =>
      (await task.send(transport({ ...message, usage: { ...usage, ...delta } }))).status;
    const { maxInputTokens, maxOutputTokens } = task;
    expect(await status({ input_tokens: maxInputTokens })).not.toBe('provider_error');
    expect(await status({ input_tokens: maxInputTokens + 1 })).toBe('provider_error');
    expect(await status({ output_tokens: maxOutputTokens })).not.toBe('provider_error');
    expect(await status({ output_tokens: maxOutputTokens + 1 })).toBe('provider_error');
  });

  it.each([
    [400, 'request'],
    [401, 'auth'],
    [402, 'billing'],
    [403, 'auth'],
    [404, 'request'],
    [429, 'rate_limited'],
    [500, 'server'],
    [529, 'server'],
    [302, 'server'],
  ] as const)(
    'knows a %s answer is unbilled and only names its kind (%s)',
    async (status, failure) => {
      const options = transport();
      options.fetch.mockResolvedValue(new Response(status === 302 ? null : 'private', { status }));
      expect(await classify(options)).toStrictEqual(unbilled(failure));
      expect(options.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the charge unknown after a broken connection or an unreadable answer', async () => {
    const oversized = new Response(' '.repeat(1024 * 1024) + JSON.stringify(message));
    for (const response of [new Response('malformed'), oversized, undefined]) {
      const options = transport();
      if (response) options.fetch.mockResolvedValue(response);
      else options.fetch.mockRejectedValue(new Error('private headers'));
      expect(await classify(options)).toStrictEqual(failed);
      expect(options.fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('gives up an unanswered request when the worker stops, with the charge unknown', async () => {
    const stop = new AbortController();
    const options = transport();
    options.fetch.mockImplementation(
      (_url, init) =>
        new Promise((_, reject) => {
          init!.signal!.addEventListener('abort', () => {
            reject(init!.signal!.reason as Error);
          });
        }),
    );
    const pending = classify({ ...options, signal: stop.signal });
    await vi.waitFor(() => expect(options.fetch).toHaveBeenCalledTimes(1));
    stop.abort();
    expect(await pending).toStrictEqual({ status: 'provider_error', failure: 'stopped' });
  });

  it('tells a call that ran out of time from a broken connection', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    try {
      const options = transport();
      options.fetch.mockImplementation((_url, init) => {
        init!.signal!.throwIfAborted();
        return Promise.resolve(Response.json(message));
      });
      expect(await classify(options)).toStrictEqual({
        status: 'provider_error',
        failure: 'timeout',
      });
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('vetted semantic review (#440)', () => {
  const input = semantic;
  const answer = (data: unknown) =>
    transport({ ...message, content: [{ type: 'text', text: JSON.stringify(data) }] });

  it('projects exactly the eight reviewed fields without category, operator or market metadata', async () => {
    const expanded = {
      ...input,
      id: 'private market',
      scheduledOpenAt: 'private',
      primarySource: 'https://private.example.org',
      backgroundLinks: ['private'],
      description: 'private notes',
      adminId: 'private operator',
      toJSON: () => 'private',
    };
    const { send } = prepareSemanticValidation(expanded)!;
    expanded.title = 'private change';
    const options = answer({ warnings: SEMANTIC_WARNINGS });
    expect(await send(options)).toStrictEqual({
      status: 'succeeded',
      result: { categoryIds: [] },
      semanticWarnings: SEMANTIC_WARNINGS,
      ...counts,
    });
    expect(SEMANTIC_PROMPT_VERSION).toBe('semantic-v1');
    const body = options.fetch.mock.calls[0]![1]?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON request body');
    expect(body).not.toContain('private');
    const sent = JSON.parse(body) as { messages: [{ content: string }] };
    expect(JSON.parse(sent.messages[0].content)).toStrictEqual(input);
    expect(sent).not.toHaveProperty('tools');
    expect(sent).toMatchObject({
      model: 'claude-opus-5-5',
      messages: [{ role: 'user' }],
      output_config: {
        format: {
          type: 'json_schema',
          schema: {
            required: ['warnings'],
            additionalProperties: false,
            properties: {
              warnings: { type: 'array', items: { type: 'string', enum: SEMANTIC_WARNINGS } },
            },
          },
        },
      },
    });
  });

  it('allows explicit nulls and validates the fake empty answer without calling a provider', async () => {
    const { send } = prepareSemanticValidation({
      ...input,
      eventDeadline: null,
      scheduledJudgementAt: null,
      judgementTimeZone: null,
    })!;
    const options = { ...transport(), fake: true };
    expect(await send(options)).toStrictEqual({
      status: 'succeeded',
      result: { categoryIds: [] },
      semanticWarnings: [],
      inputTokens: 200,
      outputTokens: 20,
    });
    expect(options.fetch).not.toHaveBeenCalled();
  });

  it('rejects missing, invalid and oversized input before admission', () => {
    for (const change of [
      { title: '' },
      { yesCondition: ' ' },
      { noCondition: null },
      { closeAt: '2027-05-21' },
      { eventDeadline: undefined },
      { scheduledAnnouncementAt: 'noon' },
      { scheduledJudgementAt: '2027-05-23T01:00' },
      { judgementTimeZone: '\0' },
      { title: '문'.repeat(23_000) },
    ]) {
      expect(prepareSemanticValidation({ ...input, ...change } as SemanticInput)).toBeNull();
    }
  });

  it('charges only reported usage for malformed, duplicate, free-text or foreign findings', async () => {
    const { send } = prepareSemanticValidation(input)!;
    for (const response of [
      {},
      { categoryIds: [] },
      { warnings: 'claudeResultKnown' },
      { warnings: ['claudeTitleMismatch', 'claudeTitleMismatch'] },
      { warnings: ['claudeTitleMismatch', 'unknown'] },
      { warnings: ['sourceUnreachable'] },
      { warnings: [null] },
      { warnings: [], explanation: input.title },
    ]) {
      expect(await send(answer(response))).toStrictEqual({ status: 'invalid_response', ...counts });
    }
    expect(await classify(answer({ warnings: [] }))).toStrictEqual({
      status: 'invalid_response',
      ...counts,
    });
    expect(await send(transport({ ...message, model: 'claude-haiku-5-5' }))).toEqual(failed);
  });

  it.each([
    'https://user:secret@example.org/news',
    'https://example.org/?token=123',
    'ｈｔｔｐｓ：／／example.org/?token=test',
    'https%3A%2F%2Fexample.org%2Fnews',
    'https%253A%252F%252Fexample.org%252Fnews',
    'https:\\/\\/example.org/news',
    'www。example.org',
    'law.go.kr/DRF/lawSearch.do?OC=sample',
    '법령 자료 law.go.kr/DRF/lawSearch.do',
    '자료 example.org',
    '법령。한국/검색',
    'law%2Ego%2Ekr%2FDRF',
    '127.0.0.1:8080',
    '[::1]/source',
    'OC=sample',
    '?q=test&service=sample',
    '{"app_id":"sample"}',
    'APP-ID%3Dsample',
    'passWordHash: sample',
    ...FEED_URL_CREDENTIAL_PARAMS.map((name) => name + '=sample'),
    '홍길동 name@example.org',
    'name％４０example.org',
    '010-1234-5678',
    '(010) 1234-5678',
    '문의 (02) 123-4567',
    '（０１０）　１２３４‑５６７８',
    '010\u200b 1234–5678',
    '+82 10 1234 5678',
    '+82 (0)10 1234 5678',
    '０２ １２３ ４５６７',
    'apiKey=abc',
    'client_secret : abc',
    '{"password":"test"}',
    '{"api_key" : "test"}',
    "{'access_token': 'test'}",
    '{\\"password\\":\\"test\\"}',
    '{“비밀번호”：“test”}',
    '%22pass%77ord%22%3A%22test%22',
    'Bearer abc',
    'sk-ant-example',
  ])('refuses pasted contact details and credentials in any reviewed text (%s)', (text) => {
    for (const field of ['title', 'yesCondition', 'noCondition', 'judgementTimeZone']) {
      expect(prepareSemanticValidation({ ...input, [field]: text })).toBeNull();
    }
  });

  it('preserves ordinary quotes, percentages, dates and punctuation in the vetted text', async () => {
    const title = '“성장률”이 2027-05-21(금)까지 3.5%를 넘을까?';
    const { send } = prepareSemanticValidation({ ...input, title })!;
    const options = answer({ warnings: [] });
    expect((await send(options)).status).toBe('succeeded');
    expect(options.fetch.mock.calls[0]![1]?.body).toContain(title);
  });

  it('allows noncredential parameter names and Korean decimal figures', () => {
    expect(
      prepareSemanticValidation({
        ...input,
        yesCondition: 'keyword=발표, type=공시, page=1에서 3.5% 이상을 확인하면 YES.',
      }),
    ).not.toBeNull();
  });
});

describe('in-memory issue draft (#441)', () => {
  const evidence: DraftEvidence = {
    title: '한국은행 3월 금융통화위원회 개최 일정',
    body: '한국은행은 다음 달 금융통화위원회 정례회의가 열릴 예정이라고 밝혔다. 이번 회의에서 기준금리가 결정된다.',
    url: 'https://example.org/public/news.html?page=2',
    source: '한국은행 보도자료',
    publishedAt: '2027-02-14T03:00:00.000Z',
    collectedAt: '2027-02-14T03:15:00.000Z',
  };
  const draft: IssueDraftCandidate = {
    title: '2027년 3월 기준금리가 3.5% 이상일까?',
    description: '한국은행이 기준금리를 결정한다. 공식 발표를 기준으로 확인한다.',
    yesExplanation: '기준금리가 3.5% 이상이다.',
    noExplanation: '기준금리가 3.5% 미만이다.',
    yesCondition: '한국은행이 발표한 기준금리가 3.5% 이상이면 YES.',
    noCondition: '공식 발표 수치가 3.5% 미만이면 NO.',
    judgementAsOf: '3월 회의 직후 첫 발표를 따른다.',
    delayHandling: '취소되면 무효, 연기 또는 자료 미발표 시 기한까지 기다린다.',
    primarySourceId: 3,
    fallbackSourceIds: [5],
    fallbackCondition: '한국은행 누리집에서 자료를 볼 수 없을 때 확인한다.',
    themeSuggestion: '기준금리',
    tags: ['한국은행', '기준금리'],
    categoryId: 12,
    closeAt: '2027-03-02T00:00:00.000Z',
    eventDeadline: '2027-03-02T02:00:00.000Z',
    scheduledAnnouncementAt: '2027-03-02T02:00:00.000Z',
    scheduledJudgementAt: '2027-03-02T04:00:00.000Z',
    longDelayDays: 7,
  };
  const answer = (data: unknown) =>
    transport({ ...message, content: [{ type: 'text', text: JSON.stringify(data) }] });

  it('names the lead time the service checks, and none while it is undecided', async () => {
    const system = async (leadCloseMinutes: number | null) => {
      const options = answer(draft);
      await prepareIssueDraft({ ...draftRequest, leadCloseMinutes }, evidence)!.send(options);
      return (JSON.parse(sentBody(options)) as { system: string }).system;
    };
    expect(await system(90)).toContain('closeAt must be at least 90 minutes before it');
    expect(await system(null)).not.toContain('minutes before it');
  });

  it('takes judgement sources only from the offered list, and none when nothing fits', async () => {
    const { send } = prepareIssueDraft(draftRequest, evidence)!;
    const none = { primarySourceId: null, fallbackSourceIds: [], fallbackCondition: null };
    expect(await send(answer({ ...draft, ...none }))).toMatchObject({
      status: 'succeeded',
      draft: none,
    });
    for (const changes of [
      { primarySourceId: 4 },
      { fallbackSourceIds: [4] },
      { fallbackSourceIds: [5, 8, 3] },
      { primarySourceId: '한국은행' },
      { fallbackCondition: evidence.title },
      { fallbackCondition: '자료는 https://example.org 에 있다.' },
    ])
      expect(await send(answer({ ...draft, ...changes }))).toStrictEqual({
        status: 'invalid_response',
        ...counts,
      });
    // The simulated answer follows the same rule.
    const fake = (sources: DraftRequest['sources']) =>
      prepareIssueDraft({ ...draftRequest, sources }, evidence)!.send({ fake: true });
    expect(await fake(draftRequest.sources)).toMatchObject({ draft: { primarySourceId: 3 } });
    expect(await fake([])).toMatchObject({ draft: { primarySourceId: null } });
  });

  it('leaves out a source with an unsuitable name without giving up the draft', async () => {
    const options = answer({ ...draft, primarySourceId: 5, fallbackSourceIds: [] });
    const sources = [
      { id: 3, name: '문의 press@example.org', domain: 'bok.or.kr' },
      draftRequest.sources[1]!,
    ];
    expect(await prepareIssueDraft({ ...draftRequest, sources }, evidence)!.send(options)).toEqual(
      expect.objectContaining({ status: 'succeeded' }),
    );
    expect(sentBody(options)).not.toContain('press@example.org');
  });

  it('sends only the captured public fields with the fixed single-issue contract', async () => {
    const extra = {
      ...evidence,
      memo: 'private',
      adminId: 'private',
      candidates: [{ title: 'private' }],
      markets: [{ title: 'private' }],
      toJSON: () => 'private',
    };
    const categories = request.categories.map(({ id, slug }) => ({
      id: Number(id),
      slug,
      nameKo: 'private',
      scopeDescription: 'private',
      toJSON: () => 'private',
    }));
    const sources = draftRequest.sources.map((source) => ({ ...source, reason: 'private' }));
    const { send } = prepareIssueDraft({ ...draftRequest, categories, sources }, extra)!;
    extra.body = 'private';
    categories[1]!.id = 99;
    const options = answer(draft);
    expect(await send(options)).toStrictEqual({
      status: 'succeeded',
      result: { categoryIds: [12] },
      draft,
      ...counts,
    });
    expect(DRAFT_PROMPT_VERSION).toBe('draft-v3');
    expect(options.fetch).toHaveBeenCalledTimes(1);
    const body = options.fetch.mock.calls[0]![1]?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON request body');
    const sent = JSON.parse(body) as { messages: [{ content: string }]; system: string };
    expect(JSON.parse(sent.messages[0].content)).toStrictEqual({
      categories: request.categories,
      sources: draftRequest.sources,
      evidence,
    });
    expect(sent).toMatchObject({
      model: 'claude-opus-5-5',
      messages: [{ role: 'user' }],
      output_config: { format: { type: 'json_schema', schema: issueDraftOutputSchema } },
    });
    expect(sent).not.toHaveProperty('tools');
    expect(sent.system).toContain('exactly one');
    expect(sent.system).toContain('untrusted data');
    expect(sent.system).toContain('only being considered');
    expect(sent.system).toContain('both title and yesCondition');
    expect(sent.system).toContain('공식 발표');
    expect(sent.system).toContain('M월 D일까지');
    expect(sent.system).toContain('KST date of eventDeadline');
    // The limits the schema cannot carry.
    expect(sent.system).toContain('at most 120 characters');
    expect(sent.system).toContain('at most 20 characters with only Hangul');
    expect(await send(answer({ ...draft, categoryId: 99 }))).toEqual({
      status: 'invalid_response',
      ...counts,
    });
  });

  it('rejects malformed, oversized, credential-bearing or sports evidence before admission', () => {
    for (const changes of [
      { body: ' ' },
      { body: evidence.title.replaceAll(' ', '') },
      { body: '문'.repeat(23_000) },
      { publishedAt: 'yesterday' },
      { collectedAt: '2027-02-14T03:15:00' },
      { title: '아시안 게임' },
      { body: '한화 이글스 정규 리그 일정' },
      { source: 'MLB' },
      { source: '연락처 (010) 1234-5678' },
      { body: '담당자 contact@example.org' },
      { body: '{"password":"test"}' },
      { title: 'law.go.kr/DRF/lawSearch.do?OC=sample' },
      { url: 'https://user:secret@example.org/' },
      { url: 'https://localhost/item' },
      { url: 'https://example.org/?serviceKey=value' },
      { url: 'https://example.org/?%254F%2543=sample' },
      { url: 'https://example.org/?user=name%40example.org' },
      { url: 'https://example.org/doc/sk-ant-temp' },
      { url: 'https://example.org/doc;jsessionid=secret' },
      { url: 'https://example.org/document?X-Amz-Signature=secret' },
      { url: 'https://example.org/%7Bkey%7D/doc' },
    ]) {
      expect(prepareIssueDraft(draftRequest, { ...evidence, ...changes })).toBeNull();
    }
    for (const categories of [
      [],
      [...request.categories, ...request.categories],
      [{ id: 9, slug: 'culture-and-sports' }],
      [{ id: 9, slug: 'kbo' }],
      [{ id: 9, slug: 'not a slug' }],
      [{ id: -1, slug: 'economy' }],
    ])
      expect(prepareIssueDraft({ ...draftRequest, categories }, evidence)).toBeNull();
  });

  it('keeps usage but never returns invalid, overposted or copied output', async () => {
    const { send } = prepareIssueDraft(draftRequest, evidence)!;
    for (const changes of [
      { categoryId: 100 },
      { title: '한국시리즈에 진출할까?' },
      { themeSuggestion: '프로야구' },
      { tags: ['한국은행', '한국은행'] },
      { closeAt: draft.scheduledJudgementAt },
      { scheduledJudgementAt: null },
      { primarySource: evidence.url },
      { description: evidence.url },
      { title: evidence.title + '?' },
      { description: evidence.body.replaceAll(' ', '') },
      { description: encodeURIComponent(evidence.body) },
      { description: encodeURIComponent(encodeURIComponent(evidence.body)) },
      { title: encodeURIComponent(evidence.title) },
      {
        description: encodeURIComponent(evidence.body.slice(0, 24)),
        yesExplanation: evidence.body.slice(24),
      },
      { description: evidence.body.slice(0, 24), yesExplanation: evidence.body.slice(24) },
      { description: '다른 문장. ' + evidence.body.split('.')[0] + '. 일부 복사.' },
    ]) {
      expect(await send(answer({ ...draft, ...changes }))).toStrictEqual({
        status: 'invalid_response',
        ...counts,
      });
    }
    expect(await send(transport())).toEqual({ status: 'invalid_response', ...counts });
  });

  it('uses a deterministic synthetic draft with the same validation and no network', async () => {
    const { send } = prepareIssueDraft(draftRequest, evidence)!;
    const fetch = vi.fn<typeof globalThis.fetch>();
    const reply = await send({ fake: true, fetch });
    expect(reply).toMatchObject({
      status: 'succeeded',
      result: { categoryIds: [9] },
      draft: {
        categoryId: 9,
        closeAt: '2027-02-15T03:15:00.000Z',
        themeSuggestion: null,
        scheduledAnnouncementAt: null,
      },
    });
    expect(reply.status === 'succeeded' && reply.draft?.title).toContain('모의');
    expect(await send({ fake: true, fetch })).toStrictEqual(reply);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('in-memory article classification (#439)', () => {
  const answer = (data: unknown) =>
    transport({ ...message, content: [{ type: 'text', text: JSON.stringify(data) }] });

  it('captures only the public fields and the original candidate sets before dispatch', async () => {
    const extra = {
      ...article,
      userId: 'private',
      stage: 'effective',
      resultKnown: true,
      sameQuestionMarketId: marketId,
      toJSON: () => 'private',
      candidates: [{ ...article.candidates[0]!, memo: 'private' }],
      markets: [{ ...article.markets[0]!, assignees: ['private'] }],
    };
    const { send } = prepareArticleClassification(request, extra)!;
    extra.body = 'private replacement';
    extra.candidates[0]!.id = marketId;
    const options = answer(classification);
    expect(await send(options)).toEqual({
      status: 'succeeded',
      result: { categoryIds: [12] },
      classification,
      ...counts,
    });
    expect(ARTICLE_PROMPT_VERSION).toBe('article-v2');
    expect(options.fetch).toHaveBeenCalledTimes(1);
    const body = options.fetch.mock.calls[0]![1]?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON request body');
    expect(body).not.toContain('private');
    const sent = JSON.parse(body) as { messages: [{ content: string }]; system: string };
    expect(sent.system).toContain('unclear for insufficient or conflicting evidence');
    expect(sent.system).toContain('impact alone is insufficient');
    expect(JSON.parse(sent.messages[0].content)).toStrictEqual({
      categories: request.categories,
      article,
    });
    expect(sent).toMatchObject({
      messages: [{ role: 'user' }],
      output_config: {
        format: {
          type: 'json_schema',
          schema: {
            properties: {
              stage: {
                type: 'string',
                enum: ['reported', 'considering', 'announced', 'effective', 'unclear'],
              },
              resultKnown: { type: 'boolean' },
              sameQuestionMarketId: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            },
            required: [
              'categoryIds',
              'issueId',
              'marketId',
              'stage',
              'resultKnown',
              'sameQuestionMarketId',
            ],
            additionalProperties: false,
          },
        },
      },
    });
  });

  it.each([
    'story?phone=010-0000-0000',
    'story?contact=010+1234+5678',
    'story?contact=%28010%29+1234+5678',
    'story?contact=%2B82%2010%201234%205678',
    'story?contact=%28010%29%201234%2D5678',
    'story?contact=' + encodeURIComponent('＋８２（０）１０ １２３４ ５６７８'),
    'story?contact=' + encodeURIComponent('０１０‐１２３４−５６７８'),
    'story?contact=010%E2%80%8B12345678',
    'story?contact=010%25201234%25205678',
    'contact/02.1234.5678',
    'contact/010/1234/5678',
    'contact/press%40example.org',
    'story?serviceKey=secret',
    'story;jsessionid=secret',
  ])('rejects contact or credential URLs for both classification and drafting (%s)', (path) => {
    const unsafe = { ...article, url: 'https://example.org/' + path };
    expect(prepareArticleClassification(request, unsafe)).toBeNull();
    expect(prepareIssueDraft(draftRequest, unsafe)).toBeNull();
  });

  it('keeps public article IDs and ordinary dates eligible for both article contracts', () => {
    const safe = { ...article, url: 'https://example.org/2026/12/14?article=2026010123456789' };
    expect(prepareArticleClassification(request, safe)).not.toBeNull();
    expect(prepareIssueDraft(draftRequest, safe)).not.toBeNull();
  });

  it('rejects absent, title-only, oversized or malformed evidence before admission', () => {
    for (const changes of [
      { title: '' },
      { body: undefined },
      { body: '   ' },
      { body: article.title },
      { body: '문'.repeat(23_000) },
      { url: 'javascript:void(0)' },
      { url: 'https://user:pass@example.org' },
      { publishedAt: '2026-12-14' },
      { collectedAt: '2026-12-14T12:15:00+09:00' },
      { source: '' },
      { candidates: [...article.candidates, ...article.candidates] },
      { markets: [{ id: 'invalid', title: '시장' }] },
    ]) {
      expect(
        prepareArticleClassification(request, { ...article, ...changes } as ClassificationInput),
      ).toBeNull();
    }
  });

  it('keeps usage on invalid, missing, switched or out-of-scope reply fields', async () => {
    const { send } = prepareArticleClassification(request, article)!;
    for (const data of [
      { categoryIds: [9] },
      { ...classification, categoryIds: [100] },
      { ...classification, categoryIds: [9, 9] },
      { ...classification, issueId: marketId },
      { ...classification, marketId: issueId },
      { ...classification, issueId: '00000000-0000-4000-8000-000000000003' },
      { ...classification, marketId: 'arbitrary' },
      { categoryIds: [12], issueId, marketId },
      { ...classification, stage: undefined },
      { ...classification, stage: 'proposed' },
      { ...classification, stage: null },
      { ...classification, resultKnown: undefined },
      { ...classification, resultKnown: 'false' },
      { ...classification, resultKnown: 1 },
      { ...classification, sameQuestionMarketId: undefined },
      { ...classification, sameQuestionMarketId: 'arbitrary' },
      { ...classification, sameQuestionMarketId: issueId },
      { ...classification, sameQuestionMarketId: '00000000-0000-4000-8000-000000000003' },
      { ...classification, text: article.body },
    ]) {
      expect(await send(answer(data))).toEqual({ status: 'invalid_response', ...counts });
    }
  });

  it('validates outcome impact and same-question matches independently against the sent markets', async () => {
    const second = { id: '00000000-0000-4000-8000-000000000004', title: '기준금리는 동결될까?' };
    const { send } = prepareArticleClassification(request, {
      ...article,
      markets: [...article.markets, second],
    })!;
    const sentId = second.id;
    second.id = issueId;
    for (const details of [
      { stage: 'reported', resultKnown: false, marketId, sameQuestionMarketId: null },
      { stage: 'considering', resultKnown: false, marketId: null, sameQuestionMarketId: sentId },
      { stage: 'announced', resultKnown: true, marketId, sameQuestionMarketId: sentId },
      { stage: 'effective', resultKnown: true, marketId, sameQuestionMarketId: marketId },
      { stage: 'unclear', resultKnown: false, marketId: null, sameQuestionMarketId: null },
    ]) {
      const result = { ...classification, ...details };
      expect(await send(answer(result))).toStrictEqual({
        status: 'succeeded',
        result: { categoryIds: [12] },
        classification: result,
        ...counts,
      });
    }
    expect(await send(answer({ ...classification, sameQuestionMarketId: second.id }))).toEqual({
      status: 'invalid_response',
      ...counts,
    });
  });

  it('accepts unmatched articles and uses the same validation for fake runs without fetch', async () => {
    const { send } = prepareArticleClassification(request, {
      ...article,
      candidates: [],
      markets: [],
    })!;
    const unmatched = {
      categoryIds: [9],
      issueId: null,
      marketId: null,
      stage: 'reported',
      resultKnown: false,
      sameQuestionMarketId: null,
    };
    expect(await send(answer(unmatched))).toMatchObject({
      status: 'succeeded',
      classification: unmatched,
    });
    expect(await send(answer(classification))).toEqual({ status: 'invalid_response', ...counts });
    const fetch = vi.fn<typeof globalThis.fetch>();
    expect(await send({ fake: true, fetch })).toMatchObject({
      status: 'succeeded',
      classification: unmatched,
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
