import { redirect } from 'next/navigation';
import { CompareBoardClient } from '@/components/CompareBoardClient';
import { getCurrentUser } from '@/lib/auth';
import { getPrismaClient, isDefaultPrismaClient } from '@/lib/db';
import { listUserLooks } from '@/lib/looks';

export default async function ComparePage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/auth');
  }

  const db = getPrismaClient();
  const looks = await listUserLooks(user.id, {}, db, {
    useReadCache: isDefaultPrismaClient(db),
  });
  return <CompareBoardClient userId={user.id} initialLooks={looks} />;
}
