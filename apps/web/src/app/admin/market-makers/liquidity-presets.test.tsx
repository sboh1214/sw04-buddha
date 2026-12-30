import type { LiquidityPreset } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { liquidityPresetsKey, usePresetSelection } from '@/hooks/use-liquidity-presets';
import {
  parsePresetCaps,
  presetCapsText,
  presetChangeDraft,
  presetDifferences,
  presetRef,
  presetTexts,
} from '@/lib/liquidity-presets';
import { liquidityDraft } from '@/lib/market-liquidity';
import { byTestId, renderWithQueries } from '@/test/render';
import { PresetDefaultsRecovery, PresetSelector } from '../markets/liquidity-preset';
import { LiquidityPresets } from './liquidity-presets';

const fields = {
  budgetCoin: '10000',
  maxLossCoin: '2000',
  quantity: 10,
  b: 100,
  safetyTicks: 0,
};
const custom: LiquidityPreset = {
  id: 'custom',
  version: 2,
  name: '지역 시장',
  reason: '예산 조정',
  createdAt: '2026-12-01T10:00:00.000Z',
  createdBy: 'owner',
  standard: false,
  archived: false,
  settings: { ...fields, supplyCaps: { increaseQty: 20, decreaseQty: 100 }, trialCap: 5 },
};
const standard: LiquidityPreset = {
  ...custom,
  standard: true,
  name: '표준',
  id: 'standard',
  reason: '출시 설정 표준값',
  settings: { ...fields, b: null, supplyCaps: null, trialCap: null },
  createdBy: null,
  createdAt: null,
};
const old = { ...custom, version: 1, reason: '최초 설정', createdBy: 'creator' };
const archived = { ...custom, id: 'archived', name: '단기', archived: true };
const rows = [standard, custom, old, archived];
const forAdmin = (id = 'alice') =>
  [
    [['me'], { id, profile: { role: 'admin' } }],
    [liquidityPresetsKey('alice'), rows],
  ] as const;
function Selector({ current }: { current?: LiquidityPreset }) {
  const selection = usePresetSelection(current);
  return (
    <PresetSelector
      testId="selection"
      selection={selection}
      settings={{ ...fields, b: 150 }}
      disabled={false}
      apply={() => {}}
    />
  );
}

describe('preset selectors and admin history', () => {
  it('offers only active heads, keeps archived values and reasons in management, and protects the standard', () => {
    const html = renderWithQueries(<LiquidityPresets />, forAdmin());
    expect(byTestId(html, 'liquidity-preset-create')?.attributes.disabled).toBeUndefined();
    expect(byTestId(html, 'liquidity-preset-archive-standard')).toBeUndefined();
    expect(byTestId(html, 'liquidity-preset-revise-standard')).toBeUndefined();
    expect(byTestId(html, 'liquidity-preset-revise-custom')).toBeDefined();
    expect(byTestId(html, 'liquidity-preset-custom-v1')?.text).toContain(old.reason);
    expect(byTestId(html, 'liquidity-preset-custom-v2')?.text).toContain(custom.reason);
    for (const row of [old, custom, archived]) {
      expect(byTestId(html, `liquidity-preset-${row.id}-v${row.version}`)?.text).toContain(
        `${copy.adminReleaseSettingChangeActor} · ${row.createdBy}`,
      );
    }
    expect(byTestId(html, 'liquidity-preset-standard-v2')?.text).not.toContain(
      copy.adminReleaseSettingChangeActor,
    );
    expect(byTestId(html, 'liquidity-preset-archived')?.text).toContain(
      copy.liquidityPresetArchived,
    );
    expect(byTestId(html, 'liquidity-preset-revise-archived')).toBeUndefined();
    const initial = renderWithQueries(<Selector />, forAdmin(), (client) =>
      client.setQueryDefaults(liquidityPresetsKey('alice'), { staleTime: 30_000 }),
    );
    expect(byTestId(initial, 'selection')?.text).toContain(standard.name);
    expect(byTestId(initial, 'selection-refresh')?.text).toBe(copy.liquidityPresetRefresh);
    expect(byTestId(initial, 'selection-refresh')?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(initial, 'selection')?.text).not.toContain(archived.name);
    expect(byTestId(initial, 'selection')?.text).not.toContain(`${copy.marketLiquidityVersion} 1`);
    expect(byTestId(initial, 'selection-warning')).toBeUndefined();
    expect(presetTexts(standard.settings).b).toBe('');
  });

  it('never rebases a chosen version or substitutes the standard when an archive or another admin intervenes', () => {
    for (const current of [old, archived]) {
      const html = renderWithQueries(<Selector current={current} />, forAdmin());
      expect(html).toContain(copy.liquidityPresetStale);
      expect(byTestId(html, 'selection-refresh')?.text).toBe(copy.liquidityPresetRefresh);
      expect(byTestId(html, 'selection-caps')).toBeUndefined();
    }
    const other = renderWithQueries(<LiquidityPresets />, forAdmin('bob'));
    expect(other).not.toContain(custom.reason);
    expect(byTestId(other, 'liquidity-preset-create')?.attributes).toHaveProperty('disabled');
  });

  it.each([custom, old, { ...standard, version: 1 }])(
    'offers status retry and manual standard selection while editing $id v$version',
    (current) => {
      function Recovery() {
        const selection = usePresetSelection(current);
        return (
          <PresetDefaultsRecovery
            selection={selection}
            hasForm
            disabled={false}
            setForm={() => {}}
            defaults={{ isError: true, isFetching: false, refetch: async () => {} }}
          />
        );
      }
      const html = renderWithQueries(<Recovery />, forAdmin());
      expect(byTestId(html, 'market-liquidity-defaults-retry')?.text).toBe(copy.retry);
      expect(byTestId(html, 'market-liquidity-defaults-manual')?.text).toBe(
        copy.liquidityPresetKeepValues,
      );
    },
  );

  it('warns only for differing explicit values and shows the caps the version takes', () => {
    const html = renderWithQueries(<Selector current={custom} />, forAdmin());
    expect(byTestId(html, 'selection-warning')?.text).toContain(copy.marketLiquidityB);
    expect(byTestId(html, 'selection-caps')?.text).toContain('5계약');
    const undecided = renderWithQueries(<Selector current={standard} />, forAdmin());
    expect(byTestId(undecided, 'selection-caps')?.text).toContain(copy.liquidityPresetUnset);
    expect(presetDifferences(custom, fields)).toEqual([]);
    expect(presetDifferences(standard, { ...fields, b: 120 })).toEqual([]);
    expect(presetDifferences(custom, { ...fields, b: 120 })).toEqual(['b']);
  });

  it('a changed pin alone is meaningful, a new reason alone is unchanged', () => {
    const text = presetTexts(custom.settings);
    expect(presetRef(custom)).toEqual({ id: 'custom', version: 2 });
    const caps = { supplyCaps: { increaseQty: 20, decreaseQty: 100 }, trialCap: 5 };
    for (const preset of [old, standard, custom]) {
      const current = { ...fields, ...caps, preset: presetRef(preset) };
      const draft = liquidityDraft(text, '기준 버전 선택', current, custom);
      expect(draft.ready).toBe(preset !== custom);
    }
    expect(liquidityDraft(text, ' ', null, custom).ready).toBe(false);
    const undecided = liquidityDraft(text, '기준 버전 선택', null, standard);
    expect(undecided).toMatchObject({ capsUndecided: true, ready: false });
  });

  it('takes the three caps together, rejecting missing or invalid quantities', () => {
    const caps = presetCapsText(custom.settings);
    expect(parsePresetCaps(caps)).toEqual({ supplyCaps: custom.settings.supplyCaps, trialCap: 5 });
    for (const field of ['increaseQty', 'decreaseQty', 'trialCap'])
      for (const value of ['', '0', '-1', '1000001', '1.5', '1e2'])
        expect(parsePresetCaps({ ...caps, [field]: value })).toBeNull();
  });
});

describe('preset management writes', () => {
  const base = { ...custom, id: '54880cb2-c026-4ddc-824f-e6e9f995e5a6' };
  const input = {
    action: 'revise' as const,
    operator: 'alice',
    base,
    heads: [standard, base],
    name: '새 프리셋',
    reason: '  조정  ',
    text: presetTexts(base.settings),
    capText: presetCapsText(base.settings),
  };
  it('checks actual sensitivity vs volume changes, including future capital and the caps', () => {
    expect(presetChangeDraft(input).refusal).toBe(copy.liquidityPresetSame);
    const text = { ...input.text, b: '200' };
    expect(presetChangeDraft({ ...input, text }).body).toEqual({
      action: 'revise',
      expectedAccountId: 'alice',
      reason: '조정',
      ...presetRef(base),
      settings: { ...base.settings, b: 200 },
    });
    expect(presetChangeDraft({ ...input, text: { ...text, budgetCoin: '20000' } }).refusal).toBe(
      copy.liquidityPresetMixed,
    );
    expect(
      presetChangeDraft({ ...input, text, capText: { ...input.capText, trialCap: '6' } }).refusal,
    ).toBe(copy.liquidityPresetMixed);
    expect(
      presetChangeDraft({ ...input, text, capText: { ...input.capText, trialCap: '' } }),
    ).toMatchObject({
      capsInvalid: true,
      body: null,
    });
    expect(
      presetChangeDraft({ ...input, text: { ...input.text, budgetCoin: '20000' } }).body,
    ).not.toBeNull();
    expect(presetChangeDraft({ ...input, text, reason: ' ' }).body).toBeNull();
  });
  it('keeps custom creation independent of a refreshed standard while checking the new names', () => {
    const updated = {
      ...standard,
      version: standard.version + 1,
      settings: { ...standard.settings, budgetCoin: '50000' },
    };
    const create = { ...input, action: 'create' as const, base: standard, heads: [updated, base] };
    const draft = presetChangeDraft(create);
    expect(draft.stale).toBe(false);
    expect(draft.body).toEqual({
      action: 'create',
      expectedAccountId: input.operator,
      name: input.name,
      reason: input.reason.trim(),
      settings: base.settings,
    });
    expect(presetChangeDraft({ ...create, name: base.name }).body).toBeNull();
    for (const action of ['revise', 'archive'] as const) {
      expect(
        presetChangeDraft({
          ...input,
          action,
          heads: [updated, { ...base, version: base.version + 1 }],
        }).stale,
      ).toBe(true);
    }
  });

  it.each(['새  프리셋', '새\u00a0프리셋', '새\u200b프리셋'])(
    'explains disallowed spacing and invisible characters in %j until the name is corrected',
    (name) => {
      const create = { ...input, action: 'create' as const };
      const invalid = presetChangeDraft({ ...create, name });
      expect(invalid.body).toBeNull();
      expect(invalid.nameError).toContain('일반 공백 한 칸');
      const corrected = presetChangeDraft(create);
      expect(corrected.nameError).toBeNull();
      expect(corrected.body).toMatchObject({ name: '새 프리셋' });
    },
  );

  it('distinguishes reserved or canonically equivalent duplicate names from formatting errors', () => {
    for (const name of [standard.name, base.name.normalize('NFD')]) {
      const draft = presetChangeDraft({ ...input, action: 'create', name });
      expect(draft.nameError).toBe(copy.liquidityPresetNameDuplicate);
      expect(draft.body).toBeNull();
    }
  });

  it('rejects standard edits, duplicate names and stale targets and sends no settings for archive', () => {
    expect(presetChangeDraft({ ...input, action: 'archive' }).body).toEqual({
      action: 'archive',
      expectedAccountId: 'alice',
      reason: '조정',
      ...presetRef(base),
    });
    expect(presetChangeDraft({ ...input, action: 'archive', base: standard }).body).toBeNull();
    expect(
      presetChangeDraft({ ...input, action: 'archive', heads: [{ ...base, version: 3 }] }).body,
    ).toBeNull();
    expect(presetChangeDraft({ ...input, action: 'create', name: base.name }).body).toBeNull();
    expect(presetChangeDraft({ ...input, action: 'create', name: '표준' }).body).toBeNull();
    expect(presetChangeDraft({ ...input, action: 'create', base: standard }).body).toEqual({
      action: 'create',
      expectedAccountId: 'alice',
      reason: '조정',
      name: '새 프리셋',
      settings: base.settings,
    });
  });
});
