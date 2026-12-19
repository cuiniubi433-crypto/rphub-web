/* Original Novel Studio — Local Storage & Export Engine */
(function (root) {
    'use strict';

    const DB_NAME = 'MyRPNovelStudioDB';
    const STORE = 'books';
    const META_KEY = 'myrp_novel_studio_meta_v1';
    const LS_FALLBACK = 'myrp_novel_studio_books_v1';

    function uid(prefix) {
        return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function countWords(text) {
        return String(text || '').replace(/\s+/g, '').length;
    }

    function createStarterBook() {
        const now = Date.now();
        return {
            id: uid('book'),
            title: '未命名新书',
            genre: '奇幻悬疑',
            style: '第三人称有限视角，文笔凝练有画面感，重视人物情绪与对话张力',
            premise: '一个看似平静的雨夜，主角收到一封来自十年前的神秘来信，由此卷入跨越记忆与现实的真相追查。',
            volumes: [
                {
                    id: uid('vol'),
                    title: '第一卷 · 序幕',
                    chapters: [
                        {
                            id: uid('ch'),
                            title: '第一章 雨夜来信',
                            outline: '雨夜书房里主角拆开一封没有寄件人的信，信中准确预言了三分钟后停电和敲门声。',
                            content: '',
                            summary: '',
                            updatedAt: now
                        }
                    ]
                }
            ],
            lore: [
                {
                    id: uid('lore'),
                    category: 'character',
                    name: '主角（待自定义）',
                    tags: '核心人物',
                    content: '性格冷静敏锐，习惯用细节推理判断局势，内心藏着一段不愿提起的往事。',
                    enabled: true
                }
            ],
            createdAt: now,
            updatedAt: now
        };
    }

    function openDb() {
        return new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    db.createObjectStore(STORE, { keyPath: 'id' });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('db error'));
        });
    }

    function loadFallbackBooks() {
        try {
            const saved = JSON.parse(localStorage.getItem(LS_FALLBACK) || '[]');
            return Array.isArray(saved) ? saved.filter(book => book && typeof book === 'object' && book.id && Array.isArray(book.volumes)) : [];
        } catch (_) { return []; }
    }

    async function loadAllBooks() {
        let list = [];
        try {
            const db = await openDb();
            list = await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE, 'readonly');
                const req = tx.objectStore(STORE).getAll();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => reject(req.error);
            });
            db.close();
        } catch (_) { /* IndexedDB 不可用时仍检查后备；恢复可用后也不能忽略它。 */ }
        const merged = new Map(list.map(book => [book.id, book]));
        for (const book of loadFallbackBooks()) {
            const existing = merged.get(book.id);
            if (!existing || (Number(book.updatedAt) || 0) > (Number(existing.updatedAt) || 0)) merged.set(book.id, book);
        }
        if (merged.size) return [...merged.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const starter = createStarterBook();
        await saveBook(starter);
        return [starter];
    }

    async function saveBook(book) {
        book.updatedAt = Date.now();
        try {
            const db = await openDb();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).put(JSON.parse(JSON.stringify(book)));
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            });
            db.close();
            // 已成功写入 IndexedDB 的同一本书不再保留旧后备，避免删除后被复活。
            try {
                localStorage.setItem(LS_FALLBACK, JSON.stringify(loadFallbackBooks().filter(saved => saved.id !== book.id)));
            } catch (_) {}
        } catch (_) {
            try {
                const cur = loadFallbackBooks();
                const idx = cur.findIndex(b => b.id === book.id);
                if (idx >= 0) cur[idx] = book; else cur.unshift(book);
                localStorage.setItem(LS_FALLBACK, JSON.stringify(cur));
            } catch (__) {}
        }
    }

    async function deleteBook(bookId) {
        try {
            const db = await openDb();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).delete(bookId);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            });
            db.close();
        } catch (_) { /* 后备存储下仍允许删除本地书籍。 */ }
        try {
            const cur = loadFallbackBooks().filter(b => b.id !== bookId);
            localStorage.setItem(LS_FALLBACK, JSON.stringify(cur));
        } catch (__) {}
    }

    function loadMeta() {
        try { return JSON.parse(localStorage.getItem(META_KEY) || '{}') || {}; } catch (_) { return {}; }
    }
    function saveMeta(patch) {
        const next = Object.assign(loadMeta(), patch || {});
        try { localStorage.setItem(META_KEY, JSON.stringify(next)); } catch (_) {}
        return next;
    }

    function bookStats(book) {
        let chapters = 0, words = 0;
        (book.volumes || []).forEach(v => {
            (v.chapters || []).forEach(c => {
                chapters++;
                words += countWords(c.content);
            });
        });
        return { volumes: (book.volumes || []).length, chapters, words };
    }

    function formatBookText(book, asMarkdown) {
        const lines = [];
        if (asMarkdown) {
            lines.push('# ' + (book.title || '未命名作品'), '');
            if (book.genre) lines.push('> 题材：' + book.genre, '');
            if (book.premise) lines.push('## 核心大纲', '', book.premise, '');
        } else {
            lines.push('《' + (book.title || '未命名作品') + '》', '');
            if (book.premise) lines.push('【简介】\n' + book.premise, '');
        }
        (book.volumes || []).forEach((v, vi) => {
            lines.push(asMarkdown ? ('## ' + (v.title || `第${vi + 1}卷`)) : ('==============================\n' + (v.title || `第${vi + 1}卷`) + '\n=============================='), '');
            (v.chapters || []).forEach((c, ci) => {
                lines.push(asMarkdown ? ('### ' + (c.title || `第${ci + 1}章`)) : (c.title || `第${ci + 1}章`), '');
                lines.push(String(c.content || '').trim() || '（本章暂无正文）', '', '');
            });
        });
        return lines.join('\n');
    }

    function exportFile(filename, text, mime) {
        const safe = String(filename || 'novel.txt').replace(/[\\/:*?"<>|]/g, '_');
        const type = mime || 'text/plain;charset=utf-8';
        try {
            const bridge = window.parent && window.parent.MyRPBridge;
            if (bridge && typeof bridge.saveBase64File === 'function') {
                const bytes = new TextEncoder().encode(text);
                let bin = '';
                for (let i = 0; i < bytes.length; i += 0x8000) {
                    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
                }
                bridge.saveBase64File(btoa(bin), safe, type);
                return true;
            }
        } catch (_) {}
        const blob = new Blob([text], { type });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = safe;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
        return true;
    }

    root.NovelStorage = {
        uid, countWords, createStarterBook,
        loadAllBooks, saveBook, deleteBook,
        loadMeta, saveMeta, bookStats,
        formatBookText, exportFile
    };
})(window);
