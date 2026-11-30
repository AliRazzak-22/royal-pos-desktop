(function () {
    'use strict';

    const root = document.documentElement;
    const REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const ADMIN_ID = 'admin-screen';
    const qsa = (sel, ctx) => Array.prototype.slice.call((ctx || document).querySelectorAll(sel));
    const esc = (v) => (window.escapeHTML ? window.escapeHTML(String(v == null ? '' : v)) : String(v == null ? '' : v));
    function escHTML(v) {
        if (window.escapeHTML) return window.escapeHTML(String(v == null ? '' : v));
        return String(v == null ? '' : v).replace(/[&<>"]/g,
            (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    }

    /* ================== شاشة الدخول والقفل ==================
       نسخة خفيفة: البطاقة الواحدة هي المسرح. لا نسخة مُستنسخة، ولا لوحة رسم،
       ولا حلقاتrequestAnimationFrame، ولاObserver دائم يراقب النظام — كل الحركة
       انتقالات CSS قصيرة على opacity وtransform، تنتهي وتنام. */
    const LOGIN_ID = 'modal-admin-login';
    const OTP_LEN = 4;
    const TIP_TAG = 'مقترح';
    const TIP_TEXT = 'مواليد';
    const TIP_MS = 5200;
    const OK_HOLD = 380;
    const OUT_FADE = 150;

    /* ==================== حرّاس الرمز ====================
       ثلاث محاولات بلا انتظار، وكل واحدة بعدها تركب سلّماً يطول: 20 ثانية،
       ثم دقيقة، ثم ثلاث، ثم خمس وتقف. لا قفل أبدي يُضيّع صاحبه، ولا باب
       مفتوح للتخمين: خمس ثوانٍ لكل محاولة = 288 محاولة في اليوم، وأرقامها
       العشرة الآلاف تعني أسبوعين من النقر المتواصل بلا طائل.
       العدّاد في الصفحة ونسخته في localStorage: إعادة التحميل لا تمسحه. */
    const GUARD_FREE = 3;
    const GUARD_WAIT = [20, 60, 180, 300];
    const GUARD_FORGET = 15 * 60 * 1000;
    const GUARD_KEY = 'royal.lk.guard.v1';
    const guard = { n: 0, until: 0 };

    function guardLoad() {
        guard.n = 0;
        guard.until = 0;
        try {
            const j = JSON.parse(localStorage.getItem(GUARD_KEY) || '{}') || {};
            const now = Date.now();
            if (typeof j.n === 'number' && now - (j.at || 0) < GUARD_FORGET) guard.n = Math.max(0, Math.floor(j.n));
            if (typeof j.until === 'number' && j.until > now) guard.until = j.until;
        } catch (e) {}
    }
    function guardSave() {
        try { localStorage.setItem(GUARD_KEY, JSON.stringify({ n: guard.n, until: guard.until, at: Date.now() })); } catch (e) {}
    }
    function guardLeft() {
        return guard.until > Date.now() ? Math.ceil((guard.until - Date.now()) / 1000) : 0;
    }
    /* اللمبة تُفتح حيث يُفتح الأمل وحده: بعد أن دخل صاحب الجهاز في المتاهة */
    function guardTipOpen() {
        return guard.n > GUARD_FREE;
    }
    function guardFail() {
        guard.n += 1;
        const step = guard.n - GUARD_FREE;
        const sec = step > 0 ? GUARD_WAIT[Math.min(step, GUARD_WAIT.length) - 1] : 0;
        guard.until = sec ? Date.now() + sec * 1000 : 0;
        guardSave();
        return sec;
    }
    function guardPass() {
        guard.n = 0;
        guard.until = 0;
        guardSave();
    }

    function lkRefs() {
        const modal = document.getElementById(LOGIN_ID);
        const shell = modal && modal.querySelector('.m-lk-shell');
        if (!shell) return null;
        return {
            modal: modal,
            shell: shell,
            card: shell.querySelector('.m-lk-card'),
            pad: shell.querySelector('.m-pad'),
            bulb: shell.querySelector('[data-k="hint"]'),
            btn: shell.querySelector('.modal-actions .btn-confirm'),
            err: shell.querySelector('.m-lk-err'),
            tip: shell.querySelector('.m-lk-tip')
        };
    }
    function syncBulb() {
        const r = lkRefs();
        if (!r || !r.bulb) return;
        const open = guardTipOpen();
        const was = r.bulb.classList.contains('lit');
        r.bulb.classList.toggle('lit', open);
        if (!open && r.tip) {
            r.tip.classList.remove('on');
            if (r.card) r.card.classList.remove('tip-live');
        }
        /* الاشتعال مرة واحدة عند انتقال الحالة لا في كل استدعاء: وإلا ومضت
           اللمبة مع كل نقرة وهو مطفأ أصلاً */
        if (open && !was) bulbIgnite(r.bulb);
    }
    /* اللمبة تُشعل من داخلها: وهجة تتّسع وتخبو داخل حدّ الزر. الطبقة تُبنى مرة
       واحدة وتُمحى بعد الحركة، والمقدار كله transform وopacity. */
    function bulbIgnite(btn) {
        if (REDUCED || !btn.animate) return;
        const f = document.createElement('i');
        f.className = 'm-bulb-flare';
        f.setAttribute('aria-hidden', 'true');
        btn.appendChild(f);
        const a = f.animate([
            { opacity: 0, transform: 'scale(.5)' },
            { opacity: .95, transform: 'scale(1.04)', offset: .26 },
            { opacity: 0, transform: 'scale(1.9)' }
        ], { duration: 700, easing: 'cubic-bezier(.2,.8,.3,1)' });
        a.onfinish = () => f.remove();
        a.oncancel = () => f.remove();
    }
    function fmtWait(sec) {
        return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
    }
    let coolTick = 0;
    let coolBar = null;
    let coolAnim = null;
    let coolQuiet = 0;
    function coolPaint(r, sec) {
        if (!r || !r.err) return;
        if (Date.now() < coolQuiet) return;
        r.err.textContent = 'انتظر ' + fmtWait(sec) + ' للمحاولة التالية';
        r.err.classList.add('on', 'cool');
        r.err.classList.remove('bad');
    }
    function coolStop(keepErr) {
        if (coolTick) { clearInterval(coolTick); coolTick = 0; }
        if (coolAnim) { try { coolAnim.cancel(); } catch (e) {} coolAnim = null; }
        if (coolBar) { coolBar.remove(); coolBar = null; }
        coolQuiet = 0;
        const r = lkRefs();
        if (!r) return;
        if (r.pad) r.pad.classList.remove('cooling');
        if (r.btn) { r.btn.classList.remove('cool'); r.btn.disabled = false; }
        if (r.err && !keepErr && r.err.classList.contains('cool')) {
            r.err.classList.remove('on', 'cool');
            r.err.textContent = '';
        }
    }
    function coolStart(sec, quietMs) {
        const r = lkRefs();
        if (!r || !r.btn) return;
        coolStop(true);
        r.pad && r.pad.classList.add('cooling');
        r.btn.classList.remove('armed');
        r.btn.classList.add('cool');
        r.btn.disabled = true;
        coolBar = document.createElement('i');
        coolBar.className = 'm-lk-cool-bar';
        r.btn.appendChild(coolBar);
        if (REDUCED || !coolBar.animate) {
            coolBar.style.transform = 'scaleX(0)';
        } else {
            coolAnim = coolBar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }],
                { duration: sec * 1000, easing: 'linear', fill: 'forwards' });
        }
        coolQuiet = Date.now() + (quietMs || 0);
        coolPaint(r, sec);
        announce('انتظر ' + fmtWait(sec) + ' قبل المحاولة التالية');
        coolTick = setInterval(() => {
            const left = guardLeft();
            if (left <= 0) {
                coolStop();
                announce('تفضّل، يمكنك المحاولة الآن');
                return;
            }
            coolPaint(lkRefs(), left);
        }, 1000);
    }

    const LK_SVG = {
        lock: '<svg class="m-lock" viewBox="0 0 20 20" aria-hidden="true"><path d="M5.4 9.2V6.8a4.6 4.6 0 0 1 9.2 0v2.4"/><path d="M3.6 9.2h12.8a1.4 1.4 0 0 1 1.4 1.4v6a1.6 1.6 0 0 1-1.6 1.6H3.8a1.6 1.6 0 0 1-1.6-1.6v-6a1.4 1.4 0 0 1 1.4-1.4z"/><circle cx="10" cy="13.6" r="1.2"/></svg>',
        arc: '<svg class="m-arc" viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="9.4" stroke-dasharray="15 100"/></svg>',
        tick: '<svg class="m-tick" viewBox="0 0 26 26" aria-hidden="true"><path d="M6.4 13.6 11 18.2 19.8 8.2"/></svg>'
    };

    function cellsIn(ctx) { return qsa('.m-otp b', ctx || document); }

    function setShellState(shell, state) {
        if (!shell) return;
        if (state) shell.dataset.state = state; else shell.removeAttribute('data-state');
    }

    let popFlip = 0;
    /* الرقم يهبط في موضعه: حركة CSS واحدة تُعاد بتشغيل اسمين يتبادلانهما،
       فلا قراءة تخطيط ولا إنشاء طبقات في كل نقرة */
    function popCell(cell) {
        popFlip ^= 1;
        cell.classList.toggle('pa', popFlip === 0);
        cell.classList.toggle('pb', popFlip === 1);
    }

    function paintOtp(input, host) {
        const scope = host || document.getElementById(LOGIN_ID);
        if (!scope || !input) return;
        const v = input.value || '';
        cellsIn(scope).forEach((c, i) => {
            const raw = v[i] || '';
            const u = c.firstElementChild || c;
            const seen = c.dataset.d || '';
            if (u.textContent !== raw) u.textContent = raw;
            if (raw !== seen) {
                c.dataset.d = raw;
                if (raw) popCell(c);
            }
            c.classList.toggle('filled', !!raw);
            c.classList.toggle('cur', i === Math.min(v.length, OTP_LEN - 1));
        });
        const go = scope.querySelector('.modal-actions .btn-confirm');
        if (go) go.classList.toggle('armed', v.length === OTP_LEN);
        const g = scope.querySelector('.m-otp-glide');
        if (g) {
            const at = Math.min(v.length, OTP_LEN - 1);
            if (g.dataset.i !== String(at)) {
                g.dataset.i = String(at);
                g.style.setProperty('--lk-i', String(at));
            }
            g.classList.toggle('off', !(document.activeElement === input && v.length < OTP_LEN));
        }
    }

    function announce(msg) {
        const live = document.querySelector('#' + LOGIN_ID + ' .m-lk-live');
        if (live) live.textContent = msg;
    }
    function haptic(pattern) {
        if (navigator.vibrate) { try { navigator.vibrate(pattern); } catch (e) {} }
    }

    let enterTimer = 0;
    /* الإقلاع طبقتان فقط: الغلاف يرتفع، والصفوف تتبعه بتأخير ثابت في CSS.
       إعادة التشغيل تتم بإخراج الصنف ثم إرجاعه في المهمة نفسها. */
    function playEntrance(shell) {
        if (REDUCED) return;
        shell.classList.remove('entering');
        void shell.offsetWidth;
        shell.classList.add('entering');
        clearTimeout(enterTimer);
        enterTimer = setTimeout(() => shell.classList.remove('entering'), 760);
    }

    let busy = false;
    window.royalLoginPresent = true;
    window.royalLoginBusy = () => busy;
    /* الطبقات الأخرى (لوحة الأدمن، قفل الخمول) تسأل قبل أن تتحرك خلف الشاشة */
    window.royalLoginOpen = () => {
        const m = document.getElementById(LOGIN_ID);
        return !!m && /display:\s*(flex|block)/.test(m.getAttribute('style') || '');
    };

    function openAdmin() {
        const r = lkRefs();
        if (r && r.modal) r.modal.classList.add('m-lk-out');
        setTimeout(() => {
            if (typeof window.openAdminScreen === 'function') window.openAdminScreen();
            else window.dispatchEvent(new CustomEvent('royal-login-verified'));
            if (r) {
                setShellState(r.shell, '');
                const input = document.getElementById('admin-password');
                if (input) { input.value = ''; paintOtp(input, r.shell); }
            }
        }, REDUCED ? 0 : OUT_FADE);
    }

    function succeed(input, shell) {
        guardPass();
        coolStop();
        syncBulb();
        setShellState(shell, 'ok');
        haptic([12, 26, 12]);
        announce('تم التحقق بنجاح');
        setTimeout(openAdmin, REDUCED ? 70 : OK_HOLD);
    }

    function fail(input, shell, msg, kind) {
        setShellState(shell, 'bad');
        haptic([26, 36, 26]);
        announce(msg);
        const err = shell.querySelector('.m-lk-err');
        if (err) { err.textContent = msg; err.classList.add('on', 'bad'); err.classList.remove('cool'); }
        setTimeout(() => {
            setShellState(shell, '');
            input.value = '';
            paintOtp(input, shell);
            if (kind === 'bad') {
                const sec = guardFail();
                syncBulb();
                if (sec) coolStart(sec, 1400);
            }
            try { input.focus({ preventScroll: true }); } catch (e) {}
        }, REDUCED ? 90 : 460);
    }

    async function lockSubmit(input, shell) {
        if (busy) return;
        const v = input.value || '';
        if (v.length < OTP_LEN) return;
        busy = true;
        input.blur();
        haptic(8);
        announce('جارٍ التحقق…');
        setShellState(shell, 'wait');
        let result = null;
        try {
            if (typeof window.checkAdminPassword === 'function') result = await window.checkAdminPassword();
        } catch (e) {
            result = null;
        }
        busy = false;
        /* النظام أغلق النافذة أثناء التحقق (خروج أو فتح بلوحة أخرى): لا ستار
           يُنزل فوق فراغ ولا عدّاد يُحاسب على محاولة لم تُر */
        const still = document.getElementById(LOGIN_ID);
        if (!still || !/display:\s*(flex|block)/.test(still.getAttribute('style') || '')) return;
        if (result === true) succeed(input, shell);
        else fail(input, shell, result === null ? 'تعذّر التحقق: لا يوجد اتصال بالخدمة' : 'رمز الدخول خاطئ', result === null ? 'net' : 'bad');
    }

    function buildLockScreen() {
        const modal = document.getElementById(LOGIN_ID);
        if (!modal || modal.dataset.mLock === '1') return;
        const input = document.getElementById('admin-password');
        const content = modal.querySelector('.modal-content');
        const oldTitle = content.querySelector('.modal-title');
        const group = content.querySelector('.input-group');
        const actions = content.querySelector('.modal-actions');
        if (!input || !content || !group) return;
        modal.dataset.mLock = '1';
        modal.dataset.sharedLogin = '1';
        modal.classList.add('m-lock-screen');

        const shell = document.createElement('div');
        shell.className = 'm-lk-shell';
        const card = document.createElement('div');
        card.className = 'm-lk-card';
        card.innerHTML =
            '<div class="m-lk-chip">' + LK_SVG.lock + LK_SVG.arc + LK_SVG.tick + '</div>' +
            '<p class="m-lk-err" role="alert"></p>' +
            '<p class="m-lk-hint"></p>' +
            '<p class="m-lk-live" aria-live="polite" role="status"></p>';
        shell.appendChild(card);
        content.appendChild(shell);

        const anchor = card.querySelector('.m-lk-err');
        if (oldTitle) {
            const crown = oldTitle.querySelector('i');
            const words = (oldTitle.textContent || '').trim().split(/\s+/).filter(Boolean);
            /* آخر كلمتين — «إدارة رويال» — في غلاف واحد: التدرّج يمرّ بينهما
               شريطاً واحداً، لا منصلاً على كل كلمة على حدة */
            const cut = Math.max(0, words.length - 2);
            const parts = words.slice(0, cut).map((w) => '<span class="m-lk-word">' + esc(w) + '</span>');
            if (words.length > cut) parts.push('<span class="m-lk-word m-lk-key">' + words.slice(cut).map(esc).join(' ') + '</span>');
            oldTitle.innerHTML = parts.join(' ');
            card.insertBefore(oldTitle, anchor);
            const hint = card.querySelector('.m-lk-hint');
            if (crown && hint) hint.appendChild(crown);
            if (hint) hint.insertAdjacentHTML('beforeend', '<span>مكوى رويال — دخول الإدارة</span>');
        }
        /* تحيّة بحسب الساعة ويوم عربي كامل: لمسة شخصية بلا أي طلب بيانات */
        const hello = document.createElement('p');
        hello.className = 'm-lk-hello';
        (function fillHello() {
            const now = new Date();
            const h = now.getHours();
            const greet = h < 5 ? 'سهرة مباركة' : (h < 12 ? 'صباح الخير' : (h < 17 ? 'طاب يومك' : (h < 21 ? 'مساء الخير' : 'ليلة هادئة')));
            let day = '';
            try {
                day = new Intl.DateTimeFormat('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
            } catch (e) {
                const months = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];
                day = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'][now.getDay()] + ' ' + now.getDate() + ' ' + months[now.getMonth()];
            }
            hello.innerHTML = '<span>' + escHTML(greet) + '</span><i></i><span>' + escHTML(day) + '</span>';
        })();
        if (oldTitle) card.insertBefore(hello, oldTitle); else card.insertBefore(hello, anchor);

        const sub = document.createElement('p');
        sub.className = 'm-lk-sub';
        sub.textContent = 'أدخل الرمز المكوّن من أربعة أرقام للمتابعة.\nيتحقّق تلقائياً بمجرد اكتماله.';
        sub.style.whiteSpace = 'pre-line';
        card.insertBefore(sub, anchor);
        card.insertBefore(group, anchor);

        const boxes = document.createElement('div');
        boxes.className = 'm-otp';
        let cells = '';
        for (let i = 0; i < OTP_LEN; i++) cells += '<b><u></u></b>';
        boxes.innerHTML = cells + '<span class="m-otp-glide"><i class="m-otp-caret"></i></span>';
        group.insertBefore(boxes, input);
        input.classList.add('m-otp-input');
        input.setAttribute('inputmode', 'none');
        input.setAttribute('autocomplete', 'off');
        input.setAttribute('maxlength', String(OTP_LEN));
        input.setAttribute('aria-label', 'رمز دخول الإدارة');
        input.removeAttribute('placeholder');
        input.removeAttribute('onkeyup');
        input.readOnly = false;
        input.setAttribute('pattern', '[0-9]*');
        boxes.setAttribute('aria-hidden', 'true');

        /* نسخة الجوال لا تعرف إلغاءً ولا «نسيت الرمز»: بقى زر واحد في الوسط */
        const cancel = actions && actions.querySelector('.btn-cancel');
        if (cancel) cancel.remove();
        const enter = actions && actions.querySelector('.btn-confirm');
        if (enter) {
            enter.removeAttribute('onclick');
            enter.innerHTML = '<span>' + esc((enter.textContent || '').trim()) + '</span>';
        }
        if (actions) card.insertBefore(actions, card.querySelector('.m-lk-hint'));

        let lastLen = 0;
        const onType = () => {
            const d = (input.value || '').replace(/\D/g, '').slice(0, OTP_LEN);
            if (d !== input.value) input.value = d;
            if (d.length < lastLen) haptic(6);
            lastLen = d.length;
            const err = card.querySelector('.m-lk-err');
            if (err && !err.classList.contains('cool')) err.classList.remove('on', 'bad');
            paintOtp(input, shell);
            if (d.length === OTP_LEN) lockSubmit(input, shell);
        };
        input.addEventListener('input', onType);
        input.addEventListener('paste', () => setTimeout(onType, 0));
        input.addEventListener('keyup', (e) => { if (e.key === 'Enter') trySubmit(); });
        input.addEventListener('focus', () => paintOtp(input, shell));
        input.addEventListener('blur', () => paintOtp(input, shell));
        boxes.addEventListener('pointerdown', (e) => { e.preventDefault(); try { input.focus({ preventScroll: true }); } catch (err) {} });

        const pad = document.createElement('div');
        pad.className = 'm-pad';
        pad.setAttribute('role', 'group');
        pad.setAttribute('aria-label', 'لوحة أرقام الرمز');
        const DEL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6-7z"/><path d="m12.5 9.5 5 5m0-5-5 5"/></svg>';
        const BULB_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2a5.8 5.8 0 0 0-3.5 10.4c.6.5.9 1.2 1 1.9l.1.5h4.8l.1-.5c.1-.7.4-1.4 1-1.9A5.8 5.8 0 0 0 12 3.2z"/><path d="M9.8 19h4.4M10.7 21.4h2.6"/></svg>';
        /* بلا زر مسح: الحذف بالإكس وحده، والصفر في وسط الصف الرابع، وإلى
           جانبه مصباح التلميح — لمبة لا رقم، تُرى ولا تُكتب */
        pad.innerHTML = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'hint', '0', 'del'].map((k) => {
            const isFn = k === 'del';
            const isTip = k === 'hint';
            const label = isTip ? BULB_SVG : (isFn ? DEL_SVG : k);
            const aria = isTip ? 'تلميح الرمز' : (isFn ? 'حذف آخر رقم' : 'الرقم ' + k);
            const cls = isTip ? 'fn bulb' : (isFn ? 'fn' : '');
            return '<button type="button" data-k="' + k + '" class="' + cls + '" aria-label="' + aria + '"><span>' + label + '</span></button>';
        }).join('');
        /* الفقاعة تُبنى فوق مربّعات الرقم، لا فوق اللوحة: الممرّ تحت المربّعات
           صار للعدّاد وحده، فلا يقف تلميحٌ فوق انتظار */
        const tip = document.createElement('span');
        tip.className = 'm-lk-tip';
        tip.setAttribute('aria-hidden', 'true');
        tip.innerHTML = '<span class="m-lk-tip-tag">' + TIP_TAG + '</span><strong>' + TIP_TEXT + '</strong>';
        boxes.appendChild(tip);
        let tipTimer = null;
        function setTip(live) {
            tip.classList.toggle('on', live);
            card.classList.toggle('tip-live', live);
        }
        function hideTip() {
            if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
            if (tip) setTip(false);
        }
        function showTip() {
            if (!tip) return;
            if (tipTimer) clearTimeout(tipTimer);
            setTip(true);
            haptic(8);
            announce(TIP_TAG + ': ' + TIP_TEXT);
            tipTimer = setTimeout(() => { tipTimer = null; setTip(false); }, TIP_MS);
        }
        card.insertBefore(pad, actions || card.querySelector('.m-lk-hint'));

        function padFlash(btn) {
            btn.classList.add('on');
            clearTimeout(btn._offT);
            btn._offT = setTimeout(() => btn.classList.remove('on'), 260);
        }

        function padHit(btn) {
            if (busy) return;
            const k = btn.dataset.k;
            if (k === 'hint') {
                if (!guardTipOpen()) { shakeBulb(btn); return; }
                padFlash(btn);
                showTip();
                return;
            }
            if (guardLeft() > 0) { coolFlash(); return; }
            padFlash(btn);
            const cur = input.value || '';
            let next = cur;
            if (k === 'del') next = cur.slice(0, -1);
            else if (cur.length < OTP_LEN) next = cur + k;
            else return;
            if (next === cur) return;
            if (/^\d$/.test(k)) haptic(10);
            input.value = next;
            onType();
        }

        pad.addEventListener('pointerdown', (e) => {
            const btn = e.target.closest && e.target.closest('button[data-k]');
            if (!btn) return;
            e.preventDefault();
            btn._pd = Date.now();
            padHit(btn);
        });
        pad.addEventListener('click', (e) => {
            const btn = e.target.closest && e.target.closest('button[data-k]');
            if (!btn || Date.now() - (btn._pd || 0) < 800) return;
            padHit(btn);
        });
        ['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => pad.addEventListener(type, (e) => {
            const btn = e.target.closest && e.target.closest('button[data-k]');
            if (!btn) return;
            clearTimeout(btn._offT);
            btn._offT = setTimeout(() => btn.classList.remove('on'), 120);
        }));

        input.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            let k = null;
            if (/^[0-9]$/.test(e.key)) k = e.key;
            else if (/^[\u0660-\u0669]$/.test(e.key)) k = String(e.key.charCodeAt(0) - 0x660);
            else if (e.key === 'Backspace') k = 'del';
            if (!k) return;
            e.preventDefault();
            const btn = pad.querySelector('[data-k="' + k + '"]');
            if (btn) padHit(btn);
        });

        /* اللمبة مطفأة: تنفضّ نفضة خفيفة ولا تُلمس — لا كلمة تُقال مجاناً */
        function shakeBulb(btn) {
            haptic(4);
            announce('التلميح مطفأ');
            if (REDUCED || !btn.animate) return;
            btn.animate([
                { transform: 'translate3d(0,0,0)' },
                { transform: 'translate3d(-3px,0,0)' },
                { transform: 'translate3d(3px,0,0)' },
                { transform: 'translate3d(0,0,0)' }
            ], { duration: 200, easing: 'ease-out' });
        }
        /* من نقر وهو في الانتظار: سطر العدّاد يومض، ولا رقم يُكتب */
        function coolFlash() {
            announce('انتظر ' + fmtWait(guardLeft()) + ' قبل المحاولة التالية');
            const err = card.querySelector('.m-lk-err');
            if (!err || REDUCED || !err.animate) return;
            err.animate([{ opacity: 1 }, { opacity: .3 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' });
        }

        /* استعجل أحدٌ الدخول قبل أربع أرقام: نُنّب الصف ولا نُنزِل ستاراً */
        function nudge() {
            announce('أكمل الأرقام الأربعة أولاً');
            if (REDUCED || !boxes.animate) return;
            boxes.animate([
                { transform: 'translate3d(0,0,0)' },
                { transform: 'translate3d(-6px,0,0)' },
                { transform: 'translate3d(6px,0,0)' },
                { transform: 'translate3d(-3px,0,0)' },
                { transform: 'translate3d(0,0,0)' }
            ], { duration: 260, easing: 'ease-out' });
        }

        const trySubmit = () => {
            if (busy) return;
            if (guardLeft() > 0) { coolFlash(); return; }
            if ((input.value || '').length < OTP_LEN) { nudge(); return; }
            lockSubmit(input, shell);
        };

        if (enter) enter.addEventListener('click', (e) => { e.preventDefault(); trySubmit(); });

        if (window.MutationObserver) {
            let wasOpen = false;
            new MutationObserver(() => {
                const open = /display:\s*(flex|block)/.test(modal.getAttribute('style') || '');
                if (open && !wasOpen) {
                    shell.classList.remove('entering');
                    setShellState(shell, '');
                    /* ذاكرة كل مربع من الجولة السابقة تُصفَّر: وإلا رجع الرقم
                       خاطفاً وهو يتلاشى حين يفتح الشاشة من جديد */
                    cellsIn(shell).forEach((c) => { c.dataset.d = ''; });
                    hideTip();
                    /* العدّاد يسبق الشاشة: إغلاقها وفتحها لا يمحو ما فات */
                    guardLoad();
                    syncBulb();
                    const resting = guardLeft();
                    if (resting > 0) coolStart(resting, 0); else coolStop();
                    paintOtp(input, shell);
                    playEntrance(shell);
                    setTimeout(() => { try { input.focus({ preventScroll: true }); } catch (err) {} }, 80);
                }
                if (!open && wasOpen) {
                    shell.classList.remove('entering');
                    if (!busy) setShellState(shell, '');
                    coolStop();
                }
                wasOpen = open;
            }).observe(modal, { attributes: true, attributeFilter: ['style'] });
        }
        /* رجوع الجهاز من الخلفية: المؤقتات تتعطّل فيها، والوقت نفسه لا يتوقف */
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;
            const left = guardLeft();
            if (left > 0) coolPaint(lkRefs(), left);
            else if (coolTick) coolStop();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || busy) return;
            const open = /display:\s*(flex|block)/.test(modal.getAttribute('style') || '');
            if (open && typeof window.closeModals === 'function') window.closeModals();
        }, true);
        paintOtp(input, shell);
    }

    function boot() {
        root.classList.add('royal-login');
        buildLockScreen();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
})();
