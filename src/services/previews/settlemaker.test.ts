// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import type { BurgContext } from "@/model/physical/burg-context";
import { buildBurgContext } from "@/model/physical/burg-context";
import original from "@/services/previews/fixtures/aujastaths.json";
import {
  buildSettlemakerUrl,
  encodeSettlemakerUrl,
  MAX_ENCODED_PAYLOAD_BYTES,
  SETTLEMAKER_BASE_URL,
  toSettlemakerInput
} from "@/services/previews/settlemaker";
import { burgWaterfront } from "@/services/previews/settlemaker-burg";
import { WaterSurveyIndex } from "@/services/previews/water-survey";

const ctx = (over: Partial<BurgContext> = {}): BurgContext =>
  ({
    burg: {
      i: 7,
      name: "Toprak",
      population: 13,
      seedKey: "1234560007",
      capital: false,
      port: true,
      citadel: false,
      walls: false,
      plaza: false,
      temple: false,
      shanty: false,
      culture: "Koryo"
    },
    window: { radiusKm: 12, cellCount: 40 },
    approaches: [],
    hydrology: {
      oceanBearingDeg: 200,
      harbourSize: "small",
      coastal: true,
      lakeside: false,
      rivers: [],
      waterFeatures: []
    },
    terrain: {
      elevationM: 144,
      windowMinM: 4,
      windowMaxM: 484,
      reliefM: 480,
      meanGradient: 0,
      setting: "plain"
    },
    climate: {
      temperatureC: 14,
      biome: "Temperate deciduous forest",
      biomeMix: [{ name: "Temperate deciduous forest", share: 1 }]
    },
    economy: {
      isMarketCentre: false,
      topGoods: [],
      treasuryBand: "modest"
    },
    ...over
  }) as BurgContext;

describe("toSettlemakerInput", () => {
  it("associates a river port with its intended river and excludes the ID from other water kinds", () => {
    expect(toSettlemakerInput(ctx(), { harbourWaterKind: "river", harbourRiverId: "653" })).toMatchObject({
      harbourWaterKind: "river",
      harbourRiverId: "653"
    });
    for (const harbourWaterKind of ["lake", "ocean", undefined] as const)
      expect(toSettlemakerInput(ctx(), { harbourWaterKind, harbourRiverId: "653" })).not.toHaveProperty(
        "harbourRiverId"
      );
    expect(
      toSettlemakerInput(ctx({ burg: { ...ctx().burg, port: false } }), {
        harbourWaterKind: "river",
        harbourRiverId: "653"
      })
    ).not.toHaveProperty("harbourRiverId");
  });

  it("always emits all seven booleans, including the false ones", () => {
    const input = toSettlemakerInput(ctx(), {});
    for (const key of ["port", "citadel", "walls", "plaza", "temple", "shanty", "capital"] as const) {
      expect(input).toHaveProperty(key);
      expect(typeof input[key]).toBe("boolean");
    }
    expect(input.port).toBe(true);
    expect(input.capital).toBe(false);
  });

  it("maps name, population and the declared-but-unread fields", () => {
    const input = toSettlemakerInput(ctx(), {});
    expect(input).toMatchObject({
      name: "Toprak",
      population: 13,
      oceanBearing: 200,
      harbourSize: "small",
      biome: "Temperate deciduous forest",
      elevation: 144,
      temperature: 14,
      culture: "Koryo"
    });
  });

  it("omits optional fields rather than sending null", () => {
    const bare = ctx({
      hydrology: { coastal: false, lakeside: false, rivers: [], waterFeatures: [] },
      climate: { temperatureC: 5, biome: "", biomeMix: [] },
      burg: { ...ctx().burg, culture: undefined }
    });
    const input = toSettlemakerInput(bare, {});
    expect("oceanBearing" in input).toBe(false);
    expect("harbourSize" in input).toBe(false);
    expect("biome" in input).toBe(false);
    expect("culture" in input).toBe(false);
    expect("urbanDensity" in input).toBe(false);
  });

  it("sends land approaches as roadBearings and drops sea, trade and air ones", () => {
    const input = toSettlemakerInput(
      ctx({
        approaches: [
          { routeId: 1, group: "roads", type: "royal", bearingDeg: 90, through: true },
          { routeId: 2, group: "searoutes", type: "sea route", bearingDeg: 180, through: false },
          { routeId: 3, group: "airroutes", bearingDeg: 270, through: false },
          { routeId: 4, group: "trails", type: "trail", bearingDeg: 0, through: false },
          { routeId: 5, group: "traderoutes", bearingDeg: 45, through: true }
        ]
      }),
      {}
    );
    // traderoutes are port-to-port sea lanes; drawing them as roads would send
    // approaches out into open water.
    expect(input.roadBearings).toEqual([
      { bearing_deg: 90, route_id: "1", kind: "royal", group: "roads", through: true },
      { bearing_deg: 0, route_id: "4", kind: "trail", group: "trails", through: false }
    ]);
  });

  it.each(["royal", "main", "market", "town", "local", "trail", "footpath"])(
    "preserves the %s road class separately from its group",
    type => {
      const group = type === "trail" || type === "footpath" ? "trails" : "roads";
      const input = toSettlemakerInput(
        ctx({ approaches: [{ routeId: 17, group, type, bearingDeg: 36, through: false }] }),
        {}
      );
      expect(input.roadBearings).toEqual([{ route_id: "17", bearing_deg: 36, kind: type, group, through: false }]);
    }
  );

  it("uses the group default when a route has no recognized class", () => {
    const input = toSettlemakerInput(
      ctx({
        approaches: [
          { routeId: 1, group: "roads", bearingDeg: 36, through: false },
          { routeId: 2, group: "trails", type: "custom path", bearingDeg: 209, through: false }
        ]
      }),
      {}
    );
    expect(input.roadBearings?.map(a => a.kind)).toEqual(["main", "trail"]);
  });

  it("keeps each measured side, shared IDs, coincident approaches and route character", async () => {
    const corridor = {
      sampledKm: 12,
      elevationDeltaM: -80,
      maxGradient: 0.1,
      relief: "descent" as const,
      followsRiver: true,
      biomes: [],
      minTempC: 8
    };
    const { link } = await buildSettlemakerUrl(
      ctx({
        approaches: [
          { routeId: 17, group: "roads", type: "royal", bearingDeg: 36, through: true, corridor },
          {
            routeId: 17,
            group: "roads",
            type: "royal",
            bearingDeg: 209,
            through: true,
            corridor: { ...corridor, relief: "ascent", followsRiver: false }
          },
          { routeId: 23, group: "trails", type: "footpath", bearingDeg: 36, through: false }
        ]
      }),
      {}
    );
    const { burg } = await decodeIParam(link);
    expect(burg.roadBearings).toEqual([
      {
        route_id: "17",
        bearing_deg: 36,
        kind: "royal",
        group: "roads",
        through: true,
        relief: "descent",
        followsRiver: true
      },
      {
        route_id: "17",
        bearing_deg: 209,
        kind: "royal",
        group: "roads",
        through: true,
        relief: "ascent",
        followsRiver: false
      },
      { route_id: "23", bearing_deg: 36, kind: "footpath", group: "trails", through: false }
    ]);
  });

  it("keeps water for non-ports but only requests harbour size for ports", () => {
    const input = toSettlemakerInput(ctx({ burg: { ...ctx().burg, port: false } }), {});
    expect(input.oceanBearing).toBe(200);
    expect(input.harbourSize).toBeUndefined();
    // The context has water summaries, not filled polygons in settlement-local units.
    expect(input.coastlineGeometry).toBeUndefined();
  });

  it("sends an empty roadBearings array for a genuinely routeless burg, never omits it", () => {
    const input = toSettlemakerInput(ctx({ approaches: [] }), {});
    expect(input.roadBearings).toEqual([]);
    expect("roadBearings" in input).toBe(true);
  });

  it("only sends trade for trade hubs", () => {
    expect(toSettlemakerInput(ctx(), { trade: true })).toHaveProperty("trade", true);
    expect(toSettlemakerInput(ctx(), { trade: false })).not.toHaveProperty("trade");
  });
});

async function decodeIParam(url: string) {
  const parsed = new URL(url);
  const encoded = new URLSearchParams(parsed.hash.slice(1)).get("i") ?? (parsed.searchParams.get("i") as string);
  const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const envelope = JSON.parse(await new Response(stream).text());
  if (envelope.geometryEncoding === "xy-tuples") {
    const point = ([x, y]: [number, number]) => ({ x, y });
    if (envelope.burg.coastlineGeometry)
      envelope.burg.coastlineGeometry = envelope.burg.coastlineGeometry.map((polygon: [number, number][]) =>
        polygon.map(point)
      );
    for (const river of envelope.burg.rivers ?? []) river.centreline = river.centreline.map(point);
  }
  return envelope;
}

describe("buildSettlemakerUrl", () => {
  it("preserves a modelled local river profile and the measured mouth coast in both links", async () => {
    const survey = new WaterSurveyIndex([{ id: 1, kind: "island", path: "M-10000,-10000H200V10000H-10000Z" }], {
      minX: -10000,
      minY: -10000,
      maxX: 10000,
      maxY: 10000
    }).survey({ burg: { x: 0, y: 0 }, metresPerMapUnit: 1, radiusM: 4000, oceanAt: () => 9 });
    const rivers = [
      {
        id: "7",
        centreline: [
          { x: -4100, y: 100 },
          { x: 0, y: 120 },
          { x: 4100, y: 100 }
        ],
        widthM: 30,
        widthsM: [20, 30, 40],
        widthSource: "fmg-local-width-model" as const,
        courseSource: "fmg-catmull-rom-0.1" as const,
        meander: false as const
      }
    ];
    const { link, preview } = await buildSettlemakerUrl(ctx({ burg: { ...ctx().burg, population: 16973 } }), {
      waterSurvey: { ...survey, rivers }
    });
    expect(preview).toBe(link);
    const { burg } = await decodeIParam(link);
    expect(burg.rivers).toEqual(rivers);
    expect(burg.coastlineGeometry).toEqual(survey.coastlineGeometry);
    expect(burg.waterContext.omittedRivers).toBeUndefined();
  });

  it.each([undefined, true, false])(
    "carries oversized river geometry after the farmland override %s",
    async farmland => {
      const centreline = Array.from({ length: 8000 }, (_, i) => ({ x: Math.sin(i) * 4000, y: Math.cos(i) * 4000 }));
      const { link, preview } = await buildSettlemakerUrl(ctx({ burg: { ...ctx().burg, population: 16973 } }), {
        farmland,
        waterSurvey: {
          waterContext: {
            version: 1,
            status: "measured",
            coordinateSpace: "burg-local-metres",
            surveyRadiusM: 4000,
            geometryErrorM: 0.5,
            bodies: []
          },
          coastlineGeometry: [],
          rivers: [
            {
              centreline,
              widthM: 20,
              widthsM: centreline.map(() => 20),
              widthSource: "fmg-local-width-model",
              meander: false
            }
          ]
        }
      });
      expect(link).toBe(preview);
      expect(new URL(link).search).toBe(farmland === undefined ? "" : `?farmland=${Number(farmland)}`);
      expect(new URL(link).hash.startsWith("#i=")).toBe(true);
      expect((await decodeIParam(link)).burg.rivers[0].centreline).toEqual(centreline);
    }
  );

  it("uses an authoritative empty survey without a second, direction-only coast", async () => {
    const { link, preview } = await buildSettlemakerUrl(ctx(), {
      baseUrl: "https://renderer.example/fmg",
      waterSurvey: {
        waterContext: {
          version: 1,
          status: "measured",
          coordinateSpace: "burg-local-metres",
          surveyRadiusM: 3000,
          geometryErrorM: 0.5,
          bodies: []
        },
        coastlineGeometry: []
      }
    });
    expect(new URL(link).origin).toBe("https://renderer.example");
    expect(preview).toBe(link);
    const { burg } = await decodeIParam(link);
    expect(burg).not.toHaveProperty("oceanBearing");
    expect(burg).toMatchObject({
      waterContext: { version: 1, status: "measured", bodies: [] },
      coastlineGeometry: []
    });
  });

  it.each([13, 16973])(
    "preserves unknown custom units for population %s without asserting empty water",
    async population => {
      const { link } = await buildSettlemakerUrl(ctx({ burg: { ...ctx().burg, population } }), {
        waterSurvey: {
          waterContext: { version: 1, status: "unknown-units", sourceUnit: "hexes" }
        }
      });
      const { burg } = await decodeIParam(link);
      expect(burg.waterContext).toEqual({ version: 1, status: "unknown-units", sourceUnit: "hexes" });
      expect(burg).not.toHaveProperty("coastlineGeometry");
    }
  );

  it.each([1000, 1001, 16973, 100000])(
    "round-trips actual surveyed water for population %s in both preview links",
    async population => {
      const radiusM = population > 1000 ? 4000 : 3000;
      const waterSurvey = new WaterSurveyIndex([{ id: 1, kind: "island", path: "M-10000,-10000H140V10000H-10000Z" }], {
        minX: -10000,
        minY: -10000,
        maxX: 10000,
        maxY: 10000
      }).survey({ burg: { x: 100, y: 20 }, metresPerMapUnit: 1, radiusM, oceanAt: () => 9 });
      const { link, preview } = await buildSettlemakerUrl(ctx({ burg: { ...ctx().burg, population } }), {
        baseUrl: "https://renderer.example/fmg",
        waterSurvey,
        harbourWaterKind: "ocean"
      });
      expect(preview).toBe(link);
      const external = await decodeIParam(link),
        embedded = await decodeIParam(preview);
      expect(embedded).toEqual(external);
      expect(external.burg).toMatchObject({
        population,
        port: true,
        harbourWaterKind: "ocean",
        waterContext: {
          status: "measured",
          surveyRadiusM: radiusM,
          bodies: [{ kind: "ocean", distanceM: 40, bearingDeg: 90 }]
        }
      });
      expect(external.burg.coastlineGeometry).toEqual(waterSurvey.coastlineGeometry);
      expect(new URL(link).searchParams.get("i")!.length).toBeLessThan(MAX_ENCODED_PAYLOAD_BYTES);
    }
  );

  it.each([13, 16973])(
    "carries oversized measured geometry for population %s in a fragment without dropping water state",
    async population => {
      const coastlineGeometry = [
        Array.from({ length: 8000 }, (_, i) => ({ x: Math.sin(i) * 3000, y: Math.cos(i) * 3000 }))
      ];
      const { link } = await buildSettlemakerUrl(ctx({ burg: { ...ctx().burg, population } }), {
        waterSurvey: {
          waterContext: {
            version: 1,
            status: "measured",
            coordinateSpace: "burg-local-metres",
            surveyRadiusM: 3000,
            geometryErrorM: 0.5,
            bodies: []
          },
          coastlineGeometry
        }
      });
      expect(new URL(link).search).toBe("");
      expect(new URL(link).hash.startsWith("#i=")).toBe(true);
      expect((await decodeIParam(link)).burg.coastlineGeometry).toEqual(coastlineGeometry);
    }
  );

  it("round-trips through the documented codec into a v1 envelope", async () => {
    const { link } = await buildSettlemakerUrl(ctx(), {});
    expect(link.startsWith(`${SETTLEMAKER_BASE_URL}?i=`)).toBe(true);

    const envelope = await decodeIParam(link);
    expect(envelope.v).toBe(1);
    expect(typeof envelope.seed).toBe("number");
    expect(envelope.burg.name).toBe("Toprak");
  });

  it("carries all seven booleans through the encode/decode cycle", async () => {
    const { link } = await buildSettlemakerUrl(ctx(), {});
    const { burg } = await decodeIParam(link);
    for (const key of ["port", "citadel", "walls", "plaza", "temple", "shanty", "capital"]) {
      expect(burg).toHaveProperty(key);
    }
  });

  it("derives a stable numeric seed from the burg seed key", async () => {
    const a = await decodeIParam((await buildSettlemakerUrl(ctx(), {})).link);
    const b = await decodeIParam((await buildSettlemakerUrl(ctx(), {})).link);
    expect(a.seed).toBe(b.seed);

    const other = ctx({ burg: { ...ctx().burg, seedKey: "1234560008" } });
    const c = await decodeIParam((await buildSettlemakerUrl(other, {})).link);
    expect(c.seed).not.toBe(a.seed);
  });

  it("uses the same URL for link and preview", async () => {
    const { link, preview } = await buildSettlemakerUrl(ctx(), {});
    expect(preview).toBe(link);
  });

  it("stays inside the payload budget for a heavily-connected burg", async () => {
    const approaches = Array.from({ length: 12 }, (_, i) => ({
      routeId: i,
      group: "roads" as const,
      type: "highway",
      bearingDeg: i * 30,
      through: true
    }));
    const { link } = await buildSettlemakerUrl(ctx({ approaches }), {});
    const encoded = new URL(link).searchParams.get("i") as string;
    expect(encoded.length).toBeLessThan(MAX_ENCODED_PAYLOAD_BYTES);
  });

  it("preserves the compressed contract when a payload exceeds the advisory budget", async () => {
    // Craft a burg with massive data that exceeds the 8KB budget even after compression:
    // - 5000+ approaches with high-entropy types to resist DEFLATE
    // - Large culture string with low compressibility
    // The noise is a deterministic index-derived hash, not Math.random(): a fixture that
    // varies run to run under a size threshold is a latent flake.
    const noise = (n: number) => {
      let x = (n * 2654435761) >>> 0;
      x ^= x >>> 15;
      x = Math.imul(x, 0x2c1b3c6d) >>> 0;
      x ^= x >>> 12;
      return x.toString(36);
    };
    const approaches = Array.from({ length: 5000 }, (_, i) => ({
      routeId: i,
      group: (["roads", "trails", "traderoutes"] as const)[i % 3],
      type: `${noise(i)}${i}${noise(i + 7919)}`,
      bearingDeg: (i * 71) % 360,
      through: i % 2 === 0
    }));
    const culture = Array.from({ length: 500 }, (_, i) => `${i}_${noise(i + 104729)}${noise(i + 15485863)}`).join("|");

    const { link } = await buildSettlemakerUrl(
      ctx({
        burg: { ...ctx().burg, culture },
        approaches
      }),
      { trade: true }
    );
    expect(new URLSearchParams(new URL(link).hash.slice(1)).get("i")!.length).toBeGreaterThan(
      MAX_ENCODED_PAYLOAD_BYTES
    );
    const { burg } = await decodeIParam(link);
    expect(burg.culture).toBe(culture);
    expect(burg.roadBearings).toHaveLength(approaches.filter(a => a.group !== "traderoutes").length);
    expect(burg.roadBearings[0].route_id).toBe("0");
  });

  it("fails explicitly if compression is unavailable instead of silently losing route data", async () => {
    const original = globalThis.CompressionStream;
    try {
      (globalThis as Record<string, unknown>).CompressionStream = undefined;
      await expect(buildSettlemakerUrl(ctx(), {})).rejects.toThrow();
    } finally {
      globalThis.CompressionStream = original;
    }
  });
});

describe("Settlemaker integration", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("rebuilds Aujastaths from its Fornrike approaches without importing the neighbouring river", async () => {
    const { burg, seed } = await decodeIParam(original.url);
    const source = {
      i: 179,
      name: "Aujastaths",
      population: 13.044,
      culture: 9,
      walls: 1,
      plaza: 1,
      temple: 1,
      cell: 0,
      x: 392.83,
      y: 608.64
    };
    // Fornrike route points with local cell indices and a simplified terrain window.
    const p = [
      [source.x, source.y],
      [391.41, 610.67],
      [392.41, 606.91],
      [394.24, 606.57],
      [395.6, 608.64]
    ];
    const points = p.map((xy, i) => [...xy, i]);
    vi.stubGlobal("options", {
      map: {
        seed: "307381238",
        biomes: [{ name: "Tropical rainforest" }],
        units: {
          distance: { unit: "mi", scale: 3 },
          height: { exponent: 2 },
          population: { scale: 1000, urbanization: { rate: 1, density: 10 } }
        }
      }
    });
    vi.stubGlobal("grid", { cells: { temp: [22] } });
    vi.stubGlobal("pack", {
      cells: {
        p,
        c: [[1, 2, 3, 4], [0], [0], [0], [0]],
        h: p.map(() => 23),
        r: [0, 0, 0, 0, 1712],
        g: p.map(() => 0),
        biome: p.map(() => 0),
        harbor: [],
        haven: [],
        f: [],
        routes: { 0: { 1: 275, 2: 275, 3: 1302 } }
      },
      features: [],
      cultures: { 9: { name: "Rohand" } },
      routes: [
        { i: 275, group: "roads", type: "market", points: [points[1], points[0], points[2]] },
        { i: 1302, group: "trails", type: "trail", points: [points[2], points[3], points[0]] }
      ]
    });
    const generate = () =>
      buildSettlemakerUrl(buildBurgContext(source), {
        waterfront: burgWaterfront(source),
        waterSurvey: {
          coastlineGeometry: [],
          waterContext: {
            version: 1,
            status: "measured",
            coordinateSpace: "burg-local-metres",
            surveyRadiusM: 8000,
            geometryErrorM: 0.5,
            bodies: []
          }
        }
      });
    const { link } = await generate();
    options.map.units.population.urbanization.density = 20;
    expect(await generate()).toEqual({ link, preview: link });
    delete burg.rivers;
    delete burg.waterfront;
    delete burg.urbanDensity;
    delete burg.waterContext.omittedRivers;
    expect(await decodeIParam(link)).toEqual({ v: 1, seed, geometryEncoding: "xy-tuples", burg });
    expect(toSettlemakerInput(buildBurgContext({ ...source, port: 17, capital: 2 }), {})).toMatchObject({
      port: true,
      capital: true
    });
  });

  it("preserves the full original Aujastaths survey and drops only retired density when re-encoding", async () => {
    const { burg, seed } = await decodeIParam(original.url);
    expect(burg).toMatchObject({
      name: "Aujastaths",
      population: 13044,
      culture: "Rohand",
      biome: "Tropical rainforest",
      temperature: 22,
      elevation: 25,
      urbanDensity: 10,
      walls: true,
      plaza: true,
      temple: true,
      waterfront: { riverId: "1712" },
      waterContext: { surveyRadiusM: 8000 }
    });
    expect(seed).toBe(1522852863);
    expect(burg.roadBearings).toMatchObject([
      { route_id: "1302", kind: "trail", through: false, bearing_deg: expect.closeTo(34.2611, 4) },
      { route_id: "275", kind: "market", through: true, bearing_deg: expect.closeTo(214.9731, 4) },
      { route_id: "275", kind: "market", through: true, bearing_deg: expect.closeTo(346.354, 4) }
    ]);
    expect(burg.rivers[0].centreline).toHaveLength(84);
    const { link, preview } = await encodeSettlemakerUrl(burg, seed);
    expect(preview).toBe(link);
    const { urbanDensity, ...expected } = burg;
    expect(urbanDensity).toBe(10);
    expect(await decodeIParam(link)).toEqual({ v: 1, geometryEncoding: "xy-tuples", seed, burg: expected });
  });

  it.each([
    ["Small village", 500, 42],
    ["Boundary", 1000, 42],
    ["Boundary", 1001, 42],
    ["Harbridge", 111400, 19],
    ["Large city", 114400, 42]
  ] as const)("leaves renderer defaults unset for %s (%i)", async (name, population, seed) => {
    const input = toSettlemakerInput(
      ctx({
        burg: { ...ctx().burg, name, population, port: false },
        hydrology: { coastal: false, lakeside: false, rivers: [], waterFeatures: [] }
      }),
      {}
    );
    if (name === "Harbridge")
      input.roadBearings = [{ bearing_deg: 45, group: "roads", route_id: "1", kind: "main", through: true }];
    const { link, preview } = await encodeSettlemakerUrl(input, seed);
    expect(link).toBe(preview);
    expect(link).toMatch(/^https:\/\/settlemaker\.com\/fmg\?i=[A-Za-z0-9_-]+$/);
    expect(await decodeIParam(link)).toEqual({ v: 1, seed, burg: input });
    for (const key of [
      "engine",
      "farmland",
      "theme",
      "colours",
      "geographyLocked",
      "planner",
      "detail",
      "urbanDensity",
      "centreOccupancy",
      "edgeOccupancy"
    ])
      expect(input).not.toHaveProperty(key);
    if (name !== "Harbridge") expect(input.roadBearings).toEqual([]);
  });

  it("keeps custom land approaches and excludes water crossings in custom groups", () => {
    const input = toSettlemakerInput(
      ctx({
        approaches: [
          { routeId: 0, group: "route-local", type: "footpath", bearingDeg: 25, through: false },
          { routeId: 7, group: "route-bridleway", bearingDeg: 60, through: false },
          { routeId: 8, group: "route-ferry", bearingDeg: 80, through: false, overWater: true }
        ]
      }),
      {}
    );
    expect(input.roadBearings).toEqual([
      { route_id: "0", group: "trails", kind: "footpath", bearing_deg: 25, through: false },
      { route_id: "7", group: "roads", kind: "main", bearing_deg: 60, through: false }
    ]);
  });

  it.each([false, true])("sets farmland only on explicit request (%s)", async farmland => {
    const { link, preview } = await buildSettlemakerUrl(ctx(), { farmland });
    expect(preview).toBe(link);
    expect(new URL(link).searchParams.get("farmland")).toBe(String(Number(farmland)));
    expect((await decodeIParam(link)).burg).not.toHaveProperty("farmland");
  });

  it("rejects invalid input before a browser can open a broken preview", async () => {
    const input = toSettlemakerInput(ctx(), {});
    await expect(encodeSettlemakerUrl({ ...input, name: " " }, 42)).rejects.toThrow(/name/);
    await expect(encodeSettlemakerUrl({ ...input, population: 0 }, 42)).rejects.toThrow(/population/);
    await expect(encodeSettlemakerUrl({ ...input, temperature: NaN }, 42)).rejects.toThrow(/temperature/);
  });
});
