// استيراد مكتبات فايربيس مع تغليف دوال الرفع (rename) لبرمجة الصندوق الأسود
import { initializeApp } from "./vendor/firebase/firebase-app.js";
import { getDatabase, ref as fbRef, set as fbSet, get, onValue, update as fbUpdate, remove as fbRemove } from "./vendor/firebase/firebase-database.js";
import { getAuth, signInAnonymously } from "./vendor/firebase/firebase-auth.js";
import { initStore, saveCache, loadCache, flushCache, storeMode } from "./royal-store.js";

const firebaseConfig = {
    apiKey: "AIzaSyDtuPp8juKTJFSZv6Cdmtrli2NfFDKUnkw",
    authDomain: "roylairon.firebaseapp.com",
    databaseURL: "https://roylairon-default-rtdb.europe-west1.firebasedatabase.app",
    projectId: "roylairon",
    storageBucket: "roylairon.firebasestorage.app",
    messagingSenderId: "1065374551442",
    appId: "1:1065374551442:web:2b9bbdfb1144d289cb854b",
    measurementId: "G-KXKMGMZSNX"
};

const app = initializeApp(firebaseConfig);
const database = getDatabase(app);
const auth = getAuth(app);

/* بداية احتساب محفظة الشركاء: 1 كانون الأول 2026. سجلات الأشهر السابقة تبقى
   محفوظة بالسحابة مثل ما هي وما تنحذف، بس ما تدخل بالحساب. من هذا التاريخ
   فصاعداً يتراكم الرصيد طبيعياً شهر فوق شهر بلا أي تغيير آخر. */
const WALLET_EPOCH = new Date('2026-12-01T00:00:00').getTime();
const inWalletEra = (ts) => num(ts) >= WALLET_EPOCH;

// =========================================================
// --- 📴 الصندوق الأسود: محرك الأوفلاين والمزامنة الذكية ---
// =========================================================
const pathMap = new WeakMap();

// 1. اعتراض مسارات فايربيس
const ref = (db, pathStr) => {
    const r = fbRef(db, pathStr);
    pathMap.set(r, pathStr || '/');
    return r;
};

// 2. التخزين في الصندوق الأسود عند انقطاع الإنترنت
const readBlackBox = () => {
    try {
        const queue = JSON.parse(localStorage.getItem('royal_offline_queue') || '[]');
        return Array.isArray(queue) ? queue.filter(task => task && typeof task.pathStr === 'string' && ['set', 'update', 'remove'].includes(task.method)) : [];
    } catch (_) {
        return [];
    }
};

const writeBlackBox = queue => {
    try { localStorage.setItem('royal_offline_queue', JSON.stringify(queue)); } catch (_) {}
};

const addToBlackBox = (method, pathStr, payload) => {
    const queue = readBlackBox();
    queue.push({ method, pathStr, payload, id: Date.now() + '-' + Math.random().toString(36).slice(2) });
    writeBlackBox(queue);
    cacheLocalData();

    if (queue.length === 1) window.showAlert('انقطع الإنترنت! 📴 سيتم حفظ عملك محلياً ورفعه تلقائياً لاحقاً.', 'warning');
    updateSyncStatus();
};

// 3. محرك تفريغ الصندوق ورفع البيانات عند عودة الإنترنت
let blackBoxFlushPromise = null;
window.processBlackBox = () => {
    if (blackBoxFlushPromise) return blackBoxFlushPromise;
    blackBoxFlushPromise = (async () => {
        if (!navigator.onLine) return;
        let queue = readBlackBox();
        if (queue.length === 0) return;

        window.showAlert(`عودة الاتصال! جاري مزامنة ${queue.length} حركات من الصندوق الأسود... ⏳`, 'warning');

        for (const task of queue) {
            const stillQueued = readBlackBox().some(i => i.id === task.id);
            if (!stillQueued) continue; // نُفِّذت أو أُزيلت أثناء الدوران
            try {
                const r = fbRef(database, task.pathStr === '/' ? undefined : task.pathStr);
                if (task.method === 'set') await fbSet(r, task.payload);
                else if (task.method === 'update') await fbUpdate(r, task.payload);
                else if (task.method === 'remove') await fbRemove(r);

                queue = readBlackBox().filter(item => item.id !== task.id);
                writeBlackBox(queue);
            } catch (err) {
                const code = (err && (err.code || err.name)) || '';
                if (code === 'permission-denied') {
                    // حركة مرفوضة من السيرفر (بيانات تالفة/صلاحيات) لا يجوز أن توقف
                    // بقية الطابور: نتخطّاها وحدها ونُبقيها للمراجعة، ولا نحذف مالاً.
                    const flagged = readBlackBox().map(i => i.id === task.id ? Object.assign({}, i, { failCount: (i.failCount || 0) + 1 }) : i);
                    writeBlackBox(flagged);
                    console.error('تخطّي حركة مرفوضة من الصندوق الأسود:', task.pathStr, code);
                    continue;
                }
                // خطأ شبكة/انقطاع: نوقف هذه الدورة كاملة كي لا نفقد ترتيب الحركات،
                // وتُعاد كلها عند أول اتصال قادم.
                console.error('خطأ مزامنة (سيتم المحاولة لاحقاً):', err);
                break;
            }
        }

        updateSyncStatus();
        if (queue.length === 0) window.showAlert('✅ تمت المزامنة! جميع بيانات الأوفلاين الآن في السحابة.', 'success');
    })().finally(() => {
        blackBoxFlushPromise = null;
    });
    return blackBoxFlushPromise;
};

window.addEventListener('online', () => {
    updateSyncStatus();
    window.processBlackBox();
    flushPendingDeletes();
});

// 4. الجدار الذكي: تغليف دوال الرفع لتمر عبر الصندوق الأسود أولاً
const set = (r, data) => {
    const pathStr = pathMap.get(r) || r.toString();
    const persist = () => {
        cacheLocalData();
        return data;
    };
    if (!navigator.onLine) {
        addToBlackBox('set', pathStr, data);
        return Promise.resolve(persist());
    }
    return Promise.resolve()
        .then(() => fbSet(r, data))
        .then(persist)
        .catch(() => {
            addToBlackBox('set', pathStr, data);
            return persist();
        });
};
const update = (r, data) => {
    const pathStr = pathMap.get(r) || r.toString();
    const persist = () => {
        cacheLocalData();
        return data;
    };
    if (!navigator.onLine) {
        addToBlackBox('update', pathStr, data);
        return Promise.resolve(persist());
    }
    return Promise.resolve()
        .then(() => fbUpdate(r, data))
        .then(persist)
        .catch(() => {
            addToBlackBox('update', pathStr, data);
            return persist();
        });
};
// سجل حذف دائم ومؤكّد: fbRemove وحده قد يضيع مع النت المتقطّع (يُحلّ محلياً لكن
// لا يصل السيرفر)، وصندوق الأوفلاين كان يتوقف عند أول خطأ فلا يُعيد المحاولة.
// الآن كل حذف يُسجَّل بنيّته ويعاد حتى يؤكد السيرفر زوال المسار فعلاً — فيُشفى
// الشبح تلقائياً، وهذا يصلح حذف الاشتراكات والفواتير والأصناف والديون معاً.
const PENDING_DEL_KEY = 'royal_pending_deletes_v1';
const readPendingDeletes = () => {
    try { const o = JSON.parse(localStorage.getItem(PENDING_DEL_KEY) || '{}'); return (o && typeof o === 'object' && !Array.isArray(o)) ? o : {}; }
    catch (_) { return {}; }
};
const writePendingDeletes = o => { try { localStorage.setItem(PENDING_DEL_KEY, JSON.stringify(o)); } catch (_) {} };

async function flushDelete(pathStr) {
    if (!pathStr || pathStr === '/' || !navigator.onLine) return false;
    try {
        const r = fbRef(database, pathStr);
        await fbRemove(r);
        const snap = await get(r);
        if (!snap.exists()) { const p = readPendingDeletes(); delete p[pathStr]; writePendingDeletes(p); return true; }
    } catch (_) { /* أبقِهِ في السجل لإعادة المحاولة لاحقاً */ }
    return false;
}
function flushPendingDeletes() {
    if (!navigator.onLine) return;
    const keys = Object.keys(readPendingDeletes());
    if (keys.length === 0) return;
    keys.forEach(flushDelete);
}
let pendingDelTimer = null;
function startPendingDeleteLoop() {
    if (pendingDelTimer) return;
    pendingDelTimer = window.setInterval(flushPendingDeletes, 15000);
}

const remove = r => {
    const pathStr = pathMap.get(r) || r.toString();
    if (pathStr && pathStr !== '/') {
        const p = readPendingDeletes(); p[pathStr] = Date.now(); writePendingDeletes(p);
    }
    cacheLocalData();
    return Promise.resolve().then(() => flushDelete(pathStr));
};
// =========================================================

// المتغيرات العامة
let localData = {
    catalog: [], invoices: [], expenses: [], debts: [], logs: [], payments: [], // تمت إضافة payments
    dailySalesCash: 0, dailySalesElectronic: 0, lastDate: new Date().toDateString()
};
let currentCart = [];
let editingInvoiceId = null;
let pendingItem = null;
let cloudReady = false;

const renderRows = (tbody, rows) => {
    if (window.RoyalRuntime) window.RoyalRuntime.renderRows(tbody, rows);
    else if (tbody) tbody.innerHTML = rows.join('');
};
const debounce = (fn, wait = 150) => window.RoyalRuntime?.debounce(fn, wait) || fn;

window.searchLogs = debounce(() => window.renderLogs(), 120);
window.searchInvoices = debounce(() => window.openPreviousInvoices(), 120);
window.searchActiveOrders = debounce(() => window.renderActiveOrders(), 120);
window.searchCashierSubs = debounce(() => window.renderCashierSubs(), 120);
window.handleCartDiscountInput = debounce(() => window.renderCart(), 80);
// --- جدار الحماية: توكن الجلسة لمنع التجاوز برمجياً ---
let secureAdminToken = null;

// --- التدخل الجراحي الأمني: محرك الوقت العالمي (بغداد/النجف) لمنع تلاعب الكاشير ---
// يقوم بجلب الوقت من خادم عالمي مع حساب فرق الوقت بين الاستجابة والتنفيذ
let globalTimeOffset = 0;
let isTimeSynced = false;

async function syncGlobalTime() {
    // خادم الوقت العالمي بطيء أو ميت غالباً (كان يعلّق الإقلاع ~7 ثوانٍ):
    // مهلة قصيرة + خوادم بديلة + تخزين الفرق محلياً ساعة كاملة لتقليل الإنترنت.
    const CACHE_KEY = 'royal_time_offset_v1';
    try {
        const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
        if (cached && Date.now() - cached.at < 60 * 60 * 1000) {
            globalTimeOffset = num(cached.offset);
            isTimeSynced = true;
            return;
        }
    } catch (e) {}

    const SOURCES = [
        'https://worldtimeapi.org/api/timezone/Asia/Baghdad',
        'https://timeapi.io/api/time/current/zone?timeZone=Asia/Baghdad'
    ];
    const parse = (url, data) => url.includes('timeapi.io') ? new Date(data.dateTime).getTime() : new Date(data.datetime).getTime();

    for (const url of SOURCES) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
            const response = await fetch(url, { signal: controller.signal });
            if (!response.ok) throw new Error('Network response was not ok');
            const data = await response.json();
            globalTimeOffset = parse(url, data) - Date.now();
            isTimeSynced = true;
            try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), offset: globalTimeOffset })); } catch (e) {}
            console.log("تمت مزامنة الوقت بنجاح. فرق الوقت:", globalTimeOffset, "ملي ثانية");
            return;
        } catch (error) {
            console.warn("فشل مصدر الوقت:", url, error && error.message);
        } finally {
            clearTimeout(timer);
        }
    }
    isTimeSynced = false;
}

// تشغيل المزامنة عند الإقلاع
syncGlobalTime();
// إعادة المزامنة كل ساعة لضمان الدقة
setInterval(syncGlobalTime, 60 * 60 * 1000);

// دالة سحرية تُرجع الوقت الحقيقي والمحمي دائماً
function getRealTime() {
    const timeNow = Date.now() + globalTimeOffset;
    const realDate = new Date(timeNow);
    
    // إجبار التنسيق على توقيت العراق (بغداد/النجف)
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Baghdad',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false // تنسيق 24 ساعة لسهولة المعالجة لاحقاً
    });

    const parts = formatter.formatToParts(realDate);
    const dateObj = {};
    parts.forEach(p => dateObj[p.type] = p.value);

    // بناء سلاسل التاريخ والوقت بدقة (YYYY-MM-DD)
    const dateString = `${dateObj.year}-${dateObj.month}-${dateObj.day}`;
    // تحويل الوقت لصيغة إنجليزية (AM/PM) بدون ثوانٍ
    const realTimeFormat = realDate.toLocaleTimeString('en-US', { timeZone: 'Asia/Baghdad', hour: 'numeric', minute: '2-digit', hour12: true });

    return {
        timestamp: timeNow,
        date: dateString,
        time: realTimeFormat,
        obj: realDate
    };
}

// --- بذور نظام المزامنة اللحظية الأوفلاين ---
window.addEventListener('online', updateSyncStatus);
window.addEventListener('offline', updateSyncStatus);

function updateSyncStatus() {
    const icon = document.getElementById('sync-icon');
    const text = document.getElementById('sync-text');
    if (!icon || !text) return;
    
    if(navigator.onLine) {
        icon.className = 'fa-solid fa-cloud';
        text.innerText = 'متصل';
        text.parentElement.style.color = 'var(--green-success)';
    } else {
        icon.className = 'fa-solid fa-cloud-arrow-up';
        text.innerText = 'أوفلاين';
        text.parentElement.style.color = 'var(--red-danger)';
    }
}

// --- جدار الحماية (XSS): دالة تعقيم المدخلات لتدمير الأكواد الخبيثة ---
window.escapeHTML = (str) => {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>'"]/g, tag => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[tag]));
};
window.escapeJS = (value) => window.escapeHTML(JSON.stringify(String(value ?? '')));
// -----------------------------------------------------------------------
const availableIcons = [
    'fa-shirt', 'fa-user-tie', 'fa-person-dress', 'fa-user-nurse', 'fa-person-military-rifle',
    'fa-user-secret', 'fa-user-doctor', 'fa-person', 'fa-socks', 'fa-mitten', 
    'fa-hat-cowboy', 'fa-graduation-cap', 'fa-baby-carriage', 'fa-bed', 'fa-rug',
    'fa-mattress-pillow', 'fa-towel', 'fa-bag-shopping', 'fa-shoe-prints',
    'fa-vest', 'fa-child-dress', 'fa-briefcase', 'fa-scissors', 'fa-crown', 'fa-car',
    'fa-motorcycle', 'fa-campground', 'fa-layer-group', 'fa-couch', 'fa-chair',
    'fa-puzzle-piece', 'fa-umbrella', 'fa-glasses', 'fa-ring', 'fa-vest-patches'
];

// أيقونات الخدمات: مكتبة FontAwesome الأصلية هي الأساس (كما كانت تماماً)، ويُضاف إليها
// لوغوات SVG مصمّمة للقطع النادرة عبر السجل custom-logos.js. اللوغو المخصص يُرسم بنفس
// حجم وستايل وتأثير أيقونة المكتبة (1em + currentColor) فيبدو كأنه منها.
const isKnownIconValue = v => {
    v = String(v == null ? '' : v);
    return availableIcons.includes(v) || !!(window.royalCustomLogos && window.royalCustomLogos.isValue(v));
};
window.itemIconHTML = (item) => {
    const ic = String((item && item.icon) || '');
    if (ic.indexOf('svg:') === 0 && window.royalCustomLogos && window.royalCustomLogos.has(ic.slice(4))) {
        return window.royalCustomLogos.render(ic.slice(4));
    }
    return `<i class="fa-solid ${window.escapeHTML(ic || 'fa-shirt')} item-icon"></i>`;
};
const selectIconOption = (gridEl, el, hiddenEl, value) => {
    gridEl.querySelectorAll('.icon-option').forEach(x => x.classList.remove('selected'));
    el.classList.add('selected');
    if (hiddenEl) hiddenEl.value = value;
};
const buildIconPicker = (gridEl, hiddenEl, currentValue) => {
    if (!gridEl) return;
    gridEl.innerHTML = '';
    const wanted = String(currentValue == null ? '' : currentValue);
    // 1) أيقونات المكتبة الأصلية (FontAwesome) — كما كانت.
    availableIcons.forEach(icon => {
        const d = document.createElement('div');
        d.className = 'icon-option' + (wanted === icon ? ' selected' : '');
        d.title = icon;
        d.innerHTML = `<i class="fa-solid ${icon}"></i>`;
        d.onclick = function () { selectIconOption(gridEl, this, hiddenEl, icon); };
        gridEl.appendChild(d);
    });
    // 2) اللوغوات المصمّمة المضافة (SVG) — تظهر بعدها بنفس الشكل والحجم.
    const custom = window.royalCustomLogos ? window.royalCustomLogos.list() : [];
    custom.forEach(logo => {
        const d = document.createElement('div');
        d.className = 'icon-option icon-option-custom' + (wanted === logo.value ? ' selected' : '');
        d.title = logo.title + ' (لوغو مضاف)';
        d.innerHTML = window.royalCustomLogos.render(logo.key);
        d.onclick = function () { selectIconOption(gridEl, this, hiddenEl, logo.value); };
        gridEl.appendChild(d);
    });
    if (hiddenEl) hiddenEl.value = isKnownIconValue(wanted) ? wanted : availableIcons[0];
    if (!gridEl.querySelector('.icon-option.selected')) {
        const first = gridEl.querySelector('.icon-option');
        if (first) first.classList.add('selected');
    }
};

// قواعد البيانات القديمة تخزّن القوائم بكائن (أو null إذا كانت فارغة)، وكل القارئات تتوقع مصفوفة.
const asList = v => Array.isArray(v) ? v : (v && typeof v === 'object' ? Object.values(v) : []);
const asRecord = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const asText = v => v === null || v === undefined ? '' : String(v);

const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
const money = v => num(v).toLocaleString();

const normalizeItems = value => asList(value)
    .filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .map(item => ({
        ...item,
        id: asText(item.id),
        name: asText(item.name),
        service: asText(item.service),
        serviceName: asText(item.serviceName),
        price: Math.max(0, num(item.price)),
        qty: Math.max(0, num(item.qty))
    }));

const normalizeInvoice = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const customer = asRecord(value.customer);
    return {
        ...value,
        id: asText(value.id),
        date: asText(value.date),
        time: asText(value.time),
        timestamp: num(value.timestamp),
        type: asText(value.type),
        paymentType: asText(value.paymentType),
        subscriptionId: asText(value.subscriptionId),
        notes: asText(value.notes),
        items: normalizeItems(value.items),
        total: Math.max(0, num(value.total)),
        subTotal: Math.max(0, num(value.subTotal)),
        discount: Math.max(0, num(value.discount)),
        customer: {
            ...customer,
            name: asText(customer.name),
            phone: asText(customer.phone),
            pickupDate: asText(customer.pickupDate),
            pickupTime: asText(customer.pickupTime),
            paid: Math.max(0, num(customer.paid)),
            remaining: Math.max(0, num(customer.remaining)),
            remainingPaid: Math.max(0, num(customer.remainingPaid)),
            subDeducted: Math.max(0, num(customer.subDeducted))
        }
    };
};

const normalizeCatalog = value => asList(value)
    .filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .map(item => ({
        ...item,
        id: asText(item.id),
        name: asText(item.name),
        icon: asText(item.icon),
        prices: {
            ...asRecord(item.prices),
            wash_iron: Math.max(0, num(item.prices?.wash_iron)),
            iron_only: Math.max(0, num(item.prices?.iron_only)),
            wash_only: Math.max(0, num(item.prices?.wash_only))
        }
    }));

const normalizeCollection = (value, normalizer) => asList(value).map(normalizer).filter(Boolean);

const normalizeLocalData = (data = localData) => {
    data.catalog = normalizeCatalog(data.catalog);
    data.invoices = normalizeCollection(data.invoices, normalizeInvoice);
    data.expenses = normalizeCollection(data.expenses, expense => ({
        ...asRecord(expense),
        id: asText(expense?.id),
        date: asText(expense?.date),
        detail: asText(expense?.detail),
        timestamp: num(expense?.timestamp),
        amount: Math.max(0, num(expense?.amount))
    }));
    data.debts = normalizeCollection(data.debts, debt => ({
        ...asRecord(debt),
        id: asText(debt?.id),
        timestamp: num(debt?.timestamp),
        time: asText(debt?.time),
        date: asText(debt?.date),
        name: asText(debt?.name),
        phone: asText(debt?.phone),
        invoiceId: asText(debt?.invoiceId),
        total: Math.max(0, num(debt?.total)),
        paid: Math.max(0, num(debt?.paid)),
        remaining: Math.max(0, num(debt?.remaining))
    }));
    data.payments = normalizeCollection(data.payments, payment => ({
        ...asRecord(payment),
        id: asText(payment?.id),
        date: asText(payment?.date),
        time: asText(payment?.time),
        timestamp: num(payment?.timestamp),
        invoiceId: asText(payment?.invoiceId),
        type: asText(payment?.type),
        details: asText(payment?.details),
        amount: Math.max(0, num(payment?.amount)),
        allocations: asList(payment?.allocations)
            .filter(allocation => allocation && typeof allocation === 'object')
            .map(allocation => ({
                invoiceId: asText(allocation.invoiceId),
                debtId: asText(allocation.debtId),
                amount: Math.max(0, num(allocation.amount))
            }))
    }));
    data.logs = normalizeCollection(data.logs, log => ({
        ...asRecord(log),
        id: asText(log?.id),
        date: asText(log?.date),
        time: asText(log?.time),
        timestamp: num(log?.timestamp),
        type: asText(log?.type),
        details: asText(log?.details),
        amount: num(log?.amount),
        snapshot: log?.snapshot && typeof log.snapshot === 'object' ? log.snapshot : null
    }));
    data.subscriptions = normalizeCollection(data.subscriptions, subscription => ({
        ...asRecord(subscription),
        id: asText(subscription?.id),
        date: asText(subscription?.date),
        time: asText(subscription?.time),
        timestamp: num(subscription?.timestamp),
        customerName: asText(subscription?.customerName),
        customerPhone: asText(subscription?.customerPhone),
        packageId: asText(subscription?.packageId),
        packageName: asText(subscription?.packageName),
        paidAmount: Math.max(0, num(subscription?.paidAmount)),
        totalValue: Math.max(0, num(subscription?.totalValue)),
        consumedAmount: Math.max(0, num(subscription?.consumedAmount)),
        invoices: asList(subscription?.invoices)
            .filter(invoice => invoice && typeof invoice === 'object')
            .map(invoice => ({
                ...invoice,
                id: asText(invoice.id),
                date: asText(invoice.date),
                deducted: Math.max(0, num(invoice.deducted)),
                cash: Math.max(0, num(invoice.cash))
            }))
    }));
    data.partnerTx = normalizeCollection(data.partnerTx, tx => ({
        ...asRecord(tx),
        id: asText(tx?.id),
        date: asText(tx?.date),
        time: asText(tx?.time),
        timestamp: num(tx?.timestamp),
        type: asText(tx?.type),
        account: asText(tx?.account),
        reason: asText(tx?.reason),
        amount: Math.max(0, num(tx?.amount))
    }));
    data.settings = {
        ...asRecord(data.settings),
        name: asText(data.settings?.name),
        phone: asText(data.settings?.phone),
        address: asText(data.settings?.address)
    };
};

const normalizeCart = value => asList(value)
    .filter(item => item && typeof item === 'object' && !Array.isArray(item))
    .map(item => ({
        ...item,
        id: asText(item.id),
        name: asText(item.name),
        service: asText(item.service),
        serviceName: asText(item.serviceName),
        price: Math.max(0, num(item.price)),
        qty: Math.max(1, Math.floor(num(item.qty) || 1))
    }));

function linkLegacyPayments() {
    (localData.payments || []).forEach(payment => {
        if (payment.invoiceId || asList(payment.allocations).length) return;
        const match = asText(payment.details).match(/(?:طلب|فاتورة)\s*#?(\d+)/);
        if (!match) return;
        const dailyNumber = match[1];
        const candidates = (localData.invoices || [])
            .filter(invoice => asText(invoice.dailyNumber) === dailyNumber && num(invoice.timestamp) <= num(payment.timestamp))
            .sort((a, b) => num(b.timestamp) - num(a.timestamp));
        if (!candidates.length) return;
        payment.invoiceId = candidates[0].id;
        update(ref(database, 'royal_data/payments/' + payment.id), { invoiceId: payment.invoiceId });
    });
}

const ADMIN_PASSWORD_HASH_KEY = 'royal_admin_password_hash_v1';
const NUMERIC_ADMIN_PASSWORD = '2003';
const LEGACY_ADMIN_PASSWORD = 'ahmed2003';
const DEFAULT_CATALOG = [
    { id: 'suit', name: 'بدلة رجالية', icon: 'fa-user-tie', prices: { wash_iron: 8000, iron_only: 5000 } },
    { id: 'abaya', name: 'عباءة نسائية', icon: 'fa-person-dress', prices: { wash_iron: 6000, iron_only: 4000 } },
    { id: 'arabic', name: 'الزي العربي', icon: 'fa-user-nurse', prices: { wash_iron: 4000, iron_only: 3000 } },
    { id: 'military', name: 'بدلة عسكرية', icon: 'fa-person-military-rifle', prices: { wash_iron: 6000, iron_only: 5000 } },
    { id: 'coat', name: 'كوت', icon: 'fa-user-secret', prices: { wash_iron: 6000, iron_only: 4000 } },
    { id: 'shirt', name: 'قميص', icon: 'fa-shirt', prices: { wash_iron: 3000, iron_only: 2000 } }
];

function ensureLocalCatalog() {
    if (!Array.isArray(localData.catalog) || localData.catalog.length === 0) {
        localData.catalog = DEFAULT_CATALOG.map(item => ({ ...item, prices: { ...item.prices } }));
    }
}

// الحفظ صار غير متزامن على IndexedDB ومُجمَّع بوقت الخمول: ما يجمّد الخيط الرئيسي
// مع كل حركة مالية (كان 23–45ms لجهاز قوي على حمولة 2.85MB، وأكثر على جهاز ضعيف).
function cacheLocalData() {
    warehouseCache = null;
    saveCache(localData);
}

let restoredCacheAvailable = false;
async function loadCachedData() {
    try {
        const cached = await loadCache();
        if (!cached || typeof cached !== 'object') return;
        restoredCacheAvailable = !!(cached.invoices?.length || cached.catalog?.length);
        localData = { ...localData, ...cached };
        normalizeLocalData();
    } catch (_) {}
}

async function hashAdminPassword(value) {
    const bytes = new TextEncoder().encode(String(value || ''));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).map(byte => byte.toString(16).padStart(2, '0')).join('');
}

async function rememberAdminPassword(password) {
    if (!/^\d{4}$/.test(String(password || ''))) return;
    try { localStorage.setItem(ADMIN_PASSWORD_HASH_KEY, await hashAdminPassword(password)); } catch (_) {}
}

async function migrateLegacyAdminPasswordCache() {
    const savedHash = localStorage.getItem(ADMIN_PASSWORD_HASH_KEY);
    if (!savedHash) return;
    try {
        if (await hashAdminPassword(LEGACY_ADMIN_PASSWORD) === savedHash) await rememberAdminPassword(NUMERIC_ADMIN_PASSWORD);
    } catch (_) {}
}

async function reconcileNumericAdminPassword(realPassword) {
    const value = String(realPassword || '');
    if (!value) return '';
    if (/^\d{4}$/.test(value)) return value;
    try {
        await set(ref(database, 'royal_data/settings/password'), NUMERIC_ADMIN_PASSWORD);
        await rememberAdminPassword(NUMERIC_ADMIN_PASSWORD);
        return NUMERIC_ADMIN_PASSWORD;
    } catch (_) {
        return null;
    }
}

async function verifyCachedAdminPassword(value) {
    if (!/^\d{4}$/.test(String(value || ''))) return false;
    const savedHash = localStorage.getItem(ADMIN_PASSWORD_HASH_KEY);
    if (!savedHash) return false;
    try { return await hashAdminPassword(value) === savedHash; } catch (_) { return false; }
}

migrateLegacyAdminPasswordCache();

// الكتابة صارت مؤجلة، فلازم نضمن وصول آخر حركة مالية قبل ما تختفي النافذة.
window.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushCache(); });
window.addEventListener('pagehide', () => { flushCache(); });
window.royalStoreMode = storeMode;

async function restoreLocalSession() {
    await loadCachedData();
    ensureLocalCatalog();
    window.recalculateDailySales();

    const autoPrintToggle = document.getElementById('auto-print');
    if (autoPrintToggle) {
        try { autoPrintToggle.checked = localStorage.getItem(AUTO_PRINT_KEY) !== '0'; } catch (_) {}
    }

    try {
        const draft = JSON.parse(localStorage.getItem('cart_draft') || '[]');
        currentCart = normalizeCart(draft);
    } catch (_) { currentCart = []; }

    setBootstrapProgress('تجهيز البيانات المحلية', 20);
    await yieldBootstrap();

    const savedScreen = sessionStorage.getItem('active_screen');
    const isMobileDevice = document.documentElement.classList.contains('is-mobile');
    if (savedScreen === 'pos') {
        window.showPOS();
    } else if (savedScreen === 'admin') {
        sessionStorage.removeItem('active_screen');
        document.getElementById('main-screen').style.display = isMobileDevice ? 'none' : 'flex';
        if (isMobileDevice) window.openAdminLogin();
        window.showAlert('تم إنهاء جلسة الآدمن لدواعي أمنية. يرجى تسجيل الدخول مجدداً.', 'warning');
    } else if (isMobileDevice) {
        document.getElementById('main-screen').style.display = 'none';
        window.openAdminLogin();
    }

}

const yieldBootstrap = () => new Promise(resolve => window.setTimeout(resolve, 0));
let bootstrapFinishing = null;
function setBootstrapProgress(label, progress) {
    const state = window.royalBootstrapState;
    if (state.ready) return;
    state.progress = progress;
    const status = document.getElementById('splash-status');
    if (status) status.textContent = label;
    const bar = document.querySelector('.splash-progress span');
    if (bar) bar.style.width = progress + '%';
}
async function finishBootstrap(offline = false) {
    if (bootstrapFinishing) return bootstrapFinishing;
    bootstrapFinishing = (async () => {
        window.royalBootstrapState.stage = 'preparing';
        cacheLocalData();
        setBootstrapProgress('تكوين مستودع الاستلام والإحصائيات', 75);
        getWarehouseModel();
        await yieldBootstrap();
        setBootstrapProgress('تجهيز الخدمات والباقات', 85);
        window.renderItems();
        lastCatalogSig = collectionSig(localData.catalog);
        window.renderPackages();
        await yieldBootstrap();
        window.renderCart();
        updateUI();
        setBootstrapProgress('حفظ النسخة المحلية الجاهزة', 95);
        await flushCache();
        setBootstrapProgress(offline ? 'جاهز محلياً — المزامنة تستمر بالخلفية' : 'كل شيء جاهز', 100);
        window.royalBootstrapState = { stage: 'ready', progress: 100, ready: true, offline };
        dismissLoadingScreen();
    })();
    return bootstrapFinishing;
}

function dismissLoadingScreen() {
    const splash = document.getElementById('loading-screen');
    if (!splash || splash.dataset.dismissed === 'true') return;
    splash.dataset.dismissed = 'true';
    splash.classList.add('is-leaving');
    window.setTimeout(() => { splash.style.display = 'none'; }, 500);
}
window.dismissLoadingScreen = dismissLoadingScreen;

// محرك التطبيق المؤجل: كل حدث سحابي كان يعيد رسم كل الواجهات ويكتب الكاش
// (JSON.stringify لكل البيانات) فوراً، ومع كل حركة مالية يتضاعف الشغل.
// الآن تُجمَع الأحداث المتتالية وتُطبَّق مرة واحدة بعد هدوء الشبكة،
// ولا يُعاد رسم الأصناف أو كتابة الكاش إلا إذا تغيّرت البيانات فعلاً.
let cloudApplyTimer = null;
let lastCatalogSig = '';
let lastCacheSig = '';
const collectionSig = (list) => {
    const rows = asList(list);
    let max = 0;
    for (const item of rows) { const t = num(item && item.timestamp); if (t > max) max = t; }
    return rows.length + ':' + max;
};
// بصمة حسّاسة للمحتوى: تلتقط الإضافة والحذف وتغيّر المبلغ ونوع الدفع/التسليم
// وتغيّر اسم الزبون، بتمريرة O(n) واحدة رخيصة مقارنة بإعادة بناء الـ DOM.
const invoiceSig = (list) => {
    const rows = asList(list);
    let len = 0, max = 0, sum = 0, active = 0, nameHash = 0;
    for (const it of rows) {
        if (!it) continue;
        len++;
        const t = num(it.timestamp); if (t > max) max = t;
        sum += Math.round(num(it.total));
        if (it.type === 'active') active++;
        const nm = it.customer && it.customer.name ? String(it.customer.name) : '';
        nameHash = (nameHash + nm.length * 31 + nm.charCodeAt(0) * 7) | 0;
    }
    return `${len}|${max}|${sum}|${active}|${nameHash}`;
};
const subSig = (list) => {
    const rows = asList(list);
    let len = 0, max = 0, sum = 0, nameHash = 0;
    for (const it of rows) {
        if (!it) continue;
        len++;
        const t = num(it.timestamp); if (t > max) max = t;
        sum += Math.round(num(it.totalValue)) + Math.round(num(it.consumedAmount));
        nameHash = (nameHash + String(it.customerName || '').length * 31) | 0;
    }
    return `${len}|${max}|${sum}|${nameHash}`;
};
let lastInvSig = '';
let lastSubSig = '';
let warehouseVersion = 0;
let lastWarehouseVersion = -1;
let lastWarehouseDate = '';
// ذاكرة آخر محتوى اترفع للسحابة، لكل سجل على حدة (مجموعة → معرف → بصمة).
const uploadedSigs = new Map();
function scheduleCloudApply() {
    if (cloudApplyTimer) window.clearTimeout(cloudApplyTimer);
    cloudApplyTimer = window.setTimeout(() => {
        cloudApplyTimer = null;

        const cacheSig = [localData.invoices, localData.catalog, localData.expenses, localData.debts,
            localData.payments, localData.subscriptions, localData.partnerTx, localData.logs]
            .map(collectionSig).join('|');
        if (cacheSig !== lastCacheSig) { lastCacheSig = cacheSig; cacheLocalData(); }

        const catalogSig = collectionSig(localData.catalog);
        if (catalogSig !== lastCatalogSig) { lastCatalogSig = catalogSig; renderItems(); }

        // الباقات ثابتة لا تتغيّر بالبيانات السحابية: نرسمها فقط إذا فرغ الحاوي (بعد تبديل شاشة)
        const pkgs = document.getElementById('packages-container');
        if (window.renderPackages && (!pkgs || pkgs.children.length === 0)) window.renderPackages();

        updateUI();

        // المزامنة الحية للواجهات المفتوحة تلقائياً — فقط عند تغيّر مجموعتها الفعلية
        const invSig = invoiceSig(localData.invoices);
        const invChanged = invSig !== lastInvSig;
        if (invChanged) lastInvSig = invSig;

        const warehouseDate = getRealTime().date;
        const warehouseChanged = invChanged || warehouseVersion !== lastWarehouseVersion || warehouseDate !== lastWarehouseDate;
        lastWarehouseVersion = warehouseVersion;
        lastWarehouseDate = warehouseDate;
        const mActive = document.getElementById('modal-active-orders');
        if (mActive && mActive.style.display === 'flex' && warehouseChanged) {
            window.renderActiveOrders();
        }
        const mInv = document.getElementById('modal-invoices');
        if (mInv && mInv.style.display === 'flex' && invChanged) {
            window.openPreviousInvoices();
        }
        const sSig = subSig(localData.subscriptions);
        const sChanged = sSig !== lastSubSig;
        if (sChanged) lastSubSig = sSig;
        const mSubs = document.getElementById('modal-cashier-subs');
        if (mSubs && mSubs.style.display === 'flex' && sChanged) {
            window.renderCashierSubs();
        }
        if (document.getElementById('admin-screen') && document.getElementById('admin-screen').classList.contains('active-screen')) {
            window.updateAdminDashboard();
            if (sessionStorage.getItem('admin_tab') === 'logs') window.renderLogs();
            if (sessionStorage.getItem('admin_tab') === 'subscriptions' && window.renderAdminSubs && sChanged) window.renderAdminSubs();
            if (sessionStorage.getItem('admin_tab') === 'customers' && window.RoyalInsight?.sync) window.RoyalInsight.sync();
        }
    }, 350);
}

// دالة جلب البيانات من السحابة عند تشغيل النظام
async function initializeDB() {
    await restoreLocalSession();
    window.royalBootstrapState.stage = 'connecting';
    const splashTimer = window.setTimeout(() => finishBootstrap(true), restoredCacheAvailable ? 5000 : 30000);
    setBootstrapProgress('تحميل وتجميع بيانات السحابة', 30);
    if (!navigator.onLine) await finishBootstrap(true);
    try {
        await signInAnonymously(auth);
        await window.processBlackBox();
        startPendingDeleteLoop();
        flushPendingDeletes();

       // التدخل الجراحي المطور: تشغيل محرك المزامنة الحية اللحظية (Realtime Engine)
        let isFirstLoad = true;
        const lastCollHash = new Map();
        let pendingSnapshot = null;
        let applyingSnapshot = false;
        async function applySnapshot(snapshot) {
            if (isFirstLoad && !window.royalBootstrapState.ready) {
                window.clearTimeout(splashTimer);
                window.royalBootstrapState.stage = 'hydrating';
                setBootstrapProgress('تجميع السجلات وتجهيز النسخة المحلية', 40);
            }
            if (snapshot.exists()) {
                const nextData = { ...localData };
                const nextCollHash = new Map(lastCollHash);
                const preparing = !window.royalBootstrapState.ready && !bootstrapFinishing;
                // فلتر أمان جراحي: يمسح أي بيانات مكررة أو أشباح قادمة من فايربيس بناءً على الـ ID
                const cleanData = (data) => {
                    const unique = {};
                    asList(data).forEach(item => {
                        if (item && typeof item === 'object' && item.id) unique[item.id] = item;
                    });
                    return Object.values(unique);
                };

                // بوابة التغيير لكل مجموعة: فايربيس يحسب بصمة SHA1 لعقدته داخلياً
                // (lazyHash_ مخبوءة بعد أول حساب)، فنستعملها حتى ما نفكّ ولا نطبّع
                // مجموعة ما تغيّرت. الواجهة العامة ما تكشف hash()، لذا نمرّ عبر
                // العقدة الداخلية مع حرس: إذا ما توفرت، نرجع للسلوك القديم الكامل.
                const childHash = (child) => {
                    try {
                        const n = child && child._node;
                        return (n && typeof n.hash === 'function') ? n.hash() : null;
                    } catch (_) { return null; }
                };
                let anyChanged = false;
                let warehouseChanged = false;
                const rebuild = (key) => {
                    const child = snapshot.child(key);
                    const h = childHash(child);
                    if (h !== null) {
                        if (lastCollHash.get(key) === h) return;
                        nextCollHash.set(key, h);
                    }
                    anyChanged = true;
                    if (key === 'invoices' || key === 'logs') warehouseChanged = true;
                    nextData[key] = cleanData(child.val());
                };
                rebuild('invoices');
                if (preparing) await yieldBootstrap();
                rebuild('catalog');
                rebuild('expenses');
                rebuild('debts');
                if (preparing) await yieldBootstrap();
                rebuild('logs');
                if (preparing) await yieldBootstrap();
                rebuild('partnerTx');
                rebuild('subscriptions');
                rebuild('payments');

                const settingsChild = snapshot.child('settings');
                const settingsHash = childHash(settingsChild);
                const settingsChanged = settingsHash === null || lastCollHash.get('settings') !== settingsHash;
                if (settingsHash !== null) nextCollHash.set('settings', settingsHash);
                if (settingsChanged) {
                    let fetchedSettings = { ...asRecord(settingsChild.val()) };
                    if (fetchedSettings.password) rememberAdminPassword(fetchedSettings.password);
                    if (fetchedSettings.password) delete fetchedSettings.password;
                    nextData.settings = fetchedSettings;
                }
                nextData.lastDate = snapshot.child('lastDate').val() || new Date().toDateString();
                const catalogChanged = nextData.catalog !== localData.catalog;
                if (anyChanged || settingsChanged) normalizeLocalData(nextData);
                localData = nextData;
                if (warehouseChanged) warehouseVersion++;
                for (const [key, hash] of nextCollHash) lastCollHash.set(key, hash);
                cloudReady = true;
                if (anyChanged || settingsChanged) {
                    linkLegacyPayments();
                    cacheLocalData();
                }
                if (isFirstLoad || catalogChanged) lastCatalogSig = '';

                // فحص بداية يوم جديد (يجب أن يعمل دائماً، مستقلاً عن التغيير)
                if (localData.lastDate !== new Date().toDateString()) {
                    localData.dailySalesCash = 0;
                    localData.dailySalesElectronic = 0;
                    localData.lastDate = new Date().toDateString();
                    saveDataToCloud();
                } else {
                    window.recalculateDailySales();
                }
            } else {
                lastCollHash.clear();
                uploadedSigs.clear();
                ensureLocalCatalog();
                localData.invoices = []; localData.expenses = []; localData.debts = []; localData.logs = []; localData.payments = [];
                localData.subscriptions = []; localData.partnerTx = [];
                localData.settings = { name: "مكوى رويال VIP", phone: "07800000000", address: "الكوفة، النجف الأشرف", password: NUMERIC_ADMIN_PASSWORD };
                rememberAdminPassword(localData.settings.password);
                set(ref(database, 'royal_data/settings'), { ...localData.settings });
                delete localData.settings.password;
                normalizeLocalData();
                cloudReady = true;
                lastCatalogSig = '';
                cacheLocalData();
                saveDataToCloud();
            }
            updateSyncStatus();

            // في أول تشغيل للنظام فقط
            if (isFirstLoad) {
                window.clearTimeout(splashTimer);
                await finishBootstrap();
                window.royalBootstrapState.offline = false;
                isFirstLoad = false;
            }

            scheduleCloudApply();
            flushPendingDeletes();
        }
        async function drainSnapshots() {
            if (applyingSnapshot) return;
            applyingSnapshot = true;
            try {
                while (pendingSnapshot) {
                    const snapshot = pendingSnapshot;
                    pendingSnapshot = null;
                    await applySnapshot(snapshot);
                }
            } catch (error) {
                console.error('فشل تجهيز البيانات:', error);
                await finishBootstrap(true);
            } finally {
                applyingSnapshot = false;
            }
        }
        onValue(ref(database, 'royal_data'), (snapshot) => {
            pendingSnapshot = snapshot;
            drainSnapshots();
        }, (error) => {
            console.error("فشل جلب البيانات من السحابة:", error);
            window.clearTimeout(splashTimer);
            finishBootstrap(true);
            window.showAlert("تنبيه: انقطع الاتصال بقاعدة البيانات السحابية.", "error");
        });
    } catch (error) {
        console.error("Firebase Error:", error);
        window.clearTimeout(splashTimer);
        await finishBootstrap(true);
        window.showAlert('تعذّر الاتصال بالسحابة حالياً. يمكنك متابعة استخدام النظام وستتم المزامنة عند عودة الاتصال.', 'warning');
    }
}

// --- التدخل الجراحي المطور: إعادة حساب المبيعات اليومية بدقة رياضية صارمة ---
window.recalculateDailySales = () => {
    // الحصول على تاريخ اليوم الآمن من السيرفر العالمي
    const todayStr = getRealTime().date;
    
    let realCash = 0; 
    let realElectronic = 0;
    
    // 1. حساب الفواتير المباشرة والعربون (المرتبطة بتاريخ إنشاء الفاتورة لليوم الحالي)
    (localData.invoices || []).forEach(inv => {
        // فحص الفواتير التي تم إنشاؤها "اليوم" فقط
        if (inv.date === todayStr) {
            
            // طلب قيد العمل: نحسب العربون المدفوع الآن (كاش)
            if (inv.type === 'active' && inv.customer && num(inv.customer.paid) > 0) {
                realCash += num(inv.customer.paid);
            }
            // البيع المباشر السريع (كاش أو إلكتروني)
            else if (inv.type === 'cash') {
                realCash += num(inv.total);
            } else if (inv.type === 'electronic') {
                realElectronic += num(inv.total);
            }
            // طلب تم استلامه وتسليمه في نفس اليوم! (عربون + متبقي)
            else if (inv.type === 'archived' && inv.customer) {
                // نضيف العربون
                realCash += num(inv.customer.paid);
                // المتبقي تتم معالجته كدفعة منفصلة في مسار payments لتجنب التكرار
                // لذلك لا نجمعه من هنا!
            }
        }
    });
    
    // 2. خصم المصروفات لليوم الحالي
    (localData.expenses || []).forEach(exp => {
        if (exp.date === todayStr) { 
            realCash -= num(exp.amount);
        }
    });
    
    // 3. حساب الحركات المالية المستقلة والمتبقي من الطلبات القديمة (من مسار payments)
    (localData.payments || []).forEach(pay => {
        if (pay.date === todayStr) { 
            
            // المبالغ الموجبة (كاش داخل للصندوق)
            if (
                pay.type === 'تسديد دين' ||
                pay.type === 'اشتراك VIP' ||
                pay.type === 'تجديد VIP' ||
                pay.type === 'ترقية VIP' ||
                pay.type === 'دفع مختلط (VIP + كاش)' ||
                pay.type === 'دفع كاش (متبقي طلب)' ||
                pay.type === 'دفع إلكتروني (متبقي طلب)'
            ) {
                if (pay.type === 'دفع إلكتروني (متبقي طلب)') realElectronic += num(pay.amount);
                else realCash += num(pay.amount);
            }
            // المبالغ السالبة (كاش خارج من الصندوق)
            else if (pay.type === 'إلغاء اشتراك VIP') {
                realCash -= num(pay.amount);
            }
        }
    });
    
    // تحديث الأرقام النهائية المعصومة من الخطأ
    localData.dailySalesCash = realCash;
    localData.dailySalesElectronic = realElectronic;
};

// الرفع الانتقائي: كل نداء كان يعيد رفع كل سجلات الأصناف والديون والباقات والدفعات
// (775 سجل بالقياس الحي: 737 دفعة + 32 صنف + 5 باقات + دين) حتى لو ما تغيّر ولا واحد.
// هسه نرفع المتغيّر فقط. البصمة JSON.stringify مطابقة حرفياً للمحتوى فماكو تصادم
// يفوّت حركة مالية، وما تُعتمد إلا بعد نجاح الرفع فعلياً حتى ما يضيع سجل إذا فشل.
// force=true (زر المزامنة الفورية) يمسح الذاكرة ويرفع كلشي مثل السلوك الأصلي.
function saveDataToCloud(force = false) {
    window.recalculateDailySales();
    cacheLocalData();
    if (!cloudReady) return;
    if (force) uploadedSigs.clear();

    const updates = {};
    const committed = [];
    const sigsFor = (key) => {
        let sigs = uploadedSigs.get(key);
        if (!sigs) { sigs = new Map(); uploadedSigs.set(key, sigs); }
        return sigs;
    };
    const upsertCollection = (key, records) => {
        const sigs = sigsFor(key);
        const present = new Set();
        asList(records).forEach(item => {
            if (!item || !item.id) return;
            present.add(item.id);
            const sig = JSON.stringify(item);
            if (sigs.get(item.id) === sig) return;
            updates['royal_data/' + key + '/' + item.id] = item;
            committed.push([key, item.id, sig]);
        });
        // اللي انمسح محلياً ننسى بصمته، حتى لو رجع بنفس المعرف ينرفع من جديد
        for (const id of [...sigs.keys()]) if (!present.has(id)) sigs.delete(id);
    };

    upsertCollection('catalog', localData.catalog);
    upsertCollection('debts', localData.debts);
    upsertCollection('partnerTx', localData.partnerTx);
    upsertCollection('subscriptions', localData.subscriptions);
    upsertCollection('payments', localData.payments);

    if (localData.settings) {
        const s = localData.settings;
        const payload = { name: s.name, phone: s.phone, address: s.address };
        if (s.invoiceTemplate) payload.invoiceTemplate = s.invoiceTemplate;
        if (s.shiftTemplate) payload.shiftTemplate = s.shiftTemplate;
        const sig = JSON.stringify(payload);
        const sigs = sigsFor('settings');
        if (sigs.get('__settings__') !== sig) {
            for (const k of Object.keys(payload)) updates['royal_data/settings/' + k] = payload[k];
            committed.push(['settings', '__settings__', sig]);
        }
    }

    if (Object.keys(updates).length === 0) return;
    update(ref(database), updates).then(() => {
        for (const [key, id, sig] of committed) sigsFor(key).set(id, sig);
        updateUI();
    }).catch((error) => {
        window.showAlert("فشل في حفظ البيانات: " + error.message, 'error');
    });
}
// -------------------------------------------------------------------

// دالة المراقبة (سجل الحركات) - تسجل كل حركة تلقائياً
window.logAction = (actionType, details, amount = 0, snapshot = null) => {
    warehouseCache = null;
    if (!localData.logs) localData.logs = [];
    const realT = getRealTime();
    let safeSnapshot = null;
    if (snapshot !== null && snapshot !== undefined) {
        try { safeSnapshot = JSON.parse(JSON.stringify(snapshot)); } catch (_) { safeSnapshot = null; }
    }
    const newLog = {
        id: 'LOG-' + realT.timestamp + '-' + Math.floor(Math.random() * 1000000),
        date: realT.date,
        time: realT.time,
        timestamp: realT.timestamp,
        type: asText(actionType),
        details: asText(details),
        amount: num(amount),
        snapshot: safeSnapshot
    };
    localData.logs.push(newLog);
    set(ref(database, 'royal_data/logs/' + newLog.id), newLog);
};
// ==========================================
// --- برمجة قائمة الهامبرغر الجانبية ---
// ==========================================
window.toggleHamburgerMenu = () => {
    document.getElementById('hamburger-menu').classList.toggle('show');
};

// إغلاق القائمة تلقائياً إذا ضغط الكاشير في أي مكان فارغ بالشاشة
document.addEventListener('click', (e) => {
    const menu = document.getElementById('hamburger-menu');
    if (menu && menu.classList.contains('show') && !e.target.closest('.dropdown-wrapper')) {
        menu.classList.remove('show');
    }
});

// أمر تصغير الشاشة لسطح المكتب
window.minimizeApp = () => {
    document.getElementById('hamburger-menu').classList.remove('show');
    if (typeof require !== 'undefined') {
        const { ipcRenderer } = require('electron');
        ipcRenderer.send('minimize-app');
    }
};

// أمر البحث اليدوي عن تحديثات
window.manualCheckForUpdates = () => {
    document.getElementById('hamburger-menu').classList.remove('show');
    window.showAlert('جاري البحث عن تحديثات في السحابة... ⏳', 'warning');
    if (typeof require !== 'undefined') {
        const { ipcRenderer } = require('electron');
        ipcRenderer.send('manual-check-update');
    }
};
// ---------------- الأزرار العامة ----------------
window.showPOS = () => { 
    sessionStorage.setItem('active_screen', 'pos'); // حفظ مسار الكاشير
    document.getElementById('main-screen').style.display = 'none'; 
    document.getElementById('pos-screen').classList.add('active-screen'); 
    
    // --- تفعيل ملء الشاشة والتدوير الأفقي التلقائي للجوال ---
    if(window.innerWidth <= 768 || /Android|webOS|iPhone|iPad|iPod/i.test(navigator.userAgent)){
        let elem = document.documentElement;
        if(elem.requestFullscreen) {
            elem.requestFullscreen().then(() => {
                if(screen.orientation && screen.orientation.lock) {
                    screen.orientation.lock('landscape').catch(e => console.log("الدوران مقفول من النظام"));
                }
            }).catch(e => console.log(e));
        }
    }
};

window.exitToMain = () => { 
    sessionStorage.removeItem('active_screen'); // تفريغ الذاكرة
    sessionStorage.removeItem('admin_tab');
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active-screen')); 
    
    // التوجيه الذكي: عند الخروج من الجوال لا ترجع لشاشة البداية أبداً!
    if (window.innerWidth <= 768 || /iPhone|Android|webOS/i.test(navigator.userAgent)) {
        document.getElementById('main-screen').style.display = 'none';
        window.openAdminLogin();
    } else {
        document.getElementById('main-screen').style.display = 'flex'; 
    }
    
    // --- إلغاء ملء الشاشة وتحرير الشاشة عند الخروج للرئيسية ---
    if(document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(e => console.log(e));
    }
    if(screen.orientation && screen.orientation.unlock) {
        screen.orientation.unlock();
    }
};

// --- دالة إغلاق النظام بأمان للكاشير ---
window.confirmCloseApp = () => {
    window.showConfirm('هل أنت متأكد أنك تريد إغلاق النظام بالكامل؟ (سيتم حفظ كل شيء)', () => {
        if (typeof require !== 'undefined') {
            const { ipcRenderer } = require('electron');
            ipcRenderer.send('close-app');
        }
    }, '<i class="fa-solid fa-power-off"></i> تأكيد الإغلاق', 'نعم، أغلق النظام');
};
// ----------------------------------------
window.openAdminLogin = () => { document.getElementById('modal-admin-login').style.display = 'flex'; };
window.closeModals = () => { document.querySelectorAll('.modal-overlay').forEach(m => m.style.display = 'none'); };
// ---------------- نظام رسائل التأكيد المخصصة ----------------
let pendingConfirmAction = null;
window.showConfirm = (msg, actionCallback, title = 'تأكيد الحذف', btnText = 'نعم، احذف نهائياً') => {
    document.getElementById('custom-confirm-title').textContent = title;
    document.getElementById('custom-confirm-btn').textContent = btnText;
    document.getElementById('custom-confirm-msg').innerText = msg;
    pendingConfirmAction = actionCallback;
    document.getElementById('modal-custom-confirm').style.display = 'flex';
};
window.closeConfirmModal = () => {
    document.getElementById('modal-custom-confirm').style.display = 'none';
    pendingConfirmAction = null;
};
window.executeConfirm = () => {
    if(pendingConfirmAction) pendingConfirmAction();
    window.closeConfirmModal();
};
async function verifyAdminPassword(value, options) {
    const opts = options || {};
    /* المسار السريع: مستمع royal_data الحي يعيد توليد التوكن المحلي عند أي تغيير
       للسحابة، فالتحقق منه فوري ودقيق — لا انتظار 2.5 ثانية ولا ثقل على الأجهزة الضعيفة. */
    if (!opts.preferCloud && localStorage.getItem(ADMIN_PASSWORD_HASH_KEY)) {
        const localMatch = await verifyCachedAdminPassword(value);
        if (localMatch || cloudReady) return localMatch;
    }
    let realPassword = null;
    let cloudReachable = false;
    try {
        const snapshot = await Promise.race([
            get(ref(database, 'royal_data/settings/password')),
            new Promise((_, reject) => window.setTimeout(() => reject(new Error('timeout')), 2500))
        ]);
        cloudReachable = true;
        realPassword = snapshot.val();
    } catch (error) {
        console.warn('تعذّر التحقق من كلمة مرور السحابة، سيتم استخدام التحقق المحلي.', error);
    }

    if (cloudReachable && !localStorage.getItem('royal_password_change_pending')) {
        const numericPassword = await reconcileNumericAdminPassword(realPassword);
        if (numericPassword === null) return verifyCachedAdminPassword(value);
        if (numericPassword) {
            await rememberAdminPassword(numericPassword);
            return String(value) === numericPassword;
        }
    }
    if (!cloudReachable && !localStorage.getItem(ADMIN_PASSWORD_HASH_KEY)) return null;
    return verifyCachedAdminPassword(value);
}

/* فتح لوحة الأدمن في دالة واحدة: تتكفّل شاشة القفل المشتركة بندائها بعد الموشن،
   وتُستدعى مباشرة حين تكون الشاشة غير محمّلة. */
window.openAdminScreen = () => {
    const admin = document.getElementById('admin-screen');
    if (!admin) return;
    window.closeModals();
    const main = document.getElementById('main-screen');
    if (main) main.style.display = 'none';
    admin.classList.add('active-screen');
    sessionStorage.setItem('active_screen', 'admin');
    window.dispatchEvent(new CustomEvent('royal-login-verified'));
    // اللوحة تُرسم بعد إطارين: لا زحف ولا تأخير لحظة انتهاء الحركة
    requestAnimationFrame(() => setTimeout(() => { if (isAdminActive()) window.updateAdminDashboard(); }, 0));
};
window.checkAdminPassword = async () => {
    const inputPass = String(document.getElementById('admin-password').value || '').trim();
    if (!/^\d{4}$/.test(inputPass)) {
        window.showAlert('رمز الدخول يجب أن يكون 4 أرقام فقط', 'error');
        return false;
    }
    let verified = null;
    try { verified = await verifyAdminPassword(inputPass); } catch (_) {}
    if (verified === true) {
        secureAdminToken = "AUTH_ROYAL_" + Math.random().toString(36).substring(2, 15);
        sessionStorage.setItem('active_screen', 'admin');
        const field = document.getElementById('admin-password');
        if (field) field.value = '';
        if (!window.royalLoginPresent) window.openAdminScreen();
    } else if (verified === null) {
        if (!window.royalLoginPresent) window.showAlert('تعذّر التحقق من رمز الدخول حالياً. تحقق من الاتصال أو افتح النظام مرة واحدة وهو متصل.', 'error');
    } else {
        if (!window.royalLoginPresent) window.showAlert('رمز الدخول خاطئ!', 'error');
    }
    return verified;
};
// ---------------- نظام الإشعارات المنزلقة (Toast Notifications) ----------------
window.showAlert = (msg, type = 'warning') => {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast-msg toast-${type}`;

    let icon = '<i class="fa-solid fa-triangle-exclamation"></i>';
    if (type === 'success') icon = '<i class="fa-solid fa-circle-check"></i>';
    if (type === 'error') icon = '<i class="fa-solid fa-circle-xmark"></i>';

    toast.innerHTML = `
        ${icon}
        <span>${window.escapeHTML(msg)}</span>
        <div class="toast-progress"></div>
    `;

    // إضافة الإشعار للحاوية
    container.appendChild(toast);

    // إزالة الإشعار بعد 3 ثواني مع حركة خروج ناعمة
    setTimeout(() => {
        toast.style.animation = 'slideOutLeft 0.4s forwards';
        setTimeout(() => {
            if (container.contains(toast)) container.removeChild(toast);
        }, 400); // الانتظار حتى تنتهي حركة الخروج
    }, 3000);
};

// 🔴 توجيه الـ alert الافتراضي ليعمل كـ Toast
window.alert = (msg) => {
    window.showAlert(msg, 'error'); 
};

// الخطأ غير المتوقع كان يوقف الزر منتصف العمل بلا رسالة؛ الآن السبب يظهر على الشاشة.
let lastErrorToast = 0;
window.addEventListener('error', (e) => {
    const text = String(e.message || '').slice(0, 120);
    if (!text || Date.now() - lastErrorToast < 5000) return;
    lastErrorToast = Date.now();
    window.showAlert('⚠️ النظام توقف عند هذه الخطوة: ' + text + ' — أعد المحاولة وأبلغ الإدارة', 'error');
});

// ---------------- بناء الواجهة (الخلايا) ----------------
let sortableInstance = null; 

window.renderItems = () => {
    const grid = document.getElementById('items-grid');
    if(!grid) return;
    
    if (sortableInstance) sortableInstance.destroy();
    
    grid.innerHTML = '';
    if(localData.catalog) {
        const cellsFragment = document.createDocumentFragment();
        localData.catalog.forEach((item, index) => {
            const cell = document.createElement('div');
            cell.className = 'item-cell';
            cell.setAttribute('data-id', item.id); 
            cell.style.setProperty('--i', index % 4); 
            
            cell.onclick = (e) => {
                // منع النقر إذا كان العنصر يُسحب حالياً
                if(grid.classList.contains('grid-dragging')) return;
                window.openServiceModal(item);
            };
            
            cell.innerHTML = `
                ${window.itemIconHTML(item)}
                <div class="item-name">${window.escapeHTML(item.name)}</div>
            `;
            cellsFragment.appendChild(cell);
        });
        grid.appendChild(cellsFragment);
    }

    if (typeof Sortable !== 'undefined') {
        sortableInstance = new Sortable(grid, {
            animation: 350,
            delay: 250, 
            delayOnTouchOnly: true, // مهم: تأخير فقط على شاشات اللمس. الماوس يعمل فوراً ويسحب أسهل.
            touchStartThreshold: 3, // سماحية صغيرة للحركة قبل تفعيل السحب (يمنع السحب الخاطئ عند التمرير)
            ghostClass: 'sortable-ghost',
            dragClass: 'sortable-drag',
            chosenClass: 'sortable-chosen',
            forceFallback: true, // إجبار المكتبة على استخدام محركها الخاص للحركة بدلاً من محرك المتصفح الافتراضي (وهذا سر النعومة)
            fallbackClass: 'sortable-drag', 
            fallbackTolerance: 3, // يجب تحريك الماوس 3 بكسلات لتبدأ الحركة، لتجنب النقر المزدوج
            
            onStart: function (evt) {
                grid.classList.add('grid-dragging'); 
                if(navigator.vibrate) navigator.vibrate(50);
            },
            onEnd: function (evt) {
                // تأخير بسيط جداً لإزالة كلاس grid-dragging للسماح بانتهاء النقر دون فتح النافذة المزعج
                setTimeout(() => {
                    grid.classList.remove('grid-dragging');
                }, 100);
                
                if(navigator.vibrate) navigator.vibrate([30, 50, 30]); 
                
                const newOrderIds = Array.from(grid.children).map(el => el.getAttribute('data-id'));
                const newCatalog = [];
                
                newOrderIds.forEach(id => {
                    const found = localData.catalog.find(i => i.id === id);
                    if(found) newCatalog.push(found);
                });
                
                localData.catalog = newCatalog;
                saveDataToCloud(); 
            }
        });
    }
};

// جسر توافق للدوال القديمة التي تستدعي renderItems بدون window
function renderItems() { window.renderItems(); }

// ---------------- إضافة/تعديل/حذف خدمة (الكتالوج) ----------------
window.openAddServiceModal = () => {
    document.getElementById('new-srv-name').value = '';
    document.getElementById('new-srv-price-wash').value = '';
    document.getElementById('new-srv-price-iron').value = '';
    document.getElementById('new-srv-price-wash-only').value = '';

    buildIconPicker(document.getElementById('icon-picker'), document.getElementById('new-srv-icon'), availableIcons[0]);

    document.getElementById('modal-add-service').style.display = 'flex';
};

window.saveNewService = () => {
    const name = document.getElementById('new-srv-name').value.trim();
    const selectedIcon = document.getElementById('new-srv-icon').value;
    const icon = isKnownIconValue(selectedIcon) ? selectedIcon : availableIcons[0];

    // سحب القيم وإعطاء 0 كقيمة افتراضية
    const priceWash = parseFloat(document.getElementById('new-srv-price-wash').value) || 0;
    const priceIron = parseFloat(document.getElementById('new-srv-price-iron').value) || 0;
    const priceWashOnly = parseFloat(document.getElementById('new-srv-price-wash-only').value) || 0;

    // التأكد من كتابة الاسم على الأقل
    if (!name) return alert('الرجاء إدخال اسم القطعة');
    if ([priceWash, priceIron, priceWashOnly].some(price => price < 0)) return alert('لا يمكن إدخال سعر سالب');
    if (priceWash === 0 && priceIron === 0 && priceWashOnly === 0) return alert('يجب تسعير خدمة واحدة على الأقل!');

    const newItem = {
        id: 'item_' + Date.now(),
        name: name, 
        icon: icon,
        // هنا تم وضع الأسعار في مكانها الصحيح داخل الكائن
        prices: { wash_iron: priceWash, iron_only: priceIron, wash_only: priceWashOnly }
    };

    localData.catalog.push(newItem);
    set(ref(database, 'royal_data/catalog/' + newItem.id), newItem);
    saveDataToCloud();
    renderItems();
    window.closeModals();
};

window.openEditServiceModal = () => {
    if(!localData.catalog || localData.catalog.length === 0) return alert('لا توجد خدمات لتعديلها');
    const select = document.getElementById('edit-srv-select');
    const editOpts = [];
    localData.catalog.forEach(item => { editOpts.push(`<option value="${window.escapeHTML(item.id)}">${window.escapeHTML(item.name)}</option>`); });
    select.innerHTML = '<option value="" disabled selected>-- اختر الخدمة --</option>' + editOpts.join('');
    
    document.getElementById('edit-srv-name').value = '';
    document.getElementById('edit-srv-price-wash').value = '';
    document.getElementById('edit-srv-price-iron').value = '';
    document.getElementById('edit-srv-price-wash-only').value = '';
    
    // تفريغ شبكة الأيقونات بانتظار اختيار خدمة ليتم تحديد الأيقونة المناسبة
    document.getElementById('edit-icon-picker').innerHTML = '';
    document.getElementById('edit-srv-icon').value = '';

    document.getElementById('modal-edit-service').style.display = 'flex';
};

window.loadServiceToEdit = () => {
    const id = document.getElementById('edit-srv-select').value;
    const item = localData.catalog.find(i => i.id === id);
    if(item) {
        document.getElementById('edit-srv-name').value = item.name;
        document.getElementById('edit-srv-price-wash').value = item.prices.wash_iron || 0;
        document.getElementById('edit-srv-price-iron').value = item.prices.iron_only || 0;
        document.getElementById('edit-srv-price-wash-only').value = item.prices.wash_only || 0;
        
        // رسم شبكة الأيقونات المصممة وتحديد الحالية (قيم FontAwesome القديمة تُعامَل كـ"تلقائي").
        buildIconPicker(document.getElementById('edit-icon-picker'), document.getElementById('edit-srv-icon'), item.icon || '');
    }
};

window.saveEditedService = () => {
    const id = document.getElementById('edit-srv-select').value;
    const name = document.getElementById('edit-srv-name').value.trim();
    const selectedIcon = document.getElementById('edit-srv-icon').value; // جلب الأيقونة المحددة
    const newIcon = isKnownIconValue(selectedIcon) ? selectedIcon : 'fa-shirt';

    // سحب القيم وإعطاء 0 كقيمة افتراضية إذا كان الحقل فارغاً
    const priceWash = parseFloat(document.getElementById('edit-srv-price-wash').value) || 0;
    const priceIron = parseFloat(document.getElementById('edit-srv-price-iron').value) || 0;
    const priceWashOnly = parseFloat(document.getElementById('edit-srv-price-wash-only').value) || 0;

    if (!id || !name) return alert('الرجاء اختيار الخدمة وتحديد الاسم');
    if ([priceWash, priceIron, priceWashOnly].some(price => price < 0)) return alert('لا يمكن إدخال سعر سالب');
    if (priceWash === 0 && priceIron === 0 && priceWashOnly === 0) return alert('يجب تسعير خدمة واحدة على الأقل!');

    const index = localData.catalog.findIndex(i => i.id === id);
    if(index > -1) {
        localData.catalog[index].name = name;
        localData.catalog[index].icon = newIcon; // حفظ الأيقونة الجديدة
        localData.catalog[index].prices.wash_iron = priceWash;
        localData.catalog[index].prices.iron_only = priceIron;
        localData.catalog[index].prices.wash_only = priceWashOnly;

        set(ref(database, 'royal_data/catalog/' + id), localData.catalog[index]);
        saveDataToCloud();
        renderItems();
        window.closeModals();
    }
};

window.openDeleteServiceModal = () => {
    if(!localData.catalog || localData.catalog.length === 0) return alert('لا توجد خدمات لحذفها');
    const select = document.getElementById('delete-srv-select');
    const delOpts = [];
    localData.catalog.forEach(item => { delOpts.push(`<option value="${window.escapeHTML(item.id)}">${window.escapeHTML(item.name)}</option>`); });
    select.innerHTML = '<option value="" disabled selected>-- اختر الخدمة لحذفها --</option>' + delOpts.join('');
    document.getElementById('modal-delete-service').style.display = 'flex';
};

window.confirmDeleteService = () => {
    const id = document.getElementById('delete-srv-select').value;
    if(!id) return alert('الرجاء اختيار خدمة أولاً');
    
    const index = localData.catalog.findIndex(i => i.id === id);
    if(index > -1) {
        localData.catalog.splice(index, 1);
        remove(ref(database, 'royal_data/catalog/' + id));
        saveDataToCloud();
        renderItems();
        window.closeModals();
    }
};

// ---------------- نظام السلة (الـ Cart) ----------------
window.openServiceModal = (item) => {
    pendingItem = item;
    
    // سحب الأسعار وتحويل الفراغ إلى صفر
    let pWashIron = item.prices.wash_iron || 0;
    let pIronOnly = item.prices.iron_only || 0;
    let pWashOnly = item.prices.wash_only || 0;

    let available = [];
    if(pWashIron > 0) available.push('wash_iron');
    if(pIronOnly > 0) available.push('iron_only');
    if(pWashOnly > 0) available.push('wash_only');

    // السحر هنا: إذا توفرت خدمة واحدة فقط، نضيفها فوراً ونتخطى النافذة المزعجة!
    if(available.length === 1) {
        window.addToCartSelected(available[0]);
        return;
    } else if(available.length === 0) {
        return window.showAlert('عذراً، هذه القطعة لا تحتوي على خدمات مسعرة!', 'error');
    }

    document.getElementById('service-item-name').innerText = item.name;

    const btnWashIron = document.getElementById('btn-sel-wash-iron');
    const btnIron = document.getElementById('btn-sel-iron');
    const btnWash = document.getElementById('btn-sel-wash-only');

    // إظهار فقط الأزرار التي تمتلك سعراً أكبر من صفر
    if(pWashIron > 0) { btnWashIron.style.display = 'flex'; document.getElementById('price-wash').innerText = pWashIron.toLocaleString() + ' د.ع'; } else btnWashIron.style.display = 'none';
    if(pIronOnly > 0) { btnIron.style.display = 'flex'; document.getElementById('price-iron').innerText = pIronOnly.toLocaleString() + ' د.ع'; } else btnIron.style.display = 'none';
    if(pWashOnly > 0) { btnWash.style.display = 'flex'; document.getElementById('price-wash-only-val').innerText = pWashOnly.toLocaleString() + ' د.ع'; } else btnWash.style.display = 'none';

    document.getElementById('modal-service').style.display = 'flex';
};

window.addToCartSelected = (serviceType) => {
    const price = pendingItem.prices[serviceType];
    let serviceName = '';
    if (serviceType === 'wash_iron') serviceName = 'غسيل وكوي';
    else if (serviceType === 'iron_only') serviceName = 'كوي فقط';
    else if (serviceType === 'wash_only') serviceName = 'غسيل فقط';
    
    const existing = currentCart.find(i => i.id === pendingItem.id && i.service === serviceType);
    if(existing) existing.qty += 1;
    else currentCart.push({ id: pendingItem.id, name: pendingItem.name, service: serviceType, serviceName: serviceName, price: price, qty: 1 });
    
    window.closeModals();
    renderCart();
};

window.removeCartItem = (index) => { currentCart.splice(index, 1); renderCart(); };
window.increaseQty = (index) => { currentCart[index].qty++; renderCart(); };
window.decreaseQty = (index) => { 
    if(currentCart[index].qty > 1) { currentCart[index].qty--; renderCart(); }
    else { window.removeCartItem(index); }
};

// دالة التحكم بأسهم الخصم (بمضاعفات 250) مع تأثير العداد المزدوج
window.adjustDiscount = (amount) => {
    const discountInput = document.getElementById('cart-discount');
    if (!discountInput) return;
    
    const subTotal = currentCart.reduce((sum, item) => sum + (item.price * item.qty), 0);
    
    // الحماية 1: منع الاستخدام والسلة فارغة
    if (subTotal === 0) {
        discountInput.value = ''; 
        return window.showAlert('أضف قطعاً للسلة أولاً قبل وضع الخصم!', 'warning');
    }

    let startVal = Math.max(0, parseFloat(discountInput.value) || 0);
    let endVal = startVal + amount;
    
    if (endVal < 0) endVal = 0;
    
    // الحماية 2: إيقاف الخصم عند وصوله لمبلغ القائمة
    if (endVal > subTotal) {
        endVal = subTotal;
        window.showAlert('وصلت للحد الأقصى! لا يمكن تجاوز مبلغ القائمة.', 'warning');
    }
    
    if (startVal === endVal) return; // لا حاجة للحركة إذا لم يتغير شيء

    // حساب المجموع القديم والجديد لعمل تأثير حركي متزامن للطرفين
    const startTotal = Math.max(0, subTotal - startVal);
    const endTotal = Math.max(0, subTotal - endVal);
    const totalNumEl = document.getElementById('cart-total-num');
    const totalWrapperEl = document.getElementById('cart-total-wrapper');

    // نبضة بصرية للمربع الأحمر لتأكيد النقر
    discountInput.style.transform = 'scale(1.08)';
    
    // نبضة للمجموع
    if (totalWrapperEl) {
        totalWrapperEl.classList.remove('bump', 'drop'); 
        void totalWrapperEl.offsetWidth; 
        totalWrapperEl.classList.add(endTotal > startTotal ? 'bump' : 'drop');
    }

    // إيقاف أي أنيميشن سابق في الحقل
    if (discountInput.animFrame) cancelAnimationFrame(discountInput.animFrame);
    
    let startTimestamp = null;
    const duration = 250; // ربع ثانية ليكون سريعاً ومريحاً للعين
    
    const step = (timestamp) => {
        if (!startTimestamp) startTimestamp = timestamp;
        const progress = Math.min((timestamp - startTimestamp) / duration, 1);
        
        let currDiscount = Math.floor(progress * (endVal - startVal) + startVal);
        let currTotal = Math.floor(progress * (endTotal - startTotal) + startTotal);
        
        // تحديث الحقلين لحظياً (تأثير العداد السريع)
        discountInput.value = currDiscount;
        if (totalNumEl) totalNumEl.innerText = currTotal.toLocaleString();
        
        if (progress < 1) {
            discountInput.animFrame = window.requestAnimationFrame(step);
        } else {
            // الوصول للنهاية بدقة
            discountInput.value = endVal;
            if (totalNumEl) totalNumEl.innerText = endTotal.toLocaleString();
            
            // إعادة الحقل لشكله الطبيعي
            discountInput.style.transform = 'scale(1)';
            if (totalWrapperEl) setTimeout(() => totalWrapperEl.classList.remove('bump', 'drop'), 50);
            
            // حفظ البيانات الرسمية لكي لا تضيع إذا انطفأت الحاسبة فجأة
            window.lastCartTotal = endTotal;
            localStorage.setItem('cart_draft', JSON.stringify(currentCart));
            delete discountInput.animFrame;
        }
    };
    discountInput.animFrame = window.requestAnimationFrame(step);
};

window.renderCart = () => {
    const tbody = document.getElementById('cart-items');
    if (!tbody) return;
    const rows = [];

    let subTotal = 0;
    
    // 1. حساب المنتجات والمجموع الفرعي
    currentCart.forEach((item, index) => {
        const itemTotal = num(item.price) * num(item.qty);
        subTotal += itemTotal;
        let serviceClass = 'srv-iron';
        if(item.service === 'wash_iron') serviceClass = 'srv-wash-iron';
        else if(item.service === 'wash_only') serviceClass = 'srv-wash-only';

        rows.push(`
            <tr>
                <td>${index + 1}</td>
                <td>${window.escapeHTML(item.name)} <br><span class="service-type ${serviceClass}">${window.escapeHTML(item.serviceName)}</span></td>
                <td>${money(item.price)}</td>
                <td>
                    <div class="qty-controls">
                        <button class="qty-btn" onclick="window.increaseQty(${index})">+</button>
                        ${item.qty}
                        <button class="qty-btn" onclick="window.decreaseQty(${index})">-</button>
                    </div>
                </td>
                <td>
                    <button class="delete-btn" onclick="window.removeCartItem(${index})"><i class="fa-solid fa-trash"></i></button>
                    ${itemTotal.toLocaleString()}
                </td>
            </tr>
        `);
    });
    renderRows(tbody, rows);
    
    // 2. حساب الخصم وقفل الحماية الذكي
    const discountInput = document.getElementById('cart-discount');
    let discountVal = 0;
    if (discountInput && discountInput.value) {
        discountVal = num(discountInput.value);
        if (discountVal < 0) {
            discountVal = 0;
            discountInput.value = '0';
            window.showAlert('لا يمكن إدخال خصم سالب.', 'error');
        }
    }
    
    // فلتر 1: منع إضافة أي خصم إذا كانت السلة فارغة
    if (subTotal === 0 && discountVal > 0) {
        discountVal = 0;
        if (discountInput) discountInput.value = '';
        window.showAlert('السلة فارغة! أضف قطعاً أولاً.', 'error');
    }
    // فلتر 2: منع الخصم من تجاوز إجمالي مبلغ القائمة
    else if (discountVal > subTotal && subTotal > 0) {
        discountVal = subTotal;
        if (discountInput) discountInput.value = subTotal;
        window.showAlert('لا يمكن أن يتجاوز الخصم مبلغ القائمة الكلي!', 'error');
    }
    
    // فلتر الحماية: منع الخصم من تجاوز قيمة السلة عند الكتابة اليدوية
    if (discountVal > subTotal && subTotal > 0) {
        discountVal = subTotal;
        if (discountInput) discountInput.value = subTotal;
        window.showAlert('لا يمكن أن يتجاوز الخصم مبلغ القائمة الكلي!', 'error');
    }

    // 3. المبلغ الكلي النهائي
    let total = Math.max(0, subTotal - discountVal);

    // 4. تحديث واجهة الكاشير (تأثير العداد السريع للأرقام)
    if(document.getElementById('cart-subtotal-val')) {
        document.getElementById('cart-subtotal-val').innerText = subTotal.toLocaleString() + ' د.ع';
    }
    
    const totalNumEl = document.getElementById('cart-total-num');
    const totalWrapperEl = document.getElementById('cart-total-wrapper');
    
    if (totalNumEl) {
        let prevTotal = window.lastCartTotal || 0;
        
        if (total !== prevTotal) {
            // تفعيل محرك (تتصاعد وتتنازل الأرقام كعداد)
            if (typeof animateValue === 'function') {
                animateValue(totalNumEl, prevTotal, total, 350); // 350 جزء من الثانية لدوران الأرقام
            } else {
                totalNumEl.innerText = total.toLocaleString();
            }
            
            // التأثير النبضي المتوهج للصندوق بالتزامن مع العداد
            if (totalWrapperEl) {
                totalWrapperEl.classList.remove('bump', 'drop'); 
                void totalWrapperEl.offsetWidth; 
                totalWrapperEl.classList.add(total > prevTotal ? 'bump' : 'drop');
                setTimeout(() => totalWrapperEl.classList.remove('bump', 'drop'), 350);
            }
            window.lastCartTotal = total;
        } else if (prevTotal === 0 && total === 0) {
            totalNumEl.innerText = "0";
        }
    }
    
    // حفظ السلة مؤقتاً في حالة انقطاع الكهرباء
    localStorage.setItem('cart_draft', JSON.stringify(currentCart));
};

// ولكي لا تتعطل باقي الدوال التي كانت تستدعي الاسم القديم بدون window، نضيف هذا السطر كجسر:
function renderCart() { window.renderCart(); }

function generateInvoiceID() {
    const unique = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    return 'ROYAL-' + unique;
}

// ---------------- نظام البيع (تسجيل الطلبات) ----------------
window.openCheckoutModal = () => {
    if(currentCart.length === 0) return window.showAlert('السلة فارغة!', 'warning');
    
    // إذا كنا في وضع "تعديل طلب سابق"
    if (editingInvoiceId) {
        const inv = localData.invoices.find(i => i.id === editingInvoiceId);
        if (inv && inv.customer) {
            document.getElementById('checkout-name').value = inv.customer.name || '';
            document.getElementById('checkout-phone').value = inv.customer.phone || '';
            document.getElementById('checkout-pickup-date').value = inv.customer.pickupDate || '';
            document.getElementById('checkout-pickup-time').value = inv.customer.pickupTime || '';
            const depositInput = document.getElementById('checkout-deposit');
            depositInput.value = inv.customer.paid || 0;
            const historical = inv.date !== getRealTime().date;
            depositInput.disabled = historical;
            depositInput.title = historical ? 'العربون مثبت بقيمته الأصلية لحماية حسابات اليوم السابق' : '';
        }
    } else {
        // وضع "طلب جديد": تصفير الحقول
        document.getElementById('checkout-name').value = '';
        document.getElementById('checkout-phone').value = '';
        document.getElementById('checkout-pickup-date').value = '';
        document.getElementById('checkout-pickup-time').value = '';
        const depositInput = document.getElementById('checkout-deposit');
        depositInput.value = '0';
        depositInput.disabled = false;
        depositInput.title = '';
    }
    
    document.getElementById('modal-checkout').style.display = 'flex';
};
// اختصار الكيبورد لفتح شاشة الطلب (Ctrl + S)
document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if(document.getElementById('pos-screen').classList.contains('active-screen') && !editingInvoiceId) {
            window.openCheckoutModal();
        }
    }
});

// دالة حساب الرقم التسلسلي (تصفير تلقائي كل 15 أيام)
function getNextDailyNumber() {
    const MS_PER_DAY = 1000 * 60 * 60 * 24;
    const epoch = new Date('2024-01-01T00:00:00').getTime();
    const now = Date.now();
    
    // حساب دورة الـ 15 أيام الحالية
    const currentDays = Math.floor((now - epoch) / MS_PER_DAY);
    const currentCycle = Math.floor(currentDays / 15);
    
    let maxNumber = 0;
    
    // التدخل الجراحي: جدار زمني لفلترة الفواتير (نبحث في آخر 30 يوماً فقط)
    // هذا سيمنع المعالج من فحص آلاف الفواتير القديمة!
    const timeBarrier = now - (30 * MS_PER_DAY);
    
    (localData.invoices || []).forEach(inv => {
        // فلتر الأمان: إذا كانت الفاتورة أقدم من 30 يوماً، نتجاوزها فوراً بدون عمليات رياضية
        if (inv.dailyNumber && inv.timestamp && inv.timestamp >= timeBarrier) {
            const invDays = Math.floor((inv.timestamp - epoch) / MS_PER_DAY);
            const invCycle = Math.floor(invDays / 15);
            
            // إذا كانت الفاتورة السابقة ضمن نفس دورة الـ 15 يوماً، ننافس على أعلى رقم
            if (invCycle === currentCycle && inv.dailyNumber > maxNumber) {
                maxNumber = inv.dailyNumber;
            }
        }
    });
    return maxNumber + 1; // إعطاء الرقم التالي
}

window.confirmOrder = () => {
    const name = document.getElementById('checkout-name').value.trim();
    const phone = document.getElementById('checkout-phone').value.trim();
    const pickupDate = document.getElementById('checkout-pickup-date').value;
    const pickupTime = document.getElementById('checkout-pickup-time').value;
    const newDeposit = num(document.getElementById('checkout-deposit').value);

    if (!name) return window.showAlert('يرجى إدخال اسم الزبون.', 'warning');
    if (newDeposit < 0) return window.showAlert('لا يمكن إدخال عربون سالب.', 'error');

    // حساب المجموع الفرعي والخصم والمبلغ الكلي
    const subTotal = currentCart.reduce((sum, item) => sum + (num(item.price) * num(item.qty)), 0);
    const discountVal = num(document.getElementById('cart-discount').value);
    if (discountVal < 0) return window.showAlert('لا يمكن إدخال خصم سالب.', 'error');
    const total = Math.max(0, subTotal - discountVal);

    let editingIndex = -1;
    let oldInv = null;
    let depositToSave = newDeposit;
    if (editingInvoiceId) {
        editingIndex = localData.invoices.findIndex(i => i.id === editingInvoiceId);
        if (editingIndex === -1) return window.showAlert('لم أعد العثور على الطلب، حدّث الصفحة.', 'error');
        oldInv = localData.invoices[editingIndex];
        if (oldInv.type !== 'active') return window.showAlert('لم يعد هذا الطلب نشطاً؛ تم إلغاء التعديل لحماية الفاتورة.', 'error');

        const originalDeposit = num(oldInv.customer ? oldInv.customer.paid : 0);
        const sameDay = oldInv.date === getRealTime().date;
        if (!sameDay && Math.abs(newDeposit - originalDeposit) > 0.001) {
            return window.showAlert('لا يمكن تغيير عربون طلب من يوم سابق حتى لا تتغيّر حسابات الأيام السابقة.', 'warning');
        }
        depositToSave = sameDay ? newDeposit : originalDeposit;
    }

    if (depositToSave > total) return window.showAlert('العربون أكبر من المبلغ الكلي!', 'error');

    let savedInvoice = null;

    // === حالة (تعديل طلب موجود) ===
    if (editingInvoiceId) {
        const index = editingIndex;
        const oldInvoiceSnapshot = JSON.parse(JSON.stringify(oldInv));

        // لقطة قبل الكتابة فوق الملاحظات واسم الزبون، لأن منها نعرف إن كانت الفاتورة على باقة VIP
        const vipSnapshot = {
            wasVip: oldInv.paymentType === 'subscription' || oldInv.paymentType === 'mixed' || !!(oldInv.notes && oldInv.notes.includes('VIP')),
            ownerName: oldInv.customer ? (oldInv.customer.name || '') : ''
        };
        
        localData.invoices[index].items = [...currentCart];
        localData.invoices[index].total = total;
        localData.invoices[index].subTotal = subTotal;
        localData.invoices[index].discount = discountVal;
        localData.invoices[index].notes = document.getElementById('cart-notes').value;
        localData.invoices[index].customer = { name, phone, pickupDate, pickupTime, paid: depositToSave, remaining: total - depositToSave };
        savedInvoice = localData.invoices[index];

        // إعادة موازنة باقة VIP إن كانت الفاتورة مدفوعة منها، ثم تُكتب النتيجة مع الفاتورة
        window.rebalanceVipOnEdit(localData.invoices[index], total, vipSnapshot, depositToSave);

        window.logAction('تعديل طلب', `تعديل طلب رقم: ${oldInv.dailyNumber || oldInv.id}`, total, { oldInvoice: oldInvoiceSnapshot, newCart: currentCart });
        
        // paymentType غير المرسل إذا كان undefined يمنع رفض فايربيس للكتابة وتوقف الزر بصمت
        const editedPatch = {
            items: localData.invoices[index].items,
            total: localData.invoices[index].total,
            subTotal: localData.invoices[index].subTotal,
            discount: localData.invoices[index].discount,
            notes: localData.invoices[index].notes,
            customer: localData.invoices[index].customer
        };
        if (localData.invoices[index].paymentType) editedPatch.paymentType = localData.invoices[index].paymentType;
        if (localData.invoices[index].subscriptionId) editedPatch.subscriptionId = localData.invoices[index].subscriptionId;
        update(ref(database, 'royal_data/invoices/' + editingInvoiceId), editedPatch);
        
        window.showAlert('تم حفظ التعديلات بنجاح!', 'success');
        
        // إعادة واجهة الكاشير لطبيعتها
        document.getElementById('btn-save-edit').style.display = 'none';
        document.getElementById('btn-main-checkout').style.display = 'flex';
        editingInvoiceId = null;

    } 
    // === حالة (تسجيل طلب جديد كلياً) ===
    else {
        const dailyNum = getNextDailyNumber();
        const realT = getRealTime();
        const invoice = {
            id: generateInvoiceID(), 
            dailyNumber: dailyNum,
            date: realT.date, 
            time: realT.time, 
            timestamp: realT.timestamp, 
            type: 'active',
            items: [...currentCart], 
            total: total,
            subTotal: subTotal,
            discount: discountVal,
            notes: document.getElementById('cart-notes').value, 
            customer: { name, phone, pickupDate, pickupTime, paid: newDeposit, remaining: total - newDeposit }
        };

        localData.invoices.push(invoice);
        savedInvoice = invoice;

        window.logAction('تسجيل طلب جديد', `رقم تسلسلي: ${dailyNum} | للزبون: ${name}`, newDeposit, invoice);
        set(ref(database, 'royal_data/invoices/' + invoice.id), invoice);
        window.showAlert(`تم تسجيل الطلب بنجاح (رقم ${dailyNum})`, 'success');
    }

    // السحر الجراحي هنا: إجبار واجهة المستخدم على التنظيف والإغلاق فوراً قبل أي عملية ثقيلة (الطباعة)
    window.recalculateDailySales(); 
    updateUI(); 
    currentCart = []; 
    document.getElementById('cart-notes').value = '';
    if (document.getElementById('cart-discount')) document.getElementById('cart-discount').value = '0';
    localStorage.removeItem('cart_draft'); 
    renderCart();
    window.closeModals();

    // نقل الطباعة للخلفية (Asynchronous) لكي لا تجمد الواجهة وتمنع الإغلاق
    if (savedInvoice && autoPrintEnabled()) {
        // الطباعة تُطبع من السجل الذي حُفظ للتو، لا من آخر عنصر في المصفوفة
        const targetInvoice = savedInvoice;
        setTimeout(() => {
            try {
                const printing = window.printInvoice(targetInvoice);
                if (printing && typeof printing.catch === 'function') {
                    printing.catch(e => console.error("خطأ في الطباعة", e));
                }
            } catch(e) { console.error("خطأ في الطباعة", e); }
        }, 400); // تأخير بسيط جداً ريثما تنغلق النافذة بانسيابية
    }
    
    editingInvoiceId = null; // تصفير متغير التعديل بأمان
};

// --- التنبؤ الذكي بأسماء الزبائن في الكاشير ---
window.filterCheckoutCustomerNames = (val) => {
    const list = document.getElementById('checkout-autocomplete-list');
    list.innerHTML = '';
    if(!val) { list.style.display = 'none'; return; }
    
    // جلب جميع الزبائن من الفواتير والديون لاستخراج أحدث رقم هاتف
    let customerMap = new Map();
    // جلب من الفواتير (من الأقدم للأحدث ليتم الكتابة فوق الرقم القديم بأحدث رقم)
    (localData.invoices || []).slice().reverse().forEach(inv => {
        if(inv.customer && inv.customer.name && inv.customer.name.trim() !== "") {
            customerMap.set(inv.customer.name, inv.customer.phone || "");
        }
    });
    
    let uniqueCustomers = Array.from(customerMap, ([name, phone]) => ({ name, phone }));
    let matches = uniqueCustomers.filter(c => c.name.includes(val));
    
    if(matches.length > 0) {
        // عرض أول 5 مقترحات فقط لتكون القائمة سريعة
        matches.slice(0, 5).forEach(c => {
            let div = document.createElement('div');
            div.className = 'autocomplete-item';
            div.innerHTML = `${window.escapeHTML(c.name)} <span style="color:#888; font-size:12px;">(${window.escapeHTML(c.phone || 'بدون رقم')})</span>`;
            div.onclick = () => {
                document.getElementById('checkout-name').value = c.name;
                document.getElementById('checkout-phone').value = c.phone || '';
                list.style.display = 'none';
            };
            list.appendChild(div);
        });
        list.style.display = 'block';
    } else {
        list.style.display = 'none';
    }
};

// إخفاء القوائم عند النقر خارجها
document.addEventListener('click', function (e) {
    if(document.getElementById('checkout-autocomplete-list') && e.target.id !== 'checkout-name') {
        document.getElementById('checkout-autocomplete-list').style.display = 'none';
    }
    if(document.getElementById('sub-autocomplete-list') && e.target.id !== 'sub-customer-name') {
        document.getElementById('sub-autocomplete-list').style.display = 'none';
    }
});

// ---------------- الفواتير السابقة (عرض، تعديل، حذف) ----------------
window.openPreviousInvoices = () => {
    const tbody = document.getElementById('invoices-list-body');

    let filterText = document.getElementById('inv-search-text')?.value.toLowerCase() || '';
    let dateFilter = document.getElementById('inv-date-filter')?.value;

    // الافتراضي: عرض فواتير اليوم فقط لحماية الذاكرة وتسريع الفتح
    if (!dateFilter) {
        dateFilter = getRealTime().date;
        if (document.getElementById('inv-date-filter')) document.getElementById('inv-date-filter').value = dateFilter;
    }

    const startTimestamp = new Date(dateFilter + 'T00:00:00').getTime();
    const endTimestamp = new Date(dateFilter + 'T23:59:59').getTime();

    // التصفية قبل الترتيب: نرتّب فواتير اليوم المطابقة فقط بدل تاريخ كامل.
    // وإخفاء الطلبات قيد الانتظار (Active) لتبقى في المستودع فقط.
    const matched = (localData.invoices || []).filter(inv => {
        const ts = num(inv.timestamp);
        if (ts < startTimestamp || ts > endTimestamp) return false;
        if (inv.type === 'active') return false;
        if (!filterText) return true;
        const customerName = inv.customer ? String(inv.customer.name || '').toLowerCase() : '';
        return String(inv.id || '').toLowerCase().includes(filterText) || customerName.includes(filterText);
    }).sort((a, b) => num(b.timestamp) - num(a.timestamp));

    // سقف العرض: 300 فاتورة كافية لليوم الواحد وتحمي الذاكرة والرسم من التاريخ الضخم
    const INV_CAP = 300;
    const hidden = Math.max(0, matched.length - INV_CAP);
    const visible = hidden ? matched.slice(0, INV_CAP) : matched;

    const rowHTML = (inv) => {
        let typeStr = inv.paymentType === 'cash' || inv.type === 'cash'
            ? 'نقدي (كاش)'
            : (inv.paymentType === 'electronic' || inv.type === 'electronic'
                ? 'إلكتروني'
                : (inv.paymentType === 'credit' || inv.type === 'credit' ? 'آجل' : 'مستلم'));
        return `
            <tr>
                <td>${window.escapeHTML(inv.date || '-')}</td>
                <td>${window.escapeHTML(inv.customer?.name || 'بدون اسم')}</td>
                <td>${typeStr}</td>
                <td>${money(inv.total)}</td>
                <td>
                    <i class="fa-solid fa-eye action-icon" onclick="window.viewInvoice(${window.escapeJS(inv.id)})" title="عرض"></i>
                    <i class="fa-solid fa-pen action-icon" style="color: #4a90e2;" onclick="window.editInvoice(${window.escapeJS(inv.id)})" title="تعديل"></i>
                    ${inv.type === 'archived' ? `<i class="fa-solid fa-rotate-left action-icon revert-delivery-icon" onclick="window.revertDelivery(${window.escapeJS(inv.id)})" title="استرجاع تسليم"></i>` : ''}
                    <i class="fa-solid fa-trash action-icon" style="color: var(--red-danger);" onclick="window.deleteInvoice(${window.escapeJS(inv.id)})" title="حذف"></i>
                </td>
            </tr>
        `;
    };

    renderVirtualRows(tbody, visible, rowHTML, 5);

    const notice = document.getElementById('inv-cap-notice');
    if (notice) {
        notice.style.display = hidden ? 'block' : 'none';
        if (hidden) notice.textContent = `يوجد ${hidden} فاتورة إضافية في هذا اليوم — استخدم البحث أو التاريخ للوصول إليها.`;
    }
    document.getElementById('modal-invoices').style.display = 'flex';
};

window.editInvoice = (id) => {
    const invoice = localData.invoices.find(i => i.id === id);
    if(!invoice) return window.showAlert('لم يتم العثور على الطلب في الذاكرة، حدّث الصفحة ثم حاول مجدداً.', 'error');
    if (invoice.type === 'credit') return window.showAlert('عذراً، لا يمكن تعديل فواتير البيع الآجل.', 'error');
    if (invoice.type === 'archived') return window.showAlert('هذه الفاتورة تم تسليمها وأرشفتها ولا يمكن تعديلها.', 'error');

    const items = asList(invoice.items);
    if (items.length === 0) return window.showAlert('هذا الطلب لا يحتوي قطعاً قابلة للتعديل.', 'warning');

    currentCart = normalizeCart(JSON.parse(JSON.stringify(items)));
    document.getElementById('cart-notes').value = invoice.notes || '';
    
    // جلب الخصم القديم للفاتورة وعرضه
    const discountInput = document.getElementById('cart-discount');
    if (discountInput) discountInput.value = invoice.discount || 0;
    
    editingInvoiceId = invoice.id;
    
    // التدخل الجراحي: إخفاء زر (بيع) وإظهار زر (حفظ التعديلات) قبل رسم السلة،
    // حتى لو تعطّل الرسم لسبب ما لا يبقى الكاشير بلا أزرار أو بحالة نصف محفوظة.
    window.closeModals();
    document.getElementById('btn-main-checkout').style.display = 'none';
    document.getElementById('btn-save-edit').style.display = 'flex';
    renderCart();
};

// يعيد موازنة خصم باقة VIP بعد تعديل مجاميع الفاتورة، بنفس قواعد الدفع عند الاستلام
window.rebalanceVipOnEdit = (inv, newTotal, info, deposit) => {
    if (!info.wasVip) return;

    const subscriptions = asList(localData.subscriptions);
    const sub = subscriptions.find(item => item.id && item.id === inv.subscriptionId)
        || subscriptions.find(item => item.customerName === info.ownerName);
    if (!sub) return;

    const subInvoices = asList(sub.invoices);
    const invInSub = subInvoices.findIndex(item => item.id === inv.id);
    if (invInSub === -1) return;

    const depositAmount = Math.min(Math.max(0, num(deposit)), Math.max(0, num(newTotal)));
    const dueAfterDeposit = Math.max(0, num(newTotal) - depositAmount);

    // إرجاع الرصيد القديم للباقة ثم خصم الرصيد الجديد حسب المبلغ المعدّل بعد العربون
    sub.consumedAmount = Math.max(0, num(sub.consumedAmount) - num(subInvoices[invInSub].deducted));

    const subBalance = Math.max(0, num(sub.totalValue) - sub.consumedAmount);
    const newDeducted = Math.min(dueAfterDeposit, subBalance);
    const newCash = Math.max(0, dueAfterDeposit - newDeducted);

    sub.consumedAmount += newDeducted;
    subInvoices[invInSub].deducted = newDeducted;
    subInvoices[invInSub].cash = newCash;
    sub.invoices = subInvoices;
    inv.subscriptionId = sub.id;

    if (inv.customer) {
        inv.customer.remainingPaid = newCash;
        inv.customer.subDeducted = newDeducted;
        inv.customer.remaining = 0;
    }

    // يبقى سجل الكاش مرتبطاً بالدفع الذي حصل فعلاً؛ تعديل الفاتورة لا ينشئ دفعة جديدة
    const mixedPayments = (localData.payments || []).filter(payment => {
        if (payment.type !== 'دفع مختلط (VIP + كاش)') return false;
        return payment.invoiceId === inv.id || asList(payment.allocations).some(item => item.invoiceId === inv.id);
    });
    if (mixedPayments.length) {
        const primary = mixedPayments[0];
        const paymentsToRemove = newCash > 0 ? mixedPayments.slice(1) : mixedPayments;
        if (newCash > 0) {
            primary.amount = newCash;
            primary.details = `متبقي فاتورة ${inv.dailyNumber || inv.id} للزبون ${sub.customerName}`;
            if (primary.id) update(ref(database, 'royal_data/payments/' + primary.id), {
                amount: primary.amount,
                details: primary.details
            });
        }
        paymentsToRemove.forEach(payment => {
            if (payment.id) remove(ref(database, 'royal_data/payments/' + payment.id));
        });
        localData.payments = (localData.payments || []).filter(payment => !paymentsToRemove.includes(payment));
    }

    // يُقتطع من أول '💳' لا من '| 💳' فقط، وإلا كل تعديل يضيف سطر VIP فوق القديم
    const notesText = inv.notes || '';
    const vipMark = notesText.indexOf('💳');
    const baseNotes = vipMark === -1 ? notesText.trim() : notesText.slice(0, vipMark).replace(/\s*\|\s*$/, '').trim();
    const remainingBalText = (num(sub.totalValue) - sub.consumedAmount).toLocaleString();
    inv.notes = (baseNotes ? baseNotes + ' | ' : '') + `💳 دُفعت عبر فئة VIP (خُصم ${newDeducted.toLocaleString()} د.ع). المتبقي من الباقة: ${remainingBalText} د.ع.` + (newCash > 0 ? ` (المتبقي دُفع كاش: ${newCash.toLocaleString()} د.ع)` : '');
    inv.paymentType = newCash > 0 ? 'mixed' : 'subscription';

    update(ref(database, 'royal_data/subscriptions/' + sub.id), sub);
};

window.deleteInvoice = (id) => {
    window.showConfirm('تحذير: هل أنت متأكد من حذف هذه الفاتورة نهائياً؟ لا يمكن التراجع عن هذا الإجراء.', () => {
        const index = localData.invoices.findIndex(item => item.id === id);
        if (index === -1) return;
        const inv = localData.invoices[index];

        // 1. حذف الديون المرتبطة بها
        const linkedDebts = (localData.debts || []).filter(debt => debt.invoiceId === inv.id);
        linkedDebts.forEach(debt => {
            const debtIndex = localData.debts.findIndex(item => item.id === debt.id);
            if (debtIndex > -1) localData.debts.splice(debtIndex, 1);
            if (debt.id) remove(ref(database, 'royal_data/debts/' + debt.id));
        });

        // 2. حذف أو تعديل الدفعات المرتبطة بهوية الفاتورة immutable فقط
        const payments = asList(localData.payments);
        payments.filter(payment => {
            const allocations = asList(payment.allocations);
            return payment.invoiceId === inv.id
                || allocations.some(allocation => allocation.invoiceId === inv.id)
                || (!payment.invoiceId && allocations.length === 0 && asText(payment.details).includes(inv.id));
        }).forEach(payment => {
            const allocations = asList(payment.allocations);
            const allocatedHere = allocations
                .filter(allocation => allocation.invoiceId === inv.id)
                .reduce((sum, allocation) => sum + num(allocation.amount), 0);
            const remainingAllocations = allocations.filter(allocation => allocation.invoiceId !== inv.id);
            const paymentIndex = localData.payments.findIndex(item => item.id === payment.id);

            if (allocations.length && remainingAllocations.length) {
                payment.amount = Math.max(0, num(payment.amount) - allocatedHere);
                payment.allocations = remainingAllocations;
                if (payment.invoiceId === inv.id) payment.invoiceId = '';
                if (paymentIndex > -1) localData.payments[paymentIndex] = payment;
                update(ref(database, 'royal_data/payments/' + payment.id), {
                    amount: payment.amount,
                    allocations: payment.allocations,
                    invoiceId: payment.invoiceId || null
                });
            } else if (paymentIndex > -1) {
                localData.payments.splice(paymentIndex, 1);
                remove(ref(database, 'royal_data/payments/' + payment.id));
            }
        });

        // 3. إرجاع رصيد الـ VIP إذا كانت مدفوعة باشتراك
        if (inv.paymentType === 'subscription' || inv.paymentType === 'mixed' || (inv.notes && inv.notes.includes('VIP'))) {
            const subscriptions = asList(localData.subscriptions);
            const sub = subscriptions.find(item => item.id && item.id === inv.subscriptionId)
                || subscriptions.find(item => item.customerName === (inv.customer?.name || ''));
            if (sub) {
                const subInvoices = asList(sub.invoices);
                const invInSubIndex = subInvoices.findIndex(subInvoice => subInvoice.id === inv.id);
                if (invInSubIndex > -1) {
                    sub.consumedAmount = Math.max(0, num(sub.consumedAmount) - num(subInvoices[invInSubIndex].deducted));
                    sub.invoices = subInvoices.filter(subInvoice => subInvoice.id !== inv.id);
                    update(ref(database, 'royal_data/subscriptions/' + sub.id), sub);
                }
            }
        }

        window.logAction('حذف فاتورة', 'تم حذف فاتورة رقم: ' + (inv.dailyNumber || inv.id), inv.total, inv);

        // 4. الحذف النهائي
        localData.invoices.splice(index, 1);
        remove(ref(database, 'royal_data/invoices/' + id));
        if (pendingPickupId === id) pendingPickupId = null;

        // 5. إعادة حساب مبيعات اليوم بدقة من الصفر بناءً على البيانات النظيفة
        window.recalculateDailySales();
        updateUI();

        if (document.getElementById('modal-active-orders').style.display === 'flex') {
            window.renderActiveOrders();
        } else if (document.getElementById('modal-invoices').style.display === 'flex') {
            window.openPreviousInvoices();
        }
    });
};

// استرجاع تسليم بالخطأ: يُعيد الفاتورة المسلَّمة (archived) إلى المستودع (active)
// ويلغي آثار التسليم المالية فقط: الذمة، دفعة المتبقي، وخصم باقة VIP.
window.revertDelivery = (id) => {
    const inv = localData.invoices.find(item => item.id === id);
    if (!inv) return window.showAlert('لم يتم العثور على الفاتورة في الذاكرة، حدّث الصفحة ثم حاول مجدداً.', 'error');
    if (inv.type !== 'archived') return window.showAlert('هذه الفاتورة غير مسلَّمة، لا يوجد تسليم لاسترجاعه.', 'warning');

    window.showConfirm('تحذير: سيُرجع الطلب رقم ' + (inv.dailyNumber || inv.id) + ' إلى المستودع (قيد الانتظار) وتُلغى آثار تسليمه (الذمة ودفعة المتبقي وخصم الباقة).', () => {
        const current = localData.invoices.find(item => item.id === id);
        if (!current || current.type !== 'archived') return;

        // 1. إلغاء الذمة المسجلة عند التسليم الآجل
        const linkedDebts = (localData.debts || []).filter(debt => debt.invoiceId === current.id);
        linkedDebts.forEach(debt => {
            const debtIndex = localData.debts.findIndex(item => item.id === debt.id);
            if (debtIndex > -1) localData.debts.splice(debtIndex, 1);
            if (debt.id) remove(ref(database, 'royal_data/debts/' + debt.id));
        });

        // 2. إلغاء دفعة المتبقي التي أُنشئت لحظة التسليم فقط
        const deliveryPaymentTypes = ['دفع كاش (متبقي طلب)', 'دفع إلكتروني (متبقي طلب)'];
        (asList(localData.payments)).filter(payment =>
            payment.invoiceId === current.id && deliveryPaymentTypes.includes(payment.type)
        ).forEach(payment => {
            const paymentIndex = localData.payments.findIndex(item => item.id === payment.id);
            if (paymentIndex > -1) localData.payments.splice(paymentIndex, 1);
            if (payment.id) remove(ref(database, 'royal_data/payments/' + payment.id));
        });

        // 3. إرجاع رصيد باقة VIP المخصوم عند التسليم
        const deducted = num(current.customer?.subDeducted);
        if (deducted > 0 || current.subscriptionId) {
            const subscriptions = asList(localData.subscriptions);
            const sub = subscriptions.find(item => item.id && item.id === current.subscriptionId)
                || subscriptions.find(item => item.customerName === (current.customer?.name || ''));
            if (sub) {
                const subInvoices = asList(sub.invoices);
                const invInSubIndex = subInvoices.findIndex(subInvoice => subInvoice.id === current.id);
                if (invInSubIndex > -1) {
                    sub.consumedAmount = Math.max(0, num(sub.consumedAmount) - num(subInvoices[invInSubIndex].deducted));
                    sub.invoices = subInvoices.filter(subInvoice => subInvoice.id !== current.id);
                    update(ref(database, 'royal_data/subscriptions/' + sub.id), sub);
                }
            }
        }

        // 4. إعادة الفاتورة إلى المستودع بنفس عربونها ومتبقيها الأصلي
        const deposit = num(current.customer?.paid);
        current.type = 'active';
        delete current.paymentType;
        delete current.subscriptionId;
        if (current.customer) {
            current.customer.remaining = Math.max(0, num(current.total) - deposit);
            current.customer.remainingPaid = 0;
            current.customer.subDeducted = 0;
        }
        // قص سطر الباقة الذي أُضيف لحظة التسليم حتى لا تبقى الملاحظات تدّعي خصماً مُلغى
        const vipMark = (current.notes || '').indexOf('💳');
        if (vipMark > -1) current.notes = current.notes.slice(0, vipMark).replace(/\s*\|\s*$/, '').trim();
        update(ref(database, 'royal_data/invoices/' + current.id), {
            type: 'active',
            paymentType: null,
            subscriptionId: null,
            notes: current.notes || '',
            customer: current.customer || null
        });

        window.logAction('استرجاع تسليم', 'أُرجع الطلب رقم ' + (current.dailyNumber || current.id) + ' إلى المستودع بعد تسليم بالخطأ', 0, current);

        window.recalculateDailySales();
        saveDataToCloud();
        updateUI();

        if (document.getElementById('modal-invoices').style.display === 'flex') window.openPreviousInvoices();
        if (document.getElementById('modal-active-orders').style.display === 'flex') window.renderActiveOrders();
        window.showAlert('تم استرجاع التسليم وإرجاع الطلب إلى المستودع بنجاح.', 'success');
    }, 'تأكيد استرجاع التسليم', 'نعم، استرجع التسليم');
};

window.viewInvoice = (id) => {
    const invoice = localData.invoices.find(i => i.id === id);
    if(!invoice) return;
    
    document.getElementById('view-inv-id').innerText = invoice.id;
    document.getElementById('view-inv-date').innerText = invoice.date + ' ' + invoice.time;
    let typeDisplay = '';
    if (invoice.type === 'active') typeDisplay = 'طلب قيد العمل';
    else if (invoice.paymentType === 'cash' || invoice.type === 'cash') typeDisplay = 'نقدي (كاش)';
    else if (invoice.paymentType === 'electronic' || invoice.type === 'electronic') typeDisplay = 'إلكتروني';
    else if (invoice.paymentType === 'credit' || invoice.type === 'credit') typeDisplay = 'آجل (ذمة)';
    else typeDisplay = 'مستلم';
    
    document.getElementById('view-inv-type').innerText = typeDisplay;
    
    if (invoice.customer?.name) {
        document.getElementById('view-inv-customer-row').style.display = 'block';
        document.getElementById('view-inv-customer').innerText = invoice.customer.name;
    } else {
        document.getElementById('view-inv-customer-row').style.display = 'none';
    }

    const phoneRow = document.getElementById('view-inv-phone-row');
    if (invoice.customer?.phone) {
        phoneRow.style.display = 'block';
        document.getElementById('view-inv-phone').innerText = invoice.customer.phone;
    } else phoneRow.style.display = 'none';

    const pickupRow = document.getElementById('view-inv-pickup-row');
    if (invoice.customer?.pickupDate) {
        pickupRow.style.display = 'block';
        document.getElementById('view-inv-pickup').innerText = invoice.customer.pickupDate + (invoice.customer.pickupTime ? ' ' + invoice.customer.pickupTime : '');
    } else pickupRow.style.display = 'none';

    const ageRow = document.getElementById('view-inv-age-row');
    const ageEl = document.getElementById('view-inv-age');
    if (invoice.type === 'active') {
        const ts = num(invoice.timestamp) || Date.parse(invoice.date) || Date.now();
        ageEl.dataset.ageTs = String(ts);
        ageEl.innerText = formatAge(ts);
        ageRow.style.display = 'block';
        startAgeTicker();
    } else {
        ageRow.style.display = 'none';
        delete ageEl.dataset.ageTs;
    }

    const tbody = document.getElementById('view-inv-items');
    const rows = asList(invoice.items).map(item => `
        <tr>
            <td>${window.escapeHTML(item.name)}</td>
            <td>${window.escapeHTML(item.serviceName)}</td>
            <td>${num(item.qty)}</td>
            <td>${money(num(item.price) * num(item.qty))}</td>
        </tr>
    `);
    renderRows(tbody, rows);
    document.getElementById('view-inv-total').innerText = money(invoice.total);
    document.getElementById('btn-print-from-view').onclick = () => window.printInvoice(invoice);

    document.getElementById('modal-invoices').style.display = 'none';
    document.getElementById('modal-view-invoice').style.display = 'flex';
};

// ==========================================
// --- نظام مستودع الاستلام الجديد (Active Orders) ---
// ==========================================

window.openActiveOrders = () => {
    // الإظهار قبل الرسم بنفس المهمة: العرض الافتراضي يحتاج قياس حاوي التمرير
    // وارتفاع الصف، والقياس مستحيل والنافذة مخفية. ماكو وميض لأن المتصفح
    // يرسم بعد انتهاء المهمة الواحدة.
    document.getElementById('modal-active-orders').style.display = 'flex';
    startAgeTicker();
    window.renderActiveOrders();
};

// === العرض الافتراضي (virtual scrolling) للقوائم الطويلة ===
// القياس الحي: 83 صف بارتفاع موحّد 52.8px، والظاهر منها 13 صف فقط. رسم الكل
// يكلّف DOM + أنماط + تخطيط + ظل/ضبابية لكل صف بالثيم الزجاجي. هنا نرسم النافذة
// الظاهرة + هامش، ونعوّض الباقي بصفّين فاصلين بارتفاع محسوب، فيبقى شكل الصف
// ومقاسه وسلوك نقره حرفياً كما هو. النقر أصلاً مفوَّض على tbody فلا يتأثر.
const vlists = new Map();
const VLIST_OVERSCAN = 6;
const VLIST_MIN = 40;
let warehouseCache = null;
let lastActiveSig = null;
function getWarehouseModel() {
    const invoices = localData.invoices || [];
    const logs = localData.logs || [];
    const today = getRealTime().date;
    if (warehouseCache && warehouseCache.invoices === invoices
        && warehouseCache.logs === logs && warehouseCache.logCount === logs.length
        && warehouseCache.today === today) return warehouseCache;
    // تاريخ الفاتورة هو الاستلام؛ أحدث حركة تحدد يوم التسليم الفعلي.
    const deliveries = new Map();
    for (const log of logs) {
        if (log.type !== 'تسليم جزئي' && log.type !== 'استرجاع تسليم'
            && !String(log.type || '').startsWith('تسليم طلب')) continue;
        const id = log.snapshot?.id;
        if (!id) continue;
        const previous = deliveries.get(id);
        if (!previous || num(log.timestamp) >= num(previous.timestamp)) deliveries.set(id, log);
    }
    const active = [];
    let received = 0, current = 0, delivered = 0;
    for (const inv of invoices) {
        if (inv.type !== 'active' && inv.type !== 'archived') continue;
        const pieces = (inv.items || []).reduce((sum, item) => sum + Math.max(0, num(item.qty)), 0);
        if (inv.date === today) received += pieces;
        if (inv.type === 'active') {
            current += pieces;
            active.push(inv);
        } else {
            const event = deliveries.get(inv.id);
            if (event && event.date === today && event.type !== 'استرجاع تسليم') delivered += pieces;
        }
    }
    active.sort((a, b) => num(a.timestamp) - num(b.timestamp) || String(a.id).localeCompare(String(b.id)));
    const serials = new Map(active.map((inv, index) => [inv.id, index + 1]));
    // الأحدث فوق، والأقدم (رقم 1) تحت — الترقيم يبقى ثابتاً مهما كان الفلتر.
    active.reverse();
    warehouseCache = { invoices, logs, logCount: logs.length, today, active, serials, received, current, delivered };
    return warehouseCache;
}

function formatAge(ts) {
    const minutes = Math.max(0, Math.floor((Date.now() - num(ts)) / 60000));
    if (minutes < 1) return 'أقل من دقيقة';
    if (minutes < 60) return minutes + ' دقيقة';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + ' س و' + (minutes % 60) + ' د';
    return Math.floor(hours / 24) + ' يوم و' + (hours % 24) + ' س';
}

let ageTicker = 0;
function startAgeTicker() {
    if (ageTicker) return;
    // تحديث نص المدة فقط (بلا إعادة رسم الجدول) حتى يبقى التمرير سلساً.
    ageTicker = setInterval(() => {
        if (document.getElementById('modal-active-orders')?.style.display === 'flex') {
            document.querySelectorAll('#active-orders-body [data-age-ts]').forEach(el => {
                el.textContent = formatAge(Number(el.dataset.ageTs));
            });
        }
        const age = document.getElementById('view-inv-age');
        if (age && age.dataset.ageTs && document.getElementById('modal-view-invoice')?.style.display === 'flex') {
            age.textContent = formatAge(Number(age.dataset.ageTs));
        }
    }, 30000);
}

function findScrollParent(tbody) {
    const candidates = [];
    let el = tbody.parentElement;
    while (el && el !== document.body) {
        const oy = getComputedStyle(el).overflowY;
        // display:contents (الموبايل) يعطي clientHeight = 0 فنتجاوزه بأمان.
        if ((oy === 'auto' || oy === 'scroll') && el.clientHeight > 0) candidates.push(el);
        el = el.parentElement;
    }
    if (candidates.length === 0) return null;
    // الحاوي الذي يمرّر فعلاً هو الأدق (الأقرب للجدول).
    const scrolling = candidates.filter(c => c.scrollHeight > c.clientHeight + 2);
    if (scrolling.length > 0) return scrolling[0];
    // أول فتح (الجدول فارغ) أو بعد بحث قصير: ماكو حاوي يمرّر بعد. نأخذ الأبعد
    // لأن الحاويات الداخلية ذات الارتفاع التلقائي تكبر مع المحتوى وما تمرّر أبداً،
    // بينما جسم النافذة هو المقيّد الارتفاع فعلاً.
    return candidates[candidates.length - 1];
}

const vspacer = (h, cols) => `<tr class="vscroll-spacer" aria-hidden="true"><td colspan="${cols}" style="height:${h}px;"></td></tr>`;

function paintVirtual(st) {
    const { tbody, list, rowHTML, colCount, scroller } = st;
    const rowH = st.rowH;
    if (!(rowH > 0)) return;
    const windowSize = Math.ceil(scroller.clientHeight / rowH) + VLIST_OVERSCAN * 2;
    const first = Math.max(0, Math.min(list.length - windowSize,
        Math.floor((scroller.scrollTop - st.tableTop) / rowH) - VLIST_OVERSCAN));
    const last = Math.min(list.length, first + windowSize);
    if (first === st.start && last === st.end) return;
    st.start = first; st.end = last;
    const parts = [];
    if (first > 0) parts.push(vspacer(first * rowH, colCount));
    for (let i = first; i < last; i++) parts.push(rowHTML(list[i]));
    if (last < list.length) parts.push(vspacer((list.length - last) * rowH, colCount));
    tbody.innerHTML = parts.join('');
}

// رجوع آمن للرسم الكامل: يُستخدم إذا القائمة قصيرة، أو الحاوي ما تمرّر،
// أو ارتفاع الصفوف غير موحّد (لفّ اسم طويل) — فالافتراضية ما تنطبق بأمان.
function renderAllRows(st) {
    const { tbody, list, rowHTML } = st;
    if (st.onScroll && st.scroller) st.scroller.removeEventListener('scroll', st.onScroll);
    vlists.delete(tbody);
    tbody.innerHTML = list.map(rowHTML).join('');
}

function renderVirtualRows(tbody, list, rowHTML, colCount) {
    const prev = vlists.get(tbody);
    if (prev?.raf) cancelAnimationFrame(prev.raf);
    if (prev && prev.onScroll && prev.scroller) prev.scroller.removeEventListener('scroll', prev.onScroll);
    vlists.delete(tbody);

    if (list.length < VLIST_MIN) { tbody.innerHTML = list.map(rowHTML).join(''); return; }
    const scroller = findScrollParent(tbody);
    if (!scroller) { tbody.innerHTML = list.map(rowHTML).join(''); return; }

    const st = { tbody, list, rowHTML, colCount, scroller, rowH: 53, tableTop: 0, start: -1, end: -1, onScroll: null, raf: 0 };
    vlists.set(tbody, st);
    st.tableTop = tbody.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    paintVirtual(st);

    // نقيس الارتفاع الحقيقي من الصفوف المرسومة، ونتحقق أنها موحّدة.
    const real = Array.from(tbody.querySelectorAll('tr:not(.vscroll-spacer)'));
    if (real.length === 0) { renderAllRows(st); return; }
    const hs = real.map(r => r.getBoundingClientRect().height);
    const hMin = Math.min(...hs), hMax = Math.max(...hs);
    if (hMax - hMin > 1 || !(hMin > 0)) { renderAllRows(st); return; }
    if (Math.abs(hMin - st.rowH) > 0.5) {
        st.rowH = hMin; st.start = -1; st.end = -1;
        st.tableTop = tbody.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        paintVirtual(st);
    }

    st.onScroll = () => {
        if (st.raf) return;
        st.raf = requestAnimationFrame(() => { st.raf = 0; paintVirtual(st); });
    };
    scroller.addEventListener('scroll', st.onScroll, { passive: true });
}

window.renderActiveOrders = () => {
    const tbody = document.getElementById('active-orders-body');
    if(!tbody) return;
    const modal = document.getElementById('modal-active-orders');
    const scroller = modal?.querySelector('.noir-modal-body') || modal?.querySelector('.modal-content');
    const previousScrollTop = modal?.style.display === 'flex' && scroller ? scroller.scrollTop : 0;

    let filterText = document.getElementById('active-search-text')?.value.toLowerCase().trim() || '';

    const model = getWarehouseModel();
    const activeOrders = model.active;
    for (const [id, value] of [['warehouse-received-today', model.received],
        ['warehouse-current-pieces', model.current], ['warehouse-delivered-today', model.delivered]]) {
        const cell = document.getElementById(id);
        if (cell) cell.textContent = value.toLocaleString();
    }

    // دالة مساعدة لتمييز النص باللون الذهبي
    const highlight = (text) => {
        const value = window.escapeHTML(asText(text));
        if (!filterText) return value;
        const safeFilter = window.escapeHTML(filterText).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(`(${safeFilter})`, 'gi');
        return value.replace(regex, '<span style="background-color: rgba(212, 175, 55, 0.4); color: var(--gold); border-radius: 3px; padding: 0 2px;">$1</span>');
    };

    const visible = [];
    activeOrders.forEach(inv => {
        let custName = asText(inv.customer ? inv.customer.name : 'بدون اسم');
        let custPhone = asText(inv.customer ? (inv.customer.phone || '-') : '-');
        let dailyStr = asText(inv.dailyNumber);

        // إذا كان هناك فلتر ولم يطابق أي حقل، نتجاوزه
        if (filterText && !custName.toLowerCase().includes(filterText) && !custPhone.includes(filterText) && !dailyStr.includes(filterText)) return;
        visible.push(inv);
    });

    // إذا ما تغيّر شي معروض (نبضة سحابة بلا تعديل)، لا نلمس الـDOM أبداً:
    // إعادة الرسم أثناء التمرير هي سبب التشنّج المفاجئ بالقائمة.
    const sig = filterText + '|' + visible.map(inv => [inv.id, inv.dailyNumber, inv.total, inv.date,
        inv.timestamp, inv.customer?.name, inv.customer?.phone, inv.customer?.paid,
        inv.customer?.remaining, inv.customer?.pickupDate, inv.customer?.pickupTime].join(',')).join(';');
    if (sig === lastActiveSig && tbody.innerHTML) return;
    lastActiveSig = sig;

    const rowHTML = (inv) => {
        let custName = asText(inv.customer ? inv.customer.name : 'بدون اسم');
        let dailyStr = asText(inv.dailyNumber);
        let pickupInfo = (inv.customer && inv.customer.pickupDate) ? `${inv.customer.pickupDate} ${inv.customer.pickupTime || ''}` : 'غير محدد';
        let remaining = (inv.customer) ? inv.customer.remaining : inv.total;
        let deposit = (inv.customer) ? inv.customer.paid : 0;
        const safeInvoiceId = window.escapeHTML(inv.id);
        const ageTs = num(inv.timestamp) || Date.parse(inv.date) || Date.now();

        return `
            <tr data-order-id="${safeInvoiceId}" title="اضغط لفتح التسليم واختيار الدفع">
                <td class="warehouse-serial">${model.serials.get(inv.id)}</td>
                <td style="font-weight: 900; font-size: 18px; color: var(--gold);">${highlight(dailyStr) || '-'}</td>
                <td class="warehouse-name" style="font-weight: bold;" title="${window.escapeHTML(custName)}">${highlight(custName)}</td>
                <td class="warehouse-age"><div class="warehouse-age-date">${window.escapeHTML(inv.date || '-')}</div><div class="warehouse-age-live" data-age-ts="${ageTs}">${formatAge(ageTs)}</div></td>
                <td>${window.escapeHTML(pickupInfo)}</td>
                <td style="font-weight:bold;">${money(inv.total)}</td>
                <td style="color:var(--green-success);">${money(deposit)}</td>
                <td style="color:var(--red-danger); font-weight:900;">${money(remaining)}</td>
                <td class="warehouse-actions">
                    <i class="fa-solid fa-eye action-icon" style="color: var(--gold); font-size: 16px; margin: 0 5px;" onclick="window.viewInvoice(${window.escapeJS(inv.id)})" title="عرض التفاصيل بسرعة"></i>
                    <i class="fa-solid fa-pen action-icon" style="color: #4a90e2; font-size: 16px; margin: 0 5px;" onclick="window.editInvoice(${window.escapeJS(inv.id)})" title="تعديل القطع"></i>
                    <i class="fa-solid fa-trash action-icon" style="color: var(--red-danger); font-size: 16px; margin: 0 5px;" onclick="window.deleteInvoice(${window.escapeJS(inv.id)})" title="حذف وإلغاء الطلب"></i>
                </td>
            </tr>
        `;
    };

    renderVirtualRows(tbody, visible, rowHTML, 9);
    if (previousScrollTop > 0 && scroller) scroller.scrollTop = previousScrollTop;
};

// متغير عالمي لحفظ ID الطلب قيد الاستلام
let pendingPickupId = null;

// يجد اشتراكاً نشطاً (رصيد > 0) مطابقاً لزبون الطلب — بالهاتف أولاً ثم الاسم
window.findActiveSubForInvoice = (inv) => {
    const cust = (inv && inv.customer) ? inv.customer : {};
    const name = String(cust.name || '').trim();
    const phone = String(cust.phone || '').trim();
    let best = null;
    (localData.subscriptions || []).forEach(sub => {
        const remaining = Math.max(0, num(sub.totalValue) - num(sub.consumedAmount));
        if (remaining <= 0) return;
        const sPhone = String(sub.customerPhone || '').trim();
        const sName = String(sub.customerName || '').trim();
        const matched = (phone && sPhone && phone === sPhone) || (name && sName && name === sName);
        if (matched && (!best || remaining > best.remaining)) best = { sub, remaining };
    });
    return best;
};

// يرتّب طرق الدفع في نافذة التسليم: للزبون المشترك تجعل خيار الباقة أولاً ومميزاً مع رسالة تعريفية
window.applyPickupVIPLayout = (inv) => {
    const vip = window.findActiveSubForInvoice(inv);
    const banner = document.getElementById('pickup-vip-info');
    const subBtn = document.getElementById('pickup-btn-sub');
    const ids = ['pickup-btn-sub', 'pickup-btn-cash', 'pickup-btn-electronic', 'pickup-btn-credit', 'pickup-btn-partial', 'pickup-btn-cancel'];
    if (vip) {
        if (banner) {
            const nm = window.escapeHTML(vip.sub.customerName || (inv.customer && inv.customer.name) || 'الزبون');
            const pk = window.escapeHTML(vip.sub.packageName || 'VIP');
            banner.innerHTML = `<i class="fa-solid fa-gem" style="color:var(--gold);"></i> ${nm} مشترك في باقة <b style="color:var(--gold);">${pk}</b> — تبقى له <b style="color:var(--gold);">${vip.remaining.toLocaleString()}</b> د.ع.<br>الخيار الأول الموصى به: الدفع عبر الباقة.`;
            banner.style.display = 'block';
        }
        if (subBtn) subBtn.classList.add('pickup-vip-highlight');
        const order = { 'pickup-btn-sub': 0, 'pickup-btn-cash': 1, 'pickup-btn-electronic': 2, 'pickup-btn-credit': 3, 'pickup-btn-partial': 4, 'pickup-btn-cancel': 9 };
        ids.forEach(id => { const el = document.getElementById(id); if (el) el.style.order = String(order[id]); });
    } else {
        if (banner) banner.style.display = 'none';
        if (subBtn) subBtn.classList.remove('pickup-vip-highlight');
        ids.forEach(id => { const el = document.getElementById(id); if (el) el.style.order = ''; });
    }
    return vip;
};

// ---------------- التسليم الجزئي: تقسيم الطلب إلى دفعة أولى (تُسلَّم) ودفعة ثانية (تبقى) ----------------
let partialState = { invoiceId: null, depositChoice: 'first', subId: null };

window.openPartialDelivery = () => {
    const inv = localData.invoices.find(i => i.id === pendingPickupId);
    if (!inv || inv.type !== 'active') return window.showAlert('لم أعد العثور على طلب نشط لتقسيمه.', 'error');
    const items = inv.items || [];
    if (!items.length) return window.showAlert('لا توجد قطع في هذا الطلب.', 'warning');

    partialState.invoiceId = inv.id;
    const vip = window.findActiveSubForInvoice(inv);
    partialState.subId = vip ? vip.sub.id : null;

    const tbody = document.getElementById('partial-items-body');
    tbody.innerHTML = items.map((it, idx) => {
        const qty = num(it.qty);
        const nm = window.escapeHTML(it.name || '-');
        const svc = window.escapeHTML(it.serviceName || it.service || '');
        return `<tr data-idx="${idx}">
            <td style="text-align:right;"><b>${nm}</b>${svc ? `<div style="font-size:12px;color:var(--text-gray);">${svc}</div>` : ''}</td>
            <td>${money(it.price)}</td>
            <td style="font-weight:bold;">${qty}</td>
            <td><input type="number" class="partial-qty" data-idx="${idx}" min="0" max="${qty}" value="0" step="1" inputmode="numeric" style="width:74px; text-align:center; padding:6px; font-weight:bold;" oninput="window.recalcPartial()"></td>
        </tr>`;
    }).join('');

    const origPaid = Math.max(0, num(inv.customer ? inv.customer.paid : 0));
    const depBox = document.getElementById('partial-deposit-box');
    if (origPaid > 0) { document.getElementById('partial-deposit-amount').innerText = origPaid.toLocaleString(); depBox.style.display = 'block'; }
    else { depBox.style.display = 'none'; }
    window.setPartialDeposit('first', true);

    const subBtn = document.getElementById('partial-pay-sub');
    if (subBtn) subBtn.style.display = vip ? 'block' : 'none';

    window.recalcPartial();
    document.getElementById('modal-pickup-payment').style.display = 'none';
    document.getElementById('modal-partial-delivery').style.display = 'flex';
};

window.setPartialDeposit = (choice, silent) => {
    partialState.depositChoice = (choice === 'second') ? 'second' : 'first';
    const f = document.getElementById('partial-dep-first');
    const s = document.getElementById('partial-dep-second');
    if (f) { const on = partialState.depositChoice === 'first'; f.style.background = on ? 'var(--gold)' : 'rgba(255,255,255,.1)'; f.style.color = on ? '#000' : 'var(--text-white)'; }
    if (s) { const on = partialState.depositChoice === 'second'; s.style.background = on ? 'var(--gold)' : 'rgba(255,255,255,.1)'; s.style.color = on ? '#000' : 'var(--text-white)'; }
    if (!silent) window.recalcPartial();
};

window.recalcPartial = () => {
    const inv = localData.invoices.find(i => i.id === partialState.invoiceId);
    if (!inv) return;
    const items = inv.items || [];
    const total = Math.max(0, num(inv.total));
    let grossAll = 0, grossDelivered = 0, totalQty = 0, deliveredQty = 0;
    items.forEach((it, idx) => {
        const q = num(it.qty), p = num(it.price);
        const inp = document.querySelector(`.partial-qty[data-idx="${idx}"]`);
        let dq = inp ? Math.min(Math.max(0, num(inp.value)), q) : 0;
        if (inp && String(dq) !== String(num(inp.value))) inp.value = String(dq);
        grossAll += p * q; grossDelivered += p * dq; totalQty += q; deliveredQty += dq;
    });
    const partTotal = grossAll > 0 ? Math.round(grossDelivered * (total / grossAll)) : 0;
    const remTotal = Math.max(0, total - partTotal);
    const origPaid = Math.max(0, num(inv.customer ? inv.customer.paid : 0));
    const depToFirst = partialState.depositChoice === 'first' ? Math.min(origPaid, partTotal) : 0;
    const firstDueNow = Math.max(0, partTotal - depToFirst);

    document.getElementById('partial-first-total').innerText = partTotal.toLocaleString();
    document.getElementById('partial-second-total').innerText = remTotal.toLocaleString();
    const due = document.getElementById('partial-due-now');
    if (due) due.innerText = depToFirst > 0
        ? `يُستوفى الآن للدفعة الأولى: ${firstDueNow.toLocaleString()} د.ع (بعد احتساب العربون ${depToFirst.toLocaleString()})`
        : `يُستوفى الآن للدفعة الأولى: ${firstDueNow.toLocaleString()} د.ع`;

    const invalid = deliveredQty <= 0 || deliveredQty >= totalQty;
    document.querySelectorAll('#modal-partial-delivery .modal-actions .btn').forEach(b => {
        if (b.classList.contains('btn-cancel')) return;
        b.disabled = invalid; b.style.opacity = invalid ? '.45' : '1';
    });
};

window.closePartialDelivery = () => {
    document.getElementById('modal-partial-delivery').style.display = 'none';
    partialState.invoiceId = null;
    window.openActiveOrders();
};

window.confirmPartialDelivery = (paymentType) => {
    const inv = localData.invoices.find(i => i.id === partialState.invoiceId);
    if (!inv || inv.type !== 'active') return window.showAlert('لم أعد العثور على طلب نشط لتقسيمه.', 'error');
    const items = inv.items || [];

    const delivered = [], remaining = [];
    let totalQty = 0, deliveredQty = 0, grossAll = 0, grossDelivered = 0;
    items.forEach((it, idx) => {
        const q = num(it.qty), p = num(it.price);
        const inp = document.querySelector(`.partial-qty[data-idx="${idx}"]`);
        const dq = inp ? Math.min(Math.max(0, num(inp.value)), q) : 0;
        totalQty += q; deliveredQty += dq; grossAll += p * q; grossDelivered += p * dq;
        if (dq > 0) delivered.push(Object.assign({}, it, { qty: dq }));
        if (q - dq > 0) remaining.push(Object.assign({}, it, { qty: q - dq }));
    });
    if (deliveredQty <= 0) return window.showAlert('اختر قطعة واحدة على الأقل للتسليم الآن.', 'warning');
    if (deliveredQty >= totalQty) return window.showAlert('اخترت كل القطع — استخدم التسليم الكامل بدلاً من الجزئي.', 'warning');

    const total = Math.max(0, num(inv.total));
    const partTotal = grossAll > 0 ? Math.round(grossDelivered * (total / grossAll)) : 0;
    const remTotal = Math.max(0, total - partTotal);
    const origPaid = Math.max(0, num(inv.customer ? inv.customer.paid : 0));
    const depToFirst = partialState.depositChoice === 'first' ? Math.min(origPaid, partTotal) : 0;
    const depToSecond = Math.max(0, origPaid - depToFirst);
    const firstDueNow = Math.max(0, partTotal - depToFirst);
    const secondRemaining = Math.max(0, remTotal - depToSecond);

    const cust = inv.customer || {};
    const realT = getRealTime();
    const firstId = generateInvoiceID();
    const first = {
        id: firstId, dailyNumber: inv.dailyNumber,
        date: inv.date, time: inv.time, timestamp: inv.timestamp,
        type: 'active', items: delivered,
        total: partTotal, subTotal: Math.max(0, grossDelivered), discount: Math.max(0, grossDelivered - partTotal),
        notes: (inv.notes ? inv.notes + ' | ' : '') + 'دفعة أولى (تسليم جزئي)',
        customer: {
            name: cust.name || '', phone: cust.phone || '',
            pickupDate: cust.pickupDate || '', pickupTime: cust.pickupTime || '',
            paid: depToFirst, remaining: firstDueNow, remainingPaid: 0, subDeducted: 0
        }
    };

    let newPayment = null, newDebt = null, subUpdate = null;
    if (paymentType === 'cash' || paymentType === 'electronic') {
        first.type = 'archived'; first.paymentType = paymentType;
        first.customer.remainingPaid = firstDueNow; first.customer.remaining = 0;
        if (firstDueNow > 0) {
            const paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
            const typeStr = paymentType === 'cash' ? 'دفع كاش (متبقي طلب)' : 'دفع إلكتروني (متبقي طلب)';
            newPayment = { id: paymentId, timestamp: realT.timestamp, date: realT.date, time: realT.time, invoiceId: firstId, type: typeStr, amount: firstDueNow, details: `دفعة أولى (تسليم جزئي) للطلب ${inv.dailyNumber || inv.id}` };
        }
    } else if (paymentType === 'credit') {
        first.type = 'archived'; first.paymentType = 'credit';
        first.customer.remainingPaid = 0; first.customer.remaining = firstDueNow;
        const debtId = 'DEBT-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
        newDebt = { id: debtId, timestamp: realT.timestamp, time: realT.time, date: realT.date, name: cust.name || '', phone: cust.phone || '', invoiceId: firstId, total: partTotal, paid: depToFirst, remaining: firstDueNow };
    } else if (paymentType === 'subscription') {
        const sub = (localData.subscriptions || []).find(s => s.id === partialState.subId);
        if (!sub) return window.showAlert('لم أعد العثور على الباقة، أعد فتح نافذة التسليم الجزئي.', 'error');
        const subBalance = Math.max(0, num(sub.totalValue) - num(sub.consumedAmount));
        const deduct = Math.min(firstDueNow, subBalance);
        const cashPart = Math.max(0, firstDueNow - deduct);
        sub.consumedAmount = num(sub.consumedAmount) + deduct;
        if (!Array.isArray(sub.invoices)) sub.invoices = [];
        sub.invoices.push({ id: firstId, date: first.date, deducted: deduct, cash: cashPart });
        subUpdate = sub;
        first.type = 'archived'; first.subscriptionId = sub.id;
        first.paymentType = cashPart > 0 ? 'mixed' : 'subscription';
        first.customer.subDeducted = deduct; first.customer.remainingPaid = cashPart; first.customer.remaining = 0;
        first.notes += ` | 💳 خُصم ${deduct.toLocaleString()} د.ع من الباقة` + (cashPart > 0 ? ` ودُفع ${cashPart.toLocaleString()} د.ع كاش` : '');
        if (cashPart > 0) {
            const paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
            newPayment = { id: paymentId, timestamp: realT.timestamp, date: realT.date, time: realT.time, invoiceId: firstId, type: 'دفع مختلط (VIP + كاش)', amount: cashPart, details: `دفعة أولى (تسليم جزئي) للطلب ${inv.dailyNumber || inv.id} — فرق كاش` };
        }
    } else {
        return window.showAlert('طريقة دفع غير معروفة للتسليم الجزئي.', 'error');
    }

    // الطلب الأصلي يصبح الدفعة الثانية (القطع المتبقية) — يبقى نشطاً في المستودع بنفس الاسم ورقم الطلب
    inv.items = remaining;
    inv.total = remTotal;
    inv.subTotal = Math.max(0, grossAll - grossDelivered);
    inv.discount = Math.max(0, (grossAll - grossDelivered) - remTotal);
    inv.type = 'active';
    inv.customer = inv.customer || {};
    inv.customer.paid = depToSecond;
    inv.customer.remaining = secondRemaining;
    inv.customer.remainingPaid = 0;
    inv.notes = (inv.notes ? inv.notes + ' | ' : '') + 'دفعة ثانية (القطع المتبقية — تسليم جزئي)';

    if (!localData.invoices) localData.invoices = [];
    localData.invoices.push(first);
    set(ref(database, 'royal_data/invoices/' + firstId), first);
    update(ref(database, 'royal_data/invoices/' + inv.id), { items: inv.items, total: inv.total, subTotal: inv.subTotal, discount: inv.discount, type: inv.type, customer: inv.customer, notes: inv.notes });
    if (newPayment) { if (!localData.payments) localData.payments = []; localData.payments.push(newPayment); set(ref(database, 'royal_data/payments/' + newPayment.id), newPayment); }
    if (newDebt) { if (!localData.debts) localData.debts = []; localData.debts.push(newDebt); set(ref(database, 'royal_data/debts/' + newDebt.id), newDebt); }
    if (subUpdate) update(ref(database, 'royal_data/subscriptions/' + subUpdate.id), { consumedAmount: subUpdate.consumedAmount, invoices: subUpdate.invoices });

    window.logAction('تسليم جزئي', `طلب ${inv.dailyNumber || inv.id}: دفعة أولى ${partTotal.toLocaleString()} د.ع (${deliveredQty} قطعة) ودفعة ثانية ${remTotal.toLocaleString()} د.ع (${totalQty - deliveredQty} قطعة) — دفع: ${paymentType}`, paymentType === 'credit' ? 0 : firstDueNow, first);

    window.recalculateDailySales(); updateUI();
    if (window.renderCashierSubs) window.renderCashierSubs();
    if (window.renderAdminSubs) window.renderAdminSubs();

    partialState.invoiceId = null;
    pendingPickupId = null;
    document.getElementById('modal-partial-delivery').style.display = 'none';
    document.getElementById('modal-pickup-payment').style.display = 'none';
    window.openActiveOrders();
    window.showAlert('تم التسليم الجزئي: الدفعة الأولى إلى الفواتير السابقة، والدفعة الثانية بقيت في مستودع الاستلام.', 'success');
    if (autoPrintEnabled()) window.printInvoice(first).catch(e => console.error('تعذّر طباعة الدفعة الأولى:', e));
};

window.confirmPickup = (id) => {
    const paymentModal = document.getElementById('modal-pickup-payment');
    if (paymentModal && paymentModal.style.display === 'flex') return;
    const inv = localData.invoices.find(i => i.id === id);
    if(!inv || inv.type !== 'active') return window.showAlert('لم أعد العثور على طلب نشط لاستلامه.', 'error');
    
    pendingPickupId = id;
    const remaining = inv.customer ? inv.customer.remaining : inv.total;
    
    document.getElementById('pickup-amount-display').innerText = money(remaining);
    window.applyPickupVIPLayout(inv);
    window.closeModals(); // نغلق المستودع مؤقتاً
    document.getElementById('modal-pickup-payment').style.display = 'flex';
};

window.handleActiveOrderClick = (event) => {
    const row = event.target.closest('#active-orders-body tr[data-order-id]');
    if (!row || event.target.closest('button, .action-icon, a, input, select, textarea, label')) return;
    window.confirmPickup(row.dataset.orderId);
};
document.addEventListener('click', window.handleActiveOrderClick);

// توجيه الدفع
window.finalizePickup = (paymentType) => {
    if (paymentType === 'credit') {
        window.openPickupCreditModal();
    } else {
        window.executeNormalPickup(paymentType);
    }
};

// تشغيل نافذة الآجل
window.openPickupCreditModal = () => {
    const select = document.getElementById('credit-existing-customer');
    select.innerHTML = '<option value="">-- اختر زبون من القائمة --</option>';
    
    // جلب أسماء الزبائن الفريدة من الديون السابقة
    let uniqueCustomers = [];
    (localData.debts || []).forEach(d => {
        if(!uniqueCustomers.find(c => c.name === d.name)) uniqueCustomers.push({name: d.name, phone: d.phone});
    });
    
    const custOpts = [];
    uniqueCustomers.forEach(c => {
        custOpts.push(`<option value="${window.escapeHTML(c.name)}" data-phone="${window.escapeHTML(c.phone || '')}">${window.escapeHTML(c.name)}</option>`);
    });
    select.innerHTML += custOpts.join('');

    // جلب بيانات الطلب الحالي لملء الحقول تلقائياً
    const inv = localData.invoices.find(i => i.id === pendingPickupId);
    if(inv && inv.customer) {
        document.getElementById('credit-new-name').value = inv.customer.name || '';
        document.getElementById('credit-new-phone').value = inv.customer.phone || '';
    }
    document.getElementById('credit-paid-now').value = '0';
    document.getElementById('modal-pickup-credit').style.display = 'flex';
};

// التعبئة التلقائية عند اختيار زبون
window.selectExistingCustomer = () => {
    const select = document.getElementById('credit-existing-customer');
    if(select.value) {
        document.getElementById('credit-new-name').value = select.value;
        document.getElementById('credit-new-phone').value = select.options[select.selectedIndex].getAttribute('data-phone');
    }
};

// تنفيذ البيع الآجل
window.confirmPickupCredit = () => {
    const name = document.getElementById('credit-new-name').value.trim();
    const phone = document.getElementById('credit-new-phone').value.trim();
    const paidNow = num(document.getElementById('credit-paid-now').value);

    if (!name) return window.showAlert('يرجى إدخال اسم الزبون لتسجيل الذمة', 'warning');
    if (paidNow < 0) return window.showAlert('لا يمكن إدخال مبلغ سالب.', 'error');

    const inv = localData.invoices.find(item => item.id === pendingPickupId);
    if (!inv || inv.type !== 'active') return window.showAlert('لم أعد العثور على طلب نشط لاستلامه.', 'error');

    const originalRemaining = num(inv.customer ? inv.customer.remaining : inv.total);
    if (paidNow > originalRemaining) return window.showAlert('المبلغ المسدد أكبر من المتبقي للطلب!', 'error');

    const finalRemaining = originalRemaining - paidNow;

    // تسجيل دين جديد
    const realT = getRealTime();
    const debtId = 'DEBT-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
    const newDebt = {
        id: debtId, timestamp: realT.timestamp, time: realT.time, date: realT.date,
        name, phone, invoiceId: inv.id,
        total: num(inv.total), paid: num(inv.customer ? inv.customer.paid : 0) + paidNow,
        remaining: finalRemaining
    };
    if (!localData.debts) localData.debts = [];
    localData.debts.push(newDebt);
    set(ref(database, 'royal_data/debts/' + debtId), newDebt);

    // تحديث الفاتورة للأرشفة
    inv.type = 'archived'; inv.paymentType = 'credit';
    if (!inv.customer) inv.customer = {};
    inv.customer.name = name; inv.customer.phone = phone;
    inv.customer.remainingPaid = paidNow;
    inv.customer.remaining = finalRemaining;

    update(ref(database, 'royal_data/invoices/' + inv.id), {
        type: 'archived', paymentType: 'credit', customer: inv.customer
    });

    if (paidNow > 0) {
        const paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
        const newPayment = {
            id: paymentId, timestamp: realT.timestamp, date: realT.date, time: realT.time,
            invoiceId: inv.id, type: 'دفع كاش (متبقي طلب)', amount: paidNow,
            details: `استلام متبقي طلب ${inv.dailyNumber || inv.id}`
        };
        if (!localData.payments) localData.payments = [];
        localData.payments.push(newPayment);
        set(ref(database, 'royal_data/payments/' + paymentId), newPayment);
    }

    window.logAction('تسليم طلب (ذمة)', `للزبون ${name} - سدد: ${paidNow} ومتبقي: ${finalRemaining}`, paidNow, inv);

    window.recalculateDailySales(); updateUI();
    pendingPickupId = null;
    document.getElementById('modal-pickup-credit').style.display = 'none';
    document.getElementById('modal-pickup-payment').style.display = 'none';
    window.openActiveOrders();
    window.showAlert('تم تسجيل الذمة وتسليم الطلب بنجاح!', 'success');
};

// التدخل الجراحي: التنفيذ الطبيعي للكاش والإلكتروني مع تسجيل الدفعة المستقلة
window.executeNormalPickup = (paymentType) => {
    const inv = localData.invoices.find(item => item.id === pendingPickupId);
    if (!inv || inv.type !== 'active') return window.showAlert('لم أعد العثور على طلب نشط لاستلامه.', 'error');
    const remainingToPay = num(inv.customer ? inv.customer.remaining : inv.total);

    inv.type = 'archived'; inv.paymentType = paymentType;
    if (inv.customer) {
        inv.customer.remainingPaid = remainingToPay;
        inv.customer.remaining = 0;
    }

    // إنشاء الدفعة المالية للمبلغ المتبقي لتسجيلها في اليوم الحالي (منع السفر عبر الزمن)
    const realT = getRealTime();
    if (remainingToPay > 0) {
        const paymentTypeStr = paymentType === 'cash' ? 'دفع كاش (متبقي طلب)' : 'دفع إلكتروني (متبقي طلب)';
        const paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
        const newPayment = {
            id: paymentId, timestamp: realT.timestamp, date: realT.date, time: realT.time,
            invoiceId: inv.id, type: paymentTypeStr, amount: remainingToPay,
            details: `استلام متبقي طلب ${inv.dailyNumber || inv.id}`
        };
        if (!localData.payments) localData.payments = [];
        localData.payments.push(newPayment);
        set(ref(database, 'royal_data/payments/' + paymentId), newPayment);
    }

    update(ref(database, 'royal_data/invoices/' + inv.id), { type: 'archived', paymentType, customer: inv.customer });

    window.logAction('تسليم طلب', `الدفع: ${paymentType === 'cash' ? 'كاش' : 'إلكتروني'}`, remainingToPay, inv);
    saveDataToCloud(); // إعادة الحساب ورفع التحديثات
    pendingPickupId = null;
    document.getElementById('modal-pickup-payment').style.display = 'none';
    window.openActiveOrders();
    window.showAlert('تم تسليم الطلب بنجاح!', 'success');
};

// ---------------- الصرفيات ----------------
window.openExpensesModal = () => { document.getElementById('modal-expenses').style.display = 'flex'; };

window.saveExpense = () => {
    const detail = document.getElementById('expense-detail').value.trim();
    const amount = num(document.getElementById('expense-amount').value);
    if(!detail || !Number.isFinite(amount) || amount <= 0) return alert('يرجى إدخال وصف ومبلغ صحيح أكبر من صفر');

    if(!localData.expenses) localData.expenses = [];
    const realT = getRealTime();
    const newExpense = { 
        id: 'EXP-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7),
        timestamp: realT.timestamp,
        date: realT.date, 
        detail: detail, 
        amount: amount 
    };
    localData.expenses.push(newExpense);
    
    window.logAction('إضافة مصروف', detail, amount);
    
    // التدخل الجراحي: حقن مباشر في السحابة
    set(ref(database, 'royal_data/expenses/' + newExpense.id), newExpense);
    window.recalculateDailySales();
    updateUI();

    window.closeModals();
    document.getElementById('expense-detail').value = ''; 
    document.getElementById('expense-amount').value = '';
    window.showAlert('تم خصم المصروف من الصندوق بنجاح!', 'success');
};

// دالة عرض الصرفيات السابقة (مرتبة من الأحدث للأقدم)
window.openPreviousExpenses = () => {
    const tbody = document.getElementById('expenses-list-body');
    const sorted = [...(localData.expenses || [])].sort((a, b) => num(b.timestamp) - num(a.timestamp));
    const rows = sorted.map(exp => {
        const safeDetail = window.escapeHTML(exp.detail);
        return `
            <tr>
                <td>${window.escapeHTML(exp.date)}</td>
                <td>${safeDetail}</td>
                <td style="color:var(--red-danger); font-weight:bold;">${money(exp.amount)}</td>
                <td>
                    <i class="fa-solid fa-pen action-icon" style="color: #4a90e2;" onclick="window.openEditExpense(${window.escapeJS(exp.id)})" title="تعديل"></i>
                    <i class="fa-solid fa-trash action-icon" style="color: var(--red-danger);" onclick="window.deleteExpense(${window.escapeJS(exp.id)})" title="حذف"></i>
                </td>
            </tr>
        `;
    });

    renderRows(tbody, rows);
    document.getElementById('modal-expenses').style.display = 'none';
    document.getElementById('modal-edit-expense').style.display = 'none';
    document.getElementById('modal-previous-expenses').style.display = 'flex';
};

// متغير للاحتفاظ بهوية المصروف قيد التعديل
let editingExpenseId = null;

window.openEditExpense = (id) => {
    const exp = localData.expenses.find(item => item.id === id);
    if (!exp) return;
    editingExpenseId = id;
    document.getElementById('edit-expense-detail').value = exp.detail;
    document.getElementById('edit-expense-amount').value = exp.amount;

    document.getElementById('modal-previous-expenses').style.display = 'none';
    document.getElementById('modal-edit-expense').style.display = 'flex';
};

window.saveEditedExpense = () => {
    const newDetail = document.getElementById('edit-expense-detail').value.trim();
    const newAmount = num(document.getElementById('edit-expense-amount').value);
    if (!newDetail || newAmount <= 0) return alert('يرجى ملء الحقول بمبلغ صحيح أكبر من صفر');

    const index = localData.expenses.findIndex(item => item.id === editingExpenseId);
    if (index === -1) return window.showAlert('لم أعد العثور على المصروف، حدّث الصفحة.', 'error');
    const oldExpenseSnapshot = JSON.parse(JSON.stringify(localData.expenses[index]));

    localData.expenses[index].detail = newDetail;
    localData.expenses[index].amount = newAmount;
    window.logAction('تعديل مصروف', 'تعديل من: ' + oldExpenseSnapshot.detail, newAmount, {
        oldExpense: oldExpenseSnapshot,
        newExpense: { detail: newDetail, amount: newAmount }
    });

    update(ref(database, 'royal_data/expenses/' + editingExpenseId), {
        detail: newDetail,
        amount: newAmount
    });

    window.recalculateDailySales();
    updateUI();
    window.openPreviousExpenses();
};

window.deleteExpense = (id) => {
    const index = localData.expenses.findIndex(item => item.id === id);
    if (index === -1) return;
    const exp = localData.expenses[index];
    window.showConfirm('هل أنت متأكد من حذف هذا المصروف نهائياً؟ سيتم إرجاع مبلغه لصندوق اليوم.', () => {
        const currentIndex = localData.expenses.findIndex(item => item.id === id);
        if (currentIndex === -1) return;
        const currentExpense = localData.expenses[currentIndex];
        window.logAction('حذف مصروف', currentExpense.detail, currentExpense.amount, currentExpense);
        localData.expenses.splice(currentIndex, 1);
        remove(ref(database, 'royal_data/expenses/' + id));

        window.recalculateDailySales();
        updateUI();
        window.openPreviousExpenses();
        window.showAlert('تم حذف المصروف بنجاح!', 'success');
    });
};

// ==========================================
// --- دوال المحفظة وحركة الشركاء (الكاشير) ---
// ==========================================
window.openPartnerTxModal = () => {
    // إغلاق الواجهة الرئيسية وعرض شاشة القفل حصراً
    document.getElementById('tx-main-screen').style.display = 'none';
    document.getElementById('tx-lock-screen').style.display = 'block';
    document.getElementById('partner-tx-pin').value = '';
    
    document.getElementById('modal-partner-tx').style.display = 'flex';
    setTimeout(() => { document.getElementById('partner-tx-pin').focus(); }, 100);
};

window.unlockPartnerTx = async () => {
    const pin = document.getElementById('partner-tx-pin').value;
    if (await verifyAdminPassword(pin)) {
        // الرمز صحيح، نظهر الواجهة المخفية
        document.getElementById('tx-lock-screen').style.display = 'none';
        document.getElementById('tx-main-screen').style.display = 'block';
        
        // تصفير الواجهة للبدء
        document.getElementById('partner-tx-amount').value = '';
        document.getElementById('partner-tx-reason').value = '';
        document.getElementById('partner-tx-account').selectedIndex = 0;
        
        // إلغاء تحديد البطاقات
        document.querySelectorAll('.tx-card').forEach(c => c.classList.remove('selected'));
        let radios = document.getElementsByName('partner_tx_type');
        radios.forEach(r => r.checked = false);
        
        // تصفير حقل الإدخال
        const amtInput = document.getElementById('partner-tx-amount');
        amtInput.style.color = "var(--gold)";
    } else {
        window.showAlert('رمز الدخول غير صحيح! التشفير مفعل.', 'error');
        document.getElementById('partner-tx-pin').value = '';
    }
};

window.selectTxType = (type) => {
    document.querySelectorAll('.tx-card').forEach(c => c.classList.remove('selected'));
    const amtInput = document.getElementById('partner-tx-amount');
    
    if (type === 'إيداع') {
        document.getElementById('lbl-tx-deposit').classList.add('selected');
        amtInput.style.color = "var(--green-success)";
    } else {
        document.getElementById('lbl-tx-withdraw').classList.add('selected');
        amtInput.style.color = "var(--red-danger)";
    }
};

window.savePartnerTx = () => {
    let typeRadio = document.querySelector('input[name="partner_tx_type"]:checked');
    let account = document.getElementById('partner-tx-account').value;
    let amount = num(document.getElementById('partner-tx-amount').value);
    let reason = document.getElementById('partner-tx-reason').value.trim() || 'بدون تفاصيل';

    if (!typeRadio) return window.showAlert('يرجى اختيار نوع العملية (سحب أو إيداع)', 'warning');
    if (!account) return window.showAlert('يرجى اختيار حساب الشريك', 'warning');
    if (!Number.isFinite(amount) || amount <= 0) return window.showAlert('يرجى إدخال مبلغ صحيح', 'warning');

    let type = typeRadio.value;
    const realT = getRealTime();
    let txId = 'PTX-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
    let newTx = {
        id: txId,
        timestamp: realT.timestamp,
        date: realT.date,
        time: realT.time,
        type: type,
        account: account,
        amount: amount,
        reason: reason
    };

    if (!localData.partnerTx) localData.partnerTx = [];
    localData.partnerTx.push(newTx);

    // حفظ في السحابة فوراً (أو في الصندوق الأسود)
    set(ref(database, 'royal_data/partnerTx/' + txId), newTx);

    window.logAction('حركة شركاء', `${type} بقيمة ${amount} لحساب (${account})`, amount, newTx);
    
    if(isAdminActive()) window.updateAdminDashboard();
    window.closeModals();
    window.showAlert(`تم تسجيل ${type} بنجاح لحساب ${account}`, 'success');
};

// ---------------- تحديث الـ UI (مبيعات اليوم) ----------------
let lastSalesTotal = 0;

function isAdminActive() {
    const adminScreen = document.getElementById('admin-screen');
    return !!(adminScreen && adminScreen.classList.contains('active-screen'));
}

function updateUI() {
    let dailyTotal = (localData.dailySalesCash || 0) + (localData.dailySalesElectronic || 0);
    const display = document.getElementById('daily-sales-val');
    const wrapper = document.getElementById('daily-sales-display');

    if (wrapper && dailyTotal !== lastSalesTotal) {
        const fx = dailyTotal > lastSalesTotal ? 'increase' : 'decrease';
        wrapper.classList.add(fx);
        setTimeout(() => wrapper.classList.remove(fx), 500);
    }

    if (display) animateValue(display, lastSalesTotal, dailyTotal, 500);
    lastSalesTotal = dailyTotal;

    if (isAdminActive()) window.updateAdminDashboard();
}

function animateValue(obj, start, end, duration) {
    // إلغاء أي حركة سابقة لمنع التذبذب عند النقر السريع والمتكرر
    if (obj.animFrame) cancelAnimationFrame(obj.animFrame);
    
    let startTimestamp = null;
    const step = (timestamp) => {
        if (!startTimestamp) startTimestamp = timestamp;
        const progress = Math.min((timestamp - startTimestamp) / duration, 1);
        let currentVal = Math.floor(progress * (end - start) + start);
        
        // ذكاء التمييز: إذا كان العنصر "حقل إدخال" نغير الـ value، وإلا نغير الـ innerHTML
        if (obj.tagName === 'INPUT') obj.value = currentVal;
        else obj.innerHTML = currentVal.toLocaleString();
        
        if (progress < 1) { 
            obj.animFrame = window.requestAnimationFrame(step); 
        } else {
            // الوصول للرقم النهائي بدقة
            if (obj.tagName === 'INPUT') obj.value = end;
            else obj.innerHTML = end.toLocaleString();
            delete obj.animFrame;
        }
    };
    obj.animFrame = window.requestAnimationFrame(step);
}

// ---------------- وظائف الآدمن ----------------
window.royalDataRead = () => ({
    invoices: localData.invoices || [],
    payments: localData.payments || [],
    debts: localData.debts || []
});
window.royalTodayKey = () => getRealTime().date;

window.switchAdminTab = (tab, animationType = 'fade-in') => {
    if (!secureAdminToken) { window.exitToMain(); return window.showAlert('محاولة وصول غير مصرح بها!', 'error'); }
    sessionStorage.setItem('admin_tab', tab); 
    
    document.querySelectorAll('.admin-section').forEach(s => {
        s.classList.remove('active', 'slide-from-left', 'slide-from-right', 'fade-in');
    });
    document.querySelectorAll('.admin-nav-btn, .bottom-nav-btn').forEach(b => b.classList.remove('active')); 
    
    const targetSection = document.getElementById(`admin-${tab}`);
    if (targetSection) {
        targetSection.classList.add('active');
        if (animationType !== 'none') targetSection.classList.add(animationType);
        const adminScreen = document.getElementById('admin-screen');
        if (adminScreen) adminScreen.scrollTop = 0;
    }
    
    document.querySelectorAll(`.admin-nav-btn[onclick*="'${tab}'"], .bottom-nav-btn[onclick*="'${tab}'"]`).forEach(btn => {
        btn.classList.add('active');
    });

    // التأجيل لإطار الرسم: التبويب يظهر مرسوماً أولاً ثم يُبنى محتواه الثقيل
    // في الفراغ التالي، بدل أن يُحجز الخيط أثناء انتقال الشاشة.
    // تشغيل وإيقاظ محرك الاستوديو عند دخول الآدمن لتبويب التصميم
    if (tab === 'invoice-designer') {
        if (window.initFabricStudio) window.requestAnimationFrame(() => window.initFabricStudio());
    }

    if (tab === 'dashboard' || tab === 'debts' || tab === 'wallet') {
        if (window.updateAdminDashboard) window.updateAdminDashboard();
    }
    if (tab === 'logs' && window.renderLogs) window.renderLogs();
    if (tab === 'subscriptions' && window.renderAdminSubs) window.renderAdminSubs();
    if (tab === 'customers' && window.RoyalInsight?.sync) window.requestAnimationFrame(() => window.RoyalInsight.sync());

    // تعبئة حقول التخصيصات بالقيم المحفوظة عند فتح تبويبها
    if (tab === 'settings') {
        const savedSettings = localData.settings || {};
        document.getElementById('set-name').value = savedSettings.name || '';
        document.getElementById('set-phone').value = savedSettings.phone || '';
        document.getElementById('set-address').value = savedSettings.address || '';
    }
};

// --- التدخل الجراحي الشامل: محرك تقارير الآدمن والمحفظة المعصوم من الخطأ ---
window.updateAdminDashboard = () => {
    if (!secureAdminToken) { window.exitToMain(); return window.showAlert('تم إحباط محاولة اختراق للوحة البيانات!', 'error'); }
    
    // جلب فلتر الشهر باستخدام الوقت العالمي المحمي
    let monthInput = document.getElementById('admin-month-filter');
    if (!monthInput.value) {
        let now = getRealTime().obj;
        monthInput.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    }
    const selectedMonth = monthInput.value;
    const isAllTime = selectedMonth === 'all';

    let totalSalesCash = 0; let totalSalesElectronic = 0;
    let totalExpenses = 0;
    let dailyReports = {};
    let allDays = {};
    const dayRec = (map, dayStr, ts) => {
        if (!map[dayStr]) map[dayStr] = { sales: 0, expenses: 0, details: [], timestamp: ts };
        return map[dayStr];
    };

    // 1. حساب الفواتير المباشرة والعربون
    (localData.invoices || []).forEach(inv => {
        let invDate = new Date(inv.timestamp);
        let monthStr = `${invDate.getFullYear()}-${String(invDate.getMonth() + 1).padStart(2, '0')}`;
        let dayStr = inv.date;
        const inMonth = isAllTime || monthStr === selectedMonth;

        let amountCash = 0;
        let amountElectronic = 0;
        if (inv.type === 'active' && inv.customer) amountCash = inv.customer.paid;
        else if (inv.type === 'cash') amountCash = inv.total;
        else if (inv.type === 'electronic') amountElectronic = inv.total;
        else if (inv.type === 'archived' && inv.customer) amountCash = inv.customer.paid;

        if (inMonth) {
            totalSalesCash += amountCash;
            totalSalesElectronic += amountElectronic;
        }

        if (amountCash > 0 || amountElectronic > 0) {
            const amount = amountCash + amountElectronic;
            if (inMonth) dayRec(dailyReports, dayStr, invDate.getTime()).sales += amount;
            dayRec(allDays, dayStr, invDate.getTime()).sales += amount;
        }
    });

    // 2. حساب المصروفات
    (localData.expenses || []).forEach(exp => {
        let expDate = new Date(exp.timestamp);
        let monthStr = `${expDate.getFullYear()}-${String(expDate.getMonth() + 1).padStart(2, '0')}`;
        let dayStr = exp.date;
        const inMonth = isAllTime || monthStr === selectedMonth;
        const detail = window.escapeHTML(exp.detail);

        if (inMonth) {
            totalExpenses += exp.amount;
            const rec = dayRec(dailyReports, dayStr, expDate.getTime());
            rec.expenses += exp.amount;
            rec.details.push(detail);
        }
        const allRec = dayRec(allDays, dayStr, expDate.getTime());
        allRec.expenses += exp.amount;
        allRec.details.push(detail);
    });

    // 3. حساب الدفعات المستقلة (مسار payments) - المنقذ للرصيد
    (localData.payments || []).forEach(pay => {
        let payDate = new Date(pay.timestamp);
        let monthStr = `${payDate.getFullYear()}-${String(payDate.getMonth() + 1).padStart(2, '0')}`;
        let dayStr = pay.date;
        const inMonth = isAllTime || monthStr === selectedMonth;
        if (inMonth) dayRec(dailyReports, dayStr, payDate.getTime());
        const allRec = dayRec(allDays, dayStr, payDate.getTime());
        const put = (value) => {
            if (inMonth) dailyReports[dayStr].sales += value;
            allRec.sales += value;
        };
        const note = (text) => {
            if (inMonth) dailyReports[dayStr].details.push(text);
            allRec.details.push(text);
        };

        if (pay.type === 'دفع إلكتروني (متبقي طلب)') {
            if (inMonth) totalSalesElectronic += pay.amount;
            put(pay.amount);
        } else if (pay.type === 'إلغاء اشتراك VIP') {
            if (inMonth) totalSalesCash -= pay.amount;
            put(-pay.amount);
            note(`استرجاع: -${pay.amount}`);
        } else {
            if (inMonth) totalSalesCash += pay.amount;
            put(pay.amount);
            if (String(pay.type || '').includes('VIP')) note(`VIP: +${pay.amount}`);
        }
    });

    window.royalDailyIndex = allDays;
    let netProfit = (totalSalesCash + totalSalesElectronic) - totalExpenses;
    const totalSales = totalSalesCash + totalSalesElectronic;

    // تحديث الأرقام العلوية للآدمن
    document.getElementById('admin-month-sales-cash').innerText = totalSalesCash.toLocaleString() + ' د.ع';
    document.getElementById('admin-month-sales-electronic').innerText = totalSalesElectronic.toLocaleString() + ' د.ع';
    document.getElementById('admin-month-expenses').innerText = totalExpenses.toLocaleString() + ' د.ع';
    const netEl = document.getElementById('admin-net-profit');
    netEl.innerText = netProfit.toLocaleString() + ' د.ع';
    netEl.classList.toggle('is-negative', netProfit < 0);

    let periodLabel = 'كل الفترات';
    if (!isAllTime) {
        const [year, month] = selectedMonth.split('-').map(Number);
        const periodDate = new Date(year, month - 1, 1);
        if (!isNaN(periodDate.getTime())) {
            periodLabel = new Intl.DateTimeFormat('ar-IQ', { month: 'long', year: 'numeric' }).format(periodDate);
        }
    }
    document.getElementById('admin-period-label').textContent = periodLabel;
    document.getElementById('admin-month-sales-total').innerText = totalSales.toLocaleString() + ' د.ع';
    document.getElementById('admin-expense-rate').innerText = (totalSales > 0 ? (totalExpenses / totalSales * 100).toFixed(1) : '0') + '%';
    document.getElementById('admin-net-formula').innerText = `المبيعات ${totalSales.toLocaleString()} − المصروفات ${totalExpenses.toLocaleString()} د.ع`;

    // توليد جدول التقارير اليومية
    const dailyTbody = document.getElementById('admin-daily-reports-body');
    const sortedDays = Object.keys(dailyReports).sort((a, b) => dailyReports[b].timestamp - dailyReports[a].timestamp);
    const dailyRows = sortedDays.map(day => {
        const data = dailyReports[day];
        const dayName = new Intl.DateTimeFormat('ar-IQ', { weekday: 'long' }).format(new Date(data.timestamp));
        const net = data.sales - data.expenses;
        const safeDay = window.escapeHTML(day);
        return `
            <tr class="interactive-row" data-day="${safeDay}" tabindex="0" role="button" aria-label="عرض حركات يوم ${safeDay}">
                <td><span class="day-date">${safeDay}</span><i class="fa-solid fa-chevron-left day-open-icon"></i></td>
                <td style="color:var(--gold);">${dayName}</td>
                <td style="color:var(--green-success); font-weight:bold;">${data.sales.toLocaleString()}</td>
                <td style="color:var(--red-danger); font-weight:bold;">${data.expenses.toLocaleString()}</td>
                <td style="font-size:12px;">${data.details.join('، ') || '-'}</td>
                <td style="font-weight:bold; color:${net >= 0 ? 'var(--green-success)' : 'var(--red-danger)'};">${net.toLocaleString()}</td>
            </tr>
        `;
    });
    dailyTbody.innerHTML = dailyRows.join('') || '<tr class="empty-row"><td colspan="6">لا توجد حركات مالية في هذه الفترة.</td></tr>';
    document.getElementById('admin-days-count').innerText = `${sortedDays.length} يوم`;

    // قسم الديون
    const debtsTbody = document.getElementById('debts-table-body');
    debtsTbody.innerHTML = '';
    let groupedDebts = {};
    (localData.debts || []).forEach(d => {
        if(d.remaining > 0) {
            if(!groupedDebts[d.name]) groupedDebts[d.name] = { phone: d.phone, totalRemaining: 0, invoices: [] };
            groupedDebts[d.name].totalRemaining += d.remaining;
            groupedDebts[d.name].invoices.push(d.invoiceId);
        }
    });

    const debtRows = [];
    for (let customerName in groupedDebts) {
        let data = groupedDebts[customerName];
        let invList = data.invoices.join(' ، '); 
        debtRows.push(`<tr>
            <td style="font-weight:bold; font-size:16px;">${window.escapeHTML(customerName)}</td>
            <td>${window.escapeHTML(data.phone || '-')}</td>
            <td style="font-size:12px; color:var(--text-gray);">${window.escapeHTML(invList)}</td>
            <td style="color:var(--red-danger); font-weight:bold; font-size:18px;">${data.totalRemaining.toLocaleString()}</td>
            <td><button class="top-bar-btn" style="background:#4a90e2; color:white; border-color:#4a90e2;" data-debt-name="${window.escapeHTML(customerName)}">تسديد دفعة</button></td>
        </tr>`);
    }
    renderRows(debtsTbody, debtRows);

    // ==========================================
    // --- محرك الذكاء المالي: إحصائيات الزبائن ---
    // ==========================================
    let customerAnalytics = {};

    // تجميع البيانات من الفواتير لجميع الأوقات
    (localData.invoices || []).forEach(inv => {
        const customerName = String(inv.customer?.name || '').trim();
        if (customerName && customerName !== 'عميل نقدي') {
            if (!customerAnalytics[customerName]) {
                customerAnalytics[customerName] = { name: customerName, spent: 0, visits: 0, phone: inv.customer.phone || '-' };
            }
            customerAnalytics[customerName].visits += 1;
            customerAnalytics[customerName].spent += inv.type === 'cash' || inv.type === 'electronic'
                ? num(inv.total)
                : num(inv.customer.paid) + num(inv.customer.remainingPaid) + num(inv.customer.subDeducted);
        }
    });

    let customersArray = Object.values(customerAnalytics);
    
    // 1. ترتيب وتوليد قائمة "النخبة" (Top Spenders)
    customersArray.sort((a, b) => b.spent - a.spent);
    let topSpenders = customersArray.slice(0, 5);
    let maxSpend = topSpenders.length > 0 ? topSpenders[0].spent : 1; // لتحديد نسبة مئوية صحيحة
    
    let spendersHTML = '';
    topSpenders.forEach(c => {
        let percent = Math.max(10, Math.floor((c.spent / maxSpend) * 100)); // الحد الأدنى 10% للرؤية
        spendersHTML += `
            <div class="customer-stat-item">
                <div class="customer-stat-header">
                    <span style="color:var(--text-white);">${window.escapeHTML(c.name)}</span>
                    <span style="color:var(--green-success);">${c.spent.toLocaleString()} د.ع</span>
                </div>
                <div class="customer-stat-bar-bg">
                    <div class="customer-stat-bar-fill fill-green" style="width: ${percent}%;"></div>
                </div>
            </div>`;
    });
    
    let elSpenders = document.getElementById('top-spenders-list');
    if(elSpenders) elSpenders.innerHTML = spendersHTML || '<p style="text-align:center; color:gray;">لا توجد بيانات كافية بعد.</p>';

    // 2. ترتيب وتوليد قائمة "الولاء" (Top Visitors)
    customersArray.sort((a, b) => b.visits - a.visits);
    let topVisitors = customersArray.slice(0, 5);
    let maxVisits = topVisitors.length > 0 ? topVisitors[0].visits : 1;
    
    let visitorsHTML = '';
    topVisitors.forEach(c => {
        let percent = Math.max(10, Math.floor((c.visits / maxVisits) * 100));
        visitorsHTML += `
            <div class="customer-stat-item">
                <div class="customer-stat-header">
                    <span style="color:var(--text-white);">${window.escapeHTML(c.name)}</span>
                    <span style="color:#4a90e2;">${c.visits} زيارات</span>
                </div>
                <div class="customer-stat-bar-bg">
                    <div class="customer-stat-bar-fill fill-blue" style="width: ${percent}%;"></div>
                </div>
            </div>`;
    });
    
    let elVisitors = document.getElementById('top-visitors-list');
    if(elVisitors) elVisitors.innerHTML = visitorsHTML || '<p style="text-align:center; color:gray;">لا توجد بيانات كافية بعد.</p>';

    // ==========================================
    // --- الحسابات التراكمية للمحفظة (الشركاء) ---
    // تحتسب من WALLET_EPOCH (1 كانون الأول 2026) فما فوق فقط
    // ==========================================
    let lifetimeSales = 0, lifetimeExpenses = 0;

    // 1. حساب المبيعات من الفواتير
    (localData.invoices || []).forEach(inv => {
        if (!inWalletEra(inv.timestamp)) return;
        if (inv.type === 'active' || inv.type === 'archived') lifetimeSales += num(inv.customer?.paid);
        else if (inv.type === 'cash' || inv.type === 'electronic') lifetimeSales += num(inv.total);
    });

    // 2. حساب المبيعات من مسار الدفعات المستقلة (هذا كان الثقب الأسود)
    (localData.payments || []).forEach(pay => {
        if (!inWalletEra(pay.timestamp)) return;
        if (pay.type === 'إلغاء اشتراك VIP') lifetimeSales -= num(pay.amount);
        else lifetimeSales += num(pay.amount);
    });

    // 3. المصروفات
    (localData.expenses || []).forEach(e => { if (inWalletEra(e.timestamp)) lifetimeExpenses += num(e.amount); });

    let lifetimeNetProfit = lifetimeSales - lifetimeExpenses;
    let baseShare = lifetimeNetProfit / 2;
    let razaqBal = baseShare, shabaBal = baseShare;

    (localData.partnerTx || []).forEach(tx => {
        if (!inWalletEra(tx.timestamp)) return;
        const amount = num(tx.amount);
        if(tx.account === 'أحمد رزاق العامري') {
            if(tx.type === 'إيداع') razaqBal += amount; else razaqBal -= amount;
        } else if(tx.account === 'أحمد شاكر شبع') {
            if(tx.type === 'إيداع') shabaBal += amount; else shabaBal -= amount;
        }
    });

    if(document.getElementById('wallet-ahmed-razaq')) {
        document.getElementById('wallet-ahmed-razaq').innerText = razaqBal.toLocaleString() + ' د.ع';
        document.getElementById('wallet-ahmed-razaq').style.color = razaqBal >= 0 ? '#4a90e2' : 'var(--red-danger)';
        document.getElementById('wallet-ahmed-shaba').innerText = shabaBal.toLocaleString() + ' د.ع';
        document.getElementById('wallet-ahmed-shaba').style.color = shabaBal >= 0 ? 'var(--green-success)' : 'var(--red-danger)';
    }

    const walletTbody = document.getElementById('wallet-transactions-body');
    if (walletTbody) {
        const sortedTx = (localData.partnerTx || []).filter(tx => inWalletEra(tx.timestamp)).sort((a, b) => num(b.timestamp) - num(a.timestamp));

        const getHistoricalBal = (acc, ts) => {
            let totalSales = 0, totalExpenses = 0;
            (localData.invoices || []).forEach(invoice => {
                if (inWalletEra(invoice.timestamp) && num(invoice.timestamp) <= ts) {
                    if (invoice.type === 'active' || invoice.type === 'archived') totalSales += num(invoice.customer?.paid);
                    else if (invoice.type === 'cash' || invoice.type === 'electronic') totalSales += num(invoice.total);
                }
            });
            (localData.payments || []).forEach(payment => {
                if (inWalletEra(payment.timestamp) && num(payment.timestamp) <= ts) {
                    if (payment.type === 'إلغاء اشتراك VIP') totalSales -= num(payment.amount);
                    else totalSales += num(payment.amount);
                }
            });
            (localData.expenses || []).forEach(expense => {
                if (inWalletEra(expense.timestamp) && num(expense.timestamp) <= ts) totalExpenses += num(expense.amount);
            });

            let historicalBalance = (totalSales - totalExpenses) / 2;
            (localData.partnerTx || []).forEach(transaction => {
                if (transaction.account === acc && inWalletEra(transaction.timestamp) && num(transaction.timestamp) <= ts) {
                    if (transaction.type === 'إيداع') historicalBalance += num(transaction.amount);
                    else historicalBalance -= num(transaction.amount);
                }
            });
            return historicalBalance;
        };

        const rows = sortedTx.map(tx => {
            const type = String(tx.type || '');
            const typeColor = type === 'إيداع' ? 'var(--green-success)' : 'var(--red-danger)';
            const icon = type === 'إيداع' ? 'fa-arrow-down' : 'fa-arrow-up';
            const historicalBalance = getHistoricalBal(tx.account, num(tx.timestamp));
            return `<tr>
                <td style="font-size:13px; color:var(--text-gray);">${window.escapeHTML(tx.date || '-')} <br> ${window.escapeHTML(tx.time || '-')}</td>
                <td style="font-weight:bold;">${window.escapeHTML(tx.account || '-')}</td>
                <td><span style="color:${typeColor}; font-weight:bold; background:rgba(0,0,0,0.3); padding:4px 8px; border-radius:5px;"><i class="fa-solid ${icon}"></i> ${window.escapeHTML(type)}</span></td>
                <td style="color:var(--gold); font-weight:bold; font-size:16px;">${num(tx.amount).toLocaleString()}</td>
                <td>${window.escapeHTML(tx.reason || '-')}</td>
                <td style="font-weight:900; color:${historicalBalance >= 0 ? 'var(--green-success)' : 'var(--red-danger)'};" dir="ltr">${historicalBalance.toLocaleString()}</td>
            </tr>`;
        });
        renderRows(walletTbody, rows);
    }
};

window.viewDayTransactions = (dateStr) => {
    const day = String(dateStr || '');
    if (!day) return;
    const titleEl = document.getElementById('drill-day-title');
    if (titleEl) titleEl.textContent = day;

    let totalIn = 0;
    let totalElectronic = 0;
    let totalOut = 0;
    const entries = [];
    const timeOf = (row) => {
        if (row.time) return String(row.time);
        const date = new Date(row.timestamp);
        return isNaN(date.getTime()) ? '-' : date.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' });
    };
    const refOf = (row) => String(row.dailyNumber || row.id || '-').slice(-8);

    (localData.invoices || []).forEach(inv => {
        if (inv.date !== day) return;
        const timestamp = num(inv.timestamp);
        entries.push({ kind: 'invoice', row: inv, timestamp });
        if (inv.type === 'electronic') totalElectronic += num(inv.total);
        else if (inv.type === 'cash') totalIn += num(inv.total);
        else if (inv.customer) totalIn += num(inv.customer.paid);
    });

    (localData.payments || []).forEach(pay => {
        if (pay.date !== day) return;
        entries.push({ kind: 'payment', row: pay, timestamp: num(pay.timestamp) });
        if (pay.type === 'دفع إلكتروني (متبقي طلب)') totalElectronic += num(pay.amount);
        else if (pay.type === 'إلغاء اشتراك VIP') totalOut += num(pay.amount);
        else totalIn += num(pay.amount);
    });

    (localData.expenses || []).forEach(exp => {
        if (exp.date !== day) return;
        entries.push({ kind: 'expense', row: exp, timestamp: num(exp.timestamp) });
        totalOut += num(exp.amount);
    });

    document.getElementById('drill-day-in').textContent = totalIn.toLocaleString();
    document.getElementById('drill-day-electronic').textContent = totalElectronic.toLocaleString();
    document.getElementById('drill-day-out').textContent = totalOut.toLocaleString();

    entries.sort((a, b) => b.timestamp - a.timestamp);
    const rows = entries.map(({ kind, row }) => {
        const safeRef = window.escapeHTML(refOf(row));
        const safeId = window.escapeHTML(String(row.id || ''));
        const time = window.escapeHTML(timeOf(row));
        let typeLabel = 'عملية';
        let typeClass = 'payment';
        let label = '';
        let amount = num(row.amount);
        let amountClass = 'positive';
        let status = '';

        if (kind === 'invoice') {
            const isActive = row.type === 'active';
            const isElectronic = row.type === 'electronic';
            typeLabel = isActive ? 'تسجيل طلب' : (row.type === 'archived' ? 'تسليم طلب' : 'بيع مباشر');
            typeClass = isActive ? 'active' : (isElectronic ? 'electronic' : 'cash');
            label = row.customer?.name || 'عميل نقدي';
            amount = num(row.total);
            if (isActive) {
                status = `<span class="drill-status pending">متبقي ${num(row.customer?.remaining).toLocaleString()}</span>`;
            } else {
                const collected = (row.type === 'cash' || isElectronic)
                    ? num(row.total)
                    : num(row.customer?.paid) + num(row.customer?.remainingPaid);
                status = `<span class="drill-status paid">مقبوض ${collected.toLocaleString()}</span>`;
            }
        } else if (kind === 'payment') {
            const isRefund = row.type === 'إلغاء اشتراك VIP';
            typeLabel = isRefund ? 'استرجاع' : 'دفعة';
            typeClass = isRefund ? 'expense' : 'payment';
            label = row.details || row.type || 'حركة مالية';
            if (isRefund) {
                amount = -amount;
                amountClass = 'negative';
                status = '<span class="drill-status refund">خرج من الصندوق</span>';
            } else {
                status = '<span class="drill-status paid">دخل الصندوق</span>';
            }
        } else {
            typeLabel = 'مصروف';
            typeClass = 'expense';
            label = row.detail || 'مصروف يومي';
            amount = -amount;
            amountClass = 'negative';
            status = '<span class="drill-status refund">صرف</span>';
        }

        return `
            <tr class="interactive-row" data-transaction-kind="${kind}" data-transaction-id="${safeId}" tabindex="0" role="button">
                <td><span class="transaction-type ${typeClass}">${typeLabel}</span></td>
                <td>${safeRef}</td>
                <td class="drill-label">${window.escapeHTML(String(label))}</td>
                <td dir="ltr" class="drill-time">${time}</td>
                <td class="drill-amount ${amountClass}">${amount.toLocaleString()}</td>
                <td>${status}</td>
            </tr>
        `;
    });

    const tbody = document.getElementById('drill-transactions-body');
    tbody.innerHTML = rows.join('') || '<tr class="empty-row"><td colspan="6">لا توجد حركات مسجلة في هذا اليوم.</td></tr>';
    document.getElementById('modal-daily-transactions').style.display = 'flex';
};

window.viewTransactionDetails = (kind, id) => {
    const infoEl = document.getElementById('drill-cart-info');
    const itemsSection = document.getElementById('drill-cart-items-section');
    const itemsBody = document.getElementById('drill-cart-items-body');
    if (!infoEl || !itemsSection || !itemsBody) return;

    if (kind === 'invoice') {
        const inv = (localData.invoices || []).find(row => String(row.id) === String(id));
        if (!inv) return;
        const customerName = inv.customer?.name || 'عميل نقدي';
        const customerPhone = inv.customer?.phone || '';
        const paid = num(inv.customer?.paid);
        const remainingPaid = num(inv.customer?.remainingPaid);
        const remaining = num(inv.customer?.remaining);
        infoEl.innerHTML = `
            <div class="drill-detail-grid">
                <div><span>رقم القائمة</span><strong>${window.escapeHTML(String(inv.dailyNumber || inv.id || '-'))}</strong></div>
                <div><span>التاريخ والوقت</span><strong>${window.escapeHTML(String(inv.date || '-'))} · ${window.escapeHTML(String(inv.time || '-'))}</strong></div>
                <div><span>الزبون</span><strong>${window.escapeHTML(String(customerName))}${customerPhone ? ' · ' + window.escapeHTML(String(customerPhone)) : ''}</strong></div>
                <div><span>إجمالي القائمة</span><strong class="positive">${num(inv.total).toLocaleString()} د.ع</strong></div>
                <div><span>العربون</span><strong>${paid.toLocaleString()} د.ع</strong></div>
                <div><span>المتبقي</span><strong class="${remaining > 0 ? 'negative' : 'positive'}">${remaining.toLocaleString()} د.ع</strong></div>
            </div>
            ${inv.notes ? `<p class="drill-notes"><strong>ملاحظات:</strong> ${window.escapeHTML(String(inv.notes))}</p>` : ''}
        `;
        const itemRows = (inv.items || []).map(item => `
            <tr>
                <td>${window.escapeHTML(String(item.name || '-'))}</td>
                <td>${window.escapeHTML(String(item.serviceName || '-'))}</td>
                <td>${num(item.qty).toLocaleString()}</td>
                <td>${(num(item.price) * num(item.qty)).toLocaleString()} د.ع</td>
            </tr>
        `);
        itemsBody.innerHTML = itemRows.join('') || '<tr class="empty-row"><td colspan="4">لا توجد قطع في هذه القائمة.</td></tr>';
        itemsSection.hidden = false;
    } else if (kind === 'expense') {
        const exp = (localData.expenses || []).find(row => String(row.id) === String(id));
        if (!exp) return;
        infoEl.innerHTML = `
            <div class="drill-detail-grid">
                <div><span>نوع العملية</span><strong class="negative">مصروف</strong></div>
                <div><span>التاريخ والوقت</span><strong>${window.escapeHTML(String(exp.date || '-'))} · ${window.escapeHTML(String(exp.time || '-'))}</strong></div>
                <div><span>البيان</span><strong>${window.escapeHTML(String(exp.detail || '-'))}</strong></div>
                <div><span>المبلغ</span><strong class="negative">${num(exp.amount).toLocaleString()} د.ع</strong></div>
            </div>
        `;
        itemsSection.hidden = true;
    } else if (kind === 'payment') {
        const pay = (localData.payments || []).find(row => String(row.id) === String(id));
        if (!pay) return;
        const isRefund = pay.type === 'إلغاء اشتراك VIP';
        infoEl.innerHTML = `
            <div class="drill-detail-grid">
                <div><span>نوع العملية</span><strong class="${isRefund ? 'negative' : 'positive'}">${window.escapeHTML(String(pay.type || 'دفعة'))}</strong></div>
                <div><span>التاريخ والوقت</span><strong>${window.escapeHTML(String(pay.date || '-'))} · ${window.escapeHTML(String(pay.time || '-'))}</strong></div>
                <div><span>البيان</span><strong>${window.escapeHTML(String(pay.details || '-'))}</strong></div>
                <div><span>المبلغ</span><strong class="${isRefund ? 'negative' : 'positive'}">${num(pay.amount).toLocaleString()} د.ع</strong></div>
            </div>
        `;
        itemsSection.hidden = true;
    } else {
        return;
    }

    document.getElementById('modal-transaction-details').style.display = 'flex';
};

window.closeTransactionDetails = () => {
    document.getElementById('modal-transaction-details').style.display = 'none';
    document.getElementById('modal-daily-transactions').style.display = 'flex';
};

document.addEventListener('click', (event) => {
    const dayRow = event.target.closest('#admin-daily-reports-body tr[data-day]');
    if (dayRow) {
        window.viewDayTransactions(dayRow.dataset.day);
        return;
    }
    const transactionRow = event.target.closest('#drill-transactions-body tr[data-transaction-kind]');
    if (transactionRow) {
        window.viewTransactionDetails(transactionRow.dataset.transactionKind, transactionRow.dataset.transactionId);
    }
});

document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target.closest('#admin-daily-reports-body tr[data-day], #drill-transactions-body tr[data-transaction-kind]');
    if (!row) return;
    event.preventDefault();
    if (row.dataset.day) window.viewDayTransactions(row.dataset.day);
    else window.viewTransactionDetails(row.dataset.transactionKind, row.dataset.transactionId);
});

// دوال التخصيصات الجديدة
window.loadAllTimeStats = () => {
    document.getElementById('admin-month-filter').value = 'all';
    window.updateAdminDashboard();
};

// --- إصلاح: إضافة دالة تصدير تقارير الآدمن إلى Excel ---
window.exportToExcel = () => {
    let csv = '\uFEFFالتاريخ,اليوم,المبيعات,المصروفات,تفاصيل الصرف,الصافي\n'; // \uFEFF ليدعم الإكسل اللغة العربية
    let rows = document.querySelectorAll('#admin-daily-reports-body tr');
    if(rows.length === 0) return window.showAlert('لا توجد بيانات لتصديرها', 'warning');

    rows.forEach(row => {
        let cols = row.querySelectorAll('td');
        let rowData = Array.from(cols).map(c => `"${c.innerText}"`).join(',');
        csv += rowData + '\n';
    });

    let a = document.createElement('a');
    a.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
    a.download = 'تقرير_مبيعات_رويال.csv';
    a.click();
};
// ----------------------------------------------------

window.saveSettings = () => {
    localData.settings.name = document.getElementById('set-name').value;
    localData.settings.phone = document.getElementById('set-phone').value;
    localData.settings.address = document.getElementById('set-address').value;
    saveDataToCloud();
    window.showAlert('تم تحديث بيانات الطباعة بنجاح', 'success');
};

window.changePassword = async () => {
    const oldP = document.getElementById('set-old-pass').value;
    const newP = document.getElementById('set-new-pass').value;
    const confP = document.getElementById('set-confirm-pass').value;

    if (!/^\d{4}$/.test(newP)) return window.showAlert('الرمز الجديد يجب أن يكون 4 أرقام فقط', 'error');
    if (newP !== confP) return window.showAlert('كلمات المرور الجديدة غير متطابقة!', 'error');
    if (!await verifyAdminPassword(oldP, { preferCloud: true })) return window.showAlert('كلمة المرور القديمة غير صحيحة!', 'error');

    await set(ref(database, 'royal_data/settings/password'), newP);
    await rememberAdminPassword(newP);
    window.showAlert('تم تغيير كلمة المرور بنجاح!', 'success');
    document.getElementById('set-old-pass').value = '';
    document.getElementById('set-new-pass').value = '';
    document.getElementById('set-confirm-pass').value = '';
};

let currentDebtCustomerName = null;
window.payDebtByName = (name) => {
    currentDebtCustomerName = name;
    let totalDebt = 0;
    (localData.debts || []).forEach(d => { if(d.name === name) totalDebt += d.remaining; });
    
    document.getElementById('debt-pay-msg').innerText = `إجمالي المتبقي بذمة (${name}) هو ${totalDebt.toLocaleString()} د.ع`;
    document.getElementById('debt-pay-amount').value = '';
    document.getElementById('modal-pay-debt').style.display = 'flex';
};

// زر التسديد يُولَّد داخل innerHTML، فمستمع واحد يكفي ولا يتأثر بإعادة الرسم
document.addEventListener('click', (e) => {
    const debtBtn = e.target.closest('[data-debt-name]');
    if (debtBtn) window.payDebtByName(debtBtn.dataset.debtName);
});

window.confirmPayDebt = () => {
    const payAmount = num(document.getElementById('debt-pay-amount').value);
    if (!Number.isFinite(payAmount) || payAmount <= 0) return window.showAlert('الرجاء إدخال مبلغ صحيح', 'error');

    const customerDebts = (localData.debts || [])
        .filter(d => d.name === currentDebtCustomerName && num(d.remaining) > 0)
        .sort((a, b) => num(a.timestamp) - num(b.timestamp)
            || String(a.date || '').localeCompare(String(b.date || ''))
            || String(a.id || '').localeCompare(String(b.id || '')));
    const totalDebt = customerDebts.reduce((sum, d) => sum + num(d.remaining), 0);

    if (payAmount > totalDebt + 0.001) return window.showAlert('المبلغ المسدد أكبر من إجمالي الدين!', 'error');

    let amountLeftToDistribute = payAmount;
    const allocations = [];

    customerDebts.forEach(debt => {
        if (amountLeftToDistribute <= 0) return;
        const dbRefIndex = localData.debts.findIndex(d => d.id === debt.id);
        if (dbRefIndex === -1) return;

        const debtRemaining = num(localData.debts[dbRefIndex].remaining);
        const amountToDeduct = Math.min(debtRemaining, amountLeftToDistribute);
        localData.debts[dbRefIndex].remaining = Math.max(0, debtRemaining - amountToDeduct);
        localData.debts[dbRefIndex].paid = num(localData.debts[dbRefIndex].paid) + amountToDeduct;

        if (debt.id) update(ref(database, 'royal_data/debts/' + debt.id), {
            remaining: localData.debts[dbRefIndex].remaining,
            paid: localData.debts[dbRefIndex].paid
        });

        const invoice = debt.invoiceId
            ? (localData.invoices || []).find(item => item.id === debt.invoiceId)
            : null;
        if (invoice) {
            invoice.customer = invoice.customer || {};
            invoice.customer.remaining = Math.max(0, num(invoice.customer.remaining) - amountToDeduct);
            invoice.customer.remainingPaid = num(invoice.customer.remainingPaid) + amountToDeduct;
            update(ref(database, 'royal_data/invoices/' + invoice.id), {
                'customer/remaining': invoice.customer.remaining,
                'customer/remainingPaid': invoice.customer.remainingPaid
            });
        }
        allocations.push({ debtId: debt.id || '', invoiceId: invoice ? invoice.id : '', amount: amountToDeduct });

        amountLeftToDistribute -= amountToDeduct;
    });

    const realT = getRealTime();
    const paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
    const newPayment = {
        id: paymentId,
        timestamp: realT.timestamp,
        time: realT.time,
        date: realT.date,
        type: 'تسديد دين',
        amount: payAmount,
        invoiceId: allocations.length === 1 ? allocations[0].invoiceId : '',
        allocations,
        details: `تسديد دفعة من حساب: ${currentDebtCustomerName}`
    };

    if (!localData.payments) localData.payments = [];
    localData.payments.push(newPayment);
    set(ref(database, 'royal_data/payments/' + paymentId), newPayment);

    window.logAction('تسديد دين', `تسديد دفعة من حساب: ${currentDebtCustomerName}`, payAmount, {
        debtName: currentDebtCustomerName,
        amountPaid: payAmount,
        allocations
    });

    window.recalculateDailySales();
    saveDataToCloud();
    window.updateAdminDashboard();
    window.closeModals();
    window.showAlert('تم تسديد الدفعة وتوزيعها بنجاح', 'success');
};

// دالة المشاهدة العميقة والمحلل الذكي (Deep View) - نسخة واجهة المستخدم الأنيقة
window.viewLogDetails = (id) => {
    const log = (localData.logs || []).find(item => item.id === id);
    if (!log || !log.snapshot) return;

    const type = String(log.type || '');
    const details = window.escapeHTML(log.details || '-');
    const snap = asRecord(log.snapshot);
    const customer = asRecord(snap.customer);
    let contentHTML = `<div style="margin-bottom: 15px; border-bottom: 1px dashed var(--gold); padding-bottom: 10px;">
                            <span style="color:var(--text-gray);">نوع الإجراء:</span>
                            <strong style="color:var(--gold); font-size:18px;">${window.escapeHTML(type)}</strong>
                       </div>`;

    const renderItemsTable = items => {
        const safeItems = asList(items);
        if (!safeItems.length) return '<p style="color:var(--red-danger);">لا توجد عناصر</p>';
        const rows = safeItems.map(item => {
            const row = asRecord(item);
            return `<tr>
                <td style="border:1px solid #444; padding:5px;">${window.escapeHTML(row.name || '-')} (${window.escapeHTML(row.serviceName || '-')})</td>
                <td style="border:1px solid #444; padding:5px;">${num(row.qty).toLocaleString()}</td>
                <td style="border:1px solid #444; padding:5px;">${money(num(row.price) * num(row.qty))}</td>
            </tr>`;
        }).join('');
        return `<table style="width:100%; text-align:right; border-collapse:collapse; margin-top:10px; font-size:14px; background:#000;">
                    <thead><tr style="background:#222;"><th style="border:1px solid #444; padding:5px;">القطعة</th><th style="border:1px solid #444; padding:5px;">العدد</th><th style="border:1px solid #444; padding:5px;">المجموع</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>`;
    };

    if (type.includes('فاتورة') || type.includes('بيع') || type.includes('طلب')) {
        if (type.includes('تعديل')) {
            const oldInvoice = asRecord(snap.oldInvoice);
            const newTotal = asList(snap.newCart).reduce((sum, item) => sum + num(item?.price) * num(item?.qty), 0);
            contentHTML += `<div style="display:flex; gap:10px;">
                                <div style="flex:1; background:rgba(255, 71, 87, 0.1); padding:10px; border-radius:8px; border:1px solid var(--red-danger);">
                                    <h4 style="color:var(--red-danger); margin-bottom:10px;">البيانات القديمة:</h4>
                                    <p>المبلغ: <strong>${num(oldInvoice.total).toLocaleString()} د.ع</strong></p>
                                    ${renderItemsTable(oldInvoice.items)}
                                </div>
                                <div style="flex:1; background:rgba(46, 213, 115, 0.1); padding:10px; border-radius:8px; border:1px solid var(--green-success);">
                                    <h4 style="color:var(--green-success); margin-bottom:10px;">البيانات الجديدة:</h4>
                                    <p>المبلغ: <strong>${newTotal.toLocaleString()} د.ع</strong></p>
                                    ${renderItemsTable(snap.newCart)}
                                </div>
                            </div>`;
        } else {
            const total = Object.prototype.hasOwnProperty.call(snap, 'total') ? num(snap.total) : num(log.amount);
            contentHTML += `<div style="background:#111; padding:15px; border-radius:8px; border:1px solid #444;">
                                <p><strong>رقم الطلب/الفاتورة:</strong> <span style="color:var(--text-gray);">${window.escapeHTML(snap.dailyNumber || snap.id || '-')}</span></p>
                                <p><strong>المبلغ الكلي:</strong> <span style="color:var(--gold);">${total.toLocaleString()} د.ع</span></p>
                                <p><strong>العربون المدفوع:</strong> <span style="color:var(--green-success);">${num(customer.paid).toLocaleString()} د.ع</span></p>
                                <p><strong>المتبقي (الذمة):</strong> <span style="color:var(--red-danger);">${num(customer.remaining).toLocaleString()} د.ع</span></p>
                                <p style="margin-top:10px;"><strong>تفاصيل القطع:</strong></p>
                                ${renderItemsTable(snap.items)}
                            </div>`;
        }
    } else if (type.includes('مصروف')) {
        if (type.includes('تعديل')) {
            const oldExpense = asRecord(snap.oldExpense);
            const newExpense = asRecord(snap.newExpense);
            contentHTML += `<div style="display:flex; gap:10px;">
                                <div style="flex:1; background:rgba(255, 71, 87, 0.1); padding:10px; border-radius:8px; border:1px solid var(--red-danger);">
                                    <h4 style="color:var(--red-danger); margin-bottom:10px;">المصروف القديم:</h4>
                                    <p style="font-size:14px;">السبب: ${window.escapeHTML(oldExpense.detail || '-')}</p>
                                    <p style="font-size:14px;">المبلغ: <strong>${num(oldExpense.amount).toLocaleString()} د.ع</strong></p>
                                </div>
                                <div style="flex:1; background:rgba(46, 213, 115, 0.1); padding:10px; border-radius:8px; border:1px solid var(--green-success);">
                                    <h4 style="color:var(--green-success); margin-bottom:10px;">بعد التعديل:</h4>
                                    <p style="font-size:14px;">السبب: ${window.escapeHTML(newExpense.detail || '-')}</p>
                                    <p style="font-size:14px;">المبلغ: <strong>${num(newExpense.amount).toLocaleString()} د.ع</strong></p>
                                </div>
                            </div>`;
        } else {
            contentHTML += `<div style="background:#111; padding:15px; border-radius:8px; border:1px solid #444;">
                                <p><strong>تفاصيل المصروف:</strong> <span style="color:var(--text-gray);">${window.escapeHTML(snap.detail || log.details || '-')}</span></p>
                                <p><strong>المبلغ:</strong> <span style="color:var(--red-danger);">${num(Object.prototype.hasOwnProperty.call(snap, 'amount') ? snap.amount : log.amount).toLocaleString()} د.ع</span></p>
                            </div>`;
        }
    } else if (type === 'تسديد دين') {
        const allocations = asList(snap.allocations);
        const allocationText = allocations.length
            ? allocations.map(item => `${asText(item?.invoiceId)}: ${num(item?.amount).toLocaleString()} د.ع`).join(' ، ')
            : '-';
        contentHTML += `<div style="background:rgba(74, 144, 226, 0.1); padding:15px; border-radius:8px; border:1px solid #4a90e2;">
                            <p><strong>اسم الزبون:</strong> <span style="color:var(--text-white);">${window.escapeHTML(snap.debtName || '-')}</span></p>
                            <p><strong>المبلغ المسدد الآن:</strong> <span style="color:var(--green-success); font-weight:bold;">${num(Object.prototype.hasOwnProperty.call(snap, 'amountPaid') ? snap.amountPaid : log.amount).toLocaleString()} د.ع</span></p>
                            <p><strong>توزيع الدفعة:</strong> <span style="color:var(--text-gray);">${window.escapeHTML(allocationText)}</span></p>
                        </div>`;
    } else if (type.includes('VIP')) {
        const subscription = asRecord(snap.sub || snap);
        const badgeColor = type.includes('إلغاء') ? 'var(--red-danger)' : 'var(--gold)';
        const customerName = snap.customerName || subscription.customerName || customer.name || '-';
        const packageName = snap.pkgName || snap.packageName || subscription.packageName || '-';
        contentHTML += `<div style="background:rgba(212, 175, 55, 0.05); padding:15px; border-radius:8px; border:1px solid ${badgeColor};">
                            <p><strong>اسم المشترك:</strong> <span style="color:var(--text-white);">${window.escapeHTML(customerName)}</span></p>
                            <p><strong>الفئة / الباقة:</strong> <span style="color:var(--gold); font-weight:bold;">${window.escapeHTML(packageName)}</span></p>
                            <p><strong>المبلغ المرتبط بالعملية:</strong> <span style="color:${badgeColor}; font-weight:bold;">${num(log.amount).toLocaleString()} د.ع</span></p>
                            <hr style="border:1px dashed #333; margin:10px 0;">
                            <p><strong>التفاصيل:</strong> <span style="color:var(--text-gray); font-size:13px;">${details}</span></p>
                        </div>`;
    } else {
        contentHTML += `<div style="background:#111; padding:15px; border-radius:8px; border:1px solid #444;">
                            <p><strong>التفاصيل:</strong> <span style="color:var(--text-gray);">${details}</span></p>
                            <p><strong>القيمة المرتبطة:</strong> <span style="color:var(--gold);">${num(log.amount).toLocaleString()} د.ع</span></p>
                        </div>`;
    }

    document.getElementById('log-deep-view-content').innerHTML = contentHTML;
    document.getElementById('modal-log-details').style.display = 'flex';
};
        
// =========================================================
// --- محرك استوديو التصميم المتعدد (الفاتورة + الشفت) ---
// =========================================================
let canvasEditor;
let currentZoom = 1;
let currentDesignerMode = 'invoice'; // 'invoice' or 'shift'
let designCache = { invoice: null, shift: null };

let studioInitPromise = null;

window.initFabricStudio = (mode = 'invoice') => {
    if (!studioInitPromise) {
        studioInitPromise = (async () => {
            await window.RoyalRuntime.loadFabric();
            window.RoyalRuntime.loadDesignerFonts().catch(() => {});
            if (!canvasEditor) {
                canvasEditor = new fabric.Canvas('fabric-canvas', { backgroundColor: 'transparent', preserveObjectStacking: true });

                // ميزة التكبير والتصغير لـ "الورقة"
                const workspace = document.getElementById('workspace-container');
                const paper = document.getElementById('paper-wrapper');
                workspace.addEventListener('wheel', function(e) {
                    if (e.ctrlKey) {
                        e.preventDefault();
                        if (e.deltaY < 0) currentZoom += 0.1;
                        else currentZoom -= 0.1;
                        currentZoom = Math.max(0.4, Math.min(currentZoom, 2.5));
                        paper.style.transform = `scale(${currentZoom})`;
                    }
                }, { passive: false }); // إجبار المتصفح على احترام المنع وعدم التكبير العشوائي
                canvasEditor.on('selection:created', updatePropsPanel);
                canvasEditor.on('selection:updated', updatePropsPanel);
                canvasEditor.on('selection:cleared', () => {
                    const panel = document.getElementById('fabric-props-panel');
                    if(panel) { panel.style.opacity = '0.3'; panel.style.pointerEvents = 'none'; }
                });
            }
        })().catch(error => {
            console.error('Designer initialization failed:', error);
            studioInitPromise = null;
            window.showAlert('تعذّر تجهيز استوديو التصميم. يرجى تحديث النظام أو إعادة المحاولة.', 'error');
        });
    }
    return studioInitPromise.then(() => {
        if (canvasEditor) window.switchDesignerTab(mode);
    });
};

window.switchDesignerTab = (mode) => {
    if (!canvasEditor) return window.initFabricStudio(mode);
    // 1. حماية قصوى: لا تحفظ التصميم في الكاش إذا كانت الشاشة بيضاء!
    if (canvasEditor && canvasEditor.getObjects().length > 0) {
        designCache[currentDesignerMode] = JSON.stringify(canvasEditor.toJSON());
    }
    
    currentDesignerMode = mode;
    
    document.getElementById('tab-design-invoice').style.background = mode === 'invoice' ? 'var(--gold)' : 'transparent';
        document.getElementById('tab-design-invoice').style.color = mode === 'invoice' ? '#000' : 'var(--text-white)';
        document.getElementById('tab-design-shift').style.background = mode === 'shift' ? 'var(--gold)' : 'transparent';
        document.getElementById('tab-design-shift').style.color = mode === 'shift' ? '#000' : 'var(--text-white)';

        // تنظيف الورقة لضمان عدم تداخل تصميم الفاتورة مع تقرير الشفت
        canvasEditor.clear();
    
    // 2. محاولة استرجاع تصميمك المفقود بأولوية قسوى من الذاكرة
    let loadedDesign = designCache[mode];
    if(!loadedDesign) {
        if (mode === 'invoice') {
            loadedDesign = localData.settings?.invoiceTemplate || localStorage.getItem('royal_fabric_template');
        } else {
            loadedDesign = localData.settings?.shiftTemplate || localStorage.getItem('royal_shift_template');
        }
    }

    // 3. فلتر الأمان: التأكد أن التصميم المحفوظ ليس صفحة فارغة
    let isEmptyDesign = false;
    try {
        let parsed = JSON.parse(loadedDesign);
        if (!parsed || !parsed.objects || parsed.objects.length === 0) isEmptyDesign = true;
    } catch(e) { isEmptyDesign = true; }

    if (loadedDesign && !isEmptyDesign) {
        try {
            canvasEditor.loadFromJSON(loadedDesign, () => {
                canvasEditor.renderAll();
            });
        } catch (error) {
            console.error('Saved designer template failed:', error);
            window.showAlert('تعذّر تحميل التصميم المحفوظ. يمكنك إنشاء تصميم جديد وحفظه.', 'error');
        }
    } else {
        // بناء القوالب الافتراضية فقط إذا كان النظام جديداً تماماً
        if (mode === 'invoice') {
            window.fabricAddText('فاتورة طلب', 30, '#000000');
            window.fabricAddText('[بداية_الجدول]', 16, '#2ed573');
            window.fabricAddText('[نهاية_الجدول]', 16, '#ff4757');
        } else {
            window.fabricAddText('تقرير تسليم شفت', 36, '#000000');
            window.fabricAddText('الكاشير: [اسم_الكاشير]', 20, '#111');
            window.fabricAddText('من: [بداية_الشفت]  |  إلى: [نهاية_الشفت]', 16, '#444');
            window.fabricAddText('إجمالي المقبوضات (كاش): [كاش_المبيعات]', 22, '#2ed573');
            window.fabricAddText('المصروفات المسحوبة: [المصروفات]', 22, '#ff4757');
            window.fabricAddText('الصافي المطلوب تسليمه: [صافي_الصندوق]', 28, '#000');
        }
    }
};

window.saveFabricDesign = () => {
    if(!canvasEditor) return;
    const jsonDesign = JSON.stringify(canvasEditor.toJSON());
    designCache[currentDesignerMode] = jsonDesign; // حفظه في الكاش أيضاً
    
    if (!localData.settings) localData.settings = {};
    
    if (currentDesignerMode === 'invoice') {
        localStorage.setItem('royal_fabric_template', jsonDesign);
        localData.settings.invoiceTemplate = jsonDesign;
        window.showAlert('تم حفظ تصميم الفاتورة بنجاح!', 'success');
    } else {
        localStorage.setItem('royal_shift_template', jsonDesign);
        localData.settings.shiftTemplate = jsonDesign;
        window.showAlert('تم حفظ تصميم تقرير الشفت بنجاح!', 'success');
    }
    saveDataToCloud();
};

// --- أمر المزامنة الفورية للكاشير ---
window.forceSyncCloud = () => {
    document.getElementById('hamburger-menu').classList.remove('show');
    if (!navigator.onLine) return window.showAlert('أنت حالياً أوفلاين. لا يمكن مزامنة البيانات السحابية.', 'error');
    
    window.showAlert('جاري رفع ومزامنة البيانات في السحابة... ⏳', 'warning');
    saveDataToCloud(true); // يجبر الصندوق على رفع المتغيرات
    if(window.processBlackBox) window.processBlackBox(); // يفرغ الصندوق الأسود
    setTimeout(() => { window.showAlert('تمت المزامنة بنجاح وحفظ عملك.', 'success'); }, 1500);
};

// 2. ميزة حذف العناصر بزر Backspace
window.addEventListener('keydown', function(e) {
    if (e.key === 'Delete' || e.key === 'Backspace') {
        if (e.target.tagName.toLowerCase() === 'input' || e.target.tagName.toLowerCase() === 'textarea') return;
        if (canvasEditor && canvasEditor.getActiveObject() && canvasEditor.getActiveObject().isEditing) return;

        if (canvasEditor && canvasEditor.getActiveObjects().length > 0) {
            e.preventDefault(); 
            canvasEditor.getActiveObjects().forEach(obj => canvasEditor.remove(obj));
            canvasEditor.discardActiveObject();
            canvasEditor.renderAll();
        }
    }
});

function updatePropsPanel(e) {
    const panel = document.getElementById('fabric-props-panel');
    panel.style.opacity = '1';
    panel.style.pointerEvents = 'auto';
    
    const obj = e.selected[0];
    if(!obj) return;

    const colorValue = value => {
        const color = String(value || '#000000');
        if (/^#[0-9a-f]{3}$/i.test(color)) {
            return '#' + color.slice(1).split('').map(char => char + char).join('');
        }
        return /^#[0-9a-f]{6}$/i.test(color) ? color : '#000000';
    };
    document.getElementById('fab-fill').value = colorValue(obj.fill);
    document.getElementById('fab-stroke').value = colorValue(obj.stroke);
    document.getElementById('fab-strokeWidth').value = obj.strokeWidth || 0;

    const textProps = document.getElementById('fab-text-props');
    if (obj.type === 'i-text' || obj.type === 'text') {
        textProps.style.opacity = '1'; textProps.style.pointerEvents = 'auto';
        document.getElementById('fab-font').value = obj.fontFamily || 'Cairo';
    } else {
        textProps.style.opacity = '0.3'; textProps.style.pointerEvents = 'none';
    }
}

// 3. تحديث خصائص العنصر (مع محرك ذكي لتحميل الخطوط)
window.fabUpdateProp = (prop, val) => {
    const obj = canvasEditor.getActiveObject();
    if (obj) {
        if (prop === 'fontFamily') {
            // إجبار المتصفح على تحميل الخط قبل تطبيقه لمنع مشكلة الخطوط العالقة
            document.fonts.load(`16px "${val}"`).then(() => {
                obj.set(prop, val);
                canvasEditor.renderAll();
            }).catch((err) => {
                // في حالة عدم توفر الإنترنت لتنزيل الخط، سيطبق المتصفح أقرب خط مشابه
                obj.set(prop, val);
                canvasEditor.renderAll();
            });
        } else {
            obj.set(prop, val);
            if (prop === 'stroke' && (!obj.strokeWidth || obj.strokeWidth === 0)) {
                obj.set('strokeWidth', 2);
                document.getElementById('fab-strokeWidth').value = 2;
            }
            canvasEditor.renderAll();
        }
    }
};

window.fabToggleStyle = (prop, onVal, offVal) => {
    const obj = canvasEditor.getActiveObject();
    if(obj && obj.set) {
        let current = obj[prop];
        obj.set(prop, current === onVal ? offVal : onVal);
        canvasEditor.renderAll();
    }
};

window.fabBringForward = () => { const obj = canvasEditor.getActiveObject(); if(obj) { canvasEditor.bringForward(obj); canvasEditor.renderAll(); }};
window.fabSendBackward = () => { const obj = canvasEditor.getActiveObject(); if(obj) { canvasEditor.sendBackwards(obj); canvasEditor.renderAll(); }};
window.fabDeleteSelected = () => { const objects = canvasEditor.getActiveObjects(); objects.forEach(obj => canvasEditor.remove(obj)); canvasEditor.discardActiveObject(); canvasEditor.renderAll(); };

// 4. الإدراج المباشر في منتصف الورقة (حل مشكلة عدم الرسبنة)
window.fabricAddText = (textStr = 'نص جديد', size = 20, color = '#111111') => {
    const text = new fabric.IText(textStr, {
        left: 559 / 2, top: 793 / 2, // منتصف الورقة تماماً
        originX: 'center', originY: 'center',
        fontFamily: 'Cairo', fill: color, fontSize: size, direction: 'rtl', textAlign: 'right'
    });
    canvasEditor.add(text); canvasEditor.setActiveObject(text);
    canvasEditor.renderAll(); // إجبار التحديث
};

// ==========================================
// محرك الأشكال الهندسية الشامل المتطور (30+ شكل)
// ==========================================
window.fabricAddShape = (type) => {
    let shape;
    // نقطة المنتصف المحسوبة لورقة الـ A5
    let centerX = 559 / 2;
    let centerY = 793 / 2;
    let commonOpts = { left: centerX, top: centerY, originX: 'center', originY: 'center', fill: '#e6e6e6', stroke: '#111111', strokeWidth: 0 };
    
    // المضلعات الشائعة المبرمجة بالنقاط (Points)
    const createPolygon = (points, scale = 1) => {
        let scaledPoints = points.map(p => ({ x: p.x * scale, y: p.y * scale }));
        return new fabric.Polygon(scaledPoints, commonOpts);
    };

    switch(type) {
        // --- الأساسيات ---
        case 'rect': shape = new fabric.Rect({ ...commonOpts, width: 150, height: 80 }); break;
        case 'square': shape = new fabric.Rect({ ...commonOpts, width: 100, height: 100 }); break;
        case 'rounded-rect': shape = new fabric.Rect({ ...commonOpts, width: 150, height: 80, rx: 15, ry: 15 }); break;
        case 'circle': shape = new fabric.Circle({ ...commonOpts, radius: 50 }); break;
        case 'ellipse': shape = new fabric.Ellipse({ ...commonOpts, rx: 75, ry: 40 }); break;
        case 'line': shape = new fabric.Line([-150, 0, 150, 0], { ...commonOpts, strokeWidth: 3, fill: null }); break;
        case 'dashed-line': shape = new fabric.Line([-150, 0, 150, 0], { ...commonOpts, strokeWidth: 3, fill: null, strokeDashArray: [10, 10] }); break;
        
        // --- المضلعات ---
        case 'triangle': shape = new fabric.Triangle({ ...commonOpts, width: 100, height: 100 }); break;
        case 'right-triangle': shape = createPolygon([{x:0, y:0}, {x:0, y:100}, {x:100, y:100}]); break;
        case 'diamond': shape = createPolygon([{x:50, y:0}, {x:100, y:50}, {x:50, y:100}, {x:0, y:50}]); break;
        case 'pentagon': shape = createPolygon([{x:50, y:0}, {x:100, y:38}, {x:81, y:100}, {x:19, y:100}, {x:0, y:38}]); break;
        case 'hexagon': shape = createPolygon([{x:50, y:0}, {x:100, y:25}, {x:100, y:75}, {x:50, y:100}, {x:0, y:75}, {x:0, y:25}]); break;
        case 'octagon': shape = createPolygon([{x:30, y:0}, {x:70, y:0}, {x:100, y:30}, {x:100, y:70}, {x:70, y:100}, {x:30, y:100}, {x:0, y:70}, {x:0, y:30}]); break;
        case 'parallelogram': shape = createPolygon([{x:25, y:0}, {x:125, y:0}, {x:100, y:75}, {x:0, y:75}]); break;
        case 'trapezoid': shape = createPolygon([{x:25, y:0}, {x:75, y:0}, {x:100, y:75}, {x:0, y:75}]); break;

        // --- النجوم والرموز (Vector Paths) ---
        case 'star': 
            shape = createPolygon([{x:50,y:0},{x:61,y:35},{x:98,y:35},{x:68,y:57},{x:79,y:91},{x:50,y:70},{x:21,y:91},{x:32,y:57},{x:2,y:35},{x:39,y:35}]); 
            break;
        case 'star-6': 
            shape = new fabric.Path('M 50 0 L 65 25 L 93 25 L 79 50 L 93 75 L 65 75 L 50 100 L 35 75 L 7 75 L 21 50 L 7 25 L 35 25 Z', commonOpts);
            shape.scale(1.2);
            break;
        case 'heart':
            shape = new fabric.Path('M 50 30 C 50 30 45 0 20 0 C -5 0 -5 35 -5 35 C -5 60 25 80 50 100 C 75 80 105 60 105 35 C 105 35 105 0 80 0 C 55 0 50 30 50 30 Z', commonOpts);
            break;
        case 'shield':
            shape = new fabric.Path('M 10 0 L 90 0 L 100 40 C 100 70 50 100 50 100 C 50 100 0 70 0 40 Z', commonOpts);
            break;
        case 'tag':
            shape = new fabric.Path('M 100 0 L 40 0 L 0 40 L 60 100 L 100 60 Z M 80 20 A 5 5 0 1 0 80 21 Z', commonOpts);
            break;
        case 'bubble':
            shape = new fabric.Path('M 0 0 L 100 0 L 100 70 L 60 70 L 30 100 L 30 70 L 0 70 Z', commonOpts);
            break;
        case 'plus': shape = createPolygon([{x:35,y:0},{x:65,y:0},{x:65,y:35},{x:100,y:35},{x:100,y:65},{x:65,y:65},{x:65,y:100},{x:35,y:100},{x:35,y:65},{x:0,y:65},{x:0,y:35},{x:35,y:35}]); break;
        case 'minus': shape = new fabric.Rect({ ...commonOpts, width: 100, height: 30 }); break;

        // --- الأسهم ---
        case 'arrow-right': shape = createPolygon([{x:0,y:25},{x:50,y:25},{x:50,y:0},{x:100,y:50},{x:50,y:100},{x:50,y:75},{x:0,y:75}]); break;
        case 'arrow-left': shape = createPolygon([{x:100,y:25},{x:50,y:25},{x:50,y:0},{x:0,y:50},{x:50,y:100},{x:50,y:75},{x:100,y:75}]); break;
        case 'arrow-up': shape = createPolygon([{x:25,y:100},{x:25,y:50},{x:0,y:50},{x:50,y:0},{x:100,y:50},{x:75,y:50},{x:75,y:100}]); break;
        case 'arrow-down': shape = createPolygon([{x:25,y:0},{x:25,y:50},{x:0,y:50},{x:50,y:100},{x:100,y:50},{x:75,y:50},{x:75,y:0}]); break;
    }

    if (shape) { 
        canvasEditor.add(shape); 
        canvasEditor.setActiveObject(shape); 
        canvasEditor.renderAll();
    }
};

// ==========================================
// محرك إدراج الصور والـ Vector SVG المتطور
// ==========================================
window.fabricAddImage = (e) => {
    const file = e.target.files[0];
    if(!file) return;
    const reader = new FileReader();

    // السحر هنا: قراءة الـ SVG كـ كود فيكتور (Vector) لضمان عدم التبكسل عند التكبير!
    if (file.type === 'image/svg+xml') {
        reader.onload = function(f) {
            fabric.loadSVGFromString(f.target.result, function(objects, options) {
                // تجميع طبقات الـ SVG ككائن واحد متماسك
                let svgObj = fabric.util.groupSVGElements(objects, options);
                svgObj.set({ left: 559 / 2, top: 793 / 2, originX: 'center', originY: 'center' });
                svgObj.scaleToWidth(150);
                canvasEditor.add(svgObj);
                canvasEditor.setActiveObject(svgObj);
                canvasEditor.renderAll();
            });
        };
        reader.readAsText(file); // نقرأه كنص للـ SVG
    } else {
        // للصور العادية PNG/JPG
        reader.onload = function(f) {
            fabric.Image.fromURL(f.target.result, function(img) {
                img.set({ left: 559 / 2, top: 793 / 2, originX: 'center', originY: 'center' });
                img.scaleToWidth(150); 
                canvasEditor.add(img);
                canvasEditor.setActiveObject(img);
                canvasEditor.renderAll();
            });
        };
        reader.readAsDataURL(file);
    }
    
    // تفريغ الحقل لتتمكن من إضافة نفس الصورة مرتين إذا أردت
    e.target.value = ''; 
};
// ==========================================
// --- محرك طباعة وحساب تقرير الشفت (Z-Report) ---
// ==========================================
window.openShiftReportModal = () => {
    document.getElementById('hamburger-menu').classList.remove('show');
    
    // جلب الوقت الحالي كافتراضي لنهاية الشفت
    let now = new Date();
    document.getElementById('shift-end-time').value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    document.getElementById('shift-start-time').value = "08:00"; // افتراضي بداية الدوام
    
    document.getElementById('modal-shift-report').style.display = 'flex';
};

const AUTO_PRINT_KEY = 'royal_auto_print_v1';

function delayForPrint(ms) {
    return new Promise(resolve => window.setTimeout(resolve, ms));
}

function autoPrintEnabled() {
    const toggle = document.getElementById('auto-print');
    return toggle ? !!toggle.checked : localStorage.getItem(AUTO_PRINT_KEY) !== '0';
}

window.setAutoPrintPreference = (enabled) => {
    try { localStorage.setItem(AUTO_PRINT_KEY, enabled ? '1' : '0'); } catch (_) {}
};

async function prepareDesignerFontsForPrint() {
    if (!window.RoyalRuntime || typeof window.RoyalRuntime.loadDesignerFonts !== 'function') return;
    await Promise.race([
        window.RoyalRuntime.loadDesignerFonts().catch(() => {}),
        delayForPrint(1800)
    ]);
}

async function ensureCanvasFontsLoaded(canvas) {
    if (!document.fonts || typeof document.fonts.load !== 'function') return;
    const requests = [];
    canvas.getObjects().forEach(obj => {
        if (obj.type !== 'i-text' && obj.type !== 'text') return;
        const family = String(obj.fontFamily || 'Cairo').replace(/["']/g, '');
        const style = obj.fontStyle || 'normal';
        const weight = obj.fontWeight || 'normal';
        const size = obj.fontSize || 16;
        requests.push(document.fonts.load(`${style} ${weight} ${size}px "${family}"`, obj.text).catch(() => {}));
    });
    requests.push(document.fonts.ready.catch(() => {}));
    await Promise.race([Promise.all(requests), delayForPrint(2500)]);
}

function printReadinessScript() {
    return `<script>
        window.__royalPrintReady = (async function() {
            const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
            const fontReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
            await Promise.race([fontReady.catch(() => {}), wait(2500)]);
            await Promise.all(Array.from(document.images || []).map(image => {
                if (image.complete) return Promise.resolve();
                if (typeof image.decode === 'function') return image.decode().catch(() => {});
                return new Promise(resolve => {
                    image.addEventListener('load', resolve, { once: true });
                    image.addEventListener('error', resolve, { once: true });
                    setTimeout(resolve, 1500);
                });
            }));
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const wrapper = document.getElementById('smart-table-wrapper');
            const table = document.getElementById('smart-table');
            if (wrapper && table) {
                table.style.transform = '';
                const availableH = wrapper.clientHeight;
                const tableH = table.offsetHeight;
                if (availableH > 0 && tableH > availableH) {
                    table.style.transform = 'scale(' + (availableH / tableH) + ')';
                }
            }
            return true;
        })();
    </script>`;
}

let printFontCSSPromise = null;

function loadPrintFontCSS() {
    if (printFontCSSPromise) return printFontCSSPromise;
    printFontCSSPromise = (async () => {
        const fonts = [
            { file: 'cairo-arabic.woff2', range: 'U+0600-06FF, U+0750-077F, U+0870-0891, U+0897-08E1, U+08E3-08FF, U+200C-200E, U+2010-2011, U+204F, U+2E41, U+FB50-FDFF, U+FE70-FE74, U+FE76-FEFC' },
            { file: 'cairo-latin.woff2', range: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD' }
        ];
        const blocks = [];
        for (const font of fonts) {
            let dataUrl;
            if (typeof require !== 'undefined') {
                const fs = require('fs');
                const path = require('path');
                dataUrl = 'data:font/woff2;base64,' + fs.readFileSync(path.join(__dirname, 'vendor', 'fonts', font.file)).toString('base64');
            } else {
                const response = await fetch(`vendor/fonts/${font.file}`);
                if (!response.ok) throw new Error(`تعذّر تحميل خط الطباعة (${response.status})`);
                const blob = await response.blob();
                dataUrl = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => reject(reader.error);
                    reader.readAsDataURL(blob);
                });
            }
            blocks.push(`@font-face { font-family: 'Cairo'; font-style: normal; font-weight: 400 900; font-display: block; src: url('${dataUrl}') format('woff2'); unicode-range: ${font.range}; }`);
        }
        return blocks.join('\n');
    })().catch(error => {
        printFontCSSPromise = null;
        console.warn('تعذّر تضمين خط الطباعة:', error);
        return '';
    });
    return printFontCSSPromise;
}

async function withPrintFonts(htmlContent) {
    const css = await loadPrintFontCSS();
    if (!css) return htmlContent;
    const style = `<style>${css}</style>`;
    if (/<\/head>/i.test(htmlContent)) return htmlContent.replace(/<\/head>/i, `${style}</head>`);
    return htmlContent.replace(/<html[^>]*>/i, match => `${match}<head>${style}</head>`);
}

async function dispatchSilentPrint(htmlContent) {
    const printableHTML = await withPrintFonts(htmlContent);
    if (typeof require !== 'undefined') {
        const { ipcRenderer } = require('electron');
        const result = await ipcRenderer.invoke('print-silent', printableHTML);
        if (!result || result.success === false) {
            throw new Error(result && result.reason ? result.reason : 'تعذّر إرسال الطباعة إلى الطابعة');
        }
        return true;
    }
    return printViaBrowser(printableHTML);
}

window.printShiftReport = async () => {
    const cashierName = document.getElementById('shift-cashier-name').value || 'كاشير';
    const startTimeStr = document.getElementById('shift-start-time').value;
    const endTimeStr = document.getElementById('shift-end-time').value;

    if (!startTimeStr || !endTimeStr) return window.showAlert('يرجى تحديد وقت استلام وتسليم الشفت', 'warning');

    const savedDesign = localData.settings?.shiftTemplate || localStorage.getItem('royal_shift_template');
    if (!savedDesign) return window.showAlert('يرجى تصميم تقرير الشفت من الاستوديو في لوحة الآدمن أولاً!', 'error');

    let printCanvas;
    try {
        await window.RoyalRuntime.loadFabric();
        await prepareDesignerFontsForPrint();

        const todayDate = getRealTime().date;
        const isTimeInRange = (timestamp) => {
            const dateObj = new Date(timestamp);
            const hour = String(dateObj.getHours()).padStart(2, '0');
            const min = String(dateObj.getMinutes()).padStart(2, '0');
            const timeFormatted = `${hour}:${min}`;
            return timeFormatted >= startTimeStr && timeFormatted <= endTimeStr;
        };

        let tCash = 0, tElec = 0, tExp = 0;
        (localData.invoices || []).forEach(inv => {
            if (inv.date !== todayDate || !isTimeInRange(inv.timestamp)) return;
            if (inv.type === 'active' && inv.customer && inv.customer.paid > 0) tCash += num(inv.customer.paid);
            else if (inv.type === 'cash') tCash += num(inv.total);
            else if (inv.type === 'electronic') tElec += num(inv.total);
            else if (inv.type === 'archived' && inv.customer) tCash += num(inv.customer.paid);
        });

        (localData.expenses || []).forEach(exp => {
            if (exp.date === todayDate && isTimeInRange(exp.timestamp)) tExp += num(exp.amount);
        });

        (localData.payments || []).forEach(pay => {
            if (pay.date !== todayDate || !isTimeInRange(pay.timestamp)) return;
            if (pay.type === 'دفع إلكتروني (متبقي طلب)') tElec += num(pay.amount);
            else if (pay.type === 'إلغاء اشتراك VIP') tCash -= num(pay.amount);
            else tCash += num(pay.amount);
        });

        const hiddenCanvas = document.createElement('canvas');
        hiddenCanvas.id = 'hidden-shift-canvas';
        printCanvas = new fabric.StaticCanvas(hiddenCanvas, { width: 559, height: 793 });
        await new Promise(resolve => printCanvas.loadFromJSON(savedDesign, resolve));

        printCanvas.getObjects().forEach(obj => {
            obj.set({ objectCaching: false });
            if (obj.type !== 'i-text' && obj.type !== 'text') return;
            const oldText = obj.text;
            const newText = oldText
                .replace('[اسم_الكاشير]', cashierName)
                .replace('[بداية_الشفت]', startTimeStr)
                .replace('[نهاية_الشفت]', endTimeStr)
                .replace('[اليوم]', todayDate)
                .replace('[كاش_المبيعات]', tCash.toLocaleString() + ' د.ع')
                .replace('[الكتروني]', tElec.toLocaleString() + ' د.ع')
                .replace('[المصروفات]', tExp.toLocaleString() + ' د.ع')
                .replace('[صافي_الصندوق]', (tCash - tExp).toLocaleString() + ' د.ع');

            if (newText.trim() === '') {
                printCanvas.remove(obj);
            } else if (oldText !== newText) {
                if (obj.textAlign === 'right' && obj.originX !== 'right') {
                    obj.set({ originX: 'right', left: obj.left + (obj.width * obj.scaleX / 2) });
                } else if (obj.textAlign === 'left' && obj.originX !== 'left') {
                    obj.set({ originX: 'left', left: obj.left - (obj.width * obj.scaleX / 2) });
                }
                obj.set('text', newText);
            }
        });

        await ensureCanvasFontsLoaded(printCanvas);
        printCanvas.getObjects().forEach(obj => {
            if (obj.type === 'i-text' || obj.type === 'text') {
                obj.initDimensions();
                obj.setCoords();
            }
        });
        printCanvas.renderAll();
        const backgroundImg = printCanvas.toDataURL({ format: 'png', multiplier: 4 });

        const finalHTML = `<!DOCTYPE html>
        <html lang="ar" dir="rtl">
        <head>
            <meta charset="UTF-8">
            <style>
                @page { size: A5; margin: 0; }
                body { margin: 0; padding: 0; width: 148mm; height: 210mm; position: relative; overflow: hidden; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
                .designer-bg { position: absolute; inset: 0; display: flex; justify-content: center; align-items: center; z-index: -1; }
            </style>
        </head>
        <body>
            <div class="designer-bg"><img src="${backgroundImg}" style="width:94%;height:94%;object-fit:contain;"></div>
            ${printReadinessScript()}
        </body>
        </html>`;

        document.getElementById('modal-shift-report').style.display = 'none';
        window.showAlert('جاري تجهيز وطباعة تقرير الشفت...', 'warning');
        await dispatchSilentPrint(finalHTML);
        window.showAlert('تم إرسال تقرير الشفت إلى الطباعة.', 'success');
    } catch (error) {
        console.error('Shift report printing failed:', error);
        window.showAlert('تعذّر طباعة تقرير الشفت. يرجى التحقق من الطابعة وإعادة المحاولة.', 'error');
    } finally {
        if (printCanvas) printCanvas.dispose();
    }
};

// =========================================================
// --- الطباعة داخل المتصفح (PWA/آيفون) عبر إطار مطابق لمقاس A5 ---
// =========================================================
function printViaBrowser(htmlContent) {
    return new Promise((resolve, reject) => {
        let frame;
        let dispatched = false;
        const cleanup = () => {
            if (frame && frame.parentNode) frame.parentNode.removeChild(frame);
        };
        try {
            frame = document.createElement('iframe');
            frame.setAttribute('aria-hidden', 'true');
            frame.style.cssText = 'position:absolute;top:-9999px;left:-9999px;width:559px;height:793px;border:0;';
            document.body.appendChild(frame);

            const doc = frame.contentWindow.document;
            doc.open();
            doc.write(htmlContent);
            doc.close();

            const dispatch = async () => {
                if (dispatched) return;
                dispatched = true;
                try {
                    const ready = frame.contentWindow.__royalPrintReady;
                    if (ready && typeof ready.then === 'function') {
                        await Promise.race([ready, delayForPrint(6000)]);
                    }
                    frame.contentWindow.focus();
                    frame.contentWindow.print();
                    resolve(true);
                } catch (error) {
                    window.showAlert('تعذّر إرسال الطباعة لهذا المتصفح!', 'error');
                    reject(error);
                } finally {
                    window.setTimeout(cleanup, 2500);
                }
            };

            window.setTimeout(dispatch, 100);
        } catch (error) {
            cleanup();
            window.showAlert('متصفحك لا يسمح بفتح نافذة الطباعة!', 'error');
            reject(error);
        }
    });
}

// =========================================================
// --- محرك الطباعة الذكي (يدمج التصميم مع البيانات الحية) ---
// =========================================================
window.printInvoice = async (invoice) => {
    if (!invoice) return window.showAlert('لا توجد فاتورة متاحة للطباعة.', 'error');

    const savedDesign = localData.settings?.invoiceTemplate || localStorage.getItem('royal_fabric_template');
    if (!savedDesign) return window.showAlert('يرجى تصميم فاتورة أولاً من لوحة الآدمن!', 'error');

    let printCanvas;
    try {
        await window.RoyalRuntime.loadFabric();
        await prepareDesignerFontsForPrint();

        let tableAnchorY = 300;
        let tableBottomY = 550;
        const custName = invoice.customer ? invoice.customer.name : 'عميل نقدي';
        const custPhone = invoice.customer && invoice.customer.phone ? invoice.customer.phone : '---';
        const pickupStr = invoice.customer && invoice.customer.pickupDate
            ? `${invoice.customer.pickupDate} ${invoice.customer.pickupTime || ''}`
            : 'غير محدد';
        const notesStr = invoice.notes ? invoice.notes : '';
        const dailyNum = invoice.dailyNumber ? invoice.dailyNumber.toString().padStart(4, '0') : String(invoice.id || '').slice(-4);
        const formattedTime = new Date(invoice.timestamp).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
        const totalStr = money(invoice.total) + ' د.ع';
        const deposit = money(invoice.customer ? invoice.customer.paid : 0) + ' د.ع';
        const remaining = money(invoice.customer ? invoice.customer.remaining : invoice.total) + ' د.ع';
        const discountVal = num(invoice.discount);
        const discountStr = discountVal > 0 ? `الخصم: ${discountVal.toLocaleString()} د.ع` : '';

        const hiddenCanvas = document.createElement('canvas');
        hiddenCanvas.id = 'hidden-print-canvas';
        printCanvas = new fabric.StaticCanvas(hiddenCanvas, { width: 559, height: 793 });
        await new Promise(resolve => printCanvas.loadFromJSON(savedDesign, resolve));

        printCanvas.getObjects().forEach(obj => {
            obj.set({ objectCaching: false });
            if (obj.type !== 'i-text' && obj.type !== 'text') return;
            if (obj.text.includes('[بداية_الجدول]')) {
                tableAnchorY = obj.top;
                printCanvas.remove(obj);
                return;
            }
            if (obj.text.includes('[نهاية_الجدول]')) {
                tableBottomY = obj.top;
                printCanvas.remove(obj);
                return;
            }

            const oldText = obj.text;
            let newText = oldText
                .replace('[اسم_الزبون]', custName)
                .replace('[رقم_الهاتف]', custPhone)
                .replace('[رقم_الطلب]', dailyNum)
                .replace('[اليوم]', invoice.date)
                .replace('[الوقت]', formattedTime)
                .replace('[موعد_الاستلام]', pickupStr)
                .replace('[المجموع]', totalStr)
                .replace('[العربون]', deposit)
                .replace('[المتبقي]', remaining)
                .replace('[الملاحظات]', notesStr);

            if (newText.includes('[الخصم_ان_وجد]')) {
                newText = discountVal > 0
                    ? newText.replace('[الخصم_ان_وجد]', discountStr)
                    : newText.replace('[الخصم_ان_وجد]', '');
            }

            if (newText.trim() === '') {
                printCanvas.remove(obj);
            } else if (oldText !== newText) {
                if (obj.textAlign === 'right' && obj.originX !== 'right') {
                    obj.set({ originX: 'right', left: obj.left + (obj.width * obj.scaleX / 2) });
                } else if (obj.textAlign === 'left' && obj.originX !== 'left') {
                    obj.set({ originX: 'left', left: obj.left - (obj.width * obj.scaleX / 2) });
                }
                obj.set('text', newText);
            }
        });

        await ensureCanvasFontsLoaded(printCanvas);
        printCanvas.getObjects().forEach(obj => {
            if (obj.type === 'i-text' || obj.type === 'text') {
                obj.initDimensions();
                obj.setCoords();
            }
        });

        const availableHeight = Math.max(50, tableBottomY - tableAnchorY);
        printCanvas.renderAll();
        const backgroundImg = printCanvas.toDataURL({ format: 'png', multiplier: 4 });
        const itemsRows = asList(invoice.items).map((item, index) => `
            <tr>
                <td>${String(index + 1).padStart(2, '0')}</td>
                <td style="text-align:right;padding-right:15px;">${window.escapeHTML(item.name)}</td>
                <td>${window.escapeHTML(item.serviceName)}</td>
                <td>${money(item.price)}</td>
                <td style="font-weight:bold;">${num(item.qty)}</td>
                <td style="font-weight:700;">${money(num(item.price) * num(item.qty))}</td>
            </tr>`).join('');

        const finalHTML = `<!DOCTYPE html>
        <html lang="ar" dir="rtl">
        <head>
            <meta charset="UTF-8">
            <style>
                @page { size: A5; margin: 0; }
                body { margin: 0; padding: 0; width: 148mm; height: 210mm; position: relative; overflow: hidden; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
                .designer-bg { position: absolute; inset: 0; display: flex; justify-content: center; align-items: center; z-index: -1; }
                #smart-table-wrapper { position: absolute; left: 10mm; right: 10mm; top: ${tableAnchorY}px; height: ${availableHeight}px; z-index: 10; display: flex; flex-direction: column; align-items: center; justify-content: flex-start; }
                #smart-table { width: 100%; border-collapse: separate; border-spacing: 3px 6px; font-family: 'Cairo', Tahoma, serif; font-size: 17px; color: #000; transform-origin: top center; }
                #smart-table th, #smart-table td { border: 1px solid #000; border-radius: 8px; padding: 5px 4px; text-align: center; }
                #smart-table th { background-color: #a0a0a0; font-weight: 700; font-size: 18px; }
                #smart-table td { background-color: #f4f4f4; }
            </style>
        </head>
        <body>
            <div class="designer-bg"><img src="${backgroundImg}" style="width:94%;height:94%;object-fit:contain;"></div>
            <div id="smart-table-wrapper">
                <table id="smart-table">
                    <thead><tr>
                        <th style="width:5%;">ت</th>
                        <th style="width:30%;text-align:right;padding-right:15px;">اسم القطعة</th>
                        <th style="width:22%;">نوع الخدمة</th>
                        <th style="width:13%;">السعر</th>
                        <th style="width:10%;">العدد</th>
                        <th style="width:20%;">المجموع</th>
                    </tr></thead>
                    <tbody>${itemsRows}</tbody>
                </table>
            </div>
            ${printReadinessScript()}
        </body>
        </html>`;

        await dispatchSilentPrint(finalHTML);
        return true;
    } catch (error) {
        console.error('Invoice rendering failed:', error);
        window.showAlert('تعذّر تجهيز الفاتورة للطباعة. يرجى التحقق من الطابعة وإعادة المحاولة.', 'error');
        throw error;
    } finally {
        if (printCanvas) printCanvas.dispose();
    }
};

// ==========================================
// --- نظام التحديثات الهوائية التلقائية (OTA) ---
// ==========================================
window.startOtaUpdate = () => {
    document.getElementById('ota-update-msg').innerText = "جاري تحميل وتثبيت التحديث... يرجى عدم إغلاق النظام أو إطفاء اللابتوب.";
    const btn = document.querySelector('#modal-ota-update .btn-confirm');
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جاري التحديث...';
    btn.disabled = true;
    
    // محاكاة مؤقتة لعملية التحديث (في مرحلة Electron سنربطها بـ Auto-Updater)
    setTimeout(() => {
        window.location.reload(); 
    }, 4000);
};

// ==========================================
// --- نظام الاشتراكات (VIP Packages) ---
// ==========================================
const VIP_PACKAGES = [
    { id: 'bronze', name: 'البرونزية', pay: 35000, value: 50000, icon: 'fa-medal', css: 'pkg-bronze' },
    { id: 'silver', name: 'الفضية', pay: 50000, value: 70000, icon: 'fa-award', css: 'pkg-silver' },
    { id: 'gold', name: 'الذهبية', pay: 75000, value: 100000, icon: 'fa-trophy', css: 'pkg-gold' },
    { id: 'diamond', name: 'الماسية', pay: 100000, value: 140000, icon: 'fa-gem', css: 'pkg-diamond' }
];

window.renderPackages = () => {
    const container = document.getElementById('packages-container');
    if(!container) return;
    // البنية ثابتة (VIP_PACKAGES) — نبني النص مرة واحدة ثم نلصقه مرة واحدة بدل
    // += داخل الحلقة التي تعيد تحليل المحتوى مع كل فئة.
    container.innerHTML = VIP_PACKAGES.map(pkg => `
        <div class="package-card ${pkg.css}" onclick="window.openBuySubModal('${pkg.id}')">
            <i class="fa-solid ${pkg.icon}"></i>
            <div class="package-title">الفئة ${pkg.name}</div>
            <div class="package-details">ادفع ${pkg.pay.toLocaleString()} د.ع<br>واحصل على رصيد ${pkg.value.toLocaleString()} د.ع</div>
        </div>`).join('');
};

window.openBuySubModal = (pkgId) => {
    const pkg = VIP_PACKAGES.find(p => p.id === pkgId);
    document.getElementById('buy-sub-title').innerHTML = `<i class="fa-solid ${pkg.icon}"></i> تفعيل الفئة ${pkg.name} (${pkg.pay.toLocaleString()} د.ع)`;
    document.getElementById('sub-package-id').value = pkg.id;
    document.getElementById('sub-customer-name').value = '';
    document.getElementById('sub-customer-phone').value = '';
    
    let now = new Date();
    document.getElementById('sub-date').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    
    document.getElementById('sub-autocomplete-list').style.display = 'none';
    document.getElementById('modal-buy-sub').style.display = 'flex';
};

// التدخل الجراحي: فصل زبائن الـ VIP في البحث
window.filterCustomerNames = (val) => {
    const list = document.getElementById('sub-autocomplete-list');
    list.innerHTML = '';
    if(!val) { list.style.display = 'none'; return; }
    
    let uniqueCustomers = [];
    (localData.subscriptions || []).forEach(s => {
        if(!uniqueCustomers.find(c => c.name === s.customerName)) uniqueCustomers.push({name: s.customerName, phone: s.customerPhone});
    });

    let matches = uniqueCustomers.filter(c => c.name.includes(val));
    if(matches.length > 0) {
        matches.forEach(c => {
            let div = document.createElement('div');
            div.className = 'autocomplete-item';
            div.innerText = c.name;
            div.onclick = () => {
                document.getElementById('sub-customer-name').value = c.name;
                document.getElementById('sub-customer-phone').value = c.phone || '';
                list.style.display = 'none';
            };
            list.appendChild(div);
        });
        list.style.display = 'block';
    } else {
        list.style.display = 'none'; // السماح بإدخال اسم جديد بحرية
    }
};

window.confirmBuySub = () => {
    const pkgId = document.getElementById('sub-package-id').value;
    const name = document.getElementById('sub-customer-name').value.trim();
    const phone = document.getElementById('sub-customer-phone').value.trim();
    const customDate = document.getElementById('sub-date')?.value || getRealTime().date; 

    if(!name) return window.showAlert('يرجى إدخال اسم الزبون', 'warning');

    const pkg = VIP_PACKAGES.find(p => p.id === pkgId);
    const realT = getRealTime();
    const existingSubIndex = (localData.subscriptions || []).findIndex(s => s.customerName === name);
    
    let subId, actionType, payAmount, logMsg, sub;

    if (existingSubIndex > -1) {
        return window.showAlert('الزبون مشترك بالفعل! يرجى استخدام زر التعديل لترقية فئته.', 'warning');
    } else {
        actionType = 'اشتراك VIP';
        payAmount = pkg.pay;
        subId = 'SUB-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
        sub = {
            id: subId, timestamp: realT.timestamp, date: customDate, time: realT.time,
            customerName: name, customerPhone: phone, packageId: pkg.id, packageName: pkg.name,
            paidAmount: pkg.pay, totalValue: pkg.value, consumedAmount: 0, invoices: []
        };
        if(!localData.subscriptions) localData.subscriptions = [];
        localData.subscriptions.push(sub);
        logMsg = `تفعيل الفئة ${pkg.name} للزبون ${name}`;
    }

    const paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
    const newPayment = {
        id: paymentId, timestamp: realT.timestamp, time: realT.time, date: customDate,
        type: actionType, amount: payAmount, details: logMsg
    };
    if(!localData.payments) localData.payments = [];
    localData.payments.push(newPayment);

    // الرفع الجراحي الفوري (بدون تأخير أو استيراد بطيء)
    set(ref(database, 'royal_data/payments/' + paymentId), newPayment);
    set(ref(database, 'royal_data/subscriptions/' + subId), sub);
    
    window.recalculateDailySales();
    updateUI();
    if(window.renderCashierSubs) window.renderCashierSubs();
    if(window.renderAdminSubs) window.renderAdminSubs();

    window.logAction(actionType, logMsg, payAmount, { customerName: name, pkgName: pkg.name });
    window.closeModals();
    window.showAlert(logMsg, 'success');
};
// إدارة الاشتراكات للكاشير
window.openCashierSubs = () => {
    window.renderCashierSubs();
    document.getElementById('modal-cashier-subs').style.display = 'flex';
};

window.renderCashierSubs = () => {
    const tbody = document.getElementById('cashier-subs-body');
    if (!tbody) return;

    const filterText = String(document.getElementById('cashier-sub-search')?.value || '').toLowerCase();
    const sorted = [...(localData.subscriptions || [])].sort((a, b) => num(a.timestamp) - num(b.timestamp));
    const rows = [];

    sorted.forEach(sub => {
        const customerName = String(sub.customerName || '');
        const customerPhone = String(sub.customerPhone || '');
        if (filterText && !customerName.toLowerCase().includes(filterText) && !customerPhone.includes(filterText)) return;

        const remaining = Math.max(0, num(sub.totalValue) - num(sub.consumedAmount));
        rows.push(`<tr>
            <td style="font-weight:900;">${rows.length + 1}</td>
            <td style="font-weight:bold;">${window.escapeHTML(customerName)}</td>
            <td>${window.escapeHTML(customerPhone || '-')}</td>
            <td><span style="background:var(--dark-gray); padding:3px 6px; border-radius:4px; border:1px solid var(--gold);">${window.escapeHTML(sub.packageName || '-')}</span></td>
            <td style="color:var(--green-success); font-weight:bold;">${num(sub.paidAmount).toLocaleString()}</td>
            <td style="color:var(--gold); font-weight:bold; font-size:16px;">${remaining.toLocaleString()}</td>
            <td style="white-space:nowrap;">
                <button class="top-bar-btn" style="padding:4px 8px; font-size:12px; color:#f39c12; border-color:#f39c12; margin-left:5px;" onclick="window.openEditSubModal(${window.escapeJS(sub.id)})">تعديل</button>
                <button class="top-bar-btn" style="padding:4px 8px; font-size:12px; color:var(--green-success); border-color:var(--green-success); margin-left:5px;" onclick="window.renewSub(${window.escapeJS(sub.id)})">تجديد</button>
                <button class="top-bar-btn" style="padding:4px 8px; font-size:12px; color:var(--red-danger); border-color:var(--red-danger);" onclick="window.confirmDeleteSubWarning(${window.escapeJS(sub.id)})">حذف</button>
            </td>
        </tr>`);
    });

    renderRows(tbody, rows.length ? rows : ['<tr><td colspan="7" style="text-align:center; color:var(--text-gray);">لا توجد اشتراكات مطابقة</td></tr>']);
};

window.openEditSubModal = (subId) => {
    const sub = localData.subscriptions.find(s => s.id === subId);
    if(!sub) return;

    document.getElementById('edit-sub-id').value = sub.id;
    document.getElementById('edit-sub-name').value = sub.customerName;
    document.getElementById('edit-sub-phone').value = sub.customerPhone || '';

    const select = document.getElementById('edit-sub-package');
    // إضافة الفئات المتاحة (يسمح بالبقاء على نفس الفئة أو الترقية لفئة أعلى)
    const pkgOpts = [];
    VIP_PACKAGES.forEach(pkg => {
        if (pkg.id === sub.packageId || pkg.pay > sub.paidAmount) {
            let isSelected = pkg.id === sub.packageId ? 'selected' : '';
            pkgOpts.push(`<option value="${pkg.id}" data-pay="${pkg.pay}" ${isSelected}>${pkg.name} (${pkg.pay.toLocaleString()} د.ع)</option>`);
        }
    });
    select.innerHTML = pkgOpts.join('');

    // نظام الكشف المحاسبي الحي أثناء تغيير الفئة (يظهر الفرق المالي)
    select.onchange = () => {
        let selectedOption = select.options[select.selectedIndex];
        let newPay = parseFloat(selectedOption.getAttribute('data-pay'));
        let diff = newPay - sub.paidAmount;
        let warningDiv = document.getElementById('edit-sub-upgrade-warning');
        if (diff > 0) {
            document.getElementById('edit-sub-diff').innerText = diff.toLocaleString();
            warningDiv.style.display = 'block';
        } else {
            warningDiv.style.display = 'none';
        }
    };
    select.onchange(); 

    // تعبئة قسم الرصيد المتبقي (تعديل يدوي بالرفع/الخفض)
    const curRemaining = Math.max(0, num(sub.totalValue) - num(sub.consumedAmount));
    const balNow = document.getElementById('edit-sub-balance-now');
    const balMax = document.getElementById('edit-sub-balance-max');
    const balInput = document.getElementById('edit-sub-balance-input');
    if (balNow) balNow.innerText = curRemaining.toLocaleString();
    if (balMax) balMax.innerText = Math.max(0, num(sub.totalValue)).toLocaleString();
    if (balInput) { balInput.max = String(Math.max(0, num(sub.totalValue))); balInput.value = String(curRemaining); }

    window.closeModals();
    document.getElementById('modal-edit-sub').style.display = 'flex';
};

window.saveEditedSub = () => {
    const subId = document.getElementById('edit-sub-id').value;
    const subIndex = localData.subscriptions.findIndex(s => s.id === subId);
    if(subIndex === -1) return;
    
    let sub = localData.subscriptions[subIndex];
    const newName = document.getElementById('edit-sub-name').value.trim();
    const newPhone = document.getElementById('edit-sub-phone').value.trim();
    const newPkgId = document.getElementById('edit-sub-package').value;
    
    if(!newName) return window.showAlert('يرجى إدخال اسم الزبون', 'warning');

    let newPkg = VIP_PACKAGES.find(p => p.id === newPkgId);
    let diff = newPkg.pay - sub.paidAmount;

    let logMsg = `تعديل معلومات المشترك: ${newName}`;
    let actionType = 'تعديل VIP';
    let paymentId = null;
    let newPayment = null;
    let balanceChanged = false, balanceDelta = 0;

    if (diff > 0) {
        actionType = 'ترقية VIP';
        logMsg = `ترقية باقة الزبون ${newName} إلى ${newPkg.name} (دفع الفرق كاش: ${diff.toLocaleString()})`;
        
        sub.packageId = newPkg.id;
        sub.packageName = newPkg.name;
        sub.paidAmount = newPkg.pay;
        sub.totalValue = newPkg.value; 
        
        const realT = getRealTime();
        paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
        newPayment = {
            id: paymentId, timestamp: realT.timestamp, time: realT.time, date: realT.date,
            type: actionType, amount: diff, details: logMsg
        };
        if(!localData.payments) localData.payments = [];
        localData.payments.push(newPayment);
    }

    sub.customerName = newName;
    sub.customerPhone = newPhone;

    // تعديل الرصيد المتبقي يدوياً (رفع/خفض). المصدر الحقيقي للرصيد هو consumedAmount:
    // الرصيد = قيمة الباقة - المستهلك. نثبّت القيمة ضمن [0, قيمة الباقة] حتى لا ينشأ رصيد سالب أو يتجاوز السقف.
    const balInputEl = document.getElementById('edit-sub-balance-input');
    const totalVal = Math.max(0, num(sub.totalValue));
    const oldRemaining = Math.max(0, totalVal - num(sub.consumedAmount));
    if (balInputEl && String(balInputEl.value).trim() !== '') {
        const wanted = Math.min(Math.max(0, num(balInputEl.value)), totalVal);
        if (wanted !== oldRemaining) {
            sub.consumedAmount = Math.max(0, totalVal - wanted);
            balanceChanged = true;
            balanceDelta = wanted - oldRemaining;
            logMsg += ` | تعديل الرصيد المتبقي: ${oldRemaining.toLocaleString()} ← ${wanted.toLocaleString()} د.ع`;
        }
    }

    // تحديث وتعديل مباشر في السحابة
    update(ref(database, 'royal_data/subscriptions/' + subId), sub);
    if(paymentId && newPayment) {
        set(ref(database, 'royal_data/payments/' + paymentId), newPayment);
    }
    
    if (diff > 0) {
        window.recalculateDailySales();
        updateUI();
    }
    window.renderCashierSubs();
    if(window.renderAdminSubs) window.renderAdminSubs();
    document.getElementById('modal-edit-sub').style.display = 'none';
    window.showAlert('تم حفظ التعديلات بنجاح!', 'success');
    window.logAction(actionType, logMsg, diff > 0 ? diff : 0, { sub: sub });
};

window.renewSub = (subId) => {
    const sub = localData.subscriptions.find(s => s.id === subId);
    if(!sub) return;
    window.showConfirm(`هل تريد تجديد اشتراك ${sub.customerName} بنفس الفئة (${sub.packageName})؟ سيتم إضافة ${sub.paidAmount.toLocaleString()} د.ع للصندوق.`, () => {
        const realT = getRealTime();
        sub.timestamp = realT.timestamp; sub.date = realT.date; sub.time = realT.time;
        sub.consumedAmount = 0; sub.invoices = [];
        
        const paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
        const newPayment = { id: paymentId, timestamp: realT.timestamp, time: realT.time, date: realT.date, type: 'تجديد VIP', amount: num(sub.paidAmount), details: `تجديد باقة ${sub.packageName} للزبون ${sub.customerName}` };
        if(!localData.payments) localData.payments = []; localData.payments.push(newPayment);
        
        set(ref(database, 'royal_data/payments/' + paymentId), newPayment);
        update(ref(database, 'royal_data/subscriptions/' + subId), sub);
        
        window.logAction('تجديد VIP', newPayment.details, num(sub.paidAmount), sub);
        window.recalculateDailySales();
        saveDataToCloud(); window.renderCashierSubs();
        if(window.renderAdminSubs) window.renderAdminSubs();
        window.showAlert('تم التجديد!', 'success');
    });
};

// التدخل الجراحي: حساب وإظهار البونص مقابل رأس المال بوضوح للكاشير
window.confirmDeleteSubWarning = (subId) => {
    const sub = localData.subscriptions.find(s => s.id === subId);
    if(!sub) return;
    
    const paidAmount = num(sub.paidAmount);
    const consumedAmount = num(sub.consumedAmount);
    const refundable = Math.max(0, paidAmount - consumedAmount);
    const bonusAmount = Math.max(0, num(sub.totalValue) - paidAmount);
    const safeCustomerName = window.escapeHTML(sub.customerName || '-');
    
    let details = `<p style="font-size:16px;">الزبون: <strong style="color:var(--text-white);">${safeCustomerName}</strong></p>
                   <p>رأس المال المدفوع: <strong style="color:var(--green-success);">${paidAmount.toLocaleString()} د.ع</strong></p>
                   <p>المبلغ المستهلك (المكوي): <strong style="color:var(--gold);">${consumedAmount.toLocaleString()} د.ع</strong></p>
                   <hr style="border:1px dashed #444; margin:10px 0;">`;
    
    if(refundable > 0) {
        details += `<p style="color:var(--red-danger); font-size:18px;">المبلغ الواجب إرجاعه للزبون: <strong>${refundable.toLocaleString()} د.ع</strong></p>
                    <p style="font-size:13px; color:var(--text-gray); text-align:right;">(المعادلة: رأس المال - المستهلك. البونص المجاني وقدره ${bonusAmount.toLocaleString()} د.ع يُلغى ولا يُعوض، وسيتم خصم الـ ${refundable.toLocaleString()} من صندوق المكوى).</p>`;
    } else {
        details += `<p style="color:var(--red-danger); font-size:18px;">المبلغ الواجب إرجاعه: <strong>0 د.ع</strong></p>
                    <p style="font-size:13px; color:var(--text-gray); text-align:right;">(لقد استهلك الزبون ${consumedAmount.toLocaleString()} د.ع، وهذا يتجاوز رأس ماله المدفوع. المتبقي لديه هو من البونص المجاني ولا يُسترد لحماية المكوى).</p>`;
    }
    
    document.getElementById('delete-sub-math-details').innerHTML = details;
    document.getElementById('delete-sub-id').value = sub.id;
    
    document.getElementById('modal-cashier-subs').style.display = 'none';
    document.getElementById('modal-delete-sub-warning').style.display = 'flex';
};

window.executeSubDelete = () => {
    const subId = document.getElementById('delete-sub-id').value;
    const subIndex = localData.subscriptions.findIndex(s => s.id === subId);
    if(subIndex === -1) return;
    const sub = localData.subscriptions[subIndex];
    
    const refundable = Math.max(0, num(sub.paidAmount) - num(sub.consumedAmount));
    
    const realT = getRealTime();
    let paymentId = null, newPayment = null;
    
    if(refundable > 0) {
        paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
        newPayment = { id: paymentId, timestamp: realT.timestamp, time: realT.time, date: realT.date, type: 'إلغاء اشتراك VIP', amount: refundable, details: `إرجاع مبلغ اشتراك ${sub.customerName}` };
        if(!localData.payments) localData.payments = []; 
        localData.payments.push(newPayment);
    }
    
    window.logAction('إلغاء اشتراك VIP', `حذف اشتراك ${sub.customerName} (المبلغ المُرجع: ${refundable})`, refundable, sub);
    localData.subscriptions.splice(subIndex, 1);
    
    // إعدام فوري من قاعدة البيانات بدون تأخير
    remove(ref(database, 'royal_data/subscriptions/' + subId)); 
    
    if (refundable > 0 && paymentId && newPayment) {
        set(ref(database, 'royal_data/payments/' + paymentId), newPayment);
    }
    
    window.recalculateDailySales();
    updateUI();
    if(window.renderCashierSubs) window.renderCashierSubs();
    if(window.renderAdminSubs) window.renderAdminSubs();
    if(isAdminActive()) window.updateAdminDashboard();
    
    document.getElementById('modal-delete-sub-warning').style.display = 'none'; 
    window.openCashierSubs();
    window.showAlert('تم الحذف النهائي بنجاح!', 'success');
};
// الدفع المختلط (اشتراك + كاش)
window.openPickupSubscription = () => {
    const select = document.getElementById('pay-sub-select');
    select.innerHTML = '<option value="" disabled selected>-- اختر المشترك لسحب الرصيد --</option>';
    
    let hasActive = false;
    const subOpts = [];
    (localData.subscriptions || []).forEach(sub => {
        const remaining = Math.max(0, num(sub.totalValue) - num(sub.consumedAmount));
        if(remaining > 0) {
            subOpts.push(`<option value="${window.escapeHTML(sub.id)}">${window.escapeHTML(sub.customerName || '-')} - المتبقي: ${remaining.toLocaleString()} د.ع</option>`);
            hasActive = true;
        }
    });
    select.innerHTML += subOpts.join('');
    
    if(!hasActive) return window.showAlert('لا يوجد مشتركون لديهم رصيد متاح حالياً.', 'warning');
    
    document.getElementById('pay-sub-details').style.display = 'none';
    document.getElementById('modal-pickup-payment').style.display = 'none';
    document.getElementById('modal-pay-via-sub').style.display = 'flex';
};

window.calculateSubPayment = () => {
    const subId = document.getElementById('pay-sub-select').value;
    const sub = localData.subscriptions.find(s => s.id === subId);
    const inv = localData.invoices.find(i => i.id === pendingPickupId);
    if(!sub || !inv) return;
    
    const invRemainingToPay = num(inv.customer ? inv.customer.remaining : inv.total);
    const subBalance = Math.max(0, num(sub.totalValue) - num(sub.consumedAmount));
    
    const deductAmount = Math.min(invRemainingToPay, subBalance);
    const cashAmount = invRemainingToPay - deductAmount;
    
    document.getElementById('pay-sub-total').innerText = invRemainingToPay.toLocaleString();
    document.getElementById('pay-sub-balance').innerText = subBalance.toLocaleString();
    document.getElementById('pay-sub-deduct').innerText = deductAmount.toLocaleString();
    document.getElementById('pay-sub-cash').innerText = cashAmount.toLocaleString();
    
    document.getElementById('pay-sub-cash-row').style.display = cashAmount > 0 ? 'block' : 'none';
    document.getElementById('pay-sub-details').style.display = 'block';
};

window.confirmSubPayment = () => {
    const subId = document.getElementById('pay-sub-select').value;
    const sub = (localData.subscriptions || []).find(s => s.id === subId);
    const inv = localData.invoices.find(i => i.id === pendingPickupId);
    if(!subId) return window.showAlert('اختر اسم الزبون المشترك من القائمة أولاً.', 'warning');
    if(!sub || !inv) return window.showAlert('لم أعد العثور على الطلب أو الباقة، حدّث الصفحة.', 'error');
    
    const invRemainingToPay = num(inv.customer ? inv.customer.remaining : inv.total);
    const subBalance = Math.max(0, num(sub.totalValue) - num(sub.consumedAmount));
    
    const deductAmount = Math.min(invRemainingToPay, subBalance);
    const cashAmount = invRemainingToPay - deductAmount;
    
    // التنبيه الشديد في حالة نفاذ بطاقة الزبون وحاجته لدفع كاش متبقي
    if (cashAmount > 0) {
        window.showConfirm(`تنبيه شديد للكاشير ⚠️\n\nرصيد الباقة لا يكفي لتسديد كامل الفاتورة.\nتم خصم (${deductAmount.toLocaleString()} د.ع) من رصيد الباقة.\n\nيجب عليك استلام مبلغ (${cashAmount.toLocaleString()} د.ع) نقداً من الزبون الآن!\n\nهل استلمت المبلغ الكاش؟`, () => {
            window.executeSubPaymentFinal(subId, sub, inv, deductAmount, cashAmount);
        }, 'تأكيد استلام الكاش', 'نعم، استلمت المبلغ');
    } else {
        // الرصيد كافٍ ولا يوجد دفع كاش
        window.executeSubPaymentFinal(subId, sub, inv, deductAmount, cashAmount);
    }
};

window.executeSubPaymentFinal = (subId, sub, inv, deductAmount, cashAmount) => {
    const invoiceIndex = (localData.invoices || []).findIndex(item => item.id === inv?.id);
    const subIndex = (localData.subscriptions || []).findIndex(item => item.id === subId);
    if (invoiceIndex === -1 || subIndex === -1) return window.showAlert('لم أعد العثور على الطلب أو الباقة، حدّث الصفحة.', 'error');

    const invoice = localData.invoices[invoiceIndex];
    const subscription = localData.subscriptions[subIndex];
    if (invoice.type === 'archived') return window.showAlert('تم تسوية هذا الطلب مسبقاً.', 'warning');

    const remainingToPay = num(invoice.customer?.remaining);
    const currentBalance = Math.max(0, num(subscription.totalValue) - num(subscription.consumedAmount));
    const currentDeduction = Math.min(remainingToPay, currentBalance);
    const currentCash = Math.max(0, remainingToPay - currentDeduction);
    if (currentCash > num(cashAmount) + 0.001) return window.showAlert('تغيّر رصيد الباقة، أعد فتح نافذة الدفع للتأكيد.', 'warning');
    if (remainingToPay <= 0) return window.showAlert('لا يوجد مبلغ متبقٍ على الطلب.', 'warning');

    subscription.consumedAmount = num(subscription.consumedAmount) + currentDeduction;
    if (!Array.isArray(subscription.invoices)) subscription.invoices = [];
    subscription.invoices.push({ id: invoice.id, date: invoice.date, deducted: currentDeduction, cash: currentCash });

    invoice.type = 'archived';
    invoice.subscriptionId = subscription.id;
    invoice.paymentType = currentCash > 0 ? 'mixed' : 'subscription';
    invoice.customer = invoice.customer || {};
    invoice.customer.remainingPaid = num(invoice.customer.remainingPaid) + currentCash;
    invoice.customer.subDeducted = num(invoice.customer.subDeducted) + currentDeduction;
    invoice.customer.remaining = 0;
    const remainingBalText = Math.max(0, num(subscription.totalValue) - num(subscription.consumedAmount)).toLocaleString();
    invoice.notes = (invoice.notes ? invoice.notes + ' | ' : '') + `💳 دُفعت عبر فئة VIP (خُصم ${currentDeduction.toLocaleString()} د.ع). المتبقي من الباقة: ${remainingBalText} د.ع.` + (currentCash > 0 ? ` (المتبقي دُفع كاش: ${currentCash.toLocaleString()} د.ع)` : '');

    const realT = getRealTime();
    let paymentId = null, newPayment = null;
    if (currentCash > 0) {
        paymentId = 'PAY-' + realT.timestamp + '-' + Math.random().toString(36).slice(2, 7);
        newPayment = {
            id: paymentId,
            timestamp: realT.timestamp,
            time: realT.time,
            date: realT.date,
            invoiceId: invoice.id,
            type: 'دفع مختلط (VIP + كاش)',
            amount: currentCash,
            details: `متبقي فاتورة ${invoice.dailyNumber || invoice.id} للزبون ${subscription.customerName}`
        };
        if (!localData.payments) localData.payments = [];
        localData.payments.push(newPayment);
    }

    update(ref(database, 'royal_data/invoices/' + invoice.id), {
        type: invoice.type,
        subscriptionId: invoice.subscriptionId,
        paymentType: invoice.paymentType,
        customer: invoice.customer,
        notes: invoice.notes
    });
    update(ref(database, 'royal_data/subscriptions/' + subscription.id), {
        consumedAmount: subscription.consumedAmount,
        invoices: subscription.invoices
    });
    if (paymentId && newPayment) set(ref(database, 'royal_data/payments/' + paymentId), newPayment);

    window.recalculateDailySales();
    updateUI();
    if (window.renderCashierSubs) window.renderCashierSubs();
    if (window.renderAdminSubs) window.renderAdminSubs();

    window.logAction('تسليم طلب (VIP)', `خصم ${currentDeduction} من باقة ${subscription.customerName}` + (currentCash > 0 ? ` ودفع ${currentCash} كاش` : ''), currentCash, invoice);

    document.getElementById('modal-pay-via-sub').style.display = 'none';
    pendingPickupId = null;
    window.openActiveOrders();
    if (autoPrintEnabled()) {
        window.printInvoice(invoice).catch(error => console.error('تعذّر طباعة فاتورة تسليم VIP:', error));
    }
    window.showAlert('تم الخصم من الباقة بنجاح!', 'success');
};

// شاشة إدارة الاشتراكات للآدمن
window.renderAdminSubs = () => {
    const tbody = document.getElementById('admin-subs-body');
    if (!tbody) return;

    const packageSelect = document.getElementById('admin-sub-package');
    if (packageSelect) {
        const previous = packageSelect.value;
        packageSelect.innerHTML = VIP_PACKAGES.map(pkg => `<option value="${pkg.id}">${pkg.name} — ${pkg.pay.toLocaleString()} د.ع</option>`).join('');
        packageSelect.value = VIP_PACKAGES.some(pkg => pkg.id === previous) ? previous : VIP_PACKAGES[0].id;
    }

    const sorted = [...(localData.subscriptions || [])].sort((a, b) => num(b.timestamp) - num(a.timestamp));
    if (!sorted.length) {
        window.RoyalRuntime.renderRows(tbody, ['<tr><td colspan="7" style="text-align:center; color:var(--text-gray);">لا توجد اشتراكات مضافة حتى الآن</td></tr>']);
        return;
    }

    const rows = sorted.map(sub => {
        const remaining = Math.max(0, num(sub.totalValue) - num(sub.consumedAmount));
        return `<tr>
            <td>${window.escapeHTML(sub.date || '-')}</td>
            <td style="font-weight:bold;">${window.escapeHTML(sub.customerName || '-')}</td>
            <td>${window.escapeHTML(sub.customerPhone || '-')}</td>
            <td><span style="background:var(--dark-gray); padding:3px 6px; border-radius:4px; border:1px solid var(--gold);">${window.escapeHTML(sub.packageName || '-')}</span></td>
            <td style="color:var(--green-success); font-weight:bold;">${num(sub.paidAmount).toLocaleString()}</td>
            <td style="color:var(--gold); font-weight:bold; font-size:16px;">${remaining.toLocaleString()}</td>
            <td><button class="top-bar-btn" style="padding:4px 8px; font-size:12px; border-color:#4a90e2; color:#4a90e2;" onclick="window.viewAdminSubInvoices(${window.escapeJS(sub.id)})">عرض الفواتير</button></td>
        </tr>`;
    });
    window.RoyalRuntime.renderRows(tbody, rows);
};

window.openAdminAddSub = () => {
    const packageSelect = document.getElementById('admin-sub-package');
    const pkgId = packageSelect?.value || VIP_PACKAGES[0]?.id;
    if (pkgId) window.openBuySubModal(pkgId);
};

window.viewAdminSubInvoices = (subId) => {
    const sub = (localData.subscriptions || []).find(s => s.id === subId);
    if (!sub) return;

    const tbody = document.getElementById('admin-sub-invoices-body');
    const invoices = asList(sub.invoices);
    const rows = invoices.map(invData => {
        const invoiceId = window.escapeHTML(invData.id || '');
        return `<tr>
            <td>${window.escapeHTML(invData.date || '-')}</td>
            <td style="font-weight:bold;">${invoiceId}</td>
            <td style="color:var(--gold); font-weight:bold;">${num(invData.deducted).toLocaleString()}</td>
            <td style="color:var(--green-success); font-weight:bold;">${num(invData.cash).toLocaleString()}</td>
            <td><button class="top-bar-btn" style="padding:4px 8px; font-size:12px;" onclick="window.viewInvoice(${window.escapeJS(invData.id)})"><i class="fa-solid fa-eye"></i> الفاتورة</button></td>
        </tr>`;
    });
    renderRows(tbody, rows.length ? rows : ['<tr><td colspan="5" style="text-align:center;">لا توجد فواتير مسحوبة من هذه الباقة حتى الآن</td></tr>']);
    document.getElementById('modal-admin-sub-invoices').style.display = 'flex';
};

window.onload = initializeDB;

// دالة فتح الصرفيات للآدمن مع استخراج اسم اليوم
window.openAdminExpensesModal = () => {
    const tbody = document.getElementById('admin-expenses-detail-body');
    if (!tbody) return;

    const monthInput = document.getElementById('admin-month-filter');
    let selectedMonth = monthInput ? monthInput.value : '';
    if (!selectedMonth) {
        const now = getRealTime().obj;
        selectedMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        if (monthInput) monthInput.value = selectedMonth;
    }
    const isAllTime = selectedMonth === 'all';

    const sorted = [...(localData.expenses || [])]
        .filter(exp => {
            if (isAllTime) return true;
            const timestamp = num(exp.timestamp) || new Date(exp.date + 'T00:00:00').getTime();
            const dateObj = new Date(timestamp);
            const monthStr = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`;
            return monthStr === selectedMonth;
        })
        .sort((a, b) => num(b.timestamp) - num(a.timestamp));
    const rows = sorted.map(exp => {
        const timestamp = num(exp.timestamp) || new Date(exp.date + 'T00:00:00').getTime();
        const dateObj = new Date(timestamp);
        const dayName = new Intl.DateTimeFormat('ar-IQ', { weekday: 'long' }).format(dateObj);
        return `<tr>
                <td>${window.escapeHTML(exp.date || '-')}</td>
                <td style="color:var(--gold); font-weight:bold;">${dayName}</td>
                <td>${window.escapeHTML(exp.detail || '-')}</td>
                <td style="color:var(--red-danger); font-weight:bold;">${num(exp.amount).toLocaleString()} د.ع</td>
            </tr>`;
    });
    renderRows(tbody, rows);
    document.getElementById('modal-admin-expenses').style.display = 'flex';
};
// دالة عرض وتصفية سجل الحركات (Audit Log)
window.renderLogs = () => {
    const tbody = document.getElementById('logs-table-body');
    if (!tbody) return;

    const filterText = String(document.getElementById('log-search-text')?.value || '').toLowerCase();
    let dateFrom = document.getElementById('log-date-from')?.value;
    let dateTo = document.getElementById('log-date-to')?.value;

    if (!dateFrom && !dateTo) {
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        dateFrom = today;
        dateTo = today;
        if (document.getElementById('log-date-from')) document.getElementById('log-date-from').value = today;
        if (document.getElementById('log-date-to')) document.getElementById('log-date-to').value = today;
    }

    const startTimestamp = dateFrom ? new Date(dateFrom + 'T00:00:00').getTime() : 0;
    const endTimestamp = dateTo ? new Date(dateTo + 'T23:59:59').getTime() : Infinity;
    // نفلتر بالتاريخ والنص أولاً وبعدين نرتّب الناجي وحده: كان يرتّب كل السجلات
    // (3105 بالقياس) حتى لو المعروض اليوم فقط. نفس النتيجة والترتيب تماماً.
    const visible = (localData.logs || [])
        .filter(log => {
            const ts = num(log.timestamp);
            if (ts < startTimestamp || ts > endTimestamp) return false;
            if (!filterText) return true;
            return String(log.details || '').toLowerCase().includes(filterText)
                || String(log.type || '').toLowerCase().includes(filterText);
        })
        .sort((a, b) => num(b.timestamp) - num(a.timestamp));

    const rowHTML = (log) => {
        const type = String(log.type || '');
        const logDetails = String(log.details || '');

        let typeClass = 'log-type ';
        if (type.includes('حذف')) typeClass += 'log-delete';
        else if (type.includes('تعديل')) typeClass += 'log-edit';
        else typeClass += 'log-add';

        const actionBtn = log.snapshot
            ? `<button class="top-bar-btn" style="padding: 4px 10px; font-size:12px; border-color:#4a90e2; color:#4a90e2;" onclick="window.viewLogDetails(${window.escapeJS(log.id)})" title="عرض التفاصيل"><i class="fa-solid fa-eye"></i></button>`
            : '-';

        return `<tr>
            <td style="font-size:13px; color:var(--text-gray);">${window.escapeHTML(log.date || '-')} <br> ${window.escapeHTML(log.time || '-')}</td>
            <td><span class="${typeClass}">${window.escapeHTML(type)}</span></td>
            <td>${window.escapeHTML(logDetails)}</td>
            <td style="font-weight:bold;">${num(log.amount).toLocaleString()} د.ع</td>
            <td>${actionBtn}</td>
        </tr>`;
    };

    renderVirtualRows(tbody, visible, rowHTML, 5);
};

// ==========================================
// محرك استقبال التحديثات (واجهة الكاشير)
// ==========================================
if (typeof require !== 'undefined') {
    const { ipcRenderer } = require('electron');
    let updateReadyToInstall = false;
    
    ipcRenderer.on('update-available', (event, info) => {
        const modal = document.getElementById('update-modal');
        if (modal) {
            updateReadyToInstall = false;
            let versionText = typeof info === 'string' ? info : info.version;
            let notesText = typeof info === 'object' && info.releaseNotes ? info.releaseNotes : 'تحسينات شاملة على أداء واستقرار النظام. تحديثات أمنية وإصلاحات خلفية.';
            const plainNotes = String(notesText).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
            
            document.getElementById('update-version-text').innerText = `إصدار جديد (v${versionText}) متاح للتحميل!`;
            const notesEl = document.getElementById('update-release-notes');
            notesEl.textContent = 'أبرز ما في هذا التحديث: ' + plainNotes;
            const downloadBtn = document.getElementById('btn-download-update');
            downloadBtn.style.display = 'inline-block';
            downloadBtn.disabled = false;
            downloadBtn.textContent = 'تحميل الآن';
            document.getElementById('btn-ignore-update').style.display = 'inline-block';
            document.getElementById('btn-ignore-update').textContent = 'تجاهل مؤقتاً';
            document.getElementById('update-progress-container').style.display = 'none';
            modal.style.display = 'flex';
        }
    });

    // زر التجاهل
    document.getElementById('btn-ignore-update')?.addEventListener('click', () => {
        document.getElementById('update-modal').style.display = 'none';
        // ستنبثق النافذة مجدداً بعد ساعة أو عند إعادة تشغيل الحاسبة
    });

    // زر التحميل
    document.getElementById('btn-download-update')?.addEventListener('click', () => {
        if (updateReadyToInstall) {
            ipcRenderer.send('install-update');
            return;
        }
        ipcRenderer.send('start-download');
        document.getElementById('btn-download-update').style.display = 'none';
        const ignoreButton = document.getElementById('btn-ignore-update');
        ignoreButton.style.display = 'inline-block';
        ignoreButton.textContent = 'إخفاء ومتابعة الاستخدام';
        document.getElementById('update-progress-container').style.display = 'block';
        document.getElementById('update-version-text').innerText = 'جاري التحميل... يمكنك إخفاء النافذة ومتابعة البيع';
    });

    // شريط التقدم الحي مع إظهار النسبة المئوية كأرقام
    ipcRenderer.on('download-progress', (event, percent) => {
        const bar = document.getElementById('update-progress-bar');
        if(bar) bar.style.width = percent + '%';
        
        const textEl = document.getElementById('update-version-text');
        if(textEl) textEl.innerText = `جاري التحميل... ${Math.floor(percent)}%`;
    });

    // التقاط الأخطاء لكي لا يبقى الزر معلقاً على الصفر
    ipcRenderer.on('update-error', (event, errMsg) => {
        updateReadyToInstall = false;
        const textEl = document.getElementById('update-version-text');
        if(textEl) textEl.textContent = 'فشل التحديث! تأكد من الإنترنت أو أن مستودع التحديثات متاح.';
        
        const container = document.getElementById('update-progress-container');
        if(container) container.style.display = 'none';
        const downloadButton = document.getElementById('btn-download-update');
        if (downloadButton) {
            downloadButton.style.display = 'inline-block';
            downloadButton.disabled = false;
            downloadButton.textContent = 'إعادة المحاولة';
        }
        
        const btnIgnore = document.getElementById('btn-ignore-update');
        if(btnIgnore) {
            btnIgnore.style.display = 'block';
            btnIgnore.innerText = 'إغلاق والمحاولة لاحقاً';
        }
    });

    ipcRenderer.on('update-ready', () => {
        updateReadyToInstall = true;
        document.getElementById('update-progress-container').style.display = 'none';
        document.getElementById('update-version-text').innerText = 'اكتمل التحميل. يمكنك تثبيت التحديث وإعادة التشغيل الآن، أو متابعة العمل وتثبيته لاحقاً.';
        const downloadButton = document.getElementById('btn-download-update');
        downloadButton.style.display = 'inline-block';
        downloadButton.disabled = false;
        downloadButton.textContent = 'تثبيت وإعادة التشغيل الآن';
        const btnIgnore = document.getElementById('btn-ignore-update');
        btnIgnore.style.display = 'block';
        btnIgnore.innerText = 'تثبيت لاحقاً';
    });
}
// محرك التلميحات العائمة الذكية (Custom Tooltips Engine)
document.addEventListener('mouseover', (e) => {
    const target = e.target.closest('[title]');
    if (target) {
        // سحب النص من المربع الافتراضي ووضعه في التلميح الذكي
        target.setAttribute('data-tooltip', target.getAttribute('title'));
        // إزالة المربع الأصفر الافتراضي للويندوز/المتصفح
        target.removeAttribute('title'); 
    }
});
