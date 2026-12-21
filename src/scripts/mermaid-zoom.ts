/**
 * Mermaid 图表点击放大
 *
 * 点击 inline SVG 后弹出全屏蒙层，克隆 SVG 居中显示，支持拖拽平移、
 * 滚轮/双指缩放、双击复位；点击蒙层背景或 ESC 关闭。
 * 全程不修改父页面 body 样式、不锁定页面滚动。
 */

const SELECTOR = ".app-prose svg[id^='mermaid-']";
const MIN_SCALE = 0.8;
const MAX_SCALE = 5;
const WHEEL_ZOOM_SPEED = 0.0015;

interface Point {
  x: number;
  y: number;
}

interface ActiveState {
  overlay: HTMLDivElement;
  svg: SVGSVGElement;
  close: () => void;
}

let active: ActiveState | null = null;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function setup(): void {
  document.querySelectorAll<SVGSVGElement>(SELECTOR).forEach(svg => {
    if (svg.dataset.zoomBound) return;
    svg.dataset.zoomBound = "1";
    svg.style.cursor = "zoom-in";
    svg.addEventListener("click", () => open(svg));
  });
}

function open(src: SVGSVGElement): void {
  if (active) return;

  const overlay = document.createElement("div");
  overlay.className = "mermaid-zoom-overlay";

  const clone = src.cloneNode(true) as SVGSVGElement;
  clone.removeAttribute("style");
  clone.removeAttribute("data-zoom-bound");
  clone.classList.add("mermaid-zoom-svg");

  overlay.appendChild(clone);
  document.body.appendChild(overlay);

  // ===== 平移 / 缩放状态 =====
  const transform = { x: 0, y: 0, scale: 1 };
  const apply = () => {
    clone.style.transform = `translate3d(${transform.x}px, ${transform.y}px, 0) scale(${transform.scale})`;
  };
  apply();

  const centerOf = (): Point => {
    const rect = clone.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };

  /** 以屏幕坐标 (cx, cy) 为锚点缩放，保持锚点下的内容不移动 */
  const zoomAround = (cx: number, cy: number, factor: number) => {
    const next = clamp(transform.scale * factor, MIN_SCALE, MAX_SCALE);
    const ratio = next / transform.scale;
    if (ratio === 1) return;
    const center = centerOf();
    transform.x -= (cx - center.x) * (ratio - 1);
    transform.y -= (cy - center.y) * (ratio - 1);
    transform.scale = next;
    apply();
  };

  const pointers = new Map<number, Point>();
  let drag: {
    start: Point;
    origin: { x: number; y: number };
  } | null = null;
  let lastTap: { time: number; x: number; y: number } | null = null;
  let pinch: {
    distance: number;
    mid: Point;
    origin: { x: number; y: number };
    scale: number;
    offset: Point;
  } | null = null;
  let backdrop: { pointerId: number; start: Point } | null = null;

  const isOnSvg = (target: EventTarget | null): boolean =>
    target instanceof Node && clone.contains(target);

  const onPointerDown = (e: PointerEvent) => {
    if (!isOnSvg(e.target)) {
      backdrop = { pointerId: e.pointerId, start: { x: e.clientX, y: e.clientY } };
      return;
    }

    e.preventDefault();
    overlay.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1) {
      const p = pointers.values().next().value as Point;
      drag = { start: p, origin: { x: transform.x, y: transform.y } };
      pinch = null;
    } else if (pointers.size === 2) {
      const [a, b] = Array.from(pointers.values());
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const center = centerOf();
      pinch = {
        distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        mid,
        origin: { x: transform.x, y: transform.y },
        scale: transform.scale,
        offset: { x: mid.x - center.x, y: mid.y - center.y },
      };
      drag = null;
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 1 && drag) {
      const p = pointers.values().next().value as Point;
      transform.x = drag.origin.x + (p.x - drag.start.x);
      transform.y = drag.origin.y + (p.y - drag.start.y);
      apply();
    } else if (pointers.size === 2 && pinch) {
      const [a, b] = Array.from(pointers.values());
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const ratio = Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance;
      const nextScale = clamp(pinch.scale * ratio, MIN_SCALE, MAX_SCALE);
      const realRatio = nextScale / pinch.scale;
      transform.scale = nextScale;
      transform.x =
        pinch.origin.x +
        (mid.x - pinch.mid.x) -
        (realRatio - 1) * pinch.offset.x;
      transform.y =
        pinch.origin.y +
        (mid.y - pinch.mid.y) -
        (realRatio - 1) * pinch.offset.y;
      apply();
    }
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (backdrop?.pointerId === e.pointerId) {
      const { start } = backdrop;
      backdrop = null;
      const moved =
        Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8;
      // 点击蒙层空白处关闭；拖动后抬起不误关闭
      if (!moved && e.type === "pointerup") close();
      return;
    }

    if (!pointers.has(e.pointerId)) return;

    // 双击/双触复位：pointerdown 的 preventDefault 会抑制原生 dblclick，这里手动判定
    if (e.type === "pointerup" && drag && pointers.size === 1) {
      const moved =
        Math.hypot(e.clientX - drag.start.x, e.clientY - drag.start.y) > 8;
      if (!moved) {
        const now = performance.now();
        if (
          lastTap &&
          now - lastTap.time < 300 &&
          Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30
        ) {
          transform.x = 0;
          transform.y = 0;
          transform.scale = 1;
          apply();
          lastTap = null;
        } else {
          lastTap = { time: now, x: e.clientX, y: e.clientY };
        }
      }
    }

    pointers.delete(e.pointerId);

    if (pointers.size === 1) {
      const p = pointers.values().next().value as Point;
      drag = { start: p, origin: { x: transform.x, y: transform.y } };
      pinch = null;
    } else if (pointers.size === 0) {
      drag = null;
      pinch = null;
    }
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    zoomAround(e.clientX, e.clientY, Math.exp(-e.deltaY * WHEEL_ZOOM_SPEED));
  };

  // 阻止移动端 touchmove 穿透到下层页面（桌面端 fixed overlay 天然隔离）
  const onTouchMove = (e: TouchEvent) => e.preventDefault();
  overlay.addEventListener("touchmove", onTouchMove, { passive: false });
  overlay.addEventListener("wheel", onWheel, { passive: false });
  overlay.addEventListener("pointerdown", onPointerDown);
  overlay.addEventListener("pointermove", onPointerMove);
  overlay.addEventListener("pointerup", onPointerEnd);
  overlay.addEventListener("pointercancel", onPointerEnd);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };
  document.addEventListener("keydown", onKeyDown);

  // ===== 开关与清理 =====
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    active = null;
    document.removeEventListener("keydown", onKeyDown);
    overlay.classList.remove("mermaid-zoom-overlay--show");
    const onEnd = () => overlay.remove();
    overlay.addEventListener("transitionend", onEnd, { once: true });
    // 兜底移除（用户设置了 reduced-motion 或浏览器未触发 transitionend）
    window.setTimeout(onEnd, 320);
  };

  active = { overlay, svg: clone, close };

  // 强制重排后触发淡入
  requestAnimationFrame(() => {
    overlay.classList.add("mermaid-zoom-overlay--show");
  });
}

// ======== 绑定 ========

document.addEventListener("astro:page-load", setup);
document.addEventListener("astro:after-swap", setup);
document.addEventListener("mermaid:rendered", setup);
document.addEventListener("astro:before-swap", () => active?.close());

if (document.readyState !== "loading") {
  setup();
} else {
  document.addEventListener("DOMContentLoaded", setup);
}

export {};
