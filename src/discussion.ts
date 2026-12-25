import type { Office } from './nws';
import { getJson } from './net';
import { readCache, writeCache, type City } from './store';

export interface Block { kind: 'p' | 'head' | 'item' | 'table' | 'issued'; text: string }
export interface Section { title: string; when: string; main: boolean; blocks: Block[] }
export interface Discussion { office: string; t: number; text: string }

// Offices name their sections differently. These are about everyday weather; the rest is for pilots, boaters and so on.
const MAIN = /KEY MESSAGE|CHANGED|SYNOPSIS|DISCUSSION|(NEAR|SHORT|MID|LONG|EXTENDED).*(TERM|FORECAST)|EXTENDED|UPDATE|OVERVIEW|TODAY|TONIGHT/;
const HEADER = /^\.(?=[A-Z])((?:(?!\n\s*\n)[\s\S]){2,160}?)(?:\.\.\.|(?=\n\s*\n))/gm;

/** Weather offices break their lines at a fixed width, sometimes inside a word such as "low-lying". This makes one line of them. */
export const joinLines = (s: string): string => s.replace(/([a-z])-\n\s*(?=(?!(?:and|or|to)\b)[a-z])/g, '$1-').replace(/\s*\n\s*/g, ' ');
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const quiet = (s: string): string => (s === s.toUpperCase() ? sentence(s).replace(/\b(\d\d)z\b/g, '$1Z').replace(/\b(mon|tues|wednes|thurs|fri|satur|sun)day\b/g, (d) => sentence(d)) : s);

function blocks(body: string, coded: boolean): Block[] {
  const out: Block[] = [];
  // A new paragraph starts at a blank line, a bullet, or, in the coded warnings list, any line that is not indented.
  for (const raw of body.split(coded ? /\n\s*\n|\n(?=\S)/ : /\n\s*\n|\n(?=\s*[-*•] )/)) {
    const lines = raw.split('\n').filter((l) => l.trim());
    if (!lines.length) continue;
    if (lines.length > 1 && lines.filter((l) => /\S {2,}\S.* {2,}\S/.test(l)).length >= lines.length / 2) {
      out.push({ kind: 'table', text: lines.map((l) => l.trimEnd()).join('\n') });
      continue;
    }
    const first = lines[0]!.trim();
    if (/^Issued at /i.test(first)) {
      out.push({ kind: 'issued', text: first.replace(/\b(\d{1,2})(\d\d) (AM|PM)\b/, '$1:$2 $3') });
      lines.shift();
      if (!lines.length) continue;
    }
    let text = flat(joinLines(lines.join('\n')));
    const head = /^\.\.\.(.+?)\.\.\.\s*/.exec(text);
    if (head) { out.push({ kind: 'head', text: quiet(head[1]!) }); text = text.slice(head[0].length); }
    if (!text) continue;
    const item = /^[-*•] +/.exec(text);
    out.push({ kind: item ? 'item' : 'p', text: item ? text.slice(item[0].length) : text });
  }
  return out;
}

/** Turns the plain-text bulletin, hard-wrapped for old teleprinters, into titled sections that flow on a phone. */
export function parseDiscussion(raw: string): Section[] {
  const [first = '', ...rest] = raw.replace(/\r/g, '').split(/^\$\$.*$/m);
  // What follows "$$" is normally just the forecasters' initials.
  const text = [first, ...rest.filter((s) => s.search(HEADER) >= 0)].join('\n').replace(/^&&\s*$/gm, '');
  const heads = [...text.matchAll(HEADER)];
  if (!heads.length) {
    const body = blocks(text.replace(/^[\s\S]*?Area Forecast Discussion[^\n]*\n/i, ''), false);
    return body.length ? [{ title: 'Discussion', when: '', main: true, blocks: body }] : [];
  }
  return heads.map((m, i) => {
    const name = flat(m[1]!);
    let body = text.slice(m.index + m[0].length, heads[i + 1]?.index);
    let [, title = name, when = ''] = /^(.+?)(?:\s+\/|\s*\()(.*?)[/)]?$/.exec(name) ?? [];
    const coded = /WATCHES|ADVISORIES/.test(name);
    if (coded) { title = 'Watches, warnings and advisories'; when = ''; }
    const lead = !when && /^\s*\/([^/\n]{4,80})\/\s*/.exec(body);
    if (lead) { when = lead[1]!; body = body.slice(lead[0].length); }
    return { title: quiet(title), when: quiet(when.trim()), main: !coded && MAIN.test(title.toUpperCase()), blocks: blocks(body, coded) };
  }).filter((s) => s.blocks.length);
}

export const savedDiscussion = (city: City): Discussion | null => readCache<Discussion>(`afd.${city.id}`);

export async function loadDiscussion(city: City, office: Office): Promise<Discussion> {
  const j = await getJson<{ issuanceTime: string; productText: string }>(`https://api.weather.gov/products/types/AFD/locations/${office.id}/latest`);
  const d: Discussion = { office: office.id, t: Date.parse(j.issuanceTime), text: j.productText };
  writeCache(`afd.${city.id}`, d);
  return d;
}
