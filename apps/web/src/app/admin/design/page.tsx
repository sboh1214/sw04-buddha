import { AdminDesign } from './admin-design';

/**
 * 디자인 미리보기 (#396, ADR-0217; M15-Q10): the one place a design other than the members' clean
 * can be drawn — for this admin, in this tab. Access is checked in the admin layout; the preview
 * itself is applied only while the profile says admin (components/ui/design-preview.tsx).
 */
export default function AdminDesignPage() {
  return <AdminDesign />;
}
