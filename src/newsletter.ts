// Registers the Loops transport with emdash-newsletter. Imported by the Worker
// entry (src/worker.ts), so it runs before both web requests and the per-minute
// cron that sends the outbox.
import { configureNewsletter } from "emdash-newsletter/plugin/runtime";
import { loopsTransport } from "./lib/loops-transport";

configureNewsletter({ transport: loopsTransport() });
