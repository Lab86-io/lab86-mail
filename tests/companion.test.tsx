import { describe, expect, test } from 'bun:test';
import { StrictMode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import {
  BIRD_LISTEN_MAX,
  BIRD_PATHS,
  BIRD_POSES,
  type BirdPose,
  birdOutline,
  listenTurn,
} from '../components/companion/bird';
import { Companion, companionPose, useCompanionPose } from '../components/companion/Companion';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('the companion drawing', () => {
  test('uses only absolute M, C, L, and Z commands, so SwiftUI can draw the same paths', () => {
    for (const path of Object.values(BIRD_PATHS)) {
      expect(path).toMatch(/^M[-MCLZ0-9. ]+$/);
      const numbers = path.match(/-?\d+(\.\d+)?/g) ?? [];
      expect(numbers.length % 2).toBe(0);
    }
  });

  test('has one wing state at a time in each pose', () => {
    for (const spec of Object.values(BIRD_POSES)) expect(spec.folded + spec.open).toBe(1);
    expect(BIRD_POSES.think.open).toBe(1);
    expect(BIRD_POSES.done.feet).toBe(1);
  });

  test('is heavier in line when it is small', () => {
    expect(birdOutline(20)).toBeGreaterThan(birdOutline(32));
    expect(birdOutline(32)).toBeGreaterThan(birdOutline(96));
  });

  test('follows the typed text with its bill and stops at the limit', () => {
    expect(listenTurn(0)).toBe(BIRD_POSES.listen.headTurn);
    expect(listenTurn(1)).toBe(BIRD_LISTEN_MAX);
    expect(listenTurn(9)).toBe(BIRD_LISTEN_MAX);
    expect(listenTurn(Number.NaN)).toBe(BIRD_POSES.listen.headTurn);
  });
});

describe('Companion', () => {
  test('is decoration without a label and an image with one', () => {
    expect(renderToStaticMarkup(<Companion />)).toContain('aria-hidden="true"');
    const named = renderToStaticMarkup(<Companion label="Albatross" />);
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="Albatross"');
    expect(named).not.toContain('aria-hidden');
  });

  test('each pose draws its own parts', () => {
    for (const pose of Object.keys(BIRD_POSES) as BirdPose[]) {
      const html = renderToStaticMarkup(<Companion pose={pose} size={20} />);
      expect(html).toContain(`data-pose="${pose}"`);
      expect(html.includes(BIRD_PATHS.eyeShut)).toBe(pose === 'done');
    }
  });

  test('a still bird has no movement hook', () => {
    expect(renderToStaticMarkup(<Companion live={false} />)).not.toContain('data-live');
  });

  test('work wins over listening, and listening wins over the landing', () => {
    expect(companionPose({ working: true, listening: true, landed: true })).toBe('think');
    expect(companionPose({ working: false, listening: true, landed: true })).toBe('listen');
    expect(companionPose({ working: false, listening: false, landed: true })).toBe('done');
    expect(companionPose({ working: false, listening: false, landed: false })).toBe('rest');
  });

  test('it lands after good work, and an error has no landing', () => {
    function Probe(state: { working: boolean; failed?: boolean }) {
      return <Companion pose={useCompanionPose(state)} />;
    }
    const at = (working: boolean, failed = false) => (
      <StrictMode>
        <Probe working={working} failed={failed} />
      </StrictMode>
    );
    let view!: ReactTestRenderer;
    const pose = () => view.root.findByType('svg').props['data-pose'];
    act(() => {
      view = create(at(true));
    });
    expect(pose()).toBe('think');
    act(() => view.update(at(false)));
    expect(pose()).toBe('done');
    act(() => view.update(at(true)));
    expect(pose()).toBe('think');
    act(() => view.update(at(false, true)));
    expect(pose()).toBe('rest');
    act(() => view.unmount());
  });
});
