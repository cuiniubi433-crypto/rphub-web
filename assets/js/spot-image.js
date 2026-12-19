// 指定位置生图：在 AI 回复的某一段正文后面插一张按需生成的图。
// 与 app.js 里的 openSpotImageModal / submitSpotImageGen 等价，但拆成纯数据模块：
// 段落切分、选区匹配、提示词拼装、插入位置都不碰 DOM，生图调用由宿主注入。
(function () {
    const PROMPT_LIMIT = 1800;
    const TAG_LIMIT = 300;
    const DEFAULT_APPEARANCE_HINT = '';
    const IMAGE_SIZE_ALIASES = Object.freeze({
        '竖图': '1024x1536',
        '横图': '1536x1024',
        '方图': '1024x1024'
    });

    const text = value => (value === undefined || value === null ? '' : String(value));
    const asArray = value => (Array.isArray(value) ? value : []);

    // 图片标记：image###标签###，以及旧版 <image> / <next_response> 块，都不算正文段落。
    const IMAGE_TAG_RE = /image###[\s\S]*?###/gi;
    const RAW_IMAGE_BLOCK_RE = /<image\b[^>]*>[\s\S]*?<\/image>/gi;
    const NEXT_RESPONSE_BLOCK_RE = /<next_response\b[^>]*>[\s\S]*?<\/next_response>/gi;

    // 展示用纯文本：去掉生图标记与 markdown 标记，方便在弹窗里读。
    const cleanLine = value => text(value)
        .replace(IMAGE_TAG_RE, ' ')
        .replace(RAW_IMAGE_BLOCK_RE, ' ')
        .replace(NEXT_RESPONSE_BLOCK_RE, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[*_`~>#]+/g, '')
        .replace(/^\s*(?:[-+]|\d+[.)])\s+/, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    // 只用于匹配的归一化：去掉空白、标点与排版符号，统一小写。
    const normalizeMatchText = value => text(value)
        .replace(/[*_`~>#\s「」『』“”"'‘’()（）【】\[\]{}<>《》〈〉,，.。;；:：!！?？、|\\/-]+/g, '')
        .toLowerCase();

    const isSeparator = value => /^[\s|:+=\-_*~]*$/.test(value);

    // 按行切段：非空行一段，保留原始 start / end 偏移（end 不含换行）。
    const extractParagraphs = (content) => {
        const raw = text(content);
        const paragraphs = [];
        const lineRe = /[^\r\n]+/g;
        let match;
        while ((match = lineRe.exec(raw)) !== null) {
            const rawLine = match[0];
            const start = match.index;
            const end = start + rawLine.length;
            const cleanText = cleanLine(rawLine);
            if (!cleanText || isSeparator(cleanText)) continue;
            paragraphs.push({ cleanText, start, end });
        }
        return paragraphs;
    };

    // 选区 → 段落：包含匹配（段落含选区，或选区含段落），忽略空白与大小写。
    // 多个候选取重叠最长的那段；完全没命中返回 -1。
    const matchParagraphForSelection = (paragraphs, selectedText) => {
        const list = asArray(paragraphs);
        if (!list.length) return -1;
        const selection = normalizeMatchText(selectedText);
        if (!selection) return -1;

        let bestIndex = -1;
        let bestScore = 0;
        list.forEach((paragraph, index) => {
            const normalized = normalizeMatchText(paragraph?.cleanText);
            if (!normalized) return;
            const forward = normalized.includes(selection) ? selection.length : 0;
            const backward = selection.includes(normalized) ? normalized.length : 0;
            const score = Math.max(forward, backward);
            if (!score) return;
            // 同分时取靠后的段落：指定生图通常发生在正文末尾。
            if (score >= bestScore) {
                bestScore = score;
                bestIndex = index;
            }
        });
        return bestIndex;
    };

    const create = (options = {}) => {
        const { getImageConfig, generateImage, getAppearanceHint } = options || {};
        const vue = (typeof window !== 'undefined' && window.Vue) || (typeof Vue !== 'undefined' ? Vue : null);

        const initialState = () => ({
            open: false,
            msgIndex: -1,
            paragraphs: [],
            targetParagraphIdx: -1,
            tags: '',
            focusNote: '',
            busy: false,
            error: '',
            resultUrl: '',
            resultPrompt: '',
            selectedText: '',
            content: ''
        });
        // 没有 Vue 时退化成普通对象，模块照常可加载、可用。
        const state = vue && typeof vue.reactive === 'function' ? vue.reactive(initialState()) : initialState();
        // 关闭或改开另一条消息后，旧请求可能仍在上游执行；其迟到结果不得回写新弹窗。
        let generationEpoch = 0;

        const safeCall = (fn, ...args) => {
            if (typeof fn !== 'function') return undefined;
            try { return fn(...args); }
            catch (_) { return undefined; }
        };

        const configNow = () => {
            const config = safeCall(getImageConfig) || {};
            const size = text(config.size).trim();
            return {
                apiUrl: text(config.apiUrl).trim(),
                apiKey: text(config.apiKey).trim(),
                model: text(config.model).trim(),
                size: Object.prototype.hasOwnProperty.call(IMAGE_SIZE_ALIASES, size) ? IMAGE_SIZE_ALIASES[size] : size,
                negativePrompt: text(config.negativePrompt).trim(),
                playerName: text(config.playerName ?? config.userName).trim(),
                extra: (config.extra && typeof config.extra === 'object')
                    ? config.extra
                    : ((config.advanced && typeof config.advanced === 'object') ? config.advanced : null)
            };
        };

        const targetParagraph = () => {
            const list = asArray(state.paragraphs);
            const index = Number(state.targetParagraphIdx);
            if (!Number.isInteger(index) || index < 0 || index >= list.length) return null;
            return list[index];
        };

        // 玩家用户名不能进提示词：只在标签 / 额外要求 / 出镜提示这些「附加文本」里剔除，
        // 正文段落按原样保留（那是小说内容，改名会破坏画面描述）。
        const scrubName = (value, name) => {
            let out = text(value);
            if (name && name.length >= 2) out = out.split(name).join(' ');
            return out.replace(/\s{2,}/g, ' ').trim();
        };

        const appearanceHint = () => {
            const hint = text(safeCall(getAppearanceHint) || DEFAULT_APPEARANCE_HINT).trim();
            return hint;
        };

        const buildPrompt = () => {
            const config = configNow();
            const chosen = targetParagraph();
            const body = chosen ? text(chosen.cleanText).trim() : '';
            const tags = scrubName(state.tags, config.playerName).slice(0, TAG_LIMIT);
            const note = scrubName(state.focusNote, config.playerName);
            const hint = scrubName(appearanceHint(), config.playerName);

            const metaParts = [
                tags ? `【画面要素】${tags}` : '',
                note ? `【额外要求】${note}` : '',
                hint ? `【出镜方式】${hint}` : ''
            ].filter(Boolean);
            // 附加信息最多占一半预算，保证画面主体（目标段落）始终有位置。
            let meta = metaParts.join('\n');
            const metaLimit = Math.floor(PROMPT_LIMIT / 2);
            if (meta.length > metaLimit) meta = meta.slice(0, metaLimit);

            const head = body ? '【画面段落】' : '';
            const bodyBudget = Math.max(0, PROMPT_LIMIT - meta.length - head.length - (body && meta ? 1 : 0));
            const bodyText = body.slice(0, bodyBudget);
            const prompt = [head ? head + bodyText : '', meta].filter(Boolean).join('\n');
            return prompt.slice(0, PROMPT_LIMIT);
        };

        // 正文变化后（宿主异步拿到消息内容）可以重新切段并保留当前目标段落尽量不变。
        const updateContent = (content) => {
            const previous = Number(state.targetParagraphIdx);
            const paragraphs = extractParagraphs(content);
            state.content = text(content);
            state.paragraphs = paragraphs;
            state.targetParagraphIdx = paragraphs.length
                ? Math.max(0, Math.min(paragraphs.length - 1, Number.isInteger(previous) ? previous : paragraphs.length - 1))
                : -1;
            return paragraphs;
        };

        // 打开弹窗并初始化：有选区就打到对应段落，否则落到最后一段（正文末尾）。
        // options 支持 { selectedText, content }；也可以直接把消息对象当第一个参数传进来。
        const open = (msgIndex, openOptions = {}) => {
            generationEpoch += 1;
            const asMessage = Boolean(msgIndex) && typeof msgIndex === 'object';
            const index = asMessage ? Number(openOptions.msgIndex ?? msgIndex.index ?? -1) : Number(msgIndex);
            const content = text(openOptions.content ?? (asMessage ? msgIndex.content : ''));
            const selectedText = text(openOptions.selectedText).trim();

            state.msgIndex = Number.isInteger(index) ? index : -1;
            state.selectedText = selectedText;
            state.tags = '';
            state.focusNote = '';
            state.busy = false;
            state.error = '';
            state.resultUrl = '';
            state.resultPrompt = '';
            state.content = content;

            const paragraphs = extractParagraphs(content);
            state.paragraphs = paragraphs;
            if (!paragraphs.length) {
                state.targetParagraphIdx = -1;
                state.error = '这条消息没有可插入图片的正文段落';
            } else if (selectedText) {
                const matched = matchParagraphForSelection(paragraphs, selectedText);
                state.targetParagraphIdx = matched >= 0 ? matched : paragraphs.length - 1;
            } else {
                state.targetParagraphIdx = paragraphs.length - 1;
            }
            state.open = true;
            return state;
        };

        const close = () => {
            generationEpoch += 1;
            state.open = false;
            state.busy = false;
            state.error = '';
            return state;
        };

        const resolveGenerate = () => {
            if (typeof generateImage === 'function') return generateImage;
            const api = typeof window !== 'undefined' ? window.RPHubCustomImageApi : null;
            if (api && typeof api.generateImage === 'function') return api.generateImage;
            return null;
        };

        // 成品 URL 与实际请求 prompt 成对保存；失败保留上一对，不能用后来编辑的标签描述旧图。
        const run = async () => {
            if (state.busy) return '';
            const config = configNow();
            const chosen = targetParagraph();
            const tags = text(state.tags).trim();
            if (!chosen && !tags) {
                state.error = '请先选择要生图的段落，或填写英文标签';
                return '';
            }
            if (!config.apiUrl || !config.apiKey || !config.model) {
                state.error = '请先在「设置 → 生图设置」填写接口地址、密钥和模型';
                return '';
            }
            const prompt = buildPrompt();
            if (!prompt) {
                state.error = '生图提示词为空，请检查目标段落或标签';
                return '';
            }
            const generate = resolveGenerate();
            if (!generate) {
                state.error = '当前没有可用的生图接口';
                return '';
            }

            const epoch = ++generationEpoch;
            const isCurrent = () => epoch === generationEpoch;
            state.busy = true;
            state.error = '';
            try {
                const url = await generate({
                    apiUrl: config.apiUrl,
                    apiKey: config.apiKey,
                    model: config.model,
                    prompt,
                    negativePrompt: config.negativePrompt,
                    size: config.size,
                    extra: config.extra ?? config.advanced
                });
                if (!isCurrent()) return '';
                const result = text(url).trim();
                if (!result) throw new Error('生图接口没有返回可用的图片地址');
                state.resultUrl = result;
                state.resultPrompt = prompt;
                return result;
            } catch (error) {
                if (!isCurrent()) return '';
                // 只写错误，不动 resultUrl/resultPrompt：上一次成功成品及其说明保持绑定。
                state.error = text(error?.message || '生图失败').slice(0, 240);
                return '';
            } finally {
                if (isCurrent()) state.busy = false;
            }
        };

        const buildImageToken = (chosen) => {
            const tags = text(state.tags).trim();
            const fallback = chosen ? text(chosen.cleanText).trim() : '';
            const body = text(tags || fallback || 'illustration')
                .replace(/###/g, ' ')
                .replace(/[\r\n]+/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, TAG_LIMIT);
            return `image###${body}###`;
        };

        // 把图片标记插到目标段落之后（索引越界时插到末尾），返回新的 content。
        // 宿主可传 { token } 插入已保存成品标记；省略时沿用 image### 的旧行为。
        // 不改动其它段落文本，只在插入点前后整理空行；不直接修改传入的 message。
        const applyToMessage = (message, applyOptions = {}) => {
            const content = text(message?.content ?? message);
            const paragraphs = extractParagraphs(content);
            const index = Number(state.targetParagraphIdx);
            const chosen = Number.isInteger(index) && index >= 0 && index < paragraphs.length ? paragraphs[index] : null;
            const insertAt = chosen ? chosen.end : content.length;
            let token;
            if (applyOptions != null && Object.prototype.hasOwnProperty.call(applyOptions, 'token')) {
                if (typeof applyOptions.token !== 'string' || !applyOptions.token.trim()) {
                    throw new TypeError('图片标记必须是非空字符串');
                }
                token = applyOptions.token.trim();
            } else {
                token = buildImageToken(chosen);
            }
            const before = content.slice(0, insertAt).replace(/\n+$/, '');
            const after = content.slice(insertAt).replace(/^\n+/, '');
            if (!before) return after ? `${token}\n\n${after}` : token;
            return `${before}\n\n${token}${after ? `\n\n${after}` : ''}`;
        };

        return {
            state,
            extractParagraphs,
            matchParagraphForSelection,
            open,
            close,
            updateContent,
            buildPrompt,
            run,
            applyToMessage
        };
    };

    window.RPHubSpotImage = Object.freeze({ create, PROMPT_LIMIT });
})();
