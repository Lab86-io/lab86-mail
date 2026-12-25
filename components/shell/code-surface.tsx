'use client';

import { type ComponentType, type ReactNode, startTransition, useEffect, useState } from 'react';

export interface CodeLoader<M> {
  (): Promise<M>;
  /** The module, when its code is here. */
  here?: M;
}

/** A load of code that knows when the code is here. A failed load can start again. */
export function codeOf<M>(load: () => Promise<M>): CodeLoader<M> {
  const start: CodeLoader<M> = () =>
    load().then((mod) => {
      start.here = mod;
      return mod;
    });
  return start;
}

/**
 * A surface with its own code. When the code is here, the surface renders at
 * once. `next/dynamic` shows its waiting shape first in each case, and React
 * then keeps that shape for 300 ms. A failed load goes to the error boundary.
 *
 * With `hydrates` the server draws the waiting shape, so the browser starts
 * with the same shape. `undefined` is in `P` because a surface can give all its
 * props a default value.
 */
export function codeSurface<M, P extends object | undefined>(
  load: CodeLoader<M>,
  pick: (mod: M) => (props: P) => ReactNode,
  waiting: () => ReactNode = () => null,
  { hydrates = false }: { hydrates?: boolean } = {},
) {
  type Props = NonNullable<P>;
  const surfaceOf = (mod: M) => pick(mod) as ComponentType<Props>;
  return function CodeSurface(props: Props) {
    const [Code, setCode] = useState<ComponentType<Props> | null>(() =>
      load.here && !hydrates ? surfaceOf(load.here) : null,
    );
    const [failure, setFailure] = useState<{ error: unknown } | null>(null);
    useEffect(() => {
      if (Code) return;
      let mounted = true;
      load().then(
        // The shape stays able to answer a tap while the surface renders.
        (mod) => mounted && startTransition(() => setCode(() => surfaceOf(mod))),
        (error) => mounted && setFailure({ error }),
      );
      return () => {
        mounted = false;
      };
    }, [Code]);
    if (failure) throw failure.error;
    return Code ? <Code {...props} /> : waiting();
  };
}
