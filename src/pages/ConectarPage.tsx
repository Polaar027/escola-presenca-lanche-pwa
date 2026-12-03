import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { pairDeviceFromQrFragment } from '../services/sync/e2eeSyncClient';

/**
 * Landing page for QR Code instant pairing:
 * https://escola-presenca-lanche-pwa.netlify.app/conectar#k=<secretKey>&r=<role>&s=<school>
 *
 * The secret key travels exclusively in the URL #fragment (never sent to HTTP servers).
 */
export function ConectarPage() {
  const location = useLocation();
  const navigate = useNavigate();

  const [status, setStatus] = useState<'connecting' | 'success' | 'error'>(
    'connecting',
  );
  const [message, setMessage] = useState<string>(
    'Configurando criptografia ponta-a-ponta (AES-256-GCM) e sincronizando base escolar...',
  );

  useEffect(() => {
    let cancelled = false;

    const runPairing = async () => {
      const hash = location.hash || (typeof window !== 'undefined' ? window.location.hash : '');
      if (!hash) {
        if (!cancelled) {
          setStatus('error');
          setMessage(
            'QR Code sem chave de conexão. Escaneie o QR Code gerado na Dashboard da Coordenação ou digite o código de 6 dígitos em Configurações.',
          );
        }
        return;
      }

      try {
        const config = await pairDeviceFromQrFragment(hash);

        // Immediately strip the secret #fragment from browser history
        if (typeof window !== 'undefined' && window.history?.replaceState) {
          window.history.replaceState(null, '', '/conectar');
        }

        if (!cancelled) {
          setStatus('success');
          const destRoute =
            config.role === 'cantina'
              ? '/cantina'
              : config.role === 'refeitorio'
                ? '/refeitorio'
                : config.role === 'coordenacao'
                  ? '/dashboard/presencas'
                  : '/portaria';
          setMessage(
            `Aparelho conectado com sucesso à ${config.schoolLabel} (E2EE ativo). Abrindo ${destRoute}...`,
          );

          window.setTimeout(() => {
            if (!cancelled) {
              navigate(destRoute, { replace: true });
            }
          }, 1200);
        }
      } catch (err) {
        if (!cancelled) {
          setStatus('error');
          setMessage(
            err instanceof Error
              ? err.message
              : 'Falha ao conectar via QR Code.',
          );
        }
      }
    };

    void runPairing();
    return () => {
      cancelled = true;
    };
  }, [location.hash, navigate]);

  return (
    <div className="flex min-h-dvh w-full items-center justify-center bg-[#E4EDE0] p-4 text-[#141812]">
      <div className="w-full max-w-md rounded-2xl border-[1.5px] border-[#1C211A] bg-[#FBFDF9] p-6 shadow-[0_8px_24px_rgba(20,24,18,0.12)]">
        <div className="flex items-center gap-2">
          <span className="nb-mono inline-flex items-center gap-1 rounded border border-[#141812] bg-[#BCE34A] px-2 py-0.5 text-[10px] font-extrabold uppercase">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>CONEXÃO RÁPIDA E2EE</span>
          </span>
        </div>

        <h1 className="mt-3 text-xl font-extrabold tracking-tight text-[#141812]">
          Pareamento Automático do Aparelho
        </h1>

        <div
          role={status === 'error' ? 'alert' : 'status'}
          className={`mt-4 flex items-start gap-3 rounded-xl border-[1.5px] p-4 text-sm font-bold ${
            status === 'success'
              ? 'border-[#141812] bg-[#EFF7D4] text-[#141812]'
              : status === 'error'
                ? 'border-[#991B1B] bg-[#FEE2E2] text-[#450A0A]'
                : 'border-[#1C211A] bg-white text-[#141812]'
          }`}
        >
          {status === 'connecting' && (
            <Loader2
              className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-[#141812]"
              aria-hidden="true"
            />
          )}
          {status === 'success' && (
            <CheckCircle2
              className="mt-0.5 h-5 w-5 shrink-0 text-[#141812]"
              aria-hidden="true"
            />
          )}
          {status === 'error' && (
            <AlertCircle
              className="mt-0.5 h-5 w-5 shrink-0 text-[#991B1B]"
              aria-hidden="true"
            />
          )}
          <p className="leading-relaxed">{message}</p>
        </div>

        {status === 'error' && (
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={() => navigate('/configuracoes', { replace: true })}
              className="min-h-[44px] flex-1 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-2 text-xs font-extrabold text-[#141812] shadow-[0_1px_0_#141812]"
            >
              Ir para Configurações (Código de 6 Dígitos)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default ConectarPage;
