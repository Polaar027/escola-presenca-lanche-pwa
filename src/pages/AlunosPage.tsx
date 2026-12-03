import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type MouseEvent,
} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  Power,
  Search,
  ScanFace,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import {
  CameraScanner,
  type FaceExtractedOkResult,
} from '../components/CameraScanner';
import {
  TEST_IDS,
  type FaceExtractionResult,
  type StudentListFilter,
} from '../domain/contracts';
import { filterStudents } from '../domain/search';
import {
  SHIFT_LABELS,
  type Shift,
  type ShiftFilter,
  type Student,
} from '../domain/types';
import { faceEngine } from '../services/face/faceEngine';
import { schoolService } from '../services/schoolService';

type ActiveFilterOption = 'todos' | 'ativos' | 'inativos';
type BiometricFilterOption = 'todos' | 'com' | 'sem';

interface FormFeedback {
  tone: 'success' | 'warning' | 'error' | 'info';
  message: string;
}

function loadImageElementFromFile(file: File): Promise<HTMLImageElement> {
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
      reject(
        new Error(
          'Arquivo de imagem inválido ou corrompido. Não foi possível carregar a foto.',
        ),
      );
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
        reject(new Error('Erro ao ler o arquivo de imagem enviado.'));
      };
      reader.readAsDataURL(file);
      return;
    }

    reject(new Error('Leitura de imagem não suportada neste navegador.'));
  });
}

export function AlunosPage() {
  const photoUploadId = useId();

  // Roster state
  const [allStudents, setAllStudents] = useState<Student[]>([]);
  const [isLoadingList, setIsLoadingList] = useState<boolean>(true);

  // Filter state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [shiftFilter, setShiftFilter] = useState<ShiftFilter>('todos');
  const [classFilter, setClassFilter] = useState<string>('');
  const [activeFilter, setActiveFilter] =
    useState<ActiveFilterOption>('todos');
  const [biometricFilter, setBiometricFilter] =
    useState<BiometricFilterOption>('todos');

  // Form state
  const [editingStudentId, setEditingStudentId] = useState<string | null>(null);
  const [name, setName] = useState<string>('');
  const [enrollment, setEnrollment] = useState<string>('');
  const [className, setClassName] = useState<string>('');
  const [shift, setShift] = useState<Shift>('manha');
  const [descriptors, setDescriptors] = useState<number[][]>([]);
  const [photoDataUrl, setPhotoDataUrl] = useState<string | undefined>(
    undefined,
  );

  // Synchronous refs so rapid capture/upload -> save clicks always read latest vectors
  const descriptorsRef = useRef<number[][]>([]);
  const photoDataUrlRef = useRef<string | undefined>(undefined);
  const activeExtractionPromiseRef = useRef<Promise<void> | null>(null);
  const cameraCaptureResolveRef = useRef<(() => void) | null>(null);

  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isExtractingFace, setIsExtractingFace] = useState<boolean>(false);
  const [isExtractingPhoto, setIsExtractingPhoto] = useState<boolean>(false);
  const [formFeedback, setFormFeedback] = useState<FormFeedback | null>(null);

  const loadStudents = useCallback(async () => {
    try {
      const list = await schoolService.listStudents();
      setAllStudents(list);
    } catch {
      // Keep current list on transient error
    } finally {
      setIsLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadStudents();
  }, [loadStudents]);

  useEffect(() => {
    const unsubscribe = schoolService.subscribe?.(() => {
      void loadStudents();
    });
    return () => {
      unsubscribe?.();
    };
  }, [loadStudents]);

  const distinctClasses = useMemo(() => {
    const set = new Set<string>();
    for (const st of allStudents) {
      const trimmed = st.className.trim();
      if (trimmed) {
        set.add(trimmed);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [allStudents]);

  const filteredStudents = useMemo(() => {
    const filter: StudentListFilter = {
      query: searchQuery,
      shift: shiftFilter,
      ...(classFilter ? { className: classFilter } : {}),
      ...(activeFilter === 'ativos'
        ? { active: true }
        : activeFilter === 'inativos'
          ? { active: false }
          : {}),
      ...(biometricFilter === 'com'
        ? { hasBiometrics: true }
        : biometricFilter === 'sem'
          ? { hasBiometrics: false }
          : {}),
    };
    return filterStudents(allStudents, filter);
  }, [
    allStudents,
    searchQuery,
    shiftFilter,
    classFilter,
    activeFilter,
    biometricFilter,
  ]);

  const resetForm = useCallback(() => {
    setEditingStudentId(null);
    setName('');
    setEnrollment('');
    setClassName('');
    setShift('manha');
    descriptorsRef.current = [];
    photoDataUrlRef.current = undefined;
    setDescriptors([]);
    setPhotoDataUrl(undefined);
  }, []);

  const finishCameraCaptureLock = useCallback(() => {
    if (cameraCaptureResolveRef.current) {
      cameraCaptureResolveRef.current();
      cameraCaptureResolveRef.current = null;
    }
    activeExtractionPromiseRef.current = null;
    setIsExtractingFace(false);
  }, []);

  const handleScannerWrapperClickCapture = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const captureBtn = target?.closest(
        `[data-testid="${TEST_IDS.alunos.captureFace}"]`,
      ) as HTMLButtonElement | null;
      if (captureBtn && !captureBtn.disabled) {
        setIsExtractingFace(true);
        const promise = new Promise<void>((resolve) => {
          cameraCaptureResolveRef.current = resolve;
        });
        activeExtractionPromiseRef.current = promise;
      }
    },
    [],
  );

  const handleCameraFaceExtracted = useCallback(
    (result: FaceExtractedOkResult) => {
      const copy = Array.from(result.descriptor);
      const next = [...descriptorsRef.current, copy];
      descriptorsRef.current = next;
      setDescriptors(next);

      if (result.thumbnailDataUrl) {
        photoDataUrlRef.current = result.thumbnailDataUrl;
        setPhotoDataUrl(result.thumbnailDataUrl);
      }

      setFormFeedback({
        tone: 'success',
        message: `Amostra facial #${next.length} capturada com sucesso pela câmera.`,
      });
      finishCameraCaptureLock();
    },
    [finishCameraCaptureLock],
  );

  const handleCameraExtractionStatus = useCallback(
    (result: FaceExtractionResult) => {
      if (result.status === 'ok') {
        return;
      }

      if (result.status === 'no_face') {
        setFormFeedback({
          tone: 'warning',
          message:
            result.message ??
            'Nenhum rosto foi possível detectar no quadro da câmera.',
        });
      } else if (result.status === 'multiple_faces') {
        setFormFeedback({
          tone: 'warning',
          message:
            result.message ??
            'Múltiplos rostos detectados. Posicione apenas um rosto por vez.',
        });
      } else {
        setFormFeedback({
          tone: 'error',
          message:
            result.message ?? 'Não foi possível extrair a biometria facial.',
        });
      }

      finishCameraCaptureLock();
    },
    [finishCameraCaptureLock],
  );

  const handlePhotoUpload = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.currentTarget.files?.[0];
      event.currentTarget.value = '';
      if (!file) {
        return;
      }

      setIsExtractingPhoto(true);
      setFormFeedback({
        tone: 'info',
        message: 'Processando imagem enviada...',
      });

      const task = (async () => {
        try {
          if (!faceEngine.isReady()) {
            await faceEngine.loadModels('/models');
          }
          const img = await loadImageElementFromFile(file);
          const result = await faceEngine.detectAndExtract(img);

          if (result.status === 'ok' && Array.isArray(result.descriptor)) {
            const copy = Array.from(result.descriptor);
            const next = [...descriptorsRef.current, copy];
            descriptorsRef.current = next;
            setDescriptors(next);

            if (result.thumbnailDataUrl) {
              photoDataUrlRef.current = result.thumbnailDataUrl;
              setPhotoDataUrl(result.thumbnailDataUrl);
            }

            setFormFeedback({
              tone: 'success',
              message: `Amostra facial #${next.length} extraída da foto enviada.`,
            });
          } else if (result.status === 'no_face') {
            setFormFeedback({
              tone: 'warning',
              message:
                result.message ??
                'Nenhum rosto encontrado na imagem enviada.',
            });
          } else if (result.status === 'multiple_faces') {
            setFormFeedback({
              tone: 'warning',
              message:
                result.message ??
                'Mais de um rosto detectado na foto. Envie foto com apenas um rosto.',
            });
          } else {
            setFormFeedback({
              tone: 'error',
              message:
                result.message ??
                'Erro ao extrair biometria da imagem enviada.',
            });
          }
        } catch (err) {
          setFormFeedback({
            tone: 'error',
            message:
              err instanceof Error
                ? err.message
                : 'Erro ao processar arquivo de imagem inválido.',
          });
        } finally {
          activeExtractionPromiseRef.current = null;
          setIsExtractingPhoto(false);
        }
      })();

      activeExtractionPromiseRef.current = task;
      await task;
    },
    [],
  );

  const handleRemoveDescriptor = useCallback((indexToRemove: number) => {
    const next = descriptorsRef.current.filter(
      (_, idx) => idx !== indexToRemove,
    );
    descriptorsRef.current = next;
    setDescriptors(next);
    if (next.length === 0) {
      photoDataUrlRef.current = undefined;
      setPhotoDataUrl(undefined);
    }
    setFormFeedback({
      tone: 'info',
      message: `Amostra biométrica #${indexToRemove + 1} removida.`,
    });
  }, []);

  const handleStartEdit = useCallback((student: Student) => {
    setEditingStudentId(student.id);
    setName(student.name);
    setEnrollment(student.enrollment);
    setClassName(student.className);
    setShift(student.shift);
    const clonedDescriptors = student.descriptors.map((d) => Array.from(d));
    descriptorsRef.current = clonedDescriptors;
    photoDataUrlRef.current = student.photoDataUrl;
    setDescriptors(clonedDescriptors);
    setPhotoDataUrl(student.photoDataUrl);
    setFormFeedback({
      tone: 'info',
      message: `Editando cadastro de ${student.name} (${student.enrollment}).`,
    });
  }, []);

  const handleCancelEdit = useCallback(() => {
    resetForm();
    setFormFeedback(null);
  }, [resetForm]);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (isSaving) {
        return;
      }

      setIsSaving(true);
      try {
        if (activeExtractionPromiseRef.current) {
          await activeExtractionPromiseRef.current;
        }

        const currentDescriptors = descriptorsRef.current.map((d) =>
          Array.from(d),
        );
        const currentPhoto = photoDataUrlRef.current;

        if (editingStudentId) {
          const updated = await schoolService.updateStudent(editingStudentId, {
            name,
            enrollment,
            className,
            shift,
            descriptors: currentDescriptors,
            photoDataUrl: currentPhoto ?? '',
          });
          resetForm();
          setFormFeedback({
            tone: 'success',
            message: `Aluno "${updated.name}" (${updated.enrollment}) atualizado com sucesso.`,
          });
        } else {
          const created = await schoolService.createStudent({
            name,
            enrollment,
            className,
            shift,
            descriptors: currentDescriptors,
            ...(currentPhoto ? { photoDataUrl: currentPhoto } : {}),
          });
          resetForm();
          setFormFeedback({
            tone: 'success',
            message: `Aluno "${created.name}" (${created.enrollment}) cadastrado com sucesso.`,
          });
        }

        await loadStudents();
      } catch (err) {
        setFormFeedback({
          tone: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Erro ao salvar cadastro do aluno.',
        });
      } finally {
        setIsSaving(false);
      }
    },
    [
      isSaving,
      editingStudentId,
      name,
      enrollment,
      className,
      shift,
      resetForm,
      loadStudents,
    ],
  );

  const handleToggleActive = useCallback(
    async (student: Student) => {
      try {
        await schoolService.updateStudent(student.id, {
          active: !student.active,
        });
        await loadStudents();
      } catch (err) {
        setFormFeedback({
          tone: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Não foi possível alterar o status do aluno.',
        });
      }
    },
    [loadStudents],
  );

  const handleDelete = useCallback(
    async (student: Student) => {
      try {
        await schoolService.deleteStudent(student.id);
        if (editingStudentId === student.id) {
          resetForm();
        }
        await loadStudents();
      } catch (err) {
        setFormFeedback({
          tone: 'error',
          message:
            err instanceof Error
              ? err.message
              : 'Não foi possível excluir o aluno.',
        });
      }
    },
    [editingStudentId, resetForm, loadStudents],
  );

  const isFormBusy = isSaving || isExtractingFace || isExtractingPhoto;

  return (
    <div className="space-y-6">
      {/* Student Create / Edit Form */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F3F6EF] px-4 py-2.5 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-[#141812] uppercase">
              01 · FICHA CADASTRAL
            </span>
            <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
              ENROLLMENT &amp; VETORIZAÇÃO 128-D
            </span>
          </div>
          <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
            ARMAZENAMENTO LOCAL
          </span>
        </div>

        <div className="p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]">
                <UserPlus className="h-5 w-5 shrink-0" aria-hidden="true" />
              </div>
              <h2 className="text-lg font-black tracking-tight text-[#141812] sm:text-xl">
                {editingStudentId
                  ? 'Editar Cadastro de Aluno'
                  : 'Cadastro de Alunos'}
              </h2>
            </div>

            {editingStudentId && (
              <button
                type="button"
                onClick={handleCancelEdit}
                className="nb-mono inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-xs font-bold text-[#141812] uppercase hover:bg-[#E4E9DF]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
                <span>Cancelar edição</span>
              </button>
            )}
          </div>

          <form
            onSubmit={(e) => void handleSubmit(e)}
            noValidate
            className="mt-5 space-y-5"
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="aluno-form-name"
                  className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  NOME COMPLETO *
                </label>
                <input
                  id="aluno-form-name"
                  type="text"
                  required
                  data-testid={TEST_IDS.alunos.formName}
                  placeholder="Ex.: Maria Eduarda Silva"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-medium text-[#141812] placeholder:text-[#525B4E]/70 focus:bg-[#FBFDF9] focus:outline-2 focus:outline-[#141812]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="aluno-form-enrollment"
                  className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  MATRÍCULA ESCOLAR *
                </label>
                <input
                  id="aluno-form-enrollment"
                  type="text"
                  required
                  data-testid={TEST_IDS.alunos.formEnrollment}
                  placeholder="Ex.: 2026-101"
                  value={enrollment}
                  onChange={(e) => setEnrollment(e.target.value)}
                  className="nb-mono min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-bold text-[#141812] placeholder:text-[#525B4E]/70 focus:bg-[#FBFDF9] focus:outline-2 focus:outline-[#141812]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="aluno-form-class"
                  className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  TURMA / SÉRIE *
                </label>
                <input
                  id="aluno-form-class"
                  type="text"
                  data-testid={TEST_IDS.alunos.formClass}
                  placeholder="Ex.: 5º Ano A"
                  value={className}
                  onChange={(e) => setClassName(e.target.value)}
                  className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-sm font-medium text-[#141812] placeholder:text-[#525B4E]/70 focus:bg-[#FBFDF9] focus:outline-2 focus:outline-[#141812]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="aluno-form-shift"
                  className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase"
                >
                  TURNO OPERACIONAL *
                </label>
                <select
                  id="aluno-form-shift"
                  data-testid={TEST_IDS.alunos.formShift}
                  value={shift}
                  onChange={(e) => setShift(e.target.value as Shift)}
                  className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
                >
                  <option value="manha">{SHIFT_LABELS.manha}</option>
                  <option value="tarde">{SHIFT_LABELS.tarde}</option>
                  <option value="integral">{SHIFT_LABELS.integral}</option>
                </select>
              </div>
            </div>

            {/* Biometric Enrollment Section */}
            <div className="rounded-xl border-[1.5px] border-[#1C211A] bg-[#F3F6EF] p-3.5 sm:p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#D2DBD0] pb-3">
                <div className="flex items-center gap-2">
                  <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#EFF7D4] px-1.5 py-0.5 text-[10px] font-bold text-[#141812] uppercase">
                    BIOMETRIA
                  </span>
                  <ScanFace
                    className="h-4 w-4 shrink-0 text-[#141812]"
                    aria-hidden="true"
                  />
                  <span className="text-sm font-bold text-[#141812]">
                    Referência Biométrica Facial (Opcional —{' '}
                    <span className="nb-mono">{descriptors.length}</span>{' '}
                    amostra(s))
                  </span>
                </div>

                <label
                  htmlFor={photoUploadId}
                  className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3.5 py-2 text-xs font-extrabold text-[#141812] shadow-[0_1px_0_#1C211A] transition-colors hover:bg-[#EFF7D4]"
                >
                  <Upload className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Enviar foto do rosto</span>
                  <input
                    id={photoUploadId}
                    type="file"
                    accept="image/*"
                    data-testid={TEST_IDS.alunos.uploadPhoto}
                    onChange={(e) => void handlePhotoUpload(e)}
                    className="sr-only"
                  />
                </label>
              </div>

              <div onClickCapture={handleScannerWrapperClickCapture}>
                <CameraScanner
                  autoScan={false}
                  allowManualCapture={true}
                  allowPhotoUpload={false}
                  captureButtonTestId={TEST_IDS.alunos.captureFace}
                  captureButtonLabel="Capturar rosto"
                  onFaceExtracted={handleCameraFaceExtracted}
                  onExtractionStatus={handleCameraExtractionStatus}
                />
              </div>

              {/* Enrolled biometric samples list */}
              {descriptors.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#D2DBD0] pt-3">
                  {photoDataUrl && (
                    <img
                      src={photoDataUrl}
                      alt="Miniatura facial do aluno"
                      className="h-11 w-11 rounded-lg border-[1.5px] border-[#1C211A] object-cover"
                    />
                  )}
                  {descriptors.map((_, idx) => (
                    <div
                      key={`sample-${idx + 1}`}
                      className="nb-mono inline-flex items-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#EFF7D4] px-2.5 py-1 text-xs font-bold text-[#141812]"
                    >
                      <span>Amostra #{idx + 1} (128-d)</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveDescriptor(idx)}
                        aria-label={`Remover amostra ${idx + 1}`}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded border border-[#1C211A] bg-white px-2 py-0.5 text-[11px] font-bold text-[#991B1B] hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Remover</span>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {formFeedback && (
              <div
                role={formFeedback.tone === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                className={`flex items-center gap-2 rounded-lg border-[1.5px] px-3.5 py-2.5 text-sm font-bold ${
                  formFeedback.tone === 'success'
                    ? 'border-[#141812] bg-[#EFF7D4] text-[#141812]'
                    : formFeedback.tone === 'warning'
                      ? 'border-[#92400E] bg-[#FEF3C7] text-[#78350F]'
                      : formFeedback.tone === 'error'
                        ? 'border-[#991B1B] bg-rose-50 text-[#7F1D1D]'
                        : 'border-[#1C211A] bg-[#F3F6EF] text-[#141812]'
                }`}
              >
                {formFeedback.tone === 'success' ? (
                  <CheckCircle2
                    className="h-4 w-4 shrink-0 text-[#141812]"
                    aria-hidden="true"
                  />
                ) : (
                  <AlertCircle
                    className="h-4 w-4 shrink-0"
                    aria-hidden="true"
                  />
                )}
                <span>{formFeedback.message}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[#D2DBD0] pt-3">
              <button
                type="submit"
                data-testid={TEST_IDS.alunos.saveBtn}
                disabled={isFormBusy}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border-[1.5px] border-[#141812] bg-[#BCE34A] px-5 py-2.5 text-sm font-extrabold text-[#141812] shadow-[0_1px_0_#141812] transition-colors hover:bg-[#AEE026] disabled:cursor-not-allowed disabled:border-[#C9D2C5] disabled:bg-[#E4E9DF] disabled:text-[#525B4E] disabled:shadow-none sm:w-auto"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {editingStudentId ? 'Salvar Alterações' : 'Salvar Aluno'}
                </span>
              </button>
            </div>
          </form>
        </div>
      </section>

      {/* Student Roster & Filters */}
      <section className="overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white shadow-[0_2px_0_#1C211A]">
        <div className="flex flex-col gap-3 border-b border-[#D2DBD0] bg-[#F3F6EF] p-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-[1.5px] border-[#1C211A] bg-white text-[#141812]">
              <Users className="h-5 w-5 shrink-0" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="nb-mono rounded border border-[#141812] bg-[#BCE34A] px-1.5 py-0.5 text-[10px] font-bold text-[#141812] uppercase">
                  02 · MATRIZ
                </span>
                <h3 className="text-base font-extrabold tracking-tight text-[#141812]">
                  Alunos Cadastrados
                </h3>
              </div>
              <p className="nb-mono mt-0.5 text-[11px] font-semibold text-[#525B4E]">
                Exibindo {filteredStudents.length} de {allStudents.length}{' '}
                aluno(s)
              </p>
            </div>
          </div>
        </div>

        <div className="p-4 sm:p-6">
          {/* Search & Filter Controls */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="relative sm:col-span-2 lg:col-span-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#525B4E]"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Buscar alunos por nome ou matrícula"
                placeholder="Buscar por nome ou matrícula..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-white pr-3 pl-9 text-sm font-medium text-[#141812] placeholder:text-[#525B4E] focus:outline-2 focus:outline-[#141812]"
              />
            </div>

            <select
              aria-label="Filtrar por turno"
              value={shiftFilter}
              onChange={(e) => setShiftFilter(e.target.value as ShiftFilter)}
              className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
            >
              <option value="todos">Todos os turnos</option>
              <option value="manha">Manhã</option>
              <option value="tarde">Tarde</option>
              <option value="integral">Integral</option>
            </select>

            <select
              aria-label="Filtrar por turma"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
            >
              <option value="">Todas as turmas</option>
              {distinctClasses.map((cls) => (
                <option key={cls} value={cls}>
                  {cls}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por status ativo ou inativo"
              value={activeFilter}
              onChange={(e) =>
                setActiveFilter(e.target.value as ActiveFilterOption)
              }
              className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
            >
              <option value="todos">Todos (Ativos e Inativos)</option>
              <option value="ativos">Ativos</option>
              <option value="inativos">Inativos</option>
            </select>

            <select
              aria-label="Filtrar por biometria facial"
              value={biometricFilter}
              onChange={(e) =>
                setBiometricFilter(e.target.value as BiometricFilterOption)
              }
              className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#F3F6EF] px-3 py-2 text-sm font-bold text-[#141812] focus:bg-white focus:outline-2 focus:outline-[#141812]"
            >
              <option value="todos">Todas as biometrias</option>
              <option value="com">Com biometria cadastrada</option>
              <option value="sem">Sem biometria</option>
            </select>
          </div>

          {/* Students List */}
          <div
            data-testid={TEST_IDS.alunos.list}
            className="mt-4 overflow-hidden rounded-xl border-[1.5px] border-[#1C211A] bg-white divide-y divide-[#D2DBD0]"
          >
            {isLoadingList ? (
              <p className="nb-mono py-8 text-center text-xs font-bold tracking-wider text-[#525B4E] uppercase">
                Carregando alunos cadastrados...
              </p>
            ) : filteredStudents.length === 0 ? (
              <div className="bg-[#F3F6EF]/60 p-6 text-center">
                <p className="text-sm font-semibold text-[#525B4E]">
                  Nenhum aluno encontrado.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[#D2DBD0]">
                {filteredStudents.map((student) => (
                  <li
                    key={student.id}
                    data-testid={`aluno-item-${student.id}`}
                    className="flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-[#F3F6EF]/60 sm:flex-row sm:items-center sm:justify-between"
                  >
                    {/* Student details container (no <button> inside so ancestor XPath resolves to <li>) */}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-[#141812] break-words">
                          {student.name}
                        </span>
                        <span className="nb-mono inline-flex items-center rounded border border-[#C9D2C5] bg-[#F3F6EF] px-2 py-0.5 text-xs font-bold text-[#141812]">
                          {student.enrollment}
                        </span>
                        {student.className && (
                          <span className="nb-mono inline-flex items-center rounded border border-[#C9D2C5] bg-white px-2 py-0.5 text-xs font-bold text-[#525B4E]">
                            {student.className}
                          </span>
                        )}
                        <span className="nb-mono inline-flex items-center rounded border border-[#141812] bg-[#EFF7D4] px-2 py-0.5 text-[11px] font-bold text-[#141812] uppercase">
                          {SHIFT_LABELS[student.shift]}
                        </span>
                        <span
                          className={`nb-mono inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            student.active
                              ? 'border border-[#141812] bg-[#EFF7D4] text-[#141812]'
                              : 'border border-[#C9D2C5] bg-[#E4E9DF] text-[#525B4E]'
                          }`}
                        >
                          {student.active ? 'Ativo' : 'Inativo'}
                        </span>
                        <span
                          className={`nb-mono inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                            student.descriptors.length > 0
                              ? 'border-[1.5px] border-[#141812] bg-[#BCE34A] text-[#141812] shadow-[0_1px_0_#141812]'
                              : 'border border-[#C9D2C5] bg-[#F3F6EF] text-[#525B4E]'
                          }`}
                        >
                          {student.descriptors.length > 0
                            ? `Com biometria (${student.descriptors.length})`
                            : 'Sem biometria (0)'}
                        </span>
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleStartEdit(student)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border-[1.5px] border-[#1C211A] bg-white px-3 py-2 text-xs font-extrabold text-[#141812] shadow-[0_1px_0_#1C211A] transition-colors hover:bg-[#F3F6EF]"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Editar</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleToggleActive(student)}
                        className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border-[1.5px] px-3 py-2 text-xs font-extrabold shadow-[0_1px_0_#1C211A] transition-colors ${
                          student.active
                            ? 'border-[#92400E] bg-[#FEF3C7] text-[#78350F] hover:bg-amber-200/70'
                            : 'border-[#141812] bg-[#BCE34A] text-[#141812] hover:bg-[#AEE026]'
                        }`}
                      >
                        <Power className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{student.active ? 'Desativar' : 'Ativar'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDelete(student)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border-[1.5px] border-[#991B1B] bg-rose-50 px-3 py-2 text-xs font-extrabold text-[#7F1D1D] shadow-[0_1px_0_#991B1B] transition-colors hover:bg-rose-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Excluir</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

export default AlunosPage;
