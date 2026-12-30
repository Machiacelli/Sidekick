// Christmas Helper - Page World Injector
// Runs in MAIN world at document_start on christmas_town.php

(function () {
    'use strict';

    console.log('[Christmas Helper Inject] Script starting...');

    if (window.SIDEKICK_CHRISTMAS_INJECTED) {
        console.log('[Christmas Helper Inject] Already injected, returning');
        return;
    }
    window.SIDEKICK_CHRISTMAS_INJECTED = true;

    console.log('[Christmas Helper Inject] Setting up injection');

    const LS_KEY_PREFIX = 'sidekick_christmas_';

    async function getSettings() {
        // Poll for localStorage to be populated by the module
        let isModuleEnabled = null;
        let attempts = 0;
        const maxAttempts = 20; // ~2 seconds with 100ms delay

        while (attempts < maxAttempts) {
            try {
                if (typeof localStorage !== 'undefined') {
                    const enabled = localStorage.getItem(LS_KEY_PREFIX + 'enabled');

                    // If we found a value, use it
                    if (enabled !== null) {
                        isModuleEnabled = enabled === 'true';
                        break;
                    }

                    // If not set yet, wait and retry
                    attempts++;
                    await new Promise(r => setTimeout(r, 100));
                    continue;
                }
            } catch (e) {
                attempts++;
                await new Promise(r => setTimeout(r, 100));
            }
        }

        // Default to enabled if no setting found (new install or timing issue)
        if (isModuleEnabled === null) {
            console.log('[Christmas Helper Inject] No localStorage setting found, defaulting to enabled');
            isModuleEnabled = true;
        }

        if (!isModuleEnabled) {
            // Module is disabled - don't create any UI
            return { extendedMap: false, beers: false, enabled: false };
        }

        // Module is enabled, get additional settings
        try {
            if (typeof localStorage !== 'undefined') {
                const extendedMap = localStorage.getItem(LS_KEY_PREFIX + 'extended');
                const beers = localStorage.getItem(LS_KEY_PREFIX + 'beers');
                return {
                    extendedMap: extendedMap !== 'false',
                    beers: beers === 'true',
                    enabled: true
                };
            }
        } catch (e) {
            console.log('[Christmas Helper Inject] localStorage error:', e);
        }

        // Default settings when enabled
        return { extendedMap: true, beers: false, enabled: true };
    }

    let zoomOverlay = null;
    let zoomControls = null;
    let chestPanel = null;
    let chestPanelOpen = false;
    let currentZoom = (() => {
        const saved = Number(localStorage.getItem('sidekick_ct_zoom_level'));
        return Number.isFinite(saved) && saved >= 1 && saved <= 4 ? saved : 2.35;
    })();
    let extendedMapLayoutApplied = false;
    let zoomPositionHandler = null;
    let itemObserver = null;
    let gameObserver = null;
    let fetchIntercepted = false;

    const MINI_GAMES = [
        "christmas wreath",
        "gingerbread men",
        "hangman",
        "present pick",
        "santa claws",
        "snowball shooter",
        "word fixer",
        "garland assemble",
        "spin the wheel",
        "typocalypse"
    ];

    // ==========================================
    // INITIALIZATION
    // ==========================================

    async function init() {
        try {
            const settings = await getSettings();

            console.log('Christmas Helper Loaded. Settings:', settings);

            if (!settings.enabled) {
                console.log('[Christmas Helper Inject] Module disabled, not creating UI');
                return;
            }

            // Create zoom controls button
            console.log('[Christmas Helper Inject] Creating zoom button');
            createZoomButton();
            console.log('[Christmas Helper Inject] Zoom button created');

            initItemObserver();
            initItemCompass();

            applyHighlightingStyles();

            createControlsPanel();

            // Game helpers must observe the miniGameAction API responses.
            initGameHelpers();

            if (settings.extendedMap) {
                initExtendedMap();
            }

            // Setup game observer
            setTimeout(initGameObserver, 100);

            if (settings.beers && !fetchIntercepted) {
                setTimeout(initFastBeers, 200);
            }
        } catch (err) {
            console.error('Christmas Helper init error:', err);
            // Don't create button on error
        }
    }

    // ==========================================
    // EXTENDED MAP / ZOOM
    // ==========================================

    function initExtendedMap() {
        // Port of the supplied working Tampermonkey script:
        // zoom only the map-content child, then move the status/inventory
        // sections into a separate row underneath the map.
        applyExtendedMapLayout();
    }

    function applyExtendedMapLayout() {
        if (extendedMapLayoutApplied) return;
        const mapContainer = document.querySelector('.user-map-container');
        const ctWrap = document.querySelector('.ct-wrap');
        const statusArea = document.querySelector('.status-area-container');
        const itemsContainer = document.querySelector('.items-container');

        // The game builds these asynchronously. Retry without partially
        // rearranging the page until all four original elements exist.
        if (!mapContainer || !ctWrap || !statusArea || !itemsContainer) {
            setTimeout(applyExtendedMapLayout, 500);
            return;
        }

        const setStyles = (selector, styles) => {
            const element = document.querySelector(selector);
            if (element) element.style.cssText = styles;
        };

        // These are the original layout rules from the supplied working script.
        setStyles('.title-wrap', 'display:flex!important;visibility:visible!important;width:100%;z-index:100;position:relative;flex-shrink:0');
        setStyles('.map-title', 'display:flex!important;visibility:visible!important;align-items:center;gap:8px');
        setStyles('.messageInput___l_krn', 'display:block!important;visibility:visible!important');
        setStyles('.makeGesture___vNQvt', 'display:block!important;visibility:visible!important;cursor:pointer');

        ctWrap.style.cssText = 'display:flex;flex-direction:column;align-items:center';

        let bottomWrapper = document.querySelector('#ct-bottom-wrapper');
        if (!bottomWrapper) {
            bottomWrapper = document.createElement('div');
            bottomWrapper.id = 'ct-bottom-wrapper';
            bottomWrapper.style.cssText = 'display:flex;width:100%;gap:12px;margin-top:12px;align-items:flex-start';
            ctWrap.appendChild(bottomWrapper);
        }

        statusArea.style.cssText = 'flex:1 1 auto;min-width:450px';
        itemsContainer.style.cssText = 'flex:0 0 auto;width:280px;max-width:320px';

        const pagination = itemsContainer.querySelector('.swiper-pagination');
        if (pagination) {
            pagination.style.cssText = 'display:flex!important;justify-content:center;gap:8px;margin-top:10px;position:relative!important;bottom:auto!important';
        }
        itemsContainer.querySelectorAll('.swiper-pagination-bullet').forEach(bullet => {
            bullet.style.cssText = 'pointer-events:auto!important;cursor:pointer!important;width:10px;height:10px;display:inline-block';
        });

        // Move only the two lower sections. Keep the map container in its
        // original position as the first child of .ct-wrap.
        if (statusArea.parentElement !== bottomWrapper) bottomWrapper.appendChild(statusArea);
        if (itemsContainer.parentElement !== bottomWrapper) bottomWrapper.appendChild(itemsContainer);

        extendedMapLayoutApplied = true;
        applyMapZoom();
        positionZoomControls();
        setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
    }

    function getMapContent() {
        const mapContainer = document.querySelector('.user-map-container');
        if (!mapContainer) return null;
        return Array.from(mapContainer.children).find(el =>
            !el.classList.contains('title-wrap') &&
            !el.classList.contains('sk-xmap-overlay') &&
            el.id !== 'sk-zoom-btn'
        ) || null;
    }

    function applyMapZoom() {
        const mapContent = getMapContent();
        if (mapContent) mapContent.style.zoom = String(currentZoom);
        positionZoomControls();
    }

    function createZoomButton() {
        // Three independent controls; no expandable '+' menu.
        if (document.getElementById('sk-zoom-controls')) {
            zoomControls = document.getElementById('sk-zoom-controls');
            positionZoomControls();
            return;
        }

        zoomControls = document.createElement('div');
        zoomControls.id = 'sk-zoom-controls';
        zoomControls.style.cssText = 'position:fixed;top:10px;left:10px;z-index:999999;background:rgba(32,34,36,0.95);border:1px solid rgba(255,255,255,0.15);border-radius:6px;padding:6px;display:flex;flex-direction:column;gap:4px;align-items:center;box-shadow:0 2px 12px rgba(0,0,0,0.3);font-family:Segoe UI,Arial,sans-serif;';

        const makeButton = (id, label, title, fontSize) => {
            const button = document.createElement('button');
            button.id = id;
            button.type = 'button';
            button.textContent = label;
            button.title = title;
            button.style.cssText = `width:28px;height:28px;background:rgba(48,50,53);color:#fff;border:1px solid rgba(255,255,255,0.15);border-radius:4px;cursor:pointer;display:flex;align-items:center;justify-content:center;font-size:${fontSize};line-height:1;padding:0;`;
            return button;
        };

        const zoomInBtn = makeButton('sk-zoom-in', '+', 'Zoom In', '18px');
        const zoomOutBtn = makeButton('sk-zoom-out', '−', 'Zoom Out', '18px');
        const chestBtn = makeButton('sk-chest-toggle-btn', '▣', 'Chest Helper', '15px');
        const compassBtn = makeButton('sk-compass-toggle-btn', '⌖', 'Toggle Item Compass', '19px');
        const soundBtn = makeButton('sk-compass-sound-btn', '♪', 'Toggle item alert sound', '17px');
        zoomControls.append(zoomInBtn, zoomOutBtn, chestBtn, compassBtn, soundBtn);
        document.body.appendChild(zoomControls);

        const adjustZoom = delta => {
            currentZoom = Math.max(1.0, Math.min(4.0, +(currentZoom + delta).toFixed(2)));
            try { localStorage.setItem('sidekick_ct_zoom_level', String(currentZoom)); } catch (_) {}
            applyMapZoom();
        };

        zoomInBtn.addEventListener('click', event => {
            event.stopPropagation();
            adjustZoom(0.25);
        });
        zoomOutBtn.addEventListener('click', event => {
            event.stopPropagation();
            adjustZoom(-0.25);
        });
        chestBtn.addEventListener('click', event => {
            event.stopPropagation();
            toggleChestPanel();
        });
        compassBtn.addEventListener('click', event => {
            event.stopPropagation();
            const enabled = localStorage.getItem('sidekick_ct_compass_enabled') !== 'false';
            localStorage.setItem('sidekick_ct_compass_enabled', enabled ? 'false' : 'true');
            compassBtn.style.opacity = enabled ? '0.45' : '1';
            document.dispatchEvent(new CustomEvent('sidekick-ct-compass-setting', { detail: { enabled: !enabled } }));
        });
        soundBtn.addEventListener('click', event => {
            event.stopPropagation();
            const enabled = localStorage.getItem('sidekick_ct_compass_sound') === 'true';
            localStorage.setItem('sidekick_ct_compass_sound', enabled ? 'false' : 'true');
            soundBtn.style.opacity = enabled ? '0.45' : '1';
            document.dispatchEvent(new CustomEvent('sidekick-ct-compass-sound-setting', { detail: { enabled: !enabled } }));
        });
        compassBtn.style.opacity = localStorage.getItem('sidekick_ct_compass_enabled') === 'false' ? '0.45' : '1';
        soundBtn.style.opacity = localStorage.getItem('sidekick_ct_compass_sound') === 'true' ? '1' : '0.45';

        zoomPositionHandler = positionZoomControls;
        window.addEventListener('resize', zoomPositionHandler, { passive: true });
        window.addEventListener('scroll', zoomPositionHandler, { passive: true });
        positionZoomControls();
    }

    function positionZoomControls() {
        if (!zoomControls) return;
        const mapContainer = document.querySelector('.user-map-container');
        if (!mapContainer) return;
        const rect = mapContainer.getBoundingClientRect();
        const controlsWidth = zoomControls.offsetWidth || 40;
        const left = Math.min(rect.right + 8, window.innerWidth - controlsWidth - 8);
        zoomControls.style.left = `${Math.max(8, left)}px`;
        zoomControls.style.top = `${Math.max(8, rect.top + 8)}px`;
    }

    // ==========================================
    // CHRISTMAS TOWN MINI-GAME HELPERS
    // ==========================================

    const CT_WORDS = [
        "holly and ivy","elf","eve","fir","ham","icy","ivy","joy","pie","toy","gift","gold","list","love","nice","sled","star","wish","wrap","xmas","yule","angel","bells","cider","elves","goose","holly","jesus","merry","myrrh","party","skate","visit","candle","creche","cookie","eggnog","family","frosty","icicle","joyful","manger","season","spirit","tinsel","turkey","unwrap","wonder","winter","wreath","charity","chimney","festive","holiday","krampus","mittens","naughty","package","pageant","rejoice","rudolph","scrooge","snowman","sweater","tidings","firewood","nativity","reindeer","shopping","snowball","stocking","toboggan","trimming","vacation","wise men","workshop","yuletide","chestnuts","christmas","fruitcake","greetings","mince pie","mistletoe","ornaments","snowflake","tradition","candy cane","decoration","ice skates","jack frost","north pole","nutcracker","saint nick","yule log","card","jolly","hope","scarf","candy","sleigh","parade","snowy","wassail","blizzard","noel","partridge","give","carols","tree","fireplace","socks","lights","kings","goodwill","sugarplum","bonus","coal","snow","happy","presents","pinecone"
    ];
    let ctGameState = { type: '', candidates: [], guessed: [], timer: null };
    let ctGamePanel = null;
    let ctGarlandHighlightTimer = null;

    function initGameHelpers() {
        if (window.__sidekickCTGameHelpers) return;
        window.__sidekickCTGameHelpers = true;
        installGameHelperStyles();
        const nativeFetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
            const response = await nativeFetch(...args);
            try {
                const requestUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
                if (requestUrl.includes('christmas_town.php?q=miniGameAction')) {
                    const bodyText = args[1]?.body;
                    let requestBody = null;
                    if (typeof bodyText === 'string') {
                        try { requestBody = JSON.parse(bodyText); }
                        catch (_) {
                            try { requestBody = Object.fromEntries(new URLSearchParams(bodyText).entries()); }
                            catch (_) { requestBody = null; }
                        }
                    } else if (bodyText instanceof URLSearchParams) {
                        requestBody = Object.fromEntries(bodyText.entries());
                    } else if (bodyText && typeof bodyText === 'object' && !(bodyText instanceof FormData)) {
                        requestBody = bodyText;
                    }
                    response.clone().json().then(data => {
                        try {
                            handleMiniGameResponse(requestBody, data);
                            recordChristmasTownGameActivity(requestBody, data, response.ok);
                        } catch (error) { console.warn('[Sidekick CT] mini-game helper error:', error); }
                    }).catch(() => {});
                }
            } catch (error) { console.debug('[Sidekick CT] helper response parse:', error); }
            return response;
        };
        // Observe DOM-based games (Wreath, Santa Claws and Snowball Shooter).
        const observe = () => {
            const root = document.querySelector('.ctMiniGameWrapper, [class*="miniGame"], [class*="MiniGame"]');
            if (root && !root.__sidekickObserved) {
                root.__sidekickObserved = true;
                new MutationObserver(() => decorateVisualGame(root)).observe(root, {childList:true,subtree:true,attributes:true});
                decorateVisualGame(root);
            }
        };
        new MutationObserver(observe).observe(document.documentElement, {childList:true,subtree:true});
        setTimeout(observe, 500);
    }

    function installGameHelperStyles() {
        if (document.getElementById('sidekick-ct-game-style')) return;
        const style = document.createElement('style');
        style.id = 'sidekick-ct-game-style';
        const santaClawzWrongSprites = `AAADAFBMVEUAAADuy|AAADAFBMVEUAAADu4|AAADAFBMVEUAAADms|AAADAFBMVEUAAADjr|AAADAFBMVEUAAADj4|AAADAFBMVEUAAADSx|AAADAFBMVEUAAADPy|AAADAFBMVEUAAADOx|AAADAFBMVEUAAADLx|AAADAFBMVEUAAADKq|AAADAFBMVEUAAADCS|AAADAFBMVEUAAAD03|AAADAFBMVEUAAACun|AAADAFBMVEUAAACnk|AAADAFBMVEUAAACmg|AAADAFBMVEUAAACSe|AAADAFBMVEUAAACGL|AAADAFBMVEUAAAC1U|AAADAFBMVEUAAAC0w|AAADAFBMVEUAAAByX|AAADAFBMVEUAAABsX|AAADAFBMVEUAAAB7g|AAACzVBMVEUAAACTM|AAAC9FBMVEUAAADlw|AAAC9FBMVEUAAAD67|AAAC9FBMVEUAAACnR|AAAC91BMVEUAAADy2|AAAC91BMVEUAAADrw|AAAC91BMVEUAAADlt|AAAC91BMVEUAAADl5|AAAC91BMVEUAAADgp|AAAC91BMVEUAAADgo|AAAC91BMVEUAAADak|AAAC91BMVEUAAADKx|AAAC91BMVEUAAADJn|AAAC91BMVEUAAAD9+|AAAC91BMVEUAAAD57|AAAC91BMVEUAAAD16|AAAC91BMVEUAAAClR|AAAC91BMVEUAAACdN|AAAC91BMVEUAAAC0R|AAAC91BMVEUAAABxW|AAAC8VBMVEUAAADKe|AAAC8VBMVEUAAADKc|AAAC7lBMVEUAAACXN|AAAC/VBMVEUAAADy1|AAAC/VBMVEUAAADw7|AAAC/VBMVEUAAADvz|AAAC/VBMVEUAAADu6|AAAC/VBMVEUAAADsx|AAAC/VBMVEUAAADrx|AAAC/VBMVEUAAADr1|AAAC/VBMVEUAAADpv|AAAC/VBMVEUAAADnt|AAAC/VBMVEUAAADe6|AAAC/VBMVEUAAADc2|AAAC/VBMVEUAAADVg|AAAC/VBMVEUAAADOv|AAAC/VBMVEUAAADLh|AAAC/VBMVEUAAADFV|AAAC/VBMVEUAAADEx|AAAC/VBMVEUAAAD68|AAAC/VBMVEUAAAD28|AAAC/VBMVEUAAACup|AAAC/VBMVEUAAACQN|AAAC/VBMVEUAAAC0p|AAAC/VBMVEUAAAC0l|AAAC/VBMVEUAAABsX|AAAC/VBMVEUAAABpe|AAAC/VBMVEUAAAB2V|AAAC/VBMVEUAAAB/e|AAAC+lBMVEUAAADy1|AAAC+lBMVEUAAADt5|AAAC+lBMVEUAAADj4|AAAC+lBMVEUAAADf0|AAAC+lBMVEUAAADcr|AAAC+lBMVEUAAADal|AAAC+lBMVEUAAADLv|AAAC+lBMVEUAAADJx|AAAC+lBMVEUAAAD9+|AAAC+lBMVEUAAACnl|AAAC+lBMVEUAAACWM|AAAC+lBMVEUAAACMh|AAAC+lBMVEUAAAC+Y`.split('|');
        const spriteBase = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAMAAABHPGVm';
        const santaClawzHide = santaClawzWrongSprites.map(prefix => `[class^='cell'] img[src^=\"${spriteBase + prefix}\"]`).join(',');
        style.textContent = `
          img[alt='christmas wreath']{display:none!important}
          div[class^='moving-block'] img[alt^='santa']{display:none!important}
          ${santaClawzHide}{display:none!important}
          #sidekick-ct-game-helper{position:relative;z-index:9999;margin:8px auto 12px;padding:10px 14px;max-width:760px;background:#17212b;color:#f5f7fa;border:1px solid #6d8498;border-radius:8px;font:13px/1.45 Arial,sans-serif;box-shadow:0 2px 10px #0005}
          #sidekick-ct-game-helper .sk-title{font-weight:700;font-size:15px;margin-bottom:6px;color:#9ed7ff}
          #sidekick-ct-game-helper .sk-answer{font-size:20px;font-weight:800;color:#9df0a8;letter-spacing:1px}
          #sidekick-ct-game-helper .sk-muted{color:#c3ced8}
          #sidekick-ct-game-helper .sk-letters{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
          #sidekick-ct-game-helper button{cursor:pointer;border:1px solid #7192aa;border-radius:4px;padding:4px 8px;background:#263b4d;color:white}
          .sidekick-ct-target{outline:3px solid #35e46f!important;outline-offset:2px!important;filter:drop-shadow(0 0 4px #35e46f)!important}
          .sidekick-ct-wrong{opacity:.22!important;filter:grayscale(1)!important}
          div[ct_garland_clicks="num_1"],div[ct_garland_clicks="num_2"],div[ct_garland_clicks="num_3"]{background-color:yellow!important}
        `;
        document.head.appendChild(style);
    }

    function ensureGamePanel(title) {
        if (!ctGamePanel || !ctGamePanel.isConnected) {
            ctGamePanel = document.createElement('section');
            ctGamePanel.id = 'sidekick-ct-game-helper';
            const anchor = document.querySelector('.ct-wrap') || document.querySelector('.core-layout__viewport') || document.body;
            anchor.parentNode.insertBefore(ctGamePanel, anchor);
        }
        ctGamePanel.innerHTML = `<div class="sk-title">${escapeGameText(title)} Helper</div><div class="sk-content"></div>`;
        return ctGamePanel.querySelector('.sk-content');
    }
    function escapeGameText(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
    function sortGameWord(value) { return String(value).toLowerCase().replace(/[^a-z]/g,'').split('').sort().join(''); }

    // Record successful mini-game API activity for the To-Do tracker. Torn's
    // Christmas Town log entries do not consistently expose a game identifier,
    // while this request carries the actual gameType used by the game page.
    function recordChristmasTownGameActivity(request, data, responseOk) {
        if (!responseOk || !request || !data || data.error) return;
        const action = String(request.action || '').toLowerCase();
        if (action !== 'start') return;

        const rawType = request.gameType || request.game_type || request.game || request.type || '';
        const typeText = String(rawType).trim();
        if (!typeText) return;

        const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
        const id = normalize(typeText);
        if (!id) return;

        const now = new Date();
        const day = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
        const storageKey = 'sidekick_christmas_game_activity';
        let saved = null;
        try { saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); } catch (_) {}
        if (!saved || saved.day !== day || !Array.isArray(saved.games)) saved = { day, games: [] };

        const aliases = {
            christmaswreath: 'christmaswreath', gamechristmaswreath: 'christmaswreath',
            gingerbreadmen: 'gingerbreadmen', gamegingerbreadmen: 'gingerbreadmen',
            hangman: 'hangman', gamehangman: 'hangman',
            presentpick: 'presentpick', gamepresentpick: 'presentpick',
            santaclaws: 'santaclaws', gamesantaclaws: 'santaclaws',
            snowballshooter: 'snowballshooter', gamesnowballshooter: 'snowballshooter',
            wordfixer: 'wordfixer', gamewordfixer: 'wordfixer',
            garlandassemble: 'garlandassemble', gamegarlandassemble: 'garlandassemble',
            spinthewheel: 'spinthewheel', gamespinthewheel: 'spinthewheel',
            typocalypse: 'typocalypse', gametypocalypse: 'typocalypse'
        };
        const gameId = aliases[id] || id;
        if (!saved.games.some(game => game.id === gameId)) {
            saved.games.push({ id: gameId, type: typeText, timestamp: Date.now() });
            try { localStorage.setItem(storageKey, JSON.stringify(saved)); }
            catch (error) { console.warn('[Sidekick CT] Could not save game activity:', error); }
        }
    }

    function handleMiniGameResponse(request, data) {
        if (!request || !data || request.action !== 'start') {
            updateActiveGame(request, data);
            return;
        }
        const type = request.gameType || '';
        if (type === 'gameWordFixer' && localStorage.getItem('sidekick_christmas_game_wordfix') !== 'false') {
            ctGameState.type = 'Word Fixer';
            showWordFix(data?.progress?.word);
        } else if (type === 'gameHangman' && localStorage.getItem('sidekick_christmas_game_hangman') !== 'false') {
            ctGameState.type = 'Hangman';
            const lengths = data?.progress?.words;
            ctGameState.candidates = CT_WORDS.filter(w => {
                const parts = w.split(' ');
                return Array.isArray(lengths) ? parts.length === lengths.length && parts.every((part,i)=>part.length===lengths[i]) : w.length === Number(lengths);
            }).map(w=>w.toUpperCase());
            ctGameState.guessed = [];
            renderHangman();
        } else if (type === 'gameTypocalypse' && localStorage.getItem('sidekick_christmas_game_typocalypse') !== 'false') {
            ctGameState.type = 'Typocalypse';
            renderTypocalypse();
        } else if (type === 'gameGarlandAssemble' && localStorage.getItem('sidekick_christmas_game_garland') !== 'false') {
            ctGameState.type = 'Garland Assemble';
            solveGarland(data);
        }
    }

    function updateActiveGame(request, data) {
        if (!ctGameState.type || !request) return;
        if (ctGameState.type === 'Word Fixer') {
            if (data?.finished) { stopGameHelper(); return; }
            if (data?.progress?.word) showWordFix(data.progress.word);
        } else if (ctGameState.type === 'Hangman') {
            if (data?.mistakes >= 6 || String(data?.message || '').startsWith('Congratulations')) { stopGameHelper(); return; }
            const letter = String(request?.result?.character || '').toUpperCase();
            if (letter) {
                ctGameState.guessed.push(letter);
                const positions = Array.isArray(data.positions) ? data.positions : [];
                ctGameState.candidates = ctGameState.candidates.filter(word => {
                    if (!positions.length) return !word.includes(letter);
                    return positions.every(pos => word[pos] === letter) && word.split(letter).length - 1 === positions.length;
                });
                renderHangman();
            }
        }
    }

    function showWordFix(jumbled) {
        // Torn may return the next puzzle while the previous helper panel is being
        // replaced. Normalize the payload before touching the DOM so an unexpected
        // response shape cannot break the game page.
        if (jumbled === null || jumbled === undefined || jumbled === '') return;
        const rawWord = typeof jumbled === 'string' || typeof jumbled === 'number'
            ? String(jumbled)
            : (typeof jumbled === 'object' && typeof jumbled.word === 'string' ? jumbled.word : '');
        const key = sortGameWord(rawWord);
        if (!key) return;
        const matches = CT_WORDS.filter(word => typeof word === 'string' && sortGameWord(word) === key);
        try {
            const content = ensureGamePanel('Word Fixer');
            content.replaceChildren();
            if (matches.length) {
                const answer = document.createElement('div');
                answer.className = 'sk-answer';
                answer.textContent = matches[0].toUpperCase();
                content.appendChild(answer);
            } else {
                const message = document.createElement('span');
                message.className = 'sk-muted';
                message.textContent = `No dictionary match for ${rawWord}.`;
                content.appendChild(message);
            }
        } catch (error) {
            console.warn('[Sidekick CT] Word Fixer render failed:', error);
        }
    }

    function renderHangman() {
        const content = ensureGamePanel('Hangman');
        const words = ctGameState.candidates;
        if (!words.length) { content.textContent = 'No remaining dictionary matches. Check the revealed letters and word lengths.'; return; }
        const frequency = {};
        for (const word of words) for (const ch of new Set(word.replace(/\s/g,''))) if (!ctGameState.guessed.includes(ch)) frequency[ch] = (frequency[ch] || 0) + 1;
        const letters = Object.entries(frequency).sort((a,b)=>b[1]-a[1]).slice(0,5);
        content.innerHTML = `<div><b>Possible words (${words.length}):</b> ${words.slice(0,30).map(escapeGameText).join(', ')}${words.length>30?' …':''}</div><div class="sk-letters">${letters.map(([ch,n])=>`<span><b>${ch}</b> <span class="sk-muted">${Math.round(n/words.length*100)}%</span></span>`).join('')}</div>`;
    }

    function renderTypocalypse() {
        const content = ensureGamePanel('Typocalypse');
        const refresh = () => {
            if (ctGameState.type !== 'Typocalypse' || !ctGamePanel?.isConnected) return;
            const gifts = [...document.querySelectorAll('div[class^="game"] div[class^="board"] div[class^="gift"]')];
            content.innerHTML = gifts.length ? gifts.map((gift,i)=>`<button type="button" data-typo-index="${i}">${escapeGameText(gift.innerText.trim())}</button>`).reverse().join(' ') : '<span class="sk-muted">Waiting for words…</span>';
            content.querySelectorAll('button[data-typo-index]').forEach(button => button.addEventListener('click', () => {
                const gift = gifts[Number(button.dataset.typoIndex)];
                const input = document.querySelector('div[class^="game"] div[class^="board"] input');
                if (!gift || !input) return;
                input.value = gift.innerText.trim().replace(/\s+/, ' ');
                input.dispatchEvent(new Event('input',{bubbles:true}));
            }));
            ctGameState.timer = setTimeout(refresh, 450);
        };
        refresh();
    }


    // Garland Assemble: solve the 5x5 connection grid and mark the exact
    // number of clicks required on each rotatable tile (manual, slow clicks).
    const CT_DIRS = ['t','r','b','l'];
    const CT_DELTA = {t:[-1,0],r:[0,1],b:[1,0],l:[0,-1]};
    const CT_OPPOSITE = {t:'b',r:'l',b:'t',l:'r'};
    function ctRotateDirs(dirs, turns) {
        return dirs.map(d => CT_DIRS[(CT_DIRS.indexOf(d) + turns + 4) % 4]);
    }
    function ctGarlandCandidates(cell) {
        const name = String(cell.imageName || '').toLowerCase();
        const base = Array.isArray(cell.connections) ? cell.connections : [];
        if (name.includes('cross')) return [{rot:cell.rotation,connections:base.slice()}];
        const steps = name.includes('straight') ? [0,1] : name.includes('angle') ? [0,1,2,3] : [];
        return steps.map(turns => ({rot:((Number(cell.rotation)||0)+turns*90)%360,connections:ctRotateDirs(base,turns)}))
            .filter((v,i,a)=>a.findIndex(x=>x.connections.slice().sort().join('')===v.connections.slice().sort().join(''))===i);
    }
    function ctGarlandSolveGrid(grid) {
        if (!grid || !Array.isArray(grid.tails) || grid.tails.length!==5 || !Array.isArray(grid.ends) || grid.ends.length!==2) throw new Error('Invalid Garland Assemble grid data.');
        const cells=[];
        for(let r=0;r<5;r++) for(let c=0;c<5;c++) if(grid.tails[r][c]) {
            const cell=grid.tails[r][c];
            cells.push({r,c,cell,opts:ctGarlandCandidates(cell)});
        }
        const endAt=new Map(grid.ends.map(e=>[e.position.join(','),e.side]));
        const key=(r,c)=>r+','+c;
        const valid=(entry,opt,assigned)=>{
            for(const d of CT_DIRS){
                const [dr,dc]=CT_DELTA[d], nr=entry.r+dr,nc=entry.c+dc;
                const has=opt.connections.includes(d), end=endAt.get(key(entry.r,entry.c));
                if(nr<0||nr>4||nc<0||nc>4||!grid.tails[nr][nc]) {
                    if(has && !(end===d)) return false;
                    if(end===d && !has) return false;
                    continue;
                }
                const other=assigned.get(key(nr,nc));
                if(other && has!==other.connections.includes(CT_OPPOSITE[d])) return false;
            }
            return true;
        };
        const assigned=new Map();
        let visits=0;
        const search=()=>{
            if(++visits>1500000) throw new Error('Solver search limit reached.');
            if(assigned.size===cells.length) {
                // Every connection must be reciprocal and the two ends must be used.
                for(const e of cells){const o=assigned.get(key(e.r,e.c)); if(!valid(e,o,assigned))return false;}
                return true;
            }
            let best=null, domain=null;
            for(const e of cells){if(assigned.has(key(e.r,e.c)))continue; const d=e.opts.filter(o=>valid(e,o,assigned)); if(!d.length)return false; if(!domain||d.length<domain.length){best=e;domain=d;if(d.length===1)break;}}
            for(const o of domain){assigned.set(key(best.r,best.c),o); if(search())return true; assigned.delete(key(best.r,best.c));}
            return false;
        };
        if(!search()) throw new Error('No valid Garland Assemble path found.');
        return cells.map(e=>{const solved=assigned.get(key(e.r,e.c)); const original=e.cell; const type=String(original.imageName).toLowerCase(); let clicks=0;
            if(!type.includes('cross')) {const diff=((solved.rot-(Number(original.rotation)||0))%360+360)%360; clicks=type.includes('straight')?(diff%180?1:0):Math.round(diff/90)%4;}
            return {r:e.r,c:e.c,clicks,rot:solved.rot};}).filter(x=>x.clicks>0);
    }
    function solveGarland(grid) {
        // Do not create a text helper panel for Garland Assemble. The original
        // helper communicates the solution by colouring the actual board tiles.
        if(ctGamePanel?.isConnected) ctGamePanel.remove();
        ctGamePanel=null;
        try {
            const moves=ctGarlandSolveGrid(grid);
            if(!moves.length) return;

            const selector='div[class^="ctMiniGameWrapper"] div[class^="fixedSizeBoard"] div[class^="tileRow"]';
            if(ctGarlandHighlightTimer) clearInterval(ctGarlandHighlightTimer);
            const applyHighlights=()=>{
                if(ctGameState.type!=='Garland Assemble') {
                    clearInterval(ctGarlandHighlightTimer);
                    ctGarlandHighlightTimer=null;
                    return;
                }
                const rows=[...document.querySelectorAll(selector)];
                const tiles=[];
                rows.forEach((row,r)=>row.querySelectorAll('div[class^="tile"]').forEach((tile,c)=>tiles.push({tile,r,c})));

                // Match the original helper's polling behavior: the game board can
                // be mounted after the API response or replaced by Torn afterwards.
                if(rows.length!==5 || tiles.length!==25) return;
                if(document.querySelector('div[ct_garland_xy_info="x_0_y_0"]')) return;

                for(const {tile,r,c} of tiles) {
                    tile.removeAttribute('ct_garland_clicks');
                    tile.setAttribute('ct_garland_xy_info',`x_${r}_y_${c}`);
                }

                for(const move of moves) {
                    const tile=tiles.find(item=>item.r===move.r && item.c===move.c)?.tile;
                    if(!tile) continue;
                    tile.setAttribute('ct_garland_clicks',`num_${move.clicks}`);
                    if(!tile.__sidekickGarlandClickBound) {
                        tile.__sidekickGarlandClickBound=true;
                        tile.addEventListener('click',event=>{
                            // Use the tile itself, not event.target (which may be an
                            // image or nested child inside the tile).
                            const clickedTile=event.currentTarget;
                            const marker=clickedTile.getAttribute('ct_garland_clicks');
                            if(!marker) return;
                            const remaining=Math.max(0,Number(marker.slice(4))-1);
                            if(remaining) clickedTile.setAttribute('ct_garland_clicks',`num_${remaining}`);
                            else clickedTile.removeAttribute('ct_garland_clicks');
                        });
                    }
                }
            };
            applyHighlights();
            // Reapply if Torn replaces the board DOM, just like the original script.
            ctGarlandHighlightTimer=setInterval(applyHighlights,2000);
        } catch(error) {
            console.warn('[Sidekick CT] Garland solver/highlighter failed:',error);
        }
    }

    function decorateVisualGame(root) {
        // The three legacy visual helpers are implemented with the original
        // game-specific selectors in installGameHelperStyles(). This observer
        // reapplies no speculative image guesses; it only keeps the styles live
        // when Torn replaces the mini-game board.
        if (!root || !root.isConnected) return;
    }

    function stopGameHelper() {
        if (ctGameState.timer) clearTimeout(ctGameState.timer);
        if (ctGarlandHighlightTimer) clearInterval(ctGarlandHighlightTimer);
        ctGarlandHighlightTimer=null;
        ctGameState = {type:'',candidates:[],guessed:[],timer:null};
        if (ctGamePanel?.isConnected) ctGamePanel.remove();
        ctGamePanel = null;
    }

    // ==========================================
    // FAST BEERS
    // ==========================================

    let beerButton = null;

    function initFastBeers() {
        beerButton = document.getElementById('sidekick-beer-btn');
        if (beerButton) return;

        const originalFetch = window.fetch;
        window.fetch = async (...args) => {
            const response = await originalFetch(...args);
            try {
                if (response.url.includes('christmas_town.php?q=miniGameAction') &&
                    args[1]?.body?.toString().includes('gameGiftShop')) {
                    const cloned = response.clone();
                    cloned.json().then(async (data) => {
                        const qtyEl = document.querySelector('ul.items-list > li.bucks > span.quantity');
                        const currentBucks = qtyEl ? parseInt(qtyEl.textContent.replace(/,/g, '')) : 0;
                        if (data?.success && currentBucks === 0 && !beerButton) {
                            createBeerButton(originalFetch);
                        }
                    }).catch(() => {});
                }
            } catch (e) { }
            return response;
        };
        fetchIntercepted = true;
    }

    function createBeerButton(origFetch) {
        const statusDiv = document.querySelector('div.status-title > div');
        if (!statusDiv) return;

        const resultEl = document.createElement('span');
        resultEl.id = 'beer-result';
        resultEl.style.cssText = 'font-size:12px;font-weight:100;margin-left:8px;';

        const newBtn = document.createElement('button');
        newBtn.id = 'sidekick-beer-btn';
        newBtn.style.cssText = 'color:var(--default-blue-color);cursor:pointer;margin-right:10px;font-weight:bold;background:transparent;border:none;padding:0;font-size:13px;';
        newBtn.textContent = 'Buy Beer';
        newBtn.title = 'Auto-buy beer glasses';

        statusDiv.parentNode.insertBefore(resultEl, statusDiv);
        statusDiv.parentNode.insertBefore(newBtn, statusDiv);

        newBtn.addEventListener('click', async () => {
            resultEl.textContent = 'Purchasing...';
            resultEl.style.color = '';
            newBtn.style.opacity = '0.6';
            try {
                const res = await origFetch('christmas_town.php?q=miniGameAction', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json; charset=UTF-8',
                        'X-Requested-With': 'XMLHttpRequest'
                    },
                    body: JSON.stringify({
                        gameType: 'gameGiftShop',
                        action: 'buyItem',
                        result: { giftShopType: 'basic', itemType: 816, itemCategory: 'tornItems' }
                    })
                });
                const obj = await res.json();

                if (obj.success) {
                    resultEl.textContent = 'Beer purchased!';
                    resultEl.style.color = '#4CAF50';
                } else {
                    resultEl.textContent = obj.error || 'Failed';
                    resultEl.style.color = 'red';
                }
            } catch (err) {
                resultEl.textContent = 'Error';
                resultEl.style.color = 'red';
            }
            setTimeout(() => { newBtn.style.opacity = '1'; resultEl.textContent = ''; }, 2500);
        });
    }

    // ==========================================
    // OFF-SCREEN ITEM COMPASS
    // Uses the authoritative player and collectible coordinates returned by
    // christmas_town.php?q=move / q=initMap. It does not infer targets from
    // environmental map objects or alter Torn's map rendering.
    // ==========================================

    function initItemCompass() {
        if (window.__sidekickCTItemCompass) return;
        window.__sidekickCTItemCompass = true;

        let compass = null;
        let mapPosition = null;
        let targets = [];
        let retryTimer = null;
        let audioContext = null;
        let previousTargets = new Set();
        let compassEnabled = localStorage.getItem('sidekick_ct_compass_enabled') !== 'false';
        let soundEnabled = localStorage.getItem('sidekick_ct_compass_sound') === 'true';

        const styleId = 'sk-ct-item-compass-style';
        if (!document.getElementById(styleId)) {
            const style = document.createElement('style');
            style.id = styleId;
            style.textContent = `
                #sk-ct-item-compass{position:absolute;top:48px;right:14px;z-index:10020;width:76px;height:76px;border-radius:50%;
                    background:rgba(12,18,24,.82);border:2px solid rgba(255,255,255,.72);box-shadow:0 2px 12px rgba(0,0,0,.55);
                    color:#fff;pointer-events:none;display:none;font-family:Arial,sans-serif;box-sizing:border-box}
                #sk-ct-item-compass .sk-ct-cardinal{position:absolute;font-size:9px;font-weight:700;line-height:1;color:#dce8ee;text-shadow:0 1px 2px #000}
                #sk-ct-item-compass .sk-ct-n{top:5px;left:50%;transform:translateX(-50%)}
                #sk-ct-item-compass .sk-ct-e{right:5px;top:50%;transform:translateY(-50%)}
                #sk-ct-item-compass .sk-ct-s{bottom:5px;left:50%;transform:translateX(-50%)}
                #sk-ct-item-compass .sk-ct-w{left:5px;top:50%;transform:translateY(-50%)}
                #sk-ct-item-compass .sk-ct-needle{position:absolute;left:50%;top:50%;width:4px;height:29px;transform-origin:50% 100%;
                    margin-left:-2px;margin-top:-25px;transition:transform .18s ease;filter:drop-shadow(0 1px 2px #000)}
                #sk-ct-item-compass .sk-ct-needle:before{content:'';position:absolute;left:-5px;top:-2px;border-left:7px solid transparent;border-right:7px solid transparent;border-bottom:17px solid #ff5252}
                #sk-ct-item-compass .sk-ct-needle:after{content:'';position:absolute;left:0;top:12px;width:4px;height:15px;background:#f2f5f7}
                #sk-ct-item-compass .sk-ct-center{position:absolute;left:50%;top:50%;width:8px;height:8px;margin:-4px;border-radius:50%;background:#fff;border:1px solid #222}
                #sk-ct-item-compass .sk-ct-summary{position:absolute;top:84px;right:0;min-width:110px;max-width:180px;padding:4px 7px;border-radius:5px;
                    background:rgba(12,18,24,.92);color:#fff;font-size:10px;font-weight:700;line-height:1.45;white-space:nowrap;text-align:left;
                    box-shadow:0 2px 8px rgba(0,0,0,.45)}
                #sk-ct-item-compass .sk-ct-summary:empty{display:none}
            `;
            (document.head || document.documentElement).appendChild(style);
        }

        function ensureCompass() {
            const map = document.querySelector('.user-map-container');
            if (!map) {
                if (!retryTimer) retryTimer = setTimeout(() => { retryTimer = null; ensureCompass(); }, 500);
                return;
            }
            if (!compass) {
                compass = document.createElement('div');
                compass.id = 'sk-ct-item-compass';
                compass.innerHTML = '<span class="sk-ct-cardinal sk-ct-n">N</span><span class="sk-ct-cardinal sk-ct-e">E</span><span class="sk-ct-cardinal sk-ct-s">S</span><span class="sk-ct-cardinal sk-ct-w">W</span><span class="sk-ct-needle"></span><span class="sk-ct-center"></span><div class="sk-ct-summary"></div>';
                const position = window.getComputedStyle(map).position;
                if (position === 'static') map.style.position = 'relative';
                map.appendChild(compass);
            } else if (compass.parentElement !== map) {
                map.appendChild(compass);
            }
            renderCompass();
        }

        function getItemDetails(item) {
            const url = String(item?.image?.url || '').toLowerCase();
            if (url.includes('/chests/')) {
                if (/\/1\.gif(?:$|\?)/.test(url)) return { group: 'chest', name: 'Gold Chest' };
                if (/\/2\.gif(?:$|\?)/.test(url)) return { group: 'chest', name: 'Silver Chest' };
                if (/\/3\.gif(?:$|\?)/.test(url)) return { group: 'chest', name: 'Bronze Chest' };
                return { group: 'chest', name: 'Chest' };
            }
            if (url.includes('/combinationchest/')) return { group: 'chest', name: 'Combination Chest' };
            if (url.includes('/gifts/')) return { group: 'present', name: 'Present' };
            if (url.includes('/keys/')) {
                if (url.includes('1.gif')) return { group: 'key', name: 'Bronze Key' };
                if (url.includes('2.gif')) return { group: 'key', name: 'Silver Key' };
                if (url.includes('3.gif')) return { group: 'key', name: 'Gold Key' };
                return { group: 'key', name: 'Key' };
            }
            return { group: 'item', name: 'Item' };
        }

        function playDetectionSound() {
            if (!soundEnabled) return;
            try {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                if (!AudioCtx) return;
                if (!audioContext) audioContext = new AudioCtx();
                if (audioContext.state === 'suspended') audioContext.resume();
                const now = audioContext.currentTime;
                [880, 1174.66].forEach((frequency, index) => {
                    const oscillator = audioContext.createOscillator();
                    const gain = audioContext.createGain();
                    oscillator.type = 'sine';
                    oscillator.frequency.value = frequency;
                    gain.gain.setValueAtTime(0.0001, now + index * 0.13);
                    gain.gain.exponentialRampToValueAtTime(0.12, now + index * 0.13 + 0.015);
                    gain.gain.exponentialRampToValueAtTime(0.0001, now + index * 0.13 + 0.18);
                    oscillator.connect(gain);
                    gain.connect(audioContext.destination);
                    oscillator.start(now + index * 0.13);
                    oscillator.stop(now + index * 0.13 + 0.19);
                });
            } catch (error) {
                console.debug('[Sidekick CT] sound alert unavailable:', error);
            }
        }

        function countLabel(count) {
            return count === 1 ? '+1 more' : `+${count} more`;
        }

        function renderGroupLine(items) {
            if (!items.length) return '';
            let nearest = null;
            let nearestDistance = Infinity;
            for (const item of items) {
                const dx = Number(item.position.x) - Number(mapPosition.x);
                const dy = Number(item.position.y) - Number(mapPosition.y);
                const distance = Math.hypot(dx, dy);
                if (distance < nearestDistance) { nearest = item; nearestDistance = distance; }
            }
            const name = getItemDetails(nearest).name;
            const extra = items.length - 1;
            return `${name}${extra ? ` ┬╖ ${countLabel(extra)}` : ''}`;
        }

        function renderCompass() {
            if (!compass) return;
            const valid = targets.filter(item => Number.isFinite(Number(item?.position?.x)) && Number.isFinite(Number(item?.position?.y)));
            if (!compassEnabled || !mapPosition || valid.length === 0) {
                compass.style.display = 'none';
                return;
            }
            let nearest = null;
            let nearestDistance = Infinity;
            for (const item of valid) {
                const dx = Number(item.position.x) - Number(mapPosition.x);
                const dy = Number(item.position.y) - Number(mapPosition.y);
                const distance = Math.hypot(dx, dy);
                if (distance < nearestDistance) { nearest = { dx, dy, distance, item }; nearestDistance = distance; }
            }
            if (!nearest || nearest.distance === 0) {
                compass.style.display = 'none';
                return;
            }
            const degrees = Math.atan2(nearest.dx, nearest.dy) * 180 / Math.PI;
            compass.querySelector('.sk-ct-needle').style.transform = `rotate(${degrees}deg)`;
            const chestItems = valid.filter(item => getItemDetails(item).group === 'chest');
            const presentItems = valid.filter(item => getItemDetails(item).group === 'present');
            const otherItems = valid.filter(item => !['chest', 'present'].includes(getItemDetails(item).group));
            const lines = [renderGroupLine(chestItems), renderGroupLine(presentItems), renderGroupLine(otherItems)].filter(Boolean);
            compass.querySelector('.sk-ct-summary').textContent = lines.join('\n');
            compass.querySelector('.sk-ct-summary').style.whiteSpace = 'pre-line';
            compass.style.display = 'block';
        }

        function updateFromMapData(data) {
            const mapData = data?.mapData;
            if (!mapData || !mapData.position || !Array.isArray(mapData.items)) return;
            mapPosition = mapData.position;
            targets = mapData.items.slice();
            const currentTargets = new Set(targets.map(item => `${item?.image?.url || ''}|${item?.position?.x}|${item?.position?.y}`));
            const newlyDetected = [...currentTargets].some(key => !previousTargets.has(key));
            if (newlyDetected) playDetectionSound();
            previousTargets = currentTargets;
            ensureCompass();
        }

        document.addEventListener('sidekick-ct-compass-setting', event => {
            compassEnabled = !!event.detail?.enabled;
            renderCompass();
        });
        document.addEventListener('sidekick-ct-compass-sound-setting', event => {
            soundEnabled = !!event.detail?.enabled;
            if (soundEnabled) {
                try {
                    const AudioCtx = window.AudioContext || window.webkitAudioContext;
                    if (AudioCtx && !audioContext) audioContext = new AudioCtx();
                    if (audioContext?.state === 'suspended') audioContext.resume();
                } catch (_) {}
            }
        });

        const originalFetch = window.fetch;
        window.fetch = async function (...args) {
            const response = await originalFetch.apply(this, args);
            try {
                const requestUrl = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
                if (requestUrl.includes('christmas_town.php?q=move') || requestUrl.includes('christmas_town.php?q=initMap')) {
                    response.clone().json().then(updateFromMapData).catch(() => {});
                }
            } catch (error) {
                console.debug('[Sidekick CT] item compass response:', error);
            }
            return response;
        };

        ensureCompass();
    }

    // ==========================================
    // ITEM HIGHLIGHTING
    // ==========================================

    function initItemObserver() {
        const targetNode = document.querySelector('.items-layer');
        if (!targetNode) {
            const retry = () => {
                const n = document.querySelector('.items-layer');
                if (n) setupObserver(n);
            };
            setTimeout(retry, 1000);
            return;
        }
        setupObserver(targetNode);
    }

    function setupObserver(targetNode) {
        if (itemObserver) itemObserver.disconnect();

        itemObserver = new MutationObserver(() => {
            clearTimeout(window.skHighlightTimeout);
            window.skHighlightTimeout = setTimeout(() => {
                highlightItems();
            }, 150);
        });
        itemObserver.observe(targetNode, { childList: true, subtree: true });
    }

    function highlightItems() {
        const items = document.querySelectorAll('.items-layer .ct-object');

        items.forEach(item => {
            const imgEl = item.querySelector('img');
            if (!imgEl) return;

            const link = imgEl.src;
            const info = getItemInfo(link);

            const shouldHighlight = info.type !== 'other';

            if (shouldHighlight) {
                item.style.boxShadow = '0 0 8px 2px ' + info.color;
                item.setAttribute('data-sk-highlighted', 'true');
            } else {
                item.style.boxShadow = '';
                item.removeAttribute('data-sk-highlighted');
            }
        });
    }

    function getItemInfo(link) {
        if (link.includes('/keys/')) {
            return { type: 'key', color: '#FFD700' };
        }
        if (link.includes('/chests/')) {
            if (link.includes('1.gif')) return { type: 'chest', color: '#FFD700' };
            if (link.includes('2.gif')) return { type: 'chest', color: '#C0C0C0' };
            if (link.includes('3.gif')) return { type: 'chest', color: '#CD7F32' };
        }
        if (link.includes('/combinationChest/')) {
            return { type: 'chest', color: '#8A2BE2' };
        }
        return { type: 'other', color: 'transparent' };
    }

    function applyHighlightingStyles() {
        const styleId = 'sk-christmas-highlight-styles';
        if (document.getElementById(styleId)) return;

        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = '@keyframes sk-pulse-glow { 0%,100%{transform:scale(1);opacity:0.7;} 50%{transform:scale(1.1);opacity:1;} } [data-sk-highlighted="true"]{animation:sk-pulse-glow 2s ease-in-out infinite;}';

        if (document.head) {
            document.head.appendChild(style);
        } else {
            const retry = () => {
                if (document.head) {
                    document.head.appendChild(style);
                } else {
                    setTimeout(retry, 100);
                }
            };
            setTimeout(retry, 50);
        }
    }

    // ==========================================
    // COMBINATION CHEST HELPER
    // Read the three live Swiper dial values from Torn's DOM. This helper
    // never clicks UNLOCK/LEAVE and never changes the dials itself.
    // ==========================================

    const CHEST_DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const CHEST_CODES = [];
    for (const a of CHEST_DIGITS) for (const b of CHEST_DIGITS) for (const c of CHEST_DIGITS) {
        if (a !== b && a !== c && b !== c) CHEST_CODES.push([a, b, c]);
    }

    let chestCandidates = [];
    let chestGuesses = [];
    let chestFeedback = ['red', 'red', 'red'];
    let chestGuessedDigits = new Set();
    let chestPanelRefreshTimer = null;

    const CHEST_FEEDBACK = {
        red:    { label: 'R', color: '#c0392b', text: '#fff', title: 'Red: digit is not in the combination' },
        orange: { label: 'O', color: '#d68910', text: '#fff', title: 'Orange: digit is in the combination, wrong position' },
        green:  { label: 'G', color: '#1e8449', text: '#fff', title: 'Green: correct digit and position' }
    };

    function readChestDigitsFromDOM() {
        // Exact structure supplied from Torn's live combination-chest UI.
        const columns = ['first', 'second', 'third'];
        const digits = [];
        for (const column of columns) {
            const active = document.querySelector(
                `.combination___hR5uH .swiper-wrapper.${column} .swiper-slide-active .number___UcBnj`
            ) || document.querySelector(
                `.combination___hR5uH .swiper-wrapper.${column} .swiper-slide-active .number`
            );
            if (!active) return null;
            const value = (active.textContent || '').trim();
            if (!/^[1-9]$/.test(value)) return null;
            digits.push(Number(value));
        }
        // Torn's combination rules use three different digits (9P3 = 504).
        if (new Set(digits).size !== 3) return null;
        return digits;
    }

    function readChestAttemptsRemaining() {
        const message = document.querySelector('.game-actions___hfIkB .message___HLct6');
        const match = message?.textContent?.match(/(\d+)\s+attempts?\s+remaining/i);
        return match ? Number(match[1]) : null;
    }

    function chestFeedbackMatches(candidate, guess, feedback) {
        for (let i = 0; i < 3; i++) {
            const digit = guess[i];
            if (feedback[i] === 'green' && candidate[i] !== digit) return false;
            if (feedback[i] === 'orange' && (candidate[i] === digit || !candidate.includes(digit))) return false;
            if (feedback[i] === 'red' && candidate.includes(digit)) return false;
        }
        return true;
    }

    function getBestChestSuggestion() {
        if (!chestCandidates.length) return null;
        if (chestCandidates.length === 1) return chestCandidates[0];

        // Minimax using the exact R/O/G result for each dial position.
        // Unlike a count-only score, this preserves which specific dial was
        // green/orange/red. Guesses may be any legal 3-distinct-digit code.
        let best = null;
        let bestWorst = Infinity;
        let bestSquares = Infinity;
        let bestIsPossible = false;

        for (const guess of CHEST_CODES) {
            const buckets = new Map();
            for (const answer of chestCandidates) {
                let key = '';
                for (let i = 0; i < 3; i++) {
                    key += answer[i] === guess[i] ? 'G' : answer.includes(guess[i]) ? 'O' : 'R';
                }
                buckets.set(key, (buckets.get(key) || 0) + 1);
            }
            let worst = 0;
            let squares = 0;
            for (const size of buckets.values()) {
                if (size > worst) worst = size;
                squares += size * size;
            }
            const isPossible = chestCandidates.some(answer =>
                answer.every((digit, index) => digit === guess[index])
            );
            if (worst < bestWorst ||
                (worst === bestWorst && squares < bestSquares) ||
                (worst === bestWorst && squares === bestSquares && isPossible && !bestIsPossible)) {
                best = guess;
                bestWorst = worst;
                bestSquares = squares;
                bestIsPossible = isPossible;
            }
            if (bestWorst === 1 && bestIsPossible) break;
        }
        return best;
    }

    function setChestSuggestion(digits, statusText) {
        const suggestion = document.getElementById('sk-chest-suggestion');
        if (suggestion) {
            suggestion.textContent = digits ? `${digits[0]}  ${digits[1]}  ${digits[2]}` : 'NO MATCH';
            suggestion.style.color = digits ? '#53d187' : '#ff7675';
        }
        const status = document.getElementById('sk-chest-status');
        if (status && statusText) status.textContent = statusText;
        updateChestDialDisplay();
        updateChestAttemptDisplay();
    }

    function updateChestDialDisplay() {
        const display = document.getElementById('sk-chest-current');
        if (!display) return;
        const digits = readChestDigitsFromDOM();
        display.textContent = digits
            ? `LIVE DIALS: ${digits.join('  ')}`
            : 'LIVE DIALS: waiting for all three dials';
    }

    function updateChestAttemptDisplay() {
        const count = document.getElementById('sk-chest-count');
        if (!count) return;
        const remaining = readChestAttemptsRemaining();
        const possible = chestCandidates.length;
        count.textContent = `${possible} possible combinations ┬╖ ${remaining === null ? 'attempt count unavailable' : `${remaining} game attempt(s) remaining`}`;
    }

    function paintChestFeedbackButton(index) {
        const button = document.getElementById(`sk-res${index + 1}`);
        if (!button) return;
        const style = CHEST_FEEDBACK[chestFeedback[index]];
        button.dataset.val = chestFeedback[index];
        button.textContent = style.label;
        button.title = style.title;
        button.style.backgroundColor = style.color;
        button.style.color = style.text;
    }

    function createControlsPanel() {
        if (document.getElementById('sk-chest-decoder')) {
            chestPanel = document.getElementById('sk-chest-decoder');
            return;
        }

        chestPanel = document.createElement('div');
        chestPanel.id = 'sk-chest-decoder';
        chestPanel.style.cssText = 'position:fixed;top:50px;right:50px;width:280px;background:rgba(23,32,42,.97);color:#d5d8dc;padding:12px;border-radius:8px;z-index:999999;font-family:Segoe UI,Arial,sans-serif;border:1px solid rgba(255,255,255,.15);box-shadow:0 4px 20px rgba(0,0,0,.3);display:none;';
        chestPanel.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(255,255,255,.1)">
            <strong style="color:#5dade2;font-size:13px">CHEST DECODER</strong>
            <button id="sk-chest-close" type="button" title="Close" style="background:rgba(255,255,255,.1);border:0;border-radius:4px;width:24px;height:24px;color:#fff;cursor:pointer">×</button>
          </div>
          <div id="sk-chest-current" style="font-size:11px;text-align:center;color:#aab7c4;margin:5px 0 8px">LIVE DIALS: reading…</div>
          <div style="font-size:11px;color:#aab7c4;margin-bottom:5px">Suggested combination</div>
          <div id="sk-chest-suggestion" style="font-weight:bold;text-align:center;margin:4px 0 10px;color:#53d187;font-size:22px;letter-spacing:5px;background:rgba(0,0,0,.3);padding:8px;border-radius:5px">1  2  3</div>
          <div style="font-size:11px;color:#aab7c4;margin-bottom:5px">After your UNLOCK attempt, mark the result for each dial:</div>
          <div style="display:flex;gap:8px;justify-content:center;margin:6px 0 10px">
            ${[0,1,2].map(i => `<button id="sk-res${i + 1}" type="button" data-index="${i}" data-val="red" style="width:48px;height:36px;border-radius:6px;border:0;color:#fff;font-weight:bold;cursor:pointer;background:#c0392b">R</button>`).join('')}
          </div>
          <div style="font-size:10px;text-align:center;color:#85929e">R = absent ┬╖ O = present, wrong slot ┬╖ G = correct slot</div>
          <div style="display:flex;gap:6px;margin-top:10px">
            <button id="sk-chest-reset" type="button" style="flex:1;background:transparent;border:1px solid #c0392b;color:#ff7777;padding:8px;border-radius:4px;font-size:11px;cursor:pointer">NEW CHEST</button>
            <button id="sk-chest-check" type="button" style="flex:2;background:#2196F3;color:#fff;border:0;padding:8px;border-radius:4px;font-weight:bold;cursor:pointer">RECORD RESULT</button>
          </div>
          <div id="sk-chest-count" style="font-size:11px;color:#aab7c4;text-align:center;margin-top:8px">504 possible combinations</div>
          <div id="sk-chest-status" style="margin-top:8px;text-align:center;font-size:11px;color:#aab7c4"></div>
          <div id="sk-chest-history" style="margin-top:9px;padding-top:8px;border-top:1px solid rgba(255,255,255,.1);max-height:120px;overflow-y:auto;font-size:12px;color:#85929e"></div>`;
        document.body.appendChild(chestPanel);
        bindChestDecoderEvents();
        resetChestDecoder();
        if (chestPanelRefreshTimer) clearInterval(chestPanelRefreshTimer);
        chestPanelRefreshTimer = setInterval(() => {
            updateChestDialDisplay();
            updateChestAttemptDisplay();
        }, 150);
    }

    function toggleChestPanel() {
        if (!chestPanel) return;
        chestPanelOpen = !chestPanelOpen;
        chestPanel.style.display = chestPanelOpen ? 'block' : 'none';
        updateChestDialDisplay();
        updateChestAttemptDisplay();
    }

    function bindChestDecoderEvents() {
        document.getElementById('sk-chest-close').addEventListener('click', () => {
            chestPanel.style.display = 'none';
            chestPanelOpen = false;
        });
        [0, 1, 2].forEach(index => {
            document.getElementById(`sk-res${index + 1}`).addEventListener('click', () => {
                const order = ['red', 'orange', 'green'];
                chestFeedback[index] = order[(order.indexOf(chestFeedback[index]) + 1) % order.length];
                paintChestFeedbackButton(index);
            });
        });
        document.getElementById('sk-chest-reset').addEventListener('click', resetChestDecoder);
        document.getElementById('sk-chest-check').addEventListener('click', recordChestResult);
    }

    function resetChestDecoder() {
        chestCandidates = CHEST_CODES.map(code => code.slice());
        chestGuesses = [];
        chestGuessedDigits = new Set();
        chestFeedback = ['red', 'red', 'red'];
        [0, 1, 2].forEach(paintChestFeedbackButton);
        const history = document.getElementById('sk-chest-history');
        if (history) history.replaceChildren();
        const firstGuess = [1, 2, 3];
        setChestSuggestion(firstGuess, 'New solver session. No chest action has been taken.');
    }

    function recordChestResult() {
        const guess = readChestDigitsFromDOM();
        const status = document.getElementById('sk-chest-status');
        if (!guess) {
            if (status) status.textContent = 'Could not read the three active Torn dials. No result was recorded.';
            return;
        }
        const remaining = readChestAttemptsRemaining();
        const usedByGame = remaining === null ? null : 4 - remaining;
        if (usedByGame !== null && usedByGame !== chestGuesses.length + 1) {
            if (status) status.textContent = usedByGame <= chestGuesses.length
                ? 'No new failed attempt detected yet. Do not record this result.'
                : 'The game shows an unrecorded attempt. Solver history is out of sync; result not recorded.';
            return;
        }
        if (chestGuesses.length >= 4) {
            if (status) status.textContent = 'The four-attempt limit has been reached. Solver stopped.';
            return;
        }
        if (chestGuesses.some(previous => previous.join('') === guess.join(''))) {
            if (status) status.textContent = 'This dial combination is already in solver history. Nothing was recorded.';
            return;
        }

        const feedback = chestFeedback.slice();
        const nextCandidates = chestCandidates.filter(candidate =>
            chestFeedbackMatches(candidate, guess, feedback)
        );
        if (!nextCandidates.length) {
            if (status) status.textContent = 'Feedback conflicts with previous results. Nothing was saved; verify R/O/G.';
            return;
        }

        chestGuesses.push(guess.slice());
        guess.forEach(digit => chestGuessedDigits.add(digit));
        chestCandidates = nextCandidates;

        const history = document.getElementById('sk-chest-history');
        if (history) {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin:5px 0;padding:4px 6px;background:rgba(255,255,255,.04);border-radius:4px';
            const label = document.createElement('span');
            label.textContent = `Try ${chestGuesses.length}: ${guess.join(' ')}`;
            const marks = document.createElement('span');
            marks.style.display = 'flex';
            marks.style.gap = '4px';
            feedback.forEach(value => {
                const mark = document.createElement('i');
                mark.style.cssText = `display:block;width:12px;height:12px;border-radius:3px;background:${CHEST_FEEDBACK[value].color}`;
                mark.title = CHEST_FEEDBACK[value].title;
                marks.appendChild(mark);
            });
            row.append(label, marks);
            history.prepend(row);
        }

        if (feedback.every(value => value === 'green')) {
            setChestSuggestion(guess, 'All three positions are green. Combination confirmed.');
            return;
        }

        chestFeedback = ['red', 'red', 'red'];
        [0, 1, 2].forEach(paintChestFeedbackButton);
        if (!chestCandidates.length) {
            setChestSuggestion(null, 'No possible combination remains. Check the feedback.');
            return;
        }
        if (chestCandidates.length === 1) {
            setChestSuggestion(chestCandidates[0], `Certain answer ┬╖ ${4 - chestGuesses.length} game attempt(s) remaining`);
            return;
        }
        if (chestGuesses.length >= 4) {
            setChestSuggestion(null, `${chestCandidates.length} possibilities remain, but the four attempts are used.`);
            return;
        }

        // The last attempt cannot provide another round of feedback. If more
        // than one code still fits, choose one of the remaining valid answers
        // rather than wasting the final attempt on an impossible probe.
        if (chestGuesses.length === 3) {
            const finalGuess = chestCandidates[Math.floor(Math.random() * chestCandidates.length)];
            const note = chestCandidates.length === 1
                ? 'One combination remains ┬╖ final attempt is certain.'
                : `${chestCandidates.length} combinations still fit ┬╖ final attempt is a best-possible guess; feedback cannot distinguish them.`;
            setChestSuggestion(finalGuess, note);
            return;
        }

        const next = getBestChestSuggestion();
        setChestSuggestion(next, `${chestCandidates.length} possible combinations ┬╖ ${4 - chestGuesses.length} game attempt(s) remaining`);
    }

    // ==========================================
    // AUTO-OPEN ON COMBINATION CHEST
    // ==========================================

    let comboObserver = null;
    let comboChestDetected = false;

    function setupCombinationChestObserver() {
        const container = document.querySelector('.user-map-container');
        if (!container || comboObserver) return;

        const checkForAvailableChest = () => {
            const chestImages = Array.from(container.querySelectorAll('.items-layer .ct-object img[src*="/combinationChest/"]'));
            const availableChest = chestImages.find(img => {
                const object = img.closest('.ct-object');
                return object && object.getClientRects().length > 0 &&
                    getComputedStyle(object).visibility !== 'hidden' &&
                    getComputedStyle(object).display !== 'none';
            });

            if (availableChest && !comboChestDetected) {
                comboChestDetected = true;
                // A newly detected chest always starts a fresh solver session.
                // The first suggested attempt is 123; never carry feedback from
                // a previous chest into this one.
                resetChestDecoder();
                if (chestPanel && !chestPanelOpen) {
                    chestPanel.style.display = 'block';
                    chestPanelOpen = true;
                }
            } else if (!availableChest) {
                comboChestDetected = false;
            }
        };

        comboObserver = new MutationObserver(checkForAvailableChest);
        comboObserver.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'style', 'class'] });
        checkForAvailableChest();
    }

    // ==========================================
    // GAME HELPERS
    // ==========================================

    function initGameObserver() {
        const targetNode = document.body;
        const config = { childList: true, subtree: true, characterData: true };

        let lastTitle = '';

        const callback = () => {
            const titleEl = document.querySelector('.status-title');
            if (!titleEl) return;

            const titleText = titleEl.innerText.trim().toLowerCase();
            if (titleText === lastTitle) return;
            lastTitle = titleText;

            const isMiniGame = MINI_GAMES.find(g => titleText.includes(g));
            if (isMiniGame) {
                const extendedMapOn = localStorage.getItem(LS_KEY_PREFIX + 'extended') === 'true';
                if (extendedMapOn && zoomOverlay) {
                    zoomOverlay.style.display = 'none';
                }
            } else {
                if (zoomOverlay) {
                    const wasHidden = zoomOverlay.style.display === 'none';
                    if (wasHidden) {
                        zoomOverlay.style.display = 'block';
                    }
                }
            }

            const santaMsg = document.querySelector('.santaMessageWrapper p');
            if (santaMsg) {
                const msg = santaMsg.innerText;
                if (msg.includes('no more presents')) {
                    setTimeout(() => {
                        const today = new Date().toISOString().split('T')[0];
                        localStorage.setItem('sk_santa_fixed_' + today, 'true');
                    }, 1000);
                }
            }
        };

        gameObserver = new MutationObserver(callback);
        gameObserver.observe(targetNode, config);

        setupCombinationChestObserver();
    }

    // ==========================================
    // CLEANUP
    // ==========================================

    function cleanupOnNavigate() {
        if (chestPanelRefreshTimer) {
            clearInterval(chestPanelRefreshTimer);
            chestPanelRefreshTimer = null;
        }
        const panel = document.getElementById('sk-chest-decoder');
        if (panel) panel.remove();

        const observer = document.getElementById('sk-christmas-highlight-styles');
        if (observer) observer.remove();
    }

    // ==========================================
    // START
    // ==========================================

    // At document_start, wait for body to exist before initializing
    function start() {
        try {
            const runInit = () => {
                init().catch(err => console.error('Christmas Helper async init error:', err));
            };

            if (document.body) {
                runInit();
            } else {
                document.addEventListener('DOMContentLoaded', runInit);
            }
            window.addEventListener('beforeunload', cleanupOnNavigate);
        } catch (err) {
            console.error('Christmas Helper start error:', err);
        }
    }

    start();

})();
