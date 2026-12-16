import React, { useState } from 'react';
import { database } from '../../services/database';
import { SaccoFarmStore, SaccoLoan, loanApr } from '../../services/saccoFarmStore';

const ugx = (n: number) => `UGX ${Math.round(Number(n) || 0).toLocaleString()}`;
const input = 'w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500';

/** Admin: approve or refuse a member's loan application. */
export default function LoanDecision({ loan, onClose, onDone }: { loan: SaccoLoan; onClose: () => void; onDone: (msg: string) => void }) {
  const [paidFrom, setPaidFrom] = useState<'Bank' | 'Petty Cash'>('Bank');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const member = SaccoFarmStore.getMembers().find(m => m.memberId === loan.memberId);
  const owed = SaccoFarmStore.getLoans().filter(l => l.memberId === loan.memberId && (l.status === 'ACTIVE' || l.status === 'DEFAULTED')).reduce((s, l) => s + l.outstandingBalance, 0);

  const decide = async (approve: boolean) => {
    if (busy) return;
    if (!approve && reason.trim().length < 3) return setError('Give a reason. The member will see it.');
    setBusy(true); setError('');
    const res = await database.decideLoan(loan.id, approve, paidFrom, reason.trim());
    setBusy(false);
    if (!res.success) return setError(res.msg);
    onDone(res.msg);
  };

  const rows: [string, string][] = [
    ['Amount', ugx(loan.principal)], ['Months', String(loan.durationMonths)], ['Interest', `${loan.interestRate}% per year`], ['APR', `${loanApr(loan.interestRate, loan.durationMonths).toFixed(1)}%`], ['Total to pay', ugx(loan.totalPayable)],
    ['Each month', ugx(loan.monthlyRepayment)], ['For', loan.purpose || '—'], ['Security', loan.collateral || '—'], ['Guarantor', loan.guarantor || '—'],
    ['Savings now', ugx(member?.savings || 0)], ['Other loans left', ugx(owed)],
  ];

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center sm:p-4 bg-black/70" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-label="Loan application" onClick={e => e.stopPropagation()} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-white rounded-t-3xl sm:rounded-3xl w-full max-w-md max-h-[90vh] overflow-y-auto p-5 space-y-3">
        <p className="font-extrabold">Loan {loan.loanNumber} · {loan.memberName}</p>
        <div className="space-y-1 text-xs">
          {rows.map(([k, v]) => <p key={k} className="flex justify-between gap-4"><span className="text-slate-500">{k}</span><span className="font-bold text-right break-words min-w-0">{v}</span></p>)}
        </div>
        <p className="text-[11px] text-slate-500">To change the amount, interest or months first, use EDIT in Loans.</p>
        <div>
          <label htmlFor="loan-paid-from" className="block text-xs font-bold mb-1">Paid from</label>
          <select id="loan-paid-from" value={paidFrom} onChange={e => setPaidFrom(e.target.value as 'Bank' | 'Petty Cash')} className={input}>
            <option value="Bank">Bank</option><option value="Petty Cash">Petty Cash</option>
          </select>
        </div>
        <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="Reason (needed to refuse)" aria-label="Reason" className={input} />
        {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
          <button type="button" onClick={() => decide(false)} disabled={busy} className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-rose-600 disabled:opacity-60">Refuse</button>
          <button type="button" onClick={() => decide(true)} disabled={busy} className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 disabled:opacity-60">{busy ? 'Please wait…' : 'Approve loan'}</button>
        </div>
      </div>
    </div>
  );
}
