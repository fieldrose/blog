import { atom } from "nanostores";
import type { BgEnv } from "./detect";

export type BgTier = "shader" | "frozen" | "static" | "gradient";

export type BgStatus = {
  env: BgEnv | null;
  tier: BgTier;
  /** 降级原因，便于排查 */
  reason: string;
  fps: number | null;
};

// 全局背景状态：vanilla 脚本与 React/Vue 岛屿均可订阅（nanostores 框架无关）。
// 状态本身不持久化（每次启动重新检测）；降级决定由 engine 单独写 localStorage。
export const bgStatus = atom<BgStatus>({
  env: null,
  tier: "gradient",
  reason: "init",
  fps: null,
});

export function setBgStatus(patch: Partial<BgStatus>): void {
  const next = { ...bgStatus.get(), ...patch };
  bgStatus.set(next);
  if (import.meta.env.DEV) {
    (window as unknown as { __bgStatus?: BgStatus }).__bgStatus = next;
    // eslint-disable-next-line no-console
    console.debug("[bg]", next);
  }
}
