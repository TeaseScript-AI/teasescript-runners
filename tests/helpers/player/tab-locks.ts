/**
 * A browser's lock manager for one test's tabs (`TabHost.locks`), a client each: exclusive locks in request order,
 * `ifAvailable` only where none is held or waiting, a request given up by its signal, a closed client's requests dropped
 * and locks released. A client's next query or grant of a name can be held until the test lets it go; its next query,
 * or its next matching request, refused.
 */

interface Request {
  readonly name: string;
  readonly client: string;
  readonly granted: (lock: Lock | null) => void;
  readonly refused: (error: DOMException) => void;
}

/** A query held for a test: `reached` once its snapshot is taken; `release` answers it. */
export interface HeldQuery {
  readonly reached: Promise<void>;
  readonly release: () => void;
}

/** A grant held for a test: `reached` once the lock is the client's; `release` runs its callback, `refuse` rejects. */
export interface HeldGrant extends HeldQuery {
  readonly refuse: () => void;
}

export class TabLocks {
  private readonly held = new Map<string, Request>();
  private readonly waiting: Request[] = [];
  private readonly closed = new Set<string>();
  private readonly holds = new Map<string, { reach: () => void; gate: Promise<void> }>();
  private readonly grantHolds = new Map<string, { reach: () => void; gate: Promise<boolean> }>();
  private readonly refusals = new Set<string>();
  private readonly requestRefusals = new Map<
    string,
    {
      readonly matches: (name: string, options: LockOptions) => boolean;
      readonly every: boolean;
      count: number;
    }
  >();

  /** The lock manager as `client` sees it. */
  client(client: string) {
    const request = <T>(
      name: string,
      second: LockOptions | ((lock: Lock | null) => T),
      third?: (lock: Lock | null) => T,
    ): Promise<Awaited<T>> => {
      if (typeof second === "function") return this.request(client, name, {}, second);
      if (third === undefined) throw new TypeError("A lock request needs its callback.");
      return this.request(client, name, second, third);
    };
    return { request, query: () => this.query(client) };
  }

  /** Holds `client`'s next query. */
  holdQuery(client: string): HeldQuery {
    return held(this.holds, client);
  }

  /** The client that holds `name` now, if any. */
  holder(name: string): string | undefined {
    return this.held.get(name)?.client;
  }

  /** Holds `client`'s next grant of `name`. */
  holdGrant(client: string, name: string): HeldGrant {
    let reach: () => void = () => {};
    let decide: (refuse: boolean) => void = () => {};
    const reached = new Promise<void>((settle) => (reach = settle));
    const gate = new Promise<boolean>((settle) => (decide = settle));
    this.grantHolds.set(`${client} ${name}`, { reach, gate });
    return { reached, release: () => decide(false), refuse: () => decide(true) };
  }

  /** Refuses `client`'s next query, as a browser may. */
  refuseQuery(client: string) {
    this.refusals.add(client);
  }

  /** Refuses `client`'s next request that `matches`, or each one with `every`; `refused()` counts them. */
  refuseRequest(
    client: string,
    matches: (name: string, options: LockOptions) => boolean,
    every = false,
  ) {
    const refusal = { matches, every, count: 0 };
    this.requestRefusals.set(client, refusal);
    return { refused: () => refusal.count };
  }

  /** Closes `client` as a closed tab: its waiting requests are dropped and its locks go. */
  close(client: string) {
    this.closed.add(client);
    for (const request of this.waiting.filter((each) => each.client === client))
      this.waiting.splice(this.waiting.indexOf(request), 1);
    for (const [name, request] of Array.from(this.held))
      if (request.client === client) {
        this.held.delete(name);
        this.grant(name);
      }
  }

  private request<T>(
    client: string,
    name: string,
    options: LockOptions,
    callback: (lock: Lock | null) => T,
  ): Promise<Awaited<T>> {
    return new Promise<Awaited<T>>((resolve, reject) => {
      const abort = () => new DOMException("The request was aborted.", "AbortError");
      // A closed tab's code runs no further: its requests are never answered.
      if (this.closed.has(client)) return;
      if (options.signal?.aborted) return reject(abort());
      const refusal = this.requestRefusals.get(client);
      if (refusal?.matches(name, options)) {
        refusal.count += 1;
        if (!refusal.every) this.requestRefusals.delete(client);
        // After a turn of the event loop, as a grant comes, so that a tab asking again in a loop lets time move.
        return void setTimeout(
          () => reject(new DOMException("The request was refused.", "InvalidStateError")),
          0,
        );
      }
      const run = async (lock: Lock | null): Promise<Awaited<T>> => await callback(lock);
      if (
        options.ifAvailable &&
        (this.held.has(name) || this.waiting.some((each) => each.name === name))
      )
        return void setTimeout(() => void run(null).then(resolve, reject), 0);
      const request: Request = {
        name,
        client,
        granted: (lock) =>
          void run(lock)
            .then(resolve, reject)
            .finally(() => {
              if (this.held.get(name) !== request) return;
              this.held.delete(name);
              this.grant(name);
            }),
        refused: (error) => {
          reject(error);
          if (this.held.get(name) !== request) return;
          this.held.delete(name);
          this.grant(name);
        },
      };
      this.waiting.push(request);
      options.signal?.addEventListener("abort", () => {
        const at = this.waiting.indexOf(request);
        if (at < 0) return;
        this.waiting.splice(at, 1);
        reject(abort());
      });
      this.grant(name);
    });
  }

  private grant(name: string) {
    if (this.held.has(name)) return;
    const next = this.waiting.find((each) => each.name === name);
    if (next === undefined) return;
    this.waiting.splice(this.waiting.indexOf(next), 1);
    this.held.set(name, next);
    const lock: Lock = { name, mode: "exclusive" };
    const hold = this.grantHolds.get(`${next.client} ${name}`);
    if (hold === undefined) return void setTimeout(() => next.granted(lock), 0);
    this.grantHolds.delete(`${next.client} ${name}`);
    hold.reach();
    void hold.gate.then((refuse) =>
      setTimeout(() => {
        if (refuse) next.refused(new DOMException("The request was refused.", "InvalidStateError"));
        else next.granted(lock);
      }, 0),
    );
  }

  private async query(client: string): Promise<LockManagerSnapshot> {
    if (this.refusals.delete(client))
      throw new DOMException("The query was refused.", "InvalidStateError");
    const info = ({ name, client: clientId }: Request): LockInfo => ({
      name,
      clientId,
      mode: "exclusive",
    });
    const snapshot = { held: [...this.held.values()].map(info), pending: this.waiting.map(info) };
    const hold = this.holds.get(client);
    if (hold !== undefined) {
      this.holds.delete(client);
      hold.reach();
      await hold.gate;
    }
    return snapshot;
  }
}

/** A hold under `key` in `holds`, as `HeldQuery` gives it. */
function held(holds: Map<string, { reach: () => void; gate: Promise<void> }>, key: string) {
  let reach: () => void = () => {};
  let release: () => void = () => {};
  const reached = new Promise<void>((settle) => (reach = settle));
  const gate = new Promise<void>((settle) => (release = settle));
  holds.set(key, { reach, gate });
  return { reached, release };
}
