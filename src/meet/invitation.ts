import { z } from 'zod';

// Rebuild the address from the code alone. Never open query strings, nicknames or redirect URLs.
export const MeetLink = z.string().trim().max(2048).regex(/^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\/?(?:[?#]\S*)?$/i, 'Paste a Google Meet link such as https://meet.google.com/abc-defg-hij.');
export const codeOf = (link: string) => new URL(link).pathname.slice(1, 13).toLowerCase();

const NEGATIVE = /\b(?:not|never|\w+n['’]t|dont|shouldnt|cant|cannot|no need|without|avoid|skip|cancel|hold off|wait)\b/i;
const LATER = /\b(?:when|if|once|later|after|before|next time|sometime|tomorrow|tonight|next (?:week|month)|in (?:half an?|an?|one|two|five|ten|\d+) (?:min(?:ute)?s?|hours?|days?)|at (?:noon|midnight|\d{1,2}(?::\d\d)?(?:\s?[ap]m)?)|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;
const OTHER = /\b(?:remind|explain|example|forward(?:ed)?|share|send|summari[sz]e|translate|check|how (?:do|can|to)|what is|is this|(?:can|could|should|did) (?:i|we)|did you|earlier|i will|i['’]ll|join button|tell (?:everyone|them))\b/i;
const INVITE = /(?:^|\n)\s*(?:google meet joining info|video call link|join with google meet|to join the video meeting|to join the meeting on google meet|meeting link|meet link)\b/i;
const REQUEST = /\b(?:jo+in|jion|joinn|jon|attend|hop (?:in|on)|take notes|note.?take|come to|dial in)\b/i;

/** Only the owner's own, unquoted words can offer a call. A URL embedded in another URL is not a link. */
export function invitation(text: string): string[] {
  if (!/meet\.google\.com\//i.test(text)) return [];
  const codes = new Set<string>();
  const words = text.split(/^\s*(?:-{2,}\s*(?:original|forwarded) message|on .+ wrote:)/im, 1)[0]!
    .replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|“[^”]*”|"[^"]*"|^\s*>.*$/gm, ' ')
    // Restore a missing paste separator only after a standalone word, never inside a URL.
    .replace(/(?:^|\s)(?:join|meeting|metting|call)(?=https:\/\/meet\.google\.com\/)/gi, '$& ')
    .replace(/(?:^|[\s<(])https:\/\/meet\.google\.com\/[^\s<>)]*/gi, (token: string) => {
      const link = MeetLink.safeParse(token.replace(/^[\s<(]|[.,!;:]+$/g, ''));
      if (!link.success) return token;
      codes.add(codeOf(link.data));
      return ' ';
    }).trim();
  if (!codes.size || NEGATIVE.test(words) || LATER.test(words) || OTHER.test(words)) return [];
  if (words && !INVITE.test(words)) {
    if (words.length > 240) return [];
    if (!REQUEST.test(words) && !/^(?:or|and|please|now|[\s,.:!?/)>-])+$/i.test(words)) return [];
  }
  return [...codes];
}

// Leaving is irreversible. Require a standalone finish clause and a request for this call's recap.
const FINISH = /^(?:(?:(?:i['’]m|i am|we['’]re|we are) )?(?:done|finished)(?: with (?:the |this )?(?:call|meeting|metting))?|(?:leave|end|wrap up) (?:the |this )?(?:call|meeting|metting)|leave|wrap it up|(?:the )?(?:meeting|call) is over) (?:and )?/;
const SUMMARY = /^(?:(?:give|send|show) (?:me|us) )?(?:a |the )?(?:(?:meeting|call) )?(?:run ?down|recap|summary|notes)(?: (?:of|on|for) (?:the |this )?(?:call|meeting|metting|discussion))?$/;
const CATCH_UP = /^(?:what (?:have i |did i |i['’]ve )?miss(?:ed)?|catch me up(?: on (?:the |this )?(?:meeting|call))?|summari[sz]e (?:the |this )?(?:meeting|call|discussion|what we decided))$/;

export function rundown(text: string) {
  if (text.length > 180) return;
  const words = text.toLowerCase().replace(/[.,!?…\s]+/g, ' ').trim().replace(/^(?:okay |ok |please )/, '');
  const request = words.replace(FINISH, '');
  const body = request.replace(/^(?:(?:can|could|would) you )?(?:please )?/, '').replace(/ please$/, '');
  const question = body.replace(/ so far$/, '');
  if (!SUMMARY.test(question) && !CATCH_UP.test(question)) return;
  return request !== words && question === body ? 'finish' : 'peek';
}
