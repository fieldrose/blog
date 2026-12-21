---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第十一章：Sub-Agent System — 多智能体编排"
slug: 第十一章：Sub-AgentSystem—多智能体编排
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 12
description: "从 Agent Tool 与内置 Agent 类型出发，解析子 Agent 生成流程、自定义 Agent、Coordinator / Swarm 系统与任务、Worktree 隔离，并量化隔离开销与收益。"
---

## Table of contents

## 第十一章：Sub-Agent System — 多智能体编排

> 到目前为止，我们的 Harness 只有一个 Agent。但在复杂任务中，一个 Agent 往往不够——它可能需要同时搜索代码库的不同部分，或者让一个专门的"审查员"检查自己写的代码。
>
> 这就像一家公司：CEO 不能亲自做所有事情，需要把任务委派给团队成员。但委派不是简单的"你去做"——需要明确权限范围（你能访问哪些资源）、信息隔离（不要让一个子任务的垃圾信息污染另一个）、结果汇报（只给我摘要，不要原始数据）。
>
> Claude Code 的子 Agent 系统正是按这个思路设计的。每个子 Agent 有自己的消息历史、工具集、权限模式和 Token 预算——完全隔离，完成后只返回摘要。

![Multi-Agent Orchestration](/images/harness-engineering/06_multi_agent.png)
_图 11-1: 多智能体编排架构_

```mermaid
flowchart TD
    Parent["父 Agent<br/>(完整上下文)"]
    Parent -->|"Agent(type:'Explore')"| E["Explore Agent<br/>tools: Read,Glob,Grep<br/>只读 | 3 种深度"]
    Parent -->|"Agent(type:'Plan')"| P["Plan Agent<br/>tools: Read + Plan 文件<br/>只读 + 设计"]
    Parent -->|"Agent(type:'general')"| G["General Agent<br/>tools: * (全部)<br/>完整能力"]
    Parent -->|"Agent(自定义 .md)"| C["Custom Agent<br/>tools: 用户定义<br/>Frontmatter 配置"]
    Parent -->|"隐式 Fork"| F["Fork Agent<br/>继承父级上下文<br/>cache-identical"]

    E & P & G & C & F -->|"返回摘要<br/>(丢弃完整历史)"| Parent

    Parent -->|"TeamCreateTool"| T["Coordinator/Swarm"]
    T --> W1["Worker 1<br/>(Worktree A)"]
    T --> W2["Worker 2<br/>(Worktree B)"]
    T --> W3["Worker 3<br/>(Worktree C)"]

    style E fill:#dbeafe,stroke:#2563eb
    style P fill:#dcfce7,stroke:#16a34a
    style G fill:#f3e8ff,stroke:#7c3aed
    style C fill:#fef3c7,stroke:#d97706
    style F fill:#f3f4f6,stroke:#6b7280,stroke-dasharray: 5 5
```

### 11.1 Agent Tool

Agent Tool 是 Claude Code 的子 Agent 生成机制，位于 `src/tools/AgentTool/`。

```typescript
// Agent 定义结构
interface AgentDefinition {
  agentType: string; // 例: "Explore", "Plan", "general-purpose"
  description: string; // 用途描述
  whenToUse: string; // 何时使用
  tools: string[] | "*"; // 可用工具（'*' = 所有）
  maxTurns?: number; // 最大轮次限制
  model?: string | "inherit"; // 模型选择
  permissionMode?: PermissionMode; // 权限模式
  getSystemPrompt(): string; // 系统提示生成
}
```

### 11.2 Agent 类型

```text
┌──────────────────────────────────────────────────┐
│                Agent Types                        │
│                                                   │
│  general-purpose（通用 Agent）                     │
│  ├─ 工具: 所有（*)                                │
│  ├─ 用例: 复杂多步骤任务                          │
│  └─ 模型: 继承父级                                │
│                                                   │
│  Explore（探索 Agent）                             │
│  ├─ 工具: 只读（Read, Glob, Grep, WebFetch, ...）│
│  ├─ 用例: 代码库探索、搜索                        │
│  ├─ 不能: 编辑、写入、运行命令                    │
│  └─ 三种深度: quick, medium, very thorough        │
│                                                   │
│  Plan（规划 Agent）                                │
│  ├─ 工具: 只读 + Plan 文件写入                    │
│  ├─ 用例: 设计实现方案                            │
│  └─ 不能: 执行实际代码修改                        │
│                                                   │
│  custom（自定义 Agent）                            │
│  ├─ 定义: ~/.claude/agents/<name>.md              │
│  ├─ Frontmatter: tools, model, maxTurns           │
│  └─ 系统提示: Markdown 正文                       │
│                                                   │
│  Fork（隐式分叉 Agent）                            │
│  ├─ 实验性功能                                    │
│  ├─ 从父级上下文自动分叉                          │
│  └─ 继承父级的工具和权限                          │
│                                                   │
└──────────────────────────────────────────────────┘
```

### 11.3 子 Agent 生成流程

```mermaid
sequenceDiagram
    participant P as 父 Agent
    participant AT as AgentTool
    participant MCP as MCP 服务器
    participant C as 子 Agent
    participant T as 子 Agent 工具集

    P->>AT: Agent(type:"Explore", prompt:"...")
    AT->>AT: 加载 Agent 定义
    AT->>MCP: 检查 MCP 服务器就绪
    alt MCP 未就绪
        loop 每 500ms 轮询 (最多 30s)
            AT->>MCP: 连接状态?
        end
    end
    AT->>C: 创建隔离上下文
    Note over C: messages = []<br/>独立 Token 预算<br/>独立压缩管道
    AT->>T: 组装工具集 (定义指定或继承)
    C->>C: 独立 queryLoop()
    loop Agent 执行
        C->>T: 工具调用
        T-->>C: 工具结果
    end
    C-->>AT: 返回摘要
    AT-->>P: 摘要 (不含子 Agent 完整历史)
```

> **源码批注分析**：AgentTool 源码中有一段关键注释——_"Fork children keep the Agent tool in their pool for cache-identical tool defs, so reject fork attempts at call time."_ 这意味着 Fork 子 Agent 虽然有 Agent 工具在它的工具池中（为了保持与父级 cache-identical 的工具定义），但在运行时会拒绝递归 Fork。主要检查机制是 `querySource`（不受压缩影响），消息扫描作为备用。这防止了"Agent 无限生成 Agent"的失控场景。

```text
父 Agent 请求: Agent(type: "Explore", prompt: "...")
    │
    v
AgentTool.call()
    │
    ├─ 1. 加载 Agent 定义（内置或自定义）
    ├─ 2. 构建隔离的消息数组（messages = []）
    ├─ 3. 选择工具集（定义中指定或继承）
    ├─ 4. 设置权限模式（bubble / default / 继承）
    ├─ 5. 启动独立的查询循环
    │     └─ 子 Agent 有自己的:
    │        ├─ 消息历史
    │        ├─ 工具上下文
    │        ├─ 压缩管道
    │        └─ Token 预算
    ├─ 6. 收集输出
    └─ 7. 返回摘要给父 Agent
```

**设计哲学**：

子 Agent 的核心设计是**上下文隔离**。每个子 Agent 从空白消息列表开始，完成后只返回摘要。这防止了：

- 子任务的噪音污染父级上下文
- Token 预算被探索性查询耗尽
- 权限泄露（子 Agent 的工具集可以更受限）

### 11.4 自定义 Agent

```markdown
<!-- ~/.claude/agents/code-reviewer.md -->

---

name: code-reviewer
description: Specialized agent for code review
tools: [Read, Grep, Glob]
model: claude-sonnet-4-6
maxTurns: 50
---

You are a code reviewer. Your job is to:

1. Read the changed files
2. Check for bugs, security issues, and style violations
3. Provide actionable feedback

You are READ-ONLY. You cannot modify any files.

Focus on:

- Security vulnerabilities (injection, XSS, etc.)
- Performance issues (N+1 queries, memory leaks)
- Code quality (naming, SRP, test coverage)
```

### 11.5 Coordinator / Swarm 系统

```text
┌─────────────────────────────────────────────┐
│            Coordinator System                │
│                                              │
│  src/coordinator/                            │
│  ├─ 多 Agent 编排                            │
│  ├─ 团队创建/删除                            │
│  ├─ 任务分配                                 │
│  └─ 状态同步                                 │
│                                              │
│  utils/swarm/                                │
│  ├─ 协调逻辑                                 │
│  ├─ 队友工具                                 │
│  └─ 通信协议                                 │
│                                              │
│  工具:                                       │
│  ├─ TeamCreateTool  — 创建团队 Agent         │
│  ├─ TeamDeleteTool  — 删除团队 Agent         │
│  ├─ SendMessageTool — Agent 间消息传递       │
│  └─ TaskStopTool    — 停止任务               │
│                                              │
│  服务:                                       │
│  ├─ teamMemorySync/ — 多 Agent 记忆同步      │
│  ├─ AgentSummary/   — Agent 状态摘要         │
│  └─ swarm/          — Swarm 权限轮询         │
│                                              │
└─────────────────────────────────────────────┘
```

### 11.6 定量分析：子 Agent 的隔离开销与收益

| 度量                 | 无子 Agent（单 Agent）        | 有子 Agent（隔离）            |
| -------------------- | ----------------------------- | ----------------------------- |
| **上下文污染风险**   | 高（所有探索噪音留在历史）    | 低（子 Agent 历史丢弃）       |
| **Token 消耗**       | O(探索 tokens + 工作 tokens)  | O(摘要 tokens + 工作 tokens)  |
| **探索 10 文件场景** | ~50K tokens（全部留在上下文） | ~2K tokens（仅摘要返回）      |
| **Token 节省率**     | —                             | ~96%（上例）                  |
| **启动开销**         | 0                             | ~5-10K tokens（系统提示复制） |
| **MCP 就绪等待**     | 0                             | 0-30s（首次连接）             |

> **源码批注**：关于 MCP 就绪等待，源码注释道：_"Avoids a race condition where the agent is invoked before MCP servers finish connecting. Early exit if any required server has already failed — no point waiting if the check will fail anyway."_ 这个 30 秒超时和 500ms 轮询间隔是经验值，平衡了等待成本和连接可靠性。
>
> 关于 Fork Agent 的缓存优化，注释道：_"Fork path: child inherits the PARENT's system prompt (not FORK_AGENT's) for CACHE-IDENTICAL API request prefixes."_ 这意味着 Fork 子 Agent 复用父级的 prompt cache，首次 API 调用不需要重新构建缓存——节省约 30-46K tokens 的 cache creation 成本。

![Sub-Agent Token Savings](/images/harness-engineering/ch11_subagent_savings.png)
_图 11-2: 子 Agent 上下文隔离的 Token 节省 — 在"探索 10 文件"场景中，不使用子 Agent 需要 50K tokens（全部留在上下文），使用子 Agent 只需 2K tokens（仅摘要返回），节省 96%。这种节省在长对话中累积效果显著。_

### 11.7 任务系统

```typescript
// src/Task.ts — 任务类型
type TaskType =
  | "local_bash" // Bash 命令执行
  | "local_agent" // 本地 Agent
  | "remote_agent" // 远程 Agent（CCR）
  | "in_process_teammate" // 进程内队友（assistant 模式）
  | "local_workflow" // 工作流脚本
  | "monitor_mcp" // MCP 监控
  | "dream"; // Dream 模式任务

interface TaskState {
  id: string; // 前缀 + 8 位随机字符（base36）
  type: TaskType;
  status: "pending" | "running" | "completed" | "failed" | "killed";
  description: string;
  toolUseId?: string;
  startTime: number;
  endTime?: number;
  totalPausedMs: number;
  outputFile: string; // 磁盘上的输出文件
  outputOffset: number;
  notified: boolean;
}
```

### 11.7 Worktree 隔离

```text
Git Worktree 隔离模式:
├─ 每个子 Agent 在独立的 git worktree 中工作
├─ 防止文件冲突（多个 Agent 同时编辑同一文件）
├─ 工具: EnterWorktreeTool / ExitWorktreeTool
├─ 完成后:
│   ├─ 如果有变更: 保留 worktree，返回路径和分支
│   └─ 如果无变更: 自动清理 worktree
└─ 与沙盒集成: worktree 路径加入 sandbox allowWrite
```
