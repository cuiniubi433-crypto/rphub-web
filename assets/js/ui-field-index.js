// UI 字段语义索引：给「主模型选择性注入」提供向量召回。
//
// 起因：仪表盘模板有 289 个字段，每轮只有十来个跟当前剧情有关。
// 关键词匹配能覆盖「民心/金币」这类精确词，但用户说「粮仓见底」时，
// 字段名可能是 foodPercent / food_days_left，字面对不上就选不中。
//
// 设计要点：
// 1) 只嵌「字段路径 + 该字段在 schema 里的说明」，不嵌当前值。
//    值每轮都变，嵌值等于每轮重算；字段语义是静态的，算一次就长期有效。
// 2) 不自己存向量：统一走 requestMemoryEmbeddings 的持久缓存（RPHubEmbeddingCache），
//    同一段文本 + 同一模型只付一次钱。
// 3) 只做排序建议，不做决定：调用方仍以关键词和近期改动为主，向量只补「字面不同但语义相关」的那部分。
(function () {
    const MAX_DOCS_PER_TEMPLATE = 420;
    const SCHEMA_SNIPPET_CHARS = 120;
    const SNAPSHOT_KEY = /^snapshot\d+$/i;

    const fnv1a = (text) => {
        let hash = 0x811c9dc5;
        const source = String(text || '');
        for (let i = 0; i < source.length; i += 1) {
            hash ^= source.charCodeAt(i);
            hash = Math.imul(hash, 0x01000193) >>> 0;
        }
        return hash.toString(36);
    };

    const isHiddenPath = (path) => {
        const top = String(path || '').split('.')[0];
        return SNAPSHOT_KEY.test(top) || top === 'snapshotManifest' || top === 'snapshotCursor';
    };

    const schemaTextOf = (template) => {
        const schema = template?.variableSchema;
        if (!schema) return '';
        return typeof schema === 'string' ? schema : JSON.stringify(schema);
    };

    // 从 schema 里抠出提到该字段的那几行，作为语义补充。
    // 找不到就只留字段名——仍然比没有强，至少向量能学到「金币/金钱」的邻近关系。
    const snippetFor = (schemaText, path) => {
        if (!schemaText) return '';
        const fieldName = String(path || '').split('.')[0];
        if (!fieldName) return '';
        const lines = schemaText.split('\n');
        const hits = [];
        for (const line of lines) {
            if (!line.includes(fieldName)) continue;
            hits.push(line.trim());
            if (hits.join(' ').length >= SCHEMA_SNIPPET_CHARS) break;
        }
        return hits.join(' ').slice(0, SCHEMA_SNIPPET_CHARS);
    };

    const buildFieldDocs = (templates) => {
        const docs = [];
        (Array.isArray(templates) ? templates : []).forEach(template => {
            if (!template || !template.id) return;
            const state = template.variableState && typeof template.variableState === 'object'
                ? template.variableState
                : {};
            const schemaText = schemaTextOf(template);
            const templateName = String(template.name || 'UI模板');
            let count = 0;
            for (const path of Object.keys(state)) {
                if (isHiddenPath(path)) continue;
                if (count >= MAX_DOCS_PER_TEMPLATE) break;
                count += 1;
                const snippet = snippetFor(schemaText, path);
                docs.push({
                    key: `${template.id}|${path}`,
                    templateId: template.id,
                    path,
                    text: `${templateName}｜${path}${snippet ? `｜${snippet}` : ''}`
                });
            }
        });
        return docs;
    };

    const cosine = (left, right) => {
        if (!Array.isArray(left) || !Array.isArray(right) || !left.length || left.length !== right.length) return -1;
        let dot = 0;
        let leftNorm = 0;
        let rightNorm = 0;
        for (let i = 0; i < left.length; i += 1) {
            const a = Number(left[i]) || 0;
            const b = Number(right[i]) || 0;
            dot += a * b;
            leftNorm += a * a;
            rightNorm += b * b;
        }
        if (!leftNorm || !rightNorm) return -1;
        return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
    };

    // 返回 Map<templateId, Map<path, score>>，按分数降序、每个模板最多 limitPerTemplate 个。
    const rank = ({ docs, vectors, queryVector, limitPerTemplate = 30 }) => {
        const result = new Map();
        if (!Array.isArray(docs) || !Array.isArray(vectors) || !Array.isArray(queryVector) || !queryVector.length) return result;
        const scored = [];
        docs.forEach((doc, index) => {
            const vector = vectors[index];
            if (!vector || !vector.length) return;
            const score = cosine(queryVector, vector);
            if (!Number.isFinite(score) || score <= 0) return;
            scored.push({ templateId: doc.templateId, path: doc.path, score });
        });
        scored.sort((a, b) => b.score - a.score);
        for (const item of scored) {
            if (!result.has(item.templateId)) result.set(item.templateId, new Map());
            const bucket = result.get(item.templateId);
            if (bucket.has(item.path)) continue;
            if (bucket.size >= limitPerTemplate) continue;
            bucket.set(item.path, item.score);
        }
        return result;
    };

    window.RPHubUiFieldIndex = Object.freeze({
        buildFieldDocs,
        cosine,
        fnv1a,
        rank
    });
})();
