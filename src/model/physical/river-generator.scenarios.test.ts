import { beforeAll, expect, it, vi } from "vitest";
import { Rivers } from "@/model/physical/river-generator";
import { generateMap } from "../real-map.testing";

beforeAll(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }));

it("drains a deep bowl without leaving interior depressions", async () => {
  await generateMap({ seed: "stalled-depressions", template: "pangea", points: 10000 });
  const { h, t, p, i: cells } = pack.cells;
  const [x, y] = p[Array.from(cells).reduce((a, b) => (t[b] > t[a] ? b : a))];
  for (const i of cells) {
    if (h[i] < 20) continue;
    const distance = Math.hypot(p[i][0] - x, p[i][1] - y);
    const inBowl = distance < 40; // a closed bowl whose pool grows each pass
    h[i] = inBowl ? 30 : 99;
    t[i] = inBowl ? Math.round(distance * 3) + 1 : 127; // outside altered heights reach 100
  }
  const heights = Rivers.alterHeights();
  const before = heights.slice();
  Rivers.resolveDepressions(heights);
  for (const cell of cells) {
    expect(Number.isFinite(heights[cell])).toBe(true);
    if (h[cell] < 20 || pack.cells.b[cell]) expect(heights[cell]).toBe(before[cell]);
    else {
      expect(heights[cell]).toBeGreaterThanOrEqual(before[cell]);
      expect(pack.cells.c[cell].some(neighbor => heights[neighbor] < heights[cell])).toBe(true);
    }
  }
});
