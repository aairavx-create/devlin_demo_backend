import { sql } from '@/lib/db';

/** Thank-you replies. {name} = the commenter's first name; removed (with its comma) when unknown. */
export const THANK_YOU = [
  'Thank you so much, {name}! We really enjoyed this one.',
  'Thanks {name}, that means a lot to the team!',
  'So glad you like it, {name}. Thanks for the kind words!',
  'Thank you, {name}! Comments like this make our day.',
  'Thanks for the lovely comment, {name}!',
  'Really appreciate it, {name}. Thank you!',
  'Thank you! We will pass this on to the fitting team.',
  'Thanks {name}! Give us a shout whenever you need us.',
];

export const HOLDING_REPLY = 'Thanks for asking! We will send you a message shortly.';

/** A random template not used in the last 3 replies on the same post, so replies don't repeat. */
export async function pickThankYou(postId: string) {
  const recent = await sql<{ templateId: number }[]>`
    select template_id from devlin.fb_comments
    where post_id = ${postId} and template_id is not null
    order by replied_at desc nulls last limit 3`;
  const used = new Set(recent.map((r) => r.templateId));
  const options = THANK_YOU.map((_, i) => i).filter((i) => !used.has(i));
  const templateId = options[Math.floor(Math.random() * options.length)];
  return { text: THANK_YOU[templateId], templateId };
}

/** Puts in the first name, or removes "{name}" (and its comma) when Facebook did not send one. */
export function fillName(text: string, fullName?: string | null) {
  const first = fullName?.trim().split(/\s+/)[0];
  return first ? text.replaceAll('{name}', first) : text.replace(/,?\s*\{name\}/g, '');
}
