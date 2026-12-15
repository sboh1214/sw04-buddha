'use client';

import { ADMIN_ALERTS_PATH, type AdminAlertGroup, type AdminAlertsFilter } from '@buddha/shared';
import {
  Alert,
  Badge,
  Button,
  Code,
  Heading,
  HStack,
  Link,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import NextLink from 'next/link';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { copy } from '@/copy';
import { useAdminAlerts } from '@/hooks/use-admin-alerts';
import {
  adminAlertAttemptsText,
  adminAlertChannelLabel,
  adminAlertParamLines,
  adminAlertStatusPalette,
  adminAlertStatusText,
  adminAlertUrgencyLabel,
  draftReviewAlertLink,
  operationsAlert,
  reconciliationAlert,
} from '@/lib/admin-alerts';
import { type AdminAlert, type AdminAlertDelivery } from '@/lib/api';
import { formatKst } from '@/lib/datetime';

const groupLabels = {
  generation: copy.adminDailyGeneration,
  protection: copy.adminDailyProtection,
  fault: copy.adminDailyFault,
  urgent: copy.adminDailyUrgent,
} satisfies Record<AdminAlertGroup, string>;

function ClearFilter() {
  return (
    <Link asChild>
      <NextLink href={ADMIN_ALERTS_PATH} data-testid="admin-alerts-clear">
        {copy.adminAlertsClearFilter}
      </NextLink>
    </Link>
  );
}

export function InvalidAlertsFilter() {
  return (
    <Stack gap="2">
      <Text role="alert" data-testid="admin-alerts-invalid">
        {copy.adminAlertsFilterInvalid}
      </Text>
      <ClearFilter />
    </Stack>
  );
}

/**
 * 관리자 알림 (#397, ADR-0218; M15-Q5 '모두 관리자 화면 목록에도 남김'): every alert written to the
 * outbox, newest first — its urgency, type, event key, parameters and instant in Seoul — with a
 * line per admin it was written for: the nickname (탈퇴 for one closed since), the channel, the
 * result with the reason of one not sent, and the attempts. No number, no address: the API answers
 * neither. Read-only. 20 per page with 더 보기 (A-M2-5); a 더 보기 that failed keeps the alerts read
 * so far and says so above its button (`LoadMoreFailed`, owner decision 2026-10-20 7), and only a
 * first read that failed shows the error in their place.
 */
export function AdminAlerts({ filter }: { filter?: AdminAlertsFilter }) {
  const alerts = useAdminAlerts(filter);
  const items = alerts.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <Stack gap="4" data-testid="admin-alerts">
      {filter && (
        <HStack gap="3" flexWrap="wrap" justify="space-between">
          <Heading as="h2" size="md" data-testid="admin-alerts-filter">
            {copy.adminAlertsFilter
              .replace('{day}', filter.day)
              .replace('{group}', groupLabels[filter.group])}
          </Heading>
          <ClearFilter />
        </HStack>
      )}
      <Text color="fg.muted">{copy.adminAlertsIntro}</Text>
      {alerts.isPending ? (
        <Skeleton height="24" />
      ) : alerts.isLoadingError ? (
        <Alert.Root status="error" role="alert">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{copy.errUnknown}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      ) : items.length === 0 ? (
        <Text color="fg.muted" data-testid="admin-alerts-empty">
          {filter ? copy.adminAlertsFilterEmpty : copy.adminAlertsEmpty}
        </Text>
      ) : (
        <Stack gap="2">
          <Stack as="ol" gap="2" listStyleType="none" data-testid="admin-alerts-list">
            {items.map((alert) => (
              <AlertRow key={alert.id} alert={alert} />
            ))}
          </Stack>
          {alerts.hasNextPage && (
            <>
              <LoadMoreFailed
                list={alerts}
                message={copy.errUnknown}
                data-testid="admin-alerts-more-failed"
              />
              <Button
                alignSelf="center"
                size="sm"
                variant="ghost"
                loading={alerts.isFetchingNextPage}
                onClick={() => void alerts.fetchNextPage()}
                data-testid="admin-alerts-more"
              >
                {copy.loadMore}
              </Button>
            </>
          )}
        </Stack>
      )}
    </Stack>
  );
}

/** One alert: what and when, its parameters, then a line per admin's delivery. */
function AlertRow({ alert }: { alert: AdminAlert }) {
  const watch = reconciliationAlert(alert);
  const operation = operationsAlert(alert);
  const title = watch?.cause ?? operation?.title;
  const params = watch ? [] : (operation?.lines ?? adminAlertParamLines(alert.params));
  const review = draftReviewAlertLink(alert);
  return (
    <Stack
      as="li"
      borderWidth="1px"
      borderRadius="l2"
      p="3"
      gap="2"
      data-testid={`admin-alert-${alert.eventKey}`}
    >
      <HStack gap="2" flexWrap="wrap" align="baseline">
        <Badge
          colorPalette={alert.urgency === 'urgent' ? 'red' : 'gray'}
          variant="subtle"
          data-testid="admin-alert-urgency"
        >
          {adminAlertUrgencyLabel(alert.urgency)}
        </Badge>
        {title ? (
          <Text fontWeight="semibold" data-testid="admin-alert-type">
            {title}
          </Text>
        ) : (
          <Code size="sm" data-testid="admin-alert-type">
            {alert.type}
          </Code>
        )}
        <Text fontSize="sm" color="fg.muted" data-testid="admin-alert-created-at">
          {formatKst(alert.createdAt)}
        </Text>
        {review && (
          <Link asChild fontSize="sm">
            <NextLink href={review.href} data-testid="admin-alert-draft-review">
              {review.label}
            </NextLink>
          </Link>
        )}
      </HStack>
      {watch && (
        <Stack fontSize="sm" gap="1" data-testid="admin-alert-reconciliation">
          {watch.pause && <Text>{watch.pause}</Text>}
          {watch.resultId && (
            <Text>
              {copy.adminAlertsReconciliationResult} {watch.resultId}
            </Text>
          )}
          {watch.market && (
            <Link asChild alignSelf="start" wordBreak="break-all">
              <NextLink href={watch.market.href} data-testid="admin-alert-reconciliation-market">
                {copy.adminAlertsReconciliationMarket} {watch.market.id}
              </NextLink>
            </Link>
          )}
        </Stack>
      )}
      <Text fontSize="sm" color="fg.muted" wordBreak="break-all" data-testid="admin-alert-key">
        {copy.adminAlertsEventKey} {alert.eventKey}
      </Text>
      {params.length > 0 && (
        <Stack as="ul" gap="0" listStyleType="none" fontSize="sm" data-testid="admin-alert-params">
          {params.map((line) => (
            <Text as="li" key={line} wordBreak="break-all">
              {line}
            </Text>
          ))}
        </Stack>
      )}
      {operation?.link && (
        <Link asChild alignSelf="start" wordBreak="break-all" fontSize="sm">
          <NextLink href={operation.link.href} data-testid="admin-alert-operation-link">
            {operation.link.label}
          </NextLink>
        </Link>
      )}
      {alert.type === 'operations_digest' && (
        <Link asChild alignSelf="start" wordBreak="break-all" fontSize="sm">
          <NextLink href="/admin/markets?status=draft" data-testid="admin-alert-drafts-link">
            {copy.adminAlertsSeriesDrafts}
          </NextLink>
        </Link>
      )}
      {alert.deliveries.length === 0 ? (
        <Text fontSize="sm" color="fg.muted" data-testid="admin-alert-no-deliveries">
          {copy.adminAlertsNoDeliveries}
        </Text>
      ) : (
        <Stack as="ul" gap="1" listStyleType="none" data-testid="admin-alert-deliveries">
          {alert.deliveries.map((delivery) => (
            <DeliveryRow key={delivery.recipient.id} delivery={delivery} />
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/** One admin's delivery: who, which channel, what became of it, attempts and when. */
function DeliveryRow({ delivery }: { delivery: AdminAlertDelivery }) {
  const attempts = adminAlertAttemptsText(delivery.attempts);
  return (
    <HStack
      as="li"
      justify="space-between"
      align="baseline"
      gap="3"
      flexWrap="wrap"
      fontSize="sm"
      data-testid={`admin-alert-delivery-${delivery.recipient.id}`}
    >
      <HStack gap="2" flexWrap="wrap" minW="0">
        <Text
          fontWeight="medium"
          minW="0"
          wordBreak="break-all"
          data-testid="admin-alert-recipient"
        >
          {delivery.recipient.nickname ?? copy.adminClosedBadge}
        </Text>
        <Text color="fg.muted" data-testid="admin-alert-channel">
          {adminAlertChannelLabel(delivery.channel)}
        </Text>
      </HStack>
      <HStack gap="3" flexWrap="wrap">
        <Badge
          colorPalette={adminAlertStatusPalette(delivery.status)}
          variant="subtle"
          data-testid="admin-alert-status"
        >
          {adminAlertStatusText(delivery)}
        </Badge>
        {attempts !== null && (
          <Text color="fg.muted" data-testid="admin-alert-attempts">
            {attempts}
          </Text>
        )}
        {delivery.finishedAt !== null && (
          <Text color="fg.muted" data-testid="admin-alert-finished-at">
            {formatKst(delivery.finishedAt)}
          </Text>
        )}
      </HStack>
    </HStack>
  );
}
