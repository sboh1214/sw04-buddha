import { AdminIssues } from '../admin-issues';

export default async function AdminIssuePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AdminIssues id={id} />;
}
