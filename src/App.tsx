import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { DashboardPage } from './pages/DashboardPage';
import { JournalPage } from './pages/JournalPage';
import { ReportsPage } from './pages/ReportsPage';
import { SetupsPage } from './pages/SetupsPage';

export function App() {
  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">txpips</span>
        <nav>
          <NavLink to="/" end>
            Дашборд
          </NavLink>
          <NavLink to="/journal">Журнал</NavLink>
          <NavLink to="/setups">Сетапы</NavLink>
          <NavLink to="/reports">Отчёты</NavLink>
        </nav>
      </header>
      <main className="content">
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/journal" element={<JournalPage />} />
          <Route path="/setups" element={<SetupsPage />} />
          <Route path="/reports" element={<ReportsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}
