// The SVG projection of the style store: attrs written onto [data-layer] / [data-group] elements
import { NODE_KEYS, type StyleElement } from "@/types/styles";
import { getPath } from "@/utils/object-utils";

class StyleWriterRenderer {
  /** Put the attrs of the named style elements onto their DOM elements */
  write(...ids: StyleElement[]): void {
    for (const id of ids) {
      const root = document.querySelector(`[data-layer="${id}"]`);
      if (!root) continue;
      this.writeNode(root, styles[id]);
    }
  }

  /** Write every element, the preset-apply and load path */
  writeAll(): void {
    this.write(...(Object.keys(styles) as StyleElement[]));
  }

  /** Set or remove the one attribute at a store path (`[layer, ..., "attrs", name]`) on its element */
  writeAttr(path: string[]): void {
    const [id, ...rest] = path;
    const name = rest.at(-1);
    const keys = rest.slice(0, -1); // the attrs bag with the groups above it
    if (id === "routes" && rest[0] === "types") {
      const value = getPath(styles, path);
      for (const element of document.querySelectorAll(`#routes [data-type="${CSS.escape(rest[1])}"]`)) {
        if (value === null || value === undefined) element.removeAttribute(name!);
        else element.setAttribute(name!, String(value));
      }
      return;
    }
    let element = document.querySelector(`[data-layer="${id}"]`);
    let node: unknown = styles[id as StyleElement];

    for (const [index, key] of keys.entries()) {
      node = node == null ? undefined : (node as Record<string, unknown>)[key];
      // the attrs bag and the structural `groups` key address no element of their own; a group name does
      if (index === keys.length - 1 || key === "groups" || key === "types") continue;
      element =
        keys[index - 1] === "types"
          ? (element?.querySelector(`[data-type="${CSS.escape(key)}"]`) ?? null)
          : this.groupElement(element, key);
    }

    if (!element || !name) return;
    const value = node == null ? undefined : (node as Record<string, unknown>)[name];
    this.setAttr(element, name, value);
  }

  /** Write a node's attrs onto an element, and recurse into its groups */
  private writeNode(el: Element, node: object): void {
    for (const [key, value] of Object.entries(node)) {
      if (key === "options") continue;
      if (key === "attrs") {
        for (const [name, v] of Object.entries(value as object)) this.setAttr(el, name, v);
        continue;
      }
      if (key !== "groups" && key !== "types") continue;
      for (const [group, groupNode] of Object.entries(value as object)) {
        if (NODE_KEYS.has(group)) continue; // reserved, never a group name
        const children =
          key === "types" ? el.querySelectorAll(`[data-type="${CSS.escape(group)}"]`) : [this.groupElement(el, group)];
        for (const child of children) if (child) this.writeNode(child, groupNode as object);
      }
    }
  }

  /** The map itself is a container of svg roots, where an svg attribute has to be a css property */
  private setAttr(el: Element, name: string, value: unknown): void {
    if (el instanceof HTMLElement) el.style.setProperty(name, value == null ? null : String(value));
    else if (value === null || value === undefined) el.removeAttribute(name);
    else el.setAttribute(name, String(value));
  }

  /** The element a `groups` entry addresses */
  private groupElement(parent: Element | null, name: string): Element | null {
    const child = parent?.querySelector(`:scope > [data-group="${CSS.escape(name)}"]`);
    return child ?? parent?.querySelector(`[data-group="${CSS.escape(name)}"]`) ?? null;
  }
}

export const StyleWriter = new StyleWriterRenderer();
