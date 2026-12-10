'use client';

import { Box, HStack, Link as ChakraLink, Text } from '@chakra-ui/react';
import NextLink from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useSyncExternalStore } from 'react';
import { copy } from '@/copy';
import { useMe } from '@/hooks/use-me';
import { currentDesignPreview, designName, subscribeDesignPreview } from '@/lib/design-preview';
import { BOTTOM_TABS_HEIGHT_PX } from '@/lib/nav';
import { DESIGN_ATTRIBUTE, type Design } from '@/theme/designs';

/** The admin screen the preview is picked on. */
export const DESIGN_PREVIEW_PATH = '/admin/design';

/** This tab's preview: none on the server, and none until the tab has read its storage. */
export function useDesignPreview(): Design | null {
  return useSyncExternalStore(subscribeDesignPreview, currentDesignPreview, () => null);
}

/**
 * 디자인 미리보기 (#396, ADR-0217): puts the design an admin picked on /admin/design on the root
 * (`data-design`), so every screen of this tab — the member screens too — draws it, and says so in
 * a small mark on the screens other than /admin/design. Mounted once, in the app's providers.
 *
 * Nobody else is touched. With nothing kept in the tab — every member, every visitor, an admin who
 * has not picked — it renders nothing and reads nothing, not even the profile. With a design kept,
 * the root takes it only while the account's profile says admin, and loses it the moment it does
 * not (signed out, another account): a member who writes the key by hand gets the default design.
 * The server's HTML is always the default design, so a previewing admin sees it until the tab has
 * read its storage and the profile.
 */
export function DesignPreview() {
  const design = useDesignPreview();
  return design === null ? null : <AdminDesignPreview design={design} />;
}

function AdminDesignPreview({ design }: { design: Design }) {
  const { data: me } = useMe();
  const admin = me?.profile.role === 'admin';
  const pathname = usePathname();

  useEffect(() => {
    if (!admin) return undefined;
    const root = document.documentElement;
    root.setAttribute(DESIGN_ATTRIBUTE, design);
    return () => root.removeAttribute(DESIGN_ATTRIBUTE);
  }, [admin, design]);

  if (!admin || pathname === DESIGN_PREVIEW_PATH) return null;
  return (
    // Bottom left, above the mobile tab bar and the detail's 매수 bar over it.
    <Box
      position="fixed"
      insetStart="3"
      bottom={{ base: `${String(BOTTOM_TABS_HEIGHT_PX * 2 + 8)}px`, md: '4' }}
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
