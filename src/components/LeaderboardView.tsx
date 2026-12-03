import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Award,
  Crown,
  Medal,
  RefreshCw,
  Search,
  Trophy,
  Users,
} from 'lucide-react';
import type {
  LeaderboardEntry,
  LeaderboardScope,
  StudentProfile,
} from '../types/quiz';
import { fetchLeaderboard } from '../utils/api';
import { filterLeaderboardEntries } from '../utils/leaderboard';
import { getAllSchoolClasses, TOTAL_UNITS } from '../utils/quizEngine';

interface LeaderboardViewProps {
  student: StudentProfile | null;
  onBack: () => void;
}

export function LeaderboardView({ student, onBack }: LeaderboardViewProps) {
  const [allEntries, setAllEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scope, setScope] = useState<LeaderboardScope>('all');
  const [selectedClass, setSelectedClass] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const allClasses = useMemo(() => {
    const merged = new Set(getAllSchoolClasses());
    for (const entry of allEntries) {
      if (entry.className) merged.add(entry.className);
    }
    return Array.from(merged);
  }, [allEntries]);

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchLeaderboard();
      setAllEntries(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Reyting ma'lumotlarini yuklab bo'lmadi.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLeaderboard();
  }, [loadLeaderboard]);

  const filteredEntries = useMemo(
    () =>
      filterLeaderboardEntries(allEntries, {
        scope,
        teacherCode: student?.teacherCode ?? null,
        studentClassName: student?.className ?? null,
        selectedClass,
        searchQuery,
      }),
    [allEntries, scope, student?.teacherCode, student?.className, selectedClass, searchQuery],
  );

  const topThree = useMemo(() => filteredEntries.slice(0, 3), [filteredEntries]);

  const myGlobalEntry = useMemo(() => {
    if (!student) return null;
    return (
      allEntries.find(
        (e) =>
          e.id === student.id ||
          (e.fullName === student.fullName && e.className === student.className),
      ) ?? null
    );
  }, [allEntries, student]);

  return (
    <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
      {/* Top Toolbar */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
            <Trophy className="h-4 w-4" />
            <span>Ochiq reyting jadvali</span>
          </div>
          <h1 className="font-display mt-1 text-2xl font-bold text-slate-900 sm:text-3xl dark:text-white">
            Leaderboard — Eng faol oʻquvchilar
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Barcha maktab va sinflardagi oʻquvchilarning umumiy ballari hamda oʻzlashtirish natijalari.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadLeaderboard()}
            disabled={loading}
            className="gloss-btn-secondary inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-slate-700 disabled:opacity-50 dark:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Yangilash</span>
          </button>

          <button
            type="button"
            onClick={onBack}
            className="gloss-btn-secondary inline-flex min-h-[40px] items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Orqaga</span>
          </button>
        </div>
      </div>

      {/* Logged-in Student Highlight Card */}
      {student && myGlobalEntry && (
        <section
          data-testid="leaderboard-my-rank"
          className="gloss-panel mt-6 rounded-2xl border-indigo-300/70 p-5 dark:border-indigo-500/35"
        >
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-indigo-600 font-mono-tabular text-lg font-bold text-white dark:bg-indigo-500">
                #{myGlobalEntry.rank}
              </div>
              <div>
                <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                  Sizning umumiy oʻrningiz
                </div>
                <div className="text-lg font-bold text-slate-900 dark:text-white">
                  {myGlobalEntry.fullName} · {myGlobalEntry.className} sinf
                </div>
                {myGlobalEntry.teacherName && (
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Ustoz: {myGlobalEntry.teacherName}
                    {myGlobalEntry.schoolName ? ` · ${myGlobalEntry.schoolName}` : ''}
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-5 border-t border-slate-200/80 pt-3 sm:border-t-0 sm:pt-0 sm:text-right dark:border-white/10">
              <div>
                <div className="font-mono-tabular text-xl font-bold text-indigo-600 dark:text-indigo-400">
                  {myGlobalEntry.totalPoints}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Ball</div>
              </div>
              <div>
                <div className="font-mono-tabular text-xl font-bold text-emerald-600 dark:text-emerald-400">
                  {myGlobalEntry.completedUnitsCount}/{TOTAL_UNITS}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Unit</div>
              </div>
              <div>
                <div className="font-mono-tabular text-xl font-bold text-amber-600 dark:text-amber-400">
                  {myGlobalEntry.averagePercentage}%
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Oʻrtacha</div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Top 3 Podium */}
      {!loading && topThree.length > 0 && (
        <section
          aria-label="Eng yaxshi 3 nafar o'quvchi"
          className="mt-6 grid gap-4 md:grid-cols-3"
        >
          {topThree.map((entry, idx) => {
            const podiumAccent =
              idx === 0
                ? 'border-amber-300/90 bg-amber-50/45 dark:border-amber-500/40 dark:bg-amber-950/20'
                : idx === 1
                  ? 'border-slate-300 bg-slate-50/60 dark:border-slate-500/40 dark:bg-slate-900/50'
                  : 'border-indigo-200/90 bg-indigo-50/40 dark:border-indigo-500/30 dark:bg-indigo-950/20';

            const MedalIcon = idx === 0 ? Crown : idx === 1 ? Medal : Award;
            const iconColor =
              idx === 0
                ? 'text-amber-600 dark:text-amber-400'
                : idx === 1
                  ? 'text-slate-600 dark:text-slate-300'
                  : 'text-indigo-600 dark:text-indigo-400';

            return (
              <article
                key={entry.id}
                data-testid={`podium-rank-${idx + 1}`}
                className={`gloss-card rounded-2xl p-5 ${podiumAccent}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={`inline-flex items-center gap-1.5 text-sm font-bold ${iconColor}`}>
                    <MedalIcon className="h-4 w-4" />
                    <span className="font-mono-tabular">#{idx + 1} oʻrin</span>
                  </span>
                  <span className="font-mono-tabular text-xs font-semibold text-slate-600 dark:text-slate-300">
                    {entry.className} sinf
                  </span>
                </div>

                <h2 className="mt-3 truncate text-lg font-bold text-slate-900 dark:text-white">
                  {entry.fullName}
                </h2>
                <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                  Ustoz: {entry.teacherName}
                  {entry.schoolName ? ` · ${entry.schoolName}` : ''}
                </p>

                <div className="mt-4 grid grid-cols-3 gap-2 border-t border-slate-200/80 pt-3 dark:border-white/10">
                  <div>
                    <div className="font-mono-tabular text-lg font-bold text-indigo-600 dark:text-indigo-400">
                      {entry.totalPoints}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Ball</div>
                  </div>
                  <div>
                    <div className="font-mono-tabular text-lg font-bold text-emerald-600 dark:text-emerald-400">
                      {entry.completedUnitsCount}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Unit</div>
                  </div>
                  <div>
                    <div className="font-mono-tabular text-lg font-bold text-slate-900 dark:text-slate-100">
                      {entry.averagePercentage}%
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Oʻrtacha</div>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Scope Tabs + Class Filter + Search */}
      <section className="mt-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div
          className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-200/70 p-1 dark:border-slate-700/40 dark:bg-[#0e1422]"
          role="tablist"
          aria-label="Reyting doirasi"
        >
          <button
            type="button"
            role="tab"
            aria-selected={scope === 'all'}
            onClick={() => setScope('all')}
            className={`min-h-[36px] rounded-lg px-3.5 text-xs font-semibold whitespace-nowrap transition-colors ${
              scope === 'all'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-indigo-500/20 dark:text-indigo-200'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            Umumiy reyting
          </button>

          {student?.teacherCode && (
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'teacher'}
              onClick={() => setScope('teacher')}
              className={`min-h-[36px] rounded-lg px-3.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                scope === 'teacher'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-indigo-500/20 dark:text-indigo-200'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              Mening ustozim ({student.teacherCode})
            </button>
          )}

          {student && (
            <button
              type="button"
              role="tab"
              aria-selected={scope === 'class'}
              onClick={() => setScope('class')}
              className={`min-h-[36px] rounded-lg px-3.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                scope === 'class'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-indigo-500/20 dark:text-indigo-200'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              Mening sinfim ({student.className})
            </button>
          )}
        </div>

        <div className="flex flex-1 flex-col gap-2.5 sm:flex-row lg:max-w-xl">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Ism, sinf yoki ustoz nomi boʻyicha qidirish..."
              aria-label="Leaderboard qidiruvi"
              className="gloss-input min-h-[42px] w-full rounded-xl pr-4 pl-10 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </div>

          <select
            aria-label="Sinf bo'yicha saralash"
            value={selectedClass}
            onChange={(e) => setSelectedClass(e.target.value)}
            className="gloss-input min-h-[42px] rounded-xl px-3.5 text-sm font-medium text-slate-800 focus:outline-none dark:text-slate-100"
          >
            <option value="ALL">Barcha sinflar</option>
            {allClasses.map((cls) => (
              <option key={cls} value={cls}>
                {cls} sinf
              </option>
            ))}
          </select>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-300"
        >
          {error}
        </div>
      )}

      {/* Ranked Table */}
      <section className="mt-5">
        {loading ? (
          <div className="gloss-panel rounded-2xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            Reyting jadvali yuklanmoqda...
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="gloss-panel rounded-2xl p-10 text-center">
            <Users className="mx-auto h-8 w-8 text-slate-400" />
            <p className="mt-3 text-sm font-semibold text-slate-900 dark:text-white">
              Hozircha reyting yozuvlari topilmadi
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Test topshirgan oʻquvchilar shu yerda avtomatik koʻrinadi.
            </p>
          </div>
        ) : (
          <div className="gloss-panel overflow-hidden rounded-2xl">
            <div className="overflow-x-auto">
              <table data-testid="leaderboard-table" className="w-full text-left text-sm">
                <thead className="border-b border-slate-200/80 bg-slate-50/90 text-xs font-semibold text-slate-600 dark:border-white/10 dark:bg-black/45 dark:text-slate-300">
                  <tr>
                    <th className="px-4 py-3.5">Oʻrin</th>
                    <th className="px-4 py-3.5">Oʻquvchi</th>
                    <th className="px-4 py-3.5">Sinf</th>
                    <th className="px-4 py-3.5">Ustoz / Maktab</th>
                    <th className="px-4 py-3.5">Unitlar</th>
                    <th className="px-4 py-3.5">Oʻrtacha</th>
                    <th className="px-4 py-3.5 text-right">Umumiy ball</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70 dark:divide-white/10">
                  {filteredEntries.map((entry, idx) => {
                    const isMe = Boolean(
                      student &&
                        (entry.id === student.id ||
                          (entry.fullName === student.fullName &&
                            entry.className === student.className)),
                    );
                    const displayRank = scope === 'all' && selectedClass === 'ALL' && !searchQuery.trim()
                      ? entry.rank
                      : idx + 1;

                    return (
                      <tr
                        key={entry.id}
                        className={
                          isMe
                            ? 'bg-indigo-50/80 dark:bg-indigo-500/15'
                            : 'transition-colors hover:bg-slate-50/80 dark:hover:bg-white/[0.03]'
                        }
                      >
                        <td className="px-4 py-3.5 font-mono-tabular font-bold text-slate-700 dark:text-slate-200">
                          #{displayRank}
                        </td>
                        <td className="px-4 py-3.5 font-semibold text-slate-900 dark:text-white">
                          {entry.fullName}
                          {isMe && (
                            <span className="ml-2 text-xs font-semibold text-indigo-600 dark:text-indigo-300">
                              (Siz)
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3.5 font-mono-tabular text-slate-700 dark:text-slate-300">
                          {entry.className}
                        </td>
                        <td className="px-4 py-3.5 text-xs text-slate-600 dark:text-slate-300">
                          <div className="font-medium text-slate-800 dark:text-slate-200">
                            {entry.teacherName}
                          </div>
                          {(entry.schoolName || entry.teacherCode) && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {[entry.schoolName, entry.teacherCode].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3.5 font-mono-tabular text-slate-700 dark:text-slate-300">
                          {entry.completedUnitsCount}/{TOTAL_UNITS}
                        </td>
                        <td className="px-4 py-3.5 font-mono-tabular text-slate-700 dark:text-slate-300">
                          {entry.averagePercentage}%
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono-tabular font-bold text-indigo-700 dark:text-indigo-300">
                          {entry.totalPoints}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
