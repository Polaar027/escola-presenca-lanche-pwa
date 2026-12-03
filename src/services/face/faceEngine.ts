import type {
  FaceBoundingBox,
  FaceExtractionResult,
  FaceInputSource,
  IFaceRecognitionEngine,
} from '../../domain/contracts';

const EXPECTED_DESCRIPTOR_LENGTH = 128;
const DEFAULT_MODELS_BASE_URL = '/models';
const DEFAULT_INPUT_SIZE = 320;
const DEFAULT_SCORE_THRESHOLD = 0.5;
const MAX_THUMBNAIL_SIZE = 160;

export interface TfBackendControls {
  setBackend?: (backendName: string) => Promise<boolean> | boolean;
  getBackend?: () => string | undefined;
  ready?: () => Promise<void>;
  removeBackend?: (backendName: string) => void;
}

export interface FaceDetectionItem {
  detection: { box: FaceBoundingBox };
  descriptor: Float32Array | number[];
}

export interface FaceApiModule {
  tf?: TfBackendControls;
  nets: {
    tinyFaceDetector: {
      loadFromUri(uri: string): Promise<void>;
      isLoaded?: boolean;
    };
    faceLandmark68TinyNet: {
      loadFromUri(uri: string): Promise<void>;
      isLoaded?: boolean;
    };
    faceRecognitionNet: {
      loadFromUri(uri: string): Promise<void>;
      isLoaded?: boolean;
    };
  };
  TinyFaceDetectorOptions: new (opts?: {
    inputSize?: number;
    scoreThreshold?: number;
  }) => unknown;
  detectAllFaces: (
    input: FaceInputSource,
    options?: unknown,
  ) => {
    withFaceLandmarks: (useTinyModel?: boolean) => {
      withFaceDescriptors: () => Promise<FaceDetectionItem[]>;
    };
  };
}

export interface FaceEngineOptions {
  loadApi?: () => Promise<FaceApiModule>;
  inputSize?: number;
  scoreThreshold?: number;
}

function normalizeModelsBaseUrl(uri?: string): string {
  const trimmed = (uri ?? DEFAULT_MODELS_BASE_URL).trim();
  if (!trimmed) {
    return DEFAULT_MODELS_BASE_URL;
  }
  const stripped = trimmed.replace(/\/+$/, '');
  return stripped || '/';
}

async function initTfBackend(tf?: TfBackendControls): Promise<void> {
  if (!tf) {
    return;
  }

  try {
    tf.removeBackend?.('wasm');
  } catch {
    // Ignore if wasm backend is not registered
  }

  if (typeof tf.setBackend === 'function') {
    let webglReady = false;
    try {
      const ok = await tf.setBackend('webgl');
      if (ok !== false) {
        await tf.ready?.();
        if (tf.getBackend?.() !== 'wasm') {
          webglReady = true;
        }
      }
    } catch {
      webglReady = false;
    }

    if (!webglReady) {
      const cpuOk = await tf.setBackend('cpu');
      if (cpuOk === false) {
        throw new Error(
          'Não foi possível inicializar o backend local de reconhecimento facial (CPU).',
        );
      }
      await tf.ready?.();
    }
  } else {
    await tf.ready?.();
  }

  if (tf.getBackend?.() === 'wasm') {
    throw new Error(
      'Backend WASM não permitido para operação offline sem rede.',
    );
  }
}

function getSourceDimensions(input: FaceInputSource): {
  width: number;
  height: number;
  notReadyMedia: boolean;
} {
  if ('videoWidth' in input) {
    return {
      width: input.videoWidth,
      height: input.videoHeight,
      notReadyMedia: input.readyState < 2,
    };
  }

  if ('naturalWidth' in input) {
    return {
      width: input.naturalWidth,
      height: input.naturalHeight,
      notReadyMedia: false,
    };
  }

  return {
    width: input.width,
    height: input.height,
    notReadyMedia: false,
  };
}

export class FaceEngine implements IFaceRecognitionEngine {
  private readonly options: FaceEngineOptions;
  private readonly inputSize: number;
  private readonly scoreThreshold: number;
  private api: FaceApiModule | null = null;
  private ready = false;
  private loadedUrl: string | null = null;
  private loadingPromise: Promise<void> | null = null;
  private loadingUrl: string | null = null;

  constructor(options: FaceEngineOptions = {}) {
    this.options = options;
    this.inputSize = options.inputSize ?? DEFAULT_INPUT_SIZE;
    this.scoreThreshold = options.scoreThreshold ?? DEFAULT_SCORE_THRESHOLD;
  }

  isReady(): boolean {
    return this.ready && this.api !== null;
  }

  getActiveBackend(): string | undefined {
    return this.api?.tf?.getBackend?.();
  }

  async loadModels(modelsBaseUrl = DEFAULT_MODELS_BASE_URL): Promise<void> {
    const baseUrl = normalizeModelsBaseUrl(modelsBaseUrl);

    if (this.ready && this.loadedUrl === baseUrl) {
      return;
    }

    if (this.loadingPromise) {
      if (this.loadingUrl === baseUrl) {
        return this.loadingPromise;
      }
      try {
        await this.loadingPromise;
      } catch {
        // Previous load failed; proceed with new URL load
      }
    }

    const runLoad = async () => {
      try {
        const api = this.options.loadApi
          ? await this.options.loadApi()
          : ((await import('@vladmandic/face-api')) as unknown as FaceApiModule);

        await initTfBackend(api.tf);

        await Promise.all([
          api.nets.tinyFaceDetector.loadFromUri(baseUrl),
          api.nets.faceLandmark68TinyNet.loadFromUri(baseUrl),
          api.nets.faceRecognitionNet.loadFromUri(baseUrl),
        ]);

        this.api = api;
        this.ready = true;
        this.loadedUrl = baseUrl;
      } catch (err) {
        this.api = null;
        this.ready = false;
        this.loadedUrl = null;
        throw err;
      } finally {
        this.loadingPromise = null;
        this.loadingUrl = null;
      }
    };

    this.loadingUrl = baseUrl;
    this.loadingPromise = runLoad();
    return this.loadingPromise;
  }

  async detectAndExtract(
    input: FaceInputSource,
  ): Promise<FaceExtractionResult> {
    if (!this.isReady() || !this.api) {
      return {
        status: 'not_ready',
        message: 'Modelos faciais ainda não foram carregados.',
      };
    }

    if (!input) {
      return {
        status: 'error',
        message: 'Fonte de imagem inválida.',
      };
    }

    const { width, height, notReadyMedia } = getSourceDimensions(input);
    if (notReadyMedia || width <= 0 || height <= 0) {
      return {
        status: 'no_face',
        message: 'Aguardando quadro válido da câmera.',
      };
    }

    try {
      const detectorOptions = new this.api.TinyFaceDetectorOptions({
        inputSize: this.inputSize,
        scoreThreshold: this.scoreThreshold,
      });

      const detections = await this.api
        .detectAllFaces(input, detectorOptions)
        .withFaceLandmarks(true)
        .withFaceDescriptors();

      if (!Array.isArray(detections) || detections.length === 0) {
        return {
          status: 'no_face',
          message: 'Nenhum rosto detectado.',
        };
      }

      if (detections.length > 1) {
        return {
          status: 'multiple_faces',
          message:
            'Mais de um rosto detectado. Posicione apenas uma pessoa.',
        };
      }

      const det = detections[0];
      const descriptor = Array.from(det.descriptor ?? []);
      if (
        descriptor.length !== EXPECTED_DESCRIPTOR_LENGTH ||
        !descriptor.every((v) => Number.isFinite(v))
      ) {
        return {
          status: 'error',
          message: 'Vetor facial inválido.',
        };
      }

      const rawBox = det.detection?.box;
      const box: FaceBoundingBox = {
        x: Number(rawBox?.x ?? 0),
        y: Number(rawBox?.y ?? 0),
        width: Number(rawBox?.width ?? 0),
        height: Number(rawBox?.height ?? 0),
      };

      const thumbnailDataUrl = this.captureThumbnail(input, box, width, height);

      return {
        status: 'ok',
        descriptor,
        box,
        ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
      };
    } catch (err) {
      return {
        status: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Falha na extração facial.',
      };
    }
  }

  private captureThumbnail(
    input: FaceInputSource,
    box: FaceBoundingBox,
    sourceWidth: number,
    sourceHeight: number,
  ): string | undefined {
    if (
      typeof document === 'undefined' ||
      typeof document.createElement !== 'function'
    ) {
      return undefined;
    }

    try {
      const padX = box.width * 0.2;
      const padY = box.height * 0.2;

      const hasValidBox =
        Number.isFinite(box.x) &&
        Number.isFinite(box.y) &&
        Number.isFinite(box.width) &&
        Number.isFinite(box.height) &&
        box.width > 0 &&
        box.height > 0;

      const sx = hasValidBox ? Math.max(0, Math.floor(box.x - padX)) : 0;
      const sy = hasValidBox ? Math.max(0, Math.floor(box.y - padY)) : 0;
      const ex = hasValidBox
        ? Math.min(sourceWidth, Math.ceil(box.x + box.width + padX))
        : sourceWidth;
      const ey = hasValidBox
        ? Math.min(sourceHeight, Math.ceil(box.y + box.height + padY))
        : sourceHeight;

      const sw = Math.max(1, ex - sx);
      const sh = Math.max(1, ey - sy);
      const scale = Math.min(1, MAX_THUMBNAIL_SIZE / Math.max(sw, sh));
      const dw = Math.max(1, Math.round(sw * scale));
      const dh = Math.max(1, Math.round(sh * scale));

      const canvas = document.createElement('canvas');
      canvas.width = dw;
      canvas.height = dh;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return undefined;
      }

      ctx.drawImage(input, sx, sy, sw, sh, 0, 0, dw, dh);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.75);
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        return dataUrl;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }
}

export function createFaceEngine(
  options?: FaceEngineOptions,
): IFaceRecognitionEngine {
  return new FaceEngine(options);
}

export const faceEngine: IFaceRecognitionEngine = createFaceEngine();
