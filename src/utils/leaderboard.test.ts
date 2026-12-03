import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterLeaderboardEntries,
  generateTeacherCodeCandidate,
  normalizeTeacherCode,
  rankLeaderboardEntries,
  validateTeacherRegistrationInput,
} from './leaderboard';

test('validateTeacherRegistrationInput validates fields and normalizes username', () => {
  const invalidPw = validateTeacherRegistrationInput({
    fullName: 'Nilufar Karimova',
    schoolName: '12-maktab',
    username: 'nilufar_12',
    password: 'secret',
    confirmPassword: 'different',
  });
  assert.equal(invalidPw.ok, false);

  const invalidLogin = validateTeacherRegistrationInput({
    fullName: 'Nilufar Karimova',
    schoolName: '12-maktab',
    username: 'bad login!',
    password: 'password123',
    confirmPassword: 'password123',
  });
  assert.equal(invalidLogin.ok, false);

  const valid = validateTeacherRegistrationInput({
    fullName: '  Nilufar   Karimova ',
    schoolName: '  12-maktab  ',
    username: ' Nilufar_Eng ',
    password: 'Password123',
    confirmPassword: 'Password123',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.fullName, 'Nilufar Karimova');
    assert.equal(valid.data.schoolName, '12-maktab');
    assert.equal(valid.data.normalizedUsername, 'nilufar_eng');
  }
});

test('normalizeTeacherCode and generateTeacherCodeCandidate follow expected format', () => {
  assert.equal(normalizeTeacherCode('  ust-4k9m! '), 'UST-4K9M');
  const code = generateTeacherCodeCandidate('ust', () => 0);
  assert.match(code, /^UST-[A-Z2-9]{4}$/);
});

test('rankLeaderboardEntries orders deterministically and strips private fields', () => {
  const ranked = rankLeaderboardEntries([
    {
      id: 's1',
      fullName: 'Ali Valiyev',
      className: '8-01',
      teacherId: 't1',
      teacherCode: 'UST-AAAA',
      teacherName: 'Ustoz A',
      schoolName: '1-maktab',
      totalPoints: 300,
      completedUnitsCount: 1,
      averagePercentage: 90,
      attemptsCount: 1,
      lastActiveAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 's2',
      fullName: 'Zarina Tursunova',
      className: '8-03',
      teacherId: 't2',
      teacherCode: 'UST-BBBB',
      teacherName: 'Ustoz B',
      schoolName: '2-maktab',
      totalPoints: 600,
      completedUnitsCount: 2,
      averagePercentage: 95,
      attemptsCount: 2,
      lastActiveAt: '2026-12-01T11:00:00Z',
    },
  ]);

  assert.equal(ranked[0].id, 's2');
  assert.equal(ranked[0].rank, 1);
  assert.equal(ranked[1].id, 's1');
  assert.equal(ranked[1].rank, 2);
  assert.equal('cheatLogs' in ranked[0], false);
  assert.equal('secretToken' in ranked[0], false);
});

test('filterLeaderboardEntries filters accurately by scope, class, and query', () => {
  const ranked = rankLeaderboardEntries([
    {
      id: 's1',
      fullName: 'Aziza Karimova',
      className: '8-03',
      teacherId: 't1',
      teacherCode: 'UST-AAAA',
      teacherName: 'Nilufar Ustoz',
      schoolName: '12-maktab',
      totalPoints: 500,
      completedUnitsCount: 2,
      averagePercentage: 92,
      attemptsCount: 2,
      lastActiveAt: '2026-12-01T10:00:00Z',
    },
    {
      id: 's2',
      fullName: 'Bobur Aliyev',
      className: '9-01',
      teacherId: 't2',
      teacherCode: 'UST-BBBB',
      teacherName: 'Dilnoza Ustoz',
      schoolName: '5-maktab',
      totalPoints: 400,
      completedUnitsCount: 1,
      averagePercentage: 80,
      attemptsCount: 1,
      lastActiveAt: '2026-12-01T10:00:00Z',
    },
  ]);

  const byTeacher = filterLeaderboardEntries(ranked, {
    scope: 'teacher',
    teacherCode: 'ust-aaaa',
  });
  assert.equal(byTeacher.length, 1);
  assert.equal(byTeacher[0].id, 's1');

  const byClass = filterLeaderboardEntries(ranked, {
    scope: 'class',
    teacherCode: 'UST-BBBB',
    studentClassName: '9-01',
  });
  assert.equal(byClass.length, 1);
  assert.equal(byClass[0].id, 's2');

  const byQuery = filterLeaderboardEntries(ranked, {
    scope: 'all',
    searchQuery: 'nilufar',
  });
  assert.equal(byQuery.length, 1);
  assert.equal(byQuery[0].id, 's1');
});
