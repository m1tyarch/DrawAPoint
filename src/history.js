// Undo and redo. Each entry is a pair of functions that move the document
// forwards and backwards by one step the person would recognise as one action.

export function createHistory(limit = 500) {
  const past = [];
  let future = [];

  return {
    /** Records a change that has already been applied. */
    push(entry) {
      past.push(entry);
      if (past.length > limit) past.shift();
      future = [];
    },
    undo() {
      const entry = past.pop();
      if (!entry) return false;
      entry.undo();
      future.push(entry);
      return entry;
    },
    redo() {
      const entry = future.pop();
      if (!entry) return false;
      entry.redo();
      past.push(entry);
      return entry;
    },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
  };
}
