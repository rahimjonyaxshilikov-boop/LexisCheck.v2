import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiReviewRecommendation,
  LeaderboardEntry,
  LeaderboardScope,
  RecordCheatEventPayload,
  StudentProfile,
  StudentSummaryForTeacher,
  TeacherDirectoryInfo,
  TeacherProfile,
  TestAttempt,
  UnitCheatSummary,
} from '../types/quiz';
import {
  applyCheatEventToLogs,
  summarizeStudentCheatLogs,
} from '../utils/antiCheat';
import {
  filterLeaderboardEntries,
  generateTeacherCodeCandidate,
  normalizeTeacherCode,
  normalizeTeacherUsername,
  rankLeaderboardEntries,
  type TeacherRegistrationInput,
  validateTeacherRegistrationInput,
} from '../utils/leaderboard';
import {
  buildStudentKey,
  buildStudentTokenBagKey,
  calculateStudentAggregates,
  DEFAULT_TEST_DURATION_MINUTES,
  isValidSchoolClass,
  looksLikeUzbekSurname,
  normalizeComparableText,
  normalizeSchoolClassName,
  normalizeStudentName,
  TOTAL_UNITS,
  validateStudentNameOrder,
  validateTestDurationMinutes,
} from '../utils/quizEngine';

const DEFAULT_TEACHER_ID = 'teacher_default';
const DEFAULT_TEACHER_USERNAME = 'jalolova';
const DEFAULT_TEACHER_FULLNAME = 'Dilnoza Jalolova';
const DEFAULT_TEACHER_SCHOOL = 'Asosiy maktab';
const DEFAULT_TEACHER_CODE = 'JLL-2026';
const DEFAULT_TEACHER_PASSWORD = 'Jalolova@2026';

export interface StoredTeacher {
  id: string;
  fullName: string;
  schoolName: string;
  username: string;
  normalizedUsername: string;
  teacherCode: string;
  passwordHash: string;
  testDurationMinutes: number;
  tokens: string[];
  createdAt: string;
}

export interface StoredStudent {
  id: string;
  fullName: string;
  className: string;
  teacherId?: string | null;
  teacherCode?: string | null;
  normalizedKey: string;
  secretToken: string;
  studiedUnits?: number[];
  attempts: TestAttempt[];
  cheatLogs?: UnitCheatSummary[];
  aiRecommendations?: Record<string, AiReviewRecommendation>;
  createdAt: string;
}

export interface PersistedDatabase {
  teacherPasswordHash?: string;
  cheaterCodeHash?: string;
  testDurationMinutes?: number;
  teacherTokens?: string[];
  teachers?: StoredTeacher[];
  students: StoredStudent[];
}

function hashPassword(password: string, salt?: string): string {
  const usedSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, usedSalt, 64).toString('hex');
  return `${usedSalt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function safeTokenMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function toTeacherProfile(teacher: StoredTeacher): TeacherProfile {
  return {
    id: teacher.id,
    fullName: teacher.fullName,
    schoolName: teacher.schoolName,
    username: teacher.username,
    teacherCode: teacher.teacherCode,
    testDurationMinutes: teacher.testDurationMinutes,
    authSource: 'server',
    createdAt: teacher.createdAt,
  };
}

function toTeacherDirectoryInfo(teacher: StoredTeacher): TeacherDirectoryInfo {
  return {
    teacherId: teacher.id,
    teacherCode: teacher.teacherCode,
    teacherName: teacher.fullName,
    schoolName: teacher.schoolName,
    testDurationMinutes: teacher.testDurationMinutes,
  };
}

export class AppStore {
  private readonly filePath: string;
  private db: PersistedDatabase;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.db = this.loadOrInit();
  }

  private getDefaultTeacher(): StoredTeacher {
    return (
      this.db.teachers?.find((t) => t.id === DEFAULT_TEACHER_ID) ??
      this.db.teachers![0]
    );
  }

  private findTeacherById(id: string | null | undefined): StoredTeacher | undefined {
    if (!id) return undefined;
    return this.db.teachers?.find((t) => t.id === id);
  }

  private findTeacherByCodeInternal(rawCode: string | null | undefined): StoredTeacher | undefined {
    const code = normalizeTeacherCode(rawCode);
    if (!code) return undefined;
    return this.db.teachers?.find((t) => normalizeTeacherCode(t.teacherCode) === code);
  }

  private findTeacherByToken(token: string | undefined): StoredTeacher | undefined {
    if (!token) return undefined;
    return this.db.teachers?.find((teacher) =>
      teacher.tokens.some((t) => safeTokenMatch(token, t)),
    );
  }

  private toStudentProfile(student: StoredStudent): StudentProfile {
    const agg = calculateStudentAggregates(student.attempts);
    const sortedAttempts = [...student.attempts].sort(
      (a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime(),
    );
    const studiedSet = new Set<number>(
      Array.isArray(student.studiedUnits) ? student.studiedUnits : [],
    );
    for (const u of agg.completedUnits) {
      studiedSet.add(u);
    }
    const studiedUnits = Array.from(studiedSet).sort((a, b) => a - b);

    const cheatLogs: UnitCheatSummary[] = Array.isArray(student.cheatLogs)
      ? [...student.cheatLogs].sort(
          (a, b) => new Date(b.lastEventAt).getTime() - new Date(a.lastEventAt).getTime(),
        )
      : [];

    const teacher =
      this.findTeacherById(student.teacherId) ??
      this.findTeacherByCodeInternal(student.teacherCode) ??
      this.getDefaultTeacher();

    return {
      id: student.id,
      fullName: student.fullName,
      className: student.className,
      teacherId: teacher?.id ?? null,
      teacherCode: teacher?.teacherCode ?? student.teacherCode ?? null,
      teacherName: teacher?.fullName ?? null,
      schoolName: teacher?.schoolName ?? null,
      totalPoints: agg.totalPoints,
      completedUnits: agg.completedUnits,
      studiedUnits,
      averagePercentage: agg.averagePercentage,
      attempts: sortedAttempts,
      cheatLogs,
      cheatOverview: summarizeStudentCheatLogs(cheatLogs),
      aiRecommendations: student.aiRecommendations ?? {},
      createdAt: student.createdAt,
    };
  }

  private toTeacherSummary(student: StoredStudent): StudentSummaryForTeacher {
    const profile = this.toStudentProfile(student);
    const lastActiveAt =
      profile.attempts.length > 0 ? profile.attempts[0].completedAt : student.createdAt;
    return {
      ...profile,
      lastActiveAt,
    };
  }

  private generateUniqueTeacherCode(): string {
    for (let i = 0; i < 16; i++) {
      const candidate = generateTeacherCodeCandidate('UST');
      if (!this.findTeacherByCodeInternal(candidate)) {
        return candidate;
      }
    }
    return `UST-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  }

  private loadOrInit(): PersistedDatabase {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedDatabase>;
        if (Array.isArray(parsed.students)) {
          const validatedTimer = validateTestDurationMinutes(parsed.testDurationMinutes);
          const legacyTimer = validatedTimer.ok
            ? validatedTimer.minutes
            : DEFAULT_TEST_DURATION_MINUTES;

          let teachers: StoredTeacher[] = Array.isArray(parsed.teachers)
            ? parsed.teachers.filter(
                (t): t is StoredTeacher =>
                  Boolean(t && typeof t.id === 'string' && typeof t.passwordHash === 'string'),
              )
            : [];

          let needsPersist = false;
          if (teachers.length === 0) {
            teachers = [
              {
                id: DEFAULT_TEACHER_ID,
                fullName: DEFAULT_TEACHER_FULLNAME,
                schoolName: DEFAULT_TEACHER_SCHOOL,
                username: DEFAULT_TEACHER_USERNAME,
                normalizedUsername: DEFAULT_TEACHER_USERNAME,
                teacherCode: DEFAULT_TEACHER_CODE,
                passwordHash:
                  typeof parsed.teacherPasswordHash === 'string'
                    ? parsed.teacherPasswordHash
                    : hashPassword(DEFAULT_TEACHER_PASSWORD),
                testDurationMinutes: legacyTimer,
                tokens: Array.isArray(parsed.teacherTokens) ? parsed.teacherTokens : [],
                createdAt: new Date().toISOString(),
              },
            ];
            needsPersist = true;
          }

          const students = parsed.students.map((s) => {
            if (!s.teacherId) {
              needsPersist = true;
              return {
                ...s,
                teacherId: DEFAULT_TEACHER_ID,
                teacherCode: s.teacherCode ?? DEFAULT_TEACHER_CODE,
              };
            }
            return s;
          });

          const loaded: PersistedDatabase = {
            teachers,
            testDurationMinutes: legacyTimer,
            students,
          };
          if (needsPersist) {
            this.writeAtomic(loaded);
          }
          return loaded;
        }
      } catch {
        // Re-initialize cleanly if file is corrupted
      }
    }

    const defaultTeacher: StoredTeacher = {
      id: DEFAULT_TEACHER_ID,
      fullName: DEFAULT_TEACHER_FULLNAME,
      schoolName: DEFAULT_TEACHER_SCHOOL,
      username: DEFAULT_TEACHER_USERNAME,
      normalizedUsername: DEFAULT_TEACHER_USERNAME,
      teacherCode: DEFAULT_TEACHER_CODE,
      passwordHash: hashPassword(DEFAULT_TEACHER_PASSWORD),
      testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
      tokens: [],
      createdAt: new Date().toISOString(),
    };

    const initial: PersistedDatabase = {
      teachers: [defaultTeacher],
      testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
      students: [],
    };
    this.writeAtomic(initial);
    return initial;
  }

  private writeAtomic(data: PersistedDatabase): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  private persist(): void {
    this.writeAtomic(this.db);
  }

  lookupTeacherByCode(rawCode: string | undefined): TeacherDirectoryInfo | null {
    const teacher = this.findTeacherByCodeInternal(rawCode);
    return teacher ? toTeacherDirectoryInfo(teacher) : null;
  }

  registerTeacher(
    input: TeacherRegistrationInput,
  ):
    | { ok: true; token: string; teacher: TeacherProfile }
    | { ok: false; error: string } {
    const check = validateTeacherRegistrationInput(input);
    if (!check.ok) {
      return check;
    }

    const duplicate = this.db.teachers?.find(
      (t) => t.normalizedUsername === check.data.normalizedUsername,
    );
    if (duplicate) {
      return {
        ok: false,
        error: "Bu login allaqachon ro'yxatdan o'tgan. Boshqa login tanlang yoki tizimga kiring.",
      };
    }

    const token = crypto.randomBytes(24).toString('hex');
    const teacher: StoredTeacher = {
      id: crypto.randomUUID(),
      fullName: check.data.fullName,
      schoolName: check.data.schoolName,
      username: check.data.username,
      normalizedUsername: check.data.normalizedUsername,
      teacherCode: this.generateUniqueTeacherCode(),
      passwordHash: hashPassword(input.password),
      testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
      tokens: [token],
      createdAt: new Date().toISOString(),
    };

    this.db.teachers = [...(this.db.teachers ?? []), teacher];
    this.persist();

    return {
      ok: true,
      token,
      teacher: toTeacherProfile(teacher),
    };
  }

  loginTeacher(
    identifierOrPassword: string,
    maybePassword?: string,
  ): { ok: true; token: string; teacher: TeacherProfile } | { ok: false; error: string } {
    let targetTeacher: StoredTeacher | undefined;
    let passwordToCheck: string;

    if (typeof maybePassword === 'string') {
      const normalizedUser = normalizeTeacherUsername(identifierOrPassword);
      const normalizedCode = normalizeTeacherCode(identifierOrPassword);
      targetTeacher = this.db.teachers?.find(
        (t) =>
          t.normalizedUsername === normalizedUser ||
          (normalizedCode.length >= 4 && normalizeTeacherCode(t.teacherCode) === normalizedCode),
      );
      passwordToCheck = maybePassword;
    } else {
      targetTeacher = this.getDefaultTeacher();
      passwordToCheck = identifierOrPassword;
    }

    if (!targetTeacher || !passwordToCheck || !verifyPassword(passwordToCheck, targetTeacher.passwordHash)) {
      return { ok: false, error: "Login yoki parol noto'g'ri." };
    }

    const token = crypto.randomBytes(24).toString('hex');
    targetTeacher.tokens = [token, ...targetTeacher.tokens].slice(0, 10);
    this.persist();

    return {
      ok: true,
      token,
      teacher: toTeacherProfile(targetTeacher),
    };
  }

  getTeacherByToken(token: string | undefined): TeacherProfile | null {
    const teacher = this.findTeacherByToken(token);
    return teacher ? toTeacherProfile(teacher) : null;
  }

  isValidTeacherToken(token: string | undefined): boolean {
    return Boolean(this.findTeacherByToken(token));
  }

  enterStudent(
    rawName: string,
    rawClass: string,
    _existingToken?: string,
    rawTeacherCode?: string,
  ):
    | { ok: true; status: 'created' | 'resumed'; profile: StudentProfile; token: string }
    | {
        ok: false;
        code: 'INVALID_INPUT' | 'SURNAME_FIRST' | 'INVALID_TEACHER_CODE';
        error: string;
        suggestedName?: string;
      } {
    const nameCheck = validateStudentNameOrder(rawName);
    if (!nameCheck.ok) {
      return nameCheck;
    }

    const fullName = nameCheck.fullName;
    const className = normalizeSchoolClassName(rawClass);

    if (!isValidSchoolClass(className)) {
      return {
        ok: false,
        code: 'INVALID_INPUT',
        error: "Sinf noto'g'ri kiritilgan. Ro'yxatdan tanlang yoki to'g'ri sinf yozing (masalan: 6-02, 8-\"D\", 11-A).",
      };
    }

    const cleanedCode = normalizeTeacherCode(rawTeacherCode);
    let targetTeacher = this.getDefaultTeacher();
    if (cleanedCode) {
      const foundTeacher = this.findTeacherByCodeInternal(cleanedCode);
      if (!foundTeacher) {
        return {
          ok: false,
          code: 'INVALID_TEACHER_CODE',
          error: `"${cleanedCode}" ustoz kodi topilmadi. Ustozingizdan to'g'ri kodni so'rang yoki bo'sh qoldiring.`,
        };
      }
      targetTeacher = foundTeacher;
    }

    const scopeTeacherId = targetTeacher.id;
    const normalizedKey = `${scopeTeacherId}::${buildStudentKey(fullName, className)}`;
    const baseKey = buildStudentKey(fullName, className);
    const tokenBagKey = buildStudentTokenBagKey(fullName, className);

    const exactMatch = this.db.students.find(
      (s) =>
        (s.teacherId ?? DEFAULT_TEACHER_ID) === scopeTeacherId &&
        buildStudentKey(s.fullName, s.className) === baseKey,
    );
    if (exactMatch) {
      return {
        ok: true,
        status: 'resumed',
        profile: this.toStudentProfile(exactMatch),
        token: exactMatch.secretToken,
      };
    }

    // Detect same person with swapped first/last name in the same teacher + class
    const swappedMatch = this.db.students.find(
      (s) =>
        (s.teacherId ?? DEFAULT_TEACHER_ID) === scopeTeacherId &&
        buildStudentTokenBagKey(s.fullName, s.className) === tokenBagKey,
    );
    if (swappedMatch) {
      const existingFirstToken = swappedMatch.fullName.trim().split(/\s+/)[0] ?? '';
      if (looksLikeUzbekSurname(existingFirstToken)) {
        swappedMatch.fullName = fullName;
        swappedMatch.normalizedKey = normalizedKey;
        this.persist();
        return {
          ok: true,
          status: 'resumed',
          profile: this.toStudentProfile(swappedMatch),
          token: swappedMatch.secretToken,
        };
      }
      return {
        ok: false,
        code: 'SURNAME_FIRST',
        error: `Avval ismingizni, keyin familiyangizni yozing (masalan: ${swappedMatch.fullName}).`,
        suggestedName: swappedMatch.fullName,
      };
    }

    const newStudent: StoredStudent = {
      id: crypto.randomUUID(),
      fullName,
      className,
      teacherId: scopeTeacherId,
      teacherCode: targetTeacher.teacherCode,
      normalizedKey,
      secretToken: crypto.randomBytes(24).toString('hex'),
      studiedUnits: [],
      attempts: [],
      cheatLogs: [],
      createdAt: new Date().toISOString(),
    };

    this.db.students.push(newStudent);
    this.persist();

    return {
      ok: true,
      status: 'created',
      profile: this.toStudentProfile(newStudent),
      token: newStudent.secretToken,
    };
  }

  linkStudentToTeacher(
    token: string | undefined,
    rawTeacherCode: string,
  ): { ok: true; profile: StudentProfile } | { ok: false; error: string } {
    if (!token) {
      return { ok: false, error: 'Sessiya topilmadi. Qaytadan kiring.' };
    }
    const student = this.db.students.find((s) => safeTokenMatch(token, s.secretToken));
    if (!student) {
      return { ok: false, error: "Akkaunt topilmadi." };
    }

    const targetTeacher = this.findTeacherByCodeInternal(rawTeacherCode);
    if (!targetTeacher) {
      return { ok: false, error: "Kiritilgan ustoz kodi topilmadi." };
    }

    student.teacherId = targetTeacher.id;
    student.teacherCode = targetTeacher.teacherCode;
    student.normalizedKey = `${targetTeacher.id}::${buildStudentKey(student.fullName, student.className)}`;
    this.persist();

    return {
      ok: true,
      profile: this.toStudentProfile(student),
    };
  }

  lookupStudent(
    rawName: string,
    rawClass?: string,
    rawTeacherCode?: string,
  ):
    | {
        found: true;
        exactClassMatch: boolean;
        reversedOrder: boolean;
        fullName: string;
        className: string;
        teacherCode: string | null;
        teacherName: string | null;
        totalPoints: number;
        completedUnitsCount: number;
        attemptsCount: number;
      }
    | { found: false } {
    const fullName = normalizeStudentName(rawName);
    const parts = fullName.split(' ').filter(Boolean);
    if (fullName.length < 3 || parts.length < 2) {
      return { found: false };
    }

    const cleanedCode = normalizeTeacherCode(rawTeacherCode);
    const scopedTeacher = cleanedCode
      ? this.findTeacherByCodeInternal(cleanedCode)
      : this.getDefaultTeacher();
    if (cleanedCode && !scopedTeacher) {
      return { found: false };
    }
    const targetTeacherId = scopedTeacher?.id ?? DEFAULT_TEACHER_ID;
    const scopedStudents = this.db.students.filter(
      (s) => (s.teacherId ?? DEFAULT_TEACHER_ID) === targetTeacherId,
    );

    const trimmedClass = rawClass ? normalizeSchoolClassName(rawClass) : undefined;
    const targetExact = normalizeComparableText(fullName);
    const targetBag = normalizeComparableText(fullName).split(' ').filter(Boolean).sort().join('|');

    let match: StoredStudent | undefined;
    let exactClassMatch = false;
    let reversedOrder = false;

    if (trimmedClass && isValidSchoolClass(trimmedClass)) {
      const exactKey = buildStudentKey(fullName, trimmedClass);
      match = scopedStudents.find((s) => buildStudentKey(s.fullName, s.className) === exactKey);
      if (match) {
        exactClassMatch = true;
      } else {
        const bagKey = buildStudentTokenBagKey(fullName, trimmedClass);
        match = scopedStudents.find(
          (s) => buildStudentTokenBagKey(s.fullName, s.className) === bagKey,
        );
        if (match) {
          exactClassMatch = true;
          const matchFirstToken = match.fullName.trim().split(/\s+/)[0] ?? '';
          reversedOrder = looksLikeUzbekSurname(parts[0]) || !looksLikeUzbekSurname(matchFirstToken);
        }
      }
    }

    if (!match) {
      match = scopedStudents.find(
        (s) => normalizeComparableText(s.fullName) === targetExact,
      );
      if (!match) {
        match = scopedStudents.find(
          (s) =>
            normalizeComparableText(s.fullName).split(' ').filter(Boolean).sort().join('|') ===
            targetBag,
        );
        if (match) {
          const matchFirstToken = match.fullName.trim().split(/\s+/)[0] ?? '';
          reversedOrder = looksLikeUzbekSurname(parts[0]) || !looksLikeUzbekSurname(matchFirstToken);
        }
      }
    }

    if (!match) return { found: false };
    const profile = this.toStudentProfile(match);
    return {
      found: true,
      exactClassMatch,
      reversedOrder,
      fullName: profile.fullName,
      className: profile.className,
      teacherCode: profile.teacherCode ?? null,
      teacherName: profile.teacherName ?? null,
      totalPoints: profile.totalPoints,
      completedUnitsCount: profile.completedUnits.length,
      attemptsCount: profile.attempts.length,
    };
  }

  getStudentByToken(token: string | undefined): StudentProfile | null {
    if (!token) return null;
    const found = this.db.students.find((s) => safeTokenMatch(token, s.secretToken));
    return found ? this.toStudentProfile(found) : null;
  }

  recordAttempt(
    token: string | undefined,
    attempt: Omit<TestAttempt, 'id' | 'completedAt'>,
  ): { ok: true; profile: StudentProfile; attempt: TestAttempt } | { ok: false; error: string } {
    if (!token) {
      return { ok: false, error: 'Sessiya topilmadi. Qaytadan kiring.' };
    }
    const found = this.db.students.find((s) => safeTokenMatch(token, s.secretToken));
    if (!found) {
      return { ok: false, error: "Akkaunt topilmadi yoki ruxsat yo'q." };
    }

    const savedAttempt: TestAttempt = {
      ...attempt,
      id: crypto.randomUUID(),
      completedAt: new Date().toISOString(),
    };

    found.attempts.push(savedAttempt);
    this.persist();

    return {
      ok: true,
      profile: this.toStudentProfile(found),
      attempt: savedAttempt,
    };
  }

  markUnitStudied(
    token: string | undefined,
    unitNumber: number,
  ): { ok: true; profile: StudentProfile } | { ok: false; error: string } {
    if (!token) {
      return { ok: false, error: 'Sessiya topilmadi. Qaytadan kiring.' };
    }
    const found = this.db.students.find((s) => safeTokenMatch(token, s.secretToken));
    if (!found) {
      return { ok: false, error: "Akkaunt topilmadi yoki ruxsat yo'q." };
    }
    if (!Number.isInteger(unitNumber) || unitNumber < 1 || unitNumber > TOTAL_UNITS) {
      return { ok: false, error: "Unit raqami noto'g'ri." };
    }
    const current = Array.isArray(found.studiedUnits) ? found.studiedUnits : [];
    if (!current.includes(unitNumber)) {
      found.studiedUnits = [...current, unitNumber].sort((a, b) => a - b);
      this.persist();
    }
    return {
      ok: true,
      profile: this.toStudentProfile(found),
    };
  }

  recordCheatEvent(
    token: string | undefined,
    payload: RecordCheatEventPayload,
  ): { ok: true; profile: StudentProfile } | { ok: false; error: string } {
    if (!token) {
      return { ok: false, error: 'Sessiya topilmadi. Qaytadan kiring.' };
    }
    const found = this.db.students.find((s) => safeTokenMatch(token, s.secretToken));
    if (!found) {
      return { ok: false, error: "Akkaunt topilmadi yoki ruxsat yo'q." };
    }
    if (
      !Number.isInteger(payload.unitNumber) ||
      payload.unitNumber < 1 ||
      payload.unitNumber > TOTAL_UNITS
    ) {
      return { ok: false, error: "Unit raqami noto'g'ri." };
    }

    found.cheatLogs = applyCheatEventToLogs(found.cheatLogs, payload);
    this.persist();
    return {
      ok: true,
      profile: this.toStudentProfile(found),
    };
  }

  changeTeacherPassword(
    token: string | undefined,
    oldPassword: string,
    newPassword: string,
    confirmPassword: string,
  ): { ok: true } | { ok: false; error: string } {
    const teacher = this.findTeacherByToken(token);
    if (!teacher) {
      return { ok: false, error: "O'qituvchi sessiyasi yaroqsiz. Qaytadan kiring." };
    }
    if (!verifyPassword(oldPassword, teacher.passwordHash)) {
      return { ok: false, error: "Eski parol noto'g'ri kiritildi." };
    }
    if (newPassword.length < 6) {
      return {
        ok: false,
        error: "Yangi parol kamida 6 ta belgidan iborat bo'lishi kerak.",
      };
    }
    if (newPassword !== confirmPassword) {
      return {
        ok: false,
        error: 'Yangi parol va tasdiqlash paroli bir-biriga mos kelmadi.',
      };
    }
    if (newPassword === oldPassword) {
      return {
        ok: false,
        error: "Yangi parol eski paroldan farq qilishi kerak.",
      };
    }

    teacher.passwordHash = hashPassword(newPassword);
    this.persist();
    return { ok: true };
  }

  getTestDurationMinutes(rawTeacherCode?: string): number {
    const teacher = rawTeacherCode
      ? this.findTeacherByCodeInternal(rawTeacherCode)
      : this.getDefaultTeacher();
    const validated = validateTestDurationMinutes(
      teacher?.testDurationMinutes ?? this.db.testDurationMinutes,
    );
    return validated.ok ? validated.minutes : DEFAULT_TEST_DURATION_MINUTES;
  }

  setTestDurationMinutes(
    token: string | undefined,
    minutes: unknown,
  ): { ok: true; testDurationMinutes: number } | { ok: false; error: string } {
    const teacher = this.findTeacherByToken(token);
    if (!teacher) {
      return { ok: false, error: "O'qituvchi sessiyasi yaroqsiz. Qaytadan kiring." };
    }
    const validated = validateTestDurationMinutes(minutes);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }
    teacher.testDurationMinutes = validated.minutes;
    if (teacher.id === DEFAULT_TEACHER_ID) {
      this.db.testDurationMinutes = validated.minutes;
    }
    this.persist();
    return { ok: true, testDurationMinutes: validated.minutes };
  }

  getTeacherDashboard(token: string | undefined):
    | { ok: true; teacher: TeacherProfile; students: StudentSummaryForTeacher[] }
    | { ok: false; error: string } {
    const teacher = this.findTeacherByToken(token);
    if (!teacher) {
      return { ok: false, error: "Ruxsat yo'q." };
    }
    const students = this.db.students
      .filter((s) => (s.teacherId ?? DEFAULT_TEACHER_ID) === teacher.id)
      .map((s) => this.toTeacherSummary(s))
      .sort((a, b) => b.totalPoints - a.totalPoints);
    return { ok: true, teacher: toTeacherProfile(teacher), students };
  }

  removeStudentAccount(
    token: string | undefined,
    studentId: string,
  ): { ok: true } | { ok: false; code: 'UNAUTHORIZED' | 'NOT_FOUND' | 'FORBIDDEN'; error: string } {
    const teacher = this.findTeacherByToken(token);
    if (!teacher) {
      return { ok: false, code: 'UNAUTHORIZED', error: "Ruxsat yo'q." };
    }
    const idx = this.db.students.findIndex((s) => s.id === studentId);
    if (idx === -1) {
      return { ok: false, code: 'NOT_FOUND', error: "O'quvchi topilmadi." };
    }
    const target = this.db.students[idx];
    if ((target.teacherId ?? DEFAULT_TEACHER_ID) !== teacher.id) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        error: "Siz faqat o'zingizga biriktirilgan o'quvchilarni o'chira olasiz.",
      };
    }
    this.db.students.splice(idx, 1);
    this.persist();
    return { ok: true };
  }

  clearStudentCheatLogs(
    token: string | undefined,
    studentId: string,
  ):
    | { ok: true; student: StudentSummaryForTeacher }
    | { ok: false; code: 'UNAUTHORIZED' | 'NOT_FOUND' | 'FORBIDDEN'; error: string } {
    const teacher = this.findTeacherByToken(token);
    if (!teacher) {
      return { ok: false, code: 'UNAUTHORIZED', error: "Ruxsat yo'q." };
    }
    const student = this.db.students.find((s) => s.id === studentId);
    if (!student) {
      return { ok: false, code: 'NOT_FOUND', error: "O'quvchi topilmadi." };
    }
    if ((student.teacherId ?? DEFAULT_TEACHER_ID) !== teacher.id) {
      return {
        ok: false,
        code: 'FORBIDDEN',
        error: "Boshqa ustoz o'quvchisining nazorat yozuvini o'zgartirish mumkin emas.",
      };
    }
    student.cheatLogs = [];
    this.persist();
    return { ok: true, student: this.toTeacherSummary(student) };
  }

  saveAiRecommendation(params: {
    studentToken?: string;
    teacherToken?: string;
    studentId?: string;
    cacheKey: string;
    recommendation: AiReviewRecommendation;
  }): StudentSummaryForTeacher | null {
    const cleanKey = params.cacheKey.trim().slice(0, 120);
    if (!cleanKey) return null;

    let target: StoredStudent | undefined;
    const teacher = this.findTeacherByToken(params.teacherToken);
    if (teacher && params.studentId) {
      const candidate = this.db.students.find((s) => s.id === params.studentId);
      if (candidate && (candidate.teacherId ?? DEFAULT_TEACHER_ID) === teacher.id) {
        target = candidate;
      }
    } else if (params.studentToken) {
      target = this.db.students.find((s) => safeTokenMatch(params.studentToken!, s.secretToken));
    }

    if (!target) return null;

    const existing = target.aiRecommendations ?? {};
    const entries = Object.entries({ ...existing, [cleanKey]: params.recommendation })
      .sort((a, b) => new Date(b[1].generatedAt).getTime() - new Date(a[1].generatedAt).getTime())
      .slice(0, 30);

    target.aiRecommendations = Object.fromEntries(entries);
    this.persist();
    return this.toTeacherSummary(target);
  }

  getLeaderboard(options?: {
    scope?: LeaderboardScope;
    teacherCode?: string | null;
    className?: string | null;
    selectedClass?: string;
    searchQuery?: string;
  }): LeaderboardEntry[] {
    const allRanked = rankLeaderboardEntries(
      this.db.students.map((s) => {
        const profile = this.toStudentProfile(s);
        const lastActiveAt =
          profile.attempts.length > 0 ? profile.attempts[0].completedAt : profile.createdAt;
        return {
          id: profile.id,
          fullName: profile.fullName,
          className: profile.className,
          teacherId: profile.teacherId ?? DEFAULT_TEACHER_ID,
          teacherCode: profile.teacherCode ?? DEFAULT_TEACHER_CODE,
          teacherName: profile.teacherName ?? DEFAULT_TEACHER_FULLNAME,
          schoolName: profile.schoolName ?? DEFAULT_TEACHER_SCHOOL,
          totalPoints: profile.totalPoints,
          completedUnitsCount: profile.completedUnits.length,
          averagePercentage: profile.averagePercentage,
          attemptsCount: profile.attempts.length,
          lastActiveAt,
        };
      }),
    );

    if (!options) return allRanked;
    return filterLeaderboardEntries(allRanked, {
      scope: options.scope ?? 'all',
      teacherCode: options.teacherCode,
      studentClassName: options.className,
      selectedClass: options.selectedClass,
      searchQuery: options.searchQuery,
    });
  }
}
