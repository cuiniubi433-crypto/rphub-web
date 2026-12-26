/* 工坊原生 shim 与网页宿主的消息协议；业务存储及项目关联授权由宿主注入。 */
(function () {
    'use strict';
    const IMPORT_TYPE = 'MOJAN_IMPORT_CARD_TO_CHAT';
    const LIBRARY_TYPE = 'MOJAN_LIST_MYRP_UI_TEMPLATES';
    const LIST_CHARS_TYPE = 'MOJAN_LIST_MYRP_CHARS';
    const CHAT_LOG_TYPE = 'MOJAN_GET_MYRP_CHAT_LOG';
    const IMG_CONFIG_TYPE = 'MOJAN_GET_IMAGE_GEN_CONFIG';
    const IMG_GEN_TYPE = 'MOJAN_GENERATE_IMAGE';
    const IMG_SET_MODEL_TYPE = 'MOJAN_SET_IMAGE_MODEL';
    const IMG_OPEN_SETTINGS_TYPE = 'MOJAN_OPEN_IMAGE_SETTINGS';
    const SAVE_GALLERY_TYPE = 'MOJAN_SAVE_IMAGE_TO_GALLERY';
    const PLAZA_PACK_TYPE = 'MOJAN_OPEN_PLAZA_PACK';
    const NOVEL_HANDOFF_TYPE = 'MOJAN_OPEN_NOVEL_HANDOFF';
    const ALL_TYPES = new Set([
        IMPORT_TYPE, LIBRARY_TYPE, LIST_CHARS_TYPE, CHAT_LOG_TYPE,
        IMG_CONFIG_TYPE, IMG_GEN_TYPE, IMG_SET_MODEL_TYPE,
        IMG_OPEN_SETTINGS_TYPE, SAVE_GALLERY_TYPE, PLAZA_PACK_TYPE, NOVEL_HANDOFF_TYPE
    ]);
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
        if (!['new', 'update', 'sync-current', 'lossless-update'].includes(data.mode)) {
            throw new Error('导入方式不支持：' + String(data.mode || ''));
        }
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
            chatUuid: boundedId(data.chatUuid, '聊天角色标识'),
            keepWorldInfo: data.keepWorldInfo === true,
            projectName: typeof data.projectName === 'string' ? data.projectName.slice(0, 200) : ''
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

    function create({
        getFrame, importCard, listTemplates, listCharacters, getChatLog,
        getImageConfig, generateImage, setImageModel, openImageSettings,
        saveImageToGallery, openPlazaPack, openNovelHandoff,
        origin = location.origin
    } = {}) {
        let importPending = false;
        const handleMessage = async event => {
            const data = event?.data;
            if (!isRecord(data) || !ALL_TYPES.has(data.type)) return false;
            const source = event.source;
            // getFrame 必须指向当前真实工坊，不能将其它同源 iframe / popup 当授权调用方。
            if (!source || source !== getFrame?.()?.contentWindow || event.origin !== origin) return false;
            const needsReqId = ![IMG_OPEN_SETTINGS_TYPE, PLAZA_PACK_TYPE, NOVEL_HANDOFF_TYPE].includes(data.type);
            if (needsReqId && (typeof data.requestId !== 'string' || !REQUEST_ID.test(data.requestId))) return false;
            const replyWith = (replyType, payload) => {
                // 导入可能切换视图卸载工坊，不能因旧窗口已关闭而把已成功保存误报为失败。
                try { source.postMessage({ type: replyType, requestId: data.requestId, ...payload }, event.origin); } catch (_) {}
            };
            const reply = payload => replyWith(data.type === IMPORT_TYPE ? 'MOJAN_IMPORT_CARD_RESULT' : 'MOJAN_MYRP_UI_TEMPLATES_LIST', payload);

            if (data.type === IMG_OPEN_SETTINGS_TYPE) {
                openImageSettings?.();
                return true;
            }
            if (data.type === PLAZA_PACK_TYPE) {
                openPlazaPack?.();
                return true;
            }
            if (data.type === NOVEL_HANDOFF_TYPE) {
                openNovelHandoff?.(data);
                return true;
            }
            if (data.type === LIST_CHARS_TYPE) {
                try {
                    const characters = typeof listCharacters === 'function' ? await listCharacters() : [];
                    replyWith('MOJAN_MYRP_CHARS_LIST', { ok: true, characters: Array.isArray(characters) ? characters : [] });
                } catch (error) {
                    replyWith('MOJAN_MYRP_CHARS_LIST', { ok: false, characters: [], error: String(error?.message || '读取角色列表失败') });
                }
                return true;
            }
            if (data.type === CHAT_LOG_TYPE) {
                try {
                    if (typeof getChatLog !== 'function') throw new Error('聊天记录读取尚未就绪');
                    const log = await getChatLog();
                    replyWith('MOJAN_MYRP_CHAT_LOG_REPLY', { ok: true, ...(log || {}) });
                } catch (error) {
                    replyWith('MOJAN_MYRP_CHAT_LOG_REPLY', { ok: false, error: String(error?.message || '读取聊天记录失败') });
                }
                return true;
            }
            if (data.type === IMG_CONFIG_TYPE) {
                try {
                    if (typeof getImageConfig !== 'function') throw new Error('生图配置尚未就绪');
                    replyWith('MOJAN_IMAGE_GEN_CONFIG_REPLY', { ok: true, config: await getImageConfig() });
                } catch (error) {
                    replyWith('MOJAN_IMAGE_GEN_CONFIG_REPLY', { ok: false, error: String(error?.message || '读取生图配置失败') });
                }
                return true;
            }
            if (data.type === IMG_SET_MODEL_TYPE) {
                try {
                    if (typeof setImageModel !== 'function') throw new Error('当前环境不支持从工坊切换生图模型');
                    const res = await setImageModel(String(data.model || '').trim());
                    replyWith('MOJAN_SET_IMAGE_MODEL_REPLY', { ok: true, ...(res || {}) });
                } catch (error) {
                    replyWith('MOJAN_SET_IMAGE_MODEL_REPLY', { ok: false, error: String(error?.message || '切换生图模型失败') });
                }
                return true;
            }
            if (data.type === IMG_GEN_TYPE) {
                try {
                    if (typeof generateImage !== 'function') throw new Error('当前环境尚未接入工坊生图');
                    const res = await generateImage(data);
                    replyWith('MOJAN_GENERATE_IMAGE_RESULT', res && typeof res === 'object' ? res : { ok: false, error: '生图未返回结果' });
                } catch (error) {
                    replyWith('MOJAN_GENERATE_IMAGE_RESULT', { ok: false, needSetup: !!error?.needSetup, error: String(error?.message || '生图失败') });
                }
                return true;
            }
            if (data.type === SAVE_GALLERY_TYPE) {
                try {
                    if (typeof saveImageToGallery !== 'function') {
                        replyWith('MOJAN_SAVE_IMAGE_TO_GALLERY_RESULT', { ok: false, error: '网页版暂未内置独立画廊，请直接点击下载保存图片' });
                        return true;
                    }
                    const res = await saveImageToGallery(data);
                    replyWith('MOJAN_SAVE_IMAGE_TO_GALLERY_RESULT', res && typeof res === 'object' ? res : { ok: false, error: '保存失败' });
                } catch (error) {
                    replyWith('MOJAN_SAVE_IMAGE_TO_GALLERY_RESULT', { ok: false, error: String(error?.message || '保存失败') });
                }
                return true;
            }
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
                reply({ ok: true, name, ...(result?.chatUuid ? { chatUuid: result.chatUuid } : {}), ...(result?.action ? { action: result.action } : {}) });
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
