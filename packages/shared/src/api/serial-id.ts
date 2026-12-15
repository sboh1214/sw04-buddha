import * as z from 'zod';

/** Public ordering keys backed by bigserial travel as positive decimal strings. */
export const serialIdSchema = z.string().regex(/^[1-9]\d*$/, 'must be a positive integer string');
