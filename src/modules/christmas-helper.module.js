const STORAGE_KEY = "sidekick_christmas_helper";

const DEFAULT_DATA = {
    isEnabled: false
};

const LS_KEY_PREFIX = 'sidekick_christmas_';

const CHRISTMAS_HELPER_MODULE = {
    isInitialized: false,
    data: structuredClone(DEFAULT_DATA),

    async init() {
        if (this.isInitialized) return;

        console.log("🎄 Initializing Christmas Helper...");

        try {
            await this.waitForCore();
            await this.load();

            this.syncToLocalStorage();

            this.isInitialized = true;

            console.log("✅ Christmas Helper initialized");
        } catch (error) {
            console.error("❌ Christmas Helper failed to initialize:", error);
        }
    },

    waitForCore() {
        return new Promise(resolve => {
            const check = () => {
                if (window.SidekickModules?.Core?.ChromeStorage) {
                    resolve();
                } else {
                    setTimeout(check, 100);
                }
            };

            check();
        });
    },

    async load() {
        const saved = await window.SidekickModules.Core.ChromeStorage.get(STORAGE_KEY);

        this.data = {
            ...structuredClone(DEFAULT_DATA),
            ...(saved || {})
        };
    },

    async save() {
        await window.SidekickModules.Core.ChromeStorage.set(
            STORAGE_KEY,
            this.data
        );
    },

    syncToLocalStorage() {
        try {
            // Sync main toggle
            localStorage.setItem(LS_KEY_PREFIX + 'enabled', this.data.isEnabled ? 'true' : 'false');
            
            // Sync extended map toggle
            localStorage.setItem(LS_KEY_PREFIX + 'extended', this.data.isEnabled ? 'true' : 'false');
            
            // Sync highlighting toggles
            localStorage.setItem(LS_KEY_PREFIX + 'highlight_items', this.data.isEnabled ? 'true' : 'false');
            localStorage.setItem(LS_KEY_PREFIX + 'highlight_chests', this.data.isEnabled ? 'true' : 'false');
            localStorage.setItem(LS_KEY_PREFIX + 'highlight_keys', this.data.isEnabled ? 'true' : 'false');
            localStorage.setItem(LS_KEY_PREFIX + 'highlight_npcs', this.data.isEnabled ? 'true' : 'false');
            
            // Sync game helpers
            localStorage.setItem(LS_KEY_PREFIX + 'game_hangman', this.data.isEnabled ? 'true' : 'false');
            localStorage.setItem(LS_KEY_PREFIX + 'game_wordfix', this.data.isEnabled ? 'true' : 'false');
            localStorage.setItem(LS_KEY_PREFIX + 'game_typocalypse', this.data.isEnabled ? 'true' : 'false');
            localStorage.setItem(LS_KEY_PREFIX + 'game_garland', this.data.isEnabled ? 'true' : 'false');
        } catch (e) { }
    },


    eventDataCache: null,
    eventDataCacheAt: 0,

    getEventYear() {
        const now = new Date();
        return now.getUTCMonth() >= 10 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    },

    extractChristmasItems(data, itemCatalog = {}) {
        const found = [];
        const toNumber = value => {
            if (typeof value === 'number' && Number.isFinite(value)) return value;
            if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value);
            return 0;
        };
        const walk = (value, depth = 0) => {
            if (!value || typeof value !== 'object' || depth > 5) return;
            if (Array.isArray(value)) {
                value.forEach(entry => walk(entry, depth + 1));
                return;
            }
            for (const [key, entry] of Object.entries(value)) {
                if (/^(item|items|item_id|itemid|prize|prizes|reward|rewards|items?_gained|items?_received|items?_reward|loot|loot_items)$/i.test(key)) {
                    const push = (idValue, quantityValue) => {
                        const id = toNumber(idValue);
                        if (id) found.push({ id: String(id), quantity: toNumber(quantityValue) || 1 });
                    };
                    if (Array.isArray(entry)) {
                        for (const item of entry) {
                            if (item && typeof item === 'object') {
                                push(item.id ?? item.item ?? item.item_id ?? item.type, item.qty ?? item.quantity ?? item.amount);
                            } else push(item, 1);
                        }
                    } else if (entry && typeof entry === 'object') {
                        if (entry.id ?? entry.item ?? entry.item_id ?? entry.type) {
                            push(entry.id ?? entry.item ?? entry.item_id ?? entry.type, entry.qty ?? entry.quantity ?? entry.amount);
                        } else {
                            for (const [id, quantity] of Object.entries(entry)) {
                                push(id, quantity?.quantity ?? quantity?.qty ?? quantity?.amount ?? quantity);
                            }
                        }
                    } else push(entry, value.quantity ?? value.qty ?? value.amount);
                } else if (entry && typeof entry === 'object') {
                    walk(entry, depth + 1);
                }
            }
        };
        walk(data);
        return found.filter(item => {
            const name = itemCatalog?.[item.id]?.name;
            return !name || !/prize coupon|christmas buck/i.test(name);
        });
    },

    async getEventData(apiKey, options = {}) {
        if (!apiKey) throw new Error('A Torn API key is required to retrieve Christmas Town logs.');
        const eventYear = this.getEventYear();
        const forceRefresh = options.forceRefresh === true;
        if (!forceRefresh && this.eventDataCache?.eventYear === eventYear && Date.now() - this.eventDataCacheAt < 5000) {
            return this.eventDataCache;
        }

        const core = window.SidekickModules?.Core;
        if (!core?.tornFetch) throw new Error('Sidekick Core API gateway is not available.');

        const requestJson = async (url, queryKey = false) => {
            const target = queryKey ? `${url}${url.includes('?') ? '&' : '?'}key=${encodeURIComponent(apiKey)}` : url;
            const response = await core.tornFetch(target, {
                timeout: 20000,
                headers: queryKey ? { Accept: 'application/json' } : { Accept: 'application/json', Authorization: `ApiKey ${apiKey}` }
            }, { module: 'Christmas Helper', priority: 'normal', trigger: 'christmas-town-log-check' });
            if (!response.ok) throw new Error(`Torn API request failed (${response.status || 'unknown status'}).`);
            const data = await response.json();
            if (data?.error) throw new Error(data.error.error || data.error.message || 'Torn API returned an error.');
            return data;
        };

        const categoryData = await requestJson('https://api.torn.com/v2/torn/logcategories?comment=SidekickChristmasGains');
        const rawCategories = categoryData?.logcategories || categoryData?.categories || categoryData?.log_categories;
        const categories = Array.isArray(rawCategories)
            ? rawCategories
            : Object.entries(rawCategories || {}).map(([id, value]) => typeof value === 'object' && value ? { ...value, id: value.id ?? id } : { id, title: value });
        const category = categories.find(entry => /christmas\s*town/i.test(String(entry?.title || entry?.name || entry?.description || '')));
        const categoryId = category?.id ?? category?.category_id;
        if (categoryId === null || categoryId === undefined || categoryId === '') {
            throw new Error('Torn did not return a Christmas Town log category. Check API log permissions.');
        }

        let itemCatalog = {};
        try {
            const catalogData = await requestJson('https://api.torn.com/torn/?selections=items&comment=SidekickChristmasGains', true);
            for (const [id, item] of Object.entries(catalogData?.items || {})) {
                if (item?.name) itemCatalog[String(id)] = { name: item.name, market_value: Number(item.market_value) || 0 };
            }
        } catch (error) {
            console.warn('[Christmas Helper] Item catalog unavailable; keeping item IDs from the log response.', error);
            try {
                const cached = JSON.parse(localStorage.getItem('tornItems') || '{}');
                for (const [id, item] of Object.entries(cached)) {
                    if (item?.name) itemCatalog[String(id)] = { name: item.name, market_value: Number(item.market_value) || 0 };
                }
            } catch (_) {}
        }

        const from = Math.floor(Date.UTC(eventYear, 11, 1, 0, 0, 0) / 1000);
        const baseUrl = `https://api.torn.com/v2/user/log?cat=${encodeURIComponent(categoryId)}&limit=100&from=${from}&comment=SidekickChristmasGains`;
        const logEntries = [];
        let url = baseUrl;
        let partial = false;
        let previousCursor = '';
        let pages = 0;
        for (let page = 0; page < 40; page++) {
            const pageData = await requestJson(url);
            pages++;
            const rawLogs = pageData?.log || pageData?.logs || [];
            const pageLogs = Array.isArray(rawLogs) ? rawLogs : Object.values(rawLogs);
            if (!pageLogs.length) break;
            logEntries.push(...pageLogs);
            if (pageLogs.length < 100) break;
            const cursorValue = pageData?._metadata?.nanostamp;
            if (cursorValue && String(cursorValue) !== '0') {
                const cursor = String(cursorValue);
                if (cursor === previousCursor) { partial = true; break; }
                previousCursor = cursor;
                url = `${baseUrl}&nanostamp=${encodeURIComponent(cursor)}`;
                continue;
            }
            const timestamps = pageLogs.map(entry => Number(entry?.timestamp) || 0).filter(Boolean);
            const oldest = timestamps.length ? Math.min(...timestamps) : 0;
            if (!oldest || oldest <= from) { partial = true; break; }
            url = `${baseUrl}&to=${oldest - 1}`;
        }
        if (logEntries.length >= 4000) partial = true;

        const totals = {};
        for (const entry of logEntries) {
            const payload = entry?.data && typeof entry.data === 'object' ? entry.data :
                (entry?.params && typeof entry.params === 'object' ? entry.params : entry);
            const receivedItems = this.extractChristmasItems(payload, itemCatalog);
            const items = receivedItems.length ? receivedItems : this.extractChristmasItems(entry, itemCatalog);
            for (const item of items) {
                totals[item.id] = (totals[item.id] || 0) + item.quantity;
            }
        }

        const result = { eventYear, from, entries: logEntries.length, totals, itemCatalog, partial, pages, logEntries };
        this.eventDataCache = result;
        this.eventDataCacheAt = Date.now();
        return result;
    },

    isEnabled() {
        return this.data.isEnabled;
    },

    async setEnabled(enabled) {
        this.data.isEnabled = !!enabled;
        await this.save();
        this.syncToLocalStorage();
    },

    getSettings() {
        return { ...this.data };
    },

    async updateSetting(key, value) {
        if (key in this.data) {
            this.data[key] = value;
            await this.save();
            return true;
        }
        return false;
    },
};

window.SidekickModules = window.SidekickModules || {};
window.SidekickModules.ChristmasHelper = CHRISTMAS_HELPER_MODULE;

CHRISTMAS_HELPER_MODULE.init();
