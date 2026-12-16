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
        renderVirtualRows(tbody, list, rowHTML) { rows.push(...list.map(rowHTML)); },
        document: { getElementById(id) { return inputs[id] || { style: {} }; } },
        localData: { invoices },
        getRealTime() { return { date: '2026-11-25' }; },
        num(v) { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; },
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
    assert.equal(invoices[0].id, 'ROYAL-1', 'opening the list must not reorder the source array');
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

// مساعدات العرض الافتراضي تعيش خارج شريحة window.renderActiveOrders،
// فنقتطعها معه حتى يشتغل المسار الحقيقي داخل الـsandbox.
function extractVirtualHelpers() {
    const start = appSource.indexOf('const vlists = new Map();');
    const end = appSource.indexOf('window.renderActiveOrders = ');
    assert.notEqual(start, -1, 'virtual list helpers must exist');
    assert.ok(end > start, 'virtual helpers must precede renderActiveOrders');
    return appSource.slice(start, end);
}

function makeVirtualTbody() {
    return {
        html: '',
        get innerHTML() { return this.html; },
        set innerHTML(v) { this.writes = (this.writes || 0) + 1; this.html = v; },
        parentElement: null,
        getBoundingClientRect: () => ({ top: 100 }),
        querySelectorAll() {
            const ids = [...this.html.matchAll(/data-order-id="([^"]+)"/g)].map(m => m[1]);
            return ids.map(() => ({ getBoundingClientRect: () => ({ height: 53 }) }));
        }
    };
}

test('active orders keep search highlighting and open pickup from the row', () => {
    const tbody = makeVirtualTbody();
    const context = {
        window: {},
        document: { getElementById(id) {
            if (id === 'active-orders-body') return tbody;
            return id === 'active-search-text' ? { value: 'أحمد' } : null;
        } },
        localData: { invoices: [
            { id: 'ROYAL-A', dailyNumber: 10, timestamp: 1, type: 'active', total: 1000, customer: { name: 'أحمد', phone: '0770', remaining: 500, paid: 500 } },
            { id: 'ROYAL-B', dailyNumber: 11, timestamp: 2, type: 'active', total: 2000, customer: { name: 'سارة', phone: '0780', remaining: 2000, paid: 0 } }
        ] },
        asText(value) { return value === null || value === undefined ? '' : String(value); },
        num: v => Number(v) || 0,
        getRealTime: () => ({ date: '2026-12-16' }),
        money(value) { return String(value); }
    };
    context.window.confirmPickup = () => {};
    context.window.escapeHTML = value => String(value);
    context.window.escapeJS = value => JSON.stringify(String(value ?? ''));
    context.window.viewInvoice = () => {};
    context.window.editInvoice = () => {};
    context.window.deleteInvoice = () => {};
    vm.createContext(context);
    vm.runInContext(extractVirtualHelpers() + extractFunction('renderActiveOrders'), context);
    context.window.renderActiveOrders();
    const rows = tbody.html.split('<tr').filter(s => s.includes('data-order-id'));
    assert.equal(rows.length, 1);
    assert.match(rows[0], /data-order-id="ROYAL-A"/);
    assert.doesNotMatch(rows[0], /window\.confirmPickup/);
    assert.match(rows[0], /window\.viewInvoice/);
    assert.match(rows[0], /window\.editInvoice/);
    assert.match(rows[0], /window\.deleteInvoice/);
    assert.match(rows[0], /<span style="background-color/);
});

test('virtual scrolling windows long lists without losing or duplicating a single order', () => {
    const ROW_H = 53, TOTAL = 100, VIEW_H = 600, TABLE_TOP = 100;
    const tbody = makeVirtualTbody();
    const scroller = {
        scrollTop: 0, clientHeight: VIEW_H, scrollHeight: TOTAL * ROW_H + TABLE_TOP,
        getBoundingClientRect: () => ({ top: 0 }),
        handler: null,
        addEventListener(type, fn) { if (type === 'scroll') this.handler = fn; },
        removeEventListener() { this.handler = null; }
    };
    tbody.parentElement = scroller;
    let rafQueue = [];
    const context = {
        window: {},
        document: { getElementById(id) {
            if (id === 'active-orders-body') return tbody;
            if (id === 'modal-active-orders') return { style: { display: 'flex' }, querySelector: () => scroller };
            return id === 'active-search-text' ? { value: '' } : null;
        } },
        getComputedStyle: () => ({ overflowY: 'auto' }),
        requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; },
        localData: { invoices: Array.from({ length: TOTAL }, (_, i) => ({
            id: 'INV-' + i, dailyNumber: i, timestamp: 1000 - i, type: 'active', total: 1000,
            customer: { name: 'زبون ' + i, phone: '077' + i, remaining: 500, paid: 500 }
        })) },
        asText(v) { return v === null || v === undefined ? '' : String(v); },
        num: v => Number(v) || 0,
        getRealTime: () => ({ date: '2026-12-16' }),
        cancelAnimationFrame() {},
        money(v) { return String(v); }
    };
    context.window.escapeHTML = v => String(v);
    context.window.escapeJS = v => JSON.stringify(String(v ?? ''));
    context.window.viewInvoice = context.window.editInvoice = context.window.deleteInvoice = () => {};
    vm.createContext(context);
    vm.runInContext(extractVirtualHelpers() + extractFunction('renderActiveOrders'), context);

    const ids = () => [...tbody.html.matchAll(/data-order-id="([^"]+)"/g)].map(m => m[1]);
    const spacers = () => [...tbody.html.matchAll(/class="vscroll-spacer"[^>]*><td colspan="9" style="height:([\d.]+)px;/g)].map(m => Number(m[1]));
    const flush = () => { const q = rafQueue; rafQueue = []; q.forEach(fn => fn()); };
    // الارتفاع الكلي محفوظ: صفوف مرسومة + فواصل = كل القائمة (السكرولبار ما يتغيّر).
    const conserved = () => ids().length * ROW_H + spacers().reduce((a, b) => a + b, 0);

    context.window.renderActiveOrders();
    assert.ok(scroller.handler, 'a scroll listener must be attached for long lists');
    const firstWindow = ids();
    assert.ok(firstWindow.length < TOTAL, 'long list must be windowed, not fully rendered');
    assert.ok(firstWindow.length >= Math.ceil(VIEW_H / ROW_H), 'window must cover the viewport');
    assert.equal(firstWindow[0], 'INV-0', 'newest order sits at the top');
    assert.equal(conserved(), TOTAL * ROW_H);

    // التمرير للنهاية: أقدم طلب (رقم 1) لازم يظهر بالأسفل، وما ينقص ولا يتكرر شي.
    scroller.scrollTop = scroller.scrollHeight - VIEW_H;
    scroller.handler(); flush();
    const lastWindow = ids();
    assert.equal(lastWindow[lastWindow.length - 1], 'INV-' + (TOTAL - 1));
    assert.equal(conserved(), TOTAL * ROW_H);

    // مسح كل المواضع: الاتحاد لازم يساوي القائمة كاملة بلا تكرار.
    const seen = new Set();
    for (let top = 0; top <= scroller.scrollHeight - VIEW_H; top += 120) {
        scroller.scrollTop = top; scroller.handler(); flush();
        ids().forEach(id => seen.add(id));
    }
    assert.equal(seen.size, TOTAL, 'every order must be reachable by scrolling');

    // القائمة القصيرة ترجع للرسم الكامل بلا فواصل (نفس السلوك القديم حرفياً).
    context.localData.invoices = context.localData.invoices.slice(0, 5);
    context.window.renderActiveOrders();
    assert.equal(ids().length, 5);
    assert.equal(spacers().length, 0);
});

test('virtual scrolling picks the real scroll box, not the auto-height wrapper', () => {
    // الفخ: .active-orders-table-wrapper عنده overflow:auto لكنه يكبر مع المحتوى
    // فما يمرّر أبداً؛ جسم النافذة (.noir-modal-body) هو المقيّد الارتفاع فعلاً.
    const wrapper = { overflowY: 'auto', clientHeight: 4431, scrollHeight: 4431, parentElement: null };
    const modalBody = { overflowY: 'auto', clientHeight: 669, scrollHeight: 669, parentElement: null };
    wrapper.parentElement = modalBody;
    const tbody = { parentElement: wrapper };
    const context = {
        window: {},
        getComputedStyle: el => ({ overflowY: el.overflowY }),
        document: { getElementById: () => null }
    };
    vm.createContext(context);
    vm.runInContext(extractVirtualHelpers(), context);

    // أول فتح: الجدول فارغ وماكو حاوي يمرّر بعد → لازم نختار جسم النافذة الأبعد.
    assert.equal(context.findScrollParent(tbody), modalBody);
    // بعد الرسم: جسم النافذة صار يمرّر → يبقى هو المختار.
    modalBody.scrollHeight = 4534;
    assert.equal(context.findScrollParent(tbody), modalBody);
    // إذا الحاوي الأقرب صار يمرّر فعلاً، هو الأدق.
    wrapper.scrollHeight = 5000;
    assert.equal(context.findScrollParent(tbody), wrapper);
    // display:contents (الموبايل) → clientHeight صفر، ما ينحسب حاوي.
    wrapper.clientHeight = 0; modalBody.clientHeight = 0;
    assert.equal(context.findScrollParent(tbody), null);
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
    assert.match(mobileAdminHtml, /app\.js\?v=20261215a/);
    assert.match(mobileAdminHtml, /mobile-shell\.js\?v=20261215a/);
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
    assert.match(html, /royalBootstrapState = \{ stage: 'starting'/);
    assert.doesNotMatch(html, /window\.setTimeout\(function \(\) \{[\s\S]*?4000\);/);
    assert.match(appSource, /restoredCacheAvailable \? 5000 : 30000/);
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
    const storeSource = fs.readFileSync(path.join(root, 'royal-store.js'), 'utf8');
    // الجلسة المحلية تُستعاد من المخزن قبل المصادقة السحابية (الترتيب هو الضمان).
    assert.match(appSource, /import \{[^}]*loadCache[^}]*\} from "\.\/royal-store\.js"/);
    assert.match(appSource, /function cacheLocalData\(\) \{\s*warehouseCache = null;\s*saveCache\(localData\);/);
    assert.match(appSource, /async function loadCachedData\(\) \{\s*try \{\s*const cached = await loadCache\(\);/);
    assert.match(appSource, /async function initializeDB\(\) \{\s*await restoreLocalSession\(\);/);
    assert.ok(
        appSource.indexOf('await restoreLocalSession();') < appSource.indexOf('await signInAnonymously(auth);'),
        'local session must be restored before cloud sign-in'
    );
    assert.match(appSource, /async function restoreLocalSession\(\) \{\s*await loadCachedData\(\);/);
    assert.match(appSource, /async function finishBootstrap\(offline = false\)[\s\S]*?window\.renderItems\(\);/);
    // إفراغ فوري عند الإخفاء/الإغلاق: الكتابة مؤجلة فلا يجوز أن تضيع آخر حركة.
    assert.match(appSource, /visibilitychange[\s\S]{0,120}flushCache\(\)/);
    assert.match(appSource, /pagehide[\s\S]{0,60}flushCache\(\)/);
    assert.match(appSource, /ADMIN_PASSWORD_HASH_KEY/);
    assert.match(appSource, /verifyCachedAdminPassword/);

    // المخزن: IndexedDB عبر Dexie، كتابة كاملة مؤجلة، ورجوع آمن لـlocalStorage.
    assert.match(storeSource, /import Dexie from '\.\/vendor\/dexie\/dexie\.min\.mjs'/);
    assert.ok(fs.existsSync(path.join(root, 'vendor', 'dexie', 'dexie.min.mjs')));
    assert.match(storeSource, /const \{ password, \.\.\.safeSettings \} = \(data && data\.settings\) \|\| \{\}/);
    assert.match(storeSource, /requestIdleCallback/);
    assert.match(storeSource, /function useLocalStorageFallback\(\)/);
    // طبقة الجوال تقرأ نفس مفتاح localStorage: الترحيل ممنوع عليها حتى ما ينكسر كاشها.
    assert.match(storeSource, /document\.documentElement\.classList\.contains\('is-mobile'\)/);
    assert.match(storeSource, /if \(isMobile\) \{\s*useLocalStorageFallback\(\);/);
    assert.match(storeSource, /if \(mode === 'localstorage'\) \{ legacyWrite\(data\); return; \}/);
    // الترحيل يتحقق بالقراءة ومطابقة العدد، وغير مدمّر: يُبقي مفتاح localStorage
    // مجمّداً حتى الاسترجاع بضغطة يلقى كاش Offline موجود، وعلم الترحيل يمنع
    // إعادة كتابة نسخة قديمة فوق بيانات أحدث في IndexedDB.
    assert.match(storeSource, /bulkGet\(records\.map\(r => r\.k\)\)/);
    assert.match(storeSource, /if \(!countsMatch\) throw new Error\('migration count mismatch'\)/);
    assert.match(storeSource, /const MIGRATED_FLAG = 'royal_idb_migrated_v1'/);
    assert.match(storeSource, /if \(localStorage\.getItem\(MIGRATED_FLAG\) === '1'\) return;/);
    assert.doesNotMatch(storeSource, /localStorage\.removeItem\(LEGACY_KEY\)/, 'migration must not destroy the legacy offline cache');
    assert.ok(
        storeSource.lastIndexOf("localStorage.setItem(MIGRATED_FLAG, '1')") > storeSource.indexOf('migration count mismatch'),
        'migration flag may only be set after verified migration'
    );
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

test('cloud deletions are durable: recorded, server-confirmed and retried', () => {
    assert.match(appSource, /royal_pending_deletes_v1/, 'pending-delete ledger key present');
    assert.match(appSource, /const remove = r => \{[\s\S]*?readPendingDeletes\(\);[\s\S]*?p\[pathStr\] = Date\.now\(\); writePendingDeletes\(p\);/, 'remove records the path into the ledger');
    assert.match(appSource, /async function flushDelete\(pathStr\) \{[\s\S]*?await fbRemove\(r\);[\s\S]*?await get\(r\);[\s\S]*?if \(!snap\.exists\(\)\) \{ const p = readPendingDeletes\(\); delete p\[pathStr\]/, 'flushDelete removes then confirms with a read before clearing the ledger');
    assert.match(appSource, /catch \(_\) \{[\s\S]*?\}\s*return false;/, 'a failed flush keeps the entry for retry');
    assert.match(appSource, /window\.addEventListener\('online'[\s\S]*?flushPendingDeletes\(\);/, 'retries on reconnect');
    assert.match(appSource, /scheduleCloudApply\(\);\s*flushPendingDeletes\(\);/, 'retries after each cloud sync');
    assert.match(appSource, /startPendingDeleteLoop\(\);\s*flushPendingDeletes\(\);/, 'retries on boot and on a timer');
    assert.doesNotMatch(appSource, /addToBlackBox\('remove'/, 'deletions no longer rely on the fragile blackbox remove path');
});

test('cloud apply skips list rebuilds when only unrelated collections change', () => {
    // بصمة الفواتير والاشتراكات حسّاسة للمحتوى (مجموع+عدد النشِط+طول الاسم) لا للطول فقط
    assert.match(appSource, /const invoiceSig = \(list\) => \{[\s\S]*?sum \+= Math\.round\(num\(it\.total\)\);[\s\S]*?if \(it\.type === 'active'\) active\+\+;[\s\S]*?nameHash[\s\S]*?return `\$\{len\}\|\$\{max\}\|\$\{sum\}\|\$\{active\}\|\$\{nameHash\}`;/, 'invoiceSig captures total/active/name');
    assert.match(appSource, /const subSig = \(list\) => \{[\s\S]*?totalValue\)\) \+ Math\.round\(num\(it\.consumedAmount\)\)/, 'subSig captures balance/consumed');
    // إعادة رسم القوائم المفتوحة مشروطة بتغيّر بصمة مجموعتها فقط
    assert.match(appSource, /const invChanged = invSig !== lastInvSig;/, 'tracks invoice-signature change');
    assert.match(appSource, /mInv && mInv\.style\.display === 'flex' && invChanged/, 'past invoices rebuild only on invoice change');
    assert.match(appSource, /mActive && mActive\.style\.display === 'flex' && warehouseChanged/, 'warehouse rebuilds on invoice, delivery-log or date change');
    assert.match(appSource, /mSubs && mSubs\.style\.display === 'flex' && sChanged/, 'cashier subs rebuild only on subscription change');
    // الباقات ثابتة: لا تُعاد كل نبضة سحابية، بل فقط إذا فرغ الحاوي
    assert.match(appSource, /if \(window\.renderPackages && \(!pkgs \|\| pkgs\.children\.length === 0\)\)/, 'static packages re-render only when emptied');
    // بناء الباقات بلصقة واحدة بدل += داخل الحلقة
    assert.doesNotMatch(appSource, /container\.innerHTML \+= `[\s\S]*?package-card/, 'packages built once, not appended per item');
});

test('offline queue no longer stalls forever on one poisoned task', () => {
    // حركة مرفوضة (permission-denied) تُتخطّى وتستمر الدورة بدل break الذي يجمّد الباقي
    assert.match(appSource, /if \(code === 'permission-denied'\) \{[\s\S]*?failCount[\s\S]*?continue;/, 'permission-denied task is skipped and counted, loop continues');
    assert.match(appSource, /const stillQueued = readBlackBox\(\)\.some\(i => i\.id === task\.id\);/, 're-checks task still queued before applying');
    // أخطاء الشبكة لا تزال تحفظ الترتيب بوقف الدورة (break) — لا تفكيك متعمّد للترتيب
    assert.match(appSource, /نوقف هذه الدورة كاملة[\s\S]*?break;/, 'network errors still break to preserve ordering');
    // لا يكسر onValue دوّامة إعادة المحاولة على حركة معطوبة لا نهائياً: يوجد عدّاد
    assert.match(appSource, /failCount: \(i\.failCount \|\| 0\) \+ 1/, 'failure counter incremented for auditing');
});

test('onValue skips unchanged collections via a guarded node hash and always falls back safely', () => {
    // القفل القديم: child.hash() غير مكشوف علنياً بالنسخة المضمّنة وكان يرمي كل نبضة.
    // الآن نمرّ عبر العقدة الداخلية _node.hash() داخل حرس، مع رجوع كامل إذا ما توفرت.
    assert.doesNotMatch(appSource, /child\.hash\(\)/, 'no direct child.hash() call (unsupported by the vendored SDK)');
    assert.match(appSource, /const childHash = \(child\) => \{\s*try \{\s*const n = child && child\._node;\s*return \(n && typeof n\.hash === 'function'\) \? n\.hash\(\) : null;\s*\} catch \(_\) \{ return null; \}/, 'hash access is guarded and returns null when unavailable');
    assert.match(appSource, /const lastCollHash = new Map\(\)/);
    assert.match(appSource, /lastCollHash\.clear\(\)/, 'hash cache cleared when the cloud base is empty');
    // البوابة: إذا البصمة متطابقة نرجع بلا فكّ ولا تطبيع؛ وإذا null نكمل دائماً.
    assert.match(appSource, /if \(h !== null\) \{\s*if \(lastCollHash\.get\(key\) === h\) return;\s*nextCollHash\.set\(key, h\);\s*\}\s*anyChanged = true;[\s\S]*?nextData\[key\] = cleanData\(child\.val\(\)\);/, 'unchanged collections are skipped and changed collections are staged');
    assert.match(appSource, /const rebuild = \(key\) => \{/, 'rebuild reads each child snapshot directly');
    ['invoices','catalog','expenses','debts','logs','partnerTx','subscriptions','payments'].forEach(k => {
        assert.match(appSource, new RegExp("rebuild\\('" + k + "'\\);"), 'collection ' + k + ' is rebuilt from its child');
    });
    assert.doesNotMatch(appSource, /asRecord\(snapshot\.val\(\)\)/, 'no full snapshot.val() materialization each tick');
    // الإعدادات تُقرأ من عقدتها فقط عند تغيّرها
    assert.match(appSource, /asRecord\(settingsChild\.val\(\)\)/, 'settings read from the child snapshot');
    assert.match(appSource, /const settingsChanged = settingsHash === null \|\| lastCollHash\.get\('settings'\) !== settingsHash/, 'settings gate falls back when hash unavailable');
    // تجميع مبيعات اليوم يعمل في كل نبضة طبيعية (سلوك صحيح آمن)، ولا يُتخطّى إلا عند انقلاب اليوم
    assert.match(appSource, /\} else \{\s*window\.recalculateDailySales\(\);\s*\}/, 'recalculateDailySales runs on normal ticks');
    // التطبيع/الربط يُتخطّى فقط إذا ما تغيّرت ولا مجموعة ولا الإعدادات (بيانات متطابقة = no-op).
    assert.match(appSource, /if \(anyChanged \|\| settingsChanged\) normalizeLocalData\(nextData\);\s*localData = nextData;[\s\S]*?cloudReady = true;\s*if \(anyChanged \|\| settingsChanged\) \{\s*linkLegacyPayments\(\);\s*cacheLocalData\(\);\s*\}/, 'snapshot is normalized before publication and cloud writes');
    // التطبيع صار مرة وحدة: rebuild ما عاد يطبّع الفواتير والأصناف قبل normalizeLocalData.
    assert.doesNotMatch(appSource, /mkList\(normalizeInvoice\)/, 'no double normalization of invoices');
    assert.doesNotMatch(appSource, /rebuild\('catalog', \(raw\) => normalizeCatalog/, 'no double normalization of catalog');
});

test('admin login modal has a dismissible X close button hidden on the mobile lock screen', () => {
    assert.match(html, /id="modal-admin-login"[\s\S]*?class="admin-login-close"[\s\S]*?onclick="window\.closeModals\(\)"/, 'X close button present in the admin login modal');
    assert.match(styleSource, /#modal-admin-login \.admin-login-close \{[\s\S]*?position: absolute;/, 'close button styled and positioned');
    assert.match(styleSource, /#modal-admin-login\.m-lock-screen \.admin-login-close \{ display: none; \}/, 'X hidden on the mobile lock screen so the gate stays intact');
});

test('white glass (gold) scrollbar is visibly contrasted, not window-coloured', () => {
    assert.match(noirSource, /html\[data-theme="gold"\] ::-webkit-scrollbar-track \{\s*background: rgba\(10, 15, 20, \.07\);/, 'gold scrollbar track given a visible tint');
    assert.match(noirSource, /html\[data-theme="gold"\] ::-webkit-scrollbar-thumb \{[\s\S]*?background: linear-gradient\(180deg, #d4af37, #a8861c\);/, 'gold scrollbar thumb given a solid visible gradient');
    assert.match(noirSource, /html\[data-theme="gold"\] ::-webkit-scrollbar-thumb:hover \{/, 'gold scrollbar thumb has a hover state');
});

test('VIP subscription edit merges manual remaining-balance adjustment clamped to package value', () => {
    assert.match(html, /id="edit-sub-balance-input"/, 'balance input added to the edit-subscription modal');
    assert.match(html, /id="edit-sub-balance-now"[\s\S]*?id="edit-sub-balance-max"/, 'current balance and ceiling are displayed');
    assert.match(appSource, /const curRemaining = Math\.max\(0, num\(sub\.totalValue\) - num\(sub\.consumedAmount\)\);[\s\S]*?balInput\.value = String\(curRemaining\);/, 'openEditSubModal populates the balance fields');
    // الرصيد = قيمة الباقة - المستهلك، ويُثبَّت ضمن [0, قيمة الباقة]
    assert.match(appSource, /const wanted = Math\.min\(Math\.max\(0, num\(balInputEl\.value\)\), totalVal\);[\s\S]*?sub\.consumedAmount = Math\.max\(0, totalVal - wanted\);/, 'balance edit clamps and rewrites consumedAmount only');
    assert.match(appSource, /balanceChanged = true;\s*balanceDelta = wanted - oldRemaining;/, 'manual balance change is tracked for the log');
});

test('pickup payment reorders the VIP option first with an info banner for subscribed customers', () => {
    assert.match(html, /id="pickup-vip-info"/, 'VIP info banner element exists in the pickup modal');
    ['pickup-btn-cash', 'pickup-btn-electronic', 'pickup-btn-credit', 'pickup-btn-sub', 'pickup-btn-partial', 'pickup-btn-cancel'].forEach(id => {
        assert.match(html, new RegExp('id="' + id + '"'), 'payment button ' + id + ' has a stable id for reordering');
    });
    assert.match(appSource, /window\.applyPickupVIPLayout\(inv\);/, 'confirmPickup applies the VIP layout');
    assert.match(appSource, /const order = \{ 'pickup-btn-sub': 0, 'pickup-btn-cash': 1[\s\S]*?'pickup-btn-cancel': 9 \};/, 'subscription button ordered first, cancel last');
    assert.match(appSource, /window\.findActiveSubForInvoice = \(inv\) => \{[\s\S]*?remaining <= 0\) return;[\s\S]*?phone === sPhone[\s\S]*?name === sName/, 'subscription matched by phone then name, only when balance remains');
    assert.match(styleSource, /#modal-pickup-payment \.pickup-vip-highlight \{[\s\S]*?box-shadow:/, 'VIP option gets a distinctive highlight');
});

test('partial delivery splits an order into a first archived installment and a second active one, preserving totals and deposit', () => {
    const writes = [];
    const sets = [];
    const alerts = [];
    const inv = {
        id: 'INV-1', dailyNumber: 7, type: 'active', date: '2026-12-14', time: '10:00', timestamp: 1700000000000,
        subTotal: 10000, discount: 0, total: 10000,
        items: [{ id: 'a', name: 'قميص', serviceName: 'غسل وكوي', price: 2500, qty: 2 }, { id: 'b', name: 'بنطال', serviceName: 'كوي', price: 5000, qty: 1 }],
        customer: { name: 'علي', phone: '07', pickupDate: '', pickupTime: '', paid: 3000, remaining: 7000, remainingPaid: 0, subDeducted: 0 },
        notes: ''
    };
    const qtyMap = { 0: 2, 1: 0 }; // سلّم قميصين، ولا شيء من البنطال
    const context = {
        window: {
            showAlert(msg, type) { alerts.push({ msg, type: type || 'warning' }); }, logAction() {}, recalculateDailySales() {},
            renderCashierSubs() {}, renderAdminSubs() {}, openActiveOrders() {},
            findActiveSubForInvoice() { return null; }, escapeHTML(s) { return String(s); }, printInvoice() { return Promise.resolve(); }
        },
        document: {
            getElementById() { return { style: {}, innerText: '', disabled: false, classList: { contains: () => false, add() {}, remove() {} } }; },
            querySelector(sel) { const m = /data-idx="(\d+)"/.exec(sel); const idx = m ? +m[1] : 0; return { value: String(qtyMap[idx] || 0) }; }
        },
        localData: { invoices: [inv], payments: [], debts: [], subscriptions: [] },
        partialState: { invoiceId: 'INV-1', depositChoice: 'first', subId: null },
        pendingPickupId: 'INV-1',
        database: {},
        ref(db, p) { return p; },
        update(path, patch) { writes.push([path, patch]); },
        set(path, val) { sets.push([path, val]); },
        remove() {},
        num(value) { const p = Number(value); return Number.isFinite(p) ? p : 0; },
        money(v) { return String(v); },
        generateInvoiceID() { return 'ROYAL-TEST-1'; },
        getRealTime() { return { timestamp: 1700099999999, date: '2026-12-14', time: '12:00' }; },
        autoPrintEnabled() { return false; },
        updateUI() {}
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('confirmPartialDelivery'), context);
    context.window.confirmPartialDelivery('cash');

    assert.ok(alerts.every(a => a.type === 'success'), 'only a success alert, no error or warning');
    assert.ok(alerts.some(a => a.msg.includes('التسليم الجزئي')), 'partial-delivery success message shown');
    assert.equal(context.localData.invoices.length, 2, 'a first-installment invoice was added');
    const first = context.localData.invoices.find(i => i.id === 'ROYAL-TEST-1');
    const second = context.localData.invoices.find(i => i.id === 'INV-1');
    assert.ok(first && second, 'both installments exist');

    // المجاميع محفوظة: دفعة أولى + ثانية = المجموع الأصلي
    assert.equal(first.total + second.total, 10000, 'installment totals sum to the original total');
    assert.equal(first.total, 5000, 'first installment total = delivered gross (قميصان)');
    assert.equal(second.total, 5000, 'second installment total = remaining (بنطال)');

    // الدفعة الأولى: مُسلَّمة (archived)، قطعتها المختارة فقط، ونفس رقم الطلب
    assert.equal(first.type, 'archived', 'first installment archived to past invoices');
    assert.equal(first.dailyNumber, 7, 'first installment keeps the same order number');
    assert.equal(first.items.length, 1, 'first installment carries only delivered items');
    assert.equal(first.items[0].name, 'قميص');
    assert.equal(first.items[0].qty, 2);
    assert.equal(first.paymentType, 'cash');
    assert.equal(first.customer.paid, 3000, 'deposit allocated to the first installment');
    assert.equal(first.customer.remaining, 0, 'first installment fully settled');
    assert.equal(first.customer.remainingPaid, 2000, 'cash collected now = total minus deposit');

    // الدفعة الثانية: باقية في المستودع (active) بنفس الاسم ورقم الطلب، بالقطع المتبقية
    assert.equal(second.type, 'active', 'second installment stays active in the warehouse');
    assert.equal(second.dailyNumber, 7, 'second installment keeps the same order number');
    assert.equal(second.items.length, 1, 'second installment carries only remaining items');
    assert.equal(second.items[0].name, 'بنطال');
    assert.equal(second.items[0].qty, 1);
    assert.equal(second.customer.paid, 0, 'no deposit left for the second installment in this choice');
    assert.equal(second.customer.remaining, 5000, 'second installment remaining due preserved');

    // سجل الدفع المستقل للدفعة الأولى (اليوم) — يُحتسب في مبيعات اليوم دون تكرار
    assert.equal(context.localData.payments.length, 1, 'one payment recorded for the first installment');
    assert.equal(context.localData.payments[0].amount, 2000);
    assert.equal(context.localData.payments[0].type, 'دفع كاش (متبقي طلب)');
    assert.equal(context.localData.payments[0].invoiceId, 'ROYAL-TEST-1');

    // السحابة: الدفعة الأولى عُقدة جديدة، والثانية تحديث للعقدة الأصلية
    assert.ok(sets.some(s => s[0] === 'royal_data/invoices/ROYAL-TEST-1'), 'first installment written as a new cloud node');
    assert.ok(sets.some(s => s[0] === 'royal_data/payments/' + context.localData.payments[0].id), 'payment written to cloud');
    assert.ok(writes.some(w => w[0] === 'royal_data/invoices/INV-1'), 'second installment patched on the original cloud node');
});

test('future style and motion work stays compositor-friendly and respects reduced motion', () => {
    // الموشن يُحرّك فقط opacity/transform (لا خصائص تخطيط تُسبب reflow) — حماية للسلاسة مستقبلاً
    assert.match(glassMotionSource, /transform: 'translateY\([\s\S]*?opacity:/, 'modal motion animates transform and opacity only');
    assert.doesNotMatch(glassMotionSource, /animate\([^)]*\b(width|height|margin|padding|top|left|right|bottom)\b:/, 'no layout-triggering properties are animated');
    assert.match(glassMotionSource, /function reduced\(\)/, 'reduced-motion preference is detected');
    assert.match(glassMotionSource, /if \(reduced\(\) \|\| !noir\(\)\) return;/, 'animations short-circuit under reduced motion / non-glass themes');
    // أي حركة جديدة تُضاف عبر نفس مسار Web Animations API المركَّب على GPU
    assert.match(glassMotionSource, /function anim\(/, 'shared compositor-friendly animation helper is the single motion path');
});

// ---- نظام الأيقونات: مكتبة FontAwesome أساساً + لوغوات SVG مخصّصة مضافة ----
const customLogos = require(path.join(root, 'custom-logos.js'));

test('custom logo registry renders SVG at the same size and color model as the FontAwesome library', () => {
    assert.equal(customLogos.count(), 0, 'no bespoke glyphs ship by default; the original library is untouched');
    assert.equal(customLogos.has('nope'), false);
    assert.equal(customLogos.isValue('svg:nope'), false);
    assert.deepEqual(customLogos.list(), []);
    // عند إضافة لوغو، يُرسم بنفس مقاس/لون أيقونة المكتبة (1em + currentColor) فيتطابق الستايل والتأثير.
    customLogos._LOGOS.__t = { ar: 'تجربة', vb: '0 0 100 100', svg: '<path d="M0 0h10v10H0z"/>' };
    const out = customLogos.render('__t');
    assert.match(out, /^<svg class="item-icon"/, 'uses the same item-icon class as the library icon');
    assert.match(out, /width="1em" height="1em"/, 'sized by font-size exactly like a FontAwesome <i>');
    assert.match(out, /fill="currentColor"/, 'colored by the theme like a FontAwesome <i>');
    assert.match(out, /viewBox="0 0 100 100"/, 'keeps the source viewBox so any vectorized logo fits');
    assert.ok(customLogos.isValue('svg:__t'), 'a registered logo is a selectable icon value');
    delete customLogos._LOGOS.__t;
});

test('imported logos retain only inert vector geometry', () => {
    const source = fs.readFileSync(path.join(root, 'tools', 'make-logo.mjs'), 'utf8');
    const start = source.indexOf('function normalizeSvg(src) {');
    const end = source.indexOf('function register(', start);
    const context = vm.createContext({});
    vm.runInContext(source.slice(start, end), context);
    const result = context.normalizeSvg('<svg viewBox="0 0 24 24" onload="bad()"><script>bad()</script><foreignObject><div>bad</div></foreignObject><use href="https://invalid.example"/><path d="M0 0h10v10H0z" onclick="bad()" style="fill:red"/><g transform="translate(2 3)"><circle r="2"/></g></svg>');
    assert.equal(result.vb, '0 0 24 24');
    assert.match(result.inner, /<path d="M0 0h10v10H0z"\/>/);
    assert.match(result.inner, /transform="translate\(2 3\)"/);
    assert.doesNotMatch(result.inner, /script|foreignObject|href|onclick|style|bad/);
    assert.throws(() => context.normalizeSvg('<svg viewBox="0 0 Infinity 24"><path/></svg>'));
});

test('icon resolution is FontAwesome-first with an optional custom svg: slot', () => {
    assert.match(appSource, /window\.itemIconHTML = \(item\) =>/, 'a single icon resolver exists');
    assert.match(appSource, /fa-solid \$\{window\.escapeHTML\(ic \|\| 'fa-shirt'\)\} item-icon/, 'FontAwesome is the default render, with a sane fallback');
    assert.match(appSource, /ic\.indexOf\('svg:'\) === 0 && window\.royalCustomLogos && window\.royalCustomLogos\.has/, 'custom svg: slot used only when a logo is registered');
    assert.match(appSource, /const buildIconPicker = /, 'shared picker builder exists');
    assert.match(appSource, /royalCustomLogos\.list\(\)/, 'picker appends registered custom logos after the library icons');
    assert.match(appSource, /isKnownIconValue\(selectedIcon\) \? selectedIcon : availableIcons\[0\]/, 'new-service default is a library icon');
    assert.match(appSource, /isKnownIconValue\(selectedIcon\) \? selectedIcon : 'fa-shirt'/, 'edit-service default is a library icon');
});

test('custom logo tooling and wiring keep the original library primary', () => {
    assert.match(html, /<script src="custom-logos\.js"><\/script>/, 'custom-logo registry is loaded');
    assert.ok(html.indexOf('custom-logos.js') < html.indexOf('src="app.js"'), 'registry loads before the app module');
    assert.match(html, /id="new-srv-icon" value="fa-shirt"/, 'add-service default is a FontAwesome icon');
    assert.doesNotMatch(html, /service-icons\.js/, 'the rejected bespoke-glyph engine is gone from the page');
    assert.doesNotMatch(appSource, /royalServiceIcons/, 'no references to the rejected engine remain in app.js');
    assert.match(styleSource, /svg\.item-icon \{ display: inline-block; vertical-align: middle; width: 1em; height: 1em; \}/, 'svg logos are sized to match the library exactly');
    assert.doesNotMatch(styleSource, /rsi-pop/, 'no extra animation — the hover effect stays identical to the library');
    assert.ok(fs.existsSync(path.join(root, 'tools', 'make-logo.mjs')), 'the logo-making script ships with the project');
});

// ---- الرفع الانتقائي للسحابة: ما يُرفع إلا السجل اللي تغيّر فعلاً ----
function extractSaveDataToCloud() {
    const start = appSource.indexOf('function saveDataToCloud(');
    assert.notEqual(start, -1, 'saveDataToCloud must exist');
    const rest = appSource.slice(start);
    const m = /\r?\n\}\r?\n/.exec(rest);
    assert.ok(m, 'saveDataToCloud must have a complete body');
    return rest.slice(0, m.index + m[0].length);
}

function makeUploadSandbox() {
    const ctx = {
        uploadedSigs: new Map(),
        calls: [],
        alerts: [],
        failNext: false,
        cloudReady: true,
        cacheWrites: 0,
        localData: {
            catalog: [{ id: 'C1', name: 'غسيل', price: 1000 }],
            debts: [],
            partnerTx: [],
            subscriptions: [{ id: 'S1', customerName: 'علي', totalValue: 5000 }],
            payments: [{ id: 'P1', amount: 3000 }, { id: 'P2', amount: 4000 }],
            settings: { name: 'رويال', phone: '0780', address: 'الكوفة' },
        },
        asList: (v) => (Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : [])),
        cacheLocalData() { ctx.cacheWrites++; },
        updateUI() {},
        ref: (_db, p) => p,
        database: {},
        update: (_r, updates) => {
            ctx.calls.push(updates);
            return ctx.failNext ? Promise.reject(new Error('offline')) : Promise.resolve();
        },
        window: {
            recalculateDailySales() {},
            showAlert(msg) { ctx.alerts.push(msg); },
        },
    };
    vm.createContext(ctx);
    vm.runInContext(extractSaveDataToCloud() + '\nthis.save = saveDataToCloud;', ctx);
    ctx.settle = () => new Promise((r) => setImmediate(r));
    return ctx;
}

test('cloud save uploads every record once, then only what actually changed', async () => {
    const ctx = makeUploadSandbox();
    ctx.save();
    await ctx.settle();
    assert.equal(ctx.calls.length, 1);
    assert.deepEqual(Object.keys(ctx.calls[0]).sort(), [
        'royal_data/catalog/C1',
        'royal_data/payments/P1',
        'royal_data/payments/P2',
        'royal_data/settings/address',
        'royal_data/settings/name',
        'royal_data/settings/phone',
        'royal_data/subscriptions/S1',
    ], 'first save seeds the cloud exactly like the original full upsert');

    // نفس البيانات مرة ثانية: ماكو ولا كتابة سحابية ولا إزعاج لبقية الأجهزة
    ctx.save();
    await ctx.settle();
    assert.equal(ctx.calls.length, 1, 'an unchanged save must not touch the network at all');
    assert.equal(ctx.cacheWrites, 2, 'the local cache is still written every time');

    // حركة مالية وحدة: سجل واحد يترفع، مو 775
    ctx.localData.payments[1].amount = 4500;
    ctx.save();
    await ctx.settle();
    assert.equal(ctx.calls.length, 2);
    assert.deepEqual(Object.keys(ctx.calls[1]), ['royal_data/payments/P2']);
    assert.equal(ctx.calls[1]['royal_data/payments/P2'].amount, 4500);

    // إضافة سجل جديد تنرفع، والحذف ينسي البصمة حتى لو رجع نفس المعرف
    ctx.localData.payments.push({ id: 'P3', amount: 700 });
    ctx.save();
    await ctx.settle();
    assert.deepEqual(Object.keys(ctx.calls[2]), ['royal_data/payments/P3']);
    ctx.localData.payments = ctx.localData.payments.filter((p) => p.id !== 'P3');
    ctx.save();
    await ctx.settle();
    assert.equal(ctx.calls.length, 3, 'removing a record uploads nothing');
    ctx.localData.payments.push({ id: 'P3', amount: 700 });
    ctx.save();
    await ctx.settle();
    assert.deepEqual(Object.keys(ctx.calls[3]), ['royal_data/payments/P3'], 'a re-added id is uploaded again');
});

test('a failed cloud upload is never remembered as sent, so the record is retried', async () => {
    const ctx = makeUploadSandbox();
    ctx.save();
    await ctx.settle();
    ctx.calls.length = 0;

    ctx.localData.payments[0].amount = 9000;
    ctx.failNext = true;
    ctx.save();
    await ctx.settle();
    assert.deepEqual(Object.keys(ctx.calls[0]), ['royal_data/payments/P1']);
    assert.equal(ctx.alerts.length, 1, 'the failure is still surfaced to the cashier');

    ctx.failNext = false;
    ctx.save();
    await ctx.settle();
    assert.equal(ctx.calls.length, 2, 'the unsent financial record must be retried, not silently dropped');
    assert.deepEqual(Object.keys(ctx.calls[1]), ['royal_data/payments/P1']);
    assert.equal(ctx.calls[1]['royal_data/payments/P1'].amount, 9000);
});

test('force sync and an empty cloud base both bypass the delta gate', async () => {
    const ctx = makeUploadSandbox();
    ctx.save();
    await ctx.settle();
    ctx.save(true);
    await ctx.settle();
    assert.equal(ctx.calls.length, 2);
    assert.equal(Object.keys(ctx.calls[1]).length, 7, 'the manual sync button still repairs drift by uploading everything');

    assert.match(appSource, /saveDataToCloud\(true\); \/\/ يجبر الصندوق على رفع المتغيرات/, 'forceSyncCloud forces a full upload');
    assert.match(appSource, /lastCollHash\.clear\(\);\s*\n\s*uploadedSigs\.clear\(\);/, 'a wiped cloud base forgets every sent signature');
});

test('cloud delta gate is exact-content and commits only after a successful write', () => {
    const src = extractSaveDataToCloud();
    assert.match(src, /function saveDataToCloud\(force = false\)/);
    assert.match(src, /if \(force\) uploadedSigs\.clear\(\);/);
    assert.match(src, /const sig = JSON\.stringify\(item\);/, 'exact content comparison — no lossy hash that could skip a financial record');
    assert.match(src, /if \(sigs\.get\(item\.id\) === sig\) return;/);
    assert.match(src, /update\(ref\(database\), updates\)\.then\(\(\) => \{\s*\n\s*for \(const \[key, id, sig\] of committed\) sigsFor\(key\)\.set\(id, sig\);/, 'signatures are committed only inside the success handler');
    assert.doesNotMatch(src, /updates\['royal_data\/settings\/name'\] = localData\.settings\.name;/, 'settings are gated too, not written unconditionally');
    assert.match(appSource, /const uploadedSigs = new Map\(\);/, 'the sent-content memory is module state');
    assert.ok(appSource.indexOf('const uploadedSigs') < appSource.indexOf('async function initializeDB'), 'declared before the sync engine uses it');
});

test('the legacy localStorage mirror is healed so a one-click restore still boots offline', () => {
    const store = fs.readFileSync(path.join(root, 'royal-store.js'), 'utf8');
    assert.match(store, /async function ensureLegacyMirror\(\)/, 'a heal path exists');
    assert.match(store, /if \(localStorage\.getItem\(LEGACY_KEY\) !== null\) return;/, 'it is a no-op once the mirror exists — never a recurring write');
    assert.match(store, /if \(!records\.some\(Boolean\)\) return;/, 'it never writes an empty mirror over a real cache');
    assert.match(store, /legacyWrite\(joinRecords\(records\)\);/, 'the mirror is rebuilt from the verified IndexedDB records');
    assert.match(store, /await migrateLegacy\(\);\s*\n\s*await ensureLegacyMirror\(\);\s*\n\s*mode = 'idb';/, 'heal runs once at open, before the store is declared ready');
    assert.doesNotMatch(store, /localStorage\.removeItem\(LEGACY_KEY\)/, 'nothing ever deletes the legacy cache');
});

test('log rendering filters by date and text before sorting, and paints only the visible window', () => {
    const start = appSource.indexOf('window.renderLogs = ');
    assert.notEqual(start, -1);
    const src = appSource.slice(start, appSource.indexOf('\n};', start));
    assert.match(src, /\.filter\(log => \{[\s\S]*?ts < startTimestamp \|\| ts > endTimestamp[\s\S]*?\}\)\s*\r?\n\s*\.sort\(\(a, b\) => num\(b\.timestamp\) - num\(a\.timestamp\)\)/, 'only the in-range rows are sorted');
    assert.match(src, /if \(!filterText\) return true;/, 'the text filter runs inside the same pass, before the sort');
    assert.doesNotMatch(src, /\[\.\.\.\(localData\.logs \|\| \[\]\)\]\.sort/, 'the full-history sort is gone');
    assert.doesNotMatch(src, /sorted\.forEach/, 'rows are no longer built for the whole history');
    assert.match(src, /renderVirtualRows\(tbody, visible, rowHTML, 5\);/, 'long log ranges paint only the visible window');
});

test('log rendering keeps newest-first order and never reorders the source array', () => {
    const rows = [];
    const inputs = {
        'logs-table-body': {},
        'log-search-text': { value: '' },
        'log-date-from': { value: '2026-12-01' },
        'log-date-to': { value: '2026-12-02' }
    };
    const at = (d, h) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00`).getTime();
    const logs = [
        { id: 'L1', date: '2026-12-01', time: '09:00', timestamp: at('2026-12-01', 9), type: 'إضافة', details: 'فاتورة قديمة', amount: 1000 },
        { id: 'L2', date: '2026-11-30', time: '08:00', timestamp: at('2026-11-30', 8), type: 'حذف', details: 'خارج المدى', amount: 500 },
        { id: 'L3', date: '2026-12-02', time: '11:00', timestamp: at('2026-12-02', 11), type: 'تعديل', details: 'أحدث سجل', amount: 2000 },
        { id: 'L4', date: '2026-12-01', time: '10:00', timestamp: at('2026-12-01', 10), type: 'إضافة', details: 'سجل وسط', amount: 1500 }
    ];
    const orderBefore = logs.map(l => l.id).join(',');
    const context = {
        window: { escapeHTML: v => String(v), escapeJS: v => JSON.stringify(String(v ?? '')) },
        document: { getElementById(id) { return inputs[id] || { style: {} }; } },
        localData: { logs },
        num(v) { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; },
        renderVirtualRows(tbody, list, rowHTML) { rows.push(...list.map(rowHTML)); }
    };
    vm.createContext(context);
    vm.runInContext(extractFunction('renderLogs'), context);
    context.window.renderLogs();
    assert.equal(rows.length, 3, 'the out-of-range log is dropped');
    assert.match(rows[0], /أحدث سجل/);
    assert.match(rows[1], /سجل وسط/);
    assert.match(rows[2], /فاتورة قديمة/);
    assert.equal(logs.map(l => l.id).join(','), orderBefore, 'rendering must not reorder the source array');

    rows.length = 0;
    inputs['log-search-text'].value = 'وسط';
    context.window.renderLogs();
    assert.equal(rows.length, 1);
    assert.match(rows[0], /سجل وسط/);
});

// ---- بوابة التغيير بالـhash: لازم تكشف التغيير فعلاً، وما تكتم المزامنة ----
function extractSyncGate() {
    const start = appSource.indexOf('const cleanData = (data) => {');
    assert.notEqual(start, -1, 'cleanData must exist inside the onValue handler');
    const marker = "rebuild('payments');";
    const end = appSource.indexOf(marker, start);
    assert.notEqual(end, -1, 'the per-collection rebuild chain must exist');
    return appSource.slice(start, end + marker.length);
}

function makeGateContext(hashes, data) {
    const ctx = {
        lastCollHash: new Map(),
        localData: {},
        yieldBootstrap: async () => {},
        hashes,
        data,
        asList: (v) => (Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : [])),
        snapshot: {
            child(key) {
                const h = ctx.hashes[key];
                return {
                    _node: typeof h === 'function' ? { hash: h } : (h === 'NO-NODE' ? undefined : { hash: () => h }),
                    val: () => ctx.data[key],
                };
            },
        },
    };
    vm.createContext(ctx);
    ctx.run = () => vm.runInContext('(async function(){const nextData = {...localData}; const nextCollHash = new Map(lastCollHash); const preparing = true;' + extractSyncGate() + '; this.__anyChanged = anyChanged; localData = nextData; for(const [key, hash] of nextCollHash) lastCollHash.set(key, hash); }).call(this);', ctx);
    return ctx;
}

test('the sync gate rebuilds a collection exactly when its content hash changes', async () => {
    const keys = ['invoices', 'catalog', 'expenses', 'debts', 'logs', 'partnerTx', 'subscriptions', 'payments'];
    const hashes = {}; const data = {};
    keys.forEach((k, i) => { hashes[k] = 'h1-' + k; data[k] = [{ id: k + '-1', n: i }]; });
    const ctx = makeGateContext(hashes, data);

    await ctx.run();
    assert.equal(ctx.__anyChanged, true, 'first tick must rebuild everything');
    keys.forEach((k) => assert.equal(ctx.localData[k].length, 1, k + ' rebuilt on first tick'));

    // نفس البصمات: ولا مجموعة تنعاد، ولا أي تطبيع بلا فائدة
    const sentinel = [{ id: 'SENTINEL' }];
    ctx.localData.invoices = sentinel;
    await ctx.run();
    assert.equal(ctx.__anyChanged, false, 'an unchanged tick must not rebuild anything');
    assert.equal(ctx.localData.invoices, sentinel, 'unchanged collections are left untouched');

    // تغيير مجموعة وحدة: هي وحدها تنعاد
    hashes.logs = 'h2-logs';
    data.logs = [{ id: 'logs-1' }, { id: 'logs-2' }];
    await ctx.run();
    assert.equal(ctx.__anyChanged, true);
    assert.equal(ctx.localData.logs.length, 2, 'the changed collection is rebuilt');
    assert.equal(ctx.localData.invoices, sentinel, 'every other collection is still skipped');

    // تكرار التغيير بنفس البصمة الجديدة: يرجع يتخطّى
    await ctx.run();
    assert.equal(ctx.__anyChanged, false);
});

test('a missing or throwing node hash always falls back to a full rebuild', async () => {
    const keys = ['invoices', 'catalog', 'expenses', 'debts', 'logs', 'partnerTx', 'subscriptions', 'payments'];
    const hashes = {}; const data = {};
    keys.forEach((k) => { hashes[k] = 'h1-' + k; data[k] = [{ id: k + '-1' }]; });
    const ctx = makeGateContext(hashes, data);
    await ctx.run();

    // العقدة الداخلية ما موجودة → البوابة لازم تتخطّى الحرس وتبني دائماً
    hashes.invoices = 'NO-NODE';
    data.invoices = [{ id: 'invoices-1' }, { id: 'invoices-2' }];
    await ctx.run();
    assert.equal(ctx.localData.invoices.length, 2, 'no _node means rebuild, never a silent skip');

    // hash ترمي → نفس الشي: رجوع كامل آمن
    hashes.logs = () => { throw new Error('hash unavailable'); };
    data.logs = [{ id: 'logs-1' }, { id: 'logs-2' }, { id: 'logs-3' }];
    await ctx.run();
    assert.equal(ctx.localData.logs.length, 3, 'a throwing hash must not break live sync');

    // والمجموعة اللي بصمتها ثابتة تبقى متخطّاة حتى بهالظروف
    const sentinel = [{ id: 'SENTINEL' }];
    ctx.localData.payments = sentinel;
    await ctx.run();
    assert.equal(ctx.localData.payments, sentinel);
});

// ---- المحفظة: الاحتساب يبدأ من 1 كانون الأول 2026، بكل النسخ وبلا حذف بيانات ----
const WALLET_RAZAQ = 'أحمد رزاق العامري';
const WALLET_SHABA = 'أحمد شاكر شبع';
const WALLET_EPOCH_EXPECTED = new Date('2026-12-01T00:00:00').getTime();

function walletFixture() {
    const PRE = WALLET_EPOCH_EXPECTED - 86400000;
    const DEC = WALLET_EPOCH_EXPECTED + 86400000;
    const JAN = new Date('2027-01-05T10:00:00').getTime();
    return {
        invoices: [
            { id: 'I-PRE', timestamp: PRE, type: 'cash', total: 1000000 },
            { id: 'I-DEC', timestamp: DEC, type: 'cash', total: 200000 },
            { id: 'I-JAN', timestamp: JAN, type: 'archived', total: 50000, customer: { paid: 50000 } },
        ],
        payments: [
            { id: 'P-PRE', timestamp: PRE, type: 'دفعة', amount: 70000 },
            { id: 'P-DEC', timestamp: DEC, type: 'دفعة', amount: 20000 },
            { id: 'P-VIP', timestamp: DEC, type: 'إلغاء اشتراك VIP', amount: 5000 },
        ],
        expenses: [
            { id: 'E-PRE', timestamp: PRE, amount: 300000 },
            { id: 'E-DEC', timestamp: DEC, amount: 40000 },
        ],
        partnerTx: [
            { id: 'T-PRE', timestamp: PRE, account: WALLET_RAZAQ, type: 'إيداع', amount: 999999, date: '30/11/2026', time: '10:00', reason: 'قديم' },
            { id: 'T-DEC', timestamp: DEC + 1000, account: WALLET_RAZAQ, type: 'سحب', amount: 10000, date: '2/12/2026', time: '11:00', reason: 'سحب' },
            { id: 'T-JAN', timestamp: JAN, account: WALLET_SHABA, type: 'إيداع', amount: 25000, date: '5/1/2027', time: '09:00', reason: 'إيداع' },
        ],
    };
}

// 200000 + 50000 + 20000 − 5000 = 265000 مبيعات، و40000 مصروفات
const WALLET_EXPECT = { sales: 265000, expenses: 40000, base: 112500, razaq: 102500, shaba: 137500 };

function extractWalletBlock(src) {
    const start = src.indexOf('// --- الحسابات التراكمية للمحفظة');
    assert.notEqual(start, -1, 'the wallet section must exist');
    const end = src.indexOf('\n};', start);
    assert.notEqual(end, -1, 'the wallet section must be complete');
    return src.slice(start, end);
}

function extractWalletEpoch(src) {
    const m = /const WALLET_EPOCH = [^\r\n]*\r?\n\s*const inWalletEra = [^\r\n]*/.exec(src);
    assert.ok(m, 'WALLET_EPOCH and inWalletEra must be declared together');
    return m[0];
}

function runWalletApp(src) {
    const els = {};
    const el = (id) => (els[id] = els[id] || { innerText: '', innerHTML: '', style: {} });
    const data = walletFixture();
    const snapshot = JSON.stringify(data);
    let rendered = null;
    const ctx = {
        localData: data,
        document: { getElementById: el },
        window: { escapeHTML: (v) => String(v ?? ''), plainText: (v) => String(v ?? '') },
        renderRows: (tbody, rows) => { rendered = rows.join(''); },
        num: (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; },
    };
    vm.createContext(ctx);
    const code = extractWalletEpoch(src) + '\n' + extractWalletBlock(src) +
        '\nreturn { sales: lifetimeSales, expenses: lifetimeExpenses, base: baseShare, razaq: razaqBal, shaba: shabaBal };';
    const out = vm.runInContext('(function(){' + code + '\n})()', ctx, { timeout: 10000 });
    const rowsHtml = rendered !== null ? rendered : el('wallet-transactions-body').innerHTML;
    const digits = (s) => Number(String(s).replace(/[^\d.-]/g, ''));
    return {
        ...out,
        shownRazaq: digits(el('wallet-ahmed-razaq').innerText),
        shownShaba: digits(el('wallet-ahmed-shaba').innerText),
        historical: [...rowsHtml.matchAll(/dir="ltr">([^<]*)</g)].map((m) => digits(m[1])),
        rowCount: (rowsHtml.match(/<tr>/g) || []).length,
        untouched: JSON.stringify(data) === snapshot,
    };
}

function runWalletShell(src) {
    const start = src.indexOf('function walletFigures()');
    assert.notEqual(start, -1, 'walletFigures must exist in the mobile shell');
    const rest = src.slice(start);
    const m = /\r?\n    \}/.exec(rest);
    assert.ok(m, 'walletFigures must be complete');
    const data = walletFixture();
    const snapshot = JSON.stringify(data);
    const ctx = { window: { royalDataRead: () => data }, WB_ACCOUNTS: [WALLET_RAZAQ, WALLET_SHABA] };
    vm.createContext(ctx);
    const code = extractWalletEpoch(src) + '\n' + rest.slice(0, m.index + m[0].length) + '\nreturn walletFigures();';
    const f = vm.runInContext('(function(){' + code + '\n})()', ctx, { timeout: 10000 });
    const bal = (name) => f.share + f.acc[name].dep - f.acc[name].wd;
    return {
        sales: f.sales, expenses: f.expenses, base: f.share,
        razaq: bal(WALLET_RAZAQ), shaba: bal(WALLET_SHABA),
        txCounted: f.acc[WALLET_RAZAQ].n + f.acc[WALLET_SHABA].n,
        untouched: JSON.stringify(data) === snapshot,
    };
}

test('the wallet counts only from 1 December 2026, identically in every copy', () => {
    for (const [label, src] of [['desktop', appSource], ['AdminPhone', mobileAdminApp]]) {
        assert.match(extractWalletEpoch(src), /new Date\('2026-12-01T00:00:00'\)/, label + ': the start is a fixed date, not a rolling month');
        const r = runWalletApp(src);
        assert.equal(r.sales, WALLET_EXPECT.sales, label + ': pre-December sales are excluded');
        assert.equal(r.expenses, WALLET_EXPECT.expenses, label + ': pre-December expenses are excluded');
        assert.equal(r.base, WALLET_EXPECT.base, label + ': half of the era net profit');
        assert.equal(r.razaq, WALLET_EXPECT.razaq, label + ': a pre-December deposit no longer inflates the balance');
        assert.equal(r.shaba, WALLET_EXPECT.shaba, label + ': January still accumulates on top of December');
        assert.equal(r.shownRazaq, WALLET_EXPECT.razaq, label + ': the card shows the same number');
        assert.equal(r.shownShaba, WALLET_EXPECT.shaba, label + ': the card shows the same number');
        assert.equal(r.rowCount, 2, label + ': pre-December transfers are not listed');
        assert.deepEqual(r.historical, [137500, 77500], label + ': the running balance per transfer respects the same start');
        assert.ok(r.untouched, label + ': no historical record is deleted or mutated');
    }

    const shell = runWalletShell(mobileAdminShell);
    assert.equal(shell.sales, WALLET_EXPECT.sales, 'shell: same sales');
    assert.equal(shell.expenses, WALLET_EXPECT.expenses, 'shell: same expenses');
    assert.equal(shell.base, WALLET_EXPECT.base, 'shell: same share');
    assert.equal(shell.razaq, WALLET_EXPECT.razaq, 'shell: same razaq balance');
    assert.equal(shell.shaba, WALLET_EXPECT.shaba, 'shell: same shaba balance');
    assert.equal(shell.txCounted, 2, 'shell: pre-December transfer not counted');
    assert.ok(shell.untouched, 'shell: no data deleted or mutated');

    const desktop = runWalletApp(appSource);
    assert.deepEqual([shell.sales, shell.expenses, shell.razaq, shell.shaba],
        [desktop.sales, desktop.expenses, desktop.razaq, desktop.shaba],
        'the breakdown sheet must never disagree with the two cards');
});

test('the wallet start is declared in the mobile shell too, and the UI names it', () => {
    assert.match(mobileAdminShell, /const WALLET_EPOCH = new Date\('2026-12-01T00:00:00'\)/);
    assert.match(mobileAdminShell, /منذ 1 كانون الأول 2026/, 'the breakdown sheet states the start date');
    for (const [label, doc] of [['desktop', html], ['AdminPhone', mobileAdminHtml]]) {
        assert.match(doc, /الاحتساب يبدأ من/, label + ': the wallet section explains the start');
        assert.match(doc, /تراكمي من 1 كانون الأول 2026/, label + ': both partner cards name the start');
        assert.doesNotMatch(doc, /الرصيد الفعلي \(بناءً على التراكمي\)/, label + ': the old unbounded wording is gone');
    }
});

test('a long invoice day paints only the visible window and keeps the cap notice out of the table', () => {
    const day = '2026-12-10';
    const ts = new Date(day + 'T08:00:00').getTime();
    const invoices = [];
    for (let i = 0; i < 350; i++) {
        invoices.push({ id: 'INV-' + i, date: day, timestamp: ts + i * 1000, type: 'cash', total: 1000 + i, customer: { name: 'زبون ' + i } });
    }
    const notice = { style: {}, textContent: '' };
    const tbody = { innerHTML: '' };
    let painted = null;
    const ctx = {
        localData: { invoices },
        document: { getElementById(id) {
            if (id === 'invoices-list-body') return tbody;
            if (id === 'inv-cap-notice') return notice;
            if (id === 'inv-date-filter') return { value: day };
            if (id === 'inv-search-text') return { value: '' };
            return { style: {} };
        } },
        renderVirtualRows(target, list, rowHTML, cols) { painted = { target, list, cols, html: list.map(rowHTML).join('') }; },
        getRealTime: () => ({ date: day }),
        num: (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; },
        money: (v) => String(v),
        window: { escapeHTML: (v) => String(v ?? ''), escapeJS: (v) => JSON.stringify(String(v ?? '')) },
    };
    vm.createContext(ctx);
    vm.runInContext(extractFunction('openPreviousInvoices'), ctx);
    ctx.window.openPreviousInvoices();

    assert.equal(painted.cols, 5, 'the invoice table has five columns');
    assert.equal(painted.list.length, 300, 'the display cap still bounds the worst case');
    assert.equal(notice.style.display, 'block');
    assert.match(notice.textContent, /50 فاتورة إضافية/);
    assert.doesNotMatch(painted.html, /empty-row/, 'the notice is no longer a table row, so row heights stay uniform');
    assert.equal(invoices[0].id, 'INV-0', 'the source array keeps its order');

    notice.style.display = '';
    ctx.document.getElementById = (id) => {
        if (id === 'inv-search-text') return { value: 'زبون 7' };
        if (id === 'inv-date-filter') return { value: day };
        if (id === 'inv-cap-notice') return notice;
        if (id === 'invoices-list-body') return tbody;
        return { style: {} };
    };
    ctx.window.openPreviousInvoices();
    assert.ok(painted.list.length < 300, 'searching narrows the list');
    assert.equal(notice.style.display, 'none', 'the notice hides when nothing is capped');
});

function warehouseFixture() {
    const invoice = (id, date, type, qty, timestamp) => ({ id, date, type, timestamp,
        dailyNumber: 7, items: [{ qty }], total: 1000, customer: { name: id } });
    const today = '2026-12-16';
    const invoices = [
        invoice('B', today, 'active', 4, 200),
        invoice('A', '2026-12-15', 'active', 3, 100),
        invoice('B-part', today, 'archived', 2, 200),
        invoice('C', today, 'archived', 1, 300),
        invoice('D', today, 'active', 5, 400),
        invoice('E', '2026-12-14', 'archived', 6, 50),
        invoice('M', today, 'archived', 2, 500),
        invoice('CASH', today, 'cash', 99, 600)
    ];
    const log = (id, date, type, timestamp) => ({ snapshot: { id }, date, type, timestamp });
    return { invoices, logs: [
        log('B-part', '2026-12-15', 'تسليم جزئي', 1),
        log('B-part', today, 'تسليم جزئي', 2),
        log('C', '2026-12-15', 'تسليم طلب', 3),
        log('D', today, 'تسليم طلب', 4),
        log('D', today, 'استرجاع تسليم', 5),
        log('E', today, 'تسليم طلب (ذمة)', 6)
    ] };
}

function warehouseContext(data = warehouseFixture()) {
    const context = { localData: data, num: v => Number(v) || 0,
        getRealTime: () => ({ date: '2026-12-16' }) };
    vm.createContext(context);
    vm.runInContext(extractVirtualHelpers(), context);
    return context;
}

test('warehouse counters count pieces and preserve intake across partial delivery and reverts', () => {
    const context = warehouseContext();
    const before = JSON.stringify(context.localData);
    const model = vm.runInContext('getWarehouseModel()', context);
    assert.equal(model.received, 14);
    assert.equal(model.current, 12);
    assert.equal(model.delivered, 8, 'latest delivery date counts once; intake date is not delivery date');
    assert.deepEqual(Array.from(model.active, i => i.id), ['D', 'B', 'A'], 'newest first, oldest (serial 1) at the bottom');
    assert.deepEqual(Array.from(model.serials.values()), [1, 2, 3]);
    assert.equal(JSON.stringify(context.localData), before, 'building the model must not edit financial data');
    assert.equal(vm.runInContext('getWarehouseModel()', context), model, 'prepared model is reused');

    context.localData.invoices.find(i => i.id === 'D').type = 'archived';
    context.localData.logs.push({ snapshot: { id: 'D' }, date: '2026-12-16', type: 'تسليم طلب (VIP)', timestamp: 10 });
    const updated = vm.runInContext('getWarehouseModel()', context);
    assert.equal(updated.current, 7);
    assert.equal(updated.delivered, 13);
    context.getRealTime = () => ({ date: '2026-12-17' });
    const nextDay = vm.runInContext('getWarehouseModel()', context);
    assert.equal(nextDay.received, 0);
    assert.equal(nextDay.delivered, 0);
    assert.equal(nextDay.current, 7);
});

test('warehouse search keeps stable serials with newest first and summary counts', () => {
    const context = warehouseContext();
    const tbody = makeVirtualTbody();
    const cells = Object.fromEntries(['warehouse-received-today', 'warehouse-current-pieces', 'warehouse-delivered-today'].map(id => [id, {}]));
    const query = { value: 'D' };
    context.document = { getElementById(id) { return id === 'active-orders-body' ? tbody : id === 'active-search-text' ? query : cells[id] || null; } };
    context.window = { escapeHTML: v => String(v || ''), escapeJS: v => JSON.stringify(String(v || '')) };
    context.asText = v => String(v == null ? '' : v);
    context.money = v => String(v);
    vm.runInContext(extractFunction('renderActiveOrders'), context);
    context.window.renderActiveOrders();
    assert.match(tbody.html, /warehouse-serial">3<\/td>/, 'filtering must not renumber D to 1');
    assert.equal(cells['warehouse-current-pieces'].textContent, '12');
    assert.equal(cells['warehouse-received-today'].textContent, '14');
    assert.equal(cells['warehouse-delivered-today'].textContent, '8');
    query.value = '';
    context.window.renderActiveOrders();
    assert.deepEqual([...tbody.html.matchAll(/data-order-id="([^"]+)"/g)].map(m => m[1]), ['D', 'B', 'A']);
});

test('unchanged cloud ticks never rebuild the warehouse DOM mid-scroll', () => {
    const context = warehouseContext();
    const tbody = makeVirtualTbody();
    const cells = Object.fromEntries(['warehouse-received-today', 'warehouse-current-pieces', 'warehouse-delivered-today'].map(id => [id, {}]));
    context.document = { getElementById(id) { return id === 'active-orders-body' ? tbody : id === 'active-search-text' ? { value: '' } : cells[id] || null; } };
    context.window = { escapeHTML: v => String(v || ''), escapeJS: v => JSON.stringify(String(v || '')) };
    context.asText = v => String(v == null ? '' : v);
    context.money = v => String(v);
    vm.createContext(context);
    vm.runInContext(extractFunction('renderActiveOrders'), context);
    context.window.renderActiveOrders();
    assert.equal(tbody.writes, 1);
    context.window.renderActiveOrders();
    context.window.renderActiveOrders();
    assert.equal(tbody.writes, 1, 'identical content must not touch the DOM again');
    assert.equal(cells['warehouse-current-pieces'].textContent, '12', 'counters still refresh on skipped ticks');
    context.localData.invoices.find(i => i.id === 'D').customer.paid = 999;
    context.window.renderActiveOrders();
    assert.equal(tbody.writes, 2, 'a real deposit change repaints');
    assert.match(tbody.html, /999/);
});

test('invoice details expose phone, pickup, intake and a live minute age', () => {
    for (const id of ['view-inv-phone-row', 'view-inv-phone', 'view-inv-pickup-row', 'view-inv-pickup', 'view-inv-age-row', 'view-inv-age']) {
        assert.equal((html.match(new RegExp('id="' + id + '"', 'g')) || []).length, 1);
    }
    assert.match(appSource, /window\.viewInvoice[\s\S]*?view-inv-phone-row[\s\S]*?view-inv-pickup-row[\s\S]*?startAgeTicker\(\);/);
    assert.match(appSource, /ageTicker = setInterval\(\(\) => \{[\s\S]*?data-age-ts[\s\S]*?\}, 30000\);/);
    const context = warehouseContext();
    const now = Date.now();
    assert.equal(vm.runInContext(`formatAge(${now})`, context), 'أقل من دقيقة');
    assert.equal(vm.runInContext(`formatAge(${now - 5 * 60000})`, context), '5 دقيقة');
    assert.equal(vm.runInContext(`formatAge(${now - (2 * 60 + 7) * 60000})`, context), '2 س و7 د');
    assert.equal(vm.runInContext(`formatAge(${now - (3 * 24 + 4) * 3600000})`, context), '3 يوم و4 س');
});

test('bootstrap prepares views once and does not dismiss until the local write completes', async () => {
    const calls = [];
    let finishWrite;
    const pendingWrite = new Promise(resolve => { finishWrite = resolve; });
    const state = { stage: 'starting', progress: 0, ready: false };
    const bar = { style: {} }, status = {};
    const context = {
        window: { royalBootstrapState: state, setTimeout, renderItems: () => calls.push('items'),
            renderPackages: () => calls.push('packages'), renderCart: () => calls.push('cart') },
        document: { getElementById: () => status, querySelector: () => bar },
        localData: { catalog: [] }, lastCatalogSig: '', collectionSig: () => 'ready',
        cacheLocalData: () => calls.push('cache'), getWarehouseModel: () => calls.push('warehouse'),
        updateUI: () => calls.push('ui'), flushCache: () => pendingWrite,
        dismissLoadingScreen: () => calls.push('dismiss')
    };
    vm.createContext(context);
    const start = appSource.indexOf('const yieldBootstrap = ');
    const end = appSource.indexOf('\nfunction dismissLoadingScreen()', start);
    vm.runInContext(appSource.slice(start, end), context);
    const first = vm.runInContext('finishBootstrap()', context);
    const second = vm.runInContext('finishBootstrap()', context);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(context.window.royalBootstrapState.ready, false);
    assert.equal(calls.includes('dismiss'), false);
    finishWrite();
    await Promise.all([first, second]);
    assert.equal(context.window.royalBootstrapState.ready, true);
    assert.equal(bar.style.width, '100%');
    assert.deepEqual(calls, ['cache', 'warehouse', 'items', 'packages', 'cart', 'ui', 'dismiss']);
});

function snapshotTestContext(ready) {
    const initial = { catalog: [{ id: 'C', timestamp: 1, prices: { wash_iron: 10 } }],
        invoices: [{ id: 'I', type: 'active' }], subscriptions: [{ id: 'S', consumedAmount: 0 }],
        logs: [], payments: [], debts: [], expenses: [], partnerTx: [], settings: {} };
    const incoming = { ...initial, catalog: [{ id: 'C', timestamp: 1, prices: { wash_iron: 99 } }],
        subscriptions: [{ id: 'S', consumedAmount: 80 }], lastDate: new Date().toDateString() };
    let yields = 0;
    const context = {
        localData: initial, cloudReady: false, isFirstLoad: true, lastCollHash: new Map(),
        bootstrapFinishing: ready ? Promise.resolve() : null, splashTimer: 0,
        lastCatalogSig: '1:1', warehouseVersion: 0, uploadedSigs: new Map(),
        asList: value => Array.isArray(value) ? value : value ? Object.values(value) : [],
        asRecord: value => value || {}, normalizeLocalData() {}, linkLegacyPayments() {},
        cacheLocalData() {}, updateSyncStatus() {}, setBootstrapProgress() {},
        ensureLocalCatalog() {}, rememberAdminPassword() {}, flushPendingDeletes() {},
        scheduleCloudApply() {}, finishBootstrap: async () => {},
        window: { royalBootstrapState: { ready }, clearTimeout() {}, recalculateDailySales() {} },
        yieldBootstrap: async () => {
            yields++;
            assert.equal(context.localData, initial, 'no partially rebuilt collection is exposed');
            assert.equal(context.localData.subscriptions[0].consumedAmount, 0);
            assert.equal(context.cloudReady, false, 'cloud writes stay disabled during hydration');
        },
        snapshot: { exists: () => true, child: key => ({
            _node: { hash: () => 'hash-' + key }, val: () => incoming[key]
        }) }
    };
    vm.createContext(context);
    const start = appSource.indexOf('async function applySnapshot(snapshot) {');
    const end = appSource.indexOf('async function drainSnapshots()', start);
    vm.runInContext(appSource.slice(start, end), context);
    context.yields = () => yields;
    return context;
}

test('cloud hydration publishes all collections atomically before enabling writes', async () => {
    const context = snapshotTestContext(false);
    await vm.runInContext('applySnapshot(snapshot)', context);
    assert.equal(context.yields(), 3);
    assert.equal(context.localData.subscriptions[0].consumedAmount, 80);
    assert.equal(context.localData.catalog[0].prices.wash_iron, 99);
    assert.equal(context.cloudReady, true);
    assert.equal(context.warehouseVersion, 1);
});

test('late cloud hydration invalidates cached prices even with unchanged catalog count and timestamp', async () => {
    const context = snapshotTestContext(true);
    await vm.runInContext('applySnapshot(snapshot)', context);
    assert.equal(context.yields(), 0, 'an interactive session never yields a partial cloud update');
    assert.equal(context.lastCatalogSig, '', 'the next UI apply must refresh cached service handlers');
    assert.equal(context.localData.catalog[0].prices.wash_iron, 99);
});

test('an open warehouse refreshes on log-only snapshots and day changes but not unrelated ticks', () => {
    let tick, renders = 0;
    const context = {
        localData: { invoices: [], catalog: [], logs: [], subscriptions: [] },
        asList: value => value || [], num: value => Number(value) || 0,
        getRealTime: () => ({ date: context.today }), today: '2026-12-16',
        document: { getElementById: id => id === 'modal-active-orders' ? { style: { display: 'flex' } } : null },
        window: { setTimeout: fn => { tick = fn; return 1; }, clearTimeout() {},
            renderActiveOrders: () => { renders++; } },
        renderItems() {}, updateUI() {}, cacheLocalData() {}
    };
    vm.createContext(context);
    const start = appSource.indexOf('let cloudApplyTimer = null;');
    const end = appSource.indexOf('async function initializeDB()', start);
    vm.runInContext(appSource.slice(start, end), context);
    const apply = () => { vm.runInContext('scheduleCloudApply()', context); tick(); };
    apply();
    assert.equal(renders, 1);
    apply();
    assert.equal(renders, 1);
    vm.runInContext('warehouseVersion++', context);
    apply();
    assert.equal(renders, 2, 'a delivery-log-only update refreshes the counter');
    context.today = '2026-12-17';
    apply();
    assert.equal(renders, 3, 'day rollover refreshes the daily counters');
});

test('warehouse hierarchy and light glass effects apply without removing actions', () => {
    for (const id of ['warehouse-received-today', 'warehouse-current-pieces', 'warehouse-delivered-today']) {
        assert.equal((html.match(new RegExp('id="' + id + '"', 'g')) || []).length, 1);
    }
    assert.match(styleSource, /\.warehouse-stat-primary strong \{ font-size: 36px;/);
    assert.match(styleSource, /\.warehouse-stat \{[^}]*align-items: center; text-align: center;/);
    assert.match(styleSource, /#active-orders-body td \{ white-space: nowrap;/);
    assert.match(styleSource, /#active-orders-body td\.warehouse-age \{ white-space: normal;/);
    assert.match(html, /<th>الاستلام والمدة<\/th>/);
    assert.doesNotMatch(html.slice(html.indexOf('id="modal-active-orders"'), html.indexOf('id="modal-custom-confirm"')), /<th>رقم الهاتف<\/th>/);
    assert.match(appSource, /active\.reverse\(\);/);
    assert.match(appSource, /data-age-ts="\$\{ageTs\}"/);
    assert.match(noirSource, /html\.is-desktop\[data-theme="noir"\] \.modal-overlay \{[^}]*backdrop-filter: blur\(7px\) saturate\(130%\);/);
    assert.match(styleSource, /html\.is-desktop\[data-theme="gold"\] \.modal-overlay \{ backdrop-filter: blur\(7px\);/);
    assert.match(html, /<th scope="col">تسلسل<\/th>/);
    assert.match(noirSource, /html\.is-desktop\[data-theme="noir"\] \.invoices-table tbody tr,[\s\S]*?box-shadow: none !important;/);
    assert.match(noirSource, /html\.is-desktop\[data-theme="noir"\] body::before \{ filter: none; \}/);
    assert.match(appSource, /pendingSnapshot = snapshot;\s*drainSnapshots\(\);/);
    assert.match(appSource, /while \(pendingSnapshot\) \{[\s\S]*?await applySnapshot\(snapshot\);/);
    assert.match(appSource, /rebuild\('logs'\);\s*if \(preparing\) await yieldBootstrap\(\);/);
});
