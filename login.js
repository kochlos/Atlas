const storageKey = 'kochlos.atlas.read-token';
const endpoint = 'https://api.github.com/repos/kochlos/atlas-data/contents/hero-catalog.html';
const form = document.querySelector('#login');
const tokenInput = document.querySelector('#token');
const remember = document.querySelector('#remember');
const open = document.querySelector('#open');
const status = document.querySelector('#status');
const roster = document.querySelector('#roster');
const logout = document.querySelector('#logout');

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
  status.textContent = 'Загружаем ростер…';

  try {
    const response = await fetch(endpoint, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github.raw+json',
      },
      cache: 'no-store',
      redirect: 'error',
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

    roster.srcdoc = html;
    roster.hidden = false;
    logout.hidden = false;
    form.closest('main').hidden = true;
    status.textContent = '';
  } catch {
    status.textContent = 'Не удалось загрузить ростер. Попробуй ещё раз.';
  } finally {
    tokenInput.value = '';
    open.disabled = false;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  const token = tokenInput.value.trim();
  if (token) void loadRoster(token, remember.checked);
});

logout.addEventListener('click', () => {
  forgetToken();
  roster.removeAttribute('srcdoc');
  roster.hidden = true;
  logout.hidden = true;
  remember.checked = false;
  form.closest('main').hidden = false;
  tokenInput.focus();
});

const savedToken = localStorage.getItem(storageKey);
if (savedToken) {
  remember.checked = true;
  void loadRoster(savedToken, true);
}
