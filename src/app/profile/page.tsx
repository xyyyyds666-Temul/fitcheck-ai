import { redirect } from 'next/navigation';
import { ProfileMemoryClient } from '@/components/ProfileMemoryClient';
import { getCurrentUser } from '@/lib/auth';
import { ProfileValidationError, getMemorySnapshot } from '@/lib/profile';
import { getCachedLiveQuotaSummary } from '@/lib/quota';

export default async function ProfilePage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect('/auth');
  }

  try {
    const [snapshot, quota] = await Promise.all([
      getMemorySnapshot(user.id),
      getCachedLiveQuotaSummary(user).catch(() => null),
    ]);
    return (
      <ProfileMemoryClient
        initialSnapshot={snapshot}
        initialDailyCredits={quota?.dailyFreeTryOnRemaining ?? null}
      />
    );
  } catch (err) {
    if (err instanceof ProfileValidationError && err.statusCode === 404) {
      redirect('/auth');
    }
    throw err;
  }
}
