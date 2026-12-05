// RP-Hub：聊天楼层导航 + 正文全文搜索（独立模块，从 APK app.js 的 chatNav* 一组状态/动作搬运）
// 设计要点：
//   1. 只用 window.Vue 的 reactive / computed；没有 Vue 时自动降级成普通对象 + getter，加载不抛错。
//   2. 模块不直接读 Vue ref，宿主用 getHistory / getContainer / getRenderedItems / scrollToIndex 注入。
//   3. 楼层口径与 APK 的 postprocessChatHistory(..., { includeSystem: false }) 一致：
//      只数 role 为 user / assistant 的消息。
//   4. 楼层号 floor（1 起，按 user/assistant 计数）与数组下标 index（chatHistory 下标）分开返回，
//      搜索结果里两个都给出：index 用于滚动定位，floor 用于显示。
(function () {
    const NAV_ROLES = Object.freeze(['user', 'assistant']);
    const MAX_RESULTS = 200;        // 搜索结果上限，超出截断并置 truncated
    const SNIPPET_RADIUS = 40;      // 命中位置前后各截多少字
    const SEARCH_DEBOUNCE_MS = 200; // 搜索防抖
    const HIT_CLASS = 'chat-search-hit';

    const getVue = () => (typeof window !== 'undefined' && window.Vue) || null;

    // Vue 缺失时的降级：reactive 变恒等，computed 变成带 value getter 的对象。
    const reactiveOf = (obj) => {
        const Vue = getVue();
        if (Vue && typeof Vue.reactive === 'function') {
            try { return Vue.reactive(obj); } catch (error) { /* 降级 */ }
        }
        return obj;
    };
    const computedOf = (fn) => {
        const Vue = getVue();
        if (Vue && typeof Vue.computed === 'function') {
            try { return Vue.computed(fn); } catch (error) { /* 降级 */ }
        }
        return { get value() { return fn(); } };
    };

    // 先逐字转义再拼接标签，任何正文内容都进不了 HTML 上下文。
    const escapeHtml = (text) => String(text == null ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    // 容忍 content 是 undefined / null / 数字 / 数组（多模态）/ 对象。
    const contentToText = (value) => {
        if (typeof value === 'string') return value;
        if (typeof value === 'number' || typeof value === 'boolean') return String(value);
        if (Array.isArray(value)) return value.map(contentToText).filter(Boolean).join(' ');
        if (value && typeof value === 'object') {
            if (typeof value.text === 'string') return value.text;
            if (typeof value.content === 'string') return value.content;
        }
        return '';
    };

    // 搜索/预览用同一套正文口径：折叠空白，和 APK 的 getChatMessagePreviewText 一致。
    const normalizeText = (content) => contentToText(content).replace(/\s+/g, ' ').trim();

    const isNavigable = (msg) => !!msg && NAV_ROLES.includes(msg.role);

    const countFloors = (list) => {
        let total = 0;
        for (let i = 0; i < list.length; i++) if (isNavigable(list[i])) total += 1;
        return total;
    };

    const clampInt = (value, min, max) => {
        const num = Math.round(Number(value));
        if (!Number.isFinite(num)) return min;
        return Math.max(min, Math.min(max, num));
    };

    // 把整段文本按命中区间切成 转义片段 + <mark> 片段（不依赖正则，避免特殊字符注入）。
    const markRanges = (text, ranges) => {
        const source = String(text == null ? '' : text);
        const list = Array.isArray(ranges) ? ranges.slice().sort((a, b) => a.start - b.start) : [];
        let out = '';
        let cursor = 0;
        for (let i = 0; i < list.length; i++) {
            const range = list[i];
            if (!range || range.start < cursor || range.end > source.length || range.end <= range.start) continue;
            out += escapeHtml(source.slice(cursor, range.start));
            out += `<mark class="${HIT_CLASS}">${escapeHtml(source.slice(range.start, range.end))}</mark>`;
            cursor = range.end;
        }
        out += escapeHtml(source.slice(cursor));
        return out;
    };

    // 在 [winStart, winEnd) 窗口里收集全部命中，offset 是窗口在片段里的起始偏移。
    const collectRanges = (lowerText, lowerKeyword, winStart, winEnd, offset) => {
        const ranges = [];
        if (!lowerKeyword) return ranges;
        let from = winStart;
        while (from + lowerKeyword.length <= winEnd) {
            const hit = lowerText.indexOf(lowerKeyword, from);
            if (hit < 0 || hit + lowerKeyword.length > winEnd) break;
            ranges.push({ start: offset + (hit - winStart), end: offset + (hit - winStart) + lowerKeyword.length });
            from = hit + lowerKeyword.length;
        }
        return ranges;
    };

    const create = (options) => {
        const opts = options || {};
        const getHistory = typeof opts.getHistory === 'function' ? opts.getHistory : () => [];
        const getContainer = typeof opts.getContainer === 'function' ? opts.getContainer : () => null;
        const getRenderedItems = typeof opts.getRenderedItems === 'function' ? opts.getRenderedItems : () => [];
        const scrollToIndex = typeof opts.scrollToIndex === 'function' ? opts.scrollToIndex : null;
        const onHighlight = typeof opts.onHighlight === 'function' ? opts.onHighlight : null;

        let searchTimer = null;

        const state = reactiveOf({
            open: false,
            query: '',
            results: [],
            activeIdx: -1,
            sliderFloor: 1,
            floorInput: '1',
            currentFloor: 1,
            totalFloors: 0,        // totalFloors computed 的数值镜像，方便模板直接显示
            truncated: false,
            isDraggingSlider: false,
            scrolledFarUp: false,
            lastRunAt: 0
        });

        const historyList = () => {
            try {
                const list = getHistory();
                return Array.isArray(list) ? list : [];
            } catch (error) {
                return [];
            }
        };

        const containerEl = () => {
            try { return getContainer() || null; } catch (error) { return null; }
        };

        const renderedItems = () => {
            try {
                const items = getRenderedItems();
                return Array.isArray(items) ? items : [];
            } catch (error) {
                return [];
            }
        };

        // ---- 楼层 <-> 下标换算 ----
        const indexToFloor = (index) => {
            const list = historyList();
            const target = Number(index);
            if (!Number.isInteger(target) || target < 0) return 0;
            let floor = 0;
            for (let i = 0; i < list.length; i++) {
                if (!isNavigable(list[i])) continue;
                floor += 1;
                if (i === target) return floor;
                if (i > target) break;
            }
            return 0;
        };

        const floorToIndex = (floor) => {
            const list = historyList();
            const target = Number(floor);
            if (!Number.isInteger(target) || target < 1) return -1;
            let seen = 0;
            for (let i = 0; i < list.length; i++) {
                if (!isNavigable(list[i])) continue;
                seen += 1;
                if (seen === target) return i;
            }
            return -1;
        };

        const totalFloors = computedOf(() => countFloors(historyList()));

        const refreshCounts = () => {
            const total = totalFloors.value;
            state.totalFloors = total;
            if (!total) {
                state.currentFloor = 1;
                state.sliderFloor = 1;
                state.floorInput = '1';
                state.scrolledFarUp = false;
                return total;
            }
            const floor = clampInt(state.currentFloor || total, 1, total);
            state.currentFloor = floor;
            if (!state.isDraggingSlider) {
                state.sliderFloor = floor;
                state.floorInput = String(floor);
            } else {
                state.sliderFloor = clampInt(state.sliderFloor || floor, 1, total);
            }
            return total;
        };

        const visibleFloor = computedOf(() => {
            const total = totalFloors.value;
            if (!total) return 1;
            return clampInt(state.currentFloor || total, 1, total);
        });

        const preview = computedOf(() => {
            const list = historyList();
            const total = totalFloors.value;
            if (!total) return null;
            const floor = clampInt(state.sliderFloor || total, 1, total);
            const index = floorToIndex(floor);
            const msg = index >= 0 ? list[index] : null;
            const text = normalizeText(msg && msg.content);
            const name = (msg && typeof msg.name === 'string' && msg.name)
                || (msg && msg.role === 'user' ? '我' : 'AI');
            return {
                floor,
                index,
                role: (msg && msg.role) || '',
                name,
                snippet: text ? (text.length > 60 ? `${text.slice(0, 60)}…` : text) : '（暂无可预览正文）'
            };
        });

        const isScrolledFarUp = computedOf(() => !!state.scrolledFarUp && totalFloors.value > 0);

        // ---- 搜索 ----
        const buildMatches = (keyword) => {
            const kw = String(keyword == null ? '' : keyword).trim();
            if (!kw) return { matches: [], truncated: false };
            const lowerKw = kw.toLowerCase();
            const list = historyList();
            const matches = [];
            let floor = 0;
            let truncated = false;
            for (let index = 0; index < list.length; index++) {
                const msg = list[index];
                if (!isNavigable(msg)) continue;
                floor += 1;
                const text = normalizeText(msg.content);
                if (!text) continue;
                const lowerText = text.toLowerCase();
                const pos = lowerText.indexOf(lowerKw);
                if (pos < 0) continue;
                if (matches.length >= MAX_RESULTS) { truncated = true; break; }
                const start = Math.max(0, pos - SNIPPET_RADIUS);
                const end = Math.min(text.length, pos + lowerKw.length + SNIPPET_RADIUS);
                const prefix = start > 0 ? '…' : '';
                const suffix = end < text.length ? '…' : '';
                const snippetText = `${prefix}${text.slice(start, end)}${suffix}`;
                const ranges = collectRanges(lowerText, lowerKw, start, end, prefix.length);
                matches.push({
                    index,
                    floor,
                    role: msg.role,
                    keyword: kw,
                    snippetText,
                    snippet: markRanges(snippetText, ranges),
                    ranges
                });
            }
            return { matches, truncated };
        };

        const runSearch = () => {
            refreshCounts();
            const { matches, truncated } = buildMatches(state.query);
            state.results = matches;
            state.truncated = truncated;
            state.lastRunAt = Date.now();
            if (!matches.length) state.activeIdx = -1;
            else if (state.activeIdx >= matches.length) state.activeIdx = matches.length - 1;
            return matches;
        };

        const clearSearchTimer = () => {
            if (searchTimer) clearTimeout(searchTimer);
            searchTimer = null;
        };

        const setQuery = (text) => {
            state.query = text == null ? '' : String(text);
            state.activeIdx = -1;
            clearSearchTimer();
            searchTimer = setTimeout(() => {
                searchTimer = null;
                runSearch();
            }, SEARCH_DEBOUNCE_MS);
        };

        // 立刻跑一次挂起的搜索（回车 / 测试用），返回结果数组。
        const flushSearch = () => {
            clearSearchTimer();
            return runSearch();
        };

        // 把正文里的当前关键词包成 <mark class="chat-search-hit">，先转义再插标签。
        const highlightMarkup = (text) => {
            const raw = String(text == null ? '' : text);
            if (!raw) return '';
            const kw = String(state.query == null ? '' : state.query).trim();
            if (!kw) return escapeHtml(raw);
            const lowerText = raw.toLowerCase();
            const lowerKw = kw.toLowerCase();
            const ranges = [];
            let from = 0;
            while (from + lowerKw.length <= lowerText.length) {
                const hit = lowerText.indexOf(lowerKw, from);
                if (hit < 0) break;
                ranges.push({ start: hit, end: hit + lowerKw.length });
                from = hit + lowerKw.length;
            }
            return markRanges(raw, ranges);
        };

        // ---- 定位 ----
        const callScroll = (index) => {
            if (!scrollToIndex) return;
            try {
                const ret = scrollToIndex(index);
                if (ret && typeof ret.catch === 'function') ret.catch(() => {});
            } catch (error) { /* 宿主滚动失败不影响内部状态 */ }
        };

        const emitHighlight = (index, ranges) => {
            if (!onHighlight) return;
            try { onHighlight(index, Array.isArray(ranges) ? ranges : []); } catch (error) { /* 宿主高亮失败忽略 */ }
        };

        // 同步一次“已跳到第几楼”的内部状态（滑块 / 输入框 / 回最新提示）。
        const applyFloorState = (floor, total) => {
            state.currentFloor = floor;
            state.sliderFloor = floor;
            state.floorInput = String(floor);
            state.scrolledFarUp = total - floor > 8;
        };

        const jumpToIndex = (index, ranges) => {
            const total = refreshCounts();
            const floor = indexToFloor(index);
            if (floor < 1) return false;
            applyFloorState(floor, total);
            callScroll(index);
            emitHighlight(index, ranges || []);
            return true;
        };

        const jumpToMatch = (idx) => {
            const list = state.results || [];
            if (!list.length) return null;
            const total = list.length;
            const raw = Math.trunc(Number(idx));
            const base = Number.isFinite(raw) ? raw : 0;
            const wrapped = ((base % total) + total) % total; // 循环，不越界
            state.activeIdx = wrapped;
            const match = list[wrapped];
            jumpToIndex(match.index, match.ranges);
            return match;
        };

        const nextMatch = () => {
            const list = state.results || [];
            if (!list.length) return null;
            const next = state.activeIdx < 0 ? 0 : state.activeIdx + 1;
            return jumpToMatch(next);
        };

        const prevMatch = () => {
            const list = state.results || [];
            if (!list.length) return null;
            const prev = state.activeIdx < 0 ? list.length - 1 : state.activeIdx - 1;
            return jumpToMatch(prev);
        };

        // target: 'earliest' | 'latest' | 数字（1 起，按 user/assistant 计数）
        const jumpToFloor = (target) => {
            const total = refreshCounts();
            if (!total) return false;
            let floor = 0;
            if (target === 'earliest' || target === 'latest') {
                floor = target === 'earliest' ? 1 : total;
            } else if (typeof target === 'number' || (typeof target === 'string' && /^\s*\d+\s*$/.test(target))) {
                const num = Number(target);
                if (!Number.isFinite(num)) return false;
                const rounded = Math.round(num);
                // 越界 / 非法值直接忽略，保留原值（不改 state）
                if (rounded < 1 || rounded > total) return false;
                floor = rounded;
            } else {
                return false;
            }
            const index = floorToIndex(floor);
            if (index < 0) return false;
            applyFloorState(floor, total);
            callScroll(index);
            emitHighlight(index, []);
            return true;
        };

        const stepFloor = (delta) => {
            const total = refreshCounts();
            if (!total) return false;
            const step = Number(delta);
            if (!Number.isFinite(step)) return false;
            const base = clampInt(state.currentFloor || total, 1, total);
            const target = clampInt(base + Math.round(step), 1, total);
            return jumpToFloor(target);
        };

        // ---- 滑块 / 输入框（对应 APK 的 onChatNavSliderInput / Commit / commitChatNavFloorInput）----
        const setSliderFloor = (value) => {
            const total = refreshCounts();
            state.isDraggingSlider = true;
            if (!total) { state.sliderFloor = 1; state.floorInput = '1'; return 1; }
            const floor = clampInt(value || 1, 1, total);
            state.sliderFloor = floor;
            state.floorInput = String(floor);
            return floor;
        };

        const commitSlider = () => {
            state.isDraggingSlider = false;
            return jumpToFloor(state.sliderFloor);
        };

        // 楼层号直达：非法输入保留原值（对应 commitChatNavFloorInput）
        const commitFloorInput = () => {
            const total = refreshCounts();
            if (!total) return false;
            const text = String(state.floorInput == null ? '' : state.floorInput).trim();
            if (!/^\d+$/.test(text)) {
                state.floorInput = String(state.currentFloor || total);
                return false;
            }
            const ok = jumpToFloor(Number(text));
            if (!ok) state.floorInput = String(state.currentFloor || total);
            return ok;
        };

        // 由宿主在 scroll 事件里调用：用容器 + 已渲染元素反推当前可见楼层。
        const syncFromScroll = () => {
            const total = refreshCounts();
            if (!total) return 1;
            const container = containerEl();
            if (!container || typeof container.getBoundingClientRect !== 'function') {
                state.scrolledFarUp = total - (state.currentFloor || total) > 8;
                return visibleFloor.value;
            }
            const rect = container.getBoundingClientRect();
            const scrollTop = Number(container.scrollTop) || 0;
            const distBottom = Math.max(0, (Number(container.scrollHeight) || 0) - scrollTop - (Number(container.clientHeight) || 0));
            let floor = 0;
            if (scrollTop <= 12) {
                floor = 1;
            } else if (distBottom <= 24) {
                floor = total;
            } else {
                // 取容器高度 35%（最多 180px）处压线的那一楼
                const targetY = rect.top + Math.min(180, (rect.height || 0) * 0.35);
                let bestFloor = 0;
                let bestDist = Infinity;
                const items = renderedItems();
                for (let i = 0; i < items.length; i++) {
                    const item = items[i];
                    const el = item && item.el;
                    if (!el || typeof el.getBoundingClientRect !== 'function') continue;
                    const box = el.getBoundingClientRect();
                    if (!box || box.height <= 0) continue;
                    const dist = (box.top <= targetY && box.bottom >= targetY)
                        ? 0
                        : Math.min(Math.abs(box.top - targetY), Math.abs(box.bottom - targetY));
                    if (dist < bestDist) {
                        const candidate = indexToFloor(item.index);
                        if (candidate) { bestDist = dist; bestFloor = candidate; }
                        if (dist === 0) break;
                    }
                }
                floor = bestFloor;
            }
            if (!floor) floor = clampInt(state.currentFloor || total, 1, total);
            if (!state.isDraggingSlider) {
                state.currentFloor = floor;
                state.sliderFloor = floor;
                state.floorInput = String(floor);
            } else {
                state.currentFloor = floor;
            }
            state.scrolledFarUp = floor < total && distBottom > Math.max(480, (Number(container.clientHeight) || 0) * 0.9);
            return floor;
        };

        const open = () => {
            if (!refreshCounts()) return false;
            state.open = true;
            return true;
        };
        const close = () => {
            state.open = false;
            state.isDraggingSlider = false;
        };
        const toggle = () => {
            if (state.open) { close(); return false; }
            return open();
        };

        const reset = () => {
            clearSearchTimer();
            state.open = false;
            state.isDraggingSlider = false;
            state.query = '';
            state.results = [];
            state.activeIdx = -1;
            state.truncated = false;
            state.scrolledFarUp = false;
            refreshCounts();
            emitHighlight(-1, []);
        };

        const destroy = () => {
            clearSearchTimer();
        };

        // 历史长度变化时把滑块/输入框夹回合法范围（有 Vue 就用 watch，没有就靠 refreshCounts）
        const Vue = getVue();
        if (Vue && typeof Vue.watch === 'function') {
            try { Vue.watch(totalFloors, () => { refreshCounts(); }); } catch (error) { /* 降级 */ }
        }
        refreshCounts();

        return {
            state,
            totalFloors,
            visibleFloor,
            preview,
            isScrolledFarUp,
            toggle,
            open,
            close,
            setQuery,
            highlightMarkup,
            nextMatch,
            prevMatch,
            jumpToMatch,
            jumpToFloor,
            stepFloor,
            reset,
            // 以下为接线辅助（非必需，按需使用）
            flushSearch,
            setSliderFloor,
            commitSlider,
            commitFloorInput,
            syncFromScroll,
            destroy,
            MAX_RESULTS,
            HIT_CLASS
        };
    };

    window.RPHubChatNavigator = {
        create,
        escapeHtml,
        MAX_RESULTS,
        HIT_CLASS
    };
})();
