'use client';

import type { CSSProperties } from 'react';
import type { BarRoute } from '@/lib/albatross/route-rules';
import { cn } from '@/lib/utils';
import './route-switch.css';

// Where Enter goes: Ask or Hold, and Run while a run works in a thread
// (docs/albatross-threads.md). Each choice shows its word, and the mark stands
// under the current one, so the switch explains itself. A press or Tab moves
// it. The color follows the route: accent-1 for Ask, accent-2 for Hold and Run.

/** The bar's two routes, plus Run inside a thread with a run in progress. */
export type ChipRoute = BarRoute | 'run';

export const ROUTE_WORD: Record<ChipRoute, string> = { ask: 'Ask', hold: 'Hold', run: 'Run' };

/** Tab's order: Run → Ask → Hold → Run while a run works; Ask ↔ Hold otherwise. */
export function nextChipRoute(current: ChipRoute, hasRun: boolean): ChipRoute {
  if (!hasRun) return current === 'hold' ? 'ask' : 'hold';
  if (current === 'run') return 'ask';
  if (current === 'ask') return 'hold';
  return 'run';
}

/** The routes that the switch offers, in Tab's order. */
export function chipRoutes(hasRun: boolean): readonly ChipRoute[] {
  return hasRun ? ['run', 'ask', 'hold'] : ['ask', 'hold'];
}

/** What Enter does on each route. It is the tooltip of the word. */
export const ROUTE_EFFECT: Record<ChipRoute, string> = {
  ask: 'Ask: Albatross answers now',
  hold: 'Hold: Albatross keeps this as work',
  run: 'Run: tell the work in progress',
};

export interface RouteChipProps {
  route: ChipRoute;
  /** The other choices stand beside the current one. Without them the chip is one word. */
  routes?: readonly ChipRoute[];
  /** True after Tab. The choice stays until the field is empty. */
  locked?: boolean;
  /** True while the endpoint has not confirmed. The mark dims to 70%. */
  pending?: boolean;
  /** Explicitly disables changing the route; an empty field remains selectable. */
  disabled?: boolean;
  onFlip?: () => void;
  className?: string;
}

/** The chip description for assistive tech. */
export function routeChipLabel(route: ChipRoute, disabled: boolean): string {
  const word = ROUTE_WORD[route];
  if (disabled) return `Route: ${word}`;
  return `Route: ${word}. Press Tab to change it.`;
}

export function RouteChip({
  route,
  routes = [route],
  locked = false,
  pending = false,
  disabled = false,
  onFlip,
  className,
}: RouteChipProps) {
  const index = Math.max(0, routes.indexOf(route));
  return (
    <button
      type="button"
      data-route={route}
      data-locked={locked || undefined}
      data-pending={pending || undefined}
      aria-label={routeChipLabel(route, disabled)}
      aria-disabled={disabled || undefined}
      title={disabled ? ROUTE_EFFECT[route] : `${ROUTE_EFFECT[route]}. Tab changes it.`}
      tabIndex={-1}
      onClick={() => {
        if (!disabled) onFlip?.();
      }}
      className={cn('route-switch', className)}
      style={{ '--route-count': routes.length, '--route-index': index } as CSSProperties}
    >
      <span aria-hidden className="route-switch__mark" />
      {routes.map((option) => (
        <span key={option} aria-hidden data-on={option === route || undefined} className="route-switch__word">
          {ROUTE_WORD[option]}
        </span>
      ))}
    </button>
  );
}
