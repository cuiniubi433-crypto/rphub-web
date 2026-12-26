// RP Hub 活世界引擎 · 世界时间与时间跳跃（路线 5 · 纯 JS，零依赖）
// 原则：时间由发生的事情决定，而不是聊天楼层数。
// 支持现代 / 古代 / 自定义 / 模糊历法；模糊时间在被确定前保持模糊，不强行给异世界套公历分钟。
// 遵循 UMD 风格：浏览器挂载 window.RPHubWorldTime，Node 测试可直接 require。
(function (root, factory) {
    let contract = null;
    if (typeof module === 'object' && module.exports) {
        try { contract = require('./world-ledger-contract.js'); } catch (_) { contract = null; }
    }
    if (!contract && root && typeof root === 'object' && root.RPHubWorldContract) {
        contract = root.RPHubWorldContract;
    }
    const api = factory(contract);
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root && typeof root === 'object') root.RPHubWorldTime = api;
})(typeof window !== 'undefined' ? window : globalThis, function (Contract) {
    'use strict';

    const MINUTES_PER_HOUR = 60;
    const MINUTES_PER_DAY = 1440;
    const MINUTES_PER_WEEK = 10080;
    const MINUTES_PER_MONTH = 43200; // 30 天估算
    const MINUTES_PER_YEAR = 525600; // 365 天估算
    const MAX_CHECKPOINTS = 12;
    const CONDITIONAL_DEFAULT_CAP_MINUTES = 1440; // 24 小时
    const MAX_SKIP_MINUTES = 5256000; // 10 年安全上限

    const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

    const PART_OF_DAY_META = Object.freeze({
        dawn: { label: '清晨', startHour: 5 },
        morning: { label: '上午', startHour: 8 },
        noon: { label: '中午', startHour: 12 },
        afternoon: { label: '下午', startHour: 14 },
        dusk: { label: '黄昏', startHour: 17 },
        evening: { label: '傍晚', startHour: 19 },
        night: { label: '夜晚', startHour: 21 },
        late_night: { label: '深夜', startHour: 23 }
    });

    const PART_ORDER = ['dawn', 'morning', 'noon', 'afternoon', 'dusk', 'evening', 'night', 'late_night'];

    const ANCIENT_SHICHEN = [
        { name: '子时', startHour: 23 },
        { name: '丑时', startHour: 1 },
        { name: '寅时', startHour: 3 },
        { name: '卯时', startHour: 5 },
        { name: '辰时', startHour: 7 },
        { name: '巳时', startHour: 9 },
        { name: '午时', startHour: 11 },
        { name: '未时', startHour: 13 },
        { name: '申时', startHour: 15 },
        { name: '酉时', startHour: 17 },
        { name: '戌时', startHour: 19 },
        { name: '亥时', startHour: 21 }
    ];

    const FALLBACK_CALENDAR_MODES = ['modern', 'ancient', 'custom', 'fuzzy'];
    const FALLBACK_GRANULARITIES = ['minute', 'hour', 'part_of_day', 'day', 'fuzzy'];
    const FALLBACK_TIME_SKIP_MODES = ['natural', 'conditional', 'forced'];

    const str = (value, maxLen = 200) => {
        if (Contract && typeof Contract.str === 'function') return Contract.str(value, maxLen);
        if (value === null || value === undefined) return '';
        const s = String(value).replace(/\r\n/g, '\n').trim();
        return s.length > maxLen ? s.slice(0, maxLen) : s;
    };

    const oneOf = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

    const clampInt = (value, min, max, fallback) => {
        const num = Number(value);
        if (!Number.isFinite(num)) return fallback;
        return Math.min(max, Math.max(min, Math.trunc(num)));
    };

    const deepClone = (value) => {
        if (Contract && typeof Contract.deepClone === 'function') return Contract.deepClone(value);
        if (value === null || typeof value !== 'object') return value;
        try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
    };

    const makeEmptyClock = (overrides = {}) => {
        const hasRawMinutes = overrides.storyMinutes !== null && overrides.storyMinutes !== undefined && overrides.storyMinutes !== '' && Number.isFinite(Number(overrides.storyMinutes));
        if (Contract && typeof Contract.createEmptyClock === 'function') {
            const c = Contract.createEmptyClock(overrides);
            // 修正契约中 Number(null) === 0 的行为：当入参未给出数值时间时保持 null（避免给模糊历法捏造 0 分钟）
            if (!hasRawMinutes) c.storyMinutes = null;
            return c;
        }
        return {
            calendarMode: oneOf(overrides.calendarMode, FALLBACK_CALENDAR_MODES, 'fuzzy'),
            granularity: oneOf(overrides.granularity, FALLBACK_GRANULARITIES, 'fuzzy'),
            storyMinutes: hasRawMinutes ? Math.max(0, Math.trunc(Number(overrides.storyMinutes))) : null,
            label: str(overrides.label, 80),
            dayIndex: Number.isFinite(Number(overrides.dayIndex)) ? Math.max(0, Math.trunc(Number(overrides.dayIndex))) : 0,
            partOfDay: oneOf(overrides.partOfDay, PART_ORDER, ''),
            weekday: clampInt(overrides.weekday, 0, 6, null),
            calendarName: str(overrides.calendarName, 40),
            lastUpdatedTurn: clampInt(overrides.lastUpdatedTurn, 0, 1e9, 0),
            lastUpdatedFloor: clampInt(overrides.lastUpdatedFloor, 0, 1e9, 0),
            lastMessageId: str(overrides.lastMessageId, 80)
        };
    };

    const normalizeClockSafe = (clock) => makeEmptyClock(clock && typeof clock === 'object' ? clock : {});

    // ---- 中文数字解析 ----
    const CN_DIGITS = {
        '零': 0, '〇': 0, '一': 1, '壹': 1, '二': 2, '两': 2, '俩': 2, '贰': 2,
        '三': 3, '叁': 3, '四': 4, '肆': 4, '五': 5, '伍': 5,
        '六': 6, '陆': 6, '七': 7, '柒': 7, '八': 8, '捌': 8, '九': 9, '玖': 9
    };

    const parseChineseNumber = (raw) => {
        const s = String(raw || '').trim();
        if (!s) return NaN;
        if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
        if (s === '半') return 0.5;
        if (s === '几' || s === '数' || s === '好几' || s === '若干') return 3;
        if (s === '一两' || s === '两三') return 2;
        if (s === '三五') return 4;

        let total = 0;
        let current = 0;
        let sawAny = false;
        let hasHalfTail = false;
        let clean = s;
        if (clean.endsWith('半') && clean.length > 1) {
            hasHalfTail = true;
            clean = clean.slice(0, -1);
        }
        for (let i = 0; i < clean.length; i++) {
            const ch = clean[i];
            if (Object.prototype.hasOwnProperty.call(CN_DIGITS, ch)) {
                current = CN_DIGITS[ch];
                sawAny = true;
            } else if (ch === '十' || ch === '拾') {
                total += (current === 0 ? 1 : current) * 10;
                current = 0;
                sawAny = true;
            } else if (ch === '百' || ch === '佰') {
                total += (current === 0 ? 1 : current) * 100;
                current = 0;
                sawAny = true;
            } else if (ch === '千' || ch === '仟') {
                total += (current === 0 ? 1 : current) * 1000;
                current = 0;
                sawAny = true;
            } else {
                return NaN;
            }
        }
        if (!sawAny) return NaN;
        return total + current + (hasHalfTail ? 0.5 : 0);
    };

    const parseNumericToken = (token) => {
        const s = String(token || '').trim();
        if (!s) return NaN;
        if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
        return parseChineseNumber(s);
    };

    const minutesToPartOfDay = (minuteOfDay) => {
        const h = Math.floor((((minuteOfDay % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY) / 60);
        if (h >= 23 || h < 5) return 'late_night';
        if (h < 8) return 'dawn';
        if (h < 12) return 'morning';
        if (h < 14) return 'noon';
        if (h < 17) return 'afternoon';
        if (h < 19) return 'dusk';
        if (h < 21) return 'evening';
        return 'night';
    };

    const minutesToShichen = (minuteOfDay) => {
        const h = Math.floor((((minuteOfDay % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY) / 60);
        if (h >= 23 || h < 1) return '子时';
        const idx = Math.floor((h + 1) / 2);
        return (ANCIENT_SHICHEN[idx] && ANCIENT_SHICHEN[idx].name) || '午时';
    };

    const formatHHMM = (minuteOfDay) => {
        const m = ((Math.trunc(minuteOfDay) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
        const hh = String(Math.floor(m / 60)).padStart(2, '0');
        const mm = String(m % 60).padStart(2, '0');
        return `${hh}:${mm}`;
    };

    const pad2 = (n) => String(Math.max(0, Math.trunc(n))).padStart(2, '0');

    const getDisplayDay = (clock) => {
        if (Number.isFinite(clock.dayIndex) && clock.dayIndex > 0) return clock.dayIndex;
        if (Number.isFinite(clock.storyMinutes)) return Math.floor(clock.storyMinutes / MINUTES_PER_DAY) + 1;
        return 0;
    };

    const getPartLabel = (partOfDay) => (PART_OF_DAY_META[partOfDay] ? PART_OF_DAY_META[partOfDay].label : '');

    const hasExactMinutes = (clock) => {
        if (!clock || !Number.isFinite(clock.storyMinutes)) return false;
        if (clock.calendarMode === 'fuzzy') return false;
        return clock.granularity === 'minute' || clock.granularity === 'hour';
    };

    const inferScale = (minutes) => {
        const m = Math.max(0, Number(minutes) || 0);
        if (m < MINUTES_PER_HOUR) return 'minutes';
        if (m < MINUTES_PER_DAY) return 'hours';
        if (m < MINUTES_PER_MONTH) return 'days';
        if (m < MINUTES_PER_YEAR) return 'months';
        return 'years';
    };

    const inferGranularityFromMinutes = (minutes, currentClock) => {
        const clock = normalizeClockSafe(currentClock);
        if (clock.calendarMode === 'fuzzy') return 'fuzzy';
        if (clock.calendarMode === 'ancient' && minutes < MINUTES_PER_HOUR) return 'part_of_day';
        if (minutes < MINUTES_PER_HOUR) return 'minute';
        if (minutes < MINUTES_PER_DAY) return clock.granularity === 'part_of_day' ? 'part_of_day' : 'hour';
        if (minutes < MINUTES_PER_MONTH) return 'day';
        return 'day';
    };

    const formatDurationLabel = (minutes) => {
        const m = Math.max(0, Math.round(Number(minutes) || 0));
        if (m === 0) return '片刻';
        if (m < MINUTES_PER_HOUR) return `${m}分钟`;
        if (m < MINUTES_PER_DAY) {
            const h = Math.floor(m / 60);
            const r = m % 60;
            return r > 0 ? `${h}小时${r}分钟` : `${h}小时`;
        }
        if (m < MINUTES_PER_MONTH) {
            const d = Math.floor(m / MINUTES_PER_DAY);
            const rh = Math.floor((m % MINUTES_PER_DAY) / 60);
            return rh > 0 ? `${d}天${rh}小时` : `${d}天`;
        }
        if (m < MINUTES_PER_YEAR) {
            const mo = Math.round((m / MINUTES_PER_MONTH) * 10) / 10;
            return `${mo}个月`;
        }
        const y = Math.round((m / MINUTES_PER_YEAR) * 10) / 10;
        return `${y}年`;
    };

    // ---- 1. 估算单条行为耗时 ----
    // 严格遵守：显式时间优先；模糊时间/异世界不强行造精确分钟；无楼层自动跳时。
    const ACTION_PATTERNS = [
        // 瞬时 / 极短
        { re: /(看一眼?手机|瞄一眼?手机|扫了一眼?手机|锁屏|解锁手机|点开消息)/, minutes: 0, granularity: 'minute', confidence: 0.75, label: '看手机（片刻）' },
        { re: /(眨眼|点头|摇头|挑眉|愣了一下|怔住|顿了顿|轻咳|叹了口气|深吸一口气|转身)/, minutes: 0, granularity: 'minute', confidence: 0.65, label: '一瞬' },
        { re: /(说了一?句话|回了句|开口说|低声说|喊了一声|问了一句|答了一句|盯着.{0,6}看)/, minutes: 1, granularity: 'minute', confidence: 0.65, label: '约1分钟' },
        // 短程日常
        { re: /(看手机|刷手机|回消息|发消息|刷了会手机)/, minutes: 1, granularity: 'minute', confidence: 0.6, label: '约1分钟' },
        { re: /(普通交谈|聊了几句|寒暄|谈话|聊了会儿|对话|商量了一下|交谈)/, minutes: 3, granularity: 'minute', confidence: 0.6, label: '约3分钟' },
        { re: /(泡茶|煮咖啡|冲咖啡|热饭|倒水|抽了根烟|刷牙|洗脸|换衣服)/, minutes: 5, granularity: 'minute', confidence: 0.6, label: '约5分钟' },
        { re: /(洗澡|冲凉|淋浴|沐浴)/, minutes: 15, granularity: 'minute', confidence: 0.75, label: '约15分钟' },
        { re: /(散步|遛弯|溜达|兜圈|走走)/, minutes: 25, granularity: 'minute', confidence: 0.7, label: '约25分钟' },
        { re: /(吃饭|吃顿饭|用餐|吃早饭|吃午饭|吃晚饭|吃宵夜|吃面|外卖到了.*吃)/, minutes: 30, granularity: 'minute', confidence: 0.75, label: '约30分钟' },
        { re: /(做饭|做菜|下厨|烹饪)/, minutes: 40, granularity: 'minute', confidence: 0.65, label: '约40分钟' },
        { re: /(打扫|收拾房间|整理屋子|洗衣服|大扫除)/, minutes: 45, granularity: 'minute', confidence: 0.6, label: '约45分钟' },
        // 长程活动
        { re: /(打游戏.*一下午|玩游戏.*一下午|打了.*一下午游戏)/, minutes: 180, granularity: 'hour', confidence: 0.75, label: '约3小时（一下午）' },
        { re: /(看一场电影|看完.*电影)/, minutes: 120, granularity: 'hour', confidence: 0.75, label: '约2小时' },
        { re: /(午睡|打了个盹|小睡一会儿)/, minutes: 45, granularity: 'minute', confidence: 0.65, label: '约45分钟' },
        { re: /(睡一觉|睡了个觉|去睡觉|入睡|睡觉|昏睡|熬到天亮)/, minutes: 420, granularity: 'hour', confidence: 0.7, label: '约7小时（睡一觉）' },
        { re: /(一下午|一整个下午)/, minutes: 180, granularity: 'part_of_day', confidence: 0.65, label: '一下午（约3小时）' },
        { re: /(一上午|一整个上午)/, minutes: 180, granularity: 'part_of_day', confidence: 0.65, label: '一上午（约3小时）' },
        { re: /(一晚上|一整个晚上|一整晚)/, minutes: 240, granularity: 'part_of_day', confidence: 0.6, label: '一整晚（约4小时）' }
    ];

    const extractExplicitDuration = (text) => {
        const s = String(text || '');
        if (!s) return null;

        // 特例：半小时 / 半个钟头 / 一刻钟 / 一炷香 / 一盏茶
        if (/一刻钟/.test(s)) return { minutes: 15, granularity: 'minute', label: '一刻钟', scale: 'minutes' };
        if (/半(?:个)?(?:小时|钟头)/.test(s)) return { minutes: 30, granularity: 'minute', label: '半小时', scale: 'minutes' };
        if (/半分钟/.test(s)) return { minutes: 1, granularity: 'minute', label: '约半分钟', scale: 'minutes' };
        if (/半天/.test(s)) return { minutes: 360, granularity: 'part_of_day', label: '半天', scale: 'hours' };
        if (/半个月/.test(s)) return { minutes: 15 * MINUTES_PER_DAY, granularity: 'day', label: '半个月', scale: 'days' };
        if (/半年/.test(s)) return { minutes: 182 * MINUTES_PER_DAY, granularity: 'day', label: '半年', scale: 'months' };
        if (/一盏茶/.test(s)) return { minutes: 10, granularity: 'part_of_day', label: '一盏茶', scale: 'minutes' };
        if (/一炷香/.test(s)) return { minutes: 30, granularity: 'part_of_day', label: '一炷香', scale: 'minutes' };

        const numToken = '(\\d+(?:\\.\\d+)?|好几|若干|一两|两三|三五|[零〇一壹二两俩贰三叁四肆五伍六陆七柒八捌九玖十拾百佰千仟]+(?:半)?|半|几|数)';

        // 复合：X小时Y分钟
        const hmMatch = s.match(new RegExp(`${numToken}\\s*(?:个)?(?:小时|钟头)\\s*(?:零)?\\s*${numToken}\\s*分钟?`));
        if (hmMatch) {
            const h = parseNumericToken(hmMatch[1]);
            const m = parseNumericToken(hmMatch[2]);
            if (Number.isFinite(h) && Number.isFinite(m)) {
                const mins = Math.min(MAX_SKIP_MINUTES, Math.round(h * 60 + m));
                return { minutes: mins, granularity: 'minute', label: hmMatch[0].trim(), scale: inferScale(mins) };
            }
        }

        const unitSpecs = [
            { re: new RegExp(`(?:整整|足足|过了|等了|大约|约)?\\s*${numToken}\\s*(?:个)?时辰`), mult: 120, granularity: 'part_of_day', scale: 'hours' },
            { re: new RegExp(`(?:整整|足足|过了|等了|大约|约)?\\s*${numToken}\\s*(?:个)?年`), mult: MINUTES_PER_YEAR, granularity: 'day', scale: 'years' },
            { re: new RegExp(`(?:整整|足足|过了|等了|大约|约)?\\s*${numToken}\\s*(?:个)?月`), mult: MINUTES_PER_MONTH, granularity: 'day', scale: 'months' },
            { re: new RegExp(`(?:整整|足足|过了|等了|大约|约)?\\s*${numToken}\\s*(?:个)?(?:周|星期|礼拜)`), mult: MINUTES_PER_WEEK, granularity: 'day', scale: 'days' },
            { re: new RegExp(`(?:整整|足足|过了|等了|大约|约)?\\s*${numToken}\\s*(?:个)?(?:天|日)`), mult: MINUTES_PER_DAY, granularity: 'day', scale: 'days' },
            { re: new RegExp(`(?:整整|足足|过了|等了|大约|约)?\\s*${numToken}\\s*(?:个)?(?:小时|钟头)`), mult: MINUTES_PER_HOUR, granularity: 'hour', scale: 'hours' },
            { re: new RegExp(`(?:整整|足足|过了|等了|大约|约)?\\s*${numToken}\\s*分钟?`), mult: 1, granularity: 'minute', scale: 'minutes' }
        ];

        for (const spec of unitSpecs) {
            const match = s.match(spec.re);
            if (!match) continue;
            // 排除「晚上八点」「明天八点」「十二日」等时刻而非时长（针对「日/天」无时长修饰且前接月）
            const rawToken = match[1];
            const n = parseNumericToken(rawToken);
            if (!Number.isFinite(n) || n <= 0) continue;
            const prefixIdx = match.index || 0;
            const prevChar = prefixIdx > 0 ? s[prefixIdx - 1] : '';
            if (spec.mult === MINUTES_PER_DAY && (prevChar === '月' || prevChar === '生' || prevChar === '昨' || prevChar === '今' || prevChar === '明')) {
                continue;
            }
            if (spec.mult === MINUTES_PER_HOUR && s.slice(match.index, match.index + match[0].length).includes('点')) {
                continue;
            }
            if (spec.mult === 1 && s[match.index + match[0].length] === '点') continue;
            // 避免「三年级」「一月」等非时长误判
            const nextChar = s[match.index + match[0].length] || '';
            if (spec.mult === MINUTES_PER_YEAR && nextChar === '级') continue;
            if (spec.mult === MINUTES_PER_MONTH && (nextChar === '份' || /[0-9一二三四五六七八九十]/.test(nextChar))) continue;

            const minutes = Math.min(MAX_SKIP_MINUTES, Math.round(n * spec.mult));
            const label = match[0].trim();
            const isVague = /几|数|若干/.test(rawToken);
            return {
                minutes,
                granularity: isVague && spec.granularity === 'minute' ? 'hour' : spec.granularity,
                label,
                scale: inferScale(minutes),
                confidence: isVague ? 0.65 : 0.95
            };
        }

        // 秒级：视为 0~1 分钟
        const secMatch = s.match(new RegExp(`${numToken}\\s*秒钟?`));
        if (secMatch) {
            const sec = parseNumericToken(secMatch[1]);
            if (Number.isFinite(sec) && sec > 0) {
                const mins = sec >= 30 ? 1 : 0;
                return { minutes: mins, granularity: 'minute', label: secMatch[0].trim(), scale: 'minutes', confidence: 0.9 };
            }
        }

        return null;
    };

    const estimateActionMinutes = (text, currentClock) => {
        const s = str(text, 600);
        const clock = normalizeClockSafe(currentClock);
        if (!s) {
            return { minutes: 0, granularity: clock.calendarMode === 'fuzzy' ? 'fuzzy' : clock.granularity, confidence: 0.5, label: '无明显耗时', explicit: false };
        }

        const explicit = extractExplicitDuration(s);
        if (explicit) {
            const gran = clock.calendarMode === 'fuzzy'
                ? (explicit.minutes >= MINUTES_PER_DAY ? 'day' : 'fuzzy')
                : explicit.granularity;
            return {
                minutes: explicit.minutes,
                granularity: gran,
                confidence: explicit.confidence ?? 0.95,
                label: explicit.label,
                explicit: true
            };
        }

        for (const pat of ACTION_PATTERNS) {
            if (pat.re.test(s)) {
                const gran = clock.calendarMode === 'fuzzy'
                    ? (pat.minutes >= MINUTES_PER_DAY ? 'day' : 'fuzzy')
                    : (clock.calendarMode === 'ancient' && pat.granularity === 'minute' ? 'part_of_day' : pat.granularity);
                return {
                    minutes: pat.minutes,
                    granularity: gran,
                    confidence: pat.confidence,
                    label: pat.label,
                    explicit: false
                };
            }
        }

        // 默认不因聊天楼层自动推进大段空白时间，仅视为当前瞬间/1分钟内
        return {
            minutes: 0,
            granularity: clock.calendarMode === 'fuzzy' ? 'fuzzy' : (clock.granularity || 'minute'),
            confidence: 0.45,
            label: '当下（未显著推进）',
            explicit: false
        };
    };

    // ---- 2. 解析时间跳跃请求 ----
    const parseClockHour = (text) => {
        const s = String(text || '');
        // 匹配：晚上八点 / 晚上8点 / 20:00 / 8点半 / 清晨六点 / 下午3点15
        const hhmm = s.match(/(?:到|至)?\s*([01]?\d|2[0-3])\s*[:：]\s*([0-5]\d)/);
        if (hhmm) {
            return { hour: Number(hhmm[1]), minute: Number(hhmm[2]), matched: hhmm[0].trim() };
        }
        const cnHour = s.match(/(凌晨|深夜|清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|夜间)?\s*(\d{1,2}|[零〇一二两三四五六七八九十]+)\s*点\s*(半|一刻|三刻|(\d{1,2}|[零〇一二两三四五六七八九十]+)\s*分?)?/);
        if (cnHour) {
            const period = cnHour[1] || '';
            let hour = parseNumericToken(cnHour[2]);
            if (!Number.isFinite(hour) || hour < 0 || hour > 24) return null;
            let minute = 0;
            const tail = cnHour[3] || '';
            if (tail === '半') minute = 30;
            else if (tail === '一刻') minute = 15;
            else if (tail === '三刻') minute = 45;
            else if (cnHour[4]) {
                const m = parseNumericToken(cnHour[4]);
                if (Number.isFinite(m) && m >= 0 && m < 60) minute = Math.trunc(m);
            }
            if ((period === '下午' || period === '傍晚' || period === '晚上' || period === '夜里' || period === '夜间') && hour < 12) {
                hour += 12;
            } else if (period === '中午' && hour >= 1 && hour <= 3) {
                hour += 12;
            } else if ((period === '凌晨' || period === '深夜') && hour === 12) {
                hour = 0;
            }
            hour = hour % 24;
            return { hour, minute, matched: cnHour[0].trim() };
        }
        return null;
    };

    const parseTimeSkipRequest = (spanText, currentClock) => {
        const raw = str(spanText, 400);
        const clock = normalizeClockSafe(currentClock);
        const baseMinutes = (clock.storyMinutes !== null && clock.storyMinutes !== undefined && Number.isFinite(Number(clock.storyMinutes))) ? Number(clock.storyMinutes) : null;

        const isAuthorForced = /【\s*时间跳跃\s*】|^\s*\[(?:作者|时间跳跃|skip)\]|直接跳到|强制跳|硬跳|跳过不中断/.test(raw);
        const isConditional = !isAuthorForced && /(直到|等到|直至|一直到|等有人|等她来|等他来|等消息|等通知|等电话)/.test(raw);
        const mode = isAuthorForced ? 'forced' : (isConditional ? 'conditional' : 'natural');
        const interruptible = mode !== 'forced';

        if (!raw) {
            return {
                mode,
                deltaMinutes: 0,
                targetMinutes: baseMinutes,
                label: '',
                interruptible,
                untilCondition: '',
                scale: 'minutes'
            };
        }

        // 条件等待：如「直到有人来找我」
        if (isConditional) {
            const condMatch = raw.match(/(?:直到|等到|直至|一直到)\s*(.+?)(?:[。！!；;]|$)/);
            const untilCondition = condMatch ? str(condMatch[1], 120) : str(raw, 120);
            // 若同时给了上限时长（例如「最多等三小时直到有人来」），使用该时长
            const explicitCap = extractExplicitDuration(raw);
            const maxDelta = explicitCap ? Math.min(explicitCap.minutes, MAX_SKIP_MINUTES) : CONDITIONAL_DEFAULT_CAP_MINUTES;
            return {
                mode: 'conditional',
                deltaMinutes: maxDelta,
                targetMinutes: baseMinutes !== null ? baseMinutes + maxDelta : null,
                label: str(raw, 80),
                interruptible: true,
                untilCondition,
                scale: inferScale(maxDelta)
            };
        }

        // 绝对/相对日期+时刻：如「睡到晚上八点」「跳到次日清晨」「等到 20:00」
        const isTomorrow = /次日|明天|翌日|第二天/.test(raw);
        const isTonightLate = /当天深夜|今夜|今天深夜|深夜|午夜|半夜/.test(raw);
        const isDawn = /清晨|拂晓|天亮|破晓|黎明|一早|早晨/.test(raw);
        const clockHour = parseClockHour(raw);

        if (clockHour && /到|至|醒|睡到|等到|跳到|[:：]/.test(raw)) {
            const dayStart = baseMinutes !== null ? Math.floor(baseMinutes / MINUTES_PER_DAY) * MINUTES_PER_DAY : 0;
            const currentMinuteOfDay = baseMinutes !== null ? (baseMinutes % MINUTES_PER_DAY) : 0;
            const wantedMinuteOfDay = clockHour.hour * 60 + clockHour.minute;
            let dayOffset = isTomorrow ? 1 : 0;
            if (baseMinutes !== null && dayOffset === 0 && wantedMinuteOfDay <= currentMinuteOfDay) {
                dayOffset = 1;
            }
            const targetMinutes = baseMinutes !== null
                ? dayStart + dayOffset * MINUTES_PER_DAY + wantedMinuteOfDay
                : null;
            const deltaMinutes = baseMinutes !== null
                ? Math.max(0, targetMinutes - baseMinutes)
                : Math.max(0, wantedMinuteOfDay);
            return {
                mode,
                deltaMinutes,
                targetMinutes,
                label: str(raw, 80),
                interruptible,
                untilCondition: '',
                scale: inferScale(deltaMinutes)
            };
        }

        // 语义时段 preset：当天深夜 / 次日清晨 / 几个小时后 / 三天后 / 一周后 / 两个月后
        const explicit = extractExplicitDuration(raw);
        if (explicit) {
            const deltaMinutes = explicit.minutes;
            return {
                mode,
                deltaMinutes,
                targetMinutes: baseMinutes !== null ? baseMinutes + deltaMinutes : null,
                label: str(raw, 80) || explicit.label,
                interruptible,
                untilCondition: '',
                scale: explicit.scale || inferScale(deltaMinutes)
            };
        }

        if (isTomorrow && isDawn) {
            let deltaMinutes = 480;
            let targetMinutes = null;
            if (baseMinutes !== null) {
                const dayStart = Math.floor(baseMinutes / MINUTES_PER_DAY) * MINUTES_PER_DAY;
                targetMinutes = dayStart + MINUTES_PER_DAY + 6 * 60; // 次日 06:00
                deltaMinutes = Math.max(60, targetMinutes - baseMinutes);
            }
            return {
                mode,
                deltaMinutes,
                targetMinutes,
                label: str(raw, 80) || '次日清晨',
                interruptible,
                untilCondition: '',
                scale: inferScale(deltaMinutes)
            };
        }

        if (isTonightLate) {
            let deltaMinutes = 240;
            let targetMinutes = null;
            if (baseMinutes !== null) {
                const dayStart = Math.floor(baseMinutes / MINUTES_PER_DAY) * MINUTES_PER_DAY;
                const candidate = dayStart + 23 * 60; // 23:00
                targetMinutes = candidate > baseMinutes ? candidate : dayStart + MINUTES_PER_DAY + 23 * 60;
                deltaMinutes = Math.max(30, targetMinutes - baseMinutes);
            }
            return {
                mode,
                deltaMinutes,
                targetMinutes,
                label: str(raw, 80) || '当天深夜',
                interruptible,
                untilCondition: '',
                scale: inferScale(deltaMinutes)
            };
        }

        if (isTomorrow) {
            let deltaMinutes = MINUTES_PER_DAY;
            let targetMinutes = null;
            if (baseMinutes !== null) {
                const dayStart = Math.floor(baseMinutes / MINUTES_PER_DAY) * MINUTES_PER_DAY;
                targetMinutes = dayStart + MINUTES_PER_DAY + 8 * 60;
                deltaMinutes = Math.max(60, targetMinutes - baseMinutes);
            }
            return {
                mode,
                deltaMinutes,
                targetMinutes,
                label: str(raw, 80) || '次日',
                interruptible,
                untilCondition: '',
                scale: inferScale(deltaMinutes)
            };
        }

        if (/午后|下午/.test(raw)) {
            let deltaMinutes = 180;
            let targetMinutes = null;
            if (baseMinutes !== null) {
                const dayStart = Math.floor(baseMinutes / MINUTES_PER_DAY) * MINUTES_PER_DAY;
                const candidate = dayStart + 14 * 60;
                targetMinutes = candidate > baseMinutes ? candidate : dayStart + MINUTES_PER_DAY + 14 * 60;
                deltaMinutes = Math.max(30, targetMinutes - baseMinutes);
            }
            return {
                mode,
                deltaMinutes,
                targetMinutes,
                label: str(raw, 80) || '下午',
                interruptible,
                untilCondition: '',
                scale: inferScale(deltaMinutes)
            };
        }

        if (/傍晚|黄昏/.test(raw)) {
            let deltaMinutes = 180;
            let targetMinutes = null;
            if (baseMinutes !== null) {
                const dayStart = Math.floor(baseMinutes / MINUTES_PER_DAY) * MINUTES_PER_DAY;
                const candidate = dayStart + 18 * 60;
                targetMinutes = candidate > baseMinutes ? candidate : dayStart + MINUTES_PER_DAY + 18 * 60;
                deltaMinutes = Math.max(30, targetMinutes - baseMinutes);
            }
            return {
                mode,
                deltaMinutes,
                targetMinutes,
                label: str(raw, 80) || '黄昏',
                interruptible,
                untilCondition: '',
                scale: inferScale(deltaMinutes)
            };
        }

        // 泛化回退：「几个小时后」「一段时间后」等
        if (/几个?小时|数小时|几钟头/.test(raw)) {
            const deltaMinutes = 180;
            return {
                mode,
                deltaMinutes,
                targetMinutes: baseMinutes !== null ? baseMinutes + deltaMinutes : null,
                label: str(raw, 80) || '几个小时后',
                interruptible,
                untilCondition: '',
                scale: 'hours'
            };
        }
        if (/几天|数日|过几天/.test(raw)) {
            const deltaMinutes = 3 * MINUTES_PER_DAY;
            return {
                mode,
                deltaMinutes,
                targetMinutes: baseMinutes !== null ? baseMinutes + deltaMinutes : null,
                label: str(raw, 80) || '几天后',
                interruptible,
                untilCondition: '',
                scale: 'days'
            };
        }
        if (/片刻|一会儿|稍后|过了一会/.test(raw)) {
            const deltaMinutes = 15;
            return {
                mode,
                deltaMinutes,
                targetMinutes: baseMinutes !== null ? baseMinutes + deltaMinutes : null,
                label: str(raw, 80) || '片刻后',
                interruptible,
                untilCondition: '',
                scale: 'minutes'
            };
        }

        // 无法精确解析的长文本描述：保守推进 120 分钟（2 小时），避免盲跳数天
        const fallbackDelta = 120;
        return {
            mode,
            deltaMinutes: fallbackDelta,
            targetMinutes: baseMinutes !== null ? baseMinutes + fallbackDelta : null,
            label: str(raw, 80),
            interruptible,
            untilCondition: '',
            scale: inferScale(fallbackDelta)
        };
    };

    // ---- 3. 格式化故事时间（尊重历法与精度）----
    const formatStoryTime = (clock) => {
        const c = normalizeClockSafe(clock);
        const dayNum = getDisplayDay(c);
        const partLabel = getPartLabel(c.partOfDay);
        const weekdayLabel = (c.weekday !== null && c.weekday >= 0 && c.weekday <= 6) ? WEEKDAY_LABELS[c.weekday] : '';

        // 模糊历法：绝不强行编造公历 HH:MM
        if (c.calendarMode === 'fuzzy' || c.granularity === 'fuzzy') {
            if (dayNum > 0 && partLabel) return `第${dayNum}天 · ${partLabel}`;
            if (c.label) return c.label;
            if (dayNum > 0) return `第${dayNum}天`;
            if (partLabel) return partLabel;
            return '时间未定';
        }

        // 古代历法：使用日序 + 时辰 / 时段，避免强行输出 14:07
        if (c.calendarMode === 'ancient') {
            const prefix = c.calendarName ? `${c.calendarName} · ` : '';
            const dayText = dayNum > 0 ? `第${dayNum}日` : (c.label || '某日');
            if (Number.isFinite(c.storyMinutes) && (c.granularity === 'minute' || c.granularity === 'hour' || c.granularity === 'part_of_day')) {
                const shichen = minutesToShichen(c.storyMinutes);
                return `${prefix}${dayText} · ${shichen}`;
            }
            if (partLabel) return `${prefix}${dayText} · ${partLabel}`;
            return c.label || `${prefix}${dayText}`;
        }

        // 自定义历法：优先保留 calendarName + dayIndex + 时段，不强行编造未定义的公历星期或分钟
        if (c.calendarMode === 'custom') {
            const prefix = c.calendarName ? `${c.calendarName} · ` : '';
            if (c.granularity === 'minute' && Number.isFinite(c.storyMinutes)) {
                return `${prefix}第${dayNum || 1}天 ${formatHHMM(c.storyMinutes)}`;
            }
            if (c.granularity === 'hour' && Number.isFinite(c.storyMinutes)) {
                const h = Math.floor((((c.storyMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY) / 60);
                return `${prefix}第${dayNum || 1}天 ${pad2(h)}:00`;
            }
            if (dayNum > 0 && partLabel) return `${prefix}第${dayNum}天 · ${partLabel}`;
            return c.label || `${prefix}第${dayNum || 1}天`;
        }

        // 现代历法
        if (c.granularity === 'minute' && Number.isFinite(c.storyMinutes)) {
            const dayPart = dayNum > 0 ? `第${dayNum}天` : '';
            const wk = weekdayLabel ? ` ${weekdayLabel}` : '';
            const time = formatHHMM(c.storyMinutes);
            return `${dayPart}${wk} ${time}`.trim();
        }
        if (c.granularity === 'hour' && Number.isFinite(c.storyMinutes)) {
            const h = Math.floor((((c.storyMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY) / 60);
            const dayPart = dayNum > 0 ? `第${dayNum}天` : '';
            const wk = weekdayLabel ? ` ${weekdayLabel}` : '';
            return `${dayPart}${wk} ${pad2(h)}:00`.trim();
        }
        if (c.granularity === 'part_of_day') {
            if (dayNum > 0 && partLabel) return `第${dayNum}天${weekdayLabel ? ` ${weekdayLabel}` : ''} · ${partLabel}`;
            return c.label || partLabel || (dayNum > 0 ? `第${dayNum}天` : '时间未定');
        }
        if (c.granularity === 'day') {
            if (dayNum > 0) return `第${dayNum}天${weekdayLabel ? ` ${weekdayLabel}` : ''}`;
            return c.label || '当日';
        }
        return c.label || '时间未定';
    };

    // ---- 4. 推进时钟（纯函数，不可倒流）----
    const advancePartOfDay = (currentPart, deltaMinutes) => {
        const idx = PART_ORDER.indexOf(currentPart);
        const startIdx = idx >= 0 ? idx : 1; // 默认从 morning 起步
        const stepCount = deltaMinutes >= MINUTES_PER_DAY
            ? Math.floor((deltaMinutes % MINUTES_PER_DAY) / 180)
            : (deltaMinutes >= 180 ? Math.max(1, Math.round(deltaMinutes / 180)) : (deltaMinutes >= 60 ? 1 : 0));
        return PART_ORDER[(startIdx + stepCount) % PART_ORDER.length];
    };

    const advanceClock = (clock, deltaMinutes, meta = {}) => {
        const base = normalizeClockSafe(clock);
        const rawDelta = Number(deltaMinutes);
        const safeDelta = Number.isFinite(rawDelta) ? Math.max(0, Math.trunc(rawDelta)) : 0; // 严禁倒流
        const m = meta && typeof meta === 'object' ? meta : {};

        const next = Object.assign({}, base);

        if (base.calendarMode === 'fuzzy' || !Number.isFinite(base.storyMinutes)) {
            // 保持模糊：模糊历法且粒度为 fuzzy 时，绝不硬套公历分钟（即使旧数据里残留 storyMinutes=0）
            if (base.calendarMode === 'fuzzy') {
                const keepFuzzyUnresolved = base.granularity === 'fuzzy' || base.storyMinutes === null;
                next.storyMinutes = keepFuzzyUnresolved ? null : base.storyMinutes + safeDelta;
                const dayDelta = Math.floor(safeDelta / MINUTES_PER_DAY);
                if (dayDelta > 0) {
                    next.dayIndex = Math.max(1, base.dayIndex || 1) + dayDelta;
                } else if (base.dayIndex === 0 && safeDelta > 0) {
                    next.dayIndex = 1;
                }
                if (safeDelta >= 60 || dayDelta > 0) {
                    next.partOfDay = advancePartOfDay(base.partOfDay || 'morning', safeDelta);
                }
                if (m.granularity) next.granularity = oneOf(m.granularity, FALLBACK_GRANULARITIES, base.granularity);
                if (m.label) next.label = str(m.label, 80);
                else next.label = formatStoryTime(next);
            } else {
                // 非模糊但尚无 storyMinutes（例如刚初始化的古代/自定义历法）
                const dayDelta = Math.floor(safeDelta / MINUTES_PER_DAY);
                next.dayIndex = Math.max(1, base.dayIndex || 1) + dayDelta;
                if (base.weekday !== null && dayDelta > 0) {
                    next.weekday = (base.weekday + dayDelta) % 7;
                }
                if (safeDelta >= 60 || dayDelta > 0) {
                    next.partOfDay = advancePartOfDay(base.partOfDay || 'morning', safeDelta);
                }
                if (m.label) next.label = str(m.label, 80);
                else next.label = formatStoryTime(next);
            }
        } else {
            const oldDay = Math.floor(base.storyMinutes / MINUTES_PER_DAY);
            const newMinutes = base.storyMinutes + safeDelta;
            const newDay = Math.floor(newMinutes / MINUTES_PER_DAY);
            const dayDiff = Math.max(0, newDay - oldDay);

            next.storyMinutes = newMinutes;
            if (base.dayIndex > 0) {
                next.dayIndex = base.dayIndex + dayDiff;
            } else {
                next.dayIndex = newDay + 1;
            }
            if (base.weekday !== null && dayDiff > 0) {
                next.weekday = (base.weekday + dayDiff) % 7;
            }
            next.partOfDay = minutesToPartOfDay(newMinutes);
            if (m.granularity) {
                next.granularity = oneOf(m.granularity, FALLBACK_GRANULARITIES, base.granularity);
            }
            if (m.label) next.label = str(m.label, 80);
            else next.label = formatStoryTime(next);
        }

        if (m.turn !== undefined && Number.isFinite(Number(m.turn))) {
            next.lastUpdatedTurn = Math.max(base.lastUpdatedTurn, Math.trunc(Number(m.turn)));
        }
        if (m.floor !== undefined && Number.isFinite(Number(m.floor))) {
            next.lastUpdatedFloor = Math.max(base.lastUpdatedFloor, Math.trunc(Number(m.floor)));
        }
        if (m.messageId !== undefined && m.messageId !== null && String(m.messageId).trim()) {
            next.lastMessageId = str(m.messageId, 80);
        }

        return next;
    };

    // ---- 5. 分层结算尺度 ----
    const selectSettlementScale = (deltaMinutes) => {
        const m = Math.max(0, Number(deltaMinutes) || 0);
        if (m < MINUTES_PER_HOUR) return 'fine';
        if (m < MINUTES_PER_DAY) return 'nodes';
        if (m < MINUTES_PER_MONTH) return 'daily';
        if (m < MINUTES_PER_YEAR) return 'phase';
        return 'era';
    };

    // ---- 6. 收集真实因果节点（去重排序，最多 12 个）----
    const ACTIVE_THREAD_STATUSES = new Set(['pending', 'in_progress', 'waiting']);

    const collectCheckpointMinutes = (ledger, startMinutes, endMinutes) => {
        const start = Number(startMinutes);
        const end = Number(endMinutes);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];

        const scoreByMinute = new Map();
        const addCandidate = (at, weight) => {
            if (!Number.isFinite(Number(at))) return;
            const t = Math.trunc(Number(at));
            if (t < start || t > end) return;
            const prev = scoreByMinute.get(t);
            if (prev === undefined || weight > prev) {
                scoreByMinute.set(t, weight);
            }
        };

        const threads = ledger && ledger.threads && typeof ledger.threads === 'object' ? Object.values(ledger.threads) : [];
        for (const thr of threads) {
            if (!thr || typeof thr !== 'object') continue;
            if (thr.status && !ACTIVE_THREAD_STATUSES.has(thr.status)) continue;
            const importance = clampInt(thr.importance, 1, 5, 3);
            addCandidate(thr.dueAt, importance + 0.5);
            addCandidate(thr.nextActionAt, importance);
        }

        const entities = ledger && ledger.entities && typeof ledger.entities === 'object' ? Object.values(ledger.entities) : [];
        for (const ent of entities) {
            if (!ent || typeof ent !== 'object') continue;
            const priority = clampInt(ent.priority, 1, 5, 3);
            addCandidate(ent.nextCheckAt, priority);
        }

        const entries = Array.from(scoreByMinute.entries()).map(([minute, score]) => ({ minute, score }));
        if (entries.length <= MAX_CHECKPOINTS) {
            return entries.map(e => e.minute).sort((a, b) => a - b);
        }

        // 超过 12 个时，优先保留高重要度节点，再按时间升序输出
        entries.sort((a, b) => (b.score - a.score) || (a.minute - b.minute));
        return entries.slice(0, MAX_CHECKPOINTS).map(e => e.minute).sort((a, b) => a - b);
    };

    // ---- 7. 规划并模拟时间跳跃 ----
    const getDueItemsAt = (ledger, minute) => {
        const dueThreads = [];
        const dueEntities = [];
        const threads = ledger && ledger.threads && typeof ledger.threads === 'object' ? Object.values(ledger.threads) : [];
        for (const thr of threads) {
            if (!thr || typeof thr !== 'object') continue;
            if (thr.status && !ACTIVE_THREAD_STATUSES.has(thr.status)) continue;
            if (thr.dueAt === minute || thr.nextActionAt === minute) dueThreads.push(thr);
        }
        const entities = ledger && ledger.entities && typeof ledger.entities === 'object' ? Object.values(ledger.entities) : [];
        for (const ent of entities) {
            if (!ent || typeof ent !== 'object') continue;
            if (ent.nextCheckAt === minute) dueEntities.push(ent);
        }
        return { dueThreads, dueEntities };
    };

    const isExternalPercept = (percept, ledger) => {
        if (!percept || typeof percept !== 'object') return false;
        const playerId = ledger?.player?.id || 'player';
        if (percept.sourceId && percept.sourceId !== playerId && percept.sourceId !== 'self' && percept.sourceId !== 'system') {
            return true;
        }
        if (percept.channel === 'social' || percept.channel === 'digital' || percept.channel === 'audio' || percept.channel === 'physical') {
            return percept.sourceId !== playerId && percept.sourceId !== 'self';
        }
        return false;
    };

    const isPerceivableItem = (p) => {
        if (!p || typeof p !== 'object') return false;
        if (p.perceivable === false) return false;
        if (p.stage === 'occurred' || p.stage === 'generated') return false;
        return true;
    };

    const isDigitalUnread = (p) => {
        if (!p || typeof p !== 'object') return false;
        return p.channel === 'digital' || /消息|未读|短信|来电|通知|邮件/.test(String(p.text || ''));
    };

    const buildTimeSkipTransitionPrompt = ({
        fromClock,
        toClock,
        spanText,
        traces = [],
        percepts = [],
        interrupted = false,
        wakeReason = ''
    } = {}) => {
        const fromLabel = fromClock ? formatStoryTime(fromClock) : '上一刻';
        const toLabel = toClock ? formatStoryTime(toClock) : '当前时刻';
        const traceLines = (Array.isArray(traces) ? traces : [])
            .map(t => str(typeof t === 'string' ? t : (t?.text || t?.summary || ''), 160))
            .filter(Boolean);
        const perceptLines = (Array.isArray(percepts) ? percepts : [])
            .map(p => str(typeof p === 'string' ? p : (p?.text || ''), 120))
            .filter(Boolean);

        const system = [
            '你负责故事的时间流转转场。输入是起止时间、跳过跨度以及期间真实发生的环境痕迹与动静。',
            '请写一段 80 到 160 字的高密度第三人称转场描写：',
            '一、只写天色与光线流转、空间与物件的真实变化、以及期间确实留下的痕迹（如凉掉的饭、未读消息、门缝纸条、未接来电、变化的气温与声响）。',
            '二、严禁替玩家决定任何动作、心理或台词；严禁编造未经给出的隐藏剧情或他人心理。',
            '三、若本次跳跃被外界动静中断，必须停在该动静刚落下的瞬间，保留悬而未决的现场张力，把反应权完整交给玩家。',
            '四、即便完整跳到目标时间，也要保留期间已发生事务的余波与待处理痕迹，不要把世界写成毫无变化的空白等待。',
            '五、文风禁令：避免「不是X而是Y」否定重述、排比点题、以及「仿佛/似乎」堆叠。',
            '直接输出纯文本段落，不要标题、不要说明。'
        ].join('\n');

        const userParts = [
            `【起始时间】${fromLabel}`,
            `【抵达时间】${toLabel}`,
            spanText ? `【跳跃意图】${str(spanText, 200)}` : '',
            interrupted ? `【中断原因】${str(wakeReason || '被外界可感知动静打断', 160)}` : '',
            traceLines.length ? `【期间痕迹】\n${traceLines.map(x => `- ${x}`).join('\n')}` : '【期间痕迹】无额外显著变化',
            perceptLines.length ? `【当下可感知动静】\n${perceptLines.map(x => `- ${x}`).join('\n')}` : ''
        ].filter(Boolean);

        return {
            system,
            user: userParts.join('\n\n')
        };
    };

    const planAndSimulateTimeSkip = async ({
        ledger,
        spanText = '',
        mode,
        runEngineStep,
        filterPercepts,
        callSummaryModel,
        signal
    } = {}) => {
        const workingLedger = deepClone(ledger && typeof ledger === 'object' ? ledger : { clock: makeEmptyClock(), entities: {}, threads: {}, percepts: [] });
        const fromClock = normalizeClockSafe(workingLedger.clock);
        const parsed = parseTimeSkipRequest(spanText, fromClock);
        const effectiveMode = oneOf(mode, FALLBACK_TIME_SKIP_MODES, parsed.mode);
        const deltaMinutes = Math.max(0, parsed.deltaMinutes);
        const scale = selectSettlementScale(deltaMinutes);

        const hasExactStart = Number.isFinite(fromClock.storyMinutes);
        const startMinutes = hasExactStart ? fromClock.storyMinutes : 0;
        const endMinutes = hasExactStart
            ? (parsed.targetMinutes !== null ? Math.max(startMinutes, parsed.targetMinutes) : startMinutes + deltaMinutes)
            : startMinutes + deltaMinutes;

        const checkpoints = collectCheckpointMinutes(workingLedger, startMinutes, endMinutes);
        const traces = [];
        const collectedPercepts = [];
        const settledThreads = [];
        const remainingCheckpoints = [];
        let unreadCount = 0;
        let interrupted = false;
        let stoppedAtMinutes = endMinutes;
        let wakeReason = '';
        let reason = '';
        let summary = '';

        const abortIfNeeded = () => {
            if (signal && signal.aborted) {
                const err = new Error('时间跳跃已取消');
                err.name = 'AbortError';
                throw err;
            }
        };

        const stepAtCheckpoint = async (cpMinute, prevMinute) => {
            abortIfNeeded();
            const stepDelta = Math.max(0, cpMinute - prevMinute);
            const stepClock = hasExactStart
                ? Object.assign({}, advanceClock(fromClock, cpMinute - startMinutes))
                : advanceClock(workingLedger.clock, stepDelta);
            const { dueThreads, dueEntities } = getDueItemsAt(workingLedger, cpMinute);

            let stepPercepts = [];
            let stepTraces = [];

            if (typeof runEngineStep === 'function') {
                const stepResult = await runEngineStep({
                    ledger: workingLedger,
                    atMinutes: cpMinute,
                    deltaMinutes: stepDelta,
                    clock: stepClock,
                    dueThreads,
                    dueEntities,
                    mode: effectiveMode,
                    scale,
                    signal
                });

                const rawEvents = Array.isArray(stepResult?.events)
                    ? stepResult.events
                    : (Array.isArray(stepResult?.worldEvents) ? stepResult.worldEvents : []);
                const rawPercepts = Array.isArray(stepResult?.percepts)
                    ? stepResult.percepts
                    : rawEvents.map(ev => ({
                        id: ev.id || '',
                        at: Number.isFinite(Number(ev.at)) ? Math.trunc(Number(ev.at)) : cpMinute,
                        channel: ev.channel || 'physical',
                        stage: ev.stage || 'arrived',
                        sourceId: ev.sourceId || '',
                        threadId: ev.threadId || '',
                        locationId: ev.locationId || '',
                        text: ev.perceptText || ev.text || '',
                        intensity: ev.intensity ?? 2,
                        canWake: ev.canWake === true,
                        spoilerFree: ev.spoilerFree !== false
                    })).filter(p => p.text);

                const rawTraces = Array.isArray(stepResult?.traces)
                    ? stepResult.traces
                    : rawEvents.map(ev => ({
                        at: Number.isFinite(Number(ev.at)) ? Math.trunc(Number(ev.at)) : cpMinute,
                        text: ev.traceText || ev.text || ev.perceptText || '',
                        threadId: ev.threadId || '',
                        sourceId: ev.sourceId || '',
                        channel: ev.channel || ''
                    })).filter(t => t.text);

                stepPercepts = rawPercepts;
                stepTraces = rawTraces;

                if (Array.isArray(stepResult?.closedThreads)) {
                    for (const ct of stepResult.closedThreads) {
                        const tid = typeof ct === 'string' ? ct : ct?.id;
                        if (tid && !settledThreads.includes(tid)) settledThreads.push(tid);
                        if (tid && workingLedger.threads && workingLedger.threads[tid]) {
                            workingLedger.threads[tid].status = (typeof ct === 'object' && ct?.status) ? ct.status : 'resolved';
                            if (typeof ct === 'object' && ct?.reason) workingLedger.threads[tid].resolvedReason = str(ct.reason, 120);
                        }
                    }
                }
            } else {
                // 无注入回调：纯 JS 收集到期事务与检查点，不编造事件
                for (const thr of dueThreads) {
                    stepTraces.push({
                        at: cpMinute,
                        text: thr.title || thr.goal || thr.id,
                        threadId: thr.id,
                        sourceId: thr.ownerId || '',
                        channel: 'trace'
                    });
                    if (thr.dueAt === cpMinute && !settledThreads.includes(thr.id)) {
                        settledThreads.push(thr.id);
                    }
                }
                for (const ent of dueEntities) {
                    stepTraces.push({
                        at: cpMinute,
                        text: `${ent.name || ent.id} 到达检查节点`,
                        threadId: '',
                        sourceId: ent.id,
                        channel: 'trace'
                    });
                }
            }

            if (typeof filterPercepts === 'function') {
                const filtered = await filterPercepts(stepPercepts, {
                    ledger: workingLedger,
                    atMinutes: cpMinute,
                    clock: stepClock,
                    mode: effectiveMode,
                    signal
                });
                stepPercepts = Array.isArray(filtered) ? filtered : [];
            }

            for (const tr of stepTraces) traces.push(tr);
            for (const thr of dueThreads) {
                if (thr.dueAt === cpMinute && !settledThreads.includes(thr.id)) {
                    settledThreads.push(thr.id);
                }
            }
            for (const p of stepPercepts) {
                collectedPercepts.push(p);
                if (isDigitalUnread(p)) unreadCount += 1;
            }

            // 更新工作账本中的时钟
            workingLedger.clock = stepClock;

            return { stepPercepts, stepTraces };
        };

        let lastMinute = startMinutes;
        for (let i = 0; i < checkpoints.length; i++) {
            const cp = checkpoints[i];
            const { stepPercepts } = await stepAtCheckpoint(cp, lastMinute);
            lastMinute = cp;

            if (effectiveMode === 'natural') {
                const waking = stepPercepts.find(p => p && p.canWake === true && isPerceivableItem(p));
                if (waking) {
                    interrupted = true;
                    stoppedAtMinutes = cp;
                    wakeReason = str(waking.text || '外界动静足以唤醒角色', 160);
                    reason = 'interrupted_by_percept';
                    for (let j = i + 1; j < checkpoints.length; j++) remainingCheckpoints.push(checkpoints[j]);
                    break;
                }
            } else if (effectiveMode === 'conditional') {
                const trigger = stepPercepts.find(p => isPerceivableItem(p) && isExternalPercept(p, workingLedger));
                if (trigger) {
                    interrupted = true;
                    stoppedAtMinutes = cp;
                    wakeReason = str(trigger.text || parsed.untilCondition || '条件已达成', 160);
                    reason = 'condition_met';
                    for (let j = i + 1; j < checkpoints.length; j++) remainingCheckpoints.push(checkpoints[j]);
                    break;
                }
            }
        }

        if (!interrupted) {
            stoppedAtMinutes = endMinutes;
            if (effectiveMode === 'conditional') {
                reason = 'no_event_reached_natural_node';
            } else if (effectiveMode === 'forced') {
                reason = 'forced_complete';
            } else {
                reason = 'completed';
            }
        }

        const actualDelta = Math.max(0, stoppedAtMinutes - startMinutes);
        const toClock = advanceClock(fromClock, actualDelta, {
            granularity: (fromClock.calendarMode === 'fuzzy' || fromClock.granularity === 'fuzzy') ? fromClock.granularity : undefined
        });

        const prompt = buildTimeSkipTransitionPrompt({
            fromClock,
            toClock,
            spanText: rawSpanFallback(spanText, parsed.label),
            traces,
            percepts: collectedPercepts,
            interrupted,
            wakeReason
        });

        if (typeof callSummaryModel === 'function') {
            abortIfNeeded();
            const res = await callSummaryModel({
                system: prompt.system,
                user: prompt.user,
                fromClock,
                toClock,
                traces,
                percepts: collectedPercepts,
                interrupted,
                wakeReason,
                mode: effectiveMode,
                scale,
                signal
            });
            summary = typeof res === 'string' ? res.trim() : str(res?.text || res?.content || '', 1200);
        }

        return {
            mode: effectiveMode,
            scale,
            request: parsed,
            fromClock,
            toClock,
            deltaMinutes: actualDelta,
            targetMinutes: hasExactStart ? endMinutes : null,
            stoppedAtMinutes: hasExactStart ? stoppedAtMinutes : null,
            interrupted,
            wakeReason,
            reason,
            checkpoints,
            remainingCheckpoints,
            traces,
            percepts: collectedPercepts,
            unreadCount,
            settledThreads,
            prompt,
            summary
        };
    };

    const rawSpanFallback = (spanText, fallbackLabel) => {
        const s = str(spanText, 200);
        return s || str(fallbackLabel, 200);
    };

    return Object.freeze({
        MINUTES_PER_HOUR,
        MINUTES_PER_DAY,
        MINUTES_PER_WEEK,
        MINUTES_PER_MONTH,
        MINUTES_PER_YEAR,
        MAX_CHECKPOINTS,
        CONDITIONAL_DEFAULT_CAP_MINUTES,
        estimateActionMinutes,
        parseTimeSkipRequest,
        formatStoryTime,
        advanceClock,
        selectSettlementScale,
        collectCheckpointMinutes,
        planAndSimulateTimeSkip,
        buildTimeSkipTransitionPrompt
    });
});
