// ==UserScript==
// @name         chatgpt model selection
// @namespace    https://loongphy.com
// @version      2.0.0
// @description  Set default ChatGPT model & reasoning effort (default High, falling back to highest available lower reasoning level) when server policy leaves thinking_effort unset, dynamically reading available options from /backend-api/models
// @author       Loongphy
// @license      PolyForm-Noncommercial-1.0.0; https://polyformproject.org/licenses/noncommercial/1.0.0/
// @match        https://chatgpt.com/*
// @icon         https://chatgpt.com/favicon.ico
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
    "use strict";

    // ================================================================
    //  Config & Storage
    // ================================================================
    const K_VERSION = "cms_version";
    const K_EFFORT = "cms_effort";
    const K_CATALOG = "cms_catalog";

    const DEFAULT_VERSION = "latest";
    const DEFAULT_EFFORT = "extended";

    const EFFORT_RANK = {
        zero: 0,
        instant: 0,
        min: 1,
        standard: 2,
        extended: 3,
        xhigh: 4,
        max: 5,
        ultra: 6,
    };

    function getVersion() {
        return GM_getValue(K_VERSION, DEFAULT_VERSION);
    }

    function getEffort() {
        return GM_getValue(K_EFFORT, DEFAULT_EFFORT);
    }

    function saveVersion(v) {
        GM_setValue(K_VERSION, v);
    }

    function saveEffort(v) {
        GM_setValue(K_EFFORT, v);
    }

    function loadCachedCatalog() {
        try {
            const raw = GM_getValue(K_CATALOG, "");
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }

    function saveCachedCatalog(catalog) {
        try {
            GM_setValue(K_CATALOG, JSON.stringify(catalog));
        } catch (_) {}
    }

    // ================================================================
    //  Catalog Extraction & Preset Resolution
    // ================================================================
    /**
     * Extract available model versions and intelligence presets from
     * GET /backend-api/models response.
     */
    function extractCatalog(modelsData) {
        if (!modelsData || !Array.isArray(modelsData.versions)) return [];

        const modelTitleBySlug = new Map();
        if (Array.isArray(modelsData.models)) {
            for (const m of modelsData.models) {
                if (m && m.slug && m.title) {
                    modelTitleBySlug.set(m.slug, m.title);
                }
            }
        }

        const catalog = [];

        for (const v of modelsData.versions) {
            if (!v || v.enabled === false || !Array.isArray(v.intelligence_presets)) {
                continue;
            }
            const seenKeys = new Set();
            const presets = [];

            for (const p of v.intelligence_presets) {
                if (!p || !p.model_slug) continue;
                if (p.preset_type != null && p.preset_type !== "available") continue;

                const key =
                    p.thinking_effort ||
                    (p.lane === "instant" ? "instant" : p.lane) ||
                    String(p.title || "").toLowerCase();
                if (!key || seenKeys.has(key)) continue;
                seenKeys.add(key);

                presets.push({
                    id: p.id,
                    key,
                    title:
                        p.title ||
                        p.selected_display_title ||
                        p.thinking_effort ||
                        p.model_slug,
                    modelSlug: p.model_slug,
                    thinkingEffort: p.thinking_effort ?? null,
                    lane: p.lane || null,
                });
            }

            if (presets.length === 0) continue;

            const label =
                v.display_text_for_intelligence ||
                v.display_text_full ||
                v.display_text ||
                v.id;
            const flagship = modelTitleBySlug.get(presets[0].modelSlug) || "";
            const subtitle =
                v.id !== DEFAULT_VERSION &&
                v.display_text_full &&
                v.display_text_full !== label
                    ? v.display_text_full
                    : "";

            catalog.push({
                id: v.id,
                isDefault: false,
                label,
                flagship,
                dropdownLabel: label,
                subtitle,
                slugs: Array.isArray(v.slugs) ? v.slugs : [],
                presets,
            });
        }

        const defaultSlug = modelsData.default_model_slug;
        const defaultEntry =
            catalog.find((v) => v.id === DEFAULT_VERSION) ||
            (defaultSlug &&
                catalog.find((v) => v.slugs.includes(defaultSlug))) ||
            catalog[0];

        if (defaultEntry) {
            defaultEntry.isDefault = true;
            defaultEntry.dropdownLabel =
                defaultEntry.flagship && defaultEntry.flagship !== defaultEntry.label
                    ? "Default (" + defaultEntry.flagship + ")"
                    : "Default";
        }

        return catalog.map(({ slugs, flagship, ...entry }) => entry);
    }

    function getEffortRank(preset) {
        if (preset.key in EFFORT_RANK) return EFFORT_RANK[preset.key];
        if (preset.thinkingEffort && preset.thinkingEffort in EFFORT_RANK) {
            return EFFORT_RANK[preset.thinkingEffort];
        }
        return null;
    }

    function isReasoningPreset(preset) {
        const rank = getEffortRank(preset);
        if (rank != null) return rank > 0;
        return preset.lane === "thinking" || preset.thinkingEffort != null;
    }

    /**
     * Pick High (extended), or the highest available lower reasoning preset.
     * Falls back to the lowest reasoning preset above High, then last preset.
     */
    function pickAutoHighPreset(presets) {
        const highMatch = presets.find(
            (p) =>
                p.key === "extended" ||
                p.thinkingEffort === "extended" ||
                String(p.title || "").toLowerCase() === "high",
        );
        if (highMatch) return highMatch;

        const reasoning = presets.filter(isReasoningPreset);
        if (reasoning.length > 0) {
            const atOrBelowHigh = reasoning
                .filter((p) => {
                    const rank = getEffortRank(p);
                    return rank == null || rank <= EFFORT_RANK.extended;
                })
                .sort((a, b) => (getEffortRank(a) ?? 3) - (getEffortRank(b) ?? 3));

            if (atOrBelowHigh.length > 0) {
                return atOrBelowHigh[atOrBelowHigh.length - 1];
            }

            const aboveHigh = [...reasoning].sort(
                (a, b) => (getEffortRank(a) ?? 99) - (getEffortRank(b) ?? 99),
            );
            return aboveHigh[0];
        }

        return presets[presets.length - 1];
    }

    /**
     * Resolve saved version & effort against the live catalog, falling back
     * to High (or highest available lower reasoning preset) if missing.
     */
    function resolvePreset(catalog, savedVersionId, savedEffortKey) {
        if (!Array.isArray(catalog) || catalog.length === 0) return null;

        const version =
            catalog.find((v) => v.id === savedVersionId) ||
            catalog.find((v) => v.isDefault) ||
            catalog.find((v) => v.id === DEFAULT_VERSION) ||
            catalog[0];

        let preset = null;
        if (savedEffortKey && savedEffortKey !== "auto") {
            const lower = String(savedEffortKey).toLowerCase();
            preset = version.presets.find(
                (p) => p.key === savedEffortKey || p.title.toLowerCase() === lower,
            );
        }
        if (!preset) {
            preset = pickAutoHighPreset(version.presets);
        }

        return preset ? { version, preset } : null;
    }

    // ================================================================
    //  Fetch Interception (Chat mode only)
    // ================================================================
    const pageWindow = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;

    let latestCatalog = null;
    let activeTarget = null;
    let inFlightModels = null;

    function getPathname(input) {
        try {
            const rawUrl = typeof input === "string" ? input : input?.url;
            if (!rawUrl) return "";
            return new URL(rawUrl, pageWindow.location.href).pathname;
        } catch (_) {
            return "";
        }
    }

    function getMethod(input, init) {
        const m =
            init?.method ||
            (typeof input === "object" && input !== null ? input.method : "") ||
            "GET";
        return String(m).toUpperCase();
    }

    function rebuildJsonResponse(resp, data) {
        const headers = new Headers(resp.headers);
        headers.delete("content-length");
        headers.delete("content-encoding");
        return new Response(JSON.stringify(data), {
            status: resp.status,
            statusText: resp.statusText,
            headers,
        });
    }

    async function extractRequestJson(input, init) {
        try {
            if (typeof init?.body === "string") {
                return JSON.parse(init.body);
            }
            if (typeof Request !== "undefined" && input instanceof Request) {
                const text = await input.clone().text();
                return text ? JSON.parse(text) : null;
            }
        } catch (_) {}
        return null;
    }

    async function handleModelsResponse(resp) {
        if (!resp.ok) return resp;
        try {
            const data = await resp.clone().json();
            const catalog = extractCatalog(data);
            if (catalog.length > 0) {
                latestCatalog = catalog;
                saveCachedCatalog(catalog);
            }

            const serverEffort = data?.workspace_model_policy?.selection?.thinking_effort;
            if (serverEffort != null) {
                activeTarget = {
                    applied: false,
                    reason: "server_policy_set",
                    model: data.workspace_model_policy.selection.model ?? null,
                    effort: serverEffort,
                };
                return resp;
            }

            const resolved = resolvePreset(catalog, getVersion(), getEffort());
            if (!resolved) {
                activeTarget = { applied: false, reason: "no_preset" };
                return resp;
            }

            data.default_model_slug = resolved.preset.modelSlug;
            data.workspace_model_policy = {
                ...(data.workspace_model_policy || {}),
                selection: {
                    ...(data.workspace_model_policy?.selection || {}),
                    model: resolved.preset.modelSlug,
                    thinking_effort: resolved.preset.thinkingEffort,
                },
                new_thread_precedence: "prefer_policy",
            };

            activeTarget = {
                applied: true,
                reason: "applied",
                model: resolved.preset.modelSlug,
                effort: resolved.preset.thinkingEffort,
                versionLabel: resolved.version.label,
                presetTitle: resolved.preset.title,
            };

            return rebuildJsonResponse(resp, data);
        } catch (_) {
            return resp;
        }
    }

    function installFetchHook() {
        const origFetch = pageWindow.fetch;
        if (typeof origFetch !== "function" || origFetch._cmsHooked) return;

        const wrappedFetch = async function (input, init) {
            const pathname = getPathname(input);

            if (pathname === "/backend-api/models" && getMethod(input, init) === "GET") {
                let releaseInFlight;
                const tracker = new Promise((resolve) => {
                    releaseInFlight = resolve;
                });
                inFlightModels = tracker;
                try {
                    const resp = await origFetch.apply(this, arguments);
                    return await handleModelsResponse(resp);
                } finally {
                    releaseInFlight();
                    if (inFlightModels === tracker) {
                        inFlightModels = null;
                    }
                }
            }

            if (
                pathname === "/backend-api/conversation/init" &&
                getMethod(input, init) === "POST"
            ) {
                const reqBody = await extractRequestJson(input, init);
                const resp = await origFetch.apply(this, arguments);
                if (!resp.ok) return resp;

                const isNewChatThread =
                    reqBody != null &&
                    !reqBody.conversation_id &&
                    (!reqBody.conversation_origin ||
                        reqBody.conversation_origin === "chat");

                if (!isNewChatThread) return resp;

                if (inFlightModels) {
                    await Promise.race([
                        inFlightModels,
                        new Promise((resolve) => setTimeout(resolve, 3000)),
                    ]);
                }

                if (!activeTarget?.applied || !activeTarget.model) {
                    return resp;
                }

                try {
                    const data = await resp.clone().json();
                    data.default_model_slug = activeTarget.model;
                    data.intended_default_model_slug = activeTarget.model;
                    return rebuildJsonResponse(resp, data);
                } catch (_) {
                    return resp;
                }
            }

            return origFetch.apply(this, arguments);
        };

        wrappedFetch._cmsHooked = true;
        pageWindow.fetch = wrappedFetch;
    }

    installFetchHook();

    // ================================================================
    //  Settings Modal (ChatGPT Native CSS Tokens)
    // ================================================================
    function ensureStyles() {
        if (document.getElementById("cms-styles")) return;
        const style = document.createElement("style");
        style.id = "cms-styles";
        style.textContent = `
#cms-ui, #cms-ui * {
    box-sizing: border-box;
}
#cms-ui {
    position: fixed;
    inset: 0;
    z-index: 999999;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: var(--modal-backdrop-background, rgba(0, 0, 0, 0.5));
    backdrop-filter: var(--modal-backdrop-fade-filter, blur(1px));
    font-family: var(--font-content, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
}
#cms-ui .cms-panel {
    width: min(440px, 100%);
    background: var(--app-color-background-elevated-primary, var(--color-surface-elevated, #1b1b1b));
    color: var(--app-color-text-foreground, var(--color-text-primary, #ededed));
    border-radius: var(--radius-form-dialog, 24px);
    box-shadow: var(--modal-backdrop-fade-shadow, 0 8px 16px rgba(0, 0, 0, 0.35));
    border: 1px solid var(--app-color-border-light, rgba(255, 255, 255, 0.08));
    padding: 20px 22px;
    font-size: 14px;
    line-height: 1.45;
}
#cms-ui .cms-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 18px;
}
#cms-ui .cms-title {
    margin: 0;
    font-size: 18px;
    font-weight: 600;
    line-height: 1.3;
    color: var(--app-color-text-foreground, var(--color-text-primary, #ededed));
}
#cms-ui .cms-subtitle {
    margin-top: 4px;
    font-size: 13px;
    color: var(--app-color-text-foreground-tertiary, var(--color-text-tertiary, #afafaf));
}
#cms-ui .cms-close {
    flex-shrink: 0;
    width: 32px;
    height: 32px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    border-radius: 9999px;
    background: transparent;
    color: var(--app-color-text-foreground-tertiary, var(--color-text-tertiary, #afafaf));
    font-size: 16px;
    line-height: 1;
    cursor: pointer;
    font-family: inherit;
    transition: background-color 0.12s, color 0.12s;
}
#cms-ui .cms-close:hover {
    background: var(--app-color-background-button-tertiary-hover, rgba(128, 128, 128, 0.14));
    color: var(--app-color-text-foreground, var(--color-text-primary, #ededed));
}
#cms-ui .cms-section {
    margin-bottom: 16px;
}
#cms-ui .cms-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--app-color-text-foreground-secondary, var(--color-text-secondary, #cdcdcd));
    margin-bottom: 8px;
}
#cms-ui .cms-seg {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    padding: 3px;
    background: var(--segmented-control-background, rgba(128, 128, 128, 0.14));
    border-radius: var(--radius-button-action, 9999px);
}
#cms-ui .cms-seg[data-wrapped="true"] {
    border-radius: 14px;
}
#cms-ui .cms-seg-btn {
    flex: 1 1 auto;
    min-width: 0;
    padding: 7px 12px;
    border: none;
    border-radius: var(--radius-button-action, 9999px);
    background: transparent;
    color: var(--app-color-text-foreground-tertiary, var(--color-text-tertiary, #afafaf));
    font-size: 13px;
    font-weight: 400;
    font-family: inherit;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 0.12s, color 0.12s, box-shadow 0.12s;
}
#cms-ui .cms-seg-btn:hover {
    color: var(--app-color-text-foreground, var(--color-text-primary, #ededed));
}
#cms-ui .cms-seg-btn[data-active="true"] {
    background: var(--segmented-control-thumb-background, rgba(128, 128, 128, 0.28));
    color: var(--app-color-text-foreground, var(--color-text-primary, #ededed));
    box-shadow: var(--segmented-control-thumb-shadow, none);
    font-weight: 500;
}
#cms-ui .cms-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 0;
    border-top: 1px solid var(--app-color-border-light, var(--app-color-border, rgba(128, 128, 128, 0.16)));
}
#cms-ui .cms-row-info {
    min-width: 0;
}
#cms-ui .cms-row-title {
    font-size: 13px;
    font-weight: 500;
    color: var(--app-color-text-foreground-secondary, var(--color-text-secondary, #cdcdcd));
}
#cms-ui .cms-row-desc {
    margin-top: 2px;
    font-size: 12px;
    color: var(--app-color-text-foreground-tertiary, var(--color-text-tertiary, #afafaf));
}
#cms-ui .cms-select-wrap {
    position: relative;
    flex-shrink: 0;
}
#cms-ui .cms-select-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 210px;
    padding: 7px 12px;
    border-radius: var(--radius-button-action, 9999px);
    background: var(--app-color-background-button-secondary, rgba(128, 128, 128, 0.16));
    color: var(--app-color-text-button-secondary, var(--app-color-text-foreground, #ededed));
    border: 1px solid var(--app-color-border-light, rgba(128, 128, 128, 0.16));
    font-size: 13px;
    font-weight: 500;
    font-family: inherit;
    cursor: pointer;
    transition: background-color 0.12s;
}
#cms-ui .cms-select-btn:hover {
    background: var(--app-color-background-button-secondary-hover, rgba(128, 128, 128, 0.24));
}
#cms-ui .cms-select-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
#cms-ui .cms-select-caret {
    flex-shrink: 0;
    font-size: 11px;
    opacity: 0.75;
}
#cms-ui .cms-menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    min-width: 220px;
    max-height: 240px;
    overflow-y: auto;
    z-index: 10;
    padding: 4px;
    background: var(--app-color-background-elevated-secondary, var(--color-surface-elevated-secondary, #303030));
    border: 1px solid var(--app-color-border, rgba(128, 128, 128, 0.24));
    border-radius: 14px;
    box-shadow: var(--shadow-dropdown-overlay, 0 8px 16px rgba(0, 0, 0, 0.24));
}
#cms-ui .cms-menu-item {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border: none;
    border-radius: 10px;
    background: transparent;
    color: var(--app-color-text-foreground, var(--color-text-primary, #ededed));
    font-size: 13px;
    font-family: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.1s;
}
#cms-ui .cms-menu-item:hover {
    background: var(--app-color-background-button-tertiary-hover, rgba(128, 128, 128, 0.14));
}
#cms-ui .cms-menu-item-sub {
    display: block;
    font-size: 11px;
    color: var(--app-color-text-foreground-tertiary, var(--color-text-tertiary, #afafaf));
}
#cms-ui .cms-menu-check {
    flex-shrink: 0;
    font-size: 12px;
    color: var(--app-color-text-foreground, var(--color-text-primary, #ededed));
}
#cms-ui .cms-status {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 12px;
    background: var(--app-color-background-elevated-secondary, var(--color-surface-elevated-secondary, #303030));
    border: 1px solid var(--app-color-border-light, rgba(128, 128, 128, 0.14));
    font-size: 12px;
    color: var(--app-color-text-foreground-secondary, var(--color-text-secondary, #cdcdcd));
    margin-bottom: 16px;
    word-break: break-word;
}
#cms-ui .cms-dot {
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    margin-top: 5px;
    flex-shrink: 0;
    background: var(--app-color-text-foreground-tertiary, var(--color-text-tertiary, #afafaf));
}
#cms-ui .cms-dot[data-active="true"] {
    background: var(--app-color-text-success, #40c977);
}
#cms-ui .cms-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}
#cms-ui .cms-actions {
    display: flex;
    align-items: center;
    gap: 8px;
}
#cms-ui .cms-btn-ghost {
    padding: 8px 12px;
    border: none;
    border-radius: var(--radius-button-action, 9999px);
    background: transparent;
    color: var(--app-color-text-foreground-tertiary, var(--color-text-tertiary, #afafaf));
    font-size: 13px;
    font-weight: 500;
    font-family: inherit;
    cursor: pointer;
    transition: background-color 0.12s, color 0.12s;
}
#cms-ui .cms-btn-ghost:hover {
    background: var(--app-color-background-button-tertiary-hover, rgba(128, 128, 128, 0.14));
    color: var(--app-color-text-foreground, var(--color-text-primary, #ededed));
}
#cms-ui .cms-btn-sec {
    padding: 8px 16px;
    border: none;
    border-radius: var(--radius-button-action, 9999px);
    background: var(--app-color-background-button-secondary, rgba(128, 128, 128, 0.16));
    color: var(--app-color-text-button-secondary, var(--app-color-text-foreground, #ededed));
    font-size: 13px;
    font-weight: 500;
    font-family: inherit;
    cursor: pointer;
    transition: background-color 0.12s;
}
#cms-ui .cms-btn-sec:hover {
    background: var(--app-color-background-button-secondary-hover, rgba(128, 128, 128, 0.24));
}
#cms-ui .cms-btn-pri {
    padding: 8px 18px;
    border: none;
    border-radius: var(--radius-button-action, 9999px);
    background: var(--app-color-background-button-primary, #ededed);
    color: var(--app-color-text-button-primary, #0d0d0d);
    font-size: 13px;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    transition: background-color 0.12s;
}
#cms-ui .cms-btn-pri:hover {
    background: var(--app-color-background-button-primary-hover, #ffffffcc);
}
#cms-ui button:focus-visible {
    outline: 2px solid var(--app-color-border-focus, #3a83f7);
    outline-offset: 2px;
}
`;
        (document.head || document.documentElement).appendChild(style);
    }

    function openSettings() {
        const old = document.getElementById("cms-ui");
        if (old) old.remove();

        ensureStyles();

        const catalog =
            latestCatalog && latestCatalog.length > 0
                ? latestCatalog
                : loadCachedCatalog();

        function make(tag, className, kids) {
            const el = document.createElement(tag);
            if (className) el.className = className;
            if (kids) {
                kids.forEach((k) => {
                    if (k == null) return;
                    el.appendChild(
                        typeof k === "string" ? document.createTextNode(k) : k,
                    );
                });
            }
            return el;
        }

        const overlay = document.createElement("div");
        overlay.id = "cms-ui";

        const panel = make("div", "cms-panel");
        panel.addEventListener("click", (e) => e.stopPropagation());

        let menuOpen = false;
        let menuEl = null;

        function closeDropdown() {
            menuOpen = false;
            if (menuEl) {
                menuEl.remove();
                menuEl = null;
            }
        }

        function closeModal() {
            closeDropdown();
            document.removeEventListener("keydown", onKeyDown);
            overlay.remove();
        }

        function onKeyDown(e) {
            if (e.key === "Escape") {
                if (menuOpen) {
                    closeDropdown();
                } else {
                    closeModal();
                }
            }
        }

        document.addEventListener("keydown", onKeyDown);
        overlay.addEventListener("click", (e) => {
            if (e.target === overlay) {
                closeModal();
            } else if (menuOpen) {
                closeDropdown();
            }
        });
        panel.addEventListener("click", () => {
            if (menuOpen) closeDropdown();
        });

        const closeBtn = make("button", "cms-close", ["✕"]);
        closeBtn.type = "button";
        closeBtn.setAttribute("aria-label", "Close");
        closeBtn.addEventListener("click", closeModal);

        panel.appendChild(
            make("div", "cms-header", [
                make("div", "", [
                    make("h2", "cms-title", ["Default Reasoning Effort"]),
                    make("div", "cms-subtitle", [
                        "Fix ChatGPT defaulting to Instant when server policy is unset",
                    ]),
                ]),
                closeBtn,
            ]),
        );

        if (catalog.length === 0) {
            panel.appendChild(
                make("div", "cms-status", [
                    make("span", "cms-dot"),
                    make("span", "", [
                        "No model catalog cached yet. Reload chatgpt.com once to load available models and reasoning efforts.",
                    ]),
                ]),
            );
            const reloadBtn = make("button", "cms-btn-pri", ["Reload Page"]);
            reloadBtn.type = "button";
            reloadBtn.style.width = "100%";
            reloadBtn.addEventListener("click", () => location.reload());
            panel.appendChild(reloadBtn);
            overlay.appendChild(panel);
            document.documentElement.appendChild(overlay);
            return;
        }

        let curVersion =
            catalog.find((v) => v.id === getVersion())?.id ||
            catalog.find((v) => v.isDefault)?.id ||
            catalog.find((v) => v.id === DEFAULT_VERSION)?.id ||
            catalog[0].id;
        let curEffort = getEffort() || DEFAULT_EFFORT;

        // Primary section: Reasoning Effort
        const effortSection = make("div", "cms-section");
        const effortLabel = make("div", "cms-label", ["Reasoning Effort"]);
        const effortSeg = make("div", "cms-seg");
        effortSection.appendChild(effortLabel);
        effortSection.appendChild(effortSeg);
        panel.appendChild(effortSection);

        // Secondary row: Model (custom token-styled dropdown)
        const modelRow = make("div", "cms-row");
        modelRow.appendChild(
            make("div", "cms-row-info", [
                make("div", "cms-row-title", ["Model"]),
                make("div", "cms-row-desc", [
                    "Keep default or pin an available version",
                ]),
            ]),
        );

        const selectWrap = make("div", "cms-select-wrap");
        const selectBtn = make("button", "cms-select-btn");
        selectBtn.type = "button";
        const selectLabelSpan = make("span", "cms-select-label");
        const selectCaret = make("span", "cms-select-caret", ["▾"]);
        selectBtn.appendChild(selectLabelSpan);
        selectBtn.appendChild(selectCaret);
        selectWrap.appendChild(selectBtn);
        modelRow.appendChild(selectWrap);
        panel.appendChild(modelRow);

        // Final model status strip
        const dot = make("span", "cms-dot");
        const statusTextEl = make("span");
        const statusEl = make("div", "cms-status", [dot, statusTextEl]);

        selectBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            if (menuOpen) {
                closeDropdown();
                return;
            }
            menuOpen = true;
            menuEl = make("div", "cms-menu");
            menuEl.addEventListener("click", (ev) => ev.stopPropagation());

            catalog.forEach((v) => {
                const item = make("button", "cms-menu-item");
                item.type = "button";
                const textWrap = make("span", "", [v.dropdownLabel || v.label]);
                if (v.subtitle) {
                    textWrap.appendChild(make("span", "cms-menu-item-sub", [v.subtitle]));
                }
                item.appendChild(textWrap);
                if (v.id === curVersion) {
                    item.appendChild(make("span", "cms-menu-check", ["✓"]));
                }
                item.addEventListener("click", () => {
                    curVersion = v.id;
                    closeDropdown();
                    renderDynamicControls();
                });
                menuEl.appendChild(item);
            });

            selectWrap.appendChild(menuEl);
        });

        function renderDynamicControls() {
            const resolved = resolvePreset(catalog, curVersion, curEffort);
            if (!resolved) return;

            curVersion = resolved.version.id;
            curEffort = resolved.preset.key;

            selectLabelSpan.textContent =
                resolved.version.dropdownLabel || resolved.version.label;

            const options = resolved.version.presets.map((p) => ({
                label: p.title,
                value: p.key,
            }));

            effortSeg.innerHTML = "";
            if (options.length > 4) {
                effortSeg.setAttribute("data-wrapped", "true");
            } else {
                effortSeg.removeAttribute("data-wrapped");
            }

            options.forEach((opt) => {
                const btn = make("button", "cms-seg-btn", [opt.label]);
                btn.type = "button";
                btn.setAttribute(
                    "data-active",
                    opt.value === curEffort ? "true" : "false",
                );
                btn.addEventListener("click", () => {
                    curEffort = opt.value;
                    renderDynamicControls();
                });
                effortSeg.appendChild(btn);
            });

            const finalText = resolved.preset.thinkingEffort
                ? resolved.preset.modelSlug + " · " + resolved.preset.thinkingEffort
                : resolved.preset.modelSlug;
            if (activeTarget?.reason === "server_policy_set") {
                dot.setAttribute("data-active", "false");
                statusTextEl.textContent =
                    finalText + " (server policy: " + activeTarget.effort + ")";
            } else {
                dot.setAttribute("data-active", activeTarget?.applied ? "true" : "false");
                statusTextEl.textContent = finalText;
            }
        }

        renderDynamicControls();
        panel.appendChild(statusEl);

        // Footer actions
        const resetBtn = make("button", "cms-btn-ghost", ["Reset"]);
        resetBtn.type = "button";
        resetBtn.addEventListener("click", () => {
            curVersion =
                (
                    catalog.find((v) => v.isDefault) ||
                    catalog.find((v) => v.id === DEFAULT_VERSION) ||
                    catalog[0]
                ).id;
            curEffort = DEFAULT_EFFORT;
            closeDropdown();
            renderDynamicControls();
        });

        const saveOnlyBtn = make("button", "cms-btn-sec", ["Save"]);
        saveOnlyBtn.type = "button";
        saveOnlyBtn.addEventListener("click", () => {
            saveVersion(curVersion);
            saveEffort(curEffort);
            closeModal();
        });

        const saveReloadBtn = make("button", "cms-btn-pri", ["Save & Reload"]);
        saveReloadBtn.type = "button";
        saveReloadBtn.addEventListener("click", () => {
            saveVersion(curVersion);
            saveEffort(curEffort);
            closeModal();
            location.reload();
        });

        panel.appendChild(
            make("div", "cms-footer", [
                resetBtn,
                make("div", "cms-actions", [saveOnlyBtn, saveReloadBtn]),
            ]),
        );

        overlay.appendChild(panel);
        document.documentElement.appendChild(overlay);
    }

    GM_registerMenuCommand("⚙️ Model Selection Settings", openSettings);
})();
