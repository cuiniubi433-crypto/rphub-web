// 生图增强独立模块：高级参数 / 多套画师串 / 生图 API 线路。
// 只读写宿主通过 create({ getSettings, saveSettings, storage }) 传进来的 settings，
// 不碰会话、不碰聊天记录，也不直接调用生图接口（仍由 app.js 的 RPHubCustomImageApi 负责）。
// 没有 Vue 时自动降级为普通对象，加载与调用都不抛错。
(function () {
    'use strict';

    // 落盘键名：与现有 imageGenKey 一样是本地明文，不做加密、不做掩码。
    const STORAGE_KEY = 'rphub_image_advanced';
    const SNAPSHOT_VERSION = 1;

    // 单条线路 / 画师串的长度上限（超长直接截断，不报错）
    const MAX_NAME_LEN = 40;
    const MAX_ARTISTS_LEN = 4000;
    const MAX_ID_LEN = 80;
    const MAX_URL_LEN = 500;
    const MAX_KEY_LEN = 500;
    const MAX_MODEL_LEN = 120;

    // 高级参数默认值与合法区间
    const STEPS_DEFAULT = 28;
    const STEPS_MIN = 10;
    const STEPS_MAX = 50;
    const SCALE_DEFAULT = 6;
    const SCALE_MIN = 1;
    const SCALE_MAX = 20;
    const DEFAULT_SAMPLER = 'k_dpmpp_2m_sde';
    const DEFAULT_NOISE_SCHEDULE = 'karras';
    const DEFAULT_APPEARANCE = 'natural';
    const DEFAULT_MAX_PEOPLE = 'unlimited';

    // 宿主直接拿来渲染的提示文案：steps > 28 时由宿主决定何时显示。
    const STEPS_WARN_TEXT = '部分接口免费档上限 28 步，超过可能额外扣费';

    // 采样器：7 项，中文标注适用场景，默认 k_dpmpp_2m_sde。
    const samplerOptions = Object.freeze([
        Object.freeze({ value: 'k_dpmpp_2m_sde', label: 'DPM++ 2M SDE（默认 · 质感细腻稳妥）' }),
        Object.freeze({ value: 'k_euler_ancestral', label: 'Euler Ancestral（新版推荐 · 光影自然不易崩手）' }),
        Object.freeze({ value: 'k_dpmpp_2s_ancestral', label: 'DPM++ 2S Ancestral（二次元精细立绘）' }),
        Object.freeze({ value: 'k_dpmpp_sde', label: 'DPM++ SDE（标准 SDE · 立体层次强）' }),
        Object.freeze({ value: 'k_dpmpp_2m', label: 'DPM++ 2M（画面干净利落）' }),
        Object.freeze({ value: 'k_euler', label: 'Euler（清爽出图快）' }),
        Object.freeze({ value: 'k_dpm_2_ancestral', label: 'DPM 2 Ancestral（柔和氛围感）' })
    ]);

    // 噪声调度：4 项，默认 karras。
    const noiseScheduleOptions = Object.freeze([
        Object.freeze({ value: 'karras', label: 'karras（推荐）' }),
        Object.freeze({ value: 'exponential', label: 'exponential（平滑过渡）' }),
        Object.freeze({ value: 'polyexponential', label: 'polyexponential（细腻细节）' }),
        Object.freeze({ value: 'native', label: 'native（模型原生）' })
    ]);

    // 主角出镜方式，默认 natural。
    const appearanceOptions = Object.freeze([
        Object.freeze({ value: 'natural', label: '自然出镜（推荐，避免无头构图）' }),
        Object.freeze({ value: 'anonymous', label: '遮脸/背影代入（不露正脸）' }),
        Object.freeze({ value: 'pov', label: '第一视角（主角不入画）' })
    ]);

    // 人数上限，默认不限。
    const maxPeopleOptions = Object.freeze([
        Object.freeze({ value: 'unlimited', label: '不限（随剧情自动）' }),
        Object.freeze({ value: '1', label: '最多 1 人（单人聚焦）' }),
        Object.freeze({ value: '2', label: '最多 2 人（双人互动）' })
    ]);

    const samplerValues = new Set(samplerOptions.map(option => option.value));
    const noiseScheduleValues = new Set(noiseScheduleOptions.map(option => option.value));
    const appearanceValues = new Set(appearanceOptions.map(option => option.value));
    const maxPeopleValues = new Set(maxPeopleOptions.map(option => option.value));

    // 出镜方式对应的提示词补充片段：直接用英文 tag，避免中文混进绘图提示词。
    const APPEARANCE_SUFFIX = Object.freeze({
        natural: 'complete figure composition, full body, complete head and neck, no headless, no cropped head',
        anonymous: 'from behind or profile view, face covered, complete body proportions, no headless, no cropped head',
        pov: 'pov, first-person view, pov hands, no headless body, no disembodied torso'
    });

    // 人数上限对应的提示词补充片段；不限时不补任何内容。
    const MAX_PEOPLE_SUFFIX = Object.freeze({
        '1': 'solo, single character only, no 2girls, no 2boys, no multiple girls, no crowd',
        '2': 'at most two characters, no 3girls, no crowd, no background people',
        unlimited: ''
    });

    // —— 基础工具：全部对脏数据容错，绝不抛错 ——

    const getVue = () => {
        try {
            if (typeof window !== 'undefined' && window && window.Vue) return window.Vue;
        } catch (_) { /* 无 window 环境 */ }
        try {
            if (typeof Vue !== 'undefined' && Vue) return Vue; // eslint-disable-line no-undef
        } catch (_) { /* 未定义 Vue */ }
        return null;
    };

    const vue = getVue();

    // 有 Vue 用真 computed；没有 Vue 用一个带 getter 的普通对象，读取时即时计算。
    const computedRef = (getter, setter) => {
        if (vue && typeof vue.computed === 'function') {
            try {
                return setter ? vue.computed({ get: getter, set: setter }) : vue.computed(getter);
            } catch (_) {
                if (setter) {
                    const inner = vue.computed(getter);
                    const wrapper = {};
                    Object.defineProperty(wrapper, 'value', {
                        get: () => inner.value,
                        set: value => setter(value),
                        enumerable: true,
                        configurable: true
                    });
                    return wrapper;
                }
            }
        }
        const holder = {};
        Object.defineProperty(holder, 'value', {
            get: getter,
            set: setter || (() => {}),
            enumerable: true,
            configurable: true
        });
        return holder;
    };

    // 任意值 → 干净字符串（数字可转、字符串数组可拼、其它一律空），并按 limit 截断。
    const asText = (value, limit) => {
        let text = '';
        if (typeof value === 'string') text = value;
        else if (typeof value === 'number' && Number.isFinite(value)) text = String(value);
        else if (typeof value === 'boolean') text = '';
        else if (Array.isArray(value)) {
            text = value
                .filter(item => typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item)))
                .join(', ');
        }
        text = text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
        return limit ? text.slice(0, limit) : text;
    };

    // 任意值 → 有限数字；空串 / 非数字文本 / 布尔 / 对象一律 null。
    const asNumber = (value) => {
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        if (typeof value === 'string' && value.trim() !== '') {
            const parsed = Number(value.trim());
            return Number.isFinite(parsed) ? parsed : null;
        }
        return null;
    };

    const clampInt = (value, min, max, fallback) => {
        const parsed = asNumber(value);
        if (parsed === null) return fallback;
        return Math.min(max, Math.max(min, Math.round(parsed)));
    };

    const clampFloat = (value, min, max, fallback) => {
        const parsed = asNumber(value);
        if (parsed === null) return fallback;
        return Math.min(max, Math.max(min, Math.round(parsed * 10) / 10));
    };

    const pickEnum = (value, allowed, fallback) => {
        const text = asText(value);
        return allowed.has(text) ? text : fallback;
    };

    const clampSteps = value => clampInt(value, STEPS_MIN, STEPS_MAX, STEPS_DEFAULT);
    const clampScale = value => clampFloat(value, SCALE_MIN, SCALE_MAX, SCALE_DEFAULT);

    // 生成不冲突的短 id（同一设备上再加点随机尾巴，避免多端同步后撞车）。
    const nextId = (prefix, taken) => {
        const used = new Set((Array.isArray(taken) ? taken : []).map(item => String(item)));
        let n = used.size + 1;
        for (let guard = 0; guard < 10000; guard += 1) {
            const suffix = Math.random().toString(36).slice(2, 6);
            const id = `${prefix}_${n}_${suffix}`;
            if (!used.has(id)) return id;
            n += 1;
        }
        return `${prefix}_${Date.now().toString(36)}`;
    };

    // —— 脏数据归一化：null / 非数组 / 非对象条目 / 重复 id 全部吃掉 ——

    const normalizeSavedImageArtistPresets = (list) => {
        if (!Array.isArray(list)) return [];
        const out = [];
        const seen = new Set();
        list.forEach((item, index) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) return;
            const name = asText(item.name, MAX_NAME_LEN);
            const artists = asText(item.artists, MAX_ARTISTS_LEN);
            if (!name && !artists) return;
            let id = asText(item.id, MAX_ID_LEN);
            if (!id) id = `art_${index + 1}`;
            if (seen.has(id)) {
                let cursor = index + 1;
                let candidate = `${id}_${cursor}`;
                while (seen.has(candidate) && cursor < 10000) {
                    cursor += 1;
                    candidate = `${id}_${cursor}`;
                }
                id = candidate;
            }
            seen.add(id);
            out.push({ id, name: name || `画师串 ${out.length + 1}`, artists });
        });
        return out;
    };

    // 生图线路：apiUrl 兼容旧字段 baseUrl，其它字段一律收敛成字符串。
    const normalizeImageApiProfiles = (list) => {
        if (!Array.isArray(list)) return [];
        const out = [];
        const seen = new Set();
        list.forEach((item, index) => {
            if (!item || typeof item !== 'object' || Array.isArray(item)) return;
            const name = asText(item.name, MAX_NAME_LEN);
            const apiUrl = asText(item.apiUrl || item.baseUrl, MAX_URL_LEN).replace(/\/+$/, '');
            const apiKey = asText(item.apiKey, MAX_KEY_LEN);
            const model = asText(item.model, MAX_MODEL_LEN);
            if (!name && !apiUrl && !apiKey && !model) return;
            let id = asText(item.id, MAX_ID_LEN);
            if (!id) id = `img_${index + 1}`;
            if (seen.has(id)) {
                let cursor = index + 1;
                let candidate = `${id}_${cursor}`;
                while (seen.has(candidate) && cursor < 10000) {
                    cursor += 1;
                    candidate = `${id}_${cursor}`;
                }
                id = candidate;
            }
            seen.add(id);
            out.push({ id, name: name || `线路 ${out.length + 1}`, apiUrl, apiKey, model });
        });
        return out;
    };

    // 从存档里捞出可用的字段；任何形状不认识就返回 null。
    const parseSnapshot = (raw) => {
        let value = raw;
        if (typeof value === 'string') {
            try { value = JSON.parse(value); } catch (_) { return null; }
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
        return {
            advanced: value.advanced && typeof value.advanced === 'object' && !Array.isArray(value.advanced)
                ? value.advanced
                : null,
            artistPresets: value.artistPresets !== undefined ? value.artistPresets : value.savedImageArtistPresets,
            activeArtistPresetId: value.activeArtistPresetId !== undefined ? value.activeArtistPresetId : value.activeImageArtistPresetId,
            imageProfiles: value.imageProfiles !== undefined ? value.imageProfiles : value.imageApiProfiles,
            activeImageProfileId: value.activeImageProfileId !== undefined ? value.activeImageProfileId : value.activeImageApiProfileId
        };
    };

    const create = ({ getSettings, saveSettings, storage } = {}) => {
        // 宿主可能没传全；这里全部兜成安全函数，保证模块单独也能跑。
        const readSettings = () => {
            try {
                const value = typeof getSettings === 'function' ? getSettings() : null;
                return value && typeof value === 'object' ? value : {};
            } catch (_) {
                return {};
            }
        };

        // 需要写入时用：settings 不存在就返回 null，调用方直接跳过。
        const ensureSettings = () => {
            try {
                const value = typeof getSettings === 'function' ? getSettings() : null;
                return value && typeof value === 'object' ? value : null;
            } catch (_) {
                return null;
            }
        };

        const notifySaved = () => {
            try { if (typeof saveSettings === 'function') saveSettings(); } catch (_) { /* 宿主保存失败不影响内存状态 */ }
        };

        // —— 基础读取 ——

        const buildAdvancedParams = () => {
            const settings = readSettings();
            return {
                steps: clampSteps(settings.imageSteps),
                scale: clampScale(settings.imageScale),
                sampler: pickEnum(settings.imageSampler, samplerValues, DEFAULT_SAMPLER),
                noiseSchedule: pickEnum(settings.imageNoiseSchedule, noiseScheduleValues, DEFAULT_NOISE_SCHEDULE),
                appearance: pickEnum(settings.imageUserAppearance, appearanceValues, DEFAULT_APPEARANCE),
                maxPeople: pickEnum(settings.imageMaxPeople, maxPeopleValues, DEFAULT_MAX_PEOPLE)
            };
        };

        const normalizeAdvancedParams = () => {
            const settings = ensureSettings();
            if (settings) {
                settings.imageSteps = clampSteps(settings.imageSteps);
                settings.imageScale = clampScale(settings.imageScale);
                settings.imageSampler = pickEnum(settings.imageSampler, samplerValues, DEFAULT_SAMPLER);
                settings.imageNoiseSchedule = pickEnum(settings.imageNoiseSchedule, noiseScheduleValues, DEFAULT_NOISE_SCHEDULE);
                settings.imageUserAppearance = pickEnum(settings.imageUserAppearance, appearanceValues, DEFAULT_APPEARANCE);
                settings.imageMaxPeople = pickEnum(settings.imageMaxPeople, maxPeopleValues, DEFAULT_MAX_PEOPLE);

                // 顺手把两组数组和选中 id 也整理干净，避免脏数据一路带进 UI。
                settings.savedImageArtistPresets = normalizeSavedImageArtistPresets(settings.savedImageArtistPresets);
                const activeArtistId = asText(settings.activeImageArtistPresetId, MAX_ID_LEN);
                settings.activeImageArtistPresetId = activeArtistId
                    && settings.savedImageArtistPresets.some(preset => preset.id === activeArtistId)
                    ? activeArtistId
                    : '';

                settings.imageApiProfiles = normalizeImageApiProfiles(settings.imageApiProfiles);
                const activeProfileId = asText(settings.activeImageApiProfileId, MAX_ID_LEN);
                settings.activeImageApiProfileId = activeProfileId
                    && settings.imageApiProfiles.some(profile => profile.id === activeProfileId)
                    ? activeProfileId
                    : '';
            }
            return buildAdvancedParams();
        };

        // 提示词补充片段：出镜方式必出、人数上限按需拼接；不写任何用户名占位。
        const buildPromptSuffix = () => {
            const params = buildAdvancedParams();
            const parts = [];
            const appearance = APPEARANCE_SUFFIX[params.appearance];
            if (appearance) parts.push(appearance);
            const people = MAX_PEOPLE_SUFFIX[params.maxPeople];
            if (people) parts.push(people);
            return parts.join(', ');
        };

        // —— 多套画师串 ——

        const artistPresets = computedRef(() => normalizeSavedImageArtistPresets(readSettings().savedImageArtistPresets));

        const activeArtistPreset = computedRef(() => {
            const settings = readSettings();
            const id = asText(settings.activeImageArtistPresetId, MAX_ID_LEN);
            if (!id) return null;
            return artistPresets.value.find(preset => preset.id === id) || null;
        });

        const artistListForWrite = (settings) => {
            const list = normalizeSavedImageArtistPresets(settings.savedImageArtistPresets);
            settings.savedImageArtistPresets = list;
            // 宿主可能还没建过这些字段，这里补成空串，模板读 .length / .trim() 不会拿到 undefined。
            if (typeof settings.activeImageArtistPresetId !== 'string') settings.activeImageArtistPresetId = '';
            if (typeof settings.customImageArtists !== 'string') settings.customImageArtists = '';
            return list;
        };

        const applyArtistPreset = (settings, preset) => {
            settings.activeImageArtistPresetId = preset.id;
            settings.customImageArtists = preset.artists;
            settings.imageStyle = 'custom';
        };

        // 只新增并返回条目；是否立即生效由宿主决定（需要就再调 selectArtistPreset）。
        const addArtistPreset = (input) => {
            const settings = ensureSettings();
            if (!settings) return null;
            const data = input && typeof input === 'object' ? input : {};
            const name = asText(data.name, MAX_NAME_LEN);
            if (!name) throw new TypeError('画师串方案需要名称（最多 40 字）');
            const artists = asText(data.artists, MAX_ARTISTS_LEN);
            const list = artistListForWrite(settings);
            const preset = { id: nextId('art', list.map(item => item.id)), name, artists };
            list.push(preset);
            notifySaved();
            return preset;
        };

        const updateArtistPreset = (id, input) => {
            const settings = ensureSettings();
            if (!settings) return null;
            const key = asText(id, MAX_ID_LEN);
            if (!key) return null;
            const data = input && typeof input === 'object' ? input : {};
            const list = artistListForWrite(settings);
            const preset = list.find(item => item.id === key);
            if (!preset) return null;
            if (Object.prototype.hasOwnProperty.call(data, 'name')) {
                const name = asText(data.name, MAX_NAME_LEN);
                if (name) preset.name = name; // 名称不允许被清空
            }
            if (Object.prototype.hasOwnProperty.call(data, 'artists')) {
                preset.artists = asText(data.artists, MAX_ARTISTS_LEN);
            }
            // 改的正好是当前方案时，同步到正在使用的画师串，避免「显示 A 实际用 B」。
            if (asText(settings.activeImageArtistPresetId, MAX_ID_LEN) === preset.id) {
                settings.customImageArtists = preset.artists;
                settings.imageStyle = 'custom';
            }
            notifySaved();
            return preset;
        };

        // 删除：删的是当前方案时自动落到第一个剩余方案；
        // 一个都不剩就只清空选中 id，customImageArtists 原样保留（用户手写的内容不丢）。
        const deleteArtistPreset = (id) => {
            const settings = ensureSettings();
            if (!settings) return false;
            const key = asText(id, MAX_ID_LEN);
            if (!key) return false;
            const list = artistListForWrite(settings);
            const index = list.findIndex(item => item.id === key);
            if (index < 0) return false;
            const removed = list[index];
            list.splice(index, 1);
            if (asText(settings.activeImageArtistPresetId, MAX_ID_LEN) === key) {
                const next = list[0] || null;
                settings.activeImageArtistPresetId = next ? next.id : '';
                if (next) applyArtistPreset(settings, next);
            }
            notifySaved();
            return removed;
        };

        // 应用：写回 customImageArtists 并把 imageStyle 切成 custom。
        const selectArtistPreset = (id) => {
            const settings = ensureSettings();
            if (!settings) return false;
            const key = asText(id, MAX_ID_LEN);
            if (!key) return false;
            const list = artistListForWrite(settings);
            const preset = list.find(item => item.id === key);
            if (!preset) return false;
            applyArtistPreset(settings, preset);
            notifySaved();
            return true;
        };

        // —— 生图 API 线路 ——

        const imageProfiles = computedRef(() => normalizeImageApiProfiles(readSettings().imageApiProfiles));

        // 可读可写：宿主既能读当前线路 id，也能直接赋值（只改 settings，不落盘）。
        const activeImageProfileId = computedRef(
            () => asText(readSettings().activeImageApiProfileId, MAX_ID_LEN),
            (value) => {
                const settings = ensureSettings();
                if (settings) settings.activeImageApiProfileId = asText(value, MAX_ID_LEN);
            }
        );

        const profileListForWrite = (settings) => {
            const list = normalizeImageApiProfiles(settings.imageApiProfiles);
            settings.imageApiProfiles = list;
            if (typeof settings.activeImageApiProfileId !== 'string') settings.activeImageApiProfileId = '';
            return list;
        };

        const addImageProfile = (input) => {
            const settings = ensureSettings();
            if (!settings) return null;
            const data = input && typeof input === 'object' ? input : {};
            const name = asText(data.name, MAX_NAME_LEN);
            if (!name) throw new TypeError('生图线路需要名称（最多 40 字）');
            const list = profileListForWrite(settings);
            const profile = {
                id: nextId('img', list.map(item => item.id)),
                name,
                apiUrl: asText(data.apiUrl !== undefined ? data.apiUrl : data.baseUrl, MAX_URL_LEN).replace(/\/+$/, ''),
                apiKey: asText(data.apiKey, MAX_KEY_LEN),
                model: asText(data.model, MAX_MODEL_LEN)
            };
            list.push(profile);
            // 还没有选中线路时顺手设为当前，省得宿主再补一次调用。
            if (!asText(settings.activeImageApiProfileId, MAX_ID_LEN)) {
                settings.activeImageApiProfileId = profile.id;
            }
            notifySaved();
            return profile;
        };

        const applyImageProfile = (id) => {
            const settings = ensureSettings();
            if (!settings) return false;
            const key = asText(id, MAX_ID_LEN);
            if (!key) return false;
            const list = profileListForWrite(settings);
            const profile = list.find(item => item.id === key);
            if (!profile) return false;
            settings.imageGenApiUrl = profile.apiUrl;
            settings.imageGenKey = profile.apiKey;
            settings.imageModel = profile.model;
            settings.activeImageApiProfileId = profile.id;
            notifySaved();
            return true;
        };

        const updateImageProfile = (id, input) => {
            const settings = ensureSettings();
            if (!settings) return null;
            const key = asText(id, MAX_ID_LEN);
            if (!key) return null;
            const data = input && typeof input === 'object' ? input : {};
            const list = profileListForWrite(settings);
            const profile = list.find(item => item.id === key);
            if (!profile) return null;
            if (Object.prototype.hasOwnProperty.call(data, 'name')) {
                const name = asText(data.name, MAX_NAME_LEN);
                if (name) profile.name = name; // 名称不允许被清空
            }
            if (Object.prototype.hasOwnProperty.call(data, 'apiUrl') || Object.prototype.hasOwnProperty.call(data, 'baseUrl')) {
                const raw = data.apiUrl !== undefined ? data.apiUrl : data.baseUrl;
                profile.apiUrl = asText(raw, MAX_URL_LEN).replace(/\/+$/, '');
            }
            if (Object.prototype.hasOwnProperty.call(data, 'apiKey')) profile.apiKey = asText(data.apiKey, MAX_KEY_LEN);
            if (Object.prototype.hasOwnProperty.call(data, 'model')) profile.model = asText(data.model, MAX_MODEL_LEN);
            // 改的是当前线路时同步到正在生效的三个字段。
            if (asText(settings.activeImageApiProfileId, MAX_ID_LEN) === profile.id) {
                settings.imageGenApiUrl = profile.apiUrl;
                settings.imageGenKey = profile.apiKey;
                settings.imageModel = profile.model;
            }
            notifySaved();
            return profile;
        };

        // 删除：删的是当前线路时只清空选中 id，不动 settings 里正在用的地址和密钥
        // （画师串的回落规则是「切到第一个剩余」，线路这边偏保守，避免把能用的配置删没）。
        const deleteImageProfile = (id) => {
            const settings = ensureSettings();
            if (!settings) return false;
            const key = asText(id, MAX_ID_LEN);
            if (!key) return false;
            const list = profileListForWrite(settings);
            const index = list.findIndex(item => item.id === key);
            if (index < 0) return false;
            const removed = list[index];
            list.splice(index, 1);
            if (asText(settings.activeImageApiProfileId, MAX_ID_LEN) === key) {
                settings.activeImageApiProfileId = '';
            }
            notifySaved();
            return removed;
        };

        // 把当前 settings 里的地址 / 密钥 / 模型抓成一条线路，并设为当前。
        const captureCurrentAsProfile = (name) => {
            const settings = ensureSettings();
            if (!settings) return null;
            const list = profileListForWrite(settings);
            const profile = {
                id: nextId('img', list.map(item => item.id)),
                name: asText(name, MAX_NAME_LEN) || `线路 ${list.length + 1}`,
                apiUrl: asText(settings.imageGenApiUrl, MAX_URL_LEN).replace(/\/+$/, ''),
                apiKey: asText(settings.imageGenKey, MAX_KEY_LEN),
                model: asText(settings.imageModel, MAX_MODEL_LEN)
            };
            list.push(profile);
            settings.activeImageApiProfileId = profile.id;
            notifySaved();
            return profile;
        };

        // —— 持久化 ——

        const resolveStorage = () => {
            if (storage && typeof storage.getStoredValue === 'function' && typeof storage.setStoredValue === 'function') {
                return storage;
            }
            try {
                const host = typeof window !== 'undefined' ? window && window.RPHubStorage : null;
                if (host && typeof host.getStoredValue === 'function' && typeof host.setStoredValue === 'function') return host;
            } catch (_) { /* 无 window */ }
            return null;
        };

        const resolveLocalStorage = () => {
            try {
                const host = typeof window !== 'undefined' ? window : null;
                const ls = host && host.localStorage;
                if (ls && typeof ls.getItem === 'function' && typeof ls.setItem === 'function') return ls;
            } catch (_) { /* 隐私模式下访问会抛错 */ }
            return null;
        };

        // 存档内容：高级参数 + 两组列表 + 选中 id。
        // 注意：imageProfiles 里的 apiKey 是本地明文，和现有 settings.imageGenKey 一致，
        // 不做掩码也不额外加密；这里只写本地库，不对外导出、不打进 DOM。
        const buildSnapshot = () => {
            const settings = readSettings();
            return {
                version: SNAPSHOT_VERSION,
                savedAt: Date.now(),
                advanced: buildAdvancedParams(),
                artistPresets: normalizeSavedImageArtistPresets(settings.savedImageArtistPresets),
                activeArtistPresetId: asText(settings.activeImageArtistPresetId, MAX_ID_LEN),
                imageProfiles: normalizeImageApiProfiles(settings.imageApiProfiles),
                activeImageProfileId: asText(settings.activeImageApiProfileId, MAX_ID_LEN)
            };
        };

        const save = async () => {
            try {
                const snapshot = buildSnapshot();
                const store = resolveStorage();
                if (store) {
                    await store.setStoredValue(STORAGE_KEY, snapshot);
                    return true;
                }
                const ls = resolveLocalStorage();
                if (!ls) return false;
                ls.setItem(STORAGE_KEY, JSON.stringify(snapshot));
                return true;
            } catch (_) {
                return false;
            }
        };

        const readSnapshot = async () => {
            try {
                const store = resolveStorage();
                if (store) return parseSnapshot(await store.getStoredValue(STORAGE_KEY));
                const ls = resolveLocalStorage();
                if (!ls) return null;
                return parseSnapshot(ls.getItem(STORAGE_KEY));
            } catch (_) {
                return null;
            }
        };

        // 读回：无论有没有存档，都先把当前 settings 修正到合法值；有存档再覆盖。
        const load = async () => {
            const snapshot = await readSnapshot();
            const settings = ensureSettings();
            normalizeAdvancedParams();
            if (!settings || !snapshot) return false;
            if (snapshot.advanced) {
                settings.imageSteps = clampSteps(snapshot.advanced.steps);
                settings.imageScale = clampScale(snapshot.advanced.scale);
                settings.imageSampler = pickEnum(snapshot.advanced.sampler, samplerValues, DEFAULT_SAMPLER);
                settings.imageNoiseSchedule = pickEnum(snapshot.advanced.noiseSchedule, noiseScheduleValues, DEFAULT_NOISE_SCHEDULE);
                settings.imageUserAppearance = pickEnum(snapshot.advanced.appearance, appearanceValues, DEFAULT_APPEARANCE);
                settings.imageMaxPeople = pickEnum(snapshot.advanced.maxPeople, maxPeopleValues, DEFAULT_MAX_PEOPLE);
            }
            settings.savedImageArtistPresets = normalizeSavedImageArtistPresets(snapshot.artistPresets);
            const activeArtistId = asText(snapshot.activeArtistPresetId, MAX_ID_LEN);
            settings.activeImageArtistPresetId = activeArtistId
                && settings.savedImageArtistPresets.some(preset => preset.id === activeArtistId)
                ? activeArtistId
                : '';
            settings.imageApiProfiles = normalizeImageApiProfiles(snapshot.imageProfiles);
            const activeProfileId = asText(snapshot.activeImageProfileId, MAX_ID_LEN);
            settings.activeImageApiProfileId = activeProfileId
                && settings.imageApiProfiles.some(profile => profile.id === activeProfileId)
                ? activeProfileId
                : '';
            notifySaved();
            return true;
        };

        return {
            // —— 高级参数 ——
            samplerOptions,
            noiseScheduleOptions,
            appearanceOptions,
            maxPeopleOptions,
            STEPS_WARN_TEXT,
            normalizeAdvancedParams,
            buildAdvancedParams,
            buildPromptSuffix,

            // —— 多套画师串 ——
            artistPresets,
            activeArtistPreset,
            addArtistPreset,
            updateArtistPreset,
            deleteArtistPreset,
            selectArtistPreset,

            // —— 生图 API 线路 ——
            imageProfiles,
            activeImageProfileId,
            addImageProfile,
            updateImageProfile,
            deleteImageProfile,
            applyImageProfile,
            captureCurrentAsProfile,

            // —— 归一化工具（宿主改完设置后可直接调用兜底）——
            normalizeArtistPresets: normalizeSavedImageArtistPresets,
            normalizeSavedImageArtistPresets,
            normalizeImageProfiles: normalizeImageApiProfiles,
            normalizeImageApiProfiles,

            // —— 持久化 ——
            load,
            save
        };
    };

    window.RPHubImageAdvanced = {
        create,
        STEPS_WARN_TEXT,
        STORAGE_KEY,
        MAX_NAME_LEN,
        MAX_ARTISTS_LEN,
        STEPS_MIN,
        STEPS_MAX,
        SCALE_MIN,
        SCALE_MAX,
        DEFAULT_ADVANCED: Object.freeze({
            steps: STEPS_DEFAULT,
            scale: SCALE_DEFAULT,
            sampler: DEFAULT_SAMPLER,
            noiseSchedule: DEFAULT_NOISE_SCHEDULE,
            appearance: DEFAULT_APPEARANCE,
            maxPeople: DEFAULT_MAX_PEOPLE
        }),
        samplerOptions,
        noiseScheduleOptions,
        appearanceOptions,
        maxPeopleOptions,
        normalizeArtistPresets: normalizeSavedImageArtistPresets,
        normalizeSavedImageArtistPresets,
        normalizeImageProfiles: normalizeImageApiProfiles,
        normalizeImageApiProfiles
    };
})();
