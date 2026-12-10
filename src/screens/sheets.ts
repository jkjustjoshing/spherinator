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
  sheet.classList.add('show');
  menuCleanup = () => {
    cancel.removeEventListener('click', onCancel);
    sheet.removeEventListener('click', onBackdrop);
    sheet.classList.remove('show');
    menuCleanup = null;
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
