// RP Hub 活世界引擎 · 共享数据契约（路线 0 · 纯 JS，零依赖）
// 所有路线（账本 / 提取 / 推演 / 感知 / 时间 / 设置 / 主流程集成）共用本文件。
// 遵循 UMD 风格：浏览器挂载 window.RPHubWorldContract，Node 测试可直接 require。
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root && typeof root === 'object') root.RPHubWorldContract = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const CONTRACT_VERSION = 1;
    const STORAGE_KEY = 'living_world';
    const SETTINGS_KEY = 'livingWorld';

    // 默认预算上限（性能和上下文控制，不是世界总容量上限；超限分层归档，不得丢弃关键事实）
    const DEFAULT_BUDGET = Object.freeze({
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
    });

    // 精确度档位：只影响模拟细腻程度，严禁变成强制事件频率
    const PRECISION_MODES = Object.freeze(['eco', 'standard', 'detailed']);

    // 模型档位：不绑定具体供应商
    const MODEL_TIERS = Object.freeze(['N', 'S', 'M', 'L', 'MAIN']);

    // 时间精度
    const TIME_GRANULARITIES = Object.freeze(['minute', 'hour', 'part_of_day', 'day', 'fuzzy']);
    const CALENDAR_MODES = Object.freeze(['modern', 'ancient', 'custom', 'fuzzy']);
    const PART_OF_DAY = Object.freeze(['dawn', 'morning', 'noon', 'afternoon', 'dusk', 'evening', 'night', 'late_night']);
    const TIME_SKIP_MODES = Object.freeze(['natural', 'conditional', 'forced']);

    // 实体层级：near 近场详细 / active 活跃场外 / far 远场重要 / background 背景临时
    const ENTITY_TIERS = Object.freeze(['near', 'active', 'far', 'background']);

    // 门窗与空间状态
    const DOOR_STATES = Object.freeze(['open', 'closed', 'locked', 'broken', 'none']);
    const SOUND_INSULATION = Object.freeze(['none', 'low', 'medium', 'high']);
    const VISIBILITY_MODES = Object.freeze(['clear', 'partial', 'blocked']);

    // 事务状态与推进阶段
    const THREAD_STATUSES = Object.freeze(['pending', 'in_progress', 'waiting', 'resolved', 'abandoned', 'expired']);
    const THREAD_STAGES = Object.freeze(['latent', 'intended', 'acted', 'waiting', 'escalated', 'alternative', 'settled']);

    // 感知渠道与感知阶段
    const PERCEPT_CHANNELS = Object.freeze(['physical', 'audio', 'visual', 'smell', 'touch', 'digital', 'trace', 'social']);
    const PERCEPT_STAGES = Object.freeze(['occurred', 'generated', 'arrived', 'perceivable', 'noticed', 'understood']);

    // 信息来源（人物获得新信息必须有来源）
    const INFO_SOURCES = Object.freeze(['seen', 'heard', 'told', 'message', 'public', 'inferred', 'special', 'initial']);

    // 事件来源分类（六类自然需求）
    const NEED_SOURCES = Object.freeze(['physiological', 'daily', 'social', 'goal', 'environment', 'system']);

    // 默认设置：关闭，不改变现有站点行为
    const DEFAULT_SETTINGS = Object.freeze({
        enabled: false,
        precision: 'standard',
        smallModel: '',
        mediumModel: '',
        strongModel: '',
        budgetInputTokens: DEFAULT_BUDGET.maxBgInputTokens,
        budgetOutputTokens: DEFAULT_BUDGET.maxBgOutputTokens,
        budgetInjectTokens: DEFAULT_BUDGET.maxMainInjectTokens,
        debugEnabled: false,
        allowAuthorOverride: true
    });

    const clampInt = (value, min, max, fallback) => {
        const num = Number(value);
        if (!Number.isFinite(num)) return fallback;
        return Math.min(max, Math.max(min, Math.trunc(num)));
    };

    const str = (value, maxLen = 200) => {
        if (value === null || value === undefined) return '';
        const s = String(value).replace(/\r\n/g, '\n').trim();
        return s.length > maxLen ? s.slice(0, maxLen) : s;
    };

    const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

    const safeArray = (value, maxLen = 32) => (Array.isArray(value) ? value.slice(0, maxLen) : []);

    const slugId = (prefix, raw) => {
        const base = str(raw, 48).toLowerCase()
            .replace(/[^\w\u4e00-\u9fa5-]+/g, '_')
            .replace(/^_+|_+$/g, '');
        return base ? `${prefix}_${base}` : `${prefix}_item`;
    };

    let idSeq = 0;
    const makeId = (prefix = 'id', hint = '') => {
        if (hint) return slugId(prefix, hint);
        idSeq += 1;
        return `${prefix}_${Date.now().toString(36)}_${idSeq.toString(36)}`;
    };

    // 粗略估算 Token（中文约 1 字≈1.2 token，ASCII 约 4 字符≈1 token，保守上取整）
    const estimateTokens = (input) => {
        const text = typeof input === 'string' ? input : (() => {
            try { return JSON.stringify(input ?? ''); } catch (_) { return ''; }
        })();
        if (!text) return 0;
        let cjk = 0;
        let other = 0;
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code >= 0x2e80 && code <= 0x9fff) cjk += 1;
            else other += 1;
        }
        return Math.ceil(cjk * 1.2 + other / 4);
    };

    // 简单稳定哈希（FNV-1a 32 位），用于去重与快照一致性核验
    const stableHash = (input) => {
        const text = typeof input === 'string' ? input : (() => {
            try { return JSON.stringify(input ?? ''); } catch (_) { return ''; }
        })();
        let hash = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193);
        }
        return (hash >>> 0).toString(16).padStart(8, '0');
    };

    const deepClone = (value) => {
        if (value === null || typeof value !== 'object') return value;
        try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
    };

    // 转义 XML 标签防止模型或文本闭合注入边界
    const escapeBlockText = (value) => String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    const normalizeSettings = (raw) => {
        const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
        return {
            enabled: src.enabled === true,
            precision: oneOf(src.precision, PRECISION_MODES, DEFAULT_SETTINGS.precision),
            smallModel: str(src.smallModel, 160),
            mediumModel: str(src.mediumModel, 160),
            strongModel: str(src.strongModel, 160),
            budgetInputTokens: clampInt(src.budgetInputTokens, 400, 6000, DEFAULT_SETTINGS.budgetInputTokens),
            budgetOutputTokens: clampInt(src.budgetOutputTokens, 120, 2000, DEFAULT_SETTINGS.budgetOutputTokens),
            budgetInjectTokens: clampInt(src.budgetInjectTokens, 120, 1500, DEFAULT_SETTINGS.budgetInjectTokens),
            debugEnabled: src.debugEnabled === true,
            allowAuthorOverride: src.allowAuthorOverride !== false
        };
    };

    const intOrNull = (value, min = null, max = null) => {
        if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
        const num = Number(value);
        if (!Number.isFinite(num)) return null;
        const truncated = Math.trunc(num);
        if (min !== null && truncated < min) return min;
        if (max !== null && truncated > max) return max;
        return truncated;
    };

    const createEmptyClock = (overrides = {}) => ({
        calendarMode: oneOf(overrides.calendarMode, CALENDAR_MODES, 'fuzzy'),
        granularity: oneOf(overrides.granularity, TIME_GRANULARITIES, 'fuzzy'),
        storyMinutes: intOrNull(overrides.storyMinutes, 0),
        label: str(overrides.label, 80),
        dayIndex: intOrNull(overrides.dayIndex, 0) ?? 0,
        partOfDay: oneOf(overrides.partOfDay, PART_OF_DAY, ''),
        weekday: intOrNull(overrides.weekday, 0, 6),
        calendarName: str(overrides.calendarName, 40),
        lastUpdatedTurn: clampInt(overrides.lastUpdatedTurn, 0, 1e9, 0),
        lastUpdatedFloor: clampInt(overrides.lastUpdatedFloor, 0, 1e9, 0),
        lastMessageId: str(overrides.lastMessageId, 80)
    });

    const normalizeFactItem = (item) => {
        if (!item) return null;
        if (typeof item === 'string') {
            const text = str(item, 160);
            return text ? { id: makeId('fact', stableHash(text)), text, source: 'initial', at: null, messageId: '', turn: 0, verified: true } : null;
        }
        if (typeof item !== 'object') return null;
        const text = str(item.text, 160);
        if (!text) return null;
        return {
            id: str(item.id, 64) || makeId('fact', stableHash(text)),
            text,
            source: oneOf(item.source, INFO_SOURCES, 'initial'),
            at: intOrNull(item.at),
            messageId: str(item.messageId, 80),
            turn: clampInt(item.turn, 0, 1e9, 0),
            verified: item.verified !== false
        };
    };

    const normalizeBeliefItem = (item) => {
        if (!item) return null;
        if (typeof item === 'string') {
            const text = str(item, 160);
            return text ? { id: makeId('bel', stableHash(text)), text, basis: 'inferred', confidence: 0.5, messageId: '', turn: 0 } : null;
        }
        if (typeof item !== 'object') return null;
        const text = str(item.text, 160);
        if (!text) return null;
        const conf = Number(item.confidence);
        return {
            id: str(item.id, 64) || makeId('bel', stableHash(text)),
            text,
            basis: oneOf(item.basis, INFO_SOURCES, 'inferred'),
            confidence: Number.isFinite(conf) ? Math.min(1, Math.max(0, conf)) : 0.5,
            messageId: str(item.messageId, 80),
            turn: clampInt(item.turn, 0, 1e9, 0)
        };
    };

    const normalizePlayer = (raw) => {
        const src = raw && typeof raw === 'object' ? raw : {};
        const devices = src.devices && typeof src.devices === 'object' ? src.devices : {};
        const phone = devices.phone && typeof devices.phone === 'object' ? devices.phone : {};
        const headphones = devices.headphones && typeof devices.headphones === 'object' ? devices.headphones : {};
        return {
            locationId: str(src.locationId, 64),
            activity: str(src.activity, 120),
            status: str(src.status, 80),
            sleeping: src.sleeping === true,
            attentionFocused: src.attentionFocused === true,
            devices: {
                phone: {
                    powerOn: phone.powerOn !== false,
                    muted: phone.muted === true,
                    online: phone.online !== false,
                    unreadCount: clampInt(phone.unreadCount, 0, 999, 0),
                    lastCheckedAt: intOrNull(phone.lastCheckedAt)
                },
                headphones: {
                    wearing: headphones.wearing === true,
                    noiseCanceling: headphones.noiseCanceling === true,
                    volume: clampInt(headphones.volume, 0, 100, 50)
                }
            },
            channels: safeArray(src.channels, 12).map(c => str(c, 40)).filter(Boolean),
            addressKnownBy: safeArray(src.addressKnownBy, 32).map(id => str(id, 64)).filter(Boolean),
            knownFacts: safeArray(src.knownFacts, DEFAULT_BUDGET.maxWorldFacts).map(normalizeFactItem).filter(Boolean),
            believedClaims: safeArray(src.believedClaims, 12).map(normalizeBeliefItem).filter(Boolean),
            keyIds: safeArray(src.keyIds, 24).map(k => str(k, 64)).filter(Boolean)
        };
    };

    const normalizeSpace = (id, raw) => {
        const src = raw && typeof raw === 'object' ? raw : {};
        const exits = safeArray(src.exits, 12).map(exit => {
            if (typeof exit === 'string') return { to: str(exit, 64), travelMinutes: 1, doorState: 'open', lockId: '', via: 'door', soundInsulation: 'medium', visibility: 'partial' };
            if (!exit || typeof exit !== 'object') return null;
            const to = str(exit.to, 64);
            if (!to) return null;
            return {
                to,
                travelMinutes: clampInt(exit.travelMinutes, 0, 14400, 1),
                doorState: oneOf(exit.doorState, DOOR_STATES, 'open'),
                lockId: str(exit.lockId, 64),
                via: str(exit.via, 24) || 'door',
                soundInsulation: oneOf(exit.soundInsulation, SOUND_INSULATION, 'medium'),
                visibility: oneOf(exit.visibility, VISIBILITY_MODES, 'partial')
            };
        }).filter(Boolean);
        return {
            id: str(id || src.id, 64),
            name: str(src.name || id || src.id, 64),
            parent: str(src.parent, 64),
            exits,
            soundInsulation: oneOf(src.soundInsulation, SOUND_INSULATION, 'medium'),
            doorState: oneOf(src.doorState, DOOR_STATES, 'open'),
            curtainClosed: src.curtainClosed === true,
            visibility: oneOf(src.visibility, VISIBILITY_MODES, 'partial'),
            accessEntityIds: safeArray(src.accessEntityIds, 24).map(x => str(x, 64)).filter(Boolean),
            keyHolders: safeArray(src.keyHolders, 24).map(x => str(x, 64)).filter(Boolean),
            addressKnownBy: safeArray(src.addressKnownBy, 24).map(x => str(x, 64)).filter(Boolean),
            isPublic: src.isPublic === true,
            tags: safeArray(src.tags, 12).map(x => str(x, 24)).filter(Boolean)
        };
    };

    const normalizeEntity = (id, raw) => {
        const src = raw && typeof raw === 'object' ? raw : {};
        return {
            id: str(id || src.id, 64),
            name: str(src.name || id || src.id, 48),
            role: str(src.role, 48),
            tier: oneOf(src.tier, ENTITY_TIERS, 'active'),
            locationId: str(src.locationId, 64),
            activity: str(src.activity, 120),
            goal: str(src.goal, 120),
            plan: str(src.plan, 160),
            needs: safeArray(src.needs, 8).map(n => str(n, 80)).filter(Boolean),
            mood: str(src.mood, 40),
            health: str(src.health, 40),
            availability: str(src.availability, 40) || 'normal',
            deadline: intOrNull(src.deadline),
            channels: safeArray(src.channels, 8).map(c => str(c, 32)).filter(Boolean),
            knownContactIds: safeArray(src.knownContactIds, 16).map(c => str(c, 64)).filter(Boolean),
            knownAddresses: safeArray(src.knownAddresses, 16).map(a => str(a, 64)).filter(Boolean),
            keyIds: safeArray(src.keyIds, 16).map(k => str(k, 64)).filter(Boolean),
            knownFacts: safeArray(src.knownFacts, DEFAULT_BUDGET.maxFactsPerEntity).map(normalizeFactItem).filter(Boolean),
            beliefs: safeArray(src.beliefs, DEFAULT_BUDGET.maxBeliefsPerEntity).map(normalizeBeliefItem).filter(Boolean),
            relations: (src.relations && typeof src.relations === 'object' && !Array.isArray(src.relations))
                ? Object.fromEntries(Object.entries(src.relations).slice(0, 12).map(([k, v]) => [str(k, 64), str(v, 80)]))
                : {},
            nextCheckAt: intOrNull(src.nextCheckAt),
            nextCheckCondition: str(src.nextCheckCondition, 120),
            lastActionAt: intOrNull(src.lastActionAt),
            priority: clampInt(src.priority, 1, 5, 3),
            sourceMessageId: str(src.sourceMessageId, 80),
            sourceTurn: clampInt(src.sourceTurn, 0, 1e9, 0)
        };
    };

    const normalizeThread = (id, raw) => {
        const src = raw && typeof raw === 'object' ? raw : {};
        return {
            id: str(id || src.id, 64),
            title: str(src.title || id || src.title, 80),
            origin: oneOf(src.origin, NEED_SOURCES, 'social'),
            ownerId: str(src.ownerId, 64),
            targetId: str(src.targetId, 64),
            participants: safeArray(src.participants, 8).map(p => str(p, 64)).filter(Boolean),
            goal: str(src.goal, 120),
            dueAt: intOrNull(src.dueAt),
            stage: oneOf(src.stage, THREAD_STAGES, 'latent'),
            status: oneOf(src.status, THREAD_STATUSES, 'pending'),
            alternatives: safeArray(src.alternatives, 6).map(a => str(a, 80)).filter(Boolean),
            lastActionAt: intOrNull(src.lastActionAt),
            nextActionAt: intOrNull(src.nextActionAt),
            escalationLevel: clampInt(src.escalationLevel, 0, 4, 0),
            maxWaitMinutes: clampInt(src.maxWaitMinutes, 0, 100800, 120),
            consequenceIfIgnored: str(src.consequenceIfIgnored, 160),
            importance: clampInt(src.importance, 1, 5, 3),
            visibility: str(src.visibility, 24) || 'hidden',
            sourceMessageId: str(src.sourceMessageId, 80),
            sourceTurn: clampInt(src.sourceTurn, 0, 1e9, 0),
            resolvedReason: str(src.resolvedReason, 120)
        };
    };

    const normalizePercept = (raw) => {
        if (!raw || typeof raw !== 'object') return null;
        const text = str(raw.text, DEFAULT_BUDGET.maxPerceptChars);
        if (!text) return null;
        const id = str(raw.id, 64) || makeId('prc', stableHash(`${raw.at ?? ''}|${raw.channel ?? ''}|${raw.sourceId ?? ''}|${text}`));
        return {
            id,
            dedupeKey: str(raw.dedupeKey, 96) || stableHash(`${raw.locationId ?? ''}|${raw.channel ?? ''}|${raw.sourceId ?? ''}|${text}`),
            at: intOrNull(raw.at),
            channel: oneOf(raw.channel, PERCEPT_CHANNELS, 'physical'),
            stage: oneOf(raw.stage, PERCEPT_STAGES, 'arrived'),
            locationId: str(raw.locationId, 64),
            sourceId: str(raw.sourceId, 64),
            threadId: str(raw.threadId, 64),
            text,
            intensity: clampInt(raw.intensity, 1, 5, 2),
            spoilerFree: raw.spoilerFree !== false,
            canWake: raw.canWake === true,
            delivered: raw.delivered === true,
            deliveredTurn: clampInt(raw.deliveredTurn, 0, 1e9, 0),
            deliveredFloor: clampInt(raw.deliveredFloor, 0, 1e9, 0),
            sourceMessageId: str(raw.sourceMessageId, 80),
            sourceTurn: clampInt(raw.sourceTurn, 0, 1e9, 0)
        };
    };

    // 只保留由应用构造的可见摘要，不把原始调用、报错或模型对象复制进记录。
    const normalizeReport = r => !r || typeof r !== 'object' ? null : ({
        kind: oneOf(r.kind, ['resume', 'turn', 'skip', 'clock', 'check'], 'turn'),
        turn: clampInt(r.turn, 0, 1e9, 0), floor: clampInt(r.floor, 0, 1e9, 0),
        messageId: str(r.messageId, 80), at: clampInt(r.at, 0, 1e15, 0),
        count: clampInt(r.count, 0, 1e7, 0), title: str(r.title, 100),
        lines: safeArray(r.lines, 12).filter(s => typeof s === 'string').map(s => str(s, 240))
    });
    const normalizeLedger = (raw, scopeId = '') => {
        const src = raw && typeof raw === 'object' ? raw : {};
        const spaces = {};
        if (src.spaces && typeof src.spaces === 'object') {
            Object.entries(src.spaces).slice(0, DEFAULT_BUDGET.maxSpaces).forEach(([id, val]) => {
                const space = normalizeSpace(id, val);
                if (space.id) spaces[space.id] = space;
            });
        }
        const entities = {};
        if (src.entities && typeof src.entities === 'object') {
            Object.entries(src.entities).slice(0, DEFAULT_BUDGET.maxActiveEntities + DEFAULT_BUDGET.maxArchivedEntities).forEach(([id, val]) => {
                const entity = normalizeEntity(id, val);
                if (entity.id) entities[entity.id] = entity;
            });
        }
        const threads = {};
        if (src.threads && typeof src.threads === 'object') {
            Object.entries(src.threads).slice(0, DEFAULT_BUDGET.maxActiveThreads + DEFAULT_BUDGET.maxArchivedThreads).forEach(([id, val]) => {
                const thread = normalizeThread(id, val);
                if (thread.id) threads[thread.id] = thread;
            });
        }
        const cooldowns = {};
        if (src.cooldowns && typeof src.cooldowns === 'object') {
            Object.entries(src.cooldowns).slice(0, DEFAULT_BUDGET.maxCooldownKeys).forEach(([k, v]) => {
                if (intOrNull(v) !== null) cooldowns[str(k, 80)] = intOrNull(v);
            });
        }
        return {
            version: CONTRACT_VERSION,
            scopeId: str(scopeId || src.scopeId, 160),
            resume: normalizeReport(src.resume),
            reports: (Array.isArray(src.reports) ? src.reports.slice(-12) : []).map(normalizeReport).filter(Boolean),
            clock: createEmptyClock(src.clock || {}),
            player: normalizePlayer(src.player || {}),
            spaces,
            entities,
            threads,
            worldFacts: safeArray(src.worldFacts, DEFAULT_BUDGET.maxWorldFacts).map(normalizeFactItem).filter(Boolean),
            eventsLog: safeArray(src.eventsLog, DEFAULT_BUDGET.maxEventsLog).map(ev => {
                if (!ev || typeof ev !== 'object') return null;
                const text = str(ev.text, 160);
                if (!text) return null;
                return {
                    id: str(ev.id, 64) || makeId('ev', stableHash(`${ev.at ?? ''}|${text}`)),
                    at: intOrNull(ev.at),
                    text,
                    origin: oneOf(ev.origin, NEED_SOURCES, 'daily'),
                    participants: safeArray(ev.participants, 6).map(x => str(x, 64)).filter(Boolean),
                    visibility: str(ev.visibility, 24) || 'hidden',
                    sourceTurn: clampInt(ev.sourceTurn, 0, 1e9, 0),
                    sourceMessageId: str(ev.sourceMessageId, 80)
                };
            }).filter(Boolean),
            percepts: safeArray(src.percepts, DEFAULT_BUDGET.maxPerceptHistory).map(normalizePercept).filter(Boolean),
            deliveredKeys: safeArray(src.deliveredKeys, 128).map(k => str(k, 96)).filter(Boolean),
            cooldowns,
            snapshots: safeArray(src.snapshots, DEFAULT_BUDGET.maxSnapshots).filter(s => s && typeof s === 'object'),
            stats: {
                modelCallsS: clampInt(src.stats?.modelCallsS, 0, 1e9, 0),
                modelCallsM: clampInt(src.stats?.modelCallsM, 0, 1e9, 0),
                modelCallsL: clampInt(src.stats?.modelCallsL, 0, 1e9, 0),
                skippedTurns: clampInt(src.stats?.skippedTurns, 0, 1e9, 0),
                lastInputTokens: clampInt(src.stats?.lastInputTokens, 0, 1e7, 0),
                lastOutputTokens: clampInt(src.stats?.lastOutputTokens, 0, 1e7, 0),
                lastTier: oneOf(src.stats?.lastTier, MODEL_TIERS, 'N'),
                lastError: str(src.stats?.lastError, 200),
                lastRunAt: clampInt(src.stats?.lastRunAt, 0, 1e15, 0)
            }
        };
    };

    const createEmptyLedger = (scopeId = '') => normalizeLedger({ version: CONTRACT_VERSION, scopeId }, scopeId);

    // 校验 Extractor 输出，严格分离行动 / 主观判断 / 愿望 / 时间意图 / 作者指令
    const validateExtractorOutput = (raw) => {
        const src = raw && typeof raw === 'object' ? raw : {};
        const ti = src.timeIntent && typeof src.timeIntent === 'object' ? src.timeIntent : null;
        return {
            actions: safeArray(src.actions, 10).map(item => {
                if (typeof item === 'string') return { text: str(item, 120), target: '', kind: 'action', succeeded: null };
                if (!item || typeof item !== 'object') return null;
                return {
                    text: str(item.text, 120),
                    target: str(item.target, 64),
                    kind: str(item.kind, 32) || 'action',
                    succeeded: typeof item.succeeded === 'boolean' ? item.succeeded : null
                };
            }).filter(x => x && x.text),
            claims: safeArray(src.claims, 8).map(c => str(typeof c === 'string' ? c : c?.text, 120)).filter(Boolean),
            wishes: safeArray(src.wishes, 6).map(w => str(typeof w === 'string' ? w : w?.text, 120)).filter(Boolean),
            timeIntent: ti && (intOrNull(ti.minutes) !== null || intOrNull(ti.targetMinutes) !== null || ti.label || ti.untilCondition) ? {
                mode: oneOf(ti.mode, TIME_SKIP_MODES, 'natural'),
                minutes: intOrNull(ti.minutes, 0, 5256000),
                targetMinutes: intOrNull(ti.targetMinutes, 0, 52560000),
                label: str(ti.label, 80),
                untilCondition: str(ti.untilCondition, 120),
                interruptible: ti.interruptible !== false
            } : null,
            authorOverride: (src.authorOverride && typeof src.authorOverride === 'object' && src.authorOverride.isAuthorCommand === true) ? {
                isAuthorCommand: true,
                directive: str(src.authorOverride.directive, 200),
                suppressInterrupts: src.authorOverride.suppressInterrupts === true,
                forceSkip: src.authorOverride.forceSkip === true
            } : null,
            facts: safeArray(src.facts, 12).map(normalizeFactItem).filter(Boolean),
            threads: safeArray(src.threads, 8).map(item => {
                if (!item || typeof item !== 'object') return null;
                const title = str(item.title || item.goal, 80);
                if (!title) return null;
                return normalizeThread(item.id || makeId('thr', title), item);
            }).filter(Boolean),
            channelUpdates: safeArray(src.channelUpdates, 8).filter(u => u && typeof u === 'object'),
            deviceUpdates: (src.deviceUpdates && typeof src.deviceUpdates === 'object') ? src.deviceUpdates : null,
            spaceUpdates: safeArray(src.spaceUpdates, 8).filter(u => u && typeof u === 'object'),
            entityUpdates: safeArray(src.entityUpdates, 8).filter(u => u && typeof u === 'object')
        };
    };

    // 校验 Engine 输出，确保绝不混入正文
    const validateEngineOutput = (raw) => {
        const src = raw && typeof raw === 'object' ? raw : {};
        return {
            stateChanges: safeArray(src.stateChanges, 24).filter(c => c && typeof c === 'object'),
            newThreads: safeArray(src.newThreads, 8).map(t => (t && typeof t === 'object' && (t.title || t.goal))
                ? normalizeThread(t.id || makeId('thr', t.title || t.goal), t)
                : null).filter(Boolean),
            closedThreads: safeArray(src.closedThreads, 12).map(c => {
                if (typeof c === 'string') return { id: str(c, 64), status: 'resolved', reason: '' };
                if (!c || typeof c !== 'object') return null;
                return { id: str(c.id, 64), status: oneOf(c.status, THREAD_STATUSES, 'resolved'), reason: str(c.reason, 120) };
            }).filter(x => x && x.id),
            worldEvents: safeArray(src.worldEvents, 12).filter(e => e && typeof e === 'object' && str(e.text, 160)).map(e => ({
                id: str(e.id, 64) || makeId('ev', stableHash(e.text)),
                at: intOrNull(e.at),
                text: str(e.text, 160),
                perceptText: str(e.perceptText, DEFAULT_BUDGET.maxPerceptChars),
                digitalChannel: str(e.digitalChannel, 32),
                isBroadcast: e.isBroadcast === true,
                isKnocking: e.isKnocking === true,
                dedupeKey: str(e.dedupeKey, 96),
                sourceMessageId: str(e.sourceMessageId, 80),
                sourceTurn: clampInt(e.sourceTurn, 0, 1e9, 0),
                channel: oneOf(e.channel, PERCEPT_CHANNELS, 'physical'),
                origin: oneOf(e.origin, NEED_SOURCES, 'daily'),
                sourceId: str(e.sourceId, 64),
                targetId: str(e.targetId, 64),
                locationId: str(e.locationId, 64),
                threadId: str(e.threadId, 64),
                participants: safeArray(e.participants, 6).map(x => str(x, 64)).filter(Boolean),
                intensity: clampInt(e.intensity, 1, 5, 2),
                canWake: e.canWake === true,
                visibility: str(e.visibility, 24) || 'hidden',
                knowledgeTransfers: safeArray(e.knowledgeTransfers, 8).filter(k => k && typeof k === 'object')
            })),
            nextChecks: safeArray(src.nextChecks, 12).filter(n => n && typeof n === 'object' && str(n.entityId, 64)).map(n => ({
                entityId: str(n.entityId, 64),
                nextCheckAt: intOrNull(n.nextCheckAt),
                condition: str(n.condition, 120)
            }))
        };
    };

    // 可见性硬过滤：主模型永远只能拿到通过过滤的 percept，绝不能拿到隐藏账本全文
    const buildVisiblePerceptDelivery = (percepts, options = {}) => {
        const maxTokens = clampInt(options.maxTokens, 40, 1500, DEFAULT_BUDGET.maxMainInjectTokens);
        const maxCount = clampInt(options.maxCount, 1, 16, DEFAULT_BUDGET.maxPendingPercepts);
        const list = (Array.isArray(percepts) ? percepts : [])
            .filter(p => p && !p.delivered && (p.stage === 'perceivable' || p.stage === 'noticed' || p.stage === 'understood') && p.spoilerFree !== false && str(p.text, DEFAULT_BUDGET.maxPerceptChars))
            .slice(0, maxCount);
        const ids = [];
        const head = '<living_world_percepts>\n[当前可感知的动静]\n以下内容仅是角色当下确实能看到、听到、摸到或收到的事实。不要解释原因，不要泄露未发生或看不见的事，不要替玩家决定反应。';
        const tail = '\n</living_world_percepts>';
        const lines = [];
        let tokens = estimateTokens(head + tail);
        for (const item of list) {
            const line = `\n- ${escapeBlockText(str(item.text, DEFAULT_BUDGET.maxPerceptChars))}`;
            const cost = estimateTokens(line);
            if (tokens + cost > maxTokens) continue;
            lines.push(line);
            if (item.id) ids.push(item.id);
            tokens += cost;
        }
        return { block: lines.length ? head + lines.join('') + tail : '', ids };
    };
    const buildVisiblePerceptBlock = (percepts, options) => buildVisiblePerceptDelivery(percepts, options).block;

    // 验证账本基本不变量
    const validateLedger = (ledger) => {
        const errors = [];
        if (!ledger || typeof ledger !== 'object') return { ok: false, errors: ['账本不是对象'] };
        if (ledger.version !== CONTRACT_VERSION) errors.push(`版本不匹配: ${ledger.version}`);
        if (!ledger.clock || typeof ledger.clock !== 'object') errors.push('缺少 clock');
        if (!ledger.player || typeof ledger.player !== 'object') errors.push('缺少 player');
        if (!ledger.entities || typeof ledger.entities !== 'object') errors.push('缺少 entities');
        if (!ledger.threads || typeof ledger.threads !== 'object') errors.push('缺少 threads');
        if (!Array.isArray(ledger.percepts)) errors.push('percepts 不是数组');
        if (!Array.isArray(ledger.snapshots)) errors.push('snapshots 不是数组');
        // 实体不得同时有两个不同 locationId（结构为 map，检查重复 id 字段不一致）
        Object.entries(ledger.entities || {}).forEach(([k, e]) => {
            if (!e || e.id !== k) errors.push(`实体键与 id 不一致: ${k}`);
        });
        Object.entries(ledger.threads || {}).forEach(([k, t]) => {
            if (!t || t.id !== k) errors.push(`事务键与 id 不一致: ${k}`);
        });
        // 时间不可回退检查（仅当快照存在且最后一条时间 > 当前时间时提示）
        const snaps = Array.isArray(ledger.snapshots) ? ledger.snapshots : [];
        const lastSnap = snaps[snaps.length - 1];
        if (lastSnap && Number.isFinite(lastSnap.storyMinutes) && Number.isFinite(ledger.clock?.storyMinutes) && ledger.clock.storyMinutes < lastSnap.storyMinutes) {
            errors.push('当前时间早于最新快照时间');
        }
        return { ok: errors.length === 0, errors };
    };

    // 从模型返回文本中宽松提取 JSON 对象
    const extractLooseJson = (text) => {
        const raw = String(text || '').trim();
        if (!raw) return null;
        const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
        const body = fenced ? fenced[1].trim() : raw;
        try { return JSON.parse(body); } catch (_) { /* 继续提取花括号 */ }
        const start = body.indexOf('{');
        const end = body.lastIndexOf('}');
        if (start < 0 || end <= start) return null;
        try { return JSON.parse(body.slice(start, end + 1)); } catch (_) { return null; }
    };

    // 统一错误结果包装
    const makeResult = (ok, data = null, error = '', meta = {}) => ({
        ok: ok === true,
        data,
        error: ok === true ? '' : str(error, 200),
        meta: meta && typeof meta === 'object' ? meta : {}
    });

    return Object.freeze({
        CONTRACT_VERSION,
        STORAGE_KEY,
        SETTINGS_KEY,
        DEFAULT_BUDGET,
        DEFAULT_SETTINGS,
        PRECISION_MODES,
        MODEL_TIERS,
        TIME_GRANULARITIES,
        CALENDAR_MODES,
        PART_OF_DAY,
        TIME_SKIP_MODES,
        ENTITY_TIERS,
        DOOR_STATES,
        SOUND_INSULATION,
        VISIBILITY_MODES,
        THREAD_STATUSES,
        THREAD_STAGES,
        PERCEPT_CHANNELS,
        PERCEPT_STAGES,
        INFO_SOURCES,
        NEED_SOURCES,
        clampInt,
        str,
        oneOf,
        safeArray,
        slugId,
        makeId,
        estimateTokens,
        stableHash,
        deepClone,
        escapeBlockText,
        normalizeSettings,
        createEmptyClock,
        normalizeFactItem,
        normalizeBeliefItem,
        normalizePlayer,
        normalizeSpace,
        normalizeEntity,
        normalizeThread,
        normalizePercept,
        normalizeLedger,
        createEmptyLedger,
        validateExtractorOutput,
        validateEngineOutput,
        buildVisiblePerceptDelivery,
        buildVisiblePerceptBlock,
        validateLedger,
        extractLooseJson,
        makeResult
    });
});
