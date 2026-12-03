import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

interface QrCodeSvgProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCodeSvg({
  value,
  size = 216,
  label = 'QR Code de conexão E2EE',
}: QrCodeSvgProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!value.trim()) {
      setDataUrl('');
      return;
    }

    QRCode.toDataURL(value, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: size,
      color: {
        dark: '#141812',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (!cancelled) {
          setDataUrl(url);
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('Não foi possível renderizar o QR Code.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (error) {
    return (
      <div className="flex h-48 w-48 items-center justify-center rounded-xl border border-[#991B1B] bg-[#FEE2E2] p-3 text-center text-xs font-bold text-[#450A0A]">
        {error}
      </div>
    );
  }

  if (!dataUrl) {
    return (
      <div
        aria-label="Gerando QR Code..."
        style={{ width: size, height: size }}
        className="flex items-center justify-center rounded-xl border border-[#D2DBD0] bg-[#F3F6EF] text-xs font-bold text-[#525B4E]"
      >
        Gerando QR...
      </div>
    );
  }

  return (
    <img
      src={dataUrl}
      width={size}
      height={size}
      alt={label}
      className="rounded-xl border-[1.5px] border-[#141812] bg-white p-1.5 shadow-[0_2px_0_#141812]"
    />
  );
}
