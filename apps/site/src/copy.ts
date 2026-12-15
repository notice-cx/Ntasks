const copiedStatus = document.querySelector('[data-copied-status]');

/** Copies the button's command, and says whether it worked in the page's status region. */
async function copy(button: HTMLButtonElement): Promise<void> {
  const code = button.closest('.command')?.querySelector('code');
  if (!code) return;
  try {
    // navigator.clipboard is missing outside a secure context, such as a
    // preview served over plain http; reading writeText then throws too.
    await navigator.clipboard.writeText(code.textContent ?? '');
  } catch {
    // Select the command instead, so a copy shortcut takes it.
    getSelection()?.selectAllChildren(code);
    if (copiedStatus) copiedStatus.textContent = 'Copying failed. Use your keyboard to copy the selected command.';
    return;
  }
  button.classList.add('copied');
  if (copiedStatus) copiedStatus.textContent = 'Copied';
  setTimeout(() => {
    button.classList.remove('copied');
    if (copiedStatus) copiedStatus.textContent = '';
  }, 2000);
}

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
  button.addEventListener('click', () => void copy(button));
}
