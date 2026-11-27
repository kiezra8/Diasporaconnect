import React from 'react';

/** The member's own photo, or their initials when they have none. */
export default function MemberAvatar({ name, photo, className = 'w-10 h-10 rounded-2xl text-sm' }: { name: string; photo?: string; className?: string }) {
  return photo
    ? <img src={photo} alt={name} className={`${className} object-cover object-top shrink-0 border border-emerald-500/40`} />
    : <div className={`${className} bg-emerald-600 text-white font-black flex items-center justify-center shrink-0`}>{(name || '?').slice(0, 2).toUpperCase()}</div>;
}
