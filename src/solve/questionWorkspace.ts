/** In-memory workspaces belong to one account and one uploaded question list. */
export class QuestionWorkspace<T> {
  private owner = "";
  private scope: unknown = null;
  private records = new Map<string, T>();
  activeId: string | null = null;

  bind(owner: string, scope: unknown) {
    if (this.owner !== owner || this.scope !== scope) {
      this.records.clear();
      this.activeId = null;
      this.owner = owner;
      this.scope = scope;
    }
  }

  save(id: string, snapshot: T) { this.records.set(id, snapshot); }
  get(id: string): T | undefined { return this.records.get(id); }
}
