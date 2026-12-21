import React, { useMemo, useState } from 'react';
import { Building2, CheckCircle2, Link2 } from 'lucide-react';
import { parseConnectionCode, saveServerConnection, type ConnectionCode } from '../data/apiBase';

/**
 * First screen of the phone app: one app serves every company, so the employee enters the company's connection code
 * (HRM1.…, printed by the Provider Console or given by the company's IT) or simply the company address.
 */
export function ConnectServerScreen() {
  const [input, setInput] = useState('');
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');

  const parsed = useMemo<{ code?: ConnectionCode; error?: string }>(() => {
    if (!input.trim()) return {};
    try { return { code: parseConnectionCode(input) }; } catch (parseError) { return { error: (parseError as Error).message }; }
  }, [input]);

  const connect = async () => {
    if (!parsed.code) return;
    setChecking(true); setError('');
    for (const url of parsed.code.urls) {
      try {
        const response = await fetch(`${url}/api/auth/status`, { headers: { Accept: 'application/json' } });
        if (response.ok) {
          const body = await response.json().catch(() => ({}));
          saveServerConnection({ clientName: body.companyName || parsed.code.clientName, urls: [url, ...parsed.code.urls.filter(item => item !== url)] });
          window.location.reload();
          return;
        }
      } catch { /* try the next address */ }
    }
    setChecking(false);
    setError('The company server could not be reached. Check the code and your internet connection.');
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[linear-gradient(160deg,#053b3a_0%,#075e54_55%,#047857_100%)] px-4 py-8 text-white" style={{ paddingTop: 'calc(2rem + env(safe-area-inset-top, 0px))' }}>
      <div className="w-full max-w-sm rounded-[28px] bg-white p-6 text-slate-800 shadow-[0_24px_60px_-20px_rgba(2,20,18,0.7)]">
        <div className="mb-4 flex items-center gap-3">
          <span className="rounded-2xl bg-emerald-100 p-3 text-emerald-800"><Building2 className="h-6 w-6" aria-hidden="true" /></span>
          <div>
            <h1 className="text-[22px] font-bold leading-tight text-slate-900">Connect to your company</h1>
            <p className="text-[13px] text-slate-600">Enter the connection code from your HR department.</p>
          </div>
        </div>
        <label className="block text-[13px] font-semibold text-slate-700" htmlFor="connection-code">Connection code or company address</label>
        <textarea id="connection-code" value={input} onChange={event => { setInput(event.target.value); setError(''); }} rows={3} autoCapitalize="off" autoCorrect="off" spellCheck={false}
          placeholder="HRM1.… or yourcompany.binishaqsoft.com"
          className="mt-1.5 w-full rounded-[14px] border-[1.5px] border-slate-300 px-3.5 py-3 font-mono text-base outline-none focus:border-emerald-700 focus:ring-4 focus:ring-emerald-600/15" />
        {parsed.error && <p className="mt-1.5 text-[13px] text-rose-700">{parsed.error}</p>}
        {parsed.code && (
          <p className="mt-2 flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-2.5 text-[13px] text-emerald-900">
            <CheckCircle2 className="h-4 w-4 shrink-0" /> {parsed.code.clientName || 'Company'} · {parsed.code.urls[0].replace(/^https?:\/\//, '')}
          </p>
        )}
        {error && <p role="alert" className="mt-2 text-[13px] text-rose-700">{error}</p>}
        <button type="button" onClick={connect} disabled={!parsed.code || checking}
          className="mt-5 flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-700 text-[17px] font-bold text-white shadow-[0_10px_24px_-10px_rgba(4,120,87,0.8)] transition active:scale-[0.98] hover:bg-emerald-800 disabled:bg-slate-300 disabled:text-slate-600 disabled:shadow-none">
          <Link2 className="h-4 w-4" /> {checking ? 'Connecting…' : 'Connect'}
        </button>
      </div>
    </div>
  );
}
