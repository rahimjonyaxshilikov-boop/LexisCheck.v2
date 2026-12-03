import type { LeaderboardEntry, LeaderboardScope } from '../types/quiz';

export interface TeacherRegistrationInput {
  fullName: string;
  schoolName: string;
  username: string;
  password: string;
  confirmPassword: string;
}

export interface ValidatedTeacherRegistration {
  fullName: string;
  schoolName: string;
  username: string;
  normalizedUsername: string;
}

export function normalizeTeacherCode(raw: string | undefined | null): string {
  if (!raw) return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9\-]/g, '');
}

export function isValidTeacherCodeFormat(code: string): boolean {
  return /^[A-Z0-9\-]{4,20}$/.test(code);
}

export function normalizeTeacherUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.\-]/g, '');
}

export function generateTeacherCodeCandidate(
  seedPrefix = 'UST',
  rng: () => number = Math.random,
): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const cleanPrefix =
    seedPrefix
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4) || 'UST';
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += alphabet[Math.floor(rng() * alphabet.length)];
  }
  return `${cleanPrefix}-${suffix}`;
}

export function validateTeacherRegistrationInput(
  input: TeacherRegistrationInput,
): { ok: true; data: ValidatedTeacherRegistration } | { ok: false; error: string } {
  const fullName = input.fullName.trim().replace(/\s+/g, ' ');
  const schoolName = input.schoolName.trim().replace(/\s+/g, ' ');
  const rawUsername = input.username.trim();
  const normalizedUsername = normalizeTeacherUsername(rawUsername);

  if (fullName.length < 3 || fullName.length > 80) {
    return {
      ok: false,
      error: "O'qituvchi ism-familiyasi 3 dan 80 tagacha belgidan iborat bo'lishi kerak.",
    };
  }

  if (schoolName.length < 2 || schoolName.length > 120) {
    return {
      ok: false,
      error: "Maktab yoki o'quv markaz nomini kiriting (kamida 2 ta belgi).",
    };
  }

  if (rawUsername.length < 3 || rawUsername.length > 40 || rawUsername !== normalizedUsername && !/^[a-zA-Z0-9_.\-]+$/.test(rawUsername)) {
    return {
      ok: false,
      error: "Login 3-40 ta lotin harfi, raqam yoki _, ., - belgilaridan iborat bo'lishi kerak.",
    };
  }

  if (input.password.length < 6) {
    return {
      ok: false,
      error: "Parol kamida 6 ta belgidan iborat bo'lishi kerak.",
    };
  }

  if (input.password !== input.confirmPassword) {
    return {
      ok: false,
      error: 'Parol va tasdiqlash paroli bir-biriga mos kelmadi.',
    };
  }

  return {
    ok: true,
    data: {
      fullName,
      schoolName,
      username: rawUsername,
      normalizedUsername,
    },
  };
}

export interface RawLeaderboardCandidate {
  id: string;
  fullName: string;
  className: string;
  teacherId?: string | null;
  teacherCode?: string | null;
  teacherName?: string | null;
  schoolName?: string | null;
  totalPoints: number;
  completedUnitsCount: number;
  averagePercentage: number;
  attemptsCount: number;
  lastActiveAt: string;
}

export function rankLeaderboardEntries(
  items: readonly RawLeaderboardCandidate[],
): LeaderboardEntry[] {
  const sorted = [...items].sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    if (b.completedUnitsCount !== a.completedUnitsCount) {
      return b.completedUnitsCount - a.completedUnitsCount;
    }
    if (b.averagePercentage !== a.averagePercentage) {
      return b.averagePercentage - a.averagePercentage;
    }
    if (b.attemptsCount !== a.attemptsCount) {
      return b.attemptsCount - a.attemptsCount;
    }
    return a.fullName.localeCompare(b.fullName);
  });

  return sorted.map((item, idx) => ({
    id: item.id,
    rank: idx + 1,
    fullName: item.fullName.slice(0, 80),
    className: item.className,
    teacherId: item.teacherId ?? '',
    teacherCode: item.teacherCode ?? '',
    teacherName: item.teacherName ?? 'Mustaqil / Umumiy',
    schoolName: item.schoolName ?? '',
    totalPoints: Math.max(0, Number(item.totalPoints) || 0),
    completedUnitsCount: Math.max(0, Number(item.completedUnitsCount) || 0),
    averagePercentage: Math.min(100, Math.max(0, Math.round(Number(item.averagePercentage) || 0))),
    attemptsCount: Math.max(0, Number(item.attemptsCount) || 0),
    lastActiveAt: item.lastActiveAt || new Date(0).toISOString(),
  }));
}

export function filterLeaderboardEntries(
  entries: readonly LeaderboardEntry[],
  options: {
    scope: LeaderboardScope;
    teacherCode?: string | null;
    studentClassName?: string | null;
    selectedClass?: string;
    searchQuery?: string;
  },
): LeaderboardEntry[] {
  const normalizedTargetCode = normalizeTeacherCode(options.teacherCode);
  const query = (options.searchQuery ?? '').trim().toLowerCase();

  return entries.filter((entry) => {
    if (options.scope === 'teacher') {
      if (!normalizedTargetCode || normalizeTeacherCode(entry.teacherCode) !== normalizedTargetCode) {
        return false;
      }
    } else if (options.scope === 'class') {
      if (!options.studentClassName || entry.className !== options.studentClassName) {
        return false;
      }
      if (normalizedTargetCode && normalizeTeacherCode(entry.teacherCode) !== normalizedTargetCode) {
        return false;
      }
    }

    if (options.selectedClass && options.selectedClass !== 'ALL') {
      if (entry.className !== options.selectedClass) return false;
    }

    if (query) {
      const hay = `${entry.fullName} ${entry.className} ${entry.teacherName} ${entry.schoolName} ${entry.teacherCode}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }

    return true;
  });
}
