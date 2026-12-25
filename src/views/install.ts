import { h, svg } from '../dom';
import { UI } from '../icons';

export type Platform = 'android' | 'iphone';
interface InstallEvent extends Event { prompt(): Promise<unknown> }
let prompt: InstallEvent | null = null;
const buttons = new Set<HTMLElement>();
/** The browser allows its install question once. */
function used(): void { prompt = null; for (const b of buttons) b.hidden = true; }
addEventListener('appinstalled', used);
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e as InstallEvent; for (const b of buttons) b.hidden = false; });

export const isInstalled = (): boolean =>
  matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || (navigator as { standalone?: boolean }).standalone === true;

export function installSteps(p: Platform): HTMLElement {
  const btn = h('button', { cls: 'btn wide', onclick: () => { const p = prompt; used(); void p?.prompt(); } }, 'Install app');
  btn.hidden = !prompt;
  buttons.add(btn);
  const steps = p === 'iphone'
    ? [['Open this page in Safari.'], ['Tap the Share button ', svg(UI.share, 'inline'), '. You may need to tap the ••• button first.'], ['Choose "Add to Home Screen", then "Add".'], ['Open the new icon and add your cities there.']]
    : [['Open this page in Chrome.'], ['Tap the ⋮ menu at the top right.'], ['Choose "Add to Home screen", then "Install".'], ['Open the new icon and add your cities.']];
  return h('section', { cls: 'install' }, h('h3', null, `Install on your ${p === 'iphone' ? 'iPhone' : 'Android phone'}`), h('ol', null, steps.map((s) => h('li', null, s))),
    p === 'android' ? btn : h('p', { cls: 'warn-text' }, 'Add your cities after installing. The Home Screen app keeps its own list, so cities you add in Safari will not carry over.'));
}
