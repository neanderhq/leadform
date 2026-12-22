import { campaignFields, maxCampaignValueLength, maxEstimateAssumptionsLength, maxEstimateInput, maxEstimateUnitLength, maxFollowUpRules, maxQueueNameLength, readCampaign, routingChoices, validEmail } from './validation.js';
const app = document.querySelector('#app');
const questionTypes = [['short','Short text'],['email','Email'],['number','Number'],['multiple','Multiple choice'],['yesno','Yes / No'],['rating','Rating (1–5)']];
const defaults = { primary: '#171717', background: '#ffffff', text: '#171717', logo:'' };
let currentForm = null;
let editorDirty = false;
let currentRoute = location.pathname;
const esc = (value='') => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const api = async (url, options={}) => {
  // Fetch the current session token for owner writes, including after login rotates the session.
  const ownerWrite = options.method && !['GET', 'HEAD'].includes(options.method) && !url.startsWith('/api/public/');
  const csrf = ownerWrite ? await (await fetch('/api/session')).json() : null;
  const response = await fetch(url, { ...options, headers:{ ...(csrf ? {'X-CSRF-Token':csrf.csrfToken} : {}), ...(options.body ? {'Content-Type':'application/json'} : {}), ...(options.headers||{}) } });
  let body = {};
  try { body = await response.json(); } catch {}
  if (!response.ok) throw Object.assign(new Error(body.error || `Request failed (${response.status})`), { status:response.status, body });
  return body;
};
const json = value => JSON.stringify(value);
const leaveEditorMessage = 'You have unsaved changes. Leave this page and discard them?';
const go = url => {
  if (editorDirty && !confirm(leaveEditorMessage)) return;
  editorDirty = false;
  history.pushState({}, '', url);
  currentRoute = url;
  return route();
};
window.addEventListener('popstate', () => {
  if (editorDirty && !confirm(leaveEditorMessage)) {
    history.pushState({}, '', currentRoute);
    return;
  }
  editorDirty = false;
  currentRoute = location.pathname;
  route();
});
window.addEventListener('beforeunload', event => {
  if (!editorDirty) return;
  event.preventDefault();
  event.returnValue = '';
});
const ICONS = {
  plus:'<path d="M5 12h14"/><path d="M12 5v14"/>',
  pencil:'<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  trash:'<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  inbox:'<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  eye:'<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  link:'<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  code:'<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  save:'<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
  send:'<path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z"/><path d="m21.854 2.147-10.94 10.939"/>',
  download:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  filter:'<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  search:'<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  bell:'<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  image:'<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  x:'<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check:'<path d="M20 6 9 17l-5-5"/>',
  copy:'<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c2 0 2 .9 2 2"/>',
  refresh:'<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  settings:'<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  logOut:'<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  forms:'<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  arrowLeft:'<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  arrowRight:'<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  arrowUp:'<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  arrowDown:'<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  chevronLeft:'<path d="m15 18-6-6 6-6"/>',
  chevronRight:'<path d="m9 18 6-6-6-6"/>',
  chevronDown:'<path d="m6 9 6 6 6-6"/>',
  user:'<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
let workspaceInitial = localStorage.getItem('leadform-workspace-initial') ?? '';
const avatarContent = () => workspaceInitial ? esc(workspaceInitial) : icon('user');
function setWorkspaceInitial(name) {
  workspaceInitial = String(name ?? '').trim().charAt(0).toUpperCase();
  localStorage.setItem('leadform-workspace-initial', workspaceInitial);
  document.querySelectorAll('[data-avatar]').forEach(node => { node.innerHTML = DOMPurify.sanitize(avatarContent()); });
}
function formatDate(value) { return new Intl.DateTimeFormat(undefined,{dateStyle:'medium'}).format(new Date(value)); }
function formatDateTime(value) { return new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'}).format(new Date(value)); }
function authBrand() { return '<div class="auth-brand"><img src="/leadform-logo.png" alt="" width="44" height="44">Neander Lead Capture Forms</div>'; }
function authFooter() { return '<p class="auth-footer">Build forms. Collect responses. Export anytime.</p>'; }
function header(active='/') {
  const current = href => active === href ? ' active" aria-current="page' : '';
  return `<header class="topbar"><a class="wordmark" href="/" data-nav="/"><img class="wordmark-logo" src="/leadform-logo.png" alt="" width="28" height="28">Neander Lead Capture Forms</a><nav class="top-actions" aria-label="Main"><a class="button ghost${current('/')}" href="/" data-nav="/">${icon('forms')}Your forms</a><div class="popover-wrap"><button class="avatar-button" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu" data-popover-toggle><span class="avatar" data-avatar>${avatarContent()}</span>${icon('chevronDown')}</button><div class="popover menu" role="menu" aria-label="Account" data-popover-panel hidden><a class="menu-item${current('/workspace')}" role="menuitem" href="/workspace" data-nav="/workspace">${icon('settings')}Workspace settings</a><div class="menu-separator" role="separator"></div><button class="menu-item" role="menuitem" type="button" data-logout>${icon('logOut')}Sign out</button></div></div></nav></header>`;
}
function showToast(message) { const node=document.createElement('div');node.className='toast';node.textContent=message;document.body.append(node);setTimeout(()=>node.remove(),2100); }

async function route() {
  const pathname=location.pathname;
  if (pathname.startsWith('/embed/')) return publicView(decodeURIComponent(pathname.slice(7)), false, true);
  if (pathname.startsWith('/f/')) return publicView(decodeURIComponent(pathname.slice(3)), false);
  if (pathname.startsWith('/preview/')) return publicView(decodeURIComponent(pathname.slice(9)), true);
  if (pathname.startsWith('/responses/')) return responsesView(decodeURIComponent(pathname.slice(11)));
  if (pathname.startsWith('/edit/')) return editorView(decodeURIComponent(pathname.slice(6)));
  const state=await api('/api/session');
  if (!state.owner) return loginView(state);
  if (pathname === '/workspace') return workspaceView();
  return dashboardView();
}
async function loginView(state) {
  state = state || await api('/api/session');
  const url = new URL(location.href);
  const code = url.searchParams.get('oobCode');
  if (code) {
    url.searchParams.delete('oobCode');
    history.replaceState({}, '', url);
  }
  if (!state.ownerReady) return publisherSetupView(code);
  const label = state.legacyOwner ? 'Username' : 'Email address';
  const entry = state.legacyOwner ? 'type="text" value="admin"' : 'type="email"';
  app.innerHTML=DOMPurify.sanitize(`<main class="login-wrap">${authBrand()}<form class="login-card" id="login-form"><h1>Welcome back</h1><p>Sign in to manage your forms and responses.</p><div class="field"><label for="username">${label}</label><input id="username" name="username" ${entry} autocomplete="username" required></div><div class="field"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required></div><div id="login-error" class="error" role="alert"></div><button class="button primary" type="submit">Sign in</button></form>${authFooter()}</main>`);
  const form = document.querySelector('#login-form');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await api('/api/login', { method:'POST', body:json(Object.fromEntries(new FormData(form))) });
      await go('/');
    } catch (error) {
      form.querySelector('#login-error').textContent = error.message;
      form.elements.password.select();
    } finally {
      button.disabled = false;
    }
  });
}
function publisherSetupView(code) {
  const title = code ? 'Create your owner account' : 'Set up Neander Lead Capture Forms';
  const description = code
    ? 'Enter the email address that received the link and choose a password.'
    : 'Use the email address you published with in Neander.';
  app.innerHTML = DOMPurify.sanitize(`<main class="login-wrap">${authBrand()}
    <form class="login-card" id="owner-setup-form">
      <h1 tabindex="-1">${title}</h1><p>${description}</p>
      <div class="field"><label for="owner-email">Email address</label><input id="owner-email" name="email" type="email" autocomplete="username" required></div>
      ${code ? '<div class="field"><label for="owner-password">Password</label><input id="owner-password" name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></div>' : ''}
      <p id="setup-feedback" tabindex="-1" hidden></p>
      <button class="button primary" type="submit">${code ? 'Create owner account' : 'Send sign-in link'}</button>
      ${code ? '<div class="auth-secondary"><button class="button" type="button" id="replace-link">Request a new sign-in link</button></div>' : ''}
    </form>${authFooter()}
  </main>`);
  const form = document.querySelector('#owner-setup-form');
  const message = form.querySelector('#setup-feedback');
  form.querySelector('h1').focus();
  form.querySelector('#replace-link')?.addEventListener('click', () => publisherSetupView());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    message.hidden = true;
    const fields = Object.fromEntries(new FormData(form));
    try {
      const result = await api(code ? '/api/owner/setup' : '/api/owner/setup-link', {
        method:'POST', body:json(code ? { ...fields, code } : fields),
      });
      if (code) return await go('/');
      message.className = 'hint';
      message.setAttribute('role','status');
      message.textContent = result.message;
    } catch (error) {
      message.className = 'error';
      message.setAttribute('role','alert');
      message.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
    message.hidden = false;
    message.focus();
  });
}
async function workspaceView(initialState) {
  try {
    const initial = Boolean(initialState);
    const state = initialState ?? await api('/api/workspace');
    setWorkspaceInitial(state.name);
    if (location.pathname !== (initial ? '/' : '/workspace')) return;
    const body = `
      <form id="workspace-form" class="${initial ? 'login-card' : 'panel workspace-panel'}" novalidate>
        ${initial ? '<h1>Set up your workspace</h1><p>Name the workspace where you’ll manage your forms and responses.</p>' : ''}
        <div class="field">
          <label for="workspace-name">Workspace name</label>
          <input class="control" id="workspace-name" required maxlength="80" autocomplete="organization" placeholder="Your team or company name" value="${esc(state.name ?? '')}">
        </div>
        ${initial ? '' : `<div class="field">
          <label for="alert-recipient">Response alert email (optional)</label>
          <input class="control" id="alert-recipient" type="email" maxlength="254" aria-describedby="alert-recipient-help" value="${esc(state.alertRecipient)}">
          <p class="hint" id="alert-recipient-help">${state.emailAvailable ? 'Use a mailbox you’re authorized to receive alerts in. Changing the address turns off alerts until you enable them again on each form.' : 'This app has no Neander email binding. Alerts require managed email and an alert address.'}</p>
        </div>`}
        <p class="error workspace-message" id="workspace-error" role="alert"></p>
        <p class="workspace-message" id="workspace-status" role="status"></p>
        <button class="button primary" type="submit">${initial ? 'Create workspace' : `${icon('check')}Save settings`}</button>
        ${initial ? '<button class="button ghost" id="setup-sign-out" type="button">Sign out</button>' : ''}
      </form>`;
    app.innerHTML = DOMPurify.sanitize(initial
      ? `<main class="login-wrap">${authBrand()}${body}${authFooter()}</main>`
      : `<main class="shell">${header('/workspace')}<h1 class="page-title">Workspace settings</h1>${body}</main>`);
    const form = document.querySelector('#workspace-form');
    const button = form.querySelector('[type=submit]');
    const name = form.querySelector('#workspace-name');
    const recipient = form.querySelector('#alert-recipient');
    const errorMessage = form.querySelector('#workspace-error');
    const status = form.querySelector('#workspace-status');
    if (initial) name.focus();
    form.querySelector('#setup-sign-out')?.addEventListener('click', async () => {
      await api('/api/logout', {method:'POST'});
      await go('/');
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      button.disabled = true;
      errorMessage.textContent = '';
      status.textContent = '';
      form.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
      try {
        await api('/api/workspace', { method:'PUT', body:json({ name: name.value, alertRecipient: recipient?.value, initial }) });
        if (initial) {
          await go('/');
          document.querySelector('#create-empty')?.focus();
        } else {
          status.textContent = 'Workspace settings saved.';
          setWorkspaceInitial(name.value);
          button.disabled = false;
          button.focus();
        }
      } catch (error) {
        errorMessage.textContent = error.message;
        const input = { name, alertRecipient: recipient }[error.body?.field];
        if (input) input.setAttribute('aria-invalid', 'true');
        button.disabled = false;
        (input ?? button).focus();
        if (initial && error.status === 409) {
          const returnLink = document.createElement('a');
          returnLink.href = '/';
          returnLink.textContent = 'Open your forms';
          returnLink.className = 'button';
          button.replaceWith(returnLink);
          returnLink.focus();
        }
      }
    });
  } catch (error) {
    if (error.status === 401) return loginView();
    app.textContent = error.message;
  }
}
async function dashboardView() {
  try {
    const [forms,workspace]=await Promise.all([api('/api/forms'),api('/api/workspace')]);
    setWorkspaceInitial(workspace.name);
    if (!forms.length && !workspace.name && location.pathname === '/') return workspaceView(workspace);
    app.innerHTML=DOMPurify.sanitize(`<main class="shell">${header('/')}<section class="dashboard-head"><div><p class="eyebrow workspace-name">${esc(workspace.name ?? 'Workspace')}</p><h1 class="page-title">Your forms</h1><p class="intro muted">Create a form and gather the responses that matter.</p></div>${forms.length ? `<button class="button primary" id="create">${icon('plus')}Create form</button>` : ''}</section>${forms.length?`<section class="form-list">${forms.map(form=>`<article class="form-card"><div><h2 class="form-title">${esc(form.title)}</h2><div class="form-meta">${form.response_count} ${form.response_count===1?'response':'responses'} · ${publicationLabel(form)} · Created ${formatDate(form.created_at)}</div></div><div class="row-actions"><button class="button small" data-response="${form.id}">${icon('inbox')}View responses</button><button class="button small" data-edit="${form.id}">${icon('pencil')}Edit</button><button class="button small ghost danger" data-delete="${form.id}">${icon('trash')}Delete</button></div></article>`).join('')}</section>`:`<section class="empty"><h2>No forms yet</h2><p>Create your first form to start collecting responses.</p><button class="button primary" id="create-empty">${icon('plus')}Create your first form</button></section>`}</main>`);
    const create=async()=>{try{const form=await api('/api/forms',{method:'POST',body:'{}'});go(`/edit/${form.id}`)}catch(error){showToast(error.message)}};
    document.querySelector('#create')?.addEventListener('click',create);document.querySelector('#create-empty')?.addEventListener('click',create);
    document.querySelectorAll('[data-edit]').forEach(button=>button.onclick=()=>go(`/edit/${button.dataset.edit}`));
    document.querySelectorAll('[data-response]').forEach(button=>button.onclick=()=>go(`/responses/${button.dataset.response}`));
    document.querySelectorAll('[data-delete]').forEach(button=>button.onclick=async()=>{const form=forms.find(item=>item.id===button.dataset.delete);if(!confirm(`Delete “${form.title}” and all its responses?`))return;try{await api(`/api/forms/${form.id}`,{method:'DELETE'});dashboardView()}catch(error){showToast(error.message)}});
  } catch(error) { if(error.status===401)return loginView(false); app.innerHTML=DOMPurify.sanitize(`<main class="shell"><p class="error">${esc(error.message)}</p></main>`); }
}
function questionTemplate(question,index,questions) {
  const types=questionTypes.map(([value,label])=>`<option value="${value}" ${question.type===value?'selected':''}>${label}</option>`).join('');
  const destinations=[['','Next question (in order)'],...questions.flatMap((q,questionIndex)=>questionIndex>index?[[q.id,`${questionIndex+1}. ${q.title||'Untitled question'}`]]:[]),['end','End form']];
  const select=(value,useDefault=false)=>`${useDefault?'<option value="default">Use default step</option>':''}${destinations.map(([id,label])=>`<option value="${esc(id)}" ${String(value??'')===id?'selected':''}>${esc(label)}</option>`).join('')}`;
  let branching='';
  if(question.type==='multiple'||question.type==='yesno') {
    const choices=question.type==='multiple'?(question.options||[]):['Yes','No'];
    branching=`<div class="branch-box"><p class="label">Branching</p>${choices.map(choice=>`<div class="branch-row"><label>${esc(choice)}</label><select data-rule="${esc(choice)}" aria-label="If ${esc(choice)}, go to">${select(question.rules?.[choice]??'default',true)}</select></div>`).join('')}<div class="branch-row"><label>Default / all other answers</label><select data-default-next aria-label="Default next step">${select(question.defaultNext)}</select></div></div>`;
  }
  return `<article class="question-card" data-question="${esc(question.id)}"><div class="question-top"><span class="question-index">Question ${index+1}</span><div class="question-tools"><button type="button" data-up aria-label="Move question up" title="Move up" ${index===0?'disabled':''}>${icon('arrowUp')}</button><button type="button" data-down aria-label="Move question down" title="Move down" ${index===questions.length-1?'disabled':''}>${icon('arrowDown')}</button><button type="button" data-remove aria-label="Delete question" title="Delete question">${icon('trash')}</button></div></div><input class="control question-title-input" data-qtitle value="${esc(question.title)}" aria-label="Question ${index+1} text" placeholder="Write your question"><div class="question-error" data-question-error role="alert"></div><div class="two-col"><label class="field"><span class="label">Question type</span><select class="control" data-type>${types}</select></label><label class="toggle"><input type="checkbox" data-required ${question.required?'checked':''}> Required</label></div>${question.type==='multiple'?`<div class="option-list">${(question.options||[]).map((option,i)=>`<div class="option-row"><input class="control" data-option="${i}" value="${esc(option)}" aria-label="Choice ${i+1}"><button type="button" class="button small" data-remove-option="${i}" aria-label="Remove choice">${icon('x')}</button></div>`).join('')}</div><button type="button" class="button small" data-add-option>${icon('plus')}Add option</button>`:''}${branching}</article>`;
}
async function editorView(id) {
  try {
    currentForm=await api(`/api/forms/${id}`);
    renderEditor();
  } catch(error) { if(error.status===401)return loginView(false);app.innerHTML=DOMPurify.sanitize(`<main class="shell"><button class="button" data-nav="/">${icon('arrowLeft')}Dashboard</button><p class="error">${esc(error.message)}</p></main>`); }
}
function editorSnapshot(estimate_rule) {
  const title=document.querySelector('#form-title')?.value??currentForm.title;
  const description=document.querySelector('#form-description')?.value??currentForm.description;
  const questions=[...document.querySelectorAll('.question-card')].map(card=>{
    const original=currentForm.questions.find(q=>q.id===card.dataset.question) || {};
    const type=card.querySelector('[data-type]').value;
    const question={id:original.id,title:card.querySelector('[data-qtitle]').value,type,required:card.querySelector('[data-required]').checked,options:type==='multiple'?[...card.querySelectorAll('[data-option]')].map(input=>input.value):[],rules:{},defaultNext:card.querySelector('[data-default-next]')?.value||''};
    card.querySelectorAll('[data-rule]').forEach(select=>question.rules[select.dataset.rule]=select.value);
    return question;
  });
  const design={primary:document.querySelector('#primary-color')?.value||currentForm.design?.primary||defaults.primary,background:document.querySelector('#background-color')?.value||currentForm.design?.background||defaults.background,text:document.querySelector('#text-color')?.value||currentForm.design?.text||defaults.text,logo:document.querySelector('#logo-url')?.value??currentForm.design?.logo??''};
  const capture_campaign = document.querySelector('#capture-campaign').checked;
  return {...currentForm,title,description,questions,design,capture_campaign,estimate_rule};
}
// Leave preview for the page it was opened from: the editor tab that opened it when that tab is still
// open, otherwise the page recorded when Preview was clicked, otherwise the form's editor.
function exitPreview(formId) {
  const editorPath = `/edit/${encodeURIComponent(formId)}`;
  const saved = sessionStorage.getItem('leadform-preview-return') || '';
  const returnPath = saved.startsWith('/') && !saved.startsWith('//') && !saved.startsWith('/preview/') ? saved : editorPath;
  let opener = null;
  try { opener = window.opener && !window.opener.closed && window.opener.location.origin === location.origin ? window.opener : null; } catch { opener = null; }
  if (opener) {
    opener.focus();
    window.close();
    setTimeout(() => { if (!window.closed) location.assign(returnPath); }, 200);
    return;
  }
  location.assign(returnPath);
}
function publicationTone(form) {
  if (form.published_version === null) return 'draft';
  return form.published_version === form.draft_version ? 'live' : 'changes';
}
function publicationLabel(form) {
  if (form.published_version === null) return 'Draft only';
  return form.published_version === form.draft_version ? 'Published' : 'Published · Draft changes';
}
const COLOR_PRESETS = ['#171717', '#525252', '#a3a3a3', '#e5e5e5', '#f5f5f5', '#ffffff', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777'];
const normalizeHex = value => {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(value).trim());
  return match ? `#${match[1].toLowerCase()}` : null;
};
const hexToHsv = hex => {
  const [r, g, b] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  let h = 0;
  if (delta) h = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { h: (h * 60 + 360) % 360, s: max ? delta / max : 0, v: max };
};
const hsvToHex = ({ h, s, v }) => {
  const channel = n => {
    const k = (n + h / 60) % 6;
    return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(5)}${channel(3)}${channel(1)}`;
};
function colorField(id, label, value) {
  const hex = normalizeHex(value) ?? '#000000';
  return `<label for="${id}-hex">${esc(label)}</label><div class="color-field popover-wrap"><button type="button" class="color-swatch" style="--swatch:${hex}" aria-label="Choose ${esc(label.toLowerCase())}" aria-haspopup="dialog" aria-expanded="false" data-popover-toggle></button><div class="popover color-popover" role="dialog" aria-label="${esc(label)}" data-popover-panel data-color-picker="${id}" hidden></div><input class="control color-hex" id="${id}-hex" value="${hex}" maxlength="7" spellcheck="false" autocomplete="off"><input type="hidden" id="${id}" value="${hex}"></div>`;
}
function mountColorPickers(root) {
  for (const panel of root.querySelectorAll('[data-color-picker]')) {
    const store = root.querySelector(`#${panel.dataset.colorPicker}`);
    const text = root.querySelector(`#${panel.dataset.colorPicker}-hex`);
    const swatch = panel.previousElementSibling;
    let hsv = hexToHsv(store.value);
    panel.innerHTML = DOMPurify.sanitize(`<div class="color-area" tabindex="0" role="slider" aria-label="Saturation and brightness" aria-valuemin="0" aria-valuemax="100"><span class="color-area-handle"></span></div><input class="hue-slider" type="range" min="0" max="359" aria-label="Hue"><div class="color-presets">${COLOR_PRESETS.map(color => `<button type="button" class="color-preset" style="--swatch:${color}" data-preset="${color}" aria-label="${color}"></button>`).join('')}</div>`);
    const area = panel.querySelector('.color-area');
    const handle = panel.querySelector('.color-area-handle');
    const hue = panel.querySelector('.hue-slider');
    const paint = () => {
      const hex = hsvToHex(hsv);
      area.style.setProperty('--hue', `hsl(${Math.round(hsv.h)} 100% 50%)`);
      handle.style.left = `${hsv.s * 100}%`;
      handle.style.top = `${(1 - hsv.v) * 100}%`;
      handle.style.setProperty('--swatch', hex);
      area.setAttribute('aria-valuenow', String(Math.round(hsv.v * 100)));
      area.setAttribute('aria-valuetext', hex);
      hue.value = String(Math.round(hsv.h));
      swatch.style.setProperty('--swatch', hex);
      panel.querySelectorAll('[data-preset]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.preset === hex)));
      return hex;
    };
    const commit = (fromText = false) => {
      const hex = paint();
      if (!fromText) text.value = hex;
      if (store.value === hex) return;
      store.value = hex;
      store.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const pick = event => {
      const box = area.getBoundingClientRect();
      hsv = { ...hsv, s: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), v: 1 - Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) };
      commit();
    };
    area.addEventListener('pointerdown', event => { area.setPointerCapture(event.pointerId); pick(event); });
    area.addEventListener('pointermove', event => { if (area.hasPointerCapture(event.pointerId)) pick(event); });
    area.addEventListener('keydown', event => {
      const step = event.shiftKey ? 0.1 : 0.02;
      const moves = { ArrowLeft: ['s', -step], ArrowRight: ['s', step], ArrowUp: ['v', step], ArrowDown: ['v', -step] }[event.key];
      if (!moves) return;
      event.preventDefault();
      hsv = { ...hsv, [moves[0]]: Math.min(1, Math.max(0, hsv[moves[0]] + moves[1])) };
      commit();
    });
    hue.addEventListener('input', () => { hsv = { ...hsv, h: Number(hue.value) }; commit(); });
    panel.addEventListener('click', event => {
      const preset = event.target.closest('[data-preset]');
      if (preset) { hsv = hexToHsv(preset.dataset.preset); commit(); }
    });
    text.addEventListener('input', () => {
      const hex = normalizeHex(text.value);
      if (hex) { hsv = hexToHsv(hex); commit(true); }
    });
    text.addEventListener('blur', () => { text.value = store.value; });
    paint();
  }
}
function setOptions(select, choices, selected) {
  select.replaceChildren(...choices.map(([value, label]) => new Option(label, value)));
  select.value = choices.some(([value]) => value === selected) ? selected : '';
}

function mountFollowUpRouting(markUnsaved) {
  document.querySelector('#questions').closest('.panel').insertAdjacentHTML('afterend', DOMPurify.sanitize(`
    <section class="panel follow-up-panel" aria-labelledby="follow-up-heading">
      <h2 id="follow-up-heading" class="section-label">Follow-up queues</h2>
      <p class="hint">The first matching rule assigns the queue. Other responses go to the default queue. Publish to apply changes.</p>
      <label class="field"><span class="label">Default queue</span>
        <input class="control" id="follow-up-default" maxlength="${maxQueueNameLength}">
      </label>
      <div id="follow-up-rules"></div>
      <button class="button" id="add-follow-up-rule" type="button">${icon('plus')}Add routing rule</button>
    </section>
  `));
  const defaultQueue = document.querySelector('#follow-up-default');
  const rules = document.querySelector('#follow-up-rules');
  const addRule = document.querySelector('#add-follow-up-rule');
  const updateChoices = () => {
    const questions = currentForm.questions;
    const available = questions.filter(question => routingChoices(question).some(Boolean));
    addRule.disabled = !available.length || currentForm.follow_up_routing.rules.length >= maxFollowUpRules;
    [...rules.children].forEach((row, index) => {
      const rule = currentForm.follow_up_routing.rules[index];
      const question = questions.find(item => item.id === rule.questionId);
      setOptions(row.querySelector('[data-routing-question]'),
        [['', 'Choose a question'], ...available.map(item => [item.id, item.title || `Question ${questions.indexOf(item) + 1}`])],
        rule.questionId,
      );
      setOptions(row.querySelector('[data-routing-choice]'),
        [['', 'Choose an answer'], ...routingChoices(question).filter(Boolean).map(choice => [choice, choice])],
        rule.choice,
      );
    });
  };
  const renderRules = () => {
    rules.innerHTML = DOMPurify.sanitize(currentForm.follow_up_routing.rules.map((rule, index) => `
      <fieldset class="follow-up-rule">
        <legend>Rule ${index + 1}</legend>
        <div class="two-col">
          <label class="field"><span class="label">Choice question</span><select class="control" data-routing-question></select></label>
          <div class="field">
            <label class="label" for="follow-up-answer-${index}">Answer</label>
            <select class="control" id="follow-up-answer-${index}" data-routing-choice></select>
          </div>
        </div>
        <label class="field"><span class="label">Queue name</span>
          <input class="control" data-routing-name value="${esc(rule.queue)}" maxlength="${maxQueueNameLength}">
        </label>
        <button class="button small" type="button" data-routing-remove>Remove rule</button>
      </fieldset>
    `).join(''));
    updateChoices();
  };
  defaultQueue.value = currentForm.follow_up_routing.defaultQueue;
  defaultQueue.oninput = () => {
    currentForm.follow_up_routing.defaultQueue = defaultQueue.value;
    markUnsaved();
  };
  rules.oninput = event => {
    if (!event.target.matches('[data-routing-name]')) return;
    currentForm.follow_up_routing.rules[[...rules.children].indexOf(event.target.closest('fieldset'))].queue = event.target.value;
    markUnsaved();
  };
  rules.onchange = event => {
    if (!event.target.matches('select')) return;
    const rule = currentForm.follow_up_routing.rules[[...rules.children].indexOf(event.target.closest('fieldset'))];
    if (event.target.matches('[data-routing-question]')) {
      rule.questionId = event.target.value;
      rule.choice = '';
      updateChoices();
    } else {
      rule.choice = event.target.value;
    }
    markUnsaved();
  };
  rules.onclick = event => {
    const button = event.target.closest('[data-routing-remove]');
    if (!button) return;
    const index = [...rules.children].indexOf(button.closest('fieldset'));
    currentForm.follow_up_routing.rules.splice(index, 1);
    markUnsaved();
    renderRules();
    (rules.children[index]?.querySelector('[data-routing-question]') ?? (addRule.disabled ? defaultQueue : addRule)).focus();
  };
  addRule.onclick = () => {
    currentForm.follow_up_routing.rules.push({ questionId: '', choice: '', queue: '' });
    markUnsaved();
    renderRules();
    rules.lastElementChild.querySelector('[data-routing-question]').focus();
  };
  renderRules();
  return updateChoices;
}

function mountEstimate(markUnsaved) {
  document.querySelector('#questions').closest('.panel').insertAdjacentHTML('afterend', DOMPurify.sanitize(`
    <section class="panel follow-up-panel" id="estimate-editor" aria-labelledby="estimate-heading">
      <h2 id="estimate-heading" class="section-label">Response estimate</h2>
      <label class="alert-toggle"><input type="checkbox" id="estimate-enabled"> Show an estimated range after submission</label>
      <div id="estimate-fields" hidden>
        <p class="hint">The quantity and rates accept up to two decimal places. Publish to apply changes.</p>
        <label class="field">Quantity question <select class="control" id="estimate-quantity"></select></label>
        <label class="field">Rate by answer <select class="control" id="estimate-choice"></select></label>
        <label class="field">Estimate units <input class="control" id="estimate-unit" maxlength="${maxEstimateUnitLength}" placeholder="e.g. credits"></label>
        <label class="field">Assumptions <input class="control" id="estimate-assumptions" maxlength="${maxEstimateAssumptionsLength}"></label>
        <div id="estimate-rates"></div>
      </div>
    </section>
  `));
  const panel = document.querySelector('#estimate-editor');
  const enabled = panel.querySelector('#estimate-enabled');
  const fields = panel.querySelector('#estimate-fields');
  const quantity = panel.querySelector('#estimate-quantity');
  const choice = panel.querySelector('#estimate-choice');
  const unit = panel.querySelector('#estimate-unit');
  const assumptions = panel.querySelector('#estimate-assumptions');
  const rates = panel.querySelector('#estimate-rates');
  const readRates = () => [...rates.children].map(row => ({
    choice: row.dataset.choice,
    low: row.querySelector('[data-low]').value,
    high: row.querySelector('[data-high]').value,
  }));
  const renderRates = previous => {
    const available = choice.value
      ? routingChoices(currentForm.questions.find(question => question.id === choice.value)).filter(Boolean)
      : [''];
    if (available.length === rates.children.length
        && available.every((answer, index) => rates.children[index].dataset.choice === answer)) return;
    rates.innerHTML = DOMPurify.sanitize(available.map(answer => {
      const rate = previous.find(item => item.choice === answer);
      return `<fieldset class="follow-up-rule" data-choice="${esc(answer)}">
        <legend>${esc(answer || 'Fixed rates')}</legend>
        <div class="two-col">
          <label class="field">Low rate per unit <input class="control" type="number" min="0" max="${maxEstimateInput}" step="0.01" data-low value="${esc(rate?.low ?? '')}"></label>
          <label class="field">High rate per unit <input class="control" type="number" min="0" max="${maxEstimateInput}" step="0.01" data-high value="${esc(rate?.high ?? '')}"></label>
        </div>
      </fieldset>`;
    }).join(''));
  };
  const updateChoices = (quantityId = quantity.value, choiceId = choice.value, previous = readRates()) => {
    const questions = currentForm.questions;
    const options = predicate => questions.flatMap((question, index) => predicate(question)
      ? [[question.id, question.title || `Question ${index + 1}`]] : []);
    setOptions(quantity, [['', 'Choose a question'], ...options(question => question.type === 'number')], quantityId);
    setOptions(choice, [['', 'Use fixed rates'], ...options(question => routingChoices(question).some(Boolean))], choiceId);
    renderRates(previous);
  };
  const rule = currentForm.estimate_rule;
  enabled.checked = Boolean(rule);
  fields.hidden = !enabled.checked;
  unit.value = rule?.unit ?? '';
  assumptions.value = rule?.assumptions ?? '';
  updateChoices(rule?.quantityId, rule?.choiceId, rule?.rates);
  panel.addEventListener('input', markUnsaved);
  enabled.addEventListener('change', () => { fields.hidden = !enabled.checked; });
  choice.addEventListener('change', () => {
    rates.replaceChildren();
    renderRates([]);
  });
  return {
    updateChoices,
    read: () => enabled.checked ? {
      quantityId: quantity.value, choiceId: choice.value, unit: unit.value, assumptions: assumptions.value, rates: readRates(),
    } : null,
  };
}

function renderEditor() {
  const form=currentForm;form.design={...defaults,...form.design};form.questions ||= [];
  editorDirty=false;
  app.innerHTML=DOMPurify.sanitize(`<main class="shell editor-shell">${header('/')}<nav class="breadcrumb" aria-label="Breadcrumb"><a href="/" data-nav="/">${icon('arrowLeft')}Your forms</a><span aria-hidden="true">/</span><span aria-current="page">Edit form</span></nav><header class="editor-head"><div class="editor-heading"><div class="title-row"><h1 class="editor-title">Edit form</h1><span id="publication-state" class="status-pill" data-tone="${publicationTone(form)}">${publicationLabel(form)}</span></div><p class="editor-sharing-note">Save draft to keep your edits private. Publish updates the form at its public link.</p></div><div class="editor-actions"><span id="save-state" class="save-state" role="status"></span><div class="button-group" role="group" aria-label="Share"><button class="button icon-button" id="preview" aria-label="Preview" title="Preview">${icon('eye')}</button><button class="button icon-button" id="copy-link" aria-label="Copy link" title="Copy link">${icon('link')}</button><button class="button icon-button" id="embed-form" aria-label="Embed on website" title="Embed on website">${icon('code')}</button></div><button class="button" id="save">${icon('save')}Save draft</button><button class="button primary" id="publish">${icon('send')}<span data-label>Publish</span></button></div></header><div class="editor-layout"><section><div class="panel"><div class="field"><label for="form-title">Form title</label><input id="form-title" class="control" value="${esc(form.title)}" maxlength="200"></div><div class="field"><label for="form-description">Description</label><textarea id="form-description" class="control">${esc(form.description)}</textarea></div></div><div class="panel" style="margin-top:16px"><p class="section-label">Questions</p><div id="questions">${form.questions.map((q,i)=>questionTemplate(q,i,form.questions)).join('')}</div><button class="button" id="add-question">${icon('plus')}Add question</button></div></section><aside class="panel side-panel"><p class="section-label">Design</p><div class="color-row">${colorField('primary-color', 'Primary color', form.design.primary)}</div><div class="color-row">${colorField('background-color', 'Background', form.design.background)}</div><div class="color-row">${colorField('text-color', 'Text color', form.design.text)}</div><div class="field" style="margin-top:18px"><label for="logo-url">Logo image URL</label><div class="input-icon">${icon('image')}<input id="logo-url" class="control" type="url" placeholder="https://…" value="${esc(form.design.logo)}"></div><div class="logo-preview-wrap"><img id="logo-preview" alt="Logo preview"><span id="logo-preview-empty"></span></div></div><p class="hint">Preview includes unsaved edits. Respondents see the published version.</p></aside></div></main>`);
  mountColorPickers(app);
  const getSnapshot=()=>editorSnapshot(estimateEditor.read());
  const saveState = document.querySelector('#save-state');
  const saveButton = document.querySelector('#save');
  const publishButton = document.querySelector('#publish');
  const copyButton = document.querySelector('#copy-link');
  const embedButton = document.querySelector('#embed-form');
  const publicationState = document.querySelector('#publication-state');
  let savedForm = form;
  let editVersion = 0;
  let saving = false;
  let publishing = false;
  const updatePublication = () => {
    const hasPublicForm = savedForm.published_version !== null;
    copyButton.disabled = !hasPublicForm;
    embedButton.disabled = !hasPublicForm;
    const canPublish = !editorDirty && !saving && !publishing && savedForm.questions.length > 0
      && savedForm.draft_version !== savedForm.published_version;
    publishButton.setAttribute('aria-disabled', String(!canPublish));
    publishButton.querySelector('[data-label]').textContent = publishing ? 'Publishing…' : hasPublicForm ? 'Publish changes' : 'Publish';
    publicationState.textContent = publicationLabel(savedForm);
    publicationState.dataset.tone = publicationTone(savedForm);
  };
  const setSaveState = (message, state = '') => {
    saveState.textContent = message;
    saveState.className = ['save-state', state].filter(Boolean).join(' ');
  };
  const markUnsaved = () => {
    editVersion++;
    editorDirty = true;
    setSaveState(saving ? 'Saving earlier edits…' : 'Unsaved changes');
    updatePublication();
    document.querySelectorAll('[data-question-error]').forEach(error => error.textContent = '');
  };
  document.querySelector('#questions').closest('.panel').insertAdjacentHTML('afterend', DOMPurify.sanitize(`
    <section class="panel follow-up-panel" aria-labelledby="campaign-heading">
      <h2 id="campaign-heading" class="section-label">Campaign attribution</h2>
      <label class="alert-toggle"><input type="checkbox" id="capture-campaign"> Capture campaign parameters</label>
      <p class="hint">Publish to apply. Add ${campaignFields.join(', ')} to your public link or iframe URL.</p>
    </section>
  `));
  const captureCampaign = document.querySelector('#capture-campaign');
  captureCampaign.checked = form.capture_campaign;
  captureCampaign.addEventListener('change', markUnsaved);
  const updateRoutingChoices = mountFollowUpRouting(markUnsaved);
  const estimateEditor = mountEstimate(markUnsaved);
  const updateQuestionChoices = () => {
    updateRoutingChoices();
    estimateEditor.updateChoices();
  };
  document.querySelector('#questions').addEventListener('input', event => {
    if (event.target.matches('[data-qtitle], [data-option]')) updateQuestionChoices();
  });
  const updateLogoPreview=()=>{
    const image=document.querySelector('#logo-preview');
    const empty=document.querySelector('#logo-preview-empty');
    image.hidden=true;
    empty.hidden=false;
    image.onload=()=>{image.hidden=false;empty.hidden=true;};
    image.onerror=()=>{image.hidden=true;empty.hidden=false;};
    let url;
    try {
      const candidate = new URL(document.querySelector('#logo-url').value);
      if (candidate.protocol === 'https:' || candidate.protocol === 'http:') url = candidate.href;
    } catch { /* An unfinished or invalid URL has no preview. */ }
    if(url)image.src=url;else image.removeAttribute('src');
  };
  const renderQuestions = (id, focusSelectors = []) => {
    const container = document.querySelector('#questions');
    container.innerHTML = DOMPurify.sanitize(currentForm.questions.map((q, i) => questionTemplate(q, i, currentForm.questions)).join(''));
    attachQuestionEvents();
    updateQuestionChoices();
    const question = id && container.querySelector(`[data-question="${CSS.escape(id)}"]`);
    if (!question) return;
    for (const selector of focusSelectors) {
      const control = question.querySelector(selector);
      if (control && !control.disabled) {
        control.focus();
        break;
      }
    }
  };
  const attachQuestionEvents=()=>{
    document.querySelectorAll('.question-card').forEach(card=>{
      card.querySelector('[data-type]').onchange=()=>{const q=currentForm.questions.find(item=>item.id===card.dataset.question);q.type=card.querySelector('[data-type]').value;if(q.type==='multiple'&&!q.options?.length)q.options=['Option 1','Option 2'];markUnsaved();renderQuestions(q.id, ['[data-type]'])};
      card.querySelector('[data-qtitle]').oninput=event=>{const q=currentForm.questions.find(item=>item.id===card.dataset.question);q.title=event.target.value;markUnsaved()};
      card.querySelector('[data-required]').onchange=event=>{currentForm.questions.find(item=>item.id===card.dataset.question).required=event.target.checked;markUnsaved()};
      card.querySelectorAll('[data-option]').forEach(input=>input.oninput=event=>{const q=currentForm.questions.find(item=>item.id===card.dataset.question);const index=Number(event.target.dataset.option);const previous=q.options[index];const next=event.target.value;if(previous!==next){if(Object.hasOwn(q.rules||{},previous)){q.rules[next]=q.rules[previous];delete q.rules[previous]}const branch=[...card.querySelectorAll('[data-rule]')].find(select=>select.dataset.rule===previous);if(branch){branch.dataset.rule=next;branch.setAttribute('aria-label',`If ${next}, go to`);branch.previousElementSibling.textContent=next}}q.options[index]=next;markUnsaved()});
      card.querySelectorAll('[data-rule]').forEach(select=>select.onchange=event=>{const q=currentForm.questions.find(item=>item.id===card.dataset.question);q.rules={...q.rules,[event.target.dataset.rule]:event.target.value};markUnsaved()});
      card.querySelector('[data-default-next]')?.addEventListener('change',event=>{currentForm.questions.find(item=>item.id===card.dataset.question).defaultNext=event.target.value;markUnsaved()});
      card.querySelector('[data-add-option]')?.addEventListener('click',()=>{const q=currentForm.questions.find(item=>item.id===card.dataset.question);q.options.push(`Option ${q.options.length+1}`);markUnsaved();renderQuestions(q.id, [`[data-option="${q.options.length-1}"]`])});
      card.querySelectorAll('[data-remove-option]').forEach(button=>button.onclick=()=>{const q=currentForm.questions.find(item=>item.id===card.dataset.question);const index=Number(button.dataset.removeOption);delete q.rules?.[q.options[index]];q.options.splice(index,1);markUnsaved();renderQuestions(q.id, [`[data-option="${Math.min(index,q.options.length-1)}"]`, '[data-add-option]'])});
      card.querySelector('[data-remove]').onclick=()=>{const removedId=card.dataset.question;currentForm.questions=currentForm.questions.filter(item=>item.id!==removedId);for(const item of currentForm.questions){for(const [choice,target] of Object.entries(item.rules||{}))if(target===removedId)delete item.rules[choice];if(item.defaultNext===removedId)item.defaultNext=''}markUnsaved();renderQuestions()};
      card.querySelector('[data-up]').onclick=()=>moveQuestion(card.dataset.question,-1);
      card.querySelector('[data-down]').onclick=()=>moveQuestion(card.dataset.question,1);
    });
  };
  const moveQuestion=(questionId,step)=>{
    const index=currentForm.questions.findIndex(q=>q.id===questionId);const destination=index+step;if(destination<0||destination>=currentForm.questions.length)return;
    [currentForm.questions[index],currentForm.questions[destination]]=[currentForm.questions[destination],currentForm.questions[index]];
    const questionIndexes=new Map(currentForm.questions.map((question,questionIndex)=>[question.id,questionIndex]));let removedRules=0;
    currentForm.questions.forEach((question,questionIndex)=>{
      for(const [choice,target] of Object.entries(question.rules||{}))if(questionIndexes.has(target)&&questionIndexes.get(target)<=questionIndex){delete question.rules[choice];removedRules++;}
      if(question.defaultNext&&questionIndexes.has(question.defaultNext)&&questionIndexes.get(question.defaultNext)<=questionIndex){question.defaultNext='';removedRules++;}
    });
    markUnsaved();
    const moveControls = step < 0 ? ['[data-up]', '[data-down]'] : ['[data-down]', '[data-up]'];
    renderQuestions(questionId, [...moveControls, '[data-qtitle]']);
    if(removedRules)showToast('Removed backward branch rules. They now use the default next step.');
  };
  attachQuestionEvents();
  document.querySelector('#add-question').onclick = () => {
    const question = {id: crypto.randomUUID(), title: '', type: 'short', required: false, options: [], rules: {}, defaultNext: ''};
    currentForm.questions.push(question);
    markUnsaved();
    renderQuestions(question.id, ['[data-qtitle]']);
  };
  saveButton.onclick = async () => {
    if (saving || publishing) return;
    const version = editVersion;
    const body = json(getSnapshot());
    saving = true;
    // Keep focus on Save while the request is pending. The guard also covers keyboard activation.
    saveButton.setAttribute('aria-disabled', 'true');
    setSaveState('Saving…');
    updatePublication();
    document.querySelectorAll('[data-question-error]').forEach(error => error.textContent = '');
    try {
      const saved = await api(`/api/forms/${form.id}`, {method: 'PUT', body});
      if (!saveState.isConnected) return;
      savedForm = saved;
      if (editVersion === version) {
        currentForm = saved;
        document.querySelector('#follow-up-default').value = saved.follow_up_routing.defaultQueue;
        document.querySelectorAll('[data-routing-name]').forEach((input, index) => {
          input.value = saved.follow_up_routing.rules[index].queue;
        });
        editorDirty = false;
        setSaveState('Saved', 'ok');
        showToast('Saved');
      } else {
        setSaveState('Unsaved changes');
        showToast('Earlier edits saved');
      }
    } catch (error) {
      if (!saveState.isConnected) return;
      setSaveState(error.message, 'error');
      const questionIndex = error.body?.questionIndex;
      if (editVersion === version && Number.isInteger(questionIndex)) {
        const card = document.querySelectorAll('.question-card')[questionIndex];
        const questionError = card?.querySelector('[data-question-error]');
        if (questionError) questionError.textContent = error.message;
        card?.querySelector('[data-qtitle]')?.focus();
      }
    } finally {
      saving = false;
      saveButton.removeAttribute('aria-disabled');
      updatePublication();
    }
  };
  publishButton.onclick = async () => {
    if (publishButton.getAttribute('aria-disabled') === 'true') return;
    publishing = true;
    saveButton.setAttribute('aria-disabled', 'true');
    setSaveState('Publishing…');
    updatePublication();
    try {
      const published = await api(`/api/forms/${form.id}/publish`, {
        method: 'POST', body: json({version: savedForm.draft_version})
      });
      if (!saveState.isConnected) return;
      savedForm = published;
      setSaveState(editorDirty ? 'Unsaved changes' : 'Published', editorDirty ? '' : 'ok');
    } catch (error) {
      if (saveState.isConnected) setSaveState(error.message, 'error');
    } finally {
      publishing = false;
      saveButton.removeAttribute('aria-disabled');
      updatePublication();
    }
  };
  updatePublication();
  document.querySelectorAll('#form-title,#form-description,#primary-color,#background-color,#text-color').forEach(input=>input.addEventListener('input',markUnsaved));
  document.querySelector('#logo-url').addEventListener('input',()=>{markUnsaved();updateLogoPreview()});
  updateLogoPreview();
  document.querySelector('#preview').onclick=()=>{const draft=getSnapshot();sessionStorage.setItem('leadform-preview',json(draft));sessionStorage.setItem('leadform-preview-return',location.pathname+location.search);window.open(`/preview/${draft.id}`,'_blank')};
  embedButton.onclick = () => showEmbedSnippet(form.id, embedButton);
  copyButton.onclick = async () => {
    const link = `${location.origin}/f/${form.id}`;
    try {
      await navigator.clipboard.writeText(link);
      showToast('Public link copied');
      clearTimeout(copyButton.copiedTimer);
      copyButton.innerHTML = DOMPurify.sanitize(icon('check'));
      copyButton.classList.add('copied');
      copyButton.copiedTimer = setTimeout(() => {
        copyButton.innerHTML = DOMPurify.sanitize(icon('link'));
        copyButton.classList.remove('copied');
      }, 2000);
    } catch {
      window.prompt('Copy the public link', link);
    }
  };
}


function showEmbedSnippet(id, trigger) {
  const url = `${location.origin}/embed/${encodeURIComponent(id)}`;
  const dialog = document.createElement('dialog');
  dialog.className = 'share-dialog';
  dialog.setAttribute('aria-labelledby', 'embed-heading');
  dialog.innerHTML = DOMPurify.sanitize(`
    <h2 id="embed-heading">Embed on your website</h2>
    <p class="muted">Paste this code into an HTML block on your website. The embed uses the published form.</p>
    <p class="hint">If campaign capture is enabled, add your campaign parameters to the iframe’s src URL.</p>
    <div class="field">
      <label for="embed-code">Embed code</label>
      <textarea id="embed-code" rows="6" readonly></textarea>
    </div>
    <div class="response-actions">
      <button class="button primary" id="copy-embed-code" type="button">${icon('copy')}Copy embed code</button>
      <button class="button" id="close-embed" type="button">Done</button>
    </div>
    <p id="embed-copy-status" role="status" class="muted" hidden></p>
  `);
  const code = dialog.querySelector('#embed-code');
  code.value = `<iframe src="${esc(url)}" title="Neander Lead Capture Forms response form" style="display:block;width:100%;height:650px;border:0"></iframe>`;
  const notice = dialog.querySelector('#embed-copy-status');
  dialog.querySelector('#copy-embed-code').onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.value);
      notice.textContent = 'Embed code copied.';
    } catch {
      code.focus();
      code.select();
      notice.textContent = 'Copy the selected embed code.';
    }
    notice.hidden = false;
  };
  dialog.querySelector('#close-embed').onclick = () => dialog.close();
  // A click on the dimmed overlay lands on the dialog element itself, outside its box: close it.
  // Only when the press also started outside, so selecting text and releasing on the overlay keeps it open.
  const outside = event => {
    const box = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom);
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', event => { pressedOutside = outside(event); });
  dialog.addEventListener('click', event => { if (pressedOutside && outside(event)) dialog.close(); });
  dialog.addEventListener('close', () => {
    dialog.remove();
    trigger.focus();
  }, {once:true});
  app.append(dialog);
  dialog.showModal();
  dialog.querySelector('#copy-embed-code').focus();
  code.setSelectionRange(0, 0);
  code.scrollTop = 0;
}

function calculatePath(form,answers) {
  const questions=form.questions;const result=[];let index=0;
  for(let count=0;index!==null&&index>=0&&index<questions.length&&count<=questions.length;count++){
    const question=questions[index];if(result.includes(question.id))break;result.push(question.id);
    if(!(question.id in answers))break;
    let destination;
    if(question.type==='multiple'||question.type==='yesno'){const rule=question.rules?.[String(answers[question.id])];destination=rule==='default'?question.defaultNext:rule??question.defaultNext;}
    if(destination==='end')index=null;
    else if(destination)index=questions.findIndex(item=>item.id===destination);
    else index=index+1<questions.length?index+1:null;
  }
  return result;
}
const validateAnswer=(question,value)=>{
  const empty=value===undefined||value===null||String(value).trim()==='';
  if(question.required&&empty)return 'This question is required';if(empty)return '';
  if(question.type==='email'&&!validEmail(String(value)))return 'Please enter a valid email address';
  if(question.type==='number'&&!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(String(value).trim()))return 'Please enter a valid number';
  return '';
};
async function publicView(id,preview,embedded=false) {
  let form;
  if(preview){try{form=JSON.parse(sessionStorage.getItem('leadform-preview')||'null');if(!form||form.id!==id)throw new Error('Preview is no longer available')}catch(error){app.innerHTML=DOMPurify.sanitize(`<main class="shell"><p>${esc(error.message)}</p></main>`);return}}
  else {try{form=await api(`/api/public/forms/${encodeURIComponent(id)}`)}catch(error){app.innerHTML=DOMPurify.sanitize(`<main class="shell"><section class="empty"><h2>Form not found</h2><p>This form may be unpublished, deleted or linked incorrectly.</p></section></main>`);return}}
  mountRespondent(form,preview,embedded);
}
function mountRespondent(form,preview,embedded) {
  const questions = form.questions || [];
  const answers = Object.create(null);
  let activeId = questions[0]?.id || null;
  let done = false;
  let estimate;
  let errorMessage = '';
  let submitting = false;
  const submissionId = globalThis.crypto?.randomUUID?.();
  let campaign;
  if (!preview && form.capture_campaign) {
    const params = new URLSearchParams(location.search);
    campaign = readCampaign(Object.fromEntries(campaignFields.map(field => [field, params.get(field)])));
  }
  const design={...defaults,...(form.design||{})};
  const color = (value, fallback) => /^#[\da-f]{6}$/i.test(String(value)) ? value : fallback;
  const css=`--primary:${color(design.primary, defaults.primary)};--bg:${color(design.background, defaults.background)};--text:${color(design.text, defaults.text)}`;
  const longestFrom=(index,visited=new Set())=>{
    if(index<0||index>=questions.length||visited.has(index))return 0;
    const nextVisited=new Set(visited);nextVisited.add(index);
    const question=questions[index];let destinations;
    if(question.type==='multiple'||question.type==='yesno'){
      const choices=question.type==='multiple'?question.options||[]:['Yes','No'];
      const targets=[question.defaultNext,...choices.map(choice=>{const rule=question.rules?.[choice];return rule==='default'?question.defaultNext:rule??question.defaultNext;})];
      destinations=targets.map(target=>target==='end'?null:target?questions.findIndex(item=>item.id===target):index+1).filter((target,destinationIndex,all)=>all.indexOf(target)===destinationIndex);
    }else destinations=[index+1];
    return 1+Math.max(0,...destinations.map(target=>target===null?0:longestFrom(target,nextVisited)));
  };
  const longestPath=questions.length?longestFrom(0):0;
  const nextFor=(question,value,index)=>{
    let target;if(question.type==='multiple'||question.type==='yesno'){const rule=question.rules?.[String(value)];target=rule==='default'?question.defaultNext:rule??question.defaultNext;}
    if(target==='end')return null;if(target)return questions.find(q=>q.id===target)?.id??null;return questions[index+1]?.id??null;
  };
  const choicesFor = question => {
    if (question.type === 'multiple') return question.options || [];
    if (question.type === 'yesno') return ['Yes', 'No'];
    if (question.type === 'rating') return ['1', '2', '3', '4', '5'];
    return null;
  };
  const variableLength = questions.some(question =>
    [question.defaultNext, ...Object.values(question.rules || {})].some(target => target && target !== 'default')
  );
  const selectChoice = (question, value) => {
    if (submitting) return;
    answers[question.id] = value;
    errorMessage = '';
    discardSkippedAnswers();
    render(value);
  };
  const discardSkippedAnswers = () => {
    const reachable = new Set(calculatePath(form, answers));
    for (const key of Object.keys(answers)) if (!reachable.has(key)) delete answers[key];
  };
  const answerControl = (question, options) => {
    const error = errorMessage ? 'aria-invalid="true" aria-describedby="answer-error"' : '';
    if (options) {
      const layout = question.type === 'rating' ? 'rating-list' : 'choice-list';
      const buttons = options.map((choice, index) => {
        const selected = answers[question.id] === choice;
        const shortcut = question.type !== 'rating' && index < 9
          ? `<span class="choice-key" aria-hidden="true">${index + 1}</span>` : '';
        return `<button type="button" class="choice${selected ? ' selected' : ''}" aria-pressed="${selected}" data-choice="${esc(choice)}" ${error} ${submitting ? 'disabled' : ''}>${shortcut}<span>${esc(choice)}</span></button>`;
      }).join('');
      return `<div class="${layout}" role="group" aria-labelledby="question-title">${buttons}</div>`;
    }
    const type = question.type === 'email' ? 'email' : 'text';
    return `<input class="answer-input" id="answer" type="${type}"
      ${question.type === 'number' ? 'inputmode="decimal"' : ''}
      value="${esc(answers[question.id] || '')}" aria-label="${esc(question.title || 'Your answer')}"
      ${question.required ? 'required' : ''} ${error} ${submitting ? 'readonly' : ''}
      autocomplete="${type === 'email' ? 'email' : 'off'}" placeholder="Type your answer here…">`;
  };
  let stepDirection = '';
  let shownProgress = 0;
  const render = (preferredChoice, focusQuestion = true) => {
    const path = calculatePath(form, answers);
    const question = questions.find(q => q.id === activeId);
    const number = path.indexOf(activeId) + 1;
    const total = Math.max(longestPath, 1);
    const progress = done ? 100 : question ? Math.round((Math.max(number, 1) / total) * 100) : 0;
    const options = question ? choicesFor(question) : null;
    let content;
    if (done) {
      content = `<div class="thankyou"><span class="thankyou-mark">${icon('check')}</span><h1 tabindex="-1">${preview ? 'Preview complete' : 'Thank you'}</h1>
        <p>${preview ? 'No response was recorded. Return to the editor to keep working.' : 'Your response has been submitted.'}</p>
        ${estimate ? `<p><strong>Estimated range</strong></p>${estimateMarkup(estimate)}` : ''}</div>`;
    } else if (!question) {
      content = `<h1>${esc(form.title)}</h1><p class="desc">This form has no questions yet.</p>`;
    } else {
      const last = nextFor(question, answers[activeId], questions.indexOf(question)) === null;
      const action = submitting ? 'Submitting…' : last ? 'Submit' : 'Next';
      content = `<div class="public-count">Question ${number}${variableLength ? '' : ` of ${total}`}</div>
        ${number === 1 ? `<h1>${esc(form.title)}</h1>${form.description ? `<p class="desc">${esc(form.description)}</p>` : ''}` : `<h1 class="visually-hidden">${esc(form.title)}</h1>`}
        <h2 class="question-prompt" id="question-title" tabindex="-1">${esc(question.title || 'Question')}${question.required ? '<span class="required-mark" aria-hidden="true"> *</span>' : ''}</h2>
        ${answerControl(question, options)}
        <div class="public-error" id="answer-error" role="alert">${esc(errorMessage)}</div>
        <div class="public-controls">
          ${number > 1 ? `<button type="button" class="back-button" id="back" ${submitting ? 'disabled' : ''}>${icon('arrowLeft')}Back</button>` : ''}
          <button type="button" class="ok-button" id="next" ${submitting ? 'disabled' : ''}>${action}${submitting ? '' : icon(last ? 'check' : 'arrowRight')}</button>
        </div>`;
    }
    app.innerHTML = DOMPurify.sanitize(`<main class="public-page${embedded ? ' embedded-form' : ''}" style="${css}">
      ${preview ? `<div class="preview-banner" role="region" aria-label="Preview"><span class="preview-banner-text">${icon('eye')}<strong>Preview</strong><span>Responses aren’t recorded. Unsaved edits are included.</span></span><button type="button" class="preview-exit" data-exit-preview>${icon('x')}Exit preview</button></div>` : ''}
      <div class="public-top"><div class="public-progress" role="progressbar" aria-label="Form progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}" style="width:${shownProgress}%"></div></div>
      <div class="public-inner">
        ${design.logo ? `<div class="public-brand"><img data-public-logo src="${esc(design.logo)}" alt="${esc(form.title)} logo"></div>` : ''}
        <section class="public-content${stepDirection ? ` step-${stepDirection}` : ''}">${content}</section>
      </div></main>`);
    stepDirection = '';
    app.querySelector('[data-exit-preview]')?.addEventListener('click', () => exitPreview(form.id));
    const progressBar = app.querySelector('.public-progress');
    requestAnimationFrame(() => { progressBar.style.width = `${progress}%`; });
    shownProgress = progress;
    app.querySelector('[data-public-logo]')?.addEventListener('error', event => {
      event.currentTarget.closest('.public-brand').hidden = true;
    }, {once: true});
    if (done) {
      app.querySelector('.thankyou h1').focus();
      return;
    }
    if (!question) return;
    const answer = app.querySelector('#answer');
    const buttons = [...app.querySelectorAll('[data-choice]')];
    if (submitting) {
      app.querySelector('#question-title').focus();
      app.querySelector('#next').setAttribute('aria-live', 'polite');
    } else {
      const selected = preferredChoice ?? answers[question.id];
      const focus = answer || buttons.find(button => button.dataset.choice === selected)
        || buttons[0] || app.querySelector('#question-title');
      if (focusQuestion) focus.focus();
    }
    answer?.addEventListener('input', () => {
      answers[question.id] = answer.value;
      errorMessage = '';
      answer.removeAttribute('aria-invalid');
      answer.removeAttribute('aria-describedby');
      app.querySelector('#answer-error').textContent = '';
    });
    answer?.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        advance();
      }
    });
    for (const button of buttons) {
      button.addEventListener('click', () => selectChoice(question, button.dataset.choice));
    }
    app.querySelector('#back')?.addEventListener('click', back);
    app.querySelector('#next').addEventListener('click', advance);
    app.querySelector('.public-page').addEventListener('keydown', event => {
      if (submitting || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey
        || event.metaKey || event.target.matches('input,textarea,select')) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        back();
      } else if (options) {
        let index = -1;
        if (/^[1-9]$/.test(event.key)) index = Number(event.key) - 1;
        else if (/^[a-z]$/i.test(event.key)) index = event.key.toLowerCase().charCodeAt(0) - 97;
        const choice = options[index];
        if (choice !== undefined) {
          event.preventDefault();
          selectChoice(question, choice);
        }
      }
    });
  };
  const back = () => {
    if (submitting) return;
    const path = calculatePath(form, answers);
    const index = path.indexOf(activeId);
    if (index > 0) {
      activeId = path[index - 1];
      errorMessage = '';
      stepDirection = 'back';
      render();
    }
  };
  const advance = async () => {
    if (submitting || done) return;
    const question = questions.find(q => q.id === activeId);
    if (!question) return;
    const input = app.querySelector('#answer');
    if (input) answers[activeId] = input.value;
    else if (!Object.hasOwn(answers, activeId)) answers[activeId] = '';
    errorMessage = validateAnswer(question, answers[activeId]);
    if (errorMessage) {
      render();
      return;
    }
    const destination = nextFor(question, answers[activeId], questions.indexOf(question));
    discardSkippedAnswers();
    if (destination) {
      activeId = destination;
      stepDirection = 'forward';
      render();
      return;
    }
    if (preview) {
      done = true;
      stepDirection = 'forward';
      render();
      return;
    }
    submitting = true;
    render();
    const submittingView = app.firstElementChild;
    try {
      ({ estimate } = await api(`/api/public/forms/${encodeURIComponent(form.id)}/submit`, {method: 'POST', body: json({answers, version: form.version, submissionId, campaign})}));
      done = true;
      stepDirection = 'forward';
    } catch (error) {
      errorMessage = error.message;
    } finally {
      submitting = false;
      if (app.firstElementChild === submittingView) render();
    }
  };
  render(undefined, !embedded);
}

const estimateNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });
function estimateMarkup({ low, high, unit, assumptions }) {
  return `<p>${estimateNumber.format(low)}–${estimateNumber.format(high)} ${esc(unit)}</p><p>${esc(assumptions)}</p>`;
}

function responseTable(questions, responses, showCampaign) {
  const fields = showCampaign ? campaignFields : [];
  const showEstimate = responses.some(response => response.estimate);
  const heading = [...questions.map(q => q.title), ...fields].map(title => `<th>${esc(title)}</th>`).join('');
  const rows = responses.map(response => {
    const cells = questions.map(q => `<td data-label="${esc(q.title)}">${esc(response.answers[q.id] ?? '')}</td>`).join('');
    const tags = fields.map(field => `<td data-label="${field}" data-campaign="${field}">${esc(response.campaign[field] ?? '')}</td>`).join('');
    const handling = response.handledAt
      ? 'Handled'
      : `<button class="button small" type="button" data-mark-handled="${esc(response.id)}">Mark handled</button>`;
    return `<tr><td data-label="Submitted">${esc(formatDateTime(response.submittedAt))} UTC</td>${cells}${tags}
      ${showEstimate ? `<td data-label="Estimate">${response.estimate ? estimateMarkup(response.estimate) : ''}</td>` : ''}
      <td data-label="Follow-up queue">${esc(response.queue)}</td><td data-label="Status">${handling}</td></tr>`;
  }).join('');
  return `<div class="responses-table-wrap"><table class="responses-table">
    <thead><tr><th>Submitted</th>${heading}${showEstimate ? '<th>Estimate</th>' : ''}<th>Follow-up queue</th><th>Status</th></tr></thead><tbody>${rows}</tbody>
  </table></div>`;
}

function drawCalendar(calendar, calendars) {
  const isoDate = date => date.toISOString().slice(0, 10);
  const value = calendar.input.value;
  if (!calendar.view) {
    const base = value ? new Date(`${value}T00:00:00Z`) : new Date();
    calendar.view = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1);
  }
  const first = new Date(calendar.view);
  const year = first.getUTCFullYear();
  const month = first.getUTCMonth();
  const offset = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const [from, to] = calendars.map(item => item.input.value);
  const today = isoDate(new Date());
  const title = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(first);
  const label = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'UTC' });
  const cells = Array.from({ length: offset }, () => '<span class="calendar-blank"></span>');
  for (let day = 1; day <= days; day += 1) {
    const date = isoDate(new Date(Date.UTC(year, month, day)));
    const classes = ['calendar-day'];
    if (date === today) classes.push('today');
    if (date === from || date === to) classes.push('selected');
    if (from && to && date > from && date < to) classes.push('in-range');
    classes.push(date === value ? 'own' : '');
    cells.push(`<button type="button" class="${classes.join(' ').trim()}" data-date="${date}" aria-pressed="${date === value}" aria-label="${label.format(new Date(`${date}T00:00:00Z`))}">${day}</button>`);
  }
  const weekdays = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(day => `<span class="calendar-weekday" aria-hidden="true">${day}</span>`).join('');
  calendar.element.innerHTML = DOMPurify.sanitize(`<div class="calendar-head"><button type="button" class="calendar-nav" data-step="-1" aria-label="Previous month">${icon('chevronLeft')}</button><span class="calendar-title">${esc(title)}</span><button type="button" class="calendar-nav" data-step="1" aria-label="Next month">${icon('chevronRight')}</button></div><div class="calendar-grid">${weekdays}${cells.join('')}</div>`);
}
async function responsesView(id) {
  const responsesEndpoint = `/api/forms/${encodeURIComponent(id)}/responses`;
  const endpoint = responsesEndpoint + '/query';
  const query = values => api(endpoint, {method:'POST',body:json(values)});
  const emptyFilters = {search:'',from:'',to:'',queue:'',source:''};
  try {
    const alertsEndpoint = `/api/forms/${encodeURIComponent(id)}/alerts`;
    const [form, initial, alertStatus] = await Promise.all([
      api(`/api/forms/${encodeURIComponent(id)}`), query({}), api(alertsEndpoint),
    ]);
    if (location.pathname !== `/responses/${encodeURIComponent(id)}`) return;
    app.innerHTML = DOMPurify.sanitize(`<main class="shell">
      ${header('/')}
      <nav class="breadcrumb" aria-label="Breadcrumb"><a href="/" data-nav="/">${icon('arrowLeft')}Your forms</a><span aria-hidden="true">/</span><span aria-current="page">Responses</span></nav>
      <section class="responses-head"><h1 class="page-title">${esc(form.title)}</h1><div class="responses-actions">
      <div class="popover-wrap"><button class="button icon-button" type="button" aria-label="Email alerts" title="Email alerts" aria-haspopup="dialog" aria-expanded="false" data-popover-toggle>${icon('bell')}</button>
      <div class="popover alerts-popover" role="dialog" aria-label="Email alerts" data-popover-panel hidden>
      <section id="response-alerts" class="response-alerts" aria-labelledby="response-alerts-heading">
        <div class="alerts-section">
          <h2 id="response-alerts-heading">Email alerts</h2>
          <p id="alert-configuration" class="muted"></p>
          <a id="alert-settings-link" class="alerts-link" href="/workspace" data-nav="/workspace">${icon('settings')}Workspace settings</a>
        </div>
        <div class="alerts-section">
          <label class="alert-toggle"><input type="checkbox" id="enable-response-alerts"> Email me about new responses</label>
        </div>
        <div class="alerts-section alerts-delivery">
          <div><span class="alerts-label">Delivery status</span><p id="alert-delivery" class="muted" role="status"></p></div>
          <button class="button icon-button" id="refresh-alert-delivery" type="button" aria-label="Refresh delivery status" title="Refresh delivery status">${icon('refresh')}</button>
        </div>
        <p id="alert-error" class="error" role="alert" hidden></p>
      </section></div></div>
      <button class="button" data-nav="/edit/${esc(form.id)}">${icon('pencil')}Edit form</button>
      <button class="button primary" id="export" type="button">${icon('download')}Export CSV</button>
      </div></section>
      <form id="response-filters" class="response-toolbar" novalidate>
        <div class="toolbar-title">
          <h2 id="response-heading">Completed responses</h2>
          <span class="count-pill" id="response-count-pill" aria-hidden="true"></span>
          <span id="response-count" class="visually-hidden" role="status"></span>
        </div>
        <div class="toolbar-controls">
          <label class="visually-hidden" for="response-queue">Follow-up queue</label>
          <select id="response-queue" class="control" name="queue"></select>
          <label class="visually-hidden" for="response-search">Search answers</label>
          <div class="input-icon toolbar-search">${icon('search')}<input id="response-search" class="control" name="search" type="search" maxlength="200" placeholder="Search responses"></div>
          <div class="popover-wrap">
            <button class="button" type="button" aria-haspopup="dialog" aria-expanded="false" data-popover-toggle>${icon('filter')}Filter<span class="filter-count" data-filter-count aria-hidden="true" hidden></span></button>
            <div class="popover filter-popover" role="dialog" aria-label="${initial.showCampaign ? 'Filter by date or source' : 'Filter by date'}" data-popover-panel hidden>
              ${initial.showCampaign ? `<div class="field"><label for="response-source">Campaign source</label>
                <input id="response-source" class="control" name="source" type="text" maxlength="${maxCampaignValueLength}"></div>` : ''}
              <div class="calendar-pair">
                <div class="calendar-field"><label for="response-from">From date (UTC)</label><input id="response-from" class="control" name="from" type="date"><div class="calendar" data-calendar="response-from"></div></div>
                <div class="calendar-field"><label for="response-to">To date (UTC)</label><input id="response-to" class="control" name="to" type="date"><div class="calendar" data-calendar="response-to"></div></div>
              </div>
              <div class="filter-footer">
                <button class="button ghost" id="clear-response-filters" type="button">${icon('x')}Clear filters</button>
                <button class="button primary" type="submit">${icon('check')}Apply</button>
              </div>
            </div>
          </div>
        </div>
      </form>
      <p id="active-response-filters" class="active-filters" hidden></p>
      <p id="response-error" class="error" role="alert" tabindex="-1" hidden></p>
      <div id="response-results"></div>
      <nav class="response-pagination" aria-label="Response pages" hidden>
        <button class="button" id="previous-response-page" type="button">${icon('chevronLeft')}Previous page</button>
        <span id="response-page-number" class="muted"></span>
        <button class="button" id="next-response-page" type="button">Next page${icon('chevronRight')}</button>
      </nav>
    </main>`);
    mountResponseAlerts(alertsEndpoint, alertStatus);
    const filters = document.querySelector('#response-filters');
    const error = document.querySelector('#response-error');
    const count = document.querySelector('#response-count');
    const applied = document.querySelector('#active-response-filters');
    const results = document.querySelector('#response-results');
    const queueFilter = document.querySelector('#response-queue');
    const pager = document.querySelector('.response-pagination');
    const previous = document.querySelector('#previous-response-page');
    const next = document.querySelector('#next-response-page');
    const pageNumber = document.querySelector('#response-page-number');
    const exportButton = document.querySelector('#export');
    let active = emptyFilters;
    let data = initial;
    let page = 1;
    let pending = false;

    const showError = message => {
      error.textContent = message;
      error.hidden = !message;
      if (message) error.focus();
    };
    const render = () => {
      const filtered = Boolean(active.search || active.from || active.to || active.queue || active.source);
      const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
      count.textContent = `${data.total} ${filtered ? 'matching' : 'completed'} ${data.total === 1 ? 'response' : 'responses'}`;
      const criteria = [];
      if (active.search) criteria.push(`Text “${active.search}”`);
      if (active.from) criteria.push(`from ${active.from}`);
      if (active.to) criteria.push(`through ${active.to}`);
      if (active.queue) criteria.push(`Queue “${active.queue}”`);
      if (active.source) criteria.push(`Source “${active.source}”`);
      queueFilter.replaceChildren(new Option('All queues', ''), ...data.queues.map(queue => new Option(queue, queue)));
      queueFilter.value = active.queue;
      applied.textContent = criteria.join(' · ');
      applied.hidden = !filtered;
      document.querySelector('#response-count-pill').textContent = String(data.total);
      const popoverFilters = [active.from, active.to, active.source].filter(Boolean).length;
      const badge = document.querySelector('[data-filter-count]');
      badge.textContent = String(popoverFilters);
      badge.hidden = popoverFilters === 0;

      exportButton.disabled = pending || data.total === 0;
      previous.disabled = pending || page === 1;
      next.disabled = pending || page >= pages;
      pager.hidden = pages === 1;
      pageNumber.textContent = `Page ${page} of ${pages}`;
      results.innerHTML = DOMPurify.sanitize(data.responses.length
        ? responseTable(data.questions, data.responses, data.showCampaign)
        : filtered
          ? '<section class="empty"><h2>No matching responses</h2><p>Change your search or clear the filters to see other responses.</p></section>'
          : '<section class="empty"><h2>No responses yet</h2><p>Completed submissions will appear here.</p></section>');
    };
    const load = async (values, requestedPage = 1, moveFocus = false) => {
      if (pending) return;
      pending = true;
      queueFilter.disabled = true;
      showError('');
      exportButton.disabled = true;
      results.setAttribute('aria-busy', 'true');
      try {
        const updated = await query({...values,page:requestedPage});
        if (!results.isConnected) return;
        data = updated;
        active = values;
        page = requestedPage;
      } catch (loadError) {
        if (results.isConnected) showError(loadError.message);
      } finally {
        pending = false;
        if (results.isConnected) {
          queueFilter.disabled = false;
          results.removeAttribute('aria-busy');
          render();
          if (moveFocus && error.hidden) {
            const target = requestedPage > 1 && !previous.disabled ? previous : next;
            target.focus();
          }
        }
      }
    };
    const calendars = [...filters.querySelectorAll('[data-calendar]')].map(element => ({ element, input: document.getElementById(element.dataset.calendar), view: null }));
    const drawCalendars = () => calendars.forEach(calendar => drawCalendar(calendar, calendars));
    for (const calendar of calendars) {
      calendar.element.addEventListener('click', event => {
        const step = event.target.closest('[data-step]');
        const day = event.target.closest('[data-date]');
        if (step) {
          const view = new Date(calendar.view);
          calendar.view = Date.UTC(view.getUTCFullYear(), view.getUTCMonth() + Number(step.dataset.step), 1);
        } else if (day) {
          calendar.input.value = calendar.input.value === day.dataset.date ? '' : day.dataset.date;
        } else return;
        drawCalendars();
        calendar.element.querySelector(step ? `[data-step="${step.dataset.step}"]` : `[data-date="${day.dataset.date}"]`)?.focus();
      });
      calendar.input.addEventListener('change', () => { calendar.view = null; drawCalendars(); });
    }
    drawCalendars();
    queueFilter.onchange = () => load({...active, queue:queueFilter.value});
    filters.addEventListener('submit', event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(filters));
      closePopovers();
      load({...values,search:values.search.trim(),source:values.source?.trim() ?? ''});
    });
    document.querySelector('#clear-response-filters').onclick = () => {
      if (pending) return;
      filters.reset();
      calendars.forEach(calendar => { calendar.view = null; });
      drawCalendars();
      closePopovers();
      load(emptyFilters);
    };
    previous.onclick = () => load(active, page - 1, true);
    next.onclick = () => load(active, page + 1, true);
    results.onclick = async event => {
      const button = event.target.closest('[data-mark-handled]');
      if (!button || pending) return;
      const response = data.responses.find(row => row.id === button.dataset.markHandled);
      pending = true;
      button.setAttribute('aria-disabled', 'true');
      queueFilter.disabled = true;
      showError('');
      try {
        const saved = await api(`${responsesEndpoint}/${encodeURIComponent(response.id)}/handled`, {method:'PUT'});
        response.handledAt = saved.handledAt;
        if (!button.isConnected) return;
        const status = button.parentElement;
        status.textContent = 'Handled';
        status.tabIndex = -1;
        status.focus();
      } catch (updateError) {
        if (button.isConnected) showError(updateError.message);
      } finally {
        pending = false;
        button.removeAttribute('aria-disabled');
        queueFilter.disabled = false;
      }
    };
    exportButton.onclick = async () => {
      if (pending || data.total === 0) return;
      pending = true;
      queueFilter.disabled = true;
      exportButton.disabled = true;
      showError('');
      try {
        const exported = await query({...active,exportAll:true});
        if (!results.isConnected) return;
        if (exported.total === 0) return showError('No matching responses are available to export.');
        downloadCsv(form, exported.questions, exported.responses, exported.showCampaign);
      } catch (exportError) {
        if (results.isConnected) showError(exportError.message);
      } finally {
        pending = false;
        if (results.isConnected) {
          queueFilter.disabled = false;
          render();
          if (error.hidden) exportButton.focus();
        }
      }
    };
    render();
  } catch (error) {
    if (error.status === 401) return loginView();
    app.innerHTML = DOMPurify.sanitize(`<main class="shell"><p class="error">${esc(error.message)}</p></main>`);
  }
}
function mountResponseAlerts(endpoint, initial) {
  const panel = document.querySelector('#response-alerts');
  const toggle = panel.querySelector('#enable-response-alerts');
  const configuration = panel.querySelector('#alert-configuration');
  const settings = panel.querySelector('#alert-settings-link');
  const delivery = panel.querySelector('#alert-delivery');
  const refresh = panel.querySelector('#refresh-alert-delivery');
  const error = panel.querySelector('#alert-error');
  let status = initial;
  let pending = false;
  let timer;

  function render() {
    toggle.checked = status.enabled && !status.pendingRecipient;
    toggle.disabled = pending || (!status.configured && !toggle.checked);
    refresh.disabled = pending;
    if (status.pendingRecipient) {
      configuration.textContent = status.configured
        ? 'The previous alert preference is saved. Enable alerts to confirm the current workspace mailbox for this form.'
        : 'The previous alert preference is saved. Delivery needs the authorized workspace mailbox.';
    } else {
      configuration.textContent = status.configured
        ? 'The workspace’s configured mailbox receives a private Results link.'
        : 'Email delivery is not configured for this workspace.';
    }
    settings.hidden = status.configured;
    const labels = [`${status.queued} queued`, `${status.accepted} accepted by provider`];
    if (status.failed) labels.unshift(`${status.failed} failed`);
    if (status.unconfirmed) labels.unshift(`${status.unconfirmed} unconfirmed`);
    const needsAttention = status.failed || status.unconfirmed;
    delivery.textContent = labels.join(' · ') + (needsAttention ? '. Check the email configuration or provider status.' : '');
    refresh.hidden = !status.configured && !status.queued && !status.accepted && !needsAttention;
  }

  async function load(enabled, interactive = true) {
    if (!panel.isConnected || pending) return;
    clearTimeout(timer);
    pending = true;
    toggle.disabled = true;
    refresh.disabled = true;
    error.hidden = true;
    try {
      status = await api(endpoint, enabled === undefined ? {} : {method:'PUT',body:json({enabled})});
    } catch (loadError) {
      error.textContent = loadError.message;
      error.hidden = false;
    } finally {
      pending = false;
      if (!panel.isConnected) return;
      render();
      if (interactive) {
        const trigger = enabled === undefined ? refresh : toggle;
        trigger.focus();
      }
      schedule();
    }
  }

  function schedule() {
    if (status.configured && status.queued) timer = setTimeout(() => load(undefined, false), 2000);
  }

  refresh.onclick = () => load();
  toggle.onchange = () => load(toggle.checked);
  render();
  schedule();
}

function downloadCsv(form,questions,responses,showCampaign) {
  const safeCell = value => {
    const text = String(value ?? '');
    const plainNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text);
    // Normalize for detection while preserving the original cell contents.
    const prefix = text.normalize('NFKC').replace(/^[\s\p{Cc}\p{Cf}]+/u, '');
    const needsTextPrefix = /^\p{Cc}/u.test(text) || /^[=+@-]/.test(prefix);
    return needsTextPrefix && !plainNumber ? `'${text}` : text;
  };
  const quote=value=>`"${safeCell(value).replace(/"/g,'""')}"`;
  const fields = showCampaign ? campaignFields : [];
  const rows = [['Submitted', ...questions.map(q => q.title), ...fields], ...responses.map(response => [
    response.submittedAt, ...questions.map(q => response.answers[q.id] ?? ''), ...fields.map(field => response.campaign[field] ?? ''),
  ])];
  const csv='\uFEFF'+rows.map(row=>row.map(quote).join(',')).join('\r\n');
  const blob=new Blob([csv],{type:'text/csv;charset=utf-8'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=`${(form.title||'responses').replace(/[^a-z0-9-_]+/gi,'-').replace(/^-|-$/g,'')||'responses'}.csv`;link.click();URL.revokeObjectURL(url);
}

const closePopovers = (keep, returnFocus = false) => {
  document.querySelectorAll('[data-popover-toggle][aria-expanded="true"]').forEach(toggle => {
    const panel = toggle.nextElementSibling;
    if (panel === keep) return;
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    if (returnFocus) toggle.focus();
  });
};
document.addEventListener('click', event => {
  // The path is fixed at dispatch, so clicks on controls that re-render (calendar days) still count as inside.
  const path = event.composedPath();
  const toggle = path.find(node => node.matches?.('[data-popover-toggle]'));
  const panel = toggle?.nextElementSibling;
  closePopovers(panel ?? path.find(node => node.matches?.('[data-popover-panel]')));
  if (!toggle) return;
  const opening = panel.hidden;
  panel.hidden = !opening;
  toggle.setAttribute('aria-expanded', String(opening));
  if (opening) panel.querySelector('.menu-item, input:not(:disabled), a, button:not(:disabled)')?.focus();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') return closePopovers(null, true);
  const menu = event.target.closest?.('[role="menu"]');
  if (!menu || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const items = [...menu.querySelectorAll('.menu-item')];
  const index = items.indexOf(document.activeElement);
  const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
  items[(next + items.length) % items.length].focus();
});
document.addEventListener('click',async event=>{if(event.target.closest('[data-logout]')){event.preventDefault();await api('/api/logout',{method:'POST'});return go('/');}const link=event.target.closest('[data-nav]');if(link){event.preventDefault();go(link.dataset.nav)}});
route();
