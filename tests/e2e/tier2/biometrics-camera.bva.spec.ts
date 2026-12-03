import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  FIXTURE_PATHS,
  euclideanDistance,
  makeBackupPayloadV1,
  makeSyntheticDescriptor,
  makeSyntheticStudent,
  perturbDescriptor,
  type AppSettings,
  type AttendanceRecord,
  type SnackRecord,
  type Student,
} from '../fixtures/backup-fixtures';
import { launchCameraContext } from '../helpers/camera-context';
import {
  clearIndexedDb,
  exportBackupViaUi,
  importBackupViaUi,
  readIndexedDbSnapshot,
} from '../helpers/idb-backup';
import { attachExternalNetworkAudit } from '../helpers/network-audit';
import { launchOfflineReadyContext } from '../helpers/pwa-offline';
import {
  ROUTES,
  TEST_IDS,
  assertStatusBannerContains,
  createStudentViaUi,
  navigateOpenRoute,
  searchAndSelectStudent,
} from '../helpers/school-ui';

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
        if (
          constraints &&
          typeof constraints.video === 'object' &&
          constraints.video !== null
        ) {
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

async function getIdbSettings(page: Page): Promise<AppSettings[]> {
  const snap = await readIndexedDbSnapshot(page);
  return (snap.stores.settings ?? []) as AppSettings[];
}

async function getLocalDateString(page: Page): Promise<string> {
  return page.evaluate(() => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });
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

async function captureRealFaceADescriptor(page: Page): Promise<number[]> {
  await navigateOpenRoute(page, ROUTES.alunos);
  await createStudentViaUi(page, {
    name: 'Seed Face A',
    enrollment: 'SEED-FACE-A',
    className: '5º Ano A',
    shift: 'manha',
    captureFaceCount: 1,
  });
  const students = await getIdbStudents(page);
  const seed = students.find((s) => s.enrollment === 'SEED-FACE-A');
  expect(seed).toBeDefined();
  expect(seed!.descriptors.length).toBeGreaterThanOrEqual(1);
  return seed!.descriptors[0]!;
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

test.describe('Tier 2 (BVA & Negative) — Biometrics & Camera Recognition (F-06..F-10)', () => {
  // ---------------------------------------------------------------------------
  // F-06: Client-Side Face Detection & Descriptor Extraction (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-06][Tier 2] Carrega modelos e extrai descritor 128-d em modo 100% offline via Service Worker', async () => {
    const handle = await launchOfflineReadyContext(undefined, {
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
      goOffline: true,
    });
    const networkAudit = attachExternalNetworkAudit(handle.page);

    try {
      await expect(
        handle.page.getByTestId(TEST_IDS.OFFLINE_INDICATOR),
      ).toContainText(/Modo Offline/i);

      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Aluno Offline Face',
        enrollment: '2026501',
        className: '5º Ano A',
        shift: 'manha',
        captureFaceCount: 1,
      });

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      assertValid128Descriptor(students[0]!.descriptors[0]!);
      networkAudit.assertZeroExternalRequests();
    } finally {
      networkAudit.detach();
      await handle.cleanup();
    }
  });

  test('[F-06][Tier 2] Rejeita captura ou upload de imagem sem rosto detectável (no-face.y4m)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.NO_FACE_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_NAME)
        .fill('Sem Rosto Teste');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
        .fill('2026502');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_CLASS)
        .fill('4º Ano A');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
        .selectOption('manha');

      const captureBtn = handle.page.getByTestId(TEST_IDS.ALUNO_CAPTURE_FACE);
      await expect(captureBtn).toBeEnabled({ timeout: 25_000 });
      await captureBtn.click();

      await expect(handle.page.locator('main')).toContainText(
        /nenhum rosto|sem rosto|não foi possível detectar|rosto não encontrado/i,
        { timeout: 15_000 },
      );

      await handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN).click();
      await expect(
        handle.page.getByTestId(TEST_IDS.ALUNOS_LIST),
      ).toContainText('2026502');

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-06][Tier 2] Rejeita arquivo corrompido no upload de foto sem travar a aplicação', async () => {
    const handle = await launchCameraContext({ noCamera: true });
    const pageErrors: string[] = [];
    handle.page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_NAME)
        .fill('Arquivo Corrompido');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
        .fill('2026503');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_CLASS)
        .fill('5º Ano A');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
        .selectOption('manha');

      const uploadContainer = handle.page.getByTestId(
        TEST_IDS.ALUNO_UPLOAD_PHOTO,
      );
      const tagName = await uploadContainer.evaluate((el) =>
        el.tagName.toLowerCase(),
      );
      const fileInput =
        tagName === 'input'
          ? uploadContainer
          : uploadContainer.locator('input[type="file"]').first();

      await fileInput.setInputFiles({
        name: 'corrupt.png',
        mimeType: 'image/png',
        buffer: Buffer.from('not-a-png', 'utf8'),
      });

      await expect(handle.page.locator('main')).toContainText(
        /erro|inválid|não foi possível|falha|imagem/i,
        { timeout: 15_000 },
      );

      await uploadPhotoInAlunosForm(handle.page, FIXTURE_PATHS.FACE_A_PNG);
      await handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN).click();
      await expect(
        handle.page.getByTestId(TEST_IDS.ALUNOS_LIST),
      ).toContainText('2026503');

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toHaveLength(1);
      assertValid128Descriptor(students[0]!.descriptors[0]!);
      expect(pageErrors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-06][Tier 2] Falha controlada quando requisição a /models é abortada sem loop infinito', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    const pageErrors: string[] = [];
    handle.page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Contingência Modelos',
        enrollment: '2026504',
        className: '6º Ano A',
        shift: 'manha',
      });

      await handle.page.route('**/models/**', (route) => route.abort());
      await navigateOpenRoute(handle.page, ROUTES.portaria);

      await expect(handle.page.locator('main')).toContainText(
        /modelo|modelos|erro|indisponível|busca manual|falha/i,
        { timeout: 15_000 },
      );

      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await searchAndSelectStudent(
        handle.page,
        'portaria',
        'Contingência Modelos',
      );
      await handle.page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
      await assertStatusBannerContains(
        handle.page,
        'portaria',
        /Contingência Modelos/i,
      );

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(pageErrors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-06][Tier 2] Consistência entre descritor de foto (face-a.png) e vídeo ao vivo (face-a.y4m) <= 0.55', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Face PNG',
        enrollment: '2026505',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });
      await createStudentViaUi(handle.page, {
        name: 'Face Y4M',
        enrollment: '2026506',
        className: '5º Ano A',
        shift: 'manha',
        captureFaceCount: 1,
      });

      const students = await getIdbStudents(handle.page);
      const pngStudent = students.find((s) => s.enrollment === '2026505')!;
      const y4mStudent = students.find((s) => s.enrollment === '2026506')!;
      assertValid128Descriptor(pngStudent.descriptors[0]!);
      assertValid128Descriptor(y4mStudent.descriptors[0]!);

      const dist = euclideanDistance(
        pngStudent.descriptors[0]!,
        y4mStudent.descriptors[0]!,
      );
      expect(dist).toBeLessThanOrEqual(0.55);
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-07: Camera Capture & Controls (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-07][Tier 2] Trata permissão de câmera negada (denyPermission: true) sem travar Portaria e Refeitório', async () => {
    const handle = await launchCameraContext({ denyPermission: true });
    const pageErrors: string[] = [];
    handle.page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Clara Permissão Negada',
        enrollment: '2026601',
        className: '4º Ano A',
        shift: 'manha',
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('main')).toContainText(
        /permissão|negad|câmera|camera|busca manual/i,
        { timeout: 15_000 },
      );

      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await searchAndSelectStudent(
        handle.page,
        'portaria',
        'Clara Permissão Negada',
      );
      await handle.page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
      await assertStatusBannerContains(
        handle.page,
        'portaria',
        /Clara Permissão Negada/i,
      );

      await navigateOpenRoute(handle.page, ROUTES.refeitorio);
      await expect(handle.page.locator('main')).toContainText(
        /permissão|negad|câmera|camera|busca manual/i,
        { timeout: 15_000 },
      );

      await handle.page
        .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
        .selectOption('manha');
      await searchAndSelectStudent(
        handle.page,
        'refeitorio',
        'Clara Permissão Negada',
      );
      await handle.page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
      await assertStatusBannerContains(
        handle.page,
        'refeitorio',
        /Clara Permissão Negada/i,
      );

      const snacks = await getIdbSnacks(handle.page);
      expect(snacks).toHaveLength(1);
      expect(snacks[0]!.status).toBe('delivered');
      expect(pageErrors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-07][Tier 2] Trata OverconstrainedError ao alternar câmera e recupera stream ou exibe fallback limpo', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    const pageErrors: string[] = [];
    handle.page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await handle.context.addInitScript(() => {
        const mediaDevices = navigator.mediaDevices;
        if (mediaDevices && typeof mediaDevices.getUserMedia === 'function') {
          const original = mediaDevices.getUserMedia.bind(mediaDevices);
          let callIndex = 0;
          mediaDevices.getUserMedia = async (
            constraints?: MediaStreamConstraints,
          ): Promise<MediaStream> => {
            callIndex += 1;
            const hasFacing =
              constraints &&
              typeof constraints.video === 'object' &&
              constraints.video !== null &&
              'facingMode' in constraints.video;
            if (callIndex === 2 && hasFacing) {
              throw new DOMException(
                'Constraint not satisfied',
                'OverconstrainedError',
              );
            }
            return original(constraints);
          };
        }
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('video').first()).toBeVisible({
        timeout: 20_000,
      });

      const toggleBtn = handle.page
        .getByRole('button', {
          name: /alternar|trocar|inverter|frontal|traseira|mudar.*câ?mera/i,
        })
        .first();
      await expect(toggleBtn).toBeVisible({ timeout: 10_000 });
      await toggleBtn.click();

      await handle.page.waitForTimeout(1_000);
      await expect(
        handle.page.getByTestId(TEST_IDS.PORTARIA_SEARCH_INPUT),
      ).toBeEnabled();
      expect(pageErrors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-07][Tier 2] Alternâncias rápidas consecutivas de câmera (3 cliques) não deixam tracks órfãos abertos', async () => {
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
        .toBe(1);

      const toggleBtn = handle.page
        .getByRole('button', {
          name: /alternar|trocar|inverter|frontal|traseira|mudar.*câ?mera/i,
        })
        .first();
      await expect(toggleBtn).toBeVisible({ timeout: 10_000 });

      await toggleBtn.click();
      await toggleBtn.click();
      await toggleBtn.click();

      await expect
        .poll(async () => (await readCameraSpy(handle.page)).liveTrackCount, {
          timeout: 15_000,
        })
        .toBeLessThanOrEqual(1);

      const spy = await readCameraSpy(handle.page);
      expect(spy.totalTrackCount).toBeGreaterThanOrEqual(2);
      expect(spy.endedTrackCount).toBe(spy.totalTrackCount - spy.liveTrackCount);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-07][Tier 2] Navegação entre rotas (/portaria -> /refeitorio -> /alunos -> /dados) não vaza tracks ativos', async () => {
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
        .toBe(1);

      await handle.page.getByTestId(TEST_IDS.NAV_REFEITORIO).click();
      await expect
        .poll(async () => (await readCameraSpy(handle.page)).liveTrackCount, {
          timeout: 20_000,
        })
        .toBe(1);

      await handle.page.getByTestId(TEST_IDS.NAV_ALUNOS).click();
      await expect
        .poll(async () => (await readCameraSpy(handle.page)).liveTrackCount, {
          timeout: 20_000,
        })
        .toBe(1);

      await handle.page.getByTestId(TEST_IDS.NAV_DADOS).click();
      expect(new URL(handle.page.url()).pathname).toBe(ROUTES.dados);

      await expect
        .poll(async () => (await readCameraSpy(handle.page)).liveTrackCount, {
          timeout: 10_000,
        })
        .toBe(0);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-07][Tier 2] Troca de turno na Portaria não interrompe stream de vídeo ativo', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await installGetUserMediaSpy(handle.context);
      await navigateOpenRoute(handle.page, ROUTES.portaria);

      const video = handle.page.locator('video').first();
      await expect(video).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(async () => (await readCameraSpy(handle.page)).liveTrackCount, {
          timeout: 20_000,
        })
        .toBe(1);

      const shiftSelect = handle.page.getByTestId(
        TEST_IDS.PORTARIA_SHIFT_SELECT,
      );
      await shiftSelect.selectOption('auto');
      await shiftSelect.selectOption('manha');
      await shiftSelect.selectOption('tarde');

      const videoDimensionsOk = await video.evaluate((el) => {
        const v = el as HTMLVideoElement;
        return v.videoWidth > 0 && v.readyState >= 2;
      });
      expect(videoDimensionsOk).toBe(true);

      const spy = await readCameraSpy(handle.page);
      expect(spy.liveTrackCount).toBe(1);
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-08: Multi-Sample Biometric Enrollment (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-08][Tier 2] Limite inferior: aluno com 0 descritores sobrevive reload e ciclo export/import BackupPayloadV1', async () => {
    const handle = await launchCameraContext({ noCamera: true });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Zero Descritores',
        enrollment: '2026701',
        className: '2º Ano B',
        shift: 'tarde',
      });

      await handle.page.reload({ waitUntil: 'domcontentloaded' });
      const afterReload = await getIdbStudents(handle.page);
      expect(afterReload).toHaveLength(1);
      expect(afterReload[0]!.descriptors).toEqual([]);

      const exported = await exportBackupViaUi(handle.page);
      expect(exported.payload.data.students[0]!.descriptors).toEqual([]);

      await handle.page.goto('about:blank');
      await handle.page.goto(ROUTES.dados, { waitUntil: 'domcontentloaded' });
      await clearIndexedDb(handle.page);
      await importBackupViaUi(handle.page, exported.rawText, 'replace');

      await expect
        .poll(async () => (await getIdbStudents(handle.page)).length)
        .toBe(1);
      const afterImport = await getIdbStudents(handle.page);
      expect(afterImport[0]!.descriptors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-08][Tier 2] Múltiplas amostras (5 amostras consecutivas) permanecem 128-d válidas e ordenadas', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_NAME)
        .fill('Cinco Amostras');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
        .fill('2026702');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_CLASS)
        .fill('7º Ano B');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
        .selectOption('manha');

      const captureBtn = handle.page.getByTestId(TEST_IDS.ALUNO_CAPTURE_FACE);
      for (let i = 0; i < 3; i += 1) {
        await expect(captureBtn).toBeEnabled({ timeout: 20_000 });
        await captureBtn.click();
      }
      await uploadPhotoInAlunosForm(handle.page, FIXTURE_PATHS.FACE_A_PNG);
      await uploadPhotoInAlunosForm(handle.page, FIXTURE_PATHS.FACE_B_PNG);

      await handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN).click();
      await expect(
        handle.page.getByTestId(TEST_IDS.ALUNOS_LIST),
      ).toContainText('2026702');

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toHaveLength(5);
      for (const desc of students[0]!.descriptors) {
        assertValid128Descriptor(desc);
      }

      const exported = await exportBackupViaUi(handle.page);
      expect(exported.payload.data.students[0]!.descriptors).toHaveLength(5);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-08][Tier 2] Remover amostra biométrica durante edição reduz contagem de descritores', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_NAME)
        .fill('Remover Amostra');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
        .fill('2026703');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_CLASS)
        .fill('8º Ano A');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
        .selectOption('manha');

      const captureBtn = handle.page.getByTestId(TEST_IDS.ALUNO_CAPTURE_FACE);
      await expect(captureBtn).toBeEnabled({ timeout: 20_000 });
      await captureBtn.click();
      await uploadPhotoInAlunosForm(handle.page, FIXTURE_PATHS.FACE_A_PNG);
      await handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN).click();
      await expect(
        handle.page.getByTestId(TEST_IDS.ALUNOS_LIST),
      ).toContainText('2026703');

      const initialStudents = await getIdbStudents(handle.page);
      const studentId = initialStudents[0]!.id;
      expect(initialStudents[0]!.descriptors).toHaveLength(2);

      const listItem = handle.page
        .getByTestId(TEST_IDS.ALUNOS_LIST)
        .locator('li, tr, [data-testid^="aluno-item"], article, div')
        .filter({ hasText: '2026703' })
        .first();
      await listItem.getByRole('button', { name: /editar/i }).first().click();

      const formRemoveBtn = handle.page
        .locator('form')
        .getByRole('button', { name: /remover|excluir|limpar|apagar/i })
        .first();
      await expect(formRemoveBtn).toBeVisible({ timeout: 10_000 });
      await formRemoveBtn.click();

      await handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN).click();

      await expect
        .poll(async () => {
          const updated = await getIdbStudents(handle.page);
          return updated.find((s) => s.id === studentId)?.descriptors.length ?? 2;
        })
        .toBeLessThan(2);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-08][Tier 2] Captura com frame multi-face (multi-face.y4m) no cadastro é rejeitada e não polui descritores', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.MULTI_FACE_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_NAME)
        .fill('Multi Face Cadastro');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_ENROLLMENT)
        .fill('2026704');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_CLASS)
        .fill('6º Ano C');
      await handle.page
        .getByTestId(TEST_IDS.ALUNO_FORM_SHIFT)
        .selectOption('tarde');

      const captureBtn = handle.page.getByTestId(TEST_IDS.ALUNO_CAPTURE_FACE);
      await expect(captureBtn).toBeEnabled({ timeout: 25_000 });
      await captureBtn.click();

      await expect(handle.page.locator('main')).toContainText(
        /múltiplos rostos|mais de um|apenas um rosto|vários rostos/i,
        { timeout: 15_000 },
      );

      await handle.page.getByTestId(TEST_IDS.ALUNO_SAVE_BTN).click();
      await expect(
        handle.page.getByTestId(TEST_IDS.ALUNOS_LIST),
      ).toContainText('2026704');

      const students = await getIdbStudents(handle.page);
      expect(students).toHaveLength(1);
      expect(students[0]!.descriptors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-08][Tier 2] Reset de formulário após salvar aluno não vaza descritores para o próximo cadastro', async () => {
    const handle = await launchCameraContext({ noCamera: true });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Primeiro Com Foto',
        enrollment: '2026705',
        className: '5º Ano A',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await createStudentViaUi(handle.page, {
        name: 'Segundo Sem Foto',
        enrollment: '2026706',
        className: '5º Ano A',
        shift: 'manha',
      });

      const students = await getIdbStudents(handle.page);
      const first = students.find((s) => s.enrollment === '2026705')!;
      const second = students.find((s) => s.enrollment === '2026706')!;
      expect(first.descriptors).toHaveLength(1);
      expect(second.descriptors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-09: Deterministic Euclidean Face Matcher (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-09][Tier 2] Limiar restritivo (0.30 vs 0.55): rejeita distância ~0.45 em 0.30 e aceita em 0.55', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const realFaceA = await captureRealFaceADescriptor(handle.page);
      const perturbed = perturbDescriptor(realFaceA, 0.45);
      const student = makeSyntheticStudent({
        id: 'student-bva-045',
        name: 'Aluno Distancia 045',
        enrollment: '2026801',
        shift: 'manha',
        descriptors: [perturbed],
      });

      const payload = makeBackupPayloadV1({
        data: {
          students: [student],
          settings: { matchThreshold: 0.3 },
        },
      });
      await importBackupViaUi(handle.page, payload, 'replace');

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await expect(handle.page.locator('video').first()).toBeVisible({
        timeout: 20_000,
      });
      await handle.page.waitForTimeout(3_000);
      expect(await getIdbAttendances(handle.page)).toHaveLength(0);

      await navigateOpenRoute(handle.page, ROUTES.dados);
      await handle.page
        .getByTestId(TEST_IDS.DADOS_THRESHOLD_INPUT)
        .fill('0.55');
      await handle.page.getByTestId(TEST_IDS.DADOS_SAVE_SETTINGS).click();

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Aluno Distancia 045');

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.studentId).toBe('student-bva-045');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-09][Tier 2] Limiar permissivo (0.55 vs 0.80): rejeita distância ~0.68 em 0.55 e aceita em 0.80', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const realFaceA = await captureRealFaceADescriptor(handle.page);
      const perturbed = perturbDescriptor(realFaceA, 0.68);
      const student = makeSyntheticStudent({
        id: 'student-bva-068',
        name: 'Aluno Distancia 068',
        enrollment: '2026802',
        shift: 'manha',
        descriptors: [perturbed],
      });

      const payload = makeBackupPayloadV1({
        data: {
          students: [student],
          settings: { matchThreshold: 0.55 },
        },
      });
      await importBackupViaUi(handle.page, payload, 'replace');

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await expect(handle.page.locator('video').first()).toBeVisible({
        timeout: 20_000,
      });
      await handle.page.waitForTimeout(3_000);
      expect(await getIdbAttendances(handle.page)).toHaveLength(0);

      await navigateOpenRoute(handle.page, ROUTES.dados);
      await handle.page
        .getByTestId(TEST_IDS.DADOS_THRESHOLD_INPUT)
        .fill('0.80');
      await handle.page.getByTestId(TEST_IDS.DADOS_SAVE_SETTINGS).click();

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Aluno Distancia 068');

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.studentId).toBe('student-bva-068');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-09][Tier 2] Desempate determinístico por menor distância quando dois alunos estão dentro do limiar', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const realFaceA = await captureRealFaceADescriptor(handle.page);
      const studentFar = makeSyntheticStudent({
        id: 'student-far',
        name: 'Candidato Distante',
        enrollment: '2026803',
        shift: 'manha',
        descriptors: [perturbDescriptor(realFaceA, 0.4)],
      });
      const studentNear = makeSyntheticStudent({
        id: 'student-near',
        name: 'Candidato Proximo',
        enrollment: '2026804',
        shift: 'manha',
        descriptors: [perturbDescriptor(realFaceA, 0.15)],
      });

      const payload = makeBackupPayloadV1({
        data: {
          students: [studentFar, studentNear],
          settings: { matchThreshold: 0.55 },
        },
      });
      await importBackupViaUi(handle.page, payload, 'replace');

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Candidato Proximo');

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.studentId).toBe('student-near');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-09][Tier 2] BackupPayloadV1 com descritor sintético aleatório não gera falso positivo com face-a.y4m', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const synthetic = makeSyntheticStudent({
        id: 'student-random-42',
        name: 'Vetor Aleatorio 42',
        enrollment: '2026805',
        shift: 'manha',
        descriptors: [makeSyntheticDescriptor(42)],
      });
      const payload = makeBackupPayloadV1({
        data: {
          students: [synthetic],
          settings: { matchThreshold: 0.55 },
        },
      });

      await navigateOpenRoute(handle.page, ROUTES.dados);
      await importBackupViaUi(handle.page, payload, 'replace');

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

  test('[F-09][Tier 2] Persistência de matchThreshold após reload e proteção contra valores fora do intervalo', async () => {
    const handle = await launchCameraContext({ noCamera: true });
    try {
      await navigateOpenRoute(handle.page, ROUTES.dados);
      const thresholdInput = handle.page.getByTestId(
        TEST_IDS.DADOS_THRESHOLD_INPUT,
      );
      const saveBtn = handle.page.getByTestId(TEST_IDS.DADOS_SAVE_SETTINGS);

      await thresholdInput.fill('0.40');
      await saveBtn.click();

      await handle.page.reload({ waitUntil: 'domcontentloaded' });
      await expect(thresholdInput).toHaveValue(/0\.4/);
      const persistedSettings = await getIdbSettings(handle.page);
      expect(persistedSettings[0]?.matchThreshold).toBeCloseTo(0.4, 2);

      for (const invalidVal of ['-0.5', '2.5']) {
        await thresholdInput.fill(invalidVal);
        await saveBtn.click();
        const afterInvalid = await getIdbSettings(handle.page);
        expect(afterInvalid[0]?.matchThreshold).toBeCloseTo(0.4, 2);
      }
    } finally {
      await handle.cleanup();
    }
  });

  // ---------------------------------------------------------------------------
  // F-10: Recognition Edge-State Handling (BVA & Negative)
  // ---------------------------------------------------------------------------

  test('[F-10][Tier 2] Limite zero (0 alunos no banco): Portaria e Refeitório exibem fallback sem erro JS', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    const pageErrors: string[] = [];
    handle.page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      for (const route of [ROUTES.portaria, ROUTES.refeitorio]) {
        await navigateOpenRoute(handle.page, route);
        await expect(handle.page.locator('main')).toContainText(
          /nenhum aluno|sem biometria|cadastre|nenhuma biometria/i,
          { timeout: 20_000 },
        );
      }

      expect(await getIdbAttendances(handle.page)).toHaveLength(0);
      expect(await getIdbSnacks(handle.page)).toHaveLength(0);
      expect(pageErrors).toEqual([]);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-10][Tier 2] Todos os alunos têm 0 descritores: scanner não reconhece mas busca manual funciona', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      await createStudentViaUi(handle.page, {
        name: 'Sem Biometria Um',
        enrollment: '2026901',
        className: '3º Ano A',
        shift: 'manha',
      });
      await createStudentViaUi(handle.page, {
        name: 'Sem Biometria Dois',
        enrollment: '2026902',
        className: '3º Ano B',
        shift: 'manha',
      });

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('main')).toContainText(
        /nenhum aluno|sem biometria|cadastre|nenhuma biometria/i,
        { timeout: 20_000 },
      );

      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await searchAndSelectStudent(
        handle.page,
        'portaria',
        'Sem Biometria Um',
      );
      await handle.page.getByTestId(TEST_IDS.PORTARIA_SNACK_YES).click();
      await assertStatusBannerContains(
        handle.page,
        'portaria',
        /Sem Biometria Um/i,
      );

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.method).toBe('manual');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-10][Tier 2] Boundary de scanCooldownMs curto (500ms) vs longo (10000ms)', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      const realFaceA = await captureRealFaceADescriptor(handle.page);
      const student = makeSyntheticStudent({
        id: 'student-cooldown-bva',
        name: 'Aluno Cooldown BVA',
        enrollment: '2026903',
        shift: 'manha',
        descriptors: [realFaceA],
      });

      await importBackupViaUi(
        handle.page,
        makeBackupPayloadV1({
          data: {
            students: [student],
            settings: { scanCooldownMs: 10_000 },
          },
        }),
        'replace',
      );

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Aluno Cooldown BVA');

      await handle.page.waitForTimeout(2_000);
      expect(await getIdbAttendances(handle.page)).toHaveLength(1);

      await importBackupViaUi(
        handle.page,
        makeBackupPayloadV1({
          data: {
            students: [student],
            attendances: await getIdbAttendances(handle.page),
            snacks: await getIdbSnacks(handle.page),
            settings: { scanCooldownMs: 500 },
          },
        }),
        'replace',
      );

      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');

      await handle.page.waitForTimeout(1_000);
      await assertStatusBannerContains(
        handle.page,
        'portaria',
        /já registrad|já fez|Aluno Cooldown BVA/i,
      );
      expect(await getIdbAttendances(handle.page)).toHaveLength(1);
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-10][Tier 2] Transição na mesma sessão: 0 biometrias -> cadastrar aluno -> reconhecimento imediato', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.FACE_A_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.portaria);
      await expect(handle.page.locator('main')).toContainText(
        /nenhum aluno|sem biometria|cadastre|nenhuma biometria/i,
        { timeout: 20_000 },
      );

      await handle.page.getByTestId(TEST_IDS.NAV_ALUNOS).click();
      await createStudentViaUi(handle.page, {
        name: 'Cadastro Na Sessao',
        enrollment: '2026904',
        className: '5º Ano B',
        shift: 'manha',
        photoPath: FIXTURE_PATHS.FACE_A_PNG,
      });

      await handle.page.getByTestId(TEST_IDS.NAV_PORTARIA).click();
      await handle.page
        .getByTestId(TEST_IDS.PORTARIA_SHIFT_SELECT)
        .selectOption('manha');
      await waitForPortariaFaceCheckIn(handle.page, 'Cadastro Na Sessao');

      const attendances = await getIdbAttendances(handle.page);
      expect(attendances).toHaveLength(1);
      expect(attendances[0]!.studentNameSnapshot).toBe('Cadastro Na Sessao');
    } finally {
      await handle.cleanup();
    }
  });

  test('[F-10][Tier 2] Multi-face frame no Refeitório bloqueia baixa automática e preserva liberação manual', async () => {
    const handle = await launchCameraContext({
      y4mPath: FIXTURE_PATHS.MULTI_FACE_Y4M,
    });
    try {
      await navigateOpenRoute(handle.page, ROUTES.alunos);
      const today = await getLocalDateString(handle.page);
      const student = makeSyntheticStudent({
        id: 'student-multiface-refeitorio',
        name: 'Aluno Multi Refeitorio',
        enrollment: '2026905',
        shift: 'manha',
        descriptors: [makeSyntheticDescriptor(11)],
      });
      const snack: SnackRecord = {
        id: 'snack-multiface-1',
        studentId: student.id,
        studentNameSnapshot: student.name,
        studentEnrollmentSnapshot: student.enrollment,
        studentClassSnapshot: student.className,
        studentShiftSnapshot: student.shift,
        date: today,
        shift: 'manha',
        status: 'requested',
        requestedAt: `${today}T10:00:00.000Z`,
        isExceptional: false,
        updatedAt: `${today}T10:00:00.000Z`,
      };

      await importBackupViaUi(
        handle.page,
        makeBackupPayloadV1({
          data: {
            students: [student],
            snacks: [snack],
          },
        }),
        'replace',
      );

      await navigateOpenRoute(handle.page, ROUTES.refeitorio);
      await handle.page
        .getByTestId(TEST_IDS.REFEITORIO_SHIFT_SELECT)
        .selectOption('manha');

      await expect(handle.page.locator('main')).toContainText(
        /múltiplos rostos|mais de um|apenas um rosto|vários rostos/i,
        { timeout: 25_000 },
      );

      const snacksBeforeManual = await getIdbSnacks(handle.page);
      expect(snacksBeforeManual[0]!.status).toBe('requested');

      await searchAndSelectStudent(
        handle.page,
        'refeitorio',
        'Aluno Multi Refeitorio',
      );
      await handle.page.getByTestId(TEST_IDS.REFEITORIO_CONFIRM_PICKUP).click();
      await assertStatusBannerContains(
        handle.page,
        'refeitorio',
        /Aluno Multi Refeitorio/i,
      );

      const snacksAfterManual = await getIdbSnacks(handle.page);
      expect(snacksAfterManual[0]!.status).toBe('delivered');
      expect(snacksAfterManual[0]!.deliveryMethod).toBe('manual');
    } finally {
      await handle.cleanup();
    }
  });
});
