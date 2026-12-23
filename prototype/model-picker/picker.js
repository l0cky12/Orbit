const $ = (selector) => document.querySelector(selector);
const providers = [
  {
    name: 'OpenAI',
    icon: 'openai',
    badge: 'CO',
    cli: 'Codex',
    plan: 'Plus',
    models: ['GPT-6.3-Astra', 'GPT-5.4 Mini'],
  },
  {
    name: 'Anthropic',
    icon: 'claude-color',
    badge: 'CL',
    cli: 'Claude Code',
    plan: 'Max',
    models: ['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Fable 5.2'],
  },
  { name: 'Ollama', icon: 'ollama', badge: 'OL', models: ['Llama 3.3', 'Qwen 3'], local: true },
  {
    name: 'Gemini',
    icon: 'gemini-color',
    badge: 'GE',
    cli: 'Gemini',
    plan: 'Pro',
    models: ['Gemini 3 Pro', 'Gemini 3 Flash'],
  },
  { name: 'OpenRouter', icon: 'openrouter', badge: 'OR', models: ['DeepSeek R1', 'Kimi K2'], key: true },
  { name: 'xAI', icon: 'xai', badge: 'XA', models: ['Grok 4.6'] },
];
const [codex, claude, , gemini] = providers;
const subscriptions = [claude, codex, gemini];
claude.connected = true;
codex.connected = true;
const favorites = [codex.models[0], ...claude.models];
let selected = favorites[1];
let effort = 'High';
let source = null;
const check = '<svg viewBox="0 0 24 24"><path d="m4 12 5 5L20 6"/></svg>';
const short = (model) =>
  model
    .replace('Claude ', '')
    .replace('GPT-6.3-Astra', 'Astra')
    .replace('GPT-5.4 Mini', '5.4 Mini')
    .replace('Gemini 3 ', '3 ');
const owner = (model) => providers.find((provider) => provider.models.includes(model));

function logo(provider, badge = false) {
  return `<span class="logo"><img alt="" src="icons/${provider.icon}.svg">${badge ? `<b class="${provider.icon}">${provider.badge}</b>` : ''}</span>`;
}

function route() {
  const params = new URLSearchParams(location.search);
  for (const key of ['variant', 'screen']) {
    const buttons = [...document.querySelectorAll(`button[data-${key}]`)];
    const current = buttons.find((button) => button.dataset[key] === params.get(key)) || buttons[0];
    for (const button of buttons) {
      button.setAttribute('aria-pressed', button === current);
      button.onclick = () => {
        params.set(key, button.dataset[key]);
        history.pushState(null, '', '?' + params);
        route();
      };
    }
    document.body.dataset[key] = current.dataset[key];
  }
  $('#picker').hidden = document.body.dataset.screen !== 'picker';
  $('#settings').hidden = !$('#picker').hidden;
  togglePanel(true);
}
window.onpopstate = route;

function togglePanel(open) {
  $('#panel').hidden = !open;
  $('#trigger').setAttribute('aria-expanded', open);
  if (open && !$('#picker').hidden) $('#search').focus({ preventScroll: true });
}
$('#trigger').onclick = () => togglePanel($('#panel').hidden);
$('.composer input').onfocus = () => togglePanel(false);

function rail() {
  const aside = $('aside');
  aside.replaceChildren();
  for (const provider of [null, ...providers]) {
    const button = document.createElement('button');
    button.title = provider?.name || 'Favorites';
    button.setAttribute('aria-label', button.title);
    button.setAttribute('aria-pressed', source === provider);
    button.innerHTML = provider
      ? logo(provider, true)
      : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="m12 2 3.2 6.5 7.2 1-5.2 5.1 1.2 7.1-6.4-3.4-6.4 3.4 1.2-7.1-5.2-5.1 7.2-1z"/></svg>';
    button.onclick = () => {
      source = provider;
      $('#search').value = '';
      rail();
      rows();
      $('#search').focus();
    };
    aside.append(button);
  }
  const add = document.createElement('button');
  add.title = 'Manage providers';
  add.setAttribute('aria-label', add.title);
  add.textContent = '+';
  add.onclick = () => $('button[data-screen=settings]').click();
  aside.append(add);
}

function rows() {
  const query = $('#search').value.toLowerCase().trim();
  const models = source?.models || favorites;
  const list = $('#rows');
  list.replaceChildren();
  for (const model of models.filter((name) => name.toLowerCase().includes(query))) {
    const button = document.createElement('button');
    const index = favorites.indexOf(model);
    button.setAttribute('aria-pressed', model === selected);
    button.innerHTML = logo(owner(model), true) + model + (index >= 0 ? `<kbd>Ctrl+${index + 1}</kbd>` : '');
    button.onclick = () => select(model);
    list.append(button);
  }
  if (!list.children.length) list.textContent = 'No matching models';
}
$('#search').oninput = rows;
function select(model) {
  selected = model;
  $('#active').textContent = short(model);
  $('#trigger').innerHTML = logo(owner(model)) + short(model) + ' · ' + effort + ' ⌃';
  rows();
  const options = $('#efforts');
  options.replaceChildren();
  for (const value of ['Low', 'Medium', 'High', 'Extra High', 'Max']) {
    const button = document.createElement('button');
    button.setAttribute('aria-pressed', effort === value);
    button.innerHTML =
      value + (value === 'Medium' ? '<small>Default</small>' : '') + (effort === value ? check : '');
    button.onclick = () => {
      effort = value;
      select(selected);
    };
    options.append(button);
  }
}

document.addEventListener('keydown', (event) => {
  if ($('#picker').hidden) return;
  if (event.key === 'Escape') {
    togglePanel(false);
    $('#trigger').focus();
  }
  if (event.ctrlKey && /^[1-4]$/.test(event.key)) {
    event.preventDefault();
    source = null;
    $('#search').value = '';
    rail();
    select(favorites[Number(event.key) - 1]);
  }
  if (event.target === $('#search') && event.key === 'Enter') $('#rows button')?.click();
});
function switchLabel(id, alternative) {
  const label = $(id + ' span');
  $(id).onclick = () => {
    [label.textContent, alternative] = [alternative, label.textContent];
  };
}
switchLabel('#mode', 'Chat');
switchLabel('#access', 'Ask first');

function connection(provider, subscription) {
  const row = document.createElement('div');
  const connected = subscription ? provider.connected : provider.key;
  const name = subscription ? provider.cli + ' CLI' : provider.name;
  const status = connected
    ? 'Connected'
    : subscription
      ? 'Signed out'
      : provider.local
        ? 'Offline'
        : 'No key';
  const action = subscription
    ? connected
      ? 'Reconnect'
      : 'Sign in'
    : provider.local
      ? connected
        ? 'Disconnect'
        : 'Connect'
      : connected
        ? 'Edit key'
        : 'Add key';
  const account = connected ? ` · dustin@example.com <em>${provider.plan}</em>` : '';
  const detail = subscription
    ? `<small>Detected${account}</small><small>${provider.models.join(' · ')}</small>`
    : provider.local
      ? '<small>Local · No key</small>'
      : connected
        ? ' ••••••••'
        : '';
  row.innerHTML =
    logo(provider) +
    `<div>${name}${detail}</div><span class="status ${connected ? 'online' : ''}">${status}</span><button>${action}</button>`;
  row.querySelector('button').onclick = () => {
    const dialog = $('dialog');
    $('dialog h2').textContent = name;
    $('dialog p').textContent = subscription
      ? `Simulate ${provider.cli}’s native login as dustin@example.com (${provider.plan}).`
      : provider.local
        ? 'Simulate a local Ollama connection change.'
        : 'Use a masked sample key. No credentials are stored.';
    $('dialog input').hidden = subscription || provider.local;
    $('dialog input').value = '';
    $('#confirm').textContent = subscription ? action : provider.local ? action : 'Fill sample key';
    $('#confirm').onclick = (event) => {
      if (!$('dialog input').hidden && !$('dialog input').value) {
        event.preventDefault();
        $('dialog input').value = 'sample-only';
        $('#confirm').textContent = 'Connect';
        return;
      }
      if (subscription) provider.connected = true;
      else provider.key = provider.local ? !connected : true;
      settings();
    };
    dialog.showModal();
  };
  return row;
}
function settings() {
  $('#subscriptions').replaceChildren(...subscriptions.map((provider) => connection(provider, true)));
  $('#keys').replaceChildren(...providers.map((provider) => connection(provider, false)));
}
rail();
select(selected);
settings();
route();
