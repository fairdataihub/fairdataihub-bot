import { createServer, type Server, type Socket } from "node:net";

/** The few Redis commands that de-duplication uses, with outages on demand */
export class FakeRedis {
  readonly keys = new Set<string>();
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

  #run([name = "", key = "", ...args]: string[]) {
    switch (name.toUpperCase()) {
      case "SET":
        if (args.includes("NX") && this.keys.has(key)) {
          return "$-1\r\n";
        }
        this.keys.add(key);
        return "+OK\r\n";
      case "DEL":
        return `:${this.keys.delete(key) ? 1 : 0}\r\n`;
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

  let {length} = header[0];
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
