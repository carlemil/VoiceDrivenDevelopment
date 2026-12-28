import type { Brief } from '@tdd/shared';

/** A brief as plain text, for the conversation and for the builder. */
export function briefText(b: Brief): string {
  const list = (title: string, items: string[]) => (items.length ? ['', `${title}:`, ...items.map(i => `- ${i}`)] : []);
  return [
    b.title, '', b.purpose, `Who uses it: ${b.users}`,
    ...list('What you can do', b.features),
    ...list('Left out', b.leftOut),
    ...list('Assumed', b.assumptions),
  ].join('\n');
}
