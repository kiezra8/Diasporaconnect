import React, { useState } from 'react';

interface Props { value: string; onChange: (v: string) => void; options: string[]; className?: string; placeholder?: string }

/** A list whose last choice, "Other", lets you type your own. */
export default function OtherSelect({ value, onChange, options, className = '', placeholder = 'Type it here' }: Props) {
  const [typing, setTyping] = useState(() => !!value && !options.includes(value));
  // a form that is cleared or loads another record goes back to the list
  const custom = typing && !options.includes(value) || (!!value && !options.includes(value));
  return (
    <div className="space-y-2">
      <select value={custom ? '__other' : value} className={className}
        onChange={e => { if (e.target.value === '__other') { setTyping(true); onChange(''); } else { setTyping(false); onChange(e.target.value); } }}>
        {options.map(o => <option key={o} value={o}>{o}</option>)}
        <option value="__other">Other</option>
      </select>
      {custom && <input autoFocus required maxLength={80} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} className={className} />}
    </div>
  );
}
