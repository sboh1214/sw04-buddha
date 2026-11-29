'use client';

import {
  Alert,
  Button,
  Card,
  Field,
  HStack,
  Input,
  Link as ChakraLink,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { MARKET_NEWS_TITLE_MAX, MARKET_SOURCE_MAX, MARKET_SOURCE_URL_MAX } from '@buddha/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import {
  adminMarketKey,
  adminMarketNewsKey,
  applyMarketNews,
  useAdminMarketNews,
} from '@/hooks/use-admin-markets';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { nicknameShown } from '@/lib/account-closure';
import {
  EMPTY_MARKET_NEWS_FORM,
  MARKET_NEWS_UNAVAILABLE_TEXT,
  type MarketNewsFormField,
  type MarketNewsFormValues,
  marketNewsDraftErrors,
  marketNewsEditErrors,
  marketNewsFormValues,
  marketNewsRefusal,
  marketNewsWindowText,
  newsHint,
  newsUnavailable,
  toCreateMarketNewsBody,
  toUpdateMarketNewsBody,
} from '@/lib/admin-market-news';
import { type AdminMarket, type AdminMarketNewsItem, api, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { isHttpUrl } from '@/lib/market-form';
import { publishedAtWait } from '@/lib/market-pause';
import { listSection } from '@/lib/query-client';

/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-2, 82-5, 82-6, 82-7, 82-10) on the admin market
 * detail, after 관련 시장: the items an operator entered by hand for this market — added one at a
 * time from the form (82-2: no outside collection), each its title, source name, source address
 * and publish time in KST (82-5, ADR-0061 #60-8), listed in the member's order with who added it
 * and when and its last edit — each row edited in its place or deleted behind a confirmation
 * (82-6: a delete removes it from the detail at once and cannot be undone). One admin does it,
 * the actor and the time recorded, no reason and no approval (82-6).
 *
 * Only while the market is 개장 예정, 거래 중 or 거래 일시 중단 and before its close, read at
 * `readAt` (82-7, `newsUnavailable`): otherwise the form is a line saying why and 고치기·삭제 are
 * off — the items stay on the detail. The server decides at its own clock; a refusal for the
 * status or the close reads the market again, so the line comes, and its toast says what that
 * read says (`marketNewsWindowText` — a market sent back to draft meanwhile is not public, not
 * ended).
 *
 * The publish time takes no `max` (as the pause's publication instant): a time after now is a
 * draft error under the field, and the form draws again once that minute has come
 * (`publishedAtWait`), so the error lifts by itself (I-18). A title holding a D21 or D22 word is
 * refused with the words named (82-10, I-25) — before sending, and again if the server says so.
 * An edit checks only the fields it changes, as the server does (`marketNewsEditErrors`, I-6): a
 * stored value is not checked again.
 *
 * All of it is the admin on screen's (ADR-0092; owner decision 2026-10-26 17:21 answer 1): every
 * write names that admin (`expectedAccountId` — in the body of an add or an edit, in the query of
 * a delete), the add form is drawn again for each admin (`key`) with its fields off until that
 * admin is known (`OperatorFieldset`), and the item opened for editing and the delete's
 * confirmation are held for the admin who opened them (`useHeldForOperator`): once `['me']` turns
 * from A to B in place they close with what A typed. A refusal naming the account asks for the
 * session again (`useSessionChanged`).
 */
export function MarketNewsPanel({ market, readAt }: { market: AdminMarket; readAt: number }) {
  const queryClient = useQueryClient();
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const news = useAdminMarketNews(market.id);
  const rows = news.data ?? [];
  const section = listSection(news, rows.length);
  const unavailable = newsUnavailable(market, readAt);
  const [editing, setEditing] = useHeldForOperator<string>();
  const [deleting, setDeleting] = useHeldForOperator<AdminMarketNewsItem>();

  /** A refused write: its toast, and the market or the list read again when that is the why. */
  const onRefused = (error: unknown, values: MarketNewsFormValues | null) => {
    sessionChanged(error);
    const refusal = marketNewsRefusal(error, values);
    if (refusal.reread === 'window') {
      // The status or the close refused it: the market is read first, and the toast says why from
      // that read, as the line in the form's place then does (ADR-0184 I-18). A read that fails
      // leaves the market as it was, and the toast says the window ended.
      const key = adminMarketKey(market.id);
      void queryClient.invalidateQueries({ queryKey: key }).then(() => {
        const fresh = queryClient.getQueryData<AdminMarket>(key);
        toaster.create({ type: 'error', title: marketNewsWindowText(fresh, Date.now()) });
      });
      return;
    }
    toaster.create({ type: 'error', title: refusal.message });
    if (refusal.reread === 'market') {
      void queryClient.invalidateQueries({ queryKey: adminMarketKey(market.id) });
    }
    if (refusal.reread === 'list') {
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: adminMarketNewsKey(market.id) });
    }
  };

  const create = useMutation({
    mutationFn: async ({ values, by }: { values: MarketNewsFormValues; by: string }) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/news', {
          params: { path: { id: market.id } },
          body: { ...toCreateMarketNewsBody(values), expectedAccountId: by },
        }),
      ).data,
    onSuccess: async (fresh) => {
      toaster.create({ type: 'success', title: copy.adminMarketNewsCreated });
      await applyMarketNews(queryClient, market.id, fresh);
    },
    onError: (error, { values }) => onRefused(error, values),
  });

  const update = useMutation({
    mutationFn: async ({
      item,
      values,
      by,
    }: {
      item: AdminMarketNewsItem;
      values: MarketNewsFormValues;
      by: string;
    }) => {
      // Only what changed; the same values again are no request (ADR-0184 I-6).
      const fields = toUpdateMarketNewsBody(values, item);
      if (Object.keys(fields).length === 0) return undefined;
      return unwrap(
        await api.PATCH('/api/v1/admin/markets/{id}/news/{newsId}', {
          params: { path: { id: market.id, newsId: item.id } },
          body: { ...fields, expectedAccountId: by },
        }),
      ).data;
    },
    onSuccess: async (fresh) => {
      setEditing(null);
      if (fresh === undefined) return;
      toaster.create({ type: 'success', title: copy.adminMarketNewsSaved });
      await applyMarketNews(queryClient, market.id, fresh);
    },
    onError: (error, { values }) => onRefused(error, values),
  });

  const remove = useMutation({
    mutationFn: async ({ newsId, by }: { newsId: string; by: string }) =>
      unwrap(
        await api.DELETE('/api/v1/admin/markets/{id}/news/{newsId}', {
          params: {
            path: { id: market.id, newsId },
            // A DELETE has no body: the admin on screen rides in the query.
            query: { expectedAccountId: by },
          },
        }),
      ).data,
    onSuccess: async (fresh) => {
      toaster.create({ type: 'success', title: copy.adminMarketNewsDeleted });
      setDeleting(null);
      await applyMarketNews(queryClient, market.id, fresh);
    },
    onError: (error) => {
      setDeleting(null);
      onRefused(error, null);
    },
  });

  return (
    <Card.Root data-testid="admin-market-news">
      <Card.Header>
        <Stack gap="1">
          <Text fontWeight="semibold">{copy.adminMarketNews}</Text>
          <Text fontSize="sm" color="fg.muted" data-testid="admin-market-news-hint">
            {newsHint()}
          </Text>
          <Text fontSize="sm" color="fg.muted" data-testid="admin-market-news-no-effect">
            {copy.adminMarketNewsHintNoEffect}
          </Text>
        </Stack>
      </Card.Header>
      <Card.Body>
        <Stack gap="5">
          {unavailable === null ? (
            <NewsForm
              key={operatorId ?? ''}
              testId="admin-market-news-new"
              submitLabel={copy.adminMarketNewsCreate}
              initial={EMPTY_MARKET_NEWS_FORM}
              resetOnSuccess
              submitDisabled={operatorId === undefined}
              onSubmit={(values) =>
                operatorId === undefined
                  ? Promise.reject(new Error('the admin on screen is not known yet'))
                  : create.mutateAsync({ values, by: operatorId })
              }
            />
          ) : (
            <Text color="fg.muted" data-testid="admin-market-news-unavailable">
              {MARKET_NEWS_UNAVAILABLE_TEXT[unavailable]}
            </Text>
          )}

          <Stack gap="3">
            {section.stale && (
              <Alert.Root status="warning" role="status" data-testid="admin-market-news-stale">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{copy.marketRefreshFailed}</Alert.Description>
                </Alert.Content>
                <Button size="xs" variant="outline" ml="auto" onClick={() => void news.refetch()}>
                  {copy.retry}
                </Button>
              </Alert.Root>
            )}
            {section.body === 'pending' ? (
              <Skeleton height="12" />
            ) : section.body === 'failed' ? (
              <Alert.Root status="error" role="alert">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>{copy.errUnknown}</Alert.Description>
                </Alert.Content>
              </Alert.Root>
            ) : section.body === 'empty' ? (
              <Text color="fg.muted" data-testid="admin-market-news-empty">
                {copy.adminMarketNewsEmpty}
              </Text>
            ) : (
              <Stack gap="3" data-testid="admin-market-news-list">
                {rows.map((item) => (
                  <Stack
                    key={item.id}
                    gap="1"
                    borderWidth="1px"
                    borderRadius="l2"
                    p="3"
                    data-testid={`admin-market-news-${item.id}`}
                  >
                    {editing === item.id && unavailable === null ? (
                      <NewsForm
                        key={`${item.id}:${operatorId ?? ''}`}
                        testId={`admin-market-news-edit-form-${item.id}`}
                        submitLabel={copy.save}
                        initial={marketNewsFormValues(item)}
                        draftErrors={(values) => marketNewsEditErrors(values, item)}
                        submitDisabled={operatorId === undefined}
                        onSubmit={(values) =>
                          operatorId === undefined
                            ? Promise.reject(new Error('the admin on screen is not known yet'))
                            : update.mutateAsync({ item, values, by: operatorId })
                        }
                        onCancel={() => setEditing(null)}
                      />
                    ) : (
                      <>
                        <NewsLine item={item} />
                        <HStack gap="2" pt="1">
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={operatorId === undefined || unavailable !== null}
                            onClick={() => setEditing(item.id)}
                            data-testid={`admin-market-news-edit-${item.id}`}
                          >
                            {copy.adminMarketNewsEdit}
                          </Button>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={operatorId === undefined || unavailable !== null}
                            onClick={() => setDeleting(item)}
                            data-testid={`admin-market-news-delete-${item.id}`}
                          >
                            {copy.adminMarketNewsDelete}
                          </Button>
                        </HStack>
                      </>
                    )}
                  </Stack>
                ))}
              </Stack>
            )}
          </Stack>
        </Stack>

        <ConfirmDialog
          testId="admin-market-news-delete"
          open={deleting !== null}
          onClose={() => setDeleting(null)}
          title={copy.adminMarketNewsDeleteTitle}
          confirmLabel={copy.adminMarketNewsDelete}
          loading={remove.isPending}
          confirmDisabled={operatorId === undefined}
          onConfirm={() => {
            if (deleting && operatorId !== undefined) {
              remove.mutate({ newsId: deleting.id, by: operatorId });
            }
          }}
        >
          <Stack gap="2">
            <Text fontWeight="medium">{deleting?.title}</Text>
            <Text>{copy.adminMarketNewsDeleteBody}</Text>
          </Stack>
        </ConfirmDialog>
      </Card.Body>
    </Card.Root>
  );
}

/**
 * One item as the admin reads it: the title (the original's link, in a new tab) and the source
 * name, then '게시 <KST>', '등록 <nickname> · <KST>' ('탈퇴한 사용자' for a closed account,
 * ADR-0184 I-13) and, once edited, '고침 <KST>'. Who edited it is the work history's.
 */
export function NewsLine({ item }: { item: AdminMarketNewsItem }) {
  return (
    <Stack gap="0.5">
      {isHttpUrl(item.sourceUrl) ? (
        <ChakraLink
          href={item.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          fontWeight="semibold"
          textDecoration="underline"
          overflowWrap="anywhere"
          data-testid={`admin-market-news-title-${item.id}`}
        >
          {item.title}
        </ChakraLink>
      ) : (
        <Text
          fontWeight="semibold"
          overflowWrap="anywhere"
          data-testid={`admin-market-news-title-${item.id}`}
        >
          {item.title}
        </Text>
      )}
      <Text
        fontSize="sm"
        overflowWrap="anywhere"
        data-testid={`admin-market-news-source-${item.id}`}
      >
        {item.sourceName}
      </Text>
      <Text fontSize="xs" color="fg.muted" data-testid={`admin-market-news-published-${item.id}`}>
        {copy.adminMarketNewsPublishedLabel} {formatKst(item.publishedAt)}
      </Text>
      <Text fontSize="xs" color="fg.muted" data-testid={`admin-market-news-created-${item.id}`}>
        {copy.adminMarketNewsCreatedBy}{' '}
        <Text as="span" data-testid={`admin-market-news-created-by-${item.id}`}>
          {nicknameShown(item.createdBy.nickname)}
        </Text>{' '}
        · {formatKst(item.createdAt)}
      </Text>
      {item.editedAt !== null && (
        <Text fontSize="xs" color="fg.muted" data-testid={`admin-market-news-edited-${item.id}`}>
          {copy.adminMarketNewsEditedAt} {formatKst(item.editedAt)}
        </Text>
      )}
    </Stack>
  );
}

/**
 * An item's four fields with their bounds, for adding one and for editing one. What it says under
 * a field is the draft's error (`draftErrors`: every field's for an add, the changed fields' only
 * for an edit) once that field holds something or a send was tried, or the server's refusal of it
 * until that field changes; every refusal is a toast as well (the caller's, ADR-0184 I-18). A
 * refused send keeps what was typed; an added item empties the form when `resetOnSuccess`. Its
 * fields and buttons are off with `submitDisabled` — while the admin on screen is not known — so
 * nothing is typed for nobody (`OperatorFieldset`, ADR-0092 answer 1).
 */
export function NewsForm({
  testId,
  submitLabel,
  initial,
  resetOnSuccess = false,
  draftErrors = marketNewsDraftErrors,
  submitDisabled = false,
  onSubmit,
  onCancel,
}: {
  testId: string;
  submitLabel: string;
  initial: MarketNewsFormValues;
  resetOnSuccess?: boolean;
  /**
   * The draft's errors, said under the fields and holding back a send: every field's for an add
   * (`marketNewsDraftErrors`, the default), the fields an edit sends only for an edit
   * (`marketNewsEditErrors`, I-6) — a stored value is not checked again, as the server does not.
   */
  draftErrors?: (values: MarketNewsFormValues) => Partial<Record<MarketNewsFormField, string>>;
  /** While the admin on screen is not known (`GET /me` has not answered): nothing to send as. */
  submitDisabled?: boolean;
  onSubmit: (values: MarketNewsFormValues) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState<MarketNewsFormValues>(initial);
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<{ field: MarketNewsFormField; message: string } | null>(
    null,
  );
  // Reads the clock as the form draws: while the time typed is after now, draw again once that
  // minute has come, so the sentence goes by itself. No wait left (the minute came between the
  // draw and this effect) is a draw again at once, and that draw sets no timer.
  const errors = draftErrors(values);
  const [drawn, setDrawn] = useState(0);
  const afterNow = errors.publishedAt === copy.errMarketNewsPublishedAtAfter;
  useEffect(() => {
    if (!afterNow) return;
    const wait = publishedAtWait(values.publishedLocal, Date.now()) ?? 0;
    const timer = setTimeout(() => setDrawn((count) => count + 1), wait);
    return () => clearTimeout(timer);
  }, [afterNow, values.publishedLocal, drawn]);

  const typed: Record<MarketNewsFormField, string> = {
    title: values.title,
    sourceName: values.sourceName,
    sourceUrl: values.sourceUrl,
    publishedAt: values.publishedLocal,
  };
  const shown = (field: MarketNewsFormField): string | undefined =>
    refused?.field === field
      ? refused.message
      : tried || typed[field] !== ''
        ? errors[field]
        : undefined;
  const change = (field: keyof MarketNewsFormValues, value: string) => {
    setValues((held) => ({ ...held, [field]: value }));
    const named: MarketNewsFormField = field === 'publishedLocal' ? 'publishedAt' : field;
    if (refused?.field === named) setRefused(null);
  };

  const submit = async () => {
    setTried(true);
    setRefused(null);
    if (Object.keys(draftErrors(values)).length > 0) return;
    setSending(true);
    try {
      await onSubmit(values);
      if (resetOnSuccess) {
        setValues(EMPTY_MARKET_NEWS_FORM);
        setTried(false);
      }
    } catch (error) {
      // The toast is the caller's (its mutation's onError); the field's sentence is the form's.
      const refusal = marketNewsRefusal(error, values);
      if (refusal.field !== null) setRefused({ field: refusal.field, message: refusal.message });
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      noValidate
      data-testid={testId}
    >
      <OperatorFieldset disabled={submitDisabled}>
        <Stack gap="3">
          <Field.Root invalid={shown('title') !== undefined} required>
            <Field.Label>{copy.adminMarketNewsTitle}</Field.Label>
            <Input
              autoComplete="off"
              // UTF-16 units: twice the code points (the schema's wire bound), so an emoji title is
              // never cut short; the count under the field is the rule (ADR-0184 I-8).
              maxLength={MARKET_NEWS_TITLE_MAX * 2}
              value={values.title}
              onChange={(event) => change('title', event.target.value)}
              data-testid={`${testId}-title`}
            />
            <Field.ErrorText data-testid={`${testId}-title-error`}>
              {shown('title')}
            </Field.ErrorText>
          </Field.Root>
          <Field.Root invalid={shown('sourceName') !== undefined} required>
            <Field.Label>{copy.adminMarketNewsSourceName}</Field.Label>
            <Input
              autoComplete="off"
              maxLength={MARKET_SOURCE_MAX}
              value={values.sourceName}
              onChange={(event) => change('sourceName', event.target.value)}
              data-testid={`${testId}-source-name`}
            />
            <Field.ErrorText data-testid={`${testId}-source-name-error`}>
              {shown('sourceName')}
            </Field.ErrorText>
          </Field.Root>
          <Field.Root invalid={shown('sourceUrl') !== undefined} required>
            <Field.Label>{copy.adminMarketNewsSourceUrl}</Field.Label>
            <Input
              type="url"
              autoComplete="off"
              maxLength={MARKET_SOURCE_URL_MAX}
              placeholder="https://"
              value={values.sourceUrl}
              onChange={(event) => change('sourceUrl', event.target.value)}
              data-testid={`${testId}-source-url`}
            />
            <Field.ErrorText data-testid={`${testId}-source-url-error`}>
              {shown('sourceUrl')}
            </Field.ErrorText>
          </Field.Root>
          <Field.Root invalid={shown('publishedAt') !== undefined} required>
            <Field.Label>{copy.adminMarketNewsPublishedAt}</Field.Label>
            {/* No `max` (I-18): a minute not yet come is said under the field and lifts as it
                comes; the server's clock decides. */}
            <Input
              type="datetime-local"
              value={values.publishedLocal}
              onChange={(event) => change('publishedLocal', event.target.value)}
              data-testid={`${testId}-published-at`}
            />
            <Field.ErrorText data-testid={`${testId}-published-at-error`}>
              {shown('publishedAt')}
            </Field.ErrorText>
          </Field.Root>
          <HStack gap="2">
            <Button
              type="submit"
              size="sm"
              loading={sending}
              disabled={submitDisabled}
              data-testid={`${testId}-submit`}
            >
              {submitLabel}
            </Button>
            {onCancel && (
              <Button size="sm" variant="ghost" onClick={onCancel} data-testid={`${testId}-cancel`}>
                {copy.cancel}
              </Button>
            )}
          </HStack>
        </Stack>
      </OperatorFieldset>
    </form>
  );
}
