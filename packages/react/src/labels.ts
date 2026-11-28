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
};
