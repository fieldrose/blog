// 动态背景客户端入口：初始化引擎 + 监听 data-theme + View Transitions 重同步。
import { initBackground, resyncBackground, setBgTheme } from "@/bg/engine";
import type { BgTheme } from "@/bg/registry";

initBackground();

// data-theme 由 theme.ts 切换；这里只做属性观察，不重复实现主题逻辑。
const observer = new MutationObserver(mutations => {
  for (const m of mutations) {
    if (m.attributeName !== "data-theme") continue;
    const theme = document.documentElement.getAttribute("data-theme");
    if (theme === "light" || theme === "dark") {
      setBgTheme(theme as BgTheme);
    }
  }
});
observer.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["data-theme"],
});

// 客户端导航后：canvas 已持久化，重同步主题与渲染状态。
document.addEventListener("astro:after-swap", () => {
  resyncBackground();
});
