'use client';

import { ArrowUp, Square } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useVoiceCapture, VoiceCaptureButton } from '@/components/albatross/IntentCapture';
import { PromptInput, PromptInputActions } from '@/components/odysseyui/prompt-input';
import { HoldLanding } from '@/components/shell/HoldLanding';
import { type ChipRoute, chipRoutes, nextChipRoute, RouteChip } from '@/components/shell/RouteChip';
import { type RoutePredictionOptions, useRoutePrediction } from '@/components/shell/useRoutePrediction';
import { Button } from '@/components/ui/button';
import {
  HOLD_ERROR,
  HOLD_UNDO_ERROR,
  type HoldCard,
  heldNotice,
  releaseHold,
  restoreHeldText,
} from '@/lib/albatross/capture-client';
import type { BarRoute } from '@/lib/albatross/route-rules';
import { cn } from '@/lib/utils';

// One bar for Ask and Hold. The switch at the right edge shows both, and
// marks where Enter goes. A press or Tab moves it. Cmd+Enter always sends to chat. Enter on Hold turns
// the bar into the parsed Work card, which then moves to the Work rail. A
// line under the bar then says what was held, with Undo and Ask now, so a
// Hold never clears the bar with no word.

export const BAR_PLACEHOLDER = 'Ask, or hand something over';
/** On Hold, Enter keeps the text as work instead of asking for an answer. */
export const HOLD_PLACEHOLDER = 'What should Albatross keep for you?';
/** Why Hold is not available while a file waits in the field. */
export const HOLD_WORDS_ONLY = 'Hold keeps words only. Remove the file to hold them.';
export const RUN_WORDS_ONLY = 'A run takes words only. Remove the file to send them there.';

/** A request from the sidebar door: open the bar with the chip on Hold. */
export interface DoorRequest {
  seed: string | null;
  nonce: number;
}

export type BarKeyAction = 'flip' | 'send' | 'hold' | 'clear' | null;

/** What one key does in the bar. Shift+Tab and Shift+Enter keep their browser meaning. */
export function barKeyAction(
  event: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing?: boolean },
  state: { route: BarRoute; empty: boolean /** Choices that Tab can still offer. */; choices?: number },
): BarKeyAction {
  if (event.isComposing) return null;
  if (event.key === 'Tab') {
    if (event.shiftKey || event.metaKey || event.ctrlKey) return null;
    // Tab goes one time around the choices. The next Tab leaves the field.
    return (state.choices ?? 1) > 0 ? 'flip' : null;
  }
  if (event.key === 'Enter') {
    if (event.shiftKey) return null;
    if (event.metaKey || event.ctrlKey) return 'send';
    return state.route === 'hold' ? 'hold' : 'send';
  }
  if (event.key === 'Escape') return state.empty ? null : 'clear';
  return null;
}

export interface AskHoldComposerProps {
  value: string;
  onValueChange: (value: string) => void;
  /** The chat is busy: a reply streams or files upload. */
  busy?: boolean;
  /** A reply streams. The send control reads Stop. */
  streaming?: boolean;
  /** True when a send has content: text or files. */
  canSend: boolean;
  /** Files wait in the field. Hold keeps words only, so the message goes to Ask. */
  hasFiles?: boolean;
  onSend: () => void;
  onStop?: () => void;
  /** Keep the text as Work. Resolves the cards for the landing. Rejects on failure. */
  onHold: (text: string) => Promise<HoldCard[]>;
  /** After the landing ends. */
  onHeld?: (cards: HoldCard[]) => void;
  /** Undo a Hold: archive the Work it made. Defaults to `releaseHold`. Rejects on failure. */
  onUndoHold?: (cards: HoldCard[]) => Promise<void>;
  /**
   * Send held text to chat after Undo. Resolves false when chat cannot take
   * it; the text then comes back to the bar. Without it, the line offers Undo only.
   */
  onAsk?: (text: string) => Promise<boolean> | boolean;
  door?: DoorRequest | null;
  /**
   * A run works in this thread: the chip gains "Run" ahead of Ask and Hold,
   * and Enter on Run sends the text to the run (the parent routes it).
   */
  runRoute?: RunRouteControl;
  predict?: RoutePredictionOptions['predict'];
  railTarget?: () => Element | null;
  reduceMotion?: boolean;
  now?: () => number;
  /** Above the field: the scope chip, the file chips. */
  before?: ReactNode;
  /** Left of the voice control: the attach control. */
  leading?: ReactNode;
  placeholder?: string;
  className?: string;
}

/** The Run position of the chip, owned by the thread. */
export interface RunRouteControl {
  selected: boolean;
  /** An armed redirect: the chip stays on Run. */
  locked?: boolean;
  onSelect: (selected: boolean) => void;
}

interface Landing {
  text: string;
  cards: HoldCard[] | null;
}

interface Held {
  text: string;
  cards: HoldCard[];
}

export function AskHoldComposer({
  value,
  onValueChange,
  busy = false,
  streaming = false,
  canSend,
  hasFiles = false,
  onSend,
  onStop,
  onHold,
  onHeld,
  onUndoHold = releaseHold,
  onAsk,
  door = null,
  runRoute,
  predict,
  railTarget,
  reduceMotion = false,
  now = () => Date.now(),
  before,
  leading,
  placeholder,
  className,
}: AskHoldComposerProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const prediction = useRoutePrediction({ text: value, predict });
  // The chip's route: Run while the thread holds it, else the bar's own Ask or Hold.
  const runSelected = Boolean(runRoute?.selected) && (!hasFiles || Boolean(runRoute?.locked));
  const chipRoute: ChipRoute = runSelected ? 'run' : hasFiles ? 'ask' : prediction.route;
  const barRoute: BarRoute = chipRoute === 'run' ? 'ask' : chipRoute;
  const routes = chipRoutes(Boolean(runRoute));
  // Only the chat takes a file.
  const offered = hasFiles ? routes.filter((route) => route === 'ask') : routes;
  const canChoose = !runRoute?.locked && offered.length > 1;
  // Tab goes one time around the choices, then on to the next control. New
  // text, or a new visit to the field, starts the count again.
  const tabsRef = useRef(0);
  const selectRoute = useCallback(
    (next: ChipRoute) => {
      if (runRoute?.locked) return;
      if (next === 'run') {
        runRoute?.onSelect(true);
        return;
      }
      runRoute?.onSelect(false);
      prediction.preset(next);
    },
    [runRoute, prediction.preset],
  );
  const cycleRoute = () => {
    tabsRef.current += 1;
    let next = nextChipRoute(chipRoute, Boolean(runRoute));
    if (!offered.includes(next)) next = nextChipRoute(next, Boolean(runRoute));
    selectRoute(next);
  };
  const voice = useVoiceCapture(() => valueRef.current, onValueChange);
  const [landing, setLanding] = useState<Landing | null>(null);
  const [holdError, setHoldError] = useState<string | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [undoing, setUndoing] = useState(false);

  // New typing ends the notice of the last Hold. Text that Undo puts back
  // is not new typing, so a newer notice stays.
  const restoredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!value.trim() || value === restoredRef.current) return;
    restoredRef.current = null;
    setHeld(null);
  }, [value]);

  const focusField = useCallback(() => {
    if (typeof requestAnimationFrame !== 'function') return;
    requestAnimationFrame(() => wrapRef.current?.querySelector('textarea')?.focus());
  }, []);

  // The sidebar door: seed the field, preset Hold, focus.
  const doorNonceRef = useRef(0);
  useEffect(() => {
    if (!door || door.nonce === doorNonceRef.current) return;
    doorNonceRef.current = door.nonce;
    if (door.seed) onValueChange(door.seed);
    prediction.preset('hold');
    focusField();
  }, [door, onValueChange, prediction.preset, focusField]);

  const runHold = useCallback(() => {
    const text = valueRef.current.trim();
    if (!text || landing) return;
    if (voice.listening) voice.stop();
    setHoldError(null);
    setHeld(null);
    setLanding({ text, cards: null });
    onValueChange('');
    onHold(text)
      .then((cards) => setLanding((current) => (current ? { ...current, cards } : current)))
      .catch(() => {
        // The text comes back. The chip stays on Hold, so Enter tries again.
        setLanding(null);
        onValueChange(text);
        prediction.preset('hold');
        setHoldError(HOLD_ERROR);
        focusField();
      });
  }, [landing, voice, onValueChange, onHold, prediction.preset, focusField]);

  // Undo archives the held Work. Then the text goes back to the bar on Ask,
  // or straight to chat with "Ask now". The field stays open during Undo, so
  // the text comes back under a newer draft and never replaces it. When chat
  // cannot take the text, it comes back to the bar the same way.
  const undoHold = useCallback(
    (next: 'restore' | 'ask') => {
      if (!held || undoing) return;
      const undone = held;
      const { text, cards } = undone;
      setUndoing(true);
      setHoldError(null);
      onUndoHold(cards)
        .then(
          async () => {
            // A newer Hold can land while this Undo runs. Its notice stays.
            setHeld((current) => (current === undone ? null : current));
            if (next === 'ask' && onAsk) {
              const accepted = await Promise.resolve()
                .then(() => onAsk(text))
                .catch(() => false);
              if (accepted !== false) return;
            }
            const restored = restoreHeldText(valueRef.current, text);
            restoredRef.current = restored;
            onValueChange(restored);
            prediction.preset('ask');
            focusField();
          },
          () => setHoldError(HOLD_UNDO_ERROR),
        )
        .finally(() => setUndoing(false));
    },
    [held, undoing, onUndoHold, onAsk, onValueChange, prediction.preset, focusField],
  );

  const submit = useCallback(() => {
    if (streaming) {
      onStop?.();
      return;
    }
    if (busy) return;
    if (barRoute === 'hold') {
      runHold();
      return;
    }
    onSend();
  }, [streaming, busy, onStop, barRoute, runHold, onSend]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const action = barKeyAction(event, {
      route: barRoute,
      empty: prediction.empty,
      choices: canChoose ? offered.length - tabsRef.current : 0,
    });
    if (!action) return;
    if (action === 'flip') {
      event.preventDefault();
      cycleRoute();
      return;
    }
    if (action === 'clear') {
      event.preventDefault();
      onValueChange('');
      return;
    }
    event.preventDefault();
    if (action === 'send') {
      if (streaming) onStop?.();
      else if (!busy) onSend();
      return;
    }
    if (!streaming && !busy) runHold();
  };

  const holdRoute = barRoute === 'hold';
  const sendLabel = streaming ? 'Stop' : holdRoute ? 'Hold' : 'Send';

  return (
    <div ref={wrapRef} className={className}>
      <PromptInput
        value={value}
        onValueChange={(next) => {
          tabsRef.current = 0;
          onValueChange(next);
        }}
        onFocus={() => {
          tabsRef.current = 0;
        }}
        placeholder={placeholder ?? (holdRoute ? HOLD_PLACEHOLDER : BAR_PLACEHOLDER)}
        onKeyDown={onKeyDown}
        before={before}
        maxHeight={176}
        data-landing={landing ? 'true' : undefined}
        className={landing ? 'border-[var(--color-accent-2)]/35 pb-2' : undefined}
        field={
          landing ? (
            <div className="flex items-start gap-2 px-2 pt-1">
              <RouteChip route="hold" locked className="mt-1.5 shrink-0" />
              <div className="min-w-0 flex-1">
                <HoldLanding
                  text={landing.text}
                  cards={landing.cards}
                  nowMs={now()}
                  reduceMotion={reduceMotion}
                  railTarget={railTarget}
                  onDone={() => {
                    const cards = landing.cards ?? [];
                    setLanding(null);
                    if (cards.length) setHeld({ text: landing.text, cards });
                    prediction.reset();
                    onHeld?.(cards);
                    focusField();
                  }}
                />
              </div>
            </div>
          ) : undefined
        }
      >
        {landing ? null : (
          <PromptInputActions>
            <div className="flex items-center gap-0.5">
              {leading}
              <VoiceCaptureButton
                voice={voice}
                disabled={busy}
                className={cn('size-9 rounded-ui', !voice.listening && 'text-[var(--color-text-muted)]')}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <RouteChip
                route={chipRoute}
                routes={routes}
                unavailable={hasFiles ? { hold: HOLD_WORDS_ONLY, run: RUN_WORDS_ONLY } : undefined}
                locked={runSelected ? true : prediction.locked}
                pending={runSelected ? false : prediction.pending}
                disabled={runRoute?.locked}
                onSelect={selectRoute}
              />
              <Button
                type="button"
                size="icon-sm"
                onClick={submit}
                disabled={!streaming && (busy || !canSend)}
                title={sendLabel}
                className={cn(
                  'size-9 rounded-ui',
                  holdRoute && !streaming && 'bg-[var(--color-accent-2)] hover:bg-[var(--color-accent-2)]/90',
                )}
                aria-label={sendLabel}
              >
                {streaming ? <Square className="size-3 fill-current" /> : <ArrowUp className="size-[18px]" />}
              </Button>
            </div>
          </PromptInputActions>
        )}
      </PromptInput>
      {held ? (
        <div
          role="status"
          data-held-notice
          className="flex min-w-0 items-baseline gap-2.5 px-4 pt-2 text-[13px] text-[var(--color-text-muted)]"
        >
          <span className="min-w-0 flex-1 truncate" title={heldNotice(held.cards, held.text)}>
            {heldNotice(held.cards, held.text)}
          </span>
          <button
            type="button"
            disabled={undoing}
            onClick={() => undoHold('restore')}
            className="shrink-0 font-medium text-[var(--color-accent)] hover:underline disabled:opacity-50"
          >
            Undo
          </button>
          {onAsk ? (
            <button
              type="button"
              disabled={undoing}
              onClick={() => undoHold('ask')}
              className="shrink-0 font-medium text-[var(--color-accent)] hover:underline disabled:opacity-50"
            >
              Ask now
            </button>
          ) : null}
        </div>
      ) : null}
      {holdError ? (
        <p role="alert" className="px-4 pt-2 text-[13px] text-[var(--color-danger)]">
          {holdError}
        </p>
      ) : null}
    </div>
  );
}
