import {
  CATEGORY_SLUG_MAX,
  CATEGORY_SLUG_PATTERN,
  INT4_MAX,
  SPORTS_CATEGORY_SLUG,
} from '@buddha/shared';
import * as z from 'zod';

// #432, ADR-0237. This contract only selects from the public categories returned by
// readAutoGenerationCategories. Article collection, drafting and publication are separate work.
export const CLAUDE_PROMPT_VERSION = 'category-v1';
export const CLAUDE_MAX_OUTPUT_TOKENS = 1024;
const MAX_BYTES = 64 * 1024;
export const CLAUDE_TIMEOUT_MS = 30_000;
const model = z.enum(['claude-opus-5-5', 'claude-haiku-5-5']);
const categoryId = z.int().positive().max(INT4_MAX);
const requestSchema = z.object({
  model,
  kind: z.enum(['classification', 'draft', 'validation', 'weekly']),
  categories: z
    .array(
      z.object({
        id: categoryId,
        slug: z
          .string()
          .min(2)
          .max(CATEGORY_SLUG_MAX)
          .regex(CATEGORY_SLUG_PATTERN)
          .refine((slug) => slug !== SPORTS_CATEGORY_SLUG),
      }),
    )
    .min(1),
});

export type ClaudeModel = z.infer<typeof model>;
export type ClaudeRequest = Omit<z.infer<typeof requestSchema>, 'categories'> & {
  categories: readonly { id: number; slug: string }[];
};
type Usage = { inputTokens: number; outputTokens: number };
export type ClaudeReply =
  | ({ status: 'succeeded'; result: { categoryIds: number[] } } & Usage)
  | ({ status: 'invalid_response' } & Usage)
  | { status: 'provider_error' };

function prepare(request: ClaudeRequest) {
  // Parse into fresh objects. In particular never serialize whole DB rows, queue data, a
  // caller-supplied prompt or any callbacks (including toJSON) present on the original rows.
  const { model, kind, categories } = requestSchema.parse(request);
  const ids = new Set(categories.map((category) => category.id));
  if (ids.size !== categories.length) return null;
  const body = JSON.stringify({
    model,
    max_tokens: CLAUDE_MAX_OUTPUT_TOKENS,
    inference_geo: 'global',
    service_tier: 'standard_only',
    speed: 'standard',
    system:
      'Select eligible categories for the given task. Return only unique IDs from the supplied list as categoryIds.',
    messages: [{ role: 'user', content: JSON.stringify({ kind, categories }) }],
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
  if (Buffer.byteLength(body) > MAX_BYTES) return null;
  return { model, ids, body, firstId: categories[0]!.id };
}

/** Use the exact wire limit and field validation before reserving any spend. */
export function isValidClaudeRequest(request: ClaudeRequest): boolean {
  try {
    return prepare(request) !== null;
  } catch {
    return false;
  }
}

// Unknown usage or a different billing basis must keep the full reservation. A malformed
// answer with trustworthy usage can still be charged at the returned token counts.
const zeroUsage = z.record(z.string(), z.literal(0)).nullish();
const billingSchema = z.object({
  model,
  usage: z.strictObject({
    input_tokens: z.int().positive().max(1_000_000),
    output_tokens: z.int().nonnegative().max(CLAUDE_MAX_OUTPUT_TOKENS),
    cache_creation_input_tokens: z.literal(0).nullish(),
    cache_read_input_tokens: z.literal(0).nullish(),
    cache_creation: zeroUsage,
    server_tool_use: zeroUsage,
    inference_geo: z.literal('global').nullish(),
    service_tier: z.literal('standard').nullish(),
    speed: z.literal('standard').nullish(),
    output_tokens_details: z.strictObject({ thinking_tokens: z.int().nonnegative() }).nullish(),
  }),
});
const textBlock = z.object({ type: z.literal('text'), text: z.string() });
// Opus 5.5 can prepend an omitted thinking block. Discard the signature and accept exactly
// one text answer, never a tool request, partial response or refusal.
const thinkingBlock = z.object({
  type: z.literal('thinking'),
  thinking: z.literal(''),
  signature: z.string().min(1),
});
const messageSchema = z.object({
  type: z.literal('message'),
  role: z.literal('assistant'),
  stop_reason: z.literal('end_turn'),
  content: z.union([z.tuple([textBlock]), z.tuple([thinkingBlock, textBlock])]),
});
const answerSchema = z.strictObject({ categoryIds: z.array(categoryId) });

function parseReply(raw: unknown, expected: ClaudeModel, ids: ReadonlySet<number>): ClaudeReply {
  const billed = billingSchema.safeParse(raw);
  if (!billed.success || billed.data.model !== expected) return { status: 'provider_error' };
  const usage = billed.data.usage;
  if ((usage.output_tokens_details?.thinking_tokens ?? 0) > usage.output_tokens)
    return { status: 'provider_error' };
  const counts = { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens };
  const invalid = { status: 'invalid_response', ...counts } as const;
  const message = messageSchema.safeParse(raw);
  if (!message.success) return invalid;
  try {
    const content = message.data.content;
    const text = content.length === 1 ? content[0].text : content[1].text;
    const result = answerSchema.parse(JSON.parse(text));
    if (
      new Set(result.categoryIds).size !== result.categoryIds.length ||
      result.categoryIds.some((id) => !ids.has(id))
    )
      return invalid;
    return { status: 'succeeded', result, ...counts };
  } catch {
    return invalid;
  }
}

/** Bound the decoded stream even when the response is compressed or has no Content-Length. */
async function readReply(response: Response): Promise<unknown> {
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    if (!(chunk instanceof Uint8Array)) return null;
    size += chunk.byteLength;
    if (size > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

export async function callClaude(
  request: ClaudeRequest,
  options: { apiKey?: string | undefined; fake: boolean; fetch?: typeof fetch },
): Promise<ClaudeReply> {
  try {
    const prepared = prepare(request);
    if (!prepared) return { status: 'provider_error' };
    const { model, ids, body, firstId } = prepared;
    if (options.fake) {
      return parseReply(
        {
          type: 'message',
          role: 'assistant',
          model,
          stop_reason: 'end_turn',
          usage: { input_tokens: 200, output_tokens: 20 },
          content: [{ type: 'text', text: JSON.stringify({ categoryIds: [firstId] }) }],
        },
        model,
        ids,
      );
    }
    const key = options.apiKey?.trim();
    if (!key) return { status: 'provider_error' };
    const response = await (options.fetch ?? fetch)('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(CLAUDE_TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2026-10-21',
        authorization: `Bearer ${key}`,
      },
      body,
    });
    return parseReply(await readReply(response), model, ids);
  } catch {
    // No retries: a timeout, malformed transport response or broken connection can be billable.
    // Never forward provider errors, bodies or credentials into job history or logs.
    return { status: 'provider_error' };
  }
}
