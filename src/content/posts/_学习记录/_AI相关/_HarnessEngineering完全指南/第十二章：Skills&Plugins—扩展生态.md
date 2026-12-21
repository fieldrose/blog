---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第十二章：Skills & Plugins — 扩展生态"
slug: 第十二章：Skills&Plugins—扩展生态
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 13
description: "解析 Skills 的加载管道、内置注册表与 Plugin 系统的扩展边界，说明 Skills 与 Plugins 如何共同构成 Claude Code 可组合的扩展生态。"
---

## Table of contents

## 第十二章：Skills & Plugins — 扩展生态

> Tools 是原子操作（读文件、运行命令），Skills 是工作流（"帮我做 Code Review"、"帮我部署到 staging"）。如果说 Tools 是乐高积木，Skills 就是搭好的模型——你可以直接拿来用，也可以拆开重新组合。
>
> Claude Code 的 Skills 系统是它从"编码工具"进化为"工作流平台"的关键。一个 `.md` 文件就能定义一个新的工作流——不需要写 TypeScript，不需要重新编译。

### 12.1 Skills 系统

```mermaid
flowchart TD
    subgraph Sources["Skill 来源 (6 层)"]
        S1["内置 Skills<br/>(bundled/index.ts)"]
        S2["用户 Skills<br/>(~/.claude/skills/*.md)"]
        S3["项目 Skills<br/>(.claude/skills/*.md)"]
        S4["插件 Skills<br/>(plugin 注册)"]
        S5["MCP Skills<br/>(MCP 服务器发现)"]
        S6["Legacy Commands<br/>(.claude/commands/)"]
    end
    subgraph Loading["加载管道"]
        L1["扫描目录"]
        L2["解析 Frontmatter<br/>(25+ 字段)"]
        L3["realpath 去重"]
        L4["注册为 Command"]
    end
    subgraph Execution["执行"]
        E1{"context: 'fork'?"}
        E1 -->|"是"| E2["分叉子 Agent<br/>(隔离上下文)"]
        E1 -->|"否"| E3["主 Agent 内执行"]
        E2 --> E4["返回结果文本"]
        E3 --> E4
    end
    Sources --> Loading --> Execution
```

Skills 是可重用的工作流定义，类似于"高级宏"。

#### 内置 Skills

```typescript
// src/skills/bundled/index.ts
function initBundledSkills(): void {
  registerUpdateConfigSkill(); // /update-config
  registerKeybindingsSkill(); // /keybindings-help
  registerDebugSkill(); // /debug
  registerSimplifySkill(); // /simplify
  registerBatchSkill(); // /batch

  // 特性门控 Skills
  if (feature("AGENT_TRIGGERS_REMOTE")) {
    registerScheduleSkill(); // /schedule
  }
  if (feature("AGENT_TRIGGERS")) {
    registerLoopSkill(); // /loop
  }
  if (feature("BUILDING_CLAUDE_APPS")) {
    registerClaudeApiSkill(); // /claude-api
  }
}
```

#### 自定义 Skills

```markdown
<!-- ~/.claude/skills/my-deploy.md -->

---

name: deploy
description: Deploy the application to staging
args: environment
---

# Deploy Skill

When invoked with /deploy <environment>:

1. Run the test suite: `npm test`
2. Build the application: `npm run build`
3. Deploy to the specified environment:
   - staging: `aws deploy --env staging`
   - production: `aws deploy --env production` (requires confirmation)
4. Verify deployment health check
5. Report results
```

#### Skill 加载

```typescript
// src/skills/loadSkillsDir.ts
function loadSkillsDir(dir: string): SkillDefinition[] {
  // 1. 扫描 ~/.claude/skills/ 目录
  // 2. 读取每个 .md 文件
  // 3. 解析 frontmatter（name, description, args）
  // 4. 创建 SkillDefinition
  // 5. 注册为可用命令
}
```

### 12.2 深度分析：Skill 加载管道

```typescript
// src/skills/loadSkillsDir.ts — Skill 前置数据解析
// 25+ 个 frontmatter 字段：

// 身份: name, description, version, when_to_use
// 执行: model, disable-model-invocation, user-invocable, context('fork')
// 工具: allowed-tools, disallowed-tools
// 参数: arguments (数组/逗号分隔), argument-hint
// Hooks: 通过 HooksSchema() 验证
// 路径: parseSkillPaths() (与 CLAUDE.md 规则相同格式)

// 两种目录格式：
// 新格式: /skills/skill-name/SKILL.md (每个 skill 一个目录)
// 旧格式: /commands/namespace/file.md (扁平 markdown)
// 旧格式的命名空间: /commands/auth/login/SKILL.md → "auth:login"

// 安全限制：
// MCP skills (远程/不可信) 禁止执行内联 Shell 命令
// 本地 skills 可以用 `!command` 语法执行 Shell
```

> **Skill 的 `context: 'fork'` 模式**：当 skill 指定 `context: 'fork'` 时，它在一个**分叉子 Agent** 中执行，享有独立的消息历史和上下文窗口。这意味着 Skill 的执行不会污染主对话的上下文——skill 完成后只返回结果文本。这是 Context Engineering 在 Skill 系统中的体现。

### 12.3 内置 Skills 注册表

```text
始终加载 (11 个):
  updateConfig, keybindings, verify, debug, loremIpsum,
  skillify, remember, simplify, batch, stuck

特性门控 (7 个):
  dream         ← KAIROS/KAIROS_DREAM (后台记忆整合)
  hunter        ← REVIEW_ARTIFACT
  loop          ← AGENT_TRIGGERS (循环执行)
  schedule      ← AGENT_TRIGGERS_REMOTE (远程调度)
  claudeApi     ← BUILDING_CLAUDE_APPS
  claudeInChrome← 自动检测
  skillGenerator← RUN_SKILL_GENERATOR
```

### 12.4 Plugin 系统

```text
src/plugins/          — 插件系统核心
src/services/plugins/ — 插件加载、版本管理、市场
src/utils/plugins/    — 插件工具、缓存

Plugin 特性:
├─ 版本管理（SemVer）
├─ 缓存系统（减少重复加载）
├─ Marketplace 集成
├─ 插件级 Hook 注入
├─ 独立数据目录（${CLAUDE_PLUGIN_DATA}）
└─ 配置隔离（${user_config.X}）
```
