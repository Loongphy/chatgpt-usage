// ==UserScript==
// @name         Gemini Enhancement
// @namespace    https://loongphy.com
// @version      1.9.0
// @icon         https://www.google.com/s2/favicons?sz=64&domain=gemini.google.com
// @description  Performance tweaks + squircle input, widescreen layout, right-edge conversation TOC, reading-start scroll, automatic message queueing, steer interruptions, direct model/thinking-level locking, and Tab model cycling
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

    const GEMINI_ENH_LOADED_ATTR = 'data-gemini-enh-loaded';
    const rootWin = (() => {
        try {
            return typeof unsafeWindow !== 'undefined' && unsafeWindow ? unsafeWindow : window;
        } catch {
            return window;
        }
    })();
    if (rootWin.__geminiEnhancementLoaded || document.documentElement?.hasAttribute(GEMINI_ENH_LOADED_ATTR)) {
        return;
    }
    rootWin.__geminiEnhancementLoaded = true;
    if (document.documentElement) {
        document.documentElement.setAttribute(GEMINI_ENH_LOADED_ATTR, 'true');
    }

    // Core preferences, styles, menu helpers, and shared utilities
    const WIDESCREEN_STORAGE_KEY = 'gemini-wide-enabled';
    const DEFAULT_WIDE_ENABLED = true;
    const TOC_STORAGE_KEY = 'gemini-toc-enabled';
    const DEFAULT_TOC_ENABLED = true;
    const READING_SCROLL_STORAGE_KEY = 'gemini-reading-start-enabled';
    const DEFAULT_READING_SCROLL_ENABLED = true;
    const QUEUE_STORAGE_KEY = 'gemini-message-queue-enabled';
    const DEFAULT_QUEUE_ENABLED = true;
    const MULTI_QUOTE_STORAGE_KEY = 'gemini-multi-quote-enabled';
    const DEFAULT_MULTI_QUOTE_ENABLED = true;
    const MODEL_PREF_STORAGE_KEY = 'gemini-model-preference-v1';
    const MODEL_TAB_CYCLE_STORAGE_KEY = 'gemini-tab-cycle-model-enabled';
    const DEFAULT_TAB_CYCLE_ENABLED = false;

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

    function createSvgIcon(viewBox, pathDefs, size = 16) {
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', viewBox);
        svg.setAttribute('width', String(size));
        svg.setAttribute('height', String(size));
        svg.setAttribute('aria-hidden', 'true');
        for (const def of pathDefs) {
            const path = document.createElementNS(svgNS, 'path');
            if (typeof def === 'string') {
                path.setAttribute('d', def);
            } else {
                path.setAttribute('d', def.d);
                if (def.fillRule) path.setAttribute('fill-rule', def.fillRule);
                if (def.clipRule) path.setAttribute('clip-rule', def.clipRule);
            }
            svg.appendChild(path);
        }
        return svg;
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

    // Gemini's .enable-extended-and-xl-grid layout caps inner response chrome and
    // .md-content children at 708px / 740px instead of .conversation-container.
    const WIDESCREEN_STYLES = `
        :root {
            --gemini-wide-message-max-width: 1120px;
        }

        body.gemini-wide main .enable-luminous-content-width-update {
            --bard-chat-window-content-width-default: var(--gemini-wide-message-max-width);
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

        body.gemini-wide main .conversation-container .md-content > *,
        body.gemini-wide main .conversation-container .md-content > .md-has-block-component,
        body.gemini-wide main .conversation-container model-response .response-container-header,
        body.gemini-wide main .conversation-container model-response .response-container-footer,
        body.gemini-wide main .conversation-container model-response .response-footer,
        body.gemini-wide main .conversation-container model-response thinking-overlay,
        body.gemini-wide main .conversation-container model-response model-thoughts,
        body.gemini-wide main .conversation-container model-response .model-response-label-announcer,
        body.gemini-wide main .conversation-container model-response .imported-chat-label,
        body.gemini-wide main .conversation-container model-response .bot-name,
        body.gemini-wide main .conversation-container model-response .response-container-content > user-notice,
        body.gemini-wide main .conversation-container model-response .contextual-discovery-response-promotion,
        body.gemini-wide main .conversation-container model-response .discovery-inline-banner,
        body.gemini-wide main .conversation-container model-response-disclaimers,
        body.gemini-wide main .conversation-container .turn-navigation-skeleton-inner,
        body.gemini-wide main .conversation-container .chat-gems-deprecation-banner {
            max-width: 100% !important;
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
    const QUEUE_SEND_BTN_ATTR = 'data-gemini-queue-send';
    const QUEUE_SEND_BTN_CLASS = 'gemini-queue-send-btn';
    const QUEUE_STOP_HIDDEN_CLASS = 'gemini-queue-stop-hidden';
    const QUEUE_MUTATION_QUIET_MS = 1200;
    const QUEUE_MANUAL_SEND_GRACE_MS = 1500;
    const QUEUE_RETRY_DELAY_MS = 2500;
    const SEND_LABEL_RE = /send|submit|发送|傳送|送信|보내/i;
    const STOP_LABEL_RE = /stop|cancel|停止|取消|중지/i;
    const STOP_BTN_RE = /\bstop\b|停止|중지/i;

    const QUOTE_TRAY_ID = 'gemini-quote-tray';
    const QUOTE_PREVIEW_ID = 'gemini-quote-preview-popover';
    const QUOTE_CARD_ATTR = 'data-gemini-quote-card';

    const QUEUE_STYLES = `
        #${QUEUE_HOST_ID}, .${QUEUE_SEND_BTN_CLASS} {
            --gmq-bg: #f3f5f8;
            --gmq-surface-hover: rgba(31, 31, 31, .05);
            --gmq-border: rgba(31, 31, 31, .10);
            --gmq-divider: rgba(31, 31, 31, .07);
            --gmq-fg: #1f1f1f;
            --gmq-fg-muted: rgba(31, 31, 31, .58);
            --gmq-pill-bg: rgba(255, 255, 255, .92);
            --gmq-pill-border: rgba(31, 31, 31, .12);
            --gmq-pill-hover-bg: rgba(11, 87, 208, .10);
            --gmq-pill-hover-border: rgba(11, 87, 208, .28);
            --gmq-accent: #0b57d0;
            --gmq-danger: #c5221f;
            --gmq-danger-bg: rgba(197, 34, 31, .10);
            --gmq-badge-bg: rgba(31, 31, 31, .07);
            --gmq-shadow: 0 -4px 14px rgba(0, 0, 0, .05);
            --gmq-send-bg: var(--lumi-sys-color-acc-color--accent, #0b57d0);
            --gmq-send-fg: #ffffff;
            color-scheme: light;
        }
        body.dark-theme #${QUEUE_HOST_ID},
        body.dark-theme .${QUEUE_SEND_BTN_CLASS} {
            --gmq-bg: #161718;
            --gmq-surface-hover: rgba(255, 255, 255, .055);
            --gmq-border: rgba(255, 255, 255, .09);
            --gmq-divider: rgba(255, 255, 255, .06);
            --gmq-fg: #e8eaed;
            --gmq-fg-muted: rgba(232, 234, 237, .58);
            --gmq-pill-bg: rgba(255, 255, 255, .06);
            --gmq-pill-border: rgba(255, 255, 255, .11);
            --gmq-pill-hover-bg: rgba(168, 199, 250, .16);
            --gmq-pill-hover-border: rgba(168, 199, 250, .34);
            --gmq-accent: #a8c7fa;
            --gmq-danger: #f28b82;
            --gmq-danger-bg: rgba(242, 139, 130, .14);
            --gmq-badge-bg: rgba(255, 255, 255, .08);
            --gmq-shadow: 0 -4px 18px rgba(0, 0, 0, .24);
            --gmq-send-bg: var(--lumi-sys-color-acc-color--accent, var(--gem-sys-color--primary-container, #1f3b9b));
            --gmq-send-fg: var(--lumi-sys-color--on-surface, var(--gem-sys-color--on-primary-container, #e6e6e6));
            color-scheme: dark;
        }
        @media (prefers-color-scheme: dark) {
            body:not(.light-theme):not(.dark-theme) #${QUEUE_HOST_ID},
            body:not(.light-theme):not(.dark-theme) .${QUEUE_SEND_BTN_CLASS} {
                --gmq-bg: #161718;
                --gmq-surface-hover: rgba(255, 255, 255, .055);
                --gmq-border: rgba(255, 255, 255, .09);
                --gmq-divider: rgba(255, 255, 255, .06);
                --gmq-fg: #e8eaed;
                --gmq-fg-muted: rgba(232, 234, 237, .58);
                --gmq-pill-bg: rgba(255, 255, 255, .06);
                --gmq-pill-border: rgba(255, 255, 255, .11);
                --gmq-pill-hover-bg: rgba(168, 199, 250, .16);
                --gmq-pill-hover-border: rgba(168, 199, 250, .34);
                --gmq-accent: #a8c7fa;
                --gmq-danger: #f28b82;
                --gmq-danger-bg: rgba(242, 139, 130, .14);
                --gmq-badge-bg: rgba(255, 255, 255, .08);
                --gmq-shadow: 0 -4px 18px rgba(0, 0, 0, .24);
                --gmq-send-bg: var(--lumi-sys-color-acc-color--accent, var(--gem-sys-color--primary-container, #1f3b9b));
                --gmq-send-fg: var(--lumi-sys-color--on-surface, var(--gem-sys-color--on-primary-container, #e6e6e6));
                color-scheme: dark;
            }
        }
        #${QUEUE_HOST_ID} {
            position: relative;
            z-index: 1;
            width: calc(100% - 56px);
            max-width: 100%;
            box-sizing: border-box;
            margin: 0 auto -14px;
            padding: 8px 10px 20px;
            border: 1px solid var(--gmq-border);
            border-bottom: 0;
            border-radius: 18px 18px 0 0;
            background: var(--gmq-bg);
            color: var(--gmq-fg);
            box-shadow: var(--gmq-shadow);
            font-family: "Google Sans Text", "Google Sans", Roboto, Arial, sans-serif;
            font-size: 13px;
        }
        #${QUEUE_HOST_ID} + input-area-v2 {
            position: relative;
            z-index: 2;
        }
        @media (max-width: 640px) {
            #${QUEUE_HOST_ID} {
                width: calc(100% - 24px);
            }
        }
        #${QUEUE_HOST_ID} .gemini-queue-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            margin-bottom: 3px;
            padding: 0 6px 6px;
            border-bottom: 1px solid var(--gmq-divider);
            color: var(--gmq-fg-muted);
            font-size: 11.5px;
            line-height: 1.25;
        }
        #${QUEUE_HOST_ID} .gemini-queue-status {
            display: inline-flex;
            align-items: center;
            min-width: 0;
            gap: 6px;
            font-weight: 500;
        }
        #${QUEUE_HOST_ID} .gemini-queue-dot {
            flex: 0 0 auto;
            width: 6px;
            height: 6px;
            border-radius: 999px;
            background: var(--gmq-accent);
            opacity: .88;
        }
        #${QUEUE_HOST_ID} .gemini-queue-hint {
            opacity: .72;
            font-weight: 400;
            white-space: nowrap;
        }
        @media (max-width: 520px) {
            #${QUEUE_HOST_ID} .gemini-queue-hint {
                display: none;
            }
        }
        #${QUEUE_HOST_ID} .gemini-queue-clear {
            flex: 0 0 auto;
            padding: 2px 8px;
            border: 0;
            border-radius: 999px;
            background: transparent;
            color: inherit;
            cursor: pointer;
            font: inherit;
        }
        #${QUEUE_HOST_ID} .gemini-queue-clear:hover {
            background: var(--gmq-surface-hover);
            color: var(--gmq-fg);
        }
        #${QUEUE_HOST_ID} .gemini-queue-list {
            display: flex;
            flex-direction: column;
            gap: 2px;
            max-height: 164px;
            overflow-y: auto;
            scrollbar-width: thin;
        }
        #${QUEUE_HOST_ID} .gemini-queue-item {
            display: flex;
            align-items: center;
            gap: 8px;
            min-height: 34px;
            padding: 5px 6px 5px 8px;
            border-radius: 10px;
            background: transparent;
            box-sizing: border-box;
        }
        #${QUEUE_HOST_ID} .gemini-queue-item:hover {
            background: var(--gmq-surface-hover);
        }
        #${QUEUE_HOST_ID} .gemini-queue-lead {
            flex: 0 0 auto;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            height: 14px;
            color: var(--gmq-fg-muted);
        }
        #${QUEUE_HOST_ID} .gemini-queue-lead[data-next="true"] {
            color: var(--gmq-accent);
        }
        #${QUEUE_HOST_ID} .gemini-queue-lead svg {
            width: 14px;
            height: 14px;
            display: block;
            fill: currentColor;
        }
        #${QUEUE_HOST_ID} .gemini-queue-body {
            flex: 1 1 auto;
            min-width: 0;
            display: flex;
            align-items: center;
            gap: 6px;
        }
        #${QUEUE_HOST_ID} .gemini-queue-quote-badge {
            flex: 0 0 auto;
            display: inline-flex;
            align-items: center;
            gap: 4px;
            height: 20px;
            padding: 0 7px;
            border-radius: 999px;
            background: var(--gmq-badge-bg);
            color: var(--gmq-fg-muted);
            font-size: 11px;
            line-height: 1;
            white-space: nowrap;
        }
        #${QUEUE_HOST_ID} .gemini-queue-quote-badge svg {
            width: 11px;
            height: 11px;
            display: block;
            fill: currentColor;
        }
        #${QUEUE_HOST_ID} .gemini-queue-text {
            flex: 1 1 auto;
            min-width: 0;
            overflow: hidden;
            color: var(--gmq-fg);
            text-align: left;
            font-size: 13px;
            line-height: 1.4;
            white-space: nowrap;
            text-overflow: ellipsis;
        }
        #${QUEUE_HOST_ID} .gemini-queue-actions {
            flex: 0 0 auto;
            display: flex;
            align-items: center;
            gap: 4px;
        }
        #${QUEUE_HOST_ID} .gemini-queue-steer {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            height: 24px;
            padding: 0 9px;
            border: 1px solid var(--gmq-pill-border);
            border-radius: 999px;
            background: var(--gmq-pill-bg);
            color: var(--gmq-fg);
            cursor: pointer;
            font: inherit;
            font-size: 11.5px;
            font-weight: 500;
            line-height: 1;
            white-space: nowrap;
        }
        #${QUEUE_HOST_ID} .gemini-queue-steer svg {
            width: 12px;
            height: 12px;
            display: block;
            fill: currentColor;
        }
        #${QUEUE_HOST_ID} .gemini-queue-steer:hover:not(:disabled) {
            background: var(--gmq-pill-hover-bg);
            border-color: var(--gmq-pill-hover-border);
            color: var(--gmq-accent);
        }
        #${QUEUE_HOST_ID} .gemini-queue-steer:disabled {
            cursor: default;
            opacity: .38;
        }
        #${QUEUE_HOST_ID} .gemini-queue-icon-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 24px;
            height: 24px;
            padding: 0;
            border: 0;
            border-radius: 999px;
            background: transparent;
            color: var(--gmq-fg-muted);
            cursor: pointer;
            opacity: .72;
        }
        #${QUEUE_HOST_ID} .gemini-queue-item:hover .gemini-queue-icon-btn,
        #${QUEUE_HOST_ID} .gemini-queue-icon-btn:focus-visible {
            opacity: 1;
        }
        #${QUEUE_HOST_ID} .gemini-queue-icon-btn svg {
            width: 13px;
            height: 13px;
            display: block;
            fill: currentColor;
        }
        #${QUEUE_HOST_ID} .gemini-queue-edit:hover {
            background: var(--gmq-surface-hover);
            color: var(--gmq-fg);
        }
        #${QUEUE_HOST_ID} .gemini-queue-delete:hover {
            background: var(--gmq-danger-bg);
            color: var(--gmq-danger);
        }
        #${QUEUE_HOST_ID} button:focus-visible {
            outline: 2px solid var(--gmq-accent);
            outline-offset: 1px;
        }
        .send-button-container.${QUEUE_STOP_HIDDEN_CLASS} {
            display: none !important;
        }
        .${QUEUE_SEND_BTN_CLASS} {
            position: relative;
            flex: 0 0 auto;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 32px;
            height: 32px;
            padding: 0;
            margin: 0;
            border: 0;
            border-radius: 9999px;
            background-color: var(--gmq-send-bg);
            color: var(--gmq-send-fg);
            cursor: pointer;
            box-sizing: border-box;
            overflow: hidden;
            -webkit-tap-highlight-color: transparent;
        }
        .${QUEUE_SEND_BTN_CLASS}::before {
            content: "";
            position: absolute;
            inset: 0;
            border-radius: inherit;
            background: currentColor;
            opacity: 0;
            pointer-events: none;
        }
        .${QUEUE_SEND_BTN_CLASS}:hover::before {
            opacity: .08;
        }
        .${QUEUE_SEND_BTN_CLASS}:active::before {
            opacity: .12;
        }
        .${QUEUE_SEND_BTN_CLASS}:focus-visible {
            outline: 2px solid var(--lumi-sys-color-acc-color--accent-fixed, #3186ff);
            outline-offset: 2px;
        }
        .${QUEUE_SEND_BTN_CLASS} svg {
            position: relative;
            width: 20px;
            height: 20px;
            display: block;
            fill: currentColor;
            pointer-events: none;
        }
    `;

    const QUOTE_STYLES = `
        #${QUOTE_TRAY_ID}, #${QUOTE_PREVIEW_ID} {
            --gq-card-bg: #f3f5f8;
            --gq-card-ring: rgba(31, 31, 31, .13);
            --gq-card-ring-hover: rgba(31, 31, 31, .28);
            --gq-card-hover-overlay: rgba(31, 31, 31, .03);
            --gq-text: #1f1f1f;
            --gq-text-secondary: #444746;
            --gq-remove-bg: #dde1e6;
            --gq-remove-bg-hover: #c9cfd8;
            --gq-remove-fg: #1f1f1f;
            --gq-popover-bg: rgba(255, 255, 255, .98);
            --gq-popover-border: rgba(31, 31, 31, .12);
            --gq-popover-shadow: 0 12px 34px rgba(0, 0, 0, .14), 0 2px 8px rgba(0, 0, 0, .07);
            --gq-accent: #0b57d0;
            color-scheme: light;
            font-family: "Google Sans Text", "Google Sans", Roboto, Arial, sans-serif;
        }
        body.dark-theme #${QUOTE_TRAY_ID},
        body.dark-theme #${QUOTE_PREVIEW_ID} {
            --gq-card-bg: #050505;
            --gq-card-ring: rgba(255, 255, 255, .15);
            --gq-card-ring-hover: rgba(255, 255, 255, .30);
            --gq-card-hover-overlay: rgba(255, 255, 255, .04);
            --gq-text: #ededed;
            --gq-text-secondary: #cdcdcd;
            --gq-remove-bg: #36383a;
            --gq-remove-bg-hover: #525558;
            --gq-remove-fg: #f1f3f4;
            --gq-popover-bg: rgba(28, 30, 32, .98);
            --gq-popover-border: rgba(255, 255, 255, .14);
            --gq-popover-shadow: 0 14px 38px rgba(0, 0, 0, .42), 0 2px 10px rgba(0, 0, 0, .24);
            --gq-accent: #a8c7fa;
            color-scheme: dark;
        }
        @media (prefers-color-scheme: dark) {
            body:not(.light-theme):not(.dark-theme) #${QUOTE_TRAY_ID},
            body:not(.light-theme):not(.dark-theme) #${QUOTE_PREVIEW_ID} {
                --gq-card-bg: #050505;
                --gq-card-ring: rgba(255, 255, 255, .15);
                --gq-card-ring-hover: rgba(255, 255, 255, .30);
                --gq-card-hover-overlay: rgba(255, 255, 255, .04);
                --gq-text: #ededed;
                --gq-text-secondary: #cdcdcd;
                --gq-remove-bg: #36383a;
                --gq-remove-bg-hover: #525558;
                --gq-remove-fg: #f1f3f4;
                --gq-popover-bg: rgba(28, 30, 32, .98);
                --gq-popover-border: rgba(255, 255, 255, .14);
                --gq-popover-shadow: 0 14px 38px rgba(0, 0, 0, .42), 0 2px 10px rgba(0, 0, 0, .24);
                --gq-accent: #a8c7fa;
                color-scheme: dark;
            }
        }
        input-area-v2.gemini-composer-has-quotes {
            border-radius: 26px !important;
        }
        #${QUOTE_TRAY_ID} {
            display: flex;
            align-items: flex-end;
            flex-wrap: wrap;
            gap: 8px;
            width: 100%;
            padding: 14px 16px 2px;
            box-sizing: border-box;
        }
        #${QUOTE_TRAY_ID} .gemini-quote-card {
            position: relative;
            width: 122px;
            height: 110px;
            flex: 0 0 auto;
            user-select: none;
            box-sizing: border-box;
        }
        #${QUOTE_TRAY_ID} .gemini-quote-surface {
            position: relative;
            display: flex;
            flex-direction: column;
            width: 100%;
            height: 100%;
            overflow: hidden;
            border-radius: 16px;
            border: 0;
            padding: 0;
            background: var(--gq-card-bg);
            color: var(--gq-text);
            cursor: pointer;
            text-align: left;
            font: inherit;
        }
        #${QUOTE_TRAY_ID} .gemini-quote-surface::after {
            content: "";
            position: absolute;
            inset: 0;
            border-radius: inherit;
            pointer-events: none;
            box-shadow: inset 0 0 0 1px var(--gq-card-ring);
        }
        #${QUOTE_TRAY_ID} .gemini-quote-card:hover .gemini-quote-surface::after,
        #${QUOTE_TRAY_ID} .gemini-quote-surface:focus-visible::after {
            box-shadow: inset 0 0 0 1px var(--gq-card-ring-hover);
            background: var(--gq-card-hover-overlay);
        }
        #${QUOTE_TRAY_ID} .gemini-quote-surface:focus-visible {
            outline: 2px solid var(--gq-accent);
            outline-offset: 1px;
        }
        #${QUOTE_TRAY_ID} .gemini-quote-preview {
            flex: 1 1 auto;
            width: 100%;
            height: 100%;
            overflow: hidden;
            padding: 10px 11px;
            box-sizing: border-box;
        }
        #${QUOTE_TRAY_ID} .gemini-quote-text {
            display: -webkit-box;
            -webkit-line-clamp: 5;
            -webkit-box-orient: vertical;
            overflow: hidden;
            word-break: break-word;
            white-space: pre-wrap;
            font-size: 12px;
            line-height: 18px;
            color: var(--gq-text-secondary);
        }
        #${QUOTE_TRAY_ID} .gemini-quote-remove {
            position: absolute;
            top: -4px;
            right: -4px;
            z-index: 3;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 18px;
            height: 18px;
            padding: 0;
            border: 0;
            border-radius: 9999px;
            background: var(--gq-remove-bg);
            color: var(--gq-remove-fg);
            box-shadow: 0 1px 3px rgba(0, 0, 0, .28);
            cursor: pointer;
            opacity: 0;
            pointer-events: none;
        }
        #${QUOTE_TRAY_ID} .gemini-quote-remove:hover {
            background: var(--gq-remove-bg-hover);
        }
        #${QUOTE_TRAY_ID} .gemini-quote-remove svg {
            width: 12px;
            height: 12px;
            display: block;
            fill: currentColor;
        }
        #${QUOTE_TRAY_ID} .gemini-quote-card:hover .gemini-quote-remove,
        #${QUOTE_TRAY_ID} .gemini-quote-card:focus-within .gemini-quote-remove {
            opacity: 1;
            pointer-events: auto;
        }
        @media (hover: none) {
            #${QUOTE_TRAY_ID} .gemini-quote-remove {
                opacity: 1;
                pointer-events: auto;
            }
        }
        #${QUOTE_TRAY_ID} .gemini-quote-remove:focus-visible {
            outline: 2px solid var(--gq-accent);
            outline-offset: 1px;
        }
        #${QUOTE_PREVIEW_ID} {
            position: fixed;
            z-index: 95;
            width: min(360px, calc(100vw - 24px));
            max-height: 260px;
            display: flex;
            flex-direction: column;
            border: 1px solid var(--gq-popover-border);
            border-radius: 16px;
            background: var(--gq-popover-bg);
            color: var(--gq-text);
            box-shadow: var(--gq-popover-shadow);
            box-sizing: border-box;
            overflow: hidden;
        }
        #${QUOTE_PREVIEW_ID} .gemini-quote-popover-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 8px 10px 8px 12px;
            border-bottom: 1px solid var(--gq-popover-border);
            font-size: 12px;
            font-weight: 600;
        }
        #${QUOTE_PREVIEW_ID} .gemini-quote-popover-title {
            display: inline-flex;
            align-items: center;
            gap: 6px;
        }
        #${QUOTE_PREVIEW_ID} .gemini-quote-popover-title svg {
            width: 15px;
            height: 15px;
            display: block;
            fill: currentColor;
        }
        #${QUOTE_PREVIEW_ID} .gemini-quote-popover-actions {
            display: inline-flex;
            align-items: center;
            gap: 4px;
        }
        #${QUOTE_PREVIEW_ID} .gemini-quote-popover-actions button {
            padding: 3px 8px;
            border: 0;
            border-radius: 999px;
            background: transparent;
            color: var(--gq-text-secondary);
            cursor: pointer;
            font: inherit;
            font-size: 11.5px;
        }
        #${QUOTE_PREVIEW_ID} .gemini-quote-popover-actions button:hover {
            background: var(--gq-card-hover-overlay);
            color: var(--gq-text);
        }
        #${QUOTE_PREVIEW_ID} .gemini-quote-popover-actions button.is-copied {
            color: var(--gq-accent);
        }
        #${QUOTE_PREVIEW_ID} .gemini-quote-popover-body {
            padding: 10px 12px;
            overflow-y: auto;
            font-size: 12.5px;
            line-height: 1.55;
            white-space: pre-wrap;
            word-break: break-word;
            color: var(--gq-text-secondary);
            scrollbar-width: thin;
        }
    `;

    const queueState = {
        enabled: readPref(QUEUE_STORAGE_KEY, DEFAULT_QUEUE_ENABLED),
        queues: new Map(),
        href: location.href,
        nextId: 1,
        host: null,
        sendBtn: null,
        sendBtnHiddenSlot: null,
        sendBtnTarget: null,
        sendBtnTimer: 0,
        stopSlotObserver: null,
        sendBtnWatchTimer: 0,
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
        syncQuoteRoute();
        syncQueueSendButton();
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
        const nodes = host.querySelectorAll(
            'attachment, file-preview, [class*="attachment"], [class*="file-upload"], [data-test-id*="attachment"], [data-testid*="attachment"], img'
        );
        return Array.from(nodes).some((node) => !node.closest(`#${QUOTE_TRAY_ID}`));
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
        const matches = candidates.filter((el) => isVisibleElement(el) && !el.closest(`#${QUEUE_HOST_ID}`) && !el.closest(`[${QUEUE_SEND_BTN_ATTR}]`) && isSendControl(el));
        return matches.find((el) => el.tagName === 'BUTTON' && !isControlDisabled(el))
            || matches.find((el) => el.tagName === 'BUTTON')
            || matches.find((el) => !isControlDisabled(el))
            || matches[0]
            || null;
    }

    function isStopCandidateVisible(el) {
        if (isVisibleElement(el)) return true;
        if (!el || !el.isConnected) return false;
        if (!el.closest(`.${QUEUE_STOP_HIDDEN_CLASS}`)) return false;
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'collapse' && !el.closest('.hidden');
    }

    function getStopButton() {
        const selectors = [
            'button[data-test-id="stop-button"]',
            'button[data-testid="stop-button"]',
            'button.stop-button',
            'gem-icon-button[class*="stop-button"]',
            '.send-button.stop button',
            'button[aria-label*="Stop" i]',
            'button[aria-label*="停止" i]',
            '[role="button"][aria-label*="Stop" i]',
            '[role="button"][aria-label*="停止" i]',
        ];
        const candidates = [];
        const host = getComposerHost() || document.querySelector('input-area-v2, input-container');
        if (host) {
            candidates.push(...host.querySelectorAll('button, [role="button"], gem-icon-button'));
        } else {
            selectors.forEach((selector) => {
                document.querySelectorAll(selector).forEach((el) => {
                    if (el.closest('input-area-v2, input-container')) candidates.push(el);
                });
            });
        }
        const matches = candidates.filter((el) => {
            if (!isStopCandidateVisible(el)) return false;
            if (el.closest(`#${QUEUE_HOST_ID}`) || el.closest(`[${QUEUE_SEND_BTN_ATTR}]`)) return false;
            const text = controlText(el);
            return STOP_BTN_RE.test(text) || /stop-button/i.test(text);
        });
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

    function createQueueSendButton() {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = QUEUE_SEND_BTN_CLASS;
        btn.setAttribute(QUEUE_SEND_BTN_ATTR, 'true');
        btn.setAttribute('aria-label', '加入发送队列');
        btn.title = '加入发送队列（回答结束后自动发送）';

        btn.appendChild(createSvgIcon('0 0 24 24', [
            'M11 20V7.825l-5.6 5.6L4 12l8-8 8 8-1.4 1.425-5.6-5.6V20h-2Z',
        ], 20));

        btn.addEventListener('pointerdown', (event) => {
            event.stopPropagation();
        });
        btn.addEventListener('mousedown', (event) => {
            event.preventDefault();
            event.stopPropagation();
        });
        btn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if (shouldQueueComposerInput()) enqueueComposerDraft();
            syncQueueSendButton();
        });
        return btn;
    }

    function removeQueueSendButton() {
        if (queueState.stopSlotObserver) {
            queueState.stopSlotObserver.disconnect();
            queueState.stopSlotObserver = null;
        }
        if (queueState.sendBtnWatchTimer) {
            clearInterval(queueState.sendBtnWatchTimer);
            queueState.sendBtnWatchTimer = 0;
        }
        if (queueState.sendBtn && queueState.sendBtn.parentElement) {
            queueState.sendBtn.remove();
        }
        document.querySelectorAll(`[${QUEUE_SEND_BTN_ATTR}]`).forEach((el) => el.remove());
        if (queueState.sendBtnHiddenSlot) {
            queueState.sendBtnHiddenSlot.classList.remove(QUEUE_STOP_HIDDEN_CLASS);
            queueState.sendBtnHiddenSlot = null;
        }
        document.querySelectorAll(`.${QUEUE_STOP_HIDDEN_CLASS}`).forEach((el) => {
            el.classList.remove(QUEUE_STOP_HIDDEN_CLASS);
        });
        queueState.sendBtnTarget = null;
    }

    function syncQueueSendButton() {
        if (!queueState.enabled || queueState.pumping || queueState.steering) {
            removeQueueSendButton();
            return;
        }
        const stopBtn = getStopButton();
        if (!stopBtn) {
            removeQueueSendButton();
            return;
        }
        if (getSendButton()) {
            removeQueueSendButton();
            return;
        }
        const editor = getComposerEditor();
        if (!editor || !getComposerText(editor) || composerHasAttachments(editor)) {
            removeQueueSendButton();
            return;
        }
        const stopSlot = stopBtn.closest('.send-button-container') || stopBtn.closest('gem-icon-button') || stopBtn.parentElement;
        const wrapper = stopSlot && stopSlot.parentElement;
        if (!stopSlot || !wrapper) {
            removeQueueSendButton();
            return;
        }
        document.querySelectorAll(`[${QUEUE_SEND_BTN_ATTR}]`).forEach((el) => {
            if (el !== queueState.sendBtn) el.remove();
        });
        if (queueState.sendBtn
            && queueState.sendBtn.isConnected
            && queueState.sendBtn.parentElement === wrapper
            && queueState.sendBtn.previousElementSibling === stopSlot
            && queueState.sendBtnTarget === stopBtn
            && stopSlot.classList.contains(QUEUE_STOP_HIDDEN_CLASS)
            && queueState.stopSlotObserver
            && queueState.sendBtnWatchTimer) {
            return;
        }
        if (queueState.sendBtnHiddenSlot && queueState.sendBtnHiddenSlot !== stopSlot) {
            queueState.sendBtnHiddenSlot.classList.remove(QUEUE_STOP_HIDDEN_CLASS);
        }
        if (!queueState.sendBtn) queueState.sendBtn = createQueueSendButton();
        const rect = stopSlot.classList.contains(QUEUE_STOP_HIDDEN_CLASS) ? null : stopBtn.getBoundingClientRect();
        const size = rect && rect.width > 8 && rect.height > 8 ? Math.round(Math.max(rect.width, rect.height)) : 32;
        queueState.sendBtn.style.width = `${size}px`;
        queueState.sendBtn.style.height = `${size}px`;
        stopSlot.classList.add(QUEUE_STOP_HIDDEN_CLASS);
        wrapper.insertBefore(queueState.sendBtn, stopSlot.nextSibling);
        queueState.sendBtnHiddenSlot = stopSlot;
        queueState.sendBtnTarget = stopBtn;

        if (queueState.stopSlotObserver) queueState.stopSlotObserver.disconnect();
        queueState.stopSlotObserver = new MutationObserver(() => syncQueueSendButton());
        queueState.stopSlotObserver.observe(stopSlot, {
            attributes: true,
            attributeFilter: ['class', 'aria-label', 'aria-disabled', 'style'],
            childList: true,
            subtree: true,
        });
        queueState.stopSlotObserver.observe(wrapper, { childList: true });

        if (!queueState.sendBtnWatchTimer) {
            queueState.sendBtnWatchTimer = setInterval(() => syncQueueSendButton(), 200);
        }
    }

    function scheduleQueueSendButtonSync(delay = 50) {
        if (queueState.sendBtnTimer) return;
        queueState.sendBtnTimer = setTimeout(() => {
            queueState.sendBtnTimer = 0;
            syncQueueSendButton();
        }, delay);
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

    function editQueueItem(id) {
        const items = getCurrentQueueItems(false);
        const index = items.findIndex(item => item.id === id);
        if (index < 0) return;
        const editor = getComposerEditor();
        if (!editor) return;

        const [item] = items.splice(index, 1);
        const currentText = getComposerText(editor);
        const currentQuotes = getCurrentQuotes(false).slice();
        if (currentText && !composerHasAttachments(editor)) {
            items.splice(index, 0, {
                id: queueState.nextId++,
                text: currentText,
                quotes: takeCurrentQuotes(),
            });
            if (item.quotes && item.quotes.length) setCurrentQuotes(item.quotes);
        } else if (item.quotes && item.quotes.length) {
            setCurrentQuotes(item.quotes.concat(currentQuotes.filter(q => !item.quotes.some(iq => iq.text === q.text))));
        }

        setComposerText(editor, item.text || '');
        editor.focus({ preventScroll: true });
        renderQuoteTray();
        renderQueue();
        syncQueueSendButton();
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
            items.map(item => [item.id, item.text, item.quotes ? item.quotes.length : 0]),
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
        const dot = document.createElement('span');
        dot.className = 'gemini-queue-dot';
        dot.setAttribute('aria-hidden', 'true');
        status.appendChild(dot);

        const label = document.createElement('span');
        label.textContent = queueState.steering
            ? `插队中 · ${items.length}`
            : queueState.pumping ? `发送中 · ${items.length}` : `排队中 · ${items.length}`;
        status.appendChild(label);

        const hint = document.createElement('span');
        hint.className = 'gemini-queue-hint';
        hint.textContent = generating ? '回答结束后自动发送' : '准备发送';
        status.appendChild(hint);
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
        items.forEach((item, index) => {
            const row = document.createElement('div');
            row.className = 'gemini-queue-item';

            const lead = document.createElement('span');
            lead.className = 'gemini-queue-lead';
            if (index === 0) lead.dataset.next = 'true';
            lead.appendChild(createSvgIcon('0 0 16 16', [
                'M3.5 3.25a.75.75 0 0 1 .75.75v4.25A1.75 1.75 0 0 0 6 10h5.44l-1.97-1.97a.75.75 0 1 1 1.06-1.06l3.25 3.25a.75.75 0 0 1 0 1.06l-3.25 3.25a.75.75 0 1 1-1.06-1.06l1.97-1.97H6A3.25 3.25 0 0 1 2.75 8.25V4a.75.75 0 0 1 .75-.75Z',
            ], 14));
            row.appendChild(lead);

            const body = document.createElement('div');
            body.className = 'gemini-queue-body';

            const quoteCount = item.quotes ? item.quotes.length : 0;
            if (quoteCount > 0) {
                const badge = document.createElement('span');
                badge.className = 'gemini-queue-quote-badge';
                badge.appendChild(createSvgIcon('0 0 16 16', QUOTE_ICON_PATHS, 11));
                const badgeText = document.createElement('span');
                badgeText.textContent = quoteCount === 1 ? '引用' : `引用 ×${quoteCount}`;
                badge.appendChild(badgeText);
                body.appendChild(badge);
            }

            const text = document.createElement('div');
            text.className = 'gemini-queue-text';
            text.textContent = item.text;
            text.title = quoteCount > 0
                ? `[包含 ${quoteCount} 段引用]\n${item.text}`
                : item.text;
            body.appendChild(text);
            row.appendChild(body);

            const actions = document.createElement('div');
            actions.className = 'gemini-queue-actions';

            const steer = document.createElement('button');
            steer.type = 'button';
            steer.className = 'gemini-queue-steer';
            steer.appendChild(createSvgIcon('0 0 16 16', [
                'M8 2.25a.75.75 0 0 1 .53.22l4 4a.75.75 0 0 1-1.06 1.06L8.75 4.81V13a.75.75 0 0 1-1.5 0V4.81L4.53 7.53a.75.75 0 0 1-1.06-1.06l4-4A.75.75 0 0 1 8 2.25Z',
            ], 12));
            const steerText = document.createElement('span');
            steerText.textContent = '插队';
            steer.appendChild(steerText);
            steer.title = '停止当前输出并立即发送';
            steer.setAttribute('aria-label', '停止当前输出并立即发送');
            steer.disabled = queueState.steering || queueState.pumping;
            steer.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                steerQueueItem(item.id);
            });
            actions.appendChild(steer);

            const edit = document.createElement('button');
            edit.type = 'button';
            edit.className = 'gemini-queue-icon-btn gemini-queue-edit';
            edit.appendChild(createSvgIcon('0 0 16 16', [
                'M12.146.146a.5.5 0 0 1 .708 0l3 3a.5.5 0 0 1 0 .708l-10 10a.5.5 0 0 1-.168.11l-5 2a.5.5 0 0 1-.65-.65l2-5a.5.5 0 0 1 .11-.168l10-10ZM11.207 2.5 13.5 4.793 14.793 3.5 12.5 1.207 11.207 2.5Zm1.586 3L10.5 3.207 4 9.707V10h.5a.5.5 0 0 1 .5.5v.5h.5a.5.5 0 0 1 .5.5v.5h.293l6.5-6.5Zm-9.761 5.175-.106.106-1.528 3.821 3.821-1.528.106-.106A.5.5 0 0 1 5 12.5V12h-.5a.5.5 0 0 1-.5-.5V11h-.5a.5.5 0 0 1-.468-.325Z',
            ], 13));
            edit.title = '放回输入框编辑';
            edit.setAttribute('aria-label', '放回输入框编辑');
            edit.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                editQueueItem(item.id);
            });
            actions.appendChild(edit);

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'gemini-queue-icon-btn gemini-queue-delete';
            del.appendChild(createSvgIcon('0 0 16 16', [
                'M5.5 5.5A.5.5 0 0 1 6 6v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5Zm2.5 0a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5Zm3 .5a.5.5 0 0 0-1 0v6a.5.5 0 0 0 1 0V6Z',
                'M14.5 3a1 1 0 0 1-1 1H13v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4h-.5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1H6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1h3.5a1 1 0 0 1 1 1v1ZM4.118 4 4 4.059V13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.059L11.882 4H4.118ZM2.5 3h11V2h-11v1Z',
            ], 13));
            del.title = '移除';
            del.setAttribute('aria-label', '移除');
            del.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                deleteQueueItem(item.id);
            });
            actions.appendChild(del);

            row.appendChild(actions);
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
        const quotes = takeCurrentQuotes();
        const items = getCurrentQueueItems(true);
        items.push({ id: queueState.nextId++, text, quotes });
        clearComposer(editor);
        renderQuoteTray();
        renderQueue();
        syncQueueSendButton();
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

    async function attemptSendPrompt(editor, text, startHref, beforeSend, expectedDisplayText = '') {
        const expectedQueryText = normalizeText(expectedDisplayText || text);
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
        syncQueueSendButton();

        const startHref = location.href;
        const savedDraft = getComposerText(editor);
        const composedText = composePromptWithQuotes(item.text, item.quotes);
        const normalizedComposed = normalizePromptText(composedText);
        try {
            const result = await attemptSendPrompt(editor, composedText, startHref, () => items[0] === item, item.text);
            if (result === 'cancelled') {
                if (getComposerText(editor) === normalizedComposed) {
                    setComposerText(editor, savedDraft === normalizedComposed ? '' : savedDraft);
                }
                return;
            }

            const index = items.indexOf(item);
            if (index >= 0) items.splice(index, 1);
            queueState.nextAttemptAt = 0;
            restoreDraftAfterQueuedSend(editor, savedDraft === normalizedComposed ? '' : savedDraft, composedText);
        } catch {
            queueState.nextAttemptAt = performance.now() + QUEUE_RETRY_DELAY_MS;
            try {
                if (getComposerText(editor) === normalizedComposed) {
                    setComposerText(editor, savedDraft === normalizedComposed ? '' : savedDraft);
                }
            } catch {
                /* best-effort editor restore */
            }
        } finally {
            queueState.pumping = false;
            renderQueue();
            syncQueueSendButton();
            if (getCurrentQueueItems(false).length) scheduleQueuePump(500);
        }
    }

    async function stopCurrentGeneration() {
        const stopButton = getStopButton();
        if (!stopButton) return waitUntil(() => !isGeminiGenerating(), 3000, 120);
        stopButton.click();
        return waitUntil(() => !isGeminiGenerating(), 8000, 120);
    }

    async function steerPromptText(text, sourceItem = null, displayText = '') {
        const editor = getComposerEditor();
        if (!editor || !text || queueState.steering || queueState.pumping || !queueState.enabled) return false;
        const items = getCurrentQueueItems(false);
        if (sourceItem && !items.includes(sourceItem)) return false;

        queueState.steering = true;
        renderQueue();
        syncQueueSendButton();
        const startHref = location.href;
        const savedDraft = getComposerText(editor);
        const normalizedText = normalizePromptText(text);
        try {
            if (isGeminiGenerating()) {
                const stopped = await stopCurrentGeneration();
                if (!stopped) throw new Error('current generation did not stop');
            }
            if (location.href !== startHref && !isExpectedSendNavigation(startHref, location.href)) throw new Error('conversation changed before steer send');
            const result = await attemptSendPrompt(editor, text, startHref, () => (
                !sourceItem || items.includes(sourceItem)
            ), displayText || text);
            if (result !== 'started') {
                if (getComposerText(editor) === normalizedText) {
                    setComposerText(editor, savedDraft === normalizedText ? '' : savedDraft);
                }
                return false;
            }

            if (sourceItem) {
                const index = items.indexOf(sourceItem);
                if (index >= 0) items.splice(index, 1);
                restoreDraftAfterQueuedSend(editor, savedDraft === normalizedText ? '' : savedDraft, text);
            }
            queueState.nextAttemptAt = 0;
            return true;
        } catch {
            try {
                if (!getComposerText(editor) || getComposerText(editor) === normalizedText) {
                    setComposerText(editor, sourceItem ? savedDraft : (savedDraft || displayText || text));
                }
            } catch {
                /* best-effort editor restore */
            }
            return false;
        } finally {
            queueState.steering = false;
            renderQueue();
            syncQueueSendButton();
            if (getCurrentQueueItems(false).length) scheduleQueuePump(500);
        }
    }

    function steerQueueItem(id) {
        const item = getCurrentQueueItems(false).find(entry => entry.id === id);
        if (item) steerPromptText(composePromptWithQuotes(item.text, item.quotes), item, item.text);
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
        const quotes = takeCurrentQuotes();
        const composed = composePromptWithQuotes(text, quotes);
        clearComposer(editor);
        renderQuoteTray();
        Promise.resolve(steerPromptText(composed, null, text)).then((started) => {
            if (!started) {
                const target = editor.isConnected ? editor : getComposerEditor();
                if (target && !getComposerText(target)) setComposerText(target, text);
                if (quotes.length) {
                    restoreCurrentQuotes(quotes, true);
                    renderQuoteTray();
                }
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
            syncQueueSendButton();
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
            syncQueueSendButton();
            ensureQueueMonitor();
        } else {
            if (queueState.monitorTimer) clearInterval(queueState.monitorTimer);
            if (queueState.pumpTimer) clearTimeout(queueState.pumpTimer);
            if (queueState.sendBtnTimer) clearTimeout(queueState.sendBtnTimer);
            queueState.monitorTimer = 0;
            queueState.pumpTimer = 0;
            queueState.sendBtnTimer = 0;
            removeQueueSendButton();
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

    // ==================== Multi-selection quotes (Ask Gemini) ====================
    const QUOTE_ICON_PATHS = [
        'M8 8.475c.288 0 .525.238.525.525A.53.53 0 0 1 8 9.525H6A.53.53 0 0 1 5.475 9c0-.287.238-.525.525-.525zM10 5.813c.288 0 .525.237.525.525a.53.53 0 0 1-.525.525H6a.53.53 0 0 1-.525-.525c0-.288.238-.525.525-.525z',
        {
            d: 'M10.25 2.138c.588 0 1.063 0 1.45.037.388.025.725.1 1.038.263.5.25.912.65 1.162 1.15.162.325.225.662.262 1.05.025.375.025.85.025 1.437v3.488c0 .562.013.937-.075 1.262a2.66 2.66 0 0 1-1.95 1.963c-.325.074-.7.074-1.275.074h-.2a1 1 0 0 0-.337.1c-.025.025-.05.038-.162.125l-.95.675c-.3.213-.563.413-.863.488q-.375.095-.75 0c-.3-.075-.562-.275-.862-.487l-.95-.676c-.113-.087-.138-.1-.163-.125a1 1 0 0 0-.337-.1h-.2c-.576 0-.95 0-1.276-.075a2.66 2.66 0 0 1-1.95-1.962c-.087-.325-.075-.7-.075-1.262V6.075c0-.587 0-1.062.025-1.437.038-.388.1-.725.263-1.05.25-.5.663-.9 1.163-1.15.312-.163.65-.238 1.037-.263.388-.037.863-.037 1.45-.037zm-4.5 1.05c-.612 0-1.037 0-1.362.037-.325.025-.513.075-.65.138-.3.162-.55.4-.7.712-.075.138-.125.325-.15.65s-.025.75-.025 1.35v3.488c0 .624 0 .85.037 1.012.15.588.6 1.05 1.188 1.188.175.037.4.05 1.025.05h.3c.275.024.525.112.762.25.075.05.15.1.25.162l.95.688c.375.262.45.3.513.312q.112.037.225 0c.062-.012.137-.05.512-.312l.95-.688c.1-.062.175-.112.25-.162.238-.138.5-.226.763-.25h.3c.624 0 .85-.013 1.024-.05a1.62 1.62 0 0 0 1.188-1.188c.038-.162.038-.387.038-1.012V6.075c0-.6 0-1.025-.026-1.35s-.075-.512-.15-.65c-.15-.313-.4-.55-.7-.713-.137-.062-.325-.112-.65-.137-.325-.038-.75-.038-1.362-.038z',
            fillRule: 'evenodd',
            clipRule: 'evenodd',
        },
    ];
    const QUOTE_REMOVE_PATHS = [
        'M3.22 3.22a.55.55 0 0 1 .78 0L6 5.22l2-2a.55.55 0 1 1 .78.78L6.78 6l2 2a.55.55 0 0 1-.78.78L6 6.78l-2 2a.55.55 0 0 1-.78-.78L5.22 6l-2-2a.55.55 0 0 1 0-.78Z',
    ];

    const quoteState = {
        enabled: readPref(MULTI_QUOTE_STORAGE_KEY, DEFAULT_MULTI_QUOTE_ENABLED),
        byConv: new Map(),
        nextId: 1,
        href: location.href,
        tray: null,
        styledInputArea: null,
        previewEl: null,
        previewQuoteId: null,
        lastSelectionText: '',
        lastSelectionAt: 0,
        sendingComposed: false,
        renderSignature: '',
        handlersInstalled: false,
    };

    function normalizeQuoteText(text) {
        return (text || '')
            .replace(/\r\n?/g, '\n')
            .replace(/[\u200b\ufeff]/g, '')
            .trim();
    }

    function getCurrentQuotes(create = false) {
        const key = currentConversationKey();
        let items = quoteState.byConv.get(key);
        if (!items && create) {
            items = [];
            quoteState.byConv.set(key, items);
        }
        return items || [];
    }

    function setCurrentQuotes(nextItems) {
        const key = currentConversationKey();
        if (nextItems && nextItems.length) {
            quoteState.byConv.set(key, nextItems.map(item => ({ id: item.id || quoteState.nextId++, text: item.text })));
        } else {
            quoteState.byConv.delete(key);
        }
    }

    function takeCurrentQuotes() {
        const items = getCurrentQuotes(false);
        if (!items.length) return [];
        const copy = items.map(item => ({ id: item.id, text: item.text }));
        items.length = 0;
        closeQuotePreview();
        return copy;
    }

    function restoreCurrentQuotes(quotes, appendExisting = false) {
        if (!quotes || !quotes.length) return;
        const items = getCurrentQuotes(true);
        if (!appendExisting) items.length = 0;
        for (const q of quotes) {
            if (q && q.text && !items.some(existing => existing.text === q.text)) {
                items.push({ id: q.id || quoteState.nextId++, text: q.text });
            }
        }
    }

    function addCurrentQuote(rawText) {
        const text = normalizeQuoteText(rawText);
        if (!text) return false;
        const items = getCurrentQuotes(true);
        if (!items.some(item => item.text === text)) {
            items.push({ id: quoteState.nextId++, text });
        }
        renderQuoteTray();
        syncQueueSendButton();
        return true;
    }

    function removeCurrentQuote(id) {
        const items = getCurrentQuotes(false);
        const index = items.findIndex(item => item.id === id);
        if (index >= 0) items.splice(index, 1);
        if (quoteState.previewQuoteId === id) closeQuotePreview();
        renderQuoteTray();
        syncQueueSendButton();
    }

    function formatQuotedBlock(text) {
        return text.split('\n').map(line => (line ? `> ${line}` : '>')).join('\n');
    }

    function composePromptWithQuotes(userText, quotes) {
        const cleanUser = normalizePromptText(userText);
        if (!quotes || !quotes.length) return cleanUser;
        const blocks = quotes.map(quote => formatQuotedBlock(quote.text));
        if (cleanUser) blocks.push(cleanUser);
        return blocks.join('\n\n');
    }

    async function copyTextToClipboard(text) {
        if (!text) return false;
        const prevFocus = document.activeElement;
        const sel = window.getSelection();
        const savedRanges = [];
        if (sel) {
            for (let i = 0; i < sel.rangeCount; i++) {
                savedRanges.push(sel.getRangeAt(i).cloneRange());
            }
        }
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus({ preventScroll: true });
        ta.select();
        ta.setSelectionRange(0, text.length);
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch {
            ok = false;
        }
        ta.remove();
        if (sel) {
            sel.removeAllRanges();
            savedRanges.forEach(range => sel.addRange(range));
        }
        if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
            try {
                prevFocus.focus({ preventScroll: true });
            } catch {
                /* ignore focus restore error */
            }
        }
        if (ok) return true;

        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await Promise.race([
                    navigator.clipboard.writeText(text).then(() => { ok = true; }),
                    sleep(600),
                ]);
                return ok;
            }
        } catch {
            return false;
        }
        return false;
    }

    function closeQuotePreview() {
        if (quoteState.previewEl) {
            quoteState.previewEl.remove();
            quoteState.previewEl = null;
        }
        quoteState.previewQuoteId = null;
    }

    function openQuotePreview(quote, labelText, anchorEl) {
        if (!quote || !document.body) return;
        if (quoteState.previewQuoteId === quote.id && quoteState.previewEl && quoteState.previewEl.isConnected) {
            closeQuotePreview();
            return;
        }
        closeQuotePreview();

        const pop = document.createElement('div');
        pop.id = QUOTE_PREVIEW_ID;
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', labelText);

        const head = document.createElement('div');
        head.className = 'gemini-quote-popover-head';

        const title = document.createElement('span');
        title.className = 'gemini-quote-popover-title';
        title.appendChild(createSvgIcon('0 0 16 16', QUOTE_ICON_PATHS, 15));
        const titleLabel = document.createElement('span');
        titleLabel.textContent = labelText;
        title.appendChild(titleLabel);
        head.appendChild(title);

        const actions = document.createElement('div');
        actions.className = 'gemini-quote-popover-actions';
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.textContent = '复制';
        copyBtn.setAttribute('aria-label', '复制引用文本');
        let copyResetTimer = 0;
        copyBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            copyTextToClipboard(quote.text).then((copied) => {
                if (!copied || !copyBtn.isConnected) return;
                copyBtn.textContent = '已复制';
                copyBtn.classList.add('is-copied');
                if (copyResetTimer) clearTimeout(copyResetTimer);
                copyResetTimer = setTimeout(() => {
                    copyResetTimer = 0;
                    if (!copyBtn.isConnected) return;
                    copyBtn.textContent = '复制';
                    copyBtn.classList.remove('is-copied');
                }, 1200);
            });
        });
        actions.appendChild(copyBtn);

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.textContent = '移除';
        removeBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            removeCurrentQuote(quote.id);
        });
        actions.appendChild(removeBtn);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '×';
        closeBtn.setAttribute('aria-label', '关闭预览');
        closeBtn.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            closeQuotePreview();
        });
        actions.appendChild(closeBtn);
        head.appendChild(actions);
        pop.appendChild(head);

        const body = document.createElement('div');
        body.className = 'gemini-quote-popover-body';
        body.textContent = quote.text;
        pop.appendChild(body);

        pop.style.left = '-9999px';
        pop.style.top = '-9999px';
        document.body.appendChild(pop);

        const anchorRect = anchorEl.getBoundingClientRect();
        const popRect = pop.getBoundingClientRect();
        const left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, anchorRect.left));
        const aboveTop = anchorRect.top - popRect.height - 8;
        const top = aboveTop >= 12
            ? aboveTop
            : Math.min(window.innerHeight - popRect.height - 12, anchorRect.bottom + 8);
        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(Math.max(12, top))}px`;

        quoteState.previewEl = pop;
        quoteState.previewQuoteId = quote.id;
    }

    function clearQuoteTrayHostClasses() {
        if (quoteState.styledInputArea) {
            quoteState.styledInputArea.classList.remove('gemini-composer-has-quotes');
            quoteState.styledInputArea = null;
        }
    }

    function removeQuoteTray() {
        if (quoteState.tray) {
            quoteState.tray.remove();
            quoteState.tray = null;
        }
        clearQuoteTrayHostClasses();
        quoteState.renderSignature = '';
        closeQuotePreview();
    }

    function ensureQuoteTrayMount() {
        const inputArea = document.querySelector('input-area-v2');
        const textField = inputArea && inputArea.querySelector('.text-input-field');
        const fieldset = (textField && textField.parentElement)
            || (inputArea && inputArea.querySelector('fieldset.input-area-fieldset'));
        const container = (fieldset && textField) ? fieldset : (inputArea || getComposerHost());
        if (!container) return null;

        if (!quoteState.tray) {
            quoteState.tray = document.createElement('div');
            quoteState.tray.id = QUOTE_TRAY_ID;
            quoteState.tray.contentEditable = 'false';
        }
        if (fieldset && textField) {
            if (quoteState.tray.parentElement !== fieldset || quoteState.tray.nextElementSibling !== textField) {
                fieldset.insertBefore(quoteState.tray, textField);
            }
        } else if (quoteState.tray.parentElement !== container || quoteState.tray !== container.firstElementChild) {
            container.insertBefore(quoteState.tray, container.firstChild);
        }

        if (quoteState.styledInputArea && quoteState.styledInputArea !== inputArea) {
            quoteState.styledInputArea.classList.remove('gemini-composer-has-quotes');
        }
        if (inputArea) {
            inputArea.classList.add('gemini-composer-has-quotes');
            quoteState.styledInputArea = inputArea;
        } else {
            quoteState.styledInputArea = null;
        }

        return quoteState.tray;
    }

    function renderQuoteTray() {
        const quotes = getCurrentQuotes(false);
        if (!quoteState.enabled || !quotes.length) {
            removeQuoteTray();
            return;
        }
        const tray = ensureQuoteTrayMount();
        if (!tray) return;

        const signature = JSON.stringify([
            currentConversationKey(),
            quotes.map(q => [q.id, q.text]),
        ]);
        if (signature === quoteState.renderSignature && tray.childElementCount) return;
        quoteState.renderSignature = signature;
        tray.textContent = '';

        quotes.forEach((quote, index) => {
            const labelText = quotes.length === 1 ? '引用内容' : `引用 ${index + 1}`;
            const card = document.createElement('div');
            card.className = 'gemini-quote-card';
            card.setAttribute(QUOTE_CARD_ATTR, String(quote.id));

            const surface = document.createElement('button');
            surface.type = 'button';
            surface.className = 'gemini-quote-surface';
            surface.setAttribute('aria-label', labelText);
            surface.title = quote.text;

            const preview = document.createElement('span');
            preview.className = 'gemini-quote-preview';
            const textSpan = document.createElement('span');
            textSpan.className = 'gemini-quote-text';
            textSpan.textContent = quote.text;
            preview.appendChild(textSpan);
            surface.appendChild(preview);

            surface.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                openQuotePreview(quote, labelText, card);
            });
            card.appendChild(surface);

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'gemini-quote-remove';
            removeBtn.setAttribute('aria-label', `移除第 ${index + 1} 个所选文本引用`);
            removeBtn.title = '移除引用';
            removeBtn.appendChild(createSvgIcon('0 0 12 12', QUOTE_REMOVE_PATHS, 12));
            removeBtn.addEventListener('mousedown', (event) => {
                event.preventDefault();
                event.stopPropagation();
            });
            removeBtn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                removeCurrentQuote(quote.id);
            });
            card.appendChild(removeBtn);

            tray.appendChild(card);
        });
    }

    function syncQuoteRoute() {
        if (quoteState.href === location.href) return;
        quoteState.href = location.href;
        closeQuotePreview();
        renderQuoteTray();
    }

    function readHighlightMenuSelectedText(menuEl) {
        if (!menuEl) return '';
        const comp = findAngularComponentForElement(menuEl, c => c && 'selectedText' in c);
        if (!comp) return '';
        try {
            const raw = typeof comp.selectedText === 'function' ? comp.selectedText() : comp.selectedText;
            return normalizeQuoteText(typeof raw === 'string' ? raw : '');
        } catch {
            return '';
        }
    }

    function closeNativeHighlightMenu() {
        try {
            const sel = window.getSelection();
            if (sel && sel.rangeCount) sel.removeAllRanges();
        } catch {
            /* ignore selection errors */
        }
        document.dispatchEvent(new Event('selectionchange'));
        if (document.body) {
            document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        }
        setTimeout(() => {
            if (document.querySelector('highlight-to-ask-menu')) {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
            }
            const dismiss = document.querySelector('embedded-input-banner-container button[aria-label*="Dismiss" i]');
            if (dismiss) dismiss.click();
        }, 30);
    }

    function shouldSendComposedQuotes() {
        if (!quoteState.enabled || quoteState.sendingComposed) return false;
        const editor = getComposerEditor();
        if (!editor || !getComposerText(editor) || composerHasAttachments(editor)) return false;
        return getCurrentQuotes(false).length > 0;
    }

    function sendComposedQuotesDraft() {
        const editor = getComposerEditor();
        const text = getComposerText(editor);
        if (!editor || !text || composerHasAttachments(editor)) return false;
        const quotes = takeCurrentQuotes();
        if (!quotes.length) return false;

        const composed = composePromptWithQuotes(text, quotes);
        const startHref = location.href;
        quoteState.sendingComposed = true;
        renderQuoteTray();
        notePotentialUserSend(true);
        if (readingState.enabled) armReadingSendDetection();

        attemptSendPrompt(editor, composed, startHref, null, text)
            .catch(() => {
                const target = editor.isConnected ? editor : getComposerEditor();
                if (target) {
                    const current = getComposerText(target);
                    if (!current || current === normalizePromptText(composed)) {
                        setComposerText(target, text);
                    }
                }
                restoreCurrentQuotes(quotes, true);
                renderQuoteTray();
            })
            .finally(() => {
                quoteState.sendingComposed = false;
                syncQueueSendButton();
            });
        return true;
    }

    function capturePageSelectionText() {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.rangeCount) return;
        const anchorNode = sel.anchorNode;
        const anchorEl = anchorNode && (anchorNode.nodeType === Node.ELEMENT_NODE ? anchorNode : anchorNode.parentElement);
        if (!anchorEl) return;
        if (anchorEl.closest(`input-area-v2, #${QUEUE_HOST_ID}, #${QUOTE_TRAY_ID}, #${QUOTE_PREVIEW_ID}`)) return;
        const text = normalizeQuoteText(sel.toString());
        if (text) {
            quoteState.lastSelectionText = text;
            quoteState.lastSelectionAt = performance.now();
        }
    }

    function installMultiQuoteHandlers() {
        if (quoteState.handlersInstalled) return;
        quoteState.handlersInstalled = true;

        document.addEventListener('selectionchange', capturePageSelectionText, { passive: true });
        document.addEventListener('mouseup', capturePageSelectionText, { passive: true });

        document.addEventListener('click', (event) => {
            if (!quoteState.enabled) return;
            const target = event.target;
            if (!target || !target.closest) return;
            const menu = target.closest('highlight-to-ask-menu');
            if (!menu) return;
            const button = target.closest('button, gem-button, .ask-gemini-button');
            if (!button) return;

            const menuText = readHighlightMenuSelectedText(menu);
            const selText = normalizeQuoteText(window.getSelection()?.toString() || '');
            const recentText = performance.now() - quoteState.lastSelectionAt < 5000 ? quoteState.lastSelectionText : '';
            const quoteText = menuText || selText || recentText;
            if (!quoteText) return;

            event.preventDefault();
            event.stopImmediatePropagation();
            event.stopPropagation();

            addCurrentQuote(quoteText);
            closeNativeHighlightMenu();
            const editor = getComposerEditor();
            if (editor) editor.focus({ preventScroll: true });
        }, true);

        document.addEventListener('pointerdown', (event) => {
            if (!quoteState.previewEl) return;
            const target = event.target;
            if (target && target.closest && target.closest(`#${QUOTE_PREVIEW_ID}, [${QUOTE_CARD_ATTR}]`)) return;
            closeQuotePreview();
        }, true);

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && quoteState.previewEl) {
                closeQuotePreview();
            }
        }, true);
    }

    function applyMultiQuoteState() {
        ensureStyle('gemini-multi-quote-style', quoteState.enabled ? QUOTE_STYLES : '');
        if (!quoteState.enabled) {
            removeQuoteTray();
        } else {
            renderQuoteTray();
        }
    }

    function setupMultiQuoteToggle() {
        registerMenu(`多段划线引用：${quoteState.enabled ? '开' : '关'}`, () => {
            quoteState.enabled = !quoteState.enabled;
            writePref(MULTI_QUOTE_STORAGE_KEY, quoteState.enabled);
            applyMultiQuoteState();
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
            if (plainEnter && event.isTrusted && shouldSendComposedQuotes() && sendComposedQuotesDraft()) {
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
            if (target.closest(`#${QUEUE_HOST_ID}, #${QUOTE_TRAY_ID}, #${QUOTE_PREVIEW_ID}, [${QUEUE_SEND_BTN_ATTR}]`)) return;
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
            if (event.isTrusted && shouldSendComposedQuotes() && sendComposedQuotesDraft()) {
                event.preventDefault();
                event.stopImmediatePropagation();
                event.stopPropagation();
                return;
            }
            if (!hasComposerPayload()) return;
            notePotentialUserSend(event.isTrusted);
            if (readingState.enabled) armReadingSendDetection();
        }, true);

        const onEditorChange = (event) => {
            if (!queueState.enabled || !isEditableTarget(event.target)) return;
            syncQueueSendButton();
        };
        document.addEventListener('input', onEditorChange, true);
        document.addEventListener('compositionend', onEditorChange, true);
        document.addEventListener('keyup', onEditorChange, true);
        document.addEventListener('paste', () => {
            if (queueState.enabled) scheduleQueueSendButtonSync(20);
        }, true);
        document.addEventListener('cut', () => {
            if (queueState.enabled) scheduleQueueSendButtonSync(20);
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
    const MODEL_TOAST_ID = 'gemini-model-toast';
    const MODEL_MENU_BUTTON_SEL = '[data-test-id="bard-mode-menu-button"]';
    const MODEL_MODE_ITEM_SEL = 'gem-menu-item[role="menuitemradio"][data-mode-id]';
    const MODEL_LEVEL_ITEM_SEL = 'gem-menu-item[role="menuitemradio"]:not([data-mode-id])';

    const MODEL_PREF_STYLES = `
        #${MODEL_PREF_HOST_ID}, #${MODEL_TOAST_ID} {
            --gmp-fg: #1f1f1f;
            --gmp-fg-dim: rgba(31, 31, 31, .64);
            --gmp-surface: rgba(255, 255, 255, .97);
            --gmp-border: rgba(31, 31, 31, .13);
            --gmp-hover: rgba(31, 31, 31, .06);
            --gmp-active-bg: rgba(11, 87, 208, .1);
            --gmp-accent: #0b57d0;
            color: var(--gmp-fg);
            color-scheme: light;
            font-family: "Google Sans Text", "Google Sans", Roboto, Arial, sans-serif;
            font-size: 13px;
        }
        #${MODEL_PREF_HOST_ID} {
            position: fixed;
            right: 14px;
            bottom: 14px;
            z-index: 70;
            width: max-content;
            max-width: calc(100vw - 28px);
        }
        body.dark-theme #${MODEL_PREF_HOST_ID},
        body.dark-theme #${MODEL_TOAST_ID} {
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
            body:not(.light-theme):not(.dark-theme) #${MODEL_PREF_HOST_ID},
            body:not(.light-theme):not(.dark-theme) #${MODEL_TOAST_ID} {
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
        #${MODEL_TOAST_ID} {
            position: fixed;
            left: 50%;
            bottom: 24px;
            transform: translateX(-50%);
            z-index: 90;
            max-width: min(360px, calc(100vw - 32px));
            padding: 7px 14px;
            border: 1px solid var(--gmp-border);
            border-radius: 999px;
            background: var(--gmp-surface);
            color: var(--gmp-fg);
            box-shadow: 0 8px 26px rgba(0, 0, 0, .16), 0 2px 8px rgba(0, 0, 0, .08);
            font-weight: 600;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            pointer-events: none;
        }
        #${MODEL_TOAST_ID}[data-visible="false"] {
            display: none;
        }
    `;

    function defaultModelPreference() {
        return {
            enabled: true,
            modeId: '',
            modeLabel: '',
            modeSublabel: '',
            modeShort: '',
            levelKey: '',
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
        merged.levelKey = typeof merged.levelKey === 'string' ? merged.levelKey : '';
        merged.levelIndex = Number.isInteger(merged.levelIndex) ? merged.levelIndex : null;
        merged.levelPreferMax = stored && typeof stored === 'object'
            ? Boolean(stored.levelPreferMax && merged.levelIndex === null && !merged.levelKey)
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
        tabCycleEnabled: readPref(MODEL_TAB_CYCLE_STORAGE_KEY, DEFAULT_TAB_CYCLE_ENABLED),
        panelOpen: false,
        host: null,
        modes: [],
        levels: [],
        levelsModeId: '',
        scanned: false,
        applying: false,
        applyAgain: false,
        applyTimer: 0,
        scanTimer: 0,
        verifyTimer: 0,
        href: location.href,
        status: '尚未读取模型选项',
        lastAutoApplyAt: 0,
        lastApplyFinishedAt: 0,
        lastApplyFailure: '',
        lastCycleAt: 0,
        lastCycleLevelKey: '',
        lastCycleRoutingVariantId: '',
        toastEl: null,
        toastTimer: 0,
        nativeSyncInstalled: false,
        tabShortcutInstalled: false,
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
            || ((settings.levelIndex !== null || !!settings.levelKey || settings.levelPreferMax) && settings.levelScope !== 'off');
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

    function clearModelPrefManualOverride(kind = 'all') {
        const key = currentModelPrefConversationKey();
        const override = modelPrefState.manualOverrides[key];
        if (!override) return;
        if (kind === 'all') {
            delete modelPrefState.manualOverrides[key];
            return;
        }
        override[kind] = false;
        if (!override.mode && !override.level) delete modelPrefState.manualOverrides[key];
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
        return (settings.levelIndex !== null || !!settings.levelKey || settings.levelPreferMax)
            && settings.levelScope !== 'off'
            && modelPrefScopeApplies(settings.levelScope)
            && !hasModelPrefManualOverride('level');
    }

    function getPanelLevels(settings = modelPrefState.settings) {
        if (settings.modeId && settings.modeScope !== 'off') {
            const targetMode = modelPrefState.modes.find(mode => mode.id === settings.modeId);
            if (targetMode && Array.isArray(targetMode.levels)) return targetMode.levels;
        }
        return modelPrefState.levels;
    }

    function isPreferredLevelUnsupported(settings = modelPrefState.settings) {
        if (settings.levelIndex === null && !settings.levelKey) return false;
        if (!modelPrefState.scanned) return false;
        const modeIsEnforced = settings.modeId
            && settings.modeScope !== 'off'
            && modelPrefScopeApplies(settings.modeScope)
            && !hasModelPrefManualOverride('mode');
        if (modeIsEnforced) {
            const targetMode = modelPrefState.modes.find(mode => mode.id === settings.modeId);
            if (targetMode && Array.isArray(targetMode.levels)) return targetMode.levels.length === 0;
            if (settings.modeId !== modelPrefState.levelsModeId) return false;
        }
        return modelPrefState.levels.length === 0;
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
        if ((settings.levelIndex !== null || !!settings.levelKey || settings.levelPreferMax) && settings.levelScope !== 'off' && !isPreferredLevelUnsupported()) {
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
        clearModelPrefManualOverride('all');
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
            clearModelPrefManualOverride('mode');
            setModelPrefStatus('模型偏好已保存');
            renderModelPrefPanel();
            if (settings.enabled) applyModelPreference('panel');
        });
        host.querySelector('.gmp-level').addEventListener('change', (event) => {
            const value = event.target.value;
            const settings = modelPrefState.settings;
            if (value === '__unsupported__') return;
            if (value === '') {
                settings.levelKey = '';
                settings.levelIndex = null;
                settings.levelLabel = '';
                settings.levelSublabel = '';
                settings.levelPreferMax = false;
            } else {
                const index = Number.parseInt(value, 10);
                const level = getPanelLevels(settings)[index];
                settings.levelKey = level ? (level.key || '') : '';
                settings.levelIndex = index;
                settings.levelLabel = level ? level.label : settings.levelLabel;
                settings.levelSublabel = level ? level.sublabel : settings.levelSublabel;
                settings.levelPreferMax = false;
            }
            saveModelPreference();
            clearModelPrefManualOverride('level');
            setModelPrefStatus('推理等级偏好已保存');
            renderModelPrefPanel();
            if (settings.enabled) applyModelPreference('panel');
        });
        host.querySelector('.gmp-rescan').addEventListener('click', () => {
            scanNativeModelOptions(true);
        });
        host.querySelector('.gmp-apply').addEventListener('click', () => {
            clearModelPrefManualOverride('all');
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
        const panelLevels = getPanelLevels(settings);
        panelLevels.forEach((level, index) => {
            appendModelPrefOption(levelSelect, String(index), levelOptionText(level), level.disabled);
        });
        const levelUnsupported = isPreferredLevelUnsupported();
        let selectedLevelValue = '';
        if (levelUnsupported) {
            appendModelPrefOption(levelSelect, '__unsupported__', `${settings.levelLabel || `Level ${(settings.levelIndex ?? 0) + 1}`}（当前模型不支持）`, true);
            selectedLevelValue = '__unsupported__';
        } else {
            const matchedByKey = settings.levelKey ? panelLevels.findIndex(level => level.key === settings.levelKey) : -1;
            const matchedByLabel = matchedByKey < 0 && settings.levelLabel
                ? panelLevels.findIndex(level => normalizeModelLabel(level.label) === normalizeModelLabel(settings.levelLabel))
                : -1;
            const resolvedIndex = matchedByKey >= 0 ? matchedByKey : (matchedByLabel >= 0 ? matchedByLabel : settings.levelIndex);
            if (resolvedIndex !== null && panelLevels[resolvedIndex]) {
                selectedLevelValue = String(resolvedIndex);
            } else if (settings.levelIndex !== null || settings.levelKey) {
                const fallbackValue = settings.levelIndex !== null ? String(settings.levelIndex) : '__missing__';
                const missingText = `${settings.levelLabel || `Level ${(settings.levelIndex ?? 0) + 1}`}${modelPrefState.scanned ? '（当前不可用）' : '（尚未读取）'}`;
                appendModelPrefOption(levelSelect, fallbackValue, missingText, modelPrefState.scanned);
                selectedLevelValue = fallbackValue;
            }
        }
        levelSelect.value = selectedLevelValue;
        if (levelSelect.value !== selectedLevelValue) levelSelect.value = '';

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

    const nativeModelBridge = {
        lviewMap: null,
        metaByProto: new WeakMap(),
    };

    function getPageWindow() {
        try {
            if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
        } catch {
            /* ignore sandbox access errors */
        }
        return window;
    }

    function findBardModeSwitcherElement() {
        const switchers = Array.from(document.querySelectorAll('bard-mode-switcher'));
        return switchers.find(el => el.querySelector(MODEL_MENU_BUTTON_SEL)) || switchers[0] || null;
    }

    function findAngularLViewMap(ctxId) {
        if (typeof ctxId !== 'number') return null;
        const cached = nativeModelBridge.lviewMap;
        if (cached && cached.has(ctxId)) {
            const lv = cached.get(ctxId);
            if (Array.isArray(lv) && lv[19] === ctxId) return cached;
        }
        const ns = getPageWindow().default_BardChatUi;
        if (!ns || typeof ns !== 'object') return null;
        for (const value of Object.values(ns)) {
            if (value instanceof Map && value.size > 10 && value.has(ctxId)) {
                const lv = value.get(ctxId);
                if (Array.isArray(lv) && lv[19] === ctxId) {
                    nativeModelBridge.lviewMap = value;
                    return value;
                }
            }
        }
        return null;
    }

    function findAngularLViewForElement(el) {
        if (!el) return null;
        const ctx = el.__ngContext__;
        if (Array.isArray(ctx)) {
            return ctx[0] === el
                ? ctx
                : (ctx.find(slot => Array.isArray(slot) && slot[0] === el) || null);
        }
        if (typeof ctx === 'number') {
            const lviewMap = findAngularLViewMap(ctx);
            if (!lviewMap) return null;
            const parentLv = lviewMap.get(ctx);
            if (Array.isArray(parentLv)) {
                const direct = parentLv.find(slot => Array.isArray(slot) && slot[0] === el);
                if (direct) return direct;
            }
            for (const lv of lviewMap.values()) {
                if (Array.isArray(lv) && lv[0] === el) return lv;
            }
        }
        return null;
    }

    function findAngularComponentForElement(el, predicate = null) {
        const lv = findAngularLViewForElement(el);
        if (!Array.isArray(lv)) return null;
        const candidate = lv[8];
        if (candidate && typeof candidate === 'object' && (!predicate || predicate(candidate))) return candidate;
        return lv.find(slot => slot && typeof slot === 'object' && (!predicate || predicate(slot))) || null;
    }

    function findBardModeSwitcherComponent() {
        const switcher = findBardModeSwitcherElement();
        return findAngularComponentForElement(switcher, slot => 'bardModeService' in slot);
    }

    function isThinkingLevelKey(value) {
        return typeof value === 'string' && value.startsWith('THINKING_LEVEL_') && value !== 'THINKING_LEVEL_UNSPECIFIED';
    }

    function safeCallSignal(obj, key) {
        const fn = obj && obj[key];
        if (typeof fn !== 'function' || fn.length !== 0) return undefined;
        try {
            return fn.call(obj);
        } catch {
            return undefined;
        }
    }

    function isBehaviorSubjectWith(val, predicate) {
        return !!(val && typeof val === 'object' && typeof val.next === 'function' && 'value' in val && predicate(val.value));
    }

    function resolveSwitcherMeta(comp) {
        const proto = Object.getPrototypeOf(comp);
        let meta = nativeModelBridge.metaByProto.get(proto);
        if (!meta) {
            meta = {};
            nativeModelBridge.metaByProto.set(proto, meta);
        }
        const protoNames = Object.getOwnPropertyNames(proto).filter(name => name !== 'constructor');

        if (!meta.selectModeKey) {
            meta.selectModeKey = protoNames.find((name) => {
                const fn = proto[name];
                if (typeof fn !== 'function') return false;
                const src = fn.toString();
                return src.includes('.modeId') && src.includes('.mode')
                    && (src.includes('startNewConversation') || src.includes('modeCategory'));
            }) || '';
        }

        if (!meta.upsellProp && meta.selectModeKey) {
            const src = proto[meta.selectModeKey].toString();
            const paramMatch = src.match(/^\s*(?:[a-zA-Z_$][\w$]*\s*)?\(\s*([a-zA-Z_$][\w$]*)/);
            if (paramMatch) {
                const propMatch = src.match(new RegExp(`if\\(\\s*${paramMatch[1]}\\.([a-zA-Z_$][\\w$]*)\\s*\\)`));
                if (propMatch) meta.upsellProp = propMatch[1];
            }
        }

        if (!meta.selectLevelKey) {
            meta.selectLevelKey = protoNames.find((name) => {
                const fn = proto[name];
                if (typeof fn !== 'function') return false;
                const src = fn.toString();
                return src.includes('.thinkingLevel') && src.includes('bardModeService') && src.includes('.disabled');
            }) || '';
        }

        if (!meta.levelListKey && meta.selectLevelKey) {
            const src = proto[meta.selectLevelKey].toString();
            const match = src.match(/this\.([a-zA-Z_$][\w$]*)\(\)\.find\([^)]*\.thinkingLevel/);
            if (match) meta.levelListKey = match[1];
        }

        if (!meta.modeListKey) {
            for (const key of Object.keys(comp)) {
                const val = safeCallSignal(comp, key);
                if (Array.isArray(val) && val.length > 0 && val[0] && typeof val[0] === 'object'
                    && 'modeId' in val[0] && 'title' in val[0] && 'modeCategory' in val[0]) {
                    meta.modeListKey = key;
                    break;
                }
            }
        }

        const modes = meta.modeListKey ? safeCallSignal(comp, meta.modeListKey) : null;
        const modeIds = new Set(Array.isArray(modes) ? modes.map(mode => mode && mode.modeId).filter(Boolean) : []);

        if (!meta.modeLevelsProp && Array.isArray(modes)) {
            for (const mode of modes) {
                if (!mode || typeof mode !== 'object') continue;
                for (const prop of Object.keys(mode)) {
                    const val = mode[prop];
                    if (Array.isArray(val) && val.length > 0 && val[0] && typeof val[0] === 'object'
                        && 'thinkingLevel' in val[0] && 'title' in val[0]) {
                        meta.modeLevelsProp = prop;
                        break;
                    }
                }
                if (meta.modeLevelsProp) break;
            }
        }

        if (!meta.levelListKey) {
            for (const key of Object.keys(comp)) {
                const val = safeCallSignal(comp, key);
                if (Array.isArray(val) && val.length > 0 && val[0] && typeof val[0] === 'object'
                    && 'thinkingLevel' in val[0] && 'title' in val[0]) {
                    meta.levelListKey = key;
                    break;
                }
            }
        }

        const svc = comp.bardModeService;
        if (svc && modeIds.size > 0 && !meta.svcModeKey) {
            meta.svcModeKey = Object.keys(svc).find(key =>
                isBehaviorSubjectWith(svc[key], value => typeof value === 'string' && modeIds.has(value))
            ) || '';
        }

        if (modeIds.size > 0 && !meta.compModeIdKey) {
            meta.compModeIdKey = Object.keys(comp).find(key => {
                const val = safeCallSignal(comp, key);
                return typeof val === 'string' && modeIds.has(val);
            }) || '';
        }

        if (svc && !meta.svcLevelKey) {
            meta.svcLevelKey = Object.keys(svc).find(key =>
                isBehaviorSubjectWith(svc[key], isThinkingLevelKey)
            ) || '';
        }

        if (!meta.compLevelKey) {
            meta.compLevelKey = Object.keys(comp).find(key => isThinkingLevelKey(safeCallSignal(comp, key))) || '';
        }

        return meta;
    }

    function mapRawThinkingLevels(rawLevels, activeLevelKey = '') {
        if (!Array.isArray(rawLevels)) return [];
        return rawLevels
            .filter(item => item && typeof item === 'object' && isThinkingLevelKey(item.thinkingLevel))
            .map((raw, index) => ({
                raw,
                index,
                key: raw.thinkingLevel,
                routingVariantId: raw.routingVariantId || '',
                label: normalizeText(raw.title) || raw.thinkingLevel,
                sublabel: normalizeText(raw.description),
                disabled: !!raw.disabled,
                checked: !!(activeLevelKey && raw.thinkingLevel === activeLevelKey),
            }));
    }

    function getNativeModelController() {
        const comp = findBardModeSwitcherComponent();
        if (!comp) return null;
        const meta = resolveSwitcherMeta(comp);
        if (!meta.selectModeKey || !meta.modeListKey) return null;
        const rawModes = safeCallSignal(comp, meta.modeListKey);
        if (!Array.isArray(rawModes) || !rawModes.length) return null;

        const svc = comp.bardModeService;
        const readCurrentModeId = () => {
            if (svc && meta.svcModeKey && svc[meta.svcModeKey] && typeof svc[meta.svcModeKey].value === 'string') {
                return svc[meta.svcModeKey].value;
            }
            if (meta.compModeIdKey) {
                const id = safeCallSignal(comp, meta.compModeIdKey);
                if (typeof id === 'string') return id;
            }
            return '';
        };
        const readServiceLevelKey = () => {
            if (svc && meta.svcLevelKey && svc[meta.svcLevelKey]) {
                const val = svc[meta.svcLevelKey].value;
                if (isThinkingLevelKey(val)) return val;
            }
            return '';
        };
        const readRawLevels = () => {
            if (meta.levelListKey) {
                const val = safeCallSignal(comp, meta.levelListKey);
                if (Array.isArray(val)) return val;
            }
            if (meta.modeLevelsProp) {
                const modeId = readCurrentModeId();
                const currentRaw = (safeCallSignal(comp, meta.modeListKey) || rawModes).find(m => m && m.modeId === modeId);
                if (currentRaw && Array.isArray(currentRaw[meta.modeLevelsProp])) {
                    return currentRaw[meta.modeLevelsProp];
                }
            }
            return [];
        };
        const readCurrentLevelKey = () => {
            const levels = readRawLevels();
            if (!levels.length) return '';
            const compVal = meta.compLevelKey ? safeCallSignal(comp, meta.compLevelKey) : undefined;
            if (isThinkingLevelKey(compVal) && levels.some(item => item && item.thinkingLevel === compVal)) {
                return compVal;
            }
            const svcVal = readServiceLevelKey();
            if (isThinkingLevelKey(svcVal) && levels.some(item => item && item.thinkingLevel === svcVal)) {
                return svcVal;
            }
            return '';
        };
        const readModes = () => {
            const modes = safeCallSignal(comp, meta.modeListKey) || rawModes;
            const currentId = readCurrentModeId();
            return modes
                .filter(raw => raw && raw.modeId)
                .map((raw, index) => {
                    const id = String(raw.modeId);
                    const locked = id.startsWith('upsell')
                        || !!(meta.upsellProp && raw[meta.upsellProp])
                        || !!raw.disabled
                        || raw.icon === 'lock';
                    const mode = {
                        raw,
                        index,
                        id,
                        label: normalizeText(raw.title),
                        sublabel: normalizeText(raw.description),
                        locked,
                        disabled: !!raw.disabled,
                        checked: id === currentId,
                        levels: meta.modeLevelsProp ? mapRawThinkingLevels(raw[meta.modeLevelsProp]) : [],
                    };
                    mode.short = modelDisplayName(mode);
                    return mode;
                });
        };
        const readLevels = () => mapRawThinkingLevels(readRawLevels(), readCurrentLevelKey());

        return {
            comp,
            meta,
            readCurrentModeId,
            readServiceLevelKey,
            readCurrentLevelKey,
            readModes,
            readLevels,
            selectMode(rawMode) {
                if (!rawMode) return false;
                comp[meta.selectModeKey](rawMode);
                return true;
            },
            selectLevel(levelKey, routingVariantId) {
                if (!meta.selectLevelKey || !isThinkingLevelKey(levelKey)) return false;
                comp[meta.selectLevelKey](levelKey, routingVariantId || undefined);
                return true;
            },
        };
    }

    function readNativeModelSnapshot(ctrl = getNativeModelController()) {
        if (!ctrl) return null;
        const modes = ctrl.readModes();
        if (!modes.length) return null;
        return {
            modes,
            levels: ctrl.readLevels(),
            currentModeId: ctrl.readCurrentModeId(),
            currentLevelKey: ctrl.readCurrentLevelKey(),
            serviceLevelKey: ctrl.readServiceLevelKey(),
        };
    }

    function updateModelOptionsCache(snapshot) {
        if (!snapshot || !snapshot.modes.length) {
            setModelPrefStatus('模型选择器尚未就绪');
            renderModelPrefPanel();
            return;
        }
        modelPrefState.modes = snapshot.modes.map(({ raw, ...mode }) => mode);
        modelPrefState.levels = snapshot.levels.map(({ raw, ...level }) => level);
        const checkedMode = snapshot.modes.find(mode => mode.checked);
        modelPrefState.levelsModeId = checkedMode ? checkedMode.id : '';
        modelPrefState.scanned = true;
        if (modelPrefState.settings.levelPreferMax && modelPrefState.settings.levelIndex === null && !modelPrefState.settings.levelKey && modelPrefState.levels.length) {
            const maxLevel = [...modelPrefState.levels].reverse().find(level => !level.disabled);
            if (maxLevel) {
                modelPrefState.settings.levelKey = maxLevel.key || '';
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

    function scanNativeModelOptions() {
        const snapshot = readNativeModelSnapshot();
        if (!snapshot) {
            setModelPrefStatus('模型选择器尚未就绪');
            renderModelPrefPanel();
            return null;
        }
        updateModelOptionsCache(snapshot);
        return snapshot;
    }

    function resolvePreferredMode(modes, settings = modelPrefState.settings) {
        if (!settings.modeId) return null;
        return modes.find(mode => mode.id === settings.modeId)
            || modes.find(mode => normalizeModelLabel(mode.label) === normalizeModelLabel(settings.modeLabel)
                && (!settings.modeSublabel || normalizeModelLabel(mode.sublabel) === normalizeModelLabel(settings.modeSublabel)))
            || null;
    }

    function resolvePreferredLevel(levels, settings = modelPrefState.settings) {
        if (settings.levelKey) {
            const byKey = levels.find(level => level.key === settings.levelKey);
            if (byKey) return byKey;
        }
        if (settings.levelIndex === null && !settings.levelKey) {
            return settings.levelPreferMax ? ([...levels].reverse().find(level => !level.disabled) || null) : null;
        }
        if (settings.levelLabel) {
            const byLabel = levels.find(level => normalizeModelLabel(level.label) === normalizeModelLabel(settings.levelLabel));
            if (byLabel) return byLabel;
        }
        return Number.isInteger(settings.levelIndex) ? (levels[settings.levelIndex] || null) : null;
    }

    function applyModelPreference(reason = 'auto') {
        if (modelPrefState.applying) {
            modelPrefState.applyAgain = true;
            return false;
        }
        modelPrefState.applying = true;
        try {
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

            const ctrl = getNativeModelController();
            if (!ctrl) {
                modelPrefState.lastApplyFailure = 'no-picker';
                setModelPrefStatus('未找到 Gemini 模型选择器');
                return false;
            }

            let snapshot = readNativeModelSnapshot(ctrl);
            if (!snapshot || !snapshot.modes.length) {
                modelPrefState.lastApplyFailure = 'not-ready';
                setModelPrefStatus('模型选择器尚未就绪');
                return false;
            }
            updateModelOptionsCache(snapshot);
            if (settings.levelPreferMax && modelPrefState.settings.levelIndex !== null) {
                settings.levelKey = modelPrefState.settings.levelKey;
                settings.levelIndex = modelPrefState.settings.levelIndex;
                settings.levelLabel = modelPrefState.settings.levelLabel;
                settings.levelSublabel = modelPrefState.settings.levelSublabel;
                settings.levelPreferMax = false;
            }

            const notes = [];
            let changed = false;

            if (enforceMode) {
                const desiredMode = resolvePreferredMode(snapshot.modes, settings);
                if (!desiredMode) {
                    notes.push('保存的模型当前未读取到');
                } else if (desiredMode.locked || desiredMode.disabled) {
                    notes.push(`${modelDisplayName(desiredMode) || desiredMode.label} 当前无权限`);
                } else {
                    if (ctrl.readCurrentModeId() !== desiredMode.id) {
                        ctrl.selectMode(desiredMode.raw);
                        if (ctrl.readCurrentModeId() !== desiredMode.id) {
                            notes.push('模型切换被当前工具限制');
                        } else {
                            changed = true;
                            snapshot = readNativeModelSnapshot(ctrl) || snapshot;
                            updateModelOptionsCache(snapshot);
                        }
                    }
                    const expectedShort = modelDisplayName(desiredMode);
                    if (expectedShort && settings.modeId === modelPrefState.settings.modeId
                        && normalizeModelLabel(expectedShort) !== normalizeModelLabel(modelPrefState.settings.modeShort)) {
                        modelPrefState.settings.modeShort = expectedShort;
                        saveModelPreference();
                    }
                }
            }

            if (enforceLevel) {
                const levels = ctrl.readLevels();
                const desiredLevel = resolvePreferredLevel(levels, settings);
                if (!desiredLevel) {
                    notes.push(levels.length ? '保存的推理等级当前未读取到' : '当前模型不支持推理等级');
                } else if (desiredLevel.disabled) {
                    notes.push(`${desiredLevel.label} 当前不可用`);
                } else if (ctrl.readCurrentLevelKey() !== desiredLevel.key) {
                    if (ctrl.selectLevel(desiredLevel.key, desiredLevel.routingVariantId)) {
                        changed = true;
                        snapshot = readNativeModelSnapshot(ctrl) || snapshot;
                        updateModelOptionsCache(snapshot);
                    } else {
                        notes.push('推理等级控制尚未就绪');
                    }
                }
            }

            const modeName = enforceMode ? preferredModeDisplayName(settings) : '';
            const levelName = enforceLevel && !isPreferredLevelUnsupported(settings)
                ? (settings.levelLabel || (Number.isInteger(settings.levelIndex) ? `Level ${settings.levelIndex + 1}` : ''))
                : '';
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
            modelPrefState.applying = false;
            modelPrefState.lastApplyFinishedAt = performance.now();
            renderModelPrefPanel();
            if (modelPrefState.applyAgain) {
                modelPrefState.applyAgain = false;
                scheduleModelPrefAutoApply('queued', 120);
            }
        }
    }

    function scheduleModelPrefVerification(delay = 1200) {
        if (modelPrefState.verifyTimer) clearTimeout(modelPrefState.verifyTimer);
        modelPrefState.verifyTimer = setTimeout(() => {
            modelPrefState.verifyTimer = 0;
            if (!modelPrefState.settings.enabled || !hasModelPrefSelection()) return;
            if (modelPrefState.lastCycleAt && performance.now() - modelPrefState.lastCycleAt < 1200) return;
            applyModelPreference('verify');
        }, delay);
    }

    function scheduleModelPrefAutoApply(reason = 'auto', delay = 320, attempt = 0) {
        if (!modelPrefState.settings.enabled || !hasModelPrefSelection()) return;
        const userTriggered = reason === 'manual' || reason === 'panel' || reason === 'scope' || reason === 'menu';
        if (!userTriggered && modelPrefState.lastCycleAt && performance.now() - modelPrefState.lastCycleAt < 1200) return;
        if (modelPrefState.applyTimer) clearTimeout(modelPrefState.applyTimer);
        modelPrefState.applyTimer = setTimeout(async () => {
            modelPrefState.applyTimer = 0;
            if (!userTriggered && modelPrefState.lastCycleAt && performance.now() - modelPrefState.lastCycleAt < 1200) return;
            if (reason !== 'queued' && reason !== 'retry' && modelPrefState.lastApplyFinishedAt && performance.now() - modelPrefState.lastApplyFinishedAt < 1200) return;
            modelPrefState.lastAutoApplyAt = performance.now();
            let applied = applyModelPreference(reason);
            let retryable = modelPrefState.lastApplyFailure === 'no-picker' || modelPrefState.lastApplyFailure === 'not-ready' || modelPrefState.lastApplyFailure === 'error';
            while (!applied && retryable && attempt < 12) {
                attempt += 1;
                await sleep(500);
                if (!userTriggered && modelPrefState.lastCycleAt && performance.now() - modelPrefState.lastCycleAt < 1200) return;
                applied = applyModelPreference('retry');
                retryable = modelPrefState.lastApplyFailure === 'no-picker' || modelPrefState.lastApplyFailure === 'not-ready' || modelPrefState.lastApplyFailure === 'error';
            }
            if (applied && (reason === 'init' || reason === 'route' || reason === 'picker' || reason === 'retry')) {
                scheduleModelPrefVerification(1200);
            }
        }, delay);
    }

    function scheduleModelOptionsScan(delay = 400, attempt = 0) {
        if (modelPrefState.scanned && !modelPrefState.panelOpen) return;
        if (modelPrefState.scanTimer) clearTimeout(modelPrefState.scanTimer);
        modelPrefState.scanTimer = setTimeout(() => {
            modelPrefState.scanTimer = 0;
            const snapshot = scanNativeModelOptions();
            if (!snapshot && attempt < 12) scheduleModelOptionsScan(500, attempt + 1);
        }, delay);
    }

    function showModelToast(text, duration = 1600) {
        if (!document.body || !text) return;
        let toast = modelPrefState.toastEl;
        if (!toast || !toast.isConnected) {
            toast = document.getElementById(MODEL_TOAST_ID);
            if (!toast) {
                toast = document.createElement('div');
                toast.id = MODEL_TOAST_ID;
                toast.setAttribute('role', 'status');
                toast.setAttribute('aria-live', 'polite');
            }
            document.body.appendChild(toast);
            modelPrefState.toastEl = toast;
        }
        toast.textContent = text;
        toast.dataset.visible = 'true';
        if (modelPrefState.toastTimer) clearTimeout(modelPrefState.toastTimer);
        modelPrefState.toastTimer = setTimeout(() => {
            modelPrefState.toastTimer = 0;
            if (toast && toast.isConnected) toast.dataset.visible = 'false';
        }, duration);
    }

    function shouldHandleModelTabCycle(event) {
        if (!modelPrefState.tabCycleEnabled) return false;
        if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey || event.isComposing || event.defaultPrevented) {
            return false;
        }
        if (modelPrefState.panelOpen) return false;
        if (document.querySelector('.cdk-overlay-pane [role="menu"], .cdk-overlay-pane [role="dialog"], .cdk-overlay-pane [role="listbox"], .cdk-overlay-pane compact-periodic-picker, mat-dialog-container')) {
            return false;
        }
        const target = event.target;
        if (target && target.closest) {
            if (target.closest(`#${MODEL_PREF_HOST_ID}, [role="dialog"], [role="menu"], [role="listbox"], .cdk-overlay-pane, mat-dialog-container`)) {
                return false;
            }
            const editable = target.closest('input, textarea, select, [contenteditable="true"], .ql-editor');
            if (editable) {
                if (editable.matches('input, textarea, select')) return false;
                if (!editable.closest('input-area-v2')) return false;
            }
        }
        return true;
    }

    function cycleModel(step = 1) {
        const ctrl = getNativeModelController();
        if (!ctrl) return false;
        const modes = ctrl.readModes();
        const usable = modes.filter(mode => !mode.locked && !mode.disabled);
        if (usable.length < 2) {
            showModelToast('当前无其他可切换模型');
            return false;
        }

        const prevLevelKey = ctrl.readCurrentLevelKey() || ctrl.readServiceLevelKey() || modelPrefState.lastCycleLevelKey;
        if (isThinkingLevelKey(prevLevelKey)) {
            modelPrefState.lastCycleLevelKey = prevLevelKey;
            const prevLevelObj = ctrl.readLevels().find(level => level.key === prevLevelKey);
            if (prevLevelObj) modelPrefState.lastCycleRoutingVariantId = prevLevelObj.routingVariantId || '';
        }

        const currentId = ctrl.readCurrentModeId();
        const currentIdx = usable.findIndex(mode => mode.id === currentId);
        const nextIdx = currentIdx < 0 ? 0 : (currentIdx + step + usable.length) % usable.length;
        const targetMode = usable[nextIdx];

        ctrl.selectMode(targetMode.raw);
        if (ctrl.readCurrentModeId() !== targetMode.id) {
            showModelToast('当前工具状态不允许切换模型');
            return false;
        }

        const afterLevels = ctrl.readLevels();
        if (afterLevels.length > 0 && modelPrefState.lastCycleLevelKey) {
            const afterLevelKey = ctrl.readCurrentLevelKey();
            if (afterLevelKey !== modelPrefState.lastCycleLevelKey) {
                const match = afterLevels.find(level => !level.disabled && level.key === modelPrefState.lastCycleLevelKey);
                if (match) ctrl.selectLevel(match.key, match.routingVariantId || modelPrefState.lastCycleRoutingVariantId);
            }
        }

        modelPrefState.lastCycleAt = performance.now();
        if (modelPrefState.verifyTimer) {
            clearTimeout(modelPrefState.verifyTimer);
            modelPrefState.verifyTimer = 0;
        }
        markModelPrefManualOverride('mode');
        const snapshot = readNativeModelSnapshot(ctrl);
        if (snapshot) updateModelOptionsCache(snapshot);

        const modeName = targetMode.short || targetMode.label;
        const finalLevels = ctrl.readLevels();
        const finalLevelKey = ctrl.readCurrentLevelKey();
        const levelObj = finalLevels.find(level => level.key === finalLevelKey);
        const label = levelObj ? `${modeName} · ${levelObj.label}` : modeName;
        showModelToast(`模型 → ${label}`);
        return true;
    }

    function installModelTabShortcut() {
        if (modelPrefState.tabShortcutInstalled) return;
        modelPrefState.tabShortcutInstalled = true;
        document.addEventListener('keydown', (event) => {
            if (!shouldHandleModelTabCycle(event)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            event.stopPropagation();
            cycleModel(event.shiftKey ? -1 : 1);
        }, true);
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
        registerMenu(`Tab 切换模型：${modelPrefState.tabCycleEnabled ? '开' : '关'}`, () => {
            modelPrefState.tabCycleEnabled = !modelPrefState.tabCycleEnabled;
            writePref(MODEL_TAB_CYCLE_STORAGE_KEY, modelPrefState.tabCycleEnabled);
            refreshAllMenus();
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
                scheduleModelPrefAutoApply('route', 300);
            } else if (!modelPrefState.applying && mutationAddsModelPicker(mutations)) {
                scheduleModelPrefAutoApply('picker', 350);
                scheduleModelOptionsScan(350);
            }
            syncQueueRoute();
            syncQuoteRoute();
            if (quoteState.enabled && getCurrentQuotes(false).length) {
                renderQuoteTray();
            }
            const touchesResponse = mutations.some((mutation) => {
                const target = mutation.target;
                const el = target && (target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement);
                return !!(el && el.closest && el.closest('model-response, message-content, .markdown, .model-response-text'));
            });
            if (touchesResponse) queueState.lastResponseMutationAt = performance.now();
            if (queueState.enabled) {
                scheduleQueueSendButtonSync(30);
                if (getCurrentQueueItems(false).length) scheduleQueuePump(120);
            }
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
        setupMultiQuoteToggle();
        setupModelPreferenceMenus();
    });

    function init() {
        if (document.documentElement) {
            document.documentElement.setAttribute(GEMINI_ENH_LOADED_ATTR, 'true');
        }
        ensureStyle('gemini-enh-styles', STYLES);
        ensureStyle('gemini-model-pref-style', MODEL_PREF_STYLES);
        refreshAllMenus();
        applyTocState();
        applyQueueState();
        applyMultiQuoteState();
        installMultiQuoteHandlers();
        installModelPrefNativeOverride();
        installModelTabShortcut();
        renderModelPrefPanel();
        scheduleModelOptionsScan(400);
        scheduleModelPrefAutoApply('init', 400);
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
