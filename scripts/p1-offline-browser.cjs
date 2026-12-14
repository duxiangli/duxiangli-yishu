/** Electron-rendered zero-external-request smoke for the Standalone build. */
const { app, BrowserWindow, session } = require("electron");

const targetUrl = process.env.YANFIELD_OFFLINE_URL;
const profile = process.env.YANFIELD_OFFLINE_PROFILE;
if (profile) app.setPath("userData", profile);
app.commandLine.appendSwitch("lang", "zh-CN");
app.disableHardwareAcceleration();

const importTxtBase64 = Buffer.from([
  "第一章 空信",
  "退潮比账本上记的早了两刻。",
  "",
  "第二章 回潮",
  "周晚把油布账本摊在石阶上。",
  "",
  "第三章 归舟",
  "天亮前最后一条船进了港。",
].join("\n"), "utf8").toString("base64");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

app.whenReady().then(async () => {
  const externalRequests = [];
  const failedRequests = [];
  const pageErrors = [];
  const layoutChecks = {};
  const layoutSamples = [];
  const importDebug = {};
  const window = new BrowserWindow({
    show: false,
    width: 1440,
    height: 900,
    useContentSize: true,
    enableLargerThanScreen: true,
    frame: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true },
  });
  let cdpAttached = false;
  const setViewport = async (width, height) => {
    window.setContentSize(width, height);
    if (cdpAttached) {
      await window.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
    }
  };
  const webSession = session.defaultSession;
  webSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, callback) => {
    try {
      const host = new URL(details.url).hostname;
      if (host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1") return callback({ cancel: false });
      externalRequests.push(details.url);
      return callback({ cancel: true });
    } catch {
      return callback({ cancel: false });
    }
  });
  webSession.webRequest.onErrorOccurred({ urls: ["http://*/*", "https://*/*"] }, (details) => {
    failedRequests.push({ url: details.url, error: details.error });
  });
  webSession.webRequest.onCompleted({ urls: ["http://*/*", "https://*/*"] }, (details) => {
    if (details.statusCode >= 400) failedRequests.push({ url: details.url, status: details.statusCode });
  });
  window.webContents.on("page-error", (_event, error) => pageErrors.push(error.message));

  const evaluate = (code) => window.webContents.executeJavaScript(code, true);
  const clickLabel = async (label, attribute = "aria-label") => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const node = all(document).find((el) => el.tagName === 'BUTTON' && el.getAttribute(${JSON.stringify(attribute)}) === ${JSON.stringify(label)});
    if (!node) return false; node.click(); return true;
  })()`);
  const clickText = async (text, tag = "BUTTON") => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const node = all(document).find((el) => el.tagName === ${JSON.stringify(tag)} && el.textContent?.trim() === ${JSON.stringify(text)});
    if (!node) return false; node.click(); return true;
  })()`);

  const setContainer = (width, height) => evaluate(`(() => {
    const root = document.getElementById('root');
    if (!root) return null;
    root.style.width = '${width}px';
    root.style.height = '${height}px';
    root.style.overflow = 'hidden';
    document.body.style.margin = '0';
    document.body.style.overflow = 'hidden';
    return { width: root.clientWidth, height: root.clientHeight };
  })()`);
  const resetContainer = () => evaluate(`(() => {
    const root = document.getElementById('root');
    if (!root) return null;
    root.style.width = '';
    root.style.height = '';
    root.style.overflow = '';
    document.body.style.overflow = '';
    return { width: root.clientWidth, height: root.clientHeight };
  })()`);
  const measureLayout = (label) => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const nodes = all(document);
    const app = nodes.find((el) => el.classList && el.classList.contains('yf-app'));
    const root = document.getElementById('root');
    const visible = (el) => { const rect = el.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; };
    const measure = (el) => el ? { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflow: el.scrollWidth > el.clientWidth + 1 } : null;
    const targets = {};
    for (const el of nodes) {
      const key = el.getAttribute && el.getAttribute('data-yf-layout');
      if (key && visible(el)) targets[key] = measure(el);
    }
    return { label: ${JSON.stringify(label)}, document: measure(document.documentElement), root: measure(root), app: measure(app), targets };
  })()`);
  const rootOk = (sample) => Boolean(sample) && ["document", "root", "app"].every((key) => !sample[key] || !sample[key].overflow);
  const importMetrics = () => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const dialog = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-layout') === 'import-dialog');
    const panel = dialog?.closest('[role="dialog"]');
    const rect = panel?.getBoundingClientRect();
    const scroller = panel?.querySelector('.scroll-thin');
    return {
      dialog: dialog ? { scrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth } : null,
      panel: rect ? { left: rect.left, right: rect.right, width: rect.width, top: rect.top, bottom: rect.bottom } : null,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scrollable: scroller ? scroller.scrollHeight > scroller.clientHeight : false,
      preview: all(document).some((el) => (el.textContent || '').includes('第二章')),
    };
  })()`);
  const clickImportEntry = (where) => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const node = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-import-entry') === ${JSON.stringify(where)});
    if (!node) return false; node.click(); return true;
  })()`);
  const importEntryVisible = (where) => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const node = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-import-entry') === ${JSON.stringify(where)});
    const rect = node?.getBoundingClientRect();
    return Boolean(rect && rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth + 1);
  })()`);
  const importEntryPresent = (where) => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const node = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-import-entry') === ${JSON.stringify(where)});
    const rect = node?.getBoundingClientRect();
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  })()`);
  // 窄屏（<768px）下书架页头是 hidden md:flex，桌面入口 [data-yf-import-entry="library"] 不可见；
  // 「导入书稿」收进 AppShell 顶栏 ⋯（aria-label 更多 / More）下拉菜单，必须走真实交互：
  // 点可见触发器 → 菜单项真实可见且不溢出视口 → 点菜单项，而不是 .click() 一个隐藏节点。
  const MORE_TRIGGER_LABELS = ["更多", "More"];
  const IMPORT_MENU_ITEM_LABELS = ["导入书稿", "Import manuscript"];
  const clickVisibleLabel = (labels) => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const wanted = ${JSON.stringify(labels)};
    const node = all(document).find((el) => {
      if (el.tagName !== 'BUTTON' || !wanted.includes(el.getAttribute('aria-label'))) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth + 1;
    });
    if (!node) return false; node.click(); return true;
  })()`);
  const importMenuItemMetrics = () => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const wanted = ${JSON.stringify(IMPORT_MENU_ITEM_LABELS)};
    const menu = all(document).find((el) => el.getAttribute && el.getAttribute('role') === 'menu');
    const item = menu ? [...menu.querySelectorAll('button[role="menuitem"]')].find((el) => wanted.includes((el.textContent || '').trim())) : null;
    const rect = item?.getBoundingClientRect();
    const menuRect = menu?.getBoundingClientRect();
    const box = (r) => (r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height } : null);
    return {
      menu: box(menuRect),
      item: box(rect),
      visible: Boolean(rect && rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth + 1),
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  })()`);
  const clickImportMenuItem = () => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const wanted = ${JSON.stringify(IMPORT_MENU_ITEM_LABELS)};
    const menu = all(document).find((el) => el.getAttribute && el.getAttribute('role') === 'menu');
    const item = menu ? [...menu.querySelectorAll('button[role="menuitem"]')].find((el) => {
      if (!wanted.includes((el.textContent || '').trim())) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth + 1;
    }) : null;
    if (!item) return false; item.click(); return true;
  })()`);
  const closeImportDialog = () => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const dialog = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-layout') === 'import-dialog');
    const panel = dialog?.closest('[role="dialog"]');
    const button = panel && [...panel.querySelectorAll('button')].find((el) => ['关闭', 'Close'].includes(el.getAttribute('aria-label')));
    if (!button) return false; button.click(); return true;
  })()`);
  const injectImportFile = () => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const input = all(document).find((el) => el.tagName === 'INPUT' && el.type === 'file');
    if (!input) return false;
    const bytes = Uint8Array.from(atob(${JSON.stringify(importTxtBase64)}), (c) => c.charCodeAt(0));
    const file = new File([bytes], '离线导入.txt', { type: 'text/plain' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  const targetOk = (sample, name) => Boolean(sample && sample.targets && sample.targets[name]) && !sample.targets[name].overflow;
  const waitForLayout = async (name, timeout = 2500) => {
    const start = Date.now();
    let sample = await measureLayout(`wait-${name}`);
    while (!sample.targets[name] && Date.now() - start < timeout) {
      await sleep(150);
      sample = await measureLayout(`wait-${name}`);
    }
    return sample;
  };
  const waitForNoLayout = async (name, timeout = 2000) => {
    const start = Date.now();
    let sample = await measureLayout(`wait-no-${name}`);
    while (sample.targets[name] && Date.now() - start < timeout) {
      await sleep(150);
      sample = await measureLayout(`wait-no-${name}`);
    }
    return !sample.targets[name];
  };
  const openSettings = async (section) => {
    await evaluate(`window.dispatchEvent(new CustomEvent('yanfield:open-settings', { detail: { section: ${JSON.stringify(section)} } }))`);
    return waitForLayout("settings");
  };
  const openReview = async (novelId, tab) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await evaluate(`window.dispatchEvent(new CustomEvent('yanfield:open-review-workbench', { detail: { novelId: ${JSON.stringify(novelId)}, tab: ${JSON.stringify(tab)} } }))`);
      const sample = await waitForLayout("review", 1200);
      if (sample.targets.review) return sample;
    }
    return waitForLayout("review", 1000);
  };
  const openCompare = async () => {
    await ensureAi();
    await clickLabel("多模型对比");
    return waitForLayout("compare", 3500);
  };
  const closeSettings = async () => {
    await clickLabel("关闭设置");
    await clickLabel("Close settings");
    await waitForNoLayout("settings");
  };
  const closeSheet = async (name) => {
    await clickLabel("关闭");
    await clickLabel("Close");
    await waitForNoLayout(name);
  };
  const aiVisible = () => evaluate(`(() => {
    function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
    const aside = all(document).find((el) => el.tagName === 'ASIDE' && el.getAttribute('aria-label') === 'AI 协作面板');
    const rect = aside?.getBoundingClientRect();
    return Boolean(rect && rect.width > 0 && rect.height > 0);
  })()`);
  const ensureAi = async () => {
    if (!(await aiVisible())) await clickLabel("AI 面板");
    await sleep(350);
  };

  try {
    await window.loadURL(targetUrl);
    try {
      window.webContents.debugger.attach("1.3");
      cdpAttached = true;
    } catch {
      cdpAttached = false;
    }
    await setViewport(1440, 900);
    await sleep(700);
    await clickText("跳过，稍后配置");
    await clickText("Skip for now");
    await sleep(500);
    await evaluate(`fetch('/yanfield/api/settings',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({memes:{enabled:true}})}).then((response)=>response.status)`);
    await sleep(300);

    const novel = await evaluate(`fetch('/yanfield/api/novels').then((response) => response.json()).then((data) => data.items[0])`);
    if (!novel?.id) throw new Error("no seeded novel");
    await evaluate(`fetch('/yanfield/api/memes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({novelId:${JSON.stringify(novel.id)},phrase:'这波不亏',category:'反讽',source:'离线烟测'})}).then((response)=>response.status)`);
    await sleep(200);
    await clickText(novel.title, "A");
    await sleep(600);
    await clickText("打开编辑器", "A");
    await clickText("Open editor", "A");
    await sleep(900);

    await clickLabel("切换主题");
    await clickLabel("Switch theme");
    await sleep(200);
    await clickLabel("切换目录栏");
    await clickLabel("Toggle contents panel");
    await sleep(250);
    await clickText("关闭");
    await clickText("Close");
    await sleep(200);
    await clickLabel("AI 面板");
    await clickLabel("AI panel");
    await sleep(300);
    await clickLabel("关闭 AI 面板");
    await clickLabel("Close AI panel");
    await sleep(200);

    // N06/N09/N10/N11: 1440×900 window with a 390px plugin container.
    await setContainer(390, 844);
    await sleep(400);
    const containerRoot = await measureLayout("1440x390-root");
    layoutSamples.push(containerRoot);
    layoutChecks.N06 = rootOk(containerRoot);

    const containerSettings = await openSettings("data");
    await sleep(200);
    layoutSamples.push(containerSettings);
    const scrollBefore = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const target = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-layout') === 'settings');
      if (!target) return -1;
      target.scrollTop = 1000;
      return target.scrollTop;
    })()`);
    await clickText("关于", "BUTTON");
    await sleep(400);
    const scrollAfter = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const target = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-layout') === 'settings');
      return target ? target.scrollTop : -1;
    })()`);
    layoutChecks.N10 = scrollBefore > 0 && scrollAfter === 0;
    layoutChecks.N11 = targetOk(containerSettings, "settings");
    await closeSettings();

    const containerReader = await openReview(novel.id, "reader");
    await sleep(200);
    layoutSamples.push(containerReader);
    layoutChecks.N11 = layoutChecks.N11 && targetOk(containerReader, "review") && targetOk(containerReader, "reader");
    await closeSheet("review");

    const containerAudit = await openReview(novel.id, "audit");
    await sleep(200);
    layoutSamples.push(containerAudit);
    layoutChecks.N11 = layoutChecks.N11 && targetOk(containerAudit, "review") && targetOk(containerAudit, "audit");
    await closeSheet("review");

    const containerCompare = await openCompare();
    await sleep(200);
    layoutSamples.push(containerCompare);
    layoutChecks.N11 = layoutChecks.N11 && targetOk(containerCompare, "compare");
    await closeSheet("compare");

    // N12/N13: 390px container — six-tab strip fits; meme panel and insert work.
    await clickLabel("切换目录栏");
    await sleep(350);
    await clickText("梗库");
    await sleep(350);
    const tabStripOk = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const strip = all(document).find((el) => el.getAttribute && el.getAttribute('role') === 'tablist' && el.getAttribute('aria-label') === '左栏页签');
      return Boolean(strip && strip.scrollWidth <= strip.clientWidth + 1);
    })()`);
    const containerMemes = await measureLayout("390x844-memes");
    layoutSamples.push(containerMemes);
    layoutChecks.N12 = tabStripOk && targetOk(containerMemes, "memes");
    await clickLabel("插入光标处");
    await sleep(700);
    const drawerAfterInsert = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const left = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-drawer-side') === 'left');
      const rect = left?.getBoundingClientRect();
      return Boolean(rect && rect.width > 0 && rect.height > 0);
    })()`);
    const manualUsage = await evaluate(`fetch('/yanfield/api/memes?novelId=${encodeURIComponent(novel.id)}').then((response) => response.json()).then((data) => data.items[0]?.usageCount ?? 0)`);
    layoutChecks.N13 = !drawerAfterInsert && manualUsage === 1;

    // N14: settings — the meme card renders inside the 390px settings scroller without overflow.
    const memeSettings = await openSettings("context");
    await sleep(250);
    layoutSamples.push(memeSettings);
    const memeSettingPresent = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const switchNode = all(document).find((el) => el.getAttribute && el.getAttribute('role') === 'switch' && el.getAttribute('aria-label') === '启用梗库模块');
      const title = all(document).find((el) => el.textContent?.trim() === '梗库');
      return Boolean(switchNode && title);
    })()`);
    layoutChecks.N14 = targetOk(memeSettings, "settings") && memeSettingPresent;
    await closeSettings();
    await sleep(250);

    // N15: `/梗` opens the local picker inside the 390px panel.
    const triggerReady = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const pm = all(document).find((el) => el.classList && el.classList.contains('ProseMirror'));
      if (!pm) return false;
      pm.focus();
      document.execCommand('insertText', false, ' /梗');
      return true;
    })()`);
    await sleep(600);
    const picker = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const node = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-layout') === 'meme-picker');
      const rect = node?.getBoundingClientRect();
      return Boolean(rect && rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= 390);
    })()`);
    layoutChecks.N15 = Boolean(triggerReady) && picker;
    await evaluate(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
    await sleep(200);

    // N09: hand-off from the left drawer atomically switches to the AI drawer.
    await clickLabel("切换目录栏");
    await sleep(400);
    const leftBefore = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const left = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-drawer-side') === 'left');
      const rect = left?.getBoundingClientRect();
      return Boolean(rect && rect.width > 0 && rect.height > 0);
    })()`);
    await evaluate(`window.dispatchEvent(new CustomEvent('yanfield:hand-off'))`);
    await sleep(900);
    const handoff = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      const left = all(document).find((el) => el.getAttribute && el.getAttribute('data-yf-drawer-side') === 'left');
      const leftRect = left?.getBoundingClientRect();
      const aside = all(document).find((el) => el.tagName === 'ASIDE' && el.getAttribute('aria-label') === 'AI 协作面板');
      const rightRect = aside?.getBoundingClientRect();
      return { left: Boolean(leftRect && leftRect.width > 0 && leftRect.height > 0), right: Boolean(rightRect && rightRect.width > 0 && rightRect.height > 0) };
    })()`);
    layoutChecks.N09 = leftBefore && !handoff.left && handoff.right;

    // N07: 390×844 mobile viewport.
    await setViewport(390, 844);
    await resetContainer();
    await sleep(500);
    const mobileRoot = await measureLayout("390x844-root");
    layoutSamples.push(mobileRoot);
    const mobileSettings = await openSettings("data");
    await sleep(200);
    layoutSamples.push(mobileSettings);
    await closeSettings();
    const mobileReader = await openReview(novel.id, "reader");
    await sleep(200);
    layoutSamples.push(mobileReader);
    await closeSheet("review");
    const mobileAudit = await openReview(novel.id, "audit");
    await sleep(200);
    layoutSamples.push(mobileAudit);
    await closeSheet("review");
    layoutChecks.N07 = rootOk(mobileRoot)
      && targetOk(mobileSettings, "settings")
      && targetOk(mobileReader, "reader")
      && targetOk(mobileAudit, "audit");

    // N08: 430×932 mobile viewport + compare.
    await setViewport(430, 932);
    await resetContainer();
    await sleep(500);
    const mobile430Root = await measureLayout("430x932-root");
    layoutSamples.push(mobile430Root);
    const mobile430Compare = await openCompare();
    await sleep(200);
    layoutSamples.push(mobile430Compare);
    layoutChecks.N08 = rootOk(mobile430Root) && targetOk(mobile430Compare, "compare");
    await closeSheet("compare");
    await clickLabel("关闭 AI 面板");
    await clickLabel("Close AI panel");
    await sleep(300);

    // N16–N18: import entry, preview, and dialog fit in a 390px container.
    await setViewport(390, 844);
    await resetContainer();
    await sleep(400);
    await evaluate(`sessionStorage.setItem('yanfield:dsh-path', '/library'); location.reload(); true`);
    await sleep(1800);
    // 宽屏入口在 <768px 被隐藏（页头是 hidden md:flex）；窄屏入口收进顶栏 ⋯ 菜单。
    const libraryEntryVisible = await importEntryVisible("library");
    const libraryEntryPath = libraryEntryVisible ? "desktop-entry" : "more-menu";
    let libraryMenu = null;
    let libraryMenuClicked = false;
    if (libraryEntryVisible) {
      await clickImportEntry("library");
    } else {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const before = await importMenuItemMetrics();
        if (before.menu) {
          // 上一轮菜单开着但菜单项不可见：先关掉，避免 toggle 之后仍是关闭态。
          await clickVisibleLabel(MORE_TRIGGER_LABELS);
          await sleep(200);
        }
        if (!(await clickVisibleLabel(MORE_TRIGGER_LABELS))) { await sleep(250); continue; }
        // Dropdown 用 useLayoutEffect + rAF 定位，等菜单项真正落进视口再判定。
        for (let wait = 0; wait < 16; wait += 1) {
          await sleep(120);
          libraryMenu = await importMenuItemMetrics();
          if (libraryMenu.visible) break;
        }
        if (libraryMenu?.visible) break;
      }
      libraryMenuClicked = Boolean(libraryMenu?.visible) && await clickImportMenuItem();
    }
    await sleep(700);
    const libraryDialog = await importMetrics();
    importDebug.libraryEntryVisible = libraryEntryVisible;
    importDebug.libraryEntryPath = libraryEntryPath;
    importDebug.libraryMenu = libraryMenu;
    importDebug.libraryMenuClicked = libraryMenuClicked;
    importDebug.libraryDialog = libraryDialog;
    const libraryEntryOk = libraryEntryVisible
      || (libraryEntryPath === "more-menu" && Boolean(libraryMenu?.visible) && libraryMenuClicked);
    layoutChecks.N16 = libraryEntryOk && Boolean(libraryDialog.panel)
      && libraryDialog.panel.left >= 0 && libraryDialog.panel.right <= libraryDialog.viewport.width + 1
      && libraryDialog.dialog && libraryDialog.dialog.scrollWidth <= libraryDialog.dialog.clientWidth + 1;

    await injectImportFile();
    await sleep(1400);
    const libraryPreview = await importMetrics();
    importDebug.libraryPreview = libraryPreview;
    layoutChecks.N18 = libraryPreview.preview
      && libraryPreview.dialog && libraryPreview.dialog.scrollWidth <= libraryPreview.dialog.clientWidth + 1;
    await closeImportDialog();
    await sleep(300);

    // N17: writing desk narrow drawer exposes the same import entry.
    await evaluate(`localStorage.setItem(${JSON.stringify(`yanfield:editor:tab:${novel.id}`)}, JSON.stringify("toc")); sessionStorage.setItem('yanfield:dsh-path', ${JSON.stringify(`/editor/${novel.id}`)}); location.reload(); true`);
    let editorReady = false;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      editorReady = await evaluate(`(() => {
        function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
        return all(document).some((el) => el.tagName === 'BUTTON' && ['切换目录栏', 'Toggle contents panel'].includes(el.getAttribute('aria-label')));
      })()`);
      if (editorReady) break;
      await sleep(200);
    }
    importDebug.editorReady = editorReady;
    importDebug.editorPath = await evaluate(`sessionStorage.getItem('yanfield:dsh-path')`);
    await sleep(600);
    await clickLabel("切换目录栏");
    await clickLabel("Toggle contents panel");
    await sleep(900);
    importDebug.hasTocText = await evaluate(`(() => {
      function all(root, out = []) { for (const el of root.querySelectorAll('*')) { out.push(el); if (el.shadowRoot) all(el.shadowRoot, out); } return out; }
      return all(document).some((el) => (el.textContent || '').trim() === '新建卷');
    })()`);
    const treeEntryVisible = await importEntryPresent("chapter-tree");
    await clickImportEntry("chapter-tree");
    await sleep(700);
    const treeDialog = await importMetrics();
    importDebug.treeEntryVisible = treeEntryVisible;
    importDebug.treeDialog = treeDialog;
    layoutChecks.N17 = treeEntryVisible && Boolean(treeDialog.panel)
      && treeDialog.panel.left >= 0 && treeDialog.panel.right <= treeDialog.viewport.width + 1
      && treeDialog.dialog && treeDialog.dialog.scrollWidth <= treeDialog.dialog.clientWidth + 1;
    await closeImportDialog();
    await sleep(300);

    await setViewport(1440, 900);
    await resetContainer();
    await sleep(500);

    const ok = externalRequests.length === 0 && failedRequests.length === 0 && pageErrors.length === 0
      && Object.values(layoutChecks).every(Boolean);
    console.log(JSON.stringify({
      event: "yanfield-offline-smoke",
      ok,
      externalRequests,
      failedRequests,
      pageErrors,
      layoutChecks,
      layoutSamples,
      importDebug,
    }));
    window.destroy();
    app.exit(ok ? 0 : 1);
  } catch (error) {
    console.log(JSON.stringify({
      event: "yanfield-offline-smoke",
      ok: false,
      externalRequests,
      failedRequests,
      pageErrors: [...pageErrors, error instanceof Error ? error.message : String(error)],
    }));
    window.destroy();
    app.exit(1);
  }
});
