'use client';

import type { ReactNode } from 'react';
import { Companion } from '@/components/companion/Companion';
import { AssistantGreeting } from '@/components/shell/AssistantGreeting';
import type { AssistantSuggestion } from '@/components/shell/use-assistant-suggestions';

// The chat before the first message. The composer is the waterline: the
// companion floats on its top edge and follows the text that the user types,
// and the things to start with stand under it.

export function AssistantEmptyAbove({
  pose,
  progress,
  clerkEnabled,
  userName,
  openItem,
  scopeLabel,
}: {
  pose: 'rest' | 'listen';
  progress: number;
  clerkEnabled?: boolean;
  userName?: string;
  openItem?: string | null;
  scopeLabel?: string | null;
}) {
  return (
    <div className="assistant-empty">
      <div className="assistant-column assistant-empty__line">
        <Companion pose={pose} progress={progress} size={76} className="assistant-empty__bird" />
        <AssistantGreeting
          hour={new Date().getHours()}
          openItem={openItem}
          scopeLabel={scopeLabel}
          clerkEnabled={clerkEnabled}
          userName={userName}
        />
      </div>
    </div>
  );
}

export function AssistantEmptyBelow({
  show,
  quiet = false,
  suggestions,
  disabled = false,
  onStart,
  more,
}: {
  /** False after the first message: the space closes and the composer glides down. */
  show: boolean;
  /** The user writes a request. The rows keep their place, but they step back. */
  quiet?: boolean;
  suggestions: readonly AssistantSuggestion[];
  disabled?: boolean;
  onStart: (suggestion: AssistantSuggestion) => void;
  /** The way to the full list. It is the last row. */
  more?: ReactNode;
}) {
  return (
    <div className="assistant-below" data-show={show ? 'true' : 'false'}>
      {show ? (
        <ul
          className="assistant-column assistant-starts"
          aria-label="Things to start now"
          data-quiet={quiet || undefined}
          inert={quiet}
        >
          {suggestions.map((suggestion) => (
            <li key={suggestion.id}>
              <button
                type="button"
                data-suggestion={suggestion.id}
                disabled={disabled}
                onClick={() => onStart(suggestion)}
                className="assistant-start"
              >
                {suggestion.label}
              </button>
            </li>
          ))}
          {more ? <li className="assistant-starts__more">{more}</li> : null}
        </ul>
      ) : null}
    </div>
  );
}
