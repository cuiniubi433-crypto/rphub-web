/* Mojan Native Shim for MyRP-Android (v1.15.0)
 * 1. Answers Mojan's local studio APIs offline (no Python/Lighthouse server needed)
 * 2. Routes cross-origin AI requests through parent MyRP's Android native streaming bridge (background keep-alive)
 * 3. Routes blob:/data: card exports directly to parent MyRP's Android MediaStore download saver
 * 4. Shares MyRP API/model config, dark theme, Lighthouse penName, lossless import, and 2-way Chat/Novel/Plaza export
 *
 * PORTED FOR PLAIN BROWSERS (static web project, no Android shell, no parent page):
 * every host-shell capability above now has a no-host branch. hostBridgeAvailable()
 * decides between them; without a host the shim behaves as the standalone web studio
 * (same-origin fetch, standard <a download>, no cross-window UI). Nothing was removed:
 * inside the MyRP shell every original code path still runs unchanged.
 */
(() => {
    'use strict';
    window.MOJAN_BUILD = { version: '1.24.3-myrp', ported: 'web-standalone' };

    const rawGetItem = Storage.prototype.getItem;
    const rawSetItem = Storage.prototype.setItem;
    const USE_PARENT_API_KEY = 'myrp_mojan_use_parent_api';
    const MOJAN_PINNED_MODEL_KEY = 'myrp_mojan_pinned_model_v1';
    const HANDOFF_KEY = 'myrp_mojan_handoff_v1';
    const BRIDGE_COLLAPSED_KEY = 'myrp_mojan_bridge_collapsed_v1';

    const realFetch = window.fetch.bind(window);
    const here = new URL('./', document.currentScript.src);
    const jsonResp = (value, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

    function getTrinity() {
        try { return window.parent && window.parent !== window ? window.parent.MyRPTrinity : window.MyRPTrinity; }
        catch (_) { return null; }
    }
    function getParentBridge() {
        try { return window.parent && window.parent !== window ? window.parent.MyRPBridge : window.MyRPBridge; }
        catch (_) { return null; }
    }
    function getParentNativeFetch() {
        try { return window.parent && window.parent !== window ? window.parent.MyRPNativeFetch : window.MyRPNativeFetch; }
        catch (_) { return null; }
    }

    // --- Host-bridge detection (browser standalone degradation) --------------
    // The shim was written for the MyRP Android shell, which always hosts this
    // studio inside a parent page exposing MyRPBridge / MyRPTrinity /
    // MyRPNativeFetch. Opened directly (own tab) or inside a plain <iframe> of a
    // normal web page none of those exist. hostBridgeAvailable() is the single
    // switch every bridge-dependent feature below branches on; when it is false
    // we fall back to plain browser behaviour instead of throwing.
    function hostBridgeAvailable() {
        try { return Boolean(getParentBridge() || getTrinity() || getParentNativeFetch()); }
        catch (_) { return false; }
    }
    const HAS_HOST_BRIDGE_NOW = hostBridgeAvailable();
    window.MOJAN_HOST_BRIDGE = HAS_HOST_BRIDGE_NOW;
    // "Packaged app" mode means: run the studio's code bundle downloaded from
    // the Lighthouse site, swap in its remote agent.css and send /api/forum/*
    // to the public site. That only makes sense inside the shell; standalone
    // keeps the studio's own web mode (same-origin /api/*, answered offline by
    // localApi() below, local agent.css). An explicit override is honoured.
    window.MOJAN_WEB_STANDALONE = window.MOJAN_WEB_STANDALONE === undefined
        ? !HAS_HOST_BRIDGE_NOW
        : Boolean(window.MOJAN_WEB_STANDALONE);
    window.MOJAN_PACKAGED = !window.MOJAN_WEB_STANDALONE;

    let cachedContext = null;
    async function sourceContext() {
        if (cachedContext) return cachedContext;
        const packed = await (await realFetch(new URL('source-baseline.json', here))).json();
        const bytes = Uint8Array.from(atob(packed.data), c => c.charCodeAt(0));
        const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        const id = 'baseline-' + [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
        const source = { id, name: 'MyRP', origin: 'baseline', runtimeUrl: null, license: 'CC BY-NC 4.0', upstream: '' };
        cachedContext = { source, evidence: JSON.parse(text) };
        return cachedContext;
    }

    async function localApi(path) {
        // Keep key fixed as 'member-10001' so Mojan storage scope never orphans local projects
        const auth = getTrinity()?.getAuth?.();
        const penName = (auth && auth.penName) ? auth.penName : '本机创作';
        if (path.endsWith('/api/forum/profile')) {
            return jsonResp({ loggedIn: true, key: 'member-10001', name: penName, role: 'player' });
        }
        if (path.endsWith('/api/studio/source/status')) {
            const c = await sourceContext();
            return jsonResp({ selected: c.source, network: 'cached', updateAvailable: false, portable: true, running: false });
        }
        if (path.endsWith('/api/studio/source/context')) return jsonResp(await sourceContext());
        return jsonResp({ error: '本机版没有这个服务' }, 404);
    }

    // Hosts whose CORS endpoints (Workshop, updates, feedback) should always use standard WebView fetch
    const PUBLIC_DIRECT_HOSTS = new Set(['wxdt.duckdns.org', 'cg.chenyifei.xyz']);

    // Wrap fetch: intercept local /api/* and route external AI calls through MyRP native background stream
    window.fetch = async (input, init) => {
        const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
        const url = new URL(urlStr, location.href);
        if (url.origin === location.origin && url.pathname.includes('/api/')) {
            return localApi(url.pathname);
        }
        const nf = getParentNativeFetch();
        if (nf && nf.isAvailable && nf.isAvailable() && /^https?:$/.test(url.protocol) && url.origin !== location.origin) {
            if (PUBLIC_DIRECT_HOSTS.has(url.hostname.toLowerCase())) {
                return realFetch(input, init);
            }
            const req = new Request(input, init);
            const hdrs = Object.fromEntries(req.headers.entries());
            const method = String(req.method || 'GET').toUpperCase();
            const hasAuthHeader = Boolean(hdrs['authorization'] || hdrs['x-api-key'] || hdrs['x-user-token']);
            const isAiPath = /\/(?:chat\/completions|responses|messages|models|images\/generations|embeddings|api\/(?:web\/jobs|jobs\/|prompt\/convert|me))(?:$|[/?#])/i.test(url.pathname);
            const wantsNative = hasAuthHeader || isAiPath || (method === 'POST' && /application\/json/i.test(hdrs['content-type'] || ''));
            if (wantsNative) {
                const apiKey = (hdrs['authorization'] || '').replace(/^Bearer\s+/i, '');
                let bodyVal = undefined;
                if (method !== 'GET' && method !== 'HEAD') {
                    const rawBody = await req.text();
                    if (rawBody !== '') {
                        try { bodyVal = JSON.parse(rawBody); } catch (_) { bodyVal = rawBody; }
                    }
                }
                return await nf.request({ url: req.url, method, headers: hdrs, apiKey, body: bodyVal }, req.signal);
            }
            try {
                return await realFetch(req);
            } catch (err) {
                if (err?.name === 'AbortError' || req.signal?.aborted) throw err;
                if (method === 'GET' || method === 'HEAD') {
                    return await nf.request({ url: req.url, method, headers: hdrs }, req.signal);
                }
                throw err;
            }
        }
        return realFetch(input, init);
    };

    // Route blob:/data: downloads directly to Android MediaStore Downloads/MyRP/ (chunked for large bundles)
    function saveBase64ThroughBridge(bridge, b64, name, mime) {
        const safeName = name || ('mojan-card-' + Date.now());
        const safeMime = mime || 'application/octet-stream';
        if (b64.length > 524288
                && typeof bridge.beginSaveFile === 'function'
                && typeof bridge.appendSaveFileChunk === 'function'
                && typeof bridge.finishSaveFile === 'function') {
            const tid = 'mj-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            try {
                if (bridge.beginSaveFile(tid, safeName, safeMime)) {
                    const chunkSize = 262144; // divisible by 4 for valid base64 slices
                    for (let i = 0; i < b64.length; i += chunkSize) {
                        if (!bridge.appendSaveFileChunk(tid, b64.slice(i, i + chunkSize))) {
                            bridge.abortSaveFile?.(tid);
                            throw new Error('appendSaveFileChunk failed');
                        }
                    }
                    bridge.finishSaveFile(tid);
                    return;
                }
            } catch (_) {
                try { bridge.abortSaveFile?.(tid); } catch (__){}
            }
        }
        bridge.saveBase64File(b64, safeName, safeMime);
    }

    function forwardBlobDownload(anchor) {
        // No host shell: nothing to forward to. Returning false leaves the
        // native <a download> behaviour untouched (standard browser download).
        if (!hostBridgeAvailable()) return false;
        const bridge = getParentBridge();
        if (!bridge || typeof bridge.saveBase64File !== 'function') return false;
        const href = anchor.getAttribute('href') || anchor.href || '';
        const name = anchor.getAttribute('download') || ('mojan-card-' + Date.now());
        if (!/^(blob|data):/.test(href)) return false;
        realFetch(href).then(r => r.blob()).then(blob => {
            const reader = new FileReader();
            reader.onloadend = () => {
                const res = String(reader.result || '');
                const comma = res.indexOf(',');
                const b64 = comma >= 0 ? res.slice(comma + 1) : res;
                saveBase64ThroughBridge(bridge, b64, name, blob.type || 'application/octet-stream');
            };
            reader.readAsDataURL(blob);
        }).catch(() => {});
        return true;
    }

    // Expose Android SAF phone workspace bridge matching standalone Mojan's window.mojanAndroid contract
    (function setupMojanAndroidBridge() {
        const bridge = getParentBridge();
        if (!bridge || typeof bridge.mojanFolderOp !== 'function') return;
        let nextFolderReqId = 1;
        const pendingFolderReqs = new Map();
        const dispatchFolderCallback = (reqId, res, err) => {
            const pending = pendingFolderReqs.get(reqId);
            if (!pending) return;
            pendingFolderReqs.delete(reqId);
            if (err) pending.reject(new Error(err));
            else pending.resolve(res);
        };
        try {
            window.__myrpMojanFolderCallback = dispatchFolderCallback;
            if (window.parent && window.parent !== window) {
                window.parent.__myrpMojanFolderCallback = dispatchFolderCallback;
            }
        } catch (_) {}
        const folderOp = (op, args) => new Promise((resolve, reject) => {
            const reqId = nextFolderReqId++;
            pendingFolderReqs.set(reqId, { resolve, reject });
            try {
                bridge.mojanFolderOp(reqId, op, JSON.stringify(args || {}));
            } catch (e) {
                pendingFolderReqs.delete(reqId);
                reject(e);
            }
        });
        window.mojanAndroid = {
            chooseFolder: () => folderOp('choose', {}),
            list: (root, path) => folderOp('list', { root, path: path || '' }),
            read: async (root, path) => {
                const res = await folderOp('read', { root, path: path || '' });
                return { b64: String(res?.b64 ?? ''), size: Number(res?.size) || 0 };
            },
            range: async (root, path, offset, length) => {
                const res = await folderOp('range', { root, path: path || '', offset: offset || 0, length: length || 0 });
                return { b64: String(res?.b64 ?? ''), size: Number(res?.size) || 0 };
            },
            write: (root, path, text) => folderOp('write', { root, path, text: String(text ?? '') }),
            work: () => {}
        };
    })();

    // Only hijack anchor downloads when there is a shell to hand them to;
    // in a plain browser the <a download> default already saves the file.
    if (hostBridgeAvailable()) {
        const origClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
            if (this.hasAttribute('download') && forwardBlobDownload(this)) return;
            return origClick.apply(this, arguments);
        };
        document.addEventListener('click', (event) => {
            const a = event.target?.closest?.('a[download]');
            if (a && forwardBlobDownload(a)) {
                event.preventDefault();
                event.stopPropagation();
            }
        }, true);
    }

    // --- Dark Theme Sync ---
    const darkStyle = document.createElement('style');
    darkStyle.id = 'myrp-mojan-dark-theme';
    darkStyle.textContent = `
        html.myrp-dark {
            color-scheme: dark;
            --canvas: #16181c;
            --surface: #20232a;
            --ink: #eef0f4;
            --muted: #9da4b2;
            --line: #323743;
        }
        html.myrp-dark body { background: var(--canvas) !important; color: var(--ink) !important; }
        html.myrp-dark .sidebar { background: #1a1d23 !important; border-color: var(--line) !important; }
        html.myrp-dark .topbar { background: #1a1d23 !important; border-color: var(--line) !important; }
        html.myrp-dark .module-item,
        html.myrp-dark .lore-item,
        html.myrp-dark .regex-item,
        html.myrp-dark .ui-item,
        html.myrp-dark .workspace-library,
        html.myrp-dark .publish-grid > section,
        html.myrp-dark .settings-grid > section,
        html.myrp-dark .audit-summary-main,
        html.myrp-dark .audit-summary-stat,
        html.myrp-dark .audit-issue-group,
        html.myrp-dark #rp-publish-steps > div,
        html.myrp-dark #rp-project-summary,
        html.myrp-dark .creator-panel,
        html.myrp-dark .prompt-panel,
        html.myrp-dark .editor,
        html.myrp-dark .inspector,
        html.myrp-dark .home-workspace-prep,
        html.myrp-dark .workspace-resource,
        html.myrp-dark .lore-filter-bar,
        html.myrp-dark .regex-preview-panel,
        html.myrp-dark .check-control,
        html.myrp-dark .drawer-panel,
        html.myrp-dark .drawer-head,
        html.myrp-dark .diff-dock,
        html.myrp-dark .diff-dock-head,
        html.myrp-dark .diff-card,
        html.myrp-dark .diff-apply-bar,
        html.myrp-dark .snapshot-item,
        html.myrp-dark .module-import-card,
        html.myrp-dark .import-conflict-row {
            background: #20232a !important;
            color: var(--ink) !important;
            border-color: var(--line) !important;
        }
        html.myrp-dark input,
        html.myrp-dark textarea,
        html.myrp-dark select {
            background: #14161a !important;
            color: var(--ink) !important;
            border-color: #3a404d !important;
        }
        html.myrp-dark .secondary,
        html.myrp-dark .nav-item.is-active,
        html.myrp-dark .lore-key-chip,
        html.myrp-dark .source-index-stats,
        html.myrp-dark .status-chip {
            background: #282c35 !important;
            color: var(--ink) !important;
            border-color: #3c4250 !important;
        }
        html.myrp-dark .primary {
            background: #5c57b8 !important;
            border-color: #5c57b8 !important;
            color: #fff !important;
        }
        html.myrp-dark .myrp-mojan-bridge-card {
            background: #20232a !important;
            border-color: #323743 !important;
            color: #eef0f4 !important;
        }
        #myrp-ui-lib-modal {
            position: fixed;
            inset: 0;
            z-index: 1450;
            display: grid;
            place-items: center;
            padding: 16px;
            background: rgba(15, 23, 42, 0.48);
            box-sizing: border-box;
        }
        #myrp-ui-lib-modal[hidden] { display: none !important; }
        #myrp-ui-lib-modal .myrp-ui-lib-card {
            width: min(560px, 100%);
            max-height: min(82vh, 680px);
            display: flex;
            flex-direction: column;
            overflow: hidden;
            border-radius: 16px;
            border: 1px solid #d4d2c9;
            background: #faf9f4;
            color: #22231f;
            box-shadow: 0 22px 60px rgba(0, 0, 0, 0.28);
            box-sizing: border-box;
        }
        html.myrp-dark #myrp-ui-lib-modal .myrp-ui-lib-card,
        html.mj-dark #myrp-ui-lib-modal .myrp-ui-lib-card {
            background: #20232a;
            color: #eef0f4;
            border-color: #363c48;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 14px 16px;
            border-bottom: 1px solid rgba(128, 128, 128, 0.22);
        }
        #myrp-ui-lib-modal .myrp-ui-lib-head h3 {
            margin: 0;
            font-size: 16px;
            line-height: 1.3;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-bar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 10px 16px;
            font-size: 12.5px;
            border-bottom: 1px solid rgba(128, 128, 128, 0.16);
        }
        #myrp-ui-lib-modal .myrp-ui-lib-list {
            flex: 1;
            min-height: 0;
            overflow: auto;
            padding: 12px 16px;
            display: grid;
            gap: 8px;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-row {
            display: flex;
            align-items: flex-start;
            gap: 10px;
            padding: 10px 12px;
            border: 1px solid rgba(128, 128, 128, 0.25);
            border-radius: 12px;
            background: rgba(255, 255, 255, 0.65);
            cursor: pointer;
            box-sizing: border-box;
        }
        html.myrp-dark #myrp-ui-lib-modal .myrp-ui-lib-row,
        html.mj-dark #myrp-ui-lib-modal .myrp-ui-lib-row {
            background: #282c35;
            border-color: #3c4250;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-row input[type="checkbox"] {
            width: 18px;
            height: 18px;
            margin: 2px 0 0;
            flex: none;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-meta {
            flex: 1;
            min-width: 0;
            display: grid;
            gap: 4px;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-meta strong {
            font-size: 14px;
            overflow-wrap: anywhere;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-badges {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            font-size: 11.5px;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-badge {
            padding: 2px 8px;
            border-radius: 999px;
            background: rgba(92, 87, 184, 0.14);
            color: #4b46a3;
            max-width: 100%;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        html.myrp-dark #myrp-ui-lib-modal .myrp-ui-lib-badge,
        html.mj-dark #myrp-ui-lib-modal .myrp-ui-lib-badge {
            background: rgba(129, 140, 248, 0.2);
            color: #c7d2fe;
        }
        #myrp-ui-lib-modal .myrp-ui-lib-foot {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 8px;
            padding: 12px 16px max(12px, env(safe-area-inset-bottom));
            border-top: 1px solid rgba(128, 128, 128, 0.22);
        }
        @media (max-width: 600px) {
            #myrp-ui-lib-modal { align-items: end; padding: 0; }
            #myrp-ui-lib-modal .myrp-ui-lib-card { width: 100%; max-height: 88vh; border-radius: 16px 16px 0 0; }
        }
    `;
    (document.head || document.documentElement).appendChild(darkStyle);

    function applyDarkTheme(themeValue) {
        let dark = themeValue === 'dark';
        if (themeValue === undefined) {
            try {
                const pDoc = window.parent && window.parent !== window ? window.parent.document.documentElement : null;
                dark = Boolean(pDoc && (pDoc.dataset.appTheme === 'dark' || pDoc.classList.contains('dark')));
            } catch (_) {}
        }
        document.documentElement.classList.toggle('myrp-dark', dark);
        document.documentElement.classList.toggle('mj-dark', dark);
        document.getElementById('lh-agent')?.classList.toggle('ag-dark', dark);
    }
    applyDarkTheme();

    // --- Wait for Mojan Workbench Ready ---
    function waitForMojanReady(timeoutMs = 20000) {
        return new Promise((resolve, reject) => {
            const started = Date.now();
            const timer = setInterval(() => {
                const Z = window.Zaojing;
                if (Z && Z.integrationHost && Z.projects && Z.projects.ready) {
                    clearInterval(timer);
                    Promise.resolve(Z.projects.ready).then(() => resolve(Z)).catch(() => resolve(Z));
                    return;
                }
                if (Date.now() - started > timeoutMs) {
                    clearInterval(timer);
                    reject(new Error('墨匠工作台初始化超时'));
                }
            }, 60);
        });
    }

    // --- Global API & Model Config Sync ---
    function useParentApiEnabled() {
        try { return rawGetItem.call(localStorage, USE_PARENT_API_KEY) !== 'false'; }
        catch (_) { return true; }
    }

    function setUseParentApiEnabled(val) {
        try { rawSetItem.call(localStorage, USE_PARENT_API_KEY, val ? 'true' : 'false'); }
        catch (_) {}
    }

    function getPinnedMojanModel() {
        try { return String(rawGetItem.call(localStorage, MOJAN_PINNED_MODEL_KEY) || '').trim(); }
        catch (_) { return ''; }
    }

    function setPinnedMojanModel(modelId) {
        const clean = String(modelId || '').trim();
        if (!clean) return;
        try { rawSetItem.call(localStorage, MOJAN_PINNED_MODEL_KEY, clean); }
        catch (_) {}
    }

    async function applySharedApiConfig(cfg, force = false) {
        if (!cfg || (!force && !useParentApiEnabled())) return false;
        let Z;
        try { Z = await waitForMojanReady(); } catch (_) { return false; }

        let current = {};
        try { current = JSON.parse(localStorage.getItem('zaojingtai.settings') || '{}') || {}; } catch (_) {}
        const base = cfg.mojanBase || current.base || 'https://sta1n.ai/v1';
        const mode = /^http:\/\//i.test(base) ? 'local' : 'cloud';
        const preservedModel = String(current.model || getPinnedMojanModel() || '').trim();
        const nextModel = (force || !preservedModel)
            ? String(cfg.model || preservedModel || '').trim()
            : preservedModel;

        const next = {
            ...current,
            mode,
            base,
            key: cfg.apiKey !== undefined ? cfg.apiKey : (current.key || ''),
            model: nextModel
        };
        try { localStorage.setItem('zaojingtai.settings', JSON.stringify(next)); } catch (_) {}
        if (force && nextModel) setPinnedMojanModel(nextModel);

        const existingCache = Z.modelControl?.readCache ? Z.modelControl.readCache(localStorage) : [];
        const incomingModels = Array.isArray(cfg.models) ? cfg.models : [];
        const mergedInput = [...existingCache, ...incomingModels, ...(nextModel ? [nextModel] : [])].filter(Boolean);
        let models = [];
        if (mergedInput.length && Z.modelControl?.writeCache) {
            models = Z.modelControl.writeCache(localStorage, mergedInput);
        } else if (Z.modelControl?.readCache) {
            models = Z.modelControl.normalizeModels([...existingCache, ...(nextModel ? [nextModel] : [])].filter(Boolean));
        }

        const modeEl = document.getElementById('api-mode');
        const baseEl = document.getElementById('api-base');
        const keyEl = document.getElementById('api-key');
        const manualEl = document.getElementById('api-model-manual');
        if (modeEl) modeEl.value = next.mode;
        if (baseEl) baseEl.value = next.base;
        if (keyEl) keyEl.value = next.key;
        if (manualEl) manualEl.value = next.model;

        document.querySelectorAll('[data-model-scope],#api-model-select,#ag-model').forEach(sel => {
            if (!models.length && next.model) models = [next.model];
            if (!models.length) return;
            sel.innerHTML = models.map(id => {
                const opt = document.createElement('option');
                opt.value = id;
                opt.textContent = id;
                return opt.outerHTML;
            }).join('');
            sel.disabled = false;
            if (next.model && models.includes(next.model)) sel.value = next.model;
        });
        if (next.model) {
            document.querySelectorAll('.ag-current-model').forEach(el => { el.textContent = next.model; });
        }
        return true;
    }

    function mountModelSyncToggle() {
        // This box mirrors the parent app's API config into the studio. There is
        // no parent config to mirror standalone, so do not mount a dead control.
        if (!hostBridgeAvailable()) return;
        const modelSection = document.querySelector('[data-settings-section="model"]');
        if (!modelSection || modelSection.querySelector('#myrp-mojan-api-sync-box')) return;
        const box = document.createElement('div');
        box.id = 'myrp-mojan-api-sync-box';
        box.style.cssText = 'padding:12px;border-radius:10px;border:1px dashed var(--line);background:rgba(92,87,184,0.06);display:grid;gap:8px;';
        box.innerHTML = `
            <label style="display:flex;align-items:center;gap:8px;font-weight:700;margin:0;cursor:pointer;">
                <input type="checkbox" id="myrp-sync-api-toggle" style="width:auto;" ${useParentApiEnabled() ? 'checked' : ''} />
                <span>自动同步 MyRP 主界面接口与密钥（保留墨匠自选模型）</span>
            </label>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <small class="fine" style="margin:0;">从聊天切回墨匠时仅同步接口地址与密钥，不会覆盖你在墨匠里选好的模型；如需把主界面模型也同步过来，点右侧按钮。</small>
                <button type="button" class="secondary" id="myrp-sync-api-now" style="min-height:36px;padding:6px 12px;font-size:12px;">立即同步一次</button>
            </div>
        `;
        modelSection.appendChild(box);
        box.querySelector('#myrp-sync-api-toggle').addEventListener('change', async (e) => {
            setUseParentApiEnabled(e.target.checked);
            if (e.target.checked) {
                const cfg = getTrinity()?.getSharedApiConfig?.();
                if (cfg) await applySharedApiConfig(cfg, false);
                window.Zaojing?.integrationHost?.toast?.('已开启接口与密钥同步（继续保留墨匠当前模型）');
            } else {
                window.Zaojing?.integrationHost?.toast?.('已切换为墨匠独立接口配置');
            }
        });
        box.querySelector('#myrp-sync-api-now').addEventListener('click', async () => {
            const cfg = getTrinity()?.getSharedApiConfig?.();
            if (!cfg) {
                window.Zaojing?.integrationHost?.toast?.('主界面尚未保存接口配置');
                return;
            }
            await applySharedApiConfig(cfg, true);
            window.Zaojing?.integrationHost?.toast?.('已从 MyRP 主界面同步接口与模型');
        });
    }

    // --- Image & Card Converters ---
    async function dataUrlToPngBase64(dataUrl) {
        const s = String(dataUrl || '').trim();
        if (!s) return null;
        if (/^data:image\/png;base64,/i.test(s)) {
            const b64 = s.slice(s.indexOf(',') + 1).trim();
            return b64 || null;
        }
        return await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                try {
                    const maxDim = 1024;
                    let w = img.naturalWidth || img.width || 512;
                    let h = img.naturalHeight || img.height || 512;
                    if (w < 1 || h < 1) { resolve(null); return; }
                    if (w > maxDim || h > maxDim) {
                        const scale = Math.min(maxDim / w, maxDim / h);
                        w = Math.max(1, Math.round(w * scale));
                        h = Math.max(1, Math.round(h * scale));
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext('2d');
                    if (!ctx) { resolve(null); return; }
                    ctx.drawImage(img, 0, 0, w, h);
                    const pngUrl = canvas.toDataURL('image/png');
                    resolve(pngUrl.slice(pngUrl.indexOf(',') + 1));
                } catch (_) {
                    resolve(null);
                }
            };
            img.onerror = () => resolve(null);
            img.src = s;
        });
    }

    function uint8ToPngDataUrl(bytes) {
        if (!bytes || !bytes.length) return '';
        let bin = '';
        for (let i = 0; i < bytes.length; i += 0x8000) {
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return 'data:image/png;base64,' + btoa(bin);
    }

    function normalizeIncomingCard(Z, rawCard) {
        const card = JSON.parse(JSON.stringify(rawCard || {}));
        const d = card.data || card || {};
        const normalized = {
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: {
                name: String(d.name || '未命名角色'),
                description: String(d.description || ''),
                personality: String(d.personality || ''),
                scenario: String(d.scenario || ''),
                first_mes: String(d.first_mes || ''),
                mes_example: String(d.mes_example || ''),
                creator_notes: String(d.creator_notes || ''),
                system_prompt: String(d.system_prompt || ''),
                post_history_instructions: String(d.post_history_instructions || ''),
                alternate_greetings: Array.isArray(d.alternate_greetings) ? d.alternate_greetings : [],
                tags: Array.isArray(d.tags) ? d.tags : [],
                creator: String(d.creator || ''),
                character_version: String(d.character_version || ''),
                character_book: {
                    name: String(d.character_book?.name || (d.name ? d.name + ' 世界书' : '世界书')),
                    entries: Array.isArray(d.character_book?.entries) ? d.character_book.entries : []
                },
                extensions: {
                    ...(d.extensions && typeof d.extensions === 'object' ? d.extensions : {}),
                    regex_scripts: Array.isArray(d.extensions?.regex_scripts) ? d.extensions.regex_scripts : []
                }
            }
        };
        if (Z.editor?.normalizeLoreEntry) {
            normalized.data.character_book.entries = normalized.data.character_book.entries.map(Z.editor.normalizeLoreEntry);
        }
        if (Z.editor?.normalizeRegexScript) {
            normalized.data.extensions.regex_scripts = normalized.data.extensions.regex_scripts.map(Z.editor.normalizeRegexScript);
        }
        if (Array.isArray(d.uiTemplates)) {
            const uiList = Z.editor?.normalizeUiTemplate ? d.uiTemplates.map(Z.editor.normalizeUiTemplate) : d.uiTemplates;
            normalized.data.uiTemplates = uiList;
            if (Z.editor?.syncUiTemplateExports) {
                Z.editor.syncUiTemplateExports(normalized, uiList);
            }
        }
        return normalized;
    }

    async function createLosslessProjectFromHandoff(data) {
        const Z = await waitForMojanReady();
        const card = normalizeIncomingCard(Z, data.card);
        const wsName = (data.title || card.data.name || '导入工程') + ' 工作区';
        const ws = Z.workspace.createMemoryWorkspace(wsName);
        ws.card = card;
        ws.history = [{
            label: data.kind === 'novel-book' ? '从小说工坊无损导入' : '从 MyRP 角色库无损导入',
            at: new Date().toISOString(),
            card: JSON.parse(JSON.stringify(card))
        }];
        ws.creation = {
            goal: data.promptText ? String(data.promptText).slice(0, 1000) : '精修导入角色卡',
            brief: '已无损导入完整人设、世界书、正则与界面模板'
        };

        let coverB64 = data.avatarDataUrl ? await dataUrlToPngBase64(data.avatarDataUrl) : null;
        if (coverB64) {
            try {
                const rawBytes = Uint8Array.from(atob(coverB64), c => c.charCodeAt(0));
                const bmp = await createImageBitmap(new Blob([rawBytes], { type: 'image/png' }));
                bmp.close();
            } catch (_) {
                coverB64 = null;
            }
        }

        const newId = await Z.projects.importBackup({
            format: 'cyf-project',
            version: 1,
            exportedAt: new Date().toISOString(),
            project: ws,
            cover: coverB64
        });

        getTrinity()?.link?.({
            chatUuid: data.chatUuid || '',
            novelBookId: data.novelBookId || '',
            mojanProjectId: newId,
            title: card.data.name || data.title || ''
        });

        Z.integrationHost.navigate('workspace');
        refreshBridgeCards();
        Z.integrationHost.toast('已无损导入为新工程，完整保留世界书、正则与封面');
        return newId;
    }

    // --- Receive Handoff Banner (Parent Memory or LocalStorage) ---
    function consumeHandoffData() {
        let data = null;
        try {
            if (window.parent && window.parent !== window && window.parent.__myrpMojanHandoff) {
                data = window.parent.__myrpMojanHandoff;
            }
        } catch (_) {}
        if (!data) {
            try {
                const raw = rawGetItem.call(localStorage, HANDOFF_KEY);
                if (raw) data = JSON.parse(raw);
            } catch (_) {}
        }
        return data;
    }

    function clearHandoffData() {
        try {
            if (window.parent && window.parent !== window) window.parent.__myrpMojanHandoff = null;
        } catch (_) {}
        try { localStorage.removeItem(HANDOFF_KEY); } catch (_) {}
    }

    function checkHandoff() {
        const data = consumeHandoffData();
        if (!data || (!data.card && !data.promptText)) return;
        const old = document.getElementById('myrp-mojan-handoff-bar');
        if (old) old.remove();

        const bar = document.createElement('div');
        bar.id = 'myrp-mojan-handoff-bar';
        bar.style.cssText = [
            'position:fixed', 'top:54px', 'left:10px', 'right:10px', 'z-index:9999',
            'display:flex', 'align-items:center', 'justify-content:space-between', 'gap:8px', 'flex-wrap:wrap',
            'padding:10px 12px', 'border-radius:12px',
            'background:#2a221b', 'color:#f7f1e7', 'font-size:12.5px',
            'box-shadow:0 8px 24px rgba(0,0,0,0.28)', 'border:1px solid rgba(255,235,205,0.22)'
        ].join(';');

        const text = document.createElement('span');
        text.style.cssText = 'flex:1;min-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;';
        const sourceLabel = data.kind === 'character-card' ? '角色库' : '小说工坊';
        text.textContent = `✨ 来自${sourceLabel}《${data.title || '未命名作品'}》的完整设定`;

        const btns = document.createElement('div');
        btns.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';

        if (data.card) {
            const losslessBtn = document.createElement('button');
            losslessBtn.type = 'button';
            losslessBtn.id = 'myrp-mojan-lossless-import-btn';
            losslessBtn.textContent = '一键无损建新工程';
            losslessBtn.style.cssText = 'border:none;border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700;background:#d98a54;color:#fff;cursor:pointer;';
            losslessBtn.onclick = async () => {
                losslessBtn.disabled = true;
                losslessBtn.textContent = '正在无损导入…';
                try {
                    await createLosslessProjectFromHandoff(data);
                    clearHandoffData();
                    bar.remove();
                } catch (err) {
                    losslessBtn.disabled = false;
                    losslessBtn.textContent = '一键无损建新工程';
                    window.Zaojing?.integrationHost?.toast?.('导入失败：' + (err?.message || err));
                }
            };
            btns.appendChild(losslessBtn);
        }

        if (data.promptText) {
            const applyBtn = document.createElement('button');
            applyBtn.type = 'button';
            applyBtn.textContent = data.card ? '填入 AI 框' : '一键填入';
            applyBtn.style.cssText = 'border:1px solid rgba(255,235,205,0.35);border-radius:999px;padding:5px 11px;font-size:12px;font-weight:700;background:transparent;color:#f7f1e7;cursor:pointer;';
            applyBtn.onclick = () => {
                const input = document.getElementById('ag-input') || document.querySelector('textarea');
                if (input) {
                    input.value = data.promptText;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.focus();
                }
                clearHandoffData();
                bar.remove();
            };
            btns.appendChild(applyBtn);
        }

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '×';
        closeBtn.style.cssText = 'border:none;background:transparent;color:#d6cab8;font-size:16px;padding:0 4px;cursor:pointer;';
        closeBtn.onclick = () => {
            clearHandoffData();
            bar.remove();
        };
        btns.appendChild(closeBtn);

        bar.append(text, btns);
        (document.body || document.documentElement).appendChild(bar);
    }

    // --- Outbound Bridge Actions (Mojan -> Chat / Novel / Plaza) ---
    function captureMojanPayload() {
        const Z = window.Zaojing;
        if (!Z?.integrationHost) return null;
        const card = Z.integrationHost.getCard();
        const coverBytes = Z.integrationHost.getCover();
        const avatarDataUrl = coverBytes ? uint8ToPngDataUrl(coverBytes) : '';
        const mojanProjectId = Z.integrationHost.projectId();
        const link = getTrinity()?.find?.({ mojanProjectId }) || null;
        return { card, avatarDataUrl, mojanProjectId, link };
    }

    function sendCardToChat(mode) {
        return new Promise((resolve) => {
            const snap = captureMojanPayload();
            if (!snap || !snap.card?.data?.name) {
                window.Zaojing?.integrationHost?.toast?.('请先填写角色名称后再导入聊天');
                resolve({ ok: false });
                return;
            }
            // No host page to receive MOJAN_IMPORT_CARD_TO_CHAT: fail soft.
            if (!hostBridgeAvailable()) {
                resolve({ ok: false });
                return;
            }
            const requestId = 'mj_chat_' + Date.now();
            const timer = setTimeout(() => {
                window.removeEventListener('message', onReply);
                window.Zaojing?.integrationHost?.toast?.('导入聊天超时，请重试');
                resolve({ ok: false });
            }, 8000);
            function onReply(ev) {
                if (ev.data?.type === 'MOJAN_IMPORT_CARD_RESULT' && ev.data.requestId === requestId) {
                    clearTimeout(timer);
                    window.removeEventListener('message', onReply);
                    if (ev.data.ok) {
                        window.Zaojing?.integrationHost?.toast?.(
                            mode === 'update'
                                ? `已同步更新聊天角色「${ev.data.name}」（保留原有对话记录）`
                                : `已导入「${ev.data.name}」到 MyRP 角色库`
                        );
                        refreshBridgeCards();
                    } else {
                        window.Zaojing?.integrationHost?.toast?.(ev.data.error || '导入失败');
                    }
                    resolve(ev.data);
                }
            }
            window.addEventListener('message', onReply);
            window.parent.postMessage({
                type: 'MOJAN_IMPORT_CARD_TO_CHAT',
                requestId,
                mode,
                card: snap.card,
                avatarDataUrl: snap.avatarDataUrl,
                mojanProjectId: snap.mojanProjectId,
                chatUuid: snap.link?.chatUuid || ''
            }, '*');
        });
    }

    function sendCardToNovel(action) {
        const snap = captureMojanPayload();
        if (!snap || !snap.card?.data?.name) {
            window.Zaojing?.integrationHost?.toast?.('当前工程还没有角色卡设定');
            return;
        }
        if (!hostBridgeAvailable()) return;
        window.parent.postMessage({
            type: 'MOJAN_OPEN_NOVEL_HANDOFF',
            action,
            card: snap.card,
            avatarDataUrl: snap.avatarDataUrl,
            mojanProjectId: snap.mojanProjectId,
            chatUuid: snap.link?.chatUuid || '',
            targetBookId: snap.link?.novelBookId || ''
        }, '*');
    }

    async function preparePlazaPack() {
        const snap = captureMojanPayload();
        if (!snap || !snap.card?.data?.name) {
            window.Zaojing?.integrationHost?.toast?.('当前工程还没有角色卡设定');
            return;
        }
        const d = snap.card.data;
        const wiCount = Array.isArray(d.character_book?.entries) ? d.character_book.entries.length : 0;
        const summary = [
            `【角色名】${d.name || '未命名角色'}`,
            d.description ? `【简介】\n${String(d.description).slice(0, 600)}` : '',
            d.personality ? `【性格】${String(d.personality).slice(0, 200)}` : '',
            `【世界书条目】${wiCount} 条`
        ].filter(Boolean).join('\n');
        try {
            if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(summary);
        } catch (_) {}

        const exportBtn = snap.avatarDataUrl
            ? document.querySelector('section[data-view="publish"] [data-action="export-png"]')
            : document.querySelector('section[data-view="publish"] [data-action="export-json"]');
        if (exportBtn) exportBtn.click();

        if (hostBridgeAvailable()) {
            window.parent.postMessage({ type: 'MOJAN_OPEN_PLAZA_PACK' }, '*');
        }
    }

    function buildBridgeHtml(link) {
        const hasChat = Boolean(link && link.chatUuid);
        const hasNovel = Boolean(link && link.novelBookId);
        const linkNote = link
            ? `已关联作品《${link.title || '未命名'}》${hasChat ? ' · 聊天角色' : ''}${hasNovel ? ' · 小说作品' : ''}`
            : '当前工程尚未关联聊天角色或小说（导入或孵化后会自动建立关联）';

        return `
            <p class="fine" style="margin:0 0 10px;" data-myrp-link-note>${linkNote.replace(/</g, '&lt;')}</p>
            <div class="stack" style="gap:8px;">
                <button type="button" class="primary" data-myrp-act="chat-new">💬 一键导入 MyRP 开聊</button>
                ${hasChat ? '<button type="button" class="secondary" data-myrp-act="chat-update">🔄 同步更新关联聊天角色</button>' : ''}
                <button type="button" class="secondary" data-myrp-act="novel-new">📖 一键孵化为小说新书</button>
                <button type="button" class="secondary" data-myrp-act="novel-sync">${hasNovel ? '📚 回写设定到关联小说' : '📚 合并设定到已有小说'}</button>
                <button type="button" class="secondary" data-myrp-act="plaza-pack">🚀 一键备齐发卡包（去万相广场）</button>
            </div>
        `;
    }

    function wireBridgeButtons(container) {
        container.querySelector('[data-myrp-act="chat-new"]')?.addEventListener('click', () => sendCardToChat('new'));
        container.querySelector('[data-myrp-act="chat-update"]')?.addEventListener('click', () => sendCardToChat('update'));
        container.querySelector('[data-myrp-act="novel-new"]')?.addEventListener('click', () => sendCardToNovel('new-book'));
        container.querySelector('[data-myrp-act="novel-sync"]')?.addEventListener('click', () => sendCardToNovel('sync-book'));
        container.querySelector('[data-myrp-act="plaza-pack"]')?.addEventListener('click', () => preparePlazaPack());
    }

    function isBridgeCollapsed() {
        try {
            const saved = rawGetItem.call(localStorage, BRIDGE_COLLAPSED_KEY);
            if (saved === '1') return true;
            if (saved === '0') return false;
        } catch (_) {}
        return window.innerWidth <= 640;
    }

    function setBridgeCollapsed(collapsed) {
        try {
            rawSetItem.call(localStorage, BRIDGE_COLLAPSED_KEY, collapsed ? '1' : '0');
        } catch (_) {}
    }

    function wireBridgeToggle(container, onToggle) {
        const header = container.querySelector('[data-myrp-bridge-header]');
        const toggleBtn = container.querySelector('[data-myrp-bridge-toggle]');
        const handleToggle = (e) => {
            if (e) e.stopPropagation();
            setBridgeCollapsed(!isBridgeCollapsed());
            onToggle();
        };
        if (toggleBtn) toggleBtn.addEventListener('click', handleToggle);
        if (header) header.addEventListener('click', (e) => {
            if (e.target && e.target.closest && e.target.closest('[data-myrp-bridge-toggle]')) return;
            handleToggle(e);
        });
    }

    function refreshBridgeCards() {
        // "三端直通" bars only make sense with a host page listening for the
        // postMessage replies. Standalone: clear anything mounted earlier and
        // bail out instead of painting buttons that can never answer.
        if (!hostBridgeAvailable()) {
            ['myrp-mojan-agent-bridge', 'myrp-mojan-trinity-card', 'myrp-mojan-quick-bridge']
                .forEach((id) => document.getElementById(id)?.remove());
            return;
        }
        const Z = window.Zaojing;
        if (!Z?.integrationHost) return;
        const pid = Z.integrationHost.projectId();
        const link = getTrinity()?.find?.({ mojanProjectId: pid }) || null;
        const hasChat = Boolean(link && link.chatUuid);
        const linkTitle = link ? ` · 已关联《${String(link.title || '').replace(/</g, '&lt;')}》` : '';
        const collapsed = isBridgeCollapsed();
        const toggleLabel = collapsed ? '展开 ▾' : '收起 ▴';
        const toggleExpanded = collapsed ? 'false' : 'true';
        const toggleBtnStyle = 'min-height:24px;padding:2px 8px;border-radius:6px;border:1px solid var(--ag-line,var(--line,#ddd2bf));background:var(--ag-soft,#ebe2d1);color:var(--ag-ink,#211d18);font-size:11px;font-weight:600;cursor:pointer;flex:none;line-height:1.2;';

        // 0. Always-visible Agent shell bar right below #lh-agent .ag-top
        const agTop = document.querySelector('#lh-agent .ag-top');
        if (agTop) {
            let agentStrip = document.getElementById('myrp-mojan-agent-bridge');
            if (!agentStrip) {
                agentStrip = document.createElement('div');
                agentStrip.id = 'myrp-mojan-agent-bridge';
                agTop.after(agentStrip);
            }
            agentStrip.style.cssText = `display:flex;flex-direction:column;gap:6px;padding:${collapsed ? '4px 12px' : '6px 14px'};background:var(--ag-panel,#fbf8f1);border-bottom:1px solid var(--ag-line,#ddd2bf);color:var(--ag-ink,#211d18);font-size:12px;flex:none;`;
            agentStrip.innerHTML = `
                <div data-myrp-bridge-header style="display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;min-width:0;">
                    <span style="font-weight:700;color:var(--ag-muted,#6d6356);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">三端直通${linkTitle}</span>
                    <button type="button" data-myrp-bridge-toggle="agent" aria-expanded="${toggleExpanded}" style="${toggleBtnStyle}">${toggleLabel}</button>
                </div>
                <div class="ag-ui" data-myrp-bridge-body style="display:${collapsed ? 'none' : 'flex'};gap:6px;flex-wrap:wrap;">
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="chat-new">💬 导入开聊</button>
                    ${hasChat ? '<button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="chat-update">🔄 更新关联角色</button>' : ''}
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="novel-new">📖 孵化小说</button>
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="novel-sync">📚 回写小说</button>
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="plaza-pack">🚀 发卡包</button>
                </div>
            `;
            wireBridgeToggle(agentStrip, refreshBridgeCards);
            wireBridgeButtons(agentStrip);
        }

        // 1. Publish view full card
        const publishGrid = document.querySelector('section[data-view="publish"] .publish-grid');
        if (publishGrid) {
            let card = document.getElementById('myrp-mojan-trinity-card');
            if (!card) {
                card = document.createElement('section');
                card.id = 'myrp-mojan-trinity-card';
                card.className = 'myrp-mojan-bridge-card';
                publishGrid.prepend(card);
            }
            card.innerHTML = '<h2>三端直通 · 发送与同步</h2>' + buildBridgeHtml(link);
            wireBridgeButtons(card);
        }

        // 2. Workspace compact quick-bridge strip right below #rp-project-summary
        const summary = document.getElementById('rp-project-summary');
        if (summary) {
            let strip = document.getElementById('myrp-mojan-quick-bridge');
            if (!strip) {
                strip = document.createElement('section');
                strip.id = 'myrp-mojan-quick-bridge';
                strip.className = 'myrp-mojan-bridge-card';
                summary.after(strip);
            }
            strip.style.cssText = `display:flex;flex-direction:column;gap:8px;padding:${collapsed ? '7px 12px' : '10px 14px'};margin:0 0 14px;border:1px solid var(--line);border-radius:10px;background:var(--panel,#fff);`;
            strip.innerHTML = `
                <div data-myrp-bridge-header style="display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;min-width:0;">
                    <span class="fine" style="margin:0;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">三端直通${linkTitle}</span>
                    <button type="button" data-myrp-bridge-toggle="quick" aria-expanded="${toggleExpanded}" style="${toggleBtnStyle}">${toggleLabel}</button>
                </div>
                <div data-myrp-bridge-body style="display:${collapsed ? 'none' : 'flex'};gap:6px;flex-wrap:wrap;">
                    <button type="button" class="secondary" style="min-height:34px;padding:5px 10px;font-size:12px;" data-myrp-act="chat-new">💬 导入开聊</button>
                    ${hasChat ? '<button type="button" class="secondary" style="min-height:34px;padding:5px 10px;font-size:12px;" data-myrp-act="chat-update">🔄 更新关联角色</button>' : ''}
                    <button type="button" class="secondary" style="min-height:34px;padding:5px 10px;font-size:12px;" data-myrp-act="novel-new">📖 孵化小说</button>
                    <button type="button" class="secondary" style="min-height:34px;padding:5px 10px;font-size:12px;" data-myrp-act="novel-sync">📚 回写小说</button>
                </div>
            `;
            wireBridgeToggle(strip, refreshBridgeCards);
            wireBridgeButtons(strip);
        }
    }

    function requestMyrpUiTemplates() {
        return new Promise((resolve, reject) => {
            // The template library lives in the MyRP parent; standalone it is empty.
            if (!hostBridgeAvailable()) {
                resolve([]);
                return;
            }
            const requestId = 'mj_uilib_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
            const timer = setTimeout(() => {
                window.removeEventListener('message', onReply);
                reject(new Error('读取 MyRP 模板库超时，请重试'));
            }, 5000);
            function onReply(ev) {
                if (ev.data?.type === 'MOJAN_MYRP_UI_TEMPLATES_LIST' && ev.data.requestId === requestId) {
                    clearTimeout(timer);
                    window.removeEventListener('message', onReply);
                    if (ev.data.ok === false) {
                        reject(new Error(ev.data.error || '读取 MyRP 模板库失败'));
                    } else {
                        resolve(Array.isArray(ev.data.items) ? ev.data.items : []);
                    }
                }
            }
            window.addEventListener('message', onReply);
            window.parent.postMessage({ type: 'MOJAN_LIST_MYRP_UI_TEMPLATES', requestId }, '*');
        });
    }

    function openMyrpUiLibraryPicker(items) {
        const prev = document.getElementById('myrp-ui-lib-modal');
        if (prev) prev.remove();
        const modal = document.createElement('section');
        modal.id = 'myrp-ui-lib-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-label', '从 MyRP 模板库导入 UI');

        const card = document.createElement('div');
        card.className = 'myrp-ui-lib-card';

        const head = document.createElement('div');
        head.className = 'myrp-ui-lib-head';
        const title = document.createElement('h3');
        title.textContent = '从 MyRP 模板库导入 UI';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'secondary';
        closeBtn.style.cssText = 'min-height:36px;padding:4px 10px;';
        closeBtn.textContent = '关闭';
        closeBtn.onclick = () => modal.remove();
        head.append(title, closeBtn);
        card.appendChild(head);

        if (!items.length) {
            const emptyBody = document.createElement('div');
            emptyBody.className = 'myrp-ui-lib-list';
            const msg = document.createElement('p');
            msg.style.cssText = 'margin:12px 0;font-size:13.5px;line-height:1.6;opacity:0.85;';
            msg.textContent = 'MyRP 当前还没有已保存的全局或角色卡 UI 模板。你可以直接选择本地导出的 UI JSON、含 UI 的角色卡文件或 HTML 文件导入。';
            emptyBody.appendChild(msg);
            const foot = document.createElement('div');
            foot.className = 'myrp-ui-lib-foot';
            const fileBtn = document.createElement('button');
            fileBtn.type = 'button';
            fileBtn.className = 'primary';
            fileBtn.textContent = '选择本地 UI 文件';
            fileBtn.onclick = () => {
                modal.remove();
                window.Zaojing?.integrationHost?.openUiImportFile?.() || document.getElementById('ui-import-file')?.click();
            };
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'secondary';
            cancelBtn.textContent = '关闭';
            cancelBtn.onclick = () => modal.remove();
            foot.append(cancelBtn, fileBtn);
            card.append(emptyBody, foot);
            modal.appendChild(card);
            document.body.appendChild(modal);
            return;
        }

        const bar = document.createElement('div');
        bar.className = 'myrp-ui-lib-bar';
        const countSpan = document.createElement('span');
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'secondary';
        toggleBtn.style.cssText = 'min-height:32px;padding:4px 10px;font-size:12px;';
        bar.append(countSpan, toggleBtn);
        card.appendChild(bar);

        const list = document.createElement('div');
        list.className = 'myrp-ui-lib-list';
        const checkboxes = [];
        const defaultChecked = items.length === 1;
        items.forEach((entry, idx) => {
            const tpl = entry?.template || {};
            const row = document.createElement('label');
            row.className = 'myrp-ui-lib-row';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = defaultChecked;
            cb.dataset.uiLibIdx = String(idx);
            checkboxes.push(cb);

            const meta = document.createElement('div');
            meta.className = 'myrp-ui-lib-meta';
            const nameEl = document.createElement('strong');
            nameEl.textContent = String(tpl.name || ('UI 模板 ' + (idx + 1)));
            const badges = document.createElement('div');
            badges.className = 'myrp-ui-lib-badges';
            const placeBadge = document.createElement('span');
            placeBadge.className = 'myrp-ui-lib-badge';
            placeBadge.textContent = tpl.placement === 'top' ? '顶部面板' : '底部面板';
            const srcBadge = document.createElement('span');
            srcBadge.className = 'myrp-ui-lib-badge';
            srcBadge.textContent = String(entry?.sourceLabel || 'MyRP 模板库');
            badges.append(placeBadge, srcBadge);
            meta.append(nameEl, badges);
            row.append(cb, meta);
            list.appendChild(row);
        });
        card.appendChild(list);

        const foot = document.createElement('div');
        foot.className = 'myrp-ui-lib-foot';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'secondary';
        cancelBtn.textContent = '取消';
        cancelBtn.onclick = () => modal.remove();

        const importBtn = document.createElement('button');
        importBtn.type = 'button';
        importBtn.className = 'primary';

        const updateCount = () => {
            const selectedCount = checkboxes.filter(cb => cb.checked).length;
            countSpan.textContent = `共 ${items.length} 个可用模板 · 已选 ${selectedCount} 个`;
            toggleBtn.textContent = selectedCount === items.length ? '取消全选' : '全选';
            importBtn.disabled = selectedCount === 0;
            importBtn.textContent = selectedCount > 0 ? `导入所选 UI (${selectedCount})` : '导入所选 UI';
        };
        toggleBtn.onclick = () => {
            const allSelected = checkboxes.every(cb => cb.checked);
            checkboxes.forEach(cb => { cb.checked = !allSelected; });
            updateCount();
        };
        list.addEventListener('change', updateCount);

        importBtn.onclick = () => {
            const selected = checkboxes
                .filter(cb => cb.checked)
                .map(cb => items[Number(cb.dataset.uiLibIdx)]?.template)
                .filter(Boolean);
            if (!selected.length) return;
            modal.remove();
            try {
                window.Zaojing?.integrationHost?.importUiTemplates?.(selected, 'MyRP 模板库');
            } catch (err) {
                window.Zaojing?.integrationHost?.toast?.('导入失败：' + (err?.message || err));
            }
        };

        updateCount();
        foot.append(cancelBtn, importBtn);
        card.appendChild(foot);
        modal.appendChild(card);
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
        document.body.appendChild(modal);
    }

    async function handleOpenMyrpUiLibrary() {
        const Z = window.Zaojing;
        if (Z?.integrationHost?.isTaskRunning?.()) {
            Z.integrationHost.toast?.('请先停止当前任务再导入');
            return;
        }
        try {
            const items = await requestMyrpUiTemplates();
            openMyrpUiLibraryPicker(items);
        } catch (err) {
            Z?.integrationHost?.toast?.(err?.message || '读取 MyRP 模板库失败');
        }
    }

    function ensureMyrpUiLibraryButtons() {
        // Import button needs the parent's template library; skip standalone.
        if (!hostBridgeAvailable()) return;
        const uiStack = document.querySelector('[data-creator-panel="ui"] .panel-title .stack');
        if (uiStack && !uiStack.querySelector('[data-myrp-ui-lib-btn]')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'secondary';
            btn.dataset.myrpUiLibBtn = '1';
            btn.textContent = '从 MyRP 模板库导入';
            btn.onclick = handleOpenMyrpUiLibrary;
            const anchor = uiStack.querySelector('[data-action="import-ui"]');
            if (anchor && anchor.nextSibling) uiStack.insertBefore(btn, anchor.nextSibling);
            else uiStack.appendChild(btn);
        }
        const quickOpts = document.querySelector('.ag-part-export .ag-fr-opts');
        if (quickOpts && !quickOpts.querySelector('[data-myrp-ui-lib-btn]')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.dataset.myrpUiLibBtn = '1';
            btn.textContent = '从 MyRP 模板库导入 UI';
            btn.onclick = handleOpenMyrpUiLibrary;
            const anchor = quickOpts.querySelector('[data-part-import="ui"]');
            if (anchor && anchor.nextSibling) quickOpts.insertBefore(btn, anchor.nextSibling);
            else quickOpts.appendChild(btn);
        }
    }

    function syncAuthorInputFromTrinity() {
        const penName = getTrinity()?.getAuth?.()?.penName || '';
        const authorInput = document.getElementById('author-input');
        if (authorInput && penName && !authorInput.value.trim()) {
            authorInput.value = penName;
        }
    }

    // --- Live Message Listener ---
    window.addEventListener('message', async (event) => {
        const d = event.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === 'MYRP_THEME') {
            applyDarkTheme(d.theme);
        } else if (d.type === 'MYRP_SYNC_API_SETTINGS') {
            await applySharedApiConfig(d.config);
        } else if (d.type === 'MYRP_MOJAN_IMPORT_HANDOFF') {
            checkHandoff();
        } else if (d.type === 'MYRP_TRINITY_LINKS_CHANGED') {
            refreshBridgeCards();
        } else if (d.type === 'MYRP_LIGHTHOUSE_AUTH_UPDATED') {
            syncAuthorInputFromTrinity();
        } else if (d.type === 'MYRP_MOJAN_ACTIVATE_PROJECT' && d.mojanProjectId) {
            try {
                const Z = await waitForMojanReady();
                await Z.projects.change(d.mojanProjectId);
                Z.integrationHost.navigate('workspace');
                refreshBridgeCards();
            } catch (_) {}
        }
    });

    async function initShimIntegrations() {
        try {
            const Z = await waitForMojanReady();
            // Wait briefly for Agent shell (#lh-agent .ag-top) to mount
            const waitStart = Date.now();
            while (!document.querySelector('#lh-agent .ag-top') && Date.now() - waitStart < 3000) {
                await new Promise(r => setTimeout(r, 80));
            }
            applyDarkTheme();
            mountModelSyncToggle();
            document.addEventListener('change', (e) => {
                const t = e.target;
                if (!t || !t.matches) return;
                if (t.matches('#ag-model, #api-model-select, [data-model-scope], #api-model-manual')) {
                    setPinnedMojanModel(t.value);
                }
            }, true);
            const shared = getTrinity()?.getSharedApiConfig?.();
            if (shared) await applySharedApiConfig(shared);
            syncAuthorInputFromTrinity();
            refreshBridgeCards();
            ensureMyrpUiLibraryButtons();
            document.addEventListener('rp-card-changed', () => { refreshBridgeCards(); ensureMyrpUiLibraryButtons(); });
            if (typeof MutationObserver === 'function') {
                const uiLibObs = new MutationObserver(() => ensureMyrpUiLibraryButtons());
                uiLibObs.observe(document.body, { childList: true, subtree: true });
            }

            // Handle cold-boot project jump if requested
            try {
                const targetPid = window.parent && window.parent !== window ? window.parent.__myrpMojanSelectProjectId : '';
                if (targetPid) {
                    window.parent.__myrpMojanSelectProjectId = '';
                    await Z.projects.change(targetPid);
                    Z.integrationHost.navigate('workspace');
                    refreshBridgeCards();
                }
            } catch (_) {}

            checkHandoff();
        } catch (_) {}
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(initShimIntegrations, 150));
    } else {
        setTimeout(initShimIntegrations, 150);
    }
    window.addEventListener('focus', () => setTimeout(checkHandoff, 250));
})();
