import React, { useState } from 'react';
import { api, getSession } from '../../services/api';
import { SaccoMember, requireReason } from '../../services/saccoFarmStore';

export function newPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  const n = crypto.getRandomValues(new Uint32Array(12));
  return Array.from(n, (b, i) => (i % 4 === 3 ? String(2 + (b % 8)) : chars[b % chars.length])).join('');
}

const input = 'flex-1 min-w-0 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5 text-xs font-mono text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500';

export function PasswordField({ value, onChange, required }: { value: string; onChange: (v: string) => void; required?: boolean }) {
  return (
    <div className="flex gap-2">
      <input type="text" autoComplete="off" required={required} minLength={10} value={value} onChange={e => onChange(e.target.value)} placeholder="10+ letters and numbers" className={input} />
      <button type="button" onClick={() => onChange(newPassword())} className="px-3.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300 hover:border-emerald-500">Generate</button>
    </div>
  );
}

export function LoginReady({ name, email, password, onClose }: { name: string; email: string; password: string; onClose: () => void }) {
  return (
    <div className="p-4 rounded-2xl border border-emerald-500/40 bg-emerald-500/5 space-y-2 text-xs">
      <p className="font-extrabold text-slate-900 dark:text-white">Login ready for {name}</p>
      <p className="font-mono break-all text-slate-800 dark:text-slate-200">{email}<br />{password}</p>
      <div className="flex gap-2">
        <button type="button" onClick={() => navigator.clipboard?.writeText(`Diaspora Connect sign-in\nEmail: ${email}\nPassword: ${password}`).catch(() => {})} className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold">Copy</button>
        <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-bold text-slate-600 dark:text-slate-300">Done</button>
      </div>
    </div>
  );
}

/** For a member already in the records: gives them an email + password to sign in with (no KYC). */
export default function GiveLogin({ member }: { member: SaccoMember }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState(member.email || '');
  const [password, setPassword] = useState('');
  const isAdmin = getSession()?.role === 'ADMIN';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ email: string; password: string } | null>(null);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const what = `Login for ${member.name} (${member.memberId})`;
    const reason = requireReason(what);
    setBusy(true); setError('');
    try {
      await api.createMemberLogin(email, password, member.name, reason, member.memberId);
            setDone({ email: email.toLowerCase().trim(), password });
      setPassword(''); setOpen(false);
    } catch (err: any) { setError(err?.message || 'Could not create the login.'); }
    setBusy(false);
  };

  if (done) return <LoginReady name={member.name} {...done} onClose={() => setDone(null)} />;
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="px-4 py-2 rounded-xl border border-emerald-500/40 text-emerald-700 dark:text-emerald-400 font-bold text-xs hover:bg-emerald-500/10">Sign-in details</button>;
  if (!member.email && !isAdmin) return <p className="text-xs text-rose-600 font-semibold">Add this member’s email first.</p>;
  return (
    <form onSubmit={create} className="space-y-2 text-xs">
      {isAdmin
        ? <input type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="Email" aria-label="Email" className={`${input} w-full`} />
        : <p className="font-mono text-slate-600 dark:text-slate-300 break-all">{member.email}</p>}
      <PasswordField value={password} onChange={setPassword} required />
      {error && <p className="text-rose-600 font-semibold">{error}</p>}
      <button type="submit" disabled={busy} className="px-4 py-2 rounded-xl bg-emerald-600 disabled:opacity-60 text-white font-bold">{busy ? 'Saving…' : 'Save'}</button>
    </form>
  );
}
