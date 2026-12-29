// The document vault's limits, as plain values: the browser reads them too, so this file
// imports nothing. The rules themselves are in ./vault.ts, and are enforced on the server.

const MB = 1024 * 1024;

export const VAULT_LIMITS = {
  /** The largest file. The store is told to refuse more, and the server checks what arrived. */
  maxFileBytes: 50 * MB,
  /** What one unit may keep: its stored documents and the uploads it has started. */
  unitQuotaBytes: 500 * MB,
  unitMaxDocuments: 200,
  /** What a building's own documents may take, whatever its units keep. */
  buildingQuotaBytes: 2048 * MB,
  buildingMaxDocuments: 500,
  /** Longest name of a document, in characters. */
  titleMax: 200,
  /** How long the browser has to start sending a file once the upload is authorized. */
  uploadMinutes: 15,
  /** An upload that was authorized and never confirmed is removed after this long. */
  abandonedAfterHours: 24,
};

/**
 * The kinds of file the vault takes, and the extension each is stored under. Documents and
 * photos only: nothing a browser would run if it were ever shown one.
 */
export const VAULT_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
};

/** Who a building's document is for, from the fewest readers to the most. The first is the default. */
export const VAULT_AUDIENCES = ["reps", "tenants", "everyone"] as const;

/** A size as people read one. The same text on the server and in the browser. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MB) return `${Math.round(bytes / 1024)} KB`;
  const megabytes = bytes / MB;
  if (megabytes < 1024) return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
  return `${(megabytes / 1024).toFixed(1)} GB`;
}
