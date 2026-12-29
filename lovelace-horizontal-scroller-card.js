/*
 * Horizontal Scroller Card for Home Assistant
 * A generic container that lays any Lovelace cards out in one horizontally
 * scrolling row, with optional edge fades, built-in spacers, URL tracking,
 * an edges-only scroll gesture and an automatic height.
 */

const HSC_VERSION = "0.1.0";

const HSC_DEFAULTS = Object.freeze({
  track_url: false,
  start: "left",
  fade: "none",
  fade_width: 48,
  fade_mode: "items",
  keep_spacers: false,
  item_fade: 0,
  background: true,
  height: "auto",
  gesture: "anywhere",
  mouse_drag: true,
  snap: false,
  gap: 8,
});

const HSC_ENUMS = {
  start: ["left", "center"],
  fade: ["none", "left", "right", "both"],
  fade_mode: ["items", "viewport"],
  gesture: ["anywhere", "edges", "left", "right"],
};

const HSC_DRAG_THRESHOLD = 10;
const HSC_EDGE_THRESHOLD = 6;
const HSC_NO_DRAG_TAGS = new Set([
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "HA-SLIDER",
  "HA-CONTROL-SLIDER",
  "HA-SWITCH",
]);

function hscCssLength(value) {
  if (typeof value === "number" && Number.isFinite(value)) return `${value}px`;
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    return `${value.trim()}px`;
  }
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

/* Visibility conditions on a card: state, numeric_state, screen, and/or/not, or a list (all must hold). */
const HSC_CONDITIONS = ["state", "numeric_state", "screen", "and", "or", "not"];

function hscCheckCondition(cond, where) {
  if (cond === undefined || cond === null) return;
  if (Array.isArray(cond)) return cond.forEach((c) => hscCheckCondition(c, where));
  if (!cond || typeof cond !== "object" || !HSC_CONDITIONS.includes(cond.condition)) {
    throw new Error(`${where}: 'visibility' conditions are ${HSC_CONDITIONS.join(", ")}`);
  }
  if (cond.condition === "screen" && cond.media_query === undefined && cond.min_width === undefined && cond.max_width === undefined) {
    throw new Error(`${where}: a 'screen' condition needs 'min_width', 'max_width' or 'media_query'`);
  }
  if ((cond.condition === "state" || cond.condition === "numeric_state") && typeof cond.entity !== "string") {
    throw new Error(`${where}: a '${cond.condition}' condition needs an 'entity'`);
  }
  if (["and", "or", "not"].includes(cond.condition)) {
    const inner = cond.conditions === undefined ? [] : Array.isArray(cond.conditions) ? cond.conditions : [cond.conditions];
    inner.forEach((c) => hscCheckCondition(c, where));
  }
}

function hscCondition(cond, hass) {
  if (cond === undefined || cond === null) return true;
  if (Array.isArray(cond)) return cond.every((c) => hscCondition(c, hass));
  const list = (v) => (Array.isArray(v) ? v : [v]);
  const entityState = () => {
    const st = hass && hass.states && hass.states[cond.entity];
    return st ? st.state : "unavailable";
  };
  switch (cond.condition) {
    case "state": {
      const now = entityState();
      if (cond.state !== undefined && !list(cond.state).map(String).includes(now)) return false;
      if (cond.state_not !== undefined && list(cond.state_not).map(String).includes(now)) return false;
      return true;
    }
    case "numeric_state": {
      const n = Number(entityState());
      if (Number.isNaN(n)) return false;
      if (cond.above !== undefined && !(n > Number(cond.above))) return false;
      if (cond.below !== undefined && !(n < Number(cond.below))) return false;
      return true;
    }
    case "screen": {
      const parts = [];
      if (cond.media_query) parts.push(cond.media_query);
      if (cond.min_width !== undefined) parts.push(`(min-width: ${cond.min_width}px)`);
      if (cond.max_width !== undefined) parts.push(`(max-width: ${cond.max_width}px)`);
      return parts.length ? window.matchMedia(parts.join(" and ")).matches : true;
    }
    case "and":
      return list(cond.conditions || []).every((c) => hscCondition(c, hass));
    case "or":
      return list(cond.conditions || []).some((c) => hscCondition(c, hass));
    case "not":
      return !hscCondition(cond.conditions, hass);
    default:
      return true;
  }
}

const HSC_OVERRIDABLE = [...Object.keys(HSC_DEFAULTS), "item_style", "active_item_style"];

/* `conditions`: a list of { condition: screen, min_width / max_width / media_query, options: {...} }. */
function hscParseConditions(config) {
  const raw = config.conditions;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("'conditions' must be a list");
  return raw.map((entry, index) => {
    const where = `Condition ${index + 1}`;
    if (!entry || typeof entry !== "object" || entry.condition !== "screen") {
      throw new Error(`${where} needs 'condition: screen'`);
    }
    const parts = [];
    for (const key of ["min_width", "max_width"]) {
      if (entry[key] === undefined || entry[key] === null) continue;
      const len = hscCssLength(entry[key]);
      if (len === null) throw new Error(`${where}: '${key}' must be a number of pixels or a CSS length`);
      parts.push(`(${key.replace("_", "-")}: ${len})`);
    }
    if (entry.media_query) parts.push(String(entry.media_query));
    if (!parts.length) throw new Error(`${where} needs 'min_width', 'max_width' or 'media_query'`);
    const options = entry.options;
    if (!options || typeof options !== "object" || Array.isArray(options) || !Object.keys(options).length) {
      throw new Error(`${where} needs 'options'`);
    }
    for (const key of Object.keys(options)) {
      if (!HSC_OVERRIDABLE.includes(key)) {
        throw new Error(`${where}: '${key}' cannot be set by a condition (options: ${HSC_OVERRIDABLE.join(", ")})`);
      }
    }
    return { query: parts.join(" and "), options };
  });
}

/* The configuration with the options of every condition that holds applied in order (null: the default). */
function hscEffective(config, conditions, matches) {
  const out = { ...config };
  conditions.forEach((c, i) => {
    if (!matches[i]) return;
    for (const [key, value] of Object.entries(c.options)) {
      if (value === null) delete out[key];
      else out[key] = value;
    }
  });
  return out;
}

function hscNormalizeConfig(config) {
  if (!config || typeof config !== "object") {
    throw new Error("Invalid configuration");
  }
  const raw = config.cards;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("Define at least one card under 'cards'");
  }
  const items = raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || !entry.type) {
      throw new Error(`Card ${index + 1} needs a 'type'`);
    }
    /* 'scroller' holds this card's options for the row; it is not passed to the card. */
    /* 'visibility' is handled here too: Home Assistant does not apply it to cards a custom card builds. */
    const { scroller, visibility, ...card } = entry;
    hscCheckCondition(visibility, `Card ${index + 1}`);
    const options = scroller && typeof scroller === "object" ? scroller : {};
    return { card, path: options.path, width: options.width, visibility };
  });

  const merged = { ...HSC_DEFAULTS };
  for (const key of Object.keys(HSC_DEFAULTS)) {
    if (config[key] !== undefined && config[key] !== null) merged[key] = config[key];
  }
  for (const [key, allowed] of Object.entries(HSC_ENUMS)) {
    if (!allowed.includes(merged[key])) {
      throw new Error(`'${key}' must be one of: ${allowed.join(", ")}`);
    }
  }
  for (const key of ["fade_width", "gap", "item_fade"]) {
    const n = Number(merged[key]);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`'${key}' must be a number of pixels, 0 or more`);
    }
    merged[key] = n;
  }
  for (const key of ["track_url", "keep_spacers", "background", "mouse_drag", "snap"]) {
    merged[key] = Boolean(merged[key]);
  }
  if (merged.height !== "auto" && hscCssLength(merged.height) === null) {
    throw new Error("'height' must be 'auto', a number of pixels or a CSS length");
  }
  return {
    ...merged,
    items,
    item_style: typeof config.item_style === "string" ? config.item_style : "",
    active_item_style:
      typeof config.active_item_style === "string" ? config.active_item_style : "",
  };
}

class HorizontalScrollerCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = null;
    this._hass = null;
    this._itemEls = [];
    this._cardEls = [];
    this._active = -1;
    this._overflowing = false;
    this._userInteracted = false;
    this._drag = null;
    this._suppressClick = false;
    this._resizeObserver = null;
    this._connected = false;
    this._onLocation = () => this._updateActive(true);
    this._onWindowResize = () => this._applyVisibility();
  }

  static getConfigElement() {
    return document.createElement("horizontal-scroller-card-editor");
  }

  static getStubConfig() {
    return {
      type: "custom:horizontal-scroller-card",
      cards: [
        { type: "markdown", content: "One" },
        { type: "markdown", content: "Two" },
        { type: "markdown", content: "Three" },
      ],
    };
  }

  setConfig(config) {
    this._raw = config;
    this._conditions = hscParseConditions(config || {});
    this._unwatchMedia();
    this._mqls = this._conditions.map((c) => window.matchMedia(c.query));
    /* each condition's options must be valid by themselves, so a mistake shows now and not on a phone */
    this._conditions.forEach((c) => hscNormalizeConfig(hscEffective(config, [c], [true])));
    this._config = hscNormalizeConfig(this._effectiveRaw());
    if (this._connected) this._watchMedia();
    this._userInteracted = false;
    this._active = -1;
    this._build();
    if (this._connected) this._observe();
  }

  _effectiveRaw() {
    return hscEffective(this._raw, this._conditions, (this._mqls || []).map((m) => m.matches));
  }

  _watchMedia() {
    if (!this._onMedia) this._onMedia = () => this._mediaChanged();
    (this._mqls || []).forEach((m) => m.addEventListener("change", this._onMedia));
  }

  _unwatchMedia() {
    (this._mqls || []).forEach((m) => this._onMedia && m.removeEventListener("change", this._onMedia));
  }

  /* A condition started or stopped holding: rebuild only if the settings are now different. */
  _mediaChanged() {
    if (!this._raw) return;
    const next = hscNormalizeConfig(this._effectiveRaw());
    const same = (c) => JSON.stringify({ ...c, items: 0 });
    if (same(next) === same(this._config)) return;
    this._config = next;
    this._active = -1;
    this._build();
    if (this._connected) this._observe();
    this._updateActive(false);
  }

  set hass(hass) {
    this._hass = hass;
    for (const el of this._cardEls) {
      if (el) el.hass = hass;
    }
    this._applyVisibility();
  }

  /* Cards with a `visibility` that does not hold are taken out of the row (and are not even created). Run when
     the state or the window size changes. */
  _applyVisibility() {
    if (!this._config || !this._itemEls.length) return;
    let changed = false;
    this._config.items.forEach((item, index) => {
      if (this._syncItem(index)) changed = true;
    });
    if (changed) {
      this._updateActive(false);
      this._measure();
    }
  }

  _syncItem(index) {
    const item = this._config.items[index];
    const el = this._itemEls[index];
    const show = hscCondition(item.visibility, this._hass);
    const was = !el.classList.contains("gone");
    el.classList.toggle("gone", !show);
    if (show && !this._cardEls[index] && !el._making) {
      el._making = true;
      this._createCard(item.card).then((card) => {
        el._making = false;
        if (this._itemEls[index] !== el || el.classList.contains("gone")) return;
        if (this._hass) card.hass = this._hass;
        this._cardEls[index] = card;
        el.appendChild(card);
        this._measure();
      });
    } else if (!show && this._cardEls[index]) {
      this._cardEls[index].remove();
      this._cardEls[index] = null;
    }
    return show !== was;
  }

  get hass() {
    return this._hass;
  }

  getCardSize() {
    const height = this._config && hscCssLength(this._config.height);
    const px = height && parseFloat(height);
    return px && height.endsWith("px") ? Math.max(1, Math.ceil(px / 50)) : 2;
  }

  getGridOptions() {
    const height = this._config && hscCssLength(this._config.height);
    const px = height && height.endsWith("px") ? parseFloat(height) : null;
    if (px) {
      return { columns: "full", min_columns: 3, rows: Math.max(1, Math.ceil((px + 8) / 64)) };
    }
    return { columns: "full", min_columns: 3, rows: "auto" };
  }

  connectedCallback() {
    this._connected = true;
    this._watchMedia();
    if (this._raw) this._mediaChanged();
    window.addEventListener("location-changed", this._onLocation);
    window.addEventListener("popstate", this._onLocation);
    window.addEventListener("resize", this._onWindowResize);
    if (this._config) {
      this._observe();
      this._updateActive(false);
    }
  }

  disconnectedCallback() {
    this._connected = false;
    this._unwatchMedia();
    window.removeEventListener("location-changed", this._onLocation);
    window.removeEventListener("popstate", this._onLocation);
    window.removeEventListener("resize", this._onWindowResize);
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
  }

  _build() {
    const c = this._config;
    const root = this.shadowRoot;
    root.innerHTML = `
      <style>
        :host { display: block; min-width: 0; max-width: 100%; contain: inline-size; }
        ha-card { display: block; height: 100%; overflow: hidden; }
        ha-card.plain {
          background: none;
          border: none;
          box-shadow: none;
          --ha-card-box-shadow: none;
          backdrop-filter: none;
        }
        .wrap { position: relative; }
        .viewport {
          overflow-x: auto;
          overflow-y: hidden;
          scrollbar-width: none;
          -webkit-overflow-scrolling: touch;
          touch-action: pan-x pan-y;
        }
        .viewport::-webkit-scrollbar { display: none; }
        .wrap.edges .viewport { overflow-x: hidden; touch-action: pan-y; }
        .wrap.snap .viewport { scroll-snap-type: x proximity; }
        .viewport.dragging { scroll-snap-type: none; user-select: none; cursor: grabbing; }
        .track {
          position: relative;
          display: flex;
          flex-wrap: nowrap;
          align-items: stretch;
          width: max-content;
          min-width: 100%;
          box-sizing: border-box;
          gap: var(--hsc-gap, 8px);
        }
        .item { flex: 0 0 auto; display: flex; min-width: 0; }
        .item.gone { display: none; }
        .wrap.snap .item { scroll-snap-align: start; }
        .wrap.snap.center .item { scroll-snap-align: center; }
        .item > * { flex: 1 1 auto; min-width: 0; }
        .spacer { flex: 0 0 auto; display: none; }
        .edge {
          display: none;
          position: absolute;
          top: 0;
          bottom: 0;
          width: var(--hsc-fade-w, 48px);
          z-index: 2;
          touch-action: none;
          cursor: grab;
        }
        .edge.left { left: 0; }
        .edge.right { right: 0; }
        .wrap.edges.over.g-left .edge.left, .wrap.edges.over.g-right .edge.right { display: block; }
      </style>
      <style id="user"></style>
      <ha-card>
        <div class="wrap">
          <div class="viewport"><div class="track"></div></div>
          <div class="edge left"></div>
          <div class="edge right"></div>
        </div>
      </ha-card>`;

    this._card = root.querySelector("ha-card");
    this._wrap = root.querySelector(".wrap");
    this._viewport = root.querySelector(".viewport");
    this._track = root.querySelector(".track");
    this._edgeL = root.querySelector(".edge.left");
    this._edgeR = root.querySelector(".edge.right");

    this._card.classList.toggle("plain", !c.background);
    this._wrap.classList.toggle("edges", c.gesture !== "anywhere");
    this._wrap.classList.toggle("g-left", c.gesture === "edges" || c.gesture === "left");
    this._wrap.classList.toggle("g-right", c.gesture === "edges" || c.gesture === "right");
    this._wrap.classList.toggle("snap", c.snap);
    this._wrap.classList.toggle("center", c.start === "center");
    this._wrap.style.setProperty("--hsc-gap", `${c.gap}px`);
    this._wrap.style.setProperty("--hsc-fade-w", `${c.fade_width}px`);
    const height = c.height === "auto" ? null : hscCssLength(c.height);
    this._wrap.style.height = height || "";
    if (height) {
      this._viewport.style.height = "100%";
      this._track.style.height = "100%";
    }
    let itemFade = "";
    if (c.item_fade > 0) {
      const w = `${c.item_fade}px`;
      const grad = (dir) => `linear-gradient(to ${dir}, transparent, #000 ${w}, #000 calc(100% - ${w}), transparent)`;
      const images = `${grad("right")}, ${grad("bottom")}`;
      itemFade =
        `.item { -webkit-mask-image: ${images}; -webkit-mask-composite: source-in; ` +
        `mask-image: ${images}; mask-composite: intersect; }`;
    }
    root.querySelector("#user").textContent = itemFade +
      `${c.item_style ? `.item { ${c.item_style} }` : ""}` +
      `${c.active_item_style ? `.item.active { ${c.active_item_style} }` : ""}`;

    this._spacerS = document.createElement("div");
    this._spacerS.className = "spacer start";
    this._spacerE = document.createElement("div");
    this._spacerE.className = "spacer end";
    this._track.appendChild(this._spacerS);

    this._itemEls = [];
    this._cardEls = [];
    c.items.forEach((item, index) => {
      const el = document.createElement("div");
      el.className = "item";
      const width = hscCssLength(item.width);
      if (width) el.style.width = width;
      this._track.appendChild(el);
      this._itemEls.push(el);
      this._cardEls.push(null);
    });
    this._track.appendChild(this._spacerE);
    this._config.items.forEach((item, index) => this._syncItem(index));

    this._bindInteraction();
    this._updateActive(false);
    this._measure();
  }

  async _createCard(cardConfig) {
    try {
      const helpers = await window.loadCardHelpers();
      return helpers.createCardElement(cardConfig);
    } catch (err) {
      const el = document.createElement("div");
      el.textContent = `Card error: ${err && err.message ? err.message : err}`;
      return el;
    }
  }

  _observe() {
    if (this._resizeObserver) this._resizeObserver.disconnect();
    if (typeof ResizeObserver === "undefined" || !this._viewport) return;
    this._resizeObserver = new ResizeObserver(() => this._measure());
    this._resizeObserver.observe(this._viewport);
    this._resizeObserver.observe(this._track);
  }

  _measure() {
    const vp = this._viewport;
    if (!vp || !this._itemEls.length || !this._config) return;
    const c = this._config;
    const shown = this._itemEls.filter((e) => !e.classList.contains("gone"));
    if (!shown.length) {
      this._overflowing = false;
      this._wrap.classList.remove("over");
      this._spacerS.style.display = "none";
      this._spacerE.style.display = "none";
      return;
    }
    const first = shown[0];
    const last = shown[shown.length - 1];
    const content = last.offsetLeft + last.offsetWidth - first.offsetLeft;
    const fadeL = c.fade === "left" || c.fade === "both";
    const fadeR = c.fade === "right" || c.fade === "both";
    /* An end has a spacer when it fades or is a touch area, so the first card never sits under the touch area. */
    const left = fadeL || c.gesture === "edges" || c.gesture === "left";
    const right = fadeR || c.gesture === "edges" || c.gesture === "right";
    /* The spacer is always fade_width minus the gap, on every row: the same inset everywhere. */
    const spacerPx = Math.max(0, c.fade_width - c.gap);
    /* The row overflows when the cards, plus the left spacer that is kept in front of them, do not fit the
       cell: that is exactly when the last card is cut off. The width of the cards never decides anything else. */
    const leftInset = c.keep_spacers && left ? spacerPx + c.gap : 0;
    const over = vp.clientWidth > 0 && leftInset + content > vp.clientWidth + 1;
    this._overflowing = over;
    this._wrap.classList.toggle("over", over);

    const pad = over || c.keep_spacers;
    this._spacerS.style.display = pad && left ? "block" : "none";
    this._spacerE.style.display = pad && right ? "block" : "none";
    this._spacerS.style.width = `${spacerPx}px`;
    this._spacerE.style.width = `${spacerPx}px`;

    let mask = "none";
    if (c.fade_mode === "viewport" && over && (fadeL || fadeR)) {
      const w = c.fade_width;
      const stops = [
        fadeL ? `transparent 0, #000 ${w}px` : "#000 0",
        fadeR ? `#000 calc(100% - ${w}px), transparent 100%` : "#000 100%",
      ];
      mask = `linear-gradient(to right, ${stops.join(", ")})`;
    }
    this._viewport.style.maskImage = mask;
    this._viewport.style.webkitMaskImage = mask;

    this._updateItemFades();
    if (!this._userInteracted) this._centerActive(false);
  }

  // The edge fade is drawn as a mask on each card, not on the whole row. A
  // mask on the row makes it a "backdrop root", and a card inside it can no
  // longer blur what is behind the row (backdrop-filter shows nothing).
  _scheduleFades() {
    if (this._fadeFrame || !this._config || this._config.fade_mode !== "items") return;
    this._fadeFrame = requestAnimationFrame(() => {
      this._fadeFrame = 0;
      this._updateItemFades();
    });
  }

  _updateItemFades() {
    const c = this._config;
    const vp = this._viewport;
    if (!c || !vp || c.fade_mode !== "items") return;
    const left = c.fade === "left" || c.fade === "both";
    const right = c.fade === "right" || c.fade === "both";
    const active = !!this._overflowing && (left || right);
    const w = vp.clientWidth;
    const f = c.fade_width;
    const vpLeft = vp.getBoundingClientRect().left;
    const rects = this._itemEls.map((el) => el.getBoundingClientRect().left - vpLeft);
    const edge = c.item_fade > 0 ? `${c.item_fade}px` : null;
    const grad = (dir) => `linear-gradient(to ${dir}, transparent, #000 ${edge}, #000 calc(100% - ${edge}), transparent)`;
    this._itemEls.forEach((el, i) => {
      if (el.classList.contains("gone")) return;
      const x = rects[i];
      const images = [];
      if (active && left && x < f) images.push(`linear-gradient(to right, transparent ${(-x).toFixed(1)}px, #000 ${(f - x).toFixed(1)}px)`);
      if (active && right && x + el.offsetWidth > w - f) images.push(`linear-gradient(to right, #000 ${(w - x - f).toFixed(1)}px, transparent ${(w - x).toFixed(1)}px)`);
      if (edge) images.push(grad("right"), grad("bottom"));
      if (!images.length) {
        el.style.removeProperty("mask-image");
        el.style.removeProperty("-webkit-mask-image");
        return;
      }
      const value = images.join(", ");
      el.style.setProperty("-webkit-mask-image", value);
      el.style.setProperty("mask-image", value);
      el.style.setProperty("-webkit-mask-composite", "source-in");
      el.style.setProperty("mask-composite", "intersect");
    });
  }

  _currentPath() {
    return decodeURIComponent(window.location.pathname).replace(/\/+$/, "") || "/";
  }

  _matches(itemPath, current) {
    if (!itemPath) return 0;
    const p = String(itemPath).split(/[?#]/)[0].replace(/\/+$/, "");
    if (!p) return 0;
    if (p.startsWith("/")) {
      return current === p || current.startsWith(`${p}/`) ? p.length : 0;
    }
    const view = current.split("/").filter(Boolean).slice(1).join("/");
    return view === p || view.startsWith(`${p}/`) ? p.length : 0;
  }

  _updateActive(smooth) {
    const c = this._config;
    if (!c || !this._itemEls.length) return;
    let next = -1;
    if (c.track_url) {
      const current = this._currentPath();
      let best = 0;
      c.items.forEach((item, i) => {
        if (this._itemEls[i].classList.contains("gone")) return;
        const score = this._matches(item.path, current);
        if (score > best) {
          best = score;
          next = i;
        }
      });
    }
    const changed = next !== this._active;
    this._active = next;
    this._itemEls.forEach((el, i) => {
      el.classList.toggle("active", i === next);
      if (i === next) el.setAttribute("aria-current", "page");
      else el.removeAttribute("aria-current");
    });
    if (changed || smooth) this._centerActive(smooth);
  }

  _centerActive(smooth) {
    const c = this._config;
    const vp = this._viewport;
    if (!c || !vp || !c.track_url || c.start !== "center") return;
    const el = this._itemEls[this._active];
    if (!el || !vp.clientWidth) return;
    const target = el.offsetLeft - (vp.clientWidth - el.offsetWidth) / 2;
    const max = Math.max(0, vp.scrollWidth - vp.clientWidth);
    vp.scrollTo({ left: Math.min(max, Math.max(0, target)), behavior: smooth ? "smooth" : "auto" });
  }

  _bindInteraction() {
    const vp = this._viewport;
    const mark = () => {
      this._userInteracted = true;
    };
    vp.addEventListener("scroll", () => this._scheduleFades(), { passive: true });
    vp.addEventListener("wheel", mark, { passive: true });
    vp.addEventListener("touchstart", mark, { passive: true });
    vp.addEventListener("pointerdown", (e) => {
      mark();
      this._suppressClick = false;
      this._onPointerDown(e);
    });
    vp.addEventListener("pointermove", (e) => this._onPointerMove(e));
    vp.addEventListener("pointerup", (e) => this._onPointerUp(e));
    vp.addEventListener("pointercancel", (e) => this._onPointerUp(e));
    vp.addEventListener(
      "click",
      (e) => {
        if (this._suppressClick) {
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true
    );
    this._bindEdge(this._edgeL, -1);
    this._bindEdge(this._edgeR, 1);
  }

  _onPointerDown(e) {
    const c = this._config;
    if (c.gesture !== "anywhere" || !c.mouse_drag) return;
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    const blocked = e.composedPath().some(
      (n) =>
        n &&
        ((n.tagName && HSC_NO_DRAG_TAGS.has(n.tagName)) ||
          (n.hasAttribute && n.hasAttribute("data-scroller-no-drag")))
    );
    if (blocked) return;
    this._drag = { x: e.clientX, left: this._viewport.scrollLeft, active: false, id: e.pointerId };
  }

  _onPointerMove(e) {
    const d = this._drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = d.x - e.clientX;
    if (!d.active && Math.abs(dx) > HSC_DRAG_THRESHOLD) {
      d.active = true;
      try {
        this._viewport.setPointerCapture(e.pointerId);
      } catch (err) {
        /* capture is optional */
      }
      this._viewport.classList.add("dragging");
    }
    if (d.active) {
      this._viewport.scrollLeft = d.left + dx;
      e.preventDefault();
    }
  }

  _onPointerUp(e) {
    const d = this._drag;
    if (!d || e.pointerId !== d.id) return;
    this._drag = null;
    this._viewport.classList.remove("dragging");
    if (d.active) {
      /* Swallow the click the browser sends right after a drag. The flag also
         clears on the next press, so a real click is never lost. */
      this._suppressClick = true;
      setTimeout(() => {
        this._suppressClick = false;
      }, 300);
    }
  }

  _bindEdge(el, dir) {
    let state = null;
    el.addEventListener("pointerdown", (e) => {
      this._userInteracted = true;
      try {
        el.setPointerCapture(e.pointerId);
      } catch (err) {
        /* capture is optional */
      }
      state = { x: e.clientX, left: this._viewport.scrollLeft, moved: false, id: e.pointerId };
    });
    el.addEventListener("pointermove", (e) => {
      if (!state || e.pointerId !== state.id) return;
      const dx = state.x - e.clientX;
      if (Math.abs(dx) > HSC_EDGE_THRESHOLD) state.moved = true;
      this._viewport.scrollLeft = state.left + dx;
    });
    const end = (e) => {
      if (!state || e.pointerId !== state.id) return;
      if (!state.moved && e.type === "pointerup") {
        const vp = this._viewport;
        vp.scrollBy({ left: dir * vp.clientWidth * 0.8, behavior: "smooth" });
      }
      state = null;
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  }
}

if (!customElements.get("horizontal-scroller-card")) {
  customElements.define("horizontal-scroller-card", HorizontalScrollerCard);
}

/* ------------------------------------------------------------------ editor */

const HSC_LABELS = {
  track_url: "Follow the current URL",
  start: "Start position",
  fade: "Edge fade",
  fade_width: "Fade width (px)",
  keep_spacers: "Keep the end spacing",
  fade_mode: "How the edge fade is drawn",
  item_fade: "Soften the edges of each card (px)",
  background: "Card background",
  height: "Height",
  gesture: "Scroll gesture",
  mouse_drag: "Drag with the mouse",
  snap: "Snap to cards",
  gap: "Gap between cards (px)",
  item_style: "Style of every card",
  active_item_style: "Style of the active card",
  min_width: "Minimum screen width",
  max_width: "Maximum screen width",
  media_query: "Media query",
};

const HSC_HELPERS = {
  track_url: "Match each card's scroller path to the page address and mark the matching card as active.",
  start: "Where the row starts. Centered needs 'Follow the current URL'.",
  fade: "Fade out the row at the left edge, the right edge, both or neither. The spacers are added automatically, and also at an end that is a touch area (see the gesture option).",
  fade_width: "Width of the fade, and of the touch area when scrolling from the edges.",
  fade_mode: "Cards: each card fades at the edges, so blurred card backgrounds keep working. Row: the whole row fades with one mask, but cards inside cannot blur what is behind the row.",
  item_fade: "Fade the outer edge of every card into the background by this many pixels. 0 is off.",
  keep_spacers: "Keep the spacing at the faded or touch ends even when everything fits, so a short row lines up with a long one.",
  background: "Turn off to remove the card background, border and shadow.",
  height: "'auto' fits the tallest item, or enter pixels or any CSS length.",
  gesture: "Scroll from anywhere in the row, or only by dragging or tapping the faded ends (both, or just the left or right one).",
  mouse_drag: "Let a mouse drag scroll the row (touch always scrolls natively).",
  snap: "Settle on a card after a scroll.",
  gap: "Space between cards.",
  item_style: "CSS declarations for the wrapper around every card, for example padding: 4px;",
  active_item_style: "CSS declarations for the wrapper around the active card (needs 'Follow the current URL').",
  min_width: "Pixels or any CSS length. The condition holds when the screen is at least this wide.",
  max_width: "Pixels or any CSS length. The condition holds when the screen is at most this wide.",
  media_query: "Optional CSS media query, such as (orientation: landscape). At least one of the three is needed.",
};

/* What the settings form edits: every option of the table, and the two styles. */
const HSC_FORM_DEFAULTS = Object.freeze({ ...HSC_DEFAULTS, item_style: "", active_item_style: "" });
const HSC_FORM_KEYS = Object.keys(HSC_FORM_DEFAULTS);

function hscSelect(options) {
  return { select: { mode: "dropdown", options } };
}

class HorizontalScrollerCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = { type: "custom:horizontal-scroller-card" };
    this._hass = null;
    this._lastItemsJson = null;
    this._built = false;
    this._lovelace = null;
    this._selected = 0;
    this._guiMode = true;
    this._guiAvailable = true;
    this._cardKey = null;
  }

  set lovelace(lovelace) {
    this._lovelace = lovelace;
    if (this._cardEditor) this._cardEditor.lovelace = lovelace;
    if (this._picker) this._picker.lovelace = lovelace;
  }

  setConfig(config) {
    this._config = config || { type: "custom:horizontal-scroller-card" };
    if (!this._built) this._build();
    this._refresh();
  }

  set hass(hass) {
    this._hass = hass;
    if (this._form) this._form.hass = hass;
    if (this._itemForm) this._itemForm.hass = hass;
    if (this._cardEditor) this._cardEditor.hass = hass;
    if (this._picker) this._picker.hass = hass;
    if (this._yaml) this._yaml.hass = hass;
    if (this._visEl) this._visEl.hass = hass;
    if (this._condBox) this._condBox.querySelectorAll("ha-form").forEach((f) => (f.hass = hass));
  }

  /* The form always shows the effective value: the saved value or the default. */
  _formData() {
    const data = {};
    for (const key of HSC_FORM_KEYS) {
      const v = this._config[key];
      data[key] = v === undefined || v === null ? HSC_FORM_DEFAULTS[key] : v;
    }
    return data;
  }

  _schema(data, withStyle = true) {
    const behavior = [{ name: "track_url", selector: { boolean: {} } }];
    if (data.track_url) {
      behavior.push({
        name: "start",
        selector: hscSelect([
          { value: "left", label: "Left" },
          { value: "center", label: "Centered on the active item" },
        ]),
      });
    }
    behavior.push({
      name: "gesture",
      selector: hscSelect([
        { value: "anywhere", label: "Scroll from anywhere" },
        { value: "edges", label: "Scroll from both faded ends only" },
        { value: "left", label: "Scroll from the left end only" },
        { value: "right", label: "Scroll from the right end only" },
      ]),
    });
    if (data.gesture === "anywhere") {
      behavior.push({ name: "mouse_drag", selector: { boolean: {} } });
    }
    behavior.push({ name: "snap", selector: { boolean: {} } });

    const appearance = [
      {
        name: "fade",
        selector: hscSelect([
          { value: "none", label: "None" },
          { value: "left", label: "Left" },
          { value: "right", label: "Right" },
          { value: "both", label: "Both sides" },
        ]),
      },
    ];
    if (data.fade !== "none" || data.gesture !== "anywhere") {
      appearance.push({
        name: "fade_width",
        selector: { number: { min: 0, max: 300, mode: "box", unit_of_measurement: "px" } },
      });
    }
    if (data.fade !== "none") {
      appearance.push({
        name: "fade_mode",
        selector: hscSelect([
          { value: "items", label: "Cards" },
          { value: "viewport", label: "Row" },
        ]),
      });
    }
    if (data.fade !== "none" || data.gesture !== "anywhere") {
      appearance.push({ name: "keep_spacers", selector: { boolean: {} } });
    }
    appearance.push({
      name: "gap",
      selector: { number: { min: 0, max: 100, mode: "box", unit_of_measurement: "px" } },
    });
    appearance.push({
      name: "item_fade",
      selector: { number: { min: 0, max: 60, mode: "box", unit_of_measurement: "px" } },
    });
    appearance.push({ name: "height", selector: { text: {} } });
    appearance.push({ name: "background", selector: { boolean: {} } });

    /* Nameless expandable groups write their fields straight into the top-level data. */
    const groups = [
      { type: "expandable", title: "Behavior", icon: "mdi:gesture-swipe-horizontal", schema: behavior },
      { type: "expandable", title: "Appearance", icon: "mdi:palette-outline", schema: appearance },
    ];
    if (withStyle) {
      groups.push({
        type: "expandable",
        title: "Style",
        icon: "mdi:code-braces",
        schema: [
          { name: "item_style", selector: { text: { multiline: true } } },
          { name: "active_item_style", selector: { text: { multiline: true } } },
        ],
      });
    }
    return groups;
  }

  _label = (schema) => HSC_LABELS[schema.name] || schema.name;

  _helper = (schema) => {
    const help = HSC_HELPERS[schema.name];
    if (!help) return undefined;
    const d = HSC_FORM_DEFAULTS[schema.name];
    return d === undefined || d === "" ? help : `${help} (Default: ${d})`;
  };

  _build() {
    this._built = true;
    this.shadowRoot.innerHTML = `
      <style>
        .section { margin-top: 16px; }
        .title { font-weight: 500; margin-bottom: 4px; }
        .help { color: var(--secondary-text-color); font-size: 12px; margin-bottom: 8px; }
        textarea { width: 100%; min-height: 160px; box-sizing: border-box; font-family: monospace; }
        .tabs { display: flex; align-items: center; border-bottom: 1px solid var(--divider-color); overflow-x: auto; }
        .tab { appearance: none; background: none; border: 0; border-bottom: 2px solid transparent; color: var(--secondary-text-color); font: inherit; font-weight: 500; padding: 12px 16px; cursor: pointer; flex: 0 0 auto; }
        .tab.active { color: var(--primary-color); border-bottom-color: var(--primary-color); }
        .tab.add { margin-left: auto; padding: 8px 12px; }
        .toolbar { display: flex; align-items: center; justify-content: flex-end; gap: 4px; padding: 8px 0; color: var(--secondary-text-color); }
        .toolbar .grow { flex: 1; }
        .toolbar button, .tab.add { color: var(--secondary-text-color); }
        .iconbtn { appearance: none; background: none; border: 0; border-radius: 50%; width: 40px; height: 40px; padding: 0; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; color: inherit; }
        .iconbtn:hover { background: var(--secondary-background-color); }
        .iconbtn[disabled] { opacity: 0.35; cursor: default; pointer-events: none; }
        .cardeditor { margin-top: 4px; }
        .itemform { display: block; }
        .optpanel, .condpanel { display: block; margin-top: 16px; }
        .inner { padding: 8px 12px 12px; }
        .subtitle { font-weight: 500; margin: 16px 0 4px; }
        .cond { border-top: 1px solid var(--divider-color); padding-top: 8px; margin-top: 8px; }
        .cond:first-child { border-top: 0; margin-top: 0; padding-top: 0; }
        .condhead { display: flex; align-items: center; justify-content: space-between; font-weight: 500; }
        .addcond { margin-top: 12px; padding: 8px 16px; border-radius: 8px; border: 1px solid var(--primary-color); background: none; color: var(--primary-color); font: inherit; cursor: pointer; }
        [hidden] { display: none !important; }
        .typeform { margin-top: 8px; }
        .typeform button { margin-top: 8px; padding: 8px 16px; border-radius: 8px; border: 1px solid var(--primary-color); background: none; color: var(--primary-color); font: inherit; cursor: pointer; }
        .error { color: var(--error-color, #db4437); font-size: 12px; }
      </style>
      <ha-form></ha-form>
      <ha-expansion-panel class="condpanel" outlined header="Conditions">
        <ha-icon slot="leading-icon" icon="mdi:monitor-cellphone"></ha-icon>
        <div class="inner">
          <div class="help">Change options while the screen matches, for example no fades on a phone. Only the options you change in a condition are saved.</div>
          <div class="conds"></div>
          <button class="addcond" type="button">Add condition</button>
        </div>
      </ha-expansion-panel>
      <div class="section">
        <div class="title">Cards</div>
        <div id="items"></div>
        <div class="error" id="error"></div>
      </div>`;
    this._form = this.shadowRoot.querySelector("ha-form");
    this._form.computeLabel = this._label;
    this._form.computeHelper = this._helper;
    this._form.addEventListener("value-changed", (ev) => this._formChanged(ev));
    if (this._hass) this._form.hass = this._hass;

    this._holder = this.shadowRoot.querySelector("#items");
    this._condBox = this.shadowRoot.querySelector(".conds");
    this._condKey = null;
    this.shadowRoot.querySelector(".addcond").addEventListener("click", () => this._addCondition());
  }

  /* One tab per card, each with its own visual editor (like the stack cards), when Home Assistant's
     card editor is available. Otherwise the cards are one YAML list. */
  _useCardEditor() {
    return !!customElements.get("hui-card-element-editor");
  }

  _buildFallback() {
    const holder = this._holder;
    holder.innerHTML = '<div class="help">A list of cards. Add <code>scroller:</code> with <code>path:</code> (for URL tracking) or <code>width:</code> to a card to set it for the row.</div>';
    this._cardEditor = null;
    this._picker = null;
    if (customElements.get("ha-yaml-editor")) {
      this._yaml = document.createElement("ha-yaml-editor");
      this._yaml.addEventListener("value-changed", (ev) => this._itemsChanged(ev));
      if (this._hass) this._yaml.hass = this._hass;
      holder.appendChild(this._yaml);
    } else {
      this._area = document.createElement("textarea");
      this._area.addEventListener("change", () => {
        try {
          this._itemsChanged({ stopPropagation() {}, detail: { value: JSON.parse(this._area.value) } });
        } catch (err) {
          this.shadowRoot.querySelector("#error").textContent = "Cards must be valid JSON here.";
        }
      });
      holder.appendChild(this._area);
    }
    this._mode = "fallback";
  }

  _buildCards() {
    this._holder.innerHTML = `
      <div class="tabs"></div>
      <div class="toolbar"></div>
      <div class="cardeditor"></div>
      <ha-expansion-panel class="optpanel" outlined header="Scroller options for this card">
        <ha-icon slot="leading-icon" icon="mdi:view-carousel-outline"></ha-icon>
        <div class="inner">
          <div class="title" id="opttitle">Scroller options for this card</div>
          <ha-form class="itemform"></ha-form>
          <div class="subtitle">Visibility</div>
          <div class="visbox"></div>
        </div>
      </ha-expansion-panel>`;
    this._optPanel = this._holder.querySelector(".optpanel");
    this._visBox = this._holder.querySelector(".visbox");
    this._visEl = null;
    this._visMode = null;
    this._optKey = null;
    this._holder.querySelector("#opttitle").hidden = !!customElements.get("ha-expansion-panel");
    this._tabsEl = this._holder.querySelector(".tabs");
    this._toolbarEl = this._holder.querySelector(".toolbar");
    this._itemForm = this._holder.querySelector(".itemform");
    this._itemForm.computeLabel = (schema) => ({ width: "Width in the row", path: "Path (for URL tracking)" }[schema.name] || schema.name);
    this._itemForm.computeHelper = (schema) =>
      ({
        width: "Pixels or any CSS length. Leave empty for the card's own width.",
        path: "The page this card goes to. The card is marked active when the address matches.",
      }[schema.name]);
    this._itemForm.schema = [
      { name: "width", selector: { text: {} } },
      { name: "path", selector: { text: {} } },
    ];
    this._itemForm.addEventListener("value-changed", (ev) => this._itemOptionsChanged(ev));
    if (this._hass) this._itemForm.hass = this._hass;
    this._editorHolder = this._holder.querySelector(".cardeditor");
    this._yaml = null;
    this._area = null;
    this._cardKey = null;
    this._mode = "cards";
  }

  _cards() {
    return Array.isArray(this._config.cards) ? this._config.cards : [];
  }

  _split(entry) {
    const { scroller, ...card } = entry || {};
    return { card, options: scroller && typeof scroller === "object" ? scroller : {} };
  }

  _join(card, options) {
    const clean = {};
    for (const [k, v] of Object.entries(options || {})) {
      if (v !== undefined && v !== null && v !== "") clean[k] = v;
    }
    return Object.keys(clean).length ? { ...card, scroller: clean } : { ...card };
  }

  _renderCards() {
    const cards = this._cards();
    if (this._selected > cards.length) this._selected = cards.length;
    if (this._selected < 0) this._selected = 0;
    const sel = this._selected;
    const adding = sel >= cards.length;

    this._tabsEl.innerHTML = "";
    cards.forEach((_, i) => {
      const b = document.createElement("button");
      b.className = `tab${i === sel ? " active" : ""}`;
      b.textContent = String(i + 1);
      b.addEventListener("click", () => this._select(i));
      this._tabsEl.appendChild(b);
    });
    const add = document.createElement("button");
    add.className = `tab add${adding ? " active" : ""}`;
    add.title = "Add card";
    add.innerHTML = '<ha-icon icon="mdi:plus"></ha-icon>';
    add.addEventListener("click", () => this._select(cards.length));
    this._tabsEl.appendChild(add);

    this._toolbarEl.innerHTML = "";
    this._optPanel.hidden = adding;
    if (adding) {
      this._renderCardEditor(null);
      return;
    }
    const btn = (icon, title, action, disabled) => {
      const b = document.createElement("button");
      b.className = "iconbtn";
      b.title = title;
      b.disabled = !!disabled;
      b.innerHTML = `<ha-icon icon="${icon}"></ha-icon>`;
      b.addEventListener("click", action);
      this._toolbarEl.appendChild(b);
      return b;
    };
    const toggle = btn(this._guiMode ? "mdi:code-braces" : "mdi:list-box-outline", this._guiMode ? "Show code editor" : "Show visual editor", () => {
      if (this._cardEditor && this._cardEditor.toggleMode) this._cardEditor.toggleMode();
    }, !this._guiAvailable);
    toggle.classList.add("toggle");
    const grow = document.createElement("span");
    grow.className = "grow";
    this._toolbarEl.appendChild(grow);
    btn("mdi:arrow-left", "Move before", () => this._move(-1), sel === 0).classList.add("prev");
    btn("mdi:arrow-right", "Move after", () => this._move(1), sel === cards.length - 1).classList.add("next");
    btn("mdi:content-copy", "Copy", () => this._copy()).classList.add("copy");
    btn("mdi:content-cut", "Cut", () => this._cut()).classList.add("cut");
    btn("mdi:delete", "Delete", () => this._delete()).classList.add("delete");

    const { card, options } = this._split(cards[sel]);
    this._itemForm.data = { width: options.width ?? "", path: options.path ?? "" };
    this._renderVisibility(card);
    const optKey = `${sel}:${this._generation || 0}`;
    if (this._optKey !== optKey) {
      this._optKey = optKey;
      this._optPanel.expanded = Object.keys(options).length > 0 || (Array.isArray(card.visibility) && card.visibility.length > 0);
    }
    this._renderCardEditor(card);
  }

  /* Home Assistant's own visibility editor when it is there (it is in the dashboard's card dialog),
     otherwise the list as YAML. It edits this card's `visibility`, which lives on the card, not under `scroller`. */
  _renderVisibility(card) {
    const mode = customElements.get("hui-card-visibility-editor") ? "hui" : "yaml";
    if (!this._visEl || this._visMode !== mode) {
      this._visBox.innerHTML = "";
      this._visMode = mode;
      if (mode === "hui") {
        this._visEl = document.createElement("hui-card-visibility-editor");
        this._visEl.addEventListener("value-changed", (ev) => this._visibilityChanged(ev));
      } else if (customElements.get("ha-yaml-editor")) {
        this._visEl = document.createElement("ha-yaml-editor");
        this._visEl.addEventListener("value-changed", (ev) => {
          if (ev.detail && ev.detail.isValid === false) return;
          this._visibilityChanged(ev);
        });
      } else {
        this._visEl = document.createElement("textarea");
        this._visEl.addEventListener("change", () => {
          try {
            this._visibilityChanged({ stopPropagation() {}, detail: { value: JSON.parse(this._visEl.value || "[]") } });
          } catch (err) {
            /* not JSON yet */
          }
        });
      }
      this._visBox.appendChild(this._visEl);
      this._visJson = null;
    }
    const el = this._visEl;
    if (this._hass) el.hass = this._hass;
    if (mode === "hui") {
      el.config = card;
      return;
    }
    const list = Array.isArray(card.visibility) ? card.visibility : [];
    const json = JSON.stringify(list);
    if (json === this._visJson) return;
    this._visJson = json;
    if (el.tagName === "TEXTAREA") el.value = JSON.stringify(list, null, 2);
    else el.defaultValue = list;
  }

  _visibilityChanged(ev) {
    ev.stopPropagation();
    const v = ev.detail && ev.detail.value;
    const list = Array.isArray(v) ? v : v && Array.isArray(v.visibility) ? v.visibility : [];
    const cards = this._cards().slice();
    const { card, options } = this._split(cards[this._selected]);
    const next = { ...card };
    if (list.length) next.visibility = list;
    else delete next.visibility;
    cards[this._selected] = this._join(next, options);
    this._visJson = JSON.stringify(list);
    /* The card's own editor keeps its copy of the card, so it has to be shown the new one. */
    this._emittedJson = null;
    this._lastItemsJson = JSON.stringify(cards);
    this._fire({ ...this._config, cards });
  }

  _renderCardEditor(card) {
    const key = `${this._selected}:${this._generation || 0}`;
    const json = card ? JSON.stringify(card) : "";
    if (this._cardKey === key && this._cardJson === json) return;
    if (this._cardKey === key && card && json === this._emittedJson) {
      this._cardJson = json;
      return;
    }
    this._cardKey = key;
    this._cardJson = json;
    this._editorHolder.innerHTML = "";
    this._cardEditor = null;
    this._picker = null;
    if (!card) {
      const holder = this._editorHolder;
      const make = () => {
        if (this._cardKey !== key) return;
        holder.innerHTML = "";
        const picker = document.createElement("hui-card-picker");
        picker.hass = this._hass;
        if (this._lovelace) picker.lovelace = this._lovelace;
        picker.addEventListener("config-changed", (ev) => this._picked(ev));
        this._picker = picker;
        holder.appendChild(picker);
      };
      if (customElements.get("hui-card-picker")) make();
      else {
        holder.innerHTML = '<div class="help">Loading the card picker...</div>';
        this._loadPicker().then((ok) => {
          if (this._cardKey !== key) return;
          if (ok) make();
          else this._typeFallback(holder);
        });
      }
      return;
    }
    this._guiMode = true;
    this._guiAvailable = true;
    const ed = document.createElement("hui-card-element-editor");
    ed.hass = this._hass;
    if (this._lovelace) ed.lovelace = this._lovelace;
    ed.value = card;
    ed.addEventListener("config-changed", (ev) => this._cardChanged(ev));
    ed.addEventListener("GUImode-changed", (ev) => {
      ev.stopPropagation();
      const d = ev.detail || {};
      this._guiMode = d.guiMode !== false;
      this._guiAvailable = d.guiModeAvailable !== false;
      this._syncToggle();
    });
    this._cardEditor = ed;
    this._editorHolder.appendChild(ed);
  }

  /* Home Assistant only defines hui-card-picker once an editor that uses it has loaded (the stack card
     editors do), so ask for one of those first. */
  async _loadPicker() {
    if (customElements.get("hui-card-picker")) return true;
    try {
      const helpers = await window.loadCardHelpers();
      const stack = await helpers.createCardElement({ type: "vertical-stack", cards: [] });
      if (stack && stack.constructor && stack.constructor.getConfigElement) await stack.constructor.getConfigElement();
    } catch (err) {
      /* fall through to the wait below */
    }
    if (customElements.get("hui-card-picker")) return true;
    await Promise.race([customElements.whenDefined("hui-card-picker"), new Promise((r) => setTimeout(r, 3000))]);
    return !!customElements.get("hui-card-picker");
  }

  /* No picker available: add a card by its type, then edit it like any other. */
  _typeFallback(holder) {
    holder.innerHTML = '<div class="help">The card picker did not load. Enter the card type, for example <code>entities</code> or <code>custom:entity-control-card</code>.</div><div class="typeform"><input type="text" class="typeinput" placeholder="Card type"><br><button type="button" class="typeadd">Add card</button></div>';
    const input = holder.querySelector(".typeinput");
    holder.querySelector(".typeadd").addEventListener("click", () => {
      const t = input.value.trim();
      if (!t) return;
      this._picked({ stopPropagation() {}, detail: { config: { type: t } } });
    });
  }

  _syncToggle() {
    const t = this._toolbarEl && this._toolbarEl.querySelector(".toggle");
    if (!t) return;
    t.disabled = !this._guiAvailable;
    t.title = this._guiMode ? "Show code editor" : "Show visual editor";
    t.innerHTML = `<ha-icon icon="${this._guiMode ? "mdi:code-braces" : "mdi:list-box-outline"}"></ha-icon>`;
  }

  _select(i) {
    this._selected = i;
    this._guiMode = true;
    this._guiAvailable = true;
    this._generation = (this._generation || 0) + 1;
    this._cardKey = null;
    this._renderCards();
  }

  _setCards(cards, select) {
    this._generation = (this._generation || 0) + 1;
    if (select !== undefined) this._selected = select;
    this._cardKey = null;
    this._lastItemsJson = JSON.stringify(cards);
    this._fire({ ...this._config, cards });
  }

  _cardChanged(ev) {
    ev.stopPropagation();
    const d = ev.detail || {};
    if (!d.config) return;
    if (d.guiModeAvailable !== undefined && d.guiModeAvailable !== this._guiAvailable) {
      this._guiAvailable = d.guiModeAvailable;
      this._syncToggle();
    }
    const cards = this._cards().slice();
    const { options } = this._split(cards[this._selected]);
    cards[this._selected] = this._join(d.config, options);
    this._emittedJson = JSON.stringify(d.config);
    this._lastItemsJson = JSON.stringify(cards);
    this._fire({ ...this._config, cards });
  }

  _itemOptionsChanged(ev) {
    ev.stopPropagation();
    const value = ev.detail && ev.detail.value;
    if (!value) return;
    const cards = this._cards().slice();
    const { card } = this._split(cards[this._selected]);
    const options = {};
    const width = typeof value.width === "string" ? value.width.trim() : value.width;
    if (width !== "" && width !== undefined && width !== null) options.width = /^\d+(\.\d+)?$/.test(String(width)) ? Number(width) : width;
    if (value.path) options.path = value.path;
    cards[this._selected] = this._join(card, options);
    this._lastItemsJson = JSON.stringify(cards);
    this._fire({ ...this._config, cards });
  }

  _picked(ev) {
    ev.stopPropagation();
    const config = ev.detail && ev.detail.config;
    if (!config) return;
    const cards = this._cards().concat([config]);
    this._setCards(cards, cards.length - 1);
  }

  _move(dir) {
    const cards = this._cards().slice();
    const from = this._selected;
    const to = from + dir;
    if (to < 0 || to >= cards.length) return;
    [cards[from], cards[to]] = [cards[to], cards[from]];
    this._setCards(cards, to);
  }

  _copy() {
    try {
      const { card } = this._split(this._cards()[this._selected]);
      sessionStorage.setItem("dashboardCardClipboard", JSON.stringify(card));
    } catch (err) {
      /* the clipboard is optional */
    }
  }

  _cut() {
    this._copy();
    this._delete();
  }

  _delete() {
    const cards = this._cards().slice();
    cards.splice(this._selected, 1);
    this._setCards(cards, Math.max(0, this._selected - 1));
  }

  _refresh() {
    const data = this._formData();
    this._form.data = data;
    this._form.schema = this._schema(data);
    this._renderConds();
    const wantCards = this._useCardEditor();
    if (!this._mode || (wantCards && this._mode !== "cards") || (!wantCards && this._mode !== "fallback")) {
      if (wantCards) this._buildCards();
      else this._buildFallback();
    }
    if (this._mode === "cards") {
      this._renderCards();
      return;
    }
    const items = this._config.cards || [];
    const json = JSON.stringify(items);
    if (json !== this._lastItemsJson) {
      this._lastItemsJson = json;
      if (this._yaml) this._yaml.defaultValue = items;
      if (this._area) this._area.value = JSON.stringify(items, null, 2);
    }
  }

  _conds() {
    return Array.isArray(this._config.conditions) ? this._config.conditions : [];
  }

  _setConds(list) {
    const out = { ...this._config };
    if (list.length) out.conditions = list;
    else delete out.conditions;
    this._fire(out);
  }

  _addCondition() {
    /* A condition needs a width or query and at least one option, so start with one that changes nothing. */
    const base = this._formData();
    this._setConds(this._conds().concat([{ condition: "screen", max_width: 767, options: { gap: base.gap } }]));
  }

  _renderConds() {
    const box = this._condBox;
    if (!box) return;
    const conds = this._conds();
    const key = conds.map((c) => (c && c.condition === "screen" ? "s" : "o")).join("");
    if (key !== this._condKey || box.children.length !== conds.length) {
      this._condKey = key;
      box.innerHTML = "";
      conds.forEach((c) => {
        const el = document.createElement("div");
        el.className = "cond";
        if (!c || c.condition !== "screen") {
          el.innerHTML = '<div class="condhead"><span>Condition (not editable here)</span><button class="iconbtn del" type="button" title="Delete"><ha-icon icon="mdi:delete"></ha-icon></button></div><div class="help">Only screen conditions can be edited here. Edit this one in YAML.</div>';
        } else {
          el.innerHTML = '<div class="condhead"><span class="num"></span><button class="iconbtn del" type="button" title="Delete"><ha-icon icon="mdi:delete"></ha-icon></button></div><ha-form class="screenform"></ha-form><div class="subtitle">Then use</div><ha-form class="optform"></ha-form>';
          const screen = el.querySelector(".screenform");
          screen.computeLabel = this._label;
          screen.computeHelper = this._helper;
          screen.schema = [
            { name: "min_width", selector: { text: {} } },
            { name: "max_width", selector: { text: {} } },
            { name: "media_query", selector: { text: {} } },
          ];
          screen.addEventListener("value-changed", (ev) => this._screenChanged(el, ev));
          const opts = el.querySelector(".optform");
          opts.computeLabel = this._label;
          opts.computeHelper = this._helper;
          opts.addEventListener("value-changed", (ev) => this._condOptionsChanged(el, ev));
        }
        el.querySelector(".del").addEventListener("click", () => {
          const list = this._conds().slice();
          list.splice([...box.children].indexOf(el), 1);
          this._setConds(list);
        });
        box.appendChild(el);
      });
    }
    const base = this._formData();
    conds.forEach((c, i) => {
      const el = box.children[i];
      if (!c || c.condition !== "screen") return;
      el.querySelector(".num").textContent = `Condition ${i + 1}`;
      el.querySelector(".screenform").data = { min_width: c.min_width ?? "", max_width: c.max_width ?? "", media_query: c.media_query ?? "" };
      const eff = { ...base };
      for (const [k, v] of Object.entries(c.options || {})) {
        if (k in HSC_DEFAULTS) eff[k] = v === null || v === undefined ? HSC_DEFAULTS[k] : v;
      }
      const opts = el.querySelector(".optform");
      opts.data = eff;
      opts.schema = this._schema(eff, false);
      if (this._hass) {
        opts.hass = this._hass;
        el.querySelector(".screenform").hass = this._hass;
      }
    });
  }

  _screenChanged(el, ev) {
    ev.stopPropagation();
    const value = ev.detail && ev.detail.value;
    if (!value) return;
    const list = this._conds().slice();
    const i = [...this._condBox.children].indexOf(el);
    const c = { ...list[i] };
    for (const key of ["min_width", "max_width"]) {
      const v = typeof value[key] === "string" ? value[key].trim() : value[key];
      if (v === "" || v === undefined || v === null) delete c[key];
      else c[key] = /^\d+(\.\d+)?$/.test(String(v)) ? Number(v) : v;
    }
    const mq = typeof value.media_query === "string" ? value.media_query.trim() : "";
    if (mq) c.media_query = mq;
    else delete c.media_query;
    if (!["min_width", "max_width", "media_query"].some((k) => c[k] !== undefined)) {
      /* The card needs one of them: put the old values back. */
      this._refresh();
      return;
    }
    list[i] = c;
    this._setConds(list);
  }

  _condOptionsChanged(el, ev) {
    ev.stopPropagation();
    const value = ev.detail && ev.detail.value;
    if (!value) return;
    const list = this._conds().slice();
    const i = [...this._condBox.children].indexOf(el);
    const c = { ...list[i] };
    const options = { ...(c.options || {}) };
    const base = this._formData();
    const prev = { ...base };
    for (const [k, v] of Object.entries(options)) {
      if (k in HSC_DEFAULTS) prev[k] = v === null || v === undefined ? HSC_DEFAULTS[k] : v;
    }
    for (const k of Object.keys(HSC_DEFAULTS)) {
      let nv = value[k];
      if (nv === "" || nv === null) nv = HSC_DEFAULTS[k];
      if (nv === undefined || nv === prev[k]) continue;
      /* Back to the scroller's own value drops the override, but a condition keeps at least one option. */
      if (nv === base[k] && k in options && Object.keys(options).length > 1) delete options[k];
      else options[k] = nv;
    }
    c.options = options;
    list[i] = c;
    this._setConds(list);
  }

  _formChanged(ev) {
    ev.stopPropagation();
    const value = ev.detail && ev.detail.value;
    if (!value) return;
    const out = { ...this._config };
    for (const key of HSC_FORM_KEYS) delete out[key];
    for (const key of HSC_FORM_KEYS) {
      const v = value[key];
      if (v !== undefined && v !== null && v !== "" && v !== HSC_FORM_DEFAULTS[key]) out[key] = v;
    }
    this._fire(out);
  }

  _itemsChanged(ev) {
    ev.stopPropagation();
    const detail = ev.detail || {};
    if (detail.isValid === false) return;
    const value = detail.value;
    const error = this.shadowRoot.querySelector("#error");
    if (!Array.isArray(value)) {
      error.textContent = "Cards must be a list.";
      return;
    }
    error.textContent = "";
    this._lastItemsJson = JSON.stringify(value);
    this._fire({ ...this._config, cards: value });
  }

  _fire(config) {
    this._config = config;
    this.dispatchEvent(
      new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true })
    );
    this._refresh();
  }
}

if (!customElements.get("horizontal-scroller-card-editor")) {
  customElements.define("horizontal-scroller-card-editor", HorizontalScrollerCardEditor);
}

window.customCards = window.customCards || [];
if (!window.customCards.some((c) => c.type === "horizontal-scroller-card")) {
  window.customCards.push({
    type: "horizontal-scroller-card",
    name: "Horizontal Scroller Card",
    description:
      "Lay any cards out in one horizontally scrolling row with edge fades, URL tracking and an edges-only scroll gesture.",
    documentationURL: "https://github.com/wmandra/lovelace-horizontal-scroller-card",
  });
}

console.info(
  `%c HORIZONTAL-SCROLLER-CARD %c v${HSC_VERSION} `,
  "color: white; background: #3b82f6; font-weight: 700;",
  "color: #3b82f6; background: white; font-weight: 700;"
);
