// 完整聊天导出 / 导入（含 UI 运行时状态与总结记忆）。
// 格式与旧版一致：NDJSON，第一行 manifest，其后每个分支一行；
// 兼容 <角色名>_全部分支_YYYYMMDD_HHmmss_chat.jsonl。
// 本模块只做数据处理，角色 / 分支 / 存储的读写全部由宿主注入，方便单独测试。
(function () {
    const EXPORT_TYPE = 'rp-hub-branch-chat';
    const EXPORT_VERSION = 1;
    const IMPORT_MODES = ['merge', 'replace'];
    const PROMPT_FILE_SUFFIX = '_chat.jsonl';

    const text = value => (value === undefined || value === null ? '' : String(value));
    const asArray = value => (Array.isArray(value) ? value : []);
    const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

    // 只做结构化深拷贝：导出与导入都不共享宿主的对象引用，避免回写时互相污染。
    const clone = (value) => {
        if (value === undefined) return undefined;
        try { return JSON.parse(JSON.stringify(value)); }
        catch (_) { return null; }
    };

    // 可选依赖（模板元信息、记忆、UI 状态）取不到时按空处理，不让整次导出崩掉。
    const safeCall = (fn, ...args) => {
        if (typeof fn !== 'function') return undefined;
        try { return fn(...args); }
        catch (_) { return undefined; }
    };

    // FNV-1a 32 位散列，只用于「无 id 消息」的内容指纹，不作为安全用途。
    const hashText = (input) => {
        const value = text(input);
        let hash = 0x811c9dc5;
        for (let i = 0; i < value.length; i += 1) {
            hash ^= value.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash.toString(36);
    };

    const stripCot = value => text(value)
        .replace(/<(?:think|thinking|thought|cot)>[\s\S]*?<\/(?:think|thinking|thought|cot)>/gi, '')
        .replace(/<(?:think|thinking|thought|cot)>[\s\S]*$/gi, '');

    const messageIdOf = message => text(message?.id).trim();

    // 无 id 消息的指纹：role + 正文。同内容不同 id 的消息走 id 分支，不会被压成一条。
    const messageSignature = message => `${text(message?.role)}\u0000${hashText(stripCot(message?.content))}`;

    // 楼层数与旧版一致：合并连续同角色消息（不含 system）后的条数。
    const countFloors = (messages) => {
        let floors = 0;
        let lastRole = '';
        asArray(messages).forEach((message) => {
            const role = text(message?.role);
            if (!role || role === 'system' || role === lastRole) return;
            floors += 1;
            lastRole = role;
        });
        return floors;
    };

    const countWords = (messages) => asArray(messages).reduce((total, message) => {
        if (!['user', 'assistant'].includes(text(message?.role))) return total;
        return total + stripCot(message?.content).length;
    }, 0);

    // 通用的「已有保留、新增追加」合并。
    // - 有 key（id / templateId）的记录：key 已存在就跳过，保留宿主里的旧内容。
    // - 无 key 的记录：用内容指纹做多集扣减，只补足差额。
    //   这样重复导入同一个文件不会堆积，也不会把同内容的两条独立消息压成一条。
    const mergeRecords = (existing, incoming, keyOf) => {
        const records = asArray(existing).filter(isRecord).map(clone);
        const keys = new Set();
        const fingerprints = new Map();
        const fingerprintOf = value => `sig:${hashText(JSON.stringify(value ?? null))}`;
        const keyFor = value => {
            const key = typeof keyOf === 'function' ? text(keyOf(value)).trim() : '';
            return key;
        };
        records.forEach((record) => {
            const key = keyFor(record);
            if (key) keys.add(key);
            else {
                const fingerprint = fingerprintOf(record);
                fingerprints.set(fingerprint, (fingerprints.get(fingerprint) || 0) + 1);
            }
        });
        let added = 0;
        asArray(incoming).filter(isRecord).forEach((raw) => {
            const record = clone(raw);
            if (!isRecord(record)) return;
            const key = keyFor(record);
            if (key) {
                if (keys.has(key)) return;
                keys.add(key);
                records.push(record);
                added += 1;
                return;
            }
            const fingerprint = fingerprintOf(record);
            const seen = fingerprints.get(fingerprint) || 0;
            if (seen > 0) {
                fingerprints.set(fingerprint, seen - 1);
                return;
            }
            records.push(record);
            added += 1;
        });
        return { records, added };
    };

    const mergeMessages = (existing, incoming) => mergeRecords(existing, incoming, messageIdOf);

    const memoryKeyOf = (memory) => {
        const id = text(memory?.id).trim();
        return id ? `id:${id}` : '';
    };

    // UI 运行时状态以模板为粒度：同一模板已有旧状态就保留旧的，只补新模板。
    const uiRuntimeKeyOf = (entry) => {
        const id = text(entry?.templateId ?? entry?.id).trim();
        return id ? `template:${id}` : '';
    };

    const pad2 = value => String(value).padStart(2, '0');

    // 文件名时间戳：YYYYMMDD_HHmmss（14 位数字 + 下划线）。
    const stampOf = (date) => {
        const now = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
        return [
            now.getFullYear(),
            pad2(now.getMonth() + 1),
            pad2(now.getDate()),
            '_',
            pad2(now.getHours()),
            pad2(now.getMinutes()),
            pad2(now.getSeconds())
        ].join('');
    };

    // 文件名里不能出现路径分隔符和 Windows 保留字符。
    const sanitizeFileName = value => text(value)
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 60);

    const resolveBlob = () => {
        if (typeof Blob === 'function') return Blob;
        if (typeof window !== 'undefined' && typeof window.Blob === 'function') return window.Blob;
        return null;
    };

    const create = (options = {}) => {
        const {
            getCharacter,
            getBranches,
            getActiveBranchId,
            getChat,
            getMemories,
            getUiRuntime,
            setChat,
            setMemories,
            setUiRuntime,
            getUiTemplateMeta,
            download
        } = options || {};

        const requireSetter = (fn, label) => {
            if (typeof fn !== 'function') throw new Error(`导入${label}失败：宿主没有提供对应的写入函数`);
            return fn;
        };

        const listBranches = () => asArray(safeCall(getBranches)).filter(isRecord);

        const readChat = branchId => asArray(getChat(branchId)).filter(isRecord);
        const readMemories = branchId => asArray(safeCall(getMemories, branchId)).filter(isRecord);
        const readUiRuntime = branchId => asArray(safeCall(getUiRuntime, branchId)).filter(isRecord);

        // ---- 导出 ----

        // 返回 { manifest, branchChats }；没有任何消息 / 记忆 / UI 状态时返回 null，
        // 宿主据此提示「没有可导出的聊天记录」。
        const buildExport = () => {
            const character = safeCall(getCharacter) || {};
            const branches = listBranches();
            if (!branches.length) return null;

            const branchChats = [];
            const branchMeta = [];
            let totalMessages = 0;
            let totalMemories = 0;
            let totalUiStates = 0;

            branches.forEach((branch) => {
                const branchId = text(branch.id).trim();
                if (!branchId) return;
                const messages = readChat(branchId).map(clone);
                const memories = readMemories(branchId).map(clone);
                const uiRuntime = readUiRuntime(branchId).map(clone);
                totalMessages += messages.length;
                totalMemories += memories.length;
                totalUiStates += uiRuntime.length;
                branchChats.push({
                    branchId,
                    branchName: text(branch.name),
                    messages,
                    memories,
                    uiRuntime
                });
                branchMeta.push({
                    ...(clone(branch) || {}),
                    id: branchId,
                    floorCount: countFloors(messages),
                    messageCount: messages.filter(message => ['user', 'assistant'].includes(text(message?.role))).length,
                    wordCount: countWords(messages)
                });
            });

            if (!branchChats.length) return null;
            if (!totalMessages && !totalMemories && !totalUiStates) return null;

            const activeId = text(safeCall(getActiveBranchId)).trim();
            const manifest = {
                type: EXPORT_TYPE,
                version: EXPORT_VERSION,
                characterName: text(character.name),
                exportedAt: new Date().toISOString(),
                includesUiState: totalUiStates > 0,
                includesMemories: totalMemories > 0,
                uiTemplateMeta: asArray(safeCall(getUiTemplateMeta)).filter(isRecord).map(clone),
                activeBranchId: branchChats.some(branch => branch.branchId === activeId) ? activeId : branchChats[0].branchId,
                branches: branchMeta
            };
            return { manifest, branchChats };
        };

        const exportToBlob = () => {
            const data = buildExport();
            if (!data) return null;
            const BlobCtor = resolveBlob();
            if (!BlobCtor) throw new Error('当前环境不支持 Blob，无法生成导出文件');
            const lines = [data.manifest, ...data.branchChats].map(record => JSON.stringify(record));
            return new BlobCtor([lines.join('\n')], { type: 'application/x-ndjson;charset=utf-8' });
        };

        const exportFileName = (date) => {
            const character = safeCall(getCharacter) || {};
            const name = sanitizeFileName(character.name) || 'character';
            return `${name}_全部分支_${stampOf(date)}${PROMPT_FILE_SUFFIX}`;
        };

        // 宿主注入的 download 只负责搬运字节，这里不关心 <a download> 还是手机保存。
        const exportAndDownload = () => {
            const blob = exportToBlob();
            if (!blob) return '';
            if (typeof download !== 'function') throw new Error('宿主没有提供下载函数');
            const fileName = exportFileName();
            download(blob, fileName);
            return fileName;
        };

        // ---- 导入 ----

        // 解析 NDJSON。返回 { manifest, branches: Map<branchId, {branchId, branch, messages, memories, uiRuntime}>, warnings }。
        // 脏输入策略：manifest 缺失 / 类型或版本不认识 → 抛清晰错误；
        // 单个分支行损坏 → 跳过并记 warning，不抛未捕获异常。
        const parseImport = (input) => {
            const raw = text(input).replace(/^\uFEFF/, '');
            if (!raw.trim()) throw new Error('导入内容为空，请选择导出的 .jsonl 文件');
            const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
            if (!lines.length) throw new Error('导入内容为空，请选择导出的 .jsonl 文件');

            const warnings = [];
            let manifest = null;
            const payloads = new Map();

            lines.forEach((line, index) => {
                let record;
                try { record = JSON.parse(line); }
                catch (_) {
                    if (index === 0) throw new Error('导入文件第 1 行不是有效的 JSON：manifest 缺失或文件不是 NDJSON 格式');
                    warnings.push(`第 ${index + 1} 行 JSON 损坏，已跳过`);
                    return;
                }
                if (!isRecord(record)) {
                    if (index === 0) throw new Error('导入文件第 1 行不是有效的 manifest 对象');
                    warnings.push(`第 ${index + 1} 行不是对象，已跳过`);
                    return;
                }
                if (index === 0) {
                    manifest = record;
                    return;
                }
                const branchId = text(record.branchId).trim();
                if (!branchId) {
                    warnings.push(`第 ${index + 1} 行缺少 branchId，已跳过`);
                    return;
                }
                if (payloads.has(branchId)) {
                    warnings.push(`分支「${branchId}」重复出现，只保留第一条`);
                    return;
                }
                // messages 必须是数组：缺字段或类型不对都说明这一行不完整。
                // 跳过的代价只是这一分支没导入，绝不按「空数组」处理——否则 replace 模式会把宿主已有聊天清空。
                if (!Array.isArray(record.messages)) {
                    warnings.push(`分支「${branchId}」的 messages 缺失或不是数组，已跳过`);
                    return;
                }
                payloads.set(branchId, {
                    branchId,
                    branchName: text(record.branchName),
                    messages: asArray(record.messages).filter(isRecord).map(clone),
                    memories: asArray(record.memories).filter(isRecord).map(clone),
                    uiRuntime: asArray(record.uiRuntime).filter(isRecord).map(clone)
                });
            });

            if (!manifest) throw new Error('导入文件缺少 manifest，无法识别这是不是完整聊天导出');
            const type = text(manifest.type).trim();
            if (type !== EXPORT_TYPE) {
                throw new Error(`不是完整聊天导出文件（类型：${type || '未知'}，期望 ${EXPORT_TYPE}）`);
            }
            const version = Number(manifest.version);
            if (!Number.isFinite(version)) throw new Error('导出文件缺少版本号，无法导入');
            if (version !== EXPORT_VERSION) {
                throw new Error(`不支持的分支聊天版本：${text(manifest.version)}（本机支持 v${EXPORT_VERSION}）`);
            }
            const declared = asArray(manifest.branches).filter(isRecord);
            if (!declared.length) throw new Error('导出文件里没有分支信息');

            const metaById = new Map();
            declared.forEach((meta) => {
                const id = text(meta.id).trim();
                if (id && !metaById.has(id)) metaById.set(id, clone(meta));
            });

            const branches = new Map();
            payloads.forEach((payload, branchId) => {
                const meta = metaById.get(branchId);
                if (!meta) {
                    warnings.push(`分支「${branchId}」不在 manifest 里，已跳过`);
                    return;
                }
                branches.set(branchId, { ...payload, branch: meta });
            });
            metaById.forEach((meta, id) => {
                if (!branches.has(id)) {
                    warnings.push(`manifest 里的分支「${text(meta.name) || id}」没有聊天记录，已跳过`);
                }
            });
            if (!branches.size) throw new Error('导出文件里没有可导入的分支聊天记录');

            return { manifest: clone(manifest), branches, warnings };
        };

        // 写入全部分支。merge：按分支 id 合并（已有消息保留、新消息追加去重）；replace：整分支覆盖。
        // 返回 { ok, branches, messages, memories, uiStates, warnings, totals }
        // messages / memories / uiStates 是「本次实际新增（replace 时为写入）的条数」，totals 是导入后合计。
        const importAll = async (input, importOptions = {}) => {
            const mode = importOptions?.mode === undefined ? 'merge' : text(importOptions.mode).trim();
            if (!IMPORT_MODES.includes(mode)) throw new Error(`不支持的导入模式：${mode || '空'}（可选 merge / replace）`);

            const parsed = parseImport(input);
            const warnings = [...parsed.warnings];
            let addedMessages = 0;
            let addedMemories = 0;
            let addedUiStates = 0;
            const totals = { branches: 0, messages: 0, memories: 0, uiStates: 0 };

            for (const [branchId, payload] of parsed.branches) {
                const writeChat = requireSetter(setChat, '聊天记录');
                let messages = payload.messages;
                if (mode === 'merge') {
                    const merged = mergeMessages(readChat(branchId), payload.messages);
                    messages = merged.records;
                    if (merged.added > 0) await writeChat(branchId, merged.records);
                    addedMessages += merged.added;
                } else {
                    await writeChat(branchId, messages);
                    addedMessages += messages.length;
                }

                const hasMemories = payload.memories.length > 0;
                let memories = payload.memories;
                if (mode === 'merge') {
                    if (hasMemories) {
                        const merged = mergeRecords(readMemories(branchId), payload.memories, memoryKeyOf);
                        memories = merged.records;
                        if (merged.added > 0) await requireSetter(setMemories, '总结记忆')(branchId, merged.records);
                        addedMemories += merged.added;
                    } else {
                        memories = readMemories(branchId);
                    }
                } else {
                    await requireSetter(setMemories, '总结记忆')(branchId, memories);
                    addedMemories += memories.length;
                }

                const hasRuntime = payload.uiRuntime.length > 0;
                let uiRuntime = payload.uiRuntime;
                if (mode === 'merge') {
                    if (hasRuntime) {
                        const merged = mergeRecords(readUiRuntime(branchId), payload.uiRuntime, uiRuntimeKeyOf);
                        uiRuntime = merged.records;
                        if (merged.added > 0) await requireSetter(setUiRuntime, 'UI 状态')(branchId, merged.records);
                        addedUiStates += merged.added;
                    } else {
                        uiRuntime = readUiRuntime(branchId);
                    }
                } else {
                    await requireSetter(setUiRuntime, 'UI 状态')(branchId, uiRuntime);
                    addedUiStates += uiRuntime.length;
                }

                totals.branches += 1;
                totals.messages += messages.length;
                totals.memories += memories.length;
                totals.uiStates += uiRuntime.length;
            }

            return {
                ok: true,
                branches: parsed.branches.size,
                messages: addedMessages,
                memories: addedMemories,
                uiStates: addedUiStates,
                warnings,
                totals
            };
        };

        // 当前实际数据量，用于导出前的提示与统计。
        const stats = () => {
            const branches = listBranches();
            let messages = 0;
            let memories = 0;
            let uiStates = 0;
            branches.forEach((branch) => {
                const branchId = text(branch.id).trim();
                if (!branchId) return;
                messages += readChat(branchId).length;
                memories += readMemories(branchId).length;
                uiStates += readUiRuntime(branchId).length;
            });
            return { branches: branches.length, messages, memories, uiStates };
        };

        return {
            EXPORT_TYPE,
            EXPORT_VERSION,
            buildExport,
            exportToBlob,
            exportFileName,
            exportAndDownload,
            parseImport,
            importAll,
            stats
        };
    };

    window.RPHubChatExportFull = Object.freeze({ create, EXPORT_TYPE, EXPORT_VERSION });
})();
