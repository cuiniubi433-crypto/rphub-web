// 生图任务轮询：退避 + 硬上限 + 可取消。
// 旧实现在 app.js 里是 `while (job 没结束) { sleep(150); 再查一次 }`，
// 既没有总时长上限，也没有「卡片已经不在页面上就停」的出口，
// 服务端一直返回 queued 时就是 6.7 次/秒永久请求，手机发热耗电都从这里来。
(function () {
    const DEFAULTS = Object.freeze({
        minDelayMs: 500,      // 第一次查询等 500ms
        maxDelayMs: 4000,     // 状态没变化时最多退到 4s 一次
        totalTimeoutMs: 600000, // 整体 10 分钟还没完就放弃等待（任务在服务端继续）
        fetchTimeoutMs: 15000   // 单次请求 15s 没响应就算失败
    });

    const CANCELLED = 'AbortError';

    const cancelError = (message = '生图等待已取消') => {
        const error = new Error(message);
        error.name = CANCELLED;
        return error;
    };

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    // 单次 JSON 请求，带超时和外部取消信号。
    // 超时用自带的计时器兜住，不依赖 fetch 一定响应 abort（老 Safari / 伪 fetch 都可能不响应）。
    const fetchJson = async (url, options = {}) => {
        const { timeoutMs = DEFAULTS.fetchTimeoutMs, signal, ...rest } = options;
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        const forwardAbort = () => controller?.abort();
        let timer = null;
        try {
            if (signal) {
                if (signal.aborted) throw cancelError();
                signal.addEventListener('abort', forwardAbort, { once: true });
            }
            const timeoutText = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} 秒` : `${timeoutMs} 毫秒`;
            const timeoutError = new Error(`生图接口 ${timeoutText}没有响应，已停止等待`);
            const response = await new Promise((resolve, reject) => {
                timer = setTimeout(() => {
                    controller?.abort();
                    reject(timeoutError);
                }, timeoutMs);
                fetch(url, controller ? { ...rest, signal: controller.signal } : rest).then(resolve, reject);
            });
            clearTimeout(timer);
            const text = await response.text();
            let payload = {};
            try { payload = text ? JSON.parse(text) : {}; } catch { /* 交给下面统一报错 */ }
            if (!response.ok) throw new Error(payload.error || text || `HTTP ${response.status}`);
            return payload;
        } catch (error) {
            if (error?.name === CANCELLED) throw error;
            if (error?.name === 'AbortError') {
                if (signal?.aborted) throw cancelError();
                throw new Error(`生图接口 ${timeoutText}没有响应，已停止等待`);
            }
            throw error;
        } finally {
            if (timer) clearTimeout(timer);
            signal?.removeEventListener('abort', forwardAbort);
        }
    };

    /**
     * 持续查询到任务完成。
     * @param {object}   options
     * @param {object}   options.initial   已经拿到的第一个 job
     * @param {Function} options.fetchJob  收到当前 job，返回下一份 job 的 Promise
     * @param {Function} [options.onUpdate] 每次拿到新 job 时回调
     * @param {Function} [options.shouldStop] 返回 true 时立即停止（比如卡片都关了）
     * @param {object}   [options.limits]  覆盖 DEFAULTS
     */
    const poll = async ({ initial, fetchJob, onUpdate, shouldStop, limits = {} } = {}) => {
        if (!initial) throw new Error('缺少初始任务状态');
        if (typeof fetchJob !== 'function') throw new Error('缺少查询函数');
        const config = { ...DEFAULTS, ...limits };
        const deadline = Date.now() + config.totalTimeoutMs;
        const finished = job => ['done', 'failed'].includes(job?.status);

        let job = initial;
        let delay = config.minDelayMs;
        let failures = 0;

        while (!finished(job)) {
            if (shouldStop?.()) throw cancelError();
            if (Date.now() > deadline) {
                const limitText = config.totalTimeoutMs >= 60000
                    ? `${Math.round(config.totalTimeoutMs / 60000)} 分钟`
                    : `${(config.totalTimeoutMs / 1000).toFixed(config.totalTimeoutMs % 1000 ? 1 : 0)} 秒`;
                throw new Error(`生图等待超过 ${limitText}仍未完成，已停止轮询`);
            }
            await sleep(delay);
            const previousStatus = job?.status;
            try {
                job = await fetchJob(job);
                failures = 0;
            } catch (error) {
                if (error?.name === CANCELLED) throw error;
                if (++failures < 5) continue;
                throw error;
            }
            // 状态没推进（还在排队/还在同一个百分比）就放慢，推进了就立刻恢复高频。
            delay = job?.status === previousStatus
                ? Math.min(config.maxDelayMs, Math.round(delay * 1.5))
                : config.minDelayMs;
            try { onUpdate?.(job); } catch (_) { /* 渲染失败不该中断轮询 */ }
        }
        return job;
    };

    window.RPHubImageJobs = Object.freeze({
        poll,
        fetchJson,
        DEFAULTS,
        isCancelled: error => error?.name === CANCELLED
    });
})();
