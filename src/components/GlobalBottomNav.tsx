import React, { useState, useEffect, useRef } from 'react';
import { useLocation, useNavigate, Link } from 'react-router-dom';
import { Home, MessageSquare, LogIn, LayoutDashboard, MoreHorizontal, Phone, X, ExternalLink, Target, Info, Target as TargetIcon, ShieldCheck, Eye, Sparkles, Sprout, BookOpen } from 'lucide-react';
import { getSession } from '../services/api';

export default function GlobalBottomNav() {
  const location = useLocation();
  const navigate = useNavigate();
  const [session, setSession] = useState(() => getSession());
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);

  // Listen for login/logout and session updates
  useEffect(() => {
    const checkSession = () => setSession(getSession());
    const openChat = () => chatClick.current();
    window.addEventListener('storage', checkSession);
    window.addEventListener('dc_storage_update', checkSession);
    window.addEventListener('dc_auth_change', checkSession);
    window.addEventListener('dc_open_chat', openChat);
    return () => {
      window.removeEventListener('storage', checkSession);
      window.removeEventListener('dc_storage_update', checkSession);
      window.removeEventListener('dc_auth_change', checkSession);
      window.removeEventListener('dc_open_chat', openChat);
    };
  }, []);

  // Close menus when clicking outside or navigating
  useEffect(() => {
    setShowMoreMenu(false);
  }, [location.pathname]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (showMoreMenu && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showMoreMenu]);

  // Determine user's portal dashboard route based on role
  const getDashboardPath = () => {
    if (!session) return '/signin';
    const role = session.role;
    if (role === 'MEMBER') return '/member';
    if (role === 'ADMIN') return '/admin';
    if (role === 'BOARD_MEMBER') return '/board';
    if (role === 'FARM_WORKER') return '/farm';
    if (role === 'ACCOUNTANT') return '/accountant';
    if (role === 'SECRETARY') return '/secretary';
    return '/member';
  };

  const dashboardPath = getDashboardPath();
  const isPortalActive = session && (
    location.pathname === dashboardPath ||
    location.pathname.startsWith('/member') ||
    location.pathname.startsWith('/admin') ||
    location.pathname.startsWith('/farm') ||
    location.pathname.startsWith('/board') ||
    location.pathname.startsWith('/accountant') ||
    location.pathname.startsWith('/secretary') ||
    location.pathname.startsWith('/sacco')
  );

  const isHomeActive = location.pathname === '/';
  const isFarmLifeActive = location.pathname === '/farmlife' || location.pathname.startsWith('/farmlife');
  const isPlanningActive = location.pathname === '/planning' || (isPortalActive && location.search.includes('tab=planning'));
  const isSignInActive = !session && location.pathname.startsWith('/signin');

  // Handle Planning Click
  const handlePlanningClick = () => {
    if (session && isPortalActive) {
      window.dispatchEvent(new CustomEvent('dc_portal_tab_switch', { detail: 'planning' }));
    } else if (session) {
      navigate('/member?tab=planning');
    } else {
      navigate('/planning');
    }
  };

  // Chat is inside the app: open it in the portal (visitors sign in first)
  const handleChatClick = () => {
    const s = getSession();
    if (!s) navigate('/signin');
    else if (isPortalActive) window.dispatchEvent(new CustomEvent('dc_portal_tab_switch', { detail: 'chat' }));
    else navigate(`${dashboardPath}?tab=chat`);
  };
  const chatClick = useRef(handleChatClick);
  chatClick.current = handleChatClick;

  // Handle Account / Dashboard Click
  const handleAccountClick = () => {
    if (session) {
      if (isPortalActive) {
        window.dispatchEvent(new CustomEvent('dc_portal_tab_switch', { detail: 'dashboard' }));
      } else {
        navigate(dashboardPath);
      }
    } else {
      navigate('/signin');
    }
  };

  // Handle Settings Click
  const handleSettingsClick = () => {
    if (session) {
      if (isPortalActive) {
        window.dispatchEvent(new CustomEvent('dc_portal_tab_switch', { detail: 'settings' }));
      } else {
        navigate(`${dashboardPath}?tab=settings`);
      }
    } else {
      navigate('/signin');
    }
  };

  return (
    <>
      {/* ─────────────────────────────────────────────────────────────
          MORE DETAILS MODAL / ACTION SHEET (TOP NAV DETAILS)
         ───────────────────────────────────────────────────────────── */}
      {showMoreMenu && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm animate-in fade-in duration-200">
          <div
            ref={moreMenuRef}
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-4 relative"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white uppercase tracking-wider">
                  Explore More
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Diaspora Connect Sections
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMoreMenu(false)}
                className="p-1.5 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <Link
                to="/about"
                onClick={() => setShowMoreMenu(false)}
                className="flex items-center gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200/70 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 transition"
              >
                <Info className="w-4 h-4 text-emerald-600" />
                <span>About Us</span>
              </Link>

              <Link
                to="/vision"
                onClick={() => setShowMoreMenu(false)}
                className="flex items-center gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200/70 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 transition"
              >
                <Eye className="w-4 h-4 text-amber-500" />
                <span>Vision</span>
              </Link>

              <Link
                to="/mission"
                onClick={() => setShowMoreMenu(false)}
                className="flex items-center gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200/70 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 transition"
              >
                <Sparkles className="w-4 h-4 text-emerald-500" />
                <span>Mission</span>
              </Link>

              <Link
                to="/values"
                onClick={() => setShowMoreMenu(false)}
                className="flex items-center gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200/70 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 transition"
              >
                <ShieldCheck className="w-4 h-4 text-blue-500" />
                <span>Values</span>
              </Link>

              <Link
                to="/farmlife"
                onClick={() => setShowMoreMenu(false)}
                className="flex items-center gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200/70 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 transition"
              >
                <Sprout className="w-4 h-4 text-emerald-600" />
                <span>Farm Life</span>
              </Link>

              <Link
                to="/blog"
                onClick={() => setShowMoreMenu(false)}
                className="flex items-center gap-2.5 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200/70 dark:border-slate-700 text-xs font-bold text-slate-800 dark:text-slate-100 transition"
              >
                <BookOpen className="w-4 h-4 text-indigo-500" />
                <span>Blog</span>
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          UNIVERSAL BOTTOM NAVIGATION DOCK (MOBILE ONLY - HIDDEN ON DESKTOPS)
         ───────────────────────────────────────────────────────────── */}
      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl border-t border-slate-200 dark:border-slate-800 px-3 py-1.5 flex items-center justify-around shadow-2xl pb-[max(10px,env(safe-area-inset-bottom))] transition-all duration-300"
        aria-label="Bottom Navigation Bar"
      >
        {/* 1. HOME — Public Website */}
        <Link
          to="/"
          onClick={() => { setShowMoreMenu(false); }}
          className={`flex flex-col items-center justify-center flex-1 py-1 transition group ${
            isHomeActive
              ? 'text-emerald-700 dark:text-emerald-400 font-extrabold'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <div className={`p-1 rounded-xl transition ${isHomeActive ? 'bg-emerald-500/10' : 'group-hover:bg-slate-100 dark:group-hover:bg-slate-800'}`}>
            <Home className="w-5 h-5" />
          </div>
          <span className="text-[10px] font-bold mt-0.5 tracking-wider uppercase">Home</span>
        </Link>

        {/* 2. FARM LIFE (public) / PLANNING (signed in) */}
        {session ? (
          <button
            type="button"
            onClick={() => { setShowMoreMenu(false); handlePlanningClick(); }}
            className={`flex flex-col items-center justify-center flex-1 py-1 transition cursor-pointer group ${
              isPlanningActive
                ? 'text-emerald-700 dark:text-emerald-400 font-extrabold'
                : 'text-slate-600 dark:text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-400'
            }`}
          >
            <div className={`p-1 rounded-xl transition ${isPlanningActive ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' : 'group-hover:bg-slate-100 dark:group-hover:bg-slate-800'}`}>
              <Target className="w-5 h-5" />
            </div>
            <span className="text-[10px] font-bold mt-0.5 tracking-wider uppercase">Planning</span>
          </button>
        ) : (
          <Link
            to="/farmlife"
            onClick={() => { setShowMoreMenu(false); }}
            className={`flex flex-col items-center justify-center flex-1 py-1 transition group ${
              isFarmLifeActive
                ? 'text-emerald-700 dark:text-emerald-400 font-extrabold'
                : 'text-slate-600 dark:text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-400'
            }`}
          >
            <div className={`p-1 rounded-xl transition ${isFarmLifeActive ? 'bg-emerald-500/15' : 'group-hover:bg-slate-100 dark:group-hover:bg-slate-800'}`}>
              <Sprout className="w-5 h-5" />
            </div>
            <span className="text-[10px] font-bold mt-0.5 tracking-wider uppercase">Farm Life</span>
          </Link>
        )}

        {/* 3. CHAT (in the app) */}
        <button
          type="button"
          onClick={() => { setShowMoreMenu(false); handleChatClick(); }}
          className={`flex flex-col items-center justify-center flex-1 py-1 transition cursor-pointer group ${
            'text-slate-600 dark:text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-400'
          }`}
        >
          <div className={`p-1 rounded-xl transition group-hover:bg-slate-100 dark:group-hover:bg-slate-800`}>
            <MessageSquare className="w-5 h-5" />
          </div>
          <span className="text-[10px] font-bold mt-0.5 tracking-wider uppercase">Chat</span>
        </button>

        {/* 4. SIGN IN / ACCOUNT (DASHBOARD) */}
        <button
          type="button"
          onClick={() => { setShowMoreMenu(false); handleAccountClick(); }}
          className={`flex flex-col items-center justify-center flex-1 py-1 transition cursor-pointer group ${
            isPortalActive || isSignInActive
              ? 'text-emerald-700 dark:text-emerald-400 font-extrabold'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <div className={`p-1 rounded-xl transition ${
            isPortalActive || isSignInActive
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
              : 'group-hover:bg-slate-100 dark:group-hover:bg-slate-800'
          }`}>
            {session ? (
              <LayoutDashboard className="w-5 h-5" />
            ) : (
              <LogIn className="w-5 h-5" />
            )}
          </div>
          <span className="text-[10px] font-bold mt-0.5 tracking-wider uppercase">
            {session ? 'Account' : 'Sign In'}
          </span>
        </button>

        {/* 5. MORE — Top Navbar Details */}
        <button
          type="button"
          onClick={() => {
            setShowMoreMenu(prev => !prev);
          }}
          className={`flex flex-col items-center justify-center flex-1 py-1 transition cursor-pointer group ${
            showMoreMenu
              ? 'text-emerald-700 dark:text-emerald-400 font-extrabold'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <div className={`p-1 rounded-xl transition ${showMoreMenu ? 'bg-emerald-500/15' : 'group-hover:bg-slate-100 dark:group-hover:bg-slate-800'}`}>
            <MoreHorizontal className="w-5 h-5" />
          </div>
          <span className="text-[10px] font-bold mt-0.5 tracking-wider uppercase">More</span>
        </button>
      </nav>
    </>
  );
}
