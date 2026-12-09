# Background

## ADDED Requirements

### Requirement: 背景层位于所有组件最底层

Layout MUST 渲染一个 `#bg-stage` 元素，`position: fixed` 并覆盖整个视口（`top: 0; left: 0; width: 100%; height: 100lvh`），作为页面最底层背景载体。高度 MUST 使用最大视口高度单位 `lvh`，避免移动端地址栏收展改变舞台尺寸。所有内容组件（Header / Main / Footer 及弹层）MUST 位于 `#bg-stage` 之上，`#bg-stage` MUST 设置 `pointer-events: none` 与 `aria-hidden="true"`，不拦截交互、不暴露给无障碍树。body MUST 保留 `--background` 作为首屏与降级兜底色，不得在背景未就绪时出现透明穿透导致的白屏或内容不可读。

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

在非文章正文页且未开启简略动画时，背景渲染 MUST 优先尝试动态渲染，并按以下阶梯降级，每次降级 MUST 更新全局状态的 `tier` 与 `reason`：L1 `shader`（实时）→ L2 `frozen`（停止 RAF、按固定时刻渲染并保留 canvas 单帧）→ L3 `static`（降级 webp）→ L4 `gradient`（CSS 渐变）。低帧 / `prefers-reduced-motion` / `saveData` / 页面切后台 MUST 降到 frozen 而非 static；仅当 WebGL2 不可用、上下文创建失败、shader 编译报错或触发 `webglcontextlost` 时才降到 static；webp 加载失败时降到 gradient。低帧降级 MUST 仅在当前会话生效（冻结为固定时刻的单帧画面），MUST NOT 写入持久化标记，下次加载 MUST 重新尝试动态渲染。文章路由与简略动画属于策略冻结，复用 `frozen` 层级但不属于低帧性能降级。

#### Scenario: 低帧降级为冻结帧

- **GIVEN** 设备支持 WebGL2，但 shader 运行后连续 30 帧 FPS 低于 24
- **WHEN** 判定成立
- **THEN** 渲染层级变为 `frozen`，RAF 停止，canvas 保留固定时刻的单帧画面，不写入持久化降级标记（下次加载重新尝试 shader），`window.__bgStatus.reason` 记录低帧

#### Scenario: 无 WebGL 降级为静态图

- **GIVEN** 浏览器不支持 WebGL2（`getContext('webgl2')` 返回 null）
- **WHEN** 背景初始化
- **THEN** 跳过 shader 编译，直接渲染对应主题的降级 webp，层级为 `static`

#### Scenario: 静态图加载失败降级为渐变

- **GIVEN** 处于 static 层级，降级 webp 请求返回错误
- **WHEN** `<img>` 触发 `error`
- **THEN** 隐藏 img，显示 `--background` 起的 CSS 渐变兜底，层级为 `gradient`

### Requirement: 文章正文页的策略冻结

文章正文页（`/zh/posts/<slug>` 与 `/en/posts/<slug>`，不含列表及分页）在 WebGL2 可用时 MUST 在有效首帧后立即进入 `frozen` 并停止 RAF，MUST NOT 等待低帧采样。直接访问、刷新与客户端导航均 MUST 遵守该策略；文章间导航持续 frozen，取消简略动画不得解除文章冻结。

#### Scenario: 文章入口立即冻结

- **GIVEN** WebGL2 可用、FPS 正常且简略动画默认关闭
- **WHEN** 直接打开、刷新或通过客户端导航进入文章正文页
- **THEN** 有效首帧后立即停止 RAF 并进入 `frozen`，不经过 FPS 低帧判定；继续切换同专栏或其他文章时始终保持 frozen

#### Scenario: 离开文章页后恢复动态背景

- **GIVEN** 背景仅因文章路由处于 `frozen`，简略动画已关闭且无其他冻结约束
- **WHEN** 通过客户端导航返回首页或其他非文章正文页
- **THEN** 清空旧 FPS 采样并恢复 `shader` 渲染；若进入另一篇文章或存在其他冻结约束，则保持 `frozen`

### Requirement: 简略动画的全局策略冻结

「简略动画效果」 MUST 默认关闭并沿用 `reading-settings.simpleAnimation` 持久化。阅读设置 MUST 同步根元素 `data-simple-animation="on|off"`，首屏脚本 MUST 在背景初始化前恢复该属性。背景引擎 MUST 只读取并监听该 DOM 属性，MUST NOT 直接依赖 Pinia / reading store 或新增持久化键。开启时 shader MUST 立即冻结并在所有路由与刷新后保持。关闭时仅移除该用户约束：无其他冻结约束的非文章页立即恢复，文章页待进入非文章页后恢复。系统减动画等独立约束不得解除，`static` / `gradient` 不得因此升级。

#### Scenario: 开启简略动画并跨会话保持

- **GIVEN** 非文章页 shader 正在渲染，简略动画处于关闭状态
- **WHEN** 用户勾选「简略动画效果」
- **THEN** 背景立即冻结（按固定时刻渲染单帧），`reading-settings.simpleAnimation` 持久化为 `true`，根元素 `data-simple-animation` 为 `on`；刷新或重新打开任意页面后仍保持 frozen

#### Scenario: 客户端导航保留简略动画偏好

- **GIVEN** 简略动画已开启，非文章页背景处于 `frozen`
- **WHEN** 通过 ClientRouter 进入文章页再返回非文章页
- **THEN** `astro:before-swap` 将当前 `data-simple-animation="on"` 复制到新文档根元素，交换后不得出现短暂恢复 shader 的区间，目标页按路由策略保持 frozen

#### Scenario: 取消简略动画按路由恢复

- **GIVEN** 简略动画已开启且背景处于策略冻结
- **WHEN** 用户在非文章页取消勾选
- **THEN** 若无其他冻结约束则立即恢复 shader；若在文章页取消勾选则继续 frozen，直至进入无其他冻结约束的非文章页才恢复；`prefers-reduced-motion` / `saveData` 导致的 frozen 不恢复

### Requirement: 冻结帧的导航恢复与尺寸同步

非文章页的低帧 `frozen` 在客户端导航后可按既有策略重试 `shader`，重试前 MUST 清空旧 FPS 采样，不得因历史低帧样本立即再次冻结；文章路由、简略动画、`prefers-reduced-motion` / `saveData` 的策略冻结 MUST 优先，不得因该重试路径启动 RAF。`static` / `gradient` 层级 MUST NOT 通过该路径升级。冻结态 canvas 因 viewport resize 改写实际尺寸后 MUST 补绘一帧，确保绘图缓冲与新的 `u_resolution` 一致且背景持续可见。所有冻结态重绘（初始冻结、导航重绑、resize、主题切换）MUST 使用同一个固定时刻渲染，使冻结画面不随加载时机或导航漂移，半透明毛玻璃面板透出的背景明暗在不同文章页之间保持一致。

#### Scenario: 非文章页低帧后的导航重试

- **GIVEN** 背景因 `low-fps` 在非文章页进入 `frozen`
- **WHEN** 通过客户端导航进入另一非文章页，且简略动画与系统减动画等策略冻结均未启用
- **THEN** 清空旧 FPS 采样并重新尝试 `shader`；若目标为文章正文页或存在任一策略冻结条件，则保持 `frozen`

#### Scenario: 冻结背景随视口尺寸更新

- **GIVEN** 背景处于 `frozen` 且 canvas 当前帧可见
- **WHEN** viewport 尺寸变化导致 canvas 实际宽度或高度被重写
- **THEN** 使用更新后的尺寸补绘一帧，canvas 不保持透明，WebGL 上下文不丢失；补绘画面与初始冻结画面构图一致

#### Scenario: 文章间切换背景观感一致

- **GIVEN** 已在一篇文章正文页，背景处于 `frozen`
- **WHEN** 切换同专栏另一篇文章，或刷新、调整窗口尺寸触发冻结态重绘
- **THEN** canvas 始终以固定时刻渲染，画面构图与明暗一致，半透明内容面板的观感不发生变化

#### Scenario: 运行态 resize 同步重绘不闪底色

- **GIVEN** 背景处于 shader 运行态，`#bg-stage` 的兜底底色为当前主题的 `--background`（明色偏白 / 暗色偏黑）
- **WHEN** 拖动窗口导致 viewport 连续变化，ResizeObserver 反复改写 canvas 实际宽度或高度
- **THEN** 每次尺寸重写后 MUST 在同一个 ResizeObserver 回调内同步渲染一帧（不等下一次 RAF），使被清空的绘图缓冲在合成前已恢复为有效画面；连续 resize 过程中 MUST NOT 出现 `--background` 纯色闪烁

### Requirement: 移动端滚动与背景稳定

移动端滚动 MUST NOT 改变 `#bg-stage` 的尺寸或使 shader 画面发生位移 / 缩放：舞台高度固定为 `100lvh`，地址栏收起与展开始终取最大视口高度，不得触发 canvas 重建。根滚动容器 MUST 设置 `overscroll-behavior-y: none`，阻止滚动链与橡皮筋回弹把固定背景一起拖动。

#### Scenario: 地址栏收展不重建背景

- **GIVEN** 移动端页面可滚动，背景处于 shader 运行态
- **WHEN** 用户上下滚动，浏览器地址栏收起或展开
- **THEN** `#bg-stage` 高度与 canvas 实际尺寸保持不变，背景画面不随滚动发生位移或缩放，滚动结束后不出现闪烁

#### Scenario: 滚动不回弹带动背景

- **GIVEN** 移动端页面已滚动到顶部或底部
- **WHEN** 用户继续下拉或上推触发 overscroll
- **THEN** 根滚动容器不产生橡皮筋回弹或滚动链，固定背景层不随回弹位移

### Requirement: 环境检测与全局状态

`src/bg/detect.ts` MUST 独立检测 WebGL2 支持、`prefers-reduced-motion`、`saveData` 及低端启发式，且 MUST NOT 在检测阶段执行渲染。检测结果与当前渲染层级（`tier` / `reason` / `fps`）MUST 同步到一个 nanostores 全局状态；开发环境 MUST 把该状态挂到 `window.__bgStatus` 并输出结构化日志，便于排查。背景运行状态与低帧降级决定 MUST NOT 持久化（每次启动重新检测）；简略动画用户偏好由既有阅读设置独立持久化，不属于背景运行状态。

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

内容容器 MUST 使用毛玻璃底：`--background` 按 `--glass-opacity` 与透明混合 + `backdrop-filter` 模糊，所有参数 MUST 由 CSS 变量控制并可在明暗主题与移动端分别取值。文章正文页使用 `--glass-opacity-article` 控制（当前预览阶段与 `--glass-opacity` 统一取 0.5，后续可按可读性回调分离）。首页内容容器、Header、Footer 与分页导航 MUST 与非首页内容容器一致使用毛玻璃（`--glass-opacity`），宽度 / 圆角 / 透明度互相对齐，MUST NOT 使用不透明度 1 的实心面板。首页各区域 MUST 按分区设置 `--scrim-*` 透明度：hero 最透（无面板，仅文字靠 `text-shadow` 与 `--scrim-hero-text` 局部 tint 兜底）→ 卡片 → 列表。所有颜色与透明度 MUST 变量化，不得散落硬编码 `rgba`。

#### Scenario: 文章页玻璃透明度与普通面板一致

- **GIVEN** 打开一篇文章正文
- **WHEN** 检查内容容器玻璃底
- **THEN** 其不透明度使用 `--glass-opacity-article: 0.5`，与普通内容页的 `--glass-opacity` 一致；长文章通过视口高度的 sticky 模糊层保持效果，不通过提高实底透明度兜底

#### Scenario: hero 最透且文字可读

- **GIVEN** 首页 hero 区域
- **WHEN** 检查 hero
- **THEN** hero 无全宽玻璃面板（`--scrim-hero` 为 0），背景完整可见；hero 文字带 `text-shadow` 与局部 tint，在高对比背景纹理上保持可读

#### Scenario: 分页导航与其它面板一致

- **GIVEN** 文章列表页存在多页分页
- **WHEN** 检查分页导航面板
- **THEN** 其宽度（`app-layout`）、圆角（`rounded-2xl`）与透明度（`--glass-opacity`）与内容区、页脚对齐，且与相邻面板的上下间距一致

### Requirement: 毛玻璃渲染隔离

`.bg-glass` 与 `.bg-glass-strong` 的背景、边框和模糊 MUST 位于 `::before`。文章正文 MUST 使用 `.bg-glass-frame`：边框与 `overflow: clip` 位于外层，半透明底色与 `backdrop-filter` 位于其子元素 `.bg-glass-layer`，该层 MUST 为 `position: sticky`、高度 `100dvh`，模糊层本身不得随文章长度增长。宿主 MUST 设 `position: relative` 与 `isolation: isolate`，且 MUST NOT 持有 `backdrop-filter`、`filter`、`transform` 或 `perspective`，以免改变 `position: fixed` 后代的包含块。

#### Scenario: 超高文章仍保持背景模糊

- **GIVEN** 文章正文容器高度远超视口高度
- **WHEN** 在文章顶部、中段与底部检查玻璃面板
- **THEN** `.bg-glass-layer` 高度恒为 `100dvh` 且随滚动覆盖可见区域，面板边角由外层 `overflow: clip` 裁剪；正文在各滚动位置均保持与短文章一致的模糊与透明度，不因文章长度出现「只剩底色」的差异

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
