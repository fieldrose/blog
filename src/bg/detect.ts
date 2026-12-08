// 环境能力检测器：只检测，不渲染。结果供 engine 决定降级层级。

export type BgEnv = {
  /** 是否支持 WebGL2（创建上下文成功） */
  webgl2: boolean;
  /** 系统是否开启「减少动态效果」 */
  reducedMotion: boolean;
  /** 是否启用省流模式（Network Information API） */
  saveData: boolean;
  /** 低端设备启发式（仅作参考，不作为硬门槛） */
  lowEnd: boolean;
};

function detectWebGL2(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return !!canvas.getContext("webgl2");
  } catch {
    return false;
  }
}

export function detectBgEnv(): BgEnv {
  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean };
    }
  ).connection;
  const saveData = !!connection?.saveData;

  const deviceMemory = (
    navigator as Navigator & { deviceMemory?: number }
  ).deviceMemory;
  const lowEnd =
    (navigator.hardwareConcurrency ?? 8) <= 4 &&
    (deviceMemory ?? 8) <= 4;

  return {
    webgl2: detectWebGL2(),
    reducedMotion,
    saveData,
    lowEnd,
  };
}
