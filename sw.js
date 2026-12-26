// RP Hub 资源缓存。部署时把 BUILD 改成和 index.html 的 rphub-build 一致的值。
// 只处理本站的 assets/ 与页面导航；接口、生图、云同步一律不缓存。
const BUILD = '2026-12-26.2';
// 兼容 GitHub Pages 项目站点：sw.js 在 /仓库名/ 下，资源路径带仓库前缀。
// 旧写法 /^\/assets\// 只匹配域名根目录，部署到子路径时缓存永远不命中。
const SCOPE_PATH = self.location.pathname.replace(/\/sw\.js(?:\?.*)?$/, '/');
const CACHE_PREFIX = `rphub-${encodeURIComponent(SCOPE_PATH)}-`;
const CACHE_NAME = `${CACHE_PREFIX}${BUILD}`;
// assets 与内置墨匠工坊（mojan/）都要缓存，否则离线时 iframe 里的子资源全是 404。
const ASSET_PATTERN = new RegExp(`^${SCOPE_PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:assets/(?:js|css|vendor|art)|mojan|novel)/`);

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

const isAsset = url => url.origin === self.location.origin && ASSET_PATTERN.test(url.pathname);

// 资源：先给缓存，后台顺手更新。第二次打开基本不再等网络。
const staleWhileRevalidate = async request => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    const refresh = fetch(request)
        .then(response => {
            if (response && response.ok) cache.put(request, response.clone());
            return response;
        })
        .catch(() => cached);
    return cached || refresh;
};

// 页面：先走网络（拿到最新构建号），断网才用缓存。
const networkFirst = async request => {
    const cache = await caches.open(CACHE_NAME);
    try {
        const response = await fetch(request);
        if (response && response.ok) cache.put(request, response.clone());
        return response;
    } catch (error) {
        const cached = await cache.match(request);
        if (cached) return cached;
        throw error;
    }
};

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    if (isAsset(url)) {
        event.respondWith(staleWhileRevalidate(request));
        return;
    }
    if (request.mode === 'navigate') {
        event.respondWith(networkFirst(request));
    }
});
