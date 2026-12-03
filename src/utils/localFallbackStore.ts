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
} from './antiCheat';
import {
  filterLeaderboardEntries,
  generateTeacherCodeCandidate,
  normalizeTeacherCode,
  normalizeTeacherUsername,
  rankLeaderboardEntries,
  type TeacherRegistrationInput,
  validateTeacherRegistrationInput,
} from './leaderboard';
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
  validateStudentNameOrder,
  validateTestDurationMinutes,
} from './quizEngine';

export class LocalStudentEntryError extends Error {
  code: string;
  suggestedName?: string;

  constructor(message: string, code: string, suggestedName?: string) {
    super(message);
    this.name = 'LocalStudentEntryError';
    this.code = code;
    this.suggestedName = suggestedName;
  }
}

const LOCAL_DB_KEY = 'lexischeck_local_db_v1';
const DEFAULT_TEACHER_ID = 'teacher_default';
const DEFAULT_TEACHER_USERNAME = 'jalolova';
const DEFAULT_TEACHER_FULLNAME = 'Dilnoza Jalolova';
const DEFAULT_TEACHER_SCHOOL = 'Asosiy maktab';
const DEFAULT_TEACHER_CODE = 'JLL-2026';
const DEFAULT_TEACHER_HASH =
  'lexischeck_salt_2026:26892f86af0f5b04678fc3c063f9caab08b4356ab0e601a48ab244f026fcdb48';

interface StoredLocalTeacher {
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

interface StoredLocalStudent {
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

interface LocalDatabase {
  teacherPasswordHash?: string;
  cheaterCodeHash?: string;
  testDurationMinutes?: number;
  teacherTokens?: string[];
  teachers?: StoredLocalTeacher[];
  students: StoredLocalStudent[];
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getStorage(custom?: StorageLike): StorageLike {
  if (custom) return custom;
  if (typeof localStorage !== 'undefined') return localStorage;
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };
}

function randomToken(bytes = 20): string {
  const arr = new Uint8Array(bytes);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < bytes; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id-${randomToken(12)}`;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('WebCrypto SHA-256 is unavailable in this browser.');
}

async function hashTeacherPassword(password: string, salt?: string): Promise<string> {
  const usedSalt = salt ?? randomToken(12);
  const digest = await sha256Hex(`${usedSalt}:${password}`);
  return `${usedSalt}:${digest}`;
}

async function verifyTeacherPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const [salt, expected] = storedHash.split(':');
  if (!salt || !expected) return false;
  const actual = await sha256Hex(`${salt}:${password}`);
  return actual === expected;
}

function saveDb(storage: StorageLike, db: LocalDatabase): void {
  storage.setItem(LOCAL_DB_KEY, JSON.stringify(db));
}

function loadDb(storage: StorageLike): LocalDatabase {
  try {
    const raw = storage.getItem(LOCAL_DB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalDatabase>;
      if (Array.isArray(parsed.students)) {
        const validatedTimer = validateTestDurationMinutes(parsed.testDurationMinutes);
        const legacyTimer = validatedTimer.ok
          ? validatedTimer.minutes
          : DEFAULT_TEST_DURATION_MINUTES;

        let teachers: StoredLocalTeacher[] = Array.isArray(parsed.teachers)
          ? parsed.teachers.filter(
              (t): t is StoredLocalTeacher =>
                Boolean(t && typeof t.id === 'string' && typeof t.passwordHash === 'string'),
            )
          : [];

        let needsSave = false;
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
                  : DEFAULT_TEACHER_HASH,
              testDurationMinutes: legacyTimer,
              tokens: Array.isArray(parsed.teacherTokens) ? parsed.teacherTokens : [],
              createdAt: new Date().toISOString(),
            },
          ];
          needsSave = true;
        }

        const students = parsed.students.map((s) => {
          if (!s.teacherId) {
            needsSave = true;
            return {
              ...s,
              teacherId: DEFAULT_TEACHER_ID,
              teacherCode: s.teacherCode ?? DEFAULT_TEACHER_CODE,
            };
          }
          return s;
        });

        const loaded: LocalDatabase = {
          teachers,
          testDurationMinutes: legacyTimer,
          students,
        };
        if (needsSave) saveDb(storage, loaded);
        return loaded;
      }
    }
  } catch {
    // Ignore corrupted local storage
  }

  const initial: LocalDatabase = {
    teachers: [
      {
        id: DEFAULT_TEACHER_ID,
        fullName: DEFAULT_TEACHER_FULLNAME,
        schoolName: DEFAULT_TEACHER_SCHOOL,
        username: DEFAULT_TEACHER_USERNAME,
        normalizedUsername: DEFAULT_TEACHER_USERNAME,
        teacherCode: DEFAULT_TEACHER_CODE,
        passwordHash: DEFAULT_TEACHER_HASH,
        testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
        tokens: [],
        createdAt: new Date().toISOString(),
      },
    ],
    testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
    students: [],
  };
  saveDb(storage, initial);
  return initial;
}

function getDefaultTeacher(db: LocalDatabase): StoredLocalTeacher {
  return db.teachers?.find((t) => t.id === DEFAULT_TEACHER_ID) ?? db.teachers![0];
}

function findTeacherByCode(db: LocalDatabase, rawCode?: string | null): StoredLocalTeacher | undefined {
  const code = normalizeTeacherCode(rawCode);
  if (!code) return undefined;
  return db.teachers?.find((t) => normalizeTeacherCode(t.teacherCode) === code);
}

function findTeacherByToken(db: LocalDatabase, token?: string | null): StoredLocalTeacher | undefined {
  if (!token) return undefined;
  return db.teachers?.find((t) => t.tokens.includes(token));
}

function toTeacherProfile(teacher: StoredLocalTeacher): TeacherProfile {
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

function toProfile(db: LocalDatabase, student: StoredLocalStudent): StudentProfile {
  const agg = calculateStudentAggregates(student.attempts);
  const sortedAttempts = [...student.attempts].sort(
    (a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime(),
  );
  const studiedSet = new Set<number>(
    Array.isArray(student.studiedUnits) ? student.studiedUnits : [],
  );
  for (const u of agg.completedUnits) studiedSet.add(u);

  const cheatLogs: UnitCheatSummary[] = Array.isArray(student.cheatLogs)
    ? [...student.cheatLogs].sort(
        (a, b) => new Date(b.lastEventAt).getTime() - new Date(a.lastEventAt).getTime(),
      )
    : [];

  const teacher =
    db.teachers?.find((t) => t.id === student.teacherId) ??
    findTeacherByCode(db, student.teacherCode) ??
    getDefaultTeacher(db);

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
    studiedUnits: Array.from(studiedSet).sort((a, b) => a - b),
    averagePercentage: agg.averagePercentage,
    attempts: sortedAttempts,
    cheatLogs,
    cheatOverview: summarizeStudentCheatLogs(cheatLogs),
    aiRecommendations: student.aiRecommendations ?? {},
    createdAt: student.createdAt,
  };
}

export function localLookupTeacherByCode(
  rawCode: string,
  customStorage?: StorageLike,
): TeacherDirectoryInfo | null {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const teacher = findTeacherByCode(db, rawCode);
  if (!teacher) return null;
  return {
    teacherId: teacher.id,
    teacherCode: teacher.teacherCode,
    teacherName: teacher.fullName,
    schoolName: teacher.schoolName,
    testDurationMinutes: teacher.testDurationMinutes,
  };
}

export async function localRegisterTeacher(
  input: TeacherRegistrationInput,
  customStorage?: StorageLike,
): Promise<{ token: string; teacher: TeacherProfile }> {
  const check = validateTeacherRegistrationInput(input);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const duplicate = db.teachers?.find(
    (t) => t.normalizedUsername === check.data.normalizedUsername,
  );
  if (duplicate) {
    throw new Error(
      "Bu login allaqachon ro'yxatdan o'tgan. Boshqa login tanlang yoki tizimga kiring.",
    );
  }

  let teacherCode = generateTeacherCodeCandidate('UST');
  while (findTeacherByCode(db, teacherCode)) {
    teacherCode = generateTeacherCodeCandidate('UST');
  }

  const token = randomToken(24);
  const teacher: StoredLocalTeacher = {
    id: randomId(),
    fullName: check.data.fullName,
    schoolName: check.data.schoolName,
    username: check.data.username,
    normalizedUsername: check.data.normalizedUsername,
    teacherCode,
    passwordHash: await hashTeacherPassword(input.password),
    testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
    tokens: [token],
    createdAt: new Date().toISOString(),
  };

  db.teachers = [...(db.teachers ?? []), teacher];
  saveDb(storage, db);
  return { token, teacher: toTeacherProfile(teacher) };
}

export async function localLoginTeacher(
  identifierOrPassword: string,
  maybePasswordOrStorage?: string | StorageLike,
  maybeStorage?: StorageLike,
): Promise<string> {
  const hasTwoStringArgs = typeof maybePasswordOrStorage === 'string';
  const customStorage = hasTwoStringArgs
    ? maybeStorage
    : (maybePasswordOrStorage as StorageLike | undefined);
  const storage = getStorage(customStorage);
  const db = loadDb(storage);

  let targetTeacher: StoredLocalTeacher | undefined;
  let passwordToCheck: string;

  if (hasTwoStringArgs) {
    const normalizedUser = normalizeTeacherUsername(identifierOrPassword);
    const normalizedCode = normalizeTeacherCode(identifierOrPassword);
    targetTeacher = db.teachers?.find(
      (t) =>
        t.normalizedUsername === normalizedUser ||
        (normalizedCode.length >= 4 && normalizeTeacherCode(t.teacherCode) === normalizedCode),
    );
    passwordToCheck = maybePasswordOrStorage;
  } else {
    targetTeacher = getDefaultTeacher(db);
    passwordToCheck = identifierOrPassword;
  }

  if (!targetTeacher || !(await verifyTeacherPassword(passwordToCheck, targetTeacher.passwordHash))) {
    throw new Error("Login yoki parol noto'g'ri.");
  }

  const token = randomToken(24);
  targetTeacher.tokens = [token, ...targetTeacher.tokens].slice(0, 10);
  saveDb(storage, db);
  return token;
}

export function localGetTeacherProfile(
  token: string | null,
  customStorage?: StorageLike,
): TeacherProfile | null {
  if (!token) return null;
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const teacher = findTeacherByToken(db, token);
  return teacher ? toTeacherProfile(teacher) : null;
}

export function localEnterStudent(
  rawName: string,
  rawClass: string,
  _existingToken?: string | null,
  customStorage?: StorageLike,
  rawTeacherCode?: string,
): { status: 'created' | 'resumed'; profile: StudentProfile; token: string } {
  const nameCheck = validateStudentNameOrder(rawName);
  if (!nameCheck.ok) {
    throw new LocalStudentEntryError(
      nameCheck.error,
      nameCheck.code,
      nameCheck.suggestedName,
    );
  }

  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const fullName = nameCheck.fullName;
  const className = normalizeSchoolClassName(rawClass);

  if (!isValidSchoolClass(className)) {
    throw new LocalStudentEntryError(
      "Sinf noto'g'ri kiritilgan. Ro'yxatdan tanlang yoki to'g'ri sinf yozing (masalan: 6-02, 8-\"D\", 11-A).",
      'INVALID_INPUT',
    );
  }

  const cleanedCode = normalizeTeacherCode(rawTeacherCode);
  let targetTeacher = getDefaultTeacher(db);
  if (cleanedCode) {
    const matched = findTeacherByCode(db, cleanedCode);
    if (!matched) {
      throw new LocalStudentEntryError(
        `"${cleanedCode}" ustoz kodi topilmadi.`,
        'INVALID_TEACHER_CODE',
      );
    }
    targetTeacher = matched;
  }

  const scopeTeacherId = targetTeacher.id;
  const normalizedKey = `${scopeTeacherId}::${buildStudentKey(fullName, className)}`;
  const baseKey = buildStudentKey(fullName, className);
  const tokenBagKey = buildStudentTokenBagKey(fullName, className);

  const exactMatch = db.students.find(
    (s) =>
      (s.teacherId ?? DEFAULT_TEACHER_ID) === scopeTeacherId &&
      buildStudentKey(s.fullName, s.className) === baseKey,
  );
  if (exactMatch) {
    return {
      status: 'resumed',
      profile: toProfile(db, exactMatch),
      token: exactMatch.secretToken,
    };
  }

  const swappedMatch = db.students.find(
    (s) =>
      (s.teacherId ?? DEFAULT_TEACHER_ID) === scopeTeacherId &&
      buildStudentTokenBagKey(s.fullName, s.className) === tokenBagKey,
  );
  if (swappedMatch) {
    const existingFirstToken = swappedMatch.fullName.trim().split(/\s+/)[0] ?? '';
    if (looksLikeUzbekSurname(existingFirstToken)) {
      swappedMatch.fullName = fullName;
      swappedMatch.normalizedKey = normalizedKey;
      saveDb(storage, db);
      return {
        status: 'resumed',
        profile: toProfile(db, swappedMatch),
        token: swappedMatch.secretToken,
      };
    }
    throw new LocalStudentEntryError(
      `Avval ismingizni, keyin familiyangizni yozing (masalan: ${swappedMatch.fullName}).`,
      'SURNAME_FIRST',
      swappedMatch.fullName,
    );
  }

  const created: StoredLocalStudent = {
    id: randomId(),
    fullName,
    className,
    teacherId: scopeTeacherId,
    teacherCode: targetTeacher.teacherCode,
    normalizedKey,
    secretToken: randomToken(24),
    studiedUnits: [],
    attempts: [],
    cheatLogs: [],
    createdAt: new Date().toISOString(),
  };
  db.students.push(created);
  saveDb(storage, db);
  return {
    status: 'created',
    profile: toProfile(db, created),
    token: created.secretToken,
  };
}

export function localLinkStudentTeacher(
  token: string,
  rawTeacherCode: string,
  customStorage?: StorageLike,
): StudentProfile {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const student = db.students.find((s) => s.secretToken === token);
  if (!student) {
    throw new Error("O'quvchi sessiyasi topilmadi.");
  }
  const targetTeacher = findTeacherByCode(db, rawTeacherCode);
  if (!targetTeacher) {
    throw new Error("Kiritilgan ustoz kodi topilmadi.");
  }
  student.teacherId = targetTeacher.id;
  student.teacherCode = targetTeacher.teacherCode;
  student.normalizedKey = `${targetTeacher.id}::${buildStudentKey(student.fullName, student.className)}`;
  saveDb(storage, db);
  return toProfile(db, student);
}

export function localLookupStudent(
  rawName: string,
  rawClass?: string,
  customStorage?: StorageLike,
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
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const cleanedCode = normalizeTeacherCode(rawTeacherCode);
  const scopedTeacher = cleanedCode ? findTeacherByCode(db, cleanedCode) : getDefaultTeacher(db);
  if (cleanedCode && !scopedTeacher) {
    return { found: false };
  }
  const targetTeacherId = scopedTeacher?.id ?? DEFAULT_TEACHER_ID;
  const scopedStudents = db.students.filter(
    (s) => (s.teacherId ?? DEFAULT_TEACHER_ID) === targetTeacherId,
  );

  const targetExact = normalizeComparableText(fullName);
  const targetBag = normalizeComparableText(fullName).split(' ').filter(Boolean).sort().join('|');
  const trimmedClass = rawClass ? normalizeSchoolClassName(rawClass) : undefined;

  let match: StoredLocalStudent | undefined;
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
    match = scopedStudents.find((s) => normalizeComparableText(s.fullName) === targetExact);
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
  const profile = toProfile(db, match);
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

export function localGetStudentByToken(
  token: string | null,
  customStorage?: StorageLike,
): StudentProfile | null {
  if (!token) return null;
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const found = db.students.find((s) => s.secretToken === token);
  return found ? toProfile(db, found) : null;
}

export function localSubmitAttempt(
  token: string,
  attempt: Omit<TestAttempt, 'id' | 'completedAt'>,
  customStorage?: StorageLike,
): { profile: StudentProfile; attempt: TestAttempt } {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const found = db.students.find((s) => s.secretToken === token);
  if (!found) {
    throw new Error("O'quvchi sessiyasi topilmadi. Qaytadan kiring.");
  }
  const savedAttempt: TestAttempt = {
    ...attempt,
    id: randomId(),
    completedAt: new Date().toISOString(),
  };
  found.attempts.push(savedAttempt);
  saveDb(storage, db);
  return { profile: toProfile(db, found), attempt: savedAttempt };
}

export function localCompleteUnitStudy(
  token: string,
  unitNumber: number,
  customStorage?: StorageLike,
): StudentProfile {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const found = db.students.find((s) => s.secretToken === token);
  if (!found) {
    throw new Error("O'quvchi sessiyasi topilmadi.");
  }
  const current = Array.isArray(found.studiedUnits) ? found.studiedUnits : [];
  if (!current.includes(unitNumber)) {
    found.studiedUnits = [...current, unitNumber].sort((a, b) => a - b);
    saveDb(storage, db);
  }
  return toProfile(db, found);
}

export function localRecordCheatEvent(
  token: string,
  payload: RecordCheatEventPayload,
  customStorage?: StorageLike,
): StudentProfile {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const found = db.students.find((s) => s.secretToken === token);
  if (!found) {
    throw new Error("O'quvchi sessiyasi topilmadi.");
  }
  found.cheatLogs = applyCheatEventToLogs(found.cheatLogs, payload);
  saveDb(storage, db);
  return toProfile(db, found);
}

export function localFetchTeacherDashboard(
  token: string,
  customStorage?: StorageLike,
): StudentSummaryForTeacher[] {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const teacher = findTeacherByToken(db, token);
  if (!teacher) {
    throw new Error("O'qituvchi sessiyasi topilmadi.");
  }
  return db.students
    .filter((s) => (s.teacherId ?? DEFAULT_TEACHER_ID) === teacher.id)
    .map((s) => {
      const profile = toProfile(db, s);
      const lastActiveAt =
        profile.attempts.length > 0 ? profile.attempts[0].completedAt : s.createdAt;
      return { ...profile, lastActiveAt };
    })
    .sort((a, b) => b.totalPoints - a.totalPoints);
}

export async function localUpdateTeacherPassword(
  token: string,
  oldPassword: string,
  newPassword: string,
  confirmPassword: string,
  customStorage?: StorageLike,
): Promise<void> {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const teacher = findTeacherByToken(db, token);
  if (!teacher) {
    throw new Error("O'qituvchi sessiyasi yaroqsiz. Qaytadan kiring.");
  }
  if (!(await verifyTeacherPassword(oldPassword, teacher.passwordHash))) {
    throw new Error("Eski parol noto'g'ri kiritildi.");
  }
  if (newPassword.length < 6) {
    throw new Error("Yangi parol kamida 6 ta belgidan iborat bo'lishi kerak.");
  }
  if (newPassword !== confirmPassword) {
    throw new Error('Yangi parol va tasdiqlash paroli bir-biriga mos kelmadi.');
  }
  if (newPassword === oldPassword) {
    throw new Error("Yangi parol eski paroldan farq qilishi kerak.");
  }
  teacher.passwordHash = await hashTeacherPassword(newPassword);
  saveDb(storage, db);
}

export function localClearStudentCheatLogs(
  token: string,
  studentId: string,
  customStorage?: StorageLike,
): StudentSummaryForTeacher {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const teacher = findTeacherByToken(db, token);
  if (!teacher) {
    throw new Error("Ruxsat yo'q.");
  }
  const student = db.students.find((s) => s.id === studentId);
  if (!student) {
    throw new Error("O'quvchi topilmadi.");
  }
  if ((student.teacherId ?? DEFAULT_TEACHER_ID) !== teacher.id) {
    throw new Error("Boshqa ustoz o'quvchisining nazorat yozuvini o'zgartirish mumkin emas.");
  }
  student.cheatLogs = [];
  saveDb(storage, db);
  const profile = toProfile(db, student);
  const lastActiveAt =
    profile.attempts.length > 0 ? profile.attempts[0].completedAt : student.createdAt;
  return { ...profile, lastActiveAt };
}

export function localDeleteStudent(
  token: string,
  studentId: string,
  customStorage?: StorageLike,
): void {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const teacher = findTeacherByToken(db, token);
  if (!teacher) {
    throw new Error("Ruxsat yo'q.");
  }
  const idx = db.students.findIndex((s) => s.id === studentId);
  if (idx === -1) {
    throw new Error("O'quvchi topilmadi.");
  }
  if ((db.students[idx].teacherId ?? DEFAULT_TEACHER_ID) !== teacher.id) {
    throw new Error("Siz faqat o'zingizga biriktirilgan o'quvchilarni o'chira olasiz.");
  }
  db.students.splice(idx, 1);
  saveDb(storage, db);
}

export function localGetTestDurationMinutes(
  customStorage?: StorageLike,
  rawTeacherCode?: string,
): number {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const teacher = rawTeacherCode
    ? findTeacherByCode(db, rawTeacherCode)
    : getDefaultTeacher(db);
  const validated = validateTestDurationMinutes(
    teacher?.testDurationMinutes ?? db.testDurationMinutes,
  );
  return validated.ok ? validated.minutes : DEFAULT_TEST_DURATION_MINUTES;
}

export function localUpdateTestDurationMinutes(
  token: string,
  minutes: unknown,
  customStorage?: StorageLike,
): number {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const teacher = findTeacherByToken(db, token);
  if (!teacher) {
    throw new Error("O'qituvchi sessiyasi yaroqsiz. Qaytadan kiring.");
  }
  const validated = validateTestDurationMinutes(minutes);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  teacher.testDurationMinutes = validated.minutes;
  if (teacher.id === DEFAULT_TEACHER_ID) {
    db.testDurationMinutes = validated.minutes;
  }
  saveDb(storage, db);
  return validated.minutes;
}

export function localSaveAiRecommendation(
  params: {
    studentToken?: string | null;
    teacherToken?: string | null;
    studentId?: string;
    cacheKey: string;
    recommendation: AiReviewRecommendation;
  },
  customStorage?: StorageLike,
): StudentSummaryForTeacher | null {
  const cleanKey = params.cacheKey.trim().slice(0, 120);
  if (!cleanKey) return null;

  const storage = getStorage(customStorage);
  const db = loadDb(storage);

  let target: StoredLocalStudent | undefined;
  const teacher = findTeacherByToken(db, params.teacherToken);
  if (teacher && params.studentId) {
    const candidate = db.students.find((s) => s.id === params.studentId);
    if (candidate && (candidate.teacherId ?? DEFAULT_TEACHER_ID) === teacher.id) {
      target = candidate;
    }
  } else if (params.studentToken) {
    target = db.students.find((s) => s.secretToken === params.studentToken);
  }

  if (!target) return null;

  const existing = target.aiRecommendations ?? {};
  const entries = Object.entries({ ...existing, [cleanKey]: params.recommendation })
    .sort((a, b) => new Date(b[1].generatedAt).getTime() - new Date(a[1].generatedAt).getTime())
    .slice(0, 30);

  target.aiRecommendations = Object.fromEntries(entries);
  saveDb(storage, db);

  const profile = toProfile(db, target);
  const lastActiveAt =
    profile.attempts.length > 0 ? profile.attempts[0].completedAt : target.createdAt;
  return { ...profile, lastActiveAt };
}

export function localGetLeaderboard(
  options?: {
    scope?: LeaderboardScope;
    teacherCode?: string | null;
    className?: string | null;
    selectedClass?: string;
    searchQuery?: string;
  },
  customStorage?: StorageLike,
): LeaderboardEntry[] {
  const storage = getStorage(customStorage);
  const db = loadDb(storage);
  const allRanked = rankLeaderboardEntries(
    db.students.map((s) => {
      const profile = toProfile(db, s);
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
