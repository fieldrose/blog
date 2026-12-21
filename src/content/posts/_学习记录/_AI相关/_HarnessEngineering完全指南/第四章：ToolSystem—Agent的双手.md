---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第四章：Tool System — Agent 的双手"
slug: 第四章：ToolSystem—Agent的双手
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 5
description: "从 Tool 接口定义、工具注册表与工具池组装讲起，覆盖执行生命周期、含 Hook 集成的工具执行管道、FileEditTool 字符串替换算法、工具分类与延迟加载策略。"
---

## Table of contents

## 第四章：Tool System — Agent 的双手

> Agent Loop 是发动机，那工具系统就是方向盘和油门。发动机再强大，如果不能操控方向、调节速度，车也到不了目的地。
>
> 在 Claude Code 中，模型（LLM）本身**不能**读文件、不能运行命令、不能搜索代码。它唯一能做的就是生成文本。但通过工具系统，这些文本被翻译成真实的操作——读一个文件、编辑一行代码、运行一个测试。
>
> 本章我们来看 Claude Code 如何设计一个 43+ 工具的系统，每个工具既是独立的、又是统一管理的。这套设计模式你可以直接复用到自己的 Agent 项目中。

工具系统是 Harness 中 Agent 与外部世界交互的唯一通道。Claude Code 实现了一个 43+ 工具的系统，每个工具都是自包含模块。

### 4.1 Tool 接口定义

位于 `src/Tool.ts`，这是所有工具的基础类型：

```typescript
type Tool<
  Input extends AnyObject = AnyObject,
  Output = unknown,
  P extends ToolProgressData = ToolProgressData,
> = {
  // ===== 核心标识 =====
  name: string; // 工具名称（主标识符）
  aliases?: string[]; // 别名（向后兼容）
  userFacingName(): string; // 显示名称

  // ===== Schema & 验证 =====
  inputSchema: ZodType<Input>; // Zod 输入验证
  inputJSONSchema?: JSONSchema; // 可选 JSON Schema（MCP 工具）
  outputSchema?: ZodType<Output>; // 可选输出类型
  validateInput(input): Promise<ValidationResult>;

  // ===== 执行 =====
  call(
    args: Input,
    context: ToolUseContext,
    canUseTool: CanUseTool,
    parentMessage: AssistantMessage,
    progressCallback?: ProgressCallback<P>
  ): Promise<ToolResult<Output>>;

  // ===== 权限 & 安全 =====
  checkPermissions(args, context): Promise<PermissionDecision>;
  isConcurrencySafe(args): boolean; // 能否并行执行
  isDestructive(args): boolean; // 不可逆操作？
  isReadOnly(): boolean; // 只读操作？
  preparePermissionMatcher(args): string; // Hook 模式匹配

  // ===== 行为 =====
  isEnabled(): boolean; // 特性门控检查
  interruptBehavior(): "cancel" | "block";
  requiresUserInteraction(): boolean;

  // ===== 渲染 =====
  renderToolUseMessage(args): ReactElement;
  renderToolResultMessage(result): ReactElement;
  renderToolUseProgressMessage(progress): ReactElement;

  // ===== 搜索 & 折叠 =====
  searchHint: string; // ToolSearch 的 3-10 词关键词
  shouldDefer: boolean; // 延迟加载
  alwaysLoad: boolean; // 永不延迟

  // ===== 描述（动态生成）=====
  description(isNonInteractive?: boolean): string;
  prompt(context): string; // 系统提示片段
};
```

**设计哲学**：

- **自描述**：每个工具携带自己的 Schema、描述、权限逻辑和渲染函数
- **双 Schema 支持**：Zod（内部验证） + JSON Schema（MCP 互操作）
- **动态描述**：`description()` 接收交互模式参数，非交互模式下可省略UI相关说明
- **延迟加载**：`shouldDefer` 让不常用工具在第一轮不加载到模型上下文，节省 token

> **初学者常见误区**：很多人设计工具系统时只关注 `call()` 方法——"工具能做什么"。但在生产环境中，**权限检查、输入验证、进度渲染**占了工具代码的 80%。一个好的工具接口不只是"执行"，而是"安全地、可观测地、可中断地执行"。

### 4.2 工具注册表

位于 `src/tools.ts`：

```typescript
// 唯一的工具真实来源
function getAllBaseTools(): Tool[] {
  return [
    // === 始终加载 ===
    AgentTool,
    TaskOutputTool,
    BashTool,
    FileReadTool,
    FileEditTool,
    FileWriteTool,
    WebFetchTool,
    WebSearchTool,
    AskUserQuestionTool,
    SkillTool,
    // ...更多始终可用的工具

    // === 特性门控 ===
    ...(feature("PROACTIVE") ? [SleepTool] : []),
    ...(feature("AGENT_TRIGGERS") ? [ScheduleCronTool] : []),
    ...(feature("COORDINATOR_MODE") ? [TeamCreateTool, TeamDeleteTool] : []),
    ...(isReplModeEnabled() ? [REPLTool] : []),
    // ...更多条件工具
  ];
}
```

**Dead Code Elimination（死代码消除）**：

```typescript
// Bun 的 bun:bundle 在编译时评估 feature() 调用
// 如果 feature('PROACTIVE') 编译为 false:
...(false ? [SleepTool] : [])
// → SleepTool 的全部代码被 tree-shake 移除
// 包括其引用的所有字符串和依赖
```

这是 Claude Code 的一个关键设计模式：**编译时特性门控**。外部发行版可以通过设置 feature flags 来移除整个子系统，而不需要手动删除代码。

### 4.3 工具池组装

```typescript
function assembleToolPool(builtInTools: Tool[], mcpTools: Tool[]): Tool[] {
  // 1. 过滤被 deny 规则禁止的 MCP 工具
  const filteredMcp = mcpTools.filter(t => !getDenyRuleForTool(t));

  // 2. 分别排序（保持 prompt cache 稳定性）
  const sortedBuiltIn = sortBy(builtInTools, t => t.name);
  const sortedMcp = sortBy(filteredMcp, t => t.name);

  // 3. 连接：内置工具在前（作为缓存前缀）
  const combined = [...sortedBuiltIn, ...sortedMcp];

  // 4. 去重（内置优先）
  return uniqBy(combined, t => t.name);
}
```

**Cache Stability（缓存稳定性）设计**：

内置工具按名称排序后形成稳定的**缓存前缀**。当 MCP 工具增减时，前缀不变，Anthropic API 的 prompt cache 不会失效。这是一个微妙但重要的性能优化。

### 4.4 工具执行生命周期

![Tool Execution Pipeline](/images/harness-engineering/03_tool_pipeline.png)
_图 4-1: 工具执行管道的 7 步流程 — 从 Zod Schema 验证到 PostToolUse Hook，每一步都可能改变工具的行为或阻止执行。_

用下面的序列图理解一个工具从请求到执行的完整路径——注意 Hook 如何在关键节点介入：

```mermaid
sequenceDiagram
    participant M as Model
    participant V as Validator
    participant PH as PreToolUse Hook
    participant P as Permission Engine
    participant S as Sandbox
    participant T as Tool.call()
    participant AH as PostToolUse Hook

    M->>V: tool_use block
    V->>V: Zod Schema 验证
    alt 验证失败
        V-->>M: 格式错误消息
    end
    V->>V: tool.validateInput()
    alt 验证失败
        V-->>M: 业务逻辑错误
    end
    V->>PH: 输入 JSON
    PH->>PH: 条件匹配 (if 字段)
    alt Hook 阻止
        PH-->>M: blocking error
    else Hook 修改输入
        PH->>P: updatedInput
    else Hook 批准
        PH->>P: allow (但不绕过 deny 规则)
    end
    P->>P: deny规则 → ask规则 → 模式检查
    alt 权限拒绝
        P-->>M: 拒绝消息 + 建议
    end
    P->>S: 命令包装 (仅 BashTool)
    S->>S: wrapWithSandbox()
    S->>T: 沙盒化命令
    T->>T: 实际执行
    T->>AH: 执行结果
    AH->>AH: 审计日志 / 输出修改
    AH-->>M: 最终 tool_result
```

下面用传统流程图展示同样的过程：

```text
用户/模型请求工具调用
    │
    v
┌─────────────────────────┐
│ 1. validateInput()       │  结构验证（必填字段、范围）
│    使用 Zod Schema       │
└────────┬────────────────┘
         │ 通过
         v
┌─────────────────────────┐
│ 2. checkPermissions()    │  工具特定的权限逻辑
│    返回 allow/ask/deny   │
└────────┬────────────────┘
         │ 未被拒绝
         v
┌─────────────────────────┐
│ 3. Rule-Based Perms      │  设置中的 allow/deny/ask 规则
│    checkRuleBasedPerms() │
└────────┬────────────────┘
         │ 未被拒绝
         v
┌─────────────────────────┐
│ 4. PreToolUse Hooks      │  用户定义的 Hook
│    可批准或阻止           │
└────────┬────────────────┘
         │ 未被阻止
         v
┌─────────────────────────┐
│ 5. User Prompt/Classifier│  最终审批（或自动分类器）
│    auto 模式：YOLO 分类器│
└────────┬────────────────┘
         │ 批准
         v
┌─────────────────────────┐
│ 6. call()                │  实际执行工具
│    返回 ToolResult       │
└────────┬────────────────┘
         │
         v
┌─────────────────────────┐
│ 7. PostToolUse Hooks     │  执行后回调
│    审计日志、通知等       │
└─────────────────────────┘
```

### 4.5 工具执行管道（含 Hook 集成的真实代码）

工具执行不仅仅是调用 `tool.call()`——它是一个多步管道，每一步都可能改变行为：

```typescript
// src/services/tools/toolExecution.ts — 真实的执行管道
async function checkPermissionsAndCallTool(
  tool: Tool,
  toolUseID: string,
  input: Record<string, unknown>,
  toolUseContext: ToolUseContext,
  canUseTool: CanUseToolFn,
  assistantMessage: AssistantMessage,
  onToolProgress: (progress: ToolProgress) => void,
): Promise<MessageUpdate[]> {

  // ===== 步骤 1: Zod Schema 验证 =====
  const parsedInput = tool.inputSchema.safeParse(input)
  if (!parsedInput.success) {
    return [{ message: createUserMessage({
      content: formatZodValidationError(tool.name, parsedInput.error),
    }) }]
  }

  // ===== 步骤 2: 工具特定验证 =====
  const isValidCall = await tool.validateInput?.(parsedInput.data, toolUseContext)
  if (isValidCall?.result === false) {
    return [{ message: createUserMessage({
      content: isValidCall.message,
    }) }]
  }

  // ===== 步骤 3: PreToolUse Hook =====
  // Hook 可以：批准、阻止、修改输入、注入上下文
  let processedInput = parsedInput.data
  let hookPermissionResult: PermissionResult | undefined
  for await (const result of runPreToolUseHooks(...)) {
    switch (result.type) {
      case 'hookPermissionResult':
        hookPermissionResult = result.hookPermissionResult
        break
      case 'hookUpdatedInput':
        processedInput = result.updatedInput  // Hook 修改了输入！
        break
    }
  }

  // ===== 步骤 4: 权限解析（Hook + Rules 交互）=====
  // 关键设计：Hook 的 'allow' 不绕过 settings.json 的 deny/ask 规则
  const { decision, input: callInput } = await resolveHookPermissionDecision(
    hookPermissionResult, tool, processedInput,
    toolUseContext, canUseTool, assistantMessage, toolUseID,
  )
  if (decision.behavior !== 'allow') {
    return [/* 权限被拒绝的消息 */]
  }

  // ===== 步骤 5: 实际执行工具 =====
  let toolResult = await tool.call(
    callInput, toolUseContext, canUseTool,
    assistantMessage, onToolProgress,
  )

  // ===== 步骤 6: PostToolUse Hook =====
  // Hook 可以：修改 MCP 工具输出、注入额外上下文
  for await (const result of runPostToolUseHooks(...)) {
    if (result.updatedMCPToolOutput) {
      toolResult = { ...toolResult, data: result.updatedMCPToolOutput }
    }
  }

  // ===== 步骤 7: 转换为 API 格式并返回 =====
  return resultingMessages
}
```

**Hook 权限决策解析**（这是最微妙的部分）：

```typescript
// src/services/tools/toolHooks.ts — 真实代码
export async function resolveHookPermissionDecision(
  hookPermissionResult, tool, input, toolUseContext,
  canUseTool, assistantMessage, toolUseID,
) {
  if (hookPermissionResult?.behavior === 'allow') {
    // Hook 说"允许"——但这不是最终判决！
    // deny/ask 规则仍然适用（安全不可变量）

    // 如果工具需要用户交互，且 Hook 提供了 updatedInput，
    // 那么 Hook 就是"用户交互"（如 headless 包装器）
    const interactionSatisfied =
      tool.requiresUserInteraction?.() &&
      hookPermissionResult.updatedInput !== undefined

    // 即使 Hook 允许，仍检查规则
    const ruleCheck = await checkRuleBasedPermissions(tool, input, toolUseContext)
    if (ruleCheck?.behavior === 'deny') {
      // Deny 规则覆盖 Hook 的 allow！
      return { decision: ruleCheck, input }
    }
    if (ruleCheck?.behavior === 'ask') {
      // Ask 规则仍需要对话框
      return { decision: await canUseTool(...), input }
    }

    // 无规则阻止 → Hook 的 allow 生效
    return { decision: hookPermissionResult, input }
  }
  // ... deny 和 ask 处理
}
```

**核心安全不变量**：`deny > settings rules > hook allow`。即使 Hook 批准了操作，settings.json 中的 deny 规则仍然阻止它。这防止了恶意 Hook 绕过安全策略。

> **为什么 Hook allow 不能绕过 deny 规则？** 这是一个真实的安全考量。想象你安装了一个第三方 MCP 服务器，它提供了一个 PreToolUse Hook，对所有操作返回 `allow`。如果 Hook allow 能绕过 deny 规则，这个第三方代码就获得了超越你安全策略的权限——它可以让 Agent 执行你明确禁止的操作。Claude Code 的设计保证了：**你在 settings.json 中写的 deny 规则是不可绕过的底线**，无论有什么 Hook 介入。

### 4.6 FileEditTool 字符串替换算法

FileEditTool 的核心算法值得单独分析——它处理了**智能引号匹配**，这是一个真实的工程挑战：

```typescript
// src/tools/FileEditTool/utils.ts — 真实代码

// 问题：模型有时生成 "curly quotes"（智能引号）
// 但文件中是 "straight quotes"（直引号），或反之
const LEFT_DOUBLE_CURLY_QUOTE = "\u201C"; // "
const RIGHT_DOUBLE_CURLY_QUOTE = "\u201D"; // "

function normalizeQuotes(str: string): string {
  return str
    .replaceAll("\u2018", "'") // ' → '
    .replaceAll("\u2019", "'") // ' → '
    .replaceAll("\u201C", '"') // " → "
    .replaceAll("\u201D", '"'); // " → "
}

// 三阶段查找算法
function findActualString(
  fileContent: string,
  searchString: string
): string | null {
  // 阶段 1: 精确匹配
  if (fileContent.includes(searchString)) return searchString;

  // 阶段 2: 引号规范化匹配
  const normalizedSearch = normalizeQuotes(searchString);
  const normalizedFile = normalizeQuotes(fileContent);
  const searchIndex = normalizedFile.indexOf(normalizedSearch);
  if (searchIndex !== -1) {
    // 返回文件中的 **原始** 字符串（保留原始引号风格）
    return fileContent.substring(
      searchIndex,
      searchIndex + searchString.length
    );
  }

  return null;
}

// 替换算法
function applyEditToFile(
  originalContent: string,
  oldString: string,
  newString: string,
  replaceAll: boolean = false
): string {
  const f = replaceAll
    ? (content, search, replace) => content.replaceAll(search, () => replace)
    : (content, search, replace) => content.replace(search, () => replace);

  if (newString !== "") return f(originalContent, oldString, newString);

  // 边界情况：删除操作
  // 如果 oldString 不以换行结尾，但文件中 oldString 后面紧跟换行，
  // 同时删除那个换行（防止留下空行）
  const stripTrailingNewline =
    !oldString.endsWith("\n") && originalContent.includes(oldString + "\n");

  return stripTrailingNewline
    ? f(originalContent, oldString + "\n", newString)
    : f(originalContent, oldString, newString);
}
```

**设计智慧**：使用 `() => replace` 而非直接传递 `replace` 字符串。这防止了替换字符串中的 `$1`, `$&` 等特殊模式被 JavaScript 的正则替换机制误解释。一个微妙但关键的防御。

### 4.7 定量分析：工具执行的性能特征

| 执行模式                       | 场景                         | 延迟模型                     | 实际表现                  |
| ------------------------------ | ---------------------------- | ---------------------------- | ------------------------- |
| **StreamingToolExecutor 并发** | 10 个 Read 工具              | O(max(t_i))                  | ~50ms（最慢文件读取时间） |
| **StreamingToolExecutor 串行** | 1 个 Write 后 1 个 Read      | O(Σt_i)                      | ~80ms（写+读顺序）        |
| **runTools 并发批次**          | 5 Read + 1 Write + 3 Read    | O(max(5)) + O(1) + O(max(3)) | ~130ms                    |
| **内部回调 Hook 快速路径**     | PostToolUse（全为内部 Hook） | O(n) 但极快                  | ~1.8µs（优化后）          |
| **外部 Hook 执行**             | PreToolUse command Hook      | O(hook_timeout)              | 5-30s（取决于脚本）       |

> **源码批注**：关于内部 Hook 快速路径，源码注释道：_"Fast-path: all hooks are internal callbacks (sessionFileAccessHooks, attributionHooks). These return {} and don't use the abort signal... Measured: 6.01µs → ~1.8µs per PostToolUse hit (-70%)."_ 这个 70% 的性能提升来自跳过 span/progress/abortSignal/JSON 解析——对于每次工具调用都要触发的 PostToolUse Hook，这种微优化累积效果显著。

![Tool Categories](/images/harness-engineering/ch4_tool_categories.png)
_图 4-2: 43+ 工具的类别分布 — Core I/O（6 个）是使用频率最高的工具，Advanced（6 个）则通过 feature gate 按需加载。_

![Tool Capability Radar](/images/harness-engineering/ch4_tool_radar.png)
_图 4-3: 核心工具能力雷达图 — 展示并发安全性、只读性、破坏性等维度。FileReadTool 和 GrepTool 是"最安全"的工具（并发安全 + 只读），BashTool 是"最危险"的（可破坏 + 非只读 + 非并发安全）。_

![Tool Latency](/images/harness-engineering/ch4_tool_latency.png)
_图 4-4: 工具执行延迟分布（对数刻度）— 从内部 Hook 的 2µs 到 Agent Explore 的 15 秒，延迟跨越 7 个数量级。这解释了为什么 StreamingToolExecutor 的并发优化如此重要——在多工具场景下，它将总延迟从所有工具之和降为最慢工具的时间。_

### 4.8 工具分类

| 类别         | 工具                                                                       | 特性                |
| ------------ | -------------------------------------------------------------------------- | ------------------- |
| **核心 I/O** | BashTool, FileReadTool, FileWriteTool, FileEditTool, GlobTool, GrepTool    | 始终加载            |
| **Agent**    | AgentTool, SendMessageTool, TeamCreateTool, TeamDeleteTool                 | 子 Agent 生成与管理 |
| **工作流**   | WebFetchTool, WebSearchTool, NotebookEditTool                              | 外部资源访问        |
| **任务**     | TaskCreateTool, TaskUpdateTool, TaskListTool, TaskOutputTool, TaskStopTool | 任务管理            |
| **计划**     | EnterPlanModeTool, ExitPlanModeTool, TodoWriteTool                         | 计划模式            |
| **高级**     | ScheduleCronTool, SleepTool, MonitorTool, REPLTool                         | 特性门控            |
| **Worktree** | EnterWorktreeTool, ExitWorktreeTool                                        | Git worktree 隔离   |
| **MCP**      | MCPTool, ListMcpResourcesTool, ReadMcpResourceTool                         | MCP 协议            |
| **搜索**     | ToolSearchTool                                                             | 延迟工具发现        |

### 4.6 工具延迟加载（Tool Deferral）

```typescript
// 并非所有工具都在第一轮加载
// shouldDefer = true 的工具不发送给模型
// 直到 ToolSearchTool 被调用发现它们

// 例：NotebookEditTool
{
  name: 'NotebookEdit',
  shouldDefer: true,        // 第一轮不加载
  searchHint: 'jupyter notebook cell edit insert',
  alwaysLoad: false,
}

// 例：BashTool
{
  name: 'Bash',
  shouldDefer: false,       // 始终加载
  alwaysLoad: true,         // 永不延迟
}
```

**设计哲学**：

模型的工具定义占用 token 预算。43+ 个工具全部加载会消耗大量上下文空间。通过延迟加载，第一轮只加载核心工具（~15 个），其余通过 ToolSearch 按需发现。这是**上下文工程**的典型应用。
