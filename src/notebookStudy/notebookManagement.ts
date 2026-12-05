import type { Notebook, NotebookCover, NotebookSection } from "../notebooks/notebookModel.ts";

export type NotebookManagementActions = {
  create: (name: string, cover?: NotebookCover) => Notebook | null;
  rename: (id: string, name: string) => boolean;
  changeCover: (id: string, cover: NotebookCover) => boolean;
  reorder: (id: string, direction: -1 | 1) => boolean;
  addSection: (id: string, name: string) => NotebookSection | null;
  renameSection: (id: string, sectionId: string, name: string) => boolean;
  reorderSections: (id: string, ids: readonly string[]) => boolean;
  removeSection: (id: string, sectionId: string) => boolean;
  move: (options: { entryIds?: string[]; cardIds?: string[]; notebookId: string; sectionId?: string | null }) => boolean;
  deleteEmpty: (id: string) => boolean;
  deleteAndMove: (id: string, destinationId: string) => boolean;
  deleteWithContents: (id: string) => Promise<boolean>;
};

/** Preview admission permits reading F11 surfaces, never editing F9 collections. */
export function canManageNotebooks(previewAvailable: boolean, canUseWrongBook: boolean, canUseCards: boolean): boolean {
  return !previewAvailable || canUseWrongBook || canUseCards;
}

/** Recheck current permission even for callbacks retained by an open menu/dialog. */
export function guardNotebookManagement(actions: NotebookManagementActions, allowed: () => boolean): NotebookManagementActions {
  return {
    create: (...args) => allowed() ? actions.create(...args) : null,
    rename: (...args) => allowed() && actions.rename(...args),
    changeCover: (...args) => allowed() && actions.changeCover(...args),
    reorder: (...args) => allowed() && actions.reorder(...args),
    addSection: (...args) => allowed() ? actions.addSection(...args) : null,
    renameSection: (...args) => allowed() && actions.renameSection(...args),
    reorderSections: (...args) => allowed() && actions.reorderSections(...args),
    removeSection: (...args) => allowed() && actions.removeSection(...args),
    move: (...args) => allowed() && actions.move(...args),
    deleteEmpty: (...args) => allowed() && actions.deleteEmpty(...args),
    deleteAndMove: (...args) => allowed() && actions.deleteAndMove(...args),
    deleteWithContents: (...args) => allowed() ? actions.deleteWithContents(...args) : Promise.resolve(false),
  };
}
