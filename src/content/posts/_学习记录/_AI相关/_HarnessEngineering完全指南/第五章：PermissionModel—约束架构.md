---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第五章：Permission Model — 约束架构"
slug: 第五章：PermissionModel—约束架构
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 6
description: "梳理五种权限模式、三级规则系统与纵深防御模型，解析 7 级设置优先级、权限决策管道与规则解析器源码，并给出权限决策分布与 YOLO 分类器的定量分析。"
---

## Table of contents

## 第五章：Permission Model — 约束架构

> 回想一下第一章的"驯马"比喻。到目前为止，我们的马（Agent）有了发动机（Loop）和操控系统（Tools）。但如果它能自由奔跑、随意踩踏庄稼呢？我们需要围栏——这就是权限模型。
>
> 这是 Harness Engineering 最核心的"约束"支柱。一个设计良好的权限模型不是给 Agent "加限制"——而是给 Agent "减少犯错的可能性"。Claude Code 的权限系统是业界最成熟的实现之一，它揭示了一个反直觉的真理：**约束越精确，Agent 越自由**。因为当你能精确控制风险时，你敢让 Agent 做更多事情。

权限模型是 Harness 的"安全阀"。它决定 Agent 能做什么、不能做什么、需要询问什么。

### 5.1 五种权限模式

```typescript
type PermissionMode =
  | "default" // 敏感操作始终询问
  | "acceptEdits" // 自动批准文件编辑，其他询问
  | "bypassPermissions" // 自动批准一切（危险）
  | "dontAsk" // 自动拒绝需要询问的操作
  | "plan" // 计划模式限制（只读 + 计划文件）
  | "auto" // AI 分类器自动审批（实验性）
  | "bubble"; // 冒泡到父 Agent（子 Agent 用）
```

**设计哲学**：

模式不是二元的（允许/禁止），而是一个**光谱**。`default` 是最安全的，适合新用户；`bypassPermissions` 适合信任环境中的自动化；`auto` 是最有趣的——它使用一个两阶段 AI 分类器来判断操作是否安全。

> **类比**：权限模式就像开车时的驾驶辅助系统。`default` 相当于新手模式——每次变道都要你确认。`acceptEdits` 相当于自适应巡航——直行自动，转弯手动。`bypassPermissions` 相当于完全自动驾驶——你完全信任系统。`auto` 最有趣——它是一个AI驾驶员在帮你开车，但它自己也有一个"安全员"（YOLO 分类器）在监督它。

### 5.2 三级规则系统

```typescript
type PermissionRule = {
  source: PermissionRuleSource; // 规则来源
  ruleBehavior: "allow" | "deny" | "ask";
  ruleValue: {
    toolName: string; // 例: "Bash", "Write", "mcp__server"
    ruleContent?: string; // 例: "git *", "*.ts", "prefix:npm *"
  };
};
```

**规则语法示例**：

```text
# 允许所有 git 命令
Bash(git *)

# 允许写入 TypeScript 文件
Write(*.ts)

# 拒绝所有 MCP 服务器工具
mcp__*

# 允许读取任何文件
Read

# 拒绝 rm -rf 命令
Bash(rm -rf *)

# 允许特定 MCP 服务器的所有工具
mcp__my-server(*)
```

### 5.3 纵深防御模型

![Defense in Depth](/images/harness-engineering/04_defense_in_depth.png)
_图 5-1: 纵深防御六层安全模型 — 从软约束（CLAUDE.md，~95% 遵守率）到硬约束（硬编码拒绝，100% 不可绕过），层层叠加使整体绕过概率趋近于零。_

在深入具体的权限规则之前，先从宏观视角理解 Claude Code 的六层安全架构。这是整个 Harness 最重要的设计模式之一：

```mermaid
flowchart TB
    subgraph Layer1["第 1 层: CLAUDE.md（指导性约束）"]
        direction LR
        L1["告诉 Agent '不要修改 migrations/ 目录'"]
    end
    subgraph Layer2["第 2 层: Permission Rules（声明性约束）"]
        direction LR
        L2["settings.json 中的 allow/deny/ask 规则"]
    end
    subgraph Layer3["第 3 层: Hooks（可编程约束）"]
        direction LR
        L3["PreToolUse 脚本检查操作合法性"]
    end
    subgraph Layer4["第 4 层: YOLO Classifier（AI 约束）"]
        direction LR
        L4["独立 AI 模型审查操作安全性"]
    end
    subgraph Layer5["第 5 层: Sandbox（系统级约束）"]
        direction LR
        L5["操作系统级文件/网络隔离"]
    end
    subgraph Layer6["第 6 层: Hardcoded Denials（不可覆盖约束）"]
        direction LR
        L6["settings.json 始终不可写，无法通过配置禁用"]
    end

    Layer1 --> Layer2 --> Layer3 --> Layer4 --> Layer5 --> Layer6

    classDef soft fill:#dbeafe,stroke:#2563eb,color:#1e3a5f
    classDef medium fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef hard fill:#fee2e2,stroke:#dc2626,color:#7f1d1d

    class Layer1 soft
    class Layer2,Layer3 medium
    class Layer4 medium
    class Layer5,Layer6 hard
```

> **分析**：注意颜色渐变——从蓝色（软约束，可被忽略）到黄色（中等约束，可被配置覆盖）到红色（硬约束，不可绕过）。在工程实践中，第 1 层（CLAUDE.md）的遵守率约 95%——模型有时会"忘记"。但第 6 层的遵守率是 100%，因为它在代码中硬编码。这种渐变设计意味着：**你不需要每一层都完美，只要层层叠加的概率足够低**。如果每一层有 5% 的绕过率，6 层叠加后绕过概率是 0.05^6 ≈ 0.000000002%。

### 5.4 设置层级（7 级优先级）

规则来自多个来源，按优先级从高到低：

```text
优先级最高
    ↓
1. CLI 参数 (cliArg)              — 命令行覆盖
2. 会话命令 (command)              — /permissions 命令
3. Flag 设置 (flagSettings)        — CLAUDE_CODE_FLAG_SETTINGS
4. 策略设置 (policySettings)       — 组织策略
5. 本地设置 (localSettings)        — .claude/settings.json.local
6. 项目设置 (projectSettings)      — .claude/settings.json
7. 用户设置 (userSettings)         — ~/.claude/settings.json
    ↓
优先级最低
```

**加上企业管理设置**：

```text
Managed Settings（MDM/企业）:
├── /managed/managed-settings.json        — 基础管理设置
├── /managed/managed-settings.d/*.json    — Drop-in 覆盖
└── macOS plutil / Windows Registry       — 操作系统级 MDM
```

**设计哲学**：

层级化设置允许在**不修改用户设置**的情况下在组织层面施加策略。企业管理员可以通过 MDM（移动设备管理）锁定某些权限，项目维护者可以在项目设置中定义合理默认值，而个人用户可以在此基础上微调。

```mermaid
flowchart BT
    U["用户设置\n~/.claude/settings.json\n优先级最低"] --> P["项目设置\n.claude/settings.json"]
    P --> L["本地设置\n.claude/settings.json.local\n不提交 git"]
    L --> Po["策略设置\n组织策略"]
    Po --> M["管理设置\nMDM/企业\n可锁定"]
    M --> F["Flag 设置\n环境变量"]
    F --> C["CLI 参数\n优先级最高"]

    classDef low fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef mid fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef high fill:#fee2e2,stroke:#dc2626,color:#7f1d1d

    class U,P low
    class L,Po mid
    class M,F,C high
```

> **分析：信任层级与覆盖方向**
>
> 注意箭头方向是从下到上——低优先级在底部，高优先级在顶部。这不是偶然的：**越接近"运行时"的设置，优先级越高**。用户设置是"最远的"（编辑一次，长期使用），CLI 参数是"最近的"（每次运行都可以不同）。这种设计让你可以用 CLI 参数临时覆盖任何设置，而不用修改文件。
>
> 另一个关键设计：`lockedByPolicy: true` 可以让管理员锁定沙盒设置，使得用户无法禁用。源码注释提到这是*"Added to unblock NVIDIA enterprise rollout"*——一个真实的企业客户需求驱动了这个特性。

### 5.4 权限决策管道（真实源码）

以下是 `src/utils/permissions/permissions.ts` 中真实的权限管道，注释揭示了每个决策的原因：

```typescript
// src/utils/permissions/permissions.ts — 真实代码
async function hasPermissionsToUseToolInner(
  tool: Tool, input: Record<string, unknown>, context: ToolUseContext,
): Promise<PermissionDecision> {

  if (context.abortController.signal.aborted) throw new AbortError()

  let appState = context.getAppState()

  // ===== 1a. 整个工具被 Deny =====
  const denyRule = getDenyRuleForTool(appState.toolPermissionContext, tool)
  if (denyRule) {
    return { behavior: 'deny', decisionReason: { type: 'rule', rule: denyRule },
      message: `Permission to use ${tool.name} has been denied.` }
  }

  // ===== 1b. 整个工具被 Ask =====
  const askRule = getAskRuleForTool(appState.toolPermissionContext, tool)
  if (askRule) {
    // 特殊情况：沙盒自动允许
    // 当 autoAllowBashIfSandboxed 开启时，沙盒化的命令跳过 ask 规则
    // 不会沙盒化的命令（排除命令、dangerouslyDisableSandbox）仍遵守 ask
    const canSandboxAutoAllow =
      tool.name === BASH_TOOL_NAME &&
      SandboxManager.isSandboxingEnabled() &&
      SandboxManager.isAutoAllowBashIfSandboxedEnabled() &&
      shouldUseSandbox(input)
    if (!canSandboxAutoAllow) {
      return { behavior: 'ask', decisionReason: { type: 'rule', rule: askRule } }
    }
    // 落入下方让 Bash 的 checkPermissions 处理命令级规则
  }

  // ===== 1c. 工具特定权限检查 =====
  let toolPermissionResult: PermissionResult = { behavior: 'passthrough' }
  try {
    const parsedInput = tool.inputSchema.parse(input)
    toolPermissionResult = await tool.checkPermissions(parsedInput, context)
  } catch (e) {
    if (e instanceof AbortError) throw e
    logError(e)
  }

  // ===== 1d. 工具实现拒绝 =====
  if (toolPermissionResult?.behavior === 'deny') return toolPermissionResult

  // ===== 1e. 需要用户交互的工具 =====
  if (tool.requiresUserInteraction?.() && toolPermissionResult?.behavior === 'ask') {
    return toolPermissionResult
  }

  // ===== 1f. 内容级 ask 规则（重要！）=====
  // 当用户配置了内容级 ask 规则如 Bash(npm publish:*)，
  // tool.checkPermissions 返回 {behavior:'ask', decisionReason:{type:'rule', ruleBehavior:'ask'}}
  // 这必须被尊重，即使在 bypassPermissions 模式下！
  if (toolPermissionResult?.behavior === 'ask' &&
      toolPermissionResult.decisionReason?.type === 'rule' &&
      toolPermissionResult.decisionReason.rule.ruleBehavior === 'ask') {
    return toolPermissionResult
  }

  // ===== 1g. 安全检查（不可绕过）=====
  // .git/, .claude/, .vscode/, shell 配置等路径
  // 即使 bypassPermissions 模式也必须提示
  if (toolPermissionResult?.behavior === 'ask' &&
      toolPermissionResult.decisionReason?.type === 'safetyCheck') {
    return toolPermissionResult
  }

  // ===== 2a. 模式检查 =====
  appState = context.getAppState()  // 重新获取最新状态
  const shouldBypassPermissions =
    appState.toolPermissionContext.mode === 'bypassPermissions' ||
    (appState.toolPermissionContext.mode === 'plan' &&
     appState.toolPermissionContext.isBypassPermissionsModeAvailable)
  if (shouldBypassPermissions) {
    return { behavior: 'allow', decisionReason: { type: 'mode', mode: '...' } }
  }

  // ===== 2b. 整个工具被 Allow =====
  const allowRule = toolAlwaysAllowedRule(appState.toolPermissionContext, tool)
  if (allowRule) {
    return { behavior: 'allow', decisionReason: { type: 'rule', rule: allowRule } }
  }

  // ===== 3. passthrough → ask =====
  return toolPermissionResult.behavior === 'passthrough'
    ? { ...toolPermissionResult, behavior: 'ask' }
    : toolPermissionResult
}

// ===== 外层包装：模式转换 =====
export const hasPermissionsToUseTool: CanUseToolFn = async (...) => {
  const result = await hasPermissionsToUseToolInner(...)

  // 允许 → 重置连续拒绝计数器
  if (result.behavior === 'allow') {
    if (feature('TRANSCRIPT_CLASSIFIER') && context.mode === 'auto') {
      persistDenialState(context, recordSuccess(currentDenialState))
    }
    return result
  }

  // ask → 模式转换
  if (result.behavior === 'ask') {
    if (appState.toolPermissionContext.mode === 'dontAsk') {
      return { behavior: 'deny', decisionReason: { type: 'mode', mode: 'dontAsk' } }
    }
    // auto 模式 → AI 分类器（见 5.5 节）
  }
  return result
}
```

**权限决策顺序图**：

```text
                    工具调用请求
                        │
          ┌─────────────┼─────────────┐
          │             │             │
     Deny 规则?    Ask 规则?     Allow 规则?
       │ 是            │ 是           │ 是
       v              │             v
     拒绝          沙盒可以        允许
                  自动允许?
                   │ 否
                   v
               tool.checkPermissions()
                   │
          ┌────────┼────────┐
          │        │        │
        deny     ask      allow/
          │        │      passthrough
          v        │        │
        拒绝    内容级规则?   │
                 │ 是       │
                 v         │
               拒绝/询问   │
                           │
                 安全检查?──┤
                  │ 是     │
                  v        │
                 询问      │
                           │
              bypassPermissions?
                  │ 是     │ 否
                  v        v
                允许    Allow 规则?
                         │ 是  │ 否
                         v     v
                       允许   ask → 模式转换
                              ├─ dontAsk → deny
                              ├─ auto → AI 分类器
                              └─ default → 用户提示
```

### 5.5 权限规则解析器（真实源码）

规则字符串的解析比看上去复杂——需要处理转义的括号：

```typescript
// src/utils/permissions/permissionRuleParser.ts — 真实代码

// 输入: "Bash(python -c \"print\\(1\\)\")"
// 输出: { toolName: "Bash", ruleContent: "python -c \"print(1)\"" }
export function permissionRuleValueFromString(
  ruleString: string
): PermissionRuleValue {
  // 找到第一个 **未转义** 的左括号
  const openParenIndex = findFirstUnescapedChar(ruleString, "(");
  if (openParenIndex === -1) {
    return { toolName: normalizeLegacyToolName(ruleString) };
  }

  // 找到最后一个 **未转义** 的右括号
  const closeParenIndex = findLastUnescapedChar(ruleString, ")");
  if (closeParenIndex === -1 || closeParenIndex <= openParenIndex) {
    return { toolName: normalizeLegacyToolName(ruleString) };
  }

  // 右括号必须在末尾
  if (closeParenIndex !== ruleString.length - 1) {
    return { toolName: normalizeLegacyToolName(ruleString) };
  }

  const toolName = ruleString.substring(0, openParenIndex);
  const rawContent = ruleString.substring(openParenIndex + 1, closeParenIndex);

  // 空内容 "Bash()" 或通配符 "Bash(*)" → 工具级规则
  if (rawContent === "" || rawContent === "*") {
    return { toolName: normalizeLegacyToolName(toolName) };
  }

  // 反转义: \\( → (, \\) → ), \\\\ → \\
  const ruleContent = unescapeRuleContent(rawContent);
  return { toolName: normalizeLegacyToolName(toolName), ruleContent };
}

// 判断字符是否被转义（前面有奇数个反斜杠）
function findFirstUnescapedChar(str: string, char: string): number {
  for (let i = 0; i < str.length; i++) {
    if (str[i] === char) {
      let backslashCount = 0;
      let j = i - 1;
      while (j >= 0 && str[j] === "\\") {
        backslashCount++;
        j--;
      }
      if (backslashCount % 2 === 0) return i; // 偶数个反斜杠 = 未转义
    }
  }
  return -1;
}
```

**MCP 服务器级规则匹配**：

```typescript
// 规则 "mcp__server1" 匹配工具 "mcp__server1__tool1"
// 规则 "mcp__server1__*" 匹配 server1 的所有工具
function toolMatchesRule(tool, rule): boolean {
  if (rule.ruleValue.ruleContent !== undefined) return false; // 内容规则不匹配整个工具

  const nameForRuleMatch = getToolNameForPermissionCheck(tool);
  if (rule.ruleValue.toolName === nameForRuleMatch) return true;

  // MCP 服务器级匹配
  const ruleInfo = mcpInfoFromString(rule.ruleValue.toolName);
  const toolInfo = mcpInfoFromString(nameForRuleMatch);
  return (
    ruleInfo !== null &&
    toolInfo !== null &&
    (ruleInfo.toolName === undefined || ruleInfo.toolName === "*") &&
    ruleInfo.serverName === toolInfo.serverName
  );
}
```

![Permission Funnel](/images/harness-engineering/ch5_permission_funnel.png)
_图 5-2: 权限决策漏斗 — 100% 的工具调用经过逐层过滤，最终只有 ~11% 需要昂贵的分类器或用户确认。前 4 步过滤掉了 89% 的调用，全部是零成本的规则匹配。_

![Defense Probability](/images/harness-engineering/ch5_defense_probability.png)
_图 5-3: 纵深防御逐层绕过概率（蓝色柱：单层概率，红色线：累积概率，对数刻度）— 6 层叠加后，累积绕过概率趋近于零。注意第 6 层（硬编码拒绝）的单层概率为 0，使累积概率归零。_

![Decision Matrix](/images/harness-engineering/ch5_decision_matrix.png)
_图 5-4: 权限决策矩阵热力图 — 5 种权限模式 × 6 种工具类型的决策结果。绿色=ALLOW，橙色=ASK，红色=DENY。注意 `auto` 模式下 Bash(danger) 仍为 ASK——分类器对高风险操作采取保守策略。_

### 5.6 定量分析：权限决策的分布

基于 Claude Code 源码中的 analytics 埋点和注释，我们可以推断权限决策的典型分布：

| 决策路径                                   | 占比（估计） | 延迟     | 成本          |
| ------------------------------------------ | ------------ | -------- | ------------- |
| **Rule-based Allow** (整个工具)            | ~40%         | <1ms     | 0             |
| **Mode-based Allow** (bypassPermissions)   | ~20%         | <1ms     | 0             |
| **Safe-tool Allowlist** (auto mode)        | ~15%         | <1ms     | 0             |
| **Tool checkPermissions Allow**            | ~10%         | 1-5ms    | 0             |
| **YOLO Classifier Allow** (fast stage)     | ~8%          | 50-200ms | ~$0.001       |
| **YOLO Classifier Allow** (thinking stage) | ~3%          | 500ms-2s | ~$0.01        |
| **User Prompt** (interactive)              | ~3%          | 1-30s    | 0（等待用户） |
| **Deny** (rule or classifier)              | ~1%          | varies   | varies        |

> **源码批注**：关于分类器的优化，源码注释道：_"Before running the auto mode classifier, check if acceptEdits mode would allow this action. This avoids expensive classifier API calls for safe operations like file edits."_ 这个快速路径检查估计跳过了 ~35% 的分类器调用。另一段注释提到：_"Allowlisted tools are safe and don't need YOLO classification."_ 这进一步跳过 ~15%。两者叠加意味着只有约 11% 的工具调用真正需要分类器 API 调用。

> **性能启示**：权限检查的平均延迟约 5-10ms（加权平均），但方差极大。Rule-based 路径几乎无延迟，而分类器路径可能需要 2 秒。这就是为什么 Claude Code 在 `toolExecution.ts` 中实现了**推测性预取**——在 PreToolUse Hook 运行的同时，并行启动 Bash 分类器检查。源码注释道：_"Speculatively start the bash allow classifier check early so it runs in parallel with pre-tool hooks."_

### 5.7 YOLO 分类器（Auto 模式）

`auto` 模式使用一个两阶段 AI 分类器来自动审批工具调用：

```text
阶段 1: Fast 分类器
├─ 使用较小/快速模型
├─ 检查：这个操作安全吗？
├─ 返回 confidence: high/medium/low
├─ 如果 high confidence + shouldBlock=false → 直接批准
└─ 如果不确定 → 进入阶段 2

阶段 2: Thinking 分类器
├─ 使用更大/更深思考的模型
├─ 分析完整上下文（对话历史 + 工具输入）
├─ 返回最终判断
└─ 如果仍不确定 → 降级为用户询问

安全工具快速路径:
├─ Read, Glob, Grep 等只读工具
├─ 跳过 API 调用（节省延迟和成本）
└─ 直接返回 allow

连续拒绝跟踪:
├─ 如果分类器连续拒绝多次
├─ 回退到用户提示
└─ 防止分类器过度保守时卡住
```

**设计哲学**：

YOLO 分类器体现了 Harness 工程的核心理念——**不信任模型自己判断操作是否安全**。即使主模型认为操作是正确的，一个独立的"看门人"模型会进行二次审查。两阶段设计在速度和安全性之间取得平衡。

### 5.6 权限决策理由追踪

每个权限决策都附带详细的理由，用于审计和调试：

```typescript
type PermissionDecisionReason =
  | { type: "rule"; rule: PermissionRule }
  | { type: "mode"; mode: PermissionMode }
  | { type: "classifier"; classifier: string; reason: string }
  | { type: "hook"; hookName: string; reason?: string }
  | { type: "safetyCheck"; reason: string; classifierApprovable: boolean };
// ... 更多变体
```
