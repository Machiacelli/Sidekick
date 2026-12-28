/**
 * Sidekick Chrome Extension - Background Service Worker
 * Handles extension lifecycle and background tasks
 * Version: 1.0.0
 */

// Remove the retired secondary-key setting from existing installations.
chrome.storage.local.remove('sidekick_secondary_api_key');

// Global Torn API request manager. The ledger records every dispatched HTTP
// request (including failed attempts) and uses a true rolling 60-second window.
// Only Torn API hosts are subject to Torn's shared 90-request ceiling.
const tornRequestManager = (() => {
    const LIMIT = 90;
    const WINDOW_MS = 60_000;
    const LEDGER_KEY = 'sidekick_torn_request_ledger_v1';
    const STATS_KEY = 'sidekick_torn_request_stats_v1';
    let timestamps = [];
    let records = [];
    let initialized = false;
    let initPromise = null;
    let reservationChain = Promise.resolve();
    const pending = new Map();
    const cache = new Map();
    let totals = { dispatched: 0, logicalRequests: 0, cacheHits: 0, dedupHits: 0, errors: 0, retries: 0 };

    async function init() {
        if (initialized) return;
        if (!initPromise) initPromise = (async () => {
            try {
                const stored = await chrome.storage.local.get([LEDGER_KEY, STATS_KEY]);
                const now = Date.now();
                timestamps = (stored[LEDGER_KEY] || []).filter(t => Number.isFinite(t) && now - t < WINDOW_MS);
                records = (stored[STATS_KEY]?.records || []).filter(r => now - r.timestamp < 24 * 60 * 60_000).slice(-2000);
                totals = { ...totals, ...(stored[STATS_KEY]?.totals || {}) };
            } catch (e) { console.warn('Torn request ledger restore failed:', e); }
            initialized = true;
        })();
        await initPromise;
    }

    const isTornUrl = url => {
        try { return new URL(url).hostname === 'api.torn.com'; }
        catch { return false; }
    };

    function priorityFor(url, explicit, moduleName = '') {
        if (explicit) return String(explicit).toLowerCase();
        const path = (() => { try { return new URL(url).pathname; } catch { return ''; } })();
        const module = String(moduleName).toLowerCase();
        if (/auctionhouse/.test(path) || /auction tracker/.test(module)) return 'critical';
        if (/racing/.test(path) || /racing notifier|timer|attack/.test(module)) return 'high';
        if (/personalstats|battlestats|cooldowns/.test(path)) return 'normal';
        if (/trade assistant|book planner/.test(module)) return 'low';
        return 'normal';
    }

    function defaultCacheTtl(url, method) {
        if (method !== 'GET') return 0;
        let parsed; try { parsed = new URL(url); } catch { return 0; }
        const path = parsed.pathname;
        const selections = (parsed.searchParams.get('selections') || '').split(',');
        if (/\/user\/missions/.test(path)) return 0; // Reward rotation is timestamp-driven.
        if (selections.includes('personalstats')) return 15000;
        if (selections.includes('cooldowns')) return 10000;
        if (selections.includes('bars')) return 15000;
        if (selections.includes('log') || selections.includes('logs')) return 60000;
        if (selections.includes('refills')) return 300000;
        if (selections.includes('items')) return 30000;
        if (selections.includes('profile')) return 30000;
        if (selections.includes('money')) return 30000;
        if (/personalstats/.test(path)) return 15000;
        if (/\/user\/log$/.test(path)) return 60000;
        if (/\/user\/items$/.test(path)) return 30000;
        if (/\/market\/auctionhouse/.test(path)) return 5000;
        if (/\/racing\/races$/.test(path)) return 15000;
        if (/\/racing\/timestamp$/.test(path)) return 60000;
        if (/\/racing\//.test(path) && /\/race$/.test(path)) return 30000;
        if (/\/user\/cooldowns/.test(path)) return 10000;
        if (/\/user\/battlestats/.test(path)) return 60000;
        if (/\/user\/inventory/.test(path)) return 30000;
        if (/\/user\/profile/.test(path)) return 30000;
        if (/\/company\//.test(path)) return 300000;
        return 0;
    }

    async function persist() {
        await chrome.storage.local.set({
            [LEDGER_KEY]: timestamps,
            [STATS_KEY]: { totals, records: records.slice(-2000) }
        });
    }

    const queue = [];
    let draining = false;
    let drainTimer = null;
    let activeRequests = 0;
    let blockedUntil = 0;
    const MAX_CONCURRENCY = 8;
    const priorityRank = value => ({ critical: 0, high: 1, normal: 2, low: 3 }[String(value || 'normal').toLowerCase()] ?? 2);

    function scheduleDrain() {
        if (draining) return;
        draining = true;
        (async () => {
            try {
                while (queue.length) {
                    const now = Date.now();
                    timestamps = timestamps.filter(t => now - t < WINDOW_MS);
                    if (blockedUntil > now) {
                        await new Promise(resolve => { drainTimer = setTimeout(resolve, Math.max(50, blockedUntil - now)); });
                        drainTimer = null;
                        continue;
                    }
                    if (activeRequests >= MAX_CONCURRENCY) {
                        await new Promise(resolve => { drainTimer = setTimeout(resolve, 50); });
                        drainTimer = null;
                        continue;
                    }
                    if (timestamps.length >= LIMIT) {
                        const delay = Math.max(50, Math.min(...timestamps) + WINDOW_MS - now + 25);
                        await new Promise(resolve => { drainTimer = setTimeout(resolve, delay); });
                        drainTimer = null;
                        continue;
                    }
                    // Aging prevents low-priority work from being starved by a
                    // continuous stream of high-priority requests.
                    queue.sort((a, b) => {
                        const aRank = priorityRank(a.meta.priority) - Math.floor((now - a.enqueuedAt) / 30000);
                        const bRank = priorityRank(b.meta.priority) - Math.floor((now - b.enqueuedAt) / 30000);
                        return aRank - bRank || a.enqueuedAt - b.enqueuedAt;
                    });
                    const item = queue.shift();
                    activeRequests++;
                    timestamps.push(now);
                    const parsed = (() => { try { const u = new URL(item.url); return u.pathname + u.search.replace(/([?&](?:key|api_key)=)[^&]*/gi, '$1[redacted]'); } catch { return 'unknown'; } })();
                    const record = {
                        timestamp: now,
                        module: String(item.meta.module || 'Unattributed').slice(0, 80),
                        endpoint: parsed,
                        priority: priorityFor(item.url, item.meta.priority, item.meta.module),
                        trigger: String(item.meta.trigger || 'proxyFetch').slice(0, 160),
                        reason: String(item.meta.reason || '').slice(0, 200),
                        status: 'dispatched'
                    };
                    records.push(record);
                    totals.dispatched++;
                    await persist();
                    item.resolve(record);
                }
            } catch (error) {
                while (queue.length) queue.shift().reject(error);
            } finally {
                draining = false;
                if (queue.length) scheduleDrain();
            }
        })();
    }

    async function reserve(url, meta) {
        await init();
        return new Promise((resolve, reject) => {
            queue.push({ url, meta, resolve, reject, enqueuedAt: Date.now() });
            scheduleDrain();
        });
    }

    async function fetch(url, options = {}, meta = {}) {
        if (!isTornUrl(url)) {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), Number(meta.timeout) || 30000);
            try { return await globalThis.fetch(url, { ...options, signal: options.signal || controller.signal }); }
            finally { clearTimeout(timeoutId); }
        }
        await init();
        const method = String(options.method || 'GET').toUpperCase();
        const requestKey = `${method}:${url}:${JSON.stringify(options.headers || {})}:${options.body || ''}`;
        const cacheTtl = Number(meta.cacheTtl) || defaultCacheTtl(url, method);
        totals.logicalRequests++;
        meta = { ...meta, priority: priorityFor(url, meta.priority, meta.module) };
        if (!meta.trigger) {
            let comment = '';
            try { comment = new URL(url).searchParams.get('comment') || ''; } catch { /* ignore */ }
            meta.trigger = comment ? `api-comment:${comment}` : 'module-api-request';
        }
        if (!meta.reason) meta.reason = `Torn API request from ${meta.module || 'unattributed module'}`;
        if (method === 'GET' && cacheTtl > 0) {
            const hit = cache.get(requestKey);
            if (hit && Date.now() - hit.timestamp < cacheTtl) {
                totals.cacheHits++;
                persist().catch(() => {});
                return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers: hit.headers });
            }
            if (hit) cache.delete(requestKey);
        }
        if (pending.has(requestKey)) {
            totals.dedupHits++;
            persist().catch(() => {});
            const shared = await pending.get(requestKey);
            return new Response(shared.body, { status: shared.status, statusText: shared.statusText, headers: shared.headers });
        }
        const task = (async () => {
            for (let attempt = 0; attempt < 2; attempt++) {
                const record = await reserve(url, meta);
                const startedAt = Date.now();
                let retry = false;
                try {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), Number(meta.timeout) || 30000);
                    let response;
                    try { response = await globalThis.fetch(url, { ...options, signal: options.signal || controller.signal }); }
                    finally { clearTimeout(timeoutId); }
                    const body = await response.clone().text();
                    record.status = response.status;
                    record.durationMs = Date.now() - startedAt;
                    if (response.status === 429) {
                        const retryAfter = Number(response.headers.get('Retry-After'));
                        blockedUntil = Math.max(blockedUntil, Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000));
                    }
                    if (!response.ok) totals.errors++;
                    if (response.status >= 500 && method === 'GET' && attempt === 0) {
                        totals.retries++;
                        retry = true;
                        returnAfterRetry: {
                            activeRequests = Math.max(0, activeRequests - 1);
                            await persist();
                            scheduleDrain();
                            await new Promise(resolve => setTimeout(resolve, 500));
                        }
                        continue;
                    }
                    if (response.ok && method === 'GET' && cacheTtl > 0) {
                        cache.set(requestKey, { timestamp: Date.now(), body, status: response.status, statusText: response.statusText, headers: [...response.headers] });
                    while (cache.size > 500) cache.delete(cache.keys().next().value);
                    }
                    return { body, status: response.status, statusText: response.statusText, headers: [...response.headers] };
                } catch (error) {
                    record.status = 'network-error';
                    record.durationMs = Date.now() - startedAt;
                    totals.errors++;
                    if (method === 'GET' && attempt === 0) {
                        totals.retries++;
                        retry = true;
                        activeRequests = Math.max(0, activeRequests - 1);
                        await persist();
                        scheduleDrain();
                        await new Promise(resolve => setTimeout(resolve, 500));
                        continue;
                    }
                    throw error;
                } finally {
                    if (!retry) {
                        activeRequests = Math.max(0, activeRequests - 1);
                        await persist();
                        scheduleDrain();
                    }
                }
            }
            throw new Error('Torn API request failed after retry');
        })();
        pending.set(requestKey, task);
        try {
            const result = await task;
            return new Response(result.body, { status: result.status, statusText: result.statusText, headers: result.headers });
        } finally { pending.delete(requestKey); }
    }

    async function snapshot() {
        await init();
        const now = Date.now();
        timestamps = timestamps.filter(t => now - t < WINDOW_MS);
        const recent = records.filter(r => now - r.timestamp < WINDOW_MS);
        return {
            limit: LIMIT, windowMs: WINDOW_MS, used: timestamps.length,
            available: Math.max(0, LIMIT - timestamps.length),
            queued: queue.length,
            cacheEntries: cache.size,
            inFlight: pending.size,
            active: activeRequests,
            maxConcurrency: MAX_CONCURRENCY,
            blockedUntil: blockedUntil || null,
            nextCapacityAt: timestamps.length >= LIMIT ? Math.min(...timestamps) + WINDOW_MS : null,
            totals: { ...totals },
            cacheHitRate: totals.logicalRequests ? totals.cacheHits / totals.logicalRequests : 0,
            queuedRequests: queue.map(item => ({
                module: String(item.meta.module || 'Unattributed'),
                endpoint: (() => { try { const u = new URL(item.url); return u.pathname + u.search.replace(/([?&](?:key|api_key)=)[^&]*/gi, '$1[redacted]'); } catch { return 'unknown'; } })(),
                priority: priorityFor(item.url, item.meta.priority, item.meta.module),
                trigger: item.meta.trigger || 'module-api-request',
                reason: item.meta.reason || '',
                queuedAt: item.enqueuedAt
            })),
            records: recent.slice(-250).reverse(),
            byModule: recent.reduce((acc, r) => { acc[r.module] = (acc[r.module] || 0) + 1; return acc; }, {})
        };
    }
    return { fetch, snapshot, isTornUrl };
})();

// Extension installation/update handler
chrome.runtime.onInstalled.addListener((details) => {
    console.log('🚀 Sidekick Extension installed/updated:', details.reason);

    if (details.reason === 'install') {
        // First installation
        console.log('🎉 Welcome to Sidekick! Extension installed successfully.');

        // Set default settings
        chrome.storage.local.set({
            'sidekick_first_install': true,
            'sidekick_version': '1.0.0',
            'sidekick_install_date': new Date().toISOString()
        });

    } else if (details.reason === 'update') {
        // Extension updated
        const previousVersion = details.previousVersion;
        console.log(`🔄 Sidekick updated from v${previousVersion} to v1.0.0`);

        chrome.storage.local.set({
            'sidekick_last_update': new Date().toISOString(),
            'sidekick_previous_version': previousVersion,
            'sidekick_version': '1.0.0'
        });
    }
});

// Handle extension startup
chrome.runtime.onStartup.addListener(() => {
    console.log('🌟 Sidekick Extension starting up...');
});

// Handle messages from content scripts
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Redact secrets before logging. Key properties we forward to third
    // parties (the user's Torn API key, embedded in request bodies, and the
    // FactionOps session JWT, sent via Authorization headers) must never land
    // in the console.
    const safeRequest = (() => {
        let r;
        try {
            r = { ...request };
            if (r.apiKey) r.apiKey = '[redacted]';
            if (typeof r.url === 'string') r.url = r.url.replace(/([?&](?:key|api_key)=)[^&]*/gi, '$1[redacted]');
            if (r.body) {
                let parsed;
                try { parsed = JSON.parse(r.body); } catch (_) { parsed = null; }
                if (parsed && typeof parsed === 'object') {
                    if (parsed.apiKey) parsed.apiKey = '[redacted]';
                    if (parsed.token) parsed.token = '[redacted]';
                    r.body = JSON.stringify(parsed);
                } else {
                    r.body = '[redacted]';
                }
            }
            if (r.headers) {
                const h = { ...r.headers };
                if (h.Authorization) h.Authorization = '[redacted]';
                r.headers = h;
            }
        } catch (_) {
            r = { action: request?.action ?? 'unknown' };
        }
        return r;
    })();
    console.log('📨 Background received message:', safeRequest);

    switch (request.action) {
        case 'ping':
            // Simple ping test for debugging
            sendResponse({ success: true, message: 'Background script is alive', timestamp: Date.now() });
            break;

        case 'clearCrimeBadge':
            // Called by the popup when the user views/clears the notification
            // history, so the action badge doesn't stay stuck at a stale count.
            clearBadge()
                .then(() => sendResponse({ success: true }))
                .catch(error => sendResponse({ success: false, error: error.message }));
            return true; // async

        case 'openTornApiMonitor':
            chrome.tabs.create({ url: chrome.runtime.getURL('api-monitor.html') });
            sendResponse({ success: true });
            break;

        case 'getTornApiMonitor':
            tornRequestManager.snapshot().then(data => sendResponse({ success: true, data })).catch(error => sendResponse({ success: false, error: error.message }));
            return true;

        case 'fetchTornApi':
            // Handle Torn API calls from content scripts (avoids CORS)
            handleTornApiCall(request)
                .then(result => sendResponse(result))
                .catch(error => sendResponse({ success: false, error: error.message }));
            return true; // Keep message channel open for async response

        case 'fetchAttackOnlineStatus':
            handleAttackOnlineStatus(request)
                .then(result => sendResponse(result))
                .catch(error => sendResponse({ success: false, error: error.message }));
            return true;

        case 'reportBug':
            // Handle Notion bug reporting
            handleBugReport(request.data)
                .then(result => sendResponse(result))
                .catch(error => sendResponse({ success: false, error: error.message }));
            return true; // Keep message channel open for async response

        case 'getStorageData':
            // Helper for content scripts to access storage
            chrome.storage.local.get(request.keys, (result) => {
                sendResponse({ success: true, data: result });
            });
            return true; // Keep message channel open for async response

        case 'setStorageData':
            // Helper for content scripts to set storage
            chrome.storage.local.set(request.data, () => {
                sendResponse({ success: true });
            });
            return true;

        case 'clearStorageData':
            // Helper for content scripts to clear storage
            chrome.storage.local.clear(() => {
                sendResponse({ success: true });
            });
            return true;

        case 'openOptionsPage':
            // Open the extension options/settings page
            chrome.runtime.openOptionsPage();
            sendResponse({ success: true });
            break;

        case 'notification':
            // Create native Chrome notifications. requireInteraction: true
            // keeps the OS notification on screen until the user interacts
            // (used by acknowledge-required alerts like the event notifier).
            chrome.notifications.create({
                type: 'basic',
                iconUrl: 'assets/icons/swissknife-48.png',
                title: request.title || 'Sidekick',
                message: request.message || 'Notification from Sidekick',
                requireInteraction: request.requireInteraction === true
            });
            sendResponse({ success: true });
            break;

        case 'proxyFetch':
            // Cross-origin fetch proxy for content scripts. Existing callers
            // receive JSON, while Cracking requests plain text.
            (async () => {
                try {
                    const method = request.method || 'GET';
                    const fetchOptions = {
                        method,
                        headers: request.headers || {}
                    };
                    if (request.body && method !== 'GET' && method !== 'HEAD') fetchOptions.body = request.body;

                    const response = await tornRequestManager.fetch(request.url, fetchOptions, { module: request.module, priority: request.priority, trigger: request.trigger, reason: request.reason, cacheTtl: request.cacheTtl, timeout: request.timeout });
                    const responseText = await response.text();
                    if (!response.ok) {
                        // Attach status + raw body so API-style callers can surface
                        // server error messages (e.g. FactionOps 409/426 bodies).
                        // Additive fields — existing callers only read success/error/data.
                        const err = new Error(`Request failed: ${response.status} ${response.statusText}`);
                        err.status = response.status;
                        err.responseBody = responseText;
                        throw err;
                    }

                    if (request.responseType === 'text') {
                        sendResponse({
                            success: true,
                            data: responseText,
                            status: response.status,
                            statusText: response.statusText,
                            responseHeaders: [...response.headers]
                                .map(([key, value]) => `${key}: ${value}`)
                                .join('\r\n')
                        });
                    } else {
                        sendResponse({
                            success: true,
                            data: JSON.parse(responseText),
                            status: response.status,
                            statusText: response.statusText
                        });
                    }
                } catch (error) {
                    const errorResponse = {
                        success: false,
                        error: error.name === 'AbortError' ? 'Request timed out' : error.message,
                        // Status + body of failed requests — the FactionOps
                        // target caller reads these to surface server reasons
                        // (409 conflict, 426 version gate) and to re-auth +
                        // replay on 401. Additive: existing callers only read
                        // success/error/data and ignore them.
                        status: error.status,
                        responseBody: typeof error.responseBody === 'string'
                            ? error.responseBody.slice(0, 500)
                            : undefined
                    };
                    sendResponse(errorResponse);
                }
            })();
            return true;

        case 'crimeNotifierAlert':
            // Handle Crime Notifier alerts with browser notifications and badge
            handleCrimeNotifierAlert(request.data)
                .then(result => sendResponse(result))
                .catch(error => sendResponse({ success: false, error: error.message }));
            return true;

        default:
            console.warn('Unknown action:', request.action);
            sendResponse({ success: false, error: 'Unknown action' });
    }
});

// Bug reporting is handled securely through Cloudflare Worker
// No API keys stored in the extension code

// Handle Torn API calls from content scripts (avoids CORS issues)
async function handleTornApiCall(request) {
    const { apiKey, selections = [], userId, endpoint: requestEndpoint } = request;
    if (!apiKey) return { success: false, error: 'No API key provided' };
    const endpoint = requestEndpoint || (userId ? `user/${userId}` : 'user');
    return makeActualApiCall(apiKey, selections, endpoint, {
        module: request.module || (selections.includes('xanaxDayStart') || selections.includes('cityItemsBoughtDayStart') ? 'Todo List' : 'Background API'),
        priority: request.priority,
        trigger: request.trigger || 'fetchTornApi',
        reason: request.reason || `Selections: ${selections.join(', ')}`
    });
}

async function handleAttackOnlineStatus(request) {
    const apiKey = String(request.apiKey || '').trim();
    const userId = String(request.userId || '').trim();
    if (!apiKey) return { success: false, error: 'No API key provided' };
    if (!/^\d+$/.test(userId)) return { success: false, error: 'Invalid target user ID' };

    try {
        const url = `https://api.torn.com/v2/user/${userId}/profile?key=${encodeURIComponent(apiKey)}&comment=SidekickAttackStatus`;
        const response = await tornRequestManager.fetch(url, {
            method: 'GET', headers: { 'User-Agent': 'Sidekick Chrome Extension' }
        }, { module: request.module || 'Attack Online Status', priority: 'high', trigger: 'attack-status-check', cacheTtl: 60000 });
        const data = await response.json();
        if (!response.ok || data.error) {
            return { success: false, error: data.error?.error || data.error?.message || `Torn API request failed (${response.status})` };
        }
        const status = data.profile?.last_action?.status;
        if (!status) return { success: false, error: 'Torn API profile did not include last_action.status' };
        return { success: true, status, name: data.profile?.name || '', cached: false };
    } catch (error) {
        return { success: false, error: error.message };
    }
}


// Actual API call implementation (extracted from handleTornApiCall)
async function makeActualApiCall(apiKey, selections, endpoint, requestMeta = {}) {
    const managedTornFetch = (url, options = {}) => tornRequestManager.fetch(url, options, {
        module: requestMeta.module || 'Background API',
        priority: requestMeta.priority,
        trigger: requestMeta.trigger || 'fetchTornApi',
        reason: requestMeta.reason || `Endpoint: ${endpoint}`
    });

    // Helper: throw an Error that carries Torn's numeric API error code.
    function throwTornError(msg, code) {
        const err = new Error(msg);
        err.apiErrorCode = code ?? null;
        throw err;
    }

    // API v2 personalstats can return the requested stat in either the legacy
    // flat form or a nested form. This request is filtered to one stat, so a
    // single non-metadata numeric leaf is also safe to use as a fallback.
    function extractPersonalStatValue(payload, statName) {
        const normalizedStatName = statName.replace(/[^a-z0-9]/gi, '').toLowerCase();
        const numericLeaves = [];

        const visit = (value, key = '') => {
            if (typeof value === 'number' && Number.isFinite(value)) {
                const normalizedKey = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
                if (normalizedKey === normalizedStatName) {
                    numericLeaves.unshift({ exact: true, value });
                } else if (!/(timestamp|time|id|code|count|offset|limit)/i.test(key)) {
                    numericLeaves.push({ exact: false, value });
                }
                return;
            }

            if (!value || typeof value !== 'object') return;

            if (
                typeof value.value === 'number' &&
                [value.stat, value.name, value.key]
                    .some(candidate =>
                        typeof candidate === 'string' &&
                        candidate.replace(/[^a-z0-9]/gi, '').toLowerCase() === normalizedStatName
                    )
            ) {
                numericLeaves.unshift({ exact: true, value: value.value });
            }

            Object.entries(value).forEach(([childKey, childValue]) => visit(childValue, childKey));
        };

        visit(payload);
        const exact = numericLeaves.find(entry => entry.exact);
        if (exact) return exact.value;

        const fallbackValues = numericLeaves
            .filter(entry => !entry.exact)
            .map(entry => entry.value);
        return fallbackValues.length === 1 ? fallbackValues[0] : null;
    }

    try {
        // Prepare results object
        const results = {
            success: true,
            personalstats: null,
            logs: null,
            bars: null,
            cooldowns: null,
            refills: null,
            xanaxDayStart: null,
            cityItemsBoughtDayStart: null,
            // UTC-epoch seconds the snapshots were computed at (today's UTC
            // midnight - 1). Consumers reject snapshots whose boundary isn't
            // the current day's, so a response fetched at 23:59:5x can never be
            // stamped as today's baseline after midnight rolls over.
            xanaxDayStartBoundary: null,
            cityItemsBoughtDayStartBoundary: null,
            items: null,
            profile: null,
            company: null,
            money: null
        };

        // Fetch personal stats if requested
        if (selections.includes('personalstats')) {
            console.log('📊 Background: Fetching personal stats...');
            try {
                const statsResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?selections=personalstats&key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!statsResponse.ok) {
                    throwTornError(`Personal stats fetch failed: ${statsResponse.status}`);
                }

                const statsData = await statsResponse.json();

                if (statsData.error) {
                    throwTornError(
                        `API Error: ${statsData.error.error} (${statsData.error.code})`,
                        statsData.error.code
                    );
                }

                results.personalstats = statsData.personalstats;
                console.log('✅ Background: Personal stats retrieved successfully');

            } catch (error) {
                console.error('❌ Background: Personal stats fetch failed:', error);
                throw error;
            }
        }

        // Fetch the lifetime Xanax total immediately before today's 00:00 UTC
        // boundary via the v2 HISTORICAL personalstats endpoint. The old v1
        // request (user?selections=personalstats&stat=xantaken&timestamp=...)
        // never returned historical data: in v1 `timestamp` is only a
        // cache-buster and per-stat filtering is a v2 feature, so the snapshot
        // was unusable and the todo list fell back to "smart recovery", which
        // credited yesterday's Xanax to today's counter (phantom 1-3 counts
        // right after the UTC reset). v2 genuinely snapshots personalstats at
        // a past timestamp - same mechanism cityItemsBoughtDayStart uses.
        if (selections.includes('xanaxDayStart')) {
            console.log('💊 Background: Fetching UTC day-start Xanax count...');
            try {
                const todayUtcStart = new Date();
                todayUtcStart.setUTCHours(0, 0, 0, 0);
                const beforeTodayUtc = Math.floor(todayUtcStart.getTime() / 1000) - 1;

                const baselineResponse = await managedTornFetch(
                    `https://api.torn.com/v2/user/personalstats?stat=xantaken&timestamp=${beforeTodayUtc}&key=${apiKey}`,
                    {
                        method: 'GET',
                        headers: {
                            'User-Agent': 'Sidekick Chrome Extension Background'
                        }
                    }
                );

                if (!baselineResponse.ok) {
                    console.warn('⚠️ Background: UTC day-start Xanax fetch failed:', baselineResponse.status);
                } else {
                    const baselineData = await baselineResponse.json();
                    const dayStartValue = extractPersonalStatValue(baselineData, 'xantaken');

                    if (baselineData.error) {
                        console.warn('⚠️ Background: UTC day-start Xanax API error:', baselineData.error);
                    } else if (typeof dayStartValue === 'number') {
                        results.xanaxDayStart = dayStartValue;
                        results.xanaxDayStartBoundary = beforeTodayUtc;
                        console.log('✅ Background: UTC day-start Xanax count retrieved');
                    }
                }
            } catch (error) {
                console.warn('⚠️ Background: UTC day-start Xanax fetch failed (non-fatal):', error);
            }
        }

        // cityitemsbought is the cumulative NPC city-shop purchase count.
        // API v2 supports a historical personalstats snapshot at the UTC day
        // boundary, so purchases made before Sidekick opens are still counted.
        if (selections.includes('cityItemsBoughtDayStart')) {
            console.log('🛒 Background: Fetching UTC day-start city item count...');
            try {
                const todayUtcStart = new Date();
                todayUtcStart.setUTCHours(0, 0, 0, 0);
                const beforeTodayUtc = Math.floor(todayUtcStart.getTime() / 1000) - 1;
                const baselineResponse = await managedTornFetch(
                    `https://api.torn.com/v2/user/personalstats?stat=cityitemsbought&timestamp=${beforeTodayUtc}&key=${apiKey}`,
                    {
                        method: 'GET',
                        headers: {
                            'User-Agent': 'Sidekick Chrome Extension Background'
                        }
                    }
                );

                if (!baselineResponse.ok) {
                    console.warn('⚠️ Background: UTC day-start city item fetch failed:', baselineResponse.status);
                } else {
                    const baselineData = await baselineResponse.json();
                    const dayStartValue = extractPersonalStatValue(baselineData, 'cityitemsbought');

                    if (baselineData.error) {
                        console.warn('⚠️ Background: UTC day-start city item API error:', baselineData.error);
                    } else if (typeof dayStartValue === 'number') {
                        results.cityItemsBoughtDayStart = dayStartValue;
                        results.cityItemsBoughtDayStartBoundary = beforeTodayUtc;
                        console.log('✅ Background: UTC day-start city item count retrieved');
                    }
                }
            } catch (error) {
                console.warn('⚠️ Background: UTC day-start city item fetch failed (non-fatal):', error);
            }
        }

        // Fetch cooldowns if requested
        if (selections.includes('cooldowns')) {
            console.log('⏰ Background: Fetching cooldowns...');
            try {
                const cooldownResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?selections=cooldowns&key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!cooldownResponse.ok) {
                    console.warn('⚠️ Background: Cooldown fetch failed:', cooldownResponse.status);
                    // Don't throw here, cooldowns are optional
                } else {
                    const cooldownData = await cooldownResponse.json();

                    if (cooldownData.error) {
                        console.warn('⚠️ Background: Cooldown API error:', cooldownData.error);
                        // Don't throw here, cooldowns are optional
                    } else {
                        results.cooldowns = cooldownData.cooldowns;
                        console.log('✅ Background: Cooldowns retrieved successfully');
                    }
                }

            } catch (error) {
                console.warn('⚠️ Background: Cooldown fetch failed (non-fatal):', error);
                // Continue without cooldowns
            }
        }

        // Fetch bank investment data if requested
        if (selections.includes('money')) {
            console.log('💰 Background: Fetching money data (includes bank investment)...');
            try {
                const moneyResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?selections=money&key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!moneyResponse.ok) {
                    console.warn('⚠️ Background: Money fetch failed:', moneyResponse.status);
                    // Don't throw here, money is optional
                } else {
                    const moneyData = await moneyResponse.json();

                    if (moneyData.error) {
                        console.warn('⚠️ Background: Money API error:', moneyData.error);
                        // Don't throw here, money is optional
                    } else {
                        results.money = moneyData;
                        console.log('✅ Background: Money data retrieved successfully:', moneyData);
                    }
                }

            } catch (error) {
                console.warn('⚠️ Background: Money fetch failed (non-fatal):', error);
                // Continue without money data
            }
        }

        // Fetch bars if requested
        if (selections.includes('bars')) {
            console.log('📊 Background: Fetching bars...');
            try {
                const barsResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?selections=bars&key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!barsResponse.ok) {
                    console.warn('⚠️ Background: Bars fetch failed:', barsResponse.status);
                    // Don't throw here, bars are optional
                } else {
                    const barsData = await barsResponse.json();

                    if (barsData.error) {
                        console.warn('⚠️ Background: Bars API error:', barsData.error);
                        // Don't throw here, bars are optional
                    } else {
                        results.bars = barsData.bars;
                        console.log('✅ Background: Bars retrieved successfully');
                    }
                }

            } catch (error) {
                console.warn('⚠️ Background: Bars fetch failed (non-fatal):', error);
                // Continue without bars
            }
        }

        // Fetch logs if requested
        if (selections.includes('logs')) {
            console.log('📋 Background: Fetching logs...');
            try {
                const logResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?selections=log&key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!logResponse.ok) {
                    console.warn('⚠️ Background: Log fetch failed:', logResponse.status);
                    // Don't throw here, logs are optional
                } else {
                    const logData = await logResponse.json();

                    if (logData.error) {
                        console.warn('⚠️ Background: Log API error:', logData.error);
                        // Don't throw here, logs are optional
                    } else {
                        results.logs = logData.log;
                        console.log('✅ Background: Logs retrieved successfully');
                    }
                }

            } catch (error) {
                console.warn('⚠️ Background: Log fetch failed (non-fatal):', error);
                // Continue without logs
            }
        }

        // 🆕 Fetch refills if requested (MOST IMPORTANT for daily task detection!)
        if (selections.includes('refills')) {
            console.log('💊 Background: Fetching refills...');
            try {
                const refillsResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?selections=refills&key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!refillsResponse.ok) {
                    console.warn('⚠️ Background: Refills fetch failed:', refillsResponse.status);
                    // Don't throw here, refills are optional
                } else {
                    const refillsData = await refillsResponse.json();

                    if (refillsData.error) {
                        console.warn('⚠️ Background: Refills API error:', refillsData.error);
                        // Don't throw here, refills are optional
                    } else {
                        results.refills = refillsData.refills;
                        console.log('✅ Background: Refills retrieved successfully:', refillsData.refills);
                    }
                }

            } catch (error) {
                console.warn('⚠️ Background: Refills fetch failed (non-fatal):', error);
                // Continue without refills
            }
        }

        // Fetch items from torn endpoint if requested
        if (selections.includes('items')) {
            console.log('📦 Background: Fetching items from torn endpoint...');
            try {
                const itemsResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?selections=items&key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!itemsResponse.ok) {
                    console.warn('⚠️ Background: Items fetch failed:', itemsResponse.status);
                } else {
                    const itemsData = await itemsResponse.json();

                    if (itemsData.error) {
                        console.warn('⚠️ Background: Items API error:', itemsData.error);
                    } else {
                        results.items = itemsData.items;
                        console.log('✅ Background: Items retrieved successfully');
                    }
                }

            } catch (error) {
                console.warn('⚠️ Background: Items fetch failed (non-fatal):', error);
            }
        }

        // Fetch profile if requested (for mug calculator)
        if (selections.includes('profile')) {
            console.log('👤 Background: Fetching profile...');
            try {
                const profileResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?selections=profile&key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!profileResponse.ok) {
                    throw new Error(`Profile fetch failed: ${profileResponse.status}`);
                }

                const profileData = await profileResponse.json();

                if (profileData.error) {
                    throwTornError(
                        `API Error: ${profileData.error.error} (${profileData.error.code})`,
                        profileData.error.code
                    );
                }

                // Store the complete profile data
                results.profile = profileData;
                console.log('✅ Background: Profile retrieved successfully');

            } catch (error) {
                console.error('❌ Background: Profile fetch failed:', error);
                throw error;
            }
        }

        // Fetch company data if endpoint is company/* (for mug calculator clothing store check)
        if (endpoint.startsWith('company/')) {
            console.log('🏢 Background: Fetching company data...');
            try {
                const companyResponse = await managedTornFetch(`https://api.torn.com/${endpoint}?key=${apiKey}`, {
                    method: 'GET',
                    headers: {
                        'User-Agent': 'Sidekick Chrome Extension Background'
                    }
                });

                if (!companyResponse.ok) {
                    throw new Error(`Company fetch failed: ${companyResponse.status}`);
                }

                const companyData = await companyResponse.json();

                if (companyData.error) {
                    throwTornError(
                        `API Error: ${companyData.error.error} (${companyData.error.code})`,
                        companyData.error.code
                    );
                }

                // Store company data
                results.company = companyData;
                console.log('✅ Background: Company data retrieved successfully');

            } catch (error) {
                console.error('❌ Background: Company fetch failed:', error);
                throw error;
            }
        }

        // ── Generic endpoint fallback ────────────────────────────────────────────
        // For endpoints like market/{id}, faction/, torn/ that don't match any
        // selection above. Returns raw data in results.raw.
        const knownEndpointPrefixes = ['company/', 'user'];
        const noSelectionHandled = !selections?.length && !knownEndpointPrefixes.some(p => endpoint.startsWith(p));
        const genericEndpoint = !endpoint.startsWith('user') &&
            !endpoint.startsWith('company/') &&
            !(selections?.includes('personalstats') || selections?.includes('bars') ||
                selections?.includes('cooldowns') || selections?.includes('refills') ||
                selections?.includes('xanaxDayStart') ||
                selections?.includes('cityItemsBoughtDayStart') ||
                selections?.includes('items') || selections?.includes('profile') ||
                selections?.includes('money') || selections?.includes('logs'));

        if (genericEndpoint) {
            console.log("Generic endpoint:", endpoint
            );
            try {
                const genSel = selections?.length ? `&selections=${selections.join(',')}` : '';
                const genResponse = await managedTornFetch(
                    `https://api.torn.com/${endpoint}?key=${apiKey}${genSel}`,
                    { method: 'GET', headers: { 'User-Agent': 'Sidekick Chrome Extension Background' } }
                );

                if (!genResponse.ok) {
                    throwTornError(`Generic endpoint fetch failed: ${genResponse.status}`);
                }

                const genData = await genResponse.json();

                if (genData.error) {
                    throwTornError(
                        `API Error: ${genData.error.error} (${genData.error.code})`,
                        genData.error.code
                    );
                }

                results.raw = genData;
                // Also spread all top-level keys for convenience
                Object.assign(results, genData);
                console.log(`✅ Background: Generic endpoint ${endpoint} retrieved successfully`);

            } catch (error) {
                console.error('❌ Background: Generic endpoint fetch failed:', error);
                throw error;
            }
        }

        console.log('🎯 Background: API call completed successfully');
        return results;

    } catch (error) {
        console.error('❌ Background: Torn API call failed:', error);
        return {
            success: false,
            error: error.message,
            apiErrorCode: error.apiErrorCode ?? null,
        };
    }
}

// Handle bug reports via secure Cloudflare Worker (no API keys in extension)
async function handleBugReport(bugData) {
    try {
        console.log('🐛 Sending bug report via secure worker:', bugData);

        // Prepare payload for Cloudflare Worker
        const payload = {
            title: bugData.title || 'Bug Report',
            description: bugData.description || 'No description provided',
            priority: bugData.priority || 'Medium',
            screenshot: bugData.screenshot || null,
            metadata: bugData.metadata || {
                timestamp: new Date().toISOString(),
                extensionVersion: chrome.runtime.getManifest().version
            }
        };

        console.log('📦 Sending payload to worker:', JSON.stringify(payload, null, 2));

        // Send to Cloudflare Worker (handles Notion API securely)
        const response = await fetch('https://notion-bug-proxy.akaffebtd.workers.dev/', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
        });

        console.log('📡 Worker response status:', response.status);

        if (!response.ok) {
            const errorText = await response.text();
            console.error('❌ Bug report failed:', errorText);

            // Try to parse error details if JSON
            let errorDetails = errorText;
            try {
                const errorJson = JSON.parse(errorText);
                errorDetails = JSON.stringify(errorJson, null, 2);
                console.error('❌ Detailed error:', errorJson);
            } catch (e) {
                // Not JSON, use raw text
            }

            return {
                success: false,
                error: `Worker error: ${response.status}`,
                message: `Failed to submit bug report (${response.status}):\n\n${errorDetails}\n\nPlease check that your Cloudflare Worker has the correct Notion API credentials configured.`
            };
        }

        const result = await response.json();
        console.log('✅ Bug report sent successfully:', result);

        return {
            success: true,
            data: {
                pageId: result.id,
                url: result.url
            }
        };

    } catch (error) {
        console.error('❌ Failed to send bug report to Notion:', error);
        console.error('❌ Error stack:', error.stack);
        console.error('❌ Error name:', error.name);
        console.error('❌ Error message:', error.message);

        // Check if it's a network error
        if (error.name === 'TypeError' && error.message.includes('fetch')) {
            return {
                success: false,
                error: 'Network error: Unable to connect to Notion API. Please check your internet connection and extension permissions.'
            };
        }

        return {
            success: false,
            error: error.message
        };
    }
}

// ========================================
// CRIME NOTIFIER - Badge & Notification Handler
// ========================================

// Handle Crime Notifier alerts - creates browser notification and updates badge
async function handleCrimeNotifierAlert(alertData) {
    try {
        const { title, message, type, timestamp, moduleId = 'crime-notifier' } = alertData;

        console.log('🚨 Crime Notifier Alert:', { title, message, type, moduleId });

        // Check if Windows notifications are enabled by the user
        const notifPrefs = await chrome.storage.local.get('sidekick_notification_prefs');
        const windowsNotifEnabled = notifPrefs?.sidekick_notification_prefs?.windowsNotifications || false;

        // 1. Create OS-level notification only if opted in
        if (windowsNotifEnabled) {
            await chrome.notifications.create({
                type: 'basic',
                iconUrl: 'assets/icons/swissknife-48.png',
                title: title || '🚨 Sidekick',
                message: message || 'Alert from Sidekick',
                priority: 2,
                requireInteraction: false
            });
        }

        // 3. Store notification in NotificationCenter storage FIRST so the
        // badge count reflects the new notification immediately.
        await storeNotification({
            id: `${moduleId}_${timestamp}`,
            moduleId: moduleId,
            type: type || 'warning',
            title: title,
            message: message,
            timestamp: timestamp,
            read: false
        });

        // 2. Update badge from total unread notification count (after storage)
        await updateBadge();

        console.log('✅ Crime Notifier alert handled successfully');
        return { success: true };

    } catch (error) {
        console.error('❌ Failed to handle Crime Notifier alert:', error);
        return { success: false, error: error.message };
    }
}

// Badge management functions
// The badge reflects the total unread count across ALL modules whose
// notifications land in sidekick_notifications (crime notifier, auction
// tracker, debt tracker, mission tracker, stock advisor, etc.), so every
// notification that shows in the notification window is counted.
async function updateBadge() {
    try {
        const result = await chrome.storage.local.get('sidekick_notifications');
        const notifications = result.sidekick_notifications || [];
        const unreadCount = notifications.filter(n => !n.read).length;

        if (unreadCount > 0) {
            await chrome.action.setBadgeText({ text: String(unreadCount) });
            await chrome.action.setBadgeBackgroundColor({ color: '#FF6B6B' });
        } else {
            await chrome.action.setBadgeText({ text: '' });
        }

        console.log(`📛 Badge updated: ${unreadCount} unread`);
    } catch (error) {
        console.error('❌ Failed to update badge:', error);
    }
}

async function clearBadge() {
    try {
        await chrome.storage.local.set({ sidekick_notifications: [] });
        await chrome.action.setBadgeText({ text: '' });
        console.log('📛 Badge cleared');
    } catch (error) {
        console.error('❌ Failed to clear badge:', error);
    }
}

// Store notification in the existing notification center system
async function storeNotification(notification) {
    try {
        const result = await chrome.storage.local.get('sidekick_notifications');
        const notifications = result.sidekick_notifications || [];

        // Add new notification at the start (most recent first)
        notifications.unshift(notification);

        // Keep only last 50 notifications
        const trimmed = notifications.slice(0, 50);

        await chrome.storage.local.set({ sidekick_notifications: trimmed });
        console.log('💾 Notification stored in NotificationCenter');
    } catch (error) {
        console.error('❌ Failed to store notification:', error);
    }
}

// Handle storage changes for debugging and badge updates
chrome.storage.onChanged.addListener((changes, areaName) => {
    console.log('💾 Storage changed in', areaName, ':', changes);

    // Whenever the notification store changes (any module emits via
    // NotificationCenter), recount unread and refresh the action badge.
    if (areaName === 'local' && changes.sidekick_notifications) {
        updateBadge();
    }
});

// Handle tab updates to potentially refresh extension state
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && tab.url && tab.url.includes('torn.com')) {
        console.log('🔄 Torn.com tab updated:', tab.url);

        // Send message to content script that page is ready
        chrome.tabs.sendMessage(tabId, {
            action: 'pageReady',
            url: tab.url
        }).catch(() => {
            // Ignore errors if content script not ready yet
        });
    }
});

// Keep service worker alive
let keepAlive;

function startKeepAlive() {
    if (keepAlive) return;

    keepAlive = setInterval(() => {
        chrome.storage.local.get('sidekick_keepalive', () => {
            if (chrome.runtime.lastError) {
                console.log('Service worker keep-alive failed:', chrome.runtime.lastError);
            }
        });
    }, 20000); // Check every 20 seconds
}

function stopKeepAlive() {
    if (keepAlive) {
        clearInterval(keepAlive);
        keepAlive = null;
    }
}

// Start keep-alive when service worker activates
startKeepAlive();

// Clean up when service worker is about to be terminated
self.addEventListener('beforeunload', () => {
    stopKeepAlive();
});

console.log('✅ Sidekick Background Service Worker loaded - v1.0.0');
