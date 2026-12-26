/* 原版 MyRP Trinity 关联注册表提取：保留工程关联，不载入原生账号/接口广播。 */
(function(){
'use strict';
if(window.MyRPTrinity)return;
const LINKS_KEY='myrp_trinity_links_v1';
function safeJsonParse(raw,fallback){try{return JSON.parse(raw)??fallback;}catch{return fallback;}}
function notifyIframes(message){
    try {
        const origin = location.origin === 'null' ? '*' : location.origin;
        document.querySelectorAll('iframe[src*="mojan/studio/index.html"],iframe[src*="novel/index.html"]').forEach(frame => {
            try { frame.contentWindow?.postMessage(message, origin); } catch (_) {}
        });
    } catch (_) {}
}
    // --- 1. Cross-Module Link Registry ---
    function readLinks() {
        const list = safeJsonParse(localStorage.getItem(LINKS_KEY) || '[]', []);
        return Array.isArray(list) ? list.filter(x => x && typeof x === 'object') : [];
    }

    function writeLinks(list) {
        const clean = Array.isArray(list) ? list : [];
        try { localStorage.setItem(LINKS_KEY, JSON.stringify(clean)); } catch (_) {}
        try { window.dispatchEvent(new CustomEvent('myrp-trinity-links-changed', { detail: { links: clean } })); } catch (_) {}
        notifyIframes({ type: 'MYRP_TRINITY_LINKS_CHANGED' });
        return clean;
    }

    function matchIds(item, q) {
        if (!item || !q) return false;
        return Boolean(
            (q.chatUuid && item.chatUuid === q.chatUuid) ||
            (q.novelBookId && item.novelBookId === q.novelBookId) ||
            (q.mojanProjectId && item.mojanProjectId === q.mojanProjectId)
        );
    }

    function findLink(query) {
        if (!query) return null;
        const q = {
            chatUuid: String(query.chatUuid || '').trim(),
            novelBookId: String(query.novelBookId || '').trim(),
            mojanProjectId: String(query.mojanProjectId || '').trim()
        };
        if (!q.chatUuid && !q.novelBookId && !q.mojanProjectId) return null;
        const list = readLinks();
        return list.find(item => matchIds(item, q)) || null;
    }

    function linkAssets(input) {
        if (!input || typeof input !== 'object') return null;
        const chatUuid = String(input.chatUuid || '').trim();
        const novelBookId = String(input.novelBookId || '').trim();
        const mojanProjectId = String(input.mojanProjectId || '').trim();
        const title = String(input.title || '').trim();
        if (!chatUuid && !novelBookId && !mojanProjectId) return null;

        const list = readLinks();
        const matches = [];
        const rest = [];
        for (const item of list) {
            if (matchIds(item, { chatUuid, novelBookId, mojanProjectId })) {
                matches.push(item);
            } else {
                rest.push(item);
            }
        }

        const merged = {
            id: (matches[0] && matches[0].id) || ('tr_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7)),
            title: title || (matches.find(m => m.title)?.title) || '关联作品',
            chatUuid: chatUuid || (matches.find(m => m.chatUuid)?.chatUuid) || '',
            novelBookId: novelBookId || (matches.find(m => m.novelBookId)?.novelBookId) || '',
            mojanProjectId: mojanProjectId || (matches.find(m => m.mojanProjectId)?.mojanProjectId) || '',
            updatedAt: Date.now()
        };

        rest.unshift(merged);
        writeLinks(rest);
        return merged;
    }


    function unlinkByChatUuid(chatUuid) {
        const target = String(chatUuid || '').trim();
        if (!target) return false;
        const list = readLinks();
        const next = list.filter(item => item.chatUuid !== target);
        if (next.length === list.length) return false;
        writeLinks(next);
        return true;
    }

window.MyRPTrinity={find:findLink,link:linkAssets,unlinkByChatUuid,readLinks};
})();
