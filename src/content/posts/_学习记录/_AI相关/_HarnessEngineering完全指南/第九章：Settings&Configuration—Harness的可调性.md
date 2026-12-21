---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第九章：Settings & Configuration — Harness 的可调性"
slug: 第九章：Settings&Configuration—Harness的可调性
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 10
description: "围绕 settings.json 结构、层级化加载与 schema 验证，深入设置合并算法、Managed Settings 的 Drop-in 模式与防御性缓存克隆等实现细节。"
---

## Table of contents

## 第九章：Settings & Configuration — Harness 的可调性

> 到目前为止我们看到了循环、工具、权限、Hook、沙盒、上下文——所有这些组件都有参数可以调。但这些参数存放在哪里？谁的设置优先级更高？企业管理员能不能锁定某些设置？
>
> 设置系统是 Harness 的"控制面板"。一个好的控制面板既要让新手开箱即用，又要让高级用户精细调节，还要让企业管理员强制执行策略。Claude Code 用 7 级层级化设置完美解决了这个问题。

设置系统决定了 Harness 的行为如何被调整和定制。

```mermaid
flowchart BT
    U["用户设置 ~/.claude/settings.json"] --> P["项目设置 .claude/settings.json"]
    P --> L["本地设置 .claude/settings.json.local<br/>(不提交 git)"]
    L --> Po["策略设置 (组织策略)"]
    Po --> M["管理设置 (MDM/企业)<br/>支持 drop-in 目录"]
    M --> F["Flag 设置 (环境变量)"]
    F --> C["CLI 参数 (最高优先级)"]

    style U fill:#dcfce7,stroke:#16a34a
    style C fill:#fee2e2,stroke:#dc2626
    style M fill:#fef9c3,stroke:#ca8a04
```

### 9.1 settings.json 结构

```json
{
  // ===== 权限 =====
  "permissions": {
    "allow": ["Read", "Glob", "Grep", "Bash(git *)"],
    "deny": ["Bash(sudo *)", "Bash(rm -rf *)"],
    "ask": ["Write(*.env)", "Bash(npm publish)"],
    "defaultMode": "default",
    "additionalDirectories": ["/shared/libs"],
    "disableBypassPermissionsMode": "disable",
    "disableAutoMode": "disable"
  },

  // ===== Hooks =====
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "check-safety.sh",
            "if": "Bash(rm *)"
          }
        ]
      }
    ]
  },

  // ===== 沙盒 =====
  "sandbox": {
    "enabled": true,
    "autoAllowBashIfSandboxed": true,
    "allowUnsandboxedCommands": false,
    "fsRead": { "allow": ["**"], "deny": ["/etc/shadow"] },
    "fsWrite": { "allow": ["./**"], "deny": [".env", "*.key"] },
    "network": {
      "allowedDomains": ["*.github.com", "registry.npmjs.org"],
      "deniedDomains": ["*.malware.com"]
    },
    "excludedCommands": ["docker", "podman"],
    "lockedByPolicy": false
  },

  // ===== 其他 =====
  "model": "claude-sonnet-4-6",
  "env": {
    "NODE_ENV": "development"
  },
  "attribution": "Co-Authored-By: Claude",
  "cleanupPeriodDays": 30,
  "defaultShell": "bash",
  "allowedMcpServers": ["@anthropic/mcp-*"],
  "deniedMcpServers": ["*-untrusted"]
}
```

### 9.2 层级化加载

```typescript
// src/utils/settings/settings.ts
function loadSettings(): MergedSettings {
  // 按优先级从低到高合并
  const layers = [
    loadUserSettings(), // ~/.claude/settings.json
    loadProjectSettings(), // .claude/settings.json
    loadLocalSettings(), // .claude/settings.json.local
    loadPolicySettings(), // 组织策略
    loadManagedSettings(), // MDM/企业
    loadFlagSettings(), // 环境变量
    loadCliArgSettings(), // 命令行参数
  ];

  return deepMerge(layers); // 后者覆盖前者
}
```

**企业管理设置**：

```text
/managed/managed-settings.json
├─ 基础管理设置
├─ 由 MDM（Jamf, Intune 等）分发
└─ 可锁定沙盒: { "sandbox": { "lockedByPolicy": true } }

/managed/managed-settings.d/
├─ security-policy.json      # 安全策略 drop-in
├─ compliance-rules.json     # 合规规则 drop-in
└─ (按字母顺序加载，后者覆盖前者)
```

### 9.3 Schema 验证

```typescript
// src/schemas/ — Zod 验证
const SettingsSchema = z
  .object({
    permissions: PermissionsSchema.optional(),
    hooks: HooksSchema.optional(),
    sandbox: SandboxSchema.optional(),
    model: z.string().optional(),
    env: z.record(z.string()).optional(),
    // ...
  })
  .passthrough(); // 保留未知字段（向后兼容）
```

`.passthrough()` 是一个关键设计决策：旧版设置文件可能包含新版本不识别的字段。`passthrough()` 保留这些字段而不报错，确保向后兼容。

### 9.4 深度分析：设置合并算法

设置合并看似简单，实际上有精巧的自定义逻辑：

```typescript
// src/utils/settings/settings.ts — 真实代码
// 数组合并策略：连接 + 去重（而非替换）
function settingsMergeCustomizer(objValue, srcValue) {
  if (Array.isArray(objValue) && Array.isArray(srcValue)) {
    return mergeArrays(objValue, srcValue); // concat + uniq
  }
  // 非数组：标量覆盖，对象递归合并
}
```

> **为什么数组要连接而非替换？** 考虑权限规则：企业策略定义了 `deny: ["Bash(sudo *)"]`，项目设置定义了 `deny: ["Bash(rm -rf *)"]`。如果替换，项目的 deny 会覆盖企业的 deny。通过连接去重，最终 deny 列表包含两条规则——这才是正确的安全行为。

### 9.5 Managed Settings 的 Drop-in 模式

```typescript
// 类似 systemd 的 drop-in 目录模式：
// managed-settings.json        ← 基础（最低优先级）
// managed-settings.d/
//   10-otel.json               ← 可观测性团队的配置
//   20-security.json           ← 安全团队的配置
//   30-compliance.json         ← 合规团队的配置
// 按字母序排序合并，后者覆盖前者
```

> **为什么用 drop-in 而非单文件？** 在大型企业中，不同团队管理不同的配置维度。安全团队负责 deny 规则，平台团队负责 MCP 白名单，合规团队负责数据保留策略。Drop-in 模式让每个团队独立管理自己的配置片段，无需协调编辑同一文件——这和 Linux 系统管理的最佳实践一致。

### 9.6 防御性缓存克隆

```typescript
// 真实代码：缓存读取时返回克隆副本
// 原因：lodash 的 mergeWith() 会修改第一个参数
// 如果直接返回缓存对象，调用者的合并操作会污染缓存
// 下一个读取者会看到被修改的数据——一个极难调试的 bug
const cached = getCachedParsedFile(path);
return cached ? structuredClone(cached) : loadAndCache(path);
```

> **设计模式分析：宽进严出（Postel's Law）**
>
> 这里体现了互联网工程的经典原则——"在接受的东西上要宽容，在发送的东西上要严格"。Settings 文件是用户编辑的，可能包含拼写错误、过时字段、实验性配置。`passthrough()` 让 Claude Code 在面对这些"不完美"输入时不崩溃，而是静默忽略不认识的字段。这在 Harness Engineering 中尤为重要，因为设置文件会跨版本持久化——用户升级 Claude Code 后，旧设置不应该被新版本拒绝。
