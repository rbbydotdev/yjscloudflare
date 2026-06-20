// The document id lives in the URL (?doc=…) so sharing the link shares the doc.
// One id == one Durable Object == one collaborative document.

export function getDocId(): string {
  const url = new URL(window.location.href);
  let id = url.searchParams.get("doc");
  if (!id) {
    id = newDocId();
    url.searchParams.set("doc", id);
    window.history.replaceState({}, "", url.toString());
  }
  return id;
}

export function newDocId(): string {
  // Readable-ish slug; uniqueness from crypto.
  const uuid =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return uuid.replace(/-/g, "").slice(0, 10);
}

export function shareUrl(): string {
  return window.location.href;
}
