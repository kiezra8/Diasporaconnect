import React, { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import LoanApply from './LoanApply';
import { SaccoFarmStore, SaccoLoan, addMonths, loanApr } from '../../services/saccoFarmStore';

const ugx = (n: number) => `UGX ${Math.round(Number(n) || 0).toLocaleString()}`;
const day = (iso?: string) => {
  const d = new Date(`${(iso || '').slice(0, 10)}T00:00:00`);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
};
const STATUS: Record<SaccoLoan['status'], string> = { PENDING_APPROVAL: 'Waiting for approval', ACTIVE: 'Active', CLEARED: 'Fully paid', DEFAULTED: 'Overdue' };
const card = 'bg-white dark:bg-slate-900 border-2 border-emerald-500/40 dark:border-emerald-600/40 rounded-2xl p-5 shadow-sm space-y-4';
const input = 'w-full bg-slate-50 dark:bg-slate-950 border-2 border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2.5 text-slate-900 dark:text-white text-sm font-bold focus:outline-none focus:border-emerald-500';

interface Line { date?: string; what: string; added: number; paid: number; principal: number; interest: number; balance: number }

/** Money lent, the interest, then every payment, with what is left after each. */
function loanLines(l: SaccoLoan): Line[] {
  const b = SaccoFarmStore.getLoanBreakdown(l);
  const given = l.disbursementDate || l.applicationDate;
  let balance = l.principal;
  const lines: Line[] = [{ date: given, what: 'Loan given', added: l.principal, paid: 0, principal: 0, interest: 0, balance }];
  balance += b.totalInterest;
  lines.push({ date: given, what: `Interest (${l.interestRate}% per year, ${l.durationMonths} months)`, added: b.totalInterest, paid: 0, principal: 0, interest: 0, balance });
  // newest first in the record; the statement reads from the oldest
  const pays = [...(l.repaymentHistory || [])].reverse().sort((x, y) => (x.date || '').localeCompare(y.date || ''));
  const listed = pays.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const other = (l.amountPaid || 0) - listed;
  if (other > 0) {
    balance -= other;
    lines.push({ what: 'Earlier payments', added: 0, paid: other, principal: 0, interest: 0, balance });
  }
  pays.forEach(p => {
    balance -= Number(p.amount) || 0;
    lines.push({
      date: p.date, what: `Payment${p.paymentMethod ? ` · ${p.paymentMethod}` : ''}${p.reference ? ` · ${p.reference}` : ''}`,
      added: 0, paid: p.amount, principal: p.principalPortion || 0, interest: p.interestPortion || 0, balance,
    });
  });
  return lines;
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

function printStatement(l: SaccoLoan) {
  const w = window.open('', '_blank', 'width=800,height=900');
  if (!w) { window.print(); return; }
  const n = (v: number) => v ? Math.round(v).toLocaleString() : '';
  const boxes = [
    ['Member', `${l.memberName} (${l.memberId})`], ['Loan', `${l.loanNumber} · ${STATUS[l.status]}`],
    ['Total to pay', ugx(l.totalPayable)], ['Paid', ugx(l.amountPaid)],
    ['Left to pay', ugx(l.outstandingBalance)], ['Each month', ugx(l.monthlyRepayment)],
  ];
  w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Loan Statement ${esc(l.loanNumber)} - ${esc(l.memberName)}</title><style>
    body{font-family:-apple-system,"Segoe UI",Roboto,sans-serif;margin:36px;color:#0f172a}h1{font-size:20px;color:#059669;margin:0}h2{font-size:16px;margin:6px 0 16px}
    .g{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:16px}.b{border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;font-size:13px;font-weight:700}.b small{display:block;color:#64748b;font-size:10px}
    table{width:100%;border-collapse:collapse;font-size:12px}th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left}th{background:#f1f5f9}.r{text-align:right;white-space:nowrap}footer{margin-top:24px;font-size:10px;color:#64748b}
    </style></head><body>
    <h1>DIASPORA CONNECT FARMERS SACCO LTD</h1><h2>Loan Statement ${esc(l.loanNumber)}</h2>
    <div class="g">${boxes.map(([k, v]) => `<div class="b"><small>${esc(k)}</small>${esc(v)}</div>`).join('')}</div>
    <table><thead><tr><th>Date</th><th>Details</th><th class="r">Added</th><th class="r">Paid</th><th class="r">To loan</th><th class="r">To interest</th><th class="r">Left (UGX)</th></tr></thead><tbody>
    ${loanLines(l).map(x => `<tr><td>${esc(day(x.date))}</td><td>${esc(x.what)}</td><td class="r">${n(x.added)}</td><td class="r">${n(x.paid)}</td><td class="r">${n(x.principal)}</td><td class="r">${n(x.interest)}</td><td class="r"><b>${Math.round(x.balance).toLocaleString()}</b></td></tr>`).join('')}
    </tbody></table><footer>Printed ${esc(new Date().toLocaleDateString('en-GB'))} · Diaspora Connect Farmers SACCO Ltd · Reg: CS/8912/Uganda · Email: info@diasporaconnectt.com · Plot 14, Kampala Road</footer></body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 300);
}

interface CardProps { key?: React.Key; l: SaccoLoan; onPaid: () => void; onNotify: (m: string) => void }

function LoanCard({ l, onPaid, onNotify }: CardProps) {
  const [open, setOpen] = useState(false);
  const [paying, setPaying] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('MTN Mobile Money');
  const b = SaccoFarmStore.getLoanBreakdown(l);
  const running = l.status === 'ACTIVE' || l.status === 'DEFAULTED';
  const waiting = SaccoFarmStore.getPaymentRequests().filter(r =>
    r.purpose === 'loan' && r.loanId === l.id && (r.status === 'PENDING_VERIFICATION' || r.status === 'VERIFIED_AWAITING_ADMIN'));
  const free = l.outstandingBalance - waiting.reduce((s, r) => s + r.amount, 0);

  const pay = (e: React.FormEvent) => {
    e.preventDefault();
    const res = SaccoFarmStore.submitPaymentRequest({
      memberId: l.memberId, kind: 'DEPOSIT', purpose: 'loan', loanId: l.id,
      amount: Number(amount), method, notes: `Loan payment ${l.loanNumber}`,
    });
    onNotify(res.msg);
    if (res.success) { setPaying(false); setAmount(''); onPaid(); }
  };

  const figures: [string, string][] = [
    ['Left to pay', ugx(l.outstandingBalance)], ['Paid', ugx(l.amountPaid)], ['Each month', ugx(l.monthlyRepayment)], ['Next payment', running ? day(l.nextDueDate) : '—'],
    ['Loan given', ugx(l.principal)], ['Interest', `${ugx(b.totalInterest)} (${l.interestRate}% per year)`], ['Total to pay', ugx(l.totalPayable)], ['Months', String(l.durationMonths)],
    ['APR', `${loanApr(l.interestRate, l.durationMonths).toFixed(1)}%`], ['Last payment', l.disbursementDate ? day(addMonths(l.disbursementDate, l.durationMonths)) : '—'],
  ];

  return (
    <div className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-extrabold text-slate-900 dark:text-white">Loan {l.loanNumber}</p>
          {l.purpose && <p className="text-xs text-slate-500">{l.purpose}</p>}
        </div>
        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${l.status === 'CLEARED' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' : l.status === 'DEFAULTED' ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400' : 'bg-blue-500/15 text-blue-700 dark:text-blue-300'}`}>{STATUS[l.status]}</span>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        {figures.map(([k, v], i) => (
          <div key={k}>
            <p className="text-slate-500">{k}</p>
            <p className={`font-mono font-black ${i === 0 ? 'text-base text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-white'}`}>{v}</p>
          </div>
        ))}
      </div>
      <div className="w-full bg-slate-200 dark:bg-slate-800 rounded-full h-2">
        <div className="bg-emerald-500 h-2 rounded-full" style={{ width: `${l.totalPayable > 0 ? Math.min(100, (l.amountPaid / l.totalPayable) * 100) : 0}%` }} />
      </div>
      {waiting.map(r => (
        <p key={r.id} className="text-xs font-bold text-amber-600">
          {ugx(r.amount)} payment {r.status === 'VERIFIED_AWAITING_ADMIN' ? 'is waiting for the Admin' : r.tid ? 'is with the Accountant' : 'is open in the chat'}.
        </p>
      ))}

      <div className="flex flex-wrap gap-2">
        {running && free > 0 && !paying && (
          <button type="button" onClick={() => { setAmount(String(Math.min(l.monthlyRepayment || free, free))); setPaying(true); }}
            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-black text-xs">PAY LOAN</button>
        )}
        {l.status !== 'PENDING_APPROVAL' && (
          <button type="button" onClick={() => setOpen(o => !o)}
            className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-bold text-xs">{open ? 'HIDE STATEMENT' : 'STATEMENT'}</button>
        )}
      </div>

      {paying && (
        <form onSubmit={pay} className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`pay-${l.id}`} className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">Amount (UGX)</label>
              <input id={`pay-${l.id}`} type="number" required min="1" max={free} step="1" value={amount} onChange={e => setAmount(e.target.value)} className={`${input} font-mono`} />
            </div>
            <div>
              <label htmlFor={`how-${l.id}`} className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">Pay with</label>
              <select id={`how-${l.id}`} value={method} onChange={e => setMethod(e.target.value)} className={input}>
                {['MTN Mobile Money', 'Airtel Money', 'Bank Wire'].map(m => <option key={m}>{m}</option>)}
              </select>
            </div>
          </div>
          {Number(amount) > 0 && <p className="text-xs text-slate-600 dark:text-slate-300">Left after this payment: <b className="font-mono">{ugx(Math.max(0, free - Number(amount)))}</b></p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setPaying(false)} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
            <button type="submit" className="px-5 py-2 rounded-xl bg-emerald-600 text-white font-bold text-xs">Send to chat</button>
          </div>
        </form>
      )}

      {open && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">Loan Statement</h4>
            <button type="button" onClick={() => printStatement(l)}
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-200 text-xs font-bold border border-slate-300 dark:border-slate-700 flex items-center gap-1.5">
              <Printer className="w-4 h-4 text-emerald-600" /> Print Statement
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-300">
                <tr>{['Date', 'Details', 'Added', 'Paid', 'To loan', 'To interest', 'Left'].map((h, i) => <th key={h} className={`p-2.5 ${i > 1 ? 'text-right' : ''}`}>{h}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 text-slate-900 dark:text-slate-200">
                {loanLines(l).map((x, i) => (
                  <tr key={i}>
                    <td className="p-2.5 whitespace-nowrap">{day(x.date)}</td>
                    <td className="p-2.5">{x.what}</td>
                    {[x.added, x.paid, x.principal, x.interest].map((v, k) => (
                      <td key={k} className={`p-2.5 text-right font-mono ${k === 1 ? 'font-bold text-emerald-700 dark:text-emerald-400' : ''}`}>{v ? Math.round(v).toLocaleString() : ''}</td>
                    ))}
                    <td className="p-2.5 text-right font-mono font-black">{Math.round(x.balance).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

/** A member's own loans: what is left, the statement, and paying through the chat. */
export default function MemberLoans({ memberId, onPaid, onNotify }: { memberId: string; onPaid: () => void; onNotify: (m: string) => void }) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const r = () => refresh(n => n + 1);
    window.addEventListener('dc_storage_update', r);
    return () => window.removeEventListener('dc_storage_update', r);
  }, []);
  const loans = memberId ? SaccoFarmStore.getLoans().filter(l => l.memberId === memberId) : [];
  return (
    <div className="space-y-4">
      <h3 className="text-lg font-extrabold text-slate-900 dark:text-white">My Loans</h3>
      <LoanApply waiting={loans.some(l => l.status === 'PENDING_APPROVAL')} onSent={msg => { onNotify(msg); onPaid(); }} />
      {loans.length === 0 && <div className={card}><p className="text-sm text-slate-500 text-center">You have no loans.</p></div>}
      {loans.map(l => <LoanCard key={l.id} l={l} onPaid={onPaid} onNotify={onNotify} />)}
    </div>
  );
}
