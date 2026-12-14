import { createServer, type Server, type Socket } from "node:net";

/** Does what the scripts in src/dedupe.ts do in a real Redis, with outages on demand */
export class FakeRedis {
  readonly keys = new Map<string, { owner: string; expiresAt: number }>();
  #port = 0;
  #server: Server | undefined;
  readonly #sockets = new Set<Socket>();

  get url() {
    return `redis://127.0.0.1:${this.#port}`;
  }

  /** Start on the same port as before, with the same keys */
  async start() {
    const server = createServer((socket) => {
      this.#sockets.add(socket);
      socket.on("close", () => this.#sockets.delete(socket));
      socket.on("error", () => {});

      let buffer = "";
      socket.on("data", (data) => {
        buffer += data.toString();

        for (;;) {
          const command = readCommand(buffer);
          if (!command) {
            break;
          }
          buffer = buffer.slice(command.length);
          socket.write(this.#run(command.args));
        }
      });
    });

    this.#server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.#port, "127.0.0.1", resolve);
    });

    const address = server.address();
    if (address && typeof address === "object") {
      this.#port = address.port;
    }
  }

  async stop() {
    const server = this.#server;
    this.#server = undefined;
    this.#sockets.forEach((socket) => socket.destroy());

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  get(key: string) {
    const entry = this.keys.get(key);
    return entry && entry.expiresAt > Date.now() ? entry : undefined;
  }

  /** Set a key as if another instance had claimed it */
  claim(key: string, ttl = 60_000) {
    this.keys.set(key, { owner: "other", expiresAt: Date.now() + ttl });
  }

  #run([name = "", script = "", , key = "", owner = "", ttl]: string[]) {
    switch (name.toUpperCase()) {
      case "EVAL": {
        const current = this.get(key)?.owner;

        if (script.includes('"DEL"')) {
          return current === owner && this.keys.delete(key)
            ? ":1\r\n"
            : ":0\r\n";
        }
        if (current !== undefined && current !== owner) {
          return ":0\r\n";
        }
        this.keys.set(key, { owner, expiresAt: Date.now() + Number(ttl) });
        return ":1\r\n";
      }
      case "HELLO":
        return "*0\r\n";
      default:
        return "+OK\r\n";
    }
  }
}

/** Read one RESP command (an array of bulk strings, ASCII only), if it is complete */
const readCommand = (buffer: string) => {
  const header = /^\*(\d+)\r\n/.exec(buffer);
  if (!header) {
    return null;
  }

  let { length } = header[0];
  const args: string[] = [];

  for (let i = 0; i < Number(header[1]); i++) {
    const size = /^\$(\d+)\r\n/.exec(buffer.slice(length));
    if (!size) {
      return null;
    }
    const start = length + size[0].length;
    const end = start + Number(size[1]);
    if (buffer.length < end + 2) {
      return null;
    }
    args.push(buffer.slice(start, end));
    length = end + 2;
  }

  return { args, length };
};
