import { registerSW } from 'virtual:pwa-register';

/**
 * Prompt-to-update: a new service worker only takes over when the user taps
 * Reload, and the prompt is held back while a capture is in progress so an
 * update never kills a session.
 */
export function setupPwa(isIdle: () => boolean): void {
  if (!('serviceWorker' in navigator)) return;
  const toast = document.getElementById('toast')!;
  const btn = document.getElementById('toast-btn')!;
  let pending = false;

  const update = registerSW({
    onNeedRefresh() {
      pending = true;
      maybeShow();
    },
  });

  function maybeShow() {
    if (!pending) return;
    if (isIdle()) toast.hidden = false;
    else setTimeout(maybeShow, 5000);
  }

  btn.addEventListener('click', () => {
    toast.hidden = true;
    void update(true);
  });
}
