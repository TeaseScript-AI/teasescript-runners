/** An IndexedDB database whose connection is opened again where the browser closed it while the page stayed open. */
export interface BrowserDatabase {
  /**
   * Begins a transaction and hands it to `work` in the same task, at once while the connection is open, or once it is
   * open again. `failed` gets why none began, or what `work` threw.
   */
  begin(
    stores: readonly string[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => void,
    failed: (error: unknown) => void,
  ): void;
}

/** Opens a database with `open`, which it calls again after a close of the connection; rejects as `open` does. */
export async function browserDatabase(open: () => Promise<IDBDatabase>): Promise<BrowserDatabase> {
  let current: IDBDatabase | null = null;
  let opening: Promise<IDBDatabase> | null = null;
  const take = (database: IDBDatabase): IDBDatabase => {
    const forget = () => {
      if (current === database) current = null;
    };
    database.onclose = forget;
    // Another tab upgrading or deleting the database needs this connection closed.
    database.onversionchange = () => {
      forget();
      database.close();
    };
    return (current = database);
  };
  take(await open());
  return {
    begin(stores, mode, work, failed) {
      const run = (database: IDBDatabase) => {
        const transaction = database.transaction([...stores], mode);
        try {
          work(transaction);
        } catch (error) {
          transaction.abort();
          failed(error);
        }
      };
      if (current !== null)
        try {
          return run(current);
        } catch (error) {
          // A connection that is closing refuses every transaction, before it says so itself.
          if (!(error instanceof DOMException) || error.name !== "InvalidStateError")
            return failed(error);
          current = null;
        }
      opening ??= open()
        .then(take)
        .finally(() => (opening = null));
      opening.then(run).catch(failed);
    },
  };
}
