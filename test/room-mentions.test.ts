import { expect, it } from 'vitest';
import { mentioned } from '../src/multi-agent/mentions.js';
import { speakerCommand } from '../src/multi-agent/speaker-command.js';

for (const name of ['Pip', 'Pip Two', 'A+B', 'Zoë']) {
  const first = { id: 'bot-pip', name };
  const second = { id: 'bot-quill', name: name.toUpperCase() };
  for (const bots of [[first, second], [second, first]]) {
    const context = bots.map((bot) => bot.id).join(', ');
    it(`refuses ambiguous @${name} in ${context} but honors explicit IDs`, () => {
      const errors: string[] = [];
      expect(mentioned(`@${name}`, bots, (_, reason) => errors.push(reason))).toEqual([]);
      expect(errors).toEqual(['ambiguous']);
      for (const bot of bots) {
        expect(mentioned(`@${bot.id} @${bot.id}`, bots)).toEqual([bot]);
      }
    });

    it(`requires a unique speaker for ${name} in ${context}`, () => {
      for (const prefix of ['', '@']) {
        expect(() => speakerCommand(`Only ${prefix}${name} respond`, bots)).toThrow(/More than one Bot/);
      }
      for (const bot of bots) {
        expect(speakerCommand(`Only @${bot.id} respond`, bots)?.speaker).toBe(bot.id);
      }
    });
  }
}

it('reports departed recipients even alongside a valid mention', () => {
  const member = { id: 'bot-quill', name: 'Quill' };
  const gone = { id: 'bot-pip', name: 'Pip' };
  for (const word of [gone.name, gone.id, 'bot-00000000-0000-4000-8000-000000000001']) {
    for (const prefix of ['', '@Quill and ']) {
      const errors: string[] = [];
      const selected = mentioned(`${prefix}@${word} hello`, [member], (_, reason) => errors.push(reason), [member, gone]);
      expect(errors, prefix + word).toEqual(['absent']);
      expect(selected).toEqual(prefix ? [member] : []);
    }
  }
});
