// The physics tests are synchronous and can keep a worker busy for over a minute. Vitest talks to its workers
// through the event loop and gives up after 60 s of silence, so let the loop turn after every test.
import { afterEach } from 'vitest';

afterEach(() => new Promise<void>((resolve) => { setImmediate(resolve); }));
