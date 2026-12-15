import React, { useState } from 'react';
import { database } from '../../services/database';
import { SaccoFarmStore, SaccoLoan } from '../../services/saccoFarmStore';

/** Admin: delete a loan, with a reason. It goes to the Bin, together with its entries in Accounting if chosen. */
export default function LoanDelete({ loan, onClose, onDone }: { loan: SaccoLoan; onClose: () => void; onDone: (msg: string) => void }) {
  const { payout, repayments } = SaccoFarmStore.loanEntries(loan);
  const entries = [...repayments, ...(payout ? [payout] : [])];
  const [withEntries, setWithEntries] = useState(true);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const remove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (reason.trim().length < 3) return setError('Give a reason.');
    setBusy(true); setError('');
    // entries first: if one fails, the loan is still here and it can be tried again
    for (const id of withEntries ? entries.map(t => t.id) : []) {
      const r = await database.adminChange('transactions', id, 'delete', {}, reason.trim());
      if (!r.success) { setBusy(false); return setError(`${r.msg} The loan was not deleted. Try again.`); }
    }
    const res = await database.adminChange('loans', loan.id, 'delete', {}, reason.trim());
    setBusy(false);
    if (!res.success) return setError(res.msg);
    onDone(`Loan ${loan.loanNumber} was deleted. You can bring it back from All Data → Bin.`);
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center sm:p-4 bg-black/70" onClick={() => !busy && onClose()}>
      <form onSubmit={remove} onClick={e => e.stopPropagation()} className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl w-full max-w-md p-5 space-y-3">
        <p className="font-extrabold text-slate-900 dark:text-white">Delete loan {loan.loanNumber} · {loan.memberName}?</p>
        <p className="text-xs text-slate-600 dark:text-slate-400">UGX {loan.principal.toLocaleString()} lent, UGX {(loan.amountPaid || 0).toLocaleString()} paid. You can bring it back from All Data → Bin.</p>
        {entries.length > 0 && (
          <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input type="checkbox" checked={withEntries} disabled={busy} onChange={e => setWithEntries(e.target.checked)} className="mt-0.5" />
            <span>Also delete its {entries.length} {entries.length === 1 ? 'entry' : 'entries'} in Accounting (money paid out and repayments). Choose this if the loan was entered by mistake.</span>
          </label>
        )}
        <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="Reason *" aria-label="Reason"
          className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-rose-500" />
        {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
          <button type="submit" disabled={busy} className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-rose-600 disabled:opacity-60">{busy ? 'Please wait…' : 'Delete'}</button>
        </div>
      </form>
    </div>
  );
}
