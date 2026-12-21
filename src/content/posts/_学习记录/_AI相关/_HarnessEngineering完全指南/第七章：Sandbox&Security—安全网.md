---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第七章：Sandbox & Security — 安全网"
slug: 第七章：Sandbox&Security—安全网
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 8
description: "拆解文件、网络与进程三维度沙盒限制，解析路径解析约定、权限规则到沙盒配置的映射与启用检查，并说明 dangerouslyDisableSandbox 的边界与风险。"
---

## Table of contents

## 第七章：Sandbox & Security — 安全网

> 如果权限模型是围栏，Hooks 是安检，那沙盒就是**物理隔离墙**。前两者是逻辑层面的控制——它们依赖软件正确执行。但软件可能有 bug，逻辑可能被绕过。沙盒则在操作系统层面做隔离：即使 Agent 的代码有漏洞，它也无法访问不该访问的文件或网络。
>
> 这就是安全工程中经典的"纵深防御"（Defense in Depth）原则：不要把安全押在单一机制上，而是层层叠加。Claude Code 有六层防御，沙盒是倒数第二层（最后一层是硬编码拒绝）。

沙盒是 Harness 的最后一道防线。即使权限模型和 Hook 都被绕过，沙盒仍然限制 Agent 能做的事情。

```mermaid
flowchart TD
    A["BashTool.call()"] --> B{"shouldUseSandbox()"}
    B -->|"沙盒启用 +<br/>非排除命令"| C["SandboxManager.wrapWithSandbox()"]
    B -->|"dangerouslyDisable<br/>Sandbox=true"| D["直接执行<br/>(无沙盒)"]
    B -->|"沙盒未启用"| D
    C --> E["@anthropic-ai/sandbox-runtime"]
    E --> F["文件系统限制"]
    E --> G["网络限制"]
    E --> H["进程限制"]
    F --> F1["allowWrite: 项目目录"]
    F --> F2["denyWrite: .claude/settings*<br/>.claude/skills (硬编码)"]
    G --> G1["allowedDomains: *.github.com"]
    G --> G2["deniedDomains: 配置"]
    H --> H1["bubblewrap 隔离"]

    style F2 fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    style D fill:#fef9c3,stroke:#ca8a04,color:#713f12
```

### 7.1 沙盒架构

```text
┌─────────────────────────────────────────────────┐
│                 Claude Code                      │
│                                                  │
│  BashTool.call()                                │
│      │                                           │
│      v                                           │
│  shouldUseSandbox()                              │
│      │                                           │
│      ├─ 沙盒是否启用？                            │
│      ├─ dangerouslyDisableSandbox 是否允许？       │
│      ├─ 命令是否在排除列表中？                     │
│      │                                           │
│      v                                           │
│  SandboxManager.wrapWithSandbox(command)         │
│      │                                           │
│      v                                           │
│  @anthropic-ai/sandbox-runtime                   │
│      │                                           │
│      ├─ 文件系统限制                              │
│      ├─ 网络限制                                  │
│      └─ 进程限制                                  │
│                                                  │
└─────────────────────────────────────────────────┘
```

![Sandbox Coverage](/images/harness-engineering/ch7_sandbox_coverage.png)
_图 7-1: 沙盒覆盖范围 — Settings Files、Skills Dir 和 Git Config 被 100% 限制（硬编码 DENY），无法通过配置放开。Filesystem Write 限制率 85%（大部分路径受限，仅允许项目目录）。Process Spawn 限制率最低（50%），因为某些命令（如 Docker）需要绕过沙盒。_

### 7.2 三大限制维度

#### 文件系统限制

```typescript
interface FsReadRestrictionConfig {
  allowRead: string[]; // 允许读取的路径模式
  denyRead: string[]; // 禁止读取的路径模式
}

interface FsWriteRestrictionConfig {
  allowWrite: string[]; // 允许写入的路径模式
  denyWrite: string[]; // 禁止写入的路径模式
}

// 路径语法:
// "/path"   — 相对于设置根路径
// "//path"  — 绝对路径（从根目录开始）
// "~/path"  — 用户主目录
// "./path"  — 当前工作目录
// "*.ext"   — 通配符模式
```

**安全硬编码**：

- `.claude/settings*.json` **始终** deny write（防止沙盒逃逸）
- `.claude/skills`, `.claude/commands` **始终** deny write（防止注入恶意代码）
- 检测裸仓库文件（`HEAD`, `objects`, `refs`）并在命令后清除

#### 网络限制

```typescript
interface NetworkRestrictionConfig {
  allowedDomains: string[]; // 允许的域名模式
  deniedDomains: string[]; // 禁止的域名模式
  allowUnixSockets?: boolean; // Unix socket 访问
  allowLocalBinding?: boolean; // 本地端口绑定
}
```

#### 命令排除

```typescript
// settings.sandbox.excludedCommands
// 匹配模式:
//   "cmd:"    — 前缀匹配
//   "cmd"     — 精确匹配
//   "cmd*"    — 通配符

// 注意: 这 **不是** 安全边界
// 仅为便利功能（跳过沙盒以避免兼容性问题）
```

### 7.3 路径解析（CC 特有约定）

Claude Code 使用特殊的路径前缀约定，与 sandbox-runtime 的标准路径不同：

```typescript
// src/utils/sandbox/sandbox-adapter.ts — 真实代码
export function resolvePathPatternForSandbox(
  pattern: string,
  source: SettingSource
): string {
  // "//" 前缀 → 从文件系统根目录开始的绝对路径
  // "//.aws/**" → "/.aws/**"
  if (pattern.startsWith("//")) {
    return pattern.slice(1);
  }

  // "/" 前缀 → 相对于设置文件目录
  // 权限规则中 "/foo/**" → "${settings_root}/foo/**"
  if (pattern.startsWith("/") && !pattern.startsWith("//")) {
    const root = getSettingsRootPathForSource(source);
    return resolve(root, pattern.slice(1));
  }

  // 其他模式（~/path, ./path, path）直接传递
  // sandbox-runtime 的 normalizePathForSandbox 会处理
  return pattern;
}
```

**沙盒初始化流程**：

```typescript
// 沙盒初始化是异步的，但必须在第一个命令执行前完成
async function initialize(sandboxAskCallback?) {
  if (initializationPromise) return initializationPromise;
  if (!isSandboxingEnabled()) return;

  // 包装回调以强制执行 allowManagedDomainsOnly 策略
  const wrappedCallback = sandboxAskCallback
    ? async hostPattern => {
        if (shouldAllowManagedSandboxDomainsOnly()) {
          logForDebugging(
            `Blocked: ${hostPattern.host} (allowManagedDomainsOnly)`
          );
          return false;
        }
        return sandboxAskCallback(hostPattern);
      }
    : undefined;

  // 创建 Promise（在任何 await 之前同步创建，防止竞态条件）
  initializationPromise = (async () => {
    // 检测 worktree 主仓库路径（会话期间不变，缓存）
    if (worktreeMainRepoPath === undefined) {
      worktreeMainRepoPath = await detectWorktreeMainRepoPath(getCwdState());
    }

    const settings = getSettings_DEPRECATED();
    const runtimeConfig = convertToSandboxRuntimeConfig(settings);
    await BaseSandboxManager.initialize(runtimeConfig, wrappedCallback);

    // 订阅设置变更，动态更新沙盒配置
    settingsSubscriptionCleanup = settingsChangeDetector.subscribe(() => {
      const newConfig = convertToSandboxRuntimeConfig(getSettings_DEPRECATED());
      BaseSandboxManager.updateConfig(newConfig);
    });
  })();

  return initializationPromise;
}
```

### 7.4 权限规则到沙盒配置的转换

Claude Code 将其权限规则语法转换为 sandbox-runtime 的配置格式：

```typescript
// 权限规则 → 沙盒路径转换
// Edit(/path/to/dir/*) → sandbox.filesystem.allowWrite
// Read(/patterns)      → sandbox.filesystem.allowRead
// WebFetch(domain:example.com) → sandbox.network.allowedDomains

function convertToSandboxConfig(
  permissionRules: PermissionRule[],
  sandboxSettings: SandboxSettings
): SandboxRuntimeConfig {
  // 合并权限规则和沙盒设置
  // 权限规则中的 allow 规则 → sandbox 的 allow 列表
  // 沙盒设置直接映射
  // deny 规则始终包含安全硬编码
}
```

### 7.4 沙盒启用检查

```typescript
function isSandboxingEnabled(): boolean {
  return (
    isSupportedPlatform() && // macOS, Linux, WSL2+
    checkDependencies().errors.length === 0 && // bubblewrap, socat
    isPlatformInEnabledList() && // sandbox.enabledPlatforms
    getSandboxEnabledSetting()
  ); // 用户设置
}

// 依赖检查（带缓存）
function checkDependencies(): { errors: string[]; warnings: string[] } {
  // 检查: bubblewrap 可执行文件
  // 检查: socat 可执行文件
  // 检查: cap_setfcap capability
}
```

### 7.5 dangerouslyDisableSandbox

```typescript
// BashTool 的输入参数
{
  command: "docker build .",
  dangerouslyDisableSandbox: true  // 跳过沙盒
}

// 仅当设置允许时生效:
// settings.sandbox.allowUnsandboxedCommands = true

// 设计意图: 某些命令（如 Docker）不兼容沙盒
// 但必须显式请求并记录在案
```

**设计哲学**：

沙盒的设计遵循**纵深防御**（Defense in Depth）原则。即使权限模型允许了一个操作，沙盒仍然限制该操作的"爆炸半径"。关键的安全文件（设置、技能）被硬编码为不可写，这是一个**不依赖配置的安全保障**。

> **为什么设置文件被硬编码为不可写？** 想象这个场景：Agent 发现沙盒限制了它的操作，于是它"聪明地"修改 `settings.json` 把沙盒关掉，然后继续。这就是一个**沙盒逃逸**攻击。Claude Code 通过硬编码 deny write `.claude/settings*.json` 来防止这种情况——即使所有其他安全层都被绕过，这条规则依然生效。这是安全工程中"不可信代码不能修改信任边界"原则的体现。
