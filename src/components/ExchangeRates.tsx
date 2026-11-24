import React, { useEffect, useState } from 'react';

// Market rates against the shilling, refreshed every minute while the page is open.
const CURRENCIES = ['USD', 'GBP', 'EUR', 'CAD', 'AUD', 'AED', 'SAR', 'QAR', 'SEK', 'KES'];
const KEY = 'dc_exchange_rates';
interface Rates { at: number; ugx: Record<string, number> }

const saved = (): Rates | null => { try { const r = JSON.parse(localStorage.getItem(KEY) || 'null'); return r?.ugx ? r : null; } catch { return null; } };

/** Both sources give "1 USD = x"; turned into "1 unit = x UGX". */
export function toUgx(usd: Record<string, string | number>): Record<string, number> {
  const ugx = Number(usd.UGX);
  if (!(ugx > 0)) throw new Error('no UGX rate');
  const out: Record<string, number> = {};
  CURRENCIES.forEach(c => { const v = c === 'USD' ? 1 : Number(usd[c]); if (v > 0) out[c] = ugx / v; });
  return out;
}

async function load(): Promise<Rates> {
  const get = async (url: string) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    try { const r = await fetch(url, { signal: ctrl.signal, credentials: 'omit', referrerPolicy: 'no-referrer' }); if (!r.ok) throw new Error(String(r.status)); return await r.json(); } finally { clearTimeout(t); }
  };
  try {
    return { at: Date.now(), ugx: toUgx((await get('https://api.coinbase.com/v2/exchange-rates?currency=USD')).data.rates) };
  } catch {
    const d = await get('https://open.er-api.com/v6/latest/USD'); // backup, updated once a day
    return { at: (d.time_last_update_unix || 0) * 1000, ugx: toUgx(d.rates) };
  }
}

export default function ExchangeRates() {
  const [rates, setRates] = useState<Rates | null>(saved);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('100');
  const [cur, setCur] = useState('USD');

  useEffect(() => {
    let on = true;
    const refresh = () => {
      if (document.hidden) return;
      load().then(r => { if (!on) return; setRates(r); try { localStorage.setItem(KEY, JSON.stringify(r)); } catch {} }).catch(() => {});
    };
    refresh();
    const t = setInterval(refresh, 60000);
    document.addEventListener('visibilitychange', refresh);
    return () => { on = false; clearInterval(t); document.removeEventListener('visibilitychange', refresh); };
  }, []);

  if (!rates) return null;
  const fmt = (n: number) => n.toLocaleString('en-UG', { maximumFractionDigits: n < 100 ? 2 : 0 });
  const listed = CURRENCIES.filter(c => rates.ugx[c]);
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-4 py-2.5 text-xs">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="w-full flex items-center gap-4 overflow-x-auto whitespace-nowrap text-left">
        <span className="font-bold text-slate-500 dark:text-slate-400">UGX rates</span>
        {listed.map(c => <span key={c} className="text-slate-700 dark:text-slate-200"><b>{c}</b> <span className="font-mono">{fmt(rates.ugx[c])}</span></span>)}
      </button>
      {open && (
        <div className="flex flex-wrap items-center gap-2 pt-2.5 mt-2.5 border-t border-slate-200 dark:border-slate-800">
          <input type="number" min="0" value={amount} onChange={e => setAmount(e.target.value)} aria-label="Amount" className="w-28 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 font-mono text-slate-900 dark:text-white" />
          <select value={cur} onChange={e => setCur(e.target.value)} aria-label="Currency" className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2 py-1.5 font-bold text-slate-900 dark:text-white">{listed.map(c => <option key={c}>{c}</option>)}</select>
          <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">= UGX {fmt((Number(amount) || 0) * (rates.ugx[cur] || 0))}</span>
          <span className="text-slate-400 ml-auto">{new Date(rates.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} · market rate</span>
        </div>
      )}
    </div>
  );
}
