import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  ClipboardCheck,
  Database,
  Monitor,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { TEST_IDS } from '../domain/contracts';

interface DashboardShellProps {
  children?: ReactNode;
}

const DASHBOARD_NAV_ITEMS = [
  {
    to: '/dashboard/presencas',
    label: 'Presenças por Turma',
    code: '01',
    icon: ClipboardCheck,
    testId: TEST_IDS.nav.presencas,
  },
  {
    to: '/dashboard/alunos',
    label: 'Alunos',
    code: '02',
    icon: Users,
    testId: TEST_IDS.nav.alunos,
  },
  {
    to: '/dashboard/dados',
    label: 'Dados & Sync',
    code: '03',
    icon: Database,
    testId: TEST_IDS.nav.dados,
  },
] as const;

export function DashboardShell({ children }: DashboardShellProps) {
  const location = useLocation();
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const rawSubpath = location.pathname.startsWith('/dashboard')
    ? location.pathname.slice('/dashboard'.length)
    : '';
  const subpath =
    rawSubpath === '' || rawSubpath === '/' ? '/presencas' : rawSubpath;

  return (
    <div
      data-testid={TEST_IDS.dashboard.shell}
      className="flex min-h-dvh w-full max-w-full flex-col overflow-x-hidden bg-[#E4EDE0] text-[#141812] md:px-4 md:py-4 lg:px-6"
    >
      <div className="mx-auto flex min-h-dvh w-full max-w-7xl flex-1 flex-col border-[#1C211A] bg-[#FBFDF9] md:min-h-[calc(100dvh-2rem)] md:rounded-2xl md:border-[1.5px] md:shadow-[0_10px_32px_rgba(20,24,18,0.08)]">
        {/* Top Browser/System Chrome Strip */}
        <div className="border-b border-[#D2DBD0] bg-[#F3F6EF] px-3 py-2 sm:px-5 md:rounded-t-2xl">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-3">
              <div
                className="hidden items-center gap-1.5 sm:flex"
                aria-hidden="true"
              >
                <span className="h-2.5 w-2.5 rounded-full border border-[#8E988A] bg-[#D8E0D4]" />
                <span className="h-2.5 w-2.5 rounded-full border border-[#8E988A] bg-[#D8E0D4]" />
                <span className="h-2.5 w-2.5 rounded-full border border-[#8E988A] bg-[#D8E0D4]" />
              </div>

              <div className="nb-mono truncate rounded-md border border-[#C9D2C5] bg-white px-2.5 py-1 text-[11px] font-medium text-[#4A5246]">
                escola.coordenacao.local / dashboard{subpath}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <span className="nb-mono hidden text-[11px] font-semibold tracking-wider text-[#525B4E] uppercase lg:inline">
                COORDENAÇÃO · COMPUTADOR CENTRAL · TEMPO REAL &amp; LGPD
              </span>

              <div
                data-testid={TEST_IDS.nav.offlineIndicator}
                aria-live="polite"
                className={`nb-mono inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold tracking-wide uppercase ${
                  isOnline
                    ? 'border-[#141812] bg-[#BCE34A] text-[#141812]'
                    : 'border-[#92400E] bg-[#FEF3C7] text-[#78350F]'
                }`}
              >
                {isOnline ? (
                  <>
                    <Wifi className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Online</span>
                  </>
                ) : (
                  <>
                    <WifiOff
                      className="h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>Modo Offline</span>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Main Header + Coordenação 3-Tab Navigation */}
        <header className="sticky top-0 z-20 relative border-b border-[#1C211A] bg-[#FBFDF9]/95 backdrop-blur">
          <div className="flex flex-col gap-3 px-3 py-3 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="nb-mono inline-flex items-center gap-1 rounded border border-[#141812] bg-[#141812] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#BCE34A] uppercase">
                  <Monitor className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>PAINEL DA COORDENAÇÃO</span>
                </span>
                <h1 className="truncate text-base font-extrabold tracking-tight text-[#141812] sm:text-lg">
                  Coordenação Escolar · Presenças por Turma &amp; Alunos
                </h1>
              </div>
              <p className="nb-mono mt-0.5 truncate text-[11px] text-[#525B4E]">
                Presenças na Portaria por Turma · Cadastro &amp; Biometria 128D · Sync Tempo Real
              </p>
            </div>

            {/* Coordenação 3-Tab Pill-Tray / Bottom Bar Navigation */}
            <nav
              aria-label="Navegação do Painel da Coordenação"
              className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-3 border-t-[1.5px] border-[#1C211A] bg-[#E5EAE0]/98 p-1 backdrop-blur md:static md:flex md:items-center md:gap-1.5 md:rounded-xl md:border md:border-[#C2CBC0] md:bg-[#E4E9DF] md:p-1.5"
            >
              {DASHBOARD_NAV_ITEMS.map(({ to, label, code, icon: Icon, testId }) => (
                <NavLink
                  key={to}
                  to={to}
                  data-testid={testId}
                  className={({ isActive }) =>
                    `flex min-h-[50px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] font-bold transition-all duration-200 md:min-h-[44px] md:flex-row md:gap-2 md:px-3.5 md:py-2 md:text-xs ${
                      isActive
                        ? 'nb-tab-active-anim border-[1.5px] border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]'
                        : 'border border-transparent text-[#2B3328] hover:border-[#C2CBC0] hover:bg-white/70 hover:text-[#141812]'
                    }`
                  }
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="max-w-full truncate">{label}</span>
                  <span className="nb-mono hidden text-[10px] opacity-65 lg:inline">
                    {code}
                  </span>
                </NavLink>
              ))}
            </nav>
          </div>

          <div
            key={`dashboard-sweep-${subpath}`}
            aria-hidden="true"
            className="nb-route-sweep-bar pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-[#BCE34A] shadow-[0_0_8px_rgba(188,227,74,0.8)]"
          />
        </header>

        {/* Main Workspace Canvas with Page Transition on Route Change */}
        <main className="w-full flex-1 px-3 py-4 pb-24 sm:px-5 md:py-5 md:pb-6">
          <div key={subpath} className="nb-page-transition">
            {children ?? <Outlet />}
          </div>
        </main>
      </div>
    </div>
  );
}
