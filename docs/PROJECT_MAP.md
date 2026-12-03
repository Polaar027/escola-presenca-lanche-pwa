# Mapa do Projeto (`docs/PROJECT_MAP.md`)

Mapa arquitetural completo dos diretórios, arquivos de configuração, módulos de código-fonte, contratos e suítes de teste do projeto **`escola-presenca-lanche-pwa`**.

Consulte [`../CLAUDE.md`](../CLAUDE.md) para regras de desenvolvimento e [`SPEC.md`](SPEC.md) para a especificação funcional detalhada.

---

## 1. Visão Geral de Diretórios

| Diretório | Responsabilidade |
|---|---|
| `src/domain` | Modelos puros TypeScript, contratos (`ISchoolRepository`, `IFaceRecognitionEngine`, `TEST_IDS`), regras de data/turno local, casamento facial 128-d, regras de presença/lanche, resumo da Cozinha, busca textual e validação de schema de backup. |
| `src/storage` | Inicialização do IndexedDB (`escola_presenca_lanche_db` v1 via `idb`), repositórios por store, serviço de backup (`replace` / `merge`) e sincronização entre abas via `BroadcastChannel`. |
| `src/services` | Fachada transacional `schoolService`, motor de reconhecimento facial `@vladmandic/face-api` (`src/services/face`), controle de câmera (`getUserMedia`), monitoramento offline/PWA (`src/services/pwa`), criptografia local AES-256-GCM (`src/services/crypto`) e sincronização P2P LAN via WebRTC (`src/services/sync`). |
| `src/components` | Layouts desacoplados (`AppShell` para o App Operacional e `DashboardShell` para o Dashboard Central), leitor de câmera (`CameraScanner`), painel de busca manual (`ManualSearchPanel`) e banners de feedback (`StatusBanner`). |
| `src/pages` | As 6 telas da aplicação: App Operacional (`PortariaPage`, `RefeitorioPage`, `ConfiguracoesPage`) e Dashboard Central (`CozinhaPage`, `AlunosPage`, `DadosPage`). |
| `src/shims` | Shims vazios de `fs` e `path` para empacotamento browser-only do `@vladmandic/face-api` no Vite. |
| `src/test` | Suíte de testes unitários e de integração com Vitest e `fake-indexeddb`. |
| `scripts` | Scripts Node.js (`.mjs`) para sincronização de modelos neurais, geração de ícones PWA e auditoria pós-build. |
| `public` | Recursos estáticos copiados para `dist/`, incluindo `public/models` (pesos quantizados do `@vladmandic/face-api`) e `public/icons` (ícones PWA). |
| `tests/e2e` | Suíte End-to-End Playwright organizada em `tests/e2e/fixtures`, `tests/e2e/helpers`, `tests/e2e/tier1`, `tests/e2e/tier2`, `tests/e2e/tier3` e `tests/e2e/tier4`. |

---

## 2. Arquivos de Configuração na Raiz e Scripts (`scripts`)

| Arquivo | Papel no Projeto |
|---|---|
| `package.json` | Manifesto de dependências e scripts (`dev`, `build`, `typecheck`, `preview`, `test`, `test:e2e`, `sync:models`, `verify:build`, `generate:icons`). |
| `tsconfig.json` | Configuração do compilador TypeScript (`strict: true`, `noEmit: true`, `jsx: "react-jsx"`). |
| `vite.config.ts` | Configuração do Vite 7, Tailwind CSS v4, aliases de shims (`fs`/`path`) e `vite-plugin-pwa` (Workbox precache até 12 MiB cobrindo `.bin` e `.json`). |
| `vitest.config.ts` | Configuração do Vitest com `src/test/setup.ts`. |
| `playwright.config.ts` | Configuração do Playwright apontando para `http://localhost:4173` (`vite preview`) com flags de mídia sintética do Chromium. |
| `netlify.toml` | Configuração de deploy na Netlify (`publish = "dist"`, SPA redirect `/* -> /index.html` 200, headers de câmera e cache de Service Worker). |
| `index.html` | Documento HTML raiz (`lang="pt-BR"`) que monta `src/main.tsx`. |
| `scripts/sync-models.mjs` | Copia os 6 arquivos de modelos quantizados de `node_modules/@vladmandic/face-api/model` para `public/models`. |
| `scripts/generate-icons.mjs` | Gera os ícones PNG instaláveis (`192x192`, `512x512` e maskable) em `public/icons`. |
| `scripts/verify-build.mjs` | Audita `dist/`, `dist/sw.js`, `dist/manifest.webmanifest`, pesos em `dist/models/`, ausência de URLs externas (`isBenignUrl`, `isBenignWsUrl`) e regras do `netlify.toml`. |

---

## 3. Modelos de IA Locais e Ativos PWA (`public`)

Em `public/models` ficam armazenados exclusivamente os 3 modelos quantizados utilizados pelo motor facial:
- `public/models/tiny_face_detector_model-weights_manifest.json` e `public/models/tiny_face_detector_model.bin`
- `public/models/face_landmark_68_tiny_model-weights_manifest.json` e `public/models/face_landmark_68_tiny_model.bin`
- `public/models/face_recognition_model-weights_manifest.json` e `public/models/face_recognition_model.bin`

Em `public/icons` ficam os ícones do manifesto PWA:
- `public/icons/icon-192.png`, `public/icons/icon-512.png`, `public/icons/icon-maskable-192.png`, `public/icons/icon-maskable-512.png`

---

## 4. Camada de Domínio (`src/domain`)

| Módulo | Principais Símbolos Exportados e Responsabilidade |
|---|---|
| `src/domain/types.ts` | Tipos e interfaces de domínio: `Shift`, `ShiftFilter`, `ShiftOperationMode`, `LocalDateString`, `ISOTimestamp`, `IdentificationMethod`, `SnackStatus`, `Student`, `AttendanceRecord`, `SnackRecord`, `AppSettings`, `BackupPayloadV1`, `SHIFT_LABELS`, `SHIFT_FILTER_LABELS`, `SNACK_STATUS_LABELS`, `DEFAULT_APP_SETTINGS_VALUES`. |
| `src/domain/contracts.ts` | Contratos de serviço e UI: `ISchoolRepository`, `ISchoolService`, `IFaceRecognitionEngine`, `TEST_IDS` (incluindo `TEST_IDS.configuracoes` e `TEST_IDS.dashboard`), `PortariaEntryInput`, `PortariaEntryResult`, `SnackLookupResult`, `SnackPickupResult`, `KitchenDashboardData`, `BackupImportMode`, `BackupImportSummary`, `FaceExtractionResult`, `FaceMatchResult`. |
| `src/domain/dateShift.ts` | Utilitários determinísticos de data local, texto e turno: `getLocalDateString`, `normalizeText`, `normalizeEnrollment`, `resolveEffectiveShift`. |
| `src/domain/faceMatching.ts` | Casamento biométrico puro em 128 dimensões: `DESCRIPTOR_LENGTH` (`128`), `isValidDescriptor128`, `euclideanDistance`, `matchFaceDescriptor`. |
| `src/domain/attendanceRules.ts` | Regras de negócio para validação de cadastro de aluno e entrada na Portaria (`validateStudentInput`, `evaluatePortariaCheckIn`, `StudentValidationError`). |
| `src/domain/snackRules.ts` | Regras de resolução de turno no Refeitório (incluindo fallback `integral`), confirmação de retirada, bloqueio de duplicidade e liberação excepcional (`resolveRefeitorioPickupLookup`, `evaluateNormalSnackPickup`, `evaluateExceptionalSnackRelease`). |
| `src/domain/kitchenSummary.ts` | Cálculo determinístico dos KPIs e da lista nominal da Cozinha (`computeKitchenSummary`). |
| `src/domain/search.ts` | Busca e filtragem de alunos insensível a acentos (`NFD`) por nome ou matrícula (`filterStudentsList`, `searchStudentsRoster`). |
| `src/domain/backupSchema.ts` | Construção e validação estrita de `BackupPayloadV1` e conversão segura de descritores para `number[][]` (`BACKUP_APP_ID`, `BACKUP_SCHEMA_VERSION`, `BackupValidationError`, `buildBackupPayloadV1`, `parseAndValidateBackupJson`). |

---

## 5. Camada de Persistência (`src/storage`) e Serviços (`src/services`)

| Módulo | Principais Símbolos Exportados e Responsabilidade |
|---|---|
| `src/storage/db.ts` | Configuração e conexão IndexedDB (`DB_NAME = 'escola_presenca_lanche_db'`, `DB_VERSION = 1`, `getDb`, `closeDb`, `resetDbForTests`, `EscolaDBSchema`). |
| `src/storage/studentRepo.ts` | Operações de leitura/escrita e verificação de unicidade `by_enrollmentNormalized` na store `students`. |
| `src/storage/attendanceRepo.ts` | Operações na store `attendances` com índice composto único `by_unique_entry` (`[studentId, date, shift]`). |
| `src/storage/snackRepo.ts` | Operações na store `snacks` com índice composto único `by_unique_snack` (`[studentId, date, shift]`). |
| `src/storage/settingsRepo.ts` | Leitura e atualização de `AppSettings` (`key: 'app_settings'`) na store `settings`. |
| `src/storage/backupService.ts` | Exportação (`exportBackupJson`) e importação transacional (`importBackupJson` nos modos `replace` e `merge`). |
| `src/storage/syncChannel.ts` | Sincronização reativa entre abas via `BroadcastChannel` (`syncChannel`, `createSyncChannel`). |
| `src/services/schoolService.ts` | Implementação completa de `ISchoolService` / `ISchoolRepository` (`schoolService`, `createSchoolService`) integrando domínio, IndexedDB e `BroadcastChannel`. |
| `src/services/crypto/localTransferCrypto.ts` | Criptografia e descriptografia 100% local via Web Crypto API (`AES-256-GCM` + `PBKDF2-SHA256`) para pacotes `.escola.json` (`encryptBackupPayload`, `decryptBackupPayload`, `isEncryptedEnvelope`). |
| `src/services/sync/p2pLocalSync.ts` | Sessão P2P LAN zero-servidor via WebRTC `RTCDataChannel` com `iceServers: []` (`createP2PLocalSession`, `isWebRTCSupported`, `P2PConnectionState`, `P2PLocalSession`). |
| `src/services/face/faceEngine.ts` | Implementação de `IFaceRecognitionEngine` (`faceEngine`, `FaceRecognitionEngine`) sobre `@vladmandic/face-api` carregando pesos de `/models`. |
| `src/services/face/cameraStream.ts` | Gerenciamento do ciclo de vida de `navigator.mediaDevices.getUserMedia` (`startCameraStream`, `stopCameraStream`, alternância de câmera frontal/traseira). |
| `src/services/pwa/offlineStatus.ts` | Monitoramento de conectividade (`navigator.onLine`), registro do Service Worker e armazenamento persistente (`navigator.storage.persist`). |
| `src/shims/empty-fs.ts` | Shim browser-safe para importações internas `fs` do `@vladmandic/face-api`. |
| `src/shims/empty-path.ts` | Shim browser-safe para importações internas `path` do `@vladmandic/face-api`. |

---

## 6. Camada de Interface (`src/components`, `src/pages`, `src/App.tsx`, `src/main.tsx`)

| Módulo | Responsabilidade |
|---|---|
| `src/main.tsx` | Ponto de entrada React 19, registro do Service Worker PWA e montagem de `App`. |
| `src/index.css` | Estilos globais e importação do Tailwind CSS v4 (`@import "tailwindcss";`). |
| `src/App.tsx` | Configuração do `BrowserRouter` com 3 acessos isolados: **App Operacional** (`AppShell`: `/portaria`, `/refeitorio`, `/configuracoes`), **Acesso Exclusivo da Cantina** (`CantinaShell`: `/cantina`) e **Painel da Coordenação** (`DashboardShell`: `/dashboard/alunos`, `/dashboard/dados`). |
| `src/components/AppShell.tsx` | Layout mobile-first e totem do App Operacional com navegação restrita a 3 abas (`Portaria`, `Refeitório`, `Configurações`) e indicador offline/online (`offline-indicator`). |
| `src/components/CantinaShell.tsx` | Layout exclusivo da Cantina (`TEST_IDS.cantina.shell`) sem links para Coordenação, Alunos ou Dados. |
| `src/components/DashboardShell.tsx` | Layout administrativo da Coordenação (`TEST_IDS.dashboard.shell`) com navegação para Presenças por Turma, Alunos e Dados & Sync. |
| `src/components/E2EEConnectionCard.tsx` | Cartão unificado de conexão rápida Zero-Knowledge E2EE (QR Code SVG local + Código de 6 dígitos + lista de aparelhos conectados) usado em Dados, Configurações e Cantina. |
| `src/components/QrCodeSvg.tsx` | Gerador local de QR Code (`qrcode`) sem chamadas a CDNs externos. |
| `src/pages/ConectarPage.tsx` | Página `/conectar` que lê o `#fragment` do QR Code de pareamento, salva a chave AES-256-GCM localmente e redireciona para o papel do aparelho (`/portaria` ou `/cantina`). |
| `src/components/CameraScanner.tsx` | Componente de captura de vídeo em tempo real com detecção facial contínua, controle de cooldown (`scanCooldownMs`), alternância de câmera e fallback amigável quando sem câmera. |
| `src/components/ManualSearchPanel.tsx` | Painel reutilizável de contingência manual para busca instantânea por nome ou matrícula (`NFD`). |
| `src/components/StatusBanner.tsx` | Banner acessível (`role="status"` / `role="alert"`) para exibição de confirmações, alertas de turno divergente e bloqueios de duplicidade. |
| `src/pages/PortariaPage.tsx` | Tela `/portaria` para registro de entrada diária e confirmação/atualização da intenção de lanche (`TEST_IDS.portaria`). |
| `src/pages/RefeitorioPage.tsx` | Tela `/refeitorio` para conferência do status do lanche, baixa normal, bloqueio de segunda retirada e botão **"Liberar Excepcionalmente"** (`TEST_IDS.refeitorio`). |
| `src/pages/ConfiguracoesPage.tsx` | Tela `/configuracoes` no App Operacional para pareamento P2P LAN (cliente) e exportação/importação de backup JSON ou criptografado AES-256-GCM (`TEST_IDS.configuracoes`). |
| `src/pages/CantinaPage.tsx` | Tela exclusiva `/cantina` com os números do lanche (`kpi-solicitados`, `kpi-pendentes`, `kpi-entregues`) e apenas a lista de alunos que vão lanchar (`snackStatus !== 'not_requested'`). |
| `src/pages/PresencasDashboardPage.tsx` | Tela `/dashboard/presencas` na Dashboard da Coordenação com a lista em tempo real de alunos presentes que passaram na Portaria, agrupados e separados por Turma (`TEST_IDS.presencas`). |
| `src/pages/CozinhaPage.tsx` | Módulo de visão completa da Cozinha (`TEST_IDS.cozinha`). |
| `src/pages/AlunosPage.tsx` | Tela `/dashboard/alunos` para cadastro, edição, ativação/desativação, exclusão de alunos e coleta de descritores faciais por câmera ou upload de foto (`TEST_IDS.alunos`). |
| `src/pages/DadosPage.tsx` | Tela `/dashboard/dados` no Dashboard Central: Host P2P LAN (recebimento `merge` + envio de alunos/biometria), backup/transferência JSON ou AES-256-GCM, exportação de presenças para professores sem biometria (CSV/JSON — LGPD) e calibração biométrica (`TEST_IDS.dados` e `TEST_IDS.dashboard`). |

---

## 7. Suítes de Teste (`src/test` e `tests/e2e`)

### 7.1. Testes Unitários e de Integração (`src/test`)
- `src/test/setup.ts` — Inicialização de `fake-indexeddb/auto` e matchers de teste.
- `src/test/dateShift.test.ts` — Testes de `getLocalDateString`, `normalizeText`, `normalizeEnrollment` e `resolveEffectiveShift`.
- `src/test/m2_schoolService.test.ts` — Testes de presença, intenção de lanche, baixa no Refeitório, bloqueio de duplicidade, fallback `integral` e liberação excepcional.
- `src/test/m2_kitchenSearch.test.ts` — Testes das fórmulas da Cozinha (`computeKitchenSummary`) e busca insensível a acentos (`searchStudents`).
- `src/test/m2_backupService.test.ts` — Testes de exportação `BackupPayloadV1`, serialização `number[][]`, importação `replace`/`merge` e rollback atômico.
- `src/test/m3_faceMatching.test.ts` — Testes sintéticos de distância euclidiana 128-d e limiar `matchThreshold`.
- `src/test/m3_faceEngine.test.ts` — Testes do motor `@vladmandic/face-api` com modelos locais.
- `src/test/m3_offlineStatus.test.ts` — Testes do serviço de conectividade e status offline.
- `src/test/m3_cameraScanner.test.tsx` — Testes de componente do `CameraScanner`.
- `src/test/m4_ui.test.tsx` — Testes de integração UI ponta a ponta (Rotas abertas, Alunos, Portaria, Cozinha, Refeitório, Dados e validação dos documentos de Context Engineering).

### 7.2. Testes End-to-End Playwright (`tests/e2e`)
- `tests/e2e/fixtures` — Gerador (`tests/e2e/fixtures/generate-y4m.py`), vídeos sintéticos `.y4m`, retratos `.png` e geradores de payloads (`tests/e2e/fixtures/backup-fixtures.ts`).
- `tests/e2e/helpers` — Utilitários de contexto de câmera (`tests/e2e/helpers/camera-context.ts`), snapshot de IndexedDB e backup (`tests/e2e/helpers/idb-backup.ts`), ergonomia mobile (`tests/e2e/helpers/mobile-ergonomics.ts`), auditoria de rede zero-CDN (`tests/e2e/helpers/network-audit.ts`), contexto PWA offline (`tests/e2e/helpers/pwa-offline.ts`) e navegação UI (`tests/e2e/helpers/school-ui.ts`).
- `tests/e2e/tier1` — Especificações funcionais principais (`F-01` a `F-32`).
- `tests/e2e/tier2` — Especificações de análise de valor-limite (BVA) e casos negativos (`F-01` a `F-32`).
- `tests/e2e/tier3` — Fluxos integrados multi-tela, sincronização `BroadcastChannel` e operação offline ponta a ponta.
- `tests/e2e/tier4` — Testes de resiliência, ergonomia mobile/totem e recuperação de falhas.
