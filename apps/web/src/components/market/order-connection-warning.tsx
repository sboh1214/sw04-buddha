'use client';

import { Alert, Button, Text } from '@chakra-ui/react';
import { useContext } from 'react';
import { ConnectionRetryContext } from '@/components/realtime/connection';
import { copy } from '@/copy';
import { useOrderPanel } from './order-panel-provider';

export function OrderConnectionWarning({ place }: { place: 'column' | 'sheet' }) {
  const panel = useOrderPanel();
  const retry = useContext(ConnectionRetryContext);
  if (panel.connected) return null;
  const { step } = panel.state;

  return (
    <Alert.Root
      status="warning"
      mb={step.name === 'confirm' ? '2' : undefined}
      role="status"
      id={`order-disconnected-${place}`}
      data-testid="order-disconnected"
    >
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>
          {step.name === 'submitting' || step.name === 'recovering'
            ? copy.orderPendingDisconnected
            : copy.orderDisconnected}
        </Alert.Description>
        <Text fontSize="sm" data-testid="order-last-update">
          {copy.orderLastBookUpdate} {panel.lastBookUpdate ?? copy.orderNoBookUpdate}
        </Text>
        {retry && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            alignSelf="flex-start"
            data-testid="order-connection-retry"
            onClick={retry}
          >
            {copy.orderConnectionRetry}
          </Button>
        )}
      </Alert.Content>
    </Alert.Root>
  );
}
