import { describe, expect, it } from 'vitest';
import {
  cancelCalendarEventQuerySchema,
  saveCalendarEventBodySchema as schema,
  updateCalendarEventBodySchema,
  type SaveCalendarEventBody,
} from './calendar-events.js';

const event: SaveCalendarEventBody = {
  title: '  수능    시행일  ',
  categoryId: 2,
  respondFrom: '2027-11-03T14:30:00.000Z',
  startsAt: '2027-11-17T14:30:00.000Z',
  endsAt: '2027-11-17T15:30:00.000Z',
  memo: '  공지 확인  ',
  keywords: ['  시험   일정 ', '교육부'],
  sourceIds: [7, 2],
  adminIds: ['a', 'b'],
  expectedAccountId: 'c',
};

describe('calendar events (#435, ADR-0239)', () => {
  it('normalises labels and preserves a window across midnight KST', () => {
    expect(schema.parse(event)).toEqual({
      ...event,
      title: '수능 시행일',
      memo: '공지 확인',
      keywords: ['시험 일정', '교육부'],
    });
    expect(
      schema.safeParse({ ...event, memo: '', sourceIds: [], keywords: [], adminIds: ['a'] })
        .success,
    ).toBe(true);
  });

  it('may start responding at the very start of the event, never after it', () => {
    expect(schema.safeParse({ ...event, respondFrom: event.startsAt }).success).toBe(true);
    const late = schema.safeParse({ ...event, respondFrom: event.endsAt });
    expect(late.error?.issues.map((issue) => issue.path)).toEqual([['respondFrom']]);
  });

  it('requires distinct duty admins, sources and normalised keywords', () => {
    for (const invalid of [
      { expectedAccountId: '' },
      { adminIds: [] },
      { adminIds: ['a', 'a'] },
      { adminIds: [' '] },
      { sourceIds: [0] },
      { sourceIds: [2, 2] },
      { categoryId: -1 },
      { keywords: ['alpha', ' ALPHA '] },
      { keywords: ['한 글', '한  글'] },
      { keywords: ['a'.repeat(41)] },
      { keywords: Array.from({ length: 31 }, (_, i) => String(i)) },
      { sourceIds: Array.from({ length: 101 }, (_, i) => i + 1) },
      { adminIds: Array.from({ length: 101 }, (_, i) => String(i)) },
    ])
      expect(schema.safeParse({ ...event, ...invalid }).success).toBe(false);
  });

  it('requires the original revision for edits and cancellations and still checks the interval', () => {
    const expectedUpdatedAt = '2027-01-01T08:09:10.123Z';
    const query = { expectedAccountId: 'c', expectedUpdatedAt };
    expect(updateCalendarEventBodySchema.safeParse(event).success).toBe(false);
    expect(updateCalendarEventBodySchema.safeParse({ ...event, expectedUpdatedAt }).success).toBe(
      true,
    );
    expect(
      updateCalendarEventBodySchema.safeParse({
        ...event,
        expectedUpdatedAt,
        endsAt: event.startsAt,
      }).success,
    ).toBe(false);
    expect(cancelCalendarEventQuerySchema.parse(query)).toEqual(query);
    expect(cancelCalendarEventQuerySchema.safeParse({ expectedAccountId: 'c' }).success).toBe(
      false,
    );
    expect(
      cancelCalendarEventQuerySchema.safeParse({ ...query, expectedUpdatedAt: 'bad' }).success,
    ).toBe(false);
  });

  it('refuses unrepresentable text or instants and non-positive intervals', () => {
    for (const invalid of [
      { title: '  ' },
      { title: '일'.repeat(121) },
      { title: 'a\0b' },
      { memo: '나'.repeat(1001) },
      { memo: '\ud800' },
      { startsAt: '2027-02-29T02:03:04Z' },
      { startsAt: '2027-01-01T00:00:00' },
      { startsAt: '2027-01-01T00:00:00.0004Z' },
      { startsAt: '0000-01-01T00:00:00Z' },
      { startsAt: '0027-11-17T14:30:00Z' },
      { startsAt: '0099-12-31T23:59:59Z' },
      { endsAt: event.startsAt },
      { startsAt: event.endsAt },
      { respondFrom: undefined },
      { respondFrom: '2027-11-17T14:30:00.001Z' },
    ])
      expect(schema.safeParse({ ...event, ...invalid }).success).toBe(false);
  });
});
