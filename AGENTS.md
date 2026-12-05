# Project checks

- Read `CLAUDE.md` for the project conventions.
- Run the build, full test suite and repository-wide checks in GitHub Actions. Use targeted checks locally for changed behavior.
- For shipping, carry the `npm run check` lane from a successful `Quality checks` run for the exact head. The suite already builds the project. Wait for CI before merging. If CI is unavailable, report that blocker.
