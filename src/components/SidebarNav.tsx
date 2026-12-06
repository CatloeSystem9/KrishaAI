import React, { useState, useCallback } from 'react';
import {
  History,
  BrainCircuit,
  Lock,
  HardDrive,
  MapPin,
  Globe,
  AudioLines,
  Eye,
  Gamepad2,
  Settings,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import { WindowsLogo } from './WindowsLogo';
import { ActiveModal, UserLocation } from '../types';

interface SidebarNavProps {
  activeModal: ActiveModal;
  onSelectModal: (modal: ActiveModal) => void;
  location?: UserLocation | null;
}

/**
 * Narrow left sidebar — icon-only strip matching the Chrome reference UI.
 * Vertical arrangement: brand orb at top, nav icons in the middle,
 * Windows icon at the bottom. No scrollable list, no text labels.
 */
export const SidebarNav: React.FC<SidebarNavProps> = ({ activeModal, onSelectModal, location }) => {
  const [canScrollUp, setCanScrollUp] = useState(false);
  const [canScrollDown, setCanScrollDown] = useState(false);

  const handleNavClick = (modal: ActiveModal) => {
    onSelectModal(activeModal === modal ? null : modal);
  };

  // Nav icon definitions: (id, icon, modal, activeColor, inactiveColor, title)
  const navItems = [
    { id: 'conversations', icon: History, modal: 'conversations' as ActiveModal, title: 'Previous Conversations' },
    { id: 'memory', icon: BrainCircuit, modal: 'memory' as ActiveModal, title: 'Memory' },
    { id: 'vault', icon: Lock, modal: 'vault' as ActiveModal, title: 'Local Private Vault' },
    { id: 'files', icon: HardDrive, modal: 'files' as ActiveModal, title: 'Computer Storage & Files' },
    { id: 'apps', icon: WindowsLogo, modal: 'apps' as ActiveModal, title: 'Windows Apps' },
    { id: 'location', icon: MapPin, modal: 'location' as ActiveModal, title: 'Google Maps Location' },
    { id: 'web_browser', icon: Globe, modal: 'web_browser' as ActiveModal, title: 'Web Browser' },
    { id: 'screen_vision', icon: Eye, modal: 'screen_vision' as ActiveModal, title: 'Screen Vision' },
    { id: 'transcribe', icon: AudioLines, modal: 'transcribe' as ActiveModal, title: 'Transcribe Audio' },
    { id: 'habits', icon: Gamepad2, modal: 'habits' as ActiveModal, title: 'Daily Habits' },
    { id: 'settings', icon: Settings, modal: 'settings' as ActiveModal, title: 'Settings' },
  ];

  const sidebarColor = activeModal === 'apps' ? 'text-blue-300 bg-blue-950/40 border border-blue-500/40 shadow-[0_0_12px_rgba(59,130,246,0.3)]' : 'text-slate-500 hover:text-blue-300 hover:bg-blue-950/30 border border-transparent hover:border-blue-500/20';

  return (
    <>
      {/* Desktop/Tablet Left Sidebar — narrow icon strip */}
      <aside
        className="hidden sm:flex w-14 flex-col items-center justify-between py-6 border-r border-blue-900/20 bg-[#050810] shrink-0 z-30 select-none h-full max-h-screen relative overflow-hidden transition-all duration-300"
      >
        {/* Top Brand Orb */}
        <div className="shrink-0 mb-4 flex flex-col items-center">
          <button
            type="button"
            onClick={() => onSelectModal(null)}
            title="Krisha Presence"
            className="w-10 h-10 rounded-full bg-blue-500/10 flex items-center justify-center border border-blue-500/20 hover:border-blue-500/50 hover:bg-blue-500/20 hover:shadow-[0_0_15px_rgba(59,130,246,0.4)] transition-all cursor-pointer group"
          >
            <span className="w-2.5 h-2.5 rounded-full bg-blue-400 shadow-[0_0_8px_#3b82f6] group-hover:scale-110 transition-transform" />
          </button>
        </div>

        {/* Navigation Icons */}
        <nav className="flex flex-col items-center space-y-3 flex-1 w-full py-2 px-1">
          {navItems.map((item) => {
            const isActive = activeModal === item.modal;
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                id={`nav-${item.id}`}
                title={item.title}
                onClick={() => handleNavClick(item.modal)}
                className={`relative w-10 h-10 rounded-full flex items-center justify-center transition-all duration-200 cursor-pointer group ${isActive ? sidebarColor.replace('text-blue-300', 'text-blue-300').replace('bg-blue-950/40', 'bg-blue-950/50') : 'text-slate-500 hover:text-blue-300 hover:bg-blue-950/30 border border-transparent hover:border-blue-500/20'}`}
              >
                <Icon className={`w-5 h-5 ${isActive ? 'text-blue-300' : 'text-slate-400'}`} />
                {isActive && (
                  <span className="absolute -right-1 top-1/2 -translate-y-1/2 w-1 h-2.5 rounded-full bg-blue-400 shadow-[0_0_6px_#38bdf8]" />
                )}
                {item.id === 'location' && location && (
                  <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_4px_#34d399]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Windows Icon */}
        <div className="shrink-0 mb-2 flex items-center justify-center">
          <button
            type="button"
            onClick={() => handleNavClick('apps')}
            title="Windows Apps"
            className={`w-10 h-10 rounded-full flex items-center justify-center transition-all duration-200 cursor-pointer ${activeModal === 'apps' ? 'bg-blue-950/50 border border-blue-500/40 text-blue-300 shadow-[0_0_12px_rgba(59,130,246,0.3)]' : 'text-slate-500 hover:text-blue-300 hover:bg-blue-950/30 border border-transparent hover:border-blue-500/20'}`}
          >
            <WindowsLogo className="w-5 h-5" />
          </button>
        </div>

        {/* Bottom Accent */}
        <div className="shrink-0 mt-2 flex items-center justify-center">
          <div className="w-2 h-2 rounded-full bg-blue-900/40" />
        </div>
      </aside>

      {/* Mobile Top Navigation Bar */}
      <header className="sm:hidden w-full px-4 py-3 flex items-center justify-between border-b border-blue-900/20 bg-[#050810] z-30 select-none">
        <button
          onClick={() => onSelectModal(null)}
          className="flex items-center gap-2"
        >
          <span className="w-2 h-2 rounded-full bg-blue-500 shadow-[0_0_8px_#3b82f6]" />
          <span className="text-xs font-light tracking-[0.3em] uppercase text-blue-100/90">
            Krisha
          </span>
        </button>

        <div className="flex items-center gap-1 overflow-x-auto scroll-smooth py-1">
          {navItems.map((item) => {
            const isActive = activeModal === item.modal;
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                id={`mobile-nav-${item.id}`}
                onClick={() => handleNavClick(item.modal)}
                className={`p-2 rounded-lg text-xs transition-all ${isActive ? 'text-blue-300 bg-blue-950/50' : 'text-slate-400 hover:text-blue-300'}`}
              >
                <Icon className="w-4 h-4" />
              </button>
            );
          })}
        </div>
      </header>
    </>
  );
};
