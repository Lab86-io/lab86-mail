import type { RankedCapability } from '../../capabilities/types';
import { type CapabilityList, CapabilityListSchema } from './contract';

/** The catalogue as the native apps read it: one flat row for each entry. */
export function capabilityListV1(rows: readonly RankedCapability[], serverTime: Date): CapabilityList {
  return CapabilityListSchema.parse({
    version: 1,
    items: rows.map(({ start, state, ...row }) => ({
      ...row,
      ready: state === 'ready',
      ...(start.kind === 'ask' ? { prompt: start.prompt } : { href: start.href }),
    })),
    serverTime: serverTime.toISOString(),
  });
}
