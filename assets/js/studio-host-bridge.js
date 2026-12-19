/* 工坊原生 shim 与网页宿主的消息协议；业务存储及项目关联授权由宿主注入。 */
(function () {
    'use strict';
    const IMPORT_TYPE = 'MOJAN_IMPORT_CARD_TO_CHAT';
    const LIBRARY_TYPE = 'MOJAN_LIST_MYRP_UI_TEMPLATES';
    const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
    const REQUEST_ID = /^[\w-]{1,80}$/;
    const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const clone = value => JSON.parse(JSON.stringify(value));

    const byteLength = value => {
        const text = JSON.stringify(value);
        return typeof TextEncoder === 'function' ? new TextEncoder().encode(text).byteLength
            : new Blob([text]).size;
    };
    const boundedId = (value, label) => {
        if (value === undefined || value === null || value === '') return '';
        if (typeof value !== 'string' || value.length > 256 || /[\u0000-\u001f]/.test(value)) {
            throw new Error(label + '无效');
        }
        return value.trim();
    };
    const importPayload = data => {
        if (!['new', 'update'].includes(data.mode)) throw new Error('导入方式必须为 new 或 update');
        const card = data.card;
        if (!isRecord(card) || !isRecord(card.data) || typeof card.data.name !== 'string' || !card.data.name.trim()) {
            throw new Error('角色卡缺少有效的 V2 data/name');
        }
        if (card.spec !== undefined && card.spec !== 'chara_card_v2') throw new Error('只支持 V2 角色卡');
        for (const field of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions']) {
            if (card.data[field] != null && typeof card.data[field] !== 'string') throw new Error('角色卡字段 ' + field + ' 必须为字符串');
        }
        if (card.data.character_book != null && !isRecord(card.data.character_book)) throw new Error('角色卡世界书格式无效');
        if (card.data.extensions != null && !isRecord(card.data.extensions)) throw new Error('角色卡扩展格式无效');
        if (data.avatarDataUrl != null && typeof data.avatarDataUrl !== 'string') throw new Error('角色头像格式无效');
        const payload = {
            mode: data.mode,
            card,
            avatarDataUrl: data.avatarDataUrl || '',
            mojanProjectId: boundedId(data.mojanProjectId, '工坊工程标识'),
            chatUuid: boundedId(data.chatUuid, '聊天角色标识')
        };
        if (byteLength(payload) > MAX_IMPORT_BYTES) throw new Error('角色卡与头像总大小超过 32 MB');
        return { ...payload, card: clone(card) };
    };

    const libraryItems = raw => (Array.isArray(raw) ? raw : []).filter(item => isRecord(item) && isRecord(item.template)).map(item => {
        const source = item.template;
        // 仅导出创作配置：运行中的变量/日志/各角色存档绝不作为新卡默认变量。
        const template = {};
        for (const key of ['id', 'name', 'enabled', 'scope', 'order', 'placement', 'htmlTemplate', 'initialVariableState', 'variableSchema', 'updateMode']) {
            if (source[key] !== undefined) template[key] = clone(source[key]);
        }
        if (template.htmlTemplate === undefined && typeof source.template === 'string') template.htmlTemplate = source.template;
        if (!isRecord(template.initialVariableState) && !Array.isArray(template.initialVariableState)) template.initialVariableState = {};
        return { template, sourceLabel: typeof item.sourceLabel === 'string' ? item.sourceLabel.slice(0, 200) : 'MyRP 模板库' };
    });

    function create({ getFrame, importCard, listTemplates, origin = location.origin } = {}) {
        let importPending = false;
        const handleMessage = async event => {
            const data = event?.data;
            if (!isRecord(data) || ![IMPORT_TYPE, LIBRARY_TYPE].includes(data.type)) return false;
            const source = event.source;
            // getFrame 必须指向当前真实工坊，不能将其它同源 iframe / popup 当授权调用方。
            if (!source || source !== getFrame?.()?.contentWindow || event.origin !== origin) return false;
            if (typeof data.requestId !== 'string' || !REQUEST_ID.test(data.requestId)) return false;
            const replyType = data.type === IMPORT_TYPE ? 'MOJAN_IMPORT_CARD_RESULT' : 'MOJAN_MYRP_UI_TEMPLATES_LIST';
            const reply = payload => {
                // 导入可能切换视图卸载工坊，不能因旧窗口已关闭而把已成功保存误报为失败。
                try { source.postMessage({ type: replyType, requestId: data.requestId, ...payload }, event.origin); } catch (_) {}
            };
            if (data.type === LIBRARY_TYPE) {
                try {
                    if (typeof listTemplates !== 'function') throw new Error('模板库尚未就绪');
                    reply({ ok: true, items: libraryItems(await listTemplates()) });
                } catch (error) {
                    reply({ ok: false, error: String(error?.message || '读取模板库失败') });
                }
                return true;
            }
            if (importPending) {
                reply({ ok: false, error: '上一张角色卡仍在导入，请稍后再试' });
                return true;
            }
            importPending = true;
            try {
                const payload = importPayload(data);
                if (typeof importCard !== 'function') throw new Error('角色卡导入尚未就绪');
                const result = await importCard(payload);
                const name = result?.name;
                if (typeof name !== 'string' || !name.trim()) throw new Error('角色卡导入未返回有效角色名称');
                reply({ ok: true, name });
            } catch (error) {
                reply({ ok: false, error: String(error?.message || '导入失败，请重试') });
            } finally {
                importPending = false;
            }
            return true;
        };
        return Object.freeze({ handleMessage });
    }

    window.RPHubStudioHostBridge = Object.freeze({ create });
})();
