(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    root.RoyalRuntime = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const scriptPromises = new Map();
    const stylePromises = new Map();
    const FABRIC_URL = 'vendor/fabric.min.js';
    const DESIGNER_FONTS_URL = 'vendor/fonts/studio-fonts.css';

    function debounce(fn, wait = 150) {
        let timer = 0;
        const debounced = function (...args) {
            clearTimeout(timer);
            timer = setTimeout(() => fn.apply(this, args), wait);
        };
        debounced.cancel = function () {
            clearTimeout(timer);
            timer = 0;
        };
        return debounced;
    }

    function renderRows(tbody, rows) {
        if (tbody) tbody.innerHTML = rows.join('');
    }

    function loadScript(src) {
        if (scriptPromises.has(src)) return scriptPromises.get(src);
        const promise = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = src;
            script.async = true;
            script.onload = () => resolve();
            script.onerror = () => {
                script.remove();
                scriptPromises.delete(src);
                reject(new Error('تعذّر تحميل المورد: ' + src));
            };
            document.head.appendChild(script);
        });
        scriptPromises.set(src, promise);
        return promise;
    }

    function loadStylesheet(href) {
        if (stylePromises.has(href)) return stylePromises.get(href);
        const promise = new Promise((resolve, reject) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = href;
            link.onload = () => resolve();
            link.onerror = () => {
                link.remove();
                stylePromises.delete(href);
                reject(new Error('تعذّر تحميل المورد: ' + href));
            };
            document.head.appendChild(link);
        });
        stylePromises.set(href, promise);
        return promise;
    }

    function loadFabric() {
        if (typeof window !== 'undefined' && window.fabric) return Promise.resolve(window.fabric);
        return loadScript(FABRIC_URL).then(() => {
            if (typeof window === 'undefined' || !window.fabric) throw new Error('Fabric runtime unavailable');
            return window.fabric;
        });
    }

    function loadDesignerFonts() {
        return loadStylesheet(DESIGNER_FONTS_URL);
    }

    return { debounce, renderRows, loadScript, loadStylesheet, loadFabric, loadDesignerFonts };
});
