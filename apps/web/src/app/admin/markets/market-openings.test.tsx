import { type AdminMarketOpenings, ORDER_ACCEPTING_SETTING, openHoldOf } from '@buddha/shared';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_LIST_KEY } from '@/hooks/use-admin-accounts';
import { ADMIN_MARKETS_KEY } from '@/hooks/use-admin-markets';
import { ADMIN_RELEASE_SETTINGS_KEY } from '@/hooks/use-admin-release-settings';
import { useOperatorId } from '@/hooks/use-operator';
import { ApiError, type ReleaseSetting } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import {
  intakeCloseForm,
  releaseSettingChangePreview,
  releaseSettingFormSchema,
  toReleaseSettingChangeBody,
} from '@/lib/release-settings';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { AdminMarkets, marketAccessRefusalKey } from './admin-markets';
import { checkIntake, MarketEmergency } from './market-emergency';
import {
  MarketOpenings,
  marketOpeningsKey,
  openingPage,
  useMarketOpenings,
} from './market-openings';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));

const session = vi.hoisted(() => ({ signedIn: true }));
vi.mock('@/lib/use-session', () => ({
  useSession: () => ({
    data: session.signedIn ? { user: { id: operator } } : null,
    isPending: false,
    refetch: vi.fn(),
  }),
}));

const operator = 'admin-a';
const now = '2026-12-12T00:05:00.000Z';
type Row = AdminMarketOpenings['markets'][number];
const row: Row = {
  id: 'market-1',
  title: '올해의 발표',
  scheduledOpenAt: '2026-12-12T00:00:00.000Z',
  closeAt: '2026-12-13T10:00:00.000Z',
  budget: { requiredCoin: '500', availableCoin: '9007199254740993', reason: null },
  openReadiness: { hold: null, knownResultHold: null, warnings: [] },
};
const seed = (markets: Row[]) =>
  [
    [['me'], { id: operator, profile: { role: 'admin' } }],
    [marketOpeningsKey(operator), { asOf: now, markets }],
  ] as const;
function Openings() {
  const id = useOperatorId();
  const openings = useMarketOpenings(id);
  return <MarketOpenings operator={id} openings={openings} />;
}
const draw = (markets: Row[]) => renderWithQueries(<Openings />, seed(markets));
const pending = (at: Date) =>
  openHoldOf(
    {
      status: 'scheduled',
      scheduledOpenAt: new Date(row.scheduledOpenAt!),
      closeAt: new Date(row.closeAt),
      liquidityConfigured: true,
      attempt: null,
      statusEventAt: null,
      knownResultHoldActive: false,
    },
    at,
  );

describe('scheduled markets (#429)', () => {
  it('reads the grace window from openReadiness including the 5-minute boundary, with a current independent budget', () => {
    const readAt = (at: Date) =>
      draw([{ ...row, openReadiness: { ...row.openReadiness, hold: pending(at) } }]);
    expect(readAt(new Date(Date.parse(now) - 1))).not.toContain(copy.openHoldNotChecked);
    const html = readAt(new Date(now));
    expect(byTestId(html, 'admin-opening-hold')?.text).toContain('공개 보류: 확인 대기');
    expect(html).toContain(copy.adminOpenHoldNotCheckedNote);
    const text = byTestId(html, 'admin-opening-budget')!.text;
    expect(text).toContain(copy.adminOpeningBudgetReady);
    expect(text).toContain('500 Coin');
    expect(text).toContain('9,007,199,254,740,993 Coin');
    expect(html).toContain(copy.adminOpeningsNote);
    expect(html).toContain(formatKst(row.scheduledOpenAt!));
    expect(html).toContain(formatKst(row.closeAt));
    expect(html).toContain(formatKst(now));
    expect(byTagName(html, 'a').find((a) => a.text === row.title)?.attributes.href).toBe(
      '/admin/markets/market-1',
    );
  });
  it('does not carry last-attempt shortfalls over to the current budget or drop a separate warning', () => {
    const html = draw([
      {
        ...row,
        openReadiness: {
          hold: {
            checkedAt: now,
            recheckVersion: 2,
            requiredCoin: '100',
            availableCoin: '49',
            reasons: ['ledger_hold', 'treasury_insufficient'],
          },
          warnings: ['assigned_admin_not_admin'],
          knownResultHold: null,
        },
      },
    ]);
    expect(byTestId(html, 'admin-opening-hold')?.text).toContain('원장 보류 · 담보·예산 부족');
    expect(byTestId(html, 'admin-opening-budget')?.text).toContain(copy.adminOpeningBudgetReady);
    expect(byTestId(html, 'admin-opening-warning')?.text).toContain(
      copy.openWarningAssignedAdminNotAdmin,
    );
    expect(html).not.toContain('49 Coin');
  });
  it.each([
    ['liquidity_missing', copy.openHoldLiquidityMissing],
    ['treasury_missing', copy.openHoldTreasuryMissing],
    ['treasury_inconsistent', copy.openHoldTreasuryInconsistent],
    ['funds_inconsistent', copy.openHoldMarketMakerFundsInconsistent],
    ['loss_budget', copy.openHoldLossBudget],
    ['market_count_limit', copy.openHoldMarketCountLimit],
    ['allocation_limit', copy.openHoldAllocationLimit],
    ['treasury_insufficient', copy.openHoldTreasuryInsufficient],
  ] as const)(
    'labels %s as a current budget obstacle, without manufacturing a hold or amount',
    (reason, label) => {
      const html = draw([
        {
          ...row,
          scheduledOpenAt: null,
          budget: { reason, requiredCoin: null, availableCoin: null },
        },
      ]);
      expect(byTestId(html, 'admin-opening-budget')?.text).toContain(label);
      expect(html).toContain(copy.adminOpeningNoSchedule);
      expect(html).toContain(copy.adminOpeningNoAmount);
      expect(html).not.toContain('0 Coin');
      expect(byTestId(html, 'admin-opening-hold')).toBeUndefined();
    },
  );
  it('finds a hold before opening and funding problems beyond page one, retaining server order across 547 markets', () => {
    const markets: Row[] = Array.from({ length: 547 }, (_, i) => ({
      ...row,
      id: String(i),
      title: '일정 ' + i,
    }));
    const last: Row = {
      ...row,
      id: 'last',
      title: '서울 KST',
      scheduledOpenAt: '2026-12-12T05:00:00.000Z',
      budget: { ...row.budget, reason: 'allocation_limit' },
      openReadiness: {
        ...row.openReadiness,
        knownResultHold: { id: '1', reason: 'private', source: 'admin', setAt: now, setBy: null },
      },
    };
    markets[546] = last;
    const html = draw(markets);
    expect(byTestId(html, 'admin-openings-count')?.text).toBe(
      '전체 547개 · 보류 1개 · 예산 문제 1개',
    );
    expect(byTestId(html, 'admin-opening-9')).toBeDefined();
    expect(byTestId(html, 'admin-opening-10')).toBeUndefined();
    expect(byTestId(html, 'admin-openings-prev')?.attributes).toHaveProperty('disabled');
    expect(byTestId(html, 'admin-openings-next')?.attributes).not.toHaveProperty('disabled');
    expect(openingPage(markets, 'all', '', 54).items).toEqual(markets.slice(540));
    expect(openingPage(markets.slice(0, 11), 'all', '', 54).index).toBe(1);
    expect(openingPage(markets, 'held', '', 0).items).toEqual([last]);
    expect(openingPage(markets, 'budget', ' kst ', 0).items).toEqual([last]);
    expect(openingPage(markets, 'all', '미국', 0).items).toEqual([]);
    expect(draw([last])).toContain(copy.adminKnownResultHoldActive);
    expect(draw([last])).not.toContain('private');
    expect(draw([])).toContain(copy.adminOpeningsEmpty);
  });
  it('keeps the list in the shared admin invalidation scope and hides previous results on a failed refetch or operator switch', () => {
    expect(marketOpeningsKey(operator)).toEqual([...ADMIN_MARKETS_KEY, 'openings', operator]);
    const html = renderWithQueries(<Openings />, seed([row]), (client) => {
      client
        .getQueryCache()
        .find({ queryKey: marketOpeningsKey(operator) })!
        .setState({
          status: 'error',
          error: new ApiError(403, { code: 'FORBIDDEN', message: 'denied' }),
        });
    });
    expect(html).toContain(copy.adminOpeningsError);
    expect(byTestId(html, 'admin-openings-refresh')).toBeDefined();
    expect(html).not.toContain(row.title);
    const changed = renderWithQueries(<Openings />, [...seed([row]), [['me'], { id: 'admin-b' }]]);
    expect(changed).not.toContain(row.title);
  });
});

const intake: ReleaseSetting = {
  key: ORDER_ACCEPTING_SETTING.key,
  label: ORDER_ACCEPTING_SETTING.label,
  description: ORDER_ACCEPTING_SETTING.description,
  approval: ORDER_ACCEPTING_SETTING.approval,
  valueSchema: { type: 'boolean' },
  value: true,
  unit: null,
  status: 'approved',
  updatedAt: now,
  updatedBy: null,
  pendingRequest: null,
};

describe('market emergency controls (#429)', () => {
  it('requires a known operator and keeps both confirmations closed until requested', () => {
    const none = renderWithQueries(<MarketEmergency onAccessDenied={vi.fn()} />);
    const html = renderWithQueries(<AdminMarkets />, seed([row]));
    for (const button of ['admin-market-intake-close', 'maker-stop-all-open']) {
      expect(byTestId(none, button)?.attributes).toHaveProperty('disabled');
      expect(byTestId(html, button)?.attributes).not.toHaveProperty('disabled');
    }
    expect(html).toContain(copy.adminIntakeEffect);
    expect(html).toContain(copy.adminBotStopEffect);
    expect(html).not.toContain('release-setting-submit');
    expect(html).not.toContain('maker-stop-all-dialog-confirm');
  });
  it('shows a retry after the initial profile read fails, and a login link after sign-out', () => {
    const loading = renderWithQueries(<AdminMarkets />);
    expect(loading).not.toContain(copy.errProfileLoad);
    expect(loading).not.toContain(copy.errUnauthenticated);
    const failed = renderWithQueries(<AdminMarkets />, [], (client) => {
      // The observer mounts after retries have finished.
      client.setQueryDefaults(['me'], { retryOnMount: false });
      client
        .getQueryCache()
        .build(client, { queryKey: ['me'] })
        .setState({
          status: 'error',
          error: new ApiError(500, { code: 'INTERNAL', message: 'unavailable' }),
        });
    });
    expect(failed).toContain(copy.errProfileLoad);
    expect(byTagName(failed, 'button').map((b) => b.text)).toContain(copy.retry);
    expect(failed).not.toContain('admin-market-emergency');
    session.signedIn = false;
    try {
      const signedOut = renderWithQueries(<AdminMarkets />, seed([row]));
      expect(signedOut).toContain(copy.errUnauthenticated);
      expect(signedOut).not.toContain(copy.errProfileLoad);
      expect(byTagName(signedOut, 'a')[0]?.text).toBe(copy.login);
      expect(signedOut).not.toContain(row.title);
    } finally {
      session.signedIn = true;
    }
  });
  it('unmounts both emergency actions and the private schedule if the same account loses access', () => {
    const previous = renderWithQueries(<AdminMarkets />, [
      ...seed([row]),
      [marketAccessRefusalKey('other'), true],
    ]);
    expect(previous).toContain('admin-market-openings');
    const revoked = renderWithQueries(<AdminMarkets />, [
      ...seed([row]),
      [['me'], { id: operator, profile: { role: 'user' } }],
    ]);
    const refused = (key: readonly unknown[]) =>
      renderWithQueries(<AdminMarkets />, [...seed([row]), [ADMIN_LIST_KEY, []]], (client) => {
        client
          .getQueryCache()
          .find({ queryKey: key })!
          .setState({
            status: 'error',
            error: new ApiError(403, { code: 'FORBIDDEN', message: 'denied' }),
          });
      });
    for (const html of [
      revoked,
      renderWithQueries(<AdminMarkets />, [
        ...seed([row]),
        [marketAccessRefusalKey(operator), true],
      ]),
      refused(['me']),
      refused(marketOpeningsKey(operator)),
      refused(ADMIN_LIST_KEY),
    ]) {
      expect(html).toContain(copy.adminOnly);
      expect(html).not.toContain('admin-market-intake-close');
      expect(html).not.toContain('maker-stop-all-open');
      expect(html).not.toContain('admin-market-openings');
      expect(html).not.toContain(row.title);
    }
  });
  it('does not confirm a cached open intake after a bot stop cancels the latest check', async () => {
    const client = new QueryClient();
    const read = vi.fn<() => Promise<ReleaseSetting>>().mockResolvedValue(intake);
    const observer = new QueryObserver(client, {
      queryKey: [...ADMIN_RELEASE_SETTINGS_KEY, 'emergency', operator],
      queryFn: read,
      enabled: false,
      retry: false,
    });
    const check = () => checkIntake(client, operator, () => observer.refetch());
    expect(await check()).toEqual({ item: intake, denied: false });
    read.mockImplementationOnce(() => new Promise(() => {}));
    const checking = check();
    await client.cancelQueries({ queryKey: ADMIN_RELEASE_SETTINGS_KEY });
    expect((await checking).item).toBeNull();
    expect(observer.getCurrentResult()).toMatchObject({ isSuccess: true, data: intake });
    expect(await check()).toEqual({ item: intake, denied: false });
    read.mockRejectedValueOnce(new ApiError(403, { code: 'FORBIDDEN', message: 'denied' }));
    expect(await check()).toEqual({ item: null, denied: true });
    client.clear();
  });
  it.each([
    ['approved', 'test'],
    ['test', 'test'],
    ['proposal', 'proposal'],
  ] as const)(
    'offers the existing one-admin false path from %s, still requiring a reason',
    (status, next) => {
      const item = { ...intake, status };
      const form = intakeCloseForm(item)!;
      const schema = releaseSettingFormSchema(item.valueSchema);
      expect(schema.safeParse(form).success).toBe(false);
      const values = schema.parse({ ...form, reason: ' 긴급 중단 ' });
      expect(releaseSettingChangePreview(values, item, [item])).toMatchObject({
        path: 'one_admin',
        basis: 'intake_close',
        blocked: false,
      });
      expect(toReleaseSettingChangeBody(values, item, operator)).toEqual({
        expectedAccountId: operator,
        expectedUpdatedAt: now,
        status: next,
        value: false,
        reason: '긴급 중단',
      });
    },
  );
  it('does not close a different setting, reset a closed setting, or bypass reopening and approved-target rules', () => {
    for (const overrides of [
      { key: 'different' },
      { status: 'undecided' as const, value: null },
      { value: false },
      { value: 'true' },
      { valueSchema: { type: 'string' } },
    ])
      expect(intakeCloseForm({ ...intake, ...overrides })).toBeNull();
    expect(
      releaseSettingChangePreview({ status: 'approved', value: 'false' }, intake, [intake])?.path,
    ).toBe('two_admin');
    expect(
      releaseSettingChangePreview({ status: 'test', value: 'true' }, { ...intake, value: false }, [
        intake,
      ])?.path,
    ).toBe('two_admin');
  });
});
