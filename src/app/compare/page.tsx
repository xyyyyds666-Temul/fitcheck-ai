import { redirect } from 'next/navigation';
import { CompareBoardClient } from '@/components/CompareBoardClient';
import { getCurrentUser } from '@/lib/auth';
import { listUserLooks } from '@/lib/looks';

export default async function ComparePage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/auth');
  }

  const looks = await listUserLooks(user.id);
  return <CompareBoardClient userId={user.id} initialLooks={looks} />;
}
