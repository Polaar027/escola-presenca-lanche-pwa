import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  FIXTURE_PATHS,
  euclideanDistance,
  makeBackupPayloadV1,
  type AttendanceRecord,
  type SnackRecord,
  type Student,
} from '../fixtures/backup-fixtures';
import { launchCameraContext } from '../helpers/camera-context';
import {
  exportBackupViaUi,
  importBackupViaUi,
  readIndexedDbSnapshot,
} from '../helpers/idb-backup';
import { attachExternalNetworkAudit } from '../helpers/network-audit';
import {
  ROUTES,
  TEST_IDS,
  assertStatusBannerContains,
  createStudentViaUi,
  navigateOpenRoute,
  searchAndSelectStudent,
} from '../helpers/school-ui';

const REQUIRED_MODELS = [
  'tiny_face_detector_model-weights_manifest.json',
  'tiny_face_detector_model.bin',
  'face_landmark_68_tiny_model-weights_manifest.json',
  'face_landmark_68_tiny_model.bin',
  'face_recognition_model-weights_manifest.json',
  'face_recognition_model.bin',
] as const;

interface CameraSpySnapshot {
  callCount: number;
  facingModes: Array<string | null>;
  liveTrackCount: number;
  endedTrackCount: number;
  totalTrackCount: number;
}

async function installGetUserMediaSpy(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const state: {
      calls: Array<{ facingMode: string | null }>;
      tracks: MediaStreamTrack[];
    } = {
      calls: [],
      tracks: [],
    };

    const mediaDevices = navigator.mediaDevices;
    if (mediaDevices && typeof mediaDevices.getUserMedia === 'function') {
      const original = mediaDevices.getUserMedia.bind(mediaDevices);
      mediaDevices.getUserMedia = async (
        constraints?: MediaStreamConstraints,
      ): Promise<MediaStream> => {
        let facingMode: string | null = null;
        if (constraints && typeof constraints.video === 'object' && constraints.video !== null) {
          const fm = constraints.video.facingMode;
          if (typeof fm === 'string') {
            facingMode = fm;
          } else if (fm && typeof fm === 'object' && 'ideal' in fm) {
            facingMode = String((fm as { ideal?: unknown }).ideal ?? '');
          } else if (fm && typeof fm === 'object' && 'exact' in fm) {
            facingMode = String((fm as { exact?: unknown }).exact ?? '');
          }
        }
        state.calls.push({ facingMode });
        const stream = await original(constraints);
        for (const track of stream.getVideoTracks()) {
          state.tracks.push(track);
        }
        return stream;
      };
    }

    (
      window as unknown as {
        __pwCameraSpy: () => CameraSpySnapshot;
      }
    ).__pwCameraSpy = (): CameraSpySnapshot => {
      const liveTrackCount = state.tracks.filter(
        (t) => t.readyState === 'live',
      ).length;
      const endedTrackCount = state.tracks.filter(
        (t) => t.readyState === 'ended',
      ).length;
      return {
        callCount: state.calls.length,
        facingModes: state.calls.map((c) => c.facingMode),
        liveTrackCount,
        endedTrackCount,
        totalTrackCount: state.tracks.length,
      };
    };
  });
}

async function readCameraSpy(page: Page): Promise<CameraSpySnapshot> {
  return page.evaluate(() => {
    const spyFn = (
      window as unknown as { __pwCameraSpy?: () => CameraSpySnapshot }
    ).__pwCameraSpy;
    if (!spyFn) {
      throw new Error('__pwCameraSpy is not installed');
    }
    return spyFn();
  });
}

function assertValid128Descriptor(vec: number[]): void {
  expect(Array.isArray(vec)).toBe(true);
  expect(vec).toHaveLength(128);
  let normSq = 0;
  for (const val of vec) {
    expect(typeof val).toBe('number');
    expect(Number.isFinite(val)).toBe(true);
    normSq += val * val;
  }
  expect(normSq).toBeGreaterThan(0);
}

async function uploadPhotoInAlunosForm(
  page: Page,
  photoPath: string,
): Promise<void> {
  const uploadContainer = page.getByTestId(TEST_IDS.ALUNO_UPLOAD_PHOTO);
  const tagName = await uploadContainer.evaluate((el) =>
    el.tagName.toLowerCase(),
  );
  const fileInput =
    tagName === 'input'
      ? uploadContainer
      : uploadContainer.locator('input[type="file"]').first();
  await fileInput.setInputFiles(photoPath);
  await expect(page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN)).toBeEnabled({
    timeout: 20_000,
  });
}

async function getIdbStudents(page: Page): Promise<Student[]> {
  const snap = await readIndexedDbSnapshot(page);
  return (snap.stores.students ?? []) as Student[];
}

async function getIdbAttendances(page: Page): Promise<AttendanceRecord[]> {
  const snap = await readIndexedDbSnapshot(page);
  return (snap.stores.attendances ?? []) as AttendanceRecord[];
}

async function getIdbSnacks(page: Page): Promise<SnackRecord[]> {
  const snap = await readIndexedDbSnapshot(page);
  return (snap.stores.snacks ?? []) as SnackRecord[];
}

async function waitForPortariaFaceCheckIn(
  page: Page,
  expectedStudentName: string,
): Promise<void> {
  const snackYes = page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES);
  const banner = page.getByTestId(TEST_IDS.PORTARIA_STATUS_BANNER);

  await expect
    .poll(
      async () => {
        if (await snackYes.isVisible().catch(() => false)) {
          return 'prompt';
        }
        if (await banner.isVisible().catch(() => false)) {
          const text = await banner.innerText();
          if (text.includes(expectedStudentName)) {
            return 'banner';
          }
        }
        return 'waiting';
      },
      { timeout: 25_000 },
    )
    .not.toBe('waiting');

  if (await snackYes.isVisible().catch(() => false)) {
    await snackYes.click();
  }

  await expect(banner).toContainText(expectedStudentName, { timeout: 15_000 });
}

async function waitForRefeitorioFacePickup(
  page: Page,
  expectedStudentName: string,
): Promise<void> {
  const confirmBtn = page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP);
  const banner = page.getByTestId(TEST_IDS.REFEITORIO_STATUS_BANNER);

  await expect
    .poll(
      async () => {
        if (await confirmBtn.isVisible().catch(() => false)) {
          return 'prompt';
        }
        if (await banner.isVisible().catch(() => false)) {
          const text = await banner.innerText();
          if (text.includes(expectedStudentName)) {
            return 'banner';
          }
        }
        return 'waiting';
      },
      { timeout: 25_000 },
    )
    .not.toBe('waiting');

  if (await confirmBtn.isVisible().catch(() => false)) {
    await confirmBtn.click();
  }

  await expect(banner).toContainText(expectedStudentName, { timeout: 15_000 });
}

test.describe('Tier 1 — Biometrics & Camera Recognition (F-06..F-10)', () => {
  // ---------------------------------------------------------------------------
  // F-06: Client-Side Face Detection & Descriptor Extraction
  // ---------------------------------------------------------------------------

  test('[F-06][Tier 1] Carrega modelos locais de /models com zero chamadas a CDNs externos', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    const networkAudit = attachExternalNetworkAudit(handle.page);
    const loadedModelResponses = new Map<string, number>();

    handle.page.on('response', (res) => {
      const pathname = new URL(res.url()).pathname;
      if (pathname.startsWith('/models/')) {
        loadedModelResponses.set(pathname, res.status());
      }
    });

    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await expect(
        handle.page.getByTestId(TEST_IDS.ALUNO_CAPTURE_FACE),
      ).toBeEnabled({ timeout: 25_000 });

      for (const modelFile of REQUIRED_MODELS) {
        expect(
          loadedModelResponses.get(`/models/${modelFile}`),
          `Expected 200 for /models/${modelFile}`,
        ).toBe(200);
      }

      networkAudit.assertZeroExternalRequests();
    } finally {
      networkAudit.detach();
      await handle.cleanup();
    }
  });

  test('[F-06][Tier 1] Extrai descritor facial 128-d finito a partir de câmera ao vivo (face-a.y4m)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Lucas Ferreira Lima',
        enrollment: '2026101',
        className: '6º Ano A',
        shift: 'manha',
        captureFaceCount: 1,
      });

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toHaveLength(1);
      assertValid128Descriptor(students[0]!.descriptors[0]!);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-06][Tier 1] Extrai descritor facial 128-d finito a partir de upload de imagem PNG (face-a.png)', async () => {
    const handle = await launchCameraContext({ noCamera: true });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Mariana Costa Silva',
        enrollment: '2026102',
        className: '4º Ano B',
        shift: 'tarde',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toHaveLength(1);
      assertValid128Descriptor(students[0]!.descriptors[0]!);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-06][Tier 1] Extrai descritores distintos para identidades diferentes (face-a.png vs face-b.png)', async () => {
    const handle = await launchCameraContext({ noCamera: true });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Gabriel Rocha',
        enrollment: '2026103',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });
      await createStudentViaUi(handle.page, {
        name: 'Camila Mendes',
        enrollment: '2026104',
        className: '5º Ano B',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_B_PNG,
      });

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(2);
      const studentA = students.find((s) => s.enrollment === '2026103')!;
      const studentB = students.find((s) => s.enrollment === '2026104')!;
      assertValid128Descriptor(studentA.descriptors[0]!);
      assertValid128Descriptor(studentB.descriptors[0]!);

      const dist = euclideanDistance(
        studentA.descriptors[0]!,
        studentB.descriptors[0]!,
      );
      expect(dist).toBeGreaterThan(0.55);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-06][Tier 1] Fallback para backend CPU quando WebGL está indisponível', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    const networkAudit = attachExternalNetworkAudit(handle.page);
    const pageErrors: string[] = [];
    handle.page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await handle.context.addInitScript(() => {
        const origGetContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function patchedGetContext(
          this: HTMLCanvasElement,
          contextId: string,
          options?: unknown,
        ): RenderingContext | null {
          if (
            contextId === 'webgl' ||
            contextId === 'webgl2' ||
            contextId === 'experimental-webgl'
          ) {
            return null;
          }
          return origGetContext.call(
            this,
            contextId,
            options as CanvasRenderingContext2DSettings,
          );
        } as typeof origGetContext;
      });

      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Rafael Oliveira',
        enrollment: '2026105',
        className: '7º Ano A',
        shift: 'integral',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      assertValid128Descriptor(students[0]!.descriptors[0]!);
      expect(pageErrors).toEqual([]);
      networkAudit.assertZeroExternalRequests();
    } finally {
      networkAudit.detach();
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-07: Camera Capture & Controls
  // ---------------------------------------------------------------------------

  test('[F-07][Tier 1] Inicia preview de vídeo ativo via getUserMedia na Portaria', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await installGetUserMediaSpy(handle.context);
      await navigateOpenRoute(handle.page, ROUTES.portaria);

      const video = handle.page.locator('video').first();
      await expect(video).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(
          async () =>
            video.evaluate((el) => {
              const v = el as HTMLVideoElement;
              return v.videoWidth > 0 && v.videoHeight > 0 && v.readyState >= 2;
            }),
          { timeout: 20_000 },
        )
        .toBe(true);

      const spy = await readCameraSpy(handle.page);
      expect(spy.callCount).toBeGreaterThanOrEqual(1);
      expect(spy.liveTrackCount).toBeGreaterThanOrEqual(1);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-07][Tier 1] Inicia preview de vídeo ativo via getUserMedia no Refeitório e no Cadastro de Alunos', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await installGetUserMediaSpy(handle.context);

      for (const route of [ROUTES.refeitorio, ROUTES.alunos]) {
        await navigateOpenRoute(handle.page, route);
        const video = handle.page.locator('video').first();
        await expect(video).toBeVisible({ timeout: 20_000 });
        await expect
          .poll(
            async () =>
              video.evaluate((el) => {
                const v = el as HTMLVideoElement;
                return v.videoWidth > 0 && v.readyState >= 2;
              }),
            { timeout: 20_000 },
          )
          .toBe(true);

        const spy = await readCameraSpy(handle.page);
        expect(spy.liveTrackCount).toBeGreaterThanOrEqual(1);
      }
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-07][Tier 1] Alterna câmera frontal/traseira encerrando stream anterior antes de abrir o novo', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await installGetUserMediaSpy(handle.context);
      await navigateOpenRoute(handle.page, ROUTES.portaria);

      const video = handle.page.locator('video').first();
      await expect(video).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(async () => (await readCameraSpy(handle.page)).callCount, {
          timeout: 15_000,
        })
        .toBeGreaterThanOrEqual(1);

      const beforeToggle = await readCameraSpy(handle.page);
      const toggleBtn = handle.page
        .getByRole('button', {
          name: /alternar|trocar|inverter|frontal|traseira|mudar.*câ?mera/i,
        })
        .first();
      await expect(toggleBtn).toBeVisible({ timeout: 10_000 });
      await toggleBtn.click();

      await expect
        .poll(async () => (await readCameraSpy(handle.page)).callCount, {
          timeout: 15_000,
        })
        .toBeGreaterThan(beforeToggle.callCount);

      const afterToggle = await readCameraSpy(handle.page);
      expect(afterToggle.endedTrackCount).toBeGreaterThanOrEqual(1);
      expect(afterToggle.liveTrackCount).toBe(1);
      const lastFacing = afterToggle.facingModes[afterToggle.facingModes.length - 1];
      const prevFacing = beforeToggle.facingModes[beforeToggle.facingModes.length - 1];
      expect(lastFacing).not.toBe(prevFacing);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-07][Tier 1] Encerra tracks da câmera de forma limpa ao navegar para rota sem câmera (/cozinha)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await installGetUserMediaSpy(handle.context);
      await navigateOpenRoute(handle.page, ROUTES.portaria);

      await expect
        .poll(async () => (await readCameraSpy(handle.page)).liveTrackCount, {
          timeout: 20_000,
        })
        .toBeGreaterThanOrEqual(1);

      await handle.page.getByTestId(TEST_IDS.NAV_COZINHA).click();
      expect(new URL(handle.page.url()).pathname).toBe(ROUTES.cozinha);

      await expect
        .poll(async () => (await readCameraSpy(handle.page)).liveTrackCount, {
          timeout: 10_000,
        })
        .toBe(0);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-07][Tier 1] Exibe orientação clara e mantém busca manual operacional quando câmera está ausente (noCamera: true)', async () => {
    const handle = await launchCameraContext({ noCamera: true });
    const pageErrors: string[] = [];
    handle.page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Beatriz Alves',
        enrollment: '2026110',
        className: '3º Ano A',
        shift: 'manha',
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('main')).toContainText(
        /câmera|camera|indisponível|não encontrada|busca manual|dispositivo/i,
        { timeout: 15_000 },
      );

      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await searchAndSelectStudent(handle.page, 'portaria', 'Beatriz Alves');
      await handle.page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
      await assertStatusBannerContains(handle.page, 'portaria', /Beatriz Alves/i);

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.method).toBe('manual');
      expect(pageErrors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-08: Multi-Sample Biometric Enrollment
  // ---------------------------------------------------------------------------

  test('[F-08][Tier 1] Cadastra aluno com 1 amostra biométrica via câmera ao vivo (aluno-capture-face)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Pedro Henrique Dias',
        enrollment: '2026201',
        className: '8º Ano A',
        shift: 'manha',
        captureFaceCount: 1,
      });

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toHaveLength(1);
      assertValid128Descriptor(students[0]!.descriptors[0]!);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-08][Tier 1] Cadastra aluno com múltiplas amostras biométricas (3 amostras: câmera + upload PNG)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_NAME)
        .fill('Sofia Nogueira');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
        .fill('2026202');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_CLASS)
        .fill('8º Ano B');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
        .selectOption('tarde');

      const captureBtn = handle.page.getByTestId(TEST_IDS.ALUNO_CAPTURE_FACE);
      for (let i = 0; i < 2; i += 1) {
        await expect(captureBtn).toBeEnabled({ timeout: 20_000 });
        await captureBtn.click();
      }
      await uploadPhotoInAlunosForm(handle.page, FIXTURE_PATHS.FACE_A_PNG);
      await handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN).click();

      await expect(
        handle.page.getByTestId(TEST_IDS.ALUNOS_LIST),
      ).toContainText('2026202');

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toHaveLength(3);
      for (const desc of students[0]!.descriptors) {
        assertValid128Descriptor(desc);
      }

      const exported = await exportBackupViaUi(handle.page);
      expect(exported.payload.data.students).toHaveLength(1);
      expect(exported.payload.data.students[0]!.descriptors).toHaveLength(3);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-08][Tier 1] Cadastra aluno com 0 amostras biométricas (cadastro manual apenas)', async () => {
    const handle = await launchCameraContext({ noCamera: true });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Thiago Martins',
        enrollment: '2026203',
        className: '2º Ano A',
        shift: 'manha',
      });

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-08][Tier 1] Armazena miniatura photoDataUrl opcional ao cadastrar com foto', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Julia Ribeiro',
        enrollment: '2026204',
        className: '1º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });
      await createStudentViaUi(handle.page, {
        name: 'Daniel Castro',
        enrollment: '2026205',
        className: '1º Ano B',
        shift: 'manha',
      });

      const students = await getIdbStudents(handle.page);
      const withPhoto = students.find((s) => s.enrollment === '2026204')!;
      const withoutPhoto = students.find((s) => s.enrollment === '2026205')!;

      if (withPhoto.photoDataUrl !== undefined) {
        expect(withPhoto.photoDataUrl).toMatch(/^data:image\//i);
      }
      expect(withoutPhoto.photoDataUrl).toBeUndefined();
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-08][Tier 1] Edita aluno existente para adicionar nova amostra biométrica preservando amostras anteriores', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Helena Duarte',
        enrollment: '2026206',
        className: '9º Ano A',
        shift: 'integral',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      const initialStudents = await getIdbStudents(handle.page);
      expect(initialStudents).toHaveLength(1);
      const studentId = initialStudents[0]!.id;
      expect(initialStudents[0]!.descriptors).toHaveLength(1);

      const listItem = handle.page
        .getByTestId(TEST_IDS.ALUNOS_LIST)
        .locator('li, tr, [data-testid^="aluno-item"], article, div')
        .filter({ hasText: '2026206' })
        .first();
      const editBtn = listItem
        .getByRole('button', { name: /editar/i })
        .first();
      await expect(editBtn).toBeVisible({ timeout: 10_000 });
      await editBtn.click();

      const captureBtn = handle.page.getByTestId(TEST_IDS.ALUNO_CAPTURE_FACE);
      await expect(captureBtn).toBeEnabled({ timeout: 20_000 });
      await captureBtn.click();

      const saveBtn = handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN);
      await expect(saveBtn).toBeEnabled({ timeout: 20_000 });
      await saveBtn.click();

      await expect
        .poll(async () => {
          const updated = await getIdbStudents(handle.page);
          return updated.find((s) => s.id === studentId)?.descriptors.length ?? 0;
        })
        .toBe(2);

      const updatedStudents = await getIdbStudents(handle.page);
      const updated = updatedStudents.find((s) => s.id === studentId)!;
      for (const desc of updated.descriptors) {
        assertValid128Descriptor(desc);
      }
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-09: Deterministic Euclidean Face Matcher
  // ---------------------------------------------------------------------------

  test('[F-09][Tier 1] Reconhece aluno ativo na Portaria quando distância está abaixo do limiar padrão (0.55)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Laura Gomes',
        enrollment: '2026301',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Laura Gomes');

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.method).toBe('face');
      expect(attendances[0]!.matchDistance).toBeDefined();
      expect(attendances[0]!.matchDistance!).toBeLessThanOrEqual(0.55);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-09][Tier 1] Reconhece aluno ativo no Refeitório e permite baixa de lanche via reconhecimento facial', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Mateus Carvalho',
        enrollment: '2026302',
        className: '6º Ano B',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Mateus Carvalho');

      await navigateOpenRoute(handle.page, ROUTES.refeitorio);
      await handle.page
        .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
        .selectOption('manha');
      await waitForRefeitorioFacePickup(handle.page, 'Mateus Carvalho');

      await expect
        .poll(async () => {
          const snacks = await getIdbSnacks(handle.page);
          return snacks[0]?.status ?? null;
        })
        .toBe('delivered');

      const snacks = await getIdbSnacks(handle.page);
      expect(snacks[0]!.deliveryMethod).toBe('face');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-09][Tier 1] Desambigua corretamente entre múltiplos alunos cadastrados (face-a vs face-b)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Aluno Identidade A',
        enrollment: '2026303',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });
      await createStudentViaUi(handle.page, {
        name: 'Aluno Identidade B',
        enrollment: '2026304',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_B_PNG,
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Aluno Identidade A');

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.studentNameSnapshot).toBe('Aluno Identidade A');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-09][Tier 1] Exclui aluno inativo (active: false) do reconhecimento facial na Portaria', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Aluno Inativo Teste',
        enrollment: '2026305',
        className: '5º Ano C',
        shift: 'manha',
        captureFaceCount: 1,
      });

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      const inactiveStudent: Student = {
        ...students[0]!,
        active: false,
      };
      const payload = makeBackupPayloadV1({
        data: { students: [inactiveStudent] },
      });

      await importBackupViaUi(handle.page, payload, 'replace');
      await expect
        .poll(async () => (await getIdbStudents(handle.page))[0]?.active)
        .toBe(false);

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');

      await expect(handle.page.locator('video').first()).toBeVisible({
        timeout: 20_000,
      });
      await handle.page.waitForTimeout(3_000);

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(0);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-09][Tier 1] Reconhece aluno usando melhor amostra entre múltiplos descritores cadastrados', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_NAME)
        .fill('Arthur Multi Amostra');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
        .fill('2026306');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_CLASS)
        .fill('4º Ano A');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
        .selectOption('manha');

      await uploadPhotoInAlunosForm(handle.page, FIXTURE_PATHS.FACE_B_PNG);
      await uploadPhotoInAlunosForm(handle.page, FIXTURE_PATHS.FACE_A_PNG);
      await handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN).click();
      await expect(
        handle.page.getByTestId(TEST_IDS.ALUNOS_LIST),
      ).toContainText('2026306');

      const students = await getIdbStudents(handle.page);
      expect(students[0]!.descriptors).toHaveLength(2);

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Arthur Multi Amostra');

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.matchDistance!).toBeLessThanOrEqual(0.55);
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-10: Recognition Edge-State Handling
  // ---------------------------------------------------------------------------

  test('[F-10][Tier 1] Exibe feedback específico quando nenhum rosto está visível no frame (no-face.y4m)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.NO_FACE_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Aluno Sem Rosto',
        enrollment: '2026401',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('main')).toContainText(
        /nenhum rosto|sem rosto|posicione|rosto não detectado/i,
        { timeout: 25_000 },
      );

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(0);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-10][Tier 1] Exibe aviso e bloqueia identificação automática quando múltiplos rostos aparecem juntos (multi-face.y4m)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.MULTI_FACE_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Aluno Multi Face',
        enrollment: '2026402',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('main')).toContainText(
        /múltiplos rostos|mais de um|apenas um rosto|vários rostos/i,
        { timeout: 25_000 },
      );

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(0);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-10][Tier 1] Exibe feedback de rosto não reconhecido para visitante desconhecido (face-b.y4m vs aluno face-a)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_B_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Aluno Cadastrado A',
        enrollment: '2026403',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('main')).toContainText(
        /não reconhecido|não identificado|desconhecido|não encontrado/i,
        { timeout: 25_000 },
      );

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(0);
      await expect(
        handle.page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT),
      ).toBeEnabled();
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-10][Tier 1] Exibe orientação clara quando há 0 alunos com biometria cadastrada', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('main')).toContainText(
        /nenhum aluno|sem biometria|cadastre|nenhuma biometria/i,
        { timeout: 25_000 },
      );

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(0);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-10][Tier 1] Respeita debounce scanCooldownMs evitando disparos repetidos em sequência imediata', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Aluno Cooldown',
        enrollment: '2026404',
        className: '6º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      const students = await getIdbStudents(handle.page);
      const payload = makeBackupPayloadV1({
        data: {
          students,
          settings: {
            scanCooldownMs: 8000,
          },
        },
      });
      await importBackupViaUi(handle.page, payload, 'replace');

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Aluno Cooldown');

      await handle.page.waitForTimeout(2_500);
      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
    } finally {
      await handle.cleanup();
    }
  });
});
