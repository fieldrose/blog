# Proposal: WebGL Shader 动态背景与分区毛玻璃

## Why

当前站点背景是 [theme.css](file:///d:/study/blog/src/styles/theme.css) 里写死的纯色（明 `#fdfdfd` / 暗 `#212737`），视觉偏素。已有的两套 WebGL2 片元着色器（[fluid-jade-nebula-core.glsl](file:///d:/study/blog/src/bg/fluid-jade-nebula-core.glsl) 的翡翠鎏金 mode 0 与黑曜熔金 mode 2）可作为背景素材：明色主题对应翡翠、暗色主题对应黑曜，形成两套不同风格（不做「日出日落」叙事）。目标是在**不改变现有主题切换机制**（`data-theme` + localStorage + 系统偏好）的前提下，让背景有存在感但不喧宾夺主，并在低端设备 / 省电 / 无 WebGL 环境下优雅降级。

## What changes

* 新增自包含模块目录 `src/bg/`：
  * shader 源用 `?raw` 后缀导入（不引入 `vite-plugin-glsl`）；
  * `registry.ts`：主题 → shader 预设（mode / uniforms）与降级静态图的映射表，作为唯一配置入口，便于后续切换 shader 迭代；
  * `detect.ts`：独立环境能力检测器（WebGL2 / `prefers-reduced-motion` / `saveData` / 低端启发式），只检测不渲染；
  * `store.ts`：nanostores 全局状态（项目已依赖 `@nanostores/*`），同步检测结果与当前渲染层级（`shader` / `frozen` / `static` / `gradient`）及降级原因，开发环境挂 `window.__bgStatus` 便于排查；
  * `engine.ts`：WebGL2 运行时内核（全屏 quad、uniform 上传、渲染循环、DPR/分辨率缩放、限帧、visibility 暂停）。
* 降级阶梯：优先动态——L1 实时 shader → L2 冻结帧（低帧 / reduced-motion / saveData / 切后台时停 RAF 保留 canvas，零 GPU 占用且画质无损）→ L3 静态 webp（仅 WebGL2 不可用 / 上下文创建失败 / shader 编译报错 / `webglcontextlost` 时，且 webp 加载完成前保持 body 白色基底）→ L4 CSS 渐变（webp 加载失败）。低帧降级仅在当前会话冻结，不写持久化标记，下次加载重新尝试动态渲染。
* 策略冻结：文章正文页在首帧后无条件冻结，直接访问与文章间导航均不等待低帧采样。复用阅读设置的「简略动画效果」布尔偏好，通过全局 `data-simple-animation` 通知背景引擎：勾选时全站实时冻结，取消时非文章页立即恢复，文章页待进入非文章页后恢复；`reduced-motion` / `saveData` 等独立约束不解除。偏好仍由现有 `reading-settings` 持久化，背景引擎不直接依赖 Pinia，也不新增存储键。
* 在 [Layout.astro](file:///d:/study/blog/src/layouts/Layout.astro) 插入 `#bg-stage` 背景层（`position: fixed; inset: 0`，最低 z-index），承载 canvas / 降级图；仅 `#bg-stage` 顶层标记 `transition:persist` 跨 View Transitions 导航存活，`astro:after-swap` 重新绑定活节点并移除新模板带回的 `opacity-0`，避免切换闪屏。body 背景透明化，`--background` 保留为首屏兜底色与玻璃底色。
* [theme.css](file:///d:/study/blog/src/styles/theme.css) 新增玻璃与分区 scrim 的 CSS 变量（`--glass-opacity` / `--glass-blur` / `--glass-opacity-article` / `--scrim-*`），明暗各一套值，含移动端响应式覆盖；所有颜色变量化，不散落硬编码 rgba。`--accent` 等 token 微调向翡翠绿 / 黑曜铜色系靠拢，保持视觉统一。
* 非首页内容容器套毛玻璃（半透明实底 `color-mix(--background)` + `backdrop-filter`）；文章正文页取更高不透明度保阅读。首页分区透明度递减：hero 最透（无面板，文字靠 text-shadow + 局部 tint 兜底）→ 卡片 → 列表 → Header/Footer 最实。
* 修正 [theme.ts](file:///d:/study/blog/src/scripts/theme.ts) 中 `<meta name="theme-color">` 的取值（body 透明后 `getComputedStyle` 会取到透明），改为按主题写死代表色；`@media print` 隐藏 canvas；canvas 加 `aria-hidden`；首帧渲完后 opacity 渐变淡入防 FOUC。

## Non-goals

* 不做用户可见的 shader 风格切换 UI（registry 预留扩展能力，但本次不暴露给终端用户）。
* 不做主题色运行时计算引擎，仍是两套固定 token 靠属性选择器切换。
* 不引入 `vite-plugin-glsl`（`?raw` 足够）。
* 降级静态帧映射已定稿：`2.webp` → 翡翠（mode 0），`3.webp` → 黑曜（mode 2）；未采用的 `bg2.glsl` 与其降级帧 `1.webp` 已移除，shader 设计确定为翡翠/黑曜两套。
* 不做预渲染视频降级（AV1/WebM），实时 + 冻结帧 + 静态图的阶梯已覆盖质量与性能诉求。

## Impact

* 不新增依赖（`nanostores` 已在依赖中，vanilla 脚本与 React/Vue 岛屿均可订阅）。
* 背景为 client-only，不参与 SSR，不影响首屏 HTML 与 SEO；首屏先显示纯色 `--background`，canvas 首帧后淡入。
* 静态 webp 通过 ESM `import` 走 Vite/Astro 资产管线，获得 content-hash 缓存与 `PUBLIC_ASSET_PREFIX` 兼容；不放入 `public/`，避免 CDN 前缀失配。
