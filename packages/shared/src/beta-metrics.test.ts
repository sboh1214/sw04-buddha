import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { adminBetaMetricsQuerySchema, adminBetaMetricsSchema } from './beta-metrics.js';

describe('beta metrics calendar date (#466)', () => {
  const fields = [
    adminBetaMetricsQuerySchema.shape.date.unwrap(),
    adminBetaMetricsSchema.shape.date,
  ];

  it('accepts real dates in 1900–2099 on both sides of the API', () => {
    expect(adminBetaMetricsQuerySchema.parse({})).toEqual({});
    for (const field of fields) {
      for (const value of ['1900-01-01', '2000-02-29', '2099-12-31'])
        expect(field.parse(value)).toBe(value);
      for (const value of ['1899-12-31', '1900-02-29', '2025-02-29', '2026-1-01', '2100-01-01'])
        expect(field.safeParse(value).success, value).toBe(false);
    }
  });

  it('exports a single date string with the year restriction for the generated client', () => {
    for (const field of fields) {
      const schema = z.toJSONSchema(field, { target: 'openapi-3.0' });
      expect(schema).toMatchObject({ type: 'string', format: 'date' });
      expect(schema).not.toHaveProperty('allOf');
      const pattern = new RegExp(schema.pattern!);
      expect('1900-01-01').toMatch(pattern);
      expect('2099-12-31').toMatch(pattern);
      expect('1899-12-31').not.toMatch(pattern);
      expect('2100-01-01').not.toMatch(pattern);
    }
  });
});
