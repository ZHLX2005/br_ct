# dom_comment_picker.js 优化设计（思考稿，未实施）

> 任务来源：kv 队列 #1（2026-11-12）。本稿只做设计与取舍分析，不动代码。
> 覆盖三项需求：① 精细选区（父级/子级/兄弟级微调）② 多元素批量评论与统一提交 ③ CSS 样式获取 + 多元素间距计算。
>
> **第 2 轮补充（验收反馈「设计原型给我」）**：P0 原型已按本稿实现并实测通过 →
> `funcs/元素dom/dom_comment_picker_proto.js`（与正式版并存，独立实例键 `__domCommentPickerProtoInstance`，
> popup 自动扫描可直接注入执行）。真实 Chrome（CDP）端到端冒烟全绿：
> 拾取/微调（父级、子级 chips 预览+选中、兄弟切换、面包屑跳转、Alt+方向、顶层保护）、
> 清单（浮层加入、⇧快速加入、去重、面板实时行、内联编辑草稿暂存、定位闪烁、删除重排）、
> 间距（相邻批量、点选两行、几何值与布局吻合）、批量提交（聚合提示词：标题计数/页面信息仅一次/元素编号块/
> 关系段/任务段，提交后清空收 dock）、Esc 整体清理。
> 测试中发现并已修复：`_renderPanel` rows 重复 `.join()`、面板开着时 `_addEntry` 不重渲染、
> 合成 `.click()`（坐标 0,0）被拾取 handler 误劫持（补 `e.target` 工具元素守卫）。
> `navigator.clipboard` 在 opaque origin 下为 undefined 的场景走 textarea 兜底，路径已覆盖。
>
> **第 3 轮（验收反馈落地，2026-11-12）**：① 微调单键 w/a/s/d（w 父 / s 子 / a 上兄 / d 下兄），
> 输入焦点在文本框时不劫持打字，Alt+方向保留同效；② 浮层 380→560px 改双栏：评论控件居左，
> CSS 选择器 + 计算样式居右常驻（替代原折叠 details）；③「清单」全量更名「批量」，加「＋ 加入批量评论」
> 按钮与首次加入引导话术（说清「继续选 → 点右下角批量统一提交」流程）；④ 批量面板行间自动显示
> 相邻元素紧凑距离（↕ 垂直 / ↔ 水平 / 左差），「全部相邻间距」按钮删除（自动覆盖），保留
> 「间距详情：点选两行」看完整对齐差。
>
> **第 4 轮（验收反馈落地，2026-11-12）**：多区域同时选中——① 浮层 560→640px 改三栏：
> 左侧「选中区域」侧边栏（N 项列表、点击切回该区域继续评论并预填其已存评价/评论、
> 相邻区域距离就地显示 `↕ 44.7 ↔ 交叠`、底部「＋ 添加区域」）；② 「＋ 添加区域」最小化浮层
> 进入连选态（顶部提示条，单击元素即加入批量并对它重开浮层，Esc 返回评论）；
> ③ 所有已选区域在页面上持久高亮（绝对定位盒 + 编号角标，低于 hover/锁定层，resize 重定位，
> 元素失效自动移除），新旧区域同屏显示；④ 浮层对已在批量中的元素自动进入「编辑模式」
> （载入已存 verdict/comment）。CDP 回归全绿（侧栏切换/预填/连选/距离行/区域盒同屏/
> Esc 两段语义：连选→返回浮层→关浮层→退出）。
>
> **第 5 轮（验收反馈落地，2026-11-12）**：① 首个区域免加入——打开浮层的元素自动记为一个区域
> （侧栏/编号盒/高亮即刻生效），浮层内编辑**实时同步**进条目（verdict 切换、textarea input 即写），
> Esc 关闭时空内容自动区域视为放弃（不污染批量）、有内容保留；「＋ 加入批量评论」更名
> 「✓ 完成，选下一个」（编辑已实时保存，按钮只负责关闭续选）；② 添加区域单键 **N**（键位提示行同步）；
> ③ 距离标尺可视化——相邻区域（Map 顺序）逐对在页面上画彩色线：**绿=垂直间距、蓝=水平间距**，
> 线中点带数值标签；重叠不画线（侧栏/面板文字已表达），gap=0 不画；标尺层与区域盒同触发重画、
> 复用同一批 rect（零额外读取）；④ 性能分析与两处修复见新增 §7。CDP 回归全绿（自动区域/实时同步/
> Esc 放弃与保留双路径/N 连选/绿线 44.7px/蓝线 20px/侧栏 ✕/单提交与批量提交/完整清理）。
>
> **第 6 轮（验收反馈落地，2026-11-12）**：评论浮层与批量面板支持**标题栏拖动**（「影响视觉」反馈）——
> `_beginDrag` 统一实现：按住头部移动、`left/top` 纯样式写不读（无布局抖动）、视口内钳位
> （left≥4/top≥4/右边留 80/下边留 40）、标题栏内按钮（×/—）不受影响照常可点；
> 浮层拖动手柄为标题行（cursor: move），面板手柄经事件委托挂在面板元素上（innerHTML 重建不影响），
> 面板行按钮/交互拖后照常。CDP 回归全绿（浮层 +120/+80 精确位移、面板 -200/+60、拖后提交链、Esc 链）。
>
> **第 7 轮（验收反馈落地，2026-11-12）**：修复「多选只复制到一个元素提示词」——根因：浮层主按钮
> 固定走单元素路径，聚合入口只在批量面板里可达性不足。改为：**主按钮按批量状态动态切换**——
> ≥2 区域时变「构建批量提示词并复制（N 个元素）」走聚合路径（复制全部 + batchId 逐条入库 +
> 清空 + 关面板），编辑实时同步保证当前输入包含在聚合内；N=1 保持单元素路径。
> 新增「仅复制当前元素的提示词」次按钮（仅 N≥2 显示）保留单元素能力。
> 入库逻辑抽 `_saveBatchRecords` 供浮层聚合与面板提交共用。CDP 回归全绿
> （3 元素聚合含全部 3 条评论+关系段、标签动态切换、次按钮单复制互不串、清空/清理）。

> **第 9 轮（UI 优化，2026-11-13）**：单文件内新增 `UI_CSS` 样式表（16 条规则，注入根容器的
> `<style>`，随根容器一起销毁）——inline 样式无法表达的交互态集中到一处：按钮 hover/active 分层
> （浅色按钮浅灰、深色按钮 `dcp-dark` 保持深色、评价按钮 `dcp-verdict` 仅未选中态 hover）、
> 键位提示改 kbd 键帽样式（`W 父 · S 子 · A 上兄 · D 下兄 · N 添加区域`）、输入焦点环、
> 面板/侧栏行 hover、细滚动条、浮层与面板出现动效（`dcp-pop`）。布局微调：侧栏列 118→132px
> 且有 id 时显示 `#btn1` 短标签（窄列可读）、侧栏与评论列之间加细分隔线。
> 过程中修掉 3 个真 bug：① 样式表选择器写成 `#dcp-proto-root` 而根容器 id 是 `__dcp-proto-root`
> → **整块 UI 样式未生效**；② `_renderEditForm` 里误用 `entry.verdict`（应为 `edit`）→ 编辑表单
> 渲染抛错、面板保留旧 HTML；③ 五角色版方法名 `destroy()` 与停止协议的 `cleanup()` 不一致 →
> popup 远程停止与重复注入守卫会抛错（已改名对齐）。
> CDP 回归全绿（含编辑表单渲染、远程停止、重复注入）。

> **第 10 轮（OO 分层 + 表驱动，2026-11-13）**：按用户定义的五角色职责重排代码组织——
> Application（纯编排）/ Picker（独立生命周期主动对象）/ Snapshot（Object.freeze 值对象）/
> BatchStore（聚合根）/ View 基类族（Toast/Overlay/RegionBox/Rulers/Dialog/Dock/Panel，
> 统一 mount→build/update(data)→unmount）。两项结构性改进：
> ① **动作表替代长 switch**——浮层与面板的 `switch(btn.dataset.act)` 长分发改为
> `dialogActionTable` / `panelActionTable` 查表（data-act 名 → Application 意图方法），
> 视图委托只做「查表 + 调用」，新增交互 = 动作表加一行；
> ② **视图数据构建下沉纯函数**——`_dialogData/_panelData/_sidebarData` 的拼装逻辑抽为
> `buildDialogData / buildPanelData / buildSidebarData`（纯函数，输入条目数组输出视图数据），
> Application 只留薄适配器（维护面包屑链、喂 store 条目）。
> Application 同步新增意图方法（jumpToCrumb/setVerdict/finishRegion/togglePairMode/…），
> 每个动作一个方法、可单独测试。CDP 回归全绿（拾取/微调/chips/crumb/自动区域/Esc 双路径/
> ⇧去重/区域盒/标尺/侧栏距离/面板编辑草稿/点选间距 1-3/拖动/单元素与聚合提交/停止协议/重复注入）。

> **第 11 轮（合并回填，2026-11-15）**：原型正式合并回 `funcs/元素dom/dom_comment_picker.js`——
> 608 行旧版（两态单元素）整体替换为五角色架构全能力版（2366 行，单文件五角色 OO，无构建链）。
> 合并即身份替换：实例键 `__domCommentPickerInstance`、注册键 `元素dom/dom_comment_picker.js`、
> 日志前缀 `[DomCommentPicker]`、类名 `window.DomCommentPicker` 全部对齐生产约定
> （popup 远程停止 / 重复注入守卫 / 快捷键链路无感知切换）。
> 原型文件 `dom_comment_picker_proto.js` 已删除（合并后冗余，避免 popup 列表双条目）。
> `shared/domComments/domCommentsPrompt.js` 同步说明补充：picker 内联副本现含聚合提示词构建。
> CDP 全量回归在生产文件路径上复测全绿（生产身份/全功能/停止协议/重复注入）。

---

## 7. 原型性能分析（第 5 轮「整个脚本会有性能问题吗」）

| 位置 | 行为 | 频率 | 成本评估 | 处理 |
| --- | --- | --- | --- | --- |
| mousemove 拾取 | elementFromPoint + getBoundingClientRect（读）+ overlay/tooltip 样式（写） | 每个鼠标事件（高刷鼠标可达 120Hz+） | **读→写交错**：写样式使布局失效，下一次读强制同步布局 → 逐事件 reflow 风险，复杂页面可感知掉帧 | **全脚本唯一实质热点**（从正式版继承的模式）。已修：rAF 节流，一帧至多一次几何更新 |
| 区域盒定位 `_syncRegionBoxes` | N 次 rect 读 + N 次样式写 | 状态变化时（加入/删除/切换/resize） | 若逐盒读写交错 → N 次强制布局 | 已修：**读阶段**一次收集全部 rect，**写阶段**统一应用 |
| 间距标尺 `_syncRulers` | 画线 + 标签 | 与区域盒同触发 | **复用同一批 rect，零额外读取**；纯 DOM 追加 | 设计上零读 |
| 侧栏/面板距离行 | 相邻对 rect 读 | 每次渲染 | 全部读集中在 innerHTML 单次写之前 | 读阶段集中，无抖动 |
| 计算样式 `_collectStyles` | getComputedStyle + ~40 属性读 | 每次锁定/微调（一次性） | ~0.1ms | 可忽略 |
| 选择器生成 | 纯字符串/树遍历 | 每次快照 | µs 级 | 可忽略 |
| 高亮层 CSS transition | `transition: all 0.12s` | 每次位置变化 | 过渡动画走合成/绘制，不触发布局 | 视觉需要保留；极端低端机可改 transform 方案 |
| 常驻监听 | document capture 三监听 | 拾取期常驻 | 每事件一次函数调用 | 正常成本 |
| 内存 | selections Map 持元素强引用；区域盒/标尺 DOM 随批量增长 | 会话期 | N 通常 <10，节点数常数级 | cleanup 全量释放 |

**结论：唯一的实质性能问题（mousemove 逐事件读写交错导致的强制同步布局风险）已用 rAF 节流消除；
区域盒定位改为读写分批。其余全部是事件驱动的一次性 µs–ms 级计算，且多区域/标尺特性刻意不做
任何滚动/鼠标持续联动（遵守 §3.4 规矩：只在状态变化时重画）。整体在复杂页面上预期无可感知负担。**

---

## 0. 现状梳理（设计的出发点）

### 0.1 现有架构

```
funcs/元素dom/dom_comment_picker.js   注入式 func 脚本（executeScript，无模块能力，单文件自包含）
  ├─ 单实例 DomCommentPicker：state = picking | dialog
  ├─ 拾取态：mousemove(elementFromPoint) → overlay 高亮 + tooltip
  ├─ 点击 → _snapshotElement()：{time,url,title,tag,selectors×4,html(截断2500)}
  ├─ 评论浮层：点赞/点踩 + 4 个快捷模板 + textarea
  └─ 提交 → _buildPrompt() 复制剪贴板 + domComment.add 入库（二轨并行，入库失败不影响剪贴板）
backgroudtask/dom_comments/index.js   后台消息层（add/list/clear/openPanel）→ 统一走 store，任何上下文不碰 chrome.storage
shared/domComments/domCommentsPrompt.js  提示词构建的唯一源（ES module），picker 内联一份保持同步（注入脚本不能 import）
dom_comments/index.html + comments.js  评论历史页
```

### 0.2 设计必须遵守的既有约束

| 约束 | 对本设计的影响 |
| --- | --- |
| executeScript 注入、单文件自包含、无法 import 模块 | 所有新功能（含批量构建、样式快照）只能在单文件内实现；shared 模块同步双份的模式延续 |
| 「无常驻面板」哲学（overlay + tooltip + 按需浮层） | 批量清单 UI 必须按需出现、随用随走，不能一启动就铺面板 |
| 黑白灰主题（THEME 常量，选中态黑底白字不用色块） | 新 UI 全部沿用 THEME |
| elementFromPoint 单点排除工具自身（overlay/tooltip/dialog） | 引入更多工具 UI 后必须升级为**容器级排除**（详见 §1.4） |
| 608 行已接近单文件上限 | 注入模型优先于「200-400 行拆文件」规范（拆了就注入不了），但要有意识控制增长，见 §6 |

---

## 1. 需求一：精细选区（父级 / 子级 / 兄弟级微调）

### 1.1 交互方案对比

| 方案 | 描述 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| A. 微调内嵌评论浮层 | 浮层头部的定位行升级为「面包屑 + 微调按钮组」，微调时浮层不关、页面高亮实时移动 | 不打断现有单击→评论主流程；零新增模式；注意力集中（高亮在页面、控件在浮层） | 浮层 380px 内多一块内容 | **推荐** |
| B. 独立微调条（锁定后先微调、确认后再评论） | 点击后先出微调条，按「评论此元素」才开浮层 | 微调动线更顺 | 给所有用户（含不需要微调的多数场景）增加一步；改变现有习惯 | 不推荐做默认，可作 P1 的「微调模式」开关 |
| C. 纯键盘/修饰键（Alt+↑ 父级等） | 无 UI，快捷键驱动 | 快 | 不可发现、不可记忆 | 只做加速键附加，不独立成方案 |

**推荐：方案 A + C 的加速键。** 现有「单击 → 直接弹评论」路径保持不变，微调能力内嵌在浮层头部，需要的人用，不需要的人无感。

### 1.2 浮层头部改造（方案 A 细化）

现状头部只有 `tagShort` + 一行 css 短名。改为：

```
评论元素 <button.btn-primary>                        ×
──────────────────────────────────────────────
面包屑: body ▸ main ▸ div.card ▸ ul ▸ li.item(3/8)   ← 每级可点击直接跳转
[↑ 父级] [▾ 子级 N] [◀ 兄] [兄 ▶]                     ← 微调按钮组
[css 短名（随微调实时刷新）]
```

- **面包屑**：从 body 到当前元素的祖先链，每级显示 `<tag.短class>`，hover 显示完整 css 选择器，点击跳转（重算快照 + 高亮移动）。链深 >5 级时中间折叠为 `…`，hover `…` 弹出完整层级列表。
- **`(3/8)`**：当前元素在兄弟中的序位，点面包屑末级同级跳转的落点提示。
- **子级按钮**：`▾ 子级 N` 显示子元素个数，点击展开 **chip 条**（浮层内横向滚动的一行小 chip）：每个 chip 是子元素的短名 `<div.col>` `<img>` `<span>`；**hover chip → 页面上用预览高亮（虚线框）实时指示该子级；点击 chip → 确认选择**。子级超过 ~15 个时 chip 条内部滚动即可，不翻页。
- **兄弟按钮**：◀/▶ 移到上/下一个元素兄弟；同时也可展开兄弟 chip 条（同子级交互）。
- **微调后的连锁刷新**：`selSnapshot = _snapshotElement(selEl)` 重算 → 浮层头部 tag/面包屑/css 短名刷新 → 页面 overlay 移动。浮层**不关闭**，已填的评论、点赞/点踩状态保留（它们针对的是"我在评论的那个位置"，微调是修正定位）。
- **键盘加速键**（浮层聚焦时生效）：`Alt+↑/↓` 父级/子级 chip 条，`Alt+←/→` 兄弟切换，`Esc` 第一层退预览/关 chip 条，第二层关浮层（现状 ESC 语义顺延）。

### 1.3 状态模型改动

现状 `picked` 是一次性快照（锁定即定格）。微调要求「live 引用 + 可刷新快照」分离：

```js
this.selEl = null;        // 当前锁定元素（live 引用，微调时被替换）
this.previewEl = null;    // chip hover 预览元素（虚线高亮目标）
this.selSnapshot = null;  // = _snapshotElement(this.selEl)，导航时重算
```

提交时 `record = { ...this.selSnapshot, verdict, comment }`，与现状字段完全兼容，**入库 schema 不需要动**。

### 1.4 关键技术守卫（不做必翻车）

1. **工具自身 DOM 必须容器化排除**。微调 UI、预览高亮层、批量 dock（§2）都会 append 到 body，现有排除逻辑是三个单点比较（`el === this.overlay || el === this.tooltip`），扩容后必然漏。改造：所有工具 UI 挂到唯一根容器 `__dcpRoot`，拾取/微调判断一律 `__dcpRoot.contains(el)` 则忽略。这是本需求的**前置重构**，顺带修复了未来加任何 UI 都要改排除逻辑的问题。
2. **父级导航的边界**：到 `body` 为止不再向上（html 无评审意义）；从 body 直接子级向上时跳过 `__dcpRoot` 本身。
3. **文本节点跳过**：children/兄弟导航只处理 element node（`nodeType === 1`）。
4. **隐藏/零尺寸元素**：chip 条里 `display:none` 的子级灰显并标注；被选中时高亮框给最小 4×4 尺寸 + 中心点标记，否则 overlay 宽高为 0 完全不可见。
5. **选择器/快照一致性**：微调后 4 种选择器（css/jsPath/xpath/fullXPath）全部基于新元素重算——现有 `_generateSelectors` 是纯函数，直接复用，无额外成本。

### 1.5 明确不做 / 降级的边界（如实标注）

- **iframe 内部元素**：`document.elementFromPoint` 不跨 iframe，点到 iframe 上拿到的是 `<iframe>` 元素本身；父级导航也停在外层文档。跨 iframe 拾取需要遍历 `contentDocument` + 向每个 frame 注入拾取器（消息中转、坐标换算），复杂度高，列为 P2。
- **Shadow DOM**：`elementFromPoint` 遇 shadow 内部元素会 retarget 成 host。可在 hover 时递归 `el.shadowRoot?.elementFromPoint()` 穿透（**open** shadow root 才拿得到，closed root 无解），列为 P1/P2 可选，不进本设计核心。

---

## 2. 需求二：多元素批量评论与统一提交

### 2.1 问题定义

现状一元素一提交：评 5 个元素 = 5 次复制 + 5 条记录，每条都重复「页面信息 + 任务说明」，交给 AI 后上下文冗余且元素之间没有关联（比如"这两个按钮间距不一致"这种跨元素评论无从表达）。目标：**逐个选取、逐个写评语、一次性聚合提交**。

### 2.2 UI/UX 方案（本节即任务要求的"先给出方案"）

**入口设计——与现状单击流兼容的双轨**：

| 操作 | 行为 |
| --- | --- |
| 单击元素（现状不变） | 弹评论浮层 |
| 浮层点「构建提示词并复制」 | 单元素快路径，原样保留 |
| 浮层点「加入清单」 | 当前元素（含已填的评价/评论）存入清单，浮层关闭，**回到拾取态继续选下一个** |
| ⇧ + 单击（P1 加速） | 不弹层，直接以空评语加入清单 |
| Esc | 退出拾取（现状不变）；清单非空时 toast 提示「清单还有 N 项，未提交将丢弃」 |

**清单 dock（收起态）**：右下角小圆片 `清单 · 3`。遵守「无常驻面板」哲学：**≥1 条时才出现**，提交或清空后消失；圆片可拖离默认位置（P1）。

**批量面板（展开态）**：420px 宽、右下角、可折叠回 dock：

```
┌ 批量评论 · 3 个元素 ──────────────── [— 折叠] ─┐
│ [样式对照] [间距计算]        ← ≥2 元素时出现的工具行 │
│ ──────────────────────────────────────────  │
│ ① <button.btn-primary>  👍  "这个主按钮…  "     │
│    [编辑] [定位] [删除]                          │
│ ② <div.card>            —   "卡片阴影太重…"      │
│    [编辑] [定位] [删除]                          │
│ ③ <input.search>        👎  (未写评语)          │
│    [编辑] [定位] [删除]                          │
│ ──────────────────────────────────────────  │
│ [一键构建提示词并复制]  [清空]                    │
└──────────────────────────────────────────────┘
```

- **行内「编辑」**：展开迷你表单（复用 verdict 双按钮 + 快捷模板 chips + textarea），改完即存回 entry。
- **「定位」**：`scrollIntoView` + 高亮闪两下——跨屏选的元素靠它找回视觉上下文；顺带做失效检测（元素已不在 DOM → 行标灰「已失效」，详见 §2.4）。
- **拖拽排序**（P1）：面板顺序 = 提示词编号顺序。
- **样式对照 / 间距计算**：挂接需求三的能力（面板内点击两行 → 文本/可视化输出），本节只定交互入口。

### 2.3 聚合提示词结构（去冗余的核心）

```
## DOM 元素批量评论（AI 编程辅助，共 N 个元素）
### 1. 页面信息（共享，只出现一次）
- 页面 URL / 标题
### 2. 元素列表
#### 元素 1/N: <button.btn-primary>
- 定位（4 种选择器，与单元素格式一致）
- HTML（```html 截断，批量模式默认收紧到 1500 字符）
- 评价 / 评论
#### 元素 2/N: …
### 3. 元素间关系（N ≥ 2 时自动追加）
- 间距/对齐（几何计算结果，见 §3.3）
- 嵌套关系（A 是 B 的祖先时标注，避免 AI 重复定位）
### 4. 任务
- 以上元素来自同一页面，请按编号逐个定位并处理
- （用户在面板填写的整体说明，可选）
```

冗余治理两招：
1. **共享段只出现一次**（页面信息、任务说明）——直接消灭现在 N 条记录的重复头。
2. **HTML 嵌套去重**（P1）：若元素 B 在元素 A 的 HTML 范围内，B 条目不再贴 HTML，标注「含于元素 A 的 HTML」。批量贴 HTML 是提示词膨胀的最大来源。

实现落点：`_buildBatchPrompt(entries)` 新函数；与单元素版一样在 `shared/domComments/domCommentsPrompt.js` 增加同构实现（`buildDomBatchPrompt`），维持双份同步。

### 2.4 数据结构与失效处理（Map 方案）

按任务建议采用 Map 作主存储，WeakMap 做去重索引：

```js
this.selections = new Map();   // uid → entry，Map 保持插入序 = 面板/提示词顺序
this.elUid = new WeakMap();    // el → uid，重复拾取同一元素 → 命中已有 entry（更新而非新增条目）

// entry 结构
{
  uid,           // 会话内自增 id（面板行 key、按钮寻址）
  el,            // live 引用：定位闪烁、失效检测、chip 联动都要用
  snapshot: { time, url, title, tag, selectors, html, styles, rect },  // styles/rect 来自 §3
  verdict,       // '' | like | dislike
  comment,
}
```

- **为什么不只用 WeakMap 当主存储**：WeakMap 不可遍历，面板列表、有序提交都需要遍历；为什么不只用数组：按 uid 删改要线性查找，Map 语义就是「id → 条目」。主 Map + WeakMap 索引的组合是两者的自然分工。
- **失效检测**：提交时逐 entry 检查 `el.isConnected`；断链的条目仍用拾取时的快照提交（快照本来就是为了防页面变动），面板标「已失效」让用户知情。不做自动重定位（选择器反查可能命中错元素，宁可明示失效）。

### 2.5 入库与历史页（向后兼容）

- 一次批量提交 = **每个元素仍存一条 record**（历史页逐条可见，旧浏览逻辑零改动），新增三个可空字段：`batchId`（同次提交共享 uuid）、`batchIndex`、`batchTotal`。
- 旧记录无这些字段 → 历史页按「无 batchId = 旧单条」渲染；P1 再给历史页加 batchId 聚合分组视图。
- `domComment.add` 消息接口不变（逐条发；条数一般 <10，消息开销可忽略，不值得为此新增批量 action）。

---

## 3. 需求三：CSS 样式获取 + 多元素间距计算

### 3.1 能拿到什么、拿不到什么（先把边界说死）

| 能力 | 可行性 | 说明 |
| --- | --- | --- |
| 计算样式（最终生效值） | ✅ `getComputedStyle(el)` | 注入脚本上下文直接可用，**不需要 devtools**，不需要任何额外权限 |
| 级联来源（哪条规则/哪个文件哪一行设置的） | ❌ 页面 JS 拿不到 | 需要 CDP `CSS.getMatchedStylesForNode` + `debugger` 权限 + attach，会挂"正在调试此浏览器"横幅且有权限成本；本工具**明确不做**，除非将来真有"定位样式源码行"的需求 |

设计口径：工具输出的是「这个元素**现在是**什么样」，不是「谁把它改成这样」。这个边界要在 UI 上如实呈现（标题叫「计算样式」而非「样式规则」）。

### 3.2 样式快照：精选子集，不做全量序列化

`getComputedStyle` 返回 ~400 个属性；全量字符串化又大又慢，还污染提示词。**只读精选子集（~40 属性，面向 UI/UX 评审场景）**：

| 分组 | 属性 |
| --- | --- |
| 盒模型 | display, position, width, height, margin×4, padding×4, border(width/style/color)×4 |
| 排版 | font-family, font-size, font-weight, line-height, color, text-align, letter-spacing |
| 视觉 | background-color, background-image, border-radius, box-shadow, opacity |
| 布局系统 | flex-direction, gap, justify-content, align-items, grid-template-columns, z-index, overflow, cursor, pointer-events |

- **成本**：一次 `getComputedStyle` + ~40 次属性读 ≈ 0.1ms 量级，每次拾取只算一次（锁定时进 `snapshot.styles`），hover 移动阶段**不算**（hover 只做几何，现状已有 rect）。
- 展示形态：浮层折叠区「样式」；批量面板「样式对照」= ≥2 元素时对精选子集逐项 diff，**只展示不同的项**（`font-size: 14px vs 16px`）——UI/UX 评审的高价值低成本功能。

### 3.3 间距计算：纯几何方案（最省性能路径）

**为什么不能用样式推间距**（先排除错误路线）：margin 折叠、flex/grid 的 `gap`、绝对定位、transform 位移、滚动容器裁剪……从 margin/padding 推不出真实视觉间距。**视觉间距的唯一真相是几何**，所以直接取盒子：

```js
// A、B 两元素的间距（同一帧内连续读，中间不插任何 DOM 写入）
const a = elA.getBoundingClientRect();
const b = elB.getBoundingClientRect();

// 垂直关系
if (a.bottom <= b.top)        gapV = b.top - a.bottom;        // A 在上，垂直间距
else if (b.bottom <= a.top)   gapV = a.top - b.bottom;        // B 在上
else                          gapV = null;                     // 垂直方向重叠 → 报告重叠高度，间距不适用
// 水平关系同理

// 对齐差（评审高频）
leftDiff  = |a.left - b.left|      // 左对齐差
rightDiff = |a.right - b.right|    // 右对齐差
centerDiff = |(a.left+a.width/2) - (b.left+b.width/2)|  // 中心线差
// 尺寸差：宽差、高差
```

输出形态（贴进提示词 §3「元素间关系」）：

```
- 元素1 → 元素2：垂直间距 24px（元素1.bottom 640 → 元素2.top 664）；左对齐差 0px；宽度差 0px
- 元素1 与 元素3：垂直重叠 12px，间距不适用；中心线差 2px
```

`getBoundingClientRect` 返回的是 **transform 之后的视觉盒**，位移过的元素也算得准——这是样式推导路线根本做不到的。

### 3.4 性能结论（任务原话：「这个会造成性能负担吗，先思考」）

**结论：按需一次性计算，无可感知负担（µs–ms 级）；负担只会来自一种设计失误——实时逐帧联动。**

| 场景 | 成本 | 判定 |
| --- | --- | --- |
| 拾取锁定时算一次精选样式 | ~0.1ms | 零负担 |
| 面板里点「间距计算」/提交时批量算 N 元素两两（或按用户指定对）间距 | N≤10 时 <1ms；`getBoundingClientRect` 在布局干净时是**纯读，不触发 reflow** | 零负担 |
| ❌ mousemove/scroll 里持续重算 + 重绘标尺 | 每帧强制布局 + DOM 写读交错 → 强制同步布局风暴 | 唯一的真坑，规避如下 |

规避实时联动的四条规矩（做可视化标尺时必须遵守）：
1. **读写分离**：同一帧先批量读完所有 rect，再统一写 overlay 样式（防 layout thrashing——写读交错会让每次读都强制 reflow）；
2. **rAF 节流**：确实要实时预览时，一帧至多重算一次；
3. **滚动冻结**：scroll 期间冻结标尺，`scrollend` 再重算；
4. **不引入重型 API**：不用 IntersectionObserver（异步可见性通知器，不是一次性几何工具）、不用 Range 测量（那是文本节点级的需求）、不 attach CDP（杀鸡用牛刀还带调试横幅）。

### 3.5 可视化（P1，遵循上面四条规矩）

两元素间画垂直/水平虚线 + `24px` 标签（两个 overlay div，一次性绘制、随面板关闭移除）。做成「面板里点选两行 → 出标尺」，不做 hover 实时联动。

---

## 4. 分期建议

| 期 | 内容 | 理由 |
| --- | --- | --- |
| **P0** | ① `__dcpRoot` 容器化排除重构 → ② 微调条（父/子/兄 + 面包屑，内嵌浮层）③ 清单 Map + dock + 批量面板（编辑/删除/定位/一键复制）④ `_buildBatchPrompt`（含共享段去重）+ shared 同步 ⑤ 精选样式子集进快照 ⑥ 间距计算文本输出进提示词 ⑦ 入库 batchId 字段 | 三项需求的核心闭环；①是②的前置 |
| **P1** | 子级/兄弟 chip 的页面预览高亮（第二 overlay 虚线）、HTML 嵌套去重、拖拽排序、样式 diff 展示、间距标尺可视化、⇧+单击快速加入、历史页 batchId 聚合、整体说明输入框 | 体验增强，均可独立增量 |
| **P2（明确不承诺）** | 跨 iframe 拾取、shadow DOM 穿透（open root）、CDP matched rules | 成本/收益比差，如实标注边界即可 |

---

## 5. 风险与开放问题

1. **提示词双份同步负担加重**：`_buildBatchPrompt` 与 `buildDomBatchPrompt` 两处维护，漂移风险比单元素版更高。中期可讨论：注入前由 popup 读取 shared 源码文本拼接注入（消灭内联副本），这是项目级架构改动，超出本任务，先记录。
2. **批量 HTML 体积**：即使收紧到 1500 字符，10 个元素仍可能产出 ~15K 提示词。P1 的嵌套去重是主要解；P0 可在面板显示「预计提示词长度」让用户有感知。
3. **用户习惯**：方案 A 不改变单击直弹评论的现状（风险最低），但浮层头部信息密度上升，需要实现时控制视觉层级（微调按钮组默认半收起？实现时定）。
4. **元素到源码的映射不变**：三项优化都不触碰「4 种选择器 + 截断 HTML」的定位管线，入库 schema 向后兼容（batchId 等字段可空），历史页与后台层零改动。

## 6. 单文件体量与模块化拆分（最终形态：单文件五角色 OO，无构建链）

注入模型决定了运行时必须是单文件。维护方案经四轮演进：

1. 12 片顺序切割 + 文本拼接（已否——数字前缀分片/手工排序/拼接产物，维护体验差）
2. 真 ES Module + esbuild 打包（已否——试点后拍板「单文件就单文件，不要 esbuild」，工具链摩擦大于收益）
3. **最终形态：五角色 OO 架构写进单个自包含文件**（2237 行，整文件 IIFE 隔离、重复注入安全、
   无 package.json/无 node_modules/无任何构建步骤，popup 直接注入运行）

五角色职责（用户定义，本轮落地）：

1. **Application 编排者**：唯一入口；new 出所有对象并持有引用；协调生命周期与三态模式
   （picking/dialog/adding）；把 Store 数据整理成视图数据喂给 View、解释 View/Picker 上报；
   除根容器外不持有 DOM、不做业务计算（计算在纯函数层）
2. **Picker 拾取器**：有状态主动对象——监听 mousemove/click、维护 hover 目标、
   经注入的 isOwnDom 谓词排除工具 DOM；产出 onHover/onPick（含义由 Application 按模式解释）；
   生命周期 start()/stop()；不画 UI
3. **Snapshot 值对象**：纯函数 el 进 → `Object.freeze` 数据出，一次性、无方法无生命周期
4. **BatchStore 聚合根**：entries Map + elUid 去重索引 + add/remove/update/silentUpdate + emit；
   领域模型，不碰 DOM/UI/剪贴板
5. **View 基类族**：View（mount→build/update(data)→unmount 契约）→
   Toast / Overlay（hover/锁定/tooltip/预览）/ RegionBox（区域盒+角标）/ Rulers（彩色标尺）/
   Dialog（三栏浮层）/ Dock / Panel（批量面板）——不读 Store（Application 喂数据）、
   互相不可见（Application 协调）、交互经 callbacks 上报

依赖单向：**Application 知道所有人，其他人不互相知道**。文件内按角色分节
（`// === 1. Application ===` 等），导航靠分区注释与 IDE 大纲。

工程要点：
- 整文件 IIFE：重复注入无全局 const 重声明冲突（旧版顶层 const 二次注入会 SyntaxError）
- `window.main = main`（IIFE 内声明显式挂全局）：满足 func_executor 在隔离世界全局的
  `typeof main === "function"` 检测
- 回归：五角色版 CDP 全电池复测全绿（拾取/微调 w-a-s-d-n/chips/crumb/自动区域/Esc 保留与放弃/
  ⇧去重/区域盒/双色标尺/侧栏距离/面板编辑草稿/点选间距/拖动/单元素与聚合提交/Esc 链清理/
  重复注入安全）

演变记录（供回正式版时参考）：切片拼接被否（风格问题）；esbuild 被否（试点后拍板放弃）；
**五角色分层本身保留**——它解决的是「God Class 无法维护」的根因，与文件数量无关。
