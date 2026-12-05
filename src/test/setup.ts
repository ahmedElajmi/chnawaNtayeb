// The global test setup (loaded by every test file through `test.setupFiles`).
//
// React act() environment: the flag is a GLOBAL read by react-dom's act support. It was
// previously set by ONE test file (ThemeContext.test.tsx) — with `isolate: false` the
// shared workers inherit (or not) that global depending on the FILE ORDER, which made
// the DOM tests of other files (catalog.test.tsx) intermittently run with the act()
// warnings and occasional timing failures. Setting it HERE makes the environment
// deterministic for every file, in every order. Harmless for the server tests (no
// React loaded).
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
