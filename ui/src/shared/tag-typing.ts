// What an equipment-tag suggestion may do to the words in a box. It may change them only
// after the user has pointed at a tag, because this text ends up in a safety study.

const TAG_TOKEN_RE = /(?:^|[\s([,;:/])([A-Za-z]{1,5}(?:[-_][0-9A-Za-z]*)?)$/;
const TAG_START_RE = /^[A-Za-z]/;

export type TagToken = { token: string; start: number; end: number };

/** The word just before the cursor, when it could be the start of a tag. */
export function activeTagTokenAt(value: string, cursor: number): TagToken | null {
  if (cursor < 2 || cursor > value.length) return null;
  const c = value.charCodeAt(cursor - 1);
  if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 45 || c === 95)) return null;
  const match = TAG_TOKEN_RE.exec(value.slice(Math.max(0, cursor - 24), cursor));
  const token = match?.[1];
  return token && token.length >= 2 && TAG_START_RE.test(token) ? { token, start: cursor - token.length, end: cursor } : null;
}

/**
 * The tag that Tab or Enter puts in the box: only the one the user highlighted with the
 * arrow keys. Null means the words stay as typed. `highlighted` is -1 until an arrow is pressed.
 */
export function tagToInsert<T>(key: string, shift: boolean, tags: readonly T[], highlighted: number): T | null {
  if (shift || (key !== 'Tab' && key !== 'Enter')) return null;
  return tags[highlighted] ?? null;
}
