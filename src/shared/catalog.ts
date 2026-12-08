interface ArchiveState {
  is_archived: boolean | number;
}

/** An archived category also retires its subtags from new assignments; an existing assignment may be retained. */
export function canAssignItem(item: ArchiveState & { id: number }, assignedId?: number, parent?: ArchiveState): boolean {
  return item.id === assignedId || (!item.is_archived && !parent?.is_archived);
}
