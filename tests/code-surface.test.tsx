import { beforeAll, describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { codeOf, codeSurface } from '../components/shell/code-surface';
import { SurfaceErrorBoundary } from '../components/shell/SurfaceErrorBoundary';

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});

const mod = { Page: ({ name }: { name: string }) => <p>words of {name}</p> };
const shape = () => <i>shape</i>;
const textOf = (tree: ReactTestRenderer) => JSON.stringify(tree.toJSON());

function render(node: ReactNode) {
  const shown: string[] = [];
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(node as any);
    shown.push(textOf(tree));
  });
  return { tree, shown };
}

describe('a surface with its own code', () => {
  test('shows its shape while the code loads, then the surface', async () => {
    let arrive: (value: typeof mod) => void = () => undefined;
    const Page = codeSurface(
      codeOf(() => new Promise<typeof mod>((resolve) => (arrive = resolve))),
      (value) => value.Page,
      shape,
    );
    const { tree } = render(<Page name="Home" />);
    expect(textOf(tree)).toContain('shape');
    await act(async () => arrive(mod));
    expect(textOf(tree)).toContain('Home');
    expect(textOf(tree)).not.toContain('shape');
    act(() => tree.unmount());
  });

  test('shows no shape when the code is here', async () => {
    let drawn = 0;
    const load = codeOf(async () => mod);
    const Page = codeSurface(
      load,
      (value) => value.Page,
      () => {
        drawn += 1;
        return shape();
      },
    );
    await load();
    expect(load.here).toBe(mod);
    const { tree } = render(<Page name="Inbox" />);
    expect(textOf(tree)).toContain('Inbox');
    expect(drawn).toBe(0);
    act(() => tree.unmount());
  });

  test('starts with the shape of the server, also when the code is here', async () => {
    const load = codeOf(async () => mod);
    await load();
    let drawn = 0;
    const Page = codeSurface(
      load,
      (value) => value.Page,
      () => {
        drawn += 1;
        return shape();
      },
      { hydrates: true },
    );
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(<Page name="Home" />);
    });
    expect(drawn).toBeGreaterThan(0);
    expect(textOf(tree)).toContain('Home');
    act(() => tree.unmount());
  });

  test('a load that fails reaches the error boundary, and Try again loads again', async () => {
    let tries = 0;
    const Page = codeSurface(
      codeOf(async () => {
        tries += 1;
        if (tries === 1) throw new Error('The connection stopped.');
        return mod;
      }),
      (value) => value.Page,
      shape,
    );
    const report = console.error;
    console.error = () => undefined;
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(
        <SurfaceErrorBoundary surface="Files">
          <Page name="Files" />
        </SurfaceErrorBoundary>,
      );
    });
    console.error = report;
    // The page says what to do. The text of the error is for the console only.
    expect(textOf(tree)).toContain('did not load.');
    expect(textOf(tree)).not.toContain('The connection stopped.');
    await act(async () => tree.root.findByType('button').props.onClick());
    expect(textOf(tree)).toContain('words of ');
    expect(tries).toBe(2);
    act(() => tree.unmount());
  });

  test('a surface that closed before its code came stays closed', async () => {
    let arrive: (value: typeof mod) => void = () => undefined;
    const Page = codeSurface(
      codeOf(() => new Promise<typeof mod>((resolve) => (arrive = resolve))),
      (value) => value.Page,
    );
    const { tree } = render(<Page name="Home" />);
    act(() => tree.unmount());
    await act(async () => arrive(mod));
    expect(tree.toJSON()).toBeNull();
  });
});
