/* Original Novel Studio — 4-Layer Long-Term Memory & Optional Vector Retrieval Engine */
(function (root) {
    'use strict';

    const CFG_KEY = 'myrp_novel_memory_cfg_v1';
    const DB_NAME = 'MyRPNovelVectorsV1';
    const STORE = 'vectors';
    let dbPromise = null;

    function defaultConfig() {
        return {
            vectorEnabled: false,
            embeddingModel: '',
            embeddingApiUrl: '',
            embeddingApiKey: '',
            topK: 3
        };
    }

    function loadConfig() {
        try {
            const raw = localStorage.getItem(CFG_KEY);
            if (!raw) return defaultConfig();
            const parsed = JSON.parse(raw);
            return {
                ...defaultConfig(),
                ...(parsed && typeof parsed === 'object' ? parsed : {}),
                topK: Math.max(1, Math.min(6, Number(parsed?.topK) || 3))
            };
        } catch (_) {
            return defaultConfig();
        }
    }

    function saveConfig(next) {
        const merged = {
            ...loadConfig(),
            ...(next || {}),
            vectorEnabled: !!next?.vectorEnabled,
            embeddingModel: String(next?.embeddingModel ?? '').trim(),
            embeddingApiUrl: String(next?.embeddingApiUrl ?? '').trim(),
            embeddingApiKey: String(next?.embeddingApiKey ?? '').trim(),
            topK: Math.max(1, Math.min(6, Number(next?.topK) || 3))
        };
        try { localStorage.setItem(CFG_KEY, JSON.stringify(merged)); } catch (_) {}
        return merged;
    }

    function openDb() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    db.createObjectStore(STORE, { keyPath: 'k' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        return dbPromise;
    }

    function fastHash(str) {
        const s = String(str || '');
        let h1 = 0xdeadbeef ^ s.length, h2 = 0x41c6ce57 ^ s.length;
        for (let i = 0; i < s.length; i++) {
            const ch = s.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }
        h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + '_' + s.length;
    }

    function makeKey(model, text) {
        return String(model || '').trim().toLowerCase() + '::' + fastHash(String(text || '').trim());
    }

    async function cacheGetMany(model, texts) {
        try {
            const db = await openDb();
            const tx = db.transaction(STORE, 'readonly');
            const store = tx.objectStore(STORE);
            return await Promise.all(texts.map(t => new Promise(resolve => {
                const req = store.get(makeKey(model, t));
                req.onsuccess = () => resolve(req.result && Array.isArray(req.result.v) ? req.result.v : null);
                req.onerror = () => resolve(null);
            })));
        } catch (_) {
            return texts.map(() => null);
        }
    }

    async function cachePutMany(model, texts, vectors) {
        try {
            const db = await openDb();
            const tx = db.transaction(STORE, 'readwrite');
            const store = tx.objectStore(STORE);
            const now = Date.now();
            texts.forEach((t, i) => {
                const v = vectors[i];
                if (Array.isArray(v) && v.length > 0) {
                    store.put({ k: makeKey(model, t), v, ts: now });
                }
            });
            await new Promise(res => { tx.oncomplete = res; tx.onerror = res; });
        } catch (_) {}
    }

    async function cacheStats() {
        try {
            const db = await openDb();
            const tx = db.transaction(STORE, 'readonly');
            const req = tx.objectStore(STORE).count();
            const count = await new Promise(resolve => {
                req.onsuccess = () => resolve(req.result || 0);
                req.onerror = () => resolve(0);
            });
            return { count };
        } catch (_) {
            return { count: 0 };
        }
    }

    async function clearCache() {
        try {
            const db = await openDb();
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).clear();
            await new Promise(res => { tx.oncomplete = res; tx.onerror = res; });
            return true;
        } catch (_) {
            return false;
        }
    }

    function normalizeEmbeddingsEndpoint(base) {
        const clean = String(base || '').trim().replace(/\/+$/, '');
        if (!clean) return '';
        if (/\/embeddings$/i.test(clean)) return clean;
        if (/\/chat\/completions$/i.test(clean)) return clean.replace(/\/chat\/completions$/i, '/embeddings');
        if (/\/v1$/i.test(clean)) return clean + '/embeddings';
        return clean + '/v1/embeddings';
    }

    function normalizeVec(arr) {
        let sum = 0;
        for (let i = 0; i < arr.length; i++) sum += arr[i] * arr[i];
        const norm = Math.sqrt(sum);
        if (!norm) return arr.slice();
        const out = new Array(arr.length);
        for (let i = 0; i < arr.length; i++) out[i] = arr[i] / norm;
        return out;
    }

    function dot(a, b) {
        if (!a || !b || a.length !== b.length) return 0;
        let s = 0;
        for (let i = 0; i < a.length; i++) s += a[i] * b[i];
        return s;
    }

    async function fetchEmbeddingsBatch(url, apiKey, model, inputs, timeoutMs = 15000) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const payload = { model, input: inputs };
            let nativeFetch = null;
            try {
                const nf = window.parent && window.parent !== window ? window.parent.MyRPNativeFetch : window.MyRPNativeFetch;
                if (nf && typeof nf.isAvailable === 'function' && nf.isAvailable() && typeof nf.request === 'function') nativeFetch = nf;
            } catch (_) {}
            const resp = nativeFetch
                ? await nativeFetch.request({ url, apiKey, body: payload }, controller.signal)
                : await window.fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
                    body: JSON.stringify(payload),
                    signal: controller.signal
                });
            if (!resp.ok) {
                const err = await resp.text().catch(() => '');
                throw new Error('向量接口报错（HTTP ' + resp.status + '）：' + String(err).slice(0, 100));
            }
            const json = JSON.parse(await resp.text());
            const rows = Array.isArray(json?.data) ? json.data.slice().sort((a, b) => (a.index || 0) - (b.index || 0)) : [];
            if (rows.length !== inputs.length) throw new Error('向量返回数量不匹配');
            return rows.map(r => normalizeVec(r.embedding || []));
        } finally {
            clearTimeout(timer);
        }
    }

    async function embedTexts(texts, memCfg, mainApiCfg, onProgress) {
        const cfg = memCfg || loadConfig();
        const model = cfg.embeddingModel;
        const apiUrl = normalizeEmbeddingsEndpoint(cfg.embeddingApiUrl || mainApiCfg?.apiUrl || '');
        const apiKey = cfg.embeddingApiKey || mainApiCfg?.apiKey || '';
        if (!model || !apiUrl || !apiKey) throw new Error('请先填写向量模型与可用的接口地址/密钥');

        const cached = await cacheGetMany(model, texts);
        const missingIdx = [];
        for (let i = 0; i < texts.length; i++) {
            if (!cached[i]) missingIdx.push(i);
        }
        const results = cached.slice();
        const BATCH = 16;
        let done = texts.length - missingIdx.length;
        if (onProgress) onProgress(done, texts.length);

        for (let i = 0; i < missingIdx.length; i += BATCH) {
            const sliceIdx = missingIdx.slice(i, i + BATCH);
            const sliceTexts = sliceIdx.map(idx => texts[idx]);
            const vecs = await fetchEmbeddingsBatch(apiUrl, apiKey, model, sliceTexts);
            await cachePutMany(model, sliceTexts, vecs);
            sliceIdx.forEach((origIdx, k) => { results[origIdx] = vecs[k]; });
            done += sliceIdx.length;
            if (onProgress) onProgress(done, texts.length);
        }
        return results;
    }

    /* Split chapter prose into ~550-char paragraph-aligned chunks for distant recall */
    function chunkProse(text, maxLen = 580) {
        const paras = String(text || '').split(/\n+/).map(p => p.trim()).filter(Boolean);
        if (!paras.length) return [];
        const chunks = [];
        let cur = '';
        for (const p of paras) {
            if (cur && (cur.length + p.length + 1) > maxLen) {
                chunks.push(cur);
                cur = p;
            } else {
                cur = cur ? (cur + '\n' + p) : p;
            }
            if (cur.length >= maxLen) {
                chunks.push(cur.slice(0, maxLen));
                cur = cur.length > maxLen ? cur.slice(maxLen) : '';
            }
        }
        if (cur) chunks.push(cur);
        return chunks;
    }

    function collectCandidateChunks(flatChapters, currentIdx) {
        const items = [];
        for (let i = 0; i < currentIdx; i++) {
            const ch = flatChapters[i].chapter;
            let text = String(ch.content || '').trim();
            if (!text) continue;
            // Skip the last 1200 chars of the immediately previous chapter (already injected verbatim)
            if (i === currentIdx - 1) {
                if (text.length <= 1300) continue;
                text = text.slice(0, text.length - 1200).trim();
            }
            const parts = chunkProse(text, 560);
            parts.forEach((part, pi) => {
                if (part.length < 40) return;
                items.push({
                    chapterIdx: i,
                    chapterTitle: ch.title || ('第' + (i + 1) + '章'),
                    chunkIdx: pi,
                    text: part
                });
            });
        }
        return items;
    }

    function extractTokens(text, book) {
        const tokens = new Set();
        const raw = String(text || '');
        for (const part of raw.match(/[\p{Script=Han}]+/gu) || []) {
            for (let i = 0; i + 1 < part.length; i++) {
                tokens.add(part.slice(i, i + 2));
                if (i + 2 < part.length) tokens.add(part.slice(i, i + 3));
            }
        }
        for (const w of raw.match(/[A-Za-z0-9]{3,}/g) || []) tokens.add(w.toLowerCase());
        const loreBoost = new Set();
        for (const item of (book?.lore || [])) {
            if (item.enabled === false) continue;
            const name = String(item.name || '').trim();
            if (name.length >= 2 && raw.includes(name)) loreBoost.add(name);
        }
        return { tokens: [...tokens].slice(0, 1200), loreBoost: [...loreBoost] };
    }

    function keywordRank(query, candidates, book, topK) {
        const { tokens, loreBoost } = extractTokens(query, book);
        if (!tokens.length && !loreBoost.length) return [];
        const scored = candidates.map(c => {
            let score = 0;
            for (const name of loreBoost) {
                if (c.text.includes(name)) score += 6;
            }
            for (const tk of tokens) {
                if (c.text.includes(tk)) score += tk.length >= 3 ? 2 : 1;
            }
            return { ...c, score };
        }).filter(x => x.score >= 3).sort((a, b) => b.score - a.score || b.chapterIdx - a.chapterIdx);

        // At most 1 chunk per chapter for diversity
        const picked = [];
        const seenCh = new Set();
        for (const item of scored) {
            if (seenCh.has(item.chapterIdx)) continue;
            seenCh.add(item.chapterIdx);
            picked.push(item);
            if (picked.length >= topK) break;
        }
        return picked.sort((a, b) => a.chapterIdx - b.chapterIdx);
    }

    function buildVolumeSummaryBlock(book, flatChapters, currentIdx) {
        const curVolId = flatChapters[currentIdx]?.vol?.id;
        const lines = [];
        for (const vol of (book?.volumes || [])) {
            if (vol.id === curVolId) break;
            const s = String(vol.summary || '').trim();
            if (s) lines.push('- ' + (vol.title || '前卷') + '：' + s);
        }
        if (!lines.length) return '';
        return '【前卷大事记（宏观脉络）】\n' + lines.join('\n');
    }

    async function retrieveMemory({ book, flatChapters, currentIdx, chapter, extraQuery, mainApiCfg }) {
        const cfg = loadConfig();
        const volBlock = buildVolumeSummaryBlock(book, flatChapters, currentIdx);
        const candidates = collectCandidateChunks(flatChapters, currentIdx);
        const query = [
            chapter?.outline,
            String(chapter?.content || '').slice(-900),
            extraQuery
        ].filter(Boolean).join('\n').trim();

        let hits = [];
        let mode = 'keyword';
        let fallbackReason = '';

        if (candidates.length && query) {
            if (cfg.vectorEnabled && cfg.embeddingModel) {
                try {
                    const texts = [query, ...candidates.map(c => c.text)];
                    const vecs = await embedTexts(texts, cfg, mainApiCfg);
                    const qVec = vecs[0];
                    const scored = candidates.map((c, i) => ({
                        ...c,
                        score: dot(qVec, vecs[i + 1])
                    })).filter(x => x.score >= 0.25).sort((a, b) => b.score - a.score);

                    const seenCh = new Set();
                    for (const item of scored) {
                        if (seenCh.has(item.chapterIdx)) continue;
                        seenCh.add(item.chapterIdx);
                        hits.push(item);
                        if (hits.length >= cfg.topK) break;
                    }
                    hits.sort((a, b) => a.chapterIdx - b.chapterIdx);
                    mode = 'vector';
                } catch (err) {
                    fallbackReason = err?.message || '向量检索失败，已自动回退关键词检索';
                    hits = keywordRank(query, candidates, book, cfg.topK);
                    mode = 'keyword';
                }
            } else {
                hits = keywordRank(query, candidates, book, cfg.topK);
                mode = 'keyword';
            }
        }

        const parts = [];
        if (volBlock) parts.push(volBlock);
        if (hits.length) {
            parts.push(
                '【远期历史片段回溯（仅供核对前文细节与原话；若与「相关设定/人物当前状态」冲突，一律以最新设定和当前状态为准）】\n'
                + hits.map(h => `- [来自 ${h.chapterTitle}] ${h.text.replace(/\n+/g, ' / ')}`).join('\n')
            );
        }
        return { block: parts.join('\n\n'), hits, mode, volBlock, fallbackReason };
    }

    async function indexBook(book, mainApiCfg, onProgress) {
        const cfg = loadConfig();
        const flat = [];
        (book?.volumes || []).forEach(v => (v.chapters || []).forEach(c => flat.push({ vol: v, chapter: c })));
        const chunks = [];
        flat.forEach(({ chapter }) => {
            chunkProse(chapter.content, 560).forEach(part => {
                if (part.length >= 40) chunks.push(part);
            });
        });
        if (!chunks.length) return { total: 0 };
        await embedTexts(chunks, cfg, mainApiCfg, onProgress);
        return { total: chunks.length };
    }

    root.NovelMemory = {
        loadConfig,
        saveConfig,
        cacheStats,
        clearCache,
        retrieveMemory,
        indexBook
    };
})(window);
