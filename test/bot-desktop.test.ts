import { describe, expect, it } from 'vitest';
import { desktopLink, isValidTicket, signTicket } from '../src/boxes/ticket.js';

describe('Bot desktop tickets', () => {
  const token = 'private box token';

  it('binds the noVNC socket to one Bot and box', () => {
    const link = new URL(desktopLink('https://box.test', token, 'bot-1'));
    expect(link.search).toBe('');
    const path = new URLSearchParams(link.hash.slice(1)).get('path');
    const socket = new URL(path!, link);
    expect(socket.pathname).toBe('/desktop/socket');
    expect(socket.searchParams.get('bot')).toBe('bot-1');
    const ticket = socket.searchParams.get('ticket')!;
    expect(isValidTicket(token, ticket, 'bot-1')).toBe(true);
    expect(isValidTicket('different box', ticket, 'bot-1')).toBe(false);
    expect(isValidTicket(token, ticket, 'bot-2')).toBe(false);
    expect(isValidTicket(token, ticket)).toBe(false);
    expect(isValidTicket(token, signTicket(token), 'bot-1')).toBe(false);
  });

  it.for(['', '../vnc.sock', 'bot&ticket=1', 'bot\n', 'x'.repeat(201)])('rejects invalid screen names %j', (bot) => {
    expect(() => desktopLink('https://box.test', token, bot)).toThrow();
    expect(isValidTicket(token, signTicket(token), bot)).toBe(false);
  });
});
