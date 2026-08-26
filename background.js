// ---------- background.js ----------

let state = {
  queue: [],          // [{ name, baseName, asins:[] }]
  fileIdx: 0,
  idx: 0,
  running: false,
  boughtOnly: false,  // if true: skip keepa, use simpler decide, add _bought to filenames
  tabId: null,
  good: [],           // current file's good asins
  rej: [],            // current file's rejected asins
  totalAll: 0,
  doneAll: 0,
  goodAll: 0,
  rejAll: 0,
  fileStatus: [],
};

const KEEPA_MIN_MS = 3000;    // always wait at least this for Keepa
const KEEPA_MAX_MS = 8000;    // give up waiting after this (Keepa iframe init ~1.5s + draw)
const BETWEEN_MIN = 2000;
const BETWEEN_MAX = 4000;
const PAGE_TIMEOUT_MS = 30000;

function rand(a, b) { return Math.floor(Math.random() * (b - a) + a); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function save() {
  chrome.storage.local.set({
    total: state.totalAll,
    done: state.doneAll,
    goodCount: state.goodAll,
    rejCount: state.rejAll,
    running: state.running,
    activeFileIdx: state.fileIdx,
    fileStatus: state.fileStatus,
  });
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'START') startRun(msg.queue, !!msg.boughtOnly);
  if (msg.type === 'STOP') { state.running = false; save(); }
});

async function startRun(queue, boughtOnly) {
  state.queue = queue;
  state.fileIdx = 0;
  state.running = true;
  state.boughtOnly = boughtOnly;
  state.totalAll = queue.reduce((s, f) => s + f.asins.length, 0);
  state.doneAll = 0;
  state.goodAll = 0;
  state.rejAll = 0;
  state.fileStatus = queue.map(() => 'pending');
  chrome.storage.local.set({ finished: false, finishedMsg: '' });
  save();

  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  state.tabId = tab.id;

  // process each file one by one
  for (state.fileIdx = 0; state.fileIdx < state.queue.length; state.fileIdx++) {
    if (!state.running) break;
    await processFile(state.queue[state.fileIdx]);
  }

  state.running = false;
  await setCurrent('All files done. Selected=' + state.goodAll + ' Rejected=' + state.rejAll, '');

  // close the working tab
  if (state.tabId != null) {
    try { await chrome.tabs.remove(state.tabId); } catch (e) {}
    state.tabId = null;
  }

  // flag for popup toast
  chrome.storage.local.set({
    finished: true,
    finishedMsg: 'All done! Selected: ' + state.goodAll + ' • Rejected: ' + state.rejAll
  });
  save();
}

async function processFile(file) {
  state.good = [];
  state.rej = [];
  state.fileStatus[state.fileIdx] = 'active';
  save();

  for (state.idx = 0; state.idx < file.asins.length; state.idx++) {
    if (!state.running) break;
    const asin = file.asins[state.idx];
    await setCurrent('[' + file.name + '] ' + asin, 'loading...');

    let result;
    try { result = await processAsin(asin); }
    catch (e) { result = { decision: 'reject' }; }

    if (result.decision === 'good') { state.good.push(asin); state.goodAll++; }
    else { state.rej.push(asin); state.rejAll++; }

    state.doneAll++;
    save();

    if (!state.running) break;
    await sleep(rand(BETWEEN_MIN, BETWEEN_MAX));
  }

  // auto-download this file's results
  const tag = state.boughtOnly ? '_bought' : '';
  downloadTxt(file.baseName + tag + '_' + state.good.length + '_selected.txt', state.good);
  downloadTxt(file.baseName + tag + '_' + state.rej.length + '_rejected.txt', state.rej);

  state.fileStatus[state.fileIdx] = 'done';
  save();
}

function downloadTxt(filename, list) {
  const text = list.join('\n');
  // service worker: use data URL (no URL.createObjectURL in MV3 worker)
  const dataUrl = 'data:text/plain;charset=utf-8,' + encodeURIComponent(text);
  chrome.downloads.download({
    url: dataUrl,
    filename: filename,
    saveAs: false,          // auto-download to Downloads folder
    conflictAction: 'uniquify'
  });
}

async function setCurrent(text, sub) {
  chrome.storage.local.set({ current: text + (sub ? ' — ' + sub : '') });
}

async function processAsin(asin) {
  const url = 'https://www.amazon.com/dp/' + asin;
  await navigate(state.tabId, url);
  await waitComplete(state.tabId);

  const captcha = await runScrape(state.tabId, 'captcha');
  if (captcha && captcha.captcha) {
    state.running = false;
    await setCurrent('CAPTCHA on ' + asin + ' — solve & restart', '');
    throw new Error('captcha');
  }

  // scroll the page so lazy-loaded parts (bought tag, Keepa graph) render
  await setCurrent(asin, 'scrolling page...');
  await scrollPage(state.tabId);

  // Keepa wait only in normal mode. Bought mode doesn't need Keepa -> skip for speed.
  if (!state.boughtOnly) {
    await waitForKeepa(asin);
  }

  let data = await runScrape(state.tabId, 'full');

  // Badge retry: badges (Amazon's Choice / Best Seller) sometimes render late.
  // If first scrape found no strong signal (bought / badge), wait 2s and re-scrape once.
  // Merge with OR so a "true" from either attempt wins.
  if (data && !data.bought && !data.amazonsChoice && !data.bestSeller) {
    await setCurrent(asin, 'badge retry (2s)...');
    await sleep(2000);
    const data2 = await runScrape(state.tabId, 'full');
    if (data2) {
      data = {
        bought:        data.bought        || data2.bought,
        reviews:       data.reviews       || data2.reviews,
        price:         data.price         || data2.price,
        keepaLine:     data.keepaLine     || data2.keepaLine,
        packOver2:     data.packOver2     || data2.packOver2,
        amazonsChoice: data.amazonsChoice || data2.amazonsChoice,
        bestSeller:    data.bestSeller    || data2.bestSeller,
      };
    }
  }

  return decide(data || {});
}

async function waitForKeepa(asin) {
  await setCurrent(asin, 'waiting keepa (min ' + (KEEPA_MIN_MS / 1000) + 's)...');
  await sleep(KEEPA_MIN_MS);              // always wait the minimum first

  const start = Date.now();
  while (Date.now() - start < (KEEPA_MAX_MS - KEEPA_MIN_MS)) {
    const r = await runScrape(state.tabId, 'keepaReady');
    if (r && r.ready) {
      await setCurrent(asin, 'keepa loaded');
      return;
    }
    const waited = Math.round((Date.now() - start + KEEPA_MIN_MS) / 1000);
    await setCurrent(asin, 'waiting keepa ' + waited + 's...');
    await sleep(1000);                    // poll every 1s
  }
  await setCurrent(asin, 'keepa timeout (' + (KEEPA_MAX_MS / 1000) + 's), reading anyway');
}

// scroll top -> bottom -> back up in steps to trigger Amazon + Keepa lazy loading
async function scrollPage(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: async () => {
        const step = () => new Promise(r => setTimeout(r, 350));
        const h = document.body.scrollHeight;
        for (let y = 0; y <= h; y += Math.max(400, h / 8)) {
          window.scrollTo(0, y);
          await step();
        }
        window.scrollTo(0, document.body.scrollHeight);
        await step();
        window.scrollTo(0, 0);
        await step();
      }
    });
  } catch (e) { /* ignore */ }
}

function decide(d) {
  if (state.boughtOnly) {
    // Bought-only mode: pack > 2 => reject, else bought => good, else reject.
    if (d.packOver2) return { decision: 'reject' };
    if (d.bought) return { decision: 'good' };
    return { decision: 'reject' };
  }
  // Normal mode
  if (d.packOver2) return { decision: 'reject' };   // pack > 2 => reject (overrides all)
  if (d.bought) return { decision: 'good' };
  if (d.amazonsChoice) return { decision: 'good' }; // Amazon's Choice = strong Amazon-approved signal
  if (d.bestSeller) return { decision: 'good' };    // Best Seller = strong Amazon-approved signal
  if (d.reviews) {
    // reviews present -> Keepa line is mandatory
    return d.keepaLine ? { decision: 'good' } : { decision: 'reject' };
  }
  if (d.price) return { decision: 'good' };          // no reviews, price only
  return { decision: 'reject' };
}

function navigate(tabId, url) { return chrome.tabs.update(tabId, { url }); }

function waitComplete(tabId) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const check = () => {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError) return resolve();
        if (tab.status === 'complete') return resolve();
        if (Date.now() - t0 > PAGE_TIMEOUT_MS) return resolve();
        setTimeout(check, 400);
      });
    };
    setTimeout(check, 600);
  });
}

// Send SCRAPE to every frame in the tab and merge results.
// The main Amazon frame has bought/reviews/price; a Keepa iframe has the canvas.
async function runScrape(tabId, mode) {
  let frames = [];
  try {
    frames = await chrome.webNavigation.getAllFrames({ tabId });
  } catch (e) {
    frames = [{ frameId: 0 }];
  }
  if (!frames || !frames.length) frames = [{ frameId: 0 }];

  const results = await Promise.all(frames.map(f => askFrame(tabId, f.frameId, mode)));
  const clean = results.filter(r => r && typeof r === 'object');
  if (!clean.length) return null;

  if (mode === 'captcha') {
    return { captcha: clean.some(r => r.captcha) };
  }
  if (mode === 'keepaReady') {
    return { ready: clean.some(r => r.ready) };
  }
  // "full" mode -> frame-aware merge
  // Amazon-only fields (pack, bought, reviews, price, badges): only trust responses
  // from Amazon frames. Keepa iframe cannot see the Amazon product DOM, so its
  // "false" values would create false negatives if mixed in.
  // Keepa-only field (keepaLine): only trust the Keepa frame(s).
  const amazonFrames = clean.filter(r => r.frameKind === 'amazon');
  const keepaFrames  = clean.filter(r => r.frameKind === 'keepa');
  // Fallback: if we somehow got no Amazon-tagged frame, use all frames (safety net).
  const amazonPool = amazonFrames.length ? amazonFrames : clean;
  const keepaPool  = keepaFrames.length  ? keepaFrames  : clean;

  return {
    bought:        amazonPool.some(r => r.bought),
    reviews:       amazonPool.some(r => r.reviews),
    price:         amazonPool.some(r => r.price),
    packOver2:     amazonPool.some(r => r.packOver2),
    amazonsChoice: amazonPool.some(r => r.amazonsChoice),
    bestSeller:    amazonPool.some(r => r.bestSeller),
    keepaLine:     keepaPool.some(r => r.keepaLine),
  };
}

function askFrame(tabId, frameId, mode) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };

    try {
      chrome.tabs.sendMessage(tabId, { type: 'SCRAPE', mode }, { frameId }, (resp) => {
        if (chrome.runtime.lastError) {
          // content script not injected in this frame yet -> inject then retry once
          chrome.scripting.executeScript(
            { target: { tabId, frameIds: [frameId] }, files: ['content.js'] },
            () => {
              if (chrome.runtime.lastError) return done(null);
              setTimeout(() => {
                chrome.tabs.sendMessage(tabId, { type: 'SCRAPE', mode }, { frameId }, (r2) => {
                  done(chrome.runtime.lastError ? null : r2);
                });
              }, 400);
            }
          );
        } else { done(resp); }
      });
    } catch (e) { done(null); }

    setTimeout(() => done(null), 6000);
  });
}