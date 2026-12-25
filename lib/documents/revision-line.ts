/** Reasons that the server writes for itself. They are not words for a person. */
const DONE: Record<string, string> = {
  inline_edit: 'edited this',
  autosave: 'edited this',
  create: 'made this',
  agent_create: 'made this',
};

/** One line for one saved version: who changed the document, and what changed when the words say it. */
export function revisionLine(actor: string, reason: string | null | undefined): string {
  const who = actor === 'user' ? 'You' : 'Albatross';
  const text = String(reason ?? '').trim();
  if (Object.hasOwn(DONE, text)) return `${who} ${DONE[text]}`;
  if (/^Restored revision \d+$/.test(text)) return `${who} brought back an earlier version`;
  return text && !/^\w+$/.test(text) ? `${who}: ${text}` : who;
}
