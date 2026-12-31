// Type-only subset of the Toneply 1.0 source contract. The host owns playback.
// Stable references only. The queue never stores credentials or playback URLs.
export type Track = {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  artwork?: string;
  artistID?: number;
  albumID?: number;
};

export type CollectionKind = "playlist" | "album" | "artist";

export type CollectionRef = {
  id: number;
  source?: string;
  kind: CollectionKind;
  title: string;
  subtitle: string;
  leader?: string;
  artwork?: string;
  count: number;
};

export type Link = { kind: CollectionKind | "song"; id: number };

export interface Catalog {
  charts(signal: AbortSignal): Promise<CollectionRef[]>;
  recommendations(limit: number, category: string | undefined, signal: AbortSignal): Promise<CollectionRef[]>;
  songs(list: CollectionRef, signal: AbortSignal, details?: (list: CollectionRef) => void): Promise<Track[]>;
  searchSongs(keyword: string, offset: number, limit: number, signal: AbortSignal,
    partial?: (rows: Track[]) => void): Promise<Track[]>;
  searchCollections(keyword: string, kind: CollectionKind, offset: number, limit: number,
    signal: AbortSignal): Promise<CollectionRef[]>;
  resolveShare(value: string, signal: AbortSignal): Promise<Link | undefined>;
  song(id: number, signal: AbortSignal): Promise<Track>;
  highlight?(lists: CollectionRef[]): CollectionRef | undefined;
  /** Return only curated local messages, never server or exception text. */
  describe?(error: unknown): string | undefined;
}

export interface MusicSource {
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  readonly categories?: readonly string[];
  readonly catalog: Catalog;
  readonly playback?: "catalog" | "native";
  readonly externalLinks?: boolean;
  deactivate?(): void;
  url?(kind: Link["kind"], id: number): string | undefined;
}

export interface SourceHost {
  register(source: MusicSource): () => void;
  online(key: string): boolean;
}
