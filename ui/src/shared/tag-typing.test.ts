import { describe, expect, it } from 'vitest';
import { suggestTags, parseTagLoop, type TagCatalogEntry } from '../study/tags';
import { activeTagTokenAt, tagToInsert } from './tag-typing';

const catalog: TagCatalogEntry[] = ['FA-300', 'LAH-101', 'TCV-210', 'D-116', 'PSV-200'].map((tag) => ({
  tag,
  parsed: parseTagLoop(tag),
  count: 1,
  nodeIds: [],
  inPid: false,
  sources: [],
}));

/** What a box holds after typing `text` and pressing `key`, with the arrow pressed `downs` times. */
function after(text: string, key: string, downs = 0) {
  const token = activeTagTokenAt(text, text.length);
  const tags = token ? suggestTags(token.token, catalog) : [];
  const tag = tagToInsert(key, false, tags, Math.min(downs, tags.length) - 1);
  return tag && token ? text.slice(0, token.start) + tag.tag : text;
}

describe('leaving a box with Tab or Enter', () => {
  it.each(['Operator responds to high level alarm', 'relief valve', 'P&ID 12-345', 'See drawing D-12', 'Opens ps'])(
    'keeps “%s” as typed',
    (text) => {
      expect(after(text, 'Tab')).toBe(text);
      expect(after(text, 'Enter')).toBe(text);
    },
  );

  it('inserts the tag the user moved to with the arrow keys', () => {
    expect(after('Opens ps', 'Tab', 1)).toBe('Opens PSV-200');
    expect(after('Opens ps', 'Enter', 1)).toBe('Opens PSV-200');
  });

  it('never inserts on Shift+Tab, or when the list has become shorter than the highlight', () => {
    expect(tagToInsert('Tab', true, ['PSV-200'], 0)).toBeNull();
    expect(tagToInsert('Tab', false, ['PSV-200'], 3)).toBeNull();
  });
});
