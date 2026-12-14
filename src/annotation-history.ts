import type { Annotation } from "./models";

export class AnnotationHistory {
  private static readonly MAX = 50;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  /** Called whenever what can be undone or redone changes. */
  onChange: (() => void) | null = null;

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }

  push(anns: Annotation[]): void {
    this.undoStack.push(JSON.stringify(anns));
    if (this.undoStack.length > AnnotationHistory.MAX)
      this.undoStack.shift();
    this.redoStack = [];
    this.onChange?.();
  }

  undo(current: Annotation[]): Annotation[] | null {
    if (!this.undoStack.length) return null;
    this.redoStack.push(JSON.stringify(current));
    const prev = JSON.parse(this.undoStack.pop()!) as Annotation[];
    this.onChange?.();
    return prev;
  }

  redo(current: Annotation[]): Annotation[] | null {
    if (!this.redoStack.length) return null;
    this.undoStack.push(JSON.stringify(current));
    const next = JSON.parse(this.redoStack.pop()!) as Annotation[];
    this.onChange?.();
    return next;
  }

  /** The undo and redo steps, to move them with a tab to another window. */
  exportState(): { undo: string[]; redo: string[] } {
    return { undo: [...this.undoStack], redo: [...this.redoStack] };
  }

  importState(state: { undo: string[]; redo: string[] }): void {
    this.undoStack = [...state.undo];
    this.redoStack = [...state.redo];
    this.onChange?.();
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.onChange?.();
  }
}
