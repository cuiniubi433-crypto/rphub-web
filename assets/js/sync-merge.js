// 快照三方合并：base（上次同步） / local（本机） / remote（云端）。
// 目标：两台手机轮流玩时，两边的对话和设置都留下来，而不是后传的把先传的整包盖掉。
// 纯函数，不碰存储，方便单测。
//
// 关键教训：这个应用的数据并不都带 id。
//   - 聊天消息大多有 id，但历史导入的楼可能没有
//   - 预设 / 正则 / 世界书完全没有 id，只能靠 name / comment 认
// 所以识别键按数据类型分开，实在没有可读字段时才退回内容哈希（同一内容在两端算出同一个键）。
(function () {
    const isPlainObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    // FNV-1a：同样的内容在任何设备上算出同样的键
    const contentHash = (item) => {
        const text = JSON.stringify(item);
        let hash = 2166136261;
        for (let i = 0; i < text.length; i += 1) {
            hash ^= text.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return `#${(hash >>> 0).toString(36)}`;
    };

    // 按数据类型挑识别键：消息类优先 id，配置类优先 name/comment
    const KEY_FIELDS = {
        chat: ['id'],
        classic_memories: ['id', 'no', 'uuid'],
        characters: ['uuid', 'id', 'name'],
        user_profiles: ['uuid', 'id', 'name'],
        presets: ['name'],
        regex: ['name'],
        global_regex: ['name'],
        worldinfo: ['comment', 'name'],
        global_worldinfo: ['comment', 'name'],
        global_ui_templates: ['id', 'name'],
        active_tools: ['id', 'callName', 'name'],
        branches: ['id', 'name'],
        source: ['id']
    };

    const keyOfFor = (entryName) => {
        const fields = KEY_FIELDS[entryName] || ['id', 'uuid', 'name', 'comment'];
        return (item) => {
            if (!isPlainObject(item)) return null;
            for (const field of fields) {
                const value = item[field];
                if ((typeof value === 'string' && value) || typeof value === 'number') return `${field}:${value}`;
            }
            return contentHash(item);
        };
    };

    // 数组：以稳定键为锚做三方合并，顺序尽量跟原对话一致。
    // 同内容、无 id 的聊天楼也可能合法重复；给重复键加出现序号，不能把两楼压成一楼。
    const keyedList = (list, keyOf) => {
        const counts = new Map();
        return (list || []).map(item => {
            const baseKey = keyOf(item);
            const occurrence = counts.get(baseKey) || 0;
            counts.set(baseKey, occurrence + 1);
            return { item, key: `${baseKey}#${occurrence}` };
        });
    };
    const mergeList = (base, local, remote, keyOf) => {
        if (eq(local, remote)) return local.slice();
        if (eq(base, local)) return remote.slice();
        if (eq(base, remote)) return local.slice();

        const baseItems = keyedList(base, keyOf);
        const localItems = keyedList(local, keyOf);
        const remoteItems = keyedList(remote, keyOf);
        const baseMap = new Map(baseItems.map(entry => [entry.key, entry.item]));
        const localMap = new Map(localItems.map(entry => [entry.key, entry.item]));
        const remoteMap = new Map(remoteItems.map(entry => [entry.key, entry.item]));
        const result = [];
        const placed = new Set();

        baseItems.forEach(({ item, key }) => {
            const inLocal = localMap.has(key);
            const inRemote = remoteMap.has(key);
            if (!inLocal && !inRemote) return;
            const localItem = localMap.get(key);
            const remoteItem = remoteMap.get(key);
            if (!inLocal) {
                if (!eq(remoteItem, item)) { result.push(remoteItem); placed.add(key); }
                return;
            }
            if (!inRemote) {
                if (!eq(localItem, item)) { result.push(localItem); placed.add(key); }
                return;
            }
            const chosen = eq(localItem, remoteItem) ? localItem
                : eq(localItem, item) ? remoteItem : localItem;
            result.push(chosen);
            placed.add(key);
        });

        const insertNew = (items) => {
            items.forEach(({ item, key }, index) => {
                if (placed.has(key)) return;
                let anchor = -1;
                for (let i = index - 1; i >= 0; i -= 1) {
                    const prevKey = items[i].key;
                    if (placed.has(prevKey)) {
                        const at = result.findIndex(entry => keyOf(entry) === keyOf(items[i].item));
                        if (at >= 0) { anchor = at; break; }
                    }
                }
                result.splice(anchor + 1, 0, item);
                placed.add(key);
            });
        };
        insertNew(localItems);
        insertNew(remoteItems);
        return result;
    };

    const mergeObject = (base, local, remote, keyOf) => {
        const keys = new Set([...Object.keys(local || {}), ...Object.keys(remote || {}), ...Object.keys(base || {})]);
        const out = {};
        keys.forEach(key => {
            const baseValue = isPlainObject(base) ? base[key] : undefined;
            const localValue = local && Object.prototype.hasOwnProperty.call(local, key) ? local[key] : undefined;
            const remoteValue = remote && Object.prototype.hasOwnProperty.call(remote, key) ? remote[key] : undefined;
            // UI 模板的 variableState 是整份状态快照，stateRevision 随每次更新递增。
            // 两边都改过时按字段合并会把旧值混进新状态（面板回滚），直接取修订号高的那一份。
            if (key === 'variableState' && isPlainObject(localValue) && isPlainObject(remoteValue)) {
                const localRev = Number(localValue.stateRevision);
                const remoteRev = Number(remoteValue.stateRevision);
                if (Number.isFinite(localRev) && Number.isFinite(remoteRev) && localRev !== remoteRev
                    && !eq(localValue, baseValue) && !eq(remoteValue, baseValue)) {
                    out[key] = localRev > remoteRev ? localValue : remoteValue;
                    return;
                }
            }
            const merged = mergeValue(baseValue, localValue, remoteValue, keyOf);
            if (merged !== undefined) out[key] = merged;
        });
        return out;
    };

    // 值级三方合并：缺失表示"这一侧删掉了"。
    const mergeValue = (base, local, remote, keyOf) => {
        if (local === undefined && remote === undefined) return undefined;
        if (local === undefined) return eq(remote, base) ? undefined : remote;
        if (remote === undefined) return eq(local, base) ? undefined : local;

        if (eq(local, remote)) return local;
        if (eq(local, base)) return remote;
        if (eq(remote, base)) return local;

        if (Array.isArray(local) && Array.isArray(remote)) {
            return mergeList(base || [], local, remote, keyOf || (item => contentHash(item)));
        }
        if (isPlainObject(local) && isPlainObject(remote)) {
            return mergeObject(base, local, remote, keyOf);
        }
        // 两边都改成了不同的标量：保留云端的，避免本机覆盖另一台刚设置的项。
        return remote;
    };

    const entryKey = entry => `${entry.name}::${entry.id ?? ''}`;

    // 合并两份快照的 entries；base 为空时退化成"并集 + 本机优先"。
    const mergeSnapshots = (base, local, remote) => {
        if (!remote || !Array.isArray(remote.entries)) return local;
        if (!local || !Array.isArray(local.entries)) return remote;
        const baseMap = new Map(((base && base.entries) || []).map(entry => [entryKey(entry), entry]));
        const localMap = new Map(local.entries.map(entry => [entryKey(entry), entry]));
        const remoteMap = new Map(remote.entries.map(entry => [entryKey(entry), entry]));

        const keys = new Set([...localMap.keys(), ...remoteMap.keys(), ...baseMap.keys()]);
        const entries = [];
        keys.forEach(key => {
            const baseEntry = baseMap.get(key);
            const localEntry = localMap.get(key);
            const remoteEntry = remoteMap.get(key);
            const template = remoteEntry || localEntry || baseEntry;
            const merged = mergeValue(
                baseEntry?.value, localEntry?.value, remoteEntry?.value,
                keyOfFor(template.name)
            );
            if (merged === undefined) return;
            entries.push({ name: template.name, id: template.id ?? null, value: merged });
        });

        const owners = [...new Set([...(local.owners || []), ...(remote.owners || [])])];
        return {
            ...remote,
            v: remote.v || local.v,
            group: remote.group || local.group,
            owners,
            entries
        };
    };

    window.RPHubSyncMerge = Object.freeze({ mergeSnapshots, mergeValue, mergeList, mergeObject, keyOfFor, contentHash });
})();