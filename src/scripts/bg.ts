// Background entry: initialization, root preferences, and navigation resync.
import {
  initBackground,
  resyncBackground,
  setBgTheme,
  syncBgMotionPreference,
} from "@/bg/engine";
import type { BgTheme } from "@/bg/registry";

initBackground();

// Global preferences are exposed on the root element by their respective owners.
const observer = new MutationObserver(mutations => {
  for (const m of mutations) {
    if (m.attributeName === "data-simple-animation") {
      syncBgMotionPreference();
      continue;
    }
    if (m.attributeName !== "data-theme") continue;
    const theme = document.documentElement.getAttribute("data-theme");
    if (theme === "light" || theme === "dark") {
      setBgTheme(theme as BgTheme);
    }
  }
});
observer.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme", "data-simple-animation"],
});

// 客户端导航后：canvas 已持久化，重同步主题与渲染状态。
document.addEventListener("astro:after-swap", () => {
  resyncBackground();
});
