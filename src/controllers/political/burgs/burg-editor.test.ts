// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/renderers/layers", async () => ({
  Layers: { ...(await import("@/renderers/layers.testing")).layerLookup, show: vi.fn() }
}));
vi.mock("@/ui/map/viewbox-events", () => ({ applyDefaultViewboxEvents: vi.fn() }));
vi.mock("@/controllers", () => ({ Controllers: {} }));
vi.mock("@/renderers/draw-emblems", () => ({ removeEmblem: vi.fn() }));
vi.mock("@/renderers/emblems/renderer", () => ({ EmblemRenderer: { trigger: vi.fn() } }));
vi.mock("@/ui/dialog/dialog-helpers", async importActual => {
  const { noteButton, nameEditButton } = await importActual<typeof import("@/ui/dialog/dialog-helpers")>();
  return { noteButton, nameEditButton };
});

import { Production } from "@/model/economy/production-generator";
import { Climate } from "@/model/physical/climate/climate";
import { Koppen } from "@/model/physical/climate/koppen";
import { BurgPreview, PREVIEW_GENERATORS, type Preview } from "@/model/political/burg-preview/burg-preview";
import { Dialog } from "@/ui/dialog/dialog";
import { BurgEditor } from "./burg-editor";

const show = (generator: string, link: string): Preview => ({
  link,
  frame: link,
  generator: PREVIEW_GENERATORS[generator]
});
const watabou = show("watabou-city", "https://watabou.github.io/city-generator/?seed=1&size=55&preview=1");
const settlemaker = show("settlemaker", "https://settlemaker.com/fmg#i=abc");
const frame = () => document.querySelector<HTMLIFrameElement>("#burgPreviewObject iframe");

afterEach(() => {
  Dialog.close("burgEditor");
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

beforeEach(() => {
  document.body.innerHTML = '<div id="dialogs"></div><svg id="labels"></svg><svg id="burgIcons"></svg>';
  options.app.mode = null;
  vi.stubGlobal("grid", { cells: { temp: [20] } });
  vi.stubGlobal("pack", {
    burgs: [
      null,
      { i: 1, cell: 0, state: 0, name: "Polmabas", group: "city", population: 10 },
      { i: 2, cell: 0, state: 0, name: "Harbridge", group: "city", population: 111.4 }
    ],
    cells: { province: [0], g: [0], h: [30] },
    states: [{ name: "Neutrals" }],
    cultures: []
  });

  Object.assign(Production, { getBurgProduction: () => ({}) });
  vi.spyOn(Koppen, "getClass").mockReturnValue("Csa");
  vi.spyOn(Climate, "getDay").mockReturnValue({ temp: Float32Array.of(20), prec: Float32Array.of(50) });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

it("does not reparent a loaded preview when opening or closing the dialog", async () => {
  vi.spyOn(BurgPreview, "get").mockResolvedValue(watabou);
  const reparentedPreviews: string[] = [];
  const append = HTMLElement.prototype.append;
  vi.spyOn(HTMLElement.prototype, "append").mockImplementation(function (this: HTMLElement, ...nodes) {
    for (const node of nodes) {
      if (node instanceof HTMLElement && node.id === "burgEditor")
        reparentedPreviews.push(...Array.from(node.querySelectorAll("iframe"), frame => frame.src));
    }
    return append.apply(this, nodes);
  });

  BurgEditor.open(1);
  await vi.waitFor(() => expect(frame()).not.toBeNull());

  expect(reparentedPreviews).toEqual([]);
  expect(Dialog.isOpen("burgEditor")).toBe(true);
  expect(document.querySelector("#burgName")!.textContent).toBe("Polmabas");
  const frames = document.querySelectorAll<HTMLIFrameElement>(".dialog-window #burgPreviewObject iframe");
  expect(frames).toHaveLength(1);
  expect(frames[0].src).toBe(watabou.frame);

  Dialog.close("burgEditor");

  expect(reparentedPreviews).toEqual([]);
  expect(document.getElementById("burgEditor")).toBeNull();
});

it("leaves zooming to a page that zooms by itself and asks it to reset", async () => {
  vi.spyOn(BurgPreview, "get").mockResolvedValue(settlemaker);
  BurgEditor.open(1);
  await vi.waitFor(() => expect(frame()?.style.pointerEvents).toBe("auto"));

  const send = vi.spyOn(frame()!.contentWindow!, "postMessage").mockImplementation(() => {});
  document.querySelector<HTMLElement>("#burgPreviewReset")!.click();
  expect(send).toHaveBeenCalledWith({ type: "settlemaker:reset-camera" }, "https://settlemaker.com");
});

it("ignores the preview of a burg that is no longer shown", async () => {
  const requests: ((preview: Preview) => void)[] = [];
  vi.spyOn(BurgPreview, "get").mockImplementation(() => new Promise(resolve => requests.push(resolve)));
  BurgEditor.open(1);
  BurgEditor.open(2);
  requests[1](watabou);
  requests[0](settlemaker);
  await vi.waitFor(() => expect(frame()?.src).toBe(watabou.frame));

  BurgEditor.open(1);
  Dialog.close("burgEditor");
  requests[2](watabou);
  await Promise.resolve();
  expect(frame()).toBeNull();
});

const changePopulation = () => document.querySelector("#burgPopulation")!.dispatchEvent(new Event("change"));

it("keeps the same viewport and navigation for unchanged updates, including a repeated selection", async () => {
  const getPreview = vi.spyOn(BurgPreview, "get").mockResolvedValue(settlemaker);
  const external = vi.spyOn(window, "open").mockReturnValue(null);
  BurgEditor.open(1);
  await Promise.resolve();
  const initial = frame()!;
  expect(initial.style.width).toBe("100%");
  expect(initial.style.height).toBe("100%");
  expect(initial.style.pointerEvents).toBe("auto");
  expect(initial.referrerPolicy).toBe("no-referrer");
  const send = vi.spyOn(initial.contentWindow!, "postMessage").mockImplementation(() => {});
  expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
  const reloaded = vi.fn();
  const mutations = new MutationObserver(reloaded);
  mutations.observe(initial, { attributes: true, attributeFilter: ["src"] });
  document.querySelector("#burgPreviewObject")!.dispatchEvent(new MouseEvent("dblclick"));
  expect(initial.style.transform).toBe("");
  window.dispatchEvent(new Event("resize"));
  expect(getPreview).toHaveBeenCalledTimes(1);
  changePopulation();
  await Promise.resolve();
  BurgEditor.open(1);
  await Promise.resolve();
  expect(frame()).toBe(initial);
  expect(initial.style.transform).toBe("");
  expect(send).not.toHaveBeenCalled();
  expect(reloaded).not.toHaveBeenCalled();
  expect(mutations.takeRecords()).toHaveLength(0);
  mutations.disconnect();
  const count = getPreview.mock.calls.length;
  document.querySelector<HTMLElement>("#burgLinkOpen")!.click();
  await vi.waitFor(() => expect(external).toHaveBeenCalled());
  expect(external).toHaveBeenCalledWith(initial.src, "_blank");
  expect(initial.src).toBe(settlemaker.frame);
  expect(getPreview).toHaveBeenCalledTimes(count);
});

it("leaves gestures to Settlemaker and resets its camera without resizing or reloading", async () => {
  vi.useFakeTimers();
  const getPreview = vi.spyOn(BurgPreview, "get").mockResolvedValue(settlemaker);
  BurgEditor.open(1);
  await Promise.resolve();
  const initial = frame()!;
  const send = vi.spyOn(initial.contentWindow!, "postMessage").mockImplementation(() => {});
  const viewport = document.querySelector("#burgPreviewObject")!;
  const mutations = new MutationObserver(() => {});
  mutations.observe(initial, { attributes: true, attributeFilter: ["src"] });
  for (let i = 0; i < 20; i++) {
    const wheel = new WheelEvent("wheel", { deltaY: -10, cancelable: true });
    viewport.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(false);
    window.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(30);
  }
  expect(initial.style.width).toBe("100%");
  vi.advanceTimersByTime(250);
  expect(initial.style.width).toBe("100%");
  expect(initial.style.height).toBe("100%");
  expect(initial.style.transform).toBe("");
  document.querySelector<HTMLElement>("#burgPreviewReset")!.click();
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: "settlemaker:reset-camera" }, "https://settlemaker.com");
  expect(initial.style.width).toBe("100%");
  expect(frame()).toBe(initial);
  expect(mutations.takeRecords()).toHaveLength(0);
  mutations.disconnect();
  expect(getPreview).toHaveBeenCalledOnce();
});

it("cancels a pending custom frame resize when switching to the native camera", async () => {
  vi.useFakeTimers();
  const custom = "https://example.org/fmg?source=https://settlemaker.com/fmg";
  const native = "https://settlemaker.com/fmg?i=abc";
  vi.spyOn(BurgPreview, "get")
    .mockResolvedValueOnce({ link: custom, frame: custom })
    .mockResolvedValue(show("settlemaker", native));
  BurgEditor.open(1);
  await Promise.resolve();
  const viewport = document.querySelector("#burgPreviewObject")!;
  expect(frame()!.style.pointerEvents).toBe("none");
  viewport.dispatchEvent(new MouseEvent("dblclick"));
  vi.advanceTimersByTime(250);
  expect(frame()!.style.width).toBe("200%");
  viewport.dispatchEvent(new MouseEvent("dblclick"));
  changePopulation();
  await Promise.resolve();
  vi.advanceTimersByTime(250);
  expect(frame()!.style.pointerEvents).toBe("auto");
  expect(frame()!.style.width).toBe("100%");
  expect(frame()!.style.transform).toBe("");
});

it("replaces a changed preview and clears it on a generation error", async () => {
  const custom = "https://example.org/town?source=watabou.github.io#district";
  vi.spyOn(BurgPreview, "get")
    .mockResolvedValueOnce(settlemaker)
    .mockResolvedValueOnce({ link: custom, frame: custom })
    .mockRejectedValue(new Error("Invalid settlement population"));
  BurgEditor.open(1);
  await Promise.resolve();
  changePopulation();
  await Promise.resolve();
  expect(frame()?.src).toBe(custom);
  expect(frame()?.style.width).toBe("100%");
  changePopulation();
  await Promise.resolve();
  expect(frame()).toBeNull();
  expect(document.querySelector("#burgPreviewObject")?.textContent).toBe("Invalid settlement population");
});
