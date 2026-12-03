# LexisCheck Security Specification & Adversarial Test Matrix

## 1. Data Invariants
1. **Authentication & Verified Identity**:
   - Every write to `/teachers`, `/teacherCodes`, `/teachers/{teacherId}/students`, and `/leaderboard` requires `request.auth != null && request.auth.token.email_verified == true`.
2. **Strict Multi-Teacher Isolation**:
   - A teacher (`uid = T_A`) may ONLY read (`get`, `list`), create, update, or delete their own `/teachers/{T_A}` profile and `/teachers/{T_A}/students/{studentId}` subcollection records.
   - Teacher `T_B` MUST NEVER read, list, update, delete, clear cheat logs, or modify AI recommendations for students under `/teachers/{T_A}/students/*`.
   - `/teachers/{teacherId}` has `allow get, list: if isTeacherOwner(teacherId)` (`request.auth.uid == teacherId`) so no teacher can enumerate or inspect another teacher's email or private workspace settings.
3. **Student Scope & Teacher Code Binding**:
   - Every student document under `/teachers/{teacherId}/students/{studentId}` must contain `id == studentId`, `teacherId == teacherId`, matching `teacherCode == get(/databases/$(database)/documents/teachers/$(teacherId)).data.teacherCode`, valid `className` (2–20 chars matching `^(1[0-2]|[1-9])(-[0-9]{2}|[ -]*["'`]?[A-Za-z0-9]{1,10}["'`]?)$`, supporting both `6-02` and `8-"D"`), and a valid `studentUid`.
   - `id`, `teacherId`, `studentUid`, and `createdAt` are immutable after creation.
4. **Teacher Code Directory Isolation**:
   - `/teacherCodes/{teacherCode}` only stores non-PII routing fields (`teacherCode`, `teacherId`, `teacherName`, `schoolName`, `testDurationMinutes`, `createdAt`, `updatedAt`).
   - Only verified signed-in users may `get` a specific `/teacherCodes/{teacherCode}` document; `list` is restricted to `resource.data.teacherId == request.auth.uid`.
   - A teacher may only claim or update a `/teacherCodes/{teacherCode}` document if `teacherId == request.auth.uid` and `/teachers/{request.auth.uid}` exists.
5. **Leaderboard PII Isolation**:
   - `/leaderboard/{entryId}` strictly rejects unknown keys (`hasOnly`) and forbids any email, phone, password hash, secret token, cheat logs, or test mistake payloads.
   - Only public summary documents (`isPublic == true`) or the owning user (`ownerUid == request.auth.uid`) may be read. Only the owning user (`ownerUid == request.auth.uid`) may create or update their own entry (`ownerUid` and `createdAt` immutable).
6. **Immutable Ownership & Timestamps**:
   - On creation: `createdAt == request.time && updatedAt == request.time`.
   - On update: `createdAt == resource.data.createdAt && updatedAt == request.time`, and every collection enforces `request.resource.data.diff(resource.data).affectedKeys().hasOnly([...])`.
7. **Default Deny & No `get()` in `allow list`**:
   - Top-level `match /{document=**} { allow read, write: if false; }`.
   - Zero `get()` or `exists()` calls inside any `allow list` rule.

---

## 2. Adversarial Test Matrix ("Dirty Dozen")

1. **Cross-Teacher Student Read (`get` / `list`)**:
   - *Actor*: Teacher B (`uid: teacher_b`)
   - *Target*: `/teachers/teacher_a/students/student_1`
   - *Expected*: `DENY` (both `get` and `list` fail because `request.auth.uid != 'teacher_a'` and `resource.data.studentUid != 'teacher_b'`).
2. **Cross-Teacher Student Mutation (`update` / `delete`)**:
   - *Actor*: Teacher B (`uid: teacher_b`) attempting to clear `cheatLogs` or delete `/teachers/teacher_a/students/student_1`
   - *Expected*: `DENY`.
3. **Cross-Teacher Private Profile Snooping**:
   - *Actor*: Teacher B (`uid: teacher_b`) reading or listing `/teachers/teacher_a`
   - *Expected*: `DENY`.
4. **Cross-Teacher TeacherCode Hijack**:
   - *Actor*: Teacher B (`uid: teacher_b`) updating `/teacherCodes/UST-AAAA` (owned by `teacher_a`) to point `teacherId` to `teacher_b`
   - *Expected*: `DENY` (`resource.data.teacherId == request.auth.uid` fails and `teacherId` is immutable).
5. **Unverified Auth Token Write**:
   - *Actor*: Signed-in user with `token.email_verified == false` writing `/teachers/{uid}` or `/leaderboard/{id}`
   - *Expected*: `DENY`.
6. **Student Moving Self to Different Teacher via Update**:
   - *Actor*: Student (`uid: student_u1`) updating `/teachers/teacher_a/students/s1` with `teacherId: 'teacher_b'`
   - *Expected*: `DENY` (`teacherId` is excluded from `affectedKeys().hasOnly(...)` and equality check fails).
7. **Privilege Escalation / Extra Field Injection**:
   - *Actor*: Teacher A updating `/teachers/teacher_a` with `{ role: 'superadmin' }` or `/leaderboard/s1` with `{ cheatLogs: [...], email: 'x@y.uz' }`
   - *Expected*: `DENY` (`hasOnly(...)` rejects unexpected keys).
8. **Invalid Class Name Injection**:
   - *Actor*: User creating `/teachers/teacher_a/students/s1` or `/leaderboard/s1` with `className: "99-99"` or `"<script>"`
   - *Expected*: `DENY` (custom class regex fails).
9. **Spoofed Timestamps**:
   - *Actor*: User creating `/teachers/teacher_a` with backdated `createdAt` or `updatedAt != request.time`
   - *Expected*: `DENY`.
10. **Path / ID Injection**:
    - *Actor*: Request targeting `/teachers/teacher_a/students/bad.id$with!chars`
    - *Expected*: `DENY` (`isValidId` fails).
11. **Leaderboard Entry Ownership Hijack**:
    - *Actor*: User B (`uid: user_b`) updating `/leaderboard/entry_a` (where `resource.data.ownerUid == 'user_a'`)
    - *Expected*: `DENY`.
12. **Teacher Code Enumeration (`list /teacherCodes`)**:
    - *Actor*: Any user running `list` across `/teacherCodes` for codes not owned by them
    - *Expected*: `DENY` (`resource.data.teacherId == request.auth.uid` fails on docs not owned by actor).
