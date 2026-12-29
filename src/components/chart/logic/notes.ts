import type { NoteRow } from "../types";

/** Who signed a note and when. A note is signed only when both are on file; nothing else may be called "Signed". */
export function signatureOf(n: Pick<NoteRow, "author_name" | "author_role" | "signed_at">): {
  signed: boolean;
  /** The person, or "Author not recorded". */
  author: string;
} {
  const name = n.author_name?.trim() ?? "";
  return {
    signed: !!name && !Number.isNaN(Date.parse(n.signed_at ?? "")),
    author: name || "Author not recorded",
  };
}
