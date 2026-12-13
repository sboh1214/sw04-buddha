import { AdminSources } from './admin-sources';

/** 허용 출처 (#434, ADR-0233). Access is checked in the admin layout. */
export default function AdminSourcesPage() {
  return <AdminSources />;
}
