/** A fence's opening or closing line: its marker, and the info string after an opening one. */
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/u;

/** Markdown's prose lines, and each fenced block's info string and lines. */
export function markdownParts(
  markdown: string,
  { skipComments = false } = {},
): {
  readonly prose: readonly string[];
  readonly blocks: readonly { readonly info: string; readonly lines: readonly string[] }[];
} {
  const prose: string[] = [];
  const blocks: { info: string; lines: string[] }[] = [];
  let inComment = false;
  let open: { marker: string; info: string; lines: string[] } | null = null;
  for (const line of markdown.replace(/\r\n?/gu, '\n').split('\n')) {
    // A fence inside a comment is inert and vice versa. Work checks still
    // inspect hidden notes, so only visible-text checks skip comments.
    if (skipComments && open === null && (inComment || /^ {0,3}<!--/u.test(line))) {
      inComment = !line.includes('-->');
      continue;
    }
    const fence = FENCE.exec(line);
    if (open === null) {
      if (fence === null) prose.push(line);
      else open = { marker: fence[1]!, info: fence[2]!.trim(), lines: [] };
    } else if (
      fence !== null &&
      fence[1]![0] === open.marker[0] &&
      fence[1]!.length >= open.marker.length &&
      fence[2]!.trim() === ''
    ) {
      blocks.push(open);
      open = null;
    } else open.lines.push(line);
  }
  if (open !== null) blocks.push(open);
  return { prose, blocks };
}
