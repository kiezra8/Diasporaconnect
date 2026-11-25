import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { database } from '../../services/database';
import { getSession } from '../../services/api';
import { SaccoFarmStore, requireReason } from '../../services/saccoFarmStore';

const ROLES = ['ADMIN', 'BOARD_MEMBER', 'SECRETARY', 'ACCOUNTANT', 'FARM_WORKER', 'MEMBER'];
const nameOf = (role: string) => role.split('_').map(w => w.charAt(0) + w.slice(1).toLowerCase()).join(' ');
interface Person { key: string; name: string; email: string; phone: string; memberId?: string; memberRow?: string; staffId?: string; role: string; active: boolean }

/** Staff first, then members. One person with both records appears once. */
function people(): Person[] {
  const members = SaccoFarmStore.getMembers();
  const byEmail = new Map<string, (typeof members)[number]>(members.filter(m => m.email).map(m => [m.email.toLowerCase().trim(), m] as [string, (typeof members)[number]]));
  const staff = SaccoFarmStore.getStaff();
  const staffEmails = new Set(staff.map(s => s.email.toLowerCase().trim()));
  let applicants: any[] = [];
  try { applicants = JSON.parse(localStorage.getItem('dc_member_registrations') || '[]'); } catch { /* none */ }
  return [
    ...staff.map(s => {
      const m = byEmail.get(s.email.toLowerCase().trim());
      return { key: `s-${s.id}`, name: s.name, email: s.email, phone: s.phone || m?.phone || '', memberId: m?.memberId, memberRow: m?.id, staffId: s.id, role: s.role, active: s.active !== false };
    }),
    ...members.filter(m => !m.email || !staffEmails.has(m.email.toLowerCase().trim())).map(m => (
      { key: `m-${m.id}`, name: m.name, email: m.email, phone: m.phone, memberId: m.memberId, memberRow: m.id, role: 'MEMBER', active: m.status !== 'SUSPENDED' }
    )),
    // registered, waiting for the Admin
    ...applicants.filter(a => a.status === 'PENDING_APPROVAL' && a.email && !staffEmails.has(a.email.toLowerCase().trim()) && !byEmail.has(a.email.toLowerCase().trim())).map(a => (
      { key: `a-${a.id}`, name: a.fullName || a.email, email: a.email, phone: a.phone || '', role: 'MEMBER', active: true }
    )),
  ];
}

/** Admin: find anyone by name and give them a role. */
export default function PeopleRolesPanel({ onNotify }: { onNotify: (m: string) => void }) {
  const [list, setList] = useState<Person[]>(people);
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [shown, setShown] = useState(30);

  useEffect(() => {
    const r = () => setList(people());
    window.addEventListener('dc_storage_update', r);
    return () => window.removeEventListener('dc_storage_update', r);
  }, []);

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // nothing typed: staff only
  const found = words.length
    ? list.filter(p => { const text = `${p.name} ${p.email} ${p.phone} ${p.memberId || ''} ${nameOf(p.role)}`.toLowerCase(); return words.every(w => text.includes(w)); })
    : list.filter(p => p.staffId);
  const me = (getSession()?.email || '').toLowerCase();

  const run = async (p: Person, fn: () => Promise<{ success: boolean; msg: string }>, done: string) => {
    setBusy(p.key);
    try {
      const res = await fn();
      onNotify(res.success ? done : res.msg);
      if (res.success) setChosen(c => { const { [p.key]: _, ...rest } = c; return rest; });
    } finally { setBusy(''); }
  };

  const saveRole = (p: Person) => {
    const role = chosen[p.key] || p.role;
    if (role === p.role) return;
    if (!p.email) return onNotify(`Add an email for ${p.name} first.`);
    const reason = requireReason(`${p.name}: ${nameOf(p.role)} → ${nameOf(role)}`);
    if (role === 'MEMBER') return run(p, () => database.adminChange('staff', p.staffId!, 'delete', {}, reason), `${p.name} is no longer staff.`);
    if (p.staffId) return run(p, () => database.adminChange('staff', p.staffId!, 'edit', { role }, reason), `${p.name} is now ${nameOf(role)}.`);
    SaccoFarmStore.saveStaffUser({ name: p.name, email: p.email, phone: p.phone || undefined, role, active: true });
    setChosen(c => { const { [p.key]: _, ...rest } = c; return rest; });
    onNotify(`${p.name} is now ${nameOf(role)}.`);
  };

  const setActive = (p: Person, on: boolean) => {
    const reason = requireReason(`${on ? 'Activate' : 'Deactivate'} ${p.name}`);
    const done = `${p.name} ${on ? 'activated' : 'deactivated'}.`;
    if (p.staffId) return run(p, () => database.adminChange('staff', p.staffId!, 'edit', { active: on }, reason), done);
    return run(p, () => database.adminChange('members', p.memberRow!, 'edit', { status: on ? 'ACTIVE' : 'SUSPENDED' }, reason), done);
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-3">
      <h4 className="text-sm font-extrabold text-slate-900 dark:text-white">People and roles</h4>
      <div className="relative">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input value={q} onChange={e => { setQ(e.target.value); setShown(30); }} placeholder="Search a name, role, email or member number" aria-label="Search people"
          className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl pl-9 pr-3 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500" />
      </div>
      {found.length === 0 && <p className="p-4 text-center text-xs text-slate-500">{words.length ? 'Nobody found.' : 'Search a name to give them a role.'}</p>}
      {found.slice(0, shown).map((p, i) => {
        const mine = !!p.email && p.email.toLowerCase() === me;
        const role = chosen[p.key] || p.role;
        return (
          <div key={p.key} className="flex flex-wrap items-center gap-3 p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl">
            <span className="text-[11px] font-mono text-slate-400">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold text-slate-900 dark:text-white break-words">{p.name}{p.memberId ? ` · ${p.memberId}` : ''}</p>
              <p className="text-[11px] text-slate-500 break-all">{p.email || 'No email'}</p>
            </div>
            {!p.active && <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-600">INACTIVE</span>}
            {mine ? <span className="text-xs font-bold text-slate-500">{nameOf(p.role)} (you)</span> : (
              <div className="flex flex-wrap items-center gap-2">
                <select value={role} onChange={e => setChosen(c => ({ ...c, [p.key]: e.target.value }))} aria-label={`Role of ${p.name}`}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500">
                  {ROLES.map(r => <option key={r} value={r}>{nameOf(r)}</option>)}
                </select>
                <button type="button" disabled={role === p.role || busy === p.key} onClick={() => saveRole(p)} className="px-2.5 py-1.5 rounded-xl bg-emerald-600 text-white font-bold text-[11px] disabled:opacity-40">Save</button>
                <button type="button" disabled={busy === p.key} onClick={() => setActive(p, !p.active)}
                  className={`px-2.5 py-1.5 rounded-xl font-bold text-[11px] border disabled:opacity-40 ${p.active ? 'border-rose-500/30 text-rose-500' : 'border-emerald-500/30 text-emerald-600'}`}>{p.active ? 'Deactivate' : 'Activate'}</button>
              </div>
            )}
          </div>
        );
      })}
      {found.length > shown && <button type="button" onClick={() => setShown(n => n + 30)} className="text-xs font-bold text-emerald-700 dark:text-emerald-400">Show more ({found.length - shown})</button>}
    </div>
  );
}
