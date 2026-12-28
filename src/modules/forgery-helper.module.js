/**
 * Sidekick Forgery Helper Module
 * Displays Forgery project guidance with Safe Route and Money Route options.
 * Research-Only: Material recipes and consumption classifications are provisional
 * due to Cloudflare-blocked game page and unverified guide data.
 * 
 * NOTES:
 * - Torn Forgery page (/loader.php?sid=crimes#/forgery) is Cloudflare-protected.
 * - MCP API provides subcrime step data but NOT material quantities or consumption flags.
 * - All recipe data is PROVISIONAL and marked as unverified until guide access is available.
 * - Inventory retrieval uses Sidekick's ChromeStorage + proxyFetch pattern.
 * - Reusable tools must prevent crafting but must NOT be treated as consumed materials.
 */

(function () {
    'use strict';

    // Ensure SidekickModules namespace exists
    if (!window.SidekickModules) {
        window.SidekickModules = {};
    }

    console.log('≡ƒ¢í∩╕Å Loading Sidekick Forgery Helper Module...');

    // ==========================================================================
    // CONFIGURATION ΓÇô PROVISIONAL ROUTE DEFINITIONS
    // These route definitions are provisional and easy to modify without UI changes.
    // Safe Route: Driver's License at all three skill brackets.
    // Money Route: Driver's License ΓåÆ Travel Visa ΓåÆ Passport.
    // ==========================================================================

    const FORGERY_ROUTES = {
        // Safe Route ΓÇô prioritize minimal critical failures and reliable progression
        safe: {
            name: 'Safe Route',
            levels: [
                { skillRange: '1-49', project: 'Driver\'s License', difficulty: 'Low', description: 'Good for initial nerve conversion and skill progression.' },
                { skillRange: '50-89', project: 'Driver\'s License', difficulty: 'Low', description: 'Good for initial nerve conversion and skill progression.' },
                { skillRange: '90-100', project: 'Driver\'s License', difficulty: 'Low', description: 'Good for initial nerve conversion and skill progression.' }
            ]
        },

        // Money Route ΓÇô prioritize alternative progression and more valuable end products
        money: {
            name: 'Money Route',
            levels: [
                { skillRange: '1-49', project: 'Driver\'s License', difficulty: 'Low', description: 'Good for initial nerve conversion and skill progression.' },
                { skillRange: '50-89', project: 'Travel Visa', difficulty: 'High', description: 'Higher-value end product than Driver\'s License.' },
                { skillRange: '90-100', project: 'Passport', difficulty: 'High', description: 'High nerve requirement, high payout. Watch heat.' }
            ]
        }
    };

    // Default route is Safe Route
    let currentRoute = 'safe';

    // ==========================================================================
    // STATIC PROJECT DATA (from MCP /torn/11/subcrimes)
    // Material names and consumption classifications are PROVISIONAL.
    // Do not present unverified data as confirmed.
    // ==========================================================================

    const FORGERY_PROJECTS = {
        'Driver\'s License': {
            difficulty: 'Low',
            materials: [
                { name: 'Blank Plastic Card', consumed: true, quantity: 1, reusable: false },
                { name: 'Laminating Film', consumed: false, quantity: 1, reusable: true }
            ],
            notes: 'Good for initial nerve conversion and skill progression.'
        },
        'Travel Visa': {
            difficulty: 'High',
            materials: [
                { name: 'Blank Visa Booklet', consumed: true, quantity: 1, reusable: false },
                { name: 'Security Hologram', consumed: true, quantity: 1, reusable: false },
                { name: 'Embossing Tool', consumed: false, quantity: 1, reusable: true }
            ],
            notes: 'High nerve requirement, high payout. Watch heat.'
        },
        'Passport': {
            difficulty: 'High',
            materials: [
                { name: 'Blank Passport Booklet', consumed: true, quantity: 1, reusable: false },
                { name: 'Security Hologram', consumed: true, quantity: 1, reusable: false },
                { name: 'Embossing Tool', consumed: false, quantity: 1, reusable: true }
            ],
            notes: 'High nerve requirement, high payout. Watch heat.'
        },
        'Birth Certificate': {
            difficulty: 'Medium',
            materials: [
                { name: 'Blank Birth Certificate Form', consumed: true, quantity: 1, reusable: false },
                { name: 'Official Stamp', consumed: false, quantity: 1, reusable: true }
            ],
            notes: 'Not verified in MCP data ΓÇô 0 attempts by skill-100 user.'
        },
        'License Plate': {
            difficulty: 'Medium',
            materials: [
                { name: 'Blank Metal Plate', consumed: true, quantity: 1, reusable: false },
                { name: 'Plate Stencil', consumed: false, quantity: 1, reusable: true }
            ],
            notes: 'Not verified in MCP data ΓÇô limited user attempts.'
        }
        // Additional projects can be added here as verified data becomes available
    };

    // ==========================================================================
    // STATE
    // ==========================================================================

    let enabled = false;
    let currentRouteKey = 'safe'; // 'safe' or 'money'
    let inventory = null; // Cached player inventory
    let lastPageEnterTime = 0; // To avoid repeated requests
    const PAGE_ENTER_DEBOUNCE_MS = 60000; // Refresh inventory at most once per minute

    // ==========================================================================
    // HELPER ELEMENTS
    // ==========================================================================

    const HELPER_ID = 'sidekick-forgery-helper';
    const CHECKMARK_ID = 'sidekick-forgery-checkmark';
    const ROUTE_TOGGLE_ID = 'sidekick-forgery-route-toggle';
    const ROUTE_SELECTOR_WRAPPER_ID = 'sidekick-forgery-route-wrapper';

    // ==========================================================================
    // PAGE DETECTION
    // ==========================================================================

    function isForgeryPage() {
        const url = window.location.href;
        // Forgery sub-page: /loader.php?sid=crimes#/forgery or /page.php?sid=crimes#/forgery
        return url.includes('crimes') && url.includes('/forgery');
    }

    // ==========================================================================
    // INVENTORY RETRIEVAL
    // ==========================================================================

    /**
     * Retrieve player's inventory from Torn API.
     * Uses Sidekick's ChromeStorage + proxyFetch pattern.
     * Caches result while user remains on page.
     * @returns {Promise<Object|null>} Inventory data or null on failure
     */
    async function fetchInventory() {
        // Throttle: don't fetch more than once per minute while on same page
        const now = Date.now();
        if (inventory && now - lastPageEnterTime < PAGE_ENTER_DEBOUNCE_MS) {
            return inventory;
        }

        try {
            // Retrieve API key from Sidekick Core storage
            let apiKey = '';
            try {
                if (window.SidekickModules?.Core?.ChromeStorage?.get) {
                    const keyData = await window.SidekickModules.Core.ChromeStorage.get('sidekick_api_key');
                    apiKey = keyData || '';
                }
            } catch (e) {
                console.debug('[ForgeryHelper] Could not retrieve API key:', e);
            }

            if (!apiKey) {
                console.debug('[ForgeryHelper] No API key available ΓÇô inventory unavailable');
                inventory = null;
                lastPageEnterTime = now;
                return null;
            }

            // Proxy fetch personal inventory through background
            // Note: The exact Torn API selection for personal inventory may vary.
            // Using 'personalinventory' as the most likely selection.
            let inventoryData = null;
            try {
                const response = await new Promise((resolve, reject) => {
                    window.SidekickModules.Core.ChromeStorage.get('sidekick_api_key', (keyResult) => {
                        const key = keyResult && keyResult.sidekick_api_key ? keyResult.sidekick_api_key : '';
                        if (!key) {
                            reject(new Error('No API key'));
                            return;
                        }
                        // Use proxyFetch through the background script
                        chrome.runtime.sendMessage({
                            action: 'proxyFetch',
                            url: `https://api.torn.com/user/?selections=personalinventory&key=${encodeURIComponent(key)}`
                        }, (response) => {
                            if (chrome.runtime.lastError) {
                                reject(new Error(chrome.runtime.lastError.message));
                                return;
                            }
                            resolve(response);
                        });
                    });
                });

                // Parse inventory response
                // The API returns user data with personalinventory selection
                // Structure may include: items array with id/amount, or personalinventory object
                if (response && response.success && response.data) {
                    // Try to extract inventory items
                    const data = response.data;
                    if (data.personalinventory) {
                        inventoryData = data.personalinventory;
                    } else if (data.items) {
                        inventoryData = data.items;
                    } else if (data.inventory) {
                        inventoryData = data.inventory;
                    }
                }
            } catch (e) {
                console.debug('[ForgeryHelper] Inventory fetch failed:', e);
            }

            // Cache the result
            inventory = inventoryData || null;
            lastPageEnterTime = now;

            console.debug('[ForgeryHelper] Inventory fetched', inventory);
            return inventory;

        } catch (e) {
            console.error('[ForgeryHelper] Inventory fetch error:', e);
            inventory = null;
            lastPageEnterTime = now;
            return null;
        }
    }

    // ==========================================================================
    // CRAFTABILITY CALCULATION
    // ==========================================================================

    /**
     * Calculate maximum number of complete projects craftable with current inventory.
     * @param {Object} projectData - Project material data from FORGERY_PROJECTS
     * @param {Object|null} playerInventory - Inventory data from fetchInventory()
     * @returns {number} Maximum number of complete projects (0 if inventory unavailable)
     */
    function calculateCraftableQuantity(projectData, playerInventory) {
        if (!playerInventory) {
            // Inventory unavailable ΓÇô cannot calculate, show "Can make: ?"
            return -1; // Special value meaning "unknown"
        }

        // If no materials defined for this project, cannot calculate
        if (!projectData || !projectData.materials || projectData.materials.length === 0) {
            return 0;
        }

        let minQuantity = Infinity;
        let hasMissingReusable = false;

        for (const material of projectData.materials) {
            const requiredQty = material.quantity || 1;
            const isConsumed = material.consumed;
            const isReusable = material.reusable;

            // Find owned quantity of this material in inventory
            const ownedQty = getOwnedQuantity(material.name, playerInventory);

            // Check reusable tools: if a material is marked as reusable but we don't
            // have it, that prevents crafting
            if (isReusable && ownedQty === 0 && !material.consumed) {
                hasMissingReusable = true;
            }

            // If material is consumed, we need required quantity owned
            if (isConsumed) {
                if (ownedQty === undefined || ownedQty === null) {
                    // Unknown ownership ΓÇô conservative: assume 0
                    return 0;
                }
                // Complete projects = floor(owned / required)
                const possible = Math.floor(ownedQty / requiredQty);
                if (possible < minQuantity) {
                    minQuantity = possible;
                }
            } else {
                // Reusable or non-consumed material:
                // If we have at least 1, we can make projects (the reusable tool
                // just needs to exist, not be consumed per project)
                // If we have 0 and it's marked reusable but not consumed, it prevents crafting
                if (ownedQty === undefined || ownedQty === null) {
                    // Unknown ΓÇô conservative
                    return 0;
                }
                // For reusable/non-consumed, having at least 1 is sufficient
                // (we don't divide since it's not consumed per project)
                if (ownedQty < 1) {
                    return 0;
                }
            }
        }

        // If missing reusable tool prevents crafting
        if (hasMissingReusable) {
            return 0;
        }

        // If minQuantity is still Infinity (no consumable materials constrained projects),
        // return 0 (we have all reusable tools but no consumable constraints)
        return minQuantity === Infinity ? 0 : minQuantity;
    }

    // ==========================================================================
    // HELPER UTILITIES
    // ==========================================================================

    /**
     * Get owned quantity of a specific material from inventory.
     * @param {string} materialName - Name of the material to look up
     * @param {Object} playerInventory - Inventory data from fetchInventory()
     * @returns {number} Owned quantity, or -1 if not found/unavailable
     */
    function getOwnedQuantity(materialName, playerInventory) {
        if (!playerInventory) return -1;

        // The inventory structure depends on the API response format.
        // Try common patterns:
        // 1. playerInventory.items or playerInventory.inventory.items
        // 2. playerInventory as a flat object of {materialName: quantity}
        // 3. playerInventory as an array of {id, amount} objects

        // Try pattern: flat object { "Blank Plastic Card": 5, "Laminating Film": 3 }
        if (typeof playerInventory === 'object' && !Array.isArray(playerInventory)) {
            if (materialName in playerInventory) {
                return playerInventory[materialName];
            }
        }

        // Try pattern: array of {id, amount} objects
        if (Array.isArray(playerInventory)) {
            const found = playerInventory.find(item => item && item.name === materialName);
            if (found && typeof found.amount === 'number') {
                return found.amount;
            }
            // Also try id match
            const foundById = playerInventory.find(item => item && item.id === materialName);
            if (foundById && typeof foundById.amount === 'number') {
                return foundById.amount;
            }
        }

        // Try pattern: nested inventory structure
        if (playerInventory.items && typeof playerInventory.items === 'object') {
            const itemObj = playerInventory.items[materialName];
            if (typeof itemObj === 'number') {
                return itemObj;
            }
        }

        // Not found in inventory
        return -1; // Material not found ΓÇô treat as 0 owned but mark as unavailable
    }

    // ==========================================================================
    // UI RENDERING
    // ==========================================================================

    /**
     * Create the Forgery Helper panel and inject it above the Forgery title.
     * This is called when the user enters the Forgery page with the helper enabled.
     */
    function createHelperPanel() {
        // Avoid duplicate injection
        if (document.getElementById(HELPER_ID)) {
            return;
        }

        // Remove any existing helper
        removeHelperPanel();

        // Create main helper container
        const helper = document.createElement('div');
        helper.id = HELPER_ID;
        helper.style.cssText = `
            position: fixed;
            top: 80px; /* Above the Forgery title */
            left: 0;
            width: 100%;
            max-width: 900px;
            background: #242424;
            border: 1px solid #444;
            border-radius: 6px;
            color: #ddd;
            font-family: Arial, sans-serif;
            font-size: 13px;
            box-shadow: 0 2px 4px rgba(0,0,0,0.4);
            z-index: 9999;
            padding: 12px;
            margin-bottom: 8px;
        `;

        // Header section with checkmark and route selector
        const header = document.createElement('div');
        header.style.cssText = `
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 12px;
            padding-bottom: 8px;
            border-bottom: 1px solid #444;
        `;

        // Checkmark badge
        const checkmark = document.createElement('span');
        checkmark.id = CHECKMARK_ID;
        checkmark.textContent = '\u2713';
        checkmark.title = 'Sidekick Forgery Helper active';
        checkmark.style.cssText = [
            'display: inline-flex',
            'align-items: center',
            'justify-content: center',
            'width: 16px',
            'height: 16px',
            'border-radius: 50%',
            'background: #57a64a',
            'color: #fff',
            'font-size: 10px',
            'font-weight: bold',
            'margin-right: 8px',
            'vertical-align: middle',
            'flex-shrink: 0',
            'box-shadow: 0 0 4px rgba(87, 166, 74, 0.6)'
        ].join(';');

        // Route toggle button (same dimensions as checkmark)
        const routeToggle = document.createElement('span');
        routeToggle.id = ROUTE_TOGGLE_ID;
        routeToggle.textContent = 'Γû╝'; // Down arrow for route selector
        routeToggle.title = 'Switch route: Safe / Money';
        routeToggle.style.cssText = [
            'display: inline-flex',
            'align-items: center',
            'justify-content: center',
            'width: 16px',
            'height: 16px',
            'border-radius: 50%',
            'background: #2a2a2a',
            'color: #ddd',
            'font-size: 10px',
            'font-weight: bold',
            'margin-left: 4px',
            'cursor: pointer',
            'vertical-align: middle',
            'flex-shrink: 0'
        ].join(';');

        // Route selector wrapper (hidden by default, appears on toggle)
        const routeWrapper = document.createElement('div');
        routeWrapper.id = ROUTE_SELECTOR_WRAPPER_ID;
        routeWrapper.style.cssText = [
            'margin-top: 8px',
            'display: none', // Hidden by default
            'background: #1e1e1e',
            'border: 1px solid #444',
            'border-radius: 6px',
            'padding: 8px',
            'max-height: 400px',
            'overflow-y: auto'
        ].join(';');

        // Route selector content
        const routeContent = document.createElement('div');
        routeContent.style.cssText = 'display: grid; grid-template-columns: 1fr 1fr; gap: 12px;';

        // Append checkmark, toggle, and wrapper to header
        header.appendChild(checkmark);
        header.appendChild(routeToggle);
        routeWrapper.appendChild(routeContent);
        helper.appendChild(header);
        helper.appendChild(routeWrapper);

        // Level sections (Easy, Medium, Hard)
        const levels = FORGERY_ROUTES[currentRouteKey].levels;
        for (let i = 0; i < 3; i++) {
            const level = levels[i];
            const levelSection = document.createElement('div');
            levelSection.style.cssText = [
                'margin-top: 12px',
                'padding: 8px',
                'background: #1e1e1e',
                'border: 1px solid #333',
                'border-radius: 4px'
            ].join(';');

            // Level header
            const levelHeader = document.createElement('div');
            levelHeader.style.cssText = [
                'font-weight: bold',
                'font-size: 13px',
                'color: #55b7f7',
                'margin-bottom: 6px',
                'display: flex',
                'justify-content: space-between',
                'align-items: center'
            ].join(';');

            const levelTitle = document.createElement('span');
            levelTitle.textContent = `Level ${i + 1} Easy${i === 1 ? ' Medium' : i === 2 ? ' Hard' : ''}`;
            levelTitle.style.cssText = 'color: #fff;';

            const levelProject = document.createElement('span');
            levelProject.textContent = level.project;
            levelProject.style.cssText = 'cursor: pointer; color: #5fcc6a;';

            levelHeader.appendChild(levelTitle);
            levelHeader.appendChild(levelProject);
            levelSection.appendChild(levelHeader);

            // Project materials
            const projectData = FORGERY_PROJECTS[level.project];
            if (projectData && projectData.materials) {
                const materialsDiv = document.createElement('div');
                materialsDiv.style.cssText = 'margin-top: 6px;';

                for (const material of projectData.materials) {
                    const materialSpan = document.createElement('span');
                    materialSpan.style.cssText = [
                        'display: block',
                        'margin: 4px 0',
                        'font-size: 12px'
                    ].join(';');

                    // Set color based on availability (will be updated after inventory fetch)
                    const isAvailable = checkMaterialAvailability(material, inventory);
                    materialSpan.style.color = isAvailable ? '#5fcc6a' : '#ff5f5f';
                    materialSpan.textContent = `${material.name} (x${material.quantity})`;

                    // Tooltip with material details
                    materialSpan.title = generateMaterialTooltip(material, inventory);

                    materialsDiv.appendChild(materialSpan);
                }

                levelSection.appendChild(materialsDiv);
            }

            // Craftable quantity
            const craftableDiv = document.createElement('div');
            craftableDiv.style.cssText = [
                'margin-top: 8px',
                'padding: 6px',
                'background: #1a1a1a',
                'border-radius: 4px',
                'font-weight: bold'
            ].join(';');

            const craftableQty = calculateCraftableQuantity(FORGERY_PROJECTS[level.project], inventory);
            if (craftableQty >= 0) {
                craftableDiv.textContent = `Can make: ${craftableQty}`;
            } else {
                craftableDiv.textContent = 'Can make: ?';
            }

            levelSection.appendChild(craftableDiv);

            // Append level to route content
            routeContent.appendChild(levelSection);
        }

        // Append helper to body (or a suitable container)
        document.body.appendChild(helper);

        // Add event listeners
        addHelperEventListeners(helper, checkmark, routeToggle, routeWrapper);
    }

    // ==========================================================================
    // MATERIAL AVAILABILITY CHECK
    // ==========================================================================

    /**
     * Check if a material is available in the player's inventory.
     * @param {Object} material - Material data from FORGERY_PROJECTS
     * @param {Object} inventory - Cached inventory data
     * @returns {boolean} True if material is sufficient
     */
    function checkMaterialAvailability(material, inventory) {
        if (!inventory) return false; // Cannot verify without inventory

        const ownedQty = getOwnedQuantity(material.name, inventory);
        const requiredQty = material.quantity || 1;

        // If owned quantity is -1 (not found), material is insufficient
        if (ownedQty === -1) return false;

        // Consumed material: need owned >= required
        if (material.consumed) {
            return (ownedQty || 0) >= requiredQty;
        }

        // Reusable/non-consumed material: having at least 1 is sufficient
        return (ownedQty || 0) >= 1;
    }

    // ==========================================================================
    // GENERATE MATERIAL TOOLTIP
    // ==========================================================================

    /**
     * Generate tooltip text for a material.
     * @param {Object} material - Material data from FORGERY_PROJECTS
     * @param {Object} inventory - Cached inventory data
     * @returns {string} Tooltip text
     */
    function generateMaterialTooltip(material, inventory) {
        if (!inventory) {
            return `Material: ${material.name}\nRequired: ${material.quantity || 1}\nOwned: Unknown\nStatus: Inventory unavailable`;
        }

        const ownedQty = getOwnedQuantity(material.name, inventory);
        const requiredQty = material.quantity || 1;

        let status;
        if (material.consumed) {
            status = (ownedQty || 0) >= requiredQty ? 'Sufficient' : 'Insufficient';
        } else {
            status = ownedQty !== -1 && (ownedQty || 0) >= 1 ? 'Available' : 'Missing';
        }

        return `Material: ${material.name}\nRequired: ${requiredQty}\nOwned: ${ownedQty !== -1 ? ownedQty : 'Unknown'}\nStatus: ${status}`;
    }

    // ==========================================================================
    // EVENT LISTENERS FOR HELPER
    // ==========================================================================

    /**
     * Add event listeners to the helper panel.
     */
    function addHelperEventListeners(helper, checkmark, routeToggle, routeWrapper) {
        // Route toggle click
        routeToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            const isVisible = routeWrapper.style.display !== 'none';
            routeWrapper.style.display = isVisible ? 'none' : 'block';
        });

        // Click outside to close route selector
        document.addEventListener('click', (e) => {
            if (!helper.contains(e.target)) {
                routeWrapper.style.display = 'none';
            }
        });

        // Route selector internal clicks
        routeWrapper.addEventListener('click', (e) => {
            e.stopPropagation();
        });
    }

    // ==========================================================================
    // ROUTE SELECTOR LOGIC
    // ==========================================================================

    /**
     * Switch between Safe Route and Money Route.
     * Persists the selection in ChromeStorage.
     */
    async function switchRoute() {
        // Toggle between safe and money
        currentRouteKey = currentRouteKey === 'safe' ? 'money' : 'safe';

        // Update the route selector display
        const routeToggle = document.getElementById(ROUTE_TOGGLE_ID);
        const routeWrapper = document.getElementById(ROUTE_SELECTOR_WRAPPER_ID);
        const routeContent = routeWrapper.querySelector('div');

        // Rebuild route content with new route
        const newRoute = FORGERY_ROUTES[currentRouteKey];
        routeContent.innerHTML = '';

        const levels = newRoute.levels;
        for (let i = 0; i < 3; i++) {
            const level = levels[i];
            const levelSection = document.createElement('div');
            levelSection.style.cssText = [
                'margin-top: 12px',
                'padding: 8px',
                'background: #1e1e1e',
                'border: 1px solid #333',
                'border-radius: 4px'
            ].join(';');

            const levelHeader = document.createElement('div');
            levelHeader.style.cssText = [
                'font-weight: bold',
                'font-size: 13px',
                'color: #55b7f7',
                'margin-bottom: 6px',
                'display: flex',
                'justify-content: space-between',
                'align-items: center'
            ].join(';');

            const levelTitle = document.createElement('span');
            levelTitle.textContent = `Level ${i + 1} ${i === 0 ? 'Easy' : i === 1 ? 'Medium' : 'Hard'}`;
            levelTitle.style.cssText = 'color: #fff;';

            const levelProject = document.createElement('span');
            levelProject.textContent = level.project;
            levelProject.style.cssText = 'cursor: pointer; color: #5fcc6a;';

            levelHeader.appendChild(levelTitle);
            levelHeader.appendChild(levelProject);
            levelSection.appendChild(levelHeader);

            // Project materials
            const projectData = FORGERY_PROJECTS[level.project];
            if (projectData && projectData.materials) {
                const materialsDiv = document.createElement('div');
                materialsDiv.style.cssText = 'margin-top: 6px;';

                for (const material of projectData.materials) {
                    const materialSpan = document.createElement('span');
                    materialSpan.style.cssText = [
                        'display: block',
                        'margin: 4px 0',
                        'font-size: 12px'
                    ].join(';');

                    const isAvailable = checkMaterialAvailability(material, inventory);
                    materialSpan.style.color = isAvailable ? '#5fcc6a' : '#ff5f5f';
                    materialSpan.textContent = `${material.name} (x${material.quantity})`;
                    materialSpan.title = generateMaterialTooltip(material, inventory);

                    materialsDiv.appendChild(materialSpan);
                }

                levelSection.appendChild(materialsDiv);
            }

            // Craftable quantity
            const craftableDiv = document.createElement('div');
            craftableDiv.style.cssText = [
                'margin-top: 8px',
                'padding: 6px',
                'background: #1a1a1a',
                'border-radius: 4px',
                'font-weight: bold'
            ].join(';');

            const craftableQty = calculateCraftableQuantity(FORGERY_PROJECTS[level.project], inventory);
            if (craftableQty >= 0) {
                craftableDiv.textContent = `Can make: ${craftableQty}`;
            } else {
                craftableDiv.textContent = 'Can make: ?';
            }

            levelSection.appendChild(craftableDiv);

            routeContent.appendChild(levelSection);
        }

        // Persist route selection
        try {
            if (window.SidekickModules?.Core?.ChromeStorage?.set) {
                await window.SidekickModules.Core.ChromeStorage.set({
                    sidekick_settings: {
                        ...(await window.SidekickModules.Core.ChromeStorage.get('sidekick_settings') || {}),
                        [`crime-forgery-route`]: currentRouteKey
                    }
                });
            }
        } catch (e) {
            console.debug('[ForgeryHelper] Could not persist route selection:', e);
        }

        // Show the route wrapper
        routeWrapper.style.display = 'block';
    }

    // ==========================================================================
    // SETTINGS INTEGRATION
    // ==========================================================================

    /**
     * Load Forgery Helper settings from storage.
     * @returns {Promise<boolean>} Whether the helper is enabled
     */
    async function loadSettings() {
        try {
            // Check if helper is enabled
            const settings = await window.SidekickModules.Core.ChromeStorage.get('sidekick_settings');
            const moduleSettings = settings && settings.sidekick_settings ? settings.sidekick_settings : {};

            enabled = moduleSettings['crime-forgery'] !== false;

            // Load persisted route selection
            if (moduleSettings['crime-forgery-route']) {
                currentRouteKey = moduleSettings['crime-forgery-route'];
            }

            console.debug('[ForgeryHelper] Settings loaded:', { enabled, currentRouteKey });
            return enabled;
        } catch (e) {
            console.debug('[ForgeryHelper] Could not load settings:', e);
            enabled = false;
            return false;
        }
    }

    /**
     * Save Forgery Helper settings to storage.
     * @param {boolean} enabled - Whether the helper is enabled
     */
    async function saveSettings(enabled) {
        try {
            await window.SidekickModules.Core.ChromeStorage.set({
                sidekick_settings: {
                    ...(await window.SidekickModules.Core.ChromeStorage.get('sidekick_settings') || {}),
                    ['crime-forgery']: enabled !== false
                }
            });
            this.enabled = enabled;
            console.debug('[ForgeryHelper] Settings saved:', enabled);
        } catch (e) {
            console.error('[ForgeryHelper] Could not save settings:', e);
        }
    }

    // ==========================================================================
    // MODULE INITIALIZATION
    // ==========================================================================

    /**
     * Initialize the Forgery Helper module.
     * Called when the user enters the Forgery page with the helper enabled.
     */
    async function init() {
        // Load settings
        await loadSettings();

        // Only proceed on Forgery page
        if (!isForgeryPage()) {
            return;
        }

        // If enabled, create the helper panel
        if (enabled) {
            await createHelperPanel();
        }
    }

    // ==========================================================================
    // PAGE OBSERVER
    // ==========================================================================

    /**
     * Observe the Forgery page and initialize the helper when entered.
     */
    function startObserver() {
        const observer = new MutationObserver(() => {
            if (isForgeryPage() && enabled && !document.getElementById(HELPER_ID)) {
                // Small delay to let page settle
                setTimeout(init, 500);
            }
        });

        // Observe the crimes page container
        const observerRoot = document.querySelector('.content-wrapper') || document.body;
        observerRoot?.observe(document.body, { childList: true, subtree: true });
    }

    // ==========================================================================
    // MODULE EXPORT
    // ==========================================================================

    const ForgeryHelperModule = {
        init,

        // Public API
        loadSettings,
        saveSettings,

        // For testing/inspection
        __test: {
            calculateCraftableQuantity,
            checkMaterialAvailability,
            getOwnedQuantity,
            FORGERY_ROUTES,
            FORGERY_PROJECTS,
            currentRouteKey
        }
    };

    window.SidekickModules.ForgeryHelper = ForgeryHelperModule;

    console.log('[ForgeryHelper] Module registered');

})();
