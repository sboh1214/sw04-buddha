import {
  ADMIN_ALERT_OUTBOUND_SETTING,
  CLAUDE_DAILY_DRAFT_LIMIT,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  ORDER_ACCEPTING_SETTING,
  RELEASE_SETTINGS,
  START_COIN_SETTING,
} from '@buddha/shared';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_RELEASE_SETTINGS_KEY } from '@/hooks/use-admin-release-settings';
import { type ReleaseSetting, type ReleaseSettingChange } from '@/lib/api';
import { byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import type * as ReviewDialogs from '../markets/[id]/market-review-dialogs';
import {
  AdminReleaseSettings,
  ChangeReview,
  FlagField,
  LaunchValuesDialog,
  SettingApplyNotice,
} from './admin-release-settings';

// Portal transport alone is replaced: the dialog's own list, reason and guard are drawn.
vi.mock('../markets/[id]/market-review-dialogs', async (importOriginal) => ({
  ...(await importOriginal<typeof ReviewDialogs>()),
  ReviewDialogShell: (props: ComponentProps<typeof ReviewDialogs.ReviewDialogShell>) => (
    <section data-testid={props.testId}>
      {props.children}
      <button data-testid="confirm" disabled={props.confirmDisabled}>
        {props.confirmLabel}
      </button>
    </section>
  ),
}));

/**
 * 출시 설정 screen: the launch value beside each item, `출시 값 한 번에 적용` with what it sets and
 * what stays 미정, the warning of the timing items, and the change log with its admin.
 */

function shipped(key: string, overrides: Partial<ReleaseSetting> = {}): ReleaseSetting {
  const definition = RELEASE_SETTINGS.get(key)!;
  return {
    key,
    label: definition.label,
    unit: definition.unit,
    description: definition.description,
    valueSchema: { type: 'integer' },
    status: 'undecided',
    value: null,
    updatedAt: null,
    revision: 'unset',
    updatedBy: null,
    launchValue: null,
    ...overrides,
  };
}

const change: ReleaseSettingChange = {
  id: '44444444-4444-4444-8444-444444444444',
  key: START_COIN_SETTING.key,
  label: START_COIN_SETTING.label,
  before: { status: 'undecided', value: null },
  after: { status: 'test', value: 1000 },
  reason: '시작 지급 시험',
  actor: { id: 'admin-a', nickname: '운영자A' },
  createdAt: '2026-11-26T03:00:00.000Z',
};

const draw = (items: ReleaseSetting[], operatorId?: string) =>
  renderWithQueries(<AdminReleaseSettings />, [
    [[...ADMIN_RELEASE_SETTINGS_KEY, 'list'], items],
    [
      [...ADMIN_RELEASE_SETTINGS_KEY, 'changes'],
      { pages: [{ items: [change], nextCursor: null }], pageParams: [undefined] },
    ],
    ...(operatorId === undefined ? [] : [[['me'], { id: operatorId }] as const]),
  ]);

describe('출시 설정 screen', () => {
  it.each([
    'realtime.bot_order_ttl_seconds',
    'realtime.bot_order_renew_seconds',
    'realtime.recalc_batch_ms',
  ])('warns before changing %s that the bots’ orders are cancelled (#426)', (key) => {
    expect(shipped(key).description).toContain('기존 봇 주문은 취소');
    const html = renderWithQueries(<SettingApplyNotice settingKey={key} />);
    const warning = byTestId(html, 'release-setting-timing-warning')?.text;
    expect(warning).toContain('모든 시장의 봇 주문이 취소');
    expect(warning).toContain('상태만 바꾸면 기존 주문은 그대로');
    expect(html).not.toContain(copy.adminReleaseSettingApplyNotice);
  });

  it('keeps the ordinary notice for the other items', () => {
    expect(renderWithQueries(<SettingApplyNotice settingKey={START_COIN_SETTING.key} />)).toContain(
      copy.adminReleaseSettingApplyNotice,
    );
  });

  it('shows the launch value of an item, or that it has none', () => {
    const cell = (launchValue: unknown) =>
      byTestId(
        draw([shipped(START_COIN_SETTING.key, { launchValue })]),
        'release-setting-launch-value',
      )?.text;
    expect(cell(1000)).toBe('1,000');
    expect(cell(false)).toBe('거짓');
    expect(cell(null)).toBe(copy.adminReleaseSettingNoLaunchValue);
    expect(shipped(CLAUDE_DAILY_DRAFT_LIMIT.key).description).toContain('출시 값은 10개다');
  });

  it('picks a flag between 참 and 거짓, and neither while it has no value', () => {
    const state = (value: string, flag: 'true' | 'false') =>
      byTestId(
        renderWithQueries(
          <FlagField
            field={{ name: 'value', value, onChange: () => {}, onBlur: () => {} }}
            label={copy.adminReleaseSettingValue}
          />,
        ),
        `release-setting-value-${flag}`,
      );
    expect(state('', 'true')?.text).toBe('참');
    expect(state('', 'false')?.text).toBe('거짓');
    expect(state('', 'true')?.attributes['data-state']).toBe('unchecked');
    expect(state('', 'false')?.attributes['data-state']).toBe('unchecked');
    expect(state('true', 'true')?.attributes['data-state']).toBe('checked');
    expect(state('true', 'false')?.attributes['data-state']).toBe('unchecked');
  });

  it('says in the check that turning 주문 접수 to 참 takes new orders at once', () => {
    const flag = (key: string, state: Partial<ReleaseSetting> = {}) =>
      shipped(key, { valueSchema: { type: 'boolean' }, ...state });
    const review = (key: string, value: string, state?: Partial<ReleaseSetting>) =>
      renderWithQueries(
        <ChangeReview
          item={flag(key, state)}
          values={{ status: 'approved', value, reason: '개장' }}
        />,
      );
    const opens = (html: string) => byTestId(html, 'release-setting-review-opens-intake')?.text;
    const open = review(ORDER_ACCEPTING_SETTING.key, 'true');
    expect(byTestId(open, 'release-setting-review-diff')?.text).toBe('미정 → 승인됨 참');
    expect(opens(open)).toBe(copy.adminReleaseSettingOpensIntake);
    expect(opens(review(ORDER_ACCEPTING_SETTING.key, 'false'))).toBeUndefined();
    // Closed until now, or open already (only its status changes).
    const stored = (value: boolean) =>
      review(ORDER_ACCEPTING_SETTING.key, 'true', { status: 'test', value });
    expect(opens(stored(false))).toBe(copy.adminReleaseSettingOpensIntake);
    expect(opens(stored(true))).toBeUndefined();
    expect(opens(review(ADMIN_ALERT_OUTBOUND_SETTING.key, 'true'))).toBeUndefined();
  });

  it('warns before a value for the halt ratio alone turns the bots back on after 전체 봇 끄기', () => {
    const warning = (key: string, state: Partial<ReleaseSetting>) =>
      byTestId(
        renderWithQueries(
          <ChangeReview
            item={shipped(key, state)}
            values={{ status: 'approved', value: '9000', reason: '다시 공급' }}
          />,
        ),
        'release-setting-review-resume-warning',
      )?.text;
    const { key } = MARKET_MAKER_HALT_AT_BP_SETTING;
    const stopped = { updatedAt: '2026-12-23T00:00:00.000Z' };
    expect(warning(key, stopped)).toBe(copy.adminLaunchValuesResumeWarning);
    // Never decided yet, in force already, or another item turned back to 미정: no stop ends.
    expect(warning(key, {})).toBeUndefined();
    expect(warning(key, { ...stopped, status: 'approved', value: 8500 })).toBeUndefined();
    expect(warning('claude.daily_usd', stopped)).toBeUndefined();
  });

  it('marks a launch value in force from the start until an admin changes it', () => {
    const badge = (state: Partial<ReleaseSetting>) =>
      byTestId(draw([shipped('claude.daily_usd', state)], 'admin-a'), 'release-setting-launch')
        ?.text;
    expect(badge({ status: 'approved', value: 5 })).toBe(copy.adminReleaseSettingLaunchBadge);
    expect(
      badge({
        status: 'approved',
        value: 5,
        updatedAt: '2026-12-23T00:00:00.000Z',
        updatedBy: { id: 'admin-a', nickname: '운영자A' },
      }),
    ).toBeUndefined();
    expect(badge({ status: 'undecided', value: null })).toBeUndefined();
  });

  it('offers the launch values to a known admin while an item waits for one', () => {
    const waiting = [
      shipped(START_COIN_SETTING.key, { launchValue: 1000 }),
      shipped('grant.regrant_total_cap_coin'),
    ];
    const html = draw(waiting, 'admin-a');
    expect(byTestId(html, 'launch-values-open')?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(html, 'launch-values-hint')?.text).toBe(
      copy.adminLaunchValuesHint.replace('{count}', '1'),
    );
    expect(byTestId(draw(waiting), 'launch-values-open')?.attributes).toHaveProperty('disabled');
    const done = draw(waiting.slice(1), 'admin-a');
    expect(byTestId(done, 'launch-values-open')?.attributes).toHaveProperty('disabled');
    expect(byTestId(done, 'launch-values-hint')?.text).toBe(copy.adminLaunchValuesNone);
  });

  it('lists what the launch values set and what stays 미정, and waits for a reason', () => {
    const html = renderWithQueries(
      <LaunchValuesDialog
        operatorId="admin-a"
        onClose={() => {}}
        items={[
          shipped(START_COIN_SETTING.key, { launchValue: 1000 }),
          shipped('grant.regrant_total_cap_coin'),
          shipped('claude.daily_usd', { status: 'approved', value: 5, launchValue: 5 }),
        ]}
      />,
    );
    const applied = byTestId(html, 'launch-values-applied')?.text;
    expect(applied).toContain(START_COIN_SETTING.label);
    expect(applied).toContain('1,000 Coin');
    const left = byTestId(html, 'launch-values-left')?.text;
    expect(left).toContain(RELEASE_SETTINGS.get('grant.regrant_total_cap_coin')!.label);
    expect(html).not.toContain(RELEASE_SETTINGS.get('claude.daily_usd')!.label);
    expect(byTestId(html, 'confirm')?.attributes).toHaveProperty('disabled');
  });

  it('warns in the launch values dialog that the timing items cancel the bots’ orders (#426)', () => {
    const drawn = (...items: ReleaseSetting[]) =>
      renderWithQueries(
        <LaunchValuesDialog operatorId="admin-a" onClose={() => {}} items={items} />,
      );
    const start = shipped(START_COIN_SETTING.key, { launchValue: 1000 });
    const timing = shipped('realtime.bot_order_ttl_seconds', { launchValue: 10 });
    expect(byTestId(drawn(start, timing), 'release-setting-timing-warning')?.text).toBe(
      copy.adminLaunchValuesTimingWarning,
    );
    expect(drawn(start)).toContain(copy.adminReleaseSettingApplyNotice);
  });

  it('warns in the launch values dialog that they turn the bots back on after 전체 봇 끄기', () => {
    const warning = (updatedAt: string | null) =>
      byTestId(
        renderWithQueries(
          <LaunchValuesDialog
            operatorId="admin-a"
            onClose={() => {}}
            items={[shipped('market_maker.halt_at_bp', { launchValue: 9000, updatedAt })]}
          />,
        ),
        'launch-values-resume-warning',
      )?.text;
    expect(warning('2026-12-23T00:00:00.000Z')).toBe(copy.adminLaunchValuesResumeWarning);
    // Never decided yet: nothing was stopped.
    expect(warning(null)).toBeUndefined();
  });

  it('records who changed what, from which value and why', () => {
    const html = draw([shipped(START_COIN_SETTING.key)], 'admin-b');
    expect(testIdsStartingWith(html, 'release-setting-change-diff')).toHaveLength(1);
    const row = byTestId(html, `release-setting-change-${change.id}`)?.text;
    expect(row).toContain('미정 → 시험값 1,000');
    expect(row).toContain('시작 지급 시험');
    expect(row).toContain(`${copy.adminReleaseSettingChangeActor} 운영자A`);
  });
});
