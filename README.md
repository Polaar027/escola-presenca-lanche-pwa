# Presença & Lanche Escolar (PWA)

Sistema escolar **Progressive Web App (PWA)** com reconhecimento facial 100% client-side (`@vladmandic/face-api`), controle completo de presença na portaria e gestão do ciclo do lanche, hospedado no **Netlify** com sincronização em tempo real **Zero-Knowledge E2EE (`AES-256-GCM`)**.

## Acessos Isolados

1. **App Operacional — Portaria & Refeitório (`/portaria`, `/refeitorio`, `/configuracoes`):**
   - Reconhecimento facial 128-D local no navegador + busca manual por nome/matrícula.
   - Registro único de presença por aluno/data/turno + confirmação de intenção de lanche na entrada.
   - Baixa de lanche no refeitório com bloqueio automático de retirada duplicada e liberação excepcional.
   - Conexão rápida com a Coordenação via **QR Code** ou **Código de 6 Dígitos** (`/configuracoes`).
2. **Acesso Exclusivo da Cantina (`/cantina`):**
   - Tela isolada sem navegação para a Coordenação, exibindo apenas os números do dia (**Vão Lanchar**, **Aguardando Retirada**, **Lanches Entregues**) e somente a lista de alunos que vão lanchar.
3. **Painel da Coordenação (`/dashboard`):**
   - `/dashboard/presencas` — Lista em tempo real de alunos presentes na Portaria **separados por Turma**.
   - `/dashboard/alunos` — Cadastro completo de alunos e coleta de biometria facial 128-D.
   - `/dashboard/dados` — Pareamento rápido E2EE (QR Code / 6 dígitos), backup/transferência criptografada (`AES-256-GCM`), calibração biométrica e exportação de presenças (CSV/JSON sem biometria).

## Stack Tecnológica

- **Frontend:** React 19, TypeScript (`strict`), Vite 7, Tailwind CSS v4, React Router v7, `lucide-react`
- **PWA & Offline:** `vite-plugin-pwa` (Workbox `generateSW`), IndexedDB (`idb`) + `BroadcastChannel`
- **Reconhecimento Facial Client-Side:** `@vladmandic/face-api` (modelos locais servidos de `/models`, zero CDNs externos)
- **Sync Tempo Real E2EE (LGPD):** Netlify Functions (`netlify/functions/school-sync.mts`) + Netlify Blobs com criptografia `AES-256-GCM` no aparelho (`Web Crypto API`) e QR Code local (`qrcode`)
- **Testes:** Vitest (`fake-indexeddb`, `@testing-library/react`) + Playwright

## Comandos

```powershell
# Instalar dependências
npm.cmd install

# Desenvolvimento local
npm.cmd run dev

# Checagem de tipos e suíte de testes (11 suítes / 83 testes)
npm.cmd run typecheck
npm.cmd test

# Build de produção PWA + auditoria zero-CDN/Netlify
npm.cmd run build
npm.cmd run verify:build
```

## Documentação de Context Engineering

- [`CLAUDE.md`](CLAUDE.md) — Regras do projeto, stack e invariantes
- [`docs/SPEC.md`](docs/SPEC.md) — Especificação funcional, contratos de dados e regras de turno/lanche
- [`docs/PROJECT_MAP.md`](docs/PROJECT_MAP.md) — Mapa modular completo do código-fonte
