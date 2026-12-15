import { Container, Heading, Stack } from '@chakra-ui/react';
import type { Metadata, Route } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { KstTimeZone } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import { adminLoginPath } from '@/lib/next-path';
import { getServerRole, getServerSession } from '@/lib/session.server';
import { X_PATHNAME, X_SEARCH } from '@/proxy';
import { AdminNav } from './admin-nav';

export const metadata: Metadata = { title: `${copy.adminTitle} | ${copy.appName}` };

/**
 * PLAN 12: everything under /admin is admin-only. The check runs on the server so a member
 * never receives the page at all; the API enforces the same rule on every call (AdminGuard).
 * M3 adds markets, payments and audit failures. 판정 and its settlement steps live on the market
 * detail (ADR-0046); M5's dispute list went with the dispute stage, and #175's 이의 접수 (ADR-0104)
 * is the members' 판정 이의, decided on the market detail's 판정 panel. The menu is N07 §9's five
 * areas and 기타 관리 (#395, ADR-0216): `AdminNav`, its entries in lib/admin-nav.ts.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  if (!(await getServerSession())) {
    // Preserve the destination and any validated daily alert filter across sign-in.
    // The path comes from the header `proxy.ts` stamps; this fires on a hard load of an
    // admin URL (bookmark, shared link, cold visit, refresh) — a session that expires while
    // the tab is open surfaces as 401s on the API calls, not here.
    const requestHeaders = await headers();
    redirect(adminLoginPath(requestHeaders.get(X_PATHNAME), requestHeaders.get(X_SEARCH)) as Route);
  }
  if ((await getServerRole()) !== 'admin') redirect('/');

  return (
    <Container maxW="4xl" py={{ base: '6', md: '10' }}>
      <Stack gap="6">
        <Stack gap="3">
          <Heading as="h2" size="2xl">
            {copy.adminTitle}
          </Heading>
          <AdminNav />
        </Stack>
        {/* KST for every time inside, whichever zone the admin picked as a member (ADR-0061
            #60-8: 표시와 입력 모두 한국 시간). The admin lists call `formatKst` themselves; this is
            what holds the member components they borrow — the preview's card and rules. */}
        <KstTimeZone>{children}</KstTimeZone>
      </Stack>
    </Container>
  );
}
