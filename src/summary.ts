import type { Hourly, Period } from './nws';
import { DAY, HOUR, dayKey, hourLabel, hourOf } from './time';

const LIKELY = 50;
const POSSIBLE = 25;
/** Likely rain carries on until its chance falls below this. */
const LULL = 35;

/** The kind of weather in a run of wet hours. */
export function kind(block: Hourly[]): string {
  const text = block.map((p) => p.text.toLowerCase()).join('|');
  const snow = /snow|flurr|blizzard/.test(text);
  const rain = /rain|shower(?!s? ?snow)|drizzle/.test(text.replace(/snow showers?/g, 'snow'));
  if (/freezing (?!fog)|sleet|ice pellets|wintry/.test(text)) return 'Wintry mix';
  if (snow && rain) return 'Rain and snow';
  if (snow) return 'Snow';
  if (/thunder/.test(text)) return 'Thunderstorms';
  if (!rain && block.every((p) => p.temp <= 32)) return 'Snow';
  return 'Rain';
}

function when(t: number, now: number, tz: string): string {
  const k = dayKey(t, tz);
  if (k === dayKey(now, tz)) return hourLabel(t, tz);
  // 2 AM is still "tonight" to most people, so say so instead of "tomorrow".
  if (hourOf(t, tz) < 5 && hourOf(now, tz) >= 5) return `${hourLabel(t, tz)} tonight`;
  return `${hourLabel(t, tz)} tomorrow`;
}

/** One plain sentence about precipitation over the next 24 hours, from the hourly forecast. Empty when it will be dry. With clearNow, radar shows nothing falling yet. */
export function rainSummary(hourly: Hourly[], now: number, tz: string, clearNow = false): string {
  const hrs = hourly.filter((p) => p.end > now && p.t < now + DAY);
  if (hrs.length < 6) return '';
  const max = Math.max(...hrs.map((p) => p.pop));
  if (max < POSSIBLE) return '';
  const likely = max >= LIKELY;
  const min = likely ? LIKELY : POSSIBLE;
  const start = hrs.findIndex((p) => p.pop >= min);
  // It ends at the first hour that begins two dry hours in a row. A single dry hour, or a slightly lower chance, is just a lull.
  const dry = likely ? LULL : POSSIBLE;
  let end = start + 1;
  while (end < hrs.length && !(hrs[end]!.pop < dry && (hrs[end + 1]?.pop ?? 0) < dry)) end++;
  const block = hrs.slice(start, end);
  const what = `${kind(block)} ${likely ? 'likely' : 'possible'}`;
  const at = clearNow ? 'at times' : 'now', from = hrs[start]!.t;
  if (end >= hrs.length) return start === 0 ? `${what} ${at}${clearNow ? '' : ' and'} through the next 24 hours.` : `${what} around ${when(from, now, tz)}, continuing after that.`;
  const endT = hrs[end]!.t, brief = endT - from <= HOUR;
  // Another round later on is worth a mention, or it sounds as if the day is dry from here.
  const tomorrow = dayKey(now + DAY, tz), later = hourly.filter((p) => p.t > endT && p.t < now + 1.5 * DAY && dayKey(p.t, tz) <= tomorrow && p.pop >= POSSIBLE);
  const again = later.findIndex((p) => p.pop >= min), next = again < 0 ? '' : kind(later.slice(again));
  // "around 4 AM tomorrow, ending by 8 AM tomorrow" repeats itself.
  const times = [from, endT, ...(next ? [later[again]!.t] : [])].filter((_, i) => i !== 1 || !brief || start === 0).map((t) => when(t, now, tz));
  const said = times.map((t, i) => { const day = / (tomorrow|tonight)$/.exec(t)?.[0]; return day && times[i + 1]?.endsWith(day) ? t.slice(0, -day.length) : t; });
  const more = next ? `, then ${next === kind(block) ? 'more' : next.toLowerCase()} around ${said.pop()}` : '';
  if (start === 0) return `${what} ${at}, ending by ${said[1]}${more}.`;
  if (brief) return `${what} around ${said[0]}${more || ', but not for long'}.`;
  return `${what} around ${said[0]}, ending by ${said[1]}${more}.`;
}

/** Whole sentences from the start of a forecast, up to about two lines on a phone. */
export function firstWords(s: string, room = 90): string {
  const parts = s.match(/[^.]+(?:\.(?!\s|$)[^.]*)*\.?\s*/g) ?? [s];
  let out = '';
  for (const p of parts) { if (out && (out + p).trim().length > room) break; out += p; }
  return out.trim();
}

const WINDS = /^(?:[a-z ]+ )?wind (?:around )?\d+(?: to \d+)? mph(?:, with gusts as high as (\d+) mph)?$/i;
const WET = /rain|snow|shower|storm|sleet|drizzle|flurr|ice|freezing|wintry|precip/i;
const CHANCE = /\ban? (?:slight )?chance (?=of )/gi;

const PARTS: [RegExp, string][] = [[/three quarters(?: of an inch)?/g, '0.75'], [/(?:a )?half(?: of)?(?: an inch)?/g, '0.5'], [/(?:a )?quarter(?: of an inch)?/g, '0.25'], [/a tenth(?: of an inch)?/g, '0.1'], [/\b(?:one|an)(?: inch)?\b/g, '1'], [/ (?:inches|inch|of an inch)\b/g, '']];
/** "New rainfall amounts between a tenth and quarter of an inch possible" as "0.1 to 0.25 in of rain possible". Unfamiliar wording stays as it is. */
function amount(s: string): string {
  const m = /^New (rainfall|snow|sleet|ice) (?:amounts|accumulation)(?: of)? (.+) possible$/i.exec(s);
  if (!m) return s;
  const n = PARTS.reduce((a, [from, to]) => a.replace(from, to), m[2]!.toLowerCase()).replace(/^between (\S+) and (\S+)$/, '$1 to $2').replace(/^less than /, 'Under ').replace(/^around /, 'About ');
  return /^(?:Under |About )?[\d.]+(?: to [\d.]+)?$/.test(n) ? `${n} in of ${m[1]!.toLowerCase() === 'rainfall' ? 'rain' : `new ${m[1]!.toLowerCase()}`} possible` : s;
}

/** A forecast period without repeats. The office's text gives the high or low, the chance and the wind again, so each is said only once. */
export function brief(p: Pick<Period, 'detail' | 'text' | 'pop' | 'wind' | 'dir'>): { words: string; facts: string } {
  let gust = '', windToo = true;
  const kept = p.detail.trim().replace(/\.$/, '').split(/\.\s+/).flatMap((s) => {
    const w = WINDS.exec(s);
    if (w) { gust = w[1] ?? gust; return []; }
    if (/^chance of precipitation is/i.test(s)) return [];
    if (/\bwinds?\b.*\bmph\b/i.test(s)) windToo = false; // says more than the speed, such as a shift, so it stays
    const turn = /^(?:high near|low around) -?\d+, with temperatures (falling|rising) to around (-?\d+)(.*)$/i.exec(s);
    if (turn) return [`${turn[1]![0]!.toUpperCase()}${turn[1]!.slice(1)} to around ${turn[2]}°${turn[3]}`];
    const rest = s.replace(/,? with an? (?:steady )?(?:high near|low around|temperature around) -?\d+/i, '').replace(/^(?:high near|low around) -?\d+$/i, '').trim();
    return rest ? [amount(rest)] : [];
  });
  let words = kept.length ? `${kept.join('. ')}.` : p.text ? `${p.text}.` : '';
  let chance = p.pop >= 5 ? `${p.pop}% chance${WET.test(words) ? '' : ' of rain or snow'}` : '';
  // "A chance of rain" becomes "40% chance of rain", unless the number covers more than that one phrase.
  if (chance && (words.match(CHANCE) ?? []).length === 1 && !/\bthen\b|\blikely\b/i.test(words)) {
    words = words.replace(CHANCE, (_, at: number) => (/^$|\. $/.test(words.slice(0, at)) ? `${p.pop}% chance ` : `${/^(8|11$|18$)/.test(String(p.pop)) ? 'an' : 'a'} ${p.pop}% chance `));
    chance = '';
  }
  const top = Math.max(0, ...(p.wind.match(/\d+/g) ?? []).map(Number));
  const wind = !windToo || !p.wind ? '' : top <= 5 && !gust ? 'Light wind' : `Wind ${p.dir} ${p.wind}`.replace(/\s+/g, ' ') + (gust ? `, gusts to ${gust}` : '');
  return { words, facts: [chance, wind].filter(Boolean).join('  •  ') };
}
