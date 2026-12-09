// @vitest-environment jsdom
import { afterEach, beforeAll, expect, test } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { activate } from './client.js';
import type { SessionPanelProps } from './host-types.js';

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const answers: Record<string, unknown> = {
  vcs: { git: false, svn: false },
  changes: { files: [{ path: 'a.txt', status: 'M', binary: false, tooLarge: false }], truncated: false, baseAt: '2026-01-01T00:00:00Z', captures: [] },
  file: { path: 'a.txt', status: 'M', binary: false, tooLarge: false, oldText: 'alpha\n', newText: 'omega\n' },
  source: { ok: true },
};

test('reopening shows the last list and diff at once, while the fresh ones load', async () => {
  const Panel = activate().sessionPanel;
  let serverAnswers = true;
  const requests: string[] = [];
  const fetchJson = ((p: string, init?: RequestInit) => {
    requests.push(init?.body ? `${p} ${init.body}` : p);
    const kind = /\/(vcs|changes|file|source)\b/.exec(p)![1];
    return serverAnswers ? Promise.resolve(answers[kind]) : new Promise(() => {}); // false: a server that never answers
  }) as SessionPanelProps['fetchJson'];
  const props: SessionPanelProps = {
    sessionId: 's1', projectId: 'p1', onClose: () => {}, settings: {}, lang: 'en', theme: 'dark',
    fetchJson, sendWs: () => {}, onWsEvent: () => () => {},
  };

  const first = render(<Panel {...props} />);
  await first.findByText('omega');
  expect(requests).toContain('sessions/s1/source {"source":"snapshot"}'); // so the server knows whether to snapshot next time
  first.unmount();

  serverAnswers = false;
  requests.length = 0;
  const second = render(<Panel {...props} />);
  await second.findByText('omega'); // the diff, from the cache
  expect(second.getAllByText('a.txt').length).toBeGreaterThan(0); // the list too
  // Still refreshing behind it, and the list didn't wait for the working-copy check.
  expect(requests.filter((r) => /\/(changes|file)\b/.test(r))).toHaveLength(2);
});

test('Ctrl+F finds in the diff: Enter / Shift+Enter step through the matches and wrap, Escape closes', async () => {
  const Panel = activate().sessionPanel;
  const fetchJson = ((p: string) => Promise.resolve(answers[/\/(vcs|changes|file|source)\b/.exec(p)![1]])) as SessionPanelProps['fetchJson'];
  const view = render(<Panel sessionId="s2" projectId="p1" onClose={() => {}} settings={{}} lang="en" theme="dark"
    fetchJson={fetchJson} sendWs={() => {}} onWsEvent={() => () => {}} />);
  fireEvent.keyDown(await view.findByText('omega'), { key: 'f', ctrlKey: true });
  const input = view.getByPlaceholderText('Find');
  fireEvent.change(input, { target: { value: 'A' } }); // two in "alpha", one in "omega"
  view.getByText('1/3');
  fireEvent.keyDown(input, { key: 'Enter' });
  view.getByText('2/3');
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  view.getByText('3/3');
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(view.queryByPlaceholderText('Find')).toBeNull();
});
