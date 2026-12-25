/**
 * A sender name that shows one address while the mail comes from another is
 * the oldest trick in mail. The reader shows the real address in that case,
 * without a tap. Every other sender keeps its address one tap away.
 */
const ADDRESS = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;
// Only endings that a person reads as a web address. "Ph.D" and "Inc.co" stay names.
// A country can follow the ending: "example.com.au" is one address, not "example.com".
const DOMAIN = /\b((?:[a-z0-9-]+\.)+(?:com|org|net|gov|edu|io|co\.uk|bank|app|dev)(?:\.[a-z]{2}\b)?)\b/i;

/** The last two labels: enough to compare mail.shop.example.com with example.com. */
function site(domain: string): string {
  const labels = domain.toLowerCase().split('.').filter(Boolean);
  const wide =
    (labels.at(-1) ?? '').length === 2 && /^(co|com|org|net|gov|ac|edu)$/.test(labels.at(-2) ?? '');
  return labels.slice(wide ? -3 : -2).join('.');
}

export function senderNameDisagrees(
  name: string | null | undefined,
  sender: string | null | undefined,
): boolean {
  const shown = String(name || '').trim();
  const real = String(sender || '')
    .trim()
    .toLowerCase();
  const realDomain = real.split('@')[1];
  if (!shown || !realDomain || shown.toLowerCase() === real) return false;
  // Two people can share one mail service, so a full address must match in full.
  const address = shown.match(ADDRESS)?.[0];
  if (address) return address.toLowerCase() !== real;
  const claimed = shown.match(DOMAIN)?.[1];
  return Boolean(claimed) && site(claimed as string) !== site(realDomain);
}
