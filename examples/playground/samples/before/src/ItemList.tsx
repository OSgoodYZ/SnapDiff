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

// Long comment line to show wrapping: the list keeps every item it receives, filters them by the search string on each render, and shows a loading hint while the first page of results is still on its way from the server.
export const END = true;
