import { AdminAlerts } from './admin-alerts';

/** 관리자 알림 (#397, ADR-0218). Access is checked in the admin layout. */
export default function AdminAlertsPage() {
  return <AdminAlerts />;
}
