/* RP Hub 副驾引擎 —— 聊天里直接改卡的 AI Agent。
 *
 * 对标墨匠「AI 工程副驾」的能力面，但完全跑在 RP Hub 里，不依赖墨匠 iframe：
 *   - 读工程（read / list / search）→ 定位问题
 *   - 写工程（set / replace / add_item / remove_item / batch_worldbook / ui_template）
 *   - 先看后改：写入前给方案，等用户确认
 *   - 改完热同步到当前角色，当前楼层与下一轮对话立即生效
 *
 * 设计约束（和墨匠一致）：
 *   1) 只读动作不需要确认；写入动作必须经过 review 流程。
 *   2) 只允许改 data.* 里的卡片内容，不能碰流程状态与运行配置。
 *   3) 世界书条目不能用改 ID 的方式重排；整条替换不能丢原有字段。
 *   4) 方案笔记（agentNotes）跨轮次保留，不会被清空。
 */
(function () {
    'use strict';

    // 可编辑的卡片字段白名单。不在表里的路径一律拒绝写入。
    const FIELD_LABELS = Object.freeze({
        'data.name': '卡名',
        'data.description': '简介',
        'data.personality': '性格',
        'data.scenario': '场景',
        'data.first_mes': '开场白',
        'data.mes_example': '示例对话',
        'data.alternate_greetings': '备选开场',
        'data.system_prompt': '系统提示',
        'data.post_history_instructions': '历史后指令',
        'data.creator_notes': '作者说明',
        'data.tags': '标签',
        'data.character_book': '世界书',
        'data.extensions.regex_scripts': '正则',
        'data.uiTemplates': '界面模板',
        'data.extensions.rp_studio.agentNotes': '方案笔记',
        'data.extensions.rp_studio.agentOutline': '大纲',
        'data.extensions.rp_studio.agentPlan': '计划'
    });

    // 永远不许写的路径（流程状态、运行配置）。
    const LOCKED_PATHS = Object.freeze([
        'data.extensions.rp_studio.agentLedger',
        'data.extensions.rp_studio.displayMode',
        'data.extensions.rp_studio.pipeline'
    ]);

    // 只读动作：执行后不改卡片，因此不需要用户确认。
    const READ_ACTIONS = Object.freeze([
        'read', 'list', 'search', 'source', 'history', 'guide',
        'check', 'facts', 'try_trigger', 'playtest', 'run_audit', 'status'
    ]);

    // 写入动作。
    const WRITE_ACTIONS = Object.freeze([
        'set', 'replace', 'add_item', 'remove_item', 'batch_worldbook',
        'ui_template', 'display_rule', 'set_brief', 'index_facts'
    ]);

    const LIMITS = Object.freeze({
        inputChars: 3000,
        messageChars: 8000,
        messages: 100,
        readChars: 20000,
        searchResults: 30,
        batchWorldbookMax: 24,
        notesChars: 4000,
        planChars: 8000
    });

    const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

    const fieldLabel = (path) => {
        const key = Object.keys(FIELD_LABELS).find((k) => path === k || String(path).startsWith(k + '.'));
        return key ? FIELD_LABELS[key] : '工程内容';
    };

    const isReadAction = (action) => READ_ACTIONS.includes(action);
    const isWriteAction = (action) => WRITE_ACTIONS.includes(action);

    // 路径是否允许写入：必须在白名单前缀下，且不在锁定名单中。
    const writablePath = (path) => {
        if (typeof path !== 'string' || !path.startsWith('data.')) return false;
        if (LOCKED_PATHS.some((locked) => path === locked || path.startsWith(locked + '.'))) return false;
        return Object.keys(FIELD_LABELS).some((key) => path === key || path.startsWith(key + '.'));
    };

    const pathParts = (path) => String(path).split('.');

    // 读取卡片某个路径的值。
    const getPath = (card, path) => {
        let node = card;
        for (const key of pathParts(path)) {
            if (node === undefined || node === null) return undefined;
            node = node[key];
        }
        return node;
    };

    // 写入卡片某个路径。路径必须先通过 writablePath 校验。
    const setPath = (card, path, value) => {
        if (!writablePath(path)) {
            throw new Error('这个位置不是可编辑的卡片内容：' + path);
        }
        const parts = pathParts(path);
        const last = parts.pop();
        let node = card;
        for (const key of parts) {
            if (node[key] === undefined || node[key] === null) node[key] = {};
            if (typeof node[key] !== 'object') {
                throw new Error('上级路径不是对象，无法写入：' + path);
            }
            node = node[key];
        }
        if (value === undefined) {
            if (Array.isArray(node)) node.splice(Number(last), 1);
            else delete node[last];
        } else {
            node[last] = value;
        }
        return card;
    };

    // 世界书条目完整性：整条替换时原字段不能丢，条目要有 content。
    const assertWorldInfoShape = (before, after) => {
        const beforeRows = Array.isArray(before) ? before : [];
        const afterRows = Array.isArray(after) ? after : [];
        // 重复 ID 检测：新增重复才报错（原有重复不清算）。
        const countIds = (rows) => {
            const counts = new Map();
            rows.forEach((row) => {
                const id = String(row?.id ?? '');
                if (!id) return;
                counts.set(id, (counts.get(id) || 0) + 1);
            });
            return counts;
        };
        const beforeCounts = countIds(beforeRows);
        const afterCounts = countIds(afterRows);
        for (const [id, count] of afterCounts) {
            if (count > 1 && count > (beforeCounts.get(id) || 1)) {
                throw new Error('世界书条目 ID 重复：' + id + '。排序请调整列表顺序，不要改 ID。');
            }
        }
        // 每条必须有正文
        afterRows.forEach((row, index) => {
            if (!row || typeof row !== 'object' || Array.isArray(row)) {
                throw new Error('世界书第 ' + (index + 1) + ' 条不是有效对象');
            }
            if (typeof row.content !== 'string') {
                throw new Error('世界书第 ' + (index + 1) + ' 条缺少正文 content');
            }
        });
        return true;
    };

    // 整条替换时的字段缺失检查（避免用局部对象覆盖掉原有字段）。
    const assertNoMissingFields = (oldValue, newValue, prefix) => {
        if (!oldValue || typeof oldValue !== 'object' || Array.isArray(oldValue)) return true;
        for (const key of Object.keys(oldValue)) {
            if (!Object.prototype.hasOwnProperty.call(newValue || {}, key)) {
                throw new Error('整条替换缺少原字段 ' + prefix + '.' + key + '。只改某几个字段请用具体路径。');
            }
            assertNoMissingFields(oldValue[key], newValue[key], prefix + '.' + key);
        }
        return true;
    };

    // ── 卡片清单：给模型一份「工程目录」，别让它瞎猜 ──
    const buildInventory = (card) => {
        const data = card?.data || card || {};
        const book = Array.isArray(data.character_book?.entries) ? data.character_book.entries : [];
        const regex = Array.isArray(data.extensions?.regex_scripts) ? data.extensions.regex_scripts : [];
        const ui = Array.isArray(data.uiTemplates) ? data.uiTemplates : [];
        return {
            name: String(data.name || ''),
            counts: {
                worldInfo: book.length,
                regex: regex.length,
                uiTemplates: ui.length,
                descriptionChars: String(data.description || '').length,
                firstMesChars: String(data.first_mes || '').length
            },
            worldInfo: book.map((entry, index) => ({
                index,
                id: entry?.id ?? '',
                comment: String(entry?.comment || entry?.name || ''),
                keys: Array.isArray(entry?.keys) ? entry.keys.slice(0, 8) : [],
                constant: !!entry?.constant,
                enabled: entry?.enabled !== false,
                contentChars: String(entry?.content || '').length
            })),
            regex: regex.map((script, index) => ({
                index,
                name: String(script?.name || script?.scriptName || ''),
                enabled: script?.enabled !== false,
                placement: String(script?.placement || ''),
                scope: String(script?.scope || '')
            })),
            uiTemplates: ui.map((template, index) => ({
                index,
                id: String(template?.id || ''),
                name: String(template?.name || ''),
                enabled: template?.enabled !== false,
                placement: String(template?.placement || 'bottom')
            }))
        };
    };

    // ── 只读动作实现 ──
    const readAction = (card, args) => {
        const path = String(args.path || '').trim();
        if (!path) throw new Error('read 需要 path，例如 data.character_book');
        if (!path.startsWith('data.')) throw new Error('path 必须以 data. 开头');
        const value = getPath(card, path);
        if (value === undefined) throw new Error('这个路径没有内容：' + path);
        const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        return {
            path,
            label: fieldLabel(path),
            text: text.slice(0, LIMITS.readChars),
            truncated: text.length > LIMITS.readChars,
            totalChars: text.length
        };
    };

    const listAction = (card) => buildInventory(card);

    const searchAction = (card, args) => {
        const keyword = String(args.query || '').trim();
        if (!keyword) throw new Error('search 需要 query 关键词');
        const lower = keyword.toLowerCase();
        const hits = [];
        const data = card?.data || card || {};
        const book = Array.isArray(data.character_book?.entries) ? data.character_book.entries : [];
        book.forEach((entry, index) => {
            const haystack = [
                entry?.comment, entry?.name,
                ...(Array.isArray(entry?.keys) ? entry.keys : []),
                entry?.content
            ].filter(Boolean).join('\n');
            if (haystack.toLowerCase().includes(lower)) {
                hits.push({
                    kind: 'worldInfo',
                    index,
                    path: 'data.character_book.entries.' + index,
                    title: String(entry?.comment || entry?.name || '世界书 ' + (index + 1)),
                    snippet: String(entry?.content || '').slice(0, 160)
                });
            }
        });
        // 顶层字段也搜
        for (const key of ['name', 'description', 'personality', 'first_mes', 'creator_notes']) {
            const value = data[key];
            if (typeof value === 'string' && value.toLowerCase().includes(lower)) {
                hits.push({
                    kind: 'field',
                    path: 'data.' + key,
                    title: fieldLabel('data.' + key),
                    snippet: value.slice(0, 160)
                });
            }
        }
        return { query: keyword, total: hits.length, hits: hits.slice(0, LIMITS.searchResults) };
    };

    // ── 写入动作：只产出「变更意图」，由宿主确认后 apply ──
    const planWrite = (card, action, args) => {
        const before = clone(card);
        const after = clone(card);
        const changes = [];

        if (action === 'set' || action === 'replace') {
            const path = String(args.path || '').trim();
            if (!writablePath(path)) throw new Error('不能修改这个路径：' + path);
            const value = args.value;
            if (action === 'set' && ['data.character_book', 'data.extensions.regex_scripts', 'data.uiTemplates'].some((k) => path === k)) {
                // 整体替换数组风险高，提示改用 add_item / remove_item / batch_worldbook
                throw new Error('整段替换 ' + fieldLabel(path) + ' 风险太高。请用 add_item / remove_item / batch_worldbook 逐条改。');
            }
            if (path === 'data.character_book') {
                assertWorldInfoShape(getPath(before, path), value);
            }
            setPath(after, path, value);
            changes.push({ path, label: fieldLabel(path), from: getPath(before, path), to: value });
        } else if (action === 'add_item') {
            const path = String(args.path || '').trim();
            if (!writablePath(path)) throw new Error('不能修改这个路径：' + path);
            const current = getPath(before, path);
            if (!Array.isArray(current)) throw new Error('add_item 只能用在本就是列表的路径上：' + path);
            const next = current.slice();
            next.push(args.value);
            if (path === 'data.character_book.entries') assertWorldInfoShape(current, next);
            setPath(after, path, next);
            changes.push({ path, label: fieldLabel(path), added: args.value });
        } else if (action === 'remove_item') {
            const path = String(args.path || '').trim();
            if (!writablePath(path)) throw new Error('不能修改这个路径：' + path);
            const current = getPath(before, path);
            if (!Array.isArray(current)) throw new Error('remove_item 只能用在本就是列表的路径上：' + path);
            const index = Number(args.index);
            if (!Number.isInteger(index) || index < 0 || index >= current.length) {
                throw new Error('要删除的序号不存在：' + args.index);
            }
            const next = current.slice();
            const removed = next.splice(index, 1)[0];
            setPath(after, path, next);
            changes.push({ path, label: fieldLabel(path), removed });
        } else if (action === 'batch_worldbook') {
            // 批量改世界书：按序号挑条目，对指定字段统一改值。
            const indices = Array.isArray(args.indices) ? args.indices.map(Number).filter(Number.isInteger) : [];
            if (!indices.length) throw new Error('batch_worldbook 需要 indices 序号数组');
            if (indices.length > LIMITS.batchWorldbookMax) {
                throw new Error('一次最多批量处理 ' + LIMITS.batchWorldbookMax + ' 条');
            }
            const book = getPath(before, 'data.character_book.entries');
            if (!Array.isArray(book)) throw new Error('当前卡没有世界书');
            const patch = args.patch && typeof args.patch === 'object' ? args.patch : null;
            if (!patch) throw new Error('batch_worldbook 需要 patch 指明要改哪些字段');
            const next = clone(book);
            indices.forEach((index) => {
                if (!next[index]) throw new Error('世界书序号不存在：' + index);
                Object.assign(next[index], patch);
            });
            assertWorldInfoShape(book, next);
            setPath(after, 'data.character_book.entries', next);
            changes.push({ path: 'data.character_book.entries', label: '世界书', batch: indices, patch });
        } else if (action === 'ui_template') {
            // 改 UI 模板：按 id 或序号定位，只改给定字段。
            const ui = getPath(before, 'data.uiTemplates');
            if (!Array.isArray(ui)) throw new Error('当前卡没有 UI 模板');
            const next = clone(ui);
            const index = Number.isInteger(Number(args.index)) && args.index !== undefined && args.index !== null
                ? Number(args.index)
                : next.findIndex((t) => String(t?.id || '') === String(args.id || ''));
            if (index < 0 || !next[index]) throw new Error('找不到要改的 UI 模板');
            const patch = args.patch && typeof args.patch === 'object' ? args.patch : null;
            if (!patch) throw new Error('ui_template 需要 patch 指明要改哪些字段');
            Object.assign(next[index], patch);
            setPath(after, 'data.uiTemplates', next);
            changes.push({ path: 'data.uiTemplates', label: '界面模板', index, patch });
        } else if (action === 'set_brief' || action === 'index_facts') {
            const path = 'data.extensions.rp_studio.agentNotes';
            const current = getPath(before, path) || {};
            const next = Object.assign({}, current, args.value || {});
            setPath(after, path, next);
            changes.push({ path, label: '方案笔记', to: next });
        } else {
            throw new Error('不支持的写入动作：' + action);
        }

        return { before, after, changes };
    };

    // ── 工具定义：交给模型做 function calling ──
    const buildToolDefinitions = () => ([{
        type: 'function',
        function: {
            name: 'card_read',
            description: '读取卡片某个字段的完整内容。path 用 data. 开头的路径，例如 data.character_book、data.description、data.uiTemplates.0.htmlTemplate。只看不改。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '字段路径，例如 data.character_book.entries.3' },
                    reason: { type: 'string', description: '可选，一句话说明为什么要看' }
                },
                required: ['path'],
                additionalProperties: false
            }
        }
    }, {
        type: 'function',
        function: {
            name: 'card_list',
            description: '列出当前卡的工程目录：世界书条目（序号/标题/关键词/字数）、正则、UI 模板、各字段字数。不确定改哪一条时先用它。',
            parameters: { type: 'object', properties: {}, additionalProperties: false }
        }
    }, {
        type: 'function',
        function: {
            name: 'card_search',
            description: '在卡片里搜关键词，返回命中的世界书条目与顶层字段（含序号与路径）。',
            parameters: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: '要搜的词' },
                    reason: { type: 'string', description: '可选，说明用途' }
                },
                required: ['query'],
                additionalProperties: false
            }
        }
    }, {
        type: 'function',
        function: {
            name: 'card_set',
            description: '把某个字段改成新值。只能改卡片内容字段，不能改流程状态。改世界书/正则/UI 整段数组请改用 add_item、remove_item、batch_worldbook、ui_template。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '字段路径，例如 data.first_mes' },
                    value: { description: '新值。字符串字段直接给字符串，结构化字段给对象/数组' },
                    reason: { type: 'string', description: '改这里的原因，会显示给用户' }
                },
                required: ['path', 'value'],
                additionalProperties: false
            }
        }
    }, {
        type: 'function',
        function: {
            name: 'card_add_item',
            description: '往列表末尾加一项，例如给世界书加一条、给备选开场加一条。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '列表路径，例如 data.character_book.entries' },
                    value: { description: '要加入的完整对象' },
                    reason: { type: 'string', description: '为什么要加' }
                },
                required: ['path', 'value'],
                additionalProperties: false
            }
        }
    }, {
        type: 'function',
        function: {
            name: 'card_remove_item',
            description: '删除列表里指定序号的一项。',
            parameters: {
                type: 'object',
                properties: {
                    path: { type: 'string', description: '列表路径' },
                    index: { type: 'integer', minimum: 0, description: '要删除的序号（从 0 开始）' },
                    reason: { type: 'string', description: '为什么要删' }
                },
                required: ['path', 'index'],
                additionalProperties: false
            }
        }
    }, {
        type: 'function',
        function: {
            name: 'card_batch_worldbook',
            description: '批量修改世界书条目的指定字段（例如统一打开常驻、统一改插入位置）。一次最多 24 条。',
            parameters: {
                type: 'object',
                properties: {
                    indices: { type: 'array', items: { type: 'integer', minimum: 0 }, description: '要改的条目序号' },
                    patch: { type: 'object', description: '要统一写入的字段，例如 {"constant": true}' },
                    reason: { type: 'string', description: '为什么要批量改' }
                },
                required: ['indices', 'patch'],
                additionalProperties: false
            }
        }
    }, {
        type: 'function',
        function: {
            name: 'card_ui_template',
            description: '修改某个 UI 模板的字段（htmlTemplate / enabled / placement / initialVariableState）。用 index 或 id 定位。',
            parameters: {
                type: 'object',
                properties: {
                    index: { type: 'integer', minimum: 0, description: '模板序号；不确定就用 id' },
                    id: { type: 'string', description: '模板 id' },
                    patch: { type: 'object', description: '要改的字段，例如 {"htmlTemplate": "<div>…</div>"}' },
                    reason: { type: 'string', description: '为什么要改' }
                },
                required: ['patch'],
                additionalProperties: false
            }
        }
    }]);

    // ── 副驾主体 ──
    const create = (options) => {
        const opts = options || {};
        const getCard = typeof opts.getCard === 'function' ? opts.getCard : () => null;
        const applyCard = typeof opts.applyCard === 'function' ? opts.applyCard : () => {};
        const getApiConfig = typeof opts.getApiConfig === 'function' ? opts.getApiConfig : () => ({});
        const requestChat = opts.requestChat;
        const onChange = typeof opts.onChange === 'function' ? opts.onChange : () => {};
        const showToast = typeof opts.showToast === 'function' ? opts.showToast : () => {};

        const Vue = window.Vue;
        const reactive = Vue?.reactive || ((value) => value);

        const state = reactive({
            open: false,
            busy: false,
            messages: [],       // { role, content, toolCalls?, error? }
            input: '',
            pending: null,      // { changes, before, after, title, summary }
            error: '',
            step: '',           // 当前阶段提示
            lastAppliedAt: 0
        });

        const pushMessage = (role, content, extra) => {
            state.messages.push(Object.assign({
                id: 'cop-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
                role,
                content: String(content || '').slice(0, LIMITS.messageChars),
                at: Date.now()
            }, extra || {}));
            if (state.messages.length > LIMITS.messages) {
                state.messages.splice(0, state.messages.length - LIMITS.messages);
            }
            onChange();
            return state.messages[state.messages.length - 1];
        };

        // 执行只读工具
        const runReadTool = (name, args) => {
            const card = getCard();
            if (!card) throw new Error('当前没有选中角色卡');
            if (name === 'card_read') return readAction(card, args || {});
            if (name === 'card_list') return listAction(card);
            if (name === 'card_search') return searchAction(card, args || {});
            throw new Error('未知的只读工具：' + name);
        };

        // 执行写入工具 → 产出待确认方案（不直接改卡）
        const runWriteTool = (name, args) => {
            const card = getCard();
            if (!card) throw new Error('当前没有选中角色卡');
            const map = {
                card_set: 'set',
                card_add_item: 'add_item',
                card_remove_item: 'remove_item',
                card_batch_worldbook: 'batch_worldbook',
                card_ui_template: 'ui_template'
            };
            const action = map[name];
            if (!action) throw new Error('未知的写入工具：' + name);
            const plan = planWrite(card, action, args || {});
            const summary = plan.changes.map((change) => {
                if (change.added !== undefined) return '在「' + change.label + '」新增 1 项';
                if (change.removed !== undefined) return '从「' + change.label + '」删除 1 项';
                if (change.batch) return '批量改「' + change.label + '」' + change.batch.length + ' 条';
                if (change.patch) return '修改「' + change.label + '」的 ' + Object.keys(change.patch).join('、');
                return '修改「' + change.label + '」';
            }).join('；');
            return {
                title: '副驾建议的修改',
                summary,
                changes: plan.changes,
                before: plan.before,
                after: plan.after,
                reason: String(args?.reason || '')
            };
        };

        // 应用待确认方案 → 写回角色卡 → 通知宿主热同步
        const applyPending = async () => {
            const pending = state.pending;
            if (!pending) return false;
            try {
                await applyCard(pending.after, pending.changes);
                state.pending = null;
                state.lastAppliedAt = Date.now();
                pushMessage('assistant', '已应用修改：' + pending.summary + '。当前楼层会立即刷新，下一轮对话用新配置。');
                showToast('副驾修改已生效', 'success');
                onChange();
                return true;
            } catch (error) {
                state.error = String(error?.message || error);
                pushMessage('assistant', '应用修改失败：' + state.error);
                return false;
            }
        };

        const rejectPending = () => {
            if (!state.pending) return false;
            state.pending = null;
            pushMessage('assistant', '已放弃这次修改，卡片没有变化。');
            onChange();
            return true;
        };

        // 单轮：把用户输入 + 工程目录交给模型，处理工具调用，最多几轮
        const send = async (text) => {
            const input = String(text ?? state.input ?? '').trim();
            if (!input) return { ok: false, error: '请先说要改什么' };
            if (state.busy) return { ok: false, error: '副驾还在处理上一条' };
            const card = getCard();
            if (!card) { showToast('先选一个角色卡', 'warning'); return { ok: false, error: '没有卡片' }; }

            state.input = '';
            state.busy = true;
            state.error = '';
            state.step = '正在读工程…';
            pushMessage('user', input);

            try {
                const inventory = buildInventory(card);
                // 会话上下文：系统提示 + 历史 + 本轮
                const history = state.messages.slice(-12).map((m) => ({ role: m.role, content: m.content }));
                const messages = [
                    {
                        role: 'system',
                        content: [
                            '你是 RP Hub 的工程副驾，帮用户在聊天过程中直接修卡片。',
                            '工作方式：先用 card_list / card_read / card_search 看清现状，再决定改什么；没看到内容不要凭猜测修改。',
                            '只读工具可以随意用；写入工具会生成一份待用户确认的方案，用户点确认才会真正写进卡片。',
                            '改世界书、正则、UI 模板这种列表时，用对应的专门工具，不要整段覆盖数组。',
                            '用户说 UI 点不动、面板不显示、某个按钮没反应时，通常是 UI 模板的 htmlTemplate 或变量状态有问题，先读出来再改。',
                            '回答用中文，简洁。动手前一句话说清你要改哪里。'
                        ].join('\n')
                    },
                    {
                        role: 'user',
                        content: '当前工程目录：' + JSON.stringify(inventory) + '\n\n用户的请求：' + input
                    }
                ];
                // 带上最近对话，保留上下文
                if (history.length > 1) {
                    messages.splice(1, 0, ...history.slice(0, -1));
                }

                state.step = '正在思考…';
                if (typeof requestChat !== 'function') {
                    throw new Error('副驾需要可用的对话接口');
                }
                const reply = await requestChat({
                    messages,
                    tools: buildToolDefinitions(),
                    apiConfig: getApiConfig()
                });

                const toolCalls = Array.isArray(reply?.tool_calls) ? reply.tool_calls : [];
                const content = String(reply?.content || '').trim();

                if (content) pushMessage('assistant', content);

                if (!toolCalls.length) {
                    state.step = '';
                    return { ok: true, text: content };
                }

                // 逐个执行工具：只读直接返回结果；写入转成待确认方案
                for (const call of toolCalls) {
                    const name = call?.function?.name;
                    let args = {};
                    try { args = JSON.parse(call?.function?.arguments || '{}'); } catch (_) { args = {}; }
                    state.step = '正在执行：' + name;
                    try {
                        if (['card_read', 'card_list', 'card_search'].includes(name)) {
                            const result = runReadTool(name, args);
                            pushMessage('assistant', '【' + name + '】\n' + JSON.stringify(result, null, 2).slice(0, 4000), { tool: name });
                        } else {
                            const plan = runWriteTool(name, args);
                            state.pending = plan;
                            pushMessage('assistant', '建议修改：' + plan.summary + (plan.reason ? '\n原因：' + plan.reason : ''), { tool: name });
                            break; // 一次只让用户确认一件事
                        }
                    } catch (error) {
                        pushMessage('assistant', '【' + name + ' 失败】' + String(error?.message || error), { error: true });
                    }
                }
                state.step = '';
                return { ok: true };
            } catch (error) {
                state.error = String(error?.message || error);
                state.step = '';
                pushMessage('assistant', '出错了：' + state.error);
                return { ok: false, error: state.error };
            } finally {
                state.busy = false;
                onChange();
            }
        };

        const open = () => { state.open = true; onChange(); };
        const close = () => { state.open = false; onChange(); };
        const clear = () => {
            state.messages = [];
            state.pending = null;
            state.error = '';
            onChange();
        };

        return {
            state,
            open, close, clear, send,
            applyPending, rejectPending,
            // 供测试与外部调用
            inventory: () => buildInventory(getCard()),
            buildToolDefinitions,
            // 纯函数也暴露出来，方便单测
            writablePath, getPath, setPath, fieldLabel,
            isReadAction, isWriteAction,
            LIMITS, FIELD_LABELS
        };
    };

    window.RPHubCopilot = Object.freeze({
        create,
        buildToolDefinitions,
        buildInventory,
        writablePath,
        getPath,
        setPath,
        fieldLabel,
        isReadAction,
        isWriteAction,
        READ_ACTIONS,
        WRITE_ACTIONS,
        FIELD_LABELS,
        LOCKED_PATHS,
        LIMITS
    });
})();
