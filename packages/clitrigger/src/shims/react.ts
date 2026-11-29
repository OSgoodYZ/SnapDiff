// Build-time stand-in for `react`: re-exports the CLITrigger host's React so the
// extension never ships (or runs) a second copy.
// ponytail: named exports listed by hand — add here if bundled code imports another one.
const R = (globalThis as unknown as { __CLITRIGGER_EXT__: { React: typeof import('react') } }).__CLITRIGGER_EXT__.React;
export default R;
export const {
  useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useContext, useReducer, useId,
  createContext, createElement, cloneElement, isValidElement, Fragment, Component, PureComponent, memo, forwardRef, Children,
} = R;
