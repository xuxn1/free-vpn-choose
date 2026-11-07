const path = require('node:path');
const { app, BrowserWindow, dialog, Menu, shell } = require('electron');

const APP_NAME = '节点调度台';
let window;
let service;
let quitting = false;

app.setName(APP_NAME);
app.setAppUserModelId('com.freevpnchoose.desktop');

function openExternal(url) {
  try {
    if (['https:', 'http:'].includes(new URL(url).protocol)) {
      void shell.openExternal(url).catch(console.error);
    }
  } catch {
    // Ignore invalid URLs supplied by a page.
  }
}

async function createWindow() {
  window = new BrowserWindow({
    title: APP_NAME,
    width: 1440,
    height: 960,
    minWidth: 1000,
    minHeight: 700,
    backgroundColor: '#f5f6f8',
    icon: path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => { window = null; });
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== service.url) {
      event.preventDefault();
      openExternal(url);
    }
  });
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  await window.loadURL(service.url);
}

function configureMenu() {
  const items = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: '编辑', submenu: [
      { role: 'undo', label: '撤销' },
      { role: 'redo', label: '重做' },
      { type: 'separator' },
      { role: 'cut', label: '剪切' },
      { role: 'copy', label: '复制' },
      { role: 'paste', label: '粘贴' },
      { role: 'selectAll', label: '全选' },
    ] },
    { label: '视图', submenu: [
      { role: 'reload', label: '重新加载' },
      { role: 'resetZoom', label: '实际大小' },
      { role: 'zoomIn', label: '放大' },
      { role: 'zoomOut', label: '缩小' },
      { role: 'togglefullscreen', label: '全屏' },
      ...(!app.isPackaged ? [{ role: 'toggleDevTools', label: '开发者工具' }] : []),
    ] },
    { label: '窗口', submenu: [
      { role: 'minimize', label: '最小化' },
      { role: 'close', label: '关闭' },
      { type: 'separator' },
      { role: 'quit', label: '退出' },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(items));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  });

  app.whenReady().then(async () => {
    // The installed application directory (and ASAR archive) is read-only.
    process.env.CACHE_DIR = path.join(app.getPath('userData'), 'cache');
    const { startServer } = require('../server');
    service = await startServer({ host: '127.0.0.1', port: 0 });
    if (quitting) {
      await service.close();
      return;
    }
    configureMenu();
    await createWindow();
  }).catch(error => {
    console.error(error);
    dialog.showErrorBox(`${APP_NAME}启动失败`, error.message);
    app.quit();
  });

  app.on('activate', () => {
    if (service && !window && !quitting) {
      void createWindow().catch(error => {
        dialog.showErrorBox('无法打开窗口', error.message);
        app.quit();
      });
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', event => {
    if (quitting) return;
    quitting = true;
    if (!service) return;
    event.preventDefault();
    void service.close().catch(console.error).finally(() => app.quit());
  });
}
