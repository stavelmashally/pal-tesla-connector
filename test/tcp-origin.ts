import { createServer, type Socket } from "node:net";

import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    originPort: number;
  }
}

/**
 * A plain TCP origin in Node.js. It counts each request that really arrives.
 * The device in the path selects what the origin does after it received the request.
 */
export default async function setup(project: TestProject): Promise<() => void> {
  const received = new Map<string, number>();
  const accepted = '{"err":null,"status":"ok","msg":"Gate opened: true"}';

  const answer = (socket: Socket, device: string): void => {
    switch (device) {
      case "CLOSE":
        socket.end();
        return;
      case "RESET":
        socket.resetAndDestroy();
        return;
      case "SILENT":
        return;
      case "CHUNKED":
        socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n");
        socket.write(`5\r\n${accepted.slice(0, 5)}\r\n`);
        setTimeout(() => {
          const rest = accepted.slice(5);
          socket.write(`${rest.length.toString(16)}\r\n${rest}\r\n0\r\n\r\n`);
        }, 20);
        return;
      default:
        // The connection stays open, so the client must use the content length.
        socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${accepted.length}\r\n\r\n${accepted}`);
    }
  };

  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", (data) => {
      for (const [, path = ""] of data.toString("latin1").matchAll(/GET (\S+) HTTP/g)) {
        const [, command, device = ""] = /^\/(?:v1\/bt\/)?(count|device)\/(\w+)/.exec(path) ?? [];
        if (command === "count") {
          const count = String(received.get(device) ?? 0);
          socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${count.length}\r\n\r\n${count}`);
          continue;
        }
        received.set(device, (received.get(device) ?? 0) + 1);
        answer(socket, device);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  project.provide("originPort", address.port);
  return () => void server.close();
}
