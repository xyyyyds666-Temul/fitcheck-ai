import { redirect } from 'next/navigation';
import { ByokKeyManagerCard } from '@/components/ByokKeyManagerCard';
import { getCurrentUser } from '@/lib/auth';

export default async function KeysPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/auth');
  }

  return (
    <div className="space-y-6">
      <ByokKeyManagerCard userId={user.id} />
    </div>
  );
}
