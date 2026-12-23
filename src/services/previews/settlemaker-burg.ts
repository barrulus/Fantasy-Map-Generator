import { polygonContains } from "d3";
import { buildBurgContext } from "@/model/physical/burg-context";
import type { Burg } from "@/model/political/burgs-generator";
import { surveyBurgWater } from "@/services/previews/burg-water-survey";
import type { AzgaarBurgInput } from "@/services/previews/settlemaker";
import { buildSettlemakerUrl, SETTLEMAKER_BASE_URL } from "@/services/previews/settlemaker";
import type { RiverSurvey, WaterSurvey } from "@/services/previews/water-context-types";

/** Override the supporting production renderer for local testing or another deployment. */
export const MEASURED_WATER_RENDERER =
  (import.meta.env.VITE_SETTLEMAKER_WATER_CONTEXT_URL as string | undefined) || SETTLEMAKER_BASE_URL;

export function isSettlemakerPreview(url: string): boolean {
  const endpoint = url.split(/[?#]/, 1)[0];
  return endpoint === SETTLEMAKER_BASE_URL || endpoint === MEASURED_WATER_RENDERER;
}

export function waterSurveyRadius(population: number, override?: number): number {
  const configured = import.meta.env.VITE_SETTLEMAKER_WATER_SURVEY_RADIUS_M as string | undefined;
  // Reserve coverage for waterfront alignment and development across both river banks.
  const cityRadius = Math.max(4000, Math.ceil((Math.sqrt(population * 240) + 1500) / 1000) * 1000);
  const radius = override ?? (configured ? Number(configured) : population > 1000 ? cityRadius * 2 : 6000);
  if (!Number.isFinite(radius) || radius < 3000)
    throw new Error("The measured water survey radius must be at least 3000 metres");
  return radius;
}

export function burgWaterfront(burg: Burg, survey?: WaterSurvey): AzgaarBurgInput["waterfront"] {
  const { cells, features } = pack;
  const ownRiver = cells.r[burg.cell];
  const riverId = (survey && parentAtCentre(burg.cell, survey)) ?? (ownRiver ? String(ownRiver) : undefined);
  const river = riverId ? { riverId } : undefined;
  if (!cells.harbor[burg.cell]) return river;

  const shoreFeatureId = cells.f[cells.haven[burg.cell]];
  const shoreKind = features[shoreFeatureId]?.type;
  if (shoreKind !== "ocean" && shoreKind !== "lake") return river;

  // A non-port needs shore alignment only if the measured shore actually covers its marker.
  if (!burg.port) {
    if (!survey || !("coastlineGeometry" in survey)) return river;
    const body = survey.waterContext.bodies.find(b => b.kind === shoreKind && b.featureId === String(shoreFeatureId));
    const covered = body?.polygonIndices?.some(index =>
      polygonContains(
        survey.coastlineGeometry[index].map(({ x, y }) => [x, y]),
        [0, 0]
      )
    );
    if (!covered) return river;
  }
  return { ...river, shoreKind, shoreFeatureId: String(shoreFeatureId) };
}

export function harbourWaterKind(burg: Burg): AzgaarBurgInput["harbourWaterKind"] {
  if (!burg.port) return undefined;
  const waterfront = burgWaterfront(burg);
  return waterfront?.shoreKind ?? (waterfront?.riverId ? "river" : undefined);
}

function coversCentre({ centreline, widthsM }: RiverSurvey): boolean {
  for (let i = 1; i < centreline.length; i++) {
    const a = centreline[i - 1],
      b = centreline[i];
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    if (!length2) continue;
    const t = Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / length2));
    const width = widthsM[i - 1] + (widthsM[i] - widthsM[i - 1]) * t;
    if (Math.hypot(a.x + dx * t, a.y + dy * t) < width / 2) return true;
  }
  return false;
}

// A confluence cell may be labelled with the tributary that ends there.
function parentAtCentre(cell: number, survey: WaterSurvey): string | undefined {
  const own = pack.cells.r[cell];
  if (!own || !("rivers" in survey) || !survey.rivers) return;
  const tributary = pack.rivers.find(river => river.i === own);
  if (!tributary?.parent || tributary.parent === own || tributary.cells.at(-1) !== cell) return;
  const parent = pack.rivers.find(river => river.i === tributary.parent);
  if (!parent) return;
  const junction = parent.cells.indexOf(cell);
  if (junction <= 0 || junction === parent.cells.length - 1) return;
  const id = String(parent.i);
  if (survey.rivers.some(river => river.id === id && coversCentre(river))) return id;
}

export async function createSettlemakerPreview(
  burg: Burg,
  surveyOptions: { surveyRadiusM?: number; farmland?: boolean } = {}
): Promise<{ link: string; preview: string }> {
  if (burg.flying) throw new Error("Settlemaker previews are unavailable for flying settlements.");
  const ctx = buildBurgContext(burg);
  const opts = {
    trade: burg.tradeRole === "hub",
    farmland: surveyOptions.farmland
  };
  if (ctx.burg.population < 1) return buildSettlemakerUrl(ctx, opts);
  const endpoint = new URL(MEASURED_WATER_RENDERER);
  if (
    endpoint.search ||
    endpoint.hash ||
    endpoint.pathname !== "/fmg" ||
    (endpoint.protocol !== "https:" &&
      !(endpoint.protocol === "http:" && ["localhost", "127.0.0.1"].includes(endpoint.hostname)))
  ) {
    throw new Error("The measured water preview renderer address is invalid");
  }
  const required = burgWaterfront(burg);
  const waterSurvey = surveyBurgWater(
    burg,
    ctx.hydrology.rivers.map(river => river.id),
    waterSurveyRadius(ctx.burg.population, surveyOptions.surveyRadiusM),
    required?.riverId,
    required?.shoreKind ? { kind: required.shoreKind, featureId: required.shoreFeatureId } : undefined
  );
  const waterfront = burgWaterfront(burg, waterSurvey);
  const waterKind = burg.port ? (waterfront?.shoreKind ?? (waterfront?.riverId ? "river" : undefined)) : undefined;
  return buildSettlemakerUrl(ctx, {
    ...opts,
    harbourWaterKind: waterKind,
    waterfront,
    ...(waterKind === "river" ? { harbourRiverId: waterfront!.riverId } : {}),
    baseUrl: endpoint.toString(),
    waterSurvey
  });
}
