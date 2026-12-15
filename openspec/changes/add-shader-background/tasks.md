# Tasks: WebGL Shader 动态背景与分区毛玻璃

> 进度：自动化可验证部分已完成（类型检查 / 构建 / 浏览器烟雾测试均通过）。
> 标记 `[ ]` 的为需用户在真机上确认或视觉调优后收口的项，见各条备注。

## 0. 决策冻结与资产准备

* [x] 0.1 在 `src/bg/registry.ts` 定稿 `light→mode 0`（`2.webp` 降级帧）/ `dark→mode 2`（`3.webp` 降级帧）映射；原 `bg2.glsl` 与 `1.webp` 已移除
* [x] 0.2 落地 `theme.css` 统一配色：明→翡翠（`--accent #0e7a52`、`--background #f7f4ec`、同色系 muted/border），暗→黑曜熔金（`--accent #d4942a`、`--background #14110c`、同色系 muted/border）；`theme.ts` 兜底值同步。（取值为预览基线，真机确认后可微调）
* [x] 0.3 定稿首页分区与非首页玻璃的 CSS 变量起始值（见 design.md 表格），移动端响应式覆盖就位

## 1. 检测与全局状态

* [x] 1.1 新增 `src/bg/detect.ts`：纯函数检测 WebGL2 / `prefers-reduced-motion` / `saveData` / 低端启发式，不执行渲染
* [x] 1.2 新增 `src/bg/store.ts`：nanostores `bgStatus`（`env` / `tier` / `reason` / `fps`）；开发环境挂 `window.__bgStatus` 并 `console.debug` 输出结构化日志

## 2. Shader 运行时内核

* [x] 2.1 `src/bg/engine.ts`：创建 `#bg-stage` 内 canvas、获取 webgl2 上下文、编译链接（`?raw` 导入片元源）、全屏 quad、uniform 上传（`u_resolution`/`u_time`/`u_params`/`u_view`）
* [x] 2.2 渲染循环：DPR 上限（桌面 `min(dpr,1.25)`、移动 `0.75`）、内部分辨率缩放 + CSS 放大、限帧 30fps、`visibilitychange` 切后台停 RAF
* [x] 2.3 启动 FPS 采样：采样窗平均 < 24 → 降 frozen（仅当前会话，不写持久化标记，下次加载重新尝试动态），更新 store
* [x] 2.4 降级阶梯实现：frozen（停 RAF 保留 canvas，已开 `preserveDrawingBuffer` 防合成器清屏）、static（webgl2 不可用 / 上下文失败 / 编译报错 / `webglcontextlost`）、gradient（webp `onerror` → 露出 `#bg-stage` 渐变兜底）
* [x] 2.5 首帧淡入：`#bg-stage` opacity 0→1 过渡约 800ms

## 3. 背景层接入布局

* [x] 3.1 [Layout.astro](file:///d:/study/blog/src/layouts/Layout.astro)：插入 `#bg-stage`（fixed inset-0 z-0 pointer-events-none aria-hidden），内容包一层 `relative z-10` 保留现有 flex/sticky 布局
* [x] 3.2 body 保留 `bg-background` 作为首屏与降级兜底色；新增 `import "@/scripts/bg"` 客户端脚本
* [x] 3.3 仅 `#bg-stage` 顶层加 `transition:persist`（子 canvas/img 不重复标记，避免嵌套 persist 冲突）；`scripts/bg.ts` 监听 `astro:after-swap` 触发 `resync()`，重新绑定活节点、移除新模板带回的 `opacity-0`、canvas 被替换时重建 GL
* [x] 3.4 全局 z-index 审计：内容层 `relative z-10`，Header / Footer / 搜索 / 阅读设置 / auth dialog 不被背景遮挡（浏览器实测通过）

## 4. 主题联动与配套修正

* [x] 4.1 监听 `data-theme` 变化 → 取 registry 预设，更新 uniform（frozen 时 renderOnce）；static 态切换 webp src 并交叉淡入淡出；shader/frozen 态用 2D 快照画布做约 600ms 交叉淡化
* [x] 4.2 [theme.ts](file:///d:/study/blog/src/scripts/theme.ts)：`<meta theme-color>` 改按主题读取 `--background` token 代表色，不再读 `getComputedStyle(body)`
* [x] 4.3 `@media print` 隐藏 `#bg-stage` 并把玻璃回落实色；`#bg-stage` `aria-hidden`

## 5. 毛玻璃与首页分区透明度

* [x] 5.1 [theme.css](file:///d:/study/blog/src/styles/theme.css) 新增 `--glass-opacity` / `--glass-opacity-article` / `--glass-bg` / `--glass-border` / `--glass-blur` / `--scrim-hero` / `--scrim-hero-text` 变量（明暗各一套 + 移动端 `@media` 覆盖），全部由 `--background`/`--border` 派生，无硬编码 rgba
* [x] 5.2 新增 `.bg-glass` / `.bg-glass-strong` utility（`color-mix` 实底 + `backdrop-filter`），接入非首页内容容器（[Main.astro](file:///d:/study/blog/src/components/Main.astro)）；文章正文页用 `.bg-glass-strong`（`--glass-opacity-article`）
* [x] 5.3 首页分区：hero 无面板 + `.hero-readable` text-shadow 兜底；卡片 / 列表保持半透明透出 shader；Header / Footer 与内容容器一致使用毛玻璃（迭代 3 改，见 8.2）。**精确逐区不透明度取值待真机微调（关联 0.2 / 5.4）**
* [ ] 5.4 工具实测文字对比度达 WCAG AA（尤其玻璃透出区域），微调不透明度（**待用户真机确认**）

## 6. 验证

* [x] 6.1 `astro check`（0 errors）/ `pnpm build` 通过；pagefind 索引 150 页正常
* [ ] 6.2 真机矩阵：低端安卓 / iPhone / 核显笔记本；reduced-motion；saveData；明暗双主题；打印；View Transitions 导航（**待用户真机确认**）
* [ ] 6.3 降级链完整冒烟：无 WebGL → static、低帧 → frozen、webp 失败 → gradient、切后台暂停（低帧 frozen 已在 headless 复现；static 加载前白色基底、无 localStorage 持久化已在迭代 2 验证；其余分支需真机/手动触发）
* [x] 6.4 `openspec validate add-shader-background --strict` 通过
* [ ] 6.5 归档 change（`npx @fission-ai/openspec@latest archive add-shader-background`）——**待用户真机确认视觉与降级链后执行**

## 7. 迭代 2 修正（用户反馈后）

* [x] 7.1 修复路由切换闪烁：`Layout.astro` 去掉子 canvas 的 `transition:persist`（仅保留顶层 `#bg-stage`）；`engine.resync()` 重新绑定活 DOM 节点、强制移除 `opacity-0`、检测到 canvas 被替换时重建 GL 管线。headless 往返导航 3 次：`opacity-0` 不再回归、`stageOpacity` 保持 1、`canvas.width` 不回落、无白闪。
* [x] 7.2 降级逻辑改为「尽可能动态」：移除 `localStorage` 永久降级标记的读写（含 `DEGRADED_KEY`），低帧仅冻结当前会话最后一帧，下次加载重新尝试 shader；`static` 层级的降级 webp 在 `<img>` `onload` 后才显示，加载完成前 `#bg-stage` 保持透明露出 body 白色基底。
* [x] 7.3 玻璃透明度统一预览为 `0.5`：`theme.css` 明暗两套 + 移动端 `--glass-opacity` / `--glass-opacity-article` 全部设为 `0.5`（后续按真机可读性回调）。
* [x] 7.4 全站统一配色设计语言：`theme.css` token 向翡翠/黑曜熔金系收拢（明 `--accent #0e7a52` / `--background #f7f4ec`，暗 `--accent #d4942a` / `--background #14110c`，muted/border 同色系）；`theme.ts` 的 `theme-color` 兜底值同步；组件均走 token 无硬编码，改一处全站生效。
* [x] 7.5 `astro check` 0 errors / `pnpm build`（含 pagefind）通过；`openspec validate add-shader-background --strict` 通过。

## 8. 迭代 3 修正（用户反馈后）

* [x] 8.1 首页内容区改毛玻璃：[index.astro](file:///d:/study/blog/src/pages/_shared/index.astro) 的 `<main>` 加 `bg-glass-strong rounded-2xl`，与文章页一致（50% 半透明 + blur）。
* [x] 8.2 Header / Footer 与内容组件统一：[Header.astro](file:///d:/study/blog/src/components/Header.astro) 外层 `<header>` 加 `bg-glass rounded-2xl`、内层去掉 `bg-background border-b`；[Footer.astro](file:///d:/study/blog/src/components/Footer.astro) 外层加 `bg-glass rounded-2xl`、内层去掉 `bg-background border-t`。三者宽度 / 圆角 / 透明度对齐（浏览器实测宽度均 768px、圆角 16px、`::before` 背景 0.5 不透明）。
* [x] 8.3 左上角坏图修复：根因是 `transition:persist` 跨导航携带了 `#bg-fallback` 的行内 `display:block`，在非 static 态露出空 `src` 的 `<img>`（与 mermaid 无关；mermaid 的 504 是 Vite dev 依赖优化缓存失效，删除 `node_modules/.vite` 后解决）。[engine.ts](file:///d:/study/blog/src/bg/engine.ts) 新增 `syncLayers()` 按 `tier` 确定性控制 canvas / `#bg-fallback` 显隐，并在 `startLoop` / `freeze` / `goGradient` / `resync` / `crossfadeImage` 接线调用；`resync` 每次导航重置 persist 残留行内样式。浏览器实测 `tier=shader` 时 `#bg-fallback` `display:none`、无坏图、console 无 mermaid 504。
* [x] 8.4 移动端返回顶部按钮定位修复：根因是 `.bg-glass-strong` 直接在 `<main>` 上设 `backdrop-filter`，为其 `position:fixed` 后代创建包含块，把移动端按钮 trap 在整篇文档而非视口。[bg.css](file:///d:/study/blog/src/styles/bg.css) 将 `.bg-glass` / `.bg-glass-strong` 的背景 / 边框 / `backdrop-filter` 移到 `::before` 伪元素，宿主元素加 `position: relative; isolation: isolate;`，自身 `backdrop-filter` 为 `none`；同步更新 `@media print` 选择器至 `::before`。浏览器实测内容容器 `backdropFilter=none`，移动端 `fixed inset-e-4 bottom-8` 恢复相对视口定位（桌面 `md:sticky` 行为不变）。
* [x] 8.5 同步 delta spec：[spec.md](file:///d:/study/blog/openspec/changes/add-shader-background/specs/background/spec.md) 更新「毛玻璃与分区透明度」（Header/Footer 改玻璃、`::before` 隔离约束），新增「移动端固定元素相对视口定位」场景与「背景图层显隐卫生」需求；`openspec validate add-shader-background --strict` 通过。
* [x] 8.6 `astro check` 0 errors / `pnpm build`（含 pagefind）通过。

## 9. 迭代 3 第二轮修正（用户反馈后）

* [x] 9.1 层叠顺序修复（移动端返回顶部被页脚遮挡 + 首页弹窗被内容遮挡）：根因是 8.4 给 `.bg-glass` / `.bg-glass-strong` 加的 `isolation: isolate` 让 Header / main / Footer 各自形成层叠上下文，把面板内高 `z-index` 浮层 trap 在面板内，后绘的兄弟面板（Footer 盖 main 的按钮、main 盖 Header 的弹窗）将其覆盖。在父级为三面板显式声明 `z-index` 且 Header(30) > main(20) > Footer(10)：[Header.astro](file:///d:/study/blog/src/components/Header.astro) `z-30`、[Footer.astro](file:///d:/study/blog/src/components/Footer.astro) `z-10`、三个 main（[Main.astro](file:///d:/study/blog/src/components/Main.astro)、[index.astro](file:///d:/study/blog/src/pages/_shared/index.astro)、[post index](file:///d:/study/blog/src/pages/_shared/posts/\[...slug]/index.astro)）`z-20`。浏览器实测：设置 / 登录弹窗 `elementFromPoint` 命中 dialog 内部、返回顶部按钮不被 Footer 覆盖。
* [x] 9.2 返回栏与面包屑加玻璃面板：[BackButton.astro](file:///d:/study/blog/src/pages/_shared/posts/\[...slug]/_components/BackButton.astro) 外层容器加 `bg-glass rounded-2xl px-4 py-3`；[Breadcrumb.astro](file:///d:/study/blog/src/components/Breadcrumb.astro) 的 `<nav>` 加 `bg-glass rounded-2xl px-4 py-3`。浏览器实测两者 `::before` 背景 alpha 0.5、圆角 16px、宽度 768px 与 main 对齐。
* [x] 9.3 统一 main → footer 间距：三个 main 均加 `mb-3`（首页 main 由 `my-1` 改为 `mt-1 mb-3`），使内容面板与页脚面板间恒有 12px 间距。浏览器实测首页 / 文章页 / 专栏页 `footer.top - main.bottom` 均为 12px。
* [x] 9.4 同步 delta spec：[spec.md](file:///d:/study/blog/openspec/changes/add-shader-background/specs/background/spec.md) 在「毛玻璃渲染隔离」下新增「兄弟面板不遮挡彼此浮层」场景；`openspec validate add-shader-background --strict` 通过。
* [x] 9.5 `astro check` 0 errors / `pnpm build`（含 pagefind）通过。

## 10. 迭代 4 修正（背景冻结与 resize）

* [x] 10.1 修复低帧冻结的导航恢复：`low-fps` 导致的 frozen 允许留在文章正文页，离开文章正文页后清空旧 FPS 采样并重试 shader；reduced-motion / saveData 冻结与 static / gradient 层级保持原行为。
* [x] 10.2 修复冻结态 resize 透明：canvas 尺寸重写后补绘一帧；浏览器验证低帧冻结回首页恢复、reduced-motion 不恢复、frozen resize 后像素非透明，并回归主题切换与图层显隐。
* [x] 10.3 同步 delta spec 并完成 `astro check`、`pnpm build` 与 `openspec validate add-shader-background --strict`。

## 11. 迭代 5 修正（文章与简略动画策略冻结）

* [x] 11.1 接通全局简略动画属性：阅读设置把 `simpleAnimation` 同步为根元素 `data-simple-animation="on|off"`，Layout 首屏脚本从既有 `reading-settings` 恢复；不新增 UI 字符串或持久化键，背景引擎不直接依赖 Pinia / reading store。
* [x] 11.2 统一背景冻结仲裁：文章正文页首帧后立即冻结，文章间导航持续 frozen；监听 `data-simple-animation` 实现全站实时开关，取消时非文章页立即恢复、文章页待离开后恢复，同时保留 reduced-motion / saveData、低帧与 static / gradient 的独立约束。
* [x] 11.3 浏览器回归：覆盖直接打开与刷新文章、首页进入文章、同专栏切换、文章回首页、简略动画实时开关、刷新与重新打开后的持久化、文章内取消开关不恢复，以及 reduced-motion / saveData、frozen resize、主题切换和降级路径。补充验证 ClientRouter 交换文档时保留 `data-simple-animation`，不会出现短暂恢复 shader。
* [x] 11.4 同步 delta spec 并完成 `astro check`、`pnpm build` 与 `openspec validate add-shader-background --strict`。

## 12. 迭代 6 修正（冻结帧一致性与组件收尾）

* [x] 12.1 修复「切换文章时内容区透明度变化」：根因不是 CSS 覆盖顺序（文章页与列表页均走同一 `.bg-glass-strong`），而是冻结帧按 `performance.now()` 取时刻，初始冻结、resize 与 GL 重绑都会在任意时刻重绘，背景明暗随操作漂移，透过 50% 半透明面板后观感不同。[engine.ts](file:///d:/study/blog/src/bg/engine.ts) 引入固定时刻 `FROZEN_TIME`，所有冻结态重绘（初始冻结 / 导航重绑 / resize / 主题切换）统一按该时刻渲染。
* [x] 12.2 移除未采用的 `bg2.glsl`（cosmic cliffs nebula）及其降级帧 `1.webp`；[registry.ts](file:///d:/study/blog/src/bg/registry.ts) 降级帧定稿为明色 `2.webp`、暗色 `3.webp`。
* [x] 12.3 分页导航与其它面板统一：[Pagination.astro](file:///d:/study/blog/src/components/Pagination.astro) 外层加 `app-layout bg-glass rounded-2xl z-10 mb-3 px-4 py-4`，宽度 / 圆角 / 透明度与内容区、页脚对齐，上下间距统一为 12px（浏览器实测 `main.bottom → nav.top`、`nav.bottom → footer.top` 均为 12px）。
* [x] 12.4 同步 delta spec 并完成 `astro check`、`pnpm build` 与 `openspec validate add-shader-background --strict`。

## 13. 迭代 7 修正（长文章视口模糊层）

* [x] 13.1 定位长文模糊失效根因：面板自身是上万像素高的绘制层，`backdrop-filter` 无论放在面板上还是面板内的 sticky 伪元素上都会被浏览器跳过合成，与 Mermaid、CSS 覆盖顺序和透明度变量无关。
* [x] 13.2 文章正文改用 `.bg-glass-frame` + `.bg-glass-layer` 结构：外层负责边框与 `overflow: clip` 圆角裁剪，子层为 `100dvh` 的 sticky 模糊层，同时承载 `0.5` 半透明底色与 `backdrop-filter`，模糊层高度不再随文章增长。
* [x] 13.3 浏览器验证 `类型全解`（20813px）、`函数`（24008px）等超长文章与短文章模糊一致，明暗主题、文章顶部 / 中段 / 底部、首页与移动端均无回归；移动端返回顶部按钮保持相对视口 `bottom: 32px`。
* [x] 13.4 同步 delta spec 并完成 `astro check` 与 `openspec validate add-shader-background --strict`。

## 14. 迭代 8 修正（resize 白闪与移动端滚动偏移）

* [x] 14.1 定位 web 端 resize 白闪：改写 `canvas.width/height` 会清空绘图缓冲，运行态此前只有下一次 30fps RAF 才重绘，清空后的一帧与 `#bg-stage` 兜底底色（明色偏白 / 暗色偏黑）合成而闪烁。`resize()` 对 `shader` 态补充同一回调内的同步重绘后，插桩测得尺寸重写→绘制间隔由最长约 33ms 降至约 3ms，连续 resize 无空白缓冲帧。
* [x] 14.2 定位移动端背景轻微滚动：背景引擎没有滚动监听，普通滚动不改变 `#bg-stage` 几何与 canvas 尺寸；真正原因是地址栏收起 / 展开改变布局视口高度，舞台随之重建并使 shader 按新分辨率重采样（实测 64px 高度变化后冻结帧像素平均差 19.46）。`#bg-stage` 高度由 `inset: 0` 改为 `100lvh`，地址栏收展不再改变舞台尺寸。
* [x] 14.3 根滚动容器（html/body）补 `overscroll-behavior-y: none`，阻止滚动链与橡皮筋回弹带动固定背景；普通滚动与地址栏模拟下舞台 top、canvas 尺寸均保持不变。
* [x] 14.4 同步 delta spec（新增「移动端滚动与背景稳定」需求与运行态 resize 场景）并完成 `astro check` 与 `openspec validate add-shader-background --strict`。
