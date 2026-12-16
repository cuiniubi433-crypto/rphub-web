# RPHub 创作工坊全站视觉改版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按设计说明重塑 RPHub 全站界面，同时保留原业务流程与已完成的崩溃/轮询修复，并推送网站仓库。

**Architecture:** 在既有 Vue 静态站点上添加一层有明确加载顺序的工作台主题样式，尽量通过稳定的页面/组件类覆盖布局与视觉，不触碰业务数据逻辑。沿用共享导航的交互和分组，以样式重塑桌面侧边抽屉与手机覆盖抽屉；最终同步页面和 Service Worker 构建号。

**Tech Stack:** HTML、CSS、Vue 3、原生 JavaScript、GitHub Pages、Service Worker。

**Spec:** `docs/superpowers/specs/2026-12-14-creative-workbench-redesign.md`

## Global Constraints

- 保留现有 Vue 数据流、`id`、`data-action`、事件名和功能路径。
- 保留动态角色模型列表保护、Vue 事件错误局部提示、墨匠副驾隐藏态暂停轮询。
- 不新增第三方依赖；避免 `transition: all`；尊重 `prefers-reduced-motion`。
- 支持明暗主题、键盘焦点、触屏和窄屏；不要限制用户缩放。
- `index.html` 的 `rphub-build` 与 `sw.js` 的 `BUILD` 始终相同。

## Review Focus

- 窄屏与软键盘同时出现时，聊天输入区、导航和管理页仍可操作；以浏览器窄屏检查核对。
- 暗色主题下文本、表单、浮层、状态与焦点保持对比度；核对聊天及管理页。
- 不支持 `backdrop-filter` 的 WebView 仍有不透明可读底色；核对样式回退。
- 关闭动效偏好后仍无关键内容隐藏或交互延迟；核对 reduced-motion 规则。
- 聊天全屏、墨匠副驾面板、弹窗仍覆盖在正确层级；核对关键交互的层叠上下文。

---

### Task 1: 建立创作工坊主题层

**Files:**
- Create: `assets/css/workshop.css`
- Modify: `index.html` 的样式加载序列与构建版本
- Modify: `sw.js` 的构建版本

**Interfaces:**
- Consumes: `index.html` 中现有 `nightsea.css` 和应用 DOM 类。
- Produces: `workshop.css` 的全局颜色/字体/层级 tokens、表单/按钮/卡片/导航主题，以及明暗主题变量；通过 `index.html` 保证在旧主题 CSS 之后加载。

- [x] 定义纸白/墨蓝/珊瑚主题 tokens，重绘全局按钮、输入、卡片、弹层与 focus-visible 样式。
- [x] 将新样式置于所有旧主题之后，并统一更新 `index.html` 与 `sw.js` 构建号。
- [x] 静态检查 CSS 括号、主题变量、构建号一致性和 `git diff --check`。

### Task 2: 重排共享导航、聊天舞台和管理页

**Files:**
- Modify: `assets/css/workshop.css`
- Modify if needed: `assets/js/ui-components.js` 的 `AppNavigation` 模板
- Modify: `index.html` 聊天与管理页现有节点的呈现类/入口文案，仅限非业务语义

**Interfaces:**
- Consumes: Task 1 定义的主题 tokens。
- Produces: 桌面侧边导航抽屉、窄屏覆盖抽屉、统一管理页页眉/内容网格、聊天阅读与输入布局。

- [x] 保持导航 `selectView`、关闭、焦点管理和 `aria-current` 行为，重排视觉分组与桌面/手机呈现。
- [x] 通过既有语义类改造聊天阅读区、消息、输入岛、管理页标题和卡片层次，不改变业务流程。
- [x] 静态核对 Vue 模板表达式与关键 `id`/`data-action` 不变；浏览器查看入口、导航、角色管理和设置。

### Task 3: 加入克制动效与响应式细节

**Files:**
- Modify: `assets/css/workshop.css`
- Modify: `index.html` 中确实需要更新的全局入口文案

**Interfaces:**
- Consumes: Task 1 tokens、Task 2 页面布局。
- Produces: 页面切换、导航、卡片、按钮的短动效，reduced-motion 与窄屏/触屏适配。

- [x] 仅以 transform/opacity 实现有目的的入场与按压反馈；提供 `prefers-reduced-motion` 退化。
- [x] 核对窄屏、触控目标、焦点可见、输入区可达及深浅主题的高对比状态。
- [x] 在真实浏览器中浏览桌面与手机宽度，针对可见错位/遮挡修正样式。

### Task 4: 保留修复、发布并推送

**Files:**
- Modify if needed: `assets/js/app.js`
- Modify if needed: `assets/js/mojan-native.js`
- Modify if needed: `mojan/studio/agent-ui.js`
- Modify: `index.html`
- Modify: `sw.js`

**Interfaces:**
- Consumes: 前三项完成后的工作树。
- Produces: 经过静态与浏览器检查的提交，并推送到 `origin`。

- [x] 确认模型选择器异常防护、Vue 事件局部错误处理和隐藏副驾停止轮询的原修复仍然存在。
- [x] 运行 `node --check` 检查修改过的 JavaScript，运行 `git diff --check`，核对构建号一致。
- [ ] 检查完整 diff 和远端状态，提交本次改版并推送当前分支到 `origin`。
