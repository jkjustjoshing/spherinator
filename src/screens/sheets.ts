/** Shared overlay sheets: action menu, rename form, transient notice. */
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export interface MenuItem {
  label: string;
  act: () => void;
  danger?: boolean;
  /** Visually separate (e.g. dev tools at the bottom). */
  secondary?: boolean;
}

let menuCleanup: (() => void) | null = null;
let menuHideTimer: number | undefined;
/** Must match the .menu-panel transition in styles.css. */
const MENU_ANIM_MS = 420;

export function closeMenu(): void {
  menuCleanup?.();
}

export function openMenu(title: string, items: MenuItem[]): void {
  closeMenu();
  const sheet = $('menu-sheet');
  $('menu-title').textContent = title;
  const list = $('menu-items');
  list.replaceChildren(
    ...items.map((it) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = it.label;
      b.dataset.act = it.label.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-+$/, '');
      if (it.danger) b.classList.add('danger');
      if (it.secondary) b.classList.add('secondary');
      b.addEventListener('click', () => {
        closeMenu();
        it.act();
      });
      return b;
    }),
  );
  const cancel = $('menu-cancel');
  const onCancel = () => closeMenu();
  const onBackdrop = (e: MouseEvent) => {
    if (e.target === sheet) closeMenu();
  };
  cancel.addEventListener('click', onCancel);
  sheet.addEventListener('click', onBackdrop);
  const stopDrag = dragToDismiss(sheet, $('menu-head'));

  // Show, then animate in on the next frame (so the transition runs).
  clearTimeout(menuHideTimer);
  sheet.style.removeProperty('--drag');
  sheet.classList.add('show');
  void sheet.offsetHeight;
  requestAnimationFrame(() => sheet.classList.add('open'));

  menuCleanup = () => {
    cancel.removeEventListener('click', onCancel);
    sheet.removeEventListener('click', onBackdrop);
    stopDrag();
    menuCleanup = null;
    // Animate out, then take it out of the layout.
    sheet.classList.remove('open', 'dragging');
    sheet.style.removeProperty('--drag');
    clearTimeout(menuHideTimer);
    menuHideTimer = window.setTimeout(() => sheet.classList.remove('show'), MENU_ANIM_MS);
  };
}

/** Drag the sheet's handle down to dismiss it (like an iOS sheet). */
function dragToDismiss(sheet: HTMLElement, handle: HTMLElement): () => void {
  let startY: number | null = null;
  let startT = 0;
  const onDown = (e: PointerEvent) => {
    startY = e.clientY;
    startT = performance.now();
    handle.setPointerCapture(e.pointerId);
    sheet.classList.add('dragging');
  };
  const onMove = (e: PointerEvent) => {
    if (startY === null) return;
    // Follow the finger down; resist upward drags.
    const dy = e.clientY - startY;
    sheet.style.setProperty('--drag', `${dy > 0 ? dy : dy / 6}px`);
  };
  const onUp = (e: PointerEvent) => {
    if (startY === null) return;
    const dy = e.clientY - startY;
    const velocity = dy / Math.max(1, performance.now() - startT); // px/ms
    startY = null;
    sheet.classList.remove('dragging');
    if (dy > 90 || (dy > 20 && velocity > 0.5)) closeMenu();
    else sheet.style.removeProperty('--drag'); // spring back
  };
  handle.addEventListener('pointerdown', onDown);
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
  handle.addEventListener('pointercancel', onUp);
  return () => {
    handle.removeEventListener('pointerdown', onDown);
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    handle.removeEventListener('pointercancel', onUp);
  };
}

/**
 * Ask for a new name. Resolves with the trimmed text ('' = revert to the
 * default name), or null if cancelled.
 */
export function openRename(current: string | undefined, defaultName: string): Promise<string | null> {
  const sheet = $('rename-sheet');
  const form = $<HTMLFormElement>('rename-form');
  const input = $<HTMLInputElement>('rename-input');
  const cancel = $('rename-cancel');
  input.value = current ?? '';
  input.placeholder = defaultName;
  $('rename-hint').textContent = `Leave empty to use “${defaultName}”.`;
  sheet.classList.add('show');
  input.focus();
  input.select();
  return new Promise((resolve) => {
    const done = (v: string | null) => {
      form.removeEventListener('submit', onSubmit);
      cancel.removeEventListener('click', onCancel);
      sheet.classList.remove('show');
      input.blur();
      resolve(v);
    };
    const onSubmit = (e: SubmitEvent) => {
      e.preventDefault();
      done(input.value.trim());
    };
    const onCancel = () => done(null);
    form.addEventListener('submit', onSubmit);
    cancel.addEventListener('click', onCancel);
  });
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined;

/** Brief message at the bottom of the screen. */
export function notify(text: string, ms = 3000): void {
  const el = $('notice');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (el.hidden = true), ms);
}

/** Trigger a browser download of `file`. */
export function downloadFile(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
