import type { Row } from "./transport";

export type Channel = "qq" | "wechat";
export type Session = Readonly<{
  name: string;
  channel: Channel;
  uid: string;
  ticket: string;
  expires?: number;
  publicID?: string;
}>;

export type Issue = "offline" | "interrupted" | "network" | "expired" | "signIn" | "denied" |
  "format" | "limit" | "unavailable" | "unmatched";
export class ServiceError extends Error {
  constructor(readonly reason: Issue) { super(reason); }
}
export function fail(reason: Issue): never { throw new ServiceError(reason); }

// A job borrows the current account, transport and cancellation scope. Only a
// successful, still-visible scan may replace the account held by the service.
export interface Connection {
  readonly session?: Session;
  readonly deviceID: string;
  readonly request: typeof fetch;
  wait(milliseconds: number): Promise<void>;
  show(value: string): void;
  scanned(): void;
}
type Read = "stream" | "lyrics" | "stations";
type Write = "like" | "createPlaylist" | "renamePlaylist" | "deletePlaylist" | "addToPlaylist" |
  "removeFromPlaylist" | "saveAlbum";
type Personal = "stationNext" | "daily" | "playlists" | "playlist" | "liked" | "savedAlbums";
export type Operation = Read | Personal | Write;
export type Actions = { [K in Operation]?: (input: Row) => unknown } & {
  signIn(channel: Channel): Promise<Session> | Session;
};
export type Client = (connection: Connection) => Actions;

export function account(job: Connection): Session {
  const current = job.session;
  if (!current) fail("signIn");
  if (current.expires && Date.now() >= current.expires) fail("expired");
  return current;
}

export function encode(fields: Record<string, string | number>) {
  return Object.entries(fields).map(([key, value]) =>
    encodeURIComponent(key) + "=" + encodeURIComponent(String(value))).join("&");
}

export function collection(value: unknown, limit = 1000): Row[] {
  if (!Array.isArray(value) || value.some(r => !r || typeof r !== "object" || Array.isArray(r))) fail("format");
  if (value.length > limit) fail("limit");
  return value;
}
