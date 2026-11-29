import { useEffect, useState } from 'react';
import { fetchItems } from './api';

// Lists items and lets the user filter them by a search string.
export function ItemList({ projectId }: { projectId: string }) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchItems(projectId)
      .then((res) => { if (!cancelled) setItems(res); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [projectId]);

  const visible = items.filter((i) => i.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="list">
      <input value={query} onChange={(e) => setQuery(e.target.value)} />
      {loading && <span>Loading...</span>}
      {visible.map((i) => <div key={i}>{i}</div>)}
    </div>
  );
}

// Long comment line to show wrapping: the list keeps every item it receives, filters them by the search string on each render, and shows a loading hint while the first page of results is still on its way from the server.
// Short note added after the change: matching is case-insensitive now.
export const END = true;
