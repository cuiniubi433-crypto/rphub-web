// Standalone OpenAI-compatible image generation adapter for preview pages.
(function () {
    const MAX_ERROR_LENGTH = 320;
    const imagePath = 'images/generations';
    const modelsPath = 'models';

    const requiredText = (value, label) => {
        if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing ${label}`);
        return value.trim();
    };

    // apiUrl may be a server root, an /v1 root, or either complete endpoint.
    // Replacing a complete endpoint lets the same configured URL serve both operations.
    const buildEndpoint = (apiUrl, resource) => {
        const rawUrl = requiredText(apiUrl, 'API URL');
        let url;
        try { url = new URL(rawUrl); }
        catch (_) { throw new Error('Invalid API URL'); }
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid API URL');

        const path = url.pathname.replace(/\/+$/, '');
        const resourcePath = resource === 'models' ? modelsPath : imagePath;
        const completeSuffix = /\/(?:images\/generations|models)$/i;
        if (completeSuffix.test(path)) {
            url.pathname = path.replace(completeSuffix, `/${resourcePath}`);
        } else if (/\/v1$/i.test(path)) {
            url.pathname = `${path}/${resourcePath}`;
        } else {
            url.pathname = `${path}/v1/${resourcePath}`;
        }
        url.hash = '';
        return url.toString();
    };

    const redact = (value, apiKey) => {
        let text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
        if (apiKey) text = text.split(apiKey).join('[redacted]');
        text = text.replace(/Bearer\s+[^\s,;"']+/gi, 'Bearer [redacted]');
        return text.slice(0, MAX_ERROR_LENGTH);
    };

    const readResponse = async response => {
        if (typeof response?.text === 'function') {
            const text = await response.text();
            if (!text) return { payload: null, text: '' };
            try { return { payload: JSON.parse(text), text }; }
            catch (_) { return { payload: null, text }; }
        }
        if (typeof response?.json === 'function') {
            try { return { payload: await response.json(), text: '' }; }
            catch (_) { return { payload: null, text: '' }; }
        }
        return { payload: null, text: '' };
    };

    const errorDetail = (payload, rawText) => {
        const error = payload?.error;
        const candidates = [
            typeof error === 'string' ? error : error?.message,
            payload?.message,
            payload?.detail,
            rawText
        ];
        return candidates.find(value => typeof value === 'string' && value.trim()) || '';
    };

    const getFetch = options => {
        const fetcher = options.fetch || (typeof fetch === 'function' ? fetch : null);
        if (typeof fetcher !== 'function') throw new Error('Fetch is unavailable');
        return fetcher;
    };

    const requestJson = async (options, method, body, resource) => {
        const apiKey = requiredText(options.apiKey, 'API key');
        const url = buildEndpoint(options.apiUrl, resource);
        let response;
        try {
            response = await getFetch(options)(url, {
                method,
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                ...(options.signal ? { signal: options.signal } : {})
            });
        } catch (error) {
            if (error?.name === 'AbortError' || options.signal?.aborted) {
                const aborted = new Error('Image API request was cancelled');
                aborted.name = 'AbortError';
                throw aborted;
            }
            throw new Error(redact(error?.message || 'Image API network request failed', apiKey));
        }

        const { payload, text } = await readResponse(response);
        if (!response?.ok) {
            const status = Number(response?.status) || 0;
            const detail = redact(errorDetail(payload, text), apiKey);
            throw new Error(`Image API request failed (HTTP ${status})${detail ? `: ${detail}` : ''}`);
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            throw new Error('Image API returned an invalid JSON response');
        }
        return payload;
    };

    const generateImage = async options => {
        if (!options || typeof options !== 'object') throw new Error('Missing image API configuration');
        const model = requiredText(options.model, 'model');
        const prompt = requiredText(options.prompt, 'prompt');
        const body = { model, prompt };
        const negative = typeof options.negativePrompt === 'string' ? options.negativePrompt.trim() : '';
        if (negative) body.negative_prompt = negative;
        // 高级参数（步数 / 引导 / 采样器 / 噪声调度）只有用户明确开启时才带上：
        // 多数 OpenAI 兼容接口不认这些字段，硬塞会被判 400。
        if (options.extra && typeof options.extra === 'object') {
            for (const [key, value] of Object.entries(options.extra)) {
                if (value === undefined || value === null || value === '') continue;
                if (['model', 'prompt', 'size', 'negative_prompt'].includes(key)) continue;
                body[key] = value;
            }
        }
        if (options.size !== undefined && options.size !== null && String(options.size).trim()) {
            body.size = String(options.size).trim();
        }
        const payload = await requestJson(options, 'POST', body, 'images');
        const image = Array.isArray(payload.data) ? payload.data[0] : null;
        if (typeof image?.url === 'string' && image.url.trim()) return image.url.trim();
        if (typeof image?.b64_json === 'string' && image.b64_json.trim()) {
            const mime = typeof image.mime_type === 'string' && /^image\/[a-z\d.+-]+$/i.test(image.mime_type.trim())
                ? image.mime_type.trim()
                : 'image/png';
            return `data:${mime};base64,${image.b64_json.replace(/\s+/g, '')}`;
        }
        throw new Error('Image API returned no usable image');
    };

    const getModels = async options => {
        if (!options || typeof options !== 'object') throw new Error('Missing image API configuration');
        const payload = await requestJson(options, 'GET', undefined, 'models');
        const lists = [payload.data, payload.models].filter(Array.isArray);
        const ids = [];
        for (const list of lists) {
            for (const item of list) {
                const id = typeof item === 'string' ? item : item?.id;
                if (typeof id === 'string' && id.trim()) ids.push(id.trim());
            }
            if (ids.length) break;
        }
        if (!ids.length) throw new Error('Image API returned no models');
        return ids;
    };

    window.RPHubCustomImageApi = Object.freeze({ generateImage, getModels });
})();
