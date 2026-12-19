/* 按意见修改整本设定: one opinion revises the premise, arcs, characters, world rules and volume plans together.
   The model returns small before/after patches; the author ticks which to keep, and a snapshot allows undo. */
(function () {
    'use strict';

    const H = window.NovelHost;
    const AI = window.NovelAI;
    const esc = (s) => H.escapeHtml(s == null ? '' : String(s));
    const SNAPSHOT_KEY = 'myrp_novel_revise_undo_v1';

    // Every editable text in the book's setup, keyed so patches can point at it.
    function collectFields(book) {
        const fields = [];
        const add = (key, label, value, write) => fields.push({ key, label, value: String(value || ''), write });
        add('premise', '核心主线', book.premise, v => { book.premise = v; });
        add('style', '文风', book.style, v => { book.style = v; });
        Object.entries(AI.ARC_LABELS).forEach(([k, label]) => add('arc.' + k, label, (book.arc || {})[k], v => { book.arc ||= {}; book.arc[k] = v; }));
        (book.rules || []).forEach((rule, i) => add('rule.' + i, '写作规则 ' + (i + 1), rule, v => { book.rules[i] = v; }));
        (book.lore || []).forEach(item => {
            const kind = item.category === 'world' ? '世界观' : item.category === 'plot' ? '伏笔' : '人物';
            add('lore.' + item.id, kind + '：' + (item.name || '未命名'), item.content, v => { item.content = v; });
        });
        (book.volumeOutline || []).forEach((v, i) => add('vol.' + i, '分卷粗纲：' + (v.title || '第' + (i + 1) + '卷'), v.goal, x => { v.goal = x; }));
        (book.volumes || []).forEach(vol => {
            if (!vol.plan) return;
            add('plan.' + vol.id, (vol.title || '本卷') + ' · 本卷目标', vol.plan.goal, v => { vol.plan.goal = v; });
            (vol.plan.events || []).forEach((ev, i) => add('event.' + vol.id + '.' + i, (vol.title || '本卷') + ' · 事件「' + (ev.title || i + 1) + '」', ev.detail,
                v => { ev.detail = v; }));
        });
        return fields.filter(f => f.value.trim());
    }

    function writtenChapters(book) {
        const out = [];
        (book.volumes || []).forEach(vol => (vol.chapters || []).forEach(ch => {
            if (String(ch.content || '').trim()) out.push({ id: ch.id, title: ch.title || '未命名章节', summary: String(ch.summary || ch.outline || '').slice(0, 300) });
        }));
        return out;
    }

    function readPatches(result, byKey) {
        if (!Array.isArray(result?.patches)) return null;
        const patches = [];
        for (const item of result.patches) {
            const field = byKey.get(item?.field);
            if (!field || typeof item.before !== 'string' || !item.before || typeof item.after !== 'string' || item.before === item.after) continue;
            const start = field.value.indexOf(item.before);
            if (start < 0 || field.value.indexOf(item.before, start + 1) !== -1) continue;
            const end = start + item.before.length;
            if (patches.some(p => p.field === field.key && start < p.end && end > p.start)) continue;
            patches.push({ field: field.key, label: field.label, before: item.before, after: item.after, start, end, reason: String(item.reason || '') });
        }
        return patches;
    }

    function open(book) {
        let patches = [];
        let conflicts = [];
        H.openModal('按意见修改整本设定', `
            <p class="ns-muted">写下你想改的方向。AI 会同时检查主线、人物、世界规则和分卷规划，列出要改的地方，你勾选后才会写入。已写的正文不会被改动。</p>
            <textarea class="ns-textarea" rows="4" id="ns-rv-opinion" placeholder="例如：雷振、吴铁柱只当供应商和交易对象，商业帝国和战甲由陈意非和豆宝自己做"></textarea>
            <p class="ns-muted" id="ns-rv-status"></p>
            <div id="ns-rv-result"></div>`,
            '<button type="button" class="ns-btn ns-btn-ghost" id="ns-rv-cancel">关闭</button><button type="button" class="ns-btn ns-btn-primary" id="ns-rv-go">生成修改稿</button><button type="button" class="ns-btn ns-btn-primary" id="ns-rv-apply" hidden>应用勾选的修改</button>',
            (box, foot) => {
                const status = box.querySelector('#ns-rv-status');
                const result = box.querySelector('#ns-rv-result');
                const go = foot.querySelector('#ns-rv-go');
                const apply = foot.querySelector('#ns-rv-apply');
                const cancel = foot.querySelector('#ns-rv-cancel');
                cancel.onclick = H.closeModal;
                go.onclick = async () => {
                    const opinion = box.querySelector('#ns-rv-opinion').value.trim();
                    if (!opinion) { status.textContent = '先写下修改意见'; return; }
                    const fields = collectFields(book);
                    const byKey = new Map(fields.map(f => [f.key, f]));
                    const chapters = writtenChapters(book);
                    const messages = [
                        { role: 'system', content: '你是长篇小说的设定编辑。按作者意见修订整本书的设定，让主线、人物、世界规则和分卷规划彼此一致。只改和意见相关、或因意见而产生矛盾的地方，其余文字保持原样，不加新剧情。' },
                        { role: 'user', content: JSON.stringify({
                            opinion, title: book.title,
                            fields: fields.map(f => ({ field: f.key, label: f.label, text: f.value })),
                            writtenChapters: chapters,
                            instructions: '只返回 JSON：{"patches":[{"field":"字段键名","before":"原文中唯一、逐字匹配的片段","after":"修改后的片段","reason":"为什么改，一句话"}],'
                                + '"conflicts":[{"id":"对应的已写章节 ID","problem":"这一章和新设定哪里冲突"}]}。'
                                + 'before 必须从对应字段逐字复制，包括标点，尽量短但要唯一；要删掉一段就让 after 为空字符串。'
                                + 'conflicts 只列 writtenChapters 里确实和新设定冲突的章节，没有就给空数组。'
                        }) }
                    ];
                    apply.hidden = true;
                    result.innerHTML = '';
                    const response = await askAI(messages, status, go, cancel);
                    if (response === null) return;
                    const data = window.NovelConvert.extractJson(response);
                    patches = readPatches(data, byKey);
                    if (!patches) { status.textContent = '没有收到可用的修改稿，可以重试。'; return; }
                    conflicts = Array.isArray(data?.conflicts) ? data.conflicts.flatMap(c => {
                        const chapter = chapters.find(x => x.id === c?.id) || chapters.find(x => x.title === c?.chapter);
                        return chapter && typeof c.problem === 'string' ? [{ id: chapter.id, chapter: chapter.title, problem: c.problem }] : [];
                    }) : [];
                    status.textContent = patches.length ? '共 ' + patches.length + ' 处修改，取消勾选的不会写入。' : '没有找到需要修改的地方。';
                    result.innerHTML = patches.map((p, i) => `
                        <label class="ns-rv-patch"><input type="checkbox" data-rv="${i}" checked />
                            <span><b>${esc(p.label)}</b>${p.reason ? '<small>' + esc(p.reason) + '</small>' : ''}
                            <del>${esc(p.before)}</del><ins>${esc(p.after) || '（删除这段）'}</ins></span></label>`).join('')
                        + (conflicts.length ? '<div class="ns-rv-conflicts"><b>这些已写章节可能受影响，应用设定后可逐章检查：</b><ul>'
                            + conflicts.map(c => '<li><b>' + esc(c.chapter) + '</b>：' + esc(c.problem) + '</li>').join('') + '</ul></div>' : '');
                    apply.hidden = !patches.length;
                };
                apply.onclick = () => {
                    const chosen = patches.filter((p, i) => box.querySelector('[data-rv="' + i + '"]').checked);
                    if (!chosen.length) { status.textContent = '没有勾选任何修改'; return; }
                    const fields = new Map(collectFields(book).map(f => [f.key, f]));
                    if (chosen.some(p => !fields.get(p.field) || fields.get(p.field).value.slice(p.start, p.end) !== p.before)) {
                        status.textContent = '设定在生成后被改动过，请重新生成修改稿。';
                        return;
                    }
                    try { localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ bookId: book.id, at: Date.now(), book: JSON.parse(JSON.stringify(book)) })); } catch (_) {}
                    const byField = new Map();
                    chosen.forEach(p => byField.set(p.field, [...(byField.get(p.field) || []), p]));
                    byField.forEach((list, key) => {
                        const field = fields.get(key);
                        let text = field.value;
                        list.sort((a, b) => b.start - a.start).forEach(p => { text = text.slice(0, p.start) + p.after + text.slice(p.end); });
                        field.write(text);
                    });
                    H.closeModal();
                    H.refresh();
                    book.revisionConflicts = conflicts;
                    H.saveCurrent();
                    if (conflicts.length) openConflicts(book);
                    else H.toast('已应用 ' + chosen.length + ' 处修改');
                };
            }, { dismissOnBackdrop: false });
    }

    function openConflicts(book) {
        const conflicts = book.revisionConflicts || [];
        H.openModal('受影响的章节', conflicts.map((item, i) =>
            '<section class="ns-panel-card"><strong>' + esc(item.chapter) + '</strong><p>' + esc(item.problem)
            + '</p><button class="ns-btn" data-repair="' + i + '">定位并起草修订</button></section>').join('')
            || '<p>当前没有待检查的章节。</p>',
            '<button class="ns-btn" id="m-close">关闭</button>', (body, foot) => {
                foot.querySelector('#m-close').onclick = H.closeModal;
                body.onclick = event => {
                    const index = event.target.dataset.repair;
                    if (index === undefined) return;
                    const item = conflicts[Number(index)];
                    H.openConflictRepair(book, item.id, item.problem);
                };
            });
    }

    async function askAI(messages, status, start, cancel) {
        return H.askInModal(meta => AI.completeText(messages, meta), status, start, cancel);
    }

    function lastSnapshot(book) {
        try {
            const snap = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) || 'null');
            return snap && snap.bookId === book.id ? snap : null;
        } catch (_) { return null; }
    }

    async function undo(book) {
        const snap = lastSnapshot(book);
        if (!snap) { H.toast('没有可撤回的修改'); return; }
        if (!confirm('撤回到 ' + new Date(snap.at).toLocaleString() + ' 修改前的设定吗？之后在设定上做的其他改动也会一起撤回，正文不受影响。')) return;
        ['premise', 'style', 'arc', 'rules', 'lore', 'volumeOutline'].forEach(k => { book[k] = snap.book[k]; });
        const plans = new Map((snap.book.volumes || []).map(v => [v.id, v.plan]));
        (book.volumes || []).forEach(v => { if (plans.has(v.id)) v.plan = plans.get(v.id); });
        book.revisionConflicts = snap.book.revisionConflicts || [];
        localStorage.removeItem(SNAPSHOT_KEY);
        H.saveCurrent();
        H.refresh();
        H.toast('已撤回上次修改');
    }

    window.NovelRevise = { open, openConflicts, undo, canUndo: (book) => !!lastSnapshot(book) };
})();
