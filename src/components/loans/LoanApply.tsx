import React, { useState } from 'react';
import { database } from '../../services/database';
import { SaccoFarmStore, LOAN_MAX_MONTHS, LOAN_MIN_MONTHS, addMonths, loanApr, loanLimitProblem, loanTerms } from '../../services/saccoFarmStore';

const ugx = (n: number) => `UGX ${Math.round(Number(n) || 0).toLocaleString()}`;
const day = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const input = 'w-full bg-slate-50 dark:bg-slate-950 border-2 border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2.5 text-slate-900 dark:text-white text-sm font-bold focus:outline-none focus:border-emerald-500';
const label = 'block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1';

/** Member: apply for a loan. It goes to the Admin through the chat. */
export default function LoanApply({ waiting, onSent }: { waiting: boolean; onSent: (msg: string) => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [months, setMonths] = useState('');
  const [purpose, setPurpose] = useState('');
  const [collateral, setCollateral] = useState('');
  const [guarantor, setGuarantor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rate = SaccoFarmStore.getLoanRate();
  const terms = rate !== null && Number(amount) > 0 && Number(months) > 0 ? loanTerms(Number(amount), rate, Number(months)) : null;

  const problem = terms && rate !== null ? loanLimitProblem(rate, Number(months)) : '';
  const today = new Date().toISOString().slice(0, 10);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (problem) return setError(problem);
    setBusy(true); setError('');
    const res = await database.applyForLoan({ amount: Number(amount), months: Number(months), purpose, collateral, guarantor });
    setBusy(false);
    if (!res.success) return setError(res.msg);
    onSent(res.msg);
  };

  if (waiting) return null;
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs">APPLY FOR A LOAN</button>;
  return (
    <form onSubmit={send} className="bg-white dark:bg-slate-900 border-2 border-emerald-500/40 dark:border-emerald-600/40 rounded-2xl p-5 shadow-sm space-y-3">
      <h4 className="font-extrabold text-slate-900 dark:text-white">Apply for a Loan</h4>
      {rate === null ? <p className="text-sm text-slate-500">The loan interest has not been set yet. Ask the office in the chat.</p> : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label htmlFor="la-amount" className={label}>Amount (UGX) *</label>
              <input id="la-amount" type="number" required min="1" step="1" value={amount} onChange={e => setAmount(e.target.value)} className={`${input} font-mono`} /></div>
            <div><label htmlFor="la-months" className={label}>Months to pay *</label>
              <input id="la-months" type="number" required min={LOAN_MIN_MONTHS} max={LOAN_MAX_MONTHS} step="1" placeholder={`${LOAN_MIN_MONTHS} to ${LOAN_MAX_MONTHS}`} value={months} onChange={e => setMonths(e.target.value)} className={`${input} font-mono`} /></div>
            <div className="sm:col-span-2"><label htmlFor="la-purpose" className={label}>What is it for? *</label>
              <input id="la-purpose" required minLength={3} maxLength={300} value={purpose} onChange={e => setPurpose(e.target.value)} className={input} /></div>
            <div><label htmlFor="la-security" className={label}>Security</label>
              <input id="la-security" maxLength={300} value={collateral} onChange={e => setCollateral(e.target.value)} placeholder="For example land or a car" className={input} /></div>
            <div><label htmlFor="la-guarantor" className={label}>Guarantor</label>
              <input id="la-guarantor" maxLength={200} value={guarantor} onChange={e => setGuarantor(e.target.value)} placeholder="Name and phone" className={input} /></div>
          </div>
          {terms && !problem ? (
            <div className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-3 text-xs space-y-1 text-slate-900 dark:text-white">
              {([['You get', ugx(Number(amount))], ['Interest', `${rate}% per year, ${ugx(terms.interest)}`], ['APR', `${loanApr(rate, Number(months)).toFixed(1)}%`], ['Total to pay', ugx(terms.total)],
                ['Each month', `${ugx(terms.monthly)} × ${months}`], ['First payment', day(addMonths(today, 1))], ['Last payment', day(addMonths(today, Number(months)))]] as [string, string][]).map(([k, v]) => (
                <p key={k} className="flex justify-between gap-4"><span>{k}</span><span className="font-mono font-bold text-right">{v}</span></p>
              ))}
              <p className="text-[11px] opacity-80 pt-1">Dates if it is approved today. APR is the full cost of the loan for a year.</p>
            </div>
          ) : <p className={`text-xs ${problem ? 'font-semibold text-rose-600' : 'text-slate-600 dark:text-slate-300'}`}>{problem || `Interest: ${rate}% per year. Pay back in ${LOAN_MIN_MONTHS} to ${LOAN_MAX_MONTHS} months.`}</p>}
        </>
      )}
      {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} disabled={busy} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
        {rate !== null && <button type="submit" disabled={busy} className="px-5 py-2 rounded-xl bg-emerald-600 text-white font-bold text-xs disabled:opacity-60">{busy ? 'Please wait…' : 'Send application'}</button>}
      </div>
    </form>
  );
}
