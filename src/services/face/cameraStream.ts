export type CameraFacingMode = 'user' | 'environment';

export type CameraErrorCode =
  | 'unsupported'
  | 'insecure_context'
  | 'permission_denied'
  | 'not_found'
  | 'not_readable'
  | 'overconstrained'
  | 'aborted'
  | 'unknown';

export interface CameraErrorInfo {
  code: CameraErrorCode;
  message: string;
  recoverable: boolean;
  originalName?: string;
}

export interface StartCameraOptions {
  facingMode?: CameraFacingMode;
  widthIdeal?: number;
  heightIdeal?: number;
  signal?: AbortSignal;
}

export type CameraStreamResult =
  | {
      ok: true;
      stream: MediaStream;
      facingMode: CameraFacingMode;
      usedFallbackConstraints: boolean;
    }
  | {
      ok: false;
      error: CameraErrorInfo;
    };

export function isCameraSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  );
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream || typeof stream.getTracks !== 'function') {
    return;
  }

  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore track stop failures during teardown
    }
  }
}

export function classifyCameraError(error: unknown): CameraErrorInfo {
  const originalName =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name: unknown }).name)
      : undefined;

  switch (originalName) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return {
        code: 'permission_denied',
        message:
          'Permissão da câmera negada. Autorize o acesso nas configurações do navegador ou use o envio de foto.',
        recoverable: true,
        originalName,
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        code: 'not_found',
        message:
          'Nenhuma câmera foi encontrada neste dispositivo. Use o envio de foto ou a busca manual.',
        recoverable: true,
        originalName,
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        code: 'not_readable',
        message:
          'A câmera está ocupada por outro aplicativo ou não pôde ser acessada no momento.',
        recoverable: true,
        originalName,
      };
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return {
        code: 'overconstrained',
        message:
          'A câmera não suporta a resolução ou o modo solicitado.',
        recoverable: true,
        originalName,
      };
    case 'SecurityError':
      return {
        code: 'insecure_context',
        message:
          'O acesso à câmera exige conexão segura (HTTPS ou localhost).',
        recoverable: false,
        originalName,
      };
    case 'AbortError':
      return {
        code: 'aborted',
        message: 'Inicialização da câmera cancelada.',
        recoverable: true,
        originalName,
      };
    default:
      return {
        code: 'unknown',
        message:
          'Não foi possível iniciar a câmera. Tente novamente ou use o envio de foto.',
        recoverable: true,
        ...(originalName ? { originalName } : {}),
      };
  }
}

function makeAbortedResult(): CameraStreamResult {
  return {
    ok: false,
    error: {
      code: 'aborted',
      message: 'Inicialização da câmera cancelada.',
      recoverable: true,
      originalName: 'AbortError',
    },
  };
}

export async function startCameraStream(
  optionsOrFacingMode?: CameraFacingMode | StartCameraOptions,
): Promise<CameraStreamResult> {
  const options: StartCameraOptions =
    typeof optionsOrFacingMode === 'string'
      ? { facingMode: optionsOrFacingMode }
      : (optionsOrFacingMode ?? {});

  const facingMode: CameraFacingMode = options.facingMode ?? 'user';
  const widthIdeal = options.widthIdeal ?? 640;
  const heightIdeal = options.heightIdeal ?? 480;
  const signal = options.signal;

  if (signal?.aborted) {
    return makeAbortedResult();
  }

  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return {
      ok: false,
      error: {
        code: 'insecure_context',
        message:
          'O acesso à câmera exige conexão segura (HTTPS ou localhost).',
        recoverable: false,
      },
    };
  }

  if (!isCameraSupported()) {
    return {
      ok: false,
      error: {
        code: 'unsupported',
        message:
          'Este navegador não oferece suporte à captura de câmera. Use o envio de foto.',
        recoverable: false,
      },
    };
  }

  const primaryConstraints: MediaStreamConstraints = {
    audio: false,
    video: {
      facingMode: { ideal: facingMode },
      width: { ideal: widthIdeal },
      height: { ideal: heightIdeal },
    },
  };

  try {
    const stream =
      await navigator.mediaDevices.getUserMedia(primaryConstraints);
    if (signal?.aborted) {
      stopMediaStream(stream);
      return makeAbortedResult();
    }
    return {
      ok: true,
      stream,
      facingMode,
      usedFallbackConstraints: false,
    };
  } catch (err) {
    if (signal?.aborted) {
      return makeAbortedResult();
    }

    const classified = classifyCameraError(err);
    if (classified.code !== 'overconstrained') {
      return { ok: false, error: classified };
    }

    try {
      const fallbackStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: true,
      });
      if (signal?.aborted) {
        stopMediaStream(fallbackStream);
        return makeAbortedResult();
      }
      return {
        ok: true,
        stream: fallbackStream,
        facingMode,
        usedFallbackConstraints: true,
      };
    } catch (fallbackErr) {
      if (signal?.aborted) {
        return makeAbortedResult();
      }
      return { ok: false, error: classifyCameraError(fallbackErr) };
    }
  }
}

export async function attachStreamToVideo(
  video: HTMLVideoElement,
  stream: MediaStream,
): Promise<void> {
  video.playsInline = true;
  video.muted = true;
  video.autoplay = true;
  video.srcObject = stream;

  if (typeof video.play === 'function') {
    try {
      await video.play();
    } catch (err) {
      const name =
        err && typeof err === 'object' && 'name' in err
          ? String((err as { name: unknown }).name)
          : '';
      if (name !== 'AbortError') {
        throw err;
      }
    }
  }
}
