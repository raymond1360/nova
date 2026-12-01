# Frozen future chat-event task material

`chatEvents.test.ts.fixture` is deliberately not a Vitest test filename. It is
not imported by frontend tests, and default test selection is unchanged. The
production `src/chatEvents.ts` and existing `src/chatEvents.test.ts` are unchanged
in this package. The frozen file includes the existing partial/error test and
five additional cases (three terminal states, normal streaming, unknown ID).

For a separately approved, new isolated project, copy this file byte-for-byte
to `apps/desktop/src/chatEvents.test.ts` **before** preparing the API task.
Freeze the target, test, lockfile, Vite/Vitest configuration, physical installed
dependencies and Node identity in that project's manifest. Do not reuse an old
database, Task, permission or model grant. The model writable list contains
only `apps/desktop/src/chatEvents.ts`; the test/configuration/dependencies are
trusted execution materials, not writable model context. State the complete
terminal-state contract in the approved task requirements.

Select `nova_vitest_chat_events` and the approved external `node.exe`. It fixes
cwd to `apps/desktop` and argv to:

```
node_modules/vitest/vitest.mjs run src/chatEvents.test.ts --maxWorkers=1 --minWorkers=1 --passWithNoTests=false
```

The original function is expected to fail the three terminal cases. A later
explicitly approved model task may add the guard; this package does not do so.
No test installation or environment repair is authorized. Tests execute trusted
project code with user permissions, can write caches/spawn processes/access
network, and are not a sandbox. Freeze dependency trust separately; a Node
executable hash is not a proof of dependencies or of a malicious project's tests.

After the real task reaches user acceptance, the development window must check
the exact target diff, original preimage, unchanged frozen tests and actual test
receipts. Bring the reviewed production fix **and this regression test** into
the formal source branch together, then run the approved relevant checks. Do
not bring synthetic patches from the offline harness into production or claim
that offline fake-API success proves real provider/task completion.
