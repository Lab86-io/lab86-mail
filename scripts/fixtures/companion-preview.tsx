/** Every pose of the companion, at each size that the app uses. */
import { useState } from 'react';
import type { BirdPose } from '../../components/companion/bird';
import { Companion } from '../../components/companion/Companion';

const POSES: BirdPose[] = ['rest', 'listen', 'think', 'done'];
const SIZES = [16, 20, 24, 32, 48, 96];

export function CompanionPreview() {
  const [pose, setPose] = useState<BirdPose>('rest');
  return (
    <main className="min-h-screen space-y-8 bg-[var(--color-bg)] p-8 text-[var(--color-text)]">
      {POSES.map((name) => (
        <div key={name} data-row={name} className="flex items-center gap-8">
          <span className="w-14 text-[13px] text-[var(--color-text-muted)]">{name}</span>
          {SIZES.map((size) => (
            <Companion key={size} pose={name} size={size} progress={0.6} />
          ))}
        </div>
      ))}
      <div className="flex items-center gap-6">
        <span data-interactive>
          <Companion pose={pose} size={96} />
        </span>
        {POSES.map((name) => (
          <button key={name} type="button" onClick={() => setPose(name)} className="border px-3 py-1.5">
            {name}
          </button>
        ))}
      </div>
    </main>
  );
}
