/* 副驾宿主适配：请求预算与接口归属；保留官方副驾和试改引擎原字节。 */
(function () {
    'use strict';
    const MAX_REQUEST_CHARS = 80000;
    // 图片按视觉输入计费，base64 长度不等于文本上下文长度；图片原数据仍随请求发送。
    const sizeOf = messages => JSON.stringify(messages, (key, value) => key === 'image_url'
        && typeof value?.url === 'string' && value.url.startsWith('data:image/')
        ? { ...value, url: '[图片内容另计]' } : value).length;
    const readCache = () => {
        for (const key of ['lighthouse-studio:member-10001:zaojingtai.models-cache', 'zaojingtai.models-cache']) {
            try {
                const saved = JSON.parse(localStorage.getItem(key) || 'null');
                if (Array.isArray(saved)) return saved.map(model => String(model || '').trim()).filter(Boolean);
            } catch (_) { /* 保留主聊天回退路径 */ }
        }
        return [];
    };

    function resolveModelConfig(settings, models, pref = 'auto') {
        const engine = window.MyRPMojanCopilot;
        const info = engine.resolveModelConfig(settings, models, pref);
        if (info.isMojanCharity) return info;
        const explicitMojan = pref && !['auto', 'chat', 'mojan'].includes(pref)
            && (pref === info.mojanModel || readCache().includes(pref));
        if (!info.hasMojan || (pref !== 'auto' && !explicitMojan)) return info;
        const dedicated = engine.resolveModelConfig(settings, models, 'mojan');
        if (dedicated.isMojanCharity) return dedicated;
        return {
            ...info,
            apiUrl: dedicated.apiUrl,
            apiKey: dedicated.apiKey,
            model: explicitMojan ? pref : dedicated.model,
            sourceLabel: explicitMojan ? '指定墨匠模型 · ' + pref : '智能优选 · 墨匠模型',
            error: dedicated.error
        };
    }

    const historyGroups = messages => {
        const groups = [];
        for (const message of messages) {
            if (!groups.length || message.role === 'user') groups.push([]);
            groups[groups.length - 1].push(message);
        }
        return groups;
    };
    const READ_ACTIONS = new Set(['read_card_field', 'read_worldbook', 'read_regex', 'read_ui_template', 'read_floors', 'test_trigger', 'check_card', 'inspect_ui']);
    const removableRound = group => {
        const assistant = group[0];
        if (assistant.tool_calls?.length) return assistant.tool_calls.every(call => call.function?.name === 'read_worldbook');
        const parse = window.MyRPMojanCopilot?.parseToolCalls;
        if (!parse) return false;
        // 保留所有写入回执，防止模型忘记本轮已落入补丁的修改而重复创建。
        const calls = parse(assistant.content);
        return calls.every(call => READ_ACTIONS.has(call.action));
    };

    function toolRounds(messages) {
        const rounds = [];
        for (let index = 0; index < messages.length;) {
            const assistant = messages[index++];
            const group = [assistant];
            if (assistant?.role !== 'assistant') throw new Error('副驾工具上下文缺少对应的助手调用');
            if (Array.isArray(assistant.tool_calls) && assistant.tool_calls.length) {
                while (messages[index]?.role === 'tool') group.push(messages[index++]);
                const expected = assistant.tool_calls.map(call => call.id);
                const actual = group.slice(1).map(result => result.tool_call_id);
                if (expected.some(id => !id) || new Set(expected).size !== expected.length
                    || actual.length !== expected.length || new Set(actual).size !== actual.length
                    || actual.some(id => !expected.includes(id))) {
                    throw new Error('副驾工具调用与返回 ID 不完整，请重试本轮请求');
                }
            } else {
                // XML 工具结果与格式修复提示都由原引擎作为下一条 user 消息回传。
                if (messages[index]?.role !== 'user') throw new Error('副驾工具上下文缺少执行返回');
                group.push(messages[index++]);
            }
            rounds.push(group);
        }
        return rounds;
    }

    function createRequestPreparer() {
        let initialCount = null;
        return function prepare(messages) {
            if (!Array.isArray(messages)) throw new Error('副驾请求消息格式错误');
            if (initialCount === null) initialCount = messages.length;
            const base = messages.slice(0, initialCount);
            let currentUser = base.length - 1;
            while (currentUser >= 2 && base[currentUser]?.role !== 'user') currentUser--;
            if (currentUser < 2) throw new Error('副驾请求缺少当前玩家消息');
            const history = historyGroups(base.slice(2, currentUser));
            const current = base.slice(currentUser);
            const rounds = toolRounds(messages.slice(initialCount));
            const original = sizeOf(messages);
            let droppedHistory = 0;
            let droppedRounds = 0;
            let total = original, remaining = original, historyStart = 0, toolIndex = 0;
            let notice = null;
            // 删除非空分组的净成本：去掉 []，加上与前一条消息间的逗号。
            // 每组最多序列化一次；只在最后组装一次请求。
            while (total > MAX_REQUEST_CHARS) {
                let removed;
                if (historyStart < history.length) {
                    removed = history[historyStart++];
                    droppedHistory += removed.length;
                }
                else {
                    while (toolIndex < rounds.length - 1 && !removableRound(rounds[toolIndex])) toolIndex++;
                    if (toolIndex >= rounds.length - 1) throw new Error('副驾本轮必需文本超过 8 万字符，请缩小本次输入或工具读取范围后重试；本地记录保持完整。');
                    removed = rounds[toolIndex];
                    rounds[toolIndex++] = [];
                    droppedRounds++;
                }
                remaining -= sizeOf(removed) - 1;
                notice = { role: 'system', content: `上下文预算提示：已省略更早副驾对话 ${droppedHistory} 条、较早工具轮次 ${droppedRounds} 组。当前索引、玩家最新输入和最近完整工具结果保持原文；需要旧原文请按需重新读取，不要猜测已省略内容。` };
                total = remaining + sizeOf([notice]) - 1;
            }
            const output = notice ? [...base.slice(0, 2), notice, ...history.slice(historyStart).flat(), ...current, ...rounds.flat()] : messages.slice();
            return {
                messages: output,
                report: { original, total, budget: MAX_REQUEST_CHARS, droppedHistory, droppedRounds }
            };
        };
    }

    function createToolProtocolGuard() {
        // 对齐 1.26.34 官方 mojan-copilot.js 的 MAX_TOOL_STEPS (24)；只有成功返回的一次响应计一轮。
        const maxRounds = 24;
        let returnedRounds = 0;
        let lastNeedsContinuation = false;
        const inspect = reply => {
            const content = String(reply?.content || '');
            const native = Array.isArray(reply?.toolCalls) ? reply.toolCalls : [];
            const hasMarkup = /<\/?(?:mojan_tool|project_tool)\b/i.test(content);
            if (native.length && hasMarkup) {
                throw new Error('同一回复混合了原生函数与 XML 工具格式，本次响应中的工具尚未执行。请统一一种格式后重试；此前已保存的试改保留。');
            }
            const blocks = [...content.matchAll(/<(mojan_tool|project_tool)>([\s\S]*?)<\/\1>/gi)];
            const parse = window.MyRPMojanCopilot.parseToolCalls;
            let valid = 0;
            let invalid = false;
            for (const block of blocks) {
                const calls = parse(block[0]);
                const call = calls[0];
                if (calls.length === 1 && call && !Array.isArray(call)
                    && typeof call.action === 'string' && call.action.trim()) valid++;
                else invalid = true;
            }
            const remainder = content.replace(/<(mojan_tool|project_tool)>([\s\S]*?)<\/\1>/gi, '');
            invalid ||= /<\/?(?:mojan_tool|project_tool)\b/i.test(remainder);
            if (valid && invalid) {
                throw new Error('本次工具批次混有不完整标签或无效 JSON，整批尚未执行。请修正格式后重试；此前已保存的试改保留。');
            }
            // 全部标签均为坏 JSON 时保留原引擎已有的格式纠正重试；不自动重放已写入项。
            returnedRounds++;
            lastNeedsContinuation = !!(native.length || valid || hasMarkup);
            return reply;
        };
        const finish = result => {
            if (result.aborted || returnedRounds < maxRounds || !lastNeedsContinuation) return result;
            const warning = `已达到本轮 ${maxRounds} 轮工具上限，尚未取得后续核对或总结；本轮已经执行的步骤与试改仍保留，请查看执行记录后再继续。`;
            const content = result.content === '处理完成。' ? warning : `${result.content}\n\n${warning}`;
            return { ...result, content, toolLimitReached: true };
        };
        return { inspect, finish };
    }

    window.RPHubCopilotContext = Object.freeze({ MAX_REQUEST_CHARS, resolveModelConfig, createRequestPreparer, createToolProtocolGuard });
})();
