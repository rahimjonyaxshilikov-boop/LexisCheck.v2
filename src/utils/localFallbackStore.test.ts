import test from 'node:test';
import assert from 'node:assert/strict';
import {
  localClearStudentCheatLogs,
  localDeleteStudent,
  localEnterStudent,
  localFetchTeacherDashboard,
  localGetLeaderboard,
  localGetStudentByToken,
  localGetTestDurationMinutes,
  localLoginTeacher,
  localLookupStudent,
  localRecordCheatEvent,
  localRegisterTeacher,
  localSaveAiRecommendation,
  LocalStudentEntryError,
  localSubmitAttempt,
  localUpdateTeacherPassword,
  localUpdateTestDurationMinutes,
  type StorageLike,
} from './localFallbackStore';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
  };
}

test('localFallbackStore supports student entry, returning resume, attempt save, and teacher auth', async () => {
  const storage = createMemoryStorage();

  const entered = localEnterStudent('Aziza Karimova', '8-03', null, storage);
  assert.equal(entered.status, 'created');
  assert.equal(entered.profile.fullName, 'Aziza Karimova');

  const saved = localSubmitAttempt(
    entered.token,
    {
      unitNumber: 1,
      unitTitle: 'Learning vocabulary',
      totalQuestions: 30,
      correctCount: 25,
      wrongCount: 5,
      unansweredCount: 0,
      percentage: 83,
      pointsEarned: 250,
      durationSeconds: 120,
      mistakes: [],
    },
    storage,
  );
  assert.equal(saved.profile.totalPoints, 250);
  assert.equal(localGetStudentByToken(entered.token, storage)?.totalPoints, 250);

  const lookup = localLookupStudent('  aziza  karimova ', '8-03', storage);
  assert.equal(lookup.found, true);
  if (lookup.found) {
    assert.equal(lookup.totalPoints, 250);
  }

  // Re-entering without token resumes saved profile and preserves history
  const resumed = localEnterStudent('aziza karimova', '8-03', null, storage);
  assert.equal(resumed.status, 'resumed');
  assert.equal(resumed.token, entered.token);
  assert.equal(resumed.profile.totalPoints, 250);
  assert.equal(resumed.profile.attempts.length, 1);

  const teacherToken = await localLoginTeacher('Jalolova@2026', storage);
  const dashboard = localFetchTeacherDashboard(teacherToken, storage);
  assert.equal(dashboard.length, 1);
  assert.equal(dashboard[0].totalPoints, 250);

  await localUpdateTeacherPassword(
    teacherToken,
    'Jalolova@2026',
    'NewPass@2026',
    'NewPass@2026',
    storage,
  );
  const newToken = await localLoginTeacher('NewPass@2026', storage);
  assert.ok(newToken.length > 10);

  const afterExit = localRecordCheatEvent(
    entered.token,
    { unitNumber: 2, unitTitle: 'Word formation', eventType: 'fullscreen_exit' },
    storage,
  );
  assert.equal(afterExit.cheatOverview.totalExits, 1);
  assert.equal(afterExit.cheatOverview.aiSuspected, false);

  const afterTab = localRecordCheatEvent(
    entered.token,
    { unitNumber: 2, unitTitle: 'Word formation', eventType: 'tab_switch', awaySeconds: 9 },
    storage,
  );
  assert.equal(afterTab.cheatOverview.aiSuspected, true);

  const cleared = localClearStudentCheatLogs(newToken, entered.profile.id, storage);
  assert.equal(cleared.cheatLogs.length, 0);

  assert.equal(localGetTestDurationMinutes(storage), 15);
  assert.throws(() => localUpdateTestDurationMinutes('bad-token', 20, storage));
  assert.equal(localUpdateTestDurationMinutes(newToken, 25, storage), 25);
  assert.equal(localGetTestDurationMinutes(storage), 25);

  localDeleteStudent(newToken, entered.profile.id, storage);
  assert.equal(localFetchTeacherDashboard(newToken, storage).length, 0);
});

test('localFallbackStore rejects surname-first, deduplicates apostrophes, and blocks reversed names', async () => {
  const storage = createMemoryStorage();

  assert.throws(
    () => localEnterStudent('Karimova Aziza', '8-03', null, storage),
    (err: unknown) =>
      err instanceof LocalStudentEntryError &&
      err.code === 'SURNAME_FIRST' &&
      err.suggestedName === 'Aziza Karimova',
  );

  const first = localEnterStudent("O'tkir G'aniyev", '8-03', null, storage);
  const second = localEnterStudent('Oʻtkir Gʻaniyev', '8-03', null, storage);
  assert.equal(second.status, 'resumed');
  assert.equal(second.token, first.token);

  localEnterStudent('Dilshod Bek', '8-03', null, storage);
  const lookup = localLookupStudent('Bek Dilshod', '8-03', storage);
  assert.equal(lookup.found, true);
  if (lookup.found) {
    assert.equal(lookup.reversedOrder, true);
    assert.equal(lookup.fullName, 'Dilshod Bek');
  }

  assert.throws(
    () => localEnterStudent('Bek Dilshod', '8-03', null, storage),
    (err: unknown) =>
      err instanceof LocalStudentEntryError &&
      err.code === 'SURNAME_FIRST' &&
      err.suggestedName === 'Dilshod Bek',
  );

  const teacherToken = await localLoginTeacher('Jalolova@2026', storage);
  assert.equal(localFetchTeacherDashboard(teacherToken, storage).length, 2);
});

test('localFallbackStore persists AI review recommendations for both student and teacher', async () => {
  const storage = createMemoryStorage();
  const entered = localEnterStudent('Aziza Karimova', '8-03', null, storage);

  const saved = localSaveAiRecommendation(
    {
      studentToken: entered.token,
      cacheKey: 'attempt:u1',
      recommendation: {
        summary: 'Collocation mavzusini takrorlash kerak.',
        strengthsNote: 'Yaxshi boshlanish.',
        recommendedTopics: [
          {
            topicTitle: 'Verb + noun collocations',
            unitNumber: 1,
            priority: 'high',
            reason: 'Fe’l + ot birikmalarida xato bor.',
            keyWords: ['earn a salary', 'make progress'],
            practiceTip: 'Gaplar tuzib yodlang.',
          },
        ],
        studyPlan: ['Unit 1 ni qayta o‘qish'],
        generatedAt: '2026-11-27T12:00:00.000Z',
        model: 'gemini-4-hydrogen',
      },
    },
    storage,
  );

  assert.ok(saved);
  assert.equal(
    localGetStudentByToken(entered.token, storage)?.aiRecommendations?.['attempt:u1']?.summary,
    'Collocation mavzusini takrorlash kerak.',
  );

  const teacherToken = await localLoginTeacher('Jalolova@2026', storage);
  const dashboard = localFetchTeacherDashboard(teacherToken, storage);
  assert.equal(
    dashboard[0].aiRecommendations?.['attempt:u1']?.recommendedTopics[0].topicTitle,
    'Verb + noun collocations',
  );
});

test('localFallbackStore enforces multi-teacher isolation and ranks leaderboard cleanly', async () => {
  const storage = createMemoryStorage();
  const sDefault = localEnterStudent('Aziza Karimova', '8-03', null, storage);
  localSubmitAttempt(
    sDefault.token,
    {
      unitNumber: 1,
      unitTitle: 'Learning vocabulary',
      totalQuestions: 30,
      correctCount: 20,
      wrongCount: 10,
      unansweredCount: 0,
      percentage: 67,
      pointsEarned: 200,
      durationSeconds: 100,
      mistakes: [],
    },
    storage,
  );

  const reg = await localRegisterTeacher(
    {
      fullName: 'Nilufar Karimova',
      schoolName: '12-maktab',
      username: 'nilufar_12',
      password: 'Password@123',
      confirmPassword: 'Password@123',
    },
    storage,
  );

  assert.equal(localFetchTeacherDashboard(reg.token, storage).length, 0);
  assert.throws(() => localDeleteStudent(reg.token, sDefault.profile.id, storage));

  const sCustom = localEnterStudent(
    'Bobur Aliyev',
    '9-02',
    null,
    storage,
    reg.teacher.teacherCode,
  );
  localSubmitAttempt(
    sCustom.token,
    {
      unitNumber: 2,
      unitTitle: 'Word formation',
      totalQuestions: 30,
      correctCount: 26,
      wrongCount: 4,
      unansweredCount: 0,
      percentage: 87,
      pointsEarned: 260,
      durationSeconds: 110,
      mistakes: [],
    },
    storage,
  );

  const customDash = localFetchTeacherDashboard(reg.token, storage);
  assert.equal(customDash.length, 1);
  assert.equal(customDash[0].fullName, 'Bobur Aliyev');

  const board = localGetLeaderboard({ scope: 'all' }, storage);
  assert.equal(board.length, 2);
  assert.equal(board[0].fullName, 'Bobur Aliyev');
  assert.equal(board[0].rank, 1);
});

