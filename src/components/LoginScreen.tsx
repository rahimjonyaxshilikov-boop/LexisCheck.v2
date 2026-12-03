import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  GraduationCap,
  Lock,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import heroWarmLibraryImg from '../assets/images/hero_library_warmth_1795706129754.jpg';
import type { TeacherDirectoryInfo } from '../types/quiz';
import {
  lookupStudentProfile,
  lookupTeacherDirectory,
  StudentEntryError,
  type StudentLookupResult,
} from '../utils/api';
import { normalizeTeacherCode } from '../utils/leaderboard';
import {
  DEFAULT_TEST_DURATION_MINUTES,
  formatCountdown,
  isStandardSchoolClass,
  isValidSchoolClass,
  normalizeSchoolClassName,
  SCHOOL_GRADES,
  SCHOOL_SECTIONS,
  TOTAL_UNITS,
  validateStudentNameOrder,
} from '../utils/quizEngine';

interface LoginScreenProps {
  testDurationMinutes?: number;
  initialTeacherCode?: string;
  onSuccessEnter: (
    fullName: string,
    className: string,
    teacherCode?: string,
  ) => Promise<void>;
  onOpenTeacher: () => void;
}

export function LoginScreen({
  testDurationMinutes = DEFAULT_TEST_DURATION_MINUTES,
  initialTeacherCode = '',
  onSuccessEnter,
  onOpenTeacher,
}: LoginScreenProps) {
  const [fullName, setFullName] = useState('');
  const [selectedGrade, setSelectedGrade] = useState<number>(8);
  const [selectedSection, setSelectedSection] = useState<string>('03');
  const [isCustomClass, setIsCustomClass] = useState(false);
  const [customClassInput, setCustomClassInput] = useState('');
  const [teacherCodeInput, setTeacherCodeInput] = useState<string>(() =>
    normalizeTeacherCode(initialTeacherCode),
  );
  const [verifiedTeacher, setVerifiedTeacher] = useState<TeacherDirectoryInfo | null>(null);
  const [teacherLookupChecked, setTeacherLookupChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [suggestedFixName, setSuggestedFixName] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [lookupMatch, setLookupMatch] = useState<StudentLookupResult | null>(null);
  const [heroImgFailed, setHeroImgFailed] = useState(false);

  const selectedClass = isCustomClass
    ? normalizeSchoolClassName(customClassInput)
    : `${selectedGrade}-${selectedSection}`;
  const normalizedCode = normalizeTeacherCode(teacherCodeInput);

  const trimmedName = fullName.trim().replace(/\s+/g, ' ');
  const liveNameCheck = trimmedName.includes(' ')
    ? validateStudentNameOrder(trimmedName)
    : null;
  const liveSurnameFirst =
    liveNameCheck && !liveNameCheck.ok && liveNameCheck.code === 'SURNAME_FIRST'
      ? liveNameCheck
      : null;

  const isExactClassReversed = Boolean(
    lookupMatch?.found && lookupMatch.exactClassMatch && lookupMatch.reversedOrder,
  );
  const liveSuggestedName =
    liveSurnameFirst?.suggestedName ??
    (isExactClassReversed && lookupMatch?.found ? lookupMatch.fullName : null);

  useEffect(() => {
    if (initialTeacherCode) {
      setTeacherCodeInput(normalizeTeacherCode(initialTeacherCode));
    }
  }, [initialTeacherCode]);

  // Verify teacher code against server / Firestore directory
  useEffect(() => {
    if (normalizedCode.length < 4) {
      setVerifiedTeacher(null);
      setTeacherLookupChecked(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const info = await lookupTeacherDirectory(normalizedCode);
      if (!cancelled) {
        setVerifiedTeacher(info);
        setTeacherLookupChecked(true);
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [normalizedCode]);

  // Detect returning student while typing full name
  useEffect(() => {
    if (trimmedName.length < 3 || !trimmedName.includes(' ')) {
      setLookupMatch(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const result = await lookupStudentProfile(
        trimmedName,
        selectedClass,
        normalizedCode || undefined,
      );
      if (!cancelled) {
        setLookupMatch(result);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedName, selectedClass, normalizedCode]);

  function applySuggestedFix(fixedName: string) {
    setFullName(fixedName);
    setError(null);
    setSuggestedFixName(null);
  }

  async function handleQuickResumeMatchedClass(
    matchedName: string,
    matchedClass: string,
  ) {
    if (isStandardSchoolClass(matchedClass)) {
      const [gradeStr, secStr] = matchedClass.split('-');
      const gradeNum = Number(gradeStr);
      if (Number.isInteger(gradeNum) && secStr) {
        setIsCustomClass(false);
        setSelectedGrade(gradeNum);
        setSelectedSection(secStr);
      }
    } else {
      setIsCustomClass(true);
      setCustomClassInput(matchedClass);
    }
    setError(null);
    setSuggestedFixName(null);
    setSubmitting(true);
    try {
      await onSuccessEnter(matchedName, matchedClass, normalizedCode || undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kirishda xatolik yuz berdi.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSuggestedFixName(null);

    const nameCheck = validateStudentNameOrder(fullName);
    if (!nameCheck.ok) {
      setError(nameCheck.error);
      setSuggestedFixName(nameCheck.suggestedName ?? null);
      return;
    }

    if (!isValidSchoolClass(selectedClass)) {
      setError(
        'Sinfni toʻgʻri kiriting (masalan: 6-02, 8-"D" yoki 11-A).',
      );
      return;
    }

    setSubmitting(true);
    try {
      await onSuccessEnter(nameCheck.fullName, selectedClass, normalizedCode || undefined);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Kirishda xatolik yuz berdi.";
      const maybeSuggested =
        err instanceof StudentEntryError ||
        (typeof err === 'object' && err !== null && 'suggestedName' in err)
          ? ((err as { suggestedName?: string }).suggestedName ?? null)
          : null;
      setError(message);
      setSuggestedFixName(maybeSuggested);
    } finally {
      setSubmitting(false);
    }
  }

  const showReturningBanner = Boolean(
    lookupMatch?.found && !liveSurnameFirst && !isExactClassReversed,
  );
  const showSurnameWarning = Boolean(
    !error && (liveSurnameFirst || isExactClassReversed) && liveSuggestedName,
  );
  const canSubmitDirectlyToProfile = Boolean(
    lookupMatch?.found &&
      lookupMatch.exactClassMatch &&
      !lookupMatch.reversedOrder &&
      !liveSurnameFirst,
  );

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 items-center px-4 py-8 sm:px-6 sm:py-10">
      <div className="grid w-full items-stretch gap-6 lg:grid-cols-12">
        {/* Left editorial overview with warm colorful vocabulary artwork */}
        <section className="gloss-panel flex flex-col justify-between overflow-hidden rounded-2xl lg:col-span-6">
          <div className="relative h-52 w-full overflow-hidden border-b border-slate-200/80 sm:h-60 dark:border-slate-700/40">
            {!heroImgFailed ? (
              <img
                src={heroWarmLibraryImg}
                alt="English Vocabulary in Use — LexisCheck lugʻat platformasi"
                referrerPolicy="no-referrer"
                onError={() => setHeroImgFailed(true)}
                className="h-full w-full object-cover object-center"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-indigo-950 via-slate-900 to-emerald-950">
                <BookOpen className="h-12 w-12 text-amber-300" />
              </div>
            )}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-gradient-to-t from-white/90 via-white/15 to-transparent dark:from-[#141b2b]/90 dark:via-[#141b2b]/20 dark:to-transparent"
            />
          </div>

          <div className="flex flex-1 flex-col justify-between p-6 sm:p-8">
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                <BookOpen className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                <span>English Vocabulary in Use</span>
                <span aria-hidden="true">·</span>
                <span className="text-indigo-700 dark:text-indigo-300">Upper-Intermediate</span>
                <span aria-hidden="true">·</span>
                <span>1–{TOTAL_UNITS}-unitlar</span>
              </div>

              <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl [text-wrap:balance] dark:text-slate-50">
                Lugʻat bilimini aniq va adolatli tekshirish tizimi
              </h1>

              <p className="text-sm leading-relaxed text-slate-600 sm:text-base dark:text-slate-300">
                Har bir unit boʻyicha kamida 30 ta takrorlanmas test savoli, {testDurationMinutes} daqiqalik taymer va
                umumiy ballar tizimi. Savollar har bir oʻquvchiga turlicha tartibda tushadi.
              </p>
            </div>

            <div className="mt-7 grid grid-cols-3 gap-4 border-t border-slate-200/80 pt-5 dark:border-slate-700/40">
              <div>
                <div className="font-mono-tabular text-2xl font-bold text-indigo-600 dark:text-indigo-400">
                  {TOTAL_UNITS}
                </div>
                <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Oʻquv uniti
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                  30+
                </div>
                <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Savol / unit
                </div>
              </div>
              <div>
                <div className="font-mono-tabular text-2xl font-bold text-amber-600 dark:text-amber-400">
                  {formatCountdown(testDurationMinutes * 60)}
                </div>
                <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Vaqt chegarasi
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Right student entry form */}
        <section className="gloss-panel flex flex-col justify-between rounded-2xl p-6 sm:p-8 lg:col-span-6">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Oʻquvchi kirishi
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
              Avval ismingizni, keyin familiyangizni kiriting va sinfingizni tanlang.
            </p>

            <form onSubmit={handleSubmit} className="mt-6 space-y-5" noValidate>
              <div>
                <label
                  htmlFor="student-fullname"
                  className="block text-sm font-semibold text-slate-800 dark:text-slate-200"
                >
                  Ism va familiya (avval ism)
                </label>
                <input
                  id="student-fullname"
                  type="text"
                  autoComplete="name"
                  required
                  value={fullName}
                  onChange={(e) => {
                    setFullName(e.target.value);
                    if (error) setError(null);
                    if (suggestedFixName) setSuggestedFixName(null);
                  }}
                  placeholder="Masalan: Aziza Karimova"
                  className="gloss-input mt-2 block w-full rounded-xl px-4 py-3 text-base text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
                />
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                    Sinfni tanlang
                  </span>
                  <span className="font-mono-tabular text-sm font-semibold text-indigo-600 dark:text-indigo-300">
                    Tanlangan: {selectedClass || 'kiritilmagan'}
                  </span>
                </div>

                {/* Grade 5 - 10 selector */}
                <div className="mt-2.5 grid grid-cols-6 gap-2" role="group" aria-label="Sinf raqami">
                  {SCHOOL_GRADES.map((grade) => {
                    const active = !isCustomClass && selectedGrade === grade;
                    return (
                      <button
                        key={grade}
                        type="button"
                        onClick={() => {
                          setIsCustomClass(false);
                          setSelectedGrade(grade);
                          if (error) setError(null);
                          if (suggestedFixName) setSuggestedFixName(null);
                        }}
                        className={`min-h-[44px] rounded-xl text-sm font-semibold tabular-nums ${
                          active
                            ? 'gloss-btn-primary text-white'
                            : 'gloss-btn-secondary text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {grade}
                      </button>
                    );
                  })}
                </div>

                {/* Section 01 - 03 + Boshqa selector */}
                <div className="mt-2.5 grid grid-cols-4 gap-2" role="group" aria-label="Sinf guruhi">
                  {SCHOOL_SECTIONS.map((sec) => {
                    const active = !isCustomClass && selectedSection === sec;
                    return (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => {
                          setIsCustomClass(false);
                          setSelectedSection(sec);
                          if (error) setError(null);
                          if (suggestedFixName) setSuggestedFixName(null);
                        }}
                        className={`min-h-[44px] rounded-xl text-sm font-semibold tabular-nums ${
                          active
                            ? 'border border-indigo-600 bg-indigo-50 text-indigo-800 dark:border-indigo-400/70 dark:bg-indigo-500/20 dark:text-indigo-200'
                            : 'gloss-btn-secondary text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {selectedGrade}-{sec}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    data-testid="class-other-btn"
                    aria-pressed={isCustomClass}
                    onClick={() => {
                      setIsCustomClass(true);
                      if (error) setError(null);
                      if (suggestedFixName) setSuggestedFixName(null);
                    }}
                    className={`min-h-[44px] rounded-xl text-sm font-semibold transition-colors ${
                      isCustomClass
                        ? 'border border-indigo-600 bg-indigo-50 text-indigo-800 dark:border-indigo-400/70 dark:bg-indigo-500/20 dark:text-indigo-200'
                        : 'gloss-btn-secondary text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    Boshqa
                  </button>
                </div>

                {isCustomClass && (
                  <div className="mt-2.5">
                    <label
                      htmlFor="student-custom-class"
                      className="sr-only"
                    >
                      Boshqa sinf nomi
                    </label>
                    <input
                      id="student-custom-class"
                      data-testid="custom-class-input"
                      type="text"
                      maxLength={20}
                      autoFocus
                      value={customClassInput}
                      onChange={(e) => {
                        setCustomClassInput(e.target.value);
                        if (error) setError(null);
                        if (suggestedFixName) setSuggestedFixName(null);
                      }}
                      placeholder='Masalan: 8-"D", 9-B yoki 11-A'
                      className="gloss-input block w-full rounded-xl px-4 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
                    />
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Boshqa maktab yoki guruh sinfini kiriting (masalan: 8-&quot;D&quot;, 11-A, 6-04).
                    </p>
                  </div>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="student-teacher-code"
                    className="block text-sm font-semibold text-slate-800 dark:text-slate-200"
                  >
                    Ustoz kodi <span className="font-normal text-slate-500">(ixtiyoriy)</span>
                  </label>
                  {normalizedCode.length >= 4 && verifiedTeacher && (
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      <GraduationCap className="h-3.5 w-3.5" />
                      <span>{verifiedTeacher.teacherName}</span>
                    </span>
                  )}
                </div>
                <input
                  id="student-teacher-code"
                  type="text"
                  maxLength={20}
                  value={teacherCodeInput}
                  onChange={(e) => {
                    setTeacherCodeInput(normalizeTeacherCode(e.target.value));
                    if (error) setError(null);
                  }}
                  placeholder="Masalan: UST-4K9M"
                  className="gloss-input mt-2 block w-full rounded-xl px-4 py-2.5 font-mono-tabular text-sm uppercase tracking-wider text-slate-900 placeholder:normal-case placeholder:tracking-normal placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
                />
                {normalizedCode.length >= 4 && teacherLookupChecked && !verifiedTeacher ? (
                  <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-300">
                    Bunday ustoz kodi topilmadi. Kodni tekshiring yoki boʻsh qoldiring.
                  </p>
                ) : verifiedTeacher ? (
                  <p className="mt-1.5 text-xs text-emerald-700 dark:text-emerald-400">
                    Tasdiqlandi: {verifiedTeacher.teacherName} · {verifiedTeacher.schoolName}
                  </p>
                ) : (
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                    Agar ustozingiz sizga maxsus kod bergan boʻlsa kiriting; natijalaringiz faqat oʻsha ustozga koʻrinadi.
                  </p>
                )}
              </div>

              {showSurnameWarning && liveSuggestedName && (
                <div
                  data-testid="surname-first-warning"
                  role="status"
                  className="rounded-xl border border-amber-300 bg-amber-50/90 p-3.5 text-sm text-amber-950 dark:border-amber-500/35 dark:bg-amber-950/35 dark:text-amber-200"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">
                        Avval ismingizni, keyin familiyangizni yozing!
                      </div>
                      <div className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
                        Familiya birinchi yozilganda kirishga ruxsat berilmaydi.
                      </div>
                      <button
                        type="button"
                        data-testid="fix-name-order-btn"
                        onClick={() => applySuggestedFix(liveSuggestedName)}
                        className="mt-2 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-amber-700 dark:bg-amber-400 dark:text-slate-950 dark:hover:bg-amber-300"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>«{liveSuggestedName}» deb toʻgʻrilash</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {showReturningBanner && lookupMatch?.found && (
                <div
                  data-testid="returning-student-banner"
                  role="status"
                  className="rounded-xl border border-emerald-200 bg-emerald-50/85 p-3.5 text-sm text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/30 dark:text-emerald-200"
                >
                  <div className="flex items-start gap-2.5">
                    <UserCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">
                        Siz avval ham kirgan ekansiz, profilga kiramiz!
                      </div>
                      <div className="mt-0.5 text-xs text-emerald-800 dark:text-emerald-300">
                        {lookupMatch.fullName} · {lookupMatch.className} sinf ·{' '}
                        <span className="font-mono-tabular font-semibold">
                          {lookupMatch.totalPoints} ball
                        </span>{' '}
                        ({lookupMatch.completedUnitsCount} ta unit)
                      </div>
                      {!lookupMatch.exactClassMatch && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() =>
                            void handleQuickResumeMatchedClass(
                              lookupMatch.fullName,
                              lookupMatch.className,
                            )
                          }
                          className="gloss-btn-emerald mt-2 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-3 text-xs font-semibold"
                        >
                          <span>{lookupMatch.className} sinfidagi profilga kirish</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800 dark:border-red-500/35 dark:bg-red-950/40 dark:text-red-300"
                >
                  <div className="flex items-start gap-2.5">
                    <Lock className="mt-0.5 h-4 w-4 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div>{error}</div>
                      {suggestedFixName && (
                        <button
                          type="button"
                          data-testid="fix-name-order-btn"
                          onClick={() => applySuggestedFix(suggestedFixName)}
                          className="mt-2 inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-red-700 px-3 text-xs font-semibold text-white transition-colors hover:bg-red-800 dark:bg-red-500 dark:text-slate-950 dark:hover:bg-red-400"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>«{suggestedFixName}» deb toʻgʻrilash</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="gloss-btn-primary flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-base font-semibold disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span>
                  {submitting
                    ? 'Tekshirilmoqda...'
                    : canSubmitDirectlyToProfile
                      ? 'Profilga kirish'
                      : 'Davom etish'}
                </span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          </div>

          <div className="mt-6 flex items-center justify-between border-t border-slate-200/80 pt-4 text-xs text-slate-500 dark:border-white/10 dark:text-slate-400">
            <span className="flex items-center gap-1.5">
              <UserCheck className="h-4 w-4 text-slate-400" />
              <span>Har bir oʻquvchi profili saqlanadi</span>
            </span>
            <button
              type="button"
              onClick={onOpenTeacher}
              className="font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
            >
              Oʻqituvchi paneli
            </button>
          </div>
        </section>
      </div>
    </main>
  );
}
