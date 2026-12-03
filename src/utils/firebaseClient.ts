import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type Unsubscribe,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  LeaderboardEntry,
  StudentSummaryForTeacher,
  TeacherDirectoryInfo,
  TeacherProfile,
} from '../types/quiz';
import {
  generateTeacherCodeCandidate,
  normalizeTeacherCode,
  rankLeaderboardEntries,
} from './leaderboard';
import { DEFAULT_TEST_DURATION_MINUTES, validateTestDurationMinutes } from './quizEngine';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export function subscribeFirebaseAuth(cb: (user: User | null) => void): Unsubscribe {
  return onAuthStateChanged(auth, cb);
}

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIREBASE_AUTH_SETTINGS_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`;

export class FirebaseAuthClientError extends Error {
  code: string;
  hostname?: string;
  settingsUrl?: string;

  constructor(
    message: string,
    code: string,
    options?: { hostname?: string; settingsUrl?: string },
  ) {
    super(message);
    this.name = 'FirebaseAuthClientError';
    this.code = code;
    this.hostname = options?.hostname;
    this.settingsUrl = options?.settingsUrl;
  }
}

export function formatFirebaseAuthError(
  error: unknown,
  currentHostname?: string,
): FirebaseAuthClientError {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '')
      : '';
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const detectedHost =
    currentHostname ??
    (typeof window !== 'undefined' ? window.location.hostname : '');

  if (
    code === 'auth/unauthorized-domain' ||
    rawMessage.includes('auth/unauthorized-domain')
  ) {
    const hostLabel = detectedHost || 'joriy domen';
    return new FirebaseAuthClientError(
      `Google orqali kirish uchun "${hostLabel}" domeni Firebase Authentication (Authorized domains) ro'yxatiga qo'shilishi kerak. Shuningdek, yuqoridagi "Roʻyxatdan oʻtish" yoki "Kirish" boʻlimidan darhol foydalanishingiz mumkin.`,
      'auth/unauthorized-domain',
      {
        hostname: detectedHost,
        settingsUrl: FIREBASE_AUTH_SETTINGS_URL,
      },
    );
  }

  if (code === 'auth/popup-blocked') {
    return new FirebaseAuthClientError(
      "Brauzer qalqib chiquvchi oynani (popup) blokladi. Ruxsat bering yoki login/parol bilan kiring.",
      code,
    );
  }

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return new FirebaseAuthClientError(
      "Google kirish oynasi yopildi. Qayta urinib ko'ring.",
      code,
    );
  }

  if (code === 'auth/network-request-failed') {
    return new FirebaseAuthClientError(
      "Internet aloqasi bilan bog'liq xatolik. Qayta urinib ko'ring.",
      code,
    );
  }

  if (code === 'auth/operation-not-allowed') {
    return new FirebaseAuthClientError(
      "Firebase Google Sign-In usuli yoqilmagan. Yuqoridagi login/parol bo'limidan foydalaning.",
      code,
    );
  }

  return new FirebaseAuthClientError(
    rawMessage || "Google orqali kirishda kutilmagan xatolik yuz berdi.",
    code || 'auth/unknown',
  );
}

export async function signInWithGoogleFirebase(): Promise<User> {
  try {
    const credential = await signInWithPopup(auth, googleProvider);
    if (!credential.user.emailVerified) {
      await signOut(auth);
      throw new FirebaseAuthClientError(
        'Google hisobingizdagi email tasdiqlanmagan.',
        'auth/email-not-verified',
      );
    }
    return credential.user;
  } catch (error) {
    if (error instanceof FirebaseAuthClientError) {
      throw error;
    }
    throw formatFirebaseAuthError(error);
  }
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

export async function fetchFirebaseTeacherProfile(uid: string): Promise<TeacherProfile | null> {
  const docPath = `teachers/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'teachers', uid));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      id: uid,
      fullName: String(data.fullName ?? ''),
      schoolName: String(data.schoolName ?? ''),
      username: String(data.email ?? uid),
      teacherCode: String(data.teacherCode ?? ''),
      testDurationMinutes: Number(data.testDurationMinutes ?? DEFAULT_TEST_DURATION_MINUTES),
      authSource: 'firebase',
      email: String(data.email ?? ''),
      createdAt: toIsoString(data.createdAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }
}

export async function createFirebaseTeacherProfile(params: {
  user: User;
  fullName: string;
  schoolName: string;
  preferredCode?: string;
}): Promise<TeacherProfile> {
  const uid = params.user.uid;
  const email = (params.user.email ?? '').slice(0, 150);
  const cleanName = params.fullName.trim().replace(/\s+/g, ' ').slice(0, 80);
  const cleanSchool = params.schoolName.trim().replace(/\s+/g, ' ').slice(0, 120);

  if (cleanName.length < 2) {
    throw new Error("Ism-familiya kamida 2 ta belgidan iborat bo'lishi kerak.");
  }
  if (cleanSchool.length < 2) {
    throw new Error("Maktab yoki o'quv markaz nomini kiriting.");
  }
  if (!email) {
    throw new Error('Google hisobida email topilmadi.');
  }

  let teacherCode = normalizeTeacherCode(params.preferredCode);
  if (!teacherCode) {
    teacherCode = generateTeacherCodeCandidate('UST');
  }

  // Ensure code uniqueness before claiming directory doc
  for (let i = 0; i < 6; i++) {
    const codeRef = doc(db, 'teacherCodes', teacherCode);
    const existing = await getDoc(codeRef);
    if (!existing.exists() || existing.data().teacherId === uid) break;
    teacherCode = generateTeacherCodeCandidate('UST');
  }

  const teacherPath = `teachers/${uid}`;
  try {
    await setDoc(doc(db, 'teachers', uid), {
      uid,
      fullName: cleanName,
      schoolName: cleanSchool,
      teacherCode,
      email,
      testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, teacherPath);
  }

  const codePath = `teacherCodes/${teacherCode}`;
  try {
    await setDoc(doc(db, 'teacherCodes', teacherCode), {
      teacherCode,
      teacherId: uid,
      teacherName: cleanName,
      schoolName: cleanSchool,
      testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, codePath);
  }

  return {
    id: uid,
    fullName: cleanName,
    schoolName: cleanSchool,
    username: email,
    teacherCode,
    testDurationMinutes: DEFAULT_TEST_DURATION_MINUTES,
    authSource: 'firebase',
    email,
    createdAt: new Date().toISOString(),
  };
}

export async function updateFirebaseTeacherTimer(
  uid: string,
  teacherCode: string,
  minutes: number,
): Promise<number> {
  const check = validateTestDurationMinutes(minutes);
  if (!check.ok) throw new Error(check.error);

  const teacherPath = `teachers/${uid}`;
  try {
    await updateDoc(doc(db, 'teachers', uid), {
      testDurationMinutes: check.minutes,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, teacherPath);
  }

  if (teacherCode) {
    const codePath = `teacherCodes/${teacherCode}`;
    try {
      await updateDoc(doc(db, 'teacherCodes', teacherCode), {
        testDurationMinutes: check.minutes,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-critical if directory doc hasn't been mirrored yet
    }
  }
  return check.minutes;
}

export async function lookupFirebaseTeacherByCode(
  rawCode: string,
): Promise<TeacherDirectoryInfo | null> {
  const code = normalizeTeacherCode(rawCode);
  if (!/^[A-Z0-9\-]{4,20}$/.test(code)) return null;
  const docPath = `teacherCodes/${code}`;
  try {
    const snap = await getDoc(doc(db, 'teacherCodes', code));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      teacherId: String(data.teacherId ?? ''),
      teacherCode: String(data.teacherCode ?? code),
      teacherName: String(data.teacherName ?? ''),
      schoolName: String(data.schoolName ?? ''),
      testDurationMinutes: Number(data.testDurationMinutes ?? DEFAULT_TEST_DURATION_MINUTES),
    };
  } catch {
    return null;
  }
}

export function subscribeFirebaseTeacherStudents(
  teacherId: string,
  onData: (students: StudentSummaryForTeacher[]) => void,
  onError?: (err: Error) => void,
): Unsubscribe {
  const colPath = `teachers/${teacherId}/students`;
  const q = query(collection(db, 'teachers', teacherId, 'students'), orderBy('totalPoints', 'desc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: StudentSummaryForTeacher[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          fullName: String(data.fullName ?? ''),
          className: String(data.className ?? '5-01'),
          teacherId,
          teacherCode: String(data.teacherCode ?? ''),
          totalPoints: Number(data.totalPoints ?? 0),
          completedUnits: Array.isArray(data.completedUnits) ? data.completedUnits : [],
          studiedUnits: Array.isArray(data.studiedUnits) ? data.studiedUnits : [],
          averagePercentage: Number(data.averagePercentage ?? 0),
          attempts: Array.isArray(data.attempts) ? data.attempts : [],
          cheatLogs: Array.isArray(data.cheatLogs) ? data.cheatLogs : [],
          cheatOverview: {
            totalExits: 0,
            totalTabSwitches: 0,
            totalAwaySeconds: 0,
            flaggedUnitsCount: 0,
            aiSuspected: false,
          },
          aiRecommendations: (data.aiRecommendations as StudentSummaryForTeacher['aiRecommendations']) ?? {},
          createdAt: toIsoString(data.createdAt),
          lastActiveAt: toIsoString(data.lastActiveAt),
        };
      });
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, colPath);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    },
  );
}

export async function clearFirebaseStudentCheatLogs(
  teacherId: string,
  studentId: string,
): Promise<void> {
  const docPath = `teachers/${teacherId}/students/${studentId}`;
  try {
    await updateDoc(doc(db, 'teachers', teacherId, 'students', studentId), {
      cheatLogs: [],
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

export async function deleteFirebaseStudent(
  teacherId: string,
  studentId: string,
): Promise<void> {
  const docPath = `teachers/${teacherId}/students/${studentId}`;
  try {
    await deleteDoc(doc(db, 'teachers', teacherId, 'students', studentId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export async function fetchFirebaseLeaderboard(): Promise<LeaderboardEntry[]> {
  const colPath = 'leaderboard';
  try {
    const q = query(
      collection(db, 'leaderboard'),
      where('isPublic', '==', true),
      orderBy('totalPoints', 'desc'),
      limit(200),
    );
    const snapshot = await getDocs(q);
    return rankLeaderboardEntries(
      snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          fullName: String(data.fullName ?? ''),
          className: String(data.className ?? ''),
          teacherId: String(data.teacherId ?? ''),
          teacherCode: String(data.teacherCode ?? ''),
          teacherName: String(data.teacherName ?? ''),
          schoolName: '',
          totalPoints: Number(data.totalPoints ?? 0),
          completedUnitsCount: Number(data.completedUnitsCount ?? 0),
          averagePercentage: Number(data.averagePercentage ?? 0),
          attemptsCount: Number(data.attemptsCount ?? 0),
          lastActiveAt: toIsoString(data.updatedAt),
        };
      }),
    );
  } catch {
    return [];
  }
}

export async function syncFirebaseLeaderboardEntry(params: {
  entryId: string;
  fullName: string;
  className: string;
  teacherId?: string | null;
  teacherCode?: string | null;
  teacherName?: string | null;
  totalPoints: number;
  completedUnitsCount: number;
  averagePercentage: number;
  attemptsCount: number;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return;

  const docRef = doc(db, 'leaderboard', params.entryId);
  const path = `leaderboard/${params.entryId}`;
  try {
    const existing = await getDoc(docRef);
    const payload = {
      teacherId: (params.teacherId ?? '').slice(0, 128),
      teacherCode: (params.teacherCode ?? '').slice(0, 20),
      teacherName: (params.teacherName ?? 'Mustaqil').slice(0, 80),
      fullName: params.fullName.trim().slice(0, 80),
      className: params.className,
      totalPoints: Math.max(0, Number(params.totalPoints) || 0),
      completedUnitsCount: Math.min(101, Math.max(0, Math.round(params.completedUnitsCount))),
      averagePercentage: Math.min(100, Math.max(0, Math.round(params.averagePercentage))),
      attemptsCount: Math.max(0, Math.round(params.attemptsCount)),
      isPublic: true,
      updatedAt: serverTimestamp(),
    };
    if (existing.exists()) {
      await updateDoc(docRef, payload);
    } else {
      await setDoc(docRef, {
        entryId: params.entryId,
        ownerUid: user.uid,
        ...payload,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
