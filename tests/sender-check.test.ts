import { describe, expect, test } from 'bun:test';
import { senderNameDisagrees } from '../lib/mail/sender-check';

describe('a sender name that disagrees with the real address', () => {
  test('a different address or web address in the name is a disagreement', () => {
    expect(senderNameDisagrees('billing@northwind.example.com', 'x7@pay-alerts.example.net')).toBe(true);
    expect(senderNameDisagrees('northwind-bank.com support', 'help@secure-login.example.net')).toBe(true);
  });
  test('the same site in another mailbox or subdomain is not', () => {
    expect(senderNameDisagrees('billing@example.com', 'no-reply@mail.example.com')).toBe(false);
    expect(senderNameDisagrees('example.com', 'orders@shop.example.com')).toBe(false);
    expect(senderNameDisagrees('orders@shop.example.co.uk', 'no-reply@example.co.uk')).toBe(false);
  });
  test('a plain name, an address-only sender, and an empty value never disagree', () => {
    expect(senderNameDisagrees('Maya Chen', 'maya@example.com')).toBe(false);
    expect(senderNameDisagrees('Rosa Lind, Ph.D.', 'rosa@example.org')).toBe(false);
    expect(senderNameDisagrees('maya@example.com', 'maya@example.com')).toBe(false);
    expect(senderNameDisagrees('', 'maya@example.com')).toBe(false);
    expect(senderNameDisagrees('billing@example.com', null)).toBe(false);
  });
});
