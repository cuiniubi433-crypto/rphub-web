/* 聊天页与原版副驾的唯一桥：宿主回调、工程重绑与生命周期。 */
(function () {
    'use strict';
    if (window.RPHubCopilotIntegration) return;
    const copy = value => value == null ? null : JSON.parse(JSON.stringify(value));

    function create(host) {
        for (const key of ['getCard', 'getScopeId', 'applyCard']) {
            if (typeof host?.[key] !== 'function') throw new TypeError('副驾宿主缺少 ' + key);
        }
        let instance = null, wanted = false, destroyed = false;
        let epoch = 0, binding = null, subscription = null, writing = 0;
        let chain = Promise.resolve(), opening = null, refreshQueued = false;
        const scope = () => String(host.getScopeId() || '');
        const snapshot = () => JSON.stringify(host.getCard());
        const report = error => host.onError?.(error);
        // 所有原生生命周期串行；epoch 在入队时即失效，封住异步加载/停任务窗口。
        const enqueue = task => {
            const result = chain.then(task);
            chain = result.catch(() => {});
            return result;
        };
        const detach = () => { const off = subscription; subscription = null; off?.(); };
        const suspend = async () => {
            if (instance?.suspend) await instance.suspend();
            else { await instance?.stop?.(); instance?.hide?.(); }
        };
        const invalidate = () => { epoch += 1; binding = null; };
        const makeOptions = token => ({
            getCard: () => copy(host.getCard()),
            getScopeId: scope,
            getApiConfig: () => host.getApiConfig?.() || {},
            getMountTarget: () => host.getMountTarget?.() || null,
            async applyCard(card, meta = {}) {
                const assertCurrent = () => {
                    if (destroyed || !wanted || epoch !== token || !binding || binding.token !== token
                        || binding.scopeId !== scope() || meta.scopeId !== binding.scopeId) {
                        throw new Error('角色、分支或副驾状态已切换，这次修改没有写入');
                    }
                    if (typeof meta.expected !== 'string' || snapshot() !== meta.expected) {
                        throw new Error('卡片已被其他工具修改，副驾修改未应用');
                    }
                };
                assertCurrent();
                let result;
                writing += 1;
                try {
                    // 只抑制本次同步提交的逐字段通知；await 期间外部编辑仍须立即使旧写入失效。
                    result = host.applyCard(copy(card), { ...meta, assertCurrent });
                } finally { writing -= 1; }
                await result;
                if (destroyed || !wanted || epoch !== token || scope() !== meta.scopeId) {
                    throw new Error('提交期间角色、分支或副驾状态已切换');
                }
                const normalized = copy(host.getCard());
                binding.card = JSON.stringify(normalized);
                return normalized;
            },
            onClose() {
                // 旧 bind/suspend 的迟到回调不得关闭较新的打开请求。
                if (token !== epoch || !wanted) return;
                wanted = false;
                invalidate();
                detach();
                host.onClose?.();
                enqueue(suspend).catch(report);
            }
        });
        const bind = async token => {
            if (destroyed || !wanted || token !== epoch) return null;
            if (!scope() || !host.getCard()?.data) throw new Error('请先选择角色卡');
            binding = { token, scopeId: scope(), card: snapshot() };
            const options = makeOptions(token);
            if (instance) await instance.bind(options);
            else {
                if (!window.RPHubMojanNative?.open) throw new Error('副驾引擎未加载');
                instance = await window.RPHubMojanNative.open(options);
            }
            if (destroyed || !wanted || token !== epoch) {
                await suspend();
                return null;
            }
            instance.show?.();
            return instance;
        };
        function notifyHostChanged() {
            if (destroyed || !wanted) return Promise.resolve(null);
            // 回写触发的逐字段响应式通知不是外部编辑；落地后返回规范化快照给 native。
            if (writing && binding?.scopeId === scope()) return Promise.resolve(instance);
            invalidate();
            if (refreshQueued) return chain;
            refreshQueued = true;
            return enqueue(async () => {
                refreshQueued = false;
                await instance?.stop?.();
                if (!wanted || destroyed) return null;
                const token = epoch;
                if (!scope() || !host.getCard()?.data) {
                    wanted = false;
                    detach();
                    await suspend();
                    host.onClose?.();
                    return null;
                }
                try { return await bind(token); }
                catch (error) {
                    if (token !== epoch) return null;
                    wanted = false;
                    invalidate();
                    detach();
                    await suspend();
                    host.onClose?.();
                    throw error;
                }
            });
        }
        const subscribe = () => {
            if (subscription || typeof host.on !== 'function') return;
            const off = host.on('cardChanged', () => { notifyHostChanged().catch(report); });
            subscription = typeof off === 'function' ? off : () => {};
        };
        return {
            open() {
                if (destroyed) return Promise.reject(new Error('副驾实例已销毁'));
                if (opening && wanted) return opening;
                wanted = true;
                const token = ++epoch;
                subscribe();
                const task = enqueue(async () => {
                    try { return await bind(token); }
                    catch (error) {
                        if (token !== epoch) return null;
                        wanted = false;
                        invalidate();
                        detach();
                        await suspend();
                        report(error);
                        host.onClose?.();
                        throw error;
                    }
                });
                const pending = task.finally(() => { if (opening === pending) opening = null; });
                opening = pending;
                return pending;
            },
            close() {
                if (destroyed) return chain;
                wanted = false;
                invalidate();
                detach();
                host.onClose?.();
                return enqueue(suspend);
            },
            destroy() {
                if (destroyed) return chain;
                destroyed = true;
                wanted = false;
                invalidate();
                detach();
                host.onClose?.();
                return enqueue(async () => {
                    await instance?.destroy?.();
                    instance = null;
                });
            },
            notifyHostChanged,
            getInstance: () => instance,
            isOpen: () => wanted && !!instance && !!binding,
            // 不重写 agent/flow/工程/附件/审核能力，直接提供原版实时实例及 host。
            get host() { return instance?.host || null; }
        };
    }
    window.RPHubCopilotIntegration = { create };
})();
