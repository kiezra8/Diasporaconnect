import React, { useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { database } from '../../services/database';
import { api } from '../../services/api';
import { SaccoFarmStore, holdReason, MONTH_KEYS } from '../../services/saccoFarmStore';
import { exportExcel, exportPdf, readTable, norm, headerOf } from '../../services/dataFiles';

type Row = Record<string, any>;
interface Plan { edits: { id: string; name: string; patch: Row }[]; adds: Row[]; skipped: number; ignored: string[] }

const ALIASES: Record<string, string> = { fullname: 'name', membername: 'name', membernumber: 'memberId', memberno: 'memberId', no: 'memberId', mobile: 'phone', phonenumber: 'phone', telephone: 'phone', emailaddress: 'email', type: 'category', membertype: 'category', bf: 'broughtForward', balancebroughtforward: 'broughtForward' };
const MEMBER_FIELDS = ['memberId', 'name', 'phone', 'email', 'category', 'nin', 'joinDate', 'status', 'broughtForward', 'adminFee', 'shares', ...MONTH_KEYS];
const NUMBERS = new Set(['broughtForward', 'adminFee', 'shares', ...MONTH_KEYS]);
const toNumber = (s: string) => /\d/.test(String(s)) ? Number(String(s).replace(/[^0-9.\-]/g, '')) : NaN;

/** Admin: the list on screen to Excel or PDF, and an Excel, CSV or PDF list back into the records. */
export default function DataFiles({ table, title, rows, all, idOf, locked, onNotify }: {
  table: string; title: string; rows: Row[]; all: Row[]; idOf: (r: Row) => string; locked: (k: string) => boolean; onNotify?: (m: string) => void;
}) {
  const [busy, setBusy] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const btn = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50';

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    try { await fn(); } catch (e: any) { onNotify?.(e?.message || 'The file could not be made.'); } finally { setBusy(''); }
  };

  const read = async (file: File) => {
    setError(''); setReason('');
    const { headers, rows: lines } = await readTable(file);
    const fields = new Set<string>(table === 'members' ? MEMBER_FIELDS : []);
    all.forEach(r => Object.keys(r).forEach(k => fields.add(k)));
    const byNorm = new Map([...fields].map(k => [norm(k), k]));
    const keys = headers.map(h => { const n = norm(h); return byNorm.get(n) || (table === 'members' ? ALIASES[n] : undefined) || ''; });
    const ignored = headers.filter((h, i) => h && !keys[i]);
    const idKey = table === 'members' ? 'memberId' : table === 'task_assignments' ? 'taskId' : table === 'period_closes' ? 'month' : 'id';
    const p: Plan = { edits: [], adds: [], skipped: 0, ignored };
    for (const line of lines) {
      const v: Row = {};
      keys.forEach((k, i) => { if (k && line[i] !== undefined && line[i] !== '') v[k] = line[i]; });
      const id = v[idKey] ?? v.id;
      const old = id ? all.find(r => idOf(r) === id || r.memberId === id) : undefined;
      if (old) {
        const patch: Row = {};
        for (const [k, s] of Object.entries(v)) {
          if (k === idKey || k === 'id' || locked(k) || (typeof old[k] === 'string' && old[k].startsWith('data:'))) continue;
          const was = old[k];
          let now: any = s;
          if (typeof was === 'number' || (was === undefined && NUMBERS.has(k))) { now = toNumber(s); if (!Number.isFinite(now)) continue; }
          else if (typeof was === 'boolean') now = /^(yes|true|1)$/i.test(s);
          else if (was && typeof was === 'object') { try { now = JSON.parse(s); } catch { continue; } }
          if (JSON.stringify(now) !== JSON.stringify(was ?? '')) patch[k] = now;
        }
        if (Object.keys(patch).length) p.edits.push({ id: idOf(old), name: String(old.name || old.fullName || old.memberName || idOf(old)), patch });
      } else if (table === 'members' && v.name) p.adds.push(v);
      else p.skipped++;
    }
    setPlan(p);
  };

  const apply = async () => {
    if (!plan || busy) return;
    const why = reason.trim();
    if (why.length < 3) return setError('Give a reason.');
    setBusy('import'); setError('');
    let done = 0; const problems: string[] = [];
    for (const e of plan.edits) {
      const r = await database.adminChange(table, e.id, 'edit', e.patch, why);
      if (r.success) done++; else problems.push(`${e.name}: ${r.msg}`);
    }
    for (const a of plan.adds) {
      try {
        const taken = new Set(SaccoFarmStore.getMembers().map(m => m.memberId));
        let no = /^DC-\d+$/i.test(a.memberId || '') && !taken.has(a.memberId.toUpperCase()) ? a.memberId.toUpperCase() : '';
        if (!no && navigator.onLine !== false) no = await api.reserveMemberNo();
        const m: Row = { memberId: no, name: a.name, phone: a.phone || '', email: (a.email || '').toLowerCase().trim(), category: a.category || '', nin: a.nin || '',
          joinDate: a.joinDate || new Date().toISOString().slice(0, 10), status: /^(ACTIVE|PENDING|SUSPENDED)$/i.test(a.status || '') ? a.status.toUpperCase() : 'ACTIVE' };
        for (const k of NUMBERS) m[k] = Number.isFinite(toNumber(a[k] ?? '')) ? toNumber(a[k]) : 0;
        if (!a.adminFee) m.adminFee = 50000;
        holdReason(why);
        SaccoFarmStore.addMember(m as any);
        done++;
      } catch (err: any) { problems.push(`${a.name}: ${err?.message || 'not added'}`); }
    }
    window.dispatchEvent(new Event('dc_storage_update'));
    setBusy('');
    setPlan(null);
    onNotify?.(`${done} saved.${problems.length ? ` ${problems.length} not saved: ${problems.slice(0, 3).join('; ')}` : ''}`);
  };

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!!busy || !rows.length} onClick={() => run('xlsx', () => exportExcel(title, rows))} className={btn}><Download className="w-3.5 h-3.5" />{busy === 'xlsx' ? 'Please wait…' : 'Excel'}</button>
        <button type="button" disabled={!!busy || !rows.length} onClick={() => run('pdf', () => exportPdf(title, rows))} className={btn}><Download className="w-3.5 h-3.5" />{busy === 'pdf' ? 'Please wait…' : 'PDF'}</button>
        {table !== 'chat_messages' && (
          <label className={`${btn} cursor-pointer ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
            <Upload className="w-3.5 h-3.5" />{busy === 'read' ? 'Reading…' : 'Import'}
            <input type="file" accept=".xlsx,.csv,.pdf" className="sr-only" aria-label={`Import ${title}`} onChange={e => {
              const f = e.target.files?.[0]; e.target.value = '';
              if (f) run('read', () => read(f));
            }} />
          </label>
        )}
      </div>

      {plan && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center sm:p-4 bg-black/70" onClick={() => !busy && setPlan(null)}>
          <div onClick={e => e.stopPropagation()} className="bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[90vh] flex flex-col p-5 gap-3">
            <p className="font-extrabold text-slate-900 dark:text-white">Import: {title}</p>
            <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1 overflow-y-auto min-h-0">
              {table === 'members' && <p><strong>{plan.adds.length}</strong> new member{plan.adds.length === 1 ? '' : 's'}{plan.adds.length ? `: ${plan.adds.slice(0, 8).map(a => a.name).join(', ')}${plan.adds.length > 8 ? '…' : ''}` : ''}</p>}
              <p><strong>{plan.edits.length}</strong> record{plan.edits.length === 1 ? '' : 's'} changed{plan.edits.length ? `: ${plan.edits.slice(0, 8).map(e => `${e.name} (${Object.keys(e.patch).map(headerOf).join(', ')})`).join('; ')}${plan.edits.length > 8 ? '…' : ''}` : ''}</p>
              {plan.skipped > 0 && <p className="text-amber-600">{plan.skipped} row{plan.skipped === 1 ? '' : 's'} not matched{table === 'members' ? '' : ' (new records are added only for members)'}.</p>}
              {plan.ignored.length > 0 && <p className="text-slate-500">Columns not used: {plan.ignored.join(', ')}</p>}
            </div>
            {plan.edits.length + plan.adds.length > 0 ? (
              <>
                <input value={reason} onChange={e => setReason(e.target.value)} maxLength={300} placeholder="Reason *" aria-label="Reason"
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500" />
                {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
                <div className="flex justify-end gap-2">
                  <button type="button" disabled={!!busy} onClick={() => setPlan(null)} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Cancel</button>
                  <button type="button" disabled={!!busy} onClick={apply} className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-emerald-600 disabled:opacity-60">{busy === 'import' ? 'Saving…' : 'Save'}</button>
                </div>
              </>
            ) : (
              <div className="flex justify-end"><button type="button" onClick={() => setPlan(null)} className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500">Close</button></div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
