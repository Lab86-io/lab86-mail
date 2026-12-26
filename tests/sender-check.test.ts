import { describe, expect, test } from 'bun:test';
import { senderNameDisagrees } from '../lib/mail/sender-check';

describe('a sender name that disagrees with the real address', () => {
  test('a different address or web address in the name is a disagreement', () => {
    expect(senderNameDisagrees('billing@northwind.example.com', 'x7@pay-alerts.example.net')).toBe(true);
    expect(senderNameDisagrees('northwind-bank.com support', 'help@secure-login.example.net')).toBe(true);
  });
  test('a different mailbox on the same mail service is a disagreement', () => {
    expect(senderNameDisagrees('billing@mail.example.com', 'someone-else@mail.example.com')).toBe(true);
    expect(senderNameDisagrees('"Billing" <billing@example.com>', 'no-reply@mail.example.com')).toBe(true);
  });
  test('the same address in another case is not', () => {
    expect(senderNameDisagrees('Maya (Maya@Example.com)', 'maya@example.com')).toBe(false);
  });
  test('the same site in a subdomain is not', () => {
    expect(senderNameDisagrees('example.com', 'orders@shop.example.com')).toBe(false);
    expect(senderNameDisagrees('shop.example.co.uk', 'no-reply@example.co.uk')).toBe(false);
  });
  test('an address with a country ending is compared in full', () => {
    expect(senderNameDisagrees('example.com.au', 'support@example.com.au')).toBe(false);
    expect(senderNameDisagrees('example.gov.uk', 'no-reply@forms.example.gov.uk')).toBe(false);
    expect(senderNameDisagrees('example.com.au', 'help@pay.example.net')).toBe(true);
    expect(senderNameDisagrees('example.com', 'help@other.com')).toBe(true);
    // A known address inside a longer false one is still a disagreement.
    expect(senderNameDisagrees('example.com.login.xyz', 'help@login.xyz')).toBe(true);
    expect(senderNameDisagrees('example.com.au-login.xyz', 'help@au-login.xyz')).toBe(true);
  });
  test('a plain name, an address-only sender, and an empty value never disagree', () => {
    expect(senderNameDisagrees('Maya Chen', 'maya@example.com')).toBe(false);
    expect(senderNameDisagrees('Rosa Lind, Ph.D.', 'rosa@example.org')).toBe(false);
    expect(senderNameDisagrees('maya@example.com', 'maya@example.com')).toBe(false);
    expect(senderNameDisagrees('', 'maya@example.com')).toBe(false);
    expect(senderNameDisagrees('billing@example.com', null)).toBe(false);
  });
});
