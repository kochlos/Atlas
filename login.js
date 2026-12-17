const storageKey = 'kochlos.atlas.read-token';
const repository = 'https://api.github.com/repos/kochlos/atlas-data';
const contents = repository + '/contents/';
const layoutEndpoint = contents + 'roster-layout.json';
const layoutColumns = new Set(['Обычный', 'Необычный', 'Редкий', 'Эпический', 'Легендарный', 'Зомби', 'Боссы']);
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
    typeof entry[0] === 'string' && /^(?:(?:unit|boss)_[a-z0-9_]{1,100}|design:[^\x00-\x1f\x7f]{1,200})$/u.test(entry[0]) &&
    entry[0].startsWith('boss_') === (entry[1] === 'Боссы') &&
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

function postToRoster(active, data) {
  if (session === active) roster.contentWindow.postMessage(data, '*');
}

async function loadLayout(active) {
  try {
    active.layout = await readLayout(active.token);
    postToRoster(active, { type: 'atlas:layout-loaded', entries: active.layout.entries });
  } catch {
    postToRoster(active, { type: 'atlas:layout-error', message: 'Не удалось загрузить общую раскладку. Обнови страницу.' });
  }
}

async function saveLayout(active, entries) {
  if (!active.layout || active.saving) return;
  if (!isLayout(entries)) {
    postToRoster(active, { type: 'atlas:layout-error', message: 'Не удалось сохранить раскладку: проверь карточки и попробуй ещё раз.' });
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
      postToRoster(active, {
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
      postToRoster(active, { type: 'atlas:layout-error', message });
      return;
    }
    const result = await response.json();
    active.layout = { entries, sha: result.content.sha };
    postToRoster(active, { type: 'atlas:layout-saved', entries });
  } catch {
    postToRoster(active, { type: 'atlas:layout-error', message: 'Не удалось подтвердить сохранение. Обнови страницу.' });
  } finally {
    active.saving = false;
  }
}

async function rosterHtml(response) {
  if (!response.ok) throw new Error('GitHub request failed');
  const html = await response.text();
  if (!html.startsWith('<!doctype html>')) throw new Error('Invalid roster HTML');
  return html;
}

function showRoster(token, html) {
  session = { token, layout: null, saving: false, refreshing: false, updatedHtml: null };
  roster.srcdoc = html;
}

async function refreshRoster(active) {
  if (active.refreshing || active.updatedHtml) return;
  active.refreshing = true;
  const notify = (state, message) => postToRoster(active, { type: 'atlas:refresh-state', state, message });
  const requestId = crypto.randomUUID();
  let accepted = false;
  try {
    notify('busy', 'Отправляем запрос…');
    const response = await request(repository + '/dispatches', active.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_type: 'atlas-refresh', client_payload: { request_id: requestId } }),
    });
    if (!response.ok) {
      const message = [403, 404].includes(response.status)
        ? 'Для обновления ключу нужен доступ Contents → Read and write в atlas-data.'
        : response.status === 401 ? 'Ключ больше не действует. Войди с новым ключом.'
        : 'GitHub отклонил запрос. Попробуй позже.';
      notify('error', message);
      return;
    }
    accepted = true;
    notify('busy', 'Собираем героев…');
    const deadline = Date.now() + 8 * 60_000;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 8000));
      if (session !== active) return;
      const history = await request(repository + '/commits?sha=main&per_page=30', active.token);
      if (!history.ok) {
        if (history.status >= 500) continue;
        throw new Error('Cannot read publication history');
      }
      const commits = await history.json();
      const published = commits.find(item => item.commit.message === `Refresh Atlas roster (${requestId})`);
      if (!published) continue;
      const result = await request(contents + 'hero-catalog.html?ref=' + encodeURIComponent(published.sha), active.token, {
        headers: { Accept: 'application/vnd.github.raw+json' },
      });
      active.updatedHtml = await rosterHtml(result);
      notify('ready', 'Данные обновлены.');
      return;
    }
    notify('error', 'Сборка пока не опубликовала данные. Можно проверить позже.');
  } catch {
    notify('error', accepted
      ? 'Сборка запущена. Не удалось проверить результат. Обнови страницу позже.'
      : 'Не удалось подтвердить запуск. Проверь соединение и попробуй позже.');
  } finally {
    active.refreshing = false;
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
    const html = await rosterHtml(response);

    if (saveToken) localStorage.setItem(storageKey, token);
    else forgetToken();

    showRoster(token, html);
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
    postToRoster(session, { type: 'atlas:refresh-enabled' });
    void loadLayout(session);
    return;
  }
  if (event.data?.type === 'atlas:refresh') {
    void refreshRoster(session);
    return;
  }
  if (event.data?.type === 'atlas:apply-refresh') {
    if (session.updatedHtml && !session.saving) showRoster(session.token, session.updatedHtml);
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
