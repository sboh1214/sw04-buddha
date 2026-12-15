'use client';

import { Badge, Button, Grid, Heading, HStack, Skeleton, Stack, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { ColorModeButton } from '@/components/ui/color-mode';
import { copy } from '@/copy';
import { useMe } from '@/hooks/use-me';
import { designName } from '@/lib/design-preview';
import { DEFAULT_DESIGN, DESIGNS } from '@/theme/designs';
import { useSession } from '@/lib/use-session';
import { GALLERY_SAMPLES, GalleryExample } from '../gallery-examples';

const headings = {
  standard: copy.designGalleryStandard,
  long: copy.designGalleryLong,
  empty: copy.designGalleryEmpty,
  partial: copy.designGalleryPartial,
  late: copy.designGalleryLate,
  keyboard: copy.designGalleryKeyboard,
} satisfies Record<(typeof GALLERY_SAMPLES)[number], string>;

export function DesignGallery() {
  const { data: session, isPending } = useSession();
  const me = useMe();
  if (isPending || me.isPending) return <Skeleton height="24" />;
  if (me.isError) {
    return (
      <Stack align="start">
        <Text role="alert">{copy.errProfileLoad}</Text>
        <Button variant="outline" onClick={() => void me.refetch()}>
          {copy.retry}
        </Button>
      </Stack>
    );
  }
  if (!session || session.user.id !== me.data?.id || me.data.profile.role !== 'admin')
    return <Text role="alert">{copy.adminOnly}</Text>;
  return <GalleryContents />;
}

export function GalleryContents() {
  return (
    <Stack gap="8" minW="0" data-testid="design-gallery">
      <Stack gap="3">
        <HStack justify="space-between" flexWrap="wrap">
          <Heading as="h3" size="lg">
            {copy.designGallery}
          </Heading>
          <ColorModeButton variant="outline" data-testid="design-gallery-mode" />
        </HStack>
        <Text fontSize="sm" color="fg.muted">
          {copy.designGalleryIntro}
        </Text>
        <Text hideFrom="lg" fontSize="sm">
          {copy.designGalleryScroll}
        </Text>
        <Button asChild variant="outline" size="sm" alignSelf="start">
          <NextLink href="/admin/design">{copy.adminDesign}</NextLink>
        </Button>
      </Stack>
      {GALLERY_SAMPLES.map((sample) => (
        <Stack key={sample} gap="3" minW="0">
          <Heading as="h4" size="md" id={`gallery-${sample}`}>
            {headings[sample]}
          </Heading>
          <Grid
            role="region"
            aria-labelledby={`gallery-${sample}`}
            tabIndex={0}
            data-testid={`design-gallery-${sample}`}
            templateColumns="repeat(3, minmax(17rem, 1fr))"
            overflowX="auto"
            gap="2"
            pb="2"
            scrollSnapType="x proximity"
          >
            {DESIGNS.map((design) => (
              <Stack
                key={design}
                role="group"
                aria-labelledby={`gallery-${sample} gallery-label-${sample}-${design}`}
                data-design={design}
                data-testid={`gallery-${sample}-${design}`}
                minW="0"
                p="2"
                borderWidth="1px"
                borderColor="border"
                borderRadius="card"
                scrollSnapAlign="start"
                gap="3"
              >
                <HStack minH="7" flexWrap="wrap">
                  <Heading as="h5" size="sm" id={`gallery-label-${sample}-${design}`}>
                    {designName(design)}
                  </Heading>
                  {design === DEFAULT_DESIGN && <Badge size="sm">{copy.designDefaultBadge}</Badge>}
                </HStack>
                <GalleryExample sample={sample} />
              </Stack>
            ))}
          </Grid>
        </Stack>
      ))}
    </Stack>
  );
}
