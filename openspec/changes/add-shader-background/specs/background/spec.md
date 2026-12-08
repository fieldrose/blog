# Background

## ADDED Requirements

### Requirement: 背景层位于所有组件最底层

Layout MUST 渲染一个 `#bg-stage` 元素，`position: fixed; inset: 0`，作为页面最底层背景载体。所有内容组件（Header / Main / Footer 及弹层）MUST 位于 `#bg-stage` 之上，`#bg-stage` MUST 设置 `pointer-events: none` 与 `aria-hidden="true"`，不拦截交互、不暴露给无障碍树。body MUST 保留 `--background` 作为首屏与降级兜底色，不得在背景未就绪时出现透明穿透导致的白屏或内容不可读。

#### Scenario: 内容始终在背景之上

- **GIVEN** 任意页面已加载
- **WHEN** 检查层叠
- **THEN** `#bg-stage` 的堆叠层级低于 Header、Main、Footer，且点击背景区域不会触发内容区的交互行为

### Requirement: shader 源与静态资产走 Vite 资产管线

`.glsl` 源 MUST 通过 `?raw` 后缀导入为字符串，MUST NOT 引入 `vite-plugin-glsl` 依赖。降级用 `.webp` MUST 通过 ESM `import` 引入以获得 content-hash URL，并兼容 `PUBLIC_ASSETS_PREFIX`；MUST NOT 放入 `public/` 目录。主题与 shader 预设（mode / uniforms / 降级图）的映射 MUST 集中在 `src/bg/registry.ts`，作为唯一配置入口。

#### Scenario: 不引入 glsl 插件

- **GIVEN** 构建配置
- **WHEN** 检查依赖
- **THEN** `package.json` 不含 `vite-plugin-glsl`，且 `.glsl` 以 `?raw` 方式导入

### Requirement: 明暗主题映射两套不同画面

明色主题（`data-theme="light"`）MUST 使用翡翠鎏金预设（shader mode 0），暗色主题（`data-theme="dark"`）MUST 使用黑曜熔金预设（shader mode 2）。主题切换时，运行中的 shader/frozen 层 MUST 更新对应 uniform；若处于 frozen 态，MUST 渲染一帧新主题画面后再停止。切换 MUST 与现有 CSS 主题过渡体感对齐（约 600ms tween），不得硬切。现有主题切换机制（`data-theme` 属性、localStorage 持久化、系统偏好跟随、内联防 FOUC 脚本）MUST 保持不变。

#### Scenario: 切换主题更换画面

- **GIVEN** 页面处于明色主题，shader 正在渲染 mode 0
- **WHEN** 用户切换到暗色主题
- **THEN** `u_params.w` 变为 2，画面过渡为黑曜风格；若当前为 frozen 态，则渲染一帧 mode 2 后停止，不出现 mode 0 的残留帧

### Requirement: 降级阶梯

背景渲染 MUST 优先尝试动态渲染，并按以下阶梯降级，每次降级 MUST 更新全局状态的 `tier` 与 `reason`：L1 `shader`（实时）→ L2 `frozen`（停止 RAF、保留 canvas 最后一帧）→ L3 `static`（降级 webp）→ L4 `gradient`（CSS 渐变）。低帧 / `prefers-reduced-motion` / `saveData` / 页面切后台 MUST 降到 frozen 而非 static；仅当 WebGL2 不可用、上下文创建失败、shader 编译报错或触发 `webglcontextlost` 时才降到 static；webp 加载失败时降到 gradient。低帧降级 MUST 仅在当前会话生效（冻结在最后一帧），MUST NOT 写入持久化标记，下次加载 MUST 重新尝试动态渲染。

#### Scenario: 低帧降级为冻结帧

- **GIVEN** 设备支持 WebGL2，但 shader 运行后连续 30 帧 FPS 低于 24
- **WHEN** 判定成立
- **THEN** 渲染层级变为 `frozen`，RAF 停止，canvas 保留最后一帧，不写入持久化降级标记（下次加载重新尝试 shader），`window.__bgStatus.reason` 记录低帧

#### Scenario: 无 WebGL 降级为静态图

- **GIVEN** 浏览器不支持 WebGL2（`getContext('webgl2')` 返回 null）
- **WHEN** 背景初始化
- **THEN** 跳过 shader 编译，直接渲染对应主题的降级 webp，层级为 `static`

#### Scenario: 静态图加载失败降级为渐变

- **GIVEN** 处于 static 层级，降级 webp 请求返回错误
- **WHEN** `<img>` 触发 `error`
- **THEN** 隐藏 img，显示 `--background` 起的 CSS 渐变兜底，层级为 `gradient`

### Requirement: 环境检测与全局状态

`src/bg/detect.ts` MUST 独立检测 WebGL2 支持、`prefers-reduced-motion`、`saveData` 及低端启发式，且 MUST NOT 在检测阶段执行渲染。检测结果与当前渲染层级（`tier` / `reason` / `fps`）MUST 同步到一个 nanostores 全局状态；开发环境 MUST 把该状态挂到 `window.__bgStatus` 并输出结构化日志，便于排查。全局状态本身 MUST NOT 持久化（每次启动重新检测）。

#### Scenario: reduced-motion 不渲染动画

- **GIVEN** 系统开启「减少动态效果」
- **WHEN** 背景初始化
- **THEN** 层级为 `frozen`（渲染单帧后停止），不持续动画，`reason` 记录 `reduced-motion`

### Requirement: 首屏无闪烁与跨导航持久化

首屏绘制前 body MUST 显示 `--background` 纯色；canvas 首帧渲染完成后 `#bg-stage` MUST 通过 opacity 渐变淡入（约 800ms），不得出现纯色→画面的硬切闪烁。`#bg-stage` MUST 通过 `transition:persist`（仅顶层节点，子 canvas/img 不得重复标记）在 View Transitions 导航间存活；`astro:after-swap` 时运行时 MUST 重新绑定到当前活的舞台节点、移除新模板带回的 `opacity-0` 类，确保背景持续可见，不得在切换间出现白闪；若 canvas 节点被替换导致 WebGL 上下文失效，MUST 在新 canvas 上重建渲染管线。处于 `static` 层级时，降级 webp MUST 在 `<img>` `onload` 后才显示，加载完成前 `#bg-stage` 保持透明以露出 body `--background` 纯色基底，MUST NOT 露出空 canvas 或渐变。

#### Scenario: 刷新不闪白

- **GIVEN** 正常设备首次访问
- **WHEN** 刷新页面
- **THEN** 首帧为 `--background` 纯色，随后背景在 ~800ms 内淡入，无可见跳变

### Requirement: 毛玻璃与分区透明度

内容容器 MUST 使用毛玻璃底：`--background` 按 `--glass-opacity` 与透明混合 + `backdrop-filter` 模糊，所有参数 MUST 由 CSS 变量控制并可在明暗主题与移动端分别取值。文章正文页使用 `--glass-opacity-article` 控制（当前预览阶段与 `--glass-opacity` 统一取 0.5，后续可按可读性回调分离）。首页内容容器、Header 与 Footer MUST 与非首页内容容器一致使用毛玻璃（`--glass-opacity`），宽度 / 圆角 / 透明度互相对齐，MUST NOT 使用不透明度 1 的实心面板。首页各区域 MUST 按分区设置 `--scrim-*` 透明度：hero 最透（无面板，仅文字靠 `text-shadow` 与 `--scrim-hero-text` 局部 tint 兜底）→ 卡片 → 列表。所有颜色与透明度 MUST 变量化，不得散落硬编码 `rgba`。

#### Scenario: 文章页玻璃更实

- **GIVEN** 打开一篇文章正文
- **WHEN** 检查内容容器玻璃底
- **THEN** 其不透明度使用 `--glass-opacity-article`（高于普通内容页的 `--glass-opacity`），背景透出比例更低

#### Scenario: hero 最透且文字可读

- **GIVEN** 首页 hero 区域
- **WHEN** 检查 hero
- **THEN** hero 无全宽玻璃面板（`--scrim-hero` 为 0），背景完整可见；hero 文字带 `text-shadow` 与局部 tint，在高对比背景纹理上保持可读

### Requirement: 毛玻璃渲染隔离

`.bg-glass` / `.bg-glass-strong` 的背景、边框与 `backdrop-filter` MUST 渲染在 `::before` 伪元素上；宿主元素自身 MUST NOT 持有 `backdrop-filter`、`filter`、`transform` 或 `perspective`，以免为其 `position: fixed` 后代创建包含块。宿主元素 MUST 设 `position: relative` 与 `isolation: isolate`，使负 `z-index` 的 `::before` 被限制在当前层叠上下文内、始终位于内容之下。

#### Scenario: 移动端固定元素相对视口定位

- **GIVEN** 移动端视口，内容容器（`.bg-glass` / `.bg-glass-strong`）内部存在 `position: fixed` 元素（如返回顶部按钮）
- **WHEN** 检查该固定元素的定位
- **THEN** 其包含块为视口而非内容容器：容器自身 `backdrop-filter` 为 `none`，滚动时固定元素距视口底部的距离保持不变，不随页面滚动钉到文档底部

#### Scenario: 兄弟面板不遮挡彼此浮层

- **GIVEN** Header、内容容器（main）、Footer 依次作为兄弟节点渲染，各自因 `isolation: isolate` 形成层叠上下文，内部含高 `z-index` 浮层（Header 的设置 / 登录弹窗、main 内的返回顶部按钮）
- **WHEN** 检查绘制顺序
- **THEN** 三者在父级显式声明 `z-index` 且 Header > main > Footer，使前序面板内的浮层绘制在后序面板之上，不被后续兄弟面板覆盖

### Requirement: 背景图层显隐卫生

运行时 MUST 按当前 `tier` 确定性控制 `#bg-stage` 内各图层（canvas / `#bg-fallback` / snapshot）的显隐：`shader` 与 `frozen` 态 MUST 显示 canvas、隐藏 `#bg-fallback`；`gradient` 态 MUST 隐藏 canvas 与 `#bg-fallback`；`static` 态的 `#bg-fallback` MUST 在降级 webp `onload` 后才显示。每次 `astro:after-swap`（`resync`）MUST 重置图层显隐，覆盖 View Transitions `transition:persist` 可能跨导航携带的行内 `display` 残留，MUST NOT 出现非 `static` 态下 `#bg-fallback` 因空 `src` 显示为坏图的情况。

#### Scenario: 非 static 态不露出空降级图

- **GIVEN** 处于 `shader` 或 `frozen` 态，刚完成一次客户端导航
- **WHEN** 检查 `#bg-fallback`
- **THEN** 其 `display` 为 `none`，即使 `src` 为空也不渲染出坏图图标；canvas 正常显示

### Requirement: 可访问性、打印与浏览器主题色

`#bg-stage` 与 canvas MUST 加 `aria-hidden`，不可聚焦。`@media print` MUST 隐藏背景层，避免打印文章带出彩色噪点。`<meta name="theme-color">` MUST 按主题写死代表色并随 `data-theme` 更新，MUST NOT 依赖 `getComputedStyle(body).backgroundColor`（body 透明化后取值不可靠）。

#### Scenario: 打印无背景

- **GIVEN** 触发浏览器打印预览
- **WHEN** 渲染打印介质
- **THEN** `#bg-stage` 不显示，文章内容按纯色背景打印

#### Scenario: 主题色随主题更新

- **GIVEN** body 已透明化，Android 浏览器读取 theme-color
- **WHEN** 切换明/暗主题
- **THEN** `<meta name="theme-color">` 分别取明/暗代表色，不取到透明值
