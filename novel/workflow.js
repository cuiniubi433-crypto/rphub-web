/* Chapter checkpoints and the story state available before a chapter. */
(function (root) {
    'use strict';

    function snapshot(chapter) {
        const { content = '', summary = '', summaryStale = true, scenesDone = 0 } = chapter;
        return { content, summary, summaryStale, scenesDone, adaptationStatus: chapter.adaptation?.status };
    }

    function checkpoint(chapter, label) {
        chapter.versions ||= [];
        chapter.versions.unshift({ ...snapshot(chapter), label, at: Date.now() });
        chapter.versions.length = Math.min(chapter.versions.length, 30);
    }

    function restore(chapter, version) {
        const { adaptationStatus, label, at, ...fields } = version;
        Object.assign(chapter, fields);
        if (adaptationStatus && chapter.adaptation) chapter.adaptation.status = adaptationStatus;
    }

    function context(book, flat, index, useDrafts = false) {
        const lore = (book.lore || []).filter(item => !item.timelineOnly).map(item => ({ ...item }));
        const byId = new Map(lore.map(item => [item.id, item]));
        const hasFinals = flat.some(({ chapter }) => chapter.finalized);
        const chapters = flat.map((entry, i) => {
            if (i >= index) return entry;
            const chapter = entry.chapter;
            const final = chapter.finalized;
            for (const change of final?.changes || []) {
                if (change.item) {
                    const item = { ...change.item };
                    byId.set(item.id, item);
                    lore.push(item);
                } else {
                    const item = byId.get(change.id);
                    if (item) Object.assign(item, change.fields);
                }
            }
            if (final && (!useDrafts || chapter.content === final.content)) {
                return { ...entry, chapter: { ...chapter, content: final.content, summary: final.summary, summaryStale: false } };
            }
            if (useDrafts || !hasFinals) return entry;
            return { ...entry, chapter: { ...chapter, content: '', summary: '', summaryStale: true } };
        });
        return { book: { ...book, lore }, flat: chapters };
    }

    root.NovelWorkflow = { checkpoint, restore, context };
})(window);
