import { redirect } from 'next/navigation';
import { ProfileMemoryClient } from '@/components/ProfileMemoryClient';
import { getCurrentUser } from '@/lib/auth';
import { ProfileValidationError, getMemorySnapshot } from '@/lib/profile';

export default async function ProfilePage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/auth');
  }

  try {
    const snapshot = await getMemorySnapshot(user.id);
    return <ProfileMemoryClient initialSnapshot={snapshot} />;
  } catch (err) {
    if (err instanceof ProfileValidationError && err.statusCode === 404) {
      redirect('/auth');
    }
    throw err;
  }
}
