import React, { useEffect, useState } from 'react';
import { SaccoFarmStore, AuditEntry } from '../services/saccoFarmStore';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Everything done to a record. A member also gets their payments, conversions and loans. */
export function historyOf(ids: Array<string | undefined>, memberId?: string): AuditEntry[] {
  const set = new Set(ids.filter(Boolean) as string[]);
  if (memberId) {
    set.add(memberId);
    SaccoFarmStore.getPaymentRequests().forEach(r => r.memberId === memberId && set.add(r.id));
    SaccoFarmStore.getShareConversionRequests().forEach(r => r.memberId === memberId && set.add(r.id));
    SaccoFarmStore.getLoans().forEach((l: any) => { if (l.memberId === memberId) { set.add(l.id); if (l.loanNumber) set.add(l.loanNumber); } });
  }
  // whole numbers only, so DC-001 never matches DC-0012
  const mention = memberId ? new RegExp(`(^|[^A-Za-z0-9-])${escape(memberId)}($|[^A-Za-z0-9])`) : null;
  return SaccoFarmStore.getAuditTrail()
    .filter(e => (e.entityId && set.has(e.entityId)) || (mention && mention.test(e.summary || '')))
    .sort((a, b) => (b.at || '').localeCompare(a.at || ''));
}

const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };

export default function ReasonHistory({ ids = [], memberId }: { ids?: Array<string | undefined>; memberId?: string }) {
  const [, refresh] = useState(0);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const r = () => refresh(n => n + 1);
    window.addEventListener('dc_audit', r);
    window.addEventListener('dc_storage_update', r);
    return () => { window.removeEventListener('dc_audit', r); window.removeEventListener('dc_storage_update', r); };
  }, []);
  const list = historyOf(ids, memberId);
  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3 text-xs text-left">
      <p className="font-extrabold text-slate-900 dark:text-white mb-1">Actions and reasons</p>
      {list.length === 0 && <p className="text-slate-500 py-1">No actions yet.</p>}
      <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
        {list.slice(0, all ? 300 : 5).map(e => (
          <div key={e.id} className="py-2">
            <p className="font-semibold text-slate-800 dark:text-slate-200">{e.summary}</p>
            <p className={e.reason ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'}>{e.reason ? `Reason: ${e.reason}` : 'No reason recorded'}</p>
            <p className="text-[10px] text-slate-500">{e.actor} · {when(e.at)}</p>
          </div>
        ))}
      </div>
      {list.length > 5 && <button type="button" onClick={() => setAll(a => !a)} className="mt-1 font-bold text-emerald-700 dark:text-emerald-400">{all ? 'Show less' : `Show all (${list.length})`}</button>}
    </div>
  );
}
