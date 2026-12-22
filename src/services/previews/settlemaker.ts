import type { BurgContext, Corridor } from "@/model/physical/burg-context";
import { hashSeedToInt } from "@/model/physical/burg-context";
import type { RiverSurvey, WaterContext, WaterSurvey } from "@/services/previews/water-context-types";

type LandRouteClass = "royal" | "main" | "market" | "town" | "local" | "trail" | "footpath";

export interface SettlemakerRoadBearing {
  bearing_deg: number;
  route_id: string;
  kind: LandRouteClass;
  group: "roads" | "trails";
  through: boolean;
  relief?: Corridor["relief"];
  followsRiver?: boolean;
}

/** Mirrors AzgaarBurgInput in settlemaker's src/input/azgaar-input.ts (url-api.md §3). */
export interface AzgaarBurgInput {
  name: string;
  population: number;
  port: boolean;
  citadel: boolean;
  walls: boolean;
  plaza: boolean;
  temple: boolean;
  shanty: boolean;
  capital: boolean;
  culture?: string;
  elevation?: number;
  temperature?: number;
  roadBearings: SettlemakerRoadBearing[];
  oceanBearing?: number;
  harbourSize?: "large" | "small";
  harbourWaterKind?: "ocean" | "lake" | "river";
  harbourRiverId?: string;
  waterfront?: { riverId?: string; shoreKind?: "ocean" | "lake"; shoreFeatureId?: string };
  coastlineGeometry?: Array<Array<{ x: number; y: number }>>;
  rivers?: RiverSurvey[];
  waterContext?: WaterContext;
  biome?: string;
  trade?: boolean;
}

/**
 * routes-generator emits exactly settlemaker's RouteType vocabulary, so a route's type is its
 * settlemaker class verbatim. Legacy "road"/"foot" are deliberately not used: they take a
 * different path through the engine than the seven classes, which made the two tiers disagree.
 */
const ROUTE_CLASSES = new Set(["royal", "main", "market", "town", "local", "trail", "footpath"]);

const NON_LAND_GROUPS = new Set(["searoutes", "airroutes", "traderoutes"]);

export function toSettlemakerInput(
  ctx: BurgContext,
  opts: {
    trade?: boolean;
    harbourWaterKind?: AzgaarBurgInput["harbourWaterKind"];
    harbourRiverId?: string;
    waterfront?: AzgaarBurgInput["waterfront"];
  }
): AzgaarBurgInput {
  const { burg, hydrology, terrain, climate } = ctx;

  const input: AzgaarBurgInput = {
    name: burg.name,
    population: burg.population,
    // All seven are always present: settlemaker's decoder validates only name and
    // population, so an omitted boolean silently becomes false.
    port: burg.port,
    citadel: burg.citadel,
    walls: burg.walls,
    plaza: burg.plaza,
    temple: burg.temple,
    shanty: burg.shanty,
    capital: burg.capital,
    // [] means "genuinely no roads"; omitting would make settlemaker invent gates.
    roadBearings: ctx.approaches.flatMap(a => {
      const custom = a.group !== "roads" && a.group !== "trails";
      if (NON_LAND_GROUPS.has(a.group) || (custom && a.overWater)) return [];
      const trail = a.group === "trails" || (custom && (a.type === "trail" || a.type === "footpath"));
      const fallback = trail ? "trail" : "main";
      return [
        {
          bearing_deg: a.bearingDeg,
          route_id: String(a.routeId),
          kind: a.type && ROUTE_CLASSES.has(a.type) ? (a.type as LandRouteClass) : fallback,
          group: trail ? "trails" : "roads",
          through: a.through,
          ...(a.corridor && { relief: a.corridor.relief, followsRiver: a.corridor.followsRiver })
        }
      ];
    })
  };

  if (hydrology.oceanBearingDeg !== undefined) input.oceanBearing = hydrology.oceanBearingDeg;
  if (burg.port && hydrology.harbourSize) input.harbourSize = hydrology.harbourSize;
  if (burg.port && opts.harbourWaterKind) input.harbourWaterKind = opts.harbourWaterKind;
  if (burg.port && opts.harbourWaterKind === "river" && opts.harbourRiverId) input.harbourRiverId = opts.harbourRiverId;
  if (opts.waterfront) input.waterfront = opts.waterfront;
  if (climate.biome) input.biome = climate.biome;
  if (burg.culture) input.culture = burg.culture;
  input.elevation = terrain.elevationM;
  input.temperature = climate.temperatureC;
  if (opts.trade) input.trade = true;

  return input;
}

export const SETTLEMAKER_BASE_URL = "https://settlemaker.com/fmg";
export const URL_PAYLOAD_VERSION = 1;
/** Larger payloads use a fragment, which is not sent through HTTP proxies. */
export const MAX_ENCODED_PAYLOAD_BYTES = 8192;

/** JSON → UTF-8 → deflate-raw → base64url, per url-api.md §3. */
async function encodeJsonParam(value: unknown): Promise<string> {
  if (typeof CompressionStream === "undefined")
    throw new Error("Settlemaker previews require browser compression support");
  const json = JSON.stringify(value, (key, field: unknown) => {
    if (key === "urbanDensity") return undefined; // Older imported payloads can still carry it.
    if (typeof field === "number" && !Number.isFinite(field))
      throw new Error(`Invalid number in Settlemaker input (${key})`);
    return field;
  });
  const bytes = new TextEncoder().encode(json);
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const packed = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (const b of packed) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function buildSettlemakerUrl(
  ctx: BurgContext,
  opts: {
    trade?: boolean;
    harbourWaterKind?: AzgaarBurgInput["harbourWaterKind"];
    harbourRiverId?: string;
    waterfront?: AzgaarBurgInput["waterfront"];
    waterSurvey?: WaterSurvey;
    baseUrl?: string;
    farmland?: boolean;
  }
): Promise<{ link: string; preview: string }> {
  const input = toSettlemakerInput(ctx, opts);
  if (opts.waterSurvey) {
    Object.assign(input, opts.waterSurvey);
    if (input.waterContext?.status === "measured") delete input.oceanBearing;
  }
  return encodeSettlemakerUrl(input, hashSeedToInt(ctx.burg.seedKey), opts);
}

export async function encodeSettlemakerUrl(
  input: AzgaarBurgInput,
  seed: number,
  { baseUrl = SETTLEMAKER_BASE_URL, farmland }: { baseUrl?: string; farmland?: boolean } = {}
): Promise<{ link: string; preview: string }> {
  if (!input.name?.trim()) throw new Error("Settlemaker requires a settlement name");
  if (!Number.isSafeInteger(input.population) || input.population < 1)
    throw new Error("Settlemaker requires a positive whole population");

  const compact = Boolean(input.coastlineGeometry || input.rivers);
  const burg = compact
    ? {
        ...input,
        ...(input.coastlineGeometry && {
          coastlineGeometry: input.coastlineGeometry.map(polygon => polygon.map(({ x, y }) => [x, y]))
        }),
        ...(input.rivers && {
          rivers: input.rivers.map(river => ({
            ...river,
            centreline: river.centreline.map(({ x, y }) => [x, y])
          }))
        })
      }
    : input;
  const encoded = await encodeJsonParam({
    v: URL_PAYLOAD_VERSION,
    ...(compact && { geometryEncoding: "xy-tuples" }),
    burg,
    seed
  });
  const url = new URL(baseUrl);
  if (encoded.length > MAX_ENCODED_PAYLOAD_BYTES) url.hash = `i=${encoded}`;
  else url.searchParams.set("i", encoded);
  if (farmland !== undefined) url.searchParams.set("farmland", farmland ? "1" : "0");
  const link = url.href;
  return { link, preview: link };
}
