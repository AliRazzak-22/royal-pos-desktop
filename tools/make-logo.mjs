/*
 * make-logo.mjs — أداة صنع لوغو لقطعة ما إلها أيقونة بمكتبة FontAwesome.
 *
 * وضعان:
 *  1) توليد البرومبت:   node tools/make-logo.mjs "شماغ"
 *     → يطبع ويحفظ برومبت جاهز تنسخه لأي نموذج ذكاء اصطناعي للصور،
 *        مضبوط ليطلع أيقونة "صلبة أحادية اللون" مثل المكتبة (مو صورة واقعية ملوّنة).
 *
 *  2) استيراد لوغو:     node tools/make-logo.mjs --import "tools/inbox/shemagh.svg" --key shemagh --ar "شماغ"
 *     → يقرأ ملف الـ SVG، يجرّده من الألوان ليصير لوناً واحداً (currentColor)،
 *        ويضيفه إلى custom-logos.js فيظهر بالمنتقي بنفس حجم وستايل وتأثير المكتبة.
 *
 * بلا أي مكتبات خارجية. يعمل بدون إنترنت.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const LOGOS_FILE = path.join(ROOT, 'custom-logos.js');
const INBOX = path.join(HERE, 'inbox');

// وصف إنجليزي جاهز لأشهر القطع العراقية/النمطية حتى يكون البرومبت دقيقاً.
const GARMENTS = {
    'شماغ': 'a folded Arab keffiyeh / shemagh headscarf worn on the head',
    'يشماغ': 'a folded Arab keffiyeh / shemagh headscarf worn on the head',
    'غترة': 'a white Arab headscarf (ghutra) worn on the head',
    'عقال': 'a black cord ring (agal) worn on top of the head',
    'دشداشة': 'a long traditional Arab robe (dishdasha / thobe)',
    'ثوب': 'a long traditional Arab robe (thobe)',
    'كندورة': 'a long traditional Arab robe (kandura)',
    'عباءة': 'a flowing black abaya cloak',
    'فروة': 'a thick winter fur-lined coat (farwa)',
    'صديري': 'a sleeveless vest / waistcoat',
    'صدرية': 'a sleeveless vest / waistcoat',
    'يلك': 'a sleeveless vest / waistcoat',
    'بيريه': 'a round flat beret hat',
    'قنفة': 'a cap / hat',
    'كوفية': 'a keffiyeh headscarf',
    'سجاد': 'a carpet / rug',
    'زولية': 'a carpet / rug',
    'بطانية': 'a folded blanket',
    'لحاف': 'a folded quilt / duvet',
    'ستارة': 'a hanging curtain',
    'مخدة': 'a pillow / cushion',
    'وسادة': 'a pillow / cushion',
    'فوطة': 'a towel',
    'منشفة': 'a towel',
    'جوارب': 'a pair of socks',
    'شرابات': 'a pair of socks',
    'قفازات': 'a pair of gloves',
    'حقيبة': 'a handbag / suitcase',
    'حذاء': 'a shoe',
    'جزمة': 'a boot',
};

const normName = (s) => String(s || '').replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').trim();

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'logo';

// كلمات إنجليزية شائعة بالوصف نتجاوزها لنطلع بمفتاح نظيف للقطعة.
const STOP_WORDS = new Set(['a', 'an', 'the', 'of', 'on', 'off', 'worn', 'folded', 'hanging', 'pair',
    'single', 'thick', 'thin', 'round', 'flat', 'flowing', 'sleeveless', 'long', 'short', 'traditional',
    'white', 'black', 'winter', 'summer', 'fur', 'lined', 'line', 'arab', 'arabic', 'describe', 'this',
    'these', 'garment', 'item', 'one', 'english', 'phrase', 'here', 'with', 'and', 'for', 'top', 'head', 'body']);

// يقترح مفتاحاً إنجليزياً نظيفاً للقطعة: من اسمها إن كان لاتينياً، وإلا من أول كلمة ذات معنى بوصفها.
function keyHint(name, enDesc) {
    const fromName = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (fromName) return fromName;
    const words = String(enDesc || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
    const pick = words.find((w) => w.length >= 4 && !STOP_WORDS.has(w))
        || words.find((w) => !STOP_WORDS.has(w)) || words[0] || '';
    return slug(pick) || 'logo';
}

function ask(q) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise((res) => rl.question(q, (a) => { rl.close(); res(a.trim()); }));
}

function buildPrompt(name, enDesc) {
    const subject = (enDesc && enDesc.length)
        ? enDesc
        : (GARMENTS[normName(name)] || `${name} — describe this garment in one English phrase here`);
    return [
        `A single flat monochrome SOLID icon of ${subject}.`,
        'Style: a Font Awesome solid glyph — pure black silhouette, exactly ONE color, filled solid shape,',
        'no outline, no gradient, no shadow, no text, no logo letters, no background objects.',
        'Plain white background, perfectly centered, simple clean minimal vector shape,',
        'thick readable form, instantly recognizable even at 24 pixels, square composition, high contrast.'
    ].join(' ');
}

function normalizeSvg(src) {
    const vbMatch = src.match(/viewBox\s*=\s*["']([^"']+)["']/i);
    const numbers = (vbMatch ? vbMatch[1] : '0 0 24 24').trim().split(/[\s,]+/).map(Number);
    if (numbers.length !== 4 || !numbers.every(Number.isFinite) || numbers[2] <= 0 || numbers[3] <= 0) {
        throw new Error('viewBox غير صالح');
    }
    const allowed = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polygon', 'polyline']);
    const numeric = new Set(['x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points']);
    const shapes = src.replace(/<(script|style|defs|foreignObject|metadata|title|desc)\b[\s\S]*?<\/\1\s*>/gi, '');
    const tags = [];
    for (const match of shapes.matchAll(/<(\/?)\s*([a-zA-Z][\w:-]*)\b([^<>]*?)>/g)) {
        const [, closing, name, raw] = match;
        if (!allowed.has(name)) continue;
        if (closing) { tags.push('</' + name + '>'); continue; }
        const attrs = [];
        for (const attribute of raw.matchAll(/([\w:-]+)\s*=\s*(["'])(.*?)\2/g)) {
            const key = attribute[1], value = attribute[3];
            const valid = numeric.has(key) ? /^[0-9eE.,+\-\s]+$/.test(value)
                : key === 'd' ? /^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]+$/.test(value)
                : key === 'transform' ? /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([0-9eE.,+\-\s]+\)\s*)+$/.test(value)
                : key === 'fill-rule' ? /^(evenodd|nonzero)$/.test(value) : false;
            if (valid) attrs.push(key + '="' + value + '"');
        }
        tags.push('<' + name + (attrs.length ? ' ' + attrs.join(' ') : '') + (/\/\s*$/.test(raw) ? '/>' : '>'));
    }
    return { vb: numbers.join(' '), inner: tags.join('') };
}

function register(key, ar, vb, inner) {
    let src = fs.readFileSync(LOGOS_FILE, 'utf8');
    if (src.includes(JSON.stringify(key) + ':')) {
        console.log(`\n[!] المفتاح "${key}" موجود مسبقاً في custom-logos.js.`);
        console.log('    اختر مفتاحاً آخر بـ --key، أو احذف الإدخال القديم من الملف ثم أعد الاستيراد.');
        return false;
    }
    const marker = 'var LOGOS = {';
    const idx = src.indexOf(marker);
    if (idx < 0) { console.log('[!] تعذّر إيجاد مكان السجل داخل custom-logos.js'); return false; }
    const entry = `\n    ${JSON.stringify(key)}: { ar: ${JSON.stringify(ar)}, vb: ${JSON.stringify(vb)}, svg: ${JSON.stringify(inner)} },`;
    const at = idx + marker.length;
    src = src.slice(0, at) + entry + src.slice(at);
    fs.writeFileSync(LOGOS_FILE, src, 'utf8');
    return true;
}

function printGuide(name, key) {
    const k = key || slug(name) || 'logo';
    console.log('\n================ الخطوات ================');
    console.log('1) انسخ البرومبت أعلاه والصقه بأي مولّد صور ذكاء اصطناعي تحبه');
    console.log('   (مثلاً: ChatGPT/DALL·E، Bing Image Creator، Ideogram، Midjourney).');
    console.log('2) نزّل الصورة الناتجة (PNG).');
    console.log('3) حوّلها إلى فكتور SVG بأي محوّل مجاني، مثل:');
    console.log('   vectorizer.ai  أو  Inkscape (Path ▸ Trace Bitmap)  أو  convertio.co/ar/png-svg');
    console.log('   المهم: تطلع silhouette بلون واحد (أبيض/أسود) بلا تدرجات.');
    console.log(`4) احفظ ملف الـ SVG بالاسم:  ${k}.svg  داخل المجلد:  ${INBOX}`);
    console.log('5) شغّل الاستيراد (انسخ السطر كما هو):');
    console.log(`   node tools/make-logo.mjs --import "tools/inbox/${k}.svg" --key ${k} --ar "${name}"`);
    console.log('   ملاحظة: المفتاح لازم يكون فريد لكل قطعة؛ إذا تكرّر، السكربت راح ينبّهك تختار غيره بـ --key.');
    console.log('6) افتح التطبيق ▸ إدارة ▸ تعديل/إضافة خدمة ▸ راح تلقى اللوغو الجديد بالمنتقي،');
    console.log('   اختره للقطعة واحفظ. خلص — صار بنفس شكل وحجم وتأثير المكتبة.');
    console.log('=========================================\n');
}

async function main() {
    const args = process.argv.slice(2);
    fs.mkdirSync(INBOX, { recursive: true });

    if (args[0] === '--import') {
        const file = args[1];
        if (!file) { console.log('الاستخدام: node tools/make-logo.mjs --import <ملف.svg> [--key مفتاح] [--ar "الاسم"]'); process.exit(1); }
        const getOpt = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
        const abs = path.isAbsolute(file) ? file : path.join(ROOT, file);
        if (!fs.existsSync(abs)) { console.log('[!] الملف غير موجود: ' + abs); process.exit(1); }
        const base = path.basename(abs, path.extname(abs));
        const key = getOpt('--key') || slug(base);
        const ar = getOpt('--ar') || base;
        const { vb, inner } = normalizeSvg(fs.readFileSync(abs, 'utf8'));
        if (!inner) { console.log('[!] الـ SVG فارغ أو غير صالح.'); process.exit(1); }
        const ok = register(key, ar, vb, inner);
        if (ok) {
            console.log(`\n[✓] أُضيف اللوغو: "${ar}"  (المفتاح: ${key}, viewBox: ${vb})`);
            console.log('    افتح التطبيق الآن وستجده في منتقي الأيقونات. أعد تشغيل التطبيق إذا كان مفتوحاً.');
        }
        return;
    }

    // وضع توليد البرومبت
    let name = args.join(' ').trim();
    if (!name) name = await ask('اكتب اسم القطعة (مثال: شماغ): ');
    if (!name) { console.log('[!] ما كتبت اسم.'); process.exit(1); }
    let enDesc = GARMENTS[normName(name)] || '';
    if (!enDesc) enDesc = await ask(`ما أعرف "${name}". اكتب وصفها بالإنجليزي بكلمة قصيرة (أو Enter للتخطي): `);
    const key = keyHint(name, enDesc);
    const prompt = buildPrompt(name, enDesc);
    const out = path.join(INBOX, key + '.prompt.txt');
    fs.writeFileSync(out, prompt, 'utf8');
    console.log('\n=========== البرومبت (انسخه) ===========\n');
    console.log(prompt);
    console.log(`\n[✓] حُفظ أيضاً في: ${out}`);
    console.log(`[i] المفتاح المقترح لهذه القطعة: ${key}  (تكدر تغيّره بأمر الاستيراد بـ --key)`);
    printGuide(name, key);
}

main().catch((e) => { console.error('[!] خطأ:', e.message); process.exit(1); });
