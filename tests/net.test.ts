import { afterEach, describe, expect, it, vi } from 'vitest';
import { IEM, askAnew, getJson, otherAddress, reach } from '../src/net';

const asked: string[] = [];
/** Stands in for the network. `down` lists the addresses that cannot be reached. */
function network(down: string[]): void {
  asked.length = 0;
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('fetch', (url: string) => {
    asked.push(new URL(url).host);
    return down.some((d) => url.startsWith(d)) ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(new Response('{"ok":1}'));
  });
}
afterEach(() => vi.unstubAllGlobals());

describe('Iowa State at two addresses', () => {
  it('asks only the new address while it works', async () => {
    network([]);
    expect(await getJson(`${IEM}/api/1/x.json`)).toEqual({ ok: 1 });
    expect(asked).toEqual(['iem.weather.im']);
  });
  it('turns to the other one when the first cannot be reached', async () => {
    network([IEM]);
    expect((await reach(`${IEM}/c/tile.png`, {})).ok).toBe(true);
    expect(asked).toEqual(['iem.weather.im', 'mesonet.agron.iastate.edu']);
  });
  it('reports the first problem when neither answers, and never sends other requests there', async () => {
    network(['https://']);
    await expect(reach(`${IEM}/c/tile.png`, {})).rejects.toThrow('Failed to fetch');
    asked.length = 0;
    await expect(reach('https://api.weather.gov/points/1,2', {})).rejects.toThrow();
    expect(asked).toEqual(['api.weather.gov']);
    expect(otherAddress('https://iem.weather.im.example.com/x')).toBeNull();
  });
  it('does not start again after being stopped', async () => {
    network([IEM]);
    await expect(reach(`${IEM}/c/tile.png`, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(asked).toHaveLength(1);
  });
  it('asks past a stored "not ready" answer', () => {
    expect(askAnew(`${IEM}/6/1/2.png`)).toMatch(/2\.png\?again=\d+$/);
    expect(askAnew(`${IEM}/refp.cgi?f=0060`)).toMatch(/f=0060&again=\d+$/);
  });
});
