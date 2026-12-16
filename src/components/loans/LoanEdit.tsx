import React, { useState } from 'react';
import { database } from '../../services/database';
import { SaccoFarmStore, SaccoLoan, loanApr, loanLimitProblem, loanTerms } from '../../services/saccoFarmStore';

const ugx = (n: number) => `UGX ${Number(n || 0).toLocaleString()}`;
const input = 'w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500';

/** Admin: change a loan. The interest, total, monthly payment and balance are worked out again; payments already made stay. */
export default function LoanEdit({ loan, onClose, onDone }: { loan: SaccoLoan; onClose: () => void; onDone: (msg: string) => void }) {
  const [f, setF] = useState({ principal: String(loan.principal), interestRate: String(loan.interestRate), durationMonths: String(loan.durationMonths), purpose: loan.purpose || '', collateral: loan.collateral || '', guarantor: loan.guarantor || '' });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF(x => ({ ...x, [k]: e.target.value }));
  const principal = Number(f.principal), rate = Number(f.interestRate), months = Number(f.durationMonths);
  const valid = principal > 0 && f.interestRate !== '' && rate >= 0 && rate <= 100 && Number.isInteger(months) && months > 0;
  const t = valid ? loanTerms(principal, rate, months) : null;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!valid) return setError('Check the amount, interest and months.');
    // loans issued before the limits keep their terms; only new terms are checked
    const limit = rate !== loan.interestRate || months !== loan.durationMonths ? loanLimitProblem(rate, months) : '';
    if (limit) return setError(limit);
    if (reason.trim().length < 3) return setError('Give a reason.');
    const plan = SaccoFarmStore.planLoanChange(loan.id, { principal, interestRate: rate, durationMonths: months, purpose: f.purpose.trim(), collateral: f.collateral.trim(), guarantor: f.guarantor.trim() });
    if (plan.error !== undefined) return setError(plan.error);
    setBusy(true); setError('');
    const res = await database.adminChange('loans', loan.id, 'edit', plan.patch, reason.trim());
    if (!res.success) { setBusy(false); return setError(res.msg); }
    let note = '';
    if (plan.payout) {
      const r = plan.payout.id ? await database.adminChange('transactions', plan.payout.id, 'edit', { amount: principal }, reason.trim()) : { success: false };
      if (!r.success) note = ' The money-out entry in Accounting still shows the old amount. Correct it in All Data → Transactions.';
    }
    setBusy(false);
    onDone(`Loan ${loan.loanNumber} updated.${note}`);
  };

  const field = (k: keyof typeof f, label: string, number = false) => (
    <div>
      <label htmlFor={`loan-${k}`} className="block text-[11px] font-bold text-slate-500 mb-1">{label}</label>
      <input id={`loan-${k}`} type={number ? 'number' : 'text'} step={k === 'durationMonths' ? 1 : 'any'} min={number ? 0 : undefined} maxLength={200} value={f[k]} onChange={set(k)} className={`${input} ${number ? 'font-mono' : ''}`} />
    </div>
  );

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center sm:p-4 bg-black/70" onClick={() => !busy && onClose()}>
      <form onSubmit={save} onClick={e => e.stopPropagation()} className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 space-y-3">
        <p className="font-extrabold text-slate-900 dark:text-white">Edit loan {loan.loanNumber} · {loan.memberName}</p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {field('principal', 'Amount lent (UGX)', true)}
          {field('interestRate', 'Interest (% per year)', true)}
          {field('durationMonths', 'Months', true)}
        </div>
        {field('purpose', 'Purpose')}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {field('collateral', 'Collateral')}
          {field('guarantor', 'Guarantor')}
        </div>
        {t && (
          <div className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-3 text-xs space-y-1 text-slate-900 dark:text-white">
            {([['Interest', t.interest], ['Total to pay', t.total], ['Each month', t.monthly], ['Paid so far', loan.amountPaid || 0], ['Left to pay', Math.max(0, t.total - (loan.amountPaid || 0))]] as [string, number][]).map(([l, v], i) => (
              <p key={l} className={`flex justify-between gap-4 ${i === 4 ? 'font-black' : ''}`}><span>{l}</span><span className="font-mono">{ugx(v)}</span></p>
            ))}
            <p className="flex justify-between gap-4"><span>APR</span><span className="font-mono">{loanApr(rate, months).toFixed(1)}%</span></p>
          </div>
        )}
        <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="Reason *" aria-label="Reason" className={input} />
        {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
          <button type="submit" disabled={busy} className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 disabled:opacity-60">{busy ? 'Please wait…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}
