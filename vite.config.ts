import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss()],
    define: {
      // Versions the service worker cache: each build gets a new cache and an update prompt
      __BUILD_ID__: JSON.stringify(Date.now().toString(36)),
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, 'src'),
      },
    },
    test: {
      // React act() environment for every DOM test: the flag is a GLOBAL — a per-file
      // set is an ordering hazard with `isolate: false` (the shared workers may or may
      // not have run a file that set it: the intermittent catalog.test.tsx flakiness).
      setupFiles: ['./src/test/setup.ts'],
      // Agent sessions create git worktrees under .claude/worktrees; their stale
      // test files must never run alongside the real suite.
      exclude: [...configDefaults.exclude, '**/.claude/**'],
      // Reuse workers across files: the suite is pure logic, isolation buys nothing.
      isolate: false,
      // Two lanes: the Firestore emulator suites share one emulator base and wipe
      // collections between their tests, so they must never overlap (see lot T1 and
      // docs/solution/qualite-tests.md). Everything else keeps full parallelism.
      // Convention: any new test file that touches FIRESTORE_EMULATOR_HOST must be added
      // to the `emulator` project's include AND the `unit` project's exclude — both at once.
      projects: [
        {
          test: {
            name: 'emulator',
            include: [
              'server/storage/firestoreStore.test.ts',
              'server/storage/firestoreStore.attempt.test.ts',
              'server/storage/firestoreStore.order.test.ts',
              'server/routes/kitchenStockConvergence.test.ts',
            ],
            // One emulator suite at a time: they share the same base.
            fileParallelism: false,
            // Different maxWorkers than `unit` requires a distinct groupOrder (Vitest 5).
            sequence: { groupOrder: 1 },
          },
        },
        {
          test: {
            name: 'dom',
            // The DOM lane (every @vitest-environment happy-dom file): ISOLATED. The DOM
            // suites share React providers and container mocks through module state —
            // with `isolate: false` the shared workers let a mock/container lease from
            // one file bleed into another (the intermittent catalog.test.tsx flake:
            // a provider rendered the DEVICE-default language instead of the fixture's).
            // Full isolation per file makes every DOM suite order-independent.
            isolate: true,
            include: [
              'src/features/backoffice/BackofficeLoginModal.test.tsx',
              'src/features/backoffice/shell/StepUpGate.test.tsx',
              'src/features/catalog/components/catalog.test.tsx',
              'src/shared/ui/AvatarButton.test.tsx',
              'src/shared/ui/LinkTabs.test.tsx',
              'src/shared/ui/PageHeading.test.tsx',
              'src/shared/ui/Skeleton.test.tsx',
              'src/shared/ui/EmptyState.test.tsx',
              'src/shared/ui/Sheet.test.tsx',
              'src/app/providers/ThemeContext.test.tsx',
              'src/app/layout/ProfilePanel.test.tsx',
              'src/app/layout/BrandMark.test.tsx',
              'src/app/layout/PillTab.test.tsx',
            ],
            exclude: [...configDefaults.exclude, '**/.claude/**'],
            sequence: { groupOrder: 2 },
          },
        },
        {
          test: {
            name: 'unit',
            include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)'],
            exclude: [
              ...configDefaults.exclude,
              '**/.claude/**',
              'server/storage/firestoreStore.test.ts',
              'server/storage/firestoreStore.attempt.test.ts',
              'server/storage/firestoreStore.order.test.ts',
              'server/routes/kitchenStockConvergence.test.ts',
              'src/features/backoffice/BackofficeLoginModal.test.tsx',
              'src/features/backoffice/shell/StepUpGate.test.tsx',
              'src/features/catalog/components/catalog.test.tsx',
              'src/shared/ui/AvatarButton.test.tsx',
              'src/shared/ui/LinkTabs.test.tsx',
              'src/shared/ui/PageHeading.test.tsx',
              'src/shared/ui/Skeleton.test.tsx',
              'src/shared/ui/EmptyState.test.tsx',
              'src/shared/ui/Sheet.test.tsx',
              'src/app/providers/ThemeContext.test.tsx',
              'src/app/layout/ProfilePanel.test.tsx',
              'src/app/layout/BrandMark.test.tsx',
              'src/app/layout/PillTab.test.tsx',
            ],
          },
        },
      ],
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
