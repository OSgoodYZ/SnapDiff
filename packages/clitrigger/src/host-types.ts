// The parts of CLITrigger's extension API (apiVersion 1) this package uses.
// Source of truth: CLITrigger src/server/extensions/types.ts and src/client/src/extensions/host.ts.
import type { Router } from 'express';

export type SettingValue = string | number | boolean | string[];

export interface SessionInfo { id: string; projectId: string; workDir: string; resume: boolean }

export interface ExtensionContext {
  id: string;
  dataDir: string;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  router: Router;
  sessions: {
    get(id: string): SessionInfo | null;
    /** Host waits for the returned promise (up to 3s) before spawning the CLI. */
    onStart(fn: (s: SessionInfo) => void | Promise<void>): void;
    onDeleted(fn: (sessionId: string) => void | Promise<void>): void;
  };
  settings: {
    get<T extends SettingValue = SettingValue>(key: string, projectId?: string): T | undefined;
    onChange(fn: (key: string, projectId: string | null) => void): void;
  };
  mcp: {
    registerTool(
      name: string,
      def: { description: string; args?: Record<string, { type: 'string' | 'number' | 'boolean'; description?: string; optional?: boolean }> },
      handler: (args: Record<string, unknown>) => unknown,
    ): void;
  };
}

export interface HostWsEvent { type: string; projectId?: string }

export interface SessionPanelProps {
  sessionId: string;
  projectId: string;
  onClose: () => void;
  settings: Record<string, SettingValue>;
  lang: 'en' | 'ko';
  theme: string;
  fetchJson: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  sendWs: (message: object) => void;
  onWsEvent: (cb: (event: HostWsEvent) => void) => () => void;
}
