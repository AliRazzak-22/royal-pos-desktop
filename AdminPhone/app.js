// استيراد مكتبات فايربيس مع تغليف دوال الرفع (rename) لبرمجة الصندوق الأسود
import { initializeApp } from "./vendor/firebase/firebase-app.js";
import { getDatabase, ref as fbRef, set as fbSet, get, child, onValue, update as fbUpdate, remove as fbRemove } from "./vendor/firebase/firebase-database.js";
import { getAuth, signInAnonymously } from "./vendor/firebase/firebase-auth.js";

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
const inWalletEra = (ts) => Number(ts) >= WALLET_EPOCH;

const ADMIN_PASSWORD_HASH_KEY = 'royal_admin_password_hash_v1';
const NUMERIC_ADMIN_PASSWORD = '2003';
const LEGACY_ADMIN_PASSWORD = 'ahmed2003';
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
/* صار التوكن المحلي مرآة للسحابة: مستمع royal_data يولّده من كلمة المرور الحيّة،
   فيُقبل الرمز الصحيح فوراً بلا انتظار الشبكة. */
let livePasswordSync = false;
async function verifyAdminPassword(value, options) {
    const opts = options || {};
    if (!opts.preferCloud && localStorage.getItem(ADMIN_PASSWORD_HASH_KEY)) {
        const localMatch = await verifyCachedAdminPassword(value);
        if (localMatch || livePasswordSync) return localMatch;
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

// =========================================================
// --- 📴 الصندوق الأسود: محرك الأوفلاين والمزامنة الذكية ---
// =========================================================
const pathMap = new WeakMap();

/* جسر الشفافية للواجهة: عدّاد الصندوق الأسود وحالة الاتصال الحقيقية بقناة
   فايربيس — لا مجرد navigator.onLine الذي يبقى صادقاً والشبكة منقطعة عن الخادم. */
window.royalQueueLen = () => {
    try {
        const q = JSON.parse(localStorage.getItem('royal_offline_queue'));
        return Array.isArray(q) ? q.length : 0;
    } catch (e) { return 0; }
};
const announceQueue = () => {
    window.royalQueue = window.royalQueueLen();
    window.dispatchEvent(new CustomEvent('royal-queue', { detail: window.royalQueue }));
};
window.royalQueue = window.royalQueueLen();

// 1. اعتراض مسارات فايربيس
const ref = (db, pathStr) => {
    const r = fbRef(db, pathStr);
    pathMap.set(r, pathStr || '/');
    return r;
};

const readQueue = () => {
    try {
        const queue = JSON.parse(localStorage.getItem('royal_offline_queue'));
        return Array.isArray(queue) ? queue : [];
    } catch (_) { return []; }
};
const writeQueue = (queue) => localStorage.setItem('royal_offline_queue', JSON.stringify(queue));
const mutateQueue = (mutator) => {
    const run = () => {
        const queue = readQueue();
        const result = mutator(queue);
        writeQueue(queue);
        announceQueue();
        return result;
    };
    if (navigator.locks && typeof navigator.locks.request === 'function') {
        return navigator.locks.request('royal-offline-queue', run);
    }
    return Promise.resolve(run());
};

// 2. التخزين في الصندوق الأسود عند انقطاع الإنترنت
const addToBlackBox = (method, pathStr, payload) => {
    cacheLocalData();
    updateSyncStatus();
    return mutateQueue(queue => {
        queue.push({ method, pathStr, payload, id: Date.now() + '-' + Math.random() });
        return queue.length;
    }).then(length => {
        if (length === 1) window.showAlert('انقطع الإنترنت! 📴 سيتم حفظ عملك محلياً ورفعه تلقائياً لاحقاً.', 'warning');
    });
};

// 3. محرك تفريغ الصندوق ورفع البيانات عند عودة الإنترنت
let drainingBlackBox = false;
const drainBlackBox = async () => {
    const queue = readQueue();
    if (queue.length === 0) return;

    window.dispatchEvent(new CustomEvent('royal-drain-start', { detail: queue.length }));
    window.showAlert(`عودة الاتصال! جاري مزامنة ${queue.length} حركات من الصندوق الأسود... ⏳`, 'warning');

    let successCount = 0;
    for (const task of queue) {
        try {
            const r = fbRef(database, task.pathStr === '/' ? undefined : task.pathStr);
            if (task.method === 'set') await fbSet(r, task.payload);
            if (task.method === 'update') await fbUpdate(r, task.payload);
            if (task.method === 'remove') await fbRemove(r);

            const current = readQueue();
            writeQueue(current.filter(item => item.id !== task.id));
            announceQueue();
            successCount++;
        } catch (err) {
            console.error('خطأ مزامنة (سيتم المحاولة لاحقاً):', err);
            break;
        }
    }

    if (successCount > 0 && readQueue().length === 0) {
        localStorage.removeItem('royal_password_change_pending');
        window.royalLastSync = Date.now();
        window.dispatchEvent(new CustomEvent('royal-sync', { detail: { at: window.royalLastSync } }));
        window.dispatchEvent(new CustomEvent('royal-drained', { detail: successCount }));
        window.showAlert('✅ تمت المزامنة! جميع بيانات الأوفلاين الآن في السحابة.', 'success');
        updateSyncStatus();
    }
};
window.processBlackBox = async () => {
    if (drainingBlackBox || !navigator.onLine || readQueue().length === 0) return;
    const run = async () => {
        if (drainingBlackBox) return;
        drainingBlackBox = true;
        try { await drainBlackBox(); } finally { drainingBlackBox = false; }
    };
    if (navigator.locks && typeof navigator.locks.request === 'function') {
        await navigator.locks.request('royal-offline-queue', run);
    } else {
        await run();
    }
};

window.addEventListener('storage', event => {
    if (event.key === 'royal_offline_queue') {
        announceQueue();
        updateSyncStatus();
    }
});

window.addEventListener('online', () => {
    updateSyncStatus();
    window.processBlackBox();
    if (!cloudSyncStarted) initializeDB();
});

// 4. الجدار الذكي: تغليف دوال الرفع لتمر عبر الصندوق الأسود أولاً
const isPermanentSaveError = error => {
    const code = String(error?.code || '');
    return ['PERMISSION_DENIED', 'UNAUTHORIZED', 'INVALID_ARGUMENT', 'USER_CANCELLED', 'WRITE_CANCELLED'].includes(code);
};
const saveOrQueue = (method, pathStr, payload, operation) => {
    if (!navigator.onLine) return addToBlackBox(method, pathStr, payload);
    const request = operation().catch(error => {
        if (isPermanentSaveError(error)) {
            cacheLocalData();
            window.royalLastSaveError = error;
            window.showAlert('فشل الحفظ في السحابة: ' + (error.message || 'صلاحية غير كافية') + '. لم يتم رفع التغيير.', 'error');
            return Promise.reject(error);
        }
        return addToBlackBox(method, pathStr, payload);
    });
    request.catch(() => {});
    return request;
};
const set = (r, data) => saveOrQueue('set', pathMap.get(r), data, () => fbSet(r, data));
const update = (r, data) => saveOrQueue('update', pathMap.get(r), data, () => fbUpdate(r, data));
const remove = (r) => saveOrQueue('remove', pathMap.get(r), null, () => fbRemove(r));
// =========================================================

// المتغيرات العامة
let localData = {
    catalog: [], invoices: [], expenses: [], debts: [], logs: [], payments: [], // تمت إضافة payments
    dailySalesCash: 0, dailySalesElectronic: 0, lastDate: new Date().toDateString()
};
let currentCart = [];
let editingInvoiceId = null; 
let pendingItem = null;
// --- جدار الحماية: توكن الجلسة لمنع التجاوز برمجياً ---
let secureAdminToken = null;

// --- التدخل الجراحي الأمني: محرك الوقت العالمي (بغداد/النجف) لمنع تلاعب الكاشير ---
// يقوم بجلب الوقت من خادم عالمي مع حساب فرق الوقت بين الاستجابة والتنفيذ
let globalTimeOffset = 0;
let isTimeSynced = false;
let firebaseTimeOffset = null;

async function syncGlobalTime() {
    // توقيت سيرفر فايربيس (جوجل) هو الأدق عند توفره
    if (firebaseTimeOffset !== null) {
        globalTimeOffset = firebaseTimeOffset;
        isTimeSynced = true;
        return;
    }
    try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        const response = await fetch('https://worldtimeapi.org/api/timezone/Asia/Baghdad', { signal: ctrl.signal });
        clearTimeout(timer);
        if (!response.ok) throw new Error('Network response was not ok');
        const data = await response.json();
        
        const serverTime = new Date(data.datetime).getTime();
        const localTime = Date.now();
        globalTimeOffset = serverTime - localTime; 
        isTimeSynced = true;
        console.log("تمت مزامنة الوقت بنجاح. فرق الوقت:", globalTimeOffset, "ملي ثانية");
    } catch (error) {
        console.warn("فشل الاتصال بخادم الوقت العالمي، سيتم الاعتماد على توقيت فايربيس أو الجهاز مؤقتاً.", error);
        isTimeSynced = false;
    }
}

// تشغيل المزامنة عند الإقلاع (مهلة قصيرة تتيح لفايربيس تقديم توقيعه الموثوق أولاً)
setTimeout(syncGlobalTime, 8000);
// إعادة المزامنة كل ساعة لضمان الدقة
setInterval(syncGlobalTime, 60 * 60 * 1000);

// قراءة تشخيصية للوقت المعتمد (للتحقق والدعم فقط)
window.royalClock = () => ({ offset: globalTimeOffset, firebaseOffset: firebaseTimeOffset, synced: isTimeSynced });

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

// =========================================================
// --- يوم العمل في المكوى: التصفير الثامنة صباحاً ---
// تبويب «اليومية» وحده يُصفَّر عند الثامنة لا عند منتصف الليل: فما بين الصفر
// والثامنة تنتمي الأرقام إلى يوم أمس الذي لم ينتهِ عدّاده بعد. والقياس من مصدر
// النظام نفسه (توقيت بغداد مع إزاحة الخادم): يُزاح «الآن» ثماني ساعات ثم يُقرأ
// تاريخها، فلا مقارنة ساعات ولا افتراض منطقة زمنية على جهاز المستخدم.
// لا يمسّ هذا شيئاً آخر: المالية والديون والمحفظة والزبائن على يومها التقويمي
// كما كانته، ومفتاح royalTodayKey بقي ما هو.
// =========================================================
const WORK_DAY_START = 8;
const MS_HOUR = 3600000;
const MS_DAY = 86400000;

function baghdadParts(ms, opts) {
    const parts = new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'Asia/Baghdad' }, opts))
        .formatToParts(new Date(ms));
    const out = {};
    parts.forEach(p => out[p.type] = p.value);
    return out;
}

function baghdadKey(ms) {
    const p = baghdadParts(ms, { year: 'numeric', month: '2-digit', day: '2-digit' });
    return p.year + '-' + p.month + '-' + p.day;
}

/* مفتاح يوم العمل: تاريخ بغداد لما قبل الآن بثماني ساعات. offset=1 → يوم العمل
   السابق، وoffset=-1 → التالي. الأرقام في الفواتير تُخزَّن بتاريخها التقويمي،
   فيُقارَن بها هذا المفتاح مباشرةً بلا تحويل ساعات. */
window.royalWorkDayKey = (offset) => {
    const n = Number(offset) || 0;
    return baghdadKey(getRealTime().timestamp - WORK_DAY_START * MS_HOUR - n * MS_DAY);
};

/* حالة النهار الآن في بغداد: الساعة، وهل نحن في نافذة ما قبل التصفير، وكم ثانية
   تفصلنا عن الثامنة. تُقرأ الدقيقة والثانية مع الساعة وإلا دار العدّ على ساعة
   مستديرة. */
window.royalWorkDayPhase = () => {
    const now = getRealTime().timestamp;
    const p = baghdadParts(now, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    const hour = (Number(p.hour) + 24) % 24;
    const into = (Number(p.minute) || 0) * 60 + (Number(p.second) || 0);
    const hoursToReset = hour < WORK_DAY_START ? WORK_DAY_START - hour : (24 - hour) + WORK_DAY_START;
    return {
        hour: hour,
        pre: hour < WORK_DAY_START,
        resetInSec: Math.max(0, Math.round(hoursToReset * 3600 - into))
    };
};

/* اليوم الذي يعرضه تبويب اليومية: الجوال يكتب فيه حين يختار المستخدم يوماً،
   والكمبيوتر لا يكتب أبداً فيبقى على يوم العمل الجاري. */
window.royalDailyView = '';

window.royalDayKeyView = () => {
    const v = String(window.royalDailyView || '');
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : window.royalWorkDayKey(0);
};

/* اسم اليوم وتاريخه بالعربية لنفس مصدر النظام: «الأحد ٢ تشرين الثاني ٢٠٢٦» */
window.royalDayLabel = (key) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(key || ''))) return '';
    try {
        return new Intl.DateTimeFormat('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
            .format(new Date(String(key) + 'T12:00:00'));
    } catch (e) { return String(key); }
};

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
    if(typeof str !== 'string') return str;
    return str.replace(/[&<>'"]/g, tag => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[tag]));
};
/* بعض الحقول تُخزَّن مُرمَّزة من مسارات قديمة، وبعضها خام. فكّ الترميز مرة ثم
   إعادة ترميزه عند العرض يمنع الوسم من المرور ولا يُظهر &#39; حرفية. */
window.decodeText = (str) => String(str == null ? '' : str).replace(/&(amp|lt|gt|quot|#39);/g, (m, k) => ({
    amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'"
}[k]));
window.plainText = (str) => window.escapeHTML(window.decodeText(str));
window.escapeJS = (str) => String(str == null ? '' : str)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/</g, '\\x3C');
// -----------------------------------------------------------------
// --- التدخل الجراحي: الدالة المساعدة الآمنة لتوحيد التاريخ دون تشويه أساسيات اللغة ---
window.formatRoyalDate = (dateObj) => {
    // إذا لم يتم تمرير تاريخ، نستخدم الوقت العالمي المحمي الذي برمجناه في الخطوة السابقة
    if(!dateObj) return getRealTime().date; 
    
    const year = dateObj.getFullYear();
    const month = String(dateObj.getMonth() + 1).padStart(2, '0');
    const day = String(dateObj.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};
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

const DATA_CACHE_KEY = 'royal_data_cache_v1';
const DEFAULT_CATALOG = [
    { id: 'suit', name: 'بدلة رجالية', icon: 'fa-user-tie', prices: { wash_iron: 8000, iron_only: 5000 } },
    { id: 'abaya', name: 'عباءة نسائية', icon: 'fa-person-dress', prices: { wash_iron: 6000, iron_only: 4000 } },
    { id: 'arabic', name: 'الزي العربي', icon: 'fa-user-nurse', prices: { wash_iron: 4000, iron_only: 3000 } },
    { id: 'military', name: 'بدلة عسكرية', icon: 'fa-person-military-rifle', prices: { wash_iron: 6000, iron_only: 5000 } },
    { id: 'coat', name: 'كوت', icon: 'fa-user-secret', prices: { wash_iron: 6000, iron_only: 5000 } },
    { id: 'shirt', name: 'قميص', icon: 'fa-shirt', prices: { wash_iron: 3000, iron_only: 2000 } }
];

function ensureLocalCatalog() {
    if (!Array.isArray(localData.catalog) || localData.catalog.length === 0) {
        localData.catalog = DEFAULT_CATALOG.map(item => ({ ...item, prices: { ...item.prices } }));
    }
}

function normalizeCachedCollections() {
    ['catalog', 'invoices', 'expenses', 'debts', 'logs', 'payments', 'partnerTx', 'subscriptions'].forEach(key => {
        if (Array.isArray(localData[key])) return;
        localData[key] = localData[key] && typeof localData[key] === 'object'
            ? Object.values(localData[key]).filter(item => item && typeof item === 'object')
            : [];
    });
}

function cacheLocalData() {
    try {
        const { password, ...safeSettings } = localData.settings || {};
        localStorage.setItem(DATA_CACHE_KEY, JSON.stringify({ ...localData, settings: safeSettings }));
    } catch (_) {}
}

function loadCachedData() {
    try {
        const cached = JSON.parse(localStorage.getItem(DATA_CACHE_KEY) || 'null');
        if (!cached || typeof cached !== 'object') return;
        localData = { ...localData, ...cached };
        normalizeCachedCollections();
    } catch (_) {}
}

function dismissLoadingScreen() {
    const splash = document.getElementById('loading-screen');
    if (!splash || splash.dataset.dismissed === 'true') return;
    splash.dataset.dismissed = 'true';
    splash.classList.add('is-leaving');
    window.setTimeout(() => { splash.style.display = 'none'; }, 450);
}
window.dismissLoadingScreen = dismissLoadingScreen;

function restoreLocalSession() {
    loadCachedData();
    ensureLocalCatalog();
    window.recalculateDailySales();

    try {
        const draft = JSON.parse(localStorage.getItem('cart_draft') || '[]');
        currentCart = Array.isArray(draft) ? draft : [];
    } catch (_) { currentCart = []; }

    window.renderItems();
    if (window.renderPackages) window.renderPackages();
    window.renderCart();
    updateUI();
    updateSyncStatus();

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

    window.setTimeout(dismissLoadingScreen, 250);
}

const applySnapshotPath = (target, parts, value) => {
    if (!parts.length) {
        const replacement = value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
        for (const key of Object.keys(target)) delete target[key];
        if (replacement && typeof replacement === 'object') Object.assign(target, replacement);
        return;
    }
    let node = target;
    for (let index = 0; index < parts.length - 1; index++) {
        const key = parts[index];
        if (!node[key] || typeof node[key] !== 'object' || Array.isArray(node[key])) node[key] = {};
        node = node[key];
    }
    const key = parts[parts.length - 1];
    if (value === null) delete node[key];
    else node[key] = JSON.parse(JSON.stringify(value));
};
const applyQueuedSnapshot = (incoming) => {
    const data = incoming && typeof incoming === 'object' ? JSON.parse(JSON.stringify(incoming)) : {};
    for (const task of readQueue()) {
        const parts = String(task.pathStr || '').split('/').filter(Boolean);
        if (parts[0] === 'royal_data') parts.shift();
        if (task.method === 'set') applySnapshotPath(data, parts, task.payload);
        if (task.method === 'remove') applySnapshotPath(data, parts, null);
        if (task.method === 'update' && task.payload && typeof task.payload === 'object') {
            for (const [path, value] of Object.entries(task.payload)) {
                applySnapshotPath(data, parts.concat(String(path).split('/').filter(Boolean)), value);
            }
        }
    }
    return data;
};

// دالة جلب البيانات من السحابة عند تشغيل النظام
let cloudSyncStarted = false;
let localSessionRestored = false;
async function initializeDB() {
    if (!localSessionRestored) {
        restoreLocalSession();
        localSessionRestored = true;
    }
    if (cloudSyncStarted) return;
    try {
        await signInAnonymously(auth);
        cloudSyncStarted = true;

        // قناة الاتصال الحقيقية مع فايربيس: مصدر الحقيقة لشريط الشبكة في الجوال
        try {
            onValue(ref(database, '.info/connected'), (snap) => {
                const live = snap.val() === true;
                /* عودة القناة تعني أن فايربيس أعاد مزامنة الحالة: نسجّل لحظة تأكيد
                   الاتصال كآخر مزامنة، لكن ليس قبل أول دفعة بيانات فعلية. */
                if (live && window.royalLastSync) {
                    window.royalLastSync = Date.now();
                    window.dispatchEvent(new CustomEvent('royal-sync', { detail: { at: window.royalLastSync } }));
                }
                window.royalNet = { online: navigator.onLine !== false && live, live, at: Date.now() };
                window.dispatchEvent(new CustomEvent('royal-net', { detail: window.royalNet }));
                /* عودة القناة قد تحدث دون تغيّر navigator.onLine (تجديد توكن أو
                   تحوّل شبكة)، فنفرّغ الصندوق الأسود هنا أيضاً وليس على حدث online وحده. */
                if (live) window.processBlackBox();
            });
        } catch (e) { console.warn('net bridge:', e); }

        // فرق توقيت سيرفر فايربيس: مصدر الوقت الموثوق على النشرات المشفرة
        try {
            onValue(ref(database, '.info/serverTimeOffset'), (snap) => {
                const off = Number(snap.val()) || 0;
                firebaseTimeOffset = off;
                globalTimeOffset = off;
                isTimeSynced = true;
            });
        } catch (e) { console.warn('time bridge:', e); }

       // التدخل الجراحي المطور: تشغيل محرك المزامنة الحية اللحظية (Realtime Engine)
        let isFirstLoad = true;
        onValue(ref(database, 'royal_data'), (snapshot) => {
            livePasswordSync = true;
            const hasQueuedChanges = readQueue().length > 0;
            const incomingData = applyQueuedSnapshot(snapshot.val());
            if (snapshot.exists() || hasQueuedChanges) {
                
                // فلتر أمان جراحي: يمسح أي بيانات مكررة أو أشباح قادمة من فايربيس بناءً على الـ ID
                const cleanData = (data) => {
                    let arr = Object.values(data || {});
                    let unique = {};
                    arr.forEach(item => { if (item && item.id) unique[item.id] = item; });
                    return Object.values(unique);
                };

                // مزامنة فورية ونقية للذاكرة المحلية
                localData.invoices = cleanData(incomingData.invoices);
                localData.catalog = cleanData(incomingData.catalog);
                localData.expenses = cleanData(incomingData.expenses);
                localData.debts = cleanData(incomingData.debts);
                localData.logs = cleanData(incomingData.logs);
                localData.partnerTx = cleanData(incomingData.partnerTx);
                localData.subscriptions = cleanData(incomingData.subscriptions);
                localData.payments = cleanData(incomingData.payments);
                
                let fetchedSettings = incomingData.settings || { name: "مكوى رويال ", phone: "07800000000", address: "الكوفة، النجف الأشرف" };
                if(fetchedSettings.password && !localStorage.getItem('royal_password_change_pending')) rememberAdminPassword(fetchedSettings.password);
                if(fetchedSettings.password) delete fetchedSettings.password;
                localData.settings = fetchedSettings;
                localData.lastDate = incomingData.lastDate || new Date().toDateString();

                // فحص بداية يوم جديد
                if(localData.lastDate !== new Date().toDateString()) {
                    localData.dailySalesCash = 0;
                    localData.dailySalesElectronic = 0;
                    localData.lastDate = new Date().toDateString();
                    saveDataToCloud(); 
                } else {
                    window.recalculateDailySales();
                }
            } else {
                localData.catalog = [
                    { id: 'suit', name: 'بدلة رجالية', icon: 'fa-user-tie', prices: { wash_iron: 8000, iron_only: 5000 } },
                    { id: 'abaya', name: 'عباءة نسائية', icon: 'fa-person-dress', prices: { wash_iron: 6000, iron_only: 4000 } },
                    { id: 'arabic', name: 'الزي العربي', icon: 'fa-user-nurse', prices: { wash_iron: 4000, iron_only: 3000 } },
                    { id: 'military', name: 'بدلة عسكرية', icon: 'fa-person-military-rifle', prices: { wash_iron: 6000, iron_only: 5000 } },
                    { id: 'coat', name: 'كوت', icon: 'fa-user-secret', prices: { wash_iron: 6000, iron_only: 4000 } },
                    { id: 'shirt', name: 'قميص', icon: 'fa-shirt', prices: { wash_iron: 3000, iron_only: 2000 } }
                ];
                localData.invoices = []; localData.expenses = []; localData.debts = []; localData.logs = []; localData.payments = [];
                localData.settings = { name: "مكوى رويال VIP", phone: "07800000000", address: "الكوفة، النجف الأشرف", password: "2003" };
                rememberAdminPassword(localData.settings.password);
                saveDataToCloud();
            }
            
            cacheLocalData();
            window.royalLastSync = Date.now();
            window.dispatchEvent(new CustomEvent('royal-sync', { detail: { at: window.royalLastSync } }));
            announceQueue();
            updateSyncStatus();
            
            // في أول تشغيل للنظام فقط
            if (isFirstLoad) {
                const loadingScreen = document.getElementById('loading-screen');
                if (loadingScreen) loadingScreen.style.display = 'none';
                isFirstLoad = false;
            }

            // تحديث واجهات النظام فور وصول أي بايت من السحابة
            renderItems();
            if(window.renderPackages) window.renderPackages();
            updateUI();

            // المزامنة الحية للواجهات المفتوحة تلقائياً دون رفرش
            if (document.getElementById('modal-active-orders') && document.getElementById('modal-active-orders').style.display === 'flex') {
                window.renderActiveOrders();
            }
            if (document.getElementById('modal-invoices') && document.getElementById('modal-invoices').style.display === 'flex') {
                window.openPreviousInvoices();
            }
            if (document.getElementById('modal-cashier-subs') && document.getElementById('modal-cashier-subs').style.display === 'flex') {
                window.renderCashierSubs();
            }
            if (document.getElementById('admin-screen') && document.getElementById('admin-screen').classList.contains('active-screen')) {
                window.updateAdminDashboard();
                if (sessionStorage.getItem('admin_tab') === 'logs') window.renderLogs();
                if (sessionStorage.getItem('admin_tab') === 'subscriptions' && window.renderAdminSubs) window.renderAdminSubs();
            }
        }, (error) => {
            console.error("فشل جلب البيانات من السحابة:", error);
            dismissLoadingScreen();
            window.showAlert("تنبيه: انقطع الاتصال بقاعدة البيانات السحابية. يمكنك متابعة العمل من الذاكرة المحلية.", "warning");
        });
    } catch (error) {
        console.error("Firebase Error:", error);
        dismissLoadingScreen();
        window.showAlert('تعذّر الاتصال بالسحابة حالياً. يمكنك متابعة استخدام النظام وستتم المزامنة عند عودة الاتصال.', 'warning');
        window.setTimeout(() => { if (!cloudSyncStarted) initializeDB(); }, 15000);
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
            if (inv.type === 'active' && inv.customer && inv.customer.paid > 0) {
                realCash += inv.customer.paid;
            }
            // البيع المباشر السريع (كاش أو إلكتروني)
            else if (inv.type === 'cash') {
                realCash += inv.total;
            } else if (inv.type === 'electronic') {
                realElectronic += inv.total;
            }
            // طلب تم استلامه وتسليمه في نفس اليوم! (عربون + متبقي)
            else if (inv.type === 'archived' && inv.customer) {
                // نضيف العربون
                realCash += (inv.customer.paid || 0); 
                // المتبقي تتم معالجته كدفعة منفصلة في مسار payments لتجنب التكرار
                // لذلك لا نجمعه من هنا!
            }
        }
    });
    
    // 2. خصم المصروفات لليوم الحالي
    (localData.expenses || []).forEach(exp => {
        if (exp.date === todayStr) { 
            realCash -= exp.amount; 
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
                if(pay.type === 'دفع إلكتروني (متبقي طلب)') {
                    realElectronic += pay.amount; // الدفع الإلكتروني
                } else {
                    realCash += pay.amount;
                }
            }
            // المبالغ السالبة (كاش خارج من الصندوق)
            else if (pay.type === 'إلغاء اشتراك VIP') {
                realCash -= pay.amount;
            }
        }
    });
    
    // تحديث الأرقام النهائية المعصومة من الخطأ
    localData.dailySalesCash = realCash;
    localData.dailySalesElectronic = realElectronic;
};

// مطابقة دفعة برقم الفاتورة اليومي بحدود رقمية آمنة (رقم 1 لا يطابق 10 أو 100)
const paymentMatchesInvoice = (p, inv) => {
    if (!p || !inv) return false;
    if (inv.id && p.invoiceId === inv.id) return true;
    if (Array.isArray(p.allocations) && p.allocations.some(item => item.invoiceId === inv.id)) return true;
    if (inv.id && typeof p.details === 'string' && p.details.includes(String(inv.id))) return true;
    return false;
};

const savedRecordHashes = new Map();
function saveDataToCloud() {
    window.recalculateDailySales();
    cacheLocalData();

    const updates = {};
    const collections = ['catalog', 'debts', 'partnerTx', 'subscriptions', 'payments'];
    for (const collection of collections) {
        for (const item of (localData[collection] || [])) {
            if (!item || !item.id) continue;
            const key = collection + '/' + item.id;
            const serialized = JSON.stringify(item);
            if (savedRecordHashes.get(key) === serialized) continue;
            updates['royal_data/' + collection + '/' + item.id] = item;
            savedRecordHashes.set(key, serialized);
        }
    }
    if(localData.settings) {
        updates['royal_data/settings/name'] = localData.settings.name;
        updates['royal_data/settings/phone'] = localData.settings.phone;
        updates['royal_data/settings/address'] = localData.settings.address;
        if(localData.settings.invoiceTemplate) updates['royal_data/settings/invoiceTemplate'] = localData.settings.invoiceTemplate;
        if(localData.settings.shiftTemplate) updates['royal_data/settings/shiftTemplate'] = localData.settings.shiftTemplate;
    }

    if (Object.keys(updates).length === 0) {
        updateUI();
        return;
    }
    update(ref(database), updates).then(() => {
        window.royalLastSaveError = null;
        updateUI();
    }).catch((error) => {
        for (const key of Object.keys(updates)) {
            if (key.startsWith('royal_data/')) savedRecordHashes.delete(key.slice('royal_data/'.length));
        }
        if (!window.royalLastSaveError) window.showAlert("فشل في حفظ البيانات: " + error.message, 'error');
    });
}
// -------------------------------------------------------------------

// دالة المراقبة (سجل الحركات) - تسجل كل حركة تلقائياً
window.logAction = (actionType, details, amount = 0, snapshot = null) => {
    if(!localData.logs) localData.logs = [];
    const realT = getRealTime();
    const newLog = {
        id: 'LOG-' + realT.timestamp + '-' + Math.floor(Math.random() * 1000),
        date: realT.date,
        time: realT.time,
        timestamp: realT.timestamp,
        type: actionType,
        details: details,
        amount: amount,
        snapshot: snapshot
    };
    localData.logs.push(newLog);
    set(ref(database, 'royal_data/logs/' + newLog.id), newLog);
    cacheLocalData();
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
    secureAdminToken = null; // لا تبقى صلاحية اللوحة معلّقة بعد الخروج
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
/* ============ حارس محاولات الرمز — نسخة الكمبيوتر ============
   نفس سياسة الجوال وبنفس مفتاح التخزين royal.lk.guard.v1، والحارس يعمل على
   ثلاث محاولات مجانية ثم سلّم انتظار: ٢٠ ثانية، دقيقة، ثلاث، خمس وتقف.
   العدّاد في localStorage خاصة بالجهاز: لا يُمسح برفرش الصفحة، ولا يلمس
   مديراً حقيقياً على جهاز آخر في نفس اللحظة. نسخة الجوال لا تنفذ من هنا
   إطلاقاً — هناك حارسها الذي يعدّ ويمنع، ولو جمعنا الاثنين لتضاعف العدّ. */
const LKG_KEY = 'royal.lk.guard.v1';
const LKG_FREE = 3;
const LKG_WAIT = [20, 60, 180, 300];
const LKG_FORGET = 15 * 60 * 1000;
let lkgTimer = 0;

function lkgIsMobile() { return document.documentElement.classList.contains('is-mobile') || !!document.querySelector('#modal-admin-login.m-lock-screen'); }
function lkgRead() {
    const out = { n: 0, until: 0 };
    try {
        const j = JSON.parse(localStorage.getItem(LKG_KEY) || '{}') || {};
        const now = Date.now();
        if (typeof j.n === 'number' && now - (j.at || 0) < LKG_FORGET) out.n = Math.max(0, Math.floor(j.n));
        if (typeof j.until === 'number' && j.until > now) out.until = j.until;
    } catch (e) {}
    return out;
}
function lkgWrite(n, until) {
    try { localStorage.setItem(LKG_KEY, JSON.stringify({ n: n, until: until, at: Date.now() })); } catch (e) {}
}
function lkgLeft() {
    const s = lkgRead();
    return s.until > Date.now() ? Math.ceil((s.until - Date.now()) / 1000) : 0;
}
function lkgFmt(sec) {
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}
/* العدد مذكّر مؤنّث: «محاولة واحدة» غير «محاولتان» غير «٣ محاولات» */
function lkgTries(n) {
    return n === 1 ? 'محاولة واحدة' : (n === 2 ? 'محاولتان' : n + ' محاولات');
}
function lkgFail() {
    const s = lkgRead();
    s.n += 1;
    const step = s.n - LKG_FREE;
    const sec = step > 0 ? LKG_WAIT[Math.min(step, LKG_WAIT.length) - 1] : 0;
    s.until = sec ? Date.now() + sec * 1000 : 0;
    lkgWrite(s.n, s.until);
    return { sec: sec, free: Math.max(0, LKG_FREE - s.n) };
}
function lkgReset() {
    lkgWrite(0, 0);
    lkgTimerStop();
    lkgLock(false);
    lkgPaint('');
}
/* السطر محجوز الموضع دائماً: ظهوره واختفاؤه لا يهزّ النافذة ولا يزيح الزر */
function lkgPaint(text, tone) {
    const content = document.querySelector('#modal-admin-login .modal-content');
    if (!content) return;
    let line = content.querySelector('.d-lk-wait');
    if (!line) {
        line = document.createElement('p');
        line.className = 'd-lk-wait';
        line.setAttribute('role', 'alert');
        line.style.cssText = 'min-height:20px;margin:10px 0 0;text-align:center;font-size:14px;font-weight:700;opacity:0;transition:opacity .25s ease,color .25s ease;';
        const actions = content.querySelector('.modal-actions');
        if (actions) content.insertBefore(line, actions);
        else content.appendChild(line);
    }
    line.textContent = text || '';
    line.style.color = tone === 'warn' ? 'var(--gold)' : (tone === 'bad' ? 'var(--red-danger)' : 'var(--text-gray)');
    line.style.opacity = text ? '1' : '0';
}
function lkgLock(on) {
    const btn = document.querySelector('#modal-admin-login .btn-confirm');
    if (!btn) return;
    btn.disabled = !!on;
    btn.style.opacity = on ? '0.45' : '';
    btn.style.cursor = on ? 'not-allowed' : '';
}
function lkgTimerPaint() {
    const left = lkgLeft();
    if (left <= 0) {
        lkgTimerStop();
        lkgLock(false);
        lkgPaint('تفضّل، يمكنك المحاولة الآن', 'bad');
        setTimeout(() => { if (lkgLeft() <= 0) lkgPaint(''); }, 2600);
        return;
    }
    lkgLock(true);
    lkgPaint('انتظر ' + lkgFmt(left) + ' قبل المحاولة التالية', 'warn');
}
function lkgTimerStart() {
    lkgTimerPaint();
    if (lkgTimer) return;
    lkgTimer = setInterval(lkgTimerPaint, 1000);
}
function lkgTimerStop() {
    if (lkgTimer) { clearInterval(lkgTimer); lkgTimer = 0; }
}

window.openAdminLogin = () => {
    document.getElementById('modal-admin-login').style.display = 'flex';
    if (lkgIsMobile()) return;
    if (lkgLeft() > 0) lkgTimerStart();
    else { lkgLock(false); lkgPaint(''); }
};
window.closeModals = () => { document.querySelectorAll('.modal-overlay').forEach(m => m.style.display = 'none'); lkgTimerStop(); };
window.closeActionSheet = () => {
    const sheet = document.getElementById('mobile-action-sheet-overlay');
    if (sheet) sheet.style.display = 'none';
};
window.confirmCreditSale = () => window.showAlert('البيع الآجل يتم من مستودع الاستلام بعد تسجيل الطلب.', 'warning');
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
window.openAdminScreen = () => {
    const admin = document.getElementById('admin-screen');
    if (!admin) return;
    window.closeModals();
    document.getElementById('main-screen').style.display = 'none';
    admin.classList.add('active-screen');
    sessionStorage.setItem('active_screen', 'admin');
    window.dispatchEvent(new CustomEvent('royal-login-verified'));
    // اللوحة تُرسم بعد إطارين: لا زحف ولا تأخير لحظة انتهاء الحركة
    requestAnimationFrame(() => setTimeout(() => {
        const a = document.getElementById('admin-screen');
        if (a && a.classList.contains('active-screen')) window.updateAdminDashboard();
    }, 0));
};
window.checkAdminPassword = async () => {
    const inputPass = String(document.getElementById('admin-password').value || '').trim();
    if (!/^\d{4}$/.test(inputPass)) {
        window.showAlert('رمز الدخول يجب أن يكون 4 أرقام فقط', 'error');
        return false;
    }
    /* الباب مقفل على هذا الجهاز: لا نُزحم السحابة بسؤال لا طائل منه */
    if (!lkgIsMobile() && lkgLeft() > 0) {
        lkgTimerStart();
        window.showAlert('انتظر ' + lkgFmt(lkgLeft()) + ' قبل المحاولة التالية', 'error');
        return false;
    }

    let verified = null;
    try {
        verified = await verifyAdminPassword(inputPass);
    } catch (_) {
        verified = null;
    }

    if (verified === true) {
        if (!lkgIsMobile()) lkgReset();
        secureAdminToken = "AUTH_ROYAL_" + Math.random().toString(36).substring(2, 15);
        sessionStorage.setItem('active_screen', 'admin');
        document.getElementById('admin-password').value = '';
        // شاشة القفل المشتركة تتكفّل بالموشن ثم تنادي openAdminScreen
        if (!window.royalLoginPresent) window.openAdminScreen();
    } else if (verified === null) {
        if (!window.royalLoginPresent) window.showAlert('تعذّر التحقق من رمز الدخول حالياً. تحقق من الاتصال أو افتح النظام مرة واحدة وهو متصل.', 'error');
    } else {
        if (!lkgIsMobile() && !window.royalLoginPresent) {
            const r = lkgFail();
            if (r.sec > 0) lkgTimerStart();
            else lkgPaint(r.free > 0 ? 'رمز خاطئ — بقيت ' + lkgTries(r.free) + ' قبل الانتظار' : 'رمز خاطئ — المحاولة التالية عليها انتظار', 'bad');
        }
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
        <span></span>
        <div class="toast-progress"></div>
    `;
    toast.querySelector('span').textContent = String(msg == null ? '' : msg);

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

// ---------------- بناء الواجهة (الخلايا) ----------------
let sortableInstance = null; 

window.renderItems = () => {
    const grid = document.getElementById('items-grid');
    if(!grid) return;
    
    if (sortableInstance) sortableInstance.destroy();
    
    grid.innerHTML = '';
    if(localData.catalog) {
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
                <i class="fa-solid ${window.escapeHTML(String(item.icon || ''))} item-icon"></i>
                <div class="item-name">${window.plainText(item.name)}</div>
            `;
            grid.appendChild(cell);
        });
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

    const iconGrid = document.getElementById('icon-picker');
    iconGrid.innerHTML = '';
    availableIcons.forEach(icon => {
        const iDiv = document.createElement('div');
        iDiv.className = 'icon-option';
        iDiv.innerHTML = `<i class="fa-solid ${icon}"></i>`;
        iDiv.onclick = function() {
            document.querySelectorAll('.icon-option').forEach(el => el.classList.remove('selected'));
            this.classList.add('selected');
            document.getElementById('new-srv-icon').value = icon;
        };
        iconGrid.appendChild(iDiv);
    });
    iconGrid.firstChild.classList.add('selected');
    document.getElementById('new-srv-icon').value = availableIcons[0];
    
    document.getElementById('modal-add-service').style.display = 'flex';
};

window.saveNewService = () => {
    const name = document.getElementById('new-srv-name').value;
    const icon = document.getElementById('new-srv-icon').value;
    
    // سحب القيم وإعطاء 0 كقيمة افتراضية
    const priceWash = parseFloat(document.getElementById('new-srv-price-wash').value) || 0;
    const priceIron = parseFloat(document.getElementById('new-srv-price-iron').value) || 0;
    const priceWashOnly = parseFloat(document.getElementById('new-srv-price-wash-only').value) || 0;

    // التأكد من كتابة الاسم على الأقل
    if(!name) return alert('الرجاء إدخال اسم القطعة');
    if(priceWash === 0 && priceIron === 0 && priceWashOnly === 0) return alert('يجب تسعير خدمة واحدة على الأقل!');

    const newItem = {
        id: 'item_' + Date.now(),
        name: name, 
        icon: icon,
        // هنا تم وضع الأسعار في مكانها الصحيح داخل الكائن
        prices: { wash_iron: priceWash, iron_only: priceIron, wash_only: priceWashOnly }
    };

    localData.catalog.push(newItem);
    saveDataToCloud();
    renderItems();
    window.closeModals();
};

window.openEditServiceModal = () => {
    if(!localData.catalog || localData.catalog.length === 0) return alert('لا توجد خدمات لتعديلها');
    const select = document.getElementById('edit-srv-select');
    select.innerHTML = '<option value="" disabled selected>-- اختر الخدمة --</option>';
    localData.catalog.forEach(item => { select.innerHTML += `<option value="${window.escapeHTML(String(item.id))}">${window.plainText(item.name)}</option>`; });
    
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
        
        // جلب الأيقونة الحالية للخدمة (وإذا لم تكن موجودة نعطيها افتراضي)
        const currentIcon = item.icon || 'fa-shirt';
        document.getElementById('edit-srv-icon').value = currentIcon;
        
        // رسم شبكة الأيقونات وتحديد الأيقونة الحالية
        const iconGrid = document.getElementById('edit-icon-picker');
        iconGrid.innerHTML = '';
        availableIcons.forEach(icon => {
            const iDiv = document.createElement('div');
            iDiv.className = 'icon-option';
            if (icon === currentIcon) iDiv.classList.add('selected'); // تحديد الأيقونة الحالية
            
            iDiv.innerHTML = `<i class="fa-solid ${icon}"></i>`;
            iDiv.onclick = function() {
                // إزالة التحديد عن الكل
                document.querySelectorAll('#edit-icon-picker .icon-option').forEach(el => el.classList.remove('selected'));
                // تحديد العنصر المختار
                this.classList.add('selected');
                // حفظ اسم الأيقونة في الحقل المخفي
                document.getElementById('edit-srv-icon').value = icon;
            };
            iconGrid.appendChild(iDiv);
        });
    }
};

window.saveEditedService = () => {
    const id = document.getElementById('edit-srv-select').value;
    const name = document.getElementById('edit-srv-name').value;
    const newIcon = document.getElementById('edit-srv-icon').value; // جلب الأيقونة المحددة
    
    // سحب القيم وإعطاء 0 كقيمة افتراضية إذا كان الحقل فارغاً
    const priceWash = parseFloat(document.getElementById('edit-srv-price-wash').value) || 0;
    const priceIron = parseFloat(document.getElementById('edit-srv-price-iron').value) || 0;
    const priceWashOnly = parseFloat(document.getElementById('edit-srv-price-wash-only').value) || 0;

    if(!id || !name) return alert('الرجاء اختيار الخدمة وتحديد الاسم');
    if(priceWash === 0 && priceIron === 0 && priceWashOnly === 0) return alert('يجب تسعير خدمة واحدة على الأقل!');

    const index = localData.catalog.findIndex(i => i.id === id);
    if(index > -1) {
        localData.catalog[index].name = name;
        localData.catalog[index].icon = newIcon; // حفظ الأيقونة الجديدة
        localData.catalog[index].prices.wash_iron = priceWash;
        localData.catalog[index].prices.iron_only = priceIron;
        localData.catalog[index].prices.wash_only = priceWashOnly;
        
        saveDataToCloud();
        renderItems();
        window.closeModals();
    }
};

window.openDeleteServiceModal = () => {
    if(!localData.catalog || localData.catalog.length === 0) return alert('لا توجد خدمات لحذفها');
    const select = document.getElementById('delete-srv-select');
    select.innerHTML = '<option value="" disabled selected>-- اختر الخدمة لحذفها --</option>';
    localData.catalog.forEach(item => { select.innerHTML += `<option value="${window.escapeHTML(String(item.id))}">${window.plainText(item.name)}</option>`; });
    document.getElementById('modal-delete-service').style.display = 'flex';
};

window.confirmDeleteService = () => {
    const id = document.getElementById('delete-srv-select').value;
    if(!id) return alert('الرجاء اختيار خدمة أولاً');
    
    const index = localData.catalog.findIndex(i => i.id === id);
    if(index > -1) {
        localData.catalog.splice(index, 1);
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

    let startVal = parseFloat(discountInput.value) || 0;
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
    tbody.innerHTML = '';
    
    let subTotal = 0;
    
    // 1. حساب المنتجات والمجموع الفرعي
    currentCart.forEach((item, index) => {
        const itemTotal = item.price * item.qty;
        subTotal += itemTotal;
        let serviceClass = 'srv-iron';
        if(item.service === 'wash_iron') serviceClass = 'srv-wash-iron';
        else if(item.service === 'wash_only') serviceClass = 'srv-wash-only';

        tbody.innerHTML += `
            <tr>
                <td>${index + 1}</td>
                <td>${window.plainText(item.name)} <br><span class="service-type ${serviceClass}">${window.plainText(item.serviceName)}</span></td>
                <td>${item.price.toLocaleString()}</td>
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
        `;
    });
    
    // 2. حساب الخصم وقفل الحماية الذكي
    const discountInput = document.getElementById('cart-discount');
    let discountVal = 0;
    if (discountInput && discountInput.value) {
        discountVal = parseFloat(discountInput.value) || 0;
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
    return 'ROYAL-' + Math.random().toString(36).substr(2, 4).toUpperCase() + Date.now().toString().slice(-4);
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
            document.getElementById('checkout-deposit').value = inv.customer.paid || 0;
        }
    } else {
        // وضع "طلب جديد": تصفير الحقول
        document.getElementById('checkout-name').value = '';
        document.getElementById('checkout-phone').value = '';
        document.getElementById('checkout-pickup-date').value = '';
        document.getElementById('checkout-pickup-time').value = '';
        document.getElementById('checkout-deposit').value = '0';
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
    const name = window.escapeHTML(document.getElementById('checkout-name').value.trim());
    const phone = window.escapeHTML(document.getElementById('checkout-phone').value.trim());
    const pickupDate = document.getElementById('checkout-pickup-date').value;
    const pickupTime = document.getElementById('checkout-pickup-time').value;
    const newDeposit = parseFloat(document.getElementById('checkout-deposit').value) || 0;

    if(!name) return window.showAlert('يرجى إدخال اسم الزبون.', 'warning');
    if(newDeposit < 0) return window.showAlert('لا يمكن إدخال عربون سالب.', 'error');

    // حساب المجموع الفرعي والخصم والمبلغ الكلي
    const subTotal = currentCart.reduce((sum, item) => sum + (item.price * item.qty), 0);
    const discountVal = parseFloat(document.getElementById('cart-discount').value) || 0;
    if(discountVal < 0) return window.showAlert('لا يمكن إدخال خصم سالب.', 'error');
    const total = Math.max(0, subTotal - discountVal);

    let editingIndex = -1;
    let oldInv = null;
    let depositToSave = newDeposit;
    if (editingInvoiceId) {
        editingIndex = localData.invoices.findIndex(i => i.id === editingInvoiceId);
        if (editingIndex === -1) return window.showAlert('لم أعد العثور على الطلب، حدّث الصفحة.', 'error');
        oldInv = localData.invoices[editingIndex];
        if (oldInv.type !== 'active') return window.showAlert('لم يعد هذا الطلب نشطاً؛ تم إلغاء التعديل لحماية الفاتورة.', 'error');

        const originalDeposit = oldInv.customer ? (oldInv.customer.paid || 0) : 0;
        const sameDay = oldInv.date === getRealTime().date;
        if (!sameDay && Math.abs(newDeposit - originalDeposit) > 0.001) {
            return window.showAlert('لا يمكن تغيير عربون طلب من يوم سابق حتى لا تتغيّر حسابات الأيام السابقة.', 'warning');
        }
        depositToSave = sameDay ? newDeposit : originalDeposit;
    }

    if(depositToSave > total) return window.showAlert('العربون أكبر من المبلغ الكلي!', 'error');
    let savedInvoice = null;

    // === حالة (تعديل طلب موجود) ===
    if (editingInvoiceId) {
        const index = editingIndex;
        const oldInvoiceSnapshot = JSON.parse(JSON.stringify(oldInv));
        const vipSnapshot = {
            wasVip: oldInv.paymentType === 'subscription' || oldInv.paymentType === 'mixed' || !!(oldInv.notes && oldInv.notes.includes('VIP')),
            ownerName: oldInv.customer ? (oldInv.customer.name || '') : ''
        };

        const oldDeposit = oldInv.customer ? (oldInv.customer.paid || 0) : 0;
        const sameDay = oldInv.date === getRealTime().date;
        const depositDifference = depositToSave - oldDeposit;
        if (depositDifference !== 0 && sameDay) {
            localData.dailySalesCash += depositDifference;
        }

        localData.invoices[index].items = [...currentCart];
        localData.invoices[index].total = total;
        localData.invoices[index].subTotal = subTotal;
        localData.invoices[index].discount = discountVal;
        localData.invoices[index].notes = document.getElementById('cart-notes').value;
        localData.invoices[index].customer = { name, phone, pickupDate, pickupTime, paid: depositToSave, remaining: total - depositToSave };
        savedInvoice = localData.invoices[index];

        window.rebalanceVipOnEdit(savedInvoice, total, vipSnapshot, depositToSave);

        window.logAction('تعديل طلب', `تعديل طلب رقم: ${oldInv.dailyNumber || oldInv.id}`, total, { oldInvoice: oldInvoiceSnapshot, newCart: currentCart });

        const editedPatch = {
            items: savedInvoice.items,
            total: savedInvoice.total,
            subTotal: savedInvoice.subTotal,
            discount: savedInvoice.discount,
            notes: savedInvoice.notes,
            customer: savedInvoice.customer
        };
        if (savedInvoice.paymentType) editedPatch.paymentType = savedInvoice.paymentType;
        if (savedInvoice.subscriptionId) editedPatch.subscriptionId = savedInvoice.subscriptionId;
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
        if(newDeposit > 0) localData.dailySalesCash += newDeposit;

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
    if (savedInvoice && document.getElementById('auto-print') && document.getElementById('auto-print').checked) {
        const targetInvoice = savedInvoice;
        setTimeout(() => {
            try {
                const printing = window.printInvoice(targetInvoice);
                if (printing && typeof printing.catch === 'function') {
                    printing.catch(e => console.error('خطأ في الطباعة', e));
                }
            } catch(e) { console.error('خطأ في الطباعة', e); }
        }, 400);
    }
    
    editingInvoiceId = null; // تصفير متغير التعديل بأمان
};

window.rebalanceVipOnEdit = (inv, newTotal, info, deposit) => {
    if (!info.wasVip) return;
    const subscriptions = Array.isArray(localData.subscriptions) ? localData.subscriptions : [];
    const sub = subscriptions.find(item => item.id && item.id === inv.subscriptionId)
        || subscriptions.find(item => item.customerName === info.ownerName);
    if (!sub) return;

    const subInvoices = Array.isArray(sub.invoices) ? sub.invoices : [];
    const invInSub = subInvoices.findIndex(item => item.id === inv.id);
    if (invInSub === -1) return;

    const toNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0;
    const depositAmount = Math.min(Math.max(0, toNumber(deposit)), Math.max(0, toNumber(newTotal)));
    const dueAfterDeposit = Math.max(0, toNumber(newTotal) - depositAmount);

    sub.consumedAmount = Math.max(0, toNumber(sub.consumedAmount) - toNumber(subInvoices[invInSub].deducted));
    const subBalance = Math.max(0, toNumber(sub.totalValue) - sub.consumedAmount);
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

    const mixedPayments = (localData.payments || []).filter(payment => {
        if (payment.type !== 'دفع مختلط (VIP + كاش)') return false;
        return payment.invoiceId === inv.id
            || (Array.isArray(payment.allocations) && payment.allocations.some(item => item.invoiceId === inv.id))
            || paymentMatchesInvoice(payment, inv);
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

    const notesText = inv.notes || '';
    const vipMark = notesText.indexOf('💳');
    const baseNotes = vipMark === -1 ? notesText.trim() : notesText.slice(0, vipMark).replace(/\s*\|\s*$/, '').trim();
    const remainingBalText = (toNumber(sub.totalValue) - sub.consumedAmount).toLocaleString();
    inv.notes = (baseNotes ? baseNotes + ' | ' : '') + `💳 دُفعت عبر فئة VIP (خُصم ${newDeducted.toLocaleString()} د.ع). المتبقي من الباقة: ${remainingBalText} د.ع.` + (newCash > 0 ? ` (المتبقي دُفع كاش: ${newCash.toLocaleString()} د.ع)` : '');
    inv.paymentType = newCash > 0 ? 'mixed' : 'subscription';

    update(ref(database, 'royal_data/subscriptions/' + sub.id), sub);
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
            div.innerHTML = `${window.plainText(c.name)} <span style="color:#888; font-size:12px;">(${c.phone ? window.plainText(c.phone) : 'بدون رقم'})</span>`;
            div.onclick = () => {
                document.getElementById('checkout-name').value = window.decodeText(c.name);
                document.getElementById('checkout-phone').value = window.decodeText(c.phone || '');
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
    tbody.innerHTML = '';

    let filterText = document.getElementById('inv-search-text')?.value.toLowerCase() || '';
    let dateFilter = document.getElementById('inv-date-filter')?.value;

    // الافتراضي: عرض فواتير اليوم فقط لحماية الذاكرة وتسريع الفتح
    if (!dateFilter) {
        dateFilter = getRealTime().date;
        if (document.getElementById('inv-date-filter')) document.getElementById('inv-date-filter').value = dateFilter;
    }

    const startTimestamp = new Date(dateFilter + 'T00:00:00').getTime();
    const endTimestamp = new Date(dateFilter + 'T23:59:59').getTime();
    /* البحث نصّي عبر كل الأيام: العنوان يوعد بالبحث بالاسم أو الرقم، وكان
       محصوراً في يوم واحد فيخفي فواتير الزبون القديمة بلا أن يدري أحد */
    const searchAll = !!filterText;

    const sorted = (localData.invoices || []).slice().sort((a,b) => (b.timestamp || 0) - (a.timestamp || 0));

    let rowsHTML = '';
    sorted.forEach(inv => {
        // حماية الذاكرة: استثناء فواتير الأيام الأخرى (إلا أثناء البحث)
        if (!searchAll && (inv.timestamp < startTimestamp || inv.timestamp > endTimestamp)) return;
        
        // إخفاء الطلبات قيد الانتظار (Active) من هذه القائمة لتبقى في المستودع فقط
        if (inv.type === 'active') return;
        
        let customerName = window.decodeText(inv.customer ? inv.customer.name : '').toLowerCase();
        let invoiceIdText = window.decodeText(inv.id || '');
        if (filterText && !invoiceIdText.toLowerCase().includes(filterText) && !customerName.includes(filterText)) return;

        let typeStr = inv.type === 'cash' ? 'نقدي (كاش)' : (inv.type === 'electronic' ? 'إلكتروني' : 'آجل');
        const safeInvoiceId = window.escapeHTML(String(inv.id));
        rowsHTML += `
            <tr>
                <td>${window.plainText(inv.date)}</td>
                <td>${window.plainText(inv.customer?.name || 'عميل نقدي')}</td>
                <td>${typeStr}</td>
                <td>${inv.total.toLocaleString()}</td>
                <td>
                    <i class="fa-solid fa-eye action-icon" data-inv-id="${safeInvoiceId}" onclick="window.viewInvoice(this.getAttribute('data-inv-id'))" title="عرض"></i>
                    <i class="fa-solid fa-pen action-icon" style="color: #4a90e2;" data-inv-id="${safeInvoiceId}" onclick="window.editInvoice(this.getAttribute('data-inv-id'))" title="تعديل"></i>
                    <i class="fa-solid fa-trash action-icon" style="color: var(--red-danger);" data-inv-id="${safeInvoiceId}" onclick="window.deleteInvoice(this.getAttribute('data-inv-id'))" title="حذف"></i>
                </td>
            </tr>
        `;
    });
    tbody.innerHTML = rowsHTML;
    document.getElementById('modal-invoices').style.display = 'flex';
};

window.filterInvoices = () => window.openPreviousInvoices();

window.editInvoice = (id) => {
    const invoice = localData.invoices.find(i => i.id === id);
    if(invoice) {
        if(invoice.type !== 'active') return window.showAlert('لم يعد هذا الطلب نشطاً؛ لا يمكن تعديله بعد التسليم أو البيع الآجل.', 'error');
        
        currentCart = JSON.parse(JSON.stringify(invoice.items));
        document.getElementById('cart-notes').value = invoice.notes || '';
        
        // جلب الخصم القديم للفاتورة وعرضه
        const discountInput = document.getElementById('cart-discount');
        if (discountInput) discountInput.value = invoice.discount || 0;
        
        editingInvoiceId = invoice.id;
        renderCart();
        window.closeModals();
        
        // التدخل الجراحي: إخفاء زر (بيع) وإظهار زر (حفظ التعديلات)
        document.getElementById('btn-main-checkout').style.display = 'none';
        document.getElementById('btn-save-edit').style.display = 'flex';
    } else {
        window.showAlert('لم أعد العثور على هذه الفاتورة؛ حدّث القائمة وحاول مجدداً.', 'error');
    }
};

window.saveEditedInvoice = () => {
    const newSubTotal = currentCart.reduce((sum, item) => sum + (item.price * item.qty), 0);
    const discountInput = document.getElementById('cart-discount');
    const newDiscount = parseFloat(discountInput ? discountInput.value : 0) || 0;
    const newTotal = Math.max(0, newSubTotal - newDiscount);

    const oldIndex = localData.invoices.findIndex(i => i.id === editingInvoiceId);
    const oldInvoice = localData.invoices[oldIndex];
    
    // 1. معالجة الفواتير المدفوعة جزئياً أو كلياً عبر اشتراك VIP
    if (oldInvoice.paymentType === 'subscription' || oldInvoice.paymentType === 'mixed' || (oldInvoice.notes && oldInvoice.notes.includes('VIP'))) {
        const subIndex = (localData.subscriptions || []).findIndex(s => s.customerName === (oldInvoice.customer?.name || ''));
        if (subIndex > -1) {
            const sub = localData.subscriptions[subIndex];
            // البحث عن تفاصيل الخصم القديم داخل الباقة
            const invIndexInSub = (sub.invoices || []).findIndex(i => i.id === oldInvoice.id);
            
            if (invIndexInSub > -1) {
                const oldDeducted = sub.invoices[invIndexInSub].deducted;
                const oldCash = sub.invoices[invIndexInSub].cash;
                
                // إعادة الرصيد القديم للباقة
                sub.consumedAmount -= oldDeducted;
                
                let subBalance = sub.totalValue - sub.consumedAmount;
                let newDeducted = Math.min(newTotal, subBalance);
                let newCashAmount = newTotal - newDeducted;
                
                // تطبيق الرصيد الجديد
                sub.consumedAmount += newDeducted;
                sub.invoices[invIndexInSub].deducted = newDeducted;
                sub.invoices[invIndexInSub].cash = newCashAmount;
                
                // تحديث الفاتورة
                oldInvoice.customer.remainingPaid = newCashAmount;
                oldInvoice.customer.subDeducted = newDeducted;
                
                let remainingBalText = (sub.totalValue - sub.consumedAmount).toLocaleString();
                // استخراج الملاحظات القديمة بدون جزء الـ VIP لتحديثها
                let baseNotes = (oldInvoice.notes || '').split('| 💳')[0].trim();
                oldInvoice.notes = (baseNotes ? baseNotes + ' | ' : '') + `💳 دُفعت عبر فئة VIP (خُصم ${newDeducted.toLocaleString()} د.ع). المتبقي من الباقة: ${remainingBalText} د.ع.` + (newCashAmount > 0 ? ` (المتبقي دُفع كاش: ${newCashAmount.toLocaleString()} د.ع)` : '');
                
                oldInvoice.paymentType = newCashAmount > 0 ? 'mixed' : 'subscription';
                
                // تحديث السحابة باشتراك الـ VIP
                update(ref(database, 'royal_data/subscriptions/' + sub.id), sub);
                
                // مزامنة دفعة الكاش المستقلة مع المبلغ الجديد حتى لا يبقى مبلغ قديم في سجل الدفعات
                const mixedPayIndex = (localData.payments || []).findIndex(p =>
                    p.type === 'دفع مختلط (VIP + كاش)' && paymentMatchesInvoice(p, oldInvoice)
                );
                if (newCashAmount > 0) {
                    if (mixedPayIndex > -1) {
                        localData.payments[mixedPayIndex].amount = newCashAmount;
                        update(ref(database, 'royal_data/payments/' + localData.payments[mixedPayIndex].id), { amount: newCashAmount });
                    } else {
                        const syncT = getRealTime();
                        const syncPayId = 'PAY-' + syncT.timestamp;
                        const syncPayment = {
                            id: syncPayId, timestamp: syncT.timestamp, date: syncT.date,
                            type: 'دفع مختلط (VIP + كاش)', amount: newCashAmount,
                            details: `متبقي فاتورة ${oldInvoice.dailyNumber || oldInvoice.id} للزبون ${sub.customerName}`
                        };
                        if(!localData.payments) localData.payments = [];
                        localData.payments.push(syncPayment);
                        set(ref(database, 'royal_data/payments/' + syncPayId), syncPayment);
                    }
                } else if (mixedPayIndex > -1) {
                    const stalePayId = localData.payments[mixedPayIndex].id;
                    localData.payments.splice(mixedPayIndex, 1);
                    remove(ref(database, 'royal_data/payments/' + stalePayId));
                }
            }
        }
    }

    // 2. تحديث الكاصة اليومية للفواتير العادية والمختلطة
    if (oldInvoice.date === getRealTime().date) {
        if(oldInvoice.type === 'cash' || oldInvoice.paymentType === 'mixed' || oldInvoice.paymentType === 'cash') localData.dailySalesCash -= oldInvoice.total;
        if(oldInvoice.type === 'electronic' || oldInvoice.paymentType === 'electronic') localData.dailySalesElectronic -= oldInvoice.total;
        
        if(oldInvoice.type === 'cash' || oldInvoice.paymentType === 'mixed' || oldInvoice.paymentType === 'cash') localData.dailySalesCash += newTotal;
        if(oldInvoice.type === 'electronic' || oldInvoice.paymentType === 'electronic') localData.dailySalesElectronic += newTotal;
    }

    localData.invoices[oldIndex].items = [...currentCart];
    localData.invoices[oldIndex].total = newTotal;
    localData.invoices[oldIndex].subTotal = newSubTotal;
    localData.invoices[oldIndex].discount = newDiscount;
    // تحديث الملاحظات العادية إذا لم تكن فاتورة VIP
    if (!(oldInvoice.paymentType === 'subscription' || oldInvoice.paymentType === 'mixed' || (oldInvoice.notes && oldInvoice.notes.includes('VIP')))) {
         localData.invoices[oldIndex].notes = document.getElementById('cart-notes').value;
    }

    // مزامنة الذمة المرتبطة: تعديل مبلغ فاتورة آجلة مسلّمة يجب أن يعكس على الدين المتبقي
    if (localData.invoices[oldIndex].paymentType === 'credit') {
        const debtIndex = (localData.debts || []).findIndex(d => d.invoiceId === oldInvoice.id);
        if (debtIndex > -1) {
            const debt = localData.debts[debtIndex];
            debt.total = newTotal;
            debt.remaining = Math.max(0, newTotal - (debt.paid || 0));
            update(ref(database, 'royal_data/debts/' + debt.id), { total: debt.total, remaining: debt.remaining });
            if (localData.invoices[oldIndex].customer) localData.invoices[oldIndex].customer.remaining = debt.remaining;
        }
    }

    window.logAction('تعديل فاتورة', 'تعديل فاتورة رقم: ' + editingInvoiceId, newTotal, { oldInvoice: oldInvoice, newCart: currentCart });
    
    // تحديث الفاتورة في السحابة
    const invoiceRef = ref(database, 'royal_data/invoices/' + editingInvoiceId);
    update(invoiceRef, {
        items: localData.invoices[oldIndex].items,
        total: localData.invoices[oldIndex].total,
        subTotal: localData.invoices[oldIndex].subTotal,
        discount: localData.invoices[oldIndex].discount,
        notes: localData.invoices[oldIndex].notes,
        paymentType: localData.invoices[oldIndex].paymentType,
        customer: localData.invoices[oldIndex].customer
    });
    
    window.recalculateDailySales(); // إعادة الحساب لتأكيد الدقة
    updateUI();

    editingInvoiceId = null; currentCart = []; document.getElementById('cart-notes').value = '';
    localStorage.removeItem('cart_draft'); renderCart();

    document.getElementById('btn-save-edit').style.display = 'none';
    document.getElementById('btn-main-checkout').style.display = 'flex';
    window.showAlert('تم حفظ تعديلات الفاتورة بنجاح!', 'success');
};

window.deleteInvoice = (id) => {
    window.showConfirm('تحذير: هل أنت متأكد من حذف هذه الفاتورة نهائياً؟ لا يمكن التراجع عن هذا الإجراء.', () => {
        const index = localData.invoices.findIndex(i => i.id === id);
        if(index === -1) return window.showAlert('لم أعد العثور على هذه الفاتورة؛ حدّث القائمة.', 'error');
        const inv = localData.invoices[index];

        // 1. حذف الديون المرتبطة بها
        const debtIndex = (localData.debts || []).findIndex(d => d.invoiceId === inv.id);
        if (debtIndex > -1) {
            const debtId = localData.debts[debtIndex].id;
            localData.debts.splice(debtIndex, 1);
            if (debtId) remove(ref(database, 'royal_data/debts/' + debtId));
        }

        // 2. حذف أي دفعات مستقلة (Payments) مرتبطة برقم هذه الفاتورة (لضمان رجوع المبيعات)
        let paymentsToDelete = (localData.payments || []).filter(p => paymentMatchesInvoice(p, inv));
        
        paymentsToDelete.forEach(pDel => {
            const pIdx = localData.payments.findIndex(p => p.id === pDel.id);
            if(pIdx > -1) {
                localData.payments.splice(pIdx, 1);
                remove(ref(database, 'royal_data/payments/' + pDel.id));
            }
        });

        // 3. إرجاع رصيد الـ VIP إذا كانت مدفوعة باشتراك
        if (inv.paymentType === 'subscription' || inv.paymentType === 'mixed' || (inv.notes && inv.notes.includes('VIP'))) {
            let subIndex = (localData.subscriptions || []).findIndex(s => inv.subscriptionId && s.id === inv.subscriptionId);
            if (subIndex === -1) subIndex = (localData.subscriptions || []).findIndex(s => s.customerName === (inv.customer?.name || ''));
            if (subIndex > -1) {
                let sub = localData.subscriptions[subIndex];
                let invInSubIndex = (sub.invoices || []).findIndex(subI => subI.id === inv.id);
                if (invInSubIndex > -1) {
                    sub.consumedAmount -= sub.invoices[invInSubIndex].deducted;
                    sub.invoices.splice(invInSubIndex, 1);
                    update(ref(database, 'royal_data/subscriptions/' + sub.id), sub);
                }
            }
        }

        window.logAction('حذف فاتورة', 'تم حذف فاتورة رقم: ' + (inv.dailyNumber || inv.id), inv.total, inv);
        
        // 4. الحذف النهائي
        localData.invoices.splice(index, 1);
        remove(ref(database, 'royal_data/invoices/' + id));
        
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
    
    if(invoice.type === 'credit' && invoice.customer) {
        document.getElementById('view-inv-customer-row').style.display = 'block'; document.getElementById('view-inv-customer').innerText = invoice.customer.name;
    } else { document.getElementById('view-inv-customer-row').style.display = 'none'; }

    const tbody = document.getElementById('view-inv-items');
    tbody.innerHTML = '';
    invoice.items.forEach(item => {
        tbody.innerHTML += `<tr><td>${window.plainText(item.name)}</td><td>${window.plainText(item.serviceName)}</td><td>${item.qty}</td><td>${(item.price * item.qty).toLocaleString()}</td></tr>`;
    });
    document.getElementById('view-inv-total').innerText = invoice.total.toLocaleString();
    document.getElementById('btn-print-from-view').onclick = () => window.printInvoice(invoice);

    document.getElementById('modal-invoices').style.display = 'none';
    document.getElementById('modal-view-invoice').style.display = 'flex';
};

// ==========================================
// --- نظام مستودع الاستلام الجديد (Active Orders) ---
// ==========================================

window.openActiveOrders = () => {
    window.renderActiveOrders();
    document.getElementById('modal-active-orders').style.display = 'flex';
};

window.renderActiveOrders = () => {
    const tbody = document.getElementById('active-orders-body');
    if(!tbody) return;
    const rows = [];

    let filterText = document.getElementById('active-search-text')?.value.toLowerCase().trim() || '';

    let activeOrders = (localData.invoices || []).filter(inv => inv.type === 'active');
    
    // الترتيب الذكي: إذا كان هناك بحث، نرفع التطابق الدقيق للأعلى
    activeOrders.sort((a,b) => {
        if(filterText) {
            let aName = (a.customer && a.customer.name) ? a.customer.name.toLowerCase() : '';
            let bName = (b.customer && b.customer.name) ? b.customer.name.toLowerCase() : '';
            // إذا كان الاسم يبدأ بنص البحث نمنحه أولوية عالية جداً
            let aScore = aName.startsWith(filterText) ? 2 : (aName.includes(filterText) ? 1 : 0);
            let bScore = bName.startsWith(filterText) ? 2 : (bName.includes(filterText) ? 1 : 0);
            if(aScore !== bScore) return bScore - aScore; // الأكبر فوق
        }
        return b.timestamp - a.timestamp; // الافتراضي: الأحدث فوق
    });

    // دالة مساعدة لتمييز النص باللون الذهبي
    const escapedFilter = window.escapeHTML(filterText).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const highlight = (text) => {
        const safeText = window.plainText(text);
        if(!filterText || typeof text !== 'string') return safeText;
        const regex = new RegExp(`(${escapedFilter})`, "gi");
        return safeText.replace(regex, '<span style="background-color: rgba(212, 175, 55, 0.4); color: var(--gold); border-radius: 3px; padding: 0 2px;">$1</span>');
    };

    activeOrders.forEach(inv => {
        let custName = inv.customer ? inv.customer.name : 'بدون اسم';
        let custPhone = inv.customer ? (inv.customer.phone || '-') : '-';
        let dailyStr = inv.dailyNumber ? inv.dailyNumber.toString() : '';

        // إذا كان هناك فلتر ولم يطابق أي حقل، نتجاوزه
        const searchName = window.decodeText(custName).toLowerCase();
        const searchPhone = window.decodeText(custPhone).toLowerCase();
        if (filterText && !searchName.includes(filterText) && !searchPhone.includes(filterText) && !dailyStr.includes(filterText)) return;

        let pickupInfo = (inv.customer && inv.customer.pickupDate) ? `${inv.customer.pickupDate} ${inv.customer.pickupTime||''}` : 'غير محدد';
        let remaining = (inv.customer) ? inv.customer.remaining : inv.total;
        let deposit = (inv.customer) ? inv.customer.paid : 0;

        rows.push(`
            <tr data-order-id="${window.escapeHTML(String(inv.id))}" title="اضغط لفتح التسليم واختيار الدفع">
                <td style="font-weight: 900; font-size: 18px; color: var(--gold);">${highlight(dailyStr) || '-'}</td>
                <td style="font-weight: bold;">${highlight(custName)}</td>
                <td>${highlight(custPhone)}</td>
                <td>${window.plainText(pickupInfo)}</td>
                <td style="font-weight:bold;">${inv.total.toLocaleString()}</td>
                <td style="color:var(--green-success);">${deposit.toLocaleString()}</td>
                <td style="color:var(--red-danger); font-weight:900;">${remaining.toLocaleString()}</td>
                <td>
                    <i class="fa-solid fa-eye action-icon" style="color: var(--gold); font-size: 16px; margin: 0 5px;" data-id="${window.escapeHTML(String(inv.id))}" onclick="window.viewInvoice(this.getAttribute('data-id'))" title="عرض التفاصيل بسرعة"></i>
                    <i class="fa-solid fa-pen action-icon" style="color: #4a90e2; font-size: 16px; margin: 0 5px;" data-id="${window.escapeHTML(String(inv.id))}" onclick="window.editInvoice(this.getAttribute('data-id'))" title="تعديل القطع"></i>
                    <i class="fa-solid fa-trash action-icon" style="color: var(--red-danger); font-size: 16px; margin: 0 5px;" data-id="${window.escapeHTML(String(inv.id))}" onclick="window.deleteInvoice(this.getAttribute('data-id'))" title="حذف وإلغاء الطلب"></i>
                </td>
            </tr>
        `);
    });
    tbody.innerHTML = rows.join('');
};

// متغير عالمي لحفظ ID الطلب قيد الاستلام
let pendingPickupId = null;
const finalizingInvoiceIds = new Set();

window.confirmPickup = (id) => {
    const inv = localData.invoices.find(i => i.id === id);
    if(!inv || inv.type !== 'active') return window.showAlert('لم أعد العثور على طلب نشط لاستلامه.', 'error');
    
    pendingPickupId = id;
    const remaining = inv.customer ? inv.customer.remaining : inv.total;
    
    document.getElementById('pickup-amount-display').innerText = remaining.toLocaleString();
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
    
    uniqueCustomers.forEach(c => {
        select.innerHTML += `<option value="${window.escapeHTML(c.name)}" data-phone="${window.escapeHTML(c.phone || '')}">${window.plainText(c.name)}</option>`;
    });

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
    const name = window.escapeHTML(document.getElementById('credit-new-name').value.trim());
    const phone = window.escapeHTML(document.getElementById('credit-new-phone').value.trim());
    const paidNow = parseFloat(document.getElementById('credit-paid-now').value) || 0;
    
    if(!name) return window.showAlert('يرجى إدخال اسم الزبون لتسجيل الذمة', 'warning');

    const inv = localData.invoices.find(i => i.id === pendingPickupId);
    if(!inv || inv.type !== 'active' || finalizingInvoiceIds.has(inv.id)) return;
    
    let originalRemaining = inv.customer ? inv.customer.remaining : inv.total;
    if(!Number.isFinite(paidNow) || paidNow < 0) return window.showAlert('المبلغ المسدد غير صحيح.', 'error');
    if(paidNow > originalRemaining) return window.showAlert('المبلغ المسدد أكبر من المتبقي للطلب!', 'error');

    finalizingInvoiceIds.add(inv.id);
    queueMicrotask(() => finalizingInvoiceIds.delete(inv.id));
    const finalRemaining = originalRemaining - paidNow;

    // تسجيل دين جديد
    const realT = getRealTime();
    const debtId = 'DEBT-' + inv.id;
    const newDebt = {
        id: debtId, invoiceId: inv.id, timestamp: realT.timestamp, time: realT.time, date: realT.date,
        name: name, phone: phone,
        total: inv.total, paid: (inv.customer ? inv.customer.paid : 0) + paidNow,
        remaining: finalRemaining
    };
    if(!localData.debts) localData.debts = [];
    const existingDebtIndex = localData.debts.findIndex(debt => debt.id === debtId);
    if(existingDebtIndex === -1) localData.debts.push(newDebt);
    else localData.debts[existingDebtIndex] = newDebt;

    // تحديث الفاتورة للأرشفة
    inv.type = 'archived'; inv.paymentType = 'credit'; 
    if(!inv.customer) inv.customer = {};
    inv.customer.name = name; inv.customer.phone = phone;
    inv.customer.remainingPaid = paidNow; 
    inv.customer.remaining = finalRemaining; 

    const financialUpdates = {
        ['royal_data/debts/' + debtId]: newDebt,
        ['royal_data/invoices/' + inv.id]: { type: 'archived', paymentType: 'credit', customer: inv.customer }
    };

    if(paidNow > 0) {
        const creditPayId = 'PAY-' + inv.id + '-PICKUP';
        const creditPayment = {
            id: creditPayId, invoiceId: inv.id, timestamp: realT.timestamp, time: realT.time, date: realT.date,
            type: 'دفع كاش (متبقي طلب)', amount: paidNow,
            details: `استلام متبقي طلب (ذمة) ${inv.dailyNumber || inv.id}`
        };
        if(!localData.payments) localData.payments = [];
        const existingPaymentIndex = localData.payments.findIndex(payment => payment.id === creditPayId);
        if(existingPaymentIndex === -1) localData.payments.push(creditPayment);
        else localData.payments[existingPaymentIndex] = creditPayment;
        financialUpdates['royal_data/payments/' + creditPayId] = creditPayment;
    }
    update(ref(database), financialUpdates);
    window.logAction('تسليم طلب (ذمة)', `للزبون ${name} - سدد: ${paidNow} ومتبقي: ${finalRemaining}`, paidNow, inv);
    
    window.recalculateDailySales(); updateUI();
    document.getElementById('modal-pickup-credit').style.display = 'none';
    document.getElementById('modal-pickup-payment').style.display = 'none';
    window.openActiveOrders(); 
    window.showAlert('تم تسجيل الذمة وتسليم الطلب بنجاح!', 'success');
};

// التدخل الجراحي: التنفيذ الطبيعي للكاش والإلكتروني مع تسجيل الدفعة المستقلة
window.executeNormalPickup = (paymentType) => {
    const inv = localData.invoices.find(i => i.id === pendingPickupId);
    if(!inv || inv.type !== 'active' || finalizingInvoiceIds.has(inv.id)) return window.showAlert('لم أعد العثور على طلب نشط لاستلامه.', 'error');
    if(paymentType !== 'cash' && paymentType !== 'electronic') return window.showAlert('طريقة الدفع غير صحيحة.', 'error');
    finalizingInvoiceIds.add(inv.id);
    queueMicrotask(() => finalizingInvoiceIds.delete(inv.id));
    const remainingToPay = inv.customer ? inv.customer.remaining : inv.total;
    
    inv.type = 'archived'; inv.paymentType = paymentType; 
    if(inv.customer) {
        inv.customer.remainingPaid = remainingToPay;
        inv.customer.remaining = 0;
    }
    
    // إنشاء الدفعة المالية للمبلغ المتبقي لتسجيلها في اليوم الحالي (منع السفر عبر الزمن)
    const realT = getRealTime();
    const financialUpdates = {
        ['royal_data/invoices/' + inv.id]: { type: 'archived', paymentType: paymentType, customer: inv.customer }
    };
    if(remainingToPay > 0) {
        const paymentTypeStr = paymentType === 'cash' ? 'دفع كاش (متبقي طلب)' : 'دفع إلكتروني (متبقي طلب)';
        const paymentId = 'PAY-' + inv.id + '-PICKUP';
        const newPayment = {
            id: paymentId, invoiceId: inv.id, timestamp: realT.timestamp, time: realT.time, date: realT.date,
            type: paymentTypeStr, amount: remainingToPay, details: `استلام متبقي طلب ${inv.dailyNumber || inv.id}`
        };
        if(!localData.payments) localData.payments = [];
        const existingPaymentIndex = localData.payments.findIndex(payment => payment.id === paymentId);
        if(existingPaymentIndex === -1) localData.payments.push(newPayment);
        else localData.payments[existingPaymentIndex] = newPayment;
        financialUpdates['royal_data/payments/' + paymentId] = newPayment;
    }
    update(ref(database), financialUpdates);
    
    window.logAction('تسليم طلب', `الدفع: ${paymentType==='cash'?'كاش':'إلكتروني'}`, remainingToPay, inv);
    window.recalculateDailySales(); cacheLocalData();
    document.getElementById('modal-pickup-payment').style.display = 'none';
    window.openActiveOrders(); 
    window.showAlert('تم تسليم الطلب بنجاح!', 'success');
};

// ---------------- الصرفيات ----------------
window.openExpensesModal = () => { document.getElementById('modal-expenses').style.display = 'flex'; };

window.saveExpense = () => {
    const detail = document.getElementById('expense-detail').value.trim();
    const amount = parseFloat(document.getElementById('expense-amount').value);
    if(!detail || !Number.isFinite(amount) || amount <= 0) return alert('يرجى إدخال وصف ومبلغ صحيح أكبر من صفر');

    if(!localData.expenses) localData.expenses = [];
    const realT = getRealTime();
    const newExpense = { 
        id: 'EXP-' + realT.timestamp,
        timestamp: realT.timestamp,
        date: realT.date, 
        detail: detail, 
        amount: amount 
    };
    localData.expenses.push(newExpense);
    
    localData.dailySalesCash -= amount;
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
    tbody.innerHTML = '';
    
    // سحب الصرفيات مع الاحتفاظ برقم الفهرس الأصلي (لتسهيل التعديل والحذف) وترتيبها
    const sorted = (localData.expenses || []).map((e, index) => ({...e, originalIndex: index}))
        .sort((a, b) => (b.timestamp || b.originalIndex) - (a.timestamp || a.originalIndex));
    
    sorted.forEach(exp => {
        const expenseKey = exp.id ? 'id:' + exp.id : 'idx:' + exp.originalIndex;
        const safeDetail = window.plainText(exp.detail);
        tbody.innerHTML += `
            <tr>
                <td>${window.plainText(exp.date)}</td>
                <td>${safeDetail}</td>
                <td style="color:var(--red-danger); font-weight:bold;">${exp.amount.toLocaleString()}</td>
                <td>
                    <i class="fa-solid fa-pen action-icon" style="color: #4a90e2;" data-exp-key="${window.escapeHTML(expenseKey)}" onclick="window.openEditExpense(this.getAttribute('data-exp-key'))" title="تعديل"></i>
                    <i class="fa-solid fa-trash action-icon" style="color: var(--red-danger);" data-exp-key="${window.escapeHTML(expenseKey)}" onclick="window.deleteExpense(this.getAttribute('data-exp-key'))" title="حذف"></i>
                </td>
            </tr>
        `;
    });
    
    document.getElementById('modal-expenses').style.display = 'none';
    document.getElementById('modal-edit-expense').style.display = 'none';
    document.getElementById('modal-previous-expenses').style.display = 'flex';
};

let editingExpenseKey = null;
const findExpenseByKey = (key) => {
    if(typeof key !== 'string') return { expense: null, index: -1 };
    if(key.startsWith('idx:')) {
        const index = Number(key.slice(4));
        return { expense: localData.expenses[index] || null, index };
    }
    const id = key.slice(3);
    const index = localData.expenses.findIndex(exp => exp.id === id);
    return { expense: index === -1 ? null : localData.expenses[index], index };
};

window.openEditExpense = (key) => {
    const { expense: exp } = findExpenseByKey(key);
    if(!exp) return window.showAlert('لم أعد العثور على هذا المصروف؛ حدّث القائمة.', 'error');
    editingExpenseKey = key;
    document.getElementById('edit-expense-detail').value = window.decodeText(exp.detail);
    document.getElementById('edit-expense-amount').value = exp.amount;
    
    document.getElementById('modal-previous-expenses').style.display = 'none';
    document.getElementById('modal-edit-expense').style.display = 'flex';
};

window.saveEditedExpense = () => {
    const newDetail = document.getElementById('edit-expense-detail').value.trim();
    const newAmount = parseFloat(document.getElementById('edit-expense-amount').value);
    if(!newDetail || !Number.isFinite(newAmount) || newAmount <= 0) return alert('يرجى إدخال وصف ومبلغ صحيح أكبر من صفر');

    const { expense: oldExp, index } = findExpenseByKey(editingExpenseKey);
    if(!oldExp) return window.showAlert('لم أعد العثور على المصروف، حدّث القائمة.', 'error');
    const oldExpenseSnapshot = JSON.parse(JSON.stringify(oldExp));
    
    if(oldExp.date === getRealTime().date) {
        localData.dailySalesCash += oldExp.amount; 
        localData.dailySalesCash -= newAmount;     
    }

    localData.expenses[index].detail = newDetail;
    localData.expenses[index].amount = newAmount;
    window.logAction('تعديل مصروف', 'تعديل من: ' + oldExp.detail, newAmount, { oldExpense: oldExpenseSnapshot, newExpense: {detail: newDetail, amount: newAmount} });

    if (oldExp.id) {
        update(ref(database, 'royal_data/expenses/' + oldExp.id), {
            detail: newDetail,
            amount: newAmount
        });
    }
    
    window.recalculateDailySales();
    updateUI();
    editingExpenseKey = null;
    window.openPreviousExpenses(); 
};

window.deleteExpense = (key) => {
    const { expense: exp, index } = findExpenseByKey(key);
    if(!exp) return window.showAlert('لم أعد العثور على المصروف، حدّث القائمة.', 'error');
    window.showConfirm('هل أنت متأكد من حذف هذا المصروف نهائياً؟ سيتم إرجاع مبلغه لصندوق اليوم.', () => {
        const current = findExpenseByKey(key);
        if(!current.expense) return;
        
        if(current.expense.date === getRealTime().date) {
            localData.dailySalesCash += current.expense.amount;
        }

        window.logAction('حذف مصروف', current.expense.detail, current.expense.amount, current.expense);
        localData.expenses.splice(current.index, 1);
        
        if (current.expense.id) {
            remove(ref(database, 'royal_data/expenses/' + current.expense.id));
        }
        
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

window.unlockPartnerTx = () => {
    const pin = document.getElementById('partner-tx-pin').value;
       if (pin === '2003') {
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
    let amount = parseFloat(document.getElementById('partner-tx-amount').value);
    let reason = document.getElementById('partner-tx-reason').value || 'بدون تفاصيل';

    if (!typeRadio) return window.showAlert('يرجى اختيار نوع العملية (سحب أو إيداع)', 'warning');
    if (!account) return window.showAlert('يرجى اختيار حساب الشريك', 'warning');
    if (isNaN(amount) || amount <= 0) return window.showAlert('يرجى إدخال مبلغ صحيح', 'warning');

    let type = typeRadio.value;
    let txId = 'PTX-' + Date.now();
    const realT = getRealTime();
    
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
    
    if(document.getElementById('admin-screen').classList.contains('active-screen')) window.updateAdminDashboard();
    window.closeModals();
    window.showAlert(`تم تسجيل ${type} بنجاح لحساب ${account}`, 'success');
};

// ---------------- تحديث الـ UI (مبيعات اليوم) ----------------
let lastSalesTotal = 0;
function updateUI() {
    let dailyTotal = (localData.dailySalesCash || 0) + (localData.dailySalesElectronic || 0);
    const display = document.getElementById('daily-sales-val');
    const wrapper = document.getElementById('daily-sales-display');
    
    if(dailyTotal > lastSalesTotal) { wrapper.classList.add('increase'); setTimeout(()=>wrapper.classList.remove('increase'), 500); } 
    else if (dailyTotal < lastSalesTotal) { wrapper.classList.add('decrease'); setTimeout(()=>wrapper.classList.remove('decrease'), 500); }
    
    animateValue(display, lastSalesTotal, dailyTotal, 500);
    lastSalesTotal = dailyTotal;
    
    if(document.getElementById('admin-screen').classList.contains('active-screen')) window.updateAdminDashboard();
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
// متغير قفل النظام الذكي لمنع التداخل بين النقر والسحب
window.isSwipeNavigating = false; 

window.switchAdminTab = (tab, animationType = 'fade-in') => {
    if (!secureAdminToken) { window.exitToMain(); return window.showAlert('محاولة وصول غير مصرح بها!', 'error'); }
    
    // 🛡️ جدار الحماية: منع النقر على الأزرار السفلية نهائياً إذا كان النظام مشغولاً بحركة سحب حالية
    if (window.isSwipeNavigating && animationType !== 'none') return;

    sessionStorage.setItem('admin_tab', tab); 
    
    document.querySelectorAll('.admin-section').forEach(s => {
        // 💥 الضربة القاضية للجليتش: مسح أي إحداثيات أو أبعاد عالقة من عمليات سحب سابقة
        s.style.cssText = ''; 
        s.classList.remove('active', 'slide-from-left', 'slide-from-right', 'fade-in');
    });
    document.querySelectorAll('.admin-nav-btn, .bottom-nav-btn').forEach(b => b.classList.remove('active')); 
    
    const targetSection = document.getElementById(`admin-${tab}`);
    if (targetSection) {
        targetSection.classList.add('active');
        if (animationType !== 'none') targetSection.classList.add(animationType);
    }
    
    document.querySelectorAll(`.admin-nav-btn[onclick*="'${tab}'"], .bottom-nav-btn[onclick*="'${tab}'"]`).forEach(btn => {
        btn.classList.add('active');
    });

    if (tab === 'invoice-designer') {
        if (window.initFabricStudio) window.initFabricStudio();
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

    /* فهرس كل الأيام: نفس أرقام جدول التقارير اليومية لكن بلا فلتر الشهر.
       يحتاجه تبويب «اليومية» على الجوال ليرى أمس أو يوماً مختاراً ولو كان
       فلتر المالية واقفاً على شهرٍ غيره. يُبنى في نفس الحلقة وبالنفس نفسه،
       فلا يوجد حساب موازٍ يخالف الجدول يوماً. */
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

        let amountCash = 0;
        let amountElectronic = 0;

        if (inv.type === 'active' && inv.customer) amountCash = inv.customer.paid; // العربون المدفوع لحظة الطلب
        else if (inv.type === 'cash') amountCash = inv.total;
        else if (inv.type === 'electronic') amountElectronic = inv.total;
        else if (inv.type === 'archived' && inv.customer) amountCash = inv.customer.paid; // العربون فقط (المتبقي في Payments)

        const inMonth = isAllTime || monthStr === selectedMonth;
        if (inMonth) {
            totalSalesCash += amountCash;
            totalSalesElectronic += amountElectronic;
        }

        if (amountCash > 0 || amountElectronic > 0) {
            const amt = amountCash + amountElectronic;
            if (inMonth) dayRec(dailyReports, dayStr, invDate.getTime()).sales += amt;
            dayRec(allDays, dayStr, invDate.getTime()).sales += amt;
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
        /* البيع اليومي في الجدول والفهرس من عملية واحدة: إن غاب الفلتر غاب
           الجدول وحده، وبقي الفهرس شاهداً ليوم الأمس. */
        const put = (v) => { if (inMonth) dailyReports[dayStr].sales += v; allRec.sales += v; };
        const note = (txt) => { if (inMonth) dailyReports[dayStr].details.push(txt); allRec.details.push(txt); };

        // الدفعات الإلكترونية
        if (pay.type === 'دفع إلكتروني (متبقي طلب)') {
            if (inMonth) totalSalesElectronic += pay.amount;
            put(pay.amount);
        }
        // خصم الأموال المسترجعة
        else if (pay.type === 'إلغاء اشتراك VIP') {
            if (inMonth) totalSalesCash -= pay.amount;
            put(-pay.amount);
            note(`استرجاع: -${pay.amount}`);
        }
        // الكاش الداخل (تسديد ذمم، اشتراكات VIP، ومتبقي الطلبات)
        else {
            if (inMonth) totalSalesCash += pay.amount;
            put(pay.amount);
            /* الفهرس يُبنى لكل الأيام لا لشهر الفلتر، فالفحص صار يعمل على
               سجلات كانت خارج الطريق سابقاً — سلامٌ من نوع الحقل قبل الفحص. */
            if (String(pay.type || '').includes('VIP')) note(`VIP: +${pay.amount}`);
        }
    });

    /* الفهرس كامل يُسلَّم للقراءة فقط؛ لا يلمسه جدول ولا مجاميع. */
    window.royalDailyIndex = allDays;

    // صافي الربح = البيع الكلي − المصروفات
    let netProfit = (totalSalesCash + totalSalesElectronic) - totalExpenses;

    // تحديث الأرقام العلوية للآدمن
    let cashEl = document.getElementById('admin-month-sales-cash');
    if(cashEl) cashEl.innerText = totalSalesCash.toLocaleString() + ' د.ع';
    let elecEl = document.getElementById('admin-month-sales-electronic');
    if(elecEl) elecEl.innerText = totalSalesElectronic.toLocaleString() + ' د.ع';
    let expEl = document.getElementById('admin-month-expenses');
    if(expEl) expEl.innerText = totalExpenses.toLocaleString() + ' د.ع';
    let netEl = document.getElementById('admin-net-profit');
    if(netEl) netEl.innerText = netProfit.toLocaleString() + ' د.ع';

    // توليد جدول التقارير اليومية
    const dailyTbody = document.getElementById('admin-daily-reports-body');
    if(dailyTbody) {
        dailyTbody.innerHTML = '';
        const sortedDays = Object.keys(dailyReports).sort((a, b) => dailyReports[b].timestamp - dailyReports[a].timestamp);

        sortedDays.forEach(day => {
            let data = dailyReports[day];
            let dayName = new Intl.DateTimeFormat('ar-IQ', { weekday: 'long' }).format(new Date(data.timestamp));
            let net = data.sales - data.expenses;
            
            dailyTbody.innerHTML += `
                <tr onclick="window.viewDayTransactions('${day}')" class="interactive-row">
                    <td>${day}</td>
                    <td style="color:var(--gold);">${dayName}</td>
                    <td style="color:var(--green-success); font-weight:bold;">${data.sales.toLocaleString()}</td>
                    <td style="color:var(--red-danger); font-weight:bold;">${data.expenses.toLocaleString()}</td>
                    <td style="font-size:12px;">${data.details.join('، ') || '-'}</td>
                    <td style="font-weight:bold; color:${net >= 0 ? 'var(--green-success)' : 'var(--red-danger)'};">${net.toLocaleString()}</td>
                </tr>
            `;
        });
    }

    // استدعاء محرك البينتو لتحديث أرقام القطع فوراً
    if(window.updateBentoBox) window.updateBentoBox();

    // قسم الديون
    const debtsTbody = document.getElementById('debts-table-body');
    if (debtsTbody) {
        debtsTbody.innerHTML = '';
        let groupedDebts = {};
        (localData.debts || []).forEach(d => {
            if(d.remaining > 0) {
                if(!groupedDebts[d.name]) groupedDebts[d.name] = { phone: d.phone, totalRemaining: 0, invoices: [] };
                groupedDebts[d.name].totalRemaining += d.remaining;
                groupedDebts[d.name].invoices.push(d.invoiceId);
            }
        });

        for (let customerName in groupedDebts) {
            let data = groupedDebts[customerName];
            let invList = data.invoices.join(' ، '); 
            debtsTbody.innerHTML += `<tr>
                <td style="font-weight:bold; font-size:16px;">${window.plainText(customerName)}</td>
                <td>${data.phone ? window.plainText(data.phone) : '-'}</td>
                <td style="font-size:12px; color:var(--text-gray);">${window.plainText(invList)}</td>
                <td style="color:var(--red-danger); font-weight:bold; font-size:18px;">${data.totalRemaining.toLocaleString()}</td>
                <td><button class="top-bar-btn" style="background:#4a90e2; color:white; border-color:#4a90e2;" data-debt-name="${window.escapeHTML(customerName)}" onclick="window.payDebtByName(this.getAttribute('data-debt-name'))">تسديد دفعة</button></td>
            </tr>`;
        }
    }

    // ==========================================
    // --- محرك الذكاء المالي: إحصائيات الزبائن ---
    // ==========================================
    let customerAnalytics = {};

    // تجميع البيانات من الفواتير لجميع الأوقات
    (localData.invoices || []).forEach(inv => {
        if (inv.customer && inv.customer.name && inv.customer.name.trim() !== "" && inv.customer.name !== "عميل نقدي") {
            let cName = inv.customer.name;
            if (!customerAnalytics[cName]) {
                customerAnalytics[cName] = { name: cName, spent: 0, visits: 0, phone: inv.customer.phone || '-' };
            }
            customerAnalytics[cName].visits += 1;
            
            // حساب المبلغ المدفوع الكلي من هذه الفاتورة
            if (inv.type === 'active' || inv.type === 'archived') {
                customerAnalytics[cName].spent += (inv.total || 0); // نجمع القيمة الكلية للفاتورة لتقييم قوة الزبون
            } else {
                customerAnalytics[cName].spent += inv.total;
            }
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
                    <span style="color:var(--text-white);">${window.plainText(c.name)}</span>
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
                    <span style="color:var(--text-white);">${window.plainText(c.name)}</span>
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
        if (inv.type === 'active' || inv.type === 'archived') lifetimeSales += (inv.customer ? inv.customer.paid : 0);
        else if (inv.type === 'cash' || inv.type === 'electronic') lifetimeSales += inv.total;
    });

    // 2. حساب المبيعات من مسار الدفعات المستقلة (هذا كان الثقب الأسود)
    (localData.payments || []).forEach(pay => {
        if (!inWalletEra(pay.timestamp)) return;
        if (pay.type === 'إلغاء اشتراك VIP') lifetimeSales -= pay.amount;
        else lifetimeSales += pay.amount;
    });

    // 3. المصروفات
    (localData.expenses || []).forEach(e => { if (inWalletEra(e.timestamp)) lifetimeExpenses += e.amount; });

    let lifetimeNetProfit = lifetimeSales - lifetimeExpenses;
    let baseShare = lifetimeNetProfit / 2;
    let razaqBal = baseShare, shabaBal = baseShare;

    (localData.partnerTx || []).forEach(tx => {
        if (!inWalletEra(tx.timestamp)) return;
        if(tx.account === 'أحمد رزاق العامري') {
            if(tx.type === 'إيداع') razaqBal += tx.amount; else razaqBal -= tx.amount;
        } else if(tx.account === 'أحمد شاكر شبع') {
            if(tx.type === 'إيداع') shabaBal += tx.amount; else shabaBal -= tx.amount;
        }
    });

    let razaqEl = document.getElementById('wallet-ahmed-razaq');
    if(razaqEl) {
        razaqEl.innerText = razaqBal.toLocaleString() + ' د.ع';
        razaqEl.style.color = razaqBal >= 0 ? '#4a90e2' : 'var(--red-danger)';
    }
    let shabaEl = document.getElementById('wallet-ahmed-shaba');
    if(shabaEl) {
        shabaEl.innerText = shabaBal.toLocaleString() + ' د.ع';
        shabaEl.style.color = shabaBal >= 0 ? 'var(--green-success)' : 'var(--red-danger)';
    }

    const walletTbody = document.getElementById('wallet-transactions-body');
    if(walletTbody) {
        const sortedTx = (localData.partnerTx || []).filter(tx => inWalletEra(tx.timestamp)).sort((a,b) => b.timestamp - a.timestamp);

        const getHistoricalBal = (acc, ts) => {
            let tS = 0, tE = 0;
            (localData.invoices || []).forEach(i => {
                if(inWalletEra(i.timestamp) && i.timestamp <= ts) {
                    if (i.type === 'active' || i.type === 'archived') tS += (i.customer ? i.customer.paid : 0);
                    else if (i.type === 'cash' || i.type === 'electronic') tS += i.total;
                }
            });
            (localData.payments || []).forEach(p => {
                if(inWalletEra(p.timestamp) && p.timestamp <= ts) {
                    if (p.type === 'إلغاء اشتراك VIP') tS -= p.amount;
                    else tS += p.amount;
                }
            });
            (localData.expenses || []).forEach(e => { if(inWalletEra(e.timestamp) && e.timestamp <= ts) tE += e.amount; });

            let histBal = (tS - tE) / 2;
            (localData.partnerTx || []).forEach(t => {
                if(t.account === acc && inWalletEra(t.timestamp) && t.timestamp <= ts) {
                    if(t.type === 'إيداع') histBal += t.amount; else histBal -= t.amount;
                }
            });
            return histBal;
        };

        const txRows = sortedTx.map(tx => {
            let typeColor = tx.type === 'إيداع' ? 'var(--green-success)' : 'var(--red-danger)';
            let icon = tx.type === 'إيداع' ? 'fa-arrow-down' : 'fa-arrow-up';
            let histBal = getHistoricalBal(tx.account, tx.timestamp);

            return `<tr>
                <td style="font-size:13px; color:var(--text-gray);">${window.plainText(tx.date)} <br> ${window.plainText(tx.time)}</td>
                <td style="font-weight:bold;">${window.plainText(tx.account)}</td>
                <td><span style="color:${typeColor}; font-weight:bold; background:rgba(0,0,0,0.3); padding:4px 8px; border-radius:5px;"><i class="fa-solid ${icon}"></i> ${window.plainText(tx.type)}</span></td>
                <td style="color:var(--gold); font-weight:bold; font-size:16px;">${tx.amount.toLocaleString()}</td>
                <td>${window.plainText(tx.reason || '-')}</td>
                <td style="font-weight:900; color:${histBal >= 0 ? 'var(--green-success)' : 'var(--red-danger)'};" dir="ltr">${histBal.toLocaleString()}</td>
            </tr>`;
        });
        walletTbody.innerHTML = txRows.join('');
    }
}; // هنا تنتهي دالة الـ AdminDashboard بشكل صحيح تماماً

// =========================================================
// --- محرك صندوق البينتو (Bento Box) لحساب القطع بدقة ---
// =========================================================
window.updateBentoBox = () => {
    let currentPieces = 0; let enteredToday = 0; let finishedToday = 0;
    let monthEntered = 0; let monthFinished = 0;

    /* يوم العرض: يوم العمل الجاري (تصفير الثامنة) أو يومٌ اختاره المستخدم على
       الجوال. والاختيار هنا في القراءة لا في البيانات — نفس الفواتير ونفس
       الشروط، فما يراه اليوم وما يراه أمس من مصدر واحد. */
    let today = window.royalDayKeyView();
    let currentMonth = today.substring(0, 7); // استخراج YYYY-MM
    const deliveredInvoiceIds = new Set();
    const countedDeliveryIds = new Set();

    // التسليم الفعلي يُنسب إلى يوم حدوثه، لا إلى يوم إنشاء الطلب.
    (localData.logs || []).forEach(log => {
        if (!String(log.type || '').includes('تسليم طلب')) return;
        const invoiceId = log.snapshot && log.snapshot.id ? String(log.snapshot.id) : '';
        if (invoiceId) {
            deliveredInvoiceIds.add(invoiceId);
            if (countedDeliveryIds.has(invoiceId)) return;
            countedDeliveryIds.add(invoiceId);
        }
        let itemsCount = (log.snapshot?.items || []).reduce((sum, item) => sum + (item.qty || 1), 0);
        if (log.date === today) finishedToday += itemsCount;
        if (String(log.date || '').startsWith(currentMonth)) monthFinished += itemsCount;
    });

    (localData.invoices || []).forEach(inv => {
        let itemsCount = (inv.items || []).reduce((sum, item) => sum + (item.qty || 1), 0);

        if (inv.type === 'active') currentPieces += itemsCount;

        if (inv.date === today) enteredToday += itemsCount;
        if (String(inv.date || '').startsWith(currentMonth)) monthEntered += itemsCount;

        // البيع المباشر يُحسب من فاتورته، والطلبات المسلّمة من سجل التسليم.
        // نستخدم تاريخ الفاتورة فقط كبديل للسجلات القديمة التي لا تحتوي سجل تسليم.
        const legacyArchivedWithoutLog = inv.type === 'archived' && !deliveredInvoiceIds.has(String(inv.id));
        if (inv.type === 'cash' || inv.type === 'electronic' || legacyArchivedWithoutLog) {
            if (inv.date === today) finishedToday += itemsCount;
            if (String(inv.date || '').startsWith(currentMonth)) monthFinished += itemsCount;
        }
    });

    // ضخ الأرقام في واجهة البينتو مع تأثيرات بصرية
    const animateEl = (id, val) => {
        let el = document.getElementById(id);
        if (!el) return;
        el.innerText = val.toLocaleString();
        /* الجوال يقلّب يوم العرض بدعوة من هنا، والنَفخة كانت تجعل ثلاثة أرقام
           تنتفخ لحظة اللمسة فتُقرأ كأن اللوحة بُنيت من جديد. */
        if (window.royalBentoQuiet) return;
        el.style.transform = 'scale(1.1)';
        setTimeout(() => { el.style.transform = 'scale(1)'; }, 300);
    };

    animateEl('bento-current-pieces', currentPieces);
    animateEl('bento-entered-today', enteredToday);
    animateEl('bento-finished-today', finishedToday);
    if(document.getElementById('bento-month-entered')) document.getElementById('bento-month-entered').innerText = monthEntered.toLocaleString();
    if(document.getElementById('bento-month-finished')) document.getElementById('bento-month-finished').innerText = monthFinished.toLocaleString();
};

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

    let verified = null;
    try { verified = await verifyAdminPassword(oldP, { preferCloud: true }); } catch (_) {}
    if (verified === null) return window.showAlert('تعذّر التحقق من الرمز الحالي حالياً، حاول لاحقاً.', 'error');
    if (!verified) return window.showAlert('كلمة المرور القديمة غير صحيحة!', 'error');

    if (navigator.onLine && window.royalQueueLen() > 0) {
        await window.processBlackBox();
        if (window.royalQueueLen() > 0) return window.showAlert('انتظر اكتمال مزامنة التغييرات المعلّقة قبل تغيير كلمة المرور.', 'warning');
    }

    const queueBefore = window.royalQueueLen();
    try {
        await set(ref(database, 'royal_data/settings/password'), newP);
    } catch (_) {
        return;
    }
    const queued = window.royalQueueLen() > queueBefore;
    await rememberAdminPassword(newP);
    if (queued) localStorage.setItem('royal_password_change_pending', '1');
    else if (readQueue().length === 0) localStorage.removeItem('royal_password_change_pending');
    window.showAlert(queued ? 'تم تغيير كلمة المرور محلياً، وستتم مزامنتها عند عودة الاتصال.' : 'تم تغيير كلمة المرور بنجاح!', 'success');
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

window.confirmPayDebt = () => {
    let payAmount = parseFloat(document.getElementById('debt-pay-amount').value);
    if (!payAmount || payAmount <= 0) return window.showAlert('الرجاء إدخال مبلغ صحيح', 'error');

    // استخراج ديون هذا الزبون النشطة
    let customerDebts = (localData.debts || []).filter(d => d.name === currentDebtCustomerName && d.remaining > 0);
    let totalDebt = customerDebts.reduce((sum, d) => sum + d.remaining, 0);

    if (payAmount > totalDebt) return window.showAlert('المبلغ المسدد أكبر من إجمالي الدين!', 'error');

    let amountLeftToDistribute = payAmount;
    const financialUpdates = {};
    const allocations = [];

    // توزيع الدفعة على الفواتير القديمة فالأحدث
    customerDebts.forEach(debt => {
        if (amountLeftToDistribute <= 0) return;
        
        let dbRefIndex = localData.debts.findIndex(d => d.id === debt.id);
        if(dbRefIndex === -1) return;

        // خصم المبلغ من هذه الفاتورة
        let amountToDeduct = Math.min(debt.remaining, amountLeftToDistribute);
        localData.debts[dbRefIndex].remaining -= amountToDeduct;
        localData.debts[dbRefIndex].paid += amountToDeduct;
        financialUpdates['royal_data/debts/' + debt.id] = {
            remaining: localData.debts[dbRefIndex].remaining,
            paid: localData.debts[dbRefIndex].paid
        };
        allocations.push({ debtId: debt.id, invoiceId: debt.invoiceId || '', amount: amountToDeduct });
        
        amountLeftToDistribute -= amountToDeduct;
    });

    // تسجيل العملية في المسار المالي المستقل
    const realT = getRealTime();
    const paymentId = 'PAY-DEBT-' + realT.timestamp + '-' + Math.floor(Math.random() * 1000);
    const newPayment = {
        id: paymentId,
        invoiceId: allocations.length === 1 ? allocations[0].invoiceId : '',
        allocations,
        timestamp: realT.timestamp,
        date: realT.date,
        type: 'تسديد دين',
        amount: payAmount,
        details: `تسديد دفعة من حساب: ${currentDebtCustomerName}`
    };
    
    if(!localData.payments) localData.payments = [];
    localData.payments.push(newPayment);
    financialUpdates['royal_data/payments/' + paymentId] = newPayment;
    update(ref(database), financialUpdates);

    localData.dailySalesCash += payAmount; 
    window.logAction('تسديد دين', `تسديد دفعة من حساب: ${currentDebtCustomerName}`, payAmount, { debtName: currentDebtCustomerName, amountPaid: payAmount });

    window.recalculateDailySales(); cacheLocalData(); window.updateAdminDashboard(); window.closeModals();
    window.showAlert('تم تسديد الدفعة وتوزيعها بنجاح', 'success');
};

// دالة الفلترة (احتياطياً في حال لم تكن موجودة لضمان عمل شريط البحث)
window.filterLogs = (val) => { if(window.renderLogs) window.renderLogs(val); };

// دالة المشاهدة العميقة والمحلل الذكي (Deep View) - نسخة واجهة المستخدم الأنيقة
window.viewLogDetails = (id) => {
    const log = localData.logs.find(l => l.id === id);
    if(!log || !log.snapshot) return;

    let contentHTML = `<div style="margin-bottom: 15px; border-bottom: 1px dashed var(--gold); padding-bottom: 10px;">
                            <span style="color:var(--text-gray);">نوع الإجراء:</span> 
                            <strong style="color:var(--gold); font-size:18px;">${window.plainText(log.type)}</strong>
                       </div>`;

    const snap = log.snapshot;

    // دالة مساعدة لإنشاء جدول صغير يعرض قطع الفاتورة
    const renderItemsTable = (items) => {
        if(!items || items.length === 0) return '<p style="color:var(--red-danger);">لا توجد عناصر</p>';
        let rows = items.map(i => `<tr><td style="border:1px solid #444; padding:5px;">${window.plainText(i.name)} (${window.plainText(i.serviceName)})</td><td style="border:1px solid #444; padding:5px;">${window.plainText(i.qty)}</td><td style="border:1px solid #444; padding:5px;">${(i.price * i.qty).toLocaleString()}</td></tr>`).join('');
        return `<table style="width:100%; text-align:right; border-collapse:collapse; margin-top:10px; font-size:14px; background:#000;">
                    <thead><tr style="background:#222;"><th style="border:1px solid #444; padding:5px;">القطعة</th><th style="border:1px solid #444; padding:5px;">العدد</th><th style="border:1px solid #444; padding:5px;">المجموع</th></tr></thead>
                    <tbody>${rows}</tbody>
                </table>`;
    };

    if (log.type.includes('فاتورة') || log.type.includes('بيع')) {
        if (log.type === 'تعديل فاتورة') {
            // مقارنة قبل وبعد التعديل
            contentHTML += `<div style="display:flex; gap:10px;">
                                <div style="flex:1; background:rgba(255, 71, 87, 0.1); padding:10px; border-radius:8px; border:1px solid var(--red-danger);">
                                    <h4 style="color:var(--red-danger); margin-bottom:10px;">البيانات القديمة:</h4>
                                    <p>المبلغ: <strong>${snap.oldInvoice.total.toLocaleString()} د.ع</strong></p>
                                    ${renderItemsTable(snap.oldInvoice.items)}
                                </div>
                                <div style="flex:1; background:rgba(46, 213, 115, 0.1); padding:10px; border-radius:8px; border:1px solid var(--green-success);">
                                    <h4 style="color:var(--green-success); margin-bottom:10px;">البيانات الجديدة:</h4>
                                    <p>المبلغ: <strong>${log.amount.toLocaleString()} د.ع</strong></p>
                                    ${renderItemsTable(snap.newCart)}
                                </div>
                            </div>`;
        } else {
            // فاتورة محذوفة، أو مبيوعة، أو تسجيل طلب جديد، أو تسليم
            let depositText = snap.customer ? `<p><strong>العربون المدفوع:</strong> <span style="color:var(--green-success);">${snap.customer.paid.toLocaleString()} د.ع</span></p>` : '';
            let remainText = snap.customer ? `<p><strong>المتبقي (الذمة):</strong> <span style="color:var(--red-danger);">${snap.customer.remaining.toLocaleString()} د.ع</span></p>` : '';
            
            contentHTML += `<div style="background:#111; padding:15px; border-radius:8px; border:1px solid #444;">
                                <p><strong>رقم الطلب/الفاتورة:</strong> <span style="color:var(--text-gray);">${window.plainText(snap.dailyNumber || snap.id || '-')}</span></p>
                                <p><strong>المبلغ الكلي:</strong> <span style="color:var(--gold);">${snap.total ? snap.total.toLocaleString() : (log.amount||0).toLocaleString()} د.ع</span></p>
                                ${depositText}
                                ${remainText}
                                <p style="margin-top:10px;"><strong>تفاصيل القطع:</strong></p>
                                ${renderItemsTable(snap.items)}
                            </div>`;
        }
    } else if (log.type.includes('مصروف')) {
        if (log.type === 'تعديل مصروف') {
            contentHTML += `<div style="display:flex; gap:10px;">
                                <div style="flex:1; background:rgba(255, 71, 87, 0.1); padding:10px; border-radius:8px; border:1px solid var(--red-danger);">
                                    <h4 style="color:var(--red-danger); margin-bottom:10px;">المصروف القديم:</h4>
                                    <p style="font-size:14px;">السبب: ${window.plainText(snap.oldExpense.detail)}</p>
                                    <p style="font-size:14px;">المبلغ: <strong>${snap.oldExpense.amount.toLocaleString()} د.ع</strong></p>
                                </div>
                                <div style="flex:1; background:rgba(46, 213, 115, 0.1); padding:10px; border-radius:8px; border:1px solid var(--green-success);">
                                    <h4 style="color:var(--green-success); margin-bottom:10px;">بعد التعديل:</h4>
                                    <p style="font-size:14px;">السبب: ${window.plainText(snap.newExpense.detail)}</p>
                                    <p style="font-size:14px;">المبلغ: <strong>${snap.newExpense.amount.toLocaleString()} د.ع</strong></p>
                                </div>
                            </div>`;
        } else {
            contentHTML += `<div style="background:#111; padding:15px; border-radius:8px; border:1px solid #444;">
                                <p><strong>تفاصيل المصروف:</strong> <span style="color:var(--text-gray);">${window.plainText(snap.detail || log.details)}</span></p>
                                <p><strong>المبلغ:</strong> <span style="color:var(--red-danger);">${(snap.amount || log.amount).toLocaleString()} د.ع</span></p>
                            </div>`;
        }
    } else if (log.type === 'تسديد دين') {
        // ... الكود القديم لتسديد الدين (لا تغيره) ...
        contentHTML += `<div style="background:rgba(74, 144, 226, 0.1); padding:15px; border-radius:8px; border:1px solid #4a90e2;">
                            <p><strong>اسم الزبون:</strong> <span style="color:var(--text-white);">${window.plainText(snap.debtName || '-')}</span></p>
                            <p><strong>المبلغ المسدد الآن:</strong> <span style="color:var(--green-success); font-weight:bold;">${(snap.amountPaid || log.amount).toLocaleString()} د.ع</span></p>
                        </div>`;
    } else if (log.type.includes('VIP')) {
        // --- التدخل الجراحي: عرض أنيق لحركات الاشتراكات ---
        let badgeColor = log.type.includes('إلغاء') ? 'var(--red-danger)' : 'var(--gold)';
        contentHTML += `<div style="background:rgba(212, 175, 55, 0.05); padding:15px; border-radius:8px; border:1px solid ${badgeColor};">
                            <p><strong>اسم المشترك:</strong> <span style="color:var(--text-white);">${window.plainText(snap.customerName || (snap.customer ? snap.customer.name : '-'))}</span></p>
                            <p><strong>الفئة / الباقة:</strong> <span style="color:var(--gold); font-weight:bold;">${window.plainText(snap.pkgName || snap.packageName || '-')}</span></p>
                            <p><strong>المبلغ المرتبط بالعملية:</strong> <span style="color:${badgeColor}; font-weight:bold;">${log.amount.toLocaleString()} د.ع</span></p>
                            <hr style="border:1px dashed #333; margin:10px 0;">
                            <p><strong>التفاصيل:</strong> <span style="color:var(--text-gray); font-size:13px;">${window.plainText(log.details)}</span></p>
                        </div>`;
    } else {
        // حالة افتراضية للعمليات الأخرى (مثل المحفظة)
        contentHTML += `<div style="background:#111; padding:15px; border-radius:8px; border:1px solid #444;">
                            <p><strong>التفاصيل:</strong> <span style="color:var(--text-gray);">${window.plainText(log.details)}</span></p>
                            <p><strong>القيمة المرتبطة:</strong> <span style="color:var(--gold);">${log.amount.toLocaleString()} د.ع</span></p>
                        </div>`;
    }

    document.getElementById('log-deep-view-content').innerHTML = contentHTML;
    document.getElementById('modal-log-details').style.display = 'flex';
};
        
// ==========================================
// --- دوال المحرر المرئي للفاتورة (A5) ---
// ==========================================
window.insertTag = (tag) => {
    const editor = document.getElementById('invoice-editor-area');
    editor.focus();
    
    // إدراج المتغير بدقة في مكان وقوف مؤشر الماوس
    if (window.getSelection && window.getSelection().getRangeAt && window.getSelection().rangeCount > 0) {
        let range = window.getSelection().getRangeAt(0);
        let node = document.createTextNode(tag);
        range.insertNode(node);
        range.setStartAfter(node);
        range.setEndAfter(node);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
    } else {
        editor.innerHTML += tag;
    }
};

window.saveInvoiceDesign = () => {
    const htmlContent = document.getElementById('invoice-editor-area').innerHTML;
    localStorage.setItem('royal_invoice_template', htmlContent);
    window.showAlert('تم حفظ تصميم الفاتورة A5 بنجاح! سيتم اعتماده للطباعة فوراً.', 'success');
};

// =========================================================
// --- محرك استوديو التصميم المتعدد (الفاتورة + الشفت) ---
// =========================================================
let canvasEditor;
let currentZoom = 1;
let currentDesignerMode = 'invoice'; // 'invoice' or 'shift'
let designCache = { invoice: null, shift: null };

window.initFabricStudio = () => {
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
    // تشغيل وضع الفاتورة كافتراضي
    window.switchDesignerTab('invoice');
};

window.switchDesignerTab = (mode) => {
    // 1. حماية قصوى: لا تحفظ التصميم في الكاش إذا كانت الشاشة بيضاء!
    if (canvasEditor && canvasEditor.getObjects().length > 0) {
        designCache[currentDesignerMode] = JSON.stringify(canvasEditor.toJSON());
    }
    
    currentDesignerMode = mode;
    
    document.getElementById('tab-design-invoice').style.background = mode === 'invoice' ? 'var(--gold)' : 'transparent';
        document.getElementById('tab-design-invoice').style.color = mode === 'invoice' ? '#000' : 'var(--text-white)';
        document.getElementById('tab-design-shift').style.background = mode === 'shift' ? 'var(--gold)' : 'transparent';
        document.getElementById('tab-design-shift').style.color = mode === 'shift' ? '#000' : 'var(--text-white)';

        // حماية جراحية: التأكد من وجود حاويات المتغيرات قبل إخفائها لمنع انهيار الجافاسكريبت
        let varsInvoice = document.getElementById('vars-invoice');
        let varsShift = document.getElementById('vars-shift');
        if(varsInvoice) varsInvoice.style.display = mode === 'invoice' ? 'flex' : 'none';
        if(varsShift) varsShift.style.display = mode === 'shift' ? 'flex' : 'none';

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
        // استرجاع تصميمك فوراً وعرضه!
        canvasEditor.loadFromJSON(loadedDesign, () => {
            canvasEditor.renderAll();
        });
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
    saveDataToCloud(); // يجبر الصندوق على رفع المتغيرات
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

    document.getElementById('fab-fill').value = obj.fill || '#000000';
    document.getElementById('fab-stroke').value = obj.stroke || '#000000';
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

window.printHtmlDocument = (html, label) => new Promise((resolve, reject) => {
    let ipcRenderer = null;
    try {
        if (typeof require !== 'undefined') ipcRenderer = require('electron').ipcRenderer;
    } catch (error) {
        ipcRenderer = null;
    }

    if (ipcRenderer && typeof ipcRenderer.invoke === 'function') {
        Promise.resolve(ipcRenderer.invoke('print-silent', html)).then(result => {
            if (result && result.success === false) reject(new Error(result.reason || 'تعذّر إكمال الطباعة'));
            else resolve(result || { success: true });
        }).catch(error => {
            console.error('تعذّرت طباعة ' + label + ':', error);
            reject(error);
        });
        return;
    }

    const printFrame = document.createElement('iframe');
    printFrame.style.position = 'absolute';
    printFrame.style.top = '-9999px';
    printFrame.style.left = '-9999px';
    printFrame.setAttribute('aria-hidden', 'true');
    document.body.appendChild(printFrame);

    const frameWindow = printFrame.contentWindow;
    const frameDocument = frameWindow.document;
    frameDocument.open();
    frameDocument.write(html);
    frameDocument.close();

    const startPrint = async () => {
        try {
            const ready = frameWindow.__royalPrintReady || Promise.resolve();
            const fontsReady = frameDocument.fonts && frameDocument.fonts.ready
                ? frameDocument.fonts.ready
                : Promise.resolve();
            await Promise.race([
                Promise.all([ready, fontsReady]).catch(() => {}),
                new Promise(resolve => setTimeout(resolve, 6000))
            ]);
            await new Promise(resolve => setTimeout(resolve, 150));
            frameWindow.focus();
            frameWindow.print();
            resolve({ success: true });
        } catch (error) {
            reject(error);
        } finally {
            setTimeout(() => {
                if (document.body.contains(printFrame)) document.body.removeChild(printFrame);
            }, 1000);
        }
    };

    setTimeout(startPrint, 100);
});

window.printShiftReport = () => {
    const cashierName = document.getElementById('shift-cashier-name').value || 'كاشير';
    const startTimeStr = document.getElementById('shift-start-time').value;
    const endTimeStr = document.getElementById('shift-end-time').value;

    if(!startTimeStr || !endTimeStr) return window.showAlert('يرجى تحديد وقت استلام وتسليم الشفت', 'warning');

    // جلب تصميم الشفت من السحابة
    let savedDesign = localData.settings?.shiftTemplate || localStorage.getItem('royal_shift_template');
    if (!savedDesign) return window.showAlert('يرجى تصميم تقرير الشفت من الاستوديو في لوحة الآدمن أولاً!', 'error');

    let tCash = 0, tElec = 0, tExp = 0;
    let todayDate = getRealTime().date;
    
    // دالة هندسية لمقارنة الأوقات بنظام 24 ساعة
    const isTimeInRange = (timestamp) => {
        let dateObj = new Date(timestamp);
        let hour = String(dateObj.getHours()).padStart(2, '0');
        let min = String(dateObj.getMinutes()).padStart(2, '0');
        let timeFormatted = `${hour}:${min}`;
        return timeFormatted >= startTimeStr && timeFormatted <= endTimeStr;
    };

    // 1. حساب فواتير الشفت الحالي
    (localData.invoices || []).forEach(inv => {
        if(inv.date === todayDate && isTimeInRange(inv.timestamp)) {
            if (inv.type === 'active' && inv.customer && inv.customer.paid > 0) tCash += inv.customer.paid;
            else if (inv.type === 'cash') tCash += inv.total;
            else if (inv.type === 'electronic') tElec += inv.total;
            else if (inv.type === 'archived' && inv.customer) tCash += (inv.customer.paid || 0); 
        }
    });
    
    // 2. حساب المصروفات
    (localData.expenses || []).forEach(exp => {
        if(exp.date === todayDate && isTimeInRange(exp.timestamp)) {
            tExp += exp.amount;
        }
    });

    // 3. حساب الدفعات المستقلة والاشتراكات
    (localData.payments || []).forEach(pay => {
        if(pay.date === todayDate && isTimeInRange(pay.timestamp)) {
            if (pay.type === 'دفع إلكتروني (متبقي طلب)') tElec += pay.amount;
            else if (pay.type === 'إلغاء اشتراك VIP') tCash -= pay.amount;
            else tCash += pay.amount; 
        }
    });

    let netCash = tCash - tExp; // الصافي الواجب تسليمه للإدارة

    // تجهيز الطباعة الصامتة
    let hiddenCanvas = document.createElement('canvas');
    hiddenCanvas.id = 'hidden-shift-canvas';
    let printCanvas = new fabric.StaticCanvas(hiddenCanvas, { width: 559, height: 793 });

    printCanvas.loadFromJSON(savedDesign, function() {
        // 1. استبدال النصوص والمتغيرات
        printCanvas.getObjects().forEach(obj => {
            obj.set({ objectCaching: false });
            if (obj.type === 'i-text' || obj.type === 'text') {
                let oldText = obj.text;
                let newText = obj.text
                    .replace('[اسم_الكاشير]', cashierName)
                    .replace('[بداية_الشفت]', startTimeStr)
                    .replace('[نهاية_الشفت]', endTimeStr)
                    .replace('[اليوم]', todayDate)
                    .replace('[كاش_المبيعات]', tCash.toLocaleString() + ' د.ع')
                    .replace('[الكتروني]', tElec.toLocaleString() + ' د.ع')
                    .replace('[المصروفات]', tExp.toLocaleString() + ' د.ع')
                    .replace('[صافي_الصندوق]', netCash.toLocaleString() + ' د.ع');

                if (newText.trim() === '') {
                     printCanvas.remove(obj);
                } else if (oldText !== newText) {
                     if (obj.textAlign === 'right' && obj.originX !== 'right') {
                         let rightEdge = obj.left + (obj.width * obj.scaleX / 2);
                         obj.set({ originX: 'right', left: rightEdge });
                     } else if (obj.textAlign === 'left' && obj.originX !== 'left') {
                         let leftEdge = obj.left - (obj.width * obj.scaleX / 2);
                         obj.set({ originX: 'left', left: leftEdge });
                     }
                     obj.set('text', newText);
                }
            }
        });

        // =========================================================
        // 🚀 السحر الحقيقي: إجبار المتصفح على تحميل الخطوط لتقرير الشفت
        // =========================================================
        document.fonts.ready.then(() => {
            
            // إعادة حساب الأبعاد بعد التأكد من تحميل الخطوط
            printCanvas.getObjects().forEach(obj => {
                if (obj.type === 'i-text' || obj.type === 'text') {
                    obj.initDimensions();
                    obj.setCoords();
                }
            });

            printCanvas.renderAll();
            let backgroundImg = printCanvas.toDataURL({ format: 'png', multiplier: 4 });

            const finalHTML = `
            <!DOCTYPE html>
            <html lang="ar" dir="rtl">
            <head>
                <meta charset="UTF-8">
                <style>
                    @import url('${new URL('vendor/fonts/studio-fonts.css', document.baseURI).href}');
                    @page { size: A5; margin: 0; }
                    body { margin: 0; padding: 0; width: 148mm; height: 210mm; position: relative; overflow: hidden; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
                    .designer-bg { position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: -1; }
                </style>
            </head>
            <body>
                <div class="designer-bg" style="display: flex; justify-content: center; align-items: center;">
                    <img src="${backgroundImg}" style="width: 94%; height: 94%; object-fit: contain;">
                </div>
            <script>
                window.__royalPrintReady = new Promise(function(resolve) {
                    var done = function() { resolve(true); };
                    var img = document.querySelector('.designer-bg img');
                    if (img && !img.complete) {
                        img.onload = done;
                        img.onerror = done;
                    } else {
                        done();
                    }
                    if (document.fonts && document.fonts.ready) document.fonts.ready.then(done);
                });
            </script>
            </body>
            </html>`;

            window.printHtmlDocument(finalHTML, 'تقرير الشفت').catch(() => {
                window.showAlert('تعذّر إرسال تقرير الشفت إلى الطابعة', 'error');
            });
        }); // نهاية الانتظار للخطوط
    });
    
    document.getElementById('modal-shift-report').style.display = 'none';
    window.showAlert('جاري تجهيز وطباعة تقرير الشفت...', 'success');
};

// =========================================================
// --- محرك الطباعة الذكي (يدمج التصميم مع البيانات الحية) ---
// =========================================================
window.printInvoice = (invoice) => {
    
    // 1. جلب التصميم المحفوظ
    let savedDesign = localData.settings?.invoiceTemplate || localStorage.getItem('royal_fabric_template');
    if (!savedDesign) return window.showAlert('يرجى تصميم فاتورة أولاً من لوحة الآدمن!', 'error');

    // تجهيز البيانات
    let custName = invoice.customer ? invoice.customer.name : 'عميل نقدي';
    let custPhone = invoice.customer && invoice.customer.phone ? invoice.customer.phone : '---';
    let deposit = invoice.customer ? invoice.customer.paid.toLocaleString() : '0';
    let remaining = invoice.customer ? invoice.customer.remaining.toLocaleString() : invoice.total.toLocaleString();
    let dailyNum = invoice.dailyNumber ? invoice.dailyNumber.toString().padStart(4, '0') : invoice.id.slice(-4);
    let totalStr = invoice.total.toLocaleString();
    let formattedTime = new Date(invoice.timestamp).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

    // 2. إنشاء قماش مخفي (Off-screen Canvas) لمعالجة التصميم
    let hiddenCanvas = document.createElement('canvas');
    hiddenCanvas.id = 'hidden-print-canvas';
    let printCanvas = new fabric.StaticCanvas(hiddenCanvas, { width: 559, height: 793 });

    printCanvas.loadFromJSON(savedDesign, function() {
        
        let tableAnchorY = 300; 
        let tableBottomY = 550; 

        // 1. تجهيز المتغيرات ودمج عملة (د.ع) برمجياً
        let custName = invoice.customer ? invoice.customer.name : 'عميل نقدي';
        let custPhone = invoice.customer && invoice.customer.phone ? invoice.customer.phone : '---';
        let pickupStr = (invoice.customer && invoice.customer.pickupDate) ? `${invoice.customer.pickupDate} ${invoice.customer.pickupTime || ''}` : 'غير محدد';
        let notesStr = invoice.notes ? invoice.notes : '';
        let dailyNum = invoice.dailyNumber ? invoice.dailyNumber.toString().padStart(4, '0') : invoice.id.slice(-4);
        let formattedTime = new Date(invoice.timestamp).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
        
        let totalStr = invoice.total.toLocaleString() + ' د.ع';
        let deposit = invoice.customer ? invoice.customer.paid.toLocaleString() + ' د.ع' : '0 د.ع';
        let remaining = invoice.customer ? invoice.customer.remaining.toLocaleString() + ' د.ع' : invoice.total.toLocaleString() + ' د.ع';
        
        // الذكاء التجاري لمتغير الخصم
        let discountVal = invoice.discount || 0;
        let discountStr = discountVal > 0 ? `الخصم: ${discountVal.toLocaleString()} د.ع` : '';

        // 2. محرك قراءة الإحداثيات واستبدال المتغيرات 
        printCanvas.getObjects().forEach(obj => {
            obj.set({ objectCaching: false });
            if (obj.type === 'i-text' || obj.type === 'text') {
                if (obj.text.includes('[بداية_الجدول]')) {
                    tableAnchorY = obj.top;
                    printCanvas.remove(obj);
                } else if (obj.text.includes('[نهاية_الجدول]')) {
                    tableBottomY = obj.top;
                    printCanvas.remove(obj);
                } else {
                    let oldText = obj.text;
                    let newText = obj.text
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
                        if (discountVal > 0) newText = newText.replace('[الخصم_ان_وجد]', discountStr);
                        else newText = newText.replace('[الخصم_ان_وجد]', '');
                    }

                    if (newText.trim() === '') {
                         printCanvas.remove(obj);
                    } else if (oldText !== newText) {
                         if (obj.textAlign === 'right' && obj.originX !== 'right') {
                             let rightEdge = obj.left + (obj.width * obj.scaleX / 2);
                             obj.set({ originX: 'right', left: rightEdge });
                         } else if (obj.textAlign === 'left' && obj.originX !== 'left') {
                             let leftEdge = obj.left - (obj.width * obj.scaleX / 2);
                             obj.set({ originX: 'left', left: leftEdge });
                         }
                         obj.set('text', newText);
                    }
                }
            }
        });

        // =========================================================
        // 🚀 السحر الحقيقي: إجبار المتصفح على تحميل الخطوط قبل التقاط الصورة 🚀
        // =========================================================
        document.fonts.ready.then(() => {
            
            // إعادة ضبط الأبعاد بدقة بعد التأكد من تحميل خط "كايرو"
            printCanvas.getObjects().forEach(obj => {
                if (obj.type === 'i-text' || obj.type === 'text') {
                    obj.initDimensions();
                    obj.setCoords();
                }
            });

            // حساب المساحة المتاحة للجدول
            let availableHeight = tableBottomY - tableAnchorY;
            if(availableHeight < 50) availableHeight = 250; 

            printCanvas.renderAll();
            
            // التقاط الصورة الآن بأمان تام والخطوط محملة 100%
            let backgroundImg = printCanvas.toDataURL({ format: 'png', multiplier: 4 });
        // 3. بناء صفوف الجدول (الجدول المثالي كما هو بدون تغيير)
        let itemsRows = invoice.items.map((item, index) => `
            <tr>
                <td>${String(index + 1).padStart(2, '0')}</td>
                <td style="text-align: right; padding-right: 15px;">${window.plainText(item.name)}</td>
                <td>${window.plainText(item.serviceName)}</td>
                <td>${item.price.toLocaleString()}</td>
                <td style="font-weight:bold;">${item.qty}</td>
                <td style="font-weight: 700;">${(item.price * item.qty).toLocaleString()}</td>
            </tr>
        `).join('');

        // 4. دمج التصميم (HTML) مع استدعاء شامل لجميع الخطوط
        const finalHTML = `
        <!DOCTYPE html>
        <html lang="ar" dir="rtl">
        <head>
            <meta charset="UTF-8">
            <style>
                /* حقن جميع الخطوط لضمان عدم تخريب التصميم عند الطباعة */
                @import url('${new URL('vendor/fonts/studio-fonts.css', document.baseURI).href}');
                
                @page { size: A5; margin: 0; }
                body { margin: 0; padding: 0; width: 148mm; height: 210mm; position: relative; overflow: hidden; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
                .designer-bg { position: absolute; top: 0; left: 0; width: 100%; height: 100%; z-index: -1; }
                
                #smart-table-wrapper { 
                    position: absolute; 
                    left: 10mm; 
                    right: 10mm; 
                    top: ${tableAnchorY}px; 
                    height: ${availableHeight}px; 
                    z-index: 10; 
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: flex-start; /* التعديل الحاسم: الجدول يبدأ دائماً من الأعلى ولا ينزل للأسفل أبداً! */
                }

                #smart-table {
                    width: 100%;
                    border-collapse: separate;
                    border-spacing: 3px 6px; 
                    font-family: 'Markazi Text', serif;
                    font-size: 17px;
                    color: #000;
                    transform-origin: top center; /* الانكماش يكون من الأعلى للأسفل */
                }
                #smart-table th, #smart-table td {
                    border: 1px solid #000; 
                    border-radius: 8px; 
                    padding: 5px 4px;
                    text-align: center;
                }
                #smart-table th { background-color: #a0a0a0; font-weight: 700; font-size: 18px; }
                #smart-table td { background-color: #f4f4f4; }
            </style>
        </head>
        <body>
                <div class="designer-bg" style="display: flex; justify-content: center; align-items: center;">
                    <img src="${backgroundImg}" style="width: 94%; height: 94%; object-fit: contain;">
                </div>
            
            <div id="smart-table-wrapper">
                <table id="smart-table">
                    <thead>
                        <tr>
                            <th style="width: 5%;">ت</th>
                            <th style="width: 30%; text-align: right; padding-right: 15px;">اسم القطعة</th>
                            <th style="width: 22%;">نوع الخدمة</th>
                            <th style="width: 13%;">السعر</th>
                            <th style="width: 10%;">العدد</th>
                            <th style="width: 20%;">المجموع</th>
                        </tr>
                    </thead>
                    <tbody>${itemsRows}</tbody>
                </table>
            </div>

            <script>
                window.__royalPrintReady = new Promise(function(resolve) {
                    setTimeout(function() {
                        try {
                            var wrapper = document.getElementById('smart-table-wrapper');
                            var table = document.getElementById('smart-table');
                            var availableH = wrapper.clientHeight;
                            var tableH = table.offsetHeight;
                            if (tableH > availableH) {
                                var scaleRatio = availableH / tableH;
                                table.style.transform = 'scale(' + scaleRatio + ')';
                            }
                        } finally {
                            resolve(true);
                        }
                    }, 150);
                });
            </script>
        </body>
        </html>
        `;
            window.printHtmlDocument(finalHTML, 'الفاتورة').catch(() => {
                window.showAlert('تعذّر إرسال الفاتورة إلى الطابعة', 'error');
            });
        }); // نهاية انتظار الخطوط

    });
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
    container.innerHTML = '';
    VIP_PACKAGES.forEach(pkg => {
        container.innerHTML += `
            <div class="package-card ${pkg.css}" onclick="window.openBuySubModal('${pkg.id}')">
                <i class="fa-solid ${pkg.icon}"></i>
                <div class="package-title">الفئة ${pkg.name}</div>
                <div class="package-details">ادفع ${pkg.pay.toLocaleString()} د.ع<br>واحصل على رصيد ${pkg.value.toLocaleString()} د.ع</div>
            </div>
        `;
    });
};

window.openBuySubModal = (pkgId) => {
    const pkg = VIP_PACKAGES.find(p => p.id === pkgId);
    document.getElementById('buy-sub-title').innerHTML = `<i class="fa-solid ${pkg.icon}"></i> تفعيل الفئة ${window.plainText(pkg.name)} (${pkg.pay.toLocaleString()} د.ع)`;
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
    const name = window.escapeHTML(document.getElementById('sub-customer-name').value.trim());
    const phone = window.escapeHTML(document.getElementById('sub-customer-phone').value.trim());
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
        subId = 'SUB-' + realT.timestamp;
        sub = {
            id: subId, timestamp: realT.timestamp, date: customDate, time: realT.time,
            customerName: name, customerPhone: phone, packageId: pkg.id, packageName: pkg.name,
            paidAmount: pkg.pay, totalValue: pkg.value, consumedAmount: 0, invoices: []
        };
        if(!localData.subscriptions) localData.subscriptions = [];
        localData.subscriptions.push(sub);
        logMsg = `تفعيل الفئة ${pkg.name} للزبون ${name}`;
    }

    const paymentId = 'PAY-' + realT.timestamp;
    const newPayment = {
        id: paymentId, timestamp: realT.timestamp, date: customDate, 
        type: actionType, amount: payAmount, details: logMsg
    };
    if(!localData.payments) localData.payments = [];
    localData.payments.push(newPayment);

    // الرفع الجراحي الفوري: مسار واحد ذري يمنع إنشاء اشتراك بدون دفعة أو العكس
    update(ref(database), {
        ['royal_data/payments/' + paymentId]: newPayment,
        ['royal_data/subscriptions/' + subId]: sub
    });
    
    window.recalculateDailySales();
    updateUI();
    if(window.renderCashierSubs) window.renderCashierSubs(); 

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
    if(!tbody) return;
    tbody.innerHTML = '';
    
    let filterText = document.getElementById('cashier-sub-search')?.value.toLowerCase() || '';
    // الترتيب: من الأقدم إلى الأحدث (حسب طلبك)
    let sorted = [...(localData.subscriptions || [])].sort((a,b) => a.timestamp - b.timestamp);
    
    sorted.forEach((sub, index) => {
        const searchName = window.decodeText(sub.customerName).toLowerCase();
        const searchPhone = window.decodeText(sub.customerPhone || '').toLowerCase();
        if(filterText && !searchName.includes(filterText) && !searchPhone.includes(filterText)) return;
        
        let remaining = sub.totalValue - sub.consumedAmount;
        let actions = '';
        
        actions += `<button class="top-bar-btn" style="padding:4px 8px; font-size:12px; color:#f39c12; border-color:#f39c12; margin-left:5px;" data-sub-id="${window.escapeHTML(String(sub.id))}" onclick="window.openEditSubModal(this.getAttribute('data-sub-id'))">تعديل</button>`;
        actions += `<button class="top-bar-btn" style="padding:4px 8px; font-size:12px; color:var(--green-success); border-color:var(--green-success); margin-left:5px;" data-sub-id="${window.escapeHTML(String(sub.id))}" onclick="window.renewSub(this.getAttribute('data-sub-id'))">تجديد</button>`;
        actions += `<button class="top-bar-btn" style="padding:4px 8px; font-size:12px; color:var(--red-danger); border-color:var(--red-danger);" data-sub-id="${window.escapeHTML(String(sub.id))}" onclick="window.confirmDeleteSubWarning(this.getAttribute('data-sub-id'))">حذف</button>`;
        
        tbody.innerHTML += `<tr>
            <td style="font-weight:900;">${index + 1}</td>
            <td style="font-weight:bold;">${window.plainText(sub.customerName)}</td>
            <td>${window.plainText(sub.customerPhone || '-')}</td>
            <td><span style="background:var(--dark-gray); padding:3px 6px; border-radius:4px; border:1px solid var(--gold);">${window.plainText(sub.packageName)}</span></td>
            <td style="color:var(--green-success); font-weight:bold;">${sub.paidAmount.toLocaleString()}</td>
            <td style="color:var(--gold); font-weight:bold; font-size:16px;">${remaining.toLocaleString()}</td>
            <td>${actions}</td>
        </tr>`;
    });
};

window.openEditSubModal = (subId) => {
    const sub = localData.subscriptions.find(s => s.id === subId);
    if(!sub) return window.showAlert('لم أعد العثور على هذا الاشتراك؛ حدّث القائمة.', 'error');

    document.getElementById('edit-sub-id').value = sub.id;
    document.getElementById('edit-sub-name').value = window.decodeText(sub.customerName);
    document.getElementById('edit-sub-phone').value = window.decodeText(sub.customerPhone || '');

    const select = document.getElementById('edit-sub-package');
    select.innerHTML = '';
    // إضافة الفئات المتاحة (يسمح بالبقاء على نفس الفئة أو الترقية لفئة أعلى)
    VIP_PACKAGES.forEach(pkg => {
        if (pkg.id === sub.packageId || pkg.pay > sub.paidAmount) {
            let isSelected = pkg.id === sub.packageId ? 'selected' : '';
            select.innerHTML += `<option value="${pkg.id}" data-pay="${pkg.pay}" ${isSelected}>${window.plainText(pkg.name)} (${pkg.pay.toLocaleString()} د.ع)</option>`;
        }
    });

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

    window.closeModals();
    document.getElementById('modal-edit-sub').style.display = 'flex';
};

window.saveEditedSub = () => {
    const subId = document.getElementById('edit-sub-id').value;
    const subIndex = localData.subscriptions.findIndex(s => s.id === subId);
    if(subIndex === -1) return window.showAlert('لم أعد العثور على هذا الاشتراك؛ حدّث القائمة.', 'error');
    
    let sub = localData.subscriptions[subIndex];
    let newName = window.escapeHTML(document.getElementById('edit-sub-name').value.trim());
    let newPhone = window.escapeHTML(document.getElementById('edit-sub-phone').value.trim());
    let newPkgId = document.getElementById('edit-sub-package').value;
    
    if(!newName) return window.showAlert('يرجى إدخال اسم الزبون', 'warning');

    let newPkg = VIP_PACKAGES.find(p => p.id === newPkgId);
    let diff = newPkg.pay - sub.paidAmount;

    let logMsg = `تعديل معلومات المشترك: ${newName}`;
    let actionType = 'تعديل VIP';
    let paymentId = null;
    let newPayment = null;

    if (diff > 0) {
        actionType = 'ترقية VIP';
        logMsg = `ترقية باقة الزبون ${newName} إلى ${newPkg.name} (دفع الفرق كاش: ${diff.toLocaleString()})`;
        
        sub.packageId = newPkg.id;
        sub.packageName = newPkg.name;
        sub.paidAmount = newPkg.pay;
        sub.totalValue = newPkg.value; 
        
        const realT = getRealTime();
        paymentId = 'PAY-' + realT.timestamp;
        newPayment = {
            id: paymentId, timestamp: realT.timestamp, date: realT.date,
            type: actionType, amount: diff, details: logMsg
        };
        if(!localData.payments) localData.payments = [];
        localData.payments.push(newPayment);
        
        localData.dailySalesCash += diff; 
    }

    sub.customerName = newName;
    sub.customerPhone = newPhone;

    // تحديث وتعديل مباشر في السحابة كعملية واحدة
    const financialUpdates = { ['royal_data/subscriptions/' + subId]: sub };
    if(paymentId && newPayment) financialUpdates['royal_data/payments/' + paymentId] = newPayment;
    update(ref(database), financialUpdates);
    
    if (diff > 0) {
        window.recalculateDailySales();
        updateUI();
    }
    window.renderCashierSubs();
    document.getElementById('modal-edit-sub').style.display = 'none';
    window.showAlert('تم حفظ التعديلات بنجاح!', 'success');
    window.logAction(actionType, logMsg, diff > 0 ? diff : 0, { sub: sub });
};

window.renewSub = (subId) => {
    const sub = localData.subscriptions.find(s => s.id === subId);
    if(!sub) return window.showAlert('لم أعد العثور على هذا الاشتراك؛ حدّث القائمة.', 'error');
    window.showConfirm(`هل تريد تجديد اشتراك ${window.decodeText(sub.customerName)} بنفس الفئة (${window.decodeText(sub.packageName)})؟ سيتم إضافة ${sub.paidAmount.toLocaleString()} د.ع للصندوق.`, () => {
        const currentSub = localData.subscriptions.find(item => item.id === subId);
        if (!currentSub) return window.showAlert('تم حذف الاشتراك أو تعديله من جهة أخرى؛ حدّث القائمة.', 'error');
        const realT = getRealTime();
        currentSub.timestamp = realT.timestamp; currentSub.date = realT.date; currentSub.time = realT.time;
        currentSub.consumedAmount = 0; currentSub.invoices = [];
        
        const paymentId = 'PAY-' + realT.timestamp;
        const newPayment = { id: paymentId, timestamp: realT.timestamp, date: realT.date, type: 'تجديد VIP', amount: currentSub.paidAmount, details: `تجديد باقة ${currentSub.packageName} للزبون ${currentSub.customerName}` };
        if(!localData.payments) localData.payments = []; localData.payments.push(newPayment);
        
        update(ref(database), {
            ['royal_data/payments/' + paymentId]: newPayment,
            ['royal_data/subscriptions/' + subId]: currentSub
        });
        
        window.logAction('تجديد VIP', newPayment.details, currentSub.paidAmount, currentSub);
        window.recalculateDailySales(); cacheLocalData(); window.renderCashierSubs(); window.showAlert('تم التجديد!', 'success');
    });
};

// التدخل الجراحي: حساب وإظهار البونص مقابل رأس المال بوضوح للكاشير
window.confirmDeleteSubWarning = (subId) => {
    const sub = localData.subscriptions.find(s => s.id === subId);
    if(!sub) return window.showAlert('لم أعد العثور على هذا الاشتراك؛ حدّث القائمة.', 'error');
    
    // المعادلة المحاسبية الذهبية: رأس المال - ما تم استهلاكه
    let refundable = sub.paidAmount - sub.consumedAmount;
    if(refundable < 0) refundable = 0; // إذا استهلك أكثر من رأس ماله لا يرجع له شيء
    
    let bonusAmount = sub.totalValue - sub.paidAmount; // البونص المجاني
    
    let details = `<p style="font-size:16px;">الزبون: <strong style="color:var(--text-white);">${window.plainText(sub.customerName)}</strong></p>
                   <p>رأس المال المدفوع: <strong style="color:var(--green-success);">${sub.paidAmount.toLocaleString()} د.ع</strong></p>
                   <p>المبلغ المستهلك (المكوي): <strong style="color:var(--gold);">${sub.consumedAmount.toLocaleString()} د.ع</strong></p>
                   <hr style="border:1px dashed #444; margin:10px 0;">`;
    
    if(refundable > 0) {
        details += `<p style="color:var(--red-danger); font-size:18px;">المبلغ الواجب إرجاعه للزبون: <strong>${refundable.toLocaleString()} د.ع</strong></p>
                    <p style="font-size:13px; color:var(--text-gray); text-align:right;">(المعادلة: رأس المال - المستهلك. البونص المجاني وقدره ${bonusAmount.toLocaleString()} د.ع يُلغى ولا يُعوض، وسيتم خصم الـ ${refundable.toLocaleString()} من صندوق المكوى).</p>`;
    } else {
        details += `<p style="color:var(--red-danger); font-size:18px;">المبلغ الواجب إرجاعه: <strong>0 د.ع</strong></p>
                    <p style="font-size:13px; color:var(--text-gray); text-align:right;">(لقد استهلك الزبون ${sub.consumedAmount.toLocaleString()} د.ع، وهذا يتجاوز رأس ماله المدفوع. المتبقي لديه هو من البونص المجاني ولا يُسترد لحماية المكوى).</p>`;
    }
    
    document.getElementById('delete-sub-math-details').innerHTML = details;
    document.getElementById('delete-sub-id').value = sub.id;
    
    document.getElementById('modal-cashier-subs').style.display = 'none';
    document.getElementById('modal-delete-sub-warning').style.display = 'flex';
};

window.executeSubDelete = () => {
    const subId = document.getElementById('delete-sub-id').value;
    const subIndex = localData.subscriptions.findIndex(s => s.id === subId);
    if(subIndex === -1) return window.showAlert('لم أعد العثور على هذا الاشتراك؛ حدّث القائمة.', 'error');
    const sub = localData.subscriptions[subIndex];
    
    let refundable = sub.paidAmount - sub.consumedAmount;
    if(refundable < 0) refundable = 0;
    
    const realT = getRealTime();
    let paymentId = null, newPayment = null;
    
    if(refundable > 0) {
        paymentId = 'PAY-' + realT.timestamp;
        newPayment = { id: paymentId, timestamp: realT.timestamp, date: realT.date, type: 'إلغاء اشتراك VIP', amount: refundable, details: `إرجاع مبلغ اشتراك ${sub.customerName}` };
        if(!localData.payments) localData.payments = []; 
        localData.payments.push(newPayment);
    }
    
    window.logAction('إلغاء اشتراك VIP', `حذف اشتراك ${sub.customerName} (المبلغ المُرجع: ${refundable})`, refundable, sub);
    localData.subscriptions.splice(subIndex, 1);
    
    // إعدام فوري من قاعدة البيانات بدون تأخير ومنع حالة اشتراك محذوف بدون استرجاع
    const financialUpdates = { ['royal_data/subscriptions/' + subId]: null };
    if (refundable > 0 && paymentId && newPayment) {
        financialUpdates['royal_data/payments/' + paymentId] = newPayment;
    }
    update(ref(database), financialUpdates);
    
    window.recalculateDailySales();
    updateUI();
    if(window.renderCashierSubs) window.renderCashierSubs();
    if(document.getElementById('admin-screen').classList.contains('active-screen')) window.updateAdminDashboard();
    
    document.getElementById('modal-delete-sub-warning').style.display = 'none'; 
    window.openCashierSubs();
    window.showAlert('تم الحذف النهائي بنجاح!', 'success');
};
// الدفع المختلط (اشتراك + كاش)
window.openPickupSubscription = () => {
    const select = document.getElementById('pay-sub-select');
    select.innerHTML = '<option value="" disabled selected>-- اختر المشترك لسحب الرصيد --</option>';
    
    let hasActive = false;
    (localData.subscriptions || []).forEach(sub => {
        let remaining = sub.totalValue - sub.consumedAmount;
        if(remaining > 0) {
            select.innerHTML += `<option value="${window.escapeHTML(String(sub.id))}">${window.plainText(sub.customerName)} - المتبقي: ${remaining.toLocaleString()} د.ع</option>`;
            hasActive = true;
        }
    });
    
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
    
    let invRemainingToPay = inv.customer ? inv.customer.remaining : inv.total;
    let subBalance = sub.totalValue - sub.consumedAmount;
    
    let deductAmount = Math.min(invRemainingToPay, subBalance);
    let cashAmount = invRemainingToPay - deductAmount;
    
    document.getElementById('pay-sub-total').innerText = invRemainingToPay.toLocaleString();
    document.getElementById('pay-sub-balance').innerText = subBalance.toLocaleString();
    document.getElementById('pay-sub-deduct').innerText = deductAmount.toLocaleString();
    document.getElementById('pay-sub-cash').innerText = cashAmount.toLocaleString();
    
    document.getElementById('pay-sub-cash-row').style.display = cashAmount > 0 ? 'block' : 'none';
    document.getElementById('pay-sub-details').style.display = 'block';
};

window.confirmSubPayment = () => {
    const subId = document.getElementById('pay-sub-select').value;
    const sub = localData.subscriptions.find(s => s.id === subId);
    const inv = localData.invoices.find(i => i.id === pendingPickupId);
    if(!sub || !inv || inv.type !== 'active' || finalizingInvoiceIds.has(inv.id)) return window.showAlert('لم أعد العثور على طلب نشط لاستلامه.', 'error');
    
    let invRemainingToPay = inv.customer ? inv.customer.remaining : inv.total;
    let subBalance = sub.totalValue - sub.consumedAmount;
    
    let deductAmount = Math.min(invRemainingToPay, subBalance);
    let cashAmount = invRemainingToPay - deductAmount;
    
    // التنبيه الشديد في حالة نفاذ بطاقة الزبون وحاجته لدفع كاش متبقي
    if (cashAmount > 0) {
        window.showConfirm(`تنبيه شديد للكاشير ⚠️\n\nرصيد الباقة لا يكفي لتسديد كامل الفاتورة.\nتم خصم (${deductAmount.toLocaleString()} د.ع) من رصيد الباقة.\n\nيجب عليك استلام مبلغ (${cashAmount.toLocaleString()} د.ع) نقداً من الزبون الآن!\n\nهل استلمت المبلغ الكاش؟`, () => {
            window.executeSubPaymentFinal(subId, sub, inv, deductAmount, cashAmount);
        });
    } else {
        // الرصيد كافٍ ولا يوجد دفع كاش
        window.executeSubPaymentFinal(subId, sub, inv, deductAmount, cashAmount);
    }
};

window.executeSubPaymentFinal = (subId, sub, inv, deductAmount, cashAmount) => {
    const currentSub = localData.subscriptions.find(item => item.id === subId);
    const currentInv = localData.invoices.find(item => item.id === (inv && inv.id)) || localData.invoices.find(item => item.id === pendingPickupId);
    if(!currentSub || !currentInv || currentInv.type !== 'active' || finalizingInvoiceIds.has(currentInv.id)) {
        return window.showAlert('لم أعد العثور على طلب نشط لاستلامه.', 'error');
    }
    finalizingInvoiceIds.add(currentInv.id);
    queueMicrotask(() => finalizingInvoiceIds.delete(currentInv.id));

    const invRemainingToPay = currentInv.customer ? currentInv.customer.remaining : currentInv.total;
    const subBalance = Math.max(0, currentSub.totalValue - currentSub.consumedAmount);
    const actualDeduct = Math.min(invRemainingToPay, subBalance);
    const actualCash = Math.max(0, invRemainingToPay - actualDeduct);

    currentSub.consumedAmount += actualDeduct;
    if(!Array.isArray(currentSub.invoices)) currentSub.invoices = [];
    const subInvoiceIndex = currentSub.invoices.findIndex(item => item.id === currentInv.id);
    const subInvoice = { id: currentInv.id, invoiceId: currentInv.id, date: currentInv.date, deducted: actualDeduct, cash: actualCash };
    if(subInvoiceIndex === -1) currentSub.invoices.push(subInvoice);
    else currentSub.invoices[subInvoiceIndex] = subInvoice;

    currentInv.type = 'archived';
    currentInv.paymentType = actualCash > 0 ? 'mixed' : 'subscription';
    currentInv.subscriptionId = currentSub.id;
    if(currentInv.customer) {
        currentInv.customer.remainingPaid = actualCash;
        currentInv.customer.subDeducted = actualDeduct;
        currentInv.customer.remaining = 0;
        const remainingBalText = (currentSub.totalValue - currentSub.consumedAmount).toLocaleString();
        const notesText = currentInv.notes || '';
        const vipMark = notesText.indexOf('💳');
        const baseNotes = vipMark === -1 ? notesText.trim() : notesText.slice(0, vipMark).replace(/\s*\|\s*$/, '').trim();
        currentInv.notes = (baseNotes ? baseNotes + ' | ' : '') + `💳 دُفعت عبر فئة VIP (خُصم ${actualDeduct.toLocaleString()} د.ع). المتبقي من الباقة: ${remainingBalText} د.ع.` + (actualCash > 0 ? ` (المتبقي دُفع كاش: ${actualCash.toLocaleString()} د.ع)` : '');
    }

    const realT = getRealTime();
    let paymentId = null, newPayment = null;
    if(actualCash > 0) {
        paymentId = 'PAY-' + currentInv.id + '-PICKUP';
        newPayment = {
            id: paymentId, invoiceId: currentInv.id, subscriptionId: currentSub.id,
            timestamp: realT.timestamp, time: realT.time, date: realT.date,
            type: 'دفع مختلط (VIP + كاش)', amount: actualCash,
            details: `متبقي فاتورة ${currentInv.dailyNumber || currentInv.id} للزبون ${currentSub.customerName}`
        };
        if(!localData.payments) localData.payments = [];
        const existingPaymentIndex = localData.payments.findIndex(payment => payment.id === paymentId);
        if(existingPaymentIndex === -1) localData.payments.push(newPayment);
        else localData.payments[existingPaymentIndex] = newPayment;
    }

    const financialUpdates = {
        ['royal_data/invoices/' + currentInv.id]: {
            type: currentInv.type, paymentType: currentInv.paymentType, subscriptionId: currentInv.subscriptionId,
            customer: currentInv.customer, notes: currentInv.notes
        },
        ['royal_data/subscriptions/' + currentSub.id]: currentSub
    };
    if(paymentId && newPayment) {
        financialUpdates['royal_data/payments/' + paymentId] = newPayment;
    }
    update(ref(database), financialUpdates);

    window.recalculateDailySales();
    updateUI();
    window.logAction('تسليم طلب (VIP)', `خصم ${actualDeduct} من باقة ${currentSub.customerName}` + (actualCash > 0 ? ` ودفع ${actualCash} كاش` : ''), actualCash, currentInv);

    document.getElementById('modal-pay-via-sub').style.display = 'none';
    window.openActiveOrders();
    try {
        const printing = window.printInvoice(currentInv);
        if (printing && typeof printing.catch === 'function') printing.catch(e => console.error('خطأ في الطباعة', e));
    } catch(e) { console.error('خطأ في الطباعة', e); }
    window.showAlert('تم الخصم من الباقة بنجاح!', 'success');
};

// شاشة إدارة الاشتراكات للآدمن
window.renderAdminSubs = () => {
    const tbody = document.getElementById('admin-subs-body');
    if(!tbody) return;
    tbody.innerHTML = '';
    
    let sorted = [...(localData.subscriptions || [])].sort((a,b) => b.timestamp - a.timestamp);
    
    sorted.forEach(sub => {
        let remaining = sub.totalValue - sub.consumedAmount;
        tbody.innerHTML += `<tr>
            <td>${window.plainText(sub.date)}</td>
            <td style="font-weight:bold;">${window.plainText(sub.customerName)}</td>
            <td>${window.plainText(sub.customerPhone || '-')}</td>
            <td><span style="background:var(--dark-gray); padding:3px 6px; border-radius:4px; border:1px solid var(--gold);">${window.plainText(sub.packageName)}</span></td>
            <td style="color:var(--green-success); font-weight:bold;">${sub.paidAmount.toLocaleString()}</td>
            <td style="color:var(--gold); font-weight:bold; font-size:16px;">${remaining.toLocaleString()}</td>
            <td><button class="top-bar-btn" style="padding:4px 8px; font-size:12px; border-color:#4a90e2; color:#4a90e2;" data-sub-id="${window.escapeHTML(String(sub.id))}" onclick="window.viewAdminSubInvoices(this.getAttribute('data-sub-id'))">عرض الفواتير</button></td>
        </tr>`;
    });
};

window.viewAdminSubInvoices = (subId) => {
    const sub = localData.subscriptions.find(s => s.id === subId);
    if(!sub) return window.showAlert('لم أعد العثور على هذا الاشتراك؛ حدّث القائمة.', 'error');
    
    const tbody = document.getElementById('admin-sub-invoices-body');
    tbody.innerHTML = '';
    
    if(!sub.invoices || sub.invoices.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;">لا توجد فواتير مسحوبة من هذه الباقة حتى الآن</td></tr>';
    } else {
        sub.invoices.forEach(invData => {
            tbody.innerHTML += `<tr>
                <td>${window.plainText(invData.date)}</td>
                <td style="font-weight:bold;">${window.plainText(invData.id)}</td>
                <td style="color:var(--gold); font-weight:bold;">${invData.deducted.toLocaleString()}</td>
                <td style="color:var(--green-success); font-weight:bold;">${invData.cash.toLocaleString()}</td>
                <td><button class="top-bar-btn" style="padding:4px 8px; font-size:12px;" data-inv-id="${window.escapeHTML(String(invData.id))}" onclick="window.viewInvoice(this.getAttribute('data-inv-id'))"><i class="fa-solid fa-eye"></i> الفاتورة</button></td>
            </tr>`;
        });
    }
    document.getElementById('modal-admin-sub-invoices').style.display = 'flex';
};

// =========================================================
// --- محرك صندوق البينتو (Bento Box) لحساب القطع بدقة ---
// =========================================================
window.updateBentoBox = () => {
    let currentPieces = 0; let enteredToday = 0; let finishedToday = 0;
    let monthEntered = 0; let monthFinished = 0;

    /* يوم العرض: يوم العمل الجاري (تصفير الثامنة) أو يومٌ اختاره المستخدم على
       الجوال. والاختيار هنا في القراءة لا في البيانات — نفس الفواتير ونفس
       الشروط، فما يراه اليوم وما يراه أمس من مصدر واحد. */
    let today = window.royalDayKeyView();
    let currentMonth = today.substring(0, 7); // استخراج YYYY-MM
    const deliveredInvoiceIds = new Set();
    const countedDeliveryIds = new Set();

    // التسليم الفعلي يُنسب إلى يوم حدوثه، لا إلى يوم إنشاء الطلب.
    (localData.logs || []).forEach(log => {
        if (!String(log.type || '').includes('تسليم طلب')) return;
        const invoiceId = log.snapshot && log.snapshot.id ? String(log.snapshot.id) : '';
        if (invoiceId) {
            deliveredInvoiceIds.add(invoiceId);
            if (countedDeliveryIds.has(invoiceId)) return;
            countedDeliveryIds.add(invoiceId);
        }
        let itemsCount = (log.snapshot?.items || []).reduce((sum, item) => sum + (item.qty || 1), 0);
        if (log.date === today) finishedToday += itemsCount;
        if (String(log.date || '').startsWith(currentMonth)) monthFinished += itemsCount;
    });

    (localData.invoices || []).forEach(inv => {
        let itemsCount = (inv.items || []).reduce((sum, item) => sum + (item.qty || 1), 0);

        if (inv.type === 'active') currentPieces += itemsCount;

        if (inv.date === today) enteredToday += itemsCount;
        if (String(inv.date || '').startsWith(currentMonth)) monthEntered += itemsCount;

        // البيع المباشر يُحسب من فاتورته، والطلبات المسلّمة من سجل التسليم.
        // نستخدم تاريخ الفاتورة فقط كبديل للسجلات القديمة التي لا تحتوي سجل تسليم.
        const legacyArchivedWithoutLog = inv.type === 'archived' && !deliveredInvoiceIds.has(String(inv.id));
        if (inv.type === 'cash' || inv.type === 'electronic' || legacyArchivedWithoutLog) {
            if (inv.date === today) finishedToday += itemsCount;
            if (String(inv.date || '').startsWith(currentMonth)) monthFinished += itemsCount;
        }
    });

    // ضخ الأرقام في واجهة البينتو مع تأثيرات بصرية
    const animateEl = (id, val) => {
        let el = document.getElementById(id);
        if (!el) return;
        el.innerText = val.toLocaleString();
        /* الجوال يقلّب يوم العرض بدعوة من هنا، والنَفخة كانت تجعل ثلاثة أرقام
           تنتفخ لحظة اللمسة فتُقرأ كأن اللوحة بُنيت من جديد. */
        if (window.royalBentoQuiet) return;
        el.style.transform = 'scale(1.1)';
        setTimeout(() => { el.style.transform = 'scale(1)'; }, 300);
    };

    animateEl('bento-current-pieces', currentPieces);
    animateEl('bento-entered-today', enteredToday);
    animateEl('bento-finished-today', finishedToday);
    if(document.getElementById('bento-month-entered')) document.getElementById('bento-month-entered').innerText = monthEntered.toLocaleString();
    if(document.getElementById('bento-month-finished')) document.getElementById('bento-month-finished').innerText = monthFinished.toLocaleString();
};

// =========================================================
// --- محرك الغوص في البيانات (Drill-down Modals) ---
// =========================================================
window.viewDayTransactions = (dateStr) => {
    document.getElementById('drill-day-title').innerText = dateStr;
    const tbody = document.getElementById('drill-transactions-body');
    
    let totalIn = 0; let totalOut = 0;

    // حساب أموال الكاش الحقيقية لهذا اليوم
    (localData.payments || []).forEach(p => {
         if(p.date === dateStr) {
             if (p.type === 'إلغاء اشتراك VIP') totalOut += p.amount;
             else totalIn += p.amount;
         }
    });
    (localData.expenses || []).forEach(e => { if(e.date === dateStr) totalOut += e.amount; });

    document.getElementById('drill-day-in').innerText = totalIn.toLocaleString();
    document.getElementById('drill-day-out').innerText = totalOut.toLocaleString();

    // استخراج فواتير هذا اليوم — لصق واحد بدل إعادة تحليل الجدول لكل صف
    const rows = [];
    let dayInvoices = (localData.invoices || []).filter(inv => inv.date === dateStr);
    
    dayInvoices.sort((a,b) => b.timestamp - a.timestamp).forEach(inv => {
        let typeStr = inv.type === 'active' ? 'تسجيل طلب' : (inv.type === 'archived' ? 'تسليم طلب' : 'بيع مباشر');
        let typeColor = inv.type === 'active' ? 'var(--gold)' : (inv.type === 'archived' ? 'var(--green-success)' : '#4a90e2');
        
        let custName = inv.customer ? inv.customer.name : 'عميل نقدي';
        let deposit = inv.customer ? inv.customer.paid : 0;
        let discount = inv.discount || 0;
        
        let statusBadge = '';
        if (inv.type === 'active') {
            statusBadge = `<span style="color:var(--red-danger);">المتبقي: ${(inv.customer?.remaining || 0).toLocaleString()}</span>`;
        } else {
            let paid = (inv.type==='cash'||inv.type==='electronic') ? inv.total : (inv.customer?.remainingPaid || inv.total);
            statusBadge = `<span style="color:var(--green-success);">المقبوض: ${paid.toLocaleString()}</span>`;
        }

        rows.push(`
            <tr data-inv-id="${window.escapeHTML(inv.id)}" onclick="window.viewTransactionDetails(this.getAttribute('data-inv-id'))">
                <td style="color:${typeColor}; font-weight:bold;">${typeStr}</td>
                <td>${window.plainText(inv.dailyNumber || inv.id.slice(-4))}</td>
                <td style="font-weight:bold;">${window.plainText(custName)}</td>
                <td dir="ltr" style="color:var(--text-gray); font-size:12px;">${window.plainText(inv.time)}</td>
                <td style="font-weight:900;">${inv.total.toLocaleString()}</td>
                <td>${discount > 0 ? discount.toLocaleString() : '-'}</td>
                <td>${deposit > 0 ? deposit.toLocaleString() : '-'}</td>
                <td style="font-weight:bold;">${statusBadge}</td>
            </tr>
        `);
    });
    tbody.innerHTML = rows.join('');

    document.getElementById('modal-daily-transactions').style.display = 'flex';
};

window.viewTransactionDetails = (invId) => {
    const inv = localData.invoices.find(i => i.id === invId);
    if(!inv) return;
    
    let custName = inv.customer ? inv.customer.name : 'عميل نقدي';
    let custPhone = inv.customer && inv.customer.phone ? inv.customer.phone : '';
    
    document.getElementById('drill-cart-info').innerHTML = `
        <div style="display:flex; justify-content:space-between; border-bottom:1px dashed #444; padding-bottom:10px; margin-bottom:10px;">
            <span>رقم القائمة: <strong style="color:var(--gold);">${window.plainText(inv.dailyNumber || inv.id.slice(-6))}</strong></span>
            <span dir="ltr">${window.plainText(inv.time)}</span>
        </div>
        <p><strong>الزبون:</strong> <span style="color:var(--text-white);">${window.plainText(custName)}</span> ${(custPhone ? ' - ' + window.plainText(custPhone) : '')}</p>
        <p><strong>إجمالي القائمة:</strong> <span style="color:var(--green-success); font-weight:bold;">${inv.total.toLocaleString()} د.ع</span></p>
        ${inv.notes ? `<p style="margin-top:8px;"><strong>ملاحظات:</strong> <span style="color:var(--text-gray);">${window.plainText(inv.notes)}</span></p>` : ''}
    `;

    const tbody = document.getElementById('drill-cart-items-body');
    tbody.innerHTML = '';
    (inv.items || []).forEach(item => {
        tbody.innerHTML += `<tr>
            <td style="font-weight:bold;">${window.plainText(item.name)}</td>
            <td style="color:var(--text-gray); font-size:12px;">${window.plainText(item.serviceName)}</td>
            <td style="color:var(--gold); font-weight:900;">${item.qty}</td>
            <td style="font-weight:bold;">${(item.price * item.qty).toLocaleString()}</td>
        </tr>`;
    });

    document.getElementById('modal-transaction-details').style.display = 'flex';
};

window.onload = initializeDB;

// جسر قراءة لطبقة الجوال: بطاقات الصرفيات تحتاج وقت الحركة لتصفية الشهر وعرض الساعة
window.getExpensesForMobile = () => (localData.expenses || []).map(exp => ({
    date: exp.date,
    detail: exp.detail,
    amount: exp.amount,
    timestamp: exp.timestamp
}));

// دالة فتح الصرفيات للآدمن مع استخراج اسم اليوم
window.openAdminExpensesModal = () => {
    const tbody = document.getElementById('admin-expenses-detail-body');
    if(!tbody) return;
    
    const monthInput = document.getElementById('admin-month-filter');
    let selectedMonth = monthInput ? monthInput.value : '';
    if (!selectedMonth) {
        const now = getRealTime().obj;
        selectedMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        if (monthInput) monthInput.value = selectedMonth;
    }
    const isAllTime = selectedMonth === 'all';

    // ترتيب من الأحدث للأقدم — بناء الصفوف في مصفوفة ثم لصق واحد:
    // innerHTML += داخل حلقة يعيد تحليل الجدول كله مع كل صف ويثقل الفتح
    const rows = [];
    const sorted = (localData.expenses || []).slice().filter(exp => {
        if (isAllTime) return true;
        const timestamp = exp.timestamp || new Date(exp.date + 'T00:00:00').getTime();
        const dateObj = new Date(timestamp);
        const monthStr = `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`;
        return monthStr === selectedMonth;
    }).sort((a, b) => b.timestamp - a.timestamp);
    // مُنسّق اليوم يُبنى مرة واحدة: بناؤه لكل صف كان يثقل فتح القوائم الطويلة
    const dayFmt = new Intl.DateTimeFormat('ar-IQ', { weekday: 'long' });
    
    sorted.forEach(exp => {
        // استخراج اسم اليوم (جمعة، سبت...)
        const timestamp = exp.timestamp || new Date(exp.date + 'T00:00:00').getTime();
        const dateObj = new Date(timestamp);
        const dayName = dayFmt.format(dateObj);
        // التدخل الجراحي: تعقيم المدخلات
        const safeDetail = window.escapeHTML(exp.detail);
        const safeDate = window.escapeHTML(exp.date || '-');
        
        rows.push(`
            <tr>
                <td>${safeDate}</td>
                <td style="color:var(--gold); font-weight:bold;">${dayName}</td>
                <td>${safeDetail}</td>
                <td style="color:var(--red-danger); font-weight:bold;">${exp.amount.toLocaleString()} د.ع</td>
            </tr>
        `);
    });
    tbody.innerHTML = rows.join('');
    
    document.getElementById('modal-admin-expenses').style.display = 'flex';
};
// دالة عرض وتصفية سجل الحركات (Audit Log)
window.renderLogs = () => {
    const tbody = document.getElementById('logs-table-body');
    if(!tbody) return;

    let filterText = document.getElementById('log-search-text')?.value || '';
    let dateFrom = document.getElementById('log-date-from')?.value;
    let dateTo = document.getElementById('log-date-to')?.value;

    // الافتراضي: عرض حركات اليوم فقط لحماية الذاكرة وتسريع المتصفح
    if (!dateFrom && !dateTo) {
        const today = getRealTime().date;
        dateFrom = today; dateTo = today;
        if(document.getElementById('log-date-from')) document.getElementById('log-date-from').value = today;
        if(document.getElementById('log-date-to')) document.getElementById('log-date-to').value = today;
    }

    const startTimestamp = dateFrom ? new Date(dateFrom + 'T00:00:00').getTime() : 0;
    const endTimestamp = dateTo ? new Date(dateTo + 'T23:59:59').getTime() : Infinity;

    const sorted = (localData.logs || []).slice().sort((a,b) => b.timestamp - a.timestamp);
    const rows = [];
    sorted.forEach(log => {
        // حماية الذاكرة: تجاوز الحركات التي لا تطابق التاريخ
        if (log.timestamp < startTimestamp || log.timestamp > endTimestamp) return;
        // فلتر البحث النصي
        const detailsText = window.decodeText(log.details || '');
        const typeText = window.decodeText(log.type || '');
        if (filterText && !detailsText.includes(filterText) && !typeText.includes(filterText)) return;

        let typeClass = 'log-type ';
        if(typeText.includes('حذف')) typeClass += 'log-delete';
        else if(typeText.includes('تعديل')) typeClass += 'log-edit';
        else typeClass += 'log-add';

        let actionBtn = log.snapshot ? `<button class="top-bar-btn" style="padding: 4px 10px; font-size:12px; border-color:#4a90e2; color:#4a90e2;" data-log-id="${window.escapeHTML(String(log.id))}" onclick="window.viewLogDetails(this.getAttribute('data-log-id'))" title="عرض التفاصيل"><i class="fa-solid fa-eye"></i></button>` : '-';

        rows.push(`
            <tr>
                <td style="font-size:13px; color:var(--text-gray);">${window.plainText(log.date)} <br> ${window.plainText(log.time)}</td>
                <td><span class="${typeClass}">${window.plainText(log.type)}</span></td>
                <td>${window.plainText(log.details)}</td>
                <td style="font-weight:bold;">${(Number(log.amount) || 0).toLocaleString()} د.ع</td>
                <td>${actionBtn}</td>
            </tr>
        `);
    });
    tbody.innerHTML = rows.join('');
};

// ==========================================================
// ⚠️ الزر النووي: تصفير قاعدة البيانات بالكامل (استخدام لمرة واحدة فقط) ⚠️
// ==========================================================
window.nukeDatabaseAndReset = () => {
    let confirmNuke = prompt("تحذير خطير: هذا الإجراء سيمسح جميع البيانات (الفواتير، الزبائن، المحفظة، السجل، الديون). اكتب 'نعم' للتأكيد:");
    
    if (confirmNuke === 'نعم') {
        import("./vendor/firebase/firebase-database.js").then(({ update, ref }) => {
            // نكتب بيانات فارغة/أساسية فوق كل مسارات النظام
            const resetData = {
                catalog: [
                    { id: 'suit', name: 'بدلة رجالية', icon: 'fa-user-tie', prices: { wash_iron: 8000, iron_only: 5000 } },
                    { id: 'abaya', name: 'عباءة نسائية', icon: 'fa-person-dress', prices: { wash_iron: 6000, iron_only: 4000 } },
                    { id: 'arabic', name: 'الزي العربي', icon: 'fa-user-nurse', prices: { wash_iron: 4000, iron_only: 3000 } },
                    { id: 'military', name: 'بدلة عسكرية', icon: 'fa-person-military-rifle', prices: { wash_iron: 6000, iron_only: 5000 } },
                    { id: 'coat', name: 'كوت', icon: 'fa-user-secret', prices: { wash_iron: 6000, iron_only: 4000 } },
                    { id: 'shirt', name: 'قميص', icon: 'fa-shirt', prices: { wash_iron: 3000, iron_only: 2000 } }
                ],
                invoices: {},
                expenses: {},
                debts: {},
                logs: {},
                partnerTx: {},
                subscriptions: {},
                payments: {},
                settings: { name: "مكوى رويال VIP", phone: "07800000000", address: "الكوفة، النجف الأشرف" },
                lastDate: new Date().toDateString()
            };

            update(ref(window.db || database, 'royal_data'), resetData)
                .then(() => {
                    // تصفير الذاكرة المحلية للكاش
                    localStorage.removeItem('cart_draft');
                    alert("💥 تم تدمير وتصفير قاعدة البيانات بنجاح! سيتم إعادة تحميل النظام الآن.");
                    window.location.reload();
                })
                .catch((error) => {
                    alert("حدث خطأ أثناء التصفير: " + error.message);
                });
        });
    } else {
        alert("تم إلغاء عملية التصفير.");
    }
};
window.filterLogs = () => window.renderLogs();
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
            const rawNotes = typeof info === 'object' && info.releaseNotes ? info.releaseNotes : 'تحسينات شاملة على أداء واستقرار النظام.\nتحديثات أمنية وإصلاحات خلفية.';
            const notesText = (Array.isArray(rawNotes) ? rawNotes.join('\n') : String(rawNotes)).replace(/<[^>]*>/g, ' ').trim();
            
            document.getElementById('update-version-text').innerText = `إصدار جديد (v${versionText}) متاح للتحميل!`;
            const notesEl = document.getElementById('update-release-notes');
            notesEl.textContent = 'أبرز ما في هذا التحديث:\n' + notesText;
            notesEl.style.whiteSpace = 'pre-line';
            const downloadBtn = document.getElementById('btn-download-update');
            downloadBtn.style.display = 'block';
            downloadBtn.disabled = false;
            downloadBtn.textContent = 'تحميل الآن';
            document.getElementById('btn-ignore-update').style.display = 'block';
            document.getElementById('btn-ignore-update').innerText = 'تجاهل مؤقتاً';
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
        document.getElementById('btn-ignore-update').style.display = 'none';
        document.getElementById('update-progress-container').style.display = 'block';
        document.getElementById('update-version-text').innerText = 'جاري التحميل... يمكنك إكمال البيع ولن يتم الإغلاق الآن';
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

        const downloadBtn = document.getElementById('btn-download-update');
        if(downloadBtn) {
            downloadBtn.style.display = 'block';
            downloadBtn.disabled = false;
            downloadBtn.textContent = 'إعادة المحاولة';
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
        const downloadBtn = document.getElementById('btn-download-update');
        downloadBtn.style.display = 'block';
        downloadBtn.disabled = false;
        downloadBtn.textContent = 'تثبيت وإعادة التشغيل الآن';
        const btnIgnore = document.getElementById('btn-ignore-update');
        btnIgnore.style.display = 'block';
        btnIgnore.innerText = 'تثبيت لاحقاً';
    });
}
// إخفاء شاشة التحميل إجبارياً بعد ثانيتين (لدعم الأوفلاين)
window.addEventListener('load', () => {
    setTimeout(() => {
        // استبدل 'loading-screen-id' بالـ id الحقيقي لشاشة التحميل عندك في HTML
        const loadingScreen = document.getElementById('loading-screen-id'); 
        if (loadingScreen) {
            loadingScreen.style.display = 'none';
        }
    }, 2000); // 2000 تعني ثانيتين، يمكنك تقليلها إلى 1000
});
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

// ==========================================
// --- قراءة فقط لطبقة الجوال: لا تُعدّل ولا تحفظ أي شيء ---
// تُعيد مفتاح تاريخ اليوم بنفس مصدر النظام (getRealTime) ونفس مجموعة الفواتير،
// فلا تُحسب قيمة ولا يُكتب في قاعدة بيانات. تُستخدم لعرض لوحة «تفاصيل اليوم» فقط.
window.royalTodayKey = () => getRealTime().date;
window.royalTodayOrdersValue = () => {
    /* نفس يوم العرض في محرك البينتو: الطلبات المسجلة تُعدّ ليوم اللوحة لا
       ليوم التقويم، وإلا صار فوق البطاقة رقمٌ وتحتها رقمٌ آخر. */
    const today = window.royalDayKeyView();
    return (localData.invoices || []).filter((i) => i && i.date === today)
        .reduce((s, i) => s + (Number(i.total) || 0), 0);
};
/* مرجع حيّ للقراءة فقط: محرك الإحصاءات على الجوال يقرأ منه ولا يكتب أبداً. */
window.royalDataRead = () => localData;

/* ملخّص يوم واحد من فهرس كل الأيام — نفس أرقام جدول التقارير، لا حساب جديد.
   بلا سجلّ يُعيد null: تعرض اللوحة صفراً وتقول «لا حركة» بدل أن تخترع رقماً. */
window.royalDaySummary = (key) => {
    const idx = window.royalDailyIndex || {};
    return idx[String(key || '')] || null;
};

/* الأيام الأحدث للوحة الاختيار على الجوال، ببيعها وصرفها وصافيها. */
window.royalDayList = (limit) => {
    const idx = window.royalDailyIndex || {};
    return Object.keys(idx)
        .sort((a, b) => (idx[b].timestamp || 0) - (idx[a].timestamp || 0))
        .slice(0, Number(limit) || 45)
        .map((k) => {
            const sales = Number(idx[k].sales) || 0;
            const expenses = Number(idx[k].expenses) || 0;
            return {
                key: k, sales: sales, expenses: expenses, net: sales - expenses,
                details: (idx[k].details || []).slice(0, 6)
            };
        });
};
