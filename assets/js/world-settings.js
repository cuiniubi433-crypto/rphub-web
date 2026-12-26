// RP Hub 活世界引擎 · 设置面板与安全观测视图（路线 6 · 纯 JS，零框架依赖）
// 严格遵循共享契约：world-ledger-contract.js
// UMD 导出：浏览器挂载 window.RPHubWorldSettings，Node 测试可直接 require。
(function (root, factory) {
    let contract = null;
    if (typeof module === 'object' && module.exports && typeof require === 'function') {
        try { contract = require('./world-ledger-contract.js'); } catch (_) { contract = null; }
    }
    if (!contract && root && root.RPHubWorldContract) {
        contract = root.RPHubWorldContract;
    }
    const api = factory(contract);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root && typeof root === 'object') root.RPHubWorldSettings = api;
})(typeof window !== 'undefined' ? window : globalThis, function (C) {
    'use strict';

    if (!C || typeof C.normalizeSettings !== 'function') {
        throw new Error('RPHubWorldSettings 依赖已加载的 RPHubWorldContract');
    }

    const BUDGET_LIMITS = Object.freeze({
        budgetInputTokens: Object.freeze({
            key: 'budgetInputTokens',
            label: '后台输入上限',
            shortLabel: '输入上限',
            min: 400,
            max: 6000,
            fallback: C.DEFAULT_SETTINGS.budgetInputTokens
        }),
        budgetOutputTokens: Object.freeze({
            key: 'budgetOutputTokens',
            label: '后台输出上限',
            shortLabel: '输出上限',
            min: 120,
            max: 2000,
            fallback: C.DEFAULT_SETTINGS.budgetOutputTokens
        }),
        budgetInjectTokens: Object.freeze({
            key: 'budgetInjectTokens',
            label: '主笔可感注入上限',
            shortLabel: '注入上限',
            min: 120,
            max: 1500,
            fallback: C.DEFAULT_SETTINGS.budgetInjectTokens
        })
    });

    // 模拟精度：只影响推演细腻程度，不增加强制事件频率
    const PRECISION_OPTIONS = Object.freeze([
        Object.freeze({
            value: 'eco',
            label: '节能',
            shortDesc: '简洁粗粒度',
            description: '仅维持核心状态与关键变化，消耗更少；仅影响推演细腻程度，不增加强制事件频率。'
        }),
        Object.freeze({
            value: 'standard',
            label: '标准',
            shortDesc: '均衡细粒度',
            description: '在成本与细节间取得均衡；仅影响推演细腻程度，不增加强制事件频率。'
        }),
        Object.freeze({
            value: 'detailed',
            label: '细致',
            shortDesc: '细腻环境描写',
            description: '补足更细腻的环境与人物动作细节；仅影响推演细腻程度，不增加强制事件频率。'
        })
    ]);

    // 模型档位配置：不绑死供应商；留空自动跟随对应默认模型
    const MODEL_TIER_FIELDS = Object.freeze([
        Object.freeze({
            key: 'smallModel',
            tier: 'S',
            label: 'S 小模型',
            purpose: '输入解析 / 事实提取 / 感知压缩',
            placeholder: '留空自动跟随默认小模型'
        }),
        Object.freeze({
            key: 'mediumModel',
            tier: 'M',
            label: 'M 中模型',
            purpose: '日常人物行动 / 替代方案',
            placeholder: '留空自动跟随默认中模型'
        }),
        Object.freeze({
            key: 'strongModel',
            tier: 'L',
            label: 'L 强模型',
            purpose: '复杂因果冲突 / 长时间结算',
            placeholder: '留空自动跟随默认强模型'
        })
    ]);

    const PRECISION_NOTICE = '仅影响推演细腻程度，不增加强制事件频率。';
    const ENABLE_NOTICE = '开启后替代旧的自由文本背景报告注入，关闭后恢复原有行为。首次接续会读取本分支最近剧情，可能调用一次 S 模型整理；不会重写聊天。';
    const RESET_CONFIRM_TEXT = '确定重置当前分支的世界状态吗？这会清空本分支的账本、时间、事务与感知记录，且无法撤销。';

    const toSafeInt = (value) => {
        const num = Number(value);
        return Number.isFinite(num) && num >= 0 ? Math.trunc(num) : 0;
    };

    const sanitizeSettingsPatch = (current, patch) => {
        const base = C.normalizeSettings(current);
        const src = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
        const merged = { ...base };
        Object.keys(C.DEFAULT_SETTINGS).forEach((key) => {
            if (Object.prototype.hasOwnProperty.call(src, key)) {
                merged[key] = src[key];
            }
        });
        return C.normalizeSettings(merged);
    };

    const formatClockLabel = (clock) => {
        const c = clock && typeof clock === 'object' ? clock : {};
        const label = C.str(c.label, 80);
        if (label) return label;
        if (c.storyMinutes !== null && c.storyMinutes !== undefined && Number.isFinite(Number(c.storyMinutes))) {
            const total = Math.max(0, Math.trunc(Number(c.storyMinutes)));
            const day = Math.floor(total / 1440) + 1;
            const hh = String(Math.floor((total % 1440) / 60)).padStart(2, '0');
            const mm = String(total % 60).padStart(2, '0');
            return `第 ${day} 天 ${hh}:${mm}`;
        }
        return '尚未设定（模糊时间）';
    };

    const resolveLocationLabel = (ledger) => {
        const playerLocId = C.str(ledger?.player?.locationId, 64);
        if (!playerLocId) return '未知';
        const spaces = ledger && ledger.spaces && typeof ledger.spaces === 'object' ? ledger.spaces : {};
        const space = spaces[playerLocId];
        if (space && typeof space === 'object' && C.str(space.name, 64)) {
            return C.str(space.name, 64);
        }
        return playerLocId;
    };

    const countPendingPercepts = (ledger) => {
        const list = Array.isArray(ledger?.percepts) ? ledger.percepts : [];
        return list.filter((p) => (
            p
            && typeof p === 'object'
            && !p.delivered
            && (p.stage === 'perceivable' || p.stage === 'noticed' || p.stage === 'understood')
            && p.spoilerFree !== false
            && Boolean(C.str(p.text, C.DEFAULT_BUDGET.maxPerceptChars))
        )).length;
    };

    const normalizeStatsView = (ledger, statsOverride) => {
        const src = (statsOverride && typeof statsOverride === 'object')
            ? statsOverride
            : (ledger && ledger.stats && typeof ledger.stats === 'object' ? ledger.stats : {});
        return {
            modelCallsS: toSafeInt(src.modelCallsS),
            modelCallsM: toSafeInt(src.modelCallsM),
            modelCallsL: toSafeInt(src.modelCallsL),
            skippedTurns: toSafeInt(src.skippedTurns)
        };
    };

    // 调试模式关闭时：绝不携带 entities / threads / snapshots / eventsLog / lastError / worldFacts 等隐藏账本内容
    const buildDebugPayload = (ledger, statsOverride) => {
        const raw = ledger && typeof ledger === 'object' ? ledger : null;
        const normalized = raw ? C.normalizeLedger(raw, raw.scopeId || '') : C.createEmptyLedger('');
        const stats = raw && raw.stats && typeof raw.stats === 'object' ? { ...normalized.stats } : { ...normalized.stats };
        if (statsOverride && typeof statsOverride === 'object') {
            if (statsOverride.modelCallsS !== undefined) stats.modelCallsS = toSafeInt(statsOverride.modelCallsS);
            if (statsOverride.modelCallsM !== undefined) stats.modelCallsM = toSafeInt(statsOverride.modelCallsM);
            if (statsOverride.modelCallsL !== undefined) stats.modelCallsL = toSafeInt(statsOverride.modelCallsL);
            if (statsOverride.skippedTurns !== undefined) stats.skippedTurns = toSafeInt(statsOverride.skippedTurns);
            if (statsOverride.lastError !== undefined) stats.lastError = C.str(statsOverride.lastError, 200);
        }
        return {
            version: normalized.version,
            scopeId: normalized.scopeId,
            clock: C.deepClone(normalized.clock),
            player: C.deepClone(normalized.player),
            spaces: C.deepClone(normalized.spaces),
            entities: C.deepClone(normalized.entities),
            threads: C.deepClone(normalized.threads),
            worldFacts: C.deepClone(normalized.worldFacts),
            percepts: C.deepClone(normalized.percepts),
            snapshots: C.deepClone(normalized.snapshots),
            eventsLog: C.deepClone(normalized.eventsLog),
            stats,
            lastError: stats.lastError || ''
        };
    };

    // 纯函数：输出安全的 UI 视图模型；debugEnabled === false 时严格剥离一切隐藏信息
    const createViewState = (rawSettings, ledger, stats) => {
        const settings = C.normalizeSettings(rawSettings);
        const safeStats = normalizeStatsView(ledger, stats);
        const observation = {
            knownTime: formatClockLabel(ledger?.clock),
            location: resolveLocationLabel(ledger),
            unreadMessages: toSafeInt(ledger?.player?.devices?.phone?.unreadCount),
            pendingPercepts: countPendingPercepts(ledger),
            stats: safeStats
        };

        const view = {
            settings,
            precisionOptions: PRECISION_OPTIONS,
            modelTierFields: MODEL_TIER_FIELDS,
            budgetLimits: BUDGET_LIMITS,
            notices: {
                enabled: ENABLE_NOTICE,
                precision: PRECISION_NOTICE
            },
            observation,
            debug: null
        };

        if (settings.debugEnabled === true) {
            const payload = buildDebugPayload(ledger, stats);
            view.debug = {
                visible: true,
                summary: {
                    entitiesCount: Object.keys(payload.entities || {}).length,
                    threadsCount: Object.keys(payload.threads || {}).length,
                    snapshotsCount: Array.isArray(payload.snapshots) ? payload.snapshots.length : 0,
                    eventsCount: Array.isArray(payload.eventsLog) ? payload.eventsLog.length : 0,
                    hasError: Boolean(payload.lastError)
                },
                ledger: payload,
                json: JSON.stringify(payload, null, 2)
            };
        }

        return view;
    };

    const el = (doc, tag, attrs, text) => {
        const node = doc.createElement(tag);
        if (attrs && typeof attrs === 'object') {
            Object.entries(attrs).forEach(([key, val]) => {
                if (val === null || val === undefined || val === false) return;
                if (key === 'className') node.className = String(val);
                else if (key === 'checked' || key === 'disabled' || key === 'open') node[key] = Boolean(val);
                else if (key === 'value') node.value = String(val);
                else node.setAttribute(key, String(val));
            });
        }
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    };

    const normalizeModelSuggestions = (raw) => {
        if (!raw) return [];
        const out = [];
        const seen = new Set();
        if (Array.isArray(raw)) {
            raw.forEach((item) => {
                const name = C.str(typeof item === 'string' ? item : item?.value || item?.id || item?.name, 160);
                if (name && !seen.has(name)) { seen.add(name); out.push(name); }
            });
        }
        return out.slice(0, 60);
    };

    const makeDatalistId = (() => {
        let seq = 0;
        return (prefix) => {
            seq += 1;
            return `${prefix}-${seq}`;
        };
    })();

    const createToggleRow = (doc, opts) => {
        const label = el(doc, 'label', { className: 'lw-toggle-row' });
        const textWrap = el(doc, 'span', { className: 'lw-toggle-row__text' });
        textWrap.appendChild(el(doc, 'span', { className: 'lw-toggle-row__label' }, opts.label));
        if (opts.hint) {
            textWrap.appendChild(el(doc, 'span', { className: 'lw-hint' }, opts.hint));
        }
        const switchWrap = el(doc, 'span', { className: 'lw-switch-wrap' });
        const input = el(doc, 'input', {
            type: 'checkbox',
            className: 'lw-toggle-input',
            checked: opts.checked,
            'data-lw-field': opts.field,
            'aria-label': opts.label
        });
        const track = el(doc, 'span', { className: 'lw-switch', 'aria-hidden': 'true' });
        switchWrap.appendChild(input);
        switchWrap.appendChild(track);
        label.appendChild(textWrap);
        label.appendChild(switchWrap);
        return { row: label, input };
    };

    const mount = (container, hooks = {}) => {
        if (!container || typeof container !== 'object' || !container.ownerDocument) {
            throw new Error('mount 需要有效的 DOM 容器节点');
        }
        const doc = container.ownerDocument;
        const safeHooks = hooks && typeof hooks === 'object' ? hooks : {};
        const modelSuggestions = normalizeModelSuggestions(
            typeof safeHooks.getModelOptions === 'function' ? safeHooks.getModelOptions() : safeHooks.modelOptions
        );

        let destroyed = false;
        let resetConfirmOpen = false;
        let resetStatusText = '';
        let debugDetailsOpen = false;
        let expanded = false, showBehind = false, clockInput = '';
        const cleanups = [];

        const listen = (node, event, handler) => {
            node.addEventListener(event, handler);
            cleanups.push(() => node.removeEventListener(event, handler));
        };

        const readInputs = () => {
            const rawSettings = typeof safeHooks.getSettings === 'function'
                ? safeHooks.getSettings()
                : safeHooks.settings;
            const ledger = typeof safeHooks.getLedger === 'function'
                ? safeHooks.getLedger()
                : safeHooks.ledger;
            const stats = typeof safeHooks.getStats === 'function'
                ? safeHooks.getStats()
                : safeHooks.stats;
            return { rawSettings, ledger, stats };
        };

        const commitPatch = (patch) => {
            if (destroyed) return;
            const { rawSettings } = readInputs();
            const next = sanitizeSettingsPatch(rawSettings, patch);
            if (typeof safeHooks.onUpdateSettings === 'function') {
                safeHooks.onUpdateSettings(next, { ...patch });
            }
            render();
        };

        const executeReset = () => {
            if (destroyed) return;
            resetConfirmOpen = false;
            const finish = ok => {
                resetStatusText = ok === false ? '重置未完成' : '已重置当前分支世界状态';
                render();
            };
            const result = safeHooks.onResetWorld?.();
            if (!result?.then) return finish(result);
            resetStatusText = '正在重置…';
            result.then(finish, () => finish(false));
            render();
        };

        const handleResetClick = () => {
            if (destroyed) return;
            const confirmFn = typeof safeHooks.onConfirmReset === 'function'
                ? safeHooks.onConfirmReset
                : (typeof safeHooks.onConfirm === 'function' ? safeHooks.onConfirm : null);

            if (confirmFn) {
                let result;
                try {
                    result = confirmFn(RESET_CONFIRM_TEXT, { action: 'reset_world' });
                } catch (_) {
                    resetStatusText = '未执行重置';
                    render();
                    return;
                }
                if (result && typeof result.then === 'function') {
                    result.then((ok) => {
                        if (destroyed) return;
                        if (ok === true) executeReset();
                        else {
                            resetStatusText = '已取消重置';
                            render();
                        }
                    }, () => {
                        if (destroyed) return;
                        resetStatusText = '已取消重置';
                        render();
                    });
                    return;
                }
                if (result === true) executeReset();
                else {
                    resetStatusText = '已取消重置';
                    render();
                }
                return;
            }

            // 未提供外部确认回调时，强制使用面板内二次确认，绝不一键误删
            resetConfirmOpen = true;
            resetStatusText = '';
            render();
        };

        const rootEl = el(doc, 'section', {
            className: 'lw-settings-root w-full max-w-full min-w-0',
            'data-lw-panel': 'living-world',
            'aria-label': '活世界设置'
        });
        container.textContent = '';
        container.appendChild(rootEl);

        const render = () => {
            if (destroyed) return;
            // 清理上一轮监听，防止 update 重复绑定
            while (cleanups.length) {
                const fn = cleanups.pop();
                try { fn(); } catch (_) { /* ignore */ }
            }

            const { rawSettings, ledger, stats } = readInputs();
            const vm = createViewState(rawSettings, ledger, stats);
            const s = vm.settings;

            rootEl.textContent = '';

            const card = el(doc, 'div', { className: 'lw-card' });

            // 头部
            const header = el(doc, 'header', { className: 'lw-card__header' });
            header.appendChild(el(doc, 'h3', { className: 'lw-card__title' }, '背景推演 / 活世界'));
            header.appendChild(el(doc, 'span', {
                className: `lw-card__badge${s.enabled ? ' is-on' : ''}`,
                'data-lw-role': 'status-badge'
            }, s.enabled ? '已开启' : '已关闭'));
            card.appendChild(header);

            const body = el(doc, 'div', { className: 'lw-card__body' });

            // 1. 活世界开关
            const secEnable = el(doc, 'div', { className: 'lw-section' });
            const enableToggle = createToggleRow(doc, {
                field: 'enabled',
                label: '启用活世界',
                hint: vm.notices.enabled,
                checked: s.enabled
            });
            listen(enableToggle.input, 'change', () => commitPatch({ enabled: enableToggle.input.checked }));
            secEnable.appendChild(enableToggle.row);
            body.appendChild(secEnable);

            const activity = s.enabled && safeHooks.getActivity?.();
            if (activity) {
                const box = el(doc, 'section', { className: 'lw-section lw-activity', 'data-lw-role': 'activity' });
                const add = (text, cls = 'lw-hint') => box.appendChild(el(doc, 'p', { className: cls }, text));
                const button = (parent, action, text, handler, disabled = false) => {
                    const btn = el(doc, 'button', { type: 'button', className: 'lw-btn', 'data-lw-action': action, disabled }, text);
                    listen(btn, 'click', handler); parent.appendChild(btn);
                };
                add('当前分支 · 推演记录', 'lw-section__title');
                add(activity.summary || '尚未读入分支');
                if (activity.busy || activity.error || !activity.reports.length) add(activity.title, 'lw-activity-title');
                if (activity.resume && activity.reports[0]?.kind !== 'resume') add(activity.resume.title);
                for (const r of activity.reports.slice(0, expanded ? 12 : 1)) {
                    const item = el(doc, 'article', { className: 'lw-receipt' });
                    const ts = new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                    item.appendChild(el(doc, 'strong', null, `${r.title}  ·  ${ts}`));
                    for (const line of r.lines) item.appendChild(el(doc, 'p', null, line));
                    box.appendChild(item);
                }
                const actions = el(doc, 'div', { className: 'lw-actions' });
                button(actions, 'check', '立即推演', () => safeHooks.onCheck(), activity.busy);
                button(actions, 'resume', '补读近况', () => safeHooks.onResume(), activity.busy);
                if (activity.reports.length > 1) button(actions, 'history', expanded ? '收起' : `更多记录 (${activity.reports.length})`, () => { expanded = !expanded; render(); });
                box.appendChild(actions);
                add('立即推演只检查当前时刻，不快进、不写正文。补读只填空缺，可能调用一次 S 模型。');
                const clock = el(doc, 'div', { className: 'lw-actions' });
                const input = el(doc, 'input', { type: 'time', className: 'lw-input', 'aria-label': '故事当天时间', value: clockInput || activity.time });
                listen(input, 'input', () => { clockInput = input.value; });
                clock.appendChild(input);
                button(clock, 'clock', '校准故事时间', () => {
                    if (!input.value) { input.required = true; input.reportValidity?.(); return; }
                    clockInput = ''; safeHooks.onClock(input.value);
                }, activity.busy);
                box.appendChild(clock);
                add('按故事当天填写，不是手机时间。模糊或古代时间可留空。');
                button(box, 'behind', showBehind ? '收起幕后记录' : '查看幕后记录（含剧透）', () => { showBehind = !showBehind; render(); });
                if (showBehind && ledger) {
                    add('仅在这里查看，隐藏信息不会交给主笔。');
                    const people = Object.values(ledger.entities || {}).map(e => e.name).filter(Boolean);
                    if (people.length) add(`人物：${people.slice(0, 20).join('、')}`, 'lw-activity-title');
                    const tasks = Object.values(ledger.threads || {});
                    const status = { pending: '待处理', waiting: '等待', in_progress: '进行中', resolved: '已完成', expired: '已过期', abandoned: '已放弃' };
                    for (const t of tasks.slice(-12)) {
                        const due = t.dueAt == null ? '' : ` · ${formatClockLabel({ storyMinutes: t.dueAt })}`;
                        add(`${status[t.status] || '待核对'}${due}：${t.title}`, 'lw-activity-title');
                    }
                    const events = (ledger.eventsLog || []).slice(-12).reverse();
                    for (const ev of events) add(`${ev.sourceTurn ? `第 ${ev.sourceTurn} 轮` : '推演'} · ${ev.text}`, 'lw-activity-title');
                    if (!events.length) add('尚无后台事件。未发生的行动不会写成结果。');
                }
                body.appendChild(box);
            }

            // 2. 模拟精度
            const secPrecision = el(doc, 'div', { className: 'lw-section' });
            const precHead = el(doc, 'div', { className: 'lw-section__head' });
            precHead.appendChild(el(doc, 'h4', { className: 'lw-section__title' }, '模拟精度'));
            secPrecision.appendChild(precHead);

            const precGroup = el(doc, 'div', {
                className: 'lw-precision-group',
                role: 'radiogroup',
                'aria-label': '模拟精度'
            });
            vm.precisionOptions.forEach((opt) => {
                const active = s.precision === opt.value;
                const btn = el(doc, 'button', {
                    type: 'button',
                    className: `lw-precision-btn${active ? ' is-active' : ''}`,
                    role: 'radio',
                    'aria-checked': String(active),
                    'data-lw-precision': opt.value
                });
                btn.appendChild(el(doc, 'span', null, opt.label));
                btn.appendChild(el(doc, 'span', { className: 'lw-precision-btn__sub' }, opt.shortDesc));
                listen(btn, 'click', () => commitPatch({ precision: opt.value }));
                precGroup.appendChild(btn);
            });
            secPrecision.appendChild(precGroup);
            secPrecision.appendChild(el(doc, 'p', {
                className: 'lw-section__hint',
                'data-lw-role': 'precision-notice'
            }, vm.notices.precision));
            body.appendChild(secPrecision);

            // 3. 模型档位配置
            const secModels = el(doc, 'div', { className: 'lw-section' });
            const modelHead = el(doc, 'div', { className: 'lw-section__head' });
            modelHead.appendChild(el(doc, 'h4', { className: 'lw-section__title' }, '模型档位配置'));
            secModels.appendChild(modelHead);
            secModels.appendChild(el(doc, 'p', { className: 'lw-section__hint' }, '不绑定供应商，可从列表选择或手动填写；留空自动跟随对应默认模型。'));

            const datalistId = modelSuggestions.length ? makeDatalistId('lw-model-list') : '';
            if (datalistId) {
                const datalist = el(doc, 'datalist', { id: datalistId });
                modelSuggestions.forEach((name) => {
                    datalist.appendChild(el(doc, 'option', { value: name }));
                });
                secModels.appendChild(datalist);
            }

            const modelList = el(doc, 'div', { className: 'lw-field-list' });
            vm.modelTierFields.forEach((field) => {
                const wrap = el(doc, 'label', { className: 'lw-field' });
                const lbl = el(doc, 'span', { className: 'lw-label' });
                lbl.appendChild(el(doc, 'span', null, field.label));
                lbl.appendChild(el(doc, 'span', { className: 'lw-label__meta' }, field.purpose));
                const input = el(doc, 'input', {
                    type: 'text',
                    className: 'lw-input',
                    value: s[field.key],
                    placeholder: field.placeholder,
                    list: datalistId || false,
                    'data-lw-field': field.key
                });
                listen(input, 'change', () => commitPatch({ [field.key]: input.value }));
                wrap.appendChild(lbl);
                wrap.appendChild(input);
                modelList.appendChild(wrap);
            });
            secModels.appendChild(modelList);
            body.appendChild(secModels);

            // 4. Token 预算控制
            const secBudget = el(doc, 'div', { className: 'lw-section' });
            const budgetHead = el(doc, 'div', { className: 'lw-section__head' });
            budgetHead.appendChild(el(doc, 'h4', { className: 'lw-section__title' }, 'Token 预算控制'));
            secBudget.appendChild(budgetHead);
            secBudget.appendChild(el(doc, 'p', { className: 'lw-section__hint' }, '超出契约范围的数值将自动钳位至允许区间。'));

            const budgetGrid = el(doc, 'div', { className: 'lw-budget-grid' });
            Object.values(vm.budgetLimits).forEach((spec) => {
                const wrap = el(doc, 'label', { className: 'lw-field' });
                const lbl = el(doc, 'span', { className: 'lw-label' });
                lbl.appendChild(el(doc, 'span', null, spec.shortLabel));
                lbl.appendChild(el(doc, 'span', { className: 'lw-label__meta' }, `${spec.min}-${spec.max}`));
                const input = el(doc, 'input', {
                    type: 'number',
                    inputmode: 'numeric',
                    className: 'lw-input',
                    min: spec.min,
                    max: spec.max,
                    step: 10,
                    value: s[spec.key],
                    'aria-label': spec.label,
                    'data-lw-field': spec.key
                });
                listen(input, 'change', () => commitPatch({ [spec.key]: input.value }));
                wrap.appendChild(lbl);
                wrap.appendChild(input);
                budgetGrid.appendChild(wrap);
            });
            secBudget.appendChild(budgetGrid);
            body.appendChild(secBudget);

            // 5. 作者指令开关
            const secAuthor = el(doc, 'div', { className: 'lw-section' });
            const authorToggle = createToggleRow(doc, {
                field: 'allowAuthorOverride',
                label: '允许作者指令覆盖',
                hint: '允许以明确的作者指令临时调整推进或跳过规则。',
                checked: s.allowAuthorOverride
            });
            listen(authorToggle.input, 'change', () => commitPatch({ allowAuthorOverride: authorToggle.input.checked }));
            secAuthor.appendChild(authorToggle.row);
            body.appendChild(secAuthor);

            // 6. 调试模式开关与只读观测视图
            const secObs = el(doc, 'div', { className: 'lw-section' });
            const debugToggle = createToggleRow(doc, {
                field: 'debugEnabled',
                label: '调试模式',
                hint: '关闭时仅展示玩家已知摘要与调用统计；开启后可展开查看完整隐藏账本 JSON。',
                checked: s.debugEnabled
            });
            listen(debugToggle.input, 'change', () => commitPatch({ debugEnabled: debugToggle.input.checked }));
            secObs.appendChild(debugToggle.row);

            const obsHead = el(doc, 'div', { className: 'lw-section__head' });
            obsHead.appendChild(el(doc, 'h4', { className: 'lw-section__title' }, '运行观测（只读）'));
            secObs.appendChild(obsHead);

            const obs = vm.observation;
            const obsGrid = el(doc, 'div', {
                className: 'lw-obs-grid',
                'data-lw-role': 'observation-summary'
            });
            const statItems = [
                { key: 'knownTime', label: '已知时间', value: obs.knownTime },
                { key: 'location', label: '当前位置', value: obs.location },
                { key: 'unreadMessages', label: '未读消息', value: String(obs.unreadMessages) },
                { key: 'pendingPercepts', label: '待感知动静数', value: String(obs.pendingPercepts) }
            ];
            statItems.forEach((item) => {
                const tile = el(doc, 'div', { className: 'lw-stat-card', 'data-lw-stat': item.key });
                tile.appendChild(el(doc, 'span', { className: 'lw-stat-card__label' }, item.label));
                tile.appendChild(el(doc, 'span', { className: 'lw-stat-card__value' }, item.value));
                obsGrid.appendChild(tile);
            });
            const callsTile = el(doc, 'div', {
                className: 'lw-stat-card lw-stat-card--wide',
                'data-lw-stat': 'modelCalls'
            });
            callsTile.appendChild(el(doc, 'span', { className: 'lw-stat-card__label' }, '调用统计（S / M / L / 跳过）'));
            callsTile.appendChild(el(doc, 'span', { className: 'lw-stat-card__value' }, `S ${obs.stats.modelCallsS} · M ${obs.stats.modelCallsM} · L ${obs.stats.modelCallsL} · 跳过 ${obs.stats.skippedTurns}`));
            obsGrid.appendChild(callsTile);
            secObs.appendChild(obsGrid);

            if (vm.debug && vm.debug.visible) {
                const details = el(doc, 'details', {
                    className: 'lw-debug-details',
                    open: debugDetailsOpen,
                    'data-lw-role': 'debug-ledger'
                });
                const summary = el(doc, 'summary', { className: 'lw-debug-summary' },
                    `完整隐藏账本 JSON（实体 ${vm.debug.summary.entitiesCount} · 事务 ${vm.debug.summary.threadsCount} · 快照 ${vm.debug.summary.snapshotsCount} · 事件 ${vm.debug.summary.eventsCount}${vm.debug.summary.hasError ? ' · 有错误' : ''}）`
                );
                const pre = el(doc, 'pre', {
                    className: 'lw-debug-pre',
                    'data-lw-role': 'debug-json'
                }, vm.debug.json);
                details.appendChild(summary);
                details.appendChild(pre);
                listen(details, 'toggle', () => { debugDetailsOpen = details.open; });
                secObs.appendChild(details);
            }
            body.appendChild(secObs);

            // 7. 重置当前分支世界状态（必须二次确认或走 onConfirm/onConfirmReset）
            const secReset = el(doc, 'div', { className: 'lw-section' });
            if (resetConfirmOpen) {
                const confirmBox = el(doc, 'div', {
                    className: 'lw-reset-confirm',
                    'data-lw-role': 'reset-confirm-box'
                });
                confirmBox.appendChild(el(doc, 'p', { className: 'lw-reset-confirm__text' }, RESET_CONFIRM_TEXT));
                const row = el(doc, 'div', { className: 'lw-actions' });
                const btnYes = el(doc, 'button', {
                    type: 'button',
                    className: 'lw-btn lw-btn--danger',
                    'data-lw-action': 'confirm-reset'
                }, '确认重置');
                const btnNo = el(doc, 'button', {
                    type: 'button',
                    className: 'lw-btn',
                    'data-lw-action': 'cancel-reset'
                }, '取消');
                listen(btnYes, 'click', executeReset);
                listen(btnNo, 'click', () => {
                    resetConfirmOpen = false;
                    resetStatusText = '已取消重置';
                    render();
                });
                row.appendChild(btnYes);
                row.appendChild(btnNo);
                confirmBox.appendChild(row);
                secReset.appendChild(confirmBox);
            } else {
                const row = el(doc, 'div', { className: 'lw-actions' });
                const resetBtn = el(doc, 'button', {
                    type: 'button',
                    className: 'lw-btn lw-btn--danger lw-btn--reset-trigger',
                    'data-lw-action': 'reset-world'
                }, '重置当前分支世界状态');
                listen(resetBtn, 'click', handleResetClick);
                row.appendChild(resetBtn);
                secReset.appendChild(row);
            }
            if (resetStatusText) {
                secReset.appendChild(el(doc, 'span', {
                    className: 'lw-inline-status',
                    'data-lw-role': 'reset-status'
                }, resetStatusText));
            }
            body.appendChild(secReset);

            card.appendChild(body);
            rootEl.appendChild(card);
        };

        render();

        return {
            update() {
                if (destroyed) return;
                render();
            },
            destroy() {
                if (destroyed) return;
                destroyed = true;
                while (cleanups.length) {
                    const fn = cleanups.pop();
                    try { fn(); } catch (_) { /* ignore */ }
                }
                if (rootEl.parentNode === container) {
                    container.removeChild(rootEl);
                }
            }
        };
    };

    return Object.freeze({
        PRECISION_OPTIONS,
        MODEL_TIER_FIELDS,
        BUDGET_LIMITS,
        createViewState,
        sanitizeSettingsPatch,
        mount,
        renderPanel: mount
    });
});
