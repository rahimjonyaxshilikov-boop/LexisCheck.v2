import { useEffect, useState } from 'react';
import type { AppView, StudentProfile as StudentProfileType, TestAttempt, UnitData } from './types/quiz';
import { getUnitByNumber } from './data/units';
import {
  enterStudentAccount,
  fetchOwnStudentProfile,
  fetchTestDurationMinutes,
  linkStudentToTeacherCode,
  setSavedStudentToken,
  submitTestAttempt,
} from './utils/api';
import {
  DEFAULT_TEST_DURATION_MINUTES,
  type GradeQuizResult,
} from './utils/quizEngine';
import {
  clearLegacyCheaterLockStorage,
  exitAppFullscreen,
  requestAppFullscreen,
} from './utils/antiCheat';
import { Header } from './components/Header';
import { LoginScreen } from './components/LoginScreen';
import { UnitsMenu } from './components/UnitsMenu';
import { TestRunner } from './components/TestRunner';
import { ResultsView } from './components/ResultsView';
import { StudentProfile } from './components/StudentProfile';
import { LeaderboardView } from './components/LeaderboardView';
import { TeacherPanel } from './components/TeacherPanel';
import { normalizeTeacherCode } from './utils/leaderboard';
import { syncPageSeo } from './utils/seo';

const DARK_MODE_KEY = 'lexischeck_dark_mode';

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(DARK_MODE_KEY);
      if (saved === 'true') return true;
      if (saved === 'false') return false;
      return true;
    } catch {
      return true;
    }
  });

  const [view, setView] = useState<AppView>('login');
  const [student, setStudent] = useState<StudentProfileType | null>(null);
  const [bootstrapping, setBootstrapping] = useState(true);
  const [activeUnit, setActiveUnit] = useState<UnitData | null>(null);
  const [activeAttempt, setActiveAttempt] = useState<TestAttempt | null>(null);
  const [testDurationMinutes, setTestDurationMinutes] = useState<number>(
    DEFAULT_TEST_DURATION_MINUTES,
  );
  const [welcomeBackNotice, setWelcomeBackNotice] = useState(false);
  const [inviteTeacherCode] = useState<string>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return normalizeTeacherCode(params.get('ustoz') ?? params.get('teacher') ?? '');
    } catch {
      return '';
    }
  });

  // Clear any legacy cheater hard-lock entries from earlier app versions
  useEffect(() => {
    clearLegacyCheaterLockStorage();
  }, []);

  // Sync `.dark` class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(DARK_MODE_KEY, String(darkMode));
    } catch {
      // Ignore storage error
    }
  }, [darkMode]);

  // Sync canonical URL, OG URL/image, and dynamic document title for SEO
  useEffect(() => {
    const unitLabel = activeUnit
      ? `Unit ${activeUnit.unitNumber}: ${activeUnit.title}`
      : activeAttempt
        ? `Unit ${activeAttempt.unitNumber}: ${activeAttempt.unitTitle}`
        : undefined;
    syncPageSeo(view, unitLabel);
  }, [view, activeUnit, activeAttempt]);

  // Restore active student session & timer setting on reload
  useEffect(() => {
    let mounted = true;
    async function restore() {
      try {
        const profile = await fetchOwnStudentProfile();
        const activeCode = profile?.teacherCode ?? (inviteTeacherCode || undefined);
        const configuredMinutes = await fetchTestDurationMinutes(activeCode);
        if (mounted) {
          setTestDurationMinutes(configuredMinutes);
          if (profile) {
            setStudent(profile);
            setView('units');
          }
        }
      } finally {
        if (mounted) setBootstrapping(false);
      }
    }
    void restore();
    return () => {
      mounted = false;
    };
  }, [inviteTeacherCode]);

  async function handleStudentEnter(
    fullName: string,
    className: string,
    teacherCode?: string,
  ) {
    const res = await enterStudentAccount(fullName, className, teacherCode);
    setStudent(res.profile);
    const teacherMins = await fetchTestDurationMinutes(res.profile.teacherCode);
    setTestDurationMinutes(teacherMins);
    if (res.status === 'resumed') {
      setWelcomeBackNotice(true);
      setView('profile');
    } else {
      setWelcomeBackNotice(false);
      setView('units');
    }
  }

  async function handleLinkStudentTeacher(teacherCode: string) {
    const updated = await linkStudentToTeacherCode(teacherCode);
    setStudent(updated);
    const teacherMins = await fetchTestDurationMinutes(updated.teacherCode);
    setTestDurationMinutes(teacherMins);
  }

  function handleStudentLogout() {
    setSavedStudentToken(null);
    setStudent(null);
    setActiveUnit(null);
    setActiveAttempt(null);
    setWelcomeBackNotice(false);
    setView('login');
  }

  function handleStartUnit(unit: UnitData) {
    void requestAppFullscreen();
    setActiveUnit(unit);
    setView('testing');
  }

  async function handleFinishTest(result: GradeQuizResult, elapsedSeconds: number) {
    if (!activeUnit) return;
    const saved = await submitTestAttempt({
      unitNumber: activeUnit.unitNumber,
      unitTitle: activeUnit.title,
      totalQuestions: result.totalQuestions,
      correctCount: result.correctCount,
      wrongCount: result.wrongCount,
      unansweredCount: result.unansweredCount,
      percentage: result.percentage,
      pointsEarned: result.pointsEarned,
      durationSeconds: elapsedSeconds,
      mistakes: result.mistakes,
    });
    setStudent(saved.profile);
    setActiveAttempt(saved.attempt);
    setActiveUnit(null);
    setView('results');
    void exitAppFullscreen();
  }

  function handleNavigate(target: AppView) {
    if (target === 'teacher' || target === 'leaderboard') {
      setView(target);
      return;
    }
    if (!student) {
      setView('login');
      return;
    }
    setView(target);
  }

  if (bootstrapping) {
    return (
      <div className="obsidian-stage flex min-h-screen items-center justify-center text-sm font-medium text-slate-600 dark:text-slate-300">
        Yuklanmoqda...
      </div>
    );
  }

  // Distraction-free test mode replaces standard Header with slim TestRunner bar
  if (view === 'testing' && activeUnit && student) {
    return (
      <TestRunner
        studentName={student.fullName}
        unit={activeUnit}
        testDurationMinutes={testDurationMinutes}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onFinishTest={handleFinishTest}
        onCancelTest={() => {
          void exitAppFullscreen();
          setActiveUnit(null);
          setView('units');
        }}
        onCheatRecorded={(updatedProfile) => setStudent(updatedProfile)}
      />
    );
  }

  return (
    <div className="obsidian-stage flex min-h-screen flex-col text-slate-900 dark:text-slate-100">
      <Header
        view={view}
        student={student}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        onNavigate={handleNavigate}
        onStudentLogout={handleStudentLogout}
      />

      {view === 'login' && (
        <LoginScreen
          testDurationMinutes={testDurationMinutes}
          initialTeacherCode={inviteTeacherCode}
          onSuccessEnter={handleStudentEnter}
          onOpenTeacher={() => setView('teacher')}
        />
      )}

      {view === 'units' && student && (
        <UnitsMenu
          student={student}
          testDurationMinutes={testDurationMinutes}
          onStartUnit={handleStartUnit}
          onOpenProfile={() => setView('profile')}
        />
      )}

      {view === 'results' && student && activeAttempt && (
        <ResultsView
          student={student}
          attempt={activeAttempt}
          onBackToUnits={() => setView('units')}
          onStartUnitNumber={(unitNumber) => {
            const unit = getUnitByNumber(unitNumber);
            if (unit) handleStartUnit(unit);
          }}
          onStudentUpdated={(updated) => setStudent(updated)}
        />
      )}

      {view === 'profile' && student && (
        <StudentProfile
          student={student}
          welcomeBackNotice={welcomeBackNotice}
          onDismissWelcomeBack={() => setWelcomeBackNotice(false)}
          onLinkTeacher={handleLinkStudentTeacher}
          onBackToUnits={() => {
            setWelcomeBackNotice(false);
            setView('units');
          }}
          onInspectAttempt={(attempt) => {
            setActiveAttempt(attempt);
            setView('results');
          }}
          onRetakeUnit={(unitNumber) => {
            const unit = getUnitByNumber(unitNumber);
            if (unit) handleStartUnit(unit);
          }}
        />
      )}

      {view === 'leaderboard' && (
        <LeaderboardView
          student={student}
          onBack={() => setView(student ? 'units' : 'login')}
        />
      )}

      {view === 'teacher' && (
        <TeacherPanel
          testDurationMinutes={testDurationMinutes}
          onTestDurationChange={setTestDurationMinutes}
          onBack={() => setView(student ? 'units' : 'login')}
        />
      )}
    </div>
  );
}
