// The last content that each surface showed, for the signed-in user only. A
// surface shows it at once and replaces it when the live answer arrives, so a
// reload or a change of view does not start from an empty screen.
//
// Every value stays in memory for the visit. A value goes to localStorage only
// when its caller gives a `toDisk` function, which removes what must not stay on
// a disk (lib/shell/last-seen-rules.ts). The keys have the `lab86-` prefix and
// sign-out forgets them (lib/auth/sign-out-storage.ts).

const PREFIX = 'lab86-seen-v1:';
// The user that this browser is signed in as. Sign-out in any tab removes it,
// so another tab that did not notice yet cannot write a copy after that.
export const LAST_SEEN_OWNER_KEY = 'lab86-seen-owner-v1';
const MAX_AGE_MS = 7 * 24 * 3_600_000;
// A larger copy costs more in the synchronous parse than it saves.
const MAX_ENTRY_CHARS = 250_000;
const MAX_IN_MEMORY = 80;
const WRITE_DELAY_MS = 800;

type SeenStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
type ToDisk<T> = (value: T) => T | null;

interface SeenRecord {
  owner: string;
  savedAt: number;
  value: unknown;
}

let owner: string | null = null;
const memory = new Map<string, unknown>();
const unsaved = new Map<string, { value: unknown; toDisk: ToDisk<any> }>();
let timer: ReturnType<typeof setTimeout> | null = null;
// A surface on the screen draws again when the content changes under it: another
// user, a sign-out, or a row that the reader moved away.
let version = 0;
const listeners = new Set<() => void>();

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeLastSeen(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const lastSeenVersion = () => version;

function browserStorage(): SeenStorage | null {
  // Safari private mode and blocked storage throw on access.
  try {
    return typeof window === 'undefined' ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
}

function removeFromDisk(keep: (record: Partial<SeenRecord>) => boolean) {
  const storage = browserStorage();
  if (!storage) return;
  try {
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(PREFIX)) continue;
      let record: Partial<SeenRecord> = {};
      try {
        record = JSON.parse(storage.getItem(key) ?? '') ?? {};
      } catch {
        // A record that does not parse goes away below.
      }
      if (!keep(record)) storage.removeItem(key);
    }
  } catch {
    // Blocked storage has nothing to clean.
  }
}

/**
 * Names the user whose content this browser may show. The page calls it before
 * the first render. Content of another user goes away. On a server it does
 * nothing: the module there belongs to all requests.
 */
export function openLastSeen(userId: string) {
  if (typeof window === 'undefined' || !userId || owner === userId) return;
  forgetInMemory();
  owner = userId;
  removeFromDisk((record) => record.owner === userId && Date.now() - (record.savedAt ?? 0) <= MAX_AGE_MS);
  try {
    browserStorage()?.setItem(LAST_SEEN_OWNER_KEY, userId);
  } catch {
    // Without the mark nothing goes to the disk.
  }
  // A page that goes away inside the write delay keeps its last content too.
  window.addEventListener?.('pagehide', saveLastSeen);
  changed();
}

function forgetInMemory() {
  owner = null;
  memory.clear();
  unsaved.clear();
  if (timer) clearTimeout(timer);
  timer = null;
}

/** Sign-out. Nothing is kept or saved again until a page load names a user. */
export function forgetLastSeen() {
  forgetInMemory();
  removeFromDisk(() => false);
  try {
    browserStorage()?.removeItem(LAST_SEEN_OWNER_KEY);
  } catch {
    // Blocked storage has no mark.
  }
  changed();
}

/** The user that the kept content belongs to. */
export function lastSeenOwner() {
  return owner;
}

/** What this user saw last under `key`, or undefined. */
export function readLastSeen<T>(key: string): T | undefined {
  if (!owner) return undefined;
  if (memory.has(key)) return memory.get(key) as T | undefined;
  let value: unknown;
  try {
    const record = JSON.parse(browserStorage()?.getItem(PREFIX + key) ?? 'null') as SeenRecord | null;
    if (record?.owner === owner && Date.now() - record.savedAt <= MAX_AGE_MS)
      value = record.value ?? undefined;
  } catch {
    // An unreadable copy costs only the fast first paint.
  }
  // A miss is kept too, so a surface that renders often reads the disk once.
  keepInMemory(key, value);
  return value as T | undefined;
}

function keepInMemory(key: string, value: unknown) {
  memory.delete(key);
  memory.set(key, value);
  if (memory.size > MAX_IN_MEMORY) memory.delete(memory.keys().next().value as string);
}

/** Keeps `value` as the last content of `key`. Without `toDisk` it stays in memory only. */
export function rememberSeen<T>(key: string, value: T, toDisk?: ToDisk<T>) {
  if (!owner || memory.get(key) === value) return;
  keepInMemory(key, value);
  if (!toDisk) return;
  unsaved.set(key, { value, toDisk });
  // One write for a burst of updates, after the surface painted.
  timer ??= setTimeout(saveLastSeen, WRITE_DELAY_MS);
}

/** Changes the kept content at once, before the live answer: a row that the reader moved away. */
export function editSeen<T>(key: string, value: T, toDisk?: ToDisk<T>) {
  rememberSeen(key, value, toDisk);
  changed();
}

/** False after a sign-out, in this tab or another one. Then nothing of the user goes to the disk. */
export function mayKeepOnDisk(storage: SeenStorage | null = browserStorage()) {
  try {
    return Boolean(owner) && storage?.getItem(LAST_SEEN_OWNER_KEY) === owner;
  } catch {
    return false;
  }
}

/** Writes the waiting values to disk now. */
export function saveLastSeen() {
  if (timer) clearTimeout(timer);
  timer = null;
  const storage = browserStorage();
  const waiting = [...unsaved];
  unsaved.clear();
  if (!storage || !owner || !mayKeepOnDisk(storage)) return;
  for (const [key, { value, toDisk }] of waiting) {
    try {
      const copy = toDisk(value);
      const record: SeenRecord = { owner, savedAt: Date.now(), value: copy };
      const raw = copy === null ? '' : JSON.stringify(record);
      // An old copy must not outlive a newer value that cannot be saved.
      if (raw && raw.length <= MAX_ENTRY_CHARS) storage.setItem(PREFIX + key, raw);
      else storage.removeItem(PREFIX + key);
    } catch {
      // A full disk costs only the fast first paint.
    }
  }
}
