// 分支级接续、推演和可见回执。正文成功前，预结算只保存在当前请求里。
(function (w) {
    'use strict';
    const C = w.RPHubWorldContract, Time = w.RPHubWorldTime, Extract = w.RPHubWorldExtractor;
    const Engine = w.RPHubWorldEngine, Perception = w.RPHubWorldPerception;
    const active = t => ['pending', 'in_progress', 'waiting'].includes(t.status);
    const visible = p => p.spoilerFree !== false && ['perceivable', 'noticed', 'understood'].includes(p.stage);
    const pad = n => String(n).padStart(2, '0');
    const when = clock => clock.storyMinutes == null ? (clock.label || '时间未定') :
        `${clock.dayIndex > 1 ? `第${clock.dayIndex}天 ` : ''}${pad(Math.floor(clock.storyMinutes / 60) % 24)}:${pad(clock.storyMinutes % 60)}`;
    const place = l => l.spaces[l.player.locationId]?.name || '';
    const summary = l => [when(l.clock), place(l), `${Object.keys(l.entities).length} 人`, `${Object.values(l.threads).filter(active).length} 件待办`].filter(Boolean).join(' · ');
    const clockHint = '没有确切时刻，定时事项暂不按分钟触发。可在下方校准。';
    const makeClock = (clock, minutes, meta) => Time.advanceClock({ ...clock, calendarMode: 'modern', granularity: 'minute', label: '',
        storyMinutes: Math.floor((clock.storyMinutes || 0) / 1440) * 1440 + minutes }, 0, meta);
    const append = (ledger, meta, kind, title, lines, count = 0) => {
        const report = { ...meta, kind, title, lines: lines.filter(Boolean), at: Date.now(), count };
        ledger.reports = [...(ledger.reports || []), report].slice(-12);
        if (kind === 'resume') ledger.resume = report;
        return ledger;
    };
    function changes(before, after) {
        const out = [];
        if (when(before.clock) !== when(after.clock)) out.push(`${when(before.clock)} → ${when(after.clock)}`);
        if (place(after) && place(before) !== place(after)) out.push(`位置：${place(after)}`);
        const a = before.player.devices, b = after.player.devices;
        const flags = [[a.phone, b.phone, 'powerOn', '手机开机', '手机关机'], [a.phone, b.phone, 'muted', '手机静音', '取消静音'],
            [a.headphones, b.headphones, 'wearing', '戴上耳机', '摘下耳机'], [a.headphones, b.headphones, 'noiseCanceling', '开启降噪', '关闭降噪'],
            [before.player, after.player, 'sleeping', '入睡', '醒来']];
        for (const [old, next, key, yes, no] of flags) if (old?.[key] !== next?.[key]) out.push(next?.[key] ? yes : no);
        const room = after.spaces[after.player.locationId || 'current'];
        if (room && room.doorState !== before.spaces[room.id]?.doorState) out.push(({ locked: '门已上锁', open: '门已打开', closed: '门已关上', broken: '门已损坏' })[room.doorState]);
        return out.filter(Boolean).join(' · ');
    }
    function makeReport(before, ledger, meta, kind, calls, ids = [], extra = '') {
        const delivered = ledger.percepts.filter(p => ids.includes(p.id) && visible(p));
        const pendingIds = Perception.buildMainPromptDelivery(ledger, {maxTokens: 1500, maxCount: 16}).ids;
        const pending = ledger.percepts.filter(p => pendingIds.includes(p.id) && !ids.includes(p.id));
        const added = Object.values(ledger.threads).filter(t => !before.threads[t.id] && active(t)).length;
        const closed = Object.values(before.threads).filter(t => active(t) && ledger.threads[t.id] && !active(ledger.threads[t.id])).length;
        const delta = changes(before, ledger);
        const action = delivered.length ? `已交给主笔 ${delivered.length} 条` : pending.length ? `${pending.length} 条线索待投递` :
            closed ? `已结算 ${closed} 件事` : added ? `新增 ${added} 件待办` : delta || (ledger.clock.storyMinutes == null ? '时间待确认' : '暂无新动静');
        const name = kind === 'skip' ? '时间流转' : kind === 'check' ? '立即推演' : `第 ${meta.turn} 轮`;
        const degraded = calls.some(m => m.error || m.degraded);
        const used = calls.filter(m => m.usedModel).map(m => m.tier || 'S');
        const settled = calls.some(m => m.reason === 'due_threads' || m.reason === 'thread_timeout');
        const lines = [extra, delta, (added || closed) && `待办：新增 ${added}，结算 ${closed}`,
            settled && '有事项到期，已检查处理结果。', ...delivered.map(p => `已交给主笔：${p.text}`),
            ...pending.slice(0, 3).map(p => `待下轮投递：${p.text}`),
            !delivered.length && !pending.length && (calls.some(m => m.skipped) && !settled ? '未发现需要打断当前场景的变化。' : '没有可传给主笔的新线索。'),
            ledger.clock.storyMinutes == null && clockHint,
            `${used.length ? `模型调用 ${used.length} 次（${used.join(' / ')}）` : '本地规则 · 无额外模型调用'}${degraded ? ' · 模型未正常返回，已降级' : ''}`];
        const stats = ledger.stats;
        for (const tier of used) if (['S','M','L'].includes(tier)) stats['modelCalls' + tier]++;
        if (kind === 'turn' && !used.length) stats.skippedTurns++;
        stats.lastTier = used.at(-1) || 'N';
        stats.lastInputTokens = calls.reduce((s,m) => s + (Number(m.inputTokens) || 0), 0);
        stats.lastOutputTokens = calls.reduce((s,m) => s + (Number(m.outputTokens) || 0), 0);
        stats.lastError = degraded ? '模型响应异常，使用规则结果' : '';
        stats.lastRunAt = Date.now();
        return append(ledger, meta, kind, `${name} · ${degraded ? '已降级 · ' : ''}${action}`, lines);
    }
    function create(h) {
        const ctrl = h.controller, state = ctrl.state;
        const ui = w.Vue.reactive({ status: '', error: '' });
        let epoch = 0, pending = Promise.resolve(), controller = null;
        const current = (scope, rev) => rev === epoch && scope && scope === h.scope() && h.settings().enabled;
        const valid = t => !!t && current(t.scopeId, t.rev) && !ctrl.isStaleTicket(t.scopeId, t.epoch);
        const cancel = () => {
            epoch++; controller?.abort(); controller = null; pending = Promise.resolve();
            if (state.loaded) ctrl.nextTicket();
            ui.status = ui.error = ''; h.refresh();
        };
        const run = (status, work) => {
            const scope = h.scope(), rev = epoch;
            const job = pending.then(async () => {
                if (!current(scope, rev)) return;
                ui.status = status; ui.error = ''; h.refresh();
                const task = controller = new AbortController();
                const timer = setTimeout(() => task.abort(), 45000);
                try {
                    if (!state.loaded || state.scopeId !== scope) {
                        if (!await ctrl.load(scope)) throw new Error('load');
                    }
                    if (!current(scope, rev) || !state.loaded || state.scopeId !== scope) return;
                    return await work(controller.signal, rev);
                } catch (e) {
                    if (current(scope, rev)) ui.error = state.error ? '分支账本读写失败，请重试' : '本次推演未完成，请重试';
                } finally {
                    clearTimeout(timer);
                    if (current(scope, rev)) { ui.status = ''; controller = null; h.refresh(); }
                }
            });
            pending = job;
            return job;
        };
        const save = async (ledger, meta, keyNode = false) => {
            state.ledger = ctrl.takeSnapshot(ledger, { ...meta, keyNode }); state.version++;
            if (!await ctrl.persist()) throw new Error('persist');
        };
        const connect = async (signal, rev, force = false, end) => {
            const old = state.ledger;
            if (!force && old.resume) return;
            const { messages, meta, memorySummary, characterName } = h.history(end);
            if (!messages.length && !force) return;
            const ticket = { ...ctrl.nextTicket(), rev };
            // 旧版已有精确时间和世界状态时，只补本地可确认的空缺，不重复付费。
            const existing = old.clock.storyMinutes != null && (old.clock.lastUpdatedFloor || Object.keys(old.entities).length || old.percepts.length);
            const { ledger, report: r } = await w.RPHubWorldResume.build({ ledger: C.deepClone(old), messages, ...meta, memorySummary, characterName,
                ...h.context(), ...h.settings(), callSmallModel: !force && existing ? null : h.callers().callSmallModel, signal, force });
            if (!valid(ticket) || signal.aborted) { if (signal.aborted) throw new Error('abort'); return; }
            if (r.modelAttempted) ledger.stats.modelCallsS++;
            append(ledger, meta, 'resume', `已接续 · 最近 ${r.count} 条消息`, [summary(ledger),
                `本次补入 ${r.entitiesAdded} 人、${r.spacesAdded} 个地点、${r.threadsAdded} 件待办`,
                r.clockSource === 'history' && '时间来自最近剧情。', ledger.clock.storyMinutes == null && clockHint,
                r.fallback ? '模型未正常返回，已用本地规则接续，可重新补读。' : r.modelUsed ? '本地规则 + S 模型整理' : '本地规则整理，未调用模型。'], r.count);
            await save(ledger, meta, true);
        };
        const resume = (force = false) => run('正在接续当前分支…', (signal, rev) => connect(signal, rev, force));
        const start = async (signal, rev, end) => {
            const scope = h.scope();
            await connect(signal, rev, false, end);
            if (!current(scope, rev) || signal.aborted || state.scopeId !== scope) return;
            const ticket = { ...ctrl.nextTicket(), rev };
            const before = C.normalizeLedger(state.ledger);
            return { ticket, before, ledger: before, calls: [], ids: [], block: '', options: { ...h.settings(), ...h.context(), ...h.callers() } };
        };
        function applyExtract(l, data, clock, meta) {
            const player = h.player(data.deviceUpdates) || {};
            const spaces = (data.spaceUpdates || []).map(p => {
                const id = (p.id === 'current' ? l.player.locationId : Object.values(l.spaces).find(s => p.name && s.name === p.name)?.id) || p.id;
                if (p.action === 'enter' || data.actions?.some(a => a.kind === 'move' && a.target === p.name)) player.locationId = id;
                const patch = { ...p, id };
                if (!p.name) delete patch.name;
                return patch;
            });
            return ctrl.applyDeltas(l, { clock, claims: data.claims, facts: data.facts, spaceUpdates: spaces,
                entityUpdates: data.entityUpdates, newThreads: data.threads, player }, meta);
        }
        async function settle(tx, data, elapsedMinutes, meta, signal) {
            const l = tx.ledger;
            const res = await Engine.runStep({ ...tx.options, ledger: l, extractResult: data, elapsedMinutes, nowMinutes: l.clock.storyMinutes, signal });
            if (!valid(tx.ticket) || signal.aborted) throw new Error('abort');
            tx.calls.push(res.meta || {});
            const d = res.data || {}, events = d.worldEvents || [];
            const filtered = Perception.filterEventsToPercepts(l, events);
            let next = h.applyChanges(l, d.stateChanges, meta);
            next = ctrl.applyDeltas(next, { newThreads: d.newThreads, closedThreads: d.closedThreads, worldEvents: events,
                percepts: filtered.percepts, nextChecks: d.nextChecks, player: h.unread(undefined, next, filtered.unreadIncrement) }, meta);
            for (const ev of events) for (const kt of (ev.knowledgeTransfers || [])) {
                if (!kt?.entityId || kt.entityId === 'player' || !(kt.fact || kt.factText)) continue;
                next = Perception.applyKnowledgeTransfer(next, { entityId: kt.entityId, factText: kt.fact || kt.factText,
                    source: kt.source, sourceEntityId: kt.sourceEntityId || ev.sourceId || '', messageId: meta.messageId,
                    turn: meta.turn, asBelief: kt.asBelief === true || kt.source === 'inferred' })?.ledger || next;
            }
            tx.ledger = next;
        }
        const pre = ({ userText, end, signal: request, ...meta }) => run('正在核对时间和待办…', async (signal, rev) => {
            if (request.aborted) return;
            const task = controller;
            const abort = () => task.abort();
            request.addEventListener('abort', abort, { once: true });
            try {
                const tx = await start(signal, rev, end);
                if (!tx || request.aborted) return;
                const clock = tx.ledger.clock;
                const rule = Extract.extractByRules({ userText, ...meta, currentClock: clock, allowAuthorOverride: tx.options.allowAuthorOverride });
                const elapsed = rule.timeIntent?.minutes ?? (clock.storyMinutes != null && rule.timeIntent?.targetMinutes != null ? Math.max(0, rule.timeIntent.targetMinutes - clock.storyMinutes) : 0);
                const due = Engine.evaluateDeterministicTriggers(tx.ledger, { elapsedMinutes: elapsed, nowMinutes: clock.storyMinutes == null ? null : clock.storyMinutes + elapsed });
                if (Extract.needsPreTurnSettlement(rule) || due.shouldRun) {
                    tx.preSettled = true;
                    tx.ledger = applyExtract(tx.ledger, rule, Time.advanceClock(clock, elapsed, meta), meta);
                    await settle(tx, rule, elapsed, meta, signal);
                }
                const delivery = Perception.buildMainPromptDelivery(tx.ledger, { maxTokens: tx.options.budgetInjectTokens, maxCount: C.DEFAULT_BUDGET.maxPendingPercepts });
                return { ...tx, ...delivery };
            } finally { request.removeEventListener('abort', abort); }
        });
        const post = (tx, { userText, assistantText, ...meta }) => {
            if (!valid(tx?.ticket)) return;
            if (tx.ids.length) tx.ledger = ctrl.markPerceptsDelivered(tx.ledger, tx.ids, meta);
            // 在主笔成功后先保存已投递项，后台模型出错也不能再次投递。
            if (tx.preSettled || tx.ids.length) {
                state.ledger = ctrl.takeSnapshot(tx.ledger, { ...meta, keyNode: true }); state.version++;
                ctrl.persist().catch(() => {});
            }
            return run('正在结算本轮…', async signal => {
                if (!valid(tx.ticket)) return;
                const l = tx.ledger;
                const ext = await Extract.extractTurn({ ...tx.options, userText: tx.preSettled ? '' : userText, assistantText, ...meta, currentClock: l.clock,
                    playerState: l.player, knownEntities: Object.values(l.entities).slice(0,12), knownSpaces: Object.values(l.spaces).slice(0,12), signal });
                if (!valid(tx.ticket) || signal.aborted) throw new Error('abort');
                tx.calls.push(ext.meta?.degraded && ext.meta?.inputTokens ? { ...ext.meta, usedModel: true, tier: 'S' } : { tier: 'S', ...ext.meta });
                const data = ext.data || {};
                const elapsed = tx.preSettled ? 0 : Math.max(0, data.timeIntent?.minutes ?? Time.estimateActionMinutes(`${userText}\n${assistantText}`, l.clock).minutes ?? 0);
                const detected = l.clock.storyMinutes == null && l.clock.calendarMode === 'fuzzy' ? w.RPHubWorldResume.detectClock([{ role: 'assistant', content: assistantText }]) : null;
                const clock = detected == null ? Time.advanceClock(l.clock, elapsed, meta) : makeClock(l.clock, detected, meta);
                tx.ledger = applyExtract(l, data, clock, meta);
                if (detected != null) tx.ledger = w.RPHubWorldResume.bindDeadlines(tx.ledger);
                if (!tx.preSettled) await settle(tx, data, elapsed, meta, signal);
                if (valid(tx.ticket)) await save(makeReport(tx.before, tx.ledger, meta, 'turn', tx.calls, tx.ids), meta, !!tx.preSettled);
            });
        };
        const check = () => run('正在推演当前时刻…', async (signal, rev) => {
            const tx = await start(signal, rev);
            if (!tx) return;
            const meta = h.history().meta;
            await settle(tx, null, 0, meta, signal);
            if (valid(tx.ticket)) await save(makeReport(tx.before, tx.ledger, meta, 'check', tx.calls), meta, true);
        });
        const setClock = value => run('正在校准…', async (signal, rev) => {
            if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error('time');
            const tx = await start(signal, rev);
            if (!tx) return;
            const meta = h.history().meta;
            const [hh, mm] = value.split(':').map(Number);
            const ledger = C.normalizeLedger(tx.ledger);
            ledger.clock = makeClock(ledger.clock, hh * 60 + mm, meta);
            await save(append(w.RPHubWorldResume.bindDeadlines(ledger), meta, 'clock', `已校准 · ${value}`, ['按故事当天校准，不推进剧情。点击立即推演可检查到期事项。']), meta, true);
        });
        const prepareSkip = () => run('正在核对分支…', start);
        const commitSkip = (tx, ledger, meta, extra) => valid(tx.ticket) && save(makeReport(tx.before, ledger, meta, 'skip', tx.calls, tx.ids, extra), meta, true);
        const view = () => {
            const l = state.scopeId === h.scope() && state.loaded ? state.ledger : null;
            const reports = [...(l?.reports || [])].reverse();
            const error = ui.error || (state.error && '分支账本读写失败，请重试');
            return { title: error || ui.status || reports[0]?.title || '等待接续当前分支', busy: !!ui.status, error, reports,
                summary: l ? summary(l) : '', time: l?.clock.storyMinutes != null ? when(l.clock).slice(-5) : '', resume: l?.resume };
        };
        return { cancel, resume, pre, post, check, setClock, prepareSkip, commitSkip, valid, view, idle: () => pending };
    }
    w.RPHubWorldSession = { create };
})(window);
