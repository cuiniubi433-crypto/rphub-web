/* Mojan Native Shim for MyRP-Android (v1.15.0)
 * 1. Answers Mojan's local studio APIs offline (no Python/Lighthouse server needed)
 * 2. Routes cross-origin AI requests through parent MyRP's Android native streaming bridge (background keep-alive)
 * 3. Routes blob:/data: card exports directly to parent MyRP's Android MediaStore download saver
 * 4. Shares MyRP API/model config, dark theme, Lighthouse penName, lossless import, and 2-way Chat/Novel/Plaza export
 */
(() => {
    'use strict';
    window.MOJAN_BUILD = { version: '1.24.5-myrp' };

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

    // 独立网页版 / 无原生外壳降级开关（适配 RP Hub 网页宿主与独立浏览器打开）。
    function hostBridgeAvailable() {
        try { return Boolean(getParentBridge() || getTrinity() || getParentNativeFetch()); }
        catch (_) { return false; }
    }
    const HAS_HOST_BRIDGE_NOW = hostBridgeAvailable();
    window.MOJAN_HOST_BRIDGE = HAS_HOST_BRIDGE_NOW;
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
                return await nf.request({ url: req.url, method, headers: hdrs, apiKey, body: bodyVal, bgNotify: false }, req.signal);
            }
            try {
                return await realFetch(req);
            } catch (err) {
                if (err?.name === 'AbortError' || req.signal?.aborted) throw err;
                if (method === 'GET' || method === 'HEAD') {
                    return await nf.request({ url: req.url, method, headers: hdrs, bgNotify: false }, req.signal);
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
        if (anchor.__myrpBypassShim) return false;
        if (!hostBridgeAvailable()) return false;
        const bridge = getParentBridge();
        if (!bridge || typeof bridge.saveBase64File !== 'function') return false;
        const href = anchor.getAttribute('href') || anchor.href || '';
        const name = anchor.getAttribute('download') || ('mojan-card-' + Date.now());
        if (!/^(blob|data):/.test(href)) return false;
        const fallbackBrowserDownload = () => {
            try {
                anchor.__myrpBypassShim = true;
                origClick.call(anchor);
            } catch (_) {
            } finally {
                setTimeout(() => { try { delete anchor.__myrpBypassShim; } catch (_) {} }, 0);
            }
        };
        realFetch(href).then(r => {
            if (!r.ok) throw new Error('HTTP ' + r.status);
            return r.blob();
        }).then(blob => {
            const reader = new FileReader();
            reader.onloadend = () => {
                try {
                    const res = String(reader.result || '');
                    const comma = res.indexOf(',');
                    const b64 = comma >= 0 ? res.slice(comma + 1) : res;
                    saveBase64ThroughBridge(bridge, b64, name, blob.type || 'application/octet-stream');
                } catch (err) {
                    console.warn('[MojanShim] Bridge download failed, fallback:', err);
                    fallbackBrowserDownload();
                }
            };
            reader.onerror = () => fallbackBrowserDownload();
            reader.readAsDataURL(blob);
        }).catch((err) => {
            console.warn('[MojanShim] Export blob read failed, fallback:', err);
            fallbackBrowserDownload();
        });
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

    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
        if (!this.__myrpBypassShim && this.hasAttribute('download') && forwardBlobDownload(this)) return;
        return origClick.apply(this, arguments);
    };
    document.addEventListener('click', (event) => {
        const a = event.target?.closest?.('a[download]');
        if (a && !a.__myrpBypassShim && forwardBlobDownload(a)) {
            event.preventDefault();
            event.stopPropagation();
        }
    }, true);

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
        /* Embedded Mojan Image Generation Workspace & Chat Dock */
        #myrp-mojan-chat-img-dock {
            flex: none;
            margin: 0 12px 6px;
            padding: 8px 10px;
            border-radius: 12px;
            border: 1px solid var(--ag-line, #ddd2bf);
            background: var(--ag-panel, #fbf8f1);
            color: var(--ag-ink, #211d18);
            display: grid;
            gap: 8px;
        }
        #myrp-mojan-chat-img-dock[hidden] { display: none !important; }
        html.myrp-dark #myrp-mojan-chat-img-dock,
        html.mj-dark #myrp-mojan-chat-img-dock {
            background: #20232a;
            border-color: #363c48;
            color: #eef0f4;
        }
        .myrp-mj-dock-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            font-size: 12px;
        }
        .myrp-mj-dock-strip {
            display: flex;
            gap: 8px;
            overflow-x: auto;
            padding-bottom: 2px;
        }
        .myrp-mj-dock-card {
            flex: none;
            width: 158px;
            display: grid;
            gap: 6px;
            padding: 7px;
            border-radius: 10px;
            border: 1px solid rgba(128, 128, 128, 0.22);
            background: rgba(255, 255, 255, 0.72);
        }
        html.myrp-dark .myrp-mj-dock-card,
        html.mj-dark .myrp-mj-dock-card {
            background: #282c35;
            border-color: #3c4250;
        }
        .myrp-mj-dock-thumb {
            width: 100%;
            height: 120px;
            border-radius: 7px;
            object-fit: contain;
            background: rgba(15, 23, 42, 0.16);
            cursor: pointer;
            display: block;
        }
        .myrp-mj-dock-prompt {
            font-size: 11px;
            line-height: 1.35;
            opacity: 0.85;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .myrp-mj-dock-acts {
            display: flex;
            flex-wrap: wrap;
            gap: 4px;
        }
        .myrp-mj-dock-acts button {
            min-height: 24px;
            padding: 2px 6px;
            font-size: 11px;
            border-radius: 6px;
            border: 1px solid rgba(128, 128, 128, 0.28);
            background: transparent;
            color: inherit;
            cursor: pointer;
        }
        .myrp-mj-dock-acts button.is-main {
            background: #5c57b8;
            border-color: #5c57b8;
            color: #fff;
        }
        #myrp-mojan-img-modal {
            position: fixed;
            inset: 0;
            z-index: 1460;
            display: grid;
            place-items: center;
            padding: 16px;
            background: rgba(15, 23, 42, 0.52);
            box-sizing: border-box;
        }
        #myrp-mojan-img-modal[hidden] { display: none !important; }
        #myrp-mojan-img-modal .myrp-mj-img-card {
            width: min(740px, 100%);
            max-height: min(90vh, 760px);
            display: flex;
            flex-direction: column;
            overflow: hidden;
            border-radius: 16px;
            border: 1px solid #d4d2c9;
            background: #faf9f4;
            color: #22231f;
            box-shadow: 0 22px 60px rgba(0, 0, 0, 0.32);
            box-sizing: border-box;
        }
        html.myrp-dark #myrp-mojan-img-modal .myrp-mj-img-card,
        html.mj-dark #myrp-mojan-img-modal .myrp-mj-img-card {
            background: #20232a;
            color: #eef0f4;
            border-color: #363c48;
        }
        #myrp-mojan-img-modal .myrp-mj-img-head {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            flex-wrap: wrap;
            padding: 12px 16px;
            border-bottom: 1px solid rgba(128, 128, 128, 0.22);
        }
        #myrp-mojan-img-modal .myrp-mj-img-body {
            flex: 1;
            min-height: 0;
            overflow: auto;
            padding: 14px 16px max(16px, env(safe-area-inset-bottom));
            display: grid;
            gap: 12px;
        }
        .myrp-mj-img-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
            gap: 8px;
        }
        .myrp-mj-preview-box {
            min-height: 200px;
            max-height: min(60vh, 520px);
            display: flex;
            align-items: center;
            justify-content: center;
            border-radius: 12px;
            border: 1px dashed rgba(128, 128, 128, 0.35);
            background: rgba(128, 128, 128, 0.08);
            overflow: auto;
            padding: 8px;
        }
        .myrp-mj-preview-box img {
            width: auto;
            height: auto;
            max-width: 100%;
            max-height: min(56vh, 488px);
            border-radius: 8px;
            object-fit: contain;
            display: block;
            cursor: zoom-in;
        }
        .myrp-mj-history-strip {
            display: flex;
            gap: 8px;
            overflow-x: auto;
            padding: 4px 0;
        }
        .myrp-mj-history-item {
            position: relative;
            flex: none;
            width: 66px;
            height: 82px;
            border-radius: 8px;
            overflow: hidden;
            border: 2px solid transparent;
            cursor: pointer;
            padding: 0;
            background: rgba(15, 23, 42, 0.16);
        }
        .myrp-mj-history-item.is-active {
            border-color: #5c57b8;
        }
        .myrp-mj-history-item img {
            width: 100%;
            height: 100%;
            object-fit: contain;
            display: block;
        }
        #myrp-mj-lightbox {
            position: fixed;
            inset: 0;
            z-index: 1620;
            display: flex;
            flex-direction: column;
            background: rgba(9, 12, 20, 0.92);
            color: #f8fafc;
            box-sizing: border-box;
        }
        .myrp-mj-lb-bar {
            flex: none;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding: 10px 14px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.14);
        }
        .myrp-mj-lb-bar button {
            min-height: 30px;
            padding: 4px 10px;
            border-radius: 8px;
            border: 1px solid rgba(255, 255, 255, 0.28);
            background: rgba(255, 255, 255, 0.1);
            color: #fff;
            font-size: 12px;
            cursor: pointer;
        }
        .myrp-mj-lb-stage {
            flex: 1;
            min-height: 0;
            overflow: auto;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 12px;
            -webkit-overflow-scrolling: touch;
        }
        .myrp-mj-lb-stage.is-native {
            display: block;
            text-align: center;
        }
        .myrp-mj-lb-stage img {
            max-width: 96vw;
            max-height: 84vh;
            width: auto;
            height: auto;
            object-fit: contain;
            border-radius: 8px;
            display: block;
            margin: 0 auto;
        }
        .myrp-mj-lb-stage.is-native img {
            max-width: none;
            max-height: none;
        }
        @media (max-width: 600px) {
            #myrp-mojan-img-modal { align-items: end; padding: 0; }
            #myrp-mojan-img-modal .myrp-mj-img-card { width: 100%; max-height: 92vh; border-radius: 16px 16px 0 0; }
            .myrp-mj-img-grid { grid-template-columns: 1fr; }
        }
    `;
    (document.head || document.documentElement).appendChild(darkStyle);

    function applyDarkTheme(themeValue, options = {}) {
        const explicit = Boolean(options && options.explicit);
        let savedMojan = '';
        try { savedMojan = rawGetItem.call(localStorage, 'zaojingtai.agent-theme') || ''; } catch (_) {}
        let dark = false;
        if (explicit && (themeValue === 'dark' || themeValue === 'light')) {
            dark = themeValue === 'dark';
            try { rawSetItem.call(localStorage, 'zaojingtai.agent-theme', themeValue); } catch (_) {}
        } else if (savedMojan === 'dark' || savedMojan === 'light') {
            dark = savedMojan === 'dark';
        } else if (themeValue === 'dark' || themeValue === 'light') {
            dark = themeValue === 'dark';
        } else {
            try {
                const pDoc = window.parent && window.parent !== window ? window.parent.document.documentElement : null;
                dark = Boolean(pDoc && (pDoc.dataset.appTheme === 'dark' || pDoc.classList.contains('dark')));
            } catch (_) {}
        }
        document.documentElement.classList.toggle('myrp-dark', dark);
        document.documentElement.classList.toggle('mj-dark', dark);
        const agRoot = document.getElementById('lh-agent');
        if (agRoot) {
            agRoot.classList.toggle('ag-dark', dark);
            const btn = agRoot.querySelector('[data-ag="theme"]');
            if (btn) btn.textContent = dark ? '浅色' : '深色';
        }
    }
    applyDarkTheme();
    document.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('#lh-agent [data-ag="theme"]') : null;
        if (!btn) return;
        setTimeout(() => {
            const agRoot = document.getElementById('lh-agent');
            const isDark = Boolean(agRoot && agRoot.classList.contains('ag-dark'));
            document.documentElement.classList.toggle('myrp-dark', isDark);
            document.documentElement.classList.toggle('mj-dark', isDark);
        }, 0);
    }, false);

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

    function markMojanIndependentApi() {
        if (!useParentApiEnabled()) return;
        setUseParentApiEnabled(false);
        const cb = document.getElementById('myrp-sync-api-toggle');
        if (cb) cb.checked = false;
    }

    async function applySharedApiConfig(cfg, force = false) {
        if (!cfg || (!force && !useParentApiEnabled())) return false;
        const incomingBase = String(cfg.mojanBase || '').trim();
        const incomingKey = String(cfg.apiKey || '').trim();
        if (!force && !incomingKey && !incomingBase) return false;
        let Z;
        try { Z = await waitForMojanReady(); } catch (_) { return false; }

        let current = {};
        try { current = JSON.parse(localStorage.getItem('zaojingtai.settings') || '{}') || {}; } catch (_) {}
        if (!force && (current.charity === true || current.mode === 'charity')) return false;
        const base = incomingBase || current.base || 'https://sta1n.ai/v1';
        const mode = /^http:\/\//i.test(base) ? 'local' : 'cloud';
        const preservedModel = String(current.model || getPinnedMojanModel() || '').trim();
        const nextModel = (force || !preservedModel)
            ? String(cfg.model || preservedModel || '').trim()
            : preservedModel;
        const existingKey = String(current.key || '').trim();
        const nextKey = incomingKey ? incomingKey : existingKey;

        const next = {
            ...current,
            mode,
            base,
            key: nextKey,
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
                <small class="fine" style="margin:0;">从聊天切回墨匠时仅同步接口地址与密钥，不会覆盖你在墨匠里选好的模型；在墨匠里手动保存密钥、读取模型或切换槽位后会自动暂切为独立配置防止被覆盖，需要同步主界面时可点右侧按钮。</small>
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

    function sendCardToChat(mode, options = {}) {
        return new Promise((resolve) => {
            const snap = captureMojanPayload();
            if (!snap || !snap.card?.data?.name) {
                window.Zaojing?.integrationHost?.toast?.('请先填写角色名称后再导入聊天');
                resolve({ ok: false });
                return;
            }
            if (!window.parent || window.parent === window) {
                resolve({ ok: false });
                return;
            }
            const requestId = 'mj_chat_' + Date.now();
            const timer = setTimeout(() => {
                window.removeEventListener('message', onReply);
                window.Zaojing?.integrationHost?.toast?.('导入聊天超时，请重试');
                resolve({ ok: false });
            }, 35000);
            function onReply(ev) {
                if (ev.data?.type === 'MOJAN_IMPORT_CARD_RESULT' && ev.data.requestId === requestId) {
                    clearTimeout(timer);
                    window.removeEventListener('message', onReply);
                    if (ev.data.ok) {
                        let msg = `已导入「${ev.data.name}」到 MyRP 角色库`;
                        if (ev.data.action === 'preview') {
                            msg = `已打开「${ev.data.name}」的无损更新确认页，请核对模块后点确认`;
                        } else if (mode === 'update' || ev.data.action === 'updated') {
                            msg = `已同步当前卡「${ev.data.name}」（保留原有对话记录）`;
                        }
                        window.Zaojing?.integrationHost?.toast?.(msg);
                        refreshBridgeCards();
                    } else {
                        window.Zaojing?.integrationHost?.toast?.(ev.data.error || '导入失败');
                        if (ev.data.deletedInChat) refreshBridgeCards();
                    }
                    resolve(ev.data);
                }
            }
            window.addEventListener('message', onReply);
            const projectName = String(
                options.projectName
                || window.Zaojing?.integrationHost?.projectName?.()
                || snap.card?.data?.name
                || ''
            ).trim();
            window.parent.postMessage({
                type: 'MOJAN_IMPORT_CARD_TO_CHAT',
                requestId,
                mode,
                card: snap.card,
                avatarDataUrl: snap.avatarDataUrl,
                mojanProjectId: snap.mojanProjectId,
                projectName,
                chatUuid: String(options.chatUuid || snap.link?.chatUuid || '').trim()
            }, '*');
        });
    }

    function requestMyrpCharacters() {
        return new Promise((resolve, reject) => {
            if (!hostBridgeAvailable() || !window.parent || window.parent === window) {
                resolve([]);
                return;
            }
            const requestId = 'mj_chars_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
            const timer = setTimeout(() => {
                window.removeEventListener('message', onReply);
                reject(new Error('读取聊天角色列表超时，请重试'));
            }, 5000);
            function onReply(ev) {
                if (ev.data?.type === 'MOJAN_MYRP_CHARS_LIST' && ev.data.requestId === requestId) {
                    clearTimeout(timer);
                    window.removeEventListener('message', onReply);
                    if (ev.data.ok === false) {
                        reject(new Error(ev.data.error || '读取聊天角色列表失败'));
                    } else {
                        resolve(Array.isArray(ev.data.characters) ? ev.data.characters : []);
                    }
                }
            }
            window.addEventListener('message', onReply);
            window.parent.postMessage({ type: 'MOJAN_LIST_MYRP_CHARS', requestId }, '*');
        });
    }

    function escBridgeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[ch]));
    }

    function openHotUpdateTargetPicker(snap, chars) {
        const old = document.getElementById('myrp-mojan-hot-target-modal');
        if (old) old.remove();

        const cardNameLower = String(snap.card?.data?.name || '').trim().toLowerCase();
        const linkedUuid = String(snap.link?.chatUuid || '').trim();
        const rows = (Array.isArray(chars) ? chars : []).map(c => {
            const isLinked = Boolean(linkedUuid && c.uuid === linkedUuid);
            const isCurrent = Boolean(c.isCurrent);
            const cNameLower = String(c.name || '').trim().toLowerCase();
            const isSameName = Boolean(cardNameLower && (cNameLower === cardNameLower || cNameLower.includes(cardNameLower) || cardNameLower.includes(cNameLower)));
            return { ...c, isLinked, isCurrent, isSameName };
        });
        rows.sort((a, b) => {
            if (a.isLinked !== b.isLinked) return a.isLinked ? -1 : 1;
            if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
            if (a.isSameName !== b.isSameName) return a.isSameName ? -1 : 1;
            return 0;
        });

        const overlay = document.createElement('div');
        overlay.id = 'myrp-mojan-hot-target-modal';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,0.52);display:flex;align-items:center;justify-content:center;padding:16px;';

        const dialog = document.createElement('div');
        dialog.style.cssText = 'width:100%;max-width:440px;max-height:82vh;display:flex;flex-direction:column;border-radius:16px;overflow:hidden;background:var(--ag-panel,#fbf8f1);color:var(--ag-ink,#211d18);border:1px solid var(--ag-line,#ddd2bf);box-shadow:0 20px 50px rgba(0,0,0,0.3);font-family:inherit;';

        const head = document.createElement('div');
        head.style.cssText = 'padding:14px 16px;border-bottom:1px solid var(--ag-line,#ddd2bf);display:flex;align-items:flex-start;justify-content:space-between;gap:10px;';
        head.innerHTML = `
            <div style="min-width:0;">
                <div style="font-weight:700;font-size:15px;">选择要原地热更新的聊天角色</div>
                <div style="font-size:12px;color:var(--ag-muted,#6d6356);margin-top:3px;line-height:1.45;">不会新建空白聊天；选中后会进入按模块对比确认页，完整保留聊天记录、分支与记忆。</div>
            </div>
            <button type="button" data-hot-close aria-label="关闭" style="border:none;background:transparent;color:var(--ag-muted,#6d6356);font-size:20px;line-height:1;cursor:pointer;padding:2px 6px;">×</button>
        `;

        const body = document.createElement('div');
        body.style.cssText = 'padding:12px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;';

        let query = '';
        let searchInput = null;
        if (rows.length > 6) {
            searchInput = document.createElement('input');
            searchInput.type = 'text';
            searchInput.placeholder = '搜索已有角色名称…';
            searchInput.style.cssText = 'width:100%;box-sizing:border-box;padding:8px 10px;border-radius:10px;border:1px solid var(--ag-line,#ddd2bf);background:var(--ag-bg,#fff);color:var(--ag-ink,#211d18);font-size:12.5px;';
            body.appendChild(searchInput);
        }

        const listBox = document.createElement('div');
        listBox.style.cssText = 'display:flex;flex-direction:column;gap:8px;';
        body.appendChild(listBox);

        const renderRows = () => {
            listBox.replaceChildren();
            const q = query.trim().toLowerCase();
            const filtered = q ? rows.filter(r => String(r.name || '').toLowerCase().includes(q)) : rows;
            if (!filtered.length) {
                const empty = document.createElement('div');
                empty.style.cssText = 'text-align:center;padding:20px 10px;font-size:12.5px;color:var(--ag-muted,#6d6356);';
                empty.textContent = rows.length ? '没有找到匹配的已有角色' : '角色库里还没有可更新的聊天角色';
                listBox.appendChild(empty);
                return;
            }
            for (const item of filtered) {
                const row = document.createElement('div');
                row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:12px;border:1px solid var(--ag-line,#ddd2bf);background:var(--ag-soft,#f4ede0);';
                const badges = [
                    item.isLinked ? '<span style="padding:1px 6px;border-radius:6px;font-size:10.5px;font-weight:700;background:#dcfce7;color:#15803d;">已关联</span>' : '',
                    item.isCurrent ? '<span style="padding:1px 6px;border-radius:6px;font-size:10.5px;font-weight:700;background:#dbeafe;color:#1d4ed8;">当前正在聊</span>' : '',
                    (!item.isLinked && item.isSameName) ? '<span style="padding:1px 6px;border-radius:6px;font-size:10.5px;font-weight:700;background:#fef3c7;color:#b45309;">同名</span>' : ''
                ].filter(Boolean).join(' ');
                row.innerHTML = `
                    <div style="min-width:0;flex:1;">
                        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                            <strong style="font-size:13px;word-break:break-word;">${escBridgeHtml(item.name)}</strong>
                            ${badges}
                        </div>
                        <div style="font-size:11px;color:var(--ag-muted,#6d6356);margin-top:3px;">世界书 ${Number(item.worldInfoCount) || 0} 条 · 正则 ${Number(item.regexCount) || 0} 条</div>
                    </div>
                    <button type="button" data-hot-pick="${escBridgeHtml(item.uuid)}" style="flex:none;border:none;border-radius:10px;padding:7px 12px;font-size:12px;font-weight:700;background:#d97706;color:#fff;cursor:pointer;">热更新此角色</button>
                `;
                row.querySelector('[data-hot-pick]')?.addEventListener('click', () => {
                    overlay.remove();
                    sendCardToChat('lossless-update', { chatUuid: item.uuid });
                });
                listBox.appendChild(row);
            }
        };

        if (searchInput) {
            searchInput.addEventListener('input', () => {
                query = searchInput.value || '';
                renderRows();
            });
        }
        renderRows();

        const foot = document.createElement('div');
        foot.style.cssText = 'padding:10px 16px;border-top:1px solid var(--ag-line,#ddd2bf);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;';
        foot.innerHTML = `
            <button type="button" data-hot-new style="border:1px solid var(--ag-line,#ddd2bf);border-radius:10px;padding:6px 11px;font-size:12px;font-weight:600;background:transparent;color:var(--ag-ink,#211d18);cursor:pointer;">改为作为新角色导入开聊</button>
            <button type="button" data-hot-close style="border:none;border-radius:10px;padding:6px 14px;font-size:12px;font-weight:600;background:var(--ag-soft,#ebe2d1);color:var(--ag-ink,#211d18);cursor:pointer;">取消</button>
        `;

        dialog.append(head, body, foot);
        overlay.appendChild(dialog);
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) overlay.remove();
        });
        dialog.querySelectorAll('[data-hot-close]').forEach(btn => btn.addEventListener('click', () => overlay.remove()));
        dialog.querySelector('[data-hot-new]')?.addEventListener('click', () => {
            overlay.remove();
            sendCardToChat('new');
        });
        (document.body || document.documentElement).appendChild(overlay);
    }

    async function handleHotUpdateClick() {
        const snap = captureMojanPayload();
        if (!snap || !snap.card?.data?.name) {
            window.Zaojing?.integrationHost?.toast?.('请先填写角色名称后再同步到聊天');
            return;
        }
        let chars = [];
        try {
            chars = await requestMyrpCharacters();
        } catch (err) {
            window.Zaojing?.integrationHost?.toast?.(err?.message || '读取聊天角色列表失败');
            return;
        }
        if (!chars.length) {
            openHotUpdateTargetPicker(snap, chars);
            return;
        }
        const linkedChar = snap.link?.chatUuid ? chars.find(c => c.uuid === snap.link.chatUuid) : null;
        const currentChar = chars.find(c => c.isCurrent) || null;
        if (linkedChar && (chars.length === 1 || linkedChar.isCurrent || !currentChar)) {
            await sendCardToChat('lossless-update', { chatUuid: linkedChar.uuid });
            return;
        }
        openHotUpdateTargetPicker(snap, chars);
    }

    function sendCardToNovel(action) {
        const snap = captureMojanPayload();
        if (!snap || !snap.card?.data?.name) {
            window.Zaojing?.integrationHost?.toast?.('当前工程还没有角色卡设定');
            return;
        }
        if (!hostBridgeAvailable()) return;
        if (!window.parent || window.parent === window) return;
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

        if (window.parent && window.parent !== window) {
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
                <button type="button" class="primary" data-myrp-act="chat-hot-update">🔄 热更新到已有聊天（保留记录）</button>
                <button type="button" class="secondary" data-myrp-act="chat-new">➕ 作为新角色导入开聊</button>
                <button type="button" class="secondary" data-myrp-act="novel-new">📖 一键孵化为小说新书</button>
                <button type="button" class="secondary" data-myrp-act="novel-sync">${hasNovel ? '📚 回写设定到关联小说' : '📚 合并设定到已有小说'}</button>
                <button type="button" class="secondary" data-myrp-act="img-studio">🎨 生图做封面/配图</button>
                <button type="button" class="secondary" data-myrp-act="plaza-pack">🚀 一键备齐发卡包（去万相广场）</button>
            </div>
        `;
    }

    function wireBridgeButtons(container) {
        container.querySelector('[data-myrp-act="chat-hot-update"]')?.addEventListener('click', () => handleHotUpdateClick());
        container.querySelector('[data-myrp-act="chat-new"]')?.addEventListener('click', () => sendCardToChat('new'));
        container.querySelector('[data-myrp-act="novel-new"]')?.addEventListener('click', () => sendCardToNovel('new-book'));
        container.querySelector('[data-myrp-act="novel-sync"]')?.addEventListener('click', () => sendCardToNovel('sync-book'));
        container.querySelector('[data-myrp-act="img-studio"]')?.addEventListener('click', () => openMojanImageWorkspace());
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
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="chat-hot-update">🔄 热更新已有聊天</button>
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="chat-new">➕ 导为新角色</button>
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="novel-new">📖 孵化小说</button>
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="novel-sync">📚 回写小说</button>
                    <button type="button" style="min-height:30px;padding:3px 9px;font-size:11.5px;" data-myrp-act="img-studio">🎨 生图/封面</button>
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
                    <button type="button" class="secondary" style="min-height:34px;padding:5px 10px;font-size:12px;" data-myrp-act="chat-hot-update">🔄 热更新已有聊天</button>
                    <button type="button" class="secondary" style="min-height:34px;padding:5px 10px;font-size:12px;" data-myrp-act="chat-new">➕ 导为新角色</button>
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
            if (!hostBridgeAvailable() || !window.parent || window.parent === window) {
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
        if (!hostBridgeAvailable() || !window.parent || window.parent === window) return;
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

    // --- #74 Embedded Mojan Image Generation Workspace & In-Chat Image Gen ---
    const MJ_IMG_DB_NAME = 'MyRPMojanImageStudioDB';
    const MJ_IMG_STORE = 'items';
    let mjImgDbPromise = null;
    let mjImgDraftPrompt = '';
    let mjImgDraftNeg = '';
    let mjImgDraftModel = '';
    let mjImgDraftSize = '';
    let mjImgDraftStyle = '';
    let mjImgActiveId = '';
    let mjImgGenerating = false;
    let mjImgDockCollapsed = true;
    let mjImgLastProjectId = '';

    function openMojanImgDb() {
        if (mjImgDbPromise) return mjImgDbPromise;
        mjImgDbPromise = new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') {
                reject(new Error('no indexedDB'));
                return;
            }
            const req = indexedDB.open(MJ_IMG_DB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(MJ_IMG_STORE)) {
                    const st = db.createObjectStore(MJ_IMG_STORE, { keyPath: 'id' });
                    st.createIndex('projectId', 'projectId');
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => { mjImgDbPromise = null; reject(req.error); };
        });
        return mjImgDbPromise;
    }

    async function listProjectGeneratedImages(projectId) {
        const pid = String(projectId || 'default');
        try {
            const db = await openMojanImgDb();
            return await new Promise((resolve) => {
                const tx = db.transaction(MJ_IMG_STORE, 'readonly');
                const idx = tx.objectStore(MJ_IMG_STORE).index('projectId');
                const req = idx.getAll(pid);
                req.onsuccess = () => {
                    const arr = Array.isArray(req.result) ? req.result : [];
                    arr.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
                    resolve(arr);
                };
                req.onerror = () => resolve([]);
            });
        } catch (_) {
            return [];
        }
    }

    async function saveProjectGeneratedImage(record) {
        const pid = String(record?.projectId || 'default');
        try {
            const db = await openMojanImgDb();
            const existing = await listProjectGeneratedImages(pid);
            const tx = db.transaction(MJ_IMG_STORE, 'readwrite');
            const store = tx.objectStore(MJ_IMG_STORE);
            store.put(record);
            if (existing.length >= 16) {
                existing.slice(15).forEach(old => { if (old?.id) store.delete(old.id); });
            }
            await new Promise((res) => { tx.oncomplete = res; tx.onerror = res; });
        } catch (_) {}
    }

    async function deleteProjectGeneratedImage(id) {
        if (!id) return;
        try {
            const db = await openMojanImgDb();
            const tx = db.transaction(MJ_IMG_STORE, 'readwrite');
            tx.objectStore(MJ_IMG_STORE).delete(id);
            await new Promise((res) => { tx.oncomplete = res; tx.onerror = res; });
        } catch (_) {}
    }

    function sendParentRpc(type, payload, replyType, timeoutMs = 15000) {
        return new Promise((resolve, reject) => {
            if (!window.parent || window.parent === window) {
                reject(new Error('当前不在 MyRP 主界面容器内'));
                return;
            }
            const requestId = 'mj_rpc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
            const timer = setTimeout(() => {
                window.removeEventListener('message', onReply);
                reject(new Error('请求 MyRP 主应用超时，请稍后重试'));
            }, timeoutMs);
            function onReply(ev) {
                if (ev.data?.type === replyType && ev.data.requestId === requestId) {
                    clearTimeout(timer);
                    window.removeEventListener('message', onReply);
                    resolve(ev.data);
                }
            }
            window.addEventListener('message', onReply);
            window.parent.postMessage({ type, requestId, ...(payload || {}) }, '*');
        });
    }

    async function requestMyrpImageConfig() {
        try {
            const res = await sendParentRpc('MOJAN_GET_IMAGE_GEN_CONFIG', {}, 'MOJAN_IMAGE_GEN_CONFIG_REPLY', 5000);
            if (res?.ok && res.config) return res.config;
        } catch (_) {}
        const shared = getTrinity()?.getSharedApiConfig?.() || {};
        return {
            configured: Boolean(shared.imageGenKey),
            providerLabel: shared.imageGenKey ? '已同步 MyRP 生图通道' : '尚未配置生图密钥',
            canSwitchModel: true,
            model: shared.imageModel || 'nai-diffusion-4-5-full',
            models: [
                { value: 'nai-diffusion-4-5-full', label: 'V4.5 完整版（-1）' },
                { value: 'nai-diffusion-5-full', label: 'V5 完整版（-6）' }
            ],
            v5UnsupportedStyles: ['r18', 'lolita25d', 'anime'],
            quota: null,
            style: shared.imageStyle || 'vertical',
            size: shared.imageSize || '竖图',
            styles: [
                { value: 'vertical', label: '韩漫小清新风' },
                { value: 'comicDoujin', label: '动漫同人风' },
                { value: 'galgame', label: 'GalGame风' },
                { value: 'r18', label: '2.5D唯美风' },
                { value: 'custom', label: '自定义' }
            ],
            sizes: [
                { value: '竖图', label: '竖图' },
                { value: '方图', label: '方图' },
                { value: '横图', label: '横图' }
            ],
            hasKey: Boolean(shared.imageGenKey)
        };
    }

    async function requestMyrpSetImageModel(model) {
        try {
            const res = await sendParentRpc('MOJAN_SET_IMAGE_MODEL', { model }, 'MOJAN_SET_IMAGE_MODEL_REPLY', 8000);
            if (res?.ok) return res;
        } catch (_) {}
        return null;
    }

    async function requestMyrpChatLog() {
        const res = await sendParentRpc('MOJAN_GET_MYRP_CHAT_LOG', {}, 'MOJAN_MYRP_CHAT_LOG_REPLY', 10000);
        if (!res?.ok) {
            throw new Error(res?.error || '读取 MyRP 当前聊天记录失败');
        }
        return res;
    }
    window.requestMyrpChatLog = requestMyrpChatLog;

    async function requestMyrpImageGenerate(params) {
        const res = await sendParentRpc('MOJAN_GENERATE_IMAGE', params, 'MOJAN_GENERATE_IMAGE_RESULT', 240000);
        if (!res?.ok) {
            const err = new Error(res?.error || '生图失败');
            err.needSetup = Boolean(res?.needSetup);
            throw err;
        }
        return res;
    }

    async function requestMyrpSaveToGallery(dataUrl) {
        const cardName = window.Zaojing?.integrationHost?.getCard?.()?.data?.name || '墨匠创作';
        const res = await sendParentRpc('MOJAN_SAVE_IMAGE_TO_GALLERY', { dataUrl, characterName: cardName }, 'MOJAN_SAVE_IMAGE_TO_GALLERY_RESULT', 10000);
        if (!res?.ok) throw new Error(res?.error || '保存到画廊失败');
        return res;
    }

    async function applyGeneratedImageAsCover(dataUrl) {
        const Z = window.Zaojing;
        if (!Z?.integrationHost?.setCover) throw new Error('墨匠工作台尚未就绪');
        const b64 = await dataUrlToPngBase64(dataUrl);
        if (!b64) throw new Error('无法转换生成图片为 PNG');
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const cardName = String(Z.integrationHost.getCard?.()?.data?.name || 'mojan').replace(/[\\/:*?"<>|]/g, '_');
        const file = new File([bytes], `${cardName}-cover.png`, { type: 'image/png' });
        await Z.integrationHost.setCover(file, false);
        document.dispatchEvent(new Event('rp-card-changed'));
        Z.integrationHost.toast?.('已设为当前角色卡封面，可直接导出 PNG');
    }

    function downloadGeneratedImage(dataUrl) {
        const cardName = String(window.Zaojing?.integrationHost?.getCard?.()?.data?.name || 'mojan-art').replace(/[\\/:*?"<>|]/g, '_');
        const filename = `${cardName}-${Date.now()}.png`;
        const bridge = getParentBridge();
        if (bridge && typeof bridge.saveBase64File === 'function' && String(dataUrl || '').startsWith('data:')) {
            const comma = dataUrl.indexOf(',');
            const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
            if (b64) {
                saveBase64ThroughBridge(bridge, b64, filename, 'image/png');
                window.Zaojing?.integrationHost?.toast?.('已开始保存图片到设备');
                return;
            }
        }
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => a.remove(), 400);
    }

    function buildPromptDraftFromCurrentCard() {
        const card = window.Zaojing?.integrationHost?.getCard?.();
        const d = card?.data || {};
        const savedPrompt = String(d.extensions?.rp_studio?.coverPrompt || '').trim();
        if (savedPrompt) return savedPrompt;
        const name = String(d.name || '').trim();
        const desc = String(d.description || '').replace(/\s+/g, ' ').trim().slice(0, 260);
        const pers = String(d.personality || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        const scen = String(d.scenario || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        const parts = [
            name ? `character portrait of ${name}` : '',
            desc,
            pers,
            scen ? `background: ${scen}` : ''
        ].filter(Boolean);
        return parts.join(', ').slice(0, 600);
    }

    async function polishPromptWithMojanAI(rawText) {
        const Z = window.Zaojing;
        if (!Z?.integrationHost?.agent?.chat) throw new Error('墨匠对话接口尚未就绪');
        const messages = [
            {
                role: 'system',
                content: 'You are a visual prompt engineer. Convert the user character/scene idea into one clean single-line English Danbooru-style image tag prompt (appearance, outfit, expression, pose, lighting, background, composition). Output ONLY comma-separated English tags, no explanation, no quotes, <= 120 words.'
            },
            { role: 'user', content: String(rawText || '').slice(0, 1500) }
        ];
        const out = await Z.integrationHost.agent.chat(messages, {});
        const cleaned = String(out || '').replace(/```[\s\S]*?```/g, '').replace(/[\r\n]+/g, ', ').replace(/^["'`]+|["'`]+$/g, '').trim();
        if (!cleaned) throw new Error('AI 未返回有效提示词');
        return cleaned.slice(0, 600);
    }

    async function renderChatImageDock(liveStatusText = '') {
        const main = document.querySelector('#lh-agent .ag-main');
        const composerWrap = document.querySelector('#lh-agent .ag-composer-wrap');
        if (!main || !composerWrap) return;
        let dock = document.getElementById('myrp-mojan-chat-img-dock');
        if (!dock) {
            dock = document.createElement('section');
            dock.id = 'myrp-mojan-chat-img-dock';
            dock.setAttribute('aria-label', '会话内生图记录');
            composerWrap.before(dock);
        }
        const pid = window.Zaojing?.integrationHost?.projectId?.() || 'default';
        const items = (await listProjectGeneratedImages(pid)).filter(x => x && x.source === 'chat');
        if (!items.length && !liveStatusText) {
            if (dock.hidden && !dock.childNodes.length) return;
            dock.hidden = true;
            dock.innerHTML = '';
            return;
        }
        dock.hidden = false;
        const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        dock.innerHTML = `
            <div class="myrp-mj-dock-head">
                <strong>🎨 会话生图记录${items.length ? ` (${items.length})` : ''}</strong>
                <div style="display:flex;gap:6px;align-items:center;">
                    <button type="button" class="secondary" data-mj-dock="open-studio" style="min-height:24px;padding:2px 8px;font-size:11px;">打开生图工作区</button>
                    <button type="button" class="secondary" data-mj-dock="toggle" style="min-height:24px;padding:2px 8px;font-size:11px;">${mjImgDockCollapsed ? '展开 ▾' : '收起 ▴'}</button>
                </div>
            </div>
            ${mjImgDockCollapsed ? '' : `
                ${liveStatusText ? `<div style="font-size:12px;padding:6px 10px;border-radius:8px;background:rgba(92,87,184,0.12);font-weight:600;">⏳ ${esc(liveStatusText)}</div>` : ''}
                ${items.length ? `<div class="myrp-mj-dock-strip">
                    ${items.map(it => `
                        <article class="myrp-mj-dock-card" data-mj-card-id="${esc(it.id)}">
                            <img class="myrp-mj-dock-thumb" src="${esc(it.dataUrl)}" alt="生图结果" data-mj-act="inspect" />
                            <div class="myrp-mj-dock-prompt" title="${esc(it.prompt)}">${esc(it.prompt)}</div>
                            <div class="myrp-mj-dock-acts">
                                <button type="button" class="is-main" data-mj-act="cover">设为封面</button>
                                <button type="button" data-mj-act="gallery">存画廊</button>
                                <button type="button" data-mj-act="reroll">重画</button>
                                <button type="button" data-mj-act="del">删</button>
                            </div>
                        </article>`).join('')}
                </div>` : ''}
            `}
        `;

        dock.querySelector('[data-mj-dock="open-studio"]')?.addEventListener('click', () => openMojanImageWorkspace());
        dock.querySelector('[data-mj-dock="toggle"]')?.addEventListener('click', () => {
            mjImgDockCollapsed = !mjImgDockCollapsed;
            renderChatImageDock(mjImgGenerating ? '正在绘制，请稍候…' : '');
        });
        dock.querySelectorAll('[data-mj-card-id]').forEach(cardEl => {
            const item = items.find(x => x.id === cardEl.dataset.mjCardId);
            if (!item) return;
            cardEl.querySelector('[data-mj-act="inspect"]')?.addEventListener('click', () => {
                mjImgActiveId = item.id;
                mjImgDraftPrompt = item.prompt || '';
                openMojanImageWorkspace();
            });
            cardEl.querySelector('[data-mj-act="cover"]')?.addEventListener('click', async () => {
                try { await applyGeneratedImageAsCover(item.dataUrl); }
                catch (err) { window.Zaojing?.integrationHost?.toast?.(err?.message || '设置封面失败'); }
            });
            cardEl.querySelector('[data-mj-act="gallery"]')?.addEventListener('click', async () => {
                try {
                    await requestMyrpSaveToGallery(item.dataUrl);
                    window.Zaojing?.integrationHost?.toast?.('已存入 MyRP 角色画廊');
                } catch (err) {
                    window.Zaojing?.integrationHost?.toast?.(err?.message || '存画廊失败');
                }
            });
            cardEl.querySelector('[data-mj-act="reroll"]')?.addEventListener('click', () => runInlineChatImageGen(item.prompt, item.size));
            cardEl.querySelector('[data-mj-act="del"]')?.addEventListener('click', async () => {
                await deleteProjectGeneratedImage(item.id);
                renderChatImageDock();
            });
        });
    }

    async function runInlineChatImageGen(promptText, sizeOverride) {
        const prompt = String(promptText || '').trim();
        if (!prompt) {
            openMojanImageWorkspace();
            return;
        }
        if (mjImgGenerating) {
            window.Zaojing?.integrationHost?.toast?.('上一张图片还在绘制中，请稍候…');
            return;
        }
        const pid = window.Zaojing?.integrationHost?.projectId?.() || 'default';
        mjImgGenerating = true;
        mjImgDockCollapsed = false;
        await renderChatImageDock(`正在根据「${prompt.slice(0, 26)}」绘制配图…`);
        try {
            const cfg = await requestMyrpImageConfig();
            const genModel = mjImgDraftModel || cfg.model || 'nai-diffusion-4-5-full';
            const genSize = sizeOverride || mjImgDraftSize || cfg.size || '竖图';
            const v5Blocked = new Set(Array.isArray(cfg.v5UnsupportedStyles) ? cfg.v5UnsupportedStyles : ['r18', 'lolita25d', 'anime']);
            const rawStyle = mjImgDraftStyle || cfg.style || 'vertical';
            const genStyle = (genModel === 'nai-diffusion-5-full' && v5Blocked.has(rawStyle)) ? 'vertical' : rawStyle;
            const res = await requestMyrpImageGenerate({
                prompt,
                negative: mjImgDraftNeg,
                model: genModel,
                size: genSize,
                style: genStyle,
                seed: Math.floor(Math.random() * 1e9) + 1
            });
            const rec = {
                id: 'mjimg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                projectId: pid,
                prompt,
                negative: mjImgDraftNeg,
                model: res.model || genModel,
                size: res.size || genSize,
                style: genStyle,
                dataUrl: res.dataUrl || res.imageUrl,
                createdAt: Date.now(),
                source: 'chat'
            };
            mjImgActiveId = rec.id;
            await saveProjectGeneratedImage(rec);
            window.Zaojing?.integrationHost?.toast?.('会话生图完成！可直接设为当前卡封面或存画廊');
        } catch (err) {
            window.Zaojing?.integrationHost?.toast?.(err?.message || '生图失败');
            if (err?.needSetup) {
                window.parent?.postMessage?.({ type: 'MOJAN_OPEN_IMAGE_SETTINGS' }, '*');
            }
        } finally {
            mjImgGenerating = false;
            await renderChatImageDock();
        }
    }

    function openMojanImageLightbox(dataUrl, caption = '') {
        if (!dataUrl) return;
        document.getElementById('myrp-mj-lightbox')?.remove();
        const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const lb = document.createElement('div');
        lb.id = 'myrp-mj-lightbox';
        lb.setAttribute('role', 'dialog');
        lb.setAttribute('aria-modal', 'true');
        lb.setAttribute('aria-label', '原图预览');
        lb.innerHTML = `
            <div class="myrp-mj-lb-bar">
                <span style="font-size:12px;opacity:0.85;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(caption || '生图原图预览')}</span>
                <div style="display:flex;gap:6px;flex:none;">
                    <button type="button" data-lb="mode">1:1 原尺寸</button>
                    <button type="button" data-lb="download">下载</button>
                    <button type="button" data-lb="close">关闭</button>
                </div>
            </div>
            <div class="myrp-mj-lb-stage">
                <img src="${esc(dataUrl)}" alt="原图预览" />
            </div>
        `;
        document.body.appendChild(lb);
        const stage = lb.querySelector('.myrp-mj-lb-stage');
        const modeBtn = lb.querySelector('[data-lb="mode"]');
        modeBtn.onclick = () => {
            const next = !stage.classList.contains('is-native');
            stage.classList.toggle('is-native', next);
            modeBtn.textContent = next ? '适应屏幕' : '1:1 原尺寸';
        };
        lb.querySelector('[data-lb="download"]').onclick = () => downloadGeneratedImage(dataUrl);
        lb.querySelector('[data-lb="close"]').onclick = () => lb.remove();
        stage.onclick = (ev) => { if (ev.target === stage) lb.remove(); };
    }

    async function openMojanImageWorkspace(prefillPrompt) {
        const prev = document.getElementById('myrp-mojan-img-modal');
        if (prev) prev.remove();

        const modal = document.createElement('section');
        modal.id = 'myrp-mojan-img-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-label', '墨匠生图工作区');

        const pid = window.Zaojing?.integrationHost?.projectId?.() || 'default';
        const [cfg, history] = await Promise.all([
            requestMyrpImageConfig(),
            listProjectGeneratedImages(pid)
        ]);
        if (typeof prefillPrompt === 'string' && prefillPrompt.trim()) {
            mjImgDraftPrompt = prefillPrompt.trim();
        } else if (!mjImgDraftPrompt) {
            mjImgDraftPrompt = buildPromptDraftFromCurrentCard();
        }
        const modelList = Array.isArray(cfg.models) ? cfg.models : [];
        const canSwitchModel = cfg.canSwitchModel !== false && modelList.length > 0;
        mjImgDraftModel = cfg.model || mjImgDraftModel || (modelList[0]?.value || 'nai-diffusion-4-5-full');
        if (!mjImgDraftSize) mjImgDraftSize = cfg.size || '竖图';
        if (!mjImgDraftStyle) mjImgDraftStyle = cfg.style || 'vertical';
        const v5Blocked = new Set(Array.isArray(cfg.v5UnsupportedStyles) ? cfg.v5UnsupportedStyles : ['r18', 'lolita25d', 'anime']);
        const stylesForModel = (modelId) => (cfg.styles || []).filter(s => !(modelId === 'nai-diffusion-5-full' && v5Blocked.has(s.value)));
        if (mjImgDraftModel === 'nai-diffusion-5-full' && v5Blocked.has(mjImgDraftStyle)) {
            mjImgDraftStyle = 'vertical';
        }

        let items = history;
        let activeItem = items.find(x => x.id === mjImgActiveId) || items[0] || null;
        if (activeItem) mjImgActiveId = activeItem.id;

        const esc = (s) => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const formatQuotaText = (q) => {
            if (!q || typeof q !== 'object') return '';
            if (q.loading && !q.value) return '点数读取中…';
            if (q.error && !q.value) return '';
            if (typeof q.value === 'number' && Number.isFinite(q.value)) return `剩余 ${q.value} 点`;
            return '';
        };
        const initialQuotaText = formatQuotaText(cfg.quota);

        const cardEl = document.createElement('div');
        cardEl.className = 'myrp-mj-img-card';
        cardEl.innerHTML = `
            <div class="myrp-mj-img-head">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
                    <h3 style="margin:0;font-size:16px;">🎨 墨匠生图工作区</h3>
                    <span class="myrp-ui-lib-badge" style="padding:2px 8px;border-radius:999px;font-size:11px;background:${cfg.configured ? 'rgba(16,185,129,0.16);color:#047857;' : 'rgba(245,158,11,0.18);color:#b45309;'}">${esc(cfg.providerLabel || (cfg.configured ? '已连通 MyRP 生图' : '待配置生图密钥'))}</span>
                    <span id="mj-img-quota" class="myrp-ui-lib-badge" style="padding:2px 8px;border-radius:999px;font-size:11px;background:rgba(92,87,184,0.14);color:#4f46e5;${initialQuotaText ? '' : 'display:none;'}">${esc(initialQuotaText)}</span>
                    ${!cfg.configured ? '<button type="button" class="secondary" id="mj-img-setup" style="min-height:28px;padding:2px 9px;font-size:11.5px;">去配置密钥</button>' : ''}
                </div>
                <button type="button" class="secondary" id="mj-img-close" style="min-height:32px;padding:4px 10px;">关闭</button>
            </div>
            <div class="myrp-mj-img-body">
                <div style="display:grid;gap:6px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                        <label for="mj-img-prompt" style="font-weight:700;font-size:13px;margin:0;">画面描述词（复用 MyRP 画师风格与生图渠道）</label>
                        <div style="display:flex;gap:6px;flex-wrap:wrap;">
                            <button type="button" class="secondary" id="mj-img-extract" style="min-height:28px;padding:3px 9px;font-size:11.5px;">✨ 从当前卡提取画面词</button>
                            <button type="button" class="secondary" id="mj-img-polish" style="min-height:28px;padding:3px 9px;font-size:11.5px;">🤖 AI 润色英文词</button>
                        </div>
                    </div>
                    <textarea id="mj-img-prompt" rows="3" placeholder="输入人物外貌、穿搭、动作、光影与场景（支持中英文，用 AI 润色可转为精准画师词）…">${esc(mjImgDraftPrompt)}</textarea>
                </div>
                <div class="myrp-mj-img-grid">
                    ${canSwitchModel ? `<label style="display:grid;gap:4px;font-size:12px;font-weight:600;margin:0;">生图版本（与 MyRP 同步）
                        <select id="mj-img-model">
                            ${modelList.map(m => `<option value="${esc(m.value)}" ${m.value === mjImgDraftModel ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
                        </select>
                    </label>` : ''}
                    <label style="display:grid;gap:4px;font-size:12px;font-weight:600;margin:0;">画幅尺寸
                        <select id="mj-img-size">
                            ${(cfg.sizes || []).map(s => `<option value="${esc(s.value)}" ${s.value === mjImgDraftSize ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
                        </select>
                    </label>
                    <label style="display:grid;gap:4px;font-size:12px;font-weight:600;margin:0;">画风预设（与 MyRP 同步）
                        <select id="mj-img-style">
                            ${stylesForModel(mjImgDraftModel).map(s => `<option value="${esc(s.value)}" ${s.value === mjImgDraftStyle ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
                        </select>
                    </label>
                </div>
                <details style="font-size:12px;">
                    <summary style="cursor:pointer;font-weight:600;opacity:0.85;">高级选项（负面排除词 / 随机种子）</summary>
                    <div style="display:grid;gap:8px;margin-top:8px;">
                        <input type="text" id="mj-img-neg" value="${esc(mjImgDraftNeg)}" placeholder="额外负面排除词（可选，已自动继承 MyRP 默认负面词）" />
                        <input type="number" id="mj-img-seed" min="0" placeholder="随机种子（留空每次随机生成）" />
                    </div>
                </details>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                    <button type="button" class="primary" id="mj-img-run" style="flex:1;min-width:160px;">🎨 开始生成图片</button>
                    <span id="mj-img-status" style="font-size:12px;opacity:0.8;"></span>
                </div>
                <div class="myrp-mj-preview-box" id="mj-img-preview"></div>
                <div id="mj-img-actions" style="display:flex;gap:8px;flex-wrap:wrap;"></div>
                <div id="mj-img-history-wrap" style="display:grid;gap:5px;"></div>
            </div>
        `;

        modal.appendChild(cardEl);
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
        document.body.appendChild(modal);

        const promptEl = cardEl.querySelector('#mj-img-prompt');
        const modelEl = cardEl.querySelector('#mj-img-model');
        const sizeEl = cardEl.querySelector('#mj-img-size');
        const styleEl = cardEl.querySelector('#mj-img-style');
        const negEl = cardEl.querySelector('#mj-img-neg');
        const seedEl = cardEl.querySelector('#mj-img-seed');
        const runBtn = cardEl.querySelector('#mj-img-run');
        const statusEl = cardEl.querySelector('#mj-img-status');
        const quotaEl = cardEl.querySelector('#mj-img-quota');
        const previewEl = cardEl.querySelector('#mj-img-preview');
        const actionsEl = cardEl.querySelector('#mj-img-actions');
        const histWrap = cardEl.querySelector('#mj-img-history-wrap');

        const updateQuotaBadge = (q) => {
            if (!quotaEl) return;
            const txt = formatQuotaText(q);
            quotaEl.textContent = txt;
            quotaEl.style.display = txt ? '' : 'none';
        };

        const refreshStylesByModel = (modelId) => {
            const allowed = stylesForModel(modelId);
            if (!allowed.some(s => s.value === mjImgDraftStyle)) {
                mjImgDraftStyle = allowed[0]?.value || 'vertical';
            }
            styleEl.innerHTML = allowed.map(s => `<option value="${esc(s.value)}" ${s.value === mjImgDraftStyle ? 'selected' : ''}>${esc(s.label)}</option>`).join('');
            styleEl.value = mjImgDraftStyle;
        };

        const syncDraft = () => {
            mjImgDraftPrompt = promptEl.value;
            if (modelEl) mjImgDraftModel = modelEl.value;
            mjImgDraftSize = sizeEl.value;
            mjImgDraftStyle = styleEl.value;
            mjImgDraftNeg = negEl.value;
        };

        const renderPreview = () => {
            if (!activeItem) {
                previewEl.innerHTML = '<div style="font-size:12.5px;opacity:0.7;text-align:center;padding:24px;">还没有生图记录。可以先点「从当前卡提取画面词」，再点「开始生成图片」。</div>';
                actionsEl.innerHTML = '';
            } else {
                previewEl.innerHTML = `<img src="${esc(activeItem.dataUrl)}" alt="墨匠生图预览" title="点击全屏查看完整大图" />`;
                previewEl.querySelector('img').onclick = () => openMojanImageLightbox(activeItem.dataUrl, activeItem.prompt);
                actionsEl.innerHTML = `
                    <button type="button" class="primary" id="mj-img-set-cover">🖼️ 设为当前卡封面</button>
                    <button type="button" class="secondary" id="mj-img-zoom">🔍 全屏看原图</button>
                    <button type="button" class="secondary" id="mj-img-to-chat">💬 放进当前会话</button>
                    <button type="button" class="secondary" id="mj-img-save-vault">🗂️ 存入 MyRP 画廊</button>
                    <button type="button" class="secondary" id="mj-img-download">⬇️ 下载</button>
                    <button type="button" class="secondary" id="mj-img-del-cur">删除这张</button>
                `;
                actionsEl.querySelector('#mj-img-zoom').onclick = () => openMojanImageLightbox(activeItem.dataUrl, activeItem.prompt);
                actionsEl.querySelector('#mj-img-set-cover').onclick = async () => {
                    try { await applyGeneratedImageAsCover(activeItem.dataUrl); }
                    catch (err) { window.Zaojing?.integrationHost?.toast?.(err?.message || '设置封面失败'); }
                };
                actionsEl.querySelector('#mj-img-to-chat').onclick = async () => {
                    const updated = { ...activeItem, source: 'chat' };
                    await saveProjectGeneratedImage(updated);
                    activeItem = updated;
                    await renderChatImageDock();
                    window.Zaojing?.integrationHost?.toast?.('已放到墨匠会话区下方');
                };
                actionsEl.querySelector('#mj-img-save-vault').onclick = async () => {
                    try {
                        await requestMyrpSaveToGallery(activeItem.dataUrl);
                        window.Zaojing?.integrationHost?.toast?.('已保存到 MyRP 角色画廊');
                    } catch (err) {
                        window.Zaojing?.integrationHost?.toast?.(err?.message || '保存画廊失败');
                    }
                };
                actionsEl.querySelector('#mj-img-download').onclick = () => downloadGeneratedImage(activeItem.dataUrl);
                actionsEl.querySelector('#mj-img-del-cur').onclick = async () => {
                    const delId = activeItem.id;
                    await deleteProjectGeneratedImage(delId);
                    items = await listProjectGeneratedImages(pid);
                    activeItem = items[0] || null;
                    mjImgActiveId = activeItem?.id || '';
                    renderPreview();
                    await renderChatImageDock();
                };
            }

            if (!items.length) {
                histWrap.innerHTML = '';
            } else {
                histWrap.innerHTML = `
                    <div style="font-size:12px;font-weight:700;opacity:0.8;">本工程生图历史 (${items.length})</div>
                    <div class="myrp-mj-history-strip">
                        ${items.map(it => `
                            <button type="button" class="myrp-mj-history-item ${activeItem && it.id === activeItem.id ? 'is-active' : ''}" data-mj-hist="${esc(it.id)}" title="${esc(it.prompt)}">
                                <img src="${esc(it.dataUrl)}" alt="历史图片" />
                            </button>`).join('')}
                    </div>
                `;
                histWrap.querySelectorAll('[data-mj-hist]').forEach(btn => {
                    btn.onclick = () => {
                        const hit = items.find(x => x.id === btn.dataset.mjHist);
                        if (!hit) return;
                        activeItem = hit;
                        mjImgActiveId = hit.id;
                        if (hit.prompt) {
                            promptEl.value = hit.prompt;
                            mjImgDraftPrompt = hit.prompt;
                        }
                        renderPreview();
                    };
                });
            }
        };

        cardEl.querySelector('#mj-img-close').onclick = () => modal.remove();
        cardEl.querySelector('#mj-img-setup')?.addEventListener('click', () => {
            modal.remove();
            window.parent?.postMessage?.({ type: 'MOJAN_OPEN_IMAGE_SETTINGS' }, '*');
        });
        cardEl.querySelector('#mj-img-extract').onclick = () => {
            const draft = buildPromptDraftFromCurrentCard();
            if (!draft) {
                window.Zaojing?.integrationHost?.toast?.('当前角色卡还没有足够描述，可以直接手写画面词');
                return;
            }
            promptEl.value = draft;
            syncDraft();
        };
        cardEl.querySelector('#mj-img-polish').onclick = async () => {
            const btn = cardEl.querySelector('#mj-img-polish');
            const src = promptEl.value.trim() || buildPromptDraftFromCurrentCard();
            if (!src) {
                window.Zaojing?.integrationHost?.toast?.('请先写一点角色或画面想法');
                return;
            }
            btn.disabled = true;
            btn.textContent = '润色中…';
            try {
                const polished = await polishPromptWithMojanAI(src);
                promptEl.value = polished;
                syncDraft();
                statusEl.textContent = '已转换为英文画面标签';
            } catch (err) {
                statusEl.textContent = err?.message || '润色失败';
            } finally {
                btn.disabled = false;
                btn.textContent = '🤖 AI 润色英文词';
            }
        };
        promptEl.addEventListener('input', syncDraft);
        if (modelEl) {
            modelEl.addEventListener('change', async () => {
                mjImgDraftModel = modelEl.value;
                refreshStylesByModel(mjImgDraftModel);
                syncDraft();
                const synced = await requestMyrpSetImageModel(mjImgDraftModel);
                if (synced?.quota) updateQuotaBadge(synced.quota);
            });
            if (cfg.quota?.loading || (cfg.configured && !cfg.useCompat && cfg.quota?.value === 0)) {
                requestMyrpSetImageModel(mjImgDraftModel).then(synced => {
                    if (synced?.quota) updateQuotaBadge(synced.quota);
                }).catch(() => {});
            }
        }
        sizeEl.addEventListener('change', syncDraft);
        styleEl.addEventListener('change', syncDraft);
        negEl.addEventListener('input', syncDraft);

        runBtn.onclick = async () => {
            if (mjImgGenerating) return;
            syncDraft();
            const prompt = promptEl.value.trim();
            if (!prompt) {
                statusEl.textContent = '请先输入画面描述词';
                promptEl.focus();
                return;
            }
            mjImgGenerating = true;
            runBtn.disabled = true;
            const started = Date.now();
            statusEl.textContent = '正在调用 MyRP 生图通道绘制…';
            const tick = setInterval(() => {
                statusEl.textContent = `绘制中（${Math.round((Date.now() - started) / 1000)}s）…`;
            }, 1000);
            try {
                const res = await requestMyrpImageGenerate({
                    prompt,
                    negative: negEl.value.trim(),
                    model: modelEl ? modelEl.value : mjImgDraftModel,
                    size: sizeEl.value,
                    style: styleEl.value,
                    seed: Number(seedEl.value) || (Math.floor(Math.random() * 1e9) + 1)
                });
                if (res.quota) updateQuotaBadge(res.quota);
                const rec = {
                    id: 'mjimg_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                    projectId: pid,
                    prompt,
                    negative: negEl.value.trim(),
                    model: res.model || (modelEl ? modelEl.value : mjImgDraftModel),
                    size: res.size || sizeEl.value,
                    style: styleEl.value,
                    dataUrl: res.dataUrl || res.imageUrl,
                    createdAt: Date.now(),
                    source: 'workspace'
                };
                await saveProjectGeneratedImage(rec);
                items = await listProjectGeneratedImages(pid);
                activeItem = items.find(x => x.id === rec.id) || rec;
                mjImgActiveId = rec.id;
                statusEl.textContent = `生成完成（${Math.max(1, Math.round((Date.now() - started) / 1000))}s）`;
                renderPreview();
            } catch (err) {
                statusEl.textContent = err?.message || '生图失败';
            } finally {
                clearInterval(tick);
                mjImgGenerating = false;
                runBtn.disabled = false;
            }
        };

        renderPreview();
    }

    let chatHookBound = false;
    function ensureMyrpImageStudioUi() {
        if (!hostBridgeAvailable()) return;
        const curPid = window.Zaojing?.integrationHost?.projectId?.() || 'default';
        let needDockSync = false;
        if (curPid !== mjImgLastProjectId) {
            mjImgLastProjectId = curPid;
            mjImgDraftPrompt = '';
            mjImgActiveId = '';
            needDockSync = true;
            refreshBridgeCards();
        } else if (document.querySelector('#lh-agent .ag-composer-wrap') && !document.getElementById('myrp-mojan-chat-img-dock')) {
            needDockSync = true;
        }

        const topActions = document.querySelector('#lh-agent .ag-top-actions');
        if (topActions && !topActions.querySelector('[data-myrp-img-studio]')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.dataset.myrpImgStudio = '1';
            btn.title = '打开墨匠生图工作区（自动复用 MyRP 生图设置，支持一键设为卡面封面）';
            btn.textContent = '🎨 生图工作区';
            btn.onclick = () => openMojanImageWorkspace();
            const themeBtn = topActions.querySelector('[data-ag="theme"]');
            if (themeBtn) topActions.insertBefore(btn, themeBtn);
            else topActions.appendChild(btn);
        }

        // Bottom composer toolbar intentionally omits the image button (#150) to prevent typing misclicks;
        // top bar "🎨 生图工作区", publish tab cover generator, and "/画图" command remain available.
        const staleQuickBtn = document.querySelector('#lh-agent .ag-composer-toolbar [data-myrp-img-quick]');
        if (staleQuickBtn) staleQuickBtn.remove();

        if (!chatHookBound) {
            chatHookBound = true;
            const tryInterceptSlashDraw = (ev) => {
                const inp = document.getElementById('ag-input');
                const raw = String(inp?.value || '').trim();
                const m = raw.match(/^\/(?:画图|生图|draw|img)(?:\s+([\s\S]+))?$/i);
                if (!m) return false;
                ev.preventDefault();
                ev.stopImmediatePropagation();
                const prompt = String(m[1] || '').trim();
                inp.value = '';
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                if (!prompt) openMojanImageWorkspace();
                else runInlineChatImageGen(prompt);
                return true;
            };
            document.addEventListener('click', (ev) => {
                if (ev.target?.closest?.('[data-ag="send"]')) {
                    tryInterceptSlashDraw(ev);
                }
            }, true);
            document.addEventListener('keydown', (ev) => {
                if (ev.target?.id === 'ag-input' && ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
                    tryInterceptSlashDraw(ev);
                }
            }, true);
        }

        if (needDockSync) renderChatImageDock();
    }

    let suppressParentCardNotifyUntil = 0;
    let parentCardNotifyTimer = null;
    function notifyParentProjectChanged(Z) {
        if (Date.now() < suppressParentCardNotifyUntil) return;
        clearTimeout(parentCardNotifyTimer);
        parentCardNotifyTimer = setTimeout(() => {
            if (Date.now() < suppressParentCardNotifyUntil) return;
            try {
                if (window.parent && window.parent !== window) {
                    window.parent.postMessage({
                        type: 'MYRP_MOJAN_PROJECT_CHANGED_NOTIFY',
                        mojanProjectId: Z?.integrationHost?.projectId?.() || '',
                        updatedAt: new Date().toISOString()
                    }, '*');
                }
            } catch (_) {}
        }, 450);
    }

    // --- Live Message Listener ---
    window.addEventListener('message', async (event) => {
        const d = event.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === 'MYRP_THEME') {
            applyDarkTheme(d.theme, { explicit: Boolean(d.explicit) });
        } else if (d.type === 'MYRP_SYNC_API_SETTINGS') {
            await applySharedApiConfig(d.config);
            try { document.dispatchEvent(new CustomEvent('zaojing-web-search-changed')); } catch (_) {}
        } else if (d.type === 'MYRP_MOJAN_IMPORT_HANDOFF') {
            checkHandoff();
        } else if (d.type === 'MYRP_TRINITY_LINKS_CHANGED' || d.type === 'MYRP_TRINITY_UPDATED') {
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
        } else if (d.type === 'MYRP_MOJAN_SYNC_PROJECT_FROM_CHAT' && d.mojanProjectId) {
            try {
                suppressParentCardNotifyUntil = Date.now() + 1500;
                const Z = await waitForMojanReady();
                await Z.projects.refresh?.();
                const currentPid = Z.integrationHost?.projectId?.();
                if (currentPid && currentPid === d.mojanProjectId) {
                    await Z.projects.change(d.mojanProjectId);
                    Z.integrationHost?.toast?.('已同步来自聊天的边玩边改定稿');
                }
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
            document.addEventListener('zaojing-manual-api-saved', () => markMojanIndependentApi());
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
            ensureMyrpImageStudioUi();
            document.addEventListener('rp-card-changed', () => { refreshBridgeCards(); ensureMyrpUiLibraryButtons(); ensureMyrpImageStudioUi(); notifyParentProjectChanged(Z); });
            if (typeof MutationObserver === 'function') {
                const uiLibObs = new MutationObserver(() => { if (window.__myrpUiLibTimer) return; window.__myrpUiLibTimer = setTimeout(() => { window.__myrpUiLibTimer = null; ensureMyrpUiLibraryButtons(); ensureMyrpImageStudioUi(); }, 120); });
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
