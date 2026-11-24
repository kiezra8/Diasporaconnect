import React, { useState } from 'react';

/** The key to add in an authenticator app: open it directly, copy the key, or scan the QR code. */
export default function AuthenticatorSetup({ qrCode, secret, uri }) {
  const [copied, setCopied] = useState(false);
  const grouped = (secret || '').replace(/(.{4})/g, '$1 ').trim();
  // the picture must be encoded, or some browsers cut it off and show nothing
  const picture = (qrCode || '').startsWith('data:image/svg+xml;utf-8,')
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrCode.slice('data:image/svg+xml;utf-8,'.length))}`
    : qrCode;
  const copy = async () => {
    try { await navigator.clipboard.writeText(secret); }
    catch {
      const t = document.createElement('textarea');
      t.value = secret; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };
  return (
    <div className="space-y-3 text-xs text-slate-600 dark:text-slate-300">
      {uri && <a href={uri} className="block text-center py-2.5 rounded-xl border border-emerald-500 text-emerald-700 dark:text-emerald-400 font-bold md:hidden">Open my authenticator app</a>}
      <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800 text-center space-y-2">
        <p>Or add this key in the app (time-based):</p>
        <p className="font-mono font-bold text-sm break-words select-all text-slate-900 dark:text-white">{grouped}</p>
        <button type="button" onClick={copy} className="px-4 py-1.5 rounded-lg bg-emerald-600 text-white font-bold">{copied ? 'Copied' : 'Copy key'}</button>
      </div>
      {picture && (
        <div className="text-center space-y-2">
          <p>Or scan with another phone:</p>
          <img src={picture} alt="QR code" className="w-44 h-44 mx-auto bg-white p-2 rounded-xl border border-slate-200" />
        </div>
      )}
    </div>
  );
}
