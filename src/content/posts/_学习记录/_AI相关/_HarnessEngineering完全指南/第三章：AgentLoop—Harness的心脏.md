---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第三章：Agent Loop — Harness 的心脏"
slug: 第三章：AgentLoop—Harness的心脏
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 4
description: "深入 queryLoop 的异步生成器循环、七个 continue 站点与压缩管道，结合真实错误恢复级联源码分析工具执行编排与循环的复杂性度量。"
---

## Table of contents

## 第三章：Agent Loop — Harness 的心脏

> 如果 Harness 是一辆汽车，Agent Loop 就是它的发动机。不管你的座椅多豪华、安全气囊多先进，没有发动机车就不能跑。
>
> 本章是全书最重要的一章。我们将逐行拆解 Claude Code 的核心循环——`queryLoop()`——看它如何用一个 `while(true)` 驱动整个 AI 编码助手。读完本章，你会对"Agent 是如何工作的"有一个从底层到顶层的完整理解。

Agent Loop 是整个 Harness 最核心的组件。Claude Code 的实现位于 `src/query.ts` 的 `queryLoop()` 函数。

### 3.1 基本架构：无限循环 + Async Generator

以下是 Claude Code **真实源码**中 `queryLoop` 的签名和初始化（`src/query.ts`）：

```typescript
// src/query.ts — 真实的函数签名
async function* queryLoop(
  params: QueryParams,
  consumedCommandUuids: string[]
): AsyncGenerator<
  | StreamEvent
  | RequestStartEvent
  | Message
  | TombstoneMessage
  | ToolUseSummaryMessage,
  Terminal
> {
  // ===== 不可变参数 — 循环期间永不重新赋值 =====
  const {
    systemPrompt,
    userContext,
    systemContext,
    canUseTool,
    fallbackModel,
    querySource,
    maxTurns,
    skipCacheWrite,
  } = params;
  const deps = params.deps ?? productionDeps();

  // ===== 可变跨迭代状态 =====
  // 循环体在每次迭代开始时解构此对象以保持裸名读取。
  // Continue 站点写入 `state = { ... }` 而不是 9 个独立赋值。
  let state: State = {
    messages: params.messages,
    toolUseContext: params.toolUseContext,
    maxOutputTokensOverride: params.maxOutputTokensOverride,
    autoCompactTracking: undefined,
    stopHookActive: undefined,
    maxOutputTokensRecoveryCount: 0,
    hasAttemptedReactiveCompact: false,
    turnCount: 1,
    pendingToolUseSummary: undefined,
    transition: undefined, // 为什么上次迭代 continue 了
  };

  // 预算跟踪跨压缩边界（循环局部，不在 State 上）
  let taskBudgetRemaining: number | undefined = undefined;

  // 查询配置快照（一次性捕获环境/statsig/会话状态）
  const config = buildQueryConfig();

  // 记忆预取（使用 `using` 确保在生成器退出时清理）
  using pendingMemoryPrefetch = startRelevantMemoryPrefetch(
    state.messages,
    state.toolUseContext
  );

  while (true) {
    // ... 循环体（下文详解）
  }
}
```

**State 类型定义**（这是循环的"骨架"）：

```typescript
type State = {
  messages: Message[];
  toolUseContext: ToolUseContext;
  autoCompactTracking: AutoCompactTrackingState | undefined;
  maxOutputTokensRecoveryCount: number;
  hasAttemptedReactiveCompact: boolean;
  maxOutputTokensOverride: number | undefined;
  pendingToolUseSummary: Promise<ToolUseSummaryMessage | null> | undefined;
  stopHookActive: boolean | undefined;
  turnCount: number;
  transition: Continue | undefined; // 上次迭代为何 continue
};
```

下面用状态图展示 `queryLoop` 的完整生命周期——每个状态对应循环中的一个阶段，每条边对应一个 transition reason：

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Compaction: 进入循环
    Compaction --> APICall: 压缩完成
    APICall --> ToolExecution: 有 tool_use 块
    APICall --> StopHooks: 无 tool_use 块
    APICall --> CollapseRetry: 413 错误
    APICall --> ReactiveCompact: collapse 失败
    APICall --> EscalateTokens: max_output_tokens
    APICall --> MultiTurnRetry: 升级后仍截断
    APICall --> FallbackModel: FallbackTriggeredError

    CollapseRetry --> Compaction: continue site 1
    ReactiveCompact --> Compaction: continue site 2
    EscalateTokens --> Compaction: continue site 3
    MultiTurnRetry --> Compaction: continue site 4
    FallbackModel --> Compaction: continue site 6

    ToolExecution --> Compaction: continue site 7\n（正常下一轮）

    StopHooks --> [*]: 正常完成
    StopHooks --> Compaction: blocking error\ncontinue site 5
    StopHooks --> [*]: hook 阻止继续

    ReactiveCompact --> [*]: 恢复失败
    MultiTurnRetry --> [*]: 重试 3 次后耗尽
```

**简化后的逻辑流（帮助理解）**：

```typescript
while (true) {
    // 1. 解构状态
    const { messages, toolUseContext, ... } = state;

    // 2. 压缩管道
    // 3. 构建系统提示 + 规范化消息
    // 4. 调用 LLM API（流式）
    // 5. 收集 tool_use 块
    // 6. 错误恢复（7 个 continue 站点）
    // 7. 工具执行
    // 8. Stop Hook → 终止或继续
    // 9. 更新状态 → continue
}
```

**设计哲学**：

- **Async Generator**：不是返回最终结果，而是 `yield` 每一个中间事件（流式事件、消息、墓碑消息）。这使客户端可以在 API 调用完成前就开始渲染。
- **无限循环 + 显式退出**：循环只在 `return Terminal` 时退出。这比有限循环更灵活，因为很多恢复路径需要重新迭代。
- **单一 State 对象**：每次迭代开始时解构 State，在 continue 站点整体重新赋值，维护伪不可变语义。

### 3.2 循环的七个 Continue 站点

Claude Code 的 queryLoop 有 **7+ 个 continue 站点**，每个对应不同的恢复场景：

```text
┌─────────────────────────────────────────────────┐
│                 queryLoop()                      │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │ Continue Site 1: Proactive Compaction     │   │
│  │ 触发: token 超过阈值                      │   │
│  │ 动作: autocompact → 新消息 → continue     │   │
│  └──────────────────────────────────────────┘   │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │ Continue Site 2: Prompt Too Long          │   │
│  │ 触发: API 返回 prompt-too-long 错误       │   │
│  │ 动作: context-collapse → reactive compact │   │
│  └──────────────────────────────────────────┘   │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │ Continue Site 3: Max Output Tokens        │   │
│  │ 触发: 模型输出截断                        │   │
│  │ 动作: 升级 8k→64k → 多轮重试（最多3次）   │   │
│  └──────────────────────────────────────────┘   │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │ Continue Site 4: Fallback Model           │   │
│  │ 触发: FallbackTriggeredError             │   │
│  │ 动作: 切换模型 → 重试请求                 │   │
│  └──────────────────────────────────────────┘   │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │ Continue Site 5: Stop Hook Blocking       │   │
│  │ 触发: 用户 Hook 要求额外轮次              │   │
│  │ 动作: 注入 Hook 消息 → continue           │   │
│  └──────────────────────────────────────────┘   │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │ Continue Site 6: Image/Media Errors       │   │
│  │ 触发: ImageSizeError / ImageResizeError   │   │
│  │ 动作: 反应式压缩（移除图片）→ continue    │   │
│  └──────────────────────────────────────────┘   │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │ Continue Site 7: Tool Execution           │   │
│  │ 触发: 正常工具执行完成                    │   │
│  │ 动作: 收集结果 → 更新状态 → continue      │   │
│  └──────────────────────────────────────────┘   │
│                                                  │
│  ┌──────────────────────────────────────────┐   │
│  │ return Terminal — 唯一的退出点             │   │
│  │ 条件: 无工具调用 + Stop Hook 不阻止        │   │
│  └──────────────────────────────────────────┘   │
└─────────────────────────────────────────────────┘
```

### 3.3 压缩管道（Compaction Pipeline）

上下文窗口是有限的——即使是 1M token 的窗口，在长对话中也会被填满。Claude Code 实现了一个四级压缩管道，这是它最精巧的子系统之一。

```mermaid
flowchart TD
    subgraph Pipeline["压缩管道（每轮迭代执行）"]
        direction TB
        S["Level 1: Snip\n历史截断\n成本: 极低 | 延迟: ~0ms"]
        MC["Level 2: Microcompact\n老化工具结果缩减\n成本: 低 | 延迟: ~1ms"]
        CC["Level 3: Context-Collapse\n读时投射（不修改数组）\n成本: 中 | 延迟: ~5ms"]
        AC["Level 4: Autocompact\nLLM 全对话摘要\n成本: 高 | 延迟: ~2s"]
    end

    S -->|"释放少量 token"| MC
    MC -->|"边界消息延迟"| CC
    CC -->|"如果仍超阈值"| AC
    CC -->|"如果低于阈值"| Skip["跳过 Autocompact\n保留粒度上下文"]

    classDef light fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef medium fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef heavy fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
    classDef skip fill:#f3f4f6,stroke:#6b7280,color:#374151

    class S,MC light
    class CC medium
    class AC heavy
    class Skip skip
```

> **源码批注分析**：关于 Microcompact 和 Snip 的执行顺序，源码注释道：_"Apply snip before microcompact (both may run — they are not mutually exclusive)... snipTokensFreed is plumbed to autocompact: snip's threshold check must reflect what snip removed."_ 这揭示了一个微妙的数据流依赖：Snip 释放的 token 数必须传递给 Autocompact 的阈值检查，否则 Autocompact 会低估已释放的空间，导致不必要的全对话摘要。
>
> 关于 Context-Collapse，注释道：_"Nothing is yielded — the collapsed view is a read-time projection... summary messages live in the collapse store, not the REPL array."_ 这意味着 Level 3 不修改任何数据结构——它只是改变了"读取方式"。这种设计使得 collapse 可以跨轮次持久化，而且完全可逆。

每级独立运作，但有**严格的执行顺序约束**：

```text
┌────────────────────────────────────────────────────────┐
│                  Compaction Pipeline                     │
│                                                         │
│  Level 1: Snip Compact（每轮）                          │
│  ├─ Feature-gated 历史截断                              │
│  ├─ 追踪释放的 token 数                                  │
│  └─ 最轻量，几乎无延迟                                   │
│                                                         │
│  Level 2: Microcompact（每轮）                           │
│  ├─ 将 3 轮前的工具结果替换为 "[Previous: used {tool}]"  │
│  ├─ 缓存压缩结果                                        │
│  └─ 延迟边界消息直到 API 响应（知道 cache_deleted_input） │
│                                                         │
│  Level 3: Context-Collapse（读时投射）                   │
│  ├─ 不修改消息数组，而是在读取时投射                      │
│  ├─ 按粒度排空可折叠上下文                               │
│  └─ 低成本，渐进式                                      │
│                                                         │
│  Level 4: Autocompact（>50k tokens 时触发）              │
│  ├─ 保存完整转录到磁盘                                   │
│  ├─ LLM 总结所有消息                                     │
│  ├─ 用摘要替换所有消息                                   │
│  └─ 最重量级，但释放最多空间                              │
│                                                         │
│  执行顺序: snip → micro → context-collapse → auto        │
│  各级互不排斥，可组合运行                                 │
└────────────────────────────────────────────────────────┘
```

**设计哲学**：

- **渐进式**：先尝试轻量操作，只在必要时升级到重量操作
- **边界延迟**：Microcompact 的边界消息延迟到 API 响应后，因为此时才知道缓存命中情况
- **预算追踪跨压缩边界**：`taskBudgetRemaining` 在压缩前捕获最终窗口，累计跨多次压缩

### 3.4 工具执行编排

Claude Code 有两种工具执行模式，实际生产中两者共存：

#### 模式 1: StreamingToolExecutor（默认 — 边流式边执行）

```typescript
// src/services/tools/toolOrchestration.ts — 真实代码
export class StreamingToolExecutor {
  private tools: TrackedTool[] = [];
  private toolUseContext: ToolUseContext;
  private hasErrored = false;
  // 子 AbortController：当一个 Bash 工具出错时，
  // 兄弟子进程立即死亡，但不中止父级查询
  private siblingAbortController: AbortController;
  private discarded = false;

  addTool(block: ToolUseBlock, assistantMessage: AssistantMessage): void {
    const toolDefinition = findToolByName(this.toolDefinitions, block.name);
    if (!toolDefinition) {
      // 工具不存在 → 立即创建错误结果
      this.tools.push({
        id: block.id,
        block,
        assistantMessage,
        status: "completed",
        isConcurrencySafe: true,
        pendingProgress: [],
        results: [
          createUserMessage({
            content: [
              {
                type: "tool_result",
                content: `<tool_use_error>Error: No such tool: ${block.name}</tool_use_error>`,
                is_error: true,
                tool_use_id: block.id,
              },
            ],
          }),
        ],
      });
      return;
    }

    // 解析输入并判断是否可并发
    const parsedInput = toolDefinition.inputSchema.safeParse(block.input);
    const isConcurrencySafe = parsedInput?.success
      ? Boolean(toolDefinition.isConcurrencySafe(parsedInput.data))
      : false;

    this.tools.push({
      id: block.id,
      block,
      assistantMessage,
      status: "queued",
      isConcurrencySafe,
      pendingProgress: [],
    });

    void this.processQueue(); // 立即开始处理
  }

  // 当流式回退发生时，丢弃所有待处理和进行中的工具
  discard(): void {
    this.discarded = true;
  }
}
```

**关键设计**：`addTool()` 在模型流式生成过程中被调用。每当识别到一个完整的 `tool_use` JSON 块，该工具**立即**排队执行。模型还在生成第二个工具调用时，第一个已经在运行了。

#### 模式 2: runTools()（回退 — 分区后执行）

```typescript
// src/services/tools/toolOrchestration.ts — 真实代码
export async function* runTools(
  toolUseMessages: ToolUseBlock[],
  assistantMessages: AssistantMessage[],
  canUseTool: CanUseToolFn,
  toolUseContext: ToolUseContext,
): AsyncGenerator<MessageUpdate, void> {
  let currentContext = toolUseContext

  // 核心设计：工具分区
  for (const { isConcurrencySafe, blocks } of partitionToolCalls(
    toolUseMessages, currentContext,
  )) {
    if (isConcurrencySafe) {
      // ===== 只读批次：并发执行 =====
      const queuedContextModifiers: Record<string, ((ctx) => ctx)[]> = {}
      for await (const update of runToolsConcurrently(blocks, ...)) {
        if (update.contextModifier) {
          // 收集上下文修改器，延迟应用
          queuedContextModifiers[update.contextModifier.toolUseID]
            ?.push(update.contextModifier.modifyContext)
        }
        yield { message: update.message, newContext: currentContext }
      }
      // 批次完成后，按顺序应用所有上下文修改
      for (const block of blocks) {
        for (const modifier of queuedContextModifiers[block.id] ?? []) {
          currentContext = modifier(currentContext)
        }
      }
    } else {
      // ===== 写入批次：串行执行 =====
      for await (const update of runToolsSerially(blocks, ...)) {
        if (update.newContext) currentContext = update.newContext
        yield { message: update.message, newContext: currentContext }
      }
    }
  }
}
```

**工具分区算法** (`partitionToolCalls`)：

```text
输入: [Read("a.ts"), Read("b.ts"), Write("c.ts"), Read("d.ts")]

分区结果:
  批次 1: { isConcurrencySafe: true,  blocks: [Read("a.ts"), Read("b.ts")] }
  批次 2: { isConcurrencySafe: false, blocks: [Write("c.ts")] }
  批次 3: { isConcurrencySafe: true,  blocks: [Read("d.ts")] }

执行顺序: 批次 1 并发 → 批次 2 串行 → 批次 3 并发
```

**设计哲学**：只读工具（Read, Glob, Grep）天然可并发——它们不修改状态。写入工具（Write, Edit, Bash）必须串行，因为它们可能依赖前一个工具的副作用。分区算法将连续的同类工具分组，在安全性和性能之间取得最优平衡。上下文修改器（`contextModifier`）被收集并延迟应用，确保并发执行期间的上下文一致性。

> **为什么这很重要？** 假设 Agent 要读取 10 个文件来回答一个架构问题。如果没有工具分区，这 10 个 Read 会一个接一个串行执行——每个可能需要几十毫秒。有了分区，它们并发执行，总时间约等于最慢的那一个。在实际使用中，这让"读取代码库"这类操作从秒级降到毫秒级。这种优化对用户来说是"感觉上的流畅"——你不需要知道原理，但你会注意到它快。

### 3.5 错误恢复级联（含真实源码）

Claude Code 对可恢复错误实现了**级联恢复策略**。以下是 `src/query.ts` 中的真实代码：

#### Prompt Too Long (413) 恢复

```typescript
// src/query.ts — 真实的 413 恢复代码
if (isWithheld413) {
  // 第 1 步: 排空 context-collapse 队列
  // 只有在上次 transition 不是 collapse_drain_retry 时才尝试
  // （如果已经排空过但仍然 413，跳过直接进入 reactive compact）
  if (feature('CONTEXT_COLLAPSE') && contextCollapse
      && state.transition?.reason !== 'collapse_drain_retry') {
    const drained = contextCollapse.recoverFromOverflow(messagesForQuery, querySource)
    if (drained.committed > 0) {
      state = { ...state,
        messages: drained.messages,
        transition: { reason: 'collapse_drain_retry', committed: drained.committed },
      }
      continue  // ← Continue Site 1
    }
  }
}

// 第 2 步: Reactive Compact（完整摘要）
if ((isWithheld413 || isWithheldMedia) && reactiveCompact) {
  const compacted = await reactiveCompact.tryReactiveCompact({
    hasAttempted: hasAttemptedReactiveCompact,  // 防止无限循环
    querySource,
    aborted: toolUseContext.abortController.signal.aborted,
    messages: messagesForQuery,
    cacheSafeParams: { systemPrompt, userContext, systemContext, ... },
  })

  if (compacted) {
    // 预算跟踪：捕获压缩前的最终上下文窗口
    if (params.taskBudget) {
      const preCompactContext = finalContextTokensFromLastResponse(messagesForQuery)
      taskBudgetRemaining = Math.max(0,
        (taskBudgetRemaining ?? params.taskBudget.total) - preCompactContext)
    }

    const postCompactMessages = buildPostCompactMessages(compacted)
    for (const msg of postCompactMessages) { yield msg }

    state = { ...state,
      messages: postCompactMessages,
      hasAttemptedReactiveCompact: true,
      transition: { reason: 'reactive_compact_retry' },
    }
    continue  // ← Continue Site 2
  }

  // 第 3 步: 所有恢复失败 → 向用户报告
  // 关键：不要进入 Stop Hooks！模型从未产生有效响应，
  // Stop Hooks 无法有意义地评估。运行 Stop Hooks 会造成死亡螺旋：
  // error → hook blocking → retry → error → ...
  yield lastMessage
  void executeStopFailureHooks(lastMessage, toolUseContext)
  return { reason: 'prompt_too_long' }
}
```

#### Max Output Tokens 恢复

```typescript
// src/query.ts — 真实的 max_output_tokens 恢复代码
if (isWithheldMaxOutputTokens(lastMessage)) {
  // 升级重试：如果使用了默认的 8k 上限，升级到 64k 重试 **同一请求**
  // 无 meta 消息，无多轮交互
  const capEnabled = getFeatureValue_CACHED_MAY_BE_STALE(
    "tengu_otk_slot_v1",
    false
  );
  if (
    capEnabled &&
    maxOutputTokensOverride === undefined &&
    !process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS
  ) {
    logEvent("tengu_max_tokens_escalate", {
      escalatedTo: ESCALATED_MAX_TOKENS,
    });
    state = {
      ...state,
      maxOutputTokensOverride: ESCALATED_MAX_TOKENS, // 64k
      transition: { reason: "max_output_tokens_escalate" },
    };
    continue; // ← Continue Site 3
  }

  // 多轮恢复：注入恢复消息，要求模型从断点继续
  if (maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY_LIMIT) {
    // 限制 3 次
    const recoveryMessage = createUserMessage({
      content:
        `Output token limit hit. Resume directly — no apology, no recap. ` +
        `Pick up mid-thought if that is where the cut happened. ` +
        `Break remaining work into smaller pieces.`,
      isMeta: true,
    });

    state = {
      ...state,
      messages: [...messagesForQuery, ...assistantMessages, recoveryMessage],
      maxOutputTokensRecoveryCount: maxOutputTokensRecoveryCount + 1,
      transition: {
        reason: "max_output_tokens_recovery",
        attempt: maxOutputTokensRecoveryCount + 1,
      },
    };
    continue; // ← Continue Site 4
  }

  // 恢复耗尽 → 展示被截断的错误
  yield lastMessage;
}
```

#### Stop Hook 恢复

```typescript
// src/query.ts — Stop Hook 阻止后的恢复
const stopHookResult =
  yield *
  handleStopHooks(
    messagesForQuery,
    assistantMessages,
    systemPrompt,
    userContext,
    systemContext,
    toolUseContext,
    querySource,
    stopHookActive
  );

if (stopHookResult.preventContinuation) {
  return { reason: "stop_hook_prevented" };
}

if (stopHookResult.blockingErrors.length > 0) {
  state = {
    ...state,
    messages: [
      ...messagesForQuery,
      ...assistantMessages,
      ...stopHookResult.blockingErrors,
    ],
    maxOutputTokensRecoveryCount: 0,
    // 关键：保留 hasAttemptedReactiveCompact 标志！
    // 如果 compact 已经运行但无法恢复 prompt-too-long，
    // 重置此标志会导致无限循环：
    // compact → 仍然太长 → error → stop hook → compact → ...
    hasAttemptedReactiveCompact,
    stopHookActive: true,
    transition: { reason: "stop_hook_blocking" },
  };
  continue; // ← Continue Site 5
}
```

#### 所有终止原因

```typescript
// query.ts 中的 10 种终止原因
return { reason: "completed" }; // 正常完成（无工具调用 + Stop Hook 不阻止）
return { reason: "blocking_limit" }; // 硬性 token 限制
return { reason: "stop_hook_prevented" }; // Stop Hook 阻止继续
return { reason: "aborted_streaming" }; // 用户中断（模型响应中）
return { reason: "aborted_tools" }; // 用户中断（工具执行中）
return { reason: "hook_stopped" }; // Hook 附件停止继续
return { reason: "max_turns", turnCount }; // 达到最大轮次限制
return { reason: "prompt_too_long" }; // 413 恢复耗尽
return { reason: "image_error" }; // 图片/PDF 太大
return { reason: "model_error", error }; // 意外异常
```

**源码批注深度分析**：

以下洞察来自 Claude Code 源码中的内部开发者注释，揭示了生产环境中的真实工程挑战：

**1. 错误扣留（Error Withholding）策略**

源码注释写道：_"yielding early would leak intermediate errors to consumers like cowork/desktop that terminate on any `error` field, even though recovery is still running."_

这意味着 queryLoop 不是在发现错误时立即 `yield`，而是**扣留错误**（withheld），等恢复流程走完后才决定是否展示。这防止了下游消费者（IDE 扩展、桌面应用）看到中间态的错误就提前终止。

**2. 压缩边界的预算跟踪**

源码注释写道：_"remaining is undefined until first compact fires — before compact the server sees full history and counts down from {total} itself (see api/api/sampling/prompt/renderer.py:292); after compact, server only sees summary and would under-count spend."_

这揭示了一个精妙的服务端-客户端协同设计：压缩前，服务端能看到完整历史并自己计算预算消耗；压缩后，服务端只能看到摘要，所以客户端必须告诉服务端"你看不到的那部分消耗了多少"。

**3. hasAttemptedReactiveCompact 不重置的原因**

注意 Stop Hook 恢复中 `hasAttemptedReactiveCompact` 标志被**保留**而非重置。源码注释解释：_如果 compact 已经运行但无法恢复 prompt-too-long，重置此标志会导致无限循环：compact → 仍然太长 → error → stop hook → compact → …_。这是一个真实的生产 bug 修复。

**4. 记忆预取的 `using` 语义**

`using pendingMemoryPrefetch = startRelevantMemoryPrefetch(...)` 使用了 TC39 的 Explicit Resource Management 提案（`using` 关键字）。源码注释道：_"Fired once per user turn — the prompt is invariant across loop iterations, so per-iteration firing would ask sideQuery the same question N times."_ `using` 确保在生成器退出（正常或异常）时自动清理预取资源。

> **教学要点**：这些细节揭示了一个核心原则——**生产级 Agent Loop 的复杂性不在于"循环本身"，而在于"循环失败时如何优雅恢复"**。一个 30 行的 while(true) 就能实现基本的 Agent Loop，但处理好所有边界情况需要 1800+ 行。这中间的差距就是 Harness Engineering 的全部价值。

### 3.6 停下来想一想

读完 Agent Loop，试着回答：

> 1. 为什么 queryLoop 用 `while(true)` 而不是递归？（提示：考虑内存和栈深度）
> 2. 为什么压缩管道有 4 级而不是 1 级？（提示：考虑成本和延迟的权衡）
> 3. 如果你要给循环添加一个新的恢复路径（比如"API 密钥过期"），你需要修改哪些地方？

这些问题没有标准答案，但思考它们会帮助你理解"为什么"而不仅仅是"怎么做"。

![Agent Loop Complexity Analysis](/images/harness-engineering/ch3_loop_analysis.png)
_图 3-2: (左) 最小实现 vs 生产实现的复杂性对比（对数刻度）— 代码行数增长 60 倍，但每个维度的增长都对应真实的生产需求。(右) 四级压缩管道的 Token 释放效率 — 从 180K 逐级降至 45K。_

![Continue Site Frequency](/images/harness-engineering/ch3_continue_sites.png)
_图 3-3: 7 个 continue 站点的触发频率估计 — "Next Turn"（正常推进）占 95%，错误恢复站点合计约 5%，但正是这 5% 的代码（约 500 行）防止了会话中断和成本失控。_

![Agent Loop State Machine](/images/harness-engineering/02_agent_loop.png)
_图 3-1: queryLoop() 状态机 — 展示 7 个 continue 站点、4 级压缩管道、StreamingToolExecutor 并行执行和 10 种终止原因的完整流转。_

### 3.7 定量分析：Agent Loop 的复杂性度量

为了量化"最小 Agent Loop"和"生产 Agent Loop"之间的差距，我们对 `src/query.ts` 进行了代码度量分析：

| 度量指标           | 最小实现 (s01)   | Claude Code 生产实现          |
| ------------------ | ---------------- | ----------------------------- |
| **代码行数**       | 30 行            | 1,800+ 行                     |
| **Continue 站点**  | 1 个             | 7 个                          |
| **终止原因**       | 1 个 (completed) | 10 个                         |
| **错误恢复路径**   | 0 个             | 5 个级联恢复                  |
| **压缩策略**       | 0 级             | 4 级管道                      |
| **并发模式**       | 串行             | 2 种 (Streaming + Sequential) |
| **状态字段**       | 1 个 (messages)  | 10 个 (State 类型)            |
| **Analytics 埋点** | 0 个             | 15+ 个                        |
| **Feature Gates**  | 0 个             | 8+ 个                         |

> **复杂性增长分析**：从 30 行到 1,800 行是 60 倍的增长。但这不是"过度工程"——每一行都对应一个真实的生产问题。例如：
>
> - `hasAttemptedReactiveCompact` 标志只有 1 行，但它防止了一个会消耗数千美元 API 费用的无限循环 bug。
> - `taskBudgetRemaining` 跟踪逻辑约 20 行，但它是唯一能在压缩边界后正确计算 Token 消耗的机制。
> - StreamingToolExecutor 约 200 行，但它将多工具执行延迟从 O(n) 降到 O(1)（最慢工具的时间）。

### 3.8 Agent Loop 的设计哲学总结

1. **弹性优于刚性**：7+ 个 continue 站点允许从几乎任何错误中恢复
2. **渐进式降级**：每种错误先尝试最轻量的恢复，逐步升级
3. **流式优先**：Async Generator 使每个中间状态都可观察
4. **状态显式化**：单一 State 对象，无隐式全局状态
5. **可观测性内建**：每个恢复点都有 analytics 和 profiling
