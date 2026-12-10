'use client';

import { Badge, Button, HStack, Heading, RadioGroup, Stack, Text } from '@chakra-ui/react';
import { useDesignPreview } from '@/components/ui/design-preview';
import { copy } from '@/copy';
import { designHint, designName, writeDesignPreview } from '@/lib/design-preview';
import { DEFAULT_DESIGN, DESIGNS, isDesign } from '@/theme/designs';

/**
 * 디자인 미리보기 (#396, ADR-0217): the three designs, the members' default marked, and the one
 * this tab draws picked. Picking one draws it at once on every screen of this tab
 * (lib/design-preview.ts); picking the default, or 기본 디자인으로, ends the preview. Light and dark
 * stay MY's switch and the header's button, under any design.
 */
export function AdminDesign() {
  const preview = useDesignPreview();
  return (
    <Stack gap="5" data-testid="admin-design">
      <Heading as="h3" size="lg">
        {copy.adminDesign}
      </Heading>
      <Text fontSize="sm" color="fg.muted">
        {copy.adminDesignIntro}
      </Text>
      <RadioGroup.Root
        value={preview ?? DEFAULT_DESIGN}
        onValueChange={(details) => {
          if (isDesign(details.value)) writeDesignPreview(details.value);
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
