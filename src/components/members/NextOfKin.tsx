import React, { useEffect, useState } from 'react';
import { UserRound } from 'lucide-react';
import { database } from '../../services/database';
import { getSession } from '../../services/api';
import { requireReason } from '../../services/saccoFarmStore';

export interface Kin { name: string; relationship: string; phone: string; email?: string; address?: string; photo?: string }
export const EMPTY_KIN: Kin = { name: '', relationship: '', phone: '', email: '', address: '', photo: '' };
const RELATIONS = ['Husband', 'Wife', 'Mother', 'Father', 'Son', 'Daughter', 'Brother', 'Sister'];

/** Passport shape (35 × 45 mm), cut from the middle. */
export function passportPhoto(file: File, W = 350, H = 450): Promise<string> {
  return new Promise((res, rej) => {
    if (!file.type.startsWith('image/')) return rej(new Error('Choose a photo.'));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('This photo cannot be opened.')); };
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.max(W / img.width, H / img.height);
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const g = c.getContext('2d');
      if (!g) return rej(new Error('This photo cannot be opened.'));
      g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
      g.drawImage(img, (W - img.width * scale) / 2, (H - img.height * scale) / 2, img.width * scale, img.height * scale);
      res(c.toDataURL('image/jpeg', 0.8));
    };
    img.src = url;
  });
}

/** The member's own photo, small enough to keep with their record. */
export const profilePhoto = (file: File) => passportPhoto(file, 210, 270);

export function PhotoPicker({ value, onChange, label = 'Your photo' }: { value?: string; onChange: (photo: string) => void; label?: string }) {
  const [error, setError] = useState('');
  return (
    <label className="cursor-pointer inline-block text-center">
      {value ? <img src={value} alt="Your photo" className="w-[105px] h-[135px] object-cover rounded-xl border border-slate-200 dark:border-slate-700" />
        : <div className="w-[105px] h-[135px] rounded-xl border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-400"><UserRound className="w-8 h-8" /></div>}
      <span className="block mt-1 text-xs font-bold text-emerald-600">{value ? 'Change photo' : label}</span>
      <input type="file" accept="image/*" aria-label="Your photo" className="sr-only" onChange={async e => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        setError('');
        try { onChange(await profilePhoto(f)); } catch (err: any) { setError(err.message); }
      }} />
      {error && <span className="block text-xs text-rose-600">{error}</span>}
    </label>
  );
}

/** Staff, board and founding members give no next of kin when they are registered. */
export const noKin = (category: string) => /staff|board|founding/i.test(category);

export const kinProblem = (k: Kin, photoNeeded: boolean): string =>
  !k.name.trim() || !k.relationship.trim() || !k.phone.trim() ? 'Fill in the next of kin: name, relationship and phone.'
    : photoNeeded && !k.photo ? 'Add a passport size photo of the next of kin.' : '';

const KinPhoto = ({ src }: { src?: string }) => src && /^data:image\/jpeg;base64,/.test(src)
  ? <img src={src} alt="Next of kin" className="w-[105px] h-[135px] object-cover rounded-xl border border-slate-200 dark:border-slate-700" />
  : <div className="w-[105px] h-[135px] rounded-xl border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-400"><UserRound className="w-8 h-8" /></div>;

export function KinFields({ value, onChange, required, className }: { value: Kin; onChange: (k: Kin) => void; required?: boolean; className?: string }) {
  const [error, setError] = useState('');
  const cls = className || 'w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500';
  const set = (k: keyof Kin) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError('');
    try { onChange({ ...value, photo: await passportPhoto(f) }); } catch (err: any) { setError(err.message); }
  };
  const label = 'block text-xs font-bold text-slate-500 dark:text-slate-400 mb-1.5';
  return (
    <div className="flex flex-col sm:flex-row gap-4">
      <label className="cursor-pointer text-center self-center sm:self-start">
        <KinPhoto src={value.photo} />
        <span className="block mt-1 text-xs font-bold text-emerald-600">{value.photo ? 'Change photo' : `Passport photo${required ? ' *' : ''}`}</span>
        <input type="file" accept="image/*" aria-label="Passport size photo of the next of kin" onChange={pick} className="sr-only" />
        {error && <span className="block text-xs text-rose-600">{error}</span>}
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 flex-1">
        <label><span className={label}>Full name{required ? ' *' : ''}</span><input value={value.name} onChange={set('name')} maxLength={120} className={cls} /></label>
        <label><span className={label}>Relationship{required ? ' *' : ''}</span><input value={value.relationship} onChange={set('relationship')} maxLength={60} list="dc-relations" className={cls} /></label>
        <datalist id="dc-relations">{RELATIONS.map(r => <option key={r} value={r} />)}</datalist>
        <label><span className={label}>Phone{required ? ' *' : ''}</span><input type="tel" value={value.phone} onChange={set('phone')} maxLength={40} className={cls} /></label>
        <label><span className={label}>Email</span><input type="email" value={value.email || ''} onChange={set('email')} maxLength={120} className={cls} /></label>
        <label className="sm:col-span-2"><span className={label}>Address</span><input value={value.address || ''} onChange={set('address')} maxLength={200} className={cls} /></label>
      </div>
    </div>
  );
}

// The last few next of kin opened on this device, so they show without internet
const CACHE = 'dc_kin_cache';
const cached = (owner: string): Kin | null | undefined => { try { const c = JSON.parse(localStorage.getItem(CACHE) || '{}'); return owner in c ? c[owner] : undefined; } catch { return undefined; } };
const remember = (owner: string, kin: Kin | null) => {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE) || '{}');
    delete c[owner]; c[owner] = kin;
    const keys = Object.keys(c);
    keys.slice(0, Math.max(0, keys.length - 10)).forEach(k => delete c[k]);
    localStorage.setItem(CACHE, JSON.stringify(c));
  } catch { /* storage full: shown with internet only */ }
};

/** The next of kin of a member (or of an application, by its number). */
export default function NextOfKin({ owner, editable = true, onNotify }: { owner: string; editable?: boolean; onNotify?: (m: string) => void }) {
  const [kin, setKin] = useState<Kin | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [form, setForm] = useState<Kin | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [seePhoto, setSeePhoto] = useState(false);

  useEffect(() => {
    let on = true;
    setSeePhoto(false);
    const kept = cached(owner);
    setForm(null); setKin(kept ?? null); setState(kept === undefined ? 'loading' : 'ready');
    const load = () => database.nextOfKin(owner).then(k => { remember(owner, k as Kin | null); if (on) { setKin(k as Kin | null); setState('ready'); } }).catch(() => on && setState(s => (s === 'ready' ? s : 'failed')));
    if (owner) load();
    window.addEventListener('online', load);
    return () => { on = false; window.removeEventListener('online', load); };
  }, [owner]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form || busy) return;
    const p = kinProblem(form, false);
    if (p) return setError(p);
    const reason = getSession()?.role === 'MEMBER' ? '' : requireReason(`Next of kin of ${owner}`);
    setBusy(true); setError('');
    const r = await database.saveNextOfKin(owner, form, reason);
    setBusy(false);
    if (!r.success) return setError(r.msg);
    setKin(form); remember(owner, form); setForm(null);
    onNotify?.(r.msg);
  };

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 text-left">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-extrabold text-slate-900 dark:text-white text-sm">Next of kin</h4>
        {editable && !form && state === 'ready' && <button type="button" onClick={() => { setError(''); setForm({ ...EMPTY_KIN, ...(kin || {}) }); }} className="px-3 py-1.5 rounded-xl border border-emerald-500/40 text-emerald-700 dark:text-emerald-400 font-bold text-xs">{kin ? 'Edit' : 'Add'}</button>}
      </div>
      {state === 'loading' && <p className="text-xs text-slate-500">…</p>}
      {state === 'failed' && <p className="text-xs text-slate-500">Not available now.</p>}
      {state === 'ready' && !form && (kin ? (
        <div className="flex gap-4">
          {kin.photo && seePhoto
            ? <button type="button" onClick={() => setSeePhoto(false)} aria-label="Hide photo" className="shrink-0"><KinPhoto src={kin.photo} /></button>
            : <button type="button" disabled={!kin.photo} onClick={() => setSeePhoto(true)} aria-label="Show photo"
                className="w-[105px] h-[135px] shrink-0 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 flex flex-col items-center justify-center gap-1 text-slate-400 enabled:hover:border-emerald-500 enabled:hover:text-emerald-600">
                <UserRound className="w-8 h-8" />{kin.photo && <span className="text-[11px] font-bold">Show photo</span>}
              </button>}
          <div className="text-xs space-y-1 min-w-0 text-slate-700 dark:text-slate-300">
            <p className="text-sm font-bold text-slate-900 dark:text-white break-words">{kin.name}</p>
            <p>{kin.relationship}</p><p className="font-mono">{kin.phone}</p>
            {kin.email && <p className="break-all">{kin.email}</p>}{kin.address && <p className="break-words">{kin.address}</p>}
          </div>
        </div>
      ) : <p className="text-xs text-slate-500">Not added yet.</p>)}
      {form && (
        <form onSubmit={save} className="space-y-3">
          <KinFields value={form} onChange={setForm} />
          {error && <p className="text-xs font-semibold text-rose-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setForm(null)} className="px-3 py-1.5 text-xs font-bold text-slate-500">Cancel</button>
            <button type="submit" disabled={busy} className="px-4 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold disabled:opacity-60">{busy ? 'Please wait…' : 'Save'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
