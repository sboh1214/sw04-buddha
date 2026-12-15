import { isUtf8 } from 'node:buffer';
import type { CollectionSource } from '@buddha/db';
import * as z from 'zod';

const bindings = z.array(
  z.strictObject({
    sourceId: z.number().int().positive(),
    feedUrl: z.string().startsWith('https://').includes('{key}'),
    key: z.string().min(1).regex(/^\S+$/),
  }),
);

// An admin can edit an existing source, including its feed and subdomain. Matching only the
// host (many APIs share one) or only the ID would let such an edit move a worker credential.
// Malformed configuration disables keyed sources without taking down market settlement.
export function collectionKeyReader(encoded = process.env.COLLECTION_KEYS_BASE64) {
  const unavailable = () => undefined;
  if (!encoded) return unavailable;
  try {
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded || !isUtf8(bytes)) return unavailable;
    const result = bindings.safeParse(JSON.parse(bytes.toString('utf8')));
    if (!result.success) return unavailable;
    const byId = new Map(result.data.map((entry) => [entry.sourceId, entry]));
    if (byId.size !== result.data.length) return unavailable;
    return ({ id, feedUrl }: Pick<CollectionSource, 'id' | 'feedUrl'>) => {
      const binding = byId.get(id);
      return binding?.feedUrl === feedUrl ? binding.key : undefined;
    };
  } catch {
    // Neither the parser error nor any part of the secret belongs in a job failure.
    return unavailable;
  }
}
