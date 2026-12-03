import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FaceInputSource } from '../domain/contracts';
import {
  FaceEngine,
  createFaceEngine,
  type FaceApiModule,
  type FaceDetectionItem,
  type TfBackendControls,
} from '../services/face/faceEngine';

function createFakeCanvas(width = 320, height = 240): HTMLCanvasElement {
  return { width, height } as unknown as HTMLCanvasElement;
}

function createFakeVideo(
  videoWidth = 640,
  videoHeight = 480,
  readyState = 4,
): HTMLVideoElement {
  return { videoWidth, videoHeight, readyState } as unknown as HTMLVideoElement;
}

function makeFloatDescriptor(fill = 0.25): Float32Array {
  return new Float32Array(128).fill(fill);
}

function createMockFaceApi(overrides?: {
  tf?: TfBackendControls;
  detections?: FaceDetectionItem[];
  detectError?: Error;
  loadError?: Error;
}) {
  const loadTiny = vi.fn(async () => {
    if (overrides?.loadError) throw overrides.loadError;
  });
  const loadLandmark = vi.fn(async () => {});
  const loadRecognition = vi.fn(async () => {});

  const withFaceDescriptors = vi.fn(async () => {
    if (overrides?.detectError) throw overrides.detectError;
    return overrides?.detections ?? [];
  });
  const withFaceLandmarks = vi.fn((_useTiny?: boolean) => ({
    withFaceDescriptors,
  }));
  const detectAllFaces = vi.fn((_input: FaceInputSource, _opts?: unknown) => ({
    withFaceLandmarks,
  }));

  const TinyFaceDetectorOptions = vi.fn(function (
    this: Record<string, unknown>,
    opts?: { inputSize?: number; scoreThreshold?: number },
  ) {
    this.inputSize = opts?.inputSize;
    this.scoreThreshold = opts?.scoreThreshold;
  }) as unknown as FaceApiModule['TinyFaceDetectorOptions'];

  let activeBackend = 'webgl';
  const defaultTf: TfBackendControls = {
    removeBackend: vi.fn(),
    setBackend: vi.fn(async (name: string) => {
      activeBackend = name;
      return true;
    }),
    getBackend: vi.fn(() => activeBackend),
    ready: vi.fn(async () => {}),
  };

  const api: FaceApiModule = {
    tf: overrides?.tf ?? defaultTf,
    nets: {
      tinyFaceDetector: { loadFromUri: loadTiny },
      faceLandmark68TinyNet: { loadFromUri: loadLandmark },
      faceRecognitionNet: { loadFromUri: loadRecognition },
    },
    TinyFaceDetectorOptions,
    detectAllFaces,
  };

  return {
    api,
    spies: {
      loadTiny,
      loadLandmark,
      loadRecognition,
      detectAllFaces,
      withFaceLandmarks,
      withFaceDescriptors,
    },
  };
}

describe('FaceEngine', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports not_ready before loadModels() is called', async () => {
    const { api } = createMockFaceApi();
    const engine = createFaceEngine({ loadApi: async () => api });

    expect(engine.isReady()).toBe(false);
    const res = await engine.detectAndExtract(createFakeCanvas());
    expect(res.status).toBe('not_ready');
  });

  it('loads all 3 models from default /models and deduplicates concurrent & repeated calls', async () => {
    const { api, spies } = createMockFaceApi();
    const loadApi = vi.fn(async () => api);
    const engine = createFaceEngine({ loadApi });

    await Promise.all([engine.loadModels(), engine.loadModels()]);
    expect(engine.isReady()).toBe(true);
    expect(loadApi).toHaveBeenCalledTimes(1);
    expect(spies.loadTiny).toHaveBeenCalledTimes(1);
    expect(spies.loadTiny).toHaveBeenCalledWith('/models');
    expect(spies.loadLandmark).toHaveBeenCalledWith('/models');
    expect(spies.loadRecognition).toHaveBeenCalledWith('/models');

    await engine.loadModels('/models/');
    expect(spies.loadTiny).toHaveBeenCalledTimes(1);
  });

  it('resets state cleanly on load failure and succeeds on retry', async () => {
    let shouldFail = true;
    const { api } = createMockFaceApi();
    api.nets.tinyFaceDetector.loadFromUri = vi.fn(async () => {
      if (shouldFail) {
        throw new Error('Falha de leitura local');
      }
    });

    const engine = createFaceEngine({ loadApi: async () => api });
    await expect(engine.loadModels()).rejects.toThrow('Falha de leitura local');
    expect(engine.isReady()).toBe(false);

    shouldFail = false;
    await engine.loadModels();
    expect(engine.isReady()).toBe(true);
  });

  it('removes wasm backend and prefers webgl when available', async () => {
    let backend = 'webgl';
    const tf: TfBackendControls = {
      removeBackend: vi.fn(),
      setBackend: vi.fn(async (name: string) => {
        backend = name;
        return true;
      }),
      getBackend: vi.fn(() => backend),
      ready: vi.fn(async () => {}),
    };
    const { api } = createMockFaceApi({ tf });
    const engine = new FaceEngine({ loadApi: async () => api });

    await engine.loadModels();

    expect(tf.removeBackend).toHaveBeenCalledWith('wasm');
    expect(tf.setBackend).toHaveBeenCalledWith('webgl');
    expect(tf.setBackend).not.toHaveBeenCalledWith('cpu');
    expect(engine.getActiveBackend()).toBe('webgl');
  });

  it('falls back to cpu when webgl setBackend returns false', async () => {
    let backend = '';
    const tf: TfBackendControls = {
      removeBackend: vi.fn(),
      setBackend: vi.fn(async (name: string) => {
        if (name === 'webgl') return false;
        backend = name;
        return true;
      }),
      getBackend: vi.fn(() => backend),
      ready: vi.fn(async () => {}),
    };
    const { api } = createMockFaceApi({ tf });
    const engine = new FaceEngine({ loadApi: async () => api });

    await engine.loadModels();

    expect(tf.setBackend).toHaveBeenNthCalledWith(1, 'webgl');
    expect(tf.setBackend).toHaveBeenNthCalledWith(2, 'cpu');
    expect(engine.isReady()).toBe(true);
    expect(engine.getActiveBackend()).toBe('cpu');
  });

  it('falls back to cpu when webgl setBackend throws', async () => {
    let backend = '';
    const tf: TfBackendControls = {
      removeBackend: vi.fn(() => {
        throw new Error('wasm not registered');
      }),
      setBackend: vi.fn(async (name: string) => {
        if (name === 'webgl') {
          throw new Error('WebGL context lost');
        }
        backend = name;
        return true;
      }),
      getBackend: vi.fn(() => backend),
      ready: vi.fn(async () => {}),
    };
    const { api } = createMockFaceApi({ tf });
    const engine = new FaceEngine({ loadApi: async () => api });

    await engine.loadModels();

    expect(tf.setBackend).toHaveBeenNthCalledWith(2, 'cpu');
    expect(engine.isReady()).toBe(true);
    expect(engine.getActiveBackend()).toBe('cpu');
  });

  it('fails loadModels if both webgl and cpu backends fail', async () => {
    const tf: TfBackendControls = {
      removeBackend: vi.fn(),
      setBackend: vi.fn(async () => false),
      getBackend: vi.fn(() => undefined),
      ready: vi.fn(async () => {}),
    };
    const { api } = createMockFaceApi({ tf });
    const engine = createFaceEngine({ loadApi: async () => api });

    await expect(engine.loadModels()).rejects.toThrow();
    expect(engine.isReady()).toBe(false);
  });

  it('handles zero-dimension inputs, 0 faces, and multiple faces cleanly', async () => {
    const { api, spies } = createMockFaceApi({ detections: [] });
    const engine = createFaceEngine({ loadApi: async () => api });
    await engine.loadModels();

    const zeroVideo = await engine.detectAndExtract(createFakeVideo(0, 0, 0));
    expect(zeroVideo.status).toBe('no_face');
    expect(spies.detectAllFaces).not.toHaveBeenCalled();

    const zeroCanvas = await engine.detectAndExtract(createFakeCanvas(0, 100));
    expect(zeroCanvas.status).toBe('no_face');
    expect(spies.detectAllFaces).not.toHaveBeenCalled();

    const noFace = await engine.detectAndExtract(createFakeVideo());
    expect(noFace.status).toBe('no_face');
    expect(spies.withFaceLandmarks).toHaveBeenCalledWith(true);

    spies.withFaceDescriptors.mockResolvedValueOnce([
      {
        detection: { box: { x: 1, y: 2, width: 50, height: 50 } },
        descriptor: makeFloatDescriptor(0.1),
      },
      {
        detection: { box: { x: 80, y: 10, width: 50, height: 50 } },
        descriptor: makeFloatDescriptor(0.2),
      },
    ]);
    const multiple = await engine.detectAndExtract(createFakeVideo());
    expect(multiple.status).toBe('multiple_faces');
  });

  it('converts Float32Array(128) to plain number[] and handles thumbnails gracefully', async () => {
    const floatVec = makeFloatDescriptor(0.42);
    const { api } = createMockFaceApi({
      detections: [
        {
          detection: { box: { x: 10, y: 20, width: 100, height: 120 } },
          descriptor: floatVec,
        },
      ],
    });
    const engine = createFaceEngine({ loadApi: async () => api });
    await engine.loadModels();

    const noDocResult = await engine.detectAndExtract(createFakeCanvas());
    expect(noDocResult.status).toBe('ok');
    expect(Array.isArray(noDocResult.descriptor)).toBe(true);
    expect(noDocResult.descriptor instanceof Float32Array).toBe(false);
    expect(noDocResult.descriptor).toHaveLength(128);
    expect(noDocResult.descriptor?.[0]).toBeCloseTo(0.42, 6);
    expect(noDocResult.box).toEqual({ x: 10, y: 20, width: 100, height: 120 });
    expect(noDocResult.thumbnailDataUrl).toBeUndefined();

    const drawImage = vi.fn();
    const toDataURL = vi.fn(() => 'data:image/jpeg;base64,thumbdata');
    vi.stubGlobal('document', {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({ drawImage })),
        toDataURL,
      })),
    });

    const withThumb = await engine.detectAndExtract(createFakeCanvas());
    expect(withThumb.status).toBe('ok');
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(toDataURL).toHaveBeenCalledWith('image/jpeg', 0.75);
    expect(withThumb.thumbnailDataUrl).toBe('data:image/jpeg;base64,thumbdata');

    vi.stubGlobal('document', {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => null),
        toDataURL,
      })),
    });
    const nullCtxResult = await engine.detectAndExtract(createFakeCanvas());
    expect(nullCtxResult.status).toBe('ok');
    expect(nullCtxResult.thumbnailDataUrl).toBeUndefined();
  });

  it('returns error status for malformed extracted descriptor or inference exception', async () => {
    const { api, spies } = createMockFaceApi({
      detections: [
        {
          detection: { box: { x: 0, y: 0, width: 40, height: 40 } },
          descriptor: new Float32Array(64).fill(0.1),
        },
      ],
    });
    const engine = createFaceEngine({ loadApi: async () => api });
    await engine.loadModels();

    const shortDesc = await engine.detectAndExtract(createFakeCanvas());
    expect(shortDesc.status).toBe('error');

    spies.withFaceDescriptors.mockRejectedValueOnce(
      new Error('Inferência falhou'),
    );
    const crashed = await engine.detectAndExtract(createFakeCanvas());
    expect(crashed.status).toBe('error');
    expect(crashed.message).toContain('Inferência falhou');
  });
});
