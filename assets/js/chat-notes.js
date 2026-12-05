// 聊天输入区的「随时改」三件套：场景备忘、本轮导演小纸条、叙事颗粒度。
//
// 起因：从 APK 里搬回来的三个输入辅助功能，原来散在 app.js 的方案层里：
//   1) 场景备忘（sceneNote）：写一句「这是什么场景/什么氛围」，贴在本轮上下文里；
//      按「角色 + 分支」分开存，切分支不串味，长期有效。
//   2) 导演小纸条（directorNote）：只管这一轮。发完就烧掉，刷新不留痕，
//      所以刻意不落盘（和 APK 一致）——它是临时指挥，不是设定。
//   3) 叙事颗粒度（narrativeGranularity）：细 / 正常 / 快 三档，全局一个值，
//      单独存 localStorage，不跟角色或分支走。
//
// 三条约束写在这里，改代码前先读：
//   - 存储全走 window.RPHubStorage，scope 由宿主给的 getScopeId() 决定，
//     本模块不自己去算角色/分支 id，避免和宿主的 scope 规则分叉。
//   - 导演小纸条只活在内存里。buildInjectBlock() 只是拼一段文本，
//     宿主自己决定把它塞进哪条消息；它绝不该进长期记忆或存档。
//   - 所有文本落地前都截断（场景备忘 2000 字、导演纸条 1200 字），
//     防止一次粘贴把上下文顶爆。
(function () {
    // 存档键：场景备忘按 scope 存，走 RPHubStorage 的 scoped 层。
    const SCENE_NOTE_KEY = 'chat_scene_note';
    // 颗粒度是全局偏好，不按 scope，直接进 localStorage。
    const GRANULARITY_KEY = 'rphub_narrative_granularity';

    const SCENE_NOTE_MAX = 2000;
    const DIRECTOR_NOTE_MAX = 1200;
    // 输入停下来 250ms 才落盘：打字过程中不反复写 IndexedDB。
    const SCENE_SAVE_DELAY = 250;

    // 深度 = 场景备忘插在「往前第几轮」；0 表示贴着本轮，越大越靠前。
    const DEPTHS = [0, 1, 2, 4];
    const DEFAULT_DEPTH = 2;

    // 与 APK 的 narrativeGranularityOptions 对齐，文案照抄，不多不少三档。
    const GRANULARITY_OPTIONS = Object.freeze([
        { value: 'fine', label: '细腻高互动', desc: '放慢剧情流速，放大当下动作、神态与交互反馈，不快进跳过' },
        { value: 'normal', label: '正常节奏', desc: '默认自然推进，不附加额外叙事节奏限制' },
        { value: 'fast', label: '快速推进', desc: '精炼概括日常过渡，更快切入关键剧情节点与冲突' }
    ]);
    const DEFAULT_GRANULARITY = 'normal';

    // storage 不可用时的兜底容器（只在读取/写入抛错时启用）。
    const fallbackStore = new Map();
    // 页面要走了：把还在防抖窗口里的编辑立刻写下去，否则 250ms 内的输入会丢。
    const flushers = new Set();

    const clampText = (value, limit) => {
        const text = String(value == null ? '' : value);
        return text.length > limit ? text.slice(0, limit) : text;
    };

    const normalizeDepth = (value) => {
        const depth = Number(value);
        if (!Number.isFinite(depth)) return DEFAULT_DEPTH;
        return DEPTHS.includes(depth) ? depth : DEFAULT_DEPTH;
    };

    const normalizeGranularity = (value) => (
        GRANULARITY_OPTIONS.some(option => option.value === value) ? value : DEFAULT_GRANULARITY
    );

    const fbKey = (scope) => `${SCENE_NOTE_KEY}::${scope}`;

    // 存档里读回来的可能是对象，也可能是 JSON 字符串（老数据/手改过），都兼容。
    const normalizeEntry = (raw) => {
        let value = raw;
        if (typeof value === 'string') {
            try { value = JSON.parse(value); } catch (_) { value = null; }
        }
        if (!value || typeof value !== 'object') return null;
        const text = typeof value.text === 'string' ? value.text : '';
        if (!text.trim()) return null;
        return { text: clampText(text, SCENE_NOTE_MAX), depth: normalizeDepth(value.depth) };
    };

    const readGranularity = () => {
        try {
            return normalizeGranularity(String(window.localStorage.getItem(GRANULARITY_KEY) || ''));
        } catch (_) {
            return DEFAULT_GRANULARITY;
        }
    };

    const writeGranularity = (value) => {
        try { window.localStorage.setItem(GRANULARITY_KEY, value); } catch (_) { }
    };

    // Vue 可能还没加载（比如被单独 require 进 node 测），退化成一个普通对象，
    // 读写行为一样，只是没有响应式。
    const makeState = (initial) => {
        const Vue = typeof window !== 'undefined' ? window.Vue : null;
        if (Vue && typeof Vue.reactive === 'function') return Vue.reactive(initial);
        return initial;
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__RPHUB_CHAT_NOTES_UNLOAD_HOOK__) {
        window.__RPHUB_CHAT_NOTES_UNLOAD_HOOK__ = true;
        const flushAll = () => {
            flushers.forEach(flush => { try { flush(); } catch (_) { } });
        };
        window.addEventListener('pagehide', flushAll);
        window.addEventListener('beforeunload', flushAll);
    }

    const create = (options = {}) => {
        const getScopeId = typeof options.getScopeId === 'function' ? options.getScopeId : () => '';
        const storage = options.storage || null;
        const onChange = typeof options.onChange === 'function' ? options.onChange : null;

        // 起始值：颗粒度全局，同步读进来，界面不会先闪一下 normal；
        // 场景备忘必须等 load()，因为它跟 scope 有关。
        const state = makeState({
            sceneNote: '',
            sceneNoteDepth: DEFAULT_DEPTH,
            directorNote: '',
            granularity: readGranularity()
        });

        // 防抖任务里要带 scope：用户可能在 250ms 内就切了分支，
        // 这一笔必须写回它自己那个分支，而不是新分支。
        let saveTimer = null;
        let pendingJob = null;
        // 快速切 scope 时，慢的那次 load 结果要丢掉，不能覆盖新的。
        let loadEpoch = 0;

        // 有 Vue 时用 watch 兜底通知：宿主在模板里 v-model 直接改 state 也能收到 onChange，
        // 模块自己改的路径同样走这个口子，避免「一次改动通知两遍」。
        let watcherActive = false;
        const fireNotify = () => {
            if (!onChange) return;
            try { onChange(); } catch (_) { }
        };
        const notify = () => {
            if (watcherActive || !onChange) return;
            fireNotify();
        };

        // 一次改多个字段、只通知一次；没实际变化就完全不吵宿主。
        const assign = (patch) => {
            let changed = false;
            Object.keys(patch).forEach((key) => {
                if (state[key] !== patch[key]) {
                    state[key] = patch[key];
                    changed = true;
                }
            });
            if (changed) notify();
            return changed;
        };

        const Vue = typeof window !== 'undefined' ? window.Vue : null;
        if (Vue && typeof Vue.watch === 'function') {
            try {
                Vue.watch(
                    () => [state.sceneNote, state.sceneNoteDepth, state.directorNote, state.granularity],
                    () => { fireNotify(); }
                );
                watcherActive = true;
            } catch (_) {
                watcherActive = false;
            }
        }

        const currentScope = () => {
            let scope = '';
            try { scope = getScopeId(); } catch (_) { scope = ''; }
            return scope == null ? '' : String(scope).trim();
        };

        const storageGet = async (scope) => {
            if (storage && typeof storage.getScopedStoredValue === 'function') {
                try {
                    return await storage.getScopedStoredValue(SCENE_NOTE_KEY, scope);
                } catch (_) { /* 落到内存兜底 */ }
            }
            return fallbackStore.has(fbKey(scope)) ? fallbackStore.get(fbKey(scope)) : null;
        };

        const storageSet = async (scope, entry) => {
            if (storage && typeof storage.setScopedStoredValue === 'function') {
                try {
                    await storage.setScopedStoredValue(SCENE_NOTE_KEY, scope, entry);
                    fallbackStore.delete(fbKey(scope));
                    return;
                } catch (_) { /* 落到内存兜底 */ }
            }
            fallbackStore.set(fbKey(scope), entry);
        };

        // 内容清空时不留空壳记录：读的时候少一层「有记录但没字」的判断。
        const storageDelete = async (scope) => {
            fallbackStore.delete(fbKey(scope));
            if (storage && typeof storage.deleteScopedStoredValue === 'function') {
                try {
                    await storage.deleteScopedStoredValue(SCENE_NOTE_KEY, scope);
                    return;
                } catch (_) { }
            }
            if (storage && typeof storage.setScopedStoredValue === 'function') {
                try {
                    await storage.setScopedStoredValue(SCENE_NOTE_KEY, scope, null);
                    return;
                } catch (_) { }
            }
            fallbackStore.delete(fbKey(scope));
        };

        const persistSceneNote = (scope, text, depth) => {
            if (!scope) return Promise.resolve();
            const clean = clampText(text, SCENE_NOTE_MAX);
            if (!clean.trim()) return storageDelete(scope);
            return storageSet(scope, { text: clean, depth: normalizeDepth(depth) });
        };

        // 立刻把防抖里的那一笔写下去（切 scope、页面要关、宿主手动 flush 都用它）。
        const flushPending = () => {
            if (saveTimer) {
                clearTimeout(saveTimer);
                saveTimer = null;
            }
            const job = pendingJob;
            pendingJob = null;
            if (!job) return Promise.resolve();
            return persistSceneNote(job.scope, job.text, job.depth);
        };

        const saveSceneNote = () => {
            const scope = currentScope();
            if (!scope) return;
            pendingJob = { scope, text: state.sceneNote, depth: state.sceneNoteDepth };
            if (saveTimer) clearTimeout(saveTimer);
            saveTimer = setTimeout(() => {
                saveTimer = null;
                const job = pendingJob;
                pendingJob = null;
                if (job) persistSceneNote(job.scope, job.text, job.depth).catch(() => { });
            }, SCENE_SAVE_DELAY);
        };

        // 切 scope 之后必须调它。会先把旧 scope 没落盘的一笔冲掉，再清内存、再读新 scope。
        const load = async () => {
            loadEpoch += 1;
            const epoch = loadEpoch;
            try { await flushPending(); } catch (_) { }

            assign({
                sceneNote: '',
                sceneNoteDepth: DEFAULT_DEPTH,
                // 导演纸条属于「瞬时上下文」，切分支就作废（对齐 APK 的 clearStoryBranchTransientContext）
                directorNote: '',
                granularity: readGranularity()
            });

            const scope = currentScope();
            if (!scope) return;

            let entry = null;
            try { entry = normalizeEntry(await storageGet(scope)); } catch (_) { entry = null; }
            // 读的过程中用户又切走了：这次结果作废。
            if (epoch !== loadEpoch || scope !== currentScope()) return;

            assign({
                sceneNote: entry ? entry.text : '',
                sceneNoteDepth: entry ? entry.depth : DEFAULT_DEPTH
            });
        };

        const setGranularity = (value) => {
            const normalized = normalizeGranularity(value);
            writeGranularity(normalized);
            assign({ granularity: normalized });
            return normalized;
        };

        // 供宿主把颗粒度同步进 settings（发送时按 settings.narrativeGranularity 拼提示词）。
        const settingsPatch = () => ({ narrativeGranularity: state.granularity });

        // 发送成功后调用：拿到文本的同时就清空，避免同一条纸条被连发两轮。
        const consumeDirectorNote = () => {
            const text = clampText(String(state.directorNote || '').trim(), DIRECTOR_NOTE_MAX).trim();
            assign({ directorNote: '' });
            return text;
        };

        // 发送失败时把刚消费掉的小纸条塞回去。
        const restoreDirectorNote = (text) => {
            assign({ directorNote: clampText(String(text == null ? '' : text), DIRECTOR_NOTE_MAX) });
        };

        const clearDirectorNote = () => {
            assign({ directorNote: '' });
        };

        // 只拼文本，不碰任何存储。两块之间空一行，宿主原样拼进请求即可。
        const buildInjectBlock = () => {
            const sceneText = clampText(String(state.sceneNote || '').trim(), SCENE_NOTE_MAX).trim();
            const directorText = clampText(String(state.directorNote || '').trim(), DIRECTOR_NOTE_MAX).trim();
            const blocks = [];
            if (sceneText) {
                blocks.push(`[场景备忘 · 本分支常驻，深度 ${normalizeDepth(state.sceneNoteDepth)}]\n${sceneText}`);
            }
            if (directorText) {
                blocks.push(`[本轮导演小纸条 · 仅本轮生效]\n${directorText}`);
            }
            return blocks.join('\n\n');
        };

        flushers.add(flushPending);

        return {
            state,
            load,
            saveSceneNote,
            setGranularity,
            granularityOptions: GRANULARITY_OPTIONS,
            settingsPatch,
            consumeDirectorNote,
            restoreDirectorNote,
            buildInjectBlock,
            clearDirectorNote
        };
    };

    window.RPHubChatNotes = {
        create,
        LIMITS: Object.freeze({
            sceneNote: SCENE_NOTE_MAX,
            directorNote: DIRECTOR_NOTE_MAX,
            depths: Object.freeze(DEPTHS.slice()),
            saveDelay: SCENE_SAVE_DELAY,
            sceneNoteKey: SCENE_NOTE_KEY,
            granularityKey: GRANULARITY_KEY
        })
    };
})();
