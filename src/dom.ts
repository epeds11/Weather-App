type Child = Node | string | number | null | undefined | false;
type Props = Record<string, unknown>;

/** Builds an element. Text always goes in as text nodes, so remote data can never inject markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...kids: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'style') el.style.cssText = String(v);
    else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : String(v));
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

/** For our own hard-coded SVG strings only. Never pass remote data here. */
export function svg(markup: string, cls = ''): HTMLElement {
  const s = h('span', { cls: `ico ${cls}`, 'aria-hidden': 'true' });
  s.innerHTML = markup;
  return s;
}

export const clamp = (v: number, a: number, b: number): number => Math.min(b, Math.max(a, v));
