'use client';
import { Check, Circle, CircleAlert, Loader2 } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

export function DocumentSaveStatus({
  applying,
  saving,
  error,
  recovered,
  dirty,
  googleBehind,
}: {
  applying: boolean;
  saving: boolean;
  error: boolean;
  recovered: boolean;
  dirty: boolean;
  googleBehind: boolean;
}) {
  const text =
    (applying
      ? 'Applying…'
      : saving
        ? 'Saving…'
        : error
          ? 'Not saved. Your changes are kept here.'
          : recovered
            ? 'Recovered unsaved edits'
            : dirty
              ? 'Unsaved changes'
              : 'Saved') + (googleBehind ? '. The Google file does not have these changes yet.' : '');
  const Icon = applying || saving ? Loader2 : error || recovered ? CircleAlert : dirty ? Circle : Check;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={text}
            className={`flex min-h-6 min-w-6 shrink-0 items-center justify-center gap-1.5 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 ${error ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-muted)]'}`}
          >
            {/* A failed save says so in words, without a hover. */}
            {error && !applying && !saving ? (
              <span aria-hidden className="text-[12px] font-medium">
                Not saved
              </span>
            ) : (
              <Icon
                aria-hidden="true"
                className={`size-3.5 ${applying || saving ? 'animate-spin motion-reduce:animate-none' : ''}`}
              />
            )}
            <span role="status" aria-live="polite" className="sr-only">
              {text}
            </span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
