/* =====================================================================
   رويال — طبقة الموشن الزجاجي (سطح المكتب فقط)
   لا تلمس app.js ولا أي منطق تجاري: تضيف إطاراً ثابتاً للنوافذ (عنوان + إغلاق)،
   موشن دخول/انسحاب، إعادة التمرير للأعلى عند الفتح، وبناءً تدريجياً للكاشير
   عند أول فتح (~2 ثانية، مرة واحدة). الحركة عبر transform/opacity فقط (60fps).
   في الوضع الذهبي تبقى الأغلفة شفافة فلا يتغير الشكل الأصلي. تُحترم reduced-motion.
   ===================================================================== */
(function () {
    'use strict';
    var root = document.documentElement;
    if (root.classList.contains('is-mobile')) return; // طبقة الجوال مستقلة (mobile-shell.js)

    var EASE = 'cubic-bezier(.16,1,.3,1)';
    function noir() { return root.getAttribute('data-theme') === 'noir'; }
    function reduced() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    function anim(el, frames, opts) {
        if (!el || !el.animate) return null;
        try { return el.animate(frames, opts); } catch (e) { return null; }
    }

    /* ---------------------------------------------------------------
       1) إطار النافذة الثابت: رأس (عنوان + إغلاق) ثابت، ومحتوى يتصفح
       --------------------------------------------------------------- */
    function isPureClose(btn) {
        var oc = (btn.getAttribute('onclick') || '').replace(/\s+/g, '');
        if (!oc) return false;
        if (/^window\.closeModals\(\);?(document\.getElementById\('partner-tx-pin'\)\.value='';?)?$/.test(oc)) return true;
        if (/^window\.closeConfirmModal\(\);?$/.test(oc)) return true;
        if (/^document\.getElementById\('[^']+'\)\.style\.display='none';?$/.test(oc)) return true;
        return false;
    }

    function makeCloseBtn(ov, float) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'noir-modal-close' + (float ? ' noir-modal-close-float' : '');
        b.setAttribute('aria-label', 'إغلاق');
        b.title = 'إغلاق';
        b.innerHTML = '<i class="fa-solid fa-xmark"></i>';
        b.addEventListener('click', function () {
            if (ov.id === 'modal-custom-confirm') {
                if (window.closeConfirmModal) window.closeConfirmModal(); else ov.style.display = 'none';
            } else if (ov.id === 'modal-partner-tx') {
                if (window.closeModals) window.closeModals(); else ov.style.display = 'none';
                var p = document.getElementById('partner-tx-pin'); if (p) p.value = '';
            } else {
                ov.style.display = 'none';
            }
        });
        return b;
    }

    // شاشة القفل تملك حركتها الخاصة (royal-login.js): لا إطار ولا إعادة إظهار
    function isSharedLock(ov) { return ov.id === 'modal-admin-login'; }

    function frameModal(ov) {
        if (isSharedLock(ov)) return;
        if (ov.dataset.noirFramed) return;
        var content = ov.querySelector(':scope > .modal-content');
        if (!content) return; // update-modal: بلا modal-content، يبقى كما هو (الموشن يشمله)
        var title = content.querySelector(':scope > .modal-title');
        if (!title) {
            // نافذة الخزنة: عنوانها داخل شاشة فرعية، زر إغلاق عائم ثابت أعلى الزاوية
            ov.dataset.noirFramed = 'float';
            content.appendChild(makeCloseBtn(ov, true));
            return;
        }
        ov.dataset.noirFramed = '1';
        content.classList.add('noir-framed');

        var head = document.createElement('div');
        head.className = 'noir-modal-head';
        content.insertBefore(head, title);
        // انقل ما قبل العنوان (أيقونة التحذير مثلاً) إلى الرأس حفاظاً على ترتيب الذهبي
        var pre = [], n = content.firstChild;
        while (n && n !== head) { pre.push(n); n = n.nextSibling; }
        pre.forEach(function (node) { head.appendChild(node); });
        head.appendChild(title);
        head.appendChild(makeCloseBtn(ov, false));

        var body = document.createElement('div');
        body.className = 'noir-modal-body';
        head.after(body);
        while (body.nextSibling) body.appendChild(body.nextSibling);

        // صف الإغلاق السفلي الذي صار يغني عنه زر الرأس: يُخفى في الزجاجي فقط
        body.querySelectorAll('.modal-actions').forEach(function (row) {
            var btns = Array.prototype.slice.call(row.querySelectorAll('button'));
            if (btns.length && btns.every(isPureClose)) row.classList.add('noir-close-only');
        });
    }

    function buildFrames() { document.querySelectorAll('.modal-overlay').forEach(frameModal); }

    /* ---------------------------------------------------------------
       2) موشن النوافذ: دخول تركيبي + انسحاب تدريجي + إعادة التمرير للأعلى
       --------------------------------------------------------------- */
    var modalState = new WeakMap();
    function stateOf(ov) {
        var s = modalState.get(ov);
        if (!s) { s = { visible: false, closing: false, gen: 0, anims: [] }; modalState.set(ov, s); }
        return s;
    }
    function panelOf(ov) { return ov.querySelector(':scope > .modal-content') || ov.firstElementChild; }
    function bodyChildren(panel) {
        if (!panel) return [];
        var body = panel.querySelector(':scope > .noir-modal-body');
        if (!body) return [];
        return Array.prototype.slice.call(body.children).filter(function (k) {
            return !(k.classList && k.classList.contains('noir-close-only'));
        });
    }
    function resetScroll(ov) {
        ov.scrollTop = 0;
        var nodes = ov.querySelectorAll('*');
        for (var i = 0; i < nodes.length; i++) {
            if (nodes[i].scrollTop) nodes[i].scrollTop = 0;
            if (nodes[i].scrollLeft) nodes[i].scrollLeft = 0;
        }
    }
    function cancelAnims(s) {
        s.anims.forEach(function (a) { try { a.cancel(); } catch (e) {} });
        s.anims = [];
    }

    function enterModal(ov) {
        var s = stateOf(ov);
        s.visible = true;
        if (isSharedLock(ov)) return;
        resetScroll(ov);
        if (reduced() || !noir()) return;
        cancelAnims(s);
        var panel = panelOf(ov);
        var a0 = anim(ov, [{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out', fill: 'backwards' });
        if (a0) s.anims.push(a0);
        if (panel) {
            var a1 = anim(panel,
                [{ opacity: 0, transform: 'translateY(18px) scale(.965)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }],
                { duration: 300, delay: 40, easing: EASE, fill: 'backwards' });
            if (a1) s.anims.push(a1);
            var kids = bodyChildren(panel), n = Math.min(kids.length, 14);
            for (var i = 0; i < n; i++) {
                var ak = anim(kids[i],
                    [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'translateY(0)' }],
                    { duration: 300, delay: 170 + i * 38, easing: EASE, fill: 'backwards' });
                if (ak) s.anims.push(ak);
            }
        }
    }

    function finishExit(ov, s, gen) {
        if (s.gen !== gen) return; // أُعيد فتحها أثناء الانسحاب
        cancelAnims(s);
        s.visible = false;
        s.closing = false;
        ov.style.display = 'none';
    }

    function startExit(ov) {
        var s = stateOf(ov);
        if (s.closing) return;
        if (isSharedLock(ov)) { s.visible = false; return; }
        s.closing = true;
        var gen = ++s.gen;
        cancelAnims(s);
        if (reduced() || !noir()) { finishExit(ov, s, gen); return; }
        // أعِد الإظهار فوراً (قبل الرسم) كي تُرى حركة الانسحاب، ثم أخفِ بعد انتهائها
        s.selfReShow = true;
        ov.style.display = 'flex';
        var panel = panelOf(ov);
        var kids = bodyChildren(panel), n = Math.min(kids.length, 8);
        for (var i = 0; i < n; i++) {
            var ak = anim(kids[n - 1 - i],
                [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(8px)' }],
                { duration: 160, delay: i * 12, easing: 'ease-in', fill: 'forwards' });
            if (ak) s.anims.push(ak);
        }
        if (panel) {
            var a1 = anim(panel,
                [{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(14px) scale(.97)' }],
                { duration: 200, delay: 40, easing: 'ease-in', fill: 'forwards' });
            if (a1) s.anims.push(a1);
        }
        var a0 = anim(ov, [{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-in', fill: 'forwards' });
        if (a0) s.anims.push(a0);
        var done = s.anims.map(function (a) { return a.finished ? a.finished.catch(function () {}) : Promise.resolve(); });
        Promise.all(done).then(function () { finishExit(ov, s, gen); });
    }

    var modalObserver = new MutationObserver(function (muts) {
        muts.forEach(function (m) {
            var ov = m.target;
            if (!ov.classList || !ov.classList.contains('modal-overlay')) return;
            var s = stateOf(ov);
            if (s.selfReShow) { s.selfReShow = false; return; }
            var d = ov.style.display;
            var shown = (d !== 'none' && d !== '');
            if (shown && !s.visible) enterModal(ov);
            else if (shown && s.closing) { s.gen++; cancelAnims(s); s.closing = false; enterModal(ov); }
            else if (!shown && s.visible && !s.closing) startExit(ov);
        });
    });

    function observeModals() {
        document.querySelectorAll('.modal-overlay').forEach(function (ov) {
            modalObserver.observe(ov, { attributes: true, attributeFilter: ['style'] });
            var d = ov.style.display;
            if (d !== 'none' && d !== '') stateOf(ov).visible = true;
        });
    }

    /* ---------------------------------------------------------------
       3) بناء الكاشير التدريجي عند أول فتح (~2 ثانية، مرة واحدة)
       --------------------------------------------------------------- */
    var posBuilt = false, gridObs = null;
    function runPosBuild(pos) {
        function rise(el, delay, dur, dy, sc) {
            if (!el) return;
            anim(el,
                [{ opacity: 0, transform: 'translateY(' + (dy || 0) + 'px) scale(' + (sc || 1) + ')' },
                 { opacity: 1, transform: 'translateY(0) scale(1)' }],
                { duration: dur || 400, delay: delay || 0, easing: EASE, fill: 'backwards' });
        }
        rise(pos.querySelector('.top-bar'), 0, 380, -8, 1);
        rise(pos.querySelector('.cart-section'), 60, 300, 0, 1);
        rise(pos.querySelector('.items-section-container'), 60, 300, 0, 1);
        rise(pos.querySelector('.cart-table thead tr'), 180, 340, 8, 1);
        rise(pos.querySelector('.items-header'), 160, 340, 8, 1);
        Array.prototype.forEach.call(pos.querySelectorAll('#packages-container .package-card'), function (c, i) {
            rise(c, 240 + i * 70, 400, 12, .94);
        });
        var footer = pos.querySelector('.cart-footer');
        if (footer) Array.prototype.slice.call(footer.children).forEach(function (c, i) { rise(c, 430 + i * 80, 380, 10, 1); });
        var grid = document.getElementById('items-grid');
        if (grid) {
            var cells = Array.prototype.slice.call(grid.children), n = cells.length;
            var step = n ? Math.min(65, Math.max(25, Math.round(1350 / n))) : 40;
            cells.forEach(function (c, i) { rise(c, 480 + i * step, 420, 12, .92); });
        }
        Array.prototype.forEach.call(pos.querySelectorAll('#cart-items tr'), function (r, i) { if (i < 6) rise(r, 320 + i * 60, 340, 8, 1); });
    }

    function tryBuildPos() {
        if (posBuilt || !noir() || reduced()) return;
        var pos = document.getElementById('pos-screen');
        if (!pos || !pos.classList.contains('active-screen')) return;
        var loading = document.getElementById('loading-screen');
        if (loading && getComputedStyle(loading).display !== 'none') return;
        var grid = document.getElementById('items-grid');
        if (!grid || grid.children.length === 0) {
            if (grid && !gridObs) {
                gridObs = new MutationObserver(function () { if (grid.children.length > 0) tryBuildPos(); });
                gridObs.observe(grid, { childList: true });
            }
            return;
        }
        posBuilt = true;
        if (gridObs) { gridObs.disconnect(); gridObs = null; }
        runPosBuild(pos);
    }

    function observePosBuild() {
        var pos = document.getElementById('pos-screen');
        var loading = document.getElementById('loading-screen');
        if (pos) new MutationObserver(tryBuildPos).observe(pos, { attributes: true, attributeFilter: ['class'] });
        if (loading) new MutationObserver(tryBuildPos).observe(loading, { attributes: true, attributeFilter: ['style', 'class'] });
        new MutationObserver(tryBuildPos).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
        tryBuildPos();
    }

    function init() {
        buildFrames();
        observeModals();
        observePosBuild();
    }
    if (document.body) init();
    else document.addEventListener('DOMContentLoaded', init);
})();