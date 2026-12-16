import {
  FEED_URL_CREDENTIAL_PARAMS,
  issueDraftOutputSchema,
  SEMANTIC_WARNINGS,
  type IssueDraftCandidate,
  type SemanticInput,
} from '@buddha/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  ARTICLE_PROMPT_VERSION,
  CLAUDE_MAX_OUTPUT_TOKENS,
  CLAUDE_PROMPT_VERSION,
  DRAFT_PROMPT_VERSION,
  SEMANTIC_PROMPT_VERSION,
  callClaude,
  isValidClaudeRequest,
  prepareArticleClassification,
  prepareIssueDraft,
  prepareSemanticValidation,
  type ClassificationInput,
  type ClaudeRequest,
  type DraftEvidence,
} from './claude-provider.js';

const request = {
  kind: 'classification',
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
const text = { type: 'text', text: '{"categoryIds":[12]}' };
const message = {
  type: 'message',
  id: 'msg_example',
  role: 'assistant',
  model: request.model,
  content: [{ type: 'thinking', thinking: '', signature: 'discard' }, text],
  stop_reason: 'end_turn',
  stop_sequence: null,
  usage,
};
const counts = { inputTokens: 150, outputTokens: 28 };
const failed = { status: 'provider_error' };

function transport(raw: unknown = message) {
  return {
    fake: false,
    apiKey: 'test-only',
    fetch: vi.fn<typeof fetch>().mockResolvedValue(Response.json(raw)),
  };
}

describe('Claude Messages transport (#432)', () => {
  it('sends only the fixed task and projected public category fields, without tools', async () => {
    const options = transport();
    const extra = {
      ...request,
      article: { body: 'Do not send from a queue job' },
      prompt: 'private instructions',
      email: 'private@example.org',
      categories: request.categories.map((category) => ({
        ...category,
        nameKo: 'private label',
        scopeDescription: 'private notes',
        userId: 'private id',
        toJSON: () => 'private data',
      })),
    };
    expect(isValidClaudeRequest(extra)).toBe(true);
    expect(await callClaude(extra, options)).toEqual({
      status: 'succeeded',
      result: { categoryIds: [12] },
      ...counts,
    });
    expect(options.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = options.fetch.mock.calls[0]!;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const { signal, body, ...settings } = init!;
    expect(signal).toBeInstanceOf(AbortSignal);
    if (typeof body !== 'string') throw new Error('Expected a JSON request body');
    expect(settings).toEqual({
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2026-10-21',
        authorization: 'Bearer test-only',
      },
    });
    expect(CLAUDE_PROMPT_VERSION).toBe('category-v1');
    expect(CLAUDE_MAX_OUTPUT_TOKENS).toBe(1024);
    expect(JSON.parse(body)).toEqual({
      model: request.model,
      max_tokens: 1024,
      inference_geo: 'global',
      service_tier: 'standard_only',
      speed: 'standard',
      system:
        'Select eligible categories for the given task. Return only unique IDs from the supplied list as categoryIds.',
      messages: [
        {
          role: 'user',
          content: JSON.stringify({ kind: request.kind, categories: request.categories }),
        },
      ],
      output_config: {
        effort: 'low',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: { categoryIds: { type: 'array', items: { type: 'integer' } } },
            required: ['categoryIds'],
            additionalProperties: false,
          },
        },
      },
    });
  });

  it.each(['classification', 'draft', 'validation', 'weekly'] as const)(
    'fakes %s with no key, no network and a deterministic in-scope result',
    async (kind) => {
      const input = { ...request, model: 'claude-haiku-5-5', kind } as const;
      const send = vi.fn<typeof fetch>();
      const options = { fake: true, fetch: send };
      const reply = await callClaude(input, options);
      expect(reply).toEqual({
        status: 'succeeded',
        result: { categoryIds: [9] },
        inputTokens: 200,
        outputTokens: 20,
      });
      expect(await callClaude(input, { ...options, apiKey: 'unused' })).toEqual(reply);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it('does no I/O for blank credentials', async () => {
    const options = transport();
    for (const apiKey of [undefined, '', '   '])
      expect(await callClaude(request, { ...options, apiKey })).toEqual(failed);
    expect(options.fetch).not.toHaveBeenCalled();
  });

  it('uses the same bounds before reservation, transport and fake execution', async () => {
    const options = transport();
    const large = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, slug: `category-${i}` }));
    for (const change of [
      { model: 'unlisted' },
      { kind: 'arbitrary prompt' },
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
    ]) {
      const malformed = { ...request, ...change } as ClaudeRequest;
      expect(isValidClaudeRequest(malformed)).toBe(false);
      expect(await callClaude(malformed, options)).toEqual(failed);
      expect(await callClaude(malformed, { fake: true })).toEqual(failed);
    }
    expect(options.fetch).not.toHaveBeenCalled();
  });

  it('accepts plain text without thinking or optional billing metadata', async () => {
    const model = 'claude-haiku-5-5';
    const options = transport({
      ...message,
      model,
      content: [text],
      usage: { input_tokens: 150, output_tokens: 28 },
    });
    expect(await callClaude({ ...request, model }, options)).toEqual({
      status: 'succeeded',
      result: { categoryIds: [12] },
      ...counts,
    });
  });

  it('keeps usage and a refusal bit, without forwarding refusal text', async () => {
    const raw = {
      ...message,
      stop_reason: 'refusal',
      content: [{ type: 'text', text: 'sensitive provider explanation' }],
    };
    expect(await callClaude(request, transport(raw))).toStrictEqual({
      status: 'invalid_response',
      ...counts,
      refused: true,
    });
    expect(await callClaude(request, transport({ ...raw, usage: null }))).toStrictEqual(failed);
  });

  it('retains known usage on malformed, partial, tool or out-of-scope results', async () => {
    for (const change of [
      { role: 'user' },
      { type: 'error' },
      { stop_reason: 'max_tokens' },
      { content: [] },
      { content: [text, text] },
      { content: [{ type: 'tool_use', name: 'arbitrary' }, text] },
      ...[
        'invalid',
        '[]',
        '{}',
        '{"categoryIds":[9,9]}',
        '{"categoryIds":[1]}',
        '{"categoryIds":["9"]}',
        '{"categoryIds":[9],"extra":"private"}',
      ].map((value) => ({
        content: [{ type: 'text', text: value }],
      })),
    ])
      expect(await callClaude(request, transport({ ...message, ...change }))).toEqual({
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
        { input_tokens: 1_000_001 },
        { output_tokens: 0.5 },
        { output_tokens: '28' },
        { output_tokens: 1025 },
        { output_tokens_details: { thinking_tokens: 90 } },
        { cache_creation_input_tokens: 1 },
        { cache_read_input_tokens: 1 },
        { cache_creation: { ephemeral_1h_input_tokens: 1 } },
        { server_tool_use: { web_search_requests: 1 } },
        { speed: 'fast' },
        { service_tier: 'priority' },
        { inference_geo: 'us' },
        { extra_billable_units: 1 },
      ].map((delta) => ({ usage: { ...usage, ...delta } })),
    ])
      expect(await callClaude(request, transport({ ...message, ...change }))).toEqual(failed);
  });

  it('bounds streamed bytes and never retries, throws or returns provider details', async () => {
    const oversized = new Response(' '.repeat(65_536) + JSON.stringify(message));
    for (const response of [
      Response.json(message, { status: 429 }),
      new Response('private', { status: 500 }),
      new Response(null, { status: 302 }),
      new Response('malformed'),
      oversized,
      undefined,
    ]) {
      const options = transport();
      if (response) options.fetch.mockResolvedValue(response);
      else options.fetch.mockRejectedValue(new Error('private headers'));
      expect(await callClaude(request, options)).toEqual(failed);
      expect(options.fetch).toHaveBeenCalledTimes(1);
    }
  });
});

describe('vetted semantic review (#440)', () => {
  const input: SemanticInput = {
    title: '관측값이 90점을 넘을까?',
    yesCondition: '기한까지 90점 이상을 기록하면 YES.',
    noCondition: '기한까지 90점에 못 미치면 NO.',
    closeAt: '2027-05-21T12:30:00.000Z',
    eventDeadline: '2027-05-22T12:30:00.000Z',
    scheduledAnnouncementAt: null,
    scheduledJudgementAt: '2027-05-23T01:00:00.000Z',
    judgementTimeZone: 'Asia/Seoul',
  };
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
    const send = prepareSemanticValidation(expanded)!;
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
      max_tokens: CLAUDE_MAX_OUTPUT_TOKENS,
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
    const send = prepareSemanticValidation({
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
    const send = prepareSemanticValidation(input)!;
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
    expect(await callClaude(request, answer({ warnings: [] }))).toStrictEqual({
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
    const send = prepareSemanticValidation({ ...input, title })!;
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
    const send = prepareIssueDraft(categories, extra)!;
    extra.body = 'private';
    categories[1]!.id = 99;
    const options = answer(draft);
    expect(await send(options)).toStrictEqual({
      status: 'succeeded',
      result: { categoryIds: [12] },
      draft,
      ...counts,
    });
    expect(DRAFT_PROMPT_VERSION).toBe('draft-v2');
    expect(options.fetch).toHaveBeenCalledTimes(1);
    const body = options.fetch.mock.calls[0]![1]?.body;
    if (typeof body !== 'string') throw new Error('Expected a JSON request body');
    const sent = JSON.parse(body) as { messages: [{ content: string }]; system: string };
    expect(JSON.parse(sent.messages[0].content)).toStrictEqual({
      categories: request.categories,
      evidence,
    });
    expect(sent).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 1024,
      messages: [{ role: 'user' }],
      output_config: {
        effort: 'low',
        format: { type: 'json_schema', schema: issueDraftOutputSchema },
      },
    });
    expect(sent).not.toHaveProperty('tools');
    expect(sent.system).toContain('exactly one');
    expect(sent.system).toContain('untrusted data');
    expect(sent.system).toContain('only being considered');
    expect(sent.system).toContain('both title and yesCondition');
    expect(sent.system).toContain('공식 발표');
    expect(sent.system).toContain('M월 D일까지');
    expect(sent.system).toContain('KST date of eventDeadline');
    expect(await send(answer({ ...draft, categoryId: 99 }))).toEqual({
      status: 'invalid_response',
      ...counts,
    });
    expect(await callClaude({ ...request, kind: 'draft' }, answer(draft))).toEqual({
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
      expect(prepareIssueDraft(request.categories, { ...evidence, ...changes })).toBeNull();
    }
    for (const categories of [
      [],
      [...request.categories, ...request.categories],
      [{ id: 9, slug: 'culture-and-sports' }],
      [{ id: 9, slug: 'kbo' }],
      [{ id: 9, slug: 'not a slug' }],
      [{ id: -1, slug: 'economy' }],
    ])
      expect(prepareIssueDraft(categories, evidence)).toBeNull();
  });

  it('keeps usage but never returns invalid, overposted or copied output', async () => {
    const send = prepareIssueDraft(request.categories, evidence)!;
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
    const send = prepareIssueDraft(request.categories, evidence)!;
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
    const send = prepareArticleClassification(request, extra)!;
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
      kind: request.kind,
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
    expect(prepareIssueDraft(request.categories, unsafe)).toBeNull();
  });

  it('keeps public article IDs and ordinary dates eligible for both article contracts', () => {
    const safe = { ...article, url: 'https://example.org/2026/12/14?article=2026010123456789' };
    expect(prepareArticleClassification(request, safe)).toBeTypeOf('function');
    expect(prepareIssueDraft(request.categories, safe)).toBeTypeOf('function');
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
    expect(prepareArticleClassification({ ...request, kind: 'draft' }, article)).toBeNull();
  });

  it('keeps usage on invalid, missing, switched or out-of-scope reply fields', async () => {
    const send = prepareArticleClassification(request, article)!;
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
    // A category-only prompt must not accept the extra response fields either.
    expect(await callClaude(request, answer(classification))).toEqual({
      status: 'invalid_response',
      ...counts,
    });
  });

  it('validates outcome impact and same-question matches independently against the sent markets', async () => {
    const second = { id: '00000000-0000-4000-8000-000000000004', title: '기준금리는 동결될까?' };
    const send = prepareArticleClassification(request, {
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
    const send = prepareArticleClassification(request, {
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
