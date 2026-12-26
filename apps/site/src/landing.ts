import './appearance.ts';
import './climb.css';
import './copy.ts';

if (new Date().getMonth() === 11) document.querySelector('.sky')?.classList.add('december');

// The other theme's mountain loads when someone reaches for the switch, so it is there when the theme changes.
const themeSwitch = document.querySelector('[data-theme-switch]');
for (const reach of ['pointerenter', 'focus']) {
  themeSwitch?.addEventListener(
    reach,
    () => {
      for (const image of document.querySelectorAll<HTMLImageElement>('.climb img')) image.loading = 'eager';
    },
    { once: true },
  );
}

const watch = document.querySelector<HTMLAnchorElement>('[data-watch]');
const dialog = document.querySelector('dialog');
const video = dialog?.querySelector('video');
if (watch && dialog && video) {
  watch.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    dialog.showModal();
    video.src = watch.href;
    video.play().catch(() => {
      // Playback may need a second gesture. The native controls remain available.
    });
  });
  dialog.addEventListener('close', () => video.pause());
}
