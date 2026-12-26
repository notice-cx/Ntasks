import { describe, expect, it } from 'vitest';
import { changedLines, sameText } from '@/lib/text-edit';

const shown = (before: string, after: string) =>
  changedLines(before, after).map(({ kind, text }) => `${kind === 'removed' ? '-' : '+'}${text}`);

describe('the lines that changed between two texts', () => {
  it('names each line lost or gained, in order, and none that stayed or only moved past a blank line', () => {
    expect(shown('one\ntwo\nthree\nfour', 'one\n2\nthree\n\nfour\nfive')).toEqual(['-two', '+2', '+', '+five']);
    expect(shown('- [ ] A\n- [ ] B', '- [x] A\n- [ ] B')).toEqual(['-- [ ] A', '+- [x] A']);
    expect(shown('', 'one\ntwo')).toEqual(['+one', '+two']);
    expect(shown('one\ntwo', '')).toEqual(['-one', '-two']);
    expect(shown('a\nb\nc\nd', 'b\nd\na')).toEqual(['-a', '-c', '+a']);
  });

  it('normalizes line endings while preserving paragraph breaks and hard line breaks', () => {
    expect(sameText('one\r\n\r\ntwo  ', 'one\n\ntwo  ')).toBe(true);
    expect(sameText('one\n\ntwo', 'one\ntwo')).toBe(false);
    expect(sameText('one  \ntwo', 'one\ntwo')).toBe(false);
    expect(sameText(undefined, '')).toBe(true);
    expect(sameText('one', 'One')).toBe(false);
  });

  it('shows a very long text as replaced whole', () => {
    const lines = (word: string) => Array.from({ length: 1200 }, (_, index) => `${word} ${index}`).join('\n');
    expect(changedLines(lines('old'), lines('new'))).toHaveLength(2400);
  });
});
