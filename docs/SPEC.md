# Especificação Funcional e Técnica (`docs/SPEC.md`)

Documento de especificação autoritativa do sistema **`escola-presenca-lanche-pwa`**.
Para convenções de desenvolvimento e comandos de verificação, consulte [`../CLAUDE.md`](../CLAUDE.md). Para a localização exata de cada módulo no código-fonte, consulte [`PROJECT_MAP.md`](PROJECT_MAP.md).

---

## 1. Visão Geral e Princípios Operacionais

O **`escola-presenca-lanche-pwa`** é um Progressive Web App (PWA) 100% client-side e offline-first projetado para operar em dois papéis complementares na escola, sem qualquer servidor na nuvem:

- **App Operacional (`AppShell`):** interface enxuta mobile-first/totem para celulares e tablets na **Portaria** e no **Refeitório**, além de uma tela dedicada de **Configurações & Sincronização Local**.
- **Dashboard Central (`DashboardShell`):** central administrativa para o computador da escola / cozinha / secretaria, agrupando o **Painel da Cozinha**, o **Cadastro de Alunos & Biometria** e a **Central de Dados, P2P Local & Relatórios LGPD**.

Princípios invioláveis:
- **Acesso Aberto (Sem Login / Sem PIN):** Não existem rotas de autenticação, senha ou PIN administrativo (e nenhum campo `input[type="password"]`). Todas as áreas são acessíveis diretamente para garantir fluidez operacional.
- **Execução 100% Local e Offline (Zero Nuvem):** Persistência local no navegador via IndexedDB (`escola_presenca_lanche_db`, versão `1`), sem banco externo ou chamadas a servidores remotos em tempo de execução.
- **Reconhecimento Facial Client-Side + Contingência Manual:** Identificação facial via `@vladmandic/face-api` com pesos servidos localmente de `/models` e busca manual insensível a acentos (`NFD`) disponível lado a lado na Portaria e no Refeitório.
- **Privacidade por Design (LGPD):** Dados biométricos (vetores 128-d) jamais saem da infraestrutura local da escola; transferências entre aparelhos usam criptografia AES-256-GCM ou canal P2P LAN (WebRTC DTLS), e relatórios para professores excluem qualquer dado biométrico.

---

## 2. Arquitetura Dividida e Rotas Abertas (`src/App.tsx`)

### 2.1. App Operacional (`AppShell` — Celulares e Totens)

| Rota | Página | Finalidade Operacional |
|---|---|---|
| `/portaria` | `PortariaPage` | **Portaria — Entrada:** Identificação do aluno (câmera facial ou busca manual), registro único de presença no dia/turno e confirmação ou atualização da intenção de lanche (`Sim, quero lanche` / `Não vou lanchar`). Rota padrão a partir de `/`. |
| `/refeitorio` | `RefeitorioPage` | **Refeitório — Retirada:** Identificação do aluno, verificação do direito ao lanche no dia/turno (com fallback inteligente para turno `integral`), baixa normal, bloqueio rígido contra duplicidade e ação explícita **"Liberar Excepcionalmente"**. |
| `/configuracoes` | `ConfiguracoesPage` | **Configurações & Sincronização Local (Cliente):** Pareamento P2P LAN com o computador central (colar oferta do Dashboard e gerar resposta) e exportação/importação de pacotes de backup JSON ou criptografados (AES-256-GCM). |

### 2.2. Acesso Exclusivo da Cantina (`CantinaShell` — Tablet/Monitor da Cozinha)

| Rota Principal | Alias de Compatibilidade | Página | Finalidade Operacional |
|---|---|---|---|
| `/cantina` | `/cozinha`, `/dashboard/cozinha` | `CantinaPage` | **Painel Exclusivo da Cantina:** Sem navegação para Coordenação, Alunos ou Dados. Exibe apenas os números do lanche (Solicitados/Previsão, Pendentes, Entregues) e somente a lista de alunos que vão lanchar (`snackStatus !== 'not_requested'`). |

### 2.3. Painel da Coordenação (`DashboardShell` — Computador Central da Escola)

| Rota Principal | Alias de Compatibilidade | Página | Finalidade Operacional |
|---|---|---|---|
| `/dashboard/presencas` | `/presencas` | `PresencasDashboardPage` | **Presenças por Turma:** Lista em tempo real de todos os alunos presentes (que passaram na Portaria), agrupados e separados por Turma (`className`), com filtros por data, turno e turma. |
| `/dashboard/alunos` | `/alunos` | `AlunosPage` | **Cadastro de Alunos:** CRUD completo de alunos, ativação/desativação (`active`), filtro por turma/turno/biometria e captura de `0..N` amostras faciais via câmera ou upload de foto. |
| `/dashboard/dados` | `/dados` | `DadosPage` | **Central de Dados & Sincronização (Host):** Host P2P LAN para receber presenças/lanches dos celulares (`merge`) e enviar base de alunos + biometria; backup/transferência JSON ou AES-256-GCM; exportação de presenças para professores (CSV/JSON sem biometria — LGPD); calibração biométrica e parâmetros da escola. |

*(A rota `/dashboard` redireciona para `/dashboard/alunos`, e `/cozinha` ou `/dashboard/cozinha` redirecionam para o acesso isolado `/cantina`.)*

---

## 3. Entidades e Contratos de Dados (`src/domain/types.ts`)

### 3.1. Tipos Enumerados e Primitivos

- `Shift`: `'manha' | 'tarde' | 'integral'`
- `ShiftFilter`: `'todos' | 'manha' | 'tarde' | 'integral'`
- `ShiftOperationMode`: `'auto' | 'manha' | 'tarde' | 'integral'`
- `LocalDateString`: `string` no formato `YYYY-MM-DD`, calculada estritamente no fuso horário local via `getLocalDateString()` (nunca usando `toISOString()` em UTC).
- `ISOTimestamp`: `string` ISO 8601 para auditoria de horários (`checkedInAt`, `requestedAt`, `deliveredAt`, `createdAt`, `updatedAt`).
- `IdentificationMethod`: `'face' | 'manual'`
- `SnackStatus`: `'not_requested' | 'requested' | 'delivered' | 'exceptional'`

### 3.2. `interface Student`

| Campo | Tipo | Descrição e Regras |
|---|---|---|
| `id` | `string` | Identificador único do aluno (chave primária na store `students`). |
| `name` | `string` | Nome completo do aluno (obrigatório, não vazio). |
| `nameNormalized` | `string` | Nome normalizado (`normalizeText`: minúsculas, sem acentos `NFD`, espaços colapsados). |
| `enrollment` | `string` | Matrícula exibida (obrigatória, não vazia). |
| `enrollmentNormalized` | `string` | Matrícula normalizada (`normalizeEnrollment`), chave de índice único `by_enrollmentNormalized`. |
| `className` | `string` | Turma (ex.: `'5º Ano A'`). |
| `shift` | `Shift` | Turno de cadastro do aluno (`'manha'`, `'tarde'` ou `'integral'`). |
| `descriptors` | `number[][]` | Lista de `0..N` vetores faciais de 128 números finitos (`Float32` convertidos para `number[]`). |
| `photoDataUrl` | `string` (opcional) | Miniatura JPEG opcional em Data URL. |
| `active` | `boolean` | Indica se o aluno está ativo para reconhecimento facial e operação diária. |
| `createdAt` | `ISOTimestamp` | Data/hora de criação. |
| `updatedAt` | `ISOTimestamp` | Data/hora da última atualização. |

### 3.3. `interface AttendanceRecord`

Chave lógica única garantida pelo índice composto `by_unique_entry`: `[studentId, date, shift]`.

- `id`: `string`
- `studentId`: `string`
- `studentNameSnapshot`: `string` (snapshot histórico do nome no momento do check-in)
- `studentEnrollmentSnapshot`: `string` (snapshot histórico da matrícula)
- `studentClassSnapshot`: `string` (snapshot histórico da turma)
- `studentShiftSnapshot`: `Shift` (snapshot histórico do turno de origem)
- `date`: `LocalDateString` (`YYYY-MM-DD` local)
- `shift`: `Shift` (turno efetivo da presença)
- `checkedInAt`: `ISOTimestamp`
- `method`: `IdentificationMethod` (`'face' | 'manual'`)
- `matchDistance` (opcional): `number` (distância euclidiana quando identificado por face)

### 3.4. `interface SnackRecord`

Chave lógica única garantida pelo índice composto `by_unique_snack`: `[studentId, date, shift]`.

- `id`: `string`
- `studentId`: `string`
- `studentNameSnapshot`: `string`
- `studentEnrollmentSnapshot`: `string`
- `studentClassSnapshot`: `string`
- `studentShiftSnapshot`: `Shift`
- `date`: `LocalDateString` (`YYYY-MM-DD` local)
- `shift`: `Shift` (turno efetivo do lanche)
- `status`: `SnackStatus` (`'not_requested' | 'requested' | 'delivered' | 'exceptional'`)
- `requestedAt` (opcional): `ISOTimestamp`
- `deliveredAt` (opcional): `ISOTimestamp`
- `deliveryMethod` (opcional): `IdentificationMethod` (`'face' | 'manual'`)
- `isExceptional`: `boolean` (`true` se e somente se `status === 'exceptional'`; `false` quando `status === 'delivered'`)
- `exceptionalNote` (opcional): `string`
- `updatedAt`: `ISOTimestamp`

### 3.5. `interface AppSettings` e Valores Padrão (`DEFAULT_APP_SETTINGS_VALUES`)

Armazenado na store `settings` sob a chave fixa `key: 'app_settings'`:

| Propriedade | Tipo | Valor Padrão (`DEFAULT_APP_SETTINGS_VALUES`) | Faixa / Regra |
|---|---|---|---|
| `key` | `'app_settings'` | `'app_settings'` | Chave única fixa na store `settings`. |
| `matchThreshold` | `number` | `0.55` | Limiar máximo de distância euclidiana (`0.30` a `0.80`). |
| `defaultShiftMode` | `ShiftOperationMode` | `'auto'` | Modo de turno padrão (`'auto'`, `'manha'`, `'tarde'`, `'integral'`). |
| `schoolName` | `string` | `'Escola'` | Nome da instituição exibido no cabeçalho. |
| `scanCooldownMs` | `number` | `3000` | Tempo de pausa/auto-reset em ms após leitura no totem (`500` a `15000`). |
| `updatedAt` | `ISOTimestamp` | Gerado na gravação | Timestamp ISO da última alteração. |

---

## 4. Regras Determinísticas de Data Local e Turno (`src/domain/dateShift.ts`)

1. **Data Local (`getLocalDateString`):**
   - Extrai ano, mês e dia pelo relógio local (`date.getFullYear()`, `date.getMonth() + 1`, `date.getDate()`), formatando `YYYY-MM-DD`. Jamais utiliza `toISOString()`, evitando virada prematura de dia às 21h no fuso `America/Sao_Paulo`.
2. **Resolução de Turno na Portaria (`resolveEffectiveShift`):**
   - Se `operationMode === 'auto'`: o turno efetivo (`effectiveShift`) é o próprio `student.shift` do aluno (`manha`, `tarde` ou `integral`).
   - Se `operationMode` é explícito (`manha`, `tarde` ou `integral`):
     - Se `student.shift === operationMode`, opera normalmente sem alerta.
     - Se `student.shift === 'integral'`, opera normalmente no turno explícito (`isIntegralFlex: true`), permitindo que o aluno do integral registre presença/lanche na manhã e/ou na tarde.
     - Se o aluno é de `manha` e a operação está em `tarde` (ou vice-versa), usa `effectiveShift = operationMode` e emite aviso `crossShiftWarning` informando a divergência de turno.
3. **Fallback Inteligente do Turno `integral` no Refeitório (`resolveRefeitorioPickupLookup`):**
   - Quando um aluno cadastrado no turno `integral` se identifica no Refeitório operando em um turno específico (`manha` ou `tarde`) e não há registro de lanche nesse turno explícito, o sistema verifica automaticamente se há registro para o mesmo dia no turno `'integral'` (`resolvedFromIntegralFallback: true`), permitindo retirar o lanche solicitado na entrada sem exigir liberação excepcional indevida.

---

## 5. Máquina de Estados do Lanche, Bloqueio de Duplicidade e Cozinha

### 5.1. Transições de Estado (`SnackStatus`)

1. **Entrada na Portaria (`registerPortariaEntry`):**
   - Primeiro check-in no `(studentId, date, shift)`: cria `AttendanceRecord` e `SnackRecord` com `status: 'requested'` (se `wantsSnack === true`) ou `status: 'not_requested'` (se `wantsSnack === false`), retornando `outcome: 'checked_in'`.
   - Re-identificação do mesmo aluno no mesmo `(studentId, date, shift)`:
     - Não cria nova presença.
     - Se o lanche já foi entregue (`delivered` ou `exceptional`), preserva o estado entregue e retorna `outcome: 'already_checked_in_snack_delivered'`.
     - Se `allowSnackUpdate === true` e o lanche ainda não foi entregue, permite atualizar entre `'requested'` e `'not_requested'` (`outcome: 'already_checked_in_snack_updated'`).
2. **Retirada no Refeitório (`confirmSnackPickup` e `releaseExceptionalSnack`):**
   - **Retirada Normal (`confirmSnackPickup`):** permitida quando `snack.status === 'requested'`. Transiciona para `status: 'delivered'`, `isExceptional: false`, grava `deliveredAt` e `deliveryMethod`, retornando `outcome: 'delivered'`.
   - **Bloqueio de Duplicidade:** se `snack.status` já é `'delivered'` ou `'exceptional'`, qualquer tentativa normal ou excepcional no mesmo `(studentId, date, shift)` é bloqueada com `outcome: 'blocked_already_delivered'`, exibindo o horário original `deliveredAt`.
   - **Liberação Excepcional (`releaseExceptionalSnack`):** quando o aluno não possui presença ou está com `status: 'not_requested'`, a retirada normal retorna `needs_exceptional_release`. O funcionário pode acionar explicitamente **"Liberar Excepcionalmente"**, que grava `status: 'exceptional'`, `isExceptional: true` e `deliveredAt`, retornando `outcome: 'exceptional_released'` e bloqueando retiradas futuras no mesmo turno.

### 5.2. Fórmulas e Invariantes do Painel da Cozinha (`computeKitchenSummary`)

Para uma data `date` e filtro `shiftFilter` (`todos`, `manha`, `tarde`, `integral`):

- **`presentCount` (Presentes):** total de registros em `attendances` na data/turno filtrado.
- **`deliveredNormalCount` (Entregues Normais):** lanches com `status === 'delivered'` (`isExceptional === false`).
- **`deliveredExceptionalCount` (Entregues Excepcionais):** lanches com `status === 'exceptional'` (`isExceptional === true`).
- **`deliveredTotalCount` (Entregues Totais):**
  $$\text{deliveredTotalCount} = \text{deliveredNormalCount} + \text{deliveredExceptionalCount}$$
- **`pendingCount` (Pendentes):** lanches com `status === 'requested'` ainda aguardando retirada.
- **`requestedForecastCount` (Lanches Solicitados / Previsão):**
  $$\text{requestedForecastCount} = \text{pendingCount} + \text{deliveredNormalCount}$$

> **Isolamento de Excepcionais:** Entregas excepcionais (`exceptional`) são contabilizadas em `deliveredExceptionalCount` e `deliveredTotalCount`, mas **jamais** reduzem `pendingCount` nem inflam `requestedForecastCount`.

---

## 6. Schema de Backup JSON (`BackupPayloadV1`) e Modos de Importação

### 6.1. Estrutura do Envelope (`BackupPayloadV1`)

```json
{
  "app": "escola-presenca-lanche-pwa",
  "schemaVersion": 1,
  "exportedAt": "2026-11-17T12:00:00.000Z",
  "data": {
    "students": [],
    "attendances": [],
    "snacks": [],
    "settings": []
  }
}
```

### 6.2. Regras de Validação (`parseAndValidateBackupJson`)

Antes de qualquer escrita no IndexedDB (`escola_presenca_lanche_db`), o JSON bruto é validado integralmente:
- Sintaxe JSON válida, `app === 'escola-presenca-lanche-pwa'`, `schemaVersion === 1` e `exportedAt` válido.
- `data.students`, `data.attendances`, `data.snacks` e `data.settings` devem ser arrays.
- Descritores biométricos (`student.descriptors`) devem ser estritamente `number[][]` onde cada vetor tem exatamente `128` números finitos (`Number.isFinite`). Mapas de objeto serializados incorretamente a partir de `Float32Array` (ex.: `{"0": 0.1}`) ou vetores fora de 128 dimensões são rejeitados com `BackupValidationError`.
- Não são permitidas matrículas normalizadas (`enrollmentNormalized`) duplicadas nem chaves `(studentId, date, shift)` duplicadas dentro do mesmo payload.
- Consistência entre `status` e `isExceptional` nos lanches e limites válidos em `AppSettings` (`matchThreshold` em `[0.30, 0.80]`, `scanCooldownMs` em `[500, 15000]`).

### 6.3. Modos de Importação (`replace` e `merge`)

- **Modo `replace` (Substituir tudo):**
  - Executa uma transação única `readwrite` nas 4 object stores (`students`, `attendances`, `snacks`, `settings`), limpa os registros anteriores e insere todo o payload validado. Se ocorrer qualquer falha durante a transação, o IndexedDB executa rollback atômico preservando os dados existentes.
- **Modo `merge` (Mesclar sem perda):**
  - Alunos são reconciliados por `enrollmentNormalized` (ou `id`), remapeando referências de `studentId` nas presenças e lanches importados e unindo descritores faciais (`number[][]`) sem duplicar vetores equivalentes.
  - Presenças (`attendances`) são mescladas sem duplicar a chave única `(studentId, date, shift)`.
  - Lanches (`snacks`) aplicam precedência monotônica de status (`not_requested` < `requested` < `delivered` / `exceptional`), atualizando um registro existente somente quando o status importado é mais avançado e nunca rebaixando um lanche já entregue (`delivered` ou `exceptional`).
  - Configurações (`settings`) são atualizadas se o `updatedAt` importado for mais recente.

---

## 7. Sincronização Local Zero-Nuvem & Privacidade LGPD

### 7.1. Transferência Criptografada Local (`src/services/crypto/localTransferCrypto.ts`)

- Utiliza Web Crypto API nativa (`AES-256-GCM` com derivação de chave `PBKDF2` + `SHA-256`, salt e IV aleatórios por pacote).
- Quando uma chave local opcional (campo `type="text"`, sem login/senha) é informada em `/dashboard/dados` ou `/configuracoes`, o backup `BackupPayloadV1` é encapsulado em um envelope criptografado `.escola.json` (`encryptBackupPayload`).
- Quando a chave fica em branco, o sistema exporta o JSON padrão `.json` (`BackupPayloadV1`).
- Na importação, `isEncryptedEnvelope` detecta automaticamente envelopes AES-256-GCM e invoca `decryptBackupPayload` antes da validação de schema `parseAndValidateBackupJson`.

### 7.2. Sincronização P2P na Rede Local (`src/services/sync/p2pLocalSync.ts`)

- Opera via `RTCPeerConnection` + `RTCDataChannel` com `iceServers: []` (exclusivamente candidatos ICE da rede local / LAN, sem qualquer servidor STUN, TURN ou sinalização na internet).
- **Fluxo Host ↔ Cliente:**
  1. No **Dashboard Central** (`/dashboard/dados`), o operador aciona **"Iniciar Pareamento Local (Gerar Código)"** (`createHostOffer`) e copia o código de oferta.
  2. No **App Operacional** (`/configuracoes`), o operador cola o código de oferta, gera o código de resposta e o retorna ao Dashboard Central.
  3. O Dashboard Central conclui a conexão (`Conectar Aparelho`).
- **Troca Bidirecional:**
  - Payloads recebidos dos celulares da Portaria/Refeitório são mesclados automaticamente no PC Central usando `schoolService.importBackupJson(rawJson, 'merge')`.
  - O PC Central pode acionar **"Enviar Base de Alunos & Biometria para o Celular"** para propagar novos cadastros e descritores faciais aos aparelhos de campo.

### 7.3. Relatório de Presenças para Professores (LGPD — Sem Biometria)

- Disponível em `/dashboard/dados`, filtrado por `data` (`LocalDateString`) e `turno` (`todos`, `manha`, `tarde`, `integral`).
- Consome `schoolService.getKitchenDashboard(date, shift)` e exporta **apenas alunos presentes** nos formatos **CSV** e **JSON**.
- Campos exportados: `data`, `turno`, `turma`, `matricula`, `nome`, `horario_entrada`, `metodo`.
- **Minimização LGPD:** estritamente zero descritores biométricos (`descriptors`) e zero fotografias (`photoDataUrl`), estruturado para futura integração automática com a chamada dos professores.
