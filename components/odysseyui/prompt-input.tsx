'use client';

// Odyssey UI prompt card. prompt-input.css owns its edge, its corners, and its focus.
import { type ComponentProps, type ReactNode, useLayoutEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import './prompt-input.css';

export type PromptInputProps = Omit<ComponentProps<'div'>, 'onChange' | 'onKeyDown'> & {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit?: () => void;
  onKeyDown?: ComponentProps<'textarea'>['onKeyDown'];
  placeholder?: string;
  maxHeight?: number;
  disabled?: boolean;
  before?: ReactNode;
  field?: ReactNode;
};

export function PromptInput({
  value,
  onValueChange,
  onSubmit,
  onKeyDown,
  placeholder = 'Ask anything…',
  maxHeight = 176,
  disabled,
  before,
  field,
  children,
  className,
  ...props
}: PromptInputProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resize after text changes or the landing returns the textarea.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, [value, maxHeight, field]);

  return (
    <div
      data-slot="prompt-input"
      className={cn(
        'prompt-field relative flex w-full min-w-0 flex-col rounded-field corner-smooth bg-[var(--color-field)]',
        className,
      )}
      {...props}
    >
      {before}
      {field ?? (
        <textarea
          ref={textareaRef}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            onKeyDown?.(event);
            if (!event.defaultPrevented && event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              if (!disabled) onSubmit?.();
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={disabled}
          rows={1}
          className="prompt-field__text w-full resize-none border-none bg-transparent text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-60"
          style={{ maxHeight }}
        />
      )}
      {children}
    </div>
  );
}

export function PromptInputActions({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      className={cn('prompt-field__actions flex w-full items-center justify-between gap-2', className)}
      {...props}
    />
  );
}
