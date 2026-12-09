# Design: WebGL Shader 动态背景与分区毛玻璃

## 模块结构

`src/bg/` 自包含，背景相关资产、逻辑、配置集中于此：

```
src/bg/
  fluid-jade-nebula-core.glsl   # 片元源（翡翠 mode 0 / 黑曜 mode 2），?raw 导入
  registry.ts                   # 主题 → 预设 / 降级图 的唯一映射
  detect.ts                     # 环境能力检测器（只检测，不渲染）
  store.ts                      # nanostores 全局状态
  engine.ts                     # WebGL2 运行时内核
  *.webp                        # 降级静态帧，ESM import 走资产管线
```

`.glsl` 用 `import source from "./x.glsl?raw"`（Vite 原生支持，无需 `vite-plugin-glsl`）。`.webp` 用 `import url from "./x.webp"`，获得 content-hash URL 并兼容 `PUBLIC_ASSETS_PREFIX`（[astro.config.ts](file:///d:/study/blog/astro.config.ts#L34-L54)）；不放入 `public/`，避免 CDN 前缀失配。若 TS 对 `*.webp` 导入报类型缺失，补一行 ambient `declare module "*.webp"`。

## Registry：唯一配置入口

```ts
type ShaderPreset = {
  id: string;
  mode: number;          // 传给 u_params.w
  params: [number, number, number]; // warpAmt, goldAmt, spd → u_params.xyz
  fallback: string;      // 降级 webp 的 import URL
};

export const BG_PRESETS = {
  light: { id: "jade", mode: 0, params: [1.0, 1.0, 0.6], fallback: jadeUrl },
  dark: { id: "obsidian", mode: 2, params: [1.0, 1.0, 0.6], fallback: obsidianUrl },
} as const;
```

未来切换/新增 shader 只改此文件与放资源，engine 不动。降级帧映射：`2.webp` → 翡翠（mode 0），`3.webp` → 黑曜（mode 2）。

## detect.ts + store.ts：检测与全局状态

`detect()` 纯函数，返回：

```ts
type Env = {
  webgl2: boolean;          // canvas.getContext('webgl2') 非空
  reducedMotion: boolean;   // matchMedia('(prefers-reduced-motion: reduce)')
  saveData: boolean;        // navigator.connection?.saveData
  lowEnd: boolean;          // hardwareConcurrency<=4 且 deviceMemory<=4（仅参考）
};
```

`store.ts` 用 nanostores（已在依赖，vanilla 与 React/Vue 岛屿均可订阅）：

```ts
type Tier = "shader" | "frozen" | "static" | "gradient";
export const bgStatus = atom<{
  env: Env | null;
  tier: Tier;
  reason: string;     // 降级原因，便于排查
  fps: number | null;
}>({ env: null, tier: "gradient", reason: "init", fps: null });
```

开发环境（`import.meta.env.DEV`）把状态挂到 `window.__bgStatus` 并 `console.debug` 打一行结构化日志。`tier` / `reason` / `fps` 与低帧降级决定均不持久化——非策略冻结场景优先保证每次加载都尝试动态渲染，低帧只冻结当前会话的最后一帧，下次加载重新尝试，避免设备能力变化后被陈旧标记永久钉死在静态图。「简略动画效果」是独立用户偏好，仍由 `reading-settings.simpleAnimation` 持久化，不得与背景运行状态混写。

## engine.ts：渲染循环与降级阶梯

启动顺序：
1. `detect()` → 写 store。若 `!webgl2` → 直接 L3 static（其余情况均先尝试 WebGL，低帧由运行时采样决定是否冻结）。
2. 创建 canvas（`#bg-stage` 内）、获取 webgl2 上下文、编译链接着色器、创建全屏 quad 与两个三角形。
3. uniform：`u_resolution` / `u_time` / `u_params`(vec4) / `u_view`(vec2)。`u_params.w` = 预设 mode；`xyz` = warpAmt/goldAmt/spd。
4. 渲染循环：DPR 上限 `min(devicePixelRatio, 1.25)`（移动端取 `0.75`），内部分辨率按比例缩放再 CSS 放大；帧累加器锁 24–30fps；`visibilitychange` 切后台停 RAF。
5. 启动后头 2 秒采样 FPS：平均 < 24 → 降到 L2 frozen（停 RAF，canvas 保留像素），仅更新 store `reason`，不写持久化标记。

降级阶梯与触发：

| Tier | 形态 | 触发 |
|---|---|---|
| shader | 实时渲染 | webgl2 可用 + 非 reduced-motion + 非 saveData + FPS 达标 |
| frozen | 停 RAF，保留 canvas 最后一帧 | 低帧 / reduced-motion / saveData / 页面切后台 |
| static | 降级 webp（`<img>` 覆盖 canvas） | webgl2 不可用 / 上下文创建失败 / shader 编译报错 / `webglcontextlost` |
| gradient | CSS 渐变（`--background` 起） | webp `onerror` 加载失败 |

- frozen 态下切主题：调一次 `renderOnce()` 用新 preset 的 uniform 渲一帧再停（一次性开销），保证冻结帧跟随主题。
- `webglcontextlost`：canvas 被清空，必须降到 static（无内容可保留）。
- 首帧渲完后给 `#bg-stage` 加 class 触发 opacity 0→1 过渡（~800ms），避免刷新闪白（首屏由 body `--background` 兜底）。
- 跨导航：仅 `#bg-stage` 顶层标记 `transition:persist`，子 canvas/img 随父节点存活，不重复标记（嵌套 persist 会导致 transplant 冲突、节点被替换、`opacity-0` 被新模板带回）。`astro:after-swap` 触发 `resync()`：重新绑定到当前活的 `#bg-stage` / canvas / img 引用、强制移除 `opacity-0` 保持可见；若检测到 canvas 节点被替换（`gl.canvas !== 当前 canvas`）则在新 canvas 上重建 GL 管线。`static` 层级的降级图在 `<img>` `onload` 后才显示，加载完成前舞台保持透明，露出 body 白色基底。

## 路由与简略动画的冻结仲裁

- 文章正文页限定为 `/zh/posts/<slug>` 与 `/en/posts/<slug>`，不含文章列表及分页。首次加载与 `astro:after-swap` 使用同一路由判定：进入文章页后在有效首帧上立即停止 RAF，文章间导航持续 frozen，不经过 FPS 采样。
- 阅读设置的 `applyCssVariables` 将 `simpleAnimation` 同步为根元素 `data-simple-animation="on|off"`；Layout 首屏内联脚本从现有 `reading-settings` 恢复该属性，保证背景模块初始化前即可读取。`astro:before-swap` 将当前值复制到 `newDocument.documentElement`，避免 ClientRouter 交换根属性后在 `after-swap` 仲裁时误判为关闭。背景引擎只读 DOM 属性，不导入 Pinia / reading store，也不新增持久化键。
- `scripts/bg.ts` 在现有 `data-theme` 观察器上同步监听 `data-simple-animation`，把实时变化交给引擎。引擎以「文章路由 OR 简略动画 OR reduced-motion / saveData」为策略冻结条件，集中处理 init、resync 与偏好变更，避免不同入口各自决定启停。
- 勾选简略动画时，shader 在当前帧冻结，跨路由与刷新保持；取消时仅移除该用户约束，文章页继续保持 frozen，进入无其他冻结约束的非文章页后恢复 shader，非文章页则立即恢复。`static` / `gradient` 不通过偏好或导航升级为 shader。
- 低帧仍是独立的会话级性能降级：非文章页导航可按既有策略清空采样并重试，文章页与简略动画的策略冻结优先，不得因低帧恢复逻辑重新启动 RAF。

## 主题联动

监听 `<html>` 的 `data-theme` 变化（用 `MutationObserver` 或复用 [theme.ts](file:///d:/study/blog/src/scripts/theme.ts) 的切换时机），取 `BG_PRESETS[theme]`：shader/frozen 态更新 uniform 并（frozen 时）renderOnce；static 态切换 `<img>` src，用 opacity 交叉淡入淡出。`u_view` 不做鼠标视差（避免分散注意力），传中性值。

## View Transitions 持久化

项目启用了 `ClientRouter`（[Layout.astro](file:///d:/study/blog/src/layouts/Layout.astro#L145)）。canvas 加 `transition:persist` 使上下文跨导航存活，避免每次页面切换重编译 + 闪屏。需验证 persist 元素在 swap 后的 fixed 定位与层叠稳定；若不稳定，回退为 `astro:after-swap` 时重建（接受一次编译开销）。

## 接入点与层叠

[Layout.astro](file:///d:/study/blog/src/layouts/Layout.astro) body 内结构调整为：

```astro
<body class="bg-background font-app text-foreground ...">
  <div id="bg-stage" class="pointer-events-none fixed inset-0 z-0 opacity-0 transition-opacity duration-700" aria-hidden="true"></div>
  <div class="relative z-10 flex min-h-svh flex-col">
    <slot />
  </div>
  <script> import "@/scripts/bg"; ... </script>
</body>
```

- `#bg-stage` 固定满屏、`z-index: 0`、`pointer-events: none`，在最底层；首屏 opacity 0，首帧后转 1。
- 内容包一层 `relative z-10`，保证始终在背景之上；`flex min-h-svh flex-col` 从 body 移到该 wrapper，保留现有 sticky 布局。
- body 保留 `bg-background` 作为首屏与降级兜底色（canvas 未渲 / static 图未加载时可见）。
- 弹层（搜索、阅读设置、auth dialog）已有较高 z-index，不受影响；构建后做一次全局 z-index 审计。

## CSS 变量与透明度（theme.css）

在 `:root` / `[data-theme="dark"]` 下新增（全部变量化，无散落硬编码 rgba）：

| 变量 | 用途 | 明色 | 暗色 | 移动端 (≤640px) |
|---|---|---|---|---|
| `--glass-opacity` | 非首页内容玻璃底不透明度 | 0.80 | 0.85 | 0.86 |
| `--glass-blur` | 玻璃模糊半径 | 28px | 28px | 18px |
| `--glass-opacity-article` | 文章正文页（与普通面板一致） | 0.50 | 0.50 | 0.50 |
| `--scrim-header` / `--scrim-footer` | 页头页脚（最实） | 1 | 1 | 1 |
| `--scrim-hero` | hero 面板（最透，无面板） | 0 | 0 | 0 |
| `--scrim-hero-text` | hero 文字块局部 tint | 0.18 | 0.28 | 0.32 |
| `--scrim-card` | 专栏/专题卡片 | 0.55 | 0.62 | 0.70 |
| `--scrim-list` | 最新文章列表 | 0.32 | 0.40 | 0.55 |

玻璃底实现：`background: color-mix(in srgb, var(--background) calc(var(--glass-opacity) * 100%), transparent); backdrop-filter: blur(var(--glass-blur)) saturate(1.2);`。暗色整体比明色高约 0.05（黑曜对比更强，需更实保底）；移动端 blur 下调、不透明度上调（小屏文字贴边、GPU 弱）。

首页分区：各 section 容器设 `--scrim-opacity` 局部变量；hero 不放面板（`--scrim-hero: 0`），文字加 `text-shadow` + 文字块后一层 `--scrim-hero-text` 的局部 tint（只罩文字，不铺整屏）。非首页内容容器（[Main.astro](file:///d:/study/blog/src/components/Main.astro) / PostLayout 等）套 `.bg-glass` utility，文章正文页用 `--glass-opacity-article`。

长文章不把 `backdrop-filter` 放在面板自身上：面板是数千至上万像素高的绘制层，部分浏览器 / GPU 会因区域过大跳过模糊合成，只保留半透明底色。文章正文改为 `.bg-glass-frame` 外层（边框 + `overflow: clip`）加 `.bg-glass-layer` 子层（`position: sticky`、`100dvh`、半透明底色 + `backdrop-filter`），模糊层高度恒等于视口高度，与文章长度无关；`overflow: clip` 只做圆角裁剪，不建立滚动容器，也不改变 `position: fixed` 后代的包含块。

## 配套修正

- `<meta name="theme-color">`：[theme.ts](file:///d:/study/blog/src/scripts/theme.ts) 现读 `getComputedStyle(body).backgroundColor`，body 透明后会取到透明。改为按主题写死代表色（明取翡翠绿系、暗取深蓝紫），与 `data-theme` 同步更新。
- `@media print { #bg-stage { display: none; } }`，避免打印文章带出彩色背景。
- canvas / `#bg-stage` 加 `aria-hidden="true"`，不可聚焦。
- token 微调：`--accent`（明 `#006cac`→翡翠绿低饱和、暗 `#ff6b01`→铜金低饱和）、`--muted`/`--border` 向同色系靠拢；`--background` 兼作玻璃底色，明色微调带冷调近白、暗色贴近星云深蓝紫。取值在 Phase 0 真机对比定稿。

## 不引入 vite-plugin-glsl 的理由

`?raw` 已满足：单文件、无 `#include`、体积小。插件提供的 include 处理与压缩当前无收益，徒增依赖。后续 shader 拆分需要 include 时再评估。
