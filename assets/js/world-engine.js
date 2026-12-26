// RP Hub 活世界引擎 · 核心因果推演（路线 3 · 纯 JS，零外部依赖，仅复用 world-ledger-contract.js）
// 只负责：触发预筛、复杂度分级、四级压缩上下文构建、调用分级模型/确定性兜底、严格输出校验。
// 绝不生成 RP 正文，绝不强制刷随机事件，绝不使用“安稳越久越容易出事”类逻辑。
// 遵循 UMD 风格：浏览器挂载 window.RPHubWorldEngine，Node 测试可直接 require。
(function (root, factory) {
    const resolveContract = () => {
        if (root && root.RPHubWorldContract) return root.RPHubWorldContract;
        if (typeof require === 'function') {
            try { return require('./world-ledger-contract.js'); } catch (_) { /* ignore */ }
        }
        return null;
    };
    const api = factory(resolveContract());
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root && typeof root === 'object') root.RPHubWorldEngine = api;
})(typeof window !== 'undefined' ? window : globalThis, function (Contract) {
    'use strict';

    if (!Contract) {
        throw new Error('RPHubWorldContract is required for RPHubWorldEngine');
    }

    const C = Contract;

    const ACTIVE_THREAD_STATUSES = new Set(['pending', 'in_progress', 'waiting']);
    const CLOSED_THREAD_STATUSES = new Set(['resolved', 'abandoned', 'expired']);
    const NON_TERMINAL_CHECK_STATUSES = new Set(['pending', 'in_progress', 'waiting']);

    // 复杂/高风险关键词（仅用于复杂度档位判断，不会用来强行制造事件）
    const L_TIER_ACTION_RE = /(背叛|出卖|揭穿|戳穿|曝光|暴露|追杀|追逐|围堵|埋伏|决裂|断绝|撕破脸|动手|打斗|持刀|拔枪|绑架|逃亡|勒索|摊牌|质问|冲突|对峙|反目|陷害|偷走|抢夺|毁约|秘密|真相|谎言|重大)/;
    const M_TIER_ACTION_RE = /(联系|发消息|打电话|敲门|拜访|出发|前往|赴约|借|还|交给|转达|商量|委托|询问|等待|答应|拒绝|爽约|迟到|买|做饭|上班|上学|出门|回家|搬走)/;
    const S_TIER_ACTION_RE = /(记录|整理|归档|备忘|休息|发呆|睡觉|看书|玩手机|洗漱|喝水|吃饭)/;

    const isFiniteNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
    const toInt = (v, fallback = null) => (isFiniteNum(v) ? Math.trunc(Number(v)) : fallback);

    const resolveNowMinutes = (ledger, explicitNow, elapsedMinutes) => {
        if (isFiniteNum(explicitNow)) return Math.max(0, Math.trunc(Number(explicitNow)));
        const base = toInt(ledger?.clock?.storyMinutes, null);
        const delta = isFiniteNum(elapsedMinutes) ? Math.max(0, Math.trunc(Number(elapsedMinutes))) : 0;
        if (base !== null) return Math.max(0, base + delta);
        return null;
    };

    const resolveElapsedMinutes = (explicitElapsed, ledger, nowMinutes) => {
        if (isFiniteNum(explicitElapsed)) return Math.max(0, Math.trunc(Number(explicitElapsed)));
        const base = toInt(ledger?.clock?.storyMinutes, null);
        if (base !== null && isFiniteNum(nowMinutes)) return Math.max(0, Math.trunc(Number(nowMinutes)) - base);
        return 0;
    };

    const emptyOutput = () => ({
        stateChanges: [],
        newThreads: [],
        closedThreads: [],
        worldEvents: [],
        nextChecks: []
    });

    const normalizeDueList = (items) => (Array.isArray(items) ? items.filter(Boolean) : []);

    const unwrapExtractResult = (raw) => {
        if (!raw || typeof raw !== 'object') return null;
        if (raw.data && typeof raw.data === 'object' && ('actions' in raw.data || 'timeIntent' in raw.data || 'facts' in raw.data || 'threads' in raw.data || 'authorOverride' in raw.data)) {
            return raw.data;
        }
        return raw;
    };

    const clearConsumedTimers = (output, ledger, dueThreads, dueEntities, nowMinutes) => {
        if (!isFiniteNum(nowMinutes)) return output;
        const out = output && typeof output === 'object' ? output : emptyOutput();
        const closedIds = new Set((out.closedThreads || []).map(c => c && c.id).filter(Boolean));
        const existingChanges = Array.isArray(out.stateChanges) ? out.stateChanges.slice() : [];
        const newThreads = Array.isArray(out.newThreads) ? out.newThreads : [];
        const updatedThreadPatches = new Map();
        for (const sc of existingChanges) {
            if (sc && sc.kind === 'thread' && sc.id && sc.patch && typeof sc.patch === 'object') {
                updatedThreadPatches.set(sc.id, sc.patch);
            }
        }
        const newThreadMap = new Map(newThreads.filter(t => t && t.id).map(t => [t.id, t]));
        const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
        const closedStatus = new Set(['resolved', 'expired', 'abandoned']);

        for (const t of normalizeDueList(dueThreads)) {
            if (!t || !t.id || closedIds.has(t.id) || CLOSED_THREAD_STATUSES.has(t.status)) continue;
            const scPatch = updatedThreadPatches.get(t.id);
            const nt = newThreadMap.get(t.id);
            if ((scPatch && closedStatus.has(scPatch.status)) || (nt && closedStatus.has(nt.status))) continue;
            const clearPatch = {};
            for (const key of ['dueAt', 'nextActionAt']) {
                const cur = toInt(t[key], null);
                if (cur === null || cur > nowMinutes) continue;
                const modelTouched = (scPatch && hasOwn(scPatch, key)) || (nt && hasOwn(nt, key));
                if (!modelTouched) clearPatch[key] = null;
            }
            if (Object.keys(clearPatch).length) {
                if (scPatch) Object.assign(scPatch, clearPatch);
                else existingChanges.push({ kind: 'thread', id: t.id, patch: { ...clearPatch, lastActionAt: nowMinutes } });
            }
        }

        const existingChecks = Array.isArray(out.nextChecks) ? out.nextChecks.slice() : [];
        const checkedEntityIds = new Set(existingChecks.map(n => n && n.entityId).filter(Boolean));
        const entityPatches = new Map();
        for (const sc of existingChanges) {
            if (sc && sc.kind === 'entity' && sc.id && sc.patch && typeof sc.patch === 'object') {
                entityPatches.set(sc.id, sc.patch);
            }
        }
        for (const e of normalizeDueList(dueEntities)) {
            if (!e || !e.id) continue;
            const ep = entityPatches.get(e.id);
            const nextCheckAt = toInt(e.nextCheckAt, null);
            if (nextCheckAt !== null && nextCheckAt <= nowMinutes && !checkedEntityIds.has(e.id) && !(ep && hasOwn(ep, 'nextCheckAt'))) {
                existingChecks.push({ entityId: e.id, nextCheckAt: null, condition: '' });
                checkedEntityIds.add(e.id);
            }
            const deadline = toInt(e.deadline, null);
            if (deadline !== null && deadline <= nowMinutes && !(ep && hasOwn(ep, 'deadline'))) {
                if (ep) ep.deadline = null;
                else existingChanges.push({ kind: 'entity', id: e.id, patch: { deadline: null } });
            }
        }
        return { ...out, stateChanges: existingChanges, nextChecks: existingChecks };
    };

    const getPlayerLocationId = (ledger) => C.str(ledger?.player?.locationId, 64);

    const getConnectedSpaceIds = (ledger, locId) => {
        const set = new Set();
        if (!locId) return set;
        set.add(locId);
        const spaces = ledger?.spaces && typeof ledger.spaces === 'object' ? ledger.spaces : {};
        const current = spaces[locId];
        if (current) {
            if (current.parent) set.add(current.parent);
            if (Array.isArray(current.exits)) {
                for (const exit of current.exits) {
                    if (exit && exit.to) set.add(exit.to);
                }
            }
        }
        // 同 parent 的相邻空间或直接指向当前空间的出口也算近场候选
        Object.values(spaces).forEach(space => {
            if (!space || !space.id) return;
            if (current && current.parent && space.parent === current.parent) set.add(space.id);
            if (Array.isArray(space.exits) && space.exits.some(ex => ex && ex.to === locId)) {
                set.add(space.id);
            }
        });
        return set;
    };

    const collectThreadEntityIds = (ledger) => {
        const ids = new Set();
        const threads = ledger?.threads && typeof ledger.threads === 'object' ? ledger.threads : {};
        Object.values(threads).forEach(t => {
            if (!t || !ACTIVE_THREAD_STATUSES.has(t.status)) return;
            if (t.ownerId) ids.add(t.ownerId);
            if (t.targetId) ids.add(t.targetId);
            if (Array.isArray(t.participants)) {
                t.participants.forEach(p => { if (p) ids.add(p); });
            }
        });
        return ids;
    };

    const sortEntities = (list) => list.slice().sort((a, b) => {
        const pa = C.clampInt(a?.priority, 1, 5, 3);
        const pb = C.clampInt(b?.priority, 1, 5, 3);
        if (pb !== pa) return pb - pa;
        const na = toInt(a?.nextCheckAt, Number.MAX_SAFE_INTEGER);
        const nb = toInt(b?.nextCheckAt, Number.MAX_SAFE_INTEGER);
        if (na !== nb) return na - nb;
        return String(a?.id || '').localeCompare(String(b?.id || ''));
    });

    // 四级实体分级：near 近场详细 / active 活跃场外 / far 远场关键节点 / background 背景不建档案
    const rankEntitiesByTier = (ledger) => {
        const buckets = {
            near: [],
            active: [],
            far: [],
            background: []
        };
        const entities = ledger?.entities && typeof ledger.entities === 'object' ? ledger.entities : {};
        const playerLoc = getPlayerLocationId(ledger);
        const nearSpaces = getConnectedSpaceIds(ledger, playerLoc);
        const threadEntities = collectThreadEntityIds(ledger);

        Object.values(entities).forEach(raw => {
            if (!raw || typeof raw !== 'object' || !raw.id) return;
            const entity = raw;
            const baseTier = C.oneOf(entity.tier, C.ENTITY_TIERS, 'active');
            const sameOrNearSpace = Boolean(playerLoc && entity.locationId && nearSpaces.has(entity.locationId));
            const inActiveThread = threadEntities.has(entity.id);
            const hasActivePlan = Boolean(entity.goal || entity.plan || (Array.isArray(entity.needs) && entity.needs.length > 0) || isFiniteNum(entity.nextCheckAt));
            const priority = C.clampInt(entity.priority, 1, 5, 3);

            let resolvedTier = baseTier;
            if (sameOrNearSpace && (baseTier === 'near' || baseTier === 'active' || inActiveThread || priority >= 4)) {
                resolvedTier = 'near';
            } else if (baseTier === 'background' && !inActiveThread) {
                resolvedTier = 'background';
            } else if (baseTier === 'near') {
                // 声明为 near 但已不在近场时，只要有活跃线程或目标就维持 active，否则降为 far
                resolvedTier = (!playerLoc || !entity.locationId) ? 'near' : ((inActiveThread || hasActivePlan) ? 'active' : 'far');
            } else if (baseTier === 'active' || inActiveThread) {
                resolvedTier = (inActiveThread || hasActivePlan) ? 'active' : 'far';
            } else if (baseTier === 'far') {
                resolvedTier = 'far';
            } else {
                resolvedTier = priority >= 4 ? 'far' : 'background';
            }
            buckets[resolvedTier].push(entity);
        });

        buckets.near = sortEntities(buckets.near);
        buckets.active = sortEntities(buckets.active);
        buckets.far = sortEntities(buckets.far);
        buckets.background = sortEntities(buckets.background);
        return buckets;
    };

    const hasSignificantExtractorSignal = (extractResult) => {
        if (!extractResult || typeof extractResult !== 'object') return false;
        const actions = Array.isArray(extractResult.actions) ? extractResult.actions : [];
        const newThreads = Array.isArray(extractResult.threads) ? extractResult.threads : [];
        const spaceUpdates = Array.isArray(extractResult.spaceUpdates) ? extractResult.spaceUpdates : [];
        const entityUpdates = Array.isArray(extractResult.entityUpdates) ? extractResult.entityUpdates : [];
        const channelUpdates = Array.isArray(extractResult.channelUpdates) ? extractResult.channelUpdates : [];
        const facts = Array.isArray(extractResult.facts) ? extractResult.facts : [];
        const deviceUpdates = extractResult.deviceUpdates && typeof extractResult.deviceUpdates === 'object'
            ? Object.keys(extractResult.deviceUpdates).length > 0
            : false;
        // 注意：claims 与 wishes 是主观说法/愿望，本身不构成客观因果触发！
        return Boolean(
            actions.length > 0
            || newThreads.length > 0
            || spaceUpdates.length > 0
            || entityUpdates.length > 0
            || channelUpdates.length > 0
            || facts.length > 0
            || deviceUpdates
            || (extractResult.authorOverride && extractResult.authorOverride.isAuthorCommand === true)
        );
    };

    const isThreadTimedOut = (thread, nowMinutes) => {
        if (!thread || !ACTIVE_THREAD_STATUSES.has(thread.status)) return false;
        if (!isFiniteNum(nowMinutes)) return false;
        const maxWait = C.clampInt(thread.maxWaitMinutes, 0, 100800, 120);
        const anchor = toInt(thread.lastActionAt, null)
            ?? toInt(thread.dueAt, null)
            ?? toInt(thread.nextActionAt, null);
        if (anchor === null) return false;
        return (nowMinutes - anchor) >= maxWait && (
            thread.status === 'waiting'
            || thread.stage === 'waiting'
            || thread.stage === 'acted'
            || (toInt(thread.dueAt, null) !== null && nowMinutes >= toInt(thread.dueAt, null) + maxWait)
        );
    };

    const isThreadDue = (thread, nowMinutes) => {
        if (!thread || !ACTIVE_THREAD_STATUSES.has(thread.status)) return false;
        if (!isFiniteNum(nowMinutes)) return false;
        const dueAt = toInt(thread.dueAt, null);
        const nextActionAt = toInt(thread.nextActionAt, null);
        if (dueAt !== null && dueAt <= nowMinutes) return true;
        if (nextActionAt !== null && nextActionAt <= nowMinutes) return true;
        if (isThreadTimedOut(thread, nowMinutes)) return true;
        return false;
    };

    const isEntityDue = (entity, nowMinutes) => {
        if (!entity || typeof entity !== 'object') return false;
        if (!isFiniteNum(nowMinutes)) return false;
        const nextCheckAt = toInt(entity.nextCheckAt, null);
        if (nextCheckAt !== null && nextCheckAt <= nowMinutes) return true;
        const deadline = toInt(entity.deadline, null);
        if (deadline !== null && deadline <= nowMinutes) return true;
        return false;
    };

    // 纯 JS 确定性预筛：没有任何因果变化时直接返回 shouldRun: false（0 模型调用）
    const evaluateDeterministicTriggers = (ledger, options = {}) => {
        const opts = options && typeof options === 'object' ? options : {};
        const extractResult = unwrapExtractResult(opts.extractResult);
        const nowMinutes = resolveNowMinutes(ledger, opts.nowMinutes, opts.elapsedMinutes);
        const elapsedMinutes = resolveElapsedMinutes(opts.elapsedMinutes, ledger, nowMinutes);

        const threads = ledger?.threads && typeof ledger.threads === 'object' ? Object.values(ledger.threads) : [];
        const entities = ledger?.entities && typeof ledger.entities === 'object' ? Object.values(ledger.entities) : [];

        const dueThreads = [];
        const timedOutThreads = [];
        for (const t of threads) {
            if (!t || !ACTIVE_THREAD_STATUSES.has(t.status)) continue;
            const timedOut = isThreadTimedOut(t, nowMinutes);
            const due = isThreadDue(t, nowMinutes);
            if (due) dueThreads.push(t);
            if (timedOut) timedOutThreads.push(t);
        }

        const dueEntities = [];
        for (const e of entities) {
            if (!e || typeof e !== 'object') continue;
            if (isEntityDue(e, nowMinutes)) dueEntities.push(e);
        }

        const hasKeySignal = hasSignificantExtractorSignal(extractResult);
        const authorOverride = Boolean(extractResult?.authorOverride?.isAuthorCommand === true);
        const hasPendingTimeJump = elapsedMinutes >= 15;
        const hasActionableLongJump = elapsedMinutes >= 1440;
        const hasMotivatedEntities = entities.some(e => e && (
            Boolean(e.goal) || Boolean(e.plan) || (Array.isArray(e.needs) && e.needs.length > 0)
        ));
        const hasActiveThreads = threads.some(t => t && ACTIVE_THREAD_STATUSES.has(t.status));

        // 核心红线：玩家独处、没有约定/活跃线程、没有相关动机实体、没有待检查节点时，
        // 哪怕安静过了一整天也允许什么都不发生（shouldRun: false）。
        if (dueThreads.length === 0 && dueEntities.length === 0 && !hasKeySignal && !authorOverride) {
            if (!hasPendingTimeJump) {
                return {
                    shouldRun: false,
                    tier: 'N',
                    reason: 'no_causal_change',
                    dueThreads: [],
                    timedOutThreads: [],
                    dueEntities: [],
                    elapsedMinutes,
                    nowMinutes
                };
            }
            if (!hasActiveThreads && !hasMotivatedEntities) {
                return {
                    shouldRun: false,
                    tier: 'N',
                    reason: 'quiet_no_active_causes',
                    dueThreads: [],
                    timedOutThreads: [],
                    dueEntities: [],
                    elapsedMinutes,
                    nowMinutes
                };
            }
            // 有长跳转（>=1天）且存在动机实体/活跃线程时触发推进；否则若只是普通 <1天无到期无节点，也跳过
            if (!hasActionableLongJump) {
                return {
                    shouldRun: false,
                    tier: 'N',
                    reason: 'no_due_events',
                    dueThreads: [],
                    timedOutThreads: [],
                    dueEntities: [],
                    elapsedMinutes,
                    nowMinutes
                };
            }
        }

        let reason = 'causal_change';
        if (authorOverride) reason = 'author_override';
        else if (timedOutThreads.length > 0) reason = 'thread_timeout';
        else if (dueThreads.length > 0) reason = 'due_threads';
        else if (dueEntities.length > 0) reason = 'due_entities';
        else if (hasActionableLongJump) reason = 'long_time_skip';
        else if (hasKeySignal) reason = 'extractor_signal';

        const prelimTier = classifyComplexity({
            ledger,
            extractResult,
            elapsedMinutes,
            dueThreads,
            dueEntities,
            timedOutThreads,
            triggerReason: reason
        });

        return {
            shouldRun: prelimTier !== 'N',
            tier: prelimTier,
            reason: prelimTier === 'N' ? 'no_causal_change' : reason,
            dueThreads,
            timedOutThreads,
            dueEntities,
            elapsedMinutes,
            nowMinutes
        };
    };

    const countOverlappingParticipants = (threads) => {
        const seen = new Map();
        let overlap = false;
        for (const t of threads) {
            if (!t) continue;
            const ids = new Set();
            if (t.ownerId) ids.add(t.ownerId);
            if (t.targetId) ids.add(t.targetId);
            if (Array.isArray(t.participants)) t.participants.forEach(p => { if (p) ids.add(p); });
            for (const id of ids) {
                const count = (seen.get(id) || 0) + 1;
                seen.set(id, count);
                if (count >= 2) overlap = true;
            }
        }
        return overlap;
    };

    const collectSignalText = ({ extractResult, dueThreads, dueEntities }) => {
        const chunks = [];
        if (extractResult && typeof extractResult === 'object') {
            (extractResult.actions || []).forEach(a => chunks.push(typeof a === 'string' ? a : (a?.text || '')));
            (extractResult.facts || []).forEach(f => chunks.push(typeof f === 'string' ? f : (f?.text || '')));
            (extractResult.threads || []).forEach(t => {
                chunks.push(t?.title || '', t?.goal || '', t?.consequenceIfIgnored || '');
            });
            if (extractResult.authorOverride?.directive) chunks.push(extractResult.authorOverride.directive);
        }
        normalizeDueList(dueThreads).forEach(t => {
            chunks.push(t?.title || '', t?.goal || '', t?.consequenceIfIgnored || '');
        });
        normalizeDueList(dueEntities).forEach(e => {
            chunks.push(e?.goal || '', e?.plan || '', e?.nextCheckCondition || '');
        });
        return chunks.filter(Boolean).join('\n');
    };

    // 复杂度档位判断：N（0调用）/ S（极简整理）/ M（普通自主行动）/ L（复杂多方冲突或长跳）
    const classifyComplexity = (input = {}) => {
        const {
            ledger = null,
            extractResult: rawExtractResult = null,
            elapsedMinutes = 0,
            dueThreads = [],
            dueEntities = [],
            timedOutThreads = [],
            triggerReason = ''
        } = input && typeof input === 'object' ? input : {};
        const extractResult = unwrapExtractResult(rawExtractResult);

        const dueT = normalizeDueList(dueThreads);
        const dueE = normalizeDueList(dueEntities);
        const timedOut = normalizeDueList(timedOutThreads);
        const elapsed = isFiniteNum(elapsedMinutes) ? Math.max(0, Math.trunc(Number(elapsedMinutes))) : 0;
        const allThreads = ledger?.threads && typeof ledger.threads === 'object'
            ? Object.values(ledger.threads).filter(t => t && ACTIVE_THREAD_STATUSES.has(t.status))
            : [];
        const entities = ledger?.entities && typeof ledger.entities === 'object'
            ? Object.values(ledger.entities).filter(Boolean)
            : [];
        const hasMotivatedEntity = entities.some(e => Boolean(e.goal) || Boolean(e.plan) || (Array.isArray(e.needs) && e.needs.length > 0));
        const hasKeySignal = hasSignificantExtractorSignal(extractResult);
        const authorOverride = Boolean(extractResult?.authorOverride?.isAuthorCommand === true);

        // N 档：没有任何推进依据（若仅时间推进且 <1440 分钟，也无到期线程/实体/信号，仍为 N）
        const hasActionableLongJump = elapsed >= 1440 && (allThreads.length > 0 || hasMotivatedEntity);
        if (
            dueT.length === 0
            && dueE.length === 0
            && timedOut.length === 0
            && !hasKeySignal
            && !authorOverride
            && !hasActionableLongJump
        ) {
            return 'N';
        }

        const signalText = collectSignalText({ extractResult, dueThreads: dueT, dueEntities: dueE });
        const distinctParticipants = new Set();
        dueT.forEach(t => {
            if (t.ownerId) distinctParticipants.add(t.ownerId);
            if (t.targetId) distinctParticipants.add(t.targetId);
            if (Array.isArray(t.participants)) t.participants.forEach(p => { if (p) distinctParticipants.add(p); });
        });
        const highImportanceDue = dueT.some(t => C.clampInt(t.importance, 1, 5, 3) >= 5);
        const highEscalation = dueT.some(t => C.clampInt(t.escalationLevel, 0, 4, 0) >= 3);
        const manyInteractingThreads = dueT.length >= 4 && (countOverlappingParticipants(dueT) || distinctParticipants.size >= 3);
        const activeThreadsOverload = allThreads.length >= 4 && dueT.length >= 4 && countOverlappingParticipants(dueT);

        // L 档条件
        if (
            elapsed >= 1440
            || manyInteractingThreads
            || activeThreadsOverload
            || highImportanceDue
            || highEscalation
            || L_TIER_ACTION_RE.test(signalText)
            || triggerReason === 'multi_party_conflict'
            || triggerReason === 'major_event'
            || triggerReason === 'long_time_skip'
        ) {
            return 'L';
        }

        // S 档：极简单日常事务整理、设备状态微调或轻微事实记录
        const hasOnlySimpleSignals = Boolean(
            dueT.length === 0
            && timedOut.length === 0
            && dueE.length === 0
            && !authorOverride
            && !(extractResult?.threads && extractResult.threads.length > 0)
            && !(extractResult?.entityUpdates && extractResult.entityUpdates.length > 0)
            && !(extractResult?.spaceUpdates && extractResult.spaceUpdates.length > 0)
            && !M_TIER_ACTION_RE.test(signalText)
            && (
                (extractResult?.actions && extractResult.actions.length > 0 && S_TIER_ACTION_RE.test(signalText))
                || (extractResult?.facts && extractResult.facts.length > 0)
                || (extractResult?.channelUpdates && extractResult.channelUpdates.length > 0)
                || (extractResult?.deviceUpdates && Object.keys(extractResult.deviceUpdates).length > 0)
            )
        );
        if (hasOnlySimpleSignals) return 'S';

        // M 档条件：普通自主行动、到期事务、超时替代方案、实体检查、日常互动
        if (
            dueT.length > 0
            || timedOut.length > 0
            || dueE.length > 0
            || authorOverride
            || (extractResult?.threads && extractResult.threads.length > 0)
            || M_TIER_ACTION_RE.test(signalText)
            || (extractResult?.entityUpdates && extractResult.entityUpdates.length > 0)
            || (extractResult?.spaceUpdates && extractResult.spaceUpdates.length > 0)
        ) {
            return 'M';
        }

        // 其余有明确行动信号的情况默认 M（保守不漏掉因果）
        return hasKeySignal ? 'M' : 'N';
    };

    // 按实体分级压缩摘要，严格服务于输入预算
    const formatEntityCompact = (entity, tier) => {
        if (!entity) return null;
        if (tier === 'background') return null; // background 不建档案
        if (tier === 'far') {
            return {
                id: entity.id,
                name: entity.name,
                role: entity.role || undefined,
                locationId: entity.locationId || undefined,
                goal: entity.goal || undefined,
                nextCheckAt: entity.nextCheckAt
            };
        }
        if (tier === 'active') {
            return {
                id: entity.id,
                name: entity.name,
                role: entity.role || undefined,
                locationId: entity.locationId || undefined,
                activity: entity.activity || undefined,
                goal: entity.goal || undefined,
                needs: Array.isArray(entity.needs) && entity.needs.length ? entity.needs.slice(0, 3) : undefined,
                availability: entity.availability !== 'normal' ? entity.availability : undefined,
                deadline: entity.deadline,
                nextCheckAt: entity.nextCheckAt,
                knownAddresses: Array.isArray(entity.knownAddresses) && entity.knownAddresses.length ? entity.knownAddresses.slice(0, 4) : undefined,
                keyIds: Array.isArray(entity.keyIds) && entity.keyIds.length ? entity.keyIds.slice(0, 4) : undefined
            };
        }
        // near：详细
        return {
            id: entity.id,
            name: entity.name,
            role: entity.role || undefined,
            locationId: entity.locationId || undefined,
            activity: entity.activity || undefined,
            goal: entity.goal || undefined,
            plan: entity.plan || undefined,
            needs: Array.isArray(entity.needs) && entity.needs.length ? entity.needs.slice(0, 5) : undefined,
            mood: entity.mood || undefined,
            health: entity.health || undefined,
            availability: entity.availability,
            deadline: entity.deadline,
            channels: Array.isArray(entity.channels) && entity.channels.length ? entity.channels.slice(0, 6) : undefined,
            knownContactIds: Array.isArray(entity.knownContactIds) && entity.knownContactIds.length ? entity.knownContactIds.slice(0, 8) : undefined,
            knownAddresses: Array.isArray(entity.knownAddresses) && entity.knownAddresses.length ? entity.knownAddresses.slice(0, 6) : undefined,
            keyIds: Array.isArray(entity.keyIds) && entity.keyIds.length ? entity.keyIds.slice(0, 6) : undefined,
            relations: entity.relations && Object.keys(entity.relations).length ? entity.relations : undefined,
            knownFacts: Array.isArray(entity.knownFacts) && entity.knownFacts.length ? entity.knownFacts.slice(-5).map(f => f.text) : undefined,
            beliefs: Array.isArray(entity.beliefs) && entity.beliefs.length ? entity.beliefs.slice(-4).map(b => b.text) : undefined,
            nextCheckAt: entity.nextCheckAt,
            nextCheckCondition: entity.nextCheckCondition || undefined
        };
    };

    const formatThreadCompact = (t) => ({
        id: t.id,
        title: t.title,
        origin: t.origin,
        ownerId: t.ownerId || undefined,
        targetId: t.targetId || undefined,
        participants: Array.isArray(t.participants) && t.participants.length ? t.participants : undefined,
        goal: t.goal || undefined,
        dueAt: t.dueAt,
        stage: t.stage,
        status: t.status,
        alternatives: Array.isArray(t.alternatives) && t.alternatives.length ? t.alternatives : undefined,
        lastActionAt: t.lastActionAt,
        nextActionAt: t.nextActionAt,
        escalationLevel: t.escalationLevel,
        maxWaitMinutes: t.maxWaitMinutes,
        consequenceIfIgnored: t.consequenceIfIgnored || undefined,
        importance: t.importance
    });

    const formatSpaceCompact = (space) => ({
        id: space.id,
        name: space.name,
        parent: space.parent || undefined,
        doorState: space.doorState,
        soundInsulation: space.soundInsulation,
        visibility: space.visibility,
        keyHolders: Array.isArray(space.keyHolders) && space.keyHolders.length ? space.keyHolders.slice(0, 6) : undefined,
        addressKnownBy: Array.isArray(space.addressKnownBy) && space.addressKnownBy.length ? space.addressKnownBy.slice(0, 6) : undefined,
        exits: Array.isArray(space.exits) ? space.exits.slice(0, 6).map(e => ({
            to: e.to,
            travelMinutes: e.travelMinutes,
            doorState: e.doorState,
            soundInsulation: e.soundInsulation
        })) : undefined
    });

    const stripUndefinedDeep = (obj) => {
        if (Array.isArray(obj)) return obj.map(stripUndefinedDeep).filter(x => x !== undefined);
        if (!obj || typeof obj !== 'object') return obj;
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
            if (v === undefined || v === null || v === '') continue;
            if (Array.isArray(v) && v.length === 0) continue;
            if (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) continue;
            out[k] = stripUndefinedDeep(v);
        }
        return out;
    };

    const SYSTEM_PROMPT_LINES = [
        '你是活世界后台因果推演引擎。只输出严格JSON，绝不写RP正文、旁白或解释。',
        '硬规则：',
        '1. 人物按生理/日常/社交/目标/环境/社会系统行动，不必围绕玩家；独处无事可保持安静。',
        '2. 日常行为（做饭/上学/工作/休息）可合理补全，无需事事伏笔；禁止凭空造失散亲人、重大事故、陌生人知住址或无因强烈感情。',
        '3. 有目标NPC有替代方案与机会成本；不回应不等于无限等待，超时可改选替代方案、改期、放弃或过期，拒绝固定套路打扰。',
        '4. NPC间可独立交流、建立关系或产生误会，不必经过玩家。',
        '5. 严禁强行制造巧合或冲突；无因果依据时返回空数组。',
        '6. 遵守物理与信息边界：入室须知住址且符合门锁/钥匙条件；声音受隔音影响；获知新信息必带来源(seen/heard/told/message/public/inferred/special/initial)。',
        '7. 玩家claims与wishes不是客观事实，不得直接改写世界真相。',
        '输出JSON字段：stateChanges,newThreads,closedThreads,worldEvents,nextChecks。',
        '每条worldEvent须含：id,at,text,perceptText(无剧透客观可感句),channel,origin,sourceId,targetId,locationId,visibility,intensity,canWake,threadId,participants,knowledgeTransfers([{entityId,fact,source}])。',
        'closedThreads每项:{id,status(resolved|abandoned|expired),reason}；nextChecks每项:{entityId,nextCheckAt,condition}；stateChanges每项:{kind,id,patch}。'
    ];

    const buildSystemPrompt = (precision, tier) => {
        const pNote = precision === 'eco'
            ? '当前模拟精度 eco：只推演最关键的到期因果变化，避免冗余细节。'
            : precision === 'detailed'
                ? '当前模拟精度 detailed：可更细腻记录空间状态、微弱可感线索与人物日常推进，但不得提高冲突或打扰频率。'
                : '当前模拟精度 standard：保持自然平衡的因果推演粒度，不得无故制造事件。';
        const tNote = `当前推演档位：${tier}。`;
        return `${SYSTEM_PROMPT_LINES.join('\n')}\n${pNote}\n${tNote}`;
    };

    const truncateToTokenBudget = (text, maxTokens) => {
        const raw = String(text || '');
        if (!raw || maxTokens <= 0) return '';
        if (C.estimateTokens(raw) <= maxTokens) return raw;
        let lo = 0;
        let hi = raw.length;
        while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (C.estimateTokens(raw.slice(0, mid)) <= maxTokens) lo = mid;
            else hi = mid - 1;
        }
        return raw.slice(0, lo);
    };

    const buildEngineMessages = (input = {}) => {
        const {
            ledger = null,
            extractResult: rawExtractResult = null,
            elapsedMinutes = 0,
            dueThreads = [],
            dueEntities = [],
            precision = 'standard',
            characterSummary = '',
            worldBookSummary = '',
            budgetInputTokens = C.DEFAULT_BUDGET.maxBgInputTokens,
            tier = 'M'
        } = input && typeof input === 'object' ? input : {};
        const extractResult = unwrapExtractResult(rawExtractResult);

        const budget = C.clampInt(budgetInputTokens, 200, 6000, C.DEFAULT_BUDGET.maxBgInputTokens);
        const normPrecision = C.oneOf(precision, C.PRECISION_MODES, 'standard');
        const normTier = C.oneOf(tier, C.MODEL_TIERS, 'M');
        const systemContent = buildSystemPrompt(normPrecision, normTier);

        const ranked = rankEntitiesByTier(ledger);
        const playerLoc = getPlayerLocationId(ledger);
        const nearSpaces = getConnectedSpaceIds(ledger, playerLoc);
        const dueThreadIds = new Set(normalizeDueList(dueThreads).map(t => t?.id).filter(Boolean));
        const dueEntityIds = new Set(normalizeDueList(dueEntities).map(e => e?.id).filter(Boolean));

        const spacesAll = ledger?.spaces && typeof ledger.spaces === 'object' ? ledger.spaces : {};
        const relevantSpaces = Object.values(spacesAll)
            .filter(s => s && (nearSpaces.has(s.id) || normalizeDueList(dueEntities).some(e => e?.locationId === s.id)))
            .slice(0, 6)
            .map(formatSpaceCompact);

        const nearLimit = normPrecision === 'eco' ? 2 : (normPrecision === 'detailed' ? 6 : 4);
        const activeLimit = normPrecision === 'eco' ? 3 : (normPrecision === 'detailed' ? 8 : 6);
        const farLimit = normPrecision === 'eco' ? 3 : (normPrecision === 'detailed' ? 8 : 6);

        const payload = stripUndefinedDeep({
            clock: ledger?.clock ? {
                storyMinutes: ledger.clock.storyMinutes,
                label: ledger.clock.label,
                dayIndex: ledger.clock.dayIndex,
                partOfDay: ledger.clock.partOfDay,
                granularity: ledger.clock.granularity,
                calendarMode: ledger.clock.calendarMode
            } : undefined,
            elapsedMinutes: Math.max(0, toInt(elapsedMinutes, 0) || 0),
            player: ledger?.player ? {
                locationId: ledger.player.locationId,
                activity: ledger.player.activity,
                status: ledger.player.status,
                sleeping: ledger.player.sleeping,
                attentionFocused: ledger.player.attentionFocused,
                devices: ledger.player.devices,
                addressKnownBy: ledger.player.addressKnownBy
            } : undefined,
            spaces: relevantSpaces,
            entities: {
                near: ranked.near.slice(0, nearLimit).map(e => formatEntityCompact(e, 'near')).filter(Boolean),
                active: ranked.active.slice(0, activeLimit).map(e => formatEntityCompact(e, 'active')).filter(Boolean),
                far: ranked.far.slice(0, farLimit).map(e => formatEntityCompact(e, 'far')).filter(Boolean)
                // background 不建档案、不进入上下文
            },
            dueThreadIds: Array.from(dueThreadIds),
            dueEntityIds: Array.from(dueEntityIds),
            threads: {
                due: normalizeDueList(dueThreads).slice(0, 8).map(formatThreadCompact),
                otherActive: Object.values(ledger?.threads || {})
                    .filter(t => t && ACTIVE_THREAD_STATUSES.has(t.status) && !dueThreadIds.has(t.id))
                    .slice(0, normPrecision === 'eco' ? 3 : 6)
                    .map(t => ({ id: t.id, title: t.title, ownerId: t.ownerId, status: t.status, stage: t.stage, dueAt: t.dueAt }))
            },
            worldFacts: Array.isArray(ledger?.worldFacts) ? ledger.worldFacts.slice(-6).map(f => f.text) : undefined,
            recentEvents: Array.isArray(ledger?.eventsLog) ? ledger.eventsLog.slice(-4).map(e => ({ at: e.at, text: e.text })) : undefined,
            extract: extractResult ? {
                actions: extractResult.actions,
                facts: Array.isArray(extractResult.facts) ? extractResult.facts.slice(0, 6).map(f => typeof f === 'string' ? f : f.text) : undefined,
                // 明确标记为主观声明与愿望，供引擎区分而不作为事实
                playerClaimsNotFacts: extractResult.claims,
                playerWishesNotFacts: extractResult.wishes,
                timeIntent: extractResult.timeIntent,
                authorOverride: extractResult.authorOverride
            } : undefined,
            characterSummary: characterSummary ? truncateToTokenBudget(characterSummary, Math.min(200, Math.floor(budget * 0.14))) : undefined,
            worldBookSummary: worldBookSummary ? truncateToTokenBudget(worldBookSummary, Math.min(200, Math.floor(budget * 0.14))) : undefined
        });

        const systemPromptTokens = C.estimateTokens(systemContent);
        const wrapperOverhead = 30;
        let finalSystem = systemContent;
        let userBudget = budget - systemPromptTokens - wrapperOverhead;
        if (userBudget < 120) {
            userBudget = Math.max(40, Math.min(220, Math.floor(budget * 0.45)));
            finalSystem = truncateToTokenBudget(systemContent, Math.max(40, budget - userBudget));
        }

        const renderUser = (obj) => `请根据以下账本状态进行一次因果推演，只输出严格 JSON：\n${JSON.stringify(stripUndefinedDeep(obj))}`;
        let userContent = renderUser(payload);

        const shrinkSteps = [
            (p) => { delete p.recentEvents; },
            (p) => { delete p.worldBookSummary; },
            (p) => { delete p.characterSummary; },
            (p) => { if (p.threads) delete p.threads.otherActive; },
            (p) => { if (p.entities) delete p.entities.far; },
            (p) => { delete p.worldFacts; },
            (p) => { if (p.entities && Array.isArray(p.entities.active)) p.entities.active = p.entities.active.slice(0, 3); },
            (p) => { if (p.entities && Array.isArray(p.entities.near)) p.entities.near = p.entities.near.slice(0, 2); },
            (p) => { if (p.spaces) p.spaces = p.spaces.slice(0, 2); },
            (p) => { if (p.entities) delete p.entities.active; },
            (p) => {
                if (p.threads && Array.isArray(p.threads.due)) {
                    p.threads.due = p.threads.due.slice(0, 3).map(t => ({
                        id: t.id, title: t.title, ownerId: t.ownerId, status: t.status, dueAt: t.dueAt, alternatives: t.alternatives
                    }));
                }
            },
            (p) => {
                if (p.entities && Array.isArray(p.entities.near)) {
                    p.entities.near = p.entities.near.map(e => ({ id: e.id, name: e.name, locationId: e.locationId, goal: e.goal }));
                }
            }
        ];

        let idx = 0;
        while (C.estimateTokens(userContent) > userBudget && idx < shrinkSteps.length) {
            shrinkSteps[idx](payload);
            userContent = renderUser(payload);
            idx += 1;
        }
        if (C.estimateTokens(userContent) > userBudget) {
            userContent = truncateToTokenBudget(userContent, userBudget);
        }

        if (C.estimateTokens(finalSystem) + C.estimateTokens(userContent) > budget) {
            const availSys = Math.max(40, budget - C.estimateTokens(userContent));
            finalSystem = truncateToTokenBudget(finalSystem, availSys);
        }

        return [
            { role: 'system', content: finalSystem },
            { role: 'user', content: userContent }
        ];
    };

    // 纯 JS 兜底确定性结算：按 alternatives 推进，绝不无限等待，绝不自动制造强制敲门
    const settleDueThreadsDeterministic = (ledger, options = {}) => {
        const opts = options && typeof options === 'object' ? options : {};
        const nowMinutes = resolveNowMinutes(ledger, opts.nowMinutes, opts.elapsedMinutes);
        const rawDue = Array.isArray(opts.dueThreads)
            ? opts.dueThreads
            : Object.values(ledger?.threads || {}).filter(t => t && isThreadDue(t, nowMinutes));

        const stateChanges = [];
        const closedThreads = [];
        const worldEvents = [];
        const nextChecks = [];

        for (const thread of rawDue) {
            if (!thread || !thread.id || CLOSED_THREAD_STATUSES.has(thread.status)) continue;
            const timedOut = isFiniteNum(nowMinutes) && isThreadTimedOut(thread, nowMinutes);
            const pastDue = isFiniteNum(nowMinutes) && isFiniteNum(thread.dueAt) && nowMinutes >= Number(thread.dueAt);
            const nextDue = isFiniteNum(nowMinutes) && isFiniteNum(thread.nextActionAt) && nowMinutes >= Number(thread.nextActionAt);
            if (!timedOut && !pastDue && !nextDue) continue;

            const alts = Array.isArray(thread.alternatives) ? thread.alternatives.filter(Boolean) : [];
            const ownerEntity = thread.ownerId && ledger?.entities ? ledger.entities[thread.ownerId] : null;
            const locationId = C.str(ownerEntity?.locationId || ledger?.player?.locationId || '', 64);
            const isNextActionableOnly = nextDue && !timedOut && !pastDue;
            if (isNextActionableOnly && alts.length === 0) {
                stateChanges.push({ kind: 'thread', id: thread.id, patch: { nextActionAt: null, lastActionAt: nowMinutes } });
                continue;
            }
            if (alts.length > 0) {
                const chosen = C.str(alts[0], 80);
                const reason = timedOut
                    ? `等待超时未回应，按替代方案处理：${chosen}`
                    : `到达约定时间，按替代方案处理：${chosen}`;
                stateChanges.push({
                    kind: 'thread',
                    id: thread.id,
                    patch: {
                        status: 'resolved',
                        stage: 'alternative',
                        resolvedReason: reason,
                        lastActionAt: nowMinutes
                    }
                });
                closedThreads.push({
                    id: thread.id,
                    status: 'resolved',
                    reason
                });
                worldEvents.push({
                    id: C.makeId('ev', C.stableHash(`${thread.id}|alt|${nowMinutes ?? ''}`)),
                    at: nowMinutes,
                    text: `${ownerEntity?.name || thread.ownerId || '相关人物'}改用替代方案处理「${thread.title}」：${chosen}`,
                    perceptText: '',
                    channel: 'social',
                    origin: C.oneOf(thread.origin, C.NEED_SOURCES, 'daily'),
                    sourceId: thread.ownerId || 'world',
                    targetId: thread.targetId || '',
                    locationId,
                    threadId: thread.id,
                    participants: [thread.ownerId, thread.targetId].filter(Boolean),
                    intensity: 1,
                    canWake: false,
                    visibility: 'hidden',
                    knowledgeTransfers: thread.ownerId ? [{
                        entityId: thread.ownerId,
                        fact: `已改用替代方案处理「${thread.title}」：${chosen}`,
                        source: 'inferred'
                    }] : []
                });
            } else {
                const reason = timedOut
                    ? '超过最大等待时间且无替代方案，事务自然过期'
                    : '到达截止时间且无可用替代方案，事务自然过期';
                stateChanges.push({
                    kind: 'thread',
                    id: thread.id,
                    patch: {
                        status: 'expired',
                        stage: 'settled',
                        resolvedReason: reason,
                        lastActionAt: nowMinutes
                    }
                });
                closedThreads.push({
                    id: thread.id,
                    status: 'expired',
                    reason
                });
                worldEvents.push({
                    id: C.makeId('ev', C.stableHash(`${thread.id}|exp|${nowMinutes ?? ''}`)),
                    at: nowMinutes,
                    text: `事务「${thread.title}」因未获回应且无替代方案而自然过期`,
                    perceptText: '',
                    channel: 'social',
                    origin: C.oneOf(thread.origin, C.NEED_SOURCES, 'daily'),
                    sourceId: thread.ownerId || 'world',
                    targetId: thread.targetId || '',
                    locationId,
                    threadId: thread.id,
                    participants: [thread.ownerId, thread.targetId].filter(Boolean),
                    intensity: 1,
                    canWake: false,
                    visibility: 'hidden',
                    knowledgeTransfers: thread.ownerId ? [{
                        entityId: thread.ownerId,
                        fact: `事务「${thread.title}」已过期`,
                        source: 'inferred'
                    }] : []
                });
            }

            if (thread.ownerId && ownerEntity && isFiniteNum(ownerEntity.nextCheckAt) && Number(ownerEntity.nextCheckAt) <= nowMinutes) {
                nextChecks.push({
                    entityId: thread.ownerId,
                    nextCheckAt: null,
                    condition: ''
                });
            }
            if (thread.ownerId && ownerEntity && isFiniteNum(ownerEntity.deadline) && Number(ownerEntity.deadline) <= nowMinutes) {
                stateChanges.push({ kind: 'entity', id: thread.ownerId, patch: { deadline: null } });
            }
        }

        // 若有非线程绑定的到期实体，顺带清空或保持静默，避免下轮死循环触发
        const rawDueEntities = Array.isArray(opts.dueEntities)
            ? opts.dueEntities
            : Object.values(ledger?.entities || {}).filter(e => e && isEntityDue(e, nowMinutes));
        for (const entity of rawDueEntities) {
            if (!entity || !entity.id) continue;
            if (!nextChecks.some(n => n.entityId === entity.id) && isFiniteNum(entity.nextCheckAt) && Number(entity.nextCheckAt) <= nowMinutes) {
                nextChecks.push({ entityId: entity.id, nextCheckAt: null, condition: '' });
            }
            if (isFiniteNum(entity.deadline) && Number(entity.deadline) <= nowMinutes) {
                stateChanges.push({ kind: 'entity', id: entity.id, patch: { deadline: null } });
            }
        }

        return C.validateEngineOutput({
            stateChanges,
            newThreads: [],
            closedThreads,
            worldEvents,
            nextChecks
        });
    };

    const pickCallback = (tier, callbacks) => {
        const { callSmallModel, callMediumModel, callStrongModel } = callbacks;
        const map = {
            S: [
                { fn: callSmallModel, usedTier: 'S' },
                { fn: callMediumModel, usedTier: 'M' },
                { fn: callStrongModel, usedTier: 'L' }
            ],
            M: [
                { fn: callMediumModel, usedTier: 'M' },
                { fn: callStrongModel, usedTier: 'L' },
                { fn: callSmallModel, usedTier: 'S' }
            ],
            L: [
                { fn: callStrongModel, usedTier: 'L' },
                { fn: callMediumModel, usedTier: 'M' },
                { fn: callSmallModel, usedTier: 'S' }
            ]
        };
        const order = map[tier] || map.M;
        for (const cand of order) {
            if (typeof cand.fn === 'function') return cand;
        }
        return null;
    };

    const sanitizeKnowledgeTransfers = (worldEvents) => worldEvents.map(ev => {
        const transfers = Array.isArray(ev.knowledgeTransfers) ? ev.knowledgeTransfers : [];
        const cleanedTransfers = transfers
            .filter(k => k && typeof k === 'object' && C.str(k.entityId, 64) && C.str(k.fact || k.factText || k.text, 160))
            .map(k => {
                const fact = C.str(k.fact || k.factText || k.text, 160);
                const out = {
                    entityId: C.str(k.entityId, 64),
                    fact,
                    factText: fact,
                    source: C.oneOf(k.source, C.INFO_SOURCES, 'inferred')
                };
                if (C.str(k.sourceEntityId, 64)) out.sourceEntityId = C.str(k.sourceEntityId, 64);
                if (k.asBelief === true || out.source === 'inferred') out.asBelief = true;
                return out;
            });
        return {
            ...ev,
            knowledgeTransfers: cleanedTransfers
        };
    });

    const parseModelResponse = (resp) => {
        if (resp && typeof resp === 'object' && !Array.isArray(resp)) {
            if (typeof resp.content === 'string') return { text: resp.content, usage: resp.usage || null };
            if (typeof resp.text === 'string') return { text: resp.text, usage: resp.usage || null };
            if (typeof resp.output === 'string') return { text: resp.output, usage: resp.usage || null };
            // 若回调直接返回了结构化结果对象
            if (
                'stateChanges' in resp
                || 'worldEvents' in resp
                || 'newThreads' in resp
                || 'closedThreads' in resp
                || 'nextChecks' in resp
            ) {
                return { parsed: resp, text: JSON.stringify(resp), usage: resp.usage || null };
            }
        }
        return { text: typeof resp === 'string' ? resp : '', usage: null };
    };

    const runStep = async (input = {}) => {
        const opts = input && typeof input === 'object' ? input : {};
        const ledger = opts.ledger || C.createEmptyLedger('');
        const extractResult = unwrapExtractResult(opts.extractResult);
        const precision = C.oneOf(opts.precision, C.PRECISION_MODES, 'standard');
        const budgetInputTokens = C.clampInt(opts.budgetInputTokens, 200, 6000, C.DEFAULT_BUDGET.maxBgInputTokens);
        const budgetOutputTokens = C.clampInt(opts.budgetOutputTokens, 100, 2000, C.DEFAULT_BUDGET.maxBgOutputTokens);
        const nowMinutes = resolveNowMinutes(ledger, opts.nowMinutes, opts.elapsedMinutes);
        const elapsedMinutes = resolveElapsedMinutes(opts.elapsedMinutes, ledger, nowMinutes);
        const forcedTier = opts.forceTier && ['N', 'S', 'M', 'L'].includes(opts.forceTier) ? opts.forceTier : '';

        let trigger;
        try {
            trigger = evaluateDeterministicTriggers(ledger, {
                extractResult,
                elapsedMinutes,
                nowMinutes
            });
        } catch (err) {
            return C.makeResult(true, emptyOutput(), '', {
                tier: 'N',
                usedModel: false,
                skipped: true,
                degraded: true,
                error: C.str(err?.message || err, 160),
                reason: 'trigger_error',
                inputTokens: 0,
                outputTokens: 0,
                dueThreadIds: [],
                dueEntityIds: []
            });
        }

        const dueThreads = trigger.dueThreads || [];
        const dueEntities = trigger.dueEntities || [];
        const dueThreadIds = dueThreads.map(t => t.id).filter(Boolean);
        const dueEntityIds = dueEntities.map(e => e.id).filter(Boolean);

        // forceTier === 'N' 或确定性判断无需运行 → 0 模型调用
        if (forcedTier === 'N' || (!forcedTier && !trigger.shouldRun)) {
            return C.makeResult(true, emptyOutput(), '', {
                tier: 'N',
                usedModel: false,
                skipped: true,
                reason: forcedTier === 'N' ? 'forced_skip' : (trigger.reason || 'no_causal_change'),
                inputTokens: 0,
                outputTokens: 0,
                dueThreadIds,
                dueEntityIds
            });
        }

        const targetTier = forcedTier || (trigger.tier && trigger.tier !== 'N'
            ? trigger.tier
            : classifyComplexity({
                ledger,
                extractResult,
                elapsedMinutes,
                dueThreads,
                dueEntities,
                timedOutThreads: trigger.timedOutThreads,
                triggerReason: trigger.reason
            }));

        if (targetTier === 'N') {
            return C.makeResult(true, emptyOutput(), '', {
                tier: 'N',
                usedModel: false,
                skipped: true,
                reason: 'no_causal_change',
                inputTokens: 0,
                outputTokens: 0,
                dueThreadIds,
                dueEntityIds
            });
        }

        const selected = pickCallback(targetTier, {
            callSmallModel: opts.callSmallModel,
            callMediumModel: opts.callMediumModel,
            callStrongModel: opts.callStrongModel
        });

        // 无任何可用模型回调 → 纯 JS 确定性超时结算
        if (!selected) {
            const detOut = settleDueThreadsDeterministic(ledger, { dueThreads, dueEntities, nowMinutes });
            return C.makeResult(true, detOut, '', {
                tier: targetTier,
                usedModel: false,
                skipped: false,
                reason: trigger.reason || 'deterministic_fallback',
                inputTokens: 0,
                outputTokens: 0,
                dueThreadIds,
                dueEntityIds
            });
        }

        // 严格预算校验：同时避免把 system 切到无法保留核心 JSON 契约的程度
        const messages = buildEngineMessages({
            ledger,
            extractResult,
            elapsedMinutes,
            dueThreads,
            dueEntities,
            precision,
            characterSummary: opts.characterSummary,
            worldBookSummary: opts.worldBookSummary,
            budgetInputTokens,
            tier: selected.usedTier
        });
        const inputTokens = C.estimateTokens(messages.map(m => m.content).join('\n'));

        try {
            const rawResponse = await selected.fn({
                messages,
                tier: selected.usedTier,
                maxTokens: budgetOutputTokens,
                temperature: 0.2,
                responseFormat: 'json',
                signal: opts.signal
            });
            const { parsed: preParsed, text, usage } = parseModelResponse(rawResponse);
            const parsed = preParsed || C.extractLooseJson(text);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                const detOut = settleDueThreadsDeterministic(ledger, { dueThreads, dueEntities, nowMinutes });
                return C.makeResult(true, detOut, '', {
                    tier: selected.usedTier,
                    requestedTier: targetTier,
                    usedModel: true,
                    skipped: false,
                    degraded: true,
                    error: 'invalid_json_output',
                    reason: trigger.reason || 'degraded_invalid_json',
                    inputTokens: C.clampInt(usage?.inputTokens ?? usage?.prompt_tokens, 0, 1e6, inputTokens),
                    outputTokens: C.clampInt(usage?.outputTokens ?? usage?.completion_tokens, 0, 1e6, C.estimateTokens(text)),
                    dueThreadIds,
                    dueEntityIds
                });
            }

            const validated = clearConsumedTimers(C.validateEngineOutput(parsed), ledger, dueThreads, dueEntities, nowMinutes);
            validated.worldEvents = sanitizeKnowledgeTransfers(validated.worldEvents);

            return C.makeResult(true, validated, '', {
                tier: selected.usedTier,
                requestedTier: targetTier,
                usedModel: true,
                skipped: false,
                degraded: false,
                reason: trigger.reason || 'model_step',
                inputTokens: C.clampInt(usage?.inputTokens ?? usage?.prompt_tokens, 0, 1e6, inputTokens),
                outputTokens: C.clampInt(usage?.outputTokens ?? usage?.completion_tokens, 0, 1e6, C.estimateTokens(text)),
                dueThreadIds,
                dueEntityIds
            });
        } catch (err) {
            const detOut = settleDueThreadsDeterministic(ledger, { dueThreads, dueEntities, nowMinutes });
            return C.makeResult(true, detOut, '', {
                tier: selected.usedTier,
                requestedTier: targetTier,
                usedModel: true,
                skipped: false,
                degraded: true,
                error: C.str(err?.message || err || 'model_call_failed', 180),
                reason: trigger.reason || 'degraded_model_error',
                inputTokens,
                outputTokens: 0,
                dueThreadIds,
                dueEntityIds
            });
        }
    };

    return Object.freeze({
        classifyComplexity,
        evaluateDeterministicTriggers,
        buildEngineMessages,
        runStep,
        settleDueThreadsDeterministic,
        rankEntitiesByTier
    });
});
