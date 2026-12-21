---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "第十章：MCP Integration — 扩展 Harness 的边界"
slug: 第十章：MCPIntegration—扩展Harness的边界
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 11
description: "梳理 MCP 的六种传输协议与配置格式，分析工具执行流程、连接生命周期、配置去重策略、与内置工具的集成方式以及 MCP Skills 发现机制。"
---

## Table of contents

## 第十章：MCP Integration — 扩展 Harness 的边界

> Claude Code 内置了 43+ 工具，但现实世界的需求是无限的——有人要查数据库，有人要操作 Kubernetes，有人要发 Slack 消息。Anthropic 不可能预见所有需求。
>
> MCP（Model Context Protocol）就是解决方案：一个标准协议，让任何人都能写一个"工具服务器"，Claude Code 自动发现并使用它的工具。这就像 USB 协议一样——你不需要为每种外设重新设计电脑，只需要一个统一的接口。
>
> 本章我们来看 Claude Code 如何用 6 种传输协议连接 MCP 服务器，以及它如何将外部工具无缝整合到自己的权限和 Hook 体系中。

```mermaid
flowchart TD
    subgraph Config["配置来源"]
        C1["~/.claude/mcp.json<br/>(用户全局)"]
        C2[".claude/.mcp.json<br/>(项目级)"]
        C3["插件自动发现"]
        C4["Claude.ai 连接器"]
    end
    subgraph Connect["连接管理"]
        D["去重 + 策略过滤<br/>(allowlist/denylist)"]
        D --> E1["Stdio<br/>(本地, batch~3)"]
        D --> E2["SSE/HTTP/WS<br/>(远程, batch~20)"]
        D --> E3["InProcess<br/>(内存, 省 325MB)"]
    end
    subgraph Integrate["集成"]
        F["assembleToolPool()"]
        F --> G["内置工具排序<br/>(缓存前缀)"]
        F --> H["MCP 工具排序<br/>(去重, 内置优先)"]
        G & H --> I["统一工具池<br/>(权限 + Hook 同样适用)"]
    end
    Config --> Connect --> Integrate
```

MCP（Model Context Protocol）允许 Claude Code 连接到外部工具服务器，极大扩展了 Harness 的能力。

### 10.1 六种传输协议

```mermaid
flowchart LR
    CC[Claude Code] --> stdio["Stdio\n子进程 stdin/stdout"]
    CC --> sse["SSE\nServer-Sent Events"]
    CC --> http["Streamable HTTP\nHTTP 流"]
    CC --> ws["WebSocket\nTLS/代理支持"]
    CC --> inproc["InProcess\n内存 TS 模块"]
    CC --> sdk["SdkControl\nSDK daemon"]

    stdio --> local["本地 MCP 服务器\n(filesystem, git)"]
    sse --> remote["远程 MCP 服务器\n(Slack, Linear)"]
    http --> remote
    ws --> remote
    inproc --> chrome["Chrome/Computer Use\n避免 325MB 子进程"]
    sdk --> daemon["SDK Daemon\n控制面"]

    classDef transport fill:#dbeafe,stroke:#2563eb,color:#1e3a5f
    classDef server fill:#dcfce7,stroke:#16a34a,color:#14532d

    class stdio,sse,http,ws,inproc,sdk transport
    class local,remote,chrome,daemon server
```

> **源码批注分析**：MCP 客户端实现中有一段关键注释——_"Run Chrome MCP server in-process to avoid spawning ~325MB subprocess."_ 这揭示了 InProcess 传输存在的真正原因：某些 MCP 服务器（如 Chrome 浏览器控制）作为独立进程启动的内存开销过大。通过 InProcess 传输，它们在 Claude Code 进程内运行，共享内存空间。

```typescript
// src/services/mcp/client.ts — 六种传输类型
type MCPTransport =
  | StdioClientTransport // 子进程（stdin/stdout）
  | SSEClientTransport // Server-Sent Events
  | StreamableHTTPTransport // HTTP 流
  | WebSocketTransport // WebSocket（支持 TLS/代理）
  | InProcessTransport // 内存（TypeScript 模块）
  | SdkControlTransport; // SDK daemon 控制
```

### 10.2 MCP 配置

```json
// ~/.claude/mcp.json（全局）
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/dir"],
      "env": {}
    },
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_TOKEN": "ghp_..." }
    }
  }
}

// .claude/mcp.json（项目级，与 mcp.json 合并）
{
  "mcpServers": {
    "database": {
      "command": "python",
      "args": ["mcp_db_server.py"],
      "env": { "DB_URL": "postgresql://..." }
    }
  }
}
```

### 10.3 MCP 工具执行

```typescript
// MCP 工具执行流程
async function callMcpTool(
  server: MCPClient,
  toolName: string,
  input: object
): Promise<ToolResult> {
  // 1. 调用 MCP 服务器
  const result = await server.callTool(toolName, input);

  // 2. 处理流式进度
  if (result.isStreaming) {
    for await (const progress of result.stream) {
      yield progress;
    }
  }

  // 3. 结果截断和验证
  const truncated = truncateIfNeeded(result);

  // 4. OAuth token 刷新（如需要）
  if (result.error?.type === "auth_error") {
    await refreshOAuthToken(server);
    return callMcpTool(server, toolName, input); // 重试
  }

  // 5. 二进制内容持久化（大输出）
  if (isBinaryContent(result)) {
    await persistBinaryContent(result);
  }

  return truncated;
}
```

### 10.4 深度分析：MCP 连接生命周期

```typescript
// src/services/mcp/client.ts — 真实的连接编排
// getMcpToolsCommandsAndResources() 的核心逻辑：

// 1. 按传输类型分区，不同并发度
//    本地服务器（stdio）: 低并发（batch ~3），避免进程生成争用
//    远程服务器（sse/http/ws）: 高并发（batch ~20），仅网络连接

// 2. 三级过滤
//    Level 1: 禁用检查（settings 中标记为 disabled）
//    Level 2: 认证缓存检查（15 分钟 TTL 的失败缓存）
//    Level 3: 实际连接尝试（memoized by name + config hash）

// 3. 流式结果回调（不等所有服务器连接完毕）
//    每个服务器连接完成后立即回调 onConnectionAttempt()
//    UI 可以增量渲染已连接的服务器
```

> **认证缓存的竞态防护**：源码注释说 _"Serialize cache writes through a promise chain to prevent concurrent read-modify-write races when multiple servers return 401 in the same batch."_ 这是一个典型的并发问题——10 个 MCP 服务器同时 401，如果不序列化写入，缓存文件会损坏。解决方案：用 Promise 链序列化所有写操作，读操作共享同一个 memoized Promise。

### 10.5 MCP 配置去重策略

```text
配置来源优先级：
  手动配置 > 插件自动发现 > Claude.ai 浏览器连接器

去重规则（"同一个服务器"的判定）：
  stdio 服务器：command 数组完全相同
  remote 服务器：URL 完全相同
  名称冲突：后者覆盖前者

企业策略：
  allowlist + denylist 三种匹配模式：
    名称匹配：精确服务器名
    命令匹配：stdio 服务器的 command 数组
    URL 匹配：通配符模式（https://*/api/* → 正则）
  denylist 从所有来源合并（永远生效）
  allowlist 受 shouldAllowManagedMcpServersOnly() 策略控制
```

### 10.6 MCP 工具与内置工具的集成

```typescript
// MCP 工具与内置工具共享同一个工具池
// assembleToolPool() 将两者合并

// 去重规则: 内置工具优先
// 如果 MCP 服务器提供了同名工具，内置版本被保留

// Deny 规则同样适用于 MCP 工具
// 可以在 settings.json 中:
{
  "permissions": {
    "deny": ["mcp__untrusted-server"]  // 禁止整个 MCP 服务器
  },
  "allowedMcpServers": ["@official/*"],
  "deniedMcpServers": ["*-untrusted"]
}
```

### 10.5 MCP Skills 发现

```typescript
// 可选特性: MCP_SKILLS
// 从 MCP 服务器发现并注册 Skills
// skills/mcpSkills.ts

// MCP 服务器可以暴露 Skills（不仅是 Tools）
// Skills 是更高级的工作流抽象
// 通过 skills builder 模式注册
```
