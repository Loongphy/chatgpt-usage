// ==UserScript==
// @name         ChatGPT Simple Sidebar
// @namespace    https://loongphy.com
// @version      0.1.1
// @description  Replaces ChatGPT's complex paid multi-column navigation rail with the clean free-tier single-column sidebar, while preserving the New Chat Chat/Work mode toggle and placing Dot in the upper sidebar navigation.
// @author       Loongphy
// @license      PolyForm-Noncommercial-1.0.0; https://polyformproject.org/licenses/noncommercial/1.0.0/
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @grant        none
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const GATE_OVERRIDES = {
    '3085093835': false, // Disable multi-column feature-navigation rail; enable legacy/free sidebar
    '2200939124': false, // Disable /space replacement so Library stays in upper sidebar
  };

  const LAYER_OVERRIDES = {
    '3435160418': {
      use_tasks_label: true,
    },
    '3651873258': {
      tinybar_recents_menu: true,
      promote_codex: true,
      web_sidebar_more_menu: true,
      reduce_primary_sidebar_items: true,
      pinned_library: false,
    },
    '1900043180': {
      button_enabled: false, // Hide "Invite team members" button in sidebar footer
    },
  };

  // ================================================================
  //  1. Pre-hydration anti-flash & compact sidebar spacing CSS
  // ================================================================
  function injectSidebarStyles() {
    const STYLE_ID = 'cgpt-simple-sidebar-style';
    const css = [
      '[data-app-shell-feature-navigation="true"] {',
      '  --app-shell-navigation-rail-width: 0px !important;',
      '}',
      '[data-app-shell-feature-navigation="true"] nav[aria-label="App navigation"],',
      '[data-app-shell-feature-navigation="true"] nav.group\\/sidebar-rail {',
      '  display: none !important;',
      '}',
      '#app-shell-sidebar [data-sidebar-navigation-root] {',
      '  --sidebar-section-gap: 6px !important;',
      '}',
      '#app-shell-sidebar section[data-app-action-sidebar-section][data-app-action-sidebar-section-collapsed="false"] {',
      '  padding-bottom: 6px !important;',
      '}',
      '#app-shell-sidebar [data-app-action-sidebar-section] .group\\/nav-section-title {',
      '  min-height: 24px !important;',
      '}',
      '#app-shell-sidebar [data-app-action-sidebar-section] .group\\/section-toggle {',
      '  height: 24px !important;',
      '  padding-top: 0 !important;',
      '  padding-bottom: 0 !important;',
      '  font-size: 12px !important;',
      '  line-height: 16px !important;',
      '  font-weight: 600 !important;',
      '  letter-spacing: 0.03em !important;',
      '}',
      '#app-shell-sidebar [data-app-action-sidebar-section] .group\\/nav-list {',
      '  padding-top: 0 !important;',
      '  --height-token-row: 32px !important;',
      '  --padding-row-y: 4px !important;',
      '}',
    ].join('\n');

    const attach = () => {
      if (!document.head) return false;
      if (document.getElementById(STYLE_ID)) return true;
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = css;
      document.head.appendChild(style);
      return true;
    };

    if (attach()) return;

    const target = document.documentElement || document;
    const observer = new MutationObserver(() => {
      if (attach()) observer.disconnect();
    });
    observer.observe(target, { childList: true, subtree: true });
  }

  // ================================================================
  //  2. Promote builtin:images into legacy default visible items
  // ================================================================
  function hookLegacyDefaultDestinations() {
    const origUnshift = Array.prototype.unshift;
    Array.prototype.unshift = function (first) {
      if (
        arguments.length === 1 &&
        first === 'builtin:orbit' &&
        Array.isArray(this) &&
        this.includes('builtin:automations') &&
        !this.includes('builtin:images')
      ) {
        origUnshift.call(this, 'builtin:images');
      }
      return origUnshift.apply(this, arguments);
    };
  }

  // ================================================================
  //  3. Statsig overrideAdapter (hydrates cleanly, survives refresh)
  // ================================================================
  function makeTypedGet(merged, onAccess) {
    return function (param, fallback) {
      const val =
        merged && Object.prototype.hasOwnProperty.call(merged, param)
          ? merged[param]
          : null;
      if (val == null) return fallback !== undefined ? fallback : null;
      if (
        fallback != null &&
        typeof val !== typeof fallback &&
        !(Array.isArray(val) && Array.isArray(fallback))
      ) {
        return fallback;
      }
      if (typeof onAccess === 'function') onAccess(param);
      return val;
    };
  }

  function createOverrideAdapter(prev) {
    const mergeConfigOverride = (item, overrideMap) => {
      if (!item || !Object.prototype.hasOwnProperty.call(overrideMap, item.name)) {
        return null;
      }
      const merged = { ...(item.value || {}), ...overrideMap[item.name] };
      return {
        ...item,
        ruleID: 'override',
        details: { ...(item.details || {}), reason: 'LocalOverride' },
        value: merged,
        get: makeTypedGet(merged),
        __evaluation: item.__evaluation
          ? { ...item.__evaluation, value: merged, rule_id: 'override' }
          : { value: merged, rule_id: 'override' },
      };
    };

    return {
      getGateOverride(gate, user, options) {
        if (gate && Object.prototype.hasOwnProperty.call(GATE_OVERRIDES, gate.name)) {
          const val = GATE_OVERRIDES[gate.name];
          return {
            ...gate,
            value: val,
            ruleID: 'override',
            details: { ...(gate.details || {}), reason: 'LocalOverride' },
            __evaluation: gate.__evaluation
              ? { ...gate.__evaluation, value: val, rule_id: 'override' }
              : { value: val, rule_id: 'override' },
          };
        }
        return prev?.getGateOverride?.(gate, user, options) ?? null;
      },

      getLayerOverride(layer, user, options) {
        if (layer && Object.prototype.hasOwnProperty.call(LAYER_OVERRIDES, layer.name)) {
          const merged = { ...(layer.__value || {}), ...LAYER_OVERRIDES[layer.name] };
          return {
            ...layer,
            ruleID: 'override',
            details: { ...(layer.details || {}), reason: 'LocalOverride' },
            __value: merged,
            get: makeTypedGet(merged),
            __evaluation: layer.__evaluation
              ? { ...layer.__evaluation, value: merged, rule_id: 'override' }
              : { value: merged, rule_id: 'override' },
          };
        }
        return prev?.getLayerOverride?.(layer, user, options) ?? null;
      },

      getDynamicConfigOverride(config, user, options) {
        const overridden = mergeConfigOverride(config, LAYER_OVERRIDES);
        if (overridden) return overridden;
        return prev?.getDynamicConfigOverride?.(config, user, options) ?? null;
      },

      getExperimentOverride(exp, user, options) {
        const overridden = mergeConfigOverride(exp, LAYER_OVERRIDES);
        if (overridden) return overridden;
        return prev?.getExperimentOverride?.(exp, user, options) ?? null;
      },

      getParamStoreOverride(store, options) {
        return prev?.getParamStoreOverride?.(store, options) ?? null;
      },
    };
  }

  function hookStatsig() {
    const patchedClients = new WeakSet();
    const patchedGlobals = new WeakSet();
    const proxiedMaps = new WeakSet();

    function patchClient(client) {
      if (!client || typeof client !== 'object' || patchedClients.has(client)) return;
      patchedClients.add(client);

      let adapter = createOverrideAdapter(client.overrideAdapter);
      try {
        Object.defineProperty(client, 'overrideAdapter', {
          configurable: true,
          enumerable: true,
          get() {
            return adapter;
          },
          set(next) {
            adapter = createOverrideAdapter(next);
          },
        });
      } catch {
        client.overrideAdapter = adapter;
      }

      if (client.loadingStatus === 'Ready' && typeof client.$emt === 'function') {
        try {
          client.$emt({
            name: 'values_updated',
            status: client.loadingStatus,
            values: client._store?.getValues?.(),
          });
        } catch {}
      }
    }

    function wrapInstancesMap(map) {
      if (!map || typeof map !== 'object') return map;
      for (const k of Object.keys(map)) {
        patchClient(map[k]);
      }
      if (proxiedMaps.has(map)) return map;
      const proxy = new Proxy(map, {
        set(target, prop, value, receiver) {
          patchClient(value);
          return Reflect.set(target, prop, value, receiver);
        },
      });
      proxiedMaps.add(proxy);
      return proxy;
    }

    function patchStatsigGlobal(g) {
      if (!g || typeof g !== 'object' || patchedGlobals.has(g)) return;
      patchedGlobals.add(g);

      let firstInst = g.firstInstance;
      patchClient(firstInst);
      try {
        Object.defineProperty(g, 'firstInstance', {
          configurable: true,
          enumerable: true,
          get() {
            return firstInst;
          },
          set(v) {
            patchClient(v);
            firstInst = v;
          },
        });
      } catch {}

      let instancesMap = wrapInstancesMap(g.instances);
      try {
        Object.defineProperty(g, 'instances', {
          configurable: true,
          enumerable: true,
          get() {
            return instancesMap;
          },
          set(v) {
            instancesMap = wrapInstancesMap(v);
          },
        });
      } catch {}
    }

    let statsigGlobal = window.__STATSIG__;
    if (statsigGlobal) patchStatsigGlobal(statsigGlobal);

    try {
      Object.defineProperty(window, '__STATSIG__', {
        configurable: true,
        enumerable: true,
        get() {
          return statsigGlobal;
        },
        set(v) {
          statsigGlobal = v;
          patchStatsigGlobal(v);
        },
      });
    } catch {}
  }

  injectSidebarStyles();
  hookLegacyDefaultDestinations();
  hookStatsig();
})();
