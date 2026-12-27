import { falls, type Amount } from './amounts';
import { condition, wordForce, type Force } from './icons';

/** From light to moderate, and from moderate to heavy, in inches: over 12 hours, and the least that counts over a single hour. */
const RAIN = { light: [0.1, 0.02], heavy: [1, 0.25] }, SNOW = { light: [1, 0.1], heavy: [4, 1] };
const level = (inches: number, { light, heavy }: typeof RAIN, hours: number): Force => {
  const at = ([half, one]: number[]): number => Math.max(one!, (half! * hours) / 12);
  return inches >= at(heavy) ? 3 : inches < at(light) ? 1 : 2;
};

/** How hard it is forecast to rain or snow. The forecasters' own "light" or "heavy" comes first, then the forecast amounts. */
export function forceOf(p: { t: number; end: number; icon: string; text: string }, amounts: Amount[] = []): Force {
  const said = wordForce(p.text);
  if (said) return said;
  const parts = falls(amounts, p.t, p.end), hours = (p.end - p.t) / 36e5;
  if (!parts.length) return 2;
  const rain = parts.reduce((a, x) => a + x.rain, 0), snow = parts.reduce((a, x) => a + x.snow, 0);
  // Snowfall is only forecast in inches a few days out. Past that, an inch of water stands in for ten of snow.
  return condition(p.icon, p.text) === 'snow' ? level(snow + rain * 10, SNOW, hours) : Math.max(level(rain, RAIN, hours), level(snow, SNOW, hours)) as Force;
}
