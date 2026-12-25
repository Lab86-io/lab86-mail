'use client';

import { useUser } from '@clerk/nextjs';

/** What the chat can truthfully say before the first message. */
export interface GreetingContext {
  hour: number;
  name?: string | null;
  /** The mail or the document that is open now. */
  openItem?: string | null;
  /** The Area or the Work that this chat stays with. */
  scopeLabel?: string | null;
}

export function firstName(userName?: string | null): string | null {
  const name = userName?.trim().split(/\s+/)[0];
  return name && !name.includes('@') ? name : null;
}

export function assistantGreeting({ hour, name, openItem, scopeLabel }: GreetingContext): string {
  if (openItem?.trim()) return `You have “${openItem.trim()}” open.`;
  if (scopeLabel?.trim()) return `This chat stays with ${scopeLabel.trim()}.`;
  const part =
    hour < 5 ? 'It is late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const person = firstName(name);
  return person ? `${part}, ${person}.` : `${part}.`;
}

type GreetingProps = Omit<GreetingContext, 'name'> & { userName?: string | null };

function Greeting({ userName, ...context }: GreetingProps) {
  return (
    <h2 data-assistant-greeting className="assistant-greeting">
      {assistantGreeting({ ...context, name: userName })}
    </h2>
  );
}

function SignedInGreeting(context: Omit<GreetingProps, 'userName'>) {
  const { user } = useUser();
  return <Greeting {...context} userName={user?.firstName || user?.fullName} />;
}

export function AssistantGreeting({
  clerkEnabled = false,
  userName,
  ...context
}: GreetingProps & { clerkEnabled?: boolean }) {
  return clerkEnabled ? <SignedInGreeting {...context} /> : <Greeting {...context} userName={userName} />;
}
