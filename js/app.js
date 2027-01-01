// ===== Supabase client =====
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// ===== State =====
let allResources = [];    // approved resources from the database
let departments = [];     // [{id, name, faculty}]

const FACULTY_ORDER = [
  'Faculty of Computing & Information Systems',
  'Faculty of Engineering',
  'GCTU Business School'
];
let selectedDept = 'ALL';
let currentProfile = null; // the logged-in student's profile (name + index number)

// Which kind of page is this? Past-questions page sets window.PAGE_KIND before loading this file.
const PAGE_KIND = window.PAGE_KIND || 'slides';
const IS_PQ = PAGE_KIND === 'past_question';
const NOUN = IS_PQ ? 'paper' : 'resource';
const EMPTY_TEXT = IS_PQ ? 'No past questions found. Try another search.' : 'No resources found. Try another search.';

// ===== Elements =====
const grid = document.getElementById('resource-grid');
const emptyMsg = document.getElementById('empty');
const searchInput = document.getElementById('search-input');
const clearBtn = document.getElementById('clear-filter');
const nav = document.getElementById('nav');
const toast = document.getElementById('toast');

// ===== Helpers =====
function esc(text) {
  const div = document.createElement('div');
  div.textContent = text == null ? '' : text;
  return div.innerHTML;
}

// ===== File types (PDF + PowerPoint) =====
const ALLOWED_EXT = {
  pdf:  { label: 'PDF', mime: 'application/pdf', color: '#e5503f' },
  ppt:  { label: 'PPT', mime: 'application/vnd.ms-powerpoint', color: '#d35230' },
  pptx: { label: 'PPT', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', color: '#d35230' },
  jpg:  { label: 'IMG', mime: 'image/jpeg', color: '#2f9e6e' },
  jpeg: { label: 'IMG', mime: 'image/jpeg', color: '#2f9e6e' },
  png:  { label: 'IMG', mime: 'image/png', color: '#2f9e6e' }
};

// What this page accepts for upload
const PAGE_EXTS = IS_PQ ? ['pdf', 'jpg', 'jpeg', 'png'] : ['pdf', 'ppt', 'pptx'];

function getExt(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : 'pdf';
}

function show(id) { document.getElementById(id).classList.add('open'); }
function hide(id) { document.getElementById(id).classList.remove('open'); }

function formatSize(bytes) {
  if (!bytes) return 'size unknown';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + 'KB';
  return (bytes / (1024 * 1024)).toFixed(1) + 'MB';
}

function timeAgo(dateString) {
  const seconds = (Date.now() - new Date(dateString).getTime()) / 1000;
  const days = Math.floor(seconds / 86400);
  if (seconds < 3600) return 'just now';
  if (days < 1) return 'today';
  if (days === 1) return '1 day ago';
  if (days < 7) return days + ' days ago';
  if (days < 14) return '1 week ago';
  if (days < 60) return Math.floor(days / 7) + ' weeks ago';
  return new Date(dateString).toLocaleDateString();
}

// ===== Load data from the database =====
// Fast loading: the last answer is remembered on this device and shown at once,
// then the database is asked again in the background and the page quietly updates.
const CACHE_KEY = 'gcru_cache_v1_' + PAGE_KIND;

function readCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (c && Array.isArray(c.departments) && Array.isArray(c.resources) && c.departments.length) return c;
  } catch (e) { /* no cache, that is fine */ }
  return null;
}

function writeCache(depts, resources) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ t: Date.now(), departments: depts, resources: resources })); }
  catch (e) { /* storage full or blocked: skip */ }
}

const SKELETON_CARDS = '<article class="resource-card skeleton-card"><div class="skel skel-line short"></div><div class="skel skel-line"></div><div class="skel skel-line med"></div></article>'.repeat(3);

async function loadData() {
  const cached = readCache();
  let shownFromCache = false;

  if (cached) {
    // Show the remembered list straight away
    departments = cached.departments;
    allResources = cached.resources;
    buildDepartments();
    buildYearFilter();
    render();
    shownFromCache = true;
  } else {
    grid.innerHTML = SKELETON_CARDS;
  }

  // Ask the database for the latest (in the background if we already showed something).
  // Both questions are sent at the same time, so the wait is one trip, not two.
  const [deptRes, resRes] = await Promise.all([
    db.from('departments').select('id, name, faculty').order('id'),
    db
      .from('resources')
      .select('id, course_code, course_title, level, file_path, file_size, created_at, kind, exam_year, semester, exam_type, departments(name)')
      .eq('approved', true)
      .eq('kind', PAGE_KIND)
      .order('created_at', { ascending: false })
  ]);

  if (deptRes.error || resRes.error) {
    if (!shownFromCache) showError(deptRes.error || resRes.error);
    return;
  }

  const deptsChanged = JSON.stringify(deptRes.data) !== JSON.stringify(departments);
  const resChanged = JSON.stringify(resRes.data) !== JSON.stringify(allResources);
  departments = deptRes.data;
  allResources = resRes.data;
  writeCache(departments, allResources);

  // Only redraw what actually changed, so nothing jumps while someone is reading
  if (!shownFromCache || deptsChanged) buildDepartments();
  if (!shownFromCache || resChanged || deptsChanged) {
    buildYearFilter();
    render();
  }
}

function showError(error) {
  console.error(error);
  grid.innerHTML = '';
  emptyMsg.textContent = 'Could not load resources. Check your internet and try again.';
  emptyMsg.style.display = 'block';
}

// ===== Anonymous usage counting (see js/track.js). Never allowed to break the page. =====
function track(event, props) {
  try { if (window.gcTrack) window.gcTrack(event, props); } catch (e) { /* ignore */ }
}

let lastResultCount = 0;
let searchTimer = null;
let lastTrackedSearch = '';

// Counts a search once the person stops typing, with how many results they got.
function trackSearchSoon(query) {
  clearTimeout(searchTimer);
  const q = (query || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  // too short, or looks like it might hold a personal number (e.g. an index number): do not record
  if (q.length < 2 || /\d{6,}/.test(q) || q === lastTrackedSearch) return;
  searchTimer = setTimeout(function () {
    lastTrackedSearch = q;
    track('search', { q: q, n: lastResultCount });
  }, 1500);
}

// ===== AI buttons: open the tutor on this course =====
// mode: '' = learn, 'quiz' = quiz me (slides), 'solve' = work through the paper (past questions)
function learnUrl(r, mode) {
  return 'https://learn.gcturesource.com/?c=' + encodeURIComponent(r.course_code) +
    '&t=' + encodeURIComponent(r.course_title) + (IS_PQ ? '&k=pq' : '') + (mode ? '&m=' + mode : '') + '&r=' + encodeURIComponent(r.id);
}

function aiButtons(r) {
  const link = (mode, text, extra) =>
    `<a class="btn btn-learn${extra}" href="${esc(learnUrl(r, mode))}" target="_blank" rel="noopener">${text}</a>`;
  if (IS_PQ) return link('solve', 'Solve with AI', '');
  return link('', 'Learn with AI', ' btn-half') + link('quiz', 'Quiz with AI', ' btn-half');
}

// ===== Group files by course (slides and past questions) =====
// Uploaders don't always type a real course code (some files have a chapter number such as
// "tCh05"), and titles start with a part number ("P5. Discrete Math"). So a file is grouped by
// its course code when it has a real one (letters + 3 digits), otherwise by its subject name.
let listView = 'course';     // 'course' or 'latest'
const openCourses = new Map(); // course key -> did the student open or close it
const PART_WORDS = '(?:chapter|ch|lecture|lec|week|unit|topic|module|part|slides?|p)';

function courseCode(r) {
  const m = /^\s*([a-z]{2,6})[\s\-_]*(\d{3})(?!\d)/i.exec(r.course_code || '');
  return m ? (m[1] + ' ' + m[2]).toUpperCase() : '';
}

// "P5. Discrete Math" -> "Discrete Math"
function subjectName(title) {
  return String(title || '')
    .replace(new RegExp('^\\s*(?:' + PART_WORDS + '[\\s._-]*\\d+[a-z]?\\b|\\d+(?=[.)]))[\\s.:)_–-]*', 'i'), '')
    .replace(new RegExp('[\\s,(_–-]*\\b' + PART_WORDS + '[\\s._-]*\\d+\\)?\\s*$', 'i'), '')
    .trim();
}

// Spelling differences that should not split a course in two
function subjectKey(name) {
  return name.toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\bmaths?\b/g, 'mathematics')
    .replace(/\bintro\b/g, 'introduction')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Part / chapter number, so files read 1, 2, 3... inside a course
function partNumber(r) {
  const re = new RegExp('(?:^|[^a-z])t?' + PART_WORDS + '[\\s._-]*(\\d{1,2})(?!\\d)', 'i');
  const m = re.exec(r.course_title || '') || re.exec(r.course_code || '') || /^\s*(\d{1,2})[.)]/.exec(r.course_title || '');
  return m ? Number(m[1]) : 999;
}

function mostCommon(values) {
  const count = {};
  values.filter(Boolean).forEach(v => { count[v] = (count[v] || 0) + 1; });
  return Object.keys(count).sort((a, b) => count[b] - count[a] || b.length - a.length)[0] || '';
}

function groupByCourse(list) {
  const groups = new Map();
  const add = (key, code, r) => {
    if (!groups.has(key)) groups.set(key, { key, code, files: [] });
    groups.get(key).files.push(r);
  };

  // 1. Files with a real course code
  list.filter(courseCode).forEach(r => add(courseCode(r), courseCode(r), r));
  const coded = [...groups.values()];

  // 2. The rest join a coded course with the same subject name (same department first)
  list.filter(r => !courseCode(r)).forEach(r => {
    const subject = subjectKey(subjectName(r.course_title));
    const same = f => subject && subjectKey(subjectName(f.course_title)) === subject;
    const match = coded.find(g => g.files.some(f => same(f) && f.departments.name === r.departments.name)) ||
      coded.find(g => g.files.some(same));
    if (match) match.files.push(r);
    else add('name:' + (subject || subjectKey(r.course_code)), '', r);
  });

  return [...groups.values()].map(g => {
    const name = mostCommon(g.files.map(f => subjectName(f.course_title)));
    g.label = [g.code, name].filter(Boolean).join(' - ') || g.files[0].course_code;
    g.levels = [...new Set(g.files.map(f => Number(f.level)))].sort((a, b) => a - b);
    g.files.sort(IS_PQ
      // papers: newest exam first
      ? (a, b) => (b.exam_year || 0) - (a.exam_year || 0) || (b.semester || 0) - (a.semester || 0) ||
        String(a.exam_type).localeCompare(String(b.exam_type))
      // slides: in part order
      : (a, b) => partNumber(a) - partNumber(b) ||
        a.course_title.localeCompare(b.course_title, undefined, { numeric: true }));
    return g;
  }).sort((a, b) => a.levels[0] - b.levels[0] || a.label.localeCompare(b.label, undefined, { numeric: true }));
}

function setView(view) {
  listView = view;
  render();
}

// ===== Search =====
// Looks at the course code, title and department. Ignores spacing and punctuation
// ("math105" = "MATH 105"), word order, and short forms like "maths" or "intro".
const SEARCH_ALIASES = { it: 'information technology', cs: 'computer science' };

function searchText(text) {
  return String(text || '').toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\bmaths?\b/g, 'mathematics')
    .replace(/\bintro\b/g, 'introduction')
    .trim();
}

function matchesSearch(r, query) {
  if (!query) return true;
  const wanted = searchText(SEARCH_ALIASES[query] || query);
  if (!wanted) return false;
  const have = ' ' + searchText(r.course_code + ' ' + r.course_title + ' ' + (r.departments ? r.departments.name : ''));
  // every word typed must start some word of the file
  return wanted.split(' ').filter(w => w !== 'and').every(w => have.includes(' ' + w));
}

// Search button or the keyboard's Enter: show the results, not just filter them off-screen
function goSearch() {
  render();
  searchInput.blur(); // closes the phone keyboard
  const section = document.getElementById('resources');
  const header = document.querySelector('header');
  section.style.scrollMarginTop = (header ? header.offsetHeight : 0) + 'px';
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ===== Render =====
function render() {
  const query = searchInput.value.toLowerCase().trim();

  const levelEl = document.getElementById('filter-level');
  const yearEl = document.getElementById('filter-year');
  const level = levelEl ? levelEl.value : 'ALL';
  const year = yearEl ? yearEl.value : 'ALL';

  let list = allResources.filter(r => {
    const matchesText = matchesSearch(r, query);
    const matchesDept = selectedDept === 'ALL' || r.departments.name === selectedDept;
    const matchesLevel = level === 'ALL' || String(r.level) === level;
    const matchesYear = year === 'ALL' || String(r.exam_year) === year;
    return matchesText && matchesDept && matchesLevel && matchesYear;
  });

  // Nothing under the chosen department / level / year? Show matches from the rest of the library.
  let widened = false;
  if (query && !list.length && (selectedDept !== 'ALL' || level !== 'ALL' || year !== 'ALL')) {
    list = allResources.filter(r => matchesSearch(r, query));
    widened = list.length > 0;
  }

  const card = r => {
    const ext = getExt(r.file_path);
    const t = ALLOWED_EXT[ext] || ALLOWED_EXT.pdf;
    return `
    <article class="resource-card">
      <div class="pdf-badge"><span class="pdf-icon" style="background:${t.color}">${t.label}</span> ${t.label}</div>
      <h3>${esc(r.course_code)} - ${esc(r.course_title)}${IS_PQ ? '' : '.' + esc(ext)}</h3>
      ${IS_PQ ? `<p class="exam-tag">${esc(r.exam_year)} • Semester ${esc(r.semester)} • ${esc(r.exam_type)}</p>` : ''}
      <p class="resource-meta">${esc(r.departments.name)} • Level ${esc(r.level)} • Uploaded ${timeAgo(r.created_at)} • ${formatSize(r.file_size)}</p>
      <div class="card-actions">
        <button class="btn btn-light" onclick="viewFile(${r.id})">View</button>
        <button class="btn" onclick="download(${r.id})">Download</button>
        ${aiButtons(r)}
        <button type="button" class="fb-link" onclick="reportFile(${r.id})">Report</button>
      </div>
    </article>
  `;
  };

  const grouped = listView === 'course';
  grid.className = grouped ? 'course-list' : 'resource-grid';

  if (grouped) {
    const groups = groupByCourse(list);
    grid.innerHTML = groups.map(g => {
      // Searching opens every match; otherwise remember what the student opened
      const open = query ? true : (openCourses.has(g.key) ? openCourses.get(g.key) : groups.length === 1);
      return `
    <details class="course-group" data-course="${esc(g.key).replace(/"/g, '&quot;')}"${open ? ' open' : ''}>
      <summary>
        <span class="course-name">${esc(g.label)}</span>
        <span class="course-count">Level ${esc(g.levels.join(', '))} • ${g.files.length} ${IS_PQ ? 'paper' : 'file'}${g.files.length === 1 ? '' : 's'}</span>
      </summary>
      <div class="resource-grid">${g.files.map(card).join('')}</div>
    </details>`;
    }).join('');
  } else {
    grid.innerHTML = list.map(card).join('');
  }

  if (widened) {
    grid.insertAdjacentHTML('afterbegin',
      '<p class="resource-meta" style="grid-column:1/-1">Nothing matched with your filters, so these are from the whole library.</p>');
  }

  if (window.placeSponsors) window.placeSponsors();

  document.querySelectorAll('.view-switch button').forEach(b => {
    b.setAttribute('aria-pressed', b.dataset.view === listView);
  });

  lastResultCount = list.length;
  trackSearchSoon(query);

  emptyMsg.textContent = EMPTY_TEXT;
  emptyMsg.style.display = list.length === 0 ? 'block' : 'none';
  clearBtn.style.display = selectedDept !== 'ALL' ? 'inline' : 'none';

  document.querySelectorAll('.dept-card').forEach(card => {
    card.classList.toggle('active', card.dataset.dept === selectedDept);
  });

  // ===== Update Department Card Counts Dynamically =====
  const deptCounts = {};
  allResources.forEach(r => {
    const dName = r.departments?.name;
    if (dName) deptCounts[dName] = (deptCounts[dName] || 0) + 1;
  });

  document.querySelectorAll('.dept-card').forEach(card => {
    const count = deptCounts[card.dataset.dept] || 0;
    card.querySelector('p').textContent =
      count > 0 ? `${count} ${NOUN}${count === 1 ? '' : 's'}` : 'Coming soon';
  });

  document.querySelectorAll('.faculty-group').forEach(group => {
    let total = 0;
    group.querySelectorAll('.dept-card').forEach(c => { total += deptCounts[c.dataset.dept] || 0; });
    group.querySelector('.faculty-count').textContent = total > 0 ? `${total} ${NOUN}${total === 1 ? '' : 's'}` : '';
    // Keep the faculty open when one of its programmes is selected
    if (group.querySelector('.dept-card.active')) group.open = true;
  });
}

// Remember which courses are open while the list redraws
grid.addEventListener('click', function (e) {
  const summary = e.target.closest('.course-group > summary');
  if (summary) openCourses.set(summary.parentElement.dataset.course, !summary.parentElement.open);
});

// ===== Build faculty groups + upload dropdown from the departments table =====
function buildDepartments() {
  const byFaculty = {};
  departments.forEach(d => {
    const f = d.faculty || 'Other';
    (byFaculty[f] = byFaculty[f] || []).push(d);
  });
  const faculties = [
    ...FACULTY_ORDER.filter(f => byFaculty[f]),
    ...Object.keys(byFaculty).filter(f => !FACULTY_ORDER.includes(f))
  ];

  document.getElementById('dept-container').innerHTML = faculties.map(f => `
    <details class="faculty-group">
      <summary><span class="faculty-name"><span class="faculty-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19V5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M8 7h7M8 11h7"/></svg></span>${esc(f)}</span><span class="faculty-count"></span></summary>
      <div class="dept-grid">
        ${byFaculty[f].map(d => `
          <button class="dept-card" data-dept="${esc(d.name)}" onclick="filterByDept(this.dataset.dept)">
            <h3>${esc(d.name)}</h3>
            <p>Coming soon</p>
          </button>`).join('')}
      </div>
    </details>`).join('');

  document.getElementById('up-dept').innerHTML = faculties.map(f => `
    <optgroup label="${esc(f)}">
      ${byFaculty[f].map(d => `<option>${esc(d.name)}</option>`).join('')}
    </optgroup>`).join('');
}

// ===== Filters =====
function filterByDept(dept) {
  selectedDept = dept;
  track('filter', { q: 'dept:' + dept });
  render();
  document.getElementById('resources').scrollIntoView();
}

function clearFilter() {
  selectedDept = 'ALL';
  searchInput.value = '';
  ['filter-level', 'filter-year'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = 'ALL';
  });
  render();
}

// Past-questions page: fill the Year filter from the papers that exist
function buildYearFilter() {
  const el = document.getElementById('filter-year');
  if (!el) return;
  const keep = el.value || 'ALL';
  const years = [...new Set(allResources.map(r => r.exam_year).filter(Boolean))].sort((a, b) => b - a);
  el.innerHTML = '<option value="ALL">All years</option>' + years.map(y => `<option value="${y}">${y}</option>`).join('');
  el.value = years.map(String).includes(keep) ? keep : 'ALL';
}

// Past-questions upload form: year choices (this year back to 2015)
function buildYearOptions() {
  const el = document.getElementById('up-year');
  if (!el) return;
  const now = new Date().getFullYear();
  let html = '';
  for (let y = now; y >= 2015; y--) html += `<option>${y}</option>`;
  el.innerHTML = html;
}

function reportFile(id) {
  const r = allResources.find(x => x.id === id);
  if (r && window.openReport) window.openReport(id, r.course_code + ' - ' + r.course_title);
}

// ===== View (opens inside the site, so the address bar stays on gcturesource.com) =====
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/';
let viewer = null;

function viewFile(id) {
  const r = allResources.find(item => item.id === id);
  if (!r || !r.file_path) {
    showToast('This file has not been uploaded yet.');
    return;
  }
  track('view_file', { resource_id: id });
  removeViewer();

  const box = document.createElement('div');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.style.cssText = 'position:fixed;inset:0;z-index:10000;background:#1f2430;display:flex;flex-direction:column';
  box.innerHTML = `
    <div data-bar style="display:flex;gap:8px;align-items:center;padding:10px;color:#fff">
      <button type="button" class="btn btn-light" data-close>Close</button>
      <span style="flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(r.course_code)} - ${esc(r.course_title)}</span>
      <button type="button" class="btn btn-light" data-hide>Hide</button>
      <button type="button" class="btn" data-download>Download</button>
    </div>
    <button type="button" data-show aria-label="Show Close and Download buttons" style="display:none;position:absolute;top:8px;right:8px;z-index:1;border:0;border-radius:20px;padding:8px 14px;background:rgba(0,0,0,.55);color:#fff">Menu</button>
    <div data-body style="flex:1;overflow:auto;-webkit-overflow-scrolling:touch;text-align:center;color:#fff"></div>`;

  box.querySelector('[data-close]').onclick = () => history.back();
  box.querySelector('[data-download]').onclick = () => download(id);
  // Full screen for the file: hidden by hand, or automatically when a phone is turned sideways
  const setBar = show => {
    box.querySelector('[data-bar]').style.display = show ? 'flex' : 'none';
    box.querySelector('[data-show]').style.display = show ? 'none' : 'block';
  };
  box.querySelector('[data-hide]').onclick = () => setBar(false);
  box.querySelector('[data-show]').onclick = () => setBar(true);
  const sideways = window.matchMedia('(orientation: landscape) and (max-height: 500px)');
  const turned = () => setBar(!sideways.matches);
  sideways.addEventListener('change', turned);
  turned();
  document.body.appendChild(box);
  document.body.style.overflow = 'hidden';
  viewer = { box, stop: () => sideways.removeEventListener('change', turned) };
  history.pushState({ viewer: true }, ''); // phone Back button closes the viewer

  const body = box.querySelector('[data-body]');
  const url = fileUrl(r.file_path);
  const ext = getExt(r.file_path);
  if (ext === 'ppt' || ext === 'pptx') {
    // Drawn 1.5x bigger, then shrunk to fit, so the slides come out sharper
    body.style.overflow = 'hidden';
    body.innerHTML = `<iframe title="Slides" allowfullscreen style="display:block;width:150%;height:150%;border:0;transform:scale(.6667);transform-origin:0 0" src="https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(url)}"></iframe>`;
  } else if (ext === 'pdf') {
    showPdf(url, body, viewer);
  } else {
    body.innerHTML = `<img alt="" src="${url}" style="max-width:100%">`;
  }
}

async function showPdf(url, body, mine) {
  body.textContent = 'Loading...';
  try {
    const pdfjs = await import(PDFJS + 'legacy/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + 'legacy/build/pdf.worker.min.mjs';
    const task = pdfjs.getDocument({
      url,
      isEvalSupported: false, // students upload these files
      cMapUrl: PDFJS + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: PDFJS + 'standard_fonts/'
    });
    mine.task = task;
    const pdf = await task.promise;
    if (viewer !== mine) return;
    body.textContent = '';

    const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
    const width = Math.min(body.clientWidth - 16, 900);

    // Draw only the pages near the screen, so big slides don't crash phones
    mine.watcher = new IntersectionObserver(entries => {
      entries.forEach(async e => {
        const holder = e.target;
        if (!e.isIntersecting) { holder.textContent = ''; return; }
        const page = await pdf.getPage(Number(holder.dataset.page));
        if (viewer !== mine) return;
        const base = page.getViewport({ scale: 1 });
        const view = page.getViewport({ scale: width / base.width });
        const sharp = Math.min(window.devicePixelRatio || 1, 2);
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(view.width * sharp);
        canvas.height = Math.floor(view.height * sharp);
        canvas.style.width = '100%';
        holder.style.aspectRatio = `${base.width} / ${base.height}`;
        holder.replaceChildren(canvas);
        page.render({ canvasContext: canvas.getContext('2d'), viewport: view, transform: [sharp, 0, 0, sharp, 0, 0] });
      });
    }, { root: body, rootMargin: '600px 0px' });

    for (let n = 1; n <= pdf.numPages; n++) {
      const holder = document.createElement('div');
      holder.dataset.page = n;
      holder.style.cssText = `width:${width}px;aspect-ratio:${first.width} / ${first.height};margin:8px auto;background:#fff`;
      body.appendChild(holder);
      mine.watcher.observe(holder);
    }
  } catch (err) {
    console.error(err);
    if (viewer === mine) body.textContent = 'Could not open this file. Tap Download instead.';
  }
}

function removeViewer() {
  if (!viewer) return;
  if (viewer.watcher) viewer.watcher.disconnect();
  if (viewer.task) viewer.task.destroy();
  viewer.stop();
  viewer.box.remove();
  viewer = null;
  document.body.style.overflow = '';
}

window.addEventListener('popstate', removeViewer);

// ===== Download (increments count & forces a real download) =====
async function download(id) {
  const r = allResources.find(item => item.id === id);
  if (!r || !r.file_path) {
    showToast('This file has not been uploaded yet.');
    return;
  }

  track('download', { resource_id: id });

  // 1. Increment download count securely via Supabase RPC
  const { error } = await db.rpc('increment_downloads', { resource_id: Number(id) });
  if (error) {
    console.error('Could not update download count:', error);
  }

  // 2. The Worker sends the file as an attachment, so the browser saves it
  const label = IS_PQ ? `${r.course_code} - ${r.course_title} (${r.exam_year} ${r.exam_type})` : `${r.course_code} - ${r.course_title}`;
  const fileName = `${label}.${getExt(r.file_path)}`.replace(/[\\/:*?"<>|]/g, '');
  const a = document.createElement('a');
  a.href = fileUrl(r.file_path, fileName);
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('Download started.');
}

// ===== Login =====
async function signInWithGoogle() {
  track('signin_start');
  sessionStorage.setItem('afterLogin', 'upload');
  const { error } = await db.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin + window.location.pathname }
  });
  if (error) {
    console.error(error);
    showToast('Could not start Google sign-in.');
  }
}

async function signOut() {
  await db.auth.signOut();
  currentProfile = null;
  showToast('Signed out.');
}

function closeLogin() { hide('login-modal'); }
function closeProfile() { hide('profile-modal'); }

// (The sign in / sign out buttons now live in the profile menu: see js/shell.js)

// ===== Upload flow: login -> profile -> upload form =====
async function openModal() {
  nav.classList.remove('open');

  const { data } = await db.auth.getSession();
  const session = data.session;

  // 1. Not logged in -> ask to sign in
  if (!session) {
    show('login-modal');
    return;
  }

  // 2. Logged in but no profile yet -> ask for name + index number
  if (!currentProfile) {
    const res = await db.from('profiles')
      .select('full_name, index_number')
      .eq('id', session.user.id)
      .maybeSingle();
    currentProfile = res.data;
  }

  if (!currentProfile) {
    const meta = session.user.user_metadata || {};
    document.getElementById('pf-name').value = meta.full_name || meta.name || '';
    show('profile-modal');
    return;
  }

  // 3. Ready -> show the upload form
  track('upload_start');
  show('upload-modal');
}

function closeModal() { hide('upload-modal'); }

async function handleProfile(event) {
  event.preventDefault();
  const name = document.getElementById('pf-name').value.trim();
  const index = document.getElementById('pf-index').value.trim();

  if (!/^[0-9]{6,12}$/.test(index)) {
    showToast('Index number should be 6 to 12 digits.');
    return;
  }

  const { data } = await db.auth.getSession();
  if (!data.session) { closeProfile(); show('login-modal'); return; }

  let ref = null;
  try { ref = localStorage.getItem('gcru_ref'); } catch (e) { /* ignore */ }

  const row = { id: data.session.user.id, full_name: name, index_number: index };
  let res = await db.from('profiles').upsert(ref ? { ...row, referred_by: ref } : row);
  if (res.error && ref) {
    // never block someone from uploading because of tracking
    res = await db.from('profiles').upsert(row);
  }

  if (res.error) {
    console.error(res.error);
    showToast('Could not save your details. Try again.');
    return;
  }

  currentProfile = { full_name: name, index_number: index };
  closeProfile();
  show('upload-modal');
}

async function handleUpload(event) {
  event.preventDefault();
  const form = event.target;
  const submitBtn = form.querySelector('button[type="submit"]');

  const file = document.getElementById('up-file').files[0];
  if (!file) return;
  const extMatch = /\.([a-z0-9]+)$/i.exec(file.name);
  const ext = extMatch ? extMatch[1].toLowerCase() : '';
  if (!PAGE_EXTS.includes(ext)) {
    showToast(IS_PQ ? 'Please choose a PDF or an image (JPG or PNG).' : 'Please choose a PDF or PowerPoint file.');
    return;
  }
  if (file.size > 25 * 1024 * 1024) { showToast('File is too large (max 25MB).'); return; }

  const deptName = document.getElementById('up-dept').value;
  const dept = departments.find(d => d.name === deptName);

  submitBtn.disabled = true;
  submitBtn.textContent = 'Uploading...';

  // 1. Upload the file to Cloudflare R2 (through the Worker)
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = Date.now() + '-' + safeName;
  const { data: sessData } = await db.auth.getSession();
  const token = sessData && sessData.session ? sessData.session.access_token : null;
  if (!token) {
    showToast('Please sign in again.');
    resetSubmit(submitBtn);
    return;
  }

  let uploaded = false;
  try {
    const up = await fetch(FILES_URL + '/upload/' + encodeURIComponent(filePath), {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': ALLOWED_EXT[ext].mime },
      body: file
    });
    uploaded = up.ok;
    if (!up.ok) console.error(await up.text());
  } catch (err) {
    console.error(err);
  }

  if (!uploaded) {
    showToast('Upload failed. Are you signed in? Try again.');
    resetSubmit(submitBtn);
    return;
  }

  // 2. Save the details (starts as NOT approved; uploader_id is set by the database)
  const row = {
    kind: PAGE_KIND,
    department_id: dept.id,
    course_code: document.getElementById('up-code').value.trim(),
    course_title: document.getElementById('up-title').value.trim(),
    level: document.getElementById('up-level').value,
    file_path: filePath,
    file_size: file.size,
    uploader_name: currentProfile ? currentProfile.full_name : null,
    approved: false
  };
  if (IS_PQ) {
    row.exam_year = Number(document.getElementById('up-year').value);
    row.semester = Number(document.getElementById('up-sem').value);
    row.exam_type = document.getElementById('up-etype').value;
  }
  const ins = await db.from('resources').insert(row);

  resetSubmit(submitBtn);

  if (ins.error) {
    console.error(ins.error);
    const limit = ins.error.message && ins.error.message.includes('limit');
    showToast(limit ? 'Upload limit reached (10 per day).' : 'Could not save details. Try again.');
    return;
  }

  track('upload_done');
  form.reset();
  closeModal();
  showToast('Thanks! Your file will appear once it is reviewed.');
}

function resetSubmit(btn) {
  btn.disabled = false;
  btn.textContent = 'Submit';
}

// ===== Mobile menu =====
function toggleMenu() {
  nav.classList.toggle('open');
}

// ===== Toast =====
function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3500);
}

// Count use of the Level and Year filters (past questions page)
['filter-level', 'filter-year'].forEach(function (id) {
  const el = document.getElementById(id);
  if (el) el.addEventListener('change', function () {
    if (el.value !== 'ALL') track('filter', { q: (id === 'filter-level' ? 'level:' : 'year:') + el.value });
  });
});

// ===== Start =====
db.auth.onAuthStateChange(function (event, session) {
  // forget the cached profile when someone signs out, so the next person is asked for theirs
  if (!session) currentProfile = null;
});

async function init() {
  buildYearOptions();
  loadData();
  const { data } = await db.auth.getSession();

  // Came back from Google after pressing Upload? Continue to the upload flow.
  const after = sessionStorage.getItem('afterLogin');
  if (after) sessionStorage.removeItem('afterLogin');
  if (data.session && after === 'upload') {
    openModal();
  } else if (location.hash === '#upload') {
    // e.g. the Upload button on the About page
    history.replaceState(null, '', location.pathname + location.search);
    openModal();
  }
}

init();
