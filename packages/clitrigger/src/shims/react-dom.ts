// Build-time stand-in for `react-dom`: the CLITrigger host's ReactDOM (portals must
// belong to the same React as the rest of the tree).
const D = (globalThis as unknown as { __CLITRIGGER_EXT__: { ReactDOM: typeof import('react-dom') } }).__CLITRIGGER_EXT__.ReactDOM;
export default D;
export const { createPortal } = D;
