import { describe, expect, it, vi } from 'vitest';
import {
  CLAUDE_MAX_OUTPUT_TOKENS,
  CLAUDE_PROMPT_VERSION,
  callClaude,
  isValidClaudeRequest,
  type ClaudeRequest,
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

  it('retains known usage on malformed, partial, tool or out-of-scope results', async () => {
    for (const change of [
      { role: 'user' },
      { type: 'error' },
      { stop_reason: 'max_tokens' },
      { stop_reason: 'refusal' },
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
