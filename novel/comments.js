/* 评论区: 书评, 本章评论 and 段评 (paragraph comments) for books, plus AI 读者 that simulate a reader comment section.
   AI comments live in book.readerComments so the author sees them locally; publishing to the plaza uploads them too.
   On the plaza, people's comments come from /api/forum/novel-plaza (?comments=). AI comments are always labelled. */
(function () {
    'use strict';

    const H = window.NovelHost;
    const AI = window.NovelAI;
    const esc = (s) => H.escapeHtml(s == null ? '' : String(s));
    // Paragraphs are non-empty lines. A paragraph comment keeps the index and the first 24 characters,
    // so it can find its paragraph again after the author edits the chapter.
    function paragraphs(text) {
        return String(text || '').split(/\n+/).map(s => s.trim()).filter(Boolean);
    }
    function fingerprint(paragraph) {
        return String(paragraph || '').replace(/\s+/g, '').slice(0, 24);
    }
    function locate(paras, comment) {
        if (comment.para < 0) return -1;
        const fps = paras.map(fingerprint);
        if (fps[comment.para] === comment.fp) return comment.para;
        const exact = fps.indexOf(comment.fp);
        if (exact >= 0) return exact;
        // Closest paragraph sharing the most leading characters, otherwise it falls back to the chapter comments.
        let best = -1, bestLen = 7;
        fps.forEach((fp, i) => {
            let n = 0;
            while (n < fp.length && fp[n] === comment.fp[n]) n++;
            if (n > bestLen) { best = i; bestLen = n; }
        });
        return best;
    }

    function chapterList(book) {
        const out = [];
        (book.volumes || []).forEach(v => (v.chapters || []).forEach(ch => out.push(ch)));
        return out;
    }

    function ago(ts) {
        const s = Date.now() / 1000 - ts;
        if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' 分钟前';
        if (s < 86400) return Math.round(s / 3600) + ' 小时前';
        return Math.round(s / 86400) + ' 天前';
    }

    /* ---------- Reading view with bubbles ---------- */

    // source: { title, chapterNo, content, comments: [...], aiVisible, onPost(text, para, fp, parent), onLike(c), onDelete(c), onReport(c), canPost }
    function readerHtml(content, comments) {
        const paras = paragraphs(content);
        const byPara = new Map();
        comments.filter(c => !c.parent).forEach(c => {
            const at = locate(paras, c);
            if (at >= 0) byPara.set(at, (byPara.get(at) || 0) + 1);
        });
        return paras.map((p, i) => `<p class="ns-cm-p" data-para="${i}">${esc(p)}${byPara.get(i)
            ? `<button type="button" class="ns-cm-bubble" data-bubble="${i}" aria-label="${byPara.get(i)} 条段评">${byPara.get(i)}</button>` : ''}</p>`).join('');
    }

    function threadHtml(list, all, interactive = true) {
        if (!all) { all = list; list = list.filter(c => !c.parent); }
        if (!list.length) return '<p class="ns-muted ns-cm-empty">还没有评论，来说第一句。</p>';
        return list.map(c => {
            const replies = all.filter(r => r.parent === c.id);
            const row = (x, reply) => `
                <div class="ns-cm-item${reply ? ' is-reply' : ''}" data-cid="${esc(x.id)}">
                    <div class="ns-cm-who"><b>${esc(x.name)}</b>${x.ai ? '<span class="ns-cm-ai">AI 读者</span>' : ''}${x.stars ? '<span class="ns-cm-stars">' + '★'.repeat(x.stars) + '</span>' : ''}<span class="ns-muted">${x.created ? ago(x.created) : ''}</span></div>
                    <div class="ns-cm-body">${esc(x.body)}</div>
                    ${interactive ? `<div class="ns-cm-acts">
                        <button type="button" class="ns-link-btn${x.liked ? ' is-on' : ''}" data-cm="like">赞 ${x.likes || ''}</button>
                        ${reply ? '' : '<button type="button" class="ns-link-btn" data-cm="reply">回复</button>'}
                        ${x.canDelete ? '<button type="button" class="ns-link-btn" data-cm="del">删除</button>' : ''}
                        ${x.canReport ? '<button type="button" class="ns-link-btn" data-cm="report">举报</button>' : ''}
                    </div>` : ''}
                </div>`;
            return row(c, false) + replies.map(r => row(r, true)).join('');
        }).join('');
    }

    function sortHot(list) {
        return [...list].sort((a, b) => (b.likes || 0) - (a.likes || 0) || (b.created || 0) - (a.created || 0));
    }

    /* Opens a chapter for reading: prose with bubbles, chapter comments at the end, a drawer for paragraph comments. */
    function openReader(src) {
        let showAI = src.local || localStorage.getItem('myrp_novel_show_ai_comments') !== '0';
        let drawer = null; // { para } or { chapter: true }
        let replyTo = null;
        const visible = () => src.comments.filter(c => showAI || !c.ai);
        const paras = paragraphs(src.content);

        const render = (box) => {
            const list = visible();
            const tops = list.filter(c => !c.parent);
            const chapterTops = tops.filter(c => c.para < 0 || locate(paras, c) < 0);
            const aiCount = src.comments.filter(c => c.ai).length;
            box.innerHTML = `
                <div class="ns-cm-reader">
                    ${src.summary ? '<div class="ns-cm-summary"><b>读者反馈汇总</b>' + esc(src.summary) + '</div>' : ''}
                    <div class="ns-cm-bar">
                        <span class="ns-muted">${tops.length - chapterTops.length} 条段评 · ${chapterTops.length} 条本章评论</span>
                        ${!src.local && aiCount ? `<label class="ns-cm-toggle"><input type="checkbox" id="ns-cm-ai" ${showAI ? 'checked' : ''}/> 显示 AI 读者（${aiCount}）</label>` : ''}
                    </div>
                    <article class="ns-cm-text">${readerHtml(src.content, list)}</article>
                    <section class="ns-cm-chapter">
                        <h4>本章评论 · ${chapterTops.length}</h4>
                        ${src.canPost ? '<div class="ns-cm-compose" data-compose="chapter"><textarea class="ns-textarea" rows="2" maxlength="500" placeholder="说说这一章…"></textarea><button type="button" class="ns-btn ns-btn-primary ns-btn-xs" data-cm="send">发表</button></div>' : ''}
                        <div class="ns-cm-list">${chapterTops.length || !src.local ? threadHtml(sortHot(chapterTops), list, !src.local) : '<p class="ns-muted">' + (enabled() ? '正文有更新时，评论会自动生成。' : '在书架打开「自动读者评论」后，这里会显示本章评论。') + '</p>'}</div>
                    </section>
                </div>
                <aside class="ns-cm-drawer" ${drawer ? '' : 'hidden'}>
                    <div class="ns-cm-drawer-head"><b>${drawer ? '段评' : ''}</b><button type="button" class="ns-mini-btn" data-cm="close-drawer">×</button></div>
                    ${drawer ? `<blockquote class="ns-cm-quote">${esc(paras[drawer.para] || '')}</blockquote>
                        <div class="ns-cm-list">${threadHtml(sortHot(tops.filter(c => locate(paras, c) === drawer.para)), list, !src.local)}</div>
                        ${src.canPost ? `<div class="ns-cm-compose" data-compose="para"><textarea class="ns-textarea" rows="2" maxlength="500" placeholder="${replyTo ? '回复 ' + esc(replyTo.name) : '评论这一段…'}"></textarea><button type="button" class="ns-btn ns-btn-primary ns-btn-xs" data-cm="send">发表</button></div>` : ''}` : ''}
                </aside>`;
        };

        const bookLink = src.onBookReviews ? '<button type="button" class="ns-btn ns-btn-ghost" id="ns-cm-book-link">看全书评论</button>' : '';
        H.openModal(src.title, '<div id="ns-cm-root"></div>', '<span class="ns-muted ns-cm-tip">' + (src.canPost ? '点段落末尾的数字看段评，点任意段落可以评论这一段' : '点段落末尾的数字看段评') + '</span>' + bookLink + '<button type="button" class="ns-btn ns-btn-ghost" id="ns-cm-close">关闭</button>', (body, foot, { signal }) => {
            const root = body.querySelector('#ns-cm-root');
            foot.querySelector('#ns-cm-close').onclick = src.onClose || H.closeModal;
            const rerender = () => { render(root); };
            rerender();
            if (src.onBookReviews) foot.querySelector('#ns-cm-book-link').onclick = src.onBookReviews;
            src.observe?.(rerender, signal);
            root.addEventListener('change', (e) => {
                if (e.target.id === 'ns-cm-ai') {
                    showAI = e.target.checked;
                    localStorage.setItem('myrp_novel_show_ai_comments', showAI ? '1' : '0');
                    rerender();
                }
            });
            root.addEventListener('click', async (e) => {
                const bubble = e.target.closest('[data-bubble]');
                const para = e.target.closest('.ns-cm-p');
                const act = e.target.closest('[data-cm]')?.dataset.cm;
                const item = e.target.closest('[data-cid]');
                const comment = item && src.comments.find(c => c.id === item.dataset.cid);
                if (bubble || (para && !act && src.canPost)) {
                    drawer = { para: Number((bubble || para).dataset.bubble ?? para.dataset.para) };
                    replyTo = null;
                    rerender();
                    root.querySelector('.ns-cm-drawer textarea')?.focus();
                    return;
                }
                if (act === 'close-drawer') { drawer = null; replyTo = null; rerender(); return; }
                if (act === 'reply' && comment) {
                    replyTo = comment;
                    const inDrawer = item.closest('.ns-cm-drawer');
                    const box = root.querySelector(inDrawer ? '.ns-cm-drawer textarea' : '[data-compose="chapter"] textarea');
                    if (box) { box.placeholder = '回复 ' + comment.name; box.focus(); }
                    return;
                }
                if (act === 'like' && comment) {
                    try { await src.onLike(comment); rerender(); } catch (err) { H.toast(err.message); }
                    return;
                }
                if (act === 'del' && comment) {
                    if (!confirm('删除这条评论？它下面的回复也会一起删除。')) return;
                    try { await src.onDelete(comment); rerender(); } catch (err) { H.toast(err.message); }
                    return;
                }
                if (act === 'report' && comment) { src.onReport(comment); return; }
                if (act === 'send') {
                    const compose = e.target.closest('[data-compose]');
                    const text = compose.querySelector('textarea').value.trim();
                    if (!text) return;
                    const target = compose.dataset.compose === 'para' ? drawer.para : -1;
                    e.target.disabled = true;
                    try {
                        await src.onPost(text, target, target >= 0 ? fingerprint(paras[target]) : '', replyTo ? replyTo.id : '');
                        replyTo = null;
                        rerender();
                    } catch (err) { e.target.disabled = false; H.toast(err.message); }
                }
            });
        });
    }

    // Reader batches are keyed by the text they evaluated. A reload resumes unfinished work.
    const ENABLED_KEY = 'myrp_novel_auto_comments';
    const SETTLE_MS = 20000;
    const styles = [
        '惜字如金，看到有趣的台词才冒泡', '爱猜伏笔，见到反证会改口',
        '在意人物动机，说话温和但会追问', '擅长接梗，几句话就跑偏又拉回来',
        '追更很久，喜欢指出前后呼应', '对节奏敏感，偶尔一句直接的吐槽',
        '容易被细节打动，偏爱日常片段', '喜欢反驳热门解读，会摆出剧情细节',
        '常潜水，碰到意外转折才发言', '容易误会别人，读完回复会补一句'
    ];
    const nameStarts = ['晚风', '半颗', '没睡醒的', '北桥', '纸船', '橘子', '山雀', '慢走的', '阿白', '在路上'];
    const nameEnds = ['煮茶', '同学', '不催更', '路过', '第七页', '听雨', '今天也在', '小号', '翻到这', '还没睡'];
    let timer = 0;
    let running = false;
    let retryAt = 0;
    let generation = 0;
    const failed = new Map();
    const observed = new WeakMap();
    const enabled = () => localStorage.getItem(ENABLED_KEY) === '1';

    function setEnabled(on) {
        localStorage.setItem(ENABLED_KEY, on ? '1' : '0');
        generation++;
        retryAt = 0;
        failed.clear();
        wake();
    }

    function readerCast() {
        const names = new Set();
        const readers = [];
        while (readers.length < 7) {
            const pick = list => list[Math.floor(Math.random() * list.length)];
            const name = pick(nameStarts) + pick(nameEnds);
            if (names.has(name)) continue;
            names.add(name);
            readers.push({ id: readers.length, name, style: pick(styles) });
        }
        return readers;
    }

    function stableText(chapter) {
        return String(chapter.finalized?.content || chapter.content || '').trim();
    }

    function revision(text) {
        let hash = 2166136261;
        for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
        return text.length + ':' + (hash >>> 0).toString(36);
    }

    function sourceFor(book) {
        const chapters = chapterList(book).map((chapter, i) => {
            const text = stableText(chapter);
            return { chapter, number: i + 1, text, key: revision((chapter.title || '') + '\n' + text) };
        }).filter(entry => entry.text);
        return { chapters, key: revision(JSON.stringify([book.title, book.genre, chapters.map(x => [x.chapter.id, x.key])])) };
    }

    function commentsFor(book, chapter) {
        if (!chapter) return (book.readerComments || []).filter(c => c.chapter === 0);
        const number = chapterList(book).indexOf(chapter) + 1;
        return (book.readerComments || []).filter(c => c.chapterId ? c.chapterId === chapter.id : c.chapter === number);
    }

    function specialChapter(title = '') {
        return /番外|外传|特别篇|特典|彩蛋|楔子|序章|终章|大结局|尾声|后记|后日谈|间章|附录/.test(title);
    }

    function chapterExcerpts(text) {
        const paras = paragraphs(text);
        const count = Math.min(48, paras.length);
        return Array.from({ length: count }, (_, i) => {
            const at = count === 1 ? 0 : Math.round(i * (paras.length - 1) / (count - 1));
            return { at, text: paras[at].slice(0, 240) };
        });
    }

    async function generate(job) {
        const cast = readerCast();
        const { book, entry, source } = job;
        const special = entry && specialChapter(entry.chapter.title || '');
        const excerpts = entry ? chapterExcerpts(entry.text) : [];
        const bookSample = source.chapters.length <= 20 ? source.chapters
            : [...source.chapters.slice(0, 4), ...source.chapters.slice(-16)];
        const reference = entry ? { title: entry.chapter.title, number: entry.number, excerpts }
            : bookSample.map(({ chapter, text }) => ({
                title: chapter.title, excerpt: String(chapter.finalized?.summary || (!chapter.summaryStale && chapter.summary)
                    || [text.slice(0, 180), text.slice(-140)].join(' ')).slice(0, 500)
            }));
        const scope = entry ? (special ? '特殊篇章' : '普通章节') : '整部作品';
        const task = entry
            ? (special ? '围绕这篇的独立内容和特殊篇章用途讨论，比如番外补充了哪个人物侧面，或尾声给人的余味。' : '有本章评论，也给值得讨论的正文段落写少量段评。')
            : '评价目前读过的整部作品，写书评和读者回复。正文范围可能只写到开头，别当作已完结。';
        const messages = [
            { role: 'system', content: '模拟中文小说评论区。根据读过的情节说话，像各自发帖的网友。可以争论、接梗、改口、批评或夸喜欢的细节。口吻和长度有差异，别报人设、别写成统一的点评模板。不要虚构原文中未出现的事件。只返回 JSON。' },
            { role: 'user', content: JSON.stringify({
                title: book.title, genre: book.genre, scope, reference, readers: cast,
                task: task + ' 生成 6 到 10 条短评，其中至少两条是不同读者对前面主评论的具体回复。'
                    + 'reader 用读者 ID。段评 para 用摘录的 at，本章评论和书评 para 为 -1。'
                    + 'replyTo 填被回复的主评论在数组里的下标，否则填 null。书评的主评论带 1–5 星，回复不用打星。'
                    + '返回 {"comments":[{"reader":0,"para":-1,"replyTo":null,"body":"文字","stars":4}]}'
            }) }
        ];
        const data = window.NovelConvert.extractJson(await AI.completeText(messages, null, true, { temperature: 0.95 }));
        const rows = Array.isArray(data?.comments) ? data.comments.slice(0, 14) : [];
        const now = Math.floor(Date.now() / 1000);
        const allowed = new Set(excerpts.map(item => item.at));
        const paras = entry ? paragraphs(entry.text) : [];
        const accepted = [];
        rows.forEach((row, i) => {
            const person = Number.isInteger(row?.reader) ? cast[row.reader] : null;
            if (!person || typeof row.body !== 'string' || !row.body.trim()) return;
            const parent = Number.isInteger(row.replyTo) && row.replyTo >= 0 && row.replyTo < i ? accepted[row.replyTo] : null;
            if (row.replyTo != null && (!parent || parent.parent || parent.name === person.name)) return;
            const para = parent ? parent.para : allowed.has(row.para) ? row.para : -1;
            accepted[i] = {
                id: H.uid('aic'), ai: true, chapter: entry?.number || 0, chapterId: entry?.chapter.id || '',
                name: person.name, body: row.body.trim().slice(0, 500),
                para, fp: para >= 0 ? fingerprint(paras[para]) : '', parent: parent?.id || '',
                stars: !entry && !parent && row.stars ? Math.max(1, Math.min(5, Math.round(Number(row.stars) || 4))) : 0,
                created: now - (rows.length - i) * 29
            };
        });
        const result = accepted.filter(Boolean);
        if (!result.some(c => c.parent) || !result.some(c => !c.parent && c.para < 0)) throw new Error('评论缺少主贴或对话');
        return result;
    }

    function nextJob() {
        for (const book of H.books()) {
            const source = sourceFor(book);
            if (!source.chapters.length) continue;
            for (const { chapter, key } of source.chapters) {
                const last = observed.get(chapter);
                if (last?.key !== key) observed.set(chapter, { key, since: Date.now() });
            }
            const available = source.chapters.filter(({ chapter }) => Date.now() - observed.get(chapter).since >= SETTLE_MS);
            if (!available.length) continue;
            const stats = book.autoCommentRevisions || {};
            const candidates = available.map(entry => ({ book, source, entry, id: entry.chapter.id, key: entry.key }));
            // Refresh the book discussion once the current text has settled.
            if (available.length === source.chapters.length) candidates.unshift({ book, source, id: '$book', key: source.key });
            const job = candidates.find(c => stats[c.id] !== c.key && (failed.get(jobKey(c)) || 0) < 3);
            if (job) return job;
        }
        return null;
    }

    function jobKey(job) {
        return JSON.stringify([job.book.id, job.id, job.key]);
    }

    function wake(delay = 0) {
        clearTimeout(timer);
        if (enabled() && !running) timer = setTimeout(run, delay);
    }

    async function run() {
        if (!enabled() || running) return;
        const cfg = AI.getConfig();
        if (H.isBusy() || !cfg.model || !cfg.apiKey || !cfg.apiUrl || Date.now() < retryAt) { wake(5000); return; }
        const job = nextJob();
        if (!job) { wake(5000); return; }
        running = true;
        const token = generation;
        try {
            const fresh = await generate(job);
            if (generation !== token || !enabled() || !H.books().includes(job.book)) return;
            const source = sourceFor(job.book);
            const currentKey = job.entry ? source.chapters.find(e => e.chapter === job.entry.chapter)?.key : source.key;
            if (currentKey !== job.key) return;
            const old = new Set(commentsFor(job.book, job.entry?.chapter).filter(c => c.ai).map(c => c.id));
            job.book.readerComments = (job.book.readerComments || []).filter(c => !old.has(c.id)).concat(fresh);
            job.book.autoCommentRevisions ||= {};
            job.book.autoCommentRevisions[job.id] = job.key;
            await H.saveBook(job.book);
            failed.delete(jobKey(job));
            window.dispatchEvent(new CustomEvent('novel-reader-comments', { detail: job.book.id }));
        } catch (_) {
            if (generation === token) {
                const key = jobKey(job);
                failed.set(key, (failed.get(key) || 0) + 1);
                retryAt = Date.now() + 60000;
            }
        } finally {
            running = false;
            wake(2500);
        }
    }

    function observeComments(book, rerender, signal) {
        window.addEventListener('novel-reader-comments', event => {
            if (event.detail === book.id) rerender();
        }, { signal });
    }

    function openBookReviews(book) {
        H.openModal((book.title || '未命名') + ' · 书评', '<div id="ns-cm-book"></div>',
            '<button type="button" class="ns-btn ns-btn-ghost" id="ns-cm-close">关闭</button>', (box, foot, { signal }) => {
                const render = () => {
                    const list = commentsFor(book);
                    box.querySelector('#ns-cm-book').innerHTML = list.length ? threadHtml(sortHot(list.filter(c => !c.parent)), list, false)
                        : '<p class="ns-muted">' + (enabled() ? '书评会在有正文后自动生成。' : '在书架打开「自动读者评论」后，这里会显示书评。') + '</p>';
                };
                render();
                observeComments(book, render, signal);
                foot.querySelector('#ns-cm-close').onclick = H.closeModal;
            });
    }

    function openLocal(book, chapter) {
        if (!chapter) { openBookReviews(book); return; }
        const chapterNo = chapterList(book).indexOf(chapter) + 1;
        const title = chapter.title || '第' + chapterNo + '章';
        const src = {
            title: title + (specialChapter(title) ? ' · 特别篇评论' : ' · 本章评论'),
            content: stableText(chapter), canPost: false, local: true,
            get comments() { return commentsFor(book, chapter); },
            observe: (render, signal) => observeComments(book, render, signal),
            onBookReviews: () => openBookReviews(book)
        };
        openReader(src);
    }

    /* AI comments uploaded with the book when it is published. Chapter numbers count every chapter in the book. */
    function aiUpload(book, sharedChapters) {
        const indices = new Map(chapterList(book).map((chapter, i) => [chapter.id, i + 1]));
        const list = (book.readerComments || []).filter(c => c.ai).flatMap(c => {
            const chapter = c.chapterId ? indices.get(c.chapterId) : c.chapter;
            return chapter != null && (chapter === 0 || chapter <= sharedChapters) ? [{ ...c, chapter }] : [];
        });
        return list.map(c => ({
            chapter: c.chapter, para: c.para, fp: c.fp, persona: c.name, body: c.body, stars: c.stars || 0, likes: c.likes || 0,
            replyTo: c.parent ? list.findIndex(x => x.id === c.parent) : null
        }));
    }

    AI.onConfig(() => wake());
    window.NovelComments = { openReader, openLocal, openBookReviews, enabled, setEnabled, aiUpload, paragraphs, threadHtml };
})();
