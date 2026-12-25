// Checked channels are independent of the focused inspector and time range.
// Each edit replaces the Set so previous selections can travel through Undo.
export function trackSelection(rows = []) {
  return { ids: new Set(rows.map(t => t.id)), anchor: rows[0]?.id };
}

export function pickTrack(tracks, selection, id, focused, event) {
  const index = tracks.findIndex(t => t.id === id);
  if (index < 0) return selection;
  const ids = new Set(selection.ids);
  const anchor = selection.anchor ?? focused;
  const start = tracks.findIndex(t => t.id === anchor);
  if (event.shiftKey && start >= 0) {
    for (let i = Math.min(start, index); i <= Math.max(start, index); i++)
      ids.add(tracks[i].id);
    return { ids, anchor };
  }
  // A modifier click adds to the active inspector track. Plain checkboxes
  // always pick only the channels the user has explicitly checked.
  if (!ids.size && (event.ctrlKey || event.metaKey) && start >= 0 && anchor !== id)
    ids.add(anchor);
  // Shift extends from the last touched row, even if it was unchecked.
  if (!ids.delete(id)) ids.add(id);
  return { ids, anchor: ids.size ? id : undefined };
}

// Limit the change for the entire group at the first fader boundary.
export function gainStep(rows, delta) {
  const values = rows.map(t => t.gain);
  return Math.max(-60 - Math.min(...values), Math.min(delta, 12 - Math.max(...values)));
}

// Aligned selection exports follow the same convention as a single aligned
// WAV. The checkboxes choose the sources, including muted or non-solo tracks.
export function checkedMix(rows) {
  return rows.map(({ blob, meta, start, gain, pan }) =>
    ({ blob, meta, start, gain, pan, mute: false, solo: false }));
}
