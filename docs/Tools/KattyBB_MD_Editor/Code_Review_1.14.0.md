# KattyBB Markdown Editor 代码质量审查报告（v1.14.0）

- 审查日期：2026-11-30
- 审查范围：`js/app.js`、`js/site-pet.js`、`js/ai.js`、`js/ai-bridge.js`、`js/ai-diff.js`、`index.html`、应用外壳样式
- 不在范围：`js/lib/*`（第三方库）、`css/themes/*`（主题资产）
- 方法：按 frontend code quality 标准做只读审查 + 浏览器实测验证；本次仅实施高置信、低风险修复，不做架构级重构

---

## 一、本次已修复（随 1.14.0 发布，均已浏览器实测）

| # | 问题 | 位置 | 修复方式 |
|---|------|------|----------|
| 1 | 渲染属性注入：代码块语言标签、mermaid 内容、图片 src/alt 未转义拼 HTML，可引号 breakout 注入属性 | app.js renderer.code / renderer.image | 新增 `escapeAttr()`（转义 `& " ' < >`）用于全部属性拼接；mermaid 围栏内容改 `escapeHtml`（mermaid 读取时解码实体，实测图表渲染不受影响） |
| 2 | AI「接受并替换」成功后 `close()` 已把 `current` 置空再读 `current.newText`，必然抛 TypeError，撤销提示永不出现 | ai-diff.js accept() | 回调参数在 close() 前取出 |
| 3 | localStorage 36 处裸读写：隐私模式/禁用 Cookie/配额满时顶层读取抛错会中断整个应用初始化（页面假死） | app.js 全文 | 新增 `storeGet/storeSet/storeRemove` 安全封装，36 处全部接入（只换函数名、参数不动） |
| 4 | 宠物隐藏后 `setInterval` 仍每 150ms 空转；document 级拖拽监听无法清理；气泡不随宠物隐藏 | site-pet.js / app.js togglePet | 新增 `pausePet/resumePet/destroyPet` 生命周期方法；隐藏时停定时器并收起气泡，显示时恢复 |
| 5 | 「复制为纯文本」把未清洗的 marked 输出直接 innerHTML，detached div 中 img onerror 仍会触发，属旁路注入点 | app.js fmtCopyPlainText | 改用 `DOMParser` inert 文档提取文本（不加载资源、不执行脚本） |
| 6 | 连续 Toast 被上一条的旧定时器提前关闭 | app.js showToast | 保存句柄，每次先 clearTimeout |
| 7 | 打印窗口被浏览器拦截时 `window.open` 返回 null，后续 document.write 抛错且无提示 | app.js printPreview | null 检查 + 双语 toast 提示 |
| 8 | AI 生成中点快捷指令/重试会先清会话 history 再被 busy 检查拦下，上下文丢失 | ai.js runPreset / retry | busy 检查前置到入口 |
| 9 | i18n 缺陷：中文界面笔记颜色按钮显示原始 key（noteOtherColor）；「接受并替换」硬编码中文；zh/en 各有重复 `empty` 键（前者死代码）；`t('delete') === ''` 无意义条件 | app.js / ai.js | 补 zh 键、按钮文案走 t()、删重复键与死条件 |
| 10 | 死代码：空的 `makePetDraggable()`、未使用的 `_petDraggable`、site-pet 未使用的 gfx 默认赋值 | app.js / site-pet.js | 删除 |

## 二、遗留问题（仅报告，建议排期）

> **修复进展（v1.15.2，2026-11-30）**：本节大部分项已修复并随 1.15.2 发布——P0 DOMPurify 兜底、笔记三端清洗、撤销登记+字节限额、写盘防抖、hljs 超时、mermaid 按需加载、围栏闭合边界、iframe 保留、PiP 监听清理、宠物触屏/一言开关、远程超时/体积、ai-bridge abort/错误码、exportWord 离屏克隆、死代码清理。新增 `tests/render-verify.html` 自动化验证 24/24 通过。
> **修复进展（v1.15.3，2026-11-30）**：P1-9 滚动 rAF 节流+标题缓存、P2-19 applyLang 空指针加固、P2-22 悬浮目录按需重建、P2-18 围栏状态机去重、P2-21 AI 历史图片降级、P2-17 移除死文件 style.css；另修预览内 [TOC] 重名 occ 与根级远程双斜杠。
> **仍遗留**：① applyLang 全量映射表化重写、全局污染/文件规模（高风险，仅报告）；② AI Key 明文 + postMessage '*'（涉及扩展协议变更，仅报告）。

### P0 — 安全（最高优先）

**正则清洗器可被绕过（XSS 根治项）** — `app.js sanitizeMdHtml`
纯正则清洗存在已知绕过：`<svg/onload=...>`（`/` 分隔符不匹配 `\s`）、无引号 `href=javascript:...`、实体编码冒号 `javascript&#58;`、svg/math 命名空间 mXSS。恶意 Markdown 一旦执行脚本，可读取 localStorage 草稿与直连 AI Key。
**建议**：本地 vendor 一份 DOMPurify 替换正则清洗，iframe 白名单迁入 DOMPurify hook。这是唯一能让笔记恢复、复制纯文本等其余 XSS 旁路全部失效的根治项。风险中等，需回归 iframe/mermaid/KaTeX/脚注渲染，建议单独提测。

### P1 — 明确缺陷

| 问题 | 位置 | 说明 |
|------|------|------|
| 格式工具栏/Tab 插入不入撤销栈 | app.js fmtAfterEdit / Tab 处理 | 程序化改 editor.value 不触发 input 也不登记 undo，违反「栈顶恒等于当前内容」不变式，Ctrl+Z 会跳步。修复需回归撤销全链路（中风险） |
| 每次按键同步全量写 localStorage | app.js input 监听 | 大文档每键一次主线程同步 I/O。建议防抖 500-1000ms + beforeunload/visibilitychange 强制 flush（中风险） |
| 笔记面板 innerHTML 恢复无清洗 | app.js 笔记恢复/保存 | contenteditable 粘贴内容原样持久化、原样注入，是跨会话持久 XSS 载体。随 DOMPurify 一并治理 |
| AI Key 明文 + postMessage '*' 广播 | ai-bridge.js | 直连 Key 明文属已披露取舍；扩展通道全文以 '*' 广播，任意 content script 可读取/伪造。需扩展协议加 challenge 握手（高风险，涉及扩展仓库） |
| mermaid 3.3MB head 同步加载 | index.html:10 | 阻塞首屏；多数文档无图表。建议按需加载（复用 loadHighlightJS 模式）或至少 defer（中风险） |
| 滚动监听无节流 | app.js initTocScroll / 同步滚动 | 每次 scroll 全量 querySelectorAll + getBoundingClientRect 强制回流，长文档掉帧。建议 rAF 节流 + 标题位置缓存（中风险） |
| hljs CDN 加载无超时兜底 | app.js loadHighlightJS / ensureHighlightForExport | 请求被黑洞时导出永久 await、50ms 无限轮询。建议 8-10s 超时按失败处理（低风险，本次未动以控制改动面） |

### P2 — 改进建议

- **css/style.css 是死文件**：全项目无引用，与 index.html 内联样式同源并存必然漂移。建议删除或反向抽回（二选一）。
- **围栏状态机复制 4 份**且闭合判断要求严格等长（更长围栏闭合时卡死）：建议抽公共函数，闭合改「同类字符且长度 ≥ 开栏」。
- **applyLang 约 240 行**靠 onclick 属性字符串定位元素且无 null 保护：建议 id/data-i18n 定位 + 映射表化。
- **全局污染与文件规模**：app.js 7000+ 行、约 60 个顶层全局；index.html 160 个内联 onclick。不建议大重构；新增代码一律 IIFE（ai.js 是好榜样）。
- **大对象常驻**：撤销栈 100 份全文快照（1MB 文档 ≈ 100MB）；AI history 含 base64 图片跨轮常驻。建议按总字节限额、旧轮图片降级占位。
- **预览全量 innerHTML 重建**：含 iframe 的文档每次防抖渲染都重载嵌入。建议渲染前摘出 iframe、渲染后按 src 回填。
- **lightbox 画中画降级小窗**的 window 监听永不清理（多次使用累积）。
- **宠物触屏无法摸摸**：touchstart preventDefault 抑制了后续 click；需改 touchend 位移判定（中风险，本次未动）。
- **宠物 30% 概率请求外部一言 API**（hitokoto）：已有 2.5s 超时与静默失败，但无开关，隐私敏感场景不可控。
- **loadRemoteMarkdown 无超时/体积上限**；存储配额失败被误报为「远程文档加载失败」。
- **ai-bridge 直连**：abort 监听完成后不移除；SSE 内 API 错误被包装成 CORS_OR_NETWORK 误导排查。
- **exportWord 在真实预览 DOM 上做替换→取 HTML→恢复**，与并发编辑竞态；建议克隆到 detached 容器。
- 其余死代码清单（originalCodeRenderer、getWordCSS/getDarkWordCSS、marked v15 不存在的 footnote/fence 钩子等）见审查底稿，删除前逐个 grep 确认。

## 三、验证记录

- `node --check` 四个改动 JS 文件全部通过
- 浏览器实测（http://127.0.0.1:8765）：宠物默认关闭且开关状态持久化正确；关于弹窗版本/日期/特性/更新要点中英双语正确；Esc 与遮罩关闭正常；「查看完整更新日志」新标签页只读打开 Release_Note.md 成功；空文档猫爪占位随语言切换；带引号 breakout 的语言标签/图片 alt 均被属性转义；mermaid 转义后仍正常渲染出 SVG；控制台无错误
- 用户本地草稿在验证全程备份恢复，未被改动

---
整理：Sean Mao