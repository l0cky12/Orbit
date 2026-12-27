/** Only the current Bot survives a restart. The trail belongs to this window. */
export class Visits {
  private back: string[] = [];
  private forward: string[] = [];

  clear() {
    this.back = [];
    this.forward = [];
  }

  leave(current: string) {
    this.back.push(current);
    if (this.back.length > 100) this.back.shift();
    this.forward = [];
  }

  step(by: -1 | 1, current: string, available: ReadonlySet<string>) {
    const from = by === -1 ? this.back : this.forward;
    const to = by === -1 ? this.forward : this.back;
    while (from.length) {
      const id = from.pop();
      if (id && id !== current && available.has(id)) {
        to.push(current);
        return id;
      }
    }
  }
}
