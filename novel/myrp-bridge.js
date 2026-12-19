/* MyRP Independent Adapter for Novel Studio -> Qingliao Handoff */
(function () {
    'use strict';

    if (window.__myrpNovelBridgeLoaded) return;
    window.__myrpNovelBridgeLoaded = true;

    const MODAL_ID = 'ns-myrp-ql-modal';

    function escapeHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function showToast(msg) {
        const el = document.getElementById('ns-toast');
        if (el) {
            el.textContent = String(msg || '');
            el.hidden = false;
            clearTimeout(el._myrpToastTimer);
            el._myrpToastTimer = setTimeout(() => { el.hidden = true; }, 2600);
            return;
        }
        try {
            if (window.parent && window.parent !== window) {
                window.parent.postMessage({ type: 'MYRP_TOAST', text: String(msg || '') }, '*');
            }
        } catch (_) {}
    }

    function getFlatChapters(book) {
        const out = [];
        (book && Array.isArray(book.volumes) ? book.volumes : []).forEach((v, vi) => {
            (Array.isArray(v.chapters) ? v.chapters : []).forEach((c, ci) => {
                out.push({ vol: v, vi, chapter: c, ci });
            });
        });
        return out;
    }

    async function resolveActiveBook() {
        const S = window.NovelStorage;
        if (!S || typeof S.loadAllBooks !== 'function') return null;
        const books = await S.loadAllBooks();
        if (!Array.isArray(books) || !books.length) return null;

        let meta = {};
        try {
            if (typeof S.loadMeta === 'function') meta = S.loadMeta() || {};
        } catch (_) {}

        const metaId = String(meta.currentBookId || meta.bookId || '').trim();
        if (metaId) {
            const hit = books.find(b => b.id === metaId);
            if (hit) return hit;
        }

        const titleInput = document.getElementById('ns-meta-title');
        const domTitle = titleInput ? String(titleInput.value || '').trim() : '';
        if (domTitle) {
            const hitByTitle = books.find(b => String(b.title || '').trim() === domTitle);
            if (hitByTitle) return hitByTitle;
        }

        return books[0];
    }

    function buildPayload(book, selectedChars, mode, groupName) {
        const lore = Array.isArray(book && book.lore) ? book.lore : [];
        const worldSummary = lore
            .filter(x => x.category !== 'character' && x.enabled !== false)
            .slice(0, 12)
            .map(x => `${x.name}${x.status ? '（' + x.status + '）' : ''}：${String(x.content || '').trim().slice(0, 220)}`)
            .join('\n');

        const flat = getFlatChapters(book);
        const recent = flat
            .filter(x => String(x.chapter?.summary || '').trim() || String(x.chapter?.content || '').trim() || String(x.chapter?.outline || '').trim())
            .slice(-3)
            .map(({ chapter }) => {
                const s = String(chapter.summary || '').trim();
                const c = String(chapter.content || '').trim();
                const o = String(chapter.outline || '').trim();
                return `【${chapter.title || '章节'}】${s || (c ? c.slice(-360) : o.slice(0, 220))}`;
            })
            .join('\n');

        return {
            bookId: String(book.id || ''),
            bookTitle: String(book.title || '未命名小说'),
            genre: String(book.genre || ''),
            style: String(book.style || ''),
            premise: String(book.premise || '').slice(0, 800),
            coverDataUrl: String(book.coverDataUrl || ''),
            worldSummary: worldSummary.slice(0, 2200),
            latestStoryProgress: recent.slice(0, 1600),
            characters: (selectedChars || []).map(ch => ({
                loreId: String(ch.id || ''),
                name: String(ch.name || '未命名角色').trim(),
                tags: String(ch.tags || '').trim(),
                content: String(ch.content || '').trim(),
                state: String(ch.state || '').trim()
            })),
            mode: mode || 'single',
            groupName: String(groupName || '').trim()
        };
    }

    function sendCharsToQingliao(book, selectedChars, mode, groupName) {
        if (!book || !selectedChars || !selectedChars.length) {
            return showToast('请至少选择 1 位人物');
        }
        const handoff = buildPayload(book, selectedChars, mode, groupName);
        try {
            localStorage.setItem('myrp_qingliao_handoff_v1', JSON.stringify(handoff));
        } catch (_) {}
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'NOVEL_SEND_TO_QINGLIAO', handoff }, '*');
        } else {
            showToast('角色资料已备好，请切到「轻聊模拟」查看');
        }
    }

    function closePickModal() {
        const old = document.getElementById(MODAL_ID);
        if (old) old.remove();
    }

    async function openBookToQingliaoModal() {
        const book = await resolveActiveBook();
        if (!book) return;
        const chars = (book.lore || []).filter(x => (x.category || 'character') === 'character');
        if (!chars.length) {
            return showToast('这本书还没有设计人物，先点「✦ AI 设计人物」或「+ 新增档案」吧');
        }

        closePickModal();
        const wrap = document.createElement('div');
        wrap.id = MODAL_ID;
        wrap.className = 'ns-modal-backdrop';
        wrap.innerHTML = `
            <div class="ns-modal" role="dialog" aria-modal="true">
                <div class="ns-modal-head">
                    <strong>拉本书人物去「轻聊模拟」</strong>
                    <button type="button" class="ns-mini-btn" data-ql-close="1">×</button>
                </div>
                <div class="ns-modal-body">
                    <div class="ns-field">
                        <label>勾选要导入轻聊的人物（保持原设与最新剧情同步）</label>
                        <div style="display:grid;gap:7px;max-height:220px;overflow:auto;">
                            ${chars.map(c => `
                                <label style="display:flex;align-items:flex-start;gap:8px;padding:7px 9px;border-radius:9px;background:rgba(128,128,128,0.08);">
                                    <input type="checkbox" class="ns-ql-pick" value="${escapeHtml(c.id)}" checked style="margin-top:3px;" />
                                    <div>
                                        <strong>${escapeHtml(c.name || '未命名')}</strong>
                                        <div class="ns-muted" style="font-size:12px;">${escapeHtml(String(c.content || '').slice(0, 75))}</div>
                                    </div>
                                </label>`).join('')}
                        </div>
                    </div>
                    <div class="ns-field">
                        <label>一键拉群的群名称</label>
                        <input type="text" id="m-ql-gname" class="ns-input" value="${escapeHtml('《' + (book.title || '小说') + '》角色群')}" />
                    </div>
                </div>
                <div class="ns-modal-foot">
                    <button type="button" class="ns-btn ns-btn-ghost" data-ql-close="1">取消</button>
                    <button type="button" class="ns-btn ns-btn-ghost" id="m-ql-direct">导入私聊好友</button>
                    <button type="button" class="ns-btn ns-btn-primary" id="m-ql-group">👥 一键拉群并去轻聊</button>
                </div>
            </div>
        `;

        wrap.addEventListener('click', (e) => {
            if (e.target === wrap || e.target.closest('[data-ql-close]')) {
                closePickModal();
            }
        });

        const getPicked = () => {
            const set = new Set([...wrap.querySelectorAll('.ns-ql-pick:checked')].map(x => x.value));
            return chars.filter(c => set.has(c.id));
        };

        wrap.querySelector('#m-ql-direct').addEventListener('click', () => {
            const list = getPicked();
            if (!list.length) return showToast('请至少选择 1 位人物');
            closePickModal();
            sendCharsToQingliao(book, list, list.length === 1 ? 'single' : 'contacts-only', '');
        });

        wrap.querySelector('#m-ql-group').addEventListener('click', () => {
            const list = getPicked();
            if (list.length < 2) return showToast('一键拉群需要至少选择 2 位人物');
            const gName = (wrap.querySelector('#m-ql-gname')?.value || '').trim();
            closePickModal();
            sendCharsToQingliao(book, list, 'group', gName);
        });

        document.body.appendChild(wrap);
    }

    function ensureHeaderButton() {
        const group = document.querySelector('#view-lore .ns-section-head .ns-btn-group');
        if (!group || document.getElementById('ns-lore-to-qingliao-btn')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'ns-lore-to-qingliao-btn';
        btn.className = 'ns-btn ns-btn-ghost';
        btn.textContent = '💬 拉本书人物去轻聊';
        btn.addEventListener('click', openBookToQingliaoModal);
        group.insertBefore(btn, group.firstChild);
    }

    function decorateCharacterCards() {
        const list = document.getElementById('ns-lore-list');
        if (!list) return;
        const cards = list.querySelectorAll('article[data-lore-id]');
        cards.forEach((card) => {
            const btnGroup = card.querySelector('.ns-btn-group');
            if (!btnGroup) return;
            const catText = card.querySelector('.ns-catalog-no')?.textContent || '';
            const hasChatBtn = !!btnGroup.querySelector('[data-act="chat-lore"]');
            const isChar = hasChatBtn || catText.includes('人物');
            if (!isChar || btnGroup.querySelector('[data-act="qingliao-lore"]')) return;

            const qlBtn = document.createElement('button');
            qlBtn.type = 'button';
            qlBtn.className = 'ns-btn ns-btn-ghost ns-btn-xs';
            qlBtn.dataset.act = 'qingliao-lore';
            qlBtn.title = '拉进轻聊模拟私聊';
            qlBtn.textContent = '轻聊';

            const chatBtn = btnGroup.querySelector('[data-act="chat-lore"]');
            btnGroup.insertBefore(qlBtn, chatBtn || btnGroup.firstChild);
        });
    }

    function bindCardClickInterceptor() {
        const list = document.getElementById('ns-lore-list');
        if (!list || list.dataset.myrpQlBound === '1') return;
        list.dataset.myrpQlBound = '1';

        list.addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-act="qingliao-lore"]');
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();

            const card = btn.closest('[data-lore-id]');
            const loreId = card?.dataset?.loreId || '';
            if (!loreId) return;

            const book = await resolveActiveBook();
            if (!book) return;
            const item = (book.lore || []).find(x => x.id === loreId);
            if (!item) return showToast('未找到该人物档案');
            sendCharsToQingliao(book, [item], 'single', '');
        }, true);
    }

    function boot() {
        ensureHeaderButton();
        decorateCharacterCards();
        bindCardClickInterceptor();

        const list = document.getElementById('ns-lore-list');
        if (list && typeof MutationObserver !== 'undefined') {
            const obs = new MutationObserver(() => {
                ensureHeaderButton();
                decorateCharacterCards();
            });
            obs.observe(list, { childList: true, subtree: true });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
    if (typeof window.parent?.MyRPBridge?.promptTextSync === 'function') {
        window.prompt = function (message, defaultValue) {
            return window.parent.MyRPBridge.promptTextSync(
                String(message == null ? '' : message),
                String(defaultValue == null ? '' : defaultValue)
            );
        };
    }
})();
