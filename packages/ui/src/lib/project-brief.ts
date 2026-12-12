/** Older clients stored outcome text in the backing epic's acceptance field. */
export function projectBrief(description: string, acceptance = ''): string {
  const outcome = acceptance.replace(/^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)\[[ xX]\][ \t]+/gm, '$1');
  return [description, outcome].filter((part) => part.trim()).join('\n\n');
}
