// Phones slide the keyboard over the page without telling the layout, which hides whatever is at the bottom.
// This keeps two sizes up to date for the styles: how far the visible part starts from the top, and how much is covered at the bottom.
const seen = window.visualViewport;
const root = document.documentElement;
const full = new Map<number, number>(); // tallest the screen has been at each width, for browsers that shrink the page instead

export function measure(inner: number, height: number, offset: number, tallest: number): { top: number; covered: number; keys: boolean } {
  const top = Math.max(0, Math.round(offset)), covered = Math.max(0, Math.round(inner - offset - height));
  return { top, covered, keys: tallest - height > 120 };
}

function fit(): void {
  if (!seen || seen.scale > 1.02) return; // zoomed in, so the visible part says nothing about the keyboard
  const tallest = Math.max(full.get(innerWidth) ?? 0, innerHeight);
  full.set(innerWidth, tallest);
  const m = measure(innerHeight, seen.height, seen.offsetTop, tallest);
  root.style.setProperty('--seen-top', `${m.keys ? m.top : 0}px`);
  root.style.setProperty('--covered', `${m.keys ? m.covered : 0}px`);
  root.classList.toggle('keys', m.keys);
}

export function watchKeyboard(): void {
  fit();
  seen?.addEventListener('resize', fit);
  seen?.addEventListener('scroll', fit);
}

/** Moves a search box to the top of the visible screen, so its results have all the room above the keyboard. */
export function keepInView(field: HTMLElement): void {
  const show = (): void => {
    if (!field.contains(document.activeElement)) return;
    field.closest('.sheet-wrap')?.classList.add('typing'); // stays until the sheet closes: shrinking it mid-tap would move the result being tapped
    field.closest('.sheet-body')?.scrollTo(0, 0);
    const page = field.closest('.welcome');
    if (page && root.classList.contains('keys')) page.scrollBy(0, field.getBoundingClientRect().top - (seen?.offsetTop ?? 0) - parseFloat(getComputedStyle(page.firstElementChild!).paddingTop) + 16);
  };
  field.addEventListener('focusin', show);
  field.addEventListener('input', show);
  const onKeys = (): void => { if (field.isConnected) show(); else if (seen) seen.removeEventListener('resize', onKeys); };
  field.addEventListener('focusin', () => seen?.addEventListener('resize', onKeys));
}
