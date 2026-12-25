import { h, svg } from '../dom';
import { searchCities, type Match } from '../geocode';
import { UI } from '../icons';
import { keepInView } from '../keyboard';
import { closeSheet, openSheet } from '../sheet';
import { placeName, type City, type Store } from '../store';

const label = (c: City): string => `${c.name}, ${c.state}`;
const sub = (...parts: (string | undefined | false)[]) => { const s = parts.filter(Boolean).join('  •  '); return s ? h('small', null, s) : null; };

export function searchBox(store: Store, picked: () => void): HTMLElement {
  const input = h('input', { type: 'search', placeholder: 'City or zip code', 'aria-label': 'City or zip code', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search' });
  const list = h('div', { cls: 'results', role: 'status' });
  let timer = 0, seq = 0;
  const run = async (): Promise<void> => {
    const q = input.value.trim();
    const n = ++seq;
    if (q.length < 2) return list.replaceChildren();
    if (/^\d{1,4}$/.test(q)) return list.replaceChildren(h('p', { cls: 'fine' }, 'Keep typing. Zip codes have 5 digits.'));
    let hits: Match[];
    try { hits = await searchCities(q); } catch {
      if (n === seq) list.replaceChildren(h('p', { cls: 'fine' }, navigator.onLine ? 'Search is not responding. Try again in a moment.' : 'You are offline. Connect to search.'));
      return;
    }
    if (n !== seq) return;
    list.replaceChildren(...(hits.length ? hits.map((c) => h('button', {
      cls: 'result', onclick: () => {
        const { county: _, ...city } = c;
        store.add(city);
        input.value = ''; list.replaceChildren();
        picked();
      },
    }, svg(UI.pin), h('span', null, h('b', null, label(c)), sub(c.zip ? `Zip code ${c.zip}` : c.county)), h('em', null, store.cities.some((x) => x.id === c.id) ? 'Saved' : 'Add')))
      : [h('p', { cls: 'fine' }, /^\d/.test(q) ? `No US zip code "${q}".` : `No US city found for "${q}".`)]));
  };
  input.addEventListener('input', () => {
    // Clear old matches at once, so a tap can never add the answer to an earlier search.
    seq++;
    list.replaceChildren(...(input.value.trim().length < 2 ? [] : [h('p', { cls: 'fine' }, 'Searching…')]));
    clearTimeout(timer);
    timer = window.setTimeout(() => void run(), 280);
  });
  const field = h('label', { cls: 'field' }, svg(UI.search), input);
  keepInView(field);
  return h('div', { cls: 'search' }, field, list);
}

export function openCities(store: Store): void {
  const list = h('ul', { cls: 'city-list' });
  const draw = (): void => {
    list.replaceChildren(...store.cities.map((c, i) => {
      const grip = h('button', { cls: 'icon-btn grip', 'aria-label': `Move ${placeName(c)}. Use the up and down arrow keys, or drag.` }, svg(UI.grip));
      const isDef = c.id === store.defaultId;
      const li = h('li', { cls: c.id === store.active?.id ? 'active' : '' }, grip,
        h('button', { cls: 'city', onclick: () => { store.setActive(c.id); closeSheet(); } }, h('b', null, label(c)), sub(c.zip && `Zip code ${c.zip}`, isDef && 'Opens first')),
        h('button', { cls: `icon-btn star${isDef ? ' on' : ''}`, 'aria-label': `Make ${placeName(c)} the default`, 'aria-pressed': String(isDef), onclick: () => { store.setDefault(c.id); draw(); } }, svg(UI.star)),
        h('button', { cls: 'icon-btn', 'aria-label': `Remove ${placeName(c)}`, onclick: () => { store.remove(c.id); if (store.cities.length) draw(); else closeSheet(); } }, svg(UI.trash)));
      grip.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const to = i + d;
        if (!d || to < 0 || to >= store.cities.length) return;
        e.preventDefault(); store.move(i, to); draw();
        list.children[to]?.querySelector<HTMLElement>('.grip')?.focus();
      });
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        const y0 = e.clientY, step = li.offsetHeight + 8;
        let to = i;
        li.classList.add('lift');
        const move = (ev: PointerEvent) => {
          const dy = Math.max(-i * step, Math.min((store.cities.length - 1 - i) * step, ev.clientY - y0));
          li.style.transform = `translateY(${dy}px)`;
          to = i + Math.round(dy / step);
          [...list.children].forEach((el, n) => { if (el !== li) (el as HTMLElement).style.transform = n > i && n <= to ? `translateY(${-step}px)` : n < i && n >= to ? `translateY(${step}px)` : ''; });
        };
        const done = () => { grip.removeEventListener('pointermove', move); if (to !== i) store.move(i, to); draw(); };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', done, { once: true });
        grip.addEventListener('pointercancel', done, { once: true });
      });
      return li;
    }));
  };
  draw();
  openSheet('Your places', [searchBox(store, closeSheet), list,
    h('p', { cls: 'fine' }, 'For the closest forecast, search by zip code. Drag to reorder. The starred place opens first. Your list is stored only on this phone.')]);
}
