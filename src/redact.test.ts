import { describe, expect, it } from 'vitest';
import { luhnValid, redact } from './redact';

describe('redact', () => {
  it('removes OTPs in both word orders', () => {
    expect(redact('Your OTP is 482913. Do not share.').text).toBe('Your OTP is [OTP]. Do not share.');
    expect(redact('482913 is your OTP for login').text).toBe('[OTP] is your OTP for login');
  });

  it('removes Indian mobile numbers with and without country code', () => {
    const r = redact('Call 98765 43210 or +91 9123456789 now');
    expect(r.text).toBe('Call [PHONE] or [PHONE] now');
    expect(r.counts.PHONE).toBe(2);
  });

  it('removes UPI IDs but keeps them distinct from emails', () => {
    const r = redact('Pay to ramesh.k@okaxis or mail help@sbi-care.com');
    expect(r.text).toBe('Pay to [UPI_ID] or mail [EMAIL]');
  });

  it('keeps the link domain but drops the path', () => {
    const r = redact('Update KYC: https://sbi-kyc-update.xyz/verify?id=88123456789&t=abc');
    expect(r.text).toBe('Update KYC: https://sbi-kyc-update.xyz/[LINK_PATH]');
    expect(r.text).not.toContain('88123456789');
  });

  it('removes card numbers only when they pass the Luhn check', () => {
    expect(redact('Card 4111 1111 1111 1111 blocked').text).toBe('Card [CARD] blocked');
    expect(luhnValid('4111111111111112')).toBe(false);
  });

  it('removes Aadhaar, PAN, IFSC and account numbers', () => {
    const r = redact('Aadhaar 1234 5678 9012, PAN ABCDE1234F, IFSC SBIN0001234, a/c 123456789012345');
    expect(r.text).toBe('Aadhaar [ID_NUMBER], PAN [ID_NUMBER], IFSC [BANK_CODE], a/c [ACCOUNT]');
  });

  it('keeps amounts and scam wording intact', () => {
    const msg = 'CBI officer: you are under digital arrest. Transfer Rs 50,000 within 2 hours.';
    const r = redact(msg);
    expect(r.text).toBe(msg);
    expect(r.total).toBe(0);
  });
});
