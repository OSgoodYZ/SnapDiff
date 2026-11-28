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

// - **[CodeVetter](https://github.com/Codevetter/codevetter)** Execution-backed verification for AI-written changes: proves a change satisfies its requested task by running the evidence checks locally and recording inspectable, source-bound receipts.
// - **[kitbag](https://github.com/cargopete/kitbag)** Carries MCP servers, rules, skills and slash commands between Claude Code, Codex CLI, Gemini CLI and Cursor.
export const END = true;
