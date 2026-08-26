// ---------- content.js ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== 'SCRAPE') return;
  if (msg.mode === 'captcha') {
    sendResponse({ captcha: isCaptcha(), frameKind: detectFrameKind() });
    return true;
  }
  if (msg.mode === 'keepaReady') {
    sendResponse({ ready: keepaReady(), frameKind: detectFrameKind() });
    return true;
  }
  const data = {
    frameKind: detectFrameKind(),
    bought: hasBought(),
    reviews: hasReviews(),
    price: hasPrice(),
    keepaLine: hasKeepaLine(),
    packOver2: hasPackOver2(),
    amazonsChoice: hasAmazonsChoice(),
    bestSeller: hasBestSeller(),
  };
  sendResponse(data);
  return true;
});

// Identify which frame this script is running in.
// 'amazon' = main product page. 'keepa' = keepa.com iframe. 'other' = ads / unknown.
function detectFrameKind() {
  const host = (location && location.hostname) || '';
  if (/(^|\.)amazon\.com$/i.test(host) || host === 'www.amazon.com') return 'amazon';
  if (/keepa\.com$/i.test(host)) return 'keepa';
  return 'other';
}

// ---- has the Keepa graph finished rendering? (canvas exists + has drawn pixels) ----
function keepaReady() {
  const best = findKeepaCanvas();
  if (!best) return false;

  // canvas is "ready" if it has ANY non-transparent, non-pure-white pixels drawn
  // (axes, gridlines, or price line — means Keepa has painted the graph)
  try {
    const ctx = best.getContext('2d');
    const img = ctx.getImageData(0, 0, best.width, best.height).data;
    let drawn = 0;
    for (let i = 0; i < img.length; i += 4) {
      const a = img[i + 3];
      if (a < 30) continue;
      const r = img[i], g = img[i + 1], b = img[i + 2];
      if (r > 250 && g > 250 && b > 250) continue; // pure white
      drawn++;
      if (drawn > 200) return true; // enough painted -> ready
    }
    return drawn > 200;
  } catch (e) {
    // tainted canvas: can't read pixels, but canvas exists -> treat as ready
    return true;
  }
}

// ---- shared: locate Keepa's graph canvas using every known selector ----
function findKeepaCanvas() {
  let canvases = [];

  // 1) Keepa's actual flot canvases (from DOM inspection: class="flot-base" / "flot-overlay")
  const flot = document.querySelectorAll('canvas.flot-base, canvas.flot-overlay');
  if (flot.length) canvases = Array.from(flot);

  // 2) Keepa graph container (from DOM inspection: #graph inside #tabContentIFrame / #priceHistory)
  if (!canvases.length) {
    const container =
      document.querySelector('#priceHistory #graph') ||
      document.querySelector('#tabContentIFrame #graph') ||
      document.querySelector('#graph.graph') ||
      document.querySelector('#keepaContainer') ||
      document.querySelector('[id^="keepa"]') ||
      document.querySelector('.keepaGraph');
    if (container) canvases = Array.from(container.querySelectorAll('canvas'));
  }

  // 3) fallback: any wide canvas anywhere on the page (Keepa graph is wide)
  if (!canvases.length) {
    canvases = Array.from(document.querySelectorAll('canvas'))
      .filter(c => c.width > 300 && c.height > 60);
  }
  if (!canvases.length) return null;

  // pick the largest canvas
  let best = null, bestArea = 0;
  canvases.forEach(c => {
    const a = c.width * c.height;
    if (a > bestArea) { bestArea = a; best = c; }
  });
  return bestArea > 0 ? best : null;
}

// ---- captcha / robot page ----
function isCaptcha() {
  const t = document.body ? document.body.innerText : '';
  if (/Enter the characters you see below/i.test(t)) return true;
  if (/Type the characters you see in this image/i.test(t)) return true;
  if (document.querySelector('form[action*="validateCaptcha"]')) return true;
  return false;
}

// ---- Amazon's Choice badge detection ----
// Detects ANY "Amazon's Choice" badge on the page (main product OR variant-specific).
function hasAmazonsChoice() {
  // 1) known selectors used by Amazon for the badge
  const sel = [
    '#acBadge_feature_div',
    '.ac-badge-wrapper',
    '.ac-badge-rectangle',
    '.ac-for-text',
    '.a-badge[data-a-badge-type="status"]',
    '[data-feature-name="acBadge"]',
    '[aria-label*="Amazon\'s Choice" i]',
    '[aria-label*="Amazons Choice" i]',
    'span.a-badge-label[aria-label*="Amazon" i]',
    'span[data-a-badge-color="sx-cardinal"]'
  ];
  for (const s of sel) {
    if (document.querySelector(s)) return true;
  }

  // 2) scan any element's aria-label for "Amazon's Choice"
  const ariaEls = document.querySelectorAll('[aria-label]');
  for (const el of ariaEls) {
    const al = el.getAttribute('aria-label') || '';
    if (/amazon.{0,3}s?\s*choice/i.test(al)) return true;
  }

  // 3) full-page text scan for "Amazon's Choice" (curly or straight quote, with/without 's)
  const bodyText = (document.body && document.body.innerText) || '';
  if (/amazon(?:['\u2019]?s)?\s+choice/i.test(bodyText)) return true;

  return false;
}

// ---- Best Seller badge detection ----
// Detects "#1 Best Seller" / "Best Seller" badge on the page (main product OR variant).
function hasBestSeller() {
  // 1) known selectors used by Amazon for the badge
  const sel = [
    '#zeitgeistBadge_feature_div',
    '.badge-wrapper[data-a-badge-type="status"]',
    '[aria-label*="Best Seller" i]',
    '.p13n-best-seller',
    'span.a-badge-label[aria-label*="Best" i]',
    '[data-feature-name="zeitgeistBadge"]'
  ];
  for (const s of sel) {
    const el = document.querySelector(s);
    if (el && /best\s*seller/i.test(el.innerText || el.getAttribute('aria-label') || '')) {
      return true;
    }
    // for zeitgeistBadge selectors that always mean best seller when present
    if (el && (s === '#zeitgeistBadge_feature_div' || s === '.p13n-best-seller')) {
      return true;
    }
  }

  // 2) fallback: scan page center for "#1 Best Seller" or "Best Seller" text
  const area = document.querySelector('#centerCol, #ppd, #dp-container, #dp') || document.body;
  if (area) {
    const t = area.innerText || '';
    // matches: "#1 Best Seller", "Best Seller in Eyeshadow", etc.
    if (/#\s*\d+\s*best\s*seller/i.test(t)) return true;
    if (/\bbest\s*seller\b\s+in\b/i.test(t)) return true;  // "Best Seller in <category>"
  }
  return false;
}

// ---- pack size > 2 detection ----
// Reject if product is "Pack of 3" or more (Pack of 1 / Pack of 2 are OK).
function hasPackOver2() {
  const zones = [];
  const title = document.querySelector('#productTitle, #title');
  if (title) zones.push(title.innerText);
  // selected size/variation swatch
  const sel = document.querySelector(
    '#variation_size_name .selection, #inline-twister-expanded-dimension-text-size_name, .swatchSelect'
  );
  if (sel) zones.push(sel.innerText);
  // any highlighted swatch button
  const active = document.querySelector('.a-button-selected .a-size-base, .swatch-list .a-button-selected');
  if (active) zones.push(active.innerText);

  for (const txt of zones) {
    if (!txt) continue;
    // match "Pack of 5", "pack of 12", "(Pack of 3)"
    const m = txt.match(/pack\s*of\s*(\d+)/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > 2) return true;
    }
    // match "5 Pack", "3-pack" style (NOT "count" — that's item count inside, not pack size)
    const m2 = txt.match(/(\d+)\s*[-\s]?pack\b/i);
    if (m2) {
      const n = parseInt(m2[1], 10);
      if (n > 2) return true;
    }
  }
  return false;
}

// ---- "bought in past month" ----
function hasBought() {
  const sel = [
    '#social-proofing-faceout-title',
    '#social-proofing-faceout-title-tk_bought',
    '#socialProofingAsinFaceout_feature_div',
    '[data-csa-c-content-id*="social-proofing"]',
    '#socialProofing_feature_div'
  ];
  for (const s of sel) {
    const el = document.querySelector(s);
    if (el && /bought/i.test(el.innerText)) return true;
  }
  // fallback: scan buy-box / center area text for "... bought in past month"
  const area = document.querySelector('#centerCol, #buybox, #ppd, #dp-container');
  if (area && /\bbought\b[\s\S]{0,25}\b(past month|month|week)\b/i.test(area.innerText)) return true;
  return false;
}

// ---- reviews present ----
function hasReviews() {
  const sel = [
    '#acrCustomerReviewText',
    '[data-hook="total-review-count"]',
    '#acrCustomerReviewLink',
    '[data-csa-c-content-id="acrLink-click-metrics"]'
  ];
  for (const s of sel) {
    const el = document.querySelector(s);
    if (el) {
      const num = (el.innerText.match(/[\d,]+/) || [])[0];
      if (num && parseInt(num.replace(/,/g, ''), 10) > 0) return true;
    }
  }
  // star rating widget present (e.g. "4.8 out of 5 stars")
  const star = document.querySelector('#averageCustomerReviews, [data-hook="rating-out-of-text"], .a-icon-star');
  if (star) {
    const link = document.querySelector('#acrCustomerReviewText, #acrCustomerReviewLink');
    if (link && /\d/.test(link.innerText)) return true;
  }
  return false;
}

// ---- price present ----
function hasPrice() {
  const sel = [
    '#corePrice_feature_div .a-price .a-offscreen',
    '#corePriceDisplay_desktop_feature_div .a-price .a-offscreen',
    '.a-price .a-offscreen',
    '#priceblock_ourprice',
    '#priceblock_dealprice'
  ];
  for (const s of sel) {
    const el = document.querySelector(s);
    if (el && /\d/.test(el.innerText)) return true;
  }
  return false;
}

// ---- Keepa: is ANY price line drawn on the graph canvas ----
function hasKeepaLine() {
  // Use the shared canvas finder — same selectors as keepaReady().
  // In Keepa's flot graph, there are TWO stacked canvases (flot-base + flot-overlay).
  // The price line is drawn on flot-base, the tooltip crosshair on flot-overlay.
  // We check ALL matching canvases and take whichever has the most colored pixels.
  const canvases = collectKeepaCanvases();
  if (!canvases.length) return false;

  let bestColored = 0;
  for (const c of canvases) {
    let img;
    try {
      const ctx = c.getContext('2d');
      img = ctx.getImageData(0, 0, c.width, c.height).data;
    } catch (e) {
      continue; // tainted canvas -> skip
    }

    let colored = 0;
    for (let i = 0; i < img.length; i += 4) {
      const r = img[i], g = img[i + 1], b = img[i + 2], a = img[i + 3];
      if (a < 40) continue;                 // transparent
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx - mn;
      if (mx > 245 && sat < 18) continue;   // white background
      if (sat < 45) continue;               // grey gridlines / axis / black text
      if (mn > 210) continue;               // very pale pastel fill
      colored++;
    }
    if (colored > bestColored) bestColored = colored;
  }

  // Lower threshold so a short/partial price line still counts.
  return bestColored > 60;
}

// Collect all candidate Keepa canvases (both flot-base and flot-overlay when present).
function collectKeepaCanvases() {
  // 1) Keepa's actual flot canvases
  const flot = document.querySelectorAll('canvas.flot-base, canvas.flot-overlay');
  if (flot.length) return Array.from(flot);

  // 2) Keepa graph container
  const container =
    document.querySelector('#priceHistory #graph') ||
    document.querySelector('#tabContentIFrame #graph') ||
    document.querySelector('#graph.graph') ||
    document.querySelector('#keepaContainer') ||
    document.querySelector('[id^="keepa"]') ||
    document.querySelector('.keepaGraph');
  if (container) {
    const cs = container.querySelectorAll('canvas');
    if (cs.length) return Array.from(cs);
  }

  // 3) fallback: any wide canvas anywhere on the page
  return Array.from(document.querySelectorAll('canvas'))
    .filter(c => c.width > 300 && c.height > 60);
}
