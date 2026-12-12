import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  LogOut,
  MailPlus,
  Menu,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { ConnectedAccount } from '../types/mail';
import { GoogleSignInButton } from './GoogleSignInButton';

export type NavSection = 'inbox' | 'summary' | 'whitelist' | 'blacklist' | 'logs';

interface TopBarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  accounts: ConnectedAccount[];
  activeAccount: ConnectedAccount | null;
  accountStatsById?: Record<
    string,
    { summarizedCount: number; filteredThreatSpamCount: number }
  >;
  isLoggingIn: boolean;
  onAddGoogleAccount: () => void;
  onOpenImapModal: () => void;
  onSwitchAccount: (accountId: string) => void;
  onDisconnectAccount: (accountId: string) => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string }> = [
  { id: 'inbox', label: 'Bandeja' },
  { id: 'summary', label: 'Resumen Diario' },
  { id: 'whitelist', label: 'Lista Blanca' },
  { id: 'blacklist', label: 'Lista Negra' },
  { id: 'logs', label: 'Registro' },
];

export const TopBar: React.FC<TopBarProps> = ({
  activeSection,
  onSelectSection,
  accounts,
  activeAccount,
  accountStatsById = {},
  isLoggingIn,
  onAddGoogleAccount,
  onOpenImapModal,
  onSwitchAccount,
  onDisconnectAccount,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [accountMenuOpen]);

  const handleNav = (id: NavSection) => {
    onSelectSection(id);
    setMobileMenuOpen(false);
  };

  return (
    <header className="border-b border-slate-200/80 bg-white/90 backdrop-blur-md sticky top-0 z-30">
      <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-2 sm:gap-4 md:gap-8">
        {/* Zone 1: Single-line brand wordmark */}
        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          <button
            type="button"
            className="md:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg focus-visible:outline-2 focus-visible:outline-blue-600 transition-colors"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label={mobileMenuOpen ? 'Cerrar menú' : 'Abrir menú'}
            aria-expanded={mobileMenuOpen}
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              handleNav('inbox');
            }}
            aria-label="SUM-MAIL"
            className="inline-flex items-center shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <span className="inline-block h-8 w-[104px] sm:h-9 sm:w-[128px] overflow-hidden">
              <img
                src="/assets/aistudio/SUM-MAIL_35c3d922.png"
                alt="SUM-MAIL"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover object-center scale-110"
              />
            </span>
          </a>
        </div>

        {/* Zone 2: Clean single-line navigation links */}
        <nav
          aria-label="Navegación principal"
          className="hidden md:flex items-center gap-6 text-sm font-medium"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={isActive ? 'page' : undefined}
                onClick={() => handleNav(item.id)}
                className={`py-2 border-b-2 transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600 ${
                  isActive
                    ? 'border-blue-600 text-slate-950 font-semibold'
                    : 'border-transparent text-slate-500 hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Multi-account fast switcher or Connect buttons */}
        <div className="flex items-center gap-2 shrink-0" ref={dropdownRef}>
          {activeAccount ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setAccountMenuOpen((prev) => !prev)}
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                aria-label="Cambiar cuenta de correo"
                className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-200/90 rounded-xl shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer max-w-[240px]"
              >
                <span className="text-[11px] font-semibold uppercase tracking-wide text-blue-700 shrink-0">
                  {activeAccount.provider === 'gmail'
                    ? 'Gmail'
                    : activeAccount.provider === 'microsoft'
                    ? 'Outlook'
                    : 'IMAP'}
                </span>
                <span className="truncate">{activeAccount.email}</span>
                <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
              </button>

              {accountMenuOpen && (
                <div
                  role="menu"
                  aria-label="Cuentas conectadas"
                  className="absolute right-0 mt-2 w-80 bg-white border border-slate-200/90 rounded-2xl shadow-xl shadow-slate-900/10 py-2 z-50"
                >
                  <div className="px-4 py-2 border-b border-slate-100">
                    <p className="text-xs font-semibold text-slate-500">
                      Cuentas conectadas ({accounts.length})
                    </p>
                  </div>

                  <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
                    {accounts.map((acc) => {
                      const isCurrent = acc.id === activeAccount.id;
                      const stats = accountStatsById[acc.id];
                      return (
                        <div
                          key={acc.id}
                          className={`flex items-center justify-between gap-2 px-4 py-2.5 transition-colors ${
                            isCurrent ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                          }`}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onSwitchAccount(acc.id);
                              setAccountMenuOpen(false);
                            }}
                            className="flex-1 min-w-0 text-left flex items-center gap-2.5 cursor-pointer"
                          >
                            <Check
                              className={`w-4 h-4 shrink-0 ${
                                isCurrent ? 'text-blue-600' : 'text-transparent'
                              }`}
                              aria-hidden="true"
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-900 truncate">
                                {acc.email}
                              </p>
                              <p className="text-[11px] text-slate-500 truncate tabular-nums mt-0.5">
                                {acc.label}
                                {stats
                                  ? ` · ${stats.summarizedCount} resumidos · ${stats.filteredThreatSpamCount} filtrados`
                                  : ''}
                              </p>
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onDisconnectAccount(acc.id);
                              if (accounts.length <= 1) setAccountMenuOpen(false);
                            }}
                            aria-label={`Desconectar ${acc.email}`}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div className="border-t border-slate-100 mt-1 pt-1.5 px-2 space-y-0.5">
                    <button
                      type="button"
                      role="menuitem"
                      disabled={isLoggingIn}
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onAddGoogleAccount();
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100/80 rounded-xl transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 text-blue-600" aria-hidden="true" />
                      <span>Agregar otra cuenta Google</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onOpenImapModal();
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100/80 rounded-xl transition-colors cursor-pointer"
                    >
                      <MailPlus className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                      <span>Conectar otro correo (IMAP)</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onDisconnectAccount(activeAccount.id);
                        setAccountMenuOpen(false);
                      }}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 rounded-xl transition-colors cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Desconectar cuenta actual</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onOpenImapModal}
                className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200/90 rounded-[10px] shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:bg-slate-50 hover:border-slate-300 transition-colors whitespace-nowrap cursor-pointer"
              >
                <MailPlus className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                <span>Otro correo</span>
              </button>
              <GoogleSignInButton
                onClick={onAddGoogleAccount}
                disabled={isLoggingIn}
                label={isLoggingIn ? 'Conectando...' : 'Conectar con Google'}
              />
            </div>
          )}
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <nav
          aria-label="Navegación móvil"
          className="md:hidden border-t border-slate-200 bg-white px-4 py-3 flex flex-col gap-1"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNav(item.id)}
                className={`text-left px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-slate-100 text-slate-900 font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
          {!activeAccount && (
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                onOpenImapModal();
              }}
              className="text-left px-3 py-2.5 rounded-lg text-sm font-medium text-blue-700 hover:bg-blue-50"
            >
              Conectar otro correo (IMAP)
            </button>
          )}
        </nav>
      )}
    </header>
  );
};
