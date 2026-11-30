const { app, BrowserWindow, ipcMain } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const crypto = require('crypto');
// تعطيل التحذيرات الأمنية المزعجة في بيئة التطوير
process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true';

let mainWindow;
let printQueue = Promise.resolve();
const activePrintJobs = new Map();

function withTimeout(promise, timeoutMs, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function printHiddenWindow(printWin) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (success, reason) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ success: !!success, reason: success ? '' : String(reason || 'تعذّر إكمال الطباعة') });
        };
        const timer = setTimeout(() => finish(false, 'انتهت مهلة الاتصال بالطابعة'), 15000);
        try {
            printWin.webContents.print({
                silent: true,
                printBackground: true,
                deviceName: '',
                margins: { marginType: 'none' },
                pageSize: 'A5'
            }, (success, failureReason) => finish(success, failureReason));
        } catch (error) {
            finish(false, error.message);
        }
    });
}

async function runSilentPrint(htmlContent) {
    let printWin;
    try {
        if (typeof htmlContent !== 'string' || !htmlContent.trim()) {
            throw new Error('محتوى الطباعة فارغ');
        }

        printWin = new BrowserWindow({
            show: false,
            parent: mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
            modal: false,
            webPreferences: { nodeIntegration: false, contextIsolation: true }
        });

        await withTimeout(
            printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(htmlContent)),
            10000,
            'تعذّر تحميل صفحة الطباعة'
        );
        await withTimeout(
            printWin.webContents.executeJavaScript('window.__royalPrintReady || true', true),
            6000,
            'تعذّر تجهيز خطوط وصور الطباعة'
        );
        return await printHiddenWindow(printWin);
    } catch (error) {
        return { success: false, reason: error.message || String(error) };
    } finally {
        if (printWin && !printWin.isDestroyed()) printWin.destroy();
    }
}

ipcMain.handle('print-silent', (event, htmlContent) => {
    const key = crypto.createHash('sha256').update(String(htmlContent || '')).digest('hex');
    if (activePrintJobs.has(key)) return activePrintJobs.get(key);

    const job = printQueue
        .then(() => runSilentPrint(htmlContent))
        .finally(() => activePrintJobs.delete(key));
    activePrintJobs.set(key, job);
    printQueue = job.catch(() => {});
    return job;
});

function createWindow() {
    // إعداد النافذة الرئيسية للتطبيق
    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        show: false, // إخفاء النافذة حتى تكتمل جاهزيتها لمنع وميض الشاشة
        autoHideMenuBar: true, // إخفاء شريط القوائم العلوي (File, Edit...)
        kiosk: true, // تفعيل وضع Kiosk (ملء الشاشة بالكامل بدون أشرطة ويندوز)
        webPreferences: {
            nodeIntegration: true, // السماح باستخدام ميزات Node.js داخل HTML
            contextIsolation: false, // السماح للمتغيرات العامة بالانتقال (لتسهيل نقل كودك الحالي)
        },
        icon: path.join(__dirname, 'icon.png') // أيقونة التطبيق (الشعار الأصلي)
    });

    // تحميل ملف الـ HTML الخاص بالنظام
    mainWindow.loadFile('index.html');

// فتح شاشة أدوات المطور (F12) برمجياً لكشف الأخطاء
    //mainWindow.webContents.openDevTools();

    // إظهار النافذة فقط بعد أن تكون جاهزة للعرض
    mainWindow.once('ready-to-show', () => {
        mainWindow.show();
    });

    // إعداد التشغيل التلقائي مع الويندوز (النقطة 4 في طلبك)
    app.setLoginItemSettings({
        openAtLogin: true, // تشغيل عند تسجيل الدخول
        path: app.getPath('exe') // مسار التطبيق الحالي
    });
}

app.whenReady().then(() => {
    createWindow();
    
    // إعدادات رادار التحديثات (الحل الجذري)
    autoUpdater.autoDownload = false; // يجب أن تكون false لكي يتحكم بها الكاشير يدوياً
    autoUpdater.autoInstallOnAppQuit = true;
    
    // دالة آمنة لفحص التحديثات
    const safeCheckForUpdates = () => {
        try {
            autoUpdater.checkForUpdates().catch(err => {
                console.log('تجاهل فشل التحديث الصامت (Catch): ', err.message);
            });
        } catch (error) {
            console.log('حدث خطأ أثناء فحص التحديثات (Try/Catch): ', error.message);
        }
    };

    // فحص التحديثات بعد فتح النظام بـ 3 ثواني
    setTimeout(safeCheckForUpdates, 3000); 
    
    // فحص دوري كل ساعة 
    setInterval(safeCheckForUpdates, 60 * 60 * 1000);
});

// مضاد الصدمات الإضافي لمنع انهيار النظام
process.on('unhandledRejection', (reason, promise) => {
    console.log('Unhandled Rejection at:', promise, 'reason:', reason);
    // تم اعتراض الخطأ ومنع الانهيار
});

// ----------------- أحداث رادار التحديثات (OTA) -----------------
// 1. اكتشاف تحديث جديد وإخبار الكاشير
autoUpdater.on('update-available', (info) => {
    if(mainWindow) mainWindow.webContents.send('update-available', info);
});

// 2. استلام أمر "تحميل الآن" من الكاشير
ipcMain.on('start-download', () => {
    try {
        Promise.resolve(autoUpdater.downloadUpdate()).catch(err => {
            console.log('فشل تحميل التحديث:', err.message);
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-error', err.message);
        });
    } catch (error) {
        console.log('فشل بدء تحميل التحديث:', error.message);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-error', error.message);
    }
});

autoUpdater.on('error', (error) => {
    console.log('خطأ في تحديث النظام:', error.message);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-error', error.message);
});

// 3. إرسال نسبة التحميل لشريط التقدم في الشاشة
autoUpdater.on('download-progress', (progressObj) => {
    if(mainWindow) mainWindow.webContents.send('download-progress', progressObj.percent);
});

// 4. التحديث اكتمل وجاهز للتثبيت
autoUpdater.on('update-downloaded', () => {
    if(mainWindow) mainWindow.webContents.send('update-ready');
});

// 5. استلام أمر التثبيت (يغلق النظام ويفتحه تلقائياً)
ipcMain.on('install-update', () => {
    try {
        autoUpdater.quitAndInstall();
    } catch (error) {
        if (mainWindow) mainWindow.webContents.send('update-error', error.message);
    }
});
// ---------------------------------------------------------------
// 6. استلام أوامر القائمة الجانبية (إغلاق، تصغير، فحص تحديثات) من الكاشير
ipcMain.on('close-app', () => {
    app.quit();
});

ipcMain.on('minimize-app', () => {
    if (mainWindow) mainWindow.minimize(); // ينزل التطبيق لشريط المهام (Taskbar)
});

ipcMain.on('manual-check-update', () => {
    try {
        // يجبر الرادار على فحص التحديثات فوراً استجابةً لطلب الكاشير
        autoUpdater.checkForUpdates().catch(err => {
            if(mainWindow) mainWindow.webContents.send('update-error', err.message);
        });
    } catch (error) {
        if(mainWindow) mainWindow.webContents.send('update-error', error.message);
    }
});
// إغلاق التطبيق تماماً عند إغلاق كل النوافذ
app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') { // استثناء أجهزة الماك
        app.quit();
    }
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});