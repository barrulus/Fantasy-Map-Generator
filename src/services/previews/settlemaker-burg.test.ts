// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Burg } from "@/model/political/burgs-generator";
import type { WaterSurvey } from "@/services/previews/water-context-types";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  survey: vi.fn(),
  url: vi.fn(async (_ctx: unknown, _opts: unknown) => ({ link: "preview", preview: "preview" }))
}));
vi.mock("@/model/physical/burg-context", () => ({ buildBurgContext: mocks.context }));
vi.mock("@/services/previews/burg-water-survey", () => ({ surveyBurgWater: mocks.survey }));
vi.mock("@/services/previews/settlemaker", () => ({
  buildSettlemakerUrl: mocks.url,
  SETTLEMAKER_BASE_URL: "https://settlemaker.com/fmg"
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

async function preview(population: number, endpoint?: string, surveyRadiusM?: number) {
  vi.resetModules();
  vi.stubEnv("VITE_SETTLEMAKER_WATER_CONTEXT_URL", endpoint);
  vi.stubGlobal("options", { map: { units: { population: { urbanization: { density: 8 } } } } });
  vi.stubGlobal("pack", { cells: { haven: [], harbor: [], f: [], r: [] }, features: [] });
  mocks.context.mockReturnValue({ burg: { population }, hydrology: { rivers: [] } });
  mocks.survey.mockReturnValue({ waterContext: { version: 1, status: "unknown-units", sourceUnit: "hex" } });
  const { createSettlemakerPreview } = await import("@/services/previews/settlemaker-burg");
  return createSettlemakerPreview({ i: 1, x: 10, y: 20, tradeRole: "hub" } as Burg, { surveyRadiusM });
}

describe("measured-water rollout", () => {
  it("recognises the production and configured camera endpoints without matching unrelated URLs", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_SETTLEMAKER_WATER_CONTEXT_URL", "http://127.0.0.1:5279/fmg");
    const { isSettlemakerPreview } = await import("@/services/previews/settlemaker-burg");
    expect(isSettlemakerPreview("http://127.0.0.1:5279/fmg#i=abc")).toBe(true);
    expect(isSettlemakerPreview("https://settlemaker.com/fmg?i=abc")).toBe(true);
    expect(isSettlemakerPreview("https://settlemaker.com/fmg-other?i=abc")).toBe(false);
    expect(isSettlemakerPreview("https://example.org/?url=https://settlemaker.com/fmg")).toBe(false);
  });

  it("declines flying settlements before inspecting the terrain underneath", async () => {
    const { createSettlemakerPreview } = await import("@/services/previews/settlemaker-burg");
    await expect(createSettlemakerPreview({ flying: 1 } as Burg)).rejects.toThrow("unavailable for flying");
    expect(mocks.context).not.toHaveBeenCalled();
    expect(mocks.survey).not.toHaveBeenCalled();
    expect(mocks.url).not.toHaveBeenCalled();
  });

  it.each([
    [10, 6000],
    [1000, 6000],
    [16973, 8000],
    [173976, 16000]
  ])("exports measured water by default for population %s", async (population, radius) => {
    await preview(population);
    expect(mocks.survey).toHaveBeenCalledWith(expect.anything(), [], radius, undefined, undefined);
    const options = mocks.url.mock.calls[0][1];
    expect(options).not.toHaveProperty("urbanDensity");
    expect(options).toMatchObject({
      trade: true,
      baseUrl: "https://settlemaker.com/fmg",
      waterSurvey: { waterContext: { version: 1 } }
    });
  });

  it("uses measured production water when the endpoint override is empty", async () => {
    await preview(173976, "");
    expect(mocks.survey).toHaveBeenCalledOnce();
    expect(mocks.url.mock.calls[0][1]).toHaveProperty("baseUrl", "https://settlemaker.com/fmg");
  });

  it("enables the versioned survey through the configured renderer for population 1000", async () => {
    await preview(1000, "https://water.example/fmg");
    expect(mocks.survey).toHaveBeenCalledOnce();
    expect(mocks.url.mock.calls[0][1]).toMatchObject({
      baseUrl: "https://water.example/fmg",
      waterSurvey: { waterContext: { version: 1 } }
    });
  });

  it.each([
    [1001, 8000],
    [16973, 8000],
    [100000, 14000],
    [500000, 26000]
  ])("surveys cities of population %s through the configured renderer", async (population, radius) => {
    const result = await preview(population, "https://water.example/fmg");
    expect(mocks.survey).toHaveBeenCalledWith(
      expect.objectContaining({ x: 10, y: 20 }),
      [],
      radius,
      undefined,
      undefined
    );
    expect(mocks.url.mock.calls[0][1]).toHaveProperty("baseUrl", "https://water.example/fmg");
    expect(result.link).toBe(result.preview);
  });

  it("accepts an explicit survey radius when the renderer requests more coverage", async () => {
    await preview(16973, "https://water.example/fmg", 7000);
    expect(mocks.survey).toHaveBeenCalledWith(expect.anything(), [], 7000, undefined, undefined);
  });

  it("accepts a deployment survey radius without changing the endpoint", async () => {
    vi.stubEnv("VITE_SETTLEMAKER_WATER_SURVEY_RADIUS_M", "6000");
    await preview(16973, "https://water.example/fmg");
    expect(mocks.survey).toHaveBeenCalledWith(expect.anything(), [], 6000, undefined, undefined);
  });

  it.each([0, 2999, NaN, Infinity])("rejects invalid radius %s without falling back", async radius => {
    await expect(preview(16973, "https://water.example/fmg", radius)).rejects.toThrow("at least 3000");
    expect(mocks.survey).not.toHaveBeenCalled();
    expect(mocks.url).not.toHaveBeenCalled();
  });

  it("propagates survey failure without encoding a bearing-only city", async () => {
    mocks.survey.mockImplementationOnce(() => {
      throw new Error("Measured water survey extends beyond this map's known geography");
    });
    await expect(preview(16973, "https://water.example/fmg")).rejects.toThrow("known geography");
    expect(mocks.url).not.toHaveBeenCalled();
  });

  it("rejects the human builder endpoint before surveying", async () => {
    await expect(preview(10, "https://water.example/")).rejects.toThrow("address is invalid");
    expect(mocks.survey).not.toHaveBeenCalled();
  });
});

describe("harbour water body", () => {
  it.each(["river", "lake", "ocean"] as const)("exports the intended river ID only for a %s port", async kind => {
    await preview(9987);
    vi.stubGlobal("pack", {
      cells: { haven: [1], harbor: [kind === "river" ? 0 : 1], f: [0, 2], r: [653] },
      features: [{}, { type: "ocean" }, { type: kind }]
    });
    const { createSettlemakerPreview } = await import("@/services/previews/settlemaker-burg");
    await createSettlemakerPreview({ i: 403, cell: 0, port: 223, x: 396.98, y: 511.28 } as Burg);
    const opts = mocks.url.mock.calls.at(-1)![1];
    expect(opts).toHaveProperty("harbourWaterKind", kind);
    if (kind === "river") expect(opts).toHaveProperty("harbourRiverId", "653");
    else expect(opts).not.toHaveProperty("harbourRiverId");
  });

  it.each(["ocean", "lake"])("uses the port's adjacent %s despite an unrelated drain feature", async type => {
    vi.stubGlobal("pack", {
      cells: { haven: [1], harbor: [1], f: [0, 2], r: [0] },
      features: [{}, { type: "ocean" }, { type }]
    });
    const { harbourWaterKind } = await import("@/services/previews/settlemaker-burg");
    expect(harbourWaterKind({ cell: 0, port: 1 } as Burg)).toBe(type);
  });

  it("identifies an inland river port even when its drain feature is ocean", async () => {
    vi.stubGlobal("pack", { cells: { haven: [0], harbor: [0], f: [1], r: [7] }, features: [{}, { type: "ocean" }] });
    const { harbourWaterKind } = await import("@/services/previews/settlemaker-burg");
    expect(harbourWaterKind({ cell: 0, port: 1 } as Burg)).toBe("river");
    expect(harbourWaterKind({ cell: 0, port: 0 } as Burg)).toBeUndefined();
  });
});

describe("settlement water relations", () => {
  it.each([
    ["parent covers the centre", [1, 0, 2], 4, "529"],
    ["parent misses the centre", [1, 0, 2], 6, "207"],
    ["both channels end here", [1, 0], 0, "207"],
    ["parent crosses a different cell", [1, 3, 2], 0, "207"]
  ] as const)("selects the confluence waterfront when %s", async (_, cells, offset, expected) => {
    await preview(80);
    vi.stubGlobal("pack", {
      cells: { r: [207], harbor: [], haven: [], f: [] },
      rivers: [
        { i: 207, parent: 529, cells: [4, 0] },
        { i: 529, cells }
      ]
    });
    const channel = (id: string, y: number) => ({
      id,
      centreline: [
        { x: -10, y },
        { x: 10, y }
      ],
      widthsM: [2, 18],
      widthM: 10
    });
    const survey = {
      waterContext: { status: "measured" },
      rivers: [channel("207", 900), channel("605", 0), channel("529", offset)]
    };
    const original = structuredClone(survey);
    mocks.survey.mockReturnValueOnce(survey);
    const { createSettlemakerPreview } = await import("@/services/previews/settlemaker-burg");
    await createSettlemakerPreview({ cell: 0, port: 1, x: 0, y: 0 } as Burg);
    expect(mocks.url.mock.calls.at(-1)![1]).toMatchObject({
      waterfront: { riverId: expected },
      harbourRiverId: expected,
      waterSurvey: original
    });
    expect(pack.cells.r[0]).toBe(207);
  });

  it.each(["lake", "ocean"])("selects the river and %s independently", async type => {
    vi.stubGlobal("pack", {
      cells: {
        haven: [1],
        harbor: [1],
        f: [0, 2],
        r: [0, 0, 9],
        c: [[1, 2]],
        p: [
          [0, 0],
          [1, 0],
          [0, 1]
        ]
      },
      features: [{}, {}, { type }]
    });
    const { burgWaterfront } = await import("@/services/previews/settlemaker-burg");
    const burg = { cell: 0, port: 0, x: 0, y: 0 } as Burg;
    const port = { ...burg, port: 2 };
    const shore = { shoreKind: type, shoreFeatureId: "2" };
    expect(burgWaterfront(burg)).toBeUndefined();
    expect(burgWaterfront(port)).toEqual(shore);
    pack.cells.r[0] = 7;
    expect(burgWaterfront(burg)).toEqual({ riverId: "7" });
    expect(burgWaterfront(port)).toEqual({ riverId: "7", ...shore });
  });

  it("keeps West Sealend's coast and neighbouring river in the ordinary survey", async () => {
    await preview(38);
    vi.stubGlobal("pack", {
      cells: {
        haven: [1],
        harbor: [1],
        f: [0, 1],
        r: [0, 0, 2896],
        c: [[1, 2]],
        p: [
          [0, 0],
          [0, 2],
          [4, 0]
        ]
      },
      features: [{}, { type: "ocean" }]
    });
    const survey = {
      waterContext: {
        status: "measured",
        bodies: [{ kind: "ocean", featureId: "1", distanceM: 1945, polygonIndices: [0] }]
      },
      coastlineGeometry: [
        [
          { x: -6000, y: 1945 },
          { x: 6000, y: 1945 },
          { x: 0, y: 6000 }
        ]
      ],
      rivers: [
        {
          id: "2896",
          centreline: [
            { x: 3626, y: -6000 },
            { x: 3626, y: 6000 }
          ]
        }
      ]
    };
    const original = structuredClone(survey);
    mocks.survey.mockReturnValueOnce(survey);
    const { createSettlemakerPreview } = await import("@/services/previews/settlemaker-burg");
    await createSettlemakerPreview({ i: 4050, name: "West Sealend", cell: 0, x: 0, y: 0 });
    expect(mocks.survey).toHaveBeenLastCalledWith(expect.anything(), [], 6000, undefined, undefined);
    const input = mocks.url.mock.calls.at(-1)![1];
    expect(input).toMatchObject({ waterSurvey: original, waterfront: undefined, harbourWaterKind: undefined });
  });

  it("allows alignment only for the measured shore covering a non-port marker", async () => {
    vi.stubGlobal("pack", {
      cells: { haven: [1], harbor: [1], f: [0, 1], r: [0] },
      features: [{}, { type: "ocean" }]
    });
    const { burgWaterfront } = await import("@/services/previews/settlemaker-burg");
    const burg = { cell: 0, x: 1, y: 2, i: 3809 };
    const survey = {
      waterContext: {
        status: "measured",
        version: 1,
        coordinateSpace: "burg-local-metres",
        surveyRadiusM: 6000,
        geometryErrorM: 0.5,
        bodies: [{ kind: "ocean", featureId: "1", distanceM: 386, bearingDeg: 0, polygonIndices: [0] }]
      },
      coastlineGeometry: [
        [
          { x: -2000, y: -386 },
          { x: 2000, y: -386 },
          { x: 0, y: 1500 }
        ]
      ]
    } satisfies WaterSurvey;
    expect(burgWaterfront(burg, survey)).toEqual({ shoreKind: "ocean", shoreFeatureId: "1" });
    survey.waterContext.bodies[0].featureId = "2";
    expect(burgWaterfront(burg, survey)).toBeUndefined();
  });

  it("passes a coastal port's original river to the survey even beyond ordinary coverage", async () => {
    await preview(237946);
    vi.stubGlobal("pack", {
      cells: { haven: [1], harbor: [1], f: [0, 2], r: [49], c: [[]] },
      features: [{}, {}, { type: "ocean" }]
    });
    const { createSettlemakerPreview } = await import("@/services/previews/settlemaker-burg");
    await createSettlemakerPreview({ i: 1, cell: 0, port: 1, x: 481.83, y: 230.61 } as Burg);
    expect(mocks.survey).toHaveBeenLastCalledWith(expect.anything(), [], 20000, "49", {
      kind: "ocean",
      featureId: "2"
    });
    expect(mocks.url.mock.calls.at(-1)![1]).toMatchObject({
      waterfront: { riverId: "49", shoreKind: "ocean", shoreFeatureId: "2" }
    });
  });
});
