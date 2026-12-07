import { googlePermission } from './capture.js';

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const url = tab?.url && URL.parse(tab.url);
const onGoogle = url?.origin === 'https://www.google.com' && url.pathname === '/search';
const inFinder = ['localhost', '127.0.0.1', '[::1]'].includes(url?.hostname) && url.pathname === '/finder';
const instructions = document.getElementById('instructions');
const progress = document.getElementById('progress');
const message = document.getElementById('message');
const limitField = document.getElementById('limit');
const targetField = document.getElementById('target');
const action = document.getElementById('action');
const resumeButton = document.getElementById('resume');
const importButton = document.getElementById('import');
const reloadMessage = 'Reload Email Finder Google Capture at chrome://extensions, then try again.';
let capture;
let busy = false;

function automaticRunning() {
  return capture?.status === 'collecting' && capture.finderTabId != null;
}

function render() {
  const automatic = automaticRunning();
  const canStop = automatic && capture.finderTabId === tab?.id;
  const canResume = inFinder && capture?.status === 'paused' && capture.needsGoogleCheck && capture.finderTabId === tab?.id;
  const manualHere = !automatic && capture?.status === 'collecting' && capture.tabId === tab?.id;
  instructions.textContent = onGoogle ? 'Start capture here, then use Next on Google for each additional page.' :
    inFinder ? 'Enter your query under Google Search → Chrome / Paste results. This helper will open Google and import the pages here.' :
      'Open Google results or Email Finder to use this helper.';
  const pageCount = capture?.pages.length;
  const count = (automatic || capture?.status === 'collecting') && !capture.targetEmails ? `${pageCount} of ${capture.limit} pages captured.` :
    `${pageCount} ${pageCount === 1 ? 'page' : 'pages'} captured${capture?.imported ? ' and imported' : ''}.`;
  const resumeHint = canResume ? 'Complete the check in the Google tab, then return here to resume.' : '';
  const emailCount = capture?.targetEmails ?
    `${capture.emails.length} / ${capture.targetEmails} unique ${capture.gmailOnly ? 'Gmail addresses' : 'emails'} found.` : '';
  const queryProgress = capture?.targetEmails ?
    `Query ${capture.queryIndex + 1} of ${capture.queries.length}. ${automatic ? capture.queries[capture.queryIndex] : ''}` : '';
  const outcome = capture?.status === 'complete' && capture.targetEmails ?
    (capture.emails.length >= capture.targetEmails ? 'Target reached.' : 'All query variations finished before reaching the target.') : '';
  progress.textContent = capture ?
    [emailCount, queryProgress, count, outcome, capture.issue, resumeHint].filter(Boolean).join(' ') : 'No pages captured yet.';
  document.getElementById('page-limit').hidden = !onGoogle && !inFinder;
  document.getElementById('page-limit-label').textContent = inFinder ? 'Maximum pages per query' : 'Maximum pages';
  limitField.disabled = busy || automatic || manualHere;
  document.getElementById('email-target').hidden = !inFinder;
  targetField.disabled = busy || automatic;
  action.hidden = !onGoogle && !inFinder;
  action.disabled = busy || (automatic && !canStop) || manualHere;
  action.textContent = canStop ? 'Stop capture' : onGoogle ? (manualHere ? 'Capture is active' : 'Start capture') : 'Start automatic capture';
  resumeButton.hidden = !canResume;
  resumeButton.disabled = busy;
  importButton.hidden = !inFinder || !capture?.pages.length || automatic;
  importButton.disabled = busy;
}

capture = (await chrome.storage.session.get('googleCapture')).googleCapture;
if (capture) limitField.value = capture.limit;
if (capture?.targetEmails) targetField.value = capture.targetEmails;
render();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session' || !changes.googleCapture) return;
  capture = changes.googleCapture.newValue;
  render();
});

async function request(type) {
  if (['start', 'automatic'].includes(type) && !limitField.reportValidity()) return;
  if (type === 'automatic' && !targetField.reportValidity()) return;
  if (type === 'automatic') {
    const manifest = chrome.runtime.getManifest();
    const [major, minor] = manifest.version.split('.').map(Number);
    if (!manifest.optional_host_permissions?.includes(googlePermission.origins[0]) ||
        (targetField.value && (major < 1 || (major === 1 && minor < 2)))) {
      message.textContent = reloadMessage;
      return;
    }
  }
  busy = true;
  message.textContent = '';
  render();
  try {
    if (type === 'automatic' && !(await chrome.permissions.request(googlePermission))) {
      message.textContent = 'Allow access to www.google.com to use automatic capture.';
      return;
    }
    const response = await chrome.runtime.sendMessage({
      type, tabId: tab.id, limit: Number(limitField.value), targetEmails: Number(targetField.value)
    });
    if (!response) message.textContent = reloadMessage;
    else if (!response.ok) message.textContent = response.error;
    else if (type === 'import') window.close();
  } catch (error) {
    console.error('Google capture request failed', error);
    message.textContent = type === 'automatic' ?
      'Chrome could not start capture. Reload the helper at chrome://extensions and allow Google access if prompted.' :
      'Chrome could not complete the request. Reload the helper at chrome://extensions and try again.';
  } finally {
    busy = false;
    render();
  }
}

action.addEventListener('click', () => request(onGoogle ? 'start' : automaticRunning() ? 'stop' : 'automatic'));
resumeButton.addEventListener('click', () => request('resume'));
importButton.addEventListener('click', () => request('import'));
