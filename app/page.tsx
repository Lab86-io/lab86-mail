import { auth } from '@clerk/nextjs/server';
import { isClerkConfigured } from '@/lib/hosted/env';
import { ClientPage } from './client-page';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const clerkEnabled = isClerkConfigured();
  // The page can then show this user's last content before Clerk's script runs.
  const userId = clerkEnabled ? (await auth().catch(() => null))?.userId : null;
  return <ClientPage clerkEnabled={clerkEnabled} userId={userId} />;
}
