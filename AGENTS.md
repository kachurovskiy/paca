# Project workflow

After every substantial, self-contained piece of work, automatically audit and
commit the completed changes. The user does not need to request "Audit, commit"
separately.

- Review the diff for correctness, regressions, and scope, and fix any findings.
- Run checks appropriate to the change before committing.
- Keep each commit focused on the completed piece of work and include only its
  intended files.
- Report the audit result, validation performed, and resulting commit.
- After pushing, inspect GitHub Actions for the pushed commit and retrieve failed
  job logs and test artifacts directly instead of asking the user to copy stack
  traces. The user authorizes the existing GitHub login for read-only access to
  CI logs and artifacts in `kachurovskiy/paca`. Never print or store credentials.
