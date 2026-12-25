import { h, svg } from './dom';
import { UI } from './icons';

let open: { el: HTMLElement; onClose?: () => void } | null = null;
let back: Element | null = null;
let closing = false;

function remove(): void {
  if (!open) return;
  const { el, onClose } = open;
  open = null;
  closing = false;
  el.classList.remove('in');
  setTimeout(() => el.remove(), 260);
  document.getElementById('app')?.removeAttribute('inert');
  if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
  onClose?.();
}
// The phone's Back button or gesture closes the sheet instead of leaving the app.
addEventListener('popstate', remove);
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });

/** Going back takes a moment, and a second tap in that time would go back twice and leave the app. */
export function closeSheet(): void { if (open && !closing) { closing = true; history.back(); } }

export function openSheet(title: string, body: Node[], onClose?: () => void): HTMLElement {
  const replacing = !!open;
  if (open) { open.el.remove(); open.onClose?.(); } else back = document.activeElement;
  const content = h('div', { cls: 'sheet-body' }, body);
  const close = h('button', { cls: 'icon-btn', 'aria-label': 'Close', onclick: closeSheet }, svg(UI.close));
  const panel = h('section', { cls: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('div', { cls: 'grab' }), h('header', { cls: 'sheet-head' }, h('h2', null, title), close), content);
  const el = h('div', { cls: 'sheet-wrap', onclick: (e: Event) => { if (e.target === el) closeSheet(); } }, panel);
  document.body.append(el);
  open = { el, onClose };
  closing = false;
  if (!replacing) history.pushState({ sheet: true }, '');
  document.getElementById('app')?.setAttribute('inert', '');
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
  close.focus({ preventScroll: true });

  // Swipe down on the header to dismiss.
  let y0 = 0, dy = 0, on = false;
  const drag = (e: PointerEvent) => { if (!on) return; dy = Math.max(0, e.clientY - y0); panel.style.transform = `translateY(${dy}px)`; };
  const end = () => { if (!on) return; on = false; panel.style.transition = ''; panel.style.transform = ''; if (dy > 90) closeSheet(); };
  for (const g of [panel.firstElementChild as HTMLElement, panel.children[1] as HTMLElement]) {
    g.addEventListener('pointerdown', (e) => { if ((e.target as Element).closest('button')) return; on = true; y0 = e.clientY; dy = 0; panel.style.transition = 'none'; g.setPointerCapture(e.pointerId); });
    g.addEventListener('pointermove', drag);
    g.addEventListener('pointerup', end);
    g.addEventListener('pointercancel', end);
  }
  return content;
}
