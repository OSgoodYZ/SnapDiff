import type { ChangedFile } from '@snapdiff/core';
import { defaultLabels, type Labels } from './labels.js';

export interface FileListItem extends ChangedFile {
  additions?: number;
  deletions?: number;
}

export interface FileListProps {
  files: FileListItem[];
  selected: string | null;
  onSelect: (path: string) => void;
  labels?: Partial<Labels>;
}

export function FileList({ files, selected, onSelect, labels }: FileListProps) {
  const L = { ...defaultLabels, ...labels };
  if (files.length === 0) return <div className="sd-message">{L.noFiles}</div>;
  return (
    <ul className="sd-files" role="listbox" aria-label="Changed files">
      {files.map((f) => {
        const slash = f.path.lastIndexOf('/');
        return (
          <li key={f.path} role="option" aria-selected={f.path === selected}>
            <button type="button" className="sd-file" data-selected={f.path === selected} onClick={() => onSelect(f.path)} title={f.path}>
              <span className={`sd-status sd-status-${f.status}`}>{f.status}</span>
              <span className="sd-file-name">
                {f.path.slice(slash + 1)}
                {slash > 0 && <span className="sd-file-dir">{f.path.slice(0, slash)}</span>}
              </span>
              {(f.additions !== undefined || f.deletions !== undefined) && (
                <span className="sd-stat">
                  {!!f.additions && <span className="sd-stat-add">+{f.additions}</span>}
                  {!!f.deletions && <span className="sd-stat-del">−{f.deletions}</span>}
                </span>
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
