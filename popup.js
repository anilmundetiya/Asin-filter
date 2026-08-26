// ---------- popup.js ----------
const $ = id => document.getElementById(id);

// each file: { name, baseName, asins: [] }
let fileQueue = [];
let pastedAsins = [];

// ---- File upload ----
$('fileInp').addEventListener('change', async (e) => {
  const files = Array.from(e.target.files);
  if (!files.length) return;
  fileQueue = [];

  for (const file of files) {
    const asins = await parseFile(file);
    fileQueue.push({
      name: file.name,
      baseName: file.name.replace(/\.[^.]+$/, ''),
      asins
    });
  }
  renderFileList();
  const totalAsins = fileQueue.reduce((s, f) => s + f.asins.length, 0);
  $('dropTxt').textContent = `📂 ${fileQueue.length} file(s), ${totalAsins} ASIN(s)`;
  $('total').textContent = totalAsins;
});

async function parseFile(file) {
  const name = file.name.toLowerCase();
  try {
    if (name.endsWith('.txt') || name.endsWith('.csv')) {
      return extractAsins(await file.text());
    }
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array' });
    let all = '';
    wb.SheetNames.forEach(sn => {
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1 });
      rows.forEach(r => { all += ' ' + r.join(' '); });
    });
    return extractAsins(all);
  } catch (err) {
    return [];
  }
}

function extractAsins(text) {
  const found = text.match(/\b[A-Z0-9]{10}\b/g) || [];
  const clean = found.filter(a => /^[A-Z0-9]{10}$/.test(a) && /[0-9]/.test(a));
  return [...new Set(clean)];
}

function renderFileList() {
  const box = $('filelist');
  box.innerHTML = '';
  fileQueue.forEach((f, i) => {
    const d = document.createElement('div');
    d.className = 'fitem';
    d.id = 'fitem-' + i;
    d.innerHTML = `<span>${f.name}</span><span class="cnt">${f.asins.length}</span>`;
    box.appendChild(d);
  });
}

// ---- Paste textarea ----
$('pasteBox').addEventListener('input', () => {
  const txt = $('pasteBox').value;
  pastedAsins = extractAsins(txt);
  $('pasteCnt').textContent = pastedAsins.length
    ? `${pastedAsins.length} ASINs`
    : '';
});

$('clearPaste').addEventListener('click', () => {
  $('pasteBox').value = '';
  pastedAsins = [];
  $('pasteCnt').textContent = '';
});

// ---- Start buttons ----
$('startBtn').addEventListener('click', () => startRun(false));
$('startBoughtBtn').addEventListener('click', () => startRun(true));

$('stopBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'STOP' });
});

function startRun(boughtOnly) {
  const hasFile = fileQueue.length > 0;
  const hasPaste = pastedAsins.length > 0;

  if (!hasFile && !hasPaste) {
    showToast('Upload a file OR paste ASINs first', true);
    return;
  }
  if (hasFile && hasPaste) {
    showToast('Use file OR paste — not both. Clear one.', true);
    return;
  }

  let queue;
  if (hasFile) {
    queue = fileQueue;
  } else {
    // paste flow: single virtual entry
    queue = [{
      name: 'pasted',
      baseName: 'pasted',
      asins: pastedAsins
    }];
  }

  chrome.runtime.sendMessage({ type: 'START', queue, boughtOnly });
}

// ---- Toast ----
function showToast(msg, isError) {
  const t = $('toast');
  t.textContent = (isError ? '⚠ ' : '✅ ') + msg;
  t.className = isError ? 'show err' : 'show';
  setTimeout(() => { t.className = ''; }, 4500);
}

// ---- Live progress ----
let lastFinished = false;
function refresh() {
  chrome.storage.local.get(
    ['total','done','goodCount','rejCount','current','running','activeFileIdx','fileStatus','finished','finishedMsg'],
    (d) => {
      $('total').textContent = d.total || 0;
      $('done').textContent = d.done || 0;
      $('good').textContent = d.goodCount || 0;
      $('rej').textContent = d.rejCount || 0;
      const total = d.total || 0;
      $('bar').style.width = total ? ((d.done || 0) / total * 100) + '%' : '0%';
      if (d.current) $('cur').textContent = (d.running ? '▶ ' : '⏸ ') + d.current;

      if (d.fileStatus) {
        d.fileStatus.forEach((st, i) => {
          const el = $('fitem-' + i);
          if (!el) return;
          el.className = 'fitem' + (st === 'active' ? ' active' : st === 'done' ? ' done' : '');
        });
      }

      if (d.finished && !lastFinished) {
        showToast(d.finishedMsg || 'All done!');
      }
      lastFinished = !!d.finished;
    }
  );
}
setInterval(refresh, 500);
refresh();
