import { auth } from '@clerk/nextjs/server';
import { headers } from 'next/headers';
import { isClerkConfigured } from '@/lib/hosted/env';
import { CSP_NONCE_HEADER } from '@/lib/security/csp';
import { FRAME_LOOK_SCRIPT } from '@/lib/shell/frame-look';
import { ClientPage } from './client-page';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const clerkEnabled = isClerkConfigured();
  // The page can then show this user's last content before Clerk's script runs.
  const userId = clerkEnabled ? (await auth().catch(() => null))?.userId : null;
  const nonce = (await headers()).get(CSP_NONCE_HEADER) || undefined;
  return (
    <>
      {/* The user's colors and rail width, before the first paint. */}
      <script
        nonce={nonce}
        suppressHydrationWarning
        // biome-ignore lint/security/noDangerouslySetInnerHtml: a fixed text from our own code.
        dangerouslySetInnerHTML={{ __html: FRAME_LOOK_SCRIPT }}
      />
      <ClientPage clerkEnabled={clerkEnabled} userId={userId} />
    </>
  );
}
