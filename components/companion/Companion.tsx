'use client';

import { type CSSProperties, useEffect, useRef, useState } from 'react';
import {
  BIRD_EYE,
  BIRD_LINE,
  BIRD_MOTION,
  BIRD_PATHS,
  BIRD_PIVOTS,
  BIRD_POSES,
  BIRD_SIZE,
  type BirdPose,
  birdOutline,
  listenTurn,
} from '@/components/companion/bird';
import { cn } from '@/lib/utils';
import './companion.css';

const px = (value: number) => `${value}px`;
const origin = (pivot: { x: number; y: number }) => `${px(pivot.x)} ${px(pivot.y)}`;

export interface CompanionProps {
  pose?: BirdPose;
  /** The width in CSS pixels. */
  size?: number;
  /** False draws a still bird. Use it when many birds show at the same time. */
  live?: boolean;
  /** In `listen`: how far the typed text has run, from 0 to 1. The bill follows it. */
  progress?: number;
  /** Names the bird for assistive technology. Without it the bird is decoration. */
  label?: string;
  className?: string;
}

/** The albatross. It is the identity wherever Albatross speaks, thinks, or finishes. */
export function Companion({
  pose = 'rest',
  size = 28,
  live = true,
  progress = 0,
  label,
  className,
}: CompanionProps) {
  const spec = BIRD_POSES[pose];
  const headTurn = pose === 'listen' ? listenTurn(progress) : spec.headTurn;
  const part = (transform: string, pivot?: { x: number; y: number }, opacity = 1): CSSProperties => ({
    transform,
    transformOrigin: pivot ? origin(pivot) : '0px 0px',
    opacity,
  });
  const torso = part(`translate(${px(spec.torso.x)}, ${px(spec.torso.y)}) scale(${spec.torso.scale})`);
  const head = part(`rotate(${headTurn}deg)`, BIRD_PIVOTS.neck);
  const wings = part(`scale(${spec.open || 0.4})`, BIRD_PIVOTS.wingRoot, spec.open);

  return (
    <svg
      viewBox={`0 0 ${BIRD_SIZE.width} ${BIRD_SIZE.height}`}
      width={size}
      height={Math.round((size * BIRD_SIZE.height) / BIRD_SIZE.width)}
      data-companion=""
      data-pose={pose}
      data-live={live ? '' : undefined}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('companion', className)}
      style={
        {
          '--bird-outline': String(birdOutline(size)),
          '--bird-pose-ms': `${BIRD_MOTION.pose.ms}ms`,
          '--bird-pose-curve': `cubic-bezier(${BIRD_MOTION.pose.curve.join(', ')})`,
          '--bird-breath-ms': `${BIRD_MOTION.breath.ms}ms`,
          '--bird-blink-ms': `${BIRD_MOTION.blink.every}ms`,
          '--bird-glance-ms': `${BIRD_MOTION.glance.every}ms`,
          '--bird-fly-ms': `${BIRD_MOTION.fly.ms}ms`,
          '--bird-land-ms': `${BIRD_MOTION.land.ms}ms`,
        } as CSSProperties
      }
    >
      <g data-idle="fly">
        <g data-idle="land">
          <g data-pose-part="torso" style={torso}>
            <Wing style={wings}>
              <path className="companion__far" d={BIRD_PATHS.wingFar} />
            </Wing>
            <path
              data-pose-part="feet"
              className="companion__feet"
              d={BIRD_PATHS.feet}
              strokeWidth={BIRD_LINE.feet}
              style={{ opacity: spec.feet }}
            />
            {/* The outlines go under both fills, so the neck has no seam. */}
            <Body>
              <path className="companion__outline" d={BIRD_PATHS.body} />
            </Body>
            <Head style={head}>
              <path className="companion__outline" d={BIRD_PATHS.head} />
            </Head>
            <Body>
              <path className="companion__down" d={BIRD_PATHS.body} />
            </Body>
            <Head style={head}>
              <path className="companion__down" d={BIRD_PATHS.head} />
              <path className="companion__bill" d={BIRD_PATHS.bill} />
              <path className="companion__mouth" d={BIRD_PATHS.mouth} strokeWidth={BIRD_LINE.mouth} />
              <path className="companion__brow" d={BIRD_PATHS.brow} />
              {spec.eye === 'shut' ? (
                <path className="companion__lid" d={BIRD_PATHS.eyeShut} strokeWidth={BIRD_LINE.eyeShut} />
              ) : (
                <g data-idle="blink">
                  <ellipse className="companion__eye" {...BIRD_EYE} />
                </g>
              )}
            </Head>
            <Body>
              <g
                data-pose-part="folded"
                style={part(`scale(${spec.folded || 0.4})`, BIRD_PIVOTS.shoulder, spec.folded)}
              >
                <path className="companion__coat" d={BIRD_PATHS.wing} />
              </g>
            </Body>
            <Wing style={wings}>
              <path className="companion__coat" d={BIRD_PATHS.wingNear} />
            </Wing>
          </g>
        </g>
      </g>
    </svg>
  );
}

function Body({ children }: { children: React.ReactNode }) {
  return <g data-idle="body">{children}</g>;
}

function Wing({ style, children }: { style: CSSProperties; children: React.ReactNode }) {
  return (
    <g data-pose-part="wing" style={style}>
      <g data-idle="beat">{children}</g>
    </g>
  );
}

function Head({ style, children }: { style: CSSProperties; children: React.ReactNode }) {
  return (
    <g data-pose-part="head" style={style}>
      <g data-idle="nod">
        <g data-idle="glance">{children}</g>
      </g>
    </g>
  );
}

/** The pose for what Albatross does now. After work it lands, stays for a moment, and rests. */
export function useCompanionPose({
  working,
  listening = false,
  failed = false,
}: {
  working: boolean;
  listening?: boolean;
  /** The work stopped with an error, so there is no landing. */
  failed?: boolean;
}): BirdPose {
  const wasWorking = useRef(working);
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (working) {
      wasWorking.current = true;
      setLanded(false);
      return;
    }
    if (!wasWorking.current) return;
    wasWorking.current = false;
    if (!failed) setLanded(true);
  }, [working, failed]);
  useEffect(() => {
    if (!landed) return;
    const timer = setTimeout(() => setLanded(false), BIRD_MOTION.land.holdMs);
    return () => clearTimeout(timer);
  }, [landed]);
  return companionPose({ working, listening, landed });
}

export function companionPose(state: { working: boolean; listening: boolean; landed: boolean }): BirdPose {
  if (state.working) return 'think';
  if (state.listening) return 'listen';
  return state.landed ? 'done' : 'rest';
}
