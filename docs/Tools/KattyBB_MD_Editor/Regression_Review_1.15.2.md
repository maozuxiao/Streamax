# KattyBB 回归审计（v1.15.2，2026-11-30）

目的：对照 `Release_Note.md` 全部历史修复（0.99 → 1.15.2），确认 1.14.0–1.15.2 的大改（多标签、DOMPurify、MATH 占位重构、写盘防抖、撤销登记、mermaid 按需、iframe 保留、死代码清理）**没有把老问题带回来**。

方法：代码级核对 + 浏览器实测探针（禁用持久化，不碰用户草稿）+ `tests/render-verify.html` 24 项渲染断言。

## 一、逐簇结论

| 簇 | 历史修复（版本） | 验证方式 | 结论 |
|----|------------------|----------|------|
| 撤销/重做 | 1.9.1 off-by-one、外部改写重置基准；1.9.2 清空清文件名；1.10.0#3 AI 写回可撤销；1.14.0#5 accept 回调；1.15.2#3 格式/Tab 登记 | 实测：bold→undo 回到 bold 前；新开标签后一次 undo **不**清空内容；accept 先取 newText 再 close；fmtAfterEdit/Tab 有 saveUndoPoint+flush | ✅  intact |
| 目录/锚点 | 1.2 TOC 渲染；1.4#1 无 TOC title；1.9.2#2 行内链接降级 span.toc-inner-link、#3 title 属性；1.12.7 重名序号 | 实测：toc 3 链接、toc-inner-link 存在、title 全有；重名序号在悬浮目录 onclick occ 与导出 exportTocGo | ✅ intact（见二-1 说明） |
| 同步滚动/跳转 | 1.12.5–1.12.12 _syncPaused 独立、跳转带源码、rAF 同轴、落定恢复 | 代码核对：_syncScroll 仅工具栏按钮改（4686）、_syncPaused 独立；实测点目录后 _syncScroll 仍 true、落定后 _syncPaused=false | ✅ intact（本轮刻意未动同步滚动） |
| 远程文档 | 1.11.0 白名单/ro/相对资源；1.11.1 ro 仅预览不写偏好；1.15.1 临时标签不抢指针 | 实测：ro=true、editor.readOnly、viewMode=preview、_remoteBase 非空、持久化不含远程标签 | ✅ intact |
| 打印/导出 | 1.3#2 页边距；1.7#2 首标题命名；1.8 favicon；1.12.13 pre-wrap/box-decoration-break/@page；1.13.0#5 样式一致；1.15.2#11 Word 离屏克隆 | 代码核对：index.html 与 getExportExtraCSS 均含 @page 14mm 12mm / clone / pre-wrap；实测 getExportBaseName='My Title'；exportWord 用离屏 clone | ✅ intact |
| iframe 嵌入 | 1.12.0 https 白名单/on* 剥离；1.12.1 白名单函数内作用域（初始化顺序） | 实测：https iframe 保留、http 丢弃；sanitizeIframeTag 白名单在函数内；harness iframe 项 PASS | ✅ intact |
| 主题/夜间 | 1.9.3 hljs 随夜间 github-dark；1.13.0 仅日间主题拒夜、selectTheme 守卫、?v 缓存 | 实测：bloom-petal+dark → github-dark；swiss（仅日间）拒夜返回 light 属**正确**行为；themeList=19；?v=1.15.2 | ✅ intact |
| 粘贴转换 | 1.7#1 turndown GFM/剥脏；1.12.0#4 粘贴保留 iframe | 代码核对：getTurndownService 存在、remove script/style、iframe 受控保留 | ✅ intact |
| AI | 1.10.1 重试握手；1.12.3 空闲超时；1.12.4 思考分段；1.14.0#5 busy 守卫；1.15.2#10 abort 移除/SSE 错误码 | 代码核对：ai-bridge 167-178 每帧续期空闲超时、onReasoning 在；ai.js 917/987/1018 busy 守卫；data.deletedBuiltins 持久化仍在（403） | ✅ intact |
| 图片查看器/工具栏 | 1.4/1.5 lightbox；1.11.2 收起按钮为 .toolbar 末子元素 | 实测：点 img 打开 lightbox 无抛错；toolbarCollapseBtn===toolbar.lastElementChild | ✅ intact |
| 渲染全量 | 1.1 alert、1.6 label、1.9 主题样式、1.12.0 嵌入、MATH/脚注/表格/任务 | tests/render-verify.html 24/24 PASS | ✅ intact |

## 二、探针误报澄清（非回归）

1. **重名标题 in-preview [TOC] 点第二项跳到第一项**：预览内 [TOC] 构建器（app.js:1461）自始就是 href-only + 委托点击（2932 jumpToHeading 不带 occ），重名序号能力在**悬浮目录**（2692 onclick occ）与**导出目录**（3074）。DOMPurify 未剥离任何原有 onclick（该构建器本就没有）。属历史既有局限，非本轮回归。可选增强：委托点击按同 href 前序计数补 occ。
2. **夜间 hljs 返回 light**：探针当时当前主题为 swiss（仅日间），setThemeMode('dark') 按 1.13.0#4 正确拒绝。换 bloom-petal 后 github-dark 正常。非回归。

## 三、顺带发现的既有小瑕疵（已于 1.15.3 修复）

- 同源根目录远程文档相对引用双斜杠 → remoteBaseOf 根级不再拼双斜杠（1.15.3）。
- 预览内 [TOC] 重名标题点第二项跳第一项 → 委托点击按同 href 前序计数补 occ（1.15.3）。
- 仍待拍板/仅报告：applyLang 全量重写、全局污染/文件规模、AI Key+postMessage（见 Code_Review_1.14.0.md）。

## 四、结论

历史修复**无回归**。1.15.2 的重构与老修复共存验证通过；渲染自动化 24/24。上述二/三为既有局限或误报，不构成「老问题重新出现」。

---
整理：Sean Mao