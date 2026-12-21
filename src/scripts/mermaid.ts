/**
 * Mermaid 图表客户端懒渲染
 *
 * 构建期只输出 `<pre class="mermaid">` 源码；浏览器端按视口懒加载 mermaid，
 * 仅在图表接近视口时才渲染，并逐个串行执行，避免长页面一次性阻塞主线程。
 */

const SELECTOR = ".app-prose pre.mermaid";
const ROOT_MARGIN = "300px 0px";

type Mermaid = typeof import("mermaid").default;

let mermaidPromise: Promise<Mermaid> | null = null;
let observer: IntersectionObserver | null = null;
let draining = false;
const queue: HTMLElement[] = [];

function loadMermaid(): Promise<Mermaid> {
  mermaidPromise ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      // "base" 让配色由 global.css 中的 CSS token 覆盖驱动，
      // 图表因此无需重渲染即可跟随明暗主题。
      theme: "base",
      fontFamily: "inherit",
      // 图表按自然尺寸渲染，容器负责横向滚动；避免窄屏强制缩放导致字号过小。
      flowchart: {
        useMaxWidth: false,
        htmlLabels: true,
        curve: "basis",
        nodeSpacing: 40,
        rankSpacing: 56,
        padding: 12,
        wrappingWidth: 240,
      },
      sequence: {
        useMaxWidth: false,
        actorFontSize: 14,
        messageFontSize: 14,
        noteFontSize: 14,
        actorMargin: 60,
        messageMargin: 40,
        diagramMarginX: 16,
        diagramMarginY: 16,
        boxMargin: 12,
      },
      state: {
        useMaxWidth: false,
        padding: 12,
        nodeSpacing: 90,
        rankSpacing: 100,
        fontSize: 14,
      },
      quadrantChart: { useMaxWidth: false },
      mindmap: { useMaxWidth: false, padding: 12 },
    });
    return mermaid;
  });

  return mermaidPromise;
}

async function renderBlock(block: HTMLElement): Promise<void> {
  if (!block.isConnected || block.querySelector("svg")) return;

  try {
    const mermaid = await loadMermaid();
    // stateDiagram 不会把标签里的字面 `\n` 转成换行，统一规范为 `<br/>` 后再渲染。
    const source = block.textContent ?? "";
    if (source.includes("\\n")) {
      block.textContent = source.replace(/\\n/g, "<br/>");
    }
    await mermaid.run({ nodes: [block], suppressErrors: true });
    block.classList.add("mermaid-rendered");
    document.dispatchEvent(
      new CustomEvent("mermaid:rendered", { detail: { block } })
    );
  } catch (error) {
    // 渲染失败时还原源码展示，避免图表整块消失。
    block.classList.add("mermaid-error");
    // eslint-disable-next-line no-console
    console.error("Failed to render Mermaid diagram", error);
  }
}

async function drainQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    while (queue.length > 0) {
      const block = queue.shift()!;
      if (!block.isConnected) continue;
      await renderBlock(block);
    }
  } finally {
    draining = false;
  }
}

function enqueue(block: HTMLElement): void {
  if (block.dataset.mermaidQueued === "1") return;
  block.dataset.mermaidQueued = "1";
  queue.push(block);
  void drainQueue();
}

function getObserver(): IntersectionObserver {
  observer ??= new IntersectionObserver(
    entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const block = entry.target as HTMLElement;
        observer?.unobserve(block);
        enqueue(block);
      }
    },
    { rootMargin: ROOT_MARGIN }
  );
  return observer;
}

function scheduleRender(): void {
  const blocks = Array.from(
    document.querySelectorAll<HTMLElement>(SELECTOR)
  ).filter(block => block.dataset.mermaidObserved !== "1");

  if (blocks.length === 0) return;

  if (!("IntersectionObserver" in window)) {
    blocks.forEach(enqueue);
    return;
  }

  const io = getObserver();
  for (const block of blocks) {
    block.dataset.mermaidObserved = "1";
    io.observe(block);
  }
}

function reset(): void {
  observer?.disconnect();
  observer = null;
  queue.length = 0;
}

document.addEventListener("astro:before-swap", reset);
document.addEventListener("astro:page-load", scheduleRender);

// 首次加载兜底（无 ClientRouter 场景下不会派发 astro:page-load）。
if (document.readyState !== "loading") {
  scheduleRender();
} else {
  document.addEventListener("DOMContentLoaded", scheduleRender);
}

export {};
