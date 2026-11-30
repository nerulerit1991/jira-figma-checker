async function request(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const t = (key) => `/tickets/${encodeURIComponent(key)}`;

export const api = {
  status: (refresh = false) => request(`/status${refresh ? '?refresh=1' : ''}`),
  agentUsage: (refresh = false) => request(`/agent-usage${refresh ? '?refresh=1' : ''}`),
  viewports: () => request('/settings/viewports'),
  setViewports: (viewports) => request('/settings/viewports', { method: 'PUT', body: { viewports } }),
  setAgent: (provider) => request('/settings/agent', { method: 'POST', body: { provider } }),
  fixConnection: (target) => request(`/connections/${target}/fix`, { method: 'POST' }),
  signOutAll: () => request('/connections/sign-out-all', { method: 'POST' }),
  signOutConnection: (target) => request('/connections/sign-out', { method: 'POST', body: { target } }),
  connectionJobs: () => request('/connections/jobs'),
  tickets: () => request('/tickets'),
  reorderTickets: (keys) => request('/tickets/order', { method: 'PUT', body: { keys } }),
  createTicket: (jiraUrl) => request('/tickets', { method: 'POST', body: { jiraUrl } }),
  ticket: (key) => request(t(key)),
  updateTicket: (key, changes) => request(t(key), { method: 'PATCH', body: changes }),
  deleteTicket: (key) => request(t(key), { method: 'DELETE' }),
  deleteAllTickets: () => request('/tickets', { method: 'DELETE' }),
  fetchJira: (key, force, via, reset = false) => request(`${t(key)}/jira`, { method: 'POST', body: { force, via, reset } }),
  progress: (key) => request(`${t(key)}/progress`),
  fetchFigma: (key, url, body = {}) => request(`${t(key)}/figma`, { method: 'POST', body: { ...body, url } }),
  checkUi: (key, url) => request(`${t(key)}/check`, { method: 'POST', body: { url } }),
  recheckUi: (key, url) => request(`${t(key)}/check/recheck`, { method: 'POST', body: { url } }),
  figmaProjects: () => request('/full-figma'),
  figmaFrames: (key, fileKey) => request(`${t(key)}/figma/frames${fileKey ? `?fileKey=${encodeURIComponent(fileKey)}` : ''}`),
  useFigmaFrame: (key, nodeId, fileKey) => request(`${t(key)}/figma/frame`, { method: 'POST', body: { nodeId, fileKey } }),
  // Interaction flow (mapped by the server from Figma's prototype links): allow a risky screen, click through and compare.
  updateFlow: (key, changes) => request(`${t(key)}/flow`, { method: 'PATCH', body: changes }),
  checkFlow: (key, url) => request(`${t(key)}/flow/check`, { method: 'POST', body: { url } }),
  findImprovements: (key, url) => request(`${t(key)}/improvements`, { method: 'POST', body: { url } }),
  generateTests: (key, url) => request(`${t(key)}/tests/generate`, { method: 'POST', body: { url } }),
  runTests: (key, url) => request(`${t(key)}/tests/run`, { method: 'POST', body: { url } }),
  runGlobalTests: (key, url) => request(`${t(key)}/global-tests/run`, { method: 'POST', body: { url } }),
  runSecurityTests: (key, url) => request(`${t(key)}/security-tests/run`, { method: 'POST', body: { url } }),
  verifyScript: (key, file, hash, verified) => request(`${t(key)}/tests/verify`, { method: 'POST', body: { file, hash, verified } }),
  rerunFailedTests: (key, url) => request(`${t(key)}/tests/rerun-failed`, { method: 'POST', body: { url } }),
  tokens: (key) => request(`${t(key)}/tokens`),
  login: (key) => request(`${t(key)}/login`),
  // On: sign in with the .env test account before runs. Off: forget the ticket's login.
  // profile: which .env account (null = default PROJECT_*, or a PROJECT_<NAME>_* profile).
  setLogin: (key, on, profile = null) => (on ? request(`${t(key)}/login`, { method: 'PUT', body: { useEnv: true, profile } }) : request(`${t(key)}/login`, { method: 'DELETE' })),
  // Signs in now and saves the session (a site with an OTP or CAPTCHA asks for it in the pop-up).
  signIn: (key) => request(`${t(key)}/login/test`, { method: 'POST', body: {} }),
  forgetSession: (key) => request(`${t(key)}/login/session`, { method: 'DELETE' }),
  // Clicks the site's "Log out" with the saved session, then deletes it. Returns settings + { logout: { ok, message } }.
  logout: (key) => request(`${t(key)}/login/logout`, { method: 'POST', body: {} }),
  // The OTP or CAPTCHA typed for the sign-in step `id`; value null cancels the sign-in.
  answerChallenge: (key, id, value) => request(`${t(key)}/login/challenge`, { method: 'POST', body: { id, value } }),
  // Monitoring: website URLs checked for console errors, exceptions and failed requests.
  monitor: () => request('/monitor'),
  addMonitorSite: (url, profile) => request('/monitor/sites', { method: 'POST', body: { url, profile } }),
  runMonitorSite: (id) => request(`/monitor/sites/${encodeURIComponent(id)}/run`, { method: 'POST', body: {} }),
  removeMonitorSite: (id) => request(`/monitor/sites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  answerMonitorChallenge: (profile, id, value) => request('/monitor/challenge', { method: 'POST', body: { profile, id, value } }),
  screenshotUrl: (key, viewport, at) => `/api${t(key)}/screenshot/${viewport}?t=${encodeURIComponent(at)}`,
};

export function parseJiraKey(input) {
  const text = String(input || '').trim();
  const match =
    text.match(/[?&]selectedIssue=([A-Z][A-Z0-9_]*-\d+)/i) ||
    text.match(/\/browse\/([A-Z][A-Z0-9_]*-\d+)/i) ||
    text.match(/^([A-Z][A-Z0-9_]*-\d+)$/i);
  return match ? match[1].toUpperCase() : null;
}
