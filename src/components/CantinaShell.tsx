import { useEffect, useState, type ReactNode } from 'react';
import { Outlet } from 'react-router-dom';
import { Utensils, Wifi, WifiOff } from 'lucide-react';
import { TEST_IDS } from '../domain/contracts';

interface CantinaShellProps {
  children?: ReactNode;
}

export function CantinaShell({ children }: CantinaShellProps) {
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

  return (
    <div
      data-testid={TEST_IDS.cantina.shell}
      className="flex min-h-dvh w-full max-w-full flex-col overflow-x-hidden bg-[#E4EDE0] text-[#141812] md:px-4 md:py-4 lg:px-6"
    >
      <div className="mx-auto flex min-h-dvh w-full max-w-6xl flex-1 flex-col border-[#1C211A] bg-[#FBFDF9] md:min-h-[calc(100dvh-2rem)] md:rounded-2xl md:border-[1.5px] md:shadow-[0_10px_32px_rgba(20,24,18,0.08)]">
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
                escola.cantina.local / cantina
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <span className="nb-mono hidden text-[11px] font-semibold tracking-wider text-[#525B4E] uppercase lg:inline">
                ACESSO EXCLUSIVO DA CANTINA · PREPARO &amp; CONTROLE DE LANCHES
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

        {/* Dedicated Cantina Header (Zero links to Coordenação, Alunos, Dados, Portaria or Refeitório) */}
        <header className="sticky top-0 z-20 relative border-b border-[#1C211A] bg-[#FBFDF9]/95 backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 sm:px-5">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="nb-mono inline-flex items-center gap-1 rounded border border-[#141812] bg-[#BCE34A] px-2 py-0.5 text-[10px] font-extrabold tracking-wider text-[#141812] uppercase">
                  <Utensils className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>PAINEL DA CANTINA</span>
                </span>
                <h1 className="truncate text-base font-extrabold tracking-tight text-[#141812] sm:text-lg">
                  Cantina Escolar · Números &amp; Lista do Lanche
                </h1>
              </div>
              <p className="nb-mono mt-0.5 truncate text-[11px] text-[#525B4E]">
                Visão dedicada exclusivamente aos números do dia e aos alunos que vão lanchar
              </p>
            </div>

            <div className="nb-mono inline-flex items-center gap-2 rounded-xl border border-[#1C211A] bg-[#EFF7D4] px-3 py-1.5 text-[11px] font-extrabold text-[#141812]">
              <span className="h-2 w-2 rounded-full bg-[#141812]" />
              <span>VISÃO ISOLADA · CANTINA</span>
            </div>
          </div>

          <div
            aria-hidden="true"
            className="nb-route-sweep-bar pointer-events-none absolute inset-x-0 bottom-0 h-[3px] bg-[#BCE34A] shadow-[0_0_8px_rgba(188,227,74,0.8)]"
          />
        </header>

        {/* Main Cantina Workspace */}
        <main className="w-full flex-1 px-3 py-4 sm:px-5 md:py-5">
          <div className="nb-page-transition">{children ?? <Outlet />}</div>
        </main>
      </div>
    </div>
  );
}
