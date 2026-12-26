// RP Hub 活世界引擎 · 世界账本存储与回滚层（路线 1 · UMD，纯 JS，零外部依赖）
// 严格遵循共享契约 world-ledger-contract.js。
// 遵循 UMD 风格：浏览器挂载 window.RPHubWorldLedger，Node 测试可直接 require。
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root && typeof root === 'object') root.RPHubWorldLedger = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const getDefaultContract = () => {
        if (typeof window !== 'undefined' && window.RPHubWorldContract) {
            return window.RPHubWorldContract;
        }
        if (typeof globalThis !== 'undefined' && globalThis.RPHubWorldContract) {
            return globalThis.RPHubWorldContract;
        }
        if (typeof require === 'function') {
            try { return require('./world-ledger-contract.js'); } catch (_) { /* 浏览器无 require */ }
        }
        return null;
    };

    const resolveContract = (injected) => {
        const C = injected || getDefaultContract();
        if (!C || typeof C !== 'object' || typeof C.normalizeLedger !== 'function') {
            throw new Error('RPHubWorldLedger requires RPHubWorldContract (world-ledger-contract.js)');
        }
        return C;
    };

    const cloneValue = (C, value) => {
        if (value === null || typeof value !== 'object') return value;
        if (typeof C.deepClone === 'function') return C.deepClone(value);
        try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
    };

    const toIntOrNull = (value) => {
        if (value === null || value === undefined || value === '') return null;
        const num = Number(value);
        return Number.isFinite(num) ? Math.trunc(num) : null;
    };

    const toNonNegInt = (value, fallback = 0) => {
        const num = Number(value);
        if (!Number.isFinite(num)) return fallback;
        return Math.max(0, Math.trunc(num));
    };

    const toStr = (C, value, maxLen = 200) => {
        if (typeof C.str === 'function') return C.str(value, maxLen);
        if (value === null || value === undefined) return '';
        const s = String(value).replace(/\r\n/g, '\n').trim();
        return s.length > maxLen ? s.slice(0, maxLen) : s;
    };

    const getBudget = (C) => Object.assign({
        maxActiveEntities: 8,
        maxArchivedEntities: 32,
        maxActiveThreads: 12,
        maxArchivedThreads: 40,
        maxSpaces: 24,
        maxPendingPercepts: 8,
        maxPerceptHistory: 40,
        maxPerceptChars: 120,
        maxSnapshots: 40,
        maxBgInputTokens: 1500,
        maxBgOutputTokens: 400,
        maxMainInjectTokens: 500,
        maxFactsPerEntity: 12,
        maxBeliefsPerEntity: 8,
        maxWorldFacts: 24,
        maxEventsLog: 40,
        maxCooldownKeys: 64
    }, C.DEFAULT_BUDGET || {});

    const CLOSED_THREAD_STATUSES = new Set(['resolved', 'abandoned', 'expired']);
    const ACTIVE_ENTITY_TIERS = new Set(['near', 'active']);

    // 剥离嵌套 snapshots，避免快照指数膨胀
    const stripSnapshots = (C, ledger) => {
        const cloned = cloneValue(C, ledger);
        if (cloned && typeof cloned === 'object') {
            cloned.snapshots = [];
        }
        return cloned;
    };

    const makeSnapshotEntry = (C, ledger, meta = {}) => {
        const floor = toNonNegInt(meta.floor, toNonNegInt(ledger.clock?.lastUpdatedFloor, 0));
        const turn = toNonNegInt(meta.turn, toNonNegInt(ledger.clock?.lastUpdatedTurn, 0));
        const messageId = toStr(C, meta.messageId || ledger.clock?.lastMessageId || '', 80);
        const now = toNonNegInt(meta.now, Date.now());
        const keyNode = Boolean(meta.keyNode || meta.isKeyNode);
        const storyMinutes = toIntOrNull(ledger.clock?.storyMinutes);
        const state = stripSnapshots(C, ledger);
        const id = toStr(C, meta.id, 64) || `snap_t${turn}_f${floor}_${messageId ? C.stableHash(messageId) : C.stableHash(`${now}|${turn}|${floor}`)}`;
        return {
            id,
            floor,
            turn,
            messageId,
            storyMinutes,
            timestamp: now,
            keyNode,
            hash: typeof C.stableHash === 'function' ? C.stableHash(state) : '',
            state
        };
    };

    // 保留关键节点及最近份，不超过 maxSnapshots
    const pruneSnapshots = (snapshots, maxSnapshots) => {
        const list = Array.isArray(snapshots) ? snapshots.filter(s => s && typeof s === 'object') : [];
        const limit = Math.max(1, toNonNegInt(maxSnapshots, 40));
        if (list.length <= limit) return list;

        const keptIndices = new Set();
        // 先保留首份快照（开局锚点）
        keptIndices.add(0);

        // 保留最近一份以及近期节点
        const recentReserve = Math.min(limit - keptIndices.size, Math.max(1, Math.ceil(limit * 0.6)));
        for (let i = list.length - 1; i >= 0 && keptIndices.size < limit && (list.length - i) <= recentReserve; i--) {
            keptIndices.add(i);
        }
        // 保留 keyNode（优先最近的 keyNode）
        for (let i = list.length - 1; i >= 0 && keptIndices.size < limit; i--) {
            if (list[i].keyNode === true) keptIndices.add(i);
        }
        // 再从新到旧补足
        for (let i = list.length - 1; i >= 0 && keptIndices.size < limit; i--) {
            keptIndices.add(i);
        }
        return list.filter((_, idx) => keptIndices.has(idx));
    };

    const takeSnapshot = (ledger, meta = {}, injectedContract = null) => {
        const C = resolveContract(injectedContract);
        const budget = getBudget(C);
        const base = C.normalizeLedger(ledger || C.createEmptyLedger(''));
        const maxSnapshots = Math.max(1, toNonNegInt(meta.maxSnapshots, budget.maxSnapshots));
        const nextSnapshots = base.snapshots.map(s => {
            const copy = cloneValue(C, s);
            if (copy && copy.state && typeof copy.state === 'object' && 'snapshots' in copy.state) {
                copy.state.snapshots = [];
            }
            return copy;
        });
        const snap = makeSnapshotEntry(C, Object.assign({}, base, { snapshots: [] }), meta);

        // 避免同 turn+floor+messageId 重复堆积，覆盖同节点快照
        const existingIdx = nextSnapshots.findIndex(s =>
            s.turn === snap.turn && s.floor === snap.floor && (s.messageId || '') === (snap.messageId || '')
        );
        if (existingIdx >= 0) {
            snap.keyNode = snap.keyNode || nextSnapshots[existingIdx].keyNode === true;
            nextSnapshots[existingIdx] = snap;
        } else {
            nextSnapshots.push(snap);
        }

        base.snapshots = pruneSnapshots(nextSnapshots, maxSnapshots);
        return base;
    };

    const mergeUniqueStrings = (baseArr, addArr, maxLen, C, itemMaxLen = 64) => {
        const out = [];
        const seen = new Set();
        for (const item of [...(Array.isArray(baseArr) ? baseArr : []), ...(Array.isArray(addArr) ? addArr : [])]) {
            const clean = toStr(C, item, itemMaxLen);
            if (clean && !seen.has(clean)) {
                seen.add(clean);
                out.push(clean);
                if (out.length >= maxLen) break;
            }
        }
        return out;
    };

    const appendFactsUnique = (baseList, additions, meta, maxLen, C) => {
        const out = (Array.isArray(baseList) ? baseList : []).map(x => C.normalizeFactItem(x)).filter(Boolean);
        const seen = new Set(out.map(f => `${f.id}|${f.text}`));
        const seenText = new Set(out.map(f => f.text));
        for (const raw of (Array.isArray(additions) ? additions : [])) {
            // 显式拒绝主观 claim 混入客观事实（防御性拦截）
            if (raw && typeof raw === 'object' && (raw.isClaim === true || raw.kind === 'claim')) continue;
            const item = typeof raw === 'string'
                ? C.normalizeFactItem({ text: raw, source: 'initial', messageId: meta.messageId, turn: meta.turn, at: meta.at })
                : (raw && typeof raw === 'object'
                    ? C.normalizeFactItem(Object.assign({ messageId: meta.messageId, turn: meta.turn, at: meta.at }, raw))
                    : null);
            if (!item) continue;
            const key = `${item.id}|${item.text}`;
            if (seen.has(key) || seenText.has(item.text)) continue;
            seen.add(key);
            seenText.add(item.text);
            out.push(item);
        }
        if (out.length > maxLen) return out.slice(out.length - maxLen);
        return out;
    };

    const appendBeliefsUnique = (baseList, additions, meta, maxLen, C) => {
        const out = (Array.isArray(baseList) ? baseList : []).map(x => C.normalizeBeliefItem(x)).filter(Boolean);
        const seenText = new Set(out.map(b => b.text));
        for (const raw of (Array.isArray(additions) ? additions : [])) {
            const item = typeof raw === 'string'
                ? C.normalizeBeliefItem({ text: raw, basis: 'inferred', confidence: 0.5, messageId: meta.messageId, turn: meta.turn })
                : (raw && typeof raw === 'object'
                    ? C.normalizeBeliefItem(Object.assign({ messageId: meta.messageId, turn: meta.turn }, raw))
                    : null);
            if (!item) continue;
            if (seenText.has(item.text)) {
                const idx = out.findIndex(b => b.text === item.text);
                if (idx >= 0) out[idx] = item;
                continue;
            }
            seenText.add(item.text);
            out.push(item);
        }
        if (out.length > maxLen) return out.slice(out.length - maxLen);
        return out;
    };

    const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

    const mergeSpaceRecord = (existing, patch, id, C) => {
        const base = existing ? cloneValue(C, existing) : C.normalizeSpace(id, { id });
        if (!patch || typeof patch !== 'object') return C.normalizeSpace(id, base);
        const merged = Object.assign({}, base);
        if (hasOwn(patch, 'name')) merged.name = patch.name;
        if (hasOwn(patch, 'parent')) merged.parent = patch.parent;
        if (hasOwn(patch, 'soundInsulation')) merged.soundInsulation = patch.soundInsulation;
        if (hasOwn(patch, 'doorState')) merged.doorState = patch.doorState;
        if (hasOwn(patch, 'curtainClosed')) merged.curtainClosed = patch.curtainClosed;
        if (hasOwn(patch, 'visibility')) merged.visibility = patch.visibility;
        if (hasOwn(patch, 'isPublic')) merged.isPublic = patch.isPublic;
        if (hasOwn(patch, 'exits')) {
            if (Array.isArray(patch.exits)) {
                merged.exits = patch.exits;
            }
        }
        if (hasOwn(patch, 'accessEntityIds')) merged.accessEntityIds = mergeUniqueStrings(base.accessEntityIds, patch.accessEntityIds, 24, C, 64);
        if (hasOwn(patch, 'keyHolders')) merged.keyHolders = mergeUniqueStrings(base.keyHolders, patch.keyHolders, 24, C, 64);
        if (hasOwn(patch, 'addressKnownBy')) merged.addressKnownBy = mergeUniqueStrings(base.addressKnownBy, patch.addressKnownBy, 24, C, 64);
        if (hasOwn(patch, 'tags')) merged.tags = mergeUniqueStrings(base.tags, patch.tags, 12, C, 24);
        return C.normalizeSpace(id, merged);
    };

    const mergeEntityRecord = (existing, patch, id, meta, budget, C) => {
        const base = existing ? cloneValue(C, existing) : C.normalizeEntity(id, { id, sourceTurn: meta.turn, sourceMessageId: meta.messageId });
        if (!patch || typeof patch !== 'object') return C.normalizeEntity(id, base);
        const merged = Object.assign({}, base);
        for (const field of ['name', 'role', 'tier', 'locationId', 'activity', 'goal', 'plan', 'mood', 'health', 'availability', 'nextCheckCondition']) {
            if (hasOwn(patch, field)) merged[field] = patch[field];
        }
        for (const numField of ['deadline', 'nextCheckAt', 'lastActionAt', 'priority']) {
            if (hasOwn(patch, numField)) merged[numField] = patch[numField];
        }
        if (hasOwn(patch, 'needs')) merged.needs = Array.isArray(patch.needs) ? patch.needs : base.needs;
        if (hasOwn(patch, 'channels')) merged.channels = mergeUniqueStrings(base.channels, patch.channels, 8, C, 32);
        if (hasOwn(patch, 'knownContactIds')) merged.knownContactIds = mergeUniqueStrings(base.knownContactIds, patch.knownContactIds, 16, C, 64);
        if (hasOwn(patch, 'knownAddresses')) merged.knownAddresses = mergeUniqueStrings(base.knownAddresses, patch.knownAddresses, 16, C, 64);
        if (hasOwn(patch, 'keyIds')) merged.keyIds = mergeUniqueStrings(base.keyIds, patch.keyIds, 16, C, 64);
        if (hasOwn(patch, 'knownFacts')) {
            merged.knownFacts = appendFactsUnique(base.knownFacts, patch.knownFacts, meta, budget.maxFactsPerEntity, C);
        }
        if (hasOwn(patch, 'beliefs')) {
            merged.beliefs = appendBeliefsUnique(base.beliefs, patch.beliefs, meta, budget.maxBeliefsPerEntity, C);
        }
        if (hasOwn(patch, 'relations') && patch.relations && typeof patch.relations === 'object' && !Array.isArray(patch.relations)) {
            merged.relations = Object.assign({}, base.relations || {}, patch.relations);
        }
        if (hasOwn(patch, 'sourceTurn')) merged.sourceTurn = patch.sourceTurn;
        else if (!existing) merged.sourceTurn = meta.turn;
        if (hasOwn(patch, 'sourceMessageId')) merged.sourceMessageId = patch.sourceMessageId;
        else if (!existing) merged.sourceMessageId = meta.messageId;
        return C.normalizeEntity(id, merged);
    };

    const mergeClockDelta = (currentClock, patch, meta, C) => {
        const next = Object.assign({}, currentClock);
        if (patch && typeof patch === 'object') {
            if (hasOwn(patch, 'calendarMode')) next.calendarMode = C.oneOf(patch.calendarMode, C.CALENDAR_MODES, next.calendarMode);
            if (hasOwn(patch, 'granularity')) next.granularity = C.oneOf(patch.granularity, C.TIME_GRANULARITIES, next.granularity);
            // 仅在明确给出数字时更新 storyMinutes，保留 null 以维持模糊时间语义
            if (hasOwn(patch, 'storyMinutes')) {
                if (patch.storyMinutes === null || patch.storyMinutes === '') {
                    // 显式置空时允许回退为模糊时间，但不强造 0
                    next.storyMinutes = null;
                } else {
                    const num = Number(patch.storyMinutes);
                    if (Number.isFinite(num)) {
                        const target = Math.max(0, Math.trunc(num));
                        // 防止非显式时间回退
                        if (next.storyMinutes === null || target >= next.storyMinutes || patch.allowRewind === true) {
                            next.storyMinutes = target;
                        }
                    }
                }
            }
            if (hasOwn(patch, 'label')) next.label = toStr(C, patch.label, 80);
            if (hasOwn(patch, 'dayIndex')) next.dayIndex = toNonNegInt(patch.dayIndex, next.dayIndex);
            if (hasOwn(patch, 'partOfDay')) next.partOfDay = C.oneOf(patch.partOfDay, C.PART_OF_DAY, next.partOfDay);
            if (hasOwn(patch, 'weekday')) {
                next.weekday = patch.weekday === null ? null : C.clampInt(patch.weekday, 0, 6, next.weekday);
            }
            if (hasOwn(patch, 'calendarName')) next.calendarName = toStr(C, patch.calendarName, 40);
        }
        next.lastUpdatedTurn = toNonNegInt(meta.turn, next.lastUpdatedTurn);
        next.lastUpdatedFloor = toNonNegInt(meta.floor, next.lastUpdatedFloor);
        if (meta.messageId) next.lastMessageId = toStr(C, meta.messageId, 80);
        return C.createEmptyClock(next);
    };

    const mergePlayerDelta = (currentPlayer, patch, claims, meta, budget, C) => {
        const base = cloneValue(C, currentPlayer);
        if (patch && typeof patch === 'object') {
            for (const field of ['locationId', 'activity', 'status']) {
                if (hasOwn(patch, field)) base[field] = patch[field];
            }
            for (const boolField of ['sleeping', 'attentionFocused']) {
                if (hasOwn(patch, boolField)) base[boolField] = patch[boolField] === true;
            }
            if (patch.devices && typeof patch.devices === 'object') {
                if (patch.devices.phone && typeof patch.devices.phone === 'object') {
                    base.devices.phone = Object.assign({}, base.devices.phone, patch.devices.phone);
                }
                if (patch.devices.headphones && typeof patch.devices.headphones === 'object') {
                    base.devices.headphones = Object.assign({}, base.devices.headphones, patch.devices.headphones);
                }
            }
            if (hasOwn(patch, 'channels')) base.channels = mergeUniqueStrings(base.channels, patch.channels, 12, C, 40);
            if (hasOwn(patch, 'addressKnownBy')) base.addressKnownBy = mergeUniqueStrings(base.addressKnownBy, patch.addressKnownBy, 32, C, 64);
            if (hasOwn(patch, 'keyIds')) base.keyIds = mergeUniqueStrings(base.keyIds, patch.keyIds, 24, C, 64);
            if (hasOwn(patch, 'knownFacts')) {
                base.knownFacts = appendFactsUnique(base.knownFacts, patch.knownFacts, meta, budget.maxWorldFacts, C);
            }
            if (hasOwn(patch, 'believedClaims')) {
                base.believedClaims = appendBeliefsUnique(base.believedClaims, patch.believedClaims, meta, 12, C);
            }
        }
        // 主观判断 claims 只能进入 player.believedClaims，严禁写入客观 worldFacts
        if (Array.isArray(claims) && claims.length > 0) {
            base.believedClaims = appendBeliefsUnique(base.believedClaims, claims, meta, 12, C);
        }
        return C.normalizePlayer(base);
    };

    const coerceEntryArray = (input, idKey = 'id') => {
        if (!input) return [];
        if (Array.isArray(input)) return input.filter(x => x && typeof x === 'object');
        if (typeof input === 'object') {
            return Object.entries(input).map(([k, v]) => {
                if (!v || typeof v !== 'object') return null;
                return Object.assign({ [idKey]: k }, v);
            }).filter(Boolean);
        }
        return [];
    };

    const pruneCooldowns = (cooldowns, maxKeys, currentStoryMinutes, nowMs) => {
        const entries = Object.entries(cooldowns || {}).filter(([k, v]) => k && Number.isFinite(Number(v)));
        if (entries.length <= maxKeys) return Object.fromEntries(entries.map(([k, v]) => [k, Math.trunc(Number(v))]));
        // 优先剔除已过期冷却键，再按数值最小（最早结束）裁剪
        const filtered = entries.map(([k, v]) => [k, Math.trunc(Number(v))]);
        const ref = Number.isFinite(currentStoryMinutes) ? currentStoryMinutes : nowMs;
        filtered.sort((a, b) => {
            const aExpired = a[1] <= ref ? 0 : 1;
            const bExpired = b[1] <= ref ? 0 : 1;
            if (aExpired !== bExpired) return aExpired - bExpired;
            return a[1] - b[1];
        });
        return Object.fromEntries(filtered.slice(filtered.length - maxKeys));
    };

    // 预算分层归档：实体超过 maxActiveEntities 时，将低优先级活跃实体降级到 far（不丢弃）
    const archiveEntitiesByBudget = (entities, playerLocationId, budget, C) => {
        const map = {};
        for (const [k, v] of Object.entries(entities || {})) {
            if (v && typeof v === 'object') map[k] = C.normalizeEntity(k, v);
        }
        const activeList = Object.values(map).filter(e => ACTIVE_ENTITY_TIERS.has(e.tier));
        if (activeList.length > budget.maxActiveEntities) {
            // 降级顺序：同处玩家位置优先保留，再按 priority 降序、near 优先 active、lastActionAt 较新优先
            const ranked = activeList.slice().sort((a, b) => {
                const aSameLoc = playerLocationId && a.locationId === playerLocationId ? 1 : 0;
                const bSameLoc = playerLocationId && b.locationId === playerLocationId ? 1 : 0;
                if (aSameLoc !== bSameLoc) return bSameLoc - aSameLoc;
                if (a.priority !== b.priority) return b.priority - a.priority;
                const aNear = a.tier === 'near' ? 1 : 0;
                const bNear = b.tier === 'near' ? 1 : 0;
                if (aNear !== bNear) return bNear - aNear;
                const aLast = Number.isFinite(a.lastActionAt) ? a.lastActionAt : -1;
                const bLast = Number.isFinite(b.lastActionAt) ? b.lastActionAt : -1;
                if (aLast !== bLast) return bLast - aLast;
                return b.sourceTurn - a.sourceTurn;
            });
            for (let i = budget.maxActiveEntities; i < ranked.length; i++) {
                const id = ranked[i].id;
                map[id] = Object.assign({}, map[id], { tier: 'far' });
            }
        }
        // 总归档数超出 maxArchivedEntities 时，仅优先清理 background 临时实体，保护重要远场实体
        const archivedList = Object.values(map).filter(e => !ACTIVE_ENTITY_TIERS.has(e.tier));
        if (archivedList.length > budget.maxArchivedEntities) {
            const dropOrder = archivedList.slice().sort((a, b) => {
                const aBg = a.tier === 'background' ? 0 : 1;
                const bBg = b.tier === 'background' ? 0 : 1;
                if (aBg !== bBg) return aBg - bBg;
                if (a.priority !== b.priority) return a.priority - b.priority;
                const aLast = Number.isFinite(a.lastActionAt) ? a.lastActionAt : -1;
                const bLast = Number.isFinite(b.lastActionAt) ? b.lastActionAt : -1;
                return aLast - bLast;
            });
            let excess = archivedList.length - budget.maxArchivedEntities;
            for (const item of dropOrder) {
                if (excess <= 0) break;
                if (item.tier === 'background' || item.priority <= 2) {
                    delete map[item.id];
                    excess -= 1;
                }
            }
        }
        return map;
    };

    // 预算分层归档：active 事务超 maxActiveThreads 时，优先裁剪已结束项，不静默删除未决高重要度项
    const archiveThreadsByBudget = (threads, budget, C) => {
        const map = {};
        for (const [k, v] of Object.entries(threads || {})) {
            if (v && typeof v === 'object') map[k] = C.normalizeThread(k, v);
        }
        const maxActive = budget.maxActiveThreads;
        const maxArchived = budget.maxArchivedThreads;
        const maxTotal = maxActive + maxArchived;

        const isClosed = (t) => CLOSED_THREAD_STATUSES.has(t.status);
        let activeList = Object.values(map).filter(t => !isClosed(t));
        let closedList = Object.values(map).filter(t => isClosed(t));

        // 优先从总池清理最早结束、低重要度的已结束事务，防止 normalizeLedger 阶段按插入顺序误截断未决重要事务
        const pruneClosed = (targetTotal) => {
            if (Object.keys(map).length <= targetTotal) return;
            const orderedClosed = Object.values(map).filter(t => isClosed(t)).sort((a, b) => {
                if (a.importance !== b.importance) return a.importance - b.importance;
                const aLast = Number.isFinite(a.lastActionAt) ? a.lastActionAt : -1;
                const bLast = Number.isFinite(b.lastActionAt) ? b.lastActionAt : -1;
                if (aLast !== bLast) return aLast - bLast;
                return a.sourceTurn - b.sourceTurn;
            });
            for (const item of orderedClosed) {
                if (Object.keys(map).length <= targetTotal) break;
                delete map[item.id];
            }
        };

        // 如果总对象超限，先清理已结束项
        pruneClosed(maxTotal);

        // 如果仅已结束项就超 maxArchived，裁剪最早、低重要度的已结束项
        closedList = Object.values(map).filter(t => isClosed(t));
        if (closedList.length > maxArchived) {
            closedList.sort((a, b) => {
                if (a.importance !== b.importance) return a.importance - b.importance;
                const aLast = Number.isFinite(a.lastActionAt) ? a.lastActionAt : -1;
                const bLast = Number.isFinite(b.lastActionAt) ? b.lastActionAt : -1;
                if (aLast !== bLast) return aLast - bLast;
                return a.sourceTurn - b.sourceTurn;
            });
            let excessClosed = closedList.length - maxArchived;
            for (const item of closedList) {
                if (excessClosed <= 0) break;
                delete map[item.id];
                excessClosed -= 1;
            }
        }

        // 若活跃未决事务本身超出 maxActive，不静默删除未决高重要度项（importance >= 4）
        // 仅将低重要度（importance <= 3）中超出部分且已无紧迫截止时间的项降级标记为 expired 归档；高重要度未决项始终保留
        activeList = Object.values(map).filter(t => !isClosed(t));
        if (activeList.length > maxActive) {
            const excessActive = activeList.length - maxActive;
            const lowPriority = activeList
                .filter(t => t.importance < 4)
                .sort((a, b) => {
                    if (a.importance !== b.importance) return a.importance - b.importance;
                    const aLast = Number.isFinite(a.lastActionAt) ? a.lastActionAt : -1;
                    const bLast = Number.isFinite(b.lastActionAt) ? b.lastActionAt : -1;
                    if (aLast !== bLast) return aLast - bLast;
                    return a.sourceTurn - b.sourceTurn;
                });
            // 只在归档池还有容量或能安全替换旧已结束项时归档低重要度项，避免静默丢失
            let moved = 0;
            for (const item of lowPriority) {
                if (moved >= excessActive) break;
                map[item.id] = Object.assign({}, map[item.id], {
                    status: 'expired',
                    stage: 'settled',
                    resolvedReason: map[item.id].resolvedReason || 'archived_by_budget'
                });
                moved += 1;
            }
            // 重新整理已结束池，绝不删除未决高重要度项
            pruneClosed(maxTotal);
        }

        return map;
    };

    const isOnCooldown = (cooldowns, key, currentStoryMinutes, nowMs) => {
        if (!key || !cooldowns || !hasOwn(cooldowns, key)) return false;
        const until = Number(cooldowns[key]);
        if (!Number.isFinite(until)) return false;
        // 约定：若冷却时间戳大于 1e11 视为墙钟 ms，否则视为 storyMinutes；故事时间为 null 时仅比较墙钟冷却
        if (until > 1e11) {
            return nowMs < until;
        }
        if (Number.isFinite(currentStoryMinutes)) {
            return currentStoryMinutes < until;
        }
        // 模糊时间下：若冷却值是 turn/storyMinutes 且未提供精确故事分钟，保守按未过期处理（除非 <= 0）
        return until > 0;
    };

    const applyDeltas = (ledger, deltas = {}, meta = {}, injectedContract = null) => {
        const C = resolveContract(injectedContract);
        const budget = getBudget(C);
        const base = C.normalizeLedger(ledger || C.createEmptyLedger(''));
        const d = deltas && typeof deltas === 'object' ? deltas : {};
        const m = meta && typeof meta === 'object' ? meta : {};
        const turn = toNonNegInt(m.turn, base.clock.lastUpdatedTurn);
        const floor = toNonNegInt(m.floor, base.clock.lastUpdatedFloor);
        const messageId = toStr(C, m.messageId || '', 80);
        const now = toNonNegInt(m.now, Date.now());
        const storyAt = toIntOrNull(base.clock.storyMinutes);
        const applyMeta = { turn, floor, messageId, now, at: storyAt };

        // 1. 时钟（先更新以供后续事件/感知使用当前 storyMinutes；若原为模糊时间且 delta 未提供 storyMinutes，继续保持 null）
        const nextClock = mergeClockDelta(base.clock, d.clock, applyMeta, C);
        applyMeta.at = toIntOrNull(nextClock.storyMinutes);

        // 2. 玩家状态与主观判断 claims（严禁将 claims 写入客观 worldFacts）
        const nextPlayer = mergePlayerDelta(base.player, d.player, d.claims, applyMeta, budget, C);

        // 3. 空间更新
        const nextSpaces = cloneValue(C, base.spaces);
        for (const patch of coerceEntryArray(d.spaceUpdates, 'id')) {
            const id = toStr(C, patch.id, 64);
            if (!id) continue;
            nextSpaces[id] = mergeSpaceRecord(nextSpaces[id], patch, id, C);
        }

        // 4. 实体更新
        const nextEntities = cloneValue(C, base.entities);
        for (const patch of coerceEntryArray(d.entityUpdates, 'id')) {
            const id = toStr(C, patch.id, 64);
            if (!id) continue;
            nextEntities[id] = mergeEntityRecord(nextEntities[id], patch, id, applyMeta, budget, C);
        }

        // 5. nextChecks（写回实体 nextCheckAt / nextCheckCondition）
        for (const check of (Array.isArray(d.nextChecks) ? d.nextChecks : [])) {
            if (!check || typeof check !== 'object') continue;
            const entityId = toStr(C, check.entityId, 64);
            if (!entityId) continue;
            const target = nextEntities[entityId] || C.normalizeEntity(entityId, { id: entityId, sourceTurn: turn, sourceMessageId: messageId });
            if (hasOwn(check, 'nextCheckAt')) {
                target.nextCheckAt = toIntOrNull(check.nextCheckAt);
            }
            if (hasOwn(check, 'condition')) {
                target.nextCheckCondition = toStr(C, check.condition, 120);
            } else if (hasOwn(check, 'nextCheckCondition')) {
                target.nextCheckCondition = toStr(C, check.nextCheckCondition, 120);
            }
            nextEntities[entityId] = C.normalizeEntity(entityId, target);
        }

        // 6. 新事务与关闭事务
        const nextThreads = cloneValue(C, base.threads);
        for (const rawThread of coerceEntryArray(d.newThreads, 'id')) {
            const title = toStr(C, rawThread.title || rawThread.goal, 80);
            const id = toStr(C, rawThread.id, 64) || C.makeId('thr', title || 'item');
            if (!id) continue;
            const existing = nextThreads[id];
            const merged = Object.assign({}, existing || {}, rawThread, { id });
            if (!existing) {
                if (!hasOwn(rawThread, 'sourceTurn')) merged.sourceTurn = turn;
                if (!hasOwn(rawThread, 'sourceMessageId')) merged.sourceMessageId = messageId;
            }
            nextThreads[id] = C.normalizeThread(id, merged);
        }
        for (const closed of (Array.isArray(d.closedThreads) ? d.closedThreads : [])) {
            const obj = typeof closed === 'string'
                ? { id: closed, status: 'resolved', reason: '' }
                : (closed && typeof closed === 'object' ? closed : null);
            if (!obj) continue;
            const id = toStr(C, obj.id, 64);
            if (!id || !nextThreads[id]) continue;
            const status = C.oneOf(obj.status, C.THREAD_STATUSES, 'resolved');
            nextThreads[id] = C.normalizeThread(id, Object.assign({}, nextThreads[id], {
                status,
                stage: CLOSED_THREAD_STATUSES.has(status) ? 'settled' : nextThreads[id].stage,
                resolvedReason: toStr(C, obj.reason || obj.resolvedReason || nextThreads[id].resolvedReason, 120),
                lastActionAt: applyMeta.at !== null ? applyMeta.at : nextThreads[id].lastActionAt
            }));
        }

        // 7. 客观世界事实（仅接受 d.facts；d.claims 已在前文隔离写入 player.believedClaims）
        const nextWorldFacts = appendFactsUnique(base.worldFacts, d.facts, applyMeta, budget.maxWorldFacts, C);

        // 8. 世界事件日志
        const nextEventsLog = base.eventsLog.slice();
        const existingEventIds = new Set(nextEventsLog.map(e => e.id));
        for (const rawEv of (Array.isArray(d.worldEvents) ? d.worldEvents : [])) {
            if (!rawEv || typeof rawEv !== 'object') continue;
            const text = toStr(C, rawEv.text, 160);
            if (!text) continue;
            const at = hasOwn(rawEv, 'at') ? toIntOrNull(rawEv.at) : applyMeta.at;
            const id = toStr(C, rawEv.id, 64) || C.makeId('ev', C.stableHash(`${at ?? ''}|${text}`));
            if (existingEventIds.has(id)) continue;
            existingEventIds.add(id);
            nextEventsLog.push({
                id,
                at,
                text,
                origin: C.oneOf(rawEv.origin, C.NEED_SOURCES, 'daily'),
                participants: C.safeArray(rawEv.participants, 6).map(x => toStr(C, x, 64)).filter(Boolean),
                visibility: toStr(C, rawEv.visibility, 24) || 'hidden',
                sourceTurn: hasOwn(rawEv, 'sourceTurn') ? toNonNegInt(rawEv.sourceTurn, turn) : turn,
                sourceMessageId: hasOwn(rawEv, 'sourceMessageId') ? toStr(C, rawEv.sourceMessageId, 80) : messageId
            });
        }
        const trimmedEventsLog = nextEventsLog.length > budget.maxEventsLog
            ? nextEventsLog.slice(nextEventsLog.length - budget.maxEventsLog)
            : nextEventsLog;

        // 9. 冷却表与感知（去重 + 冷却）
        const nextCooldowns = Object.assign({}, base.cooldowns);
        if (d.cooldowns && typeof d.cooldowns === 'object' && !Array.isArray(d.cooldowns)) {
            for (const [k, v] of Object.entries(d.cooldowns)) {
                const key = toStr(C, k, 80);
                const val = toIntOrNull(v);
                if (key && val !== null) nextCooldowns[key] = val;
            }
        }

        const nextDeliveredKeys = base.deliveredKeys.slice();
        const deliveredSet = new Set(nextDeliveredKeys);
        const nextPercepts = base.percepts.slice();
        const existingDedupe = new Set(nextPercepts.map(p => p.dedupeKey));
        const existingPerceptIds = new Set(nextPercepts.map(p => p.id));

        for (const rawP of (Array.isArray(d.percepts) ? d.percepts : [])) {
            if (!rawP || typeof rawP !== 'object') continue;
            const prepared = Object.assign({
                at: applyMeta.at,
                sourceTurn: turn,
                sourceMessageId: messageId
            }, rawP);
            const norm = C.normalizePercept(prepared);
            if (!norm) continue;

            // 去重：已投递或已在历史队列中
            if (deliveredSet.has(norm.dedupeKey) || existingDedupe.has(norm.dedupeKey) || existingPerceptIds.has(norm.id)) {
                continue;
            }

            // 冷却：支持显式 cooldownKey 或按 dedupeKey 检查
            const cdKey = toStr(C, rawP.cooldownKey || norm.dedupeKey, 80);
            if (isOnCooldown(nextCooldowns, cdKey, applyMeta.at, now)) {
                continue;
            }

            existingDedupe.add(norm.dedupeKey);
            existingPerceptIds.add(norm.id);
            nextPercepts.push(norm);

            // 若感知自带冷却时长（cooldownMinutes / cooldownMs），写入冷却表
            const cdMinutes = toIntOrNull(rawP.cooldownMinutes);
            if (cdMinutes !== null && cdMinutes > 0 && applyMeta.at !== null) {
                nextCooldowns[cdKey] = applyMeta.at + cdMinutes;
            } else {
                const cdMs = toIntOrNull(rawP.cooldownMs);
                if (cdMs !== null && cdMs > 0) {
                    nextCooldowns[cdKey] = now + cdMs;
                } else if (hasOwn(rawP, 'cooldownUntil')) {
                    const cdUntil = toIntOrNull(rawP.cooldownUntil);
                    if (cdUntil !== null) nextCooldowns[cdKey] = cdUntil;
                }
            }
        }

        const trimmedPercepts = nextPercepts.length > budget.maxPerceptHistory
            ? nextPercepts.slice(nextPercepts.length - budget.maxPerceptHistory)
            : nextPercepts;

        // 10. 分层预算归档
        const archivedEntities = archiveEntitiesByBudget(nextEntities, nextPlayer.locationId, budget, C);
        const archivedThreads = archiveThreadsByBudget(nextThreads, budget, C);
        const prunedCooldowns = pruneCooldowns(nextCooldowns, budget.maxCooldownKeys, applyMeta.at, now);

        const nextLedger = {
            version: C.CONTRACT_VERSION,
            scopeId: base.scopeId,
            clock: nextClock,
            player: nextPlayer,
            spaces: nextSpaces,
            entities: archivedEntities,
            threads: archivedThreads,
            worldFacts: nextWorldFacts,
            eventsLog: trimmedEventsLog,
            percepts: trimmedPercepts,
            deliveredKeys: nextDeliveredKeys.slice(-128),
            cooldowns: prunedCooldowns,
            snapshots: base.snapshots.slice(),
            stats: cloneValue(C, base.stats)
        };

        // 保持契约规范字段，同时保留归档后的实体与事务集合
        return Object.assign(C.normalizeLedger(Object.assign({}, nextLedger, {
            threads: {},
            entities: {}
        }), base.scopeId), {
            entities: archivedEntities,
            threads: archivedThreads,
            spaces: C.normalizeLedger({ spaces: nextSpaces }).spaces
        });
    };

    const markPerceptsDelivered = (ledger, perceptIds, meta = {}, injectedContract = null) => {
        const C = resolveContract(injectedContract);
        const base = C.normalizeLedger(ledger || C.createEmptyLedger(''));
        const ids = new Set((Array.isArray(perceptIds) ? perceptIds : [perceptIds]).map(x => toStr(C, x, 64)).filter(Boolean));
        if (!ids.size) return base;
        const turn = toNonNegInt(meta.turn, base.clock.lastUpdatedTurn);
        const floor = toNonNegInt(meta.floor, base.clock.lastUpdatedFloor);
        const deliveredKeys = base.deliveredKeys.slice();
        const deliveredSet = new Set(deliveredKeys);

        const nextPercepts = base.percepts.map(p => {
            if (!ids.has(p.id)) return p;
            if (p.dedupeKey && !deliveredSet.has(p.dedupeKey)) {
                deliveredSet.add(p.dedupeKey);
                deliveredKeys.push(p.dedupeKey);
            }
            return Object.assign({}, p, {
                delivered: true,
                deliveredTurn: turn,
                deliveredFloor: floor
            });
        });

        base.percepts = nextPercepts;
        base.deliveredKeys = deliveredKeys.slice(-128);
        return base;
    };

    const shouldRemoveByBoundary = (itemTurn, itemMsgId, opts) => {
        if (!opts) return false;
        if (opts.targetMsgIds && itemMsgId && opts.targetMsgIds.has(itemMsgId)) return true;
        if (opts.beforeTurn !== null && itemTurn >= opts.beforeTurn) return true;
        if (opts.afterTurn !== null && itemTurn > opts.afterTurn) return true;
        return false;
    };

    const filterFactsByBoundary = (facts, opts) => {
        return (Array.isArray(facts) ? facts : []).filter(f => !shouldRemoveByBoundary(toNonNegInt(f.turn, 0), f.messageId || '', opts));
    };

    const filterBeliefsByBoundary = (beliefs, opts) => {
        return (Array.isArray(beliefs) ? beliefs : []).filter(b => !shouldRemoveByBoundary(toNonNegInt(b.turn, 0), b.messageId || '', opts));
    };

    const matchesSnapshotBefore = (snap, criteria) => {
        if (!snap || typeof snap !== 'object') return false;
        if (criteria.targetMsgId && snap.messageId === criteria.targetMsgId) {
            return false; // 要删掉该消息，需要它之前的快照
        }
        if (criteria.beforeTurn !== null && snap.turn >= criteria.beforeTurn) return false;
        if (criteria.beforeFloor !== null && snap.floor >= criteria.beforeFloor) return false;
        if (criteria.afterTurn !== null && snap.turn > criteria.afterTurn) return false;
        if (criteria.afterFloor !== null && snap.floor > criteria.afterFloor) return false;
        return true;
    };

    const rollbackTo = (ledger, target = {}, injectedContract = null) => {
        const C = resolveContract(injectedContract);
        const base = C.normalizeLedger(ledger || C.createEmptyLedger(''));
        const t = target && typeof target === 'object' ? target : {};

        const beforeTurn = hasOwn(t, 'beforeTurn') ? toIntOrNull(t.beforeTurn) : null;
        const beforeFloor = hasOwn(t, 'beforeFloor') ? toIntOrNull(t.beforeFloor) : null;
        const exactTurn = hasOwn(t, 'turn') ? toIntOrNull(t.turn) : null;
        const exactFloor = hasOwn(t, 'floor') ? toIntOrNull(t.floor) : null;
        const targetMsgId = toStr(C, t.messageId || '', 80);

        // 若传入 messageId 且命中快照，回滚到该消息快照之前的一份快照。
        // 若该消息是快照集合后的最新内容（无同 messageId 快照），则结合 beforeTurn/beforeFloor/turn/floor 或按 sourceMessageId 回滚。
        const criteria = {
            beforeTurn: beforeTurn !== null ? beforeTurn : null,
            beforeFloor: beforeFloor !== null ? beforeFloor : null,
            afterTurn: (beforeTurn === null && exactTurn !== null) ? exactTurn : null,
            afterFloor: (beforeFloor === null && exactFloor !== null) ? exactFloor : null,
            targetMsgId: targetMsgId || ''
        };

        const snaps = base.snapshots.filter(s => s && typeof s === 'object' && s.state && typeof s.state === 'object');
        let chosenIndex = -1;

        if (criteria.targetMsgId) {
            const msgSnapIdx = snaps.findIndex(s => s.messageId === criteria.targetMsgId);
            if (msgSnapIdx > 0) {
                chosenIndex = msgSnapIdx - 1;
            } else if (msgSnapIdx === 0) {
                // 目标是第一份快照：无更早快照，进入按来源剔除路径
                chosenIndex = -1;
            } else {
                // 未命中同 messageId 快照：若调用方同时给了 before/after 条件，则按条件挑最新符合快照
                const hasBound = criteria.beforeTurn !== null || criteria.beforeFloor !== null || criteria.afterTurn !== null || criteria.afterFloor !== null;
                if (hasBound) {
                    for (let i = snaps.length - 1; i >= 0; i--) {
                        if (matchesSnapshotBefore(snaps[i], criteria)) {
                            chosenIndex = i;
                            break;
                        }
                    }
                }
            }
        } else {
            for (let i = snaps.length - 1; i >= 0; i--) {
                if (matchesSnapshotBefore(snaps[i], criteria)) {
                    chosenIndex = i;
                    break;
                }
            }
        }

        if (chosenIndex >= 0) {
            const chosen = snaps[chosenIndex];
            const restored = C.normalizeLedger(cloneValue(C, chosen.state), base.scopeId);
            // 仅保留chosen及之前的快照，剔除未来快照；确保内嵌快照不携带 snapshots
            restored.snapshots = snaps.slice(0, chosenIndex + 1).map(s => {
                const copy = cloneValue(C, s);
                if (copy && copy.state && typeof copy.state === 'object') copy.state.snapshots = [];
                return copy;
            });
            restored.scopeId = base.scopeId;
            return restored;
        }

        // 无可用快照：按 sourceTurn / sourceMessageId 精准剔除后续新增数据
        const targetMsgIds = new Set();
        if (criteria.targetMsgId) targetMsgIds.add(criteria.targetMsgId);
        const removeOpts = {
            targetMsgIds,
            beforeTurn: criteria.beforeTurn,
            afterTurn: criteria.afterTurn
        };

        const nextWorldFacts = filterFactsByBoundary(base.worldFacts, removeOpts);
        const nextPlayer = cloneValue(C, base.player);
        nextPlayer.knownFacts = filterFactsByBoundary(nextPlayer.knownFacts, removeOpts);
        nextPlayer.believedClaims = filterBeliefsByBoundary(nextPlayer.believedClaims, removeOpts);

        const nextEntities = {};
        for (const [id, entity] of Object.entries(base.entities)) {
            if (shouldRemoveByBoundary(toNonNegInt(entity.sourceTurn, 0), entity.sourceMessageId || '', removeOpts)) {
                continue;
            }
            const copy = cloneValue(C, entity);
            copy.knownFacts = filterFactsByBoundary(copy.knownFacts, removeOpts);
            copy.beliefs = filterBeliefsByBoundary(copy.beliefs, removeOpts);
            nextEntities[id] = copy;
        }

        const nextThreads = {};
        for (const [id, thread] of Object.entries(base.threads)) {
            if (shouldRemoveByBoundary(toNonNegInt(thread.sourceTurn, 0), thread.sourceMessageId || '', removeOpts)) {
                continue;
            }
            nextThreads[id] = cloneValue(C, thread);
        }

        const nextEventsLog = base.eventsLog.filter(ev =>
            !shouldRemoveByBoundary(toNonNegInt(ev.sourceTurn, 0), ev.sourceMessageId || '', removeOpts)
        );

        const nextPercepts = base.percepts.filter(p =>
            !shouldRemoveByBoundary(toNonNegInt(p.sourceTurn, 0), p.sourceMessageId || '', removeOpts)
        );

        // 移除未来被剔除感知的 deliveredKey，避免后续重新生成被误去重
        const removedDedupeKeys = new Set(
            base.percepts
                .filter(p => shouldRemoveByBoundary(toNonNegInt(p.sourceTurn, 0), p.sourceMessageId || '', removeOpts))
                .map(p => p.dedupeKey)
                .filter(Boolean)
        );
        const nextDeliveredKeys = base.deliveredKeys.filter(k => !removedDedupeKeys.has(k));

        const nextClock = Object.assign({}, base.clock);
        if (criteria.beforeTurn !== null) {
            nextClock.lastUpdatedTurn = Math.max(0, criteria.beforeTurn - 1);
            if (nextClock.lastMessageId && targetMsgIds.has(nextClock.lastMessageId)) nextClock.lastMessageId = '';
        } else if (criteria.afterTurn !== null && nextClock.lastUpdatedTurn > criteria.afterTurn) {
            nextClock.lastUpdatedTurn = Math.max(0, criteria.afterTurn);
        }
        if (criteria.beforeFloor !== null) {
            nextClock.lastUpdatedFloor = Math.max(0, criteria.beforeFloor - 1);
        } else if (criteria.afterFloor !== null && nextClock.lastUpdatedFloor > criteria.afterFloor) {
            nextClock.lastUpdatedFloor = Math.max(0, criteria.afterFloor);
        }
        if (criteria.targetMsgId && nextClock.lastMessageId === criteria.targetMsgId) {
            nextClock.lastMessageId = '';
        }

        const remainingSnaps = snaps.filter(s => matchesSnapshotBefore(s, criteria)).map(s => {
            const copy = cloneValue(C, s);
            if (copy && copy.state && typeof copy.state === 'object') copy.state.snapshots = [];
            return copy;
        });

        return C.normalizeLedger({
            version: C.CONTRACT_VERSION,
            scopeId: base.scopeId,
            clock: nextClock,
            player: nextPlayer,
            spaces: cloneValue(C, base.spaces),
            entities: nextEntities,
            threads: nextThreads,
            worldFacts: nextWorldFacts,
            eventsLog: nextEventsLog,
            percepts: nextPercepts,
            deliveredKeys: nextDeliveredKeys,
            cooldowns: cloneValue(C, base.cooldowns),
            snapshots: remainingSnaps,
            stats: cloneValue(C, base.stats)
        }, base.scopeId);
    };

    // 仅给后台推演引擎读取的紧凑隐藏摘要，绝非前台主笔注入
    const getSummaryForPrompt = (ledger, maxTokens = 800, injectedContract = null) => {
        const C = resolveContract(injectedContract);
        const l = C.normalizeLedger(ledger || C.createEmptyLedger(''));
        const budget = Math.max(80, toNonNegInt(maxTokens, 800));
        const sections = [];

        const clock = l.clock;
        const clockParts = [];
        if (clock.calendarMode === 'fuzzy' && clock.storyMinutes === null) {
            clockParts.push(`fuzzy${clock.label ? `(${clock.label})` : ''}`);
        } else if (clock.storyMinutes !== null) {
            clockParts.push(`${clock.storyMinutes}m(d${clock.dayIndex}${clock.partOfDay ? `/${clock.partOfDay}` : ''})${clock.label ? ` ${clock.label}` : ''}`);
        } else {
            clockParts.push(`${clock.granularity}${clock.label ? `(${clock.label})` : ''}`);
        }
        sections.push(`[T] ${clockParts.join(' ')}`);

        const p = l.player;
        const pFlags = [];
        if (p.sleeping) pFlags.push('sleep');
        if (p.attentionFocused) pFlags.push('focus');
        if (p.devices?.phone?.muted) pFlags.push('phone:muted');
        if (p.devices?.phone?.powerOn === false) pFlags.push('phone:off');
        if (p.devices?.headphones?.wearing) pFlags.push(`hp:${p.devices.headphones.noiseCanceling ? 'anc' : 'on'}`);
        sections.push(`[P] loc=${p.locationId || '?'} act=${p.activity || '-'}${pFlags.length ? ` {${pFlags.join(',')}}` : ''}`);

        const spaceLines = Object.values(l.spaces).slice(0, 8).map(s =>
            `${s.id}(${s.name}:${s.doorState}${s.curtainClosed ? ',curtain' : ''},ins=${s.soundInsulation})`
        );
        if (spaceLines.length) sections.push(`[S] ${spaceLines.join('; ')}`);

        const entLines = Object.values(l.entities)
            .filter(e => e.tier === 'near' || e.tier === 'active' || e.priority >= 4)
            .sort((a, b) => b.priority - a.priority)
            .slice(0, 8)
            .map(e => `${e.id}/${e.name}[${e.tier},p${e.priority}]@${e.locationId || '?'}:${e.activity || e.goal || '-'}${e.nextCheckAt !== null ? `(chk@${e.nextCheckAt})` : ''}`);
        if (entLines.length) sections.push(`[E] ${entLines.join('; ')}`);

        const thrLines = Object.values(l.threads)
            .filter(t => !CLOSED_THREAD_STATUSES.has(t.status))
            .sort((a, b) => b.importance - a.importance)
            .slice(0, 10)
            .map(t => `${t.id}:${t.title}[${t.status}/${t.stage},i${t.importance}]${t.dueAt !== null ? `(due@${t.dueAt})` : ''}`);
        if (thrLines.length) sections.push(`[Th] ${thrLines.join('; ')}`);

        if (l.worldFacts.length) {
            sections.push(`[F] ${l.worldFacts.slice(-8).map(f => f.text).join(' | ')}`);
        }
        if (p.believedClaims.length) {
            sections.push(`[BC] ${p.believedClaims.slice(-5).map(b => b.text).join(' | ')}`);
        }

        const pendingPercepts = l.percepts.filter(x => !x.delivered).slice(-4);
        if (pendingPercepts.length) {
            sections.push(`[Pp] ${pendingPercepts.map(x => `${x.channel}:${x.text}`).join(' | ')}`);
        }

        const out = [];
        let tokens = 0;
        for (const line of sections) {
            const cost = C.estimateTokens(line + (out.length ? '\n' : ''));
            if (out.length > 0 && tokens + cost > budget) break;
            if (out.length === 0 && cost > budget) {
                // 首行仍超预算时做安全字符截断
                const roughMaxChars = Math.max(20, Math.floor(budget / 1.2));
                out.push(line.slice(0, roughMaxChars));
                break;
            }
            out.push(line);
            tokens += cost;
        }
        return out.join('\n');
    };

    // 控制器工厂
    const create = (options = {}) => {
        const opts = options && typeof options === 'object' ? options : {};
        const C = resolveContract(opts.Contract);
        const getScopeId = typeof opts.getScopeId === 'function' ? opts.getScopeId : () => '';
        const storage = opts.storage && typeof opts.storage === 'object' ? opts.storage : null;
        const onChange = typeof opts.onChange === 'function' ? opts.onChange : null;

        const storageKey = C.STORAGE_KEY || 'living_world';
        const memoryStore = new Map();
        const cache = new Map();

        const makeState = () => {
            const base = {
                scopeId: '',
                loaded: false,
                version: 0,
                error: '',
                lastSavedAt: 0,
                ledger: C.createEmptyLedger('')
            };
            const Vue = typeof window !== 'undefined' ? window.Vue : null;
            if (Vue && typeof Vue.reactive === 'function') {
                try { return Vue.reactive(base); } catch (_) { /* 退化为普通对象 */ }
            }
            return base;
        };

        const state = makeState();
        let epoch = 0;
        let writeQueue = Promise.resolve();

        const normalizeScope = (scopeId) => {
            if (scopeId !== undefined && scopeId !== null) return toStr(C, scopeId, 160);
            try { return toStr(C, getScopeId(), 160); } catch (_) { return ''; }
        };

        const emitChange = (reason) => {
            if (!onChange) return;
            try { onChange(state, reason); } catch (_) { /* 不允许观察者回调破坏状态机 */ }
        };

        const nextTicket = () => {
            epoch += 1;
            return { scopeId: state.scopeId, epoch };
        };

        const isStaleTicket = (scopeId, ticketEpoch) => {
            const normalized = scopeId === undefined || scopeId === null ? '' : toStr(C, scopeId, 160);
            return normalized !== state.scopeId || ticketEpoch !== epoch;
        };

        const storageRead = async (scope) => {
            if (storage && typeof storage.getScopedStoredValue === 'function') {
                try {
                    const value = await storage.getScopedStoredValue(storageKey, scope);
                    if (value !== undefined && value !== null) return value;
                } catch (err) {
                    state.error = toStr(C, err?.message || err, 200);
                    return memoryStore.has(scope) ? cloneValue(C, memoryStore.get(scope)) : null;
                }
            }
            return memoryStore.has(scope) ? cloneValue(C, memoryStore.get(scope)) : null;
        };

        const storageWrite = async (scope, value) => {
            const snapshot = cloneValue(C, value);
            memoryStore.set(scope, snapshot);
            if (storage && typeof storage.setScopedStoredValue === 'function') {
                try {
                    await storage.setScopedStoredValue(storageKey, scope, snapshot);
                    return { ok: true, error: '' };
                } catch (err) {
                    return { ok: false, error: toStr(C, err?.message || err, 200) };
                }
            }
            return { ok: true, error: '' };
        };

        const storageDelete = async (scope) => {
            memoryStore.delete(scope);
            if (storage && typeof storage.deleteScopedStoredValue === 'function') {
                try {
                    await storage.deleteScopedStoredValue(storageKey, scope);
                    return { ok: true, error: '' };
                } catch (err) {
                    return { ok: false, error: toStr(C, err?.message || err, 200) };
                }
            }
            if (storage && typeof storage.setScopedStoredValue === 'function') {
                try {
                    await storage.setScopedStoredValue(storageKey, scope, null);
                    return { ok: true, error: '' };
                } catch (err) {
                    return { ok: false, error: toStr(C, err?.message || err, 200) };
                }
            }
            return { ok: true, error: '' };
        };

        const enqueueWrite = (task) => {
            const job = writeQueue.then(task, task);
            writeQueue = job.then(() => undefined, () => undefined);
            return job;
        };

        const load = async (scopeId) => {
            const targetScope = normalizeScope(scopeId);
            const ticket = ++epoch;
            const prevScope = state.scopeId;
            // 立即隔离当前视图，避免读取新 scope 期间暴露旧分支账本
            state.scopeId = targetScope;
            state.loaded = false;
            state.error = '';
            if (prevScope !== targetScope) {
                state.ledger = cache.has(targetScope)
                    ? cloneValue(C, cache.get(targetScope))
                    : C.createEmptyLedger(targetScope);
            }

            // 等待在途串行写入完成，再读最新存储
            await writeQueue;
            if (ticket !== epoch || state.scopeId !== targetScope) return false;

            const saved = await storageRead(targetScope);
            if (ticket !== epoch || state.scopeId !== targetScope) return false;

            const normalized = saved
                ? C.normalizeLedger(saved, targetScope)
                : (cache.has(targetScope) ? C.normalizeLedger(cache.get(targetScope), targetScope) : C.createEmptyLedger(targetScope));
            normalized.scopeId = targetScope;
            cache.set(targetScope, cloneValue(C, normalized));
            state.ledger = normalized;
            state.loaded = true;
            state.version += 1;
            emitChange('load');
            return true;
        };

        // 若在途 load 尚未完成，也不把未落盘的缓存写回去；等待队列顺序执行
        const persist = async () => {
            const targetScope = state.scopeId || normalizeScope();
            const payload = cloneValue(C, state.ledger);
            payload.scopeId = targetScope;
            cache.set(targetScope, cloneValue(C, payload));
            const ticketScope = state.scopeId;
            const ticketEpoch = epoch;
            return enqueueWrite(async () => {
                const res = await storageWrite(targetScope, payload);
                if (!res.ok) {
                    if (ticketScope === state.scopeId && ticketEpoch === epoch) {
                        state.error = res.error || 'persist_failed';
                        emitChange('error');
                    }
                    return false;
                }
                if (ticketScope === state.scopeId && ticketEpoch === epoch) {
                    state.lastSavedAt = Date.now();
                    state.error = '';
                    emitChange('persist');
                }
                return true;
            });
        };

        const resetScope = async (scopeId) => {
            const targetScope = normalizeScope(scopeId);
            cache.delete(targetScope);
            const isCurrent = targetScope === state.scopeId || (!state.scopeId && targetScope === normalizeScope());
            if (isCurrent) {
                epoch += 1;
                state.scopeId = targetScope;
                state.ledger = C.createEmptyLedger(targetScope);
                state.loaded = true;
                state.version += 1;
                state.error = '';
            }
            const res = await enqueueWrite(() => storageDelete(targetScope));
            if (!res.ok && isCurrent) {
                state.error = res.error || 'delete_failed';
            }
            if (isCurrent) emitChange('reset');
            return res.ok;
        };

        const deleteScope = async (scopeId) => {
            const targetScope = normalizeScope(scopeId);
            if (!targetScope) return false;
            cache.delete(targetScope);
            const isCurrent = targetScope === state.scopeId;
            // 若在途 load 尚未完成或作用域未匹配，不破坏无关 scope，但清理目标 cache 与 storage
            if (isCurrent) {
                epoch += 1;
                state.ledger = C.createEmptyLedger(targetScope);
                state.loaded = false;
                state.version += 1;
                state.error = '';
            }
            const res = await enqueueWrite(() => storageDelete(targetScope));
            if (!res.ok && isCurrent) {
                state.error = res.error || 'delete_failed';
            }
            if (isCurrent) emitChange('delete');
            return res.ok;
        };

        const forkScope = async (sourceScopeId, targetScopeId, rollbackOpts = null) => {
            const srcScope = normalizeScope(sourceScopeId);
            const dstScope = normalizeScope(targetScopeId);
            if (!dstScope) return null;

            await writeQueue;
            let sourceLedger = null;
            if (srcScope === state.scopeId && state.loaded) {
                sourceLedger = cloneValue(C, state.ledger);
            } else if (cache.has(srcScope)) {
                sourceLedger = cloneValue(C, cache.get(srcScope));
            } else {
                const raw = await storageRead(srcScope);
                sourceLedger = raw ? C.normalizeLedger(raw, srcScope) : C.createEmptyLedger(srcScope);
            }

            let forked = C.normalizeLedger(cloneValue(C, sourceLedger), dstScope);
            forked.scopeId = dstScope;

            if (rollbackOpts && typeof rollbackOpts === 'object') {
                const hasUptoTurn = hasOwn(rollbackOpts, 'uptoTurn') && rollbackOpts.uptoTurn !== undefined && rollbackOpts.uptoTurn !== null;
                const hasUptoFloor = hasOwn(rollbackOpts, 'uptoFloor') && rollbackOpts.uptoFloor !== undefined && rollbackOpts.uptoFloor !== null;
                const hasUptoMsg = hasOwn(rollbackOpts, 'uptoMessageId') && rollbackOpts.uptoMessageId;
                if (hasUptoTurn || hasUptoFloor || hasUptoMsg) {
                    const rbTarget = {};
                    if (hasUptoTurn) rbTarget.turn = rollbackOpts.uptoTurn;
                    if (hasUptoFloor) rbTarget.floor = rollbackOpts.uptoFloor;
                    if (hasUptoMsg) {
                        // fork 的 uptoMessageId 表示「包含该消息为止」的状态，优先命中该消息快照
                        const targetMsgId = toStr(C, rollbackOpts.uptoMessageId, 80);
                        const snaps = forked.snapshots.filter(s => s && s.state);
                        const hitIdx = snaps.findIndex(s => s.messageId === targetMsgId);
                        if (hitIdx >= 0) {
                            const hit = snaps[hitIdx];
                            const restored = C.normalizeLedger(cloneValue(C, hit.state), dstScope);
                            restored.snapshots = snaps.slice(0, hitIdx + 1).map(s => {
                                const copy = cloneValue(C, s);
                                if (copy && copy.state && typeof copy.state === 'object') copy.state.snapshots = [];
                                return copy;
                            });
                            restored.scopeId = dstScope;
                            forked = restored;
                        } else if (hasUptoTurn || hasUptoFloor) {
                            forked = rollbackTo(forked, rbTarget, C);
                        } else {
                            // 无匹配快照且未指定 turn/floor：保持源状态（不做误回滚），并确保 scopeId 隔离
                            forked.scopeId = dstScope;
                        }
                    } else {
                        forked = rollbackTo(forked, rbTarget, C);
                    }
                    forked.scopeId = dstScope;
                }
            }

            // 深度克隆确保分支之间无共享引用
            const isolated = cloneValue(C, forked);
            isolated.scopeId = dstScope;
            cache.set(dstScope, cloneValue(C, isolated));
            await enqueueWrite(async () => {
                const res = await storageWrite(dstScope, isolated);
                if (!res.ok) state.error = res.error || 'fork_persist_failed';
            });
            return isolated;
        };

        return Object.freeze({
            state,
            load,
            persist,
            resetScope,
            forkScope,
            deleteScope,
            nextTicket,
            isStaleTicket,
            applyDeltas: (ledger, deltas, meta) => applyDeltas(ledger, deltas, meta, C),
            takeSnapshot: (ledger, meta) => takeSnapshot(ledger, meta, C),
            rollbackTo: (ledger, target) => rollbackTo(ledger, target, C),
            markPerceptsDelivered: (ledger, perceptIds, meta) => markPerceptsDelivered(ledger, perceptIds, meta, C),
            getSummaryForPrompt: (ledger, maxTokens) => getSummaryForPrompt(ledger, maxTokens, C)
        });
    };

    return Object.freeze({
        create,
        applyDeltas,
        takeSnapshot,
        rollbackTo,
        markPerceptsDelivered,
        getSummaryForPrompt
    });
});
