'use client';

import {
  Badge,
  Button,
  Checkbox,
  Field,
  HStack,
  NativeSelect,
  Stack,
  Text,
} from '@chakra-ui/react';
import { seriesPlanText, type SeriesPlanInput } from '@buddha/shared';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { copy } from '@/copy';
import type { PlanWrite } from '@/hooks/use-admin-series-plans';
import { calendarLocalTime } from '@/lib/admin-calendar';
import { labels } from '../series-copy';
import { planText } from './plan-copy';

function period(input: SeriesPlanInput) {
  return input.startsAt && input.endsAt
    ? `${calendarLocalTime(input.startsAt).replace('T', ' ')} – ${calendarLocalTime(input.endsAt).replace('T', ' ')} KST`
    : '';
}

function InputText({ input }: { input: SeriesPlanInput }) {
  return (
    <Stack gap="1" overflowWrap="anywhere">
      <Text whiteSpace="pre-wrap" fontWeight="semibold">
        {input.title}
      </Text>
      <Text fontSize="xs" color="fg.muted">
        {input.targetId}
      </Text>
      {input.kind === 'event' && <Text fontSize="sm">{period(input)}</Text>}
    </Stack>
  );
}

function Decision({
  input,
  write,
  busy,
}: {
  input: SeriesPlanInput;
  write: PlanWrite;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState(false);
  const revoke = input.approvalId !== null;
  const label = revoke ? planText.revoke : planText.approve;
  const eligible = revoke || seriesPlanText.safeParse(input.title).success;
  const ready = !busy && eligible && (revoke || checked);
  const close = () => setOpen(false);
  return (
    <Stack gap="2" alignSelf="stretch">
      <InputText input={input} />
      {!eligible && <Text fontSize="sm">{planText.ineligible}</Text>}
      <HStack flexWrap="wrap">
        <Badge colorPalette={revoke ? 'green' : 'gray'}>
          {revoke ? planText.approved : planText.unapproved}
        </Badge>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={busy || !eligible}
          data-testid={`plan-${revoke ? 'revoke' : 'approve'}-${input.kind}`}
          onClick={() => {
            write.reset();
            setChecked(false);
            setOpen(true);
          }}
        >
          {label}
        </Button>
      </HStack>
      {open && (
        <ConfirmDialog
          open
          onClose={close}
          testId="plan-input"
          title={label}
          confirmLabel={label}
          confirmDisabled={!ready}
          loading={write.isPending}
          initialFocus="dismiss"
          onConfirm={() => {
            if (ready) write.mutate({ kind: 'input', input }, { onSettled: close });
          }}
        >
          <Stack gap="3">
            <Text>{input.kind === 'theme' ? labels.theme : labels.event}</Text>
            <InputText input={input} />
            <Text>{revoke ? planText.revokeEffect : planText.permission}</Text>
            {!revoke && <Text fontSize="sm">{planText.limits}</Text>}
            {!revoke && (
              <Checkbox.Root
                checked={checked}
                disabled={write.isPending}
                data-testid="plan-public-facts"
                onCheckedChange={(event) => setChecked(event.checked === true)}
              >
                <Checkbox.HiddenInput />
                <Checkbox.Control />
                <Checkbox.Label>{planText.confirmSafe}</Checkbox.Label>
              </Checkbox.Root>
            )}
          </Stack>
        </ConfirmDialog>
      )}
    </Stack>
  );
}

export function InputPicker({
  kind,
  inputs,
  selected,
  onChange,
  write,
  busy,
}: {
  kind: SeriesPlanInput['kind'];
  inputs: SeriesPlanInput[];
  selected: SeriesPlanInput | undefined;
  onChange: (targetId: string) => void;
  write: PlanWrite;
  busy: boolean;
}) {
  const options = inputs.filter((input) => input.kind === kind);
  return (
    <Stack minW="0">
      <Field.Root>
        <Field.Label>{kind === 'theme' ? labels.theme : copy.adminNavSchedules}</Field.Label>
        <NativeSelect.Root>
          <NativeSelect.Field
            value={selected?.targetId ?? ''}
            data-testid={`plan-${kind}Id`}
            onChange={(event) => onChange(event.target.value)}
          >
            <option value="">{labels.select}</option>
            {options.map((input) => (
              <option key={input.targetId} value={input.targetId}>
                {input.approvalId ? planText.approved : planText.unapproved} · {input.title}{' '}
                {period(input)} · {input.targetId}
              </option>
            ))}
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
      </Field.Root>
      {/* A change to text, dates or approval history must retire the open
          confirmation and its checkbox, including approval followed by revocation. */}
      {selected && (
        <Decision key={JSON.stringify(selected)} input={selected} write={write} busy={busy} />
      )}
    </Stack>
  );
}
