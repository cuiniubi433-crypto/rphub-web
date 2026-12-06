/* 聊天页与原生副驾集成层：工程绑定、卡片同步、事件转接 */
(function() {
    'use strict';
    if (window.RPHubCopilotIntegration) return;
    
    const copilot = {
        instance: null,
        isOpen: false,
        currentCharacterId: null,
        currentBranchId: null,
        hostApi: null,

        // 宿主回调：副驾需要的五项接口
        getCard() {
            const card = this.hostApi?.getCard?.();
            return card ? JSON.parse(JSON.stringify(card)) : null;
        },
        getApiConfig() {
            return this.hostApi?.getApiConfig?.() || {};
        },
        getScopeId() {
            // 返回「角色 UUID::分支 ID」组合，用作工程标识
            if (!this.currentCharacterId) return null;
            const branchPart = this.currentBranchId ? '::' + this.currentBranchId : '';
            return this.currentCharacterId + branchPart;
        },
        async applyCard(card, { scopeId, expected }) {
            // 验证作用域未变
            if (this.getScopeId() !== scopeId) {
                throw new Error('角色或分支已切换，不会覆盖新卡片');
            }
            // 验证基线未变（防止并发编辑冲突）
            const current = JSON.stringify(this.getCard());
            if (expected !== current) {
                throw new Error('卡片已被其他工具修改，副驾修改未应用');
            }
            // 实际应用回调
            return this.hostApi?.applyCard?.(card, { scopeId }) || Promise.resolve();
        },
        onClose() {
            this.isOpen = false;
        },

        // 打开副驾
        async open(hostApi) {
            if (!window.RPHubMojanNative) {
                throw new Error('副驾引擎未加载');
            }
            this.hostApi = hostApi;
            this.currentCharacterId = hostApi.getCharacterId?.();
            this.currentBranchId = hostApi.getBranchId?.();
            
            if (!this.currentCharacterId) {
                throw new Error('请先选择角色卡');
            }
            
            try {
                this.instance = await window.RPHubMojanNative.open(this);
                this.isOpen = true;
                this.instance.show?.();
                // 监听宿主卡片变化，热同步回副驾
                hostApi.on?.('cardChanged', () => this.onCardChanged());
            } catch (e) {
                this.instance = null;
                throw e;
            }
        },
        async onCardChanged() {
            // 卡片在宿主侧变化（用户编辑、服务端推送、其他源修改）
            if (!this.instance?.isOpen) return;
            // 触发副驾的热同步（若副驾当前绑定的作用域仍然匹配）
            const scopeId = this.getScopeId();
            if (scopeId && this.instance.linkedProject === 'rphub:' + encodeURIComponent(scopeId)) {
                await this.instance.apply?.().catch(() => {});
            }
        },
        async close() {
            if (this.instance?.isOpen) {
                await this.instance.suspend?.();
                this.isOpen = false;
            }
        },
        async destroy() {
            if (this.instance) {
                await this.instance.destroy?.();
                this.instance = null;
            }
        }
    };

    // 聊天页需要提供的 hostApi
    function createHostApi(app) {
        const getState = () => app.state || {};
        const getCard = () => getState().currentCard || null;
        const getCharacterId = () => getState().selectedCharacterId || null;
        const getBranchId = () => getState().currentBranchId || 'main';
        const getApiConfig = () => ({
            apiUrl: getState().apiBase || '',
            apiKey: getState().apiKey || '',
            model: getState().selectedModel || ''
        });
        
        const listeners = {};
        const on = (event, fn) => {
            if (!listeners[event]) listeners[event] = [];
            listeners[event].push(fn);
            return () => listeners[event].splice(listeners[event].indexOf(fn), 1);
        };
        const emit = (event, ...args) => {
            (listeners[event] || []).forEach(fn => fn(...args));
        };
        const applyCard = async (card, { scopeId }) => {
            const [charId] = scopeId.split('::');
            if (charId !== getCharacterId()) {
                throw new Error('作用域不匹配');
            }
            // 在宿主侧提交卡片修改
            app.applyCardFromCopilot?.(card);
            emit('cardApplied', card);
        };

        return { getCard, getCharacterId, getBranchId, getApiConfig, on, emit, applyCard };
    }

    // 导出集成层
    window.RPHubCopilotIntegration = {
        open: (app) => {
            const hostApi = createHostApi(app);
            return copilot.open(hostApi);
        },
        close: () => copilot.close(),
        getInstance: () => copilot.instance,
        isOpen: () => copilot.isOpen
    };
})();
