import { midnight } from "../report.ts";
import { t } from "./text.ts";

export const scroll = document.querySelector<HTMLElement>("#scroll")!;
const menu = document.querySelector<HTMLElement>("#menu")!;
const shade = document.querySelector<HTMLElement>("#shade")!;
const hint = document.querySelector<HTMLElement>("#hint")!;
const toast = document.querySelector<HTMLElement>("#toast")!;
let timeout: number | undefined;

export function notify(text: string) {
  toast.textContent = text;
  toast.hidden = false;
  clearTimeout(timeout);
  timeout = window.setTimeout(() => toast.hidden = true, 2600);
}

function place(el: HTMLElement, anchor: Element, right: boolean) {
  const r = anchor.getBoundingClientRect();
  const x = right ? r.right - el.offsetWidth : r.left + (r.width - el.offsetWidth) / 2;
  const y = r.bottom + 6 + el.offsetHeight > innerHeight - 10 ? r.top - 6 - el.offsetHeight : r.bottom + 6;
  el.style.left = Math.max(10, Math.min(innerWidth - el.offsetWidth - 10, x)) + "px";
  el.style.top = Math.max(10, Math.min(innerHeight - el.offsetHeight - 10, y)) + "px";
}
export class Layers {
  name = "";
  private anchor?: Element;
  private tooltip?: Element;
  private point?: [number, number];
  private mobile: boolean;
  private onIdle: () => void;

  constructor(mobile: boolean, onIdle: () => void) {
    this.mobile = mobile;
    this.onIdle = onIdle;
    document.addEventListener("pointerdown", e => {
      if (!this.name || menu.contains(e.target as Node) || this.anchor?.contains(e.target as Node)) return;
      if (e.target !== shade) this.close(false);
    });
    shade.addEventListener("click", () => this.close());
    window.addEventListener("resize", () => {
      if (!mobile && this.name && this.anchor) place(menu, this.anchor, true);
      this.hideTip();
    });
    scroll.addEventListener("scroll", () => {
      if (this.name && !mobile) this.close(false);
      this.hideTip();
    });
    document.addEventListener("keydown", e => this.key(e));
    document.addEventListener("focusin", e => this.showTip(e));
    document.addEventListener("focusout", () => this.hideTip());
    if (!mobile) {
      document.addEventListener("pointerover", e => this.showTip(e));
      document.addEventListener("pointerout", e => {
        if (!this.tooltip?.contains(e.relatedTarget as Node | null)) this.hideTip();
      });
    }
  }
  get hasTip() { return !!this.tooltip; }
  restoreTip() {
    if (this.point) this.highlight(document.elementFromPoint(...this.point));
  }
  open(name: string, html: string, anchor: Element) {
    this.hideTip();
    const inside = menu.contains(anchor);
    if (!inside) {
      this.anchor?.removeAttribute("aria-expanded");
      this.anchor = anchor;
    }
    this.name = name;
    this.anchor?.setAttribute("aria-expanded", "true");
    menu.className = "pop pop-" + name;
    menu.innerHTML = html;
    const heading = menu.querySelector("h3,h2")?.textContent;
    menu.setAttribute("aria-label", heading || t("date"));
    menu.hidden = false;
    menu.scrollTop = 0;
    if (this.mobile) {
      shade.hidden = false;
      document.body.classList.add("sheet-open");
    } else if (this.anchor) place(menu, this.anchor, true);
    if (inside && anchor.getAttribute("data-act") === "cache") {
      menu.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    } else menu.focus({ preventScroll: true });
  }
  close(focus = true) {
    if (!this.name) return;
    this.name = "";
    menu.hidden = shade.hidden = true;
    menu.replaceChildren();
    document.body.classList.remove("sheet-open");
    this.anchor?.removeAttribute("aria-expanded");
    if (focus && this.anchor instanceof HTMLElement) this.anchor.focus({ preventScroll: true });
    this.anchor = undefined;
    this.onIdle();
  }
  private key(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (e.key === "Escape") {
      if (this.name) this.close();
      this.hideTip();
    }
    if (e.key === "Tab" && this.name) {
      const items = [...menu.querySelectorAll<HTMLElement>("button:not(:disabled)")];
      if (!items.length) return;
      const i = items.indexOf(el);
      if (i === -1 || i === (e.shiftKey ? 0 : items.length - 1)) {
        e.preventDefault();
        items[e.shiftKey ? items.length - 1 : 0]!.focus();
      }
    }
    if ((e.key === "Enter" || e.key === " ") && el.matches('[role="button"]')) {
      e.preventDefault();
      el.click();
    }
    if (!el.matches(".cells button")) return;
    const delta = new Map([["ArrowLeft", -7], ["ArrowRight", 7], ["ArrowUp", -1], ["ArrowDown", 1]]).get(e.key);
    if (!delta) return;
    e.preventDefault();
    const at = midnight(Number(el.dataset.value), delta);
    const next = document.querySelector<HTMLButtonElement>(`.cells button[data-value="${at}"]`);
    if (next) {
      el.tabIndex = -1;
      next.tabIndex = 0;
      next.focus();
    }
  }
  private showTip(e: Event) {
    if (this.name || this.mobile) return;
    this.point = e instanceof PointerEvent ? [e.clientX, e.clientY] : undefined;
    this.highlight(e.target as Element);
  }
  private highlight(target: Element | null) {
    const el = target?.closest<HTMLElement>("[data-tip],[data-series],[data-item],[data-slice]");
    if (!el || this.tooltip === el) return;
    this.hideTip();
    this.tooltip = el;
    const { series, tip, item, slice } = el.dataset;
    if (series) {
      for (const part of document.querySelectorAll<HTMLElement>("[data-part]")) part.classList.toggle("faded", part.dataset.part !== series);
    }
    if (item !== undefined || slice !== undefined) {
      const i = item ?? slice;
      document.querySelector(`[data-item="${i}"]`)?.classList.add("linked");
      document.querySelector(`[data-slice="${i}"]`)?.classList.add("linked");
    }
    if (el.matches(".week-hit")) document.querySelector(`.week-graph [data-pt="${el.dataset.value}"]`)?.classList.add("peek");
    if (!tip) return;
    hint.innerHTML = tip;
    hint.hidden = false;
    place(hint, el, false);
  }
  hideTip() {
    if (!this.tooltip) return;
    this.tooltip = undefined;
    hint.hidden = true;
    for (const el of document.querySelectorAll(".faded,.linked,.peek")) el.classList.remove("faded", "linked", "peek");
    this.onIdle();
  }
}
