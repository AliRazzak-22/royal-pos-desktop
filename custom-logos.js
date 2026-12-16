/*
 * custom-logos.js — سجل اللوغوات المصمّمة (SVG) للقطع التي لا تغطيها مكتبة FontAwesome.
 *
 * المكتبة الأصلية (FontAwesome) تبقى هي الأساس ولا يتغيّر منها شيء. هذا السجل
 * "يضيف إليها" فقط: أي قطعة ما إلها أيقونة حلوة بالمكتبة، تكدر تسوي لها لوغو
 * وتضيفه هنا، فيظهر بنفس حجم وستايل وتأثير أيقونات المكتبة تماماً — لأنه يُرسم
 * بـ width/height = 1em و fill = currentColor، فيتلوّن ويتحجّم ويتفاعل مع الـ hover
 * مثل أيقونة FontAwesome حرفياً.
 *
 * الإضافة تتم تلقائياً عبر السكربت:  node tools/make-logo.mjs
 * (لا تعدّل هذا الملف يدوياً إلا إذا كنت تعرف؛ السكربت يضيف الأسطر لك).
 */
(function (root) {
    'use strict';

    // كل إدخال:  "المفتاح": { ar: 'الاسم للعرض', vb: 'viewBox', svg: 'مسار/مسارات SVG بلون واحد' }
    // اتركه فارغاً؛ السكربت يملؤه. مثال:
    //   "shemagh": { ar: 'شماغ', vb: '0 0 24 24', svg: '<path d="..."/>' },
    var LOGOS = {
    };

    function has(key) { return Object.prototype.hasOwnProperty.call(LOGOS, key); }

    // يُخرج الـ SVG بنفس مقاس ولون أيقونة المكتبة (1em + currentColor) فيتطابق الستايل والتأثير.
    function render(key) {
        var l = LOGOS[key];
        if (!l) return '';
        var vb = l.vb || '0 0 24 24';
        return '<svg class="item-icon" viewBox="' + vb + '" width="1em" height="1em" fill="currentColor" aria-hidden="true">' + l.svg + '</svg>';
    }

    function list() {
        return Object.keys(LOGOS).map(function (k) {
            return { key: k, value: 'svg:' + k, title: LOGOS[k].ar || k };
        });
    }

    function isValue(v) {
        v = String(v == null ? '' : v);
        return v.indexOf('svg:') === 0 && has(v.slice(4));
    }

    var API = {
        version: '1.0.0',
        has: has,
        render: render,
        list: list,
        isValue: isValue,
        count: function () { return Object.keys(LOGOS).length; },
        _LOGOS: LOGOS
    };

    if (typeof window !== 'undefined') window.royalCustomLogos = API;
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
