import { useState } from 'react';
import { Bell, CreditCard, FileCheck2, FileText, LayoutDashboard, Layers, Users } from 'lucide-react';
import type { UserSession } from './api/client';
import { AuthView } from './features/AuthView';
import {
  CandidateAdmitCardAndResultPanel,
  CandidateApplicationsPanel,
} from './features/CandidateViews';
import {
  CandidatesAndApplicationsView,
  ControllerOperationsView,
  FinancePaymentsView,
} from './features/OperationsViews';
import { AssessmentAndResultsOpsView, NotificationsAndSystemView } from './features/SimulatorAndScenarioViews';
import { AppShell, type NavItem } from './layouts/AppShell';

function getNavItemsForRole(role: string): NavItem[] {
  if (role === 'CANDIDATE') {
    return [
      { id: 'applications', label: 'Profile, Apps & Fees', icon: <FileText size={16} /> },
      { id: 'admit-results', label: 'Admit Card, Objections & Results', icon: <FileCheck2 size={16} /> },
    ];
  }

  const items: NavItem[] = [];
  if (['BOARD_ADMIN', 'CONTROLLER_OF_EXAMS', 'CANDIDATE_HELPDESK'].includes(role)) {
    items.push({ id: 'candidates', label: 'Candidates & Apps', icon: <Users size={16} /> });
  }
  if (['BOARD_ADMIN', 'CONTROLLER_OF_EXAMS'].includes(role)) {
    items.push({ id: 'operations', label: 'Centres, Allocation & Cards', icon: <LayoutDashboard size={16} /> });
  }
  if (['FINANCE', 'BOARD_ADMIN'].includes(role)) {
    items.push({ id: 'finance', label: 'Finance & Gateway Sim', icon: <CreditCard size={16} /> });
  }
  if (['BOARD_ADMIN', 'CONTROLLER_OF_EXAMS', 'SUBJECT_EXPERT', 'SCAN_HUB_OPERATOR'].includes(role)) {
    items.push({ id: 'assessment', label: 'Scanning, Scoring & Results', icon: <Layers size={16} /> });
  }
  if (['IT_OPERATOR', 'BOARD_ADMIN', 'CONTROLLER_OF_EXAMS', 'RECRUITING_DEPARTMENT'].includes(role)) {
    items.push({ id: 'system', label: 'Notifications, Depts & Health', icon: <Bell size={16} /> });
  }
  return items;
}

export function App() {
  const [session, setSession] = useState<UserSession | null>(null);
  const [activeTab, setActiveTab] = useState<string>('applications');

  if (!session) {
    return (
      <AuthView
        onAuthenticated={(s) => {
          setSession(s);
          const nav = getNavItemsForRole(s.user.role);
          setActiveTab(nav[0]?.id ?? 'applications');
        }}
      />
    );
  }

  const navItems = getNavItemsForRole(session.user.role);

  return (
    <AppShell
      session={session}
      navItems={navItems}
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      onLogout={() => setSession(null)}
    >
      {activeTab === 'applications' ? <CandidateApplicationsPanel session={session} /> : null}
      {activeTab === 'admit-results' ? <CandidateAdmitCardAndResultPanel session={session} /> : null}
      {activeTab === 'candidates' ? <CandidatesAndApplicationsView session={session} /> : null}
      {activeTab === 'operations' ? <ControllerOperationsView session={session} /> : null}
      {activeTab === 'finance' ? <FinancePaymentsView session={session} /> : null}
      {activeTab === 'assessment' ? <AssessmentAndResultsOpsView session={session} /> : null}
      {activeTab === 'system' ? <NotificationsAndSystemView session={session} /> : null}
    </AppShell>
  );
}
