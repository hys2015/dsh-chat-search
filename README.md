<div align="center">

<h1>对话内容搜索 · dsh-chat-search</h1>

<p><strong>秒搜当前对话与全部历史会话，中文与代码子串精准定位高亮</strong></p>
<p>当前会话浮条 · 跨工作区全文检索 · SQLite FTS5 Trigram · 当前屏优先定位 · CSS Highlight 零侵入高亮</p>

<p>
  <a href="https://github.com/hys2015/dsh-chat-search/releases/tag/v0.1.1"><img alt="version" src="https://img.shields.io/badge/version-0.1.1-4D6BFE?style=flat-square"></a>
  <img alt="DSH compatibility" src="https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.2-4D6BFE?style=flat-square">
  <img alt="Node requirement" src="https://img.shields.io/badge/Node-%3E%3D22.19%20(node%3Asqlite)-4D6BFE?style=flat-square">
  <img alt="zero token injection" src="https://img.shields.io/badge/Token%20%E6%B3%A8%E5%85%A5-0%20%E5%BC%80%E9%94%80-2ea043?style=flat-square">
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-green?style=flat-square"></a>
  <a href="https://github.com/hys2015/dsh-chat-search/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/hys2015/dsh-chat-search?style=flat-square&color=4D6BFE"></a>
</p>

<p>
  <a href="#快速安装">快速安装</a> ·
  <a href="#为什么选它">为什么选它</a> ·
  <a href="#双模式对比与快捷键">双模式对比与快捷键</a> ·
  <a href="#60-秒上手">60 秒上手</a> ·
  <a href="#功能详解">功能详解</a> ·
  <a href="#常见问题">常见问题</a>
</p>

</div>

长对话里想找回刚才某句结论，或者翻遍所有工作区找上周讨论过的某个报错与函数名——不用再靠人眼上下滚屏。
**对话内容搜索** 为 DeepSeek Harness 提供统一的 **「当前会话 + 全部会话」** 正文搜索能力：当前会话按 `Ctrl+F` 即开浮条原地高亮定位，全部会话按 `Ctrl+Shift+F` 跨工作区毫秒级检索，点击结果一键跳转并继续步进。

```text
① 一键唤起搜索           →   ② 双模式无缝切换           →   ③ 当前屏优先定位           →   ④ 跨会话直达步进
顶栏按钮 / Ctrl(+Shift)+F     当前会话浮条 / 全部会话弹窗     屏内有命中原地高亮不乱跳      点结果直达轮次并保留浮条
```

## 快速安装

要求：Node `>=22.19`（使用内置 `node:sqlite`，零 C++ 原生编译）与 DSH `>=0.3.0-rc.2 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`（在 DSH `0.3.0-rc.4` / `0.4.0-rc.1` 与 Host Node `v24.22.3` 实测验证）。

**方式一：图形化安装（桌面应用 / Web 设置页，推荐）**

打开 `设置 → 插件 → 添加插件`，填入固定版本（已验证 `0.1.1`）：

```text
github:hys2015/dsh-chat-search#v0.1.1
```

**方式二：命令行安装**

```sh
# 桌面端（DeepSeek Harness Desktop）
dsh plugin --profile desktop add github:hys2015/dsh-chat-search#v0.1.1

# Web 端（dsh web）
dsh plugin --profile web add github:hys2015/dsh-chat-search#v0.1.1
```

<details>
<summary>更多安装方式（跟随 main 最新版 / 本地源码开发安装）</summary>

跟随 `main` 最新提交：

```text
github:hys2015/dsh-chat-search
```

本地目录开发安装（推荐 `link:` 以便源码修改实时生效；也支持 `file:` 快照安装）：

```sh
dsh plugin --profile desktop add "link:<本仓库路径>"
# 或
dsh plugin --profile desktop add "file:<本仓库路径>"
```

发行说明与历史版本见 [Releases](https://github.com/hys2015/dsh-chat-search/releases)。

</details>

> [!TIP]
> **安装后 2 步生效**
> 1. **重载插件**：重启 DeepSeek Harness，或在「设置 → 插件」确认启用后重载（让宿主加载 `dsh.client` 与后端同源检索路由）。
> 2. **唤起搜索**：打开任意会话，点击顶栏放大镜按钮，或按 `Ctrl+F`（当前会话）/ `Ctrl+Shift+F`（全部会话）；若 **DS Bot** 弹出「需要重新批准」，在「设置 → 插件」点击批准即可。

## 为什么选它

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>当前会话 + 全部会话，一套交互打通</h3>
      <p>不需要装两套插件：<code>Ctrl+F</code> 呼出轻量浮条专攻当前对话，<code>Ctrl+Shift+F</code> 打开居中弹窗跨工作区搜全部历史，两边可随时一键切换。</p>
    </td>
    <td width="50%" valign="top">
      <h3>中文任意子串与代码驼峰同样精准</h3>
      <p>底层基于 Node 内置 <code>node:sqlite</code>：3 字符及以上走 <strong>FTS5 <code>trigram</code></strong> 索引，1–2 字符短词（如「锁」「插件」）走 <code>instr(lower(...))</code> 精确回退，不靠分词也能命中。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>当前屏优先定位 + 零侵入高亮</h3>
      <p>当前会话搜索时，如果视口内已有命中会优先原地高亮而不打乱阅读位置；使用原生 CSS Custom Highlight API（<code>CSS.highlights</code>）绘制高亮，不修改 React 管理的 DOM。</p>
    </td>
    <td width="50%" valign="top">
      <h3>自动避让右侧抽屉，切换会话即收起</h3>
      <p>动态监听右侧面板宽度变化，浮条稳居中间对话列右上角而不被抽屉遮挡；切换会话时自动隐藏浮条并清空搜索词与高亮，避免旧结果串扰新对话。</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>历史懒加载消息同样可达</h3>
      <p>遇到尚未加载进页面的早期历史命中时，自动调用 <code>binding.session.loadThrough(seq)</code> 拉取对应轮次；折叠的思考或过程区域自动触发 <code>beforematch</code> 展开。</p>
    </td>
    <td width="50%" valign="top">
      <h3>纯本机只读派生索引，零 Token 注入</h3>
      <p>只读提取 <code>user/message</code> 与 <code>assistant/message</code> 纯文本，不改原会话日志、不发外网请求、无遥测；不注册 agent 工具，平时 <strong>0 token 开销</strong>。</p>
    </td>
  </tr>
</table>

**适合这样的你**：长对话里高频回溯结论与代码片段的开发者；跨多个项目反复排查同类问题的用户；希望同时拥有「当前对话查找」和「全局历史全文搜索」的 **DeepSeek Harness** 用户。

## 双模式对比与快捷键

### 双模式对比

| 维度 | 当前会话（`Ctrl+F` / `Cmd+F`） | 全部会话（`Ctrl+Shift+F` / `Cmd+Shift+F`） |
| --- | --- | --- |
| **触发入口** | `Ctrl+F` / `Cmd+F`、会话顶栏放大镜按钮 | `Ctrl+Shift+F` / `Cmd+Shift+F`、浮条内「全部」切换 |
| **界面形态** | 中间对话列右上角轻量浮条 + 可展开命中预览列表 | 居中跨工作区搜索弹窗，结果按会话分组 |
| **定位策略** | 当前屏优先（屏内有命中不滚动）；无可见命中时跳首条；`↑`/`↓`/点击必滚动定位 | 点击或按 `Enter` 直达对应会话与轮次，并切换为当前会话浮条方便继续步进 |
| **筛选与选项** | 角色（全 / 问 / 答）、`Aa` 区分大小写、`.*` 正则表达式 | 工作区、角色（全部 / 我的提问 / 助手回答）、时间范围（全部 / 近 7 天 / 近 30 天）、包含已归档 |
| **检索方式** | 宿主直扫当前会话（毫秒级响应） | 增量同步 SQLite FTS5 `trigram` 索引 + 1–2 字 `instr(lower(...))` 精确回退 |
| **切换会话行为** | 自动隐藏浮条、中止请求并清空搜索词与高亮 | 保持弹窗打开；由弹窗发起跨会话跳转时会保留目标关键词并在新会话续接高亮 |

### 快捷键一览

| 快捷键（Windows / Linux · macOS） | 作用 |
| --- | --- |
| `Ctrl+F` / `Cmd+F` | 打开「当前会话」搜索浮条 |
| `Ctrl+Shift+F` / `Cmd+Shift+F` | 打开「全部会话」全文搜索弹窗 |
| `Enter` / `Shift+Enter` | 当前会话：下一条 / 上一条命中；全部会话：`Enter` 跳转选中结果 |
| `↑` / `↓` | 全部会话弹窗内上下选择结果条目 |
| `Esc` | 关闭搜索浮条或弹窗（当前会话同时清除高亮） |

> [!NOTE]
> `Ctrl+F` / `Cmd+F` 会自动避让终端与代码编辑器：当焦点位于 `.xterm`、`.cm-editor` 或 `.monaco-editor` 内时，不会抢占组件自带查找。

## 60 秒上手

1. **安装并重载**：按上方 [快速安装](#快速安装) 装好插件并重启 DeepSeek Harness。
2. **当前会话查找**：打开任意会话，点顶栏放大镜或按 `Ctrl+F` 输入关键词。如果当前屏幕上已有命中，插件会原地高亮不乱跳；按 `Enter` / `Shift+Enter` 或点击 `↑` / `↓` 逐条跳转（遇到未加载历史会自动拉取）。
3. **全部会话检索**：按 `Ctrl+Shift+F`（或点浮条上的 **全部**），跨工作区检索中文子串或代码标识；可用工作区、角色、时间范围与「包含已归档」进一步缩小范围。
4. **一键跨会话直达**：在弹窗中用 `↑` / `↓` 选定结果后按 `Enter`（或直接点击），自动跳转到对应会话与目标轮次，并切回当前会话浮条方便继续步进。
5. **切换会话无串扰**：平时在左侧切到另一个会话时，上一个会话的搜索浮条、关键词和高亮会自动收起与清空，不会污染新对话视图。

## 功能详解

- **当前会话浮条**：
  - 动态计算对话列边界并监听右侧抽屉宽度变化（`ResizeObserver` / `MutationObserver`），稳居中间对话列顶栏下方、右侧抽屉左侧，不遮挡右侧面板；
  - **当前屏优先定位**：首次输入或更新结果时先检查当前视口可见区域（`getChatViewportBounds`），屏内存在命中即原地高亮不滚动，否则定位到第 1 条命中；点击 `↑` / `↓` 或预览列表条目始终滚动至目标；
  - 支持 `全` / `问` / `答` 角色切换、`Aa` 区分大小写、`.*` 正则表达式、展开命中列表预览；
  - 使用 `CSS.highlights`（`dcs-match` 与 `dcs-active`）零侵入高亮；未加载历史自动调用 `binding.session.loadThrough(seq)` 拉取；折叠区域触发 `beforematch` 展开；
  - 切换会话时自动隐藏浮条、取消未完成请求并重置搜索状态，仅在「全部会话」弹窗发起目标会话跳转时保留落点状态。
- **全部会话全文检索**：
  - 基于 Node 内置 `node:sqlite` 维护派生索引，自动增量同步 live / cold 会话；
  - 3 字符及以上使用 FTS5 `trigram` 索引加速，1–2 字符短词走 `instr(lower(...))` 精确子串回退，中文短词与代码驼峰均可命中；
  - 结果按会话分组展示，支持展开单会话全部命中、工作区/角色/时间范围（全部 / 近 7 天 / 近 30 天）/包含已归档筛选、每页 20 组分页加载更多，以及弹窗右上角手动全量重建索引。
- **精准检索范围**：仅提取并检索真实的 `user/message`（我的提问）与 `assistant/message`（助手回答）纯文本内容，不包含思考过程、工具调用与工具输出，自动排除子代理与旁路会话，降低噪声提升信噪比。
- **入口与冲突避让**：在会话顶栏提供放大镜图标入口，支持 macOS `Cmd` 与 Windows/Linux `Ctrl` 自动识别，并在终端/编辑器控件内主动让出 `Ctrl+F`。

## 数据隐私与兼容性

### 数据与隐私

- **纯本机只读索引**：所有索引与检索均在本机完成，不修改任何会话记录。派生索引存储在 `$DSH_HOME/storages/dsh-chat-search/index.sqlite`（默认 `~/.dsh/storages/dsh-chat-search/index.sqlite`），随时可删除或点弹窗右上角刷新按钮重建。
- **同源路由鉴权**：客户端仅通过同源 `POST /dsh-chat-search/{search-current,search-all,session-hits,reindex}` 与本机宿主通信，受宿主 `connection.requestRejection` 请求校验保护。
- **零后台开销**：不注册 agent 工具、不注入系统提示词、不发任何外网请求、无遥测，**0 token 开销**。

### 兼容矩阵

| 项目 | 支持范围 / 说明 |
| --- | --- |
| DSH 版本 | `>=0.3.0-rc.2 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`（在 `0.3.0-rc.4` / `0.4.0-rc.1` 实测验证） |
| Node 运行时 | `>=22.19`（内置 `node:sqlite`；已在 Host Node `v24.22.3` 实测） |
| 运行端 | DeepSeek Harness Desktop（桌面端）、`dsh web`（Web 端） |
| 安装形态 | 纯 JS Bundle，无 `postinstall` / C++ 原生编译依赖 |

### 已知限制

- **仅检索提问与回答纯文本**：暂不包含思考过程（reasoning）、工具调用参数及工具输出结果。
- **正则表达式仅限当前会话**：全部会话模式基于 SQLite FTS5 `trigram` 与精确子串回退，不支持正则语法。
- **首次全量索引耗时**：历史会话较多时首次打开全部会话搜索需要一定扫描时间，后续为增量同步。
- **高亮 API 兼容性**：若所在环境浏览器不支持 CSS Custom Highlight API（`CSS.highlights`），仍可正常定位并滚动到目标轮次，但无文字底色高亮。

## 常见问题

**为什么搜不到工具输出或思考过程里的关键词？**
插件默认只提取并索引 `user/message`（我的提问）与 `assistant/message`（助手回答）的纯文本，避免大量日志/工具输出淹没正文结果。

**为什么 1–2 个字的中文短词也能搜到？**
FTS5 `trigram` 需要至少 3 个字符建索引，插件在查询 1–2 字符短词（如「锁」「插件」）时会自动切换为 `instr(lower(...))` 精确子串回退，兼顾速度与短词召回。

**当前会话按 `Ctrl+F` 为什么没有跳到对话最顶部？**
这是刻意的「当前屏优先」策略：如果当前视口内已经能看到匹配内容，会优先原地高亮不乱跳；只有当前屏没有命中时才会跳到第 1 条。点击 `↑` / `↓` 或按 `Enter` / `Shift+Enter` 即可强制滚动跳转。

**在代码编辑器或终端里按 `Ctrl+F` 会被插件抢走吗？**
不会。当焦点位于 `.xterm`、`.cm-editor` 或 `.monaco-editor` 内时，插件会主动让出 `Ctrl+F` / `Cmd+F`，保留组件自带查找。

**搜索弹窗一直提示旧数据或索引损坏怎么处理？**
点击「全部会话」弹窗右上角的刷新按钮执行全量重建索引，或直接删除 `~/.dsh/storages/dsh-chat-search/index.sqlite`（设置了 `DSH_HOME` 时位于 `$DSH_HOME/storages/dsh-chat-search/index.sqlite`），下次搜索会自动重新生成。

**本地开发修改源码后为什么没生效？**
`dsh plugin add "file:..."` 会复制快照并可能命中缓存；本地开发调试推荐改用 `link:` 方式安装（`dsh plugin --profile desktop add "link:<本仓库路径>"`），再重启或重载插件即可。

## 开发与测试

```sh
npm test
# 等价于 node --test test/extract.test.js test/index-store.test.js test/host.test.js test/client.test.js
```

| 路径 | 内容 |
| --- | --- |
| `index.js` | 宿主半区：`/dsh-chat-search/{search-current,search-all,session-hits,reindex}` 同源路由、增量同步与实时扫描 |
| `lib/extract.js` | 纯文本提取（仅提问与回答）、路径名规范化、片段截取与匹配逻辑 |
| `lib/index-store.js` | `node:sqlite` FTS5 `trigram` 派生索引存储、增量更新与 1–2 字符精确回退查询 |
| `client.js` | 客户端半区：顶栏按钮、快捷键、动态避让右侧抽屉的浮条、全会话弹窗、当前屏优先定位与 CSS Highlight |
| `cordis.patch.yml` | DSH Bundle 补丁配置 |
| `test/` | 22 项测试：`extract.test.js`、`index-store.test.js`、`host.test.js`、`client.test.js` |

## 版本记录

- **0.1.1** 适配 DSH 0.4.0-rc.1（兼容 `sessionQuery.readSurface()` 与 0.4 工作区 `environments` 目录结构），并新增系列化插件图标 `icon.svg`。
- **0.1.0** 首个公开版本：当前会话搜索浮条（当前屏优先定位、动态避让右侧抽屉、切换会话自动隐藏与清空、`loadThrough` 历史拉取、CSS Custom Highlight 高亮）与全部会话跨工作区 SQLite FTS5 `trigram` + 短词回退检索弹窗。

## 参与贡献

如果你用起来顺手，欢迎点个 ⭐ Star；遇到问题或有改进想法，欢迎提 Issue / PR。

## 许可

MIT

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
