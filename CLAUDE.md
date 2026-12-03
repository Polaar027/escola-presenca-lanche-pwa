# CLAUDE.md — Guia de Engenharia de Contexto (`escola-presenca-lanche-pwa`)

Aplicação web progressiva (PWA) 100% client-side e offline-first em Português do Brasil (`pt-BR`) para controle diário de **Presença (Portaria)**, **Retirada de Lanches (Refeitório)** e **Gestão Central (Cozinha, Alunos e Dados)** com reconhecimento facial local, contingência manual e sincronização local zero-nuvem (LGPD).

A arquitetura é dividida em dois ambientes desacoplados no mesmo PWA:
- **App Operacional (`AppShell`)** — focado em celulares e totens de campo: `/portaria`, `/refeitorio`, `/configuracoes`.
- **Dashboard Central (`DashboardShell`)** — focado no computador central da escola / cozinha / secretaria: `/dashboard/cozinha`, `/dashboard/alunos`, `/dashboard/dados` (com redirecionamentos de compatibilidade a partir de `/cozinha`, `/alunos` e `/dados`).

Consulte a especificação funcional detalhada em [`docs/SPEC.md`](docs/SPEC.md) e o mapa completo de módulos em [`docs/PROJECT_MAP.md`](docs/PROJECT_MAP.md).

---

## 1. Stack Tecnológica Real

- **Frontend & UI:** React 19 (`react`, `react-dom`), TypeScript 5 (`strict: true`), React Router v7 (`react-router-dom`), Vite 7 (`vite`), Tailwind CSS v4 (`tailwindcss`, `@tailwindcss/vite`), ícones `lucide-react`.
- **PWA & Offline:** `vite-plugin-pwa` (Workbox `generateSW`, `registerType: 'autoUpdate'`, limite de precache de `12 * 1024 * 1024` bytes para incluir os modelos neurais locais em `public/models/`).
- **Reconhecimento Facial Client-Side:** `@vladmandic/face-api` executando inteiramente no navegador sobre WebGL (com fallback automático para CPU) utilizando pesos quantizados locais servidos de `/models` (`tiny_face_detector`, `face_landmark_68_tiny`, `face_recognition` — descritores faciais de 128 dimensões).
- **Persistência Local & Sincronização Zero-Nuvem:**
  - IndexedDB nativo encapsulado com `idb` (banco `escola_presenca_lanche_db`, versão `1`) + sincronização reativa entre abas via `BroadcastChannel` (`escola-presenca-lanche-sync`).
  - **Backup & Transferência Criptografada (AES-256-GCM):** exportação/importação validada em JSON (`BackupPayloadV1`) com opção de criptografia local via Web Crypto API (`src/services/crypto/localTransferCrypto.ts`, AES-256-GCM + PBKDF2-SHA256) gerando pacotes `.escola.json`.
  - **Sincronização P2P na Rede Local (WebRTC LAN):** troca direta via `RTCDataChannel` sem servidores STUN/TURN ou sinalização externa (`src/services/sync/p2pLocalSync.ts`, `iceServers: []`), pareando o Dashboard Central (`/dashboard/dados`) com celulares operacionais (`/configuracoes`).
  - **Relatório Docente LGPD (Sem Biometria):** exportação de presenças em CSV e JSON no Dashboard (`/dashboard/dados`) contendo apenas dados nominais de frequência (zero descritores faciais ou fotos).
- **Hospedagem Estática:** Configurada via `netlify.toml` para deploy estático na Netlify (`publish = "dist"`, SPA redirect `/* -> /index.html` status 200 sem `force = true`, header `Permissions-Policy = "camera=(self), microphone=(), geolocation=()"`, e `Cache-Control: no-cache, no-store, must-revalidate` para `/sw.js` e `/registerSW.js`).
- **Testes Automatizados:** Vitest (`vitest` + `fake-indexeddb` + `@testing-library/react` + `jsdom`) para testes unitários/integração sintéticos e Playwright (`@playwright/test`) na porta `4173` para testes End-to-End (E2E) com câmera sintética `.y4m` e auditoria de rede offline.

---

## 2. Regra de Execução no Windows (`npm.cmd` / `npx.cmd`)

Em ambientes Windows PowerShell, a política `ExecutionPolicy` bloqueia scripts `.ps1` como `npm.ps1` e `npx.ps1`.
- **Sempre** invoque `npm.cmd` e `npx.cmd` (ou `node` diretamente para scripts `.mjs`).

### Comandos Verificados do Projeto (`package.json`)

```powershell
# Verificação estática de tipos TypeScript (tsc --noEmit)
npm.cmd run typecheck
npx.cmd tsc --noEmit

# Sincronizar pesos de IA de node_modules/@vladmandic/face-api/model para public/models
npm.cmd run sync:models

# Regenerar ícones PWA em public/icons
npm.cmd run generate:icons

# Executar suíte de testes unitários e de integração (Vitest)
npm.cmd test

# Gerar build estático de produção em dist/ (inclui tsc --noEmit + sync-models + vite build)
npm.cmd run build

# Auditar artefatos de build, service worker, modelos locais e netlify.toml
npm.cmd run verify:build

# Iniciar servidor de desenvolvimento Vite
npm.cmd run dev

# Servir build de produção localmente em http://127.0.0.1:4173
npm.cmd run preview

# Executar suíte completa de testes E2E no navegador (Playwright na porta 4173)
npm.cmd run test:e2e
```

---

## 3. Invariantes Fundamentais da Arquitetura

1. **Acesso Operacional Aberto (Zero Login / Zero PIN):**
   - Todas as rotas do **App Operacional** (`/portaria`, `/refeitorio`, `/configuracoes`) e do **Dashboard Central** (`/dashboard/cozinha`, `/dashboard/alunos`, `/dashboard/dados`) possuem acesso aberto e imediato, sem telas de login, senha ou PIN administrativo (e sem campos `input[type="password"]`), evitando bloqueios operacionais nos totens e celulares da escola.
2. **Zero Backend Externo, Zero Nuvem e Zero CDN em Runtime:**
   - É proibido usar serviços externos (sem Supabase, sem Firebase, sem MongoDB, sem Turso, sem `neon.tech`, sem servidores STUN/TURN externos ou CDNs). Todos os dados permanecem no IndexedDB local (`escola_presenca_lanche_db`), os pesos de IA são carregados de `/models` no próprio domínio/Service Worker offline e a sincronização P2P opera estritamente na rede local (LAN).
3. **Data Calendário Estritamente Local (`YYYY-MM-DD`):**
   - Toda chave diária (`LocalDateString`) deve ser calculada por `getLocalDateString()` em `src/domain/dateShift.ts` usando `getFullYear()`, `getMonth() + 1` e `getDate()` no fuso horário local do dispositivo. Nunca utilize `new Date().toISOString().slice(0, 10)` (UTC) para chaves de presença ou lanche.
4. **Reconhecimento Facial Determinístico (Distância Euclidiana 128-d):**
   - O casamento biométrico em `src/domain/faceMatching.ts` calcula a menor distância euclidiana entre o vetor de 128 dimensões capturado e as amostras cadastradas dos alunos ativos, aceitando apenas quando `distance <= matchThreshold` (valor padrão `0.55`).
   - Alunos podem ser cadastrados com `0..N` amostras faciais; alunos sem biometria operam normalmente pela busca manual por nome ou matrícula.
5. **Unicidade por `(studentId, date, shift)` e Regras de Negócio:**
   - Índices compostos únicos no IndexedDB (`by_unique_entry` em `attendances` e `by_unique_snack` em `snacks`) garantem no máximo 1 presença e 1 registro de lanche por aluno, data local e turno (`manha` | `tarde` | `integral`).
   - Matrículas são normalizadas (`enrollmentNormalized`) com índice único `by_enrollmentNormalized` em `students`.
   - No Refeitório, lanches já entregues (`delivered` ou `exceptional`) bloqueiam nova retirada exibindo o horário da entrega (`deliveredAt`). Alunos sem solicitação prévia exigem confirmação explícita no botão **"Liberar Excepcionalmente"**.
6. **Invariantes Matemáticos do Painel da Cozinha:**
   - `requestedForecastCount === pendingCount + deliveredNormalCount`
   - `deliveredTotalCount === deliveredNormalCount + deliveredExceptionalCount`
   - Liberações excepcionais (`exceptional`) incrementam `deliveredExceptionalCount` e `deliveredTotalCount`, mas **nunca** reduzem `pendingCount` nem alteram `requestedForecastCount`.
7. **Portabilidade, Criptografia Local e Minimização LGPD (`BackupPayloadV1`):**
   - A exportação serializa descritores faciais estritamente como arrays numéricos `number[][]` (128 floats finitos por vetor, nunca mapas de objeto `Float32Array`).
   - A importação valida todo o schema antes de abrir transação no IndexedDB (descriptografando automaticamente envelopes AES-256-GCM quando aplicável) e suporta os modos `replace` (substituição atômica com rollback em caso de erro) e `merge` (mesclagem sem duplicatas por `enrollmentNormalized` e `(studentId, date, shift)`, preservando o status mais avançado do lanche).
   - Exportações de presença destinadas a professores (CSV/JSON) aplicam minimização estrita de dados (LGPD): **jamais** incluem `descriptors` ou `photoDataUrl`.

---

## 4. Documentação de Referência

- [`docs/SPEC.md`](docs/SPEC.md) — Especificação funcional completa, arquitetura dividida (App Operacional vs. Dashboard Central), fluxos de tela, regras de turno/data, máquina de estados do lanche, fórmulas da Cozinha, contrato `BackupPayloadV1`, criptografia AES-256-GCM, P2P LAN e exportação LGPD para professores.
- [`docs/PROJECT_MAP.md`](docs/PROJECT_MAP.md) — Mapa estrutural de diretórios, arquivos, contratos exportados (`ISchoolRepository`, `IFaceRecognitionEngine`, `TEST_IDS`) e suítes de teste.
