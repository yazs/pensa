// A short fingerprint of a piece of text (FNV-1a, 8 hex characters).
// Used by the app and by tools/record.mjs to tell whether a recording still
// matches its line: if the lesson text changes, the fingerprint changes too.
export function fingerprint(text) {
  const s = String(text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
