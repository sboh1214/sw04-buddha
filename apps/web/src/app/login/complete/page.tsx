import { redirect } from 'next/navigation';
import { ADMIN_LOGIN_FALLBACK } from '@/lib/next-path';
import { getServerRole } from '@/lib/session.server';

/** After an unqualified sign-in, read the role from the new session.
 * Explicit same-origin destinations bypass this page. */
export default async function LoginCompletePage() {
  redirect((await getServerRole()) === 'admin' ? ADMIN_LOGIN_FALLBACK : '/');
}
