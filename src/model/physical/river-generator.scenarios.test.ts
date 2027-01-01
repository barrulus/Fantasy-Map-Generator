import { beforeAll, expect, it, vi } from "vitest";
import { Options } from "@/model/options/options-model";
import { updateClimate } from "@/model/physical/climate/update-climate";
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

it("leaves no land cell without a lower neighbor", async () => {
  await generateMap({ seed: "s5", template: "pangea", points: 10000 });
  const { h, b, c, f, i: cells } = pack.cells;
  const heights = Rivers.alterHeights();
  Rivers.resolveDepressions(heights);
  const level = (i: number) =>
    h[i] < 20 && pack.features[f[i]].type === "lake" ? pack.features[f[i]].height : heights[i];
  const isPit = (i: number) => h[i] >= 20 && !b[i] && c[i].every(n => level(n) >= heights[i]);
  expect(Array.from(cells).filter(isPit)).toEqual([]);
});

it("leaves no river its own ancestor when a new climate redraws the rivers", async () => {
  await generateMap({ seed: "climate-loops", template: "continents", points: 10000 });
  for (const equator of [5, 27, 0, 30, 15]) {
    options.map.climate.temperature = { equator, northPole: equator - 45, southPole: equator - 45 };
    updateClimate(); // a loop of parents overflows the stack
    for (const lake of pack.features.filter(feature => feature?.type === "lake"))
      for (const id of lake.inlets ?? []) {
        const river = pack.rivers.find(({ i }) => i === id)!;
        expect(river.cells.some(cell => pack.cells.f[cell] === lake.i)).toBe(true);
      }
  }
});

it.each(["outlet", "inlet"])(
  "keeps the inlets of a lake in the basin of its outlet when an %s is locked",
  async kind => {
    options = Options.getDefaultOptions();
    await generateMap({ seed: "d8", template: "continents", points: 10000 });
    const openLakes = () =>
      pack.features.filter(f => f?.type === "lake" && f.outlet && f.inlets?.some(i => i !== f.outlet));
    expect(openLakes().length).toBeGreaterThan(0);
    for (const { outlet, inlets } of openLakes())
      Rivers.setLocked(kind === "outlet" ? outlet! : inlets!.find(i => i !== outlet)!, true);

    Rivers.regenerate();

    const basinOf = (id: number) => pack.rivers.find(({ i }) => i === id)!.basin;
    expect(openLakes().length).toBeGreaterThan(0);
    for (const { outlet, inlets } of openLakes())
      for (const inlet of inlets!) expect(basinOf(inlet)).toBe(basinOf(outlet!));
  }
);
