// WebGL2 背景引擎：启动、渲染循环、降帧冻结、主题交叉淡化、降级阶梯。
// 稳态仅一个 WebGL 上下文；主题切换用一张 2D 快照画布做交叉淡化，避免双倍片元开销。
import { BG_FRAGMENT, getBgPreset, type BgPreset, type BgTheme } from "./registry";
import { detectBgEnv, type BgEnv } from "./detect";
import { setBgStatus, type BgTier } from "./store";

const VERT_SRC = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const STAGE_ID = "bg-stage";
const CANVAS_ID = "bg-canvas";
const SNAPSHOT_ID = "bg-snapshot";
const IMG_ID = "bg-fallback";

const TARGET_FPS = 30;
const MIN_FPS = 24;
const SAMPLE_MS = 2000;
const FADE_MS = 600;
// 冻结态（文章页 / 策略冻结）统一使用的固定时刻（秒）。
// 若按 performance.now() 取帧，冻结画面会随加载或 resize 时机漂移，
// 让半透明的毛玻璃内容面板透出的背景明暗发生变化，观感不一致。
const FROZEN_TIME = 0;
// 使 shader 视差偏移为 0 的 u_view 取值（见 fluid-jade-nebula-core.glsl 的 drag 计算）
const NEUTRAL_VIEW: [number, number] = [0.35, 0.12];
const MAX_DPR_DESKTOP = 1.25;
const MAX_DPR_MOBILE = 0.75;

function readTheme(): BgTheme {
  return document.documentElement.getAttribute("data-theme") === "dark"
    ? "dark"
    : "light";
}

function maxDpr(): number {
  return window.matchMedia("(max-width: 640px)").matches
    ? MAX_DPR_MOBILE
    : MAX_DPR_DESKTOP;
}

function isArticleRoute(pathname: string): boolean {
  return /^\/(?:zh|en)\/posts\/(?!\d+\/?$).+/.test(pathname);
}

function readSimpleAnimation(): boolean {
  return document.documentElement.getAttribute("data-simple-animation") === "on";
}

class BackgroundEngine {
  private stage: HTMLElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private snapshot: HTMLCanvasElement | null = null;
  private snapshotCtx: CanvasRenderingContext2D | null = null;
  private img: HTMLImageElement | null = null;

  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private locs: Record<string, WebGLUniformLocation | null> = {};

  private raf = 0;
  private running = false;
  private startTime = 0;
  private lastFrameTs = 0;
  private frameDeltas: number[] = [];

  private inited = false;
  private tier: BgTier = "gradient";
  private freezeReason: string | null = null;
  private env: BgEnv | null = null;
  private currentTheme: BgTheme = "light";
  private resizeObserver: ResizeObserver | null = null;

  // ---------- 生命周期 ----------

  init(): void {
    if (this.inited) return;
    this.inited = true;

    const stage = document.getElementById(STAGE_ID);
    if (!stage) return;
    this.stage = stage;

    this.canvas = document.getElementById(CANVAS_ID) as HTMLCanvasElement | null;
    this.snapshot = document.getElementById(SNAPSHOT_ID) as HTMLCanvasElement | null;
    this.img = document.getElementById(IMG_ID) as HTMLImageElement | null;
    if (this.snapshot) {
      this.snapshotCtx = this.snapshot.getContext("2d");
    }

    const env = detectBgEnv();
    this.env = env;
    setBgStatus({ env });

    // Retry dynamic rendering unless a route or preference requires a freeze.
    // Runtime degradation stays session-only; WebGL failure uses static assets.
    if (!env.webgl2) {
      this.goStatic("no-webgl2");
      return;
    }
    if (!this.initGL()) {
      this.goStatic("gl-init-failed");
      return;
    }

    this.currentTheme = readTheme();
    this.applyPreset();
    this.resize();
    this.observeResize();
    this.observeVisibility();

    const freezeReason = this.policyFreezeReason();
    if (freezeReason) {
      // Render one valid frame before applying route or preference freezes.
      this.renderFrame(performance.now(), FROZEN_TIME);
      this.fadeIn();
      this.freeze(freezeReason);
      return;
    }

    this.startLoop();
  }

  /**
   * 重新绑定到当前活的舞台节点。
   * View Transitions 即便标记了 persist，也可能替换节点或重置属性，
   * 导致 this.stage / this.canvas 指向分离节点、opacity-0 被带回。
   * 每次同步都重新取一次活引用，确保后续操作落在真实 DOM 上。
   */
  private rebindDOM(): void {
    const live = document.getElementById(STAGE_ID);
    if (!live) return;
    const changed = live !== this.stage;
    this.stage = live;
    this.canvas = live.querySelector(`#${CANVAS_ID}`) as HTMLCanvasElement | null;
    this.snapshot = live.querySelector(`#${SNAPSHOT_ID}`) as HTMLCanvasElement | null;
    this.img = live.querySelector(`#${IMG_ID}`) as HTMLImageElement | null;
    if (this.snapshot) this.snapshotCtx = this.snapshot.getContext("2d");
    if (changed && this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.observeResize();
    }
  }

  private policyFreezeReason(): string | null {
    if (isArticleRoute(window.location.pathname)) return "article-route";
    if (this.env?.reducedMotion || this.env?.saveData) {
      return "reduced-motion-or-save-data";
    }
    if (readSimpleAnimation()) return "simple-animation";
    return null;
  }

  private reconcileMotion(retryLowFps: boolean): void {
    if (this.tier === "static" || this.tier === "gradient") return;

    const freezeReason = this.policyFreezeReason();
    if (freezeReason) {
      // Preserve the performance reason while a policy freeze takes precedence.
      if (this.tier === "frozen" && this.freezeReason === "low-fps") {
        this.stopLoop();
      } else {
        this.freeze(freezeReason);
      }
      return;
    }

    if (document.hidden) return;
    if (this.tier === "frozen") {
      if (this.freezeReason === "low-fps" && !retryLowFps) return;
      this.startLoop();
    } else if (this.tier === "shader" && !this.running) {
      this.startLoop();
    }
  }

  /** 在 View Transitions 后重新同步（节点 / 主题 / 渲染状态可能重建） */
  resync(): void {
    this.rebindDOM();
    if (!this.inited) {
      this.init();
      return;
    }
    // 导航后新模板可能把 opacity-0 带回来，强制可见
    this.fadeIn();

    // canvas 若被 VT 替换，旧 GL 上下文已失效（gl.canvas !== 当前 canvas），
    // shader / frozen 态需在新 canvas 上重建管线
    if (
      (this.tier === "shader" || this.tier === "frozen") &&
      this.gl &&
      this.canvas &&
      this.gl.canvas !== this.canvas
    ) {
      this.gl = null;
      this.program = null;
      this.locs = {};
      if (!this.initGL()) {
        this.goStatic("gl-rebind-failed");
        return;
      }
      this.resize();
      if (this.tier === "frozen") {
        this.renderFrame(performance.now(), FROZEN_TIME);
      }
    }

    // 主题可能在其它页面被改过
    this.setTheme(readTheme());

    if (this.tier === "static") {
      // 节点替换后 img 可能丢失 src，重新加载并在就绪后显示
      this.loadFallbackAndReveal();
    } else if (this.tier !== "gradient") {
      this.reconcileMotion(true);
    }
    // 重置持久化 / 替换节点可能携带的行内显隐样式
    this.syncLayers();
  }

  // ---------- GL 初始化 ----------

  private initGL(): boolean {
    if (!this.canvas) return false;
    try {
      const gl = this.canvas.getContext("webgl2", {
        antialias: false,
        alpha: true,
        premultipliedAlpha: false,
        powerPreference: "low-power",
        // 保留绘制缓冲：frozen 态停 RAF 后最后一帧不被合成器清成黑屏，
        // 同时让主题交叉淡化的 drawImage 快照能读到真实像素。
        preserveDrawingBuffer: true,
      });
      if (!gl) return false;
      this.gl = gl;
    } catch {
      return false;
    }

    const program = this.buildProgram();
    if (!program) return false;
    this.program = program;
    this.gl.useProgram(program);

    const quad = this.gl.createBuffer();
    if (!quad) return false;
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, quad);
    this.gl.bufferData(
      this.gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      this.gl.STATIC_DRAW,
    );
    const posLoc = this.gl.getAttribLocation(program, "a_pos");
    this.gl.enableVertexAttribArray(posLoc);
    this.gl.vertexAttribPointer(posLoc, 2, this.gl.FLOAT, false, 0, 0);

    this.locs = {
      u_resolution: this.gl.getUniformLocation(program, "u_resolution"),
      u_time: this.gl.getUniformLocation(program, "u_time"),
      u_params: this.gl.getUniformLocation(program, "u_params"),
      u_view: this.gl.getUniformLocation(program, "u_view"),
    };

    this.canvas.addEventListener("webglcontextlost", this.onContextLost);
    return true;
  }

  private compile(type: number, src: string): WebGLShader | null {
    const gl = this.gl;
    if (!gl) return null;
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      if (import.meta.env.DEV) {
        // eslint-disable-next-line no-console
        console.error("[bg] shader compile error:", log);
      }
      return null;
    }
    return shader;
  }

  private buildProgram(): WebGLProgram | null {
    const gl = this.gl;
    if (!gl) return null;
    const vs = this.compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.compile(gl.FRAGMENT_SHADER, BG_FRAGMENT);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (import.meta.env.DEV) {
        // eslint-disable-next-line no-console
        console.error("[bg] program link error:", gl.getProgramInfoLog(program));
      }
      gl.deleteProgram(program);
      return null;
    }
    return program;
  }

  // ---------- 尺寸 ----------

  private observeResize(): void {
    if (typeof ResizeObserver !== "undefined" && this.stage) {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(this.stage);
    } else {
      window.addEventListener("resize", this.resize);
    }
  }

  private resize = (): void => {
    if (!this.canvas || !this.gl) return;
    const stage = this.stage;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const scale = Math.min(window.devicePixelRatio || 1, maxDpr());
    const w = Math.max(1, Math.floor(rect.width * scale));
    const h = Math.max(1, Math.floor(rect.height * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.snapshot && (this.snapshot.width !== w || this.snapshot.height !== h)) {
      this.snapshot.width = w;
      this.snapshot.height = h;
    }
    this.gl.viewport(0, 0, w, h);
    if (this.tier === "frozen") {
      // Resizing clears the drawing buffer, so restore the frozen frame once.
      // 固定时刻重绘：尺寸变化不改变冻结画面的构图与明暗。
      this.renderFrame(performance.now(), FROZEN_TIME);
    } else if (this.tier === "shader") {
      // 修改 canvas.width/height 会按规范清空绘制缓冲（透明）。若等下一次 RAF
      // 再绘制，这一帧就会与 #bg-stage 的兜底底色（明色偏白 / 暗色偏黑）合成，
      // 拖动窗口时每个 resize 事件都会闪一次。ResizeObserver 回调在绘制前执行，
      // 因此这里同步补一帧，清空后的缓冲不会被合成器采样到。
      this.renderFrame(performance.now());
    }
  };

  // ---------- 渲染 ----------

  private applyPreset(): void {
    // mode / params 在下一次 renderFrame 读取 currentTheme，无需立即上传
  }

  private renderFrame(
    now: number,
    atTime = (now - this.startTime) / 1000
  ): void {
    const gl = this.gl;
    if (!gl || !this.program) return;
    const preset: BgPreset = getBgPreset(this.currentTheme);

    const t = atTime;
    gl.uniform2f(this.locs.u_resolution ?? null, this.canvas!.width, this.canvas!.height);
    gl.uniform1f(this.locs.u_time ?? null, t);
    gl.uniform4f(
      this.locs.u_params ?? null,
      preset.params[0],
      preset.params[1],
      preset.params[2],
      preset.mode,
    );
    gl.uniform2f(this.locs.u_view ?? null, NEUTRAL_VIEW[0], NEUTRAL_VIEW[1]);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private startLoop(): void {
    if (this.running) return;
    this.running = true;
    this.tier = "shader";
    this.freezeReason = null;
    this.startTime = performance.now();
    this.frameDeltas = [];
    this.lastFrameTs = this.startTime;
    setBgStatus({ tier: "shader", reason: "running", fps: null });
    this.syncLayers();
    const tick = (now: number): void => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(tick);
      // 限帧到 TARGET_FPS
      if (now - this.lastFrameTs < 1000 / TARGET_FPS - 1) return;
      const delta = now - this.lastFrameTs;
      this.lastFrameTs = now;
      // 定长滑窗：保留最近 60 个渲染间隔（约 2s @ 30fps）
      this.frameDeltas.push(delta);
      if (this.frameDeltas.length > 60) this.frameDeltas.shift();
      this.renderFrame(now);
      this.fadeIn();
      this.sampleFps(now);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private sampleFps(now: number): void {
    const elapsed = now - this.startTime;
    if (elapsed < SAMPLE_MS) return;
    const deltas = this.frameDeltas.slice(-40);
    if (deltas.length < 20) return;
    const avg = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    const fps = 1000 / avg;
    setBgStatus({ fps: Math.round(fps) });
    if (fps < MIN_FPS) {
      // 连续低帧 → 冻结在当前渲染帧（保留动态观感的最后一帧），
      // 仅本次会话生效，下次加载重新尝试动态渲染。
      this.freeze("low-fps");
    }
  }

  private stopLoop(): void {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private freeze(reason: string): void {
    this.stopLoop();
    this.tier = "frozen";
    this.freezeReason = reason;
    setBgStatus({ tier: "frozen", reason });
    this.syncLayers();
    // 冻结前按固定时刻重绘一帧：即便从运行态（首页）进入文章页，
    // 所有文章页也呈现同一背景，半透明内容面板的观感保持一致。
    this.renderFrame(performance.now(), FROZEN_TIME);
  }

  // ---------- 降级 ----------

  private goStatic(reason: string): void {
    this.stopLoop();
    this.tier = "static";
    setBgStatus({ tier: "static", reason });
    // 先隐藏 canvas/快照，舞台保持透明 → 露出 body 的 --background 白色基底；
    // 静态图加载完成后再淡入，避免加载过程中露出空 canvas 或渐变。
    if (this.canvas) this.canvas.style.display = "none";
    if (this.snapshot) this.snapshot.style.display = "none";
    this.loadFallbackAndReveal();
  }

  private goGradient(reason: string): void {
    this.stopLoop();
    this.tier = "gradient";
    setBgStatus({ tier: "gradient", reason });
    this.syncLayers();
    if (this.snapshot) this.snapshot.style.display = "none";
    this.fadeIn();
  }

  private loadFallbackAndReveal(): void {
    const img = this.img;
    if (!img) {
      this.goGradient("no-fallback-img");
      return;
    }
    const preset = getBgPreset(this.currentTheme);
    const reveal = () => {
      img.style.display = "block";
      this.fadeIn();
    };
    // 同一资源且已缓存完成 → 直接显示
    if (
      img.src === preset.fallback &&
      img.complete &&
      img.naturalWidth > 0
    ) {
      reveal();
      return;
    }
    img.onload = reveal;
    img.onerror = () => this.goGradient("fallback-img-load-failed");
    img.src = preset.fallback;
  }

  private onContextLost = (e: Event): void => {
    e.preventDefault();
    this.goStatic("context-lost");
  };

  private observeVisibility(): void {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        // 切后台：暂停 RAF（不改变 tier，回前台恢复）
        this.stopLoop();
      } else {
        this.reconcileMotion(false);
      }
    });
  }

  syncMotionPreference(): void {
    if (!this.inited) return;
    this.reconcileMotion(false);
  }

  // ---------- 主题切换 ----------

  setTheme(theme: BgTheme): void {
    if (!this.inited || theme === this.currentTheme) return;
    this.currentTheme = theme;

    if (this.tier === "gradient") return;

    if (this.tier === "static") {
      // 静态图：新图淡入覆盖旧图
      this.crossfadeImage();
      return;
    }

    // shader / frozen：快照当前帧 → 底层切 mode 渲染 → 快照淡出
    this.crossfadeSnapshot();
  }

  private crossfadeSnapshot(): void {
    if (!this.canvas || !this.snapshot || !this.snapshotCtx) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w === 0 || h === 0) return;
    try {
      this.snapshot.width = w;
      this.snapshot.height = h;
      this.snapshotCtx.clearRect(0, 0, w, h);
      this.snapshotCtx.drawImage(this.canvas, 0, 0, w, h);
    } catch {
      return;
    }
    this.snapshot.style.opacity = "1";
    this.snapshot.style.display = "block";
    // 底层切到新主题渲染下一帧（循环会自动拾取 currentTheme；冻结态主动渲染一帧）
    if (this.tier === "frozen") {
      this.renderFrame(performance.now(), FROZEN_TIME);
    }
    // 强制重排后开始淡出
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    this.snapshot.offsetWidth;
    this.snapshot.style.opacity = "0";
    window.setTimeout(() => {
      if (this.snapshot) this.snapshot.style.display = "none";
    }, FADE_MS + 50);
  }

  private crossfadeImage(): void {
    // 用一个临时 img 叠在旧图上淡入，完成后替换主图
    if (!this.img || !this.stage) return;
    const preset = getBgPreset(this.currentTheme);
    const next = document.createElement("img");
    next.src = preset.fallback;
    next.alt = "";
    next.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity 600ms ease;pointer-events:none;";
    next.onload = () => {
      next.style.opacity = "1";
      window.setTimeout(() => {
        if (this.img) {
          this.img.src = preset.fallback;
          this.img.style.display = "block";
        }
        next.remove();
      }, FADE_MS + 50);
    };
    next.onerror = () => {
      next.remove();
      this.goGradient("fallback-img-load-failed");
    };
    this.stage.appendChild(next);
  }

  // ---------- 图层显隐 ----------

  /** 按当前渲染层级确定性显隐 canvas / fallback 图层。
   *  防止 View Transitions 持久化节点携带的行内样式导致非 static 态露出空 fallback 图。 */
  private syncLayers(): void {
    const showCanvas = this.tier === "shader" || this.tier === "frozen";
    if (this.canvas) {
      this.canvas.style.display = showCanvas ? "block" : "none";
    }
    // static 层 img 的显隐由 loadFallbackAndReveal / crossfadeImage 按加载时机控制；
    // 其余层级一律隐藏。
    if (this.img && this.tier !== "static") {
      this.img.style.display = "none";
    }
  }

  // ---------- 入场淡入 ----------

  private fadeIn(): void {
    if (this.stage) this.stage.classList.remove("opacity-0");
  }

  destroy(): void {
    this.stopLoop();
    if (this.resizeObserver) this.resizeObserver.disconnect();
    if (this.canvas) {
      this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
    }
  }
}

let engine: BackgroundEngine | null = null;

export function initBackground(): BackgroundEngine {
  if (!engine) engine = new BackgroundEngine();
  engine.init();
  return engine;
}

export function setBgTheme(theme: BgTheme): void {
  engine?.setTheme(theme);
}

export function resyncBackground(): void {
  engine?.resync();
}

export function syncBgMotionPreference(): void {
  engine?.syncMotionPreference();
}
