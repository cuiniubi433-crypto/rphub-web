/* 已生成插图作为消息资产保存；渲染成品不再触发第二次生图。 */
(function () {
    'use strict';
    const MARKER = /\[rphub-image:([\w-]+)\]/g;
    const safeUrl = value => typeof value === 'string' && (/^https?:\/\//i.test(value) || /^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);base64,/i.test(value));
    function create(url, prompt, id) {
        if (!safeUrl(url) || !/^[\w-]+$/.test(String(id || ''))) throw new Error('生成图片地址或标识无效');
        return { id, url, prompt: String(prompt || '').slice(0, 1800), createdAt: Date.now() };
    }
    const token = asset => `[rphub-image:${asset.id}]`;
    const lookup = message => new Map((Array.isArray(message?.generatedImages) ? message.generatedImages : []).filter(asset => asset && safeUrl(asset.url)).map(asset => [asset.id, asset]));
    const render = (html, message) => {
        const assets = lookup(message);
        const source = String(html || '');
        if (!assets.size || !source.includes('[rphub-image:')) return source;
        // 只替换正文文本节点；对整个 HTML 字符串 replace 会破坏属性里的同名示例标记。
        const template = document.createElement('template');
        template.innerHTML = source;
        const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        for (const node of nodes) {
            if (node.parentElement?.closest('script,style,code,pre,textarea')) continue;
            const regex = new RegExp(MARKER.source, 'g');
            const content = node.nodeValue;
            let match, offset = 0;
            const fragment = document.createDocumentFragment();
            while ((match = regex.exec(content))) {
                const asset = assets.get(match[1]);
                if (!asset) continue;
                fragment.appendChild(document.createTextNode(content.slice(offset, match.index)));
                const image = document.createElement('img');
                image.className = 'saved-generated-image'; image.src = asset.url;
                image.alt = asset.prompt || '生成插图'; image.loading = 'lazy';
                image.style.cssText = 'max-width:100%;height:auto;border-radius:12px';
                fragment.appendChild(image);
                offset = match.index + match[0].length;
            }
            if (!offset) continue;
            fragment.appendChild(document.createTextNode(content.slice(offset)));
            node.replaceWith(fragment);
        }
        return template.innerHTML;
    };
    const toContext = (text, message) => {
        const assets = lookup(message);
        return String(text || '').replace(MARKER, (_raw, id) => `[插图：${String(assets.get(id)?.prompt || '已保存图片').slice(0, 160)}]`);
    };
    window.RPHubImageAssets = Object.freeze({ create, token, render, toContext });
})();
