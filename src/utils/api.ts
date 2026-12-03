import type {
  AiMistakeInput,
  AiReviewRecommendation,
  LeaderboardEntry,
  LeaderboardScope,
  RecordCheatEventPayload,
  StudentProfile,
  StudentSummaryForTeacher,
  TeacherDirectoryInfo,
  TeacherProfile,
  TestAttempt,
} from '../types/quiz';
import {
  fetchFirebaseLeaderboard,
  lookupFirebaseTeacherByCode,
} from './firebaseClient';
import type { TeacherRegistrationInput } from './leaderboard';
import {
  localClearStudentCheatLogs,
  localCompleteUnitStudy,
  localDeleteStudent,
  localEnterStudent,
  localFetchTeacherDashboard,
  localGetLeaderboard,
  localGetStudentByToken,
  localGetTeacherProfile,
  localGetTestDurationMinutes,
  localLinkStudentTeacher,
  localLoginTeacher,
  localLookupStudent,
  localLookupTeacherByCode,
  localRecordCheatEvent,
  localRegisterTeacher,
  localSaveAiRecommendation,
  localSubmitAttempt,
  localUpdateTeacherPassword,
  localUpdateTestDurationMinutes,
} from './localFallbackStore';
import { DEFAULT_TEST_DURATION_MINUTES } from './quizEngine';

const STUDENT_TOKEN_KEY = 'lexischeck_student_token';
const TEACHER_TOKEN_KEY = 'lexischeck_teacher_token';

class BackendUnavailableError extends Error {
  status?: number;

  constructor(status?: number) {
    super('Backend API unavailable');
    this.name = 'BackendUnavailableError';
    this.status = status;
  }
}

async function fetchBackendJson(
  url: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new BackendUnavailableError();
  }

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new BackendUnavailableError(res.status);
  }

  const data = (await res.json()) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

export function getSavedStudentToken(): string | null {
  try {
    return localStorage.getItem(STUDENT_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setSavedStudentToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(STUDENT_TOKEN_KEY, token);
    else localStorage.removeItem(STUDENT_TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function getSavedTeacherToken(): string | null {
  try {
    return localStorage.getItem(TEACHER_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setSavedTeacherToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TEACHER_TOKEN_KEY, token);
    else localStorage.removeItem(TEACHER_TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

export class StudentEntryError extends Error {
  code?: string;
  suggestedName?: string;

  constructor(message: string, code?: string, suggestedName?: string) {
    super(message);
    this.name = 'StudentEntryError';
    this.code = code;
    this.suggestedName = suggestedName;
  }
}

export async function lookupTeacherDirectory(
  teacherCode: string,
): Promise<TeacherDirectoryInfo | null> {
  const clean = teacherCode.trim();
  if (clean.length < 4) return null;

  try {
    const { ok, data } = await fetchBackendJson(
      `/api/teacher/lookup?code=${encodeURIComponent(clean)}`,
    );
    if (ok && data.found && data.teacher) {
      return data.teacher as TeacherDirectoryInfo;
    }
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      const localMatch = localLookupTeacherByCode(clean);
      if (localMatch) return localMatch;
    }
  }

  // Fallback to Firestore public directory if created by Firebase Google Sign-In teacher
  return lookupFirebaseTeacherByCode(clean);
}

export async function enterStudentAccount(
  fullName: string,
  className: string,
  teacherCode?: string,
): Promise<{ status: 'created' | 'resumed'; profile: StudentProfile; token: string }> {
  const existingToken = getSavedStudentToken();
  try {
    const { ok, data } = await fetchBackendJson('/api/student/enter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(existingToken ? { 'x-student-token': existingToken } : {}),
      },
      body: JSON.stringify({
        fullName,
        className,
        ...(teacherCode?.trim() ? { teacherCode: teacherCode.trim() } : {}),
      }),
    });
    if (!ok) {
      throw new StudentEntryError(
        (data.error as string) || 'Kirishda xatolik yuz berdi.',
        typeof data.code === 'string' ? data.code : undefined,
        typeof data.suggestedName === 'string' ? data.suggestedName : undefined,
      );
    }
    setSavedStudentToken(data.token as string);
    return data as {
      status: 'created' | 'resumed';
      profile: StudentProfile;
      token: string;
    };
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      const result = localEnterStudent(fullName, className, existingToken, undefined, teacherCode);
      setSavedStudentToken(result.token);
      return result;
    }
    throw err;
  }
}

export async function linkStudentToTeacherCode(teacherCode: string): Promise<StudentProfile> {
  const token = getSavedStudentToken();
  if (!token) {
    throw new Error("O'quvchi sessiyasi topilmadi. Qaytadan kiring.");
  }
  try {
    const { ok, data } = await fetchBackendJson('/api/student/link-teacher', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-student-token': token,
      },
      body: JSON.stringify({ teacherCode }),
    });
    if (!ok) {
      throw new Error((data.error as string) || "Ustoz kodini bog'lab bo'lmadi.");
    }
    return data.profile as StudentProfile;
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localLinkStudentTeacher(token, teacherCode);
    }
    throw err;
  }
}

export type StudentLookupResult =
  | {
      found: true;
      exactClassMatch: boolean;
      reversedOrder: boolean;
      fullName: string;
      className: string;
      teacherCode?: string | null;
      teacherName?: string | null;
      totalPoints: number;
      completedUnitsCount: number;
      attemptsCount: number;
    }
  | { found: false };

export async function lookupStudentProfile(
  fullName: string,
  className?: string,
  teacherCode?: string,
): Promise<StudentLookupResult> {
  const params = new URLSearchParams({ fullName });
  if (className) params.set('className', className);
  if (teacherCode?.trim()) params.set('teacherCode', teacherCode.trim());
  try {
    const { ok, data } = await fetchBackendJson(`/api/student/lookup?${params.toString()}`);
    if (ok && data && typeof data.found === 'boolean') {
      return data as unknown as StudentLookupResult;
    }
    return { found: false };
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localLookupStudent(fullName, className, undefined, teacherCode);
    }
    return { found: false };
  }
}

export async function fetchOwnStudentProfile(): Promise<StudentProfile | null> {
  const token = getSavedStudentToken();
  if (!token) return null;

  try {
    const { ok, status, data } = await fetchBackendJson('/api/student/profile', {
      headers: { 'x-student-token': token },
    });
    if (!ok) {
      if (status === 401) {
        setSavedStudentToken(null);
      }
      return null;
    }
    return data.profile as StudentProfile;
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localGetStudentByToken(token);
    }
    return null;
  }
}

export async function submitTestAttempt(
  attempt: Omit<TestAttempt, 'id' | 'completedAt'>,
): Promise<{ profile: StudentProfile; attempt: TestAttempt }> {
  const token = getSavedStudentToken();
  if (!token) {
    throw new Error("O'quvchi sessiyasi topilmadi. Qaytadan kiring.");
  }
  try {
    const { ok, data } = await fetchBackendJson('/api/student/attempt', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-student-token': token,
      },
      body: JSON.stringify({ attempt }),
    });
    if (!ok) {
      throw new Error((data.error as string) || 'Natijani saqlashda xatolik yuz berdi.');
    }
    return data as { profile: StudentProfile; attempt: TestAttempt };
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localSubmitAttempt(token, attempt);
    }
    throw err;
  }
}

export async function completeUnitStudy(unitNumber: number): Promise<StudentProfile> {
  const token = getSavedStudentToken();
  if (!token) {
    throw new Error("O'quvchi sessiyasi topilmadi. Qaytadan kiring.");
  }
  try {
    const { ok, data } = await fetchBackendJson('/api/student/study-complete', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-student-token': token,
      },
      body: JSON.stringify({ unitNumber }),
    });
    if (!ok) {
      throw new Error((data.error as string) || "Lug'at holatini saqlab bo'lmadi.");
    }
    return data.profile as StudentProfile;
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localCompleteUnitStudy(token, unitNumber);
    }
    throw err;
  }
}

export async function registerTeacherAccount(
  input: TeacherRegistrationInput,
): Promise<{ token: string; teacher: TeacherProfile }> {
  try {
    const { ok, data } = await fetchBackendJson('/api/teacher/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!ok) {
      throw new Error((data.error as string) || "Ro'yxatdan o'tishda xatolik yuz berdi.");
    }
    setSavedTeacherToken(data.token as string);
    return {
      token: data.token as string,
      teacher: data.teacher as TeacherProfile,
    };
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      const res = await localRegisterTeacher(input);
      setSavedTeacherToken(res.token);
      return res;
    }
    throw err;
  }
}

export async function loginTeacherAccount(
  identifierOrPassword: string,
  maybePassword?: string,
): Promise<{ token: string; teacher: TeacherProfile | null }> {
  const payload =
    typeof maybePassword === 'string'
      ? { identifier: identifierOrPassword, password: maybePassword }
      : { password: identifierOrPassword };

  try {
    const { ok, data } = await fetchBackendJson('/api/teacher/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!ok) {
      throw new Error((data.error as string) || "Login yoki parol noto'g'ri.");
    }
    setSavedTeacherToken(data.token as string);
    return {
      token: data.token as string,
      teacher: (data.teacher as TeacherProfile) ?? null,
    };
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      const token =
        typeof maybePassword === 'string'
          ? await localLoginTeacher(identifierOrPassword, maybePassword)
          : await localLoginTeacher(identifierOrPassword);
      setSavedTeacherToken(token);
      return {
        token,
        teacher: localGetTeacherProfile(token),
      };
    }
    throw err;
  }
}

export async function fetchTeacherDashboard(): Promise<{
  teacher: TeacherProfile | null;
  students: StudentSummaryForTeacher[];
}> {
  const token = getSavedTeacherToken();
  if (!token) {
    throw new Error("O'qituvchi sessiyasi topilmadi.");
  }
  try {
    const { ok, status, data } = await fetchBackendJson('/api/teacher/dashboard', {
      headers: { 'x-teacher-token': token },
    });
    if (!ok) {
      if (status === 401) {
        setSavedTeacherToken(null);
      }
      throw new Error((data.error as string) || "Ma'lumotlarni yuklab bo'lmadi.");
    }
    return {
      teacher: (data.teacher as TeacherProfile) ?? null,
      students: data.students as StudentSummaryForTeacher[],
    };
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return {
        teacher: localGetTeacherProfile(token),
        students: localFetchTeacherDashboard(token),
      };
    }
    throw err;
  }
}

export async function updateTeacherPassword(
  oldPassword: string,
  newPassword: string,
  confirmPassword: string,
): Promise<void> {
  const token = getSavedTeacherToken();
  if (!token) {
    throw new Error("O'qituvchi sessiyasi topilmadi.");
  }
  try {
    const { ok, data } = await fetchBackendJson('/api/teacher/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-teacher-token': token,
      },
      body: JSON.stringify({ oldPassword, newPassword, confirmPassword }),
    });
    if (!ok) {
      throw new Error((data.error as string) || "Parolni yangilab bo'lmadi.");
    }
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      await localUpdateTeacherPassword(
        token,
        oldPassword,
        newPassword,
        confirmPassword,
      );
      return;
    }
    throw err;
  }
}

export async function deleteStudentByTeacher(studentId: string): Promise<void> {
  const token = getSavedTeacherToken();
  if (!token) {
    throw new Error("O'qituvchi sessiyasi topilmadi.");
  }
  try {
    const { ok, data } = await fetchBackendJson(
      `/api/teacher/student/${encodeURIComponent(studentId)}`,
      {
        method: 'DELETE',
        headers: { 'x-teacher-token': token },
      },
    );
    if (!ok) {
      throw new Error((data.error as string) || "Akkauntni o'chirib bo'lmadi.");
    }
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      localDeleteStudent(token, studentId);
      return;
    }
    throw err;
  }
}

export async function recordCheatEvent(
  payload: RecordCheatEventPayload,
): Promise<StudentProfile | null> {
  const token = getSavedStudentToken();
  if (!token) return null;
  try {
    const { ok, data } = await fetchBackendJson('/api/student/anticheat-event', {
      method: 'POST',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        'x-student-token': token,
      },
      body: JSON.stringify(payload),
    });
    if (!ok) return null;
    return data.profile as StudentProfile;
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      try {
        return localRecordCheatEvent(token, payload);
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function clearStudentCheatLogsByTeacher(
  studentId: string,
): Promise<StudentSummaryForTeacher | null> {
  const token = getSavedTeacherToken();
  if (!token) {
    throw new Error("O'qituvchi sessiyasi topilmadi.");
  }
  try {
    const { ok, data } = await fetchBackendJson(
      `/api/teacher/student/${encodeURIComponent(studentId)}/cheat-logs`,
      {
        method: 'DELETE',
        headers: { 'x-teacher-token': token },
      },
    );
    if (!ok) {
      throw new Error((data.error as string) || "Nazorat yozuvlarini tozalab bo'lmadi.");
    }
    return (data.student as StudentSummaryForTeacher) ?? null;
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localClearStudentCheatLogs(token, studentId);
    }
    throw err;
  }
}

export async function fetchTestDurationMinutes(teacherCode?: string | null): Promise<number> {
  const params = teacherCode?.trim()
    ? `?teacherCode=${encodeURIComponent(teacherCode.trim())}`
    : '';
  try {
    const { ok, data } = await fetchBackendJson(`/api/settings/timer${params}`);
    if (ok && typeof data.testDurationMinutes === 'number') {
      return data.testDurationMinutes;
    }
    return DEFAULT_TEST_DURATION_MINUTES;
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localGetTestDurationMinutes(undefined, teacherCode ?? undefined);
    }
    return DEFAULT_TEST_DURATION_MINUTES;
  }
}

export async function updateTestDurationMinutes(minutes: number): Promise<number> {
  const token = getSavedTeacherToken();
  if (!token) {
    throw new Error("O'qituvchi sessiyasi topilmadi.");
  }
  try {
    const { ok, data } = await fetchBackendJson('/api/teacher/test-timer', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-teacher-token': token,
      },
      body: JSON.stringify({ minutes }),
    });
    if (!ok) {
      throw new Error((data.error as string) || "Taymer vaqtini yangilab bo'lmadi.");
    }
    return typeof data.testDurationMinutes === 'number'
      ? data.testDurationMinutes
      : minutes;
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localUpdateTestDurationMinutes(token, minutes);
    }
    throw err;
  }
}

export async function fetchLeaderboard(options?: {
  scope?: LeaderboardScope;
  teacherCode?: string | null;
  className?: string | null;
  selectedClass?: string;
  searchQuery?: string;
}): Promise<LeaderboardEntry[]> {
  const params = new URLSearchParams();
  if (options?.scope) params.set('scope', options.scope);
  if (options?.teacherCode) params.set('teacherCode', options.teacherCode);
  if (options?.className) params.set('className', options.className);
  if (options?.selectedClass && options.selectedClass !== 'ALL') {
    params.set('selectedClass', options.selectedClass);
  }
  if (options?.searchQuery?.trim()) params.set('search', options.searchQuery.trim());

  const qs = params.toString();
  try {
    const { ok, data } = await fetchBackendJson(`/api/leaderboard${qs ? `?${qs}` : ''}`);
    if (ok && Array.isArray(data.entries)) {
      return data.entries as LeaderboardEntry[];
    }
  } catch (err) {
    if (err instanceof BackendUnavailableError) {
      return localGetLeaderboard(options);
    }
  }

  return fetchFirebaseLeaderboard();
}

export async function requestAiReviewRecommendations(params: {
  studentId?: string;
  studentName: string;
  scopeLabel: string;
  audience: 'student' | 'teacher';
  cacheKey: string;
  mistakes: readonly AiMistakeInput[];
}): Promise<{
  recommendation: AiReviewRecommendation;
  profile: StudentSummaryForTeacher | null;
}> {
  const studentToken = getSavedStudentToken();
  const teacherToken = getSavedTeacherToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (params.audience === 'teacher' && teacherToken) {
    headers['x-teacher-token'] = teacherToken;
  } else if (studentToken) {
    headers['x-student-token'] = studentToken;
  } else if (teacherToken) {
    headers['x-teacher-token'] = teacherToken;
  }

  const endpoints = [
    '/api/ai/review-recommendations',
    '/.netlify/functions/ai-review-recommendations',
  ];

  let lastUnavailableErr: BackendUnavailableError | null = null;
  for (const endpoint of endpoints) {
    try {
      const { ok, data } = await fetchBackendJson(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(params),
      });

      if (!ok) {
        throw new Error(
          (data.error as string) || 'AI tavsiyalarini olishda xatolik yuz berdi.',
        );
      }

      const recommendation = data.recommendation as AiReviewRecommendation;
      const serverProfile = (data.profile as StudentSummaryForTeacher | null) ?? null;
      const savedProfile =
        serverProfile ??
        localSaveAiRecommendation({
          studentToken,
          teacherToken,
          studentId: params.studentId,
          cacheKey: params.cacheKey,
          recommendation,
        });

      return {
        recommendation,
        profile: savedProfile,
      };
    } catch (err) {
      if (err instanceof BackendUnavailableError) {
        lastUnavailableErr = err;
        continue;
      }
      throw err;
    }
  }

  if (lastUnavailableErr && typeof lastUnavailableErr.status === 'number' && lastUnavailableErr.status >= 500) {
    throw new Error(
      `AI serverida vaqtinchalik xatolik yuz berdi (HTTP ${lastUnavailableErr.status}).`,
    );
  }
  throw new Error(
    'Bulutli Gemini AI serveri ulanmagan (statik muhit yoki GEMINI_API_KEY sozlanmagan).',
  );
}
