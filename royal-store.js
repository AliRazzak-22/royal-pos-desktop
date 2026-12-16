/*
 * royal-store.js — المخزن المحلي (Local-First) على IndexedDB عبر Dexie.
 *
 * ليش هذا الملف موجود:
 *   الكاش القديم كان localStorage.setItem(JSON.stringify(كل البيانات)).
 *   القياس الحي: الحمولة 2.85 ميغابايت (1218 فاتورة + 3021 سجل + 737 دفعة)،
 *   والكلفة 23–45ms على جهاز تطوير قوي — أي ~150ms+ تجميد للخيط الرئيسي
 *   على معالج جيل سادس، مع كل حركة مالية. وlocalStorage حدّه ~5MB، فالوصول
 *   للحد كان يعني فشل الحفظ بصمت وضياع البيانات عند التشغيل بدون إنترنت.
 *
 *   IndexedDB: لا حدّ 5MB، والكتابة غير متزامنة (على خيط الإدخال/الإخراج)،
 *   وتُخزَّن الكائنات مباشرة بلا JSON.stringify.
 *
 * ضمانات السلامة (مسار مالي):
 *   - الكتابة كاملة دائماً (ماكو تخطّي لمجموعة "ما تغيّرت") → ماكو بيانات قديمة.
 *   - مؤجلة ومُجمَّعة (debounce + requestIdleCallback) → ما تقاطع تفاعل المستخدم.
 *   - تُفرَغ فوراً عند إخفاء/إغلاق النافذة حتى ما تضيع حركة أخيرة.
 *   - ترحيل الكاش القديم مرة وحدة، مع تحقق بالقراءة قبل حذف مفتاح localStorage.
 *   - إذا IndexedDB غير متاح: رجوع تلقائي لـlocalStorage بنفس السلوك القديم.
 */
import Dexie from './vendor/dexie/dexie.min.mjs';

const DB_NAME = 'royal_local_v1';
const LEGACY_KEY = 'royal_data_cache_v1';
const MIGRATED_FLAG = 'royal_idb_migrated_v1';
const SAVE_DEBOUNCE_MS = 400;

// كل مجموعة تُخزَّن بسجل مستقل: القراءة والكتابة يصيران انتقائياً بلا فك شجرة كاملة.
const COLLECTIONS = ['invoices', 'catalog', 'expenses', 'debts', 'logs', 'partnerTx', 'subscriptions', 'payments'];
const META_KEY = '__meta__';

let db = null;
let mode = 'pending';            // pending | idb | localstorage
let saveTimer = null;
let idleHandle = null;
let pendingPayload = null;
let lastWrite = Promise.resolve();
const listeners = new Set();

function legacyRead() {
    try {
        const raw = localStorage.getItem(LEGACY_KEY);
        if (!raw) return null;
        const obj = JSON.parse(raw);
        return (obj && typeof obj === 'object') ? obj : null;
    } catch (_) { return null; }
}

function legacyWrite(payload) {
    try { localStorage.setItem(LEGACY_KEY, JSON.stringify(payload)); return true; }
    catch (_) { return false; }
}

function splitPayload(data) {
    const { password, ...safeSettings } = (data && data.settings) || {};
    const records = COLLECTIONS.map(name => ({
        k: name,
        rows: Array.isArray(data && data[name]) ? data[name] : []
    }));
    records.push({
        k: META_KEY,
        rows: {
            settings: safeSettings,
            dailySalesCash: data ? data.dailySalesCash : 0,
            dailySalesElectronic: data ? data.dailySalesElectronic : 0,
            lastDate: data ? data.lastDate : null
        }
    });
    return records;
}

function joinRecords(records) {
    const out = {};
    let meta = null;
    for (const rec of records) {
        if (!rec) continue;
        if (rec.k === META_KEY) meta = rec.rows;
        else out[rec.k] = rec.rows;
    }
    if (meta) {
        out.settings = meta.settings || {};
        out.dailySalesCash = meta.dailySalesCash;
        out.dailySalesElectronic = meta.dailySalesElectronic;
        out.lastDate = meta.lastDate;
    }
    return out;
}

async function migrateLegacy() {
    // علم الترحيل: يمنع إعادة ترحيل نسخة localStorage المجمّدة فوق بيانات أحدث
    // في IndexedDB عند كل إقلاع (كان بيسبّب فقدان بيانات محدّثة).
    try { if (localStorage.getItem(MIGRATED_FLAG) === '1') return; } catch (_) {}
    const legacy = legacyRead();
    if (!legacy) {
        try { localStorage.setItem(MIGRATED_FLAG, '1'); } catch (_) {}
        return;
    }
    const records = splitPayload(legacy);
    await db.table('kv').bulkPut(records);
    // تحقق بالقراءة قبل اعتماد الترحيل: ما نعلّمه ناجحاً إلا إذا تأكدنا إن النسخة وصلت.
    const back = await db.table('kv').bulkGet(records.map(r => r.k));
    const ok = back.every((r, i) => r && r.k === records[i].k);
    if (!ok) throw new Error('migration read-back mismatch');
    const countsMatch = COLLECTIONS.every(name => {
        const src = Array.isArray(legacy[name]) ? legacy[name].length : 0;
        const dst = back.find(r => r && r.k === name);
        return dst && Array.isArray(dst.rows) && dst.rows.length === src;
    });
    if (!countsMatch) throw new Error('migration count mismatch');
    // نُبقي مفتاح localStorage القديم مجمّداً (ما نكتبه بعد اليوم) حتى لو رجع
    // المستخدم للنسخة القديمة بضغطة، تلقى كاش Offline موجود مو فاضي.
    try { localStorage.setItem(MIGRATED_FLAG, '1'); } catch (_) {}
}

/* شبكة أمان للاسترجاع بضغطة: مفتاح localStorage القديم لازم يبقى موجود حتى
   النسخة القديمة ترجع تشتغل Offline فوراً بعد الاسترجاع. إذا كان محذوفاً
   (نسخة ترحيل سابقة حذفته)، نعيد بناءه مرة وحدة من IndexedDB — نفس البيانات
   اللي تحقّقنا منها بالقراءة والعدّ. ما يتكرر: وجود المفتاح يوقفه. */
async function ensureLegacyMirror() {
    try {
        if (localStorage.getItem(LEGACY_KEY) !== null) return;
        const records = await db.table('kv').bulkGet([...COLLECTIONS, META_KEY]);
        if (!records.some(Boolean)) return;
        legacyWrite(joinRecords(records));
    } catch (_) {}
}

async function open() {
    if (typeof indexedDB === 'undefined') throw new Error('IndexedDB unavailable');
    db = new Dexie(DB_NAME);
    db.version(1).stores({ kv: 'k' });
    await db.open();
    await migrateLegacy();
    await ensureLegacyMirror();
    mode = 'idb';
}

function useLocalStorageFallback() {
    mode = 'localstorage';
    db = null;
}

/* التهيئة مرة وحدة عند الإقلاع. ما ترمي أبداً: أسوأ حالة نرجع لـlocalStorage. */
export async function initStore() {
    if (mode !== 'pending') return mode;
    // طبقة الجوال (mobile-shell.js) تُحمّل بنفس الصفحة وتقرأ نفس مفتاح localStorage.
    // الترحيل يحذف ذلك المفتاح، فلو طبّقناه على الموبايل كسرنا كاشه Offline.
    // هدف الأداء هو كاشير الديسكتوب، فالموبايل يبقى بسلوكه القديم حرفياً.
    const isMobile = typeof document !== 'undefined'
        && document.documentElement.classList.contains('is-mobile');
    if (isMobile) {
        useLocalStorageFallback();
        listeners.forEach(fn => { try { fn(mode); } catch (_) {} });
        return mode;
    }
    try {
        await open();
    } catch (err) {
        console.warn('[royal-store] IndexedDB غير متاح، نرجع لـlocalStorage:', err && err.message);
        useLocalStorageFallback();
    }
    listeners.forEach(fn => { try { fn(mode); } catch (_) {} });
    return mode;
}

export function storeMode() { return mode; }
export function onStoreReady(fn) { listeners.add(fn); return () => listeners.delete(fn); }

async function writeNow(payload) {
    if (mode === 'idb' && db) {
        await db.table('kv').bulkPut(splitPayload(payload));
        return;
    }
    legacyWrite(payload);
}

function flushIdle() {
    idleHandle = null;
    const payload = pendingPayload;
    pendingPayload = null;
    if (!payload) return lastWrite;
    // تسلسل الكتابات: ما تتداخل نسخة قديمة فوق نسخة أحدث.
    lastWrite = lastWrite.then(() => writeNow(payload)).catch(err => {
        console.warn('[royal-store] فشل الحفظ المحلي:', err && err.message);
        if (mode === 'idb') { useLocalStorageFallback(); legacyWrite(payload); }
    });
    return lastWrite;
}

/* كتابة مؤجلة: تُجمَّع الحركات المتتالية وتُنفَّذ بوقت خمول حتى ما تتجمد الواجهة.
   وضع localStorage (الموبايل أو تعذّر IndexedDB) يكتب فوراً مثل السلوك الأصلي. */
export function saveCache(data) {
    if (mode === 'localstorage') { legacyWrite(data); return; }
    pendingPayload = data;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        saveTimer = null;
        if (idleHandle != null) return;
        if (typeof requestIdleCallback === 'function') {
            idleHandle = requestIdleCallback(flushIdle, { timeout: 1200 });
        } else {
            idleHandle = setTimeout(flushIdle, 0);
        }
    }, SAVE_DEBOUNCE_MS);
}

/* إفراغ فوري — يُستدعى عند إخفاء النافذة/الإغلاق حتى ما تضيع آخر حركة. */
export function flushCache() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (idleHandle != null) {
        if (typeof cancelIdleCallback === 'function' && typeof requestIdleCallback === 'function') cancelIdleCallback(idleHandle);
        else clearTimeout(idleHandle);
        idleHandle = null;
    }
    return flushIdle();
}

export async function loadCache() {
    if (mode === 'pending') await initStore();
    if (mode === 'idb' && db) {
        try {
            const keys = [...COLLECTIONS, META_KEY];
            const records = await db.table('kv').bulkGet(keys);
            if (records.some(Boolean)) return joinRecords(records);
        } catch (err) {
            console.warn('[royal-store] فشل القراءة، نجرّب localStorage:', err && err.message);
        }
    }
    return legacyRead();
}

/* تشخيص يُعرض بالكونسول عند الطلب: الوضع، الحجم، وآخر كتابة. */
export async function storeStats() {
    if (mode !== 'idb' || !db) return { mode, legacyBytes: (localStorage.getItem(LEGACY_KEY) || '').length };
    const records = await db.table('kv').toArray();
    const counts = {};
    for (const r of records) counts[r.k] = Array.isArray(r.rows) ? r.rows.length : 'meta';
    return { mode, db: DB_NAME, records: records.length, counts };
}