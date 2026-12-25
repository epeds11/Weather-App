import { IEM, getJson } from '../net';
import { HOUR, MIN } from '../time';
import { floorTo } from './timeline';

const URL = `${IEM}/data/gis/images/4326/hrrr/refd_1080.json`;
const PATIENCE = 1200;

/** The run that should be finished by now. It takes the model and the server about two hours. */
export const expectedRun = (now: number): number => floorTo(now - 130 * MIN, HOUR);

let asked: { at: number; answer: Promise<number | null> } | null = null;
/** The newest finished forecast run, or null when the server does not say. The rain timing and the radar share one answer. */
function newestRun(): Promise<number | null> {
  if (asked && Date.now() - asked.at < MIN) return asked.answer;
  const answer = getJson<{ model_init_utc: string }>(URL, { cache: 'no-cache', timeout: 10_000 }).then((j) => Date.parse(j.model_init_utc) || null).catch(() => { asked = null; return null; });
  asked = { at: Date.now(), answer };
  return answer;
}

/** Waits only a moment for the newest run, because everything else waits for it. `late` still brings the answer when it was slow. */
export async function findRun(): Promise<{ run: number | null; late: Promise<number | null> }> {
  const late = newestRun();
  const run = await Promise.race([late, new Promise<null>((r) => setTimeout(() => r(null), PATIENCE))]);
  return { run, late };
}
