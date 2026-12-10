'use client';

import { Box, HStack, Link as ChakraLink, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { copy } from '@/copy';
import { useMe } from '@/hooks/use-me';
import {
  type DesignPreviewPick,
  currentDesignPreview,
  designName,
  designPreviewFor,
  parseDesignPreview,
  subscribeDesignPreview,
} from '@/lib/design-preview';
import { BOTTOM_TABS_HEIGHT_PX, ORDER_ENTRY_BAR_HEIGHT_PX } from '@/lib/nav';
import { DESIGN_ATTRIBUTE } from '@/theme/designs';

/** The admin screen the preview is picked on. */
export const DESIGN_PREVIEW_PATH = '/admin/design';

/**
 * Below md, the mark's distance from the bottom of the viewport: over the tab bar and the market
 * detail's 매수 bar standing on it (the band `ORDER_ENTRY_SCROLL_PADDING` keeps clear), with the
 * home-indicator inset both bars add and 8px of air — on every screen, so it never moves.
 */
const MARK_BOTTOM_BELOW_MD = `calc(${String(
  BOTTOM_TABS_HEIGHT_PX + ORDER_ENTRY_BAR_HEIGHT_PX + 8,
)}px + env(safe-area-inset-bottom))`;

/** This tab's pick: none on the server, and none until the tab has read its storage. */
export function useDesignPreview(): DesignPreviewPick | null {
  const kept = useSyncExternalStore(subscribeDesignPreview, currentDesignPreview, () => null);
  return useMemo(() => parseDesignPreview(kept), [kept]);
}

/**
 * 디자인 미리보기 (#396, ADR-0217): puts the design an admin picked on /admin/design on the root
 * (`data-design`), so every screen of this tab — the member screens too — draws it, and says so in
 * a small mark on the screens other than /admin/design. Mounted once, in the app's providers.
 *
 * Nobody else is touched. With nothing kept in the tab — every member, every visitor, an admin who
 * has not picked — it renders nothing and reads nothing, not even the profile. With a pick kept,
 * the root takes it only while the profile is the picking account's and says admin
 * (`designPreviewFor`), and loses it the moment it is not (signed out, another account — another
 * admin too): a member who writes the key by hand gets the default design. The server's HTML is
 * always the default design, so a previewing admin sees it until the tab has read its storage and
 * the profile.
 */
export function DesignPreview() {
  const pick = useDesignPreview();
  return pick === null ? null : <AdminDesignPreview pick={pick} />;
}

function AdminDesignPreview({ pick }: { pick: DesignPreviewPick }) {
  const { data: me } = useMe();
  const design = designPreviewFor(pick, me);
  const pathname = usePathname();

  useEffect(() => {
    if (design === null) return undefined;
    const root = document.documentElement;
    root.setAttribute(DESIGN_ATTRIBUTE, design);
    return () => root.removeAttribute(DESIGN_ATTRIBUTE);
  }, [design]);

  if (design === null || pathname === DESIGN_PREVIEW_PATH) return null;
  return (
    // Bottom left; below md above the tab bar and the detail's 매수 bar.
    <Box
      position="fixed"
      insetStart="3"
      bottom={{ base: MARK_BOTTOM_BELOW_MD, md: '4' }}
      zIndex="sticky"
      data-testid="design-preview-mark"
    >
      <HStack
        gap="2"
        px="3"
        py="1.5"
        borderRadius="pill"
        bg="bg.panel"
        borderWidth="1px"
        borderColor="border.emphasized"
        fontSize="xs"
      >
        <Text color="fg">{copy.designPreviewing.replace('{design}', designName(design))}</Text>
        <ChakraLink asChild colorPalette="brand" color="colorPalette.fg" fontWeight="medium">
          <NextLink href={DESIGN_PREVIEW_PATH}>{copy.designPreviewChange}</NextLink>
        </ChakraLink>
      </HStack>
    </Box>
  );
}
