import { seedOpeningCategoryOf } from '@/lib/seed-opening';
import { AdminSeedOpening } from './admin-seed-opening';

/**
 * 시드 시장 일괄 개장 (ADR-0213, ADR-0227): the seed's drafts prepared and approved — by one admin,
 * or two (ADR-0219) — narrowed to `?categoryId=` (a category and its sub-categories) when the admin
 * opens them in parts. A static segment beside `[id]`, which Next matches first; not in the menu
 * (the market list links here). Access is checked in the admin layout; the API checks it on every
 * call.
 */
export default async function AdminSeedOpeningPage({
  searchParams,
}: {
  searchParams: Promise<{ categoryId?: string | string[] }>;
}) {
  const { categoryId } = await searchParams;
  return <AdminSeedOpening categoryId={seedOpeningCategoryOf(categoryId)} />;
}
