const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const args = process.argv.slice(2);
const rootArg = args.find(arg => arg.startsWith('--root='));
const root = rootArg ? path.resolve(rootArg.slice(7)) : path.resolve(__dirname, '..');
const check = args.includes('--check');
const textFiles = ['index.html', 'app.js', 'royal-login.js', 'royal-login.css', 'glass-motion.js', 'theme-switch.js', 'royal-runtime.js', 'style.css', 'glass-noir.css'];
const vendorFiles = [
    'vendor/firebase/firebase-app.js',
    'vendor/firebase/firebase-database.js',
    'vendor/firebase/firebase-auth.js',
    'vendor/Sortable.min.js',
    'vendor/fontawesome/css/all.min.css',
    'vendor/fonts/cairo.css',
    'vendor/fonts/inter.css'
];

function read(name) {
    return fs.readFileSync(path.join(root, name));
}

function size(name) {
    try {
        return fs.statSync(path.join(root, name)).size;
    } catch {
        return null;
    }
}

function count(source, regex) {
    return (source.match(regex) || []).length;
}

const files = {};
let textBytes = 0;
let gzipBytes = 0;
let brotliBytes = 0;
for (const name of textFiles) {
    const buffer = read(name);
    const gzip = zlib.gzipSync(buffer).length;
    const brotli = zlib.brotliCompressSync(buffer).length;
    files[name] = { bytes: buffer.length, gzip, brotli };
    textBytes += buffer.length;
    gzipBytes += gzip;
    brotliBytes += brotli;
}
const vendorBytes = vendorFiles.reduce((total, name) => total + size(name), 0);

const app = read('app.js').toString('utf8');
const html = read('index.html').toString('utf8');
const png = read('bg.png');
const report = {
    root,
    textBytes,
    textKiB: Number((textBytes / 1024).toFixed(1)),
    gzipKiB: Number((gzipBytes / 1024).toFixed(1)),
    brotliKiB: Number((brotliBytes / 1024).toFixed(1)),
    background: {
        pngBytes: png.length,
        pngWidth: png.readUInt32BE(16),
        pngHeight: png.readUInt32BE(20),
        webpBytes: size('bg.webp'),
        webpReductionPercent: size('bg.webp') ? Number(((1 - size('bg.webp') / png.length) * 100).toFixed(1)) : null
    },
    startup: {
        eagerFabricScripts: count(html, /<script[^>]+fabric\.min\.js/gi),
        designerFontsInInitialHtml: count(html, /family=Tajawal/gi),
        externalScripts: count(html, /<script[^>]+src=["']https?:/gi),
        externalStylesheets: count(html, /<link[^>]+href=["']https?:/gi),
        localVendorBytes: vendorBytes,
        localVendorKiB: Number((vendorBytes / 1024).toFixed(1))
    },
    rendering: {
        repeatedInnerHTMLAppends: count(app, /innerHTML\s*\+=/g)
    },
    files
};

console.log(JSON.stringify(report, null, 2));

if (check) {
    const failures = [];
    if (!report.background.webpBytes) failures.push('bg.webp missing');
    else if (report.background.webpBytes > 600000) failures.push('bg.webp exceeds 600 KB budget');
    if (report.textBytes > 700 * 1024) failures.push('text payload exceeds 700 KiB budget');
    if (report.startup.eagerFabricScripts !== 0) failures.push('Fabric still loads eagerly');
    if (report.startup.designerFontsInInitialHtml !== 0) failures.push('designer fonts still load in initial HTML');
    if (report.startup.externalScripts !== 0) failures.push('external scripts still block offline boot');
    if (report.startup.externalStylesheets !== 0) failures.push('external stylesheets still block offline boot');
    if (vendorBytes > 800000) failures.push('local vendor runtime exceeds 800 KB budget');
    if (report.rendering.repeatedInnerHTMLAppends > 16) failures.push('repeated innerHTML append budget exceeded');
    if (failures.length) {
        console.error('\nPerformance budget failed:\n- ' + failures.join('\n- '));
        process.exitCode = 1;
    }
}
