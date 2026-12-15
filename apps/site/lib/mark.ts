/**
 * The Notice mark (apps/web/public/brand/notice-icon.svg) for inlining in a
 * page. The file colours itself from the system's light or dark preference
 * with a <style> that would reach every path on the page once inlined, so the
 * inlined copy drops it and takes the text colour instead, which follows the
 * page's own theme.
 */
export function inlineMark(svg: string, className: string): string {
  return svg
    .replace(/<style>[\s\S]*?<\/style>/, '')
    .replace(/<svg\b/, `<svg class="${className}" fill="currentColor" aria-hidden="true" focusable="false"`)
    .trim();
}

// Notice's heading mark has narrower stems than the standalone icon.
export function wordmark(name: 'Ntasks' | 'Notice'): string {
  return `<span class="wordmark"><svg viewBox="0 0 308 394" aria-hidden="true" focusable="false"><path fill-rule="evenodd" fill="currentColor" d="M0 0H308V394H0ZM77 0H214V137ZM94 137H214V257H94ZM94 257V394H231Z"/></svg><span>${name}</span></span>`;
}

/** Only use on plain, escaped heading text. */
export function withWordmarks(text: string): string {
  return text.replace(/\b(Ntasks|Notice)\b/gu, (name) => wordmark(name === 'Ntasks' ? 'Ntasks' : 'Notice'));
}
