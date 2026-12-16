'use client';

import { DISPUTE_WINDOW_SETTING } from '@buddha/shared';
import { Field, Input, NativeSelect, Stack } from '@chakra-ui/react';
import { type UseFormReturn } from 'react-hook-form';
import { copy } from '@/copy';
import { useReleaseSettings } from '@/hooks/use-admin-release-settings';
import { type AdminMarket, type Category } from '@/lib/api';
import { groupCategories } from '@/lib/category-tree';
import { type MarketFormValues } from '@/lib/market-form';
import { MarketAssignedAdminField } from './market-assigned-admin-field';
import { MarketPreview } from './market-preview';
import { MarketRuleFields } from './market-rule-fields';
import { MarketTagsField } from './market-tags-field';
import { MarketTimeFields } from './market-time-fields';

/** The admin detail already carries the duration in its own snapshot. An
 * unsaved draft has no detail, so use the applied setting once it has a title. */
function usePreviewDisputeWindow(base: AdminMarket | undefined, title: string): number | null {
  const settings = useReleaseSettings(!base && title.trim() !== '');
  if (base) return base.disputeWindowMinutes ?? null;
  if (settings.isError) return null;
  const setting = settings.data?.find((item) => item.key === DISPUTE_WINDOW_SETTING.key);
  if (!setting || setting.status === 'undecided') return null;
  const minutes = DISPUTE_WINDOW_SETTING.schema.safeParse(setting.value);
  return minutes.success ? minutes.data : null;
}

interface MarketFormFieldsProps {
  form: UseFormReturn<MarketFormValues>;
  categories: Category[];
  /** Every input; false unless the market is draft or open (design 3.4). */
  disabled?: boolean;
  /**
   * The open market's edit form (#80, ADR-0101; ADR-0093 decision 2 #172 item 14): the version
   * items — the question, the rule items and the times — are drawn but off, since after the open
   * they change by a supplement alone; the category, the tags and the image stay live.
   */
  versionItemsLocked?: boolean;
  /** The slug is chosen at creation only. */
  showSlug?: boolean;
  /**
   * The 담당 관리자 select (#401, ADR-0222): on 시장 만들기 and a draft's edit. Past the draft the
   * 운영 설정 card changes it with a reason, and the edit form leaves it out.
   */
  showAssignedAdmin?: boolean;
  /**
   * A market past its open: its scheduled open and scheduled judgement are fixed (#172 item 14), so
   * their inputs say so (`MarketTimeFields`).
   */
  timesFixed?: boolean;
  /** An approved market's edit form (#404): its scheduled open alone locks (`MarketTimeFields`). */
  openFixed?: boolean;
  /**
   * The 선행 마감 gap the edited market is held to (`AdminMarket.leadCloseGapMinutes`), shown under
   * the announcement time; absent on 시장 만들기.
   */
  leadCloseGapMinutes?: number | null;
  /**
   * The market being edited, passed straight to the 미리보기 so an already-traded market previews
   * at its LIVE price and volume rather than as an untraded draft. Absent on 시장 만들기.
   */
  base?: AdminMarket;
}

/**
 * The inputs of the market form (PLAN 12), shared by 시장 만들기 and the detail's 수정 card so
 * the two cannot drift. The owner holds the `useForm` and decides what a submit means.
 *
 * The order is the open-items check's (OPEN_ITEMS, #23, #22): the question (and the slug, chosen
 * with it at creation), the rule items as one group (`MarketRuleFields`), the times and the
 * judgement time zone as another (`MarketTimeFields`, the close time among them), the category,
 * the tags and the 담당 관리자 (#401); then the image, which the check does not ask for.
 *
 * The 미리보기 beneath them (Q-M3-6) is fed from the same `watch()`, so both screens got it at
 * once and neither can show a stale card.
 *
 * On an open market (`versionItemsLocked`, #80) the question, the rule items and the times stay on
 * screen but off — the e2e and the admin read them there — and the 규칙 보충 panel above is where
 * they change.
 */
export function MarketFormFields({
  form,
  categories,
  disabled = false,
  versionItemsLocked = false,
  showSlug = false,
  showAssignedAdmin = true,
  timesFixed = false,
  openFixed = false,
  leadCloseGapMinutes,
  base,
}: MarketFormFieldsProps) {
  const {
    register,
    watch,
    formState: { errors },
  } = form;
  // The whole values object: `watch()` re-renders this component on every keystroke, which is
  // what makes the preview below track typing.
  const values = watch();
  const disputeWindowMinutes = usePreviewDisputeWindow(base, values.title);
  // The flat `GET /categories` list as the two-level tree the select draws (ADR-0041). Grouped
  // here on every render rather than memoised: it is a few dozen rows, and `watch()` above
  // already re-renders this component per keystroke for the preview's sake.
  const tree = groupCategories(categories);
  const versionItemsOff = disabled || versionItemsLocked;

  return (
    <Stack gap="3">
      <Field.Root invalid={!!errors.title} required disabled={versionItemsOff}>
        <Field.Label>{copy.adminMarketTitle}</Field.Label>
        <Input autoComplete="off" data-testid="market-title" {...register('title')} />
        <Field.ErrorText>{errors.title?.message}</Field.ErrorText>
      </Field.Root>

      {showSlug && (
        <Field.Root invalid={!!errors.slug} disabled={disabled} maxW="md">
          <Field.Label>{copy.adminMarketSlug}</Field.Label>
          <Input autoComplete="off" data-testid="market-slug" {...register('slug')} />
          <Field.ErrorText>{errors.slug?.message}</Field.ErrorText>
        </Field.Root>
      )}

      <MarketRuleFields
        form={form}
        disabled={versionItemsOff}
        hint={versionItemsLocked ? null : undefined}
      />

      <MarketTimeFields
        form={form}
        disabled={versionItemsOff}
        fixed={timesFixed}
        openFixed={openFixed}
        leadCloseGapMinutes={leadCloseGapMinutes}
      />

      <Field.Root invalid={!!errors.categoryId} required disabled={disabled} maxW="md">
        <Field.Label>{copy.adminMarketCategory}</Field.Label>
        <NativeSelect.Root>
          {/* A native `<select>` with `<optgroup>`s rather than a custom menu: the tree is
              two levels deep by convention (ADR-0041), which is exactly the one level of
              grouping the element has built in, and the screen reader, the keyboard and the
              mobile picker all already know how to read a group label.

              A market is filed under a LEAF: a parent that has active leaves is the group's
              label and not an option of its own, the way Kalshi files a series under a
              sub-category and never under "Economics" itself — and the API refuses it naming
              `categoryId` (#17, ADR-0093 decision 2 #172 item 1: 'subcategories'). A parent with
              no active leaves is offered as a plain option instead: it is a leaf itself. The
              list is the public one, so a hidden category, or one under a hidden parent, is not
              offered at all.

              The one hidden option per group is for a market that already sits on such a
              parent — filed before its leaves existed: neither the seed (ADR-0041) nor an
              admin adding a sub-category (#17) moves existing rows, and an edit that keeps the
              category is not checked again. `marketToFormValues` prefills that parent's id, and
              a `<select>` whose value matches no option displays as blank while the form holds
              the id, so the admin would read 카테고리 선택 for a market that is in 경제.
              `hidden` keeps it out of the list, `disabled` keeps a browser that ignores
              `hidden` (older iOS) from letting it be picked, and the closed control still
              shows the option a programmatic value selects — the placeholder trick, applied
              to a real row. It is always in the DOM, never gated on the current value: the
              form writes the select through its ref on mount and on reset, and an option
              that appears a render later would be too late for either. */}
          <NativeSelect.Field
            placeholder={copy.adminMarketCategoryPlaceholder}
            data-testid="market-category"
            {...register('categoryId')}
          >
            {tree.map(({ category: parent, children }) =>
              children.length === 0 ? (
                <option key={parent.id} value={String(parent.id)}>
                  {parent.nameKo}
                </option>
              ) : (
                <optgroup key={parent.id} label={parent.nameKo}>
                  <option value={String(parent.id)} disabled hidden>
                    {parent.nameKo}
                  </option>
                  {children.map((leaf) => (
                    <option key={leaf.id} value={String(leaf.id)}>
                      {leaf.nameKo}
                    </option>
                  ))}
                </optgroup>
              ),
            )}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        <Field.ErrorText>{errors.categoryId?.message}</Field.ErrorText>
      </Field.Root>

      <MarketTagsField form={form} disabled={disabled} />

      {showAssignedAdmin && <MarketAssignedAdminField form={form} disabled={disabled} />}

      <Field.Root invalid={!!errors.imageUrl} disabled={disabled}>
        <Field.Label>{copy.adminMarketImageUrl}</Field.Label>
        <Input
          type="url"
          autoComplete="off"
          placeholder={copy.adminMarketImageUrlPlaceholder}
          data-testid="market-image-url"
          {...register('imageUrl')}
        />
        <Field.ErrorText>{errors.imageUrl?.message}</Field.ErrorText>
      </Field.Root>

      <MarketPreview
        values={values}
        categories={categories}
        base={base}
        disputeWindowMinutes={disputeWindowMinutes}
      />
    </Stack>
  );
}
