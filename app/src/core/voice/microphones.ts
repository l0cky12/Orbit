export interface Microphone {
  readonly id: string;
  readonly name: string;
}

export interface RankedMicrophone extends Microphone {
  readonly state: "in-use" | "connected" | "missing";
}

/** The saved order first, then the microphones that were never ranked. The shell records with the first connected one. */
export function rankMicrophones(saved: readonly Microphone[], connected: readonly Microphone[]): readonly RankedMicrophone[] {
  const isConnected = ({ id }: Microphone) => connected.some((microphone) => microphone.id === id);
  const all = [...saved, ...connected.filter(({ id }) => !saved.some((microphone) => microphone.id === id))];
  const used = all.find(isConnected);
  return all.map((microphone) => ({ ...microphone, state: microphone === used ? "in-use" : isConnected(microphone) ? "connected" : "missing" }));
}

export function moveMicrophone(microphones: readonly Microphone[], from: number, by: 1 | -1): readonly Microphone[] {
  const moved = microphones.map(({ id, name }) => ({ id, name }));
  moved.splice(from + by, 0, ...moved.splice(from, 1));
  return moved;
}
