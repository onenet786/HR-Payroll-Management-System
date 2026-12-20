// Kiosk setup codes and the per-client server address list.
//
// A setup code is "HRK1." + base64url(JSON.stringify({ v: 1, n: clientName, u: [primaryUrl, fallbackUrl?], t: token })),
// issued by the client's own server. The kiosk learns its server addresses from it instead of a baked kiosk.env, and
// keeps working when one address fails. Pure functions only, so they run under `node --test` without Electron.

const SETUP_CODE_PREFIX = 'HRK1.';

function setupCodeError(message) {
  const error = new Error(message);
  error.code = 'SETUP_CODE_INVALID';
  return error;
}

// True for addresses where plain http:// is acceptable: "localhost" and literal loopback / private IP addresses
// (IPv4 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16; IPv6 ::1, fc00::/7, fe80::/10). Self-hosted servers (e.g. the
// Windows Server package) can run there on plain http://. Names that are resolved by DNS, NetBIOS or mDNS
// (HEADOFFICE, hr.local, srv.lan) are not accepted on http: anyone on the network can answer for such a name and
// collect the kiosk's device key, so they must use https.
function isLocalNetworkHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return false;
  if (host === 'localhost') return true;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some(octet => octet > 255)) return false;
    const [a, b] = octets;
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (host.includes(':')) return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  return false;
}

// https:// everywhere; http:// only for localhost and private IP addresses (see isLocalNetworkHost).
// Returns the address without a trailing slash, or throws a user-facing error.
function normalizePortalUrl(value, invalidMessage = 'The setup code contains an invalid server address') {
  const text = String(value || '').trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    throw setupCodeError(invalidMessage);
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalNetworkHost(url.hostname))) {
    throw setupCodeError(url.protocol === 'http:'
      ? 'Server address must use https (http is allowed only for localhost and private IP addresses such as 192.168.x.x; a server name such as HEADOFFICE or hr.local needs https)'
      : 'Server address must use https');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw setupCodeError(invalidMessage);
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

// A server address typed by the operator in Settings, e.g. "192.168.86.83:8080", "http://localhost:8080" or
// "hr.company.com". Without a scheme, localhost and private IP addresses get http:// and everything else https://
function normalizeServerAddress(value) {
  const text = String(value || '').trim();
  if (!text) throw setupCodeError('Enter the server address');
  let withScheme = text;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    let host = '';
    try { host = new URL(`http://${text}`).hostname; } catch { throw setupCodeError('The server address is not valid'); }
    withScheme = `${isLocalNetworkHost(host) ? 'http' : 'https'}://${text}`;
  }
  return normalizePortalUrl(withScheme, 'The server address is not valid');
}

// Returns { clientName, urls, token } or throws an Error whose message can be shown to the operator as is.
function parseSetupCode(text) {
  // Codes arrive by e-mail, WhatsApp or a printed sheet: drop every space and line break the paste picked up.
  const compact = String(text || '').replace(/\s+/g, '');
  if (!compact) throw setupCodeError('Paste the setup code');
  if (!compact.toUpperCase().startsWith(SETUP_CODE_PREFIX.toUpperCase())) {
    throw setupCodeError('This is not a kiosk setup code');
  }
  const body = compact.slice(SETUP_CODE_PREFIX.length);
  // Buffer's base64url decoder silently skips bad characters, so check the alphabet first.
  if (!body || !/^[A-Za-z0-9_-]+={0,2}$/.test(body)) throw setupCodeError('The setup code is damaged');
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw setupCodeError('The setup code is damaged');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw setupCodeError('The setup code is damaged');
  if (payload.v !== 1) throw setupCodeError('This setup code is for a newer kiosk version. Update the kiosk app.');
  const urls = Array.isArray(payload.u) ? payload.u : [];
  if (urls.length < 1 || urls.length > 2) throw setupCodeError('The setup code is damaged');
  const normalized = [...new Set(urls.map(normalizePortalUrl))];
  const token = typeof payload.t === 'string' ? payload.t.trim() : '';
  if (!token) throw setupCodeError('The setup code is damaged');
  const clientName = typeof payload.n === 'string' ? payload.n.trim().slice(0, 120) : '';
  return { clientName, urls: normalized, token };
}

// Inverse of parseSetupCode (tests, tools). The server builds its own codes.
function buildSetupCode({ clientName, urls, token }) {
  const json = JSON.stringify({ v: 1, n: clientName, u: urls, t: token });
  return SETUP_CODE_PREFIX + Buffer.from(json, 'utf8').toString('base64url');
}

const trimUrl = value => String(value || '').trim().replace(/\/+$/, '');

// Server addresses for this kiosk, preferred first:
// registration.portalUrls (setup code) → [registration.portalUrl] (older registration files) → [envDefault].
// The address that last answered (in memory, else the one saved in the registration file) is moved to the front.
function orderedPortalUrls(registration, envDefault, preferred) {
  const fromCode = Array.isArray(registration?.portalUrls) ? registration.portalUrls.map(trimUrl).filter(Boolean) : [];
  const saved = trimUrl(registration?.portalUrl);
  const list = [...new Set(fromCode.length ? fromCode : saved ? [saved] : [trimUrl(envDefault)])].filter(Boolean);
  const first = [trimUrl(preferred), saved].find(url => url && list.includes(url));
  return first ? [first, ...list.filter(url => url !== first)] : list;
}

// A failure with no HTTP status (ECONNREFUSED, ENOTFOUND, ETIMEDOUT, ECONNRESET, bad address…) means the address
// could not be reached. Any HTTP answer, 4xx or 5xx, came from the server and must not be retried elsewhere.
function isNetworkFailure(error) {
  return !!error && !error.statusCode;
}

// Calls attempt(url) for each address in turn, moving on only after a network-level failure.
// Resolves { url, result } for the address that answered; rejects with the HTTP error (error.portalUrl set) or,
// when no address answered, with the last network error (error.triedUrls lists every address tried).
async function tryPortalUrls(urls, attempt) {
  let lastError = null;
  const attempts = [];
  for (const url of urls) {
    try {
      return { url, result: await attempt(url) };
    } catch (error) {
      if (error && typeof error === 'object') error.portalUrl = url;
      if (!isNetworkFailure(error)) throw error;
      attempts.push({ url, code: error?.code || '', message: error?.message || String(error) });
      lastError = error;
    }
  }
  const error = lastError || new Error('No server address is configured');
  if (typeof error === 'object') {
    error.triedUrls = [...urls];
    error.attempts = attempts;
  }
  throw error;
}

// Plain-language reason and fix for a connection that failed before the server answered (no HTTP status).
// Shown on the kiosk, so it must say what to do, not only an error code.
const CERT_NOT_TRUSTED = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT', 'CERT_UNTRUSTED', 'CERT_SIGNATURE_FAILURE']);
function explainConnectionError({ url = '', code = '', message = '' } = {}) {
  let host = url;
  try { host = new URL(url).host; } catch { /* keep as typed */ }
  const text = `${code} ${message}`;
  if (/name constraint/i.test(text)) {
    return `the server's HTTPS certificate was made by an older version of the HTTPS tool, which this kiosk cannot accept. On the server run the latest tools\\Enable-Https.ps1 again, then install the new HRPayroll-CA on this PC (Install-HRPayroll-CA.cmd).`;
  }
  if (CERT_NOT_TRUSTED.has(code)) {
    return `this PC does not trust the server's HTTPS certificate. Copy the server's https-ca folder to this PC, right-click Install-HRPayroll-CA.cmd -> Run as administrator, then restart the kiosk.`;
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return `the server's HTTPS certificate does not include ${host.replace(/:\d+$/, '')}. On the server run tools\\Enable-Https.ps1 -ExtraNames ${host.replace(/:\d+$/, '')} (Windows), or add this name to the site's SSL certificate (aaPanel), then install the new CA on this PC if asked.`;
  }
  if (code === 'CERT_HAS_EXPIRED' || code === 'CERT_NOT_YET_VALID') {
    return `the server's HTTPS certificate is ${code === 'CERT_HAS_EXPIRED' ? 'expired' : 'not valid yet'}. Check this PC's date and time; if they are right, renew the certificate on the server.`;
  }
  if (code === 'EPROTO' || /wrong.version.number|WRONG_VERSION_NUMBER|packet length too long|http request/i.test(text)) {
    return `${host} answers in plain http, not https. Use the server's HTTPS address (for a self-hosted Windows server usually :8443 or :443, not the :8080 app port).`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') {
    return `the name ${host.replace(/:\d+$/, '')} is not known on this network (it may be the server's own computer name). Use the address that opens the HR portal in a browser on this PC, for example its public IP or domain.`;
  }
  if (code === 'ECONNREFUSED') return `nothing answers on ${host}. Check the port, and that the HR Payroll service is running on the server.`;
  if (code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return `no answer from ${host}. Check this PC's network, and that the port is open in the server's firewall and forwarded by the router or hosting provider.`;
  }
  return `${code || message || 'unknown network error'}. Check the server address and the network connection.`;
}

// One message for a registration/sync that reached no address: each address tried, with its reason.
function describeConnectionFailure(error, urls = []) {
  const attempts = error?.attempts?.length ? error.attempts
    : (error?.triedUrls || urls).map(url => ({ url, code: error?.code || '', message: error?.message || '' }));
  if (!attempts.length) return `Cannot reach the server: ${explainConnectionError({ code: error?.code, message: error?.message })}`;
  return attempts.map(a => `Cannot reach the server at ${a.url}: ${explainConnectionError(a)}`).join('\n');
}

module.exports = {
  SETUP_CODE_PREFIX,
  parseSetupCode,
  buildSetupCode,
  normalizePortalUrl,
  normalizeServerAddress,
  isLocalNetworkHost,
  orderedPortalUrls,
  isNetworkFailure,
  tryPortalUrls,
  explainConnectionError,
  describeConnectionFailure,
};
