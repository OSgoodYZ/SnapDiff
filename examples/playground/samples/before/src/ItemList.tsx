import { useState } from 'react';
import { fetchItems } from './api';

// Lists items and lets the user filter them by a search string.
export function ItemList({ projectId }: { projectId: string }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<string[]>([]);

  async function load() {
    const res = await fetchItems(projectId);
    setItems(res);
  }

  const visible = items.filter((i) => i.includes(query));

  return (
    <div className="list">
      <input value={query} onChange={(e) => setQuery(e.target.value)} />
      {visible.map((i) => <div key={i}>{i}</div>)}
    </div>
  );
}

export function count(items: string[]) {
  return items.length;
}

// - **[CodeVetter](https://github.com/Codevetter/codevetter)** Execution-backed verification for AI-written changes: proves a change satisfies its requested task by running the evidence checks locally and recording inspectable, source-bound receipts.
export const END = true;
