// RP Hub 活世界引擎 · 感知与认知过滤模块（路线 4 · 纯 JS，零外部依赖）
// 依赖共享契约 world-ledger-contract.js（Node 通过 require，浏览器通过 window.RPHubWorldContract）。
// 遵循 UMD 风格：浏览器挂载 window.RPHubWorldPerception，Node 测试可直接 require。
(function (root, factory) {
    const contract = (typeof module === 'object' && module.exports && typeof require === 'function')
        ? require('./world-ledger-contract.js')
        : (root && root.RPHubWorldContract);
    const api = factory(contract);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root && typeof root === 'object') root.RPHubWorldPerception = api;
})(typeof window !== 'undefined' ? window : globalThis, function (C) {
    'use strict';

    if (!C || typeof C !== 'object') {
        throw new Error('RPHubWorldContract is required by RPHubWorldPerception');
    }

    const INSULATION_ATTENUATION = Object.freeze({
        none: 0,
        low: 0.4,
        medium: 0.8,
        high: 1.6
    });

    const DOOR_ATTENUATION = Object.freeze({
        none: 0,
        open: 0,
        broken: 0.1,
        closed: 0.5,
        locked: 0.6
    });

    const DOOR_RESTRICT_RANK = Object.freeze({
        none: 0,
        broken: 0,
        open: 0,
        closed: 1,
        locked: 2
    });

    const INSULATION_RANK = Object.freeze({
        none: 0,
        low: 1,
        medium: 2,
        high: 3
    });

    const VISIBILITY_RANK = Object.freeze({
        clear: 0,
        partial: 1,
        blocked: 2
    });

    const GENERIC_DIGITAL_CHANNELS = new Set(['', 'message', 'digital']);
    const NON_DOOR_VIAS = new Set(['window', 'glass_door', 'balcony', 'vent', 'secret', 'arch', 'opening']);
    const SECRET_SPACE_TAGS = new Set(['hidden', 'secret']);
    const KNOCK_REGEX = /敲门|敲响|叩门|拍门|咚咚/;

    const SPOILER_TAG_INNER_RE = /心理|内心|动机|秘密|其实|后台|独白|os|OS|盘算|怀疑|担心|焦虑|害怕|打算|暗想|暗自|嫉妒|后悔|企图|算计/;
    const SPOILER_BRACKET_RE = /（([^（）]*)）|\(([^()]*)\)|【([^【】]*)】|\[([^\[\]]*)\]/g;
    const SPOILER_PREFIX_RE = /(?:^|[。！？!?\n;；]\s*)(?:隐藏心理|心理描写|心理活动|心理|内心独白|内心OS|内心想法|内心|隐藏动机|动机|秘密|后台备注|后台|心想|暗想|OS)\s*[:：][^。！？!?\n;；]*(?:[。！？!?\n;；]|$)/gi;
    const SPOILER_CLAUSE_RE = /(?:隐藏心理|心理描写|心理活动|内心独白|内心OS|内心想法|隐藏动机|后台备注|后台|其实[她他它对方]|暗自|暗暗|心里|内心|心中|心想|盘算|企图|试图|为了不让|早就知道|已经怀疑|觉得玩家|怀疑玩家|担心玩家|害怕玩家|认为玩家|打算趁|决定试探)/i;
    const INTERNAL_VERB_RE = /(?:她|他|它|对方|母亲|父亲|妈妈|爸爸|姐姐|哥哥|弟弟|妹妹|朋友|陌生人)\s*(?:内心|心里|心中|暗自|暗暗|其实|心想|觉得|认为|怀疑|担心|害怕|焦虑|嫉妒|后悔|盘算|打算|决定|企图)/;

    const round2 = (n) => Math.round(n * 100) / 100;
    const minuteOrNull = value => Number.isFinite(value) ? Math.trunc(value) : null;

    const getSpaces = (ledger) => (ledger && ledger.spaces && typeof ledger.spaces === 'object' ? ledger.spaces : {});
    const getEntities = (ledger) => (ledger && ledger.entities && typeof ledger.entities === 'object' ? ledger.entities : {});
    const getSpace = (ledger, spaceId) => {
        if (!spaceId) return null;
        const spaces = getSpaces(ledger);
        return Object.prototype.hasOwnProperty.call(spaces, spaceId) ? spaces[spaceId] : null;
    };

    const getEntity = (ledger, entityId) => {
        if (!entityId) return null;
        if (entityId === 'player') {
            return ledger && ledger.player && typeof ledger.player === 'object' ? ledger.player : null;
        }
        const entities = getEntities(ledger);
        return Object.prototype.hasOwnProperty.call(entities, entityId) ? entities[entityId] : null;
    };

    const listOf = (value) => (Array.isArray(value) ? value : []);

    const isSecretSpace = (space) => {
        if (!space) return false;
        return listOf(space.tags).some(t => SECRET_SPACE_TAGS.has(String(t || '').toLowerCase()));
    };

    const isNonDoorVia = (exit) => {
        const via = String(exit && exit.via ? exit.via : 'door').toLowerCase();
        return NON_DOOR_VIAS.has(via);
    };

    const isWindowLikeVia = (exit) => {
        const via = String(exit && exit.via ? exit.via : 'door').toLowerCase();
        return via === 'window' || via === 'glass_door';
    };

    const normalizeDoorState = (val, fallback = 'open') => C.oneOf(val, C.DOOR_STATES, fallback);

    const getEnterDoorState = (targetSpace, exit) => {
        const exitDoor = exit && exit.doorState !== undefined ? normalizeDoorState(exit.doorState, 'open') : 'open';
        if (exit && exit.doorState === 'broken') return 'broken';
        if (isNonDoorVia(exit)) return exitDoor;
        const targetDoor = targetSpace && targetSpace.doorState !== undefined
            ? normalizeDoorState(targetSpace.doorState, 'open')
            : 'open';
        return DOOR_RESTRICT_RANK[targetDoor] > DOOR_RESTRICT_RANK[exitDoor] ? targetDoor : exitDoor;
    };

    const getBarrierDoorState = (spaceA, spaceB, exit) => {
        const exitDoor = exit && exit.doorState !== undefined ? normalizeDoorState(exit.doorState, 'open') : 'open';
        if (exit && exit.doorState === 'broken') return 'broken';
        if (isNonDoorVia(exit)) return exitDoor;
        const candidates = [exitDoor];
        if (spaceA && spaceA.doorState !== undefined) candidates.push(normalizeDoorState(spaceA.doorState, 'open'));
        if (spaceB && spaceB.doorState !== undefined) candidates.push(normalizeDoorState(spaceB.doorState, 'open'));
        let worst = 'open';
        for (const st of candidates) {
            if (DOOR_RESTRICT_RANK[st] > DOOR_RESTRICT_RANK[worst]) worst = st;
        }
        return worst;
    };

    const getBarrierInsulation = (spaceA, spaceB, exit) => {
        const candidates = [];
        if (exit && C.SOUND_INSULATION.includes(exit.soundInsulation)) candidates.push(exit.soundInsulation);
        if (spaceA && C.SOUND_INSULATION.includes(spaceA.soundInsulation)) candidates.push(spaceA.soundInsulation);
        if (spaceB && C.SOUND_INSULATION.includes(spaceB.soundInsulation)) candidates.push(spaceB.soundInsulation);
        if (!candidates.length) return 'medium';
        let best = candidates[0];
        for (const ins of candidates) {
            if (INSULATION_RANK[ins] > INSULATION_RANK[best]) best = ins;
        }
        return best;
    };

    const getBarrierVisibility = (spaceA, spaceB, exit) => {
        const candidates = [];
        if (exit && C.VISIBILITY_MODES.includes(exit.visibility)) candidates.push(exit.visibility);
        if (spaceA && C.VISIBILITY_MODES.includes(spaceA.visibility)) candidates.push(spaceA.visibility);
        if (spaceB && C.VISIBILITY_MODES.includes(spaceB.visibility)) candidates.push(spaceB.visibility);
        if (!candidates.length) return 'partial';
        let worst = candidates[0];
        for (const v of candidates) {
            if (VISIBILITY_RANK[v] > VISIBILITY_RANK[worst]) worst = v;
        }
        return worst;
    };

    const hasKeyForSpace = (entityId, entity, space, exit) => {
        if (!entity || !space) return false;
        const keyIds = listOf(entity.keyIds);
        const keyHolders = listOf(space.keyHolders);
        const accessIds = listOf(space.accessEntityIds);
        if (keyHolders.includes(entityId) || accessIds.includes(entityId)) return true;
        const lockId = exit && exit.lockId ? String(exit.lockId) : '';
        if (lockId) {
            return keyIds.includes(lockId) || keyIds.includes(space.id);
        }
        return keyIds.includes(space.id) || keyIds.includes(`${space.id}_key`) || keyIds.includes(`key_${space.id}`);
    };

    const getParentChain = (ledger, space, maxDepth = 4) => {
        const chain = [];
        const visited = new Set();
        let cur = space;
        let depth = 0;
        while (cur && cur.parent && depth < maxDepth) {
            const parentId = String(cur.parent);
            if (!parentId || visited.has(parentId)) break;
            visited.add(parentId);
            const parentSpace = getSpace(ledger, parentId);
            chain.push({ id: parentId, space: parentSpace });
            cur = parentSpace;
            depth += 1;
        }
        return chain;
    };

    const knowsSpaceAddress = (ledger, entityId, entity, targetSpace) => {
        if (!entity || !targetSpace) return false;
        if (targetSpace.isPublic === true) return true;
        if (entity.locationId && entity.locationId === targetSpace.id) return true;

        const knownAddresses = listOf(entity.knownAddresses);
        if (knownAddresses.includes(targetSpace.id)) return true;
        if (listOf(targetSpace.addressKnownBy).includes(entityId)) return true;

        const player = ledger && ledger.player && typeof ledger.player === 'object' ? ledger.player : null;
        const playerAddrKnown = listOf(player && player.addressKnownBy).includes(entityId);
        const secret = isSecretSpace(targetSpace);

        if (!secret && player && player.locationId === targetSpace.id && playerAddrKnown) {
            return true;
        }

        const entitySpace = getSpace(ledger, entity.locationId);
        if (entitySpace && !secret) {
            if (targetSpace.parent && entitySpace.parent && targetSpace.parent === entitySpace.parent) {
                return true;
            }
            if (targetSpace.parent && targetSpace.parent === entitySpace.id) {
                return true;
            }
            if (entitySpace.parent && entitySpace.parent === targetSpace.id) {
                return true;
            }
        }

        if (!secret) {
            const parents = getParentChain(ledger, targetSpace);
            for (const p of parents) {
                if (knownAddresses.includes(p.id)) return true;
                if (p.space && listOf(p.space.addressKnownBy).includes(entityId)) return true;
                if (player && player.locationId === p.id && playerAddrKnown) return true;
                if (p.space && isSecretSpace(p.space)) break;
            }
        }

        return false;
    };

    const getNormalizedExit = (exit) => {
        if (!exit) return null;
        if (typeof exit === 'string') {
            return { to: exit, travelMinutes: 1, doorState: 'open', lockId: '', via: 'door', soundInsulation: 'medium', visibility: 'partial' };
        }
        if (typeof exit !== 'object' || !exit.to) return null;
        return {
            to: String(exit.to),
            travelMinutes: C.clampInt(exit.travelMinutes, 0, 14400, 1),
            doorState: normalizeDoorState(exit.doorState, 'open'),
            lockId: exit.lockId ? String(exit.lockId) : '',
            via: exit.via ? String(exit.via) : 'door',
            soundInsulation: C.SOUND_INSULATION.includes(exit.soundInsulation) ? exit.soundInsulation : undefined,
            visibility: C.VISIBILITY_MODES.includes(exit.visibility) ? exit.visibility : undefined
        };
    };

    const findDirectEdgeUndirected = (ledger, spaceAId, spaceBId) => {
        const spaceA = getSpace(ledger, spaceAId);
        const spaceB = getSpace(ledger, spaceBId);
        let best = null;
        if (spaceA) {
            for (const raw of listOf(spaceA.exits)) {
                const ex = getNormalizedExit(raw);
                if (ex && ex.to === spaceBId) {
                    const door = getBarrierDoorState(spaceA, spaceB, ex);
                    if (!best || DOOR_RESTRICT_RANK[door] < DOOR_RESTRICT_RANK[best.doorState]) {
                        best = { from: spaceAId, to: spaceBId, exit: ex, spaceA, spaceB, doorState: door };
                    }
                }
            }
        }
        if (spaceB) {
            for (const raw of listOf(spaceB.exits)) {
                const ex = getNormalizedExit(raw);
                if (ex && ex.to === spaceAId) {
                    const door = getBarrierDoorState(spaceA, spaceB, ex);
                    if (!best || DOOR_RESTRICT_RANK[door] < DOOR_RESTRICT_RANK[best.doorState]) {
                        best = { from: spaceBId, to: spaceAId, exit: ex, spaceA: spaceB, spaceB: spaceA, doorState: door };
                    }
                }
            }
        }
        return best;
    };

    const buildUndirectedAdjacency = (ledger) => {
        const spaces = getSpaces(ledger);
        const adj = Object.create(null);
        const ensure = (id) => {
            if (!adj[id]) adj[id] = [];
            return adj[id];
        };
        const addEdge = (a, b, exit) => {
            if (!a || !b || a === b) return;
            const list = ensure(a);
            if (!list.some(item => item.to === b && item.exit === exit)) {
                list.push({ to: b, exit });
            }
        };
        for (const [id, space] of Object.entries(spaces)) {
            if (!space || typeof space !== 'object') continue;
            ensure(id);
            for (const raw of listOf(space.exits)) {
                const ex = getNormalizedExit(raw);
                if (!ex) continue;
                addEdge(id, ex.to, ex);
                addEdge(ex.to, id, ex);
            }
        }
        return adj;
    };

    const findShortestUndirectedPath = (ledger, startId, goalId) => {
        if (!startId || !goalId) return null;
        if (startId === goalId) return [];
        const adj = buildUndirectedAdjacency(ledger);
        if (!adj[startId] || !adj[goalId]) return null;
        const visited = new Set([startId]);
        const queue = [{ id: startId, edges: [] }];
        while (queue.length) {
            const cur = queue.shift();
            const neighbors = adj[cur.id] || [];
            for (const n of neighbors) {
                if (visited.has(n.to)) continue;
                const nextEdges = cur.edges.concat([{
                    from: cur.id,
                    to: n.to,
                    exit: n.exit,
                    spaceA: getSpace(ledger, cur.id),
                    spaceB: getSpace(ledger, n.to)
                }]);
                if (n.to === goalId) return nextEdges;
                visited.add(n.to);
                queue.push({ id: n.to, edges: nextEdges });
            }
        }
        return null;
    };

    // 1. 物理可达性校验（BFS 路径、通行时间、门锁/钥匙、住址校验）
    const checkPhysicalReachability = (ledger, params = {}) => {
        const { entityId, targetLocationId } = params || {};
        const entity = getEntity(ledger, entityId);
        const targetSpace = getSpace(ledger, targetLocationId);

        if (!entity) {
            return {
                reachable: false,
                canEnter: false,
                canKnock: false,
                blockedReason: 'unknown_entity',
                path: [],
                travelMinutes: 0,
                hasKey: false,
                knowsAddress: false,
                doorState: 'none'
            };
        }
        if (!targetSpace) {
            return {
                reachable: false,
                canEnter: false,
                canKnock: false,
                blockedReason: 'unknown_space',
                path: [],
                travelMinutes: 0,
                hasKey: false,
                knowsAddress: false,
                doorState: 'none'
            };
        }

        const knowsAddress = knowsSpaceAddress(ledger, entityId, entity, targetSpace);
        const targetDoorFallback = targetSpace.doorState !== undefined
            ? normalizeDoorState(targetSpace.doorState, 'open')
            : 'none';
        const baseHasKey = hasKeyForSpace(entityId, entity, targetSpace, null);

        if (!knowsAddress) {
            return {
                reachable: false,
                canEnter: false,
                canKnock: false,
                blockedReason: 'unknown_address',
                path: [],
                travelMinutes: 0,
                hasKey: baseHasKey,
                knowsAddress: false,
                doorState: targetDoorFallback
            };
        }

        const startId = entity.locationId ? String(entity.locationId) : '';
        if (startId === targetLocationId) {
            return {
                reachable: true,
                canEnter: true,
                canKnock: false,
                blockedReason: '',
                path: [targetLocationId],
                travelMinutes: 0,
                hasKey: baseHasKey,
                knowsAddress: true,
                doorState: targetDoorFallback
            };
        }

        if (!startId || !getSpace(ledger, startId)) {
            return {
                reachable: false,
                canEnter: false,
                canKnock: false,
                blockedReason: 'no_path',
                path: [],
                travelMinutes: 0,
                hasKey: baseHasKey,
                knowsAddress: true,
                doorState: targetDoorFallback
            };
        }

        // Pass 1：仅穿过可通行边（未上锁或有钥匙）；终点门上锁无钥匙时允许抵达门口（canKnock: true）
        const visited = new Set([startId]);
        const queue = [{ id: startId, path: [startId], travelMinutes: 0 }];
        let lockedDoorHit = null;

        while (queue.length) {
            const cur = queue.shift();
            const curSpace = getSpace(ledger, cur.id);
            if (!curSpace) continue;

            for (const raw of listOf(curSpace.exits)) {
                const ex = getNormalizedExit(raw);
                if (!ex) continue;
                const nextSpace = getSpace(ledger, ex.to);
                if (!nextSpace) continue;

                const doorState = getEnterDoorState(nextSpace, ex);
                const keyForStep = hasKeyForSpace(entityId, entity, nextSpace, ex);
                const canPass = doorState !== 'locked' || keyForStep;
                const nextPath = cur.path.concat([ex.to]);
                const nextMinutes = cur.travelMinutes + ex.travelMinutes;

                if (ex.to === targetLocationId) {
                    if (canPass) {
                        return {
                            reachable: true,
                            canEnter: true,
                            canKnock: doorState !== 'none',
                            blockedReason: '',
                            path: nextPath,
                            travelMinutes: nextMinutes,
                            hasKey: keyForStep,
                            knowsAddress: true,
                            doorState
                        };
                    }
                    if (!lockedDoorHit || nextMinutes < lockedDoorHit.travelMinutes) {
                        lockedDoorHit = {
                            reachable: true,
                            canEnter: false,
                            canKnock: true,
                            blockedReason: 'door_locked',
                            path: nextPath,
                            travelMinutes: nextMinutes,
                            hasKey: false,
                            knowsAddress: true,
                            doorState
                        };
                    }
                    continue;
                }

                if (!canPass || visited.has(ex.to)) continue;
                visited.add(ex.to);
                queue.push({ id: ex.to, path: nextPath, travelMinutes: nextMinutes });
            }
        }

        if (lockedDoorHit) return lockedDoorHit;

        // Pass 2：忽略门锁排查是否存在被中途锁门阻断的拓扑路径
        const topoVisited = new Set([startId]);
        const topoQueue = [{ id: startId, path: [startId], travelMinutes: 0 }];
        while (topoQueue.length) {
            const cur = topoQueue.shift();
            const curSpace = getSpace(ledger, cur.id);
            if (!curSpace) continue;
            for (const raw of listOf(curSpace.exits)) {
                const ex = getNormalizedExit(raw);
                if (!ex || topoVisited.has(ex.to)) continue;
                const nextSpace = getSpace(ledger, ex.to);
                if (!nextSpace) continue;
                const nextPath = cur.path.concat([ex.to]);
                const nextMinutes = cur.travelMinutes + ex.travelMinutes;
                if (ex.to === targetLocationId) {
                    return {
                        reachable: false,
                        canEnter: false,
                        canKnock: false,
                        blockedReason: 'path_locked',
                        path: nextPath,
                        travelMinutes: nextMinutes,
                        hasKey: hasKeyForSpace(entityId, entity, nextSpace, ex),
                        knowsAddress: true,
                        doorState: 'locked'
                    };
                }
                topoVisited.add(ex.to);
                topoQueue.push({ id: ex.to, path: nextPath, travelMinutes: nextMinutes });
            }
        }

        return {
            reachable: false,
            canEnter: false,
            canKnock: false,
            blockedReason: 'no_path',
            path: [],
            travelMinutes: 0,
            hasKey: baseHasKey,
            knowsAddress: true,
            doorState: targetDoorFallback
        };
    };

    // 2. 数字联系方式与设备状态校验
    const checkDigitalReachability = (ledger, params = {}) => {
        const { entityId, targetId = 'player', channel = 'message' } = params || {};
        const sender = getEntity(ledger, entityId);
        const target = getEntity(ledger, targetId);

        if (!sender) {
            return { canSend: false, delivered: false, noticedImmediately: false, stage: 'occurred', reason: 'unknown_sender' };
        }
        if (!target) {
            return { canSend: false, delivered: false, noticedImmediately: false, stage: 'occurred', reason: 'unknown_target' };
        }

        if (entityId !== targetId) {
            const contacts = listOf(sender.knownContactIds);
            if (!contacts.includes(targetId)) {
                return { canSend: false, delivered: false, noticedImmediately: false, stage: 'occurred', reason: 'no_contact' };
            }
        }

        const reqChannel = String(channel || 'message').toLowerCase();
        const senderChannels = listOf(sender.channels).map(c => String(c || '').toLowerCase()).filter(Boolean);
        const targetChannels = listOf(target.channels).map(c => String(c || '').toLowerCase()).filter(Boolean);
        const isGeneric = GENERIC_DIGITAL_CHANNELS.has(reqChannel);

        if (senderChannels.length > 0 && targetChannels.length > 0) {
            if (isGeneric) {
                const overlap = senderChannels.some(c => targetChannels.includes(c));
                if (!overlap) {
                    return { canSend: false, delivered: false, noticedImmediately: false, stage: 'occurred', reason: 'channel_mismatch' };
                }
            } else if (!senderChannels.includes(reqChannel) || !targetChannels.includes(reqChannel)) {
                return { canSend: false, delivered: false, noticedImmediately: false, stage: 'occurred', reason: 'channel_mismatch' };
            }
        } else if (!isGeneric) {
            if ((senderChannels.length > 0 && !senderChannels.includes(reqChannel)) ||
                (targetChannels.length > 0 && !targetChannels.includes(reqChannel))) {
                return { canSend: false, delivered: false, noticedImmediately: false, stage: 'occurred', reason: 'channel_unavailable' };
            }
        }

        if (targetId === 'player') {
            const phone = (target.devices && target.devices.phone && typeof target.devices.phone === 'object')
                ? target.devices.phone
                : { powerOn: true, online: true, muted: false };
            if (phone.powerOn === false) {
                return { canSend: true, delivered: false, noticedImmediately: false, stage: 'generated', reason: 'phone_off' };
            }
            if (phone.online === false) {
                return { canSend: true, delivered: false, noticedImmediately: false, stage: 'generated', reason: 'phone_offline' };
            }
            if (phone.muted === true) {
                return { canSend: true, delivered: true, noticedImmediately: false, stage: 'arrived', reason: 'phone_muted' };
            }
            return { canSend: true, delivered: true, noticedImmediately: true, stage: 'perceivable', reason: 'delivered' };
        }

        const availability = String(target.availability || 'normal').toLowerCase();
        if (availability === 'offline' || availability === 'unreachable') {
            return { canSend: true, delivered: false, noticedImmediately: false, stage: 'generated', reason: 'target_offline' };
        }
        if (availability === 'busy' || availability === 'sleeping' || availability === 'muted') {
            return { canSend: true, delivered: true, noticedImmediately: false, stage: 'arrived', reason: 'target_busy' };
        }
        return { canSend: true, delivered: true, noticedImmediately: true, stage: 'perceivable', reason: 'delivered' };
    };

    // 3. 声音传播与听觉衰减评估
    const evaluateAudioPerception = (ledger, params = {}) => {
        const player = ledger && ledger.player && typeof ledger.player === 'object' ? ledger.player : null;
        const sourceLocationId = params && params.sourceLocationId ? String(params.sourceLocationId) : '';
        const targetLocationId = params && params.targetLocationId
            ? String(params.targetLocationId)
            : (player && player.locationId ? String(player.locationId) : '');
        const baseIntensity = C.clampInt(params && params.intensity, 1, 5, 2);
        const isKnocking = Boolean(params && params.isKnocking === true);

        if (!sourceLocationId || !targetLocationId) {
            return { perceivable: false, clarity: 'none', canWake: false, stage: 'occurred', attenuation: 10 };
        }

        let envAttenuation = 0;
        let adjacentEdge = false;

        if (sourceLocationId !== targetLocationId) {
            const direct = findDirectEdgeUndirected(ledger, sourceLocationId, targetLocationId);
            if (direct) {
                adjacentEdge = true;
                const ins = getBarrierInsulation(direct.spaceA, direct.spaceB, direct.exit);
                const insVal = INSULATION_ATTENUATION[ins];
                const doorVal = DOOR_ATTENUATION[direct.doorState];
                const travelMin = C.clampInt(direct.exit && direct.exit.travelMinutes, 0, 14400, 1);
                const distAtten = travelMin > 1 ? Math.min(10, (travelMin - 1) * 0.4) : 0;
                if (direct.doorState === 'open' || direct.doorState === 'none') {
                    envAttenuation = insVal * 0.3 + doorVal + distAtten;
                } else if (isKnocking) {
                    envAttenuation = insVal * 0.5 + doorVal * 0.5 + distAtten;
                } else {
                    envAttenuation = insVal + doorVal + distAtten;
                }
            } else {
                const pathEdges = findShortestUndirectedPath(ledger, sourceLocationId, targetLocationId);
                if (!pathEdges) {
                    return { perceivable: false, clarity: 'none', canWake: false, stage: 'occurred', attenuation: 10 };
                }
                let totalMinutes = 0;
                for (let i = 0; i < pathEdges.length; i++) {
                    const seg = pathEdges[i];
                    const doorState = getBarrierDoorState(seg.spaceA, seg.spaceB, seg.exit);
                    const ins = getBarrierInsulation(seg.spaceA, seg.spaceB, seg.exit);
                    const insVal = INSULATION_ATTENUATION[ins];
                    const doorVal = DOOR_ATTENUATION[doorState];
                    totalMinutes += C.clampInt(seg.exit && seg.exit.travelMinutes, 0, 14400, 1);
                    if (doorState === 'open' || doorState === 'none') {
                        envAttenuation += insVal * 0.3 + doorVal;
                    } else {
                        envAttenuation += insVal + doorVal;
                    }
                    if (i > 0) envAttenuation += 1.6;
                }
                if (totalMinutes > 1) {
                    envAttenuation += Math.min(10, (totalMinutes - 1) * 0.7);
                }
            }
        }

        const effectiveIntensity = (isKnocking && (adjacentEdge || sourceLocationId === targetLocationId))
            ? Math.max(baseIntensity, 3.5)
            : baseIntensity;

        let deviceAttenuation = 0;
        let sleeping = false;
        let attentionFocused = false;
        const isPlayerAtTarget = Boolean(player && (!player.locationId || player.locationId === targetLocationId));

        if (isPlayerAtTarget) {
            const hp = (player.devices && player.devices.headphones && typeof player.devices.headphones === 'object')
                ? player.devices.headphones
                : { wearing: false, noiseCanceling: false, volume: 50 };
            if (hp.wearing === true) {
                const vol = C.clampInt(hp.volume, 0, 100, 50);
                deviceAttenuation += 0.4 + (vol / 100) * 1.0;
                if (hp.noiseCanceling === true) {
                    deviceAttenuation += isKnocking ? 0.6 : 1.0;
                }
            }
            if (player.attentionFocused === true) {
                attentionFocused = true;
                deviceAttenuation += 0.4;
            }
            if (player.sleeping === true) {
                sleeping = true;
            }
        }

        const totalAttenuation = round2(envAttenuation + deviceAttenuation + (sleeping ? 1.0 : 0));
        const awakeScore = effectiveIntensity - envAttenuation - deviceAttenuation;
        const score = awakeScore - (sleeping ? 1.0 : 0);

        let clarity = 'none';
        let perceivable = false;
        if (score >= 1.6) {
            clarity = 'clear';
            perceivable = true;
        } else if (score >= 0.4) {
            clarity = 'partial';
            perceivable = true;
        }

        const canWake = perceivable && (sleeping ? score >= 1.6 : awakeScore >= 2.2);
        let stage = 'occurred';
        if (perceivable) {
            stage = (clarity === 'clear' && !sleeping && !attentionFocused) ? 'noticed' : 'perceivable';
        }

        return {
            perceivable,
            clarity,
            canWake,
            stage,
            attenuation: totalAttenuation
        };
    };

    // 4. 视觉可见性评估
    const evaluateVisualPerception = (ledger, params = {}) => {
        const observerLocationId = params && params.observerLocationId ? String(params.observerLocationId) : '';
        const targetLocationId = params && params.targetLocationId ? String(params.targetLocationId) : '';
        if (!observerLocationId || !targetLocationId) {
            return { visible: false, clarity: 'none' };
        }

        const observerSpace = getSpace(ledger, observerLocationId);
        const targetSpace = getSpace(ledger, targetLocationId);

        if (observerLocationId === targetLocationId) {
            const vis = observerSpace && C.VISIBILITY_MODES.includes(observerSpace.visibility)
                ? observerSpace.visibility
                : 'clear';
            if (vis === 'blocked') return { visible: false, clarity: 'none' };
            return { visible: true, clarity: vis === 'partial' ? 'partial' : 'clear' };
        }

        const direct = findDirectEdgeUndirected(ledger, observerLocationId, targetLocationId);
        if (direct) {
            if (direct.exit.travelMinutes > 3) return { visible: false, clarity: 'none' };
            if ((direct.spaceA && direct.spaceA.curtainClosed === true) ||
                (direct.spaceB && direct.spaceB.curtainClosed === true)) {
                return { visible: false, clarity: 'none' };
            }
            const doorState = direct.doorState;
            const windowLike = isWindowLikeVia(direct.exit);
            if (!windowLike && (doorState === 'closed' || doorState === 'locked')) {
                return { visible: false, clarity: 'none' };
            }
            const vis = getBarrierVisibility(direct.spaceA, direct.spaceB, direct.exit);
            if (vis === 'blocked') return { visible: false, clarity: 'none' };
            return { visible: true, clarity: vis === 'partial' ? 'partial' : 'clear' };
        }

        const pathEdges = findShortestUndirectedPath(ledger, observerLocationId, targetLocationId);
        if (!pathEdges || pathEdges.length > 2) {
            return { visible: false, clarity: 'none' };
        }

        let totalVisMinutes = 0;
        for (const seg of pathEdges) {
            totalVisMinutes += C.clampInt(seg.exit && seg.exit.travelMinutes, 0, 14400, 1);
            if ((seg.spaceA && seg.spaceA.curtainClosed === true) ||
                (seg.spaceB && seg.spaceB.curtainClosed === true)) {
                return { visible: false, clarity: 'none' };
            }
            const doorState = getBarrierDoorState(seg.spaceA, seg.spaceB, seg.exit);
            const windowLike = isWindowLikeVia(seg.exit);
            if (!windowLike && (doorState === 'closed' || doorState === 'locked')) {
                return { visible: false, clarity: 'none' };
            }
            const vis = getBarrierVisibility(seg.spaceA, seg.spaceB, seg.exit);
            if (vis === 'blocked') return { visible: false, clarity: 'none' };
        }
        if (totalVisMinutes > 3) {
            return { visible: false, clarity: 'none' };
        }

        if (observerSpace && observerSpace.visibility === 'blocked') return { visible: false, clarity: 'none' };
        if (targetSpace && targetSpace.visibility === 'blocked') return { visible: false, clarity: 'none' };
        return { visible: true, clarity: 'partial' };
    };

    // 5. 人物独立认知传播（强制校验来源，不改入参）
    const applyKnowledgeTransfer = (ledger, params = {}) => {
        const nextLedger = C.deepClone(ledger && typeof ledger === 'object' ? ledger : C.createEmptyLedger());
        const {
            entityId,
            factText,
            source,
            messageId = '',
            turn,
            asBelief = false
        } = params || {};

        const text = C.str(factText, 160);
        if (!text) {
            return { ledger: nextLedger, added: false, reason: 'empty_fact' };
        }

        if (typeof source !== 'string' || !C.INFO_SOURCES.includes(source)) {
            return { ledger: nextLedger, added: false, reason: 'invalid_source' };
        }

        const isPlayer = entityId === 'player';
        const target = getEntity(nextLedger, entityId);
        if (!target || typeof target !== 'object') {
            return { ledger: nextLedger, added: false, reason: 'unknown_entity' };
        }

        const effectiveTurn = Number.isFinite(Number(turn))
            ? Math.max(0, Math.trunc(Number(turn)))
            : C.clampInt(nextLedger.clock && nextLedger.clock.lastUpdatedTurn, 0, 1e9, 0);
        const writeAsBelief = asBelief === true || source === 'inferred';

        if (writeAsBelief) {
            const field = isPlayer ? 'believedClaims' : 'beliefs';
            if (!Array.isArray(target[field])) target[field] = [];
            if (target[field].some(item => item && C.str(item.text, 160) === text)) {
                return { ledger: nextLedger, added: false, reason: 'duplicate' };
            }
            const belief = C.normalizeBeliefItem({
                id: C.makeId('bel', C.stableHash(`${entityId}|${source}|${text}`)),
                text,
                basis: source,
                confidence: source === 'inferred' ? 0.55 : 0.7,
                messageId,
                turn: effectiveTurn
            });
            target[field].push(belief);
            const cap = isPlayer ? 12 : C.DEFAULT_BUDGET.maxBeliefsPerEntity;
            if (target[field].length > cap) {
                target[field] = target[field].slice(-cap);
            }
            return { ledger: nextLedger, added: true, reason: 'added_belief' };
        }

        if (!Array.isArray(target.knownFacts)) target.knownFacts = [];
        if (target.knownFacts.some(item => item && C.str(item.text, 160) === text)) {
            return { ledger: nextLedger, added: false, reason: 'duplicate' };
        }
        const fact = C.normalizeFactItem({
            id: C.makeId('fact', C.stableHash(`${entityId}|${source}|${text}`)),
            text,
            source,
            at: minuteOrNull(nextLedger.clock?.storyMinutes),
            messageId,
            turn: effectiveTurn,
            verified: true
        });
        target.knownFacts.push(fact);
        const cap = isPlayer ? C.DEFAULT_BUDGET.maxWorldFacts : C.DEFAULT_BUDGET.maxFactsPerEntity;
        if (target.knownFacts.length > cap) {
            target.knownFacts = target.knownFacts.slice(-cap);
        }
        return { ledger: nextLedger, added: true, reason: 'added_fact' };
    };

    const stripSpoilerText = (raw) => {
        if (!raw) return { text: '', stripped: false };
        let working = String(raw).replace(/\r\n/g, '\n').trim();
        let stripped = false;

        // 独立标签后的正文也属于隐藏段，不能只去掉标签后放行其内容。
        const hiddenStart = working.search(/(?:【|\[|<)\s*(?:隐藏|秘密|内心|心理|后台|动机|OS\b|think\b|hidden\b|private\b)|(?:隐藏(?:心理|动机|信息|内容|事实)?|幕后|秘密|动机|心理(?:描写|活动)?|内心(?:独白|OS|想法)?|后台(?:备注)?|hidden|private)\s*[:：]/i);
        if (hiddenStart >= 0) {
            working = working.slice(0, hiddenStart);
            stripped = true;
        }

        const bracketReplaced = working.replace(SPOILER_BRACKET_RE, (full, g1, g2, g3, g4) => {
            const inner = g1 || g2 || g3 || g4 || '';
            if (SPOILER_TAG_INNER_RE.test(inner)) {
                stripped = true;
                return '';
            }
            return full;
        });
        working = bracketReplaced;

        const prefixReplaced = working.replace(SPOILER_PREFIX_RE, () => {
            stripped = true;
            return ' ';
        });
        working = prefixReplaced;

        const clauses = working
            .split(/[。！？!?\n;；]+/)
            .map(s => s.trim())
            .filter(Boolean);

        const kept = [];
        for (const clause of clauses) {
            if (SPOILER_CLAUSE_RE.test(clause) || INTERNAL_VERB_RE.test(clause)) {
                stripped = true;
                continue;
            }
            kept.push(clause);
        }

        const joined = kept.join('，').trim();
        return { text: joined, stripped };
    };

    const truncatePercept = (text, maxLen = C.DEFAULT_BUDGET.maxPerceptChars) => {
        const clean = String(text || '').trim();
        if (clean.length <= maxLen) return clean;
        return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
    };

    const sanitizePerceptText = (worldEvent, options = {}) => {
        const ev = worldEvent && typeof worldEvent === 'object' ? worldEvent : {};
        const strictCheckOnly = options && options.strictCheckOnly === true;
        const explicitPercept = C.str(ev.perceptText, C.DEFAULT_BUDGET.maxPerceptChars * 2);
        const rawText = C.str(ev.text, 600);
        const maxLen = C.DEFAULT_BUDGET.maxPerceptChars;

        if (explicitPercept) {
            const cleaned = stripSpoilerText(explicitPercept);
            if (!cleaned.text) {
                return { text: '', spoilerFree: false, stripped: cleaned.stripped };
            }
            return { text: truncatePercept(cleaned.text, maxLen), spoilerFree: true, stripped: cleaned.stripped };
        }

        if (strictCheckOnly) {
            const cleaned = stripSpoilerText(rawText);
            return {
                text: cleaned.text ? truncatePercept(cleaned.text, maxLen) : '',
                spoilerFree: Boolean(cleaned.text),
                stripped: cleaned.stripped
            };
        }

        let candidate = rawText;
        if (options && typeof options.callSmallModel === 'function' && rawText.length > 40) {
            try {
                const compressed = options.callSmallModel({
                    text: rawText,
                    channel: ev.channel || 'physical',
                    instruction: 'Compress into one short, observable, spoiler-free sentence with no internal thoughts or motives.'
                });
                if (typeof compressed === 'string' && compressed.trim()) {
                    candidate = compressed.trim();
                } else if (compressed && typeof compressed === 'object' && typeof compressed.then !== 'function' && typeof compressed.text === 'string' && compressed.text.trim()) {
                    candidate = compressed.text.trim();
                }
            } catch (_) {
                // 回退到纯 JS 脱敏截取
            }
        }

        const cleaned = stripSpoilerText(candidate);
        if (!cleaned.text) {
            return { text: '', spoilerFree: false, stripped: cleaned.stripped };
        }
        return { text: truncatePercept(cleaned.text, maxLen), spoilerFree: true, stripped: cleaned.stripped };
    };

    const makeTraceRecord = (ev, base, stage, reason) => ({
        eventId: ev && ev.id ? String(ev.id) : base.id,
        locationId: base.locationId,
        sourceId: base.sourceId,
        channel: base.channel,
        stage,
        reason,
        at: base.at,
        text: base.spoilerFree ? base.text : ''
    });

    const buildPerceptEnvelope = (ev, fields) => {
        const text = fields.text;
        const normalized = text
            ? C.normalizePercept({
                id: fields.id,
                dedupeKey: fields.dedupeKey,
                at: fields.at,
                channel: fields.channel,
                stage: fields.stage,
                locationId: fields.locationId,
                sourceId: fields.sourceId,
                threadId: fields.threadId,
                text,
                intensity: fields.intensity,
                spoilerFree: fields.spoilerFree,
                canWake: fields.canWake,
                delivered: false,
                deliveredTurn: 0,
                deliveredFloor: 0,
                sourceMessageId: fields.sourceMessageId,
                sourceTurn: fields.sourceTurn
            })
            : {
                id: C.str(fields.id, 64) || C.makeId('prc', C.stableHash(`${fields.at ?? ''}|${fields.channel}|${fields.sourceId}|empty`)),
                dedupeKey: C.str(fields.dedupeKey, 96) || C.stableHash(`${fields.locationId}|${fields.channel}|${fields.sourceId}|${ev.id || ''}`),
                at: minuteOrNull(fields.at),
                channel: C.oneOf(fields.channel, C.PERCEPT_CHANNELS, 'physical'),
                stage: C.oneOf(fields.stage, C.PERCEPT_STAGES, 'occurred'),
                locationId: C.str(fields.locationId, 64),
                sourceId: C.str(fields.sourceId, 64),
                threadId: C.str(fields.threadId, 64),
                text: '',
                intensity: C.clampInt(fields.intensity, 1, 5, 2),
                spoilerFree: false,
                canWake: false,
                delivered: false,
                deliveredTurn: 0,
                deliveredFloor: 0,
                sourceMessageId: C.str(fields.sourceMessageId, 80),
                sourceTurn: C.clampInt(fields.sourceTurn, 0, 1e9, 0)
            };

        const out = Object.assign({}, normalized, {
            perceivable: fields.perceivable === true,
            clarity: fields.clarity || 'none',
            reason: fields.reason || ''
        });
        if (fields.digitalDelivered === true) out.digitalDelivered = true;
        if (fields.trace) out.trace = fields.trace;
        return out;
    };

    // 6. 后台事件到玩家感知对象的硬过滤（严格区分 occurred → generated → arrived → perceivable → noticed → understood）
    const filterEventToPercept = (ledger, worldEvent, options = {}) => {
        if (!worldEvent || typeof worldEvent !== 'object') return null;
        if (!C.str(worldEvent.perceptText, 400) && !C.str(worldEvent.text, 600)) return null;

        const player = ledger && ledger.player && typeof ledger.player === 'object' ? ledger.player : null;
        const playerLoc = player && player.locationId ? String(player.locationId) : '';
        const sourceId = C.str(worldEvent.sourceId, 64);
        const sourceEntity = sourceId ? getEntity(ledger, sourceId) : null;
        const eventLoc = C.str(worldEvent.locationId, 64) || (sourceEntity && sourceEntity.locationId ? String(sourceEntity.locationId) : '');
        const channel = C.oneOf(worldEvent.channel, C.PERCEPT_CHANNELS, 'physical');
        const intensity = C.clampInt(worldEvent.intensity, 1, 5, 2);
        const at = minuteOrNull(worldEvent.at) ?? minuteOrNull(ledger?.clock?.storyMinutes);
        const hasExplicitPercept = typeof worldEvent.perceptText === 'string' && Boolean(worldEvent.perceptText.trim());
        if (/^(hidden|private|secret|internal)$/i.test(C.str(worldEvent.visibility, 24)) && !hasExplicitPercept) {
            const baseHidden = {
                id: worldEvent.id ? C.makeId('prc', C.stableHash(`ev|${worldEvent.id}|${channel}`)) : '',
                dedupeKey: worldEvent.dedupeKey || C.stableHash(`${eventLoc}|${channel}|${sourceId}|${worldEvent.id || worldEvent.text}`),
                at,
                channel,
                locationId: eventLoc,
                sourceId,
                threadId: C.str(worldEvent.threadId, 64),
                text: '',
                intensity,
                spoilerFree: false,
                sourceMessageId: C.str(worldEvent.sourceMessageId, 80),
                sourceTurn: C.clampInt(worldEvent.sourceTurn, 0, 1e9, 0)
            };
            return buildPerceptEnvelope(worldEvent, Object.assign({}, baseHidden, {
                stage: 'occurred',
                perceivable: false,
                clarity: 'none',
                canWake: false,
                reason: 'hidden_event',
                trace: makeTraceRecord(worldEvent, baseHidden, 'occurred', 'hidden_event')
            }));
        }

        const sanitized = sanitizePerceptText(worldEvent, options);
        const isKnocking = worldEvent.isKnocking === true || KNOCK_REGEX.test(sanitized.text);
        const baseFields = {
            id: worldEvent.id ? C.makeId('prc', C.stableHash(`ev|${worldEvent.id}|${channel}`)) : '',
            dedupeKey: worldEvent.dedupeKey || C.stableHash(`${eventLoc}|${channel}|${sourceId}|${worldEvent.id || sanitized.text || worldEvent.text}`),
            at,
            channel,
            locationId: eventLoc,
            sourceId,
            threadId: C.str(worldEvent.threadId, 64),
            text: sanitized.text,
            intensity,
            spoilerFree: sanitized.spoilerFree,
            sourceMessageId: C.str(worldEvent.sourceMessageId, 80),
            sourceTurn: C.clampInt(worldEvent.sourceTurn, 0, 1e9, 0)
        };

        // 纯心理描写/隐藏动机绝不作为玩家感知放行
        if (!sanitized.spoilerFree || !sanitized.text) {
            return buildPerceptEnvelope(worldEvent, Object.assign({}, baseFields, {
                stage: 'occurred',
                perceivable: false,
                clarity: 'none',
                canWake: false,
                reason: 'spoiler_only',
                trace: makeTraceRecord(worldEvent, baseFields, 'occurred', 'spoiler_only')
            }));
        }

        let stage = 'occurred';
        let perceivable = false;
        let clarity = 'none';
        let canWake = false;
        let reason = 'unperceivable';
        let digitalDelivered = false;

        if (channel === 'digital') {
            if (worldEvent.targetId && worldEvent.targetId !== 'player') {
                stage = 'occurred';
                reason = 'not_target';
            } else {
                const hasEntitySender = Boolean(sourceId && getEntity(ledger, sourceId));
                let dig;
                if (hasEntitySender || (sourceId && !['system', 'world'].includes(sourceId))) {
                    dig = checkDigitalReachability(ledger, {
                        entityId: sourceId,
                        targetId: 'player',
                        channel: worldEvent.digitalChannel || 'message'
                    });
                } else {
                    const phone = (player && player.devices && player.devices.phone) || { powerOn: true, online: true, muted: false };
                    if (phone.powerOn === false) dig = { canSend: true, delivered: false, noticedImmediately: false, stage: 'generated', reason: 'phone_off' };
                    else if (phone.online === false) dig = { canSend: true, delivered: false, noticedImmediately: false, stage: 'generated', reason: 'phone_offline' };
                    else if (phone.muted === true) dig = { canSend: true, delivered: true, noticedImmediately: false, stage: 'arrived', reason: 'phone_muted' };
                    else dig = { canSend: true, delivered: true, noticedImmediately: true, stage: 'perceivable', reason: 'delivered' };
                }

                if (!dig.canSend) {
                    stage = 'occurred';
                    reason = dig.reason;
                } else if (!dig.delivered) {
                    stage = 'generated';
                    reason = dig.reason;
                } else if (!dig.noticedImmediately) {
                    stage = 'arrived';
                    digitalDelivered = true;
                    reason = dig.reason;
                } else {
                    digitalDelivered = true;
                    if (player && player.sleeping === true) {
                        if (intensity >= 4) {
                            perceivable = true;
                            clarity = 'partial';
                            stage = 'perceivable';
                            canWake = true;
                            reason = 'delivered_woke';
                        } else {
                            stage = 'arrived';
                            perceivable = false;
                            clarity = 'none';
                            canWake = false;
                            reason = 'sleeping_unnoticed';
                        }
                    } else if (player && player.devices && player.devices.headphones && player.devices.headphones.wearing && player.devices.headphones.noiseCanceling && intensity <= 2) {
                        perceivable = true;
                        clarity = 'partial';
                        stage = 'perceivable';
                        canWake = false;
                        reason = 'delivered_partial';
                    } else {
                        perceivable = true;
                        clarity = 'clear';
                        stage = intensity >= 3 ? 'noticed' : 'perceivable';
                        canWake = intensity >= 3;
                        reason = 'delivered';
                    }
                }
            }
        } else if (channel === 'audio') {
            if (!eventLoc || !playerLoc) {
                stage = 'occurred';
                reason = 'missing_location';
            } else {
                const audio = evaluateAudioPerception(ledger, {
                    sourceLocationId: eventLoc,
                    targetLocationId: playerLoc,
                    intensity,
                    isKnocking
                });
                if (audio.perceivable) {
                    perceivable = true;
                    clarity = audio.clarity;
                    stage = audio.stage;
                    canWake = audio.canWake || (worldEvent.canWake === true && !(player && player.sleeping));
                    reason = audio.clarity === 'clear' ? 'heard_clear' : 'heard_partial';
                } else {
                    stage = 'occurred';
                    reason = audio.attenuation >= 9 ? 'out_of_range' : 'attenuated';
                }
            }
        } else if (channel === 'visual') {
            if (player && player.sleeping === true) {
                stage = 'occurred';
                reason = 'sleeping';
            } else if (!eventLoc || !playerLoc) {
                stage = 'occurred';
                reason = 'missing_location';
            } else {
                const vis = evaluateVisualPerception(ledger, {
                    observerLocationId: playerLoc,
                    targetLocationId: eventLoc
                });
                if (vis.visible) {
                    perceivable = true;
                    clarity = vis.clarity;
                    stage = (vis.clarity === 'clear' && !(player && player.attentionFocused)) ? 'noticed' : 'perceivable';
                    reason = vis.clarity === 'clear' ? 'seen_clear' : 'seen_partial';
                } else {
                    stage = 'occurred';
                    reason = 'not_visible';
                }
            }
        } else if (channel === 'physical' || channel === 'touch') {
            if (channel === 'touch' && worldEvent.targetId && worldEvent.targetId !== 'player') {
                reason = 'not_target';
            } else if (eventLoc && playerLoc && eventLoc === playerLoc) {
                if (channel === 'touch') {
                    if (player && player.sleeping === true) {
                        perceivable = true;
                        clarity = intensity >= 2 ? 'clear' : 'partial';
                        canWake = intensity >= 2;
                        stage = canWake ? 'noticed' : 'perceivable';
                        reason = 'touched';
                    } else {
                        perceivable = true;
                        clarity = 'clear';
                        stage = 'noticed';
                        canWake = intensity >= 2;
                        reason = 'touched';
                    }
                } else if (player && player.sleeping === true) {
                    if (intensity >= 3) {
                        perceivable = true;
                        clarity = 'partial';
                        stage = 'perceivable';
                        canWake = true;
                        reason = 'physical_woke';
                    } else {
                        stage = 'occurred';
                        reason = 'sleeping';
                    }
                } else {
                    perceivable = true;
                    clarity = 'clear';
                    stage = (player && player.attentionFocused && intensity <= 1) ? 'perceivable' : 'noticed';
                    canWake = intensity >= 3;
                    reason = 'same_location';
                }
            } else if (channel === 'physical' && isKnocking && eventLoc && playerLoc) {
                const knockAudio = evaluateAudioPerception(ledger, {
                    sourceLocationId: eventLoc,
                    targetLocationId: playerLoc,
                    intensity,
                    isKnocking: true
                });
                if (knockAudio.perceivable) {
                    perceivable = true;
                    clarity = knockAudio.clarity;
                    stage = knockAudio.stage;
                    canWake = knockAudio.canWake;
                    reason = knockAudio.clarity === 'clear' ? 'knock_clear' : 'knock_partial';
                } else {
                    stage = 'occurred';
                    reason = 'different_location';
                }
            } else {
                stage = 'occurred';
                reason = 'different_location';
            }
        } else if (channel === 'smell') {
            if (eventLoc && playerLoc && eventLoc === playerLoc) {
                perceivable = true;
                clarity = 'clear';
                stage = (player && player.sleeping) ? 'perceivable' : 'noticed';
                canWake = intensity >= 4;
                reason = 'smell_same_space';
            } else if (eventLoc && playerLoc) {
                const direct = findDirectEdgeUndirected(ledger, eventLoc, playerLoc);
                if (direct && (direct.doorState === 'open' || direct.doorState === 'broken' || direct.doorState === 'none') && intensity >= 2) {
                    perceivable = true;
                    clarity = 'partial';
                    stage = 'perceivable';
                    canWake = intensity >= 5;
                    reason = 'smell_adjacent';
                } else {
                    stage = 'occurred';
                    reason = 'blocked_or_far';
                }
            } else {
                stage = 'occurred';
                reason = 'missing_location';
            }
        } else if (channel === 'trace') {
            if (eventLoc && playerLoc && eventLoc === playerLoc && !(player && player.sleeping)) {
                perceivable = true;
                clarity = 'clear';
                stage = 'perceivable';
                reason = 'trace_present';
            } else {
                stage = 'occurred';
                reason = 'trace_unseen';
            }
        } else if (channel === 'social') {
            if (worldEvent.isBroadcast === true) {
                perceivable = !(player && player.sleeping);
                clarity = perceivable ? 'partial' : 'none';
                stage = perceivable ? 'perceivable' : 'occurred';
                reason = perceivable ? 'social_broadcast' : 'sleeping';
            } else if (eventLoc && playerLoc && eventLoc === playerLoc) {
                const socialAudio = evaluateAudioPerception(ledger, {
                    sourceLocationId: eventLoc,
                    targetLocationId: playerLoc,
                    intensity,
                    isKnocking: false
                });
                if (socialAudio.perceivable) {
                    perceivable = true;
                    clarity = socialAudio.clarity;
                    stage = socialAudio.stage;
                    canWake = socialAudio.canWake;
                    reason = 'social_same_space';
                } else {
                    stage = 'occurred';
                    reason = 'attenuated';
                }
            } else {
                stage = 'occurred';
                reason = 'different_location';
            }
        }

        if (perceivable && worldEvent.stage === 'understood' && clarity === 'clear') {
            stage = 'understood';
        }

        const trace = !perceivable
            ? makeTraceRecord(worldEvent, baseFields, stage, reason)
            : null;

        return buildPerceptEnvelope(worldEvent, Object.assign({}, baseFields, {
            stage,
            perceivable,
            clarity,
            canWake,
            reason,
            digitalDelivered,
            trace
        }));
    };

    // 7. 批量过滤事件，输出可感知队列、未读增量与空间/队列痕迹
    const filterEventsToPercepts = (ledger, worldEvents, options = {}) => {
        const events = Array.isArray(worldEvents) ? worldEvents : [];
        const ignoreDeliveredKeys = Boolean(options && options.ignoreDeliveredKeys === true);
        const existingDelivered = new Set(ignoreDeliveredKeys ? [] : listOf(ledger && ledger.deliveredKeys));
        const seenKeys = new Set();

        const percepts = [];
        const traces = [];
        let unreadIncrement = 0;

        for (const ev of events) {
            const p = filterEventToPercept(ledger, ev, options);
            if (!p) continue;
            if (existingDelivered.has(p.dedupeKey) || seenKeys.has(p.dedupeKey)) continue;
            seenKeys.add(p.dedupeKey);

            if (p.perceivable === true && p.spoilerFree !== false &&
                (p.stage === 'perceivable' || p.stage === 'noticed' || p.stage === 'understood')) {
                percepts.push(p);
            } else {
                if (p.channel === 'digital' && p.stage === 'arrived' && p.digitalDelivered === true) {
                    unreadIncrement += 1;
                }
                traces.push(p.trace || makeTraceRecord(ev, p, p.stage, p.reason));
            }
        }

        return { percepts, unreadIncrement, traces };
    };

    // 8. 构造主笔模型可见感知块（绝不注入隐藏账本全文）
    const buildMainPromptDelivery = (ledger, options = {}) => {
        const percepts = Array.isArray(ledger && ledger.percepts) ? ledger.percepts : [];
        const delivered = new Set(listOf(ledger?.deliveredKeys));
        const safePercepts = [];
        for (const p of percepts) {
            if (!p || typeof p.text !== 'string' || p.spoilerFree === false || p.perceivable === false || delivered.has(p.dedupeKey)) continue;
            if (/^(hidden|private|secret|internal)$/i.test(C.str(p.visibility, 24))) continue;
            if (Number.isFinite(p.at) && Number.isFinite(ledger?.clock?.storyMinutes) && p.at > ledger.clock.storyMinutes) continue;
            const check = sanitizePerceptText({ perceptText: p.text, text: p.text }, { strictCheckOnly: true });
            if (!check.spoilerFree || !check.text) continue;
            safePercepts.push(check.text === p.text ? p : Object.assign({}, p, { text: check.text, spoilerFree: true }));
        }
        return C.buildVisiblePerceptDelivery(safePercepts, options);
    };
    const buildMainPromptBlock = (ledger, options) => buildMainPromptDelivery(ledger, options).block;

    return Object.freeze({
        checkPhysicalReachability,
        checkDigitalReachability,
        evaluateAudioPerception,
        evaluateVisualPerception,
        applyKnowledgeTransfer,
        filterEventToPercept,
        filterEventsToPercepts,
        buildMainPromptDelivery,
        buildMainPromptBlock
    });
});
