# ChatGPT 脚本

一批用于优化ChatGPT网页端体验的油猴脚本集合。

## 脚本汇总

### ChatGPT 主题 [chatgpt-theme.user.js](./chatgpt-theme.user.js)

<img width="3433" height="3442" alt="演示图" src="https://github.com/user-attachments/assets/5f801b4f-6be5-41fa-b6bf-1ea46dc61f28" />

> 推荐启用 Edge 浏览器 `edge://settings/appearance` 中的外观设置

<img width="2677" height="1633" alt="Edge 外观配置" src="https://github.com/user-attachments/assets/405a6272-5138-4fd0-ac5b-1d0dd17a6bd8" />

### 平滑圆角输入框 [chat_squircle.user.js](./chat_squircle.user.js)

- **功能描述**: 为 ChatGPT, Gemini, Grok, AI Studio 等 AI 聊天平台的输入框引入 `corner-shape: squircle` CSS 特性。相比标准的 `border-radius`，它提供了数学上更连续、视觉上更平滑的“超椭圆”圆角（类似 iOS 图标风格）。
- **注意**: 需要浏览器支持实验性 CSS 属性（可能需在 `chrome://flags` 中开启 `Experimental Web Platform features`）。

<table>
  <tr>
    <td align="center">
      <b>ChatGPT</b><br>
      <img src="./images/chatgpt_input.png" width="100%" alt="ChatGPT Squircle Input">
    </td>
    <td align="center">
      <b>Google Gemini</b><br>
      <img src="./images/gemini_input.png" width="100%" alt="Gemini Squircle Input">
    </td>
  </tr>
  <tr>
    <td align="center">
      <b>Grok</b><br>
      <img src="./images/grok_input.png" width="100%" alt="Grok Squircle Input">
    </td>
    <td align="center">
      <b>Google AI Studio</b><br>
      <img src="./images/aistudio_input.png" width="100%" alt="AI Studio Squircle Input">
    </td>
  </tr>
</table>

### Gemini 增强 [gemini.user.js](./gemini.user.js)

- **功能描述**: Gemini 性能优化（去极光模糊/动画/backdrop-filter）、squircle 输入框、宽屏布局、右侧会话提问 ToC（刻度悬停展开、点击跳转）、发送后新消息阅读起点控制（先把新一轮提问定位到视口顶部，内容填满视口后再贴底追随），以及多条消息自动排队：回复生成中输入并发送的消息会进入队列，当前回复结束后按顺序自动发送；生成中按 Ctrl+Enter 或点击排队消息右侧箭头会停止当前回复并立即发送该消息。模型/推理选择直接通过页面内置 Angular `bard-mode-switcher` / `bardModeService` 控制，不再自动弹出或闪烁原生选择器面板；支持 `Tab` / `Shift+Tab` 循环切换当前账号可用模型（自动跳过无权限/锁定项并保留原有推理等级，底部弹出简短提示，且不写入持久化偏好）。新对话页右下角入口或油猴菜单可打开「模型/推理固定」面板，支持全局固定、仅新对话与仅修正推理等级（默认仅修正推理等级并选中最高推理），手动改原生选择器或用 `Tab` 切换只在当前会话临时覆盖，解决推理等级切换对话后回落 Low 的问题。各项均可在油猴菜单开关，ToC、阅读起点与消息排队默认开启，Tab 切换模型默认关闭。

<img src="./images/gemini.png" alt="Gemini Enhancement">

### 新标签页打开 [chatgpt-open-in-new-tab.user.js](./chatgpt-open-in-new-tab.user.js)

- **功能描述**: 为 ChatGPT 侧边栏会话右键菜单顶部注入“在新标签页打开”（菜单文案跟随菜单自身语言，英文界面显示 Open in new tab），同时把侧边栏 “New chat” 按钮转换为真实链接 `<a href="/">`，右键可直接使用浏览器原生菜单（新标签页/新窗口中打开、复制链接等），普通左键仍走 ChatGPT 自身路由。另外，在首页出现 Chat/Work 模式切换器时，每次新建对话都会默认切到 **Chat**（ChatGPT 会按服务端推荐把新对话恢复成 Work）。

<img width="885" height="507" alt="PixPin_2026-09-26_18-47-54" src="https://github.com/user-attachments/assets/3e6211f4-8b68-4cf9-b8d9-8b34675ebc61" />

<img width="827" height="225" alt="PixPin_2026-09-26_18-53-39" src="https://github.com/user-attachments/assets/55a328c7-f7b5-435a-8eb6-a3a3bf1b2378" />

### 精简侧边栏 [chatgpt-simple-sidebar.user.js](./chatgpt-simple-sidebar.user.js)

- **功能描述**: 通过注入 ChatGPT 内部 Statsig 客户端的 `overrideAdapter`（`LocalOverride`）移除付费版多栏导航栏（左侧 52px 图标轨），恢复简洁直观的免费版单栏侧边栏布局，无 SSR 水合闪烁且不受后台 Statsig 实时刷新影响：
  - 保留新对话页顶部的 **Chat / Work** 模式切换器，可正常切到 Work 模式使用对应模型；
  - 将 **Dot**（`builtin:orbit`）保留在侧边栏上半部分，与 **New chat / 新聊天**、**Images / 图像**、**Tasks / 任务**、**Library / 资料库**、**Plugins / 插件**、**Explore / 探索** 一同展示；
  - 恢复免费版风格的底部个人资料栏，并隐藏付费工作区底部的 “Invite team members” 邀请按钮；
  - 采用 `12px` 粗体分组标题与折叠/展开动态组间距，并将分组列表行高微调至 `32px`，兼顾紧凑与层级区分度。

### 聊天导航 [chat-navigation.js](./chat-navigation.js)

- **功能描述**: 罗列每个用户、ChatGPT对话，显示在悬浮栏中，方便切换每个对话。
- **更新建议**: 使用当前项目版本

<img width="3703" height="1378" alt="image" src="https://github.com/user-attachments/assets/e6700221-81f2-4b69-aaa4-7e6c5d61db2d" />

### 使用监控 [usage-monitor.user.js](./usage-monitor.user.js)

- **功能描述**: 记录在当前浏览器使用的模型次数
- **更新建议**: 使用当前项目版本，建议在油猴脚本管理器中禁用自动更新

<img width="3355" height="1918" alt="image" src="https://github.com/user-attachments/assets/0d53919d-9347-46d0-ad45-e7afeacc08e5" />

### 快捷短语 [gpt-shortcuts.user.js](./gpt-shortcuts.user.js)

- **功能描述**: 快速插入预定义短语
- **更新建议**: 使用当前项目版本

<img width="2623" height="970" alt="image" src="https://github.com/user-attachments/assets/d6b1f9d0-729a-49d4-9b7d-cc70d7bcf16e" />

### 修复 Tooltip 抖动（已废弃） [chatgpt-tooltip-antijitter.user.js](./chatgpt-tooltip-antijitter.user.js)

- **状态**：**已废弃（2026-12）**，无需安装。脚本的选择器已 0 匹配，原生问题也已修复。
- **废弃原因**：ChatGPT 已改用 CSS Modules，tooltip 类名变为哈希值（`tkBoA3wC` / `cmvRDHmN` 等），不再出现 `inset-s-[calc(anchor(center)…]` 这类 utility class —— 实测脚本选择器匹配元素数为 0，注入的 CSS 是死代码。同时现网 tooltip 已改为 `position: static` 且渲染在触发器下方（实测 tooltip `[1082,501,74,30]` vs 触发器 `[1101,459,36,36]`，不重叠），原先的抖动前提不再存在。若问题复发，需重新实测 DOM 后针对新类名重写。

**以下为已失效的历史排查记录**：

- **原功能描述**: 修复 ChatGPT 输入框「模型推理等级」「发送按钮」悬停 tooltip 出现后一直闪烁/来回抖动的问题。
- **根因**: ChatGPT 的这些 tooltip 用 CSS Anchor Positioning 定位，但渲染在 composer 内部且 `pointer-events: auto`，与触发按钮产生约 30px 垂直重叠。鼠标悬停时 tooltip 抢占了指针 → Radix 以为指针离开触发按钮而关闭 tooltip → 指针回到按钮 → 重新打开 → 每帧循环抖动。脚本恢复 Radix 默认的 `pointer-events: none`，让指针穿透 tooltip 直达按钮，从而消除循环抖动。

### 长对话滚动加速（已废弃） [chatgpt-scroll-booster.user.js](./chatgpt-scroll-booster.user.js)

- **状态**：**已废弃（2026-12）**，不再维护。文件已改为 no-op（`return;` 位于 IIFE 首行），以下内容仅作历史记录保留。

**以下为已失效的历史说明**：

- **功能描述**：让超长会话（几万~十几万 px 高）向上滚动不再卡。核心是给每条消息的 markdown 内容块加 `content-visibility: auto`，并用实测真实高度写 `contain-intrinsic-size`，让屏外内容彻底跳过样式计算、布局和绘制；文档高度异常塌陷时自动回滚。滚动过程中临时关闭顶部导航栏毛玻璃与代码块工具条吸附，停止后自动恢复。
- **HUD**：右下角常驻 FPS / 主线程阻塞面板（⚡ 前缀 + 按帧率颜色分级）；`blur` / `sticky` 两项可点击开关，点击立即生效并写入 localStorage 记住；双击数字区切换精简 / 详细模式。

<img src="./images/scroll-booster-hud.png" width="420" alt="HUD">

### 常驻对话 TOC [chatgpt-always-toc.user.js](./chatgpt-always-toc.user.js)

- **功能描述**：让 ChatGPT 右缘的会话 TOC（竖排刻度条，悬停展开全部提问、点击跳转）在**任何对话里常驻显示**。原生实现只在提问数达到阈值的长对话才渲染，且挂载时机不稳定（同一长对话刷新后滚动也未必出现）；短对话则完全不渲染。脚本自建一个外观与原生一致的 TOC 补齐缺口，原生挂载后自动让位、卸载后自动接管。
- **原生实现结构**（逆向，2026-08）

  | 部件 | 结构 |
  | --- | --- |
  | 悬浮容器 | `div.fixed.inset-e-4.top-1/2.z-20`（右缘居中 fixed） |
  | 刻度条 | 每条用户提问一个 2×18px 圆角刻度 `button[data-toc-item-index]`，当前提问带 `data-toc-active` |
  | 悬停面板 | `div.popover`（圆角卡片 + 阴影），列出全部提问文本，单行截断，当前项高亮 |
  | 数据源 | 线程骨架 `div[class*="convSearchResultHighlightRoot"]` 下的 `[data-turn-id-container]` 占位，**每个 turn 一个、虚拟化时也常驻**；用户提问在奇数索引（首位的 `client-created-root` 是不挂载内容的幻影容器），提问文本取自已挂载的 `section[data-turn="user"]` |

- **脚本要点**
  - 刻度/列表点击平滑跳转：长距离直接 `scrollTop`（`behavior:'smooth'` 会被 ChatGPT 的滚动管理立即取消），短距离 rAF 补间；跳转后 2 秒内多次重申目标位置，对抗应用把滚动位置拉回旧锚点的行为，用户一有滚轮/触摸/按键输入立即放弃。
  - 虚拟化长对话里未挂载的提问先以 "Prompt N" 兜底，section 挂载后自动回填真实文本。
  - 高亮同步在滚动时只做一次子节点遍历（rAF 节流），不与滚动加速脚本抢主线程。
  - 样式全部走 ChatGPT 主题变量（`--text-primary` / `--text-tertiary` / `--main-surface-primary`），深浅色主题自动跟随。


### Token 生成速度 [chatgpt-token-speed.user.js](./chatgpt-token-speed.user.js)

- **功能描述**：拦截会话 API 响应流，计算并显示 token 生成速度；token 数使用网页内置的 o200k Tiktoken 精确计算，加载失败时退回字符估算。

<img width="1492" height="508" alt="PixPin_2026-09-21_17-51-48" src="https://github.com/user-attachments/assets/6a9b7dcb-5181-4955-8e06-247a105a4b9f" />


### 默认模型 / 推理等级 [chatgpt-model-selection.user.js](./chatgpt-model-selection.user.js)

- **功能描述**：适配 ChatGPT 新版推理滑块选择器（`model_picker_version: 2`），解决服务端策略未指定推理等级时新对话默认回落 `Instant` 的问题：
  - 仅作用于 **Chat 模式**（不影响 Work 模式的 `/backend-api/tpp/models/`），也不改写 `/backend-api/f/conversation` 请求体；
  - 仅在 `/backend-api/models` 下发的 `workspace_model_policy.selection.thinking_effort == null` 时介入，注入所选 preset 并同步新对话的 `/backend-api/conversation/init`，默认保持网页端默认模型、默认推理档位为 `High`（若当前账号或版本无 `High`，自动降级到更低档中可用的最高推理等级）；
  - 保留单次对话手动拖动原生滑块临时切换模型/档位的能力；油猴菜单设置弹窗直接使用 ChatGPT 内置 CSS token 构建，自动适配深浅色模式并按当前账号下发动态加载所有可用模型与推理等级。

### Microsoft 365 Copilot 默认模型 [m365-copilot.user.js](./m365-copilot.user.js)

- **功能描述**：在 `copilot.com` 和 `copilot.cloud.microsoft` 中自动将模型选择器设为 **GPT-6.2 Sol**（`Gpt_62_Sol_Reasoning`）；通过直接写入页面内置 Rspack/Zustand 模型选择 store 的 `currentModel`，并在 SignalR WebSocket 发送层改写 `tone` 字段兜底；当前账号不可用 `GPT-6.2 Sol` 时自动回退到 `Reasoning`（深度思考）。

### 会话预热（已删除，2026-12）

- **状态**：**脚本已从本仓库删除**（原文件 `chatgpt-warm-conversation.user.js`，可回溯于 git 历史）。保留本节仅为存档，避免以后重新实现同样的预取逻辑踩同一个坑。
- **原功能**：直接打开 `/c/<id>` 或悬停侧边栏会话时，预取 `GET /backend-api/conversations/<id>?num_turns=10&include_has_versions=true`，命中后把 20s 内的缓存响应直接回给应用，省掉打开会话时的空气泡等待。另有一段 `content-visibility: auto`，让屏外 turn 跳过布局与绘制。
- **废弃原因**：脚本在 `@run-at document-start` 覆盖 `window.fetch`，并从应用自身请求中取 `authorization` / `chatgpt-account-id` / `oai-*` 头重放预取；鼠标扫过侧边栏就会对每个会话发一次带 bearer token 的完整会话拉取（实测扫过 6 个链接 = 6 个 `/backend-api/conversations/*` 请求）。这种批量、无真实交互前置的鉴权请求会压低会话的 bot score，触发 Cloudflare 反复弹出「验证您是人类」——点确认后不久再弹，形成死循环；关闭用户脚本后即恢复正常。
- **仍可保留的部分**：`content-visibility` 那几行本身无害且有效，如需可自行提取使用（原本建议并入的长对话滚动加速 [chatgpt-scroll-booster.user.js](./chatgpt-scroll-booster.user.js) 亦已废弃）。

## 版权说明

当前仓库仅为原脚本的体验优化版本，所有脚本的版权归原作者所有。本仓库提供的脚本基于公开的原始脚本进行体验改进。
