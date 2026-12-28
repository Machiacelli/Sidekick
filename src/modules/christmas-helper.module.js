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

        console.log("≡ƒÄä Initializing Christmas Helper...");

        try {
            await this.waitForCore();
            await this.load();

            this.syncToLocalStorage();

            this.isInitialized = true;

            console.log("Γ£à Christmas Helper initialized");
        } catch (error) {
            console.error("Γ¥î Christmas Helper failed to initialize:", error);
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
