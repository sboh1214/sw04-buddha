'use client';

import { Badge, Button, HStack, Heading, RadioGroup, Stack, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { useDesignPreview } from '@/components/ui/design-preview';
import { copy } from '@/copy';
import { useMe } from '@/hooks/use-me';
import { designHint, designName, designPreviewFor, writeDesignPreview } from '@/lib/design-preview';
import { DEFAULT_DESIGN, DESIGNS, isDesign } from '@/theme/designs';

/**
 * 디자인 미리보기 (#396, ADR-0217): the three designs, the members' default marked, and the one
 * this tab draws for this admin picked. Picking one draws it at once on every screen of this tab
 * for this account (lib/design-preview.ts); picking the default, or 기본 디자인으로, ends the
 * preview. The choice waits for the profile, whose account the pick is kept under. Light and dark
 * stay MY's switch (and the header's button from md up), under any design.
 */
export function AdminDesign() {
  const { data: me } = useMe();
  const preview = designPreviewFor(useDesignPreview(), me);
  return (
    <Stack gap="5" data-testid="admin-design">
      <Heading as="h3" size="lg">
        {copy.adminDesign}
      </Heading>
      <Text fontSize="sm" color="fg.muted">
        {copy.adminDesignIntro}
      </Text>
      <Button asChild variant="outline" alignSelf="start">
        <NextLink href="/admin/design/gallery" prefetch={false} data-testid="design-gallery-link">
          {copy.designGallery}
        </NextLink>
      </Button>
      <RadioGroup.Root
        value={preview ?? DEFAULT_DESIGN}
        disabled={me === undefined}
        onValueChange={(details) => {
          if (me !== undefined && isDesign(details.value)) {
            writeDesignPreview({ design: details.value, account: me.id });
          }
        }}
        colorPalette="brand"
      >
        <RadioGroup.Label fontWeight="medium" mb="2">
          {copy.adminDesignChoice}
        </RadioGroup.Label>
        <Stack gap="3">
          {DESIGNS.map((design) => (
            <RadioGroup.Item
              key={design}
              value={design}
              alignItems="flex-start"
              data-testid={`design-option-${design}`}
            >
              <RadioGroup.ItemHiddenInput />
              <RadioGroup.ItemIndicator />
              <Stack gap="0.5">
                <HStack gap="2">
                  <RadioGroup.ItemText fontWeight="medium">
                    {designName(design)}
                  </RadioGroup.ItemText>
                  {design === DEFAULT_DESIGN && (
                    <Badge size="sm" variant="subtle">
                      {copy.designDefaultBadge}
                    </Badge>
                  )}
                </HStack>
                <Text fontSize="sm" color="fg.muted">
                  {designHint(design)}
                </Text>
              </Stack>
            </RadioGroup.Item>
          ))}
        </Stack>
      </RadioGroup.Root>
      {preview !== null && (
        <Button
          alignSelf="flex-start"
          size="sm"
          variant="outline"
          onClick={() => writeDesignPreview(null)}
          data-testid="design-preview-off"
        >
          {copy.designPreviewOff}
        </Button>
      )}
    </Stack>
  );
}
