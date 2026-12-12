/**
 * @fileoverview DOM评论拾取器，一键生成AI编程提示词
 *
 * @scenario    开发调试时选中页面元素（支持父级/子级/兄弟级微调）并逐个评论（点赞/点踩/批注），多区域批量统一提交
 * @feature     悬浮高亮 + 面包屑微调（W/S/A/D/N 快捷键）+ 多区域批量评论（区域侧栏切换/区域盒同屏高亮/彩色间距标尺）+ 计算样式免开 devtools + 黑白灰评论框（点赞/点踩/快捷模板）+ 聚合提示词一键复制
 * @effect      注入高亮层+三栏评论浮层（区域侧栏|评论|CSS样式）+批量面板+批量圆片，提交后聚合提示词复制剪贴板，逐条入库（batchId 关联）经后台统一存储，评论历史在独立页面 dom_comments/index.html 查看
 * @category    DOM创建
 * @platform    通用
 * @entry       main()
 *
 * @note        提示词构建（单元素/聚合）与 shared/domComments/domCommentsPrompt.js 保持一致
 *              （executeScript 注入无法 import ES 模块，内联副本需手动同步）。
 * @note        架构：单文件五角色 OO（整文件 IIFE 隔离、重复注入安全）——
 *              1 Application 编排者（唯一入口，组装/协调/模式路由，不碰业务计算）
 *              2 Picker 拾取器（有状态主动对象：hover/拾取，产出 onHover/onPick，不画 UI）
 *              3 Snapshot 值对象（纯函数：el 进 → 冻结数据出）
 *              4 BatchStore 聚合根（领域模型：add/remove/update + emit，不碰 DOM/UI/剪贴板）
 *              5 View 基类族（Toast/Overlay/RegionBox/Rulers/Dialog/Dock/Panel：
 *                mount→build/update(data)→unmount；不读 Store，交互经 callbacks 上报）
 *              依赖单向：Application 知道所有人，其他人不互相知道。
 *              性能：mousemove rAF 节流 + 区域盒读写分批（见 plan/dom_comment_picker_优化设计.md §7）。
 */

(function () {
    'use strict';

    // 清理旧实例（重复注入安全：闭包内无常量重声明问题）
    if (window.__domCommentPickerInstance) {
        window.__domCommentPickerInstance.cleanup();
        window.__domCommentPickerInstance = null;
    }

    // =========================================================
    // === 常量 ===
    // =========================================================

    const VERDICT_LABELS = { like: '点赞', dislike: '点踩', none: '无' };

    const QUICK_TEMPLATES = ['删除该元素', '样式需要调整', '点击无响应', '文案需要修改'];

    // 黑白灰主题（与正式版一致）
    const THEME = {
        ink: '#212529',
        body: '#495057',
        muted: '#6c757d',
        faint: '#adb5bd',
        line: '#dee2e6',
        lineSoft: '#e9ecef',
        bgSoft: '#f8f9fa',
        bgSofter: '#e9ecef'
    };

    // 计算样式精选子集（UI/UX 评审视角，~40 属性，不做全量序列化）
    const STYLE_GROUPS = {
        '盒模型': [
            'display', 'position', 'width', 'height',
            'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
            'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
            'border-top-width', 'border-top-style', 'border-top-color'
        ],
        '排版': [
            'font-family', 'font-size', 'font-weight', 'line-height',
            'color', 'text-align', 'letter-spacing'
        ],
        '视觉': [
            'background-color', 'background-image', 'border-radius', 'box-shadow', 'opacity'
        ],
        '布局系统': [
            'flex-direction', 'gap', 'justify-content', 'align-items',
            'grid-template-columns', 'z-index', 'overflow', 'cursor', 'pointer-events'
        ]
    };

    // 区域间距标尺配色：绿=垂直间距，蓝=水平间距；重叠不画线、走侧栏/面板文字
    const RULER_COLORS = { vertical: '#198754', horizontal: '#0d6efd' };

    // 拾取/预览高亮强调色（与水平标尺同蓝）；锁定/活动区域用深色 + 外发光
    const ACCENT = RULER_COLORS.horizontal;

    // 计算样式色块：仅这几个属性渲染色块，且值须通过白名单（防 style 属性注入）
    const COLOR_KEYS = new Set(['color', 'background-color', 'border-top-color']);
    const CSS_COLOR_RE = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|lab|lch|oklab|oklch|color)\([^;{}"']*\))$/i;

    // Dock 圆片位置记忆键（localStorage，按站点存；存储不可用时退化为不记忆）
    const DOCK_POS_KEY = '__dcp_dock_pos';

    // 批量模式下单元素 HTML 截断上限（比单人模式 2500 收紧）
    const BATCH_HTML_LIMIT = 1500;

    // UI 样式表：inline 样式无法表达的交互态（hover/焦点/滚动条/动效）统一在这里
    const UI_CSS = `
        #__dcp-proto-root *::-webkit-scrollbar { width: 8px; height: 8px; }
        #__dcp-proto-root *::-webkit-scrollbar-track { background: transparent; }
        #__dcp-proto-root *::-webkit-scrollbar-thumb { background: #ced4da; border-radius: 4px; }
        #__dcp-proto-root *::-webkit-scrollbar-thumb:hover { background: #adb5bd; }

        #__dcp-proto-root button {
            font-family: inherit;
            transition: background-color .12s ease, border-color .12s ease, color .12s ease, transform .12s ease;
        }
        /* 浅色按钮 hover（深色 dcp-dark / 评价 dcp-verdict 各有专属规则） */
        #__dcp-proto-root button[data-act]:not(.dcp-dark):not(.dcp-verdict):hover:not(:disabled) {
            background: #f1f3f5 !important;
            border-color: #adb5bd !important;
            color: #212529 !important;
        }
        #__dcp-proto-root button[data-act]:not(:disabled):active { transform: translateY(1px); }
        #__dcp-proto-root button.dcp-dark:hover {
            background: #343a40 !important;
            border-color: #343a40 !important;
            color: #f8f9fa !important;
        }
        #__dcp-proto-root button.dcp-verdict:hover:not(.dcp-active) {
            background: #f1f3f5 !important;
            border-color: #adb5bd !important;
            color: #212529 !important;
        }
        /* Dock 圆片 */
        #dcp-dock { transition: background-color .12s ease, transform .12s ease, box-shadow .12s ease; }
        #dcp-dock:hover {
            background: #343a40 !important;
            transform: translateY(-1px);
            box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25) !important;
        }
        #dcp-dock:active { transform: translateY(0); }

        /* 键盘可达性 */
        #__dcp-proto-root button:focus-visible,
        #__dcp-proto-root textarea:focus-visible {
            outline: 2px solid #495057;
            outline-offset: 1px;
        }

        /* 输入占位符弱化 + 焦点态 */
        #__dcp-proto-root textarea::placeholder { color: #adb5bd; }

        /* CSS 选择器盒（点击复制） */
        #__dcp-proto-root #dcp-css:hover { background: #dee2e6 !important; }
        #__dcp-proto-root #dcp-css:active { background: #ced4da !important; }
        #__dcp-proto-root #dcp-comment-input:focus,
        #__dcp-proto-root textarea[data-ecid]:focus {
            border-color: #adb5bd !important;
            box-shadow: 0 0 0 2px rgba(173, 181, 189, 0.35);
        }

        /* 行 hover */
        #__dcp-proto-root div[data-uid]:hover { background: #f8f9fa !important; }
        #__dcp-proto-root #dcp-region-list > div[data-act="region"]:hover {
            background: #f1f3f5 !important;
            border-color: #adb5bd !important;
        }
        #__dcp-proto-root div[data-act="row"]:hover { border-color: #adb5bd !important; }

        /* 浮层/面板出现动效 */
        #__dcp-proto-root .dcp-surface { animation: dcp-pop .16s ease-out; }
        @keyframes dcp-pop {
            from { opacity: 0; transform: translateY(6px); }
            to { opacity: 1; transform: translateY(0); }
        }

        /* 顶部提示（自带 translateX 居中，动效保留该分量） */
        .dcp-toast-pop { animation: dcp-toast-in .18s ease-out; }
        @keyframes dcp-toast-in {
            from { opacity: 0; transform: translate(-50%, -8px); }
            to { opacity: 1; transform: translate(-50%, 0); }
        }

        /* 计算样式行（点击复制） */
        #__dcp-proto-root #dcp-styles [data-act="copy-style"]:hover { background: #f1f3f5; }
        #__dcp-proto-root #dcp-styles summary { list-style-position: inside; }

        /* 面板行操作：平时淡化，hover 行时显形；内联编辑展开时常亮 */
        #__dcp-proto-root .dcp-row-actions { opacity: 0.35; transition: opacity .12s ease; }
        #__dcp-proto-root div[data-uid]:hover .dcp-row-actions,
        #__dcp-proto-root .dcp-row-actions.dcp-on { opacity: 1; }

        /* 窄屏（视口 ≤640px）：三栏堆叠为单列，侧栏改用下分隔线 */
        @media (max-width: 640px) {
            #__dcp-proto-root .dcp-grid { grid-template-columns: 1fr !important; }
            #__dcp-proto-root #dcp-sidebar {
                border-right: none !important;
                padding-right: 0 !important;
                border-bottom: 1px solid #e9ecef;
                padding-bottom: 10px;
            }
        }
    `;

    // =========================================================
    // === 工具 ===
    // =========================================================

    /** DOM 工厂：el('div', {position:'fixed', ...}, 'text')，消灭重复的 createElement+assign 样板 */
    function el(tag, style, text) {
        const node = document.createElement(tag);
        if (style) Object.assign(node.style, style);
        if (text != null) node.textContent = text;
        return node;
    }

    function escapeHtml(str) {
        if (typeof str !== 'string') return str;
        const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
        return str.replace(/[&<>"']/g, match => escapeMap[match]);
    }

    function truncate(str, max) {
        if (!str) return '';
        return str.length > max ? str.slice(0, max) + '\n... (已截断)' : str;
    }

    /** 几何数值显示精度（0.1px） */
    function fmt(v) { return Math.round(v * 10) / 10; }

    function clamp(v, min, max) { return Math.max(min, Math.min(v, max)); }

    /**
     * mousemove rAF 节流：一帧至多一次几何更新，避免逐事件读写交错造成强制布局
     * （全脚本唯一实质热点，性能分析见设计稿 §7）。
     */
    function rafThrottle(fn) {
        let raf = null;
        let lastArgs = null;
        const wrapped = (e) => {
            lastArgs = e;
            if (raf) return;
            raf = requestAnimationFrame(() => {
                raf = null;
                fn(lastArgs);
                lastArgs = null;
            });
        };
        wrapped.cancel = () => {
            if (raf) cancelAnimationFrame(raf);
            raf = null;
            lastArgs = null;
        };
        return wrapped;
    }

    /**
     * 标题栏拖动（浮层/面板共用）：按住 handle 移动 node 的 left/top。
     * 纯样式写不读（无读写交错无布局抖动）；视口内钳位；标题栏内按钮保持可点。
     */
    function drag(node, e, handle) {
        if (e.target.closest('button, textarea, input')) return;
        e.preventDefault();
        const rect = node.getBoundingClientRect();
        const offX = e.clientX - rect.left;
        const offY = e.clientY - rect.top;
        node.style.right = 'auto';
        node.style.bottom = 'auto';
        const onMove = (ev) => {
            node.style.left = clamp(ev.clientX - offX, 4, window.innerWidth - 80) + 'px';
            node.style.top = clamp(ev.clientY - offY, 4, window.innerHeight - 40) + 'px';
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove, true);
            document.removeEventListener('mouseup', onUp, true);
            handle.style.userSelect = '';
        };
        document.addEventListener('mousemove', onMove, true);
        document.addEventListener('mouseup', onUp, true);
    }

    /** 复制反馈：按钮短暂反色（黑底白字），可选回调在反馈后触发 */
    function flashButton(btn, onDone, failed) {
        if (!btn) {
            if (!failed && onDone) onDone();
            return;
        }
        const origText = btn.innerText;
        const origBg = btn.style.background;
        const origColor = btn.style.color;
        const origBorder = btn.style.borderColor;

        btn.innerText = failed ? '复制失败' : '已复制';
        btn.style.background = THEME.bgSoft;
        btn.style.color = THEME.ink;
        btn.style.borderColor = THEME.ink;

        setTimeout(() => {
            // 按钮可能已随浮层一起被移除
            if (btn.isConnected) {
                btn.innerText = origText;
                btn.style.background = origBg;
                btn.style.color = origColor;
                btn.style.borderColor = origBorder;
            }
            if (!failed && onDone) onDone();
        }, 800);
    }

    /** 平台网关：chrome 消息与剪贴板收敛于此，其余代码不碰 chrome.* / execCommand */
    const gw = {
        storage: {
            send(action, payload) {
                return new Promise((resolve) => {
                    try {
                        chrome.runtime.sendMessage({ action, payload }, (resp) => {
                            if (chrome.runtime.lastError) {
                                console.warn('[DomCommentPicker] 消息失败:', chrome.runtime.lastError.message);
                                resolve(null);
                                return;
                            }
                            resolve(resp || null);
                        });
                    } catch (err) {
                        console.warn('[DomCommentPicker] 消息异常:', err);
                        resolve(null);
                    }
                });
            },
            /** 评论记录入库（后台统一转发 store，任何上下文不直接操作 chrome.storage） */
            saveRecord(record) {
                return this.send('domComment.add', record).then((resp) => {
                    if (!resp || resp.status !== 'success') {
                        console.warn('[DomCommentPicker] 评论记录保存失败（剪贴板内容不受影响）');
                    }
                });
            },
            openPanel() { return this.send('domComment.openPanel'); },
        },

        clipboard: {
            /** clipboard API 优先，textarea 兜底；onDone/onFail 由调用方接复制反馈 */
            copy(text, { onDone, onFail } = {}) {
                const fallback = () => {
                    const ta = document.createElement('textarea');
                    ta.value = text;
                    ta.style.cssText = 'position: fixed; opacity: 0; pointer-events: none;';
                    document.body.appendChild(ta);
                    ta.select();
                    try {
                        document.execCommand('copy');
                        if (onDone) onDone();
                    } catch (err) {
                        console.error('[DomCommentPicker] 复制失败:', err);
                        if (onFail) onFail();
                    }
                    ta.remove();
                };
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(text).then(() => {
                        if (onDone) onDone();
                    }).catch(fallback);
                } else {
                    fallback();
                }
            },
        },
    };

    // =========================================================
    // === 3. Snapshot 值对象（纯函数：el 进 → 冻结数据出）===
    // =========================================================

    /** 短标签描述：tag.class1.class2#id */
    function shortTag(el) {
        let desc = el.tagName.toLowerCase();
        if (el.id) {
            desc += '#' + el.id;
        } else if (el.className && typeof el.className === 'string') {
            const classes = el.className.trim().split(/\s+/).slice(0, 2).join('.');
            if (classes) desc += '.' + classes;
        }
        return desc;
    }

    /** 生成四种定位选择器（与正式版一致） */
    function generateSelectors(el) {
        const getCssSelector = (node) => {
            if (node.id) return `#${node.id}`;
            if (node.className && typeof node.className === 'string') {
                const classSelector = '.' + node.className.trim().split(/\s+/).join('.');
                return `${node.tagName.toLowerCase()}${classSelector}`;
            }
            return node.tagName.toLowerCase();
        };

        const getJsPath = (node) => {
            let path = '';
            while (node && node.nodeType === 1 && node !== document.body) {
                let selector = node.nodeName.toLowerCase();
                if (node.id) {
                    selector += '#' + node.id;
                    path = selector + (path ? ' > ' + path : '');
                    break;
                }
                let sib = node, nth = 1;
                while (sib.previousElementSibling) {
                    sib = sib.previousElementSibling;
                    if (sib.nodeName === node.nodeName) nth++;
                }
                selector += `:nth-of-type(${nth})`;
                path = selector + (path ? ' > ' + path : '');
                node = node.parentElement;
            }
            return 'document.querySelector("' + path + '")';
        };

        const getXPath = (node) => {
            if (node.id) return `//*[@id="${node.id}"]`;
            if (node === document.body) return '/html/body';
            let ix = 0;
            const siblings = node.parentNode ? node.parentNode.childNodes : [];
            for (let i = 0; i < siblings.length; i++) {
                if (siblings[i] === node) {
                    return getXPath(node.parentNode) + '/' + node.tagName.toLowerCase() + '[' + (ix + 1) + ']';
                }
                if (siblings[i].nodeType === 1 && siblings[i].tagName === node.tagName) ix++;
            }
            return '';
        };

        const getFullXPath = (node) => {
            const path = [];
            while (node && node.nodeType === 1) {
                let index = 0;
                let sibling = node.previousSibling;
                while (sibling) {
                    if (sibling.nodeType === 1 && sibling.nodeName === node.nodeName) index++;
                    sibling = sibling.previousSibling;
                }
                path.unshift(node.nodeName.toLowerCase() + '[' + (index + 1) + ']');
                node = node.parentNode;
            }
            return '/' + path.join('/');
        };

        return {
            css: getCssSelector(el),
            jsPath: getJsPath(el),
            xpath: getXPath(el),
            fullXPath: getFullXPath(el)
        };
    }

    /** 计算样式精选子集：一次 getComputedStyle + ~40 次属性读，仅拾取/微调时算一次 */
    function collectStyles(el) {
        const cs = getComputedStyle(el);
        const out = {};
        for (const [group, keys] of Object.entries(STYLE_GROUPS)) {
            const g = {};
            for (const key of keys) {
                const v = (cs.getPropertyValue(key) || '').trim();
                if (v) g[key] = v;
            }
            if (Object.keys(g).length) out[group] = g;
        }
        return out;
    }

    /** 锁定元素时生成信息快照（值对象：一次性的，Object.freeze 不可变） */
    function takeSnapshot(el) {
        const result = {
            time: new Date().toISOString(),
            url: window.location.href,
            title: document.title || '',
            tag: shortTag(el),
            selectors: generateSelectors(el),
            verdict: '',
            comment: '',
            html: truncate(el.outerHTML, 2500),
            styles: collectStyles(el) // 计算样式精选子集
        };
        return Object.freeze(result);
    }

    /** 面包屑祖先链：body 之下 → el（自顶向下，含自身；跳过工具根） */
    function crumbChain(el, toolRoot) {
        const chain = [];
        let node = el;
        while (node && node !== document.body && node !== toolRoot) {
            chain.unshift(node);
            node = node.parentElement;
        }
        return chain;
    }

    const snap = { shortTag, generateSelectors, collectStyles, take: takeSnapshot, crumbChain };

    // =========================================================
    // === 提示词与间距几何（纯函数：输入条目数组，输出文本）===
    // =========================================================

    /** 单元素提示词（与正式版格式一致） */
    function buildSinglePrompt(info) {
        const lines = [];
        lines.push('## DOM 元素定位与评论（AI 编程辅助）');
        lines.push('');
        lines.push('### 1. 页面信息');
        lines.push(`- 页面 URL: ${info.url}`);
        if (info.title) lines.push(`- 页面标题: ${info.title}`);
        lines.push('');
        lines.push('### 2. 元素定位');
        lines.push(`- 元素标签: ${info.tag}`);
        lines.push(`- CSS 选择器: ${info.selectors.css}`);
        lines.push(`- JS 路径: ${info.selectors.jsPath}`);
        lines.push(`- XPath: ${info.selectors.xpath}`);
        lines.push(`- 完整 XPath: ${info.selectors.fullXPath}`);
        lines.push('');
        lines.push('### 3. 元素 HTML');
        lines.push('```html');
        lines.push(info.html);
        lines.push('```');
        lines.push('');
        lines.push('### 4. 用户评价');
        const verdictLabel = VERDICT_LABELS[info.verdict] || VERDICT_LABELS.none;
        lines.push(`- 评价: ${verdictLabel}`);
        lines.push(`- 评论: ${info.comment || '（无补充评论）'}`);
        lines.push('');
        lines.push('### 5. 任务');
        lines.push('请根据以上定位信息在项目源码中定位对应组件/模板，并结合用户评价说明处理意图。');
        return lines.join('\n');
    }

    /** 侧栏距离行：紧凑两轴摘要（↕ 垂直间距/重叠 + ↔ 水平间距/交叠） */
    function compactGap(entryA, entryB) {
        if (!entryA.el || !entryA.el.isConnected || !entryB.el || !entryB.el.isConnected) return '';
        const r1 = entryA.el.getBoundingClientRect();
        const r2 = entryB.el.getBoundingClientRect();
        let v, h;
        if (r1.bottom <= r2.top) v = `↕ ${fmt(r2.top - r1.bottom)}px`;
        else if (r2.bottom <= r1.top) v = `↕ ${fmt(r1.top - r2.bottom)}px`;
        else v = '↕ 重叠';
        if (r1.right <= r2.left) h = `↔ ${fmt(r2.left - r1.right)}px`;
        else if (r2.right <= r1.left) h = `↔ ${fmt(r1.left - r2.right)}px`;
        else h = '↔ 交叠';
        return `${v} ${h}`;
    }

    /**
     * 间距计算行（提示词「元素间关系」段）：纯几何 getBoundingClientRect
     * （视觉真相，含 transform 后的盒）。一次性按需计算，布局干净时纯读不触发 reflow。
     */
    function spacingLine(entryA, idxA, entryB, idxB) {
        if (!entryA.el || !entryB.el) return '';
        const r1 = entryA.el.getBoundingClientRect();
        const r2 = entryB.el.getBoundingClientRect();
        const parts = [];

        if (r1.bottom <= r2.top) parts.push(`垂直间距 ${fmt(r2.top - r1.bottom)}px（元素${idxA} 底 → 元素${idxB} 顶）`);
        else if (r2.bottom <= r1.top) parts.push(`垂直间距 ${fmt(r1.top - r2.bottom)}px（元素${idxB} 底 → 元素${idxA} 顶）`);
        else parts.push(`垂直重叠 ${fmt(Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top))}px，间距不适用`);

        if (r1.right <= r2.left) parts.push(`水平间距 ${fmt(r2.left - r1.right)}px（元素${idxA} 右 → 元素${idxB} 左）`);
        else if (r2.right <= r1.left) parts.push(`水平间距 ${fmt(r1.left - r2.right)}px（元素${idxB} 右 → 元素${idxA} 左）`);
        else parts.push('水平方向交叠');

        const leftDiff = fmt(Math.abs(r1.left - r2.left));
        const rightDiff = fmt(Math.abs(r1.right - r2.right));
        const centerDiff = fmt(Math.abs((r1.left + r1.width / 2) - (r2.left + r2.width / 2)));
        parts.push(`左对齐差 ${leftDiff}px、右对齐差 ${rightDiff}px、中心线差 ${centerDiff}px`);
        parts.push(`宽度差 ${fmt(Math.abs(r1.width - r2.width))}px、高度差 ${fmt(Math.abs(r1.height - r2.height))}px`);

        return `- 元素 ${idxA} → 元素 ${idxB}：${parts.join('；')}`;
    }

    /** 按 DOM 文档顺序排条目（失效元素无法比较位置，保持原相对顺序排在末尾） */
    function domOrdered(entries) {
        const live = entries.filter(e => e.el && e.el.isConnected);
        const dead = entries.filter(e => !(e.el && e.el.isConnected));
        live.sort((a, b) => {
            if (a.el === b.el) return 0;
            const rel = a.el.compareDocumentPosition(b.el);
            if (rel & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
            if (rel & Node.DOCUMENT_POSITION_PRECEDING) return 1;
            return 0;
        });
        return live.concat(dead);
    }

    /**
     * 汇总间距描述：手动点选对优先，其余由「DOM 文档顺序相邻对」自动补齐。
     * 自动对按文档顺序而非拾取顺序——拾取顺序相邻 ≠ 空间相邻（先点底部再点顶部时无意义）。
     * 编号仍用拾取序号（与 UI 角标一致），描述里写明是哪两个元素。
     */
    function collectSpacingLines(entries, spacingNotes) {
        const lines = [];
        const seen = new Set();
        for (const [key, line] of spacingNotes) {
            lines.push(line);
            seen.add(key);
        }
        const ordered = domOrdered(entries);
        for (let i = 0; i < ordered.length - 1; i++) {
            const ia = entries.indexOf(ordered[i]) + 1;
            const ib = entries.indexOf(ordered[i + 1]) + 1;
            const key = `${Math.min(ia, ib)}-${Math.max(ia, ib)}`;
            if (seen.has(key)) continue;
            const line = spacingLine(ordered[i], ia, ordered[i + 1], ib);
            if (line) lines.push(line);
        }
        return lines;
    }

    /** 只保留起始标签（属性值里可能含 >，按引号配对扫描到真正的标签结束） */
    function openTagOnly(html) {
        let quote = '';
        for (let i = 0; i < html.length; i++) {
            const ch = html[i];
            if (quote) {
                if (ch === quote) quote = '';
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                return html.slice(0, i + 1);
            }
        }
        return truncate(html, 200);
    }

    /**
     * 批量聚合提示词：页面信息共享段只出现一次；元素按编号列出；
     * ≥2 元素时追加「元素间关系」（嵌套包含 + 间距几何计算）。
     * 去噪：被其他条目包含的元素只输出开标签（内容已在祖先条目里）；
     *      未写评价/评论的条目压缩为「仅定位」（不带路径与 HTML）。
     */
    function buildBatchPrompt(entries, spacingNotes) {
        const n = entries.length;
        const first = entries[0].snapshot;
        const lines = [];
        lines.push(`## DOM 元素批量评论（AI 编程辅助，共 ${n} 个元素）`);
        lines.push('');
        lines.push('### 1. 页面信息（共享）');
        lines.push(`- 页面 URL: ${first.url}`);
        if (first.title) lines.push(`- 页面标题: ${first.title}`);
        lines.push('');

        // 嵌套：childIdx → 包含它的条目 idx；htmlOwner 沿包含链上溯到输出完整 HTML 的祖先
        const nestedIn = new Map();
        for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
                if (i === j) continue;
                const a = entries[i].el, b = entries[j].el;
                if (a && b && a.contains(b) && !nestedIn.has(j)) nestedIn.set(j, i);
            }
        }
        const htmlOwner = (idx) => {
            let r = idx;
            while (nestedIn.has(r)) r = nestedIn.get(r);
            return r;
        };
        /** 条目 idx 的 HTML 是否已在别的条目里完整输出（祖先条目存在且非「仅定位」） */
        const hasOwnerHtml = (idx) => {
            if (!nestedIn.has(idx)) return false;
            const owner = entries[htmlOwner(idx)];
            return !!(owner.verdict || owner.comment);
        };

        lines.push('### 2. 元素列表');
        entries.forEach((entry, i) => {
            const info = entry.snapshot;
            const idx = i + 1;
            lines.push('');
            lines.push(`#### 元素 ${idx}/${n}: <${info.tag}>`);
            lines.push(`- CSS 选择器: ${info.selectors.css}`);
            if (!entry.verdict && !entry.comment) {
                // 仅定位条目（⇧+单击加入但没写内容）：不带路径与 HTML，避免噪声
                lines.push('- 评价/评论: 未填写（仅定位）');
                return;
            }
            lines.push(`- JS 路径: ${info.selectors.jsPath}`);
            lines.push(`- XPath: ${info.selectors.xpath}`);
            lines.push(`- 完整 XPath: ${info.selectors.fullXPath}`);
            const verdictLabel = VERDICT_LABELS[entry.verdict] || VERDICT_LABELS.none;
            lines.push(`- 评价: ${verdictLabel}`);
            lines.push(`- 评论: ${entry.comment || '（无补充评论）'}`);
            lines.push('```html');
            if (hasOwnerHtml(i)) {
                lines.push(openTagOnly(info.html));
                lines.push(`<!-- 内容见元素 ${htmlOwner(i) + 1} 的 HTML -->`);
            } else {
                lines.push(truncate(info.html, BATCH_HTML_LIMIT));
            }
            lines.push('```');
        });
        lines.push('');

        // 元素间关系（≥2 时）
        if (n >= 2) {
            lines.push('### 3. 元素间关系');
            // 嵌套包含
            for (let i = 0; i < n; i++) {
                for (let j = i + 1; j < n; j++) {
                    const a = entries[i].el, b = entries[j].el;
                    if (a && b && a.contains(b)) lines.push(`- 元素 ${i + 1} 包含 元素 ${j + 1}（嵌套）`);
                    else if (a && b && b.contains(a)) lines.push(`- 元素 ${j + 1} 包含 元素 ${i + 1}（嵌套）`);
                }
            }
            const spacing = collectSpacingLines(entries, spacingNotes);
            if (spacing.length) lines.push(...spacing);
            else lines.push('- （相邻元素引用失效，未能计算间距）');
            lines.push('');
        }

        lines.push('### 4. 任务');
        lines.push('- 以上元素来自同一页面，请按编号逐个在项目源码中定位对应组件/模板；');
        lines.push('- 结合各元素的评价/评论与「元素间关系」统一处理（保持布局关系一致）。');
        return lines.join('\n');
    }

    /** 行间距离分隔条文本：相邻元素紧凑几何摘要（面板行间用） */
    function dividerLabel(entryA, entryB, nextIdx) {
        const prev = entryA.el, cur = entryB?.el;
        if (!prev || !cur || !prev.isConnected || !cur.isConnected) return '';
        const r1 = prev.getBoundingClientRect();
        const r2 = cur.getBoundingClientRect();
        const segs = [];
        if (r1.bottom <= r2.top) segs.push(`↕ ${fmt(r2.top - r1.bottom)}px`);
        else if (r2.bottom <= r1.top) segs.push(`↕ ${fmt(r1.top - r2.bottom)}px`);
        else segs.push(`↕ 重叠 ${fmt(Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top))}px`);
        if (r1.right <= r2.left) segs.push(`↔ ${fmt(r2.left - r1.right)}px`);
        else if (r2.right <= r1.left) segs.push(`↔ ${fmt(r1.left - r2.right)}px`);
        else segs.push('↔ 交叠');
        segs.push(`左差 ${fmt(Math.abs(r1.left - r2.left))}px`);
        return `┄ 元素${nextIdx - 1} → 元素${nextIdx}：${segs.join(' · ')}`;
    }

    /**
     * 标尺线段计算（纯几何）：rects 为 document 空间盒
     * [{left, top, right, bottom, width, height}]（相邻顺序），输出线段描述给 RulersView。
     * 只画真实间距（绿=垂直 / 蓝=水平）；重叠不画线（侧栏/面板文字已表达）。
     */
    function computeRulerSegments(rects) {
        const segments = [];
        for (let i = 0; i < rects.length - 1; i++) {
            const r1 = rects[i], r2 = rects[i + 1];
            if (r1.bottom <= r2.top || r2.bottom <= r1.top) {
                const upperFirst = r1.bottom <= r2.top;
                const top = upperFirst ? r1.bottom : r2.bottom;
                const h = upperFirst ? r2.top - r1.bottom : r1.top - r2.bottom;
                if (h > 0) {
                    const ox1 = Math.max(r1.left, r2.left), ox2 = Math.min(r1.right, r2.right);
                    const x = ox1 <= ox2 ? (ox1 + ox2) / 2 : (upperFirst ? (r1.right + r2.left) / 2 : (r2.right + r1.left) / 2);
                    segments.push({ left: x, top, w: 2, h, color: RULER_COLORS.vertical, label: `${fmt(h)}px`, vertical: true });
                }
            }
            if (r1.right <= r2.left || r2.right <= r1.left) {
                const leftFirst = r1.right <= r2.left;
                const left = leftFirst ? r1.right : r2.right;
                const w = leftFirst ? r2.left - r1.right : r1.left - r2.right;
                if (w > 0) {
                    const oy1 = Math.max(r1.top, r2.top), oy2 = Math.min(r1.bottom, r2.bottom);
                    const y = oy1 <= oy2 ? (oy1 + oy2) / 2 : (leftFirst ? (r1.bottom + r2.top) / 2 : (r2.bottom + r1.top) / 2);
                    segments.push({ left, top: y, w, h: 2, color: RULER_COLORS.horizontal, label: `${fmt(w)}px`, vertical: false });
                }
            }
        }
        return segments;
    }

    // =========================================================
    // === 4. BatchStore 聚合根（领域模型，不碰 DOM/UI/剪贴板）===
    // =========================================================

    /**
     * Map(uid→entry) 主存 + WeakMap(el→uid) 去重索引，变更时 emit。
     * entry = { uid, el, snapshot, verdict, comment }。
     * silentUpdate 供打字场景（不 emit，防浮层输入框焦点丢失）。
     */
    class BatchStore {
        constructor() {
            this.selections = new Map();
            this.elUid = new WeakMap();
            this.uidSeq = 0;
            this._subs = new Set();
        }

        subscribe(fn) { this._subs.add(fn); return () => this._subs.delete(fn); }
        _emit() { for (const fn of Array.from(this._subs)) fn(this); }

        get size() { return this.selections.size; }
        entries() { return Array.from(this.selections.values()); }
        get(uid) { return this.selections.get(uid); }

        /** 条目序号（1-based，与面板/提示词/区域角标编号一致） */
        indexOf(entry) {
            let i = 1;
            for (const e of this.selections.values()) {
                if (e === entry) return i;
                i++;
            }
            return 0;
        }

        /** 按元素引用取条目（去重索引） */
        byEl(el) {
            const uid = this.elUid.get(el);
            return uid != null ? this.selections.get(uid) : null;
        }

        /** 新增；同元素命中去重索引则更新（刷新快照/评价/评论）并复用原 uid */
        add(el, snapshot, verdict, comment) {
            const existingUid = this.elUid.get(el);
            if (existingUid != null && this.selections.has(existingUid)) {
                const entry = this.selections.get(existingUid);
                entry.snapshot = snapshot;
                entry.verdict = verdict;
                entry.comment = comment;
                this._emit();
                return existingUid;
            }
            const uid = ++this.uidSeq;
            this.selections.set(uid, { uid, el, snapshot, verdict, comment });
            this.elUid.set(el, uid);
            this._emit();
            return uid;
        }

        /** 变更条目字段（emit → Application 统一刷新视图） */
        update(uid, patch) {
            const entry = this.selections.get(uid);
            if (!entry) return;
            Object.assign(entry, patch);
            this._emit();
        }

        /** 静默变更（不 emit，打字场景防焦点丢失） */
        silentUpdate(uid, patch) {
            const entry = this.selections.get(uid);
            if (entry) Object.assign(entry, patch);
        }

        remove(uid) {
            const entry = this.selections.get(uid);
            if (entry) this.elUid.delete(entry.el);
            this.selections.delete(uid);
            this._emit();
        }

        clear() {
            this.selections.clear();
            this._emit();
        }
    }

    // =========================================================
    // === 2. Picker 拾取器（有状态的主动对象，不画 UI）===
    // =========================================================

    /**
     * 监听 mousemove/click（capture），维护 hover 目标；经 isOwnDom 注入谓词
     * 排除工具自身 DOM。产出 onHover(el) / onPick(el, event)——
     * 含义（开浮层 / ⇧快速加入 / 连选加入）由 Application 按当前模式解释。
     * 生命周期：start() / stop()。
     */
    class Picker {
        constructor({ isOwnDom, onHover, onPick }) {
            this.isOwnDom = isOwnDom;
            this.onHover = onHover;
            this.onPick = onPick;
            this.enabled = false;
            this.hoverTarget = null;
            this._onMove = rafThrottle((e) => this._processMove(e));
            this._onClick = (e) => this._processClick(e);
        }

        start() {
            if (this.enabled) return;
            this.enabled = true;
            document.addEventListener('mousemove', this._onMove, true);
            document.addEventListener('click', this._onClick, true);
        }

        stop() {
            if (!this.enabled) return;
            this.enabled = false;
            this.hoverTarget = null;
            document.removeEventListener('mousemove', this._onMove, true);
            document.removeEventListener('click', this._onClick, true);
        }

        destroy() {
            this.stop();
            this._onMove.cancel();
        }

        _processMove(e) {
            if (!this.enabled) return;
            const el = document.elementFromPoint(e.clientX, e.clientY);
            if (!el || this.isOwnDom(el)) return;
            this.hoverTarget = el;
            this.onHover(el);
        }

        _processClick(e) {
            if (!this.enabled) return;
            // 工具自身点击直接放行（含合成 click 坐标 0,0 场景）
            if (this.isOwnDom(e.target)) return;
            const el = document.elementFromPoint(e.clientX, e.clientY);
            if (!el || this.isOwnDom(el)) return;
            e.preventDefault();
            e.stopPropagation();
            this.onPick(el, e);
        }
    }

    // =========================================================
    // === 5. View 基类（mount → update(data) → unmount）===
    // =========================================================

    /**
     * 视图契约：持有自己的 DOM 节点，接收数据 → 渲染；
     * 用户交互 → 经 callbacks 上报 Application（视图不解释行为含义）；
     * 不知道 Store 与其他 View 的存在。
     */
    class View {
        constructor(root, callbacks = {}) {
            this.root = root;
            this.callbacks = callbacks;
            this.node = null;
        }

        /** 挂载持久节点（幂等） */
        mount() {
            if (this.node) return;
            this.node = this.build();
            this.root.appendChild(this.node);
            this.bind();
        }

        /** 卸载并清理节点（子类可覆写以清自己的附属 DOM） */
        unmount() {
            if (!this.node) return;
            this.node.remove();
            this.node = null;
        }

        /** 子类实现：创建并返回持久 DOM 节点 */
        build() { throw new Error('View 子类必须实现 build()'); }

        /** 子类可选：节点创建后绑定事件委托 */
        bind() {}
    }

    // =========================================================
    // === 视图：Toast（轻提示 + 连选态常驻横幅）===
    // =========================================================

    class ToastView extends View {
        build() {
            this.sticky = null;
            return el('div', { pointerEvents: 'none' });
        }

        /** 置顶：把提示容器挪到工具根末尾（同 z-index 下后挂载者在上，避免被浮层/面板盖住） */
        _raise() { this.root.appendChild(this.node); }

        /** 顶部横幅基底（toast 与常驻条共用） */
        _banner(text, fontSize, padding) {
            const b = el('div', {
                position: 'fixed',
                top: '20px',
                left: '50%',
                transform: 'translateX(-50%)',
                background: 'rgba(33, 37, 41, 0.96)',
                color: '#f8f9fa',
                fontSize,
                padding,
                borderRadius: '10px',
                zIndex: '2147483647',
                fontFamily: "'Segoe UI', system-ui, -apple-system, sans-serif",
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.28)',
                transition: 'opacity 0.4s ease',
                pointerEvents: 'none',
                maxWidth: 'calc(100vw - 32px)',
                textAlign: 'center',
                lineHeight: '1.5'
            }, text);
            b.className = 'dcp-toast-pop';
            return b;
        }

        /** 瞬时 toast：2.5s 淡出、3s 移除 */
        show(text) {
            this._raise();
            const toast = this._banner(text, '13px', '10px 18px');
            this.node.appendChild(toast);
            setTimeout(() => { toast.style.opacity = '0'; }, 2500);
            setTimeout(() => { toast.remove(); }, 3000);
        }

        /** 常驻横幅（连选态提示条）：重复调用只更新文本 */
        showSticky(text) {
            if (!this.sticky) {
                this._raise();
                this.sticky = this._banner('', '12px', '8px 16px');
                this.node.appendChild(this.sticky);
            }
            this.sticky.textContent = text;
        }

        hideSticky() {
            if (this.sticky) {
                this.sticky.remove();
                this.sticky = null;
            }
        }

        unmount() {
            this.sticky = null;
            super.unmount();
        }
    }

    // =========================================================
    // === 视图：Overlay（hover/锁定/tooltip/子级预览）===
    // =========================================================

    /** 光标跟随高亮视图：hover overlay + tooltip + 锁定态 + 子级预览虚线 */
    class OverlayView extends View {
        build() {
            const node = el('div', { pointerEvents: 'none' });
            // 强调色与标尺的水平色一致；hover 蓝色 / 锁定深色 + 外发光，在灰白页面上也能一眼分辨
            this.hoverOverlay = el('div', {
                position: 'absolute',
                border: `2px solid ${ACCENT}`,
                background: 'rgba(13, 110, 253, 0.12)',
                boxShadow: '0 0 0 3px rgba(13, 110, 253, 0.18)',
                pointerEvents: 'none',
                zIndex: '2147483645',
                transition: 'all 0.12s ease-in-out',
                display: 'none'
            });
            this.previewOverlay = el('div', {
                position: 'absolute',
                border: `2px dashed ${ACCENT}`,
                background: 'rgba(13, 110, 253, 0.10)',
                pointerEvents: 'none',
                zIndex: '2147483645',
                display: 'none'
            });
            this.tooltip = el('div', {
                position: 'fixed',
                background: '#212529',
                color: '#f8f9fa',
                fontSize: '12px',
                padding: '6px 10px',
                borderRadius: '6px',
                zIndex: '2147483646',
                pointerEvents: 'none',
                fontFamily: "'Segoe UI', system-ui, -apple-system, sans-serif",
                fontWeight: '500',
                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.15)',
                display: 'none'
            });
            node.append(this.hoverOverlay, this.previewOverlay, this.tooltip);
            return node;
        }

        _place(node, target) {
            const r = target.getBoundingClientRect();
            node.style.top = r.top + window.scrollY + 'px';
            node.style.left = r.left + window.scrollX + 'px';
            node.style.width = Math.max(r.width, 4) + 'px';
            node.style.height = Math.max(r.height, 4) + 'px';
            node.style.display = 'block';
        }

        /** 拾取 hover：overlay 跟随 + tooltip 提示 */
        hover(el) {
            this._place(this.hoverOverlay, el);
            const rect = el.getBoundingClientRect();
            this.tooltip.style.top = Math.max(4, rect.top - 30) + 'px';
            this.tooltip.style.left = rect.left + 'px';
            this.tooltip.style.display = 'block';
            this.tooltip.innerText = `单击评论 · ⇧加入批量 <${el.tagName.toLowerCase()}> · ESC 退出`;
        }

        hideTooltip() { this.tooltip.style.display = 'none'; }

        /** 拾取蓝 ↔ 锁定深（加粗 + 外发光）的视觉切换 */
        setLocked(on) {
            this.hoverOverlay.style.border = on ? '3px solid #212529' : `2px solid ${ACCENT}`;
            this.hoverOverlay.style.background = on ? 'rgba(33, 37, 41, 0.14)' : 'rgba(13, 110, 253, 0.12)';
            this.hoverOverlay.style.boxShadow = on ? '0 0 0 4px rgba(33, 37, 41, 0.22)' : '0 0 0 3px rgba(13, 110, 253, 0.18)';
        }

        /** 锁定指定元素（微调/评论中，深色加粗） */
        lockTo(el) {
            this.setLocked(true);
            this._place(this.hoverOverlay, el);
        }

        /** 子级/兄弟 chip hover 预览（虚线框，区别于已选实线） */
        previewAt(el) { this._place(this.previewOverlay, el); }
        hidePreview() { this.previewOverlay.style.display = 'none'; }
    }

    // =========================================================
    // === 视图：RegionBox（区域持久盒 + 编号角标）===
    // =========================================================

    /** 每个已选区域一个盒，新旧区域同屏显示 */
    class RegionBoxView extends View {
        constructor(root, callbacks) {
            super(root, callbacks);
            this.boxes = new Map(); // uid → 盒
        }

        build() { return el('div', { pointerEvents: 'none' }); }
        unmount() { this.boxes.clear(); super.unmount(); }

        /**
         * update(items)：items = [{ uid, badge, left, top, width, height, active }]
         * 坐标为 document 空间（Application 读阶段已换算）；本视图只写不读。
         */
        update(items) {
            // 清掉已删除/已失效条目的盒子
            const live = new Set(items.map(it => it.uid));
            for (const [uid, box] of this.boxes) {
                if (!live.has(uid)) {
                    box.remove();
                    this.boxes.delete(uid);
                }
            }
            for (const it of items) {
                let box = this.boxes.get(it.uid);
                if (!box) {
                    box = el('div', {
                        position: 'absolute',
                        border: '2px solid #6c757d',
                        background: 'rgba(108, 117, 125, 0.10)',
                        pointerEvents: 'none',
                        zIndex: '2147483644', // 低于 hover/锁定高亮，不遮挡拾取视觉
                        transition: 'all 0.12s ease-in-out'
                    });
                    const badge = el('div', {
                        position: 'absolute',
                        top: '-11px',
                        left: '-2px',
                        background: '#6c757d',
                        color: '#f8f9fa',
                        font: '600 10px/1 Consolas, monospace',
                        padding: '2px 5px',
                        borderRadius: '6px'
                    });
                    box.appendChild(badge);
                    this.root.appendChild(box);
                    this.boxes.set(it.uid, box);
                }
                box.style.top = it.top + 'px';
                box.style.left = it.left + 'px';
                box.style.width = it.width + 'px';
                box.style.height = it.height + 'px';
                box.style.display = 'block';
                box.firstChild.textContent = String(it.badge);
                box.firstChild.style.background = it.active ? '#212529' : '#6c757d';
                box.style.border = it.active ? '3px solid #212529' : '2px solid #6c757d';
                box.style.boxShadow = it.active ? '0 0 0 4px rgba(33, 37, 41, 0.2)' : 'none';
            }
        }
    }

    // =========================================================
    // === 视图：Rulers（相邻区域彩色间距标尺）===
    // =========================================================

    /** 绿=垂直间距，蓝=水平间距；线中点数值标签 */
    class RulersView extends View {
        build() {
            return el('div', {
                position: 'absolute',
                left: '0',
                top: '0',
                pointerEvents: 'none',
                zIndex: '2147483644',
                display: 'none'
            });
        }

        /**
         * update(segments)：segments = [{ left, top, w, h, color, label, vertical }]
         * document 空间坐标，由 Application 经 computeRulerSegments 计算后喂入；本视图只写不读。
         */
        update(segments) {
            this.node.innerHTML = '';
            this.node.style.display = segments.length ? 'block' : 'none';
            for (const s of segments) {
                const line = el('div', {
                    position: 'absolute',
                    left: s.left + 'px',
                    top: s.top + 'px',
                    width: s.w + 'px',
                    height: s.h + 'px',
                    background: s.color
                });
                this.node.appendChild(line);
                const tag = el('div', {
                    position: 'absolute',
                    background: s.color,
                    color: '#ffffff',
                    font: '600 10px/1.4 Consolas, monospace',
                    padding: '1px 5px',
                    borderRadius: '3px',
                    whiteSpace: 'nowrap'
                });
                if (s.vertical) {
                    tag.style.left = (s.left + 6) + 'px';
                    tag.style.top = (s.top + s.h / 2 - 9) + 'px';
                } else {
                    tag.style.left = (s.left + s.w / 2 - 14) + 'px';
                    tag.style.top = (s.top - 20) + 'px';
                }
                tag.textContent = s.label;
                this.node.appendChild(tag);
            }
        }
    }

    // =========================================================
    // === 视图：Dialog（三栏评论浮层）===
    // =========================================================

    /**
     * 持久元素 + 静态骨架（build 建一次）；update(data) 只刷新动态节点，
     * 打字与评价状态不受重绘影响。不读 Store——数据由 Application 喂入，
     * 交互经 callbacks 上报（close/navParent/submit/…，语义由 Application 解释）。
     */
    class DialogView extends View {
        build() {
            this.node = el('div', {
                position: 'fixed',
                width: '640px',
                maxWidth: 'calc(100vw - 16px)',
                maxHeight: '85vh',
                background: THEME.bgSoft,
                border: `1px solid ${THEME.line}`,
                borderRadius: '10px',
                padding: '0',
                flexDirection: 'column',
                zIndex: '2147483647',
                boxShadow: '0 12px 40px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08)',
                fontFamily: "'Segoe UI', system-ui, -apple-system, sans-serif",
                fontSize: '13px',
                color: THEME.ink,
                lineHeight: '1.5',
                userSelect: 'text',
                display: 'none'
            });
            this.node.classList.add('dcp-surface');
            this.node.innerHTML = `
                <div id="dcp-dlg-head" style="flex: none; padding: 12px 16px 10px; border-bottom: 1px solid ${THEME.lineSoft};">
                <div id="dcp-drag-handle" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; cursor: move;" title="按住拖动">
                    <div style="font-weight: 600; font-size: 14px;">评论元素 <span id="dcp-hd-tag" style="color: ${THEME.muted}; font-family: Consolas, monospace; font-size: 12px; font-weight: 400;"></span></div>
                    <button data-act="close" style="border: none; background: transparent; cursor: pointer; font-size: 18px; line-height: 1; color: ${THEME.faint}; padding: 2px 8px; border-radius: 6px;" title="关闭 (ESC)">×</button>
                </div>
                <div id="dcp-crumb" style="display: flex; flex-wrap: wrap; align-items: center; gap: 3px; margin-bottom: 8px; font-size: 11px; font-family: Consolas, monospace;"></div>
                <div style="display: flex; gap: 6px;">
                    <button data-act="navparent" style="flex: 1; padding: 6px 0; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: #ffffff; font-size: 12px; color: ${THEME.ink};" title="父级 (W)">↑ 父级 <span style="color: ${THEME.faint};">W</span></button>
                    <button data-act="chips-child" id="dcp-btn-child" style="flex: 1; padding: 6px 0; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: #ffffff; font-size: 12px; color: ${THEME.ink};" title="子级 (S)">▾ 子级 <span style="color: ${THEME.faint};">S</span></button>
                    <button data-act="navprev" style="flex: 1; padding: 6px 0; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: #ffffff; font-size: 12px; color: ${THEME.ink};" title="上一个兄弟 (A)">◀ 上兄 <span style="color: ${THEME.faint};">A</span></button>
                    <button data-act="navnext" style="flex: 1; padding: 6px 0; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: #ffffff; font-size: 12px; color: ${THEME.ink};" title="下一个兄弟 (D)">下兄 ▶ <span style="color: ${THEME.faint};">D</span></button>
                </div>
                <div id="dcp-chiplabel" style="display: none; font-size: 11px; color: ${THEME.muted}; margin: 8px 0 4px;"></div>
                <div id="dcp-chipbar" style="display: none; flex-wrap: wrap; gap: 4px; max-height: 88px; overflow-y: auto; padding: 4px; background: ${THEME.bgSofter}; border-radius: 6px;"></div>
                </div>
                <div id="dcp-dlg-body" style="flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 10px 16px;">
                <div class="dcp-grid" style="display: grid; grid-template-columns: 132px 1.05fr 1fr; gap: 12px;">
                    <div id="dcp-sidebar" style="min-width: 0; border-right: 1px solid ${THEME.lineSoft}; padding-right: 12px;">
                        <div style="font-size: 11px; color: ${THEME.muted}; font-weight: 600; margin-bottom: 6px;">选中区域 <span id="dcp-region-count">0</span></div>
                        <div id="dcp-region-list" style="max-height: 218px; overflow-y: auto;"></div>
                        <button data-act="addregion" style="width: 100%; margin-top: 6px; padding: 6px 0; border: 1px dashed ${THEME.muted}; border-radius: 6px; cursor: pointer; background: #ffffff; font-size: 11px; color: ${THEME.body};" title="点选页面元素加入批量 (N)">＋ 添加区域</button>
                    </div>
                    <div>
                        <div style="display: flex; gap: 8px; margin-bottom: 8px;">
                            <button data-act="verdict" data-value="like" class="dcp-verdict" style="flex: 1; padding: 8px 0; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: ${THEME.bgSoft}; color: ${THEME.ink}; font-size: 13px;">👍 点赞</button>
                            <button data-act="verdict" data-value="dislike" class="dcp-verdict" style="flex: 1; padding: 8px 0; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: ${THEME.bgSoft}; color: ${THEME.ink}; font-size: 13px;">👎 点踩</button>
                        </div>
                        <div style="display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px;">
                            ${QUICK_TEMPLATES.map(t => `<button data-act="template" data-value="${t}" style="padding: 4px 10px; border: 1px solid ${THEME.line}; border-radius: 12px; cursor: pointer; background: #ffffff; font-size: 12px; color: ${THEME.body};">${t}</button>`).join('')}
                        </div>
                        <textarea id="dcp-comment-input" placeholder="补充评论（可留空）…" style="width: 100%; box-sizing: border-box; height: 96px; padding: 8px 10px; border: 1px solid ${THEME.line}; border-radius: 6px; font-size: 13px; font-family: inherit; resize: vertical; outline: none; background: #ffffff; color: ${THEME.ink};"></textarea>
                        <div id="dcp-hint" style="font-size: 11px; color: #dc3545; margin-top: 4px; display: none;">请先选择评价或填写评论</div>
                    </div>
                    <div style="min-width: 0;">
                        <div style="font-size: 11px; color: ${THEME.muted}; font-weight: 600; margin-bottom: 4px;">CSS 选择器</div>
                        <div id="dcp-css" data-act="copy-css" title="点击复制" style="font-size: 11px; color: ${THEME.body}; font-family: Consolas, monospace; background: ${THEME.bgSofter}; border-radius: 4px; padding: 6px 8px; word-break: break-all; cursor: pointer;"></div>
                        <div style="font-size: 11px; color: ${THEME.muted}; font-weight: 600; margin: 10px 0 4px;">计算样式</div>
                        <div id="dcp-styles" style="max-height: 218px; overflow: auto; font-size: 11px; font-family: Consolas, monospace; color: ${THEME.body}; background: #ffffff; border: 1px solid ${THEME.lineSoft}; border-radius: 4px; padding: 4px 8px;"></div>
                    </div>
                </div>
                </div>
                <div id="dcp-dlg-foot" style="flex: none; padding: 10px 16px 14px; border-top: 1px solid ${THEME.lineSoft};">
                <button data-act="submit" id="dcp-submit-main" class="dcp-dark" style="width: 100%; padding: 10px 0; margin-bottom: 8px; border: 1px solid ${THEME.ink}; border-radius: 8px; cursor: pointer; background: ${THEME.ink}; color: #f8f9fa; font-size: 14px; font-weight: 600;">构建提示词并复制</button>
                <button data-act="submit-single" id="dcp-submit-single" style="display: none; width: 100%; padding: 6px 0; margin-bottom: 8px; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: #ffffff; color: ${THEME.body}; font-size: 12px;">仅复制当前元素的提示词</button>
                <div style="display: flex; gap: 6px;">
                    <button data-act="addlist" style="flex: 1; padding: 8px 0; border: 1px solid ${THEME.ink}; border-radius: 6px; cursor: pointer; background: #ffffff; color: ${THEME.ink}; font-size: 12px; font-weight: 600;" title="关闭浮层，继续选择下一个元素 (N)">✓ 完成，选下一个</button>
                    <button data-act="open-panel" style="flex: 1; padding: 8px 0; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: #ffffff; color: ${THEME.body}; font-size: 12px;">打开评论区</button>
                </div>
                </div>
            `;
            // 委托（挂在持久元素上，innerHTML 更新不影响）；按 data-act 查动作表分发
            const cb = this.callbacks;
            this.node.addEventListener('click', (ev) => {
                const btn = ev.target.closest('[data-act]');
                if (!btn) return;
                const act = btn.dataset.act;
                if (act === 'template') {
                    // 快捷模板是纯视图文本操作（追加到自己的 textarea），同步经 comment 回调上报
                    const input = this.node.querySelector('#dcp-comment-input');
                    if (!input) return;
                    input.value = input.value ? `${input.value}；${btn.dataset.value}` : btn.dataset.value;
                    input.focus();
                    cb.comment(null, ev);
                    return;
                }
                const fn = cb[act];
                if (fn) fn(btn, ev);
            });
            this.node.addEventListener('keydown', (ev) => ev.stopPropagation()); // 不影响 document 捕获阶段处理
            this.node.addEventListener('input', (ev) => {
                if (ev.target.id === 'dcp-comment-input') this.callbacks.comment(null, ev);
            });
            this.node.addEventListener('mouseover', (ev) => {
                const btn = ev.target.closest('[data-act="chip"]');
                if (btn) this.callbacks.chipHover(btn, ev);
            });
            this.node.addEventListener('mouseout', (ev) => {
                if (ev.target.closest('[data-act="chip"]')) this.callbacks.chipOut();
            });
            this.node.addEventListener('mousedown', (ev) => {
                const handle = ev.target.closest('#dcp-drag-handle');
                if (handle) drag(this.node, ev, handle);
            });
            return this.node;
        }

        get visible() { return this.node.style.display !== 'none'; }
        commentValue() { return (this.node.querySelector('#dcp-comment-input')?.value || '').trim(); }
        setComment(value) { const ta = this.node.querySelector('#dcp-comment-input'); if (ta) ta.value = value; }

        /** 打开浮层：显示 → 刷新动态节点 → 预填评价/评论 → 视口内定位 → 聚焦输入框 */
        openAt(x, y, { comment, verdict, data }) {
            this.node.style.display = 'flex';
            this.update(data);
            this.paintVerdict(verdict || '');
            this.setComment(comment || '');
            const dw = this.node.offsetWidth, dh = this.node.offsetHeight;
            this.node.style.left = Math.max(8, Math.min(x + 12, window.innerWidth - dw - 8)) + 'px';
            this.node.style.top = Math.max(8, Math.min(y + 12, window.innerHeight - dh - 8)) + 'px';
            setTimeout(() => this.node.querySelector('#dcp-comment-input')?.focus(), 50);
        }

        /** 恢复显示（连选 Esc 返回：不重渲染，保留编辑现场） */
        show() { this.node.style.display = 'flex'; }
        hide() { this.node.style.display = 'none'; }

        /**
         * 刷新动态节点（tag / 面包屑 / css / 子级计数 / 样式 / 主按钮文案 / 侧栏）。
         * data = {
         *   tag, cssText,
         *   crumbs: [{ idx, label, current, sibText } | { fold: true, title }],
         *   childCount, styles,
         *   sidebar: { count, items: [{ uid, idx, label, active, stale, dist, badge, comment1st }] },
         *   storeSize
         * }
         * 不触碰评论输入框与评价按钮（微调刷新保留编辑现场）。
         */
        update(data) {
            const tagEl = this.node.querySelector('#dcp-hd-tag');
            if (tagEl) tagEl.textContent = `<${truncate(data.tag, 40)}>`;
            const cssEl = this.node.querySelector('#dcp-css');
            if (cssEl) cssEl.textContent = truncate(data.cssText, 60);

            const crumbBox = this.node.querySelector('#dcp-crumb');
            if (crumbBox) {
                crumbBox.innerHTML = data.crumbs.map((c, pos) => {
                    const sep = pos < data.crumbs.length - 1 ? `<span style="color: ${THEME.faint};">▸</span>` : '';
                    if (c.fold) {
                        return `<span style="color: ${THEME.faint}; padding: 0 4px;" title="${escapeHtml(c.title)}">…</span>${sep}`;
                    }
                    const style = c.current
                        ? `border: 1px solid transparent; background: transparent; padding: 1px 6px; cursor: default; font-size: 11px; font-family: Consolas, monospace; color: ${THEME.ink}; font-weight: 600; border-radius: 4px;`
                        : `border: 1px solid ${THEME.lineSoft}; background: #ffffff; padding: 1px 6px; cursor: pointer; font-size: 11px; font-family: Consolas, monospace; color: ${THEME.body}; border-radius: 4px;`;
                    return `<button data-act="crumb" data-idx="${c.idx}" ${c.current ? 'disabled' : ''} style="${style}" title="跳转到该祖先">${escapeHtml(truncate(c.label, 22))}${c.current ? ` <span style="color: ${THEME.muted}; font-weight: 400;">${c.sibText}</span>` : ''}</button>${sep}`;
                }).join('');
            }

            const childBtn = this.node.querySelector('#dcp-btn-child');
            if (childBtn) childBtn.innerHTML = `▾ 子级${data.childCount ? ' ' + data.childCount : ''} <span style="color: ${THEME.faint};">S</span>`;

            this.renderStyles(data.styles);

            const submitMain = this.node.querySelector('#dcp-submit-main');
            const submitSingle = this.node.querySelector('#dcp-submit-single');
            if (submitMain && submitSingle) {
                if (data.storeSize >= 2) {
                    submitMain.textContent = `构建批量提示词并复制（${data.storeSize} 个元素）`;
                    submitSingle.style.display = 'block';
                } else {
                    submitMain.textContent = '构建提示词并复制';
                    submitSingle.style.display = 'none';
                }
            }

            this.renderSidebar(data.sidebar);
        }

        /** 计算样式区：分组可折叠（details）+ 颜色色块 + 单条点击复制 */
        renderStyles(styles) {
            const box = this.node.querySelector('#dcp-styles');
            if (!box) return;
            const groups = Object.entries(styles || {});
            if (!groups.length) {
                box.textContent = '—';
                return;
            }
            box.innerHTML = groups.map(([group, props]) => `
                <details open>
                    <summary style="font-size: 11px; font-weight: 600; color: ${THEME.muted}; cursor: pointer; padding: 2px 0;">${escapeHtml(group)}</summary>
                    ${Object.entries(props).map(([k, v]) => this._styleRow(k, v)).join('')}
                </details>`).join('');
        }

        _styleRow(k, v) {
            // 无色块的行也占 10px 占位，保证属性名与值两列对齐
            const swatch = COLOR_KEYS.has(k) && CSS_COLOR_RE.test(v)
                ? `<span style="flex: none; width: 10px; height: 10px; border-radius: 2px; border: 1px solid ${THEME.line}; background: ${escapeHtml(v)};"></span>`
                : '<span style="flex: none; width: 10px;"></span>';
            return `<div data-act="copy-style" data-k="${escapeHtml(k)}" data-v="${escapeHtml(v)}" title="点击复制 ${escapeHtml(k)}: ${escapeHtml(v)}" style="display: flex; align-items: baseline; gap: 4px; padding: 1px 4px; border-radius: 3px; cursor: pointer;">
                ${swatch}<span style="flex: none; width: 100px; color: ${THEME.muted};">${escapeHtml(k)}</span><span style="word-break: break-all;">${escapeHtml(v)}</span>
            </div>`;
        }

        /** 评价按钮视觉态（打开预填 / 切换时复用） */
        paintVerdict(verdict) {
            this.node.querySelectorAll('[data-act="verdict"]').forEach(b => {
                const active = b.dataset.value === verdict;
                b.classList.toggle('dcp-active', active);
                b.style.background = active ? THEME.ink : THEME.bgSoft;
                b.style.borderColor = active ? THEME.ink : THEME.line;
                b.style.color = active ? '#f8f9fa' : THEME.ink;
            });
        }

        /** 侧栏列表：items = [{ uid, idx, label, active, stale, dist, badge, comment1st }] */
        renderSidebar(sidebar) {
            const listEl = this.node.querySelector('#dcp-region-list');
            if (!listEl) return;
            const countEl = this.node.querySelector('#dcp-region-count');
            if (countEl) countEl.textContent = String(sidebar.count);
            if (!sidebar.items.length) {
                listEl.innerHTML = `<div style="font-size: 10px; color: ${THEME.faint}; padding: 4px 2px; line-height: 1.5;">暂无区域 · 按 N 或 ⇧单击添加</div>`;
                return;
            }
            const frag = sidebar.items.map((it) => `
                <div data-act="region" data-uid="${it.uid}" style="display: flex; align-items: flex-start; gap: 4px; border: 1px solid ${it.active ? THEME.ink : THEME.lineSoft}; background: ${it.active ? THEME.bgSofter : '#ffffff'}; border-radius: 6px; padding: 4px 4px 4px 6px; margin-bottom: 4px; cursor: ${it.stale ? 'default' : 'pointer'}; ${it.stale ? 'opacity: 0.55;' : ''}" title="切回该区域">
                    <div style="flex: 1; min-width: 0;">
                        <div style="font-size: 11px; ${it.active ? 'font-weight: 600;' : ''} color: ${THEME.ink}; font-family: Consolas, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${it.idx}. ${escapeHtml(truncate(it.label, 16))}${it.badge ? ` ${it.badge}` : ''}${it.stale ? '（失效）' : ''}</div>
                        ${it.comment1st ? `<div style="font-size: 10px; color: ${THEME.body}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(truncate(it.comment1st, 18))}</div>` : ''}
                        ${it.dist ? `<div style="font-size: 10px; color: ${THEME.muted}; font-family: Consolas, monospace; white-space: nowrap;">${it.dist}</div>` : ''}
                    </div>
                    <button data-act="region-del" data-uid="${it.uid}" style="border: none; background: transparent; color: ${THEME.faint}; cursor: pointer; font-size: 11px; padding: 1px 2px; line-height: 1;" title="移除该区域">✕</button>
                </div>`).join('');
            listEl.innerHTML = frag;
        }

        /** 子级/兄弟 chip 条展开（chips = [{ label, hidden }]；hover 页面预览由回调上报） */
        showChips(mode, chips) {
            const bar = this.node.querySelector('#dcp-chipbar');
            if (!bar) return;
            bar.innerHTML = chips.map((c, i) => `
                <button data-act="chip" data-idx="${i}" style="padding: 3px 8px; border: 1px solid ${THEME.line}; border-radius: 10px; cursor: pointer; background: #ffffff; font-size: 11px; color: ${c.hidden ? THEME.faint : THEME.body}; font-family: Consolas, monospace; white-space: nowrap;${c.hidden ? ' text-decoration: line-through;' : ''}">${escapeHtml(truncate(c.label, 18))}</button>`).join('');
            bar.style.display = 'flex';
            const label = mode === 'child' ? `子级（${chips.length}）` : `兄弟（${chips.length}）`;
            bar.previousElementSibling.textContent = label;
            bar.previousElementSibling.style.display = 'block';
        }

        hideChips() {
            const bar = this.node.querySelector('#dcp-chipbar');
            if (bar) {
                bar.innerHTML = '';
                bar.style.display = 'none';
                bar.previousElementSibling.style.display = 'none';
            }
        }

        setHint(visible) {
            const hint = this.node.querySelector('#dcp-hint');
            if (hint) hint.style.display = visible ? 'block' : 'none';
        }
    }

    // =========================================================
    // === 视图：Dock（批量入口圆片）===
    // =========================================================

    /** 右下角圆片，≥1 条才出现（无常驻面板哲学的延续）；可拖动并按站点记住位置 */
    class DockView extends View {
        build() {
            this.node = el('button', {
                id: 'dcp-dock',
                position: 'fixed',
                right: '20px',
                bottom: '20px',
                padding: '10px 16px',
                border: `1px solid ${THEME.ink}`,
                borderRadius: '20px',
                cursor: 'grab',
                background: THEME.ink,
                color: '#f8f9fa',
                fontSize: '13px',
                fontWeight: '500',
                zIndex: '2147483647',
                fontFamily: "'Segoe UI', system-ui, -apple-system, sans-serif",
                boxShadow: '0 4px 16px rgba(0, 0, 0, 0.2)',
                display: 'none'
            }, '批量 · 0');
            this.node.title = '点击展开/收起 · 拖动调整位置';
            this._suppressClick = false;
            this.node.addEventListener('click', () => {
                if (this._suppressClick) { this._suppressClick = false; return; }
                this.callbacks.toggle();
            });
            this._bindDrag();
            this._restorePos();
            return this.node;
        }

        /** 拖动改位置：位移 <4px 视为点击（展开/收起面板），拖完记住位置 */
        _bindDrag() {
            let startX = 0, startY = 0, offX = 0, offY = 0, moved = false;
            const onMove = (ev) => {
                if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
                moved = true;
                this.node.style.cursor = 'grabbing';
                this.node.style.left = clamp(ev.clientX - offX, 4, window.innerWidth - 80) + 'px';
                this.node.style.top = clamp(ev.clientY - offY, 4, window.innerHeight - 40) + 'px';
            };
            const onUp = () => {
                document.removeEventListener('mousemove', onMove, true);
                document.removeEventListener('mouseup', onUp, true);
                this.node.style.cursor = 'grab';
                if (!moved) return;
                this._suppressClick = true; // 拖完那一下 click 不触发展开
                setTimeout(() => { this._suppressClick = false; }, 0); // click 紧随 mouseup 同步派发，之后清标志
                this._savePos();
            };
            this.node.addEventListener('mousedown', (e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                const r = this.node.getBoundingClientRect();
                startX = e.clientX; startY = e.clientY;
                offX = e.clientX - r.left; offY = e.clientY - r.top;
                moved = false;
                this.node.style.right = 'auto';
                this.node.style.bottom = 'auto';
                this.node.style.left = r.left + 'px';
                this.node.style.top = r.top + 'px';
                document.addEventListener('mousemove', onMove, true);
                document.addEventListener('mouseup', onUp, true);
            });
        }

        _savePos() {
            try {
                localStorage.setItem(DOCK_POS_KEY, JSON.stringify({
                    left: parseFloat(this.node.style.left),
                    top: parseFloat(this.node.style.top)
                }));
            } catch (err) { /* 存储被禁用时仅本次会话生效 */ }
        }

        _restorePos() {
            try {
                const raw = localStorage.getItem(DOCK_POS_KEY);
                if (!raw) return;
                const pos = JSON.parse(raw);
                if (!pos || !Number.isFinite(pos.left) || !Number.isFinite(pos.top)) return;
                this.node.style.right = 'auto';
                this.node.style.bottom = 'auto';
                this.node.style.left = clamp(pos.left, 4, window.innerWidth - 80) + 'px';
                this.node.style.top = clamp(pos.top, 4, window.innerHeight - 40) + 'px';
            } catch (err) { /* 读不到就用默认右下角 */ }
        }

        update({ n, panelOpen }) {
            this.node.style.display = n > 0 ? 'block' : 'none';
            this.node.textContent = panelOpen ? '收起 ▾' : `批量 · ${n}`;
        }
    }

    // =========================================================
    // === 视图：Panel（批量面板）===
    // =========================================================

    /**
     * 420px，右下角，可折叠回 dock。行列表 + 行间自动距离条 + 间距详情点选
     * + 内联编辑 + 聚合提交。持久元素（拖动位置跨渲染保持）。
     * 不读 Store——rows 含行间距离条与内联编辑表单的完整视图数据（Application 喂入）。
     */
    class PanelView extends View {
        build() {
            this.node = el('div', {
                position: 'fixed',
                right: '20px',
                bottom: '64px',
                width: '420px',
                maxWidth: 'calc(100vw - 32px)',
                maxHeight: '70vh',
                overflowY: 'auto',
                background: THEME.bgSoft,
                border: `1px solid ${THEME.line}`,
                borderRadius: '10px',
                padding: '12px',
                zIndex: '2147483647',
                boxShadow: '0 12px 40px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08)',
                fontFamily: "'Segoe UI', system-ui, -apple-system, sans-serif",
                fontSize: '13px',
                color: THEME.ink,
                lineHeight: '1.5',
                userSelect: 'text'
            });
            this.node.classList.add('dcp-surface');
            const cb = this.callbacks;
            this.node.addEventListener('click', (ev) => {
                const btn = ev.target.closest('[data-act]');
                if (!btn) return;
                const act = btn.dataset.act;
                if (act === 'row') {
                    // 间距点选模式：仅行空白区点击选中（按钮/输入框不拦截）
                    if (ev.target.closest('button, textarea, input')) return;
                    const rowFn = cb.row;
                    if (rowFn) rowFn(btn, ev);
                    return;
                }
                if (act === 'etemplate') {
                    // 快捷模板是纯视图文本操作；保存（esave）时由 Application 读走
                    const ta = this.node.querySelector(`textarea[data-ecid="${btn.dataset.uid}"]`);
                    if (ta) ta.value = ta.value ? `${ta.value}；${btn.dataset.value}` : btn.dataset.value;
                    return;
                }
                const fn = cb[act];
                if (fn) fn(btn, ev);
            });
            // 标题栏拖动（innerHTML 重建不影响：面板元素本身持久）
            this.node.addEventListener('mousedown', (ev) => {
                const head = ev.target.closest('#dcp-panel-head');
                if (head) drag(this.node, ev, head);
            });
            return this.node;
        }

        /** 贴着 dock 展开：dock 在下半屏则面板在其上方，否则在下方；视口内钳位 */
        placeNear(dock) {
            if (!dock) return;
            const d = dock.getBoundingClientRect();
            const w = this.node.offsetWidth;
            const h = this.node.offsetHeight;
            if (!w || !h) return; // 面板未显示
            this.node.style.right = 'auto';
            this.node.style.bottom = 'auto';
            this.node.style.left = clamp(d.right - w, 8, window.innerWidth - w - 8) + 'px';
            const above = d.top > window.innerHeight / 2;
            this.node.style.top = clamp(above ? d.top - h - 8 : d.bottom + 8, 8, Math.max(8, window.innerHeight - h - 8)) + 'px';
        }

        /**
         * update(data) = {
         *   n,
         *   rows: [{ divider: '┄ 元素1 → 元素2：…' } | { row: {
         *     uid, idx, tag, badge, stale, selected, editing, comment1st,
         *     edit: { verdict, comment, templates } | null } }],
         *   pairMode, pairSelCount, spacingText, estText
         * }
         */
        update(data) {
            const head = `
                <div id="dcp-panel-head" style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; cursor: move;" title="按住拖动">
                    <div style="font-weight: 600; font-size: 14px;">批量评论 · ${data.n} 个元素</div>
                    <button data-act="panel-close" style="border: none; background: transparent; cursor: pointer; font-size: 16px; line-height: 1; color: ${THEME.muted}; padding: 2px 8px; border-radius: 6px;" title="收起">—</button>
                </div>`;

            if (data.n === 0) {
                this.node.innerHTML = head + `<div style="color: ${THEME.muted}; font-size: 12px; padding: 16px 4px; text-align: center;">列表为空 · ⇧单击元素快速加入</div>`;
                return;
            }

            const toolbar = data.n >= 2 ? `
                <div style="display: flex; gap: 6px; margin-bottom: 8px; align-items: center;">
                    <button data-act="pairmode" style="padding: 5px 10px; border: 1px solid ${data.pairMode ? THEME.ink : THEME.line}; border-radius: 6px; cursor: pointer; background: ${data.pairMode ? THEME.ink : '#ffffff'}; color: ${data.pairMode ? '#f8f9fa' : THEME.ink}; font-size: 12px;">间距详情</button>
                    ${data.pairMode ? `<span style="font-size: 11px; color: ${THEME.muted};">点选两行 · 已选 ${data.pairSelCount}/2</span>` : ''}
                </div>` : '';

            const fragments = [];
            for (const item of data.rows) {
                if (item.divider) {
                    fragments.push(`<div style="font-size: 10px; color: ${THEME.muted}; font-family: Consolas, monospace; padding: 0 4px 4px; text-align: center;">${escapeHtml(item.divider)}</div>`);
                    continue;
                }
                const row = item.row;
                const rowStyle = `display: flex; align-items: flex-start; gap: 6px; padding: 8px; border: 1px solid ${row.selected ? THEME.ink : THEME.lineSoft}; border-radius: 6px; margin-bottom: 6px; background: ${row.selected ? THEME.bgSofter : '#ffffff'}; cursor: ${data.pairMode ? 'pointer' : 'default'}; ${row.stale ? 'opacity: 0.55;' : ''}`;
                fragments.push(`
                    <div data-act="${data.pairMode ? 'row' : ''}" data-uid="${row.uid}" style="${rowStyle}">
                        <div style="flex: 1; min-width: 0;">
                            <div style="font-size: 12px;">
                                <span style="font-weight: 600;">${row.idx}.</span>
                                <span style="font-family: Consolas, monospace; color: ${THEME.body};">${escapeHtml(truncate(row.tag, 30))}</span>
                                <span style="color: ${THEME.muted};"> ${row.badge}</span>
                                ${row.stale ? '<span style="color: #dc3545; font-size: 11px;">（已失效）</span>' : ''}
                            </div>
                            <div style="font-size: 12px; color: ${THEME.body}; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(row.comment1st) || `<span style="color: ${THEME.faint};">（未写评语）</span>`}</div>
                            <div class="dcp-row-actions${row.editing ? ' dcp-on' : ''}" style="display: flex; gap: 2px; margin-top: 4px;">
                                <button data-act="edit" data-uid="${row.uid}" style="width: 24px; height: 22px; padding: 0; border: 1px solid transparent; border-radius: 4px; cursor: pointer; background: transparent; font-size: 12px; line-height: 1; color: ${row.editing ? THEME.ink : THEME.body};" title="${row.editing ? '收起' : '编辑'}">${row.editing ? '▴' : '✎'}</button>
                                <button data-act="locate" data-uid="${row.uid}" style="width: 24px; height: 22px; padding: 0; border: 1px solid transparent; border-radius: 4px; cursor: pointer; background: transparent; font-size: 13px; line-height: 1; color: ${THEME.body};" title="定位">⌖</button>
                                <button data-act="del" data-uid="${row.uid}" style="width: 24px; height: 22px; padding: 0; border: 1px solid transparent; border-radius: 4px; cursor: pointer; background: transparent; font-size: 11px; line-height: 1; color: ${THEME.faint};" title="删除">✕</button>
                            </div>
                            ${row.edit ? this._renderEditForm(row.uid, row.edit) : ''}
                        </div>
                    </div>`);
            }
            const rows = fragments.join('');

            let spacingHtml = '';
            if (data.spacingText) {
                spacingHtml = `
                    <div style="border: 1px solid ${THEME.lineSoft}; border-radius: 6px; background: ${THEME.bgSofter}; padding: 8px; margin-bottom: 8px; font-size: 11px; font-family: Consolas, monospace; color: ${THEME.body}; white-space: pre-wrap;">${escapeHtml(data.spacingText)}
                        <div style="margin-top: 4px; text-align: right;"><button data-act="clear-spacing" style="border: none; background: transparent; cursor: pointer; font-size: 11px; color: ${THEME.muted}; text-decoration: underline;">清除间距</button></div>
                    </div>`;
            }

            const footer = `
                <div style="font-size: 11px; color: ${THEME.muted}; margin: 6px 0 8px;">预计 ~${data.estText} 字符</div>
                <button data-act="batch-submit" class="dcp-dark" style="width: 100%; padding: 10px 0; margin-bottom: 6px; border: 1px solid ${THEME.ink}; border-radius: 8px; cursor: pointer; background: ${THEME.ink}; color: #f8f9fa; font-size: 14px; font-weight: 600;">构建提示词并复制（${data.n} 个元素）</button>
                <button data-act="batch-clear" style="width: 100%; padding: 7px 0; border: 1px solid ${THEME.line}; border-radius: 6px; cursor: pointer; background: #ffffff; color: ${THEME.body}; font-size: 12px;">清空批量</button>`;

            this.node.innerHTML = head + toolbar + rows + spacingHtml + footer;
        }

        _renderEditForm(uid, edit) {
            return `
                <div style="margin-top: 6px; padding-top: 6px; border-top: 1px dashed ${THEME.line};">
                    <div style="display: flex; gap: 6px; margin-bottom: 6px;">
                        <button data-act="everdict" data-uid="${uid}" data-value="like" class="dcp-verdict${edit.verdict === 'like' ? ' dcp-active' : ''}" style="flex: 1; padding: 5px 0; border: 1px solid ${edit.verdict === 'like' ? THEME.ink : THEME.line}; border-radius: 6px; cursor: pointer; background: ${edit.verdict === 'like' ? THEME.ink : THEME.bgSoft}; color: ${edit.verdict === 'like' ? '#f8f9fa' : THEME.ink}; font-size: 12px;">点赞</button>
                        <button data-act="everdict" data-uid="${uid}" data-value="dislike" class="dcp-verdict${edit.verdict === 'dislike' ? ' dcp-active' : ''}" style="flex: 1; padding: 5px 0; border: 1px solid ${edit.verdict === 'dislike' ? THEME.ink : THEME.line}; border-radius: 6px; cursor: pointer; background: ${edit.verdict === 'dislike' ? THEME.ink : THEME.bgSoft}; color: ${edit.verdict === 'dislike' ? '#f8f9fa' : THEME.ink}; font-size: 12px;">点踩</button>
                    </div>
                    <div style="display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 6px;">
                        ${QUICK_TEMPLATES.map(t => `<button data-act="etemplate" data-uid="${uid}" data-value="${t}" style="padding: 3px 8px; border: 1px solid ${THEME.line}; border-radius: 10px; cursor: pointer; background: #ffffff; font-size: 11px; color: ${THEME.body};">${t}</button>`).join('')}
                    </div>
                    <textarea data-ecid="${uid}" placeholder="该元素的评论…" style="width: 100%; box-sizing: border-box; height: 52px; padding: 6px 8px; border: 1px solid ${THEME.line}; border-radius: 6px; font-size: 12px; font-family: inherit; resize: vertical; outline: none; margin-bottom: 6px; background: #ffffff; color: ${THEME.ink};">${escapeHtml(edit.comment)}</textarea>
                    <button data-act="esave" data-uid="${uid}" class="dcp-dark" style="width: 100%; padding: 6px 0; border: 1px solid ${THEME.ink}; border-radius: 6px; cursor: pointer; background: ${THEME.ink}; color: #f8f9fa; font-size: 12px;">保存</button>
                </div>`;
        }
    }

    // =========================================================
    // === 动作表与视图数据构建（表驱动 + 纯函数）===
    // =========================================================

    /**
     * 浮层动作表：data-act 名 → 意图处理器。
     * 视图只按名字查表分发，新增交互 = 加一行，视图不再改。
     */
    function dialogActionTable(app) {
        return {
            'close': () => app.closeDialog(),
            'crumb': (btn) => app.jumpToCrumb(Number(btn.dataset.idx)),
            'navparent': () => app.navParent(),
            'chips-child': () => app.toggleChips(),
            'navprev': () => app.navSibling(-1),
            'navnext': () => app.navSibling(1),
            'chip': (btn) => app.selectFromChip(Number(btn.dataset.idx)),
            'verdict': (btn) => app.setVerdict(btn.dataset.value),
            'copy-css': () => app.copyCss(),
            'copy-style': (btn) => app.copyStyleProp(btn.dataset.k, btn.dataset.v),
            'submit': (btn) => app.submit(btn),
            'submit-single': (btn) => app.submitSingle(btn),
            'addlist': () => app.finishRegion(),
            'open-panel': () => app.openCommentPanel(),
            'region': (btn) => app.switchToEntry(Number(btn.dataset.uid)),
            'region-del': (btn) => app.removeEntry(Number(btn.dataset.uid)),
            'addregion': () => app.startAddRegion(),
            // 非 data-act 事件（input / chip hover）
            'comment': (btn, ev) => app.onComment(ev.target.value),
            'chipHover': (btn) => app.previewChip(Number(btn.dataset.idx)),
            'chipOut': () => app.views.overlay.hidePreview(),
        };
    }

    /** 批量面板动作表：data-act 名 → 意图处理器 */
    function panelActionTable(app) {
        return {
            'panel-close': () => app.closePanel(),
            'pairmode': () => app.togglePairMode(),
            'clear-spacing': () => app.clearSpacing(),
            'edit': (btn) => app.toggleEdit(Number(btn.dataset.uid)),
            'locate': (btn) => app.locateEntry(Number(btn.dataset.uid)),
            'del': (btn) => app.removeEntry(Number(btn.dataset.uid)),
            'everdict': (btn) => app.setEntryVerdict(Number(btn.dataset.uid), btn.dataset.value),
            'esave': (btn) => app.saveEntryComment(Number(btn.dataset.uid)),
            'row': (btn) => app.selectPair(Number(btn.dataset.uid)),
            'batch-submit': (btn) => app.submitBatch(btn),
            'batch-clear': () => app.clearBatch(),
        };
    }

    /**
     * 浮层视图数据（纯函数）：快照 + 面包屑链 + 条目 → 视图数据。
     * 视图只渲染，不解释业务含义。
     */
    function buildDialogData({ snapshot, crumbChain, entries, selEl }) {
        const n = crumbChain.length;
        const MAX_CRUMBS = 6;
        let idxs = crumbChain.map((_, i) => i);
        if (n > MAX_CRUMBS) idxs = [0, 1, -1, n - 2, n - 1]; // -1 代表折叠符
        const crumbs = idxs.map((i) => {
            if (i === -1) {
                return { fold: true, title: crumbChain.slice(2, n - 2).map(el => snap.shortTag(el)).join(' ▸ ') };
            }
            const el = crumbChain[i];
            const current = i === n - 1;
            const sibTotal = el.parentElement ? el.parentElement.children.length : 1;
            const sibIdx = el.parentElement ? Array.from(el.parentElement.children).indexOf(el) + 1 : 1;
            return { idx: i, label: snap.shortTag(el), current, sibText: `(${sibIdx}/${sibTotal})` };
        });
        return {
            tag: snapshot.tag,
            cssText: snapshot.selectors.css,
            crumbs,
            childCount: selEl.children.length,
            styles: snapshot.styles,
            sidebar: buildSidebarData(entries, selEl),
            storeSize: entries.length
        };
    }

    /** 侧栏视图数据（纯函数）：条目 → 区域列表 + 相邻距离 */
    function buildSidebarData(entries, selEl) {
        return {
            count: entries.length,
            items: entries.map((entry, i) => ({
                uid: entry.uid,
                idx: i + 1,
                label: (entry.el && entry.el.id) ? ('#' + entry.el.id) : entry.snapshot.tag,
                active: entry.el === selEl,
                stale: !entry.el || !entry.el.isConnected,
                dist: i > 0 ? compactGap(entries[i - 1], entry) : '',
                badge: entry.verdict === 'like' ? '👍' : entry.verdict === 'dislike' ? '👎' : '',
                comment1st: (entry.comment || '').split('\n')[0]
            }))
        };
    }

    /** 批量面板视图数据（纯函数）：条目 → 行（含行间距离条与内联编辑表单数据） */
    function buildPanelData({ entries, pairSel, pairMode, editingUid, spacingNotes, templates }) {
        const rows = [];
        entries.forEach((entry, i) => {
            if (i > 0) {
                const divider = dividerLabel(entries[i - 1], entry, i + 1);
                if (divider) rows.push({ divider });
            }
            const editing = editingUid === entry.uid;
            rows.push({
                row: {
                    uid: entry.uid,
                    idx: i + 1,
                    tag: entry.snapshot.tag,
                    badge: entry.verdict === 'like' ? '👍' : entry.verdict === 'dislike' ? '👎' : '—',
                    stale: !entry.el || !entry.el.isConnected,
                    selected: pairSel.includes(entry.uid),
                    editing,
                    comment1st: (entry.comment || '').split('\n')[0],
                    edit: editing ? { verdict: entry.verdict, comment: entry.comment, templates } : null
                }
            });
        });
        const est = entries.length ? buildBatchPrompt(entries, spacingNotes).length : 0;
        return {
            n: entries.length,
            rows,
            pairMode,
            pairSelCount: pairSel.length,
            spacingText: spacingNotes.size ? Array.from(spacingNotes.values()).join('\n') : '',
            estText: est > 1000 ? `${(est / 1000).toFixed(1)}k` : `${est}`
        };
    }

    // =========================================================
    // === 1. Application 编排者（唯一入口，协调所有角色）===
    // =========================================================

    /**
     * new 出所有对象并持有引用（Picker / BatchStore / 各 View / 网关）；
     * 协调生命周期与三态模式（picking 拾取 / dialog 评论 / adding 连选）；
     * 把 Store 数据整理成视图数据喂给 View，解释 View/Picker 上报的含义。
     * 不做业务计算（计算在 Snapshot/prompt 纯函数层）；它知道所有人，其他人不互相知道。
     */
    window.DomCommentPicker = class DomCommentPicker {
        constructor() {
            // 工具 UI 唯一根容器（Application 持有的唯一 DOM；拾取排除一律容器级判断）
            this.root = el('div');
            this.root.id = '__dcp-proto-root';
            this.root.dataset.dcpUi = '1';
            document.body.appendChild(this.root);

            // UI 样式表（hover/焦点/滚动条/动效）
            const styleNode = el('style');
            styleNode.id = '__dcp-proto-style';
            styleNode.textContent = UI_CSS;
            this.root.appendChild(styleNode);

            // 4. BatchStore 聚合根：订阅 → 统一刷新视图
            this.store = new BatchStore();
            this.store.subscribe(() => this._refresh());

            // 5. Views（互相不可见；数据由这里喂，回调上报到这里）
            this.views = {
                overlay: this._mount(OverlayView),
                regionBoxes: this._mount(RegionBoxView),
                rulers: this._mount(RulersView),
                dialog: this._mount(DialogView, dialogActionTable(this)),
                dock: this._mount(DockView, { toggle: () => this.togglePanel() }),
                toast: this._mount(ToastView), // 最后挂载：同 z-index 下盖在浮层/圆片之上
                panel: null // 批量面板按需挂载
            };

            // 2. Picker 拾取器（含义由本层按模式解释）
            this.picker = new Picker({
                isOwnDom: (el) => this._isToolEl(el),
                onHover: (el) => this.views.overlay.hover(el),
                onPick: (el, e) => this._onPick(el, e),
            });

            // 会话编排状态（视图之外的临时量；业务数据一律在 store）
            this.mode = null; // picking | dialog | adding
            this.selEl = null;
            this.selSnapshot = null;
            this.verdict = '';
            this.chipMode = null;
            this.chipTargets = [];
            this.crumbChain = [];
            this.autoAddedUid = null;
            this.spacingNotes = new Map();
            this.pairSel = [];
            this.pairMode = false;
            this.editingUid = null;
            this.coached = false;

            // 全局按键路由（mousemove/click 由 Picker 自管）
            this._onKeydown = (e) => this._routeKey(e);
            document.addEventListener('keydown', this._onKeydown, true);
            this._onResize = () => this._syncVisuals();
            window.addEventListener('resize', this._onResize);

            this._setMode('picking');
            console.log('[DomCommentPicker] 已启动：单击评论 · ⇧单击加入批量 · ESC 退出');
            this.views.toast.show('DOM 评论拾取已启动 · 单击评论 · ⇧加入批量 · ESC 退出');

            // 注册到统一停止协议（popup 函数执行页可远程开关）
            window.__funcScriptRegistry = window.__funcScriptRegistry || {};
            window.__funcScriptRegistry['元素dom/dom_comment_picker.js'] = () => this.cleanup();
            window.__domCommentPickerInstance = this;
        }

        _mount(ViewCls, callbacks) {
            const view = new ViewCls(this.root, callbacks);
            view.mount();
            return view;
        }

        // ===== 模式生命周期（启动/暂停/切换）=====

        _setMode(mode, { restore } = {}) {
            if (this.mode === 'dialog') this.views.overlay.hidePreview();
            if (this.mode === 'adding') this.views.toast.hideSticky();
            this.mode = mode;
            if (mode === 'picking') {
                this.picker.start();
                this.views.overlay.setLocked(false);
            } else if (mode === 'dialog') {
                this.picker.stop();
                if (restore) this.views.dialog.show();
            } else if (mode === 'adding') {
                this.picker.start();
                this.views.dialog.hide();
                this.views.toast.showSticky(`单击加入新区域（已选 ${this.store.size}）· ESC 返回`);
            }
        }

        /** 拾取/连选命中元素——含义由模式解释 */
        _onPick(el, e) {
            if (this.mode === 'adding') {
                this.store.add(el, snap.take(el), '', '');
                this.openDialog(el, e.clientX, e.clientY);
                return;
            }
            if (e.shiftKey) { this.quickAdd(el); return; }
            this.openDialog(el, e.clientX, e.clientY);
        }

        /** 全局按键按模式路由（Esc 四段链由各模式独占分支） */
        _routeKey(e) {
            if (this.mode === 'dialog') { this._keyDialog(e); return; }
            if (this.mode === 'adding') {
                if (e.key !== 'Escape') return;
                // 连选态 ESC：返回评论浮层（不退出工具）
                e.preventDefault();
                e.stopPropagation();
                this._setMode('dialog', { restore: true });
                return;
            }
            // picking
            if (e.key !== 'Escape') return;
            const el = document.activeElement;
            const isTyping = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
            if (!isTyping) this.cleanup();
        }

        _keyDialog(e) {
            // 浮层内的微调加速键（Alt+方向，任意焦点可用）
            if (e.altKey && e.key.startsWith('Arrow')) {
                e.preventDefault();
                e.stopPropagation();
                if (e.key === 'ArrowUp') this.navParent();
                else if (e.key === 'ArrowDown') this.toggleChips();
                else if (e.key === 'ArrowLeft') this.navSibling(-1);
                else if (e.key === 'ArrowRight') this.navSibling(1);
                return;
            }
            // 微调单键（w 父 / s 子 / a 上兄 / d 下兄 / n 添加区域）——输入焦点在文本框时不劫持打字
            if (!e.altKey && !e.ctrlKey && !e.metaKey && e.key.length === 1) {
                const t = e.target;
                const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
                if (!typing) {
                    const k = e.key.toLowerCase();
                    let handled = true;
                    if (k === 'w') this.navParent();
                    else if (k === 's') this.toggleChips();
                    else if (k === 'a') this.navSibling(-1);
                    else if (k === 'd') this.navSibling(1);
                    else if (k === 'n') this._setMode('adding');
                    else handled = false;
                    if (handled) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                    }
                }
            }
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            this.closeDialog();
        }

        // ===== 存储订阅 → 统一刷新 =====

        /** 面板开合状态派生自视图节点（结构性保证 panelOpen ⇔ 面板存在） */
        get panelOpen() { return !!this.views.panel; }

        /** 存储变更统一刷新：dock/面板/区域盒/标尺/浮层侧栏
         *  （不含浮层主区——打字走 silentUpdate 不触发本方法，防输入框焦点丢失） */
        _refresh() {
            this.views.dock.update({ n: this.store.size, panelOpen: this.panelOpen });
            if (this.views.panel) this.views.panel.update(this._panelData());
            this._syncVisuals();
            if (this.mode === 'dialog') this.views.dialog.update(this._dialogData());
        }

        /** 区域盒 + 标尺统一刷新：读阶段一次性收集全部 rect，写阶段经视图应用（防布局抖动） */
        _syncVisuals() {
            const activeState = this.mode === 'dialog' || this.mode === 'adding';
            const items = [];
            const rects = [];
            for (const entry of this.store.entries()) {
                if (!entry.el || !entry.el.isConnected) continue;
                const r = entry.el.getBoundingClientRect();
                const left = r.left + window.scrollX, top = r.top + window.scrollY;
                rects.push({
                    left, top,
                    right: left + r.width, bottom: top + r.height,
                    width: r.width, height: r.height
                });
                items.push({
                    uid: entry.uid,
                    badge: this.store.indexOf(entry),
                    left, top,
                    width: Math.max(r.width, 4),
                    height: Math.max(r.height, 4),
                    active: entry.el === this.selEl && activeState
                });
            }
            this.views.regionBoxes.update(items);
            this.views.rulers.update(computeRulerSegments(rects));
        }

        /** 工具自身元素判断 */
        _isToolEl(target) { return this.root.contains(target); }

        // ===== 对话框（评论浮层）=====

        // ===== 意图方法（动作表的落点：每个动作一个方法，便于单独测试/复用）=====

        /** 面包屑跳转：把锁定元素切到指定祖先 */
        jumpToCrumb(idx) {
            const el = this.crumbChain[idx];
            if (!el) return;
            this.selEl = el;
            this.closeChips();
            this.refreshSelection();
        }

        /** 切换评价（点赞/点踩），并同步进条目 */
        setVerdict(value) {
            this.verdict = this.verdict === value ? '' : value;
            this.views.dialog.paintVerdict(this.verdict);
            this.syncDialogToEntry();
        }

        /** 「完成，选下一个」：编辑已实时保存，这里只关闭浮层继续选 */
        finishRegion() {
            this.syncDialogToEntry();
            this.autoAddedUid = null;
            this.closeDialog();
        }

        /** 打开评论区页面（后台标签页） */
        openCommentPanel() {
            gw.storage.openPanel();
            this.closeDialog();
        }

        /** 点击 CSS 选择器盒子直接复制（免手动选中拖选） */
        copyCss() {
            if (!this.selSnapshot) return;
            gw.clipboard.copy(this.selSnapshot.selectors.css, {
                onDone: () => this.views.toast.show('CSS 选择器已复制'),
            });
        }

        /** 点击计算样式单行：复制 `属性: 值` */
        copyStyleProp(k, v) {
            if (!k) return;
            gw.clipboard.copy(`${k}: ${v}`, {
                onDone: () => this.views.toast.show(`已复制 ${k}: ${truncate(v, 40)}`),
            });
        }

        /** 「＋ 添加区域」/ N 键：进入连选态 */
        startAddRegion() {
            this._setMode('adding');
        }

        /** 面板：间距详情点选模式开关 */
        togglePairMode() {
            this.pairMode = !this.pairMode;
            this.pairSel = [];
            this.views.panel.update(this._panelData());
        }

        /** 面板：清空手选的间距明细 */
        clearSpacing() {
            this.spacingNotes.clear();
            this.views.panel.update(this._panelData());
        }

        /** 面板：展开/收起某条的内联编辑 */
        toggleEdit(uid) {
            this.editingUid = this.editingUid === uid ? null : uid;
            this.views.panel.update(this._panelData());
        }

        /** 面板：定位（滚动到元素并闪烁高亮） */
        locateEntry(uid) {
            const entry = this.store.get(uid);
            if (entry && entry.el && entry.el.isConnected) this._flashElement(entry.el);
            else this.views.toast.show('元素已失效');
        }

        /** 面板：切换某条的评价 */
        setEntryVerdict(uid, value) {
            const entry = this.store.get(uid);
            if (entry) this.store.silentUpdate(uid, { verdict: entry.verdict === value ? '' : value });
            this.views.panel.update(this._panelData());
        }

        /** 面板：保存某条内联编辑的评语 */
        saveEntryComment(uid) {
            const entry = this.store.get(uid);
            const ta = this.views.panel.node.querySelector(`textarea[data-ecid="${uid}"]`);
            if (entry && ta) this.store.silentUpdate(uid, { comment: ta.value.trim(), verdict: entry.verdict || '' });
            this.editingUid = null;
            this.views.panel.update(this._panelData());
        }

        /** 面板：点选两行算间距（仅间距详情模式下生效） */
        selectPair(uid) {
            if (!this.pairMode) return;
            if (this.pairSel.includes(uid)) {
                this.pairSel = this.pairSel.filter(u => u !== uid);
            } else {
                this.pairSel.push(uid);
                if (this.pairSel.length > 2) this.pairSel = this.pairSel.slice(-2);
            }
            if (this.pairSel.length === 2) this._computePairNotes();
            this.views.panel.update(this._panelData());
        }

        /** 面板：清空批量 */
        clearBatch() {
            this.clearSelections();
            this.views.toast.show('批量已清空');
        }

        /** 打开评论浮层（点击元素 / 连选加入）：自动成区域 + 载入已存评价/评论 */
        openDialog(el, x, y) {
            this.selEl = el;
            this.selSnapshot = snap.take(el);
            const existing = this.store.byEl(el);
            if (!existing) {
                // 首次打开的元素自动记为一个区域（免先点「加入」）；未写内容就 Esc 关闭时视为放弃
                this.autoAddedUid = this.store.add(el, this.selSnapshot, '', '');
            } else {
                this.autoAddedUid = null;
            }
            this.verdict = existing ? existing.verdict : '';
            this.chipMode = null;
            this._setMode('dialog');
            this.views.overlay.setLocked(true);
            this.views.overlay.lockTo(el);
            this.views.overlay.hideTooltip();
            this.views.dialog.openAt(x, y, {
                comment: existing ? existing.comment : '',
                verdict: this.verdict,
                data: this._dialogData()
            });
        }

        /** 关闭浮层：刚自动加入且未写任何内容的区域视为放弃（不污染批量） */
        closeDialog() {
            this.views.dialog.hide();
            if (this.autoAddedUid != null) {
                const entry = this.store.get(this.autoAddedUid);
                if (entry && !entry.verdict && !entry.comment) this.store.remove(this.autoAddedUid);
                this.autoAddedUid = null;
            }
            this.closeChips();
            this.views.overlay.hidePreview();
            this._setMode('picking');
        }

        /** 浮层动态节点数据（纯数据：视图只负责渲染） */
        /** 浮层视图数据（薄适配器：计算在纯函数 buildDialogData，面包屑链由本层维护） */
        _dialogData() {
            this.crumbChain = snap.crumbChain(this.selEl, this.root);
            return buildDialogData({
                snapshot: this.selSnapshot,
                crumbChain: this.crumbChain,
                entries: this.store.entries(),
                selEl: this.selEl
            });
        }

        /** 浮层评论打字：实时静默写入条目（侧栏/面板/聚合提示词取到的都是最新值） */
        onComment(value) {
            if (!this.selEl) return;
            const entry = this.store.byEl(this.selEl);
            if (entry) this.store.silentUpdate(entry.uid, { verdict: this.verdict, comment: value.trim() });
        }

        /** 显式同步浮层当前编辑内容进条目（提交/加入前调用） */
        syncDialogToEntry() {
            if (!this.selEl) return;
            const entry = this.store.byEl(this.selEl);
            if (!entry) return;
            entry.verdict = this.verdict;
            entry.comment = this.views.dialog.commentValue();
        }

        /** 子级 chip 条展开（S 键 / 按钮；再次触发收起） */
        toggleChips() {
            if (this.chipMode === 'child') { this.closeChips(); return; }
            const targets = Array.from(this.selEl.children);
            if (!targets.length) {
                this.views.toast.show('该元素没有子元素');
                return;
            }
            this.chipMode = 'child';
            this.chipTargets = targets;
            this.views.dialog.showChips('child', targets.map(el => ({
                label: snap.shortTag(el),
                hidden: getComputedStyle(el).display === 'none'
            })));
        }

        closeChips() {
            if (this.chipMode == null) return;
            this.chipMode = null;
            this.chipTargets = [];
            this.views.dialog.hideChips();
            this.views.overlay.hidePreview();
        }

        previewChip(idx) {
            const el = this.chipTargets[idx];
            if (el) this.views.overlay.previewAt(el);
        }

        selectFromChip(idx) {
            const el = this.chipTargets[idx];
            if (!el) return;
            this.selEl = el;
            this.closeChips();
            this.refreshSelection();
        }

        /** 微调后统一刷新：快照重算 + 高亮移动 + 浮层动态节点 + 区域盒活动态（评论内容保留） */
        refreshSelection() {
            this.selSnapshot = snap.take(this.selEl);
            this.views.overlay.setLocked(true);
            this.views.overlay.lockTo(this.selEl);
            this.views.overlay.hidePreview();
            this.views.dialog.update(this._dialogData());
            this._syncVisuals();
        }

        navParent() {
            let p = this.selEl.parentElement;
            if (!p || p === document.documentElement) { this.views.toast.show('已到顶层'); return; }
            while (p === this.root) p = p.parentElement; // 保险：绝不微调进工具自身
            if (!p || p === document.documentElement) { this.views.toast.show('已到顶层'); return; }
            this.selEl = p;
            this.closeChips();
            this.refreshSelection();
        }

        navSibling(dir) {
            let s = dir > 0 ? this.selEl.nextElementSibling : this.selEl.previousElementSibling;
            while (s && s === this.root) s = dir > 0 ? s.nextElementSibling : s.previousElementSibling;
            if (!s) {
                this.views.toast.show(dir > 0 ? '已是最后一个兄弟' : '已是第一个兄弟');
                return;
            }
            this.selEl = s;
            this.closeChips();
            this.refreshSelection();
        }

        /** 侧栏点选区域：切回该元素继续评论（载入其已保存的评价/评论） */
        switchToEntry(uid) {
            const entry = this.store.get(uid);
            if (!entry) return;
            if (!entry.el || !entry.el.isConnected) {
                this.views.toast.show('该区域已失效（快照仍会提交）');
                return;
            }
            this.selEl = entry.el;
            this.closeChips();
            this.refreshSelection();
            this.verdict = entry.verdict || '';
            this.views.dialog.paintVerdict(this.verdict);
            this.views.dialog.setComment(entry.comment || '');
        }

        removeEntry(uid) {
            this.spacingNotes.clear(); // 编号全部变了，旧关系行作废
            this.pairSel = [];
            this.store.remove(uid); // emit → _refresh（dock/面板/区域盒/侧栏统一刷新）
        }

        clearSelections() {
            this.spacingNotes.clear();
            this.pairSel = [];
            this.store.clear(); // emit → _refresh
        }

        // ===== 批量面板 =====

        togglePanel() {
            if (this.panelOpen) this.closePanel();
            else {
                this.views.panel = this._mount(PanelView, panelActionTable(this));
                this.views.panel.update(this._panelData());
                this.views.panel.placeNear(this.views.dock.node);
            }
            this.views.dock.update({ n: this.store.size, panelOpen: this.panelOpen });
        }

        closePanel() {
            if (this.views.panel) {
                this.views.panel.unmount();
                this.views.panel = null;
            }
            this.pairSel = [];
            this.pairMode = false;
            this.editingUid = null;
            this.views.dock.update({ n: this.store.size, panelOpen: this.panelOpen });
        }

        /** 面板视图数据（纯数据：几何/提示词计算在纯函数层） */
        /** 批量面板视图数据（薄适配器：计算在纯函数 buildPanelData） */
        _panelData() {
            this.syncEditDraft(); // 重渲染前暂存内联编辑草稿
            return buildPanelData({
                entries: this.store.entries(),
                pairSel: this.pairSel,
                pairMode: this.pairMode,
                editingUid: this.editingUid,
                spacingNotes: this.spacingNotes,
                templates: QUICK_TEMPLATES
            });
        }

        syncEditDraft() {
            if (this.editingUid == null || !this.views.panel) return;
            const ta = this.views.panel.node.querySelector(`textarea[data-ecid="${this.editingUid}"]`);
            if (ta) this.store.silentUpdate(this.editingUid, { comment: ta.value }); // 原样暂存，保存时再 trim
        }

        _computePairNotes() {
            const entries = this.store.entries();
            const [a, b] = this.pairSel.map(u => entries.find(e => e.uid === u)).filter(Boolean);
            if (!a || !b) return;
            const ia = entries.indexOf(a) + 1;
            const ib = entries.indexOf(b) + 1;
            const key = `${Math.min(ia, ib)}-${Math.max(ia, ib)}`;
            const line = ia < ib
                ? spacingLine(a, ia, b, ib)
                : spacingLine(b, ib, a, ia);
            if (line) this.spacingNotes.set(key, line);
        }

        /** 定位闪烁：元素滚动到视口 + 闪两下高亮（批量面板「定位」按钮） */
        _flashElement(el) {
            el.scrollIntoView({ block: 'center', behavior: 'smooth' });
            const flash = el('div', {
                position: 'absolute',
                border: '3px solid #212529',
                background: 'rgba(33, 37, 41, 0.18)',
                pointerEvents: 'none',
                zIndex: '2147483645',
                transition: 'opacity 0.25s ease'
            });
            const rect = el.getBoundingClientRect();
            flash.style.top = rect.top + window.scrollY + 'px';
            flash.style.left = rect.left + window.scrollX + 'px';
            flash.style.width = Math.max(rect.width, 4) + 'px';
            flash.style.height = Math.max(rect.height, 4) + 'px';
            flash.style.display = 'block';
            this.root.appendChild(flash);
            let visible = true;
            const timer = setInterval(() => {
                visible = !visible;
                flash.style.opacity = visible ? '1' : '0';
            }, 260);
            setTimeout(() => { clearInterval(timer); flash.remove(); }, 1100);
        }

        // ===== 提交（剪贴板 + 入库经网关；编排在此，计算在纯函数层）=====

        /** 提交入口：≥2 区域时主按钮走聚合（多选只复制一个的修复），仅 1 个走单元素 */
        submit(btn) {
            this.syncDialogToEntry();
            this.autoAddedUid = null; // 明确提交，不触发自动区域的放弃逻辑
            if (this.store.size >= 2) this.submitAggregate(btn);
            else this.submitSingle(btn);
        }

        /** 聚合提交（浮层主按钮，≥2 区域）：复制全部元素提示词 + batchId 逐条入库 + 清空 */
        submitAggregate(btn) {
            const entries = this.store.entries();
            if (!entries.some(e => e.verdict || e.comment)) {
                this.views.dialog.setHint(true);
                return;
            }
            this.views.dialog.setHint(false);
            const promptText = buildBatchPrompt(entries, this.spacingNotes);
            const batchId = `batch-${Date.now()}`;
            gw.clipboard.copy(promptText, {
                onDone: () => flashButton(btn, () => {
                    this.saveBatchRecords(entries, batchId);
                    this.closePanel();
                    this.store.clear();
                    this.closeDialog();
                    this.views.toast.show(`已复制 ${entries.length} 个元素的聚合提示词`);
                }),
                onFail: () => flashButton(btn, null, true),
            });
        }

        /** 单元素提交（仅 1 区域时主按钮 / 「仅复制当前元素」次按钮） */
        submitSingle(btn) {
            const comment = this.views.dialog.commentValue();
            if (!comment && !this.verdict) {
                this.views.dialog.setHint(true);
                return;
            }
            this.views.dialog.setHint(false);
            this.syncDialogToEntry();
            this.autoAddedUid = null;

            const entry = this.store.byEl(this.selEl);
            const record = entry
                ? { ...entry.snapshot, verdict: entry.verdict, comment: entry.comment }
                : { ...this.selSnapshot, verdict: this.verdict, comment };
            const promptText = buildSinglePrompt(record);
            gw.clipboard.copy(promptText, {
                onDone: () => flashButton(btn, () => {
                    gw.storage.saveRecord(record);
                    this.closeDialog();
                    this.views.toast.show('提示词已复制到剪贴板');
                }),
                onFail: () => flashButton(btn, null, true),
            });
        }

        /** 批量面板提交：聚合提示词复制 + 逐条入库（batchId 关联），成功后清空 */
        submitBatch(btn) {
            const entries = this.store.entries();
            if (!entries.length) return;
            const promptText = buildBatchPrompt(entries, this.spacingNotes);
            const batchId = `batch-${Date.now()}`;
            gw.clipboard.copy(promptText, {
                onDone: () => flashButton(btn, () => {
                    this.saveBatchRecords(entries, batchId);
                    this.closePanel();
                    this.store.clear();
                    this.views.toast.show(`已复制 ${entries.length} 个元素的聚合提示词（batch ${batchId.slice(-4)}）`);
                }),
                onFail: () => flashButton(btn, null, true),
            });
        }

        /** 逐条入库（倒序：store 前插，最终正序展示在最前），batchId 关联一次提交 */
        saveBatchRecords(entries, batchId) {
            const total = entries.length;
            for (let i = total - 1; i >= 0; i--) {
                const entry = entries[i];
                gw.storage.saveRecord({
                    ...entry.snapshot,
                    verdict: entry.verdict,
                    comment: entry.comment,
                    batchId,
                    batchIndex: i + 1,
                    batchTotal: total
                });
            }
        }

        // ===== 快速加入与反馈 =====

        quickAdd(el) {
            this.store.add(el, snap.take(el), '', '');
            this.coachToast();
        }

        /** 加入批量的反馈话术：首次给完整引导，之后短提示 */
        coachToast() {
            if (!this.coached) {
                this.coached = true;
                this.views.toast.show('已加入批量 · 右下角「批量」统一提交');
            } else {
                this.views.toast.show(`已加入批量 · 共 ${this.store.size} 项`);
            }
        }

        // ===== 销毁（统一停止协议入口：popup 远程停止 / 重复注入守卫都调 cleanup）=====

        cleanup() {
            // 当前模式收尾（如连选态移除提示条）
            if (this.mode === 'adding') this.views.toast.hideSticky();
            this.picker.destroy();
            document.removeEventListener('keydown', this._onKeydown, true);
            window.removeEventListener('resize', this._onResize);
            // 根容器一次性移除全部工具 UI（overlay/tooltip/dialog/dock/panel/区域盒/标尺/toast）
            if (this.root) this.root.remove();
            if (window.__funcScriptRegistry) {
                delete window.__funcScriptRegistry['元素dom/dom_comment_picker.js'];
            }
            this.views = {};
            this.selEl = null;
            this.selSnapshot = null;
            window.__domCommentPickerInstance = null;
            console.log('[DomCommentPicker] 已退出');
        }
    }

    // =========================================================
    // === 启动 ===
    // =========================================================

    /**
     * 启动入口。整个脚本在 IIFE 闭包内，main 不在隔离世界全局作用域，
     * 而 func_executor 注入后在全局检测 `typeof main === "function"`，
     * 因此显式挂到 window。
     */
    function main() {
        if (window.__domCommentPickerInstance) {
            window.__domCommentPickerInstance.cleanup();
        }
        window.__domCommentPickerInstance = new window.DomCommentPicker();
        return { success: true };
    }

    window.main = main;
})();
