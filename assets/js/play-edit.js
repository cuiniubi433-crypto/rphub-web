// Branch-local non-destructive live edit patches, undo/revert history, and two-way Mojan workspace sync.
window.MyRPPlayEdit = (() => {
    const fields = ['worldInfo', 'regexScripts', 'uiTemplates'];
    const idField = kind => (kind === 'worldInfo' ? 'uid' : 'id');
    const cardFields = [
        'name', 'description', 'personality', 'scenario', 'creator_notes',
        'first_mes', 'mes_example', 'alternate_greetings', 'system_prompt',
        'post_history_instructions', 'tags', 'creator', 'character_version'
    ];
    const HISTORY_LIMIT = 20;
    const MOJAN_PROJECTS_DB = 'lh-studio-member-10001-zaojingtai-projects';
    const MOJAN_SNAPSHOTS_DB = 'lh-studio-member-10001-zaojingtai-snapshots-v1';

    const deepClone = (val) => {
        if (val === undefined) return undefined;
        return JSON.parse(JSON.stringify(val));
    };

    const version = (card) => Number(card?.version) || 1;

    function resources(card, kind) {
        const field = idField(kind);
        const rawList = Array.isArray(card?.[kind]) ? card[kind] : [];
        const entries = rawList.filter(entry => entry && entry.scope !== 'global');
        const reserved = new Set(entries.map(entry => String(entry[field])));
        const seen = new Set();
        return entries.map((entry, index) => {
            let id = entry[field];
            if (id == null || id === '' || seen.has(String(id))) {
                id = 'legacy-' + index;
                while (reserved.has(id) || seen.has(id)) id += '-';
            }
            seen.add(String(id));
            return { ...entry, [field]: id };
        });
    }

    function normalizePatch(card, patch) {
        if (!patch || typeof patch !== 'object') return null;
        const next = deepClone(patch);
        next.baseCardVersion = Number(next.baseCardVersion) || version(card);
        next.base = next.base || {};
        next.changes = next.changes || {};
        for (const kind of fields) {
            if (!Array.isArray(next.base[kind])) {
                next.base[kind] = deepClone(resources(card, kind));
            }
            if (!next.changes[kind] || typeof next.changes[kind] !== 'object') {
                next.changes[kind] = { overrides: {}, added: [] };
            }
            if (!next.changes[kind].overrides || typeof next.changes[kind].overrides !== 'object') {
                next.changes[kind].overrides = {};
            }
            if (!Array.isArray(next.changes[kind].added)) {
                next.changes[kind].added = [];
            }
        }
        if (!next.changes.cardFields || typeof next.changes.cardFields !== 'object') {
            next.changes.cardFields = {};
        }
        if (!Array.isArray(next.history)) next.history = [];
        return next;
    }

    function fresh(card) {
        return {
            baseCardVersion: version(card),
            promptCard: {
                name: card?.name || '',
                personality: card?.personality || '',
                mes_example: card?.mes_example || ''
            },
            base: Object.fromEntries(fields.map(kind => [kind, deepClone(resources(card, kind))])),
            changes: {
                ...Object.fromEntries(fields.map(kind => [kind, { overrides: {}, added: [] }])),
                cardFields: {}
            },
            history: [],
            updatedAt: Date.now()
        };
    }

    function rows(card, patch, kind) {
        if (!fields.includes(kind)) return [];
        const norm = normalizePatch(card, patch);
        const base = norm?.base?.[kind] || resources(card, kind);
        const changes = norm?.changes?.[kind];
        const fieldKey = idField(kind);
        return [...base, ...(changes?.added || [])].map((entry, index) => {
            const id = entry[fieldKey];
            const key = '#' + id;
            const override = changes?.overrides?.[key];
            if (kind === 'uiTemplates' && override && typeof override === 'object') {
                // Separate UI template definition from live runtime variableState so editing HTML never rolls back gameplay progress!
                const live = (card && Array.isArray(card.uiTemplates)) ? card.uiTemplates.find(t => String(t?.[fieldKey]) === String(id)) : null;
                const liveState = (live && live.variableState && typeof live.variableState === 'object') ? live.variableState : (entry?.variableState || {});
                const initVars = (override.initialVariableState && typeof override.initialVariableState === 'object') ? override.initialVariableState : {};
                const mergedState = { ...initVars, ...liveState };
                const merged = {
                    ...(live || entry || {}),
                    ...override,
                    variableState: mergedState,
                    changeLog: live?.changeLog ?? entry?.changeLog ?? [],
                    checkpointState: live?.checkpointState ?? entry?.checkpointState ?? null,
                    checkpointTurn: live?.checkpointTurn ?? entry?.checkpointTurn ?? 0,
                    runtimeByCharacter: live?.runtimeByCharacter ?? entry?.runtimeByCharacter ?? {}
                };
                return {
                    id,
                    entry: merged,
                    status: index >= base.length ? '新增' : '已改'
                };
            }
            return {
                id,
                entry: override || entry,
                status: override === null ? '已删除' : (index >= base.length ? '新增' : (override ? '已改' : ''))
            };
        });
    }

    function effectiveFields(card, patch) {
        const norm = normalizePatch(card, patch);
        const values = Object.fromEntries(cardFields.map(key => [key, card?.[key]]));
        return { ...values, ...(norm?.promptCard || {}), ...(norm?.changes?.cardFields || {}) };
    }

    function effective(card, patch, kind) {
        return rows(card, patch, kind).filter(row => row.status !== '已删除').map(row => row.entry);
    }

    function hasAnyChanges(card, patch) {
        const norm = normalizePatch(card, patch);
        if (!norm) return false;
        if (Object.keys(norm.changes.cardFields || {}).length > 0) return true;
        return fields.some(kind => rows(card, norm, kind).some(row => Boolean(row.status)));
    }

    function edit(card, previous, kind, entry, remove = false, meta = null) {
        const patch = normalizePatch(card, previous) || fresh(card);
        const snapshotChanges = deepClone(patch.changes);
        if (kind === 'cardFields') {
            if (!cardFields.includes(entry?.field)) throw new Error('不支持的角色字段：' + entry?.field);
            patch.changes.cardFields = { ...patch.changes.cardFields, [entry.field]: entry.value };
        } else if (fields.includes(kind)) {
            const fieldKey = idField(kind);
            const id = entry?.[fieldKey];
            if (id == null || id === '') throw new Error('条目缺少标识');
            const currentRows = rows(card, patch, kind);
            const existing = currentRows.find(row => String(row.id) === String(id));
            const changes = patch.changes[kind];
            if (!existing) {
                if (remove) throw new Error('找不到要删除的条目');
                changes.added.push(deepClone(entry));
            } else {
                const isAddedRow = changes.added.some(item => String(item?.[fieldKey]) === String(id));
                if (remove && isAddedRow) {
                    changes.added = changes.added.filter(item => String(item?.[fieldKey]) !== String(id));
                    delete changes.overrides['#' + id];
                } else {
                    changes.overrides['#' + id] = remove ? null : deepClone(entry);
                }
            }
        } else {
            throw new Error('未知修改类型：' + kind);
        }
        const entryMeta = meta && typeof meta === 'object' ? { ...meta, at: meta.at || Date.now(), historyId: meta.historyId || ('h_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)) } : { at: Date.now(), historyId: 'h_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6) };
        patch.history = [...patch.history, { changes: snapshotChanges, meta: entryMeta }].slice(-Math.max(60, HISTORY_LIMIT));
        patch.updatedAt = Date.now();
        return patch;
    }

    function popHistoryItem(item) {
        if (!item || typeof item !== 'object') return null;
        return item.changes ? item.changes : item;
    }

    function undo(card, previous) {
        const norm = normalizePatch(card, previous);
        if (!norm || !norm.history.length) return norm;
        const last = norm.history.pop();
        norm.changes = deepClone(popHistoryItem(last)) || fresh(card).changes;
        norm.updatedAt = Date.now();
        if (!norm.history.length && !hasAnyChanges(card, norm)) return null;
        return norm;
    }

    function revertToHistoryIndex(card, previous, historyIndex) {
        const norm = normalizePatch(card, previous);
        if (!norm || historyIndex < 0 || historyIndex >= norm.history.length) return norm;
        const target = norm.history[historyIndex];
        norm.changes = deepClone(popHistoryItem(target)) || fresh(card).changes;
        norm.history = norm.history.slice(0, historyIndex);
        norm.updatedAt = Date.now();
        if (!norm.history.length && !hasAnyChanges(card, norm)) return null;
        return norm;
    }

    function slimVersionSnapshot(card) {
        if (!card || typeof card !== 'object') return card;
        const { versions: _omitVersions, avatar: _omitAvatar, ...snapshot } = card;
        const slim = deepClone(snapshot);
        if (Array.isArray(slim.uiTemplates)) {
            slim.uiTemplates = slim.uiTemplates.map(tpl => {
                if (!tpl || typeof tpl !== 'object') return tpl;
                const { runtimeByCharacter: _rt, changeLog: _cl, checkpointState: _cs, checkpointTurn: _ct, ...rest } = tpl;
                return rest;
            });
        }
        return slim;
    }

    function merge(card, patch) {
        const norm = normalizePatch(card, patch);
        if (!norm) return deepClone(card);
        const existingVersions = Array.isArray(card?.versions) ? card.versions.map(slimVersionSnapshot) : [];
        const snapshot = slimVersionSnapshot(card);
        return {
            ...card,
            ...norm.changes.cardFields,
            ...Object.fromEntries(fields.map(kind => [kind, [
                ...(Array.isArray(card?.[kind]) ? card[kind] : []).filter(e => e && e.scope === 'global'),
                ...effective(card, norm, kind)
            ]])),
            version: version(card) + 1,
            versions: [...existingVersions, { ...snapshot, version: version(card) }].slice(-3)
        };
    }

    function isStale(card, patch) {
        const norm = normalizePatch(card, patch);
        if (!norm) return false;
        return version(card) !== norm.baseCardVersion || fields.some(kind =>
            JSON.stringify(resources(card, kind)) !== JSON.stringify(norm.base[kind]));
    }

    function pattern(script) {
        let regex = script?.regex ?? script?.findRegex ?? '';
        let flags = script?.flags ?? script?.regexFlags ?? 'g';
        const literal = String(regex).match(/^\/([\s\S]*)\/([a-z]*)$/i);
        if (literal) [, regex, flags] = literal;
        return window.RPHubCardUtils.normalizeRegexModifiers(String(regex || ''), String(flags || 'g'));
    }

    function compileRegexCheck(script) {
        const pat = pattern(script);
        try {
            new RegExp(pat.pattern, pat.flags);
            return pat;
        } catch (error) {
            throw new Error('正则「' + (script?.name || '未命名') + '」语法无效：' + error.message);
        }
    }

    function buildCharCardV2ForMojan(card) {
        const utils = window.RPHubCardUtils;
        const wi = Array.isArray(card?.worldInfo) ? card.worldInfo.filter(e => e && e.scope !== 'global') : [];
        const rx = Array.isArray(card?.regexScripts) ? card.regexScripts.filter(s => s && s.scope !== 'global') : [];
        const ui = Array.isArray(card?.uiTemplates) ? card.uiTemplates.filter(t => t && t.scope !== 'global') : [];
        const worldEntries = wi.map((entry, idx) => {
            const exported = utils?.toWorldInfoExportEntry ? utils.toWorldInfoExportEntry(entry) : deepClone(entry);
            exported.uid = entry.uid != null ? entry.uid : idx;
            exported.id = exported.uid;
            return exported;
        });
        const regexEntries = rx.map((script, idx) => {
            const exported = utils?.toRegexExportEntry ? utils.toRegexExportEntry(script) : deepClone(script);
            exported.id = script.id != null ? script.id : ('rx-' + idx);
            return exported;
        });
        const uiEntries = ui.map((tpl) => (utils?.toUiTemplateExportEntry ? utils.toUiTemplateExportEntry(tpl) : deepClone(tpl)));
        return {
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: {
                name: String(card?.name || '未命名角色'),
                description: String(card?.description || ''),
                personality: String(card?.personality || ''),
                scenario: String(card?.scenario || ''),
                first_mes: String(card?.first_mes || ''),
                mes_example: String(card?.mes_example || ''),
                creator_notes: String(card?.creator_notes || ''),
                system_prompt: String(card?.system_prompt || ''),
                post_history_instructions: String(card?.post_history_instructions || ''),
                alternate_greetings: Array.isArray(card?.alternate_greetings) ? deepClone(card.alternate_greetings) : [],
                tags: Array.isArray(card?.tags) ? deepClone(card.tags) : [],
                creator: String(card?.creator || ''),
                character_version: String(card?.character_version || ('v' + version(card))),
                uiTemplates: uiEntries,
                character_book: {
                    name: String(card?.name || '世界书'),
                    entries: worldEntries
                },
                extensions: {
                    regex_scripts: regexEntries,
                    ui_templates: deepClone(uiEntries),
                    rp_hub_ui_templates: deepClone(uiEntries)
                }
            }
        };
    }

    function openMojanDb(dbName, onUpgrade) {
        return new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') return reject(new Error('浏览器不支持本地数据库'));
            const req = indexedDB.open(dbName, 1);
            req.onupgradeneeded = () => onUpgrade?.(req.result);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('打开墨匠数据库失败'));
        });
    }

    async function syncMergedCardToMojanProject(rawCardInput, options = {}) {
        const card = deepClone(rawCardInput);
        if (!card?.uuid) return { synced: false, reason: 'missing-card' };
        const label = String(options.label || '边玩边改定稿同步');
        const createIfMissing = options.createIfMissing !== false;
        const trinity = window.MyRPTrinity;
        const linked = trinity?.find?.({ chatUuid: card.uuid });
        let mojanProjectId = String(linked?.mojanProjectId || '').trim();
        if (!mojanProjectId && !createIfMissing) {
            return { synced: false, reason: 'not-linked' };
        }
        try {
            const v2Card = buildCharCardV2ForMojan(card);
            const pdb = await openMojanDb(MOJAN_PROJECTS_DB, (db) => {
                if (!db.objectStoreNames.contains('projects')) {
                    db.createObjectStore('projects', { keyPath: 'id' });
                }
            });
            const existingProj = mojanProjectId
                ? await new Promise((resolve, reject) => {
                    const tx = pdb.transaction('projects', 'readonly');
                    const r = tx.objectStore('projects').get(mojanProjectId);
                    r.onsuccess = () => resolve(r.result || null);
                    r.onerror = () => reject(r.error);
                })
                : null;

            const nowIso = new Date().toISOString();
            let project = existingProj ? deepClone(existingProj) : null;
            let createdNew = false;

            if (!project) {
                if (!createIfMissing) {
                    pdb.close();
                    return { synced: false, reason: 'project-missing' };
                }
                mojanProjectId = 'proj-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
                project = {
                    id: mojanProjectId,
                    name: (card.name || '未命名角色') + ' · 边玩边改',
                    card: v2Card,
                    history: [{
                        label: '从 MyRP 边玩边改建联同步',
                        at: nowIso,
                        card: deepClone(v2Card)
                    }],
                    updatedAt: nowIso,
                    mode: 'managed',
                    creation: {
                        goal: '与 MyRP 游玩实时联动精修',
                        brief: '自动关联自 MyRP 角色卡「' + (card.name || '未命名') + '」'
                    }
                };
                if (typeof card.avatar === 'string' && card.avatar.startsWith('data:image/')) {
                    const comma = card.avatar.indexOf(',');
                    if (comma > 0) project.coverBase64 = card.avatar.slice(comma + 1);
                }
                createdNew = true;
            } else {
                const prevCard = project.card ? deepClone(project.card) : null;
                const hist = Array.isArray(project.history) ? project.history : [];
                if (prevCard) {
                    hist.push({ label, at: nowIso, card: prevCard });
                    while (hist.length > 12 || JSON.stringify(hist).length > 1500000) hist.shift();
                }
                project.history = hist;
                project.card = v2Card;
                project.updatedAt = nowIso;
            }
            const plainProject = deepClone(project);
            plainProject.storageBytes = new TextEncoder().encode(JSON.stringify(plainProject)).length;

            await new Promise((resolve, reject) => {
                const tx = pdb.transaction('projects', 'readwrite');
                tx.objectStore('projects').put(plainProject);
                tx.oncomplete = resolve;
                tx.onerror = () => reject(tx.error || new Error('写入墨匠工程失败'));
                tx.onabort = () => reject(tx.error || new Error('写入墨匠工程被中止'));
            });
            pdb.close();

            try {
                const sdb = await openMojanDb(MOJAN_SNAPSHOTS_DB, (db) => {
                    if (!db.objectStoreNames.contains('snapshots')) {
                        const store = db.createObjectStore('snapshots', { keyPath: 'id' });
                        store.createIndex('workspaceId', 'workspaceId');
                        store.createIndex('createdAt', 'createdAt');
                    }
                });
                const snapRow = {
                    id: `${mojanProjectId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
                    workspaceId: mojanProjectId,
                    label,
                    name: card.name || '未命名角色',
                    createdAt: Date.now(),
                    worldbookCount: v2Card.data.character_book.entries.length,
                    regexCount: v2Card.data.extensions.regex_scripts.length,
                    card: deepClone(v2Card)
                };
                await new Promise((resolve, reject) => {
                    const tx = sdb.transaction('snapshots', 'readwrite');
                    tx.objectStore('snapshots').put(snapRow);
                    tx.oncomplete = resolve;
                    tx.onerror = () => reject(tx.error);
                });
                sdb.close();
            } catch (_) { }

            if (trinity?.link) {
                trinity.link({ chatUuid: card.uuid, mojanProjectId, title: card.name || project.name });
            }
            try {
                const mojanFrame = document.querySelector('iframe[src*="mojan/studio/index.html"]');
                mojanFrame?.contentWindow?.postMessage({
                    type: 'MYRP_MOJAN_SYNC_PROJECT_FROM_CHAT',
                    mojanProjectId,
                    chatUuid: card.uuid,
                    label
                }, '*');
            } catch (_) { }

            return { synced: true, mojanProjectId, createdNew };
        } catch (err) {
            return { synced: false, error: String(err?.message || err) };
        }
    }

    function computeCardContentSignature(rawCard) {
        const utils = window.RPHubCardUtils;
        const d = rawCard?.data && typeof rawCard.data === 'object' ? rawCard.data : (rawCard || {});
        const rawEntries = Array.isArray(d.character_book?.entries)
            ? d.character_book.entries
            : (d.character_book?.entries && typeof d.character_book.entries === 'object'
                ? Object.values(d.character_book.entries)
                : (Array.isArray(d.worldInfo) ? d.worldInfo : []));
        const rawRegex = Array.isArray(d.extensions?.regex_scripts)
            ? d.extensions.regex_scripts
            : (Array.isArray(d.regexScripts) ? d.regexScripts : (Array.isArray(d.regex_scripts) ? d.regex_scripts : []));
        const rawUi = Array.isArray(d.uiTemplates)
            ? d.uiTemplates
            : (Array.isArray(d.extensions?.rp_hub_ui_templates)
                ? d.extensions.rp_hub_ui_templates
                : (Array.isArray(d.extensions?.ui_templates) ? d.extensions.ui_templates : []));

        const stripCodeFence = (raw) => {
            const text = String(raw || '').trim();
            const m = text.match(/^```(?:html)?\s*([\s\S]*?)\s*```$/i);
            return m ? m[1].trim() : text;
        };

        const canonicalWi = rawEntries
            .filter(e => e && e.scope !== 'global')
            .map(e => {
                const norm = utils?.normalizeWorldInfoEntry
                    ? utils.normalizeWorldInfoEntry({ ...e, scope: 'character' }, { systemNames: window.RPHubConfig?.systemWorldInfoNames || [] })
                    : e;
                if (norm.scope === 'global') return null;
                return {
                    comment: String(norm.comment || norm.name || ''),
                    content: String(norm.content || ''),
                    keys: Array.isArray(norm.keys) ? norm.keys.map(String) : (Array.isArray(norm.key) ? norm.key.map(String) : []),
                    enabled: norm.enabled !== false && !norm.disabled,
                    constant: !!norm.constant,
                    order: Number(norm.order ?? norm.insertion_order ?? 0) || 0,
                    position: String(norm.position || 'at_depth'),
                    depth: Number(norm.depth ?? 4)
                };
            })
            .filter(Boolean);

        const canonicalRx = rawRegex
            .filter(s => s && s.scope !== 'global')
            .map(s => {
                const norm = utils?.normalizeImportedRegexScript
                    ? utils.normalizeImportedRegexScript({ ...s, scope: 'character' }, { fallbackScope: 'character', systemNames: window.RPHubConfig?.systemRegexNames || [] })
                    : s;
                if (norm.scope === 'global') return null;
                const rawPlacement = Array.isArray(norm.placement)
                    ? norm.placement.map(Number).filter(v => v === 1 || v === 2)
                    : [1, 2];
                const markdownOnly = !!norm.markdownOnly;
                const promptOnly = markdownOnly ? false : !!norm.promptOnly;
                return {
                    name: String(norm.name || norm.scriptName || ''),
                    regex: String(norm.regex || norm.findRegex || ''),
                    flags: String(norm.flags || norm.regexFlags || 'g'),
                    replacement: String(norm.replacement ?? norm.replaceString ?? ''),
                    enabled: norm.disabled !== undefined ? !norm.disabled : norm.enabled !== false,
                    markdownOnly,
                    promptOnly,
                    placement: rawPlacement.length ? rawPlacement : [2]
                };
            })
            .filter(Boolean);

        const canonicalUi = rawUi
            .filter(t => t && t.scope !== 'global')
            .map(t => ({
                name: String(t.name || '').trim() || 'UI模板',
                htmlTemplate: stripCodeFence(t.htmlTemplate || t.template || ''),
                placement: ['top', 'bottom'].includes(t.placement) ? t.placement : 'bottom',
                order: Number.isFinite(Number(t.order)) ? Number(t.order) : 100
            }));

        const canonical = {
            name: String(d.name || ''),
            description: String(d.description || ''),
            personality: String(d.personality || ''),
            scenario: String(d.scenario || ''),
            first_mes: String(d.first_mes || ''),
            mes_example: String(d.mes_example || ''),
            creator_notes: String(d.creator_notes || d.creatorcomment || d.creator_comment || ''),
            system_prompt: String(d.system_prompt || ''),
            post_history_instructions: String(d.post_history_instructions || ''),
            alternate_greetings: Array.isArray(d.alternate_greetings) ? d.alternate_greetings.map(String) : [],
            tags: Array.isArray(d.tags) ? d.tags.map(String) : [],
            wi: canonicalWi,
            rx: canonicalRx,
            ui: canonicalUi
        };
        const str = JSON.stringify(canonical);
        let h1 = 0x811c9dc5;
        let h2 = 0x9e3779b9;
        for (let i = 0; i < str.length; i++) {
            const c = str.charCodeAt(i);
            h1 ^= c;
            h1 = Math.imul(h1, 0x01000193);
            h2 ^= (c + i);
            h2 = Math.imul(h2, 0x85ebca6b);
        }
        return `${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}-${str.length}`;
    }

    function extractMojanCounts(card) {
        const d = card?.data || card || {};
        const wiList = Array.isArray(d.character_book?.entries) ? d.character_book.entries
            : (d.character_book?.entries && typeof d.character_book.entries === 'object' ? Object.values(d.character_book.entries) : []);
        const rxList = Array.isArray(d.extensions?.regex_scripts) ? d.extensions.regex_scripts : [];
        const uiList = Array.isArray(d.uiTemplates) ? d.uiTemplates
            : (Array.isArray(d.extensions?.rp_hub_ui_templates) ? d.extensions.rp_hub_ui_templates : (Array.isArray(d.extensions?.ui_templates) ? d.extensions.ui_templates : []));
        return {
            d,
            worldbookCount: wiList.length,
            regexCount: rxList.length,
            uiCount: uiList.length
        };
    }

    async function listMojanProjects() {
        let pdb = null;
        try {
            pdb = await openMojanDb(MOJAN_PROJECTS_DB, (db) => {
                if (!db.objectStoreNames.contains('projects')) {
                    db.createObjectStore('projects', { keyPath: 'id' });
                }
            });
            if (!pdb.objectStoreNames.contains('projects')) {
                return [];
            }
            const rows = await new Promise((resolve, reject) => {
                const items = [];
                const tx = pdb.transaction('projects', 'readonly');
                const store = tx.objectStore('projects');
                const req = store.openCursor();
                req.onsuccess = (ev) => {
                    const cursor = ev.target?.result;
                    if (!cursor) {
                        resolve(items);
                        return;
                    }
                    const proj = cursor.value;
                    if (proj && proj.card) {
                        const counts = extractMojanCounts(proj.card);
                        items.push({
                            mojanProjectId: String(proj.id || ''),
                            name: String(proj.name || counts.d.name || '未命名工程'),
                            cardName: String(counts.d.name || proj.name || '未命名角色'),
                            updatedAt: proj.updatedAt || '',
                            worldbookCount: counts.worldbookCount,
                            regexCount: counts.regexCount,
                            uiCount: counts.uiCount,
                            hasCover: Boolean(typeof proj.coverBase64 === 'string' && proj.coverBase64.trim())
                        });
                    }
                    cursor.continue();
                };
                req.onerror = () => reject(req.error);
                tx.onerror = () => reject(tx.error);
            });
            rows.sort((a, b) => {
                const ta = Date.parse(a.updatedAt || '') || 0;
                const tb = Date.parse(b.updatedAt || '') || 0;
                return tb - ta;
            });
            return rows;
        } catch (_) {
            return [];
        } finally {
            try { pdb?.close?.(); } catch (_) {}
        }
    }

    async function readMojanProjectById(mojanProjectId) {
        const pid = String(mojanProjectId || '').trim();
        if (!pid) return null;
        let pdb = null;
        try {
            pdb = await openMojanDb(MOJAN_PROJECTS_DB, (db) => {
                if (!db.objectStoreNames.contains('projects')) {
                    db.createObjectStore('projects', { keyPath: 'id' });
                }
            });
            if (!pdb.objectStoreNames.contains('projects')) {
                return null;
            }
            const proj = await new Promise((resolve, reject) => {
                const tx = pdb.transaction('projects', 'readonly');
                const r = tx.objectStore('projects').get(pid);
                r.onsuccess = () => resolve(r.result || null);
                r.onerror = () => reject(r.error);
            });
            if (!proj || !proj.card) return null;
            const counts = extractMojanCounts(proj.card);
            return {
                mojanProjectId: pid,
                name: String(proj.name || counts.d.name || '未命名工程'),
                cardName: String(counts.d.name || proj.name || '未命名角色'),
                updatedAt: proj.updatedAt || '',
                card: deepClone(proj.card),
                coverBase64: typeof proj.coverBase64 === 'string' ? proj.coverBase64 : '',
                signature: computeCardContentSignature(proj.card),
                worldbookCount: counts.worldbookCount,
                regexCount: counts.regexCount,
                uiCount: counts.uiCount
            };
        } catch (_) {
            return null;
        } finally {
            try { pdb?.close?.(); } catch (_) {}
        }
    }

    async function readLinkedMojanProject(chatUuid) {
        if (!chatUuid) return null;
        const linked = window.MyRPTrinity?.find?.({ chatUuid });
        const mojanProjectId = String(linked?.mojanProjectId || '').trim();
        if (!mojanProjectId) return null;
        return readMojanProjectById(mojanProjectId);
    }

    function rebasePatchToCard(card, patch) {
        const norm = normalizePatch(card, patch);
        if (!norm) return null;
        return {
            ...norm,
            baseCardVersion: version(card),
            promptCard: {
                name: card?.name || '',
                personality: card?.personality || '',
                mes_example: card?.mes_example || ''
            },
            base: Object.fromEntries(fields.map(kind => [kind, deepClone(resources(card, kind))])),
            updatedAt: Date.now()
        };
    }

    function applyMojanCardToCharacter(existingChar, v2Card, coverBase64 = '', helpers = {}) {
        const card = deepClone(existingChar);
        const utils = window.RPHubCardUtils;
        const imported = utils?.parseImportedCharacterCard ? utils.parseImportedCharacterCard(v2Card) : {};
        const d = v2Card?.data && typeof v2Card.data === 'object' ? v2Card.data : (v2Card || {});
        const { versions = [], avatar: _omitSnapshotAvatar, ...snapshot } = card;
        const normWi = helpers.normalizeWorldInfo || (e => ({ ...e, scope: 'character' }));
        const normRx = helpers.normalizeImportedRegex || helpers.normalizeRegex || (s => ({ ...s, scope: 'character' }));
        const normUi = helpers.normalizeUi || (t => ({ ...t, scope: 'character' }));

        const globalWi = (Array.isArray(card.worldInfo) ? card.worldInfo : []).filter(e => e && e.scope === 'global');
        const globalRx = (Array.isArray(card.regexScripts) ? card.regexScripts : []).filter(s => s && s.scope === 'global');
        const globalUi = (Array.isArray(card.uiTemplates) ? card.uiTemplates : []).filter(t => t && t.scope === 'global');
        const charUiOld = (Array.isArray(card.uiTemplates) ? card.uiTemplates : []).filter(t => t && t.scope !== 'global');

        const nextWi = (Array.isArray(imported.worldInfoEntries) ? imported.worldInfoEntries : [])
            .map(e => normWi({ ...e, scope: 'character' }))
            .filter(e => e.scope !== 'global');
        const nextRx = (Array.isArray(imported.regexScripts) ? imported.regexScripts : [])
            .map(s => normRx(s, 'character'))
            .filter(s => s.scope !== 'global');
        const incomingUiRaw = Array.isArray(imported.uiTemplates) ? imported.uiTemplates : [];
        const nextUi = (typeof helpers.mergeUi === 'function'
            ? helpers.mergeUi(charUiOld, incomingUiRaw)
            : incomingUiRaw.map(t => normUi({ ...t, scope: 'character' })))
            .filter(t => t && t.scope !== 'global');

        const existingName = String(card.name || '').trim();
        const incomingRawName = String(
            (imported.hasExplicitName ? imported.name : '')
            || d.name
            || d.char_name
            || v2Card?.name
            || v2Card?.char_name
            || ''
        ).trim();
        const incomingIsPlaceholderUnknown = incomingRawName.toLowerCase() === 'unknown';
        const existingIsRealName = Boolean(existingName && existingName.toLowerCase() !== 'unknown');
        const resolvedName = (incomingRawName && !(incomingIsPlaceholderUnknown && existingIsRealName))
            ? incomingRawName
            : (existingName || incomingRawName || '未命名角色');

        const nextChar = {
            ...card,
            name: resolvedName,
            description: String(imported.description ?? d.description ?? ''),
            personality: String(imported.personality ?? d.personality ?? ''),
            scenario: String(d.scenario ?? card.scenario ?? ''),
            first_mes: String(imported.first_mes ?? d.first_mes ?? ''),
            mes_example: String(d.mes_example ?? card.mes_example ?? ''),
            creator_notes: String(imported.creator_notes ?? d.creator_notes ?? ''),
            system_prompt: String(d.system_prompt ?? card.system_prompt ?? ''),
            post_history_instructions: String(d.post_history_instructions ?? card.post_history_instructions ?? ''),
            alternate_greetings: Array.isArray(d.alternate_greetings) ? deepClone(d.alternate_greetings) : (card.alternate_greetings || []),
            tags: Array.isArray(d.tags) ? deepClone(d.tags) : (card.tags || []),
            creator: String(d.creator ?? card.creator ?? ''),
            character_version: String(d.character_version ?? card.character_version ?? ''),
            worldInfo: [...globalWi, ...nextWi],
            regexScripts: [...globalRx, ...nextRx],
            uiTemplates: [...globalUi, ...nextUi],
            version: version(card) + 1,
            versions: [...versions, { ...deepClone(snapshot), version: version(card) }].slice(-3)
        };
        if (coverBase64 && typeof coverBase64 === 'string' && (!nextChar.avatar || String(nextChar.avatar).includes('default'))) {
            nextChar.avatar = coverBase64.startsWith('data:') ? coverBase64 : ('data:image/png;base64,' + coverBase64);
        }
        return nextChar;
    }

    return {
        fields,
        idField,
        cardFields,
        version,
        resources,
        normalizePatch,
        effectiveFields,
        effective,
        rows,
        hasAnyChanges,
        isStale,
        edit,
        undo,
        revertToHistoryIndex,
        merge,
        slimVersionSnapshot,
        pattern,
        compileRegexCheck,
        buildCharCardV2ForMojan,
        computeCardContentSignature,
        listMojanProjects,
        readMojanProjectById,
        readLinkedMojanProject,
        rebasePatchToCard,
        applyMojanCardToCharacter,
        syncMergedCardToMojanProject
    };
})();
