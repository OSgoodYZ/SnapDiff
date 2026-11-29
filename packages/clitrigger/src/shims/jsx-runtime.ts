// Build-time stand-in for `react/jsx-runtime` (see ./react.ts).
const J = (globalThis as unknown as { __CLITRIGGER_EXT__: { jsxRuntime: typeof import('react/jsx-runtime') } }).__CLITRIGGER_EXT__.jsxRuntime;
export const { jsx, jsxs, Fragment } = J;
