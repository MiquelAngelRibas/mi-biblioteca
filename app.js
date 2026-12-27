// Mi Biblioteca — Cliente directo Supabase + Google Books / Open Library + ReadEra (.bak) + Edge Function Gemini

const CFG = window.BIBLIOTECA_CONFIG || {};
const SB_URL = (CFG.SUPABASE_URL || '').replace(/\/$/, '');
const SB_KEY = CFG.SUPABASE_ANON_KEY || '';

const DEFAULT_STATUSES = ['leído', 'leyendo', 'NO leído', 'Abandonado', 'Consulta'];

let books = [];
let subrayadosByBook = {};
let audiosByBook = {};
let allGenres = [];
let activeFilter = 'reading';
let activeValue = '';
let viewMode = 'grid';

let currentBook = null;
let currentRating = 0;

let mediaRecorder = null;
let audioChunks = [];
let recordedB64 = null;
let recordedMime = 'audio/webm';

let brainRecorder = null;
let brainChunks = [];
let brainAudioB64 = null;
let brainAudioMime = 'audio/webm';

let pendingCoverBlob = null;
let pendingEpubFile = null;
let matchedExistingBook = null;

function sbHeaders(extra = {}) {
  return {
    apikey: SB_KEY,
    Authorization: `Bearer ${SB_KEY}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function sbFetch(path, options = {}) {
  const res = await fetch(`${SB_URL}${path}`, {
    ...options,
    headers: sbHeaders(options.headers || {}),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) {}
  if (!res.ok) {
    const detail = (json && (json.message || json.error || json.hint)) || text || `HTTP ${res.status}`;
    throw new Error(detail);
  }
  return json;
}

function normalizeKey(str) {
  return String(str || '')
    .replace(/\((?:spanish edition|english edition|z-library|epub|pdf|kindle edition)\)/gi, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

async function init() {
  const sub = document.getElementById('syncSubtitle');
  try {
    const [bookRows, subRows, audioRows] = await Promise.all([
      sbFetch('/rest/v1/libros?select=*&order=id.desc&limit=2000'),
      sbFetch('/rest/v1/libros_subrayados?select=*&order=position.asc,page.asc&limit=5000'),
      sbFetch('/rest/v1/libros_audios?select=*&order=orden.asc,id.asc&limit=5000').catch(() => []),
    ]);
    books = bookRows || [];
    subrayadosByBook = {};
    for (const s of (subRows || [])) {
      if (!subrayadosByBook[s.libro_id]) subrayadosByBook[s.libro_id] = [];
      subrayadosByBook[s.libro_id].push(s);
    }
    audiosByBook = {};
    for (const a of (audioRows || [])) {
      if (!audiosByBook[a.libro_id]) audiosByBook[a.libro_id] = [];
      audiosByBook[a.libro_id].push(a);
    }

    const gset = new Set();
    for (const b of books) {
      for (const g of (b.genres || [])) if (g) gset.add(g);
    }
    allGenres = Array.from(gset).sort((a, b) => a.localeCompare(b));

    sub.textContent = `${books.length} libros en Supabase · v2.4`;
    buildSidebar();
    updateStats();
    if (!applyUrlFilters()) {
      render();
    }
  } catch (err) {
    sub.textContent = 'Sin conexión con tabla libros';
    document.getElementById('contentArea').innerHTML = `
      <div class="brain-card">
        <h3 style="margin-top:0;">Falta inicializar el esquema en Supabase</h3>
        <p>Error: <code>${escapeHtml(err.message)}</code></p>
        <p>Ejecuta una sola vez <b>supabase-schema.sql</b> en el SQL Editor de tu proyecto Supabase y ejecuta <b>migrate_calibre.py</b> para volcar tus 465 libros.</p>
      </div>
    `;
  }
}

function buildSidebar() {
  document.getElementById('cAll').textContent = books.length;
  document.getElementById('cBigme').textContent = books.filter(b => b.in_bigme).length;
  document.getElementById('cReading').textContent = books.filter(b => (b.situacion || '').toLowerCase() === 'leyendo').length;
  document.getElementById('cRead').textContent = books.filter(b => b.is_read).length;
  document.getElementById('cUnread').textContent = books.filter(b => !b.is_read).length;
  document.getElementById('cTop').textContent = books.filter(b => b.rating_5 === 5).length;
  document.getElementById('cNotes').textContent = books.filter(
    b => (subrayadosByBook[b.id] && subrayadosByBook[b.id].length) || b.notas_html
  ).length;
  const cAudioEl = document.getElementById('cAudio');
  if (cAudioEl) {
    cAudioEl.textContent = books.filter(b => audiosByBook[b.id] && audiosByBook[b.id].length).length;
  }
  const cMB = document.getElementById('cStudyMB820');
  if (cMB) cMB.textContent = books.filter(b => matchesStudyShelf(b, 'MB-820')).length;
  const cAEF = document.getElementById('cStudyAEF');
  if (cAEF) cAEF.textContent = books.filter(b => matchesStudyShelf(b, 'UNED AEF')).length;

  const seriesMap = {};
  for (const b of books) if (b.series) seriesMap[b.series] = (seriesMap[b.series] || 0) + 1;
  const seriesEntries = Object.entries(seriesMap).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  document.getElementById('seriesNav').innerHTML = seriesEntries.length
    ? seriesEntries.map(([s, cnt]) => `
        <button class="nav-btn" onclick="setSubFilter('series', '${escapeAttr(s)}', '${escapeAttr(s)}', this)">
          <span title="${escapeHtml(s)}">${escapeHtml(s)}</span><span class="nav-count">${cnt}</span>
        </button>
      `).join('')
    : '<div style="font-size:12px;color:var(--muted);padding:6px 10px;">Sin series</div>';

  const years = {};
  for (const b of books) {
    if (b.read_date && b.read_date.length >= 4) {
      const y = b.read_date.slice(0, 4);
      years[y] = (years[y] || 0) + 1;
    }
  }
  document.getElementById('yearsNav').innerHTML = Object.entries(years)
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([y, cnt]) => `
      <button class="nav-btn" onclick="setSubFilter('year', '${y}', 'Leídos en ${y}', this)">
        <span>${y}</span><span class="nav-count">${cnt}</span>
      </button>
    `).join('');

  const genres = {};
  for (const b of books) for (const g of (b.genres || [])) genres[g] = (genres[g] || 0) + 1;
  document.getElementById('genresNav').innerHTML = Object.entries(genres)
    .sort((a, b) => b[1] - a[1])
    .map(([g, cnt]) => `
      <button class="nav-btn" onclick="setSubFilter('genre', '${escapeAttr(g)}', '${escapeAttr(g)}', this)">
        <span>${escapeHtml(g)}</span><span class="nav-count">${cnt}</span>
      </button>
    `).join('');
}

function updateStats() {
  const readCount = books.filter(b => b.is_read).length;
  const rated = books.filter(b => b.rating_5 > 0);
  const avg = rated.length ? (rated.reduce((s, b) => s + b.rating_5, 0) / rated.length).toFixed(1) : '—';
  document.getElementById('stTotal').textContent = books.length;
  document.getElementById('stRead').textContent = readCount;
  document.getElementById('stAvg').textContent = avg !== '—' ? `${avg} / 5` : '—';
}

function clearNavActive() {
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
}

function toggleMobileMenu(open) {
  const sb = document.getElementById('sidebarEl');
  const bd = document.getElementById('sidebarBackdrop');
  if (!sb || !bd) return;
  sb.classList.toggle('open', open);
  bd.classList.toggle('open', open);
}

function quickFilter(filter, title, btn) {
  document.querySelectorAll('.qpill').forEach(p => p.classList.remove('active'));
  if (btn) btn.classList.add('active');
  setFilter(filter, title, null);
}

function bottomNav(which) {
  document.getElementById('bnavLib')?.classList.toggle('active', which === 'lib');
  document.getElementById('bnavSeries')?.classList.toggle('active', which === 'series');
  document.getElementById('bnavBrain')?.classList.toggle('active-ia', which === 'brain');
  if (which === 'lib') {
    closeBrainView();
    toggleMobileMenu(false);
  } else if (which === 'series') {
    closeBrainView();
    toggleMobileMenu(true);
    const dets = document.querySelectorAll('details.nav-group');
    if (dets[1]) dets[1].open = true;
  } else if (which === 'brain') {
    toggleMobileMenu(false);
    openBrainView(null);
  }
}

function matchesStudyShelf(book, shelfName) {
  const normShelf = normalizeKey(shelfName);
  const hay = normalizeKey([
    book.title,
    book.series,
    book.ubicacion,
    ...(book.genres || []),
    ...(book.tags || []),
  ].join(' '));
  if (!normShelf) return false;
  if (normShelf === 'mb 820' || normShelf === 'mb820') {
    return hay.includes('mb 820') || hay.includes('mb820') || hay.includes('business central') || hay.includes('al language');
  }
  if (normShelf === 'uned aef' || normShelf === 'aef') {
    return hay.includes('uned aef') || hay.includes('estados financieros') || hay.includes('analisis de estados') || /\baef\b/.test(hay);
  }
  return hay.includes(normShelf);
}

function setStudyShelf(shelfName, btn, syncUrl = true) {
  closeBrainView();
  toggleMobileMenu(false);
  clearNavActive();
  if (btn && btn.classList.contains('nav-btn')) btn.classList.add('active');
  else {
    document.querySelectorAll('.nav-btn[data-shelf]').forEach(el => {
      if (normalizeKey(el.dataset.shelf) === normalizeKey(shelfName)) el.classList.add('active');
    });
  }
  document.querySelectorAll('.qpill').forEach(p => {
    p.classList.toggle('active', p.dataset.qshelf && normalizeKey(p.dataset.qshelf) === normalizeKey(shelfName));
  });
  activeFilter = 'shelf';
  activeValue = shelfName;
  const title = `Estudios · ${shelfName}`;
  document.getElementById('pageTitle').textContent = title;
  const mt = document.getElementById('mobileTitle');
  if (mt) mt.textContent = shelfName;
  document.getElementById('bnavLib')?.classList.add('active');
  document.getElementById('bnavBrain')?.classList.remove('active-ia');
  if (syncUrl && window.history && window.history.replaceState) {
    const url = new URL(window.location.href);
    url.searchParams.set('estanteria', shelfName);
    window.history.replaceState({}, '', url.toString());
  }
  render();
}

function applyUrlFilters() {
  const params = new URLSearchParams(window.location.search);
  const shelf = params.get('estanteria') || params.get('shelf');
  const genre = params.get('genero') || params.get('genre');
  const series = params.get('serie') || params.get('series');
  const q = params.get('q');
  if (q) {
    const box = document.getElementById('searchBox');
    if (box) box.value = q;
  }
  if (shelf) {
    setStudyShelf(shelf, null, false);
    return true;
  }
  if (genre) {
    setSubFilter('genre', genre, genre, null);
    return true;
  }
  if (series) {
    setSubFilter('series', series, series, null);
    return true;
  }
  if (q) {
    setFilter('all', `Búsqueda: ${q}`, null);
    return true;
  }
  return false;
}

function setFilter(filter, title, btn) {
  closeBrainView();
  toggleMobileMenu(false);
  clearNavActive();
  if (btn) btn.classList.add('active');
  document.querySelectorAll('.qpill').forEach(p => p.classList.toggle('active', p.dataset.qf === filter));
  activeFilter = filter;
  activeValue = '';
  document.getElementById('pageTitle').textContent = title;
  const mt = document.getElementById('mobileTitle');
  if (mt) mt.textContent = title;
  document.getElementById('bnavLib')?.classList.add('active');
  document.getElementById('bnavBrain')?.classList.remove('active-ia');
  if (window.history && window.history.replaceState && window.location.search) {
    const url = new URL(window.location.href);
    url.searchParams.delete('estanteria');
    url.searchParams.delete('shelf');
    window.history.replaceState({}, '', url.toString());
  }
  render();
}

function setSubFilter(type, value, title, btn) {
  closeBrainView();
  toggleMobileMenu(false);
  clearNavActive();
  if (btn) btn.classList.add('active');
  document.querySelectorAll('.qpill').forEach(p => p.classList.remove('active'));
  activeFilter = type;
  activeValue = value;
  if (type === 'series') document.getElementById('sortSelect').value = 'series';
  document.getElementById('pageTitle').textContent = title;
  const mt = document.getElementById('mobileTitle');
  if (mt) mt.textContent = title;
  render();
}

function setView(mode) {
  viewMode = mode;
  document.getElementById('btnGrid').classList.toggle('active', mode === 'grid');
  document.getElementById('btnList').classList.toggle('active', mode === 'list');
  render();
}

function openBrainView(btn) {
  clearNavActive();
  if (btn) btn.classList.add('active');
  document.getElementById('librarySection').classList.add('hidden');
  document.getElementById('brainSection').classList.remove('hidden');
}

function closeBrainView() {
  document.getElementById('brainSection').classList.add('hidden');
  document.getElementById('librarySection').classList.remove('hidden');
}

function getFilteredBooks() {
  const q = (document.getElementById('searchBox').value || '').toLowerCase().trim();
  let list = books.filter(b => {
    const cits = subrayadosByBook[b.id] || [];
    if (activeFilter === 'bigme' && !b.in_bigme) return false;
    if (activeFilter === 'reading' && (b.situacion || '').toLowerCase() !== 'leyendo') return false;
    if (activeFilter === 'read' && !b.is_read) return false;
    if (activeFilter === 'unread' && b.is_read) return false;
    if (activeFilter === 'top' && b.rating_5 !== 5) return false;
    if (activeFilter === 'notes' && !cits.length && !b.notas_html) return false;
    if (activeFilter === 'audio' && !(audiosByBook[b.id] && audiosByBook[b.id].length)) return false;
    if (activeFilter === 'shelf' && !matchesStudyShelf(b, activeValue)) return false;
    if (activeFilter === 'series' && b.series !== activeValue) return false;
    if (activeFilter === 'genre' && !(b.genres || []).includes(activeValue)) return false;
    if (activeFilter === 'year' && !(b.read_date || '').startsWith(activeValue)) return false;
    if (q) {
      const hay = `${b.title} ${b.authors} ${b.series || ''} ${(b.genres || []).join(' ')} ${b.opinion || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sortBy = document.getElementById('sortSelect').value;
  list.sort((a, b) => {
    if (sortBy === 'series') {
      return (a.series || 'zzz').localeCompare(b.series || 'zzz')
        || ((a.series_index || 0) - (b.series_index || 0))
        || a.title.localeCompare(b.title);
    }
    if (sortBy === 'date') return (b.read_date || '').localeCompare(a.read_date || '') || (b.rating_5 - a.rating_5);
    if (sortBy === 'rating') return (b.rating_5 - a.rating_5) || a.title.localeCompare(b.title);
    if (sortBy === 'author') return (a.authors || '').localeCompare(b.authors || '');
    return a.title.localeCompare(b.title);
  });
  return list;
}

function bookThicknessPx(b) {
  const p = b.pages || 0;
  if (p >= 600) return 18;
  if (p >= 350) return 14;
  if (p >= 180) return 11;
  return 12;
}

function render() {
  const list = getFilteredBooks();
  document.getElementById('stShown').textContent = list.length;
  const area = document.getElementById('contentArea');

  if (!list.length) {
    if (activeFilter === 'reading') {
      area.innerHTML = `
        <div class="stat-card" style="padding:26px;text-align:center;">
          <div style="font-weight:700;margin-bottom:8px;">Todavía no tienes libros marcados como «leyendo»</div>
          <div style="font-size:14px;color:var(--muted);margin-bottom:14px;">Abre tus libros actuales y cambia su Situación a <b>leyendo</b> para tenerlos aquí siempre a mano al abrir la app.</div>
          <button class="btn btn-accent" onclick="quickFilter('all', 'Todos los libros', document.querySelector('[data-qf=all]'))">Ver todos los libros</button>
        </div>`;
    } else if (activeFilter === 'shelf') {
      area.innerHTML = `
        <div class="stat-card" style="padding:26px;text-align:center;">
          <div style="font-weight:700;margin-bottom:8px;">Estantería de estudios «${escapeHtml(activeValue)}» vacía todavía</div>
          <div style="font-size:14px;color:var(--muted);margin-bottom:14px;">Sube tus EPUBs/PDFs con <b>+ Añadir / Completar</b> y pon <b>${escapeHtml(activeValue)}</b> en Géneros, Serie o Título para verlos aquí en 1 clic.</div>
          <button class="btn btn-accent" onclick="openAddModal()">+ Añadir material de ${escapeHtml(activeValue)}</button>
        </div>`;
    } else {
      area.innerHTML = '<div class="stat-card" style="padding:26px;text-align:center;color:var(--muted);">No hay libros que coincidan con este filtro.</div>';
    }
    return;
  }

  if (viewMode === 'grid') {
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const b of list) {
      const tile = document.createElement('div');
      tile.className = 'book-tile';
      tile.onclick = () => openDrawer(b);
      const pill = b.is_read
        ? '<span class="cover-pill read">Leído</span>'
        : (b.in_bigme ? '<span class="cover-pill">Bigme</span>' : '');
      const volBadge = (b.series && b.series_index)
        ? `<span class="series-badge">#${b.series_index}</span>`
        : '';
      const coverInner = b.cover_url
        ? `<img src="${escapeHtml(b.cover_url)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=\\'cover-fallback\\'>${escapeAttr(escapeHtml(b.title))}</div>'" />`
        : `<div class="cover-fallback">${escapeHtml(b.title)}</div>`;
      const stars = b.rating_5 ? '★'.repeat(b.rating_5) + '☆'.repeat(5 - b.rating_5) : '';
      tile.innerHTML = `
        <div class="book-3d" style="--thickness:${bookThicknessPx(b)}px;">
          <div class="book-front">${coverInner}${pill}${volBadge}</div>
          <div class="book-pages-right"></div>
          <div class="book-pages-bottom"></div>
        </div>
        <div class="tile-title">${escapeHtml(b.title)}</div>
        <div class="tile-author">${escapeHtml(b.authors || 'Autor desconocido')}</div>
        ${stars ? `<div class="tile-stars">${stars}</div>` : ''}
      `;
      grid.appendChild(tile);
    }
    area.innerHTML = '';
    area.appendChild(grid);
  } else {
    const wrap = document.createElement('div');
    wrap.className = 'list-view';
    for (const b of list) {
      const row = document.createElement('div');
      row.className = 'list-row';
      row.onclick = () => openDrawer(b);
      const thumb = b.cover_url
        ? `<img class="list-thumb" src="${escapeHtml(b.cover_url)}" loading="lazy" alt="" />`
        : '<div class="list-thumb"></div>';
      const stars = b.rating_5 ? `<span style="color:var(--gold);">${'★'.repeat(b.rating_5)}</span>` : '<span style="color:var(--muted);">—</span>';
      row.innerHTML = `
        ${thumb}
        <div>
          <div style="font-weight:700;font-size:15px;">${escapeHtml(b.title)}</div>
          <div style="font-size:13px;color:var(--muted);">${escapeHtml(b.authors || '')}${b.series ? ` · ${escapeHtml(b.series)} #${b.series_index || ''}` : ''}</div>
        </div>
        <div class="hide-sm">${(b.genres || []).map(g => `<span class="tag-pill">${escapeHtml(g)}</span>`).join(' ')}</div>
        <div class="hide-sm">${b.situacion ? `<span class="tag-pill ${b.is_read ? 'read' : ''}">${escapeHtml(b.situacion)}</span>` : ''}</div>
        <div>${stars}</div>
        <div class="hide-sm" style="font-size:13px;color:var(--muted);">${escapeHtml(b.read_date || '')}</div>
      `;
      wrap.appendChild(row);
    }
    area.innerHTML = '';
    area.appendChild(wrap);
  }
}

// ---------- PANEL LATERAL (FICHA INTERACTIVA) ----------

function openDrawer(b) {
  currentBook = b;
  currentRating = b.rating_5 || 0;
  recordedB64 = null;
  document.getElementById('drAudioMsg').textContent = '';
  document.getElementById('drStatus').classList.add('hidden');

  const cover = document.getElementById('drCover');
  if (b.cover_url) { cover.src = b.cover_url; cover.style.display = 'block'; }
  else { cover.style.display = 'none'; }

  document.getElementById('drTitle').textContent = b.title;
  document.getElementById('drAuthor').textContent = b.authors || 'Autor desconocido';

  // Sinopsis compacta difuminada
  const synWrap = document.getElementById('drSynopsisWrap');
  const synEl = document.getElementById('drSynopsis');
  const synBtn = document.getElementById('drSynopsisBtn');
  const cleanSyn = stripHtmlTags(b.sinopsis || '');
  if (cleanSyn) {
    synEl.textContent = cleanSyn;
    synEl.className = 'synopsis-text collapsed';
    synBtn.textContent = 'Ver sinopsis completa ›';
    synWrap.classList.remove('hidden');
  } else {
    synWrap.classList.add('hidden');
  }

  const badges = [];
  if (b.series) badges.push(`<span class="tag-pill">${escapeHtml(b.series)}${b.series_index ? ' #' + b.series_index : ''}</span>`);
  if (b.pages) badges.push(`<span class="tag-pill">${b.pages} págs.</span>`);
  if (b.formato && b.formato.length) badges.push(`<span class="tag-pill">${escapeHtml(b.formato.join(', '))}</span>`);
  document.getElementById('drBadges').innerHTML = badges.join('');

  // Mostrar botón nativo "Leer en ReadEra" cuando corre dentro de MiBiblioteca.apk en Android/Bigme
  const reBtn = document.getElementById('drReadEraBtn');
  if (reBtn) {
    reBtn.classList.toggle('hidden', !(window.BigmeNative && typeof window.BigmeNative.openInReadEra === 'function'));
  }

  const sitSel = document.getElementById('drSituacion');
  sitSel.innerHTML = '<option value="">Sin definir</option>' +
    DEFAULT_STATUSES.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  sitSel.value = b.situacion || '';

  const genSel = document.getElementById('drGenero');
  genSel.innerHTML = '<option value="">Sin género / sugerir con IA</option>' +
    allGenres.map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
  genSel.value = (b.genres && b.genres[0]) || '';

  document.getElementById('drDate').value = b.read_date || '';
  document.getElementById('drUbicacion').value = b.ubicacion || '';
  document.getElementById('drDriveInput').value = b.epub_drive_url || '';
  syncDriveButton();
  document.getElementById('drOpinion').value = b.opinion || '';
  renderDrStars();
  renderDrAi(b.ai_key_ideas, b.ai_connections);
  toggleAddAudioForm(false);
  renderBookAudios(b.id);

  const cits = subrayadosByBook[b.id] || [];
  const notesEl = document.getElementById('drNotes');
  if (cits.length) {
    notesEl.innerHTML = cits.map(c => `
      <div class="quote-card">
        ${c.page ? `<b>[p. ${c.page}]</b> ` : ''}«${escapeHtml(c.quote_text)}»
        ${c.user_note ? `<div style="font-family:sans-serif;font-size:13px;color:var(--accent);margin-top:6px;font-weight:700;">Nota: ${escapeHtml(c.user_note)}</div>` : ''}
      </div>
    `).join('');
  } else if (b.notas_html) {
    notesEl.innerHTML = b.notas_html;
  } else {
    notesEl.innerHTML = '<span style="color:var(--muted);font-size:14px;">Sin subrayados ni notas registradas.</span>';
  }

  document.getElementById('drawerOverlay').classList.remove('hidden');
}

function closeDrawer() {
  document.getElementById('drawerOverlay').classList.add('hidden');
}

function openCurrentInReadEra() {
  if (!currentBook) return;
  if (window.BigmeNative && typeof window.BigmeNative.openInReadEra === 'function') {
    window.BigmeNative.openInReadEra(
      currentBook.title || '',
      currentBook.authors || '',
      currentBook.epub_drive_url || ''
    );
  }
}

function stripHtmlTags(html) {
  if (!html) return '';
  const tmp = document.createElement('div');
  tmp.innerHTML = html;
  return (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
}

function toggleSynopsis() {
  const el = document.getElementById('drSynopsis');
  const btn = document.getElementById('drSynopsisBtn');
  const isCollapsed = el.classList.contains('collapsed');
  el.classList.toggle('collapsed', !isCollapsed);
  el.classList.toggle('expanded', isCollapsed);
  btn.textContent = isCollapsed ? 'Ocultar sinopsis ‹' : 'Ver sinopsis completa ›';
}

function syncDriveButton() {
  const url = (document.getElementById('drDriveInput').value || '').trim();
  const inlineBtn = document.getElementById('drDriveBtnInline');
  if (url && /^https?:\/\//i.test(url)) {
    inlineBtn.href = url;
    inlineBtn.classList.remove('hidden');
  } else {
    inlineBtn.classList.add('hidden');
  }
}

function onDrSituacionChange() {
  const sit = document.getElementById('drSituacion').value;
  const d = document.getElementById('drDate');
  if (sit.toLowerCase() === 'leído' && !d.value) d.value = new Date().toISOString().slice(0, 10);
}

function renderDrStars() {
  const el = document.getElementById('drStars');
  el.innerHTML = '';
  for (let i = 1; i <= 5; i++) {
    const btn = document.createElement('button');
    btn.className = 'dr-star' + (i <= currentRating ? ' active' : '');
    btn.textContent = i <= currentRating ? '★' : '☆';
    btn.onclick = () => { currentRating = (currentRating === i ? 0 : i); renderDrStars(); };
    el.appendChild(btn);
  }
}

function renderDrAi(ideas, conns) {
  const sec = document.getElementById('drAiSec');
  const body = document.getElementById('drAiBody');
  const hasIdeas = Array.isArray(ideas) && ideas.length > 0;
  const hasConns = Array.isArray(conns) && conns.length > 0;
  if (!hasIdeas && !hasConns) {
    sec.classList.add('hidden');
    return;
  }
  sec.classList.remove('hidden');
  body.innerHTML = `
    ${hasIdeas ? `<div style="font-weight:700;margin-bottom:4px;">Ideas clave</div><ul style="margin:0 0 10px;">${ideas.map(i => `<li>${escapeHtml(i)}</li>`).join('')}</ul>` : ''}
    ${hasConns ? `<div style="font-weight:700;margin-bottom:4px;">Conexiones con otros libros</div><ul style="margin:0;">${conns.map(c => `<li><b>${escapeHtml(c.book || '')}:</b> ${escapeHtml(c.connection || '')}</li>`).join('')}</ul>` : ''}
  `;
}

async function toggleRec() {
  const btn = document.getElementById('drBtnRec');
  const msg = document.getElementById('drAudioMsg');
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    btn.className = 'btn';
    btn.textContent = 'Grabar voz';
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioChunks = [];
    mediaRecorder = new MediaRecorder(stream);
    recordedMime = mediaRecorder.mimeType || 'audio/webm';
    mediaRecorder.ondataavailable = e => { if (e.data.size > 0) audioChunks.push(e.data); };
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(audioChunks, { type: recordedMime });
      recordedB64 = await blobToBase64(blob);
      msg.textContent = `Audio listo (${Math.round(blob.size / 1024)} KB). Pulsa «Procesar con IA».`;
    };
    mediaRecorder.start();
    btn.className = 'btn btn-rec';
    btn.textContent = 'Detener grabación';
    msg.textContent = 'Grabando...';
  } catch (err) {
    msg.textContent = 'Usa «Grabar (Android)» o el micrófono del teclado.';
  }
}

async function handleNativeRec(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  recordedMime = file.type || 'audio/mp4';
  recordedB64 = await blobToBase64(file);
  document.getElementById('drAudioMsg').textContent = `Audio cargado (${Math.round(file.size / 1024)} KB).`;
}

async function saveDrawer(useAi) {
  if (!currentBook) return;
  const st = document.getElementById('drStatus');
  const btnAi = document.getElementById('drBtnAi');
  const btnSave = document.getElementById('drBtnSave');
  btnAi.disabled = true;
  btnSave.disabled = true;
  st.className = 'status-banner';
  st.classList.remove('hidden');

  let situacion = document.getElementById('drSituacion').value;
  let readDate = document.getElementById('drDate').value || null;
  let chosenGenre = document.getElementById('drGenero').value;
  let genres = chosenGenre ? [chosenGenre] : (currentBook.genres || []);
  let opinion = document.getElementById('drOpinion').value.trim();
  let rating_5 = currentRating;
  let ai_key_ideas = currentBook.ai_key_ideas || [];
  let ai_connections = currentBook.ai_connections || [];
  let voice_transcript = currentBook.voice_transcript || '';
  let tags = currentBook.tags || [];

  try {
    if (useAi) {
      if (!opinion && !recordedB64) {
        throw new Error('Graba una nota de voz o escribe/dicta tu opinión primero.');
      }
      st.textContent = 'Procesando con Gemini (opinión, género y conexiones con tus otros libros)...';

      const cits = subrayadosByBook[currentBook.id] || [];
      const citations_text = cits.slice(0, 40).map(
        c => `- [p.${c.page || '?'}] «${c.quote_text}»` + (c.user_note ? ` (Nota: ${c.user_note})` : '')
      ).join('\n');

      const other_context = books
        .filter(b => b.id !== currentBook.id && (b.opinion || (subrayadosByBook[b.id] && subrayadosByBook[b.id].length)))
        .slice(0, 20)
        .map(b => {
          const bc = (subrayadosByBook[b.id] || []).slice(0, 5).map(c => `  > ${c.quote_text}`).join('\n');
          return `=== ${b.title} (${b.authors}) ===\nOpinión: ${(b.opinion || '').slice(0, 450)}\n${bc}`;
        })
        .join('\n\n');

      const aiResp = await sbFetch('/functions/v1/libros-ia', {
        method: 'POST',
        body: JSON.stringify({
          action: 'review',
          title: currentBook.title,
          authors: currentBook.authors,
          rating_5,
          situacion,
          genres,
          text_opinion: opinion,
          audio_base64: recordedB64,
          audio_mime: recordedMime,
          citations_text,
          other_context,
          calibre_genres: allGenres,
        }),
      });

      const rev = aiResp.review || {};
      if (rev.summary) opinion = rev.summary;
      if (rev.rating_5) rating_5 = Number(rev.rating_5);
      if (rev.situacion) situacion = rev.situacion;
      if (Array.isArray(rev.genres) && rev.genres.length) genres = rev.genres;
      if (Array.isArray(rev.key_ideas)) ai_key_ideas = rev.key_ideas;
      if (Array.isArray(rev.connections)) ai_connections = rev.connections;
      if (rev.transcript) voice_transcript = rev.transcript;
      if (Array.isArray(rev.tags)) tags = Array.from(new Set([...tags, ...rev.tags]));
    }

    if (situacion.toLowerCase() === 'leído' && !readDate) {
      readDate = new Date().toISOString().slice(0, 10);
    }

    st.textContent = 'Guardando en Supabase...';
    const patch = {
      situacion,
      is_read: situacion.toLowerCase() === 'leído',
      read_date: readDate,
      genres,
      rating_5,
      opinion,
      ubicacion: document.getElementById('drUbicacion').value.trim(),
      epub_drive_url: document.getElementById('drDriveInput').value.trim(),
      tags,
      ai_key_ideas,
      ai_connections,
      voice_transcript,
    };

    const updated = await sbFetch(`/rest/v1/libros?id=eq.${currentBook.id}`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(patch),
    });

    if (updated && updated[0]) {
      const idx = books.findIndex(b => b.id === currentBook.id);
      if (idx >= 0) books[idx] = updated[0];
      currentBook = updated[0];
    }

    document.getElementById('drOpinion').value = opinion;
    document.getElementById('drSituacion').value = situacion;
    document.getElementById('drDate').value = readDate || '';
    if (genres[0]) document.getElementById('drGenero').value = genres[0];
    currentRating = rating_5;
    renderDrStars();
    renderDrAi(ai_key_ideas, ai_connections);
    buildSidebar();
    updateStats();
    render();

    st.className = 'status-banner ok';
    st.textContent = 'Guardado en tiempo real en Supabase.';
  } catch (err) {
    st.className = 'status-banner err';
    st.textContent = 'Error: ' + err.message;
  } finally {
    btnAi.disabled = false;
    btnSave.disabled = false;
  }
}

async function deleteCurrentBook() {
  if (!currentBook) return;
  if (!confirm(`¿Eliminar "${currentBook.title}" de tu biblioteca en Supabase?`)) return;
  try {
    await sbFetch(`/rest/v1/libros?id=eq.${currentBook.id}`, { method: 'DELETE' });
    books = books.filter(b => b.id !== currentBook.id);
    closeDrawer();
    buildSidebar();
    updateStats();
    render();
  } catch (err) {
    alert('Error al eliminar: ' + err.message);
  }
}

// ---------- MODAL + AÑADIR LIBRO (Google Books + Open Library + EPUB) ----------

function openAddModal() {
  pendingCoverBlob = null;
  pendingEpubFile = null;
  matchedExistingBook = null;
  document.getElementById('addStatus').classList.add('hidden');
  document.getElementById('addMergeNotice').classList.add('hidden');
  document.getElementById('metaResults').innerHTML = '';
  const epubSt = document.getElementById('epubStatus');
  epubSt.classList.add('hidden');
  epubSt.textContent = '';
  const epubInp = document.getElementById('epubFileInput');
  if (epubInp) epubInp.value = '';
  for (const id of ['metaQuery', 'addTitle', 'addAuthor', 'addSeries', 'addSeriesIdx', 'addPages', 'addIsbn', 'addSynopsis', 'addCoverUrl', 'addDriveUrl']) {
    document.getElementById(id).value = '';
  }
  document.getElementById('addUbicacion').value = 'Digital';
  document.getElementById('addCoverPreview').classList.add('hidden');
  document.getElementById('btnAddSave').textContent = 'Guardar libro en Supabase';

  const gSel = document.getElementById('addGenero');
  gSel.innerHTML = '<option value="">Sin género</option>' +
    allGenres.map(g => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
  const sSel = document.getElementById('addSituacion');
  sSel.innerHTML = DEFAULT_STATUSES.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  sSel.value = 'NO leído';

  setAddTab('search');
  document.getElementById('addOverlay').classList.remove('hidden');
}

function closeAddModal() {
  document.getElementById('addOverlay').classList.add('hidden');
}

function checkExistingBookMatch() {
  const title = (document.getElementById('addTitle').value || '').trim();
  const notice = document.getElementById('addMergeNotice');
  const btn = document.getElementById('btnAddSave');
  if (!title) {
    matchedExistingBook = null;
    notice.classList.add('hidden');
    btn.textContent = 'Guardar libro en Supabase';
    return null;
  }
  const baseKey = s => normalizeKey(String(s || '').split(/[:_(]/)[0]);
  const nk = normalizeKey(title);
  const bkNew = baseKey(title);
  const found = books.find(b => {
    const bk = normalizeKey(b.title);
    const bkBase = baseKey(b.title);
    return bk === nk || (bkNew.length >= 5 && bkBase === bkNew);
  }) || null;

  matchedExistingBook = found;
  if (found) {
    const missing = [];
    if (!found.cover_url) missing.push('portada');
    if (!found.sinopsis) missing.push('sinopsis');
    if (!found.epub_drive_url) missing.push('EPUB en Drive');
    if (!found.pages) missing.push('páginas');
    if (!found.isbn) missing.push('ISBN');
    notice.classList.remove('hidden');
    notice.textContent = `Ya existe "${found.title}" en tu biblioteca. Al guardar, solo completará lo que falte${missing.length ? ' (' + missing.join(', ') + ')' : ''} sin tocar tu opinión ni tus notas.`;
    btn.textContent = 'Completar ficha existente';
  } else {
    notice.classList.add('hidden');
    btn.textContent = 'Guardar libro nuevo en Supabase';
  }
  return found;
}

function setAddTab(tab) {
  document.getElementById('tabAddSearch').classList.toggle('active', tab === 'search');
  document.getElementById('tabAddEpub').classList.toggle('active', tab === 'epub');
  document.getElementById('addSearchPane').classList.toggle('hidden', tab !== 'search');
  document.getElementById('addEpubPane').classList.toggle('hidden', tab !== 'epub');
}

async function searchMetadata() {
  const q = document.getElementById('metaQuery').value.trim();
  const box = document.getElementById('metaResults');
  if (!q) return;
  box.innerHTML = '<div style="margin-top:8px;font-size:13px;color:var(--muted);">Buscando en Apple Books y Open Library...</div>';

  const isIsbn = /^[\dX-]{10,17}$/i.test(q.replace(/\s+/g, ''));
  const cleanIsbn = q.replace(/[^0-9X]/gi, '');
  const results = [];

  // 1. Apple Books España (excelente cobertura en español, portadas HD y CORS abierto)
  try {
    const appleUrl = isIsbn
      ? `https://itunes.apple.com/lookup?isbn=${encodeURIComponent(cleanIsbn)}&country=es`
      : `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=ebook&country=es&limit=6`;
    const aRes = await fetch(appleUrl);
    if (aRes.ok) {
      const aData = await aRes.json();
      for (const item of (aData.results || [])) {
        if (!item.trackName) continue;
        const cover = (item.artworkUrl100 || item.artworkUrl60 || '')
          .replace(/100x100bb/g, '400x600bb')
          .replace(/60x60bb/g, '400x600bb');
        results.push({
          source: 'Apple Books',
          title: item.trackName || '',
          authors: item.artistName || '',
          pages: '',
          isbn: isIsbn ? cleanIsbn : '',
          cover,
          sinopsis: (item.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
        });
      }
    }
  } catch (_) {}

  // 2. Open Library (respaldo gratuito para libros en papel / ISBNs)
  if (results.length < 4) {
    try {
      const olUrl = isIsbn
        ? `https://openlibrary.org/search.json?isbn=${encodeURIComponent(cleanIsbn)}&limit=4`
        : `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=4`;
      const oRes = await fetch(olUrl);
      if (oRes.ok) {
        const oData = await oRes.json();
        for (const d of (oData.docs || [])) {
          const cover = d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '';
          results.push({
            source: 'Open Library',
            title: d.title || '',
            authors: (d.author_name || []).join(', '),
            pages: d.number_of_pages_median || '',
            isbn: (d.isbn && d.isbn[0]) || (isIsbn ? cleanIsbn : ''),
            cover,
            sinopsis: '',
          });
        }
      }
    } catch (_) {}
  }

  // 3. Google Books (tercer respaldo si responde 200)
  if (results.length < 3) {
    try {
      const gQuery = isIsbn ? `isbn:${cleanIsbn}` : q;
      const gRes = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(gQuery)}&maxResults=4`);
      if (gRes.ok) {
        const gData = await gRes.json();
        for (const item of (gData.items || [])) {
          const vi = item.volumeInfo || {};
          const img = (vi.imageLinks && (vi.imageLinks.thumbnail || vi.imageLinks.smallThumbnail) || '').replace(/^http:/, 'https:');
          const isbnObj = (vi.industryIdentifiers || []).find(i => i.type === 'ISBN_13') || (vi.industryIdentifiers || [])[0];
          results.push({
            source: 'Google Books',
            title: vi.title || '',
            authors: (vi.authors || []).join(', '),
            pages: vi.pageCount || '',
            isbn: isbnObj ? isbnObj.identifier : '',
            cover: img,
            sinopsis: vi.description || '',
          });
        }
      }
    } catch (_) {}
  }

  if (!results.length) {
    box.innerHTML = '<div style="margin-top:8px;font-size:13px;color:var(--muted);">No se encontraron coincidencias. Puedes rellenar los datos a mano abajo.</div>';
    return;
  }

  box.innerHTML = '';
  for (const r of results.slice(0, 5)) {
    const div = document.createElement('div');
    div.className = 'meta-result';
    div.onclick = () => {
      document.getElementById('addTitle').value = r.title;
      document.getElementById('addAuthor').value = r.authors;
      document.getElementById('addPages').value = r.pages || '';
      document.getElementById('addIsbn').value = r.isbn || '';
      document.getElementById('addSynopsis').value = r.sinopsis || '';
      document.getElementById('addCoverUrl').value = r.cover || '';
      pendingCoverBlob = null;
      updateAddCoverPreview();
      checkExistingBookMatch();
      box.innerHTML = `<div style="margin-top:6px;font-size:13px;color:var(--green);font-weight:700;">Datos cargados desde ${r.source}.</div>`;
    };
    div.innerHTML = `
      ${r.cover ? `<img class="meta-thumb" src="${escapeHtml(r.cover)}" alt="" />` : '<div class="meta-thumb"></div>'}
      <div style="flex:1;min-width:0;">
        <div style="font-weight:700;font-size:14px;">${escapeHtml(r.title)}</div>
        <div style="font-size:12.5px;color:var(--muted);">${escapeHtml(r.authors || 'Autor desconocido')} · ${r.source}</div>
      </div>
    `;
    box.appendChild(div);
  }
}

async function handleEpubFile(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;
  const st = document.getElementById('epubStatus');
  st.className = 'status-banner';
  st.classList.remove('hidden');
  st.textContent = `Leyendo "${file.name}"...`;
  try {
    if (typeof JSZip === 'undefined') {
      throw new Error('No se cargó la librería JSZip. Recarga la página con Wi-Fi.');
    }
    // Leer los bytes en memoria ANTES de limpiar input.value (Android revoca el File handle al limpiar input.value)
    const arrayBuf = await file.arrayBuffer();
    pendingEpubFile = new Blob([arrayBuf], { type: file.type || 'application/epub+zip' });
    const zip = await JSZip.loadAsync(arrayBuf);
    const containerEntry = zip.file('META-INF/container.xml');
    if (!containerEntry) throw new Error('El archivo seleccionado no parece un EPUB válido.');
    const containerXml = await containerEntry.async('string');
    const opfMatch = containerXml.match(/full-path="([^"]+)"/);
    if (!opfMatch) throw new Error('No se encontró el archivo OPF en el EPUB.');
    const opfPath = opfMatch[1];
    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const opfText = await zip.file(opfPath).async('string');
    const doc = new DOMParser().parseFromString(opfText, 'application/xml');

    const title = (doc.getElementsByTagNameNS('*', 'title')[0]?.textContent || file.name.replace(/\.epub$/i, '')).trim();
    const creator = (doc.getElementsByTagNameNS('*', 'creator')[0]?.textContent || '').trim();
    const descRaw = (doc.getElementsByTagNameNS('*', 'description')[0]?.textContent || '').trim();
    document.getElementById('addTitle').value = title;
    document.getElementById('addAuthor').value = creator;
    if (descRaw) document.getElementById('addSynopsis').value = stripHtmlTags(descRaw);
    document.getElementById('addFormato').value = 'digital';
    checkExistingBookMatch();

    // Intentar extraer la imagen de portada del EPUB
    const items = Array.from(doc.getElementsByTagNameNS('*', 'item'));
    const coverItem = items.find(it => (it.getAttribute('properties') || '').includes('cover-image'))
      || items.find(it => /cover/i.test(it.getAttribute('id') || '') && /^image\//.test(it.getAttribute('media-type') || ''))
      || items.find(it => /cover/i.test(it.getAttribute('href') || '') && /^image\//.test(it.getAttribute('media-type') || ''));

    if (coverItem) {
      const coverHref = opfDir + decodeURIComponent(coverItem.getAttribute('href') || '');
      const coverEntry = zip.file(coverHref);
      if (coverEntry) {
        const blob = await coverEntry.async('blob');
        pendingCoverBlob = await resizeImageBlob(blob, 320, 480);
        const previewUrl = URL.createObjectURL(pendingCoverBlob);
        const img = document.getElementById('addCoverPreview');
        img.src = previewUrl;
        img.classList.remove('hidden');
      }
    }
    st.className = 'status-banner ok';
    st.textContent = `EPUB leído: "${title}". Revisa abajo y pulsa "Guardar libro en Supabase".`;
  } catch (err) {
    st.className = 'status-banner err';
    st.textContent = 'No se pudo leer el EPUB: ' + err.message;
  } finally {
    input.value = '';
  }
}

function resizeImageBlob(blob, maxW, maxH) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(maxW / img.width, maxH / img.height, 1);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(b => resolve(b), 'image/jpeg', 0.8);
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(blob);
  });
}

function updateAddCoverPreview() {
  const url = document.getElementById('addCoverUrl').value.trim();
  const img = document.getElementById('addCoverPreview');
  if (url) { img.src = url; img.classList.remove('hidden'); }
  else { img.classList.add('hidden'); }
}

async function createNewBook() {
  const title = document.getElementById('addTitle').value.trim();
  const st = document.getElementById('addStatus');
  const btn = document.getElementById('btnAddSave');
  if (!title) {
    st.className = 'status-banner err';
    st.classList.remove('hidden');
    st.textContent = 'El título es obligatorio.';
    return;
  }

  btn.disabled = true;
  st.className = 'status-banner';
  st.classList.remove('hidden');
  st.textContent = 'Guardando libro en Supabase...';

  try {
    let coverUrl = document.getElementById('addCoverUrl').value.trim();
    if (pendingCoverBlob && !coverUrl) {
      const fileName = `book_${Date.now()}.jpg`;
      const upRes = await fetch(`${SB_URL}/storage/v1/object/portadas-libros/${fileName}`, {
        method: 'POST',
        headers: {
          apikey: SB_KEY,
          Authorization: `Bearer ${SB_KEY}`,
          'Content-Type': 'image/jpeg',
          'x-upsert': 'true',
        },
        body: pendingCoverBlob,
      });
      if (upRes.ok) {
        coverUrl = `${SB_URL}/storage/v1/object/public/portadas-libros/${fileName}`;
      }
    }

    let driveUrl = document.getElementById('addDriveUrl').value.trim();
    const authorVal = document.getElementById('addAuthor').value.trim();
    let largeEpubNotice = '';
    if (pendingEpubFile && !driveUrl && CFG.DRIVE_UPLOADER_URL) {
      const sizeMbNum = pendingEpubFile.size / (1024 * 1024);
      const sizeMb = sizeMbNum.toFixed(2);
      const safeName = `${(authorVal.split(',')[0] || 'Libro').trim()} - ${title}.epub`;
      if (sizeMbNum > 12) {
        // Google Apps Script no admite archivos gigantes (>12 MB en base64 desde móvil/Bigme)
        driveUrl = `https://drive.google.com/drive/search?q=${encodeURIComponent(title)}`;
        largeEpubNotice = `Este EPUB pesa ${sizeMb} MB (más de 12 MB). Ficha guardada: súbelo directamente con la app de Google Drive a Biblioteca_Ebooks.`;
      } else {
        st.textContent = `Subiendo archivo .epub (${sizeMb} MB) a tu Google Drive...`;
        const b64 = await blobToBase64(pendingEpubFile);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 45000);
        try {
          const upDrive = await fetch(CFG.DRIVE_UPLOADER_URL, {
            method: 'POST',
            redirect: 'follow',
            signal: ctrl.signal,
            body: JSON.stringify({
              secret: CFG.DRIVE_UPLOADER_SECRET || '',
              fileName: safeName,
              author: authorVal || 'Varios',
              mimeType: pendingEpubFile.type || 'application/epub+zip',
              base64: b64,
            }),
          });
          const upData = await upDrive.json();
          if (!upData || !upData.ok || !upData.url) {
            throw new Error('Error subiendo EPUB a Google Drive: ' + (upData && upData.error ? upData.error : 'respuesta inválida'));
          }
          driveUrl = upData.url;
        } catch (upErr) {
          if (upErr && upErr.name === 'AbortError') {
            throw new Error('La subida a Google Drive tardó más de 45s (timeout). Inténtalo de nuevo.');
          }
          throw upErr;
        } finally {
          clearTimeout(timer);
        }
      }
    }

    const existing = checkExistingBookMatch();
    const synVal = document.getElementById('addSynopsis').value.trim();
    const seriesVal = document.getElementById('addSeries').value.trim();
    const seriesIdxVal = Number(document.getElementById('addSeriesIdx').value || 0);
    const pagesVal = Number(document.getElementById('addPages').value || 0);
    const isbnVal = document.getElementById('addIsbn').value.trim();
    const genVal = document.getElementById('addGenero').value;

    if (existing) {
      // Modo COMPLETAR: solo rellena los campos que faltaban en el libro existente
      const patch = {};
      if (!existing.authors && authorVal) patch.authors = authorVal;
      if (!existing.cover_url && coverUrl) patch.cover_url = coverUrl;
      if (!existing.sinopsis && synVal) patch.sinopsis = synVal;
      if (!existing.epub_drive_url && driveUrl) patch.epub_drive_url = driveUrl;
      if (!existing.pages && pagesVal) patch.pages = pagesVal;
      if (!existing.isbn && isbnVal) patch.isbn = isbnVal;
      if (!existing.series && seriesVal) {
        patch.series = seriesVal;
        if (seriesIdxVal) patch.series_index = seriesIdxVal;
      }
      if ((!existing.genres || !existing.genres.length) && genVal) patch.genres = [genVal];
      if (driveUrl) patch.in_bigme = true;

      if (Object.keys(patch).length > 0) {
        const updated = await sbFetch(`/rest/v1/libros?id=eq.${existing.id}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify(patch),
        });
        if (updated && updated[0]) {
          const idx = books.findIndex(b => b.id === existing.id);
          if (idx >= 0) books[idx] = updated[0];
        }
      }
    } else {
      const situacion = document.getElementById('addSituacion').value;
      const payload = {
        title,
        authors: authorVal,
        series: seriesVal,
        series_index: seriesIdxVal,
        pages: pagesVal,
        isbn: isbnVal,
        sinopsis: synVal,
        genres: genVal ? [genVal] : [],
        situacion,
        is_read: situacion.toLowerCase() === 'leído',
        read_date: situacion.toLowerCase() === 'leído' ? new Date().toISOString().slice(0, 10) : null,
        formato: [document.getElementById('addFormato').value],
        ubicacion: document.getElementById('addUbicacion').value.trim(),
        cover_url: coverUrl,
        epub_drive_url: driveUrl,
        in_bigme: document.getElementById('addFormato').value.includes('digital'),
      };

      const inserted = await sbFetch('/rest/v1/libros', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(payload),
      });
      if (inserted && inserted[0]) books.unshift(inserted[0]);
    }

    buildSidebar();
    updateStats();
    render();
    if (largeEpubNotice) {
      st.className = 'status-banner ok';
      st.textContent = largeEpubNotice;
    } else {
      closeAddModal();
    }
  } catch (err) {
    st.className = 'status-banner err';
    st.textContent = 'Error: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

// ---------- MODAL: IMPORTAR READERA (.bak) ----------

function openReaderaModal() {
  document.getElementById('readeraStatus').classList.add('hidden');
  document.getElementById('readeraOverlay').classList.remove('hidden');
}

function closeReaderaModal() {
  document.getElementById('readeraOverlay').classList.add('hidden');
}

async function handleReaderaBak(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  const st = document.getElementById('readeraStatus');
  st.className = 'status-banner';
  st.classList.remove('hidden');
  st.textContent = 'Leyendo copia de ReadEra...';

  try {
    const zip = await JSZip.loadAsync(file);
    const allDocs = [];
    for (const name of Object.keys(zip.files)) {
      if (/^docs_\d+\.json$/.test(name)) {
        const raw = JSON.parse(await zip.file(name).async('string'));
        if (Array.isArray(raw)) allDocs.push(...raw);
      }
    }

    const byKey = new Map();
    for (const b of books) byKey.set(normalizeKey(b.title), b);

    const subRows = [];
    let matchedBooks = 0;

    for (const d of allDocs) {
      const data = d.data || {};
      const title = (data.doc_title || data.doc_file_name_title || '').trim();
      if (!title) continue;
      const k = normalizeKey(title);
      const shortK = normalizeKey(title.split(/[:_]/)[0]);
      const match = byKey.get(k) || byKey.get(shortK);
      if (!match) continue;

      const cits = d.citations || [];
      const haveRead = Number(data.doc_have_read_time || 0) > 0;
      const ratingRaw = Number(data.doc_rating || 0);

      if (!cits.length && !haveRead && ratingRaw <= 0) continue;
      matchedBooks++;

      const patch = { in_bigme: true };
      if (haveRead) {
        patch.situacion = 'leído';
        patch.is_read = true;
        if (!match.read_date) {
          patch.read_date = new Date(Number(data.doc_have_read_time)).toISOString().slice(0, 10);
        }
      }
      if (ratingRaw >= 1 && ratingRaw <= 5) patch.rating_5 = ratingRaw;
      await sbFetch(`/rest/v1/libros?id=eq.${match.id}`, { method: 'PATCH', body: JSON.stringify(patch) });

      for (const c of cits) {
        if (!c.note_uri) continue;
        subRows.push({
          libro_id: match.id,
          note_uri: c.note_uri,
          page: c.note_page || null,
          position: Number(c.note_index || 0),
          quote_text: (c.note_body || '').trim(),
          user_note: (c.note_extra || '').trim(),
        });
      }
    }

    if (subRows.length) {
      await sbFetch('/rest/v1/libros_subrayados?on_conflict=note_uri', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify(subRows),
      });
    }

    await init();
    st.className = 'status-banner ok';
    st.textContent = `Importación completada.\nLibros actualizados: ${matchedBooks}\nSubrayados sincronizados: ${subRows.length}`;
  } catch (err) {
    st.className = 'status-banner err';
    st.textContent = 'Error al leer el .bak: ' + err.message;
  } finally {
    if (event && event.target) event.target.value = '';
  }
}

// ---------- CEREBRO IA ----------

async function toggleBrainRec() {
  const btn = document.getElementById('brainRecBtn');
  const msg = document.getElementById('brainAudioMsg');
  if (brainRecorder && brainRecorder.state === 'recording') {
    brainRecorder.stop();
    btn.className = 'btn';
    btn.textContent = 'Grabar pregunta';
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    brainChunks = [];
    brainRecorder = new MediaRecorder(stream);
    brainAudioMime = brainRecorder.mimeType || 'audio/webm';
    brainRecorder.ondataavailable = e => { if (e.data.size > 0) brainChunks.push(e.data); };
    brainRecorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(brainChunks, { type: brainAudioMime });
      brainAudioB64 = await blobToBase64(blob);
      msg.textContent = `Pregunta grabada (${Math.round(blob.size / 1024)} KB). Pulsa «Consultar a la IA».`;
    };
    brainRecorder.start();
    btn.className = 'btn btn-rec';
    btn.textContent = 'Detener grabación';
    msg.textContent = 'Grabando...';
  } catch (_) {
    msg.textContent = 'Usa el micrófono del teclado o escribe tu pregunta.';
  }
}

async function askBrain() {
  const q = document.getElementById('brainQuestion').value.trim();
  const box = document.getElementById('brainAnswer');
  const btn = document.getElementById('brainAskBtn');
  if (!q && !brainAudioB64) return;

  btn.disabled = true;
  box.className = 'status-banner';
  box.classList.remove('hidden');
  box.textContent = 'Buscando conexiones en tu biblioteca...';

  try {
    const corpus = books
      .filter(b => b.opinion || (subrayadosByBook[b.id] && subrayadosByBook[b.id].length))
      .slice(0, 40)
      .map(b => {
        const cits = (subrayadosByBook[b.id] || []).slice(0, 8)
          .map(c => `  > [p.${c.page || '?'}] ${c.quote_text}${c.user_note ? ' (Nota: ' + c.user_note + ')' : ''}`)
          .join('\n');
        return `=== ${b.title} (${b.authors}) [${b.rating_5 || 0}/5] ===\nOpinión: ${b.opinion || '—'}\n${cits}`;
      })
      .join('\n\n');

    const res = await sbFetch('/functions/v1/libros-ia', {
      method: 'POST',
      body: JSON.stringify({
        action: 'ask_brain',
        question: q,
        audio_base64: brainAudioB64,
        audio_mime: brainAudioMime,
        corpus,
      }),
    });
    brainAudioB64 = null;
    box.textContent = res.answer || 'Sin respuesta.';
  } catch (err) {
    box.className = 'status-banner err';
    box.textContent = 'Error: ' + err.message;
  } finally {
    btn.disabled = false;
  }
}

// ---------- RESÚMENES DE AUDIO (NOTEBOOKLM / DRIVE) ----------

function isDirectAudioUrl(url) {
  return /\.(mp3|m4a|wav|ogg|aac|opus)(\?|#|$)/i.test(String(url || '').trim());
}

function renderBookAudios(libroId) {
  const el = document.getElementById('drAudiosList');
  if (!el) return;
  const list = (audiosByBook[libroId] || []).slice().sort((a, b) => (a.orden - b.orden) || (a.id - b.id));
  if (!list.length) {
    el.innerHTML = '<span style="color:var(--muted);font-size:14px;">Sin resúmenes de audio todavía.</span>';
    return;
  }
  el.innerHTML = list.map(a => {
    const direct = isDirectAudioUrl(a.audio_url);
    return `
      <div class="audio-card">
        <div class="audio-card-title">${escapeHtml(a.titulo)}</div>
        ${a.notas ? `<div class="audio-card-notes">${escapeHtml(a.notas)}</div>` : ''}
        ${direct ? `<audio controls preload="none" style="width:100%;margin-top:8px;" src="${escapeHtml(a.audio_url)}"></audio>` : ''}
        <div class="btn-row" style="margin-top:8px;">
          <a class="btn btn-accent" style="padding:5px 11px;font-size:12.5px;" href="${escapeHtml(a.audio_url)}" target="_blank" rel="noopener">Abrir / Descargar ↗</a>
          <button class="btn btn-danger" style="padding:5px 10px;font-size:12.5px;" onclick="deleteBookAudio(${a.id})">Eliminar</button>
        </div>
      </div>
    `;
  }).join('');
}

function toggleAddAudioForm(forceState) {
  const box = document.getElementById('drAudioForm');
  const st = document.getElementById('drAudioFormStatus');
  if (!box) return;
  const show = typeof forceState === 'boolean' ? forceState : box.classList.contains('hidden');
  box.classList.toggle('hidden', !show);
  if (st) st.classList.add('hidden');
  if (show && currentBook) {
    const existing = audiosByBook[currentBook.id] || [];
    const nextOrd = existing.length ? Math.max(...existing.map(x => Number(x.orden) || 0)) + 1 : 1;
    document.getElementById('drAudioOrden').value = nextOrd;
    document.getElementById('drAudioTitulo').value = '';
    document.getElementById('drAudioUrl').value = '';
    document.getElementById('drAudioNotas').value = '';
  }
}

async function addBookAudio() {
  if (!currentBook) return;
  const orden = parseInt(document.getElementById('drAudioOrden').value, 10) || 1;
  const titulo = document.getElementById('drAudioTitulo').value.trim();
  const audio_url = document.getElementById('drAudioUrl').value.trim();
  const notas = document.getElementById('drAudioNotas').value.trim();
  const st = document.getElementById('drAudioFormStatus');
  const btn = document.getElementById('drBtnSaveAudio');

  if (!titulo || !audio_url) {
    st.className = 'status-banner err';
    st.textContent = 'Indica al menos el título del capítulo y el enlace.';
    st.classList.remove('hidden');
    return;
  }

  btn.disabled = true;
  st.className = 'status-banner';
  st.textContent = 'Guardando audio en Supabase...';
  st.classList.remove('hidden');

  try {
    const rows = await sbFetch('/rest/v1/libros_audios', {
      method: 'POST',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({
        libro_id: currentBook.id,
        orden,
        titulo,
        audio_url,
        notas,
      }),
    });
    const created = rows && rows[0];
    if (created) {
      if (!audiosByBook[currentBook.id]) audiosByBook[currentBook.id] = [];
      audiosByBook[currentBook.id].push(created);
    }
    toggleAddAudioForm(false);
    renderBookAudios(currentBook.id);
    buildSidebar();
  } catch (err) {
    st.className = 'status-banner err';
    st.textContent = 'Error: ' + err.message + ' (¿ejecutaste supabase-audios-schema.sql en Supabase?)';
  } finally {
    btn.disabled = false;
  }
}

async function deleteBookAudio(audioId) {
  if (!currentBook || !confirm('¿Eliminar este resumen de audio de la ficha?')) return;
  try {
    await sbFetch(`/rest/v1/libros_audios?id=eq.${audioId}`, { method: 'DELETE' });
    audiosByBook[currentBook.id] = (audiosByBook[currentBook.id] || []).filter(a => a.id !== audioId);
    renderBookAudios(currentBook.id);
    buildSidebar();
  } catch (err) {
    alert('No se pudo eliminar el audio: ' + err.message);
  }
}

// ---------- UTILIDADES ----------

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onloadend = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escapeAttr(s) {
  return String(s || '').replace(/'/g, "\\'");
}

init();
