// 记忆索引：把「一堆摘要」升级成「带实体、权重和关联的记忆网」。
//
// 起因：原来的召回只有余弦相似度，一条记忆只要句子不像就问不出来；
// 而角色扮演里真正决定连贯性的是「谁、在哪、许过什么、后来变了没有」。
// 这里在本地补三层信息，全部零 API 成本，不依赖模型额外输出：
//   1) 实体：世界书键名 + 角色名 + 引号里的专名，构成词表后做最长匹配；
//   2) 权重：不可逆事件、承诺、秘密、身份揭露这类内容给更高重要性；
//   3) 关联：相邻轮次（时间）、共享实体（实体）、因果提示词（因果）三类有向边。
// 召回时先用余弦过门槛，再用「实体覆盖 + 关键词 + 重要性 + 新近度」重排，
// 最后沿关联补一跳，把「同一批人/前后因果」的记忆一起带进上下文。
(function () {
    const ENTITY_LIMIT = 12;
    const LINK_ENTITY_MAX_PER_ENTITY = 4;
    const LINK_CAUSAL_LOOKAHEAD = 2;

    // 写进世界书的键大多是「词」或「正则」；正则不是实体，要排除。
    const isLexiconCandidate = (key) => {
        const value = String(key || '').trim();
        if (value.length < 2 || value.length > 24) return false;
        if (/[(){}[\]|.*+?^$\\]/.test(value)) return false;
        if (/^\d+$/.test(value)) return false;
        return true;
    };
    // 泛词会让几乎每条记忆都命中同一个实体，等于没有区分度。
    const GENERIC_ENTITIES = new Set([
        '世界', '系统', '用户', '角色', '剧情', '时间', '地点', '内容', '设定', '任务',
        '人物', '玩家', '故事', '状态', '选项', '格式', '规则', '注意', '重要', '当前'
    ]);

    const buildLexicon = (sources) => {
        const weights = new Map();
        const add = (name, weight) => {
            const value = String(name || '').trim();
            if (!value || GENERIC_ENTITIES.has(value) || !isLexiconCandidate(value)) return;
            const previous = weights.get(value) || 0;
            if (weight > previous) weights.set(value, weight);
        };
        // 角色名与主角名权重最高：它们几乎总是剧情锚点。
        (sources.characterNames || []).forEach(name => add(name, 3));
        // 世界书里被作者显式列为键的词，通常是这个设定里重要的人、地、物。
        (sources.worldInfoKeys || []).forEach(key => add(key, 2));
        // 已抽取过的实体回流，保证长档里同一批人不会因为换词表而漏掉。
        (sources.knownEntities || []).forEach(name => add(name, 2));
        return weights;
    };

    // 词表有几百个键，逐条 includes 在长档上是平方级开销（500 条记忆实测要 1.7 秒）。
    // 这里建一次 Aho-Corasick 自动机，之后每条摘要只扫一遍字符。
    const buildMatcher = (weights) => {
        const next = [new Map()];
        const fail = [0];
        const out = [[]];
        [...weights.entries()].forEach(([word, weight]) => {
            let node = 0;
            for (const char of word) {
                if (!next[node].has(char)) {
                    next.push(new Map());
                    fail.push(0);
                    out.push([]);
                    next[node].set(char, next.length - 1);
                }
                node = next[node].get(char);
            }
            out[node].push({ word, weight });
        });
        const queue = [];
        for (const child of next[0].values()) {
            fail[child] = 0;
            queue.push(child);
        }
        for (let head = 0; head < queue.length; head++) {
            const node = queue[head];
            for (const [char, child] of next[node]) {
                let back = fail[node];
                while (back && !next[back].has(char)) back = fail[back];
                const candidate = next[back].has(char) ? next[back].get(char) : 0;
                fail[child] = candidate === child ? 0 : candidate;
                if (fail[child]) out[child] = out[child].concat(out[fail[child]]);
                queue.push(child);
            }
        }
        return (text) => {
            const hits = new Map();
            let node = 0;
            for (const char of String(text || '')) {
                while (node && !next[node].has(char)) node = fail[node];
                node = next[node].has(char) ? next[node].get(char) : 0;
                if (!out[node].length) continue;
                out[node].forEach(({ word, weight }) => {
                    hits.set(word, (hits.get(word) || 0) + weight);
                });
            }
            return hits;
        };
    };

    const QUOTED_NAME = /[「『【《]([^「」『』【】《》\n]{2,10})[」』】》]/g;
    const normalizeEntity = (value) => String(value || '')
        .replace(/^[的地得了着过是在和与及、，。！？：:；;]+/g, '')
        .replace(/[的地得了着过是在和与及、，。！？：:；;]+$/g, '')
        .trim();

    const extractEntities = (text, lexicon, options = {}) => {
        const source = String(text || '');
        const limit = Math.max(1, Number(options.limit) || ENTITY_LIMIT);
        if (!source) return [];
        // lexicon 可以是权重表，也可以是 buildMatcher 产出的匹配器：
        // 自动机天然按模式整体命中，不会把「阿尔德男爵领」切成「阿尔德」。
        const hits = typeof lexicon === 'function'
            ? new Map(lexicon(source))
            : new Map(buildMatcher(lexicon)(source));
        // 词表外的专名：只认书名号/引号包起来的短语，误报比硬抽中文人名低得多。
        let match;
        QUOTED_NAME.lastIndex = 0;
        while ((match = QUOTED_NAME.exec(source)) !== null) {
            const name = normalizeEntity(match[1]);
            if (!name || GENERIC_ENTITIES.has(name) || !isLexiconCandidate(name)) continue;
            hits.set(name, (hits.get(name) || 0) + 1);
        }
        return [...hits.entries()]
            .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
            .slice(0, limit)
            .map(([name]) => name);
    };

    // 重要性：只做「这段文字里有没有不可逆/高代价的事」，避免模型主观打分。
    const IMPORTANCE_SIGNALS = [
        { weight: 2, pattern: /死亡|阵亡|战死|杀死|处死|灭族|叛变|背叛|政变|断腿|断臂|残废|重伤|流放|通缉/ },
        { weight: 2, pattern: /宣誓|立誓|契约|结盟|婚约|成婚|效忠|投诚|认主|继承|加冕/ },
        { weight: 1, pattern: /承诺|约定|答应|密信|秘密|身份|揭露|揭穿|暴露|伏击|刺杀|陷阱|偷|盗|毒/ },
        { weight: 1, pattern: /关系|好感|信任|戒备|敌意|立场|态度|情绪/ }
    ];
    const scoreImportance = (text, memory = {}) => {
        const source = String(text || '');
        let score = 2;
        IMPORTANCE_SIGNALS.forEach(signal => {
            if (signal.pattern.test(source)) score += signal.weight;
        });
        // 二次压缩把 5 轮并成 1 条，信息密度天然更高，排位时略微靠前。
        if (memory.secondaryCompressed === true) score += 1;
        return Math.max(1, Math.min(5, score));
    };

    const CAUSAL_CUE = /导致|于是|因此|所以|结果|为此|随后|紧接着|从而|这才/;
    const buildLinks = (memories, isLinkable = () => true) => {
        const ordered = [...memories]
            .filter(memory => memory && memory.id)
            .sort((a, b) => (Number(a.turnStart || a.turn) || 0) - (Number(b.turnStart || b.turn) || 0));
        const byEntity = new Map();
        const links = new Map();
        // 同一条记忆可能同时有时间和实体两种关系，只保留最强的一条，避免召回块里重复。
        const priority = { entity: 0, causal: 1, temporal: 2 };
        const push = (fromId, link) => {
            if (!links.has(fromId)) links.set(fromId, []);
            const bucket = links.get(fromId);
            const existing = bucket.find(item => item.id === link.id);
            if (existing) {
                if (priority[link.type] < priority[existing.type]) Object.assign(existing, link);
                return;
            }
            bucket.push(link);
        };
        ordered.forEach((memory, index) => {
            const entities = (memory.entities || []).filter(isLinkable);
            entities.forEach(entity => {
                if (!byEntity.has(entity)) byEntity.set(entity, []);
                byEntity.get(entity).push(memory);
            });
            // 时间边：前后相邻的轮次，读剧情时最常用。
            if (index > 0) push(memory.id, { type: 'temporal', id: ordered[index - 1].id, label: `第 ${ordered[index - 1].turn} 轮` });
            if (index + 1 < ordered.length) push(memory.id, { type: 'temporal', id: ordered[index + 1].id, label: `第 ${ordered[index + 1].turn} 轮` });
            // 因果边：这段里出现因果词，就指向后面一到两条共享实体的记忆。
            if (CAUSAL_CUE.test(String(memory.summary || ''))) {
                const currentEntities = new Set(entities);
                for (let offset = 1; offset <= LINK_CAUSAL_LOOKAHEAD && index + offset < ordered.length; offset++) {
                    const nextMemory = ordered[index + offset];
                    const sharedEntity = (nextMemory.entities || []).find(entity => currentEntities.has(entity));
                    // 只有后续记忆与当前记忆共享实体，才把因果词连成事件边；
                    // 否则「因此」只说明本条内部有因果，不能指向任意下一条剧情。
                    if (!sharedEntity) continue;
                    push(memory.id, { type: 'causal', id: nextMemory.id, label: sharedEntity });
                }
            }
        });
        // 实体边：同一实体只连最近的前后几条，避免大人物变成全连通枢纽。
        // list 是按轮次顺序推入的，所以直接取前后偏移即可，不必为每个节点再排一次序
        // （那个写法在 500 条记忆上会退化成秒级）。
        byEntity.forEach((list, entity) => {
            for (let index = 0; index < list.length; index++) {
                const memory = list[index];
                let added = 0;
                for (let offset = 1; offset < list.length && added < LINK_ENTITY_MAX_PER_ENTITY; offset++) {
                    for (const neighbor of [list[index - offset], list[index + offset]]) {
                        if (!neighbor || added >= LINK_ENTITY_MAX_PER_ENTITY) continue;
                        push(memory.id, { type: 'entity', id: neighbor.id, label: entity });
                        added += 1;
                    }
                }
            }
        });
        return links;
    };

    const buildIndex = (memories, options = {}) => {
        const list = Array.isArray(memories) ? memories.filter(memory => memory && memory.id) : [];
        const lexicon = buildLexicon({
            characterNames: options.characterNames || [],
            worldInfoKeys: options.worldInfoKeys || [],
            knownEntities: options.knownEntities || []
        });
        const matcher = buildMatcher(lexicon);
        const byId = new Map();
        const enriched = list.map(memory => {
            const cached = (memory.entities || []).length
                ? memory.entities
                : extractEntities(memory.summary, matcher);
            const importance = Number(memory.importance)
                || scoreImportance(`${memory.summary || ''}${memory.sourceUserText || ''}`, memory);
            const next = { ...memory, entities: cached, importance };
            byId.set(next.id, next);
            return next;
        });
        // 出现在太多记忆里的实体没有区分度（「领地」「小时」这类），
        // 拿它建边会把整张图连成一团，所以按文档频率砍掉过泛的。
        const entityDf = new Map();
        enriched.forEach(memory => {
            new Set(memory.entities || []).forEach(entity => {
                entityDf.set(entity, (entityDf.get(entity) || 0) + 1);
            });
        });
        // 25% 是个折中：既保留「江野/莉娅娜」这类贯穿全档的主线锚点，
        // 又能砍掉「领地/小时」这种几乎每楼都出现的泛词。
        const linkableMax = Math.max(2, Math.ceil(enriched.length * 0.25));
        const links = buildLinks(enriched, entity => (entityDf.get(entity) || 0) <= linkableMax);
        return { memories: enriched, byId, links, lexicon, matcher, entityDf };
    };

    const intersectCount = (left, right) => {
        if (!left.length || !right.length) return 0;
        const set = new Set(right);
        return left.reduce((count, item) => count + (set.has(item) ? 1 : 0), 0);
    };
    const termOverlap = (query, memory) => {
        const text = String(memory.summary || '');
        const terms = String(query || '').split(/[\s,，、;；|｜/\\]+/u)
            .map(term => term.trim()).filter(term => term.length >= 2).slice(0, 12);
        if (!terms.length) return 0;
        return terms.reduce((count, term) => count + (text.includes(term) ? 1 : 0), 0) / terms.length;
    };

    // 余弦是「像不像」，这里补的是「该不该想得起来」。
    const scoreRecall = ({ cos, memory, index, queryEntities, queryText, totalTurns, recency = () => 0.5 }) => {
        // 罕见实体更能定位剧情：「莉娅娜」比「领地」有用得多。
        const memoriesCount = Math.max(1, Number(index?.memories?.length) || 1);
        const weightOf = (entity) => {
            const df = Number(index?.entityDf?.get(entity)) || 1;
            return Math.log(1 + memoriesCount / df);
        };
        let entityCoverage = 0;
        if (queryEntities.length) {
            let hit = 0;
            let total = 0;
            queryEntities.forEach(entity => {
                const weight = weightOf(entity);
                total += weight;
                if ((memory.entities || []).includes(entity)) hit += weight;
            });
            entityCoverage = total > 0 ? hit / total : 0;
        } else {
            // 查询里没抽到实体时，退回纯共享实体数量，避免这一项恒为 0。
            entityCoverage = intersectCount(queryEntities, memory.entities || []) / Math.max(1, queryEntities.length);
        }
        const keyword = termOverlap(queryText, memory);
        const importance = Math.max(0, Math.min(1, ((Number(memory.importance) || 3) - 1) / 4));
        const fresh = Math.max(0, Math.min(1, Number(recency(memory.turn, totalTurns)) || 0));
        return cos * 0.55 + entityCoverage * 0.22 + keyword * 0.10 + importance * 0.08 + fresh * 0.05;
    };

    // 一跳扩展：向量选中的记忆往往缺「同一批人的前情」，沿实体/因果边补最相关的一条。
    const expandWithNeighbors = (selected, index, options = {}) => {
        const limit = Math.max(1, Number(options.limit) || 10);
        let extraLimit = Math.max(0, Number(options.extraLimit) || 3);
        const picked = new Map((selected || []).map(item => [item.id, item]));
        if (picked.size >= limit || extraLimit === 0) return [...picked.values()];
        const expands = [];
        for (const item of selected || []) {
            const links = index.links.get(item.id) || [];
            for (const link of links) {
                if (picked.has(link.id)) continue;
                const neighbor = index.byId.get(link.id);
                if (!neighbor) continue;
                const reason = link.type === 'entity' ? `同实体：${link.label}`
                    : link.type === 'causal' ? `因果衔接：${link.label}`
                        : `前后轮次：${link.label}`;
                expands.push({ memory: neighbor, reason, priority: link.type === 'entity' ? 0 : link.type === 'causal' ? 1 : 2 });
            }
        }
        expands.sort((a, b) => a.priority - b.priority);
        for (const entry of expands) {
            if (picked.size >= limit || extraLimit <= 0) break;
            if (picked.has(entry.memory.id)) continue;
            picked.set(entry.memory.id, { ...entry.memory, recallReason: entry.reason, expanded: true });
            extraLimit -= 1;
        }
        return [...picked.values()];
    };

    window.RPHubMemoryIndex = Object.freeze({
        buildIndex,
        expandWithNeighbors,
        extractEntities,
        scoreImportance,
        scoreRecall
    });
})();
