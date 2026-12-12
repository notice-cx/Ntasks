import type { Nodes, Root } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const markdown = unified().use(remarkParse).use(remarkGfm);

export function parseMarkdown(source: string): Root {
  return markdown.parse(source) as Root;
}

export function scriptOrStyleAfter(raw: string, inside: string | null): string | null {
  const tag = inside ?? raw.match(/^<(script|style)\b/i)?.[1]?.toLowerCase();
  if (!tag) return null;
  // A Markdown HTML block can include more text on the closing tag's line.
  const closes = tag === 'script' ? /<\/script\s*>/i : /<\/style\s*>/i;
  return closes.test(raw) ? null : tag;
}

function words(node: Nodes): string {
  if ('children' in node) {
    const inline = node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell';
    let inside: string | null = null;
    const pieces: string[] = [];
    for (const child of node.children) {
      if (child.type === 'html') inside = scriptOrStyleAfter(child.value, inside);
      else if (inside === null) pieces.push(words(child));
    }
    return pieces.join(inline ? '' : ' ');
  }
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? '';
  if (node.type === 'break') return ' ';
  return 'value' in node && node.type !== 'html' ? node.value : '';
}

function plainText(node: Nodes): string {
  return words(node).replace(/\s+/gu, ' ').trim();
}

/** Readable Markdown previews preserve link labels and code without drawing interactive elements. */
export function markdownPlainText(source: string): string {
  return plainText(parseMarkdown(source));
}

/** The first readable prose paragraph, skipping headings, lists and other blocks. */
export function markdownFirstParagraph(source: string): string {
  for (const node of parseMarkdown(source).children) {
    if (node.type !== 'paragraph') continue;
    const text = plainText(node);
    if (text) return text;
  }
  return '';
}
