export interface FileEntry {
  /** sha256 of the file content (for symlinks: of the link target string). */
  hash: string;
  size: number;
  mtimeMs: number;
  /** NUL byte within the first 8000 bytes. */
  binary: boolean;
  /** Whether the content blob is kept. False for files over `maxFileBytes`. */
  stored: boolean;
  /** Symlinks are not followed; their content is the link target string. */
  symlink?: true;
}

export type SkipReason = 'too-large' | 'unreadable';

export interface SnapshotManifest {
  id: string;
  /** Absolute path, forward slashes. */
  root: string;
  label?: string;
  createdAt: string;
  /** Keyed by root-relative path with '/' separators. */
  files: Record<string, FileEntry>;
  skipped: Array<{ path: string; reason: SkipReason }>;
  /** True when the walk stopped at `maxFiles`; files past the limit are absent. */
  truncated: boolean;
}

export interface SnapshotSummary {
  id: string;
  root: string;
  label?: string;
  createdAt: string;
  fileCount: number;
}

export type ChangeStatus = 'A' | 'D' | 'M';

export interface ChangedFile {
  path: string;
  status: ChangeStatus;
  binary: boolean;
  /** Content not kept on at least one side, so no line diff is possible. */
  tooLarge: boolean;
}
