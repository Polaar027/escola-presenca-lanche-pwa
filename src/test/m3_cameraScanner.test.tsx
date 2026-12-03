// @vitest-environment jsdom
import { StrictMode } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraScanner } from '../components/CameraScanner';
import type {
  FaceExtractionResult,
  IFaceRecognitionEngine,
} from '../domain/contracts';
import {
  classifyCameraError,
  isCameraSupported,
  startCameraStream,
  stopMediaStream,
} from '../services/face/cameraStream';

function makeMockStream() {
  const stop = vi.fn();
  const track = { stop, kind: 'video' } as unknown as MediaStreamTrack;
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track, stop };
}

function make128Descriptor(val = 0.25): number[] {
  return new Array<number>(128).fill(val);
}

function createMockEngine(overrides?: {
  initiallyReady?: boolean;
  loadModels?: () => Promise<void>;
  detectAndExtract?: () => Promise<FaceExtractionResult>;
}): IFaceRecognitionEngine {
  let ready = overrides?.initiallyReady ?? false;
  return {
    isReady: () => ready,
    loadModels: vi.fn(async () => {
      if (overrides?.loadModels) {
        await overrides.loadModels();
      }
      ready = true;
    }),
    detectAndExtract: vi.fn(async (): Promise<FaceExtractionResult> => {
      if (overrides?.detectAndExtract) {
        return overrides.detectAndExtract();
      }
      return {
        status: 'ok',
        descriptor: make128Descriptor(0.3),
        box: { x: 10, y: 10, width: 80, height: 80 },
      };
    }),
  };
}

function setVideoReadyDimensions(video: HTMLVideoElement) {
  Object.defineProperty(video, 'readyState', {
    configurable: true,
    value: 4,
  });
  Object.defineProperty(video, 'videoWidth', {
    configurable: true,
    value: 640,
  });
  Object.defineProperty(video, 'videoHeight', {
    configurable: true,
    value: 480,
  });
}

describe('cameraStream service', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('requests video with audio: false and ideal facingMode', async () => {
    const { stream } = makeMockStream();
    const getUserMedia = vi.fn().mockResolvedValue(stream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    expect(isCameraSupported()).toBe(true);
    const result = await startCameraStream({ facingMode: 'environment' });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.usedFallbackConstraints).toBe(false);
      expect(result.facingMode).toBe('environment');
    }
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
    });
  });

  it('falls back to { audio: false, video: true } on OverconstrainedError', async () => {
    const { stream } = makeMockStream();
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('Overconstrained'), {
          name: 'OverconstrainedError',
        }),
      )
      .mockResolvedValueOnce(stream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const result = await startCameraStream('environment');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.usedFallbackConstraints).toBe(true);
    }
    expect(getUserMedia).toHaveBeenNthCalledWith(2, {
      audio: false,
      video: true,
    });
  });

  it('stops resolved MediaStream immediately when aborted mid-flight', async () => {
    const { stream, stop } = makeMockStream();
    let resolveGid!: (value: MediaStream) => void;
    const getUserMedia = vi.fn(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveGid = resolve;
        }),
    );

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const controller = new AbortController();
    const pending = startCameraStream({ signal: controller.signal });
    controller.abort();
    resolveGid(stream);

    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('aborted');
    }
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('classifies camera errors in pt-BR and handles insecure contexts', async () => {
    expect(
      classifyCameraError(
        Object.assign(new Error('Denied'), { name: 'NotAllowedError' }),
      ).code,
    ).toBe('permission_denied');
    expect(
      classifyCameraError(
        Object.assign(new Error('Missing'), { name: 'NotFoundError' }),
      ).code,
    ).toBe('not_found');
    expect(
      classifyCameraError(
        Object.assign(new Error('Busy'), { name: 'NotReadableError' }),
      ).code,
    ).toBe('not_readable');
    expect(
      classifyCameraError(
        Object.assign(new Error('Security'), { name: 'SecurityError' }),
      ).code,
    ).toBe('insecure_context');
    expect(classifyCameraError(new Error('weird')).code).toBe('unknown');

    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: false,
    });
    const insecure = await startCameraStream();
    expect(insecure.ok).toBe(false);
    if (!insecure.ok) {
      expect(insecure.error.code).toBe('insecure_context');
    }

    stopMediaStream(null);
  });
});

describe('CameraScanner component', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('loads models, attaches camera stream, and supports front/rear camera toggle', async () => {
    const stream1 = makeMockStream();
    const stream2 = makeMockStream();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(stream1.stream)
      .mockResolvedValueOnce(stream2.stream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const engine = createMockEngine();
    const onFaceExtracted = vi.fn();

    render(<CameraScanner engine={engine} onFaceExtracted={onFaceExtracted} />);

    await waitFor(() => {
      expect(screen.getByTestId('camera-status-badge').textContent).toContain(
        'Câmera pronta',
      );
    });

    expect(engine.loadModels).toHaveBeenCalledWith('/models');
    expect(screen.getByTestId('camera-video').className).toContain(
      '-scale-x-100',
    );

    fireEvent.click(screen.getByTestId('camera-switch-btn'));

    await waitFor(() => {
      expect(getUserMedia).toHaveBeenCalledTimes(2);
    });
    expect(stream1.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('camera-video').className).not.toContain(
      '-scale-x-100',
    );
  });

  it('cleans up leaked tracks under React 19 StrictMode double-mount and pagehide', async () => {
    const first = makeMockStream();
    const second = makeMockStream();
    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(first.stream)
      .mockResolvedValueOnce(second.stream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const engine = createMockEngine({ initiallyReady: true });

    const { unmount } = render(
      <StrictMode>
        <CameraScanner engine={engine} onFaceExtracted={vi.fn()} />
      </StrictMode>,
    );

    await waitFor(() => {
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(first.stop).toHaveBeenCalledTimes(1);
    });

    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(second.stop).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('displays camera permission error banner with retry and keeps photo upload fallback usable', async () => {
    const { stream } = makeMockStream();
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('Denied'), { name: 'NotAllowedError' }),
      )
      .mockResolvedValueOnce(stream);

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const engine = createMockEngine({ initiallyReady: true });
    const onFaceExtracted = vi.fn();
    const onExtractionStatus = vi.fn();

    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock-face');
    URL.revokeObjectURL = vi.fn();

    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 200;
      naturalHeight = 200;
      set src(_val: string) {
        setTimeout(() => {
          this.onload?.();
        }, 0);
      }
    }
    vi.stubGlobal('Image', MockImage);

    render(
      <CameraScanner
        engine={engine}
        onFaceExtracted={onFaceExtracted}
        onExtractionStatus={onExtractionStatus}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('camera-error-banner')).toBeDefined();
    });

    const uploadInput = screen.getByTestId(
      'camera-upload-input',
    ) as HTMLInputElement;
    const file = new File(['fake'], 'aluno.jpg', { type: 'image/jpeg' });

    fireEvent.change(uploadInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(onFaceExtracted).toHaveBeenCalledTimes(1);
    });
    expect(onFaceExtracted.mock.calls[0]?.[1]).toBe('upload');
    expect(onExtractionStatus).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ok' }),
      'upload',
    );

    fireEvent.click(screen.getByTestId('camera-retry-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('camera-status-badge').textContent).toContain(
        'Câmera pronta',
      );
    });

    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it('respects autoScan cooldown and paused state without overlapping extractions', async () => {
    vi.useFakeTimers();
    const { stream } = makeMockStream();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });

    const engine = createMockEngine({ initiallyReady: true });
    const onFaceExtracted = vi.fn();

    const { rerender } = render(
      <CameraScanner
        engine={engine}
        autoScan={true}
        scanIntervalMs={500}
        scanCooldownMs={3000}
        paused={false}
        onFaceExtracted={onFaceExtracted}
      />,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const video = screen.getByTestId('camera-video') as HTMLVideoElement;
    setVideoReadyDimensions(video);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(engine.detectAndExtract).toHaveBeenCalledTimes(1);
    expect(onFaceExtracted).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(engine.detectAndExtract).toHaveBeenCalledTimes(1);

    rerender(
      <CameraScanner
        engine={engine}
        autoScan={true}
        scanIntervalMs={500}
        scanCooldownMs={3000}
        paused={true}
        onFaceExtracted={onFaceExtracted}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(engine.detectAndExtract).toHaveBeenCalledTimes(1);
  });

  it('supports manual capture button and surfaces no_face / multiple_faces feedback', async () => {
    const { stream } = makeMockStream();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });

    const engine = createMockEngine({
      initiallyReady: true,
      detectAndExtract: vi
        .fn<() => Promise<FaceExtractionResult>>()
        .mockResolvedValueOnce({ status: 'no_face', message: 'Nenhum rosto.' })
        .mockResolvedValueOnce({
          status: 'multiple_faces',
          message: 'Muitos rostos.',
        })
        .mockResolvedValueOnce({
          status: 'ok',
          descriptor: make128Descriptor(0.75),
        }),
    });
    const onFaceExtracted = vi.fn();

    render(
      <CameraScanner
        engine={engine}
        autoScan={false}
        captureButtonTestId="aluno-capture-face"
        onFaceExtracted={onFaceExtracted}
      />,
    );

    await waitFor(() => {
      expect(
        (screen.getByTestId('aluno-capture-face') as HTMLButtonElement)
          .disabled,
      ).toBe(false);
    });

    fireEvent.click(screen.getByTestId('aluno-capture-face'));
    await waitFor(() => {
      expect(screen.getByText('Nenhum rosto.')).toBeDefined();
    });
    expect(onFaceExtracted).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('aluno-capture-face'));
    await waitFor(() => {
      expect(screen.getByText('Muitos rostos.')).toBeDefined();
    });
    expect(onFaceExtracted).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('aluno-capture-face'));
    await waitFor(() => {
      expect(onFaceExtracted).toHaveBeenCalledTimes(1);
    });
  });
});
