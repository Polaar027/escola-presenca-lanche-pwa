import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
} from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Loader2,
  RefreshCw,
  SwitchCamera,
  Upload,
  WifiOff,
} from 'lucide-react';
import type {
  FaceExtractionResult,
  IFaceRecognitionEngine,
} from '../domain/contracts';
import { faceEngine } from '../services/face/faceEngine';
import {
  attachStreamToVideo,
  startCameraStream,
  stopMediaStream,
  type CameraErrorInfo,
  type CameraFacingMode,
} from '../services/face/cameraStream';
import { useOfflineStatus } from '../services/pwa/offlineStatus';

export type FaceExtractedOkResult = FaceExtractionResult & {
  status: 'ok';
  descriptor: number[];
};

export interface CameraScannerFeedback {
  tone: 'info' | 'warning' | 'error' | 'success';
  text: string;
}

export interface CameraScannerProps {
  engine?: IFaceRecognitionEngine;
  modelsBaseUrl?: string;
  initialFacingMode?: CameraFacingMode;
  autoScan?: boolean;
  scanIntervalMs?: number;
  scanCooldownMs?: number;
  paused?: boolean;
  allowManualCapture?: boolean;
  allowPhotoUpload?: boolean;
  onFaceExtracted: (
    result: FaceExtractedOkResult,
    source: 'camera' | 'upload',
  ) => void | Promise<void>;
  onExtractionStatus?: (
    result: FaceExtractionResult,
    source: 'camera' | 'upload',
  ) => void;
  externalFeedback?: CameraScannerFeedback | null;
  captureButtonTestId?: string;
  uploadInputTestId?: string;
  captureButtonLabel?: string;
  className?: string;
}

type ScannerStatus =
  | 'loading_models'
  | 'starting_camera'
  | 'ready'
  | 'camera_error';

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    let objectUrl: string | null = null;

    const cleanup = () => {
      if (
        objectUrl &&
        typeof URL !== 'undefined' &&
        typeof URL.revokeObjectURL === 'function'
      ) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };

    img.onload = () => {
      cleanup();
      resolve(img);
    };

    img.onerror = () => {
      cleanup();
      reject(new Error('Não foi possível ler a imagem selecionada.'));
    };

    if (
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      try {
        objectUrl = URL.createObjectURL(file);
        img.src = objectUrl;
        return;
      } catch {
        cleanup();
      }
    }

    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          img.src = reader.result;
        } else {
          reject(new Error('Formato de imagem inválido.'));
        }
      };
      reader.onerror = () => {
        reject(new Error('Falha ao carregar o arquivo de imagem.'));
      };
      reader.readAsDataURL(file);
      return;
    }

    reject(new Error('Leitura de imagem indisponível neste navegador.'));
  });
}

function getFeedbackToneClasses(tone: CameraScannerFeedback['tone']): string {
  switch (tone) {
    case 'success':
      return 'border-[#141812] bg-[#EFF7D4] text-[#141812]';
    case 'warning':
      return 'border-[#92400E] bg-[#FEF3C7] text-[#451A03]';
    case 'error':
      return 'border-[#991B1B] bg-[#FEE2E2] text-[#450A0A]';
    case 'info':
    default:
      return 'border-[#C9D2C5] bg-[#F3F6EF] text-[#141812]';
  }
}

export function CameraScanner({
  engine = faceEngine,
  modelsBaseUrl = '/models',
  initialFacingMode = 'user',
  autoScan = false,
  scanIntervalMs = 700,
  scanCooldownMs = 3000,
  paused = false,
  allowManualCapture = true,
  allowPhotoUpload = true,
  onFaceExtracted,
  onExtractionStatus,
  externalFeedback = null,
  captureButtonTestId = 'camera-capture-btn',
  uploadInputTestId = 'camera-upload-input',
  captureButtonLabel = 'Capturar rosto',
  className = '',
}: CameraScannerProps) {
  const uploadInputId = useId();
  const offlineStatus = useOfflineStatus();

  const [modelsReady, setModelsReady] = useState<boolean>(() =>
    engine.isReady(),
  );
  const [modelError, setModelError] = useState<string | null>(null);
  const [cameraState, setCameraState] = useState<
    'starting' | 'ready' | 'error'
  >('starting');
  const [cameraError, setCameraError] = useState<CameraErrorInfo | null>(null);
  const [facingMode, setFacingMode] =
    useState<CameraFacingMode>(initialFacingMode);
  const [retryNonce, setRetryNonce] = useState(0);
  const [isExtracting, setIsExtracting] = useState(false);
  const [internalFeedback, setInternalFeedback] =
    useState<CameraScannerFeedback | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isMountedRef = useRef(true);
  const extractingRef = useRef(false);
  const cooldownUntilRef = useRef(0);

  const onFaceExtractedRef = useRef(onFaceExtracted);
  onFaceExtractedRef.current = onFaceExtracted;
  const onExtractionStatusRef = useRef(onExtractionStatus);
  onExtractionStatusRef.current = onExtractionStatus;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (engine.isReady()) {
      setModelsReady(true);
      setModelError(null);
      return;
    }

    let cancelled = false;
    setModelsReady(false);
    setModelError(null);

    engine
      .loadModels(modelsBaseUrl)
      .then(() => {
        if (!cancelled && isMountedRef.current) {
          setModelsReady(true);
          setModelError(null);
        }
      })
      .catch((err) => {
        if (!cancelled && isMountedRef.current) {
          setModelsReady(false);
          setModelError(
            err instanceof Error
              ? err.message
              : 'Falha ao carregar os modelos locais de reconhecimento facial.',
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [engine, modelsBaseUrl, retryNonce]);

  useEffect(() => {
    const abortController = new AbortController();

    const releaseCurrentStream = () => {
      stopMediaStream(streamRef.current);
      streamRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };

    const handlePageHide = () => {
      abortController.abort();
      releaseCurrentStream();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide);
    }

    setCameraState('starting');
    setCameraError(null);

    void (async () => {
      const result = await startCameraStream({
        facingMode,
        signal: abortController.signal,
      });

      if (abortController.signal.aborted) {
        if (result.ok) {
          stopMediaStream(result.stream);
        }
        return;
      }

      if (!result.ok) {
        if (result.error.code === 'aborted') {
          return;
        }
        if (isMountedRef.current) {
          setCameraState('error');
          setCameraError(result.error);
        }
        return;
      }

      streamRef.current = result.stream;

      if (videoRef.current) {
        try {
          await attachStreamToVideo(videoRef.current, result.stream);
        } catch {
          // Keep stream reference for cleanup even if autoplay was interrupted
        }
      }

      if (abortController.signal.aborted) {
        releaseCurrentStream();
        return;
      }

      if (isMountedRef.current) {
        setCameraState('ready');
        setCameraError(null);
      }
    })();

    return () => {
      abortController.abort();
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide);
      }
      releaseCurrentStream();
    };
  }, [facingMode, retryNonce]);

  const handleExtractionResult = useCallback(
    async (
      result: FaceExtractionResult,
      source: 'camera' | 'upload',
      fromAutoScan: boolean,
    ) => {
      onExtractionStatusRef.current?.(result, source);

      if (result.status === 'ok' && Array.isArray(result.descriptor)) {
        if (fromAutoScan) {
          cooldownUntilRef.current = Date.now() + scanCooldownMs;
        }
        if (isMountedRef.current) {
          setInternalFeedback({
            tone: 'success',
            text:
              source === 'upload'
                ? 'Rosto extraído da foto enviada.'
                : 'Rosto capturado com sucesso.',
          });
        }
        await onFaceExtractedRef.current(
          result as FaceExtractedOkResult,
          source,
        );
        return;
      }

      if (!isMountedRef.current) {
        return;
      }

      if (result.status === 'no_face') {
        setInternalFeedback({
          tone: fromAutoScan ? 'info' : 'warning',
          text:
            result.message ??
            (source === 'upload'
              ? 'Nenhum rosto encontrado na foto enviada.'
              : 'Posicione o rosto dentro do quadro.'),
        });
      } else if (result.status === 'multiple_faces') {
        setInternalFeedback({
          tone: 'warning',
          text:
            result.message ??
            'Mais de um rosto detectado. Apenas uma pessoa por vez.',
        });
      } else if (result.status === 'not_ready') {
        setInternalFeedback({
          tone: 'info',
          text: result.message ?? 'Modelos faciais ainda carregando...',
        });
      } else {
        setInternalFeedback({
          tone: 'error',
          text: result.message ?? 'Erro ao processar reconhecimento facial.',
        });
      }
    },
    [scanCooldownMs],
  );

  const runCameraCapture = useCallback(
    async (fromAutoScan: boolean) => {
      if (extractingRef.current || !engine.isReady()) {
        return;
      }

      const video = videoRef.current;
      if (!video) {
        return;
      }

      if (
        fromAutoScan &&
        (video.readyState < 2 ||
          video.videoWidth === 0 ||
          video.videoHeight === 0)
      ) {
        return;
      }

      extractingRef.current = true;
      if (isMountedRef.current) {
        setIsExtracting(true);
      }

      try {
        const result = await engine.detectAndExtract(video);
        await handleExtractionResult(result, 'camera', fromAutoScan);
      } finally {
        extractingRef.current = false;
        if (isMountedRef.current) {
          setIsExtracting(false);
        }
      }
    },
    [engine, handleExtractionResult],
  );

  const status: ScannerStatus =
    cameraState === 'error' || modelError
      ? 'camera_error'
      : !modelsReady
        ? 'loading_models'
        : cameraState === 'starting'
          ? 'starting_camera'
          : 'ready';

  useEffect(() => {
    if (!autoScan || paused || status !== 'ready') {
      return;
    }

    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) {
        return;
      }
      if (extractingRef.current) {
        return;
      }
      if (Date.now() < cooldownUntilRef.current) {
        return;
      }
      void runCameraCapture(true);
    }, scanIntervalMs);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [autoScan, paused, status, scanIntervalMs, runCameraCapture]);

  const handleToggleFacingMode = () => {
    setFacingMode((prev) => (prev === 'user' ? 'environment' : 'user'));
  };

  const handleRetry = () => {
    setInternalFeedback(null);
    setRetryNonce((prev) => prev + 1);
  };

  const handleManualCapture = () => {
    void runCameraCapture(false);
  };

  const handlePhotoUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) {
      return;
    }

    extractingRef.current = true;
    if (isMountedRef.current) {
      setIsExtracting(true);
      setInternalFeedback({
        tone: 'info',
        text: 'Analisando foto enviada...',
      });
    }

    try {
      if (!engine.isReady()) {
        await engine.loadModels(modelsBaseUrl);
        if (isMountedRef.current) {
          setModelsReady(true);
          setModelError(null);
        }
      }

      const img = await loadImageFromFile(file);
      const result = await engine.detectAndExtract(img);
      await handleExtractionResult(result, 'upload', false);
    } catch (err) {
      if (isMountedRef.current) {
        setInternalFeedback({
          tone: 'error',
          text:
            err instanceof Error
              ? err.message
              : 'Não foi possível processar a foto enviada.',
        });
      }
    } finally {
      extractingRef.current = false;
      if (isMountedRef.current) {
        setIsExtracting(false);
      }
    }
  };

  const statusLabel = (() => {
    if (modelError) return 'Falha na IA local';
    if (cameraState === 'error') return 'Câmera indisponível';
    if (!modelsReady) return 'Carregando IA local...';
    if (cameraState === 'starting') return 'Iniciando câmera...';
    if (paused) return 'Leitura pausada';
    if (isExtracting) return 'Analisando rosto...';
    return autoScan ? 'Escaneando automaticamente' : 'Câmera pronta';
  })();

  const displayedFeedback = externalFeedback ?? internalFeedback;
  const activeErrorMessage =
    cameraError?.message ??
    modelError ??
    'Não foi possível acessar a câmera.';

  return (
    <section
      aria-label="Scanner facial"
      className={`w-full max-w-full rounded-xl border-2 border-[#BCE34A] bg-[#F5FAEC] p-1.5 shadow-[0_2px_0_rgba(20,24,18,0.08)] ${className}`.trim()}
    >
      <div className="rounded-lg border-[1.5px] border-[#1C211A] bg-white p-3 sm:p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            SCANNER BIOMÉTRICO · RECONHECIMENTO FACIAL 128D
          </span>
          <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
            01
          </span>
        </div>

        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div
            data-testid="camera-status-badge"
            aria-live="polite"
            className="nb-mono inline-flex min-h-[30px] items-center gap-1.5 rounded-full border border-[#1C211A] bg-[#F3F6EF] px-3 py-1 text-[11px] font-bold text-[#141812]"
          >
            {status === 'loading_models' || status === 'starting_camera' ? (
              <Loader2
                className="h-3.5 w-3.5 animate-spin text-[#141812]"
                aria-hidden="true"
              />
            ) : status === 'camera_error' ? (
              <AlertTriangle
                className="h-3.5 w-3.5 text-[#92400E]"
                aria-hidden="true"
              />
            ) : (
              <CheckCircle2
                className="h-3.5 w-3.5 text-[#141812]"
                aria-hidden="true"
              />
            )}
            <span>{statusLabel}</span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`nb-mono inline-flex min-h-[30px] items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-bold ${
                modelsReady
                  ? 'border-[#141812] bg-[#BCE34A] text-[#141812]'
                  : 'border-[#C9D2C5] bg-[#F3F6EF] text-[#525B4E]'
              }`}
            >
              <span>
                {modelsReady ? 'IA local pronta (offline)' : 'Carregando IA...'}
              </span>
            </span>

            {!offlineStatus.isOnline && (
              <span className="nb-mono inline-flex min-h-[30px] items-center gap-1 rounded-full border border-[#92400E] bg-[#FEF3C7] px-2.5 py-1 text-[11px] font-bold text-[#78350F]">
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Modo Offline</span>
              </span>
            )}
          </div>
        </div>

        <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg border-[1.5px] border-[#1C211A] bg-[#141812] sm:aspect-video">
          <video
            ref={videoRef}
            data-testid="camera-video"
            playsInline
            muted
            autoPlay
            className={`h-full w-full object-cover ${
              facingMode === 'user' ? '-scale-x-100' : ''
            }`}
          />

          {(status === 'loading_models' || status === 'starting_camera') && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#141812]/80 p-4 text-center text-white">
              <Loader2
                className="h-7 w-7 animate-spin text-[#BCE34A]"
                aria-hidden="true"
              />
              <p className="nb-mono text-xs font-bold tracking-wide uppercase">
                {statusLabel}
              </p>
            </div>
          )}

          {status === 'camera_error' && (
            <div
              data-testid="camera-error-banner"
              role="alert"
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#141812]/95 p-4 text-center text-white"
            >
              <AlertTriangle
                className="h-8 w-8 text-[#BCE34A]"
                aria-hidden="true"
              />
              <p className="max-w-md text-sm font-medium leading-relaxed text-[#F3F6EF]">
                {activeErrorMessage}
              </p>
              <button
                type="button"
                data-testid="camera-retry-btn"
                onClick={handleRetry}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[#141812] bg-[#BCE34A] px-4 py-2 text-sm font-extrabold text-[#141812] transition-colors hover:bg-[#AEE026] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BCE34A]"
              >
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Tentar novamente</span>
              </button>
            </div>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="camera-switch-btn"
            aria-label="Alternar câmera frontal ou traseira"
            onClick={handleToggleFacingMode}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3.5 py-2 text-xs font-bold text-[#141812] transition-colors hover:bg-[#E4E9DF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141812]"
          >
            <SwitchCamera className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {facingMode === 'user' ? 'Câmera frontal' : 'Câmera traseira'}
            </span>
          </button>

          {allowManualCapture && (
            <button
              type="button"
              data-testid={captureButtonTestId}
              disabled={status !== 'ready' || isExtracting}
              onClick={handleManualCapture}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-4 py-2 text-xs font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#717A6C] disabled:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#141812]"
            >
              <Camera className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{captureButtonLabel}</span>
            </button>
          )}

          {allowPhotoUpload && (
            <label
              htmlFor={uploadInputId}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3.5 py-2 text-xs font-bold text-[#141812] transition-colors hover:bg-[#F3F6EF] focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#141812]"
            >
              <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Enviar foto</span>
              <input
                id={uploadInputId}
                type="file"
                accept="image/*"
                data-testid={uploadInputTestId}
                onChange={(e) => {
                  void handlePhotoUpload(e);
                }}
                className="sr-only"
              />
            </label>
          )}
        </div>

        {displayedFeedback && (
          <div
            aria-live="polite"
            className={`mt-3 rounded-lg border-[1.5px] px-3 py-2 text-xs font-bold ${getFeedbackToneClasses(displayedFeedback.tone)}`}
          >
            {displayedFeedback.text}
          </div>
        )}
      </div>
    </section>
  );
}
