import { captureGooglePage, googlePermission, importIntoFinder, readFinderQuery } from './capture.js';
import { extractResearchEmails, maxEmailTarget, maxPagesPerQuery, maxPageText } from './research-text.js';
import { buildGoogleQueries, targetsGmail } from './search-plan.js';

const storageKey = 'googleCapture';
const googleUrl = query => `https://www.google.com/search?${new URLSearchParams({ q: query })}`;
let pending = Promise.resolve();

function enqueue(task) {
  const result = pending.then(task);
  pending = result.catch(() => {});
  return result;
}

async function getCapture() {
  return (await chrome.storage.session.get(storageKey))[storageKey];
}

async function store(capture) {
  await chrome.storage.session.set({ [storageKey]: capture });
}

async function readTab(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: captureGooglePage, args: [maxPageText] });
    return result;
  } catch {
    return { issue: 'Google results are no longer available in this tab.' };
  }
}

async function startCapture(tabId, limit) {
  const { issue, query, start, text } = await readTab(tabId);
  if (issue) throw new Error(issue);
  if (!text) throw new Error('No result text was available on this page.');
  await store({ tabId, limit, query, pages: [{ start, text }], status: limit === 1 ? 'complete' : 'collecting' });
}

async function startAutomaticCapture(finderTabId, limit, targetEmails) {
  if (!(await chrome.permissions.contains(googlePermission))) throw new Error('Allow Google access to start automatic capture.');
  const [{ result: query }] = await chrome.scripting.executeScript({ target: { tabId: finderTabId }, func: readFinderQuery });
  if (!query || query.length < 2 || query.length > 500) {
    throw new Error('Enter a query in Email Finder → Google Search → Chrome / Paste results.');
  }
  const finderTab = await chrome.tabs.get(finderTabId);
  const tab = await chrome.tabs.create({ url: googleUrl(query), openerTabId: finderTabId, windowId: finderTab.windowId, active: false });
  await store({
    tabId: tab.id, finderTabId, limit, query, queryIndex: 0, queries: targetEmails ? buildGoogleQueries(query) : [query],
    targetEmails, gmailOnly: Boolean(targetEmails && targetsGmail(query)), emails: [], pages: [], status: 'collecting', expectedStart: 0
  });
  await addPage(tab.id);
}

async function finishAutomaticCapture(capture, issue) {
  let imported = Boolean(capture.imported);
  if (capture.pages.length && !imported) {
    try {
      await sendCapture(capture.finderTabId, capture, capture.query);
      imported = true;
    } catch {
      issue = [issue, 'Open Email Finder and choose Import captured pages.'].filter(Boolean).join(' ');
    }
  }
  await store({ ...capture, status: issue ? 'paused' : 'complete', issue, imported });
}

async function resumeAutomaticCapture(capture) {
  const tab = await chrome.tabs.get(capture.tabId).catch(() => null);
  if (!tab) throw new Error('The Google tab was closed. Start a new capture.');
  const url = tab.url && URL.parse(tab.url);
  if (url?.origin === 'https://www.google.com' && url.pathname.startsWith('/sorry')) {
    await chrome.tabs.update(tab.id, { active: true });
    return;
  }
  const [{ result: query }] = await chrome.scripting.executeScript({
    target: { tabId: capture.finderTabId }, func: readFinderQuery
  });
  if (query !== capture.query) throw new Error('Restore the original Finder query or start a new capture.');
  await store({ ...capture, status: 'collecting', issue: null, needsGoogleCheck: false });
  await addPage(tab.id);
}

async function advanceAutomaticCapture(capture, page) {
  const queryIndex = capture.queryIndex ?? 0;
  let updated = capture;
  if (page.text) {
    if (capture.pages.some(previous => (previous.queryIndex ?? 0) === queryIndex && previous.start === page.start)) return;
    const pages = [...capture.pages, { queryIndex, start: page.start, text: page.text }];
    const emails = capture.targetEmails ?
      [...new Set([...capture.emails, ...extractResearchEmails(page.text, capture.gmailOnly)])] : [];
    updated = { ...capture, pages, emails, imported: false };
    if (capture.targetEmails && emails.length >= capture.targetEmails) return finishAutomaticCapture(updated);
  }

  const pagesThisQuery = updated.pages.filter(previous => (previous.queryIndex ?? 0) === queryIndex).length;
  const nextPage = pagesThisQuery < capture.limit ? page.nextPage : null;
  const nextQuery = capture.queries?.[queryIndex + 1];
  if (!nextPage && !nextQuery) return finishAutomaticCapture(updated);
  const next = nextPage ? { queryIndex, expectedStart: nextPage.start, url: nextPage.url } :
    { queryIndex: queryIndex + 1, expectedStart: 0, url: googleUrl(nextQuery) };
  await store({ ...updated, queryIndex: next.queryIndex, expectedStart: next.expectedStart });
  try {
    await chrome.tabs.update(capture.tabId, { url: next.url });
  } catch {
    await finishAutomaticCapture(updated, 'Chrome could not open the next Google results page.');
  }
}

async function addPage(tabId) {
  const capture = await getCapture();
  if (capture?.tabId !== tabId || capture.status !== 'collecting') return;
  const automatic = capture.finderTabId != null;
  if (automatic) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return finishAutomaticCapture(capture, 'The Google tab was closed.');
    if (tab.status !== 'complete' || tab.pendingUrl) return;
  }
  const page = await readTab(tabId);
  const { issue, needsGoogleCheck, query, start, text } = page;
  const expectedQuery = capture.queries?.[capture.queryIndex] || capture.query;
  if (issue || query !== expectedQuery) {
    if (automatic) return finishAutomaticCapture({ ...capture, needsGoogleCheck: Boolean(needsGoogleCheck) },
      issue || 'The Google query changed.');
    await store({ ...capture, status: 'paused', issue: issue || 'The Google query changed. The earlier pages are ready to import.' });
    return;
  }
  if (automatic && start !== capture.expectedStart) return finishAutomaticCapture(capture, 'Google did not open the next results page.');
  if (automatic) return advanceAutomaticCapture(capture, page);
  if (!text) return;
  if (capture.pages.some(page => page.start === start)) return;
  const pages = [...capture.pages, { start, text }];
  await store({ ...capture, pages, status: pages.length >= capture.limit ? 'complete' : 'collecting' });
}

async function sendCapture(tabId, capture, expectedQuery) {
  if (!capture?.pages.length) throw new Error('Capture a Google results page first.');
  const payload = { query: capture.query, pages: capture.pages.length, text: capture.pages.map(page => page.text).join('\n\n') };
  if (capture.targetEmails) {
    payload.targetEmails = capture.targetEmails;
    payload.queries = capture.queryIndex + 1;
    payload.gmailOnly = capture.gmailOnly;
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId }, func: importIntoFinder, args: [payload, expectedQuery || null]
  });
  if (!result) throw new Error('Open Email Finder in the local CMS and try again.');
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'complete') enqueue(() => addPage(tabId)).catch(console.error);
});

chrome.tabs.onRemoved.addListener(tabId => {
  enqueue(async () => {
    const capture = await getCapture();
    if (capture?.tabId === tabId && capture.finderTabId != null && capture.status === 'collecting') {
      await finishAutomaticCapture(capture, 'The Google tab was closed.');
    }
  }).catch(console.error);
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.url !== chrome.runtime.getURL('popup.html') || !Number.isInteger(message?.tabId)) return;
  const { type, tabId, limit, targetEmails = 0 } = message;
  if (!['start', 'automatic', 'stop', 'resume', 'import'].includes(type)) return;
  enqueue(async () => {
    const capture = await getCapture();
    if (type === 'import') return sendCapture(tabId, capture);
    if (capture?.finderTabId != null && capture.status === 'collecting') {
      if (type === 'stop' && capture.finderTabId === tabId) return finishAutomaticCapture(capture, 'Capture stopped.');
      throw new Error('An automatic capture is already running.');
    }
    if (type === 'stop') return;
    if (type === 'resume') {
      if (capture?.finderTabId !== tabId || capture.status !== 'paused' || !capture.needsGoogleCheck) {
        throw new Error('There is no Google check to resume for this Finder tab.');
      }
      return resumeAutomaticCapture(capture);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > maxPagesPerQuery) throw new Error('Choose 1 to 10 pages per query.');
    if (type !== 'automatic') return startCapture(tabId, limit);
    if (!Number.isInteger(targetEmails) || targetEmails < 0 || targetEmails > maxEmailTarget) {
      throw new Error(`Enter an email target from 1 to ${maxEmailTarget}, or leave it blank.`);
    }
    return startAutomaticCapture(tabId, limit, targetEmails);
  }).then(() => respond({ ok: true }), error => respond({ error: error.message }));
  return true;
});
