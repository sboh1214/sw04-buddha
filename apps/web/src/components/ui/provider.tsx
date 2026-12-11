'use client';

import { ChakraProvider } from '@chakra-ui/react';
import { QueryClientProvider } from '@tanstack/react-query';
import { ColorModeProvider, type ColorModeProviderProps } from './color-mode';
import { DesignPreview } from './design-preview';
import { EmotionRegistry } from './emotion-registry';
import { Toaster } from './toaster';
import { SessionCacheGuard } from '@/components/auth/session-cache-guard';
import { RealtimeProvider } from '@/components/realtime/realtime-provider';
import { TimeZoneProvider } from '@/components/time-zone/time-zone-provider';
import { getQueryClient } from '@/lib/query-client';
import { system } from '@/theme/system';

/**
 * App-wide providers. EmotionRegistry is required with Turbopack (Next 16 default):
 * without it, Emotion's inline <style> tags cause a hydration mismatch (React #418).
 * The QueryClient comes from getQueryClient() (per request on the server, singleton in
 * the browser) rather than useState so a suspending first render cannot recreate it.
 *
 * SessionCacheGuard stays a SIBLING that renders first, so its resetQueries runs before
 * RealtimeProvider's new handshake: an account switch empties the cache and only then does
 * the socket start writing into it. Both are idempotent, and both need the QueryClient, so
 * neither can move above QueryClientProvider. TimeZoneProvider reads `['me']` (the picked zone,
 * ADR-0063), so it sits inside it too; it answers Seoul until the tab has hydrated and the
 * profile is known (`useMe` no longer pending). DesignPreview (#396, ADR-0217) draws an admin's
 * design preview on the root; it reads nothing, the profile included, unless this tab holds one.
 */
export function Provider(props: ColorModeProviderProps) {
  const queryClient = getQueryClient();
  return (
    <EmotionRegistry>
      <ChakraProvider value={system}>
        <QueryClientProvider client={queryClient}>
          <SessionCacheGuard />
          <RealtimeProvider>
            <TimeZoneProvider>
              <ColorModeProvider {...props} />
            </TimeZoneProvider>
          </RealtimeProvider>
          <DesignPreview />
          <Toaster />
        </QueryClientProvider>
      </ChakraProvider>
    </EmotionRegistry>
  );
}
