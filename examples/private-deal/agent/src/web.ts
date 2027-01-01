/**
 * The demo as a page: type both limits, watch two agents negotiate on a local cluster. A column
 * shows its agent's own offers, and of the other's only that one is in, which is all the app tells.
 */

import { readFileSync } from "node:fs";
import { createServer } from "node:http";

import { negotiate, type Step } from "./agent.ts";
import { setStage } from "./stage.ts";

const PORT = Number(process.env.PORT ?? 8080);
const MAX_LIMIT = 1_000_000_000;

const page = readFileSync(new URL("./page.html", import.meta.url));
const stage = await setStage((line) => console.log(`• ${line}`));
let busy = false;
let runs = 0;

/** A limit from the query, or nothing when it is not a whole number in range. */
function limit(value: string | null): number | undefined {
  const n = Number(value);
  return value && Number.isInteger(n) && n >= 1 && n <= MAX_LIMIT ? n : undefined;
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  if (url.pathname === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
    return;
  }
  if (url.pathname !== "/run") {
    response.writeHead(404).end();
    return;
  }
  const buyer = limit(url.searchParams.get("buyer"));
  const seller = limit(url.searchParams.get("seller"));
  if (!buyer || !seller || busy) {
    response.writeHead(busy ? 409 : 400).end();
    return;
  }
  busy = true;
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
  const send = (kind: string, data: unknown) => response.write(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`);
  void run(buyer, seller, send)
    .catch((error: unknown) => {
      console.error(error);
      send("failed", { message: error instanceof Error ? error.message : String(error) });
    })
    .finally(() => {
      busy = false;
      response.end();
    });
});

async function run(buyer: number, seller: number, send: (kind: string, data: unknown) => void): Promise<void> {
  runs += 1;
  // An item of its own for every run: a pair waits a day to retry an item that failed.
  const item = `demo-item-${runs}`;
  await stage.setMandate("buyer", item, buyer);
  await stage.setMandate("seller", item, seller);
  const show = ({ side, tool, args }: Step) => {
    if (tool === "make_offer") send("offer", { side, round: args.round, price: args.price });
  };
  stage.buyer.onStep = show;
  stage.seller.onStep = show;
  const end = await negotiate(stage.buyer, stage.seller, item);
  send("end", { status: end.status, price: end.price });
}

// This machine only: the page spends the demo accounts' mandates for whoever opens it.
server.listen(PORT, "127.0.0.1", () => console.log(`\n  open http://localhost:${PORT}  (Ctrl-C stops everything)\n`));

process.on("SIGINT", () => {
  server.closeAllConnections();
  server.close();
  void stage.stop().then(() => process.exit(0));
});
