// 主题 → shader 预设 / 降级图 的唯一映射。切换或新增 shader 只改此文件。
import fragSource from "./fluid-jade-nebula-core.glsl?raw";

// 降级静态帧（暂定映射，真机对比后在本文件敲定哪个对应哪个 mode）。
// 1.webp = fluid-jade-nebula-core.glsl 的备用帧；2/3.webp 待分配。
// Astro 把图片 import 类型化为 ImageMetadata，取 .src 得到构建后的 URL。
import fallbackJade from "./1.webp";
import fallbackObsidian from "./2.webp";

export type BgTheme = "light" | "dark";

export type BgPreset = {
  id: string;
  /** 传给 u_params.w：0 = 翡翠鎏金，2 = 黑曜熔金 */
  mode: number;
  /** 传给 u_params.xyz：warpAmt, goldAmt, spd */
  params: [number, number, number];
  /** 降级静态帧 URL */
  fallback: string;
};

/** 片元着色器源码（?raw 导入，不引入 vite-plugin-glsl） */
export const BG_FRAGMENT = fragSource;

/** 暂定：明色 → 翡翠(mode 0)，暗色 → 黑曜(mode 2) */
export const BG_PRESETS: Record<BgTheme, BgPreset> = {
  light: {
    id: "jade",
    mode: 0,
    params: [1.0, 1.0, 0.6],
    fallback: fallbackJade.src,
  },
  dark: {
    id: "obsidian",
    mode: 2,
    params: [1.0, 1.0, 0.6],
    fallback: fallbackObsidian.src,
  },
};

export function getBgPreset(theme: BgTheme): BgPreset {
  return BG_PRESETS[theme] ?? BG_PRESETS.light;
}
