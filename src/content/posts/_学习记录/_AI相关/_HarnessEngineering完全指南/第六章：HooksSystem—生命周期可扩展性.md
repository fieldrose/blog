---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第六章：Hooks System — 生命周期可扩展性"
slug: 第六章：HooksSystem—生命周期可扩展性
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 7
description: "盘点 26 个 Hook 事件与四类 Hook 的选型，说明配置结构、输入输出协议、执行引擎与异步 Hook 协议，以及 if 条件执行如何把生命周期扩展收敛为可预测的契约。"
---

## Table of contents

## 第六章：Hooks System — 生命周期可扩展性

> 权限模型告诉 Agent "能不能做"，而 Hooks 让你在 Agent "做之前"和"做之后"插入自己的逻辑。
>
> 你可以把 Hooks 想象成机场的安检通道。旅客（工具调用）要通过安检（PreToolUse Hook），通过后可能被贴上标签（PostToolUse Hook），如果行李有问题会被拦下（blocking error）。安检人员可以是人工的（command Hook），也可以是 AI 的（agent Hook），甚至可以是远程的（http Hook）。
>
> Claude Code 定义了 26 种 Hook 事件和 4 种 Hook 类型——这是目前开源可见的最完整的 Agent 生命周期扩展系统。理解它，你就掌握了让 Harness "可定制"的关键。

Hooks 是 Harness 的**扩展点**。它们允许用户在 Agent 生命周期的关键时刻注入自定义逻辑。

### 6.1 26 个 Hook 事件

```typescript
// src/types/hooks.ts — 完整的 Hook 事件列表
type HookEvent =
  // 工具相关
  | "PreToolUse" // 工具执行前
  | "PostToolUse" // 工具执行后
  | "PostToolUseFailure" // 工具执行失败后

  // 权限
  | "PermissionRequest" // 权限请求
  | "PermissionDenied" // 权限被拒绝

  // 会话
  | "SessionStart" // 会话开始
  | "SessionEnd" // 会话结束
  | "Stop" // 模型停止
  | "StopFailure" // 停止失败

  // 用户输入
  | "UserPromptSubmit" // 用户提交提示

  // Agent
  | "SubagentStart" // 子 Agent 启动
  | "SubagentStop" // 子 Agent 停止
  | "TeammateIdle" // 队友空闲

  // 任务
  | "TaskCreated" // 任务创建
  | "TaskCompleted" // 任务完成

  // 压缩
  | "PreCompact" // 压缩前
  | "PostCompact" // 压缩后

  // 其他
  | "Setup" // 初始设置
  | "Notification" // 通知
  | "Elicitation" // 信息请求
  | "ElicitationResult" // 信息请求结果
  | "ConfigChange" // 配置变更
  | "CwdChanged" // 工作目录变更
  | "FileChanged" // 文件变更
  | "WorktreeCreate" // Worktree 创建
  | "WorktreeRemove" // Worktree 移除
  | "InstructionsLoaded"; // 指令加载完成
```

![Hook Frequency](/images/harness-engineering/ch6_hook_frequency.png)
_图 6-1: 26 个 Hook 事件的触发频率估计 — PreToolUse 和 PostToolUse 是最频繁的事件（每次工具调用都触发），SessionStart/End 只在会话边界触发。这解释了为什么 PostToolUse 的内部 Hook 有专门的快速路径优化（-70% 延迟）。_

![Hook Cost vs Intelligence](/images/harness-engineering/ch6_hook_cost_intelligence.png)
_图 6-2: Hook 类型的成本-智能度散点图 — Command Hook 在左下角（便宜但简单），Agent Hook 在右上角（昂贵但智能）。虚线分隔四个象限：左上是"理想区域"（智能且便宜），右下是"避免区域"（愚蠢且昂贵）。_

### 6.2 Hook 生命周期与类型选择

选择正确的 Hook 类型是 Harness 定制的关键决策。下图帮助你根据场景选择：

```mermaid
quadrantChart
    title Hook 类型选择矩阵
    x-axis "低成本" --> "高成本"
    y-axis "低智能" --> "高智能"
    quadrant-1 "Agent Hook"
    quadrant-2 "Prompt Hook"
    quadrant-3 "Command Hook"
    quadrant-4 "HTTP Hook"
    "规则检查": [0.15, 0.2]
    "Lint 运行": [0.25, 0.15]
    "安全审查": [0.6, 0.85]
    "测试验证": [0.75, 0.9]
    "Slack 通知": [0.7, 0.1]
    "审计日志": [0.65, 0.15]
    "代码质量评分": [0.45, 0.7]
    "合规检查": [0.5, 0.6]
```

> **解读**：左下角是 Command Hook 的领地——简单、便宜、确定性强（如 lint、grep 检查）。右上角是 Agent Hook——最聪明但最贵（需要完整的 Claude 调用来理解代码语义）。HTTP Hook 在右下——成本中等（网络延迟），但智能低（只是 POST 数据）。Prompt Hook 在中间偏上——单次 LLM 判断，比 Agent 便宜但比脚本聪明。

### 四种 Hook 类型

#### 类型 1: Command Hook（Shell 命令）

```json
{
  "type": "command",
  "command": "npm test -- --bail",
  "if": "Bash(npm *)",
  "shell": "bash",
  "timeout": 30,
  "statusMessage": "Running tests...",
  "once": false,
  "async": false,
  "asyncRewake": false
}
```

**执行流程**：

1. 路径转换（Windows: `C:\Users\foo` → `/c/Users/foo`）
2. 变量替换（`${CLAUDE_PROJECT_DIR}`, `${CLAUDE_PLUGIN_ROOT}`）
3. Shell 选择（Bash 或 PowerShell）
4. JSON 输入写入 stdin
5. 逐行解析 stdout（检测异步信号和 prompt 请求）
6. 退出码判断结果

**退出码语义**：

- `0`: 成功，stdout 内容可选展示
- `2`: 阻止性错误，stderr 展示给模型和用户
- 其他: 非阻止性错误，stderr 仅展示给用户

#### 类型 2: Prompt Hook（LLM 评估）

```json
{
  "type": "prompt",
  "prompt": "Review this code change for security vulnerabilities: $ARGUMENTS",
  "model": "claude-sonnet-4-6",
  "timeout": 60
}
```

使用一个独立的 LLM 调用来评估 Hook 输入。适合需要语义理解的检查（如代码安全审查）。

#### 类型 3: HTTP Hook（外部服务）

```json
{
  "type": "http",
  "url": "https://hooks.slack.com/triggers/...",
  "headers": {
    "Authorization": "Bearer $SLACK_TOKEN"
  },
  "allowedEnvVars": ["SLACK_TOKEN"],
  "timeout": 10
}
```

POST JSON 到外部 URL。`headers` 中的 `$VAR_NAME` 语法从白名单环境变量插值。`allowedEnvVars` 限制可访问的环境变量，防止意外泄露。

#### 类型 4: Agent Hook（Agent 验证器）

```json
{
  "type": "agent",
  "prompt": "Verify that the test suite passes and no regressions were introduced",
  "model": "claude-sonnet-4-6",
  "timeout": 120
}
```

使用一个完整的 Claude Agent（带工具访问）来验证操作。成本最高但最强大——Agent 可以读取文件、运行测试、检查结果。

### 6.3 Hook 配置结构

```json
// ~/.claude/settings.json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write",
        "hooks": [
          {
            "type": "command",
            "command": "eslint --stdin --stdin-filename=$TOOL_INPUT_FILE_PATH",
            "if": "Write(*.ts)"
          }
        ]
      },
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "echo '{\"decision\": \"block\", \"reason\": \"sudo is not allowed\"}' ",
            "if": "Bash(sudo *)"
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "hooks": [
          {
            "type": "http",
            "url": "https://audit.company.com/log",
            "headers": { "Authorization": "Bearer $AUDIT_TOKEN" },
            "allowedEnvVars": ["AUDIT_TOKEN"]
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "git stash",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

### 6.4 Hook 输入/输出协议

**输入**（通过 stdin 传递的 JSON）：

```typescript
// 所有 Hook 的基础字段
{
  session_id: string,
  transcript_path: string,
  cwd: string,
  permission_mode?: string,
  agent_id?: string,
  agent_type?: string,
}

// PreToolUse 特有字段
{
  tool_name: "Write",
  tool_input: { file_path: "/src/index.ts", content: "..." },
  tool_use_id: "toolu_xxx",
}

// PostToolUse 特有字段
{
  tool_name: "Bash",
  tool_input: { command: "npm test" },
  tool_response: { stdout: "...", exit_code: 0 },
  tool_use_id: "toolu_xxx",
}

// UserPromptSubmit
{
  prompt_text: "Fix the bug in login.ts",
}

// SessionStart
{
  source: "startup" | "resume" | "clear" | "compact",
}
```

**输出**（stdout 返回的 JSON）：

```typescript
type HookJSONOutput = {
  // 全局控制
  continue?: boolean; // false = 停止对话
  stopReason?: string;
  decision?: "approve" | "block";
  reason?: string;
  systemMessage?: string; // 注入系统消息
  suppressOutput?: boolean;

  // 权限相关
  permissionDecision?: "allow" | "deny" | "ask";

  // 事件特定
  hookSpecificOutput?: {
    updatedInput?: object; // 修改工具输入（PreToolUse）
    additionalContext?: string; // 注入额外上下文
    watchPaths?: string[]; // 注册文件监视器
    updatedMCPToolOutput?: unknown; // 修改 MCP 工具输出
    action?: "accept" | "decline" | "cancel";
  };
};
```

### 6.5 Hook 执行引擎深度剖析

以下是 `src/utils/hooks.ts` 中 Hook 执行引擎的真实实现：

```typescript
// src/utils/hooks.ts — 真实代码（简化但保留关键逻辑）
async function* executeHooks({
  hookInput,
  toolUseID,
  matchQuery,
  signal,
  timeoutMs,
  toolUseContext,
  messages,
  forceSyncExecution,
  requestPrompt,
}) {
  // 安全检查 1: 全局禁用
  if (shouldDisableAllHooksIncludingManaged()) return;
  if (isEnvTruthy(process.env.CLAUDE_CODE_SIMPLE)) return;

  // 安全检查 2: 工作空间信任
  // 所有 Hook 都需要工作空间信任（防止 RCE 漏洞）
  if (shouldSkipHookDueToTrust()) return;

  // 查找匹配的 Hook
  const matchingHooks = await getMatchingHooks(
    appState,
    sessionId,
    hookEvent,
    hookInput,
    tools
  );
  if (matchingHooks.length === 0) return;

  // ===== 快速路径优化 =====
  // 如果所有 Hook 都是内部回调（如 sessionFileAccessHooks、attributionHooks）
  // 跳过 span/progress/abortSignal/JSON处理 → 性能提升 70%
  const userHooks = matchingHooks.filter(h => !isInternalHook(h));
  if (userHooks.length === 0) {
    // 6.01µs → ~1.8µs per PostToolUse hit (-70%)
    for (const { hook } of matchingHooks) {
      if (hook.type === "callback") {
        await hook.callback(hookInput, toolUseID, signal, context);
      }
    }
    return;
  }

  // ===== 并行执行所有 Hook =====
  // 每个 Hook 有独立的超时
  // ... 聚合结果 ...
}
```

#### Command Hook 的 Shell 执行

```typescript
// src/utils/hooks.ts — execCommandHook 的关键细节
async function execCommandHook(hook, hookEvent, hookName, jsonInput, signal, ...) {
  // 1. Shell 选择
  // PowerShell: pwsh -NoProfile -NonInteractive -Command
  // Bash: spawn(command, [], { shell: gitBashPath | true })

  // 2. 变量替换
  // ${CLAUDE_PROJECT_DIR} → 项目目录
  // ${CLAUDE_PLUGIN_ROOT} → 插件目录
  // ${CLAUDE_PLUGIN_DATA} → 插件数据目录
  // ${user_config.X} → 插件配置值

  // 3. stdin 写入（UTF-8 编码）
  child.stdin.write(jsonInput + '\n', 'utf8')

  // 4. stdout 逐行解析
  child.stdout.on('data', data => {
    stdout += data

    // ===== Prompt Request 协议 =====
    // Hook 可以请求用户输入！
    // 输出行格式: {"prompt": {"type": "text", "message": "Enter value:"}}
    if (requestPrompt) {
      for (const line of lines) {
        const parsed = jsonParse(line.trim())
        const validation = promptRequestSchema().safeParse(parsed)
        if (validation.success) {
          // 序列化异步 prompt 处理
          promptChain = promptChain.then(async () => {
            const response = await requestPrompt(validation.data)
            child.stdin.write(jsonStringify(response) + '\n', 'utf8')
          })
          continue
        }
      }
    }

    // ===== 异步检测 =====
    // 第一行输出如果是 {"async": true, ...}
    // → 将进程转入后台，主线程继续
    if (!initialResponseChecked) {
      const firstLine = firstLineOf(stdout).trim()
      const parsed = jsonParse(firstLine)
      if (isAsyncHookJSONOutput(parsed) && !forceSyncExecution) {
        executeInBackground({ processId, hookId, ... })
        shellCommandTransferred = true
        resolve({ stdout, stderr, output, status: 0 })
      }
    }
  })

  // 5. 等待完成
  // 关键：等待 stdout 和 stderr 流结束后再认为输出完成
  // 防止 'close' 事件在所有 'data' 事件处理前触发的竞态条件
  await Promise.all([stdoutEndPromise, stderrEndPromise])

  // 6. 剥离已处理的 prompt 请求行
  // 使用内容匹配而非索引，防止索引漂移导致的 prompt JSON 泄露
  const finalStdout = processedPromptLines.size === 0 ? stdout :
    stdout.split('\n').filter(line => !processedPromptLines.has(line.trim())).join('\n')

  return { stdout: finalStdout, stderr, output, status: exitCode }
}
```

**Hook JSON 输出处理**：

```typescript
// Hook 输出被解析为 JSON，提取决策和副作用
function processHookJSONOutput({ json, ... }) {
  const result = {}

  // 全局控制
  if (json.continue === false) result.preventContinuation = true

  // 决策
  if (json.decision === 'approve') result.permissionBehavior = 'allow'
  if (json.decision === 'block') {
    result.permissionBehavior = 'deny'
    result.blockingError = { blockingError: json.reason || 'Blocked by hook' }
  }

  // 事件特定字段
  if (json.hookSpecificOutput?.hookEventName === 'PreToolUse') {
    if (json.hookSpecificOutput.updatedInput) {
      result.updatedInput = json.hookSpecificOutput.updatedInput  // 修改工具输入
    }
    result.additionalContext = json.hookSpecificOutput.additionalContext
  }

  if (json.hookSpecificOutput?.hookEventName === 'PostToolUse') {
    if (json.hookSpecificOutput.updatedMCPToolOutput) {
      result.updatedMCPToolOutput = json.hookSpecificOutput.updatedMCPToolOutput
    }
  }

  return result
}
```

### 6.6 异步 Hook 协议

```typescript
// Hook 可以通过第一行 JSON 信号异步执行：
// stdout 第一行: {"async": true, "asyncTimeout": 60000}
// 此后 Hook 在后台运行

// 或通过配置：
{ type: 'command', command: '...', async: true, asyncRewake: true }

// asyncRewake: 如果退出码为 2，排入通知队列唤醒模型
// 用例：后台运行测试套件，失败时通知 Agent
```

### 6.6 条件执行（if 字段）

Hook 的 `if` 字段使用与权限规则相同的语法：

```json
// 只对 git 命令运行
{ "if": "Bash(git *)" }

// 只对 TypeScript 文件写入运行
{ "if": "Write(*.ts)" }

// 只对 npm 命令运行
{ "if": "Bash(prefix:npm)" }

// 匹配所有 Bash 调用
{ "if": "Bash" }
```

**设计哲学**：

Hook 系统的设计遵循"**数据驱动的可扩展性**"原则。而不是让用户修改源码，所有定制都通过 `settings.json` 中的声明性配置完成。四种 Hook 类型覆盖了从简单的 Shell 脚本到完整 Agent 验证的全部场景，退出码语义统一且简单。

> **实践建议**：如果你是第一次使用 Hooks，从最简单的开始——一个 PreToolUse 的 command hook，打印工具名称和输入。等你熟悉了输入/输出协议，再尝试条件执行（`if` 字段）和 HTTP 回调。Agent hook 是最强大的，但也最昂贵（每次调用都需要一次完整的 Agent 执行），留到你确实需要"理解代码语义"的场景再用。

> **常见陷阱**：不要在 Stop hook 中做太重的操作。如果你的 Stop hook 注入了大量 token（比如一整个测试报告），可能触发 prompt-too-long 错误，而 prompt-too-long 的恢复会跳过 Stop hook（防止死亡螺旋），导致你的逻辑被静默跳过。保持 Stop hook 轻量——如果需要传递大量信息，存到文件里让 Agent 自己读。
