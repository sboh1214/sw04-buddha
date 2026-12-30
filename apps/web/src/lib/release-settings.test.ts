import {
  ORDER_ACCEPTING_SETTING,
  RELEASE_SETTING_REASON_MAX_LENGTH,
  RELEASE_SETTING_STATUSES,
  RELEASE_SETTING_STATUS_LABELS,
  RELEASE_SETTING_UNCHANGED_MESSAGE,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ApiError, type ReleaseSetting } from './api';
import {
  NO_VALUE,
  RELEASE_SETTING_STATUS_BADGE,
  RELEASE_SETTING_STATUS_HINT,
  formatReleaseSettingState,
  formatReleaseSettingValue,
  formatReleaseSettingWithUnit,
  intakeCloseForm,
  launchValuePlan,
  parseReleaseSettingValueText,
  releaseSettingChangeRefusal,
  releaseSettingFormDefaults,
  releaseSettingFormSchema,
  releaseSettingFormUnchanged,
  releaseSettingSchemaHint,
  releaseSettingStatusLabel,
  releaseSettingValueInput,
  releaseSettingValueText,
  releaseSettingsView,
  replaceReleaseSetting,
  toApplyLaunchValuesBody,
  toReleaseSettingChangeBody,
} from './release-settings';

const INTEGER = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'integer',
  minimum: 1,
};
const STRING = { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'string' };
const OBJECT = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  properties: { hours: { type: 'integer' } },
};

const UPDATED_AT = '2026-12-16T01:02:03.456Z';

function item(overrides: Partial<ReleaseSetting> = {}): ReleaseSetting {
  return {
    key: 'test.grant_coin',
    label: '시험 지급액',
    unit: 'Coin',
    description: '시험용 항목',
    valueSchema: INTEGER,
    status: 'undecided',
    value: null,
    updatedAt: null,
    revision: 'unset',
    holdsMakerStop: false,
    updatedBy: null,
    launchValue: null,
    ...overrides,
  };
}

const apiError = (status: number, code: string, details?: unknown) =>
  new ApiError(status, {
    code,
    message: 'x',
    ...(details === undefined ? {} : { details }),
  } as never);

/** The message the form shows for one field, or undefined when that field is accepted. */
function fieldError(
  schema: ReturnType<typeof releaseSettingFormSchema>,
  values: { status: string; value: string; reason: string },
  field: string,
): string | undefined {
  const result = schema.safeParse(values);
  if (result.success) return undefined;
  return result.error.issues.find((issue) => issue.path[0] === field)?.message;
}

describe('status', () => {
  it('names every status with the shared labels', () => {
    for (const status of RELEASE_SETTING_STATUSES) {
      expect(releaseSettingStatusLabel(status)).toBe(RELEASE_SETTING_STATUS_LABELS[status]);
      expect(RELEASE_SETTING_STATUS_HINT[status].trim()).not.toBe('');
    }
    expect(releaseSettingStatusLabel('proposal')).toBe('설계 제안');
    expect(releaseSettingStatusLabel('test')).toBe('시험값');
  });

  it('never draws a proposal or a test value like an approved one (N01 §10, owner decision)', () => {
    const approved = RELEASE_SETTING_STATUS_BADGE.approved;
    const palettes = new Set(
      RELEASE_SETTING_STATUSES.map((status) => RELEASE_SETTING_STATUS_BADGE[status].palette),
    );
    // Four statuses, four palettes, and brand (a settled value) is approved's alone.
    expect(palettes.size).toBe(RELEASE_SETTING_STATUSES.length);
    expect(approved.palette).toBe('brand');
    // 미정 is the one that needs attention (#149): solid, unlike the three that hold a value.
    expect(RELEASE_SETTING_STATUS_BADGE.undecided.variant).toBe('solid');
  });

  it('says in the legend that a proposal and a test value are not the release value', () => {
    expect(RELEASE_SETTING_STATUS_HINT.proposal).toContain('승인된 값이 아닙니다');
    expect(RELEASE_SETTING_STATUS_HINT.test).toContain('출시 값이 아닙니다');
  });
});

describe('formatReleaseSettingValue', () => {
  it('reads each kind of value', () => {
    expect(formatReleaseSettingValue(null)).toBe(NO_VALUE);
    expect(formatReleaseSettingValue(10000)).toBe('10,000');
    expect(formatReleaseSettingValue(0.25)).toBe('0.25');
    expect(formatReleaseSettingValue(1e-100)).toBe('1e-100');
    expect(formatReleaseSettingValue('40000')).toBe('40,000');
    expect(formatReleaseSettingValue('24h')).toBe('24h');
    expect(formatReleaseSettingValue('')).toBe('""');
    expect(formatReleaseSettingValue(true)).toBe('참');
    expect(formatReleaseSettingValue(false)).toBe('거짓');
    expect(formatReleaseSettingValue([1, 2])).toBe('[1,2]');
    expect(formatReleaseSettingValue({ hours: 24 })).toBe('{"hours":24}');
  });

  it('writes one side of a change as the status and its value', () => {
    expect(formatReleaseSettingState({ status: 'undecided', value: null })).toBe('미정');
    expect(formatReleaseSettingState({ status: 'test', value: 24 })).toBe('시험값 24');
    expect(formatReleaseSettingState({ status: 'proposal', value: 'a' })).toBe('설계 제안 a');
  });
});

describe('value input', () => {
  it('takes a string item as written, a flag as a choice and everything else as JSON', () => {
    expect(releaseSettingValueInput(STRING)).toEqual({ kind: 'text', multiline: false });
    expect(releaseSettingValueInput(INTEGER)).toEqual({ kind: 'json', multiline: false });
    expect(releaseSettingValueInput({ type: 'boolean' })).toEqual({
      kind: 'flag',
      multiline: false,
    });
    expect(releaseSettingValueInput(OBJECT)).toEqual({ kind: 'json', multiline: true });
    expect(releaseSettingValueInput({ anyOf: [] })).toEqual({ kind: 'json', multiline: true });
  });

  it('starts the field from the stored value, round-tripping through the parser', () => {
    expect(releaseSettingValueText(null, INTEGER)).toBe('');
    expect(releaseSettingValueText(24, INTEGER)).toBe('24');
    expect(releaseSettingValueText('"quoted"', STRING)).toBe('"quoted"');
    expect(releaseSettingValueText({ hours: 24 }, OBJECT)).toBe('{\n  "hours": 24\n}');
    // The first boolean item (#119 `order.accepting`): `false` is a value, not a blank.
    expect(releaseSettingValueText(false, { type: 'boolean' })).toBe('false');
    for (const [value, schema] of [
      [24, INTEGER],
      ['"quoted"', STRING],
      [{ hours: 24 }, OBJECT],
      [true, { type: 'boolean' }],
      [false, { type: 'boolean' }],
    ] as const) {
      expect(parseReleaseSettingValueText(releaseSettingValueText(value, schema), schema)).toEqual({
        ok: true,
        value,
      });
    }
  });

  it('refuses a blank, a JSON null and unreadable JSON', () => {
    expect(parseReleaseSettingValueText('  ', INTEGER)).toEqual({
      ok: false,
      message: copy.errReleaseSettingValueRequired,
    });
    expect(parseReleaseSettingValueText('null', INTEGER)).toEqual({
      ok: false,
      message: copy.errReleaseSettingValueRequired,
    });
    expect(parseReleaseSettingValueText('24시간', INTEGER)).toEqual({
      ok: false,
      message: copy.errReleaseSettingValueFormat,
    });
    // A string item takes text that merely looks like JSON as text.
    expect(parseReleaseSettingValueText('24', STRING)).toEqual({ ok: true, value: '24' });
  });

  it('takes a string item exactly as typed, blank included: its schema takes or refuses it', () => {
    for (const text of ['', '  ', 'null', ' a ']) {
      expect(parseReleaseSettingValueText(text, STRING)).toEqual({ ok: true, value: text });
    }
    // A stored empty string reads as itself, and the dialog can keep it.
    expect(releaseSettingValueText('', STRING)).toBe('');
    const empty = item({ status: 'test', value: '', valueSchema: STRING });
    const values = { ...releaseSettingFormDefaults(empty), reason: '승인' };
    expect(
      releaseSettingFormSchema(STRING).safeParse({ ...values, status: 'approved' }).success,
    ).toBe(true);
    expect(toReleaseSettingChangeBody({ ...values, status: 'approved' }, empty, 'admin-1')).toEqual(
      {
        status: 'approved',
        value: '',
        reason: '승인',
        expectedAccountId: 'admin-1',
        expectedRevision: 'unset',
      },
    );
    expect(releaseSettingFormUnchanged(values, empty)).toBe(true);
    expect(releaseSettingFormUnchanged({ status: 'test', value: ' ' }, empty)).toBe(false);
  });

  it('shows the value shape without the $schema line', () => {
    expect(releaseSettingSchemaHint(INTEGER)).toBe('{"type":"integer","minimum":1}');
  });
});

describe('releaseSettingFormSchema', () => {
  const schema = releaseSettingFormSchema(INTEGER);

  it('requires a reason of 1–500 characters', () => {
    // The copy states the limit the API enforces.
    expect(copy.errReleaseSettingReason).toContain(String(RELEASE_SETTING_REASON_MAX_LENGTH));
    expect(fieldError(schema, { status: 'test', value: '24', reason: '  ' }, 'reason')).toBe(
      copy.errReleaseSettingReason,
    );
    const long = 'a'.repeat(RELEASE_SETTING_REASON_MAX_LENGTH + 1);
    expect(fieldError(schema, { status: 'test', value: '24', reason: long }, 'reason')).toBe(
      copy.errReleaseSettingReason,
    );
    expect(schema.safeParse({ status: 'test', value: '24', reason: ' 시험 ' }).data).toEqual({
      status: 'test',
      value: '24',
      reason: '시험',
    });
  });

  it('requires a value unless 미정, and reports it beside a refused reason', () => {
    const blank = { status: 'approved', value: '', reason: '' };
    expect(fieldError(schema, blank, 'value')).toBe(copy.errReleaseSettingValueRequired);
    expect(fieldError(schema, blank, 'reason')).toBe(copy.errReleaseSettingReason);
    expect(fieldError(schema, { status: 'proposal', value: '{', reason: 'x' }, 'value')).toBe(
      copy.errReleaseSettingValueFormat,
    );
    // 미정 takes whatever the hidden field still holds and drops it.
    expect(schema.safeParse({ status: 'undecided', value: '{', reason: 'x' }).success).toBe(true);
  });
});

describe('toReleaseSettingChangeBody', () => {
  it('names the revision the dialog opened on, whichever item and status it is', () => {
    for (const revision of ['unset', `${UPDATED_AT}/2`])
      for (const status of ['test', 'approved', 'undecided'] as const)
        expect(
          toReleaseSettingChangeBody(
            { status, value: '30', reason: '검토' },
            item({ revision }),
            'admin-1',
          ),
        ).toMatchObject({ status, expectedRevision: revision });
  });

  it('sends no value while 미정, and the parsed value otherwise — as the admin on screen', () => {
    // ADR-0092: every change names the admin on screen, which the server checks.
    const account = { expectedAccountId: 'admin-1', expectedRevision: 'unset' };
    expect(
      toReleaseSettingChangeBody(
        { status: 'undecided', value: '24', reason: '보류' },
        item(),
        'admin-1',
      ),
    ).toEqual({ status: 'undecided', reason: '보류', ...account });
    expect(
      toReleaseSettingChangeBody(
        { status: 'test', value: '24', reason: '시험' },
        item(),
        'admin-1',
      ),
    ).toEqual({ status: 'test', value: 24, reason: '시험', ...account });
    expect(
      toReleaseSettingChangeBody(
        { status: 'approved', value: '24', reason: '승인' },
        item({ valueSchema: STRING }),
        'admin-1',
      ),
    ).toEqual({ status: 'approved', value: '24', reason: '승인', ...account });
  });

  it('starts the dialog from the item as it stands, with no reason', () => {
    expect(releaseSettingFormDefaults(item({ status: 'test', value: 500 }))).toEqual({
      status: 'test',
      value: '500',
      reason: '',
    });
    expect(releaseSettingFormDefaults(item())).toEqual({
      status: 'undecided',
      value: '',
      reason: '',
    });
  });
});

describe('releaseSettingFormUnchanged (owner decision: a change to the current state is refused)', () => {
  it('is unchanged while the dialog holds the item as it stands', () => {
    for (const current of [
      item(),
      item({ status: 'test', value: 24 }),
      item({ status: 'approved', value: '24', valueSchema: STRING }),
      item({ status: 'proposal', value: { hours: 24 }, valueSchema: OBJECT }),
    ]) {
      const { status, value } = releaseSettingFormDefaults(current);
      expect(releaseSettingFormUnchanged({ status, value }, current)).toBe(true);
    }
  });

  it('reads the value as it would be sent: spacing and member order do not make a change', () => {
    const number = item({ status: 'test', value: 24 });
    expect(releaseSettingFormUnchanged({ status: 'test', value: ' 24 ' }, number)).toBe(true);
    const object = item({ status: 'proposal', value: { hours: 24, days: 1 }, valueSchema: OBJECT });
    expect(
      releaseSettingFormUnchanged({ status: 'proposal', value: '{"days":1,"hours":24}' }, object),
    ).toBe(true);
    // A string item takes the text as written, so a space is a change (the server may trim it).
    const text = item({ status: 'test', value: 'a', valueSchema: STRING });
    expect(releaseSettingFormUnchanged({ status: 'test', value: 'a ' }, text)).toBe(false);
  });

  it('is a change when the status or the value differs, or the value cannot be read yet', () => {
    const number = item({ status: 'test', value: 24 });
    expect(releaseSettingFormUnchanged({ status: 'approved', value: '24' }, number)).toBe(false);
    expect(releaseSettingFormUnchanged({ status: 'test', value: '25' }, number)).toBe(false);
    expect(releaseSettingFormUnchanged({ status: 'test', value: '"24"' }, number)).toBe(false);
    expect(releaseSettingFormUnchanged({ status: 'undecided', value: '24' }, number)).toBe(false);
    for (const value of ['', '{', 'null']) {
      expect(releaseSettingFormUnchanged({ status: 'test', value }, number)).toBe(false);
    }
    // 미정 drops whatever the hidden value field holds.
    expect(releaseSettingFormUnchanged({ status: 'undecided', value: '7' }, item())).toBe(true);
    expect(releaseSettingFormUnchanged({ status: 'test', value: '7' }, item())).toBe(false);
  });
});

describe('intakeCloseForm', () => {
  it('turns an open intake to false at the status it has, and offers nothing else', () => {
    const intake = item({
      key: ORDER_ACCEPTING_SETTING.key,
      valueSchema: { type: 'boolean' },
      status: 'approved',
      value: true,
    });
    for (const status of ['approved', 'test', 'proposal'] as const)
      expect(intakeCloseForm({ ...intake, status })).toEqual({
        status,
        value: 'false',
        reason: '',
      });
    expect(intakeCloseForm({ ...intake, value: false })).toBeNull();
    expect(intakeCloseForm({ ...intake, status: 'undecided', value: null })).toBeNull();
    expect(intakeCloseForm({ ...intake, key: 'other' })).toBeNull();
  });
});

describe('releaseSettingChangeRefusal', () => {
  it.each([
    ['stale', copy.errReleaseSettingStale],
    ['maker_timing_unavailable', copy.errMakerTimingUnavailable],
    ['loss_budget_unavailable', copy.errReleaseSettingLossBudgetUnavailable],
  ])('says why the server refused (%s) and closes the dialog', (reason, toast) => {
    expect(
      releaseSettingChangeRefusal(apiError(409, 'RELEASE_SETTING_NOT_ALLOWED', { reason })),
    ).toEqual({ toast, tone: 'error', keepDialog: false });
  });
  it('asks to try again and keeps the dialog when the server was busy', () => {
    expect(releaseSettingChangeRefusal(apiError(409, 'TRANSACTION_BUSY'))).toEqual({
      toast: copy.errTransactionBusy,
      tone: 'error',
      keepDialog: true,
    });
  });
  it('puts a refused reason or value under its field', () => {
    expect(
      releaseSettingChangeRefusal(
        apiError(400, 'VALIDATION_ERROR', [{ path: ['reason'], message: 'x' }]),
      ),
    ).toEqual({ field: 'reason', message: copy.errReleaseSettingReason });
    expect(
      releaseSettingChangeRefusal(
        apiError(400, 'VALIDATION_ERROR', [{ path: ['value', 'hours'], message: 'x' }]),
      ),
    ).toEqual({ field: 'value', message: copy.errReleaseSettingValueInvalid });
  });

  it('closes on an answer about the item or the account, and stays when nothing came back', () => {
    expect(releaseSettingChangeRefusal(apiError(404, 'NOT_FOUND'))).toEqual({
      toast: copy.errReleaseSettingNotFound,
      tone: 'error',
      keepDialog: false,
    });
    expect(releaseSettingChangeRefusal(apiError(403, 'FORBIDDEN'))).toEqual({
      toast: copy.adminOnly,
      tone: 'error',
      keepDialog: false,
    });
    // The cookie of another account (ADR-0092): nothing changed, the session changed.
    expect(
      releaseSettingChangeRefusal(
        apiError(403, 'FORBIDDEN', [
          { path: ['expectedAccountId'], message: 'session belongs to another account' },
        ]),
      ),
    ).toEqual({ toast: copy.sessionChanged, tone: 'error', keepDialog: false });
    expect(releaseSettingChangeRefusal(apiError(401, 'UNAUTHENTICATED'))).toEqual({
      toast: copy.errUnauthenticated,
      tone: 'error',
      keepDialog: false,
    });
    expect(releaseSettingChangeRefusal(apiError(500, 'INTERNAL'))).toEqual({
      toast: copy.errUnknown,
      tone: 'error',
      keepDialog: false,
    });
    expect(releaseSettingChangeRefusal(new TypeError('Failed to fetch'))).toEqual({
      toast: copy.errUnknown,
      tone: 'error',
      keepDialog: true,
    });
  });

  it('says 바뀐 내용이 없습니다 and closes when the API finds the change unchanged', () => {
    const unchanged = apiError(400, 'VALIDATION_ERROR', [
      { path: [], message: RELEASE_SETTING_UNCHANGED_MESSAGE },
    ]);
    expect(copy.adminReleaseSettingUnchanged).toBe('바뀐 내용이 없습니다.');
    expect(releaseSettingChangeRefusal(unchanged)).toEqual({
      toast: copy.adminReleaseSettingUnchanged,
      tone: 'info',
      keepDialog: false,
    });
    // Another refusal of the whole body is not that one.
    expect(
      releaseSettingChangeRefusal(apiError(400, 'VALIDATION_ERROR', [{ path: [], message: 'x' }])),
    ).toEqual({ toast: copy.errUnknown, tone: 'error', keepDialog: true });
  });
});

describe('releaseSettingsView', () => {
  const items = [
    item({ key: 'a', status: 'approved', value: 1 }),
    item({ key: 'b' }),
    item({ key: 'c', status: 'test', value: 2 }),
    item({ key: 'd' }),
  ];

  it('says the registry is empty whichever view is on', () => {
    for (const undecidedOnly of [false, true]) {
      expect(releaseSettingsView([], undecidedOnly)).toEqual({
        rows: [],
        count: '전체 0개 · 미정 0개',
        empty: copy.adminReleaseSettingsEmpty,
      });
    }
  });

  it('lists every item, or the 미정 ones only, in registry order', () => {
    const all = releaseSettingsView(items, false);
    expect(all.rows.map((row) => row.key)).toEqual(['a', 'b', 'c', 'd']);
    expect(all.count).toBe('전체 4개 · 미정 2개');
    expect(all.empty).toBeNull();
    expect(releaseSettingsView(items, true).rows.map((row) => row.key)).toEqual(['b', 'd']);
  });

  it('says no item is 미정 when every registered one has a value', () => {
    const decided = items.filter((row) => row.status !== 'undecided');
    expect(releaseSettingsView(decided, true)).toEqual({
      rows: [],
      count: '전체 2개 · 미정 0개',
      empty: copy.adminReleaseSettingsNoUndecided,
    });
  });
});

describe('replaceReleaseSetting', () => {
  it('writes the answered item over its copy and leaves an unknown one alone', () => {
    const list = [item({ key: 'a' }), item({ key: 'b' })];
    const fresh = item({ key: 'b', status: 'test', value: 3 });
    expect(replaceReleaseSetting(list, fresh)).toEqual([list[0], fresh]);
    expect(replaceReleaseSetting(list, item({ key: 'z' }))).toBe(list);
    expect(replaceReleaseSetting(undefined, fresh)).toBeUndefined();
  });
});

describe('launch values', () => {
  const items = [
    item({ key: 'awaits', launchValue: 24 }),
    item({ key: 'none' }),
    item({ key: 'in-force', status: 'approved', value: 5, launchValue: 5 }),
    item({ key: 'decided', status: 'test', value: 3, launchValue: 10, updatedAt: UPDATED_AT }),
    item({
      key: 'cleared',
      launchValue: false,
      updatedAt: UPDATED_AT,
      revision: UPDATED_AT,
    }),
  ];

  it('sets every 미정 item that has a launch value and leaves the others 미정', () => {
    const { applied, left } = launchValuePlan(items);
    // `false` is a value, and an item an admin set back to 미정 is set like one never decided.
    expect(applied.map(({ key }) => key)).toEqual(['awaits', 'cleared']);
    expect(left.map(({ key }) => key)).toEqual(['none']);
  });

  it('sends exactly the listed items at the revisions and values the admin read', () => {
    expect(
      toApplyLaunchValuesBody(launchValuePlan(items).applied, ' 출시 준비 ', 'admin-1'),
    ).toEqual({
      reason: '출시 준비',
      expectedAccountId: 'admin-1',
      settings: [
        { key: 'awaits', expectedRevision: 'unset', expectedValue: 24 },
        { key: 'cleared', expectedRevision: UPDATED_AT, expectedValue: false },
      ],
    });
  });

  it('writes a value with its unit, and no unit without a value', () => {
    expect(formatReleaseSettingWithUnit(10000, 'Coin')).toBe('10,000 Coin');
    expect(formatReleaseSettingWithUnit(true, null)).toBe('참');
    expect(formatReleaseSettingWithUnit(null, 'Coin')).toBe(NO_VALUE);
  });
});
