export interface Labels {
  split: string;
  unified: string;
  wrap: string;
  noChanges: string;
  eolOnly: string;
  truncated: string;
  showAnyway: string;
  binary: string;
  tooLarge: string;
  noFiles: string;
  loading: string;
  selectFile: string;
  expandDown: string;
  expandUp: string;
  expandAll: (hidden: number) => string;
  moreRows: (n: number) => string;
  fileCount: (n: number) => string;
  sections: { changes: string; unversioned: string; missing: string; excluded: string; ignored: string };
}

export const defaultLabels: Labels = {
  split: 'Split',
  unified: 'Unified',
  wrap: 'Wrap',
  noChanges: 'No changes',
  eolOnly: 'Only line endings changed',
  truncated: 'This diff is large and is hidden.',
  showAnyway: 'Show anyway',
  binary: 'Binary file — not shown',
  tooLarge: 'File too large to diff',
  noFiles: 'No changed files',
  loading: 'Loading…',
  selectFile: 'Select a file',
  expandDown: 'Expand down',
  expandUp: 'Expand up',
  expandAll: (n) => `Expand all ${n} lines`,
  moreRows: (n) => `Show ${n} more rows`,
  fileCount: (n) => `${n} ${n === 1 ? 'file' : 'files'}`,
  sections: { changes: 'Changes', unversioned: 'Unversioned files', missing: 'Locally deleted files', excluded: 'Excluded changes', ignored: 'Ignored files' },
};
