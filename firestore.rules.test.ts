import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const RULES_CANDIDATE = fs.existsSync(path.resolve(process.cwd(), 'firestore.rules'))
  ? path.resolve(process.cwd(), 'firestore.rules')
  : path.resolve(process.cwd(), 'DRAFT_firestore.rules');

describe('Firestore Security Rules Invariants & Adversarial Checks', () => {
  const rulesText = fs.readFileSync(RULES_CANDIDATE, 'utf8');

  it('uses rules_version 2 and default-deny catch-all at top level', () => {
    assert.match(rulesText, /rules_version\s*=\s*'2'/);
    assert.match(rulesText, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
  });

  it('requires email_verified == true and has zero open reads or open writes', () => {
    assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
    assert.doesNotMatch(rulesText, /allow\s+(read|write|get|list|create|update|delete)\s*:\s*if\s+true\b/);
  });

  it('isolates /teachers/{teacherId} and /teachers/{teacherId}/students/{studentId} per teacher without get() inside allow list', () => {
    assert.match(rulesText, /match \/teachers\/\{teacherId\}/);
    assert.match(rulesText, /allow get, list: if isTeacherOwner\(teacherId\);/);

    // Verify allow list / allow get, list blocks do not contain get( or exists(
    const listRules = [...rulesText.matchAll(/allow\s+(?:[^:;]*\b)?list\s*:[^;]+;/g)].map((m) => m[0]);
    assert.ok(listRules.length >= 4, 'Expected list rules for teachers, students, teacherCodes, leaderboard');
    for (const rule of listRules) {
      assert.doesNotMatch(rule, /\bget\s*\(/, `allow list must not call get(): ${rule}`);
      assert.doesNotMatch(rule, /\bexists\s*\(/, `allow list must not call exists(): ${rule}`);
    }
  });

  it('enforces immutable fields, affectedKeys().hasOnly(...), and server request.time timestamps', () => {
    const affectedMatches = [...rulesText.matchAll(/affectedKeys\(\)\.hasOnly\(/g)];
    assert.equal(affectedMatches.length, 4, 'All 4 update validators must enforce affectedKeys().hasOnly');
    assert.match(rulesText, /data\.createdAt == request\.time/);
    assert.match(rulesText, /data\.updatedAt == request\.time/);
    assert.match(rulesText, /data\.createdAt == existing\.createdAt/);
  });

  it('restricts leaderboard schema strictly to PII-free summary fields', () => {
    const leaderboardCreateMatch = rulesText.match(/function isValidLeaderboardCreate[\s\S]*?function isValidLeaderboardUpdate/);
    assert.ok(leaderboardCreateMatch);
    assert.doesNotMatch(leaderboardCreateMatch[0], /cheatLogs|secretToken|email|passwordHash|mistakes|attempts\b/);
  });
});
