const storageKey = 'kochlos.atlas.read-token';
const contents = 'https://api.github.com/repos/kochlos/atlas-data/contents/';
const layoutEndpoint = contents + 'roster-layout.json';
const layoutColumns = new Set(['Обычный', 'Необычный', 'Редкий', 'Эпический', 'Легендарный', 'Зомби']);
const form = document.querySelector('#login');
const tokenInput = document.querySelector('#token');
const tokenRequired = document.querySelector('#token-required');
const remember = document.querySelector('#remember');
const open = document.querySelector('#open');
const status = document.querySelector('#status');
const roster = document.querySelector('#roster');
let session = null;

function isLayout(entries) {
  return Array.isArray(entries) && entries.length <= 500 && entries.every(entry =>
    Array.isArray(entry) && entry.length === 2 &&
    typeof entry[0] === 'string' && /^(?:unit_[a-z0-9_]{1,100}|design:[^\x00-\x1f\x7f]{1,200})$/u.test(entry[0]) &&
    layoutColumns.has(entry[1])
  ) && new Set(entries.map(([id]) => id)).size === entries.length;
}

function request(url, token, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      ...options.headers,
    },
    cache: 'no-store',
    redirect: 'error',
  });
}

async function readLayout(token) {
  const response = await request(layoutEndpoint, token);
  if (response.status === 404) return { entries: [], sha: null };
  if (!response.ok) throw new Error('Layout request failed');
  const file = await response.json();
  if (file.encoding !== 'base64' || typeof file.sha !== 'string') throw new Error('Invalid layout file');
  const bytes = Uint8Array.from(atob(file.content), character => character.charCodeAt(0));
  const entries = JSON.parse(new TextDecoder().decode(bytes));
  if (!isLayout(entries)) throw new Error('Invalid layout format');
  return { entries, sha: file.sha };
}

function postLayout(active, data) {
  if (session === active) roster.contentWindow.postMessage(data, '*');
}

async function loadLayout(active) {
  try {
    active.layout = await readLayout(active.token);
    postLayout(active, { type: 'atlas:layout-loaded', entries: active.layout.entries });
  } catch {
    postLayout(active, { type: 'atlas:layout-error', message: 'Не удалось загрузить общую раскладку. Обнови страницу.' });
  }
}

async function saveLayout(active, entries) {
  if (!active.layout || active.saving) return;
  if (!isLayout(entries)) {
    postLayout(active, { type: 'atlas:layout-error', message: 'Не удалось сохранить раскладку: проверь карточки и попробуй ещё раз.' });
    return;
  }
  active.saving = true;
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(entries, null, 2) + '\n');
    const content = btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
    const response = await request(layoutEndpoint, active.token, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Save shared Atlas roster layout',
        content,
        ...(active.layout.sha ? { sha: active.layout.sha } : {}),
      }),
    });
    if (response.status === 409 || response.status === 422) {
      postLayout(active, {
        type: 'atlas:layout-error',
        message: 'Раскладку уже изменили. Обнови страницу и повтори свои правки.',
        conflict: true,
      });
      return;
    }
    if (!response.ok) {
      const message = [401, 403, 404].includes(response.status)
        ? 'Для сохранения нужен действующий токен с правом записи в atlas-data.'
        : 'Не удалось сохранить раскладку. Попробуй ещё раз.';
      postLayout(active, { type: 'atlas:layout-error', message });
      return;
    }
    const result = await response.json();
    active.layout = { entries, sha: result.content.sha };
    postLayout(active, { type: 'atlas:layout-saved', entries });
  } catch {
    postLayout(active, { type: 'atlas:layout-error', message: 'Не удалось подтвердить сохранение. Обнови страницу.' });
  } finally {
    active.saving = false;
  }
}

function forgetToken() {
  localStorage.removeItem(storageKey);
}

async function loadRoster(token, saveToken) {
  if (!token.startsWith('github_pat_')) {
    forgetToken();
    tokenInput.value = '';
    status.textContent = 'Введи fine-grained токен для чтения atlas-data.';
    return;
  }

  open.disabled = true;
  status.textContent = 'Собираем героев…';
  form.hidden = true;

  try {
    const response = await request(contents + 'hero-catalog.html', token, {
      headers: { Accept: 'application/vnd.github.raw+json' },
    });

    if (response.status === 401) {
      forgetToken();
      status.textContent = 'Токен истёк или больше не действует. Введи новый.';
      return;
    }
    if (response.status === 404 || response.status === 403) {
      status.textContent = 'Ростер недоступен. Проверь доступ токена или попробуй позже.';
      return;
    }
    if (!response.ok) throw new Error('GitHub request failed');

    const html = await response.text();
    if (!html.startsWith('<!doctype html>')) throw new Error('Invalid roster HTML');

    if (saveToken) localStorage.setItem(storageKey, token);
    else forgetToken();

    session = { token, layout: null, saving: false };
    roster.srcdoc = html;
    roster.hidden = false;
    form.closest('main').hidden = true;
    status.textContent = '';
  } catch {
    status.textContent = 'Не удалось загрузить ростер. Попробуй ещё раз.';
  } finally {
    tokenInput.value = '';
    open.disabled = false;
    form.hidden = false;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  const token = tokenInput.value.trim();
  if (!token) {
    tokenInput.setAttribute('aria-invalid', 'true');
    tokenRequired.hidden = false;
    tokenInput.focus();
    return;
  }
  void loadRoster(token, remember.checked);
});

tokenInput.addEventListener('input', () => {
  tokenInput.removeAttribute('aria-invalid');
  tokenRequired.hidden = true;
});

window.addEventListener('message', event => {
  if (event.source !== roster.contentWindow || !session) return;
  if (event.data?.type === 'atlas:layout-ready') {
    void loadLayout(session);
    return;
  }
  if (event.data?.type === 'atlas:layout-save') {
    void saveLayout(session, event.data.entries);
    return;
  }
  if (event.data !== 'atlas:logout') return;
  session = null;
  forgetToken();
  roster.removeAttribute('srcdoc');
  roster.hidden = true;
  remember.checked = false;
  form.closest('main').hidden = false;
  tokenInput.focus();
});

const savedToken = localStorage.getItem(storageKey);
if (savedToken) {
  remember.checked = true;
  void loadRoster(savedToken, true);
}
