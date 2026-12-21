---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第八章：Context Engineering — 信息管理的艺术"
slug: 第八章：ContextEngineering—信息管理的艺术
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 9
description: "定量分析上下文窗口预算分配，解析 CLAUDE.md 项目级持久上下文、系统提示构建管道、记忆系统、上下文压缩策略与动态上下文之间的协同关系。"
---

## Table of contents

## 第八章：Context Engineering — 信息管理的艺术

> 前面五章讲的都是"Agent 做什么"和"Agent 不能做什么"。这一章换个角度——"Agent 知道什么"。
>
> 想象你是一个新员工，第一天上班。如果没人告诉你公司的代码规范、架构决策、已知 bug，你写的代码大概率不符合要求。Agent 也一样——它的表现直接取决于它能"看到"什么信息。
>
> Context Engineering 就是管理 Agent "视野"的学科。它回答三个问题：
>
> 1. Agent 应该知道什么？（CLAUDE.md、记忆系统）
> 2. 什么时候告诉它？（按需加载、预取）
> 3. 信息太多了怎么办？（四级压缩管道）
>
> Claude Code 在这方面的设计尤为精巧——一个 200 行的记忆索引、一个四级压缩管道、一个并行预取机制，共同构成了业界最精密的 Agent 上下文管理系统。

Context Engineering 是 Harness Engineering 的第一支柱。它管理什么信息在什么时候以什么形式进入模型的上下文窗口。

```mermaid
flowchart LR
    subgraph Sources["信息来源"]
        S1["~/.claude/CLAUDE.md<br/>(全局)"]
        S2[".claude/CLAUDE.md<br/>(项目)"]
        S3["子目录/CLAUDE.md<br/>(目录级)"]
        S4["记忆文件<br/>(4 种类型)"]
        S5["MCP 服务器指令"]
        S6["环境上下文<br/>(Git/Terminal/OS)"]
    end
    subgraph Processing["处理管道"]
        P1["并行预取<br/>(using 语义)"]
        P2["相关性过滤<br/>(≤5 条记忆)"]
        P3["Token 预算分配"]
    end
    subgraph Window["上下文窗口 (200K)"]
        W1["系统提示 ~6%"]
        W2["工具定义 ~12.5%"]
        W3["CLAUDE.md ~3%"]
        W4["记忆 ~1.5%"]
        W5["对话历史 ~70%<br/>(可压缩)"]
        W6["输出预留 ~5%"]
    end
    Sources --> Processing --> Window
```

![Context Engineering Pipeline](/images/harness-engineering/05_context_engineering.png)
_图 8-1: 上下文工程管道 — 信息从多个来源（CLAUDE.md、记忆文件、MCP 指令、环境上下文）流入模型的上下文窗口，经过并行预取、相关性过滤和 Token 预算分配。右侧展示上下文窗口的组成和四级压缩区域。_

### 8.1 定量分析：上下文窗口的预算分配

Claude Code 的上下文窗口（假设 200K tokens）的典型预算分配：

| 组成部分                       | 估计 Token 占比 | 大小     | 是否压缩       |
| ------------------------------ | --------------- | -------- | -------------- |
| **系统提示** (base)            | ~5-8%           | 10-16K   | 否（缓存前缀） |
| **工具定义** (15 核心 + N MCP) | ~8-15%          | 16-30K   | 否（缓存前缀） |
| **CLAUDE.md 内容**             | ~2-5%           | 4-10K    | 否             |
| **MCP 服务器指令**             | ~1-3%           | 2-6K     | 否             |
| **记忆附件**                   | ~1-2%           | 2-4K     | 否（按需附加） |
| **对话历史**                   | ~60-80%         | 120-160K | 是（四级管道） |
| **预留空间** (模型输出)        | ~5-10%          | 10-20K   | N/A            |

> **关键洞察**：对话历史占 60-80% 的上下文空间，这就是为什么压缩管道如此重要。系统提示和工具定义占 13-23%——这也是为什么工具延迟加载（ToolSearch）有价值：从 43 个工具加载 15 个可以节省 ~8% 的上下文空间，在长对话中这相当于多 16K tokens 的对话历史。
>
> **缓存经济学**：系统提示和工具定义作为缓存前缀（~30-46K tokens）。Anthropic API 的 prompt cache 对前缀匹配的部分不收取输入费用。按 $3/M input tokens 计算，每次 API 调用节省约 $0.0001-0.00014。一个典型会话有 20-50 次 API 调用，总节省约 $0.002-0.007/会话。规模化后（百万级日活），这是显著的成本优化。

![Context Window Allocation](/images/harness-engineering/ch8_context_allocation.png)
_图 8-2: 200K 上下文窗口的空间分配 — 对话历史占 70%（140K tokens），是压缩管道的主要目标。系统提示 + 工具定义合计 ~18.5%，这是 prompt cache 的主要受益区域。_

![Compaction Efficiency Curve](/images/harness-engineering/ch8_compaction_curve.png)
_图 8-3: 四级压缩管道的 Token 增长曲线（50 轮对话）— 红色虚线：无压缩时在第 45 轮突破 200K 限制。紫色线（完整管道）：在第 15 轮触发 Autocompact 后 Token 降至 45K，之后缓慢增长。这使得 Claude Code 可以处理 100+ 轮的长对话而不中断。_

### 8.2 CLAUDE.md — 项目级持久上下文

CLAUDE.md 是 Claude Code 的核心上下文机制。它是一个 Markdown 文件，提供项目级的持久上下文：

```markdown
# CLAUDE.md

## 项目概述

这是一个 Next.js 14 应用，使用 TypeScript + Tailwind CSS。

## 架构约束

- 组件放在 src/components/
- API 路由放在 src/app/api/
- 不要使用 class 组件
- 所有 API 调用必须使用 fetch，不要用 axios

## 命名规范

- 组件：PascalCase
- 工具函数：camelCase
- 常量：UPPER_SNAKE_CASE

## 测试

- 运行测试: npm test
- 测试框架: Jest + React Testing Library
- 覆盖率要求: >80%

## 已知问题

- #123: 登录页面在 Safari 下有布局问题
- 不要修改 legacy/ 目录下的文件
```

**加载层级**：

```text
~/.claude/CLAUDE.md              # 全局（所有项目）
.claude/CLAUDE.md                # 项目级
.claude/CLAUDE.md.local          # 本地覆盖（不提交 git）
子目录/CLAUDE.md                 # 目录级（进入时加载）
```

### 8.2 系统提示构建管道

```typescript
// src/QueryEngine.ts — 系统提示构建
function buildSystemPrompt(): SystemPrompt {
  const parts = [];

  // 1. 基础系统提示（工具描述、行为指南）
  parts.push(getBaseSystemPrompt());

  // 2. 工具定义
  for (const tool of tools) {
    parts.push(tool.prompt(context));
  }

  // 3. CLAUDE.md 内容
  parts.push(loadClaudeMd());

  // 4. MCP 服务器指令
  for (const mcp of mcpClients) {
    parts.push(mcp.instructions);
  }

  // 5. 自定义系统提示（用户覆盖）
  if (customPrompt) parts.push(customPrompt);

  // 6. 记忆机制提示（如有记忆系统）
  if (memoryEnabled) parts.push(memoryMechanicsPrompt);

  return asSystemPrompt(parts.join("\n"));
}
```

### 8.3 记忆系统

Claude Code 实现了一个文件基的持久记忆系统，位于 `src/memdir/`。

#### 四种记忆类型

```typescript
type MemoryType =
  | "user" // 用户角色、偏好、知识水平
  | "feedback" // 工作方法指导（什么可做/避免）
  | "project" // 正在进行的工作、目标、倒计时
  | "reference"; // 外部系统指针
```

#### 记忆文件格式

```markdown
---
name: user-prefers-terse-responses
description: 用户不喜欢冗长的总结，希望简洁直接的回复
type: feedback
---

不要在每次回复末尾总结刚做的事情——用户可以自己读 diff。

**Why:** 用户明确表示不喜欢尾部总结。
**How to apply:** 所有回复保持简洁，不加尾部总结段落。
```

#### 记忆索引（MEMORY.md）

```markdown
- [User Role](user_role.md) — 高级 Go 工程师，React 新手
- [Terse Responses](feedback_terse.md) — 不要尾部总结
- [Auth Rewrite](project_auth.md) — 合规驱动的认证中间件重写
- [Bug Tracker](reference_linear.md) — 管道 bug 在 Linear INGEST 项目
```

#### 记忆扫描与附加

```typescript
// src/memdir/memoryScan.ts
function scanMemories(memoryDir: string): MemoryHeader[] {
  // 扫描 ~/.claude/memory/ 目录
  // 读取每个 .md 文件的 frontmatter
  // 按修改时间排序（最新优先）
  // 上限: MAX_MEMORY_FILES = 200
  return headers;
}

// 与查询循环集成
// 1. 在流式响应期间开始记忆扫描（预取）
startRelevantMemoryPrefetch();

// 2. 过滤相关记忆并创建附件消息
const attachments = getAttachmentMessages(memories, userMessage);

// 3. 附加到用户消息
messages.push(...attachments);
```

#### 记忆扫描的真实实现

```typescript
// src/memdir/memoryScan.ts — 真实代码
// 单次遍历：stat + read 合并（减少系统调用）
// 对于常见情况（N ≤ 200），相比先 stat 排序再 read，系统调用减半
export async function scanMemoryFiles(
  memoryDir: string,
  signal: AbortSignal
): Promise<MemoryHeader[]> {
  try {
    const entries = await readdir(memoryDir, { recursive: true });
    const mdFiles = entries.filter(
      f => f.endsWith(".md") && basename(f) !== "MEMORY.md"
    );

    const headerResults = await Promise.allSettled(
      mdFiles.map(async (relativePath): Promise<MemoryHeader> => {
        const filePath = join(memoryDir, relativePath);
        // 只读取前 FRONTMATTER_MAX_LINES 行（优化大文件）
        const { content, mtimeMs } = await readFileInRange(
          filePath,
          0,
          FRONTMATTER_MAX_LINES,
          undefined,
          signal
        );
        const { frontmatter } = parseFrontmatter(content, filePath);
        return {
          filename: relativePath,
          filePath,
          mtimeMs,
          description: frontmatter.description || null,
          type: parseMemoryType(frontmatter.type),
        };
      })
    );

    return headerResults
      .filter(
        (r): r is PromiseFulfilledResult<MemoryHeader> =>
          r.status === "fulfilled"
      )
      .map(r => r.value)
      .sort((a, b) => b.mtimeMs - a.mtimeMs) // 最新优先
      .slice(0, MAX_MEMORY_FILES); // 上限 200
  } catch {
    return []; // 目录不存在时优雅降级
  }
}
```

**记忆清单格式化**：

```typescript
// 用于记忆选择提示和提取 Agent 提示
export function formatMemoryManifest(memories: MemoryHeader[]): string {
  return memories
    .map(m => {
      const tag = m.type ? `[${m.type}] ` : "";
      const ts = new Date(m.mtimeMs).toISOString();
      return m.description
        ? `- ${tag}${m.filename} (${ts}): ${m.description}`
        : `- ${tag}${m.filename} (${ts})`;
    })
    .join("\n");
}
```

**设计哲学**：

记忆系统遵循**显式优于隐式**原则。记忆是结构化的 Markdown 文件（不是数据库），有明确的类型和元数据。MEMORY.md 索引限制在 200 行以内，防止记忆膨胀。记忆扫描与 API 调用**并行执行**（预取），不增加延迟。

`Promise.allSettled`（而非 `Promise.all`）确保单个损坏的记忆文件不会导致整个扫描失败——这是防御性编程在 Harness 中的体现。

### 8.4 上下文压缩策略

（详见 3.3 节的四级压缩管道）

关键补充：

```text
全转录保存策略:
├─ 每次 autocompact 前保存完整转录到磁盘
├─ 路径: ~/.claude/history/<session_id>/
├─ 用途: --resume 恢复、审计、调试
└─ 不参与压缩决策（仅备份）

预算跟踪跨压缩:
├─ taskBudgetRemaining 在压缩前捕获
├─ 跨多次压缩累计
└─ 确保总支出不超预算
```

### 8.5 动态上下文

```typescript
// src/context.ts — 环境上下文收集
function collectContext(): UserContext {
  return {
    currentDate: new Date(),
    platform: process.platform,
    shell: process.env.SHELL,
    osVersion: getOSVersion(),
    modelInfo: getModelInfo(),
    cwd: process.cwd(),
    gitState: getGitState(), // 分支、状态、远程
    terminalSize: getTerminalSize(),
    // ...更多环境信息
  };
}
```
