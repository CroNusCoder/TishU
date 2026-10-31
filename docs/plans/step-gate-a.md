# Gate A plan: before interns get codes

AFK run: written and followed without waiting for approval. Domain, production bootstrap and inviting interns stay with the owner.

1. Go through every §12 item touching sign-in, sessions or access. Find the code and the test for each.
2. Read the code as an attacker. Write a failing test for each suspicion in `apps/worker/test/gate-a.test.ts`, and run them
   before changing anything, so each gap is proven.
3. Fix the code until they pass. Never weaken a test.
4. Write the item → code → test table to `docs/security-gate-a.md`, including what's not built yet.
