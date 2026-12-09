// Vitest global setup: initialize i18n synchronously so t() resolves inside
// components under test. Uses the English resources so existing English
// assertions keep working; without this, t("key") renders the key literal.
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { vi } from "vitest";
import en from "./locales/en.json";

// Leafer needs a real Canvas 2D context; jsdom does not provide one. Stub the
// engine so ImageCanvasPreview chrome (grid/zoom) can still be unit-tested.
vi.mock("leafer-ui", () => {
  class FakeNode {
    children: FakeNode[] = [];
    width = 0;
    height = 0;
    x = 0;
    y = 0;
    url = "";
    add(child: FakeNode) {
      this.children.push(child);
    }
    remove(child: FakeNode) {
      this.children = this.children.filter((c) => c !== child);
    }
    on() {}
    off() {}
    setStyle() {
      return this;
    }
    moveTo() {
      return this;
    }
    lineTo() {
      return this;
    }
    clear() {}
    getInnerPoint(pt: { x: number; y: number }) {
      return pt;
    }
  }
  class FakeApp {
    config: { move: Record<string, unknown> } = { move: {} };
    editor = {
      cancel: vi.fn(),
      visible: false,
      hittable: false,
      target: undefined as unknown,
      config: { lockRatio: true },
      flip: vi.fn(),
      rotateOf: vi.fn(),
      updateEditTool: vi.fn(),
    };
    tree = {
      zoomLayer: { scale: 1 },
      add: (n: FakeNode) => n,
      zoom: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    };
    destroy = vi.fn();
  }
  return {
    App: FakeApp,
    Rect: class extends FakeNode {},
    Image: class extends FakeNode {},
    Group: class extends FakeNode {},
    Box: class extends FakeNode {},
    Pen: class extends FakeNode {},
    Ellipse: class extends FakeNode {},
    ImageEvent: { LOADED: "loaded", LOAD: "load", ERROR: "error" },
    ZoomEvent: { ZOOM: "zoom", BEFORE_ZOOM: "before_zoom" },
    MoveEvent: { MOVE: "move", BEFORE_MOVE: "before_move" },
    PointerEvent: { DOWN: "pointer.down", MOVE: "pointer.move", UP: "pointer.up" },
  };
});
vi.mock("@leafer-in/viewport", () => ({}));
vi.mock("@leafer-in/view", () => ({}));
vi.mock("@leafer-in/editor", () => ({}));
vi.mock("@leafer-in/resize", () => ({}));

i18n.use(initReactI18next).init({
  resources: { en: { translation: en } },
  lng: "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
  returnNull: false,
});

// Contenteditable selection / tip placement may call Range#getBoundingClientRect —
// jsdom's Range stub omits geometry APIs and throws without this polyfill.
const emptyRect = (): DOMRect =>
  ({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    toJSON() {
      return this;
    },
  }) as DOMRect;

if (typeof Range !== "undefined") {
  if (typeof Range.prototype.getBoundingClientRect !== "function") {
    Range.prototype.getBoundingClientRect = emptyRect;
  }
  if (typeof Range.prototype.getClientRects !== "function") {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {},
      }) as DOMRectList;
  }
}
