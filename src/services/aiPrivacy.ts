// What leaves for the AI: names, phones and emails only of members who allowed it. Everyone else is a [number],
// and the number is turned back into the name here, on the Admin's screen.
import { SaccoFarmStore } from './saccoFarmStore';

interface Person { id: string; name?: string; email?: string; phone?: string }
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function hiddenPeople(): Person[] {
  const members = SaccoFarmStore.getMembers();
  const allowed = new Set(members.filter(m => m.aiAllowed === true).map(m => (m.email || '').toLowerCase()).filter(Boolean));
  const out: Person[] = members.filter(m => m.aiAllowed !== true).map(m => ({ id: m.memberId, name: m.name, email: m.email, phone: m.phone }));
  try {
    for (const a of JSON.parse(localStorage.getItem('dc_member_registrations') || '[]')) {
      if (a?.id && !allowed.has(String(a.email || '').toLowerCase())) out.push({ id: String(a.id), name: a.fullName || a.name, email: a.email, phone: a.phone });
    }
  } catch { /* none */ }
  return out;
}

/** A copy of the request in which the people who did not allow it are only numbers. */
export function hidePeople<T>(body: T): T {
  const to = new Map<string, string>();
  const words: string[] = [];
  for (const p of hiddenPeople()) {
    const add = (v?: string, min = 4) => {
      const t = String(v || '').trim().replace(/\s+/g, ' ');
      if (t.length < min || to.has(t.toLowerCase())) return;
      to.set(t.toLowerCase(), `[${p.id}]`); words.push(t);
    };
    add(p.name); add(p.email);
    const digits = String(p.phone || '').replace(/\D/g, '');
    if (digits.length >= 9) { add(p.phone, 9); add(digits, 9); add(`0${digits.slice(-9)}`, 9); add(digits.slice(-9), 9); }
  }
  if (!words.length) return body;
  words.sort((a, b) => b.length - a.length);
  // \\n before a name: records inside a text are written as JSON
  const any = new RegExp(`(^|[^\\p{L}\\p{N}]|\\\\[nrt])\\+?(${words.map(w => esc(w).replace(/ /g, '\\s+')).join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  const walk = (v: any): any => typeof v === 'string' ? v.replace(any, (_all, before, w) => before + (to.get(w.toLowerCase().replace(/\s+/g, ' ')) || '[hidden]'))
    : Array.isArray(v) ? v.map(walk)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'thoughtSignature' ? x : walk(x)])) : v;
  return walk(body);
}

/** For the Admin's screen, and for what the advisor asks the app to do: [DC-001] alone is the number, inside a text it is the name. */
export function showPeople<T>(v: T): T {
  if (typeof v === 'string') {
    const only = v.match(/^\s*\[([A-Za-z]+-[\w-]+)\]\s*$/);
    if (only) return only[1] as T;
    if (!/\[[A-Za-z]+-/.test(v)) return v;
    const names = new Map(hiddenPeople().map(p => [p.id, p.name || p.id]));
    return v.replace(/\[([A-Za-z]+-[\w-]+)\]/g, (all, id) => names.get(id) ?? all) as T;
  }
  if (Array.isArray(v)) return v.map(showPeople) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, showPeople(x)])) as T;
  return v;
}
