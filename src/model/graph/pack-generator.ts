import type { Quadtree } from "d3";
import { polygonArea, quadtree } from "d3";
import { calculateVoronoi } from "@/model/graph/voronoi";
import type { Point } from "@/types/global";
import type { PackedGraph } from "@/types/packed-graph";
import { SEA_LEVEL } from "@/utils/height-utils";
import { rn } from "@/utils/number-utils";
import { findAllInQuadtree } from "@/utils/quadtree";

// The packed graph: a second Voronoi diagram built from the grid points that actually matter for the map

class PackModule {
  revision = 0; // bumped when burgs or cells change hands or people move, so sums read from them sum again
  private readonly quadtreeCache = new WeakMap<object, Quadtree<[number, number, number]>>();

  /** deep ocean points dropped and coastal cells split so packed graph has a higher resolution where needed */
  generate(): void {
    const { cells: gridCells, points, features, spacing, sampling, boundary } = grid;
    const newCells: { p: Point[]; g: number[]; h: number[] } = { p: [], g: [], h: [] };
    const splitDistance2 = (spacing * (sampling === "square" ? 1 : 0.9)) ** 2;
    const seenPoints = new Set<string>();

    const addNewPoint = (gridCellId: number, x: number, y: number, height: number) => {
      // Skip exactly-coincident points. Coastal midpoints are rounded to 1 decimal, so at high cell
      // density many land on identical coordinates. Delaunator drops such duplicates, leaving a cell with
      // no neighbour list while pack.cells.i stays dense, which crashes markupPack. Deduping here keeps
      // p/g/h aligned with the Voronoi cell indices.
      const key = `${x},${y}`;
      if (seenPoints.has(key)) return;
      seenPoints.add(key);

      newCells.p.push([x, y]);
      newCells.g.push(gridCellId);
      newCells.h.push(height);
    };

    for (const i of gridCells.i) {
      const height = gridCells.h[i];
      const type = gridCells.t[i];

      if (height < SEA_LEVEL && type !== -1 && type !== -2) continue; // exclude all deep ocean points
      if (type === -2 && (i % 4 === 0 || features[gridCells.f[i]].type === "lake")) continue; // exclude non-coastal lake points

      const [x, y] = points[i];
      addNewPoint(i, x, y, height);

      // add additional points for cells along coast
      if (type === 1 || type === -1) {
        if (gridCells.b[i]) continue; // not for near-border cells

        for (const e of gridCells.c[i]) {
          if (i > e) continue;
          if (gridCells.t[e] !== type) continue;

          const dist2 = (y - points[e][1]) ** 2 + (x - points[e][0]) ** 2;
          if (dist2 < splitDistance2) continue; // too close to each other

          const mx = rn((x + points[e][0]) / 2, 1);
          const my = rn((y + points[e][1]) / 2, 1);
          addNewPoint(i, mx, my, height);
        }
      }
    }

    const { cells, vertices } = calculateVoronoi(newCells.p, boundary);
    pack.vertices = vertices as PackedGraph["vertices"];
    pack.cells = cells as unknown as PackedGraph["cells"];
    pack.cells.p = newCells.p;
    pack.cells.g = Uint32Array.from(newCells.g) as unknown as number[]; // parent grid cell of every packed cell
    pack.cells.h = Uint8Array.from(newCells.h);
    // Float32: past ~2M cells a cell is under one square pixel, and an integer area rounds to 0,
    // which zeroes population and with it cultures and burgs
    pack.cells.area = new Float32Array(cells.i.length).map((_, cellId) =>
      Math.abs(polygonArea(this.getPolygon(cellId)))
    );
  }

  /** generate does clean pack graph so clear data where required */
  /** Burgs or cells changed hands, or people moved, without a new pack */
  markChanged(): void {
    this.revision++;
  }

  clear(): void {
    // At 500K cells with 100K burgs one map's live heap reaches ~1.5-2GB. Reassigning pack drops the
    // parent reference, but V8 keeps the typed-array buffers until the next major GC, so during a
    // regenerate the old and the new pack coexist and the second one hits the ~4GB tab limit (SIGILL).
    // Nulling the big arrays first lets the buffers go before peak allocation.
    if (pack?.cells)
      for (const key of Object.keys(pack.cells)) (pack.cells as unknown as Record<string, unknown>)[key] = null;
    if (pack?.vertices)
      for (const key of Object.keys(pack.vertices)) (pack.vertices as unknown as Record<string, unknown>)[key] = null;
    if (pack) {
      const collections = [
        "burgs",
        "states",
        "cultures",
        "religions",
        "provinces",
        "routes",
        "rivers",
        "markers",
        "zones",
        "features",
        "ice"
      ];
      for (const key of collections) (pack as unknown as Record<string, unknown>)[key] = null;
    }

    pack = {} as PackedGraph;
  }

  /** one quadtree per graph, rebuilt when the cell points are replaced */
  private getQuadtree(graph: PackedGraph) {
    if (!graph.cells?.p) throw new Error("Pack cells not found");

    let qTree = this.quadtreeCache.get(graph.cells.p);
    if (!qTree) {
      qTree = quadtree(graph.cells.p.map(([x, y], cellId) => [x, y, cellId]));
      this.quadtreeCache.set(graph.cells.p, qTree);
    }
    return qTree;
  }

  /** cell closest to the given coordinates, undefined if there is none within the radius */
  findCell(x: number, y: number, radius = Infinity, graph: PackedGraph = pack): number | undefined {
    if (!graph?.cells?.p) return undefined; // pointer events fire before generate() populates the graph
    return this.getQuadtree(graph).find(x, y, radius)?.[2];
  }

  /** The cell at a point inside the map, or a readable error */
  requireCell(x: unknown, y: unknown): number {
    const { width, height } = options.map.graph;
    const inside = (value: unknown, max: number): value is number =>
      typeof value === "number" && value >= 0 && value <= max;
    const cell = inside(x, width) && inside(y, height) ? this.findCell(x, y) : undefined;
    if (cell === undefined) throw new Error(`The point must be inside the map: x 0–${width}, y 0–${height}`);
    return cell;
  }

  /** cell indexes within the radius from the given coordinates */
  findAll(x: number, y: number, radius: number, graph: PackedGraph = pack): number[] {
    const found = findAllInQuadtree(x, y, radius, this.getQuadtree(graph));
    return found.map(point => point[2]);
  }

  /** cell polygon points, empty for an orphan cell that got no Voronoi vertices */
  getPolygon(cellId: number, graph: PackedGraph = pack): Point[] {
    const vertexIds = graph.cells.v[cellId];
    if (!vertexIds) return [];
    return vertexIds.map(vertexId => graph.vertices.p[vertexId]);
  }
}

export const Pack = new PackModule();
