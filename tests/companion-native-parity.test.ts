import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// The companion is one drawing on two platforms. The web file holds it, and
// SwiftUI copies the paths and the numbers. This test reads both, so a change
// on one side alone fails. It waits when the web file is not in the tree yet.

const ROOT = path.join(import.meta.dir, '..');
const WEB = path.join(ROOT, 'components/companion/bird.ts');
const NATIVE = path.join(ROOT, 'apps/ios/Lab86Mail/Features/Assistant/CompanionBird.swift');

interface Bird {
  BIRD_SIZE: { width: number; height: number };
  BIRD_PATHS: Record<string, string>;
  BIRD_PIVOTS: Record<string, { x: number; y: number }>;
  BIRD_LINE: { mouth: number; eyeShut: number; feet: number };
  BIRD_LISTEN_MAX: number;
  BIRD_POSES: Record<string, { torso: { x: number; y: number; scale: number }; headTurn: number }>;
  BIRD_MOTION: Record<string, Record<string, number>>;
}

const swift = readFileSync(NATIVE, 'utf8');

/** The value of `static let name[: Type] = value` in the Swift file. */
function constant(name: string): string {
  const match = swift.match(new RegExp(`static let ${name}(?:: \\w+)? = (.+)`));
  return match?.[1]?.trim() ?? '';
}

/** One argument of the pose's spec; a missing one has the default. */
function poseValue(pose: string, argument: string, fallback: number): number {
  const spec = swift.match(new RegExp(`case \\.${pose}: CompanionPoseSpec\\((.*)\\)`))?.[1] ?? '';
  const match = spec.match(new RegExp(`(?:^|, )${argument}: (-?[\\d.]+)`));
  return match ? Number(match[1]) : fallback;
}

describe('the native companion', () => {
  test('names the four poses', () => {
    expect(swift).toContain('enum CompanionPose');
    for (const pose of ['rest', 'listen', 'think', 'done']) expect(swift).toContain(`case ${pose}`);
    expect(constant('missing')).toBe('');
  });

  test.skipIf(!existsSync(WEB))('has the paths and the numbers of the web file', async () => {
    const bird = (await import(WEB)) as Bird;
    for (const [part, source] of Object.entries(bird.BIRD_PATHS)) {
      expect([part, constant(part)]).toEqual([part, `"${source}"`]);
    }
    for (const [pivot, point] of Object.entries(bird.BIRD_PIVOTS)) {
      expect([pivot, constant(pivot)]).toEqual([pivot, `CGPoint(x: ${point.x}, y: ${point.y})`]);
    }
    expect(constant('box')).toBe(`CGSize(width: ${bird.BIRD_SIZE.width}, height: ${bird.BIRD_SIZE.height})`);
    expect(Number(constant('mouthLine'))).toBe(bird.BIRD_LINE.mouth);
    expect(Number(constant('eyeShutLine'))).toBe(bird.BIRD_LINE.eyeShut);
    expect(Number(constant('feetLine'))).toBe(bird.BIRD_LINE.feet);
    expect(Number(constant('listenMax'))).toBe(bird.BIRD_LISTEN_MAX);
    for (const [pose, spec] of Object.entries(bird.BIRD_POSES)) {
      expect([pose, poseValue(pose, 'x', 0)]).toEqual([pose, spec.torso.x]);
      expect([pose, poseValue(pose, 'y', 0)]).toEqual([pose, spec.torso.y]);
      expect([pose, poseValue(pose, 'scale', 1)]).toEqual([pose, spec.torso.scale]);
      expect([pose, poseValue(pose, 'headTurn', 0)]).toEqual([pose, spec.headTurn]);
    }
    expect(Number(constant('breath')) * 1000).toBeCloseTo(bird.BIRD_MOTION.breath.ms);
    expect(Number(constant('fly')) * 1000).toBeCloseTo(bird.BIRD_MOTION.fly.ms);
    expect(Number(constant('flySweep'))).toBe(bird.BIRD_MOTION.fly.sweep);
    expect(Number(constant('flyFold'))).toBe(bird.BIRD_MOTION.fly.fold);
    expect(Number(constant('flyHold'))).toBe(bird.BIRD_MOTION.fly.hold);
    expect(Number(constant('flyRise'))).toBe(bird.BIRD_MOTION.fly.rise);
    expect(Number(constant('flyTurn'))).toBe(bird.BIRD_MOTION.fly.turn);
    expect(Number(constant('glanceTurn'))).toBe(bird.BIRD_MOTION.glance.turn);
    expect(Number(constant('land')) * 1000).toBeCloseTo(bird.BIRD_MOTION.land.ms);
    expect(Number(constant('landHold')) * 1000).toBeCloseTo(bird.BIRD_MOTION.land.holdMs);
  });
});
