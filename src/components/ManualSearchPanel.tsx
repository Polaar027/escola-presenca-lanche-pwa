import { useEffect, useId, useMemo, useState } from 'react';
import { Search, UserCheck, X } from 'lucide-react';
import { normalizeEnrollment, normalizeText } from '../domain/dateShift';
import { searchStudentsList } from '../domain/search';
import { SHIFT_LABELS, type Student } from '../domain/types';
import { schoolService } from '../services/schoolService';

export interface ManualSearchPanelProps {
  inputTestId: string;
  resultsTestId: string;
  students?: readonly Student[];
  selectedStudentId?: string | null;
  onSelectStudent: (student: Student) => void | Promise<void>;
  label?: string;
  placeholder?: string;
  helperText?: string;
  maxResults?: number;
  className?: string;
}

export function ManualSearchPanel({
  inputTestId,
  resultsTestId,
  students,
  selectedStudentId = null,
  onSelectStudent,
  label = 'Busca manual (contingência por nome ou matrícula)',
  placeholder = 'Digite o nome ou a matrícula do aluno...',
  helperText = 'Digite o nome ou matrícula para localizar alunos ativos sem câmera.',
  maxResults = 20,
  className = '',
}: ManualSearchPanelProps) {
  const inputId = useId();
  const [query, setQuery] = useState('');
  const [fallbackStudents, setFallbackStudents] = useState<Student[]>([]);

  useEffect(() => {
    if (students !== undefined) {
      return;
    }

    let cancelled = false;

    const loadAll = async () => {
      try {
        const list = await schoolService.listStudents({ active: true });
        if (!cancelled) {
          setFallbackStudents(list);
        }
      } catch {
        if (!cancelled) {
          setFallbackStudents([]);
        }
      }
    };

    void loadAll();
    const unsubscribe = schoolService.subscribe?.(() => {
      void loadAll();
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [students]);

  const sourceStudents = students ?? fallbackStudents;

  const hasValidQuery = useMemo(() => {
    return normalizeText(query) !== '' || normalizeEnrollment(query) !== '';
  }, [query]);

  const matchedStudents = useMemo(() => {
    if (!hasValidQuery) {
      return [];
    }
    return searchStudentsList(sourceStudents, query, {
      activeOnly: true,
      limit: maxResults,
    });
  }, [hasValidQuery, sourceStudents, query, maxResults]);

  const handleClearQuery = () => {
    setQuery('');
  };

  return (
    <section
      aria-label="Busca manual de aluno"
      className={`w-full max-w-full rounded-xl border-[1.5px] border-[#1C211A] bg-white p-3.5 shadow-[0_2px_0_rgba(20,24,18,0.08)] sm:p-4 ${className}`.trim()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="nb-mono text-[10px] font-bold tracking-wider text-[#525B4E] uppercase">
          CONTINGÊNCIA MANUAL · BUSCA NOMINAL / MATRÍCULA
        </span>
        <span className="nb-mono rounded border border-[#C9D2C5] bg-[#F3F6EF] px-1.5 py-0.5 text-[10px] font-bold text-[#141812]">
          02
        </span>
      </div>

      <div className="space-y-2">
        <label
          htmlFor={inputId}
          className="block text-sm font-extrabold tracking-tight text-[#141812]"
        >
          {label}
        </label>

        <div className="relative flex w-full items-center">
          <Search
            className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#525B4E]"
            aria-hidden="true"
          />
          <input
            id={inputId}
            type="search"
            data-testid={inputTestId}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            autoComplete="off"
            className="min-h-[44px] w-full rounded-lg border-[1.5px] border-[#1C211A] bg-[#FBFDF9] py-2 pr-11 pl-10 text-sm font-medium text-[#141812] placeholder:text-[#717A6C] focus:bg-white focus:outline-2 focus:outline-offset-0 focus:outline-[#141812]"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={handleClearQuery}
              aria-label="Limpar busca"
              className="absolute right-1 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-[#525B4E] hover:bg-[#E4E9DF] hover:text-[#141812]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div
        data-testid={resultsTestId}
        aria-live="polite"
        className="mt-3 w-full max-w-full"
      >
        {!hasValidQuery ? (
          <p className="rounded-lg border border-dashed border-[#BFC9BB] bg-[#F3F6EF] px-3 py-2.5 text-xs font-medium text-[#4A5246]">
            {helperText}
          </p>
        ) : matchedStudents.length === 0 ? (
          <p className="rounded-lg border border-[#C9D2C5] bg-[#F3F6EF] px-3 py-3 text-sm font-semibold text-[#4A5246]">
            Nenhum aluno encontrado para a busca informada.
          </p>
        ) : (
          <ul
            role="listbox"
            aria-label="Resultados da busca de alunos"
            className="max-h-72 divide-y divide-[#D2DBD0] overflow-y-auto rounded-lg border-[1.5px] border-[#1C211A] bg-white"
          >
            {matchedStudents.map((student) => {
              const isSelected = selectedStudentId === student.id;
              return (
                <li key={student.id} className="w-full">
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      void onSelectStudent(student);
                    }}
                    className={`flex min-h-[52px] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#141812] ${
                      isSelected
                        ? 'bg-[#EFF7D4] text-[#141812]'
                        : 'bg-white text-[#141812] hover:bg-[#F3F6EF]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-extrabold tracking-tight">
                        {student.name}
                      </p>
                      <p className="nb-mono mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-medium text-[#4A5246]">
                        <span>Matrícula: {student.enrollment}</span>
                        <span aria-hidden="true">·</span>
                        <span>Turma: {student.className}</span>
                        <span aria-hidden="true">·</span>
                        <span>Turno: {SHIFT_LABELS[student.shift]}</span>
                      </p>
                    </div>

                    <span className="nb-mono inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-full border border-[#141812] bg-[#BCE34A] px-3 py-1 text-[11px] font-bold text-[#141812]">
                      <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Selecionar</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
