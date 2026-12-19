/* Original Novel Studio — Main UI Controller */
(function () {
    'use strict';

    const S = window.NovelStorage;
    const AI = window.NovelAI;
    const Concept = window.NovelConcept;
    const Memory = window.NovelMemory;
    const $ = (sel) => document.querySelector(sel);

    let books = [];
    let currentBookId = '';
    let currentChapterId = '';
    let currentView = 'write';
    let loreFilter = 'all';
    let isGenerating = false;
    let modalLocked = false;
    let dismissModalOnBackdrop = true;
    let modalListeners;
    let convertCancelled = false;
    const W = window.NovelWorkflow;
    const saveTimers = new Map();

    const FONT_SIZES = [14, 15.5, 17, 18.5, 20, 22];
    const FONT_FAMILIES = [
        { label: '默认黑体', desc: '清晰利落', css: '-apple-system, BlinkMacSystemFont, "HarmonyOS Sans SC", "MiSans", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif' },
        { label: '书香宋体', desc: '小说刊物感', css: '"Noto Serif CJK SC", "Source Han Serif CN", "Songti SC", "STSong", "SimSun", Georgia, serif' },
        { label: '温润楷体', desc: '手写书卷气', css: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "AR PL UKai CN", cursive, serif' },
        { label: '柔和圆体', desc: '久看不累', css: '"PingFang SC", "Hiragino Maru Gothic ProN", "Microsoft YaHei UI", ui-rounded, sans-serif' },
        { label: '稿纸等宽', desc: '码字对齐', css: '"Noto Sans Mono CJK SC", "JetBrains Mono", "SF Mono", ui-monospace, monospace, sans-serif' }
    ];
    const LINE_HEIGHTS = [
        { label: '紧凑', value: 1.65 },
        { label: '舒适', value: 1.9 },
        { label: '宽松', value: 2.15 }
    ];
    let fontIdx = 2;
    let fontFamilyIdx = 0;
    let lineHeightIdx = 1;

    function applyTypography() {
        const rootStyle = document.documentElement.style;
        rootStyle.setProperty('--ns-editor-size', FONT_SIZES[fontIdx] + 'px');
        rootStyle.setProperty('--ns-editor-font', FONT_FAMILIES[fontFamilyIdx].css);
        rootStyle.setProperty('--ns-editor-lh', String(LINE_HEIGHTS[lineHeightIdx].value));
    }

    function syncTheme() {
        if (AI.isStandalone()) {
            try {
                const saved = localStorage.getItem('myrp_novel_standalone_theme_v1');
                document.documentElement.classList.toggle('dark', saved === 'dark');
            } catch (_) {}
            return;
        }
        try {
            const pRoot = window.parent && window.parent.document && window.parent.document.documentElement;
            const dark = pRoot && (pRoot.classList.contains('dark') || pRoot.dataset.theme === 'dark' || pRoot.dataset.appTheme === 'dark');
            document.documentElement.classList.toggle('dark', !!dark);
        } catch (_) {}
    }

    function openApiSettingsModal() {
        const cfg = AI.getConfig();
        let fetchedModels = Array.isArray(cfg.models) ? [...cfg.models] : [];
        openModal('模型接口设置',
            '<p class="ns-muted">独立网页版专用，配置仅保存在你当前浏览器本地，不会上传到服务器。</p>'
            + '<div class="ns-field"><label>接口地址（支持 OpenAI 兼容格式）</label><input type="url" id="m-api-url" class="ns-input" placeholder="例如：https://api.openai.com/v1" value="' + escapeHtml(cfg.apiUrl || '') + '" /></div>'
            + '<div class="ns-field"><label>API 密钥</label><input type="password" id="m-api-key" class="ns-input" placeholder="sk-..." value="' + escapeHtml(cfg.apiKey || '') + '" /></div>'
            + '<div class="ns-field"><div class="ns-row-between"><label>当前模型</label><button type="button" class="ns-link-btn" id="m-fetch-models">拉取模型列表</button></div>'
            + '<input type="text" id="m-api-model" class="ns-input" placeholder="例如：gpt-4o / deepseek-chat / gemini-2.5-pro" value="' + escapeHtml(cfg.model || '') + '" />'
            + '<select id="m-model-pick" class="ns-input" style="margin-top:4px;"' + (fetchedModels.length ? '' : ' hidden') + '>'
            + fetchedModels.map(m => '<option value="' + escapeHtml(m.model) + '"' + (m.model === cfg.model ? ' selected' : '') + '>' + escapeHtml(m.label || m.model) + '</option>').join('')
            + '</select></div>'
            + '<div class="ns-field"><label>温度（默认 0.85，越高越有想象力）</label><input type="number" step="0.05" min="0" max="2" id="m-api-temp" class="ns-input" value="' + escapeHtml(String(cfg.temperature ?? 0.85)) + '" /></div>'
            + '<p class="ns-muted" id="m-api-status" role="status"></p>',
            '<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">取消</button>'
            + '<button type="button" class="ns-btn ns-btn-primary" id="m-save">保存</button>',
            (body, foot) => {
                const urlEl = body.querySelector('#m-api-url');
                const keyEl = body.querySelector('#m-api-key');
                const modelEl = body.querySelector('#m-api-model');
                const pickEl = body.querySelector('#m-model-pick');
                const tempEl = body.querySelector('#m-api-temp');
                const statusEl = body.querySelector('#m-api-status');
                foot.querySelector('#m-cancel').onclick = closeModal;
                pickEl.onchange = () => { if (pickEl.value) modelEl.value = pickEl.value; };
                body.querySelector('#m-fetch-models').onclick = async () => {
                    statusEl.textContent = '正在拉取模型列表…';
                    try {
                        const list = await AI.fetchModels(urlEl.value, keyEl.value);
                        if (!list.length) { statusEl.textContent = '接口未返回模型列表，可手动填写模型名'; return; }
                        fetchedModels = list;
                        pickEl.innerHTML = list.map(m => '<option value="' + escapeHtml(m.model) + '">' + escapeHtml(m.label) + '</option>').join('');
                        pickEl.hidden = false;
                        if (!modelEl.value.trim()) modelEl.value = list[0].model;
                        else if (list.some(m => m.model === modelEl.value.trim())) pickEl.value = modelEl.value.trim();
                        statusEl.textContent = '已拉取 ' + list.length + ' 个模型';
                    } catch (err) {
                        statusEl.textContent = err?.message || '拉取失败，可手动填写模型名';
                    }
                };
                foot.querySelector('#m-save').onclick = () => {
                    const model = modelEl.value.trim();
                    const models = fetchedModels.length
                        ? (model && !fetchedModels.some(m => m.model === model) ? [{ label: model, model }, ...fetchedModels] : fetchedModels)
                        : (model ? [{ label: model, model }] : []);
                    AI.saveStandaloneConfig({
                        apiUrl: urlEl.value,
                        apiKey: keyEl.value,
                        model,
                        temperature: Number(tempEl.value),
                        models
                    });
                    closeModal();
                    toast('已保存接口配置');
                };
            });
    }

    function toast(msg) {
        const el = $('#ns-toast');
        if (!el) return;
        el.textContent = msg;
        el.hidden = false;
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { el.hidden = true; }, 2200);
    }

    function escapeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[c]));
    }

    function getBook() {
        return books.find(b => b.id === currentBookId) || books[0];
    }

    function getFlatChapters(book) {
        const list = [];
        (book?.volumes || []).forEach((vol, vi) => {
            (vol.chapters || []).forEach((ch, ci) => {
                list.push({ vol, volIdx: vi, chapter: ch, chIdx: ci });
            });
        });
        return list;
    }

    function getCurrentChapterEntry() {
        const book = getBook();
        const flat = getFlatChapters(book);
        let idx = flat.findIndex(x => x.chapter.id === currentChapterId);
        if (idx < 0) idx = 0;
        if (flat[idx]) currentChapterId = flat[idx].chapter.id;
        return { book, flat, idx, entry: flat[idx] || null };
    }

    function scheduleSave() {
        const book = getBook();
        if (!book) return;
        clearTimeout(saveTimers.get(book.id));
        saveTimers.set(book.id, setTimeout(() => {
            saveTimers.delete(book.id);
            S.saveBook(book);
        }, 350));
    }

    function switchView(view) {
        if (isGenerating && !modalLocked) return;
        currentView = view;
        document.querySelectorAll('.ns-view').forEach(sec => {
            sec.classList.toggle('is-active', sec.dataset.view === view);
        });
        document.querySelectorAll('.ns-nav-item').forEach(btn => {
            btn.classList.toggle('is-active', btn.dataset.nav === view);
        });
        if (view === 'shelf') renderShelf();
        else if (view === 'write') renderWrite();
        else if (view === 'lore') renderLore();
        else if (view === 'outline') renderOutline();
        else if (view === 'plaza') window.NovelPlaza?.show();
    }

    function renderTopbar() {
        const { book, entry } = getCurrentChapterEntry();
        const title = book ? (book.title || '未命名作品') : '小说工坊';
        $('#ns-book-title').textContent = title;
        const w = entry ? S.countWords(entry.chapter.content) : 0;
        $('#ns-word-badge').textContent = w + ' 字';
        const msBook = $('#ns-ms-book');
        const msWords = $('#ns-ms-words');
        const msVol = $('#ns-ms-vol');
        const msCh = $('#ns-ms-ch-title');
        if (msBook) msBook.textContent = title + ' · MANUSCRIPT';
        if (msWords) msWords.textContent = w.toLocaleString() + ' 字 · 约 ' + Math.max(1, Math.round(w / 450)) + ' 分钟阅读';
        if (msVol && entry) msVol.textContent = entry.vol.title || '第一卷';
        if (msCh && entry) msCh.textContent = entry.chapter.title || '未命名章节';
        refreshPresetBtnState();
    }

    function refreshPresetBtnState() {
        const btn = $('#ns-preset-btn');
        if (!btn || !AI.presets) return;
        const { state, preset } = AI.presets.getActive();
        const book = getBook();
        const adultOn = Boolean(AI.adult?.normalize(book).enabled);
        const guardList = AI.guardrails ? AI.guardrails.load() : [];
        const guardOn = guardList.filter(x => x.enabled).length;
        const isCustomActive = Boolean(state.enabled && preset && preset.id !== 'builtin_default');
        const activeHighlight = isCustomActive || adultOn;
        btn.classList.toggle('is-on', activeHighlight);
        btn.textContent = adultOn ? '预设·R18' : '预设';
        const parts = [];
        parts.push(state.enabled && preset ? `主笔预设：${preset.name}` : '主笔预设：未启用');
        if (guardList.length) parts.push(`写作防雷：${guardOn}/${guardList.length}`);
        if (adultOn) parts.push('本书已开启 R18 模式');
        btn.title = parts.join(' ｜ ');
    }

    function renderModelSelect(cfg) {
        const sel = $('#ns-model-select');
        if (!sel) return;
        const list = (cfg && cfg.models && cfg.models.length) ? cfg.models : [];
        if (!list.length) {
            sel.innerHTML = '<option value="">主软件模型</option>';
            return;
        }
        sel.innerHTML = list.map(m => {
            const short = m.model.length > 16 ? m.model.slice(0, 15) + '…' : m.model;
            return `<option value="${escapeHtml(m.model)}">${escapeHtml(m.label)} · ${escapeHtml(short)}</option>`;
        }).join('');
        if (cfg.model && list.some(m => m.model === cfg.model)) {
            sel.value = cfg.model;
        }
    }

    /* --- View 1: Bookshelf --- */
    function renderShelf() {
        $('#ns-auto-comments').checked = window.NovelComments.enabled();
        const box = $('#ns-book-list');
        if (!box) return;
        const coverClasses = ['', 'is-green', 'is-navy'];
        box.innerHTML = books.map((b, bi) => {
            const st = S.bookStats(b);
            const active = b.id === currentBookId;
            const coverCls = coverClasses[bi % coverClasses.length];
            return `
                <article class="ns-book-card ${active ? 'is-current' : ''}" data-book-id="${escapeHtml(b.id)}">
                    <div class="ns-book-cover ${coverCls}">
                        <div class="ns-cover-vol">
                            <span>VOL. ${st.volumes} · CH. ${st.chapters}</span>
                            ${active ? '<span>✦ 在写</span>' : ''}
                        </div>
                        <div class="ns-cover-title">${escapeHtml(b.title || '未命名作品')}</div>
                        <div class="ns-cover-genre">${escapeHtml(b.genre || '原创长篇')} · ${st.words.toLocaleString()} 字</div>
                    </div>
                    <div class="ns-book-body">
                        <div class="ns-book-premise">${escapeHtml(b.premise || '暂无大纲简介')}</div>
                        <div class="ns-book-foot">
                            <button type="button" class="ns-btn ns-btn-primary ns-btn-xs" data-act="open-book">翻开手稿</button>
                            <div class="ns-btn-group">
                                <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-act="backup-book">备份</button>
                                <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-act="book-reviews">书评</button>
                                ${books.length > 1 ? '<button type="button" class="ns-btn ns-btn-danger ns-btn-xs" data-act="del-book">删除</button>' : ''}
                            </div>
                        </div>
                    </div>
                </article>
            `;
        }).join('');
    }

    /* --- View 2: Writing --- */
    function renderWrite() {
        const { flat, idx, entry } = getCurrentChapterEntry();
        const draftToggle = $('#ns-use-drafts');
        if (draftToggle.dataset.chapter !== currentChapterId) {
            draftToggle.dataset.chapter = currentChapterId;
            draftToggle.checked = false;
        }
        const sel = $('#ns-chapter-select');
        sel.innerHTML = flat.map((item, i) =>
            `<option value="${escapeHtml(item.chapter.id)}">${escapeHtml(item.vol.title)} / ${escapeHtml(item.chapter.title || `第${i + 1}章`)}</option>`
        ).join('');
        $('#ns-adaptation').hidden = !entry?.chapter.adaptation;
        if (entry) {
            sel.value = entry.chapter.id;
            $('#ns-ch-title').value = entry.chapter.title || '';
            $('#ns-ch-outline').value = entry.chapter.outline || '';
            $('#ns-ch-summary').value = entry.chapter.summary || '';
            $('#ns-editor').value = entry.chapter.content || '';
        }
        $('#ns-prev-ch').disabled = idx <= 0;
        $('#ns-next-ch').disabled = idx >= flat.length - 1;
        $('#ns-undo-btn').disabled = !entry?.chapter.versions?.length;
        const final = entry?.chapter.finalized;
        $('#ns-finalize-btn').textContent = final
            ? (entry.chapter.content === final.content ? '已定稿' : '更新定稿')
            : '本章定稿';
        renderTopbar();
    }

    /* --- View 3: Lorebook --- */
    function renderLore() {
        const book = getBook();
        const box = $('#ns-lore-list');
        if (!book || !box) return;
        const kw = ($('#ns-lore-search').value || '').trim().toLowerCase();
        const catNames = { character: '人物', world: '世界观', plot: '伏笔' };
        const items = (book.lore || []).filter(item => {
            if (loreFilter !== 'all' && item.category !== loreFilter) return false;
            if (!kw) return true;
            return `${item.name || ''} ${item.tags || ''} ${item.content || ''}`.toLowerCase().includes(kw);
        });
        if (!items.length) {
            box.innerHTML = '<div class="ns-panel-card"><p class="ns-muted" style="text-align:center;margin:14px 0;">还没有符合条件的设定条目，点右上角「+ 新增设定」添加人物、世界观或伏笔～</p></div>';
            return;
        }
        const catCodes = { character: 'CHAR', world: 'WORLD', plot: 'PLOT' };
        box.innerHTML = items.map((item, idx) => {
            const cat = item.category || 'character';
            const cardCls = cat === 'world' ? 'is-world' : (cat === 'plot' ? 'is-plot' : '');
            const code = 'CAT. ' + (catCodes[cat] || 'NOTE') + '-' + String(idx + 1).padStart(2, '0');
            return `
            <article class="ns-item-card ${cardCls}" data-lore-id="${escapeHtml(item.id)}">
                <div class="ns-index-head">
                    <span class="ns-catalog-no">${code} · ${catNames[cat] || '设定'}</span>
                    <label class="ns-switch" title="写作时注入给 AI">
                        <input type="checkbox" data-act="toggle-lore" ${item.enabled !== false ? 'checked' : ''} />
                        <span class="ns-switch-track"></span>
                    </label>
                </div>
                <div class="ns-index-body">
                    <div class="ns-index-name">${escapeHtml(item.name || '未命名设定')}</div>
                    <div class="ns-book-premise">${escapeHtml(item.content || '')}</div>
                    ${cat === 'character' && item.state ? `<div class="ns-state-line"><strong>当前状态：</strong>${escapeHtml(item.state)}</div>` : ''}
                    ${cat === 'plot' && item.status ? `<div class="ns-state-line is-plot"><strong>伏笔进度：</strong>${AI.PLOT_STATUS[item.status] || ''}${item.plantedIn ? ' · 埋于' + escapeHtml(item.plantedIn) : ''}${item.resolvedIn ? ' · 回收于' + escapeHtml(item.resolvedIn) : ''}</div>` : ''}
                    <div class="ns-row-between" style="margin-top:auto;padding-top:6px;border-top:1px dashed var(--ns-border);">
                        <span class="ns-muted">${item.tags ? '#' + escapeHtml(item.tags) : '自动按需带入'}</span>
                        <div class="ns-btn-group">
                            ${cat === 'character' ? '<button type="button" class="ns-btn ns-btn-primary ns-btn-xs" data-act="chat-lore">开聊</button>' : ''}
                            <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-act="ai-lore">✦ AI改</button>
                            <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-act="edit-lore">编辑</button>
                            <button type="button" class="ns-btn ns-btn-danger ns-btn-xs" data-act="del-lore">删</button>
                        </div>
                    </div>
                </div>
            </article>
        `;
        }).join('');
    }

    /* --- View 4: Outline & Volumes --- */
    function renderOutline() {
        const book = getBook();
        if (!book) return;
        $('#ns-meta-title').value = book.title || '';
        $('#ns-meta-genre').value = book.genre || '';
        $('#ns-meta-style').value = book.style || '';
        $('#ns-meta-premise').value = book.premise || '';
        $('#ns-revise-undo-btn').hidden = !window.NovelRevise?.canUndo(book);
        const romans = ['I.', 'II.', 'III.', 'IV.'];
        $('#ns-arc-fields').innerHTML = Object.entries(AI.ARC_LABELS).map(([key, label], i) =>
            '<div class="ns-arc-card"><div class="ns-row-between"><span class="ns-arc-num">' + (romans[i] || '') + ' ' + label + '</span>'
            + '<button type="button" class="ns-link-btn" data-arc-ai="' + key + '">✦ AI 改</button></div>'
            + '<textarea class="ns-textarea" rows="2" data-arc="' + key + '">' + escapeHtml((book.arc || {})[key] || '') + '</textarea></div>').join('');
        $('#ns-rule-list').innerHTML = (book.rules || []).map((rule, i) =>
            '<div class="ns-ch-row"><div class="ns-ch-row-info">' + escapeHtml(rule) + '</div>'
            + '<button type="button" class="ns-mini-btn" data-rule-del="' + i + '" title="删除规则">×</button></div>').join('')
            || '<p class="ns-muted">还没有规则。在候选稿里提过的意见可以点「存为本书写作规则」。</p>';

        const box = $('#ns-volume-list');
        box.innerHTML = (book.volumes || []).map((vol, vi) => `
            <article class="ns-panel-card" data-vol-id="${escapeHtml(vol.id)}">
                <div class="ns-row-between" style="border-bottom:1px solid var(--ns-border);padding-bottom:8px;">
                    <strong class="ns-serif-title">${escapeHtml(vol.title || `第${vi + 1}卷`)}</strong>
                    <div class="ns-btn-group">
                        <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-act="sum-vol">✦ 总结本卷</button>
                        <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-act="plan-vol">${vol.plan?.events?.length ? '本卷规划' : '✦ 规划本卷'}</button>
                        <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-act="add-ch-in-vol">+ 新章</button>
                        <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-act="rename-vol">改名</button>
                    </div>
                </div>
                ${vol.plan?.events?.length ? `<p class="ns-muted ns-vol-plan-line">本卷规划 ${vol.plan.events.length} 个事件，约 ${vol.plan.events.reduce((sum, x) => sum + x.chapters, 0)} 章，已有 ${(vol.chapters || []).length} 章</p>` : ''}
                <div class="ns-field">
                    <label>本卷大事记（长期记忆第 2 层 · 写后续分卷时自动带入）</label>
                    <textarea class="ns-textarea" rows="2" data-vol-summary="${escapeHtml(vol.id)}" placeholder="写完本卷后可点右上角「✦ 总结本卷」自动生成，也可手动编辑…">${escapeHtml(vol.summary || '')}</textarea>
                </div>
                <div class="ns-toc-list">
                    ${(vol.chapters || []).map((ch, ci) => {
                        const wc = S.countWords(ch.content);
                        const isCur = ch.id === currentChapterId;
                        return `
                        <div class="ns-ch-row" data-ch-id="${escapeHtml(ch.id)}">
                            <span class="ns-toc-dot ${wc < 50 || isCur ? 'is-draft' : ''}"></span>
                            <div class="ns-ch-row-info" data-act="jump-ch">
                                <div class="ns-toc-line">
                                    <span class="ns-ch-row-title">${escapeHtml(ch.title || `第${ci + 1}章`)}</span>
                                    <span class="ns-toc-leader"></span>
                                    <span class="ns-ch-row-sub">${wc.toLocaleString()} 字${isCur ? ' · 在写' : ''}</span>
                                </div>
                                <div class="ns-ch-row-outline">${ch.outline ? escapeHtml(ch.outline.slice(0, 160)) : '暂无细纲'}</div>
                            </div>
                            ${(vol.chapters.length > 1 || book.volumes.length > 1) ? '<button type="button" class="ns-mini-btn" data-act="del-ch" title="删除章节">×</button>' : ''}
                        </div>
                    `;
                    }).join('')}
                </div>
            </article>
        `).join('');
    }

    /* --- Modal Helper --- */
    function openModal(title, bodyHtml, footHtml, onMount, { dismissOnBackdrop = true } = {}) {
        modalListeners?.abort();
        modalListeners = new AbortController();
        dismissModalOnBackdrop = dismissOnBackdrop;
        $('#ns-modal-title').textContent = title;
        $('#ns-modal-body').innerHTML = bodyHtml;
        $('#ns-modal-foot').innerHTML = footHtml;
        $('#ns-modal-backdrop').hidden = false;
        if (onMount) onMount($('#ns-modal-body'), $('#ns-modal-foot'), { signal: modalListeners.signal });
    }
    function closeModal() {
        if (modalLocked) return;
        modalListeners?.abort();
        $('#ns-modal-backdrop').hidden = true;
    }

    function setModalBusy(busy) {
        modalLocked = busy;
        isGenerating = busy;
        $('#ns-modal-close').hidden = busy;
    }

    async function askInModal(work, status, start, cancel) {
        setModalBusy(true);
        start.disabled = true;
        cancel.textContent = '停止生成';
        let stopped = false;
        const close = cancel.onclick;
        cancel.onclick = () => { stopped = true; AI.stop(); cancel.disabled = true; };
        const progress = (m) => {
            if (!stopped) status.textContent = m.received ? '已接收 ' + m.received + ' 字' : '等待模型 · ' + m.elapsed + ' 秒';
        };
        try {
            status.textContent = '正在联系模型…';
            const result = await work(progress);
            if (stopped) { status.textContent = '已停止生成'; return null; }
            status.textContent = '';
            return result;
        } catch (err) {
            status.textContent = stopped || err?.name === 'AbortError' ? '已停止生成' : err?.message || '生成失败';
            return null;
        } finally {
            setModalBusy(false);
            start.disabled = false;
            cancel.disabled = false;
            cancel.textContent = '关闭';
            cancel.onclick = close;
        }
    }

    function candidateFooter(label) {
        return '<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">关闭</button>'
            + '<button type="button" class="ns-btn ns-btn-primary" id="m-generate">' + label + '</button>';
    }

    function editableField(label, value, rows = 2, id = '') {
        return '<label class="ns-field"><span>' + label + '</span><textarea class="ns-textarea" rows="' + rows
            + '"' + (id ? ' id="' + id + '"' : '') + '>' + escapeHtml(value) + '</textarea></label>';
    }

    const FEEDBACK_BOX = '<div class="ns-feedback">'
        + '<textarea class="ns-textarea" rows="2" id="m-feedback" placeholder="提意见：哪里不满意、想怎么改。先在候选稿里选中一段，就只改那一段"></textarea>'
        + '<div class="ns-row-between"><button type="button" class="ns-link-btn" id="m-save-rule" hidden>存为本书写作规则</button>'
        + '<button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" id="m-revise" disabled>按意见修改</button></div></div>';

    function saveRule(book, text) {
        const rule = String(text || '').trim();
        if (!book || !rule) { toast('先在意见框写下要保存的规则'); return; }
        book.rules ||= [];
        if (!book.rules.includes(rule)) book.rules.push(rule);
        scheduleSave();
        toast('已存为本书写作规则，之后每次生成都会遵守');
    }

    /* Shared candidate dialog: versions, feedback revisions, partial rewrite of a selected passage, AI notes. */
    function openCandidate(opts) {
        const versions = [];
        let shown = -1;
        let lastFeedback = '';
        openModal(opts.title,
            '<div class="ns-row-between"><span class="ns-muted" id="m-version">候选稿</span><div class="ns-btn-group">'
            + '<button type="button" class="ns-mini-btn" id="m-prev-ver" disabled title="上一版">‹</button>'
            + '<button type="button" class="ns-mini-btn" id="m-next-ver" disabled title="下一版">›</button></div></div>'
            + '<textarea class="ns-textarea" rows="10" id="m-draft"></textarea>'
            + '<div class="ns-notes" id="m-notes" hidden></div>'
            + '<p class="ns-muted" id="m-status" role="status"></p>' + FEEDBACK_BOX,
            candidateFooter('开始生成') + '<button type="button" class="ns-btn ns-btn-primary" id="m-accept" disabled>采用</button>',
            (body, foot) => {
                const start = foot.querySelector('#m-generate');
                const cancel = foot.querySelector('#m-cancel');
                const accept = foot.querySelector('#m-accept');
                const draft = body.querySelector('#m-draft');
                const notes = body.querySelector('#m-notes');
                const status = body.querySelector('#m-status');
                const feedback = body.querySelector('#m-feedback');
                const revise = body.querySelector('#m-revise');
                const prev = body.querySelector('#m-prev-ver');
                const next = body.querySelector('#m-next-ver');
                const ruleBtn = body.querySelector('#m-save-rule');
                ruleBtn.hidden = !opts.book;
                cancel.onclick = closeModal;

                const show = (i) => {
                    shown = i;
                    const version = versions[i];
                    draft.value = version.text;
                    notes.hidden = !version.notes;
                    notes.textContent = version.notes;
                    body.querySelector('#m-version').textContent = '第 ' + (i + 1) + '/' + versions.length + ' 版 · ' + version.label;
                    prev.disabled = i <= 0;
                    next.disabled = i >= versions.length - 1;
                    accept.disabled = !version.text.trim();
                    revise.disabled = false;
                };
                const generate = async (messages, label, segment) => {
                    const before = draft.value;
                    if (!segment) { draft.value = ''; notes.hidden = true; }
                    draft.readOnly = true;
                    accept.disabled = true;
                    revise.disabled = true;
                    const useRun = opts.run && !versions.length;
                    const result = await askInModal(meta => useRun ? opts.run(meta)
                        : AI.streamChat(messages, segment ? null : chunk => {
                            draft.value += chunk;
                            draft.scrollTop = draft.scrollHeight;
                        }, meta), status, start, cancel);
                    draft.readOnly = false;
                    if (result === null) { if (shown >= 0) show(shown); return; }
                    let parsed = opts.notes && !segment ? AI.parseNotes(result) : { body: result.trim(), notes: '' };
                    if (segment) parsed = { body: before.slice(0, segment.from) + parsed.body + before.slice(segment.to), notes: '只重写了选中的一段，其余保持不变。' };
                    if (!parsed.body) { status.textContent = '模型没有返回内容，可重试。'; if (shown >= 0) show(shown); return; }
                    versions.push({ text: parsed.body, notes: parsed.notes, label });
                    show(versions.length - 1);
                    start.textContent = '重新生成';
                };

                draft.oninput = () => { if (shown >= 0) versions[shown].text = draft.value; accept.disabled = !draft.value.trim(); };
                prev.onclick = () => show(shown - 1);
                next.onclick = () => show(shown + 1);
                start.onclick = () => generate(opts.messages, versions.length ? '重新生成' : '初稿');
                revise.onclick = () => {
                    const text = feedback.value.trim();
                    if (!text) { toast('先写下你的修改意见'); return; }
                    const from = draft.selectionStart;
                    const to = draft.selectionEnd;
                    const segment = to > from ? { from, to } : null;
                    lastFeedback = text;
                    const messages = AI.reviseMessages(opts.messages, versions[shown].text,
                        text, segment ? draft.value.slice(from, to) : '', opts.notes ? opts.action : '');
                    generate(messages, (segment ? '改选段：' : '按意见：') + text.slice(0, 12), segment);
                };
                ruleBtn.onclick = () => saveRule(opts.book, feedback.value.trim() || lastFeedback);
                accept.onclick = async () => {
                    const value = draft.value.trim();
                    if (!value) { toast('候选稿为空'); return; }
                    accept.disabled = true;
                    const error = await opts.accept(value);
                    if (error) { status.textContent = error; accept.disabled = false; return; }
                    closeModal();
                    switchView(currentView);
                    toast('已采用');
                    if (opts.after) opts.after();
                };
                start.click();
            });
    }

    function pitchRevision(box) {
        let selection;
        const trackSelection = ({ target }) => {
            if (!target.matches('.ns-option textarea, .ns-option input[type="text"]')) return;
            const { selectionStart: from, selectionEnd: to, value } = target;
            selection = to > from ? { field: target, from, to, value } : null;
        };
        ['select', 'pointerup', 'keyup', 'input'].forEach(event => box.addEventListener(event, trackSelection));
        box.addEventListener('change', ({ target }) => {
            if (target.matches('input[type="radio"]')) selection = null;
        });
        box.addEventListener('focusin', ({ target }) => {
            if (selection?.field !== target) selection = null;
        });

        return (feedback) => {
            const segment = selection && box.contains(selection.field) && selection.field.value === selection.value
                ? selection : null;
            const card = segment?.field.closest('.ns-option') || box.querySelector('input[type="radio"]:checked')?.closest('.ns-option');
            if (!card) return null;
            const title = card.querySelector('input[type="text"]');
            const pitch = card.querySelector('textarea');
            const candidate = { title: title.value, pitch: pitch.value };
            const selectedText = segment?.value.slice(segment.from, segment.to);
            const instructions = segment
                ? '只修改 selectedText，保持它与候选上下文衔接。只返回 JSON：{"replacement":"修改后的选中文字"}。'
                : '只修改这一个候选。没要求改动的内容保留。只返回 JSON：{"title":"标题","pitch":"故事方向"}。';
            return {
                messages: [
                    { role: 'system', content: '你是中文小说策划。按作者意见修改候选故事方向。' },
                    { role: 'user', content: JSON.stringify({ candidate, selectedText, feedback, instructions }) }
                ],
                apply(data) {
                    if (!box.contains(card) || title.value !== candidate.title || pitch.value !== candidate.pitch) {
                        return '候选在生成期间已改动，请重试。';
                    }
                    if (segment) {
                        if (typeof data?.replacement !== 'string' || !data.replacement.trim()) return '没有收到可用的修改，可重试。';
                        const { field, from, to, value } = segment;
                        field.value = value.slice(0, from) + data.replacement + value.slice(to);
                        selection = null;
                    } else {
                        if (typeof data?.title !== 'string' || !data.title.trim() || typeof data?.pitch !== 'string' || !data.pitch.trim()) {
                            return '没有收到完整的候选方向，可重试。';
                        }
                        title.value = data.title.trim();
                        pitch.value = data.pitch.trim();
                    }
                    return '';
                }
            };
        };
    }

    function outlineCastChanges(previous, current) {
        const indexByRecord = list => new Map(list.map(item => [item.category + ':' + item.name, item]));
        const before = indexByRecord(previous);
        const after = indexByRecord(current);
        return [...new Set([...before.keys(), ...after.keys()])].flatMap(key => {
            const oldItem = before.get(key);
            const newItem = after.get(key);
            return oldItem?.content === newItem?.content ? [] : [{ before: oldItem || null, after: newItem || null }];
        });
    }

    function readOutlinePatches(result, snapshot) {
        if (!Array.isArray(result?.patches)) return null;
        const patches = [];
        for (const item of result.patches) {
            if (!item || typeof item.field !== 'string' || !Object.hasOwn(snapshot, item.field) || typeof item.before !== 'string'
                || !item.before.trim() || typeof item.after !== 'string' || item.before === item.after) return null;
            const original = snapshot[item.field];
            const start = original.indexOf(item.before);
            if (start < 0 || original.indexOf(item.before, start + 1) !== -1) return null;
            const end = start + item.before.length;
            if (patches.some(patch => patch.field === item.field && start < patch.end && end > patch.start)) return null;
            patches.push({ ...item, start, end });
        }
        return patches;
    }

    function mountOutlineCastSync({ box, status, run, saveFields }, changes, markSynced) {
        if (!changes.length) return;
        const fields = Object.fromEntries([['premise', box.querySelector('#m-premise')],
            ...Object.keys(AI.ARC_LABELS).map(key => [key, box.querySelector('#m-arc-' + key)])]);
        const panel = document.createElement('section');
        panel.className = 'ns-outline-sync';
        panel.innerHTML = '<p class="ns-muted">人物或世界规则已调整。当前大纲已保留。</p>'
            + '<div><button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-sync>同步人物变更</button></div>'
            + '<div class="ns-outline-sync-preview" data-preview hidden></div>'
            + '<div data-apply-row hidden><button type="button" class="ns-btn ns-btn-primary ns-btn-xs" data-apply>应用建议</button></div>';
        box.prepend(panel);
        const sync = panel.querySelector('[data-sync]');
        const preview = panel.querySelector('[data-preview]');
        const apply = panel.querySelector('[data-apply]');
        const applyRow = panel.querySelector('[data-apply-row]');
        sync.onclick = async () => {
            const snapshot = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
            preview.hidden = true;
            applyRow.hidden = true;
            sync.disabled = true;
            const messages = [
                { role: 'system', content: '你是小说设定编辑。只检查人物和世界规则变更直接影响的大纲片段。保留作者手改过的其余文字。' },
                { role: 'user', content: JSON.stringify({
                    changes, outline: snapshot,
                    instructions: '只返回 JSON：{"patches":[{"field":"大纲字段键名","before":"原文中唯一、逐字匹配的短片段","after":"替换片段"}]}。'
                        + '只改与变更直接冲突的最小片段，不改节奏、不加新剧情。before 必须逐字复制，包括标点。无冲突返回空数组。'
                }) }
            ];
            const response = await run(messages);
            sync.disabled = false;
            if (response === null) return;
            const patches = readOutlinePatches(window.NovelConvert.extractJson(response), snapshot);
            if (!patches) { status.textContent = '建议无法与原文对齐，大纲已保留。可重试或手动编辑。'; return; }
            preview.innerHTML = patches.length ? patches.map(patch => '<div class="ns-outline-patch"><strong>'
                + escapeHtml(patch.field === 'premise' ? '主线概述' : AI.ARC_LABELS[patch.field]) + '</strong>'
                + '<p><span>原文</span>' + escapeHtml(patch.before) + '</p>'
                + '<p><span>建议</span>' + escapeHtml(patch.after || '（删除这段）') + '</p></div>').join('')
                : '<p class="ns-muted">没有找到需要调整的片段。</p>';
            preview.hidden = false;
            applyRow.hidden = false;
            apply.textContent = patches.length ? '应用建议' : '确认无需修改';
            apply.onclick = () => {
                if (patches.some(patch => fields[patch.field].value !== snapshot[patch.field])) {
                    status.textContent = '相关大纲已编辑，请重新获取同步建议。';
                    applyRow.hidden = true;
                    return;
                }
                for (const patch of [...patches].sort((a, b) => b.start - a.start)) {
                    const field = fields[patch.field];
                    field.value = field.value.slice(0, patch.start) + patch.after + field.value.slice(patch.end);
                }
                markSynced();
                const updated = new Set(patches.map(patch => patch.field));
                updated.forEach(key => fields[key].dispatchEvent(new Event('input', { bubbles: true })));
                if (!updated.size) saveFields();
                panel.remove();
                status.textContent = patches.length ? '已同步人物变更。' : '已确认当前大纲。';
            };
        };
    }

    /* Step dialog for JSON plans (concept wizard, chapter planning): generate, edit, revise by feedback, confirm. */
    function openJsonStep(step) {
        const draft = step.draft;
        let raw = draft?.raw || step.raw || '';
        openModal(step.title, '<div id="m-step"></div><p class="ns-muted" id="m-status" role="status"></p>' + FEEDBACK_BOX,
            candidateFooter('重新生成') + '<button type="button" class="ns-btn ns-btn-primary" id="m-accept" disabled>' + step.acceptLabel + '</button>',
            (body, foot, listeners) => {
                const start = foot.querySelector('#m-generate');
                const cancel = foot.querySelector('#m-cancel');
                const accept = foot.querySelector('#m-accept');
                const box = body.querySelector('#m-step');
                const status = body.querySelector('#m-status');
                const revise = body.querySelector('#m-revise');
                const ruleBtn = body.querySelector('#m-save-rule');
                const feedbackInput = body.querySelector('#m-feedback');
                const prepareRevision = step.revisePitch && pitchRevision(box);
                feedbackInput.placeholder = prepareRevision
                    ? '提意见：选中文字就只改那段，否则只改勾选的方向'
                    : '提意见：哪里不满意、想怎么改';
                ruleBtn.hidden = !step.book;
                cancel.textContent = step.backLabel || '关闭';
                cancel.onclick = step.back || closeModal;
                const restoreBack = () => { cancel.textContent = step.backLabel || '关闭'; };
                const fields = () => [...body.querySelectorAll('input, textarea:not([data-cast-sections] textarea)')];
                const isChoice = field => field.type === 'radio' || field.type === 'checkbox';
                const saveFields = () => {
                    draft.fields = fields().map(field => isChoice(field) ? field.checked : field.value);
                    step.saveDraft();
                };
                if (draft) {
                    body.addEventListener('input', saveFields, listeners);
                    body.addEventListener('change', saveFields, listeners);
                    if (step.captureRows) {
                        body.addEventListener('click', e => {
                            if (!e.target.closest('[data-move], [data-del], [data-add]')) return;
                            draft.data = step.collect(box);
                            saveFields();
                        }, listeners);
                    }
                }
                const shown = (data) => {
                    step.render(box, data);
                    accept.disabled = false;
                    revise.disabled = false;
                    step.mountSync?.({
                        box, status, saveFields,
                        run: async (messages) => {
                            accept.disabled = true;
                            revise.disabled = true;
                            try {
                                return await askInModal(meta => AI.completeText(messages, meta), status, start, cancel);
                            } finally {
                                restoreBack();
                                accept.disabled = false;
                                revise.disabled = false;
                            }
                        }
                    });
                };
                const generate = async (messages) => {
                    accept.disabled = true;
                    revise.disabled = true;
                    const response = await askInModal(meta => AI.completeText(messages, meta), status, start, cancel);
                    restoreBack();
                    if (response === null) { if (raw) { accept.disabled = false; revise.disabled = false; } return; }
                    const data = step.parse(window.NovelConvert.extractJson(response));
                    if (!data) { status.textContent = '模型返回的内容不完整，可重试。'; if (raw) { accept.disabled = false; revise.disabled = false; } return; }
                    raw = response;
                    if (step.onData) step.onData(data, raw);
                    shown(data);
                    if (draft) {
                        draft.data = data;
                        draft.raw = raw;
                        saveFields();
                    }
                };
                start.onclick = () => generate(step.messages);
                revise.onclick = async () => {
                    const feedback = feedbackInput.value.trim();
                    if (!feedback) { toast('先写下你的修改意见'); return; }
                    if (!prepareRevision) {
                        await generate(Concept.reviseStep(step.messages, raw,
                            feedback + '\n作者当前手动编辑后的版本：' + JSON.stringify(step.collect(box))));
                        return;
                    }
                    const revision = prepareRevision(feedback);
                    if (!revision) { toast('请先选一个方向'); return; }
                    accept.disabled = true;
                    revise.disabled = true;
                    const response = await askInModal(meta => AI.completeText(revision.messages, meta), status, start, cancel);
                    restoreBack();
                    accept.disabled = false;
                    revise.disabled = false;
                    if (response === null) return;
                    const error = revision.apply(window.NovelConvert.extractJson(response));
                    status.textContent = error || '已修改';
                    if (!error) saveFields();
                };
                ruleBtn.onclick = () => saveRule(step.book, body.querySelector('#m-feedback').value);
                accept.onclick = () => {
                    const error = step.accept(step.collect(box));
                    if (error?.then) {
                        accept.disabled = true;
                        error.then(message => { if (message) status.textContent = message; })
                            .catch(err => { status.textContent = err.message; })
                            .finally(() => { accept.disabled = false; });
                    } else if (error) status.textContent = error;
                };
                const data = draft?.data ?? step.data;
                if (data) shown(data);
                if (draft?.fields) fields().forEach((field, index) => {
                    const value = draft.fields[index];
                    if (isChoice(field) && typeof value === 'boolean') field.checked = value;
                    else if (typeof value === 'string') field.value = value;
                });
                if (data) step.afterRestore?.(box);
                if (!data && !step.resume) generate(step.messages);
            }, { dismissOnBackdrop: !draft });
    }

    function chapterRowsHtml(rows, collapsible) {
        return rows.map((row, index) => {
            const moveUp = collapsible && index === 0 ? ' disabled' : '';
            const moveDown = collapsible && index === rows.length - 1 ? ' disabled' : '';
            const actions = '<div class="ns-btn-group' + (collapsible ? ' ns-opening-actions' : '') + '">'
                + '<button type="button" class="ns-mini-btn" data-move="-1" title="上移" aria-label="上移"' + moveUp + '>↑</button>'
                + '<button type="button" class="ns-mini-btn" data-move="1" title="下移" aria-label="下移"' + moveDown + '>↓</button>'
                + '<button type="button" class="ns-mini-btn" data-del title="删除" aria-label="删除">×</button></div>';
            const title = '<input type="text" class="ns-input" value="' + escapeHtml(row.title) + '">';
            const outline = '<textarea class="ns-textarea" rows="4">' + escapeHtml(row.outline) + '</textarea>';
            if (!collapsible) {
                return '<section class="ns-panel-card" data-row><div class="ns-row-between">' + title
                    + actions + '</div>' + outline + '</section>';
            }
            return '<article class="ns-wizard-record ns-outline-part ns-opening-chapter" data-row>'
                + actions + '<details name="ns-opening-chapter"' + (row.expanded ? ' open' : '') + '>'
                + '<summary><span class="ns-outline-summary"><strong data-chapter-name></strong>'
                + '<span class="ns-outline-preview"></span></span></summary>'
                + '<div class="ns-outline-edit"><label class="ns-field"><span>章名</span>' + title
                + '</label><label class="ns-field"><span>细纲</span>' + outline + '</label></div></details></article>';
        }).join('');
    }

    function collectChapterRows(box, preserveWhitespace = false) {
        const read = field => preserveWhitespace ? field.value : field.value.trim();
        return [...box.querySelectorAll('[data-row]')].map(row => ({
            title: read(row.querySelector('input')), outline: read(row.querySelector('textarea'))
        }));
    }

    function refreshOpeningChapterPreview(row) {
        row.querySelector('[data-chapter-name]').textContent = row.querySelector('input').value.trim() || '未命名章节';
        row.querySelector('.ns-outline-preview').textContent = row.querySelector('textarea').value.trim().replace(/s+/g, ' ') || '暂无细纲';
    }

    function renderChapterRows(box, rows, { collapsible = false } = {}) {
        const content = chapterRowsHtml(rows, collapsible);
        box.innerHTML = !content ? '<p class="ns-muted">已全部删除，可重新生成。</p>'
            : collapsible ? '<div class="ns-outline-parts">' + content + '</div>' : content;
        if (collapsible) {
            box.querySelectorAll('[data-row]').forEach(refreshOpeningChapterPreview);
            box.oninput = ({ target }) => {
                const row = target.closest('[data-row]');
                if (row) refreshOpeningChapterPreview(row);
            };
        }
        box.onclick = (e) => {
            const btn = e.target.closest('[data-move], [data-del]');
            if (!btn) return;
            const elements = [...box.querySelectorAll('[data-row]')];
            const list = collectChapterRows(box, collapsible);
            if (collapsible) list.forEach((row, index) => { row.expanded = elements[index].querySelector('details').open; });
            const i = elements.indexOf(btn.closest('[data-row]'));
            const deleted = btn.hasAttribute('data-del');
            const j = deleted ? Math.min(i, list.length - 2) : i + Number(btn.dataset.move);
            if (deleted) list.splice(i, 1);
            else {
                if (j < 0 || j >= list.length) return;
                [list[i], list[j]] = [list[j], list[i]];
            }
            renderChapterRows(box, list, { collapsible });
            if (collapsible) box.querySelectorAll('[data-row]')[j]?.querySelector('summary')?.focus({ preventScroll: true });
        };
    }

    function mountPacePicker(box, current, onChange) {
        const pace = Concept.PACES[current] ? current : 'slow';
        const panel = document.createElement('section');
        panel.className = 'ns-pace-picker';
        panel.innerHTML = '<strong class="ns-plan-head">节奏</strong><div class="ns-opt-chips">'
            + Object.entries(Concept.PACES).map(([key, item]) => '<button type="button" class="ns-opt' + (key === pace ? ' is-on' : '')
                + '" data-pace="' + key + '" title="' + escapeHtml(item.rule) + '">' + item.label + '</button>').join('')
            + '</div><p class="ns-muted">换节奏会按新节奏重新生成本页。</p>';
        box.prepend(panel);
        panel.onclick = (e) => {
            const key = e.target.closest('[data-pace]')?.dataset.pace;
            if (!key || key === pace || isGenerating) return;
            if (confirm('按「' + Concept.PACES[key].label + '」重新生成？当前页的修改会被替换。')) onChange(key);
        };
    }

    function planRowHtml(kind, row, index, count) {
        const actions = '<div class="ns-btn-group ns-opening-actions">'
            + '<button type="button" class="ns-mini-btn" data-move="-1" title="上移" aria-label="上移"' + (index === 0 ? ' disabled' : '') + '>↑</button>'
            + '<button type="button" class="ns-mini-btn" data-move="1" title="下移" aria-label="下移"' + (index === count - 1 ? ' disabled' : '') + '>↓</button>'
            + '<button type="button" class="ns-mini-btn" data-del title="删除" aria-label="删除">×</button></div>';
        const fields = kind === 'volume'
            ? '<label class="ns-field"><span>卷名</span><input type="text" class="ns-input" value="' + escapeHtml(row.title) + '"></label>'
                + '<label class="ns-field"><span>本卷目标与卷末状态</span><textarea class="ns-textarea" rows="3">' + escapeHtml(row.goal) + '</textarea></label>'
            : '<div class="ns-plan-event-head"><label class="ns-field"><span>事件</span><input type="text" class="ns-input" value="' + escapeHtml(row.title) + '"></label>'
                + '<label class="ns-field"><span>章数</span><input type="number" class="ns-input" min="1" max="9" value="' + row.chapters + '"></label></div>'
                + '<label class="ns-field"><span>内容</span><textarea class="ns-textarea" rows="3">' + escapeHtml(row.detail) + '</textarea></label>';
        return '<article class="ns-wizard-record ns-outline-part ns-opening-chapter" data-plan-row="' + kind + '">'
            + actions + '<details name="ns-plan-' + kind + '"' + (row.expanded ? ' open' : '') + '>'
            + '<summary><span class="ns-outline-summary"><strong data-plan-name></strong>'
            + '<span class="ns-outline-preview"></span></span></summary>'
            + '<div class="ns-outline-edit">' + fields + '</div></details></article>';
    }

    function collectPlan(box) {
        const rows = kind => [...box.querySelectorAll('[data-plan-row="' + kind + '"]')];
        const plan = {};
        if (box.querySelector('[data-plan-list="volume"]')) {
            plan.volumes = rows('volume').map(row => ({
                title: row.querySelector('input').value.trim(), goal: row.querySelector('textarea').value.trim()
            }));
        }
        if (box.querySelector('#m-plan-goal')) {
            plan.title = box.querySelector('#m-plan-title').value.trim();
            plan.goal = box.querySelector('#m-plan-goal').value.trim();
        }
        if (box.querySelector('[data-plan-list="event"]')) {
            plan.events = rows('event').map(row => {
                const [title, chapters] = row.querySelectorAll('input');
                return { title: title.value.trim(), chapters: Math.min(9, Math.max(1, Math.round(Number(chapters.value)) || 1)),
                    detail: row.querySelector('textarea').value.trim() };
            });
        }
        return plan;
    }

    function refreshPlanSummaries(box) {
        let next = 1;
        box.querySelectorAll('[data-plan-row]').forEach(row => {
            const title = row.querySelector('input').value.trim() || '未命名';
            const text = row.querySelector('textarea').value.trim().replace(/\s+/g, ' ');
            let label = title;
            if (row.dataset.planRow === 'event') {
                const count = Math.min(9, Math.max(1, Math.round(Number(row.querySelectorAll('input')[1].value)) || 1));
                label = '第' + (count > 1 ? next + '–' + (next + count - 1) : next) + '章 · ' + title;
                next += count;
            }
            row.querySelector('[data-plan-name]').textContent = label;
            row.querySelector('.ns-outline-preview').textContent = text || '暂无内容';
        });
        const total = box.querySelector('[data-plan-total]');
        if (total) total.textContent = '共 ' + (next - 1) + ' 章';
    }

    function renderPlanEditor(box, plan) {
        const list = (kind, rows) => '<div class="ns-outline-parts" data-plan-list="' + kind + '">'
            + rows.map((row, i) => planRowHtml(kind, row, i, rows.length)).join('') + '</div>'
            + '<button type="button" class="ns-link-btn" data-add="' + kind + '">+ 添加' + (kind === 'volume' ? '一卷' : '事件') + '</button>';
        let html = '';
        if (plan.volumes) html += '<section class="ns-plan-section"><strong class="ns-plan-head">分卷粗纲</strong>' + list('volume', plan.volumes) + '</section>';
        if ('goal' in plan) {
            html += '<section class="ns-plan-section">' + editableField('卷名', plan.title || '', 1, 'm-plan-title')
                + editableField('本卷目标与卷末状态', plan.goal, 3, 'm-plan-goal') + '</section>';
        }
        if (plan.events) {
            const name = plan.volumes ? (plan.volumes[0]?.title || '第一卷') + ' 事件表' : '本卷事件表';
            html += '<section class="ns-plan-section"><div class="ns-row-between"><strong class="ns-plan-head">' + escapeHtml(name)
                + '</strong><span class="ns-muted" data-plan-total></span></div>' + list('event', plan.events) + '</section>';
        }
        box.innerHTML = '<div class="ns-plan-editor">' + html + '</div>';
        refreshPlanSummaries(box);
        box.oninput = () => refreshPlanSummaries(box);
        box.onclick = (e) => {
            const btn = e.target.closest('[data-move], [data-del], [data-add]');
            if (!btn) return;
            const next = collectPlan(box);
            const key = { volume: 'volumes', event: 'events' };
            if (btn.dataset.add) {
                const kind = btn.dataset.add;
                next[key[kind]].forEach(row => { row.expanded = false; });
                next[key[kind]].push(kind === 'volume' ? { title: '', goal: '', expanded: true } : { title: '', detail: '', chapters: 1, expanded: true });
                renderPlanEditor(box, next);
                return;
            }
            const element = btn.closest('[data-plan-row]');
            const kind = element.dataset.planRow;
            const elements = [...box.querySelectorAll('[data-plan-row="' + kind + '"]')];
            const rows = next[key[kind]];
            rows.forEach((row, index) => { row.expanded = elements[index].querySelector('details').open; });
            const i = elements.indexOf(element);
            if (btn.hasAttribute('data-del')) rows.splice(i, 1);
            else {
                const j = i + Number(btn.dataset.move);
                if (j < 0 || j >= rows.length) return;
                [rows[i], rows[j]] = [rows[j], rows[i]];
            }
            renderPlanEditor(box, next);
        };
    }

    const CONCEPT_GROUPS = [
        { key: '题材', max: 2, items: ['都市', '玄幻', '仙侠', '科幻', '悬疑', '言情', '历史', '末世', '无限流', '校园'] },
        { key: '视角', max: 1, items: ['第一人称', '第三人称限知', '第三人称全知', '多视角轮换'] },
        { key: '基调', max: 2, items: ['轻松', '热血', '黑暗', '治愈', '爽快', '虐心', '烧脑', '幽默'] },
        { key: '主角类型', max: 1, items: ['普通人逆袭', '天才', '灰色主角', '重生穿越', '大女主', '群像'] },
        { key: '核心冲突', max: 1, items: ['复仇', '生存', '解谜', '成长', '权谋', '守护', '救赎'] },
        { key: '感情线', max: 1, items: ['无', '慢热', '甜宠', '虐恋', '暗线'] },
        { key: '结局', max: 1, items: ['圆满', '开放', '悲剧', '反转'] },
        { key: '篇幅', max: 1, items: ['短篇（10章内）', '中篇（约30章）', '长篇连载'] }
    ];

    function conceptDrafts() {
        const meta = S.loadMeta();
        return meta.conceptDrafts || (meta.conceptDraft ? [{ id: 'legacy', draft: meta.conceptDraft }] : []);
    }

    function openConcepts() {
        const drafts = conceptDrafts();
        openModal('构思草稿', drafts.map(({ id, draft }) =>
            '<section class="ns-panel-card"><strong>' + escapeHtml(draft.cast?.title || draft.pitch?.title || draft.input?.idea || '未命名构思')
            + '</strong><span class="ns-muted"> · 第 ' + draft.step + ' 步</span><div class="ns-btn-group">'
            + '<button class="ns-btn" data-resume="' + escapeHtml(id) + '">继续</button>'
            + '<button class="ns-btn" data-copy="' + escapeHtml(id) + '">复制</button></div></section>').join('')
            || '<p>这里会保留进行中的构思。</p>', candidateFooter('新构思'), (body, foot) => {
            foot.querySelector('#m-cancel').onclick = closeModal;
            foot.querySelector('#m-generate').onclick = () => openConceptModal();
            body.onclick = event => {
                const resume = event.target.dataset.resume;
                const copy = drafts.find(item => item.id === event.target.dataset.copy);
                if (resume) openConceptModal(resume);
                if (copy) {
                    const id = S.uid('concept');
                    S.saveMeta({ conceptDrafts: [...drafts, { id, draft: copy.draft }] });
                    openConceptModal(id);
                }
            };
        });
    }

    function openConceptModal(id = S.uid('concept')) {
        if (isGenerating) return;
        const saved = conceptDrafts().find(item => item.id === id)?.draft;
        const st = saved || { step: 1, input: { idea: '', picks: {}, custom: {}, preferences: {} }, steps: {} };
        const migrated = Boolean(saved) && !st.wizardVersion;
        if (migrated) {
            // Drafts saved before the volume step: the old step 5 (opening chapters) moves to step 6.
            if (st.steps[5]) st.steps[6] = st.steps[5];
            delete st.steps[5];
        }
        st.wizardVersion = 2;
        const saveDraft = () => S.saveMeta({ conceptDrafts: [{ id, draft: st }, ...conceptDrafts().filter(item => item.id !== id)] });
        const openConceptStep = (number, step, resume) => {
            st.step = number;
            const draft = st.steps[number] ||= {};
            saveDraft();
            openJsonStep({ ...step, draft, saveDraft, resume });
        };
        const forgetLaterSteps = (number) => {
            for (let later = number + 1; later <= 6; later++) delete st.steps[later];
        };
        const stepTitle = (n, name) => '构思新书 · ' + n + '/6 ' + name;
        const castText = () => st.cast.lore.map(x => x.name + '：' + x.content).join('\n');
        const characterFields = (lore) => lore.map(item => {
            const category = item.category === 'world' ? '世界规则' : '人物';
            return '<article class="ns-wizard-record ns-cast-record" data-plan-item data-category="' + escapeHtml(item.category) + '">'
                + '<label class="ns-cast-keep"><input type="checkbox" checked aria-label="保留：' + escapeHtml(item.name) + '"> 保留</label>'
                + '<details name="ns-cast-record"><summary><span class="ns-cast-category">' + category
                + '</span><span class="ns-cast-name">' + escapeHtml(item.name) + '</span></summary>'
                + '<div class="ns-cast-edit">' + editableField('名称', item.name, 1)
                + '<textarea hidden data-cast-source>' + escapeHtml(item.content) + '</textarea>'
                + '<div class="ns-cast-sections" data-cast-sections></div></div></details></article>';
        }).join('');
        const renderRecordSections = (record) => {
            const source = record.querySelector('[data-cast-source]');
            const container = record.querySelector('[data-cast-sections]');
            const content = source.value;
            const headings = record.dataset.category === 'character'
                ? [...content.matchAll(/^(身份与作用|欲望与恐惧|矛盾与代价|说话方式|人物关系|人物弧光)[：:][ 	]*/gm)]
                : [];
            const sections = [];
            if (!headings.length || headings[0].index > 0) {
                const label = record.dataset.category === 'world' ? '规则内容' : '补充设定';
                sections.push({ label, start: 0, end: headings.length ? headings[0].index - 1 : content.length });
            }
            headings.forEach((heading, index) => {
                const next = headings[index + 1];
                sections.push({
                    label: heading[1], start: heading.index + heading[0].length,
                    end: next ? next.index - 1 : content.length
                });
            });
            container.innerHTML = sections.map(section => editableField(section.label, '', 2)).join('');
            const inputs = [...container.querySelectorAll('textarea')];
            inputs.forEach((input, index) => {
                const { start, end } = sections[index];
                input.value = content.slice(start, end);
            });
            container.oninput = () => {
                let previousEnd = 0;
                const edited = sections.map(({ start, end }, index) => {
                    const part = content.slice(previousEnd, start) + inputs[index].value;
                    previousEnd = end;
                    return part;
                });
                source.value = edited.join('') + content.slice(previousEnd);
            };
        };
        const syncRecordName = (record) => {
            const name = record.querySelector('textarea').value.trim() || '未命名';
            record.querySelector('.ns-cast-name').textContent = name;
            record.querySelector('input[type="checkbox"]').setAttribute('aria-label', '保留：' + name);
        };

        const stepInput = () => {
            st.step = 1;
            if (saved) saveDraft();
            const groups = CONCEPT_GROUPS.map(g => '<div class="ns-opt-group" data-group="' + g.key + '" data-max="' + g.max + '">'
                + '<span class="ns-opt-label">' + g.key + (g.max > 1 ? '<small>最多选' + g.max + '个</small>' : '') + '</span><div class="ns-opt-chips">'
                + g.items.map(v => '<button type="button" class="ns-opt' + ((st.input.picks[g.key] || []).includes(v) ? ' is-on' : '')
                    + '" data-value="' + escapeHtml(v) + '">' + escapeHtml(v) + '</button>').join('')
                + '<input type="text" class="ns-input ns-opt-custom" placeholder="自定义" value="' + escapeHtml(st.input.custom[g.key] || '') + '"></div></div>').join('');
            openModal(stepTitle(1, '灵感与偏好'),
                '<div class="ns-field"><div class="ns-row-between"><span>你的灵感（可留空）</span><button type="button" class="ns-link-btn" id="m-dice">🎲 来个灵感</button></div>'
                + '<textarea class="ns-textarea" rows="3" id="m-idea">' + escapeHtml(st.input.idea) + '</textarea></div>'
                + '<p class="ns-muted">点选偏好，没选的交给 AI。选中的会作为硬性要求。</p>' + groups
                + '<p class="ns-muted" id="m-status" role="status"></p>',
                candidateFooter('构思故事方向'), (body, foot, listeners) => {
                    const cancel = foot.querySelector('#m-cancel');
                    const start = foot.querySelector('#m-generate');
                    cancel.onclick = closeModal;
                    body.querySelectorAll('.ns-opt-group').forEach(group => {
                        group.querySelector('.ns-opt-chips').addEventListener('click', (e) => {
                            const chip = e.target.closest('.ns-opt');
                            if (!chip) return;
                            const max = Number(group.dataset.max);
                            if (!chip.classList.contains('is-on')) {
                                const on = group.querySelectorAll('.ns-opt.is-on');
                                if (on.length >= max) on[0].classList.remove('is-on');
                            }
                            chip.classList.toggle('is-on');
                            saveInput();
                        });
                    });
                    const collect = () => {
                        const input = { idea: body.querySelector('#m-idea').value, picks: {}, custom: {}, preferences: {} };
                        body.querySelectorAll('.ns-opt-group').forEach(group => {
                            const key = group.dataset.group;
                            input.picks[key] = [...group.querySelectorAll('.ns-opt.is-on')].map(x => x.dataset.value);
                            input.custom[key] = group.querySelector('.ns-opt-custom').value;
                            const values = [...input.picks[key], input.custom[key].trim()].filter(Boolean);
                            if (values.length) input.preferences[key] = values.join('、');
                        });
                        return input;
                    };
                    const saveInput = () => {
                        const input = collect();
                        if (JSON.stringify(input) !== JSON.stringify(st.input)) forgetLaterSteps(1);
                        st.input = input;
                        saveDraft();
                    };
                    body.addEventListener('input', saveInput, listeners);
                    body.querySelector('#m-dice').onclick = async () => {
                        const input = collect();
                        const response = await askInModal(meta => AI.completeText(Concept.randomIdea({ preferences: input.preferences }), meta),
                            body.querySelector('#m-status'), start, cancel);
                        const idea = response && window.NovelConvert.extractJson(response)?.idea;
                        if (idea) {
                            body.querySelector('#m-idea').value = String(idea).trim();
                            saveInput();
                        } else if (response !== null) body.querySelector('#m-status').textContent = '没拿到灵感，可再点一次。';
                    };
                    start.onclick = () => {
                        saveInput();
                        stepPitch();
                    };
                }, { dismissOnBackdrop: false });
        };
        const conceptInput = () => ({ idea: st.input.idea.trim(), preferences: st.input.preferences });

        const stepPitch = (resume = false) => openConceptStep(2, {
            title: stepTitle(2, '选方向'), acceptLabel: '下一步：人物', backLabel: '上一步', back: stepInput,
            messages: Concept.pitches(conceptInput()),
            revisePitch: true,
            parse: data => { const list = Concept.readPitches(data); return list.length ? list : null; },
            render: (box, list) => {
                box.innerHTML = list.map((choice, i) => '<label class="ns-panel-card ns-option"><span><input name="m-pitch" type="radio" value="' + i + '"'
                    + (i === (st.pitchIndex || 0) ? ' checked' : '') + '> <input type="text" class="ns-input" value="' + escapeHtml(choice.title) + '"></span>'
                    + '<textarea class="ns-textarea" rows="4">' + escapeHtml(choice.pitch) + '</textarea></label>').join('');
            },
            collect: box => [...box.querySelectorAll('.ns-option')].map(card => ({
                title: card.querySelector('input[type=text]').value.trim(), pitch: card.querySelector('textarea').value.trim(),
                chosen: card.querySelector('input[type=radio]').checked
            })),
            accept: list => {
                const chosen = list.find(x => x.chosen);
                if (!chosen?.pitch) return '请选一个方向';
                const pitch = { title: chosen.title, pitch: chosen.pitch };
                if (JSON.stringify(pitch) !== JSON.stringify(st.pitch)) forgetLaterSteps(2);
                st.pitchIndex = list.indexOf(chosen);
                st.pitch = pitch;
                stepCast();
            }
        }, resume);

        const stepCast = (resume = false) => openConceptStep(3, {
            title: stepTitle(3, '人物与世界'), acceptLabel: '确认人物，下一步', backLabel: '上一步', back: () => stepPitch(),
            messages: Concept.developCast(conceptInput(), st.pitch),
            parse: Concept.readCast,
            render: (box, cast) => {
                box.innerHTML = '<div class="ns-cast-form"><div class="ns-cast-meta">'
                    + editableField('书名', cast.title || st.pitch.title, 1, 'm-title')
                    + editableField('题材', cast.genre || st.input.preferences['题材'] || '', 1, 'm-genre')
                    + '</div>' + editableField('视角与文风', cast.style || [st.input.preferences['视角'], st.input.preferences['基调']].filter(Boolean).join('，'), 2, 'm-style')
                    + '<div id="m-lore-items" class="ns-cast-list">' + characterFields(cast.lore) + '</div></div>';
                box.querySelectorAll('[data-plan-item]').forEach(renderRecordSections);
                box.oninput = ({ target }) => {
                    const record = target.closest('[data-plan-item]');
                    if (record && target === record.querySelector('textarea')) syncRecordName(record);
                };
            },
            afterRestore: box => box.querySelectorAll('[data-plan-item]').forEach(record => {
                syncRecordName(record);
                renderRecordSections(record);
            }),
            collect: box => ({
                title: box.querySelector('#m-title').value.trim(), genre: box.querySelector('#m-genre').value.trim(),
                style: box.querySelector('#m-style').value.trim(),
                lore: [...box.querySelectorAll('[data-plan-item]')].flatMap(row => {
                    const name = row.querySelector('textarea').value.trim();
                    const content = row.querySelector('[data-cast-source]').value.trim();
                    return row.querySelector('input').checked && name && content
                        ? [{ category: row.dataset.category, name, content }] : [];
                })
            }),
            accept: cast => {
                if (!cast.title || !cast.lore.some(x => x.category === 'character')) return '请填写书名并保留至少一个人物';
                if (st.steps[4]?.data && st.cast) st.steps[4].castBaseline ??= st.cast.lore;
                st.cast = cast;
                stepOutline();
            }
        }, resume);

        const refreshOutlinePreview = (input) => {
            const preview = input.closest('details').querySelector('.ns-outline-preview');
            preview.textContent = input.value.trim().replace(/\s+/g, ' ') || '暂无内容';
        };

        const stepOutline = (resume = false) => openConceptStep(4, {
            title: stepTitle(4, '主线大纲'), acceptLabel: '确认大纲，下一步', backLabel: '上一步', back: () => stepCast(),
            messages: Concept.developOutline(conceptInput(), st.pitch, castText()),
            parse: Concept.readOutline,
            onData: () => { st.steps[4].castBaseline = st.cast.lore; },
            mountSync: controls => {
                const draft = st.steps[4];
                const changes = outlineCastChanges(draft.castBaseline || st.cast.lore, st.cast.lore);
                mountOutlineCastSync(controls, changes, () => { draft.castBaseline = st.cast.lore; });
            },
            render: (box, outline) => {
                const parts = [['m-premise', '主线概述', outline.premise],
                    ...Object.entries(AI.ARC_LABELS).map(([key, label]) => ['m-arc-' + key, label, outline.arc[key]])];
                box.innerHTML = '<div class="ns-outline-parts">' + parts.map(([id, label, value]) =>
                    '<article class="ns-wizard-record ns-outline-part"><details name="ns-outline-part">'
                    + '<summary><span class="ns-outline-summary"><strong id="' + id + '-label">' + escapeHtml(label)
                    + '</strong><span class="ns-outline-preview"></span></span></summary>'
                    + '<div class="ns-outline-edit"><textarea id="' + id + '" aria-labelledby="' + id + '-label"'
                    + ' class="ns-textarea" rows="6">' + escapeHtml(value) + '</textarea></div></details></article>'
                ).join('') + '</div>';
                box.oninput = ({ target }) => {
                    if (target.matches('.ns-outline-edit textarea')) refreshOutlinePreview(target);
                };
                box.querySelectorAll('.ns-outline-edit textarea').forEach(refreshOutlinePreview);
            },
            afterRestore: box => box.querySelectorAll('.ns-outline-edit textarea').forEach(refreshOutlinePreview),
            collect: box => ({
                premise: box.querySelector('#m-premise').value.trim(),
                arc: Object.fromEntries(Object.keys(AI.ARC_LABELS).map(key => [key, box.querySelector('#m-arc-' + key).value.trim()]))
            }),
            accept: outline => {
                if (!outline.premise) return '请填写主线概述';
                if (JSON.stringify(outline) !== JSON.stringify(st.outline)) forgetLaterSteps(4);
                st.outline = outline;
                stepVolumes();
            }
        }, resume);

        const outlineText = () => st.outline.premise + '\n' + Object.entries(AI.ARC_LABELS).map(([k, label]) => label + '：' + st.outline.arc[k]).join('\n');
        const volumePlanText = () => Concept.paceRule(st.pace) + '\n分卷粗纲：\n' + st.volumes.volumes.map(x => '- ' + x.title + '：' + x.goal).join('\n')
            + '\n' + (st.volumes.volumes[0]?.title || '第一卷') + '事件表：\n' + AI.eventLines(st.volumes.events);

        const stepVolumes = (resume = false) => openConceptStep(5, {
            title: stepTitle(5, '分卷规划'), acceptLabel: '确认规划，下一步', backLabel: '上一步', back: () => stepOutline(),
            messages: Concept.developVolumes(conceptInput(), st.pitch, castText(), outlineText(), st.pace),
            captureRows: true,
            mountSync: ({ box }) => mountPacePicker(box, st.pace, pace => {
                st.pace = pace;
                delete st.steps[5];
                forgetLaterSteps(5);
                stepVolumes();
            }),
            parse: Concept.readVolumes,
            render: renderPlanEditor,
            afterRestore: refreshPlanSummaries,
            collect: collectPlan,
            accept: plan => {
                const volumes = plan.volumes.filter(x => x.title || x.goal);
                const events = plan.events.filter(x => x.title);
                if (!volumes.length || !events.length) return '请保留至少一卷粗纲和一个第一卷事件';
                const next = { volumes, events };
                if (JSON.stringify(next) !== JSON.stringify(st.volumes)) forgetLaterSteps(5);
                st.volumes = next;
                stepChapters();
            }
        }, resume);

        const stepChapters = (resume = false) => openConceptStep(6, {
            title: stepTitle(6, '开篇细纲'), acceptLabel: '创建并开写', backLabel: '上一步', back: () => stepVolumes(),
            messages: Concept.developChapters(conceptInput(), st.pitch, castText(), outlineText(), volumePlanText()),
            captureRows: true,
            parse: data => { const rows = Concept.readChapters(data); return rows.length ? rows : null; },
            render: (box, rows) => renderChapterRows(box, rows, { collapsible: true }),
            afterRestore: box => box.querySelectorAll('[data-row]').forEach(refreshOpeningChapterPreview),
            collect: collectChapterRows,
            accept: rows => {
                const chapters = rows.filter(x => x.title && x.outline);
                if (!chapters.length) return '请保留至少一章细纲';
                const book = S.createStarterBook();
                Object.assign(book, {
                    title: st.cast.title, genre: st.cast.genre, style: st.cast.style,
                    premise: st.outline.premise, arc: st.outline.arc, rules: [], volumeOutline: st.volumes.volumes
                    , pace: st.pace || 'slow'
                });
                book.lore = st.cast.lore.map(item => ({ ...item, id: S.uid('lore'), tags: '', enabled: true }));
                book.volumes[0].title = st.volumes.volumes[0].title || '第一卷';
                book.volumes[0].plan = { goal: st.volumes.volumes[0].goal, events: st.volumes.events };
                book.volumes[0].chapters = chapters.map(item => ({
                    ...item, id: S.uid('ch'), content: '', summary: '', updatedAt: Date.now()
                }));
                activateNewBook(book).then(() => S.saveMeta({ conceptDrafts: conceptDrafts().filter(item => item.id !== id) }));
            }
        }, resume);

        const steps = [stepInput, stepPitch, stepCast, stepOutline, stepVolumes, stepChapters];
        steps[st.step - 1](!(migrated && st.step === 5));
    }

    async function activateNewBook(book) {
        books.unshift(book);
        currentBookId = book.id;
        currentChapterId = book.volumes[0].chapters[0].id;
        S.saveMeta({ currentBookId, currentChapterId });
        await S.saveBook(book);
        closeModal();
        switchView('write');
        toast('新作品已创建');
    }

    function openCharacterConcept() {
        if (isGenerating) return;
        const book = getBook();
        if (!book) return;
        openModal('AI 设计人物',
            editableField('你想加入什么样的人物？（可留空）', '', 3, 'm-request'),
            candidateFooter('生成人物'), (body, foot) => {
                foot.querySelector('#m-cancel').onclick = closeModal;
                foot.querySelector('#m-generate').onclick = () => {
                    const request = body.querySelector('#m-request').value.trim();
                    openJsonStep({
                        title: '确认人物设定', acceptLabel: '加入设定集', book,
                        messages: Concept.addCharacter(book, request),
                        parse: Concept.character,
                        render: (box, character) => {
                            box.innerHTML = editableField('姓名', character.name, 1, 'm-name') + editableField('人物档案', character.content, 9, 'm-content');
                        },
                        collect: box => ({ name: box.querySelector('#m-name').value.trim(), content: box.querySelector('#m-content').value.trim() }),
                        accept: ({ name, content }) => {
                            if (!name || !content) return '请填写姓名和人物档案';
                            book.lore ||= [];
                            if (book.lore.some(x => x.category === 'character' && String(x.name || '').trim() === name)) return '同名人物已存在';
                            book.lore.unshift({ category: 'character', name, content, id: S.uid('lore'), tags: '', enabled: true });
                            scheduleSave();
                            closeModal();
                            renderLore();
                            toast('人物已加入设定集');
                        }
                    });
                };
            });
    }

    function openTimeline() {
        const book = getBook();
        const flat = getFlatChapters(book);
        const plots = new Map(flat.flatMap(({ chapter }) => (chapter.finalized?.changes || []).filter(c => c.item).map(c => [c.item.id, c.item])));
        const rows = flat.flatMap(({ chapter }) => (chapter.finalized?.changes || []).map(change => {
            const item = change.item || book.lore.find(item => item.id === change.id)
                || plots.get(change.id);
            const value = change.fields?.state || AI.PLOT_STATUS[change.fields?.status] || change.item?.content;
            return '<section class="ns-panel-card"><strong>' + escapeHtml(chapter.title + ' · ' + (item?.name || change.id))
                + '</strong><div>' + escapeHtml(value) + '</div><blockquote>' + escapeHtml(change.evidence) + '</blockquote></section>';
        }));
        openModal('人物与伏笔沿革', rows.join('') || '<p>定稿时勾选的人物状态与伏笔会记录在这里。</p>',
            '<button class="ns-btn" id="m-close">关闭</button>', (_, foot) => { foot.querySelector('#m-close').onclick = closeModal; });
    }

    function openConflictRepair(book, chapterId, problem) {
        if (isGenerating || getBook() !== book) return;
        const { chapter } = getFlatChapters(book).find(e => e.chapter.id === chapterId) || {};
        const content = chapter?.content;
        if (!content?.trim()) { toast('找不到对应正文'); return; }
        openJsonStep({
            title: '检查冲突 · ' + chapter.title, book,
            messages: [
                { role: 'system', content: '你是小说编辑。只修正与已采用设定冲突的文字。返回合法 JSON。' },
                { role: 'user', content: JSON.stringify({
                    problem, content, premise: book.premise, arc: book.arc,
                    lore: book.lore.filter(item => item.enabled !== false).map(({ name, content }) => ({ name, content })),
                    task: '找到一处最关键的冲突，返回 {"before":"正文中逐字匹配且只出现一次的完整片段","after":"局部替换稿"}。没有确切冲突时返回空 before。'
                }) }
            ],
            parse: data => {
                const before = typeof data?.before === 'string' ? data.before : '';
                const at = before.trim() ? content.indexOf(before) : -1;
                return at >= 0 && at === content.lastIndexOf(before) && typeof data.after === 'string' && data.after !== before
                    ? { before, after: data.after, at } : { before: '', after: '', at: -1 };
            },
            render: (box, data) => {
                box.repair = data;
                box.innerHTML = '<p>' + escapeHtml(problem) + '</p>' + (data.at < 0
                    ? '<p>正文里未找到可核实的冲突片段。</p>'
                    : '<blockquote>' + escapeHtml(data.before) + '</blockquote>' + editableField('局部修订稿', data.after, 6, 'm-repair'));
            },
            collect: box => ({ ...box.repair, after: box.querySelector('#m-repair')?.value || '' }),
            acceptLabel: '采用局部修订',
            accept: async ({ before, after, at }) => {
                if (at < 0) return '请先定位冲突片段';
                if (chapter.content !== content) return '正文有改动，请重新检查';
                W.checkpoint(chapter, '修订设定冲突前');
                chapter.content = content.slice(0, at) + after + content.slice(at + before.length);
                chapter.summaryStale = true;
                await S.saveBook(book);
                currentChapterId = chapter.id;
                S.saveMeta({ currentBookId, currentChapterId });
                closeModal();
                switchView('write');
                const editor = $('#ns-editor');
                editor.focus();
                editor.setSelectionRange(at, at + after.length);
                toast('已采用局部修订，可在版本历史恢复');
            }
        });
    }


    function writingContext(book, flat, idx) {
        return W.context(book, flat, idx, $('#ns-use-drafts').checked);
    }

    function openVersions() {
        const { book, entry } = getCurrentChapterEntry();
        const chapter = entry?.chapter;
        if (!chapter?.versions?.length) return;
        const current = chapter.content;
        openModal('正文版本历史', '<label class="ns-field">历史版本<select class="ns-input" id="m-version">'
            + chapter.versions.map((v, i) => '<option value="' + i + '">' + escapeHtml(v.label + ' · ' + new Date(v.at).toLocaleString()) + '</option>').join('')
            + '</select></label>' + editableField('历史正文（可选中一段）', '', 7, 'm-old')
            + editableField('当前正文（选中要替换的段落）', current, 7, 'm-current')
            + '<p class="ns-muted" id="m-compare"></p><button class="ns-btn" id="m-restore-part">替换选中的段落</button>',
            candidateFooter('恢复整章'), (body, foot) => {
                const select = body.querySelector('#m-version');
                const old = body.querySelector('#m-old');
                const now = body.querySelector('#m-current');
                old.readOnly = now.readOnly = true;
                const version = () => chapter.versions[Number(select.value)];
                select.onchange = () => {
                    old.value = version().content;
                    const before = old.value.split('\n');
                    const after = current.split('\n');
                    let start = 0;
                    while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
                    body.querySelector('#m-compare').textContent = current === old.value ? '正文相同' : '首处差异在第 ' + (start + 1) + ' 行';
                };
                select.onchange();
                const apply = async (next, button) => {
                    if (chapter.content !== current || isGenerating) { toast('正文已变化，请重新打开历史'); return; }
                    button.disabled = true;
                    W.checkpoint(chapter, '恢复历史前');
                    W.restore(chapter, next);
                    await S.saveBook(book);
                    closeModal();
                    renderWrite();
                    toast('已恢复所选正文');
                };
                foot.querySelector('#m-cancel').onclick = closeModal;
                foot.querySelector('#m-generate').onclick = event => apply(version(), event.currentTarget);
                body.querySelector('#m-restore-part').onclick = event => {
                    const piece = old.value.slice(old.selectionStart, old.selectionEnd);
                    if (!piece || now.selectionStart === now.selectionEnd) { toast('请分别选中历史段落和当前要替换的段落'); return; }
                    apply({ content: current.slice(0, now.selectionStart) + piece + current.slice(now.selectionEnd), summaryStale: true, scenesDone: 0 }, event.currentTarget);
                };
            });
    }

    function finalizeChapter() {
        if (isGenerating) return;
        const { book, entry, flat, idx } = getCurrentChapterEntry();
        const chapter = entry?.chapter;
        const content = chapter?.content;
        if (!content?.trim()) { toast('先写本章正文'); return; }
        const context = W.context(book, flat, idx);
        const lore = context.book.lore.filter(item => item.enabled !== false);
        const find = id => lore.find(item => item.id === id);
        const messages = [
            { role: 'system', content: '你是小说编辑。只记录本章正文证实的事实，区分角色所知和读者所知。只返回 JSON。' },
            { role: 'user', content: JSON.stringify({
                content, lore: lore.map(({ id, name, category, content, state, status }) => ({ id, name, category, content, state, status })),
                task: '返回 {"summary":"本章摘要","changes":[{"id":"已有条目 ID，新增伏笔留空","name":"新增伏笔名称","value":"人物完整当前状态，或伏笔 planted/due/resolved，或新增伏笔内容","evidence":"从正文逐字引用的短句"}]}。只列本章变化，每条都须有证据。'
            }) }
        ];
        openJsonStep({
            title: '本章定稿', acceptLabel: '确认定稿', book, messages,
            parse: data => {
                if (typeof data?.summary !== 'string' || !data.summary.trim()) return null;
                const changes = Array.isArray(data.changes) ? data.changes.filter(x => {
                    if (typeof x?.evidence !== 'string' || !x.evidence.trim() || !content.includes(x.evidence) || typeof x.value !== 'string' || !x.value.trim()) return false;
                    const item = find(x.id);
                    return item?.category === 'character' || (item?.category === 'plot' && Object.hasOwn(AI.PLOT_STATUS, x.value))
                        || (!x.id && typeof x.name === 'string' && x.name.trim() && !lore.some(item => item.category === 'plot' && item.name === x.name.trim()));
                }) : [];
                return { summary: data.summary.trim(), changes };
            },
            render: (box, data) => {
                box.innerHTML = editableField('定稿摘要', data.summary, 5, 'm-final-summary') + data.changes.map((change, i) =>
                    '<section class="ns-panel-card" data-final-change="' + i + '"><label><input type="checkbox" checked> '
                    + escapeHtml(find(change.id)?.name || change.name) + '</label><div>' + escapeHtml(AI.PLOT_STATUS[change.value] || change.value)
                    + '</div><blockquote>' + escapeHtml(change.evidence) + '</blockquote></section>').join('');
                box.finalChanges = data.changes;
            },
            collect: box => ({
                summary: box.querySelector('#m-final-summary').value.trim(),
                changes: [...box.querySelectorAll('[data-final-change]')].filter(row => row.querySelector('input').checked)
                    .map(row => box.finalChanges[Number(row.dataset.finalChange)])
            }),
            accept: async ({ summary, changes }) => {
                if (!summary || chapter.content !== content) return '请填好摘要，并确认正文没有变化';
                if (chapter.finalized && !confirm('用当前正文和勾选的状态覆盖本章定稿？')) return;
                const seen = new Set();
                const updates = changes.flatMap(change => {
                    const key = change.id || change.name.trim();
                    if (seen.has(key)) return [];
                    seen.add(key);
                    const item = find(change.id);
                    if (!item) return [{ evidence: change.evidence, item: {
                        id: 'plot-' + chapter.id + '-' + change.name.trim(), category: 'plot', name: change.name.trim(),
                        content: change.value, enabled: true, status: 'planted', plantedIn: chapter.title
                    } }];
                    const fields = item.category === 'character' ? { state: change.value }
                        : { status: change.value, resolvedIn: change.value === 'resolved' ? chapter.title : '',
                            plantedIn: item.plantedIn || chapter.title };
                    return [{ id: item.id, fields, evidence: change.evidence }];
                });
                chapter.finalized = { content, summary, changes: updates, at: Date.now() };
                chapter.summary = summary;
                chapter.summaryStale = false;
                await S.saveBook(book);
                closeModal();
                renderWrite();
                toast('本章已定稿');
            }
        });
    }


    function readTargetLength() {
        const value = $('#ns-ai-length').value;
        if (value !== 'custom') return value;
        const n = Number(prompt('写多少字？', '1500'));
        return n > 0 ? Math.min(n, 8000) : null;
    }

    const autoSummaries = new Set();
    async function autoSummarize(book, chapter) {
        const content = chapter.content || '';
        const oldSummary = chapter.summary;
        if (!content.trim() || autoSummaries.has(chapter.id)) return;
        autoSummaries.add(chapter.id);
        try {
            const summary = (await AI.summarizeChapter(content, chapter.title, null, true)).trim();
            if (!summary || chapter.content !== content || chapter.summary !== oldSummary || chapter.finalized?.content === content) return;
            chapter.summary = summary;
            chapter.summaryStale = false;
            await S.saveBook(book);
            if (currentChapterId === chapter.id && currentView === 'write') $('#ns-ch-summary').value = summary;
        } catch (_) {
            // Summary stays stale; the writer can regenerate it from the outline drawer.
        } finally {
            autoSummaries.delete(chapter.id);
        }
    }

    function openNextSteps(book, chapter) {
        const scenes = AI.splitScenes(chapter.outline);
        openModal('接下来做什么',
            '<p class="ns-muted">已采用并在后台更新本章摘要。</p><div class="ns-step-list">'
            + (scenes.length ? '<button type="button" class="ns-btn ns-btn-ghost" data-next="scene">写下一场</button>' : '')
            + '<button type="button" class="ns-btn ns-btn-ghost" data-next="directions">给我几个走向</button>'
            + '<button type="button" class="ns-btn ns-btn-ghost" data-next="finish">写到本章结束</button>'
            + '<button type="button" class="ns-btn ns-btn-ghost" data-next="review">检查人物状态和伏笔变化</button>'
            + '<button type="button" class="ns-btn ns-btn-ghost" data-next="nextChapter">构思下一章</button></div>',
            '<button type="button" class="ns-btn ns-btn-ghost" id="m-close">先自己改改</button>', (body, foot) => {
                foot.querySelector('#m-close').onclick = closeModal;
                body.onclick = (e) => {
                    const pick = e.target.closest('[data-next]')?.dataset.next;
                    if (!pick) return;
                    closeModal();
                    if (pick === 'scene') openScenePicker();
                    else if (pick === 'directions') openDirections();
                    else if (pick === 'finish') runAI('continue', { targetLen: 'chapter' });
                    else if (pick === 'review') openStateReview(book, chapter);
                    else {
                        const { flat, idx, entry } = getCurrentChapterEntry();
                        currentChapterId = idx < flat.length - 1 ? flat[idx + 1].chapter.id : addChapterToVolume(entry.vol).id;
                        S.saveMeta({ currentBookId, currentChapterId });
                        renderWrite();
                        runAI('chapterPlan');
                    }
                };
            });
    }

    function openStateReview(book, chapter) {
        if (isGenerating) return;
        const findLore = (category, name) => (book.lore || []).find(x => x.category === category && x.name === name);
        openJsonStep({
            title: '人物状态与伏笔更新', acceptLabel: '保存勾选的更新', book,
            messages: AI.reviewMessages(book, chapter),
            parse: data => {
                const characters = (data?.characters || []).filter(x => findLore('character', x?.name) && String(x.state || '').trim());
                const plots = (data?.plots || []).filter(x => findLore('plot', x?.name) && AI.PLOT_STATUS[x.status]);
                const newPlots = (data?.newPlots || []).filter(x => String(x?.name || '').trim() && !findLore('plot', x.name));
                return { characters, plots, newPlots };
            },
            render: (box, data) => {
                const row = (kind, name, field) => '<section class="ns-panel-card" data-kind="' + kind + '" data-name="' + escapeHtml(name) + '">'
                    + '<label><input type="checkbox" checked> <strong>' + escapeHtml(name) + '</strong></label>' + field + '</section>';
                const statusSelect = value => '<select class="ns-input">' + Object.entries(AI.PLOT_STATUS).map(([k, label]) =>
                    '<option value="' + k + '"' + (k === value ? ' selected' : '') + '>' + label + '</option>').join('') + '</select>';
                const html = data.characters.map(x => row('character', x.name, '<textarea class="ns-textarea" rows="3">' + escapeHtml(x.state) + '</textarea>'))
                    .concat(data.plots.map(x => row('plot', x.name, statusSelect(x.status))))
                    .concat(data.newPlots.map(x => row('newPlot', x.name, '<span class="ns-tag">新伏笔</span><textarea class="ns-textarea" rows="2">' + escapeHtml(x.content) + '</textarea>')));
                box.innerHTML = html.join('') || '<p class="ns-muted">这一章没有发现需要更新的人物状态或伏笔。</p>';
            },
            collect: box => [...box.querySelectorAll('[data-kind]')].filter(el => el.querySelector('input').checked).map(el => ({
                kind: el.dataset.kind, name: el.dataset.name, value: (el.querySelector('textarea, select')?.value || '').trim()
            })),
            accept: changes => {
                for (const change of changes) {
                    if (change.kind === 'character') findLore('character', change.name).state = change.value;
                    else if (change.kind === 'plot') {
                        const item = findLore('plot', change.name);
                        item.status = change.value;
                        if (change.value === 'resolved') item.resolvedIn = chapter.title;
                    } else book.lore.unshift({ id: S.uid('lore'), category: 'plot', name: change.name, content: change.value,
                        tags: '', enabled: true, status: 'planted', plantedIn: chapter.title });
                }
                scheduleSave();
                closeModal();
                if (currentView === 'lore') renderLore();
                toast(changes.length ? '已更新 ' + changes.length + ' 项设定' : '没有保存任何更新');
            }
        });
    }

    function openDirections() {
        if (isGenerating) return;
        const { book, flat, idx, entry } = getCurrentChapterEntry();
        if (!entry) return;
        const hint = ($('#ns-ai-hint').value || '').trim();
        const context = writingContext(book, flat, idx);
        openJsonStep({
            title: '给我几个走向', acceptLabel: '按这个走向写', book,
            messages: AI.buildMessages('directions', { book: context.book, flatChapters: context.flat, currentIdx: idx, chapter: entry.chapter, hint }),
            parse: data => {
                const list = (data?.options || []).filter(x => String(x?.plan || '').trim());
                return list.length ? list : null;
            },
            render: (box, list) => {
                box.innerHTML = list.map((x, i) => '<label class="ns-panel-card ns-option"><span><input type="radio" name="m-dir"' + (i ? '' : ' checked')
                    + '> <strong>' + escapeHtml(x.title || '走向' + (i + 1)) + '</strong></span>'
                    + '<textarea class="ns-textarea" rows="3">' + escapeHtml(x.plan) + '</textarea></label>').join('');
            },
            collect: box => [...box.querySelectorAll('.ns-option')].find(card => card.querySelector('input').checked)?.querySelector('textarea').value.trim() || '',
            accept: plan => {
                if (!plan) return '请选一个走向';
                closeModal();
                runAI('continue', { hint: [hint, '按这个走向写：' + plan].filter(Boolean).join('\n') });
            }
        });
    }

    function openScenePicker() {
        const { entry } = getCurrentChapterEntry();
        const scenes = AI.splitScenes(entry?.chapter.outline);
        if (!scenes.length) { toast('细纲里没有「场一：」「场二：」这样的分场，可先用 AI 构思本章'); return; }
        const done = entry.chapter.scenesDone || 0;
        openModal('按场写',
            '<div class="ns-step-list">' + scenes.map((scene, i) => '<button type="button" class="ns-btn ns-btn-ghost ns-scene-btn' + (i === done ? ' is-next' : '')
                + '" data-scene="' + i + '">' + (i < done ? '✓ ' : '') + escapeHtml(scene.slice(0, 60)) + '</button>').join('') + '</div>',
            '<button type="button" class="ns-btn ns-btn-ghost" id="m-close">关闭</button>', (body, foot) => {
                foot.querySelector('#m-close').onclick = closeModal;
                body.onclick = (e) => {
                    const btn = e.target.closest('[data-scene]');
                    if (!btn) return;
                    closeModal();
                    const index = Number(btn.dataset.scene);
                    runAI('scene', { scene: scenes[index], sceneIndex: index });
                };
            });
    }

    function setEditorBusy(busy) {
        isGenerating = busy;
        const editor = $('#ns-editor');
        if (editor) editor.readOnly = busy;
        const bar = $('#ns-stream-bar');
        if (bar) bar.hidden = !busy;
        const reviseBtn = $('#ns-revise-btn');
        if (reviseBtn) reviseBtn.disabled = busy;
        document.querySelectorAll('.ns-ai-actions .ns-chip').forEach(btn => {
            if (btn.id === 'ns-undo-btn') return;
            btn.disabled = busy;
        });
    }

    async function streamIntoEditor({ book, chapter, messages, baseText = '', tailText = '', sceneIndex, successToast }) {
        if (isGenerating) return;
        const editor = $('#ns-editor');
        const statusEl = $('#ns-stream-status');
        const stopBtn = $('#ns-stream-stop');
        const previous = chapter.content || '';

        setEditorBusy(true);
        let stopped = false;
        let streamed = '';
        stopBtn.disabled = false;
        stopBtn.onclick = () => {
            stopped = true;
            AI.stop();
            stopBtn.disabled = true;
            statusEl.textContent = '正在停止…';
        };
        statusEl.textContent = '正在联系模型…';

        try {
            const full = await AI.streamChat(messages, (chunk) => {
                streamed += chunk;
                const cleanLive = streamed.split('===说明===')[0];
                editor.value = baseText + cleanLive + tailText;
                if (!tailText) editor.scrollTop = editor.scrollHeight;
            }, (m) => {
                if (stopped) return;
                if (m.received) statusEl.textContent = '正在写入 · 已生成 ' + m.received + ' 字';
                else if (m.phase === 'thinking') statusEl.textContent = '正在构思 · ' + m.elapsed + ' 秒';
                else statusEl.textContent = '等待模型响应 · ' + m.elapsed + ' 秒';
            });
            const finalBody = AI.parseNotes(full || streamed).body;
            if (!finalBody) {
                editor.value = previous;
                toast('模型没有返回正文，请重试');
                return;
            }
            W.checkpoint(chapter, 'AI 写作前');
            chapter.content = baseText + finalBody + tailText;
            editor.value = chapter.content;
            chapter.summaryStale = true;
            $('#ns-finalize-btn').textContent = chapter.finalized ? '更新定稿' : '本章定稿';
            if (typeof sceneIndex === 'number') chapter.scenesDone = Math.max(chapter.scenesDone || 0, sceneIndex + 1);
            $('#ns-undo-btn').disabled = false;
            renderTopbar();
            await S.saveBook(book);
            autoSummarize(book, chapter);
            toast(successToast || '已写入正文并自动保存');
        } catch (err) {
            const partialBody = AI.parseNotes(streamed).body;
            if ((stopped || err?.name === 'AbortError') && partialBody) {
                W.checkpoint(chapter, 'AI 写作前');
                chapter.content = baseText + partialBody + tailText;
                editor.value = chapter.content;
                chapter.summaryStale = true;
                $('#ns-undo-btn').disabled = false;
                renderTopbar();
                await S.saveBook(book);
                toast('已停止生成，已保留已写内容');
            } else {
                editor.value = previous;
                toast(stopped || err?.name === 'AbortError' ? '已停止生成' : (err?.message || '生成失败'));
            }
        } finally {
            setEditorBusy(false);
        }
    }

    async function openPresetEditorModal(editing) {
        const isEdit = Boolean(editing && !editing.builtin);
        const target = editing || { id: '', name: '', summary: '', systemPrompt: '', postPrompt: '' };
        openModal(
            isEdit ? `编辑写作预设 · ${target.name}` : '新建自定义写作预设',
            `
                <div class="ns-field">
                    <label>预设名称</label>
                    <input type="text" id="np-edit-name" class="ns-input" placeholder="例如：高张力群像 / 心理微描写风格" value="${escapeHtml(target.name || '')}" />
                </div>
                <div class="ns-field">
                    <label>简短备注（选填）</label>
                    <input type="text" id="np-edit-summary" class="ns-input" placeholder="一句话说明适用题材或文风" value="${escapeHtml(target.summary || '')}" />
                </div>
                <div class="ns-field">
                    <label>前置系统指令（每次写作、细纲、润色最先发送给模型）</label>
                    <textarea id="np-edit-sys" class="ns-textarea" rows="5" placeholder="留空则沿用默认长篇主笔设定。你可以填写自定义视角、节奏、描写原则或合规写作指令...">${escapeHtml(target.systemPrompt || '')}</textarea>
                </div>
                <div class="ns-field">
                    <label>结尾附加指令（贴在每次写作提示词末尾强化）</label>
                    <textarea id="np-edit-post" class="ns-textarea" rows="4" placeholder="选填，例如文风约束、禁词提醒或输出格式要求...">${escapeHtml(target.postPrompt || '')}</textarea>
                </div>
            `,
            `<button type="button" class="ns-btn ns-btn-ghost" id="np-edit-back">返回列表</button>
             <button type="button" class="ns-btn ns-btn-primary" id="np-edit-save">保存并立即启用</button>`,
            (body, foot) => {
                foot.querySelector('#np-edit-back').onclick = () => openPresetModal('presets');
                foot.querySelector('#np-edit-save').onclick = () => {
                    const name = (body.querySelector('#np-edit-name')?.value || '').trim();
                    const summary = (body.querySelector('#np-edit-summary')?.value || '').trim();
                    const systemPrompt = (body.querySelector('#np-edit-sys')?.value || '').trim();
                    const postPrompt = (body.querySelector('#np-edit-post')?.value || '').trim();
                    if (!name) return toast('请先填一个预设名称');
                    if (!systemPrompt && !postPrompt) return toast('前置指令和结尾附加指令请至少填写一项');
                    AI.presets.upsert({
                        id: isEdit ? target.id : undefined,
                        name,
                        summary,
                        systemPrompt,
                        postPrompt
                    }, true);
                    refreshPresetBtnState();
                    toast(`已保存并启用预设「${name}」`);
                    openPresetModal('presets');
                };
            }
        );
    }

    async function openImportMyRPPresetModal() {
        const entries = await AI.presets.readMyRPPresets();
        if (!entries.length) {
            return toast('暂时没在 MyRP 主界面读取到可导入的预设，请先去侧边栏「预设」里添加，或使用 JSON 导入');
        }
        openModal(
            '从 MyRP 预设库一键导入',
            `
                <p class="ns-muted">勾选你想复用进「小说工坊」的预设条目，系统会按身份自动整理为前置指令与结尾强化指令（仅保存在本机）。</p>
                <div class="ns-field">
                    <label>生成的小说预设名称</label>
                    <input type="text" id="np-myrp-name" class="ns-input" value="从 MyRP 导入的预设" />
                </div>
                <div class="ns-field">
                    <label>选择要合并导入的条目（共 ${entries.length} 条）</label>
                    <div style="display:grid;gap:7px;max-height:240px;overflow:auto;">
                        ${entries.map((e, i) => `
                            <label style="display:flex;align-items:flex-start;gap:8px;padding:8px 9px;border-radius:9px;background:rgba(128,128,128,0.08);">
                                <input type="checkbox" class="np-myrp-pick" value="${i}" ${e.enabled ? 'checked' : ''} style="margin-top:3px;" />
                                <div style="min-width:0;flex:1;">
                                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                        <strong>${escapeHtml(e.name)}</strong>
                                        <span class="ns-muted" style="font-size:11px;">[${escapeHtml(e.role)}]${e.enabled ? ' · 主界面已开启' : ''}</span>
                                    </div>
                                    <div class="ns-muted" style="font-size:12px;word-break:break-all;">${escapeHtml(e.content.slice(0, 90))}${e.content.length > 90 ? '…' : ''}</div>
                                </div>
                            </label>`).join('')}
                    </div>
                </div>
            `,
            `<button type="button" class="ns-btn ns-btn-ghost" id="np-myrp-back">返回</button>
             <button type="button" class="ns-btn ns-btn-primary" id="np-myrp-go">确认导入并启用</button>`,
            (body, foot) => {
                foot.querySelector('#np-myrp-back').onclick = () => openPresetModal('presets');
                foot.querySelector('#np-myrp-go').onclick = () => {
                    const pickedIdx = new Set([...body.querySelectorAll('.np-myrp-pick:checked')].map(x => Number(x.value)));
                    const chosen = entries.filter((_, i) => pickedIdx.has(i));
                    if (!chosen.length) return toast('请至少勾选 1 条预设');
                    const name = (body.querySelector('#np-myrp-name')?.value || '').trim();
                    const { preset } = AI.presets.importFromMyRP(chosen, name);
                    refreshPresetBtnState();
                    toast(`已导入并启用「${preset.name}」`);
                    openPresetModal('presets');
                };
            }
        );
    }

    function openAdultConfirmModal(book, onDone) {
        openModal(
            '确认开启本书 R18 创作模式',
            `
                <div class="ns-adult-box">
                    <strong>即将为《${escapeHtml(book?.title || '当前作品')}》开启成人向创作模式</strong>
                    <p class="ns-muted" style="margin-top:4px;line-height:1.65;">
                        开启后，AI 会在本书的正文续写、成章与润色阶段解除常规保守过滤，按你的剧情与人物关系自然描写成熟情感和亲密情节。
                    </p>
                    <ul class="ns-muted" style="margin:6px 0 0;padding-left:18px;line-height:1.65;">
                        <li>请确认你已年满当地法定的成年年龄。</li>
                        <li>本设置仅针对当前这一本书保存在本地，不影响其他书籍。</li>
                        <li>系统不预置任何露骨描写模板，下方规则槽位完全留白由你按需自填。</li>
                    </ul>
                </div>
            `,
            `<button type="button" class="ns-btn ns-btn-ghost" id="np-adult-cancel">取消</button>
             <button type="button" class="ns-btn ns-btn-primary" id="np-adult-confirm">确认已成年并开启</button>`,
            (body, foot) => {
                foot.querySelector('#np-adult-cancel').onclick = () => openPresetModal('adult');
                foot.querySelector('#np-adult-confirm').onclick = async () => {
                    const prev = AI.adult.normalize(book);
                    book.adultMode = { enabled: true, customRules: prev.customRules };
                    await S.saveBook(book);
                    refreshPresetBtnState();
                    toast('已开启本书 R18 创作模式');
                    if (typeof onDone === 'function') onDone();
                    else openPresetModal('adult');
                };
            }
        );
    }

    function openPresetModal(initialTab = 'guardrails') {
        let activeTab = ['guardrails', 'presets', 'adult'].includes(initialTab) ? initialTab : 'guardrails';
        let editingGuardId = '';

        const renderModalContent = () => {
            const { state, preset: active } = AI.presets.getActive();
            const book = getBook();
            const guardList = AI.guardrails ? AI.guardrails.load() : [];
            const guardOn = guardList.filter(x => x.enabled).length;
            const guardChars = guardList.filter(x => x.enabled).reduce((sum, x) => sum + x.text.trim().length, 0);
            const adultInfo = AI.adult && book ? AI.adult.normalize(book) : { enabled: false, customRules: '' };

            const tabNav = `
                <div class="ns-preset-tabs" role="tablist">
                    <button type="button" role="tab" class="${activeTab === 'guardrails' ? 'is-active' : ''}" data-ptab="guardrails">
                        写作防雷 <small>${guardOn}/${guardList.length}</small>
                    </button>
                    <button type="button" role="tab" class="${activeTab === 'presets' ? 'is-active' : ''}" data-ptab="presets">
                        主笔预设
                    </button>
                    <button type="button" role="tab" class="${activeTab === 'adult' ? 'is-active' : ''}" data-ptab="adult">
                        分级与 R18${adultInfo.enabled ? ' <span class="ns-r18-badge">ON</span>' : ''}
                    </button>
                </div>
            `;

            let tabBody = '';
            if (activeTab === 'guardrails') {
                tabBody = `
                    <div class="ns-row-between" style="flex-wrap:wrap;gap:6px;">
                        <span class="ns-muted">当前启用 ${guardOn}/${guardList.length} 条（约 ${guardChars} 字，精简防 AI 味）</span>
                        <button type="button" class="ns-link-btn" id="ng-reset-all">全部恢复默认</button>
                    </div>
                    <div style="display:grid;gap:8px;max-height:330px;overflow:auto;">
                        ${guardList.map(g => {
                            const isEditing = editingGuardId === g.id;
                            return `
                                <div class="ns-guard-card" data-ng-id="${escapeHtml(g.id)}">
                                    <div class="ns-row-between" style="gap:8px;">
                                        <div style="min-width:0;">
                                            <strong style="font-size:13px;">${escapeHtml(g.name)}</strong>
                                            ${g.isModified ? '<span class="ns-tag" style="margin-left:5px;">已微调</span>' : ''}
                                            <div class="ns-muted" style="font-size:11.5px;">${escapeHtml(g.desc)}</div>
                                        </div>
                                        <div class="ns-btn-group">
                                            <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-ng-edit="${escapeHtml(g.id)}">${isEditing ? '收起' : '微调'}</button>
                                            <label class="ns-switch" title="启用或关闭这条准则">
                                                <input type="checkbox" data-ng-toggle="${escapeHtml(g.id)}" ${g.enabled ? 'checked' : ''} />
                                                <span class="ns-switch-track"></span>
                                            </label>
                                        </div>
                                    </div>
                                    ${isEditing ? `
                                        <div class="ns-guard-edit">
                                            <textarea class="ns-textarea" rows="3" id="ng-text-${escapeHtml(g.id)}">${escapeHtml(g.text)}</textarea>
                                            <div class="ns-row-between">
                                                <button type="button" class="ns-link-btn" data-ng-reset="${escapeHtml(g.id)}">恢复默认</button>
                                                <button type="button" class="ns-btn ns-btn-primary ns-btn-xs" data-ng-save="${escapeHtml(g.id)}">保存条目</button>
                                            </div>
                                        </div>
                                    ` : ''}
                                </div>
                            `;
                        }).join('')}
                    </div>
                `;
            } else if (activeTab === 'presets') {
                const standalone = AI.isStandalone();
                tabBody = `
                    <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer;">
                        <input type="checkbox" id="np-enabled-toggle" ${state.enabled ? 'checked' : ''} />
                        <span>写作、构思与润色时启用当前预设（当前：${escapeHtml(active?.name || '默认长篇主笔')}）</span>
                    </label>
                    <p class="ns-muted" style="margin-top:-2px;">每本书自带的文风与写作规则依然保留；这里配置的预设会作用于系统级指令与结尾强化。</p>
                    <div class="ns-btn-group" style="flex-wrap:wrap;">
                        <button type="button" class="ns-btn ns-btn-primary ns-btn-xs" id="np-new-btn">＋ 新建预设</button>
                        ${standalone ? '' : '<button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" id="np-import-myrp-btn">从 MyRP 预设库导入</button>'}
                        <label class="ns-btn ns-btn-ghost ns-btn-xs" style="cursor:pointer;">
                            导入 JSON
                            <input type="file" id="np-import-json" accept=".json,application/json" hidden />
                        </label>
                        <button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" id="np-export-json">导出自定义</button>
                    </div>
                    <div id="np-preset-list" style="display:grid;gap:8px;max-height:280px;overflow:auto;">
                        ${state.items.map(item => {
                            const isCur = state.activeId === item.id;
                            return `
                                <div class="ns-panel-card" data-np-id="${escapeHtml(item.id)}" style="gap:6px;padding:10px 12px;border:1px solid ${isCur ? 'var(--ns-accent, #9c5a2b)' : 'var(--ns-border)'};">
                                    <div class="ns-row-between" style="gap:8px;flex-wrap:wrap;">
                                        <div style="min-width:0;">
                                            <strong style="font-size:13.5px;">${escapeHtml(item.name)}</strong>
                                            <span class="ns-muted" style="font-size:11px;margin-left:6px;">${item.builtin ? '内置' : '自定义'}${isCur ? ' · 使用中' : ''}</span>
                                        </div>
                                        <div class="ns-btn-group">
                                            ${isCur ? '' : `<button type="button" class="ns-btn ns-btn-primary ns-btn-xs" data-np-act="use">启用</button>`}
                                            ${item.builtin ? `<button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-np-act="dup">复制一份去改</button>` : `<button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" data-np-act="edit">编辑</button>`}
                                            ${item.builtin ? '' : `<button type="button" class="ns-btn ns-btn-danger ns-btn-xs" data-np-act="del">删除</button>`}
                                        </div>
                                    </div>
                                    ${item.summary ? `<div class="ns-muted" style="font-size:12px;">${escapeHtml(item.summary)}</div>` : ''}
                                    <div class="ns-muted" style="font-size:11.5px;opacity:0.78;">前置：${escapeHtml((item.systemPrompt || '（默认）').slice(0, 60))}${(item.systemPrompt || '').length > 60 ? '…' : ''}${item.postPrompt ? ' ｜ 结尾：' + escapeHtml(item.postPrompt.slice(0, 45)) + (item.postPrompt.length > 45 ? '…' : '') : ''}</div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                `;
            } else {
                tabBody = `
                    <div class="ns-adult-box">
                        <div class="ns-row-between" style="gap:8px;">
                            <div>
                                <strong style="font-size:13.5px;">开启本书 R18 创作模式</strong>
                                <div class="ns-muted" style="font-size:11.5px;">当前作品：《${escapeHtml(book?.title || '未命名作品')}》（按单本书籍独立记录）</div>
                            </div>
                            <label class="ns-switch" title="开启或关闭本书 R18 创作模式">
                                <input type="checkbox" id="np-adult-toggle" ${adultInfo.enabled ? 'checked' : ''} />
                                <span class="ns-switch-track"></span>
                            </label>
                        </div>
                        <p class="ns-muted" style="margin-top:6px;line-height:1.6;">
                            系统默认关闭且不预置任何成人描写文案。开启时需要确认成年人声明；关闭可随时一键关掉。
                        </p>
                    </div>
                    ${adultInfo.enabled ? `
                        <div class="ns-field">
                            <div class="ns-row-between">
                                <label for="np-adult-rules">本书成人向写作规则（自定义留空槽位）</label>
                                <span class="ns-muted" id="np-adult-count" style="font-size:11px;">${adultInfo.customRules.trim().length} 字</span>
                            </div>
                            <p class="ns-muted" style="margin:0 0 4px;line-height:1.55;">
                                留空时仅声明成年向虚构创作；填写后仅作用于本书的正文续写、成章与润色，不会串入大纲、摘要和读者评论。
                            </p>
                            <textarea id="np-adult-rules" class="ns-textarea" rows="5" placeholder="例如：侧重情感推拉与氛围描写，保持人物性格一致与节奏连贯，不突兀说教或打断情绪…">${escapeHtml(adultInfo.customRules)}</textarea>
                            <div class="ns-row-between" style="margin-top:4px;">
                                <button type="button" class="ns-link-btn" id="np-adult-clear">清空规则</button>
                                <button type="button" class="ns-btn ns-btn-primary ns-btn-xs" id="np-adult-save">保存规则</button>
                            </div>
                        </div>
                    ` : `
                        <div class="ns-panel-card" style="background:var(--ns-surface);text-align:center;">
                            <p class="ns-muted" style="margin:6px 0;">开启上方开关后，此处会展开本书专属的「成人向写作规则」留空编辑框，完全由你自定义写法与尺度边界。</p>
                        </div>
                    `}
                `;
            }

            openModal(
                '写作预设与分级',
                tabNav + tabBody,
                `<button type="button" class="ns-btn ns-btn-primary" id="np-close">完成</button>`,
                (body, foot) => {
                    foot.querySelector('#np-close').onclick = closeModal;
                    body.querySelectorAll('[data-ptab]').forEach(btn => {
                        btn.addEventListener('click', () => {
                            activeTab = btn.dataset.ptab;
                            renderModalContent();
                        });
                    });

                    if (activeTab === 'guardrails') {
                        body.querySelector('#ng-reset-all').addEventListener('click', () => {
                            AI.guardrails.resetAll();
                            editingGuardId = '';
                            refreshPresetBtnState();
                            toast('已全部恢复为默认准则');
                            renderModalContent();
                        });
                        body.querySelectorAll('[data-ng-toggle]').forEach(chk => {
                            chk.addEventListener('change', (e) => {
                                AI.guardrails.setEnabled(chk.dataset.ngToggle, e.target.checked);
                                refreshPresetBtnState();
                                renderModalContent();
                            });
                        });
                        body.querySelectorAll('[data-ng-edit]').forEach(btn => {
                            btn.addEventListener('click', () => {
                                const id = btn.dataset.ngEdit;
                                editingGuardId = editingGuardId === id ? '' : id;
                                renderModalContent();
                            });
                        });
                        body.querySelectorAll('[data-ng-save]').forEach(btn => {
                            btn.addEventListener('click', () => {
                                const id = btn.dataset.ngSave;
                                const ta = body.querySelector('#ng-text-' + id);
                                AI.guardrails.setText(id, ta ? ta.value : '');
                                editingGuardId = '';
                                refreshPresetBtnState();
                                toast('已保存写作准则');
                                renderModalContent();
                            });
                        });
                        body.querySelectorAll('[data-ng-reset]').forEach(btn => {
                            btn.addEventListener('click', () => {
                                AI.guardrails.reset(btn.dataset.ngReset);
                                refreshPresetBtnState();
                                toast('已恢复默认文案');
                                renderModalContent();
                            });
                        });
                    } else if (activeTab === 'presets') {
                        body.querySelector('#np-enabled-toggle').addEventListener('change', (e) => {
                            AI.presets.setEnabled(e.target.checked);
                            refreshPresetBtnState();
                            renderModalContent();
                        });
                        body.querySelector('#np-new-btn').addEventListener('click', () => openPresetEditorModal(null));
                        const myrpBtn = body.querySelector('#np-import-myrp-btn');
                        if (myrpBtn) myrpBtn.addEventListener('click', openImportMyRPPresetModal);
                        body.querySelector('#np-export-json').addEventListener('click', () => {
                            S.exportFile('novel-writing-presets.json', AI.presets.exportJson(), 'application/json;charset=utf-8');
                            toast('已导出小说自定义写作预设');
                        });
                        body.querySelector('#np-import-json').addEventListener('change', async (e) => {
                            const f = e.target.files && e.target.files[0];
                            if (!f) return;
                            try {
                                const txt = await f.text();
                                const res = AI.presets.importJson(txt);
                                refreshPresetBtnState();
                                toast(`成功导入 ${res.length} 条预设`);
                                renderModalContent();
                            } catch (err) {
                                toast(err.message || '导入失败');
                            }
                        });
                        body.querySelector('#np-preset-list').addEventListener('click', (e) => {
                            const actBtn = e.target.closest('[data-np-act]');
                            const card = e.target.closest('[data-np-id]');
                            if (!actBtn || !card) return;
                            const id = card.dataset.npId;
                            const act = actBtn.dataset.npAct;
                            const curState = AI.presets.load();
                            const item = curState.items.find(x => x.id === id);
                            if (!item) return;
                            if (act === 'use') {
                                AI.presets.setActive(id);
                                refreshPresetBtnState();
                                toast(`已切换预设：${item.name}`);
                                renderModalContent();
                            } else if (act === 'dup') {
                                const { preset } = AI.presets.duplicate(id);
                                refreshPresetBtnState();
                                if (preset) openPresetEditorModal(preset);
                            } else if (act === 'edit') {
                                openPresetEditorModal(item);
                            } else if (act === 'del') {
                                AI.presets.remove(id);
                                refreshPresetBtnState();
                                toast('已删除自定义预设');
                                renderModalContent();
                            }
                        });
                    } else if (book) {
                        const toggle = body.querySelector('#np-adult-toggle');
                        toggle.addEventListener('change', async (e) => {
                            if (e.target.checked) {
                                e.target.checked = false;
                                openAdultConfirmModal(book, () => openPresetModal('adult'));
                                return;
                            }
                            const prev = AI.adult.normalize(book);
                            book.adultMode = { enabled: false, customRules: prev.customRules };
                            await S.saveBook(book);
                            refreshPresetBtnState();
                            toast('已关闭本书 R18 创作模式');
                            renderModalContent();
                        });
                        const rulesTa = body.querySelector('#np-adult-rules');
                        const countEl = body.querySelector('#np-adult-count');
                        if (rulesTa) {
                            rulesTa.addEventListener('input', () => {
                                book.adultMode = { enabled: true, customRules: rulesTa.value };
                                if (countEl) countEl.textContent = rulesTa.value.trim().length + ' 字';
                                scheduleSave();
                            });
                            body.querySelector('#np-adult-save').addEventListener('click', async () => {
                                book.adultMode = { enabled: true, customRules: rulesTa.value.trim() };
                                await S.saveBook(book);
                                toast('已保存本书成人向写作规则');
                                renderModalContent();
                            });
                            body.querySelector('#np-adult-clear').addEventListener('click', async () => {
                                rulesTa.value = '';
                                book.adultMode = { enabled: true, customRules: '' };
                                await S.saveBook(book);
                                toast('已清空自定义规则（仍保留成年向分级声明）');
                                renderModalContent();
                            });
                        }
                    }
                }
            );
        };
        renderModalContent();
    }

    async function openMemoryModal() {
        const { book, flat, idx, entry } = getCurrentChapterEntry();
        if (!book) return;
        const cfg = Memory.loadConfig();
        const stats = await Memory.cacheStats();
        const volCount = (book.volumes || []).length;
        const volDone = (book.volumes || []).filter(v => String(v.summary || '').trim()).length;
        const chCount = flat.length;
        const chDone = flat.filter(x => x.chapter.summary && !x.chapter.summaryStale).length;
        const charWithState = (book.lore || []).filter(x => x.category === 'character' && x.state).length;
        const openPlots = (book.lore || []).filter(x => x.category === 'plot' && x.status && x.status !== 'resolved').length;

        openModal('长期记忆与向量检索',
            '<div class="ns-panel-card" style="gap:4px;">'
            + '<strong style="font-size:13px;">本书四层记忆体检</strong>'
            + '<div class="ns-muted">① 全书主线/规则：' + (book.premise ? '已写主线' : '未写主线') + ' · ' + ((book.rules || []).length) + ' 条规则</div>'
            + '<div class="ns-muted">② 分卷大事记：' + volDone + ' / ' + volCount + ' 卷（大纲页可一键总结）</div>'
            + '<div class="ns-muted">③ 章节摘要：' + chDone + ' / ' + chCount + ' 章 · 人物状态 ' + charWithState + ' 条 · 未收伏笔 ' + openPlots + ' 条</div>'
            + '<div class="ns-muted">④ 远期片段回忆：当前模式「' + (cfg.vectorEnabled && cfg.embeddingModel ? '向量语义召回' : '轻量关键词召回') + '」 · 本地缓存 ' + stats.count + ' 条向量</div>'
            + '</div>'
            + '<label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer;">'
            + '<input type="checkbox" id="mem-vec-on"' + (cfg.vectorEnabled ? ' checked' : '') + ' /> 启用向量记忆（语义召回，防字面不重合漏回忆）</label>'
            + '<p class="ns-muted" style="margin-top:-4px;">注：历史片段仅作细节参考；若与最新人物状态/设定集冲突，系统会强制以最新状态为准，防止吃设定。</p>'
            + '<div class="ns-field"><label>向量模型名（Embedding）</label><input type="text" id="mem-model" class="ns-input" placeholder="如：text-embedding-3-small / BAAI/bge-m3" value="' + escapeHtml(cfg.embeddingModel) + '" /></div>'
            + '<div class="ns-field"><label>独立向量接口地址（选填，留空复用当前写作接口）</label><input type="url" id="mem-url" class="ns-input" placeholder="留空则自动使用当前写作接口" value="' + escapeHtml(cfg.embeddingApiUrl) + '" /></div>'
            + '<div class="ns-field"><label>独立向量 API 密钥（选填，留空复用当前写作密钥）</label><input type="password" id="mem-key" class="ns-input" placeholder="留空则自动使用当前写作密钥" value="' + escapeHtml(cfg.embeddingApiKey) + '" /></div>'
            + '<div class="ns-field"><label>每次最多召回远期片段条数（1~6）</label><input type="number" min="1" max="6" id="mem-topk" class="ns-input" value="' + cfg.topK + '" /></div>'
            + '<div class="ns-btn-group" style="flex-wrap:wrap;">'
            + '<button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" id="mem-index-btn">✦ 为本书建立/更新向量索引</button>'
            + '<button type="button" class="ns-btn ns-btn-ghost ns-btn-xs" id="mem-clear-btn">清空向量缓存</button>'
            + '</div>'
            + '<div class="ns-field" style="border-top:1px dashed var(--ns-border);padding-top:8px;">'
            + '<div class="ns-row-between"><label>记忆命中测试（留空默认用当前章结尾）</label><button type="button" class="ns-link-btn" id="mem-test-btn">试查召回结果</button></div>'
            + '<input type="text" id="mem-test-q" class="ns-input" placeholder="例如：他回到旧宅寻找那把断剑…" />'
            + '<div class="ns-notes" id="mem-test-out" hidden></div>'
            + '</div>'
            + '<p class="ns-muted" id="mem-status" role="status"></p>',
            '<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">关闭</button>'
            + '<button type="button" class="ns-btn ns-btn-primary" id="m-save">保存设置</button>',
            (body, foot) => {
                const statusEl = body.querySelector('#mem-status');
                const readForm = () => ({
                    vectorEnabled: body.querySelector('#mem-vec-on').checked,
                    embeddingModel: body.querySelector('#mem-model').value,
                    embeddingApiUrl: body.querySelector('#mem-url').value,
                    embeddingApiKey: body.querySelector('#mem-key').value,
                    topK: Number(body.querySelector('#mem-topk').value) || 3
                });
                foot.querySelector('#m-cancel').onclick = closeModal;
                foot.querySelector('#m-save').onclick = () => {
                    Memory.saveConfig(readForm());
                    closeModal();
                    toast('长期记忆设置已保存');
                };
                body.querySelector('#mem-index-btn').onclick = async () => {
                    const saved = Memory.saveConfig(readForm());
                    if (!saved.embeddingModel) { statusEl.textContent = '请先填写向量模型名'; return; }
                    statusEl.textContent = '正在为全书建立向量索引…';
                    try {
                        const res = await Memory.indexBook(book, AI.getConfig(), (d, t) => {
                            statusEl.textContent = '正在向量化：' + d + ' / ' + t + ' 段…';
                        });
                        const st = await Memory.cacheStats();
                        statusEl.textContent = res.total ? ('已完成！本书共索引 ' + res.total + ' 段（本地累计缓存 ' + st.count + ' 条）') : '本书暂时还没有足够的正文可供索引';
                    } catch (err) {
                        statusEl.textContent = err?.message || '建立向量索引失败';
                    }
                };
                body.querySelector('#mem-clear-btn').onclick = async () => {
                    await Memory.clearCache();
                    statusEl.textContent = '已清空本地向量缓存';
                };
                body.querySelector('#mem-test-btn').onclick = async () => {
                    Memory.saveConfig(readForm());
                    const out = body.querySelector('#mem-test-out');
                    const q = body.querySelector('#mem-test-q').value.trim();
                    out.hidden = false;
                    out.textContent = '正在检索记忆…';
                    const res = await Memory.retrieveMemory({
                        book, flatChapters: flat, currentIdx: idx, chapter: entry?.chapter,
                        extraQuery: q, mainApiCfg: AI.getConfig()
                    });
                    const head = '检索方式：' + (res.mode === 'vector' ? '向量语义召回' : '轻量关键词召回')
                        + (res.fallbackReason ? '（回退原因：' + res.fallbackReason + '）' : '');
                    if (!res.hits.length) {
                        out.textContent = head + '\n暂未命中远期历史片段（前面章节较少或暂无强相关片段）。';
                    } else {
                        out.textContent = head + '\n' + res.hits.map((h, i) =>
                            (i + 1) + '. [' + h.chapterTitle + ' · 相关度 ' + (res.mode === 'vector' ? h.score.toFixed(2) : h.score) + '] ' + h.text.slice(0, 90) + '…'
                        ).join('\n');
                    }
                };
            });
    }

    async function runFeedbackRevise() {
        if (isGenerating) return;
        const { book, flat, idx, entry } = getCurrentChapterEntry();
        if (!book || !entry) return;
        const chapter = entry.chapter;
        const previous = chapter.content || '';
        if (!previous.trim()) { toast('当前章节还没有正文'); return; }
        const hintEl = $('#ns-ai-hint');
        const feedback = (hintEl.value || '').trim();
        if (!feedback) {
            toast('先在框里写下修改意见（选中一段可只改那段）');
            hintEl.focus();
            return;
        }
        const editor = $('#ns-editor');
        const from = editor.selectionStart;
        const to = editor.selectionEnd;
        const selected = to > from ? previous.slice(from, to) : '';
        const context = writingContext(book, flat, idx);
        const mem = await Memory.retrieveMemory({ book: context.book, flatChapters: context.flat, currentIdx: idx, chapter, extraQuery: feedback, mainApiCfg: AI.getConfig() });
        if (getCurrentChapterEntry().entry?.chapter !== chapter || chapter.content !== previous) return;
        const base = AI.buildMessages('continue', { book: context.book, flatChapters: context.flat, currentIdx: idx, chapter, withNotes: false, memoryBlock: mem.block });
        const messages = AI.reviseMessages(base, previous, feedback, selected, '');
        const baseText = selected ? previous.slice(0, from) : '';
        const tailText = selected ? previous.slice(to) : '';
        if (isGenerating) return;
        hintEl.value = '';
        streamIntoEditor({
            book, chapter, messages, baseText, tailText,
            successToast: selected ? '已按意见修改选中片段' : '已按意见修改本章'
        });
    }

    async function runAI(action, override = {}) {
        if (isGenerating) return;
        const { book, flat, idx, entry } = getCurrentChapterEntry();
        if (!book || (!entry && action !== 'outline')) return;
        const chapter = entry?.chapter;
        const previous = chapter?.content || '';
        const editor = $('#ns-editor');
        const from = editor.selectionStart;
        const to = editor.selectionEnd;
        const selected = to > from ? previous.slice(from, to) : '';
        const needsContent = ['expand', 'polish', 'summary'].includes(action);
        if (needsContent && !previous.trim()) { toast('当前章节还没有正文'); return; }

        const hint = override.hint ?? ($('#ns-ai-hint').value || '').trim();
        const targetLen = override.targetLen ?? (['continue', 'draft', 'scene'].includes(action) ? readTargetLength() : 1200);
        if (targetLen === null) return;
        const titles = { continue: '续写', draft: '按细纲写', scene: '按场写', expand: '局部扩写', polish: '文风润色', summary: '生成摘要', outline: '构思主线大纲', chapterPlan: '构思本章细纲' };
        const writesProse = ['continue', 'draft', 'scene'].includes(action);
        const context = writingContext(book, flat, idx);
        let memoryBlock = '';
        if (writesProse || action === 'chapterPlan') {
            const mem = await Memory.retrieveMemory({
                book: context.book, flatChapters: context.flat, currentIdx: idx, chapter,
                extraQuery: [hint, override.scene].filter(Boolean).join('\n'),
                mainApiCfg: AI.getConfig()
            });
            if (getCurrentChapterEntry().entry?.chapter !== chapter || chapter.content !== previous) return;
            memoryBlock = mem.block;
        }
        const opts = { book: context.book, flatChapters: context.flat, currentIdx: idx, chapter, selectedText: selected, hint, targetLen, scene: override.scene, withNotes: !writesProse && action !== 'summary', memoryBlock };

        if (writesProse) {
            const baseText = (action === 'continue' || action === 'scene') && previous.trimEnd()
                ? previous.trimEnd() + '\n\n'
                : '';
            streamIntoEditor({
                book,
                chapter,
                messages: AI.buildMessages(action, opts),
                baseText,
                tailText: '',
                sceneIndex: action === 'scene' ? override.sceneIndex : undefined,
                successToast: titles[action] + '完成，已自动保存'
            });
            return;
        }

        const original = action === 'summary' ? chapter.summary : action === 'outline' ? book.premise
            : action === 'chapterPlan' ? chapter.outline : previous;
        openCandidate({
            title: titles[action], book, action, notes: opts.withNotes,
            messages: action === 'summary'
                ? [{ role: 'system', content: '你是小说编辑。只写基于提供正文的事实。' }, { role: 'user', content: chapter.title + '\n\n' + previous.slice(-8000) }]
                : AI.buildMessages(action, opts),
            run: action === 'summary' ? meta => AI.summarizeChapter(previous, chapter.title, meta) : null,
            accept: async (value) => {
                if (action === 'outline') {
                    if (book.premise !== original) return '主线大纲已修改，请重新生成。';
                    book.premise = value;
                } else if (action === 'chapterPlan') {
                    if (chapter.outline !== original) return '本章细纲已修改，请重新生成。';
                    chapter.outline = value;
                    chapter.scenesDone = 0;
                } else if (action === 'summary') {
                    if (chapter.content !== previous || chapter.summary !== original) return '章节已修改，请重新生成摘要。';
                    chapter.summary = value;
                    chapter.summaryStale = false;
                } else {
                    if (chapter.content !== previous) return '正文已修改，请重新生成。';
                    W.checkpoint(chapter, '采用 AI 改稿前');
                    if ((action === 'expand' || action === 'polish') && selected) {
                        chapter.content = previous.slice(0, from) + value + previous.slice(to);
                    } else if (action === 'expand') {
                        chapter.content = previous.slice(0, Math.max(0, previous.trimEnd().length - 1200)) + value;
                    } else chapter.content = value;
                    chapter.summaryStale = true;
                }
                await S.saveBook(book);
                if (chapter && action !== 'summary' && action !== 'outline' && action !== 'chapterPlan') autoSummarize(book, chapter);
                return '';
            }
        });
    }

    function runArcEdit(key) {
        if (isGenerating) return;
        const { book, flat, idx, entry } = getCurrentChapterEntry();
        const before = (book.arc || {})[key] || '';
        openCandidate({
            title: 'AI 改' + AI.ARC_LABELS[key], book, action: 'arc', notes: true,
            messages: AI.buildMessages('arc', { book, flatChapters: flat, currentIdx: idx, chapter: entry?.chapter, arcKey: key, withNotes: true }),
            accept: async (value) => {
                if (((book.arc || {})[key] || '') !== before) return '这一项已被修改，请重新生成。';
                book.arc = { ...(book.arc || {}), [key]: value };
                await S.saveBook(book);
                return '';
            }
        });
    }

    function runLoreEdit(item) {
        if (isGenerating) return;
        const { book, flat, idx, entry } = getCurrentChapterEntry();
        const before = item.content;
        openCandidate({
            title: 'AI 改设定：' + (item.name || ''), book, action: 'loreEdit', notes: true,
            messages: AI.buildMessages('loreEdit', { book, flatChapters: flat, currentIdx: idx, chapter: entry?.chapter, loreItem: item, withNotes: true }),
            accept: async (value) => {
                if (item.content !== before) return '这条设定已被修改，请重新生成。';
                item.content = value;
                await S.saveBook(book);
                return '';
            }
        });
    }

    function openPlanNext() {
        if (isGenerating) return;
        const book = getBook();
        const flat = getFlatChapters(book);
        const idx = flat.length - 1;
        openJsonStep({
            title: '规划后面五章', acceptLabel: '加入大纲', book,
            messages: AI.buildMessages('planNext', { book, flatChapters: flat, currentIdx: idx, chapter: flat[idx].chapter }),
            parse: data => { const rows = Concept.readChapters(data); return rows.length ? rows : null; },
            render: renderChapterRows,
            collect: collectChapterRows,
            accept: rows => {
                const chapters = rows.filter(x => x.title && x.outline);
                if (!chapters.length) return '没有可加入的章节';
                const vol = book.volumes[book.volumes.length - 1];
                vol.chapters.push(...chapters.map(x => ({ ...x, id: S.uid('ch'), content: '', summary: '', updatedAt: Date.now() })));
                scheduleSave();
                closeModal();
                renderOutline();
                toast('已加入 ' + chapters.length + ' 章细纲');
            }
        });
    }

    function openVolumePlan(book, vol, fresh = false) {
        if (isGenerating) return;
        const index = book.volumes.indexOf(vol);
        const outline = book.volumeOutline || [];
        const planned = vol.plan || { goal: outline[index]?.goal || '', events: [] };
        const written = book.volumes.slice(0, index).map(v => ({
            title: v.title, summary: v.summary || '',
            recentChapters: (v.chapters || []).slice(-5).map(ch => ch.title + '：' + (ch.summary || ch.outline || '').slice(0, 200))
        }));
        const source = {
            title: book.title, genre: book.genre, style: book.style, premise: book.premise, arc: book.arc, volumeOutline: outline,
            lore: (book.lore || []).filter(x => x.enabled !== false).map(({ category, name, content, state }) => ({ category, name, content, state })),
            written, target: { title: vol.title, goal: planned.goal, existingChapters: (vol.chapters || []).map(ch => ch.title) }
        };
        openJsonStep({
            title: '分卷规划：' + (vol.title || ''), acceptLabel: '保存规划', book,
            messages: Concept.nextVolume(source, book.pace),
            mountSync: ({ box }) => mountPacePicker(box, book.pace, pace => {
                book.pace = pace;
                scheduleSave();
                openVolumePlan(book, vol, true);
            }),
            data: planned.events.length && !fresh ? { title: vol.title, goal: planned.goal, events: planned.events } : null,
            resume: planned.events.length > 0 && !fresh,
            parse: data => {
                const events = Concept.readEvents(data?.events);
                return events.length ? { title: String(data.title || vol.title || '').trim(), goal: String(data.goal || '').trim(), events } : null;
            },
            render: renderPlanEditor,
            collect: collectPlan,
            accept: plan => {
                const events = plan.events.filter(x => x.title);
                if (!events.length) return '请保留至少一个事件';
                vol.title = plan.title || vol.title;
                vol.plan = { goal: plan.goal, events };
                book.volumeOutline = Array.from({ length: Math.max(outline.length, index + 1) }, (_, i) => outline[i] || { title: book.volumes[i]?.title || '', goal: '' });
                book.volumeOutline[index] = { title: vol.title, goal: plan.goal };
                scheduleSave();
                closeModal();
                renderOutline();
                toast('本卷规划已保存');
            }
        });
    }

    function addChapterToVolume(vol) {
        const num = (vol.chapters || []).length + 1;
        const ch = {
            id: S.uid('ch'),
            title: `第${num}章 新章节`,
            outline: '',
            content: '',
            summary: '',
            updatedAt: Date.now()
        };
        vol.chapters.push(ch);
        currentChapterId = ch.id;
        S.saveMeta({ currentBookId, currentChapterId });
        scheduleSave();
        return ch;
    }

    function openLoreModal(existing) {
        const isEdit = !!existing;
        openModal(
            isEdit ? '编辑设定条目' : '新增设定条目',
            `
                <div class="ns-field">
                    <label>分类</label>
                    <select id="m-lore-cat" class="ns-input">
                        <option value="character" ${existing?.category === 'character' ? 'selected' : ''}>人物</option>
                        <option value="world" ${existing?.category === 'world' ? 'selected' : ''}>世界观</option>
                        <option value="plot" ${existing?.category === 'plot' ? 'selected' : ''}>伏笔</option>
                    </select>
                </div>
                <div class="ns-field">
                    <label>名称</label>
                    <input type="text" id="m-lore-name" class="ns-input" value="${escapeHtml(existing?.name || '')}" placeholder="如：林雾 / 永夜城 / 怀表秘密" />
                </div>
                <div class="ns-field">
                    <label>关键词标签（可选）</label>
                    <input type="text" id="m-lore-tags" class="ns-input" value="${escapeHtml(existing?.tags || '')}" placeholder="如：女主、反派、关键道具" />
                </div>
                <div class="ns-field">
                    <label>详细设定</label>
                    <textarea id="m-lore-content" class="ns-textarea" rows="5" placeholder="性格、外貌、背景、能力或伏笔真相...">${escapeHtml(existing?.content || '')}</textarea>
                </div>
                <div class="ns-field">
                    <label>人物当前状态（人物用：所知、关系、伤势、道具）</label>
                    <textarea id="m-lore-state" class="ns-textarea" rows="2">${escapeHtml(existing?.state || '')}</textarea>
                </div>
                <div class="ns-grid-2">
                    <div class="ns-field">
                        <label>伏笔状态（伏笔用）</label>
                        <select id="m-lore-status" class="ns-input">
                            <option value="">不跟踪</option>
                            ${Object.entries(AI.PLOT_STATUS).map(([k, label]) => `<option value="${k}" ${existing?.status === k ? 'selected' : ''}>${label}</option>`).join('')}
                        </select>
                    </div>
                    <div class="ns-field">
                        <label>埋在哪一章</label>
                        <input type="text" id="m-lore-planted" class="ns-input" value="${escapeHtml(existing?.plantedIn || '')}" />
                    </div>
                </div>
            `,
            `<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">取消</button>
             <button type="button" class="ns-btn ns-btn-primary" id="m-save">保存</button>`,
            (_, foot) => {
                foot.querySelector('#m-cancel').onclick = closeModal;
                foot.querySelector('#m-save').onclick = () => {
                    const name = ($('#m-lore-name').value || '').trim();
                    const content = ($('#m-lore-content').value || '').trim();
                    if (!name) { toast('请填写设定名称'); return; }
                    const book = getBook();
                    book.lore = book.lore || [];
                    const tracked = {
                        state: ($('#m-lore-state').value || '').trim(),
                        status: $('#m-lore-status').value,
                        plantedIn: ($('#m-lore-planted').value || '').trim()
                    };
                    if (isEdit) {
                        existing.category = $('#m-lore-cat').value;
                        existing.name = name;
                        existing.tags = ($('#m-lore-tags').value || '').trim();
                        existing.content = content;
                        Object.assign(existing, tracked);
                    } else {
                        book.lore.unshift({
                            id: S.uid('lore'),
                            category: $('#m-lore-cat').value,
                            name,
                            tags: ($('#m-lore-tags').value || '').trim(),
                            content,
                            enabled: true,
                            ...tracked
                        });
                    }
                    scheduleSave();
                    renderLore();
                    closeModal();
                    toast('设定已保存');
                };
            }
        );
    }

    function openNewBookModal() {
        openModal(
            '新建小说作品',
            `
                <div class="ns-field">
                    <label>作品名</label>
                    <input type="text" id="m-book-title" class="ns-input" placeholder="输入书名..." />
                </div>
                <div class="ns-field">
                    <label>题材标签</label>
                    <input type="text" id="m-book-genre" class="ns-input" placeholder="如：悬疑推理 / 仙侠 / 都市" />
                </div>
                <div class="ns-field">
                    <label>核心构想（可选）</label>
                    <textarea id="m-book-premise" class="ns-textarea" rows="4" placeholder="用几句话描述你想写的故事..."></textarea>
                </div>
            `,
            `<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">取消</button>
             <button type="button" class="ns-btn ns-btn-primary" id="m-create">创建并开写</button>`,
            (_, foot) => {
                foot.querySelector('#m-cancel').onclick = closeModal;
                foot.querySelector('#m-create').onclick = async () => {
                    const title = ($('#m-book-title').value || '').trim() || '未命名新书';
                    const nb = S.createStarterBook();
                    nb.title = title;
                    nb.genre = ($('#m-book-genre').value || '').trim();
                    nb.premise = ($('#m-book-premise').value || '').trim();
                    nb.lore = [];
                    nb.volumes[0].title = '第一卷';
                    Object.assign(nb.volumes[0].chapters[0], { title: '第一章', outline: '' });
                    foot.querySelector('#m-create').disabled = true;
                    await activateNewBook(nb);
                };
            }
        );
    }

    /* --- Cross-Module Bridges (Chat <-> Novel <-> Mojan) --- */
    function getTrinity() {
        try { return window.parent && window.parent !== window ? window.parent.MyRPTrinity : window.MyRPTrinity; }
        catch (_) { return null; }
    }

    function requestParentChatData() {
        return new Promise((resolve) => {
            if (!window.parent || window.parent === window) {
                resolve({ character: null, userName: '你', messages: [] });
                return;
            }
            const reqId = 'nc_' + Date.now();
            const timer = setTimeout(() => {
                window.removeEventListener('message', onMsg);
                resolve({ character: null, userName: '你', messages: [] });
            }, 3000);
            function onMsg(ev) {
                if (ev.data?.type === 'NOVEL_CHAT_DATA' && ev.data.requestId === reqId) {
                    clearTimeout(timer);
                    window.removeEventListener('message', onMsg);
                    resolve(ev.data);
                }
            }
            window.addEventListener('message', onMsg);
            window.parent.postMessage({ type: 'NOVEL_REQUEST_CHAT_DATA', requestId: reqId }, '*');
        });
    }

    function importCardToParentChat(card, extra = {}) {
        return new Promise((resolve) => {
            if (!window.parent || window.parent === window) {
                resolve({ ok: false, error: '当前不在主软件环境内' });
                return;
            }
            const timer = setTimeout(() => {
                window.removeEventListener('message', onMsg);
                resolve({ ok: false, error: '导入超时，请重试' });
            }, 6000);
            function onMsg(ev) {
                if (ev.data?.type === 'NOVEL_IMPORT_CHAR_RESULT') {
                    clearTimeout(timer);
                    window.removeEventListener('message', onMsg);
                    resolve(ev.data);
                }
            }
            window.addEventListener('message', onMsg);
            window.parent.postMessage({ type: 'NOVEL_IMPORT_CHARACTER_AND_CHAT', card, ...extra }, '*');
        });
    }


    async function openImportChatModal(preset) {
        if (isGenerating) return;
        const C = window.NovelConvert;
        const data = (preset && preset.character !== undefined) ? preset : await requestParentChatData();
        if (isGenerating) return;
        const ch = data.character;
        const rawMsgs = Array.isArray(data.messages) ? data.messages : [];
        if (!ch && !rawMsgs.length) {
            openModal(
                '从聊天剧场导入',
                '<p class="ns-muted" style="margin:0;line-height:1.6;">主软件里目前还没有打开的聊天记录。先去「聊天」选一张角色卡聊几句，再回来导入即可～</p>',
                '<button type="button" class="ns-btn ns-btn-primary" id="m-ok">知道了</button>',
                (_, foot) => { foot.querySelector('#m-ok').onclick = closeModal; }
            );
            return;
        }
        const linkedBookId = data.linkedBookId || (data.chatUuid ? getTrinity()?.find?.({ chatUuid: data.chatUuid })?.novelBookId : '') || '';
        const linkedBook = linkedBookId ? books.find(b => b.id === linkedBookId) : null;
        const otherBooks = books.filter(b => !linkedBook || b.id !== linkedBook.id);
        const targetOptions = [
            linkedBook ? `<option value="book:${escapeHtml(linkedBook.id)}" selected>追加到关联作品《${escapeHtml(linkedBook.title)}》末尾（推荐）</option>` : '',
            `<option value="new" ${linkedBook ? '' : 'selected'}>新建一本书（自动生成书名与全书大纲）</option>`,
            ...otherBooks.map(b => `<option value="book:${escapeHtml(b.id)}">追加到《${escapeHtml(b.title)}》末尾</option>`)
        ].filter(Boolean).join('');

        const defaultHero = data.userName || '我';
        openModal(
            '把聊天转化为小说',
            `
                <div class="ns-panel-card" style="padding:10px 12px;">
                    <div style="font-weight:700;font-size:13.5px;">角色：${escapeHtml(ch?.name || '未知角色')}</div>
                    <div class="ns-muted">共 ${rawMsgs.length} 条对话 · ${ch?.worldInfo?.length || 0} 条世界书。导入时会自动剥离状态栏、界面代码、思考过程等非正文内容。</div>
                </div>
                <div class="ns-field">
                    <label>转化方式</label>
                    <select id="m-cv-mode" class="ns-input">
                        <option value="full" selected>AI 完整转化：章节名 + 细纲 + 摘要 + 小说正文</option>
                        <option value="plan">AI 只整理结构：章节名 + 细纲 + 摘要（正文保留清洗后的对话）</option>
                        <option value="raw">不用 AI：只清洗并自动分章</option>
                    </select>
                </div>
                <div class="ns-grid-2">
                    <div class="ns-field">
                        <label>导入范围</label>
                        <select id="m-cv-range" class="ns-input">
                            <option value="0" selected>全部 ${rawMsgs.length} 条</option>
                            <option value="100">最近 100 条</option>
                            <option value="30">最近 30 条</option>
                        </select>
                    </div>
                    <div class="ns-field">
                        <label>每章篇幅</label>
                        <select id="m-cv-size" class="ns-input">
                            <option value="3000">短章（约 3 千字原文）</option>
                            <option value="6000" selected>标准（约 6 千字原文）</option>
                            <option value="10000">长章（约 1 万字原文）</option>
                        </select>
                    </div>
                </div>
                <div class="ns-field">
                    <label>玩家一方在小说里的名字</label>
                    <input type="text" id="m-cv-hero" class="ns-input" value="${escapeHtml(defaultHero)}" />
                </div>
                <div class="ns-grid-2">
                    <label class="ns-field">叙事视角
                        <select id="m-cv-pov" class="ns-input">
                            <option>第三人称有限视角</option><option>第一人称</option><option>第三人称全知视角</option>
                        </select>
                    </label>
                    <label class="ns-field">改编幅度
                        <select id="m-cv-adaptation" class="ns-input">
                            <option value="忠实原剧情。只补动作、氛围和必要衔接，不新增会影响剧情的事实。">忠实改编</option>
                            <option value="可扩写过场和心理细节。保留既有关键事件、人物动机与结局。">文学扩写</option>
                        </select>
                    </label>
                </div>
                <label class="ns-field">文风（可选）
                    <input type="text" id="m-cv-style" class="ns-input" placeholder="例如：对白克制、悬疑节奏快" />
                </label>
                <div class="ns-field">
                    <label>导入到</label>
                    <select id="m-cv-target" class="ns-input">${targetOptions}</select>
                </div>
                <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;cursor:pointer;">
                    <input type="checkbox" id="m-cv-lore" checked />
                    <span>把角色人设、世界书与 AI 识别出的配角收进「设定集」</span>
                </label>
                <p class="ns-muted" id="m-cv-estimate" style="margin:0;"></p>
            `,
            `<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">取消</button>
             <button type="button" class="ns-btn ns-btn-primary" id="m-cv-start">开始转化</button>`,
            (body, foot) => {
                const getNames = () => {
                    const hero = ($('#m-cv-hero').value || '').trim() || defaultHero;
                    return { user: hero, char: ch?.name || '角色', protagonist: hero };
                };
                const updateEstimate = () => {
                    const range = Number($('#m-cv-range').value || 0);
                    const slice = range > 0 ? rawMsgs.slice(-range) : rawMsgs;
                    const cleaned = C.cleanMessages(slice, getNames());
                    const chunks = C.segmentMessages(cleaned, Number($('#m-cv-size').value));
                    const chars = cleaned.reduce((n, m) => n + m.content.length, 0);
                    const mode = $('#m-cv-mode').value;
                    const isNew = $('#m-cv-target').value === 'new';
                    const calls = mode === 'raw' ? 0 : chunks.length + (isNew ? 1 : 0);
                    $('#m-cv-estimate').textContent = '清洗后约 ' + chars.toLocaleString() + ' 字 · ' + chunks.length + ' 章'
                        + (calls ? ' · 约 ' + calls + ' 次规划调用' : '') + (mode === 'full' ? '，另按场改写' : '');
                };
                ['#m-cv-range', '#m-cv-size', '#m-cv-mode', '#m-cv-target'].forEach(sel => body.querySelector(sel).addEventListener('change', updateEstimate));
                updateEstimate();
                foot.querySelector('#m-cancel').onclick = closeModal;
                foot.querySelector('#m-cv-start').onclick = () => {
                    runChatConversion(data, {
                        mode: $('#m-cv-mode').value,
                        range: Number($('#m-cv-range').value || 0),
                        size: Number($('#m-cv-size').value || 6000),
                        target: $('#m-cv-target').value,
                        syncLore: $('#m-cv-lore').checked,
                        pov: $('#m-cv-pov').value,
                        adaptation: $('#m-cv-adaptation').value,
                        style: $('#m-cv-style').value.trim(),
                        names: getNames()
                    });
                };
            }
        );
    }

    async function runChatConversion(data, opts) {
        if (isGenerating) return;
        const C = window.NovelConvert;
        const ch = data.character || {};
        const names = opts.names;
        const srcMsgs = Array.isArray(data.messages) ? data.messages : [];
        let messages = C.cleanMessages(opts.range > 0 ? srcMsgs.slice(-opts.range) : srcMsgs, names);
        if (!messages.length && ch.first_mes) {
            const greeting = C.cleanRpText(ch.first_mes, names);
            if (greeting) messages = [{ role: 'assistant', content: greeting }];
        }
        const chunks = C.segmentMessages(messages, opts.size);
        if (!chunks.length) { toast('清洗后没有可导入的正文'); return; }
        const charDesc = C.cleanRpText([ch.description, ch.personality].filter(Boolean).join('\n\n'), names);
        const isNew = opts.target === 'new';
        let book = null;
        if (isNew) {
            book = S.createStarterBook();
        } else if (String(opts.target || '').startsWith('book:')) {
            const targetId = String(opts.target).slice(5);
            book = books.find(b => b.id === targetId) || getBook();
        } else {
            book = getBook();
        }
        if (!book) return;
        if (isNew) {
            book.title = (ch.name || '剧场') + ' · 衍生小说';
            book.genre = '角色衍生';
            book.style = [opts.pov, opts.style].filter(Boolean).join('，');
            book.premise = charDesc.slice(0, 600);
            if (data.avatar) book.coverDataUrl = data.avatar;
            book.lore = [];
            book.volumes = [{ id: S.uid('vol'), title: '第一卷', chapters: [] }];
            books.unshift(book);
        } else if (data.avatar && !book.coverDataUrl) {
            book.coverDataUrl = data.avatar;
        }
        book.lore ||= [];
        if (opts.syncLore) {
            const addLore = (category, name, content, tags) => {
                if (name && content && !book.lore.some(x => x.name === name)) {
                    book.lore.push({ id: S.uid('lore'), category, name, tags, content, enabled: true });
                }
            };
            addLore('character', ch.name, charDesc, '原角色卡');
            for (const item of (ch.worldInfo || []).slice(0, 20)) {
                addLore('world', item.name || '世界书设定', C.cleanRpText(item.content, names), C.cleanRpText(item.tags || '', names));
            }
        }

        const volume = book.volumes[book.volumes.length - 1];
        const base = getFlatChapters(book).length;
        const batch = S.uid('adapt');
        const settings = {
            mode: opts.mode, names, pov: opts.pov, adaptation: opts.adaptation, style: opts.style,
            charBrief: charDesc.slice(0, 600), syncLore: opts.syncLore
        };
        const chapters = chunks.map((parts, i) => ({
            id: S.uid('ch'), title: '第' + (base + i + 1) + '章', content: C.toTranscript(parts, names),
            outline: '', summary: '', updatedAt: Date.now(),
            adaptation: { batch, number: base + i + 1, index: i + 1, total: chunks.length, parts, status: 'pending', settings }
        }));
        if (isNew && opts.mode !== 'raw') {
            book.adaptationSetup = { batch, title: book.title, premise: book.premise, volumeId: volume.id, volumeTitle: volume.title };
        }
        volume.chapters.push(...chapters);
        currentBookId = book.id;
        currentChapterId = chapters[0].id;
        S.saveMeta({ currentBookId, currentChapterId });
        setModalBusy(true);
        try { await S.saveBook(book); } finally { setModalBusy(false); }
        getTrinity()?.link?.({ chatUuid: data.chatUuid || '', novelBookId: book.id, title: book.title });
        closeModal();
        switchView('write');
        if (opts.mode === 'raw') { toast('已导入 ' + chapters.length + ' 章清洗原文'); return; }
        await runAdaptation(book, chapters);
    }

    async function runAdaptation(book, chapters) {
        if (isGenerating || !chapters.length) return;
        const C = window.NovelConvert;
        convertCancelled = false;
        let activeChapter;
        let interrupted = '';
        let completed = 0;
        let failed = 0;
        setModalBusy(true);
        openModal('聊天改编进度',
            '<p id="cv-step" role="status"></p><p class="ns-muted" id="cv-live"></p>'
            + '<p class="ns-muted">每场完成后保存。停下后可在章节顶部「改编」继续。</p>',
            '<button type="button" class="ns-btn ns-btn-danger" id="cv-stop">停止</button>',
            (_, foot) => {
                const stop = foot.querySelector('#cv-stop');
                stop.onclick = () => {
                    convertCancelled = true;
                    AI.stop();
                    stop.disabled = true;
                    stop.textContent = '正在停止…';
                };
            });
        const step = $('#cv-step');
        const live = $('#cv-live');
        const setMeta = m => {
            live.textContent = m.received ? '已接收 ' + m.received + ' 字' : '等待模型 · ' + m.elapsed + ' 秒';
        };
        const flat = getFlatChapters(book);
        try {
            for (const chapter of chapters) {
                if (convertCancelled) break;
                activeChapter = chapter;
                const job = chapter.adaptation;
                const settings = job.settings;
                const idx = flat.findIndex(x => x.chapter === chapter);
                const prior = flat[idx - 1]?.chapter;
                try {
                    if (!job.scenes) {
                        step.textContent = '规划场景 · ' + chapter.title;
                        const response = await AI.completeText(C.buildChapterPlanMessages({
                            ...settings, parts: job.parts, index: job.index, total: job.total,
                            prevSummary: prior?.adaptation?.sourceSummary || (!prior?.summaryStale ? prior?.summary : '')
                        }), setMeta);
                        if (convertCancelled) break;
                        const plan = C.extractJson(response);
                        const scenes = C.readScenePlan(plan, job.parts);
                        if (!scenes.length) throw new Error('场景规划未完整覆盖原文，可重试规划或按原文分段改写');
                        job.scenes = scenes;
                        job.sourceSummary = typeof plan.summary === 'string' ? plan.summary.trim() : '';
                        const title = typeof plan.title === 'string' ? plan.title.replace(/^第[\d一二三四五六七八九十百零两]+章\s*/, '').trim() : '';
                        if (title && chapter.title === '第' + job.number + '章') chapter.title += ' ' + title;
                        if (!chapter.outline && typeof plan.outline === 'string') chapter.outline = plan.outline.trim();
                        await S.saveBook(book);
                    }
                    if (settings.mode !== 'plan') {
                        for (let i = 0; i < job.scenes.length; i++) {
                            if (convertCancelled) break;
                            const scene = job.scenes[i];
                            if (scene.text) continue;
                            step.textContent = chapter.title + ' · 改写第 ' + (i + 1) + ' / ' + job.scenes.length + ' 场';
                            const result = (await AI.completeText(AI.buildMessages('novelize', {
                                ...settings, book, chapter, flatChapters: flat, currentIdx: idx, protagonist: settings.names.protagonist,
                                scene: scene.beats,
                                previousScene: job.scenes[i - 1]?.text || prior?.adaptation?.scenes?.at(-1)?.text,
                                transcript: C.toTranscript(job.parts.slice(scene.from - 1, scene.to), settings.names)
                            }), setMeta)).trim();
                            if (convertCancelled) break;
                            if (!result) throw new Error('模型没有返回本场正文');
                            scene.text = result;
                            await S.saveBook(book);
                        }
                    }
                    if (convertCancelled) break;
                    job.status = settings.mode === 'plan' ? 'planned' : 'ready';
                    delete job.error;
                    completed++;
                    await S.saveBook(book);
                } catch (err) {
                    if (convertCancelled || err?.name === 'AbortError') break;
                    job.error = err?.message || '生成失败';
                    failed++;
                    await S.saveBook(book);
                    if (/尚未检测到|请先在主软件|401|403|余额|quota|insufficient/i.test(job.error)) break;
                }
            }
            await summarizeAdaptation(book, flat, step, setMeta);
        } catch (err) {
            interrupted = err?.message || '改编中断';
            if (!convertCancelled && activeChapter && activeChapter.adaptation.status === 'pending') {
                activeChapter.adaptation.error = interrupted;
            }
        } finally {
            setModalBusy(false);
            closeModal();
            renderWrite();
            toast(convertCancelled ? '已停止，已完成的场景已保存' : interrupted || '本次完成 ' + completed + ' 章' + (failed ? ' · ' + failed + ' 章可重试' : ' · 可打开「改编」查看'));
        }
    }

    async function summarizeAdaptation(book, flat, step, setMeta) {
        const setup = book.adaptationSetup;
        if (!setup || convertCancelled) return;
        const batch = flat.filter(x => x.chapter.adaptation?.batch === setup.batch);
        if (!batch.length || batch.some(x => x.chapter.adaptation.status === 'pending')) return;
        const first = batch[0].chapter.adaptation.settings;
        if (book.title !== setup.title || book.premise !== setup.premise) {
            delete book.adaptationSetup;
            await S.saveBook(book);
            return;
        }
        step.textContent = '汇总全书构想';
        const C = window.NovelConvert;
        const summary = batch.map(({ chapter }) => chapter.title + '：' + (chapter.adaptation.sourceSummary || chapter.outline)).join('\n');
        try {
            const notes = summary.length > 12000 ? await AI.summarizeChapter(summary, book.title, setMeta) : summary;
            if (convertCancelled) return;
            const plan = C.extractJson(await AI.completeText(C.buildBookPlanMessages({
                names: first.names, charBrief: first.charBrief, chapterSummaries: notes
            }), setMeta));
            if (convertCancelled || !plan) return;
            if (typeof plan.bookTitle === 'string' && plan.bookTitle.trim()) book.title = plan.bookTitle.trim();
            if (typeof plan.genre === 'string' && plan.genre.trim()) book.genre = plan.genre.trim();
            if (typeof plan.premise === 'string' && plan.premise.trim()) book.premise = plan.premise.trim();
            const volume = book.volumes.find(x => x.id === setup.volumeId);
            if (volume?.title === setup.volumeTitle && typeof plan.volumeTitle === 'string' && plan.volumeTitle.trim()) {
                volume.title = '第一卷 · ' + plan.volumeTitle.trim();
            }
            if (first.syncLore && Array.isArray(plan.characters)) {
                for (const item of plan.characters.slice(0, 6)) {
                    if (typeof item?.name !== 'string' || typeof item.content !== 'string') continue;
                    const name = item.name.trim();
                    if (!name || name === first.names.protagonist || book.lore.some(x => x.name === name)) continue;
                    book.lore.push({ id: S.uid('lore'), category: 'character', name, content: item.content.trim(), tags: 'AI 从剧情中识别', enabled: true });
                }
            }
            delete book.adaptationSetup;
            await S.saveBook(book);
        } catch (err) {
            if (!convertCancelled) toast(err?.message || '全书汇总失败');
        }
    }

    function openAdaptation() {
        if (isGenerating) return;
        const { book, entry, flat } = getCurrentChapterEntry();
        const chapter = entry?.chapter;
        const job = chapter?.adaptation;
        if (!job) return;
        const C = window.NovelConvert;
        const raw = C.toTranscript(job.parts, job.settings.names);
        const ready = job.status === 'ready';
        const draft = ready ? job.scenes.map(x => x.text).join('\n\n') : '';
        const finished = job.scenes?.filter(x => x.text).length || 0;
        const pending = flat.map(x => x.chapter).filter(x => x.adaptation?.batch === job.batch && x.adaptation.status === 'pending');
        const status = { ready: '候选稿待采用', accepted: '已采用', planned: '细纲已整理', pending: job.settings.mode === 'raw' ? '已保留清洗原文' : '尚未完成' };
        const error = job.error ? '<p class="ns-muted" role="status">' + escapeHtml(job.error) + '</p>' : '';
        const original = chapter.content;
        openModal('改编 · ' + chapter.title,
            '<p class="ns-muted">' + status[job.status] + (job.scenes?.length ? ' · 已改写 ' + finished + ' / ' + job.scenes.length + ' 场' : '') + '</p>' + error
            + (job.scenes?.some(x => x.beats) ? '<details><summary>场景要点</summary><p style="white-space:pre-wrap">' + escapeHtml(job.scenes.map(x => x.beats).join('\n\n')) + '</p></details>' : '')
            + '<details' + (ready ? '' : ' open') + '><summary>清洗后的原文</summary><textarea class="ns-textarea" rows="6" readonly aria-label="清洗后的原文">' + escapeHtml(raw) + '</textarea></details>'
            + (ready ? editableField('改写候选稿', draft, 10, 'm-adapt-draft') : ''),
            '<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">关闭</button>'
            + (job.status === 'pending' && !job.scenes && job.error ? '<button type="button" class="ns-btn ns-btn-ghost" id="m-direct">按原文分段改写</button>' : '')
            + (job.status === 'pending' || job.status === 'planned' ? '<button type="button" class="ns-btn ns-btn-primary" id="m-retry">' + (job.settings.mode === 'raw' || job.status === 'planned' ? '生成本章改写' : '继续本章') + '</button>' : '')
            + (pending.length > 1 && job.settings.mode !== 'raw' ? '<button type="button" class="ns-btn ns-btn-ghost" id="m-batch">继续剩余章节</button>' : '')
            + (ready ? '<button type="button" class="ns-btn ns-btn-primary" id="m-use">采用改写</button>' : ''),
            (body, foot) => {
                foot.querySelector('#m-cancel').onclick = closeModal;
                const retry = foot.querySelector('#m-retry');
                if (retry) retry.onclick = () => {
                    if (job.settings.mode === 'raw' || job.status === 'planned') job.settings = { ...job.settings, mode: 'full' };
                    job.status = 'pending';
                    runAdaptation(book, [chapter]);
                };
                const direct = foot.querySelector('#m-direct');
                if (direct) direct.onclick = () => {
                    job.scenes = C.fallbackScenes(job.parts);
                    job.settings = { ...job.settings, mode: 'full' };
                    runAdaptation(book, [chapter]);
                };
                const batch = foot.querySelector('#m-batch');
                if (batch) batch.onclick = () => runAdaptation(book, pending);
                const use = foot.querySelector('#m-use');
                if (use) use.onclick = async () => {
                    const value = body.querySelector('#m-adapt-draft').value.trim();
                    if (!value || chapter.content !== original) { toast('候选稿为空或正文已变化'); return; }
                    W.checkpoint(chapter, '采用改编稿前');
                    use.disabled = true;
                    chapter.content = value;
                    chapter.summaryStale = true;
                    job.status = 'accepted';
                    await S.saveBook(book);
                    closeModal();
                    renderWrite();
                    toast('已采用改写，原文仍可查看');
                };
            });
    }

    function openCharToChatModal(preselectedLore) {
        const book = getBook();
        if (!book) return;
        const chars = (book.lore || []).filter(x => x.category === 'character');
        const worldItems = (book.lore || []).filter(x => x.category !== 'character' && x.enabled !== false);
        const chosen = preselectedLore || chars[0] || null;
        const defaultName = chosen ? chosen.name : `${book.title || '小说'}主角`;
        const defaultDesc = chosen ? chosen.content : (book.premise || '');
        const defaultGreeting = `（来自《${book.title || '未命名作品'}》的世界）\n\n${defaultName}抬眸看向你，轻声开口：“你终于来了。”`;
        const link = getTrinity()?.find?.({ novelBookId: book.id }) || null;
        let selectedAvatar = book.coverDataUrl || '';

        openModal(
            '小说人物一键去开聊',
            `
                ${chars.length > 1 ? `
                <div class="ns-field">
                    <label>选择本书人物</label>
                    <select id="m-c2c-pick" class="ns-input">
                        ${chars.map(c => `<option value="${escapeHtml(c.id)}" ${chosen && c.id === chosen.id ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
                    </select>
                </div>` : ''}
                <div class="ns-field">
                    <label>角色卡名称</label>
                    <input type="text" id="m-c2c-name" class="ns-input" value="${escapeHtml(defaultName)}" />
                </div>
                <div class="ns-field">
                    <label>角色封面（可选，默认沿用本书封面）</label>
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                        <img id="m-c2c-cover-preview" src="${escapeHtml(selectedAvatar)}" alt="封面预览" style="width:48px;height:48px;border-radius:8px;object-fit:cover;border:1px solid var(--ns-border);${selectedAvatar ? '' : 'display:none;'}" />
                        <input type="file" id="m-c2c-cover" accept="image/*" class="ns-input" style="flex:1;min-width:160px;" />
                    </div>
                </div>
                <div class="ns-field">
                    <label>角色人设（已自动带入本书背景）</label>
                    <textarea id="m-c2c-desc" class="ns-textarea" rows="3">${escapeHtml(defaultDesc)}</textarea>
                </div>
                <div class="ns-field">
                    <div class="ns-row-between">
                        <label>开场白</label>
                        <button type="button" id="m-c2c-ai-greet" class="ns-link-btn">✦ AI 写开场白</button>
                    </div>
                    <textarea id="m-c2c-greet" class="ns-textarea" rows="4">${escapeHtml(defaultGreeting)}</textarea>
                </div>
                <p class="ns-muted" style="margin:0;">将自动附带本书已启用的 ${worldItems.length} 条世界观/伏笔设定作为角色世界书。${link?.chatUuid ? '（已检测到关联聊天角色，可增量同步设定且保留原对话记录）' : ''}</p>
            `,
            `<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">取消</button>
             ${link?.chatUuid
                ? `<button type="button" class="ns-btn ns-btn-ghost" id="m-go-chat-new">💬 另存为新角色卡</button>
                   <button type="button" class="ns-btn ns-btn-primary" id="m-go-chat-update">🔄 同步更新关联角色卡</button>`
                : `<button type="button" class="ns-btn ns-btn-primary" id="m-go-chat">生成角色卡并开聊</button>`}`,
            (body, foot) => {
                foot.querySelector('#m-cancel').onclick = closeModal;
                const coverInput = body.querySelector('#m-c2c-cover');
                const coverPreview = body.querySelector('#m-c2c-cover-preview');
                coverInput?.addEventListener('change', (e) => {
                    const file = e.target.files && e.target.files[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                        selectedAvatar = String(reader.result || '');
                        if (coverPreview && selectedAvatar) {
                            coverPreview.src = selectedAvatar;
                            coverPreview.style.display = 'block';
                        }
                    };
                    reader.readAsDataURL(file);
                });
                const pick = body.querySelector('#m-c2c-pick');
                if (pick) {
                    pick.onchange = () => {
                        const c = chars.find(x => x.id === pick.value);
                        if (c) {
                            $('#m-c2c-name').value = c.name;
                            $('#m-c2c-desc').value = c.content || '';
                        }
                    };
                }
                body.querySelector('#m-c2c-ai-greet').onclick = async () => {
                    const btn = body.querySelector('#m-c2c-ai-greet');
                    btn.textContent = '生成中…';
                    btn.disabled = true;
                    try {
                        const { flat, idx, entry } = getCurrentChapterEntry();
                        const msgs = AI.buildMessages('greeting', {
                            book, flatChapters: flat, currentIdx: idx, chapter: entry?.chapter,
                            targetChar: { name: $('#m-c2c-name').value.trim(), content: $('#m-c2c-desc').value.trim() }
                        });
                        let acc = '';
                        await AI.streamChat(msgs, (chunk) => {
                            acc += chunk;
                            $('#m-c2c-greet').value = acc;
                        });
                    } catch (err) {
                        toast(err?.message || '生成开场白失败');
                    } finally {
                        btn.textContent = '✦ AI 写开场白';
                        btn.disabled = false;
                    }
                };
                const submitCharToChat = async (btn, { updateChatUuid = '', mergeWorldInfoOnly = false } = {}) => {
                    const name = ($('#m-c2c-name').value || '').trim();
                    if (!name) { toast('请填写角色名称'); return; }
                    const desc = ($('#m-c2c-desc').value || '').trim();
                    const firstMes = ($('#m-c2c-greet').value || '').trim() || `${name}正等待着与你展开对话。`;
                    const wbEntries = worldItems.map((item, i) => ({
                        id: i,
                        keys: (item.tags ? item.tags.split(/[、,，\s]+/).filter(Boolean) : [item.name]),
                        comment: item.name,
                        content: item.content,
                        enabled: true,
                        constant: item.category === 'world'
                    }));
                    const card = {
                        spec: 'chara_card_v2',
                        spec_version: '2.0',
                        data: {
                            name,
                            description: `${desc}\n\n【出处作品】《${book.title || '原创小说'}》${book.genre ? '（' + book.genre + '）' : ''}\n${book.premise ? '【故事背景】' + book.premise : ''}`,
                            personality: book.style || '',
                            scenario: book.premise || '',
                            first_mes: firstMes,
                            creator_notes: `由小说工坊《${book.title || '原创小说'}》一键生成`,
                            character_book: wbEntries.length ? { name: `${book.title || '小说'}设定集`, entries: wbEntries } : undefined
                        }
                    };
                    const origText = btn.textContent;
                    btn.textContent = '处理中…';
                    btn.disabled = true;
                    const res = await importCardToParentChat(card, {
                        avatarDataUrl: selectedAvatar,
                        bookId: book.id,
                        updateChatUuid,
                        mergeWorldInfoOnly
                    });
                    if (res.ok) {
                        closeModal();
                        toast(updateChatUuid ? `已同步更新「${res.name || name}」世界书` : `已导入「${res.name || name}」并进入聊天`);
                    } else {
                        btn.textContent = origText;
                        btn.disabled = false;
                        toast(res.error || '导入失败');
                    }
                };
                const goBtn = foot.querySelector('#m-go-chat');
                if (goBtn) goBtn.onclick = () => submitCharToChat(goBtn);
                const newBtn = foot.querySelector('#m-go-chat-new');
                if (newBtn) newBtn.onclick = () => submitCharToChat(newBtn);
                const updBtn = foot.querySelector('#m-go-chat-update');
                if (updBtn) updBtn.onclick = () => submitCharToChat(updBtn, { updateChatUuid: link.chatUuid, mergeWorldInfoOnly: true });
            }
        );
    }

    function sendBookToMojan() {
        const book = getBook();
        if (!book) return;
        const catNames = { character: '人物', world: '世界观', plot: '伏笔' };
        const enabledLore = (book.lore || []).filter(x => x.enabled !== false);
        const loreLines = enabledLore.map(x =>
            `- [${catNames[x.category] || '设定'}] ${x.name}${x.tags ? '（' + x.tags + '）' : ''}：${x.content}`
        );
        const flat = getFlatChapters(book);
        const sumLines = flat.map(x => x.chapter.summary ? `- ${x.chapter.title}：${x.chapter.summary}` : '').filter(Boolean);
        const promptText = [
            `请基于我来自「小说工坊」的以下原创作品设定，帮我构思并精修成一张完整的精品角色卡（包含人设、沉浸式开场白、结构化世界书和贴合题材的界面建议）：`,
            '',
            `【作品名】《${book.title || '未命名作品'}》`,
            book.genre ? `【题材】${book.genre}` : '',
            book.style ? `【文风要求】${book.style}` : '',
            book.premise ? `【核心主线大纲】\n${book.premise}` : '',
            loreLines.length ? `【设定集】\n${loreLines.join('\n')}` : '',
            sumLines.length ? `【已写章节剧情摘要】\n${sumLines.slice(-8).join('\n')}` : ''
        ].filter(Boolean).join('\n');

        const mainChar = enabledLore.find(x => x.category === 'character') || null;
        const firstCh = flat[0]?.chapter || null;
        const card = {
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: {
                name: mainChar?.name || book.title || '未命名角色',
                description: [mainChar?.content || '', book.premise ? `【故事大纲】\n${book.premise}` : ''].filter(Boolean).join('\n\n'),
                personality: book.style || '',
                scenario: book.premise || '',
                first_mes: (firstCh?.content || '').trim().slice(0, 1500) || `（来自《${book.title || '未命名作品'}》）`,
                creator_notes: `由小说工坊《${book.title || '原创作品'}》无损送入墨匠`,
                character_book: {
                    name: `${book.title || '小说'}设定集`,
                    entries: enabledLore.map((item, idx) => ({
                        id: idx,
                        keys: item.tags ? item.tags.split(/[、,，\s]+/).filter(Boolean) : [item.name || ('条目' + (idx + 1))],
                        comment: `[${catNames[item.category] || '设定'}] ${item.name || ''}`.trim(),
                        content: String(item.content || ''),
                        enabled: true,
                        constant: item.category === 'world'
                    }))
                },
                extensions: { regex_scripts: [] }
            }
        };
        const link = getTrinity()?.find?.({ novelBookId: book.id }) || null;
        const handoff = {
            kind: 'novel-book',
            title: book.title || '未命名作品',
            card,
            avatarDataUrl: book.coverDataUrl || '',
            novelBookId: book.id,
            chatUuid: link?.chatUuid || '',
            promptText,
            createdAt: Date.now()
        };

        try {
            localStorage.setItem('myrp_mojan_handoff_v1', JSON.stringify({
                title: handoff.title,
                promptText,
                createdAt: handoff.createdAt
            }));
        } catch (_) {}
        closeModal();
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'NOVEL_SEND_TO_MOJAN', handoff }, '*');
        } else {
            toast('资料包已就绪，请打开墨匠工坊查看');
        }
    }

    function extractLoreFromCard(card) {
        const d = card?.data || card || {};
        const items = [];
        const charName = String(d.name || '').trim();
        const charDesc = [d.description, d.personality].filter(Boolean).join('\n\n').trim();
        if (charName && charDesc) {
            items.push({ category: 'character', name: charName, tags: '主角、核心人物', content: charDesc, enabled: true });
        }
        const entries = Array.isArray(d.character_book?.entries) ? d.character_book.entries : [];
        for (const e of entries) {
            if (!e) continue;
            const rawComment = String(e.comment || (Array.isArray(e.keys) ? e.keys[0] : '') || '').trim();
            const cleanName = rawComment.replace(/^\[(?:人物|世界观|伏笔|设定)\]\s*/, '').trim() || '世界书条目';
            const keys = Array.isArray(e.keys) ? e.keys.join('、') : String(e.keys || '');
            const cat = /^\[人物\]/.test(rawComment) ? 'character' : (/^\[伏笔\]/.test(rawComment) ? 'plot' : 'world');
            const content = String(e.content || '').trim();
            if (content) {
                items.push({ category: cat, name: cleanName, tags: keys, content, enabled: e.enabled !== false });
            }
        }
        return items;
    }

    async function handleMojanHandoff(handoff) {
        if (!handoff || !handoff.card) return;
        const card = handoff.card;
        const d = card.data || card || {};
        const loreItems = extractLoreFromCard(card);
        const C = window.NovelConvert;

        if (handoff.action === 'new-book') {
            const nb = S.createStarterBook();
            nb.title = (d.name || '墨匠作品') + ' · 原创小说';
            nb.genre = '角色衍生';
            nb.style = String(d.personality || nb.style || '');
            nb.premise = String(d.description || d.scenario || '').slice(0, 1200) || nb.premise;
            if (handoff.avatarDataUrl) nb.coverDataUrl = handoff.avatarDataUrl;
            nb.lore = loreItems.map(item => ({ id: S.uid('lore'), ...item }));
            const opening = C?.cleanRpText
                ? C.cleanRpText(d.first_mes || '', { char: d.name || '角色', user: '主角' })
                : String(d.first_mes || '');
            nb.volumes = [{
                id: S.uid('vol'),
                title: '第一卷',
                chapters: [{
                    id: S.uid('ch'),
                    title: '第一章 序幕',
                    outline: '源自墨匠角色卡开场设定',
                    content: opening,
                    summary: '',
                    updatedAt: Date.now()
                }]
            }];
            books.unshift(nb);
            currentBookId = nb.id;
            currentChapterId = nb.volumes[0].chapters[0].id;
            S.saveMeta({ currentBookId, currentChapterId });
            await S.saveBook(nb);
            getTrinity()?.link?.({
                novelBookId: nb.id,
                mojanProjectId: handoff.mojanProjectId || '',
                chatUuid: handoff.chatUuid || '',
                title: nb.title
            });
            switchView('write');
            toast(`已由墨匠卡片孵化新书《${nb.title}》`);
            return;
        }

        // sync-book: let user pick target book (defaulting to linked book or current book)
        const defaultTargetId = (handoff.targetBookId && books.some(b => b.id === handoff.targetBookId))
            ? handoff.targetBookId
            : (getBook()?.id || books[0]?.id || '');

        openModal(
            '把墨匠精修设定回写到小说',
            `
                <p class="ns-muted" style="margin:0;">将把墨匠角色「${escapeHtml(d.name || '未命名')}」的 <strong>${loreItems.length}</strong> 条人物与世界观设定合并到目标小说（同名条目更新，新增条目追加，不会删除已有剧情或伏笔）。</p>
                <div class="ns-field">
                    <label>选择目标小说</label>
                    <select id="m-mj-sync-book" class="ns-input">
                        ${books.map(b => `<option value="${escapeHtml(b.id)}" ${b.id === defaultTargetId ? 'selected' : ''}>《${escapeHtml(b.title)}》</option>`).join('')}
                    </select>
                </div>
            `,
            `<button type="button" class="ns-btn ns-btn-ghost" id="m-cancel">取消</button>
             <button type="button" class="ns-btn ns-btn-primary" id="m-mj-sync-ok">确认合并写入</button>`,
            (body, foot) => {
                foot.querySelector('#m-cancel').onclick = closeModal;
                foot.querySelector('#m-mj-sync-ok').onclick = async () => {
                    const targetId = body.querySelector('#m-mj-sync-book').value;
                    const targetBook = books.find(b => b.id === targetId);
                    if (!targetBook) { toast('未找到目标小说'); return; }
                    targetBook.lore ||= [];
                    let updated = 0, added = 0;
                    for (const item of loreItems) {
                        const key = item.name.trim().toLowerCase();
                        const hit = targetBook.lore.find(x => String(x.name || '').trim().toLowerCase() === key);
                        if (hit) {
                            hit.content = item.content;
                            if (item.tags) hit.tags = item.tags;
                            hit.enabled = item.enabled;
                            updated++;
                        } else {
                            targetBook.lore.push({ id: S.uid('lore'), ...item });
                            added++;
                        }
                    }
                    if (handoff.avatarDataUrl && !targetBook.coverDataUrl) {
                        targetBook.coverDataUrl = handoff.avatarDataUrl;
                    }
                    await S.saveBook(targetBook);
                    currentBookId = targetBook.id;
                    currentChapterId = getFlatChapters(targetBook)[0]?.chapter?.id || '';
                    S.saveMeta({ currentBookId, currentChapterId });
                    getTrinity()?.link?.({
                        novelBookId: targetBook.id,
                        mojanProjectId: handoff.mojanProjectId || '',
                        chatUuid: handoff.chatUuid || '',
                        title: targetBook.title
                    });
                    closeModal();
                    if (currentView === 'lore') renderLore();
                    renderTopbar();
                    toast(`已合并到《${targetBook.title}》：更新 ${updated} 条、新增 ${added} 条`);
                };
            }
        );
    }

    function openBridgeHubModal() {
        const book = getBook();
        openModal(
            '跨模块联动',
            `<p class="ns-muted" style="margin:0;">把「聊天剧场」「小说工坊」「墨匠工坊」无缝打通：</p>
             <div style="display:flex;flex-direction:column;gap:9px;margin-top:6px;">
                 <button type="button" class="ns-btn ns-btn-primary" id="m-br-from-chat">📥 从聊天剧场导入剧情（支持 AI 转小说）</button>
                 <button type="button" class="ns-btn ns-btn-ghost" id="m-br-to-chat">💬 选本书人物一键生成角色卡并开聊</button>
                 <button type="button" class="ns-btn ns-btn-ghost" id="m-br-to-mojan">✨ 把《${escapeHtml(book?.title || '本书')}》设定送到墨匠精修大卡</button>
             </div>`,
            `<button type="button" class="ns-btn ns-btn-ghost" id="m-close">关闭</button>`,
            (body, foot) => {
                foot.querySelector('#m-close').onclick = closeModal;
                body.querySelector('#m-br-from-chat').onclick = () => { closeModal(); openImportChatModal(); };
                body.querySelector('#m-br-to-chat').onclick = () => { closeModal(); openCharToChatModal(null); };
                body.querySelector('#m-br-to-mojan').onclick = () => sendBookToMojan();
            }
        );
    }

    function openExportModal() {
        const book = getBook();
        if (!book) return;
        const st = S.bookStats(book);
        const link = getTrinity()?.find?.({ novelBookId: book.id }) || null;
        openModal(
            '导出与转化',
            `<p class="ns-muted" style="margin:0;">当前作品：《${escapeHtml(book.title)}》（共 ${st.chapters} 章 · ${st.words.toLocaleString()} 字）</p>
             <div style="display:flex;flex-direction:column;gap:8px;margin-top:6px;">
                 <button type="button" class="ns-btn ns-btn-primary" id="m-exp-txt">导出为 TXT 文本（适合手机阅读器）</button>
                 <button type="button" class="ns-btn ns-btn-ghost" id="m-exp-md">导出为 Markdown 文档</button>
                 <button type="button" class="ns-btn ns-btn-ghost" id="m-exp-json">导出完整工程备份（含大纲与设定集）</button>
                 <div style="border-top:1px dashed var(--ns-border);margin:4px 0;"></div>
                 <button type="button" class="ns-btn ns-btn-ghost" id="m-exp-to-chat">💬 导出为角色卡并开聊</button>
                 <button type="button" class="ns-btn ns-btn-ghost" id="m-exp-to-mojan">✨ 导出到墨匠精修大卡</button>
                 ${(link?.chatUuid || link?.mojanProjectId) ? `
                     <div style="border-top:1px dashed var(--ns-border);margin:4px 0;"></div>
                     <div class="ns-muted" style="font-size:12px;">已关联资产直达：</div>
                     ${link.chatUuid ? '<button type="button" class="ns-btn ns-btn-ghost" id="m-exp-jump-chat">💬 跳到关联聊天角色</button>' : ''}
                     ${link.mojanProjectId ? '<button type="button" class="ns-btn ns-btn-ghost" id="m-exp-jump-mojan">✨ 跳到关联墨匠工程</button>' : ''}
                 ` : ''}
             </div>`,
            `<button type="button" class="ns-btn ns-btn-ghost" id="m-close">关闭</button>`,
            (body, foot) => {
                foot.querySelector('#m-close').onclick = closeModal;
                body.querySelector('#m-exp-txt').onclick = () => {
                    S.exportFile(`${book.title || '小说'}.txt`, S.formatBookText(book, false), 'text/plain;charset=utf-8');
                    closeModal();
                    toast('已开始导出 TXT');
                };
                body.querySelector('#m-exp-md').onclick = () => {
                    S.exportFile(`${book.title || '小说'}.md`, S.formatBookText(book, true), 'text/markdown;charset=utf-8');
                    closeModal();
                    toast('已开始导出 Markdown');
                };
                body.querySelector('#m-exp-json').onclick = () => {
                    S.exportFile(`${book.title || '小说'}-工程备份.json`, JSON.stringify(book, null, 2), 'application/json');
                    closeModal();
                    toast('已开始导出完整工程备份');
                };
                body.querySelector('#m-exp-to-chat').onclick = () => { closeModal(); openCharToChatModal(null); };
                body.querySelector('#m-exp-to-mojan').onclick = () => sendBookToMojan();
                body.querySelector('#m-exp-jump-chat')?.addEventListener('click', () => {
                    closeModal();
                    window.parent?.postMessage({ type: 'MYRP_OPEN_ASSET', target: 'chat', chatUuid: link.chatUuid }, '*');
                });
                body.querySelector('#m-exp-jump-mojan')?.addEventListener('click', () => {
                    closeModal();
                    window.parent?.postMessage({ type: 'MYRP_OPEN_ASSET', target: 'mojan', mojanProjectId: link.mojanProjectId }, '*');
                });
            }
        );
    }

    function bindEvents() {
        // Bottom Nav
        document.querySelectorAll('.ns-nav-item').forEach(btn => {
            btn.addEventListener('click', () => switchView(btn.dataset.nav));
        });

        // Topbar
        $('#ns-model-select').addEventListener('change', (e) => {
            AI.setModel(e.target.value);
            toast('已切换写作模型');
        });
        $('#ns-export-btn').addEventListener('click', openExportModal);
        $('#ns-shelf-from-chat')?.addEventListener('click', () => openImportChatModal());

        // Modal close
        $('#ns-modal-close').addEventListener('click', closeModal);
        $('#ns-modal-backdrop').addEventListener('click', (e) => {
            if (e.target.id === 'ns-modal-backdrop' && dismissModalOnBackdrop) closeModal();
        });

        // Shelf actions
        $('#ns-ai-book-btn').addEventListener('click', () => openConceptModal());
        $('#ns-ai-character-btn').addEventListener('click', openCharacterConcept);
        $('#ns-adaptation').addEventListener('click', openAdaptation);
        $('#ns-new-book-btn').addEventListener('click', openNewBookModal);
        $('#ns-import-json').addEventListener('change', async (e) => {
            const file = e.target.files && e.target.files[0];
            e.target.value = '';
            if (!file) return;
            try {
                const obj = JSON.parse(await file.text());
                if (!obj || !Array.isArray(obj.volumes)) throw new Error('格式不正确');
                obj.id = S.uid('book');
                obj.updatedAt = Date.now();
                books.unshift(obj);
                await S.saveBook(obj);
                currentBookId = obj.id;
                currentChapterId = obj.volumes[0]?.chapters?.[0]?.id || '';
                renderShelf();
                toast('备份导入成功');
            } catch (_) {
                toast('导入失败：请选择小说工坊导出的 JSON 备份');
            }
        });
        $('#ns-auto-comments').addEventListener('change', e => window.NovelComments.setEnabled(e.target.checked));
        $('#ns-book-list').addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-act]');
            if (!btn) return;
            const card = btn.closest('[data-book-id]');
            const id = card?.dataset.bookId;
            const book = books.find(b => b.id === id);
            if (!book) return;
            const act = btn.dataset.act;
            if (act === 'open-book') {
                currentBookId = book.id;
                currentChapterId = book.volumes?.[0]?.chapters?.[0]?.id || '';
                S.saveMeta({ currentBookId, currentChapterId });
                switchView('write');
            } else if (act === 'share-book') {
                window.NovelPlaza?.share(book);
            } else if (act === 'book-reviews') {
                window.NovelComments.openBookReviews(book);
            } else if (act === 'backup-book') {
                S.exportFile(`${book.title || '小说'}-工程备份.json`, JSON.stringify(book, null, 2), 'application/json');
                toast('已导出工程备份');
            } else if (act === 'del-book') {
                if (!confirm(`确定删除作品《${book.title}》吗？删除后无法恢复。`)) return;
                await S.deleteBook(book.id);
                books = books.filter(b => b.id !== book.id);
                if (currentBookId === book.id && books[0]) {
                    currentBookId = books[0].id;
                    currentChapterId = books[0].volumes?.[0]?.chapters?.[0]?.id || '';
                }
                renderShelf();
                toast('已删除作品');
            }
        });

        // Write view controls
        $('#ns-chapter-select').addEventListener('change', (e) => {
            if (isGenerating) { $('#ns-chapter-select').value = currentChapterId; return; }
            currentChapterId = e.target.value;
            S.saveMeta({ currentBookId, currentChapterId });
            renderWrite();
        });
        $('#ns-prev-ch').addEventListener('click', () => {
            if (isGenerating) { $('#ns-chapter-select').value = currentChapterId; return; }
            const { flat, idx } = getCurrentChapterEntry();
            if (idx > 0) {
                currentChapterId = flat[idx - 1].chapter.id;
                S.saveMeta({ currentBookId, currentChapterId });
                renderWrite();
            }
        });
        $('#ns-next-ch').addEventListener('click', () => {
            if (isGenerating) { $('#ns-chapter-select').value = currentChapterId; return; }
            const { flat, idx } = getCurrentChapterEntry();
            if (idx < flat.length - 1) {
                currentChapterId = flat[idx + 1].chapter.id;
                S.saveMeta({ currentBookId, currentChapterId });
                renderWrite();
            }
        });
        $('#ns-add-ch-quick').addEventListener('click', () => {
            if (isGenerating) { $('#ns-chapter-select').value = currentChapterId; return; }
            const { book, entry } = getCurrentChapterEntry();
            const vol = (entry && entry.vol) || book.volumes[book.volumes.length - 1];
            addChapterToVolume(vol);
            renderWrite();
            toast('已新建章节');
        });
        $('#ns-toggle-meta').addEventListener('click', () => {
            const d = $('#ns-chapter-meta');
            d.hidden = !d.hidden;
            $('#ns-toggle-meta').classList.toggle('is-on', !d.hidden);
        });
        $('#ns-font-cycle').addEventListener('click', () => {
            openModal('字体与排版',
                '<div class="ns-typo-preview">雨夜的窗棂被风敲得轻响，桌上的台灯把纸页照得微暖。</div>'
                + '<div class="ns-field"><label>字体风格</label><div class="ns-typo-row" id="typo-fonts">'
                + FONT_FAMILIES.map((f, i) => '<button type="button" class="ns-typo-chip' + (i === fontFamilyIdx ? ' is-on' : '') + '" data-ff="' + i + '">' + f.label + ' <small style="opacity:.7;font-weight:400;">' + f.desc + '</small></button>').join('')
                + '</div></div>'
                + '<div class="ns-field"><label>字号大小（当前 ' + FONT_SIZES[fontIdx] + 'px）</label><div class="ns-typo-row" id="typo-sizes">'
                + FONT_SIZES.map((sz, i) => '<button type="button" class="ns-typo-chip' + (i === fontIdx ? ' is-on' : '') + '" data-fs="' + i + '">' + sz + '</button>').join('')
                + '</div></div>'
                + '<div class="ns-field"><label>行距松紧</label><div class="ns-typo-row" id="typo-lhs">'
                + LINE_HEIGHTS.map((lh, i) => '<button type="button" class="ns-typo-chip' + (i === lineHeightIdx ? ' is-on' : '') + '" data-lh="' + i + '">' + lh.label + '（' + lh.value + '）</button>').join('')
                + '</div></div>',
                '<button type="button" class="ns-btn ns-btn-primary" id="m-close">完成</button>',
                (body, foot) => {
                    foot.querySelector('#m-close').onclick = closeModal;
                    body.addEventListener('click', (e) => {
                        const ff = e.target.closest('[data-ff]');
                        const fs = e.target.closest('[data-fs]');
                        const lh = e.target.closest('[data-lh]');
                        if (ff) {
                            fontFamilyIdx = Number(ff.dataset.ff);
                            body.querySelectorAll('[data-ff]').forEach(x => x.classList.toggle('is-on', x === ff));
                        } else if (fs) {
                            fontIdx = Number(fs.dataset.fs);
                            body.querySelectorAll('[data-fs]').forEach(x => x.classList.toggle('is-on', x === fs));
                        } else if (lh) {
                            lineHeightIdx = Number(lh.dataset.lh);
                            body.querySelectorAll('[data-lh]').forEach(x => x.classList.toggle('is-on', x === lh));
                        } else return;
                        applyTypography();
                        S.saveMeta({ fontIdx, fontFamilyIdx, lineHeightIdx });
                    });
                });
        });

        $('#ns-ch-title').addEventListener('input', (e) => {
            const { entry } = getCurrentChapterEntry();
            if (!entry) return;
            entry.chapter.title = e.target.value;
            const opt = $('#ns-chapter-select').selectedOptions[0];
            if (opt) opt.textContent = `${entry.vol.title} / ${entry.chapter.title || '未命名章节'}`;
            scheduleSave();
        });
        $('#ns-ch-outline').addEventListener('input', (e) => {
            const { entry } = getCurrentChapterEntry();
            if (entry) { entry.chapter.outline = e.target.value; scheduleSave(); }
        });
        $('#ns-ch-summary').addEventListener('input', (e) => {
            const { entry } = getCurrentChapterEntry();
            if (entry) { entry.chapter.summary = e.target.value; entry.chapter.summaryStale = false; scheduleSave(); }
        });
        $('#ns-editor').addEventListener('input', (e) => {
            const { entry } = getCurrentChapterEntry();
            if (entry) {
                entry.chapter.content = e.target.value;
                if (entry.chapter.finalized) $('#ns-finalize-btn').textContent = e.target.value === entry.chapter.finalized.content ? '已定稿' : '更新定稿';
                entry.chapter.summaryStale = true;
                renderTopbar();
                scheduleSave();
            }
        });

        // AI Buttons
        document.querySelectorAll('[data-ai]').forEach(btn => {
            btn.addEventListener('click', () => runAI(btn.dataset.ai));
        });
        $('#ns-revise-btn').addEventListener('click', runFeedbackRevise);
        $('#ns-gen-chapter-plan').addEventListener('click', () => runAI('chapterPlan'));
        $('#ns-gen-summary').addEventListener('click', () => runAI('summary'));
        $('#ns-gen-outline-btn').addEventListener('click', () => runAI('outline'));
        $('#ns-conflicts-btn').addEventListener('click', () => window.NovelRevise.openConflicts(getBook()));
        $('#ns-book-revise-btn').addEventListener('click', () => window.NovelRevise.open(getBook()));
        $('#ns-revise-undo-btn').addEventListener('click', () => window.NovelRevise.undo(getBook()));
        $('#ns-undo-btn').addEventListener('click', openVersions);
        $('#ns-finalize-btn').addEventListener('click', finalizeChapter);
        $('#ns-timeline-btn').addEventListener('click', openTimeline);
        $('#ns-concepts-btn').addEventListener('click', openConcepts);

        // Lore actions
        $('#ns-new-lore-btn').addEventListener('click', () => openLoreModal(null));
        $('#ns-lore-tabs').addEventListener('click', (e) => {
            const b = e.target.closest('[data-cat]');
            if (!b) return;
            loreFilter = b.dataset.cat;
            $('#ns-lore-tabs').querySelectorAll('button').forEach(x => x.classList.toggle('is-active', x === b));
            renderLore();
        });
        $('#ns-lore-search').addEventListener('input', renderLore);
        $('#ns-lore-list').addEventListener('click', (e) => {
            const card = e.target.closest('[data-lore-id]');
            if (!card) return;
            const book = getBook();
            const item = (book.lore || []).find(x => x.id === card.dataset.loreId);
            if (!item) return;
            const act = e.target.closest('[data-act]')?.dataset.act;
            if (act === 'chat-lore') openCharToChatModal(item);
            else if (act === 'edit-lore') openLoreModal(item);
            else if (act === 'ai-lore') runLoreEdit(item);
            else if (act === 'del-lore') {
                book.lore = book.lore.filter(x => x.id !== item.id);
                scheduleSave();
                renderLore();
            }
        });
        $('#ns-lore-list').addEventListener('change', (e) => {
            if (e.target.dataset.act !== 'toggle-lore') return;
            const card = e.target.closest('[data-lore-id]');
            const book = getBook();
            const item = (book.lore || []).find(x => x.id === card?.dataset.loreId);
            if (item) {
                item.enabled = e.target.checked;
                scheduleSave();
            }
        });

        // Outline & volumes
        $('#ns-meta-title').addEventListener('input', (e) => { getBook().title = e.target.value; renderTopbar(); scheduleSave(); });
        $('#ns-meta-genre').addEventListener('input', (e) => { getBook().genre = e.target.value; scheduleSave(); });
        $('#ns-meta-style').addEventListener('input', (e) => { getBook().style = e.target.value; scheduleSave(); });
        $('#ns-meta-premise').addEventListener('input', (e) => { getBook().premise = e.target.value; scheduleSave(); });
        $('#ns-arc-fields').addEventListener('input', (e) => {
            const key = e.target.dataset.arc;
            if (!key) return;
            const book = getBook();
            book.arc = { ...(book.arc || {}), [key]: e.target.value };
            scheduleSave();
        });
        $('#ns-arc-fields').addEventListener('click', (e) => {
            const key = e.target.closest('[data-arc-ai]')?.dataset.arcAi;
            if (key) runArcEdit(key);
        });
        $('#ns-rule-list').addEventListener('click', (e) => {
            const i = e.target.closest('[data-rule-del]')?.dataset.ruleDel;
            if (i === undefined) return;
            getBook().rules.splice(Number(i), 1);
            scheduleSave();
            renderOutline();
        });
        $('#ns-add-rule-btn').addEventListener('click', () => {
            const rule = (prompt('写一条这本书每次生成都要遵守的规则：', '') || '').trim();
            if (!rule) return;
            saveRule(getBook(), rule);
            renderOutline();
        });
        $('#ns-plan-next-btn').addEventListener('click', openPlanNext);
        const more = $('#ns-more-actions');
        const secondary = $('#ns-secondary-actions');
        const setMore = expanded => {
            more.setAttribute('aria-expanded', String(expanded));
            more.textContent = expanded ? '收起' : '更多';
            secondary.classList.toggle('is-expanded', expanded);
        };
        more.addEventListener('click', () => setMore(more.getAttribute('aria-expanded') !== 'true'));
        document.addEventListener('click', event => {
            if (!more.contains(event.target) && (!secondary.contains(event.target) || event.target.closest('button'))) setMore(false);
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && more.getAttribute('aria-expanded') === 'true') {
                setMore(false);
                more.focus();
            }
        });
        $('#ns-directions-btn').addEventListener('click', openDirections);
        $('#ns-scene-btn').addEventListener('click', openScenePicker);
        $('#ns-readers-btn').addEventListener('click', () => {
            const { book, entry } = getCurrentChapterEntry();
            if (entry) window.NovelComments.openLocal(book, entry.chapter);
        });
        $('#ns-review-btn').addEventListener('click', () => {
            const { book, entry } = getCurrentChapterEntry();
            if (entry?.chapter.content?.trim()) openStateReview(book, entry.chapter);
            else toast('当前章节还没有正文');
        });
        $('#ns-add-vol-btn').addEventListener('click', () => {
            const book = getBook();
            const n = book.volumes.length + 1;
            const vol = {
                id: S.uid('vol'),
                title: `第${n}卷 · 新篇章`,
                chapters: [{
                    id: S.uid('ch'),
                    title: '第一章 新的开始',
                    outline: '', content: '', summary: '', updatedAt: Date.now()
                }]
            };
            book.volumes.push(vol);
            scheduleSave();
            renderOutline();
            toast('已新建分卷');
        });
        $('#ns-volume-list').addEventListener('click', (e) => {
            const actEl = e.target.closest('[data-act]');
            if (!actEl) return;
            const act = actEl.dataset.act;
            const volEl = actEl.closest('[data-vol-id]');
            const book = getBook();
            const vol = book.volumes.find(v => v.id === volEl?.dataset.volId);
            if (!vol) return;
            if (act === 'sum-vol') {
                if (isGenerating) return;
                openCandidate({
                    title: '总结本卷：' + (vol.title || ''), book, action: 'summary', notes: false,
                    messages: [],
                    run: meta => AI.summarizeVolume(vol, meta),
                    accept: async (value) => {
                        vol.summary = value;
                        await S.saveBook(book);
                        return '';
                    }
                });
            } else if (act === 'plan-vol') {
                openVolumePlan(book, vol);
            } else if (act === 'add-ch-in-vol') {
                addChapterToVolume(vol);
                renderOutline();
                toast('已添加新章节');
            } else if (act === 'rename-vol') {
                const next = prompt('请输入新的分卷名：', vol.title);
                if (next && next.trim()) {
                    vol.title = next.trim();
                    scheduleSave();
                    renderOutline();
                }
            } else if (act === 'jump-ch') {
                const chEl = actEl.closest('[data-ch-id]');
                if (chEl) {
                    currentChapterId = chEl.dataset.chId;
                    S.saveMeta({ currentBookId, currentChapterId });
                    switchView('write');
                }
            } else if (act === 'del-ch') {
                const chEl = actEl.closest('[data-ch-id]');
                const chId = chEl?.dataset.chId;
                if (!confirm('确定删除这一章吗？')) return;
                vol.chapters = vol.chapters.filter(c => c.id !== chId);
                if (!vol.chapters.length && book.volumes.length > 1) {
                    book.volumes = book.volumes.filter(v => v.id !== vol.id);
                }
                scheduleSave();
                renderOutline();
            }
        });
        $('#ns-volume-list').addEventListener('input', (e) => {
            const volId = e.target.dataset.volSummary;
            if (!volId) return;
            const vol = (getBook().volumes || []).find(v => v.id === volId);
            if (vol) { vol.summary = e.target.value; scheduleSave(); }
        });
        $('#ns-memory-btn').addEventListener('click', openMemoryModal);
        $('#ns-preset-btn')?.addEventListener('click', openPresetModal);
        $('#ns-focus-btn').addEventListener('click', () => {
            const on = $('#ns-app').classList.toggle('is-focus');
            $('#ns-focus-btn').textContent = on ? '退出' : '专注';
        });
    }

    async function init() {
        syncTheme();
        setInterval(syncTheme, 2000);
        const meta = S.loadMeta();
        if (typeof meta.fontIdx === 'number') fontIdx = Math.max(0, Math.min(FONT_SIZES.length - 1, meta.fontIdx));
        if (typeof meta.fontFamilyIdx === 'number') fontFamilyIdx = Math.max(0, Math.min(FONT_FAMILIES.length - 1, meta.fontFamilyIdx));
        if (typeof meta.lineHeightIdx === 'number') lineHeightIdx = Math.max(0, Math.min(LINE_HEIGHTS.length - 1, meta.lineHeightIdx));
        applyTypography();
        books = await S.loadAllBooks();
        currentBookId = (meta.currentBookId && books.some(b => b.id === meta.currentBookId)) ? meta.currentBookId : books[0].id;
        currentChapterId = meta.currentChapterId || '';

        // Handoff from Character Manager -> "导出为小说": open the conversion wizard
        let pendingHandoff = null;
        try {
            if (window.parent && window.parent !== window && window.parent.__myrpNovelHandoff) {
                pendingHandoff = window.parent.__myrpNovelHandoff;
                window.parent.__myrpNovelHandoff = null;
            } else {
                const rawHandoff = localStorage.getItem('myrp_novel_handoff_v1');
                if (rawHandoff) {
                    localStorage.removeItem('myrp_novel_handoff_v1');
                    pendingHandoff = JSON.parse(rawHandoff);
                }
            }
        } catch (_) {}

        bindEvents();
        if (AI.isStandalone()) {
            const apiBtn = $('#ns-api-btn');
            const themeBtn = $('#ns-theme-btn');
            const fromChatBtn = $('#ns-shelf-from-chat');
            if (apiBtn) { apiBtn.hidden = false; apiBtn.addEventListener('click', openApiSettingsModal); }
            if (themeBtn) {
                themeBtn.hidden = false;
                themeBtn.addEventListener('click', () => {
                    const nextDark = !document.documentElement.classList.contains('dark');
                    document.documentElement.classList.toggle('dark', nextDark);
                    try { localStorage.setItem('myrp_novel_standalone_theme_v1', nextDark ? 'dark' : 'light'); } catch (_) {}
                });
            }
            if (fromChatBtn) fromChatBtn.hidden = true;
        }
        let pendingMojanHandoff = null;
        let selectBookId = '';
        try {
            if (window.parent && window.parent !== window) {
                if (window.parent.__myrpNovelMojanHandoff) {
                    pendingMojanHandoff = window.parent.__myrpNovelMojanHandoff;
                    window.parent.__myrpNovelMojanHandoff = null;
                }
                if (window.parent.__myrpNovelSelectBookId) {
                    selectBookId = window.parent.__myrpNovelSelectBookId;
                    window.parent.__myrpNovelSelectBookId = '';
                }
            }
        } catch (_) {}

        if (selectBookId && books.some(b => b.id === selectBookId)) {
            currentBookId = selectBookId;
            currentChapterId = getFlatChapters(getBook())[0]?.chapter?.id || '';
            S.saveMeta({ currentBookId, currentChapterId });
        }

        window.addEventListener('message', (event) => {
            const d = event.data;
            if (!d || typeof d !== 'object') return;
            if (d.type === 'MYRP_NOVEL_OPEN_HANDOFF') {
                try {
                    const h = window.parent && window.parent !== window ? window.parent.__myrpNovelHandoff : null;
                    if (h) {
                        window.parent.__myrpNovelHandoff = null;
                        if (h.character) openImportChatModal(h);
                    }
                } catch (_) {}
            } else if (d.type === 'MYRP_NOVEL_OPEN_MOJAN_HANDOFF') {
                try {
                    const h = window.parent && window.parent !== window ? window.parent.__myrpNovelMojanHandoff : null;
                    if (h) {
                        window.parent.__myrpNovelMojanHandoff = null;
                        handleMojanHandoff(h);
                    }
                } catch (_) {}
            } else if (d.type === 'MYRP_NOVEL_SELECT_BOOK' && d.bookId) {
                const found = books.find(b => b.id === d.bookId);
                if (found) {
                    currentBookId = found.id;
                    currentChapterId = getFlatChapters(found)[0]?.chapter?.id || '';
                    S.saveMeta({ currentBookId, currentChapterId });
                    switchView('write');
                }
            } else if (d.type === 'MYRP_NOVEL_ACTIVATED') {
                syncTheme();
                AI.requestParentConfig();
            } else if (d.type === 'MYRP_PARENT_CONFIG_UPDATED') {
                AI.requestParentConfig();
            }
        });

        AI.onConfig(renderModelSelect);
        AI.requestParentConfig();
        renderWrite();
        if (pendingHandoff && pendingHandoff.character) setTimeout(() => openImportChatModal(pendingHandoff), 250);
        if (pendingMojanHandoff && pendingMojanHandoff.card) setTimeout(() => handleMojanHandoff(pendingMojanHandoff), 250);
    }

    // The book plaza (plaza.js) reads the shelf and adds copied books through this.
    window.NovelHost = {
        books: () => books,
        async addBook(book) {
            books.unshift(book);
            await S.saveBook(book);
            currentBookId = book.id;
            currentChapterId = book.volumes[0]?.chapters?.[0]?.id || '';
            S.saveMeta({ currentBookId, currentChapterId });
        },
        openConflictRepair,
        uid: S.uid,
        saveCurrent: scheduleSave,
        saveBook: S.saveBook,
        isBusy: () => isGenerating,
        refresh: () => switchView(currentView),
        openModal, closeModal, toast, escapeHtml, switchView, askInModal
    };

    init();
})();
