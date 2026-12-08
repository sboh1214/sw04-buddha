import { seedOpeningCategoryOf } from '@/lib/seed-opening';
import { AdminSeedOpening } from './admin-seed-opening';

/**
 * 시드 시장 일괄 개장 (ADR-0213): the seed's 개장 예정 markets (ADR-0210) opened by two admins — one
 * prepares, another approves — narrowed to `?categoryId=` (a category and its sub-categories) when
 * the admin opens them in parts. A static segment beside `[id]`, which Next matches first; not in
 * the menu (the market list and a seed market's 검수 note link here). Access is checked in the
 * admin layout; the API checks it on every call.
 */
export default async function AdminSeedOpeningPage({
  searchParams,
}: {
  searchParams: Promise<{ categoryId?: string | string[] }>;
}) {
  const { categoryId } = await searchParams;
  return <AdminSeedOpening categoryId={seedOpeningCategoryOf(categoryId)} />;
}
