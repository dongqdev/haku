'use strict';

// An unclear point is written into a draft as one of these markers and resolved with the user before anything is
// published. The Korean marker is matched exactly, the English one case-insensitively. A half-written marker
// (no closing bracket, or no brackets) is deliberately not a marker.
const UNRESOLVED_MARKERS = ['[확인 필요]', '[NEEDS CLARIFICATION]'];

// Returns the first marker found in the text, or null. The text is compared in a normalised form so that spacing
// and width variants are caught too: full-width brackets (NFKC), no space or several spaces or a line break inside
// the marker, any letter case. A bracketed phrase in other words is not a marker (see the plan skill for how to
// mention the marker itself).
const squash = t => t.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
function findMarker(text) {
  if (typeof text !== 'string') return null;
  const flat = squash(text);
  return UNRESOLVED_MARKERS.find(m => flat.includes(squash(m))) || null;
}

module.exports = { UNRESOLVED_MARKERS, findMarker };
