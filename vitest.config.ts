import { defineConfig } from 'vitest/config';

// Only the repo's own tests; agent worktrees under .claude/ hold full repo copies.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
  },
});
