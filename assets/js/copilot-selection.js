/* 宿主扩展：逐项定稿。原版 play-edit 引擎保持原字节，未选改动留在分支补丁。 */
(function () {
    'use strict';
    const copy = value => JSON.parse(JSON.stringify(value));
    const key = (kind, id) => kind + ':' + String(id);
    function prepare(card, patch, selectedKeys) {
        const pe = window.MyRPPlayEdit;
        const norm = pe.normalizePatch(card, patch);
        if (!norm) throw new Error('当前没有试改补丁');
        if (pe.isStale(card, norm)) throw new Error('原卡已有更新，请先核对试改版本再定稿');
        const chosen = new Set(selectedKeys || []);
        const selected = pe.normalizePatch(card, {}), remaining = copy(norm);
        let count = 0;
        for (const kind of pe.fields) {
            selected.base[kind] = copy(norm.base[kind]);
            selected.changes[kind] = { overrides: {}, added: [] };
            const idField = kind === 'worldInfo' ? 'uid' : 'id';
            for (const [id, value] of Object.entries(norm.changes[kind].overrides)) {
                if (!chosen.has(key(kind, id.slice(1)))) continue;
                selected.changes[kind].overrides[id] = copy(value);
                delete remaining.changes[kind].overrides[id]; count++;
            }
            for (const item of norm.changes[kind].added) {
                if (!chosen.has(key(kind, item[idField]))) continue;
                selected.changes[kind].added.push(copy(item)); count++;
            }
            remaining.changes[kind].added = remaining.changes[kind].added.filter(item => !chosen.has(key(kind, item[idField])));
        }
        selected.changes.cardFields = {};
        for (const [field, value] of Object.entries(norm.changes.cardFields)) {
            if (!chosen.has(key('cardFields', field))) continue;
            selected.changes.cardFields[field] = copy(value);
            delete remaining.changes.cardFields[field]; count++;
        }
        if (!count) throw new Error('请至少勾选一项试改');
        // fresh 的 promptCard 会覆盖有效字段显示；必须以选中补丁生成规范卡。
        const merged = pe.merge(card, selected);
        remaining.baseCardVersion = pe.version(merged);
        remaining.base = Object.fromEntries(pe.fields.map(kind => [kind, copy(pe.resources(merged, kind))]));
        remaining.promptCard = { name: merged.name || '', personality: merged.personality || '', mes_example: merged.mes_example || '' };
        // 历史同样去掉已定稿项，使撤销只回退剩余试改，绝不撤回原卡定稿。
        const projectChanges = raw => {
            const changes = copy(raw);
            for (const kind of pe.fields) {
                const idField = kind === 'worldInfo' ? 'uid' : 'id';
                for (const id of Object.keys(changes[kind]?.overrides || {})) {
                    if (chosen.has(key(kind, id.slice(1)))) delete changes[kind].overrides[id];
                }
                if (changes[kind]) changes[kind].added = (changes[kind].added || []).filter(item => !chosen.has(key(kind, item[idField])));
            }
            for (const field of Object.keys(changes.cardFields || {})) {
                if (chosen.has(key('cardFields', field))) delete changes.cardFields[field];
            }
            return changes;
        };
        remaining.history = [];
        let previousSignature = null;
        const currentSignature = JSON.stringify(remaining.changes);
        for (const item of norm.history || []) {
            const changes = projectChanges(item.changes || item);
            const signature = JSON.stringify(changes);
            if (signature === previousSignature) {
                // 定稿项消去后，重复快照应对应最后一次尚未定稿的操作，而非已定稿项。
                remaining.history[remaining.history.length - 1].meta = item.meta || {};
                continue;
            }
            remaining.history.push({ changes, meta: item.meta || {} });
            previousSignature = signature;
        }
        while (remaining.history.length && JSON.stringify(remaining.history.at(-1).changes) === currentSignature) remaining.history.pop();
        remaining.updatedAt = Date.now();
        return { merged, remaining: pe.hasAnyChanges(merged, remaining) ? remaining : null, count };
    }
    window.RPHubCopilotSelection = Object.freeze({ key, prepare });
})();
