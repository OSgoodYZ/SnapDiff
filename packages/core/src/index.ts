export * from './types.js';
export { compareManifests } from './compare.js';
export { diffText, gaps, contextLines, splitLines, toUnifiedPatch, detectEol } from './diff.js';
export type { DiffLine, DiffSegment, Hunk, FileDiff, DiffOptions, Eol, Gap } from './diff.js';
