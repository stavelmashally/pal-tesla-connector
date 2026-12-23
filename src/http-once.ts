const MAX_REPLY_BYTES = 64 * 1024;

export interface HttpReply {
  readonly status: number;
  readonly body: string;
}

/**
 * Sends one HTTP/1.1 GET on its own connection and never sends it again.
 *
 * Do not replace this with fetch. The Workers runtime can repeat a GET when a reused
 * connection closes before the reply, and a repeated GET opens the gate two times.
 * See https://github.com/cloudflare/workerd/issues/8100.
 */
export async function sendOnce(
  socket: Socket,
  path: string,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<HttpReply> {
  const close = (): void => void socket.close().catch(() => {});
  socket.closed.catch(() => {});
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    const lines = Object.entries({ ...headers, connection: "close" }).map(
      ([name, value]) => `${name}: ${value}`,
    );
    const writer = socket.writable.getWriter();
    await writer.write(
      new TextEncoder().encode([`GET ${path} HTTP/1.1`, ...lines, "", ""].join("\r\n")),
    );
    return await readReply(socket.readable);
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

async function readReply(readable: ReadableStream<Uint8Array>): Promise<HttpReply> {
  const reader = readable.getReader();
  let received = new Uint8Array();
  for (;;) {
    const { done, value } = await reader.read();
    if (value) received = Uint8Array.from([...received, ...value]);
    const reply = parseReply(received, done);
    if (reply) return reply;
    if (done || received.length > MAX_REPLY_BYTES) throw new Error("Incomplete HTTP reply");
  }
}

/** Returns undefined until the reply is complete. Latin-1 keeps one character for each byte. */
function parseReply(bytes: Uint8Array, ended: boolean): HttpReply | undefined {
  const text = new TextDecoder("latin1").decode(bytes);
  const headerEnd = text.indexOf("\r\n\r\n");
  if (headerEnd < 0) return undefined;
  const [statusLine = "", ...fields] = text.slice(0, headerEnd).split("\r\n");
  const status = Number(/^HTTP\/1\.[01] ([2-5][0-9]{2})(?: |$)/.exec(statusLine)?.[1]);
  if (!status) throw new Error("Invalid HTTP reply");

  const field = (name: string): string | undefined =>
    fields
      .find((line) => line.toLowerCase().startsWith(`${name}:`))
      ?.slice(name.length + 1)
      .trim()
      .toLowerCase();
  const start = headerEnd + 4;

  if (field("transfer-encoding") === "chunked") {
    const body = readChunks(text, start);
    return body === undefined ? undefined : { status, body };
  }
  const length = field("content-length");
  if (length !== undefined) {
    const end = start + Number(length);
    return text.length >= end ? { status, body: text.slice(start, end) } : undefined;
  }
  return ended ? { status, body: text.slice(start) } : undefined;
}

function readChunks(text: string, start: number): string | undefined {
  let body = "";
  let position = start;
  for (;;) {
    const lineEnd = text.indexOf("\r\n", position);
    if (lineEnd < 0) return undefined;
    const size = Number.parseInt(text.slice(position, lineEnd), 16);
    if (!Number.isFinite(size)) throw new Error("Invalid HTTP chunk");
    if (size === 0) return body;
    const chunkStart = lineEnd + 2;
    if (text.length < chunkStart + size + 2) return undefined;
    body += text.slice(chunkStart, chunkStart + size);
    position = chunkStart + size + 2;
  }
}
