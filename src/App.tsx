import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { CantinaShell } from './components/CantinaShell';
import { DashboardShell } from './components/DashboardShell';
import { PortariaPage } from './pages/PortariaPage';
import { RefeitorioPage } from './pages/RefeitorioPage';
import { ConfiguracoesPage } from './pages/ConfiguracoesPage';
import { CantinaPage } from './pages/CantinaPage';
import { ConectarPage } from './pages/ConectarPage';
import { PresencasDashboardPage } from './pages/PresencasDashboardPage';
import { AlunosPage } from './pages/AlunosPage';
import { DadosPage } from './pages/DadosPage';
import { getDeviceDefaultPortal } from './services/sync/cloudRealtimeSync';

function RootPortalRedirect() {
  const defaultPortal = getDeviceDefaultPortal();
  return (
    <Navigate
      to={defaultPortal === 'cantina' ? '/cantina' : '/portaria'}
      replace
    />
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        {/* Root redirects to either /portaria (default) or /cantina if configured on the mobile device */}
        <Route path="/" element={<RootPortalRedirect />} />
        <Route path="/conectar" element={<ConectarPage />} />

        {/* 1. App Operacional (Celular / Totem na Portaria e Refeitório) */}
        <Route element={<AppShell />}>
          <Route path="/portaria" element={<PortariaPage />} />
          <Route path="/refeitorio" element={<RefeitorioPage />} />
          <Route path="/configuracoes" element={<ConfiguracoesPage />} />
        </Route>

        {/* 2. Acesso Exclusivo da Cantina (Números & Lista de quem vai lanchar) */}
        <Route path="/cantina" element={<CantinaShell />}>
          <Route index element={<CantinaPage />} />
        </Route>

        {/* 3. Painel da Coordenação (Computador Central — Presenças por Turma, Alunos & Dados) */}
        <Route path="/dashboard" element={<DashboardShell />}>
          <Route
            index
            element={<Navigate to="/dashboard/presencas" replace />}
          />
          <Route path="presencas" element={<PresencasDashboardPage />} />
          <Route path="alunos" element={<AlunosPage />} />
          <Route path="dados" element={<DadosPage />} />
          <Route
            path="cozinha"
            element={<Navigate to="/cantina" replace />}
          />
        </Route>

        {/* Legacy compatibility redirects */}
        <Route path="/cozinha" element={<Navigate to="/cantina" replace />} />
        <Route
          path="/presencas"
          element={<Navigate to="/dashboard/presencas" replace />}
        />
        <Route
          path="/alunos"
          element={<Navigate to="/dashboard/alunos" replace />}
        />
        <Route
          path="/dados"
          element={<Navigate to="/dashboard/dados" replace />}
        />

        <Route path="*" element={<Navigate to="/portaria" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
