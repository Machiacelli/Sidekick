/**
 * Book Summary Module
 * "Stat Summary" overlay: shows per-session battle-stat gains for a book over
 * its exact active window [usedAt, finishedAt]. All data comes from the Torn
 * API (user/log book + gym entries, historical personalstats) and is fetched
 * strictly on demand (button press / Refresh) to minimize API throttling.
 * Requires a full-access API key because /user/log is full-access only.
 *
 * Version: 1.0.0
 */

(function () {
    'use strict';

    if (!window.SidekickModules) {
        window.SidekickModules = {};
    }

    const CACHE_KEY = 'book-summary-cache';
    const OVERLAY_ID = 'sk-book-summary-overlay';
    const BOOK_LOG_IDS = [2050, 2051, 2052, 2053, 2054, 2055, 2056, 2057, 2058, 2059];
    const GYM_LOG_IDS = [5300, 5301, 5302, 5303];
    const STAT_NAMES = ['strength', 'defense', 'speed', 'dexterity', 'totalstats'];
    const MAX_LOG_PAGES = 10;

    // Log type id -> stat it boosts on book completion
    const FINISH_BOOST_STAT = { 2052: 'strength', 2053: 'speed', 2054: 'defense', 2055: 'dexterity' };
    // Gym train log type id -> stat trained
    const GYM_TRAIN_STAT = { 5300: 'strength', 5301: 'defense', 5302: 'speed', 5303: 'dexterity' };

    const STAT_LABEL = {
        strength: 'Strength',
        speed: 'Speed',
        defense: 'Defense',
        dexterity: 'Dexterity',
        totalstats: 'Total',
    };

    const BookSummaryModule = {
        isInitialized: false,
        overlay: null,
        currentBookKey: null,
        _loading: false,

        async init() {
            if (this.isInitialized) return;
            this.isInitialized = true;
            console.log('📊 Book Summary module loaded');
        },

        // ── API plumbing (reuses the Book Planner's key lookup + proxy fetch) ──

        async getApiKey() {
            const planner = window.SidekickModules?.BookPlanner;
            if (planner?.getApiKey) {
                const key = await planner.getApiKey();
                if (key) return key;
            }
            try {
                const r = await chrome.storage.local.get('sidekick_api_key');
                if (r?.sidekick_api_key) return r.sidekick_api_key;
            } catch (e) { /* ignore */ }
            return '';
        },

        async fetchApi(url, authHeader) {
            const planner = window.SidekickModules?.BookPlanner;
            if (planner?.fetchData) {
                return planner.fetchData(url, { Authorization: authHeader });
            }
            const res = await chrome.runtime.sendMessage({
                action: 'proxyFetch', module: 'Book Summary',
                url,
                headers: { Accept: 'application/json', Authorization: authHeader }
            });
            if (res?.success) return res.data;
            throw new Error(res?.error || 'Background fetch failed');
        },

        // Paginated /user/log fetch. Throws err.code='access' when the key is not full access.
        async fetchLogs(authHeader, logIds, { from, to } = {}) {
            const base = `https://api.torn.com/v2/user/log?log=${logIds.join(',')}&limit=100&comment=SidekickBookSummary`
                + (from ? `&from=${from}` : '') + (to ? `&to=${to}` : '');
            const all = [];
            let pages = 0;
            let partial = false;
            let url = base;
            while (pages < MAX_LOG_PAGES) {
                const data = await this.fetchApi(url, authHeader);
                if (data?.error) {
                    const msg = String(data.error.error || data.error.message || JSON.stringify(data.error));
                    const err = new Error(msg);
                    if (/access|full|key/i.test(msg)) err.code = 'access';
                    throw err;
                }
                const entries = data.log || [];
                all.push(...entries);
                pages++;
                const nanostamp = data._metadata?.nanostamp;
                if (!entries.length || !nanostamp || nanostamp === '0') break;
                if (pages >= MAX_LOG_PAGES) { partial = true; break; }
                url = `${base}&nanostamp=${nanostamp}`;
            }
            return { entries: all, partial };
        },

        // Historical battle stats at a point in time (nearest recorded date per stat)
        async fetchStatsAt(authHeader, ts) {
            const url = `https://api.torn.com/v2/user/personalstats?stat=${STAT_NAMES.join(',')}&timestamp=${ts}&comment=SidekickBookSummary`;
            const data = await this.fetchApi(url, authHeader);
            if (data?.error) {
                const msg = String(data.error.error || data.error.message || JSON.stringify(data.error));
                const err = new Error(msg);
                if (/access|full|key/i.test(msg)) err.code = 'access';
                throw err;
            }
            const map = {};
            (data.personalstats || []).forEach(s => {
                map[s.name] = { value: Number(s.value), timestamp: s.timestamp };
            });
            return map;
        },

        diffStats(startMap, endMap) {
            const out = {};
            for (const name of STAT_NAMES) {
                const s = startMap[name];
                const e = endMap[name];
                if (!s || !e) { out[name] = null; continue; }
                out[name] = {
                    start: s.value,
                    end: e.value,
                    delta: e.value - s.value,
                    startTs: s.timestamp,
                    endTs: e.timestamp,
                };
            }
            return out;
        },

        // Sum of gym training gains inside [fromTs, toTs]
        async fetchGymGains(authHeader, fromTs, toTs) {
            const { entries, partial } = await this.fetchLogs(authHeader, GYM_LOG_IDS, { from: fromTs, to: toTs });
            const gym = { strength: 0, defense: 0, speed: 0, dexterity: 0, happy: 0, energy: 0, trains: 0, entries: entries.length, partial };
            for (const e of entries) {
                const d = e.data || {};
                const stat = GYM_TRAIN_STAT[e.details?.id];
                if (stat && d[`${stat}_increased`] !== undefined) gym[stat] += Number(d[`${stat}_increased`]) || 0;
                gym.happy += Number(d.happy_used) || 0;
                gym.energy += Number(d.energy_used) || 0;
                gym.trains += Number(d.trains) || 0;
            }
            return gym;
        },

        // Pair "Item use book" (2050) entries with their finish (2051) and completion boost (2052-55)
        buildSessions(logEntries, bookKey) {
            const itemMap = window.SidekickModules?.BookPlanner?.getItemIdMap?.() || {};
            const uses = logEntries.filter(l => l.details?.id === 2050 && itemMap[l.data?.item] === bookKey);
            const finishes = logEntries.filter(l => l.details?.id === 2051);
            const boosts = logEntries.filter(l => FINISH_BOOST_STAT[l.details?.id]);

            return uses.map(u => {
                const finish = finishes
                    .filter(f => f.data?.item === u.data?.item && f.timestamp >= u.timestamp)
                    .sort((a, b) => a.timestamp - b.timestamp)[0] || null;
                let boost = null;
                if (finish) {
                    const b = boosts.find(x => x.data?.item === u.data?.item && x.timestamp === finish.timestamp);
                    if (b) {
                        const stat = FINISH_BOOST_STAT[b.details.id];
                        boost = { stat, amount: Number(b.data?.[`${stat}_increased`]) || 0 };
                    }
                }
                return {
                    itemId: u.data?.item ?? null,
                    start: u.timestamp,
                    finish: finish ? finish.timestamp : null,
                    boost,
                };
            }).sort((a, b) => b.start - a.start);
        },

        // ── Cache ──

        async getCache() {
            try {
                return await window.SidekickModules.Core.ChromeStorage.get(CACHE_KEY);
            } catch (e) {
                return null;
            }
        },

        async setCache(value) {
            try {
                await window.SidekickModules.Core.ChromeStorage.set(CACHE_KEY, value);
            } catch (e) { /* ignore */ }
        },

        // ── Load pipeline (runs ONLY on button press / refresh) ──

        async load(bookKey, force = false) {
            const cached = await this.getCache();
            if (!force && cached && cached.bookKey === bookKey && Array.isArray(cached.sessions)) {
                return { ...cached, fromCache: true };
            }

            const apiKey = await this.getApiKey();
            if (!apiKey) return { error: 'no-api-key' };
            const authHeader = `ApiKey ${apiKey}`;

            const bookLogs = await this.fetchLogs(authHeader, BOOK_LOG_IDS);
            const sessions = this.buildSessions(bookLogs.entries, bookKey);
            if (!sessions.length) {
                const empty = { bookKey, fetchedAt: Date.now(), sessions: [], empty: true };
                await this.setCache(empty);
                return empty;
            }

            const durationDays = window.SidekickModules?.BookPlanner?.getBookData?.()[bookKey]?.durationDays || 31;
            const now = Math.floor(Date.now() / 1000);

            for (const s of sessions) {
                s.endTs = s.finish ?? Math.min(now, s.start + durationDays * 86400);
                s.active = !s.finish;
                s.dayOf = Math.min(durationDays, Math.floor((s.endTs - s.start) / 86400) + 1);
                const atStart = await this.fetchStatsAt(authHeader, s.start);
                const atEnd = await this.fetchStatsAt(authHeader, s.endTs);
                s.gains = this.diffStats(atStart, atEnd);
                s.gym = await this.fetchGymGains(authHeader, s.start, s.endTs);
            }

            const result = { bookKey, fetchedAt: Date.now(), sessions };
            await this.setCache(result);
            return result;
        },

        // ── Overlay UI ──

        open(bookKey) {
            if (!bookKey) return;
            if (!this.isInitialized) { this.isInitialized = true; }
            this.currentBookKey = bookKey;
            this.removeOverlay();

            const bookName = window.SidekickModules?.BookPlanner?.getBookData?.()[bookKey]?.name || bookKey;

            const overlay = document.createElement('div');
            overlay.id = OVERLAY_ID;
            overlay.style.cssText = `
                position: fixed; inset: 0; z-index: 2147483647;
                display: flex; align-items: center; justify-content: center;
                background: rgba(0,0,0,0.75);
                font-family: 'Segoe UI', Arial, sans-serif;
            `;
            overlay.innerHTML = `
                <div style="width: 540px; max-width: 92vw; max-height: 85vh; display: flex; flex-direction: column; background: #1e1e1e; border: 1px solid #444; border-radius: 8px; color: #f0f0f0; box-shadow: 0 8px 32px rgba(0,0,0,0.6);">
                    <div style="padding: 12px 16px; border-bottom: 1px solid #333; display: flex; align-items: center; justify-content: space-between;">
                        <span style="font-weight: bold; font-size: 14px;">Stat Summary — ${this.escapeHtml(bookName)}</span>
                        <div style="display: flex; gap: 6px; align-items: center;">
                            <button class="skbs-refresh" type="button" style="background: none; border: 1px solid #555; color: #f0f0f0; border-radius: 4px; padding: 2px 10px; font-size: 12px; cursor: pointer;">Refresh</button>
                            <button class="skbs-close" type="button" style="background: none; border: none; color: #f0f0f0; font-size: 18px; cursor: pointer; padding: 0 4px; line-height: 1;">×</button>
                        </div>
                    </div>
                    <div class="skbs-body" style="padding: 14px 16px; overflow-y: auto; font-size: 13px;"></div>
                </div>
            `;
            document.body.appendChild(overlay);
            this.overlay = overlay;

            overlay.querySelector('.skbs-close').addEventListener('click', () => this.removeOverlay());
            overlay.addEventListener('click', (e) => { if (e.target === overlay) this.removeOverlay(); });
            overlay.querySelector('.skbs-refresh').addEventListener('click', () => this.runLoad(true));

            this.runLoad(false);
        },

        removeOverlay() {
            if (this.overlay) {
                this.overlay.remove();
                this.overlay = null;
            }
        },

        async runLoad(force) {
            const body = this.overlay?.querySelector('.skbs-body');
            if (!body || this._loading) return;
            this._loading = true;
            body.innerHTML = `<div style="text-align: center; color: #888; padding: 24px;">Loading from Torn API…</div>`;
            try {
                const res = await this.load(this.currentBookKey, force);
                this.render(res);
            } catch (e) {
                this.render({ error: e.code === 'access' ? 'access' : 'generic', message: e.message });
            } finally {
                this._loading = false;
            }
        },

        render(res) {
            const body = this.overlay?.querySelector('.skbs-body');
            if (!body) return;

            if (res.error === 'access') {
                body.innerHTML = `<div style="text-align: center; color: #fbbf24; padding: 24px;">
                    <p style="font-weight: bold;">Full-access API key required</p>
                    <p style="color: #aaa; font-size: 12px;">The book summary reads your user log (<code>/user/log</code>), which is only available with a full-access Torn API key. Update the key in Sidekick settings.</p>
                </div>`;
                return;
            }
            if (res.error === 'no-api-key') {
                body.innerHTML = `<div style="text-align: center; color: #fbbf24; padding: 24px;">
                    <p style="font-weight: bold;">No API key configured</p>
                    <p style="color: #aaa; font-size: 12px;">Set your Torn API key in the Sidekick settings first.</p>
                </div>`;
                return;
            }
            if (res.error === 'generic') {
                body.innerHTML = `<div style="text-align: center; color: #f87171; padding: 24px;">
                    <p style="font-weight: bold;">API request failed</p>
                    <p style="color: #aaa; font-size: 12px;">${this.escapeHtml(res.message || 'Unknown error')}</p>
                </div>`;
                return;
            }
            if (res.empty || !res.sessions?.length) {
                body.innerHTML = `<div style="text-align: center; color: #888; padding: 24px;">
                    <p>No reading sessions found for this book in your log.</p>
                    <p style="font-size: 11px; margin-top: 8px;">Read the book in Torn, then press Refresh.</p>
                </div>`;
                return;
            }

            const multi = res.sessions.length > 1;
            const cards = res.sessions.map((s, i) => this.renderSession(s, i, multi)).join('');
            const stamp = res.fetchedAt
                ? `Fetched ${new Date(res.fetchedAt).toLocaleString()}${res.fromCache ? ' (cached)' : ''}`
                : '';
            body.innerHTML = `${cards}<div style="margin-top: 10px; font-size: 10px; color: #666; text-align: center;">${this.escapeHtml(stamp)} · data: /user/log + /user/personalstats</div>`;
        },

        renderSession(s, i, multi) {
            const startStr = new Date(s.start * 1000).toLocaleString();
            const endStr = new Date(s.endTs * 1000).toLocaleString();
            const status = s.active
                ? `<span style="color: #fbbf24; font-weight: bold;">Active — day ${s.dayOf}/31</span>`
                : `<span style="color: #4ade80; font-weight: bold;">Finished</span>`;
            const title = multi ? `Session ${i + 1}` : 'Reading window';

            const headCell = 'padding: 4px 6px; font-size: 10px; letter-spacing: 0.5px; color: #888; text-transform: uppercase; border-bottom: 1px solid #333;';
            const statRows = ['strength', 'defense', 'speed', 'dexterity'].map(n => this.renderStatRow(n, s.gains?.[n], false)).join('');
            const totalRow = this.renderStatRow('totalstats', s.gains?.totalstats, true);

            const boostRow = s.boost
                ? `<div style="display: flex; justify-content: space-between; padding: 6px; margin-top: 6px; background: rgba(76,175,80,0.08); border-radius: 4px;">
                     <span style="font-weight: 600;">Book completion boost (${this.escapeHtml(s.boost.stat)})</span>
                     <span style="color: #4CAF50; font-weight: bold;">+${Math.round(s.boost.amount).toLocaleString()}</span>
                   </div>`
                : '';

            let gymRow = '';
            const g = s.gym;
            if (g && g.entries > 0) {
                gymRow = `<div style="margin-top: 8px; font-size: 12px; color: #9ca3af; border-top: 1px solid #333; padding-top: 6px;">
                    ${g.trains.toLocaleString()} trains · ${Math.round(g.happy).toLocaleString()} happy used · ${Math.round(g.energy).toLocaleString()} energy${g.partial ? ' · partial log data' : ''}
                </div>`;
            } else if (g) {
                gymRow = `<div style="margin-top: 8px; font-size: 12px; color: #666; border-top: 1px solid #333; padding-top: 6px;">No gym training logged inside this window.</div>`;
            }

            return `
                <div style="background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 6px; padding: 10px 12px; margin-bottom: 12px;">
                    <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 2px;">
                        <span style="font-weight: bold;">${this.escapeHtml(title)}</span>
                        ${status}
                    </div>
                    <div style="font-size: 11px; color: #9ca3af; margin-bottom: 8px;">${this.escapeHtml(startStr)} → ${this.escapeHtml(endStr)}</div>
                    <div style="display: grid; grid-template-columns: 110px 1fr 110px; gap: 0 8px;">
                        <div style="${headCell}">Stat</div>
                        <div style="${headCell}">Before → After</div>
                        <div style="${headCell} text-align: right;">Gain</div>
                        ${statRows}
                        ${totalRow}
                    </div>
                    ${boostRow}
                    ${gymRow}
                </div>
            `;
        },

        renderStatRow(name, g, bold = false) {
            const label = STAT_LABEL[name] || name;
            const cell = `padding: 4px 6px; border-bottom: 1px solid rgba(255,255,255,0.05);`;
            const labelStyle = bold ? `${cell} font-weight: bold;` : cell;
            if (!g) {
                return `<div style="${labelStyle}">${label}</div>
                        <div style="${cell} color: #888;">no data</div>
                        <div style="${cell}"></div>`;
            }
            const sign = g.delta >= 0 ? '+' : '';
            const color = g.delta >= 0 ? '#4CAF50' : '#f44336';
            const gainStyle = bold ? `${cell} text-align: right; font-size: 14px; font-weight: bold; color: ${color};` : `${cell} text-align: right; font-weight: bold; color: ${color};`;
            const rangeStyle = bold ? `${cell} font-weight: bold; color: #ccc;` : `${cell} color: #ccc;`;
            return `<div style="${labelStyle}">${label}</div>
                    <div style="${rangeStyle}">${Math.round(g.start).toLocaleString()} → ${Math.round(g.end).toLocaleString()}</div>
                    <div style="${gainStyle}">${sign}${Math.round(g.delta).toLocaleString()}</div>`;
        },

        escapeHtml(value) {
            const amp = '&' + 'amp;';
            const lt = '&' + 'lt;';
            const gt = '&' + 'gt;';
            const quot = '&' + 'quot;';
            const apos = '&' + '#039;';
            return String(value ?? '')
                .replaceAll('&', amp)
                .replaceAll('<', lt)
                .replaceAll('>', gt)
                .replaceAll('"', quot)
                .replaceAll("'", apos);
        },
    };

    window.SidekickModules.BookSummary = BookSummaryModule;
    console.log('📊 Book Summary module registered');
})();
