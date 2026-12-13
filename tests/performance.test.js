const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const runtimeSource = fs.readFileSync(path.join(root, 'royal-runtime.js'), 'utf8');
const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const themeSource = fs.readFileSync(path.join(root, 'theme-switch.js'), 'utf8');
const mobileSource = fs.readFileSync(path.join(root, 'mobile-shell.js'), 'utf8');
const styleSource = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const noirSource = fs.readFileSync(path.join(root, 'glass-noir.css'), 'utf8');
const insightSource = fs.readFileSync(path.join(root, 'royal-insight.js'), 'utf8');
const mobileAdminRoot = path.join(root, 'AdminPhone');
const mobileAdminApp = fs.readFileSync(path.join(mobileAdminRoot, 'app.js'), 'utf8');
const mobileAdminHtml = fs.readFileSync(path.join(mobileAdminRoot, 'index.html'), 'utf8');
const mobileAdminShell = fs.readFileSync(path.join(mobileAdminRoot, 'mobile-shell.js'), 'utf8');
const glassMotionSource = fs.readFileSync(path.join(root, 'glass-motion.js'), 'utf8');
const mobileAdminStyle = fs.readFileSync(path.join(mobileAdminRoot, 'style.css'), 'utf8');
const loginSource = fs.readFileSync(path.join(root, 'royal-login.js'), 'utf8');
const loginStyle = fs.readFileSync(path.join(root, 'royal-login.css'), 'utf8');
const mobileLoginSource = fs.readFileSync(path.join(mobileAdminRoot, 'royal-login.js'), 'utf8');
const mobileLoginStyle = fs.readFileSync(path.join(mobileAdminRoot, 'royal-login.css'), 'utf8');

function loadRuntime() {
    const elements = [];
    const context = {
        module: { exports: {} },
        document: {
            createElement(tag) {
                return { tagName: tag, remove() {} };
            },
            head: { appendChild(element) { elements.push(element); } }
        },
        setTimeout,
        clearTimeout
    };
    vm.runInNewContext(runtimeSource, context);
    return { runtime: context.module.exports, elements, context };
}

function extractFunction(name) {
    const start = appSource.indexOf('window.' + name + ' = ');
    assert.notEqual(start, -1, name + ' must exist');
    const end = appSource.indexOf('\n};', start);
    assert.notEqual(end, -1, name + ' must have a complete body');
    return appSource.slice(start, end + 3);
}

function extractMobileFunction(name) {
    const start = mobileAdminApp.indexOf('window.' + name + ' = ');
    assert.notEqual(start, -1, name + ' must exist');
    const end = mobileAdminApp.indexOf('\n};', start);
    assert.notEqual(end, -1, name + ' must have a complete body');
    return mobileAdminApp.slice(start, end + 3);
}

function extractMobileConst(name) {
    const start = mobileAdminApp.indexOf('const ' + name + ' = ');
    assert.notEqual(start, -1, name + ' must exist');
    const end = mobileAdminApp.indexOf('\n};', start);
    assert.notEqual(end, -1, name + ' must have a complete body');
    return mobileAdminApp.slice(start, end + 3);
}

function extractInsightFunction(name) {
    const start = insightSource.indexOf('    function ' + name + '(');
    assert.notEqual(start, -1, name + ' must exist');
    const end = insightSource.indexOf('\n    }', start);
    assert.notEqual(end, -1, name + ' must have a complete body');
    return insightSource.slice(start, end + 6);
}

test('renderRows performs one DOM assignment', () => {
    const { runtime } = loadRuntime();
    let assignments = 0;
    const tbody = { _html: '', set innerHTML(value) { assignments++; this._html = value; }, get innerHTML() { return this._html; } };
    runtime.renderRows(tbody, ['<tr><td>1</td></tr>', '<tr><td>2</td></tr>']);
    assert.equal(assignments, 1);
    assert.equal(tbody.innerHTML, '<tr><td>1</td></tr><tr><td>2</td></tr>');
});

test('runtime stays global when Electron exposes CommonJS globals', () => {
    const { runtime, context } = loadRuntime();
    assert.equal(context.RoyalRuntime, runtime);
    assert.equal(vm.runInContext('globalThis.RoyalRuntime', context), runtime);
});

test('debounce keeps only the latest call and can be cancelled', async () => {
    const { runtime } = loadRuntime();
    const calls = [];
    const debounced = runtime.debounce(value => calls.push(value), 20);
    debounced('first');
    debounced('second');
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.deepEqual(calls, ['second']);
    debounced('cancelled');
    debounced.cancel();
    await new Promise(resolve => setTimeout(resolve, 35));
    assert.deepEqual(calls, ['second']);
});

test('deferred script and stylesheet requests are cached', async () => {
    const { runtime, elements } = loadRuntime();
    const firstScript = runtime.loadScript('https://example.test/library.js');
    const secondScript = runtime.loadScript('https://example.test/library.js');
    assert.equal(firstScript, secondScript);
    assert.equal(elements.length, 1);
    elements[0].onload();
    await firstScript;

    const firstStyle = runtime.loadStylesheet('https://example.test/fonts.css');
    const secondStyle = runtime.loadStylesheet('https://example.test/fonts.css');
    assert.equal(firstStyle, secondStyle);
    assert.equal(elements.length, 2);
    elements[1].onload();
    await firstStyle;
});

test('invoice list keeps filtering and exact row actions', () => {
    const rows = [];
    const inputs = { 'inv-date-filter': { value: '2026-11-25' }, 'inv-search-text': { value: 'أحمد' } };
    const invoices = [
        { id: 'ROYAL-1', dailyNumber: 1, date: '2026-11-25', timestamp: new Date('2026-11-25T10:00:00').getTime(), type: 'cash', total: 1000, customer: { name: 'أحمد' } },
        { id: 'ROYAL-2', dailyNumber: 2, date: '2026-11-25', timestamp: new Date('2026-11-25T11:00:00').getTime(), type: 'active', total: 2000, customer: { name: 'سارة' } },
        { id: 'ROYAL-3', dailyNumber: 3, date: '2026-11-24', timestamp: new Date('2026-11-24T12:00:00').getTime(), type: 'cash', total: 3000, customer: { name: 'أحمد' } }
    ];
    const context = {
        window: { RoyalRuntime: { renderRows(tbody, values) { rows.push(...values); } } },
        renderRows(tbody, values) { rows.push(...values); },
        document: { getElementById(id) { return inputs[id] || { style: {} }; } },
        localData: { invoices },
        getRealTime() { return { date: '2026-11-25' }; },
        money(value) { return String(value); }
    };
    context.window.escapeHTML = value => String(value);
    context.window.escapeJS = value => JSON.stringify(String(value ?? ''));
    context.window.viewInvoice = () => {};
    context.window.editInvoice = () => {};
    context.window.deleteInvoice = () => {};
    vm.createContext(context);
    vm.runInContext(extractFunction('openPreviousInvoices'), context);
    context.window.openPreviousInvoices();
    assert.equal(rows.length, 1);
    assert.match(rows[0], /<td>أحمد<\/td>/);
    assert.doesNotMatch(rows[0], /<td>ROYAL-1<\/td>/);
    assert.match(rows[0], /window\.viewInvoice\("ROYAL-1"\)/);
    assert.match(rows[0], /window\.editInvoice/);
    assert.match(rows[0], /window\.deleteInvoice/);
});

test('mobile previous invoices show customer names without mutating source order', () => {
    let html = '';
    const tbody = { set innerHTML(value) { html = value; }, get innerHTML() { return html; } };
    const invoices = [
        { id: 'INV-OLD', date: '2026-11-30', timestamp: new Date('2026-11-30T09:00:00').getTime(), type: 'cash', total: 1000, customer: { name: 'زبون قديم' } },
        { id: 'INV-NEW', date: '2026-11-30', timestamp: new Date('2026-11-30T10:00:00').getTime(), type: 'cash', total: 2000, customer: { name: 'زبون جديد' } }
    ];
    const context = {
        window: {
            decodeText: value => String(value ?? ''),
            plainText: value => String(value ?? ''),
            escapeHTML: value => String(value),
            viewInvoice() {}, editInvoice() {}, deleteInvoice() {}
        },
        document: { getElementById(id) {
            if (id === 'invoices-list-body') return tbody;
            if (id === 'inv-date-filter') return { value: '' };
            if (id === 'inv-search-text') return { value: '' };
            return { style: {} };
        } },
        localData: { invoices },
        getRealTime: () => ({ date: '2026-11-30' })
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('openPreviousInvoices'), context);
    context.window.openPreviousInvoices();
    assert.match(html, /زبون جديد/);
    assert.doesNotMatch(html, /<td>INV-NEW<\/td>/);
    assert.equal(invoices[0].id, 'INV-OLD');
    assert.match(mobileAdminHtml, /<th>اسم الزبون<\/th><th>النوع<\/th>/);
});

test('mobile partner transactions use canonical server-adjusted date and time', () => {
    const inputs = {
        'partner-tx-account': { value: 'شريك' },
        'partner-tx-amount': { value: '1200' },
        'partner-tx-reason': { value: 'إيداع' },
        'admin-screen': { classList: { contains: () => false } }
    };
    const context = {
        window: { logAction() {}, closeModals() {}, showAlert() {}, updateAdminDashboard() {} },
        document: {
            querySelector: () => ({ value: 'إيداع' }),
            getElementById: id => inputs[id]
        },
        localData: { partnerTx: [] },
        database: {},
        ref: (db, pathName) => pathName,
        set(target, value) { context.localData.partnerTx.push(value); },
        getRealTime: () => ({ timestamp: 123, date: '2026-11-30', time: '10:30' })
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('savePartnerTx'), context);
    context.window.savePartnerTx();
    assert.equal(context.localData.partnerTx[0].date, '2026-11-30');
    assert.equal(context.localData.partnerTx[0].time, '10:30');
    assert.equal(context.localData.partnerTx[0].timestamp, 123);
});

test('mobile payment matching never reuses a recycled daily invoice number', () => {
    const context = {};
    vm.createContext(context);
    vm.runInContext(extractMobileConst('paymentMatchesInvoice') + '\nthis.matches = paymentMatchesInvoice;', context);
    const invoice = { id: 'INV-NEW', dailyNumber: 1 };
    assert.equal(context.matches({ details: 'فاتورة رقم 1', dailyNumber: 1 }, invoice), false);
    assert.equal(context.matches({ invoiceId: 'INV-NEW', details: '' }, invoice), true);
    assert.equal(context.matches({ allocations: [{ invoiceId: 'INV-NEW' }] }, invoice), true);
});

test('active orders keep search highlighting and open pickup from the row', () => {
    const rows = [];
    const context = {
        window: { RoyalRuntime: { renderRows(tbody, values) { rows.push(...values); } } },
        renderRows(tbody, values) { rows.push(...values); },
        document: { getElementById(id) {
            if (id === 'active-orders-body') return {};
            return id === 'active-search-text' ? { value: 'أحمد' } : null;
        } },
        localData: { invoices: [
            { id: 'ROYAL-A', dailyNumber: 10, timestamp: 1, type: 'active', total: 1000, customer: { name: 'أحمد', phone: '0770', remaining: 500, paid: 500 } },
            { id: 'ROYAL-B', dailyNumber: 11, timestamp: 2, type: 'active', total: 2000, customer: { name: 'سارة', phone: '0780', remaining: 2000, paid: 0 } }
        ] },
        asText(value) { return value === null || value === undefined ? '' : String(value); },
        money(value) { return String(value); }
    };
    context.window.confirmPickup = () => {};
    context.window.escapeHTML = value => String(value);
    context.window.escapeJS = value => JSON.stringify(String(value ?? ''));
    context.window.viewInvoice = () => {};
    context.window.editInvoice = () => {};
    context.window.deleteInvoice = () => {};
    vm.createContext(context);
    vm.runInContext(extractFunction('renderActiveOrders'), context);
    context.window.renderActiveOrders();
    assert.equal(rows.length, 1);
    assert.match(rows[0], /data-order-id="ROYAL-A"/);
    assert.doesNotMatch(rows[0], /window\.confirmPickup/);
    assert.match(rows[0], /window\.viewInvoice/);
    assert.match(rows[0], /window\.editInvoice/);
    assert.match(rows[0], /window\.deleteInvoice/);
    assert.match(rows[0], /<span style="background-color/);
});

test('active order row clicks open pickup without hijacking row actions', () => {
    for (const extract of [extractFunction, extractMobileFunction]) {
        const picked = [];
        const row = { dataset: { orderId: 'ROYAL-A' } };
        const context = { window: { confirmPickup(id) { picked.push(id); } } };
        vm.createContext(context);
        vm.runInContext(extract('handleActiveOrderClick'), context);
        context.window.handleActiveOrderClick({ target: { closest(selector) { return selector.startsWith('#active-orders-body') ? row : null; } } });
        context.window.handleActiveOrderClick({ target: { closest(selector) { return selector.startsWith('#active-orders-body') ? row : {}; } } });
        assert.deepEqual(picked, ['ROYAL-A']);
    }
    const mobileRows = extractMobileFunction('renderActiveOrders');
    assert.match(mobileRows, /data-order-id=/);
    assert.doesNotMatch(mobileRows, /onclick="window\.confirmPickup/);
});

test('operational costs are removed while expenses remain the only cost source', () => {
    assert.doesNotMatch(appSource, /operatingCosts|addOperatingCost/);
    assert.doesNotMatch(html, /التكاليف التشغيلية|التكاليف الثابتة|admin-costs|cost-name|cost-amount/);
    assert.doesNotMatch(mobileSource, /onclick\*="costs"/);
    assert.match(appSource, /localData\.expenses/);
    assert.match(appSource, /let netProfit = \(totalSalesCash \+ totalSalesElectronic\) - totalExpenses;/);
});

test('large modal close controls and order scrolling stay stable', () => {
    assert.match(noirSource, /#modal-active-orders \.noir-modal-close/);
    assert.match(noirSource, /scrollbar-gutter: stable/);
    assert.match(mobileSource, /#modal-active-orders \.m-sheet-x/);
    assert.match(mobileSource, /if \(dy <= 0\)/);
    assert.doesNotMatch(mobileSource, /dy \*= 0\.25/);
    assert.match(styleSource, /\.active-orders-table-wrapper \{ overflow: visible !important; \}/);
    const boot = mobileSource.slice(mobileSource.indexOf('function boot()'), mobileSource.indexOf("if (document.readyState"));
    const mount = mobileSource.slice(mobileSource.indexOf('function mount()'), mobileSource.indexOf('function splash()'));
    assert.match(boot, /observeSheets\(\);/);
    assert.ok(boot.indexOf('observeSheets();') < boot.indexOf('watchAdminOpen();'));
    assert.doesNotMatch(mount, /observeSheets\(\);/);
});

test('checkout wording keeps printing under the existing auto-print toggle', () => {
    for (const markup of [html, mobileAdminHtml]) {
        assert.match(markup, /العربون المدفوع الآن \(د\.ع\)<\/label>/);
        assert.match(markup, /onclick="window\.confirmOrder\(\)">حفظ الطلب<\/button>/);
        assert.doesNotMatch(markup, /حفظ الطلب وطباعة|الافتراضي صفر/);
    }
    assert.match(html, /id="auto-print" checked/);
});

test('every inline window handler exists in its application scripts', () => {
    const apps = [
        ['desktop', html, [appSource, runtimeSource, themeSource, mobileSource, insightSource]],
        ['mobile admin', mobileAdminHtml, [mobileAdminApp, mobileAdminShell, insightSource]]
    ];
    for (const [label, markup, sources] of apps) {
        const definitions = new Set();
        for (const source of sources) {
            for (const match of source.matchAll(/window\.([A-Za-z_$][\w$]*)\s*=/g)) definitions.add(match[1]);
        }
        for (const match of markup.matchAll(/on(?:click|change|input|keyup|submit)="([^"]*)"/g)) {
            for (const reference of match[1].matchAll(/window\.([A-Za-z_$][\w$]*)\s*\(/g)) {
                assert.ok(definitions.has(reference[1]), label + ' missing window.' + reference[1]);
            }
        }
    }
});

test('startup keeps heavy assets deferred and PNG fallback available', () => {
    assert.doesNotMatch(html, /<script[^>]+fabric\.min\.js/gi);
    assert.doesNotMatch(html, /family=Tajawal/gi);
    assert.match(html, /<script src="royal-runtime\.js"><\/script>/);
    assert.doesNotMatch(runtimeSource, /https:\/\/(?:cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net)/);
    assert.ok(fs.existsSync(path.join(root, 'vendor/fonts/studio-fonts.css')));
    assert.ok(fs.existsSync(path.join(root, 'bg.png')));
    assert.ok(fs.existsSync(path.join(root, 'bg.webp')));
    const bgFiles = themeSource.match(/var BG_FILES = \[([^\]]+)\]/)[1];
    assert.ok(bgFiles.indexOf('bg.webp') < bgFiles.indexOf('bg.png'));
    assert.match(themeSource, /applyBg\('bg\.webp'\)/);
});

test('mobile admin removes operating costs without deleting cloud history', () => {
    for (const source of [mobileAdminApp, mobileAdminHtml, mobileAdminShell, mobileAdminStyle]) {
        assert.doesNotMatch(source, /operatingCosts|totalCosts|admin-month-costs|التكاليف الثابتة|التكاليف التشغيلية|تكلف/);
    }
    assert.match(mobileAdminApp, /localData\.expenses/);
    assert.match(mobileAdminApp, /update\(ref\(window\.db \|\| database, 'royal_data'\), resetData\)/);
    assert.match(mobileAdminHtml, /app\.js\?v=20261130g/);
    assert.match(mobileAdminHtml, /mobile-shell\.js\?v=20261130h/);
    assert.match(mobileAdminHtml, /royal-login\.js\?v=20261130g/);
    assert.match(mobileAdminHtml, /royal-login\.css\?v=20261130i/);
    assert.doesNotMatch(mobileAdminHtml, /https:\/\/(?:cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net)/);
    assert.doesNotMatch(mobileAdminApp, /https:\/\/(?:cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net)/);
    assert.doesNotMatch(mobileAdminStyle, /@import\s+url\(['"]?https?:/);
    for (const asset of ['vendor/fontawesome/css/all.min.css', 'vendor/fonts/cairo.css', 'vendor/fonts/mobile-display.css', 'vendor/fonts/inter.css', 'vendor/fonts/ui-fonts.css', 'vendor/fonts/studio-fonts.css', 'vendor/fabric.min.js', 'vendor/Sortable.min.js', 'royal-login.js', 'royal-login.css']) {
        assert.ok(fs.existsSync(path.join(mobileAdminRoot, asset)), asset);
    }
});

test('mobile bento counts each delivered order once on its delivery day', () => {
    const values = {};
    const context = {
        window: { royalDayKeyView() { return '2026-11-30'; }, royalBentoQuiet: true },
        localData: {
            invoices: [
                { id: 'ACTIVE', type: 'active', date: '2026-11-30', items: [{ qty: 2 }] },
                { id: 'CASH', type: 'cash', date: '2026-11-30', items: [{ qty: 3 }] },
                { id: 'ELECTRONIC', type: 'electronic', date: '2026-11-29', items: [{ qty: 4 }] },
                { id: 'SAME-DAY', type: 'archived', date: '2026-11-30', items: [{ qty: 5 }] },
                { id: 'LATER', type: 'archived', date: '2026-11-29', items: [{ qty: 6 }] },
                { id: 'LEGACY', type: 'archived', date: '2026-11-29', items: [{ qty: 7 }] }
            ],
            logs: [
                { type: 'تسليم طلب', date: '2026-11-30', snapshot: { id: 'SAME-DAY', items: [{ qty: 5 }] } },
                { type: 'تسليم طلب', date: '2026-11-30', snapshot: { id: 'SAME-DAY', items: [{ qty: 5 }] } },
                { type: 'تسليم طلب (VIP)', date: '2026-11-30', snapshot: { id: 'LATER', items: [{ qty: 6 }] } }
            ]
        },
        document: { getElementById(id) { return values[id] || (values[id] = { innerText: '', style: {} }); } },
        setTimeout
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('updateBentoBox'), context);
    context.window.updateBentoBox();
    assert.equal(values['bento-current-pieces'].innerText, '2');
    assert.equal(values['bento-entered-today'].innerText, '10');
    assert.equal(values['bento-finished-today'].innerText, '14');
    assert.equal(values['bento-month-finished'].innerText, '25');
});

test('desktop and mobile share the numeric keypad login with physical keyboard support', () => {
    assert.match(html, /royal-login\.css/);
    assert.match(html, /royal-login\.js/);
    assert.match(mobileAdminHtml, /royal-login\.css\?v=20261130i/);
    assert.match(mobileAdminHtml, /royal-login\.js\?v=20261130g/);
    assert.equal(loginSource, mobileLoginSource);
    assert.equal(loginStyle, mobileLoginStyle);
    assert.match(loginSource, /input\.readOnly = false/);
    assert.doesNotMatch(loginSource, /input\.readOnly = true/);
    assert.match(loginSource, /input\.addEventListener\('keydown'/);
    assert.match(loginSource, /\^\[0-9\]\$\/\.test\(e\.key\)/);
    assert.match(loginSource, /e\.key === 'Backspace'/);
    assert.match(loginSource, /pad\.innerHTML = \['1', '2', '3'/);
    assert.match(loginSource, /lockSubmit\(input, shell\)/);
    assert.match(loginSource, /await window\.checkAdminPassword\(\)/);
    assert.match(loginSource, /window\.royalLoginPresent = true/);
    assert.match(loginSource, /window\.openAdminScreen/);
    /* خفة الشاشة: لا نسخة من البطاقة، ولا لوحة رسم، ولا حلقة إطار دائمة */
    assert.doesNotMatch(loginSource, /cloneNode\(/);
    assert.doesNotMatch(loginSource, /getContext\(/);
    assert.doesNotMatch(loginSource, /globalCompositeOperation/);
    assert.doesNotMatch(loginSource, /function (spring|paintGlide|makeStage|burst|runUnlockFx|makeClock)\b/);
    assert.match(loginStyle, /html\.royal-login #modal-admin-login\.m-lock-screen/);
    assert.match(loginStyle, /html\.royal-login \.m-pad/);
    /* السمة تُقرأ من النظام: ذهبي، زجاجي رصاصي/أبيض، ونهار الجوال */
    assert.match(loginStyle, /\[data-theme="gold"\]/);
    assert.match(loginStyle, /\[data-theme="noir"\]/);
    assert.match(loginStyle, /body\.rg-light/);
    assert.match(loginStyle, /--lk-flow: var\(--gold-gradient/);
    /* جسر الرموز داخل القفل: أوراق النظام ترسم نصوص .modal-content من
       --text-white، ومن غير الجسر يبيضّ الحبر فوق زجاج السمة الرصاصية */
    assert.match(loginStyle, /--text-white: var\(--lk-text\);/);
    assert.match(loginStyle, /--text-gray: var\(--lk-muted\);/);
    assert.match(loginStyle, /--gold-gradient: var\(--lk-flow\);/);
    assert.match(loginStyle, /html\.royal-login #modal-admin-login \.m-otp b \{ color: var\(--lk-text\); \}/);
    assert.match(loginStyle, /html\.royal-login #modal-admin-login \.m-pad button > span \{ color: inherit; \}/);
    /* لا غباش خلف البطاقة ولا مشهد يتحرك بلا نهاية */
    assert.match(loginStyle, /backdrop-filter: none !important/);
    assert.doesNotMatch(loginStyle, /backdrop-filter:\s*(?!none|-webkit-none)[a-z(]/i);
    assert.doesNotMatch(loginStyle, /animation:[^;]*infinite[^;]*(scene|motes|neon)/i);
    assert.match(html, /id="modal-admin-login"[^>]*data-shared-login="1"/);
    assert.match(mobileAdminHtml, /id="modal-admin-login"[^>]*data-shared-login="1"/);
    assert.doesNotMatch(html, /royal-login\.css\?v=(?!20261130g)/);
});

test('legacy password migration resets only non-numeric cloud values', async () => {
    function extractAsyncFunction(source, name) {
        const start = source.indexOf('async function ' + name + '(');
        assert.notEqual(start, -1, name + ' must exist');
        const end = source.indexOf('\n}', start);
        assert.notEqual(end, -1, name + ' must have a complete body');
        return source.slice(start, end + 2);
    }
    for (const source of [appSource, mobileAdminApp]) {
        const writes = [];
        const remembered = [];
        const context = {
            NUMERIC_ADMIN_PASSWORD: '2003',
            database: {},
            ref: (db, pathName) => pathName,
            set: async (pathName, value) => writes.push([pathName, value]),
            rememberAdminPassword: async value => remembered.push(value)
        };
        vm.createContext(context);
        vm.runInContext(extractAsyncFunction(source, 'reconcileNumericAdminPassword'), context);
        assert.equal(await context.reconcileNumericAdminPassword('ahmed2003'), '2003');
        assert.deepEqual(writes, [['royal_data/settings/password', '2003']]);
        assert.deepEqual(remembered, ['2003']);
        writes.length = 0;
        remembered.length = 0;
        assert.equal(await context.reconcileNumericAdminPassword('4321'), '4321');
        assert.equal(await context.reconcileNumericAdminPassword(''), '');
        assert.equal(writes.length, 0);
        assert.equal(remembered.length, 0);
    }
    assert.match(appSource, /password: NUMERIC_ADMIN_PASSWORD/);
    assert.doesNotMatch(appSource, /password: "ahmed2003"/);
    assert.match(appSource, /if \(!\/\^\\d\{4\}\$\/\.test\(newP\)\)/);
    assert.match(mobileAdminApp, /if \(!\/\^\\d\{4\}\$\/\.test\(newP\)\)/);
});

test('mobile admin password verification supports cached offline login without a default fallback', () => {
    assert.match(mobileAdminApp, /const ADMIN_PASSWORD_HASH_KEY = 'royal_admin_password_hash_v1'/);
    assert.match(mobileAdminApp, /async function verifyAdminPassword\(value, options\)/);
    assert.match(mobileAdminApp, /if \(!cloudReachable && !localStorage\.getItem\(ADMIN_PASSWORD_HASH_KEY\)\) return null;/);
    assert.match(mobileAdminApp, /window\.checkAdminPassword = async/);
    assert.match(mobileAdminApp, /await rememberAdminPassword\(newP\)/);
    assert.doesNotMatch(mobileAdminApp, /const realPassword = \/\^\\d\{4\}\$\/\.test\(cloudPass\) \? cloudPass : "2003"/);
});

test('unlock hands off to admin without a blocking cloud wait or a stalled dashboard', () => {
    for (const source of [appSource, mobileAdminApp]) {
        /* التوكن المحلي مقدَّم على الشبكة، وتغيير الرمز وحده يسأل السحابة */
        assert.match(source, /if \(!opts\.preferCloud && localStorage\.getItem\(ADMIN_PASSWORD_HASH_KEY\)\)/);
        assert.match(source, /verifyAdminPassword\(oldP, \{ preferCloud: true \}\)/);
        assert.match(source, /verified = await verifyAdminPassword\(inputPass\)/);
        /* الفتح دالة واحدة، واللوحة تُرسم بعد إطار لا في قمة الحركة */
        assert.match(source, /window\.openAdminScreen = \(\) => \{/);
        assert.match(source, /requestAnimationFrame\(\(\) => setTimeout\(\(\) => \{/);
        assert.match(source, /if \(!window\.royalLoginPresent\) window\.openAdminScreen\(\)/);
        assert.doesNotMatch(source, /document\.getElementById\('admin-screen'\)\.classList\.add\('active-screen'\);\s*document\.getElementById\('admin-password'\)\.value = '';\s*window\.updateAdminDashboard\(\)/);
    }
    /* شاشة القفل تُستثنى من إطار الزجاج وحركة النوافذ: لا التفاف ولا إعادة إظهار */
    assert.match(glassMotionSource, /function isSharedLock\(ov\) \{ return ov\.id === 'modal-admin-login'; \}/);
    assert.match(glassMotionSource, /if \(isSharedLock\(ov\)\) return;/);
    /* طبقة الجوال على الكمبيوتر لا تبني قفلاً ثانياً ولا مراقبين دائمين */
    assert.match(mobileSource, /modal\.dataset\.sharedLogin === '1'/);
    assert.match(mobileAdminShell, /const lockShowing = \(\) =>/);
    assert.doesNotMatch(mobileAdminShell, /document\.querySelector\('\.m-lk-fx'\)/);
    assert.match(mobileAdminShell, /if \(lastEnter\.page === page && Date\.now\(\) - lastEnter\.at < 500\) return;/);
    /* أول تركيب للوحة الجوال يُدفع مهمةً بعد فتح الأدمن، فلا يسدّ إطار تلاشي القفل؛
       والإغلاق والفتحات التالية تبقى فورية */
    for (const shell of [mobileSource, mobileAdminShell]) {
        assert.match(shell, /let pending = false;\n\s*const sync = \(\) => \{\n\s*if \(!admin\.classList\.contains\('active-screen'\) \|\| state\.started\) \{ run\(\); return; \}/);
        assert.match(shell, /setTimeout\(\(\) => \{ pending = false; run\(\); \}, 0\);/);
        assert.match(shell, /new MutationObserver\(sync\)\.observe\(admin, \{ attributes: true, attributeFilter: \['class'\] \}\);/);
    }
});

test('desktop admin keeps the sidebar fixed and exposes the new financial summary', () => {
    assert.match(styleSource, /\.admin-sidebar \{ position: sticky;/);
    assert.match(styleSource, /\.admin-layout \{ display: flex; min-height: 100vh; flex: 1 0 auto;/);
    assert.match(html, /class="financial-hero"/);
    assert.match(html, /id="admin-month-sales-total"/);
    assert.match(html, /id="admin-expense-rate"/);
    assert.match(appSource, /window\.royalDailyIndex = allDays;/);
    assert.match(appSource, /data-day="\$\{safeDay\}"/);
    assert.match(appSource, /admin-days-count/);
});

test('desktop customer analytics use the mobile read-only engine', () => {
    assert.match(html, /src="royal-insight\.js"/);
    assert.match(appSource, /window\.royalDataRead =/);
    assert.match(appSource, /window\.royalTodayKey =/);
    assert.match(insightSource, /if \(!root\.classList\.contains\('is-desktop'\)\) return;/);
    assert.match(insightSource, /window\.RoyalInsight =/);
    assert.match(insightSource, /sync: \(\) => draw\(false\)/);
    assert.doesNotMatch(insightSource, /html\.is-mobile/);
});

test('daily drill-down lists invoices payments and expenses with cash totals', () => {
    const elements = {
        'drill-day-title': { textContent: '' },
        'drill-day-in': { textContent: '' },
        'drill-day-electronic': { textContent: '' },
        'drill-day-out': { textContent: '' },
        'drill-transactions-body': { innerHTML: '' },
        'modal-daily-transactions': { style: {} }
    };
    const context = {
        window: { escapeHTML(value) { return String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char])); } },
        document: { getElementById(id) { return elements[id]; } },
        localData: {
            invoices: [
                { id: 'INV-CASH', dailyNumber: 1, date: '2026-11-25', timestamp: 1, time: '09:00', type: 'cash', total: 1000 },
                { id: 'INV-ACTIVE', dailyNumber: 2, date: '2026-11-25', timestamp: 2, time: '10:00', type: 'active', total: 2000, customer: { name: 'سارة', paid: 500, remaining: 1500 } },
                { id: 'INV-E', dailyNumber: 3, date: '2026-11-25', timestamp: 3, time: '11:00', type: 'electronic', total: 2000 }
            ],
            payments: [
                { id: 'PAY-CASH', date: '2026-11-25', timestamp: 4, time: '12:00', type: 'دفع كاش (متبقي طلب)', amount: 300, details: 'متبقي طلب' },
                { id: 'PAY-E', date: '2026-11-25', timestamp: 5, time: '13:00', type: 'دفع إلكتروني (متبقي طلب)', amount: 400, details: 'متبقي إلكتروني' },
                { id: 'PAY-REFUND', date: '2026-11-25', timestamp: 6, time: '14:00', type: 'إلغاء اشتراك VIP', amount: 100, details: 'استرجاع' }
            ],
            expenses: [{ id: 'EXP-1', date: '2026-11-25', timestamp: 7, detail: 'مواد', amount: 250 }]
        },
        num(value) { const n = Number(value); return Number.isFinite(n) ? n : 0; }
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('viewDayTransactions'), context);
    context.window.viewDayTransactions('2026-11-25');
    assert.equal(elements['drill-day-in'].textContent, '1,800');
    assert.equal(elements['drill-day-electronic'].textContent, '2,400');
    assert.equal(elements['drill-day-out'].textContent, '350');
    assert.match(elements['drill-transactions-body'].innerHTML, /data-transaction-kind="invoice"/);
    assert.match(elements['drill-transactions-body'].innerHTML, /data-transaction-kind="payment"/);
    assert.match(elements['drill-transactions-body'].innerHTML, /data-transaction-kind="expense"/);
    assert.equal(elements['modal-daily-transactions'].style.display, 'flex');
});

test('transaction details show cart items and hide them for non-invoice entries', () => {
    const elements = {
        'drill-cart-info': { innerHTML: '' },
        'drill-cart-items-section': { hidden: false },
        'drill-cart-items-body': { innerHTML: '' },
        'modal-transaction-details': { style: {} }
    };
    const context = {
        window: { escapeHTML(value) { return String(value); } },
        document: { getElementById(id) { return elements[id]; } },
        localData: {
            invoices: [{ id: 'INV-1', dailyNumber: 12, date: '2026-11-25', time: '10:00', total: 3000, customer: { name: 'أحمد', paid: 1000, remaining: 2000 }, items: [{ name: 'قميص', serviceName: 'كي وغسيل', qty: 2, price: 1500 }] }],
            expenses: [{ id: 'EXP-1', date: '2026-11-25', detail: 'كهرباء', amount: 500 }]
        },
        num(value) { const n = Number(value); return Number.isFinite(n) ? n : 0; }
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('viewTransactionDetails'), context);
    context.window.viewTransactionDetails('invoice', 'INV-1');
    assert.match(elements['drill-cart-info'].innerHTML, /أحمد/);
    assert.match(elements['drill-cart-items-body'].innerHTML, /قميص/);
    assert.equal(elements['drill-cart-items-section'].hidden, false);
    context.window.viewTransactionDetails('expense', 'EXP-1');
    assert.match(elements['drill-cart-info'].innerHTML, /كهرباء/);
    assert.equal(elements['drill-cart-items-section'].hidden, true);
    assert.equal(elements['modal-transaction-details'].style.display, 'flex');
});

test('premium startup splash replaces the connection notice and cannot block boot', () => {
    assert.match(html, /id="loading-screen" class="royal-splash"/);
    assert.match(html, /class="splash-brand">مكوى رويال/);
    assert.match(html, /id="splash-status"/);
    assert.doesNotMatch(html, /جار[يٍّ]?\s*الاتصال|جاري الاتصال/);
    assert.match(html, /window\.setTimeout\(function \(\) \{[\s\S]*?4000\);/);
});

test('admin navigation is compact and keeps theme switching outside admin', () => {
    assert.match(styleSource, /\.admin-sidebar \{ position: sticky;/);
    assert.match(styleSource, /\.admin-nav-btn \{[\s\S]*?min-height: 40px;/);
    assert.match(styleSource, /@media \(max-height: 620px\) and \(min-width: 821px\)/);
    assert.doesNotMatch(themeSource, /np-side/);
    assert.equal((html.match(/class="window-control[^"]*"[^>]*onclick="window\.minimizeApp\(\)"/g) || []).length, 2);
    assert.equal((html.match(/class="window-control[^"]*"[^>]*onclick="window\.confirmCloseApp\(\)"/g) || []).length, 2);
    assert.match(html, /class="window-controls admin-window-controls"/);
});

test('admin subscription and designer sections render on entry', () => {
    const calls = [];
    const section = { classList: { add() {}, remove() {} } };
    const adminScreen = { scrollTop: 120 };
    const context = {
        window: {
            requestAnimationFrame(cb) { cb(); },
            renderAdminSubs() { calls.push('subscriptions'); },
            renderLogs() { calls.push('logs'); },
            updateAdminDashboard() { calls.push('dashboard'); },
            initFabricStudio() { calls.push('designer'); },
            RoyalInsight: { sync() { calls.push('customers'); } }
        },
        secureAdminToken: 'TEST_TOKEN',
        sessionStorage: { setItem() {} },
        document: {
            querySelectorAll() { return []; },
            getElementById(id) {
                if (id === 'admin-subscriptions') return section;
                if (id === 'admin-screen') return adminScreen;
                return null;
            }
        },
        localData: { settings: {} }
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('switchAdminTab'), context);
    context.window.switchAdminTab('subscriptions', 'none');
    context.window.switchAdminTab('invoice-designer', 'none');
    context.window.switchAdminTab('logs', 'none');
    context.window.switchAdminTab('customers', 'none');
    assert.deepEqual(calls, ['subscriptions', 'designer', 'logs', 'customers']);
    assert.equal(adminScreen.scrollTop, 0);
});

test('noir desktop blurs only what floats and defers only what is unseen', () => {
    // طبقة الخفّة صارت قاعدة واحدة شاملة بدل قائمة محدِّدات: الغباش يُمنع عن كل
    // سطح ثابت ويُستثنى العائم فقط، في الوضعين معاً.
    const flat = noirSource.match(/html\.is-desktop \*:not\((?:[^)]*)\)[^{]*\{[^}]*backdrop-filter: none;/s);
    assert.ok(flat, 'desktop flatten tier is missing');
    ['.modal-overlay', '.hamburger-dropdown', '.toast-msg', '.rsx-knob', '#loading-screen', '#tx-lock-screen'].forEach((sel) => {
        assert.ok(flat[0].includes(sel), `flatten tier must exclude floating surface: ${sel}`);
    });
    assert.match(noirSource, /html\.is-desktop \.modal-overlay,[\s\S]{0,400}backdrop-filter: var\(--g-blur\);/);
    assert.match(styleSource, /#cart-total-wrapper \{[^}]*text-shadow: 0 0 12px rgba\(212, 175, 55, 0\.45\);/);
    assert.doesNotMatch(styleSource, /#cart-total-wrapper \{[^}]*filter: drop-shadow/);
    assert.match(appSource, /window\.requestAnimationFrame\(\(\) => window\.RoyalInsight\.sync\(\)\)/);
    assert.match(appSource, /window\.requestAnimationFrame\(\(\) => window\.initFabricStudio\(\)\)/);
    assert.match(insightSource, /if \(!sec\.classList\.contains\('active'\) \|\| !sec\.offsetHeight\) return;/);
});

test('subscription toolbar exposes package creation and customer management', () => {
    assert.match(html, /id="admin-sub-package"/);
    assert.match(html, /onclick="window\.openAdminAddSub\(\)"/);
    assert.match(html, /onclick="window\.openCashierSubs\(\)"/);
    assert.match(appSource, /window\.openAdminAddSub\s*=/);
    assert.match(appSource, /window\.renderAdminSubs\s*=/);
    assert.match(appSource, /window\.RoyalRuntime\.renderRows\(tbody, rows\)/);
});

test('designer uses local Fabric and Arabic failure messages', () => {
    const fabricSource = fs.readFileSync(path.join(root, 'vendor', 'fabric.min.js'), 'utf8');
    assert.match(runtimeSource, /const FABRIC_URL = 'vendor\/fabric\.min\.js'/);
    assert.ok(fs.existsSync(path.join(root, 'vendor', 'fabric.LICENSE')));
    assert.doesNotMatch(runtimeSource, /cdnjs\.cloudflare\.com\/ajax\/libs\/fabric/i);
    assert.match(appSource, /تعذّر تجهيز استوديو التصميم/);
    assert.ok(fabricSource.includes('textBaseline="alphabetic"'));
    assert.ok(!fabricSource.includes('textBaseline="alphabetical"'));
});

test('Noir financial surfaces keep light ink and currency on one line', () => {
    assert.match(noirSource, /financial-hero-value \{ color: #ecfdf5;/);
    assert.match(noirSource, /financial-mini strong \{ color: #eff6ff; \}/);
    assert.match(styleSource, /\.financial-hero-value \{[\s\S]*?white-space: nowrap;/);
    assert.match(styleSource, /\.financial-mini strong \{[\s\S]*?white-space: nowrap;/);
    assert.match(noirSource, /financial-card\.cash/);
    assert.match(noirSource, /financial-card\.electronic/);
    assert.match(noirSource, /financial-card\.expenses/);
});

test('designer and more sections stay inside admin content', () => {
    const contentStart = html.indexOf('<div class="admin-content">');
    const contentEnd = html.indexOf('</div> <!-- إغلاق admin-content -->');
    const designer = html.indexOf('id="admin-invoice-designer"');
    const more = html.indexOf('id="admin-more-menu"');
    assert.ok(contentStart >= 0 && contentEnd > contentStart);
    assert.ok(designer > contentStart && designer < contentEnd);
    assert.ok(more > contentStart && more < contentEnd);
});

test('modal overlays are outside the hidden admin screen and div nesting is balanced', () => {
    const source = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
    const stack = [];
    const trapped = [];
    const tags = source.matchAll(/<div\b([^>]*)>|<\/div>/gi);
    for (const match of tags) {
        if (match[0].startsWith('</')) {
            stack.pop();
            continue;
        }
        const attrs = match[1] || '';
        if (/class="[^"]*\bmodal-overlay\b/.test(attrs) && stack.some(entry => /id="admin-screen"/.test(entry))) trapped.push(attrs);
        stack.push(attrs);
    }
    assert.deepEqual(trapped, []);
    assert.equal(stack.length, 0);
});

test('production boot has no network dependency for code icons or fonts', () => {
    assert.match(appSource, /import \{ initializeApp \} from "\.\/vendor\/firebase\/firebase-app\.js"/);
    assert.match(appSource, /from "\.\/vendor\/firebase\/firebase-database\.js"/);
    assert.match(appSource, /from "\.\/vendor\/firebase\/firebase-auth\.js"/);
    assert.doesNotMatch(appSource, /https:\/\/www\.gstatic\.com\/firebasejs/);
    assert.doesNotMatch(html, /<script[^>]+src=["']https?:/i);
    assert.doesNotMatch(html, /<link[^>]+href=["']https?:/i);
    assert.doesNotMatch(styleSource, /@import\s+url\(['"]?https?:/i);
    assert.match(html, /src="vendor\/Sortable\.min\.js"/);
    assert.match(html, /typeof window\.Sortable === 'undefined'[\s\S]*?window\.Sortable = module\.exports/);
    assert.match(html, /href="vendor\/fontawesome\/css\/all\.min\.css"/);
    assert.match(html, /href="vendor\/fonts\/cairo\.css"/);
    assert.match(html, /href="vendor\/fonts\/inter\.css"/);
    for (const file of ['firebase-app.js', 'firebase-database.js', 'firebase-auth.js']) {
        assert.ok(fs.existsSync(path.join(root, 'vendor', 'firebase', file)));
    }
    assert.ok(fs.existsSync(path.join(root, 'vendor', 'firebase', 'LICENSE')));
});

test('desktop offline session restores cached data before cloud authentication', () => {
    assert.match(appSource, /const DATA_CACHE_KEY = 'royal_data_cache_v1'/);
    assert.match(appSource, /function cacheLocalData\(\)/);
    assert.match(appSource, /function loadCachedData\(\)/);
    assert.match(appSource, /async function initializeDB\(\) \{\s*restoreLocalSession\(\);/);
    assert.match(appSource, /function restoreLocalSession\(\)[\s\S]*?window\.renderItems\(\);/);
    assert.match(appSource, /const \{ password, \.\.\.safeSettings \} = localData\.settings/);
    assert.match(appSource, /ADMIN_PASSWORD_HASH_KEY/);
    assert.match(appSource, /verifyCachedAdminPassword/);
});

test('mobile offline session restores cached data once before cloud authentication', () => {
    assert.match(mobileAdminApp, /const DATA_CACHE_KEY = 'royal_data_cache_v1'/);
    assert.match(mobileAdminApp, /let localSessionRestored = false/);
    assert.match(mobileAdminApp, /async function initializeDB\(\) \{\s*if \(!localSessionRestored\) \{\s*restoreLocalSession\(\);\s*localSessionRestored = true;\s*\}/);
    assert.match(mobileAdminApp, /if \(cloudSyncStarted\) return;/);
    assert.match(mobileAdminApp, /function restoreLocalSession\(\)[\s\S]*?window\.renderItems\(\);/);
});

test('notifications never intercept pointer events and log dates use input format', () => {
    assert.match(styleSource, /\.toast-msg \{[^}]*pointer-events: none;/);
    assert.match(appSource, /const today = `\$\{now\.getFullYear\(\)\}-/);
    assert.doesNotMatch(appSource, /const today = new Date\(\)\.toLocaleDateString\(\)/);
    assert.match(appSource, /timestamp: realT\.timestamp,\s*date: realT\.date,\s*time: realT\.time,/);
});

test('mobile logs default to today and render without an undefined number formatter', () => {
    const inputs = {
        'log-date-from': { value: '' },
        'log-date-to': { value: '' },
        'log-search-text': { value: '' }
    };
    const tbody = { innerHTML: '' };
    const context = {
        window: {
            decodeText: value => String(value == null ? '' : value),
            plainText: value => String(value == null ? '' : value),
            escapeHTML: value => String(value == null ? '' : value)
        },
        document: {
            getElementById(id) {
                if (id === 'logs-table-body') return tbody;
                return inputs[id];
            }
        },
        localData: {
            logs: [
                { id: 'LOG-TODAY', type: 'تسليم طلب', details: 'حركة اليوم', amount: 1000, date: '2026-11-30', time: '10:00', timestamp: 1796035158303 },
                { id: 'LOG-YESTERDAY', type: 'إضافة مصروف', details: 'حركة الأمس', amount: 500, date: '2026-11-29', time: '10:00', timestamp: 1795948758303 }
            ]
        },
        getRealTime: () => ({ date: '2026-11-30' })
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('renderLogs'), context);
    context.window.renderLogs();
    assert.equal(inputs['log-date-from'].value, '2026-11-30');
    assert.equal(inputs['log-date-to'].value, '2026-11-30');
    assert.match(tbody.innerHTML, /حركة اليوم/);
    assert.match(tbody.innerHTML, /1,000/);
    assert.doesNotMatch(tbody.innerHTML, /حركة الأمس/);

    inputs['log-date-from'].value = '2026-11-29';
    inputs['log-date-to'].value = '2026-11-29';
    context.window.renderLogs();
    assert.match(tbody.innerHTML, /حركة الأمس/);
    assert.doesNotMatch(tbody.innerHTML, /حركة اليوم/);
});

test('historical invoice edits cannot rewrite prior-day deposits', () => {
    const alerts = [];
    const invoice = {
        id: 'INV-OLD', dailyNumber: 1, date: '2026-11-29', timestamp: 1,
        type: 'active', total: 1500, items: [{ id: 'ITEM-1', price: 1500, qty: 1 }],
        customer: { name: 'سارة', paid: 1000, remaining: 500 }
    };
    const inputs = {
        'checkout-name': { value: 'سارة' },
        'checkout-phone': { value: '' },
        'checkout-pickup-date': { value: '' },
        'checkout-pickup-time': { value: '' },
        'checkout-deposit': { value: '1200' },
        'cart-discount': { value: '0' },
        'cart-notes': { value: '' }
    };
    const context = {
        window: { showAlert(message, type) { alerts.push({ message, type }); } },
        document: { getElementById(id) { return inputs[id]; } },
        localData: { invoices: [invoice] },
        editingInvoiceId: 'INV-OLD',
        currentCart: [{ id: 'ITEM-1', price: 1500, qty: 1 }],
        getRealTime() { return { date: '2026-11-30' }; },
        num(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; }
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('confirmOrder'), context);
    context.window.confirmOrder();
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].type, 'warning');
    assert.equal(invoice.customer.paid, 1000);
    assert.equal(invoice.total, 1500);

    invoice.type = 'archived';
    inputs['checkout-deposit'].value = '1000';
    context.window.confirmOrder();
    assert.equal(alerts.length, 2);
    assert.equal(alerts[1].type, 'error');
});

test('VIP edit accounting subtracts the deposit before package deduction', () => {
    const writes = [];
    const removals = [];
    const payment = { id: 'PAY-1', invoiceId: 'INV-1', type: 'دفع مختلط (VIP + كاش)', amount: 999, details: 'old' };
    const context = {
        window: {},
        localData: {
            subscriptions: [{
                id: 'SUB-1', customerName: 'سارة', totalValue: 6000, consumedAmount: 0,
                invoices: [{ id: 'INV-1', deducted: 0, cash: 0 }]
            }],
            payments: [payment]
        },
        database: {},
        asList(value) { return Array.isArray(value) ? value : []; },
        num(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; },
        ref(db, path) { return path; },
        update(path, value) { writes.push({ path, value }); },
        remove(path) { removals.push(path); }
    };
    const invoice = {
        id: 'INV-1', dailyNumber: 1, subscriptionId: 'SUB-1', paymentType: 'mixed',
        customer: { paid: 2000, remaining: 10000 }, notes: 'ملاحظة'
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('rebalanceVipOnEdit'), context);
    context.window.rebalanceVipOnEdit(invoice, 12000, { wasVip: true, ownerName: 'سارة' }, 2000);
    assert.equal(invoice.customer.remainingPaid, 4000);
    assert.equal(invoice.customer.subDeducted, 6000);
    assert.equal(invoice.customer.remaining, 0);
    assert.equal(payment.amount, 4000);
    assert.equal(context.localData.subscriptions[0].consumedAmount, 6000);

    context.window.rebalanceVipOnEdit(invoice, 8000, { wasVip: true, ownerName: 'سارة' }, 2000);
    assert.equal(invoice.customer.remainingPaid, 0);
    assert.equal(invoice.paymentType, 'subscription');
    assert.equal(context.localData.payments.length, 0);
    assert.ok(removals.includes('royal_data/payments/PAY-1'));
});

test('debt payments allocate every debt including unlinked legacy debts', () => {
    const updates = [];
    const sets = [];
    const context = {
        window: {
            showAlert() {}, logAction() {}, recalculateDailySales() {},
            updateAdminDashboard() {}, closeModals() {}
        },
        document: { getElementById(id) { return id === 'debt-pay-amount' ? { value: '500' } : null; } },
        localData: {
            debts: [
                { id: 'DEBT-1', name: 'أحمد', remaining: 300, paid: 0, timestamp: 1, date: '2026-11-29', invoiceId: 'INV-1' },
                { id: 'DEBT-2', name: 'أحمد', remaining: 500, paid: 0, timestamp: 2, date: '2026-11-30', invoiceId: '' }
            ],
            invoices: [{ id: 'INV-1', customer: { remaining: 300, remainingPaid: 0 } }],
            payments: []
        },
        currentDebtCustomerName: 'أحمد',
        database: {},
        getRealTime() { return { timestamp: 3, time: '12:00', date: '2026-11-30' }; },
        asList(value) { return Array.isArray(value) ? value : []; },
        num(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; },
        ref(db, path) { return path; },
        update(path, value) { updates.push({ path, value }); },
        set(path, value) { sets.push({ path, value }); },
        saveDataToCloud() {}
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('confirmPayDebt'), context);
    context.window.confirmPayDebt();
    const payment = context.localData.payments[0];
    assert.deepEqual(JSON.parse(JSON.stringify(payment.allocations)), [
        { debtId: 'DEBT-1', invoiceId: 'INV-1', amount: 300 },
        { debtId: 'DEBT-2', invoiceId: '', amount: 200 }
    ]);
    assert.equal(sets.length, 1);
    assert.ok(updates.some(item => item.path === 'royal_data/debts/DEBT-2'));
});

test('expense deletion re-finds the record after confirmation', () => {
    let confirmCallback = null;
    const context = {
        window: {
            showConfirm(message, callback) { confirmCallback = callback; },
            logAction() {}, recalculateDailySales() {}, updateUI() {},
            openPreviousExpenses() {}, showAlert() {}
        },
        localData: { expenses: [{ id: 'EXP-1', detail: 'أول', amount: 100 }, { id: 'EXP-2', detail: 'ثاني', amount: 200 }] },
        database: {},
        ref(db, path) { return path; },
        remove() {}
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('deleteExpense'), context);
    context.window.deleteExpense('EXP-1');
    context.localData.expenses.splice(0, 1);
    confirmCallback();
    assert.deepEqual(JSON.parse(JSON.stringify(context.localData.expenses)), [{ id: 'EXP-2', detail: 'ثاني', amount: 200 }]);
});

test('admin expense details follow the selected month', () => {
    const rows = [];
    const elements = {
        'admin-expenses-detail-body': {},
        'admin-month-filter': { value: '2026-11' },
        'modal-admin-expenses': { style: {} }
    };
    const context = {
        window: { escapeHTML(value) { return String(value); } },
        document: { getElementById(id) { return elements[id]; } },
        localData: { expenses: [
            { id: 'EXP-1', date: '2026-11-10', timestamp: new Date('2026-11-10T10:00:00').getTime(), detail: 'شهر نوفمبر', amount: 100 },
            { id: 'EXP-2', date: '2026-10-10', timestamp: new Date('2026-10-10T10:00:00').getTime(), detail: 'شهر أكتوبر', amount: 200 }
        ] },
        getRealTime() { return { obj: new Date('2026-11-30T12:00:00') }; },
        num(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; },
        renderRows(tbody, values) { rows.push(...values); }
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('openAdminExpensesModal'), context);
    context.window.openAdminExpensesModal();
    assert.equal(rows.length, 1);
    assert.match(rows[0], /شهر نوفمبر/);
    assert.doesNotMatch(rows[0], /شهر أكتوبر/);
});

test('customer analytics signature changes when invoice content changes', () => {
    const data = {
        invoices: [{ id: 'INV-1', timestamp: 1, date: '2026-11-30', type: 'active', total: 1000, customer: { name: 'سارة', paid: 100 }, items: [] }],
        payments: [],
        debts: []
    };
    const context = {
        window: { royalTodayKey() { return '2026-11-30'; } },
        readData() { return data; }
    };
    vm.createContext(context);
    vm.runInContext(extractInsightFunction('hashPart') + '\n' + extractInsightFunction('signature'), context);
    const first = vm.runInContext('signature()', context);
    data.invoices[0].total = 2000;
    const second = vm.runInContext('signature()', context);
    assert.notEqual(first, second);
    data.payments.push({ id: 'PAY-1', timestamp: 2, date: '2026-11-30', type: 'تسديد دين', amount: 50 });
    const third = vm.runInContext('signature()', context);
    assert.notEqual(second, third);
});

test('mobile cloud snapshots preserve queued offline changes', () => {
    const queue = [
        { method: 'set', pathStr: 'royal_data/invoices/INV-1', payload: { id: 'INV-1', total: 200 } },
        { method: 'update', pathStr: 'royal_data/debts/DEBT-1', payload: { remaining: 50 } },
        { method: 'remove', pathStr: 'royal_data/expenses/EXP-1', payload: null }
    ];
    const context = { readQueue: () => queue };
    vm.createContext(context);
    vm.runInContext(extractMobileConst('applySnapshotPath') + '\n' + extractMobileConst('applyQueuedSnapshot') + '\nthis.apply = applyQueuedSnapshot;', context);
    const result = context.apply({
        invoices: { 'INV-1': { id: 'INV-1', total: 100 } },
        debts: { 'DEBT-1': { id: 'DEBT-1', remaining: 100 } },
        expenses: { 'EXP-1': { id: 'EXP-1' } }
    });
    assert.equal(result.invoices['INV-1'].total, 200);
    assert.equal(result.debts['DEBT-1'].remaining, 50);
    assert.equal(result.expenses['EXP-1'], undefined);
});

test('mobile generic saves upsert records instead of replacing shared collections', () => {
    const start = mobileAdminApp.indexOf('function saveDataToCloud()');
    const end = mobileAdminApp.indexOf('\n// -------------------------------------------------------------------', start);
    const source = mobileAdminApp.slice(start, end);
    assert.match(source, /updates\['royal_data\/' \+ collection \+ '\/' \+ item\.id\] = item/);
    assert.doesNotMatch(source, /updates\['royal_data\/(?:debts|partnerTx|subscriptions|payments)'\]\s*=/);
    assert.match(mobileAdminApp, /navigator\.locks\.request\('royal-offline-queue'/);
    assert.match(mobileAdminApp, /royal_password_change_pending/);
    assert.match(mobileAdminApp, /oldExpenseSnapshot/);
});

test('mobile admin printing uses one shared awaited IPC channel for every document', () => {
    assert.doesNotMatch(mobileAdminApp, /ipcRenderer\.send\(['"]print-silent['"]/);
    assert.equal((mobileAdminApp.match(/ipcRenderer\.invoke\(['"]print-silent['"]/g) || []).length, 1);
    assert.match(mobileAdminApp, /window\.printHtmlDocument\(finalHTML, 'تقرير الشفت'\)/);
    assert.match(mobileAdminApp, /window\.printHtmlDocument\(finalHTML, 'الفاتورة'\)/);
});

test('mobile checkout rejects negative amounts and protects prior-day deposits', () => {
    const inputs = {
        'checkout-name': { value: 'زبون' },
        'checkout-phone': { value: '' },
        'checkout-pickup-date': { value: '2026-11-30' },
        'checkout-pickup-time': { value: '10:00' },
        'checkout-deposit': { value: '-1' },
        'cart-discount': { value: '0' }
    };
    const alerts = [];
    const context = {
        window: {
            escapeHTML: value => String(value),
            showAlert: message => alerts.push(message)
        },
        document: { getElementById: id => inputs[id] },
        currentCart: [{ name: 'قميص', serviceName: 'كي', price: 100, qty: 1 }],
        localData: { invoices: [], dailySalesCash: 0 },
        editingInvoiceId: null,
        getRealTime: () => ({ date: '2026-11-30' })
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('confirmOrder'), context);
    context.window.confirmOrder();
    assert.match(alerts.at(-1), /عربون سالب/);
    inputs['checkout-deposit'].value = '0';
    inputs['cart-discount'].value = '-1';
    context.window.confirmOrder();
    assert.match(alerts.at(-1), /خصم سالب/);
    inputs['cart-discount'].value = '0';
    inputs['checkout-deposit'].value = '10';
    context.localData.invoices.push({ id: 'OLD', type: 'active', date: '2026-11-29', total: 100, customer: { paid: 5 } });
    context.editingInvoiceId = 'OLD';
    context.window.confirmOrder();
    assert.match(alerts.at(-1), /يوم سابق/);
    assert.equal(context.localData.invoices[0].customer.paid, 5);
});

test('mobile normal pickup cannot archive or collect the same invoice twice', () => {
    const invoice = { id: 'INV-1', dailyNumber: 1, type: 'active', total: 100, customer: { paid: 60, remaining: 40 } };
    const alerts = [];
    const context = {
        window: { showAlert: message => alerts.push(message), openActiveOrders() {}, logAction() {}, recalculateDailySales() {} },
        document: { getElementById: () => ({ style: {} }) },
        localData: { invoices: [invoice], payments: [] },
        pendingPickupId: 'INV-1',
        finalizingInvoiceIds: new Set(),
        queueMicrotask,
        cacheLocalData() {},
        getRealTime: () => ({ timestamp: 123, time: '10:00', date: '2026-11-30' }),
        database: {},
        ref: (db, pathName) => ({ path: pathName }),
        set: (target, value) => {},
        update() {},
        saveDataToCloud() {},
        recalculateDailySales() {},
        updateUI() {}
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('executeNormalPickup'), context);
    context.window.executeNormalPickup('cash');
    context.window.executeNormalPickup('cash');
    assert.equal(invoice.type, 'archived');
    assert.equal(context.localData.payments.length, 1);
    assert.equal(context.localData.payments[0].id, 'PAY-INV-1-PICKUP');
    assert.equal(context.localData.payments[0].invoiceId, 'INV-1');
    assert.equal(context.localData.payments[0].time, '10:00');
    assert.match(alerts.at(-1), /نشط/);
});

test('mobile credit pickup rejects negative payment and is idempotent', () => {
    const invoice = { id: 'INV-2', dailyNumber: 2, type: 'active', total: 100, customer: { paid: 60, remaining: 40 } };
    const inputs = {
        'credit-new-name': { value: 'زبون' },
        'credit-new-phone': { value: '' },
        'credit-paid-now': { value: '-1' }
    };
    const alerts = [];
    const context = {
        window: {
            escapeHTML: value => String(value),
            showAlert: message => alerts.push(message),
            logAction() {},
            openActiveOrders() {},
            recalculateDailySales() {}
        },
        document: { getElementById: id => inputs[id] || { style: {} } },
        localData: { invoices: [invoice], payments: [], debts: [] },
        pendingPickupId: 'INV-2',
        finalizingInvoiceIds: new Set(),
        queueMicrotask,
        getRealTime: () => ({ timestamp: 123, time: '10:00', date: '2026-11-30' }),
        database: {},
        ref: (db, pathName) => ({ path: pathName }),
        set: (target, value) => {},
        update() {},
        recalculateDailySales() {},
        updateUI() {}
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('confirmPickupCredit'), context);
    context.window.confirmPickupCredit();
    assert.match(alerts.at(-1), /غير صحيح/);
    assert.equal(invoice.type, 'active');
    inputs['credit-paid-now'].value = '30';
    context.window.confirmPickupCredit();
    context.window.confirmPickupCredit();
    assert.equal(invoice.type, 'archived');
    assert.equal(context.localData.debts.length, 1);
    assert.equal(context.localData.payments.length, 1);
    assert.equal(context.localData.debts[0].id, 'DEBT-INV-2');
    assert.equal(context.localData.debts[0].invoiceId, 'INV-2');
    assert.equal(context.localData.payments[0].invoiceId, 'INV-2');
});

test('mobile VIP pickup recomputes once and cannot double-deduct', () => {
    const invoice = { id: 'INV-3', dailyNumber: 3, type: 'active', total: 100, customer: { remaining: 40 }, notes: '' };
    const subscription = { id: 'SUB-1', customerName: 'زبون', totalValue: 200, consumedAmount: 20, invoices: [] };
    const alerts = [];
    const context = {
        window: {
            showAlert: message => alerts.push(message),
            openActiveOrders() {},
            logAction() {},
            printInvoice() {},
            recalculateDailySales() {}
        },
        document: { getElementById: () => ({ style: {} }) },
        localData: { invoices: [invoice], subscriptions: [subscription], payments: [] },
        pendingPickupId: 'INV-3',
        finalizingInvoiceIds: new Set(),
        queueMicrotask,
        getRealTime: () => ({ timestamp: 123, time: '10:00', date: '2026-11-30' }),
        database: {},
        ref: (db, pathName) => ({ path: pathName }),
        set: (target, value) => context.localData.payments.push(value),
        update() {},
        updateUI() {}
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('executeSubPaymentFinal'), context);
    context.window.executeSubPaymentFinal('SUB-1', subscription, invoice, 999, 999);
    context.window.executeSubPaymentFinal('SUB-1', subscription, invoice, 999, 999);
    assert.equal(invoice.type, 'archived');
    assert.equal(subscription.consumedAmount, 60);
    assert.equal(subscription.invoices.length, 1);
    assert.equal(subscription.invoices[0].deducted, 40);
    assert.equal(context.localData.payments.length, 0);
    assert.match(alerts.at(-1), /نشط/);
});

test('mobile active-order search escapes markup and treats regex characters literally', () => {
    let html = '';
    const tbody = { set innerHTML(value) { html += value; }, get innerHTML() { return html; } };
    const invoice = {
        id: 'INV-4', dailyNumber: 4, type: 'active', timestamp: 1, total: 100,
        customer: { name: '[<img src=x onerror=alert(1)>]', phone: '0780', pickupDate: '2026-11-30', pickupTime: '10:00', paid: 0, remaining: 100 }
    };
    const context = {
        window: {
            decodeText: value => String(value ?? ''),
            escapeHTML: value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])),
            plainText: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
        },
        document: { getElementById: id => id === 'active-orders-body' ? tbody : { value: '[' } },
        localData: { invoices: [invoice] }
    };
    vm.createContext(context);
    vm.runInContext(extractMobileFunction('renderActiveOrders'), context);
    context.window.renderActiveOrders();
    assert.match(html, /&lt;img/);
    assert.doesNotMatch(html, /<img src=x/);
});

test('mobile printing keeps finalHTML in scope and auto-print uses the saved invoice', () => {
    const printStart = mobileAdminApp.indexOf('window.printInvoice = ');
    const printEnd = mobileAdminApp.indexOf('window.startOtaUpdate = ', printStart);
    const printSource = mobileAdminApp.slice(printStart, printEnd);
    const finalHtmlIndex = printSource.indexOf('const finalHTML =');
    const sendIndex = printSource.indexOf("window.printHtmlDocument(finalHTML, 'الفاتورة')");
    const fontsEndIndex = printSource.indexOf('}); // نهاية انتظار الخطوط', sendIndex);
    assert.ok(finalHtmlIndex < sendIndex && sendIndex < fontsEndIndex);
    assert.match(mobileAdminApp, /if \(savedInvoice && document\.getElementById\('auto-print'\)/);
    assert.doesNotMatch(mobileAdminApp, /let targetInvoice = invoice \|\|/);
});

test('updates wait for explicit install and download failures reach the renderer', () => {
    const desktopUpdate = appSource.slice(appSource.indexOf("if (typeof require !== 'undefined')", appSource.indexOf('محرك استقبال التحديثات')));
    const mobileUpdate = mobileAdminApp.slice(mobileAdminApp.indexOf("if (typeof require !== 'undefined')", mobileAdminApp.indexOf('محرك استقبال التحديثات')));
    assert.doesNotMatch(desktopUpdate, /setTimeout\(\(\) => \{\s*ipcRenderer\.send\('install-update'\)/);
    assert.doesNotMatch(mobileUpdate, /setTimeout\(\(\) => \{\s*ipcRenderer\.send\('install-update'\)/);
    assert.match(desktopUpdate, /updateReadyToInstall/);
    assert.match(mobileUpdate, /updateReadyToInstall/);
    assert.match(mobileUpdate, /notesEl\.textContent/);
    const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
    assert.match(mainSource, /Promise\.resolve\(autoUpdater\.downloadUpdate\(\)\)\.catch/);
    assert.match(mainSource, /autoUpdater\.on\('error'/);
});

test('mobile expenses reject non-positive amounts', () => {
    assert.match(mobileAdminApp, /if\(!detail \|\| !Number\.isFinite\(amount\) \|\| amount <= 0\)/);
    assert.match(mobileAdminApp, /if\(!newDetail \|\| !Number\.isFinite\(newAmount\) \|\| newAmount <= 0\)/);
});

test('package metadata matches the lockfile and installed toolchain', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    assert.equal(manifest.name, lock.name);
    assert.equal(manifest.version, lock.version);
    assert.deepEqual(manifest.dependencies, lock.packages[''].dependencies);
    assert.deepEqual(manifest.devDependencies, lock.packages[''].devDependencies);
});

test('revert delivery restores invoice to warehouse and undoes money side-effects', () => {
    const writes = [];
    const removes = [];
    const alerts = [];
    let confirmed = null;
    const inv = {
        id: 'INV-9', dailyNumber: 42, type: 'archived', paymentType: 'credit', total: 10000,
        timestamp: 1700000000000, date: '2026-12-13', time: '10:00',
        customer: { name: 'حسين', phone: '07xx', paid: 2000, remaining: 0, remainingPaid: 8000, subDeducted: 3000 },
        subscriptionId: 'SUB-1',
        notes: 'ملاحظة | 💳 دُفعت عبر فئة VIP (خُصم 3,000 د.ع). المتبقي من الباقة: 7,000 د.ع.',
        items: []
    };
    const sub = { id: 'SUB-1', customerName: 'حسين', totalValue: 10000, consumedAmount: 3000, invoices: [{ id: 'INV-9', deducted: 3000, cash: 0 }] };
    const context = {
        window: {
            showAlert(msg) { alerts.push(msg); },
            showConfirm(msg, cb) { confirmed = cb; },
            logAction() {},
            recalculateDailySales() {},
            openPreviousInvoices() {},
            renderActiveOrders() {}
        },
        document: { getElementById() { return { style: { display: 'none' } }; } },
        localData: {
            invoices: [inv],
            debts: [{ id: 'DEBT-1', invoiceId: 'INV-9', remaining: 8000 }],
            payments: [
                { id: 'PAY-1', invoiceId: 'INV-9', type: 'دفع كاش (متبقي طلب)', amount: 8000 },
                { id: 'PAY-2', invoiceId: 'OTHER', type: 'دفع كاش', amount: 500 }
            ],
            subscriptions: [sub]
        },
        database: {},
        ref(db, path) { return path; },
        update(path, patch) { writes.push([path, patch]); },
        remove(path) { removes.push(path); },
        set() {},
        saveDataToCloud() {},
        updateUI() {},
        num(value) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : 0; },
        asList(value) { return Array.isArray(value) ? value : []; }
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('revertDelivery'), context);

    context.window.revertDelivery('INV-9');
    assert.ok(confirmed, 'must ask for confirmation first');
    confirmed();

    assert.equal(inv.type, 'active', 'invoice returns to warehouse');
    assert.equal(inv.paymentType, undefined, 'payment type cleared');
    assert.equal(inv.customer.remaining, 8000, 'remaining reconstructed as total minus deposit');
    assert.equal(inv.customer.remainingPaid, 0);
    assert.equal(context.localData.debts.length, 0, 'linked debt removed');
    assert.deepEqual(removes.filter(p => p.includes('debts/')), ['royal_data/debts/DEBT-1']);
    assert.deepEqual(context.localData.payments.map(p => p.id), ['PAY-2'], 'only the delivery payment removed');
    assert.equal(sub.consumedAmount, 0, 'VIP package balance restored');
    assert.deepEqual(sub.invoices, [], 'invoice detached from package');
    assert.ok(!inv.notes.includes('💳'), 'VIP note line trimmed');
    const invWrite = writes.find(w => w[0] === 'royal_data/invoices/INV-9');
    assert.ok(invWrite, 'invoice patched in cloud');
    assert.equal(invWrite[1].type, 'active');

    // فاتورة غير مسلَّمة: لا شيء يتغير
    inv.type = 'cash';
    confirmed = null;
    context.window.revertDelivery('INV-9');
    assert.equal(confirmed, null, 'non-delivered invoice must not offer revert');
    assert.ok(alerts.some(a => a.includes('غير مسلَّمة')));
});
