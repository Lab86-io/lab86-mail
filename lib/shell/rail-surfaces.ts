// Keep routes stable for search, saved links and the Hold animation.
export type RailSurfaceView =
  | 'today'
  | 'agents'
  | 'albatrosses'
  | 'chat'
  | 'mail'
  | 'calendar'
  | 'files'
  | 'tasks';

export const primarySurfaces = [
  { view: 'today', label: 'Home' },
  { view: 'mail', label: 'Inbox' },
  { view: 'chat', label: 'Ask' },
] as const;

const tools: Array<{ view: RailSurfaceView; label: string }> = [
  { view: 'albatrosses', label: 'Work' },
  { view: 'agents', label: 'Agents' },
  { view: 'calendar', label: 'Calendar' },
  { view: 'files', label: 'Files' },
];

export function railSurfaces({
  boardEnabled,
  filesEnabled = true,
}: {
  boardEnabled: boolean;
  filesEnabled?: boolean;
}) {
  const base = filesEnabled ? tools : tools.filter((surface) => surface.view !== 'files');
  return boardEnabled ? [...base, { view: 'tasks' as const, label: 'Board' }] : base;
}
