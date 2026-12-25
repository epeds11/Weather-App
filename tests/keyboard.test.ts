// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
vi.stubGlobal('window', { visualViewport: null });
vi.stubGlobal('document', { documentElement: {} });
const { measure } = await import('../src/keyboard');
describe('keyboard', () => {
  it('finds the covered part when the keyboard slides over the page', () => {
    expect(measure(740, 420, 0, 740)).toEqual({ top: 0, covered: 320, keys: true });
    expect(measure(740, 420, 200, 740)).toEqual({ top: 200, covered: 120, keys: true }); // the browser moved the view down
  });
  it('covers nothing when the page itself shrinks, or only a toolbar changes', () => {
    expect(measure(420, 420, 0, 740)).toEqual({ top: 0, covered: 0, keys: true });
    expect(measure(740, 690, 0, 740).keys).toBe(false);
  });
});
