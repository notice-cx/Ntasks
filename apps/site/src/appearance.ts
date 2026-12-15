import '@fontsource-variable/inter/opsz.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import '@fontsource-variable/stack-sans-notch/index.css';
import './tokens.css';
import './landing.css';

// The key VitePress keeps the docs' theme choice under, so the landing page
// and the docs show the same theme: 'dark', 'light', or 'auto' for the
// system's preference.
const THEME_KEY = 'vitepress-theme-appearance';
const systemDark = matchMedia('(prefers-color-scheme: dark)');

/** The theme choice saved in the browser, or 'auto' when there is none or storage is blocked. */
function savedTheme(): string {
  try {
    return localStorage.getItem(THEME_KEY) ?? 'auto';
  } catch {
    return 'auto';
  }
}

/** Draws the page in the saved or system theme, and names the switch's next theme for screen readers. */
function applyTheme(saved = savedTheme()): void {
  const dark = saved === 'dark' || (saved !== 'light' && systemDark.matches);
  const theme = document.documentElement.classList;
  if (theme.contains('dark') !== dark) theme.add('theme-motion');
  theme.toggle('dark', dark);
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-theme-switch]')) {
    button.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
  }
}

/** Switches to the other theme and saves the choice, for the docs too. */
function switchTheme(): void {
  const dark = !document.documentElement.classList.contains('dark');
  // Choosing the system's own theme follows the system again from then on.
  const next = dark === systemDark.matches ? 'auto' : dark ? 'dark' : 'light';
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    // Without storage the choice lasts until the page is left.
  }
  applyTheme(next);
}

applyTheme();
systemDark.addEventListener('change', () => applyTheme());
window.addEventListener('storage', (event) => {
  if (event.key === THEME_KEY) applyTheme();
});
for (const button of document.querySelectorAll('[data-theme-switch]')) {
  button.addEventListener('click', switchTheme);
}
