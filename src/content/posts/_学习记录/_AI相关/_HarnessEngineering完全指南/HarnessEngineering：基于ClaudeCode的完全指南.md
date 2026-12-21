---
author: Mimas
pubDatetime: 2026-12-21T05:00:00Z
modDatetime: 2026-12-21T05:00:00Z
title: "Harness Engineering：基于 Claude Code 的完全指南"
slug: HarnessEngineering：基于ClaudeCode的完全指南
featured: false
draft: false
tags:
  - AI
  - Claude Code
  - 转载
series: 转载：HarnessEngineering-基于ClaudeCode的完全指南
seriesOrder: 1
description: "转载文章：基于 Claude Code 约 51 万行 TypeScript 源码的逆向分析，系统拆解 AI Agent Harness 的六层基础设施（工具系统、权限模型、Hooks、沙盒、上下文工程与设置体系），梳理 Agent Loop、压缩管道、子 Agent 编排与 MCP 集成背后的设计决策。"
---

## Table of contents

## 转载说明

> 转载说明：

原文地址：[https://wanlanglin.github.io/-awesome-cc-harness/zh](https://wanlanglin.github.io/-awesome-cc-harness/zh)

模块可视化地址：[https://claudcode-architecture-analysis.vercel.app/](https://claudcode-architecture-analysis.vercel.app/)

**A Comprehensive Textbook on AI Agent Infrastructure Design**

> **"The model is the agent. The code is the harness. Build great harnesses. The agent will do the rest."**

本教程基于 Claude Code 源码（~512,664 行 TypeScript）的逆向工程与系统性分析，以教科书的体例深入剖析 AI Agent Harness 的每一个设计决策、工程取舍与实现细节。全文遵循学术写作规范，在代码分析之上构建理论框架，将零散的实现细节提炼为可复用的设计原则。

**读者对象**：AI 工程师、Agent 系统架构师、对 LLM 应用基础设施感兴趣的研究者。

**前置知识**：TypeScript 基础、LLM API 调用经验、基本的系统设计概念。

![Harness Engineering Architecture Overview](/images/harness-engineering/01_harness_architecture.png)
_图 0-1: Harness Engineering 架构全景 — LLM 被六层 Harness 基础设施环绕：工具系统（43+）、权限模型（5 种模式）、Hooks 系统（26 事件 x 4 类型）、沙盒（文件+网络+进程隔离）、上下文工程（CLAUDE.md + 记忆 + 四级压缩）、设置与配置（7 级层级）。_
