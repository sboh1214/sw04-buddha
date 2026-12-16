import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { adminLoginPath } from '@/lib/next-path';
import { getServerRole, getServerSession } from '@/lib/session.server';
import { DesignGallery } from './design-gallery';

// A client navigation from the preview can reuse an already mounted admin layout.
export default async function DesignGalleryPage() {
  if (!(await getServerSession())) redirect(adminLoginPath('/admin/design/gallery') as Route);
  if ((await getServerRole()) !== 'admin') redirect('/');
  return <DesignGallery />;
}
