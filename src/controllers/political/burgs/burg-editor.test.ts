// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/renderers/layers/layers", async () => ({
  Layers: { ...(await import("@/renderers/layers/layers.testing")).layerLookup, show: vi.fn() }
}));
vi.mock("@/ui/map/viewbox-events", () => ({ applyDefaultViewboxEvents: vi.fn() }));
vi.mock("@/controllers", () => ({ Controllers: {} }));
vi.mock("@/renderers/layers/emblems/map-emblems", () => ({ MapEmblems: { redraw: vi.fn() } }));
vi.mock("@/renderers/emblems/renderer", () => ({ EmblemRenderer: { trigger: vi.fn() } }));
vi.mock("@/ui/dialog/dialog-helpers", async importActual => {
  const { noteButton, nameEditButton } = await importActual<typeof import("@/ui/dialog/dialog-helpers")>();
  return { noteButton, nameEditButton };
});

import { Production } from "@/model/economy/production-generator";
import { Options } from "@/model/options/options-model";
import { Climate } from "@/model/physical/climate/climate";
import { Koppen } from "@/model/physical/climate/koppen";
import { BurgPreview, PREVIEW_GENERATORS, type Preview } from "@/model/political/burg-preview/burg-preview";
import { Burgs } from "@/model/political/burgs-generator";
import { Dialog } from "@/ui/dialog/dialog";
import { BurgEditor } from "./burg-editor";
import { BurgGroupEditor } from "./burg-group-editor";

const show = (generator: string, link: string): Preview => ({
  link,
  frame: link,
  generator: PREVIEW_GENERATORS[generator]
});
const watabou = show("watabou-city", "https://watabou.github.io/city-generator/?seed=1&size=55&preview=1");
const settlemaker = show("settlemaker", "https://settlemaker.com/fmg?theme=natural#i=abc");
const frame = () => document.querySelector<HTMLIFrameElement>("#burgPreviewObject iframe");

afterEach(() => {
  Dialog.close("burgEditor");
  vi.useRealTimers();
  Dialog.close("burgGroupsEditor");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

beforeEach(() => {
  document.body.innerHTML = '<div id="dialogs"></div><svg id="labels"></svg><svg id="burgIcons"></svg>';
  options.app.mode = null;
  vi.stubGlobal("options", { ...options, map: { ...options.map, burgs: { groups: Burgs.getDefaultGroups() } } });
  vi.stubGlobal("grid", { cells: { temp: [20] } });
  vi.stubGlobal("pack", {
    burgs: [
      { i: 0 },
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

it("replaces the frame when the preview URL changes", async () => {
  const custom = "https://example.org/town?source=watabou.github.io#district";
  vi.spyOn(BurgPreview, "get")
    .mockResolvedValueOnce(settlemaker)
    .mockResolvedValueOnce({ link: custom, frame: custom });
  BurgEditor.open(1);
  await Promise.resolve();
  changePopulation();
  await Promise.resolve();
  expect(frame()?.src).toBe(custom);
  expect(frame()?.style.width).toBe("100%");
});

const group = (name: string) => options.map.burgs.groups.find(group => group.name === name)!;
const select = (name: string, field = "previewStyle") =>
  document.querySelector<HTMLSelectElement>(`#burgGroupsBody tr[name="${name}"] select[name="${field}"]`)!;
const change = (select: HTMLSelectElement, value: string) => {
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
};
const apply = () => document.querySelector<HTMLFormElement>("#burgGroupsForm")!.requestSubmit();

it("changes the current group's style and keeps the preview and group editor in sync", async () => {
  const save = vi.spyOn(Options, "save").mockImplementation(() => {});
  const night = show("settlemaker", "https://settlemaker.com/fmg?theme=night#i=abc");
  vi.spyOn(PREVIEW_GENERATORS.settlemaker, "getLink").mockImplementation((_, style) =>
    style === "night" ? night.link : settlemaker.link
  );
  BurgGroupEditor.open();
  BurgEditor.open(1);
  await vi.waitFor(() => expect(frame()?.src).toBe(settlemaker.frame));
  const style = document.querySelector<HTMLSelectElement>("#burgPreviewStyle")!;
  expect(style.hidden).toBe(false);
  expect(style.value).toBe("natural");
  change(style, "night");
  await vi.waitFor(() => expect(frame()?.src).toBe(night.frame));
  expect(group("city").previewStyle).toBe("night");
  expect(group("town").previewStyle).toBeUndefined();
  expect(save).toHaveBeenCalled();
  expect(select("city").value).toBe("night");
  change(select("city"), "natural");
  apply();
  await vi.waitFor(() => expect(frame()?.src).toBe(settlemaker.frame));
  expect(style.value).toBe("natural");
  expect(group("city").previewStyle).toBe("natural");
});

it("hides the style selector for unsupported generators and custom Settlemaker links", async () => {
  group("city").preview = "watabou-dwelling";
  vi.spyOn(PREVIEW_GENERATORS["watabou-dwelling"], "getLink").mockReturnValue("https://watabou.github.io/dwellings/");
  pack.burgs[2].link = settlemaker.link;
  for (const id of [1, 2]) {
    BurgEditor.open(id);
    await vi.waitFor(() => expect(frame()).not.toBeNull());
    expect(document.querySelector<HTMLSelectElement>("#burgPreviewStyle")!.hidden).toBe(true);
  }
});

it.each(["settlemaker", "watabou-city", "watabou-village"])("starts %s at Natural with only named styles", preview => {
  group("town").preview = preview;
  BurgGroupEditor.open();
  const style = select("town");
  expect(style.value).toBe("natural");
  expect(style.selectedOptions[0].text).toBe("Natural");
  expect(style.textContent).not.toMatch(/Default|Automatic/);
});

it("resets styles on generator changes and copies only to matching groups without reassigning burgs", () => {
  vi.spyOn(Options, "save").mockImplementation(() => {});
  const assign = vi.spyOn(Burgs, "defineGroup");
  BurgGroupEditor.open();
  change(select("village"), "medieval");
  change(select("village", "preview"), "watabou-village");
  expect(select("village").value).toBe("natural");
  expect(Array.from(select("village").options, option => option.value)).not.toContain("medieval");
  change(select("village"), "sand");
  change(select("fort", "preview"), "magna-urbis");
  expect(select("fort").disabled).toBe(true);
  change(select("city"), "night");
  document.querySelector<HTMLButtonElement>('tr[name="city"] button[name="applyPreviewStyle"]')!.click();
  expect(select("town").value).toBe("night");
  expect(select("village").value).toBe("sand");
  expect(group("town").previewStyle).toBeUndefined();
  apply();
  expect(assign).not.toHaveBeenCalled();
  expect(group("town").previewStyle).toBe("night");
  expect(group("village")).toMatchObject({ preview: "watabou-village", previewStyle: "sand" });
  expect(group("fort").previewStyle).toBeUndefined();

  BurgGroupEditor.open();
  expect(select("village").value).toBe("sand");
  change(select("town"), "natural");
  Dialog.close("burgGroupsEditor");
  expect(group("town").previewStyle).toBe("night");
});
