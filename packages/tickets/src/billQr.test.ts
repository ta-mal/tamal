import { composeTicket, ticketToText, type Ticket } from '@tamal/escpos';
import { describe, expect, it } from 'vitest';
import { billTicket, paper, receiptTicket } from './index';
import {
  SAMPLE_CONTEXT,
  SAMPLE_OPEN_ORDER,
  SAMPLE_PAID_ORDER,
  SAMPLE_SPLIT_ORDER,
} from './samples';

const TOKEN = 'q2sVb0mEYp9xK3TzA1cHfQ';
const URL = `https://tamal.app/p#${TOKEN}`;
const base = { printedAt: '2026-12-01T13:58:00-06:00', context: SAMPLE_CONTEXT };
const text = (ticket: Ticket) =>
  ticketToText(composeTicket(ticket, { columns: 48, codePage: 'cp850' })).join('\n');
const qrs = (ticket: Ticket) => ticket.blocks.filter((block) => block.type === 'qr');

describe('the pay link on a pre-check (#905)', () => {
  it('prints the link as a QR with its call to action and the domain under it', () => {
    const ticket = billTicket({ ...base, order: SAMPLE_OPEN_ORDER, payUrl: URL });
    expect(qrs(ticket)).toEqual([{ type: 'qr', data: URL }]);
    const lines = text(ticket).split('\n');
    const at = lines.indexOf('[QR]');
    expect(lines.join('\n')).toContain(paper.bill.payQr);
    expect(lines[at - 1]).toContain(paper.bill.payQr);
    expect(lines[at + 1]?.trim()).toBe('tamal.app');
    expect(text(ticket)).not.toContain(TOKEN); // a preview never shows the one-time secret
  });

  it('prints as it does today when there is no link, and says why only when it was asked', () => {
    const plain = billTicket({ ...base, order: SAMPLE_OPEN_ORDER });
    expect(qrs(plain)).toEqual([]);
    expect(text(plain)).not.toContain(paper.bill.payQrOff);
    const offline = billTicket({ ...base, order: SAMPLE_OPEN_ORDER, payUnavailable: true });
    expect(qrs(offline)).toEqual([]);
    expect(text(offline)).toContain(paper.bill.payQrOff);
    expect(text(plain).split('\n').length).toBeLessThan(text(offline).split('\n').length);
  });

  it('prints only a link of the product domain, never another text', () => {
    for (const payUrl of ['https://evil.example/p#' + TOKEN, 'https://tamal.app/m#' + TOKEN, 'x']) {
      const ticket = billTicket({ ...base, order: SAMPLE_OPEN_ORDER, payUrl });
      expect(qrs(ticket)).toEqual([]);
    }
  });

  it('is on the bill of one check, never on the whole bill of a split table or a receipt', () => {
    const [first] = SAMPLE_SPLIT_ORDER.checks;
    if (first === undefined) throw new Error('the sample split has checks');
    const one = billTicket({ ...base, order: SAMPLE_SPLIT_ORDER, checkId: first.id, payUrl: URL });
    expect(qrs(one)).toHaveLength(1);
    const whole = billTicket({ ...base, order: SAMPLE_SPLIT_ORDER, payUrl: URL });
    expect(qrs(whole)).toEqual([]);
    const receipt = receiptTicket({ ...base, order: SAMPLE_PAID_ORDER, payUrl: URL });
    expect(qrs(receipt)).toEqual([]);
  });
});
