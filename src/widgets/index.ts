/**
 * `@sifr-dev/loom/widgets` - framework-free Custom Elements over the render
 * module: `<loom-project-window>` and `<loom-project-grid>`.
 *
 * Light DOM by design: the elements render the same strings exported from
 * `@sifr-dev/loom/render`, so the shipped `styles.css` styles them with no
 * shadow-DOM duplication. Importing this module outside a browser is safe:
 * the elements are only defined when `customElements` exists.
 *
 * ```html
 * <script type="module">
 *   import { LoomProjectWindowElement } from "@sifr-dev/loom/widgets";
 *   const el = document.createElement("loom-project-window");
 *   el.project = project; // a loom/site@1 SiteProject
 *   document.body.append(el);
 * </script>
 * ```
 */
import {
  renderProjectGrid,
  renderProjectWindow,
  type RenderOptions,
} from "../render/index.ts";
import type { SiteProject } from "../site.ts";

export type { RenderOptions } from "../render/index.ts";
export {
  formatCount,
  formatDate,
  LOOM_SLIDES_SCRIPT,
  LOOM_STYLES,
  LOOM_TABS_SCRIPT,
  renderGridPage,
  renderProjectGrid,
  renderProjectPage,
  renderProjectWindow,
  renderShowcaseDeck,
  renderShowcaseSlide,
} from "../render/index.ts";

/**
 * The package typechecks without the DOM lib (the rest of the SDK is
 * runtime-agnostic), so the element surface used here is described
 * structurally. In a browser these are satisfied by the real classes.
 */
type ElementBase = {
  innerHTML: string;
  hidden: boolean;
  tabIndex: number;
  addEventListener(type: string, listener: (event: TabEventLike) => void): void;
  removeEventListener(type: string, listener: (event: TabEventLike) => void): void;
  querySelectorAll<T extends ElementBase>(selector: string): Iterable<T> & {
    forEach(callback: (element: T) => void): void;
  };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  closest<T extends ElementBase>(selector: string): T | null;
  focus(): void;
};

type TabEventLike = {
  type: string;
  target: unknown;
  key?: string;
  preventDefault?: () => void;
};

type ElementCtor = new () => ElementBase;
const BaseElement = ((globalThis as { HTMLElement?: ElementCtor }).HTMLElement ?? class {}) as ElementCtor;

function activateTab(root: ElementBase, name: string): void {
  root.querySelectorAll<ElementBase>("[data-loom-tab]").forEach((button) => {
    const on = button.getAttribute("data-loom-tab") === name;
    button.setAttribute("aria-selected", on ? "true" : "false");
    button.tabIndex = on ? 0 : -1;
  });
  root.querySelectorAll<ElementBase>("[data-loom-panel]").forEach((panel) => {
    panel.hidden = panel.getAttribute("data-loom-panel") !== name;
  });
}

function handleTabEvent(event: TabEventLike): void {
  const target = event.target as { closest?: (selector: string) => ElementBase | null } | null;
  const button = target?.closest?.("[data-loom-tab]") ?? null;
  if (!button) return;
  const root = button.closest<ElementBase>(".loom-project-window");
  if (!root) return;
  if (event.type === "keydown") {
    const key = event.key;
    if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End") return;
    const tabs = Array.from(root.querySelectorAll<ElementBase>("[data-loom-tab]"));
    const index = tabs.indexOf(button);
    const next =
      key === "Home" ? 0 : key === "End" ? tabs.length - 1 : key === "ArrowRight" ? (index + 1) % tabs.length : (index - 1 + tabs.length) % tabs.length;
    const chosen = tabs[next];
    if (chosen) {
      activateTab(root, chosen.getAttribute("data-loom-tab") ?? "");
      chosen.focus();
    }
    event.preventDefault?.();
    return;
  }
  activateTab(root, button.getAttribute("data-loom-tab") ?? "");
}

/** `<loom-project-window>`: the tabbed project window. Set `.project` to render. */
export class LoomProjectWindowElement extends BaseElement {
  project: SiteProject | null = null;
  renderOptions: RenderOptions = {};

  #onClick = (event: TabEventLike): void => handleTabEvent(event);
  #onKeyDown = (event: TabEventLike): void => handleTabEvent(event);

  connectedCallback(): void {
    this.render();
    this.addEventListener("click", this.#onClick);
    this.addEventListener("keydown", this.#onKeyDown);
  }

  disconnectedCallback(): void {
    this.removeEventListener("click", this.#onClick);
    this.removeEventListener("keydown", this.#onKeyDown);
  }

  /** Re-render from the current `.project`. Called automatically on connect. */
  render(): void {
    this.innerHTML = this.project === null ? "" : renderProjectWindow(this.project);
  }
}

/** `<loom-project-grid>`: a grid of project cards. Set `.projects` to render. */
export class LoomProjectGridElement extends BaseElement {
  projects: SiteProject[] = [];
  renderOptions: RenderOptions = {};

  connectedCallback(): void {
    this.render();
  }

  /** Re-render from the current `.projects`. Called automatically on connect. */
  render(): void {
    this.innerHTML = renderProjectGrid(this.projects, this.renderOptions);
  }
}

type CustomElementRegistryLike = {
  get(name: string): unknown;
  define(name: string, constructor: new () => ElementBase): void;
};

const registry = (globalThis as { customElements?: CustomElementRegistryLike }).customElements;
if (registry && typeof registry.get === "function") {
  if (!registry.get("loom-project-window")) registry.define("loom-project-window", LoomProjectWindowElement);
  if (!registry.get("loom-project-grid")) registry.define("loom-project-grid", LoomProjectGridElement);
}
