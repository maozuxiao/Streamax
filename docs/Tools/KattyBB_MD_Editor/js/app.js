// ===== 初始化 =====
var editor = document.getElementById('editor');
var preview = document.getElementById('preview');
var previewPanel = document.getElementById('previewPanel');
var fileInput = document.getElementById('fileInput');
var fileNameEl = document.getElementById('fileName');
var statusLeft = document.getElementById('statusLeft');
var statusRight = document.getElementById('statusRight');
var toastEl = document.getElementById('toast');
var themeLink = document.getElementById('theme-link');

// 版本号单一来源：放在脚本最前面，确保任何后续初始化异常都不会让关于弹窗显示 vundefined
var APP_VERSION = '1.17.1';
var APP_RELEASE_DATE = '2026-12-17';

// ===== localStorage 安全访问 =====
// 隐私模式 / 禁用 Cookie / 配额满时 localStorage 会抛异常；顶层读取若无保护
// 会中断整个应用初始化（页面假死）。统一走以下封装，失败时静默降级。
function storeGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function storeSet(key, value) {
  try { localStorage.setItem(key, value); return true; } catch (e) { return false; }
}
function storeRemove(key) {
  try { localStorage.removeItem(key); } catch (e) {}
}

// ===== 全局文件拖放（早期注册，避免后续初始化异常导致拖放失效）=====
function isOpenableFile(file) {
  return !!file && /\.(md|markdown|txt|text)$/i.test(file.name || '');
}

// ===== 本地文件夹资源（图片随文档一起打开）=====
// 浏览器安全模型不允许打开单个 .md 时自动读取同目录的其它文件——必须由用户通过
// 「打开文件夹 / 拖入文件夹 / 打开文件多选图片」授予目录访问权，之后相对路径引用的
// 图片才会在预览中渲染。资源以 blob: URL 注册，按标签隔离：
//   tab.assets = { byPath: {规范化相对路径: blobUrl}, byName: {文件名小写: blobUrl}, count }
//   tab.assetDir = 文档在所选文件夹内的目录前缀（子目录里的 md 以自身目录为基准解析）。
// blob URL 生命周期与页面一致（刷新后失效，重新选一次文件夹即可）。关闭标签不主动
// revoke：同一张图可能被多个标签共享，二次 revoke 会把其它标签的图弄丢。
function isImageFile(file) {
  return !!file && /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(file.name || '');
}

/** 相对路径规范化：统一斜杠、去 ./ 与 ../、全小写，作为资源键 */
function normalizeAssetPath(p) {
  var segs = String(p || '').replace(/\\/g, '/').split('/');
  var out = [];
  for (var i = 0; i < segs.length; i++) {
    var s = segs[i];
    if (!s || s === '.') continue;
    if (s === '..') { out.pop(); continue; }
    out.push(s);
  }
  return out.join('/').toLowerCase();
}

/**
 * 把一个图片引用解析为本地资源 blob URL。仅当活动标签带 assets 时生效。
 * 解析顺序：md 所在目录 + 引用 → 引用原样 → 按文件名兜底（忽略目录与大小写），
 * 覆盖「![](images/a.png)」「![](./a.png)」「![](a.png)」等常见写法。
 */
function resolveLocalAssetRef(tab, ref) {
  if (!tab || !tab.assets || !ref) return null;
  var raw = String(ref).trim();
  if (/^(https?:|data:|blob:|\/\/|#)/i.test(raw)) return null;
  var refNorm = raw.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  if (!refNorm) return null;
  var cands = [];
  if (tab.assetDir) cands.push(tab.assetDir + '/' + refNorm);
  cands.push(refNorm);
  for (var i = 0; i < cands.length; i++) {
    var k = normalizeAssetPath(cands[i]);
    if (k && tab.assets.byPath[k]) return tab.assets.byPath[k];
  }
  return tab.assets.byName[refNorm.split('/').pop().toLowerCase()] || null;
}

/**
 * 预览 DOM 兜底：marked 的 image token 已在 renderer.image 里解析，
 * 但写在 HTML 块里的 <img src="..."> 不经过 renderer，且任何仍为相对地址的图片
 * 都在这里统一按 getAttribute 原始值解析到本地资源 blob URL（幂等，可重复调用）。
 */
function applyLocalAssetImages(root) {
  if (!root) return;
  var tab = _activeTab();
  if (!tab || !tab.assets) return;
  var imgs = root.querySelectorAll('img');
  for (var i = 0; i < imgs.length; i++) {
    var raw = imgs[i].getAttribute('src') || '';
    if (!raw) continue;
    var url = resolveLocalAssetRef(tab, raw);
    if (url) imgs[i].setAttribute('src', url);
  }
}

/**
 * 从 Markdown 源码中提取相对路径的本地图片引用（Markdown 语法 + HTML <img>），
 * 用于在「单开文件拿不到同目录图片」时给出可操作的引导提示。
 */
function detectLocalImgRefs(content) {
  var refs = {};
  var re = /!\[[^\]]*\]\(\s*([^)\s]+\.(?:png|jpe?g|gif|webp|bmp|svg|ico|avif))\s*(?:"[^"]*"|'[^']*')?\)|<img[^>]*?\ssrc\s*=\s*("([^"]*)"|'([^']*)')/gi;
  var m;
  while ((m = re.exec(String(content || ''))) !== null) {
    var ref = m[1] || m[3] || m[4] || '';
    if (!ref || /^(https?:|data:|blob:|#|\/\/)/i.test(ref)) continue;
    refs[ref] = true;
  }
  return Object.keys(refs);
}

// dragover 阶段某些浏览器拿不到 File.name，只判断“是否有文件”，避免浏览器接管默认行为
function hasFileDrag(dt) {
  if (!dt) return false;
  if (dt.items && dt.items.length) {
    return Array.prototype.some.call(dt.items, function(it) { return it.kind === 'file'; });
  }
  return !!(dt.files && dt.files.length);
}

function setGlobalDropOverlay(show) {
  var ov = document.getElementById('globalDropOverlay');
  if (ov) ov.classList.toggle('show', !!show);
}

// 递归读取一个目录的全部条目。readEntries 每次只返回一批，必须循环调用到返回空数组为止。
function readAllDirEntries(dirEntry) {
  return new Promise(function (resolve) {
    var reader = dirEntry.createReader();
    var all = [];
    (function step() {
      reader.readEntries(function (batch) {
        if (!batch.length) { resolve(all); return; }
        all = all.concat(Array.prototype.slice.call(batch));
        step();
      }, function () { resolve(all); });
    })();
  });
}

// 遍历拖入项：文件返回 [{file, path}]（path 含顶层文件夹名，与 webkitRelativePath 对齐），目录递归展开
function walkDropEntry(entry) {
  return new Promise(function (resolve) {
    if (!entry) { resolve([]); return; }
    if (entry.isFile) {
      entry.file(function (f) {
        var path = (entry.fullPath || '/' + (f.name || '')).replace(/^\//, '');
        resolve([{ file: f, path: path }]);
      }, function () { resolve([]); });
      return;
    }
    if (entry.isDirectory) {
      readAllDirEntries(entry).then(function (children) {
        return Promise.all(children.map(walkDropEntry));
      }).then(function (arrs) {
        resolve([].concat.apply([], arrs));
      }).catch(function () { resolve([]); });
      return;
    }
    resolve([]);
  });
}

// webkitGetAsEntry 必须在 drop 事件内同步调用（事件结束后 items 失效）；
// 之后才允许异步展开目录。普通 File（不支持 entry API 的浏览器）退化为 {file, path:name}。
function collectDroppedItems(dt) {
  var entries = [];
  try {
    if (dt.items && dt.items.length) {
      Array.prototype.forEach.call(dt.items, function (it) {
        if (it.kind !== 'file') return;
        var en = it.webkitGetAsEntry && it.webkitGetAsEntry();
        if (en) entries.push(en);
        else { var f = it.getAsFile && it.getAsFile(); if (f) entries.push(f); }
      });
    } else if (dt.files && dt.files.length) {
      Array.prototype.forEach.call(dt.files, function (f) { entries.push(f); });
    }
  } catch (err) {
    entries = Array.prototype.slice.call((dt && dt.files) || []);
  }
  return Promise.all(entries.map(function (en) {
    if (en && typeof en.isFile === 'boolean') return walkDropEntry(en);
    return Promise.resolve(en ? [{ file: en, path: en.name || '' }] : []);
  })).then(function (arrs) { return [].concat.apply([], arrs); });
}

/**
 * 打开一批本地文件（可能混有 .md 文档与图片）：
 * 图片注册为共享资源表，文档逐个开标签并挂上资源表。
 * path 取 webkitRelativePath / entry.fullPath（含顶层文件夹名），无则退化为文件名。
 */
function openLocalBatch(items) {
  if (!items || !items.length) return;
  var store = null;
  var imgCount = 0;
  var mds = [];
  items.forEach(function (it) {
    var f = it && it.file;
    if (!f) return;
    if (isOpenableFile(f)) {
      var segs = String(it.path || f.name).replace(/\\/g, '/').split('/');
      segs.pop();
      mds.push({ file: f, dir: segs.join('/') });
    } else if (isImageFile(f)) {
      if (!store) store = { byPath: {}, byName: {}, count: 0 };
      var key = normalizeAssetPath(it.path || f.name);
      if (!key) return;
      var url = URL.createObjectURL(f);
      store.byPath[key] = url;
      store.byName[(f.name || '').toLowerCase()] = url;
      store.count++;
      imgCount++;
    }
  });
  if (!mds.length) {
    showToast(imgCount ? t('folderNoMd') : t('dropFileHint'));
    return;
  }
  mds.forEach(function (m) {
    loadDroppedFile(m.file, store ? { store: store, dir: m.dir } : null);
  });
  if (imgCount) showToast(t('localImagesLoaded').replace('{n}', imgCount));
}

function initGlobalFileDrop() {
  var depth = 0;
  function isAiComposer(target) {
    return !!(target && target.closest && target.closest('.ai-composer'));
  }
  function accept(e) {
    if (isAiComposer(e.target) || !hasFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    if (e.type === 'dragenter') depth++;
    setGlobalDropOverlay(true);
  }
  window.addEventListener('dragenter', accept, true);
  window.addEventListener('dragover', accept, true);
  window.addEventListener('dragleave', function(e) {
    if (isAiComposer(e.target) || !hasFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    depth = Math.max(0, depth - 1);
    if (depth === 0) setGlobalDropOverlay(false);
  }, true);
  window.addEventListener('drop', function(e) {
    // 标签排序等文本拖放不带文件，交给目标元素自己处理，不能被全局文件拖放吞掉
    if (isAiComposer(e.target) || !hasFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    depth = 0;
    setGlobalDropOverlay(false);
    // 支持直接拖入文件夹：目录内的 .md 开标签，图片注册为本地资源供相对引用渲染
    collectDroppedItems(e.dataTransfer).then(openLocalBatch);
  }, true);
  window.addEventListener('dragend', function() {
    depth = 0;
    setGlobalDropOverlay(false);
  }, true);
}
initGlobalFileDrop();

// ===== 国际化 (i18n) =====
var i18n = {
  zh: {
    // 按钮标题 / tooltip
    openFile: '打开本地 .md 文件',
    openFolder: '打开本地文件夹（.md 与引用的图片一起加载）',
    openUrl: '打开网页链接（转换为 Markdown）',
    exportHTML: '导出为 HTML 文件',
    printPDF: '打印 / 导出 PDF',
    exportWord: '导出为 Word 文件',
    saveMD: '保存为 .md 文件',
    // 按钮文本
    openFileBtn: '打开文件',
    openFolderBtn: '打开文件夹',
    openUrlBtn: '打开链接',
    exportHTMLBtn: '导出 HTML',
    printPDFBtn: '打印 / PDF',
    exportWordBtn: '导出 Word',
    saveMDBtn: '保存 .md',
    syncScrollBtn: '同步滚动',
    wideScreenBtn: '宽屏',
    viewEditorOnly: '仅编辑',
    viewSplit: '编辑+预览',
    viewPreviewOnly: '仅预览',
    syncScroll: '同步滚动',
    syncScrollOn: '同步滚动已开启',
    syncScrollOff: '同步滚动已关闭',
    wideScreenOn: '宽屏模式',
    wideScreenOff: '退出宽屏',
    clearEditor: '清空编辑器内容',
    clearBtn: '清空',
    petShow: '显示宠物',
    petHide: '隐藏宠物',
    petToggleLabel: '宠物',
    noteShow: '显示笔记',
    noteHide: '隐藏笔记',
    noteToggleLabel: '笔记',
    noteTitle: '笔记',
    noteSwitchText: '切换为纯文本',
    noteSwitchRich: '切换为富文本',
    noteClearConfirm: '确定要清空笔记内容吗？',
    noteCleared: '笔记已清空',
    noteClearModalTitle: '清空笔记',
    noteClearConfirmText: '确定要清空所有笔记内容吗？此操作不可撤销。',
    noteClearConfirmBtn: '确定清空',
    noteClearCancelBtn: '取消',
    notePlaceholder: '在此输入笔记内容...',
    noteLinkPrompt: '请输入链接地址：',
    noteLinkTitle: '请输入链接标题：',
    noteLinkUrl: '请输入链接地址：',
    noteRichMode: '富文本',
    noteTextMode: '纯文本',
    noteBold: '加粗',
    noteItalic: '斜体',
    noteUnderline: '下划线',
    noteStrike: '删除线',
    noteFgColor: '字体颜色',
    noteBgColor: '高亮颜色',
    noteUL: '无序列表',
    noteOL: '有序列表',
    noteOutdent: '减少缩进',
    noteIndent: '增加缩进',
    noteLink: '插入链接',
    noteRemoveFormat: '清除格式',
    noteDefaultColor: '默认颜色',
    noteTransparentColor: '透明',
    noteOtherColor: '其他颜色',
    noteClear: '清空笔记',
    noteHeading: '标题',
    noteHeadingH1: 'H1',
    noteHeadingH2: 'H2',
    noteHeadingH3: 'H3',
    noteHeadingNormal: '正文',
    noteLinkModalTitle: '插入链接',
    noteLinkLabelTitle: '标题',
    noteLinkLabelUrl: '地址',
    noteLinkCancel: '取消',
    noteLinkOk: '确定',
    logoTitle: 'KattyBB Markdown Editor',
    tocTitle: '目录',
    // 编辑器
    editorPlaceholder: '在此输入 Markdown 内容，或点击「打开文件」加载本地 .md 文件...',
    // 状态 / 文件名
    noFileOpen: '未打开文件',
    unnamed: '未命名',
    statusWords: '字数',
    statusLines: '行数',
    // Toast 消息
    fileOpened: '文件已打开',
    fileReadError: '读取文件失败',
    remoteLoaded: '远程文档已载入',
    remoteFailed: '远程文档加载失败',
    remoteTimeout: '远程文档加载超时',
    remoteTooLarge: '远程文档过大（>5MB），已拒绝加载',
    remoteHostDenied: '该来源不在允许列表中',
    readOnly: '只读',
    toolbarCollapse: '收起工具栏',
    toolbarExpand: '展开工具栏',
    themeSwitched: '已切换主题',
    darkMode: '已切换到夜间模式',
    lightMode: '已切换到日间模式',
    contentCleared: '内容已清空',
    noContent: '编辑器中没有内容',
    htmlExported: 'HTML 文件已导出',
    wordExported: 'Word 文件已导出',
    mdSaved: '.md 文件已保存',
    dropFileHint: '请拖入 .md 或 .txt 文件',
    dropOverlayHint: '松开即可打开 Markdown 文件',
    folderNoMd: '文件夹 / 所选文件中没有 .md 文档',
    localImagesLoaded: '已加载 {n} 张本地图片，相对路径引用可在预览中显示',
    localImgHint: '本文档引用了 {n} 张本地图片（如 {ref}）。浏览器不允许单开文件时读取同目录，请点「打开文件夹」选择本文档所在目录即可渲染',
    openUrlTitle: '打开链接',
    openUrlPlaceholder: '粘贴 http(s) 链接，例如 GitHub .md 或任意网页',
    openUrlHint: '普通网页将通过第三方服务转换为 Markdown，URL 会发送给该服务。',
    openUrlInvalid: '链接无效或不被支持（仅 http/https）',
    openUrlReaderFailed: '网页转换失败，请检查链接或稍后重试',
    openUrlSubmit: '打开',
    autoSaved: '内容已自动保存到本地',
    printPopupBlocked: '打印窗口被浏览器拦截，请允许弹窗后重试',
    // 关于弹窗 / 空文档占位
    aboutTitle: '关于 KattyBB',
    aboutTagline: 'Katty 的 Markdown 编辑器 —— 打开即写，实时预览，一键导出',
    aboutVerLabel: '当前版本',
    aboutNotesTitle: '本次更新',
    aboutChangelog: '查看完整更新日志',
    aboutGotIt: '知道了',
    aboutEmptyHint: '空白文档 · 拖放 .md 到页面任意位置，或点击「打开文件」',
    aboutFeatureThemes: '{n} 套主题',
    aboutFeatureAI: 'AI 辅助写作',
    aboutFeatureExport: 'HTML / PDF / Word 导出',
    aboutFeatureRemote: '远程文档阅读',
    aboutFeatureEmbed: '网页嵌入',
    aboutNote1: '新增「打开文件夹」：目录内 .md 开标签，图片按相对路径随文档加载',
    aboutNote2: '拖放支持整个文件夹；「打开文件」多选支持 .md 与图片混选',
    aboutNote3: '相对路径图片引用（Markdown 与 HTML img）在预览中直接渲染',
    aboutNote4: '单开文件检测到本地图片引用时，提示改用「打开文件夹」加载',
    exportMenu: '导出 / 保存当前文档',
    exportMenuBtn: '导出 / 保存',
    newTab: '新建文档',
    closeTab: '关闭标签',
    tabsStorageFull: '打开的文档超出本地存储容量，新内容可能不会被持久化',
    // 语言切换
    langSwitch: '切换语言',
    langZh: '中文',
    langEn: 'English',
    langSwitched: '已切换为中文',
    // 状态栏 / 主题菜单
    statusReady: '就绪',
    statusAutoSave: '内容自动保存中',
    themeGroupBloom: 'Bloom 系列',
    themeGroupOther: '其他主题',
    themeModeLabel: '显示模式',
    lightModeLabel: '日间',
    darkModeLabel: '夜间',
    themeDarkUnsupported: '该主题仅提供日间配色',
    themeUnavailable: '主题未加载，请刷新页面后重试',
    // 格式工具栏
    fmtCut: '剪切',
    fmtCopy: '复制',
    fmtCopyBlock: '复制块',
    fmtDelete: '删除',
    fmtCopyPasteLabel: '复制 / 粘贴为…',
    fmtCopyMd: '复制为 Markdown',
    fmtCopyHtml: '复制为 HTML 代码',
    fmtCopySimp: '复制内容并简化格式',
    fmtCopyPlain: '复制为纯文本',
    fmtPastePlain: '粘贴为纯文本',
    fmtPasteMarkdown: '粘贴为 Markdown',
    fmtBold: '加粗',
    fmtItalic: '斜体',
    fmtUnderline: '下划线',
    fmtStrikethrough: '删除线',
    fmtHighlight: '高亮',
    fmtKbd: '键盘按钮',
    fmtCode: '行内代码',
    fmtLink: '插入链接',
    fmtQuote: '引用',
    fmtOL: '有序列表',
    fmtUL: '无序列表',
    fmtTask: '任务列表',
    fmtParagraph: '段落',
    fmtH1: '一级标题',
    fmtH2: '二级标题',
    fmtH3: '三级标题',
    fmtH4: '四级标题',
    fmtH5: '五级标题',
    fmtH6: '六级标题',
    fmtNormal: '普通段落',
    fmtInsert: '插入',
    fmtInsImg: '图像',
    fmtInsEmbed: '网页嵌入',
    fmtInsFootnote: '脚注',
    fmtInsLinkRef: '链接引用',
    fmtInsHr: '水平分割线',
    fmtInsTable: '表格',
    fmtInsCode: '代码块',
    fmtInsFormula: '公式块',
    fmtInsGithubAlert: 'GitHub警告框',
    fmtAlertNote: '提醒内容',
    fmtAlertTip: '建议内容',
    fmtAlertImportant: '重要内容',
    fmtAlertWarning: '警告内容',
    fmtAlertCaution: '注意内容',
    fmtInsToc: '内容目录',
    fmtInsYaml: 'YAML Front Matter',
    fmtInsAbove: '段落（上方）',
    fmtInsBelow: '段落（下方）',
    fmtLinkInputTitle: '插入链接',
    fmtLinkInputLabelTitle: '链接标题（可选）',
    fmtLinkInputLabelUrl: '链接地址',
    fmtLinkInputOk: '确定',
    fmtLinkInputCancel: '取消',
    fmtImgInputUrl: '图像地址',
    fmtImgInputTitle: '图像说明（可选）',
    fmtEmbedInputTitle: '插入网页嵌入',
    fmtEmbedInputCode: '嵌入代码',
    fmtEmbedInputPlaceholder: '<iframe src="https://..."></iframe>',
    fmtEmbedInvalid: '未识别到有效的 iframe（src 仅支持 https 地址）',
    fmtToastCopied: '已复制到剪贴板',
    fmtToastCopyFail: '复制失败',
    fmtToastPasteFail: '粘贴失败',
    fmtToastNoSelection: '请先选中文本'
  },
  en: {
    openFile: 'Open local .md file',
    openFolder: 'Open local folder (.md together with its referenced images)',
    openUrl: 'Open a web link (convert to Markdown)',
    exportHTML: 'Export as HTML',
    printPDF: 'Print / Export PDF',
    exportWord: 'Export as Word',
    saveMD: 'Save as .md file',
    openFileBtn: 'Open File',
    openFolderBtn: 'Open Folder',
    openUrlBtn: 'Open Link',
    exportHTMLBtn: 'Export HTML',
    printPDFBtn: 'Print / PDF',
    exportWordBtn: 'Export Word',
    saveMDBtn: 'Save .md',
    syncScrollBtn: 'Sync Scroll',
    wideScreenBtn: 'Wide',
    viewEditorOnly: 'Editor Only',
    viewSplit: 'Editor + Preview',
    viewPreviewOnly: 'Preview Only',
    syncScroll: 'Sync Scroll',
    syncScrollOn: 'Sync scroll enabled',
    syncScrollOff: 'Sync scroll disabled',
    wideScreenOn: 'Wide mode',
    wideScreenOff: 'Exit wide',
    clearEditor: 'Clear editor',
    clearBtn: 'Clear',
    petShow: 'Show Pet',
    petHide: 'Hide Pet',
    petToggleLabel: 'Pet',
    noteShow: 'Show Note',
    noteHide: 'Hide Note',
    noteToggleLabel: 'Note',
    noteTitle: 'Note',
    noteSwitchText: 'Switch to plain text',
    noteSwitchRich: 'Switch to rich text',
    noteClearConfirm: 'Are you sure you want to clear the note?',
    noteCleared: 'Note cleared',
    noteClearModalTitle: 'Clear Note',
    noteClearConfirmText: 'Are you sure you want to clear all note content? This action cannot be undone.',
    noteClearConfirmBtn: 'Clear',
    noteClearCancelBtn: 'Cancel',
    notePlaceholder: 'Enter your note here...',
    noteLinkPrompt: 'Enter link URL:',
    noteLinkTitle: 'Enter link title:',
    noteLinkUrl: 'Enter link URL:',
    noteRichMode: 'Rich Text',
    noteTextMode: 'Plain Text',
    noteBold: 'Bold',
    noteItalic: 'Italic',
    noteUnderline: 'Underline',
    noteStrike: 'Strikethrough',
    noteFgColor: 'Font Color',
    noteBgColor: 'Highlight Color',
    noteUL: 'Unordered List',
    noteOL: 'Ordered List',
    noteOutdent: 'Decrease Indent',
    noteIndent: 'Increase Indent',
    noteLink: 'Insert Link',
    noteRemoveFormat: 'Clear Formatting',
    noteDefaultColor: 'Default Color',
    noteTransparentColor: 'Transparent',
    noteClear: 'Clear Note',
    noteHeading: 'Heading',
    noteHeadingH1: 'Heading 1',
    noteHeadingH2: 'Heading 2',
    noteHeadingH3: 'Heading 3',
    noteHeadingNormal: 'Normal Text',
    noteLinkModalTitle: 'Insert Link',
    noteLinkLabelTitle: 'Title',
    noteLinkLabelUrl: 'URL',
    noteLinkCancel: 'Cancel',
    noteLinkOk: 'OK',
    noteOtherColor: 'Other Color',
    logoTitle: 'KattyBB Markdown Editor',
    tocTitle: 'Table of Contents',
    editorPlaceholder: 'Enter Markdown here, or click "Open File" to load a local .md file...',
    noFileOpen: 'No file open',
    unnamed: 'Untitled',
    statusWords: 'Words',
    statusLines: 'Lines',
    fileOpened: 'File opened',
    fileReadError: 'Failed to read file',
    remoteLoaded: 'Remote document loaded',
    remoteFailed: 'Failed to load remote document',
    remoteTimeout: 'Remote document load timed out',
    remoteTooLarge: 'Remote document too large (>5MB); refused to load',
    remoteHostDenied: 'Source host is not allowed',
    readOnly: 'Read-only',
    toolbarCollapse: 'Collapse toolbar',
    toolbarExpand: 'Expand toolbar',
    themeSwitched: 'Theme switched',
    darkMode: 'Switched to dark mode',
    lightMode: 'Switched to light mode',
    contentCleared: 'Content cleared',
    noContent: 'Editor is empty',
    htmlExported: 'HTML file exported',
    wordExported: 'Word file exported',
    mdSaved: '.md file saved',
    dropFileHint: 'Please drop a .md or .txt file',
    dropOverlayHint: 'Drop to open a Markdown file',
    folderNoMd: 'No .md document found in the folder / selection',
    localImagesLoaded: 'Loaded {n} local image(s); relative-path references now render in preview',
    localImgHint: 'This document references {n} local image(s), e.g. {ref}. Browsers cannot read sibling files when opening a single file — use "Open Folder" and pick this document\'s directory to render them',
    openUrlTitle: 'Open link',
    openUrlPlaceholder: 'Paste an http(s) URL, e.g. GitHub .md or any web page',
    openUrlHint: 'Web pages are converted to Markdown by a third-party service; the URL will be sent to it.',
    openUrlInvalid: 'Invalid or unsupported URL (http/https only)',
    openUrlReaderFailed: 'Web page conversion failed. Check the URL or try again later.',
    openUrlSubmit: 'Open',
    autoSaved: 'Content auto-saved locally',
    printPopupBlocked: 'Print window was blocked. Please allow pop-ups and retry.',
    // About dialog / empty preview hint
    aboutTitle: 'About KattyBB',
    aboutTagline: "Katty's Markdown editor — open, write, live preview, one-click export",
    aboutVerLabel: 'Version',
    aboutNotesTitle: "What's new",
    aboutChangelog: 'Full changelog',
    aboutGotIt: 'Got it',
    aboutEmptyHint: 'Blank page · drop a .md anywhere, or click "Open File"',
    aboutFeatureThemes: '{n} themes',
    aboutFeatureAI: 'AI writing',
    aboutFeatureExport: 'HTML / PDF / Word export',
    aboutFeatureRemote: 'Remote docs',
    aboutFeatureEmbed: 'Web embeds',
    aboutNote1: 'New "Open Folder": .md files in the folder open as tabs with images loaded by relative path',
    aboutNote2: 'Drag & drop a whole folder; multi-select open accepts .md mixed with images',
    aboutNote3: 'Relative-path image references (Markdown and HTML img) render in preview',
    aboutNote4: 'Guidance toast when a single opened file references local images it cannot load',
    exportMenu: 'Export / save the current document',
    exportMenuBtn: 'Export / Save',
    newTab: 'New document',
    closeTab: 'Close tab',
    tabsStorageFull: 'Open documents exceed local storage capacity; new content may not be persisted',
    // 语言切换
    langSwitch: 'Switch Language',
    langZh: '中文',
    langEn: 'English',
    langSwitched: 'Switched to English',
    // 状态栏 / 主题菜单
    statusReady: 'Ready',
    statusAutoSave: 'Auto-saving',
    themeGroupBloom: 'Bloom Series',
    themeGroupOther: 'Other Themes',
    themeModeLabel: 'Display Mode',
    lightModeLabel: 'Light',
    darkModeLabel: 'Dark',
    themeDarkUnsupported: 'This theme only has a light variant',
    themeUnavailable: 'Theme not loaded. Please refresh the page and try again.',
    // Format toolbar
    fmtCut: 'Cut',
    fmtCopy: 'Copy',
    fmtCopyBlock: 'Copy Block',
    fmtDelete: 'Delete',
    fmtCopyPasteLabel: 'Copy / Paste as…',
    fmtCopyMd: 'Copy as Markdown',
    fmtCopyHtml: 'Copy as HTML',
    fmtCopySimp: 'Copy with simplified format',
    fmtCopyPlain: 'Copy as plain text',
    fmtPastePlain: 'Paste as plain text',
    fmtPasteMarkdown: 'Paste as Markdown',
    fmtBold: 'Bold',
    fmtItalic: 'Italic',
    fmtUnderline: 'Underline',
    fmtStrikethrough: 'Strikethrough',
    fmtHighlight: 'Highlight',
    fmtKbd: 'Keyboard',
    fmtCode: 'Inline Code',
    fmtLink: 'Insert Link',
    fmtQuote: 'Quote',
    fmtOL: 'Ordered List',
    fmtUL: 'Unordered List',
    fmtTask: 'Task List',
    fmtParagraph: 'Paragraph',
    fmtH1: 'Heading 1',
    fmtH2: 'Heading 2',
    fmtH3: 'Heading 3',
    fmtH4: 'Heading 4',
    fmtH5: 'Heading 5',
    fmtH6: 'Heading 6',
    fmtNormal: 'Normal Paragraph',
    fmtInsert: 'Insert',
    fmtInsImg: 'Image',
    fmtInsEmbed: 'Web Embed',
    fmtInsFootnote: 'Footnote',
    fmtInsLinkRef: 'Link Reference',
    fmtInsHr: 'Horizontal Rule',
    fmtInsTable: 'Table',
    fmtInsCode: 'Code Block',
    fmtInsFormula: 'Formula Block',
    fmtInsGithubAlert: 'GitHub Alert',
    fmtAlertNote: 'Note',
    fmtAlertTip: 'Tip',
    fmtAlertImportant: 'Important',
    fmtAlertWarning: 'Warning',
    fmtAlertCaution: 'Caution',
    fmtInsToc: 'Table of Contents',
    fmtInsYaml: 'YAML Front Matter',
    fmtInsAbove: 'Paragraph (Above)',
    fmtInsBelow: 'Paragraph (Below)',
    fmtLinkInputTitle: 'Insert Link',
    fmtLinkInputLabelTitle: 'Link title (optional)',
    fmtLinkInputLabelUrl: 'Link URL',
    fmtLinkInputOk: 'OK',
    fmtLinkInputCancel: 'Cancel',
    fmtImgInputUrl: 'Image URL',
    fmtImgInputTitle: 'Image caption (optional)',
    fmtEmbedInputTitle: 'Insert Web Embed',
    fmtEmbedInputCode: 'Embed code',
    fmtEmbedInputPlaceholder: '<iframe src="https://..."></iframe>',
    fmtEmbedInvalid: 'No valid iframe found (only https src is supported)',
    fmtToastCopied: 'Copied to clipboard',
    fmtToastCopyFail: 'Copy failed',
    fmtToastPasteFail: 'Paste failed',
    fmtToastNoSelection: 'Please select text first'
  }
};

var _currentLang = storeGet('kattybb-lang') || (navigator.language.startsWith('zh') ? 'zh' : 'en');

function t(key) {
  return (i18n[_currentLang] && i18n[_currentLang][key]) || i18n.zh[key] || key;
}

function setLang(lang) {
  if (lang !== 'zh' && lang !== 'en') return;
  _currentLang = lang;
  storeSet('kattybb-lang', lang);
  applyLang();
  showToast(t('langSwitched'));
}

function applyLang() {
  // 更新按钮 title
  var openFileBtn = document.querySelector('button[onclick*="fileInput"]');
  if (openFileBtn) openFileBtn.title = t('openFile');
  var openFolderBtn = document.getElementById('openFolderBtn');
  if (openFolderBtn) openFolderBtn.title = t('openFolder');
  var exportMenuBtn = document.getElementById('exportMenuBtn');
  if (exportMenuBtn) exportMenuBtn.title = t('exportMenu');
  var exportMenuLabel = document.getElementById('exportMenuLabel');
  if (exportMenuLabel) exportMenuLabel.textContent = t('exportMenuBtn');
  var exportItemSaveMD = document.getElementById('exportItemSaveMD');
  if (exportItemSaveMD) exportItemSaveMD.title = t('saveMD');
  var exportItemHTML = document.getElementById('exportItemHTML');
  if (exportItemHTML) exportItemHTML.title = t('exportHTML');
  var exportItemWord = document.getElementById('exportItemWord');
  if (exportItemWord) exportItemWord.title = t('exportWord');
  var exportItemPrint = document.getElementById('exportItemPrint');
  if (exportItemPrint) exportItemPrint.title = t('printPDF');
  var tcb = document.getElementById('toolbarCollapseBtn');
  if (tcb) tcb.title = _toolbarCollapsed ? t('toolbarExpand') : t('toolbarCollapse');
  document.getElementById('viewModeEditor').title = t('viewEditorOnly');
  document.getElementById('viewModeSplit').title = t('viewSplit');
  document.getElementById('viewModePreview').title = t('viewPreviewOnly');
  document.getElementById('syncScrollBtn').title = t('syncScroll');
  var clearEditorBtn = document.querySelector('button[onclick="clearEditor()"]');
  if (clearEditorBtn) clearEditorBtn.title = t('clearEditor');
  document.querySelector('.toolbar-logo').title = t('logoTitle');
  document.getElementById('tocFloatBtn').title = t('tocTitle');
  // 更新编辑器 placeholder
  editor.placeholder = t('editorPlaceholder');
  // 更新文件名（如果是默认值）
  if (fileNameEl.textContent === '未打开文件' || fileNameEl.textContent === 'No file open') {
    fileNameEl.textContent = t('noFileOpen');
  }
  if (fileNameEl.textContent === '未命名' || fileNameEl.textContent === 'Untitled') {
    fileNameEl.textContent = t('unnamed');
  }
  // 更新状态栏
  updateStatus();
  // 更新清空按钮文字
  var clearBtnText = document.getElementById('clearBtnText');
  if (clearBtnText) clearBtnText.textContent = t('clearBtn');
  // 更新主题下拉菜单中的静态文本
  var themeGroupBloom = document.getElementById('themeGroupBloom');
  if (themeGroupBloom) themeGroupBloom.textContent = t('themeGroupBloom');
  var themeGroupOther = document.getElementById('themeGroupOther');
  if (themeGroupOther) themeGroupOther.textContent = t('themeGroupOther');
  var themeModeLabel = document.getElementById('themeModeLabel');
  if (themeModeLabel) themeModeLabel.textContent = t('themeModeLabel');
  var lightModeLabel = document.getElementById('lightModeLabel');
  if (lightModeLabel) lightModeLabel.textContent = t('lightModeLabel');
  var darkModeLabel = document.getElementById('darkModeLabel');
  if (darkModeLabel) darkModeLabel.textContent = t('darkModeLabel');
  // 更新主要按钮文本
  var openFileLabel = document.getElementById('openFileLabel');
  if (openFileLabel) openFileLabel.textContent = t('openFileBtn');
  var openFolderLabel = document.getElementById('openFolderLabel');
  if (openFolderLabel) openFolderLabel.textContent = t('openFolderBtn');
  var openUrlBtn = document.getElementById('openUrlBtn');
  if (openUrlBtn) {
    openUrlBtn.title = t('openUrl');
    var openUrlLabel = document.getElementById('openUrlLabel');
    if (openUrlLabel) openUrlLabel.textContent = t('openUrlBtn');
  }
  var exportHTMLLabel = document.getElementById('exportHTMLLabel');
  if (exportHTMLLabel) exportHTMLLabel.textContent = t('exportHTMLBtn');
  var printPDFLabel = document.getElementById('printPDFLabel');
  if (printPDFLabel) printPDFLabel.textContent = t('printPDFBtn');
  var exportWordLabel = document.getElementById('exportWordLabel');
  if (exportWordLabel) exportWordLabel.textContent = t('exportWordBtn');
  var saveMDLabel = document.getElementById('saveMDLabel');
  if (saveMDLabel) saveMDLabel.textContent = t('saveMDBtn');
  var syncScrollLabel = document.getElementById('syncScrollLabel');
  if (syncScrollLabel) syncScrollLabel.textContent = t('syncScrollBtn');
  var wideScreenBtn = document.getElementById('wideScreenBtn');
  if (wideScreenBtn) {
    var wideScreenLabel = wideScreenBtn.querySelector('span');
    if (wideScreenLabel) wideScreenLabel.textContent = t('wideScreenBtn');
    wideScreenBtn.title = _isWideScreen ? t('wideScreenOff') : t('wideScreenOn');
  }
  // 更新状态栏左侧
  if (statusLeft) {
    if (['就绪','Ready'].indexOf(statusLeft.textContent) !== -1) {
      statusLeft.textContent = t('statusReady');
    } else if (['内容自动保存中','Auto-saving'].indexOf(statusLeft.textContent) !== -1) {
      statusLeft.textContent = t('statusAutoSave');
    }
  }
  // 更新语言切换按钮
  var langBtn = document.getElementById('langSwitchBtn');
  if (langBtn) {
    langBtn.title = t('langSwitch');
    langBtn.textContent = _currentLang === 'zh' ? '中' : 'En';
  }
  // 更新宠物切换按钮
  var petBtn = document.getElementById('petToggleBtn');
  if (petBtn) {
    var petLabel = document.getElementById('petToggleLabel');
    if (petLabel) petLabel.textContent = t('petToggleLabel');
    petBtn.title = _petVisible === false ? t('petShow') : t('petHide');
  }
  // 关于入口提示与空文档占位提示
  var aboutBtn = document.getElementById('aboutBtn');
  if (aboutBtn) aboutBtn.title = t('aboutTitle');
  if (preview) preview.setAttribute('data-empty-hint', t('aboutEmptyHint'));
  var dropOverlayText = document.getElementById('globalDropOverlayText');
  if (dropOverlayText) dropOverlayText.textContent = t('dropOverlayHint');
  // 多标签栏文案
  var tabNewBtn = document.getElementById('tabNewBtn');
  if (tabNewBtn) tabNewBtn.title = t('newTab');
  renderTabBar();
  // 更新笔记切换按钮
  var noteBtn = document.getElementById('noteToggleBtn');
  if (noteBtn) {
    var noteLabel = document.getElementById('noteToggleLabel');
    if (noteLabel) noteLabel.textContent = t('noteToggleLabel');
    noteBtn.title = _noteVisible ? t('noteHide') : t('noteShow');
  }
  // 更新笔记面板标题
  var noteTitle = document.getElementById('noteTitle');
  if (noteTitle) noteTitle.textContent = t('noteTitle');
  // 更新笔记模式按钮提示
  var noteTabRich = document.getElementById('noteTabRich');
  var noteTabText = document.getElementById('noteTabText');
  if (noteTabRich) noteTabRich.textContent = t('noteRichMode');
  if (noteTabText) noteTabText.textContent = t('noteTextMode');
  // 更新笔记编辑器占位符
  if (_noteEditor) {
    _noteEditor.setAttribute('data-placeholder', t('notePlaceholder'));
  }
  // 更新笔记标题下拉菜单
  var headingToggle = document.getElementById('noteHeadingToggle');
  if (headingToggle) headingToggle.title = t('noteHeading');
  var headingMenu = document.getElementById('noteHeadingMenu');
  if (headingMenu) {
    var menuBtns = headingMenu.querySelectorAll('button');
    menuBtns.forEach(function(btn) {
      var level = btn.dataset.level;
      if (level === '1') btn.textContent = t('noteHeadingH1');
      else if (level === '2') btn.textContent = t('noteHeadingH2');
      else if (level === '3') btn.textContent = t('noteHeadingH3');
      else if (level === '0') btn.textContent = t('noteHeadingNormal');
    });
  }
  var headingText = document.getElementById('noteHeadingText');
  if (headingText) {
    var currentLevel = parseInt(headingText.dataset.level || '0');
    if (currentLevel === 1) headingText.textContent = t('noteHeadingH1');
    else if (currentLevel === 2) headingText.textContent = t('noteHeadingH2');
    else if (currentLevel === 3) headingText.textContent = t('noteHeadingH3');
    else headingText.textContent = t('noteHeadingNormal');
  }
  var boldBtn = document.querySelector('#noteToolbar button[onclick="noteExec(\'bold\')"]');
  if (boldBtn) boldBtn.title = t('noteBold');
  var italicBtn = document.querySelector('#noteToolbar button[onclick="noteExec(\'italic\')"]');
  if (italicBtn) italicBtn.title = t('noteItalic');
  var underlineBtn = document.querySelector('#noteToolbar button[onclick="noteExec(\'underline\')"]');
  if (underlineBtn) underlineBtn.title = t('noteUnderline');
  var strikeBtn = document.querySelector('#noteToolbar button[onclick="noteExec(\'strikeThrough\')"]');
  if (strikeBtn) strikeBtn.title = t('noteStrike');
  var fgColorBtn = document.getElementById('noteFgColorToggle');
  if (fgColorBtn) fgColorBtn.title = t('noteFgColor');
  var bgColorBtn = document.getElementById('noteBgColorToggle');
  if (bgColorBtn) bgColorBtn.title = t('noteBgColor');
  var ulBtn = document.querySelector('#noteToolbar button[onclick="noteExec(\'insertUnorderedList\')"]');
  if (ulBtn) ulBtn.title = t('noteUL');
  var olBtn = document.querySelector('#noteToolbar button[onclick="noteExec(\'insertOrderedList\')"]');
  if (olBtn) olBtn.title = t('noteOL');
  var outdentBtn = document.querySelector('#noteToolbar button[onclick="noteExec(\'outdent\')"]');
  if (outdentBtn) outdentBtn.title = t('noteOutdent');
  var indentBtn = document.querySelector('#noteToolbar button[onclick="noteExec(\'indent\')"]');
  if (indentBtn) indentBtn.title = t('noteIndent');
  var linkBtn = document.querySelector('#noteToolbar button[onclick="noteLink()"]');
  if (linkBtn) linkBtn.title = t('noteLink');
  var removeFormatBtn = document.getElementById('noteRemoveFormatBtn');
  if (removeFormatBtn) removeFormatBtn.title = t('noteRemoveFormat');
  var fgDefaultBtn = document.getElementById('noteFgDefaultBtn');
  if (fgDefaultBtn) fgDefaultBtn.title = t('noteDefaultColor');
  var bgTransparentBtn = document.getElementById('noteBgTransparentBtn');
  if (bgTransparentBtn) bgTransparentBtn.title = t('noteTransparentColor');
  var clearTextBtn = document.getElementById('noteClearTextBtn');
  if (clearTextBtn) clearTextBtn.title = t('noteClear');
  // 更新其他颜色按钮文本
  var fgOtherBtn = document.getElementById('noteFgOtherBtn');
  if (fgOtherBtn) fgOtherBtn.textContent = t('noteOtherColor');
  var bgOtherBtn = document.getElementById('noteBgOtherBtn');
  if (bgOtherBtn) bgOtherBtn.textContent = t('noteOtherColor');
  // 更新链接模态框
  var linkModalTitle = document.getElementById('noteLinkModalTitle');
  if (linkModalTitle) linkModalTitle.textContent = t('noteLinkModalTitle');
  var linkLabelTitle = document.getElementById('noteLinkLabelTitle');
  if (linkLabelTitle) linkLabelTitle.textContent = t('noteLinkLabelTitle');
  var linkLabelUrl = document.getElementById('noteLinkLabelUrl');
  if (linkLabelUrl) linkLabelUrl.textContent = t('noteLinkLabelUrl');
  var linkCancel = document.querySelector('.note-link-modal-cancel');
  if (linkCancel) linkCancel.textContent = t('noteLinkCancel');
  var linkOk = document.querySelector('.note-link-modal-ok');
  if (linkOk) linkOk.textContent = t('noteLinkOk');
  var clearModalTitle = document.getElementById('noteClearModalTitle');
  if (clearModalTitle) clearModalTitle.textContent = t('noteClearModalTitle');
  var clearConfirmText = document.getElementById('noteClearConfirmText');
  if (clearConfirmText) clearConfirmText.textContent = t('noteClearConfirmText');
  var clearConfirmBtn = document.getElementById('noteClearConfirmBtn');
  if (clearConfirmBtn) clearConfirmBtn.textContent = t('noteClearConfirmBtn');
  var clearCancelBtn = document.getElementById('noteClearCancelBtn');
  if (clearCancelBtn) clearCancelBtn.textContent = t('noteClearCancelBtn');
  // 更新 html lang 属性
  document.documentElement.lang = _currentLang === 'zh' ? 'zh-CN' : 'en';
  // 更新格式工具栏语言
  applyFmtLang();
  // 更新右键菜单语言
  function fmtCtx(id, key) {
    var el = document.getElementById(id);
    if (el) {
      if (el.tagName === 'DIV') el.title = t(key);
      else el.textContent = t(key);
    }
  }
  fmtCtx('ctxCut', 'fmtCut');
  fmtCtx('ctxCopy', 'fmtCopy');
  fmtCtx('ctxCopyPaste', 'fmtCopyPasteLabel');
  fmtCtx('ctxDelete', 'fmtDelete');
  fmtCtx('ctxBold', 'fmtBold');
  fmtCtx('ctxItalic', 'fmtItalic');
  fmtCtx('ctxCode', 'fmtCode');
  fmtCtx('ctxLink', 'fmtLink');
  fmtCtx('ctxQuote', 'fmtQuote');
  fmtCtx('ctxUL', 'fmtUL');
  fmtCtx('ctxOL', 'fmtOL');
  fmtCtx('ctxTask', 'fmtTask');
  fmtCtx('ctxParagraph', 'fmtParagraph');
  fmtCtx('ctxH1', 'fmtH1');
  fmtCtx('ctxH2', 'fmtH2');
  fmtCtx('ctxH3', 'fmtH3');
  fmtCtx('ctxH4', 'fmtH4');
  fmtCtx('ctxH5', 'fmtH5');
  fmtCtx('ctxH6', 'fmtH6');
  fmtCtx('ctxNormal', 'fmtNormal');
  fmtCtx('ctxInsert', 'fmtInsert');
  fmtCtx('ctxInsImg', 'fmtInsImg');
  fmtCtx('ctxInsFootnote', 'fmtInsFootnote');
  fmtCtx('ctxInsLinkRef', 'fmtInsLinkRef');
  fmtCtx('ctxInsHr', 'fmtInsHr');
  fmtCtx('ctxInsTable', 'fmtInsTable');
  fmtCtx('ctxInsCode', 'fmtInsCode');
  fmtCtx('ctxInsFormula', 'fmtInsFormula');
  fmtCtx('ctxInsGithubAlert', 'fmtInsGithubAlert');
  fmtCtx('ctxAlertNote', 'fmtAlertNote');
  fmtCtx('ctxAlertTip', 'fmtAlertTip');
  fmtCtx('ctxAlertImportant', 'fmtAlertImportant');
  fmtCtx('ctxAlertWarning', 'fmtAlertWarning');
  fmtCtx('ctxAlertCaution', 'fmtAlertCaution');
  fmtCtx('ctxInsToc', 'fmtInsToc');
  fmtCtx('ctxInsYaml', 'fmtInsYaml');
  fmtCtx('ctxInsAbove', 'fmtInsAbove');
  fmtCtx('ctxInsBelow', 'fmtInsBelow');
  fmtCtx('ctxUnderline', 'fmtUnderline');
  fmtCtx('ctxStrike', 'fmtStrikethrough');
  fmtCtx('ctxHighlight', 'fmtHighlight');
  fmtCtx('ctxKbd', 'fmtKbd');
  // 更新复制/粘贴子菜单文本
  fmtCtx('ctxCopyMd', 'fmtCopyMd');
  fmtCtx('ctxCopyHtml', 'fmtCopyHtml');
  fmtCtx('ctxCopyPlain', 'fmtCopyPlain');
  fmtCtx('ctxPastePlain', 'fmtPastePlain');
  fmtCtx('ctxPasteMarkdown', 'fmtPasteMarkdown');
  // 重新渲染预览区，使 [TOC] 标题等动态文本随语言切换立即更新
  if (typeof updatePreview === 'function') updatePreview();
}

// 主题配置
var themeList = {
  'bloom-petal': { name: 'Bloom Petal', light: 'css/themes/bloom-petal.css', dark: 'css/themes/bloom-petal-dark.css' },
  'bloom-amber': { name: 'Bloom Amber', light: 'css/themes/bloom-amber.css', dark: 'css/themes/bloom-amber-dark.css' },
  'bloom-ink': { name: 'Bloom Ink', light: 'css/themes/bloom-ink.css', dark: 'css/themes/bloom-ink-dark.css' },
  'bloom-mist': { name: 'Bloom Mist', light: 'css/themes/bloom-mist.css', dark: 'css/themes/bloom-mist-dark.css' },
  'bloom-ripple': { name: 'Bloom Ripple', light: 'css/themes/bloom-ripple.css', dark: 'css/themes/bloom-ripple-dark.css' },
  'bloom-spring': { name: 'Bloom Spring', light: 'css/themes/bloom-spring.css', dark: 'css/themes/bloom-spring-dark.css' },
  'bloom-stone': { name: 'Bloom Stone', light: 'css/themes/bloom-stone.css', dark: 'css/themes/bloom-stone-dark.css' },
  'bloom-verdant': { name: 'Bloom Verdant', light: 'css/themes/bloom-verdant.css', dark: 'css/themes/bloom-verdant-dark.css' },
  'animal-island': { name: 'Animal Island', light: 'css/themes/animal-island.css', dark: 'css/themes/animal-island-dark.css' },
  'everforest': { name: 'Everforest', light: 'css/themes/everforest-light.css', dark: 'css/themes/everforest-dark.css' },
  // Typora 移植系列：上游主题只提供日间配色，故为「单模式主题」（singleMode），
  // 夜间切换按钮对它们禁用（见 themeHasDark / isDarkMode 与 updateThemeUI）
  'swiss': { name: 'Swiss', light: 'css/themes/swiss.css', singleMode: true },
  'purple': { name: 'Purple', light: 'css/themes/purple.css', singleMode: true },
  'purple-blue': { name: 'Purple Blue', light: 'css/themes/purple-blue.css', singleMode: true },
  'purple-blue-light': { name: 'Purple Blue Light', light: 'css/themes/purple-blue-light.css', singleMode: true },
  'purple-green': { name: 'Purple Green', light: 'css/themes/purple-green.css', singleMode: true },
  'purple-green-light': { name: 'Purple Green Light', light: 'css/themes/purple-green-light.css', singleMode: true },
  'purple-classic': { name: 'Purple Classic', light: 'css/themes/purple-classic.css', singleMode: true },
  'purple-plain': { name: 'Purple Plain', light: 'css/themes/purple-plain.css', singleMode: true },
  'purple-cesno': { name: 'Purple Cesno', light: 'css/themes/purple-cesno.css', singleMode: true }
};

var _currentThemeName = storeGet('kattybb-theme-name') || 'bloom-petal';
var _currentThemeMode = storeGet('kattybb-theme-mode') || 'light';
// 存档里的主题名若已不存在（旧版本主题被移除、或手工写入），回落到默认主题，
// 否则主题按钮文字、下拉高亮与明暗判断都会因为查不到主题而抛错。
if (!themeList[_currentThemeName]) _currentThemeName = 'bloom-petal';

// 主题是否提供夜间配色：Typora 移植系列只有一套浅色，返回 false
function themeHasDark(themeName) {
  var th = themeList[themeName || _currentThemeName];
  return !!(th && th.dark);
}

// 实际生效的明暗模式：单模式主题强制按日间渲染，
// 避免出现「夜间按钮高亮、页面却仍是浅色」的错配（高亮配色、导出 color-scheme 一并跟随）
function isDarkMode() {
  return _currentThemeMode === 'dark' && themeHasDark(_currentThemeName);
}

// 解析主题 CSS 文件：缺夜间文件时统一回退到 light，保证不会加载 undefined
function getThemeCssFile(theme, wantDark) {
  if (!theme) return '';
  return (wantDark && theme.dark) ? theme.dark : theme.light;
}

// marked 配置
marked.setOptions({
  breaks: true,
  gfm: true
});

// ===== Mermaid 按需加载（v1.15.2）=====
// 3.3MB 的 mermaid 不再 head 同步加载；检测到 .mermaid 节点时才拉取，
// 加载完成回调重渲染。CDN 失败置 _mermaidFailed，代码块降级为文本，不无限重试。
var _mermaidLoading = false;
var _mermaidFailed = false;
var _mermaidWaiters = [];
function loadMermaid(callback) {
  if (window.mermaid) { if (callback) callback(); return; }
  if (_mermaidFailed) return;
  if (callback) _mermaidWaiters.push(callback);
  if (_mermaidLoading) return;
  _mermaidLoading = true;
  var s = document.createElement('script');
  s.src = 'js/lib/mermaid.min.js';
  var settled = false;
  var finish = function(ok) {
    if (settled) return;
    settled = true;
    clearTimeout(t);
    _mermaidLoading = false;
    if (ok && window.mermaid) {
      mermaid.initialize({ startOnLoad: false, theme: 'default' });
      var w = _mermaidWaiters.slice();
      _mermaidWaiters.length = 0;
      w.forEach(function(cb) { cb(); });
    } else {
      _mermaidFailed = true;
      _mermaidWaiters.length = 0;
    }
  };
  var t = setTimeout(function() { finish(false); }, 15000);
  s.onload = function() { finish(true); };
  s.onerror = function() { finish(false); };
  document.head.appendChild(s);
}
function ensureMermaidForExport() {
  if (window.mermaid || _mermaidFailed) return Promise.resolve();
  return Promise.race([
    new Promise(function(res) { loadMermaid(res); }),
    new Promise(function(res) { setTimeout(res, 16000); })
  ]);
}

/**
 * HTML 转义函数
 */
function escapeHtml(text) {
  var div = document.createElement('div');
  div.appendChild(document.createTextNode(text));
  return div.innerHTML;
}

/**
 * HTML 属性转义：escapeHtml 不转义引号，不能用于属性上下文。
 * 所有拼进 HTML 属性的动态值（lang、src、alt 等）必须走这里，防止引号 breakout 注入。
 */
function escapeAttr(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ===== 自定义 marked renderer（任务6/9）=====
var renderer = new marked.Renderer();

// ===== highlight.js 语法高亮（按需加载）=====
var _hljsLoaded = false;
var _hljsLoading = false;
// highlight.js 主题随明暗模式切换：夜间用 github-dark，日间用 github
function getHljsThemeUrl() {
  return isDarkMode()
    ? 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github-dark.min.css'
    : 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css';
}

// 切换/更新 hljs 主题 link（若不存在则忽略，由 loadHighlightJS 创建）
function applyHljsTheme() {
  var link = document.getElementById('hljs-theme');
  if (link) link.href = getHljsThemeUrl();
}

function loadHighlightJS(callback) {
  if (_hljsLoaded) { if (callback) callback(); return; }
  if (_hljsLoading) { if (callback) setTimeout(function() { loadHighlightJS(callback); }, 50); return; }
  _hljsLoading = true;

  var link = document.createElement('link');
  link.rel = 'stylesheet';
  link.id = 'hljs-theme';
  link.href = getHljsThemeUrl();
  document.head.appendChild(link);

  var script = document.createElement('script');
  script.src = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/highlight.min.js';
  // CDN 被黑洞（onload/onerror 都不触发）时按失败收尾，避免导出永久 await / 50ms 无限轮询
  var settled = false;
  var finish = function(ok) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    _hljsLoading = false;
    if (ok) {
      _hljsLoaded = true;
      updatePreview();
    }
    if (callback) callback();
  };
  var timer = setTimeout(function() { finish(false); }, 10000);
  script.onload = function() { finish(true); };
  script.onerror = function() { finish(false); };
  document.head.appendChild(script);
}

// 处理 mermaid 代码块（任务9）
// 兼容 marked v15 对象签名 {text, lang, escaped} 和旧版位置签名 (code, lang)
renderer.code = function(code, lang) {
  var codeText, codeLang;
  if (typeof code === 'object' && code !== null) {
    codeText = code.text || '';
    codeLang = code.lang || '';
  } else {
    codeText = code || '';
    codeLang = lang || '';
  }
  if (codeLang === 'mermaid') {
    // 内容必须转义：mermaid 读取时会解码实体，转义不影响图表渲染，
    // 但可阻断围栏内容里夹带 <svg/onload=...> 之类的 HTML 注入。
    return '<div class="mermaid" data-mermaid-src="' + encodeURIComponent(codeText) + '">' + escapeHtml(codeText) + '</div>';
  }
  
  var langLabel = codeLang ? '<span class="code-lang-label">' + escapeHtml(codeLang) + '</span>' : '';
  var langAttr = codeLang ? ' data-lang="' + escapeAttr(codeLang) + '"' : '';
  var langClass = codeLang ? ' class="language-' + escapeAttr(codeLang) + '"' : '';
  var highlightedCode = '';
  
  // 尝试使用 highlight.js 进行语法高亮
  if (_hljsLoaded && window.hljs && codeLang) {
    try {
      var result = codeLang && window.hljs.getLanguage(codeLang)
        ? window.hljs.highlight(codeText, { language: codeLang, ignoreIllegals: true })
        : window.hljs.highlightAuto(codeText);
      highlightedCode = result.value;
      langClass = ' class="hljs language-' + escapeAttr(codeLang) + '"';
    } catch (e) {
      highlightedCode = escapeHtml(codeText);
    }
  } else {
    highlightedCode = escapeHtml(codeText);
    // 首次渲染后异步加载 hljs
    if (!_hljsLoading) loadHighlightJS();
  }
  
  return '<pre class="md-fences"' + langAttr + '>' + langLabel + '<code' + langClass + '>' + highlightedCode + '</code></pre>\n';
};

// 给标题添加 id 用于 TOC 跳转（任务6）
// 兼容 marked v15 对象签名 {tokens, depth} 和旧版位置签名 (text, level)
renderer.heading = function(text, level) {
  var headingHtml, headingLevel;
  if (typeof text === 'object' && text !== null) {
    headingLevel = text.depth || 1;
    headingHtml = this.parser.parseInline(text.tokens);
  } else {
    headingLevel = level;
    headingHtml = text;
  }
  // 注意：headingHtml 是已渲染的 HTML，内联代码中的特殊字符会被转义为实体，
  // 例如 `> [!TYPE]` 会变成 &gt; [!TYPE]。若直接据此生成 slug，&gt; 里的 g/t
  // 会被当作单词字符，导致标题 id 混入 "gt-" 前缀，与 TOC / 锚点（基于原始
  // markdown 文本生成、无实体）的 slug 不一致，从而无法跳转。
  // 因此必须先解码 HTML 实体，再去标签，最后统一按 slug 规则生成。
  var slug = slugifyHtml(headingHtml);
  return '<h' + headingLevel + ' id="' + slug + '">' + headingHtml + '</h' + headingLevel + '>\n';
};

// 将已渲染的 HTML 标题文本转换为与 TOC/锚点一致的 slug：
// 先解码 HTML 实体（&gt; → > 等），再去标签，最后按统一规则规范化。
function slugifyHtml(html) {
  var plain = decodeHtmlEntities(html).replace(/<[^>]+>/g, '');
  return slugifyText(plain);
}

// 纯文本 → slug（与 TOC、内部锚点链接的算法保持一致）
function slugifyText(text) {
  return String(text).toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
    .replace(/^-|-$/g, '');
}

// 原始 markdown 标题文本 → slug（用于 TOC / 悬浮目录 / 导出目录的锚点）。
// 必须与 renderer.heading 生成的 hN id 完全一致，否则 TOC 点击无法跳转。
// renderer.heading 的算法是：渲染 HTML → 解码实体 → 去标签 → slugifyText；
// 在原始 markdown 文本层面，等价的预处理是：先剥掉行内 markdown 链接的
// 链接地址部分（[text](url) → text，[text] → text），再 slugifyText。
// 否则标题里含 [链接](url) 时，TOC 的 slug 会混入括号/url，与预览 hN id 不符。
function slugifyTitle(rawTitle) {
  var text = String(rawTitle == null ? '' : rawTitle).trim();
  // 剥掉行内链接：[显示文字](url) / [显示文字][ref] / [显示文字] 只保留显示文字
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');   // [text](url) -> text
  text = text.replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1');   // [text][ref] -> text
  text = text.replace(/\[([^\]]*)\]/g, '$1');             // 裸 [text] -> text
  // 同步处理自动链接 <url> 与强调符号 ** / == 等（slug 中本就会被非词字符规则忽略，
  // 但保留显示文字以免丢失 CJK/单词字符）
  text = text.replace(/<[^>]+>/g, '');
  return slugifyText(text);
}

// 从已渲染的 HTML 片段中提取纯文本（用于目录项 tooltip title 等）。
function textFromHtml(html) {
  return decodeHtmlEntities(String(html == null ? '' : html).replace(/<[^>]+>/g, ''));
}

// 解码常见 HTML 实体（命名 + 十进制/十六进制数字实体）
function decodeHtmlEntities(str) {
  if (typeof str !== 'string') return str;
  var named = {
    gt: '>', lt: '<', amp: '&', quot: '"', apos: "'", nbsp: ' ',
    hellip: '…', mdash: '—', ndash: '–', copy: '©', reg: '®'
  };
  return str.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, function(m, ent) {
    if (ent.charAt(0) === '#') {
      var code;
      try {
        code = ent.charAt(1) === 'x' || ent.charAt(1) === 'X'
          ? parseInt(ent.substring(2), 16)
          : parseInt(ent.substring(1), 10);
        if (!isNaN(code)) return String.fromCodePoint(code);
      } catch (e) { /* 忽略无效编码，保留原样 */ }
      return m;
    }
    return named[ent] !== undefined ? named[ent] : m;
  });
}

// 内部锚点容错跳转：仅保留 字母数字_ 与 CJK，去掉空格/标点/括号/连字符等，
// 用于把写法不一致的内部锚点（如 [#目录锚点跳转测试] 指向「目录（锚点跳转测试）」）
// 以及大小写/空格差异（如 [#github-警告框] 指向「GitHub 警告框」）匹配到正确标题。
function anchorLooseKey(s) {
  return decodeURIComponent(String(s == null ? '' : s)).toLowerCase().replace(/[^\w\u4e00-\u9fa5]/g, '');
}
// 收集容器内所有带 id 的标题，建立 精确id -> true 与 宽松key -> id 两套索引
function buildAnchorIndex(root) {
  var exact = {}, loose = {};
  var heads = root.querySelectorAll('h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]');
  for (var i = 0; i < heads.length; i++) {
    var id = heads[i].id;
    if (!id) continue;
    exact[id] = true;
    var k = anchorLooseKey(heads[i].textContent);
    if (!loose[k]) loose[k] = id;
  }
  return { exact: exact, loose: loose };
}
// 解析内部锚点：精确 id → 同算法 slug → 宽松 key 匹配；找不到返回 null
function resolveAnchorId(anchor, index) {
  if (index.exact[anchor]) return anchor;
  var slug = slugifyText(decodeURIComponent(anchor));
  if (index.exact[slug]) return slug;
  var k = anchorLooseKey(anchor);
  if (index.loose[k]) return index.loose[k];
  return null;
}
// 修正容器内的内部锚点链接，使其指向真实存在的标题 id（容错匹配）
function fixInternalAnchors(root) {
  if (!root) return;
  var index = buildAnchorIndex(root);
  var links = root.querySelectorAll('a[href^="#"]');
  for (var i = 0; i < links.length; i++) {
    var a = links[i];
    var href = a.getAttribute('href') || '';
    var anchor = href.substring(1);
    if (!anchor) continue;
    var real = resolveAnchorId(anchor, index);
    if (real && real !== anchor) a.setAttribute('href', '#' + real);
  }
}
// 覆盖 link renderer，处理内部锚点链接（兼容带空格的标题写法）
renderer.link = function(token) {
  var href, title, tokens;
  if (typeof token === 'object' && token !== null) {
    href = token.href || '';
    title = token.title || null;
    tokens = token.tokens || [];
  } else {
    href = arguments[0] || '';
    title = arguments[1] || null;
    tokens = arguments[2] || [];
  }

  // 对内部锚点应用与 heading 相同的 slug 规则，使 [锚点](#标题 123) 能正确跳转
  if (href.charAt(0) === '#') {
    var anchor = href.substring(1);
    var slug = decodeURIComponent(anchor).toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
      .replace(/^-|-$/g, '');
    href = '#' + slug;
  } else {
    // 外部链接保持 encodeURI 行为
    try {
      href = encodeURI(href).replace(/%25/g, '%');
    } catch (e) {
      return this.parser.parseInline(tokens);
    }
  }

  var text = this.parser.parseInline(tokens);
  var out = '<a href="' + href + '"';
  if (title) {
    out += ' title="' + title.replace(/"/g, '&quot;') + '"';
  }
  if (href.charAt(0) !== '#' && href.indexOf('javascript:') !== 0) {
    out += ' target="_blank" rel="noopener noreferrer"';
  }
  out += '>' + text + '</a>';
  return out;
};

renderer.table = function(token) {
  var header = '', body = '', row = '', cell, i, j;
  var headerTokens = token.header || [];
  var rowsTokens = token.rows || [];
  for (i = 0; i < headerTokens.length; i++) {
    row += this.tablecell(headerTokens[i]);
  }
  header += this.tablerow({text: row});
  for (i = 0; i < rowsTokens.length; i++) {
    var rowTokens = rowsTokens[i];
    row = '';
    for (j = 0; j < rowTokens.length; j++) {
      row += this.tablecell(rowTokens[j]);
    }
    body += this.tablerow({text: row});
  }
  if (body) {
    body = '<tbody>' + body + '</tbody>';
  }
  return '<div class="table-scroll-wrapper"><table>\n<thead>\n' + header + '</thead>\n' + body + '\n</table>\n</div>';
};

// 围栏闭合判定：同类字符且长度 ≥ 开栏（CommonMark 允许用更长围栏闭合）。
// 旧实现要求严格等长，```` 开 ``` 关时状态机卡死、后续标题全部丢失。
function isFenceClose(line, open) {
  var t = line.trim();
  if (!open || !t) return false;
  var ch = open.charAt(0);
  if (t.length < open.length) return false;
  for (var i = 0; i < t.length; i++) if (t.charAt(i) !== ch) return false;
  return true;
}

// 从文本中提取标题，排除 fenced/indented 代码块内的内容
// 围栏开/闭状态转移（extractHeadings / getEditorHeadings 共用，消除重复状态机）
function fenceDelimiter(line, st) {
  var m = line.match(/^(```+|~~~+)/);
  if (!m) return false;
  if (!st.inFenced) { st.inFenced = true; st.fenceChar = m[1]; }
  else if (isFenceClose(line, st.fenceChar)) { st.inFenced = false; st.fenceChar = ''; }
  return true;
}

function extractHeadings(text) {
  var lines = text.split('\n');
  var result = [];
  var st = { inFenced: false, fenceChar: '' };

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (fenceDelimiter(line, st)) continue;

    if (!st.inFenced && !line.match(/^( {4}|\t)/)) {
      var headingMatch = line.match(/^#{1,6}\s+.+$/);
      if (headingMatch) {
        result.push(line);
      }
    }
  }

  return result.length > 0 ? result : null;
}

// 处理 ==高亮== —— 跳过代码块（fenced/indented）和行内代码（反引号）内的内容
function processHighlight(text) {
  var lines = text.split('\n');
  var result = [];
  var inFencedBlock = false;
  var fenceChar = '';

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var inInlineCode = false;

    if (inFencedBlock) {
      var fenceMatch = line.match(/^(```+|~~~+)/);
      if (fenceMatch && isFenceClose(line, fenceChar)) {
        inFencedBlock = false;
        fenceChar = '';
      }
      result.push(line);
      continue;
    }

    var fenceStart = line.match(/^(```+|~~~+)/);
    if (fenceStart) {
      inFencedBlock = true;
      fenceChar = fenceStart[1];
      result.push(line);
      continue;
    }

    if (line.match(/^( {4}|\t)/)) {
      result.push(line);
      continue;
    }

    var processedLine = '';
    var escaped = false;
    for (var j = 0; j < line.length; j++) {
      var char = line[j];
      
      if (escaped) {
        processedLine += char;
        escaped = false;
        continue;
      }
      
      if (char === '\\') {
        escaped = true;
        processedLine += char;
        continue;
      }
      
      if (char === '`') {
        inInlineCode = !inInlineCode;
        processedLine += char;
        continue;
      }

      if (!inInlineCode && char === '=' && j + 1 < line.length && line[j + 1] === '=') {
        var nextContentStart = j + 2;
        var contentEnd = line.indexOf('==', nextContentStart);
        while (contentEnd !== -1 && contentEnd > 0 && line[contentEnd - 1] === '\\') {
          contentEnd = line.indexOf('==', contentEnd + 2);
        }
        if (contentEnd !== -1) {
          var content = line.substring(nextContentStart, contentEnd);
          if (content.length > 0) {
            processedLine += '<mark>' + content + '</mark>';
            j = contentEnd + 1;
            continue;
          }
        }
      }

      processedLine += char;
    }

    result.push(processedLine);
  }

  return result.join('\n');
}

var _mathExpressions = [];

function processMath(text) {
  _mathExpressions = [];
  
  var lines = text.split('\n');
  var result = [];
  var inFencedBlock = false;
  var fenceChar = '';
  var inBlockMath = false;
  var blockMathLines = [];

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];

    if (inFencedBlock) {
      var fenceMatch = line.match(/^(```+|~~~+)/);
      if (fenceMatch && isFenceClose(line, fenceChar)) {
        inFencedBlock = false;
        fenceChar = '';
      }
      result.push(line);
      continue;
    }

    var fenceStart = line.match(/^(```+|~~~+)/);
    if (fenceStart) {
      inFencedBlock = true;
      fenceChar = fenceStart[1];
      result.push(line);
      continue;
    }

    if (inBlockMath) {
      var blockEnd = line.indexOf('$$');
      while (blockEnd !== -1 && blockEnd > 0 && line[blockEnd - 1] === '\\') {
        blockEnd = line.indexOf('$$', blockEnd + 2);
      }
      if (blockEnd !== -1) {
        blockMathLines.push(line.substring(0, blockEnd));
        var mathContent = blockMathLines.join('\n');
        _mathExpressions.push({ type: 'block', content: mathContent });
        result.push('<div data-math-ph="b' + (_mathExpressions.length - 1) + '"></div>');
        inBlockMath = false;
        blockMathLines = [];
        
        var remaining = line.substring(blockEnd + 2);
        if (remaining.trim()) {
          result.push(remaining);
        }
      } else {
        blockMathLines.push(line);
      }
      continue;
    }

    // 在行内查找 $$ 块公式起始位置，但跳过被反引号（行内代码）包围的位置，
    // 否则会把表格单元格 / 代码内的 $$ 误判为块公式，插入块级占位符破坏结构。
    function isInInlineCode(str, pos) {
      var cnt = 0;
      for (var p = 0; p < pos; p++) {
        if (str[p] === '\\') { p++; continue; }
        if (str[p] === '`') cnt++;
      }
      return cnt % 2 === 1;
    }
    var blockStart = -1;
    var _search = 0;
    while (true) {
      var _idx = line.indexOf('$$', _search);
      if (_idx === -1) break;
      if (_idx > 0 && line[_idx - 1] === '\\') { _search = _idx + 2; continue; }
      if (isInInlineCode(line, _idx)) { _search = _idx + 2; continue; }
      blockStart = _idx;
      break;
    }
    if (blockStart !== -1 && !line.match(/^( {4}|\t)/)) {
      var beforeBlock = line.substring(0, blockStart);
      var afterStart = line.substring(blockStart + 2);
      var sameLineEnd = afterStart.indexOf('$$');
      
      if (sameLineEnd !== -1) {
        var mathContent = afterStart.substring(0, sameLineEnd);
        var afterBlock = afterStart.substring(sameLineEnd + 2);
        if (mathContent.length > 0) {
          if (beforeBlock.trim() || afterBlock.trim()) {
            // 同一行内 $$...$$ 前后还有其它内容（常见于表格单元格），
            // 必须作为行内公式处理；否则块级占位符会切断表格/段落结构。
            _mathExpressions.push({ type: 'inline', content: mathContent });
            if (beforeBlock.trim()) result.push(beforeBlock);
            result.push('<span data-math-ph="i' + (_mathExpressions.length - 1) + '"></span>');
            if (afterBlock.trim()) result.push(afterBlock);
          } else {
            _mathExpressions.push({ type: 'block', content: mathContent });
            result.push('<div data-math-ph="b' + (_mathExpressions.length - 1) + '"></div>');
          }
        } else {
          if (beforeBlock.trim()) result.push(beforeBlock);
          if (afterBlock.trim()) result.push(afterBlock);
        }
        continue;
      }
      
      if (!beforeBlock.trim() && !afterStart.trim()) {
        var foundPair = false;
        for (var k = i + 1; k < lines.length; k++) {
          if (lines[k].match(/^(```+|~~~+)/)) break;
          var pairIndex = lines[k].indexOf('$$');
          while (pairIndex !== -1 && pairIndex > 0 && lines[k][pairIndex - 1] === '\\') {
            pairIndex = lines[k].indexOf('$$', pairIndex + 2);
          }
          if (pairIndex !== -1) {
            foundPair = true;
            break;
          }
        }
        
        if (foundPair) {
          inBlockMath = true;
          blockMathLines = [];
          continue;
        }
      }
      
      result.push(line);
      continue;
    }

    if (line.match(/^( {4}|\t)/)) {
      result.push(line);
      continue;
    }

    var processedLine = '';
    var inInlineCode = false;
    var escaped = false;
    
    for (var j = 0; j < line.length; j++) {
      var char = line[j];
      
      if (escaped) {
        processedLine += char;
        escaped = false;
        continue;
      }
      
      if (char === '\\') {
        escaped = true;
        processedLine += char;
        continue;
      }
      
      if (char === '`') {
        inInlineCode = !inInlineCode;
        processedLine += char;
        continue;
      }

      if (!inInlineCode && char === '$' && j + 1 < line.length && line[j + 1] !== '$') {
        var contentEnd = line.indexOf('$', j + 1);
        while (contentEnd !== -1 && contentEnd > 0 && line[contentEnd - 1] === '\\') {
          contentEnd = line.indexOf('$', contentEnd + 1);
        }
        if (contentEnd !== -1) {
          var content = line.substring(j + 1, contentEnd);
          if (content.length > 0 && !content.includes('$')) {
            _mathExpressions.push({ type: 'inline', content: content });
            processedLine += '<span data-math-ph="i' + (_mathExpressions.length - 1) + '"></span>';
            j = contentEnd;
            continue;
          }
        }
      }

      processedLine += char;
    }
    result.push(processedLine);
  }
  
  if (inBlockMath && blockMathLines.length > 0) {
    _mathExpressions.push({ type: 'block', content: blockMathLines.join('\n') });
    result.push('<div data-math-ph="b' + (_mathExpressions.length - 1) + '"></div>');
  }
  
  return result.join('\n');
}

// 将标题文本渲染为 HTML（用于目录/锚点显示），与预览区标题保持视觉一致；
// 注意：slug 必须基于原始 markdown 文本生成，才能与标题 id 一致、正确跳转。
// 预览区的标题会先经 preprocessMarkdown 处理（含 processHighlight 将 ==高亮==
// 转为 <mark>），因此这里也要先走 processHighlight，再用 marked.parseInline 渲染，
// 否则目录会显示字面 "==高亮==" 而预览区是高亮，两者不一致。
function renderTocTitle(title) {
  var html = title;
  if (typeof processHighlight === 'function') {
    try { html = processHighlight(title); } catch (e) { /* 失败则保留原文本 */ }
  }
  if (typeof marked !== 'undefined' && typeof marked.parseInline === 'function') {
    try {
      return marked.parseInline(html);
    } catch (e) { /* 解析失败时回退为处理后的文本 */ }
  }
  return html;
}

// 标题内若含 markdown 链接（如 [文本](url)），renderTocTitle 会渲染出真实 <a>。
// 在 TOC / 悬浮目录 / 导出目录中，标题本身已被外层 <a href="#slug"> 包裹用于
// 锚点跳转；若保留内层 <a>，则形成 <a> 嵌套，不仅非法，还会破坏样式与跳转。
// 因此把目录里的内层 <a> 降级为不可点击的 <span class="toc-inner-link">，仅保留
// 显示文本与 code 等格式，让目录项样式统一、锚点稳定。
function neutralizeTocLinks(html) {
  return String(html == null ? '' : html)
    .replace(/<a\b[^>]*>/gi, '<span class="toc-inner-link">')
    .replace(/<\/a>/gi, '</span>');
}

// 生成 TOC HTML（任务6）
function generateTOC(fullText) {
  var headings = extractHeadings(fullText);
  if (!headings) return '<div class="toc"></div>';

  var tocHtml = '<div class="toc"><ul>';
  headings.forEach(function(h) {
    var level = h.match(/^#+/)[0].length;
    var title = h.replace(/^#+\s+/, '').replace(/[#]+$/, '').trim();
    var slug = slugifyTitle(title);
    // 标题内的真实 markdown 链接在目录中需降级为不可点击文本，避免 <a> 嵌套
    // 破坏样式与锚点跳转。
    var inner = neutralizeTocLinks(renderTocTitle(title));
    var linkTitle = textFromHtml(inner).replace(/"/g, '&quot;');
    tocHtml += '<li class="toc-level-' + level + '"><a href="#' + slug + '" title="' + linkTitle + '">' + inner + '</a></li>';
  });
  tocHtml += '</ul></div>';
  return tocHtml;
}

// marked 的 heading renderer 只按标题文本生成 id，重名标题会得到完全相同的 id：
// 导出 HTML 的悬浮目录、正文里的 [TOC] 锚点因此全部跳到第一个同名标题。渲染完成后
// 按出现顺序给重名标题追加 -1/-2（并避开页面上已有的 id），同时把 [TOC] 生成的链接
// 改写到唯一 id。映射表供悬浮目录与跳转函数复用。
var _headingIdMap = Object.create(null);
var HEADING_ID_SELECTOR = 'h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]';

function uniqueHeadingId(base, used) {
  var n = 1;
  var candidate = base + '-' + n;
  while (used[candidate]) {
    n++;
    candidate = base + '-' + n;
  }
  return candidate;
}

function normalizeHeadingIds(root) {
  _headingIdMap = Object.create(null);
  if (!root) return _headingIdMap;

  var used = Object.create(null);
  var allIds = root.querySelectorAll('[id]');
  for (var i = 0; i < allIds.length; i++) {
    var el = allIds[i];
    // 标题自身的 id 会重新分配；这里只记录非标题元素占用的 id，防止后缀撞车
    if (el.id && !el.matches(HEADING_ID_SELECTOR)) used[el.id] = true;
  }

  var heads = root.querySelectorAll(HEADING_ID_SELECTOR);
  for (var j = 0; j < heads.length; j++) {
    var h = heads[j];
    var base = h.id;
    if (!base) continue;
    var ids = _headingIdMap[base] || (_headingIdMap[base] = []);
    if (ids.length === 0 && !used[base]) {
      h.id = base;
    } else {
      h.id = uniqueHeadingId(base, used);
    }
    used[h.id] = true;
    ids.push(h.id);
  }

  // [TOC] 按源码标题顺序生成，href 仍是原始 slug；在每个目录块内按出现顺序
  // 改写到唯一 id，保证第二个「Thinking」跳到第二个标题。
  var tocs = root.querySelectorAll('.toc');
  for (var t = 0; t < tocs.length; t++) {
    var cursors = Object.create(null);
    var links = tocs[t].querySelectorAll('a[href^="#"]');
    for (var k = 0; k < links.length; k++) {
      var a = links[k];
      var anchor = (a.getAttribute('href') || '').substring(1);
      var mapped = _headingIdMap[anchor];
      if (!mapped) continue;
      var pos = cursors[anchor] || 0;
      if (pos < mapped.length) a.setAttribute('href', '#' + mapped[pos]);
      cursors[anchor] = pos + 1;
    }
  }
  return _headingIdMap;
}

// 去重后标题 id 可能是 slug 或 slug-N；判断某个 id 是否属于同一 slug 的某次出现
function isHeadingIdForSlug(id, slug) {
  if (id === slug) return true;
  var ids = _headingIdMap[slug];
  return !!(ids && ids.indexOf(id) !== -1);
}

function processAlerts(text) {
  var alertTypes = ['note', 'tip', 'warning', 'caution', 'important'];
  var alertIcons = {
    note: '📝',
    tip: '💡',
    warning: '⚠️',
    caution: '🚧',
    important: '❗'
  };
  var alertTitles = {
    note: 'Note',
    tip: 'Tip',
    warning: 'Warning',
    caution: 'Caution',
    important: 'Important'
  };
  
  function splitAlertContent(content) {
    // 块内的空引用行（如 "> [!NOTE]" 后紧跟的空 "> " 行）只是块内换行，
    // 并非结束边界；正则已通过负向先行断言在遇到下一个 >[!TYPE] 时停止，
    // 因此此处只需把所有 > 行合并后统一去除 ">" 前缀即可。
    var lines = content.split('\n');
    var alertLines = [];
    for (var i = 0; i < lines.length; i++) {
      alertLines.push(lines[i]);
    }
    return {
      alertContent: alertLines.join('\n').replace(/^>\s*/gm, '').trim(),
      remaining: ''
    };
  }

  // 将 alert 内部内容渲染为 HTML。
  // 注意：alert 整体是原始 HTML <div>，marked 不会解析其内部 markdown，
  // 因此必须在此处先调用 marked 把 **加粗** / `代码` / 列表等渲染成 HTML，
  // 否则这些内容会以字面文本显示。
  function renderAlertInner(md) {
    if (typeof marked !== 'undefined' && typeof marked.parse === 'function') {
      return marked.parse(md);
    }
    return md;
  }
  
  // 处理 > [!NOTE] 格式
  // 内容组用负向先行断言，遇到下一个 > [!TYPE] 警报标记即停止，
  // 否则贪婪匹配会把后续多个警报吞进同一个块，导致只有第一个被渲染成 alert
  var alertRegex1 = /^>\s*\[!(NOTE|TIP|WARNING|CAUTION|IMPORTANT)\]\s*\n((?:>(?!\s*\[!(?:NOTE|TIP|WARNING|CAUTION|IMPORTANT)\])[^\n]*\n?)*)/gim;
  text = text.replace(alertRegex1, function(match, type, content) {
    var lowerType = type.toLowerCase();
    if (alertTypes.indexOf(lowerType) === -1) return match;
    var icon = alertIcons[lowerType] || '📌';
    var title = alertTitles[lowerType] || type;
    var parts = splitAlertContent(content);
    var result = '<div class="alert alert-' + lowerType + '"><div class="alert-title">' + icon + ' ' + title + '</div><div class="alert-content">' + renderAlertInner(parts.alertContent) + '</div></div>';
    if (parts.remaining) {
      result += '\n\n' + parts.remaining;
    }
    return result + '\n';
  });
  
  // 处理 > **Note** 格式
  // 同正则1：内容组遇下一个 > **Title** 警报标记即停止
  var alertRegex2 = /^>\s*\*\*(Note|Tip|Warning|Caution|Important)\*\*\s*\n((?:>(?!\s*\*\*(?:Note|Tip|Warning|Caution|Important)\*\*)[^\n]*\n?)*)/gim;
  text = text.replace(alertRegex2, function(match, title, content) {
    var lowerTitle = title.toLowerCase();
    if (alertTypes.indexOf(lowerTitle) === -1) return match;
    var icon = alertIcons[lowerTitle] || '📌';
    var parts = splitAlertContent(content);
    var result = '<div class="alert alert-' + lowerTitle + '"><div class="alert-title">' + icon + ' ' + title + '</div><div class="alert-content">' + renderAlertInner(parts.alertContent) + '</div></div>';
    if (parts.remaining) {
      result += '\n\n' + parts.remaining;
    }
    return result + '\n';
  });
  
  return text;
}

var _footnoteDefinitions = {};
var _footnoteOrder = [];

function processFootnotes(text) {
  _footnoteDefinitions = {};
  _footnoteOrder = [];
  
  var lines = text.split('\n');
  var i = 0;
  
  while (i < lines.length) {
    var line = lines[i];
    var defMatch = line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
    if (defMatch) {
      var id = defMatch[1];
      var content = defMatch[2];
      
      i++;
      while (i < lines.length) {
        var nextLine = lines[i];
        if (nextLine.match(/^\s{2,}/) || nextLine.match(/^\t/)) {
          content += '\n' + nextLine.trim();
          i++;
        } else {
          break;
        }
      }
      
      if (!_footnoteDefinitions[id]) {
        _footnoteDefinitions[id] = content.trim();
        _footnoteOrder.push(id);
      }
    } else {
      i++;
    }
  }
  
  var result = [];
  i = 0;
  while (i < lines.length) {
    var line = lines[i];
    var defMatch2 = line.match(/^\[\^([^\]]+)\]:\s*/);
    if (defMatch2) {
      i++;
      while (i < lines.length) {
        var nextLine = lines[i];
        if (nextLine.match(/^\s{2,}/) || nextLine.match(/^\t/)) {
          i++;
        } else {
          break;
        }
      }
      continue;
    }
    
    var processedLine = line;
    var refRegex = /\[\^([^\]]+)\]/g;
    processedLine = processedLine.replace(refRegex, function(match, id) {
      if (!_footnoteDefinitions[id]) return match;
      return '{{FN_REF:' + id + '}}';
    });
    
    result.push(processedLine);
    i++;
  }
  
  var resultText = result.join('\n');
  resultText = resultText.replace(/\n{3,}/g, '\n\n');
  
  return resultText;
}

function renderFootnotesInPreview() {
  if (_footnoteOrder.length === 0) return;
  
  var preview = document.getElementById('preview');
  if (!preview) return;
  
  // 清理旧的脚注列表（不清理 tooltip，由 initFootnoteInteraction 管理）
  var oldFootnotes = preview.querySelector('.footnotes');
  if (oldFootnotes) oldFootnotes.remove();
  
  // 使用 DOM 遍历替换占位符，避免 innerHTML 破坏事件监听器
  var walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT, null, false);
  var textNodes = [];
  while (walker.nextNode()) {
    textNodes.push(walker.currentNode);
  }
  
  textNodes.forEach(function(node) {
    var text = node.textContent;
    var changed = false;
    
    // 使用全局替换，处理所有匹配的脚注引用
    var regex = /\{\{FN_REF:([^}]+)\}\}/g;
    var newText = text.replace(regex, function(match, id) {
      var idx = _footnoteOrder.indexOf(id);
      if (idx === -1) return match;
      changed = true;
      return '{{FN_REF_REPLACED:' + id + ':' + (idx + 1) + '}}';
    });
    
    if (changed) {
      node.textContent = newText;
    }
  });
  
  // 第二轮：将标记替换为 HTML，循环处理直到没有更多匹配
  // 记录每个脚注ID的引用索引，用于生成唯一ID
  var refIndexMap = {};
  var hasMore = true;
  while (hasMore) {
    hasMore = false;
    var walker2 = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT, null, false);
    var textNodes2 = [];
    while (walker2.nextNode()) {
      textNodes2.push(walker2.currentNode);
    }
    
    for (var i = 0; i < textNodes2.length; i++) {
      var node = textNodes2[i];
      var text = node.textContent;
      var match = text.match(/\{\{FN_REF_REPLACED:([^}]+):(\d+)\}\}/);
      if (match) {
        hasMore = true;
        var id = match[1];
        var index = match[2];
        // 使用 indexOf 定位第一个匹配，避免 split 拆掉同 ID 的后续出现
        var mIdx = text.indexOf(match[0]);
        var partBefore = mIdx > 0 ? text.substring(0, mIdx) : '';
        var partAfter = text.substring(mIdx + match[0].length);
        var parent = node.parentNode;
        
        if (partBefore) {
          parent.insertBefore(document.createTextNode(partBefore), node);
        }
        
        // 获取该ID的引用索引并递增
        var refIdx = refIndexMap[id] || 0;
        refIndexMap[id] = refIdx + 1;
        
        var sup = document.createElement('sup');
        sup.id = 'fnref-' + id + '-' + refIdx;
        var a = document.createElement('a');
        a.href = '#fn-' + id;
        a.className = 'footnote-ref';
        a.setAttribute('data-footnote-id', id);
        a.setAttribute('data-index', refIdx);
        a.textContent = '[' + index + ']';
        sup.appendChild(a);
        parent.insertBefore(sup, node);
        
        if (partAfter) {
          parent.insertBefore(document.createTextNode(partAfter), node);
        }
        
        parent.removeChild(node);
        break; // 重新开始遍历
      }
    }
  }
  
  // 检查是否有脚注引用
  var refs = preview.querySelectorAll('.footnote-ref');
  if (refs.length === 0) return;
  
  // 添加脚注列表
  var footnotesDiv = document.createElement('div');
  footnotesDiv.className = 'footnotes';
  footnotesDiv.innerHTML = '<hr><ol></ol>';
  var ol = footnotesDiv.querySelector('ol');
  
  _footnoteOrder.forEach(function(id, idx) {
    var li = document.createElement('li');
    li.id = 'fn-' + id;
    li.className = 'footnote-item';
    
    var contentSpan = document.createElement('span');
    contentSpan.className = 'footnote-content';
    // 使用 marked.parse 解析脚注内容，支持 Markdown 格式
    contentSpan.innerHTML = marked.parse(_footnoteDefinitions[id], { renderer: renderer });
    
    li.appendChild(contentSpan);
    
    // 根据该ID的引用次数生成对应数量的返回链接
    var refCount = refIndexMap[id] || 0;
    for (var i = 0; i < refCount; i++) {
      var backLink = document.createElement('a');
      backLink.href = '#fnref-' + id + '-' + i;
      backLink.className = 'footnote-backref';
      backLink.setAttribute('data-footnote-ref', id);
      backLink.setAttribute('data-index', i);
      backLink.innerHTML = '↩';
      li.appendChild(backLink);
    }
    
    ol.appendChild(li);
  });
  
  preview.appendChild(footnotesDiv);
  
  // 初始化全局脚注交互（通过 initFootnoteInteraction 处理）
}

// 预处理 Markdown：剥离 YAML、处理 [TOC] 和 ==高亮==（任务6/10）
function preprocessMarkdown(text) {
  // 剥离 YAML front matter（任务10）
  text = text.replace(/^---\n[\s\S]*?\n---\n?/, '');

  // 处理脚注（必须在其他处理之前执行，避免脚注定义被修改）
  text = processFootnotes(text);

  // 处理 [TOC] - 生成目录（任务6）
  var tocRegex = /^\[TOC\]$/gm;
  if (tocRegex.test(text)) {
    text = text.replace(tocRegex, function() {
      return generateTOC(text);
    });
  }

  // 预处理内部锚点链接：将带空格的锚点 href 转换为 slug 格式，使 marked.js 能正确解析。
  // 注意：链接标题（如 "前往警告框测试"）必须与锚点分离，仅对锚点做 slug 化，标题原样保留，
  // 否则标题会被一起拼进 href（如 #github-警告框-前往警告框测试）。
  text = text.replace(/\]\(#([^)]+?)(\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\)/g, function(match, anchor, title) {
    var slug = decodeURIComponent(anchor).toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
      .replace(/^-|-$/g, '');
    var titlePart = title ? title : '';
    return '](#' + slug + titlePart + ')';
  });

  // 处理 ==高亮==（任务6）—— 跳过代码块内的内容
  text = processHighlight(text);

  // 处理公式：使用 HTML 注释作为占位符（marked.js 不会处理注释）
  text = processMath(text);

  // 处理 GitHub 风格警报框
  text = processAlerts(text);

  return text;
}

// ===== 多文档标签页（v1.15.0）=====
// 单编辑器 + 状态换入换出：每个标签持有独立的内容、文件名、撤销/重做栈、
// 远程基准与只读态、滚动位置；主题/语言/视图偏好等仍全局共享。
var _tabs = [];
var _activeTabId = null;
var _tabSeq = 0;
var _tabsBootDone = false;   // 视图模式变量完成初始化后才允许切标签时改视图
var _tabsPersistTimer = null;
var _tabsStorageWarned = false;
var _lastPersistedActiveId = null; // 最近一个「非临时」活动标签，供临时标签激活时保持存档指针不变

var TAB_ICON_DOC = '<svg width="12" height="12" viewBox="0 0 20 20" fill="none"><path d="M4 2h8.5L16 5.5V17a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 2v4h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
var TAB_ICON_LINK = '<svg width="12" height="12" viewBox="0 0 20 20" fill="none"><path d="M8.5 11.5a3.5 3.5 0 0 0 5 .3l2.5-2.5a3.5 3.5 0 0 0-5-5L9.6 5.7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M11.5 8.5a3.5 3.5 0 0 0-5-.3L4 10.7a3.5 3.5 0 0 0 5 5l1.4-1.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
var TAB_ICON_LOCK = '<svg width="12" height="12" viewBox="0 0 20 20" fill="none"><rect x="4.5" y="8.5" width="11" height="8" rx="1.5" stroke="currentColor" stroke-width="1.5"/><path d="M7 8.5V6a3 3 0 0 1 6 0v2.5" stroke="currentColor" stroke-width="1.5"/></svg>';

function _newTabId() { return 't' + (++_tabSeq) + '_' + Date.now().toString(36); }
function _tabById(id) {
  for (var i = 0; i < _tabs.length; i++) if (_tabs[i].id === id) return _tabs[i];
  return null;
}
function _activeTab() { return _tabById(_activeTabId); }

/** 把编辑器当前 live 状态结算进活动标签（切换/关闭/持久化前调用） */
function _captureActiveTab() {
  var tab = _activeTab();
  if (!tab) return;
  flushUndoPoint();
  tab.content = editor.value;
  tab.undo = _undoStack.slice();
  tab.redo = _redoStack.slice();
  tab.editorScroll = editor.scrollTop;
  tab.previewScroll = previewPanel.scrollTop;
}

// 工具栏与标签栏共用同一个显示名解析，兼容历史标签只有 openedName 的情况。
// 不能再回退到 window._openedFileName：那是全局“当前导出名”，会让空白标签
// 显示成上一次打开的文件名，点开后又变回“未命名”。
function tabDisplayName(tab) {
  if (!tab) return t('unnamed');
  return tab.name || tab.openedName || t('unnamed');
}

/** 把标签状态换入编辑器。视图模式仅在启动完成后处理（_viewMode 声明在后方） */
function _restoreTab(tab) {
  editor.value = tab.content;
  editor.readOnly = !!tab.ro;
  var displayName = tabDisplayName(tab);
  fileNameEl.textContent = tab.ro ? displayName + ' · ' + t('readOnly') : displayName;
  window._openedFileName = tab.openedName || (tab.name || '').replace(/\.(md|markdown|txt|text)$/i, '');
  if (tab.remoteUrl) {
    try {
      var b = remoteBaseOf(new URL(tab.remoteUrl, location.href));
      _remoteBase = b.base;
      _remoteRoot = b.root;
    } catch (e) { _remoteBase = ''; _remoteRoot = ''; }
    _remoteReadOnly = !!tab.ro;
  } else {
    resetRemoteState();
  }
  if (_undoDebounce) { clearTimeout(_undoDebounce); _undoDebounce = null; }
  _undoStack = (tab.undo && tab.undo.length) ? tab.undo.slice() : [tab.content];
  _redoStack = tab.redo ? tab.redo.slice() : [];
  _lastContent = tab.content;
  if (_tabsBootDone) {
    // 只读标签强制仅预览；不写 localStorage，不改用户的视图偏好
    _viewMode = tab.ro ? 'preview' : (storeGet('kattybb-view-mode') || 'split');
    applyViewMode();
  }
}

// 标签拖动排序：HTML5 DnD 只在桌面浏览器中生效，不影响移动端点击查看
var _tabDragId = null;
var _suppressTabClick = false;

function tabIndexById(id) {
  for (var i = 0; i < _tabs.length; i++) if (_tabs[i].id === id) return i;
  return -1;
}

function moveTabTo(sourceId, targetId, after) {
  var from = tabIndexById(sourceId);
  if (from < 0 || sourceId === targetId) return false;
  var moved = _tabs.splice(from, 1)[0];
  var insertAt = tabIndexById(targetId);
  if (insertAt < 0) insertAt = _tabs.length;
  if (after) insertAt++;
  _tabs.splice(insertAt, 0, moved);
  return true;
}

function renderTabBar() {
  var list = document.getElementById('tabList');
  if (!list) return;
  list.innerHTML = '';
  _tabs.forEach(function(tb) {
    var item = document.createElement('div');
    item.className = 'tab-item' + (tb.id === _activeTabId ? ' active' : '');
    item.title = tabDisplayName(tb) + (tb.ro ? ' · ' + t('readOnly') : '');
    item.draggable = true;
    item.onclick = function() { if (!_suppressTabClick) switchTab(tb.id); };
    item.onauxclick = function(e) { if (e.button === 1) { e.preventDefault(); closeTab(tb.id); } };

    item.addEventListener('dragstart', function(e) {
      _tabDragId = tb.id;
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', tb.id); } catch (err) {}
      }
      item.classList.add('dragging');
    });
    item.addEventListener('dragend', function() {
      item.classList.remove('dragging');
      Array.prototype.forEach.call(list.children, function(el) {
        el.classList.remove('drop-before', 'drop-after');
      });
      _tabDragId = null;
      _suppressTabClick = true;
      setTimeout(function() { _suppressTabClick = false; }, 0);
    });
    item.addEventListener('dragover', function(e) {
      if (!_tabDragId || _tabDragId === tb.id) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      var r = item.getBoundingClientRect();
      var after = e.clientX > r.left + r.width / 2;
      item.classList.toggle('drop-before', !after);
      item.classList.toggle('drop-after', after);
    });
    item.addEventListener('dragleave', function() {
      item.classList.remove('drop-before', 'drop-after');
    });
    item.addEventListener('drop', function(e) {
      if (!_tabDragId || _tabDragId === tb.id) return;
      e.preventDefault();
      e.stopPropagation();
      var r = item.getBoundingClientRect();
      var after = e.clientX > r.left + r.width / 2;
      var srcId = e.dataTransfer ? (e.dataTransfer.getData('text/plain') || _tabDragId) : _tabDragId;
      if (moveTabTo(srcId, tb.id, after)) {
        renderTabBar();
        persistTabs(true);
      }
      _tabDragId = null;
    });
    var icon = document.createElement('span');
    icon.className = 'tab-icon';
    icon.innerHTML = tb.ro ? TAB_ICON_LOCK : (tb.remoteUrl ? TAB_ICON_LINK : TAB_ICON_DOC);
    var name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = tabDisplayName(tb);
    var close = document.createElement('button');
    close.className = 'tab-close';
    close.type = 'button';
    close.draggable = false;
    close.title = t('closeTab');
    close.innerHTML = '&times;';
    close.onclick = function(e) { e.stopPropagation(); closeTab(tb.id); };
    item.appendChild(icon);
    item.appendChild(name);
    item.appendChild(close);
    list.appendChild(item);
  });
  var act = list.querySelector('.tab-item.active');
  if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

/** 持久化全部标签。immediate=true 立即写；否则防抖 400ms（输入高频调用）。
 *  临时标签（只读远程参考视图，如更新日志）不入库、不抢占活动指针，
 *  避免在别的浏览器标签打开参考文档后，编辑页刷新被劫持到参考文档。 */
function persistTabs(immediate) {
  var write = function() {
    _tabsPersistTimer = null;
    var list = _tabs.filter(function(tb) { return !tb.ephemeral; });
    if (!list.length) return; // 仅剩临时标签时不覆盖已有存档
    var activeId = _activeTabId;
    var act = _tabById(activeId);
    if (!act || act.ephemeral) activeId = _lastPersistedActiveId;
    var found = false;
    for (var i = 0; i < list.length; i++) if (list[i].id === activeId) { found = true; break; }
    if (!found) activeId = list[0].id;
    _lastPersistedActiveId = activeId;
    var data = {
      tabs: list.map(function(tb) {
        return { id: tb.id, name: tb.name, content: tb.content, remoteUrl: tb.remoteUrl, ro: tb.ro, openedName: tb.openedName };
      }),
      active: activeId
    };
    var ok = storeSet('kattybb-tabs', JSON.stringify(data));
    storeSet('kattybb-active-tab', activeId);
    if (!ok && !_tabsStorageWarned) {
      _tabsStorageWarned = true;
      showToast(t('tabsStorageFull'));
    }
  };
  if (immediate) {
    if (_tabsPersistTimer) { clearTimeout(_tabsPersistTimer); _tabsPersistTimer = null; }
    write();
  } else if (!_tabsPersistTimer) {
    _tabsPersistTimer = setTimeout(write, 400);
  }
}

function switchTab(id) {
  if (id === _activeTabId) return;
  var tab = _tabById(id);
  if (!tab) return;
  _captureActiveTab();
  _activeTabId = id;
  _restoreTab(tab);
  updatePreviewNow();
  updateStatus();
  renderTabBar();
  if (!tab.ephemeral) {
    _lastPersistedActiveId = id;
    storeSet('kattybb-active-tab', id);
  }
  editor.scrollTop = tab.editorScroll || 0;
  previewPanel.scrollTop = tab.previewScroll || 0;
}

function createTab(opts) {
  opts = opts || {};
  var assetCtx = opts.assets || null;
  var tab = {
    id: _newTabId(),
    name: opts.name || '',
    content: opts.content || '',
    remoteUrl: opts.remoteUrl || '',
    ro: !!opts.ro,
    ephemeral: !!opts.ephemeral,
    openedName: opts.openedName || '',
    assets: (assetCtx && assetCtx.store) ? { byPath: assetCtx.store.byPath, byName: assetCtx.store.byName, count: assetCtx.store.count } : null,
    assetDir: (assetCtx && assetCtx.dir) || '',
    undo: null, redo: null,
    editorScroll: 0, previewScroll: 0
  };
  _tabs.push(tab);
  _captureActiveTab();
  _activeTabId = tab.id;
  _restoreTab(tab);
  updatePreviewNow();
  updateStatus();
  renderTabBar();
  persistTabs(true);
  return tab;
}

function newTab() {
  createTab({});
  editor.focus();
}

function closeTab(id) {
  var idx = -1;
  for (var i = 0; i < _tabs.length; i++) if (_tabs[i].id === id) { idx = i; break; }
  if (idx === -1) return;
  var wasActive = (id === _activeTabId);
  if (wasActive) _captureActiveTab();
  _tabs.splice(idx, 1);
  if (!_tabs.length) { createTab({}); return; }  // 始终保留至少一个标签
  if (wasActive) {
    var next = _tabs[Math.min(idx, _tabs.length - 1)];
    _activeTabId = next.id;
    _restoreTab(next);
    updatePreviewNow();
    updateStatus();
  }
  renderTabBar();
  persistTabs(true);
}

// 当前标签若仍是「未命名 + 空白 + 无历史」的初始态，直接填入内容，
// 不再新建一个标签（用户拖入第一个文件时不应出现两个 tab）。
function isPristineTab(tab) {
  if (!tab || tab.remoteUrl || tab.ro || tab.ephemeral) return false;
  if (tab.name || tab.openedName || (tab.content && tab.content.trim())) return false;
  if (tab.undo && tab.undo.length > 1) return false;
  if (tab.redo && tab.redo.length) return false;
  return true;
}

/**
 * 打开文档：远程按 URL 复用已有标签；否则优先填用空白初始标签，再考虑新建。
 * assetCtx = { store, dir }：本地文件夹资源表与文档在文件夹内的目录前缀（可选）。
 */
function openFileAsTab(content, fileName, remoteUrl, ro, assetCtx) {
  if (remoteUrl) {
    var exist = null;
    for (var i = 0; i < _tabs.length; i++) {
      if (_tabs[i].remoteUrl === remoteUrl) { exist = _tabs[i]; break; }
    }
    if (exist) {
      exist.content = content;
      exist.ro = !!ro;
      exist.ephemeral = !!ro;
      exist.name = fileName;
      exist.openedName = (fileName || '').replace(/\.(md|markdown|txt|text)$/i, '');
      // 远程内容刷新属于外部替换：撤销基准重置为新内容
      exist.undo = null;
      exist.redo = null;
      if (exist.id === _activeTabId) {
        _restoreTab(exist);
        updatePreviewNow();
        updateStatus();
        renderTabBar();
        persistTabs(true);
      } else {
        switchTab(exist.id);
      }
      return exist;
    }
  }

  var active = _activeTab();
  if (isPristineTab(active)) {
    active.content = content;
    active.name = fileName || '';
    active.openedName = (fileName || '').replace(/\.(md|markdown|txt|text)$/i, '');
    active.remoteUrl = remoteUrl || '';
    active.ro = !!ro;
    active.ephemeral = !!ro;
    active.assets = (assetCtx && assetCtx.store) ? { byPath: assetCtx.store.byPath, byName: assetCtx.store.byName, count: assetCtx.store.count } : null;
    active.assetDir = (assetCtx && assetCtx.dir) || '';
    active.undo = null;
    active.redo = null;
    active.editorScroll = 0;
    active.previewScroll = 0;
    if (!ro) _lastPersistedActiveId = active.id;
    _restoreTab(active);
    updatePreviewNow();
    updateStatus();
    renderTabBar();
    persistTabs(true);
    return active;
  }

  return createTab({
    content: content,
    name: fileName,
    remoteUrl: remoteUrl || '',
    ro: ro,
    ephemeral: !!ro, // 只读远程 = 临时参考视图，不持久化
    openedName: (fileName || '').replace(/\.(md|markdown|txt|text)$/i, ''),
    assets: assetCtx,
    assetDir: (assetCtx && assetCtx.dir) || ''
  });
}

/** 启动：恢复持久化标签；无标签数据时把旧版单草稿迁移为第一个标签 */
function initTabs() {
  var loaded = null;
  var raw = storeGet('kattybb-tabs');
  if (raw) { try { loaded = JSON.parse(raw); } catch (e) { loaded = null; } }
  if (loaded && Array.isArray(loaded.tabs) && loaded.tabs.length) {
    // 丢弃历史误存的只读远程标签（参考视图不应持久化），并保留可编辑文档
    _tabs = loaded.tabs.filter(function(tb) {
      return tb && typeof tb.id === 'string' && typeof tb.content === 'string' && !(tb.ro && tb.remoteUrl);
    });
    if (!_tabs.length) loaded = null;
  }
  if (loaded && _tabs.length) {
    _activeTabId = (loaded.active && _tabById(loaded.active)) ? loaded.active : _tabs[0].id;
  } else {
    var savedContent = storeGet('bloom-editor-content');
    var savedFileName = storeGet('bloom-editor-filename');
    var name = '', openedName = '';
    if (savedFileName && ['未命名', '未打开文件', 'Untitled', 'No file open'].indexOf(savedFileName) === -1) {
      name = savedFileName;
      openedName = savedFileName.replace(/\.(md|markdown|txt|text)$/i, '');
    }
    _tabs = [{
      id: _newTabId(), name: name, content: savedContent || '',
      remoteUrl: '', ro: false, openedName: openedName,
      undo: null, redo: null, editorScroll: 0, previewScroll: 0
    }];
    _activeTabId = _tabs[0].id;
  }
  _restoreTab(_activeTab());
  _lastPersistedActiveId = _activeTabId;
  renderTabBar();
  persistTabs(true); // 启动即落盘（含旧草稿迁移结果）
}

// 关闭页面前把防抖窗口内的标签数据落盘
window.addEventListener('beforeunload', function() {
  var tb = _activeTab();
  if (tb) tb.content = editor.value;
  persistTabs(true);
});

// ===== 从 localStorage 恢复内容 =====
// 历史存档可能来自旧版本且结构不完整；恢复失败时降级为空白标签，
// 不能让异常中断后续初始化（否则关于弹窗版本、拖放之外的交互都会失效）。
try {
  initTabs();
} catch (err) {
  console.error('[KattyBB] 标签恢复失败，已降级为空白文档：', err);
  _tabs = [{
    id: _newTabId(), name: '', content: editor.value || '', remoteUrl: '',
    ro: false, openedName: '', undo: null, redo: null,
    editorScroll: 0, previewScroll: 0
  }];
  _activeTabId = _tabs[0].id;
  _restoreTab(_activeTab());
  renderTabBar();
}
// 初始化渲染必须容错：此处一旦抛异常，后面的输入监听、远程文档引导、笔记模式、
// 工具栏与 i18n 初始化都不会执行，页面看起来「预览永久空白且输入无反应」。
try {
  updatePreviewNow();
  initFootnoteInteraction();
} catch (err) {
  console.error('[KattyBB] 初始化预览渲染失败：', err);
}

// ===== 远程文档引导（?file= / ?url= + &ro=1）=====
// 必须放在存档恢复之后，否则远程内容会被上面的 localStorage 恢复覆盖。
// 远程文档默认以「仅预览」打开。这里只置标志位，不直接改 _viewMode——
// _viewMode 在下方第 4163 行才用 var 声明并赋值，此处赋值会被它覆盖。
var _remoteForcePreview = false
;(function bootstrapRemoteFile() {
  var qs
  try {
    qs = new URLSearchParams(location.search)
  } catch (e) {
    return
  }
  var raw = qs.get('file') || qs.get('url')
  if (!raw) return
  var u
  try {
    u = new URL(raw, location.href)
  } catch (e) {
    return
  }
  // 先做 blob → raw 转换，再校验白名单：github.com 不在白名单内，也永不被 fetch
  u = normalizeRemoteUrl(u)
  if (!isAllowedRemoteUrl(u)) {
    showToast(t('remoteHostDenied'))
    return
  }
  // 阅读场景下编辑区是多余的，本次会话默认仅预览。
  // 刻意不写 localStorage，避免把用户的视图偏好改掉。
  _remoteForcePreview = true
  loadRemoteMarkdown(u.href, remoteFileNameOf(u), qs.get('ro') === '1')
})()

// ===== 初始化视图模式和宽屏状态 =====
var _isWideScreen = storeGet('kattybb-wide-screen') === 'true';
applyViewMode();
var wideBtnInit = document.getElementById('wideScreenBtn');
if (wideBtnInit) {
  wideBtnInit.title = _isWideScreen ? t('wideScreenOff') : t('wideScreenOn');
}
if (_isWideScreen) {
  if (wideBtnInit) {
    wideBtnInit.classList.add('active');
  }
  var previewPanel = document.getElementById('previewPanel');
  if (previewPanel) {
    previewPanel.style.maxWidth = '100%';
    previewPanel.style.padding = '0';
    var markdownBody = previewPanel.querySelector('.markdown-body');
    if (markdownBody) {
      markdownBody.style.maxWidth = '100%';
      markdownBody.style.margin = '0';
      markdownBody.style.borderRadius = '0';
      markdownBody.style.border = 'none';
      markdownBody.style.boxShadow = 'none';
      markdownBody.style.background = 'transparent';
      markdownBody.style.padding = '20px 40px';
    }
  }
}

// ===== 实时预览（带防抖）=====
// 按需即时刷新（打开文件、切视图时使用）
function updatePreviewNow() {
  if (_previewDebounceTimer) {
    clearTimeout(_previewDebounceTimer);
    _previewDebounceTimer = null;
  }
  updatePreview();
}

var _previewDebounceTimer = null;
editor.addEventListener('input', function() {
  // 立即保存内容和状态（轻量操作）
  saveToStorage();
  updateStatus();
  
  // 防抖预览渲染：连续键入时只延迟刷新，大幅降低重渲染频率
  if (_previewDebounceTimer) clearTimeout(_previewDebounceTimer);
  _previewDebounceTimer = setTimeout(function() {
    updatePreview();
  }, 200);
});

// ===== 打开本地文件（支持多选，每个文件一个标签）=====
// 多选时同批的图片文件会注册为资源表，随文档一起打开，相对路径引用即可在预览中渲染
fileInput.addEventListener('change', (e) => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  openLocalBatch(files.map(function (f) {
    return { file: f, path: f.webkitRelativePath || f.name };
  }));
  fileInput.value = '';
});

// ===== 打开本地文件夹：目录内 .md 开标签，图片注册为资源随文档渲染 =====
var folderInput = document.getElementById('folderInput');
if (folderInput) {
  folderInput.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    openLocalBatch(files.map(function (f) {
      return { file: f, path: f.webkitRelativePath || f.name };
    }));
    folderInput.value = '';
  });
}

// ===== 持久化到 localStorage =====
// 每次按键同步全量写盘会卡主线程，改为防抖 500ms；关页/切后台强制 flush 不丢最后输入。
var _saveTimer = null;
function saveToStorage() {
  var tb = _activeTab();
  if (tb) tb.content = editor.value;
  if (_saveTimer) clearTimeout(_saveTimer);
  _saveTimer = setTimeout(flushSaveToStorage, 500);
  if (tb) persistTabs(false);
}
function flushSaveToStorage() {
  if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = null; }
  var tb = _activeTab();
  if (tb) tb.content = editor.value;
  // 只读临时标签（如更新日志）不写本地草稿，避免覆盖正在编辑的文档
  if (!tb || !tb.ephemeral) {
    storeSet('bloom-editor-content', editor.value);
    storeSet('bloom-editor-filename', fileNameEl.textContent);
  }
  persistTabs(true);
}
window.addEventListener('beforeunload', flushSaveToStorage);
document.addEventListener('visibilitychange', function() {
  if (document.visibilityState === 'hidden') flushSaveToStorage();
});

// ===== 富文本粘贴：剪贴板 HTML -> Markdown 转换 =====
var _turndownService = null;
function getTurndownService() {
  if (_turndownService) return _turndownService;
  if (typeof TurndownService === 'undefined') return null;
  var service = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined'
  });
  // GFM 插件：表格 / 删除线 / 任务列表
  if (typeof turndownPluginGfm !== 'undefined') {
    service.use(turndownPluginGfm.gfm);
  }
  // 直接丢弃 script / style 节点（与 htmlToMarkdown 的正则双保险）
  service.remove(['script', 'style']);
  // 高亮 <mark> -> ==文本==（编辑器已支持 ==高亮==）
  service.addRule('highlight', {
    filter: 'mark',
    replacement: function (content) { return '==' + content + '=='; }
  });
  // iframe 原样保留（否则粘贴 Sketchfab / YouTube 等嵌入代码会丢嵌入）。
  // 保留前先走 sanitizeIframeTag 做来源与属性白名单，避免把危险 iframe 带进文档；
  // 前后补空行使其在 Markdown 里独立成块，被 marked 当作 HTML 块渲染。
  service.addRule('iframe', {
    filter: 'iframe',
    replacement: function (content, node) {
      var safe = sanitizeIframeTag(node.outerHTML || '');
      return safe ? '\n\n' + safe + '\n\n' : '';
    }
  });
  _turndownService = service;
  return service;
}

// 将剪贴板富文本 HTML 转 Markdown（先剥离 script/style/注释）
function htmlToMarkdown(html) {
  if (!html) return null;
  html = html.replace(/<script[\s\S]*?<\/script>/gi, '')
             .replace(/<style[\s\S]*?<\/style>/gi, '')
             .replace(/<!--[\s\S]*?-->/g, '');
  var service = getTurndownService();
  if (!service) return null;
  try {
    return service.turndown(html);
  } catch (err) {
    return null;
  }
}

// 拦截主编辑区粘贴：有 HTML 格式则转 Markdown，否则保留浏览器默认纯文本行为
editor.addEventListener('paste', function (e) {
  if (!e.clipboardData) return;
  var types = e.clipboardData.types;
  if (types && Array.prototype.indexOf.call(types, 'text/html') !== -1) {
    var html = e.clipboardData.getData('text/html');
    if (html && html.trim()) {
      var md = htmlToMarkdown(html);
      if (md !== null) {
        e.preventDefault();
        fmtInsertAtCursor(md);
      }
    }
  }
});

// 右键菜单「粘贴为 Markdown」：经 Clipboard API 读取富文本后转换
function fmtPasteMarkdownText() {
  document.getElementById('fmtContextMenu').classList.remove('show');
  if (navigator.clipboard && navigator.clipboard.read) {
    navigator.clipboard.read().then(function (items) {
      for (var i = 0; i < items.length; i++) {
        var item = items[i];
        if (item.types && Array.prototype.indexOf.call(item.types, 'text/html') !== -1) {
          item.getType('text/html').then(function (blob) {
            var reader = new FileReader();
            reader.onload = function () {
              var md = htmlToMarkdown(reader.result);
              if (md !== null) fmtInsertAtCursor(md);
              else showToast(t('fmtToastPasteFail'));
            };
            reader.readAsText(blob);
          }).catch(function () { showToast(t('fmtToastPasteFail')); });
          return;
        }
      }
      showToast(t('fmtToastPasteFail'));
    }).catch(function () { showToast(t('fmtToastPasteFail')); });
  } else {
    showToast(t('fmtToastPasteFail'));
  }
}

// ===== 主题下拉菜单切换 =====
// 下拉限高后底部选项需要滚动才能看到；这里再按窗口剩余高度收紧，
// 保证下拉整体不越出窗口底部——越界的行会被滚动容器裁掉，点上去落在后面的页面上，表现为「点了没反应」。
function fitThemeDropdown() {
  var dd = document.getElementById('themeDropdown');
  if (!dd) return;
  var rect = dd.getBoundingClientRect();
  var avail = window.innerHeight - rect.top - 12;
  dd.style.maxHeight = Math.max(200, Math.min(avail, 620)) + 'px';
}

function toggleThemeDropdown() {
  var selector = document.getElementById('themeSelector');
  var willOpen = !selector.classList.contains('open');
  if (willOpen) fitThemeDropdown();
  selector.classList.toggle('open');
}

window.addEventListener('resize', function() {
  if (document.getElementById('themeSelector').classList.contains('open')) fitThemeDropdown();
});

// 点击外部关闭下拉菜单
document.addEventListener('click', function(e) {
  var selector = document.getElementById('themeSelector');
  if (!selector.contains(e.target)) {
    selector.classList.remove('open');
  }
});

// ===== 选择主题 =====
function selectTheme(themeName) {
  var theme = themeList[themeName];
  // 主题表里没有的名字（如浏览器缓存了旧版 app.js，HTML 已有该项而 JS 未注册）：
  // 直接提示并返回，避免写坏 _currentThemeName 后连页面标题都渲染失败。
  if (!theme) { showToast(t('themeUnavailable')); return; }
  _currentThemeName = themeName;
  // 存档失败（隐私模式 / 配额已满）不能连累主题切换本身，否则点了毫无反应
  try { storeSet('kattybb-theme-name', themeName); } catch (e) {}
  applyTheme();
  updateThemeUI();
  showToast(t('themeSwitched') + ': ' + theme.name);
  document.getElementById('themeSelector').classList.remove('open');
}

// ===== 设置主题模式（日间/夜间）=====
function setThemeMode(mode) {
  // 单模式主题（Typora 移植系列）没有夜间配色，拒绝切换并提示，避免出现半明半暗的错配
  if (mode === 'dark' && !themeHasDark(_currentThemeName)) {
    showToast(t('themeDarkUnsupported'));
    return;
  }
  _currentThemeMode = mode;
  try { storeSet('kattybb-theme-mode', mode); } catch (e) {}
  applyTheme();
  updateThemeUI();
  showToast(mode === 'dark' ? t('darkMode') : t('lightMode'));
}

// ===== 应用主题 =====
// 主题兼容层 CSS（任务3）
var animalIslandCompat = `
:root {
  --accent: var(--ai-primary);
  --accent-hover: var(--ai-primary-hover);
  --accent-active: var(--ai-primary-active);
  --accent-soft: var(--ai-primary-bg);
  --accent-rgb: 25, 200, 185;
  --bg: var(--ai-bg-app);
  --surface: var(--ai-bg-paper);
  --surface-2: var(--ai-bg-soft);
  --text: var(--ai-text-body);
  --text-rgb: 114, 93, 66;
  --text-semi: var(--ai-text-secondary);
  --muted: var(--ai-text-muted);
  --border: var(--ai-border-light);
  --border-semi: var(--ai-border);
  --shadow: var(--ai-shadow-card);
  --shadow-lg: var(--ai-shadow-large);
  --font-sans: var(--ai-font);
  --font-mono: var(--ai-mono);
  --code-bg: var(--ai-bg-soft);
  --code-text: var(--ai-text-secondary);
  --code-ink: var(--ai-text-body);
  --code-dot-red: #d87070;
  --code-dot-yellow: #d8c870;
  --code-dot-green: #70c888;
  --space-unit: 8px;
  --space-xs: calc(var(--space-unit) * 1);
  --space-sm: calc(var(--space-unit) * 1.5);
  --space-md: calc(var(--space-unit) * 2);
  --space-lg: calc(var(--space-unit) * 3);
  --space-xl: calc(var(--space-unit) * 4);
  --space-2xl: calc(var(--space-unit) * 6);
  --space-3xl: calc(var(--space-unit) * 8);
}
`;

var everforestCompat = `
:root {
  --accent: var(--ef-green);
  --accent-hover: #7a9000;
  --accent-soft: rgba(141, 161, 1, 0.12);
  --accent-rgb: 141, 161, 1;
  --surface: var(--ef-bg-1);
  --surface-2: var(--ef-bg-2);
  --text: var(--ef-fg);
  --text-rgb: 92, 106, 114;
  --text-semi: var(--ef-fg-muted);
  --muted: var(--ef-gray-2);
  --border: #d7d3c4;
  --border-semi: var(--ef-bg-5);
  --shadow: var(--shadow-2);
  --shadow-lg: var(--shadow-2);
  --font-sans: var(--font-body);
  --font-mono: var(--font-code);
  --code-bg: var(--ef-bg-2);
  --code-text: var(--ef-fg-muted);
  --code-ink: var(--ef-fg);
  --code-dot-red: #e68183;
  --code-dot-yellow: #d8a657;
  --code-dot-green: #a7c080;
  --space-unit: 8px;
  --space-xs: calc(var(--space-unit) * 1);
  --space-sm: calc(var(--space-unit) * 1.5);
  --space-md: calc(var(--space-unit) * 2);
  --space-lg: calc(var(--space-unit) * 3);
  --space-xl: calc(var(--space-unit) * 4);
  --space-2xl: calc(var(--space-unit) * 6);
  --space-3xl: calc(var(--space-unit) * 8);
}
`;

function applyTheme() {
  var theme = themeList[_currentThemeName];
  if (!theme) return;
  
  var cssFile = getThemeCssFile(theme, _currentThemeMode === 'dark');
  themeLink.href = cssFile;
  
  // 主题兼容层（任务3）
  var compatStyle = document.getElementById('themeCompat');
  if (!compatStyle) {
    compatStyle = document.createElement('style');
    compatStyle.id = 'themeCompat';
    document.head.appendChild(compatStyle);
  }
  
  var compatCSS = '';
  if (_currentThemeName === 'animal-island') {
    compatCSS = animalIslandCompat;
  } else if (_currentThemeName === 'everforest') {
    compatCSS = everforestCompat;
  }
  compatStyle.textContent = compatCSS;
  
  // 随明暗模式切换代码块高亮主题（夜间用 github-dark，避免对比度过低看不清）
  applyHljsTheme();
}

// ===== 更新主题UI状态 =====
function updateThemeUI() {
  // 更新当前主题名称显示
  document.getElementById('currentThemeName').textContent = themeList[_currentThemeName].name;
  
  // 更新主题选项的 active 状态
  var options = document.querySelectorAll('.theme-option');
  options.forEach(function(opt) {
    if (opt.dataset.theme === _currentThemeName) {
      opt.classList.add('active');
    } else {
      opt.classList.remove('active');
    }
  });
  
  // 更新日间/夜间按钮状态
  // 单模式主题（Typora 移植系列）强制日间渲染：日间按钮置为 active，夜间按钮禁用并给出说明
  var darkActive = isDarkMode();
  var singleMode = !themeHasDark(_currentThemeName);
  var lightBtn = document.getElementById('lightModeBtn');
  var darkBtn = document.getElementById('darkModeBtn');
  if (darkActive) {
    darkBtn.classList.add('active');
    lightBtn.classList.remove('active');
  } else {
    lightBtn.classList.add('active');
    darkBtn.classList.remove('active');
  }
  if (darkBtn) {
    darkBtn.classList.toggle('disabled', singleMode);
    darkBtn.setAttribute('aria-disabled', singleMode ? 'true' : 'false');
    if (singleMode) {
      darkBtn.setAttribute('title', t('themeDarkUnsupported'));
    } else {
      darkBtn.removeAttribute('title');
    }
  }

  // 夜间模式下高亮颜色按钮反色处理（黑色线条→白色）
  var highlightPaths = document.querySelectorAll('#noteBgColorToggle svg path[fill="#262626"]');
  var newFill = darkActive ? '#e0e0e0' : '#262626';
  highlightPaths.forEach(function(p) { p.setAttribute('fill', newFill); });

  // 夜间模式下字体颜色按钮的A字母颜色调整
  var fgAPath = document.querySelector('#noteFgColorToggle svg path[fill="#727272"]');
  if (fgAPath) fgAPath.setAttribute('fill', darkActive ? '#cccccc' : '#727272');

  // 更新默认颜色和透明按钮的渐变背景
  var fgDefaultBtn = document.getElementById('noteFgDefaultBtn');
  if (fgDefaultBtn) {
    if (darkActive) {
      fgDefaultBtn.style.background = 'linear-gradient(to bottom right, #666 49.5%, #fff 50.5%)';
    } else {
      fgDefaultBtn.style.background = 'linear-gradient(to bottom right, #000 49.5%, #fff 50.5%)';
    }
  }
  var bgTransparentBtn = document.getElementById('noteBgTransparentBtn');
  if (bgTransparentBtn) {
    if (darkActive) {
      bgTransparentBtn.style.background = 'linear-gradient(to bottom right, #444 49.5%, #888 50.5%)';
    } else {
      bgTransparentBtn.style.background = 'linear-gradient(to bottom right, #fff 49.5%, #ccc 50.5%)';
    }
  }
}

// ===== 更新预览 =====
// 使用计数锁防止嵌套/异步更新时的滚动同步冲突
var _previewUpdateDepth = 0;

function _lockPreviewUpdate() { _previewUpdateDepth++; }
function _unlockPreviewUpdate() { if (_previewUpdateDepth > 0) _previewUpdateDepth--; }
function _isPreviewUpdating() { return _previewUpdateDepth > 0; }

// 重建预览 HTML 时保留已加载的 iframe：先移到离屏持有器（保持 contentWindow 存活），
// 重建后按 src 移回，避免 Sketchfab/YouTube 等嵌入每次防抖渲染都重新加载。
function setPreviewHtml(html) {
  var holder = document.createElement('div');
  holder.style.display = 'none';
  document.body.appendChild(holder);
  var saved = [];
  preview.querySelectorAll('iframe[src]').forEach(function(f) {
    saved.push({ src: f.getAttribute('src'), node: f });
    holder.appendChild(f);
  });
  preview.innerHTML = html;
  if (saved.length) {
    var fresh = preview.querySelectorAll('iframe[src]');
    saved.forEach(function(s) {
      for (var i = 0; i < fresh.length; i++) {
        if (fresh[i].getAttribute('src') === s.src && fresh[i].parentNode) {
          fresh[i].parentNode.replaceChild(s.node, fresh[i]);
          fresh[i] = s.node;
          break;
        }
      }
    });
  }
  holder.remove();
}

function updatePreview() {
  var scrollTop = previewPanel.scrollTop;
  
  _lockPreviewUpdate();
  
  var processed = preprocessMarkdown(editor.value);
  // 清洗必须在 innerHTML 之前：img 的 onerror 在插入 DOM 的瞬间就会触发，事后清理来不及
  setPreviewHtml(sanitizeMdHtml(marked.parse(processed, { renderer: renderer })));
  // 本地文件夹资源：把相对路径的图片引用改写为 blob URL（HTML 块内的 <img> 也覆盖）
  applyLocalAssetImages(preview);
  renderFootnotesInPreview();
  renderKaTeX();
  // 必须在 TOC / 锚点修正之前完成：重名标题改成唯一 id 后，目录与跳转才有一一对应关系
  normalizeHeadingIds(preview);
  updateTocFloat();
  // 修正内部锚点链接（容错匹配标题 id），并绑定一次性点击平滑滚动
  fixInternalAnchors(preview);
  
  // mermaid.run 是异步的，纳入锁计数管理；未加载时按需拉取后重渲染
  var mermaidNodes = preview.querySelectorAll('.mermaid');
  if (mermaidNodes.length > 0) {
    if (window.mermaid) {
      _lockPreviewUpdate();
      var mermaidPromise = mermaid.run({ nodes: mermaidNodes });
      if (mermaidPromise && typeof mermaidPromise.then === 'function') {
        mermaidPromise.then(function() {
          _unlockPreviewUpdate();
        }).catch(function() {
          _unlockPreviewUpdate();
        });
      } else {
        _unlockPreviewUpdate();
      }
    } else if (!_mermaidFailed) {
      loadMermaid(function() { updatePreview(); });
    }
  }
  
  requestAnimationFrame(function() {
    previewPanel.scrollTop = scrollTop;
    _unlockPreviewUpdate();
  });
}

// ===== 渲染 KaTeX 公式 =====
function renderKaTeX() {
  if (!window.katex) {
    loadKaTeX();
    return;
  }
  
  var preview = document.getElementById('preview');
  if (!preview) return;
  
  // 查找 MATH 占位元素（data-math-ph）。不用 HTML 注释做占位：
  // DOMPurify 会删除注释节点，改用 span/div + data 属性才能通过清洗。
  var phNodes = preview.querySelectorAll('[data-math-ph]');
  phNodes.forEach(function(node) {
    var v = node.getAttribute('data-math-ph') || '';
    var kind = v.charAt(0);
    var idx = parseInt(v.slice(1), 10);
    var expr = _mathExpressions[idx];
    if (!expr) return;
    if (kind === 'i' && expr.type === 'inline') {
      var span = document.createElement('span');
      span.className = 'katex-inline';
      try {
        katex.render(expr.content, span, { throwOnError: false });
      } catch (e) {
        span.textContent = '$' + expr.content + '$';
      }
      node.parentNode.replaceChild(span, node);
    } else if (kind === 'b' && expr.type === 'block') {
      var div = document.createElement('div');
      div.className = 'katex-block';
      try {
        katex.render(expr.content, div, { displayMode: true, throwOnError: false });
      } catch (e) {
        div.textContent = '$$' + expr.content + '$$';
      }
      node.parentNode.replaceChild(div, node);
    }
  });
  
  // 兼容旧的 .math-inline 和 .math-block 类
  var mathSpans = preview.querySelectorAll('.math-inline');
  mathSpans.forEach(function(el) {
    try {
      var tex = el.textContent;
      katex.render(tex, el, { throwOnError: false });
    } catch (e) {}
  });
  
  var mathBlocks = preview.querySelectorAll('.math-block');
  mathBlocks.forEach(function(el) {
    try {
      var tex = el.textContent.trim();
      katex.render(tex, el, { displayMode: true, throwOnError: false });
    } catch (e) {}
  });
  
  var mathCodeBlocks = preview.querySelectorAll('pre code.language-math, pre code.language-katex');
  mathCodeBlocks.forEach(function(codeEl) {
    try {
      var tex = codeEl.textContent.trim();
      var preEl = codeEl.parentNode;
      var container = document.createElement('div');
      container.className = 'katex-block';
      katex.render(tex, container, { displayMode: true, throwOnError: false });
      preEl.parentNode.replaceChild(container, preEl);
    } catch (e) {}
  });
}

// ===== 悬浮目录功能 =====

/**
 * 更新悬浮目录按钮和面板
 * 如果文档有标题则显示按钮，否则隐藏
 */
var _tocFloatSig = null;
function updateTocFloat() {
  var btn = document.getElementById('tocFloatBtn');
  var content = document.getElementById('tocFloatContent');
  var headings = extractHeadings(editor.value);

  if (!headings || headings.length === 0) {
    btn.classList.add('hidden');
    _tocFloatSig = null;
    return;
  }

  btn.classList.remove('hidden');

  // 标题集合未变化时不重建 DOM（每次防抖渲染都全量重解析+重建开销大）
  var sig = headings.join('\n');
  if (sig === _tocFloatSig) return;
  _tocFloatSig = sig;

  var tocHtml = '<ul>';
  // 重名标题必须带上「第几次出现」：光靠 slug 只能定位到第一个同名标题
  var slugSeen = {};
  headings.forEach(function(h, index) {
    var level = h.match(/^#+/)[0].length;
    var title = h.replace(/^#+\s+/, '').replace(/[#]+$/, '').trim();
    var slug = slugifyTitle(title);
    var occ = slugSeen[slug] || 0;
    slugSeen[slug] = occ + 1;
    var inner = neutralizeTocLinks(renderTocTitle(title));
    var linkTitle = textFromHtml(inner).replace(/"/g, '&quot;');
    // href 用去重后的真实 id（与导出 HTML / 正文 [TOC] 一致）；onclick 仍带
    // slug + occ + index，保证即使目录与渲染标题不完全对齐也能定位到源码行。
    var mappedIds = _headingIdMap[slug];
    var linkId = (mappedIds && mappedIds[occ]) || slug;
    // index 是目录项在文档标题里的序号，与 getEditorHeadings() 一一对应，
    // 是源码侧定位最可靠的一条路径（文本/ID 匹配都可能因渲染差异失配）
    tocHtml += '<li class="toc-level-' + level + '"><a href="#' + linkId + '" title="' + linkTitle + '" onclick="scrollToHeading(\'' + slug + '\', ' + occ + ', ' + index + '); return false;">' + inner + '</a></li>';
  });
  tocHtml += '</ul>';

  content.innerHTML = tocHtml;
}

/**
 * 预览区内某元素的目标滚动位置（只算不滚）。
 * 由 jumpToHeading 拿到后，与编辑器目标一起交给 animateJump 统一驱动。
 */
function previewTargetFor(el, offset) {
  if (!el) return null;
  var panel = document.getElementById('previewPanel');
  if (!panel) return null;
  var rect = el.getBoundingClientRect();
  var panelRect = panel.getBoundingClientRect();
  var target = panel.scrollTop + (rect.top - panelRect.top) - (offset == null ? 60 : offset);
  var max = panel.scrollHeight - panel.clientHeight;
  return Math.max(0, Math.min(target, max));
}

/**
 * 取第 n 个（0 基）id 为 slug 的预览标题元素。
 * 文档里出现重名标题时，光靠 getElementById 只能拿到第一个。
 */
function findHeadingBySlug(slug, occ) {
  var list = preview.querySelectorAll('h1, h2, h3, h4, h5, h6');
  var want = occ || 0;
  var seen = 0;
  for (var i = 0; i < list.length; i++) {
    if (isHeadingIdForSlug(list[i].id, slug)) {
      if (seen === want) return list[i];
      seen++;
    }
  }
  return document.getElementById(slug);
}

// 编辑器侧滚动动画的 rAF 句柄
var _editorScrollRaf = null;



/**
 * 平滑滚动编辑区到指定位置。
 *
 * 不用原生 behavior:'smooth'：连续快速点击时，新的 smooth 请求可能与正在跑的上一次
 * 动画互相干扰（被吞掉或提前终止），表现为「源码窗口干脆不动」。自己用 rAF 驱动，
 * 后一次请求必定取消并接管前一次，行为完全可控。
 */
function animateEditorScroll(top) {
  if (_editorScrollRaf) cancelAnimationFrame(_editorScrollRaf);
  var start = editor.scrollTop;
  var delta = top - start;
  if (Math.abs(delta) < 1) return;

  var dur = Math.min(420, Math.max(160, Math.abs(delta) * 0.5));
  var t0 = performance.now();

  function step(now) {
    var p = Math.min(1, (now - t0) / dur);
    var eased = 1 - Math.pow(1 - p, 3);        // easeOutCubic
    editor.scrollTop = start + delta * eased;
    _syncLockEditorUntil = Date.now() + 200;   // 动画期间持续压住编辑器侧的回灌
    if (p < 1) _editorScrollRaf = requestAnimationFrame(step);
    else _editorScrollRaf = null;
  }
  _editorScrollRaf = requestAnimationFrame(step);
}

// 跳转动画的 rAF 句柄
var _jumpRaf = null;

/**
 * 预览与编辑器一起做跳转动画。
 *
 * ⚠ 两个窗口必须由**同一个动画驱动、同一时长、同一缓动**。此前预览走原生
 *   behavior:'smooth'（时长由浏览器按距离自行决定），编辑器走自绘动画，
 *   两套节奏对不齐，观感就是一个快一个慢。现在两边共用这一条时间轴。
 */
function animateJump(previewTop, editorTop) {
  if (_jumpRaf) cancelAnimationFrame(_jumpRaf);

  var p0 = previewPanel.scrollTop;
  var dp = (previewTop == null) ? 0 : previewTop - p0;
  var e0 = editor.scrollTop;
  var de = (editorTop == null) ? 0 : editorTop - e0;
  var span = Math.max(Math.abs(dp), Math.abs(de));
  if (span < 1) return;

  var dur = Math.min(520, Math.max(200, span * 0.35));
  var t0 = performance.now();

  function step(now) {
    var p = Math.min(1, (now - t0) / dur);
    var eased = 1 - Math.pow(1 - p, 3);        // easeOutCubic
    if (dp) {
      previewPanel.scrollTop = p0 + dp * eased;
      _syncLockPreviewUntil = Date.now() + 200;
    }
    if (de) {
      editor.scrollTop = e0 + de * eased;
      _syncLockEditorUntil = Date.now() + 200;
    }
    if (p < 1) _jumpRaf = requestAnimationFrame(step);
    else _jumpRaf = null;
  }
  _jumpRaf = requestAnimationFrame(step);
}

/**
 * 编辑器滚到与 slug 对应标题行的目标位置（只算不滚）。
 * @param {string} slug
 * @param {number} [occ] 该 slug 是第几次出现（重名标题用）
 * @param {number} [tocIndex] 目录项在文档头部里的序号，与编辑区标题一一对应
 * @returns {number|null}
 */
function editorTargetForHeading(slug, occ, tocIndex) {
  var eHeadings = getEditorHeadings();
  var want = occ || 0;
  var idx = -1;

  // 首选：目录序号直接对应编辑区标题序号（同一份文档、同一顺序），最可靠
  if (typeof tocIndex === 'number' && eHeadings[tocIndex] &&
      slugifyTitle(eHeadings[tocIndex].text) === slug) {
    idx = tocIndex;
  }

  // 次选：用「编辑区标题文本 → slug」匹配。slugifyTitle 与 TOC 同源，不依赖预览区 DOM
  if (idx < 0) {
    var seen = 0;
    for (var i = 0; i < eHeadings.length; i++) {
      if (slugifyTitle(eHeadings[i].text) === slug) {
        if (seen === want) { idx = i; break; }
        seen++;
      }
    }
  }

  // 兜底：按预览区同名标题的下标取值
  if (idx < 0) {
    var pHeadings = getPreviewHeadings();
    var n = 0;
    for (var j = 0; j < pHeadings.length; j++) {
      if (isHeadingIdForSlug(pHeadings[j].id, slug)) {
        if (n === want) { idx = j; break; }
        n++;
      }
    }
  }
  if (idx < 0 || !eHeadings[idx]) return null;

  var lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 24;
  // 留一点余量，别把标题顶在最上沿
  var top = eHeadings[idx].line * lineHeight - 40;
  var max = editor.scrollHeight - editor.clientHeight;
  return Math.max(0, Math.min(top, max));
}

/**
 * 目录项 / 预览区锚点跳转：预览与编辑器一起跳。
 *
 * 期间临时关掉同步滚动（否则两侧会互相拉扯、把跳转抵消掉），
 * 但关闭期间编辑器就不会跟着动了——所以这里要手动算出它的目标位置，
 * 与预览目标一起交给 animateJump 同步动画过去，
 * 免得开启同步滚动的用户看到「预览跳了、源码还停在原处」。
 */
function jumpToHeading(slug, occ, tocIndex) {
  var target = findHeadingBySlug(slug, occ);
  if (!target) return;
  // 只暂停、不动用户偏好：源码要不要跟着跳，一律看偏好本身
  _syncPaused = true;
  var pTop = previewTargetFor(target, 60);
  var eTop = _syncScroll ? editorTargetForHeading(slug, occ, tocIndex) : null;
  animateJump(pTop, eTop);
  // 不能用固定 1 秒定时器恢复：动画可能更久，提前恢复会把刚跳过去的一侧拽回来
  var wantEditor = eTop;
  resumeSyncWhenSettled(function () {
    // 落定时再校一次：万一动画期间被残余回灌拽偏，这里把它按回目标位置
    if (wantEditor == null || !_syncScroll) return;
    if (Math.abs(editor.scrollTop - wantEditor) > 2) {
      editor.scrollTop = wantEditor;
      _syncLockEditorUntil = Date.now() + 300;
    }
  });
}

/**
 * 点击目录项跳转到指定标题
 * @param {string} slug 标题 slug
 * @param {number} [occ] 该 slug 在文档中是第几次出现（重名标题用）
 * @param {number} [tocIndex] 目录项在文档标题里的序号
 */
function scrollToHeading(slug, occ, tocIndex) {
  var heading = findHeadingBySlug(slug, occ);
  if (heading) {
    jumpToHeading(slug, occ, tocIndex);
    document.getElementById('tocFloatBtn').classList.remove('open');
  }
}

/**
 * 切换悬浮目录面板的展开/收起状态
 */
function toggleTocFloat() {
  var btn = document.getElementById('tocFloatBtn');
  btn.classList.toggle('open');
  if (btn.classList.contains('open')) positionTocPanel();
}

// ===== 目录悬浮按钮拖拽 + 位置记忆（v1.15.8）=====
var TOC_POS_KEY = 'kattybb-toc-pos';
function tocSafeBounds() {
  var tabBar = document.getElementById('tabBar');
  var status = document.querySelector('.statusbar');
  return {
    top: (tabBar ? tabBar.getBoundingClientRect().bottom : 0) + 8,
    bottom: (status ? status.getBoundingClientRect().top : window.innerHeight) - 8,
    left: 8,
    right: window.innerWidth - 8
  };
}
function clampTocPos(x, y) {
  var b = tocSafeBounds();
  return {
    x: Math.max(b.left, Math.min(x, b.right - 44)),
    y: Math.max(b.top, Math.min(y, b.bottom - 44))
  };
}
function applyTocPos(x, y) {
  var btn = document.getElementById('tocFloatBtn');
  var p = clampTocPos(x, y);
  btn.style.left = p.x + 'px';
  btn.style.top = p.y + 'px';
  btn.style.right = 'auto';
  btn.style.marginTop = '0';
}
function resetTocPos() {
  var btn = document.getElementById('tocFloatBtn');
  btn.style.left = ''; btn.style.top = ''; btn.style.right = ''; btn.style.marginTop = '';
  storeRemove(TOC_POS_KEY);
}
/** 展开面板按按钮位置自动翻转，防溢出视口 */
function positionTocPanel() {
  var btn = document.getElementById('tocFloatBtn');
  var panel = btn.querySelector('.toc-float-panel');
  if (!panel) return;
  var r = btn.getBoundingClientRect();
  var ph = Math.min(window.innerHeight * 0.6, 420);
  if (r.bottom + 8 + ph > window.innerHeight) {
    panel.style.top = 'auto'; panel.style.bottom = 'calc(100% + 8px)';
  } else {
    panel.style.top = ''; panel.style.bottom = '';
  }
  if (r.right < 248) { panel.style.right = 'auto'; panel.style.left = '0'; }
  else { panel.style.right = ''; panel.style.left = ''; }
}
function initTocDrag() {
  var btn = document.getElementById('tocFloatBtn');
  if (!btn) return;
  var saved = null;
  try { saved = JSON.parse(storeGet(TOC_POS_KEY) || 'null'); } catch (e) {}
  if (saved && typeof saved.x === 'number' && typeof saved.y === 'number') applyTocPos(saved.x, saved.y);

  var dragging = false, moved = false, suppress = false;
  var sx = 0, sy = 0, ox = 0, oy = 0;
  btn.addEventListener('pointerdown', function (e) {
    if (e.button !== undefined && e.button !== 0) return;
    // 面板内的按下属于「点目录项」，不是拖拽按钮：若在这里 setPointerCapture，
    // 部分浏览器会把后续 click 派发给按钮而不是链接，轻微移动还会置 suppress
    // 吞掉 click，表现为目录项完全点不动。拖拽只从按钮图标本身开始。
    if (e.target.closest && e.target.closest('#tocFloatPanel')) return;
    var r = btn.getBoundingClientRect();
    dragging = true; moved = false;
    sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
    try { btn.setPointerCapture(e.pointerId); } catch (err) {}
  });
  btn.addEventListener('pointermove', function (e) {
    if (!dragging) return;
    var dx = e.clientX - sx, dy = e.clientY - sy;
    if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
    moved = true;
    btn.classList.add('dragging');
    applyTocPos(ox + dx, oy + dy);
    e.preventDefault();
  });
  function endDrag(e) {
    if (!dragging) return;
    dragging = false;
    btn.classList.remove('dragging');
    try { btn.releasePointerCapture(e.pointerId); } catch (err) {}
    if (moved) {
      suppress = true; // 拖拽后的合成 click 不应当作「展开目录」
      var r = btn.getBoundingClientRect();
      storeSet(TOC_POS_KEY, JSON.stringify({ x: r.left, y: r.top }));
      positionTocPanel();
    }
  }
  btn.addEventListener('pointerup', endDrag);
  btn.addEventListener('pointercancel', endDrag);
  btn.addEventListener('click', function (e) {
    if (suppress) { suppress = false; e.stopPropagation(); e.preventDefault(); }
  }, true);
  btn.addEventListener('dblclick', function (e) {
    e.preventDefault();
    resetTocPos();
    positionTocPanel();
  });
  window.addEventListener('resize', function () {
    var s = null;
    try { s = JSON.parse(storeGet(TOC_POS_KEY) || 'null'); } catch (err) {}
    if (s && typeof s.x === 'number' && typeof s.y === 'number') applyTocPos(s.x, s.y);
  });
}
initTocDrag();

/**
 * 监听预览面板滚动，高亮当前目录项
 */
function initTocScroll() {
  var previewPanel = document.getElementById('previewPanel');
  var raf = 0;
  previewPanel.addEventListener('scroll', function() {
    if (raf) return; // rAF 节流：一帧最多算一次，避免每次 scroll 全量回流
    raf = requestAnimationFrame(function() {
      raf = 0;
      var headings = preview.querySelectorAll('h1, h2, h3, h4, h5, h6');
      var tocLinks = document.querySelectorAll('.toc-float-content a');
      if (headings.length === 0 || tocLinks.length === 0) return;

      var currentHeading = null;
      var panelTop = previewPanel.getBoundingClientRect().top + 100;

      headings.forEach(function(h) {
        var rect = h.getBoundingClientRect();
        if (rect.top <= panelTop) {
          currentHeading = h.id;
        }
      });

      tocLinks.forEach(function(link) {
        link.classList.toggle('active', link.getAttribute('href') === '#' + currentHeading);
      });
    });
  });
}

/**
 * 拦截预览区内的锚点链接点击，阻止默认行为并在预览面板内平滑滚动
 */
function initAnchorClick() {
  preview.addEventListener('click', function(e) {
    var a = e.target.closest('a[href^="#"]');
    if (!a) return;
    
    if (a.classList.contains('footnote-ref') || a.classList.contains('footnote-backref')) {
      return;
    }
    
    e.preventDefault();
    // 与目录跳转走同一条路径：预览 + 编辑器一起跳，且期间关掉同步滚动。
    // 重名标题：按同 href 在目录内的前序计数补 occ，避免总跳第一个
    var slug = a.getAttribute('href').substring(1);
    var occ = 0;
    var scope = a.closest('.toc') || a.closest('.toc-float-content') || preview;
    var same = scope.querySelectorAll('a[href="#' + slug + '"]');
    for (var i = 0; i < same.length; i++) { if (same[i] === a) { occ = i; break; } }
    jumpToHeading(slug, occ);
  });
}

// 悬浮目录按钮点击事件
document.getElementById('tocFloatBtn').addEventListener('click', function(e) {
  e.stopPropagation();
  // 目录项自身的 onclick 会跳转并收起面板；这里若再 toggle 会立刻把面板重新打开，
  // 点当前高亮项时页面不动、面板不关，看起来就像点击完全没反应。
  if (e.target.closest && e.target.closest('#tocFloatPanel')) return;
  toggleTocFloat();
});

// 点击页面其他地方关闭目录面板
document.addEventListener('click', function(e) {
  var btn = document.getElementById('tocFloatBtn');
  if (btn && btn.classList.contains('open') && !btn.contains(e.target)) {
    btn.classList.remove('open');
  }
});

// 初始化目录滚动监听
initTocScroll();
// 初始化预览区锚点点击拦截
initAnchorClick();

// ===== 更新状态栏 =====
function updateStatus() {
  const text = editor.value;
  const chars = text.length;
  const lines = text.split('\n').length;
  statusRight.textContent = t('statusWords') + ': ' + chars + ' | ' + t('statusLines') + ': ' + lines;
}

// ===== Toast 通知 =====
var _toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  // 清理上一条的定时器，避免连续 toast 被旧定时器提前关闭
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(function() { toastEl.classList.remove('show'); }, 2500);
}

// ===== 清空编辑器 =====
function clearEditor() {
  var isEmpty = editor.value.trim() === '';
  // 注意：即使编辑器已为空也要清除文件名，否则打开过文件后「清空」不清除
  // filename，造成「已打开文件却显示无内容」的状态残留（问题1修复）。
  // 仅当确实含有可清空内容时才重置撤销基准并提示，避免空清空也刷一次撤销栈。
  resetRemoteState(); // 清空即回到本地编辑，清掉远程基准
  editor.value = '';
  resetUndo(); // 清空为外部替换，重置撤销基准（清空本身不可被撤销恢复）
  fileNameEl.textContent = t('noFileOpen');
  window._openedFileName = '';
  // 多标签：清空只作用于活动标签，其余标签不受影响
  var tb = _activeTab();
  if (tb) { tb.name = ''; tb.openedName = ''; tb.remoteUrl = ''; tb.ro = false; tb.content = ''; }
  saveToStorage();
  updatePreviewNow();
  updateStatus();
  renderTabBar();
  if (!isEmpty) showToast(t('contentCleared'));
}

/**
 * 获取导出用的内联补充 CSS（包含 TOC、代码块等内联样式）
 */
// ===== highlight.js 语法高亮配色（导出内嵌，随明暗主题切换）=====
function getHljsCSS() {
  if (isDarkMode()) {
    return [
      '.hljs { color: #c9d1d9; background: transparent; }',
      '.hljs-keyword, .hljs-selector-tag, .hljs-title.class_ { color: #ff7b72; }',
      '.hljs-string, .hljs-regexp, .hljs-addition { color: #a5d6ff; }',
      '.hljs-number, .hljs-literal, .hljs-variable, .hljs-template-variable, .hljs-tag .hljs-attr { color: #79c0ff; }',
      '.hljs-built_in, .hljs-type { color: #d2a8ff; }',
      '.hljs-comment, .hljs-quote, .hljs-deletion, .hljs-meta { color: #8b949e; }',
      '.hljs-function .hljs-title, .hljs-title.function_ { color: #d2a8ff; }',
      '.hljs-attr, .hljs-attribute { color: #79c0ff; }',
      '.hljs-symbol, .hljs-bullet, .hljs-link { color: #79c0ff; }',
      '.hljs-emphasis { font-style: italic; }',
      '.hljs-strong { font-weight: bold; }',
      '.hljs-tag { color: #7ee787; }',
      '.hljs-name { color: #7ee787; }',
      '.hljs-section { color: #79c0ff; font-weight: bold; }'
    ].join('\n');
  }
  return [
    '.hljs { color: #24292e; background: transparent; }',
    '.hljs-keyword, .hljs-selector-tag, .hljs-title.class_ { color: #d73a49; }',
    '.hljs-string, .hljs-regexp, .hljs-addition { color: #032f62; }',
    '.hljs-number, .hljs-literal, .hljs-variable, .hljs-template-variable, .hljs-tag .hljs-attr { color: #005cc5; }',
    '.hljs-built_in, .hljs-type { color: #6f42c1; }',
    '.hljs-comment, .hljs-quote, .hljs-deletion, .hljs-meta { color: #6a737d; }',
    '.hljs-function .hljs-title, .hljs-title.function_ { color: #6f42c1; }',
    '.hljs-attr, .hljs-attribute { color: #e36209; }',
    '.hljs-symbol, .hljs-bullet, .hljs-link { color: #005cc5; }',
    '.hljs-emphasis { font-style: italic; }',
    '.hljs-strong { font-weight: bold; }',
    '.hljs-tag { color: #22863a; }',
    '.hljs-name { color: #22863a; }',
    '.hljs-section { color: #005cc5; font-weight: bold; }'
  ].join('\n');
}

// 导出前确保代码已语法高亮：未加载则等待加载（加载完成会自动重渲染预览）
async function ensureHighlightForExport() {
  if (!_hljsLoaded) {
    // 加载超时兜底：CDN 无响应时导出不再永久挂起
    await Promise.race([
      new Promise(function(res) { loadHighlightJS(res); }),
      new Promise(function(res) { setTimeout(res, 12000); })
    ]);
  }
  await new Promise(function(res) { setTimeout(res, 50); });
}

// 根据已渲染 HTML 提取标题生成悬浮目录列表（依赖渲染时写入的 id）
function buildExportTocList(html) {
  var tmp = document.createElement('div');
  tmp.innerHTML = html;
  var heads = tmp.querySelectorAll('h1, h2, h3, h4, h5, h6');
  if (!heads.length) return '';
  var list = '<ul>';
  for (var i = 0; i < heads.length; i++) {
    var h = heads[i];
    var id = h.id || '';
    if (!id) continue;
    // 使用已渲染的 innerHTML（保留 <mark>/<code> 等格式），与锚点目录 renderTocTitle 的渲染一致；
    // 不再用 textContent + escapeHtml，否则 ==高亮==、行内代码等会丢失格式。
    var inner = neutralizeTocLinks(h.innerHTML.trim());
    if (!inner) continue;
    var lvl = h.tagName.substring(1);
    var linkTitle = textFromHtml(inner).replace(/"/g, '&quot;');
    list += '<li class="toc-level-' + lvl + '"><a href="#' + id + '" title="' + linkTitle + '" onclick="exportTocGo(\'' + id + '\');return false;">' + inner + '</a></li>';
  }
  list += '</ul>';
  return list;
}

function getExportExtraCSS() {
  return [
    /* [TOC] 目录样式：与“仅预览模式”完全一致（复刻 index.html 内联 .markdown-body .toc 规则）。
       关键：预览区 TOC 的链接与标题都【不设 font-size】，继承正文 16px；
       之前这里写死 .toc a=13px / .toc-title=14px，导致导出目录字号比预览小、不一致。
       故删除 font-size / .toc-title / .toc a.active，并把 toc-level 缩进改回预览的 em 单位。
       注意：悬浮目录面板(.export-toc-content)是另一套紧凑样式，不受此处影响。 */
    '.markdown-body .toc { background: var(--surface, #f5f2f1); border: 1px solid var(--border, rgba(0,0,0,0.1)); border-radius: 14px; padding: 16px 20px; margin: 1.5em 0; }',
    '.markdown-body .toc ul { list-style: none; padding-left: 0; }',
    '.markdown-body .toc li { margin: 4px 0; }',
    '.markdown-body .toc a { color: var(--accent, #e8859b); text-decoration: none !important; border-bottom: none !important; border-radius: 0 !important; }',
    '.markdown-body .toc a:hover { text-decoration: underline !important; background: transparent !important; color: var(--accent, #e8859b) !important; border-bottom-color: transparent !important; }',
    '.markdown-body .toc-level-2 { padding-left: 1.2em; }',
    '.markdown-body .toc-level-3 { padding-left: 2.4em; }',
    '.markdown-body .toc-level-4 { padding-left: 3.6em; }',
    '.markdown-body .toc-level-5 { padding-left: 4.8em; }',
    '.markdown-body .toc-level-6 { padding-left: 6em; }',
    /* [TOC] 目录内的 mark/code 与正文预览区保持一致 */
    '.markdown-body .toc mark { background: linear-gradient(120deg, rgba(var(--accent-rgb), 0.25), rgba(var(--accent-rgb), 0.12)); color: inherit; padding: 0.12em 0.26em; border-radius: 9px; border: 1px solid rgba(var(--accent-rgb), 0.32); }',
    '.markdown-body .toc code { font-family: var(--font-mono); font-size: 0.88em; padding: 0.2em 0.45em; border-radius: 7px; background: rgba(var(--accent-rgb), 0.14); color: var(--accent); font-weight: 600; border: 1px solid rgba(var(--accent-rgb), 0.32); }',
    /* Mermaid 容器 */
    '.markdown-body .mermaid { text-align: center; margin: 1.5em 0; background: var(--surface, #f5f2f1); border-radius: 14px; padding: 16px; }',
    /* 代码块基础 */
    '.markdown-body pre { background: var(--code-bg, #f5f2f1); border: 1px solid var(--border, rgba(0,0,0,0.1)); border-radius: 14px; padding: 16px 20px; overflow-x: auto; position: relative; }',
    '.markdown-body pre code { background: transparent; padding: 0; color: var(--code-ink, #443a3e); font-weight: normal; border: none; }',
    '.markdown-body code { font-family: var(--font-mono, monospace); font-size: 0.88em; padding: 0.2em 0.45em; border-radius: 7px; background: rgba(var(--accent-rgb, 232,133,155), 0.14); color: var(--accent, #e8859b); font-weight: 600; border: 1px solid rgba(var(--accent-rgb, 232,133,155), 0.32); }',
    /* 表格（仅布局兜底，颜色由主题CSS控制） */
    '.markdown-body table { width: 100%; margin: 2em 0; }',
    '.markdown-body th, .markdown-body td { padding: 0.75em 1em; }',
    '.markdown-body th { text-align: left; font-weight: 600; }',
    /* 引用块 */
    '.markdown-body blockquote { margin: 1.5em 0; padding: 1em 1.25em; background: rgba(var(--accent-rgb, 232,133,155), 0.08); border-left: 4px solid var(--accent, #e8859b); border-radius: 14px; }',
    /* 标题装饰线 */
    '.markdown-body h1::after, .markdown-body h2::after { content: ""; display: block; width: 76px; height: 3px; background: linear-gradient(90deg, rgba(var(--accent-rgb, 232,133,155), 0.45), transparent); border-radius: 999px; margin-top: 0.3em; }',
    '.markdown-body h3::after { content: ""; display: block; width: 44px; height: 2px; background: linear-gradient(90deg, rgba(var(--accent-rgb, 232,133,155), 0.32), transparent); border-radius: 999px; margin-top: 0.2em; }',
    /* 列表 */
    '.markdown-body ul, .markdown-body ol { padding-left: 1.5em; margin: 1em 0; }',
    '.markdown-body li { margin: 0.5em 0; }',
    /* 水平线（兜底样式，用 :where() 降到 0 优先级，仅在没有主题定义时才生效，避免覆盖 animal-island 的猫爪脚印分割线） */
    ':where(hr) { border: 0; height: 1px; background: linear-gradient(90deg, transparent, var(--border-semi, rgba(0,0,0,0.15)), transparent); margin: 2em 0; }',
    /* 图片 */
    '.markdown-body img { max-width: 100%; height: auto; border-radius: 14px; display: block; margin: 1.5em auto; }',
    /* 强调、下划线、kbd */
    '.markdown-body mark { background: rgba(var(--accent-rgb, 232,133,155), 0.18); padding: 0.1em 0.3em; border-radius: 5px; }',
    '.markdown-body u { text-decoration: none; border-bottom: 2px wavy var(--accent, #e8859b); padding-bottom: 1px; }',
    '.markdown-body kbd { font-family: var(--font-mono, monospace); font-size: 0.82em; padding: 0.15em 0.4em; border: 1px solid var(--border, rgba(0,0,0,0.15)); border-bottom-width: 2px; background: var(--bg, #faf8f7); border-radius: 6px; }',
    /* 任务列表 */
    '.markdown-body .task-list-item { list-style-type: none; padding-left: 0; margin-left: -1.5em; }',
    '.markdown-body .task-list-item input { margin-right: 0.6em; accent-color: var(--accent, #e8859b); }',
    /* 表格横向滚动容器（与编辑器内联样式一致）：
       导出/打印时 collectAllStyles 的过滤正则不含 .table-scroll-wrapper，会把它丢掉，
       这里兜底补上，否则窄屏表格只会硬挤/裁切、无法左右滑动。 */
    '.table-scroll-wrapper { overflow-x: auto; -webkit-overflow-scrolling: touch; margin: 2em 0; }',
    '.table-scroll-wrapper table { margin: 0; width: auto; min-width: 100%; }',
    /* 全文（含长链接/长单词）允许断词，避免窄屏横向溢出被截断 */
    '#write, #write p, #write li { overflow-wrap: break-word; word-break: break-word; }',
    '#write a { overflow-wrap: break-word; word-break: break-word; }',
    /* 移动端适配（融合方案）：阻止浏览器自动放大小字号 + 响应式断点缩小字号/间距，
       避免 860px 桌面布局在手机上标题巨大、内容被挤压。仅作用于导出 HTML。 */
    'html, body { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }',
    '@media (max-width: 768px) {',
    '  #write { line-height: 1.65; padding: 14px 12px !important; margin: 10px auto !important; border-radius: 12px; }',
    '  #write pre { overflow-x: auto !important; padding: 22px 14px !important; }',
    '  #write th, #write td { padding: 0.5em 0.6em; white-space: nowrap; }',
    '  #write blockquote { padding: 12px 14px; }',
    '  .export-toc-panel { max-width: 90vw; }',
    '}',
    '@media (max-width: 480px) {',
    '  #write { padding: 10px 8px !important; }',
    '}',
    /* 打印/导出 PDF：恢复与原始 MD_TEST_DOC.pdf 一致的外观——整页跟随当前主题配色
       （日间=浅色纸面、夜间=深色纸面），并完整保留 #write 原有的卡片/内边距样式。
       横条根因：在 body 上铺整页背景时，Chromium 仅填充 body 盒子、跨页被渲染成整页宽的彩色长条。
       修复：把主题底色铺在 html 上（html 背景会逐页重复、铺满整页），body 置透明，
       从而既消除横条，又不影响 #write 原本的居中卡片/内边距（夜间卡片圆角+阴影也保留）。
       关键：print-color-adjust:exact 强制背景图形打印（即便未勾选“背景图形”也能正常出深色纸面）。 */
    /* 页面边距：@page 提供每页的物理边距（上下略大于左右，分页后正文不贴边）。
       注意：@page 的边距只有在打印对话框「边距」选“默认/Default”时才生效，
       用户若手动选“无/None”，浏览器会以 0 边距输出。 */
    '@page { margin: 14mm 12mm; }',
    '@media print {',
    '  /* 强制打印背景与主题色（最核心：否则深色纸面/代码底在打印时丢失变白底浅字） */',
    '  html, body, #write, #write * {',
    '    -webkit-print-color-adjust: exact !important;',
    '    print-color-adjust: exact !important;',
    '  }',
    '  /* 逐页留白的关键：#write 的 padding 默认只画在首个片段顶部和最后一个片段底部，',
    '     分页后第 2 页起正文会紧贴页面上沿/卡片上沿，看起来像「没有页边距」。',
    '     box-decoration-break: clone 让内边距与边框在每个分页片段上重复一遍，',
    '     从而每页都有与首页一致的上/下留白。 */',
    '  #write {',
    '    -webkit-box-decoration-break: clone !important;',
    '    box-decoration-break: clone !important;',
    '    /* 消除 #write 顶部 margin 在分页处被折叠/裁掉造成的上边距不一致（改由 @page 统一控制） */',
    '    margin-top: 0 !important;',
    '    /* 上下内边距在各主题间差异很大（有的 24px、有的 48px），打印时统一为 24px，',
    '       既保证每页留白一致，也不会让每页底部空出半屏 */',
    '    padding-top: 24px !important;',
    '    padding-bottom: 24px !important;',
    '    /* 深色等带卡片圆角的主题：打印时去掉圆角，避免每页顶部出现小圆角 */',
    '    border-radius: 0 !important;',
    '  }',
    '  #write > :first-child { margin-top: 0 !important; }',
    '  /* 整页主题底色铺在 html 上（逐页重复、铺满整页，根绝横条）；body 透明，不抢 #write 卡片底色 */',
    '  html {',
    '    background: var(--bg, var(--ai-bg-app, var(--ai-bg-paper, #f7f3f0))) !important;',
    '  }',
    '  body {',
    '    background: transparent !important;',
    '    background-image: none !important;',
    '  }',
    '  /* 代码块：源码超宽时靠横向滚动查看，而滚动区域在打印/导出 PDF 时会被整块裁掉（内容缺失）。',
    '     打印时统一改为自动换行，并取消滚动与宽度限制，保证代码完整输出。 */',
    '  #write pre,',
    '  #write pre code,',
    '  #write .md-fences,',
    '  #write pre.md-fences,',
    '  #write [mdtype="fences"] {',
    '    white-space: pre-wrap !important;',
    '    overflow-wrap: break-word !important;',
    '    word-break: break-word !important;',
    '    overflow: visible !important;',
    '    max-width: 100% !important;',
    '  }',
    '  /* 链接保留主题色并强制下划线，打印时更易辨识 */',
    '  #write a {',
    '    text-decoration: underline !important;',
    '  }',
    '  /* 短元素尽量整体不切，避免跨页被切断后背景错位；代码块换行后可能较长，允许跨页断开避免大面积留白 */',
    '  #write table, #write blockquote, #write .mermaid {',
    '    break-inside: avoid-page;',
    '  }',
    '  #write pre, #write .md-fences {',
    '    break-inside: auto;',
    '  }',
    '}',
  ].join('\n');
}

// ===== 导出 HTML =====
async function exportHTML() {
  var content = editor.value.trim();
  if (!content) { showToast(t('noContent')); return; }

  // 确保代码已语法高亮（必要时加载 highlight.js 并重渲染预览）
  await ensureHighlightForExport();
  var cssContent = await collectAllStyles();
  // 直接使用预览区已渲染的 HTML（包含 mermaid SVG、代码高亮等）
  fixInternalAnchors(preview);
  var htmlContent = preview.innerHTML;

  // 当前主题对应的 CSS 文件（与预览区加载的是同一份），用于导出 HTML 中追加 <link>：
  // 关键：解析成【绝对 URL】（基于当前 index.html 的 location），而不是相对路径。
  // 浏览器导出 HTML 默认存到 Downloads 等目录，相对路径 css/themes/xxx.css 会 404，
  // 导致回退到内联的 bloom 兜底样式，字号/配色与预览（如 animal-island）不一致。
  // 用绝对 file://（或 http://）URL 后，只要应用目录还在且浏览器允许 file:// 子资源，
  // 无论从哪里打开导出文件都能加载与预览完全一致的主题（含字号）。
  // 若该绝对路径也失效（如应用被移动/删除），下方内联兜底样式仍生效，不会白屏。
  var _theme = themeList[_currentThemeName] || themeList['bloom-petal'];
  var _themeCssRel = getThemeCssFile(_theme, _currentThemeMode === 'dark');
  var _themeCssFile = new URL(_themeCssRel, location.href).href;
  // 标签页图标：解析为绝对路径，保证导出 HTML 保存到下载目录后图标仍有效
  var _faviconUrl = new URL('assets/Markdown.svg', location.href).href;
  
  var footnoteStyles = `
.footnote-tooltip {
  position: fixed;
  z-index: 4000;
  background: #f5f2f1;
  border: 1px solid rgba(0,0,0,0.1);
  border-radius: 12px;
  box-shadow: 0 24px 60px rgba(0,0,0,0.15);
  padding: 12px 16px;
  max-width: 300px;
  max-height: 200px;
  overflow-y: auto;
  font-size: 13px;
  line-height: 1.6;
  display: none;
  pointer-events: none;
}
.footnote-tooltip.show { display: block; }
.footnote-ref { cursor: pointer; }
.footnote-ref.active { color: #e8859b; font-weight: bold; }
.footnote-item { margin: 4px 0; padding: 4px 8px; border-radius: 8px; }
.footnote-item.highlight { background: rgba(232,133,155,0.1); }
.footnote-content { display: inline; }
.footnote-content p { display: inline; margin: 0; }
.footnote-ref.flash { animation: footnote-flash 0.5s ease; }
@keyframes footnote-flash {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.3; }
}
.footnote-backref { color: #e8859b; text-decoration: none; font-size: 12px; margin-left: 4px; display: inline; }
.footnote-backref:hover { text-decoration: underline; }
/* 代码语言标签（导出保留） */
#write pre { position: relative; }
#write pre .code-lang-label {
  position: absolute; top: 8px; right: 12px;
  font-size: 11px; color: #666;
  background: #f6f8fa; border: 1px solid #d0d7de;
  border-radius: 6px; padding: 2px 8px;
  opacity: 0; transition: opacity 0.2s;
  pointer-events: none; z-index: 2;
}
#write pre:hover .code-lang-label { opacity: 1; }
/* highlight.js 语法高亮主题（导出内嵌，随明暗主题自动切换配色） */
` + getHljsCSS() + `
`;
  
  var footnoteScript = `
<script>
(function() {
  var tooltip = document.createElement('div');
  tooltip.className = 'footnote-tooltip';
  tooltip.id = 'footnote-tooltip';
  document.body.appendChild(tooltip);
  
  var refs = document.querySelectorAll('.footnote-ref');
  refs.forEach(function(ref) {
    ref.addEventListener('click', function(e) {
      e.preventDefault();
      var id = this.getAttribute('data-footnote-id');
      var fn = document.getElementById('fn-' + id);
      if (fn) {
        fn.classList.add('highlight');
        fn.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(function() { fn.classList.remove('highlight'); }, 1000);
      }
    });
    
    ref.addEventListener('mouseenter', function() {
      var id = this.getAttribute('data-footnote-id');
      var fn = document.getElementById('fn-' + id);
      if (fn && tooltip) {
        var content = fn.querySelector('span');
        if (content) {
          tooltip.innerHTML = content.innerHTML;
        }
        tooltip.classList.add('show');
        updateTooltipPosition(this, tooltip);
      }
    });
    
    ref.addEventListener('mouseleave', function() {
      if (tooltip) tooltip.classList.remove('show');
    });
    
    ref.addEventListener('mousemove', function(e) {
      if (tooltip && tooltip.classList.contains('show')) {
        updateTooltipPosition(this, tooltip);
      }
    });
  });
  
  var backRefs = document.querySelectorAll('.footnote-backref');
  backRefs.forEach(function(back) {
    back.addEventListener('click', function(e) {
      e.preventDefault();
      var id = this.getAttribute('data-footnote-ref');
      var index = this.getAttribute('data-index');
      var fnref = document.getElementById('fnref-' + id + '-' + index);
      if (fnref) {
        fnref.classList.add('flash');
        fnref.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(function() { fnref.classList.remove('flash'); }, 500);
      }
    });
  });
  
  function updateTooltipPosition(target, tooltipEl) {
    var rect = target.getBoundingClientRect();
    var x = rect.left + rect.width / 2 - tooltipEl.offsetWidth / 2;
    var y = rect.top - tooltipEl.offsetHeight - 8;
    
    if (x < 10) x = 10;
    if (x + tooltipEl.offsetWidth > window.innerWidth - 10) {
      x = window.innerWidth - tooltipEl.offsetWidth - 10;
    }
    if (y < 10) {
      y = rect.bottom + 8;
    }
    
    tooltipEl.style.left = x + 'px';
    tooltipEl.style.top = y + 'px';
  }
})();
<\/script>`;
  
  // —— 导出页内交互：悬浮目录（复刻编辑器 .toc-float-btn 样式） + 宽度切换 ——
  var exportUIStyles = `
/* 导出页内：宽度切换按钮（与目录按钮同款风格，860px 居中 ↔ 浏览器全宽） */
.export-width-btn {
  position: fixed; right: 20px; bottom: 20px; top: auto; width: 44px; height: 44px;
  background: var(--surface, #f5f2f1); border: 1px solid var(--border, rgba(0,0,0,0.1));
  border-radius: 50%; display: flex; align-items: center; justify-content: center;
  cursor: pointer; color: var(--accent, #e8859b); opacity: 0.6;
  transition: all 0.2s ease; z-index: 100; box-shadow: var(--shadow, 0 4px 12px rgba(0,0,0,0.05));
}
.export-width-btn:hover { opacity: 1; background: var(--accent-soft, rgba(232,133,155,0.15)); transform: scale(1.1); }
.export-width-btn .wicon { width: 20px; height: 20px; display: flex; }
.export-width-btn .wicon-svg { width: 20px; height: 20px; }
.export-width-btn .wicon-restore { display: none; }
.export-width-btn.full .wicon-expand { display: none; }
.export-width-btn.full .wicon-restore { display: flex; }
/* 导出页内：悬浮目录（复刻编辑器 .toc-float-btn 样式） */
.export-toc-btn {
  position: fixed; right: 20px; top: 100px; width: 44px; height: 44px;
  background: var(--surface, #f5f2f1); border: 1px solid var(--border, rgba(0,0,0,0.1));
  border-radius: 50%; display: flex; align-items: center; justify-content: center;
  cursor: pointer; color: var(--accent, #e8859b); opacity: 0.6;
  transition: all 0.2s ease; z-index: 100; box-shadow: var(--shadow, 0 4px 12px rgba(0,0,0,0.05));
}
.export-toc-btn:hover { opacity: 1; background: var(--accent-soft, rgba(232,133,155,0.15)); transform: scale(1.1); }
.export-toc-btn.open { opacity: 1; background: var(--accent, #e8859b); color: #fff; }
.export-toc-btn svg { width: 20px; height: 20px; }
.export-toc-panel {
  position: absolute; right: 0; top: calc(100% + 8px); width: 240px; max-height: 70vh;
  overflow-y: auto; background: var(--surface, #f5f2f1); border: 1px solid var(--border, rgba(0,0,0,0.1));
  border-radius: 14px; box-shadow: var(--shadow-lg, 0 10px 30px rgba(0,0,0,0.1));
  opacity: 0; visibility: hidden; transform: translateY(-8px); transition: all 0.25s ease; overflow: hidden;
}
.export-toc-btn.open .export-toc-panel { opacity: 1; visibility: visible; transform: translateY(0); }
.export-toc-header { padding: 12px 16px; font-size: 14px; font-weight: 700; color: var(--text, #443a3e); border-bottom: 1px solid var(--border, rgba(0,0,0,0.1)); background: var(--accent-soft, rgba(232,133,155,0.1)); }
.export-toc-content { max-height: 400px; overflow-y: auto; padding: 8px 0; }
.export-toc-content ul { list-style: none; padding: 0; margin: 0; }
.export-toc-content li { margin: 0; padding: 0; }
.export-toc-content a { display: block; padding: 6px 16px; font-size: 13px; color: var(--text-semi, #7b6c71); text-decoration: none !important; border-bottom: none !important; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; transition: background 0.15s ease, color 0.15s ease; border-radius: 0 !important; }
.export-toc-content a:hover { background: var(--accent-soft, rgba(232,133,155,0.1)) !important; color: var(--accent, #e8859b) !important; }
.export-toc-content a.active { color: var(--accent, #e8859b) !important; font-weight: 600; background: var(--accent-soft, rgba(232,133,155,0.12)) !important; }
.export-toc-content .toc-level-2 { padding-left: 12px; }
.export-toc-content .toc-level-3 { padding-left: 24px; }
.export-toc-content .toc-level-4 { padding-left: 36px; }
.export-toc-content .toc-level-5 { padding-left: 48px; }
.export-toc-content .toc-level-6 { padding-left: 60px; }
/* 导出悬浮目录内的 mark/code 与正文预览区保持一致（独立于 .markdown-body，需单独定义） */
.export-toc-content mark { background: linear-gradient(120deg, rgba(var(--accent-rgb), 0.25), rgba(var(--accent-rgb), 0.12)); color: inherit; padding: 0.12em 0.26em; border-radius: 9px; border: 1px solid rgba(var(--accent-rgb), 0.32); }
.export-toc-content code { font-family: var(--font-mono); font-size: 0.88em; padding: 0.2em 0.45em; border-radius: 7px; background: rgba(var(--accent-rgb), 0.14); color: var(--accent); font-weight: 600; border: 1px solid rgba(var(--accent-rgb), 0.32); }
#write.markdown-body.full-width { max-width: 100% !important; margin-left: 0; margin-right: 0; }
/* 导出页内：图片点击查看 lightbox（与渲染窗口一致） */
.img-lightbox-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.86); display: none; align-items: center; justify-content: center; z-index: 9999; overflow: hidden; touch-action: none; }
.img-lightbox-overlay.open { display: flex; }
.img-lightbox-img { max-width: 90%; max-height: 90%; transform-origin: center center; cursor: grab; user-select: none; -webkit-user-drag: none; box-shadow: 0 20px 60px rgba(0,0,0,0.5); }
.img-lightbox-img.grabbing { cursor: grabbing; }
.img-lightbox-toolbar {
  position: absolute; top: 16px; right: 16px;
  box-sizing: border-box;
  display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end;
  gap: 16px; row-gap: 8px;
  max-width: calc(100vw - 32px);
  padding: 10px 12px;
  background: rgba(22, 22, 26, 0.55);
  -webkit-backdrop-filter: blur(14px) saturate(150%);
  backdrop-filter: blur(14px) saturate(150%);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 16px;
  box-shadow: 0 10px 34px rgba(0, 0, 0, 0.45);
  z-index: 10000;
}
.img-lb-group { display: flex; align-items: center; gap: 8px; }
.img-lb-sep { flex: 0 0 auto; width: 1px; align-self: stretch; min-height: 22px; background: rgba(255, 255, 255, 0.16); }
.img-lb-btn {
  box-sizing: border-box; flex: 0 0 auto;
  width: 40px; height: 40px; min-width: 40px; border-radius: 11px;
  border: none; background: rgba(255, 255, 255, 0.08);
  color: #fff; cursor: pointer; padding: 0; font-size: 0; line-height: 0;
  display: flex; align-items: center; justify-content: center;
  transition: background 0.16s ease, transform 0.12s ease, color 0.16s ease, box-shadow 0.16s ease;
}
.img-lb-btn svg { width: 20px; height: 20px; flex: 0 0 auto; display: block; pointer-events: none; }
.img-lb-btn:hover { background: rgba(255, 255, 255, 0.2); }
.img-lb-btn:active { transform: scale(0.92); background: rgba(255, 255, 255, 0.28); }
.img-lb-btn:focus-visible { outline: 2px solid rgba(255, 255, 255, 0.7); outline-offset: 2px; }
.img-lb-btn.is-disabled { opacity: 0.4; pointer-events: none; cursor: default; }
.img-lb-close {
  background: rgba(229, 72, 77, 0.18);
  color: #ff6b6b;
  margin-left: 4px;
}
.img-lb-close:hover { background: rgba(229, 72, 77, 0.34); color: #ff8585; }
.img-lb-close:active { transform: scale(0.92); background: rgba(229, 72, 77, 0.5); }
@media (max-width: 560px) {
  .img-lightbox-toolbar { gap: 10px; row-gap: 6px; padding: 8px; }
  .img-lb-btn { width: 36px; height: 36px; min-width: 36px; }
}
.img-lb-mini { position: fixed; right: 20px; bottom: 20px; width: 220px; max-height: 240px; background: #111; border: 1px solid rgba(255,255,255,0.22); border-radius: 10px; overflow: hidden; z-index: 10001; box-shadow: 0 10px 34px rgba(0,0,0,0.55); cursor: move; }
.img-lb-mini img { width: 100%; display: block; pointer-events: none; }
.img-lb-mini-close { position: absolute; top: 4px; right: 4px; width: 24px; height: 24px; border: none; border-radius: 50%; background: rgba(0,0,0,0.6); color: #fff; cursor: pointer; font-size: 13px; }
.img-lb-counter { position: absolute; top: 16px; left: 16px; z-index: 10000; color: #fff; font-size: 14px; background: rgba(0,0,0,0.42); padding: 4px 12px; border-radius: 999px; pointer-events: none; }
@media print { .export-width-btn, .export-toc-btn, .export-toc-panel { display: none !important; } }
`;
  var exportUIScript = `
<script>
(function(){
  var wBtn = document.getElementById('exportWidthBtn');
  if (wBtn) {
    wBtn.addEventListener('click', function(){
      var body = document.getElementById('write');
      if (!body) return;
      var fw = body.classList.toggle('full-width');
      wBtn.classList.toggle('full', fw);
    });
  }
  var tBtn = document.getElementById('exportTocBtn');
  if (tBtn) {
    tBtn.addEventListener('click', function(e){ e.stopPropagation(); tBtn.classList.toggle('open'); });
    document.addEventListener('click', function(e){
      if (tBtn.classList.contains('open') && !tBtn.contains(e.target)) tBtn.classList.remove('open');
    });
  }
})();
function exportTocGo(id){
  var el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  var b = document.getElementById('exportTocBtn');
  if (b) b.classList.remove('open');
}
${IMG_LIGHTBOX_SCRIPT}
<\/script>`;

  var tocList = buildExportTocList(htmlContent);
  var tocUI = '';
  if (tocList) {
    tocUI = '<div class="export-toc-btn" id="exportTocBtn" title="目录" aria-label="目录">'
      + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="18" r="3"></circle><circle cx="6" cy="6" r="3"></circle><path d="M18 9a9 9 0 0 0-9 9"></path><path d="M6 15a9 9 0 0 0 9-9"></path></svg>'
      + '<div class="export-toc-panel" id="exportTocPanel">'
      + '<div class="export-toc-content">' + tocList + '</div>'
      + '</div>'
      + '</div>';
  }
  var widthUI = '<div class="export-width-btn" id="exportWidthBtn" title="切换阅读宽度" aria-label="切换阅读宽度">'
    + '<span class="wicon wicon-expand"><svg class="wicon-svg" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg"><path d="M133.8 115h756.4c20.9 0 37.8 16.9 37.8 37.8v37.8c0 20.9-16.9 37.8-37.8 37.8H133.8c-20.9 0-37.8-16.9-37.8-37.8v-37.8c0-20.9 16.9-37.8 37.8-37.8zM133.8 455.3h491.6c20.9 0 37.8 16.9 37.8 37.8v37.8c0 20.9-16.9 37.8-37.8 37.8H133.8c-20.9 0-37.8-16.9-37.8-37.8v-37.8c0-20.9 16.9-37.8 37.8-37.8zM133.8 795.6h756.4c20.9 0 37.8 16.9 37.8 37.8v37.8c0 20.9-16.9 37.8-37.8 37.8H133.8c-20.9 0-37.8-16.9-37.8-37.8v-37.8c0-20.9 16.9-37.8 37.8-37.8zM757.8 600.7V423.3c0-22 29.2-33.1 46.2-17.5l97.1 88.7c10.6 9.7 10.6 25.3 0 35L804 618.1c-17 15.6-46.2 4.6-46.2-17.4z" fill="currentColor" p-id="6039"></path></svg></span>'
    + '<span class="wicon wicon-restore"><svg class="wicon-svg" viewBox="0 0 1228 1024" xmlns="http://www.w3.org/2000/svg"><path d="M1164.151467 896.750933V1024H0v-127.249067h1164.151467zM1137.322667 0l-297.233067 292.386133 297.233067 292.386134L1228.8 494.7968l-205.824-202.410667L1228.8 89.975467 1137.322667 0zM582.0416 451.447467v127.249066H0V451.447467h582.0416z m0-445.371734v127.249067H0V6.144h582.0416z" fill="currentColor" p-id="7098"></path></svg></span>'
    + '</div>';

  var htmlDoc = '<!DOCTYPE html>\n<html lang="zh-CN" color-scheme="' + (isDarkMode() ? 'dark' : 'light') + '">\n<head>\n<meta charset="UTF-8">\n<meta name="viewport" content="width=device-width, initial-scale=1.0">\n<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css">\n<link rel="icon" type="image/svg+xml" href="' + _faviconUrl + '">\n<title>' + getExportBaseName() + '<\/title>\n<style>\n' + cssContent + '\n' + footnoteStyles + '\n' + exportUIStyles + '\n' + getExportExtraCSS() + '\n<\/style>\n' +
    // 追加相对路径主题样式：从应用目录打开导出文件时，与预览区加载同一份主题（含字号），
    // 保证导出 HTML 的字体大小/配色与仅预览模式完全一致。
    '<link rel="stylesheet" href="' + _themeCssFile + '">\n<\/head>\n<body>\n<div id="write" class="markdown-body">\n' + htmlContent + '\n<\/div>\n' + tocUI + widthUI + footnoteScript + exportUIScript + '\n<\/body>\n<\/html>';

  downloadBlob(htmlDoc, getExportName('.html'), 'text/html;charset=utf-8');
  showToast(t('htmlExported'));
}

// ===== 打印 / 导出 PDF =====
async function printPreview() {
  var content = editor.value.trim();
  if (!content) { showToast(t('noContent')); return; }

  await ensureHighlightForExport();
  var cssContent = await collectAllStyles();
  fixInternalAnchors(preview);
  var htmlContent = preview.innerHTML;

  htmlContent = convertFootnotesForPrint(htmlContent);

  var printWin = window.open('', '_blank');
  if (!printWin) { showToast(t('printPopupBlocked')); return; }
  var printTitle = getExportBaseName();
  var _ptheme = themeList[_currentThemeName] || themeList['bloom-petal'];
  var _pthemeCssRel = getThemeCssFile(_ptheme, _currentThemeMode === 'dark');
  var _pthemeCssFile = new URL(_pthemeCssRel, location.href).href;
  printWin.document.write('<!DOCTYPE html><html color-scheme="' + (isDarkMode() ? 'dark' : 'light') + '"><head><meta charset="UTF-8"><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css"><title>' + printTitle + '<\/title><style>' + cssContent + getHljsCSS() + getExportExtraCSS() + 'body{margin:0;padding:0;}@media print{*{ -webkit-print-color-adjust:exact; print-color-adjust:exact; }body{-webkit-print-color-adjust:exact;print-color-adjust:exact;}a{color:var(--accent,#e8859b);text-decoration:underline;}.footnotes{page-break-before:always;}.footnote-item{margin:4px 0;padding:0;border:none;background:none;}.footnote-backref{display:none;}}</style><link rel="stylesheet" href="' + _pthemeCssFile + '"></head><body><div id="write" class="markdown-body">' + htmlContent + '<\/div><script>window.onafterprint=function(){window.close();};<\/script></body></html>');
  printWin.document.close();
  printWin.focus();
  setTimeout(function() { printWin.print(); }, 500);
}

function convertFootnotesForPrint(html) {
  var tempDiv = document.createElement('div');
  tempDiv.innerHTML = html;
  
  var footnotes = tempDiv.querySelector('.footnotes');
  if (!footnotes) return html;
  
  var footnoteItems = footnotes.querySelectorAll('.footnote-item');
  var footnoteMap = {};
  
  footnoteItems.forEach(function(item) {
    var id = item.id.replace('fn-', '');
    var contentEl = item.querySelector('.footnote-content');
    var contentHTML = contentEl ? contentEl.innerHTML : item.innerHTML;
    // 移除返回链接，并把包裹内容的 <p> 扁平化，避免打印时返回链接被挤到下一行
    footnoteMap[id] = contentHTML
      .replace(/<a[^>]+class="footnote-backref"[^>]*>[\s\S]*?<\/a>/gi, '')
      .replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, '$1')
      .trim();
  });
  
  // 将脚注引用的 href 改为锚点，支持 PDF 内跳转；同时确保返回链接指向正确的 fnref-id-0
  var refs = tempDiv.querySelectorAll('.footnote-ref');
  refs.forEach(function(ref) {
    var id = ref.getAttribute('data-footnote-id');
    if (footnoteMap[id]) {
      ref.setAttribute('href', '#fn-' + id);
      ref.style.textDecoration = 'underline';
      ref.style.color = '#e8859b';
    }
  });
  
  // 使用 _footnoteOrder 保持正确的脚注顺序，并添加返回链接
  var footnoteHTML = '<hr style="border:1px solid #ccc;margin:20px 0;" /><div style="font-size:12px;line-height:1.6;">';
  _footnoteOrder.forEach(function(id, idx) {
    if (footnoteMap[id]) {
      footnoteHTML += '<div id="fn-' + id + '" style="margin:4px 0;text-indent:-2em;padding-left:2em;">' + (idx + 1) + '. ' + footnoteMap[id] + '<a href="#fnref-' + id + '-0" style="color:#e8859b;text-decoration:none;font-size:12px;margin-left:4px;white-space:nowrap;">↩</a></div>';
    }
  });
  footnoteHTML += '</div>';
  footnotes.innerHTML = footnoteHTML;
  
  return tempDiv.innerHTML;
}

// ===== 导出 Word =====
async function exportWord() {
  var content = editor.value.trim();
  if (!content) { showToast(t('noContent')); return; }

  // 使用预览区已渲染的 HTML，并将 mermaid SVG 转为 PNG 图片（Word 不支持 SVG）。
  // 在离屏克隆上转换，避免「替换→取HTML→恢复」期间与并发编辑/重渲染竞态。
  var wordClone = preview.cloneNode(true);
  wordClone.style.position = 'fixed';
  wordClone.style.left = '-99999px';
  wordClone.style.top = '0';
  wordClone.style.width = preview.clientWidth + 'px';
  document.body.appendChild(wordClone);
  var htmlContent = await convertMermaidToPng(wordClone);
  wordClone.remove();
  // 移除 TOC（Word 中无法正确跳转）
  htmlContent = htmlContent.replace(/<div class="toc"[^>]*>[\s\S]*?<\/div>/gi, '');

  // 限制图片尺寸不超过 Word 页面宽度（约 550 像素）
  var tempDiv = document.createElement('div');
  tempDiv.innerHTML = htmlContent;
  var imgs = tempDiv.querySelectorAll('img');
  var maxWidth = 550;
  for (var i = 0; i < imgs.length; i++) {
    var img = imgs[i];
    var w = parseInt(img.getAttribute('width')) || img.naturalWidth || 800;
    var h = parseInt(img.getAttribute('height')) || img.naturalHeight || 600;
    if (w > maxWidth) {
      var s = maxWidth / w;
      img.setAttribute('width', maxWidth);
      img.setAttribute('height', Math.round(h * s));
    }
  }
  htmlContent = tempDiv.innerHTML;

  var wordCSS = getThemeWordCSS();

  var wordDoc = '<html xmlns:o="urn:schemas-microsoft-com:office:office"\nxmlns:w="urn:schemas-microsoft-com:office:word"\nxmlns="http://www.w3.org/TR/REC-html40">\n<head>\n<meta charset="UTF-8">\n<title>' + fileNameEl.textContent + '<\/title>\n<!--[if gte mso 9]>\n<xml>\n<w:WordDocument>\n<w:View>Print<\/w:View>\n<w:Zoom>100<\/w:Zoom>\n<w:DoNotOptimizeForBrowser/>\n<\/w:WordDocument>\n<\/xml>\n<![endif]-->\n<style>\n' + wordCSS + '\n<\/style>\n<\/head>\n<body>\n<div id="write">\n' + htmlContent + '\n<\/div>\n<\/body>\n<\/html>';

  var blob = new Blob(['\ufeff', wordDoc], { type: 'application/msword' });
  downloadBlob(blob, getExportName('.doc'), 'application/msword');
  showToast(t('wordExported'));
}

/**
 * 等待所有 Mermaid 图表渲染完成（最多等待 5 秒）
 * 确保导出时所有图表都已生成 SVG
 */
async function waitForMermaidRender(container, timeout) {
  timeout = timeout || 5000;
  var startTime = Date.now();
  while (Date.now() - startTime < timeout) {
    var mermaidDivs = container.querySelectorAll('.mermaid');
    var allRendered = true;
    for (var i = 0; i < mermaidDivs.length; i++) {
      if (!mermaidDivs[i].querySelector('svg')) {
        allRendered = false;
        break;
      }
    }
    if (allRendered && mermaidDivs.length > 0) return true;
    if (mermaidDivs.length === 0) return true;
    await new Promise(function(r) { setTimeout(r, 200); });
  }
  return false;
}

/**
 * 将预览区中的 mermaid SVG 元素转换为 PNG 格式的 <img> 标签
 * Word 不支持 SVG，但支持 PNG 图片
 * 对于渲染失败的图表，用代码块样式降级显示
 * 直接在真实DOM上操作（保存→替换→取HTML→恢复），确保100%可靠
 */
async function convertMermaidToPng(container) {
  await ensureMermaidForExport();
  if (window.mermaid) {
    try {
      var allMermaidDivs = container.querySelectorAll('.mermaid');
      var unrendered = [];
      for (var k = 0; k < allMermaidDivs.length; k++) {
        if (!allMermaidDivs[k].querySelector('svg')) {
          unrendered.push(allMermaidDivs[k]);
        }
      }
      if (unrendered.length > 0) {
        mermaid.run({ nodes: unrendered });
      }
    } catch (e) {}
    await waitForMermaidRender(container, 5000);
  }

  var originalHtml = container.innerHTML;
  var mermaidEls = container.querySelectorAll('.mermaid');
  var replacements = [];

  for (var i = 0; i < mermaidEls.length; i++) {
    var div = mermaidEls[i];
    var svg = div.querySelector('svg');
    // 从 data-mermaid-src 属性获取原始代码（用于降级显示）
    var srcCode = decodeURIComponent(div.getAttribute('data-mermaid-src') || '') || div.textContent || 'Mermaid 图表';

    if (!svg) {
      replacements.push({ el: div, html: buildFallbackCodeBlock(srcCode) });
      continue;
    }

    try {
      var svgClone = svg.cloneNode(true);
      svgClone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      svgClone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');

      var rect = svg.getBoundingClientRect();
      var w = Math.round(rect.width) || parseInt(svg.getAttribute('width')) || 800;
      var h = Math.round(rect.height) || parseInt(svg.getAttribute('height')) || 600;

      svgClone.setAttribute('width', w);
      svgClone.setAttribute('height', h);
      if (!svgClone.getAttribute('viewBox')) {
        svgClone.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      }

      var MAX_SIZE = 4000;
      var finalW = w, finalH = h;
      if (finalW > MAX_SIZE) { var s = MAX_SIZE / finalW; finalW = MAX_SIZE; finalH = Math.round(finalH * s); }
      if (finalH > MAX_SIZE) { var s = MAX_SIZE / finalH; finalH = MAX_SIZE; finalW = Math.round(finalW * s); }
      if (finalW < 400) { var s = 400 / finalW; finalW = 400; finalH = Math.round(finalH * s); }

      var svgStr = new XMLSerializer().serializeToString(svgClone);
      var svgDataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgStr);

      var pngDataUrl = await svgToPng(svgDataUrl, finalW, finalH, 4);

      if (pngDataUrl && pngDataUrl.length > 2000) {
        var maxWidth = 550;
        var displayW = finalW;
        var displayH = finalH;
        if (displayW > maxWidth) {
          var s = maxWidth / displayW;
          displayW = maxWidth;
          displayH = Math.round(displayH * s);
        }
        var imgHtml = '<div style="text-align:center;margin:1.5em 0;"><img src="' + pngDataUrl + '" width="' + displayW + '" height="' + displayH + '" style="max-width:100%;"/></div>';
        replacements.push({ el: div, html: imgHtml });
      } else {
        replacements.push({ el: div, html: buildFallbackCodeBlock(srcCode) });
      }
    } catch (e) {
      console.warn('Mermaid 转 PNG 失败:', e);
      replacements.push({ el: div, html: buildFallbackCodeBlock(srcCode) });
    }
  }

  for (var r = 0; r < replacements.length; r++) {
    var rep = replacements[r];
    if (rep.el && rep.el.parentNode) {
      var tempDiv = document.createElement('div');
      tempDiv.innerHTML = rep.html;
      var newNode = tempDiv.firstChild;
      rep.el.parentNode.replaceChild(newNode, rep.el);
    }
  }

  var resultHtml = container.innerHTML;
  container.innerHTML = originalHtml;
  if (window.mermaid) {
    try { mermaid.run({ nodes: container.querySelectorAll('.mermaid') }); } catch(e) {}
  }

  return resultHtml;
}

/**
 * 构建降级用的代码块HTML
 */
function buildFallbackCodeBlock(code) {
  return '<pre style="background:#f5f2f1;border:1px solid #ddd;border-radius:8px;padding:16px;margin:1.5em 0;overflow:auto;font-family:Consolas,monospace;font-size:14px;line-height:1.6;white-space:pre-wrap;"><code>' + escapeHtml(code) + '</code></pre>';
}

/**
 * 将 SVG URL 转换为 PNG data URL
 * @param {string} svgUrl - SVG 文件 URL
 * @param {number} width - 宽度
 * @param {number} height - 高度
 * @param {number} scale - 缩放倍数（默认 4）
 */
function svgToPng(svgDataUrl, width, height, scale) {
  scale = scale || 4;
  return new Promise(function(resolve, reject) {
    var attempts = [
      { type: 'dataUrl', url: svgDataUrl }
    ];

    // 尝试从data URL解析出SVG字符串，同时生成blob URL作为备选
    try {
      var svgStr = decodeURIComponent(svgDataUrl.replace('data:image/svg+xml;charset=utf-8,', ''));
      var blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
      var blobUrl = URL.createObjectURL(blob);
      attempts.push({ type: 'blobUrl', url: blobUrl });
    } catch(e) {}

    var currentAttempt = 0;
    var lastError = null;

    function tryNext() {
      if (currentAttempt >= attempts.length) {
        reject(lastError || new Error('所有 SVG 加载方式都失败'));
        return;
      }

      var attempt = attempts[currentAttempt++];
      var img = new Image();
      img.onload = function() {
        try {
          var nw = img.naturalWidth || width;
          var nh = img.naturalHeight || height;
          if (nw < 10 || nh < 10) { nw = width; nh = height; }
          var canvas = document.createElement('canvas');
          canvas.width = Math.round(nw * scale);
          canvas.height = Math.round(nh * scale);
          var ctx = canvas.getContext('2d');
          // 白色背景（避免透明背景在某些情况下的问题）
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.scale(scale, scale);
          ctx.drawImage(img, 0, 0, nw, nh);
          var dataUrl = canvas.toDataURL('image/png');
          // 清理blob URL
          if (attempt.type === 'blobUrl') { try { URL.revokeObjectURL(attempt.url); } catch(e) {} }
          // 验证：图片数据不能太小（说明可能是空白）
          if (dataUrl && dataUrl.length > 2000) {
            resolve(dataUrl);
          } else {
            lastError = new Error('生成的PNG太小，可能是空白图');
            tryNext();
          }
        } catch (e) {
          lastError = e;
          if (attempt.type === 'blobUrl') { try { URL.revokeObjectURL(attempt.url); } catch(e) {} }
          tryNext();
        }
      };
      img.onerror = function() {
        lastError = new Error('SVG 加载失败: ' + attempt.type);
        if (attempt.type === 'blobUrl') { try { URL.revokeObjectURL(attempt.url); } catch(e) {} }
        tryNext();
      };
      img.src = attempt.url;
    }

    tryNext();
  });
}

/**
 * 获取 CSS 变量的计算后颜色值（浏览器会将 oklch/color-mix 转为 rgb/rgba）
 * getComputedStyle().getPropertyValue() 返回的是原始声明值，可能含 oklch/color-mix
 * Word 不支持这些现代函数，需通过临时元素获取计算后的 rgb/rgba 值
 */
function getComputedCSSVar(varName, fallback) {
  try {
    var tempEl = document.createElement('div');
    tempEl.style.color = 'var(' + varName + ')';
    tempEl.style.display = 'none';
    document.body.appendChild(tempEl);
    var computed = getComputedStyle(tempEl).color;
    document.body.removeChild(tempEl);
    if (computed && computed.indexOf('rgb') === 0) {
      return computed;
    }
  } catch (e) {}
  return fallback;
}

/**
 * 从当前主题的实时 CSS 变量生成 Word 导出专用 CSS
 * 通过临时元素读取计算后的颜色值，确保 Word 能正确解析（不含 oklch/color-mix）
 */
function getThemeWordCSS() {
  var bg = getComputedCSSVar('--bg', '#faf8f7');
  var surface = getComputedCSSVar('--surface', '#f5f2f1');
  var text = getComputedCSSVar('--text', '#443a3e');
  var textSemi = getComputedCSSVar('--text-semi', '#7b6c71');
  var accent = getComputedCSSVar('--accent', '#e8859b');
  var border = getComputedCSSVar('--border', 'rgba(68,58,62,0.20)');

  // 从 border 提取 RGB 分量，使用更高不透明度（Word 中低透明度边框不可见）
  var borderRgb = border.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  var solidBorder = borderRgb ? 'rgb(' + borderRgb[1] + ',' + borderRgb[2] + ',' + borderRgb[3] + ')' : border;
  var semiBorder = borderRgb ? 'rgba(' + borderRgb[1] + ',' + borderRgb[2] + ',' + borderRgb[3] + ',0.5)' : border;

  return [
    '@charset "UTF-8";',
    'body { font-family: "Microsoft YaHei", "PingFang SC", sans-serif; background: ' + bg + '; color: ' + text + '; font-size: 16px; line-height: 1.8; }',
    '#write { max-width: 100%; padding: 20px; }',
    '#write p { margin: 1.1em 0; }',
    '#write a { color: ' + accent + '; text-decoration: underline; }',
    '#write a:hover { background: transparent; }',
    '#write h1, #write h2, #write h3, #write h4, #write h5, #write h6 { color: ' + text + '; font-weight: bold; margin: 1.5em 0 0.5em; }',
    '#write h1 { font-size: 2em; border-bottom: 2px solid ' + semiBorder + '; padding-bottom: 0.3em; }',
    '#write h2 { font-size: 1.5em; border-bottom: 2px solid ' + semiBorder + '; padding-bottom: 0.2em; }',
    '#write h3 { font-size: 1.25em; }',
    '#write h4 { font-size: 1.1em; }',
    '#write hr { border: none; border-top: 2px solid ' + semiBorder + '; margin: 2em 0; }',
    '#write blockquote { margin: 1em 0; padding: 1em 1.5em; border-left: 4px solid ' + accent + '; background: ' + surface + '; color: ' + text + '; }',
    '#write ul, #write ol { padding-left: 2em; margin: 1em 0; }',
    '#write li { margin: 0.4em 0; }',
    '#write table { border-collapse: collapse; width: 100%; margin: 1.5em 0; mso-table-lspace: 0pt; mso-table-rspace: 0pt; }',
    '#write th, #write td { padding: 8px 12px; border: 1px solid ' + solidBorder + '; mso-border-alt: 0.5pt solid ' + solidBorder + '; }',
    '#write th { background: ' + surface + '; font-weight: bold; border: 1px solid ' + solidBorder + '; }',
    '#write code { font-family: Consolas, monospace; font-size: 0.9em; padding: 2px 6px; background: ' + surface + '; color: ' + accent + '; border: 1px solid ' + semiBorder + '; }',
    '#write pre { background: ' + surface + '; padding: 16px; margin: 1.5em 0; overflow: auto; border: 1px solid ' + solidBorder + '; }',
    '#write pre code { background: transparent; padding: 0; color: ' + text + '; border: none; }',
    '#write img { max-width: 100%; }',
    '#write mark { background: ' + surface + '; color: inherit; padding: 2px 4px; }',
    '#write kbd { font-family: Consolas, monospace; padding: 2px 6px; border: 1px solid ' + semiBorder + '; border-bottom-width: 2px; background: ' + bg + '; }',
    '#write strong { font-weight: bold; }',
    '#write em { font-style: italic; }',
  ].join('\n');
}

// ===== 保存为 .md 文件 =====
function saveMarkdown() {
  var content = editor.value;
  if (!content.trim()) { showToast(t('noContent')); return; }
  downloadBlob(content, getExportName('.md'), 'text/markdown;charset=utf-8');
  showToast(t('mdSaved'));
}

// ===== 辅助函数 =====

/**
 * 收集页面所有激活的样式规则，确保导出 HTML 与渲染窗口所见即所得
 * 导出HTML的包裹元素为 <div id="write" class="markdown-body">
 * 所以 #write 选择器能匹配主题CSS，但仍需补充：
 * 1. themeCompat 兼容层（变量映射）
 * 2. 编辑器内联样式中的 .markdown-body 细节样式
 * 3. 通用兜底样式
 */
async function collectAllStyles() {
  // 兜底：在文档最前预置 RGB 辅助变量，确保任意主题/模式在导出 HTML 与打印 PDF
  // （均为独立文档，不继承 index.html 全局 :root）中 rgba(var(--xxx), a) 不失效。
  // 置于最前：主题自身 :root 在后，若已定义同名变量则覆盖此处，缺失时回退到此。
  var darkScheme = isDarkMode() ? '  color-scheme: dark;\n' : '';
  var rgbSafeFallback = '\n/* export/print rgb-safe fallback */\n' +
    ':root {\n' +
    darkScheme +
    '  --white-rgb: 255, 255, 255;\n' +
    '  --black-rgb: 0, 0, 0;\n' +
    '  --ink-rgb: 255, 255, 255;\n' +
    '  --accent-rgb: 232, 133, 155;\n' +
    '  --text-rgb: 68, 58, 62;\n' +
    '  --code-muted-rgb: 130, 130, 130;\n' +
    '}\n';
  var allCSS = rgbSafeFallback;

  // 1. fetch 主题 CSS 文件（包含 :root 变量、#write 样式等）
  var theme = themeList[_currentThemeName];
  var cssFile = getThemeCssFile(theme, _currentThemeMode === 'dark');
  var themeCSS = '';
  try {
    var resp = await fetch(cssFile);
    if (resp.ok) {
      themeCSS = await resp.text();
    }
  } catch (e) {}

  if (!themeCSS) {
    try {
      var styleSheets = document.styleSheets;
      for (var i = 0; i < styleSheets.length; i++) {
        var sheet = styleSheets[i];
        if (sheet.href && sheet.href.indexOf(cssFile) !== -1) {
          var rules = [];
          for (var j = 0; j < sheet.cssRules.length; j++) {
            rules.push(sheet.cssRules[j].cssText);
          }
          if (rules.length > 0) { themeCSS = rules.join('\n'); break; }
        }
      }
    } catch (e) {}
  }

  if (!themeCSS) {
    themeCSS = _currentThemeMode === 'dark' ? getDarkSafeCSS() : getSafeCSS();
  }

  allCSS += themeCSS;

  // 2. 从 document.styleSheets 收集内联样式表中的内容渲染规则
  //    过滤掉编辑器 UI 样式，只保留 .markdown-body / 内容元素 / :root 等
  try {
    var sheets = document.styleSheets;
    for (var si = 0; si < sheets.length; si++) {
      var s = sheets[si];
      // 跳过外部 CSS 文件（主题CSS已经单独处理）
      if (s.href) continue;
      try {
        for (var ri = 0; ri < s.cssRules.length; ri++) {
          var rule = s.cssRules[ri];
          var ruleText = rule.cssText;
          // 跳过 @charset 和 @keyframes
          if (ruleText.indexOf('@charset') === 0) continue;
          // 跳过编辑器 UI 样式
          if (/toolbar|statusbar|toast|editor-panel|\.editor\b|#editor\b|theme-selector|theme-dropdown|\.btn|file-input|\.split-|mode-btn|toc-float-btn|toc-float-content|\.open-btn|icon-btn|fmt-/i.test(ruleText)) continue;
          // 注意：不再跳过 .markdown-body blockquote —— 渲染窗口(#preview.markdown-body)中
          // 该基础规则特异性高于主题 blockquote，本就生效；导出须一致以"渲染窗口为准"。
          // 跳过 #write { max-width: 100% !important } 这类强制撑满规则，
          // 否则会覆盖导出时 860px 居中的默认宽度，导致“切换为浏览器宽度”按钮失效
          if (/max-width:\s*100%\s*!important/i.test(ruleText)) continue;
          // 收集内容相关样式
          if (/\.markdown-body|#write|#preview|\.preview-panel|:root|\.toc\b|\.mermaid|\.md-fences|\.md-alert|\.task-list-item|@media\s+print/i.test(ruleText)) {
            allCSS += '\n' + ruleText;
          }
        }
      } catch (e) {}
    }
  } catch (e) {}

  // 3. 附加 themeCompat 兼容层（变量映射）
  var compatStyle = document.getElementById('themeCompat');
  if (compatStyle && compatStyle.textContent) {
    allCSS += '\n' + compatStyle.textContent;
  }

  // 4. 通用兜底样式
  //    说明：.markdown-body blockquote 已由上方 document.styleSheets 收集（与渲染窗口一致）；
  //          此处仅补 display:block 兜底，避免个别主题把 blockquote 设为 flex 导致子元素横排。
  allCSS += '\n\n/* export compat */\n' +
    '#write.markdown-body { max-width: 860px; margin: 30px auto 60px; padding: 52px 80px 96px; box-sizing: border-box; line-height: 1.8; font-size: 16px; }\n' +
    /* 通用水平线兜底：用 :where() 降到 0 优先级，仅在主题未定义 hr 时生效，避免覆盖 animal-island 的猫爪分割线 */
    ':where(hr) { border: 0; height: 1px; background: linear-gradient(90deg, transparent, var(--border-semi, rgba(0,0,0,0.15)), transparent); margin: 2em 0; }\n' +
    '#write pre { background: var(--code-bg, #f5f2f1); color: var(--code-text, #7b6c71); border: 1px solid rgba(var(--accent-rgb, 232,133,155), 0.18); border-radius: 16px; padding: 1.4em; margin: 2em 0; overflow: auto; font-family: var(--font-mono, monospace); font-size: 14.5px; line-height: 1.6; position: relative; }\n' +
    '#write pre::before { content: ""; display: block; width: 64px; height: 10px; margin-bottom: 12px; border-radius: 0; background: radial-gradient(circle at 5px 5px, var(--code-dot-red, #d87070) 5px, transparent 5.5px), radial-gradient(circle at 23px 5px, var(--code-dot-yellow, #d8c870) 5px, transparent 5.5px), radial-gradient(circle at 41px 5px, var(--code-dot-green, #70c888) 5px, transparent 5.5px); background-size: 64px 10px; background-repeat: no-repeat; }\n' +
    '#write pre code { background: transparent; padding: 0; color: var(--code-ink, #443a3e); font-weight: normal; border: none; }\n' +
    // blockquote 修复：主题CSS可能设为 display:flex 导致子元素水平排列，恢复为 block
    '#write blockquote { display: block; }\n' +
    // 代码块圆点修复：确保 padding-top 足够容纳三色圆点（top:14px + height:10px + 间距 = 至少36px）
    '#write pre { padding-top: 20px; }\n';

  // 4.5 打印/PDF 安全兜底（防御性）：无论主题 CSS 来源如何，都在打印媒体下用 rgba 覆盖高风险变量，
  //     避免 color-mix(in oklch, ...) 在打印/PDF 渲染管线支持不完整时退化成实色黑块（如顶部横条）。
  //     限定在 @media print 内，避免影响导出 HTML 的屏幕显示（不改变 Everforest 等主题的边框外观）。
  //     利用 CSS 层叠：后写的同名变量覆盖前面的定义。--text-rgb/--accent-rgb 由主题 :root 提供。
  allCSS += '\n\n/* export print-safe rgba fallback (override color-mix oklch) */\n' +
    '@media print {\n' +
    '  :root {\n' +
    '    --shadow-sm: none;\n' +
    '    --shadow: none;\n' +
    '    --shadow-lg: none;\n' +
    '    --border: rgba(var(--text-rgb, 68, 58, 62), 0.10);\n' +
    '    --border-semi: rgba(var(--text-rgb, 68, 58, 62), 0.15);\n' +
    '    --accent-soft: rgba(var(--accent-rgb, 232, 133, 155), 0.12);\n' +
    '    --muted: rgba(var(--text-rgb, 68, 58, 62), 0.55);\n' +
    '  }\n' +
    '}\n';

  return allCSS;
}

/**
 * 从 Markdown 内容中提取第一个标题（h1 > h2 > h3 > h4 > h5 > h6）
 * 返回去掉 # 符号的标题文本，如果没有标题则返回空字符串
 */
function extractTitleFromMarkdown(text) {
  // 去掉 YAML front matter
  text = text.replace(/^---\n[\s\S]*?\n---\n?/, '');
  // 从 h1 到 h6 依次查找
  for (var level = 1; level <= 6; level++) {
    var hashes = '';
    for (var i = 0; i < level; i++) hashes += '#';
    var regex = new RegExp('^' + hashes + ' +(.+)$', 'm');
    var match = text.match(regex);
    if (match) {
      return match[1].trim().replace(/[#]+$/, '').trim();
    }
  }
  return '';
}

/**
 * 生成导出文件名
 * 规则：
 * 1. 如果是从本地打开的文件，使用原文件名（去掉扩展名）
 * 2. 如果是未命名文件，自动提取 Markdown 第一个标题作为文件名
 */
function getExportBaseName() {
  var name;

  // 规则1：优先使用本地打开的文件名（去掉扩展名）
  if (window._openedFileName) {
    name = window._openedFileName.replace(/\.(md|markdown|txt|text)$/i, '');
  }
  // 规则2：未打开文件时，从 Markdown 内容提取第一个标题作为名称
  else if (fileNameEl.textContent === t('unnamed') || fileNameEl.textContent === t('noFileOpen')) {
    name = extractTitleFromMarkdown(editor.value);
    if (!name) name = t('unnamed');
  }
  // 兜底：使用当前显示的文件名（去掉扩展名）
  else {
    name = fileNameEl.textContent.replace(/\.(md|markdown|txt|text)$/i, '');
  }

  // 清理非法文件名字符
  name = name.replace(/[\\/:*?"<>|]/g, '_').trim();
  // 限制长度，避免文件名过长
  if (name.length > 100) name = name.substring(0, 100);

  return name;
}

function getExportName(ext) {
  return getExportBaseName() + ext;
}

function downloadBlob(content, filename, mimeType) {
  var blob;
  if (typeof content === 'string') {
    blob = new Blob([content], { type: mimeType });
  } else {
    blob = content;
  }
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(function() {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

/**
 * （已移除早期 getInlineCSS() / fetchThemeCSS()：二者逻辑已被 collectAllStyles()
 *  完全取代，属冗余死代码。保留 getSafeCSS / getDarkSafeCSS 作为 fetch 失败时的回退。）
 */

/**
 * 安全 CSS —— 完整 bloom-petal 风格，不含 oklch / color-mix 替换为 hex / rgba
 * 用于 PDF 导出（html2canvas 不支持 oklch）
 * 颜色对照表（从 bloom-petal.css 提取）：
 *   --accent: oklch(64% 0.22 350)     → #e8859b
 *   --bg: oklch(98% 0.01 350)         → #faf8f7
 *   --surface: oklch(96% 0.015 350)   → #f5f2f1
 *   --surface-2: oklch(94% 0.02 350)  → #efede8
 *   --text: oklch(25% 0.02 354)       → #443a3e
 *   --text-semi: oklch(45% 0.02 354)  → #7b6c71
 *   --success: oklch(70% 0.1 150)      → #7cb87c
 *   --warning: oklch(75% 0.1 75)       → #d4c87a
 *   --error: oklch(60% 0.12 25)        → #c47070
 *   --info: oklch(62% 0.1 250)         → #7070c4
 *   --important: oklch(65% 0.16 280)   → #9070c4
 *   --code-dot-red: oklch(65% 0.12 25) → #d87070
 *   --code-dot-yellow: oklch(78% 0.12 85) → #d8c870
 *   --code-dot-green: oklch(72% 0.12 145) → #70c888
 */
function getSafeCSS() {
  return [
    '@charset "UTF-8";',
    ':root {',
    '  --space-unit: 8px;',
    '  --space-3xs: calc(var(--space-unit) * 0.25);',
    '  --space-2xs: calc(var(--space-unit) * 0.5);',
    '  --space-xs: calc(var(--space-unit) * 1);',
    '  --space-sm: calc(var(--space-unit) * 1.5);',
    '  --space-md: calc(var(--space-unit) * 2);',
    '  --space-lg: calc(var(--space-unit) * 3);',
    '  --space-xl: calc(var(--space-unit) * 4);',
    '  --space-2xl: calc(var(--space-unit) * 6);',
    '  --space-3xl: calc(var(--space-unit) * 8);',
    '  --accent: #e8859b;',
    '  --accent-rgb: 232, 133, 155;',
    '  --accent-hover: #d6788d;',
    '  --accent-active: #c56b80;',
    '  --accent-soft: rgba(232, 133, 155, 0.12);',
    '  --success: #7cb87c;',
    '  --warning: #d4c87a;',
    '  --error: #c47070;',
    '  --info: #7070c4;',
    '  --important: #9070c4;',
    '  --bg: #faf8f7;',
    '  --surface: #f5f2f1;',
    '  --surface-2: #efede8;',
    '  --text: #443a3e;',
    '  --text-rgb: 68, 58, 62;',
    '  --text-semi: #7b6c71;',
    '  --muted: rgba(68, 58, 62, 0.55);',
    '  --border: rgba(68, 58, 62, 0.10);',
    '  --border-semi: rgba(68, 58, 62, 0.20);',
    '  --shadow-sm: 0 2px 8px rgba(68, 58, 62, 0.04);',
    '  --shadow: 0 10px 30px rgba(68, 58, 62, 0.06);',
    '  --shadow-lg: 0 24px 60px rgba(68, 58, 62, 0.10);',
    '  --font-sans: "MiSans", "PingFang SC", "Microsoft YaHei", sans-serif;',
    '  --font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
    '  --selection: rgba(232, 133, 155, 0.20);',
    '  --code-bg: var(--surface);',
    '  --code-text: var(--text-semi);',
    '  --code-ink: var(--text);',
    '  --code-dot-red: #d87070;',
    '  --code-dot-yellow: #d8c870;',
    '  --code-dot-green: #70c888;',
    '  --white-rgb: 255, 255, 255;',
    '  --black-rgb: 0, 0, 0;',
    '}',
    'html, body {',
    '  background: radial-gradient(1400px circle at 16% 10%, rgba(232, 133, 155, 0.08), transparent 36%), linear-gradient(150deg, rgba(232, 133, 155, 0.05), transparent 48%), linear-gradient(180deg, rgba(255, 255, 255, 0.7), transparent 340px), #faf8f7;',
    '  color: #443a3e;',
    '  font-family: "MiSans", "PingFang SC", "Microsoft YaHei", sans-serif;',
    '  -webkit-font-smoothing: antialiased;',
    '}',
    '::selection { background: rgba(232, 133, 155, 0.20); }',
    '#write {',
    '  max-width: 860px;',
    '  line-height: 1.8;',
    '  font-size: 16px;',
    '  color: #443a3e;',
    '  margin: 0 auto;',
    '  padding: 48px 32px 64px;',
    '  background: linear-gradient(180deg, rgba(232, 133, 155, 0.12), transparent 460px), linear-gradient(120deg, rgba(255,255,255,0.70), transparent 70%);',
    '  border: 1px solid rgba(68, 58, 62, 0.10);',
    '  border-radius: 24px;',
    '  box-shadow: 0 24px 60px rgba(68, 58, 62, 0.10);',
    '}',
    '#write p { margin: 1.1em 0; }',
    '#write a { color: #e8859b; text-decoration: none; border-bottom: 1px solid transparent; }',
    '#write a:hover { border-bottom-color: #e8859b; background: transparent; }',
    '#write h1, #write h2, #write h3, #write h4, #write h5, #write h6 { color: #443a3e; font-weight: 800; line-height: 1.25; margin: 48px 0 16px; letter-spacing: -0.015em; position: relative; }',
    '#write h1 { font-size: 2.25em; letter-spacing: -0.02em; border-bottom: 1px solid rgba(232, 133, 155, 0.3); padding-bottom: 0.3em; }',
    '#write h2 { font-size: 1.68em; border-bottom: 1px solid rgba(232, 133, 155, 0.22); padding-bottom: 0.24em; color: rgba(68, 58, 62, 0.9); }',
    '#write h3 { font-size: 1.32em; color: rgba(68, 58, 62, 0.86); }',
    '#write h4 { font-size: 1.15em; color: rgba(68, 58, 62, 0.8); }',
    '#write h1::after, #write h2::after { content: ""; position: absolute; left: 0; bottom: -0.5em; width: 76px; height: 3px; background: linear-gradient(90deg, rgba(232, 133, 155, 0.45), transparent); border-radius: 999px; }',
    '#write h3::after { content: ""; position: absolute; left: 0; bottom: -0.38em; width: 44px; height: 2px; background: linear-gradient(90deg, rgba(232, 133, 155, 0.32), transparent); border-radius: 999px; }',
    '#write h4::after { content: ""; position: absolute; left: 0; bottom: -0.34em; width: 32px; height: 2px; background: linear-gradient(90deg, rgba(232, 133, 155, 0.22), transparent); border-radius: 999px; }',
    '#write hr { border: 0; height: 1px; background: linear-gradient(90deg, transparent, rgba(68, 58, 62, 0.20), transparent); margin: 64px 0; }',
    '#write blockquote { margin: 32px 0; padding: 24px 32px; background: rgba(232, 133, 155, 0.08); border-left: 4px solid #e8859b; border-radius: 14px; color: #443a3e; position: relative; box-shadow: 0 2px 8px rgba(232, 133, 155, 0.08); }',
    '#write blockquote p:first-child { margin-top: 0; }',
    '#write blockquote p:last-child { margin-bottom: 0; }',
    '#write ul, #write ol { padding-left: 1.5em; margin: 1em 0; }',
    '#write li { margin: 0.5em 0; }',
    '#write li>ul, #write li>ol { margin: 0.4em 0; }',
    '#write ul li::marker { color: rgba(232, 133, 155, 0.72); font-size: 0.98em; font-weight: 700; }',
    '#write ol li::marker { color: rgba(232, 133, 155, 0.72); font-weight: 800; font-variant-numeric: tabular-nums; }',
    '#write table { border-collapse: separate; border-spacing: 0; width: 100%; margin: 2em 0; border: 1px solid rgba(68, 58, 62, 0.10); border-radius: 14px; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.02); }',
    '#write th, #write td { padding: 0.75em 1em; border-bottom: 1px solid rgba(68, 58, 62, 0.10); }',
    '#write th { text-align: left; background: #f5f2f1; font-weight: 600; color: #443a3e; }',
    '#write tr:last-child td { border-bottom: 0; }',
    '#write tr:nth-child(even) td { background: rgba(232, 133, 155, 0.02); }',
    '#write code { font-family: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace; font-size: 0.88em; padding: 0.2em 0.45em; border-radius: 7px; background: rgba(232, 133, 155, 0.14); color: #e8859b; font-weight: 600; border: 1px solid rgba(232, 133, 155, 0.32); }',
    '#write pre { background: #f5f2f1; color: #7b6c71; border: 1px solid rgba(232, 133, 155, 0.18); border-radius: 16px; padding: 1.4em; margin: 2em 0; overflow: auto; box-shadow: 0 18px 50px rgba(68, 58, 62, 0.12); font-family: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace; font-size: 14.5px; line-height: 1.6; position: relative; }',
    '#write pre::before { content: ""; display: block; width: 64px; height: 10px; margin-bottom: 12px; border-radius: 0; background: radial-gradient(circle at 5px 5px, #d87070 5px, transparent 5.5px), radial-gradient(circle at 23px 5px, #d8c870 5px, transparent 5.5px), radial-gradient(circle at 41px 5px, #70c888 5px, transparent 5.5px); background-size: 64px 10px; background-repeat: no-repeat; }',
    '#write pre code { background: transparent; padding: 0; color: #443a3e; font-weight: normal; border: none; }',
    '#write img { max-width: 100%; height: auto; border-radius: 14px; box-shadow: 0 10px 30px rgba(68, 58, 62, 0.06); display: block; margin: 1.5em auto; }',
    '#write mark { background: linear-gradient(120deg, rgba(232, 133, 155, 0.25), rgba(232, 133, 155, 0.12)); color: inherit; padding: 0.12em 0.26em; border-radius: 9px; border: 1px solid rgba(232, 133, 155, 0.32); box-shadow: 0 10px 26px rgba(232, 133, 155, 0.18); }',
    '#write u { text-decoration: none; background-image: linear-gradient(120deg, rgba(232, 133, 155, 0.5), rgba(232, 133, 155, 0.18)); background-repeat: no-repeat; background-size: 100% 0.16em; background-position: 0 90%; border-radius: 4px; padding-bottom: 2px; }',
    '#write kbd { font-family: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace; font-size: 0.85em; padding: 0.2em 0.5em; border: 1px solid rgba(68, 58, 62, 0.20); border-bottom-width: 3px; border-radius: 8px; background: #faf8f7; color: #443a3e; margin: 0 0.2em; }',
    '#write strong { font-weight: 800; }',
    '#write em { font-style: italic; }',
    '#write del { text-decoration: line-through; opacity: 0.7; }',
  ].join('\n');
}

/**
 * 安全 CSS（暗色版本）—— bloom-petal-dark 风格，不含 oklch / color-mix
 * 颜色对照表（从 bloom-petal-dark.css 提取）：
 *   --accent: oklch(75% 0.18 350)      → #f0adc8
 *   --accent-rgb: 255, 170, 200
 *   --bg: oklch(28% 0.02 350)          → #484347
 *   --surface: oklch(34% 0.02 350)      → #565152
 *   --surface-2: oklch(40% 0.02 350)     → #645f5c
 *   --text: oklch(98% 0.01 350)         → #fff5f8
 *   --text-rgb: 255, 245, 248
 *   --text-semi: oklch(86% 0.02 350)     → #e4dce0
 *   --ink-rgb: 228, 220, 224
 *   --code-bg: oklch(24% 0.02 350)      → #3c383a
 *   --code-dot-red: oklch(65% 0.12 25)  → #d87070
 *   --code-dot-yellow: oklch(78% 0.12 85) → #d8c870
 *   --code-dot-green: oklch(72% 0.12 145) → #70c888
 */
function getDarkSafeCSS() {
  return [
    '@charset "UTF-8";',
    ':root {',
    '  --space-unit: 8px;',
    '  --space-3xs: calc(var(--space-unit) * 0.25);',
    '  --space-2xs: calc(var(--space-unit) * 0.5);',
    '  --space-xs: calc(var(--space-unit) * 1);',
    '  --space-sm: calc(var(--space-unit) * 1.5);',
    '  --space-md: calc(var(--space-unit) * 2);',
    '  --space-lg: calc(var(--space-unit) * 3);',
    '  --space-xl: calc(var(--space-unit) * 4);',
    '  --space-2xl: calc(var(--space-unit) * 6);',
    '  --space-3xl: calc(var(--space-unit) * 8);',
    '  --accent: #f0adc8;',
    '  --accent-rgb: 255, 170, 200;',
    '  --accent-hover: #f5bcd2;',
    '  --accent-active: #facadc;',
    '  --accent-soft: rgba(255, 170, 200, 0.18);',
    '  --success: #8cc48c;',
    '  --warning: #dcd48c;',
    '  --error: #d47878;',
    '  --info: #8888d4;',
    '  --important: #b088d4;',
    '  --bg: #484347;',
    '  --surface: #565152;',
    '  --surface-2: #645f5c;',
    '  --text: #fff5f8;',
    '  --text-rgb: 255, 245, 248;',
    '  --text-semi: #e4dce0;',
    '  --muted: rgba(255, 245, 248, 0.70);',
    '  --border: rgba(255, 245, 248, 0.12);',
    '  --border-semi: rgba(255, 245, 248, 0.22);',
    '  --shadow: 0 16px 48px rgba(0, 0, 0, 0.25);',
    '  --shadow-lg: 0 30px 80px rgba(0, 0, 0, 0.30);',
    '  --font-sans: "MiSans", "PingFang SC", "Microsoft YaHei", sans-serif;',
    '  --font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
    '  --selection: rgba(240, 173, 200, 0.35);',
    '  --code-bg: #3c383a;',
    '  --code-text: var(--text-semi);',
    '  --code-ink: var(--text);',
    '  --code-dot-red: #d87070;',
    '  --code-dot-yellow: #d8c870;',
    '  --code-dot-green: #70c888;',
    '  --white-rgb: 255, 255, 255;',
    '  --black-rgb: 0, 0, 0;',
    '}',
    'html, body {',
    '  background: radial-gradient(1200px circle at 18% 8%, rgba(255, 170, 200, 0.06), transparent 36%), linear-gradient(180deg, rgba(255,255,255,0.02), transparent 300px), #484347;',
    '  color: #fff5f8;',
    '  font-family: "MiSans", "PingFang SC", "Microsoft YaHei", sans-serif;',
    '  -webkit-font-smoothing: antialiased;',
    '}',
    '::selection { background: rgba(240, 173, 200, 0.35); }',
    '#write {',
    '  max-width: 880px;',
    '  line-height: 1.85;',
    '  letter-spacing: 0.015em;',
    '  font-size: 16px;',
    '  color: #fff5f8;',
    '  margin: 0 auto;',
    '  padding: 48px 32px 64px;',
    '  background: linear-gradient(180deg, rgba(255, 170, 200, 0.18), transparent 460px);',
    '  border: 1px solid rgba(255, 245, 248, 0.12);',
    '  border-radius: 22px;',
    '  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.30);',
    '}',
    '#write p { margin: 1.1em 0; color: #fff5f8; }',
    '#write a { color: #f0adc8; text-decoration: none; border-bottom: 1px solid transparent; }',
    '#write a:hover { color: #f5bcd2; border-bottom-color: rgba(255, 170, 200, 0.55); background: transparent; }',
    '#write h1, #write h2, #write h3, #write h4, #write h5, #write h6 { color: #fff5f8; font-weight: 800; line-height: 1.35; margin: 24px 0 16px; letter-spacing: -0.02em; position: relative; }',
    '#write h1 { font-size: 2.35em; border-bottom: 1px solid rgba(255, 170, 200, 0.32); padding-bottom: 0.35em; text-shadow: 0 10px 36px rgba(0, 0, 0, 0.35); }',
    '#write h2 { font-size: 1.82em; border-bottom: 1px solid rgba(255, 170, 200, 0.24); padding-bottom: 0.3em; color: rgba(228, 220, 224, 0.92); }',
    '#write h3 { font-size: 1.36em; color: rgba(228, 220, 224, 0.88); }',
    '#write h4 { font-size: 1.18em; color: rgba(228, 220, 224, 0.82); }',
    '#write h1::after, #write h2::after { content: ""; position: absolute; left: 0; bottom: -0.52em; width: 78px; height: 3px; background: linear-gradient(90deg, rgba(255, 170, 200, 0.5), transparent); border-radius: 999px; }',
    '#write h3::after { content: ""; position: absolute; left: 0; bottom: -0.4em; width: 48px; height: 2px; background: linear-gradient(90deg, rgba(255, 170, 200, 0.35), transparent); border-radius: 999px; }',
    '#write h4::after { content: ""; position: absolute; left: 0; bottom: -0.35em; width: 36px; height: 2px; background: linear-gradient(90deg, rgba(255, 170, 200, 0.25), transparent); border-radius: 999px; }',
    '#write hr { border: 0; height: 2px; background: linear-gradient(90deg, transparent, rgba(255, 245, 248, 0.22), transparent); margin: 48px 0; }',
    '#write blockquote { margin: 24px 0; padding: 24px 32px; background: rgba(255, 170, 200, 0.12); border: 1px solid rgba(255, 170, 200, 0.18); border-left: 4px solid #f0adc8; border-radius: 14px; color: #fff5f8; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25); position: relative; }',
    '#write blockquote p:first-child { margin-top: 0; }',
    '#write blockquote p:last-child { margin-bottom: 0; }',
    '#write ul, #write ol { padding-left: 1.5em; margin: 1em 0; }',
    '#write li { margin: 0.5em 0; }',
    '#write li>ul, #write li>ol { margin: 0.4em 0; }',
    '#write ul li::marker { color: rgba(255, 170, 200, 0.72); font-size: 0.98em; font-weight: 700; }',
    '#write ol li::marker { color: rgba(255, 170, 200, 0.72); font-weight: 800; font-variant-numeric: tabular-nums; }',
    '#write table { border-collapse: separate; border-spacing: 0; width: 100%; margin: 2em 0; border: 1px solid rgba(255, 245, 248, 0.12); border-radius: 14px; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08); }',
    '#write th, #write td { padding: 0.75em 1em; border-bottom: 1px solid rgba(255, 245, 248, 0.12); }',
    '#write th { text-align: left; background: #565152; font-weight: 600; color: #fff5f8; }',
    '#write tr:last-child td { border-bottom: 0; }',
    '#write tr:nth-child(even) td { background: rgba(255, 170, 200, 0.03); }',
    '#write code { font-family: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace; font-size: 0.88em; padding: 0.2em 0.45em; border-radius: 7px; background: rgba(255, 170, 200, 0.18); color: #f0adc8; font-weight: 600; border: 1px solid rgba(255, 170, 200, 0.30); }',
    '#write pre { background: #3c383a; color: #e4dce0; border: 1px solid rgba(255, 170, 200, 0.15); border-radius: 16px; padding: 1.4em; margin: 2em 0; overflow: auto; box-shadow: 0 18px 50px rgba(0, 0, 0, 0.25); font-family: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace; font-size: 14.5px; line-height: 1.6; position: relative; }',
    '#write pre::before { content: ""; display: block; width: 64px; height: 10px; margin-bottom: 12px; border-radius: 0; background: radial-gradient(circle at 5px 5px, #d87070 5px, transparent 5.5px), radial-gradient(circle at 23px 5px, #d8c870 5px, transparent 5.5px), radial-gradient(circle at 41px 5px, #70c888 5px, transparent 5.5px); background-size: 64px 10px; background-repeat: no-repeat; }',
    '#write pre code { background: transparent; padding: 0; color: #fff5f8; font-weight: normal; border: none; }',
    '#write img { max-width: 100%; height: auto; border-radius: 14px; box-shadow: 0 16px 48px rgba(0, 0, 0, 0.25); display: block; margin: 1.5em auto; }',
    '#write mark { background: linear-gradient(120deg, rgba(255, 170, 200, 0.30), rgba(255, 170, 200, 0.15)); color: inherit; padding: 0.12em 0.26em; border-radius: 9px; border: 1px solid rgba(255, 170, 200, 0.30); }',
    '#write u { text-decoration: none; background-image: linear-gradient(120deg, rgba(255, 170, 200, 0.5), rgba(255, 170, 200, 0.20)); background-repeat: no-repeat; background-size: 100% 0.16em; background-position: 0 90%; border-radius: 4px; padding-bottom: 2px; }',
    '#write kbd { font-family: ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace; font-size: 0.85em; padding: 0.2em 0.5em; border: 1px solid rgba(255, 245, 248, 0.22); border-bottom-width: 3px; border-radius: 8px; background: #484347; color: #fff5f8; margin: 0 0.2em; }',
    '#write strong { font-weight: 800; }',
    '#write em { font-style: italic; }',
    '#write del { text-decoration: line-through; opacity: 0.7; }',
  ].join('\n');
}

// ===== 图片点击查看 lightbox（渲染窗口与导出 HTML 共用同一份脚本） =====
// 功能：滚轮向上放大/向下缩小、拖拽平移、关闭按钮、画中画（原生 PiP，失败回退浮动小窗）
var IMG_LIGHTBOX_SCRIPT = `
(function(){
  function clamp(v, min, max){ return Math.max(min, Math.min(max, v)); }
  var ICON = {
    prev:   '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
    next:   '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
    zoomin: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
    zoomout:'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>',
    rotL:   '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>',
    rotR:   '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.13-9.36L23 10"/></svg>',
    reset:  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="1" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="1" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="23" y2="12"/></svg>',
    pip:    '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="14" rx="2"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="17" x2="12" y2="20"/></svg>',
    close:  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
  };
  function init(root){
    if (!root || root.__imgLbBound) return;
    root.__imgLbBound = true;
    root.addEventListener('click', function(e){
      var t = e.target;
      if (!t || t.tagName !== 'IMG') return;
      if (t.closest('.katex, .katex-html, .mermaid, pre, code')) return;
      e.preventDefault();
      openLb(t, root);
    });
  }
  function openLb(img, root){
    if (!root) root = (img.closest('#preview') || img.closest('#write')) || document;
    var ov = document.createElement('div');
    ov.className = 'img-lightbox-overlay';
    ov.innerHTML =
      '<div class="img-lightbox-toolbar">' +
        '<div class="img-lb-group">' +
          '<button class="img-lb-btn" data-act="prev" title="上一张 (←)">' + ICON.prev + '</button>' +
          '<button class="img-lb-btn" data-act="next" title="下一张 (→)">' + ICON.next + '</button>' +
        '</div>' +
        '<span class="img-lb-sep"></span>' +
        '<div class="img-lb-group">' +
          '<button class="img-lb-btn" data-act="in" title="放大">' + ICON.zoomin + '</button>' +
          '<button class="img-lb-btn" data-act="out" title="缩小">' + ICON.zoomout + '</button>' +
          '<button class="img-lb-btn" data-act="rot-left" title="向左旋转 90° ([)">' + ICON.rotL + '</button>' +
          '<button class="img-lb-btn" data-act="rot-right" title="向右旋转 90° (])">' + ICON.rotR + '</button>' +
          '<button class="img-lb-btn" data-act="reset" title="重置缩放与旋转">' + ICON.reset + '</button>' +
        '</div>' +
        '<span class="img-lb-sep"></span>' +
        '<div class="img-lb-group">' +
          '<button class="img-lb-btn" data-act="pip" title="画中画">' + ICON.pip + '</button>' +
        '</div>' +
        '<button class="img-lb-btn img-lb-close" data-act="close" title="关闭查看器 (Esc)">' + ICON.close + '</button>' +
      '</div>' +
      '<div class="img-lb-counter"></div>' +
      '<img class="img-lightbox-img">';
    var im = ov.querySelector('.img-lightbox-img');
    var counter = ov.querySelector('.img-lb-counter');
    var prevBtn = ov.querySelector('[data-act="prev"]');
    var nextBtn = ov.querySelector('[data-act="next"]');
    document.body.appendChild(ov);
    requestAnimationFrame(function(){ ov.classList.add('open'); });
    var scale = 1, tx = 0, ty = 0, rot = 0;
    function apply(){ im.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ') rotate(' + rot + 'deg)'; }
    function reset(){ scale = 1; tx = 0; ty = 0; rot = 0; apply(); }
    function rotate(delta){ rot = (rot + delta) % 360; apply(); }
    var imgs = Array.prototype.slice.call(root.querySelectorAll('img')).filter(function(el){
      return !el.closest('.katex, .katex-html, .mermaid, pre, code');
    });
    var idx = imgs.indexOf(img); if (idx < 0) idx = 0;
    function showImg(n){
      if (!imgs.length) return;
      idx = (n + imgs.length) % imgs.length;
      var el = imgs[idx];
      im.src = el.currentSrc || el.src;
      im.alt = el.alt || '';
      counter.textContent = (idx + 1) + ' / ' + imgs.length;
      prevBtn.classList.toggle('is-disabled', imgs.length <= 1);
      nextBtn.classList.toggle('is-disabled', imgs.length <= 1);
      reset();
    }
    showImg(idx);
    function onWheel(e){
      e.preventDefault();
      var f = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      var ns = clamp(scale * f, 0.2, 12);
      if (ns === scale) return;
      var r = ov.getBoundingClientRect();
      var cx = e.clientX - r.left - r.width / 2;
      var cy = e.clientY - r.top - r.height / 2;
      tx = cx - (cx - tx) * (ns / scale);
      ty = cy - (cy - ty) * (ns / scale);
      scale = ns; apply();
    }
    var dragging = false, sx = 0, sy = 0, stx = 0, sty = 0;
    function onDown(e){
      if (scale <= 1) return;
      dragging = true; sx = e.clientX; sy = e.clientY; stx = tx; sty = ty;
      im.classList.add('grabbing'); e.preventDefault();
    }
    function onMove(e){
      if (!dragging) return;
      tx = stx + (e.clientX - sx); ty = sty + (e.clientY - sy); apply();
    }
    function onUp(){ dragging = false; im.classList.remove('grabbing'); }
    var tDrag = false, tsx = 0, tsy = 0, ttx = 0, tty = 0;
    function onTS(e){
      if (scale <= 1) return;
      var t0 = e.touches[0]; tDrag = true; tsx = t0.clientX; tsy = t0.clientY; ttx = tx; tty = ty;
    }
    function onTM(e){
      if (!tDrag) return;
      var t0 = e.touches[0]; tx = ttx + (t0.clientX - tsx); ty = tty + (t0.clientY - tsy); apply();
    }
    function onTE(){ tDrag = false; }
    ov.addEventListener('wheel', onWheel, { passive: false });
    im.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    im.addEventListener('touchstart', onTS, { passive: true });
    im.addEventListener('touchmove', onTM, { passive: true });
    im.addEventListener('touchend', onTE);
    ov.querySelector('.img-lightbox-toolbar').addEventListener('click', function(e){
      var b = e.target.closest('.img-lb-btn'); if (!b) return;
      var act = b.getAttribute('data-act');
      if (act === 'in'){ scale = clamp(scale * 1.2, 0.2, 12); apply(); }
      else if (act === 'out'){ scale = clamp(scale / 1.2, 0.2, 12); apply(); }
      else if (act === 'rot-left'){ rotate(-90); }
      else if (act === 'rot-right'){ rotate(90); }
      else if (act === 'reset'){ reset(); }
      else if (act === 'prev'){ showImg(idx - 1); }
      else if (act === 'next'){ showImg(idx + 1); }
      else if (act === 'close'){ closeLb(); }
      else if (act === 'pip'){ doPiP(im.src); }
    });
    ov.addEventListener('click', function(e){ if (e.target === ov) closeLb(); });
    function closeLb(){
      ov.classList.remove('open');
      setTimeout(function(){ ov.remove(); }, 150);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.removeEventListener('keydown', onKey);
    }
    function onKey(e){
      if (e.key === 'Escape') { closeLb(); }
      else if (e.key === 'ArrowLeft') { showImg(idx - 1); }
      else if (e.key === 'ArrowRight') { showImg(idx + 1); }
      else if (e.key === '[') { rotate(-90); }
      else if (e.key === ']') { rotate(90); }
    }
    document.addEventListener('keydown', onKey);
    function doPiP(url){
      try {
        if (!document.pictureInPictureEnabled) throw 0;
        var tmp = new Image();
        tmp.crossOrigin = 'anonymous';
        tmp.onload = function(){
          try {
            var c = document.createElement('canvas');
            c.width = tmp.naturalWidth || 800; c.height = tmp.naturalHeight || 600;
            c.getContext('2d').drawImage(tmp, 0, 0);
            var v = document.createElement('video');
            var stream = c.captureStream();
            v.muted = true; v.srcObject = stream;
            v.addEventListener('leavepictureinpicture', function(){ stream.getTracks().forEach(function(t){ t.stop(); }); });
            v.play().then(function(){ return v.requestPictureInPicture(); }).catch(function(){ stream.getTracks().forEach(function(t){ t.stop(); }); fallbackMini(url); });
          } catch (err){ fallbackMini(url); }
        };
        tmp.onerror = function(){ fallbackMini(url); };
        tmp.src = url;
      } catch (err){ fallbackMini(url); }
    }
    function fallbackMini(url){
      if (document.querySelector('.img-lb-mini')) return;
      var mini = document.createElement('div');
      mini.className = 'img-lb-mini';
      mini.innerHTML = '<img src="' + url + '" alt=""><button class="img-lb-mini-close" title="关闭">✕</button>';
      document.body.appendChild(mini);
      var mDrag = false, mx = 0, my = 0, mtx = 0, mty = 0;
      mini.addEventListener('mousedown', function(e){
        if (e.target.closest('.img-lb-mini-close')) return;
        mDrag = true; mx = e.clientX; my = e.clientY; mtx = mini.offsetLeft; mty = mini.offsetTop;
      });
      function onMiniMove(e){
        if (!mDrag) return;
        mini.style.left = (mtx + e.clientX - mx) + 'px';
        mini.style.top = (mty + e.clientY - my) + 'px';
        mini.style.right = 'auto'; mini.style.bottom = 'auto';
      }
      function onMiniUp(){ mDrag = false; }
      window.addEventListener('mousemove', onMiniMove);
      window.addEventListener('mouseup', onMiniUp);
      mini.querySelector('.img-lb-mini-close').addEventListener('click', function(e){
        e.stopPropagation();
        window.removeEventListener('mousemove', onMiniMove);
        window.removeEventListener('mouseup', onMiniUp);
        mini.remove();
      });
    }
  }
  init(document.getElementById('preview'));
  init(document.getElementById('write'));
})();
`;
(function injectImageLightbox(){
  if (document.getElementById('preview')) {
    var s = document.createElement('script');
    s.textContent = IMG_LIGHTBOX_SCRIPT;
    document.body.appendChild(s);
  }
})();

// ===== 拖拽分隔线调整面板比例 =====
var divider = document.getElementById('divider');
var editorPanel = document.getElementById('editorPanel');
var previewPanel = document.getElementById('previewPanel');
var isDragging = false;

divider.addEventListener('mousedown', function(e) {
  isDragging = true;
  divider.classList.add('active');
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  e.preventDefault();
});

document.addEventListener('mousemove', function(e) {
  if (!isDragging) return;
  var container = document.querySelector('.editor-container');
  var rect = container.getBoundingClientRect();
  var x = e.clientX - rect.left;
  var pct = Math.max(20, Math.min(80, (x / rect.width) * 100));
  editorPanel.style.flex = 'none';
  editorPanel.style.width = pct + '%';
  previewPanel.style.flex = 'none';
  previewPanel.style.width = (100 - pct) + '%';
});

document.addEventListener('mouseup', function() {
  if (isDragging) {
    isDragging = false;
    divider.classList.remove('active');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }
});

// ===== 同步滚动（任务5）— 基于标题对齐 =====
/** 用户的同步滚动偏好，只有 toggleSyncScroll() 会改它 */
var _syncScroll = storeGet('kattybb-sync-scroll') !== 'false';

/**
 * 程序化跳转期间的临时暂停标记。
 *
 * ⚠ 以前的做法是直接把 _syncScroll 置 false、再「还原成跳转前的值」：一旦跳转发生在
 *   另一次跳转（或脚注跳转）的暂停期内，取到的「跳转前值」就是 false，还原之后
 *   同步滚动被**永久关掉**——表现为「点目录只跳预览、源码不动」，且只有刷新页面
 *   才恢复（刷新才会重新读 localStorage）。
 *   所以暂停必须用独立标记，绝不能复用偏好开关。
 */
var _syncPaused = false;

/** 恢复同步的看门狗令牌：新一次跳转会让上一轮看门狗作废 */
var _syncResumeToken = 0;

/**
 * 等预览与编辑器都真正停下来之后，再恢复同步滚动。
 *
 * ⚠ 不能用固定 1 秒定时器：平滑滚动是异步的，长文档里动画可能比 1 秒更久。
 *   提前恢复会让对侧的回灌把刚跳过去的一侧又拽回来——表现为「预览跳了、源码不动」，
 *   而且点击越快越容易撞上（后一次跳转把计时器重置，两次动画叠在一起更晚才停）。
 *   这里改为：连续 6 帧（约 100ms）两侧 scrollTop 都不再变化，才认为动画结束。
 */
function resumeSyncWhenSettled(onSettled) {
  var token = ++_syncResumeToken;
  var lastP = previewPanel.scrollTop;
  var lastE = editor.scrollTop;
  var stable = 0;
  // 兜底放宽到 6 秒：文档里带 Sketchfab iframe / Mermaid 时单帧可能被拖到几百毫秒
  // （控制台实测 rAF 单帧 658ms），太短的兜底会在动画真正停下之前就恢复同步
  var deadline = Date.now() + 6000;

  function tick() {
    if (token !== _syncResumeToken) return;   // 已有新的跳转接管，本轮作废
    var p = previewPanel.scrollTop;
    var e = editor.scrollTop;
    if (p === lastP && e === lastE) stable++;
    else stable = 0;
    lastP = p;
    lastE = e;

    if (stable >= 4 || Date.now() > deadline) {
      _syncPaused = false;
      // 恢复之后再加 350ms 静默期：动画收尾那几帧的残余 scroll 事件一律忽略。
      // 少了这一步，这些残余事件仍会把刚跳过去的一侧拽回原地。
      var quiet = Date.now() + 350;
      _syncLockPreviewUntil = quiet;
      _syncLockEditorUntil = quiet;
      if (onSettled) onSettled();
      return;
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function toggleSyncScroll() {
  _syncScroll = !_syncScroll;
  storeSet('kattybb-sync-scroll', _syncScroll);
  var btn = document.getElementById('syncScrollBtn');
  if (_syncScroll) {
    btn.classList.add('active');
    showToast(t('syncScrollOn'));
  } else {
    btn.classList.remove('active');
    showToast(t('syncScrollOff'));
  }
}

/**
 * 获取编辑器中所有标题的行号和层级
 * 返回 [{line: 行号(0-based), level: 标题层级, text: 标题文本}, ...]
 */
// 编辑区标题缓存：滚动同步每帧都要读标题，避免每次 scroll 重新 split 全文
var _eHeadCache = { text: null, result: null };
function getEditorHeadings() {
  if (_eHeadCache.text === editor.value && _eHeadCache.result) return _eHeadCache.result;
  var lines = editor.value.split('\n');
  var headings = [];
  var st = { inFenced: false, fenceChar: '' };
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (fenceDelimiter(line, st)) continue;
    if (st.inFenced || line.match(/^( {4}|\t)/)) continue;
    var m = line.match(/^(#{1,6})\s+(.+)$/);
    if (m) {
      headings.push({ line: i, level: m[1].length, text: m[2].replace(/[#]+$/, '').trim() });
    }
  }
  _eHeadCache.text = editor.value;
  _eHeadCache.result = headings;
  return headings;
}

/**
 * 获取预览区中所有标题元素的位置
 * 返回 [{top: 相对于预览面板顶部的位置, level: 标题层级, id: 标题id}, ...]
 */
function getPreviewHeadings() {
  var headingEls = preview.querySelectorAll('h1, h2, h3, h4, h5, h6');
  var panelRect = previewPanel.getBoundingClientRect();
  var result = [];
  headingEls.forEach(function(el) {
    var rect = el.getBoundingClientRect();
    result.push({
      top: rect.top - panelRect.top + previewPanel.scrollTop,
      level: parseInt(el.tagName.charAt(1)),
      id: el.id
    });
  });
  return result;
}

/**
 * 基于标题对齐的同步滚动：编辑器 → 预览
 * 找到编辑器当前可见的标题区间，映射到预览区对应标题的位置
 */
function syncEditorToPreview() {
  var eHeadings = getEditorHeadings();
  var pHeadings = getPreviewHeadings();

  if (eHeadings.length === 0 || pHeadings.length === 0) {
    var maxEditor = editor.scrollHeight - editor.clientHeight;
    var ratio = maxEditor > 0 ? editor.scrollTop / maxEditor : 0;
    var maxPreview = previewPanel.scrollHeight - previewPanel.clientHeight;
    _syncScrollTo(previewPanel, ratio * maxPreview);
    return;
  }

  var currentScroll = editor.scrollTop;
  var currentLine = currentScroll / (parseFloat(getComputedStyle(editor).lineHeight) || 24);

  var eIdx = -1;
  for (var i = eHeadings.length - 1; i >= 0; i--) {
    if (eHeadings[i].line <= currentLine) {
      eIdx = i;
      break;
    }
  }

  if (eIdx < 0) {
    var firstELine = eHeadings[0].line;
    var firstPTop = pHeadings.length > 0 ? pHeadings[0].top : 0;
    var ratio = firstELine > 0 ? currentLine / firstELine : 0;
    _syncScrollTo(previewPanel, ratio * firstPTop);
    return;
  }

  var eStart = eHeadings[eIdx].line;
  var eEnd = (eIdx + 1 < eHeadings.length) ? eHeadings[eIdx + 1].line : editor.value.split('\n').length;

  var pStart = (eIdx < pHeadings.length) ? pHeadings[eIdx].top : (previewPanel.scrollHeight - previewPanel.clientHeight);
  var pEnd = (eIdx + 1 < pHeadings.length) ? pHeadings[eIdx + 1].top : (previewPanel.scrollHeight - previewPanel.clientHeight);

  var eRatio = (eEnd > eStart) ? (currentLine - eStart) / (eEnd - eStart) : 0;
  eRatio = Math.max(0, Math.min(1, eRatio));
  _syncScrollTo(previewPanel, pStart + eRatio * (pEnd - pStart));
}

/**
 * 基于标题对齐的同步滚动：预览 → 编辑器
 */
function editorPosFromPreview() {
  var eHeadings = getEditorHeadings();
  var pHeadings = getPreviewHeadings();

  if (eHeadings.length === 0 || pHeadings.length === 0) {
    var maxPreview = previewPanel.scrollHeight - previewPanel.clientHeight;
    var ratio = maxPreview > 0 ? previewPanel.scrollTop / maxPreview : 0;
    var maxEditor = editor.scrollHeight - editor.clientHeight;
    return ratio * maxEditor;
  }

  var currentScroll = previewPanel.scrollTop;

  var pIdx = -1;
  for (var i = pHeadings.length - 1; i >= 0; i--) {
    if (pHeadings[i].top <= currentScroll + 10) {
      pIdx = i;
      break;
    }
  }

  var lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 24;

  if (pIdx < 0) {
    var firstPTop = pHeadings[0].top;
    var firstELine = eHeadings[0].line;
    var firstRatio = firstPTop > 0 ? currentScroll / firstPTop : 0;
    return firstRatio * firstELine * lineHeight;
  }

  var pStart = pHeadings[pIdx].top;
  var pEnd = (pIdx + 1 < pHeadings.length) ? pHeadings[pIdx + 1].top : (previewPanel.scrollHeight - previewPanel.clientHeight);

  var eStartLine = (pIdx < eHeadings.length) ? eHeadings[pIdx].line : 0;
  var eEndLine = (pIdx + 1 < eHeadings.length) ? eHeadings[pIdx + 1].line : editor.value.split('\n').length;

  var pRatio = (pEnd > pStart) ? (currentScroll - pStart) / (pEnd - pStart) : 0;
  pRatio = Math.max(0, Math.min(1, pRatio));
  return (eStartLine + pRatio * (eEndLine - eStartLine)) * lineHeight;
}

/**
 * 基于标题对齐的同步滚动：预览 → 编辑器
 *
 * 映射逻辑抽到 editorPosFromPreview()，这样脚注跳转（需要平滑动画而非瞬间赋值）
 * 能复用同一套映射，只是换一种写入方式。
 */
function syncPreviewToEditor() {
  _syncScrollTo(editor, editorPosFromPreview());
}

// 同步滚动监听
var _isSyncing = false;

/**
 * 程序化写入某一侧滚动位置后，短暂屏蔽「该侧自己」的 scroll 事件。
 *
 * 为什么需要：scroll 事件是异步派发的，而 _isSyncing 只靠 requestAnimationFrame 复位，
 * 时序上并不保证能盖住回灌的那一次——我们把对侧滚过去，对侧立刻回调又把这一侧拽回来。
 * 两个方向的映射（按行 ↔ 按标题区间）本来就不互逆，来回换算必然产生偏差；
 * 滚到结尾时尤其明显：目标值越界被浏览器夹紧，偏差被放大成持续抖动的来回拉扯。
 */
var _syncLockEditorUntil = 0;
var _syncLockPreviewUntil = 0;

function _syncScrollTo(el, top) {
  var max = el.scrollHeight - el.clientHeight;
  if (max < 0) max = 0;
  var v = Math.max(0, Math.min(top, max));      // 夹紧到合法区间，别靠浏览器被动夹紧
  if (Math.abs(el.scrollTop - v) < 1) return;   // 亚像素差异直接忽略，避免放大成抖动
  el.scrollTop = v;
  var until = Date.now() + 150;
  if (el === previewPanel) _syncLockPreviewUntil = until;
  else _syncLockEditorUntil = until;
}

var _syncEditorRaf = 0;
var _syncPreviewRaf = 0;
editor.addEventListener('scroll', function() {
  if (!_syncScroll || _syncPaused || _isSyncing || _isPreviewUpdating()) return;
  if (Date.now() < _syncLockEditorUntil) return;   // 这次滚动是我们自己写的，别再同步回去
  if (_syncEditorRaf) return;                      // rAF 节流：一帧最多同步一次
  _syncEditorRaf = requestAnimationFrame(function() {
    _syncEditorRaf = 0;
    if (!_syncScroll || _syncPaused || _isSyncing || _isPreviewUpdating()) return;
    if (Date.now() < _syncLockEditorUntil) return;
    _isSyncing = true;
    syncEditorToPreview();
    requestAnimationFrame(function() { _isSyncing = false; });
  });
});

previewPanel.addEventListener('scroll', function() {
  if (!_syncScroll || _syncPaused || _isSyncing || _isPreviewUpdating()) return;
  if (Date.now() < _syncLockPreviewUntil) return;
  if (_syncPreviewRaf) return;
  _syncPreviewRaf = requestAnimationFrame(function() {
    _syncPreviewRaf = 0;
    if (!_syncScroll || _syncPaused || _isSyncing || _isPreviewUpdating()) return;
    if (Date.now() < _syncLockPreviewUntil) return;
    _isSyncing = true;
    syncPreviewToEditor();
    requestAnimationFrame(function() { _isSyncing = false; });
  });
});

// ===== 视图模式（任务8）=====
// 远程文档（?file=）本次会话强制「仅预览」；否则沿用用户保存的偏好
var _viewMode = _remoteForcePreview ? 'preview' : (storeGet('kattybb-view-mode') || 'split');
// 多标签：活动标签为只读远程文档时强制仅预览（不写用户偏好）。
// 必须放在 _viewMode 声明之后，启动期 _restoreTab 不改视图，由此处统一接管。
if (_activeTab() && _activeTab().ro) _viewMode = 'preview';
_tabsBootDone = true;

// ===== 工具栏收起 / 展开 =====
// 默认：窄屏（≤760px）或仅预览模式都收起——阅读场景下工具栏里大部分按钮
// （打开文件、导出、视图切换、编辑器相关）统统用不上。
// ⚠ 必须放在 var _viewMode 之后：默认条件依赖 _viewMode，写在其之前会因
//   变量提升拿到 undefined（与 _remoteForcePreview 是同一类坑）。
var _toolbarCollapsed
var _toolbarUserToggled = storeGet('kattybb-toolbar-collapsed') !== null
if (_toolbarUserToggled) {
  _toolbarCollapsed = storeGet('kattybb-toolbar-collapsed') === 'true'
} else {
  _toolbarCollapsed = window.innerWidth <= 760 || _viewMode === 'preview'
}

/**
 * 应用收起状态。
 * 这里只管 body 上的类与按钮文案。fmt-toolbar 不在此处理——
 * 它的 display 被 applyViewMode 写成内联样式，内联优先级高于任何 CSS 选择器，
 * 只能在 applyViewMode 末尾用 JS 覆盖（否则就得用 !important）。
 */
function applyToolbarCollapsed() {
  document.body.classList.toggle('toolbar-collapsed', _toolbarCollapsed)
  var btn = document.getElementById('toolbarCollapseBtn')
  if (btn) btn.title = _toolbarCollapsed ? t('toolbarExpand') : t('toolbarCollapse')
}

function toggleToolbarCollapsed() {
  _toolbarUserToggled = true   // 手动切换过，之后不再自动判定
  _toolbarCollapsed = !_toolbarCollapsed
  storeSet('kattybb-toolbar-collapsed', _toolbarCollapsed ? 'true' : 'false')
  applyToolbarCollapsed()
  // 必须重跑 applyViewMode：fmt-toolbar 的显示由它按视图模式决定，
  // 展开时需要靠它恢复，不能只改 body 类
  applyViewMode()
}

// 窄屏判定随窗口变化重算（手机横竖屏切换）；用户手动选过则不再自动介入
var _toolbarResizeTimer = null
window.addEventListener('resize', function () {
  if (_toolbarUserToggled) return
  clearTimeout(_toolbarResizeTimer)
  _toolbarResizeTimer = setTimeout(function () {
    var next = window.innerWidth <= 760 || _viewMode === 'preview'
    if (next === _toolbarCollapsed) return
    _toolbarCollapsed = next
    applyViewMode()
  }, 200)
})

function setViewMode(mode) {
  _viewMode = mode;
  storeSet('kattybb-view-mode', mode);
  applyViewMode();
}

function applyViewMode() {
  var ep = document.getElementById('editorPanel');
  var pp = document.getElementById('previewPanel');
  var dv = document.getElementById('divider');
  var fmtToolbar = document.getElementById('fmtToolbar');

  // 重置 flex/width
  ep.style.flex = '';
  ep.style.width = '';
  pp.style.flex = '';
  pp.style.width = '';
  pp.style.maxWidth = '';
  pp.style.padding = '';

  var noteBtn = document.getElementById('noteToggleBtn');
  var wideBtn = document.getElementById('wideScreenBtn');
  var notePanel = document.getElementById('notePanel');

  if (_viewMode === 'editor') {
    ep.style.display = 'flex';
    pp.style.display = 'none';
    dv.style.display = 'none';
    ep.style.flex = '1';
    if (noteBtn) noteBtn.style.display = 'none';
    if (wideBtn) wideBtn.style.display = 'none';
    if (notePanel) notePanel.style.display = 'none';
    if (fmtToolbar) fmtToolbar.style.display = 'flex';
  } else if (_viewMode === 'preview') {
    // 仅预览默认收起笔记：该模式常是被动进入的（如从分栏切过来、或打开远程文档），
    // 笔记面板默认展开会挤占阅读区。用户手动开过之后就不再强制。
    if (!_noteToggledByUser) _noteVisible = false;
    ep.style.display = 'none';
    pp.style.display = 'block';
    dv.style.display = 'none';
    pp.style.flex = '1';
    if (noteBtn) noteBtn.style.display = 'inline-flex';
    if (wideBtn) wideBtn.style.display = 'inline-flex';
    if (_isWideScreen) {
      notePanel.style.display = 'none';
      _noteVisible = false;
      pp.style.maxWidth = '100%';
      pp.style.padding = '0';
      var markdownBody = pp.querySelector('.markdown-body');
      if (markdownBody) {
        markdownBody.style.maxWidth = '100%';
        markdownBody.style.margin = '0';
        markdownBody.style.borderRadius = '0';
        markdownBody.style.border = 'none';
        markdownBody.style.boxShadow = 'none';
        markdownBody.style.background = 'transparent';
        markdownBody.style.padding = '20px 40px';
      }
    } else {
      if (_noteVisible && notePanel) notePanel.style.display = 'flex';
      else if (notePanel) notePanel.style.display = 'none';
    }
    if (noteBtn) noteBtn.classList.toggle('active', _noteVisible);
    if (wideBtn) {
      wideBtn.classList.toggle('active', _isWideScreen);
      wideBtn.title = _isWideScreen ? t('wideScreenOff') : t('wideScreenOn');
    }
    if (fmtToolbar) fmtToolbar.style.display = 'none';
  } else {
    ep.style.display = 'flex';
    pp.style.display = 'block';
    dv.style.display = 'block';
    ep.style.flex = '1';
    pp.style.flex = '1';
    if (noteBtn) noteBtn.style.display = 'none';
    if (wideBtn) wideBtn.style.display = 'none';
    if (notePanel) notePanel.style.display = 'none';
    if (fmtToolbar) fmtToolbar.style.display = 'flex';
  }

  // 更新按钮状态
  document.getElementById('viewModeEditor').classList.toggle('active', _viewMode === 'editor');
  document.getElementById('viewModeSplit').classList.toggle('active', _viewMode === 'split');
  document.getElementById('viewModePreview').classList.toggle('active', _viewMode === 'preview');

  // fmt-toolbar 的 display 已由上面的分支写成内联样式，内联优先级高于任何 CSS
  // 选择器，所以收起只能在这里用 JS 覆盖（否则就得上 !important）。
  // 展开时不做处理：保持上面分支按视图模式设好的值即可。
  if (fmtToolbar && _toolbarCollapsed) fmtToolbar.style.display = 'none';
  // 统一收口：任何路径切换视图后都重新应用收起状态
  applyToolbarCollapsed();
}

// ===== 宽屏模式 =====

function toggleWideScreen() {
  _isWideScreen = !_isWideScreen;
  storeSet('kattybb-wide-screen', _isWideScreen);
  
  var previewPanel = document.getElementById('previewPanel');
  var notePanel = document.getElementById('notePanel');
  var wideBtn = document.getElementById('wideScreenBtn');
  var noteBtn = document.getElementById('noteToggleBtn');

  if (wideBtn) {
    wideBtn.classList.toggle('active', _isWideScreen);
    wideBtn.title = _isWideScreen ? t('wideScreenOff') : t('wideScreenOn');
  }

  if (_isWideScreen) {
    previewPanel.style.maxWidth = '100%';
    previewPanel.style.padding = '0';
    var markdownBody = previewPanel.querySelector('.markdown-body');
    if (markdownBody) {
      markdownBody.style.maxWidth = '100%';
      markdownBody.style.margin = '0';
      markdownBody.style.borderRadius = '0';
      markdownBody.style.border = 'none';
      markdownBody.style.boxShadow = 'none';
      markdownBody.style.background = 'transparent';
      markdownBody.style.padding = '20px 40px';
    }
    if (notePanel) {
      notePanel.style.display = 'none';
      _noteVisible = false;
    }
    if (noteBtn) {
      noteBtn.classList.remove('active');
    }
  } else {
    previewPanel.style.maxWidth = '';
    previewPanel.style.padding = '';
    var markdownBody = previewPanel.querySelector('.markdown-body');
    if (markdownBody) {
      markdownBody.style.maxWidth = '';
      markdownBody.style.margin = '';
      markdownBody.style.borderRadius = '';
      markdownBody.style.border = '';
      markdownBody.style.boxShadow = '';
      markdownBody.style.background = '';
      markdownBody.style.padding = '';
    }
  }
}

// ===== Tab 键支持 =====
editor.addEventListener('keydown', function(e) {
  if (e.key === 'Tab') {
    e.preventDefault();
    var start = editor.selectionStart;
    var end = editor.selectionEnd;
    editor.value = editor.value.substring(0, start) + '    ' + editor.value.substring(end);
    editor.selectionStart = editor.selectionEnd = start + 4;
    saveUndoPoint();
    flushUndoPoint();
    updatePreviewNow();
    saveToStorage();
    updateStatus();
  }
});

// ===== 拖放文件支持 =====
// 同一 File 对象或同名同尺寸文件在极短时间内重复出现时只处理一次，
// 避免重复 drop 事件把同一个文档打开成两个标签。
var _droppedFilesSeen = (typeof WeakSet !== 'undefined') ? new WeakSet() : null;
var _lastDroppedFile = { sig: '', at: 0 };

function loadDroppedFile(file, assetCtx) {
  if (!file) return;
  var sig = [file.name, file.size, file.lastModified].join('|');
  var now = Date.now();
  if (_droppedFilesSeen && _droppedFilesSeen.has(file)) return;
  if (_droppedFilesSeen) _droppedFilesSeen.add(file);
  if (_lastDroppedFile.sig === sig && now - _lastDroppedFile.at < 800) return;
  _lastDroppedFile.sig = sig;
  _lastDroppedFile.at = now;

  var reader = new FileReader();
  reader.onload = function(event) {
    // 多标签：打开为新标签而非覆盖当前文档
    try {
      openFileAsTab(event.target.result, file.name, '', false, assetCtx || null);
      showToast(t('fileOpened') + ': ' + file.name);
      // 单开文件拿不到同目录图片：检测到相对图片引用时提示用户改用「打开文件夹」
      if (!assetCtx) {
        var refs = detectLocalImgRefs(event.target.result);
        if (refs.length) {
          showToast(t('localImgHint').replace('{n}', refs.length).replace('{ref}', refs[0]));
        }
      }
    } catch (err) {
      console.error('[KattyBB] 打开拖入文件失败：', err);
      showToast(t('fileReadError'));
    }
  };
  reader.onerror = function() {
    showToast(t('fileReadError'));
  };
  reader.readAsText(file);
}

// ===== 远程 Markdown 加载（?file= / ?url=，可选 &ro=1 只读阅读）=====
// 供 Katty 等站点的文档卡片直接跳转到本编辑器打开阅读。
var _remoteBase = ''       // 远程文件所在目录；非空时 renderer 启用相对资源解析
var _remoteRoot = ''       // owner/repo/branch 层，用于解析 /docs/x.md 这类根相对引用
var _remoteReadOnly = false

/**
 * 来源白名单：仅允许同源、*.github.io、raw.githubusercontent.com，且强制 https。
 * 目的是避免把本工具变成任意 URL 的抓取代理。
 * ⚠ 正则必须写成 /(^|\.)github\.io$/——用 indexOf('github.io') 会把 evilgithub.io 判为通过。
 */
function isAllowedRemoteUrl(u) {
  if (!u) return false
  var p = u.protocol
  var h = u.hostname
  if (p === 'https:') {
    // ok
  } else if (p === 'http:' && (h === 'localhost' || h === '127.0.0.1')) {
    // 本地调试放行
  } else {
    return false
  }
  if (h === location.hostname) return true
  // 本地调试：仅删掉这一行的话，http://localhost 能过协议关却过不了主机名关
  if (h === 'localhost' || h === '127.0.0.1') return true
  if (h === 'raw.githubusercontent.com') return true
  if (/(^|\.)github\.io$/.test(h)) return true
  return false
}

/**
 * github.com/{owner}/{repo}/blob|raw/{branch}/{path} → raw.githubusercontent.com 同路径。
 * 必须在白名单校验之前调用：github.com 本身不在白名单内，也永远不会被 fetch，只作为转换输入。
 * 已知限制：分支名含斜杠（如 feature/foo）会截错，此类请直接使用 raw 地址。
 */
function normalizeRemoteUrl(u) {
  var h = u.hostname
  if (h !== 'github.com' && h !== 'www.github.com') return u
  var m = u.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/)
  if (!m) return u
  try {
    return new URL('https://raw.githubusercontent.com/' + m[1] + '/' + m[2] + '/' + m[3] + '/' + m[4])
  } catch (e) {
    return u
  }
}

/** 文件名取 pathname 末段并解码 */
function remoteFileNameOf(u) {
  var seg = String(u.pathname || '').split('/').filter(Boolean).pop() || 'remote.md'
  try {
    return decodeURIComponent(seg)
  } catch (e) {
    return seg
  }
}

/**
 * base = 远程文件所在目录（解析 ./assets/a.png 这类相对引用）
 * root = owner/repo/branch 层（解析 /docs/x.md 这类 GitHub 根相对引用；
 *        注意不能用 new URL('/docs/x.md', base)，那会丢掉 owner/repo/branch）
 */
function remoteBaseOf(u) {
  var seg = String(u.pathname || '').split('/').filter(Boolean)
  seg.pop()
  var dir = seg.join('/')
  var rootSeg = seg.slice(0, 3).join('/')
  // 根级文件（seg 为空）不再拼出双斜杠 base
  return {
    base: u.origin + '/' + (dir ? dir + '/' : ''),
    root: u.origin + '/' + (rootSeg ? rootSeg + '/' : '')
  }
}

/**
 * 对单个 <iframe ...> 开标签做属性白名单过滤（供预览清洗与粘贴链共用）。
 * src 仅允许 https:// 或协议相对 //（统一补成 https:）；
 * 命中 javascript:/data: 或其余来源（含明文 http://）时返回空串，调用方据此丢弃整个 iframe。
 *
 * 白名单刻意定义在函数内部（而不是模块级 var）：本函数会在页面初始化早期、
 * 从 localStorage 恢复内容后立刻被调用（见文件中部的 updatePreviewNow()），
 * 那一刻文件末尾的模块级 var 初始化还没执行，一旦依赖它就会拿到 undefined 抛 TypeError，
 * 进而中断整个脚本的初始化——表现为预览永久空白、输入无响应。
 */
function sanitizeIframeTag(tag) {
  // 属性白名单：只保留嵌入所需的属性，其余（尤其 on*）一律丢弃
  var IFRAME_ATTR_ALLOWLIST = ['src', 'width', 'height', 'title', 'frameborder', 'allow',
    'allowfullscreen', 'loading', 'referrerpolicy', 'sandbox', 'scrolling', 'class',
    'style', 'name', 'mozallowfullscreen', 'webkitallowfullscreen']
  // 无值布尔属性单独列出——Sketchfab 等嵌入代码里常见（如 xr-spatial-tracking）
  var IFRAME_BOOL_ATTR_ALLOWLIST = ['xr-spatial-tracking', 'execution-while-out-of-viewport',
    'execution-while-not-rendered', 'web-share']
  var body = String(tag).replace(/^<\s*iframe\b/i, '').replace(/\/?>\s*$/, '')
  var attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g
  var src = ''
  var attrs = []
  var hasLazy = false
  var m
  while ((m = attrRe.exec(body)) !== null) {
    var name = m[1].toLowerCase()
    var raw = m[2] || ''
    var val = raw.replace(/^["']|["']$/g, '')
    if (/^on/i.test(name)) continue                      // 事件属性一律移除
    if (name === 'src') {
      if (/^(javascript|data):/i.test(val)) return ''     // 危险协议直接丢弃
      if (!/^(https:\/\/|\/\/)/i.test(val)) return ''     // 仅放行 https:// 与协议相对 //
      src = val.slice(0, 2) === '//' ? 'https:' + val : val
      continue
    }
    if (IFRAME_ATTR_ALLOWLIST.indexOf(name) !== -1) {
      attrs.push(raw ? name + '=' + raw : name)
      if (name === 'loading') hasLazy = true
      continue
    }
    if (!raw && IFRAME_BOOL_ATTR_ALLOWLIST.indexOf(name) !== -1) attrs.push(name)
  }
  if (!src) return ''
  if (!hasLazy) attrs.push('loading="lazy"')            // 多个嵌入不阻塞首屏
  return '<iframe src="' + src + '"' + (attrs.length ? ' ' + attrs.join(' ') : '') + '></iframe>'
}

/**
 * 远程内容的轻量清洗。
 * updatePreview 是 preview.innerHTML = marked.parse(...)，而项目没有 DOMPurify。
 * 远程文档中写 <img src=x onerror="..."> 即可在本页执行脚本，且同源能读 localStorage
 * （那里存着本地草稿，以及配置过直连时的 AI Key）。
 * 必须在 innerHTML 之前处理——img 的 onerror 在插入 DOM 的瞬间就会触发，事后清理来不及。
 *
 * iframe 不再整体删除，改为「受控保留」：逐个走 sanitizeIframeTag 做属性白名单，
 * 仅放行 https: / // 来源，on* 与 javascript:/data: 一律拦截；非法来源则连同内容整体丢弃。
 * script / object / embed 仍按原策略成对删除。
 *
 * 只扫描真正的标签（以 <字母 开头），因此代码块里被转义成 &lt;div onclick="x"&gt;
 * 的示例文本不会被误伤。
 */
// DOMPurify 配置：在默认白名单上补充编辑器/嵌入所需标签与属性。
// iframe 的来源白名单仍由 sanitizeIframeTag 前置把关，这里只负责放行标签本身。
var PURIFY_CONFIG = {
  ADD_TAGS: ['iframe', 'mark', 'kbd', 'details', 'summary', 'input', 'figure', 'figcaption', 'abbr', 'sub', 'sup'],
  ADD_ATTR: ['allow', 'allowfullscreen', 'frameborder', 'loading', 'referrerpolicy', 'sandbox', 'scrolling',
    'mozallowfullscreen', 'webkitallowfullscreen', 'xr-spatial-tracking', 'execution-while-out-of-viewport',
    'execution-while-not-rendered', 'web-share', 'target', 'rel', 'checked', 'disabled', 'type', 'open', 'align'],
  ALLOW_DATA_ATTR: true
};

// 笔记（contenteditable）清洗：保留富文本格式与任务勾选，剥离脚本/嵌入/事件属性。
var NOTE_PURIFY_CONFIG = {
  ADD_TAGS: ['input', 'mark', 'font'],
  ADD_ATTR: ['style', 'checked', 'disabled', 'type', 'color', 'face', 'size', 'href', 'target', 'rel', 'open', 'align'],
  ALLOW_DATA_ATTR: true,
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'style', 'link', 'meta']
};
function sanitizeNoteHtml(html) {
  if (!html) return html;
  if (window.DOMPurify) return window.DOMPurify.sanitize(html, NOTE_PURIFY_CONFIG);
  return String(html)
    .replace(/<\s*(script|iframe|object|embed)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/\son[a-z][a-z0-9_-]*\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

function sanitizeMdHtml(html) {
  if (!html) return html
  var out = html
    // iframe 受控保留：逐个做属性白名单，非法来源则整体丢弃（含闭合标签）
    .replace(/<\s*iframe\b[^>]*>[\s\S]*?<\s*\/\s*iframe\s*>/gi, function (block) {
      var open = block.match(/<\s*iframe\b[^>]*>/i)
      return open ? sanitizeIframeTag(open[0]) : ''
    })
    // 未闭合 / 自闭合的 iframe 兜底（负向断言避免给已成对的 iframe 再补一个闭合标签）
    .replace(/<\s*iframe\b[^>]*>(?!\s*<\s*\/\s*iframe\s*>)/gi, function (tag) {
      return sanitizeIframeTag(tag)
    })
  out = out
    // 成对出现的危险元素连同内容一起移除（只删标签会把脚本内容留成可见文本）
    .replace(/<\s*(script|object|embed)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    // 未闭合的标签兜底移除
    .replace(/<\s*(script|object|embed)\b[^>]*>/gi, '')
    .replace(/<\s*\/\s*(script|object|embed)\s*>/gi, '')
    .replace(/<[a-zA-Z][^>]*>/g, function (tag) {
      return tag
        .replace(/\son[a-z][a-z0-9_-]*\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
        .replace(/\s(href|src)\s*=\s*(["'])\s*(javascript|data):[^"']*\2/gi, ' $1=""')
    })
  // DOMPurify 兜底：真实 DOM 解析，阻断正则漏掉的 <svg/onload=…>、无引号 href、
  // 实体编码协议（javascript&#58;）与 svg/math 命名空间 mXSS。缺库时回退正则结果。
  if (window.DOMPurify) {
    out = window.DOMPurify.sanitize(out, PURIFY_CONFIG)
  }
  return out
}

/**
 * 载入远程 Markdown。收尾动作与 loadDroppedFile 完全一致（含 resetUndo），
 * 差异只在内容来源、落盘策略与设置 _remoteBase。
 */
function loadRemoteMarkdown(url, name, readOnly, fetchUrl, baseUrl, failKey) {
  // fetchUrl/baseUrl 用于「网页转 Markdown」：从第三方 Reader 取文本，但相对资源仍按原始 URL 解析。
  var urlToFetch = fetchUrl || url;
  var urlForBase = baseUrl || url;
  // 超时 + 体积上限：避免无响应挂起与超大文档撑爆 localStorage
  var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  var timer = controller ? setTimeout(function() { controller.abort(); }, 15000) : null;
  fetch(urlToFetch, { credentials: 'omit', signal: controller ? controller.signal : undefined })
    .then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status)
      return res.text()
    })
    .then(function (text) {
      if (timer) clearTimeout(timer);
      if (text.length > 5 * 1024 * 1024) { showToast(t('remoteTooLarge')); return; }
      // 多标签：远程文档按 URL 复用/新开标签，不再覆盖本地草稿
      openFileAsTab(text, name, urlForBase, readOnly)
      showToast(t('remoteLoaded') + ': ' + name)
    })
    .catch(function (err) {
      if (timer) clearTimeout(timer);
      showToast(err && err.name === 'AbortError' ? t('remoteTimeout') : t(failKey || 'remoteFailed'))
    })
}

/**
 * 切回本地内容时必须清空远程状态。
 * 否则打开本地文件后 _remoteBase 仍指向上一个远程文档，本地的相对链接会被误解析到远程基准——
 * 「本地行为零变化」这条验收就失效了。
 */
function resetRemoteState() {
  _remoteBase = ''
  _remoteRoot = ''
  _remoteReadOnly = false
  if (editor) editor.readOnly = false
}

/** 把远程文档里的相对引用解析为绝对地址。仅在 _remoteBase 非空时生效。 */
function resolveRemoteRef(ref) {
  if (!_remoteBase || !ref) return ref
  if (/^(https?:)?\/\//i.test(ref)) return ref     // 绝对外链
  if (ref.charAt(0) === '#') return ref            // 纯锚点，走既有 slug 逻辑
  // GitHub 根相对链接：不能用 new URL('/docs/x.md', base)，那会丢掉 owner/repo/branch
  if (ref.charAt(0) === '/') return _remoteRoot + ref.replace(/^\/+/, '')
  try {
    return new URL(ref, _remoteBase).href
  } catch (e) {
    return ref
  }
}

/** 是否为「应留在编辑器内继续打开」的站内 md 文档 */
function isRemoteMdUrl(absUrl) {
  if (!/\.(md|markdown)(\?|#|$)/i.test(absUrl)) return false
  try {
    return isAllowedRemoteUrl(new URL(absUrl, location.href))
  } catch (e) {
    return false
  }
}

/**
 * 给 renderer 打远程补丁。
 * link 用包装方式保留既有实现（锚点 slug 化、target=_blank），只在其之前调整 href；
 * image 原本没有自定义实现，marked v15 的签名是 image({href,title,text,tokens})。
 */
;(function patchRendererForRemote() {
  if (typeof renderer === 'undefined' || !renderer) return

  renderer.image = function (token) {
    var href = (token && token.href) || ''
    var title = (token && token.title) || null
    var text = (token && token.text) || ''
    if (token && token.tokens && this.parser) {
      try {
        text = this.parser.parseInline(token.tokens, this.parser.textRenderer)
      } catch (e) { /* 解析失败则沿用原 text */ }
    }
    // 本地资源不要在这里直接写 blob: URL——innerHTML 之后还要过 DOMPurify，
    // 默认白名单会剥掉 blob: 协议的 src；统一由渲染后的 applyLocalAssetImages 改写。
    var src = _remoteBase ? resolveRemoteRef(href) : href
    var out = '<img src="' + escapeAttr(src) + '" alt="' + escapeAttr(text) + '"'
    if (title) out += ' title="' + title.replace(/"/g, '&quot;') + '"'
    return out + '>'
  }

  var originalLink = renderer.link
  renderer.link = function (token) {
    if (token && typeof token === 'object' && _remoteBase) {
      var abs = resolveRemoteRef(token.href || '')
      var href = abs
      if (isRemoteMdUrl(abs)) {
        // 站内 md 改写为本编辑器地址，点击即在编辑器内继续打开（整页重载，阅读场景可接受）
        href = location.pathname + '?file=' + encodeURIComponent(abs) + '&ro=' + (_remoteReadOnly ? '1' : '0')
      }
      token = Object.assign({}, token, { href: href })
    }
    return originalLink.call(this, token)
  }
})()

// 拖放已统一由 initGlobalFileDrop() 在 window 捕获阶段处理；此处不再重复绑定
// editor / previewPanel，避免同一文件被打开两次或局部 stopPropagation 造成遗漏。

// ===== 笔记功能 =====
var _noteVisible = true;
// 用户是否手动切换过笔记面板。仅预览模式默认收起笔记（阅读场景下它占右侧空间），
// 但用户一旦手动开过，之后的视图切换就尊重他的选择，不再强制收起。
var _noteToggledByUser = false;
var _noteMode = storeGet('kattybb-note-mode') || 'rich';
var _noteEditor = null;
var _noteTextarea = null;
var _notePanel = null;
var _noteToolbar = null;
var _noteSaveTimer = null;
var _noteFgColor = '#e8859b';
var _noteBgColor = '#fff59d';
var _noteRichHtmlCache = '';
var _noteLinkSavedRange = null;
var _noteEditorScrollTop = 0;

function initNotePanel() {
  _notePanel = document.getElementById('notePanel');
  _noteEditor = document.getElementById('noteEditor');
  _noteTextarea = document.getElementById('noteTextarea');
  _noteToolbar = document.getElementById('noteToolbar');

  var savedContent = storeGet('kattybb-note-content') || '';
  var savedMode = storeGet('kattybb-note-mode') || 'rich';

  if (savedMode === 'text') {
    _noteTextarea.value = savedContent;
  } else {
    _noteEditor.innerHTML = sanitizeNoteHtml(savedContent);
  }
  _noteMode = savedMode;
  updateNoteModeUI();

  // 富文本粘贴先清洗再插入，阻断 <img onerror> 等在 contenteditable 内即时执行
  _noteEditor.addEventListener('paste', function(e) {
    var html = e.clipboardData && e.clipboardData.getData('text/html');
    if (!html) return; // 纯文本走默认粘贴
    e.preventDefault();
    var clean = sanitizeNoteHtml(html);
    document.execCommand('insertHTML', false, clean);
  });

  _noteEditor.addEventListener('input', function() {
    noteAutoSave();
  });
  _noteTextarea.addEventListener('input', function() {
    noteAutoSave();
  });
  
  _noteEditor.addEventListener('keydown', function(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      var sel = window.getSelection();
      if (!sel.rangeCount) return;
      
      var range = sel.getRangeAt(0);
      var container = range.commonAncestorContainer;
      if (container.nodeType === 3) container = container.parentNode;
      
      var taskLine = container.closest('.note-task-line');
      if (taskLine) {
        e.preventDefault();
        
        var textNode = taskLine.lastChild;
        var textContent = textNode ? textNode.textContent : '';
        var trimmedText = textContent.trim();
        
        // 如果任务行文本为空，连续两次回车退出任务列表模式
        if (trimmedText === '') {
          // 移除空任务行，插入普通段落
          var p = document.createElement('p');
          p.innerHTML = '<br>';
          taskLine.parentNode.insertBefore(p, taskLine.nextSibling);
          taskLine.parentNode.removeChild(taskLine);
          
          range.selectNodeContents(p);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
          noteAutoSave();
          return;
        }
        
        // 计算光标在文本节点中的偏移，拆分文本
        var offset = 0;
        var startNode = range.startContainer;
        if (startNode.nodeType === 3) {
          offset = range.startOffset;
        } else {
          // 光标可能在 checkbox input 上，offset 是子节点索引
          offset = range.startOffset;
          var childAtOffset = taskLine.childNodes[offset];
          if (childAtOffset && childAtOffset.nodeType === 3) {
            startNode = childAtOffset;
            offset = 0;
          }
        }
        
        var beforeText = '';
        var afterText = '';
        if (startNode && startNode.nodeType === 3 && textNode.contains(startNode)) {
          beforeText = startNode.textContent.substring(0, offset);
          afterText = startNode.textContent.substring(offset);
        } else {
          // 光标不在文本节点中（如选在 checkbox 上），整个文本移到新行
          afterText = textContent;
        }
        
        // 更新当前行的文本
        textNode.textContent = beforeText || ' ';
        
        // 创建新任务行，包含光标后的内容
        var newTaskLine = document.createElement('div');
        newTaskLine.className = 'note-task-line';
        
        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'note-task-checkbox';
        checkbox.onchange = function() {
          this.classList.toggle('checked', this.checked);
          noteAutoSave();
        };
        newTaskLine.appendChild(checkbox);
        
        var newText = afterText || ' ';
        var newTextNode = document.createTextNode(newText);
        newTaskLine.appendChild(newTextNode);
        
        taskLine.parentNode.insertBefore(newTaskLine, taskLine.nextSibling);
        
        // 光标定位到新行文本节点开头（checkbox 之后）
        range.setStart(newTextNode, 0);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        
        noteAutoSave();
      }
    }
    
    // 处理 Backspace 删除 checkbox
    if (e.key === 'Backspace') {
      var sel = window.getSelection();
      if (!sel.rangeCount) return;
      
      var range = sel.getRangeAt(0);
      var container = range.commonAncestorContainer;
      if (container.nodeType === 3) container = container.parentNode;
      
      var taskLine = container.closest('.note-task-line');
      if (taskLine) {
        var checkbox = taskLine.querySelector('.note-task-checkbox');
        var textNode = taskLine.lastChild;
        var textContent = textNode ? textNode.textContent : '';
        
        if (range.collapsed) {
          if (textContent.trim() === '') {
            // 文本为空，删除整个任务行
            e.preventDefault();
            var prevLine = taskLine.previousElementSibling;
            taskLine.parentNode.removeChild(taskLine);
            
            if (prevLine) {
              range.selectNodeContents(prevLine.lastChild || prevLine);
              range.collapse(false);
              sel.removeAllRanges();
              sel.addRange(range);
            }
            noteAutoSave();
          } else if (checkbox && range.startOffset === 0 && range.startContainer === textNode) {
            // 光标在文本开头，移除 checkbox 但保留文本
            e.preventDefault();
            checkbox.parentNode.removeChild(checkbox);
            if (textContent.startsWith(' ')) {
              textNode.textContent = textContent.substring(1);
            }
            noteAutoSave();
          }
        } else {
          // 有选中内容，检查是否选中了整个任务行
          var selectedText = range.toString();
          if (selectedText.trim() === textContent.trim()) {
            e.preventDefault();
            taskLine.parentNode.removeChild(taskLine);
            noteAutoSave();
          }
        }
      }
    }
  });

  _noteEditor.setAttribute('data-placeholder', t('notePlaceholder'));

  initNoteToolbar();
  initColorPickers();
  makeNoteDraggable();
  makeNoteResizable();
  
  var savedWidth = storeGet('kattybb-note-width');
  var savedHeight = storeGet('kattybb-note-height');
  var savedLeft = storeGet('kattybb-note-left');
  var savedTop = storeGet('kattybb-note-top');
  if (savedWidth) _notePanel.style.width = savedWidth + 'px';
  if (savedHeight) _notePanel.style.height = savedHeight + 'px';
  if (savedLeft) {
    _notePanel.style.left = savedLeft + 'px';
  }
  if (savedTop) {
    _notePanel.style.top = savedTop + 'px';
  } else {
    _notePanel.style.top = '60px';
  }
}

function showNoteFgCustomColor() {
  var input = document.getElementById('noteFgColorInput');
  var code = document.getElementById('noteFgColorCode');
  input.style.display = 'block';
  code.style.display = 'block';
  input.click();
}

function showNoteBgCustomColor() {
  var input = document.getElementById('noteBgColorInput');
  var code = document.getElementById('noteBgColorCode');
  input.style.display = 'block';
  code.style.display = 'block';
  input.click();
}

function initNoteToolbar() {
  var headingDropdown = document.getElementById('noteHeadingDropdown');
  var headingToggle = document.getElementById('noteHeadingToggle');
  headingToggle.addEventListener('click', function(e) {
    e.stopPropagation();
    headingDropdown.classList.toggle('open');
  });
  document.addEventListener('click', function(e) {
    if (!e.target.closest('#noteHeadingDropdown')) {
      headingDropdown.classList.remove('open');
    }
  });
}

function initColorPickers() {
  var fgPicker = document.getElementById('noteFgColorPicker');
  var bgPicker = document.getElementById('noteBgColorPicker');

  fgPicker.querySelector('.note-color-toggle').addEventListener('click', function(e) {
    e.stopPropagation();
    fgPicker.classList.toggle('open');
    bgPicker.classList.remove('open');
  });
  bgPicker.querySelector('.note-color-toggle').addEventListener('click', function(e) {
    e.stopPropagation();
    bgPicker.classList.toggle('open');
    fgPicker.classList.remove('open');
  });

  fgPicker.querySelectorAll('.note-color-item').forEach(function(item) {
    item.addEventListener('click', function(e) {
      e.stopPropagation();
      var color = this.dataset.color;
      if (color === 'default') {
        color = _currentThemeMode === 'dark' ? '#ffffff' : '#000000';
      }
      noteSetFgColor(color);
      fgPicker.querySelectorAll('.note-color-item').forEach(function(i) { i.classList.remove('selected'); });
      this.classList.add('selected');
      fgPicker.classList.remove('open');
    });
  });
  bgPicker.querySelectorAll('.note-color-item').forEach(function(item) {
    item.addEventListener('click', function(e) {
      e.stopPropagation();
      var color = this.dataset.color;
      if (color === 'transparent') {
        noteRemoveBgColor();
        bgPicker.querySelectorAll('.note-color-item').forEach(function(i) { i.classList.remove('selected'); });
        this.classList.add('selected');
        bgPicker.classList.remove('open');
        return;
      }
      noteSetBgColor(color);
      bgPicker.querySelectorAll('.note-color-item').forEach(function(i) { i.classList.remove('selected'); });
      this.classList.add('selected');
      bgPicker.classList.remove('open');
    });
  });

  var fgInput = document.getElementById('noteFgColorInput');
  var fgCode = document.getElementById('noteFgColorCode');
  fgInput.addEventListener('input', function() {
    noteSetFgColor(this.value);
    fgCode.value = this.value;
    fgPicker.querySelectorAll('.note-color-item').forEach(function(i) { i.classList.remove('selected'); });
  });
  fgCode.addEventListener('input', function() {
    var color = this.value.trim();
    if (/^#[0-9A-Fa-f]{6}$/.test(color) || /^rgb\([0-9]+,\s*[0-9]+,\s*[0-9]+\)$/.test(color)) {
      noteSetFgColor(color);
      fgInput.value = color;
      fgPicker.querySelectorAll('.note-color-item').forEach(function(i) { i.classList.remove('selected'); });
    }
  });

  var bgInput = document.getElementById('noteBgColorInput');
  var bgCode = document.getElementById('noteBgColorCode');
  bgInput.addEventListener('input', function() {
    noteSetBgColor(this.value);
    bgCode.value = this.value;
    bgPicker.querySelectorAll('.note-color-item').forEach(function(i) { i.classList.remove('selected'); });
  });
  bgCode.addEventListener('input', function() {
    var color = this.value.trim();
    if (/^#[0-9A-Fa-f]{6}$/.test(color) || /^rgb\([0-9]+,\s*[0-9]+,\s*[0-9]+\)$/.test(color)) {
      noteSetBgColor(color);
      bgInput.value = color;
      bgPicker.querySelectorAll('.note-color-item').forEach(function(i) { i.classList.remove('selected'); });
    }
  });

  document.addEventListener('click', function(e) {
    if (!e.target.closest('.note-color-picker')) {
      fgPicker.classList.remove('open');
      bgPicker.classList.remove('open');
      fgInput.style.display = 'none';
      fgCode.style.display = 'none';
      bgInput.style.display = 'none';
      bgCode.style.display = 'none';
    }
  });
}

function noteSetFgColor(color) {
  _noteFgColor = color;
  _noteEditor.focus();
  document.execCommand('foreColor', false, color);
  _noteEditor.focus();
  noteAutoSave();
  var underline = document.getElementById('noteFgColorUnderline');
  if (underline) underline.setAttribute('fill', color);
  var input = document.getElementById('noteFgColorInput');
  if (input) input.value = color;
  var code = document.getElementById('noteFgColorCode');
  if (code) code.value = color;
}

function noteSetBgColor(color) {
  _noteBgColor = color;
  _noteEditor.focus();
  document.execCommand('hiliteColor', false, color);
  _noteEditor.focus();
  noteAutoSave();
  var highlight = document.getElementById('noteBgHighlight');
  if (highlight) highlight.setAttribute('fill', color);
  var input = document.getElementById('noteBgColorInput');
  if (input) input.value = color;
  var code = document.getElementById('noteBgColorCode');
  if (code) code.value = color;
}

function noteRemoveBgColor() {
  _noteEditor.focus();
  document.execCommand('hiliteColor', false, 'transparent');
  _noteEditor.focus();
  noteAutoSave();
}

function noteRemoveFormat() {
  _noteEditor.focus();
  
  var sel = window.getSelection();
  if (sel.rangeCount === 0) return;
  
  var range = sel.getRangeAt(0);
  
  if (range.collapsed) {
    // 未选中内容：保留段落结构和换行，只清除格式
    var children = Array.from(_noteEditor.childNodes);
    var newHtml = '';
    children.forEach(function(node) {
      if (node.nodeType === 3) {
        // 文本节点
        var text = node.textContent;
        if (text.trim()) {
          newHtml += '<div>' + escapeHtml(text) + '</div>';
        }
      } else if (node.nodeType === 1) {
        // 元素节点
        var tagName = node.tagName.toLowerCase();
        if (tagName === 'br') {
          newHtml += '<br>';
        } else if (tagName === 'div' || tagName === 'p') {
          var text = node.textContent || '';
          newHtml += '<div>' + escapeHtml(text) + '</div>';
        } else if (tagName === 'input' && node.className === 'note-task-checkbox') {
          var parentDiv = document.createElement('div');
          parentDiv.className = 'note-task-line';
          parentDiv.innerHTML = '<input type="checkbox" class="note-task-checkbox"> ' + escapeHtml(node.nextSibling ? node.nextSibling.textContent : '');
          newHtml += parentDiv.outerHTML;
        } else {
          var text = node.textContent || '';
          if (text.trim()) {
            newHtml += '<div>' + escapeHtml(text) + '</div>';
          }
        }
      }
    });
    
    _noteEditor.innerHTML = newHtml || '<div><br></div>';
    noteAutoSave();
    
    range = document.createRange();
    range.selectNodeContents(_noteEditor);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    
    return;
  }
  
  // 选中了内容：只清除选中内容的格式，保留换行
  var fragment = range.extractContents();
  var tempDiv = document.createElement('div');
  tempDiv.appendChild(fragment);
  
  var plainText = tempDiv.textContent || '';
  
  var textNode = document.createTextNode(plainText);
  range.insertNode(textNode);
  
  range.selectNodeContents(textNode);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
  
  _noteEditor.focus();
  noteAutoSave();
}

function makeNoteDraggable() {
  var header = document.getElementById('noteHeader');
  var panel = _notePanel;
  var isDragging = false;
  var startX, startY, startLeft, startTop;

  header.addEventListener('mousedown', function(e) {
    if (e.target.closest('button') || e.target.closest('.note-mode-switch') || e.target.closest('.note-clear-text-btn')) return;
    isDragging = true;
    startX = e.clientX;
    startY = e.clientY;
    startLeft = panel.offsetLeft;
    startTop = panel.offsetTop;
    e.preventDefault();
    e.stopPropagation();
    panel.style.pointerEvents = 'none';
    if (_noteEditor) {
      _noteEditor.blur();
      window.getSelection().removeAllRanges();
    }
    if (_noteTextarea) _noteTextarea.blur();
    document.body.style.cursor = 'move';
  });

  document.addEventListener('mousemove', function(e) {
    if (!isDragging) return;
    var dx = e.clientX - startX;
    var dy = e.clientY - startY;
    panel.style.left = (startLeft + dx) + 'px';
    panel.style.top = (startTop + dy) + 'px';
    panel.style.right = 'auto';
  });

  document.addEventListener('mouseup', function(e) {
    if (isDragging) {
      isDragging = false;
      panel.style.pointerEvents = '';
      document.body.style.cursor = '';
      storeSet('kattybb-note-left', panel.offsetLeft);
      storeSet('kattybb-note-top', panel.offsetTop);
    }
  });
}

function makeNoteResizable() {
  var brHandle = document.getElementById('noteResizeBr');
  var blHandle = document.getElementById('noteResizeBl');
  var panel = _notePanel;
  var isResizing = false;
  var startX, startY, startW, startH, startLeft;
  var isBr = false;

  function startResize(e, br) {
    isResizing = true;
    isBr = br;
    startX = e.clientX;
    startY = e.clientY;
    startW = panel.offsetWidth;
    startH = panel.offsetHeight;
    startLeft = panel.offsetLeft;
    e.preventDefault();
    e.stopPropagation();
    panel.style.pointerEvents = 'none';
  }

  brHandle.addEventListener('mousedown', function(e) {
    startResize(e, true);
  });

  blHandle.addEventListener('mousedown', function(e) {
    startResize(e, false);
  });

  document.addEventListener('mousemove', function(e) {
    if (!isResizing) return;
    var dx = e.clientX - startX;
    var dy = e.clientY - startY;
    var newH = Math.max(200, startH + dy);

    if (isBr) {
      var newW = Math.max(240, startW + dx);
      panel.style.width = newW + 'px';
    } else {
      var newW = Math.max(240, startW - dx);
      var newLeft = Math.max(0, startLeft + dx);
      panel.style.width = newW + 'px';
      panel.style.left = newLeft + 'px';
    }
    panel.style.height = newH + 'px';
  });

  document.addEventListener('mouseup', function() {
    if (isResizing) {
      isResizing = false;
      panel.style.pointerEvents = '';
      storeSet('kattybb-note-width', panel.offsetWidth);
      storeSet('kattybb-note-height', panel.offsetHeight);
      storeSet('kattybb-note-left', panel.offsetLeft);
    }
  });
}

function toggleNotePanel() {
  _noteToggledByUser = true;   // 用户主动切换过，后续视图切换不再强制收起
  _noteVisible = !_noteVisible;
  _notePanel.style.display = _noteVisible ? 'flex' : 'none';
  var btn = document.getElementById('noteToggleBtn');
  if (btn) {
    btn.classList.toggle('active', _noteVisible);
    btn.title = _noteVisible ? t('noteHide') : t('noteShow');
  }
}

function switchNoteMode(mode) {
  if (mode === _noteMode) return;
  if (mode === 'text') {
    _noteRichHtmlCache = _noteEditor.innerHTML;
    var text = htmlToPlainText(_noteRichHtmlCache);
    _noteTextarea.value = text;
    _noteEditor.style.display = 'none';
    _noteTextarea.style.display = 'block';
    _noteToolbar.style.display = 'none';
  } else {
    var text = _noteTextarea.value;
    var cachedText = htmlToPlainText(_noteRichHtmlCache);
    if (text === cachedText && _noteRichHtmlCache) {
      _noteEditor.innerHTML = _noteRichHtmlCache;
    } else {
      _noteEditor.innerHTML = plainTextToHtml(text);
    }
    _noteRichHtmlCache = '';
    _noteTextarea.style.display = 'none';
    _noteEditor.style.display = 'block';
    _noteToolbar.style.display = 'flex';
  }
  _noteMode = mode;
  storeSet('kattybb-note-mode', _noteMode);
  updateNoteModeUI();
  noteAutoSave();
}

function updateNoteModeUI() {
  var tabs = document.querySelectorAll('.note-mode-tab');
  tabs.forEach(function(tab) {
    tab.classList.toggle('active', tab.dataset.mode === _noteMode);
  });
  var clearTextBtn = document.getElementById('noteClearTextBtn');
  if (_noteMode === 'rich') {
    _noteToolbar.style.display = 'flex';
    _noteEditor.style.display = 'block';
    _noteTextarea.style.display = 'none';
    if (clearTextBtn) clearTextBtn.style.display = 'none';
  } else {
    _noteToolbar.style.display = 'none';
    _noteEditor.style.display = 'none';
    _noteTextarea.style.display = 'block';
    if (clearTextBtn) clearTextBtn.style.display = 'inline-flex';
  }
}

function htmlToPlainText(html) {
  var tmp = document.createElement('div');
  tmp.innerHTML = html;
  function extractText(node, isLastChild) {
    var result = '';
    for (var i = 0; i < node.childNodes.length; i++) {
      var child = node.childNodes[i];
      var isLast = (i === node.childNodes.length - 1);
      if (child.nodeType === 3) {
        result += child.textContent;
      } else if (child.nodeType === 1) {
        var tag = child.tagName.toLowerCase();
        var childText = extractText(child, isLast);
        if (tag === 'br') {
          result += '\n';
        } else if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'tr'].indexOf(tag) >= 0) {
          result += childText;
          if (!isLast) result += '\n';
        } else {
          result += childText;
        }
      }
    }
    return result;
  }
  var text = extractText(tmp, true);
  text = text.replace(/\r\n/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function plainTextToHtml(text) {
  return text.replace(/\n/g, '<br>');
}

function noteExec(cmd) {
  _noteEditor.focus();
  document.execCommand(cmd, false, null);
  _noteEditor.focus();
  noteAutoSave();
}

function noteToggleTask() {
  _noteEditor.focus();
  var sel = window.getSelection();
  if (!sel.rangeCount) return;
  
  var range = sel.getRangeAt(0);
  var container = range.commonAncestorContainer;
  if (container.nodeType === 3) container = container.parentNode;
  
  // ===== 多行/多块选区检测（必须在单行检测之前，否则跨块选区被误判为单行）=====
  var selectedText = range.toString();
  var clonedFragment = range.cloneContents();
  var blockItems = [];
  for (var ci = 0; ci < clonedFragment.childNodes.length; ci++) {
    var child = clonedFragment.childNodes[ci];
    var txt = child.textContent || '';
    if (child.nodeType === 1) {
      blockItems.push({ text: txt.trim(), type: 'block' });
    } else if (child.nodeType === 3 && txt.trim() !== '') {
      blockItems.push({ text: txt.trim(), type: 'text' });
    }
  }
  
  // 块检测优先（contentEditable 跨块选区 range.toString() 不产生换行符），否则按换行拆分
  var items;
  var isMultiBlock = blockItems.length >= 2;
  if (isMultiBlock) {
    items = blockItems;
  } else {
    items = selectedText.split('\n').filter(function(l) { return l.trim() !== ''; })
      .map(function(l) { return { text: l.trim(), type: 'line' }; });
  }
  
  // 多行/多块 → 每行创建独立 checkbox
  if (items.length > 1) {
    var fragment = document.createDocumentFragment();
    items.forEach(function(item) {
      if (item.text === '') return;
      var checkboxLine = document.createElement('div');
      checkboxLine.className = 'note-task-line';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'note-task-checkbox';
      cb.onchange = function() {
        this.classList.toggle('checked', this.checked);
        noteAutoSave();
      };
      checkboxLine.appendChild(cb);
      checkboxLine.appendChild(document.createTextNode(' ' + item.text));
      fragment.appendChild(checkboxLine);
    });
    
    range.deleteContents();
    range.insertNode(fragment);
    
    var lastLine = fragment.querySelector('.note-task-line:last-child');
    if (lastLine) {
      var txtNode = lastLine.lastChild;
      if (txtNode) {
        range.selectNodeContents(txtNode);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
    
    _noteEditor.focus();
    noteAutoSave();
    return;
  }
  
  // ===== 单行选区处理 =====
  
  // 检查是否在 li 元素内
  var li = container.closest('li');
  if (li) {
    var checkbox = li.querySelector('.note-task-checkbox');
    if (checkbox) {
      checkbox.checked = !checkbox.checked;
      checkbox.classList.toggle('checked', checkbox.checked);
      noteAutoSave();
      return;
    }
    
    var checkboxInput = document.createElement('input');
    checkboxInput.type = 'checkbox';
    checkboxInput.className = 'note-task-checkbox';
    checkboxInput.onchange = function() {
      this.classList.toggle('checked', this.checked);
      noteAutoSave();
    };
    li.insertBefore(checkboxInput, li.firstChild);
    noteAutoSave();
    return;
  }
  
  // 检查是否已在任务行内
  var taskLine = container.closest('.note-task-line');
  if (taskLine) {
    var checkbox = taskLine.querySelector('.note-task-checkbox');
    if (checkbox) {
      checkbox.checked = !checkbox.checked;
      checkbox.classList.toggle('checked', checkbox.checked);
      var textNode = taskLine.lastChild;
      if (textNode) {
        range.selectNodeContents(textNode);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      noteAutoSave();
      return;
    }
  }
  
  // 检查父元素是否已有 checkbox
  var p = container.closest('p');
  var div = container.closest('div');
  var parentBlock = p || div || container;
  
  var existingCheckbox = parentBlock.querySelector('.note-task-checkbox');
  if (existingCheckbox) {
    existingCheckbox.checked = !existingCheckbox.checked;
    existingCheckbox.classList.toggle('checked', existingCheckbox.checked);
    var textNode = parentBlock.lastChild;
    if (textNode && textNode.nodeType === 3) {
      range.selectNodeContents(textNode);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    noteAutoSave();
    return;
  }
  
  // 创建新的任务行
  var checkboxLine = document.createElement('div');
  checkboxLine.className = 'note-task-line';
  var checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.className = 'note-task-checkbox';
  checkbox.onchange = function() {
    this.classList.toggle('checked', this.checked);
    noteAutoSave();
  };
  
  var textContent = selectedText.trim() !== '' ? ' ' + selectedText : ' ';
  
  checkboxLine.appendChild(checkbox);
  checkboxLine.appendChild(document.createTextNode(textContent));
  
  range.deleteContents();
  range.insertNode(checkboxLine);
  
  // 光标移到文本末尾，便于编辑
  range.selectNodeContents(checkboxLine.lastChild);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
  
  _noteEditor.focus();
  noteAutoSave();
}

function noteHeading(level) {
  _noteEditor.focus();
  if (level === 0) {
    document.execCommand('formatBlock', false, 'p');
  } else {
    document.execCommand('formatBlock', false, 'h' + level);
  }
  _noteEditor.focus();
  noteAutoSave();
  var headingText = document.getElementById('noteHeadingText');
  if (headingText) {
    headingText.dataset.level = level;
    if (level === 1) headingText.textContent = t('noteHeadingH1');
    else if (level === 2) headingText.textContent = t('noteHeadingH2');
    else if (level === 3) headingText.textContent = t('noteHeadingH3');
    else headingText.textContent = t('noteHeadingNormal');
  }
  document.getElementById('noteHeadingDropdown').classList.remove('open');
}

function noteLink() {
  var modal = document.getElementById('noteLinkModal');
  var titleInput = document.getElementById('noteLinkTitle');
  var urlInput = document.getElementById('noteLinkUrl');
  var sel = window.getSelection();
  var selectedText = '';
  // 保存滚动位置
  _noteEditorScrollTop = _noteEditor.scrollTop;
  if (sel.rangeCount > 0) {
    _noteLinkSavedRange = sel.getRangeAt(0).cloneRange();
    selectedText = _noteLinkSavedRange.toString();
  } else {
    _noteLinkSavedRange = null;
  }
  titleInput.value = selectedText;
  urlInput.value = 'https://';
  modal.style.display = 'flex';
  titleInput.focus();
}

function closeNoteLinkModal() {
  document.getElementById('noteLinkModal').style.display = 'none';
}

function insertNoteLink() {
  var title = document.getElementById('noteLinkTitle').value.trim();
  var url = document.getElementById('noteLinkUrl').value.trim();
  closeNoteLinkModal();
  if (!url) return;
  
  _noteEditor.focus();
  
  if (_noteLinkSavedRange) {
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(_noteLinkSavedRange);
    
    // 直接创建链接元素
    var link = document.createElement('a');
    link.href = url;
    link.textContent = title || url;
    link.target = '_blank';
    
    // 删除选区内容并插入链接
    _noteLinkSavedRange.deleteContents();
    _noteLinkSavedRange.insertNode(link);
    
    // 将光标移到链接后面
    var newRange = document.createRange();
    newRange.setStartAfter(link);
    newRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(newRange);
  } else {
    // 没有保存选区时，使用 execCommand 创建链接
    document.execCommand('createLink', false, url);
    var links = _noteEditor.querySelectorAll('a');
    if (links.length > 0) {
      var lastLink = links[links.length - 1];
      lastLink.textContent = title || url;
      lastLink.target = '_blank';
    }
  }
  
  // 恢复滚动位置
  _noteEditor.scrollTop = _noteEditorScrollTop;
  
  _noteLinkSavedRange = null;
  noteAutoSave();
}

function noteAutoSave() {
  if (_noteSaveTimer) {
    clearTimeout(_noteSaveTimer);
  }
  _noteSaveTimer = setTimeout(function() {
    var content;
    if (_noteMode === 'rich') {
      content = sanitizeNoteHtml(_noteEditor.innerHTML);
    } else {
      content = _noteTextarea.value;
    }
    storeSet('kattybb-note-content', content);
  }, 300);
}

function noteClear() {
  document.getElementById('noteClearModal').style.display = 'flex';
}

function closeNoteClearModal() {
  document.getElementById('noteClearModal').style.display = 'none';
}

function confirmNoteClear() {
  closeNoteClearModal();
  if (_noteMode === 'rich') {
    _noteEditor.innerHTML = '';
  } else {
    _noteTextarea.value = '';
  }
  storeRemove('kattybb-note-content');
  showToast(t('noteCleared'));
}

// ===== Ctrl+S 保存提示 =====
document.addEventListener('keydown', function(e) {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    saveToStorage();
    showToast(t('autoSaved'));
  }
});

// 初始化状态
applyTheme();
updateThemeUI();
updateStatus();
// 同步滚动按钮初始状态（任务5）
if (!_syncScroll) {
  document.getElementById('syncScrollBtn').classList.remove('active');
}
// 应用视图模式（任务8）
applyViewMode();
initNotePanel();
updateThemeUI(); // 再次调用以更新笔记面板的夜间模式样式
statusLeft.textContent = t('statusAutoSave');
applyLang();

// ===== 格式工具栏（编辑/格式化功能区）=====
function fmtSetText(id, text) {
  var el = document.getElementById(id);
  if (el) el.textContent = text;
}

// 更新格式工具栏语言
function applyFmtLang() {
  var tips = {
    'fmtCutTip': 'fmtCut', 'fmtCopyTip': 'fmtCopy', 'fmtCopyBlockTip': 'fmtCopyBlock',
    'fmtDeleteTip': 'fmtDelete', 'fmtCopyPasteTip': 'fmtCopyPasteLabel',
    'fmtBoldTip': 'fmtBold', 'fmtItalicTip': 'fmtItalic', 'fmtUnderlineTip': 'fmtUnderline',
    'fmtStrikethroughTip': 'fmtStrikethrough', 'fmtHighlightTip': 'fmtHighlight',
    'fmtCodeTip': 'fmtCode', 'fmtKbdTip': 'fmtKbd',
    'fmtLinkTip': 'fmtLink', 'fmtQuoteTip': 'fmtQuote', 'fmtOlTip': 'fmtOL',
    'fmtUlTip': 'fmtUL', 'fmtTaskTip': 'fmtTask', 'fmtParagraphTip': 'fmtParagraph',
    'fmtInsertTip': 'fmtInsert'
  };
  Object.keys(tips).forEach(function(id) {
    var el = document.getElementById(id);
    if (el) el.setAttribute('data-tip', t(tips[id]));
  });
  fmtSetText('fmtCopyPasteLabel', t('fmtCopyPasteLabel'));
  fmtSetText('fmtParagraphLabel', t('fmtParagraph'));
  fmtSetText('fmtInsertLabel', t('fmtInsert'));
  fmtSetText('fmtCopyMdText', t('fmtCopyMd'));
  fmtSetText('fmtCopyHtmlText', t('fmtCopyHtml'));
  fmtSetText('fmtCopySimpText', t('fmtCopySimp'));
  fmtSetText('fmtCopyPlainText', t('fmtCopyPlain'));
  fmtSetText('fmtPastePlainText', t('fmtPastePlain'));
  fmtSetText('fmtH1Text', t('fmtH1'));
  fmtSetText('fmtH2Text', t('fmtH2'));
  fmtSetText('fmtH3Text', t('fmtH3'));
  fmtSetText('fmtH4Text', t('fmtH4'));
  fmtSetText('fmtH5Text', t('fmtH5'));
  fmtSetText('fmtH6Text', t('fmtH6'));
  fmtSetText('fmtNormalText', t('fmtNormal'));
  fmtSetText('fmtInsImgText', t('fmtInsImg'));
  fmtSetText('fmtInsEmbedText', t('fmtInsEmbed'));
  fmtSetText('fmtInsFootnoteText', t('fmtInsFootnote'));
  fmtSetText('fmtInsLinkRefText', t('fmtInsLinkRef'));
  fmtSetText('fmtInsHrText', t('fmtInsHr'));
  fmtSetText('fmtInsTableText', t('fmtInsTable'));
  fmtSetText('fmtInsCodeText', t('fmtInsCode'));
  fmtSetText('fmtInsFormulaText', t('fmtInsFormula'));
  fmtSetText('fmtInsGithubAlertText', t('fmtInsGithubAlert'));
  fmtSetText('fmtAlertNoteText', t('fmtAlertNote'));
  fmtSetText('fmtAlertTipText', t('fmtAlertTip'));
  fmtSetText('fmtAlertImportantText', t('fmtAlertImportant'));
  fmtSetText('fmtAlertWarningText', t('fmtAlertWarning'));
  fmtSetText('fmtAlertCautionText', t('fmtAlertCaution'));
  fmtSetText('fmtInsTocText', t('fmtInsToc'));
  fmtSetText('fmtInsYamlText', t('fmtInsYaml'));
  fmtSetText('fmtInsAboveText', t('fmtInsAbove'));
  fmtSetText('fmtInsBelowText', t('fmtInsBelow'));
}

// ===== 选区与行操作辅助函数 =====
function fmtGetSelection() {
  return { start: editor.selectionStart, end: editor.selectionEnd, text: editor.value.substring(editor.selectionStart, editor.selectionEnd) };
}
function fmtGetLineBounds(pos) {
  var value = editor.value;
  var p = (pos === undefined) ? editor.selectionStart : pos;
  var lineStart = value.lastIndexOf('\n', p - 1) + 1;
  var lineEnd = value.indexOf('\n', p);
  if (lineEnd === -1) lineEnd = value.length;
  return { start: lineStart, end: lineEnd };
}
function fmtGetSelectionLineBounds() {
  var value = editor.value;
  var start = editor.selectionStart;
  var end = editor.selectionEnd;
  var lineStart = value.lastIndexOf('\n', start - 1) + 1;
  var lineEnd = value.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = value.length;
  return { start: lineStart, end: lineEnd };
}
function fmtAfterEdit() {
  // 程序化改写不触发 input，必须显式登记撤销点，维持「栈顶=当前内容」不变式。
  // 内容未变时（如 fmtUndo/fmtRedo 回调）saveUndoPoint+flush 为 no-op，不会重复入栈。
  saveUndoPoint();
  flushUndoPoint();
  editor.focus();
  updatePreviewNow();
  saveToStorage();
  updateStatus();
  updateFmtActiveStates();
}
// 在光标处插入文本（可指定插入后选区范围）
function fmtInsertAtCursor(text, selFrom, selTo) {
  var start = editor.selectionStart;
  var end = editor.selectionEnd;
  editor.value = editor.value.substring(0, start) + text + editor.value.substring(end);
  if (selFrom !== undefined && selTo !== undefined) {
    editor.selectionStart = start + selFrom;
    editor.selectionEnd = start + selTo;
  } else {
    editor.selectionStart = editor.selectionEnd = start + text.length;
  }
  fmtAfterEdit();
}
// 包裹选区
function fmtWrapSelection(prefix, suffix, placeholder) {
  var sel = fmtGetSelection();
  var text = sel.text.length ? sel.text : (placeholder || '');
  var insertion = prefix + text + suffix;
  editor.value = editor.value.substring(0, sel.start) + insertion + editor.value.substring(sel.end);
  if (sel.text.length) {
    editor.selectionStart = sel.start + prefix.length;
    editor.selectionEnd = sel.start + prefix.length + text.length;
  } else {
    editor.selectionStart = editor.selectionEnd = sel.start + prefix.length + text.length;
  }
  fmtAfterEdit();
}
// 切换行内包裹（已包裹则移除）
function fmtToggleWrap(prefix, suffix, placeholder) {
  suffix = suffix || prefix;
  var sel = fmtGetSelection();
  var value = editor.value;
  var before = value.substring(sel.start - prefix.length, sel.start);
  var after = value.substring(sel.end, sel.end + suffix.length);
  if (sel.start >= prefix.length && before === prefix && sel.end + suffix.length <= value.length && after === suffix) {
    editor.value = value.substring(0, sel.start - prefix.length) + value.substring(sel.start, sel.end) + value.substring(sel.end + suffix.length);
    editor.selectionStart = sel.start - prefix.length;
    editor.selectionEnd = sel.end - prefix.length;
    fmtAfterEdit();
  } else {
    fmtWrapSelection(prefix, suffix, placeholder);
  }
}
// 切换每行的前缀（已全部带前缀则移除，否则添加）
function fmtToggleLinePrefix(prefix, checkRegex) {
  var bounds = fmtGetSelectionLineBounds();
  var block = editor.value.substring(bounds.start, bounds.end);
  var lines = block.split('\n');
  var allHave = lines.every(function(line) { return checkRegex ? checkRegex.test(line) : line.indexOf(prefix) === 0; });
  var newLines = lines.map(function(line) {
    if (allHave) {
      return checkRegex ? line.replace(checkRegex, '') : line.substring(prefix.length);
    }
    return prefix + line;
  });
  var newBlock = newLines.join('\n');
  editor.value = editor.value.substring(0, bounds.start) + newBlock + editor.value.substring(bounds.end);
  editor.selectionStart = bounds.start;
  editor.selectionEnd = bounds.start + newBlock.length;
  fmtAfterEdit();
}

// ===== 剪贴板辅助 =====
function fmtCopyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function() {
      showToast(t('fmtToastCopied'));
    }).catch(function() { fmtCopyFallback(text); });
  } else {
    fmtCopyFallback(text);
  }
}
function fmtCopyFallback(text) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); showToast(t('fmtToastCopied')); }
  catch (e) { showToast(t('fmtToastCopyFail')); }
  document.body.removeChild(ta);
}

// ===== 下拉菜单逻辑 =====
function toggleFmtMenu(menuId, trigger) {
  var menu = document.getElementById(menuId);
  var isOpen = menu.classList.contains('open');
  closeAllFmtMenus();
  if (!isOpen) {
    menu.classList.add('open');
    trigger.classList.add('open');
    if (menuId === 'paragraphMenu') updateParagraphCheckmarks();
  }
}
function closeAllFmtMenus() {
  document.querySelectorAll('.fmt-menu.open').forEach(function(m) { m.classList.remove('open'); });
  document.querySelectorAll('.fmt-trigger.open').forEach(function(t) { t.classList.remove('open'); });
}
document.addEventListener('click', function(e) {
  if (!e.target.closest('.fmt-dropdown-wrap')) closeAllFmtMenus();
});

// ===== 分组1：剪贴复制组 =====
function fmtCut() {
  var sel = fmtGetSelection();
  if (!sel.text) { showToast(t('fmtToastNoSelection')); return; }
  fmtCopyText(sel.text);
  editor.value = editor.value.substring(0, sel.start) + editor.value.substring(sel.end);
  editor.selectionStart = editor.selectionEnd = sel.start;
  fmtAfterEdit();
  closeAllFmtMenus();
}
function fmtCopy() {
  var sel = fmtGetSelection();
  if (!sel.text) { showToast(t('fmtToastNoSelection')); return; }
  fmtCopyText(sel.text);
  closeAllFmtMenus();
}
function fmtCopyBlock() {
  var bounds = fmtGetSelectionLineBounds();
  var block = editor.value.substring(bounds.start, bounds.end);
  fmtCopyText(block);
  closeAllFmtMenus();
}
function fmtDelete() {
  var sel = fmtGetSelection();
  if (sel.text) {
    editor.value = editor.value.substring(0, sel.start) + editor.value.substring(sel.end);
    editor.selectionStart = editor.selectionEnd = sel.start;
  } else {
    var bounds = fmtGetSelectionLineBounds();
    var value = editor.value;
    var end = bounds.end;
    if (end < value.length && value.charAt(end) === '\n') end++;
    editor.value = value.substring(0, bounds.start) + value.substring(end);
    editor.selectionStart = editor.selectionEnd = bounds.start;
  }
  fmtAfterEdit();
  closeAllFmtMenus();
}
function fmtCopyAsMarkdown() {
  var sel = fmtGetSelection();
  fmtCopyText(sel.text || editor.value);
  closeAllFmtMenus();
}
function fmtCopyAsHTML() {
  var sel = fmtGetSelection();
  var md = sel.text || editor.value;
  var html = marked.parse(preprocessMarkdown(md), { renderer: renderer });
  fmtCopyText(html);
  closeAllFmtMenus();
}
function fmtCopySimplified() {
  var sel = fmtGetSelection();
  var md = sel.text || editor.value;
  var simplified = md
    .replace(/```[\w]*\n([\s\S]*?)```/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s+/gm, '')
    .replace(/^[-*+]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/^-\s\[[ xX]\]\s/gm, '');
  fmtCopyText(simplified);
  closeAllFmtMenus();
}
function fmtCopyMarkdown() {
  var sel = fmtGetSelection();
  var text = sel.text || editor.value;
  fmtCopyText(text);
  document.getElementById('fmtContextMenu').classList.remove('show');
}
function fmtCopyHtml() {
  var sel = fmtGetSelection();
  var md = sel.text || editor.value;
  var html = marked.parse(preprocessMarkdown(md), { renderer: renderer });
  fmtCopyText(html);
  document.getElementById('fmtContextMenu').classList.remove('show');
}
function fmtCopyPlainText() {
  var sel = fmtGetSelection();
  var md = sel.text || editor.value;
  var html = marked.parse(preprocessMarkdown(md), { renderer: renderer });
  // 用 DOMParser 的 inert 文档提取纯文本：不加载图片等资源、不执行脚本，
  // 避免未清洗的 marked 输出直接 innerHTML 形成旁路注入点
  var doc = new DOMParser().parseFromString(html, 'text/html');
  fmtCopyText((doc.body.textContent || '').replace(/\n{3,}/g, '\n\n'));
  document.getElementById('fmtContextMenu').classList.remove('show');
}
function fmtPastePlainText() {
  if (navigator.clipboard && navigator.clipboard.readText) {
    navigator.clipboard.readText().then(function(text) {
      fmtInsertAtCursor(text);
      document.getElementById('fmtContextMenu').classList.remove('show');
    }).catch(function() { showToast(t('fmtToastPasteFail')); });
  } else {
    showToast(t('fmtToastPasteFail'));
  }
}

function fmtInsertTOC() {
  fmtInsertAtCursor('\n[TOC]\n');
  document.getElementById('fmtContextMenu').classList.remove('show');
}

// ===== 分组2：基础文本格式组 =====
function fmtBold() { fmtToggleWrap('**', '**', '粗体'); closeAllFmtMenus(); }
function fmtItalic() { fmtToggleWrap('*', '*', '斜体'); closeAllFmtMenus(); }
function fmtUnderline() { fmtToggleWrap('<u>', '</u>', '下划线'); closeAllFmtMenus(); }
function fmtStrikethrough() { fmtToggleWrap('~~', '~~', '删除线'); closeAllFmtMenus(); }
function fmtHighlight() { fmtToggleWrap('==', '==', '高亮'); closeAllFmtMenus(); }
function fmtKbd() { fmtToggleWrap('<kbd>', '</kbd>', '键盘'); closeAllFmtMenus(); }
function fmtInlineCode() { fmtToggleWrap('`', '`', 'code'); closeAllFmtMenus(); }
function fmtQuote() { fmtToggleLinePrefix('> ', /^>\s/); closeAllFmtMenus(); }
function fmtUnorderedList() { fmtToggleLinePrefix('- ', /^[-*+]\s/); closeAllFmtMenus(); }
function fmtOrderedList() {
  var bounds = fmtGetSelectionLineBounds();
  var block = editor.value.substring(bounds.start, bounds.end);
  var lines = block.split('\n');
  var allOrdered = lines.every(function(line) { return /^\d+\.\s/.test(line); });
  var newLines;
  if (allOrdered) {
    newLines = lines.map(function(line) { return line.replace(/^\d+\.\s/, ''); });
  } else {
    newLines = lines.map(function(line, i) { return (i + 1) + '. ' + line; });
  }
  var newBlock = newLines.join('\n');
  editor.value = editor.value.substring(0, bounds.start) + newBlock + editor.value.substring(bounds.end);
  editor.selectionStart = bounds.start;
  editor.selectionEnd = bounds.start + newBlock.length;
  fmtAfterEdit();
  closeAllFmtMenus();
}
function fmtTaskList() { fmtToggleLinePrefix('- [ ] ', /^-\s\[[ xX]\]\s/); closeAllFmtMenus(); }

// ===== 分组3：段落样式组 =====
function fmtSetHeading(level) {
  var bounds = fmtGetSelectionLineBounds();
  var line = editor.value.substring(bounds.start, bounds.end);
  var stripped = line.replace(/^#{1,6}\s+/, '');
  var newLine = (level === 0) ? stripped : '#'.repeat(level) + ' ' + stripped;
  editor.value = editor.value.substring(0, bounds.start) + newLine + editor.value.substring(bounds.end);
  editor.selectionStart = bounds.start;
  editor.selectionEnd = bounds.start + newLine.length;
  fmtAfterEdit();
  closeAllFmtMenus();
}
function fmtSetParagraph() { fmtSetHeading(0); }
function updateParagraphCheckmarks() {
  var bounds = fmtGetLineBounds();
  var line = editor.value.substring(bounds.start, bounds.end);
  var m = line.match(/^(#{1,6})\s/);
  var level = m ? m[1].length : 0;
  var items = document.querySelectorAll('#paragraphMenu .fmt-item');
  items.forEach(function(item, i) {
    var isMatch = (i < 6 && (i + 1) === level) || (i === 6 && level === 0);
    item.classList.toggle('checked', isMatch);
  });
}

// ===== 分组4：插入元素组 =====
function fmtInsertFootnote() {
  closeAllFmtMenus();
  openFmtModal('插入脚注', [
    { name: 'content', label: '脚注内容', value: '', placeholder: '输入脚注内容' }
  ], function(data) {
    var content = data.content || '';
    if (!content) return;
    
    var sel = fmtGetSelection();
    var value = editor.value;
    var refs = value.match(/\[\^(\d+)\]/g) || [];
    var max = 0;
    refs.forEach(function(r) {
      var n = parseInt(r.match(/\d+/)[0]);
      if (n > max) max = n;
    });
    var num = max + 1;
    var marker = '[^' + num + ']';
    
    editor.value = value.substring(0, sel.start) + marker + value.substring(sel.end);
    
    var endPos = editor.value.length;
    if (!editor.value.endsWith('\n')) {
      editor.value += '\n';
      endPos++;
    }
    if (!editor.value.substring(endPos - 2, endPos).includes('\n\n')) {
      editor.value += '\n';
      endPos++;
    }
    editor.value += marker + ': ' + content + '\n';
    
    editor.selectionStart = editor.selectionEnd = sel.start + marker.length;
    fmtAfterEdit();
  });
}
function fmtInsertLinkRef() {
  var sel = fmtGetSelection();
  var value = editor.value;
  var refs = value.match(/\[(\d+)\]:/g) || [];
  var max = 0;
  refs.forEach(function(r) { var n = parseInt(r.match(/\d+/)[0]); if (n > max) max = n; });
  var num = max + 1;
  var text = sel.text || 'link';
  var marker = '[' + text + '][' + num + ']';
  editor.value = value.substring(0, sel.start) + marker + value.substring(sel.end);
  editor.value += '\n\n[' + num + ']: https://\n';
  editor.selectionStart = editor.selectionEnd = sel.start + marker.length;
  fmtAfterEdit();
  closeAllFmtMenus();
}
function fmtInsertHr() { fmtInsertAtCursor('\n\n---\n\n'); closeAllFmtMenus(); }
function fmtInsertTable() {
  fmtInsertAtCursor('\n| 列1 | 列2 | 列3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |\n\n');
  closeAllFmtMenus();
}
function fmtInsertCodeBlock() {
  var sel = fmtGetSelection();
  var code = sel.text || '';
  var insertion = '\n```\n' + code + '\n```\n';
  editor.value = editor.value.substring(0, sel.start) + insertion + editor.value.substring(sel.end);
  if (code) {
    editor.selectionStart = sel.start + 5;
    editor.selectionEnd = sel.start + 5 + code.length;
  } else {
    var pos = sel.start + 5;
    editor.selectionStart = editor.selectionEnd = pos;
  }
  fmtAfterEdit();
  closeAllFmtMenus();
}
function fmtInsertToc() { fmtInsertAtCursor('\n[TOC]\n\n'); closeAllFmtMenus(); }
function fmtInsertGithubAlert() {
  fmtInsertAtCursor('\n> [!NOTE]\n> \n', 11, 11);
  closeAllFmtMenus();
  hideContextMenu();
}
function fmtInsertGithubAlertType(type) {
  fmtInsertAtCursor('\n> [!' + type + ']\n> \n', 11, 11);
  closeAllFmtMenus();
  hideContextMenu();
}
function fmtInsertYaml() {
  var value = editor.value;
  if (/^---\n[\s\S]*?\n---/.test(value)) { closeAllFmtMenus(); return; }
  var yaml = '---\ntitle: \ndate: \ntags: []\n---\n\n';
  editor.value = yaml + value;
  editor.selectionStart = editor.selectionEnd = yaml.indexOf('title: ') + 7;
  fmtAfterEdit();
  closeAllFmtMenus();
}
function fmtInsertParagraphAbove() {
  var bounds = fmtGetLineBounds();
  editor.value = editor.value.substring(0, bounds.start) + '\n' + editor.value.substring(bounds.start);
  editor.selectionStart = editor.selectionEnd = bounds.start;
  fmtAfterEdit();
  closeAllFmtMenus();
}
function fmtInsertParagraphBelow() {
  var bounds = fmtGetLineBounds();
  var value = editor.value;
  var pos = bounds.end;
  if (pos < value.length) pos++;
  editor.value = value.substring(0, pos) + '\n' + value.substring(pos);
  editor.selectionStart = editor.selectionEnd = pos;
  fmtAfterEdit();
  closeAllFmtMenus();
}

// ===== 按钮激活状态跟踪 =====
function updateFmtActiveStates() {
  var value = editor.value;
  var start = editor.selectionStart, end = editor.selectionEnd;
  var hasSel = start !== end;
  function setBtn(id, on) { var el = document.getElementById(id); if (el) el.classList.toggle('active', on); }
  if (!hasSel) {
    setBtn('fmtBoldTip', false); setBtn('fmtItalicTip', false); setBtn('fmtCodeTip', false);
    return;
  }
  var before2 = value.substring(Math.max(0, start - 2), start);
  var after2 = value.substring(end, Math.min(value.length, end + 2));
  setBtn('fmtBoldTip', before2.slice(-2) === '**' && after2.slice(0, 2) === '**');
  var before1 = value.substring(Math.max(0, start - 1), start);
  var after1 = value.substring(end, Math.min(value.length, end + 1));
  setBtn('fmtItalicTip', before1 === '*' && after1 === '*' && before2.slice(-2) !== '**');
  setBtn('fmtCodeTip', before1 === '`' && after1 === '`');
}

function fmtInsertLink() {
  fmtLink();
}

// ===== 插入弹窗表单 =====
var _fmtModalCallback = null;

function openFmtModal(title, fields, callback) {
  var overlay = document.getElementById('fmtModalOverlay');
  var titleEl = document.getElementById('fmtModalTitle');
  var bodyEl = document.getElementById('fmtModalBody');
  var cancelBtn = document.getElementById('fmtModalCancel');
  var okBtn = document.getElementById('fmtModalOk');
  
  titleEl.textContent = title;
  cancelBtn.textContent = t('fmtLinkInputCancel');
  okBtn.textContent = t('fmtLinkInputOk');
  
  var html = '';
  fields.forEach(function(f) {
    // type: 'textarea' 时渲染多行输入（粘贴 iframe / 嵌入代码用）；其余仍为单行 input
    var control;
    if (f.type === 'textarea') {
      control = '<textarea class="fmt-form-input fmt-form-textarea" id="fmtModalInput_' + f.name + '"' +
        ' rows="' + (f.rows || 6) + '" placeholder="' + (f.placeholder || '') + '">' +
        escapeHtml(f.value || '') + '</textarea>';
    } else {
      control = '<input type="text" class="fmt-form-input" id="fmtModalInput_' + f.name + '" value="' +
        (f.value || '').replace(/"/g, '&quot;') + '" placeholder="' + (f.placeholder || '') + '">';
    }
    html += '<div class="fmt-form-group">' +
      '<label class="fmt-form-label">' + f.label + '</label>' +
      control +
      '</div>';
  });
  bodyEl.innerHTML = html;
  
  _fmtModalCallback = callback;
  overlay.classList.add('show');
  
  setTimeout(function() {
    var firstInput = bodyEl.querySelector('.fmt-form-input');
    if (firstInput) firstInput.focus();
  }, 50);
}

function closeFmtModal() {
  document.getElementById('fmtModalOverlay').classList.remove('show');
  _fmtModalCallback = null;
}

function submitFmtModal() {
  if (!_fmtModalCallback) return;
  var bodyEl = document.getElementById('fmtModalBody');
  var inputs = bodyEl.querySelectorAll('.fmt-form-input');
  var data = {};
  inputs.forEach(function(input) {
    var name = input.id.replace('fmtModalInput_', '');
    data[name] = input.value.trim();
  });
  _fmtModalCallback(data);
  closeFmtModal();
}

// 替换链接插入为弹窗
function fmtLink() {
  closeAllFmtMenus();
  var sel = fmtGetSelection();
  openFmtModal(t('fmtLinkInputTitle'), [
    { name: 'text', label: t('fmtLinkInputLabelTitle'), value: sel.text, placeholder: t('fmtLinkInputLabelTitle') },
    { name: 'url', label: t('fmtLinkInputLabelUrl'), value: '', placeholder: 'https://' }
  ], function(data) {
    var text = data.text || 'link';
    var url = data.url;
    if (!url) return;
    var insertion = '[' + text + '](' + url + ')';
    editor.value = editor.value.substring(0, sel.start) + insertion + editor.value.substring(sel.end);
    editor.selectionStart = sel.start;
    editor.selectionEnd = sel.start + insertion.length;
    fmtAfterEdit();
  });
}

// 替换图像插入为弹窗
function fmtInsertImage() {
  closeAllFmtMenus();
  var sel = fmtGetSelection();
  openFmtModal(t('fmtLinkInputTitle'), [
    { name: 'alt', label: t('fmtImgInputTitle'), value: sel.text, placeholder: t('fmtImgInputTitle') },
    { name: 'url', label: t('fmtImgInputUrl'), value: '', placeholder: 'https://' }
  ], function(data) {
    var alt = data.alt || 'image';
    var url = data.url;
    if (!url) return;
    var insertion = '![' + alt + '](' + url + ')';
    fmtInsertAtCursor(insertion);
  });
}

// 插入网页嵌入（iframe）：粘贴嵌入代码 -> 提取 iframe -> 来源/属性清洗 -> 插入正文
function fmtInsertEmbed() {
  closeAllFmtMenus();
  openFmtModal(t('fmtEmbedInputTitle'), [
    { name: 'code', label: t('fmtEmbedInputCode'), value: '', placeholder: t('fmtEmbedInputPlaceholder'), type: 'textarea', rows: 6 }
  ], function(data) {
    var code = (data.code || '').trim();
    if (!code) return;
    // 嵌入代码通常还带标题/说明链接（如 Sketchfab），这里只取 iframe 部分
    var open = code.match(/<\s*iframe\b[^>]*>/i);
    var safe = open ? sanitizeIframeTag(open[0]) : '';
    if (!safe) { showToast(t('fmtEmbedInvalid')); return; }
    fmtInsertAtCursor('\n' + safe + '\n');
  });
}

// ===== 右键菜单 =====
function showContextMenu(e) {
  e.preventDefault();
  var menu = document.getElementById('fmtContextMenu');
  menu.style.left = e.clientX + 'px';
  menu.style.top = e.clientY + 'px';
  menu.classList.add('show');
}

function hideContextMenu() {
  document.getElementById('fmtContextMenu').classList.remove('show');
}

document.addEventListener('click', hideContextMenu);
document.addEventListener('contextmenu', function(e) {
  if (!e.target.closest('#editor') && !e.target.closest('.fmt-toolbar')) {
    hideContextMenu();
  }
});
editor.addEventListener('contextmenu', showContextMenu);

// ===== 脚注交互功能 =====
var _footnoteTooltip = null;
var _footnoteCurrentId = null;
var _footnoteInteractionInitialized = false;

function initFootnoteInteraction() {
  if (_footnoteInteractionInitialized) return;
  _footnoteInteractionInitialized = true;
  
  var preview = document.getElementById('preview');
  if (!preview) return;
  
  preview.addEventListener('mouseover', function(e) {
    var ref = e.target.closest('.footnote-ref');
    if (ref) {
      showFootnoteTooltip(ref, e);
    }
  });
  
  preview.addEventListener('mouseout', function(e) {
    if (_footnoteTooltip && !_footnoteTooltip.contains(e.relatedTarget)) {
      hideFootnoteTooltip();
    }
  });
  
  preview.addEventListener('click', function(e) {
    var ref = e.target.closest('.footnote-ref');
    if (ref) {
      e.preventDefault();
      e.stopPropagation();
      var id = ref.getAttribute('data-footnote-id');
      scrollToFootnote(id);
    }
    
    var backref = e.target.closest('.footnote-backref');
    if (backref) {
      e.preventDefault();
      e.stopPropagation();
      var id = backref.getAttribute('data-footnote-ref');
      var index = backref.getAttribute('data-index');
      scrollToFootnoteRef('fnref-' + id + '-' + index);
    }
  });
}

function showFootnoteTooltip(ref, e) {
  var id = ref.getAttribute('data-footnote-id');
  var footnote = document.getElementById('fn-' + id);
  if (!footnote) return;
  
  _footnoteCurrentId = id;
  
  if (!_footnoteTooltip) {
    _footnoteTooltip = document.createElement('div');
    _footnoteTooltip.className = 'footnote-tooltip';
    document.body.appendChild(_footnoteTooltip);
  }
  
  var content = footnote.cloneNode(true);
  var backrefs = content.querySelectorAll('.footnote-backref');
  backrefs.forEach(function(el) { el.remove(); });
  
  _footnoteTooltip.innerHTML = content.innerHTML;
  _footnoteTooltip.style.left = (e.clientX + 12) + 'px';
  _footnoteTooltip.style.top = (e.clientY + 12) + 'px';
  _footnoteTooltip.classList.add('show');
  
  ref.classList.add('active');
}

function hideFootnoteTooltip() {
  if (_footnoteTooltip) {
    _footnoteTooltip.classList.remove('show');
  }
  document.querySelectorAll('.footnote-ref.active').forEach(function(el) {
    el.classList.remove('active');
  });
  _footnoteCurrentId = null;
}

function scrollToFootnote(id) {
  var footnote = document.getElementById('fn-' + id);
  if (!footnote) return;
  
  document.querySelectorAll('.footnote-item').forEach(function(el) {
    el.classList.remove('highlight');
  });
  
  footnote.classList.add('highlight');
  
  var previewPanel = document.getElementById('previewPanel');
  if (previewPanel) {
    var footnoteRect = footnote.getBoundingClientRect();
    var panelRect = previewPanel.getBoundingClientRect();
    var scrollTarget = previewPanel.scrollTop + (footnoteRect.top - panelRect.top) - 80;
    
    _syncPaused = true;
    
    previewPanel.scrollTo({ 
      top: Math.max(0, scrollTarget), 
      behavior: 'smooth' 
    });
    
    // 落定后把编辑器也带过去：此前脚注跳转只动预览，开启同步滚动时源码会停在原处。
    // 用平滑动画而不是直接赋值，否则源码是"瞬移"，观感很生硬。
    resumeSyncWhenSettled(function () {
      if (_syncScroll) animateEditorScroll(editorPosFromPreview());
    });
  } else {
    footnote.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  
  setTimeout(function() {
    footnote.classList.remove('highlight');
  }, 3000);
}

function scrollToFootnoteRef(id) {
  var ref = document.getElementById(id);
  if (!ref) return;
  
  ref.classList.add('flash');
  
  var previewPanel = document.getElementById('previewPanel');
  if (previewPanel) {
    var refRect = ref.getBoundingClientRect();
    var panelRect = previewPanel.getBoundingClientRect();
    var scrollTarget = previewPanel.scrollTop + (refRect.top - panelRect.top) - 80;
    
    _syncPaused = true;
    
    previewPanel.scrollTo({ 
      top: Math.max(0, scrollTarget), 
      behavior: 'smooth' 
    });
    
    // 落定后把编辑器也带过去：此前脚注跳转只动预览，开启同步滚动时源码会停在原处。
    // 用平滑动画而不是直接赋值，否则源码是"瞬移"，观感很生硬。
    resumeSyncWhenSettled(function () {
      if (_syncScroll) animateEditorScroll(editorPosFromPreview());
    });
  } else {
    ref.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  
  setTimeout(function() {
    ref.classList.remove('flash');
  }, 1000);
}

// 在 updatePreview 后初始化脚注交互
var _originalUpdatePreview = updatePreview;
updatePreview = function() {
  _originalUpdatePreview();
};

// ===== 公式渲染支持 (KaTeX) =====
function loadKaTeX() {
  if (window.katex) return;
  var link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css';
  document.head.appendChild(link);
  
  var script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js';
  script.onload = function() {
    updatePreviewNow();
  };
  document.head.appendChild(script);
}

renderer.codespan = function(token) {
  // 行内代码始终渲染为字面 <code>；公式应使用 $...$ / $$...$$ 语法，
  // 不能用反引号包裹（反引号内是"转义为字面代码"的语义），否则表格单元格
  // 中的 `$x$` 会被误渲染成公式，破坏其它内容。
  var text = token.text || '';
  return '<code>' + escapeHtml(text) + '</code>';
};

function fmtInsertFormula() {
  fmtInsertAtCursor('\n```math\n\n```\n', 9, 9);
  closeAllFmtMenus();
}

// ===== 格式工具栏快捷键（独立监听，不影响原有 Tab 处理） =====
editor.addEventListener('keydown', function(e) {
  if (!(e.ctrlKey || e.metaKey)) return;
  var key = e.key.toLowerCase();
  if (e.shiftKey) {
    switch (key) {
      case 'c': e.preventDefault(); fmtCopyAsMarkdown(); return;
      case 'v': e.preventDefault(); fmtPastePlainText(); return;
      case 'i': e.preventDefault(); fmtInsertImage(); return;
      case 'k': e.preventDefault(); fmtInsertCodeBlock(); return;
      case 'm': e.preventDefault(); fmtInsertFormula(); return;
    }
  } else {
    if (key >= '0' && key <= '6') {
      e.preventDefault();
      var n = parseInt(key, 10);
      if (n === 0) fmtSetParagraph(); else fmtSetHeading(n);
      return;
    }
    if (key === 't') { e.preventDefault(); fmtInsertTable(); return; }
  }
});

// 选区变化时更新按钮激活态
editor.addEventListener('keyup', updateFmtActiveStates);
editor.addEventListener('mouseup', updateFmtActiveStates);
editor.addEventListener('select', updateFmtActiveStates);

// ===== 撤销/重做系统 =====
var _undoStack = [];
var _redoStack = [];
var _undoMaxSize = 100;
// 撤销栈总字节上限：1MB 文档×100 快照≈100MB 常驻，按字节限额兜底
var _undoMaxBytes = 20 * 1024 * 1024;
function _trimUndoBytes() {
  var total = 0;
  for (var i = 0; i < _undoStack.length; i++) total += _undoStack[i].length;
  while (_undoStack.length > 1 && total > _undoMaxBytes) {
    total -= _undoStack.shift().length;
  }
}
var _undoDebounce = null;
var _lastContent = '';

// 不变式：_undoStack 栈顶恒等于编辑器当前内容，栈底为文档初始内容。
// 因此撤销需先弹出栈顶（当前态），再取新栈顶才是"上一步"。

/**
 * 将当前编辑器内容重置为撤销栈的唯一基准（栈底=栈顶=当前内容，清空重做栈）。
 * 用于"外部程序化改写编辑器"的场景（如加载存档、打开文件、拖放文件、清空），
 * 这些赋值不会触发 input 事件，若不重置会导致栈底仍是旧的空/过期内容，
 * 一次撤销便把整个已加载文档弹掉（表现为"内容全部消失"）。
 */
function resetUndo() {
  if (_undoDebounce) { clearTimeout(_undoDebounce); _undoDebounce = null; }
  _undoStack = [editor.value];
  _lastContent = editor.value;
  _redoStack = [];
}

/** 立即结算防抖中尚未入栈的快照，避免最后一次输入丢失 */
function flushUndoPoint() {
  if (!_undoDebounce) return;
  clearTimeout(_undoDebounce);
  _undoDebounce = null;
  var content = editor.value;
  if (content !== _lastContent) {
    _undoStack.push(content);
    _lastContent = content;
    if (_undoStack.length > _undoMaxSize) _undoStack.shift();
    _trimUndoBytes();
    _redoStack = [];
  }
}

function saveUndoPoint() {
  clearTimeout(_undoDebounce);
  _undoDebounce = setTimeout(function() {
    _undoDebounce = null;
    var content = editor.value;
    if (content !== _lastContent) {
      _undoStack.push(content);
      _lastContent = content;
      if (_undoStack.length > _undoMaxSize) _undoStack.shift();
    _trimUndoBytes();
      _redoStack = [];
    }
  }, 50);
}

function fmtUndo() {
  // 快速连按时，最后一次输入可能仍在防抖窗口内，先落盘
  flushUndoPoint();
  if (_undoStack.length <= 1) return;
  var current = _undoStack.pop();
  _redoStack.push(current);
  var prev = _undoStack[_undoStack.length - 1];
  _lastContent = prev;
  editor.value = prev;
  fmtAfterEdit();
}

function fmtRedo() {
  flushUndoPoint();
  if (_redoStack.length === 0) return;
  // 与 fmtUndo 对称：重做即把下一状态重新压回栈顶
  var next = _redoStack.pop();
  _undoStack.push(next);
  if (_undoStack.length > _undoMaxSize) _undoStack.shift();
    _trimUndoBytes();
  _lastContent = next;
  editor.value = next;
  fmtAfterEdit();
}

editor.addEventListener('input', saveUndoPoint);

editor.addEventListener('keydown', function(e) {
  if ((e.ctrlKey || e.metaKey)) {
    if (e.key === 'z' && !e.shiftKey) {
      e.preventDefault();
      fmtUndo();
      return;
    }
    if ((e.key === 'y' || (e.key === 'z' && e.shiftKey))) {
      e.preventDefault();
      fmtRedo();
      return;
    }
  }
});

// 初始基准：以加载完成后的真实内容为准（存档恢复在更早处已通过 resetUndo 同步）
resetUndo();


// ===== 关于弹窗（v1.14.0）=====
function openAboutModal() {
  var overlay = document.getElementById('aboutOverlay');
  if (!overlay) return;
  document.getElementById('aboutVersion').textContent = 'v' + APP_VERSION;
  document.getElementById('aboutDate').textContent = APP_RELEASE_DATE;
  document.getElementById('aboutTagline').textContent = t('aboutTagline');
  document.getElementById('aboutVerLabel').textContent = t('aboutVerLabel');
  document.getElementById('aboutNotesTitle').textContent = t('aboutNotesTitle');
  document.getElementById('aboutChangelogBtn').textContent = t('aboutChangelog');
  document.getElementById('aboutGotItBtn').textContent = t('aboutGotIt');
  // 特性 chips：主题数按已注册主题表实时统计
  var features = document.getElementById('aboutFeatures');
  features.innerHTML = '';
  var chips = [
    t('aboutFeatureThemes').replace('{n}', Object.keys(themeList).length),
    t('aboutFeatureAI'), t('aboutFeatureExport'), t('aboutFeatureRemote'), t('aboutFeatureEmbed')
  ];
  chips.forEach(function(text) {
    var chip = document.createElement('span');
    chip.className = 'about-chip';
    chip.textContent = text;
    features.appendChild(chip);
  });
  var list = document.getElementById('aboutNotesList');
  list.innerHTML = '';
  ['aboutNote1', 'aboutNote2', 'aboutNote3', 'aboutNote4'].forEach(function(key) {
    var li = document.createElement('li');
    li.textContent = t(key);
    list.appendChild(li);
  });
  overlay.classList.add('show');
  var closeBtn = overlay.querySelector('.about-close');
  if (closeBtn) closeBtn.focus();
}

function closeAboutModal() {
  var overlay = document.getElementById('aboutOverlay');
  if (!overlay || !overlay.classList.contains('show')) return;
  overlay.classList.remove('show');
  var btn = document.getElementById('aboutBtn');
  if (btn) btn.focus();
}

function openFullChangelog() {
  // 新标签页只读打开随仓库分发的 Release_Note.md（同源来源，符合 ?file= 白名单）
  window.open(location.pathname + '?file=' + encodeURIComponent('Release_Note.md') + '&ro=1', '_blank');
}

// ===== 打开链接（GitHub .md / 普通网页转 Markdown）=====
function openUrlModal() {
  var modal = document.getElementById('urlModal');
  if (!modal) return;
  modal.classList.add('show');
  var input = document.getElementById('openUrlInput');
  if (input) {
    input.value = '';
    input.placeholder = t('openUrlPlaceholder');
    input.onkeydown = function(e) {
      if (e.key === 'Enter') { e.preventDefault(); submitOpenUrl(); }
    };
    setTimeout(function() { input.focus(); }, 0);
  }
  var title = document.getElementById('openUrlModalTitle');
  if (title) title.textContent = t('openUrlTitle');
  var hint = document.getElementById('openUrlHint');
  if (hint) hint.textContent = t('openUrlHint');
  var submit = document.getElementById('openUrlSubmit');
  if (submit) submit.textContent = t('openUrlSubmit');
}

function closeUrlModal() {
  var modal = document.getElementById('urlModal');
  if (modal) modal.classList.remove('show');
}

function isPrivateHostname(host) {
  var h = String(host || '').toLowerCase();
  if (h === 'localhost' || h === '::1' || h === '127.0.0.1') return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return false;
}

// 同一链接短时内重复提交（双击 / 回车 + 点击）只处理一次，避免生成两个标签
var _lastOpenedUrl = { key: '', at: 0 };

function submitOpenUrl() {
  var input = document.getElementById('openUrlInput');
  var raw = input ? input.value.trim() : '';
  if (!raw || /\s/.test(raw)) { showToast(t('openUrlInvalid')); return; }
  if (!/^https?:\/\//i.test(raw)) raw = 'https://' + raw;
  var u;
  try { u = new URL(raw); } catch (e) { showToast(t('openUrlInvalid')); return; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.hostname.indexOf('.') < 0 || isPrivateHostname(u.hostname)) {
    showToast(t('openUrlInvalid'));
    return;
  }

  var now = Date.now();
  if (_lastOpenedUrl.key === u.href && now - _lastOpenedUrl.at < 1500) return;
  _lastOpenedUrl.key = u.href;
  _lastOpenedUrl.at = now;

  var normalized = normalizeRemoteUrl(u);
  if (isAllowedRemoteUrl(normalized)) {
    closeUrlModal();
    loadRemoteMarkdown(normalized.href, remoteFileNameOf(normalized) || 'remote.md', true);
    return;
  }

  // 任意网页：交给第三方 Reader 转 Markdown；相对资源仍按原始 URL 解析
  var name = remoteFileNameOf(u) || 'webpage.md';
  if (!/\.(md|markdown)$/i.test(name)) name += '.md';
  closeUrlModal();
  loadRemoteMarkdown(u.href, name, true, 'https://r.jina.ai/' + u.href, u.href, 'openUrlReaderFailed');
}

document.addEventListener('keydown', function(e) {
  if (e.key !== 'Escape') return;
  closeAboutModal();
  closeUrlModal();
});

// 品牌区版本徽章（文案与提示由 applyLang 统一维护）
(function initAboutBranding() {
  var chip = document.getElementById('brandVerChip');
  if (chip) chip.textContent = 'v' + APP_VERSION;
})();

// ===== Site Pet =====
var _petEle = null;
// 默认关闭：仅当用户显式开启过（存储值为 'true'）才显示宠物
var _petVisible = storeGet('kattybb-pet-visible') === 'true';

function togglePet() {
  var btn = document.getElementById('petToggleBtn');
  if (!_petEle) {
    if (typeof createSitePet === 'function') {
      _petEle = createSitePet('example');
      _petEle.style.zIndex = '201';
    }
    _petVisible = true;
  } else {
    _petVisible = !_petVisible;
    _petEle.style.display = _petVisible ? 'block' : 'none';
    // 隐藏时停掉动画循环（含气泡），显示时恢复，避免定时器常驻空转
    if (_petVisible) {
      if (_petEle.resumePet) _petEle.resumePet();
    } else {
      if (_petEle.pausePet) _petEle.pausePet();
    }
  }
  storeSet('kattybb-pet-visible', _petVisible);
  if (btn) {
    btn.classList.toggle('active', _petVisible);
    btn.title = _petVisible ? t('petHide') : t('petShow');
  }
}

if (typeof createSitePet === 'function') {
  if (_petVisible) {
    _petEle = createSitePet('example');
    _petEle.style.zIndex = '201';
  } else {
    var petBtn = document.getElementById('petToggleBtn');
    if (petBtn) {
      petBtn.classList.remove('active');
      petBtn.title = t('petShow');
    }
  }
}
