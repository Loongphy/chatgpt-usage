// ==UserScript==
// @name         Gemini Enhancement
// @namespace    https://loongphy.com
// @version      1.9.0
// @icon         https://www.google.com/s2/favicons?sz=64&domain=gemini.google.com
// @description  Performance tweaks + squircle input, widescreen layout, right-edge conversation TOC, reading-start scroll, automatic message queueing, steer interruptions, and persistent model/thinking-level selection
// @author       Loongphy
// @license      PolyForm-Noncommercial-1.0.0; https://polyformproject.org/licenses/noncommercial/1.0.0/
// @match        https://gemini.google.com/*
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function() {
    'use strict';

    // Core preferences, styles, menu helpers, and shared utilities
    const WIDESCREEN_STORAGE_KEY = 'gemini-wide-enabled';
    const DEFAULT_WIDE_ENABLED = true;
    const TOC_STORAGE_KEY = 'gemini-toc-enabled';
    const DEFAULT_TOC_ENABLED = true;
    const READING_SCROLL_STORAGE_KEY = 'gemini-reading-start-enabled';
    const DEFAULT_READING_SCROLL_ENABLED = true;
    const QUEUE_STORAGE_KEY = 'gemini-message-queue-enabled';
    const DEFAULT_QUEUE_ENABLED = true;
    const MODEL_PREF_STORAGE_KEY = 'gemini-model-preference-v1';

    function readPref(key, fallback) {
        try {
            const v = localStorage.getItem(key);
            return v === null ? fallback : v === 'true';
        } catch {
            return fallback;
        }
    }

    function writePref(key, value) {
        try {
            localStorage.setItem(key, value ? 'true' : 'false');
        } catch {
            /* ignore persistence errors */
        }
    }

    const styleEls = {};

    // document-start 时 head 可能还没出现：挂 MutationObserver 兜底
    function ensureStyle(id, css) {
        let el = styleEls[id];
        if (!el) {
            el = document.getElementById(id) || document.createElement('style');
            el.id = id;
            styleEls[id] = el;
        }
        el.textContent = css;
        if (el.parentNode !== document.head && document.head) {
            document.head.appendChild(el);
        }
        return el;
    }

    const menuIds = [];
    function registerMenu(label, fn) {
        if (typeof GM_registerMenuCommand !== 'function') return;
        menuIds.push(GM_registerMenuCommand(label, fn));
    }
    function resetMenus() {
        if (typeof GM_unregisterMenuCommand === 'function') {
            while (menuIds.length) GM_unregisterMenuCommand(menuIds.pop());
        }
    }

    function readJsonPref(key, fallback) {
        try {
            const raw = localStorage.getItem(key);
            return raw === null ? fallback : JSON.parse(raw);
        } catch {
            return fallback;
        }
    }

    function writeJsonPref(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch {
            /* ignore persistence errors */
        }
    }

    let menuRefreshHandler = () => {};
    function setMenuRefreshHandler(fn) {
        menuRefreshHandler = typeof fn === 'function' ? fn : () => {};
    }
    function refreshAllMenus() {
        menuRefreshHandler();
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // ==================== Perf: 卡顿根因（实测于 5K 屏） ====================
    // 页面 JS 很轻（点击 handler ~1ms，无 longtask），卡的是渲染管线：
    //  1. 首页极光背景：.nl-blob 带 146px/116px 的 filter: blur() 无限动画，
    //     .gradient-strip 是 ~6000×5800px 的巨型图层。菜单打开触发覆盖层合成时，
    //     整个模糊背景被迫重光栅 → 单帧 ~1.4s（实测）。
    //  2. 「New chat」视图切换：CSS 过渡 + .blur-bg 的 backdrop-filter blur(10px)
    //     在 15MP 画面上逐帧重光栅 → 连续 ~3s 长帧（实测）。
    // 全部禁用后两次操作均回落到 ~50-200ms。
    const PERF_AURORA_KEY = 'gemini-perf-no-aurora';
    const PERF_MOTION_KEY = 'gemini-perf-no-motion';
    const PERF_BACKDROP_KEY = 'gemini-perf-no-backdrop';
    const PERF_CVV_KEY = 'gemini-perf-content-visibility';

    const PERF_AURORA_STYLES = `
        .nl-blob,
        .gradient-strip,
        .lm-glow,
        [class*="aurora-bg"],
        [class*="aurora-gradient"] {
            display: none !important;
        }
    `;

    // 秒杀动画/过渡，但豁免功能性加载动画——否则 mat-progress-bar 的
    // indeterminate 滑动段会瞬移到终点，顶部进度条看起来"跳来跳去"。
    const PERF_MOTION_KEEP = [
        'mat-progress-bar', 'mat-progress-spinner', 'mat-spinner',
        '.mdc-linear-progress', '.mdc-circular-progress',
        '[class*="skeleton"]', '[class*="shimmer"]',
        'lottie-player', 'dotlottie-player',
    ];
    const PERF_MOTION_STYLES = `
        *:not(${PERF_MOTION_KEEP.join(',')}, ${PERF_MOTION_KEEP.map(s => s + ' *').join(',')}),
        *:not(${PERF_MOTION_KEEP.join(',')}, ${PERF_MOTION_KEEP.map(s => s + ' *').join(',')})::before,
        *:not(${PERF_MOTION_KEEP.join(',')}, ${PERF_MOTION_KEEP.map(s => s + ' *').join(',')})::after {
            animation-duration: 0.01ms !important;
            animation-delay: 0ms !important;
            transition-duration: 0.01ms !important;
            transition-delay: 0ms !important;
        }
        * {
            scroll-behavior: auto !important;
        }
    `;

    const PERF_BACKDROP_STYLES = `
        *,
        *::before,
        *::after {
            backdrop-filter: none !important;
            -webkit-backdrop-filter: none !important;
        }
        .blur-bg {
            background: var(--bard-sidenav-background, #1b1c1d) !important;
        }
    `;

    // 长会话：视口外的消息不做布局/绘制
    const PERF_CVV_STYLES = `
        model-response,
        user-query,
        .conversation-turn {
            content-visibility: auto;
            contain-intrinsic-size: auto 220px;
        }
    `;

    // ==================== Styles ====================
    const STYLES = `
        /* Squircle for input box */
        input-area-v2 { corner-shape: squircle; }
    `;

    // Smallest width constraint for content is set on .conversation-container (760px);
    // we widen that only to avoid touching the input box layout.
    const WIDESCREEN_STYLES = `
        :root {
            --gemini-wide-message-max-width: 1120px;
        }

        body.gemini-wide main .conversation-container {
            max-width: var(--gemini-wide-message-max-width) !important;
            width: min(100%, var(--gemini-wide-message-max-width)) !important;
        }

        body.gemini-wide main user-query,
        body.gemini-wide main model-response {
            max-width: 100% !important;
            width: 100% !important;
        }
    `;


    // ==================== Perf toggles ====================
    const perfState = {
        aurora: readPref(PERF_AURORA_KEY, true),
        motion: readPref(PERF_MOTION_KEY, true),
        backdrop: readPref(PERF_BACKDROP_KEY, true),
        cvv: readPref(PERF_CVV_KEY, false),
    };
    const PERF_KEYS = { aurora: PERF_AURORA_KEY, motion: PERF_MOTION_KEY, backdrop: PERF_BACKDROP_KEY, cvv: PERF_CVV_KEY };

    function applyPerfStyles() {
        ensureStyle('gemini-perf-aurora', perfState.aurora ? PERF_AURORA_STYLES : '');
        ensureStyle('gemini-perf-motion', perfState.motion ? PERF_MOTION_STYLES : '');
        ensureStyle('gemini-perf-backdrop', perfState.backdrop ? PERF_BACKDROP_STYLES : '');
        ensureStyle('gemini-perf-cvv', perfState.cvv ? PERF_CVV_STYLES : '');
    }

    function setupPerfToggles() {
        const defs = [
            ['aurora', '去极光模糊背景'],
            ['motion', '秒开动画/过渡'],
            ['backdrop', '去 backdrop-filter'],
            ['cvv', '长会话视口外跳过渲染'],
        ];
        defs.forEach(([key, name]) => {
            registerMenu(`${name}：${perfState[key] ? '开' : '关'}`, () => {
                perfState[key] = !perfState[key];
                writePref(PERF_KEYS[key], perfState[key]);
                applyPerfStyles();
                refreshAllMenus();
            });
        });
    }

    // ==================== Widescreen ====================
    function setupWideScreenToggle() {
        let wideEnabled = readPref(WIDESCREEN_STORAGE_KEY, DEFAULT_WIDE_ENABLED);

        const applyWideStyles = (enabled) => {
            document.body.classList.toggle('gemini-wide', enabled);
            ensureStyle('gemini-wide-style', enabled ? WIDESCREEN_STYLES : '');
        };

        applyWideStyles(wideEnabled);

        registerMenu(`宽屏显示：${wideEnabled ? '开' : '关'}`, () => {
            wideEnabled = !wideEnabled;
            writePref(WIDESCREEN_STORAGE_KEY, wideEnabled);
            applyWideStyles(wideEnabled);
            refreshAllMenus();
        });
    }

    // Perf styles must land before first paint — inject the moment head exists.
    function bootPerf() {
        if (document.head) {
            applyPerfStyles();
        } else {
            const mo = new MutationObserver(() => {
                if (document.head) {
                    applyPerfStyles();
                    mo.disconnect();
                }
            });
            mo.observe(document, { childList: true, subtree: true });
        }
    }

    let onProgrammaticScroll = () => {};
    function setProgrammaticScrollHook(fn) {
        onProgrammaticScroll = typeof fn === 'function' ? fn : () => {};
    }

    function isEditableTarget(target) {
        return !!(target && target.closest && target.closest('input, textarea, [contenteditable="true"], .ql-editor'));
    }

    // ==================== Shared Gemini DOM helpers ====================
    const CHAT_SCROLLER_PRIORITY = [
        'infinite-scroller.chat-history',
        '[data-test-id="chat-history-container"]',
    ];
    const CHAT_SCROLLER_SEL = CHAT_SCROLLER_PRIORITY.join(',');
    const CONVERSATION_SEL = '.conversation-container';
    const USER_QUERY_PRIORITY = [
        'user-query',
        'user-query-content',
        '[data-test-id="user-query"]',
        '[data-test-id*="user-query"]',
        '.query-text',
    ];
    const USER_QUERY_SEL = USER_QUERY_PRIORITY.join(',');
    const TOC_HOST_ID = 'gemini-conversation-toc';
    const READING_TOP_MARGIN = 14;
    const READING_BOTTOM_MARGIN = 12;
    const SEND_ARM_MS = 15000;

    function normalizeText(text) {
        return (text || '').replace(/\s+/g, ' ').trim();
    }

    function getChatRoot() {
        return document.querySelector('#chat-history')
            || document.querySelector('chat-window-content')
            || document.querySelector('chat-window')
            || document.querySelector('main')
            || null;
    }

    function isDocumentScroller(el) {
        return el && (el === document.scrollingElement || el === document.documentElement || el === document.body);
    }

    function getChatScroller(anchor) {
        const closest = anchor && anchor.closest && anchor.closest(CHAT_SCROLLER_SEL);
        if (closest) return closest;
        for (const selector of CHAT_SCROLLER_PRIORITY) {
            const direct = document.querySelector(selector);
            if (direct) return direct;
        }

        let el = anchor && anchor.parentElement;
        while (el && el !== document.body && el !== document.documentElement) {
            if (el.scrollHeight > el.clientHeight + 24) {
                const overflowY = getComputedStyle(el).overflowY;
                if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') return el;
            }
            el = el.parentElement;
        }
        return document.scrollingElement || document.documentElement;
    }

    function getScrollerViewport(scroller) {
        if (isDocumentScroller(scroller)) {
            return { top: 0, bottom: window.innerHeight, height: window.innerHeight };
        }
        const rect = scroller.getBoundingClientRect();
        const height = scroller.clientHeight || rect.height || window.innerHeight;
        return { top: rect.top, bottom: rect.top + height, height };
    }

    function maxScrollTop(scroller) {
        const viewport = getScrollerViewport(scroller);
        return Math.max(0, scroller.scrollHeight - viewport.height);
    }

    function setScrollerTop(scroller, top) {
        if (!scroller) return;
        const clamped = Math.max(0, Math.min(maxScrollTop(scroller), top));
        if (Math.abs(scroller.scrollTop - clamped) < 1) return;
        onProgrammaticScroll(clamped);
        scroller.scrollTop = clamped;
    }

    function scrollTopForElement(el, scroller, margin) {
        const viewport = getScrollerViewport(scroller);
        return scroller.scrollTop + el.getBoundingClientRect().top - viewport.top - margin;
    }

    function getConversationContainers() {
        const root = getChatRoot();
        if (!root) return [];
        return Array.from(root.querySelectorAll(CONVERSATION_SEL))
            .filter(container => queryUserQuery(container));
    }

    function getUserQueries() {
        const containers = getConversationContainers();
        if (containers.length) {
            return containers
                .map(container => queryUserQuery(container))
                .filter(Boolean);
        }
        const root = getChatRoot();
        return root ? queryUserQueries(root) : [];
    }

    function queryUserQuery(root) {
        if (!root || !root.querySelector) return null;
        for (const selector of USER_QUERY_PRIORITY) {
            const found = root.querySelector(selector);
            if (found) return found;
        }
        return null;
    }

    function queryUserQueries(root) {
        if (!root || !root.querySelectorAll) return [];
        for (const selector of USER_QUERY_PRIORITY) {
            const found = Array.from(root.querySelectorAll(selector));
            if (found.length) return found;
        }
        return [];
    }

    function isQuoteScaffoldLine(line) {
        return /^#\s*Selected text:?$/i.test(line)
            || /^##\s*Selection\s*\d*\s*$/i.test(line)
            || /^>\s?/.test(line);
    }

    function extractTextFromQueryLines(lineNodes) {
        const rawLines = Array.from(lineNodes).map(line => (line.textContent || '').replace(/\s+/g, ' ').trim());
        const requestIndex = rawLines.findIndex(line => /^##\s*My request:?\s*$/i.test(line));
        const beforeRequest = rawLines.slice(0, requestIndex >= 0 ? requestIndex : rawLines.length)
            .filter(line => line && !isQuoteScaffoldLine(line));
        if (beforeRequest.length) return normalizeText(beforeRequest.join('\n'));
        if (requestIndex >= 0) {
            const requestLines = rawLines.slice(requestIndex + 1).filter(line => line && !isQuoteScaffoldLine(line));
            if (requestLines.length) return normalizeText(requestLines.join('\n'));
        }
        return normalizeText(rawLines.filter(line => line && !isQuoteScaffoldLine(line)).join('\n'));
    }

    function extractUserQueryText(query) {
        if (!query) return '';
        const visibleLines = query.querySelectorAll('.query-text-line');
        if (visibleLines.length) return extractTextFromQueryLines(visibleLines);
        const textNode = query.querySelector('.query-text, .user-query-bubble-with-background, .query-content, user-query-content') || query;
        const clone = textNode.cloneNode(true);
        clone.querySelectorAll('.cdk-visually-hidden, [class*="visually-hidden"], .screen-reader-user-query-label, .submitted-quote-in-query, [aria-hidden="true"], script, style').forEach(node => node.remove());
        return normalizeText(clone.textContent || textNode.innerText);
    }

    function mutationAddsUserQuery(mutations) {
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue;
                if (node.matches && node.matches(USER_QUERY_SEL)) return true;
                if (node.querySelector && node.querySelector(USER_QUERY_SEL)) return true;
            }
        }
        return false;
    }

    function tocNodeMatches(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
        return !!(node.matches && node.matches(`${USER_QUERY_SEL}, ${CONVERSATION_SEL}`)
            || node.querySelector && node.querySelector(`${USER_QUERY_SEL}, ${CONVERSATION_SEL}`));
    }

    function mutationAffectsToc(mutations) {
        for (const mutation of mutations) {
            const parent = mutation.target && (mutation.target.nodeType === Node.ELEMENT_NODE
                ? mutation.target
                : mutation.target.parentElement);
            if (parent && parent.closest && parent.closest(USER_QUERY_SEL)) return true;
            if (mutation.type !== 'childList') continue;
            for (const node of mutation.addedNodes) {
                if (tocNodeMatches(node)) return true;
            }
            for (const node of mutation.removedNodes) {
                if (tocNodeMatches(node)) return true;
            }
        }
        return false;
    }

    // ==================== Right-edge conversation TOC ====================
    const TOC_FG = 'var(--gemini-toc-fg, #1f1f1f)';
    const TOC_FG_DIM = 'var(--gemini-toc-fg-dim, rgba(31, 31, 31, .62))';
    const TOC_SURFACE = 'var(--gemini-toc-surface, rgba(255, 255, 255, .97))';
    const TOC_BORDER = 'var(--gemini-toc-border, rgba(31, 31, 31, .12))';
    const TOC_HOVER = 'var(--gemini-toc-hover, rgba(31, 31, 31, .06))';
    const TOC_ACTIVE_BG = 'var(--gemini-toc-active-bg, rgba(11, 87, 208, .1))';
    const TOC_ACCENT = 'var(--gemini-toc-accent, #0b57d0)';
    const TOC_THEME_STYLES = `
        #${TOC_HOST_ID}, #gemini-message-queue {
            --gemini-toc-fg: #1f1f1f;
            --gemini-toc-fg-dim: rgba(31, 31, 31, .62);
            --gemini-toc-surface: rgba(255, 255, 255, .97);
            --gemini-toc-border: rgba(31, 31, 31, .12);
            --gemini-toc-hover: rgba(31, 31, 31, .06);
            --gemini-toc-active-bg: rgba(11, 87, 208, .1);
            --gemini-toc-accent: #0b57d0;
            color-scheme: light;
        }
        body.dark-theme #${TOC_HOST_ID}, body.dark-theme #gemini-message-queue {
            --gemini-toc-fg: #e8eaed;
            --gemini-toc-fg-dim: rgba(232, 234, 237, .64);
            --gemini-toc-surface: rgba(31, 33, 36, .97);
            --gemini-toc-border: rgba(232, 234, 237, .14);
            --gemini-toc-hover: rgba(232, 234, 237, .08);
            --gemini-toc-active-bg: rgba(168, 199, 250, .16);
            --gemini-toc-accent: #a8c7fa;
            color-scheme: dark;
        }
        @media (prefers-color-scheme: dark) {
            body:not(.light-theme):not(.dark-theme) #${TOC_HOST_ID},
            body:not(.light-theme):not(.dark-theme) #gemini-message-queue {
                --gemini-toc-fg: #e8eaed;
                --gemini-toc-fg-dim: rgba(232, 234, 237, .64);
                --gemini-toc-surface: rgba(31, 33, 36, .97);
                --gemini-toc-border: rgba(232, 234, 237, .14);
                --gemini-toc-hover: rgba(232, 234, 237, .08);
                --gemini-toc-active-bg: rgba(168, 199, 250, .16);
                --gemini-toc-accent: #a8c7fa;
                color-scheme: dark;
            }
        }
    `;
    const TOC_STYLES = `
        ${TOC_THEME_STYLES}
        #${TOC_HOST_ID} {
            position: fixed;
            right: 12px;
            top: 50%;
            transform: translateY(-50%);
            z-index: 40;
            color: ${TOC_FG};
            font-family: "Google Sans Text", "Google Sans", Roboto, Arial, sans-serif;
            font-size: 13px;
        }
        #${TOC_HOST_ID} .gemini-toc-wrap { position: relative; }
        #${TOC_HOST_ID} .gemini-toc-ticks {
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 0;
            width: 34px;
            --gemini-toc-tick-step: 12px;
            max-height: min(54vh, 520px);
            padding: 4px 0;
            overflow: hidden;
            box-sizing: border-box;
        }
        #${TOC_HOST_ID} .gemini-toc-tick {
            display: block;
            flex: 0 0 auto;
            position: relative;
            width: 18px;
            height: var(--gemini-toc-tick-step, 12px);
            min-height: 3px;
            padding: 0;
            border: 0;
            border-radius: 999px;
            cursor: pointer;
            background: transparent;
        }
        #${TOC_HOST_ID} .gemini-toc-tick::before {
            content: "";
            position: absolute;
            left: 0;
            right: 0;
            top: 50%;
            height: 2px;
            transform: translateY(-50%);
            border-radius: 999px;
            background: color-mix(in srgb, ${TOC_FG} 28%, transparent);
        }
        #${TOC_HOST_ID} .gemini-toc-tick:hover::before { background: ${TOC_FG_DIM}; }
        #${TOC_HOST_ID} .gemini-toc-tick[data-active]::before { background: ${TOC_ACCENT}; }
        #${TOC_HOST_ID} .gemini-toc-panel {
            position: absolute;
            right: 100%;
            top: 50%;
            transform: translate(5px, -50%);
            width: max-content;
            min-width: 220px;
            max-width: min(340px, calc(100vw - 72px));
            max-height: min(58vh, 560px);
            padding: 6px;
            border-radius: 18px;
            border: 1px solid ${TOC_BORDER};
            background: ${TOC_SURFACE};
            box-shadow: 0 12px 36px rgba(0, 0, 0, .16), 0 2px 8px rgba(0, 0, 0, .08);
            opacity: 0;
            visibility: hidden;
            pointer-events: none;
            box-sizing: border-box;
            transition: opacity .16s ease, transform .16s ease;
        }
        #${TOC_HOST_ID} .gemini-toc-wrap:hover .gemini-toc-panel,
        #${TOC_HOST_ID} .gemini-toc-wrap:focus-within .gemini-toc-panel {
            opacity: 1;
            visibility: visible;
            pointer-events: auto;
            transform: translate(0, -50%);
        }
        #${TOC_HOST_ID} .gemini-toc-list {
            list-style: none;
            margin: 0;
            padding: 0;
            max-height: calc(min(58vh, 560px) - 12px);
            overflow-y: auto;
            scrollbar-width: thin;
        }
        #${TOC_HOST_ID} .gemini-toc-item {
            display: block;
            width: 100%;
            box-sizing: border-box;
            margin: 0;
            padding: 8px 10px;
            border: 0;
            border-radius: 12px;
            background: transparent;
            color: ${TOC_FG};
            cursor: pointer;
            font: inherit;
            line-height: 1.4;
            text-align: left;
        }
        #${TOC_HOST_ID} .gemini-toc-item:hover { background: ${TOC_HOVER}; }
        #${TOC_HOST_ID} .gemini-toc-item[data-active] {
            background: ${TOC_ACTIVE_BG};
            color: ${TOC_ACCENT};
            font-weight: 600;
        }
        #${TOC_HOST_ID} .gemini-toc-item span {
            display: -webkit-box;
            overflow: hidden;
            text-overflow: ellipsis;
            -webkit-line-clamp: 2;
            -webkit-box-orient: vertical;
        }
        #${TOC_HOST_ID} .gemini-toc-tick:focus-visible,
        #${TOC_HOST_ID} .gemini-toc-item:focus-visible {
            outline: 2px solid ${TOC_ACCENT};
            outline-offset: 1px;
        }
    `;

    const tocState = {
        enabled: readPref(TOC_STORAGE_KEY, DEFAULT_TOC_ENABLED),
        rail: null,
        entries: [],
        renderedEntries: [],
        scanTimer: 0,
        lastScanAt: 0,
        activeIndex: -1,
        activeScheduled: false,
    };

    function collectTocEntries() {
        const containers = getConversationContainers();
        if (containers.length) {
            return containers.map((container, index) => {
                const query = queryUserQuery(container);
                return {
                    el: container,
                    anchor: query || container,
                    text: extractUserQueryText(query) || `提问 ${index + 1}`,
                };
            });
        }

        return getUserQueries().map((query, index) => ({
            el: query,
            anchor: query,
            text: extractUserQueryText(query) || `提问 ${index + 1}`,
        }));
    }

    function sameTocEntries(a, b) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i].el !== b[i].el || a[i].anchor !== b[i].anchor || a[i].text !== b[i].text) return false;
        }
        return true;
    }

    function removeToc() {
        if (tocState.rail) {
            tocState.rail.remove();
            tocState.rail = null;
        }
        tocState.renderedEntries = [];
        tocState.activeIndex = -1;
    }

    function jumpToTocEntry(entry) {
        if (!entry || !entry.anchor || !entry.anchor.isConnected) return;
        interruptReadingFollow();
        const scroller = getChatScroller(entry.anchor);
        setScrollerTop(scroller, scrollTopForElement(entry.anchor, scroller, READING_TOP_MARGIN));
        scheduleTocActiveSync();
    }

    function updateTocTickDensity() {
        if (!tocState.rail || !tocState.rail.isConnected) return;
        const ticks = tocState.rail.querySelector('.gemini-toc-ticks');
        const count = tocState.renderedEntries.length;
        if (!ticks || !count) return;
        const available = Math.max(80, Math.min(window.innerHeight * 0.54, 520) - 8);
        const step = Math.max(3, Math.min(12, Math.floor(available / count)));
        ticks.style.setProperty('--gemini-toc-tick-step', `${step}px`);
    }

    function renderToc(entries) {
        if (tocState.rail && tocState.rail.isConnected && sameTocEntries(entries, tocState.renderedEntries)) return;

        if (!tocState.rail || !tocState.rail.isConnected) {
            tocState.rail = document.createElement('div');
            tocState.rail.id = TOC_HOST_ID;
            tocState.rail.setAttribute('role', 'navigation');
            tocState.rail.setAttribute('aria-label', 'Conversation questions');
            document.body.appendChild(tocState.rail);
        }
        tocState.rail.textContent = '';
        tocState.renderedEntries = entries.slice();

        const wrap = document.createElement('div');
        wrap.className = 'gemini-toc-wrap';

        const ticks = document.createElement('div');
        ticks.className = 'gemini-toc-ticks';

        const panel = document.createElement('div');
        panel.className = 'gemini-toc-panel';

        const list = document.createElement('ul');
        list.className = 'gemini-toc-list';

        entries.forEach((entry, index) => {
            const tick = document.createElement('button');
            tick.type = 'button';
            tick.className = 'gemini-toc-tick';
            tick.title = entry.text;
            tick.setAttribute('aria-label', entry.text);
            tick.dataset.index = String(index);
            tick.addEventListener('click', () => jumpToTocEntry(entry));
            ticks.appendChild(tick);

            const li = document.createElement('li');
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'gemini-toc-item';
            item.dataset.index = String(index);
            const span = document.createElement('span');
            span.textContent = entry.text;
            item.appendChild(span);
            item.addEventListener('click', () => jumpToTocEntry(entry));
            li.appendChild(item);
            list.appendChild(li);
        });

        panel.appendChild(list);
        wrap.appendChild(ticks);
        wrap.appendChild(panel);
        tocState.rail.appendChild(wrap);
        updateTocTickDensity();
    }

    function scanToc() {
        if (!tocState.enabled || !document.body) {
            removeToc();
            return;
        }
        const entries = collectTocEntries();
        tocState.entries = entries;
        if (!entries.length) {
            removeToc();
            return;
        }
        renderToc(entries);
        syncTocActive();
    }

    function scheduleTocScan() {
        if (tocState.scanTimer) return;
        const elapsed = Date.now() - tocState.lastScanAt;
        tocState.scanTimer = setTimeout(() => {
            tocState.scanTimer = 0;
            tocState.lastScanAt = Date.now();
            scanToc();
        }, Math.max(0, 120 - elapsed));
    }

    function syncTocActive() {
        tocState.activeScheduled = false;
        if (!tocState.rail || !tocState.rail.isConnected || !tocState.entries.length) return;

        const scroller = getChatScroller(tocState.entries[0].anchor);
        const viewport = getScrollerViewport(scroller);
        const readingLine = viewport.top + viewport.height * 0.35;
        const connectedIndexes = [];
        tocState.entries.forEach((entry, index) => {
            if (entry.anchor.isConnected) connectedIndexes.push(index);
        });
        let low = 0;
        let high = connectedIndexes.length - 1;
        let activeOrdinal = -1;
        while (low <= high) {
            const mid = (low + high) >> 1;
            const entry = tocState.entries[connectedIndexes[mid]];
            if (entry.anchor.getBoundingClientRect().top <= readingLine) {
                activeOrdinal = mid;
                low = mid + 1;
            } else {
                high = mid - 1;
            }
        }
        const activeIndex = activeOrdinal >= 0 ? connectedIndexes[activeOrdinal] : 0;

        if (activeIndex !== tocState.activeIndex) {
            tocState.activeIndex = activeIndex;
            tocState.rail.querySelectorAll('.gemini-toc-tick, .gemini-toc-item').forEach((el) => {
                el.toggleAttribute('data-active', Number(el.dataset.index) === activeIndex);
            });
        }

        const activeItem = tocState.rail.querySelector('.gemini-toc-item[data-active]');
        const list = tocState.rail.querySelector('.gemini-toc-list');
        if (activeItem && list) {
            const li = activeItem.closest('li');
            if (li) {
                const liRect = li.getBoundingClientRect();
                const listRect = list.getBoundingClientRect();
                if (liRect.top < listRect.top || liRect.bottom > listRect.bottom) {
                    list.scrollTop += liRect.top - listRect.top - list.clientHeight / 2 + liRect.height / 2;
                }
            }
        }
    }

    function scheduleTocActiveSync() {
        if (tocState.activeScheduled) return;
        tocState.activeScheduled = true;
        requestAnimationFrame(syncTocActive);
    }

    function applyTocState() {
        ensureStyle('gemini-toc-style', tocState.enabled ? TOC_STYLES : '');
        if (!tocState.enabled) removeToc();
        else scheduleTocScan();
    }


    function setupTocToggle() {
        registerMenu(`右侧对话 ToC：${tocState.enabled ? '开' : '关'}`, () => {
            tocState.enabled = !tocState.enabled;
            writePref(TOC_STORAGE_KEY, tocState.enabled);
            applyTocState();
            refreshAllMenus();
        });
    }

    // ==================== Automatic message queue ====================
    const QUEUE_HOST_ID = 'gemini-message-queue';
    const QUEUE_MUTATION_QUIET_MS = 1200;
    const QUEUE_MANUAL_SEND_GRACE_MS = 1500;
    const QUEUE_RETRY_DELAY_MS = 2500;
    const SEND_LABEL_RE = /send|submit|发送|傳送|送信|보내/i;
    const STOP_LABEL_RE = /stop|cancel|停止|取消|중지/i;

    const QUEUE_STYLES = `
        ${TOC_THEME_STYLES}
        #${QUEUE_HOST_ID} {
            width: 100%;
            box-sizing: border-box;
            margin: 0 auto 6px;
            padding: 5px 7px;
            border: 1px solid ${TOC_BORDER};
            border-radius: 12px;
            background: ${TOC_SURFACE};
            color: ${TOC_FG};
            box-shadow: 0 2px 10px rgba(0, 0, 0, .06);
            font-family: "Google Sans Text", "Google Sans", Roboto, Arial, sans-serif;
            font-size: 12.5px;
        }
        #${QUEUE_HOST_ID} .gemini-queue-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin-bottom: 2px;
            padding: 0 2px 3px;
            color: ${TOC_FG_DIM};
            font-size: 11.5px;
            line-height: 1.25;
        }
        #${QUEUE_HOST_ID} .gemini-queue-status {
            display: inline-flex;
            align-items: center;
            min-width: 0;
            gap: 6px;
        }
        #${QUEUE_HOST_ID} .gemini-queue-status::before {
            content: "";
            flex: 0 0 auto;
            width: 6px;
            height: 6px;
            border-radius: 999px;
            background: ${TOC_ACCENT};
            opacity: .78;
        }
        #${QUEUE_HOST_ID} .gemini-queue-clear {
            flex: 0 0 auto;
            padding: 3px 8px;
            border: 0;
            border-radius: 999px;
            background: transparent;
            color: inherit;
            cursor: pointer;
            font: inherit;
        }
        #${QUEUE_HOST_ID} .gemini-queue-clear:hover {
            background: ${TOC_HOVER};
            color: ${TOC_FG};
        }
        #${QUEUE_HOST_ID} .gemini-queue-list {
            display: flex;
            flex-direction: column;
            gap: 1px;
            max-height: 140px;
            overflow-y: auto;
            scrollbar-width: thin;
        }
        #${QUEUE_HOST_ID} .gemini-queue-item {
            display: flex;
            align-items: center;
            gap: 4px;
            min-height: 28px;
            padding: 2px 3px 2px 6px;
            border-radius: 8px;
            background: transparent;
        }
        #${QUEUE_HOST_ID} .gemini-queue-item:hover {
            background: ${TOC_HOVER};
        }
        #${QUEUE_HOST_ID} .gemini-queue-text {
            flex: 1 1 auto;
            min-width: 0;
            display: -webkit-box;
            overflow: hidden;
            color: ${TOC_FG};
            text-align: left;
            white-space: pre-wrap;
            overflow-wrap: anywhere;
            -webkit-line-clamp: 1;
            -webkit-box-orient: vertical;
            line-height: 1.35;
        }
        #${QUEUE_HOST_ID} .gemini-queue-steer {
            flex: 0 0 auto;
            width: 24px;
            height: 24px;
            padding: 0 0 1px 1px;
            border: 0;
            border-radius: 999px;
            background: transparent;
            color: ${TOC_ACCENT};
            cursor: pointer;
            font: inherit;
            line-height: 1;
            opacity: .72;
        }
        #${QUEUE_HOST_ID} .gemini-queue-item:hover .gemini-queue-steer,
        #${QUEUE_HOST_ID} .gemini-queue-steer:focus-visible {
            opacity: 1;
        }
        #${QUEUE_HOST_ID} .gemini-queue-steer:hover {
            background: ${TOC_ACTIVE_BG};
        }
        #${QUEUE_HOST_ID} .gemini-queue-steer:disabled {
            cursor: default;
            opacity: .32;
        }
        #${QUEUE_HOST_ID} .gemini-queue-delete {
            flex: 0 0 auto;
            width: 24px;
            height: 24px;
            padding: 0;
            border: 0;
            border-radius: 999px;
            background: transparent;
            color: ${TOC_FG_DIM};
            cursor: pointer;
            font: inherit;
            line-height: 1;
            opacity: .58;
        }
        #${QUEUE_HOST_ID} .gemini-queue-item:hover .gemini-queue-delete,
        #${QUEUE_HOST_ID} .gemini-queue-delete:focus-visible {
            opacity: 1;
        }
        #${QUEUE_HOST_ID} .gemini-queue-delete:hover {
            background: ${TOC_HOVER};
            color: ${TOC_FG};
        }
    `;

    const queueState = {
        enabled: readPref(QUEUE_STORAGE_KEY, DEFAULT_QUEUE_ENABLED),
        queues: new Map(),
        href: location.href,
        nextId: 1,
        host: null,
        pumping: false,
        steering: false,
        pumpTimer: 0,
        monitorTimer: 0,
        nextAttemptAt: 0,
        lastResponseMutationAt: -1e9,
        lastManualSendAt: -1e9,
        lastSendIntentAt: -1e9,
        lastSendIntentHref: '',
        renderSignature: '',
    };

    function conversationKeyForHref(href) {
        try {
            const url = new URL(href, location.origin);
            return `${url.pathname}${url.search}`;
        } catch {
            return href || '';
        }
    }

    function currentConversationKey() {
        return conversationKeyForHref(location.href);
    }

    function getCurrentQueueItems(create = false) {
        const key = currentConversationKey();
        let items = queueState.queues.get(key);
        if (!items && create) {
            items = [];
            queueState.queues.set(key, items);
        }
        return items || [];
    }

    function hasAnyQueuedItems() {
        for (const items of queueState.queues.values()) {
            if (items.length) return true;
        }
        return false;
    }

    function syncQueueRoute() {
        if (queueState.href === location.href) return;
        const fromHref = queueState.href;
        const toHref = location.href;
        queueState.href = toHref;

        // The first prompt often navigates /app -> /app/<id> after messages have
        // already been queued. Move that queue instead of leaving it behind.
        const recentSendIntent = performance.now() - queueState.lastSendIntentAt < SEND_ARM_MS
            && isExpectedSendNavigation(queueState.lastSendIntentHref || fromHref, toHref);
        if (isExpectedSendNavigation(fromHref, toHref) && recentSendIntent) {
            const fromKey = conversationKeyForHref(fromHref);
            const toKey = conversationKeyForHref(toHref);
            const moving = queueState.queues.get(fromKey);
            if (moving && moving.length) {
                const existing = queueState.queues.get(toKey) || [];
                queueState.queues.set(toKey, existing.concat(moving));
                queueState.queues.delete(fromKey);
            }
        }
        renderQueue();
        scheduleQueuePump(100);
    }

    function isVisibleElement(el) {
        if (!el || !el.isConnected) return false;
        if (!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)) return false;
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.opacity !== '0';
    }

    function getComposerEditor() {
        const selectors = [
            'input-area-v2 rich-textarea .ql-editor[contenteditable="true"]',
            'rich-textarea .ql-editor[contenteditable="true"]',
            'input-area-v2 .ql-editor[contenteditable="true"]',
            '.ql-editor[contenteditable="true"]',
            'input-area-v2 [contenteditable="true"]',
            '[contenteditable="true"][role="textbox"]',
            'textarea',
        ];
        for (const selector of selectors) {
            const matches = Array.from(document.querySelectorAll(selector)).filter((node) => node.isConnected);
            const visible = matches.find((node) => isVisibleElement(node));
            if (visible) return visible;
            if (matches.length) return matches[0];
        }
        return null;
    }

    function getComposerHost(editor = getComposerEditor()) {
        if (!editor) return null;
        return editor.closest('input-area-v2, .input-area-container, input-container, form, [class*="input-area"], [class*="input-container"]')
            || editor.parentElement;
    }

    function normalizePromptText(text) {
        return (text || '')
            .replace(/\r\n?/g, '\n')
            .replace(/[\u200b\ufeff]/g, '')
            .trim();
    }

    function getComposerText(editor = getComposerEditor()) {
        if (!editor) return '';
        if ('value' in editor) return normalizePromptText(editor.value);
        return normalizePromptText(editor.innerText || editor.textContent || '');
    }

    function emitEditorInput(editor, text) {
        try {
            editor.dispatchEvent(new InputEvent('input', {
                bubbles: true,
                cancelable: true,
                inputType: 'insertText',
                data: text,
            }));
        } catch {
            editor.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        }
        editor.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function selectEditorContents(editor) {
        const selection = window.getSelection();
        if (!selection || !editor.isContentEditable) return false;
        const range = document.createRange();
        range.selectNodeContents(editor);
        selection.removeAllRanges();
        selection.addRange(range);
        return true;
    }

    function writeContentEditableText(editor, text) {
        editor.textContent = '';
        const lines = text.split('\n');
        lines.forEach((line, index) => {
            if (index) editor.appendChild(document.createElement('br'));
            if (line) editor.appendChild(document.createTextNode(line));
        });
    }

    function setComposerText(editor, text) {
        if (!editor) return false;
        if ('value' in editor) {
            const proto = editor.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(editor, text);
            else editor.value = text;
            if ('selectionStart' in editor) editor.selectionStart = editor.selectionEnd = editor.value.length;
            emitEditorInput(editor, text);
            return true;
        }

        const richTextarea = editor.closest('rich-textarea');
        const quill = richTextarea && richTextarea.__quill;
        editor.focus({ preventScroll: true });
        if (quill && typeof quill.setText === 'function') {
            try {
                quill.setText(text, 'user');
                if (typeof quill.setSelection === 'function') quill.setSelection(text.length, 0);
                if ('value' in richTextarea) richTextarea.value = text;
                emitEditorInput(editor, text);
                richTextarea.dispatchEvent(new Event('input', { bubbles: true }));
                return true;
            } catch {
                /* fall through to contenteditable editing */
            }
        }

        const hadSelection = selectEditorContents(editor);
        let inserted = false;
        if (hadSelection) {
            try {
                document.execCommand('delete', false);
                inserted = text ? document.execCommand('insertText', false, text) : true;
            } catch {
                inserted = false;
            }
        }
        if (!inserted || normalizePromptText(editor.innerText || editor.textContent) !== normalizePromptText(text)) {
            writeContentEditableText(editor, text);
        }
        emitEditorInput(editor, text);
        return true;
    }

    function clearComposer(editor = getComposerEditor()) {
        if (!editor) return;
        setComposerText(editor, '');
    }

    function composerHasAttachments(editor = getComposerEditor()) {
        const host = getComposerHost(editor);
        if (!host) return false;
        return !!host.querySelector(
            'attachment, file-preview, [class*="attachment"], [class*="file-upload"], [data-test-id*="attachment"], [data-testid*="attachment"], img'
        );
    }

    function hasComposerPayload(editor = getComposerEditor()) {
        return !!(getComposerText(editor) || composerHasAttachments(editor));
    }

    function controlText(el) {
        return [
            el.getAttribute('aria-label'),
            el.getAttribute('title'),
            el.getAttribute('mattooltip'),
            el.getAttribute('data-test-id'),
            el.getAttribute('data-testid'),
            el.getAttribute('class'),
            el.textContent,
        ].filter(Boolean).join(' ');
    }

    function isControlDisabled(el) {
        return !!(el.disabled || (el.getAttribute('aria-disabled') || '').toLowerCase() === 'true');
    }

    function isSendControl(el) {
        if (!el) return false;
        const label = controlText(el);
        if (STOP_LABEL_RE.test(label)) return false;
        return SEND_LABEL_RE.test(label)
            || !!el.closest('.send-button, .send-button-container, [data-test-id*="send"], [data-testid*="send"]');
    }

    function getSendButton() {
        const selectors = [
            'button[data-test-id="send-button"]',
            'button[data-testid="send-button"]',
            'button.send-button',
            'gem-icon-button[class*="send-button"]',
            '[role="button"][data-test-id*="send"]',
            '[role="button"][data-testid*="send"]',
            'button[aria-label*="Send" i]',
            'button[aria-label*="发送" i]',
            '[role="button"][aria-label*="Send" i]',
        ];
        const candidates = [];
        const host = getComposerHost();
        if (host) candidates.push(...host.querySelectorAll('button, [role="button"], gem-icon-button'));
        selectors.forEach((selector) => candidates.push(...document.querySelectorAll(selector)));
        const matches = candidates.filter((el) => isVisibleElement(el) && !el.closest(`#${QUEUE_HOST_ID}`) && isSendControl(el));
        return matches.find((el) => el.tagName === 'BUTTON' && !isControlDisabled(el))
            || matches.find((el) => el.tagName === 'BUTTON')
            || matches.find((el) => !isControlDisabled(el))
            || matches[0]
            || null;
    }

    function getStopButton() {
        const selectors = [
            'button[data-test-id="stop-button"]',
            'button[data-testid="stop-button"]',
            'button.stop-button',
            'gem-icon-button[class*="stop-button"]',
            'button[aria-label*="Stop" i]',
            'button[aria-label*="停止" i]',
            '[role="button"][aria-label*="Stop" i]',
            '[role="button"][aria-label*="停止" i]',
        ];
        const candidates = [];
        selectors.forEach((selector) => candidates.push(...document.querySelectorAll(selector)));
        const host = getComposerHost();
        if (host) candidates.push(...host.querySelectorAll('button, [role="button"], gem-icon-button'));
        const matches = candidates.filter((el) => isVisibleElement(el) && !el.closest(`#${QUEUE_HOST_ID}`) && STOP_LABEL_RE.test(controlText(el)));
        return matches.find((el) => el.tagName === 'BUTTON') || matches[0] || null;
    }

    function hasVisibleBusyIndicator() {
        const nodes = document.querySelectorAll(
            'main model-response [aria-busy="true"], main model-response [role="progressbar"], main model-response mat-progress-bar, main model-response mat-progress-spinner, main model-response .mdc-linear-progress, main model-response .mat-mdc-progress-spinner'
        );
        return Array.from(nodes).some(isVisibleElement);
    }

    function isGeminiGenerating() {
        const now = performance.now();
        if (getStopButton()) return true;
        if (hasVisibleBusyIndicator()) return true;
        if (now - queueState.lastResponseMutationAt < QUEUE_MUTATION_QUIET_MS) return true;
        if (now - queueState.lastManualSendAt < QUEUE_MANUAL_SEND_GRACE_MS) return true;
        return false;
    }

    function removeQueueHost() {
        if (queueState.host) {
            queueState.host.remove();
            queueState.host = null;
        }
        queueState.renderSignature = '';
    }

    function ensureQueueHost() {
        const inputArea = document.querySelector('input-area-v2');
        const editor = getComposerEditor();
        let parent = null;
        let before = null;
        if (inputArea && inputArea.parentElement) {
            parent = inputArea.parentElement;
            before = inputArea;
        } else if (editor) {
            const composerHost = getComposerHost(editor);
            if (composerHost && composerHost.parentElement) {
                parent = composerHost.parentElement;
                before = composerHost;
            } else {
                parent = editor.parentElement;
                before = editor;
            }
        }
        if (!parent) return null;

        if (!queueState.host) {
            queueState.host = document.createElement('div');
            queueState.host.id = QUEUE_HOST_ID;
            queueState.host.contentEditable = 'false';
        }
        if (queueState.host.parentElement !== parent || queueState.host.nextSibling !== before) {
            parent.insertBefore(queueState.host, before);
        }
        return queueState.host;
    }

    function deleteQueueItem(id) {
        const items = getCurrentQueueItems(false);
        const index = items.findIndex(item => item.id === id);
        if (index >= 0) items.splice(index, 1);
        renderQueue();
    }

    function renderQueue() {
        const items = getCurrentQueueItems(false);
        if (!queueState.enabled || !items.length) {
            removeQueueHost();
            return;
        }
        const host = ensureQueueHost();
        if (!host) return;
        const generating = isGeminiGenerating();
        const signature = JSON.stringify([
            currentConversationKey(),
            items.map(item => [item.id, item.text]),
            queueState.steering,
            queueState.pumping,
            generating,
        ]);
        if (signature === queueState.renderSignature && host.childElementCount) return;
        queueState.renderSignature = signature;
        host.textContent = '';

        const header = document.createElement('div');
        header.className = 'gemini-queue-header';
        const status = document.createElement('span');
        status.className = 'gemini-queue-status';
        const stateText = queueState.steering
            ? `待发 ${items.length} · 插队中`
            : queueState.pumping ? `待发 ${items.length} · 发送中` : `待发 ${items.length}`;
        status.textContent = stateText;
        header.appendChild(status);

        const clear = document.createElement('button');
        clear.type = 'button';
        clear.className = 'gemini-queue-clear';
        clear.textContent = '清空';
        clear.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            items.length = 0;
            renderQueue();
        });
        header.appendChild(clear);
        host.appendChild(header);

        const list = document.createElement('div');
        list.className = 'gemini-queue-list';
        items.forEach((item) => {
            const row = document.createElement('div');
            row.className = 'gemini-queue-item';

            const text = document.createElement('div');
            text.className = 'gemini-queue-text';
            text.textContent = item.text;
            text.title = item.text;
            row.appendChild(text);

            const steer = document.createElement('button');
            steer.type = 'button';
            steer.className = 'gemini-queue-steer';
            steer.textContent = '➤';
            steer.title = '立即插队发送';
            steer.setAttribute('aria-label', '立即插队发送');
            steer.disabled = queueState.steering || queueState.pumping;
            steer.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                steerQueueItem(item.id);
            });
            row.appendChild(steer);

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'gemini-queue-delete';
            del.textContent = '×';
            del.title = '移除';
            del.setAttribute('aria-label', '移除');
            del.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                deleteQueueItem(item.id);
            });
            row.appendChild(del);
            list.appendChild(row);
        });
        host.appendChild(list);
    }

    function shouldQueueComposerInput() {
        if (!queueState.enabled) return false;
        const editor = getComposerEditor();
        if (!editor || !hasComposerPayload(editor) || composerHasAttachments(editor)) return false;
        return getCurrentQueueItems(false).length > 0 || isGeminiGenerating();
    }

    function enqueueComposerDraft() {
        const editor = getComposerEditor();
        const text = getComposerText(editor);
        if (!editor || !text || composerHasAttachments(editor)) return false;
        const items = getCurrentQueueItems(true);
        items.push({ id: queueState.nextId++, text });
        clearComposer(editor);
        renderQueue();
        ensureQueueMonitor();
        scheduleQueuePump(0);
        return true;
    }

    async function waitUntil(check, timeoutMs, intervalMs = 100) {
        const deadline = performance.now() + timeoutMs;
        while (performance.now() <= deadline) {
            try {
                if (check()) return true;
            } catch {
                /* retry until timeout */
            }
            await sleep(intervalMs);
        }
        return false;
    }

    function dispatchEnterKey(editor) {
        const init = {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
        };
        editor.dispatchEvent(new KeyboardEvent('keydown', init));
        editor.dispatchEvent(new KeyboardEvent('keypress', init));
        editor.dispatchEvent(new KeyboardEvent('keyup', init));
    }

    function restoreDraftAfterQueuedSend(editor, draft, sentText = '') {
        if (!draft) return;
        let attempts = 0;
        const restore = () => {
            attempts += 1;
            const target = editor && editor.isConnected && isVisibleElement(editor) ? editor : getComposerEditor();
            if (!target) return;
            const current = getComposerText(target);
            if (!current) {
                setComposerText(target, draft);
                return;
            }
            if (sentText && current === normalizePromptText(sentText) && attempts < 12) {
                setTimeout(restore, 140);
            }
        };
        setTimeout(restore, 160);
    }

    async function attemptSendPrompt(editor, text, startHref, beforeSend) {
        const expectedQueryText = normalizeText(text);
        const countMatchingQueries = () => getUserQueries()
            .filter(query => extractUserQueryText(query) === expectedQueryText)
            .length;
        const baselineMatchCount = countMatchingQueries();
        if (!editor || !editor.isConnected || !isVisibleElement(editor)) {
            editor = getComposerEditor() || editor;
        }
        if (!editor) throw new Error('Composer unavailable');
        setComposerText(editor, text);
        const populated = normalizePromptText(getComposerText(editor)) === normalizePromptText(text);
        const sendReady = await waitUntil(() => {
            const button = getSendButton();
            return button && !isControlDisabled(button);
        }, 1600, 100);

        if (location.href !== startHref && !isExpectedSendNavigation(startHref, location.href)) throw new Error('conversation changed before prompt send');
        if (beforeSend && !beforeSend()) return 'cancelled';
        if (sendReady) {
            getSendButton().click();
        } else {
            dispatchEnterKey(editor);
            if (editor.form && typeof editor.form.requestSubmit === 'function') editor.form.requestSubmit();
        }

        const sendStarted = () => {
            if (countMatchingQueries() > baselineMatchCount) return true;
            // Gemini clears the composer only after accepting the prompt. This is a
            // necessary fallback because user-query markup can lag or change shape
            // even though the send itself already succeeded.
            const currentEditor = editor && editor.isConnected ? editor : getComposerEditor();
            if (populated && currentEditor && !getComposerText(currentEditor)) return true;
            return !!(getStopButton() || hasVisibleBusyIndicator());
        };
        let started = await waitUntil(sendStarted, sendReady ? 1400 : 3600, 100);
        if (!started && sendReady) {
            const currentEditor = editor && editor.isConnected ? editor : getComposerEditor();
            if (currentEditor && normalizePromptText(getComposerText(currentEditor)) === normalizePromptText(text)) {
                dispatchEnterKey(currentEditor);
                started = await waitUntil(sendStarted, 2400, 100);
            }
        }
        if (!started) throw new Error('prompt did not start');
        return 'started';
    }

    async function pumpQueue() {
        if (queueState.pumping || queueState.steering || !queueState.enabled) return;
        syncQueueRoute();
        const items = getCurrentQueueItems(false);
        if (!items.length || performance.now() < queueState.nextAttemptAt) return;
        if (isGeminiGenerating()) {
            renderQueue();
            return;
        }

        const item = items[0];
        const editor = getComposerEditor();
        if (!item || !editor) return;
        queueState.pumping = true;
        renderQueue();

        const startHref = location.href;
        const savedDraft = getComposerText(editor);
        try {
            const result = await attemptSendPrompt(editor, item.text, startHref, () => items[0] === item);
            if (result === 'cancelled') {
                if (getComposerText(editor) === item.text) setComposerText(editor, savedDraft === item.text ? '' : savedDraft);
                return;
            }

            const index = items.indexOf(item);
            if (index >= 0) items.splice(index, 1);
            queueState.nextAttemptAt = 0;
            restoreDraftAfterQueuedSend(editor, savedDraft === item.text ? '' : savedDraft, item.text);
        } catch {
            queueState.nextAttemptAt = performance.now() + QUEUE_RETRY_DELAY_MS;
            try {
                if (getComposerText(editor) === item.text) setComposerText(editor, savedDraft === item.text ? '' : savedDraft);
            } catch {
                /* best-effort editor restore */
            }
        } finally {
            queueState.pumping = false;
            renderQueue();
            if (getCurrentQueueItems(false).length) scheduleQueuePump(500);
        }
    }

    async function stopCurrentGeneration() {
        const stopButton = getStopButton();
        if (!stopButton) return waitUntil(() => !isGeminiGenerating(), 3000, 120);
        stopButton.click();
        return waitUntil(() => !isGeminiGenerating(), 8000, 120);
    }

    async function steerPromptText(text, sourceItem = null) {
        const editor = getComposerEditor();
        if (!editor || !text || queueState.steering || queueState.pumping || !queueState.enabled) return false;
        const items = getCurrentQueueItems(false);
        if (sourceItem && !items.includes(sourceItem)) return false;

        queueState.steering = true;
        renderQueue();
        const startHref = location.href;
        const savedDraft = getComposerText(editor);
        try {
            if (isGeminiGenerating()) {
                const stopped = await stopCurrentGeneration();
                if (!stopped) throw new Error('current generation did not stop');
            }
            if (location.href !== startHref && !isExpectedSendNavigation(startHref, location.href)) throw new Error('conversation changed before steer send');
            const result = await attemptSendPrompt(editor, text, startHref, () => (
                !sourceItem || items.includes(sourceItem)
            ));
            if (result !== 'started') {
                if (getComposerText(editor) === text) setComposerText(editor, savedDraft === text ? '' : savedDraft);
                return false;
            }

            if (sourceItem) {
                const index = items.indexOf(sourceItem);
                if (index >= 0) items.splice(index, 1);
                restoreDraftAfterQueuedSend(editor, savedDraft === text ? '' : savedDraft, text);
            }
            queueState.nextAttemptAt = 0;
            return true;
        } catch {
            try {
                if (!getComposerText(editor) || getComposerText(editor) === text) {
                    setComposerText(editor, sourceItem ? savedDraft : (savedDraft || text));
                }
            } catch {
                /* best-effort editor restore */
            }
            return false;
        } finally {
            queueState.steering = false;
            renderQueue();
            if (getCurrentQueueItems(false).length) scheduleQueuePump(500);
        }
    }

    function steerQueueItem(id) {
        const item = getCurrentQueueItems(false).find(entry => entry.id === id);
        if (item) steerPromptText(item.text, item);
    }

    function shouldSteerComposerInput() {
        if (!queueState.enabled || queueState.steering || queueState.pumping) return false;
        const editor = getComposerEditor();
        if (!editor || !hasComposerPayload(editor) || composerHasAttachments(editor)) return false;
        return isGeminiGenerating();
    }

    function steerComposerDraft() {
        const editor = getComposerEditor();
        const text = getComposerText(editor);
        if (!editor || !text) return false;
        clearComposer(editor);
        Promise.resolve(steerPromptText(text, null)).then((started) => {
            if (!started) {
                const target = editor.isConnected ? editor : getComposerEditor();
                if (target && !getComposerText(target)) setComposerText(target, text);
            }
        });
        return true;
    }

    function scheduleQueuePump(delay = 250) {
        if (queueState.pumpTimer) clearTimeout(queueState.pumpTimer);
        queueState.pumpTimer = setTimeout(() => {
            queueState.pumpTimer = 0;
            pumpQueue();
        }, delay);
    }

    function ensureQueueMonitor() {
        if (queueState.monitorTimer) return;
        queueState.monitorTimer = setInterval(() => {
            syncQueueRoute();
            if (!hasAnyQueuedItems()) {
                clearInterval(queueState.monitorTimer);
                queueState.monitorTimer = 0;
                return;
            }
            renderQueue();
            scheduleQueuePump(0);
        }, 800);
    }

    function notePotentialUserSend(isTrusted = true) {
        queueState.lastSendIntentAt = performance.now();
        queueState.lastSendIntentHref = location.href;
        if (isTrusted) queueState.lastManualSendAt = queueState.lastSendIntentAt;
    }

    function applyQueueState() {
        ensureStyle('gemini-message-queue-style', queueState.enabled ? QUEUE_STYLES : '');
        renderQueue();
        if (queueState.enabled) {
            ensureQueueMonitor();
        } else {
            if (queueState.monitorTimer) clearInterval(queueState.monitorTimer);
            if (queueState.pumpTimer) clearTimeout(queueState.pumpTimer);
            queueState.monitorTimer = 0;
            queueState.pumpTimer = 0;
        }
    }

    function setupMessageQueueToggle() {
        registerMenu(`消息自动排队：${queueState.enabled ? '开' : '关'}`, () => {
            queueState.enabled = !queueState.enabled;
            writePref(QUEUE_STORAGE_KEY, queueState.enabled);
            applyQueueState();
            refreshAllMenus();
        });
    }

    // ==================== Reading-start scroll for new turns ====================
    const readingState = {
        enabled: readPref(READING_SCROLL_STORAGE_KEY, DEFAULT_READING_SCROLL_ENABLED),
        armedUntil: 0,
        armHref: '',
        baselineCount: 0,
        baselineLast: null,
        suppressUntil: 0,
        active: false,
        anchor: null,
        turn: null,
        scroller: null,
        filled: false,
        userInterrupted: false,
        startedAt: 0,
        updateScheduled: false,
        scanScheduled: false,
        scanSawUserQuery: false,
        correctionTimer: 0,
        correctionUntil: 0,
        finishTimer: 0,
        spacedTurn: null,
        anchorText: '',
        disconnectedSince: 0,
        resizeObserver: null,
        resizeNodes: new Set(),
        lastProgrammaticScroll: 0,
        lastScrollTop: 0,
        href: location.href,
    };

    const originalMinHeights = new WeakMap();

    function armReadingSendDetection() {
        if (!readingState.enabled) return;
        const queries = getUserQueries();
        readingState.armedUntil = performance.now() + SEND_ARM_MS;
        readingState.armHref = location.href;
        readingState.baselineCount = queries.length;
        readingState.baselineLast = queries[queries.length - 1] || null;
        readingState.suppressUntil = performance.now() + 2500;
    }

    function installSendDetection() {
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
            if (!isEditableTarget(event.target)) return;
            const plainEnter = !event.ctrlKey && !event.metaKey && !event.altKey;
            const steerEnter = (event.ctrlKey || event.metaKey) && !event.altKey;
            if (steerEnter && event.isTrusted && shouldSteerComposerInput() && steerComposerDraft()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                event.stopPropagation();
                return;
            }
            if (plainEnter && event.isTrusted && shouldQueueComposerInput() && enqueueComposerDraft()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                event.stopPropagation();
                return;
            }
            if (!plainEnter || !hasComposerPayload()) return;
            notePotentialUserSend(event.isTrusted);
            if (readingState.enabled) armReadingSendDetection();
        }, true);

        document.addEventListener('click', (event) => {
            const target = event.target;
            if (!target || !target.closest) return;
            if (target.closest(`#${QUEUE_HOST_ID}`)) return;
            const composer = target.closest('input-area-v2, input-container, [class*="input-area"], [class*="input-container"]');
            if (!composer) return;
            const button = target.closest('button, [role="button"], gem-icon-button, .send-button, .send-button-container, [data-test-id*="send"], [data-testid*="send"]');
            if (!button || !isSendControl(button)) return;
            if (event.isTrusted && shouldQueueComposerInput() && enqueueComposerDraft()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                event.stopPropagation();
                return;
            }
            if (!hasComposerPayload()) return;
            notePotentialUserSend(event.isTrusted);
            if (readingState.enabled) armReadingSendDetection();
        }, true);
    }

    function restoreSpacedTurn() {
        const turn = readingState.spacedTurn;
        if (!turn) return;
        turn.style.minHeight = originalMinHeights.get(turn) || '';
        readingState.spacedTurn = null;
    }

    function applyReadingMinHeight() {
        const { anchor, turn, scroller } = readingState;
        if (!anchor || !turn || !scroller || !anchor.isConnected || !turn.isConnected) return;
        if (readingState.spacedTurn && readingState.spacedTurn !== turn) restoreSpacedTurn();
        if (!originalMinHeights.has(turn)) originalMinHeights.set(turn, turn.style.minHeight);

        const viewport = getScrollerViewport(scroller);
        const turnRect = turn.getBoundingClientRect();
        const anchorRect = anchor.getBoundingClientRect();
        const anchorOffset = Math.max(0, anchorRect.top - turnRect.top);
        const desired = Math.ceil(viewport.height + anchorOffset + 8);
        const computedMin = parseFloat(getComputedStyle(turn).minHeight) || 0;
        turn.style.minHeight = `${Math.max(desired, computedMin)}px`;
        readingState.spacedTurn = turn;
    }

    function getTurnContentBottom(turn, anchor) {
        let bottom = anchor ? anchor.getBoundingClientRect().bottom : 0;
        if (!turn) return bottom;
        const contentNodes = turn.querySelectorAll('model-response, message-content, structured-content-container, .response-content, .model-response-text, .markdown');
        contentNodes.forEach((node) => {
            const rect = node.getBoundingClientRect();
            if (rect.bottom > bottom) bottom = rect.bottom;
        });
        return bottom;
    }

    function finishReadingTurnIfGenerationEnded() {
        if (!readingState.active || !readingState.startedAt) return false;
        if (performance.now() - readingState.startedAt < 2500) return false;
        if (isGeminiGenerating()) return false;
        stopReadingTurn(true);
        return true;
    }

    function updateReadingPosition() {
        readingState.updateScheduled = false;
        if (!readingState.enabled || !readingState.active) return;
        if (finishReadingTurnIfGenerationEnded()) return;
        if (readingState.userInterrupted) return;
        const { anchor, turn, scroller } = readingState;
        const scrollerDisconnected = !isDocumentScroller(scroller) && !scroller.isConnected;
        const disconnected = !anchor || !turn || !scroller || !anchor.isConnected || !turn.isConnected || scrollerDisconnected;
        if (disconnected) {
            // The first send can make Angular swap the zero-state chat shell for
            // the conversation shell. Keep the state briefly so detectReadingTurn()
            // can rebind to the re-inserted copy of the same prompt.
            if (!readingState.disconnectedSince) {
                readingState.disconnectedSince = performance.now();
                return;
            }
            if (performance.now() - readingState.disconnectedSince < 5000) return;
            stopReadingTurn(true);
            return;
        }
        readingState.disconnectedSince = 0;

        applyReadingMinHeight();

        const viewport = getScrollerViewport(scroller);
        const anchorRect = anchor.getBoundingClientRect();
        const contentBottom = getTurnContentBottom(turn, anchor);
        const anchorTarget = scroller.scrollTop + anchorRect.top - viewport.top - READING_TOP_MARGIN;
        const contentBottomInScroller = scroller.scrollTop + contentBottom - viewport.top;
        const bottomTarget = contentBottomInScroller - viewport.height + READING_BOTTOM_MARGIN;

        if (!readingState.filled && contentBottom >= viewport.bottom - 8) {
            readingState.filled = true;
        }

        const target = readingState.filled
            ? Math.max(bottomTarget, anchorTarget)
            : anchorTarget;
        setScrollerTop(scroller, target);
    }

    function scheduleReadingUpdate() {
        if (!readingState.active || readingState.updateScheduled) return;
        readingState.updateScheduled = true;
        requestAnimationFrame(updateReadingPosition);
    }

    function startReadingCorrectionLoop() {
        readingState.correctionUntil = performance.now() + 4000;
        if (readingState.correctionTimer) return;
        readingState.correctionTimer = setInterval(() => {
            if (!readingState.active || performance.now() > readingState.correctionUntil) {
                clearInterval(readingState.correctionTimer);
                readingState.correctionTimer = 0;
                return;
            }
            scheduleReadingUpdate();
        }, 100);
    }

    function syncReadingResizeObserver() {
        if (!readingState.resizeObserver) {
            readingState.resizeObserver = new ResizeObserver(() => scheduleReadingUpdate());
        }
        const observer = readingState.resizeObserver;
        const wanted = new Set();
        if (readingState.turn) wanted.add(readingState.turn);
        if (readingState.anchor) wanted.add(readingState.anchor);
        const response = readingState.turn && readingState.turn.querySelector('model-response');
        if (response) wanted.add(response);

        readingState.resizeNodes.forEach((node) => {
            if (!wanted.has(node)) observer.unobserve(node);
        });
        let changed = wanted.size !== readingState.resizeNodes.size;
        if (!changed) {
            for (const node of wanted) {
                if (!readingState.resizeNodes.has(node)) {
                    changed = true;
                    break;
                }
            }
        }
        if (!changed) return;
        wanted.forEach((node) => observer.observe(node));
        readingState.resizeNodes = wanted;
    }

    function beginReadingTurn(anchor) {
        if (!readingState.enabled || !anchor) return;
        const turn = anchor.closest(CONVERSATION_SEL) || anchor;
        const scroller = getChatScroller(anchor);
        restoreSpacedTurn();

        readingState.active = true;
        readingState.anchor = anchor;
        readingState.turn = turn;
        readingState.scroller = scroller;
        readingState.filled = false;
        readingState.userInterrupted = false;
        readingState.startedAt = performance.now();
        readingState.anchorText = extractUserQueryText(anchor);
        readingState.disconnectedSince = 0;
        if (readingState.finishTimer) clearInterval(readingState.finishTimer);
        readingState.finishTimer = setInterval(() => finishReadingTurnIfGenerationEnded(), 700);
        readingState.suppressUntil = performance.now() + 4000;
        readingState.lastScrollTop = scroller.scrollTop;
        readingState.href = location.href;
        readingState.armHref = location.href;

        applyReadingMinHeight();
        syncReadingResizeObserver();
        scheduleReadingUpdate();
        startReadingCorrectionLoop();
    }

    function stopReadingTurn(restoreSpace = true) {
        readingState.active = false;
        readingState.anchor = null;
        readingState.turn = null;
        readingState.scroller = null;
        readingState.filled = false;
        readingState.userInterrupted = false;
        readingState.startedAt = 0;
        readingState.anchorText = '';
        readingState.disconnectedSince = 0;
        readingState.lastScrollTop = 0;
        if (readingState.resizeObserver) readingState.resizeObserver.disconnect();
        readingState.resizeNodes = new Set();
        if (readingState.correctionTimer) {
            clearInterval(readingState.correctionTimer);
            readingState.correctionTimer = 0;
        }
        if (readingState.finishTimer) {
            clearInterval(readingState.finishTimer);
            readingState.finishTimer = 0;
        }
        if (restoreSpace) restoreSpacedTurn();
    }

    function geminiPathname(href) {
        try {
            return new URL(href, location.origin).pathname.replace(/\/+$/, '') || '/';
        } catch {
            return '';
        }
    }

    function isNewChatPath(path) {
        return path === '/' || path === '/app';
    }

    function isConversationPath(path) {
        return /^\/app\/[^/]+/.test(path);
    }

    function isExpectedSendNavigation(fromHref, toHref) {
        const from = geminiPathname(fromHref);
        const to = geminiPathname(toHref);
        if (from === to) return true;
        if (isNewChatPath(from) && isConversationPath(to)) return true;
        // Gem/custom-entry chats can create the conversation by appending an id
        // below the entry path rather than using exactly /app -> /app/<id>.
        return from !== '/' && to.startsWith(`${from}/`);
    }

    function detectReadingTurn(sawUserQuery) {
        if (!readingState.enabled) return;

        const now = performance.now();
        // Handle the send mutation before looking at SPA navigations: Gemini can
        // navigate /app -> /app/<id> in the same task that inserts the first turn.
        const expectedSendNavigation = isExpectedSendNavigation(readingState.armHref || location.href, location.href);
        if (sawUserQuery && now <= readingState.armedUntil && expectedSendNavigation) {
            const queries = getUserQueries();
            const last = queries[queries.length - 1];
            if (!last || last === readingState.baselineLast) return;
            if (readingState.active && last === readingState.anchor) return;
            if (readingState.baselineLast && queries.length < readingState.baselineCount) return;
            if (readingState.active && readingState.anchorText) {
                // A shell replacement re-inserts the same prompt; a different latest
                // prompt is only a new send when the user re-armed detection while
                // the active prompt was the previous latest one.
                const samePrompt = extractUserQueryText(last) === readingState.anchorText;
                const consecutiveSend = readingState.baselineLast === readingState.anchor;
                if (!samePrompt && !consecutiveSend) return;
            }
            beginReadingTurn(last);
            return;
        }

        if (sawUserQuery && now <= readingState.armedUntil && !expectedSendNavigation) {
            readingState.armedUntil = 0;
            if (readingState.active) stopReadingTurn(true);
        }

        if (readingState.href !== location.href) {
            const sendNavigationCompleted = now <= readingState.armedUntil
                && isExpectedSendNavigation(readingState.armHref || readingState.href, location.href);
            readingState.href = location.href;
            if (sendNavigationCompleted) {
                readingState.armHref = location.href;
            } else {
                readingState.armedUntil = 0;
                if (readingState.active) stopReadingTurn(true);
            }
        }
    }

    function scheduleReadingScan(sawUserQuery) {
        readingState.scanSawUserQuery = readingState.scanSawUserQuery || sawUserQuery;
        if (readingState.scanScheduled) return;
        readingState.scanScheduled = true;
        setTimeout(() => {
            readingState.scanScheduled = false;
            const saw = readingState.scanSawUserQuery;
            readingState.scanSawUserQuery = false;
            detectReadingTurn(saw);
        }, 50);
    }

    function interruptReadingFollow() {
        if (!readingState.active) return;
        readingState.userInterrupted = true;
    }

    function installReadingScrollListeners() {
        document.addEventListener('scroll', (event) => {
            scheduleTocActiveSync();
            if (!readingState.active || !readingState.enabled) return;
            const target = event.target;
            if (target === readingState.scroller || target === document || target === document.scrollingElement) {
                const scroller = readingState.scroller;
                const top = scroller ? scroller.scrollTop : 0;
                const programmatic = performance.now() - readingState.lastProgrammaticScroll < 120;
                if (!programmatic && !readingState.userInterrupted && top < readingState.lastScrollTop - 2) {
                    interruptReadingFollow();
                }
                readingState.lastScrollTop = top;
                if (!readingState.userInterrupted) scheduleReadingUpdate();
            }
        }, { capture: true, passive: true });

        document.addEventListener('wheel', (event) => {
            if (!readingState.active || !readingState.scroller) return;
            if (event.target === readingState.scroller || event.target && event.target.nodeType && readingState.scroller.contains(event.target)) {
                interruptReadingFollow();
            }
        }, { capture: true, passive: true });

        document.addEventListener('touchmove', (event) => {
            if (!readingState.active || !readingState.scroller) return;
            if (event.target === readingState.scroller || event.target && event.target.nodeType && readingState.scroller.contains(event.target)) {
                interruptReadingFollow();
            }
        }, { capture: true, passive: true });

        document.addEventListener('keydown', (event) => {
            if (!readingState.active || isEditableTarget(event.target)) return;
            if (['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(event.key)) {
                interruptReadingFollow();
            }
        }, true);

        document.addEventListener('pointerdown', (event) => {
            if (!readingState.active || !readingState.scroller || event.target !== readingState.scroller) return;
            const rect = readingState.scroller.getBoundingClientRect();
            const scrollbarWidth = readingState.scroller.offsetWidth - readingState.scroller.clientWidth;
            if (scrollbarWidth > 0 && event.clientX >= rect.right - scrollbarWidth - 2) {
                interruptReadingFollow();
            }
        }, true);

        window.addEventListener('resize', () => {
            updateTocTickDensity();
            if (!readingState.active) return;
            applyReadingMinHeight();
            scheduleReadingUpdate();
        }, { passive: true });
    }

    function isGeminiScrollerElement(el) {
        return !!(el && el.nodeType === Node.ELEMENT_NODE && el.matches && el.matches(CHAT_SCROLLER_SEL));
    }

    function isMessageScrollTarget(el) {
        try {
            if (!el) return false;
            if (readingState.active && readingState.turn) {
                return readingState.turn.contains(el) || el.contains && el.contains(readingState.turn);
            }
            return !!(el.closest && el.closest(`${USER_QUERY_SEL}, model-response, ${CONVERSATION_SEL}`));
        } catch {
            return false;
        }
    }

    function shouldSuppressNativeScroll() {
        if (!readingState.enabled) return false;
        const now = performance.now();
        if (now < readingState.suppressUntil) return true;
        return readingState.active && !readingState.filled && !readingState.userInterrupted;
    }

    function patchScrollMethods(win) {
        try {
            const proto = win && win.Element && win.Element.prototype;
            if (!proto || proto.__geminiReadingScrollPatch) return;
            const nativeScrollIntoView = proto.scrollIntoView;
            const nativeScrollTo = proto.scrollTo;
            const nativeScrollBy = proto.scrollBy;
            const nativeScroll = proto.scroll;

            Object.defineProperty(proto, '__geminiReadingScrollPatch', {
                value: true,
                configurable: true,
            });

            if (typeof nativeScrollIntoView === 'function') {
                Object.defineProperty(proto, 'scrollIntoView', {
                    configurable: true,
                    writable: true,
                    value: function(...args) {
                        if (shouldSuppressNativeScroll() && isMessageScrollTarget(this)) return;
                        return nativeScrollIntoView.apply(this, args);
                    },
                });
            }

            const wrapScrollerMethod = (nativeFn) => function(...args) {
                if (shouldSuppressNativeScroll() && (this === readingState.scroller || isGeminiScrollerElement(this))) return;
                return nativeFn.apply(this, args);
            };
            if (typeof nativeScrollTo === 'function') {
                Object.defineProperty(proto, 'scrollTo', {
                    configurable: true,
                    writable: true,
                    value: wrapScrollerMethod(nativeScrollTo),
                });
            }
            if (typeof nativeScrollBy === 'function') {
                Object.defineProperty(proto, 'scrollBy', {
                    configurable: true,
                    writable: true,
                    value: wrapScrollerMethod(nativeScrollBy),
                });
            }
            if (typeof nativeScroll === 'function') {
                Object.defineProperty(proto, 'scroll', {
                    configurable: true,
                    writable: true,
                    value: wrapScrollerMethod(nativeScroll),
                });
            }
        } catch {
            /* best-effort page hook only */
        }
    }

    function installScrollPatches() {
        patchScrollMethods(window);
        try {
            if (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow !== window) {
                patchScrollMethods(unsafeWindow);
            }
        } catch {
            /* unsafeWindow is best-effort in script sandboxes */
        }
    }



    setProgrammaticScrollHook((clamped) => {
        readingState.lastProgrammaticScroll = performance.now();
        readingState.lastScrollTop = clamped;
    });

    function setupReadingScrollToggle() {
        registerMenu(`新消息阅读起点：${readingState.enabled ? '开' : '关'}`, () => {
            readingState.enabled = !readingState.enabled;
            writePref(READING_SCROLL_STORAGE_KEY, readingState.enabled);
            if (!readingState.enabled) {
                readingState.armedUntil = 0;
                readingState.suppressUntil = 0;
                stopReadingTurn(true);
            }
            refreshAllMenus();
        });
    }

    // ==================== Persistent model / thinking level ====================
    const MODEL_PREF_HOST_ID = 'gemini-model-pref';
    const MODEL_MENU_BUTTON_SEL = '[data-test-id="bard-mode-menu-button"]';
    const MODEL_MODE_ITEM_SEL = 'gem-menu-item[role="menuitemradio"][data-mode-id]';
    const MODEL_LEVEL_ITEM_SEL = 'gem-menu-item[role="menuitemradio"]:not([data-mode-id])';
    const MODEL_THINKING_TRIGGER_SEL = 'gem-menu-item[value="thinking_level"]';

    const MODEL_PREF_STYLES = `
        #${MODEL_PREF_HOST_ID} {
            --gmp-fg: #1f1f1f;
            --gmp-fg-dim: rgba(31, 31, 31, .64);
            --gmp-surface: rgba(255, 255, 255, .97);
            --gmp-border: rgba(31, 31, 31, .13);
            --gmp-hover: rgba(31, 31, 31, .06);
            --gmp-active-bg: rgba(11, 87, 208, .1);
            --gmp-accent: #0b57d0;
            position: fixed;
            right: 14px;
            bottom: 14px;
            z-index: 70;
            width: max-content;
            max-width: calc(100vw - 28px);
            color: var(--gmp-fg);
            color-scheme: light;
            font-family: "Google Sans Text", "Google Sans", Roboto, Arial, sans-serif;
            font-size: 13px;
        }
        body.dark-theme #${MODEL_PREF_HOST_ID} {
            --gmp-fg: #e8eaed;
            --gmp-fg-dim: rgba(232, 234, 237, .66);
            --gmp-surface: rgba(31, 33, 36, .97);
            --gmp-border: rgba(232, 234, 237, .15);
            --gmp-hover: rgba(232, 234, 237, .08);
            --gmp-active-bg: rgba(168, 199, 250, .16);
            --gmp-accent: #a8c7fa;
            color-scheme: dark;
        }
        @media (prefers-color-scheme: dark) {
            body:not(.light-theme):not(.dark-theme) #${MODEL_PREF_HOST_ID} {
                --gmp-fg: #e8eaed;
                --gmp-fg-dim: rgba(232, 234, 237, .66);
                --gmp-surface: rgba(31, 33, 36, .97);
                --gmp-border: rgba(232, 234, 237, .15);
                --gmp-hover: rgba(232, 234, 237, .08);
                --gmp-active-bg: rgba(168, 199, 250, .16);
                --gmp-accent: #a8c7fa;
                color-scheme: dark;
            }
        }
        #${MODEL_PREF_HOST_ID} .gmp-toggle {
            display: inline-flex;
            align-items: center;
            gap: 7px;
            max-width: calc(100vw - 28px);
            min-height: 34px;
            padding: 6px 11px;
            border: 1px solid var(--gmp-border);
            border-radius: 999px;
            background: var(--gmp-surface);
            color: var(--gmp-fg);
            box-shadow: 0 3px 14px rgba(0, 0, 0, .09);
            cursor: pointer;
            font: inherit;
        }
        #${MODEL_PREF_HOST_ID} .gmp-toggle::before {
            content: "";
            flex: 0 0 auto;
            width: 7px;
            height: 7px;
            border-radius: 999px;
            background: var(--gmp-accent);
            opacity: .82;
        }
        #${MODEL_PREF_HOST_ID} .gmp-toggle:hover { background: var(--gmp-hover); }
        #${MODEL_PREF_HOST_ID} .gmp-toggle-title {
            color: var(--gmp-fg-dim);
            white-space: nowrap;
        }
        #${MODEL_PREF_HOST_ID} .gmp-toggle-value {
            overflow: hidden;
            max-width: 230px;
            color: var(--gmp-fg);
            font-weight: 600;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        #${MODEL_PREF_HOST_ID}:not([data-new-chat="true"]) .gmp-toggle,
        #${MODEL_PREF_HOST_ID}[data-open="true"] .gmp-toggle { display: none; }
        #${MODEL_PREF_HOST_ID} .gmp-panel {
            position: absolute;
            right: 0;
            bottom: 0;
            width: 304px;
            max-width: calc(100vw - 28px);
            max-height: min(520px, calc(100vh - 72px));
            padding: 12px;
            overflow-y: auto;
            border: 1px solid var(--gmp-border);
            border-radius: 18px;
            background: var(--gmp-surface);
            box-shadow: 0 12px 34px rgba(0, 0, 0, .16), 0 2px 8px rgba(0, 0, 0, .08);
            box-sizing: border-box;
            scrollbar-width: thin;
        }
        #${MODEL_PREF_HOST_ID}:not([data-open="true"]) .gmp-panel { display: none; }
        #${MODEL_PREF_HOST_ID} .gmp-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin-bottom: 10px;
            font-weight: 650;
        }
        #${MODEL_PREF_HOST_ID} .gmp-close {
            width: 26px;
            height: 26px;
            padding: 0 0 1px;
            border: 0;
            border-radius: 999px;
            background: transparent;
            color: var(--gmp-fg-dim);
            cursor: pointer;
            font: inherit;
            font-size: 18px;
            line-height: 1;
        }
        #${MODEL_PREF_HOST_ID} .gmp-close:hover {
            background: var(--gmp-hover);
            color: var(--gmp-fg);
        }
        #${MODEL_PREF_HOST_ID} .gmp-check {
            display: flex;
            align-items: center;
            gap: 8px;
            margin: 2px 0 10px;
            color: var(--gmp-fg);
            cursor: pointer;
        }
        #${MODEL_PREF_HOST_ID} .gmp-check input { accent-color: var(--gmp-accent); }
        #${MODEL_PREF_HOST_ID} .gmp-field {
            display: grid;
            grid-template-columns: 72px minmax(0, 1fr);
            align-items: center;
            gap: 8px;
            margin: 8px 0;
        }
        #${MODEL_PREF_HOST_ID} .gmp-field[hidden] { display: none; }
        #${MODEL_PREF_HOST_ID} .gmp-field > span {
            color: var(--gmp-fg-dim);
            white-space: nowrap;
        }
        #${MODEL_PREF_HOST_ID} select {
            width: 100%;
            min-height: 32px;
            padding: 4px 7px;
            border: 1px solid var(--gmp-border);
            border-radius: 10px;
            background: var(--gmp-surface);
            color: var(--gmp-fg);
            color-scheme: inherit;
            font: inherit;
        }
        #${MODEL_PREF_HOST_ID} select:focus-visible,
        #${MODEL_PREF_HOST_ID} button:focus-visible {
            outline: 2px solid var(--gmp-accent);
            outline-offset: 1px;
        }
        #${MODEL_PREF_HOST_ID} .gmp-status {
            min-height: 18px;
            margin: 9px 0 10px;
            color: var(--gmp-fg-dim);
            font-size: 12px;
            line-height: 1.45;
        }
        #${MODEL_PREF_HOST_ID} .gmp-preset-desc {
            margin: -2px 0 8px 80px;
            color: var(--gmp-fg-dim);
            font-size: 11.5px;
            line-height: 1.4;
        }
        #${MODEL_PREF_HOST_ID} .gmp-actions {
            display: flex;
            justify-content: flex-end;
            gap: 8px;
        }
        #${MODEL_PREF_HOST_ID} .gmp-actions button {
            min-height: 30px;
            padding: 4px 10px;
            border: 1px solid var(--gmp-border);
            border-radius: 999px;
            background: transparent;
            color: var(--gmp-fg);
            cursor: pointer;
            font: inherit;
        }
        #${MODEL_PREF_HOST_ID} .gmp-actions button:hover { background: var(--gmp-hover); }
        #${MODEL_PREF_HOST_ID} .gmp-actions .gmp-apply {
            border-color: transparent;
            background: var(--gmp-active-bg);
            color: var(--gmp-accent);
            font-weight: 650;
        }
        @media (max-width: 640px) {
            #${MODEL_PREF_HOST_ID} {
                right: 10px;
                bottom: 10px;
            }
            #${MODEL_PREF_HOST_ID} .gmp-panel { width: min(304px, calc(100vw - 20px)); }
        }
    `;

    function defaultModelPreference() {
        return {
            enabled: true,
            modeId: '',
            modeLabel: '',
            modeSublabel: '',
            modeShort: '',
            levelIndex: null,
            levelLabel: '',
            levelSublabel: '',
            levelPreferMax: true,
            scopePreset: 'level-only',
            modeScope: 'off',
            levelScope: 'all',
        };
    }

    function readModelPreference() {
        const stored = readJsonPref(MODEL_PREF_STORAGE_KEY, null);
        const merged = Object.assign(defaultModelPreference(), stored && typeof stored === 'object' ? stored : {});
        merged.enabled = merged.enabled !== false;
        merged.levelIndex = Number.isInteger(merged.levelIndex) ? merged.levelIndex : null;
        merged.levelPreferMax = stored && typeof stored === 'object'
            ? Boolean(stored.levelPreferMax && merged.levelIndex === null)
            : true;
        merged.modeScope = normalizeModelPrefScope(merged.modeScope, 'off');
        merged.levelScope = normalizeModelPrefScope(merged.levelScope, 'all');
        merged.scopePreset = deriveModelPrefScopePreset(merged);
        if (merged.scopePreset === 'global') {
            merged.modeScope = 'all';
            merged.levelScope = 'all';
        } else if (merged.scopePreset === 'level-only') {
            merged.modeScope = 'off';
            merged.levelScope = 'all';
        } else {
            merged.modeScope = 'new';
            merged.levelScope = 'new';
        }
        return merged;
    }

    function saveModelPreference() {
        writeJsonPref(MODEL_PREF_STORAGE_KEY, modelPrefState.settings);
    }

    const modelPrefState = {
        settings: readModelPreference(),
        panelOpen: false,
        host: null,
        modes: [],
        levels: [],
        levelsModeId: '',
        scanned: false,
        scanPromise: null,
        menuChain: null,
        applying: false,
        applyAgain: false,
        applyTimer: 0,
        scanTimer: 0,
        href: location.href,
        status: '尚未读取模型选项',
        lastAutoApplyAt: 0,
        lastApplyFinishedAt: 0,
        lastApplyFailure: '',
        nativeSyncInstalled: false,
        newConversationIds: new Set(),
        manualOverrides: Object.create(null),
    };

    function normalizeModelPrefScope(value, fallback = 'all') {
        return value === 'all' || value === 'new' || value === 'off' ? value : fallback;
    }

    function deriveModelPrefScopePreset(settings) {
        if (settings.modeScope === 'all' && settings.levelScope === 'all') return 'global';
        if (settings.modeScope === 'off' && settings.levelScope === 'all') return 'level-only';
        return 'new-chat';
    }

    function hasModelPrefSelection(settings = modelPrefState.settings) {
        return !!(settings.modeId && settings.modeScope !== 'off')
            || ((settings.levelIndex !== null || settings.levelPreferMax) && settings.levelScope !== 'off');
    }

    function getGeminiConversationId(href = location.href) {
        try {
            const url = new URL(href, location.origin);
            const match = url.pathname.match(/^\/app\/([^/?#]+)/);
            return match ? decodeURIComponent(match[1]) : '';
        } catch {
            return '';
        }
    }

    function isNewChatPage(href = location.href) {
        try {
            const url = new URL(href, location.origin);
            return url.pathname === '/app' || url.pathname === '/app/';
        } catch {
            return false;
        }
    }

    function isNewChatContext() {
        if (isNewChatPage()) return true;
        const id = getGeminiConversationId();
        return !!(id && modelPrefState.newConversationIds.has(id));
    }

    function currentModelPrefConversationKey() {
        const id = getGeminiConversationId();
        if (id) return `conversation:${id}`;
        if (isNewChatPage()) return 'new-chat';
        return `path:${location.pathname}`;
    }

    function getModelPrefManualOverride() {
        return modelPrefState.manualOverrides[currentModelPrefConversationKey()] || null;
    }

    function hasModelPrefManualOverride(kind) {
        const override = getModelPrefManualOverride();
        return !!(override && override[kind]);
    }

    function markModelPrefManualOverride(kind) {
        const key = currentModelPrefConversationKey();
        const override = modelPrefState.manualOverrides[key] || { mode: false, level: false };
        override[kind] = true;
        override.updatedAt = Date.now();
        modelPrefState.manualOverrides[key] = override;
        setModelPrefStatus('检测到手动修改，本对话暂不覆盖');
        renderModelPrefPanel();
    }

    function recentSendFromNewChat() {
        const now = performance.now();
        return !!(queueState.lastSendIntentAt
            && now - queueState.lastSendIntentAt < 10000
            && isNewChatPage(queueState.lastSendIntentHref))
            || !!(readingState.armedUntil
                && now <= readingState.armedUntil
                && isNewChatPage(readingState.armHref));
    }

    function trackModelPrefRouteChange(previousHref, currentHref) {
        if (!isNewChatPage(previousHref)) return;
        const id = getGeminiConversationId(currentHref);
        if (!id) return;
        if (!recentSendFromNewChat()) return;
        modelPrefState.newConversationIds.add(id);
        const newChatOverride = modelPrefState.manualOverrides['new-chat'];
        if (newChatOverride) {
            modelPrefState.manualOverrides[`conversation:${id}`] = Object.assign({}, newChatOverride);
        }
    }

    function modelPrefScopeApplies(scope) {
        if (scope === 'off') return false;
        if (scope === 'new') return isNewChatContext();
        return true;
    }

    function shouldApplyModePreference(settings = modelPrefState.settings) {
        return !!settings.modeId
            && settings.modeScope !== 'off'
            && modelPrefScopeApplies(settings.modeScope)
            && !hasModelPrefManualOverride('mode');
    }

    function shouldApplyLevelPreference(settings = modelPrefState.settings) {
        return (settings.levelIndex !== null || settings.levelPreferMax)
            && settings.levelScope !== 'off'
            && modelPrefScopeApplies(settings.levelScope)
            && !hasModelPrefManualOverride('level');
    }

    function isPreferredLevelUnsupported(settings = modelPrefState.settings) {
        const modeIsEnforced = settings.modeId
            && settings.modeScope !== 'off'
            && modelPrefScopeApplies(settings.modeScope)
            && !hasModelPrefManualOverride('mode');
        return settings.levelIndex !== null
            && modelPrefState.scanned
            && modelPrefState.levels.length === 0
            && (!modeIsEnforced || settings.modeId === modelPrefState.levelsModeId);
    }

    function normalizeModelLabel(text) {
        return normalizeText(text).toLowerCase();
    }

    function modelDisplayName(mode) {
        if (!mode) return '';
        if (mode.short) return mode.short;
        const sublabel = normalizeText(mode.sublabel || mode.modeSublabel || '');
        if (/^\d+\s+/.test(sublabel)) return sublabel.replace(/^\d+\s+/, '');
        return normalizeText(mode.label || mode.modeLabel || '');
    }

    function modelPanelDisplayName(mode) {
        if (!mode) return '';
        // Structure-based, not language-based: the first native mode row is Auto;
        // subsequent rows use the secondary model-name line rather than the
        // localizable marketing/task description in the primary line.
        if (mode.index === 0) return normalizeText(mode.label) || modelDisplayName(mode);
        return normalizeText(mode.sublabel) || modelDisplayName(mode) || normalizeText(mode.label);
    }

    function preferredModeDisplayName(settings = modelPrefState.settings) {
        const cached = settings.modeId && modelPrefState.modes.find(mode => mode.id === settings.modeId);
        if (cached) return modelDisplayName(cached);
        const sublabel = normalizeText(settings.modeSublabel);
        return settings.modeShort || (/^\d+\s+/.test(sublabel) ? sublabel.replace(/^\d+\s+/, '') : '') || settings.modeLabel || '';
    }

    function modelPrefSummary() {
        const settings = modelPrefState.settings;
        if (!settings.enabled) return '关';
        const parts = [];
        if (settings.modeId && settings.modeScope !== 'off') parts.push(preferredModeDisplayName() || '已选模型');
        if ((settings.levelIndex !== null || settings.levelPreferMax) && settings.levelScope !== 'off' && !isPreferredLevelUnsupported()) {
            parts.push(settings.levelLabel || (settings.levelPreferMax ? '最大推理' : `Level ${settings.levelIndex + 1}`));
        }
        return parts.length ? parts.join(' · ') : '未设置';
    }

    const MODEL_PREF_PRESET_DESCRIPTIONS = {
        global: '无论新旧对话，均统一设为此处选定的模型',
        'new-chat': '只对新创建的对话生效，已有对话不受影响',
        'level-only': '不固定模型，仅在所有对话中固定推理等级',
    };

    function applyModelPrefScopePreset(preset) {
        const settings = modelPrefState.settings;
        if (preset === 'global') {
            settings.modeScope = 'all';
            settings.levelScope = 'all';
            settings.scopePreset = 'global';
        } else if (preset === 'level-only') {
            settings.modeScope = 'off';
            settings.levelScope = 'all';
            settings.scopePreset = 'level-only';
        } else {
            settings.modeScope = 'new';
            settings.levelScope = 'new';
            settings.scopePreset = 'new-chat';
        }
        saveModelPreference();
        setModelPrefStatus('应用范围已保存');
        renderModelPrefPanel();
        if (settings.enabled && hasModelPrefSelection()) applyModelPreference('scope');
    }

    function appendModelPrefOption(select, value, text, disabled = false) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = text;
        option.disabled = disabled;
        select.appendChild(option);
        return option;
    }

    function modeOptionText(mode) {
        let text = modelPanelDisplayName(mode) || mode.id;
        if (!mode.locked && mode.disabled) text += '（无权限）';
        return text;
    }

    function levelOptionText(level) {
        return level.label;
    }

    function ensureModelPrefHost() {
        if (!document.body) return null;
        if (modelPrefState.host && document.contains(modelPrefState.host)) return modelPrefState.host;
        const existing = document.getElementById(MODEL_PREF_HOST_ID);
        if (existing) {
            modelPrefState.host = existing;
            return existing;
        }
        const host = document.createElement('div');
        host.id = MODEL_PREF_HOST_ID;
        const makeEl = (tag, className, text) => {
            const el = document.createElement(tag);
            if (className) el.className = className;
            if (text !== undefined) el.textContent = text;
            return el;
        };
        const panel = makeEl('div', 'gmp-panel');
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', 'Gemini 模型固定设置');
        const header = makeEl('div', 'gmp-header');
        header.appendChild(makeEl('span', '', '模型 / 推理固定'));
        const closeButton = makeEl('button', 'gmp-close', '×');
        closeButton.type = 'button';
        closeButton.setAttribute('aria-label', '关闭');
        header.appendChild(closeButton);
        panel.appendChild(header);

        const checkLabel = makeEl('label', 'gmp-check');
        const enabledInput = makeEl('input', 'gmp-enabled');
        enabledInput.type = 'checkbox';
        checkLabel.appendChild(enabledInput);
        checkLabel.appendChild(makeEl('span', '', '启用自动应用'));
        panel.appendChild(checkLabel);

        const presetLabel = makeEl('label', 'gmp-field');
        presetLabel.appendChild(makeEl('span', '', '应用预设'));
        presetLabel.appendChild(makeEl('select', 'gmp-scope-preset'));
        panel.appendChild(presetLabel);
        panel.appendChild(makeEl('div', 'gmp-preset-desc'));

        const modeLabel = makeEl('label', 'gmp-field');
        modeLabel.appendChild(makeEl('span', '', '模型'));
        modeLabel.appendChild(makeEl('select', 'gmp-mode'));
        panel.appendChild(modeLabel);

        const levelLabel = makeEl('label', 'gmp-field');
        levelLabel.appendChild(makeEl('span', '', '推理等级'));
        levelLabel.appendChild(makeEl('select', 'gmp-level'));
        panel.appendChild(levelLabel);

        panel.appendChild(makeEl('div', 'gmp-status')).setAttribute('aria-live', 'polite');
        const actions = makeEl('div', 'gmp-actions');
        const rescanButton = makeEl('button', 'gmp-rescan', '重新读取');
        rescanButton.type = 'button';
        const applyButton = makeEl('button', 'gmp-apply', '立即应用');
        applyButton.type = 'button';
        actions.appendChild(rescanButton);
        actions.appendChild(applyButton);
        panel.appendChild(actions);

        const toggle = makeEl('button', 'gmp-toggle');
        toggle.type = 'button';
        toggle.setAttribute('aria-expanded', 'false');
        toggle.appendChild(makeEl('span', 'gmp-toggle-title', '模型固定'));
        toggle.appendChild(makeEl('strong', 'gmp-toggle-value'));
        host.appendChild(panel);
        host.appendChild(toggle);
        host.querySelector('.gmp-toggle').addEventListener('click', () => {
            modelPrefState.panelOpen = true;
            renderModelPrefPanel();
            scheduleModelOptionsScan(0);
        });
        host.querySelector('.gmp-close').addEventListener('click', () => {
            modelPrefState.panelOpen = false;
            renderModelPrefPanel();
        });
        host.querySelector('.gmp-enabled').addEventListener('change', (event) => {
            modelPrefState.settings.enabled = !!event.target.checked;
            saveModelPreference();
            setModelPrefStatus(modelPrefState.settings.enabled ? '已启用自动应用' : '已关闭自动应用');
            renderModelPrefPanel();
            if (modelPrefState.settings.enabled && hasModelPrefSelection()) applyModelPreference('panel-toggle');
        });
        host.querySelector('.gmp-scope-preset').addEventListener('change', (event) => {
            applyModelPrefScopePreset(event.target.value);
        });
        host.querySelector('.gmp-mode').addEventListener('change', (event) => {
            const id = event.target.value;
            const settings = modelPrefState.settings;
            if (!id) {
                settings.modeId = '';
                settings.modeLabel = '';
                settings.modeSublabel = '';
                settings.modeShort = '';
            } else {
                const mode = modelPrefState.modes.find(item => item.id === id);
                settings.modeId = id;
                settings.modeLabel = mode ? mode.label : '';
                settings.modeSublabel = mode ? mode.sublabel : '';
                settings.modeShort = mode ? modelDisplayName(mode) : '';
            }
            saveModelPreference();
            setModelPrefStatus('模型偏好已保存');
            renderModelPrefPanel();
            if (settings.enabled) applyModelPreference('panel');
        });
        host.querySelector('.gmp-level').addEventListener('change', (event) => {
            const value = event.target.value;
            const settings = modelPrefState.settings;
            if (value === '__unsupported__') return;
            if (value === '') {
                settings.levelIndex = null;
                settings.levelLabel = '';
                settings.levelSublabel = '';
                settings.levelPreferMax = false;
            } else {
                const index = Number.parseInt(value, 10);
                const level = modelPrefState.levels[index];
                settings.levelIndex = index;
                settings.levelLabel = level ? level.label : settings.levelLabel;
                settings.levelSublabel = level ? level.sublabel : settings.levelSublabel;
                settings.levelPreferMax = false;
            }
            saveModelPreference();
            setModelPrefStatus('推理等级偏好已保存');
            renderModelPrefPanel();
            if (settings.enabled) applyModelPreference('panel');
        });
        host.querySelector('.gmp-rescan').addEventListener('click', () => {
            scanNativeModelOptions(true).catch(() => {});
        });
        host.querySelector('.gmp-apply').addEventListener('click', () => {
            applyModelPreference('manual');
        });
        document.body.appendChild(host);
        modelPrefState.host = host;
        return host;
    }

    function renderModelPrefPanel() {
        const existingHost = modelPrefState.host || document.getElementById(MODEL_PREF_HOST_ID);
        if (!modelPrefState.panelOpen && !isNewChatPage() && !existingHost) return;
        const host = ensureModelPrefHost();
        if (!host) return;
        if (!modelPrefState.panelOpen && !isNewChatPage()) {
            host.remove();
            if (modelPrefState.host === host) modelPrefState.host = null;
            return;
        }
        const settings = modelPrefState.settings;
        host.dataset.open = modelPrefState.panelOpen ? 'true' : 'false';
        host.dataset.newChat = isNewChatPage() ? 'true' : 'false';
        host.dataset.preset = deriveModelPrefScopePreset(settings);
        const toggle = host.querySelector('.gmp-toggle');
        if (toggle) {
            toggle.setAttribute('aria-expanded', modelPrefState.panelOpen ? 'true' : 'false');
            toggle.querySelector('.gmp-toggle-value').textContent = modelPrefSummary();
        }
        host.querySelector('.gmp-enabled').checked = settings.enabled;

        const presetSelect = host.querySelector('.gmp-scope-preset');
        presetSelect.textContent = '';
        appendModelPrefOption(presetSelect, 'global', '全局固定');
        appendModelPrefOption(presetSelect, 'new-chat', '仅新对话');
        appendModelPrefOption(presetSelect, 'level-only', '仅修正推理等级');
        const preset = deriveModelPrefScopePreset(settings);
        presetSelect.value = preset;

        const presetDesc = host.querySelector('.gmp-preset-desc');
        if (presetDesc) presetDesc.textContent = MODEL_PREF_PRESET_DESCRIPTIONS[preset] || '';
        const setFieldVisible = (selector, visible) => {
            const control = host.querySelector(selector);
            const field = control && control.closest('.gmp-field');
            if (field) field.hidden = !visible;
        };
        setFieldVisible('.gmp-mode', preset === 'global' || preset === 'new-chat');
        setFieldVisible('.gmp-level', true);

        const modeSelect = host.querySelector('.gmp-mode');
        modeSelect.textContent = '';
        appendModelPrefOption(modeSelect, '', '跟随页面（不固定模型）');
        for (const mode of modelPrefState.modes) {
            if (mode.locked) continue;
            appendModelPrefOption(modeSelect, mode.id, modeOptionText(mode), mode.disabled);
        }
        if (settings.modeId && !settings.modeId.startsWith('upsell') && !modelPrefState.modes.some(mode => mode.id === settings.modeId)) {
            const missingText = `${preferredModeDisplayName() || settings.modeId}${modelPrefState.scanned ? '（当前权限不可用）' : '（尚未读取）'}`;
            appendModelPrefOption(modeSelect, settings.modeId, missingText, modelPrefState.scanned);
        }
        modeSelect.value = settings.modeId || '';
        if (modeSelect.value !== (settings.modeId || '')) modeSelect.value = '';

        const levelSelect = host.querySelector('.gmp-level');
        levelSelect.textContent = '';
        appendModelPrefOption(levelSelect, '', '跟随页面（不固定推理）');
        modelPrefState.levels.forEach((level, index) => {
            appendModelPrefOption(levelSelect, String(index), levelOptionText(level), level.disabled);
        });
        const levelUnsupported = isPreferredLevelUnsupported();
        if (levelUnsupported) {
            appendModelPrefOption(levelSelect, '__unsupported__', `${settings.levelLabel || `Level ${settings.levelIndex + 1}`}（当前模型不支持）`, true);
        } else if (settings.levelIndex !== null && !modelPrefState.levels[settings.levelIndex]) {
            const missingText = `${settings.levelLabel || `Level ${settings.levelIndex + 1}`}${modelPrefState.scanned ? '（当前不可用）' : '（尚未读取）'}`;
            appendModelPrefOption(levelSelect, String(settings.levelIndex), missingText, modelPrefState.scanned);
        }
        levelSelect.value = levelUnsupported ? '__unsupported__' : (settings.levelIndex === null ? '' : String(settings.levelIndex));
        if (levelSelect.value !== (levelUnsupported ? '__unsupported__' : (settings.levelIndex === null ? '' : String(settings.levelIndex)))) levelSelect.value = '';

        host.querySelector('.gmp-status').textContent = modelPrefState.status;
    }

    function setModelPrefStatus(text) {
        modelPrefState.status = text;
        const host = modelPrefState.host;
        if (host && document.contains(host)) {
            const status = host.querySelector('.gmp-status');
            if (status) status.textContent = text;
        }
    }

    function findModelMenuButton() {
        return document.querySelector(MODEL_MENU_BUTTON_SEL)
            || Array.from(document.querySelectorAll('button')).find(button => /mode picker|模型|模式/i.test(button.getAttribute('aria-label') || ''))
            || null;
    }

    function parseModelModeItem(el, index = 0) {
        const label = normalizeText(el.querySelector('.label') && el.querySelector('.label').textContent);
        const sublabel = normalizeText(el.querySelector('.sublabel') && el.querySelector('.sublabel').textContent);
        const id = el.getAttribute('data-mode-id') || '';
        const locked = id.startsWith('upsell')
            || el.getAttribute('aria-disabled') === 'true'
            || !!el.querySelector('[data-mat-icon-name="lock"], mat-icon[fonticon="lock"]');
        const mode = {
            el,
            index,
            id,
            label: label || normalizeText(el.textContent),
            sublabel,
            locked,
            disabled: el.getAttribute('aria-disabled') === 'true',
            checked: el.getAttribute('aria-checked') === 'true',
        };
        mode.short = modelDisplayName(mode);
        return mode;
    }

    function parseModelLevelItem(el, index) {
        const label = normalizeText(el.querySelector('.label') && el.querySelector('.label').textContent) || normalizeText(el.textContent).split(' ')[0];
        return {
            el,
            index,
            label,
            sublabel: normalizeText(el.querySelector('.sublabel') && el.querySelector('.sublabel').textContent),
            disabled: el.getAttribute('aria-disabled') === 'true',
            checked: el.getAttribute('aria-checked') === 'true',
        };
    }

    function snapshotModelMenuOptions() {
        const modes = Array.from(document.querySelectorAll(MODEL_MODE_ITEM_SEL))
            .map((el, index) => parseModelModeItem(el, index))
            .filter(mode => mode.id);
        const levels = Array.from(document.querySelectorAll(MODEL_LEVEL_ITEM_SEL))
            .map(parseModelLevelItem)
            .filter(level => level.label);
        return { modes, levels };
    }

    function updateModelOptionsCache(snapshot) {
        if (!snapshot.modes.length) {
            setModelPrefStatus('模型选择器尚未就绪');
            renderModelPrefPanel();
            return;
        }
        modelPrefState.modes = snapshot.modes.map(({ el, ...mode }) => mode);
        modelPrefState.levels = snapshot.levels.map(({ el, ...level }) => level);
        const checkedMode = snapshot.modes.find(mode => mode.checked);
        modelPrefState.levelsModeId = checkedMode ? checkedMode.id : '';
        modelPrefState.scanned = true;
        if (modelPrefState.settings.levelPreferMax && modelPrefState.settings.levelIndex === null && modelPrefState.levels.length) {
            const maxLevel = [...modelPrefState.levels].reverse().find(level => !level.disabled);
            if (maxLevel) {
                modelPrefState.settings.levelIndex = maxLevel.index;
                modelPrefState.settings.levelLabel = maxLevel.label;
                modelPrefState.settings.levelSublabel = maxLevel.sublabel;
                modelPrefState.settings.levelPreferMax = false;
                saveModelPreference();
            }
        }
        const usableCount = snapshot.modes.filter(mode => !mode.locked && !mode.disabled).length;
        setModelPrefStatus(`已读取 ${usableCount} 个可用模型、${snapshot.levels.length} 个推理等级`);
        renderModelPrefPanel();
    }

    async function openModelMenu() {
        const button = findModelMenuButton();
        if (!button) return null;
        const hasListItems = () => !!document.querySelector(MODEL_MODE_ITEM_SEL);
        const hasCompactPicker = () => !!document.querySelector('compact-periodic-picker');
        const isExpanded = () => button.getAttribute('aria-expanded') === 'true';
        if (isExpanded() && !hasListItems() && !hasCompactPicker()) {
            await waitUntil(() => hasListItems() || hasCompactPicker() || !isExpanded(), 1200, 80);
        }
        const wasOpen = isExpanded() || hasListItems() || hasCompactPicker();
        if (!wasOpen) button.click();
        const openedAny = await waitUntil(() => hasListItems() || hasCompactPicker(), 3000, 80);
        if (!openedAny) return null;
        if (hasCompactPicker()) {
            const listViewButton = document.querySelector('.list-view-btn');
            if (listViewButton) listViewButton.click();
            await waitUntil(hasListItems, 1800, 80);
        }
        if (!hasListItems()) return null;
        return { openedByUs: !wasOpen };
    }

    async function closeModelMenuIfNeeded(session) {
        if (!session || !session.openedByUs) return;
        const button = findModelMenuButton();
        if (!button) return;
        if (button.getAttribute('aria-expanded') !== 'true' && !document.querySelector(MODEL_MODE_ITEM_SEL)) return;
        const checkedMode = Array.from(document.querySelectorAll(MODEL_MODE_ITEM_SEL))
            .find(item => item.getAttribute('aria-checked') === 'true');
        if (checkedMode) {
            checkedMode.click();
            await waitUntil(() => !document.querySelector(MODEL_MODE_ITEM_SEL), 800, 60);
        }
        if (document.querySelector(MODEL_MODE_ITEM_SEL)) {
            button.click();
            await waitUntil(() => !document.querySelector(MODEL_MODE_ITEM_SEL), 500, 60);
        }
    }

    function enqueueModelMenuOperation(operation) {
        if (!modelPrefState.menuChain) modelPrefState.menuChain = Promise.resolve();
        const run = modelPrefState.menuChain.then(operation);
        modelPrefState.menuChain = run.catch(() => {});
        return run;
    }

    async function waitForModelLevelOptions(timeout = 1300) {
        if (document.querySelectorAll(MODEL_LEVEL_ITEM_SEL).length) return true;
        await waitUntil(() => document.querySelectorAll(MODEL_LEVEL_ITEM_SEL).length > 0 || !document.querySelector(MODEL_THINKING_TRIGGER_SEL), timeout, 90);
        return document.querySelectorAll(MODEL_LEVEL_ITEM_SEL).length > 0;
    }

    async function scanNativeModelOptions(force = false) {
        if (modelPrefState.scanPromise && !force) return modelPrefState.scanPromise;
        if (modelPrefState.scanPromise) {
            try { await modelPrefState.scanPromise; } catch {}
        }
        const promise = enqueueModelMenuOperation(async () => {
            let session = null;
            try {
                session = await openModelMenu();
                if (!session) throw new Error('model picker not found');
                await waitForModelLevelOptions(900);
                const snapshot = snapshotModelMenuOptions();
                if (!snapshot.modes.length) throw new Error('model picker not ready');
                updateModelOptionsCache(snapshot);
                return snapshot;
            } finally {
                await closeModelMenuIfNeeded(session);
            }
        });
        modelPrefState.scanPromise = promise;
        try {
            return await promise;
        } catch (error) {
            setModelPrefStatus('未找到 Gemini 模型选择器');
            renderModelPrefPanel();
            throw error;
        } finally {
            if (modelPrefState.scanPromise === promise) modelPrefState.scanPromise = null;
        }
    }

    function resolvePreferredMode(modes, settings = modelPrefState.settings) {
        if (!settings.modeId) return null;
        return modes.find(mode => mode.id === settings.modeId)
            || modes.find(mode => normalizeModelLabel(mode.label) === normalizeModelLabel(settings.modeLabel)
                && (!settings.modeSublabel || normalizeModelLabel(mode.sublabel) === normalizeModelLabel(settings.modeSublabel)))
            || null;
    }

    function resolvePreferredLevel(levels, settings = modelPrefState.settings) {
        if (settings.levelIndex === null) {
            return settings.levelPreferMax ? ([...levels].reverse().find(level => !level.disabled) || null) : null;
        }
        if (settings.levelLabel) {
            const byLabel = levels.find(level => normalizeModelLabel(level.label) === normalizeModelLabel(settings.levelLabel));
            if (byLabel) return byLabel;
        }
        return levels[settings.levelIndex] || null;
    }

    function currentCheckedMode(modes) {
        return modes.find(mode => mode.checked) || null;
    }

    function currentCheckedLevel(levels) {
        return levels.find(level => level.checked) || null;
    }

    function isModelPreferenceVisiblyApplied(settings = modelPrefState.settings) {
        const enforceMode = shouldApplyModePreference(settings);
        const enforceLevel = shouldApplyLevelPreference(settings);
        if (!enforceMode && !enforceLevel) return false;
        const button = findModelMenuButton();
        if (!button) return false;
        const primary = normalizeText(button.querySelector('.picker-primary-text') && button.querySelector('.picker-primary-text').textContent);
        const secondary = normalizeText(button.querySelector('.picker-secondary-text') && button.querySelector('.picker-secondary-text').textContent);
        if (enforceMode) {
            const wantedMode = preferredModeDisplayName(settings);
            if (!primary || !wantedMode || normalizeModelLabel(primary) !== normalizeModelLabel(wantedMode)) return false;
        }
        if (enforceLevel) {
            if (isPreferredLevelUnsupported(settings)) return false;
            if (settings.levelIndex === 0) {
                if (secondary) return false;
            } else {
                const wantedLevel = settings.levelLabel || (modelPrefState.levels[settings.levelIndex] && modelPrefState.levels[settings.levelIndex].label) || '';
                if (!wantedLevel || normalizeModelLabel(secondary) !== normalizeModelLabel(wantedLevel)) return false;
            }
        }
        return true;
    }

    async function applyModelPreference(reason = 'auto') {
        if (modelPrefState.applying) {
            modelPrefState.applyAgain = true;
            return false;
        }
        modelPrefState.applying = true;
        try {
            return await enqueueModelMenuOperation(async () => {
                const settings = Object.assign({}, modelPrefState.settings);
                modelPrefState.lastApplyFailure = '';
                if (!settings.enabled) {
                    setModelPrefStatus('自动应用已关闭');
                    renderModelPrefPanel();
                    return false;
                }
                if (!hasModelPrefSelection(settings)) {
                    setModelPrefStatus('尚未选择要固定的模型或推理等级');
                    renderModelPrefPanel();
                    return false;
                }

                const enforceMode = shouldApplyModePreference(settings);
                const enforceLevel = shouldApplyLevelPreference(settings);
                if (!enforceMode && !enforceLevel) {
                    const override = getModelPrefManualOverride();
                    setModelPrefStatus(override && (override.mode || override.level) ? '已保留本对话手动选择' : '当前对话按范围不固定模型/推理');
                    renderModelPrefPanel();
                    return true;
                }
                if (modelPrefState.scanned && isModelPreferenceVisiblyApplied(settings)) {
                    const modeName = enforceMode ? preferredModeDisplayName(settings) : '';
                    const levelName = enforceLevel && !isPreferredLevelUnsupported(settings) ? (settings.levelLabel || `Level ${settings.levelIndex + 1}`) : '';
                    setModelPrefStatus(`当前已是：${[modeName, levelName].filter(Boolean).join(' · ')}`);
                    renderModelPrefPanel();
                    return true;
                }

                let session = null;
                try {
                    session = await openModelMenu();
                    if (!session) {
                        modelPrefState.lastApplyFailure = 'no-picker';
                        setModelPrefStatus('未找到 Gemini 模型选择器');
                        return false;
                    }

                    let snapshot = snapshotModelMenuOptions();
                    updateModelOptionsCache(snapshot);
                    if (settings.levelPreferMax && modelPrefState.settings.levelIndex !== null) {
                        settings.levelIndex = modelPrefState.settings.levelIndex;
                        settings.levelLabel = modelPrefState.settings.levelLabel;
                        settings.levelSublabel = modelPrefState.settings.levelSublabel;
                        settings.levelPreferMax = false;
                    }
                    if (!snapshot.modes.length) {
                        modelPrefState.lastApplyFailure = 'not-ready';
                        setModelPrefStatus('模型选择器尚未就绪');
                        return false;
                    }
                    const notes = [];
                    let changed = false;
                    let desiredModeAvailable = false;

                    if (enforceMode) {
                        const desiredMode = resolvePreferredMode(snapshot.modes, settings);
                        if (!desiredMode) {
                            notes.push('保存的模型当前未读取到');
                        } else if (desiredMode.locked || desiredMode.disabled) {
                            notes.push(`${modelDisplayName(desiredMode) || desiredMode.label} 当前无权限`);
                        } else {
                            desiredModeAvailable = true;
                            const currentMode = currentCheckedMode(snapshot.modes);
                            if (!currentMode || currentMode.id !== desiredMode.id) {
                                desiredMode.el.click();
                                changed = true;
                                await sleep(520);
                                const reopenedModeSession = await openModelMenu();
                                if (reopenedModeSession && reopenedModeSession.openedByUs) session.openedByUs = true;
                                await waitForModelLevelOptions(1400);
                                snapshot = snapshotModelMenuOptions();
                                updateModelOptionsCache(snapshot);
                            }
                        }
                    }

                    if (enforceLevel) {
                        if (!document.querySelector(MODEL_MODE_ITEM_SEL)) {
                            const reopenedLevelSession = await openModelMenu();
                            if (reopenedLevelSession && reopenedLevelSession.openedByUs) session.openedByUs = true;
                        }
                        await waitForModelLevelOptions(700);
                        snapshot = snapshotModelMenuOptions();
                        let desiredLevel = resolvePreferredLevel(snapshot.levels, settings);
                        if (!desiredLevel) {
                            notes.push(snapshot.levels.length ? '保存的推理等级当前未读取到' : '当前模型不支持推理等级');
                        } else if (desiredLevel.disabled) {
                            notes.push(`${desiredLevel.label} 当前不可用`);
                        } else {
                            let currentLevel = currentCheckedLevel(snapshot.levels);
                            if (!currentLevel || currentLevel.index !== desiredLevel.index) {
                                const trigger = document.querySelector(MODEL_THINKING_TRIGGER_SEL);
                                if (trigger) {
                                    trigger.click();
                                    await sleep(180);
                                }
                                snapshot = snapshotModelMenuOptions();
                                desiredLevel = resolvePreferredLevel(snapshot.levels, settings) || desiredLevel;
                                currentLevel = currentCheckedLevel(snapshot.levels);
                                if (!currentLevel || currentLevel.index !== desiredLevel.index) {
                                    desiredLevel.el.click();
                                    changed = true;
                                    await sleep(520);
                                }
                            }
                        }
                    }

                    snapshot = snapshotModelMenuOptions();
                    if (snapshot.modes.length || snapshot.levels.length) updateModelOptionsCache(snapshot);
                    const visibleButton = findModelMenuButton();
                    const visiblePrimary = normalizeText(visibleButton && visibleButton.querySelector('.picker-primary-text') && visibleButton.querySelector('.picker-primary-text').textContent);
                    if (enforceMode && desiredModeAvailable && visiblePrimary && settings.modeId === modelPrefState.settings.modeId && normalizeModelLabel(visiblePrimary) !== normalizeModelLabel(modelPrefState.settings.modeShort)) {
                        modelPrefState.settings.modeShort = visiblePrimary;
                        saveModelPreference();
                    }
                    const modeName = enforceMode ? preferredModeDisplayName(settings) : '';
                    const levelName = enforceLevel && !isPreferredLevelUnsupported(settings) ? (settings.levelLabel || `Level ${settings.levelIndex + 1}`) : '';
                    const targetText = [modeName, levelName].filter(Boolean).join(' · ');
                    if (notes.length) {
                        modelPrefState.lastApplyFailure = 'unavailable';
                        setModelPrefStatus(notes.join('；'));
                        return false;
                    }
                    setModelPrefStatus(`${changed ? '已应用' : '当前已是'}：${targetText}`);
                    return true;
                } catch (error) {
                    modelPrefState.lastApplyFailure = 'error';
                    setModelPrefStatus('应用模型偏好失败');
                    return false;
                } finally {
                    await closeModelMenuIfNeeded(session);
                    renderModelPrefPanel();
                }
            });
        } finally {
            modelPrefState.applying = false;
            modelPrefState.lastApplyFinishedAt = performance.now();
            renderModelPrefPanel();
            if (modelPrefState.applyAgain) {
                modelPrefState.applyAgain = false;
                scheduleModelPrefAutoApply('queued', 120);
            }
        }
    }

    function scheduleModelPrefAutoApply(reason = 'auto', delay = 420, attempt = 0) {
        if (!modelPrefState.settings.enabled || !hasModelPrefSelection()) return;
        if (modelPrefState.applyTimer) clearTimeout(modelPrefState.applyTimer);
        modelPrefState.applyTimer = setTimeout(async () => {
            modelPrefState.applyTimer = 0;
            if (reason !== 'queued' && reason !== 'retry' && modelPrefState.lastApplyFinishedAt && performance.now() - modelPrefState.lastApplyFinishedAt < 1600) return;
            modelPrefState.lastAutoApplyAt = performance.now();
            let applied = await applyModelPreference(reason);
            let retryable = modelPrefState.lastApplyFailure === 'no-picker' || modelPrefState.lastApplyFailure === 'not-ready' || modelPrefState.lastApplyFailure === 'error';
            while (!applied && retryable && attempt < 10) {
                attempt += 1;
                await sleep(900);
                applied = await applyModelPreference('retry');
                retryable = modelPrefState.lastApplyFailure === 'no-picker' || modelPrefState.lastApplyFailure === 'not-ready' || modelPrefState.lastApplyFailure === 'error';
            }
        }, delay);
    }

    function scheduleModelOptionsScan(delay = 500, attempt = 0) {
        if (modelPrefState.settings.enabled && hasModelPrefSelection()) return;
        if (!modelPrefState.panelOpen) return;
        if (modelPrefState.scanTimer) clearTimeout(modelPrefState.scanTimer);
        modelPrefState.scanTimer = setTimeout(async () => {
            modelPrefState.scanTimer = 0;
            try {
                await scanNativeModelOptions();
            } catch {}
            if (!modelPrefState.scanned && attempt < 10) scheduleModelOptionsScan(900, attempt + 1);
        }, delay);
    }

    function nodeContainsModelPicker(node) {
        if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
        const selector = `input-area-v2, bard-mode-switcher, ${MODEL_MENU_BUTTON_SEL}`;
        return !!(node.matches && node.matches(selector) || node.querySelector && node.querySelector(selector));
    }

    function mutationAddsModelPicker(mutations) {
        for (const mutation of mutations) {
            if (mutation.type !== 'childList') continue;
            for (const node of mutation.addedNodes) {
                if (nodeContainsModelPicker(node)) return true;
            }
        }
        return false;
    }

    function installModelPrefNativeOverride() {
        if (modelPrefState.nativeSyncInstalled) return;
        modelPrefState.nativeSyncInstalled = true;
        document.addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            const target = event.target;
            if (!target || !target.closest) return;
            const compactTile = target.closest('.compact-tile[data-orb]');
            if (compactTile) {
                markModelPrefManualOverride('mode');
                return;
            }
            const item = target.closest('gem-menu-item[role="menuitemradio"]');
            if (!item) return;
            if (item.hasAttribute('data-mode-id')) {
                const mode = parseModelModeItem(item);
                if (mode.locked || mode.disabled) return;
                markModelPrefManualOverride('mode');
                return;
            }
            const levels = Array.from(document.querySelectorAll(MODEL_LEVEL_ITEM_SEL));
            if (levels.includes(item)) markModelPrefManualOverride('level');
        }, true);
    }

    function setupModelPreferenceMenus() {
        registerMenu(`模型/推理固定：${modelPrefState.settings.enabled ? '开' : '关'}`, () => {
            modelPrefState.settings.enabled = !modelPrefState.settings.enabled;
            saveModelPreference();
            renderModelPrefPanel();
            refreshAllMenus();
            if (modelPrefState.settings.enabled && hasModelPrefSelection()) applyModelPreference('menu');
        });
        registerMenu('模型/推理设置面板', () => {
            modelPrefState.panelOpen = true;
            renderModelPrefPanel();
            scheduleModelOptionsScan(0);
        });
    }

    // ==================== Shared mutation observer ====================
    let geminiObserverStarted = false;
    function startGeminiObserver() {
        if (geminiObserverStarted || !document.body) return;
        geminiObserverStarted = true;
        const observer = new MutationObserver((mutations) => {
            const sawUserQuery = mutationAddsUserQuery(mutations);
            if (mutationAffectsToc(mutations)) scheduleTocScan();
            if (modelPrefState.href !== location.href) {
                const previousHref = modelPrefState.href;
                trackModelPrefRouteChange(previousHref, location.href);
                modelPrefState.href = location.href;
                if (modelPrefState.panelOpen && !isNewChatPage()) modelPrefState.panelOpen = false;
                renderModelPrefPanel();
                scheduleModelPrefAutoApply('route', 520);
            } else if (!modelPrefState.applying && !modelPrefState.scanPromise && mutationAddsModelPicker(mutations)) {
                scheduleModelPrefAutoApply('picker', 620);
                scheduleModelOptionsScan(620);
            }
            syncQueueRoute();
            const touchesResponse = mutations.some((mutation) => {
                const target = mutation.target;
                const el = target && (target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement);
                return !!(el && el.closest && el.closest('model-response, message-content, .markdown, .model-response-text'));
            });
            if (touchesResponse) queueState.lastResponseMutationAt = performance.now();
            if (queueState.enabled && getCurrentQueueItems(false).length) scheduleQueuePump(120);
            // Answer/send mutations are rare; handle them in this microtask so the
            // correction lands before the next paint instead of after a visible jump.
            if (sawUserQuery) detectReadingTurn(true);
            else if (readingState.href !== location.href) scheduleReadingScan(false);
            if (readingState.active) {
                const affectsActiveTurn = mutations.some((mutation) => {
                    const target = mutation.target;
                    return !!(readingState.turn && target && (readingState.turn.contains(target) || target.contains && target.contains(readingState.turn)));
                });
                if (affectsActiveTurn) {
                    syncReadingResizeObserver();
                    scheduleReadingUpdate();
                }
            }
        });
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
        });
    }

    setMenuRefreshHandler(() => {
        resetMenus();
        setupPerfToggles();
        setupWideScreenToggle();
        setupTocToggle();
        setupReadingScrollToggle();
        setupMessageQueueToggle();
        setupModelPreferenceMenus();
    });

    function init() {
        ensureStyle('gemini-enh-styles', STYLES);
        ensureStyle('gemini-model-pref-style', MODEL_PREF_STYLES);
        refreshAllMenus();
        applyTocState();
        applyQueueState();
        installModelPrefNativeOverride();
        renderModelPrefPanel();
        scheduleModelOptionsScan(700);
        scheduleModelPrefAutoApply('init', 850);
        startGeminiObserver();
        scheduleTocScan();
    }

    installScrollPatches();
    installSendDetection();
    installReadingScrollListeners();
    bootPerf();
    if (document.body) {
        init();
    } else {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    }
})();
